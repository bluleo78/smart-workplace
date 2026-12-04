package com.workplace.agentruntime;

import static com.workplace.jooq.Tables.AGENT_WORK;
import static com.workplace.jooq.Tables.AGENT_WORK_EVENT;
import static com.workplace.jooq.Tables.CHAT_MESSAGE;
import static com.workplace.jooq.Tables.ISSUE;
import static com.workplace.jooq.Tables.ISSUE_COMMENT;
import static com.workplace.jooq.Tables.ISSUE_TYPE_DEF;
import static com.workplace.jooq.Tables.NOTIFICATION;
import static com.workplace.support.TestFixtures.uniqueProjectKey;
import static org.assertj.core.api.Assertions.assertThat;
import static org.springframework.security.test.web.servlet.request.SecurityMockMvcRequestPostProcessors.authentication;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.put;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import com.workplace.auth.service.AgentApiKeyService;
import com.workplace.global.tenant.TenantContext;
import com.workplace.issue.dto.AgentWorkState;
import com.workplace.issue.repository.IssueRepository;
import com.workplace.project.dto.CreateProjectRequest;
import com.workplace.project.service.ProjectService;
import com.workplace.support.IntegrationTestBase;
import com.workplace.support.TestFixtures;
import com.workplace.support.WebSessionAuth;
import java.time.OffsetDateTime;
import java.util.List;
import org.jooq.DSLContext;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.http.MediaType;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.ResultActions;
import org.springframework.transaction.annotation.Transactional;

/**
 * WP-2352 AI 하트비트 API 통합 테스트 — PUT /agent-runtime/me/heartbeat 가 이슈(와 상위 이슈)의 내 작업 중 행 heartbeat_at
 * 만 1분 제한으로 찍고, 이력·챗·댓글·알림·updated_at 은 건드리지 않는다.
 */
@Transactional
class AgentHeartbeatApiTest extends IntegrationTestBase {

  private static final String URL = "/api/v1/agent-runtime/me/heartbeat";

  @Autowired MockMvc mvc;
  @Autowired DSLContext dsl;
  @Autowired AgentApiKeyService keyService;
  @Autowired ProjectService projectService;
  @Autowired IssueRepository issueRepository;

  private long admin;
  private long agent;
  private long otherAgent;
  private String key;
  private String projectKey;
  private long projectId;
  private long parentId;
  private int parentNo;
  private long childId;
  private int childNo;
  private final OffsetDateTime old = OffsetDateTime.now().minusMinutes(10);

  @BeforeEach
  void seed() {
    TenantContext.set(1L);
    admin = TestFixtures.activeMemberOfCurrentTenant(dsl, TestFixtures.createHuman(dsl));
    TestFixtures.grantRole(dsl, admin, "ADMIN");
    agent = TestFixtures.activeMemberOfCurrentTenant(dsl, TestFixtures.createAgentNoToken(dsl));
    otherAgent =
        TestFixtures.activeMemberOfCurrentTenant(dsl, TestFixtures.createAgentNoToken(dsl));
    key = keyService.issueManaged(agent, 1L, null, null, "L1").plaintext();
    projectKey = uniqueProjectKey("HB");
    projectId =
        projectService
            .create(admin, new CreateProjectRequest(projectKey, "하트비트", "x", "TEAM"))
            .id();
    TenantContext.set(1L);
    parentNo = 1;
    parentId = issue(parentNo, null);
    childNo = 2;
    childId = issue(childNo, parentId);
  }

  /** 이슈를 저장소를 거치지 않고 넣는다(담당 지정 이벤트·워크플로우 자동 시작 회피). */
  private long issue(int number, Long parent) {
    Long type =
        dsl.select(ISSUE_TYPE_DEF.ID)
            .from(ISSUE_TYPE_DEF)
            .where(ISSUE_TYPE_DEF.PROJECT_ID.eq(projectId).and(ISSUE_TYPE_DEF.NAME.eq("TASK")))
            .fetchSingle(ISSUE_TYPE_DEF.ID);
    return dsl.insertInto(ISSUE)
        .set(ISSUE.PROJECT_ID, projectId)
        .set(ISSUE.NUMBER, number)
        .set(ISSUE.TITLE, "이슈")
        .set(ISSUE.STATUS, "TODO")
        .set(ISSUE.STATUS_ID, TestFixtures.defaultStatusId(projectId, "TODO"))
        .set(ISSUE.TYPE_ID, type)
        .set(ISSUE.REPORTER_ID, admin)
        .set(ISSUE.PARENT_ISSUE_ID, parent)
        .returning(ISSUE.ID)
        .fetchOne()
        .getId();
  }

  /** 진행 행 — updated_at 을 과거로 박아 두어 하트비트가 올리지 않음을 볼 수 있게 한다. */
  private long work(long issueId, long worker, String state) {
    return dsl.insertInto(AGENT_WORK)
        .set(AGENT_WORK.ISSUE_ID, issueId)
        .set(AGENT_WORK.WORKER_ID, worker)
        .set(AGENT_WORK.STATE, state)
        .set(AGENT_WORK.UPDATED_AT, old)
        .returning(AGENT_WORK.ID)
        .fetchOne()
        .getId();
  }

  private OffsetDateTime beat(long workId) {
    return dsl.select(AGENT_WORK.HEARTBEAT_AT)
        .from(AGENT_WORK)
        .where(AGENT_WORK.ID.eq(workId))
        .fetchSingle(AGENT_WORK.HEARTBEAT_AT);
  }

  private OffsetDateTime updated(long workId) {
    return dsl.select(AGENT_WORK.UPDATED_AT)
        .from(AGENT_WORK)
        .where(AGENT_WORK.ID.eq(workId))
        .fetchSingle(AGENT_WORK.UPDATED_AT);
  }

  private ResultActions heartbeat(String issueKey) throws Exception {
    useTenant(1L);
    ResultActions r =
        mvc.perform(
            put(URL)
                .header("Authorization", "Bearer " + key)
                .contentType(MediaType.APPLICATION_JSON)
                .content("{\"issueKey\":\"" + issueKey + "\"}"));
    useTenant(1L);
    return r;
  }

  private String k(int number) {
    return projectKey + "-" + number;
  }

  private List<Integer> counts() {
    return List.of(
        dsl.fetchCount(AGENT_WORK_EVENT),
        dsl.fetchCount(CHAT_MESSAGE),
        dsl.fetchCount(ISSUE_COMMENT),
        dsl.fetchCount(NOTIFICATION));
  }

  /** 작업 중 행에만 heartbeat_at 이 찍히고 updated_at·이력·챗·댓글·알림은 그대로다. */
  @Test
  void heartbeat_stampsOnlyHeartbeatAt() throws Exception {
    long w = work(parentId, agent, AgentWorkState.WORKING);
    var before = counts();
    var updatedBefore = updated(w);

    heartbeat(k(parentNo)).andExpect(status().isNoContent());

    assertThat(beat(w)).isNotNull();
    assertThat(updated(w)).isEqualTo(updatedBefore);
    assertThat(counts()).isEqualTo(before);
  }

  /** 하위 이슈 키로 보내면 부모 이슈의 내 작업 중 행에도 찍힌다. */
  @Test
  void heartbeat_fromChild_stampsAncestorRow() throws Exception {
    long parentWork = work(parentId, agent, AgentWorkState.WORKING);
    long childWork = work(childId, agent, AgentWorkState.WORKING);

    heartbeat(k(childNo)).andExpect(status().isNoContent());

    assertThat(beat(parentWork)).isNotNull();
    assertThat(beat(childWork)).isNotNull();
  }

  /** 부모 사슬에 순환이 있어도 하트비트와 하위 키 조회가 끝나고 순환 안의 행에 찍힌다(WP-2352 리뷰). */
  @Test
  void cyclicParentChain_terminates() throws Exception {
    long parentWork = work(parentId, agent, AgentWorkState.WORKING);
    dsl.update(ISSUE).set(ISSUE.PARENT_ISSUE_ID, childId).where(ISSUE.ID.eq(parentId)).execute();

    heartbeat(k(childNo)).andExpect(status().isNoContent());

    assertThat(beat(parentWork)).isNotNull();
    assertThat(issueRepository.descendantKeys(parentId))
        .containsExactlyInAnyOrder(k(parentNo), k(childNo));
  }

  /** 삭제된 중간 부모 아래는 하위로 보지 않는다 — 다른 프로젝트의 하위 키는 프로젝트 키 접두로 그대로 나온다. */
  @Test
  void descendantKeys_skipsDeletedMiddle_andKeepsOtherProjectKeys() {
    long grand = issue(3, childId);
    String otherKey = uniqueProjectKey("HC");
    long otherProject =
        projectService.create(admin, new CreateProjectRequest(otherKey, "다른", "x", "TEAM")).id();
    TenantContext.set(1L);
    long otherChild = issue(4, parentId);
    dsl.update(ISSUE)
        .set(ISSUE.PROJECT_ID, otherProject)
        .set(ISSUE.NUMBER, 1)
        .set(ISSUE.STATUS_ID, TestFixtures.defaultStatusId(otherProject, "TODO"))
        .set(
            ISSUE.TYPE_ID,
            dsl.select(ISSUE_TYPE_DEF.ID)
                .from(ISSUE_TYPE_DEF)
                .where(
                    ISSUE_TYPE_DEF.PROJECT_ID.eq(otherProject).and(ISSUE_TYPE_DEF.NAME.eq("TASK")))
                .fetchSingle(ISSUE_TYPE_DEF.ID))
        .where(ISSUE.ID.eq(otherChild))
        .execute();
    assertThat(issueRepository.descendantKeys(parentId))
        .containsExactlyInAnyOrder(k(childNo), k(3), otherKey + "-1");

    dsl.update(ISSUE)
        .set(ISSUE.DELETED_AT, OffsetDateTime.now())
        .where(ISSUE.ID.eq(childId))
        .execute();

    assertThat(issueRepository.descendantKeys(parentId)).containsExactly(otherKey + "-1");
    assertThat(grand).isPositive();
  }

  /** 답변 필요 행과 다른 AI 의 작업 중 행은 건드리지 않는다. */
  @Test
  void heartbeat_ignoresOtherStatesAndOtherWorkers() throws Exception {
    long input = work(parentId, agent, AgentWorkState.INPUT_REQUIRED);
    long others = work(parentId, otherAgent, AgentWorkState.WORKING);

    heartbeat(k(parentNo)).andExpect(status().isNoContent());

    assertThat(beat(input)).isNull();
    assertThat(beat(others)).isNull();
  }

  /** 1분 안 두 번째 호출은 heartbeat_at 을 바꾸지 않고, 1분이 지나면 다시 갱신한다. */
  @Test
  void heartbeat_throttledToOncePerMinute() throws Exception {
    long w = work(parentId, agent, AgentWorkState.WORKING);
    heartbeat(k(parentNo)).andExpect(status().isNoContent());
    var first = beat(w);

    heartbeat(k(parentNo)).andExpect(status().isNoContent());
    assertThat(beat(w)).isEqualTo(first);

    dsl.update(AGENT_WORK)
        .set(AGENT_WORK.HEARTBEAT_AT, first.minusMinutes(2))
        .where(AGENT_WORK.ID.eq(w))
        .execute();
    heartbeat(k(parentNo)).andExpect(status().isNoContent());
    assertThat(beat(w)).isAfter(first.minusMinutes(2));
  }

  /** 행이 없거나 이슈가 없어도 204. */
  @Test
  void heartbeat_noRowOrNoIssue_returns204() throws Exception {
    heartbeat(k(parentNo)).andExpect(status().isNoContent());
    heartbeat(projectKey + "-999").andExpect(status().isNoContent());
    heartbeat("NOPE-1").andExpect(status().isNoContent());
  }

  /** 키 형식이 아니면 400. */
  @Test
  void heartbeat_badKey_returns400() throws Exception {
    heartbeat("not a key").andExpect(status().isBadRequest());
    heartbeat("").andExpect(status().isBadRequest());
  }

  /** 사람 키는 403 AGENT_ONLY. */
  @Test
  void heartbeat_fromHuman_returns403() throws Exception {
    TenantContext.set(1L);
    mvc.perform(
            put(URL)
                .contentType(MediaType.APPLICATION_JSON)
                .content("{\"issueKey\":\"" + k(parentNo) + "\"}")
                .with(authentication(WebSessionAuth.of(admin, List.of()))))
        .andExpect(status().isForbidden())
        .andExpect(jsonPath("$.errors.code").value("AGENT_ONLY"));
  }
}
