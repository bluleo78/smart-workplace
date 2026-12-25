package com.workplace.notify.push;

import com.workplace.global.net.GuardedDnsResolver;
import com.workplace.global.outbound.OutboundJson;
import com.workplace.global.util.Texts;
import jakarta.annotation.PreDestroy;
import java.io.IOException;
import java.io.InputStream;
import java.net.InetAddress;
import java.net.URI;
import java.net.UnknownHostException;
import java.nio.charset.StandardCharsets;
import java.util.Map;
import java.util.Objects;
import java.util.concurrent.Executors;
import java.util.concurrent.ScheduledExecutorService;
import java.util.concurrent.TimeUnit;
import org.apache.hc.client5.http.DnsResolver;
import org.apache.hc.client5.http.classic.HttpClient;
import org.apache.hc.client5.http.config.ConnectionConfig;
import org.apache.hc.client5.http.config.RequestConfig;
import org.apache.hc.client5.http.impl.classic.CloseableHttpClient;
import org.apache.hc.client5.http.impl.classic.HttpClients;
import org.apache.hc.client5.http.impl.io.PoolingHttpClientConnectionManagerBuilder;
import org.apache.hc.core5.concurrent.Cancellable;
import org.apache.hc.core5.http.ClassicHttpRequest;
import org.apache.hc.core5.io.CloseMode;
import org.apache.hc.core5.util.TimeValue;
import org.apache.hc.core5.util.Timeout;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.core.NestedExceptionUtils;
import org.springframework.http.HttpMethod;
import org.springframework.http.HttpStatusCode;
import org.springframework.http.client.HttpComponentsClientHttpRequestFactory;
import org.springframework.stereotype.Component;
import org.springframework.web.client.RestClient;

/**
 * RestClient 기반 PushGateway. 상태코드 해석은 PushSender 가 하므로 여기서는 전송과 코드 반환만 한다.
 *
 * <p>endpoint 는 구성원이 등록한 주소라(SSRF 경로) 전용 Apache HttpClient5 를 직접 만든다. 이름 풀이를 {@link
 * GuardedDnsResolver} 로 바꿔 접속 순간의 결과를 검사하고 통과한 주소로만 소켓을 연다(발송 전 검사 뒤의 DNS 재바인딩 차단). 리다이렉트는 따라가지
 * 않는다(3xx 는 상태코드로 그대로 반환 — 내부 주소 우회 방지). 시스템 프록시({@code useSystemProperties})는 쓰지 않는다 — 프록시가 끼면 이름
 * 해석이 프록시로 넘어가 검사를 우회한다. 요청 1건은 workplace.push.timeout 안에 끝낸다(외부 푸시 서비스 지연이 스레드를 오래 잡지 않게). 다만 OS 의
 * 이름 풀이에 걸리는 시간은 이 상한에 들지 않는다 — 풀이가 상한을 넘겨 끝나면 접속하지 않고 실패로 끝낸다.
 */
@Component
public class WebPushGateway implements PushGateway {

  private static final int REASON_MAX_BYTES = 512;
  private static final int REASON_MAX_CHARS = 200;

  /** 풀에 둔 연결의 수명 — 상대가 조용히 닫은 오래된 연결을 다시 쓰지 않게 짧게 둔다. */
  private static final TimeValue CONNECTION_TTL = TimeValue.ofSeconds(30);

  /**
   * 취소를 마감보다 이만큼 늦게 건다. 이름 풀이가 마감 직전에 끝나 접속을 시작하면, 소켓이 연결에 묶이기 전에 취소가 먼저 지나가 끊을 것이 없어질 수 있다 — 마감
   * 뒤에는 접속을 시작하지 않으므로, 늦춘 취소는 늘 묶인 소켓을 만난다.
   */
  private static final long CANCEL_GRACE_NANOS = TimeUnit.MILLISECONDS.toNanos(200);

  private final RestClient client;
  // 지금 이 스레드가 보내는 요청의 마감 시각(System.nanoTime 기준). 취소 타이머와 이름 풀이 뒤의 마감 검사가 함께 쓴다.
  private final ThreadLocal<Long> requestDeadline = new ThreadLocal<>();
  private final long timeoutNanos;
  // 직접 만든 HTTP 클라이언트와 타이머의 정리 작업(테스트용 생성자는 정리할 것이 없다).
  private final Runnable shutdown;

  /** 운영 — 실제 DNS 를 검사하는 해석기를 쓴다. */
  @Autowired
  public WebPushGateway(PushProperties props) {
    this(props, new GuardedDnsResolver());
  }

  /** 테스트용 — 이름 풀이를 정해 운영과 같은 HTTP 클라이언트를 만든다. */
  WebPushGateway(PushProperties props, GuardedDnsResolver resolver) {
    CloseableHttpClient http =
        buildHttpClient(Timeout.of(props.timeout()), firstAddressOnly(resolver, requestDeadline));
    ScheduledExecutorService canceller =
        Executors.newSingleThreadScheduledExecutor(
            Thread.ofPlatform().daemon().name("web-push-cancel").factory());
    this.timeoutNanos = props.timeout().toNanos();
    this.client =
        OutboundJson.restClientBuilder()
            .requestFactory(new DeadlineRequestFactory(http, canceller, requestDeadline))
            .build();
    this.shutdown =
        () -> {
          canceller.shutdownNow();
          http.close(CloseMode.IMMEDIATE);
        };
  }

  /** 테스트용 — MockRestServiceServer 에 바인딩된 RestClient 주입. */
  WebPushGateway(RestClient client) {
    this.client = client;
    this.timeoutNanos = 0; // 팩토리·해석기가 없어 마감 시각을 읽는 곳이 없다.
    this.shutdown = () -> {};
  }

  /** 앱 종료 시 커넥션 풀·타이머를 정리한다. */
  @PreDestroy
  void close() {
    shutdown.run();
  }

  /** 검사형 해석기를 단 클라이언트. 재시도·리다이렉트·쿠키·인증 캐시·압축 해제는 푸시 발송에 필요 없어 모두 끈다. */
  private static CloseableHttpClient buildHttpClient(Timeout timeout, DnsResolver resolver) {
    return HttpClients.custom()
        .setConnectionManager(
            PoolingHttpClientConnectionManagerBuilder.create()
                .setDnsResolver(resolver)
                .setDefaultConnectionConfig(
                    ConnectionConfig.custom()
                        .setConnectTimeout(timeout)
                        .setSocketTimeout(timeout)
                        .setTimeToLive(CONNECTION_TTL)
                        // 풀의 연결을 다시 쓸 때마다 살아 있는지 본다 — 상대가 막 닫은 연결에 보내면 재시도가 꺼져 있어 그대로 실패한다.
                        .setValidateAfterInactivity(TimeValue.ZERO_MILLISECONDS)
                        .build())
                .build())
        .setDefaultRequestConfig(
            RequestConfig.custom()
                .setResponseTimeout(timeout)
                .setConnectionRequestTimeout(timeout)
                .build())
        .disableRedirectHandling()
        .disableAutomaticRetries()
        .disableCookieManagement()
        .disableAuthCaching()
        .disableContentCompression()
        .build();
  }

  /**
   * 검사는 원래 해석기가 모든 주소에 하고, 접속에는 첫 주소만 넘긴다. 주소를 여럿 넘기면 HttpClient 가 차례로 접속하는데, 요청 취소는 한 번뿐이라 다음 주소의
   * 접속에 닿지 않고 핸드셰이크 제한 시간은 읽기마다 새로 재므로 전체 상한이 깨진다.
   *
   * <p>같은 까닭으로, 이름 풀이가 마감을 넘기면 접속하지 않는다 — 취소는 소켓이 생기기 전에 이미 지나가 버렸다. classic 클라이언트는 {@code execute}
   * 를 부른 스레드에서 접속하며 이름을 풀므로({@code PoolingHttpClientConnectionManager.connect} → {@code
   * DefaultHttpClientConnectionOperator.connect}) deliver 가 넣은 ThreadLocal 마감 시각이 여기서 보인다. 차단 판정은
   * 원래 해석기가 먼저 던지므로 늦게 풀린 내부 주소도 차단이다.
   */
  private static DnsResolver firstAddressOnly(
      GuardedDnsResolver resolver, ThreadLocal<Long> requestDeadline) {
    return new DnsResolver() {
      @Override
      public InetAddress[] resolve(String host) throws UnknownHostException {
        InetAddress first = resolver.resolve(host)[0];
        Long deadline = requestDeadline.get();
        if (deadline != null && System.nanoTime() - deadline >= 0) {
          throw new ResolveTimeoutException();
        }
        return new InetAddress[] {first};
      }

      @Override
      public String resolveCanonicalHostname(String host) throws UnknownHostException {
        return resolver.resolveCanonicalHostname(host);
      }
    };
  }

  /** 이름 풀이가 마감을 넘겼다. DnsResolver 는 UnknownHostException 만 던질 수 있어 이를 잇는다(결과는 일반 실패 -1). */
  private static final class ResolveTimeoutException extends UnknownHostException {
    ResolveTimeoutException() {
      super("이름 풀이가 시간 상한을 넘었습니다");
    }
  }

  /**
   * 요청마다 전체 시간 상한을 거는 요청 팩토리. Apache 의 시간 제한은 읽기마다 새로 재므로, 응답을 조금씩 흘리는 서버는 걸리지 않는다 — deliver 가 정한
   * 마감 시각이 되면 취소해 연결을 끊는다. 이미 끝난 요청의 취소는 풀에 돌아간 연결에 영향이 없다.
   */
  private static final class DeadlineRequestFactory extends HttpComponentsClientHttpRequestFactory {

    private final ScheduledExecutorService canceller;
    private final ThreadLocal<Long> requestDeadline;

    DeadlineRequestFactory(
        HttpClient http, ScheduledExecutorService canceller, ThreadLocal<Long> requestDeadline) {
      super(http);
      this.canceller = canceller;
      this.requestDeadline = requestDeadline;
    }

    @Override
    protected ClassicHttpRequest createHttpUriRequest(HttpMethod method, URI uri) {
      ClassicHttpRequest request = super.createHttpUriRequest(method, uri);
      Cancellable cancellable = (Cancellable) request;
      // 요청은 deliver 안에서만 만들어지므로 마감 시각이 항상 있다.
      long remaining = requestDeadline.get() - System.nanoTime() + CANCEL_GRACE_NANOS;
      canceller.schedule(cancellable::cancel, remaining, TimeUnit.NANOSECONDS);
      return request;
    }
  }

  @Override
  public Result deliver(String endpoint, byte[] body, Map<String, String> headers) {
    // endpoint 파싱 자체가 실패할 수 있다(잘못된 URI 문자열) — URI.create 는 IllegalArgumentException 을 던지므로 전송 예외와
    // 별도로 처리한다.
    URI uri;
    try {
      uri = URI.create(endpoint);
    } catch (RuntimeException e) {
      return new Result(-1, "endpoint 파싱 실패");
    }
    requestDeadline.set(System.nanoTime() + timeoutNanos);
    try {
      return client
          .post()
          .uri(uri)
          .headers(h -> headers.forEach(h::set))
          .body(body)
          .exchange(
              (req, res) -> {
                HttpStatusCode status = res.getStatusCode();
                return status.is2xxSuccessful()
                    ? Result.of(status.value())
                    : new Result(status.value(), readReason(res.getBody()));
              });
    } catch (RuntimeException e) {
      // 네트워크 오류·타임아웃·기타 런타임 예외를 모두 -1 로 흡수한다 — deliver 는 절대 던지지 않는다는 계약(PushGateway).
      // e.getMessage() 는 RestClient 가 전체 URL(=구독 토큰)을 넣으므로 쓰지 않고 근본 원인만 담는다.
      Throwable cause = NestedExceptionUtils.getMostSpecificCause(e);
      String detail = cause == e ? "" : Objects.toString(cause.getMessage(), "");
      int status = cause instanceof GuardedDnsResolver.BlockedAddressException ? BLOCKED : -1;
      return new Result(status, (cause.getClass().getSimpleName() + " " + detail).strip());
    } finally {
      requestDeadline.remove();
    }
  }

  /** 거부 응답 본문 앞부분(Apple {"reason":..} 등) — 큰 본문을 다 읽지 않도록 상한까지만 읽는다. */
  private static String readReason(InputStream body) {
    try {
      // 원격 본문이 그대로 로그에 들어가므로 개행·제어문자를 공백으로 바꿔 한 줄로 만든다(HTML 에러 페이지·로그 줄 주입 방지).
      String raw = new String(body.readNBytes(REASON_MAX_BYTES), StandardCharsets.UTF_8);
      return Texts.truncateCodePoints(raw.replaceAll("\\p{Cntrl}+", " ").strip(), REASON_MAX_CHARS);
    } catch (IOException e) {
      return "";
    }
  }
}
