package com.workplace.drive.m365;

import static com.workplace.jooq.Tables.AUDIT_LOG;
import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.anyString;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.ArgumentMatchers.startsWith;
import static org.mockito.Mockito.doReturn;
import static org.mockito.Mockito.doThrow;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.verifyNoInteractions;
import static org.mockito.Mockito.when;
import static org.springframework.security.test.web.servlet.request.SecurityMockMvcRequestPostProcessors.authentication;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;

import com.workplace.drive.m365.dto.UploadConflict;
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
import org.junit.jupiter.api.extension.ExtendWith;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.system.CapturedOutput;
import org.springframework.boot.test.system.OutputCaptureExtension;
import org.springframework.http.MediaType;
import org.springframework.mock.web.MockHttpServletResponse;
import org.springframework.security.authentication.UsernamePasswordAuthenticationToken;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.request.MockHttpServletRequestBuilder;
import org.springframework.transaction.annotation.Transactional;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.json.JsonMapper;

/** SharePoint·OneDrive 항목 이동·복사 API(WP-3357) 통합 테스트 — Graph 는 목으로 두고 요청 모양·오류 변환·감사를 본다. */
@Transactional
@ExtendWith(OutputCaptureExtension.class)
class SharePointTransferIntegrationTest extends ExternalClientMockedTestBase {

  private static final JsonMapper JSON = JsonMapper.builder().build();
  private static final String DRIVE = "/api/v1/drive/m365/drives/d1";
  private static final String A = "a@example.com";
  private static final String TOKEN = "sp-" + A;
  private static final String ITEM = "/drives/d1/items/I1";
  private static final String TARGET = "/drives/d1/items/F9?";
  private static final String ROOT = "/drives/d1/root?";
  private static final String MOVE = "SHAREPOINT_ITEM_MOVE";

  private static final String COPY = "SHAREPOINT_ITEM_COPY";
  private static final String TARGET2 = "/drives/d2/items/F9?";
  private static final String ROOT2 = "/drives/d2/root?";
  private static final String MONITOR = "https://monitor.example.com/copy/SECRET-MONITOR";
  private static final String EXPIRED = "SHAREPOINT_COPY_EXPIRED";
  private static final String EXPIRED_MESSAGE = "복사 결과를 더 확인할 수 없습니다";

  private static final String FORBIDDEN = "이 폴더를 바꿀 권한이 없습니다";
  private static final String INVALID_TARGET = "이 위치로는 옮기거나 복사할 수 없습니다";

  @Autowired MockMvc mvc;
  @Autowired DSLContext dsl;
  @Autowired EmailAccountRepository accounts;
  @Autowired EncryptionService encryption;
  @Autowired GraphApiClient graphApiClient;
  @Autowired SharePointCopyTokens copyTokens;
  @Autowired SharePointUploadTokens uploadTokens;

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

  /** 사용자 + 계정 + 쓰기 동의 + 옮길 항목(I1)·옮길 곳(F9, 루트) 조회와 이동 스텁. */
  private void setup() {
    user = TestFixtures.createHuman(dsl);
    accountId = account(user, A);
    when(graphApiClient.refreshWithScope(anyString(), anyString())).thenReturn(token(TOKEN));
    stubGet(ITEM + "?", "{\"id\":\"I1\",\"name\":\"a.txt\",\"file\":{}}");
    stubGet(TARGET, "{\"id\":\"F9\",\"name\":\"보관\",\"folder\":{}}");
    stubGet(ROOT, "{\"id\":\"ROOT1\",\"name\":\"root\",\"root\":{},\"folder\":{}}");
    when(graphApiClient.moveItem(anyString(), anyString(), anyString()))
        .thenReturn(JSON.readTree("{\"id\":\"I1\",\"name\":\"a.txt\",\"file\":{}}"));
  }

  private void stubGet(String prefix, String body) {
    when(graphApiClient.getItem(anyString(), startsWith(prefix))).thenReturn(JSON.readTree(body));
  }

  private MockHttpServletResponse move(Long account, String itemId, String targetItemId)
      throws Exception {
    var body = JSON.createObjectNode();
    if (account != null) {
      body.put("accountId", account);
    }
    if (targetItemId != null) {
      body.put("targetItemId", targetItemId);
    }
    MockHttpServletResponse res =
        mvc.perform(
                post(DRIVE + "/items/" + itemId + "/move")
                    .contentType(MediaType.APPLICATION_JSON)
                    .content(body.toString())
                    .with(
                        authentication(
                            new UsernamePasswordAuthenticationToken(user, null, List.of()))))
            .andReturn()
            .getResponse();
    assertThat(res.getContentAsString(StandardCharsets.UTF_8)).doesNotContain(TOKEN);
    return res;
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

  /** 코드 없는 502. */
  private static void assertPlain502(MockHttpServletResponse res) throws Exception {
    assertThat(res.getStatus()).isEqualTo(502);
    assertThat(json(res).path("errors").path("code").asString("")).isEmpty();
  }

  /** 감사 한 건 — 「행위 결과[:코드]」·설명·메타데이터. */
  private record Audit(String summary, String description, JsonNode meta) {}

  private List<Audit> audits() {
    return audits(MOVE);
  }

  private List<Audit> audits(String action) {
    return dsl.selectFrom(AUDIT_LOG)
        .where(AUDIT_LOG.USER_ID.eq(user))
        .and(AUDIT_LOG.ACTION_TYPE.eq(action))
        .orderBy(AUDIT_LOG.ID)
        .fetch(
            r -> {
              assertThat(r.getResource()).isEqualTo("drive");
              assertThat(r.getResourceId()).isEqualTo("d1");
              assertThat(r.getMetadata().data()).doesNotContain(TOKEN);
              assertThat(r.getDescription()).doesNotContain(TOKEN);
              assertThat(r.getMetadata().data()).doesNotContain("SECRET-MONITOR");
              String error = r.getErrorMessage() == null ? "" : ":" + r.getErrorMessage();
              return new Audit(
                  r.getActionType() + " " + r.getResult() + error,
                  r.getDescription(),
                  JSON.readTree(r.getMetadata().data()));
            });
  }

  private List<String> auditSummaries() {
    return audits().stream().map(Audit::summary).toList();
  }

  private void verifyNoMove() {
    verify(graphApiClient, never()).moveItem(anyString(), anyString(), anyString());
  }

  @Test
  void move_toFolder() throws Exception {
    setup();

    MockHttpServletResponse res = move(accountId, "I1", "F9");

    assertThat(res.getStatus()).isEqualTo(200);
    assertThat(json(res).path("id").asString("")).isEqualTo("I1");
    verify(graphApiClient).moveItem(TOKEN, ITEM, "F9");
    assertThat(auditSummaries()).containsExactly(MOVE + " SUCCESS");
    Audit audit = audits().getFirst();
    assertThat(audit.description()).isEqualTo("SharePoint 이동: a.txt");
    assertThat(audit.meta().path("accountId").asLong(0)).isEqualTo(accountId);
    assertThat(audit.meta().path("driveId").asString("")).isEqualTo("d1");
    assertThat(audit.meta().path("itemId").asString("")).isEqualTo("I1");
    assertThat(audit.meta().path("itemName").asString("")).isEqualTo("a.txt");
    assertThat(audit.meta().path("targetItemId").asString("")).isEqualTo("F9");
  }

  @Test
  void move_toRoot_sendsRealRootId() throws Exception {
    setup();

    assertThat(move(accountId, "I1", null).getStatus()).isEqualTo(200);

    verify(graphApiClient).getItem(eq(TOKEN), startsWith(ROOT));
    verify(graphApiClient).moveItem(TOKEN, ITEM, "ROOT1");
    assertThat(audits().getFirst().meta().path("targetItemId").asString("")).isEqualTo("ROOT1");
  }

  @Test
  void move_nameConflict() throws Exception {
    setup();
    doThrow(new GraphHttpException(409, "nameAlreadyExists"))
        .when(graphApiClient)
        .moveItem(anyString(), anyString(), anyString());

    assertError(
        move(accountId, "I1", "F9"), 409, "SHAREPOINT_NAME_CONFLICT", "같은 이름의 파일이나 폴더가 있습니다");

    assertThat(auditSummaries()).containsExactly(MOVE + " FAILURE:SHAREPOINT_NAME_CONFLICT");
  }

  @Test
  void move_badRequest() throws Exception {
    setup();
    doThrow(new GraphHttpException(400, "invalidRequest"))
        .when(graphApiClient)
        .moveItem(anyString(), anyString(), anyString());

    assertError(move(accountId, "I1", "F9"), 400, "SHAREPOINT_INVALID_TARGET", INVALID_TARGET);

    assertThat(auditSummaries()).containsExactly(MOVE + " FAILURE:SHAREPOINT_INVALID_TARGET");
  }

  /** 옮길 곳을 읽다 난 오류는 이동 요청의 오류가 아니다 — 400 을 잘못된 위치로, 5xx 를 결과 모름으로 바꾸지 않는다. */
  @Test
  void move_targetReadFailure_isNotMapped() throws Exception {
    setup();
    for (GraphHttpException e :
        new GraphHttpException[] {
          new GraphHttpException(400, "invalidRequest"), new GraphHttpException(503)
        }) {
      doThrow(e).when(graphApiClient).getItem(anyString(), startsWith(TARGET));

      assertPlain502(move(accountId, "I1", "F9"));
    }

    verifyNoMove();
    assertThat(auditSummaries()).isEmpty();
  }

  @Test
  void move_targetIsFile() throws Exception {
    setup();
    stubGet(TARGET, "{\"id\":\"F9\",\"name\":\"b.txt\",\"file\":{}}");

    assertError(move(accountId, "I1", "F9"), 400, "SHAREPOINT_INVALID_TARGET", INVALID_TARGET);

    verifyNoMove();
    assertThat(auditSummaries()).containsExactly(MOVE + " FAILURE:SHAREPOINT_INVALID_TARGET");
  }

  @Test
  void move_root_isForbidden() throws Exception {
    setup();
    stubGet("/drives/d1/items/R?", "{\"id\":\"R\",\"name\":\"root\",\"root\":{},\"folder\":{}}");

    assertError(move(accountId, "R", "F9"), 403, "SHAREPOINT_EDIT_FORBIDDEN", FORBIDDEN);

    verifyNoMove();
    assertThat(auditSummaries()).containsExactly(MOVE + " FAILURE:SHAREPOINT_EDIT_FORBIDDEN");
  }

  @Test
  void move_forbidden_locked_missing() throws Exception {
    setup();
    record Case(int status, String graphCode, String code) {}
    List<String> expected = new ArrayList<>();
    for (Case c :
        List.of(
            new Case(403, "accessDenied", "SHAREPOINT_EDIT_FORBIDDEN"),
            new Case(423, "resourceLocked", "SHAREPOINT_FILE_LOCKED"),
            new Case(404, "itemNotFound", "SHAREPOINT_NOT_FOUND"))) {
      doThrow(new GraphHttpException(c.status(), c.graphCode()))
          .when(graphApiClient)
          .moveItem(anyString(), anyString(), anyString());

      assertError(move(accountId, "I1", "F9"), c.status(), c.code(), null);
      // 404 는 다른 정리 작업과 같이 감사하지 않는다
      if (c.status() != 404) {
        expected.add(MOVE + " FAILURE:" + c.code());
      }
    }
    assertThat(auditSummaries()).containsExactlyElementsOf(expected);
  }

  @Test
  void move_withoutWriteConsent() throws Exception {
    setup();
    when(graphApiClient.refreshWithScope(
            anyString(), eq(M365GraphProperties.SHAREPOINT_WRITE_SCOPE)))
        .thenThrow(new AadTokenException(400, "invalid_grant", "consent_required", true));
    String code = "SHAREPOINT_WRITE_CONSENT_REQUIRED";

    assertError(move(accountId, "I1", "F9"), 409, code, null);

    verifyNoMove();
    assertThat(auditSummaries()).containsExactly(MOVE + " FAILURE:" + code);
  }

  @Test
  void move_othersAccount_404() throws Exception {
    setup();
    long others = account(TestFixtures.createHuman(dsl), "b@example.com");

    assertThat(move(others, "I1", "F9").getStatus()).isEqualTo(404);
    assertThat(move(null, "I1", "F9").getStatus()).isEqualTo(400);

    verifyNoInteractions(graphApiClient);
  }

  @Test
  void move_unknownOutcome() throws Exception {
    setup();
    String unknown = MOVE + " FAILURE:SHAREPOINT_OUTCOME_UNKNOWN";
    for (MailSyncException e :
        new MailSyncException[] {
          new GraphHttpException(503), new MailSyncException("Graph moveItem 네트워크 오류: IOException")
        }) {
      doThrow(e).when(graphApiClient).moveItem(anyString(), anyString(), anyString());

      assertPlain502(move(accountId, "I1", "F9"));
    }

    assertThat(auditSummaries()).containsExactly(unknown, unknown);
  }

  @Test
  void move_401_retriesWithNewToken() throws Exception {
    setup();
    when(graphApiClient.refreshWithScope(anyString(), anyString()))
        .thenReturn(token(TOKEN))
        .thenReturn(token("sp2"));
    doThrow(new GraphHttpException(401)).when(graphApiClient).moveItem(TOKEN, ITEM, "F9");

    assertThat(move(accountId, "I1", "F9").getStatus()).isEqualTo(200);

    verify(graphApiClient).moveItem("sp2", ITEM, "F9");
    assertThat(auditSummaries()).containsExactly(MOVE + " SUCCESS");
  }

  // ───── 복사 ─────

  /** 이동의 준비 + 대상 라이브러리(d2) 조회와 복사 접수 스텁. */
  private void setupCopy() {
    setup();
    stubGet(TARGET2, "{\"id\":\"F9\",\"name\":\"보관\",\"folder\":{}}");
    stubGet(ROOT2, "{\"id\":\"ROOT2\",\"name\":\"root\",\"root\":{},\"folder\":{}}");
    when(graphApiClient.copyItem(anyString(), anyString(), anyString(), anyString()))
        .thenReturn(new GraphApiClient.CopyMonitor(MONITOR));
  }

  private MockHttpServletResponse perform(MockHttpServletRequestBuilder request) throws Exception {
    MockHttpServletResponse res =
        mvc.perform(
                request.with(
                    authentication(new UsernamePasswordAuthenticationToken(user, null, List.of()))))
            .andReturn()
            .getResponse();
    assertThat(res.getContentAsString(StandardCharsets.UTF_8))
        .doesNotContain(TOKEN)
        .doesNotContain("SECRET-MONITOR");
    return res;
  }

  private MockHttpServletResponse copy(
      long account, String itemId, String targetDriveId, String targetItemId) throws Exception {
    var body = JSON.createObjectNode();
    body.put("accountId", account);
    if (targetDriveId != null) {
      body.put("targetDriveId", targetDriveId);
    }
    if (targetItemId != null) {
      body.put("targetItemId", targetItemId);
    }
    return perform(
        post(DRIVE + "/items/" + itemId + "/copy")
            .contentType(MediaType.APPLICATION_JSON)
            .content(body.toString()));
  }

  private MockHttpServletResponse status(String copyToken) throws Exception {
    var request = get("/api/v1/drive/m365/copies/current");
    if (copyToken != null) {
      request.header("X-Copy-Token", copyToken);
    }
    return perform(request);
  }

  /** 복사를 접수하고 확인 토큰을 받는다. */
  private String startCopy() throws Exception {
    setupCopy();
    return json(copy(accountId, "I1", "d2", "F9")).path("token").asString("");
  }

  private void stubStatus(GraphApiClient.CopyStatus.State state, String errorCode) {
    doReturn(new GraphApiClient.CopyStatus(state, errorCode))
        .when(graphApiClient)
        .copyStatus(MONITOR);
  }

  private void verifyNoCopy() {
    verify(graphApiClient, never()).copyItem(anyString(), anyString(), anyString(), anyString());
  }

  private List<String> copyAudits() {
    return audits(COPY).stream().map(Audit::summary).toList();
  }

  @Test
  void copy_toOtherLibrary() throws Exception {
    setupCopy();

    MockHttpServletResponse res = copy(accountId, "I1", "d2", "F9");

    assertThat(res.getStatus()).isEqualTo(202);
    assertThat(json(res).propertyNames()).containsExactly("token");
    assertThat(json(res).path("token").asString("")).isNotBlank();
    verify(graphApiClient).copyItem(TOKEN, ITEM, "d2", "F9");
    assertThat(copyAudits()).containsExactly(COPY + " SUCCESS");
    Audit audit = audits(COPY).getFirst();
    assertThat(audit.description()).isEqualTo("SharePoint 복사: a.txt");
    assertThat(audit.meta().path("accountId").asLong(0)).isEqualTo(accountId);
    assertThat(audit.meta().path("driveId").asString("")).isEqualTo("d1");
    assertThat(audit.meta().path("itemId").asString("")).isEqualTo("I1");
    assertThat(audit.meta().path("itemName").asString("")).isEqualTo("a.txt");
    assertThat(audit.meta().path("targetDriveId").asString("")).isEqualTo("d2");
    assertThat(audit.meta().path("targetItemId").asString("")).isEqualTo("F9");
  }

  @Test
  void copy_toRootOfOneDrive_sendsRealRootId() throws Exception {
    setupCopy();

    assertThat(copy(accountId, "I1", "d2", null).getStatus()).isEqualTo(202);

    verify(graphApiClient).copyItem(TOKEN, ITEM, "d2", "ROOT2");
    assertThat(audits(COPY).getFirst().meta().path("targetItemId").asString("")).isEqualTo("ROOT2");
  }

  @Test
  void copy_forbiddenTarget() throws Exception {
    setupCopy();
    String code = "SHAREPOINT_EDIT_FORBIDDEN";
    doThrow(new GraphHttpException(403, "accessDenied"))
        .when(graphApiClient)
        .getItem(anyString(), startsWith(TARGET2));

    assertError(copy(accountId, "I1", "d2", "F9"), 403, code, FORBIDDEN);
    verifyNoCopy();

    stubGet(ROOT2, "{\"id\":\"ROOT2\",\"name\":\"root\",\"root\":{},\"folder\":{}}");
    doThrow(new GraphHttpException(403, "accessDenied"))
        .when(graphApiClient)
        .copyItem(anyString(), anyString(), anyString(), anyString());

    assertError(copy(accountId, "I1", "d2", null), 403, code, FORBIDDEN);
    assertThat(copyAudits()).containsExactly(COPY + " FAILURE:" + code, COPY + " FAILURE:" + code);
  }

  @Test
  void copy_libraryRoot_isForbidden() throws Exception {
    setupCopy();
    stubGet("/drives/d1/items/R?", "{\"id\":\"R\",\"name\":\"root\",\"root\":{},\"folder\":{}}");

    assertError(copy(accountId, "R", "d2", "F9"), 403, "SHAREPOINT_EDIT_FORBIDDEN", FORBIDDEN);

    verifyNoCopy();
  }

  @Test
  void copy_targetIsFile() throws Exception {
    setupCopy();
    stubGet(TARGET2, "{\"id\":\"F9\",\"name\":\"b.txt\",\"file\":{}}");

    assertError(
        copy(accountId, "I1", "d2", "F9"), 400, "SHAREPOINT_INVALID_TARGET", INVALID_TARGET);

    verifyNoCopy();
    assertThat(copyAudits()).containsExactly(COPY + " FAILURE:SHAREPOINT_INVALID_TARGET");
  }

  @Test
  void copy_withoutWriteConsent() throws Exception {
    setupCopy();
    when(graphApiClient.refreshWithScope(
            anyString(), eq(M365GraphProperties.SHAREPOINT_WRITE_SCOPE)))
        .thenThrow(new AadTokenException(400, "invalid_grant", "consent_required", true));
    String code = "SHAREPOINT_WRITE_CONSENT_REQUIRED";

    assertError(copy(accountId, "I1", "d2", "F9"), 409, code, null);

    verifyNoCopy();
    assertThat(copyAudits()).containsExactly(COPY + " FAILURE:" + code);
  }

  @Test
  void copy_othersAccount_404() throws Exception {
    setupCopy();
    long others = account(TestFixtures.createHuman(dsl), "b@example.com");

    assertThat(copy(others, "I1", "d2", "F9").getStatus()).isEqualTo(404);
    assertThat(copy(accountId, "I1", null, "F9").getStatus()).isEqualTo(400);

    verifyNoInteractions(graphApiClient);
  }

  @Test
  void copy_unknownOutcome() throws Exception {
    setupCopy();
    String unknown = COPY + " FAILURE:SHAREPOINT_OUTCOME_UNKNOWN";
    for (MailSyncException e :
        new MailSyncException[] {
          new GraphHttpException(503), new MailSyncException("Graph copyItem 응답에 확인 주소가 없음")
        }) {
      doThrow(e).when(graphApiClient).copyItem(anyString(), anyString(), anyString(), anyString());

      assertPlain502(copy(accountId, "I1", "d2", "F9"));
    }

    assertThat(copyAudits()).containsExactly(unknown, unknown);
  }

  @Test
  void copy_401_retriesWithNewToken() throws Exception {
    setupCopy();
    when(graphApiClient.refreshWithScope(anyString(), anyString()))
        .thenReturn(token(TOKEN))
        .thenReturn(token("sp2"));
    doThrow(new GraphHttpException(401)).when(graphApiClient).copyItem(TOKEN, ITEM, "d2", "F9");

    assertThat(copy(accountId, "I1", "d2", "F9").getStatus()).isEqualTo(202);

    verify(graphApiClient).copyItem("sp2", ITEM, "d2", "F9");
    assertThat(copyAudits()).containsExactly(COPY + " SUCCESS");
  }

  @Test
  void status_inProgress_completed_failed() throws Exception {
    String copyToken = startCopy();

    stubStatus(GraphApiClient.CopyStatus.State.RUNNING, null);
    MockHttpServletResponse res = status(copyToken);
    assertThat(res.getStatus()).isEqualTo(200);
    assertThat(json(res)).isEqualTo(JSON.readTree("{\"status\":\"IN_PROGRESS\"}"));

    stubStatus(GraphApiClient.CopyStatus.State.DONE, null);
    assertThat(json(status(copyToken))).isEqualTo(JSON.readTree("{\"status\":\"COMPLETED\"}"));
    assertThat(copyAudits()).containsExactly(COPY + " SUCCESS");

    record Case(String graphCode, String code, String message) {}
    List<String> expected = new ArrayList<>(List.of(COPY + " SUCCESS"));
    for (Case c :
        List.of(
            new Case("accessDenied", "SHAREPOINT_EDIT_FORBIDDEN", FORBIDDEN),
            new Case("itemNotFound", "SHAREPOINT_NOT_FOUND", "SharePoint 항목을 찾을 수 없습니다"),
            new Case("nameAlreadyExists", "SHAREPOINT_NAME_CONFLICT", "같은 이름의 파일이나 폴더가 있습니다"),
            new Case("resourceLocked", "SHAREPOINT_FILE_LOCKED", "다른 사람이 편집 중인 파일입니다"),
            new Case(
                "quotaLimitReached", "SHAREPOINT_QUOTA_EXCEEDED", "Microsoft 365 저장 공간이 부족합니다"),
            new Case("somethingElse", "SHAREPOINT_COPY_FAILED", "복사하지 못했습니다"),
            new Case(null, "SHAREPOINT_COPY_FAILED", "복사하지 못했습니다"))) {
      stubStatus(GraphApiClient.CopyStatus.State.FAILED, c.graphCode());

      res = status(copyToken);

      assertThat(res.getStatus()).isEqualTo(200);
      assertThat(json(res).path("status").asString("")).isEqualTo("FAILED");
      assertThat(json(res).path("code").asString("")).isEqualTo(c.code());
      assertThat(json(res).path("message").asString("")).isEqualTo(c.message());
      expected.add(COPY + " FAILURE:" + c.code());
    }
    assertThat(copyAudits()).containsExactlyElementsOf(expected);
    Audit failure = audits(COPY).getLast();
    assertThat(failure.description()).isEqualTo("SharePoint 복사 실패: a.txt");
    assertThat(failure.meta().path("accountId").asLong(0)).isEqualTo(accountId);
    assertThat(failure.meta().path("driveId").asString("")).isEqualTo("d1");
    assertThat(failure.meta().path("targetDriveId").asString("")).isEqualTo("d2");
    assertThat(failure.meta().path("targetItemId").asString("")).isEqualTo("F9");
  }

  private SharePointCopyTokens.Copy copyOf(long userId, OffsetDateTime expiresAt) {
    return new SharePointCopyTokens.Copy(
        userId, accountId, "d1", "I1", "a.txt", "d2", "F9", MONITOR, expiresAt);
  }

  private String uploadToken() {
    return uploadTokens.encode(
        new SharePointUploadTokens.Upload(
            user,
            accountId,
            "d1",
            null,
            "a.txt",
            1,
            UploadConflict.FAIL,
            "https://upload.example.com/u",
            OffsetDateTime.now().plusHours(1)));
  }

  @Test
  void status_badTokens_404() throws Exception {
    String copyToken = startCopy();
    OffsetDateTime later = OffsetDateTime.now().plusHours(1);

    for (String bad :
        new String[] {
          null,
          copyToken.substring(0, copyToken.length() - 4) + "AAAA",
          copyTokens.encode(copyOf(user + 1, later)),
          copyTokens.encode(copyOf(user, OffsetDateTime.now().minusSeconds(1))),
          uploadToken()
        }) {
      assertError(status(bad), 404, EXPIRED, EXPIRED_MESSAGE);
    }

    verify(graphApiClient, never()).copyStatus(anyString());
  }

  /** 확인 주소가 사라졌거나 거절되면 더 확인할 수 없다. */
  @Test
  void status_monitorGone_404() throws Exception {
    String copyToken = startCopy();
    for (int gone : new int[] {404, 410, 401, 403, 400}) {
      doThrow(new GraphHttpException(gone)).when(graphApiClient).copyStatus(MONITOR);

      assertError(status(copyToken), 404, EXPIRED, EXPIRED_MESSAGE);
    }
    assertThat(copyAudits()).containsExactly(COPY + " SUCCESS");
  }

  @Test
  void copy_token_lives_2_hours() throws Exception {
    OffsetDateTime before = OffsetDateTime.now();
    String copyToken = startCopy();

    assertThat(copyTokens.decode(copyToken, user).expiresAt())
        .isBetween(before.plusHours(2), OffsetDateTime.now().plusHours(2));
  }

  @Test
  void status_transientError_is5xx() throws Exception {
    String copyToken = startCopy();
    for (MailSyncException e :
        new MailSyncException[] {
          new GraphHttpException(503),
          new GraphHttpException(429),
          new GraphHttpException(408),
          new MailSyncException("Graph copyStatus 네트워크 오류: IOException")
        }) {
      doThrow(e).when(graphApiClient).copyStatus(MONITOR);

      assertPlain502(status(copyToken));
    }
    assertThat(copyAudits()).containsExactly(COPY + " SUCCESS");
  }

  @Test
  void copyToken_isNotAnUploadToken() throws Exception {
    String copyToken = startCopy();

    MockHttpServletResponse res =
        perform(
            get("/api/v1/drive/m365/upload-sessions/current").header("X-Upload-Token", copyToken));

    assertError(res, 404, "SHAREPOINT_UPLOAD_EXPIRED", null);
  }

  @Test
  void monitorUrl_neverLogged(CapturedOutput output) throws Exception {
    String copyToken = startCopy();
    stubStatus(GraphApiClient.CopyStatus.State.FAILED, "accessDenied");
    status(copyToken);
    doThrow(new GraphHttpException(503)).when(graphApiClient).copyStatus(MONITOR);
    status(copyToken);
    doThrow(new GraphHttpException(404)).when(graphApiClient).copyStatus(MONITOR);
    status(copyToken);

    assertThat(output.getAll()).doesNotContain("SECRET-MONITOR");
    assertThat(copyTokens.decode(copyToken, user).toString()).doesNotContain("SECRET-MONITOR");
  }
}
