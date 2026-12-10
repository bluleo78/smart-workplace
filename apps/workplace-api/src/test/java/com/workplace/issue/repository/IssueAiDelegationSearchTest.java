package com.workplace.issue.repository;

import static com.workplace.jooq.Tables.AGENT_WORK;
import static com.workplace.jooq.Tables.ISSUE_ASSIGNEE;
import static com.workplace.jooq.Tables.ROLE;
import static com.workplace.jooq.Tables.USER;
import static com.workplace.jooq.Tables.USER_ROLE;
import static com.workplace.support.TestFixtures.uniqueProjectKey;
import static org.assertj.core.api.Assertions.assertThat;

import com.workplace.issue.dto.ChecklistOrder;
import com.workplace.issue.dto.IssueSearchQuery;
import com.workplace.issue.service.IssueSearchService;
import com.workplace.issue.support.IssueSeeds;
import com.workplace.project.dto.CreateProjectRequest;
import com.workplace.project.service.ProjectService;
import com.workplace.support.IntegrationTestBase;
import com.workplace.user.dto.UserKind;
import java.time.OffsetDateTime;
import java.util.List;
import java.util.UUID;
import org.jooq.DSLContext;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.transaction.annotation.Transactional;

/** WP-2636 — 이슈 검색 aiDelegation(only|exclude) 필터: 열린 AI 담당·진행 중 AI 작업 판정과 파라미터 정규화. */
@Transactional
class IssueAiDelegationSearchTest extends IntegrationTestBase {

  @Autowired DSLContext dsl;
  @Autowired IssueRepository issueRepository;
  @Autowired ProjectService projectService;

  private Long human;
  private Long agent;
  private Long projectId;

  /** 사용자(사람) 1명 + AI 1명 + 프로젝트 1개, 이슈 6건(아래 케이스)을 시드한다. */
  private void seed() {
    human = createUser("h", UserKind.HUMAN);
    agent = createUser("a", UserKind.AGENT);
    projectId =
        projectService
            .create(human, new CreateProjectRequest(uniqueProjectKey("AID"), "P-ai", "x"))
            .id();
    // 1 열린 AI 담당, 2 열린 agentWork 만, 3 사람만 담당, 4 DONE AI 담당, 5 끝난 agentWork 만, 6 담당 없음
    var i1 = issue(1);
    assign(i1, agent);
    var i2 = issue(2);
    work(i2, "WORKING", null);
    var i3 = issue(3);
    assign(i3, human);
    var i4 = issue(4);
    assign(i4, agent);
    IssueSeeds.updateAll(
        issueRepository, baseDsl, i4, "t4", null, "DONE", "MID", null, null, null, null);
    var i5 = issue(5);
    work(i5, "COMPLETED", OffsetDateTime.now());
    issue(6);
  }

  private Long issue(int n) {
    return IssueSeeds.insert(
            issueRepository, baseDsl, projectId, n, "t" + n, null, "MID", null, human)
        .id();
  }

  private void assign(Long issueId, Long userId) {
    dsl.insertInto(ISSUE_ASSIGNEE)
        .set(ISSUE_ASSIGNEE.ISSUE_ID, issueId)
        .set(ISSUE_ASSIGNEE.USER_ID, userId)
        .execute();
  }

  private void work(Long issueId, String state, OffsetDateTime endedAt) {
    dsl.insertInto(AGENT_WORK)
        .set(AGENT_WORK.ISSUE_ID, issueId)
        .set(AGENT_WORK.WORKER_ID, agent)
        .set(AGENT_WORK.STATE, state)
        .set(AGENT_WORK.ENDED_AT, endedAt)
        .execute();
  }

  private Long createUser(String prefix, String kind) {
    String suffix = UUID.randomUUID().toString().substring(0, 8);
    Long id =
        dsl.insertInto(USER)
            .set(USER.USERNAME, prefix + "-" + suffix)
            .set(USER.PASSWORD, "pw")
            .set(USER.NAME, prefix)
            .set(USER.EMAIL, prefix + "-" + suffix + "@example.com")
            .set(USER.KIND, kind)
            .returning(USER.ID)
            .fetchOne()
            .getId();
    Long roleId = dsl.select(ROLE.ID).from(ROLE).where(ROLE.NAME.eq("USER")).fetchOne(ROLE.ID);
    dsl.insertInto(USER_ROLE).set(USER_ROLE.USER_ID, id).set(USER_ROLE.ROLE_ID, roleId).execute();
    return id;
  }

  private IssueSearchQuery query(String aiDelegation) {
    return new IssueSearchQuery(
            null, List.of(), List.of(), false, List.of(), null, null, null, 30, List.of(),
            List.of(), null, null, null, null, null, null, List.of(), false, List.of(), null, null,
            null, false, null, null, null, null)
        .withAiDelegation(aiDelegation);
  }

  private List<String> titles(String aiDelegation) {
    return issueRepository.search(projectId, query(aiDelegation)).stream()
        .map(r -> r.title())
        .sorted()
        .toList();
  }

  @Test
  void only_returns_open_ai_assigned_or_working() {
    seed();
    assertThat(titles("only")).containsExactly("t1", "t2");
  }

  @Test
  void exclude_returns_the_rest() {
    seed();
    assertThat(titles("exclude")).containsExactly("t3", "t4", "t5", "t6");
  }

  @Test
  void null_applies_no_filter() {
    seed();
    assertThat(titles(null)).containsExactly("t1", "t2", "t3", "t4", "t5", "t6");
  }

  @Test
  void checklist_order_honors_exclude() {
    seed();
    var rows =
        issueRepository.searchChecklist(
            projectId,
            query("exclude"),
            ChecklistOrder.parse("checklist", "STATUS", null, null),
            null);
    assertThat(rows.stream().map(r -> r.row().title()).sorted().toList())
        .containsExactly("t3", "t4", "t5", "t6");
  }

  @Test
  void service_parses_only_exclude_and_ignores_other_values() {
    assertThat(IssueSearchService.aiDelegation("only")).isEqualTo("only");
    assertThat(IssueSearchService.aiDelegation(" EXCLUDE ")).isEqualTo("exclude");
    assertThat(IssueSearchService.aiDelegation("foo")).isNull();
    assertThat(IssueSearchService.aiDelegation("")).isNull();
    assertThat(IssueSearchService.aiDelegation(null)).isNull();
  }
}
