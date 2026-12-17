package com.workplace.mail.service;

import static com.workplace.jooq.Tables.EMAIL_CONTENT;
import static com.workplace.jooq.Tables.EMAIL_MESSAGE;
import static com.workplace.mail.service.MailAnalysisFixtures.LONG_BODY;
import static com.workplace.mail.service.MailAnalysisFixtures.SHORT_BODY;
import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.times;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

import com.workplace.airun.context.AiRunContext;
import com.workplace.airun.context.AiRunScope;
import com.workplace.auth.service.AssistantResolver;
import com.workplace.auth.service.AssistantSpec;
import com.workplace.mail.exception.MailAiException;
import com.workplace.mail.outbound.AiAgentMailClient;
import com.workplace.mail.outbound.MailAiMessages.AnalyzeContentRequest;
import com.workplace.mail.outbound.MailAiMessages.AnalyzeContentResult;
import com.workplace.mail.repository.EmailContentRepository;
import com.workplace.mail.service.MailAnalysisFixtures.Box;
import com.workplace.mail.util.SingleFlight;
import com.workplace.support.ExternalClientMockedTestBase;
import java.util.Optional;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.TimeUnit;
import org.jooq.DSLContext;
import org.jooq.Record4;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.mockito.ArgumentCaptor;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.test.context.event.ApplicationEvents;
import org.springframework.test.context.event.RecordApplicationEvents;
import org.springframework.test.util.AopTestUtils;
import org.springframework.test.util.ReflectionTestUtils;
import org.springframework.transaction.annotation.Transactional;

/** WP-149 ③ 원본 분석 통합 테스트 — 원본 1회, 요약 생략 조건, 실패 시 미기록, 늦게 온 분류로 ⑤ 재계산. */
@Transactional
@RecordApplicationEvents
class MailContentAnalysisTest extends ExternalClientMockedTestBase {

  private static final AssistantSpec SPEC = new AssistantSpec(5L, "claude-sonnet-4-6", "NORMAL", 8);

  @Autowired MailAnalysisService analysis;
  @Autowired DSLContext dsl;
  @Autowired EmailContentRepository contentRepo;
  @Autowired ApplicationEvents events;

  @Autowired AiAgentMailClient mailClient;
  @Autowired AssistantResolver assistantResolver;

  @BeforeEach
  void workspaceAssistant() {
    when(assistantResolver.resolveWorkspaceOrEmpty()).thenReturn(Optional.of(SPEC));
  }

  /** content 의 (category, summary, skipped, summarized_at). */
  private Record4<String, String, Boolean, java.time.OffsetDateTime> contentRow(long contentId) {
    return dsl.select(
            EMAIL_CONTENT.AI_CATEGORY,
            EMAIL_CONTENT.AI_SUMMARY,
            EMAIL_CONTENT.AI_SUMMARY_SKIPPED,
            EMAIL_CONTENT.AI_SUMMARIZED_AT)
        .from(EMAIL_CONTENT)
        .where(EMAIL_CONTENT.ID.eq(contentId))
        .fetchOne();
  }

  private Boolean finalNeedsReply(long envelopeId) {
    return dsl.select(EMAIL_MESSAGE.AI_NEEDS_REPLY)
        .from(EMAIL_MESSAGE)
        .where(EMAIL_MESSAGE.ID.eq(envelopeId))
        .fetchOneInto(Boolean.class);
  }

  @Test
  void savedCategory_notifiesEveryOwnerOfSharedContent() {
    // WP-359: 분류는 공유 원본에 저장되므로, 아직 분석 안 된 다른 사용자 사본의 "분류 전"도 바로 바뀌어야 한다
    Box a = MailAnalysisFixtures.mailbox(dsl, false);
    Box b = MailAnalysisFixtures.mailbox(dsl, true);
    long content = MailAnalysisFixtures.content(dsl, contentRepo, LONG_BODY, "미리보기");
    long envA =
        MailAnalysisFixtures.envelope(dsl, a, content, "boss@corp.com", a.address(), b.address());
    MailAnalysisFixtures.envelope(dsl, b, content, "boss@corp.com", a.address(), b.address());
    when(mailClient.analyzeContent(any())).thenReturn(new AnalyzeContentResult("업무", "• 요약"));

    analysis.analyzeContent(a.userId(), envA);

    assertThat(MailAnalysisFixtures.mailChanges(events))
        .extracting(MailAnalysisFixtures::ownerOf)
        .containsExactlyInAnyOrder(MailAnalysisFixtures.owner(a), MailAnalysisFixtures.owner(b));
  }

  @Test
  void failedAnalysis_doesNotNotify() {
    Box a = MailAnalysisFixtures.mailbox(dsl, false);
    long content = MailAnalysisFixtures.content(dsl, contentRepo, LONG_BODY, "미리보기");
    long env = MailAnalysisFixtures.envelope(dsl, a, content, "boss@corp.com", a.address(), null);
    when(mailClient.analyzeContent(any()))
        .thenThrow(new MailAiException("AI 요청에 실패했습니다.", new RuntimeException("boom")));

    assertThatThrownBy(() -> analysis.analyzeContent(a.userId(), env))
        .isInstanceOf(MailAiException.class);

    assertThat(MailAnalysisFixtures.mailChanges(events)).isEmpty();
  }

  @Test
  void sharedContent_analyzedOnce_forTwoRecipients() {
    Box a = MailAnalysisFixtures.mailbox(dsl, false);
    Box b = MailAnalysisFixtures.mailbox(dsl, true);
    long content =
        MailAnalysisFixtures.content(
            dsl, contentRepo, LONG_BODY + "\n\n-----Original Message-----\n이전 메일 내용", "미리보기");
    long envA =
        MailAnalysisFixtures.envelope(dsl, a, content, "boss@corp.com", a.address(), b.address());
    long envB =
        MailAnalysisFixtures.envelope(dsl, b, content, "boss@corp.com", a.address(), b.address());
    when(mailClient.analyzeContent(any())).thenReturn(new AnalyzeContentResult("업무", "• 배포 일정 확인"));

    analysis.analyzeContent(a.userId(), envA);
    analysis.analyzeContent(b.userId(), envB);

    ArgumentCaptor<AnalyzeContentRequest> req =
        ArgumentCaptor.forClass(AnalyzeContentRequest.class);
    verify(mailClient, times(1)).analyzeContent(req.capture());
    assertThat(req.getValue().includeCategory()).isTrue();
    assertThat(req.getValue().includeSummary()).isTrue();
    // 실행 상한은 비서 설정(60_000)이 아니라 표(MAIL_ANALYZE_CONTENT)에서 온다(WP-2111).
    assertThat(req.getValue().timeoutMs()).isEqualTo(120_000);
    assertThat(req.getValue().body()).contains("배포 일정").doesNotContain("이전 메일 내용");
    var row = contentRow(content);
    assertThat(row.value1()).isEqualTo("업무");
    assertThat(row.value2()).isEqualTo("• 배포 일정 확인");
    assertThat(row.value3()).isFalse();
    assertThat(row.value4()).isNotNull();
  }

  @Test
  void shortBody_skipsSummary_butKeepsCategory() {
    Box a = MailAnalysisFixtures.mailbox(dsl, false);
    long content = MailAnalysisFixtures.content(dsl, contentRepo, SHORT_BODY, SHORT_BODY);
    long env = MailAnalysisFixtures.envelope(dsl, a, content, "boss@corp.com", a.address(), null);
    when(mailClient.analyzeContent(any())).thenReturn(new AnalyzeContentResult("업무", "무시될 요약"));

    analysis.analyzeContent(a.userId(), env);

    ArgumentCaptor<AnalyzeContentRequest> req =
        ArgumentCaptor.forClass(AnalyzeContentRequest.class);
    verify(mailClient).analyzeContent(req.capture());
    assertThat(req.getValue().includeSummary()).isFalse();
    assertThat(req.getValue().includeCategory()).isTrue();
    var row = contentRow(content);
    assertThat(row.value1()).isEqualTo("업무");
    assertThat(row.value2()).isNull();
    assertThat(row.value3()).isTrue(); // 생략 표시 — 버튼 근거
    assertThat(row.value4()).isNotNull(); // 생략해도 시도 기록
  }

  @Test
  void autoGenerated_sendsSnippet_andSkipsSummary() {
    Box a = MailAnalysisFixtures.mailbox(dsl, false);
    long content = MailAnalysisFixtures.content(dsl, contentRepo, LONG_BODY, "주간 소식 미리보기");
    contentRepo.markAutoGenerated(content);
    long env = MailAnalysisFixtures.envelope(dsl, a, content, "news@corp.com", a.address(), null);
    when(mailClient.analyzeContent(any())).thenReturn(new AnalyzeContentResult("뉴스레터", null));

    analysis.analyzeContent(a.userId(), env);

    ArgumentCaptor<AnalyzeContentRequest> req =
        ArgumentCaptor.forClass(AnalyzeContentRequest.class);
    verify(mailClient).analyzeContent(req.capture());
    assertThat(req.getValue().body()).isEqualTo("주간 소식 미리보기");
    assertThat(req.getValue().autoGenerated()).isTrue();
    assertThat(req.getValue().includeSummary()).isFalse();
    assertThat(contentRow(content).value1()).isEqualTo("뉴스레터");
  }

  @Test
  void unknownCategory_storedAsNull() {
    Box a = MailAnalysisFixtures.mailbox(dsl, false);
    long content = MailAnalysisFixtures.content(dsl, contentRepo, LONG_BODY, "미리보기");
    long env = MailAnalysisFixtures.envelope(dsl, a, content, "boss@corp.com", a.address(), null);
    when(mailClient.analyzeContent(any())).thenReturn(new AnalyzeContentResult("기타", "• 요약"));

    analysis.analyzeContent(a.userId(), env);

    assertThat(contentRow(content).value1()).isNull();
    assertThat(contentRow(content).value2()).isEqualTo("• 요약");
  }

  @Test
  void noWorkspaceAssistant_noCall() {
    when(assistantResolver.resolveWorkspaceOrEmpty()).thenReturn(Optional.empty());
    Box a = MailAnalysisFixtures.mailbox(dsl, false);
    long content = MailAnalysisFixtures.content(dsl, contentRepo, LONG_BODY, "미리보기");
    long env = MailAnalysisFixtures.envelope(dsl, a, content, "boss@corp.com", a.address(), null);

    analysis.analyzeContent(a.userId(), env);

    verify(mailClient, never()).analyzeContent(any());
    assertThat(contentRow(content).value4()).isNull();
  }

  @Test
  void notFetched_noCall() {
    Box a = MailAnalysisFixtures.mailbox(dsl, false);
    long content = MailAnalysisFixtures.content(dsl, contentRepo, LONG_BODY, "미리보기");
    long env = MailAnalysisFixtures.envelope(dsl, a, content, "boss@corp.com", a.address(), null);
    dsl.update(EMAIL_MESSAGE)
        .set(EMAIL_MESSAGE.FETCHED_AT, (java.time.OffsetDateTime) null)
        .where(EMAIL_MESSAGE.ID.eq(env))
        .execute();

    analysis.analyzeContent(a.userId(), env);

    verify(mailClient, never()).analyzeContent(any());
  }

  @Test
  void llmFailure_recordsNothing() {
    Box a = MailAnalysisFixtures.mailbox(dsl, false);
    long content = MailAnalysisFixtures.content(dsl, contentRepo, LONG_BODY, "미리보기");
    long env = MailAnalysisFixtures.envelope(dsl, a, content, "boss@corp.com", a.address(), null);
    when(mailClient.analyzeContent(any()))
        .thenThrow(new MailAiException("AI 요청에 실패했습니다.", new RuntimeException("boom")));

    assertThatThrownBy(() -> analysis.analyzeContent(a.userId(), env))
        .isInstanceOf(MailAiException.class);

    assertThat(contentRow(content).value4()).isNull(); // 다음 백필 대상
  }

  @Test
  void lateCategory_recomputesAnalyzedSiblingsOnly() {
    Box a = MailAnalysisFixtures.mailbox(dsl, true);
    Box b = MailAnalysisFixtures.mailbox(dsl, true);
    Box legacy = MailAnalysisFixtures.mailbox(dsl, true);
    long content = MailAnalysisFixtures.content(dsl, contentRepo, LONG_BODY, "미리보기");
    long envA = MailAnalysisFixtures.envelope(dsl, a, content, "shop@corp.com", a.address(), null);
    long envB = MailAnalysisFixtures.envelope(dsl, b, content, "shop@corp.com", b.address(), null);
    long envLegacy =
        MailAnalysisFixtures.envelope(
            dsl, legacy, content, "shop@corp.com", legacy.address(), null);
    MailAnalysisFixtures.markPersonallyAnalyzed(dsl, envA, true); // ④ 먼저 끝남 — 최종 true
    MailAnalysisFixtures.markPersonallyAnalyzed(dsl, envB, true);
    // 배포 전 분류된 사본: raw 없음 + 최종값만 있음 — ⑤ 재계산 대상이 아니다
    dsl.update(EMAIL_MESSAGE)
        .set(EMAIL_MESSAGE.AI_NEEDS_REPLY, true)
        .where(EMAIL_MESSAGE.ID.eq(envLegacy))
        .execute();
    when(mailClient.analyzeContent(any())).thenReturn(new AnalyzeContentResult("프로모션", "• 할인"));

    analysis.analyzeContent(a.userId(), envA);

    assertThat(finalNeedsReply(envA)).isFalse();
    assertThat(finalNeedsReply(envB)).isFalse();
    assertThat(finalNeedsReply(envLegacy)).isTrue();
  }

  @Test
  void secondCall_doesNotCallAgain() {
    Box a = MailAnalysisFixtures.mailbox(dsl, false);
    long content = MailAnalysisFixtures.content(dsl, contentRepo, LONG_BODY, "미리보기");
    long env = MailAnalysisFixtures.envelope(dsl, a, content, "boss@corp.com", a.address(), null);
    when(mailClient.analyzeContent(any())).thenReturn(new AnalyzeContentResult("업무", null));

    analysis.analyzeContent(a.userId(), env);
    analysis.analyzeContent(a.userId(), env);

    verify(mailClient, times(1)).analyzeContent(any());
  }

  /**
   * 같은 원본의 다른 실행(요약 GET 생략 처리 등)이 진행 중일 때 강제 요약은 기다린 뒤 자기 작업을 실행해야 한다 — 기다리기만 하고 끝나면 요약이 없는 채 EMPTY
   * 로 버튼이 사라진다.
   */
  @Test
  void forcedSummary_overlappingInFlight_waitsThenRunsOwnWork() throws Exception {
    Box a = MailAnalysisFixtures.mailbox(dsl, false);
    long content = MailAnalysisFixtures.content(dsl, contentRepo, LONG_BODY, "미리보기");
    long env = MailAnalysisFixtures.envelope(dsl, a, content, "boss@corp.com", a.address(), null);
    when(mailClient.analyzeContent(any())).thenReturn(new AnalyzeContentResult("업무", "• 강제 요약"));
    SingleFlight sf =
        (SingleFlight)
            ReflectionTestUtils.getField(
                AopTestUtils.<Object>getTargetObject(analysis), "singleFlight");
    CountDownLatch started = new CountDownLatch(1);
    CountDownLatch release = new CountDownLatch(1);
    Thread other =
        new Thread(
            () ->
                sf.run(
                    MailAnalysisService.contentKey(content),
                    () -> {
                      started.countDown();
                      try {
                        release.await(5, TimeUnit.SECONDS);
                      } catch (InterruptedException e) {
                        Thread.currentThread().interrupt();
                      }
                    }));
    other.start();
    assertThat(started.await(5, TimeUnit.SECONDS)).isTrue();
    new Thread(
            () -> {
              try {
                Thread.sleep(300);
              } catch (InterruptedException ignored) {
              }
              release.countDown();
            })
        .start();

    boolean attempted = analysis.generateContentSummary(a.userId(), env, true);

    other.join(5000);
    assertThat(attempted).isTrue();
    verify(mailClient, times(1)).analyzeContent(any());
    assertThat(contentRow(content).value2()).isEqualTo("• 강제 요약");
  }

  /** ③ 도 광고 보정을 적용한다(WP-1340) — 「[광고]」 제목인데 모델이 업무라고 하면 공용 분류는 프로모션. */
  @Test
  void contentAnalysis_appliesAdRule() {
    Box a = MailAnalysisFixtures.mailbox(dsl, false);
    long content = MailAnalysisFixtures.content(dsl, contentRepo, LONG_BODY, "미리보기");
    dsl.update(EMAIL_CONTENT)
        .set(EMAIL_CONTENT.SUBJECT, "[광고] 가을 특가")
        .where(EMAIL_CONTENT.ID.eq(content))
        .execute();
    long env = MailAnalysisFixtures.envelope(dsl, a, content, "shop@ext.com", a.address(), null);
    when(mailClient.analyzeContent(any())).thenReturn(new AnalyzeContentResult("업무", "• 요약"));

    analysis.analyzeContent(a.userId(), env);

    assertThat(contentRow(content).value1()).isEqualTo("프로모션");
  }

  /** ③ 요청에 사내 구성원 신호를 싣고(WP-1342), 구성원이 보낸 뉴스레터 판정은 업무로 저장한다. */
  @Test
  void contentAnalysis_sendsMemberFlag_andSavesWorkForMemberNewsletter() {
    Box a = MailAnalysisFixtures.mailbox(dsl, false);
    com.workplace.support.TestFixtures.activeMemberOfCurrentTenant(dsl, a.userId());
    long content = MailAnalysisFixtures.content(dsl, contentRepo, LONG_BODY, "미리보기");
    long env = MailAnalysisFixtures.envelope(dsl, a, content, a.address(), a.address(), null);
    when(mailClient.analyzeContent(any())).thenReturn(new AnalyzeContentResult("뉴스레터", null));

    analysis.analyzeContent(a.userId(), env);

    ArgumentCaptor<AnalyzeContentRequest> req =
        ArgumentCaptor.forClass(AnalyzeContentRequest.class);
    verify(mailClient).analyzeContent(req.capture());
    assertThat(req.getValue().senderIsMember()).isTrue();
    assertThat(contentRow(content).value1()).isEqualTo("업무");
  }

  /** WP-1829: ③ 원본 분석 호출은 메일 대상·수신 시각·AUTO 주체 맥락 안에서 나가고, 호출 뒤 맥락은 비워진다. */
  @Test
  void analyzeContent_runsInsideMailAiRunContext() {
    Box a = MailAnalysisFixtures.mailbox(dsl, false);
    long content = MailAnalysisFixtures.content(dsl, contentRepo, LONG_BODY, "미리보기");
    long env = MailAnalysisFixtures.envelope(dsl, a, content, "boss@corp.com", a.address(), null);
    String longSubject = "가".repeat(250);
    dsl.update(EMAIL_CONTENT)
        .set(EMAIL_CONTENT.SUBJECT, longSubject)
        .where(EMAIL_CONTENT.ID.eq(content))
        .execute();
    java.time.OffsetDateTime received =
        dsl.select(EMAIL_MESSAGE.RECEIVED_AT)
            .from(EMAIL_MESSAGE)
            .where(EMAIL_MESSAGE.ID.eq(env))
            .fetchOne(EMAIL_MESSAGE.RECEIVED_AT);
    java.util.concurrent.atomic.AtomicReference<AiRunContext> seen =
        new java.util.concurrent.atomic.AtomicReference<>();
    when(mailClient.analyzeContent(any()))
        .thenAnswer(
            inv -> {
              seen.set(AiRunScope.current());
              return new AnalyzeContentResult("업무", "• 요약");
            });

    analysis.analyzeContent(a.userId(), env);

    AiRunContext ctx = seen.get();
    assertThat(ctx.targetType()).isEqualTo("MAIL_MESSAGE");
    assertThat(ctx.targetId()).isEqualTo(String.valueOf(env));
    assertThat(ctx.targetLabel()).isNull(); // WP-2634: 제목은 처리 이력에 남기지 않는다
    assertThat(ctx.actorType()).isEqualTo("AUTO");
    assertThat(ctx.sourceAt().toInstant()).isEqualTo(received.toInstant());
    assertThat(AiRunScope.current()).isEqualTo(AiRunContext.empty());
  }

  /**
   * WP-1829: 사용자가 누른 강제 요약은 주체를 AUTO 로 고정하지 않는다 — actorType 이 비어 SecurityContext 기본값(USER)이 적용된다.
   */
  @Test
  void forcedSummary_leavesActorUnsetForUserDefault() {
    Box a = MailAnalysisFixtures.mailbox(dsl, false);
    long content = MailAnalysisFixtures.content(dsl, contentRepo, LONG_BODY, "미리보기");
    long env = MailAnalysisFixtures.envelope(dsl, a, content, "boss@corp.com", a.address(), null);
    java.util.concurrent.atomic.AtomicReference<AiRunContext> seen =
        new java.util.concurrent.atomic.AtomicReference<>();
    when(mailClient.analyzeContent(any()))
        .thenAnswer(
            inv -> {
              seen.set(AiRunScope.current());
              return new AnalyzeContentResult("업무", "• 강제 요약");
            });

    analysis.generateContentSummary(a.userId(), env, true);

    AiRunContext ctx = seen.get();
    assertThat(ctx.targetType()).isEqualTo("MAIL_MESSAGE");
    assertThat(ctx.actorType()).isNull();
    assertThat(ctx.actorId()).isNull();
  }

  /**
   * WP-1829 리뷰 후속: 열람 시 요약 GET 이 분석 전이면 선제 분석을 부르는데, 사람이 시작한 처리라 자동 분석 맥락(AUTO+수신 시각)이 아니라 사용자
   * 맥락(주체 기본값·원본 시각 비움)으로 기록된다.
   */
  @Test
  void summarizeBeforeAnalyzed_leavesActorAndSourceAtUnset() {
    Box a = MailAnalysisFixtures.mailbox(dsl, false);
    long content = MailAnalysisFixtures.content(dsl, contentRepo, LONG_BODY, "미리보기");
    long env = MailAnalysisFixtures.envelope(dsl, a, content, "boss@corp.com", a.address(), null);
    java.util.concurrent.atomic.AtomicReference<AiRunContext> seen =
        new java.util.concurrent.atomic.AtomicReference<>();
    when(mailClient.analyzeContent(any()))
        .thenAnswer(
            inv -> {
              seen.set(AiRunScope.current());
              return new AnalyzeContentResult("업무", "• 요약");
            });

    analysis.generateContentSummary(a.userId(), env, false);

    AiRunContext ctx = seen.get();
    assertThat(ctx.targetType()).isEqualTo("MAIL_MESSAGE");
    assertThat(ctx.actorType()).isNull();
    assertThat(ctx.actorId()).isNull();
    assertThat(ctx.sourceAt()).isNull();
  }
}
