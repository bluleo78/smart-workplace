package com.workplace.global.security;

import static com.workplace.jooq.Tables.AGENT_API_KEY;
import static com.workplace.jooq.Tables.AI_AGENT_CREDENTIAL;
import static com.workplace.jooq.Tables.AUDIT_LOG;
import static com.workplace.jooq.Tables.HOME_ACTION_PROPOSAL;
import static com.workplace.jooq.Tables.HOME_MESSAGE;
import static com.workplace.jooq.Tables.HOME_SESSION;
import static com.workplace.jooq.Tables.REFRESH_TOKEN;
import static com.workplace.jooq.Tables.ROLE;
import static com.workplace.jooq.Tables.USER;
import static com.workplace.jooq.Tables.USER_ROLE;
import static org.assertj.core.api.Assertions.assertThat;

import com.workplace.auth.dto.LoginRequest;
import com.workplace.auth.service.AuthService;
import com.workplace.global.tenant.TenantContext;
import com.workplace.home.service.HomeProposalService;
import com.workplace.home.service.HomeSessionService;
import com.workplace.support.AsyncPools;
import com.workplace.support.IntegrationTestBase;
import com.workplace.support.TestFixtures;
import com.workplace.user.service.UserService;
import java.util.ArrayList;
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
 * WP-3543 — 비밀번호 변경·로그아웃으로 끊긴 로그인의 access 토큰으로는 AI 키·구성원·역할·AI 자격처럼 오래 남는 접근을 만들 수 없다. 실제 로그인· 비밀번호
 * 변경·로그아웃을 쓰고 HTTP 로 부르며, 응답 상태와 저장된 행을 함께 본다. 요청이 커밋을 봐야 하므로 테스트 트랜잭션을 두지 않고 만든 행은 끝에 지운다.
 */
class EndedSessionAdminActionTest extends IntegrationTestBase {

  private static final String PASSWORD = "Password123";
  private static final String NEW_PASSWORD = "Password456";

  @Autowired private AuthService authService;
  @Autowired private UserService userService;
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

  /** 역할 변경 대상(처음 역할은 USER). */
  private TestFixtures.LoginableHuman target;

  /** AI 키·자격 증명을 만들 대상 AI. */
  private long agentId;

  /** 구성원 추가로 만들 아이디. */
  private String newUsername;

  @BeforeEach
  void seed() {
    admin = TestFixtures.createLoginableHuman(baseDsl, passwordEncoder.encode(PASSWORD));
    target = TestFixtures.createLoginableHuman(baseDsl, passwordEncoder.encode(PASSWORD));
    newUsername = "new-" + System.nanoTime() + "@example.com";
    agentId =
        callInTenant(
            1L,
            () -> {
              withMembership(admin.id());
              withMembership(target.id());
              TestFixtures.grantRole(baseDsl, admin.id(), "ADMIN");
              TestFixtures.grantRole(baseDsl, target.id(), "USER");
              return createAgentUserWithMembership("ended");
            });
  }

  @AfterEach
  void cleanup() {
    TenantContext.clear();
    AsyncPools.awaitIdle(loginAuditExecutor);
    List<Long> userIds = new ArrayList<>(List.of(admin.id(), target.id(), agentId));
    userIds.addAll(
        baseDsl.select(USER.ID).from(USER).where(USER.USERNAME.eq(newUsername)).fetch(USER.ID));
    // 테넌트 RLS 가 걸린 표는 워크스페이스 1 에서, 테넌트 없는 감사 로그는 따로 지운다.
    cleanupInTenant(
        1L,
        () -> {
          // 확인 카드·대화 이력은 세션을 지우면 함께 지워진다.
          baseDsl.deleteFrom(HOME_SESSION).where(HOME_SESSION.USER_ID.in(userIds)).execute();
          baseDsl.deleteFrom(AGENT_API_KEY).where(AGENT_API_KEY.USER_ID.eq(agentId)).execute();
          baseDsl
              .deleteFrom(AI_AGENT_CREDENTIAL)
              .where(AI_AGENT_CREDENTIAL.USER_ID.eq(agentId))
              .execute();
          baseDsl.deleteFrom(USER_ROLE).where(USER_ROLE.USER_ID.in(userIds)).execute();
          baseDsl.deleteFrom(AUDIT_LOG).where(AUDIT_LOG.USER_ID.in(userIds)).execute();
        });
    inGlobal(() -> baseDsl.deleteFrom(AUDIT_LOG).where(AUDIT_LOG.USER_ID.in(userIds)).execute());
    baseDsl.deleteFrom(REFRESH_TOKEN).where(REFRESH_TOKEN.USER_ID.in(userIds)).execute();
    baseDsl.deleteFrom(USER).where(USER.ID.in(userIds)).execute();
  }

  /** 비밀번호를 바꾸기 전에 받은 access 토큰으로는 관리 동작이 모두 401 이고 아무것도 저장되지 않는다. */
  @Test
  void afterPasswordChange_adminActionsAreRejectedAndNothingIsSaved() {
    String access = login(admin).accessToken();
    changePassword();

    assertAdminActionsRejected(access);
  }

  /** 로그아웃한 로그인의 access 토큰도 같다. */
  @Test
  void afterLogout_adminActionsAreRejectedAndNothingIsSaved() {
    String access = login(admin).accessToken();
    logout(access);

    assertAdminActionsRejected(access);
  }

  /** 살아 있는 로그인은 같은 본문으로 모두 성공한다 — 위의 401 이 본문 탓이 아님을 보인다. */
  @Test
  void liveSession_adminActionsWork() {
    String access = login(admin).accessToken();

    for (Call c : adminActions()) {
      ResponseEntity<String> res = send(access, c);
      assertThat(res.getStatusCode().is2xxSuccessful())
          .as(c.path() + " → " + res.getStatusCode() + " " + res.getBody())
          .isTrue();
    }
    assertThat(agentKeyRows()).isEqualTo(1);
    assertThat(newUserRows()).isEqualTo(1);
    assertThat(roleNamesOf(target.id())).containsExactly("ADMIN");
    assertThat(credentialRows()).isEqualTo(1);
  }

  /** 확인 카드 승인(user.set_roles)으로 역할을 주는 길도 끊긴 로그인은 401. */
  @Test
  void afterPasswordChange_confirmCardRoleGrantIsRejected() {
    String access = login(admin).accessToken();
    changePassword();

    assertRejected(
        send(
            access,
            new Call(
                HttpMethod.POST,
                "/api/v1/actions/confirm",
                "{\"actionType\":\"user.set_roles\",\"params\":{\"userId\":"
                    + target.id()
                    + ",\"roles\":[\"ADMIN\"]}}")),
        "확인 카드");
    assertThat(roleNamesOf(target.id())).containsExactly("USER");
  }

  /**
   * AI 챗 확인 카드(홈 제안) 승인도 끊긴 로그인은 401 이고 카드가 굳지 않는다 — 실패로 기록하지 않고 PENDING 으로 남아, 비밀번호를 바꾼 브라우저가
   * 재발급받은 로그인(살아 있는 sid)으로 같은 카드를 승인할 수 있다.
   */
  @Test
  void afterPasswordChange_homeCardStaysPendingAndReissuedSessionApproves() {
    String access = login(admin).accessToken();
    long proposalId = recordRoleGrantCard();
    String reissued = callInTenant(1L, this::changePassword);
    Call confirm =
        new Call(HttpMethod.POST, "/api/v1/home/proposals/" + proposalId + "/confirm", null);

    assertRejected(send(access, confirm), "홈 확인 카드");
    assertThat(cardStatus(proposalId)).isEqualTo("PENDING");
    assertThat(historyRows()).isZero();
    assertThat(roleNamesOf(target.id())).containsExactly("USER");

    String renewed = authService.refresh(reissued).accessToken();
    assertThat(sessionIdOf(renewed)).isNotNull();
    ResponseEntity<String> res = send(renewed, confirm);

    assertThat(res.getStatusCode()).as(res.getBody()).isEqualTo(HttpStatus.OK);
    assertThat(cardStatus(proposalId)).isEqualTo("DONE");
    assertThat(historyRows()).isEqualTo(1);
    assertThat(roleNamesOf(target.id())).containsExactly("ADMIN");
  }

  /** 갱신 전에 받은 access 토큰은 같은 세션이 살아 있으므로 된다. */
  @Test
  void afterRefresh_previousAccessTokenStillWorks() {
    AuthService.LoginResult first = login(admin);
    authService.refresh(first.refreshToken());

    assertRoleChangeAllowed(first.accessToken());
  }

  /** 워크스페이스 전환 전에 받은 access 토큰도 같은 세션이다. */
  @Test
  void afterWorkspaceSwitch_previousAccessTokenStillWorks() {
    String access = login(admin).accessToken();
    authService.selectTenant(admin.id(), 1L, AuthDetails.PASSWORD, sessionIdOf(access));

    assertRoleChangeAllowed(access);
  }

  /** 다른 기기의 로그아웃은 이 로그인을 막지 않는다. */
  @Test
  void otherDeviceLogout_doesNotBlock() {
    String access = login(admin).accessToken();
    logout(login(admin).accessToken());

    assertRoleChangeAllowed(access);
  }

  /** 비밀번호를 바꾼 본인 브라우저는 재발급된 refresh 로 받은 새 access 토큰으로 바로 된다. */
  @Test
  void afterPasswordChange_reissuedSessionWorks() {
    login(admin);
    // 웹 요청처럼 워크스페이스 컨텍스트에서 바꿔야 재발급 토큰에 워크스페이스가 실린다.
    String reissued = callInTenant(1L, this::changePassword);

    assertRoleChangeAllowed(authService.refresh(reissued).accessToken());
  }

  /** 권한 검사가 먼저다 — 관리 권한 없는 사람의 끊긴 로그인은 401 이 아니라 지금처럼 권한 오류 403. */
  @Test
  void endedSessionWithoutPermission_getsPermissionError() {
    String access = login(target).accessToken();
    logout(access);

    ResponseEntity<String> res = send(access, roleChange());

    assertThat(res.getStatusCode()).isEqualTo(HttpStatus.FORBIDDEN);
    assertThat(res.getBody()).contains("권한");
    assertThat(roleNamesOf(target.id())).containsExactly("USER");
  }

  /** 보낼 요청 하나. */
  private record Call(HttpMethod method, String path, String body) {}

  /** 오래 남는 접근을 만드는 관리 동작 네 가지 — 살아 있는 로그인이면 성공하는 올바른 본문. */
  private List<Call> adminActions() {
    return List.of(
        new Call(HttpMethod.POST, "/api/v1/admin/agents/" + agentId + "/keys", "{\"label\":\"t\"}"),
        new Call(
            HttpMethod.POST,
            "/api/v1/users",
            "{\"username\":\""
                + newUsername
                + "\",\"name\":\"new\",\"password\":\""
                + PASSWORD
                + "\",\"role\":\"USER\"}"),
        roleChange(),
        new Call(
            HttpMethod.POST,
            "/api/v1/admin/agents/" + agentId + "/provider-credential",
            "{\"token\":\"" + "X".repeat(64) + "\"}"));
  }

  /** 대상에게 ADMIN 역할을 주는 요청. */
  private Call roleChange() {
    long adminRoleId =
        callInTenant(
            1L,
            () ->
                baseDsl.select(ROLE.ID).from(ROLE).where(ROLE.NAME.eq("ADMIN")).fetchOne(ROLE.ID));
    return new Call(
        HttpMethod.PUT,
        "/api/v1/users/" + target.id() + "/roles",
        "{\"roleIds\":[" + adminRoleId + "]}");
  }

  /** 관리자의 AI 챗 세션에 대상에게 ADMIN 을 주는 확인 카드 한 장을 남긴다. */
  private long recordRoleGrantCard() {
    String actions =
        "[{\"actionType\":\"user.set_roles\",\"summary\":\"역할 변경\",\"params\":{\"userId\":"
            + target.id()
            + ",\"roles\":[\"ADMIN\"]}}]";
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

  private void assertAdminActionsRejected(String access) {
    for (Call c : adminActions()) {
      assertRejected(send(access, c), c.path());
    }
    assertThat(agentKeyRows()).isZero();
    assertThat(newUserRows()).isZero();
    assertThat(roleNamesOf(target.id())).containsExactly("USER");
    assertThat(credentialRows()).isZero();
  }

  /** 끝난 세션 거절 — 401 과 안내 문구(다른 이유의 401 과 가른다). */
  private void assertRejected(ResponseEntity<String> res, String description) {
    assertThat(res.getStatusCode()).as(description).isEqualTo(HttpStatus.UNAUTHORIZED);
    assertThat(res.getBody()).as(description).contains("종료된 로그인 세션입니다");
  }

  private void assertRoleChangeAllowed(String access) {
    assertThat(send(access, roleChange()).getStatusCode()).isEqualTo(HttpStatus.NO_CONTENT);
    assertThat(roleNamesOf(target.id())).containsExactly("ADMIN");
  }

  private AuthService.LoginResult login(TestFixtures.LoginableHuman user) {
    return authService.login(new LoginRequest(user.username(), PASSWORD));
  }

  private UUID sessionIdOf(String accessToken) {
    return jwt.getSessionIdFromToken(accessToken);
  }

  /** 관리자의 비밀번호를 바꿔 모든 세션을 끊고, 바꾼 브라우저가 이어 쓸 새 refresh 토큰을 돌려준다. */
  private String changePassword() {
    return userService.changePassword(
        admin.id(), PASSWORD, NEW_PASSWORD, AuthDetails.PASSWORD, null);
  }

  /** 그 access 토큰의 로그인 세션을 로그아웃한다. */
  private void logout(String accessToken) {
    authService.logout(jwt.getUserIdFromToken(accessToken), sessionIdOf(accessToken), null, null);
  }

  /** 실제 access 토큰을 실어 부른다 — 4xx 도 예외 대신 응답으로 돌려준다. */
  private ResponseEntity<String> send(String accessToken, Call call) {
    HttpHeaders headers = new HttpHeaders();
    headers.setBearerAuth(accessToken);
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

  private int agentKeyRows() {
    return callInTenant(
        1L, () -> baseDsl.fetchCount(AGENT_API_KEY, AGENT_API_KEY.USER_ID.eq(agentId)));
  }

  private int credentialRows() {
    return callInTenant(
        1L, () -> baseDsl.fetchCount(AI_AGENT_CREDENTIAL, AI_AGENT_CREDENTIAL.USER_ID.eq(agentId)));
  }

  private int newUserRows() {
    return baseDsl.fetchCount(USER, USER.USERNAME.eq(newUsername));
  }

  private List<String> roleNamesOf(long userId) {
    return callInTenant(
        1L,
        () ->
            baseDsl
                .select(ROLE.NAME)
                .from(USER_ROLE)
                .join(ROLE)
                .on(ROLE.ID.eq(USER_ROLE.ROLE_ID))
                .where(USER_ROLE.USER_ID.eq(userId))
                .fetch(ROLE.NAME));
  }
}
