package com.workplace.issue.service;

import static com.workplace.jooq.Tables.ISSUE_RECURRENCE;
import static org.assertj.core.api.Assertions.assertThat;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.put;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import com.workplace.auth.service.AiAgentCredentialService;
import com.workplace.global.security.JwtTokenProvider;
import com.workplace.global.tenant.TenantContext;
import com.workplace.issue.dto.CreateIssueRequest;
import com.workplace.issue.outbound.IssueDomainEvents.IssueRecurringRunEvent;
import com.workplace.issue.repository.IssueAssigneeRepository;
import com.workplace.project.dto.CreateProjectRequest;
import com.workplace.project.repository.ProjectMemberRepository;
import com.workplace.project.service.ProjectService;
import com.workplace.support.IntegrationTestBase;
import com.workplace.support.TestFixtures;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import org.jooq.DSLContext;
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
 * WP-2293: 「직접 실행」 일정의 「지금 실행」 이벤트가 누른 사람이 맡긴 사람(created_by)인지(runByOwner)를 싣는다.
 *
 * <p>개인 프로젝트는 남의 개인 비서 잠금으로 비소유자가 누를 수 없어, 팀 프로젝트 + 팀 AI(개인 비서 아님) 담당으로 시드한다.
 */
@Transactional
@RecordApplicationEvents
class IssueRecurrenceRunByOwnerTest extends IntegrationTestBase {

  @Autowired MockMvc mvc;
  @Autowired DSLContext dsl;
  @Autowired JwtTokenProvider jwt;
  @Autowired ProjectService projectService;
  @Autowired ProjectMemberRepository projectMemberRepository;
  @Autowired IssueService issueService;
  @Autowired IssueAssigneeRepository assigneeRepository;
  @Autowired AiAgentCredentialService credentialService;
  @Autowired ApplicationEvents events;
  @Autowired ObjectMapper om;
  @Autowired com.workplace.chat.repository.ChatThreadRepository chatThreadRepository;

  private long owner;
  private long other;
  private String key;
  private int number;
  private long issueId;
  private long agent;

  @BeforeEach
  void seed() throws Exception {
    TenantContext.set(1L);
    owner = withMembership(TestFixtures.createHuman(dsl));
    TestFixtures.grantRole(dsl, owner, "USER");
    other = withMembership(TestFixtures.createHuman(dsl));
    TestFixtures.grantRole(dsl, other, "USER");
    agent = withMembership(TestFixtures.createAgentWithToken(dsl, credentialService, owner));
    var project =
        projectService.create(
            owner,
            new CreateProjectRequest("RBO" + (System.nanoTime() % 100000), "팀", null, "TEAM"));
    key = project.key();
    projectMemberRepository.insert(project.id(), agent, "MEMBER");
    projectMemberRepository.insert(project.id(), other, "MEMBER");
    var issue =
        issueService.create(
            owner,
            key,
            new CreateIssueRequest("주간 보고 메일", "보고 메일을 보내 줘", null, null, null, null, null, null));
    number = issue.number();
    issueId = issue.id();
    assigneeRepository.add(issue.id(), agent, owner);
    call(put(path()).content("{\"rrule\":\"FREQ=MANUAL\",\"time\":\"09:00\"}"), owner)
        .andExpect(status().isOk());
  }

  @AfterEach
  void clearTenant() {
    TenantContext.clear();
  }

  @Test
  void 직접_실행을_맡긴_사람이_지금_실행하면_runByOwner_가_true_다() throws Exception {
    call(post(path() + "/test-runs"), owner).andExpect(status().isAccepted());

    var sent = events.stream(IssueRecurringRunEvent.class).toList();
    assertThat(sent).hasSize(1);
    assertThat(sent.get(0).runByOwner()).isEqualTo(Boolean.TRUE);
  }

  @Test
  void 직접_실행을_다른_구성원이_지금_실행하면_runByOwner_가_false_다() throws Exception {
    call(post(path() + "/test-runs"), other).andExpect(status().isAccepted());

    var sent = events.stream(IssueRecurringRunEvent.class).toList();
    assertThat(sent).hasSize(1);
    assertThat(sent.get(0).runByOwner()).isEqualTo(Boolean.FALSE);
  }

  // WP-2293: 테스트 질문은 누른 사람만 답한다 — 맡긴 사람이 눌러 답하면 이어 처리도 runByOwner=true(다시 묻지 않게), 다른 구성원이면 false.
  @Test
  void 맡긴_사람이_누르고_답한_이어_처리는_runByOwner_가_true_다() throws Exception {
    var followUp = askThenAnswer(owner);
    assertThat(followUp.runByOwner()).isEqualTo(Boolean.TRUE);
  }

  @Test
  void 다른_구성원이_누르고_답한_이어_처리는_runByOwner_가_false_다() throws Exception {
    var followUp = askThenAnswer(other);
    assertThat(followUp.runByOwner()).isEqualTo(Boolean.FALSE);
  }

  /** caller 가 「지금 실행」을 누르고, AI 가 질문으로 보고하고, 같은 caller 가 답해 나온 이어 처리 이벤트를 돌려준다. */
  private IssueRecurringRunEvent askThenAnswer(long caller) throws Exception {
    call(post(path() + "/test-runs"), caller).andExpect(status().isAccepted());
    String testRun =
        dsl.select(ISSUE_RECURRENCE.TEST_RUN_ID)
            .from(ISSUE_RECURRENCE)
            .where(ISSUE_RECURRENCE.ISSUE_ID.eq(issueId))
            .fetchOne(ISSUE_RECURRENCE.TEST_RUN_ID);
    var body = new HashMap<String, Object>();
    body.put("runId", testRun);
    body.put("ok", true);
    body.put("message", "메일을 보낼까요?");
    body.put("question", true);
    mvc.perform(
            post("/api/v1/internal/issue-recurrence/" + issueId + "/runs")
                .header("Authorization", "Internal test-token")
                .header("X-On-Behalf-Of", String.valueOf(agent))
                .header("X-On-Behalf-Of-Tenant", "1")
                .contentType(MediaType.APPLICATION_JSON)
                .content(om.writeValueAsString(body)))
        .andExpect(status().isNoContent());
    TenantContext.set(1L);
    long threadId = chatThreadRepository.insertIfAbsent(issueId);
    call(
            post("/api/v1/chat/threads/" + threadId + "/messages")
                .content(om.writeValueAsString(Map.of("body", "진행"))),
            caller)
        .andExpect(status().isCreated());
    List<IssueRecurringRunEvent> followUps =
        events.stream(IssueRecurringRunEvent.class).filter(e -> e.followUp() != null).toList();
    assertThat(followUps).hasSize(1);
    return followUps.get(0);
  }

  private String path() {
    return "/api/v1/projects/" + key + "/issues/" + number + "/recurrence";
  }

  private ResultActions call(MockHttpServletRequestBuilder req, long caller) throws Exception {
    req.header("Authorization", "Bearer " + jwt.generateAccessToken(caller, "u-" + caller, 1L))
        .contentType(MediaType.APPLICATION_JSON);
    ResultActions r = mvc.perform(req);
    TenantContext.set(1L);
    return r;
  }
}
