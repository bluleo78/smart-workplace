package com.workplace.auth.service;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import com.workplace.auth.exception.InvalidProviderCredentialException;
import java.nio.charset.StandardCharsets;
import java.util.Base64;
import org.junit.jupiter.api.Test;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.ObjectMapper;
import tools.jackson.databind.json.JsonMapper;

/**
 * WP-1296·1297 로그인 정보 다듬기 단위 테스트 — ChatGPT(Codex)·Gen:iA auth.json 을 받아 필요한 키만 남기고, 형식이 틀리면 입력 값을
 * 싣지 않은 한국어 문구로 거절한다. 모든 값은 가짜다.
 */
class LoginInfoNormalizerTest {

  private static final ObjectMapper OM = JsonMapper.builderWithJackson2Defaults().build();
  private static final String SECRET_MARK = "fake-refresh-SECRETVALUE";

  /** 가짜 id_token — 본문에 email 만 둔 서명 없는 JWT 모양. */
  static String fakeIdToken(String email) {
    Base64.Encoder enc = Base64.getUrlEncoder().withoutPadding();
    String header = enc.encodeToString("{\"alg\":\"none\"}".getBytes(StandardCharsets.UTF_8));
    String body =
        enc.encodeToString(("{\"email\":\"" + email + "\"}").getBytes(StandardCharsets.UTF_8));
    return header + "." + body + ".sig";
  }

  /** Codex 가 남기는 auth.json 모양(가짜 값, 남는 키 포함). */
  static String chatgptAuthJson(String email) {
    return "{\"auth_mode\":\"chatgpt\",\"OPENAI_API_KEY\":\"sk-fake\",\"extra\":1,"
        + "\"tokens\":{\"id_token\":\""
        + fakeIdToken(email)
        + "\",\"access_token\":\"fake-access\",\"refresh_token\":\""
        + SECRET_MARK
        + "\",\"account_id\":\"acc-1\",\"other\":\"x\"},"
        + "\"last_refresh\":\"2026-11-01T00:00:00Z\"}";
  }

  /** Gen:iA Code 가 남기는 auth.json 모양(가짜 값, 다른 계정 키 포함). */
  static String geniaAuthJson(String email) {
    return "{\"genia\":{\"type\":\"oauth\",\"refresh\":\""
        + SECRET_MARK
        + "\",\"access\":\"fake-access\",\"email\":\""
        + email
        + "\"},\"anthropic\":{\"type\":\"api\",\"key\":\"fake\"}}";
  }

  /** ChatGPT — 정해진 키만 남기고 OPENAI_API_KEY 는 null, 앞뒤 공백은 지운다. */
  @Test
  void normalize_chatgpt_keepsOnlyKnownKeys() throws Exception {
    String out =
        LoginInfoNormalizer.normalize(
            AgentProviders.CHATGPT, "  \n" + chatgptAuthJson("a@example.test") + "\n ");

    JsonNode n = OM.readTree(out);
    assertThat(n.get("auth_mode").asString()).isEqualTo("chatgpt");
    assertThat(n.get("OPENAI_API_KEY").isNull()).isTrue();
    assertThat(n.has("extra")).isFalse();
    assertThat(n.get("tokens").properties().stream().map(e -> e.getKey()).toList())
        .containsExactly("id_token", "access_token", "refresh_token", "account_id");
    assertThat(n.get("last_refresh").asString()).isEqualTo("2026-11-01T00:00:00Z");
  }

  /** ChatGPT — tokens 에 없는 키·last_refresh 는 싣지 않는다. */
  @Test
  void normalize_chatgpt_omitsAbsentKeys() throws Exception {
    String out =
        LoginInfoNormalizer.normalize(
            AgentProviders.CHATGPT,
            "{\"auth_mode\":\"chatgpt\",\"tokens\":{\"refresh_token\":\"r\"}}");

    JsonNode n = OM.readTree(out);
    assertThat(n.get("tokens").size()).isEqualTo(1);
    assertThat(n.has("last_refresh")).isFalse();
  }

  /** ChatGPT — API 키 로그인·갱신 토큰 없음·Gen:iA 정보는 각자 문구로 거절하고 값을 싣지 않는다. */
  @Test
  void normalize_chatgpt_whenWrongShape_rejectsWithoutEchoingValues() {
    assertRejects(
        AgentProviders.CHATGPT,
        "{\"auth_mode\":\"apikey\",\"OPENAI_API_KEY\":\"" + SECRET_MARK + "\"}",
        LoginInfoNormalizer.NOT_CHATGPT);
    assertRejects(
        AgentProviders.CHATGPT,
        "{\"auth_mode\":\"chatgpt\",\"tokens\":{\"access_token\":\"" + SECRET_MARK + "\"}}",
        LoginInfoNormalizer.NO_REFRESH);
    assertRejects(
        AgentProviders.CHATGPT,
        "{\"auth_mode\":\"chatgpt\",\"tokens\":{\"refresh_token\":\"  \"}}",
        LoginInfoNormalizer.NO_REFRESH);
    assertRejects(
        AgentProviders.CHATGPT, geniaAuthJson("a@example.test"), LoginInfoNormalizer.GENIA_GIVEN);
  }

  /**
   * ChatGPT — auth_mode 키가 없는 옛 Codex 파일도 API 키가 비었으면(null·없음·빈 문자열) 받고, auth_mode: chatgpt 를 채워
   * 다듬는다.
   */
  @Test
  void normalize_chatgpt_whenAuthModeMissingAndApiKeyEmpty_acceptsAndFillsAuthMode()
      throws Exception {
    String tokens = "\"tokens\":{\"refresh_token\":\"" + SECRET_MARK + "\"}";
    for (String raw :
        new String[] {
          "{\"OPENAI_API_KEY\":null," + tokens + ",\"last_refresh\":\"2026-11-01T00:00:00Z\"}",
          "{" + tokens + "}",
          "{\"OPENAI_API_KEY\":\"\"," + tokens + "}"
        }) {
      JsonNode n = OM.readTree(LoginInfoNormalizer.normalize(AgentProviders.CHATGPT, raw));
      assertThat(n.get("auth_mode").asString()).isEqualTo("chatgpt");
      assertThat(n.get("OPENAI_API_KEY").isNull()).isTrue();
      assertThat(n.at("/tokens/refresh_token").asString()).isEqualTo(SECRET_MARK);
    }
  }

  /** ChatGPT — auth_mode 가 없는데 API 키가 있으면 API 키 로그인으로 보고 거절한다. Gen:iA 로 넣으면 ChatGPT 정보라고 알린다. */
  @Test
  void normalize_whenAuthModeMissingButApiKeyPresent_rejects() {
    String raw =
        "{\"OPENAI_API_KEY\":\"" + SECRET_MARK + "\",\"tokens\":{\"refresh_token\":\"r\"}}";
    assertRejects(AgentProviders.CHATGPT, raw, LoginInfoNormalizer.NOT_CHATGPT);
    assertRejects(
        AgentProviders.GENIA,
        "{\"OPENAI_API_KEY\":null,\"tokens\":{\"refresh_token\":\"r\"}}",
        LoginInfoNormalizer.CHATGPT_GIVEN);
  }

  /**
   * 판정 순서는 웹과 같다 — 내 모양이 아니면 상대 모양일 때 「~정보예요」, 아니면 「~가 아니에요」. genia·tokens 가 함께 든 섞인 파일은 고른 쪽 모양으로
   * 읽는다(ChatGPT 면 Codex 로, Gen:iA 면 Gen:iA 로).
   */
  @Test
  void normalize_whenMixedOrOtherShape_followsWebOrder() throws Exception {
    String mixed =
        "{\"genia\":{\"type\":\"oauth\",\"refresh\":\"g\"},"
            + "\"auth_mode\":\"chatgpt\",\"tokens\":{\"refresh_token\":\"c\"}}";
    assertThat(
            OM.readTree(LoginInfoNormalizer.normalize(AgentProviders.CHATGPT, mixed))
                .at("/tokens/refresh_token")
                .asString())
        .isEqualTo("c");
    assertThat(
            OM.readTree(LoginInfoNormalizer.normalize(AgentProviders.GENIA, mixed))
                .at("/genia/refresh")
                .asString())
        .isEqualTo("g");
    // tokens 없는 chatgpt 표시만 있는 파일은 Codex 모양이 아니다.
    assertRejects(
        AgentProviders.CHATGPT, "{\"auth_mode\":\"chatgpt\"}", LoginInfoNormalizer.NOT_CHATGPT);
  }

  /** Gen:iA — genia 객체만 그대로 남기고 다른 최상위 키는 버린다. */
  @Test
  void normalize_genia_keepsOnlyGeniaObject() throws Exception {
    String out =
        LoginInfoNormalizer.normalize(AgentProviders.GENIA, " " + geniaAuthJson("g@example.test"));

    JsonNode n = OM.readTree(out);
    assertThat(n.properties().stream().map(e -> e.getKey()).toList()).containsExactly("genia");
    assertThat(n.at("/genia/refresh").asString()).isEqualTo(SECRET_MARK);
    assertThat(n.at("/genia/access").asString()).isEqualTo("fake-access");
  }

  /** Gen:iA — oauth 가 아니거나 refresh 가 없거나 ChatGPT 정보면 거절한다. */
  @Test
  void normalize_genia_whenWrongShape_rejectsWithoutEchoingValues() {
    assertRejects(
        AgentProviders.GENIA,
        "{\"genia\":{\"type\":\"api\",\"key\":\"" + SECRET_MARK + "\"}}",
        LoginInfoNormalizer.NOT_GENIA);
    assertRejects(
        AgentProviders.GENIA,
        "{\"genia\":{\"type\":\"oauth\",\"access\":\"" + SECRET_MARK + "\"}}",
        LoginInfoNormalizer.NOT_GENIA);
    assertRejects(
        AgentProviders.GENIA, "{\"other\":\"" + SECRET_MARK + "\"}", LoginInfoNormalizer.NOT_GENIA);
    assertRejects(
        AgentProviders.GENIA, chatgptAuthJson("a@example.test"), LoginInfoNormalizer.CHATGPT_GIVEN);
  }

  /** 읽지 못하는 글·객체가 아닌 JSON 은 같은 문구, 빈 값은 「넣어 주세요」. 파싱 오류 문구(입력 인용)를 싣지 않는다. */
  @Test
  void normalize_whenUnreadable_rejects() {
    for (String provider : new String[] {AgentProviders.CHATGPT, AgentProviders.GENIA}) {
      assertRejects(provider, "{\"genia\": " + SECRET_MARK, LoginInfoNormalizer.UNREADABLE);
      assertRejects(provider, "[\"" + SECRET_MARK + "\"]", LoginInfoNormalizer.UNREADABLE);
      assertRejects(provider, "\"" + SECRET_MARK + "\"", LoginInfoNormalizer.UNREADABLE);
      assertRejects(provider, "   ", LoginInfoNormalizer.EMPTY);
      assertRejects(provider, null, LoginInfoNormalizer.EMPTY);
    }
  }

  /** Gemini(Antigravity) auth 파일 모양(가짜 값, 중첩 키 포함). */
  static String geminiAuthJson() {
    return "{\"token\":{\"access_token\":\"a\",\"refresh_token\":\"secret-refresh-xyz\","
        + "\"expiry\":\"2026-12-16T05:00:00Z\"},\"auth_method\":\"oauth\",\"unified\":{\"x\":1}}";
  }

  private static java.util.Set<String> keys(JsonNode n) {
    return n.properties().stream()
        .map(e -> e.getKey())
        .collect(java.util.stream.Collectors.toCollection(java.util.TreeSet::new));
  }

  /** Gemini — 다른 프로그램의 자격 증명 키가 없는 파일은 키를 모두 남겨 다시 직렬화한다(최상위·token·unified 키 집합이 같다). */
  @Test
  void gemini_keepsWholeObject() throws Exception {
    JsonNode in = OM.readTree(geminiAuthJson());
    JsonNode out =
        OM.readTree(LoginInfoNormalizer.normalize(AgentProviders.GEMINI, " " + geminiAuthJson()));

    assertThat(keys(out)).isEqualTo(keys(in));
    assertThat(keys(out.get("token"))).isEqualTo(keys(in.get("token")));
    assertThat(keys(out.get("unified"))).isEqualTo(keys(in.get("unified")));
    assertThat(out).isEqualTo(in);
  }

  /** Gemini — 섞어 붙여 넣은 다른 프로그램의 자격 증명 키(tokens·OPENAI_API_KEY·genia)는 버리고 나머지 키는 남긴다. */
  @Test
  void gemini_dropsForeignCredentialKeys() throws Exception {
    String mixed =
        "{\"token\":{\"refresh_token\":\"r\"},\"auth_method\":\"oauth\","
            + "\"tokens\":{\"refresh_token\":\"x\"},\"OPENAI_API_KEY\":\"sk-1\",\"genia\":{\"type\":\"oauth\"}}";
    JsonNode out = OM.readTree(LoginInfoNormalizer.normalize(AgentProviders.GEMINI, mixed));

    assertThat(keys(out)).containsExactlyInAnyOrder("token", "auth_method");
  }

  /** Gemini — 갱신 토큰이 없음·빈 값·공백·숫자면 갱신 토큰 문구, token 이 문자열이면 Gemini 아님 문구. 값은 싣지 않는다. */
  @Test
  void gemini_missingOrBlankRefresh_rejected() {
    for (String refresh :
        new String[] {
          "",
          ",\"refresh_token\":\"\"",
          ",\"refresh_token\":\"  \"",
          ",\"refresh_token\":123",
          ",\"refresh_token\":null"
        }) {
      assertRejects(
          AgentProviders.GEMINI,
          "{\"token\":{\"access_token\":\"secret-refresh-xyz\"" + refresh + "}}",
          LoginInfoNormalizer.NO_REFRESH_GEMINI);
    }
    assertRejects(
        AgentProviders.GEMINI,
        "{\"token\":\"secret-refresh-xyz\"}",
        LoginInfoNormalizer.NOT_GEMINI);
  }

  /** Gemini — 다른 로그인 파일은 각자 문구로, 모르는 모양은 Gemini 아님, JSON 아님·배열은 읽지 못함. */
  @Test
  void gemini_otherShapes_rejected() {
    assertRejects(
        AgentProviders.GEMINI,
        "{\"tokens\":{\"refresh_token\":\"secret-refresh-xyz\"}}",
        LoginInfoNormalizer.CHATGPT_GIVEN_GEMINI);
    assertRejects(
        AgentProviders.GEMINI,
        "{\"genia\":{\"refresh\":\"secret-refresh-xyz\"}}",
        LoginInfoNormalizer.GENIA_GIVEN_GEMINI);
    assertRejects(
        AgentProviders.GEMINI, "{\"a\":\"secret-refresh-xyz\"}", LoginInfoNormalizer.NOT_GEMINI);
    assertRejects(
        AgentProviders.GEMINI, "not json secret-refresh-xyz", LoginInfoNormalizer.UNREADABLE);
    assertRejects(
        AgentProviders.GEMINI, "[\"secret-refresh-xyz\"]", LoginInfoNormalizer.UNREADABLE);
  }

  /** ChatGPT·Gen:iA 계정에 Gemini 파일을 넣으면 Gemini 로그인 정보라고 알린다. */
  @Test
  void chatgptAndGenia_geminiFile_rejected() {
    assertRejects(
        AgentProviders.CHATGPT, geminiAuthJson(), LoginInfoNormalizer.GEMINI_GIVEN_CHATGPT);
    assertRejects(AgentProviders.GENIA, geminiAuthJson(), LoginInfoNormalizer.GEMINI_GIVEN_GENIA);
  }

  /** macOS 키체인 원문(WP-3010) — 앞붙이 + 표준 base64 로 감싼 JSON. */
  static String keyring(String json) {
    return LoginInfoNormalizer.KEYRING_PREFIX
        + Base64.getEncoder().encodeToString(json.getBytes(StandardCharsets.UTF_8));
  }

  /** Gemini — 키체인 원문을 풀면 파일 내용을 넣은 것과 같은 결과다(앞뒤 공백·base64 가운데 줄바꿈이 섞여도). */
  @Test
  void gemini_keyringRaw_decodedSameAsFile() throws Exception {
    JsonNode expected =
        OM.readTree(LoginInfoNormalizer.normalize(AgentProviders.GEMINI, geminiAuthJson()));

    JsonNode plain =
        OM.readTree(
            LoginInfoNormalizer.normalize(AgentProviders.GEMINI, keyring(geminiAuthJson())));
    assertThat(plain).isEqualTo(expected);

    // 터미널에서 복사하며 섞이는 앞뒤 공백·줄바꿈(base64 가운데 포함)
    String b64 =
        Base64.getEncoder().encodeToString(geminiAuthJson().getBytes(StandardCharsets.UTF_8));
    int half = b64.length() / 2;
    String wrapped =
        "  "
            + LoginInfoNormalizer.KEYRING_PREFIX
            + b64.substring(0, half)
            + "\n"
            + b64.substring(half)
            + "\n";
    JsonNode spaced = OM.readTree(LoginInfoNormalizer.normalize(AgentProviders.GEMINI, wrapped));
    assertThat(spaced).isEqualTo(expected);
  }

  /** Gemini — 앞붙이만 있거나 base64·UTF-8 이 깨졌거나 풀린 것이 JSON 객체가 아니면 Gemini 아님 문구, 값은 싣지 않는다. */
  @Test
  void gemini_keyringBroken_rejectedAsNotGemini() {
    String badUtf8 =
        LoginInfoNormalizer.KEYRING_PREFIX
            + Base64.getEncoder().encodeToString(new byte[] {(byte) 0xff, (byte) 0xfe});
    for (String raw :
        new String[] {
          LoginInfoNormalizer.KEYRING_PREFIX,
          LoginInfoNormalizer.KEYRING_PREFIX + "!!!" + SECRET_MARK,
          keyring("[\"" + SECRET_MARK + "\"]"),
          keyring("\"" + SECRET_MARK + "\""),
          keyring("not json " + SECRET_MARK),
          badUtf8
        }) {
      assertRejects(AgentProviders.GEMINI, raw, LoginInfoNormalizer.NOT_GEMINI);
    }
  }

  /**
   * ASCII 밖 공백은 지우지 않는다 — base64 가운데 NBSP 는 Gemini 아님, 앞에 붙은 BOM 은 키체인 원문으로 보지 않아 읽지 못함. 웹 미리
   * 확인(lib/loginInfo.ts)도 같은 결과를 낸다.
   */
  @Test
  void gemini_keyringNonAsciiSpace_rejected() {
    String raw = keyring(geminiAuthJson());
    int cut = LoginInfoNormalizer.KEYRING_PREFIX.length() + 10;
    assertRejects(
        AgentProviders.GEMINI,
        raw.substring(0, cut) + "\u00A0" + raw.substring(cut),
        LoginInfoNormalizer.NOT_GEMINI);
    assertRejects(AgentProviders.GEMINI, "\uFEFF" + raw, LoginInfoNormalizer.UNREADABLE);
  }

  /** ChatGPT·Gen:iA — 앞붙이 뒤가 깨졌으면 읽지 못함 문구. */
  @Test
  void otherProviders_keyringBroken_unreadable() {
    for (String provider : new String[] {AgentProviders.CHATGPT, AgentProviders.GENIA}) {
      assertRejects(
          provider, LoginInfoNormalizer.KEYRING_PREFIX + "!!!", LoginInfoNormalizer.UNREADABLE);
      assertRejects(provider, LoginInfoNormalizer.KEYRING_PREFIX, LoginInfoNormalizer.UNREADABLE);
      assertRejects(provider, keyring("[\"" + SECRET_MARK + "\"]"), LoginInfoNormalizer.UNREADABLE);
    }
  }

  /** ChatGPT·Gen:iA 계정에 Gemini 키체인 원문을 넣으면 풀어서 Gemini 로그인 정보라고 알린다. */
  @Test
  void chatgptAndGenia_keyringGemini_toldGemini() {
    assertRejects(
        AgentProviders.CHATGPT,
        keyring(geminiAuthJson()),
        LoginInfoNormalizer.GEMINI_GIVEN_CHATGPT);
    assertRejects(
        AgentProviders.GENIA, keyring(geminiAuthJson()), LoginInfoNormalizer.GEMINI_GIVEN_GENIA);
  }

  /** Gemini 는 이메일을 읽지 않는다 — 항상 null. */
  @Test
  void gemini_accountEmailIsNull() {
    assertThat(LoginInfoNormalizer.accountEmail(AgentProviders.GEMINI, geminiAuthJson())).isNull();
  }

  /** 계정 이메일 — chatgpt 는 id_token 본문의 email, genia 는 genia.email, 읽지 못하면 null. */
  @Test
  void accountEmail_readsEmailBestEffort() {
    String chatgpt =
        LoginInfoNormalizer.normalize(AgentProviders.CHATGPT, chatgptAuthJson("c@example.test"));
    String genia =
        LoginInfoNormalizer.normalize(AgentProviders.GENIA, geniaAuthJson("g@example.test"));

    assertThat(LoginInfoNormalizer.accountEmail(AgentProviders.CHATGPT, chatgpt))
        .isEqualTo("c@example.test");
    assertThat(LoginInfoNormalizer.accountEmail(AgentProviders.GENIA, genia))
        .isEqualTo("g@example.test");
    assertThat(
            LoginInfoNormalizer.accountEmail(
                AgentProviders.CHATGPT,
                "{\"tokens\":{\"id_token\":\"not-a-jwt\",\"refresh_token\":\"r\"}}"))
        .isNull();
    assertThat(LoginInfoNormalizer.accountEmail(AgentProviders.GENIA, "broken")).isNull();
  }

  /**
   * ChatGPT 사용자 id(WP-1448, 이메일 없는 로그인의 계정 지문용) — id_token 본문의
   * https://api.openai.com/auth.chatgpt_user_id, 없으면 user_id, 없으면 sub. 읽지 못하면 null.
   */
  @Test
  void chatgptUserId_readsUserClaimBestEffort() {
    assertThat(LoginInfoNormalizer.chatgptUserId(withClaims("{\"sub\":\"auth0|s\"}")))
        .isEqualTo("auth0|s");
    assertThat(
            LoginInfoNormalizer.chatgptUserId(
                withClaims(
                    "{\"sub\":\"auth0|s\",\"https://api.openai.com/auth\":"
                        + "{\"user_id\":\"user-u\"}}")))
        .isEqualTo("user-u");
    assertThat(
            LoginInfoNormalizer.chatgptUserId(
                withClaims(
                    "{\"sub\":\"auth0|s\",\"https://api.openai.com/auth\":"
                        + "{\"user_id\":\"user-u\",\"chatgpt_user_id\":\"user-c\"}}")))
        .isEqualTo("user-c");
    assertThat(LoginInfoNormalizer.chatgptUserId(withClaims("{}"))).isNull();
    assertThat(LoginInfoNormalizer.chatgptUserId("broken")).isNull();
  }

  /** 본문 claims 를 그대로 실은 가짜 id_token 의 다듬은 ChatGPT 로그인 정보. */
  private static String withClaims(String claimsJson) {
    Base64.Encoder enc = Base64.getUrlEncoder().withoutPadding();
    String idToken =
        enc.encodeToString("{\"alg\":\"none\"}".getBytes(StandardCharsets.UTF_8))
            + "."
            + enc.encodeToString(claimsJson.getBytes(StandardCharsets.UTF_8))
            + ".sig";
    return "{\"tokens\":{\"id_token\":\"" + idToken + "\",\"account_id\":\"ws\"}}";
  }

  private static void assertRejects(String provider, String raw, String message) {
    assertThatThrownBy(() -> LoginInfoNormalizer.normalize(provider, raw))
        .isInstanceOf(InvalidProviderCredentialException.class)
        .hasMessage(message)
        .hasNoCause();
  }
}
