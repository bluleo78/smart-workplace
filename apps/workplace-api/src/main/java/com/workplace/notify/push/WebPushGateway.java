package com.workplace.notify.push;

import com.workplace.global.net.DeadlineDnsResolver;
import com.workplace.global.net.GuardedDnsResolver;
import com.workplace.global.outbound.OutboundJson;
import com.workplace.global.util.Texts;
import jakarta.annotation.PreDestroy;
import java.io.IOException;
import java.io.InputStream;
import java.net.URI;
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
   * 동시에 열 수 있는 연결 수(호스트당·전체). 정하지 않으면 호스트당 5개라, 구독이 몰린 푸시 서비스가 느릴 때 여섯 번째 발송부터 연결을 기다리다 접속도 못 하고
   * 실패로 세어져 정상 구독이 지워진다. 발송하는 스레드는 pushExecutor(4)·메일 자동 동기화, 그리고 사람이 누른 메일 동기화의 요청 스레드다 — 마지막은 수가
   * 묶여 있지 않아 넉넉히 둔다.
   */
  private static final int MAX_CONNECTIONS = 64;

  private final RestClient client;
  // 요청의 마감 시각을 들고, 접속 직전 이름 풀이를 검사하는 해석기.
  private final DeadlineDnsResolver dns;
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
    this.dns = new DeadlineDnsResolver(resolver);
    CloseableHttpClient http = buildHttpClient(Timeout.of(props.timeout()), dns);
    ScheduledExecutorService canceller =
        Executors.newSingleThreadScheduledExecutor(
            Thread.ofPlatform().daemon().name("web-push-cancel").factory());
    this.timeoutNanos = props.timeout().toNanos();
    this.client =
        OutboundJson.restClientBuilder()
            .requestFactory(new DeadlineRequestFactory(http, canceller, dns))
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
    // 요청 팩토리를 바꿔 끼워 마감 시각을 읽는 곳이 없다 — 해석기는 deliver 가 부를 수 있게만 둔다.
    this.dns = new DeadlineDnsResolver(new GuardedDnsResolver());
    this.timeoutNanos = 0;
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
                .setMaxConnPerRoute(MAX_CONNECTIONS)
                .setMaxConnTotal(MAX_CONNECTIONS)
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
   * 요청마다 전체 시간 상한을 거는 요청 팩토리. Apache 의 시간 제한은 읽기마다 새로 재므로, 응답을 조금씩 흘리는 서버는 걸리지 않는다 — deliver 가 정한
   * 마감 시각이 되면 취소해 연결을 끊는다. 이미 끝난 요청의 취소는 풀에 돌아간 연결에 영향이 없다.
   */
  private static final class DeadlineRequestFactory extends HttpComponentsClientHttpRequestFactory {

    private final ScheduledExecutorService canceller;
    private final DeadlineDnsResolver dns;

    DeadlineRequestFactory(
        HttpClient http, ScheduledExecutorService canceller, DeadlineDnsResolver dns) {
      super(http);
      this.canceller = canceller;
      this.dns = dns;
    }

    @Override
    protected ClassicHttpRequest createHttpUriRequest(HttpMethod method, URI uri) {
      ClassicHttpRequest request = super.createHttpUriRequest(method, uri);
      Cancellable cancellable = (Cancellable) request;
      // 요청은 deliver 안에서만 만들어지므로 마감 시각이 항상 있다.
      canceller.schedule(cancellable::cancel, dns.cancelDelayNanos(), TimeUnit.NANOSECONDS);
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
    dns.begin(timeoutNanos);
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
      dns.end();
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
