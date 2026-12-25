package com.workplace.global.security;

import static com.workplace.jooq.Tables.AI_AGENT_CREDENTIAL;
import static com.workplace.jooq.Tables.AUDIT_LOG;
import static com.workplace.jooq.Tables.REFRESH_TOKEN;
import static com.workplace.jooq.Tables.USER;
import static com.workplace.jooq.Tables.USER_API_TOKEN;
import static com.workplace.jooq.Tables.USER_ROLE;
import static org.assertj.core.api.Assertions.assertThat;

import com.workplace.auth.dto.IssueUserTokenRequest;
import com.workplace.auth.dto.LoginRequest;
import com.workplace.auth.service.AuthService;
import com.workplace.auth.service.UserApiTokenService;
import com.workplace.global.tenant.TenantContext;
import com.workplace.support.AsyncPools;
import com.workplace.support.IntegrationTestBase;
import com.workplace.support.TestFixtures;
import com.workplace.user.dto.AgentUsernames;
import com.workplace.user.service.UserService;
import java.util.ArrayList;
import java.util.List;
import java.util.concurrent.Executor;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.beans.factory.annotation.Qualifier;
import org.springframework.boot.restclient.RestTemplateBuilder;
import org.springframework.boot.test.web.server.LocalServerPort;
import org.springframework.http.HttpEntity;
import org.springframework.http.HttpHeaders;
import org.springframework.http.HttpMethod;
import org.springframework.http.HttpStatus;
import org.springframework.http.MediaType;
import org.springframework.http.ResponseEntity;
import org.springframework.security.crypto.password.PasswordEncoder;
import org.springframework.web.client.HttpStatusCodeException;
import org.springframework.web.client.RestTemplate;
import tools.jackson.databind.ObjectMapper;

/**
 * WP-3587 — 본인 비서의 AI 자격 등록·교체(토큰을 회수해도 바꾼 자격이 남는 동작)는 살아 있는 웹 로그인에서만 된다. 끊긴 로그인은 401, 개인 API 토큰은
 * 403 이다. 실제 로그인·비밀번호 변경·로그아웃을 쓰고 HTTP 로 부르며, 응답과 저장된 자격 행을 함께 본다. 요청이 커밋을 봐야 하므로 테스트 트랜잭션을 두지 않고
 * 만든 행은 끝에 지운다.
 */
class EndedSessionAssistantCredentialTest extends IntegrationTestBase {

  private static final String PASSWORD = "Password123";
  private static final String NEW_PASSWORD = "Password456";
  private static final String ENDED = "종료된 로그인 세션입니다";
  private static final String WEB_ONLY = "웹 로그인 세션에서만 할 수 있습니다";
  private static final String ASSISTANT_PATH = "/api/v1/users/me/assistant";
  private static final String FIRST_TOKEN = "A".repeat(64);
  private static final String SECOND_TOKEN = "B".repeat(64);

  @Autowired private AuthService authService;
  @Autowired private UserService userService;
  @Autowired private UserApiTokenService tokenService;
  @Autowired private ObjectMapper objectMapper;
  @Autowired private PasswordEncoder passwordEncoder;
  @Autowired private JwtTokenProvider jwt;

  @Autowired
  @Qualifier("loginAuditExecutor")
  private Executor loginAuditExecutor;

  @LocalServerPort private int port;

  private final RestTemplate rest = new RestTemplateBuilder().build();

  /** 자기 비서를 관리하는 일반 구성원. */
  private TestFixtures.LoginableHuman member;

  @BeforeEach
  void seed() {
    member = TestFixtures.createLoginableHuman(baseDsl, passwordEncoder.encode(PASSWORD));
    callInTenant(
        1L,
        () -> {
          withMembership(member.id());
          TestFixtures.grantRole(baseDsl, member.id(), "USER");
          return null;
        });
  }

  @AfterEach
  void cleanup() {
    TenantContext.clear();
    AsyncPools.awaitIdle(loginAuditExecutor);
    List<Long> assistantIds = assistantUserIds();
    List<Long> userIds = new ArrayList<>(assistantIds);
    userIds.add(member.id());
    // 테넌트 RLS 가 걸린 표는 워크스페이스 1 에서, 테넌트 없는 감사 로그는 따로 지운다.
    cleanupInTenant(
        1L,
        () -> {
          baseDsl
              .deleteFrom(AI_AGENT_CREDENTIAL)
              .where(AI_AGENT_CREDENTIAL.USER_ID.in(userIds))
              .execute();
          baseDsl.deleteFrom(USER_ROLE).where(USER_ROLE.USER_ID.in(userIds)).execute();
          baseDsl.deleteFrom(AUDIT_LOG).where(AUDIT_LOG.USER_ID.in(userIds)).execute();
        });
    inGlobal(() -> baseDsl.deleteFrom(AUDIT_LOG).where(AUDIT_LOG.USER_ID.in(userIds)).execute());
    baseDsl.deleteFrom(USER_API_TOKEN).where(USER_API_TOKEN.USER_ID.in(userIds)).execute();
    baseDsl.deleteFrom(REFRESH_TOKEN).where(REFRESH_TOKEN.USER_ID.in(userIds)).execute();
    // 구성원이 비서 AI 를 참조하므로 구성원을 먼저 지운다.
    baseDsl.deleteFrom(USER).where(USER.ID.eq(member.id())).execute();
    baseDsl.deleteFrom(USER).where(USER.ID.in(assistantIds)).execute();
  }

  /** 비밀번호를 바꾸기 전에 받은 access 토큰으로는 첫 등록이 안 되고 비서 AI 도 생기지 않는다. */
  @Test
  void afterPasswordChange_firstRegistrationIsRejectedAndNoAssistantIsCreated() {
    String access = login(PASSWORD);
    userService.changePassword(member.id(), PASSWORD, NEW_PASSWORD, AuthDetails.PASSWORD, null);

    assertEnded(register(access, FIRST_TOKEN));

    assertThat(configured(login(NEW_PASSWORD))).isFalse();
    assertThat(assistantUserIds()).isEmpty();
  }

  /** 로그아웃한 로그인의 access 토큰으로는 교체가 안 되고 기존 자격 행이 그대로다. */
  @Test
  void afterLogout_replacementIsRejectedAndCredentialIsKept() {
    String access = login(PASSWORD);
    assertStatus(register(access, FIRST_TOKEN), HttpStatus.NO_CONTENT);
    Credential before = activeCredential();
    logout(access);

    assertEnded(register(access, SECOND_TOKEN));

    assertThat(activeCredential()).isEqualTo(before);
  }

  /** 개인 API 토큰으로는 교체가 403 이고 기존 자격 행이 그대로다. */
  @Test
  void pat_replacementIsForbiddenAndCredentialIsKept() {
    assertStatus(register(login(PASSWORD), FIRST_TOKEN), HttpStatus.NO_CONTENT);
    Credential before = activeCredential();

    ResponseEntity<String> res = register(issuePat(), SECOND_TOKEN);

    assertStatus(res, HttpStatus.FORBIDDEN);
    assertThat(res.getBody()).contains(WEB_ONLY);
    assertThat(activeCredential()).isEqualTo(before);
  }

  /** 살아 있는 로그인은 등록·교체가 모두 된다 — 위의 거절이 본문 탓이 아님을 보인다. */
  @Test
  void liveSession_registersAndReplaces() {
    String access = login(PASSWORD);

    assertStatus(register(access, FIRST_TOKEN), HttpStatus.NO_CONTENT);
    assertThat(configured(access)).isTrue();
    Credential first = activeCredential();
    assertStatus(register(access, SECOND_TOKEN), HttpStatus.NO_CONTENT);

    assertThat(activeCredential().id()).isNotEqualTo(first.id());
  }

  /** 저장된 자격 행의 id 와 암호문. */
  private record Credential(long id, String encryptedToken) {}

  /** 비서 AI 의 폐기되지 않은 자격 행 — 정확히 하나여야 한다. */
  private Credential activeCredential() {
    List<Long> assistantIds = assistantUserIds();
    return callInTenant(
        1L,
        () ->
            baseDsl
                .select(AI_AGENT_CREDENTIAL.ID, AI_AGENT_CREDENTIAL.ENCRYPTED_TOKEN)
                .from(AI_AGENT_CREDENTIAL)
                .where(AI_AGENT_CREDENTIAL.USER_ID.in(assistantIds))
                .and(AI_AGENT_CREDENTIAL.REVOKED_AT.isNull())
                .fetchSingle(r -> new Credential(r.value1(), r.value2())));
  }

  /** 이 구성원의 개인 비서 AI 사용자(연결 여부와 무관하게 정해진 아이디로 찾는다). */
  private List<Long> assistantUserIds() {
    return baseDsl
        .select(USER.ID)
        .from(USER)
        .where(USER.USERNAME.eq(AgentUsernames.PERSONAL_ASSISTANT_PREFIX + member.id()))
        .fetch(USER.ID);
  }

  /** 살아 있는 로그인으로 본 개인 비서 설정 여부. */
  private boolean configured(String access) {
    ResponseEntity<String> res = send(access, HttpMethod.GET, ASSISTANT_PATH, null);
    assertStatus(res, HttpStatus.OK);
    return objectMapper.readTree(res.getBody()).get("configured").asBoolean();
  }

  private ResponseEntity<String> register(String token, String credential) {
    return send(
        token,
        HttpMethod.PUT,
        ASSISTANT_PATH + "/credential",
        "{\"token\":\"" + credential + "\"}");
  }

  /** 끝난 세션 거절 — 401 과 안내 문구(다른 이유의 401 과 가른다). */
  private void assertEnded(ResponseEntity<String> res) {
    assertStatus(res, HttpStatus.UNAUTHORIZED);
    assertThat(res.getBody()).contains(ENDED);
  }

  private void assertStatus(ResponseEntity<String> res, HttpStatus expected) {
    assertThat(res.getStatusCode()).as(res.getBody()).isEqualTo(expected);
  }

  /** 실제 로그인으로 받은 access 토큰. */
  private String login(String password) {
    return authService.login(new LoginRequest(member.username(), password)).accessToken();
  }

  /** 그 access 토큰의 로그인 세션을 로그아웃한다. */
  private void logout(String accessToken) {
    authService.logout(
        jwt.getUserIdFromToken(accessToken), jwt.getSessionIdFromToken(accessToken), null, null);
  }

  /** 구성원의 개인 API 토큰 — 요청 밖에서 서비스로 발급하므로 활성 테넌트를 수동으로 건다. */
  private String issuePat() {
    return callInTenant(
        1L,
        () ->
            tokenService
                .issue(member.id(), null, new IssueUserTokenRequest("assistant-test", null))
                .plaintextToken());
  }

  /** 토큰을 실어 부른다 — 4xx 도 예외 대신 응답으로 돌려준다. */
  private ResponseEntity<String> send(String token, HttpMethod method, String path, String body) {
    HttpHeaders headers = new HttpHeaders();
    headers.setBearerAuth(token);
    if (body != null) headers.setContentType(MediaType.APPLICATION_JSON);
    try {
      return rest.exchange(
          "http://localhost:" + port + path, method, new HttpEntity<>(body, headers), String.class);
    } catch (HttpStatusCodeException e) {
      return ResponseEntity.status(e.getStatusCode()).body(e.getResponseBodyAsString());
    }
  }
}
