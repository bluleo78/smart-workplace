package com.workplace.drive.service;

import static com.workplace.jooq.Tables.DRIVE_SPACE;
import static com.workplace.jooq.Tables.DRIVE_SPACE_MEMBER;
import static com.workplace.jooq.Tables.DRIVE_SPACE_MEMBER_GROUP;
import static org.assertj.core.api.Assertions.assertThat;

import com.workplace.drive.dto.DriveSpaceResponse;
import com.workplace.drive.exception.DriveForbiddenException;
import com.workplace.drive.exception.DriveSpaceNotFoundException;
import com.workplace.drive.repository.DriveSpaceMemberRepository;
import com.workplace.support.RowLockWaits;
import java.sql.Connection;
import java.sql.PreparedStatement;
import java.sql.ResultSet;
import java.util.ArrayList;
import java.util.List;
import java.util.concurrent.Callable;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.ValueSource;
import org.springframework.beans.factory.annotation.Autowired;

/** 소유자 전용 작업이 잠금을 기다리는 사이 호출자가 소유자에서 빠지는 경합(WP-3403). */
class DriveOwnerWaitPermissionRaceTest extends DrivePermissionRaceTestSupport {

  private static final String NEW_NAME = "새 이름";

  @Autowired DriveSpaceMemberRepository memberRepository;
  @Autowired DriveSpaceMemberGroupService groupService;

  /** 원본 공간의 두 번째 소유자 — 소유자 작업을 요청하는 사람. */
  private long coOwner;

  @BeforeEach
  void seedCoOwner() throws Exception {
    coOwner = user();
    spaceService.addMember(owner, source, coOwner, "OWNER");
    file(source, folder(source, null, "폴더"), "a.txt");
  }

  @Test
  @DisplayName("구조 잠금을 기다리는 사이 구성원에서 빠지면 삭제는 404")
  void deleteRejectedWhenRemovedWhileWaitingForTree() throws Exception {
    assertDeleteRejected(lockTree(), removeCoOwner(), DriveSpaceNotFoundException.class);
  }

  @Test
  @DisplayName("공간 행을 기다리는 사이 강등되면 삭제는 403")
  void deleteRejectedWhenDowngradedWhileWaitingForSpaceRow() throws Exception {
    assertDeleteRejected(
        () -> spaces.lockForUpdate(source), downgradeCoOwner(), DriveForbiddenException.class);
  }

  @Test
  @DisplayName("연쇄 삭제 직전에 소유자 제거가 커밋되면 삭제는 404")
  void deleteRejectedWhenRemovalCommitsJustBeforeCascade() throws Exception {
    // 잠금을 따로 쥐지 않는다 — 커밋 전의 소유자 제거 자체가 삭제를 기다리게 해야 한다.
    assertDeleteRejected(() -> {}, removeCoOwner(), DriveSpaceNotFoundException.class);
  }

  @Test
  @DisplayName("동시 삭제의 나중 요청은 404")
  void secondDeleteIsNotFound() throws Exception {
    Object result =
        whileRequestWaits(
            () -> {}, () -> spaceService.deleteTeamSpace(owner, source), deleteByCoOwner());

    assertThat(result).isInstanceOf(DriveSpaceNotFoundException.class);
    assertThat(spaceState()).isEmpty();
  }

  @Test
  @DisplayName("기다리는 사이 바뀐 것이 없으면 삭제한다")
  void deleteSucceedsWhenNothingChanged() throws Exception {
    assertThat(whileRequestWaits(lockTree(), () -> {}, deleteByCoOwner())).isEqualTo("done");
    assertThat(spaceState()).isEmpty();
  }

  @ParameterizedTest
  @ValueSource(strings = {"EDITOR", "OWNER"})
  @DisplayName("기다리는 사이 구성원에서 빠지면 멤버 추가는 404")
  void memberAddRejectedWhenRemoved(String role) throws Exception {
    assertOwnerWorkRejected(
        () -> {}, removeCoOwner(), addByCoOwner(role), DriveSpaceNotFoundException.class);
  }

  @ParameterizedTest
  @ValueSource(strings = {"EDITOR", "OWNER"})
  @DisplayName("기다리는 사이 강등되면 멤버 추가는 403")
  void memberAddRejectedWhenDowngraded(String role) throws Exception {
    assertOwnerWorkRejected(
        () -> {}, downgradeCoOwner(), addByCoOwner(role), DriveForbiddenException.class);
  }

  @ParameterizedTest
  @ValueSource(strings = {"OWNER", "VIEWER"})
  @DisplayName("기다리는 사이 구성원에서 빠지면 역할 변경은 404")
  void memberRoleChangeRejectedWhenRemoved(String role) throws Exception {
    assertOwnerWorkRejected(
        () -> {}, removeCoOwner(), changeByCoOwner(role), DriveSpaceNotFoundException.class);
  }

  @ParameterizedTest
  @ValueSource(strings = {"OWNER", "VIEWER"})
  @DisplayName("기다리는 사이 강등되면 역할 변경은 403")
  void memberRoleChangeRejectedWhenDowngraded(String role) throws Exception {
    assertOwnerWorkRejected(
        () -> {}, downgradeCoOwner(), changeByCoOwner(role), DriveForbiddenException.class);
  }

  @Test
  @DisplayName("기다리는 사이 구성원에서 빠지면 멤버 제거는 404")
  void memberRemoveRejectedWhenRemoved() throws Exception {
    assertOwnerWorkRejected(
        () -> {}, removeCoOwner(), removeByCoOwner(), DriveSpaceNotFoundException.class);
  }

  @Test
  @DisplayName("기다리는 사이 강등되면 멤버 제거는 403")
  void memberRemoveRejectedWhenDowngraded() throws Exception {
    assertOwnerWorkRejected(
        () -> {}, downgradeCoOwner(), removeByCoOwner(), DriveForbiddenException.class);
  }

  @Test
  @DisplayName("이름 잠금을 기다리는 사이 구성원에서 빠지면 이름 변경은 404")
  void renameRejectedWhenRemovedWhileWaitingForName() throws Exception {
    assertOwnerWorkRejected(
        lockNewName(), removeCoOwner(), renameByCoOwner(), DriveSpaceNotFoundException.class);
  }

  @Test
  @DisplayName("이름 잠금을 기다리는 사이 강등되면 이름 변경은 403")
  void renameRejectedWhenDowngradedWhileWaitingForName() throws Exception {
    assertOwnerWorkRejected(
        lockNewName(), downgradeCoOwner(), renameByCoOwner(), DriveForbiddenException.class);
  }

  @Test
  @DisplayName("이름 잠금 뒤에 소유자 제거가 커밋되면 이름 변경은 404")
  void renameRejectedWhenRemovalCommitsAfterNameLock() throws Exception {
    assertOwnerWorkRejected(
        () -> {}, removeCoOwner(), renameByCoOwner(), DriveSpaceNotFoundException.class);
  }

  @Test
  @DisplayName("다른 소유자가 있으면 스스로 강등하거나 빠질 수 있다")
  void ownerCanStepDownOrLeaveWhileAnotherOwnerRemains() {
    spaceService.changeRole(coOwner, source, coOwner, "EDITOR");
    assertThat(spaceState()).contains("member:" + coOwner + ":EDITOR");

    spaceService.changeRole(owner, source, coOwner, "OWNER");
    spaceService.removeMember(coOwner, source, coOwner);
    assertThat(spaceState()).noneMatch(r -> r.startsWith("member:" + coOwner + ":"));
  }

  @Test
  @DisplayName("소유자가 아니면 소유자 행이 잠겨 있어도 기다리지 않고 403")
  void nonOwnerRejectedWithoutWaiting() throws Exception {
    long newcomer = user();

    Object result =
        RowLockWaits.whileHolding(
            txManager,
            1L,
            () -> memberRepository.lockOwnerIds(source),
            done(() -> spaceService.addMember(editor, source, newcomer, "VIEWER")));

    assertThat(result).isInstanceOf(DriveForbiddenException.class);
  }

  @Test
  @DisplayName("진행 중인 쓰기의 공간 행 참조 잠금은 이름 변경을 막지 않는다")
  void renameDoesNotWaitForOngoingWrites() throws Exception {
    Object result =
        RowLockWaits.whileHolding(
            txManager,
            1L,
            () -> spaces.lockForReference(source),
            () -> spaceService.renameTeamSpace(owner, source, NEW_NAME));

    assertThat(result)
        .isInstanceOfSatisfying(
            DriveSpaceResponse.class, r -> assertThat(r.name()).isEqualTo(NEW_NAME));
  }

  @Test
  @DisplayName("멤버 추가는 소유자 행보다 공간 행을 먼저 잠근다")
  void memberAddLocksSpaceRowBeforeOwnerRows() throws Exception {
    long newcomer = user();

    assertSpaceRowLockedBeforeOwners(
        done(() -> spaceService.addMember(owner, source, newcomer, "VIEWER")));
  }

  @Test
  @DisplayName("이름 변경은 소유자 행보다 공간 행을 먼저 잠근다")
  void renameLocksSpaceRowBeforeOwnerRows() throws Exception {
    assertSpaceRowLockedBeforeOwners(() -> spaceService.renameTeamSpace(owner, source, NEW_NAME));
  }

  @Test
  @DisplayName("기다리는 사이 구성원에서 빠지면 부서 추가는 404")
  void departmentAddRejectedWhenRemoved() throws Exception {
    assertOwnerWorkRejected(
        () -> {}, removeCoOwner(), departmentAddByCoOwner(), DriveSpaceNotFoundException.class);
  }

  @Test
  @DisplayName("기다리는 사이 강등되면 부서 추가는 403")
  void departmentAddRejectedWhenDowngraded() throws Exception {
    assertOwnerWorkRejected(
        () -> {}, downgradeCoOwner(), departmentAddByCoOwner(), DriveForbiddenException.class);
  }

  @Test
  @DisplayName("기다리는 사이 구성원에서 빠지면 부서 역할 변경은 404")
  void departmentRoleChangeRejectedWhenRemoved() throws Exception {
    long group = memberDepartment();

    assertOwnerWorkRejected(
        () -> {},
        removeCoOwner(),
        departmentChangeByCoOwner(group),
        DriveSpaceNotFoundException.class);
  }

  @Test
  @DisplayName("기다리는 사이 강등되면 부서 역할 변경은 403")
  void departmentRoleChangeRejectedWhenDowngraded() throws Exception {
    long group = memberDepartment();

    assertOwnerWorkRejected(
        () -> {},
        downgradeCoOwner(),
        departmentChangeByCoOwner(group),
        DriveForbiddenException.class);
  }

  @Test
  @DisplayName("기다리는 사이 구성원에서 빠지면 부서 제거는 404")
  void departmentRemoveRejectedWhenRemoved() throws Exception {
    long group = memberDepartment();

    assertOwnerWorkRejected(
        () -> {},
        removeCoOwner(),
        departmentRemoveByCoOwner(group),
        DriveSpaceNotFoundException.class);
  }

  @Test
  @DisplayName("기다리는 사이 강등되면 부서 제거는 403")
  void departmentRemoveRejectedWhenDowngraded() throws Exception {
    long group = memberDepartment();

    assertOwnerWorkRejected(
        () -> {},
        downgradeCoOwner(),
        departmentRemoveByCoOwner(group),
        DriveForbiddenException.class);
  }

  @Test
  @DisplayName("기다리는 사이 바뀐 것이 없으면 부서를 추가·변경·제거한다")
  void departmentWritesSucceedWhenNothingChanged() throws Exception {
    long group = department();
    Runnable lockOwners = () -> memberRepository.lockOwnerIds(source);

    assertThat(whileRequestWaits(lockOwners, () -> {}, departmentAddByCoOwner(group)))
        .isEqualTo("done");
    assertThat(spaceState()).contains("group:" + group + ":VIEWER");

    assertThat(whileRequestWaits(lockOwners, () -> {}, departmentChangeByCoOwner(group)))
        .isEqualTo("done");
    assertThat(spaceState()).contains("group:" + group + ":EDITOR");

    assertThat(whileRequestWaits(lockOwners, () -> {}, departmentRemoveByCoOwner(group)))
        .isEqualTo("done");
    assertThat(spaceState()).noneMatch(r -> r.startsWith("group:"));
  }

  @Test
  @DisplayName("부서 추가는 소유자 행보다 공간 행을 먼저 잠근다")
  void departmentAddLocksSpaceRowBeforeOwnerRows() throws Exception {
    long group = department();

    assertSpaceRowLockedBeforeOwners(done(() -> groupService.add(owner, source, group, "VIEWER")));
  }

  /**
   * 원본 공간 행만 쥔 동안 request 가 그 행을 기다리고, 그때 소유자 행은 아직 비어 있다(WP-3403). 순서가 거꾸로면 소유자 행을 쥔 채 공간 행을 기다려
   * 영구 삭제(공간 행 → 멤버 행)와 교착한다. 놓은 뒤에는 request 가 성공한다.
   */
  private void assertSpaceRowLockedBeforeOwners(Callable<Object> request) throws Exception {
    Object result =
        RowLockWaits.race(
            txManager,
            1L,
            () -> spaces.lockForUpdate(source),
            request,
            baseDsl,
            pid -> {
              if (!isWaitingForSpaceRow(pid)) return false;
              assertOwnerRowsFree();
              return true;
            },
            "요청이 공간 행을 기다리지 않았다");

    assertThat(result).isNotInstanceOf(Throwable.class);
  }

  /** 그 세션이 drive_space 의 행을 기다리는 중인가 — 행을 기다리는 세션은 그 표의 tuple 잠금을 쥔 채 앞 트랜잭션을 기다린다. */
  private boolean isWaitingForSpaceRow(int pid) {
    String sql =
        "select 1 from pg_locks t join pg_locks w on w.pid = t.pid and not w.granted"
            + " where t.pid = ? and t.locktype = 'tuple' and t.relation = 'drive_space'::regclass";
    try (Connection c = RowLockWaits.ownerConnection();
        PreparedStatement ps = c.prepareStatement(sql)) {
      ps.setInt(1, pid);
      try (ResultSet rs = ps.executeQuery()) {
        return rs.next();
      }
    } catch (Exception e) {
      throw new IllegalStateException(e);
    }
  }

  /** 원본 공간의 소유자 행을 별도 커넥션이 기다리지 않고 잠글 수 있다(자동 커밋이라 곧바로 놓는다). */
  private void assertOwnerRowsFree() {
    String sql =
        "select 1 from drive_space_member where space_id = ? and role = 'OWNER' for update nowait";
    try (Connection c = RowLockWaits.ownerConnection();
        PreparedStatement ps = c.prepareStatement(sql)) {
      ps.setLong(1, source);
      try (ResultSet rs = ps.executeQuery()) {
        assertThat(rs.next()).as("소유자 행이 있다").isTrue();
      }
    } catch (Exception e) {
      throw new AssertionError("공간 행을 기다리는 동안 소유자 행이 잠겨 있다", e);
    }
  }

  /** coOwner 의 삭제가 거절되고, 공간 이름·다른 구성원·내용물이 그대로다. */
  private void assertDeleteRejected(Runnable lock, Runnable change, Class<?> expected)
      throws Exception {
    assertOwnerWorkRejected(lock, change, deleteByCoOwner(), expected);
  }

  /** coOwner 의 request 가 expected 로 거절되고, 공간 이름·다른 구성원·내용물이 그대로다. */
  private void assertOwnerWorkRejected(
      Runnable lock, Runnable change, Callable<Object> request, Class<?> expected)
      throws Exception {
    List<String> space = stateExceptCoOwner();
    List<String> items = contents();

    Object result = whileRequestWaits(lock, change, request);

    assertThat(result).isInstanceOf(expected);
    assertThat(stateExceptCoOwner()).isNotEmpty().isEqualTo(space);
    assertThat(contents()).isEqualTo(items);
  }

  private Callable<Object> deleteByCoOwner() {
    return done(() -> spaceService.deleteTeamSpace(coOwner, source));
  }

  private Callable<Object> addByCoOwner(String role) throws Exception {
    long newcomer = user();
    return done(() -> spaceService.addMember(coOwner, source, newcomer, role));
  }

  private Callable<Object> changeByCoOwner(String role) {
    return done(() -> spaceService.changeRole(coOwner, source, editor, role));
  }

  private Callable<Object> removeByCoOwner() {
    return done(() -> spaceService.removeMember(coOwner, source, editor));
  }

  /** 원본 공간에 보기 역할의 멤버 부서를 하나 둔다. */
  private long memberDepartment() {
    long group = department();
    groupService.add(owner, source, group, "VIEWER");
    return group;
  }

  private Callable<Object> departmentAddByCoOwner() {
    return departmentAddByCoOwner(department());
  }

  private Callable<Object> departmentAddByCoOwner(long group) {
    return done(() -> groupService.add(coOwner, source, group, "VIEWER"));
  }

  private Callable<Object> departmentChangeByCoOwner(long group) {
    return done(() -> groupService.changeRole(coOwner, source, group, "EDITOR"));
  }

  private Callable<Object> departmentRemoveByCoOwner(long group) {
    return done(() -> groupService.remove(coOwner, source, group));
  }

  private Callable<Object> renameByCoOwner() {
    return () -> spaceService.renameTeamSpace(coOwner, source, NEW_NAME);
  }

  /** 새 이름의 이름 잠금을 쥔다. */
  private Runnable lockNewName() {
    return () -> spaces.lockTeamSpaceName(NEW_NAME);
  }

  /** 원본 공간의 구조 잠금을 쥔다. */
  private Runnable lockTree() {
    return () -> folderRepository.lockSpaceTree(source);
  }

  /** coOwner 를 공간 구성원에서 뺀다. */
  private Runnable removeCoOwner() {
    return () -> spaceService.removeMember(owner, source, coOwner);
  }

  /** coOwner 를 편집 권한으로 낮춘다. */
  private Runnable downgradeCoOwner() {
    return () -> spaceService.changeRole(owner, source, coOwner, "EDITOR");
  }

  /** {@link #spaceState} 에서 경합이 바꾸는 coOwner 행만 뺀 것. */
  private List<String> stateExceptCoOwner() {
    return spaceState().stream().filter(r -> !r.startsWith("member:" + coOwner + ":")).toList();
  }

  /** 원본 공간의 이름과 사람·부서 멤버 행(정렬) — 공간이 없으면 빈 목록. */
  private List<String> spaceState() {
    return callInTenant(
        1L,
        () -> {
          List<String> rows = new ArrayList<>();
          baseDsl
              .select(DRIVE_SPACE.NAME)
              .from(DRIVE_SPACE)
              .where(DRIVE_SPACE.ID.eq(source))
              .fetch(DRIVE_SPACE.NAME)
              .forEach(name -> rows.add("name:" + name));
          baseDsl
              .select(DRIVE_SPACE_MEMBER.USER_ID, DRIVE_SPACE_MEMBER.ROLE)
              .from(DRIVE_SPACE_MEMBER)
              .where(DRIVE_SPACE_MEMBER.SPACE_ID.eq(source))
              .forEach(r -> rows.add("member:" + r.value1() + ":" + r.value2()));
          baseDsl
              .select(DRIVE_SPACE_MEMBER_GROUP.GROUP_ID, DRIVE_SPACE_MEMBER_GROUP.ROLE)
              .from(DRIVE_SPACE_MEMBER_GROUP)
              .where(DRIVE_SPACE_MEMBER_GROUP.SPACE_ID.eq(source))
              .forEach(r -> rows.add("group:" + r.value1() + ":" + r.value2()));
          return rows.stream().sorted().toList();
        });
  }
}
