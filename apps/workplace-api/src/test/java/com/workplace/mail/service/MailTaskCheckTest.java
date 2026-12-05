package com.workplace.mail.service;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyLong;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

import com.workplace.auth.service.AssistantResolver;
import com.workplace.auth.service.AssistantSpec;
import com.workplace.mail.exception.MailAiException;
import com.workplace.mail.outbound.AiAgentMailClient;
import com.workplace.mail.outbound.MailAiMessages.ReplyCheckMail;
import com.workplace.mail.outbound.MailAiMessages.TaskCheckRequest;
import com.workplace.mail.outbound.MailAiMessages.TaskCheckResult;
import com.workplace.mail.outbound.MailAiMessages.TaskCheckTarget;
import com.workplace.mail.repository.EmailContentRepository;
import com.workplace.mail.service.MailAnalysisFixtures.Box;
import com.workplace.mail.service.MailAnalysisService.ReplyCheckStatus;
import com.workplace.mail.service.MailTodoWatchGate.Check;
import com.workplace.support.ExternalClientMockedTestBase;
import java.util.Optional;
import org.jooq.DSLContext;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.mockito.ArgumentCaptor;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.transaction.annotation.Transactional;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.ObjectMapper;

/**
 * WP-2395 내가 할 일 스레드 판정 호출(checkTask) — 준비 안 된 메일·비서 없음이면 AI 를 부르지 않고, 정상이면 판정 결과를 그대로 돌려주며, 빈 응답은
 * 예외다. 요청의 본문은 4000자로 자르고 발신 주소가 없으면 자리표시를 넣는다.
 */
@Transactional
class MailTaskCheckTest extends ExternalClientMockedTestBase {

  private static final AssistantSpec SPEC = new AssistantSpec(5L, "claude-sonnet-4-6", "NORMAL", 8);

  @Autowired MailAnalysisService analysis;
  @Autowired DSLContext dsl;
  @Autowired EmailContentRepository contentRepo;
  @Autowired AiAgentMailClient mailClient;
  @Autowired AssistantResolver assistantResolver;

  @BeforeEach
  void assistants() {
    when(assistantResolver.resolveOrEmpty(anyLong())).thenReturn(Optional.of(SPEC));
    when(assistantResolver.hasAssistant(anyLong())).thenReturn(true);
    when(assistantResolver.resolvePersonalOrEmpty(anyLong())).thenReturn(Optional.empty());
    when(assistantResolver.resolveWorkspaceOrEmpty()).thenReturn(Optional.empty());
  }

  private long mail(Box box, String body, String from) {
    long content = MailAnalysisFixtures.content(dsl, contentRepo, body, "미리보기");
    return MailAnalysisFixtures.envelope(dsl, box, content, from, box.address(), null);
  }

  private Check<TaskCheckResult> check(Box box, long env) {
    return analysis.checkTask(box.userId(), env, "견적서 보내기", "보내주세요");
  }

  @Test
  void accountAiOff_isNotReady_withoutCall() {
    Box box = MailAnalysisFixtures.mailbox(dsl, false);
    long env = mail(box, "취소합니다", "a@x.com");

    Check<TaskCheckResult> r = check(box, env);

    assertThat(r.status()).isEqualTo(ReplyCheckStatus.NOT_READY);
    assertThat(r.result()).isNull();
    verify(mailClient, never()).taskCheck(any());
  }

  @Test
  void noAssistant_withoutCall() {
    when(assistantResolver.resolveOrEmpty(anyLong())).thenReturn(Optional.empty());
    Box box = MailAnalysisFixtures.mailbox(dsl, true);
    long env = mail(box, "취소합니다", "a@x.com");

    assertThat(check(box, env).status()).isEqualTo(ReplyCheckStatus.NO_ASSISTANT);
    verify(mailClient, never()).taskCheck(any());
  }

  @Test
  void checked_returnsVerdictAsIs_andBuildsRequest() {
    Box box = MailAnalysisFixtures.mailbox(dsl, true);
    long env = mail(box, "그 건은 취소합니다.", "a@x.com");
    when(mailClient.taskCheck(any())).thenReturn(new TaskCheckResult("CANCELED", "취소합니다"));

    Check<TaskCheckResult> r = check(box, env);

    assertThat(r.status()).isEqualTo(ReplyCheckStatus.CHECKED);
    assertThat(r.result()).isEqualTo(new TaskCheckResult("CANCELED", "취소합니다"));
    ArgumentCaptor<TaskCheckRequest> req = ArgumentCaptor.forClass(TaskCheckRequest.class);
    verify(mailClient).taskCheck(req.capture());
    assertThat(req.getValue().task().action()).isEqualTo("견적서 보내기");
    assertThat(req.getValue().task().evidence()).isEqualTo("보내주세요");
    assertThat(req.getValue().mail().fromAddress()).isEqualTo("a@x.com");
    assertThat(req.getValue().mail().body()).contains("취소합니다");
    assertThat(req.getValue().assistantAgentId()).isEqualTo(SPEC.agentUserId());
    assertThat(req.getValue().model()).isEqualTo(SPEC.model());
    assertThat(req.getValue().timeoutMs()).isPositive();
  }

  /** ai-agent taskCheckSchema 가 요구하는 JSON 키 이름과 어긋나면 늘 400 이라 직렬화 키를 고정한다. */
  @Test
  void request_serializesWithAgentSchemaKeys() throws Exception {
    TaskCheckRequest req =
        new TaskCheckRequest(
            new TaskCheckTarget("a", null),
            new ReplyCheckMail(null, "k@x.com", "s", "b"),
            5L,
            "m",
            8,
            60000L);

    JsonNode json = new ObjectMapper().valueToTree(req);

    assertThat(json.propertyNames())
        .containsExactlyInAnyOrder(
            "task", "mail", "assistantAgentId", "model", "maxTurns", "timeoutMs");
    assertThat(json.get("assistantAgentId").asLong()).isEqualTo(5L);
  }

  @Test
  void nullVerdict_throwsMailAiException() {
    Box box = MailAnalysisFixtures.mailbox(dsl, true);
    long env = mail(box, "본문", "a@x.com");
    when(mailClient.taskCheck(any())).thenReturn(new TaskCheckResult(null, null));

    assertThatThrownBy(() -> check(box, env)).isInstanceOf(MailAiException.class);
  }

  @Test
  void longBody_isCapped_andBlankFromGetsPlaceholder() {
    Box box = MailAnalysisFixtures.mailbox(dsl, true);
    long env = mail(box, "가".repeat(5000), "");
    when(mailClient.taskCheck(any())).thenReturn(new TaskCheckResult("NONE", null));

    check(box, env);

    ArgumentCaptor<TaskCheckRequest> req = ArgumentCaptor.forClass(TaskCheckRequest.class);
    verify(mailClient).taskCheck(req.capture());
    // 새 본문 추출기가 먼저 2500자 안팎으로 자르므로 4000자 상한은 그 위의 안전망이다 — 어느 쪽이든 상한을 넘지 않는다
    assertThat(req.getValue().mail().body())
        .hasSizeLessThanOrEqualTo(MailAnalysisService.REPLY_CHECK_BODY_MAX)
        .hasSizeLessThan(5000); // 5000자 본문이 잘려 실렸다
    assertThat(req.getValue().mail().fromAddress()).isEqualTo("(알 수 없음)");
  }
}
