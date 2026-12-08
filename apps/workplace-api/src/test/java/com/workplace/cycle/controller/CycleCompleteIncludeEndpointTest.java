package com.workplace.cycle.controller;

import static com.workplace.jooq.Tables.ISSUE;
import static com.workplace.jooq.Tables.ISSUE_ASSIGNEE;
import static com.workplace.jooq.Tables.ISSUE_CYCLE;
import static com.workplace.jooq.Tables.ISSUE_HISTORY;
import static com.workplace.jooq.Tables.PROJECT;
import static com.workplace.jooq.Tables.PROJECT_ISSUE_SEQUENCE;
import static com.workplace.jooq.Tables.PROJECT_MEMBER;
import static com.workplace.jooq.Tables.USER;
import static com.workplace.jooq.Tables.USER_ROLE;
import static com.workplace.support.TestFixtures.uniqueProjectKey;
import static org.assertj.core.api.Assertions.assertThat;
import static org.hamcrest.Matchers.contains;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import com.workplace.cycle.dto.CreateCycleRequest;
import com.workplace.cycle.dto.CycleCompleteRequest;
import com.workplace.cycle.dto.CycleCompleteRequest.Destination;
import com.workplace.cycle.service.CycleService;
import com.workplace.global.realtime.ResourceChangedEvent;
import com.workplace.global.security.JwtTokenProvider;
import com.workplace.issue.dto.CycleProgress;
import com.workplace.issue.dto.IssueStatuses;
import com.workplace.issue.outbound.IssueChangeNotifier;
import com.workplace.issue.repository.IssueRepository;
import com.workplace.issue.service.IssueCycleService;
import com.workplace.issue.support.IssueSeeds;
import com.workplace.project.dto.CreateProjectRequest;
import com.workplace.project.dto.ProjectResponse;
import com.workplace.project.outbound.ProjectChangeNotifier;
import com.workplace.project.service.ProjectService;
import com.workplace.support.IntegrationTestBase;
import com.workplace.support.TestFixtures;
import java.time.Instant;
import java.time.LocalDate;
import java.time.OffsetDateTime;
import java.util.List;
import org.jooq.DSLContext;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.http.MediaType;
import org.springframework.test.context.event.ApplicationEvents;
import org.springframework.test.context.event.RecordApplicationEvents;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.ResultActions;
import org.springframework.transaction.annotation.Propagation;
import org.springframework.transaction.annotation.Transactional;
import tools.jackson.databind.ObjectMapper;

/**
 * POST /api/v1/projects/{key}/cycles/{cycleId}/complete 의 includeIssueNumbers 테스트(WP-2497).
 *
 * <p>완료 요청에 실린 「기간 안에 완료한 다른 이슈」 번호를 후보 조건으로 다시 걸러 사이클에 넣고(다른 진행 중·예정 사이클 연결은 뗀다), 넣은 수를 응답하는지 본다.
 * 사이클 기간은 2026-11-23 ~ 2026-12-07. 롤백 테스트만 실제 커밋 경로로 돌린다.
 */
@Transactional
@RecordApplicationEvents
class CycleCompleteIncludeEndpointTest extends IntegrationTestBase {

  @Autowired MockMvc mvc;
  @Autowired DSLContext dsl;
  @Autowired JwtTokenProvider jwtTokenProvider;
  @Autowired ProjectService projectService;
  @Autowired CycleService cycleService;
  @Autowired IssueCycleService issueCycleService;
  @Autowired IssueRepository issueRepository;
  @Autowired ObjectMapper objectMapper;
  @Autowired ApplicationEvents appEvents;

  private static final LocalDate START = LocalDate.of(2026, 11, 23);
  private static final LocalDate END = LocalDate.of(2026, 12, 7);
  private static final Instant IN_RANGE = Instant.parse("2026-12-01T03:00:00Z");

  /** 사이클 없음 A 와 예정 사이클에 붙은 B 를 함께 넣는다 — 둘 다 완료 사이클에 붙고 B 는 예정 사이클에서 빠진다. */
  @Test
  void include_attaches_and_moves_from_open_cycle() throws Exception {
    long owner = createUser();
    String key = uniqueProjectKey("CIA");
    ProjectResponse p = projectService.create(owner, new CreateProjectRequest(key, "P", "x"));
    long active = createCycle(owner, key, "S13", START, END, "ACTIVE");
    long planned = createCycle(owner, key, "S14", END.plusDays(1), END.plusDays(14), "PLANNED");
    long a = doneIssue(p.id(), owner, 1, IN_RANGE);
    long b = doneIssue(p.id(), owner, 2, IN_RANGE);
    attach(b, planned);
    int doneBefore = doneCount(owner, key, active);

    complete(owner, key, active, include(1, 2))
        .andExpect(status().isOk())
        .andExpect(jsonPath("$.completedCycle.status").value("COMPLETED"))
        .andExpect(jsonPath("$.includedCount").value(2));

    assertThat(cycleIdsOf(a)).containsExactly(active);
    assertThat(cycleIdsOf(b)).containsExactly(active);
    assertThat(doneCount(owner, key, active)).isEqualTo(doneBefore + 2);
  }

  /**
   * 넣을 이슈가 SCHEDULED 목적지로 고른 바로 그 예정 사이클에 붙어 있어도 — 완료 사이클에만 남고 예정 사이클 연결은 빠진다. 미완료 이슈는 그 예정 사이클로
   * 옮겨지며, 넣은 완료 이슈는 미완료가 아니라 다시 붙지 않는다.
   */
  @Test
  void include_issue_in_scheduled_destination_ends_in_completed_cycle_only() throws Exception {
    long owner = createUser();
    String key = uniqueProjectKey("CIB");
    ProjectResponse p = projectService.create(owner, new CreateProjectRequest(key, "P", "x"));
    long active = createCycle(owner, key, "S13", START, END, "ACTIVE");
    long planned = createCycle(owner, key, "S14", END.plusDays(1), END.plusDays(14), "PLANNED");
    long b = doneIssue(p.id(), owner, 1, IN_RANGE);
    attach(b, planned);
    var open = IssueSeeds.insert(issueRepository, dsl, p.id(), 2, "미완료", null, "MID", null, owner);
    attach(open.id(), active);

    CycleCompleteRequest req =
        new CycleCompleteRequest(
            Destination.SCHEDULED, planned, false, null, null, null, List.of(1));
    complete(owner, key, active, req)
        .andExpect(status().isOk())
        .andExpect(jsonPath("$.includedCount").value(1));

    assertThat(cycleIdsOf(b)).containsExactly(active);
    assertThat(cycleIdsOf(open.id())).containsExactlyInAnyOrder(active, planned);
  }

  /** 되돌려 후보가 아니게 된 이슈·없는 번호·다른 프로젝트 번호는 건너뛴다 — 넣은 수 0, 사이클은 그대로 완료. */
  @Test
  void include_skips_reopened_and_unknown() throws Exception {
    long owner = createUser();
    String key = uniqueProjectKey("CIB");
    ProjectResponse p = projectService.create(owner, new CreateProjectRequest(key, "P", "x"));
    long active = createCycle(owner, key, "S13", START, END, "ACTIVE");
    long c = doneIssue(p.id(), owner, 1, IN_RANGE);
    // 후보였던 이슈를 다시 TODO 로
    IssueSeeds.updateAll(
        issueRepository, dsl, c, "이슈 1", null, IssueStatuses.TODO, "MID", null, null, null, null);
    // 다른 프로젝트의 DONE 이슈 — 번호 5
    String otherKey = uniqueProjectKey("CIC");
    ProjectResponse other =
        projectService.create(owner, new CreateProjectRequest(otherKey, "P2", "x"));
    long foreign = doneIssue(other.id(), owner, 5, IN_RANGE);

    complete(owner, key, active, include(1, 999, 5))
        .andExpect(status().isOk())
        .andExpect(jsonPath("$.completedCycle.status").value("COMPLETED"))
        .andExpect(jsonPath("$.includedCount").value(0));

    assertThat(cycleIdsOf(c)).isEmpty();
    assertThat(cycleIdsOf(foreign)).isEmpty();
  }

  /** 같은 번호가 두 번 와도 한 번만 넣는다. */
  @Test
  void include_dedupes_numbers() throws Exception {
    long owner = createUser();
    String key = uniqueProjectKey("CID");
    ProjectResponse p = projectService.create(owner, new CreateProjectRequest(key, "P", "x"));
    long active = createCycle(owner, key, "S13", START, END, "ACTIVE");
    long a = doneIssue(p.id(), owner, 1, IN_RANGE);

    complete(owner, key, active, include(1, 1))
        .andExpect(status().isOk())
        .andExpect(jsonPath("$.includedCount").value(1));

    assertThat(cycleIdsOf(a)).containsExactly(active);
  }

  /** 넣은 이슈마다 이슈 UPDATED 알림을 내고, 수정 시각(updated_at)은 올리지 않는다. */
  @Test
  void include_publishes_issue_events() throws Exception {
    long owner = createUser();
    String key = uniqueProjectKey("CIE");
    ProjectResponse p = projectService.create(owner, new CreateProjectRequest(key, "P", "x"));
    long active = createCycle(owner, key, "S13", START, END, "ACTIVE");
    long a = doneIssue(p.id(), owner, 1, IN_RANGE);
    long b = doneIssue(p.id(), owner, 2, IN_RANGE);
    var updatedBefore = updatedAt(a);
    var updatedBeforeB = updatedAt(b);
    appEvents.clear();

    complete(owner, key, active, include(1, 2)).andExpect(status().isOk());

    List<ResourceChangedEvent> events =
        appEvents.stream(ResourceChangedEvent.class)
            .filter(ev -> IssueChangeNotifier.RESOURCE_ISSUE.equals(ev.resource()))
            .filter(ev -> ResourceChangedEvent.OP_UPDATED.equals(ev.op()))
            .toList();
    assertThat(events).hasSize(2);
    assertThat(events.stream().flatMap(ev -> ev.ids().stream()).toList())
        .containsExactlyInAnyOrder(a, b);
    assertThat(events)
        .allSatisfy(
            ev -> {
              assertThat(ev.scopeId()).isEqualTo(p.id());
              assertThat(ev.attrs()).containsEntry("projectKey", key);
              assertThat(ev.actorId()).isEqualTo(owner);
            });
    assertThat(updatedAt(a)).isEqualTo(updatedBefore);
    assertThat(updatedAt(b)).isEqualTo(updatedBeforeB);
  }

  /** 다른 진행 중·예정 사이클에서 이슈를 뗄 때, 연결이 끊긴 사이클마다 사이클 UPDATED 알림을 낸다(연결 없던 사이클은 내지 않는다). */
  @Test
  void include_publishes_cycle_updated_for_unlinked_cycle() throws Exception {
    long owner = createUser();
    String key = uniqueProjectKey("CIG");
    ProjectResponse p = projectService.create(owner, new CreateProjectRequest(key, "P", "x"));
    long active = createCycle(owner, key, "S13", START, END, "ACTIVE");
    long planned = createCycle(owner, key, "S14", END.plusDays(1), END.plusDays(14), "PLANNED");
    long untouched = createCycle(owner, key, "S15", END.plusDays(15), END.plusDays(28), "PLANNED");
    long a = doneIssue(p.id(), owner, 1, IN_RANGE);
    attach(a, planned);
    appEvents.clear();

    complete(owner, key, active, include(1)).andExpect(status().isOk());

    List<ResourceChangedEvent> cycleUpdated =
        appEvents.stream(ResourceChangedEvent.class)
            .filter(ev -> ProjectChangeNotifier.RESOURCE_CYCLE.equals(ev.resource()))
            .filter(ev -> ResourceChangedEvent.OP_UPDATED.equals(ev.op()))
            .toList();
    List<Long> ids = cycleUpdated.stream().flatMap(ev -> ev.ids().stream()).toList();
    // 완료한 사이클 자신(상태 변경)과 이슈가 빠진 예정 사이클은 알리고, 상관없는 사이클은 알리지 않는다
    assertThat(ids).contains(planned).doesNotContain(untouched);
    assertThat(cycleUpdated)
        .filteredOn(ev -> ev.ids().contains(planned))
        .allSatisfy(
            ev -> {
              assertThat(ev.scopeId()).isEqualTo(p.id());
              assertThat(ev.actorId()).isEqualTo(owner);
            });
  }

  /** 필드 없이 완료하면 넣은 수는 0 이다(기존 요청 호환). */
  @Test
  void without_include_response_count_zero() throws Exception {
    long owner = createUser();
    String key = uniqueProjectKey("CIF");
    ProjectResponse p = projectService.create(owner, new CreateProjectRequest(key, "P", "x"));
    long active = createCycle(owner, key, "S13", START, END, "ACTIVE");
    long a = doneIssue(p.id(), owner, 1, IN_RANGE);

    complete(
            owner,
            key,
            active,
            new CycleCompleteRequest(Destination.NONE, null, null, null, null, null))
        .andExpect(status().isOk())
        .andExpect(jsonPath("$.includedCount").value(0));

    assertThat(cycleIdsOf(a)).isEmpty();
  }

  /**
   * 새 사이클 이름이 겹쳐 409 면 넣기도 함께 롤백된다 — 이슈는 사이클에 붙지 않고 사이클은 진행 중 그대로.
   *
   * <p>테스트 트랜잭션 안에서는 롤백을 볼 수 없어 이 테스트만 트랜잭션 없이(실제 커밋) 돌리고 끝에 만든 행을 지운다.
   */
  @Test
  @Transactional(propagation = Propagation.NOT_SUPPORTED)
  void include_rolls_back_on_duplicate_name() throws Exception {
    String key = uniqueProjectKey("CIR");
    long[] seeded =
        callInTenant(
            1L,
            () -> {
              long u = createUser();
              ProjectResponse p = projectService.create(u, new CreateProjectRequest(key, "P", "x"));
              long active = createCycle(u, key, "GW-A", START, END, "ACTIVE");
              createCycle(u, key, "GW-B", END.plusDays(1), END.plusDays(14), "PLANNED");
              long issue = doneIssue(p.id(), u, 1, IN_RANGE);
              return new long[] {u, p.id(), active, issue};
            });
    long userId = seeded[0];
    long projectId = seeded[1];
    long activeId = seeded[2];
    long issueId = seeded[3];
    try {
      complete(
              userId,
              key,
              activeId,
              new CycleCompleteRequest(
                  Destination.NEW,
                  null,
                  null,
                  "GW-B",
                  END.plusDays(1),
                  END.plusDays(14),
                  List.of(1)))
          .andExpect(status().isConflict());

      mvc.perform(
              get("/api/v1/projects/" + key + "/cycles")
                  .header("Authorization", "Bearer " + tokenFor(userId)))
          .andExpect(jsonPath("$.length()").value(2))
          .andExpect(jsonPath("$[?(@.name == 'GW-A')].status", contains("ACTIVE")));
      List<Long> links =
          callInTenant(
              1L,
              () ->
                  dsl.select(ISSUE_CYCLE.CYCLE_ID)
                      .from(ISSUE_CYCLE)
                      .where(ISSUE_CYCLE.ISSUE_ID.eq(issueId))
                      .fetch(ISSUE_CYCLE.CYCLE_ID));
      assertThat(links).isEmpty();
    } finally {
      cleanupInTenant(
          1L,
          () -> {
            List<Long> issueIds =
                dsl.select(ISSUE.ID)
                    .from(ISSUE)
                    .where(ISSUE.PROJECT_ID.eq(projectId))
                    .fetch(ISSUE.ID);
            dsl.deleteFrom(ISSUE_CYCLE).where(ISSUE_CYCLE.ISSUE_ID.in(issueIds)).execute();
            dsl.deleteFrom(ISSUE_ASSIGNEE).where(ISSUE_ASSIGNEE.ISSUE_ID.in(issueIds)).execute();
            dsl.deleteFrom(ISSUE_HISTORY).where(ISSUE_HISTORY.ISSUE_ID.in(issueIds)).execute();
            dsl.deleteFrom(ISSUE).where(ISSUE.ID.in(issueIds)).execute();
            dsl.deleteFrom(PROJECT_ISSUE_SEQUENCE)
                .where(PROJECT_ISSUE_SEQUENCE.PROJECT_ID.eq(projectId))
                .execute();
            dsl.deleteFrom(PROJECT_MEMBER).where(PROJECT_MEMBER.PROJECT_ID.eq(projectId)).execute();
            dsl.deleteFrom(PROJECT).where(PROJECT.ID.eq(projectId)).execute();
            dsl.deleteFrom(USER_ROLE).where(USER_ROLE.USER_ID.eq(userId)).execute();
            dsl.deleteFrom(USER).where(USER.ID.eq(userId)).execute();
          });
      assertThat(callInTenant(1L, () -> dsl.fetchCount(USER, USER.ID.eq(userId)))).isZero();
    }
  }

  // ─── 헬퍼 ─────────────────────────────────────────────────────────────────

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

  private int doneCount(long userId, String key, long cycleId) {
    return issueCycleService.progress(userId, key).stream()
        .filter(pr -> pr.cycleId().equals(cycleId))
        .mapToInt(CycleProgress::done)
        .findFirst()
        .orElse(0);
  }

  private List<Long> cycleIdsOf(long issueId) {
    return dsl.select(ISSUE_CYCLE.CYCLE_ID)
        .from(ISSUE_CYCLE)
        .where(ISSUE_CYCLE.ISSUE_ID.eq(issueId))
        .fetch(ISSUE_CYCLE.CYCLE_ID);
  }

  private OffsetDateTime updatedAt(long issueId) {
    return dsl.select(ISSUE.UPDATED_AT)
        .from(ISSUE)
        .where(ISSUE.ID.eq(issueId))
        .fetchOne(ISSUE.UPDATED_AT);
  }

  private static CycleCompleteRequest include(Integer... numbers) {
    return new CycleCompleteRequest(
        Destination.NONE, null, null, null, null, null, List.of(numbers));
  }

  private ResultActions complete(long userId, String key, Long cycleId, CycleCompleteRequest req)
      throws Exception {
    return mvc.perform(
        post("/api/v1/projects/" + key + "/cycles/" + cycleId + "/complete")
            .header("Authorization", "Bearer " + tokenFor(userId))
            .contentType(MediaType.APPLICATION_JSON)
            .content(objectMapper.writeValueAsString(req)));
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
