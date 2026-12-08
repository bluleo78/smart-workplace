package com.workplace.cycle.service;

import static com.workplace.jooq.Tables.AUDIT_LOG;
import static com.workplace.jooq.Tables.CYCLE;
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

import com.workplace.cycle.dto.CreateCycleRequest;
import com.workplace.cycle.dto.CycleCompleteRequest;
import com.workplace.cycle.dto.CycleCompleteRequest.Destination;
import com.workplace.cycle.dto.CycleCompleteResponse;
import com.workplace.global.tenant.TenantContext;
import com.workplace.issue.dto.IssueStatuses;
import com.workplace.issue.repository.IssueRepository;
import com.workplace.issue.support.IssueSeeds;
import com.workplace.project.dto.CreateProjectRequest;
import com.workplace.project.service.ProjectService;
import com.workplace.support.IntegrationTestBase;
import com.workplace.support.PostgresTestContainer;
import com.workplace.support.RowLockWaits;
import com.workplace.support.TestFixtures;
import java.sql.Connection;
import java.sql.DriverManager;
import java.sql.PreparedStatement;
import java.time.Instant;
import java.time.LocalDate;
import java.util.ArrayList;
import java.util.List;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.Future;
import java.util.concurrent.TimeUnit;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.transaction.support.TransactionTemplate;

/**
 * 「완료 이슈 넣기」와 다른 사이클 완료의 경합(WP-2497 리뷰) — 넣기가 이슈를 다른 진행 중 사이클 B 에서 뗄 때 B 를 잠그지 않으면, B 를 동시에 완료하는
 * 요청이 B 를 「진행 중」으로 읽은 채 연결이 끊긴 뒤 COMPLETED 로 커밋돼 「완료된 사이클은 이슈를 잃지 않는다」가 깨진다.
 *
 * <p>순서를 결정적으로 맞춘다: 막는 tx(풀 밖 커넥션)가 B 를 FOR UPDATE 로 쥐고 COMPLETED 로 바꾼 채(커밋 전) → A 완료(B 에 붙은 이슈를
 * 넣기)가 B 의 공유 잠금 대기에 든 것을 pg_locks 로 확인 → 막는 tx 커밋. 넣기는 커밋 뒤 COMPLETED 를 읽어 그 이슈를 건너뛰어야 한다(B 에 남고
 * includedCount 0). 커밋된 데이터라 @AfterEach 로 정리한다.
 *
 * <p>잠금 순서는 A FOR UPDATE → 다른 진행 중·예정 사이클 FOR SHARE(id 순) → 이슈 행(id 순)이다(replace/move 와 같은 「사이클 먼저,
 * 이슈 나중」). 다만 이슈를 잠그는 사이에 새로 붙은 사이클은 이슈 뒤에 잠그므로 그 경우만 교착할 수 있고 PostgreSQL 이 한쪽을 끊는다
 * (GlobalExceptionHandler 의 데드락 매핑, WP-1604) — 여기선 결정적으로 막는 tx 만 쓰므로 교착은 다루지 않는다.
 */
class CycleCompleteIncludeRaceTest extends IntegrationTestBase {

  @Autowired CycleService cycleService;
  @Autowired ProjectService projectService;
  @Autowired IssueRepository issueRepository;

  private static final LocalDate START = LocalDate.of(2026, 11, 23);
  private static final LocalDate END = LocalDate.of(2026, 12, 7);
  private static final Instant IN_RANGE = Instant.parse("2026-12-01T03:00:00Z");

  private final List<Long> users = new ArrayList<>();
  private long owner;
  private Long projectId;
  private String projectKey;

  @BeforeEach
  void seed() {
    TenantContext.set(1L);
    owner = TestFixtures.createHuman(baseDsl);
    TestFixtures.grantRole(baseDsl, owner, "USER");
    TestFixtures.addMember(baseDsl, owner, 1L);
    users.add(owner);
    projectKey = uniqueProjectKey("I");
    projectId =
        projectService
            .create(owner, new CreateProjectRequest(projectKey, "include race", null))
            .id();
  }

  @AfterEach
  void cleanup() {
    cleanupInTenant(
        1L,
        () -> {
          List<Long> issueIds =
              baseDsl
                  .select(ISSUE.ID)
                  .from(ISSUE)
                  .where(ISSUE.PROJECT_ID.eq(projectId))
                  .fetch(ISSUE.ID);
          baseDsl.deleteFrom(ISSUE_CYCLE).where(ISSUE_CYCLE.ISSUE_ID.in(issueIds)).execute();
          baseDsl.deleteFrom(ISSUE_ASSIGNEE).where(ISSUE_ASSIGNEE.ISSUE_ID.in(issueIds)).execute();
          baseDsl.deleteFrom(ISSUE_HISTORY).where(ISSUE_HISTORY.ISSUE_ID.in(issueIds)).execute();
          baseDsl.deleteFrom(ISSUE).where(ISSUE.ID.in(issueIds)).execute();
          baseDsl
              .deleteFrom(PROJECT_ISSUE_SEQUENCE)
              .where(PROJECT_ISSUE_SEQUENCE.PROJECT_ID.eq(projectId))
              .execute();
          baseDsl
              .deleteFrom(PROJECT_MEMBER)
              .where(PROJECT_MEMBER.PROJECT_ID.eq(projectId))
              .execute();
          baseDsl.deleteFrom(PROJECT).where(PROJECT.ID.eq(projectId)).execute();
          baseDsl.deleteFrom(AUDIT_LOG).where(AUDIT_LOG.USER_ID.in(users)).execute();
        });
    baseDsl.deleteFrom(USER_ROLE).where(USER_ROLE.USER_ID.in(users)).execute();
    baseDsl.deleteFrom(USER).where(USER.ID.in(users)).execute();
    TenantContext.clear();
  }

  /** B 가 완료로 커밋되기를 기다린 넣기는 그 이슈를 건너뛰어 B 가 이슈를 잃지 않는다. */
  @Test
  void include_whileOtherCycleCompleting_keepsIssueInCompletedCycle() throws Exception {
    long a = cycle("IR-A", START, END);
    long b = cycle("IR-B", START, END);
    long issue = doneIssue(1);
    attach(issue, b);

    // 막는 tx — B 를 쥔 채 COMPLETED 로 바꾼다(커밋 전).
    CycleCompleteResponse response =
        completeWhileBlocked(
            a,
            b,
            List.of(1),
            blocker -> {
              try (PreparedStatement ps =
                  blocker.prepareStatement("update cycle set status = 'COMPLETED' where id = ?")) {
                ps.setLong(1, b);
                assertThat(ps.executeUpdate()).isEqualTo(1);
              }
            });

    assertThat(response.includedCount()).isZero();
    assertThat(cycleIdsOf(issue)).containsExactly(b);
    assertThat(statusOf(b)).isEqualTo("COMPLETED");
    assertThat(statusOf(a)).isEqualTo("COMPLETED");
  }

  /**
   * 넣기가 다른 사이클 잠금을 기다리는 사이 새로 후보가 된 이슈는 넣지 않는다(WP-2497 리뷰 후속) — 처음 읽을 때 후보가 아니라 이슈 잠금을 걸지 않은 이슈라,
   * 다시 판정한 후보에 들어와도 붙이면 그 이슈의 동시 수정과 어긋난다. 처음부터 후보였던 이슈만 넣는다.
   */
  @Test
  void include_skipsIssueThatBecameCandidateAfterFirstRead() throws Exception {
    long a = cycle("IR-A", START, END);
    long b = cycle("IR-B", START, END);
    long c = cycle("IR-C", START, END);
    // 1번 — 처음부터 후보(진행 중 B 에 붙음), 2번 — 완료된 C 에 붙어 처음엔 후보가 아님
    long first = doneIssue(1);
    attach(first, b);
    long late = doneIssue(2);
    attach(late, c);
    baseDsl.update(CYCLE).set(CYCLE.STATUS, "COMPLETED").where(CYCLE.ID.eq(c)).execute();

    // 막는 tx — B 를 쥔 채 2번을 완료된 C 에서 떼어 후보가 되게 한다(커밋 전).
    CycleCompleteResponse response =
        completeWhileBlocked(
            a,
            b,
            List.of(1, 2),
            blocker -> {
              try (PreparedStatement ps =
                  blocker.prepareStatement(
                      "delete from issue_cycle where issue_id = ? and cycle_id = ?")) {
                ps.setLong(1, late);
                ps.setLong(2, c);
                assertThat(ps.executeUpdate()).isEqualTo(1);
              }
            });

    assertThat(response.includedCount()).isEqualTo(1);
    assertThat(cycleIdsOf(first)).containsExactly(a);
    assertThat(cycleIdsOf(late)).isEmpty();
  }

  /** 막는 tx 가 쥔 동안 할 일 — 커밋 전 같은 tx 에서 한다. */
  @FunctionalInterface
  private interface BlockerWork {
    void run(Connection blocker) throws Exception;
  }

  /**
   * 막는 tx(풀 밖 커넥션)가 lockCycle 을 FOR UPDATE 로 쥐고 work 를 한 채, A 완료(numbers 넣기)가 잠금 대기에 든 것을 확인한 뒤
   * 커밋하고 완료 응답을 돌려준다 — 경합 순서를 결정적으로 맞추는 공통 절차.
   */
  private CycleCompleteResponse completeWhileBlocked(
      long a, long lockCycle, List<Integer> numbers, BlockerWork work) throws Exception {
    ExecutorService pool = Executors.newFixedThreadPool(1);
    try (Connection blocker = ownerConnection()) {
      blocker.setAutoCommit(false);
      try (PreparedStatement ps =
          blocker.prepareStatement("select id from cycle where id = ? for update")) {
        ps.setLong(1, lockCycle);
        assertThat(ps.executeQuery().next()).isTrue();
      }
      work.run(blocker);
      Future<CycleCompleteResponse> complete =
          pool.submit(
              () -> {
                TenantContext.set(1L);
                try {
                  return new TransactionTemplate(txManager)
                      .execute(
                          s ->
                              cycleService.complete(
                                  owner,
                                  projectKey,
                                  a,
                                  new CycleCompleteRequest(
                                      Destination.NONE, null, null, null, null, null, numbers)));
                } finally {
                  TenantContext.clear();
                }
              });
      RowLockWaits.awaitLockWaiter(complete);
      blocker.commit();
      return complete.get(20, TimeUnit.SECONDS);
    } finally {
      pool.shutdownNow();
      pool.awaitTermination(20, TimeUnit.SECONDS);
    }
  }

  private long cycle(String name, LocalDate start, LocalDate end) {
    return cycleService
        .create(owner, projectKey, new CreateCycleRequest(name, null, start, end, "ACTIVE"))
        .id();
  }

  /** DONE 이슈(기간 안 완료)를 커밋해 만든다. */
  private long doneIssue(int number) {
    var issue =
        IssueSeeds.insert(
            issueRepository, baseDsl, projectId, number, "이슈 " + number, null, "MID", null, owner);
    IssueSeeds.updateAll(
        issueRepository,
        baseDsl,
        issue.id(),
        "이슈 " + number,
        null,
        IssueStatuses.DONE,
        "MID",
        null,
        null,
        null,
        IN_RANGE);
    return issue.id();
  }

  private void attach(long issueId, long cycleId) {
    baseDsl
        .insertInto(ISSUE_CYCLE)
        .set(ISSUE_CYCLE.ISSUE_ID, issueId)
        .set(ISSUE_CYCLE.CYCLE_ID, cycleId)
        .execute();
  }

  private List<Long> cycleIdsOf(long issueId) {
    return callInTenant(
        1L,
        () ->
            baseDsl
                .select(ISSUE_CYCLE.CYCLE_ID)
                .from(ISSUE_CYCLE)
                .where(ISSUE_CYCLE.ISSUE_ID.eq(issueId))
                .fetch(ISSUE_CYCLE.CYCLE_ID));
  }

  private String statusOf(long cycleId) {
    return callInTenant(
        1L,
        () ->
            baseDsl
                .select(CYCLE.STATUS)
                .from(CYCLE)
                .where(CYCLE.ID.eq(cycleId))
                .fetchOne(CYCLE.STATUS));
  }

  private static Connection ownerConnection() throws Exception {
    var db = PostgresTestContainer.INSTANCE;
    return DriverManager.getConnection(db.getJdbcUrl(), db.getUsername(), db.getPassword());
  }
}
