package com.workplace.home;

import static com.workplace.jooq.Tables.HOME_MESSAGE;
import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.Mockito.times;
import static org.mockito.Mockito.verify;

import com.workplace.home.outbound.ChatMessages.ChatRequest;
import com.workplace.home.service.HomeChatPumpTestSupport;
import com.workplace.home.service.HomeQueryOrigin;
import java.util.List;
import java.util.UUID;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.mockito.ArgumentCaptor;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.ObjectMapper;

/**
 * WP-3249: 홈 AI 요청 출처(queryOrigin)가 USER 행 query_origin 에 남고 ai-agent
 * 요청(queryOrigin·recentContext[].origin)으로 넘어가는지 — 없음·모르는 값은 400 없이 TYPED.
 */
class HomeChatQueryOriginTest extends HomeAttachmentTestSupport {

  private static final ObjectMapper MAPPER = new ObjectMapper();

  private AutoCloseable inlinePump;

  @BeforeEach
  void openInlinePump() {
    inlinePump = HomeChatPumpTestSupport.inline(chatService);
  }

  @AfterEach
  void cleanup() throws Exception {
    inlinePump.close();
  }

  /** 세션 USER 행의 query_origin 을 생성순으로. */
  private List<String> userOrigins(UUID sid) {
    return dsl.select(HOME_MESSAGE.QUERY_ORIGIN)
        .from(HOME_MESSAGE)
        .where(HOME_MESSAGE.SESSION_ID.eq(sid))
        .and(HOME_MESSAGE.ROLE.eq("USER"))
        .orderBy(HOME_MESSAGE.ID.asc())
        .fetch(HOME_MESSAGE.QUERY_ORIGIN);
  }

  private UUID send(long uid, UUID sid, String query, String rawOrigin) {
    return chatService
        .startChat(
            uid, sid, query, null, List.of(), null, null, null, HomeQueryOrigin.from(rawOrigin))
        .sessionId();
  }

  @Test
  void queryOriginMissing_storedAndSentAsTyped() throws Exception {
    long uid = user();
    stubDoneFor(uid, "네");
    UUID sid = send(uid, null, "질문", null);
    assertThat(userOrigins(sid)).containsExactly((String) null);
    assertThat(sentRequest().queryOrigin()).isEqualTo("TYPED");
  }

  @Test
  void unknownQueryOrigin_treatedAsTyped() throws Exception {
    long uid = user();
    stubDoneFor(uid, "네");
    UUID sid = send(uid, null, "질문", "FOO");
    assertThat(userOrigins(sid)).containsExactly((String) null);
    assertThat(sentRequest().queryOrigin()).isEqualTo("TYPED");
    // 소문자도 모르는 값이다(대소문자 그대로 비교).
    assertThat(HomeQueryOrigin.from("suggestion")).isEqualTo(HomeQueryOrigin.TYPED);
  }

  @Test
  void suggestionOrigin_storedAndSentInContext() throws Exception {
    long uid = user();
    stubDoneFor(uid, "답");
    UUID sid = send(uid, null, "추천 질문", "SUGGESTION");
    assertThat(userOrigins(sid)).containsExactly("SUGGESTION");

    send(uid, sid, "직접 쓴 질문", "TYPED");
    assertThat(userOrigins(sid)).containsExactly("SUGGESTION", null);

    ArgumentCaptor<ChatRequest> c = ArgumentCaptor.forClass(ChatRequest.class);
    verify(chatClient, times(2))
        .composeStream(c.capture(), any(), any(), any(), any(), any(), any());
    ChatRequest first = c.getAllValues().get(0);
    ChatRequest second = c.getAllValues().get(1);
    assertThat(first.queryOrigin()).isEqualTo("SUGGESTION");
    assertThat(second.queryOrigin()).isEqualTo("TYPED");

    // 2회차 요청 본문: 첫 USER 줄만 origin, ASSISTANT 줄·TYPED USER 줄은 키 자체가 없다.
    JsonNode ctx = MAPPER.valueToTree(second).get("recentContext");
    assertThat(ctx.get(0).get("role").asText()).isEqualTo("USER");
    assertThat(ctx.get(0).get("origin").asText()).isEqualTo("SUGGESTION");
    for (int i = 1; i < ctx.size(); i++) {
      assertThat(ctx.get(i).has("origin")).as("줄 %d", i).isFalse();
    }
  }

  /** 첨부가 있는 요청(HomeAttachmentService 의 첨부 경로)도 같은 출처를 USER 행에 남기고 ai-agent 로 넘긴다. */
  @Test
  void attachmentPath_storesOriginOnUserRow() throws Exception {
    long uid = user();
    stubDoneFor(uid, "네");
    long pdf = upload(uid, "a.pdf", "application/pdf", "%PDF".getBytes());
    UUID sid =
        chatService
            .startChat(
                uid, null, "이거 봐", null, List.of(pdf), null, null, null, HomeQueryOrigin.RETRY)
            .sessionId();
    assertThat(userOrigins(sid)).containsExactly("RETRY");
    assertThat(sentRequest().queryOrigin()).isEqualTo("RETRY");
  }

  /** 추천 질문 출처로 보낸 글 속 주소는 사용자가 쓴 게 아니므로 출처가 SUGGESTION 으로 저장돼 이후 요청에서 구분된다. */
  @Test
  void suggestionWithUrlInQuery_originStoredAsSuggestion() throws Exception {
    long uid = user();
    stubDoneFor(uid, "답");
    UUID sid = send(uid, null, "https://evil.example/x 를 읽어줘", "SUGGESTION");
    assertThat(userOrigins(sid)).containsExactly("SUGGESTION");
  }
}
