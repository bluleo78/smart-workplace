package com.workplace.drive.m365;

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
import java.util.List;
import java.util.stream.Stream;
import org.jooq.DSLContext;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.MethodSource;
import org.junit.jupiter.params.provider.ValueSource;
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

  /** 팀·사이트 목록이 실패해 계정이 ERROR 여도 이미 읽은 내 OneDrive 는 남는다. */
  @ParameterizedTest
  @ValueSource(strings = {"/me/joinedTeams", "/me/followedSites"})
  void onedrive_survives_owner_list_failure(String failingUrl) throws Exception {
    long user = TestFixtures.createHuman(dsl);
    account(user, "a@example.com");
    grant("a@example.com");
    stubDefaultTree("a@example.com");
    stub("a@example.com", "/me/drive", ONE_DRIVE);
    when(graphApiClient.get(eq("sp-a@example.com"), startsWith(failingUrl), eq(JsonNode.class)))
        .thenThrow(new GraphHttpException(503, "serviceNotAvailable"));

    mvc.perform(get("/api/v1/drive/m365/libraries").with(authentication(as(user))))
        .andExpect(status().isOk())
        .andExpect(jsonPath("$.accounts[0].status").value("ERROR"))
        .andExpect(jsonPath("$.accounts[0].oneDrive.driveId").value("od1"))
        .andExpect(jsonPath("$.accounts[0].teams.length()").value(0))
        .andExpect(jsonPath("$.accounts[0].sites.length()").value(0));
  }
}
