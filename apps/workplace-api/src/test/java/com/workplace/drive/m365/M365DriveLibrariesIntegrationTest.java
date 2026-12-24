package com.workplace.drive.m365;

import static org.assertj.core.api.Assertions.assertThat;
import static org.hamcrest.Matchers.nullValue;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyString;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.ArgumentMatchers.startsWith;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.times;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;
import static org.springframework.security.test.web.servlet.request.SecurityMockMvcRequestPostProcessors.authentication;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import com.workplace.global.security.EncryptionService;
import com.workplace.mail.exception.AadTokenException;
import com.workplace.mail.exception.GraphHttpException;
import com.workplace.mail.exception.MailSyncException;
import com.workplace.mail.outbound.GraphApiClient;
import com.workplace.mail.repository.EmailAccountRepository;
import com.workplace.support.ExternalClientMockedTestBase;
import com.workplace.support.TestFixtures;
import java.time.OffsetDateTime;
import java.util.ArrayList;
import java.util.Collections;
import java.util.List;
import java.util.Map;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicInteger;
import java.util.stream.Collectors;
import java.util.stream.IntStream;
import java.util.stream.Stream;
import org.jooq.DSLContext;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.MethodSource;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.security.authentication.UsernamePasswordAuthenticationToken;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.transaction.annotation.Transactional;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.json.JsonMapper;

/**
 * WP-2991 SharePoint 라이브러리 목록 API 통합 테스트. GraphApiClient 는 목이고 SharePointTokenService 는 실제 빈이라
 * 갱신(refreshWithScope)과 Graph 조회(get)를 URL 별로 스텁한다.
 */
@Transactional
class M365DriveLibrariesIntegrationTest extends ExternalClientMockedTestBase {

  private static final JsonMapper JSON = JsonMapper.builder().build();

  @Autowired MockMvc mvc;
  @Autowired DSLContext dsl;
  @Autowired EmailAccountRepository accounts;
  @Autowired EncryptionService encryption;
  @Autowired GraphApiClient graphApiClient;

  private static UsernamePasswordAuthenticationToken as(long userId) {
    return new UsernamePasswordAuthenticationToken(userId, null, List.of());
  }

  /** 암호화한 갱신 토큰으로 M365 계정을 만든다. 갱신 토큰 평문은 "refresh-" + 주소. */
  private long account(long userId, String email) {
    return accounts.upsertGraphAccount(
        userId,
        email,
        encryption.encrypt("refresh-" + email),
        encryption.encrypt("access-" + email),
        OffsetDateTime.now().plusHours(1),
        false);
  }

  /** 주소의 갱신 토큰이 SharePoint 범위 access_token "sp-" + 주소 를 받도록 스텁. */
  private void grant(String email) {
    when(graphApiClient.refreshWithScope(eq("refresh-" + email), anyString()))
        .thenReturn(new GraphApiClient.TokenResponse("sp-" + email, "rotated", 3600, null));
  }

  /** 주소의 갱신 토큰이 동의 없음(AADSTS65001)으로 거부되도록 스텁. */
  private void denyConsent(String email) {
    when(graphApiClient.refreshWithScope(eq("refresh-" + email), anyString()))
        .thenThrow(new AadTokenException(400, "invalid_grant", "consent_required", true));
  }

  private void stub(String email, String urlPrefix, String json) {
    when(graphApiClient.get(eq("sp-" + email), startsWith(urlPrefix), eq(JsonNode.class)))
        .thenReturn(JSON.readTree(json));
  }

  /** 팀 "기술팀"(Documents) + 사이트 "영업"(Documents, 계약서) 기본 Graph 응답. */
  private void stubDefaultTree(String email) {
    stub(email, "/me/joinedTeams", "{\"value\":[{\"id\":\"g1\",\"displayName\":\"기술팀\"}]}");
    stub(
        email,
        "/groups/g1/drives",
        "{\"value\":[{\"id\":\"d1\",\"name\":\"Documents\",\"webUrl\":\"https://x/d1\"}]}");
    stub(
        email,
        "/me/followedSites",
        "{\"value\":[{\"id\":\"s1\",\"displayName\":\"영업\",\"webUrl\":\"https://x/s1\"}]}");
    stub(
        email,
        "/sites/s1/drives",
        "{\"value\":[{\"id\":\"d2\",\"name\":\"Documents\",\"webUrl\":\"https://x/d2\"},"
            + "{\"id\":\"d3\",\"name\":\"계약서\",\"webUrl\":\"https://x/d3\"}]}");
  }

  @Test
  void no_m365_account_returns_not_connected() throws Exception {
    long user = TestFixtures.createHuman(dsl);

    mvc.perform(get("/api/v1/drive/m365/libraries").with(authentication(as(user))))
        .andExpect(status().isOk())
        .andExpect(jsonPath("$.configured").value(true))
        .andExpect(jsonPath("$.connected").value(false))
        .andExpect(jsonPath("$.accounts.length()").value(0));
  }

  @Test
  void lists_teams_and_followed_sites() throws Exception {
    long user = TestFixtures.createHuman(dsl);
    account(user, "a@example.com");
    grant("a@example.com");
    stubDefaultTree("a@example.com");

    mvc.perform(get("/api/v1/drive/m365/libraries").with(authentication(as(user))))
        .andExpect(status().isOk())
        .andExpect(jsonPath("$.connected").value(true))
        .andExpect(jsonPath("$.accounts[0].email").value("a@example.com"))
        .andExpect(jsonPath("$.accounts[0].status").value("OK"))
        .andExpect(jsonPath("$.accounts[0].teams[0].name").value("기술팀"))
        .andExpect(jsonPath("$.accounts[0].teams[0].libraries[0].driveId").value("d1"))
        .andExpect(jsonPath("$.accounts[0].sites[0].name").value("영업"))
        .andExpect(jsonPath("$.accounts[0].sites[0].libraries.length()").value(2))
        .andExpect(jsonPath("$.accounts[0].sites[0].libraries[1].name").value("계약서"));
  }

  @Test
  void consent_required_account_status() throws Exception {
    long user = TestFixtures.createHuman(dsl);
    account(user, "a@example.com");
    denyConsent("a@example.com");

    mvc.perform(get("/api/v1/drive/m365/libraries").with(authentication(as(user))))
        .andExpect(status().isOk())
        .andExpect(jsonPath("$.accounts[0].status").value("CONSENT_REQUIRED"))
        .andExpect(jsonPath("$.accounts[0].oneDrive").value(nullValue()))
        .andExpect(jsonPath("$.accounts[0].teams.length()").value(0))
        .andExpect(jsonPath("$.accounts[0].sites.length()").value(0));
  }

  @Test
  void two_accounts_one_without_consent() throws Exception {
    long user = TestFixtures.createHuman(dsl);
    account(user, "a@example.com");
    account(user, "b@example.com");
    denyConsent("a@example.com");
    grant("b@example.com");
    stubDefaultTree("b@example.com");

    mvc.perform(get("/api/v1/drive/m365/libraries").with(authentication(as(user))))
        .andExpect(status().isOk())
        .andExpect(jsonPath("$.accounts.length()").value(2))
        .andExpect(jsonPath("$.accounts[0].email").value("a@example.com"))
        .andExpect(jsonPath("$.accounts[0].status").value("CONSENT_REQUIRED"))
        .andExpect(jsonPath("$.accounts[1].email").value("b@example.com"))
        .andExpect(jsonPath("$.accounts[1].status").value("OK"))
        .andExpect(jsonPath("$.accounts[1].teams[0].name").value("기술팀"));
  }

  @Test
  void team_drives_403_skips_team() throws Exception {
    long user = TestFixtures.createHuman(dsl);
    account(user, "a@example.com");
    grant("a@example.com");
    stub(
        "a@example.com",
        "/me/joinedTeams",
        "{\"value\":[{\"id\":\"g1\",\"displayName\":\"기술팀\"},"
            + "{\"id\":\"g2\",\"displayName\":\"비공개팀\"}]}");
    stub(
        "a@example.com",
        "/groups/g1/drives",
        "{\"value\":[{\"id\":\"d1\",\"name\":\"Documents\",\"webUrl\":\"https://x/d1\"}]}");
    when(graphApiClient.get(
            eq("sp-a@example.com"), startsWith("/groups/g2/drives"), eq(JsonNode.class)))
        .thenThrow(new GraphHttpException(403, "accessDenied"));
    stub("a@example.com", "/me/followedSites", "{\"value\":[]}");

    mvc.perform(get("/api/v1/drive/m365/libraries").with(authentication(as(user))))
        .andExpect(status().isOk())
        .andExpect(jsonPath("$.accounts[0].status").value("OK"))
        .andExpect(jsonPath("$.accounts[0].teams.length()").value(2))
        .andExpect(jsonPath("$.accounts[0].teams[0].libraries.length()").value(1))
        .andExpect(jsonPath("$.accounts[0].teams[1].name").value("비공개팀"))
        .andExpect(jsonPath("$.accounts[0].teams[1].libraries.length()").value(0));
  }

  @Test
  void team_drives_5xx_and_site_drives_network_error_keep_account_ok() throws Exception {
    long user = TestFixtures.createHuman(dsl);
    account(user, "a@example.com");
    grant("a@example.com");
    stubDefaultTree("a@example.com");
    stub(
        "a@example.com",
        "/me/joinedTeams",
        "{\"value\":[{\"id\":\"g1\",\"displayName\":\"기술팀\"},"
            + "{\"id\":\"g2\",\"displayName\":\"장애팀\"}]}");
    // 한 팀의 라이브러리 조회가 503, 사이트 라이브러리 조회가 네트워크 오류여도 계정은 OK 이고 나머지는 남는다(리뷰 후속)
    when(graphApiClient.get(
            eq("sp-a@example.com"), startsWith("/groups/g2/drives"), eq(JsonNode.class)))
        .thenThrow(new GraphHttpException(503, "serviceNotAvailable"));
    when(graphApiClient.get(
            eq("sp-a@example.com"), startsWith("/sites/s1/drives"), eq(JsonNode.class)))
        .thenThrow(new MailSyncException("Graph API 네트워크 오류"));

    mvc.perform(get("/api/v1/drive/m365/libraries").with(authentication(as(user))))
        .andExpect(status().isOk())
        .andExpect(jsonPath("$.accounts[0].status").value("OK"))
        .andExpect(jsonPath("$.accounts[0].teams.length()").value(2))
        .andExpect(jsonPath("$.accounts[0].teams[0].libraries.length()").value(1))
        .andExpect(jsonPath("$.accounts[0].teams[1].libraries.length()").value(0))
        .andExpect(jsonPath("$.accounts[0].sites[0].name").value("영업"))
        .andExpect(jsonPath("$.accounts[0].sites[0].libraries.length()").value(0));
  }

  @Test
  void team_drives_401_retries_with_new_token() throws Exception {
    long user = TestFixtures.createHuman(dsl);
    account(user, "a@example.com");
    grant("a@example.com");
    stubDefaultTree("a@example.com");
    // 라이브러리 조회의 401 은 건너뛰지 않고 위로 올라가 새 토큰으로 한 번 더 시도한다
    when(graphApiClient.get(
            eq("sp-a@example.com"), startsWith("/groups/g1/drives"), eq(JsonNode.class)))
        .thenThrow(new GraphHttpException(401, "InvalidAuthenticationToken"))
        .thenReturn(
            JSON.readTree(
                "{\"value\":[{\"id\":\"d1\",\"name\":\"Documents\",\"webUrl\":\"https://x/d1\"}]}"));

    mvc.perform(get("/api/v1/drive/m365/libraries").with(authentication(as(user))))
        .andExpect(status().isOk())
        .andExpect(jsonPath("$.accounts[0].status").value("OK"))
        .andExpect(jsonPath("$.accounts[0].teams[0].libraries.length()").value(1));
    verify(graphApiClient, times(2)).refreshWithScope(eq("refresh-a@example.com"), anyString());
  }

  @Test
  void plain_invalid_grant_is_error_status() throws Exception {
    long user = TestFixtures.createHuman(dsl);
    account(user, "a@example.com");
    // 동의와 무관한 invalid_grant(AADSTS50173) — CONSENT_REQUIRED 가 아니라 ERROR
    when(graphApiClient.refreshWithScope(eq("refresh-a@example.com"), anyString()))
        .thenThrow(new AadTokenException(400, "invalid_grant", null, false));

    mvc.perform(get("/api/v1/drive/m365/libraries").with(authentication(as(user))))
        .andExpect(status().isOk())
        .andExpect(jsonPath("$.accounts[0].status").value("ERROR"));
  }

  @Test
  void joined_teams_403_keeps_sites() throws Exception {
    long user = TestFixtures.createHuman(dsl);
    account(user, "a@example.com");
    grant("a@example.com");
    stubDefaultTree("a@example.com");
    when(graphApiClient.get(
            eq("sp-a@example.com"), startsWith("/me/joinedTeams"), eq(JsonNode.class)))
        .thenThrow(new GraphHttpException(403, "accessDenied"));

    mvc.perform(get("/api/v1/drive/m365/libraries").with(authentication(as(user))))
        .andExpect(status().isOk())
        .andExpect(jsonPath("$.accounts[0].status").value("OK"))
        .andExpect(jsonPath("$.accounts[0].teams.length()").value(0))
        .andExpect(jsonPath("$.accounts[0].sites[0].name").value("영업"));
  }

  @Test
  void graph_401_retries_account_once() throws Exception {
    long user = TestFixtures.createHuman(dsl);
    account(user, "a@example.com");
    grant("a@example.com");
    stubDefaultTree("a@example.com");
    when(graphApiClient.get(
            eq("sp-a@example.com"), startsWith("/me/joinedTeams"), eq(JsonNode.class)))
        .thenThrow(new GraphHttpException(401, "InvalidAuthenticationToken"))
        .thenReturn(JSON.readTree("{\"value\":[{\"id\":\"g1\",\"displayName\":\"기술팀\"}]}"));

    mvc.perform(get("/api/v1/drive/m365/libraries").with(authentication(as(user))))
        .andExpect(status().isOk())
        .andExpect(jsonPath("$.accounts[0].status").value("OK"))
        .andExpect(jsonPath("$.accounts[0].teams[0].name").value("기술팀"));

    verify(graphApiClient, times(2)).refreshWithScope(eq("refresh-a@example.com"), anyString());
  }

  @Test
  void followed_sites_follow_next_link() throws Exception {
    long user = TestFixtures.createHuman(dsl);
    account(user, "a@example.com");
    grant("a@example.com");
    stubDefaultTree("a@example.com");
    stub(
        "a@example.com",
        "/me/followedSites",
        "{\"value\":[{\"id\":\"s1\",\"displayName\":\"영업\",\"webUrl\":\"https://x/s1\"}],"
            + "\"@odata.nextLink\":\"https://graph.microsoft.com/v1.0/me/followedSites?page=2\"}");
    stub(
        "a@example.com",
        "https://graph.microsoft.com/v1.0/me/followedSites?page=2",
        "{\"value\":[{\"id\":\"s2\",\"displayName\":\"인사\",\"webUrl\":\"https://x/s2\"}]}");
    stub("a@example.com", "/sites/s2/drives", "{\"value\":[]}");

    mvc.perform(get("/api/v1/drive/m365/libraries").with(authentication(as(user))))
        .andExpect(status().isOk())
        .andExpect(jsonPath("$.accounts[0].sites.length()").value(2))
        .andExpect(jsonPath("$.accounts[0].sites[1].name").value("인사"));
  }

  @Test
  void refresh_not_called_for_mail_scope() throws Exception {
    long user = TestFixtures.createHuman(dsl);
    account(user, "a@example.com");
    grant("a@example.com");
    stubDefaultTree("a@example.com");

    mvc.perform(get("/api/v1/drive/m365/libraries").with(authentication(as(user))))
        .andExpect(status().isOk());

    // 메일 범위 갱신(저장 토큰을 바꾸는 refresh)은 SharePoint 흐름에서 절대 부르지 않는다
    verify(graphApiClient, never()).refresh(any());
  }

  private static final String ONE_DRIVE =
      "{\"id\":\"od1\",\"name\":\"OneDrive\",\"webUrl\":\"https://x-my/od1\",\"driveType\":\"business\"}";

  @Test
  void lists_my_onedrive() throws Exception {
    long user = TestFixtures.createHuman(dsl);
    account(user, "a@example.com");
    grant("a@example.com");
    stubDefaultTree("a@example.com");
    stub("a@example.com", "/me/drive", ONE_DRIVE);

    mvc.perform(get("/api/v1/drive/m365/libraries").with(authentication(as(user))))
        .andExpect(status().isOk())
        .andExpect(jsonPath("$.accounts[0].oneDrive.driveId").value("od1"))
        .andExpect(jsonPath("$.accounts[0].oneDrive.name").value("OneDrive"))
        .andExpect(jsonPath("$.accounts[0].oneDrive.webUrl").value("https://x-my/od1"))
        .andExpect(jsonPath("$.accounts[0].teams[0].name").value("기술팀"));
  }

  /** OneDrive 조회가 실패하는 경우들 — 401 을 뺀 Graph 오류와 네트워크 오류. */
  private static Stream<RuntimeException> oneDriveFailures() {
    return Stream.of(
        new GraphHttpException(403, "accessDenied"),
        new GraphHttpException(404, "itemNotFound"),
        new GraphHttpException(503, "serviceNotAvailable"),
        new MailSyncException("Graph API 네트워크 오류"));
  }

  @ParameterizedTest
  @MethodSource("oneDriveFailures")
  void onedrive_failure_hides_row_only(RuntimeException failure) throws Exception {
    long user = TestFixtures.createHuman(dsl);
    account(user, "a@example.com");
    grant("a@example.com");
    stubDefaultTree("a@example.com");
    when(graphApiClient.get(eq("sp-a@example.com"), startsWith("/me/drive"), eq(JsonNode.class)))
        .thenThrow(failure);

    mvc.perform(get("/api/v1/drive/m365/libraries").with(authentication(as(user))))
        .andExpect(status().isOk())
        .andExpect(jsonPath("$.accounts[0].status").value("OK"))
        .andExpect(jsonPath("$.accounts[0].oneDrive").value(nullValue()))
        .andExpect(jsonPath("$.accounts[0].teams[0].name").value("기술팀"))
        .andExpect(jsonPath("$.accounts[0].sites[0].name").value("영업"));
  }

  @Test
  void onedrive_401_retries_with_new_token() throws Exception {
    long user = TestFixtures.createHuman(dsl);
    account(user, "a@example.com");
    grant("a@example.com");
    stubDefaultTree("a@example.com");
    when(graphApiClient.get(eq("sp-a@example.com"), startsWith("/me/drive"), eq(JsonNode.class)))
        .thenThrow(new GraphHttpException(401, "InvalidAuthenticationToken"))
        .thenReturn(JSON.readTree(ONE_DRIVE));

    mvc.perform(get("/api/v1/drive/m365/libraries").with(authentication(as(user))))
        .andExpect(status().isOk())
        .andExpect(jsonPath("$.accounts[0].oneDrive.driveId").value("od1"));
    verify(graphApiClient, times(2)).refreshWithScope(eq("refresh-a@example.com"), anyString());
  }

  @Test
  void onedrive_without_id_is_null() throws Exception {
    long user = TestFixtures.createHuman(dsl);
    account(user, "a@example.com");
    grant("a@example.com");
    stubDefaultTree("a@example.com");
    stub("a@example.com", "/me/drive", "{}");

    mvc.perform(get("/api/v1/drive/m365/libraries").with(authentication(as(user))))
        .andExpect(status().isOk())
        .andExpect(jsonPath("$.accounts[0].status").value("OK"))
        .andExpect(jsonPath("$.accounts[0].oneDrive").value(nullValue()));
  }

  /** 팀·사이트 목록 조회가 실패하는 경우들 — 5xx 와 HTTP 응답이 없는 네트워크 오류. */
  private static Stream<RuntimeException> ownerListFailures() {
    return Stream.of(
        new GraphHttpException(503, "serviceNotAvailable"),
        new MailSyncException("Graph API 네트워크 오류"));
  }

  /** 팀 "기술팀"·사이트 "영업"·내 OneDrive 를 가진 M365 계정의 사용자를 만든다. */
  private long userWithFullTree(String email) {
    long user = TestFixtures.createHuman(dsl);
    account(user, email);
    grant(email);
    stubDefaultTree(email);
    stub(email, "/me/drive", ONE_DRIVE);
    return user;
  }

  /** 주소의 Graph 조회 중 urlPrefix 만 실패하게 한다. */
  private void fail(String email, String urlPrefix, RuntimeException failure) {
    when(graphApiClient.get(eq("sp-" + email), startsWith(urlPrefix), eq(JsonNode.class)))
        .thenThrow(failure);
  }

  /** 사이트 목록만 실패하면 계정은 ERROR 지만 내 OneDrive 와 팀은 남는다(WP-3409). */
  @ParameterizedTest
  @MethodSource("ownerListFailures")
  void followed_sites_failure_keeps_teams(RuntimeException failure) throws Exception {
    long user = userWithFullTree("a@example.com");
    fail("a@example.com", "/me/followedSites", failure);

    mvc.perform(get("/api/v1/drive/m365/libraries").with(authentication(as(user))))
        .andExpect(status().isOk())
        .andExpect(jsonPath("$.accounts[0].status").value("ERROR"))
        .andExpect(jsonPath("$.accounts[0].oneDrive.driveId").value("od1"))
        .andExpect(jsonPath("$.accounts[0].teams[0].name").value("기술팀"))
        .andExpect(jsonPath("$.accounts[0].teams[0].libraries[0].driveId").value("d1"))
        .andExpect(jsonPath("$.accounts[0].sites.length()").value(0));
  }

  /** 팀 목록만 실패하면 계정은 ERROR 지만 내 OneDrive 와 사이트는 남는다(WP-3409). */
  @ParameterizedTest
  @MethodSource("ownerListFailures")
  void joined_teams_failure_keeps_sites(RuntimeException failure) throws Exception {
    long user = userWithFullTree("a@example.com");
    fail("a@example.com", "/me/joinedTeams", failure);

    mvc.perform(get("/api/v1/drive/m365/libraries").with(authentication(as(user))))
        .andExpect(status().isOk())
        .andExpect(jsonPath("$.accounts[0].status").value("ERROR"))
        .andExpect(jsonPath("$.accounts[0].oneDrive.driveId").value("od1"))
        .andExpect(jsonPath("$.accounts[0].teams.length()").value(0))
        .andExpect(jsonPath("$.accounts[0].sites[0].name").value("영업"))
        .andExpect(jsonPath("$.accounts[0].sites[0].libraries.length()").value(2));
  }

  /** 팀·사이트 목록이 모두 실패하면 ERROR 에 이미 읽은 내 OneDrive 만 남는다. */
  @Test
  void both_owner_lists_failure_keeps_only_onedrive() throws Exception {
    long user = userWithFullTree("a@example.com");
    fail("a@example.com", "/me/joinedTeams", new GraphHttpException(503, "serviceNotAvailable"));
    fail("a@example.com", "/me/followedSites", new GraphHttpException(503, "serviceNotAvailable"));

    mvc.perform(get("/api/v1/drive/m365/libraries").with(authentication(as(user))))
        .andExpect(status().isOk())
        .andExpect(jsonPath("$.accounts[0].status").value("ERROR"))
        .andExpect(jsonPath("$.accounts[0].oneDrive.driveId").value("od1"))
        .andExpect(jsonPath("$.accounts[0].teams.length()").value(0))
        .andExpect(jsonPath("$.accounts[0].sites.length()").value(0));
  }

  /** 팀 목록이 먼저 실패했어도 사이트 목록의 401 은 ERROR 로 굳지 않고 새 토큰으로 계정 전체를 다시 읽는다. */
  @Test
  void followed_sites_401_after_teams_failure_retries_with_new_token() throws Exception {
    long user = userWithFullTree("a@example.com");
    when(graphApiClient.get(
            eq("sp-a@example.com"), startsWith("/me/joinedTeams"), eq(JsonNode.class)))
        .thenThrow(new GraphHttpException(503, "serviceNotAvailable"))
        .thenReturn(JSON.readTree("{\"value\":[{\"id\":\"g1\",\"displayName\":\"기술팀\"}]}"));
    when(graphApiClient.get(
            eq("sp-a@example.com"), startsWith("/me/followedSites"), eq(JsonNode.class)))
        .thenThrow(new GraphHttpException(401, "InvalidAuthenticationToken"))
        .thenReturn(JSON.readTree("{\"value\":[{\"id\":\"s1\",\"displayName\":\"영업\"}]}"));

    mvc.perform(get("/api/v1/drive/m365/libraries").with(authentication(as(user))))
        .andExpect(status().isOk())
        .andExpect(jsonPath("$.accounts[0].status").value("OK"))
        .andExpect(jsonPath("$.accounts[0].teams[0].name").value("기술팀"))
        .andExpect(jsonPath("$.accounts[0].sites[0].name").value("영업"));
    verify(graphApiClient, times(2)).refreshWithScope(eq("refresh-a@example.com"), anyString());
  }

  /** 팀 ids 를 가진 팀 목록을 스텁하고 팔로우 사이트는 비운다(팀 병렬 조회 검증용, WP-3421). */
  private void stubTeams(String email, List<String> ids) {
    String teams =
        String.join(
            ",",
            ids.stream()
                .map(id -> "{\"id\":\"" + id + "\",\"displayName\":\"팀 " + id + "\"}")
                .toList());
    stub(email, "/me/joinedTeams", "{\"value\":[" + teams + "]}");
    stub(email, "/me/followedSites", "{\"value\":[]}");
  }

  /** 라이브러리 하나짜리 drives 응답. */
  private static JsonNode drives(String driveId) {
    return JSON.readTree(
        "{\"value\":[{\"id\":\""
            + driveId
            + "\",\"name\":\"Documents\",\"webUrl\":\"https://x/"
            + driveId
            + "\"}]}");
  }

  /** 래치를 제한 시간까지 기다린다 — 끝내 열리지 않으면(차례로 부르는 경우) false. */
  private static boolean await(CountDownLatch latch) {
    try {
      return latch.await(10, TimeUnit.SECONDS);
    } catch (InterruptedException e) {
      Thread.currentThread().interrupt();
      return false;
    }
  }

  /** 첫 항목의 응답은 둘째 항목의 호출이 끝나야 돌아온다 — 차례로 부르면 첫 항목이 시간 초과로 비게 된다(WP-3421). */
  private void stubFirstWaitsForSecond(String email, String first, String second) {
    CountDownLatch secondDone = new CountDownLatch(1);
    when(graphApiClient.get(eq("sp-" + email), startsWith(first), eq(JsonNode.class)))
        .thenAnswer(
            i -> {
              if (!await(secondDone)) {
                throw new MailSyncException("둘째 호출이 나란히 시작되지 않음");
              }
              return drives("d1" + first);
            });
    when(graphApiClient.get(eq("sp-" + email), startsWith(second), eq(JsonNode.class)))
        .thenAnswer(
            i -> {
              secondDone.countDown();
              return drives("d2" + second);
            });
  }

  @Test
  void libraries_of_teams_and_sites_are_read_in_parallel_keeping_order() throws Exception {
    long user = TestFixtures.createHuman(dsl);
    account(user, "a@example.com");
    grant("a@example.com");
    stubTeams("a@example.com", List.of("g1", "g2"));
    stub(
        "a@example.com",
        "/me/followedSites",
        "{\"value\":[{\"id\":\"s1\",\"displayName\":\"영업\"},"
            + "{\"id\":\"s2\",\"displayName\":\"인사\"}]}");
    stubFirstWaitsForSecond("a@example.com", "/groups/g1/drives", "/groups/g2/drives");
    stubFirstWaitsForSecond("a@example.com", "/sites/s1/drives", "/sites/s2/drives");

    mvc.perform(get("/api/v1/drive/m365/libraries").with(authentication(as(user))))
        .andExpect(status().isOk())
        .andExpect(jsonPath("$.accounts[0].status").value("OK"))
        .andExpect(jsonPath("$.accounts[0].teams[0].name").value("팀 g1"))
        .andExpect(
            jsonPath("$.accounts[0].teams[0].libraries[0].driveId").value("d1/groups/g1/drives"))
        .andExpect(jsonPath("$.accounts[0].teams[1].name").value("팀 g2"))
        .andExpect(
            jsonPath("$.accounts[0].teams[1].libraries[0].driveId").value("d2/groups/g2/drives"))
        .andExpect(jsonPath("$.accounts[0].sites[0].name").value("영업"))
        .andExpect(
            jsonPath("$.accounts[0].sites[0].libraries[0].driveId").value("d1/sites/s1/drives"))
        .andExpect(jsonPath("$.accounts[0].sites[1].name").value("인사"))
        .andExpect(
            jsonPath("$.accounts[0].sites[1].libraries[0].driveId").value("d2/sites/s2/drives"));
  }

  @Test
  void one_failure_does_not_affect_others_in_parallel() throws Exception {
    long user = TestFixtures.createHuman(dsl);
    account(user, "a@example.com");
    grant("a@example.com");
    stubTeams("a@example.com", List.of("g1", "g2", "g3"));
    stub("a@example.com", "/groups/g1/drives", drives("d1").toString());
    stub("a@example.com", "/groups/g3/drives", drives("d3").toString());
    when(graphApiClient.get(
            eq("sp-a@example.com"), startsWith("/groups/g2/drives"), eq(JsonNode.class)))
        .thenThrow(new GraphHttpException(503, "serviceNotAvailable"));

    mvc.perform(get("/api/v1/drive/m365/libraries").with(authentication(as(user))))
        .andExpect(status().isOk())
        .andExpect(jsonPath("$.accounts[0].status").value("OK"))
        .andExpect(jsonPath("$.accounts[0].teams[0].libraries[0].driveId").value("d1"))
        .andExpect(jsonPath("$.accounts[0].teams[1].libraries.length()").value(0))
        .andExpect(jsonPath("$.accounts[0].teams[2].libraries[0].driveId").value("d3"));
  }

  @Test
  void parallel_401_retries_account_once_with_new_token() throws Exception {
    long user = TestFixtures.createHuman(dsl);
    account(user, "a@example.com");
    grant("a@example.com");
    // 상한보다 많은 팀의 맨 앞이 401 이라, 기다리던 팀을 취소하는 길까지 지난다
    int count = SharePointLibraryService.MAX_PARALLEL + 2;
    List<String> ids = IntStream.rangeClosed(1, count).mapToObj(n -> "g" + n).toList();
    stubTeams("a@example.com", ids);
    for (int n = 2; n <= count; n++) {
      stub("a@example.com", "/groups/g" + n + "/drives", drives("d" + n).toString());
    }
    when(graphApiClient.get(
            eq("sp-a@example.com"), startsWith("/groups/g1/drives"), eq(JsonNode.class)))
        .thenThrow(new GraphHttpException(401, "InvalidAuthenticationToken"))
        .thenReturn(drives("d1"));

    var result =
        mvc.perform(get("/api/v1/drive/m365/libraries").with(authentication(as(user))))
            .andExpect(status().isOk())
            .andExpect(jsonPath("$.accounts[0].status").value("OK"))
            .andExpect(jsonPath("$.accounts[0].teams.length()").value(count));
    for (int n = 1; n <= count; n++) {
      result.andExpect(
          jsonPath("$.accounts[0].teams[" + (n - 1) + "].libraries[0].driveId").value("d" + n));
    }
    verify(graphApiClient, times(2)).refreshWithScope(eq("refresh-a@example.com"), anyString());
  }

  /** OneDrive·팀 목록·사이트 목록은 함께 떠야 풀린다 — 차례로 읽으면 멈춘 조회의 제한 시간이 차례로 더해진다(WP-3409 리뷰 후속). */
  @Test
  void onedrive_and_owner_lists_are_read_together() throws Exception {
    long user = TestFixtures.createHuman(dsl);
    account(user, "a@example.com");
    grant("a@example.com");
    CountDownLatch allArrived = new CountDownLatch(3);
    Map<String, String> bodies =
        Map.of(
            "/me/drive", "{\"id\":\"od1\",\"name\":\"OneDrive\"}",
            "/me/joinedTeams", "{\"value\":[{\"id\":\"g1\",\"displayName\":\"기술팀\"}]}",
            "/me/followedSites", "{\"value\":[{\"id\":\"s1\",\"displayName\":\"영업\"}]}");
    bodies.forEach(
        (url, body) ->
            when(graphApiClient.get(eq("sp-a@example.com"), startsWith(url), eq(JsonNode.class)))
                .thenAnswer(
                    i -> {
                      allArrived.countDown();
                      if (!await(allArrived)) {
                        throw new MailSyncException("세 조회가 나란히 시작되지 않음");
                      }
                      return JSON.readTree(body);
                    }));
    stub("a@example.com", "/groups/g1/drives", drives("d1").toString());
    stub("a@example.com", "/sites/s1/drives", drives("d2").toString());

    mvc.perform(get("/api/v1/drive/m365/libraries").with(authentication(as(user))))
        .andExpect(status().isOk())
        .andExpect(jsonPath("$.accounts[0].status").value("OK"))
        .andExpect(jsonPath("$.accounts[0].oneDrive.driveId").value("od1"))
        .andExpect(jsonPath("$.accounts[0].teams[0].libraries[0].driveId").value("d1"))
        .andExpect(jsonPath("$.accounts[0].sites[0].libraries[0].driveId").value("d2"));
  }

  /** 팀 목록이 아직 오지 않아도 사이트 라이브러리는 읽기 시작한다 — 기다리면 멈춘 팀 목록의 제한 시간이 사이트 쪽에도 더해진다. */
  @Test
  void site_libraries_do_not_wait_for_team_list() throws Exception {
    long user = userWithFullTree("a@example.com");
    CountDownLatch siteLibrariesRead = new CountDownLatch(1);
    when(graphApiClient.get(
            eq("sp-a@example.com"), startsWith("/me/joinedTeams"), eq(JsonNode.class)))
        .thenAnswer(
            i -> {
              if (!await(siteLibrariesRead)) {
                throw new MailSyncException("사이트 라이브러리 조회가 팀 목록을 기다림");
              }
              return JSON.readTree("{\"value\":[]}");
            });
    when(graphApiClient.get(eq("sp-a@example.com"), startsWith("/sites/"), eq(JsonNode.class)))
        .thenAnswer(
            i -> {
              siteLibrariesRead.countDown();
              return drives("d1");
            });

    mvc.perform(get("/api/v1/drive/m365/libraries").with(authentication(as(user))))
        .andExpect(status().isOk())
        .andExpect(jsonPath("$.accounts[0].status").value("OK"))
        .andExpect(jsonPath("$.accounts[0].sites[0].libraries[0].driveId").value("d1"));
  }

  /** 상한은 팀·사이트를 따로 세지 않고 한 계정의 모든 Graph 호출에 건다. */
  @Test
  void parallel_reads_are_capped_across_teams_and_sites() throws Exception {
    long user = TestFixtures.createHuman(dsl);
    account(user, "a@example.com");
    grant("a@example.com");
    AtomicInteger active = new AtomicInteger();
    AtomicInteger max = new AtomicInteger();
    when(graphApiClient.get(eq("sp-a@example.com"), anyString(), eq(JsonNode.class)))
        .thenAnswer(
            i -> {
              max.accumulateAndGet(active.incrementAndGet(), Math::max);
              try {
                Thread.sleep(50);
                String url = i.getArgument(1);
                if (url.startsWith("/me/drive")) {
                  return JSON.readTree("{\"id\":\"od1\"}");
                }
                if (url.startsWith("/me/")) {
                  String items =
                      IntStream.range(0, 8)
                          .mapToObj(n -> "{\"id\":\"o" + n + "\"}")
                          .collect(Collectors.joining(","));
                  return JSON.readTree("{\"value\":[" + items + "]}");
                }
                return drives("d" + url.split("/")[1] + url.split("/")[2]);
              } finally {
                active.decrementAndGet();
              }
            });

    var result =
        mvc.perform(get("/api/v1/drive/m365/libraries").with(authentication(as(user))))
            .andExpect(status().isOk())
            .andExpect(jsonPath("$.accounts[0].status").value("OK"));
    for (int n = 0; n < 8; n++) {
      result
          .andExpect(
              jsonPath("$.accounts[0].teams[" + n + "].libraries[0].driveId").value("dgroupso" + n))
          .andExpect(
              jsonPath("$.accounts[0].sites[" + n + "].libraries[0].driveId").value("dsiteso" + n));
    }
    assertThat(max.get()).isBetween(2, SharePointLibraryService.MAX_PARALLEL);
  }

  /** 사이트 목록이 401 이면 돌던 팀 라이브러리 조회가 끝난 뒤에 새 토큰으로 다시 읽는다 — 옛 토큰 호출과 겹치면 상한도 넘는다. */
  @Test
  void retry_after_401_waits_for_running_calls() throws Exception {
    long user = userWithFullTree("a@example.com");
    AtomicInteger active = new AtomicInteger();
    List<Integer> activeAtTeamList = Collections.synchronizedList(new ArrayList<>());
    CountDownLatch teamStarted = new CountDownLatch(1);
    when(graphApiClient.get(
            eq("sp-a@example.com"), startsWith("/me/joinedTeams"), eq(JsonNode.class)))
        .thenAnswer(
            i -> {
              activeAtTeamList.add(active.get());
              return JSON.readTree("{\"value\":[{\"id\":\"g1\",\"displayName\":\"기술팀\"}]}");
            });
    when(graphApiClient.get(eq("sp-a@example.com"), startsWith("/groups/"), eq(JsonNode.class)))
        .thenAnswer(
            i -> {
              active.incrementAndGet();
              try {
                teamStarted.countDown();
                Thread.sleep(200);
                return drives("d1");
              } finally {
                active.decrementAndGet();
              }
            });
    when(graphApiClient.get(
            eq("sp-a@example.com"), startsWith("/me/followedSites"), eq(JsonNode.class)))
        .thenAnswer(
            i -> {
              await(teamStarted);
              throw new GraphHttpException(401, "InvalidAuthenticationToken");
            })
        .thenReturn(JSON.readTree("{\"value\":[]}"));

    mvc.perform(get("/api/v1/drive/m365/libraries").with(authentication(as(user))))
        .andExpect(status().isOk())
        .andExpect(jsonPath("$.accounts[0].status").value("OK"))
        .andExpect(jsonPath("$.accounts[0].teams[0].libraries[0].driveId").value("d1"));
    assertThat(activeAtTeamList).containsExactly(0, 0);
  }
}
