package com.workplace.global.security;

import static com.workplace.jooq.Tables.MEMBERSHIP;
import static com.workplace.jooq.Tables.ROLE;
import static com.workplace.jooq.Tables.USER;
import static com.workplace.jooq.Tables.USER_API_TOKEN;
import static com.workplace.jooq.Tables.USER_ROLE;
import static org.assertj.core.api.Assertions.assertThat;

import com.workplace.auth.dto.IssueUserTokenRequest;
import com.workplace.auth.dto.UserApiTokenIssueResponse;
import com.workplace.auth.service.UserApiTokenService;
import com.workplace.global.tenant.TenantContext;
import com.workplace.support.IntegrationTestBase;
import org.jooq.DSLContext;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.restclient.RestTemplateBuilder;
import org.springframework.boot.test.web.server.LocalServerPort;
import org.springframework.http.HttpEntity;
import org.springframework.http.HttpHeaders;
import org.springframework.http.HttpMethod;
import org.springframework.http.HttpStatus;
import org.springframework.http.ResponseEntity;
import org.springframework.web.client.RestTemplate;

/**
 * PAT(Bearer swp_...) 인증 필터 통합 테스트. RANDOM_PORT 환경에서 실제 HTTP 호출로 필터 동작/SecurityContext 세팅/테넌트 바인딩
 * fail-closed/last_used_at 갱신을 검증한다. ApiKeyAuthenticationFilterTest 미러 — 실제 HTTP 요청은 별도
 * 트랜잭션이라 @Transactional 사용 시 시드가 보이지 않으므로 수동 cleanup 한다.
 */
class UserTokenAuthenticationFilterTest extends IntegrationTestBase {

  @Autowired private UserApiTokenService tokenService;
  @Autowired private DSLContext dsl;
  @LocalServerPort private int port;

  private static final long DEFAULT_TENANT_ID = 1L;

  private final RestTemplate rest = new RestTemplateBuilder().build();

  private Long humanUserId;

  @BeforeEach
  void seed() {
    long n = System.nanoTime();
    humanUserId =
        dsl.insertInto(USER)
            .set(USER.USERNAME, "human-swp-" + n)
            .set(USER.PASSWORD, "x")
            .set(USER.NAME, "Human")
            .set(USER.EMAIL, "human-swp-" + n + "@example.com")
            .returning(USER.ID)
            .fetchOne()
            .getId();
    Long roleId = dsl.select(ROLE.ID).from(ROLE).where(ROLE.NAME.eq("USER")).fetchOne(ROLE.ID);
    dsl.insertInto(USER_ROLE)
        .set(USER_ROLE.USER_ID, humanUserId)
        .set(USER_ROLE.ROLE_ID, roleId)
        .execute();
    dsl.insertInto(MEMBERSHIP)
        .set(MEMBERSHIP.USER_ID, humanUserId)
        .set(MEMBERSHIP.TENANT_ID, DEFAULT_TENANT_ID)
        .set(MEMBERSHIP.STATUS, "ACTIVE")
        .execute();
  }

  @AfterEach
  void cleanup() {
    // membership 은 app_tenant 런타임 롤의 DELETE 권한이 회수돼(V46) 직접 지울 수 없다 —
    // user 삭제 시 ON DELETE CASCADE 로 함께 정리된다.
    if (humanUserId != null) {
      dsl.deleteFrom(com.workplace.jooq.Tables.AUDIT_LOG)
          .where(com.workplace.jooq.Tables.AUDIT_LOG.USER_ID.eq(humanUserId))
          .execute();
      // GET /api/v1/projects 호출이 HUMAN 사용자에게 기본 개인 프로젝트를 지연 프로비저닝하므로
      // (ProjectService.list → PersonalProjectProvisioner) user 삭제 전에 먼저 정리해야 FK 위반이 없다.
      dsl.deleteFrom(com.workplace.jooq.Tables.PROJECT)
          .where(com.workplace.jooq.Tables.PROJECT.OWNER_ID.eq(humanUserId))
          .execute();
      dsl.deleteFrom(USER).where(USER.ID.eq(humanUserId)).execute();
    }
  }

  /** 발급 시점의 활성 테넌트(TenantContext)에 PAT 를 바인딩한다 — 요청 밖에서 직접 서비스를 호출하므로 수동 설정. */
  private UserApiTokenIssueResponse issueToken() {
    TenantContext.set(DEFAULT_TENANT_ID);
    try {
      return tokenService.issue(humanUserId, null, new IssueUserTokenRequest("test", null));
    } finally {
      TenantContext.clear();
    }
  }

  private ResponseEntity<String> call(String authValue, String path) {
    HttpHeaders headers = new HttpHeaders();
    if (authValue != null) headers.set("Authorization", authValue);
    try {
      return rest.exchange(
          "http://localhost:" + port + path,
          HttpMethod.GET,
          new HttpEntity<>(headers),
          String.class);
    } catch (org.springframework.web.client.HttpStatusCodeException e) {
      return ResponseEntity.status(e.getStatusCode()).body(e.getResponseBodyAsString());
    }
  }

  private ResponseEntity<String> callMe(String authValue) {
    return call(authValue, "/api/v1/users/me");
  }

  /** membership 을 status='SUSPENDED' 로 직접 갱신해 fail-closed 테스트에 사용(membership_status_check 허용값). */
  private void deactivateMembership(long userId, long tenantId) {
    dsl.update(MEMBERSHIP)
        .set(MEMBERSHIP.STATUS, "SUSPENDED")
        .where(MEMBERSHIP.USER_ID.eq(userId))
        .and(MEMBERSHIP.TENANT_ID.eq(tenantId))
        .execute();
  }

  @Test
  void valid_swp_authenticates_as_human_user() {
    UserApiTokenIssueResponse res = issueToken();
    ResponseEntity<String> me = callMe("Bearer " + res.plaintextToken());
    assertThat(me.getStatusCode()).isEqualTo(HttpStatus.OK);
    assertThat(me.getBody()).contains("\"kind\":\"HUMAN\"");
  }

  @Test
  void tenant_guc_injected_rls_table_visible() {
    // PAT 로 RLS 테이블 조회가 되는지 — GET /api/v1/projects 가 200 이면 테넌트 GUC 가 정상 주입된 것
    // (미주입이면 RLS fail-closed 로 빈 결과/권한 오류).
    UserApiTokenIssueResponse res = issueToken();
    ResponseEntity<String> projects = call("Bearer " + res.plaintextToken(), "/api/v1/projects");
    assertThat(projects.getStatusCode()).isEqualTo(HttpStatus.OK);
  }

  @Test
  void unknown_swp_is_401() {
    ResponseEntity<String> me = callMe("Bearer swp_neverexists0000000000000000000000000000000");
    assertThat(me.getStatusCode()).isEqualTo(HttpStatus.UNAUTHORIZED);
  }

  @Test
  void revoked_swp_is_401() {
    UserApiTokenIssueResponse res = issueToken();
    TenantContext.set(DEFAULT_TENANT_ID);
    try {
      tokenService.revoke(humanUserId, res.id());
    } finally {
      TenantContext.clear();
    }
    ResponseEntity<String> me = callMe("Bearer " + res.plaintextToken());
    assertThat(me.getStatusCode()).isEqualTo(HttpStatus.UNAUTHORIZED);
  }

  @Test
  void expired_swp_is_401() {
    TenantContext.set(DEFAULT_TENANT_ID);
    UserApiTokenIssueResponse res;
    try {
      res =
          tokenService.issue(
              humanUserId,
              null,
              new IssueUserTokenRequest("test", java.time.Instant.now().plusSeconds(3600)));
    } finally {
      TenantContext.clear();
    }
    // WP-597: 지난 만료일로는 발급하지 않으므로, 유효하게 발급한 뒤 만료 시각을 과거로 돌린다.
    dsl.update(com.workplace.jooq.Tables.USER_API_TOKEN)
        .set(
            com.workplace.jooq.Tables.USER_API_TOKEN.EXPIRES_AT,
            java.time.OffsetDateTime.now().minusSeconds(60))
        .where(com.workplace.jooq.Tables.USER_API_TOKEN.ID.eq(res.id()))
        .execute();
    ResponseEntity<String> me = callMe("Bearer " + res.plaintextToken());
    assertThat(me.getStatusCode()).isEqualTo(HttpStatus.UNAUTHORIZED);
  }

  @Test
  void membership_revoked_fail_closed_401() {
    // 토큰의 tenant_id 가 사용자의 ACTIVE 멤버십에 없으면 인증 자체가 성립하지 않는다.
    UserApiTokenIssueResponse res = issueToken();
    deactivateMembership(humanUserId, DEFAULT_TENANT_ID);
    assertThat(callMe("Bearer " + res.plaintextToken()).getStatusCode())
        .isEqualTo(HttpStatus.UNAUTHORIZED);
  }

  /**
   * WP-48: PAT 는 브라우저 로그인 세션이 아니므로 워크스페이스 선택/멤버십 조회를 할 수 없다. 허용하면 amr 없는 토큰이 발급돼 SSO 켜진 워크스페이스 제약을
   * 우회할 수 있다.
   */
  @Test
  void swp_cannot_select_tenant_403() {
    UserApiTokenIssueResponse res = issueToken();
    HttpHeaders headers = new HttpHeaders();
    headers.set("Authorization", "Bearer " + res.plaintextToken());
    headers.setContentType(org.springframework.http.MediaType.APPLICATION_JSON);
    ResponseEntity<String> r;
    try {
      r =
          rest.exchange(
              "http://localhost:" + port + "/api/v1/auth/select-tenant",
              HttpMethod.POST,
              new HttpEntity<>("{\"tenantId\":" + DEFAULT_TENANT_ID + "}", headers),
              String.class);
    } catch (org.springframework.web.client.HttpStatusCodeException e) {
      r = ResponseEntity.status(e.getStatusCode()).body(e.getResponseBodyAsString());
    }
    assertThat(r.getStatusCode()).isEqualTo(HttpStatus.FORBIDDEN);
  }

  /** WP-48: PAT 로 멤버십 목록도 조회할 수 없다(워크스페이스 선택 흐름 전용 API). */
  @Test
  void swp_cannot_list_memberships_403() {
    UserApiTokenIssueResponse res = issueToken();
    assertThat(call("Bearer " + res.plaintextToken(), "/api/v1/auth/memberships").getStatusCode())
        .isEqualTo(HttpStatus.FORBIDDEN);
  }

  @Test
  void last_used_at_updated_after_successful_call() {
    UserApiTokenIssueResponse res = issueToken();
    callMe("Bearer " + res.plaintextToken());
    var lastUsed =
        dsl.select(USER_API_TOKEN.LAST_USED_AT)
            .from(USER_API_TOKEN)
            .where(USER_API_TOKEN.ID.eq(res.id()))
            .fetchOne(USER_API_TOKEN.LAST_USED_AT);
    assertThat(lastUsed).isNotNull();
  }
}
