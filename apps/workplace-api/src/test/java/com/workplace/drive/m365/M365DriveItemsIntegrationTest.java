package com.workplace.drive.m365;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.anyString;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.ArgumentMatchers.startsWith;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.times;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;
import static org.springframework.security.test.web.servlet.request.SecurityMockMvcRequestPostProcessors.authentication;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.asyncDispatch;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import com.workplace.global.security.EncryptionService;
import com.workplace.mail.exception.AadTokenException;
import com.workplace.mail.exception.GraphHttpException;
import com.workplace.mail.exception.MailCredentialUnreadableException;
import com.workplace.mail.outbound.GraphApiClient;
import com.workplace.mail.repository.EmailAccountRepository;
import com.workplace.support.ExternalClientMockedTestBase;
import com.workplace.support.TestFixtures;
import java.io.ByteArrayInputStream;
import java.net.URLEncoder;
import java.nio.charset.StandardCharsets;
import java.time.OffsetDateTime;
import java.util.List;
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

  /** 내용 요청을 보내고 비동기 스트리밍이면 asyncDispatch 로 끝까지 받는다. */
  private MockHttpServletResponse stream(MockHttpServletRequestBuilder req) throws Exception {
    MvcResult started = mvc.perform(req).andReturn();
    if (started.getRequest().isAsyncStarted()) {
      return mvc.perform(asyncDispatch(started)).andReturn().getResponse();
    }
    return started.getResponse();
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
}
