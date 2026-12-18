package com.workplace.auth.service;

import com.workplace.auth.exception.InvalidProviderCredentialException;
import com.workplace.global.json.JsonMappers;
import java.nio.ByteBuffer;
import java.nio.charset.CharacterCodingException;
import java.nio.charset.CodingErrorAction;
import java.nio.charset.StandardCharsets;
import java.util.Base64;
import java.util.List;
import tools.jackson.core.JacksonException;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.ObjectMapper;
import tools.jackson.databind.node.ObjectNode;

/**
 * 「로그인 정보」(Gen:iA Code·Codex 의 auth.json, Antigravity 의 토큰 파일) 검증·다듬기(WP-1296·1297·2902). 붙여 넣은 파일
 * 내용을 그 프로그램이 읽는 데 필요한 키만 남긴 JSON 으로 바꾼다 — 서버는 이 결과를 암호화해 저장하고 Pod 안에서만 파일이 된다.
 *
 * <p>Gemini(Antigravity)는 예외로 다른 프로그램의 자격 증명 키({@link #FOREIGN_KEYS})만 빼고 나머지 키를 모두 남겨 다시 직렬화한다 —
 * 파일 형식이 공개 규격이 아니라 어떤 키가 필요한지 서버가 알 수 없고, 하나라도 빠지면 agy 가 로그인을 못 읽을 수 있어서다.
 *
 * <p>macOS 에서는 agy 가 토큰을 파일 대신 키체인에 {@code go-keyring-base64:<base64 JSON>} 모양으로 둔다(WP-3010) — 이
 * 원문을 그대로 붙여 넣어도 앞붙이를 떼고 풀어 파일 내용을 넣은 것과 같게 다룬다.
 *
 * <p>예외 문구에는 입력 값을 절대 싣지 않는다(Jackson 파싱 오류 문구도 입력 조각을 인용하므로 버린다).
 */
public final class LoginInfoNormalizer {

  private static final ObjectMapper MAPPER = JsonMappers.JACKSON2;

  /** ChatGPT 로그인의 tokens 안에서 옮겨 담는 키 — 이 밖의 키는 버린다. */
  private static final List<String> CHATGPT_TOKEN_KEYS =
      List.of("id_token", "access_token", "refresh_token", "account_id");

  /** Gemini 저장값에서 버리는 다른 프로그램의 자격 증명 키 — agy 의 키가 아님이 알려진 것만(그 밖은 남긴다). */
  private static final List<String> FOREIGN_KEYS = List.of("tokens", "OPENAI_API_KEY", "genia");

  /** macOS 키체인(go-keyring)에 저장된 원문의 앞붙이 — 뒤에 표준 base64 로 감싼 JSON 이 온다(WP-3010). */
  static final String KEYRING_PREFIX = "go-keyring-base64:";

  static final String UNREADABLE = "로그인 정보를 읽지 못했어요 — 파일 내용을 빠짐없이 붙여 넣어 주세요.";
  static final String EMPTY = "로그인 정보를 넣어 주세요.";
  static final String NOT_CHATGPT = "ChatGPT 로 로그인한 정보가 아니에요 — codex login 에서 ChatGPT 로그인을 골라 주세요.";
  static final String NO_REFRESH = "로그인을 이어 갈 정보(갱신 토큰)가 없어요 — codex login 을 다시 해 주세요.";
  static final String GENIA_GIVEN = "Gen:iA 로그인 정보예요 — ChatGPT 로그인 정보를 넣어 주세요.";
  static final String NOT_GENIA = "Gen:iA 로그인 정보가 아니에요 — genia 에서 /login genia 로 로그인해 주세요.";
  static final String CHATGPT_GIVEN = "ChatGPT 로그인 정보예요 — Gen:iA 로그인 정보를 넣어 주세요.";
  static final String NO_REFRESH_GEMINI = "로그인을 이어 갈 정보(갱신 토큰)가 없어요 — agy login 을 다시 해 주세요.";
  static final String NOT_GEMINI = "Gemini 로그인 정보가 아니에요 — agy login 으로 로그인해 주세요.";
  static final String CHATGPT_GIVEN_GEMINI = "ChatGPT 로그인 정보예요 — Gemini 로그인 정보를 넣어 주세요.";
  static final String GENIA_GIVEN_GEMINI = "Gen:iA 로그인 정보예요 — Gemini 로그인 정보를 넣어 주세요.";
  static final String GEMINI_GIVEN_CHATGPT = "Gemini 로그인 정보예요 — ChatGPT 로그인 정보를 넣어 주세요.";
  static final String GEMINI_GIVEN_GENIA = "Gemini 로그인 정보예요 — Gen:iA 로그인 정보를 넣어 주세요.";

  private LoginInfoNormalizer() {}

  /**
   * provider 에 맞게 검증하고 다듬은 JSON 문자열을 돌려준다.
   *
   * @param provider {@link AgentProviders#GENIA}·{@link AgentProviders#CHATGPT}·{@link
   *     AgentProviders#GEMINI}
   * @param raw 붙여 넣은 auth.json 내용
   * @throws InvalidProviderCredentialException 형식이 맞지 않음(400)
   */
  public static String normalize(String provider, String raw) {
    if (raw == null || raw.isBlank()) throw new InvalidProviderCredentialException(EMPTY);
    String text = raw.strip();
    JsonNode root =
        text.startsWith(KEYRING_PREFIX) ? unwrapKeyring(provider, text) : parseObject(text);
    ObjectNode out;
    if (AgentProviders.GEMINI.equals(provider)) out = gemini(root);
    else if (AgentProviders.CHATGPT.equals(provider)) out = chatgpt(root);
    else out = genia(root);
    try {
      return MAPPER.writeValueAsString(out);
    } catch (JacksonException e) {
      throw new IllegalStateException("로그인 정보를 저장할 수 없습니다");
    }
  }

  /**
   * 키체인 원문({@link #KEYRING_PREFIX} + base64)을 풀어 JSON 객체로 읽는다 — 앞붙이 뒤의 ASCII 공백(터미널 복사 때 섞인 줄바꿈 등)을
   * 지우고 표준 base64 로 엄격히 풀어, 엄격한 UTF-8 로 읽는다. 풀기·JSON 객체 읽기 어느 쪽이 깨져도 {@link #keyringBroken} 으로
   * provider 별 같은 문구로 거절한다(원인·입력은 싣지 않는다).
   */
  private static JsonNode unwrapKeyring(String provider, String text) {
    String b64 = text.substring(KEYRING_PREFIX.length()).replaceAll("\\s", "");
    String decoded;
    try {
      byte[] bytes = Base64.getDecoder().decode(b64);
      decoded =
          StandardCharsets.UTF_8
              .newDecoder()
              .onMalformedInput(CodingErrorAction.REPORT)
              .onUnmappableCharacter(CodingErrorAction.REPORT)
              .decode(ByteBuffer.wrap(bytes))
              .toString();
    } catch (IllegalArgumentException | CharacterCodingException e) {
      throw keyringBroken(provider);
    }
    try {
      return parseObject(decoded);
    } catch (InvalidProviderCredentialException e) {
      throw keyringBroken(provider);
    }
  }

  /** 키체인 원문을 풀지 못했을 때의 거절 — gemini 는 Gemini 아님, 그 밖은 읽지 못함 문구(원인 없음). */
  private static InvalidProviderCredentialException keyringBroken(String provider) {
    return new InvalidProviderCredentialException(
        AgentProviders.GEMINI.equals(provider) ? NOT_GEMINI : UNREADABLE);
  }

  /** JSON 객체로 읽는다 — 읽지 못하거나 객체가 아니면 400(원인 문구는 버린다). */
  private static JsonNode parseObject(String text) {
    JsonNode node;
    try {
      node = MAPPER.readTree(text);
    } catch (Exception e) {
      throw new InvalidProviderCredentialException(UNREADABLE);
    }
    if (node == null || !node.isObject()) throw new InvalidProviderCredentialException(UNREADABLE);
    return node;
  }

  /**
   * Codex auth.json — tokens 객체가 있고(Codex 모양), ChatGPT 로그인이고({@link #isChatgptMode})
   * tokens.refresh_token 이 있어야 한다. Codex 모양이 아니면 Gen:iA 모양일 때 GENIA_GIVEN, 아니면 NOT_CHATGPT — 판정 순서는
   * 웹 lib/loginInfo.ts 와 같다(둘 다 있는 섞인 파일은 Codex 로 본다). 결과: {auth_mode: chatgpt, OPENAI_API_KEY:
   * null, tokens:{있는 키만}, last_refresh(있으면)}. API 키 로그인은 받지 않는다(OPENAI_API_KEY 는 늘 null).
   */
  private static ObjectNode chatgpt(JsonNode root) {
    JsonNode tokens = root.path("tokens");
    if (!tokens.isObject()) {
      // Gemini 모양(token 객체)을 먼저 본다 — 어느 계정에 넣었는지 알려 주려는 것이다.
      throw new InvalidProviderCredentialException(
          root.path("token").isObject()
              ? GEMINI_GIVEN_CHATGPT
              : root.path("genia").isObject() ? GENIA_GIVEN : NOT_CHATGPT);
    }
    if (!isChatgptMode(root)) throw new InvalidProviderCredentialException(NOT_CHATGPT);
    if (isBlankText(tokens.get("refresh_token"))) {
      throw new InvalidProviderCredentialException(NO_REFRESH);
    }
    ObjectNode out = MAPPER.createObjectNode();
    out.put("auth_mode", "chatgpt");
    out.putNull("OPENAI_API_KEY");
    ObjectNode t = out.putObject("tokens");
    for (String key : CHATGPT_TOKEN_KEYS) {
      JsonNode v = tokens.get(key);
      if (v != null && !v.isNull()) t.set(key, v);
    }
    JsonNode lastRefresh = root.get("last_refresh");
    if (lastRefresh != null && !lastRefresh.isNull()) out.set("last_refresh", lastRefresh);
    return out;
  }

  /**
   * ChatGPT 로그인 파일인가 — auth_mode 가 있으면 chatgpt 여야 한다(apikey 등은 아님). 옛 codex 는 auth_mode 키 없이
   * {OPENAI_API_KEY, tokens, last_refresh} 만 쓰므로, 없으면 API 키가 비었을 때(없음·null·빈 문자열) ChatGPT 로그인으로 본다.
   * 웹 lib/loginInfo.ts 와 같은 규칙.
   */
  private static boolean isChatgptMode(JsonNode root) {
    if (root.has("auth_mode")) return "chatgpt".equals(root.path("auth_mode").asString(null));
    JsonNode key = root.get("OPENAI_API_KEY");
    return key == null || key.isNull() || (key.isString() && key.asString("").isEmpty());
  }

  /**
   * Gen:iA auth.json — genia 객체(type oauth, refresh 있음)만 그대로 남기고 다른 최상위 키는 버린다. genia 객체가 없으면 Codex
   * 모양(tokens 객체)일 때 CHATGPT_GIVEN, 아니면 NOT_GENIA — 웹과 같은 순서(섞인 파일은 Gen:iA 로 본다).
   */
  private static ObjectNode genia(JsonNode root) {
    JsonNode genia = root.path("genia");
    if (!genia.isObject()) {
      // Gemini 모양(token 객체)을 먼저 본다 — 어느 계정에 넣었는지 알려 주려는 것이다.
      throw new InvalidProviderCredentialException(
          root.path("token").isObject()
              ? GEMINI_GIVEN_GENIA
              : root.path("tokens").isObject() ? CHATGPT_GIVEN : NOT_GENIA);
    }
    if (!"oauth".equals(genia.path("type").asString(null)) || isBlankText(genia.get("refresh"))) {
      throw new InvalidProviderCredentialException(NOT_GENIA);
    }
    ObjectNode out = MAPPER.createObjectNode();
    out.set("genia", genia);
    return out;
  }

  /**
   * Gemini(Antigravity) 토큰 파일 — 최상위 {@code token} 이 객체이고 그 안 refresh_token 이 비어 있지 않은 문자열이어야 한다.
   * 통과하면 받은 객체를 그대로 돌려주되(클래스 주석: agy 가 읽는 키를 서버가 다 알 수 없다), 다른 프로그램의 자격 증명으로 알려진 최상위 키 ({@link
   * #FOREIGN_KEYS} — Codex 의 tokens·OPENAI_API_KEY, Gen:iA 의 genia)는 버린다 — 섞어 붙여 넣은 남의 토큰·API 키가
   * Gemini 계정에 저장되고 Pod 로 내려가지 않게. token 객체가 없으면 판정 순서는 tokens 객체 → ChatGPT 문구, genia 객체 → Gen:iA
   * 문구, 그 밖 NOT_GEMINI(token 이 문자열인 경우 포함).
   */
  private static ObjectNode gemini(JsonNode root) {
    JsonNode token = root.path("token");
    if (!token.isObject()) {
      throw new InvalidProviderCredentialException(
          root.path("tokens").isObject()
              ? CHATGPT_GIVEN_GEMINI
              : root.path("genia").isObject() ? GENIA_GIVEN_GEMINI : NOT_GEMINI);
    }
    if (isBlankText(token.get("refresh_token"))) {
      throw new InvalidProviderCredentialException(NO_REFRESH_GEMINI);
    }
    ObjectNode out = ((ObjectNode) root).deepCopy(); // parseObject 가 객체임을 보장한다.
    out.remove(FOREIGN_KEYS);
    return out;
  }

  /**
   * 다듬어 저장한 로그인 정보에서 계정 이메일을 꺼낸다(메타 표시용, best-effort) — chatgpt 는 tokens.id_token JWT 본문의 email (서명
   * 검증 없음 — 표시만 한다), genia 는 genia.email, gemini 는 읽지 않는다(null). 읽지 못하면 null.
   */
  public static String accountEmail(String provider, String stored) {
    try {
      JsonNode root = MAPPER.readTree(stored);
      if (AgentProviders.GENIA.equals(provider)) {
        return textOrNull(root.path("genia").get("email"));
      }
      if (AgentProviders.CHATGPT.equals(provider)) {
        JsonNode claims = idTokenClaims(root);
        return claims == null ? null : textOrNull(claims.get("email"));
      }
      return null;
    } catch (Exception e) {
      return null; // 메타 조회는 best-effort — 표시 하나 때문에 응답을 깨뜨리지 않는다.
    }
  }

  /**
   * 다듬어 저장한 ChatGPT 로그인 정보에서 로그인한 사람의 사용자 id 를 꺼낸다(best-effort, WP-1448) — 이메일이 없는 로그인의 계정 지문용.
   * tokens.id_token JWT 본문의 {@code https://api.openai.com/auth} 안 {@code chatgpt_user_id}·{@code
   * user_id}, 없으면 {@code sub} 순서(서명 검증 없음 — 같은 사람 판정에만 쓴다). account_id 는 Team·Enterprise 에서 여러 사람이
   * 함께 쓰는 워크스페이스 id 라 사람을 가르려면 이 값이 따로 필요하다. 읽지 못하면 null.
   */
  public static String chatgptUserId(String stored) {
    try {
      JsonNode claims = idTokenClaims(MAPPER.readTree(stored));
      if (claims == null) return null;
      JsonNode auth = claims.path("https://api.openai.com/auth");
      String id = textOrNull(auth.get("chatgpt_user_id"));
      if (id == null) id = textOrNull(auth.get("user_id"));
      return id != null ? id : textOrNull(claims.get("sub"));
    } catch (Exception e) {
      return null; // best-effort — 읽지 못하면 호출자가 다른 기준(원문 지문)으로 넘어간다.
    }
  }

  /**
   * 다듬어 저장한 ChatGPT 로그인 정보의 tokens.account_id(앞뒤 공백 제거) — 같은 ChatGPT 계정인지 가를 때 쓴다(WP-1450 Pod 올리기).
   * 없거나 비었거나 문자열이 아니거나 읽지 못하면 null.
   */
  public static String chatgptAccountId(String stored) {
    try {
      String id = textOrNull(MAPPER.readTree(stored).path("tokens").get("account_id"));
      return id == null ? null : id.strip();
    } catch (Exception e) {
      return null; // 읽지 못하면 같은 계정임을 확인할 수 없다 — 호출자가 거절한다.
    }
  }

  /** tokens.id_token JWT 본문(서명 검증 없음) — 없거나 JWT 모양이 아니면 null. 디코딩 실패는 호출자의 catch 가 받는다. */
  private static JsonNode idTokenClaims(JsonNode root) throws java.io.IOException {
    return jwtClaims(textOrNull(root.path("tokens").get("id_token")));
  }

  /**
   * JWT 본문(payload)을 JSON 으로 읽는다 — 서명은 검증하지 않는다(표시·만료 시각 읽기 등 값을 엿볼 때만 쓴다). id_token 메타와 access
   * token 만료(WP-1450 서버 갱신)가 같은 디코딩을 쓰도록 한 곳에 둔다. token 이 null 이거나 JWT 모양이 아니면 null, 디코딩·파싱 실패는
   * 예외(호출자의 catch 가 받는다).
   */
  public static JsonNode jwtClaims(String token) throws java.io.IOException {
    if (token == null) return null;
    String[] parts = token.split("\\.");
    if (parts.length < 2) return null;
    byte[] payload = Base64.getUrlDecoder().decode(parts[1]);
    return MAPPER.readTree(new String(payload, StandardCharsets.UTF_8));
  }

  private static boolean isBlankText(JsonNode n) {
    return n == null || !n.isString() || n.asString("").isBlank();
  }

  /** 비어 있지 않은 문자열 노드의 값, 아니면 null — 계정 목록(WP-1448)의 지문·갱신 시각 읽기도 같은 규칙을 쓴다. */
  public static String textOrNull(JsonNode n) {
    return n != null && n.isString() && !n.asString("").isBlank() ? n.asString("") : null;
  }
}
