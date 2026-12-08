package com.workplace.issue.controller;

import static com.workplace.jooq.Tables.CYCLE;
import static com.workplace.jooq.Tables.ISSUE;
import static com.workplace.jooq.Tables.ISSUE_ASSIGNEE;
import static com.workplace.jooq.Tables.ISSUE_CYCLE;
import static com.workplace.jooq.Tables.PROJECT_STATUS;
import static com.workplace.support.TestFixtures.uniqueProjectKey;
import static org.assertj.core.api.Assertions.assertThat;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import com.workplace.cycle.dto.CreateCycleRequest;
import com.workplace.cycle.service.CycleService;
import com.workplace.global.security.JwtTokenProvider;
import com.workplace.issue.repository.IssueCycleRepository;
import com.workplace.issue.repository.IssueRepository;
import com.workplace.issue.support.IssueSeeds;
import com.workplace.project.dto.CreateProjectRequest;
import com.workplace.project.dto.ProjectResponse;
import com.workplace.project.service.ProjectService;
import com.workplace.support.IntegrationTestBase;
import com.workplace.support.TestFixtures;
import java.time.Instant;
import java.time.LocalDate;
import java.time.OffsetDateTime;
import java.time.ZoneOffset;
import org.jooq.DSLContext;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.ResultActions;
import org.springframework.transaction.annotation.Transactional;

/**
 * GET /api/v1/projects/{key}/cycles/{cycleId}/review 테스트(WP-2503) — 기준 시각으로 완료·이월 가르기, 이월
 * 결과(CARRIED·DONE_LATER·NOT_CARRIED), 진행 중 사이클의 카드 집계 일치, 부모 가림, 다른 프로젝트 사이클 404.
 */
@Transactional
class CycleReviewEndpointTest extends IntegrationTestBase {

  @Autowired MockMvc mvc;
  @Autowired DSLContext dsl;
  @Autowired JwtTokenProvider jwtTokenProvider;
  @Autowired ProjectService projectService;
  @Autowired CycleService cycleService;
  @Autowired IssueRepository issueRepository;
  @Autowired IssueCycleRepository issueCycleRepository;

  private static final LocalDate S1_START = LocalDate.of(2026, 11, 17);
  private static final LocalDate S1_END = LocalDate.of(2026, 11, 30);

  @Test
  void completed_cycle_splits_by_cutoff() throws Exception {
    long uid = createUser();
    ProjectResponse p = newProject(uid, "CRA");
    long c = cycle(uid, p, "S1", S1_START, S1_END, "COMPLETED", "2026-12-02T03:00:00Z");
    issue(p, 1, uid, "DONE", "2026-11-29T01:00:00Z", c);
    issue(p, 2, uid, "DONE", "2026-12-01T10:00:00Z", c);
    issue(p, 3, uid, "DONE", "2026-12-03T01:00:00Z", c);
    issue(p, 4, uid, "CANCELED", "2026-11-28T01:00:00Z", c);
    issue(p, 5, uid, "TODO", null, c);

    review(uid, p.key(), c)
        .andExpect(status().isOk())
        .andExpect(jsonPath("$.ended").value(true))
        .andExpect(jsonPath("$.cutoff").value("2026-12-02T03:00:00Z"))
        .andExpect(jsonPath("$.summary.total").value(5))
        .andExpect(jsonPath("$.summary.completed").value(3))
        .andExpect(jsonPath("$.summary.rest").value(2))
        .andExpect(jsonPath("$.completed[0].number").value(1))
        .andExpect(jsonPath("$.completed[1].number").value(2))
        .andExpect(jsonPath("$.completed[2].number").value(4))
        .andExpect(jsonPath("$.completed[2].status").value("CANCELED"))
        .andExpect(jsonPath("$.rest[0].number").value(3))
        .andExpect(jsonPath("$.rest[1].number").value(5));
  }

  @Test
  void null_completed_at_uses_end_of_day_seoul() throws Exception {
    long uid = createUser();
    ProjectResponse p = newProject(uid, "CRB");
    long c = cycle(uid, p, "S1", S1_START, S1_END, "COMPLETED", null);
    issue(p, 1, uid, "DONE", "2026-11-30T14:59:59Z", c);
    issue(p, 2, uid, "DONE", "2026-11-30T15:00:01Z", c);

    review(uid, p.key(), c)
        .andExpect(status().isOk())
        .andExpect(jsonPath("$.cutoff").value("2026-11-30T14:59:59.999999Z"))
        .andExpect(jsonPath("$.completed.length()").value(1))
        .andExpect(jsonPath("$.completed[0].number").value(1))
        .andExpect(jsonPath("$.rest[0].number").value(2));
  }

  @Test
  void carried_outcomes() throws Exception {
    long uid = createUser();
    ProjectResponse p = newProject(uid, "CRC");
    long s1 = cycle(uid, p, "S1", S1_START, S1_END, "COMPLETED", "2026-12-01T00:00:00Z");
    long s2 =
        cycle(
            uid,
            p,
            "S2",
            LocalDate.of(2026, 12, 1),
            LocalDate.of(2026, 12, 14),
            "COMPLETED",
            "2026-12-15T00:00:00Z");
    long s3 =
        cycle(uid, p, "S3", LocalDate.of(2026, 12, 15), LocalDate.of(2026, 12, 28), "ACTIVE", null);
    issue(p, 1, uid, "TODO", null, s1, s2); // X
    issue(p, 2, uid, "DONE", "2026-12-20T00:00:00Z", s1, s2, s3); // Y — S2 완료 처리 뒤, 진행 중인 S3 에서 끝냄
    issue(p, 3, uid, "TODO", null, s1); // Z

    review(uid, p.key(), s1)
        .andExpect(status().isOk())
        .andExpect(jsonPath("$.rest.length()").value(3))
        .andExpect(jsonPath("$.rest[0].outcome").value("CARRIED"))
        .andExpect(jsonPath("$.rest[0].targetCycle.name").value("S2"))
        .andExpect(jsonPath("$.rest[1].outcome").value("DONE_LATER"))
        .andExpect(jsonPath("$.rest[1].targetCycle.name").value("S3"))
        .andExpect(jsonPath("$.rest[2].outcome").value("NOT_CARRIED"))
        .andExpect(jsonPath("$.rest[2].targetCycle").doesNotExist())
        .andExpect(jsonPath("$.summary.notCarried").value(1))
        .andExpect(jsonPath("$.summary.carriedTo.length()").value(2))
        .andExpect(jsonPath("$.summary.carriedTo[0].cycle.name").value("S2"))
        .andExpect(jsonPath("$.summary.carriedTo[0].count").value(1))
        .andExpect(jsonPath("$.summary.carriedTo[1].cycle.name").value("S3"));
  }

  @Test
  void carried_target_uses_start_then_id() throws Exception {
    long uid = createUser();
    ProjectResponse p = newProject(uid, "CRD");
    long s0 = cycle(uid, p, "S0", S1_START.minusDays(14), S1_START.minusDays(1), "COMPLETED", null);
    long s1 = cycle(uid, p, "S1", S1_START, S1_END, "COMPLETED", "2026-12-01T00:00:00Z");
    long s2 = cycle(uid, p, "S2", S1_START, S1_END, "ACTIVE", null);
    issue(p, 1, uid, "TODO", null, s1, s2);
    issue(p, 2, uid, "TODO", null, s1, s0);

    review(uid, p.key(), s1)
        .andExpect(jsonPath("$.rest[0].outcome").value("CARRIED"))
        .andExpect(jsonPath("$.rest[0].targetCycle.name").value("S2"))
        .andExpect(jsonPath("$.rest[1].outcome").value("NOT_CARRIED"));
  }

  @Test
  void active_cycle_counts_match_progress() throws Exception {
    long uid = createUser();
    ProjectResponse p = newProject(uid, "CRE");
    long c = cycle(uid, p, "S1", S1_START, S1_END, "ACTIVE", null);
    issue(p, 1, uid, "DONE", "2026-11-20T00:00:00Z", c);
    issue(p, 2, uid, "CANCELED", "2026-11-21T00:00:00Z", c);
    issue(p, 3, uid, "TODO", null, c);
    issue(p, 4, uid, "TODO", null, c);

    review(uid, p.key(), c)
        .andExpect(jsonPath("$.ended").value(false))
        .andExpect(jsonPath("$.cutoff").doesNotExist())
        .andExpect(jsonPath("$.summary.completed").value(2))
        .andExpect(jsonPath("$.summary.rest").value(2))
        .andExpect(jsonPath("$.rest[0].outcome").doesNotExist());
    var prog =
        issueCycleRepository.progressByProject(p.id()).stream()
            .filter(x -> x.cycleId() == c)
            .findFirst()
            .orElseThrow();
    assertThat(prog.done()).isEqualTo(2);
    assertThat(prog.total() - prog.done()).isEqualTo(2);
  }

  @Test
  void completed_cycle_split_sums_to_card_total() throws Exception {
    long uid = createUser();
    ProjectResponse p = newProject(uid, "CRF");
    long c = cycle(uid, p, "S1", S1_START, S1_END, "COMPLETED", "2026-12-02T03:00:00Z");
    issue(p, 1, uid, "DONE", "2026-11-29T01:00:00Z", c);
    issue(p, 2, uid, "DONE", "2026-12-03T01:00:00Z", c);
    issue(p, 3, uid, "TODO", null, c);
    // 삭제된 이슈는 카드 집계처럼 빠진다
    long gone = issue(p, 4, uid, "TODO", null, c);
    dsl.update(ISSUE)
        .set(ISSUE.DELETED_AT, OffsetDateTime.now())
        .where(ISSUE.ID.eq(gone))
        .execute();

    var prog =
        issueCycleRepository.progressByProject(p.id()).stream()
            .filter(x -> x.cycleId() == c)
            .findFirst()
            .orElseThrow();
    review(uid, p.key(), c)
        .andExpect(jsonPath("$.summary.total").value(prog.total()))
        .andExpect(jsonPath("$.summary.completed").value(1))
        .andExpect(jsonPath("$.summary.rest").value(2));
  }

  @Test
  void hidden_epic_parent() throws Exception {
    long uid = createUser();
    long other = createUser();
    ProjectResponse p = newProject(uid, "CRG");
    ProjectResponse secret = newProject(other, "CRH");
    long c = cycle(uid, p, "S1", S1_START, S1_END, "ACTIVE", null);
    long hiddenParent = issue(secret, 1, other, "TODO", null);
    long localParent = issue(p, 1, uid, "TODO", null);
    long child1 = issue(p, 2, uid, "TODO", null, c);
    long child2 = issue(p, 3, uid, "TODO", null, c);
    dsl.update(ISSUE).set(ISSUE.PARENT_ISSUE_ID, hiddenParent).where(ISSUE.ID.eq(child1)).execute();
    dsl.update(ISSUE).set(ISSUE.PARENT_ISSUE_ID, localParent).where(ISSUE.ID.eq(child2)).execute();

    review(uid, p.key(), c)
        .andExpect(status().isOk())
        .andExpect(jsonPath("$.rest[0].parent.hidden").value(true))
        .andExpect(jsonPath("$.rest[0].parent.title").doesNotExist())
        .andExpect(jsonPath("$.rest[1].parent.hidden").value(false))
        .andExpect(jsonPath("$.rest[1].parent.title").value("t1"));
  }

  @Test
  void cycle_of_other_project_is_404() throws Exception {
    long uid = createUser();
    ProjectResponse p1 = newProject(uid, "CRI");
    ProjectResponse p2 = newProject(uid, "CRJ");
    long c2 = cycle(uid, p2, "S1", S1_START, S1_END, "ACTIVE", null);

    review(uid, p1.key(), c2).andExpect(status().isNotFound());
    review(uid, p1.key(), 999999L).andExpect(status().isNotFound());
  }

  @Test
  void assignees_and_key() throws Exception {
    long uid = createUser();
    ProjectResponse p = newProject(uid, "CRK");
    long c = cycle(uid, p, "S1", S1_START, S1_END, "ACTIVE", null);
    long i = issue(p, 7, uid, "TODO", null, c);
    dsl.insertInto(ISSUE_ASSIGNEE)
        .set(ISSUE_ASSIGNEE.ISSUE_ID, i)
        .set(ISSUE_ASSIGNEE.USER_ID, uid)
        .execute();

    review(uid, p.key(), c)
        .andExpect(jsonPath("$.rest[0].key").value(p.key() + "-7"))
        .andExpect(jsonPath("$.rest[0].assignees.length()").value(1))
        .andExpect(jsonPath("$.rest[0].assignees[0].name").isNotEmpty());
  }

  /** 다른 프로젝트 이슈가 같은 사이클에 붙어 있어도 결과·카드 집계 모두 이 프로젝트 이슈만 센다(진행 중 사이클). */
  @Test
  void foreign_project_issue_is_excluded_active() throws Exception {
    long uid = createUser();
    ProjectResponse p = newProject(uid, "CRL");
    ProjectResponse other = newProject(uid, "CRM");
    long c = cycle(uid, p, "S1", S1_START, S1_END, "ACTIVE", null);
    issue(p, 1, uid, "DONE", "2026-11-20T00:00:00Z", c);
    issue(p, 2, uid, "TODO", null, c);
    issue(other, 1, uid, "DONE", "2026-11-20T00:00:00Z", c);
    issue(other, 2, uid, "TODO", null, c);

    var prog = progressOf(p, c);
    review(uid, p.key(), c)
        .andExpect(jsonPath("$.summary.total").value(2))
        .andExpect(jsonPath("$.summary.total").value(prog.total()))
        .andExpect(jsonPath("$.summary.completed").value(1))
        .andExpect(jsonPath("$.summary.completed").value(prog.done()));
  }

  /** 끝난 사이클에서도 다른 프로젝트 이슈는 완료·이월 어디에도 들지 않는다. */
  @Test
  void foreign_project_issue_is_excluded_completed() throws Exception {
    long uid = createUser();
    ProjectResponse p = newProject(uid, "CRN");
    ProjectResponse other = newProject(uid, "CRO");
    long c = cycle(uid, p, "S1", S1_START, S1_END, "COMPLETED", "2026-12-02T03:00:00Z");
    issue(p, 1, uid, "DONE", "2026-11-29T00:00:00Z", c);
    issue(p, 2, uid, "TODO", null, c);
    issue(other, 1, uid, "DONE", "2026-11-29T00:00:00Z", c);
    issue(other, 2, uid, "TODO", null, c);

    var prog = progressOf(p, c);
    review(uid, p.key(), c)
        .andExpect(jsonPath("$.summary.total").value(prog.total()))
        .andExpect(jsonPath("$.summary.total").value(2))
        .andExpect(jsonPath("$.summary.completed").value(1))
        .andExpect(jsonPath("$.summary.completed").value(prog.done()))
        .andExpect(jsonPath("$.summary.rest").value(1));
  }

  /** 완료 처리 시각이 종료일 끝보다 이르면 종료일 끝(서울)이 기준이다 — max 의 다른 쪽. */
  @Test
  void end_of_day_wins_when_completed_at_is_earlier() throws Exception {
    long uid = createUser();
    ProjectResponse p = newProject(uid, "CRP");
    long c = cycle(uid, p, "S1", S1_START, S1_END, "COMPLETED", "2026-11-25T00:00:00Z");
    issue(p, 1, uid, "DONE", "2026-11-30T10:00:00Z", c);
    issue(p, 2, uid, "DONE", "2026-11-30T15:00:01Z", c);

    review(uid, p.key(), c)
        .andExpect(jsonPath("$.cutoff").value("2026-11-30T14:59:59.999999Z"))
        .andExpect(jsonPath("$.completed.length()").value(1))
        .andExpect(jsonPath("$.completed[0].number").value(1))
        .andExpect(jsonPath("$.rest[0].number").value(2));
  }

  /** 종료일이 없는 옛 사이클은 완료 처리 시각이 기준이다. */
  @Test
  void null_end_date_uses_completed_at() throws Exception {
    long uid = createUser();
    ProjectResponse p = newProject(uid, "CRQ");
    long c = cycle(uid, p, "S1", S1_START, null, "COMPLETED", "2026-12-02T03:00:00Z");
    issue(p, 1, uid, "DONE", "2026-12-02T02:00:00Z", c);
    issue(p, 2, uid, "DONE", "2026-12-02T04:00:00Z", c);

    review(uid, p.key(), c)
        .andExpect(jsonPath("$.cutoff").value("2026-12-02T03:00:00Z"))
        .andExpect(jsonPath("$.completed[0].number").value(1))
        .andExpect(jsonPath("$.rest[0].number").value(2));
  }

  /** 종료일도 완료 처리 시각도 없으면 기준이 없어 끝난 이슈는 모두 완료다. */
  @Test
  void no_cutoff_counts_all_closed_as_completed() throws Exception {
    long uid = createUser();
    ProjectResponse p = newProject(uid, "CRR");
    long c = cycle(uid, p, "S1", S1_START, null, "COMPLETED", null);
    issue(p, 1, uid, "DONE", "2026-12-30T00:00:00Z", c);
    issue(p, 2, uid, "CANCELED", "2027-01-30T00:00:00Z", c);
    issue(p, 3, uid, "TODO", null, c);

    review(uid, p.key(), c)
        .andExpect(jsonPath("$.ended").value(true))
        .andExpect(jsonPath("$.cutoff").doesNotExist())
        .andExpect(jsonPath("$.summary.completed").value(2))
        .andExpect(jsonPath("$.summary.rest").value(1));
  }

  /** 안 끝난 이슈가 늦은 사이클 둘에 붙으면 넘긴 곳은 가장 이른 쪽이다(붙인 순서와 무관). */
  @Test
  void carried_goes_to_earliest_later_cycle() throws Exception {
    long uid = createUser();
    ProjectResponse p = newProject(uid, "CRS");
    long s1 = cycle(uid, p, "S1", S1_START, S1_END, "COMPLETED", "2026-12-01T00:00:00Z");
    long s2 =
        cycle(uid, p, "S2", LocalDate.of(2026, 12, 1), LocalDate.of(2026, 12, 14), "ACTIVE", null);
    long s3 =
        cycle(
            uid, p, "S3", LocalDate.of(2026, 12, 15), LocalDate.of(2026, 12, 28), "PLANNED", null);
    issue(p, 1, uid, "TODO", null, s1, s3, s2); // 먼 쪽을 먼저 붙인다

    review(uid, p.key(), s1)
        .andExpect(jsonPath("$.rest[0].outcome").value("CARRIED"))
        .andExpect(jsonPath("$.rest[0].targetCycle.name").value("S2"));
  }

  /**
   * 시작일이 같은 늦은 사이클이 둘이면 id 로 순서를 정한다 — 넘긴 곳은 id 가 작은 쪽. 끝낸 곳은 끝낸 때 열려 있던 쪽이라, id 가 작은 쪽이 먼저 완료
   * 처리됐으면 id 가 큰 쪽이다.
   */
  @Test
  void equal_start_dates_break_ties_by_id() throws Exception {
    long uid = createUser();
    ProjectResponse p = newProject(uid, "CRT");
    long s1 = cycle(uid, p, "S1", S1_START, S1_END, "COMPLETED", "2026-12-01T00:00:00Z");
    LocalDate start = LocalDate.of(2026, 12, 1);
    LocalDate end = LocalDate.of(2026, 12, 14);
    long a =
        cycle(
            uid, p, "Zeta", start, LocalDate.of(2026, 12, 4), "COMPLETED", "2026-12-05T00:00:00Z");
    long b = cycle(uid, p, "Alpha", start, end, "ACTIVE", null);
    issue(p, 1, uid, "TODO", null, s1, b, a);
    issue(p, 2, uid, "DONE", "2026-12-10T00:00:00Z", s1, a, b);

    review(uid, p.key(), s1)
        .andExpect(jsonPath("$.rest[0].outcome").value("CARRIED"))
        .andExpect(jsonPath("$.rest[0].targetCycle.name").value("Zeta"))
        .andExpect(jsonPath("$.rest[1].outcome").value("DONE_LATER"))
        .andExpect(jsonPath("$.rest[1].targetCycle.name").value("Alpha"));
    assertThat(a).isLessThan(b);
  }

  /** 시작일 없는 예정 사이클은 가장 뒤로 본다 — 그리로 넘긴 이슈는 이월이고, 시작일 없는 사이클의 결과에서 시작일 있는 과거 사이클은 늦은 사이클이 아니다. */
  @Test
  void undated_cycle_orders_last() throws Exception {
    long uid = createUser();
    ProjectResponse p = newProject(uid, "CRU");
    long s1 = cycle(uid, p, "S1", S1_START, S1_END, "COMPLETED", "2026-12-01T00:00:00Z");
    long undated = cycle(uid, p, "Later", null, null, "COMPLETED", "2026-12-20T00:00:00Z");
    issue(p, 1, uid, "TODO", null, s1, undated);

    review(uid, p.key(), s1)
        .andExpect(jsonPath("$.rest[0].outcome").value("CARRIED"))
        .andExpect(jsonPath("$.rest[0].targetCycle.name").value("Later"));
    review(uid, p.key(), undated)
        .andExpect(jsonPath("$.rest[0].outcome").value("NOT_CARRIED"))
        .andExpect(jsonPath("$.summary.notCarried").value(1));
  }

  /** 종료일 전에 일찍 완료 처리하고 넘긴 이슈를 넘긴 사이클에서 종료일 전에 끝내면 이 사이클의 완료가 아니라 이월 뒤 완료다. */
  @Test
  void early_completion_carried_then_closed_is_done_later() throws Exception {
    long uid = createUser();
    ProjectResponse p = newProject(uid, "CRV");
    long s1 = cycle(uid, p, "S1", S1_START, S1_END, "COMPLETED", "2026-11-20T00:00:00Z");
    long s2 =
        cycle(uid, p, "S2", LocalDate.of(2026, 11, 21), LocalDate.of(2026, 12, 4), "ACTIVE", null);
    issue(p, 1, uid, "DONE", "2026-11-19T00:00:00Z", s1); // 완료 처리 전 — 완료
    issue(p, 2, uid, "DONE", "2026-11-25T00:00:00Z", s1, s2); // 넘긴 뒤 끝냄 — 이월 뒤 완료
    issue(p, 3, uid, "DONE", "2026-11-25T00:00:00Z", s1); // 넘기지 않고 끝냄 — 기준 시각 안이라 완료

    review(uid, p.key(), s1)
        .andExpect(jsonPath("$.completed.length()").value(2))
        .andExpect(jsonPath("$.completed[0].number").value(1))
        .andExpect(jsonPath("$.completed[1].number").value(3))
        .andExpect(jsonPath("$.rest[0].number").value(2))
        .andExpect(jsonPath("$.rest[0].outcome").value("DONE_LATER"))
        .andExpect(jsonPath("$.rest[0].targetCycle.name").value("S2"));
  }

  /**
   * 이월 뒤 끝낸 이슈가 아직 시작하지 않은 미래 사이클(시작일 없는 예정 포함)에도 붙어 있으면, 끝낸 곳은 끝낸 날 이미 시작한 사이클이다 — carriedTo 도 같은
   * 곳으로 센다.
   */
  @Test
  void done_later_ignores_future_cycles_not_started_at_close() throws Exception {
    long uid = createUser();
    ProjectResponse p = newProject(uid, "CRW");
    long s1 = cycle(uid, p, "S1", S1_START, S1_END, "COMPLETED", "2026-12-01T00:00:00Z");
    long s2 =
        cycle(uid, p, "S2", LocalDate.of(2026, 12, 1), LocalDate.of(2026, 12, 14), "ACTIVE", null);
    long s3 =
        cycle(
            uid, p, "S3", LocalDate.of(2026, 12, 15), LocalDate.of(2026, 12, 28), "PLANNED", null);
    long undated = cycle(uid, p, "Someday", null, null, "PLANNED", null);
    issue(p, 1, uid, "DONE", "2026-12-10T00:00:00Z", s1, s2, s3, undated);

    review(uid, p.key(), s1)
        .andExpect(jsonPath("$.rest[0].outcome").value("DONE_LATER"))
        .andExpect(jsonPath("$.rest[0].targetCycle.name").value("S2"))
        .andExpect(jsonPath("$.summary.carriedTo.length()").value(1))
        .andExpect(jsonPath("$.summary.carriedTo[0].cycle.name").value("S2"));
  }

  /** 늦은 사이클이 모두 끝낸 날보다 늦게 시작하면 끝낸 곳은 넘긴 곳(가장 이른 늦은 사이클)이다. */
  @Test
  void done_later_falls_back_to_earliest_when_none_started() throws Exception {
    long uid = createUser();
    ProjectResponse p = newProject(uid, "CRX");
    long s1 = cycle(uid, p, "S1", S1_START, S1_END, "COMPLETED", "2026-11-20T00:00:00Z");
    long s2 =
        cycle(uid, p, "S2", LocalDate.of(2026, 12, 1), LocalDate.of(2026, 12, 14), "PLANNED", null);
    long s3 =
        cycle(
            uid, p, "S3", LocalDate.of(2026, 12, 15), LocalDate.of(2026, 12, 28), "PLANNED", null);
    issue(p, 1, uid, "DONE", "2026-11-25T00:00:00Z", s1, s3, s2);

    review(uid, p.key(), s1)
        .andExpect(jsonPath("$.rest[0].outcome").value("DONE_LATER"))
        .andExpect(jsonPath("$.rest[0].targetCycle.name").value("S2"));
  }

  /** 사이클이 겹치거나 늦게 완료 처리됐으면 끝낸 곳은 끝낸 때 아직 열려 있던(기준 시각 안) 가장 이른 사이클이다 — 그 사이클 자신의 결과와 맞는다. */
  @Test
  void done_later_prefers_cycle_still_open_at_close() throws Exception {
    long uid = createUser();
    ProjectResponse p = newProject(uid, "CRY");
    long s1 = cycle(uid, p, "S1", S1_START, S1_END, "COMPLETED", "2026-12-01T00:00:00Z");
    long s2 =
        cycle(
            uid,
            p,
            "S2",
            LocalDate.of(2026, 12, 1),
            LocalDate.of(2026, 12, 14),
            "COMPLETED",
            "2026-12-16T00:00:00Z");
    long s3 =
        cycle(uid, p, "S3", LocalDate.of(2026, 12, 15), LocalDate.of(2026, 12, 28), "ACTIVE", null);
    issue(p, 1, uid, "DONE", "2026-12-15T03:00:00Z", s1, s2, s3); // S2 완료 처리 전에 끝냄
    issue(p, 2, uid, "DONE", "2026-12-14T00:00:00Z", s1, s2, s3); // S2 마지막 날(서울 09:00)

    review(uid, p.key(), s1)
        .andExpect(jsonPath("$.rest[0].targetCycle.name").value("S2"))
        .andExpect(jsonPath("$.rest[1].targetCycle.name").value("S2"));
    review(uid, p.key(), s2).andExpect(jsonPath("$.completed.length()").value(2));
  }

  /** 시작일이 지났어도 아직 예정 상태인 사이클은 시작하지 않은 것으로 본다 — 그보다 늦게 시작한 진행 중 사이클이 끝낸 곳이다. */
  @Test
  void done_later_skips_planned_cycle_with_past_start() throws Exception {
    long uid = createUser();
    ProjectResponse p = newProject(uid, "CRZ");
    long s1 = cycle(uid, p, "S1", S1_START, S1_END, "COMPLETED", "2026-12-01T00:00:00Z");
    long stale =
        cycle(
            uid,
            p,
            "Stale",
            LocalDate.of(2026, 11, 25),
            LocalDate.of(2026, 12, 20),
            "PLANNED",
            null);
    long s2 =
        cycle(uid, p, "S2", LocalDate.of(2026, 12, 1), LocalDate.of(2026, 12, 14), "ACTIVE", null);
    issue(p, 1, uid, "DONE", "2026-12-10T00:00:00Z", s1, stale, s2);

    review(uid, p.key(), s1).andExpect(jsonPath("$.rest[0].targetCycle.name").value("S2"));
  }

  /**
   * 넘긴 사이클을 일찍 완료 처리해 다음 사이클로 또 넘긴 뒤(그 다음 사이클 시작 전) 끝냈으면, 앞 사이클 결과와 넘긴 사이클 결과가 같은 곳(다음 사이클)을 끝낸 곳으로
   * 가리킨다(리뷰 #2348).
   */
  @Test
  void done_later_matches_carried_cycle_result_after_early_completion() throws Exception {
    long uid = createUser();
    ProjectResponse p = newProject(uid, "CRQ");
    long s1 = cycle(uid, p, "S1", S1_START, S1_END, "COMPLETED", "2026-12-01T00:00:00Z");
    long s2 =
        cycle(
            uid,
            p,
            "S2",
            LocalDate.of(2026, 12, 1),
            LocalDate.of(2026, 12, 14),
            "COMPLETED",
            "2026-12-10T00:00:00Z");
    long s3 =
        cycle(uid, p, "S3", LocalDate.of(2026, 12, 15), LocalDate.of(2026, 12, 28), "ACTIVE", null);
    issue(p, 1, uid, "DONE", "2026-12-12T00:00:00Z", s1, s2, s3);

    review(uid, p.key(), s1)
        .andExpect(jsonPath("$.rest[0].outcome").value("DONE_LATER"))
        .andExpect(jsonPath("$.rest[0].targetCycle.name").value("S3"))
        .andExpect(jsonPath("$.summary.carriedTo[0].cycle.name").value("S3"));
    review(uid, p.key(), s2)
        .andExpect(jsonPath("$.completed.length()").value(0))
        .andExpect(jsonPath("$.rest[0].outcome").value("DONE_LATER"))
        .andExpect(jsonPath("$.rest[0].targetCycle.name").value("S3"));
  }

  /**
   * 시작한 늦은 사이클이 모두 닫힌 뒤 끝냈으면 마지막으로 닫힌 사이클이 넘긴 곳(다음 사이클 — 아직 예정이어도)이 끝낸 곳이다. 그 닫힌 사이클 자신의 결과도 같은 곳을
   * 가리킨다.
   */
  @Test
  void done_later_after_all_started_closed_points_to_next_cycle() throws Exception {
    long uid = createUser();
    ProjectResponse p = newProject(uid, "CRP");
    long s1 = cycle(uid, p, "S1", S1_START, S1_END, "COMPLETED", "2026-12-01T00:00:00Z");
    long s2 =
        cycle(
            uid,
            p,
            "S2",
            LocalDate.of(2026, 12, 1),
            LocalDate.of(2026, 12, 7),
            "COMPLETED",
            "2026-12-08T00:00:00Z");
    long s3 =
        cycle(
            uid, p, "S3", LocalDate.of(2026, 12, 15), LocalDate.of(2026, 12, 28), "PLANNED", null);
    issue(p, 1, uid, "DONE", "2026-12-10T00:00:00Z", s1, s2, s3);

    review(uid, p.key(), s1).andExpect(jsonPath("$.rest[0].targetCycle.name").value("S3"));
    review(uid, p.key(), s2).andExpect(jsonPath("$.rest[0].targetCycle.name").value("S3"));
  }

  /** 프로젝트 카드 집계에서 그 사이클의 행. */
  private com.workplace.issue.dto.CycleProgress progressOf(ProjectResponse p, long cycleId) {
    return issueCycleRepository.progressByProject(p.id()).stream()
        .filter(x -> x.cycleId() == cycleId)
        .findFirst()
        .orElseThrow();
  }

  // ---- 헬퍼 ----

  private ResultActions review(long uid, String key, long cycleId) throws Exception {
    return mvc.perform(
        get("/api/v1/projects/" + key + "/cycles/" + cycleId + "/review")
            .header(
                "Authorization",
                "Bearer " + jwtTokenProvider.generateAccessToken(uid, "user-" + uid)));
  }

  private long createUser() {
    long id = TestFixtures.createHuman(dsl);
    TestFixtures.grantRole(dsl, id, "USER");
    return TestFixtures.activeMemberOfCurrentTenant(dsl, id);
  }

  private ProjectResponse newProject(long uid, String prefix) {
    return projectService.create(uid, new CreateProjectRequest(uniqueProjectKey(prefix), "P", "x"));
  }

  /** 사이클을 만들고 상태·완료 처리 시각을 직접 맞춘다. */
  private long cycle(
      long uid,
      ProjectResponse p,
      String name,
      LocalDate start,
      LocalDate end,
      String status,
      String completedAt) {
    long id =
        cycleService
            .create(uid, p.key(), new CreateCycleRequest(name, null, start, end, "ACTIVE"))
            .id();
    dsl.update(CYCLE)
        .set(CYCLE.STATUS, status)
        .set(
            CYCLE.COMPLETED_AT,
            completedAt == null
                ? null
                : OffsetDateTime.ofInstant(Instant.parse(completedAt), ZoneOffset.UTC))
        .where(CYCLE.ID.eq(id))
        .execute();
    return id;
  }

  /** 이슈를 만들고(제목 t<번호>) 상태 범주·끝난 시각을 맞춘 뒤 사이클에 붙인다. */
  private long issue(
      ProjectResponse p,
      int number,
      long reporter,
      String status,
      String closedAt,
      long... cycles) {
    long id =
        IssueSeeds.insert(
                issueRepository, dsl, p.id(), number, "t" + number, null, "MID", null, reporter)
            .id();
    long statusId =
        dsl.select(PROJECT_STATUS.ID)
            .from(PROJECT_STATUS)
            .where(PROJECT_STATUS.PROJECT_ID.eq(p.id()).and(PROJECT_STATUS.CATEGORY.eq(status)))
            .orderBy(PROJECT_STATUS.POSITION)
            .limit(1)
            .fetchSingle(PROJECT_STATUS.ID);
    dsl.update(ISSUE)
        .set(ISSUE.STATUS, status)
        .set(ISSUE.STATUS_ID, statusId)
        .set(
            ISSUE.CLOSED_AT,
            closedAt == null
                ? null
                : OffsetDateTime.ofInstant(Instant.parse(closedAt), ZoneOffset.UTC))
        .where(ISSUE.ID.eq(id))
        .execute();
    for (long c : cycles) {
      dsl.insertInto(ISSUE_CYCLE)
          .set(ISSUE_CYCLE.ISSUE_ID, id)
          .set(ISSUE_CYCLE.CYCLE_ID, c)
          .execute();
    }
    return id;
  }
}
