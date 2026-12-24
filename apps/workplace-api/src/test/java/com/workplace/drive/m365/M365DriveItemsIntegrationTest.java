package com.workplace.drive.m365;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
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

import com.workplace.drive.m365.exception.SharePointContentAbortedException;
import com.workplace.global.security.EncryptionService;
import com.workplace.mail.exception.AadTokenException;
import com.workplace.mail.exception.GraphHttpException;
import com.workplace.mail.exception.MailCredentialUnreadableException;
import com.workplace.mail.outbound.GraphApiClient;
import com.workplace.mail.repository.EmailAccountRepository;
import com.workplace.support.ExternalClientMockedTestBase;
import com.workplace.support.TestFixtures;
import java.io.ByteArrayInputStream;
import java.io.IOException;
import java.io.InputStream;
import java.net.URLEncoder;
import java.nio.charset.StandardCharsets;
import java.time.OffsetDateTime;
import java.util.List;
import java.util.concurrent.atomic.AtomicBoolean;
import org.jooq.DSLContext;
import org.junit.jupiter.api.Test;
import org.mockito.ArgumentCaptor;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.mock.web.MockHttpServletResponse;
import org.springframework.security.authentication.UsernamePasswordAuthenticationToken;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.MvcResult;
import org.springframework.test.web.servlet.request.MockHttpServletRequestBuilder;
import org.springframework.transaction.annotation.Transactional;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.json.JsonMapper;

/**
 * WP-2991 SharePoint 폴더 목록·항목·내용 API 통합 테스트. GraphApiClient 는 목이고 SharePointTokenService 는 실제 빈이다.
 */
@Transactional
class M365DriveItemsIntegrationTest extends ExternalClientMockedTestBase {

  private static final JsonMapper JSON = JsonMapper.builder().build();
  private static final String BASE = "/api/v1/drive/m365/drives/d1";
  private static final String A = "a@example.com";

  @Autowired MockMvc mvc;
  @Autowired DSLContext dsl;
  @Autowired EmailAccountRepository accounts;
  @Autowired EncryptionService encryption;
  @Autowired GraphApiClient graphApiClient;

  private static UsernamePasswordAuthenticationToken as(long userId) {
    return new UsernamePasswordAuthenticationToken(userId, null, List.of());
  }

  private long account(long userId, String email) {
    return accounts.upsertGraphAccount(
        userId,
        email,
        encryption.encrypt("refresh-" + email),
        encryption.encrypt("access-" + email),
        OffsetDateTime.now().plusHours(1),
        false);
  }

  private void grant(String email) {
    when(graphApiClient.refreshWithScope(eq("refresh-" + email), anyString()))
        .thenReturn(new GraphApiClient.TokenResponse("sp-" + email, "rotated", 3600, null));
  }

  private void denyConsent(String email) {
    when(graphApiClient.refreshWithScope(eq("refresh-" + email), anyString()))
        .thenThrow(new AadTokenException(400, "invalid_grant", "consent_required", true));
  }

  private void stub(String email, String urlPrefix, String json) {
    when(graphApiClient.get(eq("sp-" + email), startsWith(urlPrefix), eq(JsonNode.class)))
        .thenReturn(JSON.readTree(json));
  }

  private static final String DRIVE = "{\"name\":\"설계 문서\"}";

  private static final String ROOT =
      "{\"id\":\"R\",\"name\":\"root\",\"root\":{},\"folder\":{\"childCount\":2}}";

  /** 사용자 + 계정 + 동의 스텁 + 루트 항목 스텁. */
  private long setup() {
    long user = TestFixtures.createHuman(dsl);
    account(user, A);
    grant(A);
    stub(A, "/drives/d1/root?", ROOT);
    stub(A, "/drives/d1?", DRIVE);
    return user;
  }

  private static String file(String id, String name) {
    return "{\"id\":\""
        + id
        + "\",\"name\":\""
        + name.replace("\"", "\\\"")
        + "\",\"size\":1024,\"file\":{\"mimeType\":\"application/octet-stream\"},"
        + "\"parentReference\":{\"id\":\"R\"}}";
  }

  @Test
  void lists_root_children() throws Exception {
    long user = setup();
    stub(
        A,
        "/drives/d1/root/children",
        "{\"value\":[{\"id\":\"f1\",\"name\":\"설계\",\"folder\":{\"childCount\":3},"
            + "\"webUrl\":\"https://x/f1\",\"parentReference\":{\"id\":\"R\"}},"
            + "{\"id\":\"f2\",\"name\":\"계획.docx\",\"size\":1024,"
            + "\"file\":{\"mimeType\":\"application/msword\"},"
            + "\"lastModifiedBy\":{\"user\":{\"displayName\":\"이원주\"}},"
            + "\"lastModifiedDateTime\":\"2026-12-01T10:00:00Z\"}]}");

    mvc.perform(get(BASE + "/children").with(authentication(as(user))))
        .andExpect(status().isOk())
        .andExpect(jsonPath("$.driveId").value("d1"))
        .andExpect(jsonPath("$.path.length()").value(0))
        .andExpect(jsonPath("$.items.length()").value(2))
        .andExpect(jsonPath("$.truncated").value(false))
        // 루트 폴더 이름은 Graph 의 "root" 가 아니라 라이브러리 이름
        .andExpect(jsonPath("$.folder.name").value("설계 문서"))
        .andExpect(jsonPath("$.items[0].name").value("설계"))
        .andExpect(jsonPath("$.items[0].folder").value(true))
        .andExpect(jsonPath("$.items[0].childCount").value(3))
        .andExpect(jsonPath("$.items[1].folder").value(false))
        .andExpect(jsonPath("$.items[1].size").value(1024))
        .andExpect(jsonPath("$.items[1].mimeType").value("application/msword"))
        .andExpect(jsonPath("$.items[1].lastModifiedBy").value("이원주"));
  }

  /** WP-3355 — 편집 주소(webUrl)와 수정 시각은 그대로 내려가고, 서버는 목록을 붙잡아 두지 않는다. */
  @Test
  void office_web_url_and_modified_time_pass_through() throws Exception {
    long user = setup();
    String url =
        "https://x.sharepoint.com/_layouts/15/Doc.aspx?sourcedoc=%7BA%7D&action=default&mobileredirect=true";
    String listing =
        "{\"value\":[{\"id\":\"f1\",\"name\":\"a.docx\",\"size\":1,\"file\":{},"
            + "\"webUrl\":\""
            + url
            + "\",\"lastModifiedDateTime\":\"%s\"}]}";
    stub(A, "/drives/d1/root/children", listing.replace("%s", "2026-12-01T10:00:00Z"));

    mvc.perform(get(BASE + "/children").with(authentication(as(user))))
        .andExpect(status().isOk())
        .andExpect(jsonPath("$.items[0].webUrl").value(url))
        .andExpect(jsonPath("$.items[0].lastModifiedAt").value("2026-12-01T10:00:00Z"));

    // Office 에서 저장한 뒤 다시 부르면 바뀐 시각이 온다
    stub(A, "/drives/d1/root/children", listing.replace("%s", "2026-12-02T11:30:00Z"));

    mvc.perform(get(BASE + "/children").with(authentication(as(user))))
        .andExpect(status().isOk())
        .andExpect(jsonPath("$.items[0].lastModifiedAt").value("2026-12-02T11:30:00Z"));
  }

  private static String page(int from, int count, String nextLink) {
    StringBuilder sb = new StringBuilder("{\"value\":[");
    for (int i = 0; i < count; i++) {
      if (i > 0) sb.append(',');
      sb.append(file("i" + (from + i), "f" + (from + i) + ".txt"));
    }
    sb.append(']');
    if (nextLink != null) sb.append(",\"@odata.nextLink\":\"").append(nextLink).append('"');
    return sb.append('}').toString();
  }

  @Test
  void follows_next_link_up_to_1000() throws Exception {
    long user = setup();
    stub(A, "/drives/d1/root/children", page(0, 2, "https://graph.microsoft.com/v1.0/next2"));
    stub(A, "https://graph.microsoft.com/v1.0/next2", page(2, 2, null));

    mvc.perform(get(BASE + "/children").with(authentication(as(user))))
        .andExpect(status().isOk())
        .andExpect(jsonPath("$.items.length()").value(4))
        .andExpect(jsonPath("$.items[3].name").value("f3.txt"));

    // 무한 nextLink — 1000 개에서 멈춘다
    stub(A, "/drives/d1/root/children", page(0, 200, "https://graph.microsoft.com/v1.0/loop"));
    stub(
        A,
        "https://graph.microsoft.com/v1.0/loop",
        page(0, 200, "https://graph.microsoft.com/v1.0/loop"));

    mvc.perform(get(BASE + "/children").with(authentication(as(user))))
        .andExpect(status().isOk())
        .andExpect(jsonPath("$.items.length()").value(1000))
        .andExpect(jsonPath("$.truncated").value(true));
  }

  @Test
  void foreign_next_link_is_never_requested() throws Exception {
    long user = setup();
    stub(A, "/drives/d1/root/children", page(0, 2, "https://evil.example/steal"));

    mvc.perform(get(BASE + "/children").with(authentication(as(user))))
        .andExpect(status().isOk())
        .andExpect(jsonPath("$.items.length()").value(2));

    // 토큰이 다른 호스트로 새지 않는다
    verify(graphApiClient, never())
        .get(anyString(), startsWith("https://evil"), eq(JsonNode.class));
  }

  @Test
  void graph_401_retries_once_with_fresh_token() throws Exception {
    long user = setup();
    when(graphApiClient.get(
            eq("sp-" + A), startsWith("/drives/d1/root/children"), eq(JsonNode.class)))
        .thenThrow(new GraphHttpException(401, "InvalidAuthenticationToken"))
        .thenReturn(JSON.readTree(page(0, 1, null)));

    mvc.perform(get(BASE + "/children").with(authentication(as(user))))
        .andExpect(status().isOk())
        .andExpect(jsonPath("$.items.length()").value(1));

    // 캐시를 비웠으므로 토큰을 두 번 받는다
    verify(graphApiClient, times(2)).refreshWithScope(eq("refresh-" + A), anyString());
  }

  @Test
  void graph_401_twice_maps_to_forbidden() throws Exception {
    long user = setup();
    when(graphApiClient.get(
            eq("sp-" + A), startsWith("/drives/d1/root/children"), eq(JsonNode.class)))
        .thenThrow(new GraphHttpException(401, "InvalidAuthenticationToken"));

    mvc.perform(get(BASE + "/children").with(authentication(as(user))))
        .andExpect(status().isForbidden())
        .andExpect(jsonPath("$.errors.code").value("SHAREPOINT_FORBIDDEN"));
  }

  @Test
  void first_account_5xx_falls_back_to_second_account() throws Exception {
    long user = TestFixtures.createHuman(dsl);
    account(user, A);
    long second = account(user, "b@example.com");
    grant(A);
    grant("b@example.com");
    stub(A, "/drives/d1/root?", ROOT);
    when(graphApiClient.get(
            eq("sp-" + A), startsWith("/drives/d1/root/children"), eq(JsonNode.class)))
        .thenThrow(new GraphHttpException(500, "generalException"));
    stub("b@example.com", "/drives/d1/root?", ROOT);
    stub("b@example.com", "/drives/d1?", DRIVE);
    stub("b@example.com", "/drives/d1/root/children", page(0, 1, null));

    mvc.perform(get(BASE + "/children").with(authentication(as(user))))
        .andExpect(status().isOk())
        .andExpect(jsonPath("$.accountId").value(second));
  }

  @Test
  void all_accounts_5xx_rethrows_last_error() throws Exception {
    long user = setup();
    when(graphApiClient.get(
            eq("sp-" + A), startsWith("/drives/d1/root/children"), eq(JsonNode.class)))
        .thenThrow(new GraphHttpException(500, "generalException"));

    mvc.perform(get(BASE + "/children").with(authentication(as(user))))
        .andExpect(status().isBadGateway());
  }

  @Test
  void credential_unreadable_has_same_shape_as_mail() throws Exception {
    long user = setup();
    when(graphApiClient.get(
            eq("sp-" + A), startsWith("/drives/d1/root/children"), eq(JsonNode.class)))
        .thenThrow(MailCredentialUnreadableException.oauthToken(null));

    mvc.perform(get(BASE + "/children").with(authentication(as(user))))
        .andExpect(status().isBadGateway())
        .andExpect(jsonPath("$.errors.code").value("MAIL_CREDENTIAL_UNREADABLE"));
  }

  @Test
  void folder_path_built_from_parents() throws Exception {
    long user = setup();
    stub(
        A,
        "/drives/d1/items/B?",
        "{\"id\":\"B\",\"name\":\"하위\",\"folder\":{\"childCount\":0},\"parentReference\":{\"id\":\"A\"}}");
    stub(
        A,
        "/drives/d1/items/A?",
        "{\"id\":\"A\",\"name\":\"상위\",\"folder\":{\"childCount\":1},\"parentReference\":{\"id\":\"R\"}}");
    stub(A, "/drives/d1/items/R?", ROOT);
    stub(A, "/drives/d1/items/B/children", "{\"value\":[]}");

    mvc.perform(get(BASE + "/children?itemId=B").with(authentication(as(user))))
        .andExpect(status().isOk())
        .andExpect(jsonPath("$.path.length()").value(2))
        .andExpect(jsonPath("$.path[0].id").value("A"))
        .andExpect(jsonPath("$.path[0].name").value("상위"))
        .andExpect(jsonPath("$.path[1].id").value("B"))
        .andExpect(jsonPath("$.folder.name").value("하위"));

    mvc.perform(get(BASE + "/items/B").with(authentication(as(user))))
        .andExpect(status().isOk())
        .andExpect(jsonPath("$.item.id").value("B"))
        .andExpect(jsonPath("$.path.length()").value(2));
  }

  /** 항목만 공유받은 폴더는 부모 id 가 없다 — 루트로 보지 않고 경로에 그 폴더를 넣는다(이동·복사 창이 여기서 열린다). */
  @Test
  void folder_without_parent_id_is_not_root() throws Exception {
    long user = setup();
    stub(
        A,
        "/drives/d1/items/S?",
        "{\"id\":\"S\",\"name\":\"공유 폴더\",\"folder\":{\"childCount\":0},"
            + "\"parentReference\":{\"driveId\":\"d1\",\"driveType\":\"business\"}}");
    stub(A, "/drives/d1/items/S/children", "{\"value\":[]}");

    mvc.perform(get(BASE + "/children?itemId=S").with(authentication(as(user))))
        .andExpect(status().isOk())
        .andExpect(jsonPath("$.folder.name").value("공유 폴더"))
        .andExpect(jsonPath("$.oneDrive").value(true))
        .andExpect(jsonPath("$.path.length()").value(1))
        .andExpect(jsonPath("$.path[0].id").value("S"))
        .andExpect(jsonPath("$.path[0].name").value("공유 폴더"));

    // 부모 참조가 아예 없으면 드라이브 메타로 OneDrive 인지 본다 — 폴더 이름은 그대로 둔다
    stub(A, "/drives/d1?", "{\"name\":\"OneDrive\",\"driveType\":\"business\"}");
    stub(
        A,
        "/drives/d1/items/S?",
        "{\"id\":\"S\",\"name\":\"공유 폴더\",\"folder\":{\"childCount\":0}}");
    mvc.perform(get(BASE + "/children?itemId=S").with(authentication(as(user))))
        .andExpect(status().isOk())
        .andExpect(jsonPath("$.folder.name").value("공유 폴더"))
        .andExpect(jsonPath("$.oneDrive").value(true))
        .andExpect(jsonPath("$.path.length()").value(1));

    // 루트는 실제 id 로 열어도 경로가 비어 있다
    stub(A, "/drives/d1/items/R?", ROOT);
    stub(A, "/drives/d1/items/R/children", "{\"value\":[]}");
    mvc.perform(get(BASE + "/children?itemId=R").with(authentication(as(user))))
        .andExpect(status().isOk())
        .andExpect(jsonPath("$.path.length()").value(0));
  }

  @Test
  void ancestor_403_returns_partial_path() throws Exception {
    long user = setup();
    stub(
        A,
        "/drives/d1/items/B?",
        "{\"id\":\"B\",\"name\":\"하위\",\"folder\":{\"childCount\":0},\"parentReference\":{\"id\":\"A\"}}");
    stub(
        A,
        "/drives/d1/items/A?",
        "{\"id\":\"A\",\"name\":\"상위\",\"folder\":{\"childCount\":1},\"parentReference\":{\"id\":\"R\"}}");
    // 상위 조상(R) 조회가 막혀도 도달한 구간까지만 경로로 돌려준다
    when(graphApiClient.get(eq("sp-" + A), startsWith("/drives/d1/items/R?"), eq(JsonNode.class)))
        .thenThrow(new GraphHttpException(403, "accessDenied"));
    when(graphApiClient.get(eq("sp-" + A), startsWith("/drives/d1/items/A?"), eq(JsonNode.class)))
        .thenThrow(new GraphHttpException(404, "itemNotFound"));
    stub(A, "/drives/d1/items/B/children", "{\"value\":[]}");

    mvc.perform(get(BASE + "/children?itemId=B").with(authentication(as(user))))
        .andExpect(status().isOk())
        .andExpect(jsonPath("$.path.length()").value(1))
        .andExpect(jsonPath("$.path[0].id").value("B"));
  }

  @Test
  void unparsable_modified_date_becomes_null() throws Exception {
    long user = setup();
    stub(
        A,
        "/drives/d1/root/children",
        "{\"value\":[{\"id\":\"f1\",\"name\":\"a.txt\",\"file\":{},"
            + "\"lastModifiedDateTime\":\"not-a-date\"}]}");

    mvc.perform(get(BASE + "/children").with(authentication(as(user))))
        .andExpect(status().isOk())
        .andExpect(jsonPath("$.items[0].name").value("a.txt"))
        .andExpect(jsonPath("$.items[0].lastModifiedAt").doesNotExist());
  }

  @Test
  void unexpected_error_in_first_account_falls_back_to_second() throws Exception {
    long user = TestFixtures.createHuman(dsl);
    account(user, A);
    long second = account(user, "b@example.com");
    grant(A);
    grant("b@example.com");
    stub(A, "/drives/d1/root?", ROOT);
    when(graphApiClient.get(
            eq("sp-" + A), startsWith("/drives/d1/root/children"), eq(JsonNode.class)))
        .thenThrow(new IllegalStateException("boom"));
    stub("b@example.com", "/drives/d1/root?", ROOT);
    stub("b@example.com", "/drives/d1?", DRIVE);
    stub("b@example.com", "/drives/d1/root/children", page(0, 1, null));

    mvc.perform(get(BASE + "/children").with(authentication(as(user))))
        .andExpect(status().isOk())
        .andExpect(jsonPath("$.accountId").value(second));
  }

  @Test
  void imap_account_id_is_404() throws Exception {
    long user = TestFixtures.createHuman(dsl);
    long id = account(user, A);
    dsl.update(com.workplace.jooq.Tables.EMAIL_ACCOUNT)
        .set(com.workplace.jooq.Tables.EMAIL_ACCOUNT.PROVIDER, "IMAP")
        .where(com.workplace.jooq.Tables.EMAIL_ACCOUNT.ID.eq(id))
        .execute();
    grant(A);

    mvc.perform(get(BASE + "/children?accountId=" + id).with(authentication(as(user))))
        .andExpect(status().isNotFound());
  }

  @Test
  void graph_403_maps_to_forbidden() throws Exception {
    long user = setup();
    when(graphApiClient.get(
            eq("sp-" + A), startsWith("/drives/d1/root/children"), eq(JsonNode.class)))
        .thenThrow(new GraphHttpException(403, "accessDenied"));

    mvc.perform(get(BASE + "/children").with(authentication(as(user))))
        .andExpect(status().isForbidden())
        .andExpect(jsonPath("$.errors.code").value("SHAREPOINT_FORBIDDEN"));
  }

  @Test
  void graph_404_maps_to_not_found() throws Exception {
    long user = setup();
    when(graphApiClient.get(
            eq("sp-" + A), startsWith("/drives/d1/root/children"), eq(JsonNode.class)))
        .thenThrow(new GraphHttpException(404, "itemNotFound"));

    mvc.perform(get(BASE + "/children").with(authentication(as(user))))
        .andExpect(status().isNotFound())
        .andExpect(jsonPath("$.errors.code").value("SHAREPOINT_NOT_FOUND"));
  }

  @Test
  void no_account_maps_to_not_connected() throws Exception {
    long user = TestFixtures.createHuman(dsl);

    mvc.perform(get(BASE + "/children").with(authentication(as(user))))
        .andExpect(status().isConflict())
        .andExpect(jsonPath("$.errors.code").value("M365_NOT_CONNECTED"));
  }

  @Test
  void consent_required_maps_to_409() throws Exception {
    long user = TestFixtures.createHuman(dsl);
    account(user, A);
    denyConsent(A);

    mvc.perform(get(BASE + "/children").with(authentication(as(user))))
        .andExpect(status().isConflict())
        .andExpect(jsonPath("$.errors.code").value("SHAREPOINT_CONSENT_REQUIRED"));
  }

  @Test
  void without_account_id_falls_back_to_second_account() throws Exception {
    long user = TestFixtures.createHuman(dsl);
    account(user, A);
    long second = account(user, "b@example.com");
    denyConsent(A);
    grant("b@example.com");
    stub("b@example.com", "/drives/d1/root?", ROOT);
    stub("b@example.com", "/drives/d1?", DRIVE);
    stub("b@example.com", "/drives/d1/root/children", page(0, 1, null));

    mvc.perform(get(BASE + "/children").with(authentication(as(user))))
        .andExpect(status().isOk())
        .andExpect(jsonPath("$.accountId").value(second))
        .andExpect(jsonPath("$.items.length()").value(1));
  }

  @Test
  void other_users_account_id_is_404() throws Exception {
    long owner = TestFixtures.createHuman(dsl);
    long ownerAccount = account(owner, "owner@example.com");
    grant("owner@example.com");
    long caller = TestFixtures.createHuman(dsl);

    mvc.perform(get(BASE + "/children?accountId=" + ownerAccount).with(authentication(as(caller))))
        .andExpect(status().isNotFound());
  }

  /** 내용 요청을 보내고 응답을 받는다(동기 스트리밍이라 한 번에 끝난다). */
  private MockHttpServletResponse stream(MockHttpServletRequestBuilder req) throws Exception {
    return mvc.perform(req).andReturn().getResponse();
  }

  @Test
  void content_pdf_inline() throws Exception {
    long user = setup();
    stub(A, "/drives/d1/items/F?", file("F", "계획.docx"));
    when(graphApiClient.openStream(eq("sp-" + A), startsWith("/drives/d1/items/F/content")))
        .thenReturn(
            new GraphApiClient.GraphStream(
                new ByteArrayInputStream("%PDF-1".getBytes(StandardCharsets.UTF_8)),
                "application/pdf",
                6L));

    MockHttpServletResponse res =
        stream(get(BASE + "/items/F/content?format=pdf").with(authentication(as(user))));

    assertThat(res.getStatus()).isEqualTo(200);
    assertThat(res.getContentType()).startsWith("application/pdf");
    assertThat(res.getHeader("Content-Disposition")).startsWith("inline");
    assertThat(res.getContentAsString()).isEqualTo("%PDF-1");
    ArgumentCaptor<String> url = ArgumentCaptor.forClass(String.class);
    verify(graphApiClient).openStream(eq("sp-" + A), url.capture());
    assertThat(url.getValue()).endsWith("/content?format=pdf");
  }

  @Test
  void content_download_utf8_filename() throws Exception {
    long user = setup();
    stub(A, "/drives/d1/items/F?", file("F", "보고서 \"최종\".xlsx"));
    when(graphApiClient.openStream(eq("sp-" + A), startsWith("/drives/d1/items/F/content")))
        .thenReturn(
            new GraphApiClient.GraphStream(
                new ByteArrayInputStream("x".getBytes(StandardCharsets.UTF_8)),
                "application/octet-stream",
                1L));

    MockHttpServletResponse res =
        stream(get(BASE + "/items/F/content?download=true").with(authentication(as(user))));

    String disposition = res.getHeader("Content-Disposition");
    assertThat(disposition).startsWith("attachment");
    String encoded = URLEncoder.encode("보고서", StandardCharsets.UTF_8);
    assertThat(disposition).contains("filename*=UTF-8''").contains(encoded);
    // 따옴표는 %22 로 인코딩돼 헤더를 깨지 않는다
    assertThat(disposition).contains("%22");
  }

  /** 지정 Content-Type 의 한 바이트 스트림을 내는 내용 스텁. */
  private void stubContent(String name, String type) {
    stub(A, "/drives/d1/items/F?", file("F", name));
    when(graphApiClient.openStream(eq("sp-" + A), startsWith("/drives/d1/items/F/content")))
        .thenReturn(
            new GraphApiClient.GraphStream(
                new ByteArrayInputStream("x".getBytes(StandardCharsets.UTF_8)), type, 1L));
  }

  @Test
  void content_has_csp_sandbox() throws Exception {
    long user = setup();
    stubContent("a.txt", "text/plain");

    MockHttpServletResponse res =
        stream(get(BASE + "/items/F/content").with(authentication(as(user))));

    assertThat(res.getHeader("Content-Security-Policy")).isEqualTo("sandbox");
  }

  @Test
  void html_and_svg_are_forced_to_attachment() throws Exception {
    long user = setup();
    stubContent("a.html", "text/html; charset=utf-8");
    MockHttpServletResponse html =
        stream(get(BASE + "/items/F/content").with(authentication(as(user))));
    assertThat(html.getHeader("Content-Disposition")).startsWith("attachment");

    stubContent("a.svg", "image/svg+xml");
    MockHttpServletResponse svg =
        stream(get(BASE + "/items/F/content").with(authentication(as(user))));
    assertThat(svg.getHeader("Content-Disposition")).startsWith("attachment");
  }

  @Test
  void non_pdf_content_type_passes_through_inline() throws Exception {
    long user = setup();
    stubContent("a.png", "image/png");

    MockHttpServletResponse res =
        stream(get(BASE + "/items/F/content").with(authentication(as(user))));

    assertThat(res.getContentType()).startsWith("image/png");
    assertThat(res.getHeader("Content-Disposition")).startsWith("inline");
  }

  @Test
  void invalid_content_type_falls_back_to_octet_stream() throws Exception {
    long user = setup();
    stubContent("a.bin", "not a type");

    MockHttpServletResponse res =
        stream(get(BASE + "/items/F/content").with(authentication(as(user))));

    assertThat(res.getStatus()).isEqualTo(200);
    assertThat(res.getContentType()).startsWith("application/octet-stream");
  }

  @Test
  void xml_subtypes_and_xsl_are_forced_to_attachment() throws Exception {
    long user = setup();
    // +xml 하위 형식 전체(atom·rss 등)와 xsl 도 브라우저가 문서로 해석할 수 있어 첨부로 내린다(리뷰 후속)
    for (String type : List.of("application/atom+xml", "application/rss+xml", "text/xsl")) {
      stubContent("a.xml", type);
      MockHttpServletResponse res =
          stream(get(BASE + "/items/F/content").with(authentication(as(user))));
      assertThat(res.getHeader("Content-Disposition")).as(type).startsWith("attachment");
    }
  }

  @Test
  void content_streams_synchronously_and_closes_graph_stream() throws Exception {
    long user = setup();
    stub(A, "/drives/d1/items/F?", file("F", "큰파일.zip"));
    AtomicBoolean closed = new AtomicBoolean();
    ByteArrayInputStream body =
        new ByteArrayInputStream("abc".getBytes(StandardCharsets.UTF_8)) {
          @Override
          public void close() {
            closed.set(true);
          }
        };
    when(graphApiClient.openStream(eq("sp-" + A), startsWith("/drives/d1/items/F/content")))
        .thenReturn(new GraphApiClient.GraphStream(body, "application/zip", 3L));

    MvcResult result =
        mvc.perform(get(BASE + "/items/F/content").with(authentication(as(user)))).andReturn();

    // 비동기로 넘기지 않아 전역 비동기 제한(300초)에 큰 다운로드가 잘리지 않고, 복사 뒤 Graph 스트림을 닫는다(리뷰 후속)
    assertThat(result.getRequest().isAsyncStarted()).isFalse();
    assertThat(result.getResponse().getContentAsString()).isEqualTo("abc");
    assertThat(result.getResponse().getContentLengthLong()).isEqualTo(3L);
    assertThat(closed).isTrue();
  }

  /** 앞 {@code okBytes} 바이트를 내준 뒤 읽기에서 실패하는 원본 — 멈춘 원본의 읽기 제한·Graph 연결 끊김을 흉내 낸다. */
  private static InputStream failingAfter(int okBytes) {
    return new InputStream() {
      private int read;

      @Override
      public int read() throws IOException {
        if (read >= okBytes) {
          throw new IOException("idle timeout");
        }
        read++;
        return 'a';
      }
    };
  }

  @Test
  void content_read_failure_before_first_byte_resets_headers_to_json_error() throws Exception {
    long user = setup();
    stub(A, "/drives/d1/items/F?", file("F", "계획.pdf"));
    when(graphApiClient.openStream(eq("sp-" + A), startsWith("/drives/d1/items/F/content")))
        .thenReturn(new GraphApiClient.GraphStream(failingAfter(0), "application/pdf", 10L));

    MockHttpServletResponse res =
        stream(get(BASE + "/items/F/content?download=true").with(authentication(as(user))));

    // 첫 바이트 전 실패는 writeHeaders 가 붙인 첨부 파일명·길이·타입을 지우고 500 JSON 으로 나간다 — 오류 본문이 원본 이름의 파일로 저장되지
    // 않게(리뷰 후속)
    assertThat(res.getStatus()).isEqualTo(500);
    assertThat(res.getHeader("Content-Disposition")).isNull();
    assertThat(res.getHeader("Content-Length")).isNull();
    assertThat(res.getContentType()).startsWith("application/json");
    // response.reset() 을 쓰지 않아 전역 보안 헤더는 남는다
    assertThat(res.getHeader("X-Content-Type-Options")).isEqualTo("nosniff");
  }

  @Test
  void content_read_failure_after_commit_aborts_connection_without_json() throws Exception {
    long user = setup();
    stub(A, "/drives/d1/items/F?", file("F", "계획.docx"));
    // 응답 버퍼(4096)를 넘겨 커밋된 뒤 원본 읽기가 실패한다 — 길이를 싣지 않는 PDF 변환
    when(graphApiClient.openStream(eq("sp-" + A), startsWith("/drives/d1/items/F/content")))
        .thenReturn(new GraphApiClient.GraphStream(failingAfter(10_000), "application/pdf", null));

    // 커밋 뒤 실패는 삼키지 않고(정상 완료로 보이지 않게) 전역 핸들러가 JSON 을 쓰지 않고 다시 던져 연결이 끊긴다(리뷰 후속)
    assertThatThrownBy(
            () ->
                mvc.perform(
                    get(BASE + "/items/F/content?format=pdf").with(authentication(as(user)))))
        .isInstanceOf(SharePointContentAbortedException.class);
  }

  @Test
  void root_drive_name_failure_falls_back_to_root_name() throws Exception {
    long user = setup();
    // 드라이브 메타가 503 이어도 루트 목록은 실패하지 않고 Graph 의 루트 이름을 쓴다(리뷰 후속)
    when(graphApiClient.get(eq("sp-" + A), startsWith("/drives/d1?"), eq(JsonNode.class)))
        .thenThrow(new GraphHttpException(503, "serviceNotAvailable"));
    stub(A, "/drives/d1/root/children", "{\"value\":[]}");

    mvc.perform(get(BASE + "/children").with(authentication(as(user))))
        .andExpect(status().isOk())
        .andExpect(jsonPath("$.folder.name").value("root"))
        .andExpect(jsonPath("$.items.length()").value(0));
  }

  @Test
  void item_id_is_encoded_as_path_segment() throws Exception {
    long user = setup();
    stub(
        A,
        "/drives/d1/items/a%20b%3Ac?",
        "{\"id\":\"a b:c\",\"name\":\"폴더\",\"folder\":{\"childCount\":0},"
            + "\"parentReference\":{\"id\":\"R\"}}");
    stub(A, "/drives/d1/items/a%20b%3Ac/children", "{\"value\":[]}");
    stub(A, "/drives/d1/items/R?", ROOT);

    // 공백은 + 가 아니라 %20, 콜론은 Graph 경로 문법으로 읽히지 않게 %3A(리뷰 후속)
    mvc.perform(get(BASE + "/children").param("itemId", "a b:c").with(authentication(as(user))))
        .andExpect(status().isOk())
        .andExpect(jsonPath("$.folder.name").value("폴더"));
  }

  @Test
  void dot_segment_item_id_is_404() throws Exception {
    long user = setup();

    mvc.perform(get(BASE + "/children").param("itemId", "..").with(authentication(as(user))))
        .andExpect(status().isNotFound())
        .andExpect(jsonPath("$.errors.code").value("SHAREPOINT_NOT_FOUND"));
  }

  @Test
  void content_of_folder_is_404() throws Exception {
    long user = setup();
    stub(
        A,
        "/drives/d1/items/D?",
        "{\"id\":\"D\",\"name\":\"폴더\",\"folder\":{\"childCount\":0},\"parentReference\":{\"id\":\"R\"}}");

    mvc.perform(get(BASE + "/items/D/content").with(authentication(as(user))))
        .andExpect(status().isNotFound())
        .andExpect(jsonPath("$.errors.code").value("SHAREPOINT_NOT_FOUND"));
  }

  /** 하위 폴더 S 를 주어진 parentReference 종류(null 이면 필드 없음)로 스텁한다. */
  private void stubSubfolder(String driveType) {
    String type = driveType == null ? "" : ",\"driveType\":\"" + driveType + "\"";
    stub(
        A,
        "/drives/d1/items/S?",
        "{\"id\":\"S\",\"name\":\"하위\",\"folder\":{\"childCount\":0},"
            + "\"parentReference\":{\"id\":\"R\""
            + type
            + "}}");
    stub(A, "/drives/d1/items/R?", ROOT);
    stub(A, "/drives/d1/items/S/children", "{\"value\":[]}");
  }

  /** 하위 폴더 목록의 oneDrive 표시를 확인한다. */
  private void expectSubfolderOneDrive(long user, boolean expected) throws Exception {
    mvc.perform(get(BASE + "/children?itemId=S").with(authentication(as(user))))
        .andExpect(status().isOk())
        .andExpect(jsonPath("$.oneDrive").value(expected));
  }

  @Test
  void onedrive_subfolder_is_marked() throws Exception {
    long user = setup();

    stubSubfolder("business");
    expectSubfolderOneDrive(user, true);

    stubSubfolder("documentLibrary");
    expectSubfolderOneDrive(user, false);

    stubSubfolder(null);
    expectSubfolderOneDrive(user, false);

    // 하위 폴더는 드라이브 메타를 추가로 조회하지 않는다
    verify(graphApiClient, never()).get(anyString(), startsWith("/drives/d1?"), eq(JsonNode.class));
  }

  @Test
  void personal_onedrive_is_marked() throws Exception {
    long user = setup();

    stubSubfolder("personal");
    expectSubfolderOneDrive(user, true);
  }

  @Test
  void onedrive_root_uses_drive_meta() throws Exception {
    long user = setup();
    stub(A, "/drives/d1?", "{\"name\":\"OneDrive\",\"driveType\":\"business\"}");
    stub(A, "/drives/d1/root/children", "{\"value\":[]}");

    mvc.perform(get(BASE + "/children").with(authentication(as(user))))
        .andExpect(status().isOk())
        .andExpect(jsonPath("$.oneDrive").value(true))
        .andExpect(jsonPath("$.folder.name").value("OneDrive"));
  }

  @Test
  void onedrive_root_is_marked_even_when_drive_meta_fails() throws Exception {
    long user = setup();
    stub(
        A,
        "/drives/d1/root?",
        "{\"id\":\"R\",\"name\":\"root\",\"root\":{},\"folder\":{\"childCount\":0},"
            + "\"parentReference\":{\"driveType\":\"business\"}}");
    when(graphApiClient.get(eq("sp-" + A), startsWith("/drives/d1?"), eq(JsonNode.class)))
        .thenThrow(new GraphHttpException(503, "serviceNotAvailable"));
    stub(A, "/drives/d1/root/children", "{\"value\":[]}");

    mvc.perform(get(BASE + "/children").with(authentication(as(user))))
        .andExpect(status().isOk())
        .andExpect(jsonPath("$.oneDrive").value(true))
        .andExpect(jsonPath("$.folder.name").value("root"));
  }
}
