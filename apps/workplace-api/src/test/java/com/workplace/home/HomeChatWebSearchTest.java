package com.workplace.home;

import static com.workplace.jooq.Tables.WORKSPACE_AI_SETTING;
import static org.assertj.core.api.Assertions.assertThat;

import com.workplace.auth.repository.WorkspaceAiSettingRepository;
import com.workplace.home.service.HomeChatPumpTestSupport;
import com.workplace.user.service.AiPreferenceService;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;

/**
 * WP-3175: 홈 채팅이 ai-agent 로 보내는 요청의 webSearchEnabled 는 관리자 허용 AND 개인 스위치다 — 네 조합을 요청
 * 본문(ChatRequest)으로 확인한다. HomeChatMemoryInjectionTest 와 같은 기반(펌프 inline)을 쓴다.
 */
class HomeChatWebSearchTest extends HomeAttachmentTestSupport {

  @Autowired WorkspaceAiSettingRepository settingRepo;
  @Autowired AiPreferenceService preferences;

  private AutoCloseable inlinePump;

  @BeforeEach
  void openInlinePump() {
    inlinePump = HomeChatPumpTestSupport.inline(chatService);
  }

  /** 관리자 허용 행(updated_by 가 사용자를 참조)을 사용자 삭제 전에 지운다 — 하위 @AfterEach 가 먼저 돈다. */
  @AfterEach
  void cleanup() throws Exception {
    inlinePump.close();
    cleanupInTenant(1L, () -> dsl.deleteFrom(WORKSPACE_AI_SETTING).execute());
  }

  private void sendWith(boolean allowed, boolean personal) throws Exception {
    long uid = user();
    callInTenant(
        1L,
        () -> {
          settingRepo.upsertWebSearchAllowed(allowed, uid);
          return null;
        });
    // 막힌 상태에서는 개인 저장이 409 라 값을 먼저 정한 뒤 막는 순서가 아니라, 저장값을 직접 쓴다.
    dsl.update(com.workplace.jooq.Tables.USER)
        .set(com.workplace.jooq.Tables.USER.AI_WEB_SEARCH_ENABLED, personal)
        .where(com.workplace.jooq.Tables.USER.ID.eq(uid))
        .execute();
    stubDoneFor(uid, "네");
    chatService.startChat(uid, null, "오늘 날씨 알려줘");
  }

  @Test
  void 허용과_개인_둘_다_켜면_true() throws Exception {
    sendWith(true, true);
    assertThat(sentRequest().webSearchEnabled()).isTrue();
  }

  @Test
  void 허용_개인_꺼짐이면_false() throws Exception {
    sendWith(true, false);
    assertThat(sentRequest().webSearchEnabled()).isFalse();
  }

  @Test
  void 막힘_개인_켬이면_false() throws Exception {
    sendWith(false, true);
    assertThat(sentRequest().webSearchEnabled()).isFalse();
  }

  @Test
  void 막힘_개인_꺼짐이면_false() throws Exception {
    sendWith(false, false);
    assertThat(sentRequest().webSearchEnabled()).isFalse();
  }

  @Test
  void 행이_없으면_허용으로_보아_개인_값을_따른다() throws Exception {
    long uid = user();
    preferences.update(uid, null, null, true);
    stubDoneFor(uid, "네");
    chatService.startChat(uid, null, "오늘 날씨 알려줘");
    assertThat(sentRequest().webSearchEnabled()).isTrue();
  }
}
