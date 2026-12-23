package com.workplace.user;

import static com.workplace.jooq.Tables.USER;
import static com.workplace.jooq.Tables.USER_GROUP;
import static org.assertj.core.api.Assertions.assertThat;

import com.workplace.global.tenant.TenantContext;
import com.workplace.support.IntegrationTestBase;
import com.workplace.support.RowLockWaits;
import com.workplace.support.TestFixtures;
import com.workplace.user.dto.CreateUserGroupRequest;
import com.workplace.user.dto.UpdateUserGroupRequest;
import com.workplace.user.exception.InvalidUserGroupException;
import com.workplace.user.exception.UserGroupSubtreeChangedException;
import com.workplace.user.service.UserGroupService;
import java.util.List;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.transaction.support.TransactionTemplate;

/**
 * 그룹 삭제와 하위 그룹 생성·이동이 겹칠 때(WP-3360) — 삭제하는 쪽이 보지 못한 하위가 함께 지워지지 않는다.
 *
 * <p>하위 목록을 견주는 것만으로는 부족하다. 견줌과 삭제 사이에 생성이 끼면 모르는 하위가 캐스케이드로 지워지므로, 생성·삭제를 같은 잠금으로 한 줄로 세운다. 먼저 요청을
 * 트랜잭션을 연 채(커밋 전) 멈춰 두고 나중 요청을 보내 결정적으로 만든다.
 */
class UserGroupDeleteRaceTest extends IntegrationTestBase {

  @Autowired UserGroupService service;

  private long owner;
  private long parent;

  @BeforeEach
  void seed() {
    TenantContext.set(1L);
    owner = TestFixtures.createHuman(baseDsl);
    TestFixtures.addMember(baseDsl, owner, 1L);
    parent =
        service.create(owner, new CreateUserGroupRequest("상위", null, "PERSONAL", null, 0)).id();
  }

  @AfterEach
  void cleanup() {
    cleanupInTenant(
        1L, () -> baseDsl.deleteFrom(USER_GROUP).where(USER_GROUP.OWNER_ID.eq(owner)).execute());
    baseDsl.deleteFrom(USER).where(USER.ID.eq(owner)).execute();
    TenantContext.clear();
  }

  /** 이 테스트 사용자의 그룹 이름(커밋된 것). */
  private List<String> groupNames() {
    TenantContext.set(1L);
    return new TransactionTemplate(txManager)
        .execute(
            st ->
                baseDsl
                    .select(USER_GROUP.NAME)
                    .from(USER_GROUP)
                    .where(USER_GROUP.OWNER_ID.eq(owner))
                    .fetch(USER_GROUP.NAME));
  }

  private void createChild() {
    service.create(owner, new CreateUserGroupRequest("데이터팀", parent, "PERSONAL", null, 0));
  }

  /** 하위가 아닌 다른 그룹을 만든다 — 이동 경합에서 상위 아래로 옮길 대상이다. */
  private long createOther() {
    return service.create(owner, new CreateUserGroupRequest("영업팀", null, "PERSONAL", null, 0)).id();
  }

  /** 다른 그룹을 상위 아래로 옮긴다. */
  private void moveUnderParent(long id) {
    service.update(owner, id, new UpdateUserGroupRequest(null, parent, null, null, null, null));
  }

  @Test
  void 하위_생성이_먼저면_나중_삭제는_거절되고_둘_다_남는다() throws Exception {
    Object r =
        RowLockWaits.race(
            txManager,
            1L,
            this::createChild,
            () -> {
              service.delete(owner, parent, null);
              return "deleted";
            });

    assertThat(r).isInstanceOf(UserGroupSubtreeChangedException.class);
    assertThat(groupNames()).containsExactlyInAnyOrder("상위", "데이터팀");
  }

  @Test
  void 삭제가_먼저면_나중_하위_생성은_부모가_없어_거절된다() throws Exception {
    Object r =
        RowLockWaits.race(
            txManager,
            1L,
            () -> service.delete(owner, parent, null),
            () -> {
              createChild();
              return "created";
            });

    assertThat(r)
        .isInstanceOf(InvalidUserGroupException.class)
        .hasFieldOrPropertyWithValue("message", "부모 그룹이 없습니다");
    assertThat(groupNames()).isEmpty();
  }

  @Test
  void 하위로_옮기기가_먼저면_나중_삭제는_거절되고_둘_다_남는다() throws Exception {
    long other = createOther();
    Object r =
        RowLockWaits.race(
            txManager,
            1L,
            () -> moveUnderParent(other),
            () -> {
              service.delete(owner, parent, List.of());
              return "deleted";
            });

    assertThat(r).isInstanceOf(UserGroupSubtreeChangedException.class);
    assertThat(groupNames()).containsExactlyInAnyOrder("상위", "영업팀");
  }

  @Test
  void 삭제가_먼저면_나중_하위로_옮기기는_부모가_없어_거절되고_옮기려던_그룹은_남는다() throws Exception {
    long other = createOther();
    Object r =
        RowLockWaits.race(
            txManager,
            1L,
            () -> service.delete(owner, parent, List.of()),
            () -> {
              moveUnderParent(other);
              return "moved";
            });

    assertThat(r)
        .isInstanceOf(InvalidUserGroupException.class)
        .hasFieldOrPropertyWithValue("message", "부모 그룹이 없습니다");
    assertThat(groupNames()).containsExactly("영업팀");
  }
}
