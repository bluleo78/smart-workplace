package com.workplace.auth.controller;

import static com.workplace.jooq.Tables.USER;
import static org.assertj.core.api.Assertions.assertThat;
import static org.springframework.security.test.web.servlet.request.SecurityMockMvcRequestPostProcessors.authentication;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.put;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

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
 * WP-455 — 관리자가 AI 의 설명(역할)을 적고 고치는 API 통합 테스트. 이름 변경 요청(PUT /admin/agents/{id})에 함께 실려 저장되고, 에이전트
 * 목록에 그대로 돌아오며, 비우면 지워지고 빠지면 그대로 두며 500자를 넘으면 400 으로 거른다.
 */
@Transactional
class AdminAgentDescriptionControllerTest extends IntegrationTestBase {

  @Autowired MockMvc mvc;
  @Autowired DSLContext dsl;
  @Autowired ObjectMapper objectMapper;

  private long admin;
  private long agent;
  private String agentUsername;

  @BeforeEach
  void seed() {
    TenantContext.set(1L);
    admin = TestFixtures.createHuman(dsl);
    TestFixtures.grantRole(dsl, admin, "ADMIN"); // WP-729: AI 관리는 ADMIN 만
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

  private ResultActions putIdentity(String description) throws Exception {
    Map<String, Object> body = new HashMap<>();
    body.put("description", description);
    return putIdentity(body);
  }

  /** username·name 은 그대로 두고 나머지 필드만 body 로 보낸다 — description 을 빼는 옛 화면 요청도 재현한다. */
  private ResultActions putIdentity(Map<String, Object> body) throws Exception {
    body.put("username", agentUsername);
    body.put("name", "리뷰봇");
    return putRaw(body);
  }

  /** WP-2381: username·name 을 덧붙이지 않고 body 를 그대로 PUT 한다. */
  private ResultActions putRaw(Map<String, Object> body) throws Exception {
    // 요청 필터 체인이 끝나면 TenantContext 가 비워지므로 호출마다 tenant#1 로 다시 맞춘다.
    TenantContext.set(1L);
    return mvc.perform(
        put("/api/v1/admin/agents/" + agent)
            .with(authentication(adminAuth()))
            .contentType(MediaType.APPLICATION_JSON)
            .content(objectMapper.writeValueAsString(body)));
  }

  private String nameOf() {
    return dsl.select(USER.NAME).from(USER).where(USER.ID.eq(agent)).fetchOne(USER.NAME);
  }

  private String usernameOf() {
    return dsl.select(USER.USERNAME).from(USER).where(USER.ID.eq(agent)).fetchOne(USER.USERNAME);
  }

  private UsernamePasswordAuthenticationToken adminAuth() {
    return WebSessionAuth.of(admin, List.of(new SimpleGrantedAuthority("user:write")));
  }

  private String descriptionOf() {
    return dsl.select(USER.DESCRIPTION)
        .from(USER)
        .where(USER.ID.eq(agent))
        .fetchOne(USER.DESCRIPTION);
  }

  @Test
  void 설명을_저장하면_앞뒤_공백을_걷고_목록에_그대로_돌아온다() throws Exception {
    putIdentity("  코드 리뷰를 맡습니다.  ").andExpect(status().isNoContent());
    assertThat(descriptionOf()).isEqualTo("코드 리뷰를 맡습니다.");

    TenantContext.set(1L);
    mvc.perform(get("/api/v1/admin/agents").with(authentication(adminAuth())))
        .andExpect(status().isOk())
        .andExpect(jsonPath("$[?(@.id == " + agent + ")].description").value("코드 리뷰를 맡습니다."));
  }

  @Test
  void 설명을_비우면_지워진다() throws Exception {
    putIdentity("코드 리뷰를 맡습니다.").andExpect(status().isNoContent());
    putIdentity("   ").andExpect(status().isNoContent());
    assertThat(descriptionOf()).isNull();
  }

  @Test
  void 설명_칸이_빠진_요청은_설명을_그대로_둔다() throws Exception {
    // 설명 칸을 모르는 옛 화면(배포 중·캐시된 PWA)이 이름만 바꿔도 다른 AI 가 읽는 설명이 지워지면 안 된다.
    putIdentity("코드 리뷰를 맡습니다.").andExpect(status().isNoContent());
    putIdentity(new HashMap<>()).andExpect(status().isNoContent());
    assertThat(descriptionOf()).isEqualTo("코드 리뷰를 맡습니다.");
  }

  /** WP-2381: 아이디·이름이 둘 다 빠진 요청은 둘 다 그대로 두고 설명만 바꾼다. */
  @Test
  void 아이디와_이름이_빠진_요청은_둘_다_그대로_둔다() throws Exception {
    putIdentity(new HashMap<>()).andExpect(status().isNoContent()); // name = 리뷰봇 으로 맞춤
    putRaw(Map.of("description", "새 설명")).andExpect(status().isNoContent());
    assertThat(usernameOf()).isEqualTo(agentUsername);
    assertThat(nameOf()).isEqualTo("리뷰봇");
    assertThat(descriptionOf()).isEqualTo("새 설명");
  }

  @Test
  void 이름만_보내면_아이디와_설명은_그대로() throws Exception {
    putIdentity("옛 설명").andExpect(status().isNoContent());
    putRaw(Map.of("name", "새이름")).andExpect(status().isNoContent());
    assertThat(usernameOf()).isEqualTo(agentUsername);
    assertThat(nameOf()).isEqualTo("새이름");
    assertThat(descriptionOf()).isEqualTo("옛 설명");
  }

  @Test
  void 이름이_공백뿐이면_400() throws Exception {
    putRaw(Map.of("name", "   ")).andExpect(status().isBadRequest());
    putRaw(Map.of("name", "")).andExpect(status().isBadRequest());
    // 전각 공백·NBSP 만 있는 이름도 같은 검증 오류로 거른다(WP-2381 — 패턴의 (?U)).
    putRaw(Map.of("name", "\u3000\u00A0"))
        .andExpect(status().isBadRequest())
        .andExpect(jsonPath("$.errors.name").value("이름을 입력하세요"));
    // 아이디가 공백뿐이어도 400(ASCII 패턴이 공백을 거른다).
    putRaw(Map.of("username", "   ")).andExpect(status().isBadRequest());
  }

  @Test
  void 아이디가_빈_문자열이면_400() throws Exception {
    putRaw(Map.of("username", "")).andExpect(status().isBadRequest());
  }

  @Test
  void 설명이_500자를_넘으면_400() throws Exception {
    putIdentity("가".repeat(501)).andExpect(status().isBadRequest());
    assertThat(descriptionOf()).isNull();
  }

  /**
   * WP-670: 에이전트 이름은 저장 한도(user.name 50자)와 같은 50자까지 — 넘으면 409 「Data integrity violation」이 아니라 400
   * 필드 오류.
   */
  @Test
  void 에이전트_생성_이름이_50자를_넘으면_400() throws Exception {
    TenantContext.set(1L);
    Map<String, Object> body = new HashMap<>();
    body.put("username", "bot670" + System.nanoTime() % 100000);
    body.put("name", "에".repeat(51));
    body.put("email", "bot670-" + System.nanoTime() % 100000 + "@x.io");
    mvc.perform(
            post("/api/v1/admin/agents")
                .with(authentication(adminAuth()))
                .contentType(MediaType.APPLICATION_JSON)
                .content(objectMapper.writeValueAsString(body)))
        .andExpect(status().isBadRequest())
        .andExpect(jsonPath("$.errors.name").value("이름은 50자 이하로 입력하세요"));
  }

  /** WP-671: 제로폭 문자만 있는 에이전트 이름은 만들 때·바꿀 때 모두 거절하고, 앞뒤 제로폭은 걷어 저장한다(구성원 이름과 같은 규칙). */
  @Test
  void 에이전트_이름이_제로폭_문자뿐이면_400_앞뒤는_다듬는다() throws Exception {
    TenantContext.set(1L);
    Map<String, Object> body = new HashMap<>();
    body.put("username", "bot671" + System.nanoTime() % 100000);
    body.put("name", "\u200B\u200B");
    body.put("email", "bot671-" + System.nanoTime() % 100000 + "@x.io");
    mvc.perform(
            post("/api/v1/admin/agents")
                .with(authentication(adminAuth()))
                .contentType(MediaType.APPLICATION_JSON)
                .content(objectMapper.writeValueAsString(body)))
        .andExpect(status().isBadRequest())
        .andExpect(jsonPath("$.message").value("이름을 입력해 주세요"));

    TenantContext.set(1L);
    Map<String, Object> rename = new HashMap<>();
    rename.put("username", agentUsername);
    rename.put("name", "\u200B\u200B");
    mvc.perform(
            put("/api/v1/admin/agents/" + agent)
                .with(authentication(adminAuth()))
                .contentType(MediaType.APPLICATION_JSON)
                .content(objectMapper.writeValueAsString(rename)))
        .andExpect(status().isBadRequest())
        .andExpect(jsonPath("$.message").value("이름을 입력해 주세요"));

    TenantContext.set(1L);
    rename.put("name", "\u200B 리뷰봇 \u200B");
    mvc.perform(
            put("/api/v1/admin/agents/" + agent)
                .with(authentication(adminAuth()))
                .contentType(MediaType.APPLICATION_JSON)
                .content(objectMapper.writeValueAsString(rename)))
        .andExpect(status().is2xxSuccessful());
    assertThat(dsl.select(USER.NAME).from(USER).where(USER.ID.eq(agent)).fetchOne(USER.NAME))
        .isEqualTo("리뷰봇");
  }
}
