package com.workplace.user;

import static com.workplace.jooq.Tables.USER;
import static com.workplace.jooq.Tables.USER_GROUP;
import static com.workplace.jooq.Tables.USER_GROUP_MEMBER;
import static com.workplace.jooq.Tables.USER_ROLE;
import static org.assertj.core.api.Assertions.assertThat;

import com.workplace.global.org.Departments;
import com.workplace.global.tenant.TenantContext;
import com.workplace.support.IntegrationTestBase;
import com.workplace.support.RowLockWaits;
import com.workplace.support.TestFixtures;
import com.workplace.user.dto.AddMemberRequest;
import com.workplace.user.dto.CreateUserGroupRequest;
import com.workplace.user.dto.UpdateUserGroupRequest;
import com.workplace.user.dto.UserGroupDetail;
import com.workplace.user.exception.InvalidUserGroupException;
import com.workplace.user.exception.UserGroupForbiddenException;
import com.workplace.user.service.UserGroupService;
import java.util.List;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;

/**
 * 부서를 떠나는 조직도 변경(구성원 빼기·최상위로 옮기기)이 조직도 트리 잠금을 잡는다(WP-3497).
 *
 * <p>노트 쓰기가 잡는 공유 잠금({@link Departments#lockTreeShared})을 트랜잭션을 연 채(커밋 전) 쥐어 두고 조직도 변경을 보내, 그 변경이
 * 기다리는지를 본다.
 */
class UserGroupLeaveLockRaceTest extends IntegrationTestBase {

  @Autowired UserGroupService service;

  private long admin;
  private long person;
  private long dept;
  private long child;
  private long other;

  @BeforeEach
  void seed() {
    TenantContext.set(1L);
    admin = TestFixtures.createHuman(baseDsl);
    TestFixtures.addMember(baseDsl, admin, 1L);
    TestFixtures.grantRole(baseDsl, admin, "ADMIN");
    person = TestFixtures.createHuman(baseDsl);
    TestFixtures.addMember(baseDsl, person, 1L);
    dept = createDepartment("잠금부서-" + admin, null);
    child = createDepartment("잠금하위-" + admin, dept);
    service.addMember(admin, dept, new AddMemberRequest("MEMBER", person));
  }

  @AfterEach
  void cleanup() {
    cleanupInTenant(
        1L,
        () ->
            baseDsl
                .deleteFrom(USER_GROUP)
                .where(USER_GROUP.ID.in(child, dept, other))
                .or(USER_GROUP.OWNER_ID.eq(admin))
                .execute());
    baseDsl.deleteFrom(USER_ROLE).where(USER_ROLE.USER_ID.eq(admin)).execute();
    baseDsl.deleteFrom(USER).where(USER.ID.in(admin, person)).execute();
    TenantContext.clear();
  }

  private long createDepartment(String name, Long parentId) {
    return service
        .create(admin, new CreateUserGroupRequest(name, parentId, "SHARED", null, 0))
        .id();
  }

  private long createPersonal(String name, Long parentId) {
    return service
        .create(admin, new CreateUserGroupRequest(name, parentId, "PERSONAL", null, 0))
        .id();
  }

  private static UpdateUserGroupRequest moveUnder(long parentId) {
    return new UpdateUserGroupRequest(null, parentId, null, null, null, null);
  }

  private Long parentOfChild() {
    return callInTenant(
        1L,
        () ->
            baseDsl
                .select(USER_GROUP.PARENT_ID)
                .from(USER_GROUP)
                .where(USER_GROUP.ID.eq(child))
                .fetchOne(USER_GROUP.PARENT_ID));
  }

  private void holdSharedTreeLock() {
    Departments.lockTreeShared(baseDsl, 1L);
  }

  @Test
  void 구성원_빼기는_조직도_공유_락을_기다린다() throws Exception {
    Object r =
        RowLockWaits.race(
            txManager,
            1L,
            this::holdSharedTreeLock,
            () -> {
              service.removeMember(admin, dept, "MEMBER", person);
              return "removed";
            });

    assertThat(r).isEqualTo("removed");
    int rows =
        callInTenant(
            1L, () -> baseDsl.fetchCount(USER_GROUP_MEMBER, USER_GROUP_MEMBER.GROUP_ID.eq(dept)));
    assertThat(rows).isZero();
  }

  @Test
  void 최상위로_옮기기는_조직도_공유_락을_기다린다() throws Exception {
    Object r =
        RowLockWaits.race(
            txManager,
            1L,
            this::holdSharedTreeLock,
            () -> {
              service.update(
                  admin, child, new UpdateUserGroupRequest(null, null, true, null, null, null));
              return "moved";
            });

    assertThat(r).isEqualTo("moved");
    assertThat(parentOfChild()).isNull();
  }

  @Test
  void 이름만_바꾸는_수정은_겹친_부서_옮기기를_되돌리지_않는다() throws Exception {
    String renamed = "이름바꿈-" + admin;
    RowLockWaits.race(
        txManager,
        1L,
        () ->
            service.update(
                admin, child, new UpdateUserGroupRequest(null, null, true, null, null, null)),
        () ->
            service.update(
                admin, child, new UpdateUserGroupRequest(renamed, null, null, null, null, null)));

    assertThat(parentOfChild()).isNull();
    assertThat(callInTenant(1L, () -> service.getDetail(admin, child)).name()).isEqualTo(renamed);
  }

  @Test
  void 부서_옮기기는_겹친_이름_바꾸기를_되돌리지_않는다() throws Exception {
    String renamed = "이름바꿈-" + admin;
    Object r =
        RowLockWaits.race(
            txManager,
            1L,
            () ->
                service.update(
                    admin,
                    child,
                    new UpdateUserGroupRequest(renamed, null, null, "C" + admin, null, 7)),
            () ->
                service.update(
                    admin, child, new UpdateUserGroupRequest(null, null, true, null, null, null)));

    assertThat(r).isInstanceOf(UserGroupDetail.class);
    UserGroupDetail after = callInTenant(1L, () -> service.getDetail(admin, child));
    assertThat(after.parentId()).isNull();
    assertThat(after.name()).isEqualTo(renamed);
    assertThat(after.code()).isEqualTo("C" + admin);
    assertThat(after.sortOrder()).isEqualTo(7);
  }

  @Test
  void 코드만_바꾸는_수정은_겹친_이름_바꾸기를_되돌리지_않는다() throws Exception {
    String renamed = "이름바꿈-" + admin;
    RowLockWaits.race(
        txManager,
        1L,
        () ->
            service.update(
                admin, child, new UpdateUserGroupRequest(renamed, null, null, null, null, null)),
        () ->
            service.update(
                admin,
                child,
                new UpdateUserGroupRequest(null, null, null, "C" + admin, null, null)));

    UserGroupDetail after = callInTenant(1L, () -> service.getDetail(admin, child));
    assertThat(after.name()).isEqualTo(renamed);
    assertThat(after.code()).isEqualTo("C" + admin);
  }

  @Test
  void 부서를_서로의_하위로_동시에_옮기면_나중_이동은_거절된다() throws Exception {
    other = createDepartment("잠금다른-" + admin, null);
    Object r =
        RowLockWaits.race(
            txManager,
            1L,
            () -> service.update(admin, child, moveUnder(other)),
            () -> service.update(admin, other, moveUnder(child)));

    assertThat(r)
        .isInstanceOf(InvalidUserGroupException.class)
        .hasFieldOrPropertyWithValue("message", "그룹을 자손 그룹의 하위로 옮길 수 없습니다");
    assertThat(parentOfChild()).isEqualTo(other);
  }

  /** 개인 그룹은 노트 권한을 주지 않으므로, 개인 그룹 변경과 노트 쓰기가 서로 기다리지 않는다. */
  @Test
  void 개인_그룹의_하위_생성과_옮기기와_삭제는_조직도_락을_기다리지_않는다() throws Exception {
    long personal = createPersonal("개인-" + admin, null);

    Object r =
        RowLockWaits.whileHolding(
            txManager,
            1L,
            this::holdSharedTreeLock,
            () -> {
              long sub = createPersonal("개인하위-" + admin, personal);
              service.update(
                  admin, sub, new UpdateUserGroupRequest(null, null, true, null, null, null));
              service.update(admin, sub, moveUnder(personal));
              service.delete(admin, personal, List.of(sub));
              return "done";
            });

    assertThat(r).isEqualTo("done");
  }

  @Test
  void 개인_그룹의_구성원_빼기는_기다리지_않는다() throws Exception {
    long personal = createPersonal("개인-" + admin, null);
    service.addMember(admin, personal, new AddMemberRequest("MEMBER", person));

    Object r =
        RowLockWaits.whileHolding(
            txManager,
            1L,
            this::holdSharedTreeLock,
            () -> {
              service.removeMember(admin, personal, "MEMBER", person);
              return "removed";
            });

    assertThat(r).isEqualTo("removed");
  }

  @Test
  void 권한_없는_사람의_구성원_빼기와_옮기기와_삭제는_기다리지_않고_거절된다() throws Exception {
    Object removing =
        RowLockWaits.whileHolding(
            txManager,
            1L,
            this::holdSharedTreeLock,
            () -> {
              service.removeMember(person, dept, "MEMBER", person);
              return "removed";
            });
    Object moving =
        RowLockWaits.whileHolding(
            txManager,
            1L,
            this::holdSharedTreeLock,
            () ->
                service.update(
                    person, child, new UpdateUserGroupRequest(null, null, true, null, null, null)));
    Object deleting =
        RowLockWaits.whileHolding(
            txManager,
            1L,
            this::holdSharedTreeLock,
            () -> {
              service.delete(person, dept, null);
              return "deleted";
            });

    assertThat(removing).isInstanceOf(UserGroupForbiddenException.class);
    assertThat(moving).isInstanceOf(UserGroupForbiddenException.class);
    assertThat(deleting).isInstanceOf(UserGroupForbiddenException.class);
  }

  @Test
  void 공유_락끼리는_기다리지_않는다() throws Exception {
    Object r =
        RowLockWaits.whileHolding(
            txManager,
            1L,
            this::holdSharedTreeLock,
            () ->
                callInTenant(
                    1L,
                    () -> {
                      holdSharedTreeLock();
                      return "locked";
                    }));

    assertThat(r).isEqualTo("locked");
  }

  @Test
  void 이름만_바꾸는_수정은_기다리지_않는다() throws Exception {
    String renamed = "이름바꿈-" + admin;
    Object r =
        RowLockWaits.whileHolding(
            txManager,
            1L,
            this::holdSharedTreeLock,
            () ->
                service
                    .update(
                        admin,
                        child,
                        new UpdateUserGroupRequest(renamed, null, null, null, null, null))
                    .name());

    assertThat(r).isEqualTo(renamed);
  }
}
