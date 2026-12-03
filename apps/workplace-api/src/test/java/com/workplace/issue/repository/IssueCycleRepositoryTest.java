package com.workplace.issue.repository;

import static com.workplace.jooq.Tables.ISSUE;
import static com.workplace.jooq.Tables.ROLE;
import static com.workplace.jooq.Tables.USER;
import static com.workplace.jooq.Tables.USER_ROLE;
import static com.workplace.support.TestFixtures.uniqueProjectKey;
import static org.assertj.core.api.Assertions.assertThat;

import com.workplace.cycle.dto.CreateCycleRequest;
import com.workplace.cycle.service.CycleService;
import com.workplace.issue.dto.CreateIssueRequest;
import com.workplace.issue.service.IssueCycleService;
import com.workplace.issue.service.IssueService;
import com.workplace.project.dto.CreateProjectRequest;
import com.workplace.project.dto.ProjectResponse;
import com.workplace.project.service.ProjectService;
import com.workplace.support.IntegrationTestBase;
import com.workplace.support.TestFixtures;
import java.time.LocalDate;
import java.time.OffsetDateTime;
import java.util.List;
import java.util.UUID;
import org.jooq.DSLContext;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.transaction.annotation.Transactional;

/** 진행 집계 — 이슈가 2개 사이클에 걸치면 둘 다 카운트, 빈 사이클은 0. */
@Transactional
class IssueCycleRepositoryTest extends IntegrationTestBase {

  @Autowired DSLContext dsl;
  @Autowired IssueCycleRepository issueCycleRepository;
  @Autowired IssueCycleService issueCycleService;
  @Autowired CycleService cycleService;
  @Autowired IssueService issueService;
  @Autowired ProjectService projectService;
  @Autowired ProjectStatusRepository statusRepository;
  @Autowired IssueWorklogRepository worklogRepository;

  private Long createUser(String prefix) {
    String suffix = UUID.randomUUID().toString().substring(0, 8);
    Long id =
        dsl.insertInto(USER)
            .set(USER.USERNAME, prefix + "-" + suffix)
            .set(USER.PASSWORD, "pw")
            .set(USER.NAME, prefix)
            .set(USER.EMAIL, prefix + "-" + suffix + "@example.com")
            .returning(USER.ID)
            .fetchOne()
            .getId();
    Long roleId = dsl.select(ROLE.ID).from(ROLE).where(ROLE.NAME.eq("USER")).fetchOne(ROLE.ID);
    dsl.insertInto(USER_ROLE).set(USER_ROLE.USER_ID, id).set(USER_ROLE.ROLE_ID, roleId).execute();
    return id;
  }

  private String uniqueKey(String prefix) {
    return uniqueProjectKey(prefix);
  }

  private void setStatus(String projectKey, int number, String status, Long projectId) {
    dsl.update(ISSUE)
        .set(ISSUE.STATUS, status)
        .set(ISSUE.STATUS_ID, TestFixtures.defaultStatusId(ISSUE.PROJECT_ID, status))
        .where(ISSUE.PROJECT_ID.eq(projectId).and(ISSUE.NUMBER.eq(number)))
        .execute();
  }

  @Test
  void issue_in_two_cycles_counts_in_both_and_empty_cycle_is_zero() {
    Long owner = createUser("o");
    ProjectResponse p =
        projectService.create(owner, new CreateProjectRequest(uniqueKey("PR"), "P", "x"));
    var c1 =
        cycleService.create(owner, p.key(), new CreateCycleRequest("S1", null, null, null, null));
    var c2 =
        cycleService.create(owner, p.key(), new CreateCycleRequest("S2", null, null, null, null));
    var c3 =
        cycleService.create(
            owner, p.key(), new CreateCycleRequest("S3-empty", null, null, null, null));

    // CreateIssueRequest 시그니처: (title, body, priority, dueDate, assigneeIds, typeId, parentNumber)
    var i1 =
        issueService.create(
            owner, p.key(), new CreateIssueRequest("T1", null, null, null, null, null, null, null));
    setStatus(p.key(), i1.number(), "DONE", p.id());
    // i1 을 c1, c2 양쪽에 연결 → 더블카운트
    issueCycleService.replace(owner, p.key(), i1.number(), List.of(c1.id(), c2.id()));

    var progress = issueCycleRepository.progressByProject(p.id());

    var byId =
        progress.stream().collect(java.util.stream.Collectors.toMap(x -> x.cycleId(), x -> x));
    assertThat(byId.get(c1.id()).total()).isEqualTo(1);
    assertThat(byId.get(c1.id()).done()).isEqualTo(1);
    assertThat(byId.get(c2.id()).total()).isEqualTo(1);
    assertThat(byId.get(c2.id()).done()).isEqualTo(1);
    assertThat(byId.get(c3.id()).total()).isZero();
    assertThat(byId.get(c3.id()).byStatus()).isEmpty();
  }

  /** WP-243: 취소(CANCELED)도 Jira 처럼 완료 분류로 보고 done 에 집계한다 — 취소가 섞여도 100% 에 도달해야 한다. */
  @Test
  void canceled_issue_counts_as_done() {
    Long owner = createUser("c");
    ProjectResponse p =
        projectService.create(owner, new CreateProjectRequest(uniqueKey("PC"), "P", "x"));
    var c1 =
        cycleService.create(owner, p.key(), new CreateCycleRequest("S1", null, null, null, null));
    var done =
        issueService.create(
            owner, p.key(), new CreateIssueRequest("D", null, null, null, null, null, null, null));
    var canceled =
        issueService.create(
            owner, p.key(), new CreateIssueRequest("C", null, null, null, null, null, null, null));
    var todo =
        issueService.create(
            owner, p.key(), new CreateIssueRequest("T", null, null, null, null, null, null, null));
    setStatus(p.key(), done.number(), "DONE", p.id());
    setStatus(p.key(), canceled.number(), "CANCELED", p.id());
    for (var it : List.of(done, canceled, todo)) {
      issueCycleService.replace(owner, p.key(), it.number(), List.of(c1.id()));
    }

    var progress =
        issueCycleRepository.progressByProject(p.id()).stream()
            .filter(x -> x.cycleId().equals(c1.id()))
            .findFirst()
            .orElseThrow();
    assertThat(progress.total()).isEqualTo(3);
    assertThat(progress.done()).isEqualTo(2);
  }

  /** WP-807: 사이클 진행은 범주로 센다 — 사용자 정의 「배포됨」(완료 범주)은 완료, 「검토 중」(진행 중 범주)은 미완료. */
  @Test
  void progressByProject_사용자정의_DONE범주를_완료로_센다() {
    Long owner = createUser("cd");
    ProjectResponse p =
        projectService.create(owner, new CreateProjectRequest(uniqueKey("PD"), "P", "x"));
    var c1 =
        cycleService.create(owner, p.key(), new CreateCycleRequest("S1", null, null, null, null));
    long deployed = statusRepository.insert(p.id(), "배포됨", "DONE", 10, "GREEN").id();
    long review = statusRepository.insert(p.id(), "검토 중", "IN_PROGRESS", 11, "BLUE").id();
    var shipped =
        issueService.create(
            owner, p.key(), new CreateIssueRequest("S", null, null, null, null, null, null, null));
    var reviewing =
        issueService.create(
            owner, p.key(), new CreateIssueRequest("R", null, null, null, null, null, null, null));
    issueService.updateStatus(owner, p.key(), shipped.number(), null, deployed);
    issueService.updateStatus(owner, p.key(), reviewing.number(), null, review);
    for (var it : List.of(shipped, reviewing)) {
      issueCycleService.replace(owner, p.key(), it.number(), List.of(c1.id()));
    }

    var progress =
        issueCycleRepository.progressByProject(p.id()).stream()
            .filter(x -> x.cycleId().equals(c1.id()))
            .findFirst()
            .orElseThrow();
    assertThat(progress.total()).isEqualTo(2);
    assertThat(progress.done()).isEqualTo(1);
  }

  /**
   * WP-2308: 사이클 시간 합 — 담은 양(예상 합)은 완료 이슈도 더하고 예상 없는 이슈는 빼며, 쓴 시간은 작업 기록 합, 남은 시간은 이슈마다 표시 남은 값(저장값
   * 없으면 예상 − 쓴)을 더하되 완료·취소 이슈는 0, 표시 남은 값이 없는(예상 없음) 이슈는 더하지 않는다. 삭제된 이슈는 어디에도 세지 않는다. 이슈 없는 사이클은
   * 0·0·0.
   */
  @Test
  void progress_time_sums() {
    Long owner = createUser("ts");
    ProjectResponse p =
        projectService.create(owner, new CreateProjectRequest(uniqueKey("PT"), "P", "x"));
    var c1 =
        cycleService.create(owner, p.key(), new CreateCycleRequest("S1", null, null, null, null));
    var empty =
        cycleService.create(owner, p.key(), new CreateCycleRequest("S2", null, null, null, null));

    timedIssue(owner, p, c1.id(), "A", 1200, 60);
    timedIssue(owner, p, c1.id(), "B", 840, 0);
    long c = timedIssue(owner, p, c1.id(), "C", 600, 300);
    timedIssue(owner, p, c1.id(), "D", null, 30);
    long e = timedIssue(owner, p, c1.id(), "E", 999, 50);
    dsl.update(ISSUE)
        .set(ISSUE.STATUS, "DONE")
        .set(ISSUE.STATUS_ID, TestFixtures.defaultStatusId(ISSUE.PROJECT_ID, "DONE"))
        .where(ISSUE.ID.eq(c))
        .execute();
    dsl.update(ISSUE).set(ISSUE.DELETED_AT, OffsetDateTime.now()).where(ISSUE.ID.eq(e)).execute();

    var byId =
        issueCycleRepository.progressByProject(p.id()).stream()
            .collect(java.util.stream.Collectors.toMap(x -> x.cycleId(), x -> x));
    var s1 = byId.get(c1.id());
    assertThat(s1.total()).isEqualTo(4);
    assertThat(s1.estimateMinutes()).isEqualTo(1200 + 840 + 600);
    assertThat(s1.spentMinutes()).isEqualTo(60 + 0 + 300 + 30);
    assertThat(s1.remainingMinutes()).isEqualTo((1200 - 60) + 840);

    var s2 = byId.get(empty.id());
    assertThat(s2.estimateMinutes()).isZero();
    assertThat(s2.spentMinutes()).isZero();
    assertThat(s2.remainingMinutes()).isZero();
  }

  /** 예상(null 이면 없음)과 쓴 시간(0 이면 기록 없음)을 가진 이슈를 만들어 사이클에 붙이고 id 를 돌려준다. */
  private long timedIssue(
      Long owner, ProjectResponse p, Long cycleId, String title, Integer estimate, int spent) {
    var it =
        issueService.create(
            owner,
            p.key(),
            new CreateIssueRequest(title, null, null, null, null, null, null, null));
    dsl.update(ISSUE).set(ISSUE.ESTIMATE_MINUTES, estimate).where(ISSUE.ID.eq(it.id())).execute();
    if (spent > 0) {
      worklogRepository.insert(it.id(), owner, LocalDate.of(2026, 6, 2), spent, null);
    }
    issueCycleService.replace(owner, p.key(), it.number(), List.of(cycleId));
    return it.id();
  }
}
