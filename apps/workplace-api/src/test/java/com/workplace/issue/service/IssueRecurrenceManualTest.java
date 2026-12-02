package com.workplace.issue.service;

import static com.workplace.jooq.Tables.AGENT_WORK;
import static com.workplace.jooq.Tables.CHAT_MESSAGE;
import static com.workplace.jooq.Tables.ISSUE_RECURRENCE;
import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.assertj.core.api.Assertions.tuple;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.put;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import com.workplace.auth.repository.PersonalAssistantRepository;
import com.workplace.auth.service.AiAgentCredentialService;
import com.workplace.chat.repository.ChatThreadRepository;
import com.workplace.global.security.JwtTokenProvider;
import com.workplace.global.tenant.TenantContext;
import com.workplace.issue.dto.CreateIssueRequest;
import com.workplace.issue.exception.InvalidIssueRecurrenceException;
import com.workplace.issue.outbound.IssueDomainEvents.IssueRecurringRunEvent;
import com.workplace.issue.outbound.IssueDomainEvents.IssueRecurringRunEvent.ChatLine;
import com.workplace.issue.repository.IssueAssigneeRepository;
import com.workplace.project.dto.CreateProjectRequest;
import com.workplace.project.repository.ProjectMemberRepository;
import com.workplace.project.service.ProjectService;
import com.workplace.support.IntegrationTestBase;
import com.workplace.support.TestFixtures;
import java.time.Instant;
import java.time.LocalTime;
import java.time.ZoneOffset;
import java.time.temporal.ChronoUnit;
import java.util.HashMap;
import java.util.List;
import org.jooq.DSLContext;
import org.jooq.JSONB;
import org.jooq.Record;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.http.MediaType;
import org.springframework.test.context.event.ApplicationEvents;
import org.springframework.test.context.event.RecordApplicationEvents;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.ResultActions;
import org.springframework.test.web.servlet.request.MockHttpServletRequestBuilder;
import org.springframework.transaction.annotation.Transactional;
import tools.jackson.databind.ObjectMapper;

/**
 * 「직접 실행」 일정(FREQ=MANUAL, WP-2291) 테스트 — 규칙 정규화·검증, 저장 시 다음 회차 없음(nextRunAt null·켜짐 유지)과 작업 기록 메모,
 * 스케줄러가 깨우지 않음, 「지금 실행」으로만 돌고 결과 뒤에도 일정·작업 기록이 그대로임, 다른 일정과 오가며 저장.
 *
 * <p>시드는 {@link IssueRecurrenceRunNowTest} 와 같다 — 개인 프로젝트(owner 소유) + 이슈 1건, owner 의 개인 비서(agent,
 * 토큰 보유)가 멤버·담당자. 시드가 매일 08:00 일정을 저장해 두므로, 직접 실행 테스트는 그 위에 FREQ=MANUAL 로 다시 저장한다.
 */
@Transactional
@RecordApplicationEvents
class IssueRecurrenceManualTest extends IntegrationTestBase {

  private static final String INTERNAL_TOKEN = "test-token";

  @Autowired MockMvc mvc;
  @Autowired ObjectMapper om;
  @Autowired DSLContext dsl;
  @Autowired JwtTokenProvider jwt;
  @Autowired ProjectService projectService;
  @Autowired ProjectMemberRepository projectMemberRepository;
  @Autowired IssueService issueService;
  @Autowired IssueAssigneeRepository assigneeRepository;
  @Autowired PersonalAssistantRepository personalAssistantRepository;
  @Autowired AiAgentCredentialService credentialService;
  @Autowired IssueRecurrenceService recurrenceService;
  @Autowired com.workplace.issue.repository.IssueRecurrenceRepository recurrenceRepository;
  @Autowired IssueRecurrenceRules rules;
  @Autowired ApplicationEvents events;
  @Autowired ChatThreadRepository chatThreadRepository;

  private long owner;
  private long agent;
  private String key;
  private long issueId;
  private int number;
  private long projectId;

  @BeforeEach
  void seed() throws Exception {
    TenantContext.set(1L);
    owner = withMembership(TestFixtures.createHuman(dsl));
    TestFixtures.grantRole(dsl, owner, "USER");
    agent = withMembership(TestFixtures.createAgentWithToken(dsl, credentialService, owner));
    personalAssistantRepository.setAgentId(owner, agent);
    var project =
        projectService.create(owner, new CreateProjectRequest(null, "개인", null, "PERSONAL"));
    key = project.key();
    projectId = project.id();
    projectMemberRepository.insert(project.id(), agent, "MEMBER");
    var issue =
        issueService.create(
            owner,
            key,
            new CreateIssueRequest(
                "주간 보고 메일", "매주 보고 메일을 팀장님께 바로 보내 줘", null, null, null, null, null, null));
    issueId = issue.id();
    number = issue.number();
    assigneeRepository.add(issueId, agent, owner);
    call(put(path()).content(req("FREQ=DAILY", "08:00")), owner).andExpect(status().isOk());
  }

  @AfterEach
  void clearTenant() {
    TenantContext.clear();
  }

  // ───────────────────────────── 규칙 ─────────────────────────────

  @Test
  void 직접_실행_규칙은_FREQ_MANUAL_로_정규화하고_다른_항목은_받지_않는다() {
    assertThat(rules.normalizeRrule("freq=manual")).isEqualTo("FREQ=MANUAL");
    assertThat(rules.normalizeRrule(" FREQ=MANUAL ")).isEqualTo("FREQ=MANUAL");
    assertThatThrownBy(() -> rules.normalizeRrule("FREQ=MANUAL;BYDAY=MO"))
        .isInstanceOf(InvalidIssueRecurrenceException.class);
    assertThatThrownBy(() -> rules.normalizeRrule("FREQ=MANUAL;INTERVAL=1"))
        .isInstanceOf(InvalidIssueRecurrenceException.class);
    assertThatThrownBy(() -> rules.normalizeRrule("FREQ=MANUAL;DATE=2026-12-03"))
        .isInstanceOf(InvalidIssueRecurrenceException.class);
    // 저장 입구(시각 검사 포함)도 그대로 통과한다.
    assertThat(rules.normalizeForSave("FREQ=MANUAL", LocalTime.of(9, 0), Instant.now()))
        .isEqualTo("FREQ=MANUAL");
  }

  @Test
  void 직접_실행은_다음_회차가_없고_isManual_로_가린다() {
    assertThat(rules.nextRunAfter("FREQ=MANUAL", LocalTime.of(9, 0), Instant.now())).isNull();
    assertThat(IssueRecurrenceRules.isManual("FREQ=MANUAL")).isTrue();
    assertThat(IssueRecurrenceRules.isManual("freq=manual")).isTrue();
    assertThat(IssueRecurrenceRules.isManual("FREQ=MANUAL;BYDAY=MO")).isFalse();
    assertThat(IssueRecurrenceRules.isManual("FREQ=ONCE")).isFalse();
    assertThat(IssueRecurrenceRules.isManual("FREQ=DAILY")).isFalse();
    assertThat(IssueRecurrenceRules.isManual(null)).isFalse();
    // 「한 번만」·「몇 시간마다」 판정에도 걸리지 않는다.
    assertThat(IssueRecurrenceRules.isOnce("FREQ=MANUAL")).isFalse();
    assertThat(IssueRecurrenceRules.isHourly("FREQ=MANUAL")).isFalse();
  }

  // ───────────────────────────── 저장 ─────────────────────────────

  @Test
  void 직접_실행으로_저장하면_다음_회차_없이_켜지고_작업_기록은_직접_실행_메모다() throws Exception {
    call(put(path()).content(req("FREQ=MANUAL", "09:00")), owner)
        .andExpect(status().isOk())
        .andExpect(jsonPath("$.rrule").value("FREQ=MANUAL"))
        .andExpect(jsonPath("$.time").value("09:00"))
        .andExpect(jsonPath("$.enabled").value(true))
        .andExpect(jsonPath("$.nextRunAt").doesNotExist());
    call(get(path()), owner)
        .andExpect(status().isOk())
        .andExpect(jsonPath("$.rrule").value("FREQ=MANUAL"))
        .andExpect(jsonPath("$.enabled").value(true))
        .andExpect(jsonPath("$.nextRunAt").doesNotExist());

    Record work = activeWork();
    assertThat(work.get(AGENT_WORK.STATE)).isEqualTo("SCHEDULED");
    assertThat(work.get(AGENT_WORK.NOTE)).isEqualTo(IssueRecurrenceService.NOTE_MANUAL);
    assertThat(work.get(AGENT_WORK.NOTE)).isEqualTo("직접 실행 — 「지금 실행」을 누를 때만 돕니다");
    // 시각 없는 대기 — 다음 회차 시각을 싣지 않는다.
    assertThat(work.get(AGENT_WORK.NEXT_RUN_AT)).isNull();
  }

  @Test
  void 스케줄러는_직접_실행_일정을_깨우지_않는다() throws Exception {
    call(put(path()).content(req("FREQ=MANUAL", "09:00")), owner).andExpect(status().isOk());

    assertThat(recurrenceService.runDue(Instant.now().plus(3650, ChronoUnit.DAYS))).isZero();

    assertThat(events.stream(IssueRecurringRunEvent.class)).isEmpty();
    Record r = row();
    assertThat(r.get(ISSUE_RECURRENCE.ENABLED)).isTrue();
    assertThat(r.get(ISSUE_RECURRENCE.NEXT_RUN_AT)).isNull();
    assertThat(r.get(ISSUE_RECURRENCE.RUN_COUNT)).isZero();
  }

  @Test
  void 지금_실행으로_돌고_결과_뒤에도_켜짐_다음회차없음_메모가_그대로다() throws Exception {
    call(put(path()).content(req("FREQ=MANUAL", "09:00")), owner).andExpect(status().isOk());

    runNow(owner).andExpect(status().isAccepted());
    var sent = events.stream(IssueRecurringRunEvent.class).toList();
    assertThat(sent).hasSize(1);
    assertThat(sent.get(0).test()).isTrue();

    report(sent.get(0).runId(), true, "정리했습니다", false, null).andExpect(status().isNoContent());
    Record done = row();
    assertThat(done.get(ISSUE_RECURRENCE.ENABLED)).isTrue();
    assertThat(done.get(ISSUE_RECURRENCE.NEXT_RUN_AT)).isNull();
    assertThat(done.get(ISSUE_RECURRENCE.TEST_RUN_ID)).isNull();
    assertThat(activeWork().get(AGENT_WORK.STATE)).isEqualTo("SCHEDULED");
    assertThat(activeWork().get(AGENT_WORK.NOTE)).isEqualTo(IssueRecurrenceService.NOTE_MANUAL);

    // 실패 보고도 일정을 끄지 않는다(연속 실패로 세지 않음) — 세 번 실패해도 켜져 있다.
    for (int i = 0; i < 3; i++) {
      runNow(owner).andExpect(status().isAccepted());
      report(row().get(ISSUE_RECURRENCE.TEST_RUN_ID), false, "연결이 끊겼습니다", false, null)
          .andExpect(status().isNoContent());
    }
    Record failed = row();
    assertThat(failed.get(ISSUE_RECURRENCE.ENABLED)).isTrue();
    assertThat(failed.get(ISSUE_RECURRENCE.NEXT_RUN_AT)).isNull();
    assertThat(failed.get(ISSUE_RECURRENCE.CONSECUTIVE_FAILURES)).isZero();
    assertThat(activeWork().get(AGENT_WORK.NOTE)).isEqualTo(IssueRecurrenceService.NOTE_MANUAL);
  }

  @Test
  void 직접_실행의_지금_실행은_새_글_기준_시각을_보낸_시각으로_옮긴다() throws Exception {
    call(put(path()).content(req("FREQ=MANUAL", "09:00")), owner).andExpect(status().isOk());
    long threadId = chatThreadRepository.insertIfAbsent(issueId);
    // DB 는 마이크로초까지만 저장한다 — 왕복 뒤 값과 비교가 깨지지 않게 잘라 둔다.
    Instant base = Instant.now().truncatedTo(ChronoUnit.MICROS).minus(2, ChronoUnit.DAYS);
    message(threadId, "첫 실행 전 글", base);

    // 첫 실행 — 앞선 실행이 없어 최근 글은 모두 새 글이다.
    runNow(owner).andExpect(status().isAccepted());
    var first = events.stream(IssueRecurringRunEvent.class).toList();
    assertThat(first).hasSize(1);
    assertThat(first.get(0).recentChat().humanMessages())
        .extracting(ChatLine::body, ChatLine::isNew)
        .containsExactly(tuple("첫 실행 전 글", true));
    Record afterFirst = row();
    // 맥락을 읽은 뒤 보낸 시각으로 옮겼다. 회차 수·다음 회차·켜짐은 그대로(테스트 실행 자리).
    assertThat(afterFirst.get(ISSUE_RECURRENCE.LAST_RUN_AT)).isNotNull();
    assertThat(afterFirst.get(ISSUE_RECURRENCE.RUN_COUNT)).isZero();
    assertThat(afterFirst.get(ISSUE_RECURRENCE.NEXT_RUN_AT)).isNull();
    assertThat(afterFirst.get(ISSUE_RECURRENCE.ENABLED)).isTrue();
    report(first.get(0).runId(), true, "정리했습니다", false, null).andExpect(status().isNoContent());

    // 두 실행 사이 글 — 첫 실행을 보낸 시각 뒤.
    Instant firstRanAt = afterFirst.get(ISSUE_RECURRENCE.LAST_RUN_AT).toInstant();
    message(threadId, "사이 글", firstRanAt.plusSeconds(1));

    runNow(owner).andExpect(status().isAccepted());
    var sent = events.stream(IssueRecurringRunEvent.class).toList();
    assertThat(sent).hasSize(2);
    // 첫 실행 전 글은 더는 새 글이 아니고, 그 사이 글만 새 글이다.
    assertThat(sent.get(1).recentChat().humanMessages())
        .extracting(ChatLine::body, ChatLine::isNew)
        .containsExactly(tuple("첫 실행 전 글", false), tuple("사이 글", true));
    assertThat(row().get(ISSUE_RECURRENCE.RUN_COUNT)).isZero();
    assertThat(activeWork().get(AGENT_WORK.NOTE)).isEqualTo(IssueRecurrenceService.NOTE_MANUAL);
  }

  @Test
  void 정기_회차가_도는_중에_직접_실행으로_바꾸면_그_결과_뒤_작업_기록은_직접_실행_메모로_돌아온다() throws Exception {
    // 매일 회차를 보낸 뒤(결과 대기) 직접 실행으로 다시 저장한다.
    setNextRunAt(Instant.now().minusSeconds(60));
    assertThat(recurrenceService.runDue(Instant.now())).isEqualTo(1);
    String pending = row().get(ISSUE_RECURRENCE.PENDING_RUN_ID);
    call(put(path()).content(req("FREQ=MANUAL", "09:00")), owner).andExpect(status().isOk());
    // 도는 회차가 있어 「작업 중」 그대로다.
    assertThat(activeWork().get(AGENT_WORK.STATE)).isEqualTo("WORKING");

    report(pending, true, "오늘 정리", false, null).andExpect(status().isNoContent());

    Record work = activeWork();
    assertThat(work.get(AGENT_WORK.STATE)).isEqualTo("SCHEDULED");
    assertThat(work.get(AGENT_WORK.NOTE)).isEqualTo(IssueRecurrenceService.NOTE_MANUAL);
    assertThat(work.get(AGENT_WORK.NEXT_RUN_AT)).isNull();
    assertThat(row().get(ISSUE_RECURRENCE.ENABLED)).isTrue();
    assertThat(row().get(ISSUE_RECURRENCE.NEXT_RUN_AT)).isNull();
  }

  @Test
  void 직접_실행과_매일을_오가며_저장하면_다음_회차가_생기고_사라진다() throws Exception {
    call(put(path()).content(req("FREQ=MANUAL", "09:00")), owner).andExpect(status().isOk());
    assertThat(row().get(ISSUE_RECURRENCE.NEXT_RUN_AT)).isNull();

    call(put(path()).content(req("FREQ=DAILY", "09:00")), owner)
        .andExpect(status().isOk())
        .andExpect(jsonPath("$.nextRunAt").isNotEmpty());
    assertThat(row().get(ISSUE_RECURRENCE.NEXT_RUN_AT)).isNotNull();
    assertThat(activeWork().get(AGENT_WORK.NOTE)).isEqualTo(IssueRecurrenceService.NOTE_SCHEDULED);

    call(put(path()).content(req("FREQ=MANUAL", "09:00")), owner)
        .andExpect(status().isOk())
        .andExpect(jsonPath("$.nextRunAt").doesNotExist());
    assertThat(row().get(ISSUE_RECURRENCE.NEXT_RUN_AT)).isNull();
    assertThat(activeWork().get(AGENT_WORK.NOTE)).isEqualTo(IssueRecurrenceService.NOTE_MANUAL);
  }

  // ───────────────────────────── 도우미 ─────────────────────────────

  private ResultActions runNow(long as) throws Exception {
    return call(post(path() + "/test-runs"), as);
  }

  /** 이 이슈 챗에 사람(owner) 글을 직접 넣는다 — created_at 을 명시해 새 글 기준과의 앞뒤를 정한다. */
  private void message(long threadId, String body, Instant at) {
    dsl.insertInto(CHAT_MESSAGE)
        .set(CHAT_MESSAGE.THREAD_ID, threadId)
        .set(CHAT_MESSAGE.AUTHOR_ID, owner)
        .set(CHAT_MESSAGE.BODY, body)
        .set(CHAT_MESSAGE.MENTIONS, JSONB.valueOf("[]"))
        .set(CHAT_MESSAGE.CREATED_AT, at.atOffset(ZoneOffset.UTC))
        .execute();
  }

  private void setNextRunAt(Instant t) {
    dsl.update(ISSUE_RECURRENCE)
        .set(ISSUE_RECURRENCE.NEXT_RUN_AT, t.atOffset(ZoneOffset.UTC))
        .where(ISSUE_RECURRENCE.ISSUE_ID.eq(issueId))
        .execute();
  }

  private Record row() {
    return dsl.selectFrom(ISSUE_RECURRENCE).where(ISSUE_RECURRENCE.ISSUE_ID.eq(issueId)).fetchOne();
  }

  private Record activeWork() {
    Record r =
        dsl.selectFrom(AGENT_WORK)
            .where(AGENT_WORK.ISSUE_ID.eq(issueId))
            .and(AGENT_WORK.WORKER_ID.eq(agent))
            .and(AGENT_WORK.ENDED_AT.isNull())
            .fetchOne();
    assertThat(r).as("진행 중 AI 작업").isNotNull();
    return r;
  }

  /** ai-agent 의 내부 결과 보고(실행 AI 대행). pausedActions 는 테스트 실행이 멈춘 쓰기 목록이다. */
  private ResultActions report(
      String runId, boolean ok, String message, boolean question, List<?> pausedActions)
      throws Exception {
    var body = new HashMap<String, Object>();
    body.put("runId", runId);
    body.put("ok", ok);
    body.put("message", message);
    body.put("question", question);
    if (pausedActions != null) body.put("pausedActions", pausedActions);
    var r =
        mvc.perform(
            post("/api/v1/internal/issue-recurrence/" + issueId + "/runs")
                .header("Authorization", "Internal " + INTERNAL_TOKEN)
                .header("X-On-Behalf-Of", String.valueOf(agent))
                .header("X-On-Behalf-Of-Tenant", "1")
                .contentType(MediaType.APPLICATION_JSON)
                .content(om.writeValueAsString(body)));
    TenantContext.set(1L);
    return r;
  }

  private String path() {
    return "/api/v1/projects/" + key + "/issues/" + number + "/recurrence";
  }

  private String req(String rrule, String time) throws Exception {
    var m = new HashMap<String, Object>();
    m.put("rrule", rrule);
    m.put("time", time);
    return om.writeValueAsString(m);
  }

  private ResultActions call(MockHttpServletRequestBuilder req, long caller) throws Exception {
    req.header("Authorization", "Bearer " + jwt.generateAccessToken(caller, "u-" + caller, 1L))
        .contentType(MediaType.APPLICATION_JSON);
    ResultActions r = mvc.perform(req);
    TenantContext.set(1L);
    return r;
  }
}
