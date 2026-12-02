package com.workplace.auth.controller;

import static com.workplace.jooq.Tables.USER;
import static org.assertj.core.api.Assertions.assertThat;
import static org.springframework.security.test.web.servlet.request.SecurityMockMvcRequestPostProcessors.authentication;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.put;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import com.workplace.audit.dto.AuditLogResponse;
import com.workplace.audit.service.AuditLogService;
import com.workplace.global.tenant.TenantContext;
import com.workplace.support.IntegrationTestBase;
import com.workplace.support.TestFixtures;
import com.workplace.support.WebSessionAuth;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import org.jooq.DSLContext;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.http.MediaType;
import org.springframework.security.authentication.UsernamePasswordAuthenticationToken;
import org.springframework.security.core.authority.SimpleGrantedAuthority;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.ResultActions;
import org.springframework.transaction.annotation.Transactional;
import tools.jackson.databind.ObjectMapper;

/**
 * WP-2245 — 관리자가 AI 마다 「맡을 수 있는 난이도」(HIGH/MID/LOW)를 저장한다. 이름 변경 요청(PUT /admin/agents/{id})에 실려 오며,
 * 빠지면(null) 그대로, 빈 문자열이면 지움(기본으로), 대문자 세 값만 저장하고 그 밖(소문자 포함)은 400. 바뀔 때만 감사 메타에 이전·이후가 남는다.
 */
@Transactional
class AdminAgentDifficultyControllerTest extends IntegrationTestBase {

  @Autowired MockMvc mvc;
  @Autowired DSLContext dsl;
  @Autowired ObjectMapper objectMapper;
  @Autowired AuditLogService auditLogService;

  private long admin;
  private long agent;
  private String agentUsername;

  @BeforeEach
  void seed() {
    TenantContext.set(1L);
    admin = TestFixtures.createHuman(dsl);
    TestFixtures.grantRole(dsl, admin, "ADMIN");
    TestFixtures.addMember(dsl, admin, 1L);
    agent = TestFixtures.createAgentNoToken(dsl);
    TestFixtures.addMember(dsl, agent, 1L);
    agentUsername =
        dsl.select(USER.USERNAME).from(USER).where(USER.ID.eq(agent)).fetchOne(USER.USERNAME);
  }

  @AfterEach
  void clearTenant() {
    TenantContext.clear();
  }

  private UsernamePasswordAuthenticationToken adminAuth() {
    return WebSessionAuth.of(admin, List.of(new SimpleGrantedAuthority("user:write")));
  }

  /** 대상 id·이름을 지정해 PUT — maxDifficulty 는 body 에 담긴 대로(없으면 키째 빠짐). */
  private ResultActions putAgent(long targetId, String targetUsername, Map<String, Object> body)
      throws Exception {
    // 요청 필터 체인이 끝나면 TenantContext 가 비워지므로 호출마다 tenant#1 로 다시 맞춘다.
    TenantContext.set(1L);
    body.put("username", targetUsername);
    body.putIfAbsent("name", "기획봇");
    return mvc.perform(
        put("/api/v1/admin/agents/" + targetId)
            .with(authentication(adminAuth()))
            .contentType(MediaType.APPLICATION_JSON)
            .content(objectMapper.writeValueAsString(body)));
  }

  private ResultActions putDifficulty(String value) throws Exception {
    Map<String, Object> body = new HashMap<>();
    body.put("maxDifficulty", value);
    return putAgent(agent, agentUsername, body);
  }

  private String stored() {
    return dsl.select(USER.AGENT_MAX_DIFFICULTY)
        .from(USER)
        .where(USER.ID.eq(agent))
        .fetchOne(USER.AGENT_MAX_DIFFICULTY);
  }

  @Test
  void put_sets_difficulty() throws Exception {
    putDifficulty("HIGH").andExpect(status().isNoContent());
    assertThat(stored()).isEqualTo("HIGH");
  }

  @Test
  void put_blank_clears() throws Exception {
    putDifficulty("MID").andExpect(status().isNoContent());
    putDifficulty("").andExpect(status().isNoContent());
    assertThat(stored()).isNull();
  }

  @Test
  void put_missing_keeps() throws Exception {
    putDifficulty("LOW").andExpect(status().isNoContent());
    Map<String, Object> body = new HashMap<>();
    body.put("name", "새이름");
    putAgent(agent, agentUsername, body).andExpect(status().isNoContent());
    assertThat(stored()).isEqualTo("LOW");
  }

  @Test
  void put_lowercase_400() throws Exception {
    putDifficulty("MID").andExpect(status().isNoContent());
    putDifficulty("high").andExpect(status().isBadRequest());
    assertThat(stored()).isEqualTo("MID");
  }

  @Test
  void put_unknown_400() throws Exception {
    putDifficulty("TOP").andExpect(status().isBadRequest());
    assertThat(stored()).isNull();
  }

  @Test
  void put_whitespaceOnly_400() throws Exception {
    putDifficulty(" ").andExpect(status().isBadRequest());
    assertThat(stored()).isNull();
  }

  @Test
  void audit_records_old_new() throws Exception {
    putDifficulty("LOW").andExpect(status().isNoContent());
    putDifficulty("HIGH").andExpect(status().isNoContent());
    List<AuditLogResponse> logs =
        auditLogService.findByResource("AGENT_RENAMED", "user", String.valueOf(agent));
    assertThat(logs).hasSize(2);
    assertThat(logs)
        .anySatisfy(
            l -> {
              assertThat(l.metadata()).contains("\"oldMaxDifficulty\"").contains("LOW");
              assertThat(l.metadata()).contains("\"newMaxDifficulty\"").contains("HIGH");
              assertThat(l.description()).contains("맡을 수 있는 난이도 변경");
            });
  }

  @Test
  void audit_omitsWhenUnchanged() throws Exception {
    Map<String, Object> body = new HashMap<>();
    body.put("name", "다른이름");
    putAgent(agent, agentUsername, body).andExpect(status().isNoContent());
    List<AuditLogResponse> logs =
        auditLogService.findByResource("AGENT_RENAMED", "user", String.valueOf(agent));
    assertThat(logs).hasSize(1);
    assertThat(logs.get(0).metadata()).doesNotContain("MaxDifficulty");
  }

  @Test
  void human_row_400() throws Exception {
    Map<String, Object> body = new HashMap<>();
    body.put("maxDifficulty", "HIGH");
    putAgent(admin, "human-x", body).andExpect(status().isBadRequest());
  }

  @Test
  void cross_tenant_404() throws Exception {
    long otherTenant = TestFixtures.createTenant(dsl, "ACTIVE");
    long foreign = TestFixtures.createAgentNoToken(dsl);
    TestFixtures.addMember(dsl, foreign, otherTenant);
    Map<String, Object> body = new HashMap<>();
    body.put("maxDifficulty", "HIGH");
    putAgent(foreign, "foreign-x", body).andExpect(status().isNotFound());
    TenantContext.set(1L);
    assertThat(
            dsl.select(USER.AGENT_MAX_DIFFICULTY)
                .from(USER)
                .where(USER.ID.eq(foreign))
                .fetchOne(USER.AGENT_MAX_DIFFICULTY))
        .isNull();
  }
}
