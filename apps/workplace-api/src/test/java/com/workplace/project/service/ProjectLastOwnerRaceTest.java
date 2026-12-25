package com.workplace.project.service;

import static com.workplace.jooq.Tables.AUDIT_LOG;
import static com.workplace.jooq.Tables.PROJECT;
import static com.workplace.jooq.Tables.PROJECT_MEMBER;
import static com.workplace.jooq.Tables.ROLE;
import static com.workplace.jooq.Tables.USER;
import static com.workplace.jooq.Tables.USER_ROLE;
import static com.workplace.support.TestFixtures.uniqueProjectKey;
import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.InstanceOfAssertFactories.THROWABLE;

import com.workplace.global.tenant.TenantContext;
import com.workplace.project.dto.AddMemberRequest;
import com.workplace.project.dto.CreateProjectRequest;
import com.workplace.project.dto.UpdateMemberRoleRequest;
import com.workplace.project.exception.ProjectAccessDeniedException;
import com.workplace.project.exception.ProjectConflictException;
import com.workplace.project.exception.ProjectNotFoundException;
import com.workplace.support.IntegrationTestBase;
import com.workplace.support.RowLockWaits;
import com.workplace.support.TestFixtures;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;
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
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.EnumSource;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.transaction.support.TransactionTemplate;

/**
 * 프로젝트의 두 소유자가 서로를 동시에 강등·제거해도 소유자가 0명이 되지 않는다(WP-753).
 *
 * <p>「마지막 소유자인가」 확인(COUNT)과 강등·제거 사이가 비어 있어, 두 요청이 서로 커밋 전의 소유자 2명을 보고 둘 다 성공해 소유자 0명이 됐다 — 그러면 멤버
 * 관리를 할 사람이 없는 프로젝트가 남는다. 이제 확인 전에 그 프로젝트의 소유자 행들을 잠가, 나중 요청은 앞 요청이 커밋한 뒤의 소유자로 판정한다. 먼저 요청을 트랜잭션을
 * 연 채(커밋 전) 멈춰 두고 나중 요청을 보내 결정적으로 만든다. 같은 처방을 팀 드라이브·노트 공간에 한 {@code
 * TeamSpaceLastOwnerRaceTest}(WP-788)와 같은 모양이다.
 */
class ProjectLastOwnerRaceTest extends IntegrationTestBase {

  @Autowired ProjectService projectService;

  private final List<Long> users = new ArrayList<>();
  private long alice;
  private long bob;
  private Long projectId;
  private String projectKey;

  @BeforeEach
  void seed() {
    TenantContext.set(1L);
    alice = user("alice");
    bob = user("bob");
    projectKey = uniqueProjectKey("R");
    projectId =
        projectService.create(alice, new CreateProjectRequest(projectKey, "owner race", null)).id();
    projectService.addMember(alice, projectKey, new AddMemberRequest(bob, "OWNER"));
  }

  @AfterEach
  void cleanup() {
    cleanupInTenant(
        1L,
        () -> {
          baseDsl.deleteFrom(PROJECT).where(PROJECT.ID.eq(projectId)).execute();
          baseDsl.deleteFrom(AUDIT_LOG).where(AUDIT_LOG.USER_ID.in(users)).execute();
        });
    baseDsl.deleteFrom(USER_ROLE).where(USER_ROLE.USER_ID.in(users)).execute();
    baseDsl.deleteFrom(USER).where(USER.ID.in(users)).execute();
    TenantContext.clear();
  }

  @Test
  void 두_소유자가_서로를_동시에_강등하면_나중_요청은_409() throws Exception {
    Object r =
        race(
            () ->
                projectService.updateMemberRole(
                    alice, projectKey, bob, new UpdateMemberRoleRequest("MEMBER")),
            () -> {
              projectService.updateMemberRole(
                  bob, projectKey, alice, new UpdateMemberRoleRequest("MEMBER"));
              return "demoted";
            });
    assertThat(r).isInstanceOf(ProjectConflictException.class);
    assertThat(owners()).containsExactly(alice);
  }

  @Test
  void 두_소유자가_서로를_동시에_제거하면_나중_요청은_409() throws Exception {
    Object r =
        race(
            () -> projectService.removeMember(alice, projectKey, bob),
            () -> {
              projectService.removeMember(bob, projectKey, alice);
              return "removed";
            });
    assertThat(r).isInstanceOf(ProjectConflictException.class);
    assertThat(owners()).containsExactly(alice);
  }

  /**
   * 같은 소유자를 거의 동시에 두 번 제거하면 나중 요청은 순차 호출과 같은 404(「프로젝트 멤버를 찾을 수 없습니다」)이다(WP-1603). 예전엔 잠금 전에 읽은
   * 「대상은 OWNER」를 믿고, 잠금 뒤 줄어든 소유자 수(1)만 보고 사실과 다른 409 「소유자가 최소 1명」을 냈다.
   */
  @Test
  void 같은_소유자를_동시에_두_번_제거하면_나중_요청은_404() throws Exception {
    Object r =
        race(
            () -> projectService.removeMember(alice, projectKey, bob),
            () -> {
              projectService.removeMember(alice, projectKey, bob);
              return "removed";
            });
    assertThat(r)
        .isInstanceOf(ProjectNotFoundException.class)
        .asInstanceOf(THROWABLE)
        .hasMessage(ProjectNotFoundException.MEMBER_NOT_FOUND_MESSAGE);
    assertThat(owners()).containsExactly(alice);
  }

  /** 같은 소유자를 거의 동시에 두 번 강등하면 나중 요청도 성공한다 — 이미 MEMBER 라 마지막 소유자 문제가 아니다(WP-1603). */
  @Test
  void 같은_소유자를_동시에_두_번_강등하면_나중_요청도_성공() throws Exception {
    Object r =
        race(
            () ->
                projectService.updateMemberRole(
                    alice, projectKey, bob, new UpdateMemberRoleRequest("MEMBER")),
            () -> {
              projectService.updateMemberRole(
                  alice, projectKey, bob, new UpdateMemberRoleRequest("MEMBER"));
              return "demoted";
            });
    assertThat(r).isEqualTo("demoted");
    assertThat(owners()).containsExactly(alice);
  }

  /** 소유자가 아닌 멤버를 동시에 두 번 제거해도 나중 요청은 404 — 0행 삭제로 조용히 성공해 담당 해제·알림을 되풀이하지 않는다(WP-1603). */
  @Test
  void 일반_멤버를_동시에_두_번_제거하면_나중_요청은_404() throws Exception {
    long carol = user("carol");
    projectService.addMember(alice, projectKey, new AddMemberRequest(carol, "MEMBER"));
    Object r =
        race(
            () -> projectService.removeMember(alice, projectKey, carol),
            () -> {
              projectService.removeMember(alice, projectKey, carol);
              return "removed";
            });
    assertThat(r)
        .isInstanceOf(ProjectNotFoundException.class)
        .asInstanceOf(THROWABLE)
        .hasMessage(ProjectNotFoundException.MEMBER_NOT_FOUND_MESSAGE);
  }

  /** 소유자 행 잠금을 기다리는 동안 권한을 잃은 bob 이 보낸 요청. */
  enum BobRequest {
    다른_멤버_제거,
    다른_멤버_역할_변경,
    자기를_다시_소유자로,
    스스로_나가기
  }

  /** 요청을 보낼 때는 소유자였어도, 기다리는 사이 내려왔으면 순차 호출과 같은 403 이고 아무것도 바뀌지 않는다(WP-3564). */
  @ParameterizedTest(name = "{0}")
  @EnumSource(BobRequest.class)
  void 기다리는_사이_소유자에서_내려온_사람의_요청은_403(BobRequest request) throws Exception {
    long carol = user("carol");
    projectService.addMember(alice, projectKey, new AddMemberRequest(carol, "MEMBER"));
    Object r =
        race(
            () ->
                projectService.updateMemberRole(
                    alice, projectKey, bob, new UpdateMemberRoleRequest("MEMBER")),
            () -> sendAsBob(request, carol));
    assertThat(r).isInstanceOf(ProjectAccessDeniedException.class);
    assertThat(roles())
        .containsExactlyInAnyOrderEntriesOf(Map.of(alice, "OWNER", bob, "MEMBER", carol, "MEMBER"));
  }

  /** 기다리는 사이 프로젝트에서 빠졌으면 볼 수 없는 프로젝트와 같은 404 이고, 다른 멤버는 그대로다(WP-3564). */
  @ParameterizedTest(name = "{0}")
  @EnumSource(
      value = BobRequest.class,
      names = {"다른_멤버_제거", "다른_멤버_역할_변경"})
  void 기다리는_사이_프로젝트에서_빠진_사람의_요청은_404(BobRequest request) throws Exception {
    long carol = user("carol");
    projectService.addMember(alice, projectKey, new AddMemberRequest(carol, "MEMBER"));
    Object r =
        race(
            () -> projectService.removeMember(alice, projectKey, bob),
            () -> sendAsBob(request, carol));
    assertThat(r).isInstanceOf(ProjectNotFoundException.class);
    assertThat(roles()).containsExactlyInAnyOrderEntriesOf(Map.of(alice, "OWNER", carol, "MEMBER"));
  }

  private Object sendAsBob(BobRequest request, long carol) {
    switch (request) {
      case 다른_멤버_제거 -> projectService.removeMember(bob, projectKey, carol);
      case 다른_멤버_역할_변경 ->
          projectService.updateMemberRole(
              bob, projectKey, carol, new UpdateMemberRoleRequest("OWNER"));
      case 자기를_다시_소유자로 ->
          projectService.updateMemberRole(
              bob, projectKey, bob, new UpdateMemberRoleRequest("OWNER"));
      case 스스로_나가기 -> projectService.removeMember(bob, projectKey, bob);
    }
    return "성공";
  }

  /** 프로젝트의 직접 멤버와 역할. */
  private Map<Long, String> roles() {
    return baseDsl
        .select(PROJECT_MEMBER.USER_ID, PROJECT_MEMBER.ROLE)
        .from(PROJECT_MEMBER)
        .where(PROJECT_MEMBER.PROJECT_ID.eq(projectId))
        .fetchMap(PROJECT_MEMBER.USER_ID, PROJECT_MEMBER.ROLE);
  }

  private List<Long> owners() {
    return baseDsl
        .select(PROJECT_MEMBER.USER_ID)
        .from(PROJECT_MEMBER)
        .where(PROJECT_MEMBER.PROJECT_ID.eq(projectId))
        .and(PROJECT_MEMBER.ROLE.eq("OWNER"))
        .fetch(PROJECT_MEMBER.USER_ID);
  }

  private long user(String prefix) {
    String s = UUID.randomUUID().toString().substring(0, 8);
    long id =
        baseDsl
            .insertInto(USER)
            .set(USER.USERNAME, prefix + "-" + s)
            .set(USER.PASSWORD, "pw")
            .set(USER.NAME, prefix)
            .set(USER.EMAIL, prefix + "-" + s + "@example.com")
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
