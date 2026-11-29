package com.workplace.auth.controller;

import static com.workplace.jooq.Tables.ROLE;
import static com.workplace.jooq.Tables.USER;
import static com.workplace.jooq.Tables.USER_ROLE;
import static org.springframework.security.test.web.servlet.request.SecurityMockMvcRequestPostProcessors.authentication;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.put;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import com.workplace.auth.dto.ProviderConfig;
import com.workplace.auth.dto.RegisterAssistantCredentialRequest;
import com.workplace.global.tenant.TenantContext;
import com.workplace.support.IntegrationTestBase;
import java.util.HashMap;
import java.util.Map;
import java.util.UUID;
import org.jooq.DSLContext;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.http.MediaType;
import org.springframework.security.authentication.UsernamePasswordAuthenticationToken;
import org.springframework.security.core.Authentication;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.ResultActions;
import org.springframework.transaction.annotation.Transactional;
import tools.jackson.databind.ObjectMapper;

/**
 * 멀티 프로바이더(#opencode) 확장: MyAssistantController `PUT /credential` 통합 테스트 — 구 `/token` 경로는
 * 제거되었다(하위호환 라우트 없음).
 */
@Transactional
class MyAssistantControllerTest extends IntegrationTestBase {

  @Autowired MockMvc mvc;
  @Autowired ObjectMapper objectMapper;
  @Autowired DSLContext dsl;

  /** 개인 비서 최초 등록은 신규 AGENT 멤버십 프로비저닝에 active 테넌트 컨텍스트가 필요 — 인증된 요청을 시뮬레이트. */
  @BeforeEach
  void setTenant() {
    TenantContext.set(1L);
  }

  @AfterEach
  void clearTenant() {
    TenantContext.clear();
  }

  private Authentication authWith(Long userId) {
    return new UsernamePasswordAuthenticationToken(userId, "n/a", java.util.List.of());
  }

  @Test
  void register_credential_생략시_anthropic_하위호환_204() throws Exception {
    Long human = createHumanUserForTest();
    var req =
        new RegisterAssistantCredentialRequest(null, "X".repeat(64), null, null, "내 토큰", null);
    mvc.perform(
            put("/api/v1/users/me/assistant/credential")
                .with(authentication(authWith(human)))
                .contentType(MediaType.APPLICATION_JSON)
                .content(objectMapper.writeValueAsString(req)))
        .andExpect(status().isNoContent());

    mvc.perform(get("/api/v1/users/me/assistant").with(authentication(authWith(human))))
        .andExpect(status().isOk())
        .andExpect(jsonPath("$.configured").value(true))
        .andExpect(jsonPath("$.provider").value("anthropic"))
        .andExpect(jsonPath("$.baseUrl").doesNotExist());
  }

  @Test
  void register_credential_opencode_등록시_상태에_provider와_baseUrl_반영() throws Exception {
    Long human = createHumanUserForTest();
    var config =
        new ProviderConfig(
            "openai", null, Map.of("baseURL", "https://api.example.com/v1", "apiKey", "sk-xxxx"));
    var req =
        new RegisterAssistantCredentialRequest(
            "opencode", null, config, "gpt-4.1", "opencode", null);
    mvc.perform(
            put("/api/v1/users/me/assistant/credential")
                .with(authentication(authWith(human)))
                .contentType(MediaType.APPLICATION_JSON)
                .content(objectMapper.writeValueAsString(req)))
        .andExpect(status().isNoContent());

    mvc.perform(get("/api/v1/users/me/assistant").with(authentication(authWith(human))))
        .andExpect(status().isOk())
        .andExpect(jsonPath("$.configured").value(true))
        .andExpect(jsonPath("$.provider").value("opencode"))
        .andExpect(jsonPath("$.baseUrl").value("https://api.example.com/v1"))
        .andExpect(jsonPath("$.model").value("gpt-4.1"));
  }

  @Test
  void register_credential_opencode_model_누락시_400() throws Exception {
    Long human = createHumanUserForTest();
    var config =
        new ProviderConfig(
            "openai", null, Map.of("baseURL", "https://api.example.com/v1", "apiKey", "sk-xxxx"));
    var req = new RegisterAssistantCredentialRequest("opencode", null, config, null, null, null);
    mvc.perform(
            put("/api/v1/users/me/assistant/credential")
                .with(authentication(authWith(human)))
                .contentType(MediaType.APPLICATION_JSON)
                .content(objectMapper.writeValueAsString(req)))
        .andExpect(status().isBadRequest());
  }

  /**
   * 웹이 Gen:iA 로그인 성공 후 보내는 등록 본문(WP-2174) —
   * providerConfig(providerId='genia')·model·geniaLogin{email, expiresAt} 을 그대로 실어 온다. JSON 본문으로 보내
   * 등록 DTO 가 바뀌기 전에도 테스트가 컴파일되게 한다.
   */
  private String geniaLoginRegisterBody(String model, String email, String expiresAt)
      throws Exception {
    return geniaLoginRegisterBody(model, email, expiresAt, null);
  }

  /**
   * vision(이미지 입력 지정, WP-250)까지 실을 수 있는 Gen:iA 등록 본문 — null 이면 키를 생략한다(자동 감지). 「다시 로그인」 재등록이 지정을
   * 승계하는 꼴(WP-2174 리뷰 Important)을 여기서 흉내낸다.
   */
  private String geniaLoginRegisterBody(String model, String email, String expiresAt, Object vision)
      throws Exception {
    Map<String, Object> providerConfig = new HashMap<>();
    providerConfig.put("providerId", "genia");
    // ModelBaseUrlGuard 는 fail-closed(DNS 실패 시 400) — 테스트 환경에서 풀리는 호스트를 쓴다.
    providerConfig.put(
        "options", Map.of("baseURL", "https://api.example.com/v1", "apiKey", "sk-xxxx"));
    if (vision != null) providerConfig.put("vision", vision);
    return objectMapper.writeValueAsString(
        Map.of(
            "provider",
            "opencode",
            "model",
            model,
            "label",
            "Gen:iA",
            "providerConfig",
            providerConfig,
            "geniaLogin",
            Map.of("email", email, "expiresAt", expiresAt)));
  }

  /** 상태 조회 — 개인 비서 상태 응답을 공용으로 읽는다. */
  private ResultActions statusOf(Long human) throws Exception {
    return mvc.perform(get("/api/v1/users/me/assistant").with(authentication(authWith(human))))
        .andExpect(status().isOk());
  }

  @Test // WP-2174: geniaLogin 실은 등록 → 자격증명 메타 3칸이 상태 응답에 그대로 노출된다
  void register_withGeniaLogin_writesMetaAndStatusExposesIt() throws Exception {
    Long human = createHumanUserForTest();

    mvc.perform(
            put("/api/v1/users/me/assistant/credential")
                .with(authentication(authWith(human)))
                .contentType(MediaType.APPLICATION_JSON)
                .content(
                    geniaLoginRegisterBody(
                        "genia/gpt-6-luna", "user@genia.example", "2027-05-01T00:00:00Z")))
        .andExpect(status().isNoContent());

    statusOf(human)
        .andExpect(jsonPath("$.loginSource").value("genia"))
        .andExpect(jsonPath("$.loginEmail").value("user@genia.example"))
        .andExpect(jsonPath("$.loginExpiresAt").value("2027-05-01T00:00:00Z"));
  }

  @Test // WP-2174(Review Focus 4): 다른 provider 로 재등록하면 옛 genia 메타가 남지 않는다
  void register_withoutGeniaLogin_clearsMeta() throws Exception {
    Long human = createHumanUserForTest();
    // 메타가 먼저 실제로 기록돼야 「지워짐」이 의미가 있다.
    mvc.perform(
            put("/api/v1/users/me/assistant/credential")
                .with(authentication(authWith(human)))
                .contentType(MediaType.APPLICATION_JSON)
                .content(
                    geniaLoginRegisterBody(
                        "genia/gpt-6-luna", "user@genia.example", "2027-05-01T00:00:00Z")))
        .andExpect(status().isNoContent());
    statusOf(human).andExpect(jsonPath("$.loginSource").value("genia"));

    // 메타 없는 다른 provider(anthropic) 재등록 — revoke+insert 로 새 행을 세우므로 메타 셋 다 없어진다.
    var anthropic =
        new RegisterAssistantCredentialRequest(null, "X".repeat(64), null, null, "다른 연결", null);
    mvc.perform(
            put("/api/v1/users/me/assistant/credential")
                .with(authentication(authWith(human)))
                .contentType(MediaType.APPLICATION_JSON)
                .content(objectMapper.writeValueAsString(anthropic)))
        .andExpect(status().isNoContent());

    statusOf(human)
        .andExpect(jsonPath("$.loginSource").doesNotExist())
        .andExpect(jsonPath("$.loginEmail").doesNotExist())
        .andExpect(jsonPath("$.loginExpiresAt").doesNotExist());
  }

  @Test // WP-2174: providerId 가 genia 가 아닌 연결에 실은 geniaLogin 은 메타로 남기지 않는다(「Gen:iA 로그인」 배지가 그 연결을
  // 오도하지 않게)
  void register_geniaLoginWithOtherProviderId_doesNotRecordMeta() throws Exception {
    Long human = createHumanUserForTest();
    Map<String, Object> providerConfig = new HashMap<>();
    providerConfig.put("providerId", "openai");
    providerConfig.put(
        "options", Map.of("baseURL", "https://api.example.com/v1", "apiKey", "sk-xxxx"));
    String body =
        objectMapper.writeValueAsString(
            Map.of(
                "provider",
                "opencode",
                "model",
                "genia/gpt-6-luna",
                "providerConfig",
                providerConfig,
                "geniaLogin",
                Map.of("email", "user@genia.example", "expiresAt", "2027-05-01T00:00:00Z")));

    mvc.perform(
            put("/api/v1/users/me/assistant/credential")
                .with(authentication(authWith(human)))
                .contentType(MediaType.APPLICATION_JSON)
                .content(body))
        .andExpect(status().isNoContent());

    statusOf(human)
        .andExpect(jsonPath("$.loginSource").doesNotExist())
        .andExpect(jsonPath("$.loginEmail").doesNotExist())
        .andExpect(jsonPath("$.loginExpiresAt").doesNotExist());
  }

  @Test // WP-2174(완료 기준 6, Review Focus 3): 같은 모델로 geniaLogin 만 바꿔 재등록 → 만료일만 갱신
  void register_againWithGeniaLogin_updatesExpiresOnly_whenModelUnchanged() throws Exception {
    Long human = createHumanUserForTest();
    mvc.perform(
            put("/api/v1/users/me/assistant/credential")
                .with(authentication(authWith(human)))
                .contentType(MediaType.APPLICATION_JSON)
                .content(
                    geniaLoginRegisterBody(
                        "genia/gpt-6-luna", "user@genia.example", "2027-05-01T00:00:00Z")))
        .andExpect(status().isNoContent());
    // 사용자가 고른 생각 깊이·이름 — 다시 로그인(재등록) 후에도 그대로여야 한다.
    mvc.perform(
            put("/api/v1/users/me/assistant/settings")
                .with(authentication(authWith(human)))
                .contentType(MediaType.APPLICATION_JSON)
                .content("{\"thinkingDepth\":\"MAX\"}"))
        .andExpect(status().isNoContent());
    // 이름 변경은 active 테넌트를 요구한다 — JwtAuthenticationFilter 가 요청마다 ThreadLocal 을 비우므로
    // 이 요청 직전에 다시 세운다(AdminAgent*Test 와 같은 패턴).
    TenantContext.set(1L);
    mvc.perform(
            put("/api/v1/users/me/assistant/name")
                .with(authentication(authWith(human)))
                .contentType(MediaType.APPLICATION_JSON)
                .content("{\"name\":\"그대로 비서\"}"))
        .andExpect(status().isNoContent());

    // 같은 모델·같은 로그인, 만료일만 새 값으로 재등록.
    mvc.perform(
            put("/api/v1/users/me/assistant/credential")
                .with(authentication(authWith(human)))
                .contentType(MediaType.APPLICATION_JSON)
                .content(
                    geniaLoginRegisterBody(
                        "genia/gpt-6-luna", "user@genia.example", "2028-06-02T00:00:00Z")))
        .andExpect(status().isNoContent());

    statusOf(human)
        .andExpect(jsonPath("$.model").value("genia/gpt-6-luna"))
        .andExpect(jsonPath("$.thinkingDepth").value("MAX"))
        .andExpect(jsonPath("$.name").value("그대로 비서"))
        .andExpect(jsonPath("$.loginSource").value("genia"))
        .andExpect(jsonPath("$.loginEmail").value("user@genia.example"))
        .andExpect(jsonPath("$.loginExpiresAt").value("2028-06-02T00:00:00Z"));
  }

  /**
   * WP-2174(리뷰 Important): 「다시 로그인」 재등록이 providerConfig.vision 을 실으면 이미지 입력 지정도 그대로 남는다 — 자격증명은
   * revoke+insert 로 새 행을 세우므로, 웹이 지정을 승계해 보내는 꼴(지금 모델 키의 boolean 맵)이 서버에 저장·노출됨을 끝에서 끝까지 확인한다.
   */
  @Test
  void register_againWithGeniaLogin_keepsVision_whenSentInPayload() throws Exception {
    Long human = createHumanUserForTest();
    // 처음 등록 — 연결됨 화면의 이미지 입력 지정(지금 모델은 볼 수 없음)까지 함께 보낸다.
    mvc.perform(
            put("/api/v1/users/me/assistant/credential")
                .with(authentication(authWith(human)))
                .contentType(MediaType.APPLICATION_JSON)
                .content(
                    geniaLoginRegisterBody(
                        "genia/gpt-6-luna",
                        "user@genia.example",
                        "2027-05-01T00:00:00Z",
                        Map.of("genia/gpt-6-luna", false))))
        .andExpect(status().isNoContent());
    statusOf(human).andExpect(jsonPath("$.vision").value(false));

    // 같은 모델로 다시 로그인 재등록 — 지정을 실어 보내므로 새 행에도 남는다(만료일만 갱신).
    mvc.perform(
            put("/api/v1/users/me/assistant/credential")
                .with(authentication(authWith(human)))
                .contentType(MediaType.APPLICATION_JSON)
                .content(
                    geniaLoginRegisterBody(
                        "genia/gpt-6-luna",
                        "user@genia.example",
                        "2028-06-02T00:00:00Z",
                        Map.of("genia/gpt-6-luna", false))))
        .andExpect(status().isNoContent());

    statusOf(human)
        .andExpect(jsonPath("$.model").value("genia/gpt-6-luna"))
        .andExpect(jsonPath("$.vision").value(false))
        .andExpect(jsonPath("$.loginExpiresAt").value("2028-06-02T00:00:00Z"));
  }

  private Long createHumanUserForTest() {
    String suffix = UUID.randomUUID().toString().substring(0, 8);
    Long id =
        dsl.insertInto(USER)
            .set(USER.USERNAME, "human-" + suffix)
            .set(USER.NAME, "human")
            .set(USER.EMAIL, "human-" + suffix + "@example.com")
            .set(USER.KIND, "HUMAN")
            .returning(USER.ID)
            .fetchOne()
            .getId();
    dsl.update(USER).set(USER.PASSWORD, "pw").where(USER.ID.eq(id)).execute();
    Long roleId = dsl.select(ROLE.ID).from(ROLE).where(ROLE.NAME.eq("USER")).fetchOne(ROLE.ID);
    dsl.insertInto(USER_ROLE).set(USER_ROLE.USER_ID, id).set(USER_ROLE.ROLE_ID, roleId).execute();
    return id;
  }
}
