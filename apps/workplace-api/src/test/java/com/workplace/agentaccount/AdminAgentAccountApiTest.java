package com.workplace.agentaccount;

import static com.workplace.jooq.Tables.AUDIT_LOG;
import static com.workplace.support.TestFixtures.BOM;
import static com.workplace.support.TestFixtures.NBSP;
import static com.workplace.support.TestFixtures.ZWSP;
import static org.assertj.core.api.Assertions.assertThat;
import static org.springframework.security.test.web.servlet.request.SecurityMockMvcRequestPostProcessors.authentication;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.delete;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.patch;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.put;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import com.workplace.agentaccount.dto.AgentAccountRequest;
import com.workplace.agentaccount.dto.AgentAccountUpdateRequest;
import com.workplace.agentaccount.repository.AgentAccountBindingRepository;
import com.workplace.agentaccount.repository.AgentAccountRepository;
import com.workplace.agentaccount.service.AgentAccountService;
import com.workplace.auth.dto.ProviderConfig;
import com.workplace.global.security.EncryptionService;
import com.workplace.global.tenant.TenantContext;
import com.workplace.support.IntegrationTestBase;
import com.workplace.support.TestFixtures;
import com.workplace.support.WebSessionAuth;
import java.nio.charset.StandardCharsets;
import java.util.Base64;
import java.util.List;
import java.util.Map;
import java.util.stream.Stream;
import org.jooq.DSLContext;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.MethodSource;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.http.MediaType;
import org.springframework.security.core.Authentication;
import org.springframework.security.core.authority.SimpleGrantedAuthority;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.ResultActions;
import org.springframework.test.web.servlet.request.MockHttpServletRequestBuilder;
import org.springframework.transaction.annotation.Transactional;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.ObjectMapper;

/**
 * WP-1448 AI 계정 목록 관리자 API 통합 테스트 — 등록(원문은 응답에 없음·종류별 검증), 목록의 쓰는 AI, 라벨만/원문 교체 수정, 폐기(쓰는 AI 가 있으면
 * 409), 같은 키 중복 등록 409, 다른 워크스페이스 계정 404, 관리자 아님 403. 키 값은 모두 가짜다.
 */
@Transactional
class AdminAgentAccountApiTest extends IntegrationTestBase {

  private static final String BASE = "/api/v1/admin/agent-accounts";
  private static final String TOKEN = "sk-ant-oat01-" + "F".repeat(40);

  @Autowired MockMvc mvc;
  @Autowired ObjectMapper om;
  @Autowired DSLContext dsl;
  @Autowired AgentAccountRepository accounts;
  @Autowired AgentAccountBindingRepository bindings;
  @Autowired EncryptionService encryptionService;

  private long admin;

  /** 워크스페이스 1 의 관리자를 시드한다. */
  @BeforeEach
  void seed() {
    TenantContext.set(1L);
    admin = TestFixtures.activeMemberOfCurrentTenant(dsl, TestFixtures.createHuman(dsl));
    TestFixtures.grantRole(dsl, admin, "ADMIN");
  }

  /** 웹 로그인 세션 인증(user:write) — 쓰기 API 가 @RequireWebSession 이다. */
  private Authentication auth(long userId) {
    return WebSessionAuth.of(userId, List.of(new SimpleGrantedAuthority("user:write")));
  }

  /** 요청 필터가 끝나면 TenantContext 가 비워지므로 매 호출 전에 테넌트를 다시 맞춘다. */
  private ResultActions call(MockHttpServletRequestBuilder b, long caller) throws Exception {
    TenantContext.set(1L);
    return mvc.perform(b.with(authentication(auth(caller))));
  }

  private ResultActions register(AgentAccountRequest req) throws Exception {
    return call(
        post(BASE).contentType(MediaType.APPLICATION_JSON).content(om.writeValueAsString(req)),
        admin);
  }

  private ResultActions update(long id, AgentAccountUpdateRequest req) throws Exception {
    return call(
        patch(BASE + "/" + id)
            .contentType(MediaType.APPLICATION_JSON)
            .content(om.writeValueAsString(req)),
        admin);
  }

  private JsonNode json(ResultActions r) throws Exception {
    return om.readTree(r.andReturn().getResponse().getContentAsString());
  }

  private long registerAnthropic(String token, String label) throws Exception {
    return json(register(new AgentAccountRequest("anthropic", token, null, label, null, null))
            .andExpect(status().isCreated()))
        .get("id")
        .asLong();
  }

  /** 가짜 id_token — 본문에 email 만 둔 서명 없는 JWT 모양. */
  private static String fakeIdToken(String email) {
    Base64.Encoder enc = Base64.getUrlEncoder().withoutPadding();
    String header = enc.encodeToString("{\"alg\":\"none\"}".getBytes(StandardCharsets.UTF_8));
    String body =
        enc.encodeToString(("{\"email\":\"" + email + "\"}").getBytes(StandardCharsets.UTF_8));
    return header + "." + body + ".sig";
  }

  /** Codex 가 남기는 auth.json 모양(가짜 값). */
  private static String chatgptAuthJson(String email, String accountId) {
    return chatgptAuthJson(email, accountId, "fake-refresh-SECRET");
  }

  /** 갱신 토큰까지 고르는 auth.json(가짜 값) — 같은 로그인의 다른 갱신본을 만들 때 쓴다. */
  private static String chatgptAuthJson(String email, String accountId, String refresh) {
    return "{\"auth_mode\":\"chatgpt\",\"OPENAI_API_KEY\":null,"
        + "\"tokens\":{\"id_token\":\""
        + fakeIdToken(email)
        + "\",\"access_token\":\"fake-access\",\"refresh_token\":\""
        + refresh
        + "\","
        + "\"account_id\":\""
        + accountId
        + "\"},\"last_refresh\":\"2026-11-01T00:00:00Z\"}";
  }

  private long secretVersion(long id) {
    return accounts.findActive(id).orElseThrow().secretVersion();
  }

  @Test
  void registerAnthropicReturnsMetaWithoutSecret() throws Exception {
    ResultActions r =
        register(new AgentAccountRequest("anthropic", TOKEN, null, "팀 구독", null, null))
            .andExpect(status().isCreated())
            .andExpect(jsonPath("$.provider").value("anthropic"))
            .andExpect(jsonPath("$.label").value("팀 구독"))
            .andExpect(jsonPath("$.status").value("ACTIVE"))
            .andExpect(jsonPath("$.agents").isEmpty());

    assertThat(r.andReturn().getResponse().getContentAsString()).doesNotContain(TOKEN);
  }

  @Test
  void registerWithoutLabelUsesProviderLabel() throws Exception {
    register(new AgentAccountRequest("anthropic", TOKEN, null, " ", null, null))
        .andExpect(status().isCreated())
        .andExpect(jsonPath("$.label").value("Claude 구독 계정"));
  }

  @Test
  void registerChatgptNormalizesLoginInfo() throws Exception {
    register(new AgentAccountRequest("chatgpt", null, null, null, "{\"nope\":1}", null))
        .andExpect(status().isBadRequest());

    ResultActions ok =
        register(
                new AgentAccountRequest(
                    "chatgpt", null, null, "코덱스", chatgptAuthJson("a@example.test", "acc-1"), null))
            .andExpect(status().isCreated())
            .andExpect(jsonPath("$.provider").value("chatgpt"))
            .andExpect(jsonPath("$.accountEmail").value("a@example.test"))
            .andExpect(jsonPath("$.lastRefreshedAt").value("2026-11-01T00:00:00Z"));
    assertThat(ok.andReturn().getResponse().getContentAsString())
        .doesNotContain("fake-refresh-SECRET");
  }

  /** Gemini(Antigravity) 로그인 파일 원문(가짜 값) — 중첩 키(auth_method·unified)를 포함한다. */
  private static final String GEMINI_JSON =
      "{\"token\":{\"access_token\":\"a\",\"refresh_token\":\"secret-refresh-xyz\","
          + "\"expiry\":\"2026-12-16T05:00:00Z\"},\"auth_method\":\"oauth\",\"unified\":{\"x\":1}}";

  private ResultActions registerGemini(String loginInfo) throws Exception {
    return register(new AgentAccountRequest("gemini", null, null, null, loginInfo, null));
  }

  @Test
  void registerGemini_created_listedAsGeminiLogin() throws Exception {
    JsonNode created =
        json(
            registerGemini(GEMINI_JSON)
                .andExpect(status().isCreated())
                .andExpect(jsonPath("$.provider").value("gemini"))
                .andExpect(jsonPath("$.label").value("Gemini 로그인 계정")));
    long id = created.get("id").asLong();
    assertThat(om.writeValueAsString(created)).doesNotContain("secret-refresh-xyz");

    JsonNode list = json(call(get(BASE), admin).andExpect(status().isOk()));
    JsonNode listed = null;
    for (JsonNode n : list) if (n.get("id").asLong() == id) listed = n;
    assertThat(listed).isNotNull();
    assertThat(listed.get("provider").asString()).isEqualTo("gemini");
  }

  @Test
  void registerGemini_storedPlaintextKeepsKeys() throws Exception {
    long id = json(registerGemini(GEMINI_JSON).andExpect(status().isCreated())).get("id").asLong();

    var row = accounts.findActive(id).orElseThrow();
    JsonNode stored = om.readTree(encryptionService.decrypt(row.encryptedSecret()));
    JsonNode in = om.readTree(GEMINI_JSON);
    assertThat(stored).isEqualTo(in);
    assertThat(stored.get("token").has("expiry")).isTrue();
    assertThat(stored.get("unified").has("x")).isTrue();
  }

  /** macOS 키체인 원문(go-keyring-base64:<base64>)을 보내도 푼 JSON 을 정규화해 저장한다(WP-3010). */
  @Test
  void registerGemini_keychainRaw_storedDecoded() throws Exception {
    String raw =
        "go-keyring-base64:"
            + Base64.getEncoder().encodeToString(GEMINI_JSON.getBytes(StandardCharsets.UTF_8));
    long id =
        json(registerGemini(raw)
                .andExpect(status().isCreated())
                .andExpect(jsonPath("$.provider").value("gemini")))
            .get("id")
            .asLong();

    var row = accounts.findActive(id).orElseThrow();
    JsonNode stored = om.readTree(encryptionService.decrypt(row.encryptedSecret()));
    assertThat(stored).isEqualTo(om.readTree(GEMINI_JSON));
  }

  /** 앞붙이 뒤 base64 가 깨졌으면 400 과 Gemini 아님 문구 — 입력은 싣지 않는다. */
  @Test
  void registerGemini_keychainBrokenBase64_400() throws Exception {
    String body =
        registerGemini("go-keyring-base64:!!!secret-refresh-xyz")
            .andExpect(status().isBadRequest())
            .andReturn()
            .getResponse()
            .getContentAsString();
    assertThat(body)
        .contains("Gemini 로그인 정보가 아니에요 — agy login 으로 로그인해 주세요.")
        .doesNotContain("secret-refresh-xyz");
  }

  @Test
  void registerGemini_badInputs_400() throws Exception {
    String noRefresh = "{\"token\":{\"access_token\":\"secret-refresh-xyz\"}}";
    String chatgpt = "{\"tokens\":{\"refresh_token\":\"secret-refresh-xyz\"}}";
    String[][] cases = {
      {noRefresh, "로그인을 이어 갈 정보(갱신 토큰)가 없어요 — agy login 을 다시 해 주세요."},
      {chatgpt, "ChatGPT 로그인 정보예요 — Gemini 로그인 정보를 넣어 주세요."},
      {"not json secret-refresh-xyz", "로그인 정보를 읽지 못했어요 — 파일 내용을 빠짐없이 붙여 넣어 주세요."}
    };
    for (String[] c : cases) {
      String body =
          registerGemini(c[0])
              .andExpect(status().isBadRequest())
              .andReturn()
              .getResponse()
              .getContentAsString();
      assertThat(body).contains(c[1]).doesNotContain("secret-refresh-xyz");
    }
  }

  @Test
  void registerChatgpt_withGeminiFile_400() throws Exception {
    String body =
        register(new AgentAccountRequest("chatgpt", null, null, null, GEMINI_JSON, null))
            .andExpect(status().isBadRequest())
            .andReturn()
            .getResponse()
            .getContentAsString();
    assertThat(body)
        .contains("Gemini 로그인 정보예요 — ChatGPT 로그인 정보를 넣어 주세요.")
        .doesNotContain("secret-refresh-xyz");
  }

  @Test
  void registerGemini_twice_409() throws Exception {
    registerGemini(GEMINI_JSON).andExpect(status().isCreated());
    registerGemini(GEMINI_JSON)
        .andExpect(status().isConflict())
        .andExpect(jsonPath("$.errors.code").value("AGENT_ACCOUNT_DUPLICATE"));
  }

  /** agy 가 access token·expiry 만 갱신한 같은 로그인 파일을 다시 넣어도 refresh token 이 같으면 같은 계정(409)이다. */
  @Test
  void registerGemini_sameRefreshAfterAccessTokenRefresh_409() throws Exception {
    registerGemini(GEMINI_JSON).andExpect(status().isCreated());
    String refreshed =
        GEMINI_JSON
            .replace("\"access_token\":\"a\"", "\"access_token\":\"b\"")
            .replace("2026-12-16T05:00:00Z", "2026-12-16T06:00:00Z");
    registerGemini(refreshed)
        .andExpect(status().isConflict())
        .andExpect(jsonPath("$.errors.code").value("AGENT_ACCOUNT_DUPLICATE"));
  }

  @Test
  void registerOpencodeRejectsPodUnsafeProviderId() throws Exception {
    var bad =
        new ProviderConfig(
            "a b", null, Map.of("baseURL", "https://api.example.com/v1", "apiKey", "sk-xxxx"));
    register(new AgentAccountRequest("opencode", null, bad, null, null, null))
        .andExpect(status().isBadRequest());

    var good =
        new ProviderConfig(
            "custom", null, Map.of("baseURL", "https://api.example.com/v1", "apiKey", "sk-xxxx"));
    register(new AgentAccountRequest("opencode", null, good, null, null, null))
        .andExpect(status().isCreated())
        .andExpect(jsonPath("$.label").value("OpenAI 호환 계정"));
  }

  @Test
  void registerDuplicateKeyIsConflict() throws Exception {
    registerAnthropic(TOKEN, "첫째");

    register(new AgentAccountRequest("anthropic", TOKEN, null, "둘째", null, null))
        .andExpect(status().isConflict())
        .andExpect(jsonPath("$.errors.code").value("AGENT_ACCOUNT_DUPLICATE"));

    // ChatGPT 는 같은 account_id·같은 사람(이메일)이면 다른 토큰이어도 같은 계정이다.
    register(
            new AgentAccountRequest(
                "chatgpt", null, null, null, chatgptAuthJson("a@x.test", "A", "refresh-1"), null))
        .andExpect(status().isCreated());
    register(
            new AgentAccountRequest(
                "chatgpt", null, null, null, chatgptAuthJson("a@x.test", "A", "refresh-2"), null))
        .andExpect(status().isConflict());
  }

  /**
   * ChatGPT Team·Enterprise 는 account_id 가 워크스페이스 id 라 여러 사람이 같은 값을 가진다 — 같은 account_id 라도 로그인한
   * 사람(이메일)이 다르면 서로 다른 계정이다(409 아님).
   */
  @Test
  void chatgptSameWorkspaceDifferentUsersAreDifferentAccounts() throws Exception {
    long first =
        json(register(
                    new AgentAccountRequest(
                        "chatgpt", null, null, "가", chatgptAuthJson("a@team.test", "WS-1"), null))
                .andExpect(status().isCreated()))
            .get("id")
            .asLong();
    long second =
        json(register(
                    new AgentAccountRequest(
                        "chatgpt", null, null, "나", chatgptAuthJson("b@team.test", "WS-1"), null))
                .andExpect(status().isCreated()))
            .get("id")
            .asLong();

    assertThat(second).isNotEqualTo(first);
    assertThat(accounts.findActive(first).orElseThrow().accountEmail()).isEqualTo("a@team.test");
    assertThat(accounts.findActive(second).orElseThrow().accountEmail()).isEqualTo("b@team.test");
  }

  @Test
  void listShowsBoundAgents() throws Exception {
    long acc = registerAnthropic(TOKEN, "공유");
    long agent =
        TestFixtures.activeMemberOfCurrentTenant(dsl, TestFixtures.createAgentNoToken(dsl));
    bindings.upsert(agent, acc, admin, null, null);

    call(get(BASE), admin)
        .andExpect(status().isOk())
        .andExpect(jsonPath("$[?(@.id==" + acc + ")].agents[0].userId").value((int) agent));
    call(get(BASE + "/" + acc), admin)
        .andExpect(status().isOk())
        .andExpect(jsonPath("$.agents[0].userId").value((int) agent))
        .andExpect(jsonPath("$.agents[0].username").isNotEmpty());
  }

  /** Gen:iA 붙여 넣기 auth.json(가짜 값) — 브라우저 로그인(WP-1461)이 만드는 것과 같은 모양. */
  private static String geniaAuthJson(String access, String email) {
    return "{\"genia\":{\"type\":\"oauth\",\"access\":\""
        + access
        + "\",\"refresh\":\""
        + access
        + "\",\"expires\":1797033600000,\"email\":\""
        + email
        + "\"}}";
  }

  /** WP-1461 회귀 고정 — 브라우저 로그인을 더해도 Gen:iA 붙여 넣기 등록은 그대로 된다. */
  @Test
  void registerGeniaPasteStillWorks() throws Exception {
    ResultActions r =
        register(
                new AgentAccountRequest(
                    "genia", null, null, null, geniaAuthJson("a", "paste@iacloud.kr"), null))
            .andExpect(status().isCreated())
            .andExpect(jsonPath("$.provider").value("genia"))
            .andExpect(jsonPath("$.accountEmail").value("paste@iacloud.kr"));
    assertThat(r.andReturn().getResponse().getContentAsString()).doesNotContain("\"a\"");
  }

  /** WP-1461 회귀 고정 — Gen:iA 계정의 붙여 넣기 키 교체(PATCH)도 그대로 된다. */
  @Test
  void patchGeniaPasteStillReplaces() throws Exception {
    long acc =
        json(register(
                    new AgentAccountRequest(
                        "genia", null, null, "젠", geniaAuthJson("a", "paste@iacloud.kr"), null))
                .andExpect(status().isCreated()))
            .get("id")
            .asLong();
    long before = secretVersion(acc);

    update(
            acc,
            new AgentAccountUpdateRequest(
                null, null, null, geniaAuthJson("b", "other@iacloud.kr"), null))
        .andExpect(status().isOk())
        .andExpect(jsonPath("$.accountEmail").value("other@iacloud.kr"));

    assertThat(secretVersion(acc)).isGreaterThan(before);
  }

  @Test
  void patchLabelOnlyKeepsSecretVersion() throws Exception {
    long acc = registerAnthropic(TOKEN, "옛 이름");
    long before = secretVersion(acc);

    update(acc, new AgentAccountUpdateRequest("새 이름", null, null, null, null))
        .andExpect(status().isOk())
        .andExpect(jsonPath("$.label").value("새 이름"));

    assertThat(secretVersion(acc)).isEqualTo(before);
  }

  @Test
  void patchSecretReplacesVersion() throws Exception {
    long acc = registerAnthropic(TOKEN, "구독");
    long before = secretVersion(acc);
    String newToken = "sk-ant-oat01-" + "G".repeat(40);

    ResultActions r =
        update(acc, new AgentAccountUpdateRequest(null, newToken, null, null, null))
            .andExpect(status().isOk())
            .andExpect(jsonPath("$.label").value("구독"));

    assertThat(secretVersion(acc)).isGreaterThan(before);
    assertThat(r.andReturn().getResponse().getContentAsString()).doesNotContain(newToken);
    // 짧은 토큰은 400 — 등록과 같은 검증.
    update(acc, new AgentAccountUpdateRequest(null, "short", null, null, null))
        .andExpect(status().isBadRequest());
  }

  @Test
  void patchSecretToOtherAccountsKeyIsConflict() throws Exception {
    registerAnthropic(TOKEN, "첫째");
    long second = registerAnthropic("sk-ant-oat01-" + "H".repeat(40), "둘째");

    update(second, new AgentAccountUpdateRequest(null, TOKEN, null, null, null))
        .andExpect(status().isConflict());
  }

  /** 깨끗한 토큰을 감싼 꼴들 — 앞뒤 공백·개행, 웹·채팅에서 복사하며 묻는 NBSP·폭 없는 공백·BOM(WP-1721). */
  static Stream<String> wrappedTokens() {
    return Stream.of("  " + TOKEN + "\n", BOM + NBSP + TOKEN + ZWSP + NBSP);
  }

  /**
   * WP-1721: 같은 토큰을 공백·보이지 않는 문자로 감싸 붙여 넣어도 같은 키다 — 깨끗한 토큰의 계정과 409. 지문이 달라져 중복 검사를 지나가면 같은 키의 계정이
   * 둘 생긴다.
   */
  @ParameterizedTest
  @MethodSource("wrappedTokens")
  void registerWrappedDuplicateTokenIsConflict(String wrapped) throws Exception {
    registerAnthropic(TOKEN, "첫째");

    register(new AgentAccountRequest("anthropic", wrapped, null, "둘째", null, null))
        .andExpect(status().isConflict())
        .andExpect(jsonPath("$.errors.code").value("AGENT_ACCOUNT_DUPLICATE"));
  }

  /** WP-1721: 공백으로 감싼 토큰은 앞뒤 공백을 지운 값으로 저장되고(Pod 에도 그 값이 간다) 지문도 공백 없는 토큰과 같다. */
  @Test
  void registerWrappedTokenStoresStrippedSecretAndFingerprint() throws Exception {
    long acc = registerAnthropic("  " + TOKEN + "\n", "감싼 토큰");

    var row = accounts.findActive(acc).orElseThrow();
    assertThat(encryptionService.decrypt(row.encryptedSecret())).isEqualTo(TOKEN);
    assertThat(
            accounts.findActiveByFingerprint(
                "anthropic", AgentAccountService.fingerprint("anthropic", TOKEN)))
        .map(r -> r.id())
        .contains(acc);
  }

  /** WP-1721: 원문 교체에 다른 계정의 키를 공백으로 감싸 넣어도 같은 키라 409 다. */
  @Test
  void patchSecretToOtherAccountsWrappedKeyIsConflict() throws Exception {
    registerAnthropic(TOKEN, "첫째");
    long second = registerAnthropic("sk-ant-oat01-" + "H".repeat(40), "둘째");

    update(second, new AgentAccountUpdateRequest(null, " \t" + TOKEN + " \r\n", null, null, null))
        .andExpect(status().isConflict());
  }

  /** WP-1721: 길이는 앞뒤 공백을 지운 뒤에 잰다 — 공백으로 32자를 채운 짧은 토큰은 400 이다. */
  @Test
  void registerTokenShortAfterStripIsBadRequest() throws Exception {
    String padded = "          " + "sk-ant-short-token" + "          \n";
    assertThat(padded.length()).isGreaterThanOrEqualTo(32);

    register(new AgentAccountRequest("anthropic", padded, null, "짧음", null, null))
        .andExpect(status().isBadRequest());
  }

  @Test
  void revokeInUseAccountIsConflict() throws Exception {
    long acc = registerAnthropic(TOKEN, "쓰는 중");
    long agent =
        TestFixtures.activeMemberOfCurrentTenant(dsl, TestFixtures.createAgentNoToken(dsl));
    bindings.upsert(agent, acc, admin, null, null);

    call(delete(BASE + "/" + acc), admin)
        .andExpect(status().isConflict())
        .andExpect(jsonPath("$.errors.code").value("AGENT_ACCOUNT_IN_USE"));

    assertThat(accounts.findActive(acc)).isPresent();
  }

  @Test
  void revokeUnusedAccountHidesFromList() throws Exception {
    long acc = registerAnthropic(TOKEN, "안 씀");

    call(delete(BASE + "/" + acc), admin).andExpect(status().isNoContent());

    call(get(BASE), admin)
        .andExpect(status().isOk())
        .andExpect(jsonPath("$[?(@.id==" + acc + ")]").isEmpty());
    call(get(BASE + "/" + acc), admin).andExpect(status().isNotFound());
    // 폐기된 계정과 같은 키는 다시 등록할 수 있다.
    registerAnthropic(TOKEN, "다시");
  }

  @Test
  void otherTenantAccountIsNotFound() throws Exception {
    long tenant2 = TestFixtures.createTenant(dsl, "ACTIVE");
    useTenant(tenant2);
    long foreign =
        accounts.insert(
            "anthropic", "남의 계정", "iv:cipher", null, null, "ACTIVE", null, null, false, null);
    useTenant(1L);

    call(get(BASE + "/" + foreign), admin)
        .andExpect(status().isNotFound())
        .andExpect(jsonPath("$.errors.code").value("AGENT_ACCOUNT_NOT_FOUND"));
    update(foreign, new AgentAccountUpdateRequest("가로채기", null, null, null, null))
        .andExpect(status().isNotFound());
    call(delete(BASE + "/" + foreign), admin).andExpect(status().isNotFound());
  }

  /** 토큰이 계정마다 달라야 같은 키 중복(409)에 걸리지 않는다 — 글자 하나로 구분한 가짜 토큰. */
  private static String tokenOf(char c) {
    return "sk-ant-oat01-" + String.valueOf(c).repeat(40);
  }

  /** 순서 저장 요청 — {@code PUT /order}. */
  private ResultActions putOrder(long caller, Long... ids) throws Exception {
    return call(
        put(BASE + "/order")
            .contentType(MediaType.APPLICATION_JSON)
            .content(om.writeValueAsString(Map.of("accountIds", List.of(ids)))),
        caller);
  }

  /** 목록 응답의 id 들(응답 순서 그대로). */
  private List<Long> listIds() throws Exception {
    List<Long> out = new java.util.ArrayList<>();
    json(call(get(BASE), admin).andExpect(status().isOk()))
        .forEach(n -> out.add(n.get("id").asLong()));
    return out;
  }

  /** 응답 본문 배열의 id 들. */
  private List<Long> idsOf(ResultActions r) throws Exception {
    List<Long> out = new java.util.ArrayList<>();
    json(r).forEach(n -> out.add(n.get("id").asLong()));
    return out;
  }

  @Test
  void listKeepsRegistrationOrderAndNewAccountGoesLast() throws Exception {
    long a = registerAnthropic(tokenOf('A'), "a");
    long b = registerAnthropic(tokenOf('B'), "b");
    long c = registerAnthropic(tokenOf('C'), "c");

    assertThat(listIds()).containsExactly(a, b, c);
  }

  @Test
  void reorderSavesAndListReturnsNewOrder() throws Exception {
    long a = registerAnthropic(tokenOf('A'), "a");
    long b = registerAnthropic(tokenOf('B'), "b");
    long c = registerAnthropic(tokenOf('C'), "c");

    ResultActions res = putOrder(admin, c, a, b).andExpect(status().isOk());

    assertThat(idsOf(res)).containsExactly(c, a, b);
    assertThat(listIds()).containsExactly(c, a, b);
    long d = registerAnthropic(tokenOf('D'), "d");
    assertThat(listIds()).containsExactly(c, a, b, d);
  }

  @Test
  void reorderKeepsOrderAfterRevoke() throws Exception {
    long a = registerAnthropic(tokenOf('A'), "a");
    long b = registerAnthropic(tokenOf('B'), "b");
    long c = registerAnthropic(tokenOf('C'), "c");
    putOrder(admin, c, a, b).andExpect(status().isOk());

    call(delete(BASE + "/" + a), admin).andExpect(status().isNoContent());

    assertThat(listIds()).containsExactly(c, b);
  }

  @Test
  void reorderRejectsMismatchedSet() throws Exception {
    long a = registerAnthropic(tokenOf('A'), "a");
    long b = registerAnthropic(tokenOf('B'), "b");
    long c = registerAnthropic(tokenOf('C'), "c");

    putOrder(admin, a, b)
        .andExpect(status().isConflict())
        .andExpect(jsonPath("$.errors.code").value("AGENT_ACCOUNT_ORDER_MISMATCH"));
    putOrder(admin, a, b, c, 99999L)
        .andExpect(status().isConflict())
        .andExpect(jsonPath("$.errors.code").value("AGENT_ACCOUNT_ORDER_MISMATCH"));

    assertThat(listIds()).containsExactly(a, b, c);
  }

  @Test
  void reorderRejectsDuplicateIds() throws Exception {
    long a = registerAnthropic(tokenOf('A'), "a");
    long b = registerAnthropic(tokenOf('B'), "b");
    registerAnthropic(tokenOf('C'), "c");

    putOrder(admin, a, a, b)
        .andExpect(status().isConflict())
        .andExpect(jsonPath("$.errors.code").value("AGENT_ACCOUNT_ORDER_MISMATCH"));
  }

  @Test
  void reorderRejectsNullAccountIds() throws Exception {
    registerAnthropic(tokenOf('A'), "a");

    // accountIds 가 빠지거나 null 이면 @NotNull 검증이 400 으로 막는다(409 순서 불일치가 아니다)
    call(put(BASE + "/order").contentType(MediaType.APPLICATION_JSON).content("{}"), admin)
        .andExpect(status().isBadRequest());
    call(
            put(BASE + "/order")
                .contentType(MediaType.APPLICATION_JSON)
                .content("{\"accountIds\":null}"),
            admin)
        .andExpect(status().isBadRequest());
  }

  @Test
  void reorderWritesAuditRow() throws Exception {
    long a = registerAnthropic(tokenOf('A'), "a");
    long b = registerAnthropic(tokenOf('B'), "b");

    putOrder(admin, b, a).andExpect(status().isOk());

    // 순서 저장 한 번에 감사 행이 정확히 한 건 — 이 워크스페이스·이 관리자 기준
    assertThat(
            dsl.fetchCount(
                AUDIT_LOG,
                AUDIT_LOG
                    .TENANT_ID
                    .eq(1L)
                    .and(AUDIT_LOG.USER_ID.eq(admin))
                    .and(AUDIT_LOG.ACTION_TYPE.eq("AGENT_ACCOUNT_REORDERED"))))
        .isEqualTo(1);
  }

  @Test
  void reorderRequiresAdmin() throws Exception {
    long a = registerAnthropic(tokenOf('A'), "a");
    long member = TestFixtures.activeMemberOfCurrentTenant(dsl, TestFixtures.createHuman(dsl));

    putOrder(member, a).andExpect(status().isForbidden());
  }

  @Test
  void nonAdminForbidden() throws Exception {
    long member = TestFixtures.activeMemberOfCurrentTenant(dsl, TestFixtures.createHuman(dsl));

    call(get(BASE), member).andExpect(status().isForbidden());
    call(
            post(BASE)
                .contentType(MediaType.APPLICATION_JSON)
                .content(
                    om.writeValueAsString(
                        new AgentAccountRequest("anthropic", TOKEN, null, null, null, null))),
            member)
        .andExpect(status().isForbidden());
  }

  @Test
  void requestToStringHidesSecrets() {
    var req = new AgentAccountRequest("anthropic", TOKEN, null, "라벨", "{\"x\":1}", null);
    var upd = new AgentAccountUpdateRequest("라벨", TOKEN, null, "{\"x\":1}", null);

    assertThat(req.toString()).doesNotContain(TOKEN).doesNotContain("{\"x\"").contains("라벨");
    assertThat(upd.toString()).doesNotContain(TOKEN).doesNotContain("{\"x\"");
  }
}
