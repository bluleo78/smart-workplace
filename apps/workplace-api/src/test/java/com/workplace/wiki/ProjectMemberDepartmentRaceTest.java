package com.workplace.wiki;

import static com.workplace.jooq.Tables.AUDIT_LOG;
import static com.workplace.jooq.Tables.ISSUE;
import static com.workplace.jooq.Tables.ISSUE_ASSIGNEE;
import static com.workplace.jooq.Tables.PROJECT;
import static com.workplace.jooq.Tables.PROJECT_MEMBER;
import static com.workplace.jooq.Tables.PROJECT_MEMBER_GROUP;
import static com.workplace.jooq.Tables.USER;
import static com.workplace.jooq.Tables.USER_GROUP;
import static com.workplace.jooq.Tables.USER_GROUP_MEMBER;
import static com.workplace.jooq.Tables.USER_ROLE;
import static com.workplace.jooq.Tables.WIKI_PAGE_SHARE;
import static com.workplace.jooq.Tables.WIKI_SPACE;
import static com.workplace.support.TestFixtures.uniqueProjectKey;
import static org.assertj.core.api.Assertions.assertThat;
import static org.awaitility.Awaitility.await;

import com.workplace.global.org.Departments;
import com.workplace.global.tenant.TenantContext;
import com.workplace.issue.repository.IssueRepository;
import com.workplace.issue.support.IssueSeeds;
import com.workplace.project.dto.AddMemberRequest;
import com.workplace.project.dto.CreateProjectRequest;
import com.workplace.project.dto.UpdateMemberRoleRequest;
import com.workplace.project.exception.ProjectAccessDeniedException;
import com.workplace.project.service.ProjectMemberGroupService;
import com.workplace.project.service.ProjectService;
import com.workplace.support.IntegrationTestBase;
import com.workplace.support.ProjectDepartmentFixtures;
import com.workplace.support.RowLockWaits;
import com.workplace.support.TestFixtures;
import com.workplace.user.service.UserGroupService;
import com.workplace.wiki.dto.CreatePageRequest;
import com.workplace.wiki.dto.WikiPageShareRequest;
import com.workplace.wiki.service.ProjectNoteSpaceService;
import com.workplace.wiki.service.WikiPageService;
import com.workplace.wiki.service.WikiShareService;
import java.util.ArrayList;
import java.util.List;
import java.util.UUID;
import java.util.concurrent.Callable;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.Future;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicBoolean;
import java.util.concurrent.atomic.AtomicInteger;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.CsvSource;
import org.junit.jupiter.params.provider.EnumSource;
import org.junit.jupiter.params.provider.ValueSource;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.transaction.support.TransactionSynchronization;
import org.springframework.transaction.support.TransactionSynchronizationManager;
import org.springframework.transaction.support.TransactionTemplate;

/**
 * 프로젝트에서 빼기(멤버 제거·부서 제거)와 조직도 부서 이탈이 겹쳐도 빠진 사람의 담당이 남지 않는다(WP-3564). 두 변경이 서로의 커밋 전 상태를 보고 둘 다 「아직
 * 멤버」로 판정하지 않게 빼는 쪽이 조직도 공유 락을 맨 먼저 잡는지 확인한다.
 *
 * <p>같은 프로젝트의 빼기 두 건이 겹쳐도 담당이 남지 않는다 — 빼는 쪽은 소유자 행도 잠가 서로 줄 선다.
 *
 * <p>노트 공유는 고치기 전에도 남지 않았다 — 공유 테스트는 되돌림 방지다. 까닭은 {@code
 * WikiShareLifecycle#revokeSharesOfCreatorsWithoutEdit} 주석에 있다.
 */
class ProjectMemberDepartmentRaceTest extends IntegrationTestBase {

  @Autowired ProjectService projectService;
  @Autowired ProjectMemberGroupService memberGroups;
  @Autowired UserGroupService userGroups;
  @Autowired ProjectNoteSpaceService noteSpaces;
  @Autowired WikiPageService pageService;
  @Autowired WikiShareService shareService;
  @Autowired IssueRepository issueRepository;

  private final List<Long> users = new ArrayList<>();
  private final List<Long> departments = new ArrayList<>();
  private final List<Long> projects = new ArrayList<>();

  /** 프로젝트 소유자이자 조직도를 바꾸는 관리자. */
  private long owner;

  /** 노트를 공유한 사람 — 직접 멤버나 부서로 편집자다. */
  private long person;

  /** person 이 떠나는 부서. */
  private long leaving;

  /** 거두는 대상이거나 person 의 편집 권한을 남기는 다른 부서. */
  private long other;

  private String key;
  private long projectId;
  private long pageId;

  @BeforeEach
  void seed() {
    TenantContext.set(1L);
    owner = user();
    TestFixtures.grantRole(baseDsl, owner, "ADMIN");
    person = user();
    leaving = department("이탈부서");
    other = department("다른부서");
    join(leaving, person);
    key = uniqueProjectKey("D");
    projectId =
        projectService
            .create(owner, new CreateProjectRequest(key, "겹침-" + UUID.randomUUID(), null))
            .id();
    projects.add(projectId);
    long spaceId = noteSpaces.get(owner, key).id();
    pageId = pageService.create(owner, spaceId, new CreatePageRequest(null, "원래 노트")).id();
  }

  @AfterEach
  void cleanup() {
    cleanupInTenant(
        1L,
        () -> {
          // 이슈는 프로젝트 삭제에 딸려 지워지지 않는다(담당·이력은 이슈에 딸려 지워진다).
          baseDsl.deleteFrom(ISSUE).where(ISSUE.PROJECT_ID.in(projects)).execute();
          baseDsl.deleteFrom(PROJECT).where(PROJECT.ID.in(projects)).execute();
          baseDsl.deleteFrom(WIKI_SPACE).where(WIKI_SPACE.OWNER_ID.in(users)).execute();
          baseDsl
              .deleteFrom(USER_GROUP_MEMBER)
              .where(USER_GROUP_MEMBER.GROUP_ID.in(departments))
              .execute();
          baseDsl.deleteFrom(USER_GROUP).where(USER_GROUP.ID.in(departments)).execute();
          baseDsl.deleteFrom(AUDIT_LOG).where(AUDIT_LOG.USER_ID.in(users)).execute();
        });
    baseDsl.deleteFrom(USER_ROLE).where(USER_ROLE.USER_ID.in(users)).execute();
    baseDsl.deleteFrom(USER).where(USER.ID.in(users)).execute();
    TenantContext.clear();
  }

  /** 프로젝트 멤버를 거두는 변경 네 가지. */
  enum Revoke {
    멤버_제거,
    보기로_낮추기,
    부서_제거,
    부서를_보기로
  }

  /**
   * 되돌림 방지 — 검출력에 한계가 있다. 공유를 지키는 겹(조직도 락·공유 행 잠금 순서·프로젝트 락) 가운데 하나만 빠지면 이 테스트는 잡지 못한다. 보기로 낮추기는 직접
   * VIEWER 행이 이겨 부서와 무관하게 해제되므로 경합을 잡는 용도가 아니라 결과를 고정하는 용도다.
   */
  @ParameterizedTest(name = "{0} 프로젝트가_먼저={1}")
  @CsvSource({
    "멤버_제거, true",
    "멤버_제거, false",
    "보기로_낮추기, true",
    "보기로_낮추기, false",
    "부서_제거, true",
    "부서_제거, false",
    "부서를_보기로, true",
    "부서를_보기로, false"
  })
  void 거두는_변경과_부서_이탈이_겹쳐도_공유가_남지_않는다(Revoke revoke, boolean projectFirst) throws Exception {
    prepare(revoke);
    share();

    Object result = overlap(revoke, projectFirst);

    assertThat(result).isNotInstanceOf(Exception.class);
    assertThat(shareCount()).isZero();
  }

  @ParameterizedTest(name = "프로젝트가_먼저={0}")
  @ValueSource(booleans = {true, false})
  void 다른_부서로_여전히_편집자면_공유가_남는다(boolean projectFirst) throws Exception {
    prepare(Revoke.멤버_제거);
    join(other, person);
    memberGroups.add(owner, key, other, "MEMBER");
    share();

    Object result = overlap(Revoke.멤버_제거, projectFirst);

    assertThat(result).isNotInstanceOf(Exception.class);
    assertThat(shareCount()).isEqualTo(1);
  }

  @ParameterizedTest(name = "{0}")
  @EnumSource(
      value = Revoke.class,
      names = {"멤버_제거", "부서_제거"})
  void 거두는_변경은_소유자_행과_프로젝트_락보다_조직도_락을_먼저_기다린다(Revoke revoke) throws Exception {
    prepare(revoke);
    AtomicBoolean free = new AtomicBoolean();

    Object result =
        raceAgainstTreeLock(
            () -> revoke(revoke, owner),
            () ->
                free.set(
                    RowLockWaits.canAdvisoryLock(14801, projectId)
                        && RowLockWaits.canLock(
                            "select 1 from project_member where project_id = ? and user_id = ?"
                                + " for update nowait",
                            projectId,
                            owner)));

    assertThat(free).isTrue();
    assertThat(result).isNotInstanceOf(Exception.class);
  }

  @ParameterizedTest(name = "{0}")
  @EnumSource(
      value = Revoke.class,
      names = {"멤버_제거", "부서_제거"})
  void 소유자가_아니면_조직도_변경을_기다리지_않고_거절된다(Revoke revoke) throws Exception {
    prepare(revoke);
    long member = user();
    projectService.addMember(owner, key, new AddMemberRequest(member, "MEMBER"));

    Object result =
        RowLockWaits.whileHolding(
            txManager, 1L, () -> Departments.lockTree(baseDsl, 1L), () -> revoke(revoke, member));

    assertThat(result).isInstanceOf(ProjectAccessDeniedException.class);
  }

  @ParameterizedTest(name = "{0}")
  @EnumSource(
      value = Revoke.class,
      names = {"멤버_제거", "부서_제거"})
  void 기다리는_사이_소유자가_아니게_되면_거절된다(Revoke revoke) throws Exception {
    prepare(revoke);
    long second = user();
    projectService.addMember(owner, key, new AddMemberRequest(second, "OWNER"));
    List<String> before = membership();

    Object result =
        RowLockWaits.race(
            txManager,
            1L,
            () -> {
              Departments.lockTree(baseDsl, 1L);
              baseDsl
                  .update(PROJECT_MEMBER)
                  .set(PROJECT_MEMBER.ROLE, "MEMBER")
                  .where(PROJECT_MEMBER.PROJECT_ID.eq(projectId))
                  .and(PROJECT_MEMBER.USER_ID.eq(second))
                  .execute();
            },
            () -> revoke(revoke, second));

    assertThat(result).isInstanceOf(ProjectAccessDeniedException.class);
    // 바뀐 것은 호출자의 역할 하나뿐이다.
    assertThat(membership())
        .containsExactlyInAnyOrderElementsOf(
            before.stream()
                .map(row -> row.replace(second + ":OWNER", second + ":MEMBER"))
                .toList());
  }

  @Test
  void 멤버와_부서_추가는_조직도_변경을_기다리지_않는다() throws Exception {
    long member = user();

    Object result =
        RowLockWaits.whileHolding(
            txManager,
            1L,
            () -> Departments.lockTree(baseDsl, 1L),
            () -> {
              projectService.addMember(owner, key, new AddMemberRequest(member, "MEMBER"));
              memberGroups.add(owner, key, other, "MEMBER");
              return "추가";
            });

    assertThat(result).isEqualTo("추가");
  }

  @ParameterizedTest(name = "{0} 프로젝트가_먼저={1}")
  @CsvSource({"멤버_제거, true", "멤버_제거, false", "부서_제거, true", "부서_제거, false"})
  void 거두는_변경과_부서_이탈이_겹쳐도_담당이_남지_않는다(Revoke revoke, boolean projectFirst) throws Exception {
    prepare(revoke);
    long issueId = assignedIssue();

    Object result = overlap(revoke, projectFirst);

    assertThat(result).isNotInstanceOf(Exception.class);
    assertThat(assigneeCount(issueId)).isZero();
  }

  /** 같은 프로젝트의 빼기 두 건이 겹치는 모양. */
  enum Removals {
    멤버_제거_먼저_부서_제거,
    부서_제거_먼저_멤버_제거,
    두_부서_각각_제거
  }

  /** 두 빼기가 서로의 커밋 전 상태를 보면 둘 다 「다른 경로로 아직 멤버」로 판정해 담당이 남는다(WP-3564). */
  @ParameterizedTest(name = "{0}")
  @EnumSource(Removals.class)
  void 빼기끼리_겹쳐도_담당이_남지_않는다(Removals removals) throws Exception {
    // 두 부서 경우는 직접 행 없이 두 부서로만, 나머지는 직접 MEMBER 이면서 leaving 부서로 멤버다.
    prepare(removals == Removals.두_부서_각각_제거 ? Revoke.부서_제거 : Revoke.멤버_제거);
    long issueId = assignedIssue();
    Runnable member = () -> projectService.removeMember(owner, key, person);
    Runnable leavingGroup = () -> memberGroups.remove(owner, key, leaving);
    Runnable otherGroup = () -> memberGroups.remove(owner, key, other);
    List<Runnable> inOrder =
        switch (removals) {
          case 멤버_제거_먼저_부서_제거 -> List.of(member, leavingGroup);
          case 부서_제거_먼저_멤버_제거 -> List.of(leavingGroup, member);
          case 두_부서_각각_제거 -> List.of(leavingGroup, otherGroup);
        };

    Object result =
        RowLockWaits.race(
            txManager,
            1L,
            inOrder.get(0),
            () -> {
              inOrder.get(1).run();
              return "뺌";
            });

    assertThat(result).isNotInstanceOf(Exception.class);
    assertThat(assigneeCount(issueId)).isZero();
  }

  /**
   * 거두는 변경에 맞는 멤버 구성을 만든다. 직접 멤버를 거두는 둘은 person 이 직접 MEMBER 이면서 leaving 부서로도 편집자고, 부서를 거두는 둘은 직접 행
   * 없이 leaving·other 두 부서로만 편집자다(거두는 대상은 other).
   */
  private void prepare(Revoke revoke) {
    switch (revoke) {
      case 멤버_제거, 보기로_낮추기 ->
          projectService.addMember(owner, key, new AddMemberRequest(person, "MEMBER"));
      case 부서_제거, 부서를_보기로 -> {
        join(other, person);
        memberGroups.add(owner, key, other, "MEMBER");
      }
    }
    memberGroups.add(owner, key, leaving, "MEMBER");
  }

  private Object revoke(Revoke revoke, long callerId) {
    switch (revoke) {
      case 멤버_제거 -> projectService.removeMember(callerId, key, person);
      case 보기로_낮추기 ->
          projectService.updateMemberRole(
              callerId, key, person, new UpdateMemberRoleRequest("VIEWER"));
      case 부서_제거 -> memberGroups.remove(callerId, key, other);
      case 부서를_보기로 -> memberGroups.changeRole(callerId, key, other, "VIEWER");
    }
    return "거둠";
  }

  private Object leave() {
    userGroups.removeMember(owner, leaving, "MEMBER", person);
    return "떠남";
  }

  /** 거두는 변경과 부서 이탈을 겹친다 — 앞선 쪽을 커밋 전에 멈추고 뒤쪽을 보낸다. 뒤쪽의 결과를 돌려준다. */
  private Object overlap(Revoke revoke, boolean projectFirst) throws Exception {
    return projectFirst
        ? RowLockWaits.race(txManager, 1L, () -> revoke(revoke, owner), this::leave)
        : afterLeaveCleanup(() -> revoke(revoke, owner));
  }

  /**
   * 부서 이탈이 커밋 직전 정리까지 마치고 커밋만 남긴 순간에 요청을 보낸다. {@link RowLockWaits#race} 는 커밋 직전 리스너가 돌기 전에 멈춰, 풀린
   * 뒤의 정리가 요청의 커밋을 보고 바로잡아 버리므로 결함이 나타나지 않는다 — 그래서 리스너들 뒤에 등록한 동기화에서 멈춘다. 요청이 잠금에 막히거나(고친 뒤)
   * 끝나면(고치기 전) 이탈을 커밋시킨다.
   */
  private Object afterLeaveCleanup(Callable<Object> request) throws Exception {
    CountDownLatch cleaned = new CountDownLatch(1);
    CountDownLatch commit = new CountDownLatch(1);
    ExecutorService pool = Executors.newFixedThreadPool(2);
    try {
      Future<Object> leave =
          pool.submit(
              () ->
                  RowLockWaits.resultAs(
                      1L,
                      () ->
                          new TransactionTemplate(txManager)
                              .execute(
                                  status -> {
                                    Object left = leave();
                                    // 이탈이 등록한 커밋 직전 리스너보다 뒤에 돈다(등록 순).
                                    TransactionSynchronizationManager.registerSynchronization(
                                        new TransactionSynchronization() {
                                          @Override
                                          public void beforeCommit(boolean readOnly) {
                                            cleaned.countDown();
                                            RowLockWaits.awaitQuietly(commit);
                                          }
                                        });
                                    return left;
                                  })));
      assertThat(cleaned.await(30, TimeUnit.SECONDS)).isTrue();
      // 요청을 트랜잭션 안에서 돌려 그 세션의 pid 를 받는다 — DB 전체의 대기를 보면 남의 대기에 속는다.
      AtomicInteger pid = new AtomicInteger();
      Future<Object> second =
          pool.submit(
              () ->
                  RowLockWaits.resultAs(
                      1L,
                      () ->
                          new TransactionTemplate(txManager)
                              .execute(
                                  status -> {
                                    pid.set(
                                        baseDsl
                                            .fetchOne("SELECT pg_backend_pid()")
                                            .get(0, Integer.class));
                                    try {
                                      return request.call();
                                    } catch (RuntimeException e) {
                                      throw e;
                                    } catch (Exception e) {
                                      throw new IllegalStateException(e);
                                    }
                                  })));
      await()
          .atMost(10, TimeUnit.SECONDS)
          .until(() -> second.isDone() || RowLockWaits.isBlocked(pid.get()));
      commit.countDown();
      assertThat(leave.get(20, TimeUnit.SECONDS)).isEqualTo("떠남");
      return second.get(20, TimeUnit.SECONDS);
    } finally {
      commit.countDown();
      pool.shutdownNow();
      pool.awaitTermination(30, TimeUnit.SECONDS);
    }
  }

  /** 조직도 배타 락을 쥔 채 요청을 보내고, 요청이 그 락에 막힌 순간 {@code whileBlocked} 를 한 번 부른 뒤 놓는다. */
  private Object raceAgainstTreeLock(Callable<Object> request, Runnable whileBlocked)
      throws Exception {
    return RowLockWaits.race(
        txManager,
        1L,
        () -> Departments.lockTree(baseDsl, 1L),
        request,
        baseDsl,
        pid -> {
          if (!RowLockWaits.isBlocked(pid)) return false;
          whileBlocked.run();
          return true;
        },
        "조직도 락을 기다리지 않고 끝났다");
  }

  /** person 이 노트를 워크스페이스에 공유한다. */
  private void share() {
    shareService.save(
        person,
        pageId,
        new WikiPageShareRequest("WORKSPACE", "VIEW", false, null, null, null, null));
    assertThat(shareCount()).isEqualTo(1);
  }

  private int shareCount() {
    return callInTenant(
        1L, () -> baseDsl.fetchCount(WIKI_PAGE_SHARE, WIKI_PAGE_SHARE.PAGE_ID.eq(pageId)));
  }

  /** person 을 담당으로 둔 이슈 하나 — 담당 지정 검증을 거치지 않고 바로 심는다. */
  private long assignedIssue() {
    return callInTenant(
        1L,
        () -> {
          long issueId =
              IssueSeeds.insert(
                      issueRepository, baseDsl, projectId, 1, "담당 이슈", null, "MID", null, owner)
                  .id();
          TestFixtures.seedAssignees(baseDsl, owner, issueId, person);
          return issueId;
        });
  }

  /** 그 이슈에서 person 의 담당 행 수. */
  private int assigneeCount(long issueId) {
    return callInTenant(
        1L,
        () ->
            baseDsl.fetchCount(
                ISSUE_ASSIGNEE,
                ISSUE_ASSIGNEE.ISSUE_ID.eq(issueId).and(ISSUE_ASSIGNEE.USER_ID.eq(person))));
  }

  /** 프로젝트의 직접 멤버 행과 부서 행 — "종류:id:역할". */
  private List<String> membership() {
    return callInTenant(
        1L,
        () -> {
          List<String> rows = new ArrayList<>();
          baseDsl
              .selectFrom(PROJECT_MEMBER)
              .where(PROJECT_MEMBER.PROJECT_ID.eq(projectId))
              .forEach(r -> rows.add("사람:" + r.getUserId() + ":" + r.getRole()));
          baseDsl
              .selectFrom(PROJECT_MEMBER_GROUP)
              .where(PROJECT_MEMBER_GROUP.PROJECT_ID.eq(projectId))
              .forEach(r -> rows.add("부서:" + r.getGroupId() + ":" + r.getRole()));
          return rows;
        });
  }

  private long department(String name) {
    long id = callInTenant(1L, () -> ProjectDepartmentFixtures.department(baseDsl, name, null));
    departments.add(id);
    return id;
  }

  private void join(long department, long userId) {
    callInTenant(
        1L,
        () -> {
          ProjectDepartmentFixtures.addToDepartment(baseDsl, department, userId);
          return null;
        });
  }

  /** USER 역할과 테넌트#1 멤버십을 가진 사람 한 명. */
  private long user() {
    long id = TestFixtures.createHuman(baseDsl);
    grantUserRole(id);
    withMembership(id);
    users.add(id);
    return id;
  }
}
