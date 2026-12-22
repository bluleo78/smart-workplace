package com.workplace.approval;

import static org.assertj.core.api.Assertions.assertThat;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.put;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import com.workplace.approval.service.ApprovalSettingService;
import com.workplace.global.security.JwtTokenProvider;
import com.workplace.global.tenant.TenantContext;
import com.workplace.jooq.Tables;
import com.workplace.support.IntegrationTestBase;
import com.workplace.support.TestFixtures;
import java.util.Map;
import org.jooq.DSLContext;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.http.MediaType;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.ResultActions;
import org.springframework.test.web.servlet.request.MockHttpServletRequestBuilder;
import org.springframework.transaction.annotation.Transactional;
import tools.jackson.databind.ObjectMapper;

/** WP-3190 결재 문서 번호 접두 설정 API와 연도별 순번 발급 — 읽기·바꾸기·지우기, 모양 검증 400, 권한 403, 순번 증가. */
@Transactional
class ApprovalSettingApiTest extends IntegrationTestBase {

  private static final String URL = "/api/v1/admin/approval-settings";

  @Autowired MockMvc mvc;
  @Autowired ObjectMapper om;
  @Autowired DSLContext dsl;
  @Autowired JwtTokenProvider jwt;
  @Autowired ApprovalSettingService service;

  private long adminId;
  private long userId;

  @BeforeEach
  void seed() {
    TenantContext.set(1L);
    adminId = withMembership(TestFixtures.createHuman(dsl));
    TestFixtures.grantRole(dsl, adminId, "ADMIN");
    userId = withMembership(TestFixtures.createHuman(dsl));
    TestFixtures.grantRole(dsl, userId, "USER");
  }

  @AfterEach
  void clearTenant() {
    TenantContext.clear();
  }

  /** 테넌트 1 의 기본 접두 — slug 대문자, slug 가 없으면 DOC. */
  private String defaultPrefix() {
    String slug =
        dsl.select(Tables.TENANT.SLUG)
            .from(Tables.TENANT)
            .where(Tables.TENANT.ID.eq(1L))
            .fetchOne(Tables.TENANT.SLUG);
    return slug == null || slug.isBlank() ? "DOC" : slug.toUpperCase();
  }

  @Test
  void 관리자는_접두를_읽고_바꾸고_지운다() throws Exception {
    call(get(URL), adminId)
        .andExpect(status().isOk())
        .andExpect(jsonPath("$.docPrefix").doesNotExist())
        .andExpect(jsonPath("$.effectivePrefix").value(defaultPrefix()));

    call(put(URL).content(om.writeValueAsString(Map.of("docPrefix", "IAC"))), adminId)
        .andExpect(status().isOk())
        .andExpect(jsonPath("$.docPrefix").value("IAC"))
        .andExpect(jsonPath("$.effectivePrefix").value("IAC"));
    call(get(URL), adminId).andExpect(jsonPath("$.docPrefix").value("IAC"));

    call(put(URL).content(om.writeValueAsString(Map.of("docPrefix", ""))), adminId)
        .andExpect(status().isOk())
        .andExpect(jsonPath("$.docPrefix").doesNotExist())
        .andExpect(jsonPath("$.effectivePrefix").value(defaultPrefix()));
  }

  @Test
  void slug_가_없는_회사의_effectivePrefix_는_DOC() {
    dsl.update(Tables.TENANT).setNull(Tables.TENANT.SLUG).where(Tables.TENANT.ID.eq(1L)).execute();
    assertThat(service.effectivePrefix()).isEqualTo("DOC");
  }

  @Test
  void 잘못된_접두는_400() throws Exception {
    call(put(URL).content(om.writeValueAsString(Map.of("docPrefix", "가 나"))), adminId)
        .andExpect(status().isBadRequest());
    call(put(URL).content(om.writeValueAsString(Map.of("docPrefix", "A".repeat(21)))), adminId)
        .andExpect(status().isBadRequest());
  }

  @Test
  void 일반_사용자는_403() throws Exception {
    call(get(URL), userId).andExpect(status().isForbidden());
    call(put(URL).content(om.writeValueAsString(Map.of("docPrefix", "IAC"))), userId)
        .andExpect(status().isForbidden());
  }

  @Test
  void 순번은_같은_해_1씩_늘고_새해는_1부터() {
    String p = service.effectivePrefix();
    assertThat(service.nextDocNumber(2026)).isEqualTo(p + "-2026-1");
    assertThat(service.nextDocNumber(2026)).isEqualTo(p + "-2026-2");
    assertThat(service.nextDocNumber(2027)).isEqualTo(p + "-2027-1");
  }

  private ResultActions call(MockHttpServletRequestBuilder req, long caller) throws Exception {
    req.header("Authorization", "Bearer " + jwt.generateAccessToken(caller, "u-" + caller, 1L))
        .contentType(MediaType.APPLICATION_JSON);
    ResultActions r = mvc.perform(req);
    // 요청 처리가 지우는 테넌트 문맥을 다시 심는다.
    TenantContext.set(1L);
    return r;
  }
}
