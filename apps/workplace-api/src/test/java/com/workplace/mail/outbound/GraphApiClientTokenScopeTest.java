package com.workplace.mail.outbound;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.Mockito.doReturn;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.times;
import static org.mockito.Mockito.verify;

import com.workplace.mail.config.M365GraphProperties;
import com.workplace.mail.exception.AadTokenException;
import com.workplace.mail.exception.GraphHttpException;
import com.workplace.mail.exception.MailSyncException;
import java.io.ByteArrayInputStream;
import java.io.ByteArrayOutputStream;
import java.io.InputStream;
import java.net.URLDecoder;
import java.net.http.HttpClient;
import java.net.http.HttpHeaders;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import java.nio.ByteBuffer;
import java.nio.charset.StandardCharsets;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.Flow;
import java.util.concurrent.TimeUnit;
import org.junit.jupiter.api.Test;
import org.mockito.ArgumentCaptor;
import tools.jackson.databind.json.JsonMapper;

/**
 * GraphApiClient 의 범위 지정 토큰 갱신({@code refreshWithScope})과 원문 스트림({@code openStream}) 단위
 * 테스트(WP-2991).
 */
class GraphApiClientTokenScopeTest {

  private final M365GraphProperties props =
      new M365GraphProperties("cid", "tid", "sec", "http://r");

  private GraphApiClient api(HttpClient http) {
    return new GraphApiClient(http, JsonMapper.builderWithJackson2Defaults().build(), props);
  }

  /** 지정 상태·바디를 돌려주는 문자열 응답 스텁 클라이언트. */
  @SuppressWarnings("unchecked")
  private HttpClient stringClient(int status, String body) throws Exception {
    HttpResponse<String> resp = mock(HttpResponse.class);
    doReturn(status).when(resp).statusCode();
    doReturn(body).when(resp).body();
    HttpClient http = mock(HttpClient.class);
    doReturn(resp).when(http).send(any(), any());
    return http;
  }

  @SuppressWarnings("unchecked")
  private HttpResponse<InputStream> streamResp(
      int status, byte[] body, Map<String, List<String>> headers) {
    HttpResponse<InputStream> resp = mock(HttpResponse.class);
    doReturn(status).when(resp).statusCode();
    doReturn(new ByteArrayInputStream(body)).when(resp).body();
    doReturn(HttpHeaders.of(headers, (a, b) -> true)).when(resp).headers();
    return resp;
  }

  /** 마지막으로 보낸 요청을 캡처한다. */
  private static List<HttpRequest> sent(HttpClient http, int times) throws Exception {
    ArgumentCaptor<HttpRequest> cap = ArgumentCaptor.forClass(HttpRequest.class);
    verify(http, times(times)).send(cap.capture(), any());
    return cap.getAllValues();
  }

  /** 요청 본문을 폼 파라미터 맵으로 읽는다(URL 디코드). */
  private static Map<String, String> form(HttpRequest req) throws Exception {
    ByteArrayOutputStream out = new ByteArrayOutputStream();
    CompletableFuture<Void> done = new CompletableFuture<>();
    req.bodyPublisher()
        .orElseThrow()
        .subscribe(
            new Flow.Subscriber<ByteBuffer>() {
              @Override
              public void onSubscribe(Flow.Subscription s) {
                s.request(Long.MAX_VALUE);
              }

              @Override
              public void onNext(ByteBuffer item) {
                byte[] b = new byte[item.remaining()];
                item.get(b);
                out.writeBytes(b);
              }

              @Override
              public void onError(Throwable t) {
                done.completeExceptionally(t);
              }

              @Override
              public void onComplete() {
                done.complete(null);
              }
            });
    done.get(5, TimeUnit.SECONDS);
    Map<String, String> m = new HashMap<>();
    for (String kv : out.toString(StandardCharsets.UTF_8).split("&")) {
      String[] p = kv.split("=", 2);
      m.put(
          URLDecoder.decode(p[0], StandardCharsets.UTF_8),
          URLDecoder.decode(p[1], StandardCharsets.UTF_8));
    }
    return m;
  }

  private static final String OK_TOKEN = "{\"access_token\":\"at\",\"expires_in\":3600}";

  @Test
  void refresh_keeps_mail_calendar_scope() throws Exception {
    HttpClient http = stringClient(200, OK_TOKEN);
    api(http).refresh("rt");
    assertThat(form(sent(http, 1).get(0)).get("scope")).isEqualTo(M365GraphProperties.SCOPE);
  }

  @Test
  void refreshWithScope_sends_given_scope() throws Exception {
    HttpClient http = stringClient(200, OK_TOKEN);
    GraphApiClient.TokenResponse t =
        api(http).refreshWithScope("rt", M365GraphProperties.SHAREPOINT_SCOPE);
    Map<String, String> f = form(sent(http, 1).get(0));
    assertThat(f.get("scope")).isEqualTo("Sites.Read.All Files.Read.All Team.ReadBasic.All");
    assertThat(f.get("grant_type")).isEqualTo("refresh_token");
    assertThat(t.accessToken()).isEqualTo("at");
  }

  @Test
  void refreshWithScope_consent_required() throws Exception {
    HttpClient http =
        stringClient(
            400,
            "{\"error\":\"invalid_grant\",\"suberror\":\"consent_required\",\"error_codes\":[65001]}");
    assertThatThrownBy(() -> api(http).refreshWithScope("rt", "x"))
        .isInstanceOfSatisfying(
            AadTokenException.class,
            e -> {
              assertThat(e.isConsentRequired()).isTrue();
              assertThat(e.status()).isEqualTo(400);
              assertThat(e.errorCode()).isEqualTo("invalid_grant");
              assertThat(e.subError()).isEqualTo("consent_required");
            });
  }

  @Test
  void refreshWithScope_plain_invalid_grant_not_consent() throws Exception {
    // AADSTS50173(재로그인 필요) 같은 동의와 무관한 invalid_grant 는 동의 필요가 아니다
    HttpClient http = stringClient(400, "{\"error\":\"invalid_grant\",\"error_codes\":[50173]}");
    assertThatThrownBy(() -> api(http).refreshWithScope("rt", "x"))
        .isInstanceOfSatisfying(
            AadTokenException.class, e -> assertThat(e.isConsentRequired()).isFalse());
  }

  @Test
  void refreshWithScope_other_error_not_consent() throws Exception {
    HttpClient http = stringClient(500, "{\"error\":\"temporarily_unavailable\"}");
    assertThatThrownBy(() -> api(http).refreshWithScope("rt", "x"))
        .isInstanceOfSatisfying(
            AadTokenException.class, e -> assertThat(e.isConsentRequired()).isFalse());
  }

  @Test
  void openStream_follows_redirect_without_auth() throws Exception {
    HttpResponse<InputStream> redirect =
        streamResp(302, new byte[0], Map.of("Location", List.of("https://dl.example/x")));
    HttpResponse<InputStream> ok =
        streamResp(
            200,
            "abc".getBytes(StandardCharsets.UTF_8),
            Map.of("Content-Type", List.of("application/pdf"), "Content-Length", List.of("3")));
    HttpClient http = mock(HttpClient.class);
    doReturn(redirect).doReturn(ok).when(http).send(any(), any());

    GraphApiClient.GraphStream s = api(http).openStream("tok", "/drives/d/items/i/content");

    assertThat(new String(s.body().readAllBytes(), StandardCharsets.UTF_8)).isEqualTo("abc");
    assertThat(s.contentType()).isEqualTo("application/pdf");
    assertThat(s.contentLength()).isEqualTo(3L);
    List<HttpRequest> reqs = sent(http, 2);
    assertThat(reqs.get(0).headers().firstValue("Authorization")).hasValue("Bearer tok");
    assertThat(reqs.get(1).uri().toString()).isEqualTo("https://dl.example/x");
    assertThat(reqs.get(1).headers().firstValue("Authorization")).isEmpty();
  }

  @Test
  void openStream_follows_308_redirect() throws Exception {
    // 영구 리다이렉트(308)도 따라간다(리뷰 후속)
    HttpResponse<InputStream> redirect =
        streamResp(308, new byte[0], Map.of("Location", List.of("https://dl.example/y")));
    HttpResponse<InputStream> ok = streamResp(200, "z".getBytes(StandardCharsets.UTF_8), Map.of());
    HttpClient http = mock(HttpClient.class);
    doReturn(redirect).doReturn(ok).when(http).send(any(), any());

    GraphApiClient.GraphStream s = api(http).openStream("tok", "/drives/d/items/i/content");

    assertThat(new String(s.body().readAllBytes(), StandardCharsets.UTF_8)).isEqualTo("z");
    List<HttpRequest> reqs = sent(http, 2);
    assertThat(reqs.get(1).uri().toString()).isEqualTo("https://dl.example/y");
    assertThat(reqs.get(1).headers().firstValue("Authorization")).isEmpty();
  }

  @Test
  void openStream_403_throws_graph_http() throws Exception {
    HttpResponse<InputStream> forbidden = streamResp(403, "{}".getBytes(), Map.of());
    HttpClient http = mock(HttpClient.class);
    doReturn(forbidden).when(http).send(any(), any());
    assertThatThrownBy(() -> api(http).openStream("tok", "/x"))
        .isInstanceOfSatisfying(
            GraphHttpException.class, e -> assertThat(e.status()).isEqualTo(403));
  }

  @Test
  void openStream_resolves_relative_location() throws Exception {
    HttpResponse<InputStream> redirect =
        streamResp(302, new byte[0], Map.of("Location", List.of("/other/path")));
    HttpResponse<InputStream> ok = streamResp(200, "a".getBytes(StandardCharsets.UTF_8), Map.of());
    HttpClient http = mock(HttpClient.class);
    doReturn(redirect).doReturn(ok).when(http).send(any(), any());

    api(http).openStream("tok", "/drives/d/items/i/content");

    assertThat(sent(http, 2).get(1).uri().toString())
        .isEqualTo("https://graph.microsoft.com/other/path");
  }

  @Test
  void openStream_rejects_http_redirect_target() throws Exception {
    HttpResponse<InputStream> redirect =
        streamResp(302, new byte[0], Map.of("Location", List.of("http://dl.example/x")));
    HttpClient http = mock(HttpClient.class);
    doReturn(redirect).when(http).send(any(), any());

    assertThatThrownBy(() -> api(http).openStream("tok", "/x"))
        .isInstanceOf(MailSyncException.class);
    verify(http, times(1)).send(any(), any());
  }

  @Test
  void openStream_fourth_redirect_throws() throws Exception {
    HttpResponse<InputStream> redirect =
        streamResp(302, new byte[0], Map.of("Location", List.of("https://dl.example/x")));
    HttpClient http = mock(HttpClient.class);
    doReturn(redirect).when(http).send(any(), any());

    assertThatThrownBy(() -> api(http).openStream("tok", "/x"))
        .isInstanceOf(MailSyncException.class);
    // 최초 요청 + 리다이렉트 3회까지만 보낸다
    verify(http, times(4)).send(any(), any());
  }

  @Test
  void openStream_non_numeric_content_length_is_null() throws Exception {
    HttpResponse<InputStream> ok =
        streamResp(
            200, "a".getBytes(StandardCharsets.UTF_8), Map.of("Content-Length", List.of("abc")));
    HttpClient http = mock(HttpClient.class);
    doReturn(ok).when(http).send(any(), any());

    assertThat(api(http).openStream("tok", "/x").contentLength()).isNull();
  }
}
