package com.workplace.user.service;

import static com.workplace.jooq.Tables.ROLE;
import static com.workplace.jooq.Tables.USER_ROLE;
import static org.assertj.core.api.Assertions.assertThat;

import com.workplace.global.tenant.TenantContext;
import com.workplace.role.repository.RoleRepository;
import com.workplace.support.IntegrationTestBase;
import com.workplace.support.RowLockWaits;
import com.workplace.support.TestFixtures;
import com.workplace.tenant.repository.MembershipRepository;
import com.workplace.user.exception.MemberConflictException;
import java.sql.Connection;
import java.sql.PreparedStatement;
import java.util.ArrayList;
import java.util.List;
import org.jooq.DSLContext;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.transaction.support.TransactionTemplate;

/**
 * WP-3072 — 역할·활성 충돌 검사(WP-2919)가 테넌트 관리자 잠금 안에서 쓰기와 함께 직렬화되는지 실제 커밋으로 본다. 앞 트랜잭션이 바꾼 뒤 커밋을 미루는 동안
 * 같은 화면 값(expected)으로 보낸 뒤 요청은 잠금에서 기다렸다가 커밋된 새 값을 보고 409 로 거절돼야 한다 — 잠금 밖 판정이면 둘 다 성공한다.
 */
class MemberConflictConcurrencyTest extends IntegrationTestBase {

  @Autowired private UserService userService;
  @Autowired private MembershipRepository membershipRepository;
  @Autowired private RoleRepository roleRepository;
  @Autowired private DSLContext dsl;

  private long tenantId;
  private final List<Long> userIds = new ArrayList<>();

  @BeforeEach
  void setUp() {
    tenantId = TestFixtures.createTenant(dsl, "ACTIVE");
  }

  @AfterEach
  void cleanup() throws Exception {
    TenantContext.clear();
    try (Connection conn = RowLockWaits.ownerConnection()) {
      for (String sql :
          List.of(
              "DELETE FROM audit_log WHERE tenant_id = ?",
              "DELETE FROM user_role WHERE tenant_id = ?",
              "DELETE FROM role WHERE tenant_id = ?")) {
        try (PreparedStatement ps = conn.prepareStatement(sql)) {
          ps.setLong(1, tenantId);
          ps.executeUpdate();
        }
      }
      try (PreparedStatement ps = conn.prepareStatement("DELETE FROM \"user\" WHERE id = ANY(?)")) {
        ps.setArray(1, conn.createArrayOf("bigint", userIds.toArray(Long[]::new)));
        ps.executeUpdate();
      }
      try (PreparedStatement ps = conn.prepareStatement("DELETE FROM tenant WHERE id = ?")) {
        ps.setLong(1, tenantId);
        ps.executeUpdate();
      }
    }
  }

  /** 테넌트에 ADMIN·USER·OTHER 역할과 USER 역할의 활성 구성원 하나를 커밋한다. 반환: [대상, ADMIN, USER, OTHER]. */
  private long[] seed() {
    TenantContext.set(tenantId);
    try {
      return new TransactionTemplate(txManager)
          .execute(
              status -> {
                long admin = role("ADMIN");
                long user = role("USER");
                long other = role("OTHER");
                long id = TestFixtures.createHuman(dsl);
                userIds.add(id);
                membershipRepository.create(id, tenantId, "ACTIVE");
                dsl.insertInto(USER_ROLE)
                    .set(USER_ROLE.USER_ID, id)
                    .set(USER_ROLE.ROLE_ID, user)
                    .execute();
                return new long[] {id, admin, user, other};
              });
    } finally {
      TenantContext.clear();
    }
  }

  /**
   * 이름으로 역할 하나를 만든다. ADMIN·USER 는 시스템 역할(is_system=true)로, OTHER 는 사용자 정의 역할(is_system=false)로 만들어
   * 두 종류가 모두 경합 대상이 되게 한다.
   */
  private long role(String name) {
    return dsl.insertInto(ROLE)
        .set(ROLE.NAME, name)
        .set(ROLE.IS_SYSTEM, !"OTHER".equals(name))
        .returning(ROLE.ID)
        .fetchOne()
        .getId();
  }

  /** 활성 토글 두 건이 같은 expected 로 경합하면 뒤 요청이 409 로 거절돼야 함을 본다(WP-3072). 뒤 요청이 앞 커밋을 무시하면 덮어쓰기가 생긴다. */
  @Test
  void active_changeThenStaleSameExpected_secondGets409() throws Exception {
    long target = seed()[0];
    Object second =
        RowLockWaits.race(
            txManager,
            tenantId,
            () -> userService.setUserActive(target, false, null, true),
            () -> {
              userService.setUserActive(target, true, null, true);
              return null;
            });
    assertThat(second).isInstanceOf(MemberConflictException.class);
    assertThat(TestFixtures.membershipStatus(dsl, target, tenantId)).isEqualTo("SUSPENDED");
  }

  /** 역할 변경 두 건이 같은 기준 역할로 경합하면 뒤 요청이 409 로 거절되고 앞 변경만 남아야 함을 본다(WP-3072). */
  @Test
  void roles_twoChangesFromSameExpected_secondGets409() throws Exception {
    long[] s = seed();
    long target = s[0];
    Object second =
        RowLockWaits.race(
            txManager,
            tenantId,
            () -> userService.setUserRoles(target, List.of(s[1]), null, List.of(s[2])),
            () -> {
              userService.setUserRoles(target, List.of(s[3]), null, List.of(s[2]));
              return null;
            });
    assertThat(second).isInstanceOf(MemberConflictException.class);
    assertThat(rolesOf(target)).containsExactly(s[1]);
  }

  /** 앞 변경 뒤에 옛 화면 값을 그대로 저장하는 요청도 409 로 막혀야 함을 본다(WP-3072). 변경이 없어 보여도 커밋된 새 상태와 비교해야 한다. */
  @Test
  void roles_changeThenStaleUnchangedSave_secondGets409() throws Exception {
    long[] s = seed();
    long target = s[0];
    Object second =
        RowLockWaits.race(
            txManager,
            tenantId,
            () -> userService.setUserRoles(target, List.of(s[1]), null, List.of(s[2])),
            () -> {
              userService.setUserRoles(target, List.of(s[2]), null, List.of(s[2]));
              return null;
            });
    assertThat(second).isInstanceOf(MemberConflictException.class);
    assertThat(rolesOf(target)).containsExactly(s[1]);
  }

  /** 커밋된 구성원의 현재 역할 id 목록을 읽는다 — 경합 뒤 어느 변경이 남았는지 확인하려는 것이다. */
  private List<Long> rolesOf(long userId) {
    TenantContext.set(tenantId);
    try {
      return new TransactionTemplate(txManager)
          .execute(
              status -> roleRepository.findByUserId(userId).stream().map(r -> r.id()).toList());
    } finally {
      TenantContext.clear();
    }
  }
}
