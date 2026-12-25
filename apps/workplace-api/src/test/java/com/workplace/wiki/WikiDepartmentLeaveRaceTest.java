package com.workplace.wiki;

import static com.workplace.jooq.Tables.AUDIT_LOG;
import static com.workplace.jooq.Tables.PROJECT;
import static com.workplace.jooq.Tables.USER;
import static com.workplace.jooq.Tables.USER_GROUP;
import static com.workplace.jooq.Tables.USER_GROUP_MEMBER;
import static com.workplace.jooq.Tables.USER_ROLE;
import static com.workplace.jooq.Tables.WIKI_PAGE;
import static com.workplace.jooq.Tables.WIKI_PAGE_SHARE;
import static com.workplace.jooq.Tables.WIKI_SPACE;
import static com.workplace.support.TestFixtures.uniqueProjectKey;
import static org.assertj.core.api.Assertions.assertThat;

import com.workplace.global.org.Departments;
import com.workplace.global.tenant.TenantContext;
import com.workplace.project.dto.CreateProjectRequest;
import com.workplace.project.service.ProjectService;
import com.workplace.support.IntegrationTestBase;
import com.workplace.support.ProjectDepartmentFixtures;
import com.workplace.support.RowLockWaits;
import com.workplace.support.TestFixtures;
import com.workplace.user.dto.UpdateUserGroupRequest;
import com.workplace.user.service.UserGroupService;
import com.workplace.wiki.dto.CreatePageRequest;
import com.workplace.wiki.dto.MovePageRequest;
import com.workplace.wiki.dto.WikiPageDetail;
import com.workplace.wiki.dto.WikiPageShareRequest;
import com.workplace.wiki.dto.WikiPageShareResponse;
import com.workplace.wiki.dto.WikiProjectSpaceResponse;
import com.workplace.wiki.exception.WikiForbiddenException;
import com.workplace.wiki.exception.WikiSpaceNotFoundException;
import com.workplace.wiki.service.ProjectNoteSpaceService;
import com.workplace.wiki.service.WikiPageService;
import com.workplace.wiki.service.WikiShareService;
import com.workplace.wiki.service.WikiSpaceMemberGroupService;
import com.workplace.wiki.service.WikiSpaceService;
import java.sql.Connection;
import java.sql.PreparedStatement;
import java.sql.ResultSet;
import java.util.ArrayList;
import java.util.List;
import java.util.UUID;
import java.util.concurrent.Callable;
import java.util.concurrent.atomic.AtomicBoolean;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.EnumSource;
import org.junit.jupiter.params.provider.ValueSource;
import org.springframework.beans.factory.annotation.Autowired;

/**
 * 조직도에서 부서를 떠나는 변경(구성원 빼기·부서 옮기기·부서 삭제)과 겹친 노트 쓰기는 그 커밋을 기다린 뒤 바뀐 권한으로 판정한다(WP-3497).
 *
 * <p>스페이스에는 최상위 부서 A 만 편집자로 두고, 사람은 A 의 손자 부서 C 에만 속한다(A - B - C). 조직도 변경을 트랜잭션을 연 채(커밋 전) 멈춰 두고 노트
 * 요청을 보내 결정적으로 재현한다.
 */
class WikiDepartmentLeaveRaceTest extends IntegrationTestBase {

  @Autowired UserGroupService userGroups;
  @Autowired WikiSpaceService spaceService;
  @Autowired WikiSpaceMemberGroupService groupService;
  @Autowired WikiPageService pageService;
  @Autowired WikiShareService shareService;
  @Autowired ProjectService projectService;
  @Autowired ProjectNoteSpaceService noteSpaces;

  private final List<Long> users = new ArrayList<>();
  private final List<Long> departments = new ArrayList<>();
  private final List<Long> projects = new ArrayList<>();

  /** 스페이스 소유자이자 조직도를 바꾸는 관리자. */
  private long owner;

  /** 부서 C 의 구성원으로만 스페이스 편집자인 사람 — 겹친 요청을 보낸다. */
  private long deptEditor;

  private long spaceId;
  private long pageId;
  private long deptA;
  private long deptB;
  private long deptC;

  @BeforeEach
  void seed() {
    TenantContext.set(1L);
    owner = user();
    TestFixtures.grantRole(baseDsl, owner, "ADMIN");
    deptEditor = user();
    deptA = department("상위부서", null);
    deptB = department("중간부서", deptA);
    deptC = department("소속부서", deptB);
    join(deptC, deptEditor);
    spaceId = teamSpace();
    groupService.add(owner, spaceId, deptA, "EDITOR");
    pageId = pageService.create(owner, spaceId, new CreatePageRequest(null, "원래 노트")).id();
  }

  @AfterEach
  void cleanup() {
    cleanupInTenant(
        1L,
        () -> {
          baseDsl.deleteFrom(PROJECT).where(PROJECT.ID.in(projects)).execute();
          // 테스트가 만든 팀 공간과 프로젝트 생성이 만든 노트 공간은 모두 소유자 것이다.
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

  /** 편집 권한(상위 부서 A)을 잃게 하는 조직도 변경. */
  enum Leave {
    구성원_빼기,
    다른_부서_밑으로_옮기기,
    최상위로_옮기기,
    상위_부서_옮기기,
    부서_삭제
  }

  @ParameterizedTest(name = "{0}")
  @EnumSource(Leave.class)
  void 부서를_떠나는_커밋과_겹친_공유_저장은_거절되고_공유가_남지_않는다(Leave leave) throws Exception {
    long other = department("다른부서", null);

    Object result = race(() -> leave(leave, other), () -> shareAs(deptEditor));

    assertThat(result).isInstanceOf(WikiSpaceNotFoundException.class);
    assertThat(shareCount()).isZero();
  }

  /** 공유 저장 밖의 노트 쓰기. */
  enum Write {
    만들기,
    옮기기,
    삭제,
    남의_공유_해제
  }

  @ParameterizedTest(name = "{0}")
  @EnumSource(Write.class)
  void 구성원_빼기와_겹친_노트_쓰기는_거절된다(Write write) throws Exception {
    long parentId = pageService.create(owner, spaceId, new CreatePageRequest(null, "새 부모")).id();
    shareAs(owner);

    Object result = race(this::removeFromDepartment, () -> write(write, parentId));

    assertThat(result).isInstanceOf(WikiSpaceNotFoundException.class);
    assertThat(pageCount()).isEqualTo(2);
    assertThat(parentOfPage()).isNull();
    assertThat(shareCount()).isEqualTo(1);
  }

  @ParameterizedTest(name = "{0}")
  @EnumSource(Leave.class)
  void 공유_저장이_먼저면_부서를_떠나는_변경이_기다렸다가_그_공유를_해제한다(Leave leave) throws Exception {
    long other = department("다른부서", null);

    Object result =
        race(
            () -> shareAs(deptEditor),
            () -> {
              leave(leave, other);
              return "떠남";
            });

    assertThat(result).isEqualTo("떠남");
    assertThat(shareCount()).isZero();
  }

  @Test
  void 구성원_빼기가_롤백되면_겹친_공유가_저장된다() throws Exception {
    Object result =
        RowLockWaits.raceRollingBack(
            txManager, 1L, this::removeFromDepartment, () -> shareAs(deptEditor));

    assertThat(result).isInstanceOf(WikiPageShareResponse.class);
    assertThat(shareCount()).isEqualTo(1);
  }

  @Test
  void 다른_부서로도_편집자면_겹친_공유가_저장된다() throws Exception {
    long deptD = department("겸직부서", null);
    join(deptD, deptEditor);
    groupService.add(owner, spaceId, deptD, "EDITOR");

    Object result = race(this::removeFromDepartment, () -> shareAs(deptEditor));

    assertThat(result).isInstanceOf(WikiPageShareResponse.class);
    assertThat(shareCount()).isEqualTo(1);
  }

  @Test
  void 서로_다른_스페이스의_노트_만들기는_기다리지_않는다() throws Exception {
    long otherSpace = teamSpace();

    Object result =
        RowLockWaits.whileHolding(
            txManager,
            1L,
            () -> pageService.create(owner, spaceId, new CreatePageRequest(null, "이쪽 노트")),
            () -> pageService.create(owner, otherSpace, new CreatePageRequest(null, "저쪽 노트")));

    assertThat(result).isInstanceOf(WikiPageDetail.class);
  }

  @Test
  void 보기_전용인_사람은_조직도_변경을_기다리지_않고_거절된다() throws Exception {
    long viewer = user();
    spaceService.addMember(owner, spaceId, viewer, "VIEWER");

    Object result =
        RowLockWaits.whileHolding(txManager, 1L, this::removeFromDepartment, () -> shareAs(viewer));

    assertThat(result).isInstanceOf(WikiForbiddenException.class);
    assertThat(shareCount()).isZero();
  }

  /** 조직도 락을 기다리는 동안 스페이스 트리 락을 쥐지 않는다 — 노트 쓰기의 잠금 순서(조직도 → 스페이스)를 지킨다. */
  @ParameterizedTest(name = "{0}")
  @ValueSource(booleans = {true, false})
  void 노트_쓰기는_스페이스_트리_락보다_조직도_락을_먼저_기다린다(boolean share) throws Exception {
    AtomicBoolean free = new AtomicBoolean();

    Object result =
        raceAgainstTreeLock(
            () -> share ? shareAs(deptEditor) : write(Write.만들기, pageId),
            () -> free.set(canAdvisoryLock(758, spaceId)));

    assertThat(free).isTrue();
    assertThat(result).isInstanceOf(share ? WikiPageShareResponse.class : WikiPageDetail.class);
  }

  /**
   * 조직도 변경은 배타 락을 쥔 채 커밋 직전에 프로젝트 멤버를 맞추며 프로젝트 락을 기다린다 — 연결이 프로젝트 락이나 트리 락을 쥔 채 조직도 락을 기다리면 교착한다.
   */
  @Test
  void 프로젝트_공간_연결은_프로젝트_락보다_조직도_락을_먼저_기다린다() throws Exception {
    String key = uniqueProjectKey("O");
    long projectId =
        projectService
            .create(owner, new CreateProjectRequest(key, "조직연결-" + UUID.randomUUID(), null))
            .id();
    projects.add(projectId);
    long targetId = teamSpace();
    AtomicBoolean free = new AtomicBoolean();

    Object result =
        // 프로젝트 락(ProjectNoteSpaceRepository)과 대상 공간의 트리 락(758).
        raceAgainstTreeLock(
            () -> noteSpaces.link(owner, key, targetId),
            () -> free.set(canAdvisoryLock(14801, projectId) && canAdvisoryLock(758, targetId)));

    assertThat(free).isTrue();
    assertThat(result).isInstanceOf(WikiProjectSpaceResponse.class);
  }

  /** 그 advisory lock 을 지금 바로 잡을 수 있는가 — 풀 밖 연결로 잡아 보고 롤백해 놓는다. */
  private static boolean canAdvisoryLock(int classId, long id) {
    try (Connection c = RowLockWaits.ownerConnection();
        PreparedStatement ps = c.prepareStatement("select pg_try_advisory_xact_lock(?, ?)")) {
      c.setAutoCommit(false);
      ps.setInt(1, classId);
      ps.setInt(2, (int) id);
      try (ResultSet rs = ps.executeQuery()) {
        boolean locked = rs.next() && rs.getBoolean(1);
        c.rollback();
        return locked;
      }
    } catch (Exception e) {
      throw new IllegalStateException(e);
    }
  }

  private void leave(Leave leave, long otherDepartment) {
    switch (leave) {
      case 구성원_빼기 -> removeFromDepartment();
      case 다른_부서_밑으로_옮기기 ->
          userGroups.update(
              owner,
              deptC,
              new UpdateUserGroupRequest(null, otherDepartment, null, null, null, null));
      case 최상위로_옮기기 -> moveToRoot(deptC);
      case 상위_부서_옮기기 -> moveToRoot(deptB);
      case 부서_삭제 -> userGroups.delete(owner, deptC, null);
    }
  }

  private void moveToRoot(long department) {
    userGroups.update(
        owner, department, new UpdateUserGroupRequest(null, null, true, null, null, null));
  }

  private void removeFromDepartment() {
    userGroups.removeMember(owner, deptC, "MEMBER", deptEditor);
  }

  private Object write(Write write, long parentId) {
    return switch (write) {
      case 만들기 -> pageService.create(deptEditor, spaceId, new CreatePageRequest(null, "새 노트"));
      case 옮기기 -> {
        pageService.move(deptEditor, pageId, new MovePageRequest(parentId, 0));
        yield "옮김";
      }
      case 삭제 -> {
        pageService.delete(deptEditor, pageId);
        yield "삭제됨";
      }
      case 남의_공유_해제 -> {
        shareService.revoke(deptEditor, pageId);
        yield "해제됨";
      }
    };
  }

  /** 대상 노트를 워크스페이스에 공유한다. */
  private Object shareAs(long callerId) {
    return shareService.save(
        callerId,
        pageId,
        new WikiPageShareRequest("WORKSPACE", "VIEW", false, null, null, null, null));
  }

  private int shareCount() {
    return callInTenant(
        1L, () -> baseDsl.fetchCount(WIKI_PAGE_SHARE, WIKI_PAGE_SHARE.PAGE_ID.eq(pageId)));
  }

  private int pageCount() {
    return callInTenant(1L, () -> baseDsl.fetchCount(WIKI_PAGE, WIKI_PAGE.SPACE_ID.eq(spaceId)));
  }

  private Long parentOfPage() {
    return callInTenant(
        1L,
        () ->
            baseDsl
                .select(WIKI_PAGE.PARENT_ID)
                .from(WIKI_PAGE)
                .where(WIKI_PAGE.ID.eq(pageId))
                .fetchSingle(WIKI_PAGE.PARENT_ID));
  }

  private long teamSpace() {
    return spaceService.createTeamSpace(owner, "이탈경합-" + UUID.randomUUID()).id();
  }

  private long department(String name, Long parentId) {
    long id = callInTenant(1L, () -> ProjectDepartmentFixtures.department(baseDsl, name, parentId));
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

  private Object race(Runnable first, Callable<Object> second) throws Exception {
    return RowLockWaits.race(txManager, 1L, first, second);
  }
}
