package com.workplace.mail.outbound;

import com.fasterxml.jackson.annotation.JsonProperty;
import com.workplace.mail.config.M365GraphProperties;
import com.workplace.mail.exception.AadTokenException;
import com.workplace.mail.exception.GraphHttpException;
import com.workplace.mail.exception.MailSendException;
import com.workplace.mail.exception.MailSyncException;
import java.io.IOException;
import java.io.InputStream;
import java.net.URI;
import java.net.URLEncoder;
import java.net.http.HttpClient;
import java.net.http.HttpHeaders;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import java.nio.charset.StandardCharsets;
import java.time.Duration;
import java.util.ArrayList;
import java.util.Base64;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.function.Supplier;
import lombok.extern.slf4j.Slf4j;
import tools.jackson.core.JacksonException;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.ObjectMapper;

/**
 * Microsoft Graph API / Azure AD 토큰 엔드포인트 HTTP 클라이언트.
 *
 * <p>AAD 토큰 엔드포인트({@code .../oauth2/v2.0/token})에 form-urlencoded POST 로 토큰을 교환·갱신하고, Graph REST
 * API에 Bearer 인증으로 GET 요청을 전송한다.
 *
 * <p>사용 라이브러리: {@link java.net.http.HttpClient} (JDK 내장, 외부 의존 없음).
 */
@Slf4j
public class GraphApiClient {

  /**
   * 조회 한 번의 제한 시간(WP-3441) — 헤더 대기와 본문 읽기 한 번의 멈춤에 각각 적용한다. {@code HttpRequest.timeout} 은 헤더까지만 재므로
   * 본문은 멈춘 시간으로 따로 잰다. 전체 상한이 아니라서 큰 메일·첨부는 데이터가 오는 동안 끊지 않는다. 메일 델타처럼 첫 응답이 늦은 조회가 있어 화면용 {@code
   * REQUEST_TIMEOUT}(30초)보다 길다.
   */
  static final Duration READ_TIMEOUT = Duration.ofSeconds(60);

  /** Graph API 베이스 URL. */
  private static final String GRAPH_BASE_URL = "https://graph.microsoft.com/v1.0";

  /** $batch 요청 타임아웃(WP-188) — 읽음 역동기화 계정 리스 시간(10분)이 조각당 최대 10회 호출을 넉넉히 덮도록 짧게 둔다. */
  static final Duration BATCH_TIMEOUT = Duration.ofSeconds(20);

  /**
   * AAD 토큰 요청 타임아웃(WP-188) — 공용 HttpClient 엔 요청 타임아웃이 없어, 토큰 갱신이 걸리면 트랜잭션 커넥션과 읽음 역동기화 리스를 무기한
   * 붙잡는다.
   */
  static final Duration TOKEN_TIMEOUT = Duration.ofSeconds(20);

  /** 첨부 업로드 요청 타임아웃(WP-574) — 3MB 남짓 조각·첨부 한 건이 느린 회선에서도 끝나도록 넉넉히, 그러나 무기한 걸리지 않게. */
  static final Duration UPLOAD_TIMEOUT = Duration.ofMinutes(2);

  /**
   * 업로드 확정 타임아웃(WP-3310) — 큰 파일은 SharePoint 가 확정에 오래 걸리는데, 먼저 끊으면 파일은 생겼는데 실패로 보여 다시 시도가 중복을 만든다.
   * 인그레스 대기(600초, deploy/helm/values.yaml — WP-1519)보다 짧게 둬 응답이 화면까지 닿게 한다.
   */
  private static final Duration COMPLETE_TIMEOUT = Duration.ofMinutes(5);

  /** 업로드 흐름의 조각 PUT·확정이 아닌 요청 타임아웃(WP-3310) — 사용자가 화면에서 기다리는 호출이라 무기한 걸리지 않게 끊는다. */
  private static final Duration REQUEST_TIMEOUT = Duration.ofSeconds(30);

  /** Graph `$batch` 한 번에 담을 수 있는 요청 수. */
  private static final int BATCH_LIMIT = 20;

  private final HttpClient http;
  private final ObjectMapper mapper;
  private final M365GraphProperties props;
  private final Duration readTimeout;

  /** 본문 멈춤 제한의 상한 — 운영값은 가장 긴 요청 제한과 같아 걸리지 않고, 테스트가 짧은 값을 넣어 기다리지 않게 한다. */
  private final Duration maxBodyIdle;

  public GraphApiClient(HttpClient http, ObjectMapper mapper, M365GraphProperties props) {
    this(http, mapper, props, READ_TIMEOUT, COMPLETE_TIMEOUT);
  }

  /** 조회와 본문 멈춤의 제한 시간을 따로 주는 생성자 — 테스트가 짧은 값을 넣는다. */
  GraphApiClient(
      HttpClient http, ObjectMapper mapper, M365GraphProperties props, Duration readTimeout) {
    this(http, mapper, props, readTimeout, readTimeout);
  }

  private GraphApiClient(
      HttpClient http,
      ObjectMapper mapper,
      M365GraphProperties props,
      Duration readTimeout,
      Duration maxBodyIdle) {
    this.http = http;
    this.mapper = mapper;
    this.props = props;
    this.readTimeout = readTimeout;
    this.maxBodyIdle = maxBodyIdle;
  }

  /**
   * 토큰 교환/갱신 응답 레코드.
   *
   * @param accessToken Graph API 호출용 단기 access_token
   * @param refreshToken AAD 갱신 시 회전되는 refresh_token(없으면 null)
   * @param expiresInSec access_token 유효 시간(초)
   * @param idToken OIDC id_token(없으면 null)
   */
  public record TokenResponse(
      String accessToken, String refreshToken, long expiresInSec, String idToken) {}

  /** Jackson 역직렬화용 내부 DTO — AAD 응답 스네이크케이스. */
  private record AadTokenJson(
      @JsonProperty("access_token") String accessToken,
      @JsonProperty("refresh_token") String refreshToken,
      @JsonProperty("expires_in") Long expiresIn,
      @JsonProperty("id_token") String idToken) {}

  /**
   * OAuth2 인증코드를 access_token / refresh_token 으로 교환한다.
   *
   * @param code OAuth2 인증코드(redirect 파라미터)
   * @return 토큰 응답
   * @throws MailSyncException AAD 오류 응답 또는 네트워크 실패 시
   */
  public TokenResponse exchangeCode(String code) {
    String body =
        buildFormBody(
            Map.of(
                "grant_type",
                "authorization_code",
                "code",
                code,
                "redirect_uri",
                props.redirectUri(),
                "client_id",
                props.clientId(),
                "client_secret",
                props.clientSecret(),
                // openid 필수(id_token 수신) · 읽기 슬라이스 최소 권한 — 단일 출처 상수 참조
                "scope",
                M365GraphProperties.SCOPE));
    return postToken(body);
  }

  /**
   * refresh_token 으로 새 access_token 을 발급받는다.
   *
   * <p>AAD 는 매 갱신마다 refresh_token 을 회전시키므로 응답의 새 refresh_token 을 반드시 재저장해야 한다.
   *
   * @param refreshToken 기존 refresh_token(복호화 평문)
   * @return 토큰 응답(refreshToken 필드가 새 값)
   * @throws MailSyncException AAD 오류 응답 또는 네트워크 실패 시
   */
  public TokenResponse refresh(String refreshToken) {
    String body =
        buildFormBody(
            Map.of(
                "grant_type",
                "refresh_token",
                "refresh_token",
                refreshToken,
                "client_id",
                props.clientId(),
                "client_secret",
                props.clientSecret(),
                // refresh_token 그랜트: AAD가 원래 부여 scope을 재사용하나 명시해도 무방
                // openid·읽기 슬라이스 최소 권한 — 단일 출처 상수. Mail.Send/Calendars.Read 미포함
                "scope",
                M365GraphProperties.SCOPE));
    return postToken(body);
  }

  /**
   * 같은 refresh_token 으로 지정한 범위의 access_token 을 받는다(WP-2991 SharePoint). 넘긴 scope 를 그대로
   * 보낸다(offline_access 를 덧붙이지 않는다). 응답의 새 refresh_token 은 호출부가 버려야 한다 — 저장된 메일·캘린더 토큰을 건드리지 않기
   * 위해서다.
   *
   * @throws AadTokenException AAD 오류 응답(동의 없음 포함) — 네트워크 실패는 {@link MailSyncException}
   */
  public TokenResponse refreshWithScope(String refreshToken, String scope) {
    String body =
        buildFormBody(
            Map.of(
                "grant_type",
                "refresh_token",
                "refresh_token",
                refreshToken,
                "client_id",
                props.clientId(),
                "client_secret",
                props.clientSecret(),
                "scope",
                scope));
    return postToken(body);
  }

  /**
   * 원문 스트림 결과(WP-2991).
   *
   * @param body 응답 본문 스트림(호출부가 닫는다)
   * @param contentType 응답 Content-Type(없으면 null)
   * @param contentLength 응답 Content-Length(없으면 null)
   */
  public record GraphStream(InputStream body, String contentType, Long contentLength) {}

  /** 오류 응답 본문 읽기 상한(바이트) — 코드만 필요하므로 거대한 본문에 메모리를 쓰지 않게 이만큼만 읽는다. */
  private static final int ERROR_BODY_LIMIT = 64 * 1024;

  /** Content-Length 헤더를 읽는다 — 없거나 숫자가 아니거나 음수면 null(길이 모름)로 본다. */
  private static Long contentLength(HttpResponse<?> resp) {
    try {
      long v = resp.headers().firstValueAsLong("Content-Length").orElse(-1);
      return v >= 0 ? v : null;
    } catch (NumberFormatException e) {
      return null;
    }
  }

  /** 파일 내용 다운로드의 최대 리다이렉트 추적 횟수. */
  private static final int MAX_REDIRECTS = 3;

  /**
   * Graph 리소스의 원문을 스트림으로 연다(WP-2991 — 큰 파일을 메모리에 올리지 않으려고 바이트 배열 대신 스트림). Graph 의 {@code /content}
   * 는 사전 인증된 다운로드 URL 로 302 를 주므로 {@code Location} 을 따라가되(301·302·303·307·308), 그 URL 에는
   * Authorization 을 보내지 않는다(보내면 거절되고 토큰이 새 호스트로 샌다).
   *
   * <p>본문 스트림은 읽기 한 번이 60초 넘게 멈추면 IOException 으로 끊긴다.
   *
   * @throws GraphHttpException 2xx 가 아닌 응답
   * @throws MailSyncException 네트워크 실패·리다이렉트 초과
   */
  public GraphStream openStream(String accessToken, String url) {
    String current = url.startsWith("http") ? url : GRAPH_BASE_URL + url;
    boolean withAuth = true;
    try {
      for (int hop = 0; hop <= MAX_REDIRECTS; hop++) {
        HttpRequest.Builder b =
            HttpRequest.newBuilder().uri(URI.create(current)).timeout(readTimeout);
        if (withAuth) {
          b.header("Authorization", "Bearer " + accessToken);
        }
        HttpResponse<InputStream> resp =
            http.send(b.GET().build(), HttpResponse.BodyHandlers.ofInputStream());
        int status = resp.statusCode();
        if (status == 301 || status == 302 || status == 303 || status == 307 || status == 308) {
          resp.body().close();
          String location =
              resp.headers()
                  .firstValue("Location")
                  .orElseThrow(() -> new MailSyncException("Graph 리다이렉트에 Location 없음"));
          // 상대 Location 은 현재 URL 기준으로 풀고, https 가 아니면 거부한다(평문으로 내려받지 않는다)
          URI target;
          try {
            target = URI.create(current).resolve(location);
          } catch (IllegalArgumentException e) {
            throw new MailSyncException("Graph 리다이렉트 Location 이 올바르지 않음", e);
          }
          if (!"https".equalsIgnoreCase(target.getScheme())) {
            throw new MailSyncException("Graph 리다이렉트 대상이 https 가 아님");
          }
          current = target.toString();
          withAuth = false;
          continue;
        }
        if (status < 200 || status >= 300) {
          String errorCode = null;
          try {
            byte[] err = readBody(resp.body(), readTimeout, ERROR_BODY_LIMIT);
            errorCode = extractErrorCode(new String(err, StandardCharsets.UTF_8));
          } catch (IOException e) {
            // 본문을 못 읽어도 받은 상태는 알린다 — 401 이면 호출부가 새 토큰으로 다시 시도한다(WP-3441)
            log.warn("Graph 원문 스트림 오류 본문을 읽지 못함: status={}", status);
          }
          log.error("Graph 원문 스트림 오류: status={} errorCode={}", status, errorCode);
          throw new GraphHttpException(status, errorCode);
        }
        Long length = contentLength(resp);
        // 본문 읽기에는 HttpClient 제한이 없으니 멈춘 원본이 읽는 스레드를 붙잡지 않게 감싼다
        return new GraphStream(
            new IdleTimeoutInputStream(resp.body(), readTimeout),
            resp.headers().firstValue("Content-Type").orElse(null),
            length);
      }
      throw new MailSyncException("Graph 리다이렉트가 너무 많음");
    } catch (IOException e) {
      throw new MailSyncException("Graph API 네트워크 오류", e);
    } catch (InterruptedException e) {
      Thread.currentThread().interrupt();
      throw new MailSyncException("Graph API 요청이 중단됨", e);
    }
  }

  /**
   * Graph API 에 Bearer 인증으로 GET 요청을 전송한다.
   *
   * @param accessToken 유효한 access_token(복호화 평문)
   * @param url 절대 URL 또는 Graph 상대경로(예: "/me/messages")
   * @param type 응답 JSON 을 역직렬화할 타입
   * @return 역직렬화된 응답 객체
   * @throws MailSyncException HTTP 오류 또는 파싱 실패 시
   */
  public <T> T get(String accessToken, String url, Class<T> type) {
    return get(accessToken, url, type, Map.of());
  }

  /**
   * {@link #get(String, String, Class)} 에 요청 헤더를 더한 형태 — Graph 의 {@code Prefer} 같은 선택 헤더용(WP-709:
   * 일정 본문을 {@code outlook.body-content-type="text"} 로 받기).
   *
   * @param extraHeaders 추가 요청 헤더(이름 → 값). Authorization·Accept 는 항상 기본값이 먼저 붙는다.
   */
  public <T> T get(
      String accessToken, String url, Class<T> type, Map<String, String> extraHeaders) {
    return get(accessToken, url, type, extraHeaders, false);
  }

  /**
   * {@link #get(String, String, Class, Map)} 에 404 를 예상한 답으로 볼지를 더한 형태(WP-2988) — notFoundExpected
   * 면 404 를 error 로그 없이 debug 로만 남긴다(예외는 그대로 던진다). 다른 경로의 뜻밖의 404 는 계속 error 로 보이게 이 경로만 켠다.
   */
  <T> T get(
      String accessToken,
      String url,
      Class<T> type,
      Map<String, String> extraHeaders,
      boolean notFoundExpected) {
    String absoluteUrl = url.startsWith("http") ? url : GRAPH_BASE_URL + url;
    HttpRequest.Builder builder =
        HttpRequest.newBuilder()
            .uri(URI.create(absoluteUrl))
            .header("Authorization", "Bearer " + accessToken)
            .header("Accept", "application/json");
    extraHeaders.forEach(builder::header);
    try {
      Fetched resp = fetch(builder.GET());
      if (!resp.isSuccess()) {
        // 응답 바디 전체 대신 error 코드만 추출 — 토큰·secret 등 민감 정보 로그 노출 방지
        String errorCode = extractErrorCode(resp.errorText());
        // WP-2625 5회차: 호출부가 만료된 delta 커서(syncStateNotFound)를 가릴 수 있게 오류 코드도 싣는다
        GraphHttpException failure = new GraphHttpException(resp.status(), errorCode);
        if (notFoundExpected && failure.isNotFound()) {
          // 호출부가 "없음"을 정상 답으로 읽는 경로(WP-2988 지우기 전 단건 확인) — 오류로 남기지 않는다. 판정은 예외의 isNotFound 와 같다.
          log.debug("Graph API 없음(예상): status={} errorCode={}", resp.status(), errorCode);
        } else {
          log.error("Graph API 오류: status={} errorCode={}", resp.status(), errorCode);
        }
        throw failure;
      }
      // 바이트를 바로 해석하면 깨진 UTF-8 하나에 응답 전체가 실패하므로 문자열로 바꿔 해석한다(WP-3441)
      return mapper.readValue(resp.text(), type);
    } catch (MailSyncException e) {
      throw e;
    } catch (IOException | JacksonException e) {
      // Jackson 3 의 해석 오류는 IOException 이 아니라 따로 잡는다 — Jackson 2 때처럼 같은 오류로 바꾼다(WP-1609).
      throw new MailSyncException("Graph API 네트워크 오류", e);
    } catch (InterruptedException e) {
      Thread.currentThread().interrupt();
      throw new MailSyncException("Graph API 요청이 중단됨", e);
    }
  }

  /**
   * WP-986: Graph 리소스의 원문 바이트를 GET 한다 — 메시지 MIME 원문({@code /me/messages/{id}/$value}) 처럼 JSON 이 아닌
   * 응답용.
   *
   * @throws GraphHttpException 2xx 외 응답
   * @throws MailSyncException 네트워크 실패
   */
  public byte[] getBytes(String accessToken, String url) {
    String absoluteUrl = url.startsWith("http") ? url : GRAPH_BASE_URL + url;
    HttpRequest.Builder builder =
        HttpRequest.newBuilder()
            .uri(URI.create(absoluteUrl))
            .header("Authorization", "Bearer " + accessToken)
            .GET();
    try {
      Fetched resp = fetch(builder);
      if (!resp.isSuccess()) {
        // 응답 바디는 남기지 않는다 — 토큰·본문 노출 방지
        String errorCode = extractErrorCode(resp.errorText());
        log.error("Graph API 원문 조회 오류: status={} errorCode={}", resp.status(), errorCode);
        // 호출부가 일시 오류(429·503)를 가릴 수 있게 상태를 싣는다(WP-3441)
        throw new GraphHttpException(resp.status(), errorCode);
      }
      return resp.bytes();
    } catch (IOException e) {
      throw new MailSyncException("Graph API 네트워크 오류", e);
    } catch (InterruptedException e) {
      Thread.currentThread().interrupt();
      throw new MailSyncException("Graph API 요청이 중단됨", e);
    }
  }

  /**
   * 받은 응답. 본문을 읽지 못해도 상태와 머리글은 남긴다 — 401 재시도·410 커서 만료·복사 접수처럼 그것만으로 정해지는 처리가 있다(WP-3441).
   *
   * @param body 본문(못 읽었으면 빈 배열)
   * @param bodyFailure 본문을 읽지 못한 까닭(읽었으면 null) — 본문이 답인 호출은 {@link #text}·{@link #bytes} 가 던져 준다
   */
  private record Fetched(int status, HttpHeaders headers, byte[] body, IOException bodyFailure) {

    boolean isSuccess() {
      return status >= 200 && status < 300;
    }

    /** 끝까지 읽은 본문 — 읽지 못했으면 그 네트워크 오류를 던져, 끊긴 응답이 빈 응답으로 읽히지 않게 한다. */
    byte[] bytes() throws IOException {
      if (bodyFailure != null) {
        throw bodyFailure;
      }
      return body;
    }

    /** {@link #bytes} 의 문자열(UTF-8) — 깨진 바이트가 섞여도 U+FFFD 로 바뀔 뿐 실패하지 않는다. */
    String text() throws IOException {
      return new String(bytes(), StandardCharsets.UTF_8);
    }

    /** 오류 코드를 꺼낼 본문 — 상태가 답이라 본문을 읽지 못했으면 빈 문자열로 둔다. */
    String errorText() {
      return new String(body, StandardCharsets.UTF_8);
    }
  }

  /** 조회 요청을 조회 제한 시간({@code readTimeout})을 붙여 보내고 본문을 끝까지 읽는다(WP-3441). */
  private Fetched fetch(HttpRequest.Builder request) throws IOException, InterruptedException {
    return exchange(request.timeout(readTimeout).build());
  }

  /**
   * 요청을 보내고 본문을 끝까지 읽는다(WP-3441). {@code HttpRequest.timeout} 은 헤더까지만 재므로, 제한 시간이 있는 요청은 본문 읽기 한 번의
   * 멈춤도 같은 시간으로 끊는다. 제한 시간이 없는 요청(중간에 끊으면 중복될 수 있는 쓰기)은 본문도 끊지 않는다.
   *
   * @return 본문을 읽지 못했으면 {@code bodyFailure} 를 실은 응답
   * @throws IOException 헤더를 받지 못함
   * @throws InterruptedException 헤더나 본문을 기다리다 스레드가 중단됨
   */
  private Fetched exchange(HttpRequest request) throws IOException, InterruptedException {
    Duration idle =
        request.timeout().map(t -> t.compareTo(maxBodyIdle) < 0 ? t : maxBodyIdle).orElse(null);
    HttpResponse<InputStream> resp = http.send(request, HttpResponse.BodyHandlers.ofInputStream());
    try {
      byte[] body = readBody(resp.body(), idle, Integer.MAX_VALUE);
      return new Fetched(resp.statusCode(), resp.headers(), body, null);
    } catch (IOException e) {
      log.warn("Graph 응답 본문을 읽지 못함: status={}", resp.statusCode());
      return new Fetched(resp.statusCode(), resp.headers(), new byte[0], e);
    }
  }

  /**
   * 본문을 {@code limit} 바이트까지 읽고 닫는다 — 끝까지 읽든 못 읽든 연결을 돌려준다.
   *
   * @param idle 읽기 한 번이 멈출 수 있는 시간(null 이면 제한 없음)
   */
  private static byte[] readBody(InputStream raw, Duration idle, int limit)
      throws IOException, InterruptedException {
    try (InputStream body = idle == null ? raw : new IdleTimeoutInputStream(raw, idle)) {
      return body.readNBytes(limit);
    } catch (IOException e) {
      // JDK 스트림은 읽는 중의 중단을 InterruptedException 이 원인인 IOException 으로 알린다 — 네트워크 오류와 섞이지 않게 꺼낸다
      if (e.getCause() instanceof InterruptedException interrupted) {
        throw interrupted;
      }
      throw e;
    }
  }

  /**
   * WP-986: 응답 본문이 없는(202·204) Graph 동작에 POST(application/json) 한다 — 일정 수락·거절({@code
   * /me/events/{id}/accept}) 처럼 결과를 돌려주지 않는 요청용. {@link #post} 는 응답을 역직렬화하므로 빈 본문에서 실패한다.
   *
   * @throws MailSendException 2xx 외 응답 또는 네트워크 실패
   */
  public void postNoContent(String accessToken, String path, String jsonBody) {
    HttpRequest req =
        HttpRequest.newBuilder()
            .uri(URI.create(GRAPH_BASE_URL + path))
            .header("Authorization", "Bearer " + accessToken)
            .header("Content-Type", "application/json")
            .POST(HttpRequest.BodyPublishers.ofString(jsonBody))
            .build();
    sendWrite(req, "postNoContent");
  }

  /**
   * MIME 메시지를 Graph로 발송한다(POST /me/sendMail, base64 MIME).
   *
   * <p>JSON Message가 아닌 raw MIME 모드를 쓰는 이유: Graph의 internetMessageHeaders는 x- 접두 커스텀 헤더만 허용해
   * In-Reply-To/References 표준 헤더를 거부한다. base64 MIME 모드는 우리가 헤더를 직접 제어하므로 SMTP 경로와 동일한 스레딩을 유지한다.
   * Graph는 saveToSentItems 기본 동작으로 서버 Sent 폴더에 자동 저장한다.
   *
   * @param accessToken Mail.Send scope 를 포함한 유효 access_token(평문)
   * @param base64Mime base64 인코딩된 완전한 MIME 메시지
   * @throws MailSendException 2xx 외 응답 또는 네트워크 실패
   */
  public void sendMail(String accessToken, String base64Mime) {
    HttpRequest req =
        HttpRequest.newBuilder()
            .uri(URI.create(GRAPH_BASE_URL + "/me/sendMail"))
            .header("Authorization", "Bearer " + accessToken)
            .header("Content-Type", "text/plain")
            .POST(HttpRequest.BodyPublishers.ofString(base64Mime))
            .build();
    sendWrite(req, "sendMail");
  }

  /**
   * MIME 으로 초안을 만든다(WP-574 큰 메일 경로 1단계 — POST /me/messages, Content-Type text/plain + base64 MIME).
   * sendMail 과 같은 raw MIME 모드라 In-Reply-To/References 스레딩 헤더가 유지된다. 첨부는 뒤이어 attachments API 로 붙인다.
   *
   * @return 만든 초안의 Graph 메시지 id 와 internetMessageId(응답에 있으면)
   * @throws MailSendException 2xx 외 응답·id 없는 응답·네트워크 실패
   */
  public DraftRef createDraftFromMime(String accessToken, String base64Mime) {
    JsonNode draft =
        post(
            accessToken,
            "/me/messages",
            "text/plain",
            HttpRequest.BodyPublishers.ofString(base64Mime),
            JsonNode.class,
            null);
    JsonNode imid = draft.path("internetMessageId");
    return new DraftRef(
        requireText(draft, "id", "createDraft"),
        imid.isString() && !imid.asString("").isBlank() ? imid.asString("") : null);
  }

  /**
   * 만든 초안 참조(WP-574).
   *
   * @param id Graph 메시지 id
   * @param internetMessageId Exchange 가 붙인 RFC Message-ID(꺾쇠 포함 원문, 응답에 없으면 null)
   */
  public record DraftRef(String id, String internetMessageId) {}

  /**
   * 메시지의 internetMessageId 를 읽는다(WP-574 — GET /me/messages/{id}?$select=internetMessageId). 초안 생성
   * 응답에 없을 때 실제 값을 확인하는 데 쓴다.
   *
   * @return 꺾쇠 포함 원문, 없으면 null
   * @throws MailSyncException 2xx 외 응답 또는 네트워크 실패
   */
  public String getInternetMessageId(String accessToken, String messageId) {
    JsonNode node =
        get(
            accessToken,
            "/me/messages/" + messageId + "?$select=internetMessageId",
            JsonNode.class);
    JsonNode imid = node == null ? null : node.path("internetMessageId");
    return imid != null && imid.isString() && !imid.asString("").isBlank()
        ? imid.asString("")
        : null;
  }

  /**
   * 초안에 작은 첨부(3MB 미만)를 한 번에 붙인다(WP-574 — POST /me/messages/{id}/attachments, fileAttachment).
   * contentId 가 있으면 인라인 이미지(WP-1522)로 — isInline=true 와 본문 {@code cid:} 값과 같은 contentId(꺾쇠 없음)를 실어
   * 받는 사람 메일 앱이 본문 그림으로 보이게 한다. null 이면 일반 첨부(두 필드를 싣지 않는다).
   *
   * @param contentId 인라인 이미지의 Content-ID, 일반 첨부면 null
   * @throws MailSendException 2xx 외 응답 또는 네트워크 실패
   */
  public void addFileAttachment(
      String accessToken,
      String messageId,
      String name,
      String contentType,
      byte[] content,
      String contentId) {
    Map<String, Object> body = new LinkedHashMap<>();
    body.put("@odata.type", "#microsoft.graph.fileAttachment");
    body.put("name", name);
    body.put("contentType", contentType);
    putInline(body, contentId);
    body.put("contentBytes", Base64.getEncoder().encodeToString(content));
    post(
        accessToken,
        "/me/messages/" + messageId + "/attachments",
        "application/json",
        HttpRequest.BodyPublishers.ofByteArray(toJsonBytes(body)),
        JsonNode.class,
        UPLOAD_TIMEOUT);
  }

  /**
   * 큰 첨부(3MB 이상) 업로드 세션을 만든다(WP-574 — POST /me/messages/{id}/attachments/createUploadSession).
   * contentId 가 있으면 AttachmentItem 에 isInline=true·contentId 를 실어 인라인 이미지로 올린다(WP-1522).
   *
   * @param contentId 인라인 이미지의 Content-ID, 일반 첨부면 null
   * @return 조각을 PUT 할 사전 인증 uploadUrl(Authorization 헤더 없이 쓴다)
   * @throws MailSendException 2xx 외 응답·uploadUrl 없는 응답·네트워크 실패
   */
  public String createAttachmentUploadSession(
      String accessToken,
      String messageId,
      String name,
      String contentType,
      long size,
      String contentId) {
    Map<String, Object> item = new LinkedHashMap<>();
    item.put("attachmentType", "file");
    item.put("name", name);
    item.put("size", size);
    item.put("contentType", contentType);
    putInline(item, contentId);
    JsonNode session =
        post(
            accessToken,
            "/me/messages/" + messageId + "/attachments/createUploadSession",
            "application/json",
            HttpRequest.BodyPublishers.ofByteArray(toJsonBytes(Map.of("AttachmentItem", item))),
            JsonNode.class,
            null);
    return requireText(session, "uploadUrl", "createUploadSession");
  }

  /** 인라인 이미지 표시(WP-1522) — contentId 가 있을 때만 isInline=true·contentId 를 넣는다(일반 첨부 JSON 은 그대로). */
  private static void putInline(Map<String, Object> json, String contentId) {
    if (contentId != null) {
      json.put("isInline", true);
      json.put("contentId", contentId);
    }
  }

  /**
   * 업로드 세션에 한 조각을 PUT 한다(WP-574). uploadUrl 은 사전 인증 URL 이라 Authorization 헤더를 보내지 않는다(보내면 401).
   * Content-Range 는 {@code bytes 시작-끝/전체}(끝 포함), Content-Length 는 HttpClient 가 조각 길이로 채운다. 중간 조각은
   * 200, 마지막 조각은 201 — 둘 다 2xx 로 성공.
   *
   * @param from 조각 시작(포함)
   * @param toExclusive 조각 끝(제외)
   * @throws MailSendException 2xx 외 응답 또는 네트워크 실패
   */
  public void uploadAttachmentChunk(String uploadUrl, byte[] content, int from, int toExclusive) {
    HttpRequest req =
        HttpRequest.newBuilder()
            .uri(URI.create(uploadUrl))
            .header("Content-Type", "application/octet-stream")
            .header(
                "Content-Range", "bytes " + from + "-" + (toExclusive - 1) + "/" + content.length)
            .timeout(UPLOAD_TIMEOUT)
            .PUT(HttpRequest.BodyPublishers.ofByteArray(content, from, toExclusive - from))
            .build();
    sendWrite(req, "uploadChunk");
  }

  /**
   * 초안을 보낸다(WP-574 큰 메일 경로 마지막 단계 — POST /me/messages/{id}/send, 빈 본문). 보낸편지함 저장은 Graph 가 한다.
   *
   * <p>WP-1728: 이 요청만 HTTP/1.1 로 보낸다. 공용 HttpClient 는 HTTP/2 를 쓰는데, JDK 는 HTTP/2 의 빈 본문 POST 에
   * content-length 를 싣지 않고 Graph 는 그런 요청을 411 Length Required 로 거절한다(큰 메일이 모두 실패했다). HTTP/1.1 은 빈
   * 본문에 {@code Content-Length: 0} 을 붙여 통과한다. Graph 문서가 본문 없이 보내라고 하므로 본문은 그대로 비워 둔다.
   *
   * @throws MailSendException 2xx 외 응답 또는 네트워크 실패
   */
  public void sendDraft(String accessToken, String messageId) {
    HttpRequest req =
        HttpRequest.newBuilder()
            .uri(URI.create(GRAPH_BASE_URL + "/me/messages/" + messageId + "/send"))
            .version(HttpClient.Version.HTTP_1_1)
            .header("Authorization", "Bearer " + accessToken)
            .POST(HttpRequest.BodyPublishers.noBody())
            .build();
    sendWrite(req, "sendDraft");
  }

  // ---- WP-3310: SharePoint 업로드 — 2xx 가 아니면 GraphHttpException(상태·코드)이라 호출부가 실패를 분류한다 ----

  /**
   * `$batch` GET 한 건의 결과(WP-3310).
   *
   * @param status 항목 HTTP 상태(응답에 빠진 항목은 0)
   * @param body 항목 본문(없으면 null)
   */
  public record GetResult(int status, JsonNode body) {}

  /**
   * 업로드 세션(WP-3310).
   *
   * @param uploadUrl 조각을 올릴 사전 인증 주소 — 토큰과 같은 비밀이라 응답·로그·예외에 넣지 않는다
   */
  public record UploadSession(String uploadUrl) {
    /** 객체를 통째로 로그에 남겨도 주소가 새지 않게 가린다. */
    @Override
    public String toString() {
      return "UploadSession[uploadUrl=***]";
    }
  }

  /**
   * 업로드 진행 상태(WP-3310).
   *
   * @param nextOffset 다음에 보낼 바이트 위치(다 받았으면 null)
   * @param item 200·201 로 업로드가 끝난 때의 driveItem(그 밖에는 null)
   */
  public record UploadProgress(Long nextOffset, JsonNode item) {}

  /**
   * GET 여러 건을 `$batch` 로 20건씩 나눠 보내고 **요청 순서대로** 돌려준다(WP-3310 — 같은 이름 확인). {@link #batch} 와 달리 최상위
   * 실패에 상태를 실어, 401 이면 새 토큰으로 다시 시도할 수 있다.
   *
   * @param paths Graph 상대경로
   * @throws GraphHttpException 최상위 2xx 외 응답
   * @throws MailSyncException 네트워크 실패·해석 실패
   */
  public List<GetResult> getAll(String accessToken, List<String> paths) {
    List<GetResult> out = new ArrayList<>();
    for (int from = 0; from < paths.size(); from += BATCH_LIMIT) {
      int to = Math.min(from + BATCH_LIMIT, paths.size());
      out.addAll(getBatch(accessToken, paths.subList(from, to)));
    }
    return out;
  }

  /** {@link #getAll} 의 한 묶음(최대 20건). 응답에 빠진 항목은 상태 0 이다. */
  private List<GetResult> getBatch(String accessToken, List<String> paths) {
    List<Map<String, Object>> requests = new ArrayList<>();
    for (int i = 0; i < paths.size(); i++) {
      // id 는 요청 순번 — 응답 순서가 달라도 이 값으로 되맞춘다
      requests.add(Map.of("id", String.valueOf(i), "method", "GET", "url", paths.get(i)));
    }
    byte[] json = toJsonBytes(Map.of("requests", requests));
    Fetched resp =
        sendForStatus(
            "batchGet",
            () ->
                authorized(GRAPH_BASE_URL + "/$batch", accessToken)
                    .header("Content-Type", "application/json")
                    .timeout(REQUEST_TIMEOUT)
                    .POST(HttpRequest.BodyPublishers.ofByteArray(json)));
    Map<String, GetResult> byId = new LinkedHashMap<>();
    for (JsonNode n : readJson("batchGet", resp).path("responses")) {
      byId.put(
          n.path("id").asString(""), new GetResult(n.path("status").asInt(0), batchItemBody(n)));
    }
    List<GetResult> out = new ArrayList<>();
    for (int i = 0; i < paths.size(); i++) {
      out.add(byId.getOrDefault(String.valueOf(i), new GetResult(0, null)));
    }
    return out;
  }

  /**
   * 파일 업로드 세션을 만든다(WP-3310 — createUploadSession). `deferCommit` 이라 조각을 다 올려도 {@link
   * #completeUpload} 를 부르기 전에는 파일이 생기지 않는다.
   *
   * @param path 세션 생성 Graph 상대경로
   * @param conflictBehavior 같은 이름이 있을 때의 처리(`@microsoft.graph.conflictBehavior`)
   * @throws GraphHttpException 2xx 외 응답
   * @throws MailSyncException 네트워크 실패·uploadUrl 이 없는 응답
   */
  public UploadSession createUploadSession(
      String accessToken, String path, String conflictBehavior) {
    byte[] json =
        toJsonBytes(
            Map.of(
                "item",
                Map.of("@microsoft.graph.conflictBehavior", conflictBehavior),
                "deferCommit",
                true));
    Fetched resp =
        sendForStatus(
            "createUploadSession",
            () ->
                authorized(GRAPH_BASE_URL + path, accessToken)
                    .header("Content-Type", "application/json")
                    .timeout(REQUEST_TIMEOUT)
                    .POST(HttpRequest.BodyPublishers.ofByteArray(json)));
    JsonNode session = readJson("createUploadSession", resp);
    String uploadUrl = session.path("uploadUrl").asString("");
    if (uploadUrl.isBlank()) {
      throw new MailSyncException("Graph 업로드 세션 응답에 uploadUrl 없음");
    }
    return new UploadSession(uploadUrl);
  }

  /**
   * 업로드 세션에 한 조각을 PUT 한다(WP-3310). 사전 인증 주소라 Authorization 을 보내지 않는다.
   *
   * @param chunk 이번 조각
   * @param offset 파일 안에서 조각이 시작하는 위치
   * @param totalSize 파일 전체 크기
   * @throws GraphHttpException 2xx 외 응답(이미 받은 범위는 416)
   * @throws MailSyncException 네트워크 실패
   */
  public UploadProgress putUploadChunk(
      String uploadUrl, byte[] chunk, long offset, long totalSize) {
    Fetched resp =
        sendForStatus(
            "putUploadChunk",
            () ->
                HttpRequest.newBuilder()
                    .uri(URI.create(uploadUrl))
                    .header("Content-Type", "application/octet-stream")
                    .header(
                        "Content-Range",
                        "bytes " + offset + "-" + (offset + chunk.length - 1) + "/" + totalSize)
                    .timeout(UPLOAD_TIMEOUT)
                    .PUT(HttpRequest.BodyPublishers.ofByteArray(chunk)));
    // 마지막 조각의 202 는 더 받을 범위가 없으면 본문·nextExpectedRanges 를 빼고 올 수 있다 — 「다 받음」으로 본다
    boolean lastChunk = offset + chunk.length == totalSize;
    if (lastChunk && resp.status() == 202 && lacksRanges("putUploadChunk", resp)) {
      return new UploadProgress(null, null);
    }
    return uploadProgress("putUploadChunk", resp);
  }

  /**
   * 업로드 세션이 어디까지 받았는지 묻는다(WP-3310 — 이어 올리기). 바이트를 모두 받은 세션은 본문·nextExpectedRanges 없이 답할 수 있어 「다
   * 받음」으로 본다 — 오류로 보면 확정이 실패한 뒤 「다시 시도」가 매번 여기서 막힌다. 실제로 덜 받았더라도 확정이 거절되고 파일은 생기지 않는다.
   *
   * @throws GraphHttpException 2xx 외 응답(만료된 세션은 404)
   * @throws MailSyncException 네트워크 실패
   */
  public UploadProgress uploadStatus(String uploadUrl) {
    Fetched resp =
        sendForStatus(
            "uploadStatus",
            () ->
                HttpRequest.newBuilder().uri(URI.create(uploadUrl)).timeout(REQUEST_TIMEOUT).GET());
    if (lacksRanges("uploadStatus", resp)) {
      return new UploadProgress(null, null);
    }
    return uploadProgress("uploadStatus", resp);
  }

  /**
   * 다 올린 세션을 확정해 파일을 만든다(WP-3310 — 빈 본문 POST). {@link #sendDraft} 와 같은 까닭(HTTP/2 빈 본문의 411)으로
   * HTTP/1.1 로 보낸다.
   *
   * @return 만든 driveItem
   * @throws GraphHttpException 2xx 외 응답(같은 이름은 409)
   * @throws MailSyncException 네트워크 실패
   */
  public JsonNode completeUpload(String uploadUrl) {
    Fetched resp =
        sendForStatus(
            "completeUpload",
            () ->
                HttpRequest.newBuilder()
                    .uri(URI.create(uploadUrl))
                    .version(HttpClient.Version.HTTP_1_1)
                    .timeout(COMPLETE_TIMEOUT)
                    .POST(HttpRequest.BodyPublishers.noBody()));
    return requireDriveItem("completeUpload", readJson("completeUpload", resp));
  }

  /**
   * 업로드 세션을 버린다(WP-3310). 404 는 이미 없는 세션이라 성공으로 본다.
   *
   * @throws GraphHttpException 2xx·404 외 응답
   * @throws MailSyncException 네트워크 실패
   */
  public void cancelUpload(String uploadUrl) {
    try {
      sendForStatus(
          "cancelUpload",
          () ->
              HttpRequest.newBuilder().uri(URI.create(uploadUrl)).timeout(REQUEST_TIMEOUT).DELETE(),
          404);
    } catch (GraphHttpException e) {
      if (e.status() != 404) {
        throw e;
      }
    }
  }

  /**
   * 파일 내용을 한 번에 올린다(WP-3310 — 빈 파일은 업로드 세션을 쓸 수 없다). 빈 본문에도 Content-Length 가 붙게 HTTP/1.1 로 보낸다.
   *
   * @return 만든 driveItem
   * @throws GraphHttpException 2xx 외 응답
   * @throws MailSyncException 네트워크 실패
   */
  public JsonNode putContent(String accessToken, String path, byte[] content) {
    Fetched resp =
        sendForStatus(
            "putContent",
            () ->
                authorized(GRAPH_BASE_URL + path, accessToken)
                    .version(HttpClient.Version.HTTP_1_1)
                    .header("Content-Type", "application/octet-stream")
                    .timeout(REQUEST_TIMEOUT)
                    .PUT(HttpRequest.BodyPublishers.ofByteArray(content)));
    return requireDriveItem("putContent", readJson("putContent", resp));
  }

  /**
   * 폴더를 만든다(WP-3356). 같은 이름이 있으면 덮거나 번호를 붙이지 않고 409 로 실패시킨다.
   *
   * @param childrenPath 부모의 children Graph 상대경로
   * @return 만든 driveItem
   * @throws GraphHttpException 2xx 외 응답
   * @throws MailSyncException 네트워크 실패·id 없는 응답
   */
  public JsonNode createFolder(String accessToken, String childrenPath, String name) {
    byte[] json =
        toJsonBytes(
            Map.of("name", name, "folder", Map.of(), "@microsoft.graph.conflictBehavior", "fail"));
    Fetched resp =
        sendForStatus(
            "createFolder",
            () ->
                authorized(GRAPH_BASE_URL + childrenPath, accessToken)
                    .header("Content-Type", "application/json")
                    .timeout(REQUEST_TIMEOUT)
                    .POST(HttpRequest.BodyPublishers.ofByteArray(json)));
    return requireDriveItem("createFolder", readJson("createFolder", resp));
  }

  /**
   * 항목 이름을 바꾼다(WP-3356).
   *
   * @return 바뀐 driveItem
   * @throws GraphHttpException 2xx 외 응답
   * @throws MailSyncException 네트워크 실패·id 없는 응답
   */
  public JsonNode renameItem(String accessToken, String itemPath, String name) {
    byte[] json = toJsonBytes(Map.of("name", name));
    Fetched resp =
        sendForStatus(
            "renameItem",
            () ->
                authorized(GRAPH_BASE_URL + itemPath, accessToken)
                    .header("Content-Type", "application/json")
                    .timeout(REQUEST_TIMEOUT)
                    .method("PATCH", HttpRequest.BodyPublishers.ofByteArray(json)));
    return requireDriveItem("renameItem", readJson("renameItem", resp));
  }

  /**
   * 항목을 지운다(WP-3356) — Microsoft 휴지통으로 간다. 잠금을 넘는 헤더는 싣지 않는다. {@link #delete} 와 달리 404 도 오류로 올려
   * 호출부가 「이미 없음」을 알린다.
   *
   * @throws GraphHttpException 2xx 외 응답
   * @throws MailSyncException 네트워크 실패
   */
  public void deleteItem(String accessToken, String itemPath) {
    sendForStatus(
        "deleteItem",
        () -> authorized(GRAPH_BASE_URL + itemPath, accessToken).timeout(REQUEST_TIMEOUT).DELETE());
  }

  /**
   * 항목을 같은 드라이브의 다른 폴더로 옮긴다(WP-3357). 옮길 곳에 같은 이름이 있을 때의 동작은 Graph 문서에 없어, 덮거나 번호를 붙이지 않고 실패시키도록 함께
   * 적는다.
   *
   * @param targetFolderId 옮길 곳 폴더의 실제 id(루트도 {@code root} 별칭이 아니라 id)
   * @return 옮긴 driveItem
   * @throws GraphHttpException 2xx 외 응답
   * @throws MailSyncException 네트워크 실패·id 없는 응답
   */
  public JsonNode moveItem(String accessToken, String itemPath, String targetFolderId) {
    byte[] json =
        toJsonBytes(
            Map.of(
                "parentReference",
                Map.of("id", targetFolderId),
                "@microsoft.graph.conflictBehavior",
                "fail"));
    Fetched resp =
        sendForStatus(
            "moveItem",
            () ->
                authorized(GRAPH_BASE_URL + itemPath, accessToken)
                    .header("Content-Type", "application/json")
                    .timeout(REQUEST_TIMEOUT)
                    .method("PATCH", HttpRequest.BodyPublishers.ofByteArray(json)));
    return requireDriveItem("moveItem", readJson("moveItem", resp));
  }

  /**
   * 복사 확인 주소(Location). 인증 없이 열리는 비밀 주소라 객체를 통째로 로그에 남겨도 새지 않게 가린다.
   *
   * @param url 확인 주소
   */
  public record CopyMonitor(String url) {
    @Override
    public String toString() {
      return "CopyMonitor[url=***]";
    }
  }

  /**
   * 복사 진행 상태.
   *
   * @param errorCode FAILED 일 때의 Graph 오류 코드(응답에 없으면 null)
   */
  public record CopyStatus(State state, String errorCode) {
    /** 진행 중·끝남·실패. */
    public enum State {
      RUNNING,
      DONE,
      FAILED
    }
  }

  /**
   * 항목 복사를 접수한다(WP-3357) — 다른 드라이브로도 된다. 같은 이름이 있으면 번호를 붙이게 한다. Microsoft 는 접수만 하고 끝났는지는 확인 주소에 물어야
   * 한다({@link #copyStatus}).
   *
   * @param targetFolderId 복사할 곳 폴더의 실제 id
   * @throws GraphHttpException 2xx 외 응답
   * @throws MailSyncException 네트워크 실패·확인 주소가 없거나 https 가 아닌 응답(접수됐는지 모른다)
   */
  public CopyMonitor copyItem(
      String accessToken, String itemPath, String targetDriveId, String targetFolderId) {
    byte[] json =
        toJsonBytes(
            Map.of("parentReference", Map.of("driveId", targetDriveId, "id", targetFolderId)));
    Fetched resp =
        sendForStatus(
            "copyItem",
            () ->
                authorized(
                        GRAPH_BASE_URL
                            + itemPath
                            + "/copy?@microsoft.graph.conflictBehavior=rename",
                        accessToken)
                    .header("Content-Type", "application/json")
                    .timeout(REQUEST_TIMEOUT)
                    .POST(HttpRequest.BodyPublishers.ofByteArray(json)));
    String location = resp.headers().firstValue("Location").orElse("");
    if (!location.startsWith("https://")) {
      throw new MailSyncException("Graph copyItem 응답에 확인 주소가 없음");
    }
    return new CopyMonitor(location);
  }

  /**
   * 복사 확인 주소에 상태를 묻는다(WP-3357). 주소 자체가 권한이라 Authorization 을 보내지 않는다. 본문에 {@code status} 문자열이 있으면
   * HTTP 상태와 상관없이 그것으로 판정하고, 없으면 3xx 는 끝남(결과 항목 주소로 보내는 응답 — 따라가지 않는다), 2xx 는 진행 중이다.
   *
   * @throws GraphHttpException 상태를 말하지 않은 그 밖의 응답
   * @throws MailSyncException 네트워크 실패
   */
  public CopyStatus copyStatus(String monitorUrl) {
    Fetched resp =
        send(
            "copyStatus",
            () ->
                HttpRequest.newBuilder()
                    .uri(URI.create(monitorUrl))
                    .timeout(REQUEST_TIMEOUT)
                    .GET());
    // 복사가 끝났는지는 본문이 말한다 — 못 읽었으면 상태로 짐작하지 않고 다시 묻게 한다
    JsonNode body = copyStatusBody(bodyText("copyStatus", resp));
    int status = resp.status();
    // 문자열일 때만 복사 상태다 — 오류 본문의 숫자 status 를 진행 중으로 읽으면 끝없이 다시 묻는다
    if (body != null && body.path("status").isString()) {
      return switch (body.path("status").asString("")) {
        case "completed" -> new CopyStatus(CopyStatus.State.DONE, null);
        case "failed", "deleteFailed" ->
            new CopyStatus(CopyStatus.State.FAILED, copyErrorCode(body.path("error")));
        default -> new CopyStatus(CopyStatus.State.RUNNING, null);
      };
    }
    if (status >= 300 && status < 400) {
      return new CopyStatus(CopyStatus.State.DONE, null);
    }
    if (resp.isSuccess()) {
      return new CopyStatus(CopyStatus.State.RUNNING, null);
    }
    String errorCode = extractErrorCode(resp.errorText());
    log.warn("Graph 호출 오류: op=copyStatus status={} errorCode={}", status, errorCode);
    throw new GraphHttpException(status, errorCode);
  }

  /** 확인 응답 본문 — 비었거나 JSON 이 아니면 null(HTTP 상태로 판정한다). */
  private JsonNode copyStatusBody(String body) {
    try {
      return mapper.readTree(body);
    } catch (JacksonException e) {
      return null;
    }
  }

  /** 복사 실패 코드 — {@code error.code}, 없으면 {@code error.details[]} 의 첫 {@code code}, 없으면 null. */
  private static String copyErrorCode(JsonNode error) {
    if (error.path("code").isString()) {
      return error.path("code").asString("");
    }
    for (JsonNode detail : error.path("details")) {
      if (detail.path("code").isString()) {
        return detail.path("code").asString("");
      }
    }
    return null;
  }

  /**
   * driveItem 하나를 읽는다(WP-3356, 정리 전 사전 조회). 쓰기 요청이 이 답을 기다리므로 공용 {@link #get} 보다 짧은 제한 시간을 쓴다.
   *
   * @throws GraphHttpException 2xx 외 응답
   * @throws MailSyncException 네트워크 실패·해석 실패
   */
  public JsonNode getItem(String accessToken, String itemPath) {
    Fetched resp =
        sendForStatus(
            "getItem",
            () ->
                authorized(GRAPH_BASE_URL + itemPath, accessToken)
                    .timeout(REQUEST_TIMEOUT)
                    .header("Accept", "application/json")
                    .GET());
    return readJson("getItem", resp);
  }

  /** Bearer 인증을 붙인 요청 빌더. */
  private static HttpRequest.Builder authorized(String url, String accessToken) {
    return HttpRequest.newBuilder()
        .uri(URI.create(url))
        .header("Authorization", "Bearer " + accessToken);
  }

  /**
   * 상태를 가리지 않고 한 번 보낸다(WP-3310 업로드, WP-3357 복사 확인). 요청 만들기까지 여기서 감싸는 까닭: JDK 의 URI 오류·네트워크 오류 문구에는
   * 요청 주소가 그대로 들어갈 수 있어, 원인 예외를 잇지 않고 종류 이름만 남긴다. 로그에도 작업 이름·상태·오류 코드만 적는다.
   */
  private Fetched send(String op, Supplier<HttpRequest.Builder> request) {
    try {
      return exchange(request.get().build());
    } catch (IllegalArgumentException e) {
      throw new MailSyncException("Graph " + op + " 요청 주소가 올바르지 않음");
    } catch (IOException e) {
      throw networkError(op, e);
    } catch (InterruptedException e) {
      Thread.currentThread().interrupt();
      throw new MailSyncException("Graph " + op + " 요청이 중단됨");
    }
  }

  /** 네트워크 오류 예외 — 원인을 잇지 않고 종류 이름만 남긴다({@link #send}). */
  private static MailSyncException networkError(String op, IOException e) {
    log.warn("Graph 호출 네트워크 오류: op={} error={}", op, e.getClass().getSimpleName());
    return new MailSyncException("Graph " + op + " 네트워크 오류: " + e.getClass().getSimpleName());
  }

  /** {@link #send} 뒤 2xx 외 응답을 {@link GraphHttpException} 으로 올린다. */
  private Fetched sendForStatus(String op, Supplier<HttpRequest.Builder> request) {
    return sendForStatus(op, request, 0);
  }

  /**
   * {@link #sendForStatus(String, Supplier)} 와 같되, 호출부가 정상으로 보는 상태({@code expected})는 경고 로그를 남기지
   * 않는다.
   */
  private Fetched sendForStatus(String op, Supplier<HttpRequest.Builder> request, int expected) {
    Fetched resp = send(op, request);
    int status = resp.status();
    if (!resp.isSuccess()) {
      String errorCode = extractErrorCode(resp.errorText());
      if (status != expected) {
        log.warn("Graph 호출 오류: op={} status={} errorCode={}", op, status, errorCode);
      }
      throw new GraphHttpException(status, errorCode);
    }
    return resp;
  }

  /** 본문이 답인 호출의 본문 — 읽지 못했으면 네트워크 오류로 던진다. */
  private static String bodyText(String op, Fetched resp) {
    try {
      return resp.text();
    } catch (IOException e) {
      throw networkError(op, e);
    }
  }

  /** 2xx 응답 본문을 JSON 객체로 읽는다 — 해석 오류 문구에도 본문(업로드 주소)이 섞일 수 있어 원인을 잇지 않는다. */
  private JsonNode readJson(String op, Fetched resp) {
    String body = bodyText(op, resp);
    try {
      JsonNode node = mapper.readTree(body);
      if (node.isObject()) {
        return node;
      }
    } catch (JacksonException e) {
      // 아래의 공통 오류로 던진다
    }
    throw new MailSyncException("Graph " + op + " 응답을 읽지 못함");
  }

  /**
   * 업로드 완료 응답이 파일 정보(id 있는 driveItem)인지 확인한다(WP-3310) — 2xx 여도 빈 객체나 `nextExpectedRanges` 만 온 202 를
   * 업로드 성공으로 보지 않는다. 오류 문구에는 작업 이름만 담는다.
   */
  private static JsonNode requireDriveItem(String op, JsonNode node) {
    if (node.path("id").asString("").isEmpty()) {
      throw new MailSyncException("Graph " + op + " 응답에 파일 정보가 없음");
    }
    return node;
  }

  /** 남은 범위(nextExpectedRanges)를 말하지 않은 응답인가 — 본문이 비었거나 그 칸이 없다. JSON 이 아닌 본문은 오류로 던진다(WP-3310). */
  private boolean lacksRanges(String op, Fetched resp) {
    return bodyText(op, resp).isBlank() || !readJson(op, resp).has("nextExpectedRanges");
  }

  /**
   * 조각 PUT·상태 조회 응답을 진행 상태로 바꾼다(WP-3310). 상태 조회는 200 으로도 `nextExpectedRanges` 를 주므로 상태 코드보다 이 필드를
   * 먼저 본다.
   */
  private UploadProgress uploadProgress(String op, Fetched resp) {
    JsonNode body = readJson(op, resp);
    JsonNode ranges = body.get("nextExpectedRanges");
    if (ranges != null) {
      if (ranges.isEmpty()) {
        return new UploadProgress(null, null);
      }
      // "26-" 또는 "26-99" — 첫 범위의 시작만 쓴다
      String first = ranges.get(0).asString("");
      try {
        return new UploadProgress(Long.parseLong(first.split("-", 2)[0]), null);
      } catch (NumberFormatException e) {
        throw new MailSyncException("Graph " + op + " 응답의 범위를 읽지 못함");
      }
    }
    // 완료로 보려면 driveItem 의 id 가 있어야 한다 — 빈 200 을 완료로 믿지 않는다
    if ((resp.status() == 200 || resp.status() == 201) && body.has("id")) {
      return new UploadProgress(null, body);
    }
    throw new MailSyncException("Graph " + op + " 응답에 nextExpectedRanges·id 없음");
  }

  /** 요청 본문을 JSON 바이트로 직렬화한다(문자열을 거치지 않아 큰 contentBytes 복사를 줄인다) — 실패는 쓰기 실패로 던진다. */
  private byte[] toJsonBytes(Object body) {
    try {
      return mapper.writeValueAsBytes(body);
    } catch (JacksonException e) {
      throw new MailSendException("Graph 요청 직렬화 실패", e);
    }
  }

  /** 응답 JSON 의 필수 문자열 필드 — 없으면 쓰기 실패. */
  private static String requireText(JsonNode node, String field, String op) {
    JsonNode v = node.path(field);
    if (!v.isString() || v.asString("").isBlank()) {
      throw new MailSendException("Graph " + op + " 응답에 " + field + " 없음");
    }
    return v.asString("");
  }

  /**
   * Graph 리소스에 PATCH 요청을 전송한다(예: 메시지 isRead 갱신).
   *
   * @param accessToken Mail.ReadWrite scope 를 포함한 유효 access_token(평문)
   * @param path Graph 상대경로(예: "/me/messages/{id}")
   * @param jsonBody application/json 본문
   * @throws MailSendException 2xx 외 응답 또는 네트워크 실패
   */
  public void patch(String accessToken, String path, String jsonBody) {
    HttpRequest req =
        HttpRequest.newBuilder()
            .uri(URI.create(GRAPH_BASE_URL + path))
            .header("Authorization", "Bearer " + accessToken)
            .header("Content-Type", "application/json")
            .method("PATCH", HttpRequest.BodyPublishers.ofString(jsonBody))
            .build();
    sendWrite(req, "patch");
  }

  /**
   * Graph 리소스에 POST(application/json) 요청을 전송하고 2xx 응답 바디를 역직렬화한다.
   *
   * @param accessToken 유효 access_token(평문)
   * @param path Graph 상대경로(예: "/me/calendars/{id}/events")
   * @param jsonBody application/json 본문
   * @param type 응답 역직렬화 타입
   * @return 역직렬화된 응답
   * @throws MailSendException 2xx 외 응답 또는 네트워크 실패
   */
  public <T> T post(String accessToken, String path, String jsonBody, Class<T> type) {
    return post(accessToken, path, jsonBody, type, null);
  }

  /**
   * {@link #post(String, String, String, Class)} 에 요청 타임아웃(null 이면 없음)을 더한 형태. 타임아웃은 네트워크 오류로 던진다.
   */
  private <T> T post(
      String accessToken, String path, String jsonBody, Class<T> type, Duration timeout) {
    return post(
        accessToken,
        path,
        "application/json",
        HttpRequest.BodyPublishers.ofString(jsonBody),
        type,
        timeout);
  }

  /** POST 공통 — 본문 형식·발행자를 받아 보내고 2xx 응답 바디를 역직렬화한다(WP-574 초안·첨부 요청도 이 길을 쓴다). */
  private <T> T post(
      String accessToken,
      String path,
      String contentType,
      HttpRequest.BodyPublisher body,
      Class<T> type,
      Duration timeout) {
    HttpRequest.Builder b =
        HttpRequest.newBuilder()
            .uri(URI.create(GRAPH_BASE_URL + path))
            .header("Authorization", "Bearer " + accessToken)
            .header("Content-Type", contentType)
            .header("Accept", "application/json")
            .POST(body);
    if (timeout != null) {
      b.timeout(timeout);
    }
    HttpRequest req = b.build();
    try {
      Fetched resp = exchange(req);
      if (!resp.isSuccess()) {
        // 경로를 함께 남겨 어느 요청(초안 생성·첨부·업로드 세션 등)이 실패했는지 로그로 알게 한다(WP-1728). 예외 문구는 응답으로 나갈 수 있어 그대로 둔다
        log.error(
            "Graph post 오류: path={} status={} errorCode={}",
            path,
            resp.status(),
            extractErrorCode(resp.errorText()));
        throw new MailSendException("Graph post 실패: " + resp.status());
      }
      return mapper.readValue(resp.text(), type);
    } catch (MailSendException e) {
      throw e;
    } catch (IOException | JacksonException e) {
      // Jackson 3 의 해석 오류는 IOException 이 아니라 따로 잡는다 — Jackson 2 때처럼 같은 오류로 바꾼다(WP-1609).
      throw new MailSendException("Graph post 네트워크 오류", e);
    } catch (InterruptedException e) {
      Thread.currentThread().interrupt();
      throw new MailSendException("Graph post 요청이 중단됨", e);
    }
  }

  /**
   * WP-187 Graph JSON batch(POST /$batch, 최대 20건). 최상위 응답이 2xx 가 아니면 예외(호출 측이 대기 유지), 2xx 면 항목별 상태를
   * 돌려준다 — 항목별 429 등은 호출 측이 판정한다. 응답 순서는 요청과 다를 수 있으므로 id 를 그대로 돌려준다.
   *
   * @param accessToken 유효 access_token(평문)
   * @param requests 배치 요청(최대 20건 — 호출 측이 자른다)
   * @return 항목별 (id, status)
   * @throws MailSendException 최상위 2xx 외 응답·네트워크 실패·직렬화 실패
   */
  public List<GraphBatchResponse> batch(String accessToken, List<GraphBatchRequest> requests) {
    List<Map<String, Object>> reqs =
        requests.stream()
            .map(
                r -> {
                  // 배치 규약: body 가 있으면 Content-Type 헤더가 필수. 본문이 없는 요청(GET — WP-1682 휴지통 메일 위치 확인)은
                  // body·headers 를 싣지 않는다.
                  Map<String, Object> m = new LinkedHashMap<>();
                  m.put("id", r.id());
                  m.put("method", r.method());
                  m.put("url", r.url());
                  if (r.body() != null) {
                    m.put("headers", Map.of("Content-Type", "application/json"));
                    m.put("body", r.body());
                  }
                  return m;
                })
            .toList();
    String json;
    try {
      json = mapper.writeValueAsString(Map.of("requests", reqs));
    } catch (JacksonException e) {
      throw new MailSendException("Graph batch 직렬화 실패", e);
    }
    // 공용 HttpClient 에는 연결 제한(10초)만 있고 요청 타임아웃은 호출마다 정한다 — 걸린 요청이 읽음 역동기화 계정 리스(WP-188)보다 오래 끌지 않게
    // 끊는다
    JsonNode resp = post(accessToken, "/$batch", json, JsonNode.class, BATCH_TIMEOUT);
    List<GraphBatchResponse> out = new ArrayList<>();
    for (JsonNode n : resp.path("responses")) {
      // 항목 본문은 옮기기(WP-962)처럼 결과 값이 필요한 요청을 위해 함께 싣는다
      out.add(
          new GraphBatchResponse(
              n.path("id").asString(""),
              n.path("status").asInt(0),
              batchItemBody(n),
              retryAfterSeconds(n.path("headers"))));
    }
    return out;
  }

  /** `$batch` 항목 응답의 본문 — 없거나 null 이면 null. */
  private static JsonNode batchItemBody(JsonNode item) {
    JsonNode body = item.get("body");
    return body == null || body.isNull() ? null : body;
  }

  /**
   * 항목 응답 헤더의 {@code Retry-After}(초) — WP-1682 휴지통 비우기가 429·503·504 항목을 그만큼 기다려 다시 보낸다. HTTP 헤더 이름은
   * 대소문자를 가리지 않으므로 이름을 무시하고 찾는다. 없거나 0 이상 정수가 아니면(HTTP 날짜 형식 포함) null — 호출 측이 기본 대기를 쓴다.
   */
  private static Integer retryAfterSeconds(JsonNode headers) {
    if (!headers.isObject()) {
      return null;
    }
    for (Map.Entry<String, JsonNode> h : headers.properties()) {
      if ("Retry-After".equalsIgnoreCase(h.getKey())) {
        try {
          int sec = Integer.parseInt(h.getValue().asString("").trim());
          return sec >= 0 ? sec : null;
        } catch (NumberFormatException e) {
          return null;
        }
      }
    }
    return null;
  }

  /**
   * Graph 리소스에 DELETE 요청을 전송한다. 멱등 삭제이므로 404(이미 없음)는 성공으로 간주한다.
   *
   * @param accessToken 유효 access_token(평문)
   * @param path Graph 상대경로(예: "/me/events/{id}")
   * @throws MailSendException 2xx·404 외 응답 또는 네트워크 실패
   */
  public void delete(String accessToken, String path) {
    HttpRequest req =
        HttpRequest.newBuilder()
            .uri(URI.create(GRAPH_BASE_URL + path))
            .header("Authorization", "Bearer " + accessToken)
            .DELETE()
            .build();
    try {
      HttpResponse<String> resp = http.send(req, HttpResponse.BodyHandlers.ofString());
      int sc = resp.statusCode();
      // 404 = 이미 삭제됨 → 삭제의 목표 상태이므로 성공 취급
      if (sc == 404) return;
      if (sc < 200 || sc >= 300) {
        log.error("Graph delete 오류: status={} errorCode={}", sc, extractErrorCode(resp.body()));
        throw new MailSendException("Graph delete 실패: " + sc);
      }
    } catch (MailSendException e) {
      throw e;
    } catch (IOException e) {
      throw new MailSendException("Graph delete 네트워크 오류", e);
    } catch (InterruptedException e) {
      Thread.currentThread().interrupt();
      throw new MailSendException("Graph delete 요청이 중단됨", e);
    }
  }

  /** 쓰기 요청 공통 전송 — 2xx 외에는 민감정보 없이 코드만 로그하고 MailSendException. */
  private void sendWrite(HttpRequest req, String op) {
    try {
      // 응답 본문은 쓰지 않는다 — 2xx 를 받았으면 본문을 잃어도 처리된 것이라, 실패로 보고 다시 보내 중복시키지 않는다(WP-3441)
      Fetched resp = exchange(req);
      if (!resp.isSuccess()) {
        log.error(
            "Graph 쓰기 오류: op={} status={} errorCode={}",
            op,
            resp.status(),
            extractErrorCode(resp.errorText()));
        throw new MailSendException("Graph " + op + " 실패: " + resp.status());
      }
    } catch (MailSendException e) {
      throw e;
    } catch (IOException e) {
      throw new MailSendException("Graph " + op + " 네트워크 오류", e);
    } catch (InterruptedException e) {
      Thread.currentThread().interrupt();
      throw new MailSendException("Graph " + op + " 요청이 중단됨", e);
    }
  }

  /** AAD 토큰 엔드포인트에 form-urlencoded POST. */
  private TokenResponse postToken(String formBody) {
    String tokenUrl =
        "https://login.microsoftonline.com/" + props.tenantId() + "/oauth2/v2.0/token";
    HttpRequest req =
        HttpRequest.newBuilder()
            .uri(URI.create(tokenUrl))
            .header("Content-Type", "application/x-www-form-urlencoded")
            .POST(HttpRequest.BodyPublishers.ofString(formBody))
            .timeout(TOKEN_TIMEOUT)
            .build();
    try {
      // 오류 본문을 잃으면 동의 필요와 토큰 만료를 가릴 수 없다 — 계정 재연결로 잘못 안내하지 않게 네트워크 오류로 끝낸다(WP-3441)
      Fetched resp = exchange(req);
      String body = resp.text();
      if (!resp.isSuccess()) {
        // 응답 바디 전체 대신 error 코드만 추출 — client_secret 에코·토큰 힌트 등 민감 정보 로그 노출 방지
        log.error("AAD 토큰 오류: status={} errorCode={}", resp.status(), extractErrorCode(body));
        throw aadError(resp.status(), body);
      }
      AadTokenJson json = mapper.readValue(body, AadTokenJson.class);
      return new TokenResponse(
          json.accessToken(),
          json.refreshToken(),
          json.expiresIn() != null ? json.expiresIn() : 3600L,
          json.idToken());
    } catch (MailSyncException e) {
      throw e;
    } catch (IOException | JacksonException e) {
      // Jackson 3 의 해석 오류는 IOException 이 아니라 따로 잡는다 — Jackson 2 때처럼 같은 오류로 바꾼다(WP-1609).
      throw new MailSyncException("AAD 토큰 네트워크 오류", e);
    } catch (InterruptedException e) {
      Thread.currentThread().interrupt();
      throw new MailSyncException("AAD 토큰 요청이 중단됨", e);
    }
  }

  /** AAD 오류 본문에서 error·suberror·error_codes(65001) 만 읽어 예외로 만든다 — 설명문 등 나머지는 읽지 않는다(WP-2991). */
  private AadTokenException aadError(int status, String body) {
    String sub = null;
    boolean consent65001 = false;
    try {
      JsonNode root = mapper.readTree(body);
      JsonNode s = root.path("suberror");
      sub = s.isString() ? s.asString("") : null;
      for (JsonNode c : root.path("error_codes")) {
        if (c.asInt(0) == 65001) {
          consent65001 = true;
        }
      }
    } catch (Exception ignored) {
      // 파싱 실패 시 상세 없음
    }
    return new AadTokenException(status, extractErrorCode(body), sub, consent65001);
  }

  /**
   * 에러 응답 바디에서 안전한 오류 코드만 추출한다.
   *
   * <p>Graph API: {"error":{"code":"...","message":"..."}} AAD: {"error":"invalid_grant",...} JSON
   * 파싱 실패 또는 코드 필드 부재 시 null 반환 — 바디 전체는 절대 반환하지 않는다.
   */
  private String extractErrorCode(String body) {
    try {
      tools.jackson.databind.JsonNode root = mapper.readTree(body);
      // Graph API 형식: error.code
      tools.jackson.databind.JsonNode errorNode = root.path("error");
      if (errorNode.isObject()) {
        tools.jackson.databind.JsonNode code = errorNode.path("code");
        return code.isString() ? code.asString("") : null;
      }
      // AAD 형식: error (문자열)
      if (errorNode.isString()) {
        return errorNode.asString("");
      }
    } catch (Exception ignored) {
      // 파싱 실패 시 코드 없음 — 바디 전체 노출 방지
    }
    return null;
  }

  /** Map 을 application/x-www-form-urlencoded 형식으로 직렬화한다. */
  private static String buildFormBody(Map<String, String> params) {
    StringBuilder sb = new StringBuilder();
    for (Map.Entry<String, String> entry : params.entrySet()) {
      if (!sb.isEmpty()) sb.append('&');
      sb.append(URLEncoder.encode(entry.getKey(), StandardCharsets.UTF_8));
      sb.append('=');
      sb.append(URLEncoder.encode(entry.getValue(), StandardCharsets.UTF_8));
    }
    return sb.toString();
  }
}
