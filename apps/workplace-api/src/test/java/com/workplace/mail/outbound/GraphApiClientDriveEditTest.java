package com.workplace.mail.outbound;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.assertj.core.api.Assertions.catchThrowable;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.Mockito.doReturn;
import static org.mockito.Mockito.doThrow;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.verify;

import com.workplace.mail.config.M365GraphProperties;
import com.workplace.mail.exception.GraphHttpException;
import com.workplace.mail.exception.MailSyncException;
import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.PrintWriter;
import java.io.StringWriter;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import java.nio.ByteBuffer;
import java.time.Duration;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.Flow;
import java.util.concurrent.TimeUnit;
import org.junit.jupiter.api.Test;
import org.mockito.ArgumentCaptor;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.json.JsonMapper;

/** GraphApiClient 정리 호출(새 폴더·이름 변경·삭제, WP-3356) 단위 테스트 — 요청 모양·응답 해석·토큰 비노출을 검증한다. */
class GraphApiClientDriveEditTest {

  private static final String BASE = "https://graph.microsoft.com/v1.0";
  private static final String TOKEN = "SECRET-TOKEN";
  private static final String ITEM = "/drives/d1/items/I1";
  private static final String CHILDREN = "/drives/d1/root/children";

  private static final JsonMapper JSON = JsonMapper.builder().build();

  private final M365GraphProperties props = new M365GraphProperties(null, null, null, null);

  /** 지정 상태코드·바디를 돌려주는 HttpClient 스텁. */
  @SuppressWarnings("unchecked")
  private static HttpClient clientReturning(int status, String body) throws Exception {
    HttpResponse<String> resp = mock(HttpResponse.class);
    doReturn(status).when(resp).statusCode();
    doReturn(body).when(resp).body();
    HttpClient http = mock(HttpClient.class);
    doReturn(resp).when(http).send(any(), any());
    return http;
  }

  private GraphApiClient api(HttpClient http) {
    return new GraphApiClient(http, JsonMapper.builderWithJackson2Defaults().build(), props);
  }

  /** 보낸 요청 1건을 캡처한다. */
  private static HttpRequest captured(HttpClient http) throws Exception {
    ArgumentCaptor<HttpRequest> cap = ArgumentCaptor.forClass(HttpRequest.class);
    verify(http).send(cap.capture(), any());
    return cap.getValue();
  }

  /** BodyPublisher 를 구독해 요청 본문을 JSON 으로 읽는다. */
  private static JsonNode bodyOf(HttpRequest req) throws Exception {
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
    return JSON.readTree(out.toByteArray());
  }

  /** 메서드·전체 주소·인증 헤더·타임아웃 공통 단언. */
  private static void assertRequest(HttpRequest req, String method, String path) {
    assertThat(req.method()).isEqualTo(method);
    assertThat(req.uri().toString()).isEqualTo(BASE + path);
    assertThat(req.headers().firstValue("Authorization")).contains("Bearer " + TOKEN);
    assertThat(req.timeout()).contains(Duration.ofSeconds(30));
  }

  @Test
  void create_folder_posts_name_folder_facet_and_fail_conflict() throws Exception {
    HttpClient http = clientReturning(201, "{\"id\":\"F1\",\"name\":\"새 폴더\",\"folder\":{}}");

    JsonNode created = api(http).createFolder(TOKEN, CHILDREN, "새 폴더");

    assertThat(created.path("id").asString("")).isEqualTo("F1");
    HttpRequest req = captured(http);
    assertRequest(req, "POST", CHILDREN);
    assertThat(req.headers().firstValue("Content-Type")).contains("application/json");
    assertThat(bodyOf(req))
        .isEqualTo(
            JSON.readTree(
                "{\"name\":\"새 폴더\",\"folder\":{},"
                    + "\"@microsoft.graph.conflictBehavior\":\"fail\"}"));
  }

  @Test
  void rename_item_patches_name_only() throws Exception {
    HttpClient http = clientReturning(200, "{\"id\":\"I1\",\"name\":\"b.txt\"}");

    JsonNode renamed = api(http).renameItem(TOKEN, ITEM, "b.txt");

    assertThat(renamed.path("name").asString("")).isEqualTo("b.txt");
    HttpRequest req = captured(http);
    assertRequest(req, "PATCH", ITEM);
    assertThat(req.headers().firstValue("Content-Type")).contains("application/json");
    assertThat(bodyOf(req)).isEqualTo(JSON.readTree("{\"name\":\"b.txt\"}"));
  }

  @Test
  void delete_item_sends_delete_and_accepts_204() throws Exception {
    HttpClient http = clientReturning(204, "");

    api(http).deleteItem(TOKEN, ITEM);

    HttpRequest req = captured(http);
    assertRequest(req, "DELETE", ITEM);
    // 잠금을 넘는 헤더는 싣지 않는다
    assertThat(req.headers().map()).containsOnlyKeys("Authorization");
  }

  @Test
  void delete_item_keeps_status_and_error_code_on_404_and_423() throws Exception {
    for (int status : new int[] {404, 423}) {
      HttpClient http = clientReturning(status, "{\"error\":{\"code\":\"someCode\"}}");

      assertThatThrownBy(() -> api(http).deleteItem(TOKEN, ITEM))
          .isInstanceOfSatisfying(
              GraphHttpException.class,
              e -> {
                assertThat(e.status()).isEqualTo(status);
                assertThat(e.errorCode()).isEqualTo("someCode");
              });
    }
  }

  @Test
  void get_item_reads_with_a_timeout() throws Exception {
    HttpClient http = clientReturning(200, "{\"id\":\"I1\",\"name\":\"a.txt\"}");

    JsonNode node = api(http).getItem(TOKEN, ITEM + "?$select=id,name");

    assertThat(node.path("name").asString("")).isEqualTo("a.txt");
    assertRequest(captured(http), "GET", ITEM + "?$select=id,name");
  }

  @Test
  void get_item_keeps_status_and_error_code() throws Exception {
    for (int status : new int[] {401, 403, 404}) {
      HttpClient http = clientReturning(status, "{\"error\":{\"code\":\"someCode\"}}");

      assertThatThrownBy(() -> api(http).getItem(TOKEN, ITEM))
          .isInstanceOfSatisfying(
              GraphHttpException.class,
              e -> {
                assertThat(e.status()).isEqualTo(status);
                assertThat(e.errorCode()).isEqualTo("someCode");
              });
    }
  }

  @Test
  void network_error_message_has_no_token_or_address() throws Exception {
    HttpClient http = mock(HttpClient.class);
    doThrow(new IOException("failed " + BASE + ITEM + " Bearer " + TOKEN))
        .when(http)
        .send(any(), any());
    GraphApiClient api = api(http);

    for (Throwable thrown :
        new Throwable[] {
          catchThrowable(() -> api.createFolder(TOKEN, CHILDREN, "n")),
          catchThrowable(() -> api.renameItem(TOKEN, ITEM, "n")),
          catchThrowable(() -> api.deleteItem(TOKEN, ITEM)),
          catchThrowable(() -> api.getItem(TOKEN, ITEM))
        }) {
      assertThat(thrown).isInstanceOf(MailSyncException.class);
      StringWriter trace = new StringWriter();
      thrown.printStackTrace(new PrintWriter(trace));
      assertThat(trace.toString()).doesNotContain(TOKEN).doesNotContain(BASE);
    }
  }

  @Test
  void create_and_rename_reject_2xx_without_id() throws Exception {
    assertThatThrownBy(() -> api(clientReturning(201, "{}")).createFolder(TOKEN, CHILDREN, "n"))
        .isInstanceOf(MailSyncException.class);
    assertThatThrownBy(() -> api(clientReturning(200, "{}")).renameItem(TOKEN, ITEM, "n"))
        .isInstanceOf(MailSyncException.class);
  }
}
