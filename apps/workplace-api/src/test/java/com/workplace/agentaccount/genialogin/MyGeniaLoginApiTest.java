package com.workplace.agentaccount.genialogin;

import static com.workplace.jooq.Tables.AGENT_ACCOUNT;
import static com.workplace.jooq.Tables.GENIA_LOGIN_SESSION;
import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.anyString;
import static org.mockito.Mockito.doAnswer;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.verify;
import static org.springframework.security.test.web.servlet.request.SecurityMockMvcRequestPostProcessors.authentication;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.delete;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import com.workplace.agentaccount.dto.GeniaLoginStartRequest;
import com.workplace.global.tenant.TenantContext;
import com.workplace.support.IntegrationTestBase;
import com.workplace.support.TestFixtures;
import com.workplace.support.WebSessionAuth;
import java.time.Instant;
import java.util.List;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.http.MediaType;
import org.springframework.security.core.Authentication;
import org.springframework.security.core.GrantedAuthority;
import org.springframework.security.core.authority.SimpleGrantedAuthority;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.ResultActions;
import org.springframework.test.web.servlet.request.MockHttpServletRequestBuilder;
import org.springframework.transaction.annotation.Transactional;
import org.springframework.web.client.RestClient;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.ObjectMapper;

/**
 * 개인 비서 Gen:iA 로그인 API(WP-2174) 통합 테스트 — 시작(설정 주소 baseURL 반영·accountId·label 거부), 성공 응답의 토큰·이메일(한 번
 * 노출, agent_account 미생성·만료는 토큰 만료), 취소, 관리자(AGENT_ACCOUNT) 진행과의 공존, 본인 외 404. Gen:iA 서버는 가짜
 * 서버(FakeGeniaServer)를 spy 위임으로 쓰고 토큰 값은 모두 가짜다.
 */
@Transactional
class MyGeniaLoginApiTest extends IntegrationTestBase {

  private static final String BASE = "/api/v1/users/me/assistant/genia-logins";
  private static final String ADMIN_BASE = "/api/v1/admin/agent-accounts/genia-logins";

  private static final String AUTHORIZE_URL = "https://login.example.test/authorize?client=x";
  private static final String STATE = "st-SECRET-my-assistant-state";
  private static final String ACCESS_TOKEN = "tok-my-SECRET-access";
  private static final String EMAIL = "me@iacloud.kr";

  /** 가짜 서버가 주는 토큰 만료 — 성공 응답의 expiresAt 은 진행 만료가 아니라 이 값이어야 한다. */
  private static final long TOKEN_EXPIRES_EPOCH = 1765000000L;

  @Autowired MockMvc mvc;
  @Autowired ObjectMapper om;
  @Autowired GeniaLoginClient geniaClient;
  @Autowired GeniaLoginService geniaLogins;
  @Autowired GeniaLoginProperties props;

  private FakeGeniaServer fake;
  private GeniaLoginClient toFake;
  private long user;
  private long other;

  /** 본인(관리자 역할 없는 일반 구성원)과 다른 사용자를 시드하고 가짜 Gen:iA 서버를 띄운다. */
  @BeforeEach
  void seed() throws Exception {
    TenantContext.set(1L);
    user = TestFixtures.activeMemberOfCurrentTenant(baseDsl, TestFixtures.createHuman(baseDsl));
    other = TestFixtures.activeMemberOfCurrentTenant(baseDsl, TestFixtures.createHuman(baseDsl));
    fake = new FakeGeniaServer();
    toFake = new GeniaLoginClient(RestClient.create(), fake.url(), "genia-works");
    // 공통 spy 를 가짜 서버로 위임시킨다 — 실제 클라이언트 파싱까지 지나가면서 바깥 서버로는 나가지 않는다.
    doAnswer(inv -> toFake.start(inv.getArgument(0))).when(geniaClient).start(anyString());
    doAnswer(inv -> toFake.poll(inv.getArgument(0), inv.getArgument(1)))
        .when(geniaClient)
        .poll(anyString(), anyString());
  }

  @AfterEach
  void stopFake() {
    fake.close();
  }

  /** 가짜 서버에 로그인 시작 응답을 넣는다 — interval 은 1 이상만 준다(클라이언트가 0 을 기본값 2초로 바꾼다). */
  private void enqueueStart(int intervalSeconds) {
    fake.enqueue(
        "/auth/login",
        200,
        "{\"authorize_url\":\""
            + AUTHORIZE_URL
            + "\",\"state\":\""
            + STATE
            + "\",\"interval\":"
            + intervalSeconds
            + "}");
  }

  /** 가짜 서버에 성공(토큰·만료·이메일) 응답을 넣는다. */
  private void enqueueSuccess() {
    fake.enqueue(
        "/auth/login/token",
        200,
        "{\"access_token\":\""
            + ACCESS_TOKEN
            + "\",\"expires_at\":"
            + TOKEN_EXPIRES_EPOCH
            + ",\"user\":{\"email\":\""
            + EMAIL
            + "\",\"role\":\"member\"}}");
  }

  /**
   * 웹 로그인 세션 인증 — 개인 비서 API 는 @RequireWebSession 만이라 권한이 없다(누구나 자기 진행만). 관리자 API 를 부를 때만 user:write
   * 권한을 더한다.
   */
  private Authentication webSession(long userId, boolean withUserWrite) {
    return WebSessionAuth.of(
        userId,
        withUserWrite
            ? List.of(new SimpleGrantedAuthority("user:write"))
            : List.<GrantedAuthority>of());
  }

  /** 요청 필터가 끝나면 TenantContext 가 비워지므로 매 호출 전에 테넌트를 다시 맞춘다. */
  private ResultActions call(MockHttpServletRequestBuilder b, Authentication auth)
      throws Exception {
    TenantContext.set(1L);
    return mvc.perform(b.with(authentication(auth)));
  }

  private JsonNode json(ResultActions r) throws Exception {
    return om.readTree(r.andReturn().getResponse().getContentAsString());
  }

  /** 개인 비서 로그인 시작 — 본문은 언제나 {} 다. */
  private ResultActions start() throws Exception {
    return call(
        post(BASE).contentType(MediaType.APPLICATION_JSON).content("{}"), webSession(user, false));
  }

  private String startId() throws Exception {
    return json(start().andExpect(status().isCreated())).get("id").asString();
  }

  private ResultActions getLogin(String id) throws Exception {
    return call(get(BASE + "/" + id), webSession(user, false));
  }

  /** 시작은 인증 주소와 설정 주소 baseURL 을 준다 — baseURL 은 하드코딩이 아니라 GENIA_SERVER_URL + "/v1" 이다. */
  @Test
  void start_returnsAuthorizeUrlAndBaseUrl() throws Exception {
    enqueueStart(0);

    JsonNode body =
        json(
            start()
                .andExpect(status().isCreated())
                .andExpect(jsonPath("$.status").value("PENDING"))
                .andExpect(jsonPath("$.authorizeUrl").value(AUTHORIZE_URL))
                .andExpect(jsonPath("$.expiresAt").isNotEmpty())
                .andExpect(jsonPath("$.baseURL").value(props.serverUrl() + "/v1")));

    assertThat(body.get("id").asString()).isNotBlank();
  }

  /**
   * accountId·label 은 개인 비서 시작에 넣을 수 없다 — 넣으면 400 이고 Gen:iA 를 부르지도 않는다(안 그럴 경우 한 구성원이 관리자용
   * agent_account 를 무권한으로 교체할 수 있다).
   */
  @Test
  void start_rejectsAccountIdAndLabel() throws Exception {
    call(
            post(BASE)
                .contentType(MediaType.APPLICATION_JSON)
                .content("{\"accountId\":1,\"label\":\"x\"}"),
            webSession(user, false))
        .andExpect(status().isBadRequest());

    verify(geniaClient, never()).start(anyString());
  }

  /**
   * 성공하면 계정을 만들지 않고 응답에 accessToken·accountEmail 을 준다 — 만료는 토큰 만료 시각이고, 한 번 준 토큰은 다음 조회부터 없다(컬럼 주석의
   * 「응답에 내준 뒤 정리」).
   */
  @Test
  void status_returnsTokenOnceOnSuccess() throws Exception {
    enqueueStart(1);
    enqueueSuccess();
    String id = startId();
    // 폴링 간격(1초)이 지나야 조회 안에서 Gen:iA 를 폴링한다 — 시계를 기다려야 하므로 여기서 한 번 기다린다.
    Thread.sleep(1100);

    JsonNode done =
        json(
            getLogin(id)
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.status").value("SUCCEEDED"))
                .andExpect(jsonPath("$.accessToken").value(ACCESS_TOKEN))
                .andExpect(jsonPath("$.accountEmail").value(EMAIL)));

    // 성공 상태의 expiresAt 은 토큰 만료 시각이다 — 시작·대기의 expiresAt(진행 만료)과 다른 값.
    assertThat(Instant.parse(done.get("expiresAt").asString()))
        .isEqualTo(Instant.ofEpochSecond(TOKEN_EXPIRES_EPOCH));
    // agent_account 테이블에 행이 새로 생기지 않는다(개인 비서는 응답 토큰으로 웹이 등록을 마친다).
    TenantContext.set(1L);
    assertThat(baseDsl.fetchCount(AGENT_ACCOUNT, AGENT_ACCOUNT.CREATED_BY.eq(user))).isZero();

    // 한 번 내준 토큰은 다시 주지 않는다(결과 상태·이메일은 그대로다).
    getLogin(id)
        .andExpect(status().isOk())
        .andExpect(jsonPath("$.status").value("SUCCEEDED"))
        .andExpect(jsonPath("$.accountEmail").value(EMAIL))
        .andExpect(jsonPath("$.accessToken").doesNotExist());
  }

  /** 취소(DELETE)는 본인 진행을 지운다 — 지우고 나면 조회는 404, 없는 진행 취소도 204(멱등). */
  @Test
  void cancel_deletesOwnSession() throws Exception {
    enqueueStart(0);
    String id = startId();

    call(delete(BASE + "/" + id), webSession(user, false)).andExpect(status().isNoContent());
    getLogin(id).andExpect(status().isNotFound());

    call(delete(BASE + "/no-such-login"), webSession(user, false))
        .andExpect(status().isNoContent());
  }

  /**
   * 같은 사람의 관리자(AGENT_ACCOUNT) 진행 중에 개인 비서(MY_ASSISTANT) 진행을 시작해도 한쪽이 지워지지 않는다 — 관리자 진행의 loginId 로
   * 관리자 조회가 여전히 200 이어야 한다(유일 제약이 대상까지 넓어져야 성립).
   */
  @Test
  void adminAndPersonalTargetsCoexist() throws Exception {
    TestFixtures.grantRole(baseDsl, user, "ADMIN");
    enqueueStart(3600); // 폴링하지 않게 긴 간격 — 진행 상태만 본다.
    String adminLoginId = geniaLogins.start(user, new GeniaLoginStartRequest(null, null)).id();
    enqueueStart(3600);
    String myLoginId = startId();

    assertThat(myLoginId).isNotEqualTo(adminLoginId);
    call(get(ADMIN_BASE + "/" + adminLoginId), webSession(user, true))
        .andExpect(status().isOk())
        .andExpect(jsonPath("$.status").value("PENDING"));
    getLogin(myLoginId).andExpect(status().isOk()).andExpect(jsonPath("$.status").value("PENDING"));
    TenantContext.set(1L);
    assertThat(baseDsl.fetchCount(GENIA_LOGIN_SESSION, GENIA_LOGIN_SESSION.USER_ID.eq(user)))
        .isEqualTo(2);
  }

  /**
   * 대상이 다른 진행은 404 — /users/me 경로가 관리자(AGENT_ACCOUNT) 진행을, 관리자 경로가 개인 비서(MY_ASSISTANT) 진행을 조회·취소하지
   * 못한다(WP-2174 리뷰 후속 3). save_target 을 비교하지 않으면 한쪽 경로가 다른 쪽 진행을 읽고(계정 저장 포함) 지운다.
   */
  @Test
  void targetMismatch_is404_andLeavesBothSessions() throws Exception {
    TestFixtures.grantRole(baseDsl, user, "ADMIN");
    enqueueStart(3600); // 폴링하지 않게 긴 간격 — 진행 상태만 본다.
    String adminLoginId = geniaLogins.start(user, new GeniaLoginStartRequest(null, null)).id();
    enqueueStart(3600);
    String myLoginId = startId();

    // 개인 비서 경로로 관리자 진행 — 조회·취소 모두 404, 진행은 지워지지 않는다.
    call(get(BASE + "/" + adminLoginId), webSession(user, false)).andExpect(status().isNotFound());
    call(delete(BASE + "/" + adminLoginId), webSession(user, false))
        .andExpect(status().isNotFound());
    // 관리자 경로로 개인 비서 진행 — 역시 404.
    call(get(ADMIN_BASE + "/" + myLoginId), webSession(user, true))
        .andExpect(status().isNotFound());
    call(delete(ADMIN_BASE + "/" + myLoginId), webSession(user, true))
        .andExpect(status().isNotFound());

    TenantContext.set(1L);
    assertThat(baseDsl.fetchCount(GENIA_LOGIN_SESSION, GENIA_LOGIN_SESSION.USER_ID.eq(user)))
        .isEqualTo(2);
    // 각자 경로로는 그대로 보인다.
    call(get(ADMIN_BASE + "/" + adminLoginId), webSession(user, true)).andExpect(status().isOk());
    getLogin(myLoginId).andExpect(status().isOk());
  }

  /** 본인 세션만 볼 수 있다 — 다른 사용자의 loginId 조회는 404 다. */
  @Test
  void status_otherUsersLoginIs404() throws Exception {
    enqueueStart(0);
    String id = startId();

    call(get(BASE + "/" + id), webSession(other, false)).andExpect(status().isNotFound());
    // 본인에게는 그대로 200.
    getLogin(id).andExpect(status().isOk());
  }
}
