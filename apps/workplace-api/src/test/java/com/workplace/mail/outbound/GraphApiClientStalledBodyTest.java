package com.workplace.mail.outbound;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.junit.jupiter.api.Assertions.assertTimeoutPreemptively;

import com.workplace.mail.exception.AadTokenException;
import com.workplace.mail.exception.GraphHttpException;
import com.workplace.mail.exception.MailSendException;
import com.workplace.mail.exception.MailSyncException;
import java.time.Duration;
import java.util.List;
import java.util.Map;
import org.assertj.core.api.ThrowableAssert.ThrowingCallable;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;

/** 제한 시간이 있는 토큰·$batch·SharePoint 요청이 헤더 뒤 본문에서 멈춰도 끝나는지 실제 로컬 서버로 확인한다(WP-3441 리뷰 후속). */
class GraphApiClientStalledBodyTest {

  private static final String ITEM = "/drives/d1/items/i1";

  private final GraphStubServer server = new GraphStubServer(Duration.ofMillis(300));

  private final GraphApiClient client = server.client();

  @AfterEach
  void stopServer() {
    server.close();
  }

  @Test
  @DisplayName("토큰 갱신: 본문이 멈추면 네트워크 오류로 끝난다")
  void token_body_stall_ends_with_network_error() {
    server.stallTokenBody(200, "{\"access_token\":");

    assertFails(() -> client.refreshWithScope("rt", "s"))
        .isInstanceOf(MailSyncException.class)
        .hasMessage("AAD 토큰 네트워크 오류");
  }

  @Test
  @DisplayName("토큰 갱신: 거부 응답의 본문이 멈추면 계정 재연결로 안내되는 거부가 아니라 네트워크 오류다")
  void token_error_body_stall_is_not_reported_as_rejection() {
    server.stallTokenBody(400, "{\"error\":");

    assertFails(() -> client.refreshWithScope("rt", "s"))
        .isInstanceOf(MailSyncException.class)
        .isNotInstanceOf(AadTokenException.class);
  }

  @Test
  @DisplayName("$batch: 본문이 멈추면 쓰기 실패로 끝난다")
  void batch_body_stall_ends() {
    server.stallBody("/$batch", 200, "{\"responses\":");

    assertFails(
            () ->
                client.batch(
                    "at", List.of(new GraphBatchRequest("1", "PATCH", "/me/messages/A", Map.of()))))
        .isInstanceOf(MailSendException.class)
        .hasMessage("Graph post 네트워크 오류");
  }

  @Test
  @DisplayName("SharePoint 항목: 본문이 멈추면 네트워크 오류로 끝난다")
  void item_body_stall_ends_with_network_error() {
    server.stallBody(ITEM, 200, "{\"id\":");

    assertFails(() -> client.getItem("at", ITEM))
        .isInstanceOf(MailSyncException.class)
        .isNotInstanceOf(GraphHttpException.class);
  }

  @Test
  @DisplayName("SharePoint 항목: 오류 본문이 멈춰도 받은 상태를 알린다")
  void item_error_body_stall_keeps_status() {
    server.stallBody(ITEM, 401, "{\"error\":");

    assertFails(() -> client.getItem("at", ITEM))
        .isInstanceOfSatisfying(
            GraphHttpException.class, e -> assertThat(e.status()).isEqualTo(401));
  }

  @Test
  @DisplayName("복사 확인: 본문이 멈추면 3xx 라도 끝났다고 보지 않는다")
  void copy_status_body_stall_is_not_done() {
    server.stallBody("/monitor", 303, "{\"status\":");

    assertFails(() -> client.copyStatus("https://graph.microsoft.com/v1.0/monitor"))
        .isInstanceOf(MailSyncException.class)
        .isNotInstanceOf(GraphHttpException.class);
  }

  @Test
  @DisplayName("복사 접수: 본문이 멈춰도 받은 확인 주소를 돌려준다")
  void copy_accept_body_stall_keeps_monitor() {
    server.stallBodyWithLocation(ITEM + "/copy", 202, "https://monitor.example.com/1");

    GraphApiClient.CopyMonitor monitor =
        assertTimeoutPreemptively(
            Duration.ofSeconds(10), () -> client.copyItem("at", ITEM, "d2", "f2"));

    assertThat(monitor.url()).isEqualTo("https://monitor.example.com/1");
  }

  @Test
  @DisplayName("업로드 상태: 본문이 멈추면 다 받았다고 보지 않는다")
  void upload_status_body_stall_is_not_complete() {
    server.stallBody("/up", 200, "{");

    assertFails(() -> client.uploadStatus("https://graph.microsoft.com/v1.0/up"))
        .isInstanceOf(MailSyncException.class);
  }

  @Test
  @DisplayName("첨부 조각: 2xx 를 받은 뒤 본문이 멈추면 올린 것으로 보고 끝난다")
  void chunk_body_stall_after_success_ends() {
    server.stallBody("/up", 200, "{");

    assertTimeoutPreemptively(
        Duration.ofSeconds(10),
        () ->
            client.uploadAttachmentChunk(
                "https://graph.microsoft.com/v1.0/up", new byte[] {1, 2}, 0, 2));
  }

  /** 고치기 전에도 테스트가 끝나도록 바깥 제한을 두고 예외를 받는다. */
  private static org.assertj.core.api.AbstractThrowableAssert<?, ? extends Throwable> assertFails(
      ThrowingCallable call) {
    return assertTimeoutPreemptively(Duration.ofSeconds(10), () -> assertThatThrownBy(call));
  }
}
