package com.workplace.global.security;

import static com.workplace.jooq.Tables.AUDIT_LOG;
import static com.workplace.jooq.Tables.HOME_ACTION_PROPOSAL;
import static com.workplace.jooq.Tables.HOME_MESSAGE;
import static com.workplace.jooq.Tables.HOME_SESSION;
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
import com.workplace.home.service.HomeProposalService;
import com.workplace.home.service.HomeSessionService;
import com.workplace.support.AsyncPools;
import com.workplace.support.IntegrationTestBase;
import com.workplace.support.TestFixtures;
import com.workplace.user.service.UserService;
import java.util.List;
import java.util.UUID;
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
 * WP-3587 — 정지된 구성원의 활성화(닫아 둔 접근을 다시 여는 동작)는 살아 있는 웹 로그인에서만 된다. 끊긴 로그인은 401, 개인 API 토큰은 403 이고 정지는
 * 지금처럼 둘 다로 된다. 실제 로그인·비밀번호 변경·로그아웃을 쓰고 HTTP 로 부르며, 응답과 저장된 멤버십 상태를 함께 본다. 요청이 커밋을 봐야 하므로 테스트 트랜잭션을
 * 두지 않고 만든 행은 끝에 지운다.
 */
class EndedSessionActivationTest extends IntegrationTestBase {

  private static final String PASSWORD = "Password123";
  private static final String NEW_PASSWORD = "Password456";
  private static final String ENDED = "종료된 로그인 세션입니다";
  private static final String WEB_ONLY = "웹 로그인 세션에서만 할 수 있습니다";
  private static final String CONFIRM_PATH = "/api/v1/actions/confirm";

  @Autowired private AuthService authService;
  @Autowired private UserService userService;
  @Autowired private UserApiTokenService tokenService;
  @Autowired private HomeSessionService sessionService;
  @Autowired private HomeProposalService proposalService;
  @Autowired private ObjectMapper objectMapper;
  @Autowired private PasswordEncoder passwordEncoder;
  @Autowired private JwtTokenProvider jwt;

  @Autowired
  @Qualifier("loginAuditExecutor")
  private Executor loginAuditExecutor;

  @LocalServerPort private int port;

  private final RestTemplate rest = new RestTemplateBuilder().build();

  /** 로그인하는 워크스페이스 관리자. */
  private TestFixtures.LoginableHuman admin;

  /** 활성화·정지 대상(처음 상태는 정지). */
  private TestFixtures.LoginableHuman target;

  @BeforeEach
  void seed() {
    String hash = passwordEncoder.encode(PASSWORD);
    admin = TestFixtures.createLoginableHuman(baseDsl, hash);
    target = TestFixtures.createLoginableHuman(baseDsl, hash);
    callInTenant(
        1L,
        () -> {
          withMembership(admin.id());
          withMembership(target.id());
          TestFixtures.grantRole(baseDsl, admin.id(), "ADMIN");
          TestFixtures.grantRole(baseDsl, target.id(), "USER");
          TestFixtures.suspendMember(baseDsl, target.id(), 1L);
          return null;
        });
  }

  @AfterEach
  void cleanup() {
    TenantContext.clear();
    AsyncPools.awaitIdle(loginAuditExecutor);
    List<Long> userIds = List.of(admin.id(), target.id());
    // 테넌트 RLS 가 걸린 표는 워크스페이스 1 에서, 테넌트 없는 감사 로그는 따로 지운다.
    cleanupInTenant(
        1L,
        () -> {
          // 확인 카드·대화 이력은 세션을 지우면 함께 지워진다.
          baseDsl.deleteFrom(HOME_SESSION).where(HOME_SESSION.USER_ID.in(userIds)).execute();
          baseDsl.deleteFrom(USER_ROLE).where(USER_ROLE.USER_ID.in(userIds)).execute();
          baseDsl.deleteFrom(AUDIT_LOG).where(AUDIT_LOG.USER_ID.in(userIds)).execute();
        });
    inGlobal(() -> baseDsl.deleteFrom(AUDIT_LOG).where(AUDIT_LOG.USER_ID.in(userIds)).execute());
    baseDsl.deleteFrom(USER_API_TOKEN).where(USER_API_TOKEN.USER_ID.in(userIds)).execute();
    baseDsl.deleteFrom(REFRESH_TOKEN).where(REFRESH_TOKEN.USER_ID.in(userIds)).execute();
    baseDsl.deleteFrom(USER).where(USER.ID.in(userIds)).execute();
  }

  /** 비밀번호를 바꾸기 전에 받은 access 토큰으로는 API·확인 카드 모두 활성화하지 못한다. */
  @Test
  void afterPasswordChange_activationIsRejected() {
    String access = login(admin);
    changePassword();

    assertActivationRejected(access);
  }

  /** 로그아웃한 로그인의 access 토큰도 같다. */
  @Test
  void afterLogout_activationIsRejected() {
    String access = login(admin);
    logout(access);

    assertActivationRejected(access);
  }

  /** 홈 확인 카드도 끊긴 로그인은 401 이고 PENDING 으로 남아, 재발급받은 로그인으로 같은 카드를 승인할 수 있다. */
  @Test
  void afterPasswordChange_homeCardStaysPendingAndReissuedSessionApproves() {
    String access = login(admin);
    long proposalId = recordActivationCard();
    String reissued = callInTenant(1L, this::changePassword);
    Call confirm =
        new Call(HttpMethod.POST, "/api/v1/home/proposals/" + proposalId + "/confirm", null);

    assertEnded(send(access, confirm), "홈 확인 카드");
    assertThat(cardStatus(proposalId)).isEqualTo("PENDING");
    assertThat(historyRows()).isZero();
    assertThat(targetStatus()).isEqualTo("SUSPENDED");

    String renewed = authService.refresh(reissued).accessToken();
    ResponseEntity<String> res = send(renewed, confirm);

    assertThat(res.getStatusCode()).as(res.getBody()).isEqualTo(HttpStatus.OK);
    assertThat(cardStatus(proposalId)).isEqualTo("DONE");
    assertThat(targetStatus()).isEqualTo("ACTIVE");
  }

  /** 개인 API 토큰은 활성화는 403, 정지는 그대로 된다(사고 대응 자동화). */
  @Test
  void adminPat_cannotActivateButCanSuspend() {
    String pat = issuePat();

    for (Call c : activations()) {
      ResponseEntity<String> res = send(pat, c);
      assertThat(res.getStatusCode()).as(c.toString()).isEqualTo(HttpStatus.FORBIDDEN);
      assertThat(res.getBody()).as(c.toString()).contains(WEB_ONLY);
      assertThat(targetStatus()).isEqualTo("SUSPENDED");
    }

    assertSuspends(pat);
  }

  /** 홈 확인 카드를 개인 API 토큰으로 승인하면 활성화는 되지 않고, 다른 실행 실패처럼 200 + FAILED 로 사유가 남는다. */
  @Test
  void adminPat_homeCardIsRecordedAsFailedAndNotActivated() {
    long proposalId = recordActivationCard();

    ResponseEntity<String> res =
        send(
            issuePat(),
            new Call(HttpMethod.POST, "/api/v1/home/proposals/" + proposalId + "/confirm", null));

    assertStatus(res, HttpStatus.OK);
    assertThat(res.getBody()).contains(WEB_ONLY);
    assertThat(cardStatus(proposalId)).isEqualTo("FAILED");
    assertThat(targetStatus()).isEqualTo("SUSPENDED");
  }

  /** 끊긴 로그인도 정지는 그대로 된다. */
  @Test
  void endedSession_canStillSuspend() {
    String access = login(admin);
    logout(access);

    assertSuspends(access);
  }

  /** 살아 있는 로그인은 활성화·정지가 모두 된다 — 위의 거절이 본문 탓이 아님을 보인다. */
  @Test
  void liveSession_activatesAndSuspends() {
    String access = login(admin);

    assertStatus(send(access, apiSetActive("{\"active\":true}")), HttpStatus.NO_CONTENT);
    assertThat(targetStatus()).isEqualTo("ACTIVE");
    assertStatus(send(access, apiSetActive("{\"active\":false}")), HttpStatus.NO_CONTENT);
    assertThat(targetStatus()).isEqualTo("SUSPENDED");
    assertStatus(send(access, card("\"true\"")), HttpStatus.CREATED);
    assertThat(targetStatus()).isEqualTo("ACTIVE");
    assertStatus(send(access, card("false")), HttpStatus.CREATED);
    assertThat(targetStatus()).isEqualTo("SUSPENDED");
  }

  /** active 가 없거나 뜻을 알 수 없는 값은 끊긴 로그인이 보내도 활성화 없이 400 이다. */
  @Test
  void endedSession_malformedActiveIs400AndNothingChanges() {
    String access = login(admin);
    logout(access);
    List<Call> calls =
        List.of(
            apiSetActive("{}"),
            new Call(
                HttpMethod.POST,
                CONFIRM_PATH,
                "{\"actionType\":\"user.set_active\",\"params\":{\"userId\":" + target.id() + "}}"),
            card("\"yes\""));

    for (Call c : calls) {
      assertStatus(send(access, c), HttpStatus.BAD_REQUEST);
      assertThat(targetStatus()).isEqualTo("SUSPENDED");
    }
  }

  /** 사전검증(dry-run)은 AI 가 카드를 만들 때 부르므로 막지 않고, 아무것도 바꾸지 않는다. */
  @Test
  void validate_isNotBlocked() {
    String access = login(admin);
    logout(access);
    Call validate = new Call(HttpMethod.POST, "/api/v1/actions/validate", card("true").body());

    for (String token : List.of(access, issuePat())) {
      assertStatus(send(token, validate), HttpStatus.NO_CONTENT);
    }
    assertThat(targetStatus()).isEqualTo("SUSPENDED");
  }

  /** 보낼 요청 하나. */
  private record Call(HttpMethod method, String path, String body) {}

  private Call apiSetActive(String body) {
    return new Call(HttpMethod.PUT, "/api/v1/users/" + target.id() + "/active", body);
  }

  /** 확인 카드 승인 요청 — active 는 JSON 원문(불리언 또는 문자열)을 그대로 싣는다. */
  private Call card(String activeJson) {
    return new Call(
        HttpMethod.POST,
        CONFIRM_PATH,
        "{\"actionType\":\"user.set_active\",\"params\":{\"userId\":"
            + target.id()
            + ",\"active\":"
            + activeJson
            + "}}");
  }

  /** 활성화를 요청하는 세 가지 길 — API, 확인 카드(불리언), 확인 카드(문자열). */
  private List<Call> activations() {
    return List.of(apiSetActive("{\"active\":true}"), card("true"), card("\"true\""));
  }

  private void assertActivationRejected(String access) {
    for (Call c : activations()) {
      assertEnded(send(access, c), c.toString());
      assertThat(targetStatus()).isEqualTo("SUSPENDED");
    }
  }

  /** 대상을 활성으로 돌려 두고 그 인증으로 API 정지와 확인 카드 정지가 모두 되는지 본다. */
  private void assertSuspends(String token) {
    activateTarget();
    assertStatus(send(token, apiSetActive("{\"active\":false}")), HttpStatus.NO_CONTENT);
    assertThat(targetStatus()).isEqualTo("SUSPENDED");

    activateTarget();
    assertStatus(send(token, card("false")), HttpStatus.CREATED);
    assertThat(targetStatus()).isEqualTo("SUSPENDED");
  }

  /** 끝난 세션 거절 — 401 과 안내 문구(다른 이유의 401 과 가른다). */
  private void assertEnded(ResponseEntity<String> res, String description) {
    assertThat(res.getStatusCode()).as(description).isEqualTo(HttpStatus.UNAUTHORIZED);
    assertThat(res.getBody()).as(description).contains(ENDED);
  }

  private void assertStatus(ResponseEntity<String> res, HttpStatus expected) {
    assertThat(res.getStatusCode()).as(res.getBody()).isEqualTo(expected);
  }

  private void activateTarget() {
    callInTenant(
        1L,
        () -> {
          userService.setUserActive(target.id(), true, admin.id());
          return null;
        });
  }

  private String targetStatus() {
    return callInTenant(1L, () -> TestFixtures.membershipStatus(baseDsl, target.id(), 1L));
  }

  /** 관리자의 AI 챗 세션에 대상을 활성화하는 확인 카드 한 장을 남긴다. */
  private long recordActivationCard() {
    String actions =
        "[{\"actionType\":\"user.set_active\",\"summary\":\"구성원 활성화\",\"params\":{\"userId\":"
            + target.id()
            + ",\"active\":true}}]";
    return callInTenant(
        1L,
        () -> {
          UUID chatId = sessionService.create(admin.id()).id();
          return proposalService
              .record(admin.id(), chatId, objectMapper.readTree(actions))
              .get(0)
              .id();
        });
  }

  private String cardStatus(long proposalId) {
    return callInTenant(
        1L,
        () ->
            baseDsl
                .select(HOME_ACTION_PROPOSAL.STATUS)
                .from(HOME_ACTION_PROPOSAL)
                .where(HOME_ACTION_PROPOSAL.ID.eq(proposalId))
                .fetchOne(HOME_ACTION_PROPOSAL.STATUS));
  }

  /** 관리자 AI 챗 대화 이력의 줄 수 — 카드 처리 결과가 한 줄씩 남는다. */
  private int historyRows() {
    return callInTenant(
        1L,
        () ->
            baseDsl.fetchCount(
                baseDsl
                    .select(HOME_MESSAGE.ID)
                    .from(HOME_MESSAGE)
                    .join(HOME_SESSION)
                    .on(HOME_SESSION.ID.eq(HOME_MESSAGE.SESSION_ID))
                    .where(HOME_SESSION.USER_ID.eq(admin.id()))));
  }

  /** 실제 로그인으로 받은 access 토큰. */
  private String login(TestFixtures.LoginableHuman user) {
    return authService.login(new LoginRequest(user.username(), PASSWORD)).accessToken();
  }

  /** 관리자의 비밀번호를 바꿔 모든 세션을 끊고, 바꾼 브라우저가 이어 쓸 새 refresh 토큰을 돌려준다. */
  private String changePassword() {
    return userService.changePassword(
        admin.id(), PASSWORD, NEW_PASSWORD, AuthDetails.PASSWORD, null);
  }

  /** 그 access 토큰의 로그인 세션을 로그아웃한다. */
  private void logout(String accessToken) {
    authService.logout(
        jwt.getUserIdFromToken(accessToken), jwt.getSessionIdFromToken(accessToken), null, null);
  }

  /** 관리자의 개인 API 토큰 — 요청 밖에서 서비스로 발급하므로 활성 테넌트를 수동으로 건다. */
  private String issuePat() {
    return callInTenant(
        1L,
        () ->
            tokenService
                .issue(admin.id(), null, new IssueUserTokenRequest("activation-test", null))
                .plaintextToken());
  }

  /** 토큰을 실어 부른다 — 4xx 도 예외 대신 응답으로 돌려준다. */
  private ResponseEntity<String> send(String token, Call call) {
    HttpHeaders headers = new HttpHeaders();
    headers.setBearerAuth(token);
    headers.setContentType(MediaType.APPLICATION_JSON);
    try {
      return rest.exchange(
          "http://localhost:" + port + call.path(),
          call.method(),
          new HttpEntity<>(call.body(), headers),
          String.class);
    } catch (HttpStatusCodeException e) {
      return ResponseEntity.status(e.getStatusCode()).body(e.getResponseBodyAsString());
    }
  }
}
