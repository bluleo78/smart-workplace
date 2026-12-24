package com.workplace.drive.m365;

import static com.workplace.jooq.Tables.AUDIT_LOG;
import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyList;
import static org.mockito.ArgumentMatchers.anyLong;
import static org.mockito.ArgumentMatchers.anyString;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.ArgumentMatchers.startsWith;
import static org.mockito.Mockito.doThrow;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;
import static org.springframework.security.test.web.servlet.request.SecurityMockMvcRequestPostProcessors.authentication;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.delete;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.put;

import com.workplace.global.security.EncryptionService;
import com.workplace.mail.config.M365GraphProperties;
import com.workplace.mail.exception.AadTokenException;
import com.workplace.mail.exception.GraphHttpException;
import com.workplace.mail.outbound.GraphApiClient;
import com.workplace.mail.repository.EmailAccountRepository;
import com.workplace.support.ExternalClientMockedTestBase;
import com.workplace.support.TestFixtures;
import java.nio.charset.StandardCharsets;
import java.time.OffsetDateTime;
import java.util.ArrayList;
import java.util.List;
import java.util.stream.Collectors;
import java.util.stream.IntStream;
import org.jooq.DSLContext;
import org.junit.jupiter.api.Test;
import org.mockito.ArgumentCaptor;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.http.MediaType;
import org.springframework.mock.web.MockHttpServletResponse;
import org.springframework.security.authentication.UsernamePasswordAuthenticationToken;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.request.MockHttpServletRequestBuilder;
import org.springframework.transaction.annotation.Transactional;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.json.JsonMapper;

/** WP-3310 SharePoint 라이브러리 업로드 API 통합 테스트. GraphApiClient 는 목이고 토큰 서비스·암호화·감사는 실제 빈이다. */
@Transactional
class SharePointUploadIntegrationTest extends ExternalClientMockedTestBase {

  private static final JsonMapper JSON = JsonMapper.builder().build();
  private static final String BASE = "/api/v1/drive/m365";
  private static final String CURRENT = BASE + "/upload-sessions/current";
  private static final String A = "a@example.com";
  private static final String URL = "https://sp.example/upload?tempauth=SECRET-UPLOAD";
  private static final int CHUNK = 327680;

  @Autowired MockMvc mvc;
  @Autowired DSLContext dsl;
  @Autowired EmailAccountRepository accounts;
  @Autowired EncryptionService encryption;
  @Autowired GraphApiClient graphApiClient;
  @Autowired SharePointUploadTokens uploadTokens;

  private long user;
  private long accountId;

  /** 받은 응답 본문 전부 — 업로드 주소가 새지 않는지 한 번에 본다. */
  private final List<String> bodies = new ArrayList<>();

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

  /** 사용자 + 계정 + 읽기·쓰기 동의 + 업로드 세션 스텁. */
  private void setup() {
    user = TestFixtures.createHuman(dsl);
    accountId = account(user, A);
    when(graphApiClient.refreshWithScope(eq("refresh-" + A), anyString()))
        .thenReturn(new GraphApiClient.TokenResponse("sp-" + A, "rotated", 3600, null));
    when(graphApiClient.createUploadSession(eq("sp-" + A), anyString(), anyString()))
        .thenReturn(new GraphApiClient.UploadSession(URL));
  }

  private MockHttpServletResponse call(long userId, MockHttpServletRequestBuilder req)
      throws Exception {
    MockHttpServletResponse res =
        mvc.perform(req.with(authentication(as(userId)))).andReturn().getResponse();
    bodies.add(res.getContentAsString(StandardCharsets.UTF_8));
    return res;
  }

  private MockHttpServletResponse call(MockHttpServletRequestBuilder req) throws Exception {
    return call(user, req);
  }

  private static JsonNode json(MockHttpServletResponse res) throws Exception {
    return JSON.readTree(res.getContentAsString(StandardCharsets.UTF_8));
  }

  private static MockHttpServletRequestBuilder jsonPost(String url, String body) {
    return post(url).contentType(MediaType.APPLICATION_JSON).content(body);
  }

  private String sessionBody(String fileName, long size, String conflict) {
    return "{\"accountId\":"
        + accountId
        + ",\"itemId\":\"P\",\"fileName\":"
        + JSON.writeValueAsString(fileName)
        + ",\"size\":"
        + size
        + ",\"conflict\":\""
        + conflict
        + "\"}";
  }

  private MockHttpServletResponse start(String fileName, long size, String conflict)
      throws Exception {
    return call(
        jsonPost(BASE + "/drives/d1/upload-sessions", sessionBody(fileName, size, conflict)));
  }

  private String startToken(long size) throws Exception {
    MockHttpServletResponse res = start("a.txt", size, "FAIL");
    assertThat(res.getStatus()).isEqualTo(201);
    return json(res).path("token").asString("");
  }

  private MockHttpServletRequestBuilder chunk(String token, long offset, int length) {
    return put(CURRENT + "/chunks?offset=" + offset)
        .header("X-Upload-Token", token)
        .contentType(MediaType.APPLICATION_OCTET_STREAM)
        .content(new byte[length]);
  }

  private static MockHttpServletRequestBuilder complete(String token) {
    return post(CURRENT + "/complete").header("X-Upload-Token", token);
  }

  private static JsonNode driveItem(String name) {
    return JSON.readTree(
        "{\"id\":\"I1\",\"name\":"
            + JSON.writeValueAsString(name)
            + ",\"size\":1,\"file\":{\"mimeType\":\"text/plain\"}}");
  }

  private static void assertError(
      MockHttpServletResponse res, int status, String code, String message) throws Exception {
    assertThat(res.getStatus()).isEqualTo(status);
    assertThat(json(res).path("errors").path("code").asString("")).isEqualTo(code);
    if (message != null) {
      assertThat(json(res).path("message").asString("")).isEqualTo(message);
    }
  }

  private static void assertExpired(MockHttpServletResponse res) throws Exception {
    assertError(res, 404, "SHAREPOINT_UPLOAD_EXPIRED", "업로드 시간이 지났습니다 — 다시 시도하면 처음부터 올립니다");
  }

  /** 업로드 감사 기록 — (result, errorMessage) 순서대로. */
  private List<String> audits() {
    return dsl.selectFrom(AUDIT_LOG)
        .where(AUDIT_LOG.ACTION_TYPE.eq("SHAREPOINT_FILE_UPLOAD"))
        .and(AUDIT_LOG.USER_ID.eq(user))
        .orderBy(AUDIT_LOG.ID)
        .fetch(
            r -> {
              assertThat(r.getResource()).isEqualTo("drive");
              assertThat(r.getResourceId()).isEqualTo("d1");
              assertThat(r.getMetadata().data()).doesNotContain("SECRET-UPLOAD");
              return r.getErrorMessage() == null
                  ? r.getResult()
                  : r.getResult() + ":" + r.getErrorMessage();
            });
  }

  private void verifyNoUploadCalls() {
    verify(graphApiClient, never()).putUploadChunk(anyString(), any(), anyLong(), anyLong());
    verify(graphApiClient, never()).uploadStatus(anyString());
    verify(graphApiClient, never()).completeUpload(anyString());
    verify(graphApiClient, never()).cancelUpload(anyString());
  }

  @Test
  void uploads_in_two_chunks_then_completes() throws Exception {
    setup();
    long size = CHUNK + 5;
    MockHttpServletResponse started = start("a.txt", size, "FAIL");
    assertThat(started.getStatus()).isEqualTo(201);
    assertThat(json(started).path("chunkSize").asLong(0)).isEqualTo(10485760L);
    assertThat(json(started).path("receivedBytes").asLong(-1)).isZero();
    assertThat(json(started).path("size").asLong(0)).isEqualTo(size);
    String token = json(started).path("token").asString("");
    verify(graphApiClient)
        .createUploadSession("sp-" + A, "/drives/d1/items/P:/a.txt:/createUploadSession", "fail");

    when(graphApiClient.uploadStatus(URL)).thenReturn(new GraphApiClient.UploadProgress(0L, null));
    MockHttpServletResponse status = call(get(CURRENT).header("X-Upload-Token", token));
    assertThat(status.getStatus()).isEqualTo(200);
    assertThat(json(status).path("token").asString("")).isEqualTo(token);
    assertThat(json(status).path("size").asLong(0)).isEqualTo(size);

    when(graphApiClient.putUploadChunk(eq(URL), any(), eq(0L), eq(size)))
        .thenReturn(new GraphApiClient.UploadProgress((long) CHUNK, null));
    when(graphApiClient.putUploadChunk(eq(URL), any(), eq((long) CHUNK), eq(size)))
        .thenReturn(new GraphApiClient.UploadProgress(null, null));
    MockHttpServletResponse first = call(chunk(token, 0, CHUNK));
    assertThat(first.getStatus()).isEqualTo(200);
    assertThat(json(first).path("receivedBytes").asLong(0)).isEqualTo(CHUNK);
    assertThat(json(first).has("item")).isFalse();
    MockHttpServletResponse last = call(chunk(token, CHUNK, 5));
    assertThat(json(last).path("receivedBytes").asLong(0)).isEqualTo(size);
    assertThat(audits()).isEmpty();

    when(graphApiClient.completeUpload(URL)).thenReturn(driveItem("a.txt"));
    MockHttpServletResponse done = call(complete(token));
    assertThat(done.getStatus()).isEqualTo(201);
    assertThat(json(done).path("id").asString("")).isEqualTo("I1");
    assertThat(json(done).path("name").asString("")).isEqualTo("a.txt");
    assertThat(audits()).containsExactly("SUCCESS");
    assertThat(
            dsl.selectFrom(AUDIT_LOG)
                .where(AUDIT_LOG.USER_ID.eq(user))
                .fetchOne()
                .getMetadata()
                .data())
        .contains("\"accountId\"", "\"driveId\"", "\"folderId\"", "a.txt", "\"sizeBytes\"", "FAIL");
    assertThat(successMeta().path("itemId").asString("")).isEqualTo("I1");
    assertThat(successMeta().path("itemName").asString("")).isEqualTo("a.txt");
    // 업로드 주소는 어떤 응답에도 없다
    assertThat(bodies).noneMatch(b -> b.contains("SECRET-UPLOAD"));
  }

  @Test
  void last_chunk_with_item_finishes_upload() throws Exception {
    setup();
    String token = startToken(5);
    when(graphApiClient.putUploadChunk(eq(URL), any(), eq(0L), eq(5L)))
        .thenReturn(new GraphApiClient.UploadProgress(null, driveItem("a.txt")));

    MockHttpServletResponse res = call(chunk(token, 0, 5));

    assertThat(json(res).path("receivedBytes").asLong(0)).isEqualTo(5);
    assertThat(json(res).path("item").path("id").asString("")).isEqualTo("I1");
    assertThat(audits()).containsExactly("SUCCESS");
    assertThat(successMeta().path("itemId").asString("")).isEqualTo("I1");
    assertThat(successMeta().path("itemName").asString("")).isEqualTo("a.txt");
  }

  /** 성공 감사 한 건의 메타. */
  private JsonNode successMeta() {
    return JSON.readTree(
        dsl.selectFrom(AUDIT_LOG)
            .where(AUDIT_LOG.USER_ID.eq(user))
            .and(AUDIT_LOG.RESULT.eq("SUCCESS"))
            .fetchOne()
            .getMetadata()
            .data());
  }

  @Test
  void success_audit_keeps_the_name_sharepoint_actually_used() throws Exception {
    setup();
    MockHttpServletResponse started = start("a.txt", 1, "RENAME");
    String token = json(started).path("token").asString("");
    // RENAME 이면 SharePoint 가 번호를 붙인 이름으로 만든다
    when(graphApiClient.completeUpload(URL)).thenReturn(driveItem("a 1.txt"));

    assertThat(call(complete(token)).getStatus()).isEqualTo(201);

    assertThat(successMeta().path("fileName").asString("")).isEqualTo("a.txt");
    assertThat(successMeta().path("itemName").asString("")).isEqualTo("a 1.txt");
    assertThat(successMeta().path("itemId").asString("")).isEqualTo("I1");
    assertThat(successMeta().toString()).doesNotContain("SECRET-UPLOAD", token);
  }

  @Test
  void empty_file_success_audit_keeps_item_name_and_id() throws Exception {
    setup();
    when(graphApiClient.putContent(eq("sp-" + A), anyString(), any()))
        .thenReturn(driveItem("e 1.txt"));

    call(jsonPost(BASE + "/drives/d1/empty-files", emptyBody("RENAME")));

    assertThat(successMeta().path("itemName").asString("")).isEqualTo("e 1.txt");
    assertThat(successMeta().path("itemId").asString("")).isEqualTo("I1");
  }

  @Test
  void upload_token_lives_24_hours() throws Exception {
    setup();

    OffsetDateTime expiresAt = uploadTokens.decode(startToken(1), user).expiresAt();

    assertThat(expiresAt)
        .isBetween(
            OffsetDateTime.now().plusHours(23), OffsetDateTime.now().plusHours(24).plusSeconds(1));
  }

  @Test
  void audit_failure_does_not_turn_a_finished_upload_into_an_error() throws Exception {
    setup();
    when(graphApiClient.putContent(eq("sp-" + A), anyString(), any()))
        .thenReturn(driveItem("e.txt"));
    // 감사 resource_id(100자)보다 긴 라이브러리 id 로 감사 저장만 실패시킨다
    String longDriveId = "d".repeat(101);

    MockHttpServletResponse res =
        call(jsonPost(BASE + "/drives/" + longDriveId + "/empty-files", emptyBody("FAIL")));

    assertThat(res.getStatus()).isEqualTo(201);
    assertThat(json(res).path("id").asString("")).isEqualTo("I1");
  }

  @Test
  void conflict_value_is_passed_to_graph_and_root_path_is_used_without_parent() throws Exception {
    setup();
    for (String conflict : List.of("FAIL", "RENAME", "REPLACE")) {
      assertThat(start("a.txt", 1, conflict).getStatus()).isEqualTo(201);
      verify(graphApiClient)
          .createUploadSession(
              eq("sp-" + A), anyString(), eq(conflict.toLowerCase(java.util.Locale.ROOT)));
    }
    String root =
        "{\"accountId\":" + accountId + ",\"fileName\":\"r.txt\",\"size\":1,\"conflict\":\"FAIL\"}";
    call(jsonPost(BASE + "/drives/d1/upload-sessions", root));
    verify(graphApiClient)
        .createUploadSession("sp-" + A, "/drives/d1/root:/r.txt:/createUploadSession", "fail");
  }

  @Test
  void special_characters_are_encoded_in_path() throws Exception {
    setup();

    assertThat(start("a#b%c & d'.txt", 1, "FAIL").getStatus()).isEqualTo(201);

    verify(graphApiClient)
        .createUploadSession(
            "sp-" + A,
            "/drives/d1/items/P:/a%23b%25c%20%26%20d%27.txt:/createUploadSession",
            "fail");
  }

  @Test
  void start_uses_nfc_name_in_upload_path() throws Exception {
    setup();

    // macOS 가 준 풀어쓴(NFD) 이름도 NFC 경로·이름으로 올린다
    assertThat(start("\u1112\u1161\u11ab.txt", 1, "FAIL").getStatus()).isEqualTo(201);

    verify(graphApiClient)
        .createUploadSession(
            "sp-" + A, "/drives/d1/items/P:/%ED%95%9C.txt:/createUploadSession", "fail");
  }

  @Test
  void nul_character_in_name_is_invalid_name_not_server_error() throws Exception {
    setup();

    // DB 는 NUL 문자를 저장하지 못한다 — 감사 기록 때문에 400 이 500 으로 바뀌면 안 된다
    assertError(
        start("a\u0000b.txt", 1, "FAIL"),
        400,
        "SHAREPOINT_INVALID_NAME",
        "Microsoft 365 에서 쓸 수 없는 이름입니다");
    assertThat(audits()).containsExactly("FAILURE:SHAREPOINT_INVALID_NAME");
  }

  private MockHttpServletResponse check(List<String> names) throws Exception {
    return call(
        jsonPost(
            BASE + "/drives/d1/upload-checks",
            "{\"accountId\":"
                + accountId
                + ",\"itemId\":\"P\",\"names\":"
                + JSON.writeValueAsString(names)
                + "}"));
  }

  private static GraphApiClient.GetResult found(String name) {
    return new GraphApiClient.GetResult(200, driveItem(name));
  }

  private static final GraphApiClient.GetResult MISSING = new GraphApiClient.GetResult(404, null);

  @Test
  void name_check_answers_only_existing_names() throws Exception {
    setup();
    when(graphApiClient.getAll(eq("sp-" + A), anyList()))
        .thenAnswer(
            inv -> {
              List<String> paths = inv.getArgument(1);
              return paths.stream()
                  .map(p -> p.endsWith("/f20") ? found("f20") : MISSING)
                  .collect(Collectors.toList());
            });

    MockHttpServletResponse res = check(IntStream.range(0, 21).mapToObj(i -> "f" + i).toList());

    assertThat(res.getStatus()).isEqualTo(200);
    assertThat(json(res).path("conflicts").size()).isEqualTo(1);
    assertThat(json(res).path("conflicts").get(0).path("name").asString("")).isEqualTo("f20");
    assertThat(json(res).path("conflicts").get(0).path("item").path("id").asString(""))
        .isEqualTo("I1");
  }

  @Test
  void name_check_looks_up_nfc_and_answers_with_requested_name() throws Exception {
    setup();
    String nfd = "\u1112\u1161\u11ab.txt";
    when(graphApiClient.getAll(eq("sp-" + A), anyList())).thenReturn(List.of(found("\ud55c.txt")));

    // 쓸 수 없는 이름은 확인에서 건너뛴다
    MockHttpServletResponse res = check(List.of("a:b", nfd));

    assertThat(json(res).path("conflicts").size()).isEqualTo(1);
    assertThat(json(res).path("conflicts").get(0).path("name").asString("")).isEqualTo(nfd);
    verify(graphApiClient).getAll("sp-" + A, List.of("/drives/d1/items/P:/%ED%95%9C.txt"));
  }

  @Test
  void name_check_fails_as_a_whole_when_one_item_is_unknown() throws Exception {
    setup();
    for (int status : new int[] {0, 429, 503}) {
      when(graphApiClient.getAll(eq("sp-" + A), anyList()))
          .thenReturn(List.of(found("a"), new GraphApiClient.GetResult(status, null)));

      assertThat(check(List.of("a", "b")).getStatus()).isEqualTo(502);
    }
  }

  @Test
  void name_check_401_retries_and_403_is_forbidden() throws Exception {
    setup();
    when(graphApiClient.getAll(eq("sp-" + A), anyList()))
        .thenReturn(List.of(new GraphApiClient.GetResult(401, null)))
        .thenReturn(List.of(MISSING));
    assertThat(check(List.of("a")).getStatus()).isEqualTo(200);

    when(graphApiClient.getAll(eq("sp-" + A), anyList()))
        .thenReturn(List.of(new GraphApiClient.GetResult(403, null)));
    assertError(check(List.of("a")), 403, "SHAREPOINT_UPLOAD_FORBIDDEN", "이 폴더에 올릴 권한이 없습니다");
  }

  /** 시작에서 Graph 가 낸 오류 하나가 API 에서 어떻게 보이는지. */
  private record Case(int status, String graphCode, int expected, String code, String message) {}

  @Test
  void start_maps_graph_errors_and_audits_failures() throws Exception {
    setup();
    String forbidden = "이 폴더에 올릴 권한이 없습니다";
    String conflict = "같은 이름의 파일이 있습니다";
    String locked = "다른 사람이 편집 중인 파일입니다";
    String quota = "Microsoft 365 저장 공간이 부족합니다";
    List<Case> cases =
        List.of(
            new Case(403, "accessDenied", 403, "SHAREPOINT_UPLOAD_FORBIDDEN", forbidden),
            new Case(401, null, 403, "SHAREPOINT_UPLOAD_FORBIDDEN", forbidden),
            new Case(409, "nameAlreadyExists", 409, "SHAREPOINT_NAME_CONFLICT", conflict),
            new Case(400, "nameAlreadyExists", 409, "SHAREPOINT_NAME_CONFLICT", conflict),
            new Case(423, null, 423, "SHAREPOINT_FILE_LOCKED", locked),
            new Case(403, "resourceLocked", 423, "SHAREPOINT_FILE_LOCKED", locked),
            new Case(507, null, 507, "SHAREPOINT_QUOTA_EXCEEDED", quota),
            new Case(403, "quotaLimitReached", 507, "SHAREPOINT_QUOTA_EXCEEDED", quota),
            new Case(400, "insufficientStorage", 507, "SHAREPOINT_QUOTA_EXCEEDED", quota),
            new Case(
                400,
                "invalidRequest",
                400,
                "SHAREPOINT_INVALID_NAME",
                "Microsoft 365 에서 쓸 수 없는 이름입니다"));
    List<String> expected = new ArrayList<>();
    for (Case c : cases) {
      when(graphApiClient.createUploadSession(eq("sp-" + A), anyString(), anyString()))
          .thenThrow(new GraphHttpException(c.status(), c.graphCode()));
      assertError(start("a.txt", 1, "FAIL"), c.expected(), c.code(), c.message());
      expected.add("FAILURE:" + c.code());
    }
    assertThat(audits()).containsExactlyElementsOf(expected);
  }

  @Test
  void start_404_is_not_found_and_5xx_is_passed_through_without_audit() throws Exception {
    setup();
    when(graphApiClient.createUploadSession(eq("sp-" + A), anyString(), anyString()))
        .thenThrow(new GraphHttpException(404, "itemNotFound"));
    assertError(start("a.txt", 1, "FAIL"), 404, "SHAREPOINT_NOT_FOUND", null);

    when(graphApiClient.createUploadSession(eq("sp-" + A), anyString(), anyString()))
        .thenThrow(new GraphHttpException(503, "serviceNotAvailable"));
    assertThat(start("a.txt", 1, "FAIL").getStatus()).isEqualTo(502);
    assertThat(audits()).isEmpty();
  }

  @Test
  void start_retries_once_on_401() throws Exception {
    setup();
    when(graphApiClient.createUploadSession(eq("sp-" + A), anyString(), anyString()))
        .thenThrow(new GraphHttpException(401))
        .thenReturn(new GraphApiClient.UploadSession(URL));

    assertThat(start("a.txt", 1, "FAIL").getStatus()).isEqualTo(201);
  }

  @Test
  void invalid_name_and_too_large_are_rejected_before_graph() throws Exception {
    setup();

    assertError(
        start("a:b.txt", 1, "FAIL"),
        400,
        "SHAREPOINT_INVALID_NAME",
        "Microsoft 365 에서 쓸 수 없는 이름입니다");
    MockHttpServletResponse big = start("big.zip", 1073741825L, "FAIL");
    assertThat(big.getStatus()).isEqualTo(413);
    assertThat(json(big).path("message").asString("")).contains("1GB", "big.zip");
    assertThat(start("a.txt", 0, "FAIL").getStatus()).isEqualTo(400);

    verify(graphApiClient, never()).createUploadSession(anyString(), anyString(), anyString());
  }

  @Test
  void missing_write_consent_is_409_while_browsing_still_works() throws Exception {
    setup();
    when(graphApiClient.refreshWithScope(
            "refresh-" + A, M365GraphProperties.SHAREPOINT_WRITE_SCOPE))
        .thenThrow(new AadTokenException(400, "invalid_grant", "consent_required", true));
    when(graphApiClient.get(eq("sp-" + A), startsWith("/drives/d1"), eq(JsonNode.class)))
        .thenReturn(JSON.readTree("{\"id\":\"R\",\"name\":\"root\",\"root\":{},\"value\":[]}"));

    assertError(
        start("a.txt", 1, "FAIL"),
        409,
        "SHAREPOINT_WRITE_CONSENT_REQUIRED",
        "쓰기 권한이 아직 없습니다 — 관리자 동의 뒤 올리거나 정리할 수 있습니다");
    assertThat(check(List.of("a")).getStatus()).isEqualTo(409);
    assertThat(call(get(BASE + "/drives/d1/children?accountId=" + accountId)).getStatus())
        .isEqualTo(200);
    assertThat(audits()).containsExactly("FAILURE:SHAREPOINT_WRITE_CONSENT_REQUIRED");
  }

  /** 헤더 토큰으로 부르는 네 호출. */
  private List<MockHttpServletRequestBuilder> currentCalls(String token) {
    if (token == null) {
      // 헤더 자체가 없는 요청
      return List.of(
          get(CURRENT),
          put(CURRENT + "/chunks?offset=0")
              .contentType(MediaType.APPLICATION_OCTET_STREAM)
              .content(new byte[1]),
          post(CURRENT + "/complete"),
          delete(CURRENT));
    }
    return List.of(
        get(CURRENT).header("X-Upload-Token", token),
        chunk(token, 0, 1),
        complete(token),
        delete(CURRENT).header("X-Upload-Token", token));
  }

  @Test
  void other_users_token_is_expired_and_never_reaches_graph() throws Exception {
    setup();
    String token = startToken(1);
    long other = TestFixtures.createHuman(dsl);

    for (MockHttpServletRequestBuilder req : currentCalls(token)) {
      assertExpired(call(other, req));
    }
    verifyNoUploadCalls();
  }

  @Test
  void tampered_expired_or_missing_token_is_expired() throws Exception {
    setup();
    String token = startToken(1);
    String tampered = token.substring(0, token.length() - 4) + "AAA=";
    String old =
        uploadTokens.encode(
            new SharePointUploadTokens.Upload(
                user,
                accountId,
                "d1",
                "P",
                "a.txt",
                1,
                com.workplace.drive.m365.dto.UploadConflict.FAIL,
                URL,
                OffsetDateTime.now().minusSeconds(1)));

    for (String bad : new String[] {tampered, old, "garbage", "a:b", null}) {
      for (MockHttpServletRequestBuilder req : currentCalls(bad)) {
        assertExpired(call(req));
      }
    }
    verifyNoUploadCalls();
  }

  @Test
  void disconnected_account_makes_token_expired() throws Exception {
    setup();
    String token = startToken(1);
    dsl.deleteFrom(com.workplace.jooq.Tables.EMAIL_ACCOUNT)
        .where(com.workplace.jooq.Tables.EMAIL_ACCOUNT.ID.eq(accountId))
        .execute();

    for (MockHttpServletRequestBuilder req : currentCalls(token)) {
      assertExpired(call(req));
    }
    verifyNoUploadCalls();
  }

  @Test
  void session_errors_are_mapped_and_audited() throws Exception {
    setup();
    String token = startToken(1);
    // 세션 호출은 사전 인증 주소만 쓰므로 401 도 권한이 아니라 세션 만료고, 400 은 망가진 세션이라 새로 연다
    for (int status : new int[] {400, 401, 404, 410}) {
      doThrow(new GraphHttpException(status)).when(graphApiClient).completeUpload(URL);
      assertExpired(call(complete(token)));
    }
    doThrow(new GraphHttpException(409, "nameAlreadyExists"))
        .when(graphApiClient)
        .completeUpload(URL);
    assertError(call(complete(token)), 409, "SHAREPOINT_NAME_CONFLICT", null);
    when(graphApiClient.putUploadChunk(eq(URL), any(), eq(0L), eq(1L)))
        .thenThrow(new GraphHttpException(507));
    assertError(call(chunk(token, 0, 1)), 507, "SHAREPOINT_QUOTA_EXCEEDED", null);
    when(graphApiClient.putUploadChunk(eq(URL), any(), eq(0L), eq(1L)))
        .thenThrow(new GraphHttpException(503));
    assertThat(call(chunk(token, 0, 1)).getStatus()).isEqualTo(502);
    when(graphApiClient.uploadStatus(URL)).thenThrow(new GraphHttpException(404));
    assertExpired(call(get(CURRENT).header("X-Upload-Token", token)));

    assertThat(audits())
        .containsExactly(
            "FAILURE:SHAREPOINT_UPLOAD_EXPIRED",
            "FAILURE:SHAREPOINT_UPLOAD_EXPIRED",
            "FAILURE:SHAREPOINT_UPLOAD_EXPIRED",
            "FAILURE:SHAREPOINT_UPLOAD_EXPIRED",
            "FAILURE:SHAREPOINT_NAME_CONFLICT",
            "FAILURE:SHAREPOINT_QUOTA_EXCEEDED");
  }

  @Test
  void graph_416_becomes_offset_mismatch_without_audit() throws Exception {
    setup();
    String token = startToken(CHUNK + 5);
    when(graphApiClient.putUploadChunk(eq(URL), any(), eq(0L), eq(CHUNK + 5L)))
        .thenThrow(new GraphHttpException(416, "invalidRange"));
    when(graphApiClient.uploadStatus(URL))
        .thenReturn(new GraphApiClient.UploadProgress((long) CHUNK, null));

    MockHttpServletResponse res = call(chunk(token, 0, CHUNK));

    assertError(res, 409, "UPLOAD_OFFSET_MISMATCH", null);
    assertThat(json(res).path("errors").path("receivedBytes").asString(""))
        .isEqualTo(String.valueOf(CHUNK));
    assertThat(audits()).isEmpty();
  }

  @Test
  void bad_chunks_are_rejected_before_graph() throws Exception {
    setup();
    long size = 2L * 10485760;
    String token = startToken(size);

    assertError(call(chunk(token, 0, 0)), 400, "UPLOAD_INVALID_CHUNK", null);
    assertError(call(chunk(token, -1, 1)), 400, "UPLOAD_INVALID_CHUNK", null);
    assertError(call(chunk(token, size, 1)), 400, "UPLOAD_INVALID_CHUNK", null);
    assertError(call(chunk(token, size - 1, 2)), 400, "UPLOAD_INVALID_CHUNK", null);
    // 마지막이 아닌 조각은 320KiB 의 배수여야 한다
    assertError(call(chunk(token, 0, CHUNK + 1)), 400, "UPLOAD_INVALID_CHUNK", null);
    assertError(call(chunk(token, 0, 10485761)), 413, "UPLOAD_CHUNK_TOO_LARGE", null);
    verifyNoUploadCalls();
  }

  private String emptyBody(String conflict) {
    return "{\"accountId\":"
        + accountId
        + ",\"itemId\":\"P\",\"fileName\":\"e.txt\",\"conflict\":\""
        + conflict
        + "\"}";
  }

  @Test
  void empty_file_is_put_directly() throws Exception {
    setup();
    when(graphApiClient.putContent(eq("sp-" + A), anyString(), any()))
        .thenReturn(driveItem("e.txt"));

    MockHttpServletResponse res =
        call(jsonPost(BASE + "/drives/d1/empty-files", emptyBody("RENAME")));

    assertThat(res.getStatus()).isEqualTo(201);
    assertThat(json(res).path("id").asString("")).isEqualTo("I1");
    ArgumentCaptor<byte[]> content = ArgumentCaptor.forClass(byte[].class);
    verify(graphApiClient)
        .putContent(
            eq("sp-" + A),
            eq("/drives/d1/items/P:/e.txt:/content?@microsoft.graph.conflictBehavior=rename"),
            content.capture());
    assertThat(content.getValue()).isEmpty();

    when(graphApiClient.putContent(eq("sp-" + A), anyString(), any()))
        .thenThrow(new GraphHttpException(409, "nameAlreadyExists"));
    assertError(
        call(jsonPost(BASE + "/drives/d1/empty-files", emptyBody("FAIL"))),
        409,
        "SHAREPOINT_NAME_CONFLICT",
        null);
    assertThat(audits()).containsExactly("SUCCESS", "FAILURE:SHAREPOINT_NAME_CONFLICT");
  }

  @Test
  void cancel_is_204() throws Exception {
    setup();
    String token = startToken(1);

    assertThat(call(delete(CURRENT).header("X-Upload-Token", token)).getStatus()).isEqualTo(204);

    verify(graphApiClient).cancelUpload(URL);
    assertThat(audits()).isEmpty();
  }
}
