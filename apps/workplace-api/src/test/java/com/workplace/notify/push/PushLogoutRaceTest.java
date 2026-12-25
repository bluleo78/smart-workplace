package com.workplace.notify.push;

import static com.workplace.jooq.Tables.AUDIT_LOG;
import static com.workplace.jooq.Tables.LOGIN_ATTEMPTS;
import static com.workplace.jooq.Tables.PUSH_SUBSCRIPTION;
import static com.workplace.jooq.Tables.REFRESH_TOKEN;
import static com.workplace.jooq.Tables.USER;
import static org.assertj.core.api.Assertions.assertThat;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.delete;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;

import com.jayway.jsonpath.JsonPath;
import com.workplace.auth.dto.LoginRequest;
import com.workplace.auth.repository.RefreshTokenRepository;
import com.workplace.auth.service.AuthService;
import com.workplace.auth.web.RefreshTokenCookies;
import com.workplace.global.security.AuthDetails;
import com.workplace.global.security.JwtTokenProvider;
import com.workplace.support.IntegrationTestBase;
import com.workplace.support.TestFixtures;
import com.workplace.support.TestFixtures.LoginableHuman;
import com.workplace.user.service.UserService;
import jakarta.servlet.http.Cookie;
import java.security.interfaces.ECPublicKey;
import java.util.ArrayList;
import java.util.List;
import java.util.UUID;
import java.util.concurrent.Callable;
import java.util.concurrent.CyclicBarrier;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.Future;
import java.util.concurrent.TimeUnit;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.http.MediaType;
import org.springframework.mock.web.MockHttpServletResponse;
import org.springframework.security.crypto.password.PasswordEncoder;
import org.springframework.test.web.servlet.MockMvc;

/**
 * WP-3461 — 로그아웃과 겹친 푸시 등록·삭제. 끝난 로그인 세션의 등록은 거절되고, 로그아웃은 이 기기 등록을 함께 지워야 한다. 동시 실행이 커밋을 봐야 하므로 테스트
 * 트랜잭션을 두지 않고, 만든 행은 끝에 지운다(테넌트는 지울 수 없어 기본 테넌트 1 을 쓴다).
 */
class PushLogoutRaceTest extends IntegrationTestBase {

  private static final String PASSWORD = "Password123";
  private static final String NEW_PASSWORD = "Password456";
  private static final String SUBSCRIPTIONS = "/api/v1/push/subscriptions";

  @Autowired private MockMvc mvc;
  @Autowired private AuthService authService;
  @Autowired private UserService userService;
  @Autowired private JwtTokenProvider jwt;
  @Autowired private PasswordEncoder passwordEncoder;
  @Autowired private PushSubscriptionRepository subs;
  @Autowired private RefreshTokenRepository refreshTokens;

  private final List<LoginableHuman> users = new ArrayList<>();
  private final String p256dh =
      EcKeys.b64e(EcKeys.encodePublic((ECPublicKey) EcKeys.generate().getPublic()));
  private final String authSecret = EcKeys.b64e(new byte[16]);

  private LoginableHuman userA;
  private LoginableHuman userB;

  /** 로그인 세션 하나 — 진짜 access·refresh 토큰. */
  private record Session(LoginableHuman user, String access, String refresh) {}

  @BeforeEach
  void setUp() {
    userA = createUser();
    userB = createUser();
  }

  @AfterEach
  void cleanup() {
    List<Long> ids = users.stream().map(LoginableHuman::id).toList();
    List<String> names = users.stream().map(LoginableHuman::username).toList();
    cleanupInTenant(
        1L,
        () -> {
          baseDsl.deleteFrom(PUSH_SUBSCRIPTION).where(PUSH_SUBSCRIPTION.USER_ID.in(ids)).execute();
          baseDsl.deleteFrom(LOGIN_ATTEMPTS).where(LOGIN_ATTEMPTS.USERNAME.in(names)).execute();
          baseDsl.deleteFrom(AUDIT_LOG).where(AUDIT_LOG.USER_ID.in(ids)).execute();
          baseDsl.deleteFrom(REFRESH_TOKEN).where(REFRESH_TOKEN.USER_ID.in(ids)).execute();
          baseDsl.deleteFrom(USER).where(USER.ID.in(ids)).execute();
        });
  }

  /** 테넌트 1 멤버인 로그인 가능 사용자를 만들고 정리 목록에 넣는다. */
  private LoginableHuman createUser() {
    LoginableHuman user =
        TestFixtures.createLoginableHuman(baseDsl, passwordEncoder.encode(PASSWORD));
    users.add(user);
    callInTenant(1L, () -> withMembership(user.id()));
    return user;
  }

  /** 새 로그인 세션(새 family)을 연다. */
  private Session login(LoginableHuman user) {
    var result = authService.login(new LoginRequest(user.username(), PASSWORD));
    return new Session(user, result.accessToken(), result.refreshToken());
  }

  /** 겹치지 않는 공인 IP endpoint(DNS 조회 없이 검증을 통과). */
  private static String endpoint() {
    return "https://203.0.113.10/push/" + UUID.randomUUID();
  }

  /** 푸시 등록을 호출하고 HTTP 상태를 돌려준다. */
  private int register(String access, String endpoint) throws Exception {
    String body =
        """
        {"endpoint":"%s","keys":{"p256dh":"%s","auth":"%s"}}"""
            .formatted(endpoint, p256dh, authSecret);
    return mvc.perform(
            post(SUBSCRIPTIONS)
                .header("Authorization", "Bearer " + access)
                .contentType(MediaType.APPLICATION_JSON)
                .content(body))
        .andReturn()
        .getResponse()
        .getStatus();
  }

  /** 푸시 해제를 호출하고 HTTP 상태를 돌려준다. */
  private int unregister(String access, String endpoint) throws Exception {
    return mvc.perform(
            delete(SUBSCRIPTIONS)
                .header("Authorization", "Bearer " + access)
                .contentType(MediaType.APPLICATION_JSON)
                .content("{\"endpoint\":\"" + endpoint + "\"}"))
        .andReturn()
        .getResponse()
        .getStatus();
  }

  /** 로그아웃. refresh 가 null 이면 쿠키 없이, endpoint 가 null 이면 본문 없이 보낸다. */
  private int logout(String access, String refresh, String endpoint) throws Exception {
    var request = post("/api/v1/auth/logout").header("Authorization", "Bearer " + access);
    if (refresh != null) {
      request.cookie(new Cookie(RefreshTokenCookies.NAME, refresh));
    }
    if (endpoint != null) {
      request
          .contentType(MediaType.APPLICATION_JSON)
          .content("{\"pushEndpoint\":\"" + endpoint + "\"}");
    }
    return mvc.perform(request).andReturn().getResponse().getStatus();
  }

  /** 워크스페이스 1 선택을 호출한 응답. */
  private MockHttpServletResponse requestSelectTenant(Session session) throws Exception {
    return mvc.perform(
            post("/api/v1/auth/select-tenant")
                .header("Authorization", "Bearer " + session.access())
                .contentType(MediaType.APPLICATION_JSON)
                .content("{\"tenantId\":1}"))
        .andReturn()
        .getResponse();
  }

  /** 워크스페이스 1 을 다시 고르고 새 access·refresh 토큰(쿠키)을 돌려준다. */
  private Session selectTenant(Session session) throws Exception {
    var response = requestSelectTenant(session);
    assertThat(response.getStatus()).isEqualTo(200);
    return new Session(
        session.user(),
        JsonPath.read(response.getContentAsString(), "$.accessToken"),
        response.getCookie(RefreshTokenCookies.NAME).getValue());
  }

  @Test
  void lateRegister_afterLogout_isRejected() throws Exception {
    Session a = login(userA);
    String ep = endpoint();
    assertThat(logout(a.access(), a.refresh(), null)).isEqualTo(204);

    assertThat(register(a.access(), ep)).isEqualTo(401);
    assertThat(subs.findOwner(ep)).isEmpty();
  }

  @Test
  void lateRegister_afterNextUserRegistered_keepsNextOwner() throws Exception {
    Session a = login(userA);
    String ep = endpoint();
    assertThat(logout(a.access(), a.refresh(), null)).isEqualTo(204);
    Session b = login(userB);
    assertThat(register(b.access(), ep)).isEqualTo(204);

    assertThat(register(a.access(), ep)).isEqualTo(401);
    assertThat(subs.findOwner(ep)).contains(userB.id());
  }

  @Test
  void lateDelete_afterNextUserRegistered_keepsNextOwner() throws Exception {
    Session a = login(userA);
    String ep = endpoint();
    assertThat(logout(a.access(), a.refresh(), null)).isEqualTo(204);
    Session b = login(userB);
    assertThat(register(b.access(), ep)).isEqualTo(204);

    assertThat(unregister(a.access(), ep)).isEqualTo(204);
    assertThat(subs.findOwner(ep)).contains(userB.id());
  }

  /** 쿠키가 없어도 access 토큰 자신의 세션은 끝난다. */
  @Test
  void lateRegister_afterLogoutWithoutCookie_isRejected() throws Exception {
    Session a = login(userA);
    String ep = endpoint();
    assertThat(logout(a.access(), null, null)).isEqualTo(204);

    assertThat(register(a.access(), ep)).isEqualTo(401);
    assertThat(subs.findOwner(ep)).isEmpty();
  }

  /** 탭의 토큰과 쿠키의 세션이 다르면 둘 다 끝난다. */
  @Test
  void lateRegister_afterLogoutWithOtherSessionCookie_isRejected() throws Exception {
    Session tab = login(userA);
    Session cookie = login(userA);
    assertThat(logout(tab.access(), cookie.refresh(), null)).isEqualTo(204);

    assertThat(register(tab.access(), endpoint())).isEqualTo(401);
    assertThat(register(cookie.access(), endpoint())).isEqualTo(401);
  }

  /** 쿠키가 다음 사용자 것이면 그 세션은 끊지 않고(WP-627), 토큰의 세션만 끝난다. */
  @Test
  void lateRegister_afterLogoutWithNextUsersCookie_keepsNextOwner() throws Exception {
    Session a = login(userA);
    Session b = login(userB);
    String ep = endpoint();
    assertThat(logout(a.access(), b.refresh(), null)).isEqualTo(204);
    assertThat(register(b.access(), ep)).isEqualTo(204);

    assertThat(register(a.access(), ep)).isEqualTo(401);
    assertThat(subs.findOwner(ep)).contains(userB.id());
    assertThat(refresh(b.refresh())).isEqualTo(200);
  }

  /** 워크스페이스를 바꿔도 같은 로그인 세션이라, 바꾸기 전 토큰도 로그아웃으로 끝난다. */
  @Test
  void lateRegister_fromBeforeTenantSwitch_isRejected() throws Exception {
    Session before = login(userA);
    Session after = selectTenant(before);
    assertThat(logout(after.access(), after.refresh(), null)).isEqualTo(204);

    assertThat(register(before.access(), endpoint())).isEqualTo(401);
  }

  /** 옛 refresh 토큰을 든 다른 탭의 갱신이 탈취로 오판되지 않는다. */
  @Test
  void selectTenant_keepsOldRefreshTokenUsable() throws Exception {
    Session before = login(userA);
    Session after = selectTenant(before);

    assertThat(refresh(before.refresh())).isEqualTo(200);
    assertThat(register(after.access(), endpoint())).isEqualTo(204);
  }

  /** 끝난 세션의 토큰으로는 워크스페이스를 골라 새 로그인을 열 수 없다. */
  @Test
  void selectTenant_afterLogout_isRejected() throws Exception {
    Session a = login(userA);
    assertThat(logout(a.access(), a.refresh(), null)).isEqualTo(204);

    var response = requestSelectTenant(a);
    assertThat(response.getStatus()).isEqualTo(401);
    assertThat(response.getCookie(RefreshTokenCookies.NAME)).isNull();
  }

  /** 같은 사용자가 다시 로그인해 등록한 행도 앞 세션의 늦은 삭제가 지우지 못한다. */
  @Test
  void lateDelete_afterSameUserLoggedInAgain_keepsRow() throws Exception {
    Session first = login(userA);
    String ep = endpoint();
    assertThat(logout(first.access(), first.refresh(), null)).isEqualTo(204);
    Session second = login(userA);
    assertThat(register(second.access(), ep)).isEqualTo(204);

    assertThat(unregister(first.access(), ep)).isEqualTo(204);
    assertThat(subs.findOwner(ep)).contains(userA.id());
  }

  @Test
  void logout_withPushEndpoint_deletesRowInSameRequest() throws Exception {
    Session a = login(userA);
    String ep = endpoint();
    assertThat(register(a.access(), ep)).isEqualTo(204);

    assertThat(logout(a.access(), a.refresh(), ep)).isEqualTo(204);
    assertThat(subs.findOwner(ep)).isEmpty();
  }

  @Test
  void logout_withoutCookie_stillDeletesPushRow() throws Exception {
    Session a = login(userA);
    String ep = endpoint();
    assertThat(register(a.access(), ep)).isEqualTo(204);

    assertThat(logout(a.access(), null, ep)).isEqualTo(204);
    assertThat(subs.findOwner(ep)).isEmpty();
  }

  @Test
  void logout_withOthersEndpoint_keepsRow() throws Exception {
    Session a = login(userA);
    Session b = login(userB);
    String ep = endpoint();
    assertThat(register(b.access(), ep)).isEqualTo(204);

    assertThat(logout(a.access(), a.refresh(), ep)).isEqualTo(204);
    assertThat(subs.findOwner(ep)).contains(userB.id());
  }

  /** 이미 끝난 세션의 늦은 로그아웃은 같은 사용자가 다시 로그인해 만든 등록을 지우지 않는다. */
  @Test
  void lateLogout_afterSameUserLoggedInAgain_keepsRow() throws Exception {
    Session first = login(userA);
    String ep = endpoint();
    assertThat(register(first.access(), ep)).isEqualTo(204);
    assertThat(logout(first.access(), first.refresh(), ep)).isEqualTo(204);
    Session second = login(userA);
    assertThat(register(second.access(), ep)).isEqualTo(204);

    assertThat(logout(first.access(), first.refresh(), ep)).isEqualTo(204);
    assertThat(subs.findOwner(ep)).contains(userA.id());
  }

  /** 토큰의 세션은 끝났어도 쿠키의 세션이 살아 있으면 지금 로그인을 끝내는 것이라 등록을 지운다. */
  @Test
  void logout_ofEndedTokenWithLiveCookie_deletesRow() throws Exception {
    Session first = login(userA);
    assertThat(logout(first.access(), first.refresh(), null)).isEqualTo(204);
    Session second = login(userA);
    String ep = endpoint();
    assertThat(register(second.access(), ep)).isEqualTo(204);

    assertThat(logout(first.access(), second.refresh(), ep)).isEqualTo(204);
    assertThat(subs.findOwner(ep)).isEmpty();
  }

  /** 비밀번호 변경으로 끝난 세션이라도 로그아웃은 그 전에 한 이 기기 등록을 지운다. */
  @Test
  void logout_ofEndedSession_stillDeletesOwnPushRow() throws Exception {
    Session a = login(userA);
    String ep = endpoint();
    assertThat(register(a.access(), ep)).isEqualTo(204);
    changePassword(userA);

    assertThat(logout(a.access(), null, ep)).isEqualTo(204);
    assertThat(subs.findOwner(ep)).isEmpty();
  }

  @Test
  void logout_withoutBody_isNoContent() throws Exception {
    Session a = login(userA);

    assertThat(logout(a.access(), a.refresh(), null)).isEqualTo(204);
  }

  /** DB 가 받지 못하는 NUL 이 endpoint 에 섞여도 로그아웃(세션 폐기)은 돼야 한다. */
  @Test
  void logout_withNulInEndpoint_stillRevokesSession() throws Exception {
    Session a = login(userA);

    assertThat(logout(a.access(), a.refresh(), "https://203.0.113.10/push/\\u0000")).isEqualTo(204);
    assertThat(register(a.access(), endpoint())).isEqualTo(401);
  }

  @Test
  void register_withRefreshedToken_succeeds() throws Exception {
    Session a = login(userA);
    String refreshed = authService.refresh(a.refresh()).accessToken();

    assertThat(register(refreshed, endpoint())).isEqualTo(204);
    assertThat(register(a.access(), endpoint())).isEqualTo(204);
  }

  @Test
  void register_withSelectedTenantToken_succeeds() throws Exception {
    String access =
        authService.selectTenant(userA.id(), 1L, AuthDetails.PASSWORD, null).accessToken();

    assertThat(register(access, endpoint())).isEqualTo(204);
  }

  /** 비밀번호를 바꿔 이 사용자의 세션을 모두 폐기하고, 새로 발급된 refresh 토큰을 돌려준다. */
  private String changePassword(LoginableHuman user) {
    return callInTenant(
        1L,
        () ->
            userService.changePassword(
                user.id(), PASSWORD, NEW_PASSWORD, AuthDetails.PASSWORD, null));
  }

  @Test
  void register_afterPasswordChange_oldTokenRejected_newTokenAccepted() throws Exception {
    Session a = login(userA);
    String reissued = changePassword(userA);

    assertThat(register(a.access(), endpoint())).isEqualTo(401);
    assertThat(register(authService.refresh(reissued).accessToken(), endpoint())).isEqualTo(204);
  }

  @Test
  void register_withoutSessionClaim_succeeds() throws Exception {
    String access = jwt.generateAccessToken(userA.id(), "a");

    assertThat(register(access, endpoint())).isEqualTo(204);
  }

  /** refresh 쿠키로 토큰을 갱신하고 HTTP 상태를 돌려준다. */
  private int refresh(String refreshToken) throws Exception {
    return mvc.perform(
            post("/api/v1/auth/refresh").cookie(new Cookie(RefreshTokenCookies.NAME, refreshToken)))
        .andReturn()
        .getResponse()
        .getStatus();
  }

  /** 두 작업을 같은 순간에 출발시키는 태스크로 감싼다. */
  private static Callable<Integer> atBarrier(CyclicBarrier barrier, Callable<Integer> work) {
    return () -> {
      barrier.await(10, TimeUnit.SECONDS);
      return work.call();
    };
  }

  /** 두 작업을 같은 순간에 출발시켜 각각의 HTTP 상태를 돌려주는 손잡이. */
  private interface Race {
    int[] run(Callable<Integer> first, Callable<Integer> second) throws Exception;
  }

  /** 반복 한 회 — 준비하고, race 로 겹쳐 돌리고, 결과를 단언한다. */
  private interface Round {
    void run(int round, Race race) throws Exception;
  }

  /** 겹침은 우연에 달려 있어 20번 반복한다. */
  private static void repeatRace(Round round) throws Exception {
    ExecutorService pool = Executors.newFixedThreadPool(2);
    try {
      Race race =
          (first, second) -> {
            CyclicBarrier barrier = new CyclicBarrier(2);
            Future<Integer> one = pool.submit(atBarrier(barrier, first));
            Future<Integer> two = pool.submit(atBarrier(barrier, second));
            return new int[] {one.get(30, TimeUnit.SECONDS), two.get(30, TimeUnit.SECONDS)};
          };
      for (int i = 0; i < 20; i++) {
        round.run(i, race);
      }
    } finally {
      pool.shutdownNow();
      pool.awaitTermination(30, TimeUnit.SECONDS);
    }
  }

  /** 갱신이 만든 새 토큰 행이 로그아웃의 폐기를 빠져나가 세션이 살아남으면 안 된다. */
  @Test
  void concurrentRefreshAndLogout_endsSession() throws Exception {
    repeatRace(
        (round, race) -> {
          Session a = login(userA);
          int[] status =
              race.run(() -> refresh(a.refresh()), () -> logout(a.access(), a.refresh(), null));

          assertThat(status[1]).isEqualTo(204);
          assertThat(status[0]).isIn(200, 401);
          assertThat(refreshTokens.existsLiveTokenInFamily(jwt.getSessionIdFromToken(a.access())))
              .as("round %d", round)
              .isFalse();
          assertThat(register(a.access(), endpoint())).as("round %d", round).isEqualTo(401);
        });
  }

  /** 같은 토큰의 동시 갱신은 차례로 돌고, 뒤의 것은 grace 로 성공해야 한다. */
  @Test
  void concurrentRefreshOfSameToken_bothSucceed() throws Exception {
    repeatRace(
        (round, race) -> {
          Session a = login(userA);
          int[] status = race.run(() -> refresh(a.refresh()), () -> refresh(a.refresh()));

          assertThat(status).as("round %d", round).containsExactly(200, 200);
        });
  }

  /** 비밀번호 변경과 겹친 등록은 거절되거나, 끊긴 때보다 앞선 등록으로 남아 그 기기의 로그아웃이 지운다. */
  @Test
  void concurrentRegisterAndPasswordChange_logoutStillDeletesRow() throws Exception {
    repeatRace(
        (round, race) -> {
          Session a = login(userA);
          String ep = endpoint();
          int[] status =
              race.run(
                  () -> register(a.access(), ep),
                  () -> {
                    // 비밀번호를 바꾼 뒤의 세션 정리만 겹친다 — 해시 계산을 되풀이하지 않게.
                    callInTenant(
                        1L,
                        () ->
                            authService.revokeSessionsAfterPasswordChange(
                                userA.id(), 1L, AuthDetails.PASSWORD));
                    return 0;
                  });

          assertThat(status[0]).isIn(204, 401);
          assertThat(logout(a.access(), null, ep)).isEqualTo(204);
          assertThat(subs.findOwner(ep)).as("round %d", round).isEmpty();
        });
  }

  @Test
  void concurrentRegisterAndLogout_neverLeavesRow() throws Exception {
    repeatRace(
        (round, race) -> {
          Session a = login(userA);
          String ep = endpoint();
          int[] status =
              race.run(() -> register(a.access(), ep), () -> logout(a.access(), a.refresh(), ep));

          assertThat(status[1]).isEqualTo(204);
          assertThat(status[0]).isIn(204, 401);
          assertThat(subs.findOwner(ep)).as("round %d", round).isEmpty();
        });
  }
}
