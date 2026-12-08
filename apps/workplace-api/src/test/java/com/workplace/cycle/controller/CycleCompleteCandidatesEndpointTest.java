package com.workplace.cycle.controller;

import static com.workplace.jooq.Tables.ISSUE;
import static com.workplace.jooq.Tables.ISSUE_CYCLE;
import static com.workplace.support.TestFixtures.uniqueProjectKey;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import com.workplace.cycle.dto.CreateCycleRequest;
import com.workplace.cycle.service.CycleService;
import com.workplace.global.security.JwtTokenProvider;
import com.workplace.issue.dto.IssueStatuses;
import com.workplace.issue.repository.IssueRepository;
import com.workplace.issue.support.IssueSeeds;
import com.workplace.project.dto.CreateProjectRequest;
import com.workplace.project.dto.ProjectResponse;
import com.workplace.project.repository.ProjectMemberRepository;
import com.workplace.project.service.ProjectService;
import com.workplace.support.IntegrationTestBase;
import com.workplace.support.TestFixtures;
import java.time.Instant;
import java.time.LocalDate;
import java.time.OffsetDateTime;
import org.jooq.DSLContext;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.ResultActions;
import org.springframework.transaction.annotation.Transactional;

/**
 * GET /api/v1/projects/{key}/cycles/{cycleId}/complete-candidates 엔드포인트 테스트(WP-2497).
 *
 * <p>사이클 기간(서울 날짜) 안에 완료했지만 이 사이클에 없는 이슈 판정과 권한·상태 거절을 본다. 사이클 기간은 2026-11-23 ~ 2026-12-07.
 */
@Transactional
class CycleCompleteCandidatesEndpointTest extends IntegrationTestBase {

  @Autowired MockMvc mvc;
  @Autowired DSLContext dsl;
  @Autowired JwtTokenProvider jwtTokenProvider;
  @Autowired ProjectService projectService;
  @Autowired ProjectMemberRepository memberRepository;
  @Autowired CycleService cycleService;
  @Autowired IssueRepository issueRepository;

  private static final LocalDate START = LocalDate.of(2026, 11, 23);
  private static final LocalDate END = LocalDate.of(2026, 12, 7);

  @Test
  void lists_no_cycle_and_other_open_cycle_candidates() throws Exception {
    long owner = createUser();
    String key = uniqueProjectKey("CCA");
    ProjectResponse p = projectService.create(owner, new CreateProjectRequest(key, "P", "x"));
    long active = createCycle(owner, key, "S13", START, END, "ACTIVE");
    long planned = createCycle(owner, key, "S14", END.plusDays(1), END.plusDays(14), "PLANNED");
    doneIssue(p.id(), owner, 1, Instant.parse("2026-12-05T03:00:00Z"));
    var inPlanned = doneIssue(p.id(), owner, 2, Instant.parse("2026-12-06T03:00:00Z"));
    attach(inPlanned, planned);

    candidates(owner, key, active)
        .andExpect(status().isOk())
        .andExpect(jsonPath("$.total").value(2))
        .andExpect(jsonPath("$.items.length()").value(2))
        .andExpect(jsonPath("$.items[0].number").value(2))
        .andExpect(jsonPath("$.items[0].otherCycles[0].name").value("S14"))
        .andExpect(jsonPath("$.items[0].otherCycles[0].id").value(planned))
        .andExpect(jsonPath("$.items[1].number").value(1))
        .andExpect(jsonPath("$.items[1].otherCycles.length()").value(0));
  }

  @Test
  void excludes_non_candidates() throws Exception {
    long owner = createUser();
    String key = uniqueProjectKey("CCB");
    ProjectResponse p = projectService.create(owner, new CreateProjectRequest(key, "P", "x"));
    long active = createCycle(owner, key, "S13", START, END, "ACTIVE");
    long completed =
        createCycle(owner, key, "S12", START.minusDays(14), START.minusDays(1), "COMPLETED");
    Instant inRange = Instant.parse("2026-12-01T03:00:00Z");

    // 취소
    var cIssue = IssueSeeds.insert(issueRepository, dsl, p.id(), 1, "취소", null, "MID", null, owner);
    IssueSeeds.updateAll(
        issueRepository,
        dsl,
        cIssue.id(),
        "취소",
        null,
        IssueStatuses.CANCELED,
        "MID",
        null,
        null,
        null,
        inRange);
    // 기간 밖
    doneIssue(p.id(), owner, 2, Instant.parse("2026-12-20T03:00:00Z"));
    // 이미 이 사이클
    attach(doneIssue(p.id(), owner, 3, inRange), active);
    // 완료된 사이클에 붙음
    attach(doneIssue(p.id(), owner, 4, inRange), completed);
    // 지운 이슈
    long deleted = doneIssue(p.id(), owner, 5, inRange);
    dsl.update(ISSUE)
        .set(ISSUE.DELETED_AT, OffsetDateTime.now())
        .where(ISSUE.ID.eq(deleted))
        .execute();
    // 다른 프로젝트
    String otherKey = uniqueProjectKey("CCC");
    ProjectResponse other =
        projectService.create(owner, new CreateProjectRequest(otherKey, "P2", "x"));
    doneIssue(other.id(), owner, 1, inRange);

    candidates(owner, key, active)
        .andExpect(status().isOk())
        .andExpect(jsonPath("$.total").value(0))
        .andExpect(jsonPath("$.items.length()").value(0));
  }

  @Test
  void boundary_uses_seoul_date() throws Exception {
    long owner = createUser();
    String key = uniqueProjectKey("CCD");
    ProjectResponse p = projectService.create(owner, new CreateProjectRequest(key, "P", "x"));
    long active = createCycle(owner, key, "S13", START, END, "ACTIVE");
    doneIssue(p.id(), owner, 1, Instant.parse("2026-11-22T14:59:59Z"));
    doneIssue(p.id(), owner, 2, Instant.parse("2026-11-22T15:00:00Z"));
    doneIssue(p.id(), owner, 3, Instant.parse("2026-12-07T14:59:59Z"));
    doneIssue(p.id(), owner, 4, Instant.parse("2026-12-07T15:00:00Z"));

    // 완료 시각 최신순: 번호 3(12-07 KST 끝) → 번호 2(11-23 KST 시작)
    candidates(owner, key, active)
        .andExpect(jsonPath("$.total").value(2))
        .andExpect(jsonPath("$.items[0].number").value(3))
        .andExpect(jsonPath("$.items[1].number").value(2));
  }

  @Test
  void undated_cycle_has_no_candidates() throws Exception {
    long owner = createUser();
    String key = uniqueProjectKey("CCE");
    ProjectResponse p = projectService.create(owner, new CreateProjectRequest(key, "P", "x"));
    long active = createCycle(owner, key, "S13", null, null, "ACTIVE");
    doneIssue(p.id(), owner, 1, Instant.parse("2026-12-01T03:00:00Z"));

    candidates(owner, key, active)
        .andExpect(status().isOk())
        .andExpect(jsonPath("$.total").value(0))
        .andExpect(jsonPath("$.items.length()").value(0));
  }

  @Test
  void member_gets_403() throws Exception {
    long owner = createUser();
    long member = createUser();
    String key = uniqueProjectKey("CCF");
    ProjectResponse p = projectService.create(owner, new CreateProjectRequest(key, "P", "x"));
    memberRepository.insert(p.id(), member, "MEMBER");
    long active = createCycle(owner, key, "S13", START, END, "ACTIVE");

    candidates(member, key, active).andExpect(status().isForbidden());
  }

  @Test
  void not_active_cycle_is_rejected() throws Exception {
    long owner = createUser();
    String key = uniqueProjectKey("CCG");
    projectService.create(owner, new CreateProjectRequest(key, "P", "x"));
    long planned = createCycle(owner, key, "S13", START, END, "PLANNED");

    candidates(owner, key, planned).andExpect(status().isBadRequest());
  }

  @Test
  void caps_items_at_200() throws Exception {
    long owner = createUser();
    String key = uniqueProjectKey("CCH");
    ProjectResponse p = projectService.create(owner, new CreateProjectRequest(key, "P", "x"));
    long active = createCycle(owner, key, "S13", START, END, "ACTIVE");
    Instant at = Instant.parse("2026-12-01T03:00:00Z");
    for (int i = 1; i <= 201; i++) {
      doneIssue(p.id(), owner, i, at);
    }

    candidates(owner, key, active)
        .andExpect(jsonPath("$.total").value(201))
        .andExpect(jsonPath("$.items.length()").value(200))
        // 완료 시각이 모두 같으면 번호 큰 순 - 맨 앞이 가장 큰 번호
        .andExpect(jsonPath("$.items[0].number").value(201));
  }

  /** DONE 이슈를 만들고 closed_at 을 지정한다. 이슈 id 를 돌려준다. */
  private long doneIssue(long projectId, long userId, int number, Instant closedAt) {
    var issue =
        IssueSeeds.insert(
            issueRepository, dsl, projectId, number, "이슈 " + number, null, "MID", null, userId);
    IssueSeeds.updateAll(
        issueRepository,
        dsl,
        issue.id(),
        "이슈 " + number,
        null,
        IssueStatuses.DONE,
        "MID",
        null,
        null,
        null,
        closedAt);
    return issue.id();
  }

  private ResultActions candidates(long userId, String key, long cycleId) throws Exception {
    return mvc.perform(
        get("/api/v1/projects/" + key + "/cycles/" + cycleId + "/complete-candidates")
            .header("Authorization", "Bearer " + tokenFor(userId)));
  }

  private long createUser() {
    long id = TestFixtures.createHuman(dsl);
    TestFixtures.grantRole(dsl, id, "USER");
    return TestFixtures.activeMemberOfCurrentTenant(dsl, id);
  }

  private long createCycle(
      long owner, String key, String name, LocalDate start, LocalDate end, String status) {
    return cycleService
        .create(owner, key, new CreateCycleRequest(name, null, start, end, status))
        .id();
  }

  private void attach(long issueId, long cycleId) {
    dsl.insertInto(ISSUE_CYCLE)
        .set(ISSUE_CYCLE.ISSUE_ID, issueId)
        .set(ISSUE_CYCLE.CYCLE_ID, cycleId)
        .execute();
  }

  private String tokenFor(long userId) {
    return jwtTokenProvider.generateAccessToken(userId, "user-" + userId);
  }
}
