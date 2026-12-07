package com.workplace.issue.service;

import static com.workplace.jooq.Tables.AUDIT_LOG;
import static com.workplace.jooq.Tables.ISSUE;
import static com.workplace.jooq.Tables.ISSUE_DEPENDENCY;
import static com.workplace.jooq.Tables.ISSUE_HISTORY;
import static com.workplace.jooq.Tables.PROJECT;
import static com.workplace.jooq.Tables.ROLE;
import static com.workplace.jooq.Tables.USER;
import static com.workplace.jooq.Tables.USER_ROLE;
import static com.workplace.support.TestFixtures.uniqueProjectKey;
import static org.assertj.core.api.Assertions.assertThat;

import com.workplace.global.tenant.TenantContext;
import com.workplace.issue.exception.DependencyCycleException;
import com.workplace.issue.repository.IssueRepository;
import com.workplace.issue.support.IssueSeeds;
import com.workplace.project.dto.CreateProjectRequest;
import com.workplace.project.service.ProjectService;
import com.workplace.support.IntegrationTestBase;
import com.workplace.support.RowLockWaits;
import com.workplace.support.TestFixtures;
import java.util.ArrayList;
import java.util.List;
import java.util.UUID;
import java.util.concurrent.Callable;
import java.util.concurrent.CountDownLatch;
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
 * 두 이슈가 서로를 막는 의존성을 동시에 추가해도 순환이 생기지 않는다(WP-758).
 *
 * <p>순환 검사(DFS)와 관계 저장 사이가 비어, 두 요청이 서로 커밋 전의 그래프(관계 없음)를 보고 둘 다 통과해 A→B·B→A 가 함께 저장됐다. 이제 같은 프로젝트의
 * 의존성 추가를 직렬화해, 나중 요청은 앞 요청이 커밋한 관계까지 보고 판정한다. 먼저 요청을 트랜잭션을 연 채(커밋 전) 멈춰 두고 나중 요청을 보내 결정적으로 만든다.
 */
class IssueDependencyCycleRaceTest extends IntegrationTestBase {

  @Autowired IssueDependencyService service;
  @Autowired ProjectService projectService;
  @Autowired IssueRepository issueRepository;

  private final List<Long> users = new ArrayList<>();
  private long owner;
  private String key;
  private Long projectId;
  private final List<Long> extraProjectIds = new ArrayList<>();

  @BeforeEach
  void seed() {
    TenantContext.set(1L);
    owner = user();
    key = uniqueProjectKey("D");
    projectId = projectService.create(owner, new CreateProjectRequest(key, "dep race", null)).id();
    new TransactionTemplate(txManager)
        .executeWithoutResult(
            st -> {
              IssueSeeds.insert(
                  issueRepository, baseDsl, projectId, 1, "A", null, "MID", null, owner);
              IssueSeeds.insert(
                  issueRepository, baseDsl, projectId, 2, "B", null, "MID", null, owner);
            });
  }

  @AfterEach
  void cleanup() {
    cleanupInTenant(
        1L,
        () -> {
          var issueIds = baseDsl.select(ISSUE.ID).from(ISSUE).where(ISSUE.PROJECT_ID.eq(projectId));
          baseDsl
              .deleteFrom(ISSUE_DEPENDENCY)
              .where(ISSUE_DEPENDENCY.ISSUE_ID.in(issueIds))
              .execute();
          baseDsl.deleteFrom(ISSUE_HISTORY).where(ISSUE_HISTORY.ISSUE_ID.in(issueIds)).execute();
          baseDsl.deleteFrom(ISSUE).where(ISSUE.PROJECT_ID.eq(projectId)).execute();
          baseDsl.deleteFrom(PROJECT).where(PROJECT.ID.eq(projectId)).execute();
          if (!extraProjectIds.isEmpty()) {
            var extraIssues =
                baseDsl.select(ISSUE.ID).from(ISSUE).where(ISSUE.PROJECT_ID.in(extraProjectIds));
            baseDsl
                .deleteFrom(ISSUE_DEPENDENCY)
                .where(
                    ISSUE_DEPENDENCY
                        .ISSUE_ID
                        .in(extraIssues)
                        .or(ISSUE_DEPENDENCY.BLOCKS_ISSUE_ID.in(extraIssues)))
                .execute();
            baseDsl
                .deleteFrom(ISSUE_HISTORY)
                .where(ISSUE_HISTORY.ISSUE_ID.in(extraIssues))
                .execute();
            baseDsl.deleteFrom(ISSUE).where(ISSUE.PROJECT_ID.in(extraProjectIds)).execute();
            baseDsl.deleteFrom(PROJECT).where(PROJECT.ID.in(extraProjectIds)).execute();
          }
          baseDsl.deleteFrom(AUDIT_LOG).where(AUDIT_LOG.USER_ID.in(users)).execute();
        });
    baseDsl.deleteFrom(USER_ROLE).where(USER_ROLE.USER_ID.in(users)).execute();
    baseDsl.deleteFrom(USER).where(USER.ID.in(users)).execute();
    TenantContext.clear();
  }

  @Test
  void 서로를_막는_의존성을_동시에_추가하면_나중_요청은_순환_409() throws Exception {
    Object r =
        race(
            () -> service.add(owner, key, 1, null, 2, "blocks"),
            () -> {
              service.add(owner, key, 2, null, 1, "blocks");
              return "added";
            });

    assertThat(r).isInstanceOf(DependencyCycleException.class);
    // A→B 하나만 남는다.
    var issueIds = baseDsl.select(ISSUE.ID).from(ISSUE).where(ISSUE.PROJECT_ID.eq(projectId));
    assertThat(baseDsl.fetchCount(ISSUE_DEPENDENCY, ISSUE_DEPENDENCY.ISSUE_ID.in(issueIds)))
        .isEqualTo(1);
  }

  /**
   * 네 프로젝트에 걸친 고리를 두 스레드가 동시에 닫으려 해도 하나만 저장된다(WP-2508). P2→P3·P4→P1 이 있을 때 P1→P2 와 P3→P4 는 각자 보면
   * 순환이 아니지만 둘이 모이면 고리다 — 두 프로젝트 id 순 잠금은 이를 못 막아 테넌트 단위로 잠근다.
   */
  @Test
  void crossProjectRaceCannotFormCycle() throws Exception {
    List<String> keys = new ArrayList<>();
    List<Long> ids = new ArrayList<>();
    for (int i = 0; i < 4; i++) {
      String k = uniqueProjectKey("X");
      long pid = projectService.create(owner, new CreateProjectRequest(k, "cross" + i, null)).id();
      keys.add(k);
      ids.add(pid);
      extraProjectIds.add(pid);
      seedIssues(pid, 1);
    }
    service.add(owner, keys.get(1), 1, keys.get(2), 1, "blocks"); // P2→P3
    service.add(owner, keys.get(3), 1, keys.get(0), 1, "blocks"); // P4→P1

    Object r =
        race(
            () -> service.add(owner, keys.get(0), 1, keys.get(1), 1, "blocks"), // P1→P2
            () -> {
              service.add(owner, keys.get(2), 1, keys.get(3), 1, "blocks"); // P3→P4
              return "added";
            });

    assertThat(r).isInstanceOf(DependencyCycleException.class);
    // P2→P3·P4→P1·P1→P2 세 줄만 남는다.
    assertThat(countDeps(ids)).isEqualTo(3);
  }

  /** 위와 같되 P1 에 이슈가 둘이라 고리의 한 변(P1-1→P1-2)이 같은 프로젝트 안이다. */
  @Test
  void crossProjectRaceWithSameProjectEdge() throws Exception {
    List<String> keys = new ArrayList<>();
    List<Long> ids = new ArrayList<>();
    for (int i = 0; i < 3; i++) {
      String k = uniqueProjectKey("Y");
      long pid = projectService.create(owner, new CreateProjectRequest(k, "mix" + i, null)).id();
      keys.add(k);
      ids.add(pid);
      extraProjectIds.add(pid);
      seedIssues(pid, i == 0 ? 2 : 1);
    }
    // P2-1→P3-1, P3-1→P1-1 저장. 동시에 P1-1→P1-2 와 P1-2→P2-1: 합치면 P1-1→P1-2→P2-1→P3-1→P1-1 고리.
    service.add(owner, keys.get(1), 1, keys.get(2), 1, "blocks");
    service.add(owner, keys.get(2), 1, keys.get(0), 1, "blocks");

    Object r =
        race(
            () -> service.add(owner, keys.get(0), 1, null, 2, "blocks"),
            () -> {
              service.add(owner, keys.get(0), 2, keys.get(1), 1, "blocks");
              return "added";
            });

    assertThat(r).isInstanceOf(DependencyCycleException.class);
    assertThat(countDeps(ids)).isEqualTo(3);
  }

  private void seedIssues(long pid, int count) {
    new TransactionTemplate(txManager)
        .executeWithoutResult(
            st -> {
              for (int n = 1; n <= count; n++) {
                IssueSeeds.insert(
                    issueRepository, baseDsl, pid, n, "I" + n, null, "MID", null, owner);
              }
            });
  }

  private int countDeps(List<Long> projectIds) {
    var issueIds = baseDsl.select(ISSUE.ID).from(ISSUE).where(ISSUE.PROJECT_ID.in(projectIds));
    return baseDsl.fetchCount(
        ISSUE_DEPENDENCY,
        ISSUE_DEPENDENCY.ISSUE_ID.in(issueIds).or(ISSUE_DEPENDENCY.BLOCKS_ISSUE_ID.in(issueIds)));
  }

  private long user() {
    String s = UUID.randomUUID().toString().substring(0, 8);
    long id =
        baseDsl
            .insertInto(USER)
            .set(USER.USERNAME, "dep-" + s)
            .set(USER.PASSWORD, "pw")
            .set(USER.NAME, "dep")
            .set(USER.EMAIL, "dep-" + s + "@example.com")
            .returning(USER.ID)
            .fetchOne()
            .getId();
    Long roleId = baseDsl.select(ROLE.ID).from(ROLE).where(ROLE.NAME.eq("USER")).fetchOne(ROLE.ID);
    baseDsl
        .insertInto(USER_ROLE)
        .set(USER_ROLE.USER_ID, id)
        .set(USER_ROLE.ROLE_ID, roleId)
        .execute();
    TestFixtures.addMember(baseDsl, id, 1L);
    users.add(id);
    return id;
  }

  /**
   * first 를 트랜잭션 안에서 실행하고 커밋 전에 멈춘 뒤 second 를 보내, second 가 그 잠금을 기다리는 것을 확인한 뒤 first 를 커밋시킨다.
   * second 의 결과(값 또는 예외)를 돌려준다.
   */
  private Object race(Runnable first, Callable<Object> second) throws Exception {
    CountDownLatch firstDone = new CountDownLatch(1);
    CountDownLatch release = new CountDownLatch(1);
    ExecutorService pool = Executors.newFixedThreadPool(2);
    try {
      Future<?> f1 =
          pool.submit(
              () -> {
                TenantContext.set(1L);
                try {
                  new TransactionTemplate(txManager)
                      .executeWithoutResult(
                          st -> {
                            first.run();
                            firstDone.countDown();
                            // 커밋 전에 멈춰 잠금을 쥔 채 second 가 그 잠금을 기다릴 때까지 둔다.
                            // 상한은 main 의 잠금 대기 확인(최대 10초)보다 넉넉히 — 놓아 주기 전에 먼저 풀려 순서가 바뀌지 않게.
                            try {
                              if (!release.await(30, TimeUnit.SECONDS)) {
                                throw new AssertionError("release 신호가 오지 않았다");
                              }
                            } catch (InterruptedException e) {
                              Thread.currentThread().interrupt();
                              throw new AssertionError(e);
                            }
                          });
                } finally {
                  TenantContext.clear();
                }
              });
      // first 가 커밋 전 멈춤에 닿지 못했으면(예외·지연) 순서를 보장할 수 없다 — 결과를 버리지 않고 그 이유로 실패한다(WP-1647).
      if (!firstDone.await(30, TimeUnit.SECONDS)) {
        if (f1.isDone()) f1.get();
        throw new AssertionError("first 가 커밋 전 멈춤에 닿지 못했다");
      }
      Future<Object> f2 =
          pool.submit(
              () -> {
                TenantContext.set(1L);
                try {
                  return second.call();
                } catch (Exception e) {
                  return e;
                } finally {
                  TenantContext.clear();
                }
              });
      // second 가 first 의 잠금을 실제로 기다리는 상태가 된 뒤에 first 를 커밋시킨다 — sleep 으로 가정하면 부하에서 순서가
      // 어긋난다(WP-1646·1647).
      RowLockWaits.awaitLockWaiter(f2);
      release.countDown();
      f1.get(20, TimeUnit.SECONDS);
      return f2.get(20, TimeUnit.SECONDS);
    } finally {
      release.countDown();
      pool.shutdownNow();
      pool.awaitTermination(30, TimeUnit.SECONDS);
    }
  }
}
