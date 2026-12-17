package com.workplace.mail.service;

import static com.workplace.jooq.Tables.EMAIL_CONTENT;
import static com.workplace.jooq.Tables.EMAIL_MESSAGE;
import static com.workplace.mail.service.MailAnalysisFixtures.LONG_BODY;
import static com.workplace.mail.service.MailAnalysisFixtures.SHORT_BODY;
import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyLong;
import static org.mockito.Mockito.doAnswer;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.times;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

import com.workplace.airun.context.AiRunContext;
import com.workplace.airun.context.AiRunScope;
import com.workplace.auth.service.AssistantResolver;
import com.workplace.auth.service.AssistantSpec;
import com.workplace.global.ai.AiMemoryLine;
import com.workplace.global.ai.AiMemoryReader;
import com.workplace.mail.exception.MailAiException;
import com.workplace.mail.outbound.AiAgentMailClient;
import com.workplace.mail.outbound.MailAiMessages.AnalyzeContentResult;
import com.workplace.mail.outbound.MailAiMessages.AnalyzePersonalRequest;
import com.workplace.mail.outbound.MailAiMessages.AnalyzePersonalResult;
import com.workplace.mail.outbound.MailAiMessages.Me;
import com.workplace.mail.repository.EmailContentRepository;
import com.workplace.mail.service.MailAnalysisFixtures.Box;
import com.workplace.support.ExternalClientMockedTestBase;
import java.util.List;
import java.util.Optional;
import org.jooq.DSLContext;
import org.jooq.Record;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.mockito.ArgumentCaptor;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.test.context.bean.override.mockito.MockitoBean;
import org.springframework.test.context.event.ApplicationEvents;
import org.springframework.test.context.event.RecordApplicationEvents;
import org.springframework.transaction.annotation.Transactional;

/**
 * WP-149 ④ 개인 분석 통합 테스트 — 사본별 1회, 규칙 덮어쓰기(⑤), CC 는 LLM 판정, 분류 보충(공통 비서 없을 때만·덮어쓰기 없음), 개인 요약 생략·형식
 * 오류, 실패 시 미기록, ③·④ 순서 무관.
 */
@Transactional
@RecordApplicationEvents
class MailPersonalAnalysisTest extends ExternalClientMockedTestBase {

  private static final AssistantSpec SPEC = new AssistantSpec(5L, "claude-sonnet-4-6", "NORMAL", 8);

  @Autowired MailAnalysisService analysis;
  @Autowired DSLContext dsl;
  @Autowired EmailContentRepository contentRepo;
  @Autowired ApplicationEvents events;

  @Autowired AiAgentMailClient mailClient;
  @Autowired AssistantResolver assistantResolver;
  @Autowired NeedsReplyFinalizer finalizer;

  /** 메일 범위 기억 유무를 테스트가 정한다(WP-1812) — 기본은 빈 목록(기억 없음). */
  @MockitoBean AiMemoryReader memoryReader;

  @BeforeEach
  void assistants() {
    // 기본: 공통 비서만 있는 사용자처럼 resolveOrEmpty 는 있고, 개인 비서·공통 비서(③용)는 없음
    when(assistantResolver.resolveOrEmpty(anyLong())).thenReturn(Optional.of(SPEC));
    when(assistantResolver.hasAssistant(anyLong())).thenReturn(true);
    when(assistantResolver.resolvePersonalOrEmpty(anyLong())).thenReturn(Optional.empty());
    when(assistantResolver.hasPersonalAssistant(anyLong())).thenReturn(false);
    when(assistantResolver.resolveWorkspaceOrEmpty()).thenReturn(Optional.empty());
    when(assistantResolver.hasWorkspaceAssistant()).thenReturn(false);
  }

  private static AnalyzePersonalResult reply(boolean needsReply) {
    return new AnalyzePersonalResult(needsReply, null, false, null);
  }

  private Record envelope(long id) {
    return dsl.select(
            EMAIL_MESSAGE.AI_NEEDS_REPLY,
            EMAIL_MESSAGE.AI_NEEDS_REPLY_RAW,
            EMAIL_MESSAGE.AI_ANALYZED_AT,
            EMAIL_MESSAGE.AI_PERSONAL_SUMMARY,
            EMAIL_MESSAGE.AI_PERSONAL_SUMMARIZED_AT,
            EMAIL_MESSAGE.AI_PERSONAL_SUMMARY_SKIPPED)
        .from(EMAIL_MESSAGE)
        .where(EMAIL_MESSAGE.ID.eq(id))
        .fetchOne();
  }

  private String contentCategory(long contentId) {
    return dsl.select(EMAIL_CONTENT.AI_CATEGORY)
        .from(EMAIL_CONTENT)
        .where(EMAIL_CONTENT.ID.eq(contentId))
        .fetchOneInto(String.class);
  }

  private AnalyzePersonalRequest captured() {
    ArgumentCaptor<AnalyzePersonalRequest> req =
        ArgumentCaptor.forClass(AnalyzePersonalRequest.class);
    verify(mailClient).analyzePersonal(req.capture());
    return req.getValue();
  }

  @Test
  void savedVerdict_notifiesOwnerWithMessageId() {
    // WP-359: 회신필요 판정이 저장되면 소유자 화면이 새로고침 없이 답장필요 태그를 받아야 한다
    Box box = MailAnalysisFixtures.mailbox(dsl, true);
    long content = MailAnalysisFixtures.content(dsl, contentRepo, LONG_BODY, "미리보기");
    long env =
        MailAnalysisFixtures.envelope(dsl, box, content, "minsu@acme.com", box.address(), null);
    when(mailClient.analyzePersonal(any())).thenReturn(reply(true));

    analysis.analyzePersonal(box.userId(), env, analysis.newProfileCache());

    assertThat(MailAnalysisFixtures.mailChanges(events))
        .anySatisfy(
            e -> {
              assertThat(e.scopeId()).isEqualTo(box.userId());
              assertThat(e.attrs()).containsEntry("accountId", box.accountId());
              assertThat(e.ids()).containsExactly(env);
            });
  }

  @Test
  void filledCategory_notifiesOtherOwnersOfSharedContent() {
    // WP-359: 공통 비서가 없어 ④ 가 공유 원본 분류를 채우면 아직 분석 안 된 다른 사용자 사본의 "분류 전"도 바뀐다
    Box a = MailAnalysisFixtures.mailbox(dsl, true);
    Box b = MailAnalysisFixtures.mailbox(dsl, true);
    long content = MailAnalysisFixtures.content(dsl, contentRepo, LONG_BODY, "미리보기");
    long envA =
        MailAnalysisFixtures.envelope(dsl, a, content, "minsu@acme.com", a.address(), b.address());
    MailAnalysisFixtures.envelope(dsl, b, content, "minsu@acme.com", a.address(), b.address());
    when(mailClient.analyzePersonal(any()))
        .thenReturn(new AnalyzePersonalResult(true, null, false, "업무"));

    analysis.analyzePersonal(a.userId(), envA, analysis.newProfileCache());

    assertThat(MailAnalysisFixtures.mailChanges(events))
        .extracting(MailAnalysisFixtures::ownerOf)
        .contains(MailAnalysisFixtures.owner(a), MailAnalysisFixtures.owner(b));
  }

  @Test
  void alreadyAnalyzed_doesNotNotify() {
    Box box = MailAnalysisFixtures.mailbox(dsl, true);
    long content = MailAnalysisFixtures.content(dsl, contentRepo, LONG_BODY, "미리보기");
    long env =
        MailAnalysisFixtures.envelope(dsl, box, content, "minsu@acme.com", box.address(), null);
    MailAnalysisFixtures.markPersonallyAnalyzed(dsl, env, true);

    analysis.analyzePersonal(box.userId(), env, analysis.newProfileCache());

    assertThat(MailAnalysisFixtures.mailChanges(events)).isEmpty();
  }

  @Test
  void toMe_noWorkspaceAssistant_requestsAndFillsCategory() {
    Box box = MailAnalysisFixtures.mailbox(dsl, true);
    long content = MailAnalysisFixtures.content(dsl, contentRepo, LONG_BODY, "미리보기");
    long env =
        MailAnalysisFixtures.envelope(
            dsl, box, content, "minsu@acme.com", box.address(), "x@acme.com, y@acme.com");
    when(mailClient.analyzePersonal(any()))
        .thenReturn(new AnalyzePersonalResult(true, null, false, "업무"));

    analysis.analyzePersonal(box.userId(), env, analysis.newProfileCache());

    AnalyzePersonalRequest req = captured();
    // 실행 상한은 비서 설정(60_000)이 아니라 표(MAIL_ANALYZE_PERSONAL)에서 온다(WP-2111).
    assertThat(req.timeoutMs()).isEqualTo(120_000);
    assertThat(req.includeNeedsReply()).isTrue();
    assertThat(req.includeCategory()).isTrue(); // 공통 비서 없음 + content 분류 비어 있음
    assertThat(req.includePersonalSummary()).isFalse(); // 개인 비서 없음
    assertThat(req.recipient().myRole()).isEqualTo("TO");
    assertThat(req.recipient().toCount()).isEqualTo(1);
    assertThat(req.recipient().ccCount()).isEqualTo(2);
    assertThat(req.me().addresses())
        .containsExactly(box.address(), MailPeopleFixtures.userEmail(dsl, box.userId()));
    Record row = envelope(env);
    assertThat(row.get(EMAIL_MESSAGE.AI_NEEDS_REPLY_RAW)).isTrue();
    assertThat(row.get(EMAIL_MESSAGE.AI_NEEDS_REPLY)).isTrue();
    assertThat(row.get(EMAIL_MESSAGE.AI_ANALYZED_AT)).isNotNull();
    assertThat(contentCategory(content)).isEqualTo("업무");
  }

  @Test
  void existingContentCategory_notRequested_notOverwritten() {
    Box box = MailAnalysisFixtures.mailbox(dsl, true);
    long content = MailAnalysisFixtures.content(dsl, contentRepo, LONG_BODY, "미리보기");
    dsl.update(EMAIL_CONTENT)
        .set(EMAIL_CONTENT.AI_CATEGORY, "알림")
        .where(EMAIL_CONTENT.ID.eq(content))
        .execute();
    long env =
        MailAnalysisFixtures.envelope(dsl, box, content, "minsu@acme.com", box.address(), null);
    when(mailClient.analyzePersonal(any()))
        .thenReturn(new AnalyzePersonalResult(true, null, false, "업무"));

    analysis.analyzePersonal(box.userId(), env, analysis.newProfileCache());

    assertThat(captured().includeCategory()).isFalse();
    assertThat(contentCategory(content)).isEqualTo("알림");
    assertThat(envelope(env).get(EMAIL_MESSAGE.AI_NEEDS_REPLY_RAW)).isTrue();
    assertThat(envelope(env).get(EMAIL_MESSAGE.AI_NEEDS_REPLY)).isFalse(); // 알림 → 규칙
  }

  @Test
  void workspaceAssistantPresent_categoryNotRequested() {
    when(assistantResolver.resolveWorkspaceOrEmpty()).thenReturn(Optional.of(SPEC));
    when(assistantResolver.hasWorkspaceAssistant()).thenReturn(true);
    Box box = MailAnalysisFixtures.mailbox(dsl, true);
    long content = MailAnalysisFixtures.content(dsl, contentRepo, LONG_BODY, "미리보기");
    long env =
        MailAnalysisFixtures.envelope(dsl, box, content, "minsu@acme.com", box.address(), null);
    when(mailClient.analyzePersonal(any())).thenReturn(reply(true));

    analysis.analyzePersonal(box.userId(), env, analysis.newProfileCache());

    assertThat(captured().includeCategory()).isFalse();
  }

  @Test
  void ccOnly_followsLlm() {
    Box box = MailAnalysisFixtures.mailbox(dsl, true);
    long content = MailAnalysisFixtures.content(dsl, contentRepo, LONG_BODY, "미리보기");
    long env =
        MailAnalysisFixtures.envelope(
            dsl, box, content, "minsu@acme.com", "team@acme.com", box.address());
    when(mailClient.analyzePersonal(any())).thenReturn(reply(true));

    analysis.analyzePersonal(box.userId(), env, analysis.newProfileCache());

    assertThat(captured().recipient().myRole()).isEqualTo("CC");
    assertThat(envelope(env).get(EMAIL_MESSAGE.AI_NEEDS_REPLY)).isTrue();
  }

  @Test
  void notInToOrCc_forcedFalse() {
    Box box = MailAnalysisFixtures.mailbox(dsl, true);
    long content = MailAnalysisFixtures.content(dsl, contentRepo, LONG_BODY, "미리보기");
    long env =
        MailAnalysisFixtures.envelope(dsl, box, content, "minsu@acme.com", "team@acme.com", null);
    when(mailClient.analyzePersonal(any())).thenReturn(reply(true));

    analysis.analyzePersonal(box.userId(), env, analysis.newProfileCache());

    assertThat(captured().recipient().myRole()).isEqualTo("NONE");
    assertThat(envelope(env).get(EMAIL_MESSAGE.AI_NEEDS_REPLY_RAW)).isTrue();
    assertThat(envelope(env).get(EMAIL_MESSAGE.AI_NEEDS_REPLY)).isFalse();
  }

  @Test
  void senderIsMe_forcedFalse() {
    Box box = MailAnalysisFixtures.mailbox(dsl, true);
    long content = MailAnalysisFixtures.content(dsl, contentRepo, LONG_BODY, "미리보기");
    long env =
        MailAnalysisFixtures.envelope(
            dsl, box, content, box.address().toUpperCase(), box.address(), null);
    when(mailClient.analyzePersonal(any())).thenReturn(reply(true));

    analysis.analyzePersonal(box.userId(), env, analysis.newProfileCache());

    assertThat(envelope(env).get(EMAIL_MESSAGE.AI_NEEDS_REPLY)).isFalse();
  }

  @Test
  void autoLocalPart_forcedFalse() {
    Box box = MailAnalysisFixtures.mailbox(dsl, true);
    long content = MailAnalysisFixtures.content(dsl, contentRepo, LONG_BODY, "미리보기");
    long env =
        MailAnalysisFixtures.envelope(
            dsl, box, content, "no-reply@service.com", box.address(), null);
    when(mailClient.analyzePersonal(any())).thenReturn(reply(true));

    analysis.analyzePersonal(box.userId(), env, analysis.newProfileCache());

    assertThat(envelope(env).get(EMAIL_MESSAGE.AI_NEEDS_REPLY)).isFalse();
  }

  @Test
  void personalAssistant_longBody_storesPersonalSummary() {
    when(assistantResolver.resolvePersonalOrEmpty(anyLong())).thenReturn(Optional.of(SPEC));
    when(assistantResolver.hasPersonalAssistant(anyLong())).thenReturn(true);
    Box box = MailAnalysisFixtures.mailbox(dsl, true);
    long content = MailAnalysisFixtures.content(dsl, contentRepo, LONG_BODY, "미리보기");
    long env =
        MailAnalysisFixtures.envelope(dsl, box, content, "minsu@acme.com", box.address(), null);
    when(mailClient.analyzePersonal(any()))
        .thenReturn(new AnalyzePersonalResult(true, "• 나에게: 금요일까지 일정 확인", true, null));

    analysis.analyzePersonal(box.userId(), env, analysis.newProfileCache());

    assertThat(captured().includePersonalSummary()).isTrue();
    Record row = envelope(env);
    assertThat(row.get(EMAIL_MESSAGE.AI_PERSONAL_SUMMARY)).isEqualTo("• 나에게: 금요일까지 일정 확인");
    assertThat(row.get(EMAIL_MESSAGE.AI_PERSONAL_SUMMARIZED_AT)).isNotNull();
    assertThat(row.get(EMAIL_MESSAGE.AI_PERSONAL_SUMMARY_SKIPPED)).isFalse();
  }

  @Test
  void personalAssistant_shortBody_marksSkipped_withoutRequesting() {
    when(assistantResolver.resolvePersonalOrEmpty(anyLong())).thenReturn(Optional.of(SPEC));
    when(assistantResolver.hasPersonalAssistant(anyLong())).thenReturn(true);
    Box box = MailAnalysisFixtures.mailbox(dsl, true);
    long content = MailAnalysisFixtures.content(dsl, contentRepo, SHORT_BODY, SHORT_BODY);
    long env =
        MailAnalysisFixtures.envelope(dsl, box, content, "minsu@acme.com", box.address(), null);
    when(mailClient.analyzePersonal(any())).thenReturn(reply(true));

    analysis.analyzePersonal(box.userId(), env, analysis.newProfileCache());

    assertThat(captured().includePersonalSummary()).isFalse();
    Record row = envelope(env);
    assertThat(row.get(EMAIL_MESSAGE.AI_PERSONAL_SUMMARY_SKIPPED)).isTrue();
    assertThat(row.get(EMAIL_MESSAGE.AI_PERSONAL_SUMMARIZED_AT)).isNull();
    assertThat(row.get(EMAIL_MESSAGE.AI_NEEDS_REPLY)).isTrue(); // 회신필요는 요약 생략과 무관
  }

  @Test
  void personalAssistant_rulesHit_skipsLlmAndMarksSummarySkipped() {
    // WP-1812: 개인 비서라도 규칙으로 정해졌고 기억·분류 보충이 없으면 LLM 을 부르지 않고 요약 생략만 표시한다
    when(assistantResolver.resolvePersonalOrEmpty(anyLong())).thenReturn(Optional.of(SPEC));
    when(assistantResolver.hasPersonalAssistant(anyLong())).thenReturn(true);
    when(assistantResolver.resolveWorkspaceOrEmpty()).thenReturn(Optional.of(SPEC));
    when(assistantResolver.hasWorkspaceAssistant()).thenReturn(true);
    Box box = MailAnalysisFixtures.mailbox(dsl, true);
    long content = MailAnalysisFixtures.content(dsl, contentRepo, LONG_BODY, "미리보기");
    long env =
        MailAnalysisFixtures.envelope(
            dsl, box, content, "noreply@service.com", box.address(), null);

    analysis.analyzePersonal(box.userId(), env, analysis.newProfileCache());

    verify(mailClient, never()).analyzePersonal(any());
    assertThat(envelope(env).get(EMAIL_MESSAGE.AI_PERSONAL_SUMMARY_SKIPPED)).isTrue();
  }

  @Test
  void blockedByRulesSkipsLlmForWorkspaceAssistant() {
    // WP-1812: 공통 비서만 있고 분류도 있는 사용자 — 규칙(noreply 발신)으로 false 가 정해져 LLM 이 필요 없다
    when(assistantResolver.resolveWorkspaceOrEmpty()).thenReturn(Optional.of(SPEC));
    when(assistantResolver.hasWorkspaceAssistant()).thenReturn(true);
    Box box = MailAnalysisFixtures.mailbox(dsl, true);
    long content = MailAnalysisFixtures.content(dsl, contentRepo, LONG_BODY, "미리보기");
    long env =
        MailAnalysisFixtures.envelope(
            dsl, box, content, "noreply@service.com", box.address(), null);

    boolean responded = analysis.analyzePersonal(box.userId(), env, analysis.newProfileCache());

    assertThat(responded).isFalse();
    verify(mailClient, never()).analyzePersonal(any());
    Record row = envelope(env);
    assertThat(row.get(EMAIL_MESSAGE.AI_NEEDS_REPLY_RAW)).isFalse();
    assertThat(row.get(EMAIL_MESSAGE.AI_NEEDS_REPLY)).isFalse();
    assertThat(row.get(EMAIL_MESSAGE.AI_ANALYZED_AT)).isNotNull();
  }

  @Test
  void nonReplyCategoryStillCallsLlm() {
    // WP-1812: 분류만 걸린 메일은 LLM 을 부른다 — 분류는 사용자가 나중에 바꿀 수 있어, 생략해 raw=false 로 저장하면
    // 업무로 바꿔도 회신 필요가 될 수 없다. 최종값(⑤)은 분류 규칙으로 false.
    when(assistantResolver.resolveWorkspaceOrEmpty()).thenReturn(Optional.of(SPEC));
    when(assistantResolver.hasWorkspaceAssistant()).thenReturn(true);
    Box box = MailAnalysisFixtures.mailbox(dsl, true);
    long content = MailAnalysisFixtures.content(dsl, contentRepo, LONG_BODY, "미리보기");
    dsl.update(EMAIL_CONTENT)
        .set(EMAIL_CONTENT.AI_CATEGORY, "알림")
        .where(EMAIL_CONTENT.ID.eq(content))
        .execute();
    long env =
        MailAnalysisFixtures.envelope(dsl, box, content, "minsu@acme.com", box.address(), null);
    when(mailClient.analyzePersonal(any())).thenReturn(reply(true));

    boolean responded = analysis.analyzePersonal(box.userId(), env, analysis.newProfileCache());

    assertThat(responded).isTrue();
    verify(mailClient, times(1)).analyzePersonal(any());
    Record row = envelope(env);
    assertThat(row.get(EMAIL_MESSAGE.AI_NEEDS_REPLY_RAW)).isTrue();
    assertThat(row.get(EMAIL_MESSAGE.AI_NEEDS_REPLY)).isFalse();
  }

  @Test
  void userCategoryOverOriginalNonReply_callsLlm() {
    // 사용자 분류(업무) 위에 원본 분류(알림)가 있는 메일 — 분류는 규칙 생략 근거가 아니므로 LLM 을 부르고 raw 가 저장돼
    // 업무로 바꾼 뒤 최종값이 true 가 된다.
    when(assistantResolver.resolveWorkspaceOrEmpty()).thenReturn(Optional.of(SPEC));
    when(assistantResolver.hasWorkspaceAssistant()).thenReturn(true);
    Box box = MailAnalysisFixtures.mailbox(dsl, true);
    long content = MailAnalysisFixtures.content(dsl, contentRepo, LONG_BODY, "미리보기");
    dsl.update(EMAIL_CONTENT)
        .set(EMAIL_CONTENT.AI_CATEGORY, "알림")
        .where(EMAIL_CONTENT.ID.eq(content))
        .execute();
    long env =
        MailAnalysisFixtures.envelope(dsl, box, content, "minsu@acme.com", box.address(), null);
    dsl.update(EMAIL_MESSAGE)
        .set(EMAIL_MESSAGE.USER_CATEGORY, "업무")
        .where(EMAIL_MESSAGE.ID.eq(env))
        .execute();
    when(mailClient.analyzePersonal(any())).thenReturn(reply(true));

    analysis.analyzePersonal(box.userId(), env, analysis.newProfileCache());

    verify(mailClient, times(1)).analyzePersonal(any());
    Record row = envelope(env);
    assertThat(row.get(EMAIL_MESSAGE.AI_NEEDS_REPLY_RAW)).isTrue();
    assertThat(row.get(EMAIL_MESSAGE.AI_NEEDS_REPLY)).isTrue();
  }

  @Test
  void personalAssistantStillCallsLlm() {
    // 개인 비서에 메일 기억이 있으면 개인 분류를 같은 호출에서 받으므로 규칙에 걸려도 LLM 을 부른다
    when(assistantResolver.resolvePersonalOrEmpty(anyLong())).thenReturn(Optional.of(SPEC));
    when(assistantResolver.hasPersonalAssistant(anyLong())).thenReturn(true);
    when(assistantResolver.resolveWorkspaceOrEmpty()).thenReturn(Optional.of(SPEC));
    when(assistantResolver.hasWorkspaceAssistant()).thenReturn(true);
    when(memoryReader.readAppScope(anyLong(), any()))
        .thenReturn(List.of(new AiMemoryLine(1, "PREFERENCE", "사내 소식은 뉴스레터", null, null, null)));
    Box box = MailAnalysisFixtures.mailbox(dsl, true);
    long content = MailAnalysisFixtures.content(dsl, contentRepo, LONG_BODY, "미리보기");
    long env =
        MailAnalysisFixtures.envelope(
            dsl, box, content, "noreply@service.com", box.address(), null);
    when(mailClient.analyzePersonal(any())).thenReturn(reply(false));

    boolean responded = analysis.analyzePersonal(box.userId(), env, analysis.newProfileCache());

    assertThat(responded).isTrue();
    verify(mailClient, times(1)).analyzePersonal(any());
  }

  @Test
  void missingCategoryStillCallsLlm() {
    // 공통 비서가 없고 원본 분류도 없으면 ④ 가 분류를 채워야 하므로 규칙에 걸려도 LLM 을 부른다
    Box box = MailAnalysisFixtures.mailbox(dsl, true);
    long content = MailAnalysisFixtures.content(dsl, contentRepo, LONG_BODY, "미리보기");
    long env =
        MailAnalysisFixtures.envelope(
            dsl, box, content, "noreply@service.com", box.address(), null);
    when(mailClient.analyzePersonal(any())).thenReturn(reply(false));

    analysis.analyzePersonal(box.userId(), env, analysis.newProfileCache());

    verify(mailClient, times(1)).analyzePersonal(any());
  }

  @Test
  void invalidPersonalSummary_keepsNeedsReply_leavesSummaryUnattempted() {
    when(assistantResolver.resolvePersonalOrEmpty(anyLong())).thenReturn(Optional.of(SPEC));
    when(assistantResolver.hasPersonalAssistant(anyLong())).thenReturn(true);
    Box box = MailAnalysisFixtures.mailbox(dsl, true);
    long content = MailAnalysisFixtures.content(dsl, contentRepo, LONG_BODY, "미리보기");
    long env =
        MailAnalysisFixtures.envelope(dsl, box, content, "minsu@acme.com", box.address(), null);
    when(mailClient.analyzePersonal(any()))
        .thenReturn(new AnalyzePersonalResult(true, null, false, null));

    analysis.analyzePersonal(box.userId(), env, analysis.newProfileCache());

    Record row = envelope(env);
    assertThat(row.get(EMAIL_MESSAGE.AI_NEEDS_REPLY)).isTrue();
    assertThat(row.get(EMAIL_MESSAGE.AI_ANALYZED_AT)).isNotNull();
    assertThat(row.get(EMAIL_MESSAGE.AI_PERSONAL_SUMMARIZED_AT)).isNull(); // 열람 시 요약만 다시 시도
    assertThat(row.get(EMAIL_MESSAGE.AI_PERSONAL_SUMMARY_SKIPPED)).isFalse();
  }

  @Test
  void llmFailure_leavesUnanalyzed() {
    Box box = MailAnalysisFixtures.mailbox(dsl, true);
    long content = MailAnalysisFixtures.content(dsl, contentRepo, LONG_BODY, "미리보기");
    long env =
        MailAnalysisFixtures.envelope(dsl, box, content, "minsu@acme.com", box.address(), null);
    when(mailClient.analyzePersonal(any()))
        .thenThrow(new MailAiException("AI 요청에 실패했습니다.", new RuntimeException("boom")));

    assertThatThrownBy(
            () -> analysis.analyzePersonal(box.userId(), env, analysis.newProfileCache()))
        .isInstanceOf(MailAiException.class);

    assertThat(envelope(env).get(EMAIL_MESSAGE.AI_ANALYZED_AT)).isNull();
    assertThat(envelope(env).get(EMAIL_MESSAGE.AI_NEEDS_REPLY)).isNull();
  }

  @Test
  void missingNeedsReply_leavesUnanalyzed() {
    Box box = MailAnalysisFixtures.mailbox(dsl, true);
    long content = MailAnalysisFixtures.content(dsl, contentRepo, LONG_BODY, "미리보기");
    long env =
        MailAnalysisFixtures.envelope(dsl, box, content, "minsu@acme.com", box.address(), null);
    when(mailClient.analyzePersonal(any()))
        .thenReturn(new AnalyzePersonalResult(null, null, false, null));

    assertThatThrownBy(
            () -> analysis.analyzePersonal(box.userId(), env, analysis.newProfileCache()))
        .isInstanceOf(IllegalStateException.class);

    assertThat(envelope(env).get(EMAIL_MESSAGE.AI_ANALYZED_AT)).isNull();
  }

  @Test
  void analyzedOnce_perEnvelope() {
    Box box = MailAnalysisFixtures.mailbox(dsl, true);
    long content = MailAnalysisFixtures.content(dsl, contentRepo, LONG_BODY, "미리보기");
    long env =
        MailAnalysisFixtures.envelope(dsl, box, content, "minsu@acme.com", box.address(), null);
    when(mailClient.analyzePersonal(any())).thenReturn(reply(false));

    analysis.analyzePersonal(box.userId(), env, analysis.newProfileCache());
    analysis.analyzePersonal(box.userId(), env, analysis.newProfileCache());

    verify(mailClient, times(1)).analyzePersonal(any());
  }

  @Test
  void aiDisabledAccount_noCall() {
    Box box = MailAnalysisFixtures.mailbox(dsl, false);
    long content = MailAnalysisFixtures.content(dsl, contentRepo, LONG_BODY, "미리보기");
    long env =
        MailAnalysisFixtures.envelope(dsl, box, content, "minsu@acme.com", box.address(), null);

    analysis.analyzePersonal(box.userId(), env, analysis.newProfileCache());

    verify(mailClient, never()).analyzePersonal(any());
  }

  @Test
  void noAssistant_noCall() {
    when(assistantResolver.resolveOrEmpty(anyLong())).thenReturn(Optional.empty());
    when(assistantResolver.hasAssistant(anyLong())).thenReturn(false);
    Box box = MailAnalysisFixtures.mailbox(dsl, true);
    long content = MailAnalysisFixtures.content(dsl, contentRepo, LONG_BODY, "미리보기");
    long env =
        MailAnalysisFixtures.envelope(dsl, box, content, "minsu@acme.com", box.address(), null);

    analysis.analyzePersonal(box.userId(), env, analysis.newProfileCache());

    verify(mailClient, never()).analyzePersonal(any());
  }

  @Test
  void finalValue_sameRegardlessOfOrder() {
    when(assistantResolver.resolveWorkspaceOrEmpty()).thenReturn(Optional.of(SPEC));
    when(assistantResolver.hasWorkspaceAssistant()).thenReturn(true);
    when(mailClient.analyzePersonal(any())).thenReturn(reply(true));
    when(mailClient.analyzeContent(any())).thenReturn(new AnalyzeContentResult("프로모션", null));
    Box box = MailAnalysisFixtures.mailbox(dsl, true);
    long contentA = MailAnalysisFixtures.content(dsl, contentRepo, LONG_BODY, "미리보기");
    long contentB = MailAnalysisFixtures.content(dsl, contentRepo, LONG_BODY, "미리보기");
    long personalFirst =
        MailAnalysisFixtures.envelope(dsl, box, contentA, "shop@corp.com", box.address(), null);
    long contentFirst =
        MailAnalysisFixtures.envelope(dsl, box, contentB, "shop@corp.com", box.address(), null);

    analysis.analyzePersonal(
        box.userId(), personalFirst, analysis.newProfileCache()); // ④ 먼저 → 이 시점엔 true
    assertThat(envelope(personalFirst).get(EMAIL_MESSAGE.AI_NEEDS_REPLY)).isTrue();
    analysis.analyzeContent(box.userId(), personalFirst); // ③ 늦게 → 재계산
    analysis.analyzeContent(box.userId(), contentFirst); // ③ 먼저
    analysis.analyzePersonal(box.userId(), contentFirst, analysis.newProfileCache()); // ④ 늦게

    assertThat(envelope(personalFirst).get(EMAIL_MESSAGE.AI_NEEDS_REPLY)).isFalse();
    assertThat(envelope(contentFirst).get(EMAIL_MESSAGE.AI_NEEDS_REPLY)).isFalse();
  }

  @Test
  void postCommitRecompute_runsAgain() {
    Box box = MailAnalysisFixtures.mailbox(dsl, true);
    long content = MailAnalysisFixtures.content(dsl, contentRepo, LONG_BODY, "미리보기");
    long env =
        MailAnalysisFixtures.envelope(dsl, box, content, "minsu@acme.com", box.address(), null);
    when(mailClient.analyzePersonal(any())).thenReturn(reply(true));

    analysis.analyzePersonal(box.userId(), env, analysis.newProfileCache());

    // 저장 트랜잭션 안 1회 + ③ 과 겹침을 메우는 커밋 후 1회
    verify(finalizer, times(2)).recompute(env);
  }

  @Test
  void categoryLandingAfterSave_isPickedUpByPostCommitRecompute() {
    Box box = MailAnalysisFixtures.mailbox(dsl, true);
    long content = MailAnalysisFixtures.content(dsl, contentRepo, LONG_BODY, "미리보기");
    long env =
        MailAnalysisFixtures.envelope(dsl, box, content, "minsu@acme.com", box.address(), null);
    when(mailClient.analyzePersonal(any())).thenReturn(reply(true));
    // 첫 recompute(저장 트랜잭션 안) 직후 ③ 이 분류를 저장한 상황을 흉내 낸다
    doAnswer(
            inv -> {
              Object r = inv.callRealMethod();
              dsl.update(EMAIL_CONTENT)
                  .set(EMAIL_CONTENT.AI_CATEGORY, "프로모션")
                  .where(EMAIL_CONTENT.ID.eq(content))
                  .execute();
              return r;
            })
        .doCallRealMethod()
        .when(finalizer)
        .recompute(env);

    analysis.analyzePersonal(box.userId(), env, analysis.newProfileCache());

    assertThat(envelope(env).get(EMAIL_MESSAGE.AI_NEEDS_REPLY)).isFalse();
  }

  @Test
  void categoryFilledByLaterEnvelope_recomputesEarlierSibling() {
    Box box = MailAnalysisFixtures.mailbox(dsl, true);
    long content = MailAnalysisFixtures.content(dsl, contentRepo, LONG_BODY, "미리보기");
    long a = MailAnalysisFixtures.envelope(dsl, box, content, "shop@corp.com", box.address(), null);
    long b = MailAnalysisFixtures.envelope(dsl, box, content, "shop@corp.com", box.address(), null);
    when(mailClient.analyzePersonal(any()))
        .thenReturn(reply(true)) // A: 분류 없음
        .thenReturn(new AnalyzePersonalResult(true, null, false, "프로모션")); // B: 분류 보충

    analysis.analyzePersonal(box.userId(), a, analysis.newProfileCache());
    assertThat(envelope(a).get(EMAIL_MESSAGE.AI_NEEDS_REPLY)).isTrue();
    analysis.analyzePersonal(box.userId(), b, analysis.newProfileCache());

    assertThat(contentCategory(content)).isEqualTo("프로모션");
    assertThat(envelope(a).get(EMAIL_MESSAGE.AI_NEEDS_REPLY)).isFalse();
    assertThat(envelope(b).get(EMAIL_MESSAGE.AI_NEEDS_REPLY)).isFalse();
  }

  @Test
  void toUserEmailOnly_treatedAsMe() {
    Box box = MailAnalysisFixtures.mailbox(dsl, true);
    String userEmail = MailPeopleFixtures.userEmail(dsl, box.userId());
    long content = MailAnalysisFixtures.content(dsl, contentRepo, LONG_BODY, "미리보기");
    // 계정 주소가 아닌 사용자 이메일(별칭)로만 받은 메일
    long env =
        MailAnalysisFixtures.envelope(
            dsl, box, content, "minsu@acme.com", userEmail.toUpperCase(), null);
    when(mailClient.analyzePersonal(any())).thenReturn(reply(true));

    analysis.analyzePersonal(box.userId(), env, analysis.newProfileCache());

    AnalyzePersonalRequest req = captured();
    assertThat(req.recipient().myRole()).isEqualTo("TO");
    assertThat(req.me().addresses()).contains(userEmail);
    assertThat(envelope(env).get(EMAIL_MESSAGE.AI_NEEDS_REPLY)).isTrue();
  }

  @Test
  void meBlock_carriesNameTitleAndGroups() {
    Box box = MailAnalysisFixtures.mailbox(dsl, true);
    MailPeopleFixtures.setProfile(dsl, box.userId(), "홍길동", "팀장");
    String dev = "개발팀-" + System.nanoTime();
    MailPeopleFixtures.sharedGroup(dsl, dev, box.userId());
    long content = MailAnalysisFixtures.content(dsl, contentRepo, LONG_BODY, "미리보기");
    long env =
        MailAnalysisFixtures.envelope(dsl, box, content, "minsu@acme.com", box.address(), null);
    when(mailClient.analyzePersonal(any())).thenReturn(reply(true));

    analysis.analyzePersonal(box.userId(), env, analysis.newProfileCache());

    Me me = captured().me();
    assertThat(me.name()).isEqualTo("홍길동");
    assertThat(me.title()).isEqualTo("팀장");
    assertThat(me.groups()).containsExactly(dev);
  }

  /** WP-1829: ④ 개인 분석 호출도 같은 메일 맥락(대상·수신 시각·AUTO)으로 나가고 호출 뒤 비워진다. */
  @Test
  void analyzePersonal_runsInsideMailAiRunContext() {
    Box box = MailAnalysisFixtures.mailbox(dsl, true);
    long content = MailAnalysisFixtures.content(dsl, contentRepo, LONG_BODY, "미리보기");
    long env =
        MailAnalysisFixtures.envelope(dsl, box, content, "minsu@acme.com", box.address(), null);
    dsl.update(EMAIL_CONTENT)
        .set(EMAIL_CONTENT.SUBJECT, "분기 보고")
        .where(EMAIL_CONTENT.ID.eq(content))
        .execute();
    java.time.OffsetDateTime received =
        dsl.select(EMAIL_MESSAGE.RECEIVED_AT)
            .from(EMAIL_MESSAGE)
            .where(EMAIL_MESSAGE.ID.eq(env))
            .fetchOne(EMAIL_MESSAGE.RECEIVED_AT);
    java.util.concurrent.atomic.AtomicReference<AiRunContext> seen =
        new java.util.concurrent.atomic.AtomicReference<>();
    when(mailClient.analyzePersonal(any()))
        .thenAnswer(
            inv -> {
              seen.set(AiRunScope.current());
              return reply(true);
            });

    analysis.analyzePersonal(box.userId(), env, analysis.newProfileCache());

    AiRunContext ctx = seen.get();
    assertThat(ctx.targetType()).isEqualTo("MAIL_MESSAGE");
    assertThat(ctx.targetId()).isEqualTo(String.valueOf(env));
    assertThat(ctx.targetLabel()).isNull(); // WP-2634: 제목은 처리 이력에 남기지 않는다
    assertThat(ctx.actorType()).isEqualTo("AUTO");
    assertThat(ctx.sourceAt().toInstant()).isEqualTo(received.toInstant());
    assertThat(AiRunScope.current()).isEqualTo(AiRunContext.empty());
  }

  /**
   * WP-1829 리뷰 후속: 열람 시 요약 GET 이 미분석 사본이면 선제 분석을 부르는데, 사람이 시작한 처리라 자동 분석 맥락(AUTO+수신 시각)이 아니라 사용자
   * 맥락(주체 기본값·원본 시각 비움)으로 기록된다.
   */
  @Test
  void summarizeBeforeAnalyzed_leavesActorAndSourceAtUnset() {
    when(assistantResolver.resolvePersonalOrEmpty(anyLong())).thenReturn(Optional.of(SPEC));
    when(assistantResolver.hasPersonalAssistant(anyLong())).thenReturn(true);
    Box box = MailAnalysisFixtures.mailbox(dsl, true);
    long content = MailAnalysisFixtures.content(dsl, contentRepo, LONG_BODY, "미리보기");
    long env =
        MailAnalysisFixtures.envelope(dsl, box, content, "minsu@acme.com", box.address(), null);
    java.util.concurrent.atomic.AtomicReference<AiRunContext> seen =
        new java.util.concurrent.atomic.AtomicReference<>();
    when(mailClient.analyzePersonal(any()))
        .thenAnswer(
            inv -> {
              seen.set(AiRunScope.current());
              return reply(true);
            });

    analysis.generatePersonalSummary(box.userId(), env, false);

    AiRunContext ctx = seen.get();
    assertThat(ctx.targetType()).isEqualTo("MAIL_MESSAGE");
    assertThat(ctx.actorType()).isNull();
    assertThat(ctx.actorId()).isNull();
    assertThat(ctx.sourceAt()).isNull();
  }
}
