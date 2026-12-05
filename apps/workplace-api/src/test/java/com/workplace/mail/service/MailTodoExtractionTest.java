package com.workplace.mail.service;

import static com.workplace.jooq.Tables.EMAIL_CONTENT;
import static com.workplace.jooq.Tables.EMAIL_MESSAGE;
import static com.workplace.jooq.Tables.MAIL_TODO_SUGGESTION;
import static com.workplace.mail.service.MailAnalysisFixtures.LONG_BODY;
import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyLong;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

import com.workplace.auth.service.AssistantResolver;
import com.workplace.auth.service.AssistantSpec;
import com.workplace.global.ai.AiMemoryReader;
import com.workplace.mail.dto.MailTodoExtracted;
import com.workplace.mail.outbound.AiAgentMailClient;
import com.workplace.mail.outbound.MailAiMessages.AnalyzePersonalRequest;
import com.workplace.mail.outbound.MailAiMessages.AnalyzePersonalResult;
import com.workplace.mail.outbound.MailAiMessages.TodoItem;
import com.workplace.mail.repository.EmailContentRepository;
import com.workplace.mail.repository.EmailFolderRepository;
import com.workplace.mail.repository.EmailMessageRepository.AnalysisContext;
import com.workplace.mail.repository.MailTodoSuggestionRepository;
import com.workplace.mail.repository.MailTodoSuggestionRepository.SuggestionRow;
import com.workplace.mail.service.MailAnalysisFixtures.Box;
import com.workplace.support.ExternalClientMockedTestBase;
import java.time.LocalDate;
import java.time.OffsetDateTime;
import java.time.ZoneOffset;
import java.util.ArrayList;
import java.util.List;
import java.util.Optional;
import java.util.Set;
import org.jooq.DSLContext;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.mockito.ArgumentCaptor;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.test.context.bean.override.mockito.MockitoBean;
import org.springframework.transaction.annotation.Transactional;

/**
 * WP-2391 ④ 개인 분석에서 받은 할 일 제안 저장 — 공통 비서만 있는 사용자도 제안이 생기고(includeTodos·receivedAt 요청), todos 가
 * 없거나(구 ai-agent) 규칙으로 호출을 건너뛰면 제안 없이 회신 필요만 저장된다.
 */
@Transactional
class MailTodoExtractionTest extends ExternalClientMockedTestBase {

  private static final AssistantSpec SPEC = new AssistantSpec(5L, "claude-sonnet-4-6", "NORMAL", 8);

  @MockitoBean AiMemoryReader memoryReader;

  @Autowired MailAnalysisService analysis;
  @Autowired DSLContext dsl;
  @Autowired EmailContentRepository contentRepo;
  @Autowired AiAgentMailClient mailClient;
  @Autowired AssistantResolver assistantResolver;
  @Autowired MailTodoSuggestionRepository todoRepo;
  @Autowired EmailFolderRepository folderRepo;

  @BeforeEach
  void assistants() {
    // 기본: 공통 비서만 있는 사용자(개인 비서 없음)
    when(assistantResolver.resolveOrEmpty(anyLong())).thenReturn(Optional.of(SPEC));
    when(assistantResolver.hasAssistant(anyLong())).thenReturn(true);
    when(assistantResolver.resolvePersonalOrEmpty(anyLong())).thenReturn(Optional.empty());
    when(assistantResolver.hasPersonalAssistant(anyLong())).thenReturn(false);
    when(assistantResolver.resolveWorkspaceOrEmpty()).thenReturn(Optional.empty());
    when(assistantResolver.hasWorkspaceAssistant()).thenReturn(false);
  }

  private long seed(Box box, String from) {
    long content = MailAnalysisFixtures.content(dsl, contentRepo, LONG_BODY, "미리보기");
    return MailAnalysisFixtures.envelope(dsl, box, content, from, box.address(), null);
  }

  private static AnalyzePersonalResult withTodos(boolean needsReply, List<TodoItem> todos) {
    return new AnalyzePersonalResult(needsReply, null, false, null, null, todos);
  }

  private AnalyzePersonalRequest captured() {
    ArgumentCaptor<AnalyzePersonalRequest> req =
        ArgumentCaptor.forClass(AnalyzePersonalRequest.class);
    verify(mailClient).analyzePersonal(req.capture());
    return req.getValue();
  }

  private List<SuggestionRow> suggestions(Box box) {
    return todoRepo.list(box.userId(), "SUGGESTED");
  }

  @Test
  void 공통비서_사용자도_받은메일에서_제안이_생긴다() {
    Box box = MailAnalysisFixtures.mailbox(dsl, true);
    long env = seed(box, "minsu@acme.com");
    when(mailClient.analyzePersonal(any()))
        .thenReturn(
            withTodos(
                true, List.of(new TodoItem("MY_TASK", "견적서 보내기", "2026-12-04", "내일까지 보내주세요"))));

    analysis.analyzePersonal(box.userId(), env, analysis.newProfileCache());

    List<SuggestionRow> rows = suggestions(box);
    assertThat(rows).hasSize(1);
    assertThat(rows.get(0).title()).isEqualTo("견적서 보내기");
    assertThat(rows.get(0).dueDate()).isEqualTo(LocalDate.of(2026, 12, 4));
    assertThat(rows.get(0).evidence()).isEqualTo("내일까지 보내주세요");
    assertThat(rows.get(0).messageId()).isEqualTo(env);
    AnalyzePersonalRequest req = captured();
    assertThat(req.includeTodos()).isEqualTo(Boolean.TRUE);
    assertThat(req.receivedAt()).isNotBlank();
  }

  @Test
  void 개인비서_사용자_요청에_includeTodos가_실린다() {
    when(assistantResolver.resolvePersonalOrEmpty(anyLong())).thenReturn(Optional.of(SPEC));
    when(assistantResolver.hasPersonalAssistant(anyLong())).thenReturn(true);
    Box box = MailAnalysisFixtures.mailbox(dsl, true);
    long env = seed(box, "minsu@acme.com");
    when(mailClient.analyzePersonal(any())).thenReturn(withTodos(false, null));

    analysis.analyzePersonal(box.userId(), env, analysis.newProfileCache());

    assertThat(captured().includeTodos()).isEqualTo(Boolean.TRUE);
  }

  @Test
  void 요청이_둘이면_제안이_두건() {
    Box box = MailAnalysisFixtures.mailbox(dsl, true);
    long env = seed(box, "minsu@acme.com");
    when(mailClient.analyzePersonal(any()))
        .thenReturn(
            withTodos(
                true,
                List.of(
                    new TodoItem("MY_TASK", "견적서 보내기", null, null),
                    new TodoItem("AWAITING_REPLY", "계약서 회신 기다리기", "잘못된날짜", "확인 후 회신"),
                    new TodoItem("OTHER", "버려질 종류", null, null),
                    new TodoItem("MY_TASK", "  ", null, null))));

    analysis.analyzePersonal(box.userId(), env, analysis.newProfileCache());

    List<SuggestionRow> rows = suggestions(box);
    assertThat(rows)
        .extracting(SuggestionRow::title)
        .containsExactlyInAnyOrder("견적서 보내기", "계약서 회신 기다리기");
    assertThat(rows)
        .filteredOn(r -> r.kind().equals("AWAITING_REPLY"))
        .allMatch(r -> r.dueDate() == null);
  }

  @Test
  void 긴_제목과_근거는_잘리고_최대_5건만_저장된다() {
    Box box = MailAnalysisFixtures.mailbox(dsl, true);
    long env = seed(box, "minsu@acme.com");
    List<TodoItem> many =
        List.of(
            new TodoItem("MY_TASK", "가".repeat(300), null, "나".repeat(500)),
            new TodoItem("MY_TASK", "일2", null, null),
            new TodoItem("MY_TASK", "일3", null, null),
            new TodoItem("MY_TASK", "일4", null, null),
            new TodoItem("MY_TASK", "일5", null, null),
            new TodoItem("MY_TASK", "일6", null, null));
    when(mailClient.analyzePersonal(any())).thenReturn(withTodos(false, many));

    analysis.analyzePersonal(box.userId(), env, analysis.newProfileCache());

    List<SuggestionRow> rows = suggestions(box);
    assertThat(rows).hasSize(5);
    assertThat(rows).anyMatch(r -> r.title().length() == 120 && r.evidence().length() == 300);
  }

  @Test
  void todos가_null이면_제안없이_회신필요만_저장() {
    Box box = MailAnalysisFixtures.mailbox(dsl, true);
    long env = seed(box, "minsu@acme.com");
    when(mailClient.analyzePersonal(any())).thenReturn(withTodos(true, null));

    analysis.analyzePersonal(box.userId(), env, analysis.newProfileCache());

    assertThat(suggestions(box)).isEmpty();
    assertThat(
            dsl.select(EMAIL_MESSAGE.AI_NEEDS_REPLY_RAW)
                .from(EMAIL_MESSAGE)
                .where(EMAIL_MESSAGE.ID.eq(env))
                .fetchOne(EMAIL_MESSAGE.AI_NEEDS_REPLY_RAW))
        .isTrue();
    assertThat(dsl.fetchCount(MAIL_TODO_SUGGESTION)).isZero();
  }

  @Test
  void 규칙으로_호출을_건너뛰면_제안없음() {
    Box box = MailAnalysisFixtures.mailbox(dsl, true);
    long env = seed(box, box.address()); // 자기 발신 — 규칙으로 회신 필요 false
    // 분류 보충도 필요 없게 원본 분류를 채워 호출 조건을 모두 끈다
    dsl.update(EMAIL_CONTENT)
        .set(EMAIL_CONTENT.AI_CATEGORY, "업무")
        .where(
            EMAIL_CONTENT.ID.eq(
                dsl.select(EMAIL_MESSAGE.CONTENT_ID)
                    .from(EMAIL_MESSAGE)
                    .where(EMAIL_MESSAGE.ID.eq(env))))
        .execute();

    analysis.analyzePersonal(box.userId(), env, analysis.newProfileCache());

    verify(mailClient, never()).analyzePersonal(any());
    assertThat(suggestions(box)).isEmpty();
  }

  private static final List<TodoItem> ONE_TODO =
      List.of(new TodoItem("MY_TASK", "견적서 보내기", null, "보내주세요"));

  /**
   * 리뷰 후속(WP-2391): 규칙으로 막힌 메일(자동 발신자)은 분류 보충 때문에 ④ 를 부르더라도 includeTodos 를 보내지 않고, 응답에 todos 가 와도
   * 저장하지 않는다 — 호출을 건너뛴 경우(규칙으로_호출을_건너뛰면_제안없음)와 결과가 같게.
   */
  @Test
  void 자동발신_메일은_분류보충으로_호출돼도_제안이_없다() {
    Box box = MailAnalysisFixtures.mailbox(dsl, true);
    long env = seed(box, "noreply@acme.com"); // 원본 분류가 비어 있어 분류 보충으로 호출된다
    when(mailClient.analyzePersonal(any())).thenReturn(withTodos(false, ONE_TODO));

    analysis.analyzePersonal(box.userId(), env, analysis.newProfileCache());

    assertThat(captured().includeTodos()).isNotEqualTo(Boolean.TRUE);
    assertThat(suggestions(box)).isEmpty();
  }

  @Test
  void 보낸편지함_메일은_includeTodos를_보내지_않고_제안이_없다() {
    Box box = MailAnalysisFixtures.mailbox(dsl, true);
    long sent = folderRepo.ensureFolder(box.accountId(), "SENT").id();
    long content = MailAnalysisFixtures.content(dsl, contentRepo, LONG_BODY, "미리보기");
    long env =
        MailAnalysisFixtures.envelope(
            dsl, box.accountId(), sent, content, "minsu@acme.com", box.address(), null);
    when(mailClient.analyzePersonal(any())).thenReturn(withTodos(true, ONE_TODO));

    analysis.analyzePersonal(box.userId(), env, analysis.newProfileCache());

    Boolean include = captured().includeTodos();
    assertThat(include == null || !include).isTrue();
    assertThat(suggestions(box)).isEmpty();
  }

  @Test
  void 내가_보낸_메일은_제안이_없다() {
    Box box = MailAnalysisFixtures.mailbox(dsl, true);
    long env = seed(box, box.address());
    dsl.update(EMAIL_CONTENT)
        .set(EMAIL_CONTENT.AI_CATEGORY, "업무")
        .where(
            EMAIL_CONTENT.ID.eq(
                dsl.select(EMAIL_MESSAGE.CONTENT_ID)
                    .from(EMAIL_MESSAGE)
                    .where(EMAIL_MESSAGE.ID.eq(env))))
        .execute();
    when(mailClient.analyzePersonal(any())).thenReturn(withTodos(true, ONE_TODO));

    analysis.analyzePersonal(box.userId(), env, analysis.newProfileCache());

    assertThat(suggestions(box)).isEmpty();
  }

  @Test
  void 받은지_15일된_받은편지함_메일은_제안이_없다() {
    Box box = MailAnalysisFixtures.mailbox(dsl, true);
    long env = seed(box, "minsu@acme.com");
    MailAnalysisFixtures.receivedDaysAgo(dsl, env, 15);
    when(mailClient.analyzePersonal(any())).thenReturn(withTodos(true, ONE_TODO));

    analysis.analyzePersonal(box.userId(), env, analysis.newProfileCache());

    Boolean include = captured().includeTodos();
    assertThat(include == null || !include).isTrue();
    assertThat(suggestions(box)).isEmpty();
  }

  @Test
  void 받은지_13일된_받은편지함_메일은_제안이_생긴다() {
    Box box = MailAnalysisFixtures.mailbox(dsl, true);
    long env = seed(box, "minsu@acme.com");
    MailAnalysisFixtures.receivedDaysAgo(dsl, env, 13);
    when(mailClient.analyzePersonal(any())).thenReturn(withTodos(true, ONE_TODO));

    analysis.analyzePersonal(box.userId(), env, analysis.newProfileCache());

    assertThat(captured().includeTodos()).isEqualTo(Boolean.TRUE);
    assertThat(suggestions(box)).hasSize(1);
  }

  /** WP-2393 리뷰 후속 — 보낸 메일의 다른 받는 사람이 숨은 참조(BCC)뿐이어도 회신 대기 추출 대상이다. 나에게만 보낸 메일은 여전히 아니다. */
  @Test
  void sentTodoEligible는_BCC_받는_사람도_센다() {
    Set<String> me = Set.of("me@acme.com");
    assertThat(MailAnalysisService.sentTodoEligible(sentCtx("me@acme.com", "boss@acme.com"), me))
        .isTrue();
    assertThat(MailAnalysisService.sentTodoEligible(sentCtx("me@acme.com", null), me)).isFalse();
    assertThat(MailAnalysisService.sentTodoEligible(sentCtx("me@acme.com", "ME@acme.com"), me))
        .isFalse();
  }

  /** 나 → to 로 오늘 보낸 메일(bcc 는 숨은 참조 헤더). */
  private static AnalysisContext sentCtx(String to, String bcc) {
    return new AnalysisContext(
        1L,
        1L,
        1L,
        true,
        "Sent",
        true,
        true,
        null,
        "me@acme.com",
        null,
        to,
        null,
        null,
        null,
        null,
        false,
        null,
        null,
        false,
        false,
        false,
        null,
        false,
        false,
        OffsetDateTime.now(),
        null,
        false,
        null,
        true,
        null,
        false,
        bcc);
  }

  /** WP-2393 리뷰 후속 — 회신 대기만 남길 때는 종류를 먼저 거른 뒤 5건 상한을 센다(MY_TASK 5건 뒤의 회신 대기가 버려지지 않는다). */
  @Test
  void toExtracted는_종류를_먼저_거르고_상한을_센다() {
    List<TodoItem> items = new ArrayList<>();
    for (int i = 0; i < 5; i++) {
      items.add(new TodoItem("MY_TASK", "할 일 " + i, null, null));
    }
    items.add(new TodoItem("AWAITING_REPLY", "회신 기다리기", null, null));

    assertThat(MailAnalysisService.toExtracted(items, MailAnalysisService.SENT_TODO_KINDS))
        .extracting(MailTodoExtracted::kind)
        .containsExactly("AWAITING_REPLY");
    assertThat(MailAnalysisService.toExtracted(items)).hasSize(5);
  }

  /** 받은 시각은 UTC 를 Asia/Seoul 로 바꿔 「yyyy-MM-dd(요일) HH:mm」 로 표기한다. */
  @Test
  void receivedAtWire는_서울_시각과_요일로_표기한다() {
    OffsetDateTime at = OffsetDateTime.of(2026, 12, 4, 15, 30, 0, 0, ZoneOffset.UTC);
    AnalysisContext ctx =
        new AnalysisContext(
            1L, 1L, 1L, true, "INBOX", true, false, null, null, null, null, null, null, null, null,
            false, null, null, false, false, false, null, false, false, at, null, false, null,
            false, null, false, null);

    assertThat(MailAnalysisService.receivedAtWire(ctx)).isEqualTo("2026-12-05(토) 00:30");
  }
}
