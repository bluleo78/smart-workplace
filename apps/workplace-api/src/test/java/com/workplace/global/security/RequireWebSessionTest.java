package com.workplace.global.security;

import static com.workplace.jooq.Tables.MEMBERSHIP;
import static com.workplace.jooq.Tables.ROLE;
import static com.workplace.jooq.Tables.USER;
import static com.workplace.jooq.Tables.USER_ROLE;
import static org.assertj.core.api.Assertions.assertThat;

import com.workplace.auth.dto.IssueAgentKeyRequest;
import com.workplace.auth.dto.IssueUserTokenRequest;
import com.workplace.auth.service.AgentApiKeyService;
import com.workplace.auth.service.UserApiTokenService;
import com.workplace.global.tenant.TenantContext;
import com.workplace.support.IntegrationTestBase;
import com.workplace.support.TestFixtures;
import java.util.ArrayList;
import java.util.List;
import java.util.UUID;
import org.jooq.DSLContext;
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
import org.springframework.web.bind.annotation.RequestMethod;
import org.springframework.web.client.RestTemplate;
import org.springframework.web.servlet.mvc.method.annotation.RequestMappingHandlerMapping;

/**
 * WP-845: 권한·자격 증명을 새로 만드는 관리 동작은 웹 로그인 세션에서만 — ADMIN 의 PAT 로는 403. PAT 로 비밀번호 계정·관리자 역할·AI 키를 만들 수
 * 있으면, 새어 나간 PAT 를 회수해도 그것으로 만든 계정·키로 계속 접근된다(WP-597 과 같은 기준).
 */
class RequireWebSessionTest extends IntegrationTestBase {

  private static final long DEFAULT_TENANT_ID = 1L;
  private static final String DENIED = "웹 로그인 세션에서만 할 수 있습니다";

  /** 어느 표에도 없는 id — 웹 세션 가드가 대상 조회보다 먼저인지, 지나면 「없음」으로 끝나는지만 본다. */
  private static final long MISSING_ID = 987_654_321L;

  /**
   * 웹 로그인 세션 전용 API 전부의 「메서드 경로」 — 수집 결과와 정확히 같아야 한다. 표시가 빠지면 여기서 잡히고, 새로 표시를 붙이면 이 목록에도 적어야 한다. 경로
   * 변수는 모두 {id} 로 적는다.
   */
  private static final List<String> WEB_SESSION_ONLY =
      List.of(
          "POST /api/v1/users",
          "PUT /api/v1/users/{id}/roles",
          "POST /api/v1/roles",
          "PUT /api/v1/roles/{id}/permissions",
          // AI 등록·순서·그룹·키·제공자 연결
          "POST /api/v1/admin/agents",
          "PUT /api/v1/admin/agents/order",
          "PUT /api/v1/admin/agents/{id}/group",
          "POST /api/v1/admin/agents/{id}/keys",
          "POST /api/v1/admin/agents/{id}/provider-credential",
          "POST /api/v1/admin/agent-groups",
          "PUT /api/v1/admin/agent-groups/order",
          "PATCH /api/v1/admin/agent-groups/{id}",
          "DELETE /api/v1/admin/agent-groups/{id}",
          // AI 모델 계정 등록·원문 교체·순서·그룹, AI 를 모델 계정에 묶기·풀기
          "POST /api/v1/admin/agent-accounts",
          "PATCH /api/v1/admin/agent-accounts/{id}",
          "PUT /api/v1/admin/agent-accounts/order",
          "PUT /api/v1/admin/agent-accounts/{id}/group",
          "POST /api/v1/admin/agent-account-groups",
          "PUT /api/v1/admin/agent-account-groups/order",
          "PATCH /api/v1/admin/agent-account-groups/{id}",
          "DELETE /api/v1/admin/agent-account-groups/{id}",
          "PUT /api/v1/admin/agents/{id}/agent-account",
          "DELETE /api/v1/admin/agents/{id}/agent-account",
          // 실행 위치 등록·토큰 발급, 저장소 토큰 등록·폐기(WP-1718 에서 고정)
          "POST /api/v1/admin/agent-locations",
          "POST /api/v1/admin/agent-locations/{id}/token",
          "POST /api/v1/admin/agents/{id}/repo-credentials",
          "DELETE /api/v1/admin/agents/{id}/repo-credentials/{id}",
          // Gen:iA 브라우저 로그인(관리자 계정·개인 비서 WP-2174) — 외부 로그인 진행을 만드는 동작. 클래스에 표시가 붙어 상태 조회·취소도 든다
          "POST /api/v1/admin/agent-accounts/genia-logins",
          "GET /api/v1/admin/agent-accounts/genia-logins/{id}",
          "DELETE /api/v1/admin/agent-accounts/genia-logins/{id}",
          "POST /api/v1/users/me/assistant/genia-logins",
          "GET /api/v1/users/me/assistant/genia-logins/{id}",
          "DELETE /api/v1/users/me/assistant/genia-logins/{id}",
          // 개인 비서의 AI 자격 등록·교체(WP-3587)
          "PUT /api/v1/users/me/assistant/credential",
          // 외부 앱 연결 승인
          "GET /api/v1/oauth/authorize/validate",
          "POST /api/v1/oauth/authorize",
          // 재생 주소(인증 없이 열리는 주소를 만든다)
          "POST /api/v1/drive/files/{id}/playback-url",
          "POST /api/v1/wiki/recordings/{id}/playback-url");

  @Autowired private UserApiTokenService tokenService;
  @Autowired private AgentApiKeyService agentKeyService;
  @Autowired private DSLContext dsl;
  @Autowired private JwtTokenProvider jwt;

  @Autowired
  @Qualifier("requestMappingHandlerMapping")
  private RequestMappingHandlerMapping handlerMapping;

  @LocalServerPort private int port;

  private final RestTemplate rest = new RestTemplateBuilder().build();

  private Long adminId;
  private Long targetId;

  /** AI 키 테스트만 만든다. */
  private Long agentId;

  @BeforeEach
  void seed() {
    long n = System.nanoTime();
    adminId = createUser("admin-ws-" + n, "ADMIN");
    targetId = createUser("target-ws-" + n, "USER");
  }

  @AfterEach
  void cleanup() {
    // AI 를 먼저 지운다 — AI 키의 발급자가 ADMIN 사용자를 참조한다(키는 AI 삭제 때 함께 지워진다).
    for (Long userId : new Long[] {agentId, adminId, targetId}) {
      if (userId == null) continue;
      dsl.deleteFrom(com.workplace.jooq.Tables.AUDIT_LOG)
          .where(com.workplace.jooq.Tables.AUDIT_LOG.USER_ID.eq(userId))
          .execute();
      dsl.deleteFrom(USER).where(USER.ID.eq(userId)).execute();
    }
  }

  /** WP-3543: 표시가 빠진 API 는 아래 테스트들의 반복에서 조용히 빠진다 — 표시된 API 가 손으로 적은 목록과 정확히 같은지 따로 본다. */
  @Test
  void webSessionOnlyApis_matchDeclaredList() {
    assertThat(annotatedCalls())
        .extracting(c -> c[0] + " " + c[1].replace(String.valueOf(MISSING_ID), "{id}"))
        .containsExactlyInAnyOrderElementsOf(WEB_SESSION_ONLY);
  }

  /** ADMIN 의 PAT 로 보낸 권한·자격 증명 생성 요청은 본문을 보기 전에 모두 403 이고 이유를 싣는다. WP-3543: 표시된 API 전부를 본다. */
  @Test
  void adminPat_cannotCreateCredentialsOrGrantRoles() {
    assertForbiddenByEveryWebSessionOnlyApi(patBearer(adminId));
  }

  /**
   * WP-3543: AI 키도 표시된 API 전부에서 403 이다 — 관리 권한 없이 부를 수 있는 API 도 함께 본다. AI 에게 ADMIN 역할을 줘, 권한 부족이
   * 아니라 웹 로그인 검사에서 막히는지 본문 문구로 가른다.
   */
  @Test
  void agentKey_isRejectedByEveryWebSessionOnlyApi() {
    agentId = TestFixtures.createAgentNoToken(dsl);
    joinWithRole(agentId, "ADMIN");
    assertForbiddenByEveryWebSessionOnlyApi(agentKeyBearer(agentId));
  }

  /**
   * WP-3543: 끊긴 로그인(sid 는 있는데 살아 있는 refresh 토큰이 없음)의 access 토큰은 웹 로그인 전용 API 모두에서 401 이다 — 표시만 붙이면
   * 새 API 도 함께 막힌다. 손으로 적은 목록이 아니라 등록된 핸들러에서 모아, 표시된 API 전부를 본다.
   */
  @Test
  void endedSession_isRejectedByEveryWebSessionOnlyApi() {
    String ended =
        "Bearer "
            + jwt.generateAccessToken(
                adminId, "u" + adminId, DEFAULT_TENANT_ID, null, UUID.randomUUID());
    for (String[] c : annotatedCalls()) {
      ResponseEntity<String> res = call(ended, c);
      assertThat(res.getStatusCode()).as(c[0] + " " + c[1]).isEqualTo(HttpStatus.UNAUTHORIZED);
      assertThat(res.getBody()).as(c[0] + " " + c[1]).contains("종료된 로그인 세션입니다");
    }
  }

  /**
   * {@link RequireWebSession} 이 메서드나 컨트롤러 클래스에 붙은 모든 매핑의 {메서드, 경로} — 판정 기준은 PermissionInterceptor 와
   * 같다. 가드가 본문·대상 조회보다 먼저라 경로 변수는 없는 id 로 채운다. 목록이 맞는지는 {@link
   * #webSessionOnlyApis_matchDeclaredList} 가 본다.
   */
  private List<String[]> annotatedCalls() {
    List<String[]> calls = new ArrayList<>();
    handlerMapping
        .getHandlerMethods()
        .forEach(
            (info, handler) -> {
              if (!handler.hasMethodAnnotation(RequireWebSession.class)
                  && !handler.getBeanType().isAnnotationPresent(RequireWebSession.class)) {
                return;
              }
              // 메서드를 안 적은 매핑은 아래 반복에서 조용히 빠진다 — 쓰려면 여기서 먼저 걸린다.
              assertThat(info.getMethodsCondition().getMethods()).as(info.toString()).isNotEmpty();
              for (String pattern : info.getPatternValues()) {
                String path = pattern.replaceAll("\\{[^/]*}", String.valueOf(MISSING_ID));
                for (RequestMethod method : info.getMethodsCondition().getMethods()) {
                  calls.add(new String[] {method.name(), path});
                }
              }
            });
    return calls;
  }

  /** 그 인증으로는 표시된 API 전부가 403 이고 웹 로그인 전용이라는 이유를 싣는다. */
  private void assertForbiddenByEveryWebSessionOnlyApi(String auth) {
    for (String[] c : annotatedCalls()) {
      ResponseEntity<String> res = call(auth, c);
      assertThat(res.getStatusCode()).as(c[0] + " " + c[1]).isEqualTo(HttpStatus.FORBIDDEN);
      assertThat(res.getBody()).as(c[0] + " " + c[1]).contains(DENIED);
    }
  }

  /** {메서드, 경로} 를 그 인증으로 부른다 — GET 이 아니면 빈 본문을 싣는다. */
  private ResponseEntity<String> call(String auth, String[] c) {
    HttpMethod method = HttpMethod.valueOf(c[0]);
    return send(auth, method, c[1], method == HttpMethod.GET ? null : "{}");
  }

  /**
   * WP-1718: 폐기·삭제는 새 접근을 만들지 않아 PAT 로도 된다 — 웹 세션 가드(403)를 지나 각 서비스의 판정(없는 대상 404 등)까지 간다. 사고 대응·정리
   * 자동화에 PAT 를 쓸 수 있게 둔 기준이라, 여기에 웹 세션 가드를 붙이면 이 테스트가 깨져 기준을 다시 정하게 한다.
   */
  @Test
  void adminPat_canRevokeAndDelete() {
    String pat = patBearer(adminId);
    List<String> paths =
        List.of(
            "/api/v1/admin/agent-accounts/" + MISSING_ID,
            "/api/v1/admin/agents/" + targetId + "/keys/" + MISSING_ID,
            "/api/v1/admin/agents/" + MISSING_ID,
            "/api/v1/admin/agent-locations/" + MISSING_ID);
    for (String path : paths) {
      ResponseEntity<String> res = send(pat, HttpMethod.DELETE, path, null);
      assertThat(res.getStatusCode()).as("DELETE " + path).isNotEqualTo(HttpStatus.FORBIDDEN);
      assertThat(res.getStatusCode().is4xxClientError() || res.getStatusCode().is2xxSuccessful())
          .as("DELETE " + path + " → " + res.getStatusCode())
          .isTrue();
    }
  }

  /** 관리자 역할 부여: 웹 세션이면 되고, 같은 ADMIN 의 PAT 로는 역할이 바뀌지 않는다. 읽기는 PAT 로도 된다. */
  @Test
  void roleGrant_webSessionOnly_readsStillWorkWithPat() {
    String body = "{\"roleIds\":[" + roleId("ADMIN") + "]}";
    String path = "/api/v1/users/" + targetId + "/roles";

    assertThat(send(patBearer(adminId), HttpMethod.PUT, path, body).getStatusCode())
        .isEqualTo(HttpStatus.FORBIDDEN);
    assertThat(roleNamesOf(targetId)).containsExactly("USER");

    assertThat(
            send(patBearer(adminId), HttpMethod.GET, "/api/v1/users/" + targetId, null)
                .getStatusCode())
        .isEqualTo(HttpStatus.OK);

    assertThat(send(sessionBearer(adminId), HttpMethod.PUT, path, body).getStatusCode())
        .isEqualTo(HttpStatus.NO_CONTENT);
    assertThat(roleNamesOf(targetId)).containsExactly("ADMIN");
  }

  /** 확인 카드 승인으로 역할을 주는 길(user.set_roles)도 PAT 로는 막힌다. 사전검증은 AI 가 카드를 만들 때 쓰므로 그대로 된다. */
  @Test
  void roleGrantViaConfirmAction_webSessionOnly() {
    String body =
        "{\"actionType\":\"user.set_roles\",\"params\":{\"userId\":"
            + targetId
            + ",\"roles\":[\"ADMIN\"]}}";

    ResponseEntity<String> denied =
        send(patBearer(adminId), HttpMethod.POST, "/api/v1/actions/confirm", body);
    assertThat(denied.getStatusCode()).isEqualTo(HttpStatus.FORBIDDEN);
    assertThat(denied.getBody()).contains(DENIED);
    assertThat(roleNamesOf(targetId)).containsExactly("USER");

    assertThat(
            send(patBearer(adminId), HttpMethod.POST, "/api/v1/actions/validate", body)
                .getStatusCode())
        .isEqualTo(HttpStatus.NO_CONTENT);

    assertThat(
            send(sessionBearer(adminId), HttpMethod.POST, "/api/v1/actions/confirm", body)
                .getStatusCode())
        .isEqualTo(HttpStatus.CREATED);
    assertThat(roleNamesOf(targetId)).containsExactly("ADMIN");
  }

  /**
   * WP-3587: 구성원 활성화는 표시 대신 가드를 직접 불러 위의 반복에 들지 않는다 — ADMIN 역할의 AI 키도 API·확인 카드 모두 403 이고 정지가 풀리지
   * 않는지 따로 본다.
   */
  @Test
  void agentKey_cannotActivateMember() {
    agentId = TestFixtures.createAgentNoToken(dsl);
    joinWithRole(agentId, "ADMIN");
    TestFixtures.suspendMember(dsl, targetId, DEFAULT_TENANT_ID);
    String key = agentKeyBearer(agentId);
    String card =
        "{\"actionType\":\"user.set_active\",\"params\":{\"userId\":"
            + targetId
            + ",\"active\":true}}";

    for (ResponseEntity<String> res :
        List.of(
            send(key, HttpMethod.PUT, "/api/v1/users/" + targetId + "/active", "{\"active\":true}"),
            send(key, HttpMethod.POST, "/api/v1/actions/confirm", card))) {
      assertThat(res.getStatusCode()).as(res.getBody()).isEqualTo(HttpStatus.FORBIDDEN);
      assertThat(res.getBody()).contains(DENIED);
    }
    assertThat(TestFixtures.membershipStatus(dsl, targetId, DEFAULT_TENANT_ID))
        .isEqualTo("SUSPENDED");
  }

  private Long createUser(String username, String role) {
    Long userId =
        dsl.insertInto(USER)
            .set(USER.USERNAME, username)
            .set(USER.PASSWORD, "x")
            .set(USER.NAME, username)
            .set(USER.EMAIL, username + "@example.com")
            .returning(USER.ID)
            .fetchOne()
            .getId();
    joinWithRole(userId, role);
    return userId;
  }

  /** 사용자에게 역할을 주고 기본 워크스페이스 구성원으로 넣는다. */
  private void joinWithRole(Long userId, String role) {
    dsl.insertInto(USER_ROLE)
        .set(USER_ROLE.USER_ID, userId)
        .set(USER_ROLE.ROLE_ID, roleId(role))
        .execute();
    dsl.insertInto(MEMBERSHIP)
        .set(MEMBERSHIP.USER_ID, userId)
        .set(MEMBERSHIP.TENANT_ID, DEFAULT_TENANT_ID)
        .set(MEMBERSHIP.STATUS, "ACTIVE")
        .execute();
  }

  private long roleId(String name) {
    return dsl.select(ROLE.ID).from(ROLE).where(ROLE.NAME.eq(name)).fetchOne(ROLE.ID);
  }

  private List<String> roleNamesOf(Long userId) {
    return dsl.select(ROLE.NAME)
        .from(USER_ROLE)
        .join(ROLE)
        .on(ROLE.ID.eq(USER_ROLE.ROLE_ID))
        .where(USER_ROLE.USER_ID.eq(userId))
        .fetch(ROLE.NAME);
  }

  /** 웹 로그인 세션과 같은 access JWT. */
  private String sessionBearer(Long userId) {
    return "Bearer " + jwt.generateAccessToken(userId, "u" + userId, DEFAULT_TENANT_ID);
  }

  /** 요청 밖에서 서비스로 직접 발급하므로 활성 테넌트를 수동으로 건다. */
  private String patBearer(Long userId) {
    TenantContext.set(DEFAULT_TENANT_ID);
    try {
      return "Bearer "
          + tokenService
              .issue(userId, null, new IssueUserTokenRequest("ws-test", null))
              .plaintextToken();
    } finally {
      TenantContext.clear();
    }
  }

  /** ADMIN 이 발급한 AI 키 — PAT 처럼 활성 테넌트를 수동으로 건다. */
  private String agentKeyBearer(Long agentUserId) {
    TenantContext.set(DEFAULT_TENANT_ID);
    try {
      return "Bearer "
          + agentKeyService
              .issue(adminId, agentUserId, new IssueAgentKeyRequest("ws-test"))
              .plaintextKey();
    } finally {
      TenantContext.clear();
    }
  }

  private ResponseEntity<String> send(String auth, HttpMethod method, String path, String json) {
    HttpHeaders headers = new HttpHeaders();
    headers.set("Authorization", auth);
    if (json != null) headers.setContentType(MediaType.APPLICATION_JSON);
    try {
      return rest.exchange(
          "http://localhost:" + port + path, method, new HttpEntity<>(json, headers), String.class);
    } catch (org.springframework.web.client.HttpStatusCodeException e) {
      return ResponseEntity.status(e.getStatusCode()).body(e.getResponseBodyAsString());
    }
  }
}
