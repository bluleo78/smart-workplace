package com.workplace.drive.m365;

import static com.workplace.jooq.Tables.AUDIT_LOG;
import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.anyString;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.ArgumentMatchers.startsWith;
import static org.mockito.Mockito.doNothing;
import static org.mockito.Mockito.doThrow;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.times;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;
import static org.springframework.security.test.web.servlet.request.SecurityMockMvcRequestPostProcessors.authentication;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.delete;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.patch;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;

import com.workplace.global.security.EncryptionService;
import com.workplace.mail.config.M365GraphProperties;
import com.workplace.mail.exception.AadTokenException;
import com.workplace.mail.exception.GraphHttpException;
import com.workplace.mail.exception.MailSyncException;
import com.workplace.mail.outbound.GraphApiClient;
import com.workplace.mail.repository.EmailAccountRepository;
import com.workplace.support.ExternalClientMockedTestBase;
import com.workplace.support.TestFixtures;
import java.nio.charset.StandardCharsets;
import java.time.OffsetDateTime;
import java.util.ArrayList;
import java.util.List;
import org.jooq.DSLContext;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.http.MediaType;
import org.springframework.mock.web.MockHttpServletResponse;
import org.springframework.security.authentication.UsernamePasswordAuthenticationToken;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.request.MockHttpServletRequestBuilder;
import org.springframework.transaction.annotation.Transactional;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.json.JsonMapper;

/** WP-3356 SharePoint 새 폴더·이름 변경·삭제 API 통합 테스트. GraphApiClient 는 목이고 토큰 서비스·암호화·감사는 실제 빈이다. */
@Transactional
class SharePointEditIntegrationTest extends ExternalClientMockedTestBase {

  private static final JsonMapper JSON = JsonMapper.builder().build();
  private static final String DRIVE = "/api/v1/drive/m365/drives/d1";
  private static final String A = "a@example.com";
  private static final String TOKEN = "sp-" + A;
  private static final String ITEM = "/drives/d1/items/I1";
  private static final String ROOT_CHILDREN = "/drives/d1/root/children";

  private static final String FOLDER_CREATE = "SHAREPOINT_FOLDER_CREATE";
  private static final String RENAME = "SHAREPOINT_ITEM_RENAME";
  private static final String DELETE = "SHAREPOINT_ITEM_DELETE";

  private static final String FORBIDDEN = "이 폴더를 바꿀 권한이 없습니다";
  private static final String INVALID = "Microsoft 365 에서 쓸 수 없는 이름입니다";

  @Autowired MockMvc mvc;
  @Autowired DSLContext dsl;
  @Autowired EmailAccountRepository accounts;
  @Autowired EncryptionService encryption;
  @Autowired GraphApiClient graphApiClient;

  private long user;
  private long accountId;

  private long account(long userId, String email) {
    return accounts.upsertGraphAccount(
        userId,
        email,
        encryption.encrypt("refresh-" + email),
        encryption.encrypt("access-" + email),
        OffsetDateTime.now().plusHours(1),
        false);
  }

  private static GraphApiClient.TokenResponse token(String accessToken) {
    return new GraphApiClient.TokenResponse(accessToken, "rotated", 3600, null);
  }

  /** 사용자 + 계정 + 쓰기 동의 + 일반 항목(I1) 조회·쓰기 스텁. */
  private void setup() {
    user = TestFixtures.createHuman(dsl);
    accountId = account(user, A);
    when(graphApiClient.refreshWithScope(anyString(), anyString())).thenReturn(token(TOKEN));
    stubItem("I1", item("I1", "old.txt"));
    when(graphApiClient.createFolder(anyString(), anyString(), anyString()))
        .thenAnswer(inv -> folder("F1", inv.getArgument(2)));
    when(graphApiClient.renameItem(anyString(), anyString(), anyString()))
        .thenAnswer(inv -> item("I1", inv.getArgument(2)));
  }

  private void stubItem(String itemId, JsonNode node) {
    when(graphApiClient.getItem(anyString(), startsWith("/drives/d1/items/" + itemId + "?")))
        .thenReturn(node);
  }

  /** 루트가 아닌 일반 파일 — root 패싯이 없어 루트로 보지 않는다. */
  private static JsonNode item(String id, String name) {
    return JSON.readTree(
        "{\"id\":\""
            + id
            + "\",\"name\":"
            + JSON.writeValueAsString(name)
            + ",\"size\":1,\"file\":{\"mimeType\":\"text/plain\"},"
            + "\"parentReference\":{\"id\":\"P\"}}");
  }

  private static JsonNode folder(String id, String name) {
    return JSON.readTree(
        "{\"id\":\""
            + id
            + "\",\"name\":"
            + JSON.writeValueAsString(name)
            + ",\"folder\":{\"childCount\":0},\"parentReference\":{\"id\":\"P\"}}");
  }

  private MockHttpServletResponse call(MockHttpServletRequestBuilder req) throws Exception {
    MockHttpServletResponse res =
        mvc.perform(
                req.with(
                    authentication(new UsernamePasswordAuthenticationToken(user, null, List.of()))))
            .andReturn()
            .getResponse();
    assertThat(res.getContentAsString(StandardCharsets.UTF_8)).doesNotContain(TOKEN);
    return res;
  }

  private static String body(Long account, String itemId, String name) {
    var node = JSON.createObjectNode();
    if (account != null) {
      node.put("accountId", account);
    }
    if (itemId != null) {
      node.put("itemId", itemId);
    }
    node.put("name", name);
    return node.toString();
  }

  private MockHttpServletResponse create(Long account, String parentId, String name)
      throws Exception {
    return call(
        post(DRIVE + "/folders")
            .contentType(MediaType.APPLICATION_JSON)
            .content(body(account, parentId, name)));
  }

  private MockHttpServletResponse rename(Long account, String itemId, String name)
      throws Exception {
    return call(
        patch(DRIVE + "/items/" + itemId)
            .contentType(MediaType.APPLICATION_JSON)
            .content(body(account, null, name)));
  }

  private MockHttpServletResponse remove(Long account, String itemId) throws Exception {
    return call(
        delete(DRIVE + "/items/" + itemId + (account == null ? "" : "?accountId=" + account)));
  }

  private static JsonNode json(MockHttpServletResponse res) throws Exception {
    return JSON.readTree(res.getContentAsString(StandardCharsets.UTF_8));
  }

  private static void assertError(
      MockHttpServletResponse res, int status, String code, String message) throws Exception {
    assertThat(res.getStatus()).isEqualTo(status);
    assertThat(json(res).path("errors").path("code").asString("")).isEqualTo(code);
    if (message != null) {
      assertThat(json(res).path("message").asString("")).isEqualTo(message);
    }
  }

  /** 감사 한 건 — 「행위 결과[:코드]」와 메타데이터. */
  private record Audit(String summary, JsonNode meta) {}

  private List<Audit> audits() {
    return dsl.selectFrom(AUDIT_LOG)
        .where(AUDIT_LOG.USER_ID.eq(user))
        .and(AUDIT_LOG.ACTION_TYPE.in(FOLDER_CREATE, RENAME, DELETE))
        .orderBy(AUDIT_LOG.ID)
        .fetch(
            r -> {
              assertThat(r.getResource()).isEqualTo("drive");
              assertThat(r.getResourceId()).isEqualTo("d1");
              assertThat(r.getMetadata().data()).doesNotContain(TOKEN);
              assertThat(r.getDescription()).doesNotContain(TOKEN);
              String error = r.getErrorMessage() == null ? "" : ":" + r.getErrorMessage();
              return new Audit(
                  r.getActionType() + " " + r.getResult() + error,
                  JSON.readTree(r.getMetadata().data()));
            });
  }

  private List<String> auditSummaries() {
    return audits().stream().map(Audit::summary).toList();
  }

  private void verifyNoWrites() {
    verify(graphApiClient, never()).createFolder(anyString(), anyString(), anyString());
    verify(graphApiClient, never()).renameItem(anyString(), anyString(), anyString());
    verify(graphApiClient, never()).deleteItem(anyString(), anyString());
  }

  // ───── 성공 ─────

  @Test
  void creates_folder_at_root_and_under_parent() throws Exception {
    setup();

    MockHttpServletResponse atRoot = create(accountId, null, "새 폴더");
    assertThat(atRoot.getStatus()).isEqualTo(201);
    assertThat(json(atRoot).path("name").asString("")).isEqualTo("새 폴더");
    assertThat(json(atRoot).path("folder").asBoolean(false)).isTrue();
    verify(graphApiClient).createFolder(TOKEN, ROOT_CHILDREN, "새 폴더");

    assertThat(create(accountId, "P", "sub").getStatus()).isEqualTo(201);
    verify(graphApiClient).createFolder(TOKEN, "/drives/d1/items/P/children", "sub");

    assertThat(auditSummaries())
        .containsExactly(FOLDER_CREATE + " SUCCESS", FOLDER_CREATE + " SUCCESS");
    JsonNode meta = audits().get(1).meta();
    assertThat(meta.path("accountId").asLong(0)).isEqualTo(accountId);
    assertThat(meta.path("driveId").asString("")).isEqualTo("d1");
    assertThat(meta.path("parentItemId").asString("")).isEqualTo("P");
    assertThat(meta.path("itemId").asString("")).isEqualTo("F1");
    assertThat(meta.path("itemName").asString("")).isEqualTo("sub");
  }

  @Test
  void decomposed_korean_name_is_sent_as_nfc() throws Exception {
    setup();
    String nfd = "\u1112\u1161\u11ab";

    assertThat(create(accountId, null, nfd).getStatus()).isEqualTo(201);
    assertThat(rename(accountId, "I1", nfd).getStatus()).isEqualTo(200);

    verify(graphApiClient).createFolder(TOKEN, ROOT_CHILDREN, "\ud55c");
    verify(graphApiClient).renameItem(TOKEN, ITEM, "\ud55c");
  }

  @Test
  void renames_item_and_audits_old_and_new_name() throws Exception {
    setup();

    MockHttpServletResponse res = rename(accountId, "I1", "new.txt");

    assertThat(res.getStatus()).isEqualTo(200);
    assertThat(json(res).path("name").asString("")).isEqualTo("new.txt");
    verify(graphApiClient).renameItem(TOKEN, ITEM, "new.txt");
    assertThat(auditSummaries()).containsExactly(RENAME + " SUCCESS");
    JsonNode meta = audits().getFirst().meta();
    assertThat(meta.path("accountId").asLong(0)).isEqualTo(accountId);
    assertThat(meta.path("driveId").asString("")).isEqualTo("d1");
    assertThat(meta.path("itemId").asString("")).isEqualTo("I1");
    assertThat(meta.path("itemName").asString("")).isEqualTo("old.txt");
    assertThat(meta.path("newName").asString("")).isEqualTo("new.txt");
  }

  @Test
  void deletes_item_and_audits_its_name() throws Exception {
    setup();

    assertThat(remove(accountId, "I1").getStatus()).isEqualTo(204);

    verify(graphApiClient).deleteItem(TOKEN, ITEM);
    assertThat(auditSummaries()).containsExactly(DELETE + " SUCCESS");
    JsonNode meta = audits().getFirst().meta();
    assertThat(meta.path("accountId").asLong(0)).isEqualTo(accountId);
    assertThat(meta.path("itemId").asString("")).isEqualTo("I1");
    assertThat(meta.path("itemName").asString("")).isEqualTo("old.txt");
  }

  @Test
  void shared_item_without_parent_id_is_not_treated_as_root() throws Exception {
    setup();
    stubItem("I1", JSON.readTree("{\"id\":\"I1\",\"name\":\"shared.txt\",\"file\":{}}"));

    assertThat(rename(accountId, "I1", "new.txt").getStatus()).isEqualTo(200);
    assertThat(remove(accountId, "I1").getStatus()).isEqualTo(204);

    verify(graphApiClient).renameItem(TOKEN, ITEM, "new.txt");
    verify(graphApiClient).deleteItem(TOKEN, ITEM);
  }

  @Test
  void rename_400_from_the_prior_read_is_not_an_invalid_name() throws Exception {
    setup();
    when(graphApiClient.getItem(anyString(), startsWith(ITEM + "?")))
        .thenThrow(new GraphHttpException(400, "invalidRequest"));

    MockHttpServletResponse res = rename(accountId, "I1", "new.txt");

    assertThat(res.getStatus()).isEqualTo(502);
    assertThat(json(res).path("errors").path("code").asString("")).isEmpty();
    verifyNoWrites();
    assertThat(auditSummaries()).isEmpty();
  }

  // ───── 거절 ─────

  @Test
  void library_root_cannot_be_renamed_or_deleted() throws Exception {
    setup();
    JsonNode root = JSON.readTree("{\"id\":\"R\",\"name\":\"root\",\"root\":{},\"folder\":{}}");
    stubItem("R", root);
    stubItem("root", root);

    for (String id : new String[] {"R", "root"}) {
      assertError(rename(accountId, id, "x"), 403, "SHAREPOINT_EDIT_FORBIDDEN", FORBIDDEN);
      assertError(remove(accountId, id), 403, "SHAREPOINT_EDIT_FORBIDDEN", FORBIDDEN);
    }

    verifyNoWrites();
    assertThat(auditSummaries())
        .hasSize(4)
        .allMatch(s -> s.endsWith("FAILURE:SHAREPOINT_EDIT_FORBIDDEN"));
  }

  @Test
  void unusable_names_are_rejected_before_graph() throws Exception {
    setup();

    for (String name : new String[] {" ", "a/b", "a.", "", "a\u0000b"}) {
      assertError(create(accountId, null, name), 400, "SHAREPOINT_INVALID_NAME", INVALID);
      assertError(rename(accountId, "I1", name), 400, "SHAREPOINT_INVALID_NAME", INVALID);
    }

    verifyNoWrites();
    // NUL 이 든 이름도 감사에 남는다(저장 실패로 삼켜지지 않는다)
    assertThat(auditSummaries())
        .hasSize(10)
        .allMatch(s -> s.endsWith("FAILURE:SHAREPOINT_INVALID_NAME"));
  }

  /** Graph 오류 하나가 API 에서 어떻게 보이는지. */
  private record Case(int status, String graphCode, int expected, String code, String message) {}

  private static final List<Case> CASES =
      List.of(
          new Case(403, "accessDenied", 403, "SHAREPOINT_EDIT_FORBIDDEN", FORBIDDEN),
          new Case(
              409, "nameAlreadyExists", 409, "SHAREPOINT_NAME_CONFLICT", "같은 이름의 파일이나 폴더가 있습니다"),
          new Case(423, "resourceLocked", 423, "SHAREPOINT_FILE_LOCKED", "다른 사람이 편집 중인 파일입니다"),
          new Case(
              507,
              "quotaLimitReached",
              507,
              "SHAREPOINT_QUOTA_EXCEEDED",
              "Microsoft 365 저장 공간이 부족합니다"),
          new Case(404, "itemNotFound", 404, "SHAREPOINT_NOT_FOUND", null));

  private static GraphHttpException error(Case c) {
    return new GraphHttpException(c.status(), c.graphCode());
  }

  @Test
  void create_and_rename_map_graph_errors() throws Exception {
    setup();
    List<Case> cases = new ArrayList<>(CASES);
    cases.add(new Case(400, "invalidRequest", 400, "SHAREPOINT_INVALID_NAME", INVALID));
    List<String> expected = new ArrayList<>();
    for (Case c : cases) {
      doThrow(error(c)).when(graphApiClient).createFolder(anyString(), anyString(), anyString());
      doThrow(error(c)).when(graphApiClient).renameItem(anyString(), anyString(), anyString());

      assertError(create(accountId, null, "n"), c.expected(), c.code(), c.message());
      assertError(rename(accountId, "I1", "n"), c.expected(), c.code(), c.message());

      // 404 는 업로드와 같이 감사하지 않는다
      if (c.status() != 404) {
        expected.add(FOLDER_CREATE + " FAILURE:" + c.code());
        expected.add(RENAME + " FAILURE:" + c.code());
      }
    }
    assertThat(auditSummaries()).containsExactlyElementsOf(expected);
    // 읽은 뒤 쓰기가 실패하면 옛 이름이 남고, 만들지 못한 폴더는 id 없이 요청 이름이 남는다
    assertThat(audits().get(0).meta().path("itemName").asString("")).isEqualTo("n");
    assertThat(audits().get(0).meta().has("itemId")).isFalse();
    assertThat(audits().get(1).meta().path("itemName").asString("")).isEqualTo("old.txt");
  }

  @Test
  void delete_maps_graph_errors() throws Exception {
    setup();
    List<String> expected = new ArrayList<>();
    for (Case c : CASES) {
      // 이름 겹침 문구는 삭제에 맞지 않아 아래에서 따로 본다
      if (c.status() == 409) {
        continue;
      }
      doThrow(error(c)).when(graphApiClient).deleteItem(anyString(), anyString());
      assertError(remove(accountId, "I1"), c.expected(), c.code(), c.message());
      if (c.status() != 404) {
        expected.add(DELETE + " FAILURE:" + c.code());
      }
    }
    // 삭제의 400·409 는 이름 문제가 아니다 — 바꾸지 않고 그대로 올리며 감사하지 않는다
    for (GraphHttpException raw :
        new GraphHttpException[] {
          new GraphHttpException(400, "invalidRequest"),
          new GraphHttpException(409, "conflict"),
          new GraphHttpException(409, "nameAlreadyExists")
        }) {
      doThrow(raw).when(graphApiClient).deleteItem(anyString(), anyString());
      MockHttpServletResponse res = remove(accountId, "I1");
      assertThat(res.getStatus()).isEqualTo(502);
      assertThat(json(res).path("errors").path("code").asString("")).isEmpty();
    }

    // 400 이어도 오류 코드가 잠김이면 잠김이다
    doThrow(new GraphHttpException(400, "resourceLocked"))
        .when(graphApiClient)
        .deleteItem(anyString(), anyString());
    assertError(remove(accountId, "I1"), 423, "SHAREPOINT_FILE_LOCKED", null);
    expected.add(DELETE + " FAILURE:SHAREPOINT_FILE_LOCKED");

    assertThat(auditSummaries()).containsExactlyElementsOf(expected);
  }

  @Test
  void unreadable_item_is_audited_by_id_only() throws Exception {
    setup();
    when(graphApiClient.getItem(anyString(), startsWith(ITEM + "?")))
        .thenThrow(new GraphHttpException(403, "accessDenied"));

    assertError(remove(accountId, "I1"), 403, "SHAREPOINT_EDIT_FORBIDDEN", FORBIDDEN);

    verifyNoWrites();
    assertThat(auditSummaries()).containsExactly(DELETE + " FAILURE:SHAREPOINT_EDIT_FORBIDDEN");
    JsonNode meta = audits().getFirst().meta();
    assertThat(meta.path("itemId").asString("")).isEqualTo("I1");
    assertThat(meta.has("itemName")).isFalse();
  }

  // ───── 결과를 모르는 실패 ─────

  /** 쓰기 요청을 보낸 뒤 Microsoft 에서 됐는지 알 수 없는 실패들. */
  private static final List<MailSyncException> UNKNOWN =
      List.of(
          new MailSyncException("Graph op 네트워크 오류: HttpTimeoutException"),
          new MailSyncException("Graph op 네트워크 오류: IOException"),
          new MailSyncException("Graph op 응답을 읽지 못함"),
          new GraphHttpException(500, "generalException"),
          new GraphHttpException(503),
          new GraphHttpException(504));

  /** 코드 없는 502 — 결과를 모른다는 것은 감사에만 남고 응답은 그대로다. */
  private static void assertPlain502(MockHttpServletResponse res) throws Exception {
    assertThat(res.getStatus()).isEqualTo(502);
    assertThat(json(res).path("errors").path("code").asString("")).isEmpty();
  }

  @Test
  void unknown_outcome_after_the_write_is_audited_once_and_response_is_unchanged()
      throws Exception {
    setup();
    String unknown = " FAILURE:SHAREPOINT_OUTCOME_UNKNOWN";
    List<String> expected = new ArrayList<>();
    for (MailSyncException e : UNKNOWN) {
      doThrow(e).when(graphApiClient).createFolder(anyString(), anyString(), anyString());
      doThrow(e).when(graphApiClient).renameItem(anyString(), anyString(), anyString());
      doThrow(e).when(graphApiClient).deleteItem(anyString(), anyString());

      assertPlain502(create(accountId, "P", "n"));
      assertPlain502(rename(accountId, "I1", "new.txt"));
      assertPlain502(remove(accountId, "I1"));

      expected.addAll(List.of(FOLDER_CREATE + unknown, RENAME + unknown, DELETE + unknown));
    }

    assertThat(auditSummaries()).containsExactlyElementsOf(expected);
    // 누가 무엇에 시도했는지 — 만들지 못했을 수 있는 폴더는 id 없이 부모와 요청 이름만 남는다
    JsonNode created = audits().get(0).meta();
    assertThat(created.path("parentItemId").asString("")).isEqualTo("P");
    assertThat(created.path("itemName").asString("")).isEqualTo("n");
    assertThat(created.has("itemId")).isFalse();
    JsonNode renamed = audits().get(1).meta();
    assertThat(renamed.path("itemName").asString("")).isEqualTo("old.txt");
    assertThat(renamed.path("newName").asString("")).isEqualTo("new.txt");
    JsonNode deleted = audits().get(2).meta();
    assertThat(deleted.path("itemId").asString("")).isEqualTo("I1");
    assertThat(deleted.path("itemName").asString("")).isEqualTo("old.txt");
  }

  /** 삭제는 이름을 정하지 않으므로 이름 관련 코드가 실린 5xx 도 이유를 아는 거절이 아니다. */
  @Test
  void naming_code_on_a_5xx_delete_is_audited_as_unknown() throws Exception {
    setup();
    doThrow(new GraphHttpException(500, "nameAlreadyExists"))
        .when(graphApiClient)
        .deleteItem(anyString(), anyString());

    assertPlain502(remove(accountId, "I1"));

    assertThat(auditSummaries()).containsExactly(DELETE + " FAILURE:SHAREPOINT_OUTCOME_UNKNOWN");
  }

  @Test
  void failure_before_the_write_is_not_audited_as_unknown() throws Exception {
    setup();
    for (MailSyncException e : UNKNOWN) {
      doThrow(e).when(graphApiClient).getItem(anyString(), startsWith(ITEM + "?"));

      assertPlain502(rename(accountId, "I1", "new.txt"));
      assertPlain502(remove(accountId, "I1"));
    }

    verifyNoWrites();
    assertThat(auditSummaries()).isEmpty();
  }

  /** 쓰기가 401 로 거절된 뒤의 재시도가 사전 조회에서 끝나면 아무것도 바뀌지 않았다 — 결과를 모르는 실패가 아니다. */
  @Test
  void prior_read_failure_on_the_401_retry_is_not_audited() throws Exception {
    setup();
    when(graphApiClient.getItem(anyString(), startsWith(ITEM + "?")))
        .thenReturn(item("I1", "old.txt"))
        .thenThrow(new GraphHttpException(503));
    doThrow(new GraphHttpException(401)).when(graphApiClient).deleteItem(anyString(), anyString());

    assertPlain502(remove(accountId, "I1"));

    verify(graphApiClient, times(1)).deleteItem(anyString(), anyString());
    assertThat(auditSummaries()).isEmpty();
  }

  // ───── 토큰·동의·계정 ─────

  @Test
  void retries_once_with_a_new_token_on_401() throws Exception {
    setup();
    when(graphApiClient.refreshWithScope(anyString(), anyString()))
        .thenReturn(token(TOKEN))
        .thenReturn(token("sp2"));
    doThrow(new GraphHttpException(401)).when(graphApiClient).deleteItem(TOKEN, ITEM);
    doNothing().when(graphApiClient).deleteItem("sp2", ITEM);

    assertThat(remove(accountId, "I1").getStatus()).isEqualTo(204);

    verify(graphApiClient).deleteItem("sp2", ITEM);
    assertThat(auditSummaries()).containsExactly(DELETE + " SUCCESS");
  }

  @Test
  void rename_retries_once_with_a_new_token_when_patch_is_401() throws Exception {
    setup();
    when(graphApiClient.refreshWithScope(anyString(), anyString()))
        .thenReturn(token(TOKEN))
        .thenReturn(token("sp2"));
    doThrow(new GraphHttpException(401)).when(graphApiClient).renameItem(TOKEN, ITEM, "new.txt");

    assertThat(rename(accountId, "I1", "new.txt").getStatus()).isEqualTo(200);

    verify(graphApiClient).renameItem("sp2", ITEM, "new.txt");
    assertThat(auditSummaries()).containsExactly(RENAME + " SUCCESS");
  }

  @Test
  void rename_is_forbidden_when_patch_is_401_twice() throws Exception {
    setup();
    doThrow(new GraphHttpException(401))
        .when(graphApiClient)
        .renameItem(anyString(), anyString(), anyString());

    assertError(rename(accountId, "I1", "new.txt"), 403, "SHAREPOINT_EDIT_FORBIDDEN", FORBIDDEN);

    verify(graphApiClient, times(2)).renameItem(TOKEN, ITEM, "new.txt");
    assertThat(auditSummaries()).containsExactly(RENAME + " FAILURE:SHAREPOINT_EDIT_FORBIDDEN");
  }

  @Test
  void second_401_is_forbidden() throws Exception {
    setup();
    doThrow(new GraphHttpException(401))
        .when(graphApiClient)
        .createFolder(anyString(), anyString(), anyString());
    when(graphApiClient.getItem(anyString(), startsWith(ITEM + "?")))
        .thenThrow(new GraphHttpException(401));

    assertError(create(accountId, null, "n"), 403, "SHAREPOINT_EDIT_FORBIDDEN", FORBIDDEN);
    assertError(rename(accountId, "I1", "n"), 403, "SHAREPOINT_EDIT_FORBIDDEN", FORBIDDEN);
    assertError(remove(accountId, "I1"), 403, "SHAREPOINT_EDIT_FORBIDDEN", FORBIDDEN);
  }

  @Test
  void missing_write_consent_is_409() throws Exception {
    setup();
    when(graphApiClient.refreshWithScope(
            anyString(), eq(M365GraphProperties.SHAREPOINT_WRITE_SCOPE)))
        .thenThrow(new AadTokenException(400, "invalid_grant", "consent_required", true));
    String message = "쓰기 권한이 아직 없습니다 — 관리자 동의 뒤 올리거나 정리할 수 있습니다";

    String code = "SHAREPOINT_WRITE_CONSENT_REQUIRED";
    assertError(create(accountId, null, "n"), 409, code, message);
    assertError(rename(accountId, "I1", "n"), 409, code, message);
    assertError(remove(accountId, "I1"), 409, code, message);

    verifyNoWrites();
    assertThat(auditSummaries())
        .containsExactly(
            FOLDER_CREATE + " FAILURE:" + code,
            RENAME + " FAILURE:" + code,
            DELETE + " FAILURE:" + code);
  }

  @Test
  void account_id_is_required() throws Exception {
    setup();

    assertThat(create(null, null, "n").getStatus()).isEqualTo(400);
    assertThat(rename(null, "I1", "n").getStatus()).isEqualTo(400);
    assertThat(remove(null, "I1").getStatus()).isEqualTo(400);

    verifyNoWrites();
  }

  @Test
  void other_users_account_is_404() throws Exception {
    setup();
    long others = account(TestFixtures.createHuman(dsl), "b@example.com");

    assertThat(create(others, null, "n").getStatus()).isEqualTo(404);
    assertThat(rename(others, "I1", "n").getStatus()).isEqualTo(404);
    assertThat(remove(others, "I1").getStatus()).isEqualTo(404);

    verifyNoWrites();
  }
}
