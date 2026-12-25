package com.workplace.board;

import static com.workplace.board.BoardFixtures.admin;
import static com.workplace.board.BoardFixtures.board;
import static com.workplace.board.BoardFixtures.human;
import static com.workplace.board.BoardFixtures.manager;
import static com.workplace.board.BoardFixtures.member;
import static com.workplace.jooq.Tables.BOARD;
import static com.workplace.jooq.Tables.BOARD_POST;
import static com.workplace.jooq.Tables.BOARD_POST_IMAGE;
import static com.workplace.jooq.Tables.FILE;
import static com.workplace.jooq.Tables.PERMISSION;
import static com.workplace.jooq.Tables.ROLE;
import static com.workplace.jooq.Tables.ROLE_PERMISSION;
import static com.workplace.jooq.Tables.USER;
import static com.workplace.jooq.Tables.USER_ROLE;
import static org.assertj.core.api.Assertions.assertThat;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.put;

import com.workplace.auth.dto.IssueAgentKeyRequest;
import com.workplace.auth.service.AgentApiKeyService;
import com.workplace.board.dto.CreatePostDraftRequest;
import com.workplace.board.outbound.BoardPostCreatedEvent;
import com.workplace.board.service.BoardPostDraftService;
import com.workplace.file.service.FileCleanupService;
import com.workplace.file.service.StagedUploadService;
import com.workplace.global.security.JwtTokenProvider;
import com.workplace.global.tenant.TenantContext;
import com.workplace.support.IntegrationTestBase;
import com.workplace.support.TestFixtures;
import java.nio.charset.StandardCharsets;
import java.time.OffsetDateTime;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.http.MediaType;
import org.springframework.mock.web.MockHttpServletResponse;
import org.springframework.mock.web.MockMultipartFile;
import org.springframework.test.context.event.ApplicationEvents;
import org.springframework.test.context.event.RecordApplicationEvents;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.request.MockHttpServletRequestBuilder;
import org.springframework.transaction.annotation.Propagation;
import org.springframework.transaction.annotation.Transactional;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.ObjectMapper;

/**
 * 옮긴 글을 바로 등록할 때 본문의 파일 자리표시를 게시판 그림으로 넘겨받기와 작성자·작성일 거절 코드(WP-3447) — 실제 보안 체인·DB·RLS·저장소로 확인한다.
 */
@Transactional
@RecordApplicationEvents
class BoardPostImportApiTest extends IntegrationTestBase {

  private static final long TENANT = 1L;
  private static final String PAST = "2024-03-04T09:30:00+09:00";
  private static final String AUTHORSHIP_CODE = "BOARD_AUTHORSHIP_ADMIN_ONLY";
  private static final long MB = 1024 * 1024;

  /** 매직바이트 판정만 통과하면 되는 PNG 앞부분. */
  private static final byte[] PNG = {
    (byte) 0x89, 'P', 'N', 'G', 0x0D, 0x0A, 0x1A, 0x0A, 0, 0, 0, 0x0D, 'I', 'H', 'D', 'R'
  };

  @Autowired private MockMvc mockMvc;
  @Autowired private JwtTokenProvider jwtTokenProvider;
  @Autowired private ObjectMapper objectMapper;
  @Autowired private StagedUploadService stagedUploads;
  @Autowired private FileCleanupService fileCleanup;
  @Autowired private BoardPostDraftService drafts;
  @Autowired private AgentApiKeyService agentKeys;
  @Autowired private ApplicationEvents events;

  @BeforeEach
  void tenant() {
    TenantContext.set(TENANT);
  }

  @AfterEach
  void clearTenant() {
    TenantContext.clear();
  }

  @Test
  void admin_import_turns_placeholder_into_board_image() throws Exception {
    long root = manager(baseDsl);
    long writer = human(baseDsl);
    long reader = human(baseDsl);
    long boardId = companyBoard();
    long image = png(root, "사진.png");
    long attached = staged(root, "원문.txt", "x".getBytes(StandardCharsets.UTF_8));

    JsonNode created =
        create(
            root,
            boardId,
            imported("앞 ![설명](file:" + image + ") 뒤", writer, List.of(attached)),
            201);

    assertThat(created.get("body").asString()).isEqualTo("앞 ![설명](" + url(boardId, image) + ") 뒤");
    assertThat(created.get("attachments")).hasSize(1);
    assertThat(created.get("attachments").get(0).get("name").asString()).isEqualTo("원문.txt");
    assertThat(created.get("author").get("userId").asLong()).isEqualTo(writer);
    assertThat(OffsetDateTime.parse(created.get("createdAt").asString()).toInstant())
        .isEqualTo(OffsetDateTime.parse(PAST).toInstant());
    assertThat(created.get("edited").asBoolean()).isFalse();
    assertThat(created.get("aiDrafted").asBoolean()).isFalse();
    assertThat(send(reader, get(url(boardId, image))).getStatus()).isEqualTo(200);
    assertThat(file(image).value1()).isEqualTo("IMAGE");
    assertThat(file(image).value2()).isNull();
  }

  @Test
  @Transactional(propagation = Propagation.NOT_SUPPORTED)
  void imported_image_survives_expiry_sweep() throws Exception {
    long[] seeded = seedCommitted();
    long user = seeded[0];
    long boardId = seeded[1];
    try {
      long image = png(user, "a.png");
      // 정리가 정말 돌았는지 볼 만료된 파일.
      long stale = staged(user, "stale.txt", new byte[] {1});
      expire(stale);
      create(user, boardId, request("![x](file:" + image + ")"), 201);

      fileCleanup.cleanupExpiredFiles();

      inTenant(() -> assertThat(baseDsl.fetchExists(FILE, FILE.ID.eq(stale))).isFalse());
      assertThat(send(user, get(url(boardId, image))).getStatus()).isEqualTo(200);
    } finally {
      removeCommitted(user, boardId);
    }
  }

  @Test
  void import_sends_no_new_post_notification() throws Exception {
    long root = manager(baseDsl);
    long boardId = companyBoard();
    long image = png(root, "a.png");

    create(root, boardId, imported("![x](file:" + image + ")", root, null), 201);
    assertThat(events.stream(BoardPostCreatedEvent.class)).isEmpty();
    // 작성일 없이 쓴 글은 알린다 — 위의 비어 있음이 받을 사람이 없어서가 아니다.
    create(root, boardId, request("새 소식"), 201);
    assertThat(events.stream(BoardPostCreatedEvent.class)).hasSize(1);
  }

  @Test
  void link_form_image_becomes_image() throws Exception {
    long user = human(baseDsl);
    long boardId = companyBoard();
    long image = png(user, "a.png");

    JsonNode created = create(user, boardId, request("[그림](file:" + image + ")"), 201);

    assertThat(created.get("body").asString()).isEqualTo("![그림](" + url(boardId, image) + ")");
  }

  @Test
  void same_file_twice_and_in_attachments_binds_once() throws Exception {
    long user = human(baseDsl);
    long boardId = companyBoard();
    long image = png(user, "a.png");
    Map<String, Object> request = request("![a](file:" + image + ")\n![b](file:" + image + ")");
    request.put("attachmentFileIds", List.of(image));

    JsonNode created = create(user, boardId, request, 201);

    String url = url(boardId, image);
    assertThat(created.get("body").asString()).isEqualTo("![a](" + url + ")\n![b](" + url + ")");
    assertThat(created.get("attachments")).isEmpty();
    assertThat(baseDsl.fetchCount(BOARD_POST_IMAGE, BOARD_POST_IMAGE.FILE_ID.eq(image)))
        .isEqualTo(1);
  }

  /** 첨부 20개 상한은 본문 그림이 된 번호를 뺀 뒤에 센다. */
  @Test
  void body_image_does_not_count_toward_attachment_limit() throws Exception {
    long user = human(baseDsl);
    long boardId = companyBoard();
    long image = png(user, "a.png");
    List<Long> fileIds = new ArrayList<>();
    for (int i = 0; i < 20; i++) {
      fileIds.add(staged(user, "첨부" + i + ".txt", new byte[] {1}));
    }
    fileIds.add(image);
    Map<String, Object> request = request("![x](file:" + image + ")");
    request.put("attachmentFileIds", fileIds);

    JsonNode created = create(user, boardId, request, 201);

    assertThat(created.get("attachments")).hasSize(20);
    assertThat(created.get("body").asString()).isEqualTo("![x](" + url(boardId, image) + ")");
    assertThat(baseDsl.fetchCount(BOARD_POST_IMAGE, BOARD_POST_IMAGE.FILE_ID.eq(image)))
        .isEqualTo(1);
  }

  /** 제목이 붙은 꼴도 그림이 되고(제목은 빠진다 — 웹 편집기가 제목 붙은 그림을 읽지 못한다), 그림에 건 파일 링크는 글을 만들지 않고 거절한다. */
  @Test
  void titled_placeholder_is_replaced_and_nested_file_link_is_400() throws Exception {
    long user = human(baseDsl);
    long boardId = companyBoard();
    long image = png(user, "a.png");
    long other = png(user, "b.png");

    assertRejected(
        user,
        boardId,
        "[![x](file:" + image + ")](file:" + other + ")",
        "본문의 file:" + other + " 은 넣을 수 없습니다 — 다른 파일 표기를 감싼 링크입니다. 바깥 링크를 빼고 따로 적어 주세요");
    JsonNode created = create(user, boardId, request("![x](file:" + image + " \"조직도\")"), 201);

    assertThat(created.get("body").asString()).isEqualTo("![x](" + url(boardId, image) + ")");
  }

  @Test
  void placeholder_in_code_stays() throws Exception {
    long user = human(baseDsl);
    long boardId = companyBoard();
    long image = png(user, "a.png");
    String body = "```\n![x](file:" + image + ")\n```\n본문 `![y](file:" + image + ")` 끝";

    JsonNode created = create(user, boardId, request(body), 201);

    assertThat(created.get("body").asString()).isEqualTo(body);
    assertUntouched(image);
  }

  @Test
  void unusable_files_are_400_and_nothing_changes() throws Exception {
    long user = human(baseDsl);
    long other = human(baseDsl);
    long boardId = companyBoard();
    long others = png(other, "남.png");
    long expired = png(user, "만료.png");
    expire(expired);
    long used = png(user, "씀.png");
    Map<String, Object> first = request("먼저");
    first.put("attachmentFileIds", List.of(used));
    create(user, boardId, first, 201);
    int count = postCount(boardId);

    for (String id :
        List.of(
            "999999999",
            String.valueOf(others),
            String.valueOf(expired),
            String.valueOf(used),
            "9999999999999999999")) {
      assertRejected(
          user,
          boardId,
          "![x](file:" + id + ")",
          "본문의 file:" + id + " 은 넣을 수 없습니다 — 내가 올렸고 아직 쓰지 않은, 24시간이 지나지 않은 파일만 됩니다. 파일을 다시 올려 주세요");
    }

    long text = staged(user, "글.txt", "x".getBytes(StandardCharsets.UTF_8));
    String notImage =
        "본문의 file:"
            + text
            + "(글.txt) 은 그림이 아닙니다 — PNG·JPEG·GIF·WebP 만 본문에 넣을 수 있습니다. 다른 파일은 첨부(fileIds)로 넣어 주세요";
    assertRejected(user, boardId, "![x](file:" + text + ")", notImage);
    assertRejected(user, boardId, "[x](file:" + text + ")", notImage);
    assertUntouched(text);

    byte[] bytes = new byte[(int) (10 * MB) + 1];
    System.arraycopy(PNG, 0, bytes, 0, PNG.length);
    long big = staged(user, "big.png", bytes);
    assertRejected(
        user,
        boardId,
        "![x](file:" + big + ")",
        "본문의 file:" + big + "(big.png) 그림은 10MB까지 넣을 수 있습니다");
    assertUntouched(big);

    assertThat(postCount(boardId)).isEqualTo(count);
  }

  @Test
  @Transactional(propagation = Propagation.NOT_SUPPORTED)
  void fixed_request_succeeds_with_the_same_files() throws Exception {
    long[] seeded = seedCommitted();
    long user = seeded[0];
    long boardId = seeded[1];
    try {
      long image = png(user, "a.png");
      long text = staged(user, "글.txt", new byte[] {'x'});
      var before = callInTenant(TENANT, () -> file(image));

      create(user, boardId, request("![a](file:" + image + ") ![b](file:999999999)"), 400);
      // 맞는 그림을 넘겨받은 뒤에 거절되는 경우도 되돌아간다.
      create(user, boardId, request("![a](file:" + image + ") ![b](file:" + text + ")"), 400);

      inTenant(
          () -> {
            assertThat(file(image)).isEqualTo(before);
            assertThat(baseDsl.fetchExists(BOARD_POST_IMAGE, BOARD_POST_IMAGE.FILE_ID.eq(image)))
                .isFalse();
            assertThat(postCount(boardId)).isZero();
          });
      create(user, boardId, request("![a](file:" + image + ")"), 201);
    } finally {
      removeCommitted(user, boardId);
    }
  }

  @Test
  @Transactional(propagation = Propagation.NOT_SUPPORTED)
  void attachment_errors_are_400() throws Exception {
    long[] seeded = seedCommitted();
    long user = seeded[0];
    long boardId = seeded[1];
    long other = callInTenant(TENANT, () -> human(baseDsl));
    try {
      long others = png(other, "남.png");
      long expired = png(user, "만료.png");
      expire(expired);
      long used = png(user, "씀.png");
      Map<String, Object> first = request("먼저");
      first.put("attachmentFileIds", List.of(used));
      create(user, boardId, first, 201);

      for (long id : new long[] {others, 999_999_999L, expired, used}) {
        Map<String, Object> request = request("본문");
        request.put("attachmentFileIds", List.of(id));
        create(user, boardId, request, 400);
      }

      inTenant(() -> assertThat(postCount(boardId)).isEqualTo(1));
    } finally {
      removeCommitted(user, boardId);
      cleanupInTenant(
          TENANT,
          () -> {
            baseDsl.deleteFrom(FILE).where(FILE.UPLOADED_BY.eq(other)).execute();
            baseDsl.deleteFrom(USER).where(USER.ID.eq(other)).execute();
          });
    }
  }

  @Test
  void resolved_body_over_limit_is_400() throws Exception {
    long user = human(baseDsl);
    long boardId = companyBoard();
    long image = png(user, "a.png");
    String placeholder = "![x](file:" + image + ")\n";

    assertRejected(
        user,
        boardId,
        placeholder + "a".repeat(1_000_000 - placeholder.length()),
        "파일 자리표시를 그림 주소로 바꾸면 본문이 1,000,000자를 넘습니다. 본문을 줄여 주세요");
  }

  @Test
  void only_admin_person_can_import_and_denied_requests_touch_no_file() throws Exception {
    long root = manager(baseDsl);
    long writer = human(baseDsl);
    long boardId = companyBoard();
    long plain = human(baseDsl);
    long manageOnly = manageOnly();
    long agent = TestFixtures.createAgentNoToken(baseDsl);
    TestFixtures.activeMemberOfCurrentTenant(baseDsl, agent);
    TestFixtures.grantRole(baseDsl, agent, "AGENT");
    TestFixtures.grantRole(baseDsl, agent, "ADMIN");
    String key =
        "Bearer " + agentKeys.issue(root, agent, new IssueAgentKeyRequest("board")).plaintextKey();
    int count = postCount(boardId);

    for (long user : new long[] {plain, manageOnly, agent}) {
      long image = png(user, "a.png");
      var before = file(image);
      Map<String, Object> request = imported("![x](file:" + image + ")", writer, null);
      MockHttpServletRequestBuilder builder = json(post(posts(boardId)), request);
      var response =
          user == agent
              ? mockMvc.perform(builder.header("Authorization", key)).andReturn().getResponse()
              : send(user, builder);

      assertThat(response.getStatus()).isEqualTo(403);
      assertThat(read(response).get("errors").get("code").asString()).isEqualTo(AUTHORSHIP_CODE);
      assertThat(file(image)).isEqualTo(before);
      assertUntouched(image);
    }
    assertThat(postCount(boardId)).isEqualTo(count);
  }

  @Test
  void admin_without_board_write_gets_board_reason() throws Exception {
    long root = manager(baseDsl);
    long boardId = board(baseDsl, "지정", "MEMBERS", null);
    admin(baseDsl, boardId, human(baseDsl));
    baseDsl.update(BOARD).set(BOARD.WRITE_POLICY, "ADMINS").where(BOARD.ID.eq(boardId)).execute();

    JsonNode denied = create(root, boardId, imported("본문", root, null), 403);

    assertThat(denied.get("message").asString()).isEqualTo("이 게시판에서 이 작업을 할 권한이 없습니다");
    assertThat(denied.path("errors").path("code").isMissingNode()).isTrue();
  }

  @Test
  void draft_publish_and_update_keep_placeholder_text() throws Exception {
    long user = human(baseDsl);
    long boardId = companyBoard();
    long image = png(user, "a.png");
    String body = "![x](file:" + image + ")";
    long draftId = drafts.create(boardId, user, new CreatePostDraftRequest("초안", body, null)).id();
    Map<String, Object> publish = request(body);
    publish.put("draftId", draftId);

    JsonNode published = create(user, boardId, publish, 201);
    assertThat(published.get("body").asString()).isEqualTo(body);

    Map<String, Object> change = request("고침 " + body);
    change.put("version", 0);
    var response =
        send(user, json(put("/api/v1/board-posts/" + published.get("id").asLong()), change));
    assertThat(response.getStatus()).isEqualTo(200);
    assertThat(read(response).get("body").asString()).isEqualTo("고침 " + body);
    assertUntouched(image);
  }

  /* ───────── 심기 ───────── */

  /** 활성 관리자가 따로 있는 전사 게시판. */
  private long companyBoard() {
    long id = board(baseDsl, "이관 " + System.nanoTime(), "COMPANY", null);
    admin(baseDsl, id, human(baseDsl));
    return id;
  }

  /** 롤백·정리를 보려고 커밋해 두는 사용자와 그 사람만 있는 게시판(새 글 알림이 남지 않게). */
  private long[] seedCommitted() {
    return callInTenant(
        TENANT,
        () -> {
          long user = human(baseDsl);
          long id = board(baseDsl, "커밋 " + System.nanoTime(), "MEMBERS", null);
          member(baseDsl, id, user);
          admin(baseDsl, id, user);
          return new long[] {user, id};
        });
  }

  private void removeCommitted(long user, long boardId) {
    cleanupInTenant(
        TENANT,
        () -> {
          baseDsl.deleteFrom(BOARD).where(BOARD.ID.eq(boardId)).execute();
          baseDsl.deleteFrom(FILE).where(FILE.UPLOADED_BY.eq(user)).execute();
          baseDsl.deleteFrom(USER).where(USER.ID.eq(user)).execute();
        });
  }

  /** ADMIN 역할 없이 {@code board:manage} 권한만 가진 구성원. */
  private long manageOnly() {
    long user = human(baseDsl);
    Long roleId =
        baseDsl
            .insertInto(ROLE)
            .set(ROLE.NAME, "BM_" + UUID.randomUUID().toString().substring(0, 8))
            .returning(ROLE.ID)
            .fetchOne()
            .getId();
    baseDsl
        .insertInto(ROLE_PERMISSION)
        .set(ROLE_PERMISSION.ROLE_ID, roleId)
        .set(
            ROLE_PERMISSION.PERMISSION_ID,
            baseDsl
                .select(PERMISSION.ID)
                .from(PERMISSION)
                .where(PERMISSION.CODE.eq("board:manage"))
                .fetchSingle(PERMISSION.ID))
        .execute();
    baseDsl
        .insertInto(USER_ROLE)
        .set(USER_ROLE.USER_ID, user)
        .set(USER_ROLE.ROLE_ID, roleId)
        .execute();
    return user;
  }

  /** 스테이징 업로드 서비스로 만든 임시 첨부. */
  private long staged(long userId, String name, byte[] bytes) {
    TenantContext.set(TENANT);
    return stagedUploads
        .createFromMultipart(userId, new MockMultipartFile("file", name, null, bytes))
        .fileId();
  }

  private long png(long userId, String name) {
    return staged(userId, name, PNG);
  }

  private void expire(long fileId) {
    inTenant(
        () ->
            baseDsl
                .update(FILE)
                .set(FILE.EXPIRES_AT, OffsetDateTime.now().minusMinutes(1))
                .where(FILE.ID.eq(fileId))
                .execute());
  }

  /* ───────── 확인 ───────── */

  /** 테스트 트랜잭션 밖(NOT_SUPPORTED)에서도 RLS 가 통하게 테넌트 트랜잭션에서 돌린다. */
  private void inTenant(Runnable body) {
    callInTenant(
        TENANT,
        () -> {
          body.run();
          return true;
        });
  }

  /** 범주·만료. */
  private org.jooq.Record2<String, OffsetDateTime> file(long fileId) {
    return baseDsl
        .select(FILE.CATEGORY, FILE.EXPIRES_AT)
        .from(FILE)
        .where(FILE.ID.eq(fileId))
        .fetchSingle();
  }

  /** 넘겨받지 않은 임시 첨부 그대로인가. */
  private void assertUntouched(long fileId) {
    assertThat(file(fileId).value1()).isEqualTo("ATTACHMENT");
    assertThat(file(fileId).value2()).isNotNull();
    assertThat(baseDsl.fetchExists(BOARD_POST_IMAGE, BOARD_POST_IMAGE.FILE_ID.eq(fileId)))
        .isFalse();
  }

  private int postCount(long boardId) {
    return baseDsl.fetchCount(BOARD_POST, BOARD_POST.BOARD_ID.eq(boardId));
  }

  private void assertRejected(long userId, long boardId, String body, String message)
      throws Exception {
    assertThat(create(userId, boardId, request(body), 400).get("message").asString())
        .isEqualTo(message);
  }

  /* ───────── 요청 ───────── */

  private static String posts(long boardId) {
    return "/api/v1/boards/" + boardId + "/posts";
  }

  private static String url(long boardId, long fileId) {
    return "/api/v1/boards/" + boardId + "/images/" + fileId;
  }

  private static Map<String, Object> request(String text) {
    Map<String, Object> body = new LinkedHashMap<>();
    body.put("title", "글");
    body.put("body", text);
    return body;
  }

  /** 작성자·작성일을 정해 옮기는 요청. */
  private static Map<String, Object> imported(String text, long authorId, List<Long> fileIds) {
    Map<String, Object> body = request(text);
    body.put("authorId", authorId);
    body.put("createdAt", PAST);
    if (fileIds != null) {
      body.put("attachmentFileIds", fileIds);
    }
    return body;
  }

  private MockHttpServletRequestBuilder json(MockHttpServletRequestBuilder request, Object body) {
    return request
        .contentType(MediaType.APPLICATION_JSON)
        .content(objectMapper.writeValueAsString(body));
  }

  private JsonNode create(long userId, long boardId, Map<String, Object> request, int expected)
      throws Exception {
    var response = send(userId, json(post(posts(boardId)), request));
    assertThat(response.getStatus()).as(response.getContentAsString()).isEqualTo(expected);
    return read(response);
  }

  private JsonNode read(MockHttpServletResponse response) throws Exception {
    return objectMapper.readTree(response.getContentAsString(StandardCharsets.UTF_8));
  }

  private MockHttpServletResponse send(long userId, MockHttpServletRequestBuilder request)
      throws Exception {
    return mockMvc
        .perform(
            request.header(
                "Authorization",
                "Bearer " + jwtTokenProvider.generateAccessToken(userId, "user-" + userId, TENANT)))
        .andReturn()
        .getResponse();
  }
}
