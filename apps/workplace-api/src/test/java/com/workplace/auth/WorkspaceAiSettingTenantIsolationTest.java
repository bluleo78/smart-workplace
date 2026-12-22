package com.workplace.auth;

import static org.assertj.core.api.Assertions.assertThat;

import com.workplace.auth.repository.WorkspaceAiSettingRepository;
import com.workplace.auth.service.WorkspaceAiSettingService;
import com.workplace.global.tenant.TenantContext;
import com.workplace.support.IntegrationTestBase;
import com.workplace.support.RowLockWaits;
import com.workplace.support.TestFixtures;
import java.sql.Connection;
import java.sql.PreparedStatement;
import org.jooq.DSLContext;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;

/**
 * WP-3175 — 테넌트마다 관리자 웹 검색 허용 값이 따로다(RLS). 테넌트 A 에서 끈 값이 테넌트 B 요청에 영향이 없어야 해서,
 * 커밋하는(비-@Transactional) 테스트로 두 테넌트의 트랜잭션을 각각 연다.
 */
class WorkspaceAiSettingTenantIsolationTest extends IntegrationTestBase {

  @Autowired DSLContext dsl;
  @Autowired WorkspaceAiSettingRepository repo;
  @Autowired WorkspaceAiSettingService service;

  private long tenantA;
  private long tenantB;
  private long admin;

  /** 테넌트·사용자는 앱 롤이 지울 수 없어 소유자 연결로 정리한다(설정 행 → 사용자 → 테넌트 순). */
  @AfterEach
  void cleanup() throws Exception {
    try (Connection conn = RowLockWaits.ownerConnection()) {
      for (long t : new long[] {tenantA, tenantB}) {
        if (t == 0) continue;
        try (PreparedStatement ps =
            conn.prepareStatement("DELETE FROM workspace_ai_setting WHERE tenant_id = ?")) {
          ps.setLong(1, t);
          ps.executeUpdate();
        }
      }
      if (admin != 0) {
        try (PreparedStatement ps = conn.prepareStatement("DELETE FROM \"user\" WHERE id = ?")) {
          ps.setLong(1, admin);
          ps.executeUpdate();
        }
      }
      for (long t : new long[] {tenantA, tenantB}) {
        if (t == 0) continue;
        try (PreparedStatement ps = conn.prepareStatement("DELETE FROM tenant WHERE id = ?")) {
          ps.setLong(1, t);
          ps.executeUpdate();
        }
      }
    }
  }

  @Test
  void 테넌트마다_관리자_값이_따로다() {
    tenantA = TestFixtures.createTenant(dsl, "ACTIVE");
    tenantB = TestFixtures.createTenant(dsl, "ACTIVE");
    admin = TestFixtures.createHuman(dsl);

    callInTenant(
        tenantA,
        () -> {
          repo.upsertWebSearchAllowed(false, admin);
          return null;
        });

    assertThat(callInTenant(tenantA, service::webSearchAllowed)).isFalse();
    // 테넌트 B 는 행이 없어 기본 허용이다.
    assertThat(callInTenant(tenantB, service::webSearchAllowed)).isTrue();

    // B 가 따로 저장해도 A 값은 그대로다.
    callInTenant(
        tenantB,
        () -> {
          repo.upsertWebSearchAllowed(true, admin);
          return null;
        });
    assertThat(callInTenant(tenantA, service::webSearchAllowed)).isFalse();
    assertThat(callInTenant(tenantB, service::webSearchAllowed)).isTrue();
  }

  /** 테넌트를 못 정하면 행이 RLS 로 가려져도 「허용」으로 읽지 않는다 — 관리자가 막은 값을 우회하지 못하게 false(fail-closed). */
  @Test
  void 테넌트_컨텍스트가_없으면_허용하지_않는다() {
    Long prev = TenantContext.get();
    TenantContext.clear();
    try {
      assertThat(service.webSearchAllowed()).isFalse();
    } finally {
      TenantContext.set(prev);
    }
  }
}
