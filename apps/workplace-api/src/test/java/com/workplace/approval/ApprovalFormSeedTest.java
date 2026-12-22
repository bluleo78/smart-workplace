package com.workplace.approval;

import static org.assertj.core.api.Assertions.assertThat;

import com.workplace.approval.domain.ApprovalFormBuiltIns;
import com.workplace.global.tenant.TenantContext;
import com.workplace.platform.service.TenantProvisioningService;
import com.workplace.support.IntegrationTestBase;
import com.workplace.support.TestFixtures;
import java.util.List;
import java.util.Set;
import java.util.stream.Collectors;
import org.jooq.DSLContext;
import org.jooq.Record;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.transaction.annotation.Transactional;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.ObjectMapper;

/**
 * V416 결재 양식 시드 검증(WP-3189) — 기존 테넌트(마이그레이션)와 신규 테넌트(TenantProvisioningService)가 같은 기본 양식 5개와 권한을
 * 갖는지 {@link ApprovalFormBuiltIns} 와 대조한다.
 */
@Transactional
class ApprovalFormSeedTest extends IntegrationTestBase {

  @Autowired DSLContext dsl;
  @Autowired TenantProvisioningService provisioningService;
  private final ObjectMapper mapper = new ObjectMapper();

  @BeforeEach
  void setUp() {
    TenantContext.set(1L);
  }

  @AfterEach
  void tearDown() {
    TenantContext.clear();
  }

  /** 트랜잭션-로컬 GUC 를 명시적으로 깐다(상속 GUC 에 기대지 않음). */
  private void setGuc(long tenantId) {
    dsl.execute("select set_config('app.tenant_id', ?, true)", Long.toString(tenantId));
  }

  /** 현재 GUC 테넌트의 기본 양식 행을 정렬값 순으로 읽어 BuiltIns 와 대조한다. */
  private void assertBuiltInForms() {
    List<Record> rows =
        dsl.fetch(
            "select built_in_code, name, sort_order, fields::text as fields, description,"
                + " body_template from approval_form where built_in_code is not null"
                + " order by sort_order");
    assertThat(rows).hasSize(ApprovalFormBuiltIns.ALL.size());
    for (int i = 0; i < rows.size(); i++) {
      Record row = rows.get(i);
      ApprovalFormBuiltIns.BuiltIn expected = ApprovalFormBuiltIns.ALL.get(i);
      assertThat(row.get("built_in_code", String.class)).isEqualTo(expected.code());
      assertThat(row.get("name", String.class)).isEqualTo(expected.name());
      assertThat(row.get("sort_order", Integer.class)).isEqualTo(expected.sortOrder());
      assertThat(row.get("description", String.class)).isEqualTo(expected.description());
      assertThat(row.get("body_template", String.class)).isEqualTo(expected.bodyTemplate());
      JsonNode actual = mapper.readTree(row.get("fields", String.class));
      assertThat(actual).isEqualTo(mapper.readTree(expected.fieldsJson()));
    }
  }

  @Test
  void 기본_양식_5개가_tenant1_에_있다() {
    setGuc(1L);
    assertBuiltInForms();
  }

  @Test
  void 권한이_역할에_붙어_있다() {
    setGuc(1L);
    assertThat(permissionsOf("ADMIN")).contains("approval:use", "approval_form:manage");
    assertThat(permissionsOf("USER"))
        .contains("approval:use")
        .doesNotContain("approval_form:manage");
    assertThat(permissionsOf("AGENT"))
        .contains("approval:use")
        .doesNotContain("approval_form:manage");
  }

  private Set<String> permissionsOf(String roleName) {
    return dsl
        .fetch(
            "select p.code from role_permission rp join role r on r.id = rp.role_id"
                + " join permission p on p.id = rp.permission_id"
                + " where r.tenant_id = 1 and r.name = ? and r.is_system = true",
            roleName)
        .stream()
        .map(r -> r.get("code", String.class))
        .collect(Collectors.toSet());
  }

  @Test
  void 새_테넌트에도_기본_양식이_들어간다() {
    long tenantId = TestFixtures.createTenant(dsl, "ACTIVE");
    provisioningService.seedDefaultRoles(tenantId, null);
    setGuc(tenantId);
    assertBuiltInForms();
  }
}
