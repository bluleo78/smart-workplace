package com.workplace.wiki;

import static com.workplace.jooq.Tables.AUDIT_LOG;
import static com.workplace.jooq.Tables.USER;
import static com.workplace.jooq.Tables.USER_GROUP;
import static com.workplace.jooq.Tables.USER_GROUP_MEMBER;
import static com.workplace.jooq.Tables.USER_ROLE;
import static com.workplace.jooq.Tables.WIKI_PAGE_SHARE;
import static com.workplace.jooq.Tables.WIKI_SPACE;
import static com.workplace.jooq.Tables.WIKI_SPACE_MEMBER;
import static org.assertj.core.api.Assertions.assertThat;

import com.workplace.global.tenant.TenantContext;
import com.workplace.support.IntegrationTestBase;
import com.workplace.support.ProjectDepartmentFixtures;
import com.workplace.support.RowLockWaits;
import com.workplace.support.TestFixtures;
import com.workplace.user.service.UserGroupService;
import com.workplace.wiki.dto.CreatePageRequest;
import com.workplace.wiki.dto.WikiPageShareRequest;
import com.workplace.wiki.exception.WikiForbiddenException;
import com.workplace.wiki.exception.WikiSpaceNotFoundException;
import com.workplace.wiki.repository.WikiSpaceMemberGroupRepository;
import com.workplace.wiki.repository.WikiSpaceMemberRepository;
import com.workplace.wiki.repository.WikiSpaceRepository;
import com.workplace.wiki.service.WikiPageService;
import com.workplace.wiki.service.WikiShareService;
import com.workplace.wiki.service.WikiSpaceMemberGroupService;
import com.workplace.wiki.service.WikiSpaceService;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import java.util.concurrent.Callable;
import java.util.stream.Stream;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.Arguments;
import org.junit.jupiter.params.provider.EnumSource;
import org.junit.jupiter.params.provider.MethodSource;
import org.junit.jupiter.params.provider.ValueSource;
import org.springframework.beans.factory.annotation.Autowired;

/**
 * 서로 겹친 공간 멤버·부서 행 변경(WP-3512) — 편집 경로가 둘(직접 멤버·부서)인 사람을 두 변경이 하나씩 거둬도, 나중 변경이 앞 변경의 커밋을 보고 판정해 그
 * 사람이 만든 공유가 남지 않는다.
 *
 * <p>앞 변경을 트랜잭션을 연 채(커밋 전) 멈춰 두고 뒤 변경을 보내 결정적으로 재현한다.
 */
class WikiMemberChangeRaceTest extends IntegrationTestBase {

  @Autowired WikiSpaceRepository spaceRepository;
  @Autowired WikiSpaceMemberRepository memberRepository;
  @Autowired WikiSpaceMemberGroupRepository groupRepository;
  @Autowired UserGroupService userGroups;
  @Autowired WikiSpaceService spaceService;
  @Autowired WikiSpaceMemberGroupService groupService;
  @Autowired WikiPageService pageService;
  @Autowired WikiShareService shareService;

  private final List<Long> users = new ArrayList<>();
  private final List<Long> departments = new ArrayList<>();

  /** 스페이스 소유자이자 조직도를 바꾸는 관리자. */
  private long owner;

  /** 직접 멤버이자 부서 A 의 구성원으로 편집자이고, 공유를 만들어 둔 사람. */
  private long editor;

  private long deptA;
  private long spaceId;
  private long pageId;

  @BeforeEach
  void seed() {
    TenantContext.set(1L);
    owner = user();
    TestFixtures.grantRole(baseDsl, owner, "ADMIN");
    editor = user();
    deptA = department("변경부서A");
    join(deptA, editor);
    spaceId = teamSpace();
    spaceService.addMember(owner, spaceId, editor, "EDITOR");
    groupService.add(owner, spaceId, deptA, "EDITOR");
    pageId = pageService.create(owner, spaceId, new CreatePageRequest(null, "원래 노트")).id();
    shareService.save(
        editor,
        pageId,
        new WikiPageShareRequest("WORKSPACE", "VIEW", false, null, null, null, null));
  }

  @AfterEach
  void cleanup() {
    cleanupInTenant(
        1L,
        () -> {
          // 테스트가 만든 팀 공간은 모두 시드한 사람의 것이다.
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

  /** 직접 멤버 행으로 얻은 편집 권한을 거두는 변경. */
  enum Direct {
    제거,
    강등,
    추가로_강등
  }

  /** 부서 A 로 얻은 편집 권한을 거두는 변경. */
  enum Department {
    부서에서_빼기,
    부서_행_제거,
    부서_행_강등,
    부서_행_추가로_강등
  }

  static Stream<Arguments> combinations() {
    return Arrays.stream(Direct.values())
        .flatMap(
            direct ->
                Arrays.stream(Department.values())
                    .map(department -> Arguments.of(direct, department)));
  }

  @ParameterizedTest(name = "{0} → {1}")
  @MethodSource("combinations")
  void 직접_변경이_먼저여도_공유가_남지_않는다(Direct direct, Department department) throws Exception {
    Object result = race(() -> apply(direct), () -> done(() -> apply(department)));

    assertThat(result).isEqualTo("바뀜");
    assertThat(shareCount()).isZero();
  }

  @ParameterizedTest(name = "{0} ← {1}")
  @MethodSource("combinations")
  void 부서_쪽_변경이_먼저여도_공유가_남지_않는다(Direct direct, Department department) throws Exception {
    Object result = race(() -> apply(department), () -> done(() -> apply(direct)));

    assertThat(result).isEqualTo("바뀜");
    assertThat(shareCount()).isZero();
  }

  @ParameterizedTest(name = "부서 행 제거가 먼저: {0}")
  @ValueSource(booleans = {true, false})
  void 다른_부서에서_빠지는_변경과_부서_행_제거가_겹쳐도_공유가_남지_않는다(boolean rowFirst) throws Exception {
    // 직접 행을 없애고 두 부서로만 편집자로 만든다 — 부서 A 가 남아 있어 공유는 그대로다.
    spaceService.removeMember(owner, spaceId, editor);
    long deptB = department("변경부서B");
    join(deptB, editor);
    groupService.add(owner, spaceId, deptB, "EDITOR");
    assertThat(shareCount()).isEqualTo(1);
    Runnable removeRow = () -> groupService.remove(owner, spaceId, deptA);
    Runnable leave = () -> userGroups.removeMember(owner, deptB, "MEMBER", editor);

    Object result =
        rowFirst ? race(removeRow, () -> done(leave)) : race(leave, () -> done(removeRow));

    assertThat(result).isEqualTo("바뀜");
    assertThat(shareCount()).isZero();
  }

  @Test
  void 앞선_변경이_롤백되면_공유가_남는다() throws Exception {
    Object result =
        RowLockWaits.raceRollingBack(
            txManager, 1L, () -> apply(Department.부서에서_빼기), () -> done(() -> apply(Direct.제거)));

    assertThat(result).isEqualTo("바뀜");
    assertThat(shareCount()).isEqualTo(1);
  }

  @Test
  void 한쪽_경로가_남아_있으면_공유를_두고_기다린다() throws Exception {
    long other = user();
    join(deptA, other);

    Object result =
        race(
            () -> userGroups.removeMember(owner, deptA, "MEMBER", other),
            () -> done(() -> apply(Direct.제거)));

    assertThat(result).isEqualTo("바뀜");
    assertThat(shareCount()).isEqualTo(1);
  }

  @Test
  void 기다리는_사이_소유자가_아니게_된_사람의_변경은_거절된다() throws Exception {
    long owner2 = user();
    spaceService.addMember(owner, spaceId, owner2, "OWNER");

    Object result =
        race(
            () -> spaceService.changeRole(owner, spaceId, owner2, "VIEWER"),
            () -> done(() -> spaceService.removeMember(owner2, spaceId, editor)));

    assertThat(result).isInstanceOf(WikiForbiddenException.class);
    assertThat(directRows(editor)).isEqualTo(1);
    assertThat(shareCount()).isEqualTo(1);
  }

  /** 막 소유자가 아니게 된 사람이 기다리던 공간 삭제를 끝까지 하지 못한다. */
  @ParameterizedTest(name = "강등: {0}")
  @ValueSource(booleans = {true, false})
  void 소유자의_강등_제거와_겹친_공간_삭제는_거절된다(boolean demote) throws Exception {
    long owner2 = user();
    spaceService.addMember(owner, spaceId, owner2, "OWNER");

    Object result =
        race(
            () -> {
              if (demote) spaceService.changeRole(owner, spaceId, owner2, "VIEWER");
              else spaceService.removeMember(owner, spaceId, owner2);
            },
            () -> done(() -> spaceService.deleteTeamSpace(owner2, spaceId)));

    assertThat(result)
        .isInstanceOf(demote ? WikiForbiddenException.class : WikiSpaceNotFoundException.class);
    assertThat(spaceCount()).isEqualTo(1);
    assertThat(shareCount()).isEqualTo(1);
  }

  /** 막 강등·제거된 소유자가 기다리던 이름 바꾸기를 끝까지 하지 못한다(WP-3571). */
  @ParameterizedTest(name = "강등: {0}")
  @ValueSource(booleans = {true, false})
  void 소유자의_강등_제거와_겹친_이름_바꾸기는_거절된다(boolean demote) throws Exception {
    long owner2 = user();
    spaceService.addMember(owner, spaceId, owner2, "OWNER");
    String before = spaceName();

    Object result =
        race(
            () -> {
              if (demote) spaceService.changeRole(owner, spaceId, owner2, "VIEWER");
              else spaceService.removeMember(owner, spaceId, owner2);
            },
            () -> spaceService.renameTeamSpace(spaceId, owner2, "바뀐이름-" + UUID.randomUUID()));

    assertThat(result)
        .isInstanceOf(demote ? WikiForbiddenException.class : WikiSpaceNotFoundException.class);
    assertThat(spaceName()).isEqualTo(before);
  }

  /** 트리 락 없이 역할을 내리는 쪽(프로젝트 멤버 맞추기)과 공간 행에서 겹쳐도 막 강등된 소유자의 이름 바꾸기는 거절된다(WP-3571). */
  @Test
  void 공간_행을_기다리는_사이_강등되면_이름_바꾸기가_거절된다() throws Exception {
    long owner2 = user();
    spaceService.addMember(owner, spaceId, owner2, "OWNER");
    String before = spaceName();

    Object result =
        race(
            () -> {
              // 맞추기처럼 공간 행을 KEY SHARE 로만 쥐고 멤버 행을 바꾼다.
              spaceRepository.lockForKeyShare(spaceId);
              memberRepository.changeRole(spaceId, owner2, "VIEWER");
            },
            () -> spaceService.renameTeamSpace(spaceId, owner2, "바뀐이름-" + UUID.randomUUID()));

    assertThat(result).isInstanceOf(WikiForbiddenException.class);
    assertThat(spaceName()).isEqualTo(before);
  }

  /** 소유자만 할 수 있는 공간 삭제·멤버 변경. */
  enum OwnerChange {
    공간_삭제,
    사람_추가,
    사람_역할_변경,
    사람_제거,
    부서_추가,
    부서_역할_변경,
    부서_제거
  }

  /**
   * 트리 락 없이 역할을 내리는 쪽(프로젝트 멤버 맞추기 뒤 프로젝트 삭제로 연결까지 풀린 공간)과 공간 행에서 겹쳐도 막 강등된 소유자의 변경은 거절된다(WP-3571).
   */
  @ParameterizedTest(name = "{0}")
  @EnumSource(OwnerChange.class)
  void 공간_행을_기다리는_사이_강등되면_소유자만의_변경이_거절된다(OwnerChange change) throws Exception {
    long owner2 = user();
    spaceService.addMember(owner, spaceId, owner2, "OWNER");
    long newcomer = user();
    long deptB = department("변경부서B");

    Object result =
        race(
            () -> {
              // 실제 연결 풀기와 같은 갱신으로 공간 행을 쥐고, 맞추기처럼 멤버 행만 바꾼다.
              spaceRepository.setLinkedProject(spaceId, null);
              memberRepository.changeRole(spaceId, owner2, "VIEWER");
            },
            () -> done(() -> apply(change, owner2, newcomer, deptB)));

    assertThat(result).isInstanceOf(WikiForbiddenException.class);
    assertThat(spaceCount()).isEqualTo(1);
    assertThat(memberRoles())
        .containsExactlyInAnyOrderEntriesOf(
            Map.of(owner, "OWNER", editor, "EDITOR", owner2, "VIEWER"));
    assertThat(departmentRoles()).containsExactlyInAnyOrderEntriesOf(Map.of(deptA, "EDITOR"));
  }

  @Test
  void 공간_삭제가_먼저면_기다리던_멤버_변경은_없는_공간으로_끝난다() throws Exception {
    Object result =
        race(
            () -> spaceService.deleteTeamSpace(owner, spaceId), () -> done(() -> apply(Direct.제거)));

    assertThat(result).isInstanceOf(WikiSpaceNotFoundException.class);
    assertThat(spaceCount()).isZero();
  }

  @Test
  void 같은_공간을_동시에_지우면_나중_삭제는_없는_공간으로_끝난다() throws Exception {
    long owner2 = user();
    spaceService.addMember(owner, spaceId, owner2, "OWNER");

    Object result =
        race(
            () -> spaceService.deleteTeamSpace(owner, spaceId),
            () -> done(() -> spaceService.deleteTeamSpace(owner2, spaceId)));

    assertThat(result).isInstanceOf(WikiSpaceNotFoundException.class);
    assertThat(spaceCount()).isZero();
  }

  /** 공동 소유자의 삭제를 기다리던 이름 바꾸기는 교착 없이 없는 공간으로 끝난다(WP-3571). */
  @Test
  void 공간_삭제가_먼저면_기다리던_이름_바꾸기는_없는_공간으로_끝난다() throws Exception {
    long owner2 = user();
    spaceService.addMember(owner, spaceId, owner2, "OWNER");

    Object result =
        race(
            () -> spaceService.deleteTeamSpace(owner, spaceId),
            () -> spaceService.renameTeamSpace(spaceId, owner2, "바뀐이름-" + UUID.randomUUID()));

    assertThat(result).isInstanceOf(WikiSpaceNotFoundException.class);
    assertThat(spaceCount()).isZero();
  }

  /** 소유자가 아닌 사람의 이름 바꾸기는 락 대기열에 서지 않는다(WP-3571). */
  @Test
  void 소유자가_아니면_기다리지_않고_이름_바꾸기가_거절된다() throws Exception {
    Object result =
        RowLockWaits.whileHolding(
            txManager,
            1L,
            () -> apply(Department.부서에서_빼기),
            () -> spaceService.renameTeamSpace(spaceId, editor, "바뀐이름-" + UUID.randomUUID()));

    assertThat(result).isInstanceOf(WikiForbiddenException.class);
  }

  @Test
  void 소유자가_아니면_기다리지_않고_거절된다() throws Exception {
    Object result =
        RowLockWaits.whileHolding(
            txManager,
            1L,
            () -> apply(Department.부서에서_빼기),
            () -> done(() -> spaceService.removeMember(editor, spaceId, owner)));

    assertThat(result).isInstanceOf(WikiForbiddenException.class);
  }

  @Test
  void 서로_다른_스페이스의_멤버_변경은_기다리지_않는다() throws Exception {
    long otherSpace = teamSpace();
    spaceService.addMember(owner, otherSpace, editor, "EDITOR");

    Object result =
        RowLockWaits.whileHolding(
            txManager,
            1L,
            () -> apply(Direct.제거),
            () -> done(() -> spaceService.removeMember(owner, otherSpace, editor)));

    assertThat(result).isEqualTo("바뀜");
  }

  private void apply(Direct direct) {
    switch (direct) {
      case 제거 -> spaceService.removeMember(owner, spaceId, editor);
      case 강등 -> spaceService.changeRole(owner, spaceId, editor, "VIEWER");
      case 추가로_강등 -> spaceService.addMember(owner, spaceId, editor, "VIEWER");
    }
  }

  private void apply(Department department) {
    switch (department) {
      case 부서에서_빼기 -> userGroups.removeMember(owner, deptA, "MEMBER", editor);
      case 부서_행_제거 -> groupService.remove(owner, spaceId, deptA);
      case 부서_행_강등 -> groupService.changeRole(owner, spaceId, deptA, "VIEWER");
      case 부서_행_추가로_강등 -> groupService.add(owner, spaceId, deptA, "VIEWER");
    }
  }

  private void apply(OwnerChange change, long callerId, long newcomer, long newDepartment) {
    switch (change) {
      case 공간_삭제 -> spaceService.deleteTeamSpace(callerId, spaceId);
      case 사람_추가 -> spaceService.addMember(callerId, spaceId, newcomer, "EDITOR");
      case 사람_역할_변경 -> spaceService.changeRole(callerId, spaceId, editor, "VIEWER");
      case 사람_제거 -> spaceService.removeMember(callerId, spaceId, editor);
      case 부서_추가 -> groupService.add(callerId, spaceId, newDepartment, "EDITOR");
      case 부서_역할_변경 -> groupService.changeRole(callerId, spaceId, deptA, "VIEWER");
      case 부서_제거 -> groupService.remove(callerId, spaceId, deptA);
    }
  }

  /** 겹쳐 보내는 뒤 변경 — 성공하면 「바뀜」. */
  private static Object done(Runnable change) {
    change.run();
    return "바뀜";
  }

  private Object race(Runnable first, Callable<Object> second) throws Exception {
    return RowLockWaits.race(txManager, 1L, first, second);
  }

  private int shareCount() {
    return callInTenant(
        1L, () -> baseDsl.fetchCount(WIKI_PAGE_SHARE, WIKI_PAGE_SHARE.PAGE_ID.eq(pageId)));
  }

  private int spaceCount() {
    return callInTenant(1L, () -> baseDsl.fetchCount(WIKI_SPACE, WIKI_SPACE.ID.eq(spaceId)));
  }

  private String spaceName() {
    return callInTenant(1L, () -> spaceService.getSpace(owner, spaceId).name());
  }

  private Map<Long, String> memberRoles() {
    return callInTenant(1L, () -> memberRepository.findDirectRoles(spaceId));
  }

  private Map<Long, String> departmentRoles() {
    return callInTenant(1L, () -> groupRepository.findRoles(spaceId));
  }

  private int directRows(long userId) {
    return callInTenant(
        1L,
        () ->
            baseDsl.fetchCount(
                WIKI_SPACE_MEMBER,
                WIKI_SPACE_MEMBER.SPACE_ID.eq(spaceId).and(WIKI_SPACE_MEMBER.USER_ID.eq(userId))));
  }

  private long teamSpace() {
    return spaceService.createTeamSpace(owner, "변경경합-" + UUID.randomUUID()).id();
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
