package com.workplace.home;

import static com.workplace.jooq.Tables.WORKSPACE_AI_SETTING;
import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyInt;
import static org.mockito.Mockito.doThrow;

import com.workplace.home.repository.HomeMessageRepository;
import com.workplace.home.service.HomeChatPumpTestSupport;
import java.util.ArrayList;
import java.util.List;
import java.util.UUID;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.test.context.bean.override.mockito.MockitoSpyBean;

/** WP-3238: 다음 요청의 webFetchSeedUrls 는 세션에 저장된(가드가 확인한) 웹 주소로만 만든다 — 요청 본문(ChatRequest)으로 확인한다. */
class HomeChatWebFetchSeedTest extends HomeAttachmentTestSupport {

  @MockitoSpyBean HomeMessageRepository messageRepo;

  private AutoCloseable inlinePump;

  @BeforeEach
  void openInlinePump() {
    inlinePump = HomeChatPumpTestSupport.inline(chatService);
  }

  @AfterEach
  void cleanup() throws Exception {
    inlinePump.close();
    cleanupInTenant(1L, () -> dsl.deleteFrom(WORKSPACE_AI_SETTING).execute());
  }

  /** 웹 검색을 켠 사용자(허용 행 없음 = 허용, 개인 스위치 켬). */
  private long searchUser() {
    long uid = user();
    dsl.update(com.workplace.jooq.Tables.USER)
        .set(com.workplace.jooq.Tables.USER.AI_WEB_SEARCH_ENABLED, true)
        .where(com.workplace.jooq.Tables.USER.ID.eq(uid))
        .execute();
    return uid;
  }

  private static String json(String url, String kind) {
    return "[{\"url\":\"" + url + "\",\"kind\":\"" + kind + "\"}]";
  }

  private void assistant(long uid, UUID sid, String webUrlsJson) {
    sessionService.appendMessage(
        uid, sid, "ASSISTANT", "답", null, null, null, "COMPLETE", webUrlsJson);
  }

  @Test
  void 저장된_주소가_다음_요청_webFetchSeedUrls_에_실린다() throws Exception {
    long uid = searchUser();
    UUID sid = sessionService.create(uid).id();
    assistant(uid, sid, json("https://s.example/1", "search"));
    stubDoneFor(uid, "네");
    chatService.startChat(uid, sid, "다음 질문");
    assertThat(sentRequest().webFetchSeedUrls()).contains("https://s.example/1");
  }

  @Test
  void 요약_경계_앞_메시지의_주소도_실린다() throws Exception {
    long uid = searchUser();
    UUID sid = sessionService.create(uid).id();
    sessionService.appendMessage(uid, sid, "USER", "질문", null, null, null);
    assistant(uid, sid, json("https://s.example/old", "search"));
    sessionService.appendMessage(uid, sid, "USER", "또", null, null, null);
    sessionService.appendMessage(uid, sid, "ASSISTANT", "또 답", null, null, null);
    var msgs = sessionService.getMessages(uid, sid);
    long last = msgs.get(msgs.size() - 1).id();
    sessionService.saveContextSummary(uid, sid, null, "요약", last);
    stubDoneFor(uid, "네");
    chatService.startChat(uid, sid, "다음 질문");
    var req = sentRequest();
    assertThat(req.webFetchSeedUrls()).contains("https://s.example/old");
    assertThat(req.recentContext()).noneMatch(m -> "ASSISTANT".equals(m.role()));
  }

  @Test
  void 웹_검색이_꺼지면_webFetchSeedUrls_는_null() throws Exception {
    long uid = user();
    dsl.update(com.workplace.jooq.Tables.USER)
        .set(com.workplace.jooq.Tables.USER.AI_WEB_SEARCH_ENABLED, false)
        .where(com.workplace.jooq.Tables.USER.ID.eq(uid))
        .execute();
    UUID sid = sessionService.create(uid).id();
    assistant(uid, sid, json("https://s.example/1", "search"));
    stubDoneFor(uid, "네");
    chatService.startChat(uid, sid, "다음 질문");
    assertThat(sentRequest().webFetchSeedUrls()).isNull();
  }

  @Test
  void 다른_사용자_세션의_주소는_섞이지_않는다() throws Exception {
    long other = searchUser();
    UUID otherSid = sessionService.create(other).id();
    assistant(other, otherSid, json("https://other.example", "search"));
    long uid = searchUser();
    UUID sid = sessionService.create(uid).id();
    assistant(uid, sid, json("https://mine.example", "search"));
    stubDoneFor(uid, "네");
    chatService.startChat(uid, sid, "다음 질문");
    assertThat(sentRequest().webFetchSeedUrls())
        .contains("https://mine.example")
        .doesNotContain("https://other.example");
  }

  @Test
  void 같은_주소는_한_번_최신_500개까지() throws Exception {
    long uid = searchUser();
    UUID sid = sessionService.create(uid).id();
    // 가장 오래된 메시지에 유일 주소 1개, 이어서 501개 서로 다른 주소를 50개씩 나눠 저장하고, 중복 주소를 한 번 더 넣는다.
    assistant(uid, sid, json("https://oldest.example", "search"));
    int n = 0;
    while (n < 501) {
      List<String> items = new ArrayList<>();
      for (int i = 0; i < 50 && n < 501; i++, n++) {
        items.add("{\"url\":\"https://s.example/" + n + "\",\"kind\":\"search\"}");
      }
      assistant(uid, sid, "[" + String.join(",", items) + "]");
    }
    assistant(uid, sid, json("https://s.example/5", "fetched"));
    stubDoneFor(uid, "네");
    chatService.startChat(uid, sid, "다음 질문");
    List<String> seeds = sentRequest().webFetchSeedUrls();
    assertThat(seeds).hasSize(500).doesNotHaveDuplicates().doesNotContain("https://oldest.example");
    // 한도에 걸려도 가장 최근 메시지의 주소(중복이라 최신 쪽 순서로 앞에 온다)는 포함된다.
    assertThat(seeds).contains("https://s.example/5", "https://s.example/500");
  }

  @Test
  void 상한_2048자를_넘는_저장_주소는_요청에_싣지_않는다() throws Exception {
    long uid = searchUser();
    UUID sid = sessionService.create(uid).id();
    String tooLong = "https://long.example/" + "a".repeat(3000);
    assistant(uid, sid, json("https://ok.example", "search"));
    assistant(uid, sid, json(tooLong, "search"));
    stubDoneFor(uid, "네");
    chatService.startChat(uid, sid, "다음 질문");
    assertThat(sentRequest().webFetchSeedUrls())
        .contains("https://ok.example")
        .doesNotContain(tooLong);
  }

  @Test
  void 시드_읽기가_실패해도_요청은_나가고_webFetchSeedUrls_는_null() throws Exception {
    long uid = searchUser();
    UUID sid = sessionService.create(uid).id();
    assistant(uid, sid, json("https://s.example/1", "search"));
    doThrow(new IllegalStateException("db down")).when(messageRepo).findWebUrls(any(), anyInt());
    stubDoneFor(uid, "네");
    chatService.startChat(uid, sid, "다음 질문");
    assertThat(sentRequest().webFetchSeedUrls()).isNull();
  }

  @Test
  void 저장_값_모양이_어긋나도_그_항목만_건너뛴다() {
    long uid = searchUser();
    UUID sid = sessionService.create(uid).id();
    assistant(uid, sid, json("https://ok.example", "search"));
    assistant(uid, sid, "{\"url\":\"https://notarray.example\"}");
    assistant(
        uid,
        sid,
        "[{\"url\":5},{\"url\":\"\"},\"문자열\",{\"kind\":\"x\"},{\"url\":\"https://ok2.example\"}]");
    assertThat(messageRepo.findWebUrls(sid, 500))
        .containsExactly("https://ok2.example", "https://ok.example");
  }
}
