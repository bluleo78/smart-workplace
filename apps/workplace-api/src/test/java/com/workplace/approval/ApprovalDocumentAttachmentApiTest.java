package com.workplace.approval;

import static com.workplace.jooq.Tables.APPROVAL_DOCUMENT;
import static com.workplace.jooq.Tables.APPROVAL_DOC_SEQUENCE;
import static com.workplace.jooq.Tables.APPROVAL_FORM;
import static com.workplace.jooq.Tables.FILE;
import static com.workplace.jooq.Tables.PERMISSION;
import static com.workplace.jooq.Tables.ROLE;
import static com.workplace.jooq.Tables.ROLE_PERMISSION;
import static com.workplace.jooq.Tables.USER;
import static com.workplace.jooq.Tables.USER_ROLE;
import static org.assertj.core.api.Assertions.assertThat;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.delete;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.multipart;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.put;

import com.workplace.approval.domain.FieldType;
import com.workplace.approval.dto.DefaultLine;
import com.workplace.approval.dto.FormField;
import com.workplace.approval.repository.ApprovalFormRepository;
import com.workplace.approval.service.ApprovalSettingService;
import com.workplace.global.security.JwtTokenProvider;
import com.workplace.global.tenant.TenantContext;
import com.workplace.support.IntegrationTestBase;
import com.workplace.support.RowLockWaits;
import com.workplace.support.TestFixtures;
import java.nio.charset.StandardCharsets;
import java.sql.Connection;
import java.sql.PreparedStatement;
import java.time.OffsetDateTime;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import org.jooq.impl.DSL;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.http.MediaType;
import org.springframework.mock.web.MockHttpServletResponse;
import org.springframework.mock.web.MockMultipartFile;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.request.AbstractMockHttpServletRequestBuilder;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.ObjectMapper;

/**
 * WP-3193 결재 문서 첨부 API — 올리기·붙이기·빼기·내려받기 권한·재기안 복사·만료를 실제 보안 체인·DB·RLS·저장소로 확인한다. 거절(400) 때 아무것도
 * 바뀌지 않는지는 실제 롤백이 있어야 보이므로 트랜잭션 없이 돌리고, 만든 행은 끝나면 지운다.
 */
class ApprovalDocumentAttachmentApiTest extends IntegrationTestBase {

  private static final String DOCS = "/api/v1/approval/documents";
  private static final String UPLOAD = "/api/v1/approval/attachments";

  @Autowired MockMvc mvc;
  @Autowired ObjectMapper om;
  @Autowired JwtTokenProvider jwt;
  @Autowired ApprovalFormRepository formRepository;

  private final List<Long> users = new ArrayList<>();
  private final int year = OffsetDateTime.now(ApprovalSettingService.SEOUL).getYear();
  private Integer sequenceBefore;
  private long drafter;
  private long approver;
  private long reference;
  private long outsider;
  private long formId;

  @BeforeEach
  void seed() {
    TenantContext.set(1L);
    // 상신이 커밋하며 올리는 올해 문서 순번을 끝나고 되돌리려고 지금 값을 적어 둔다.
    sequenceBefore =
        callInTenant(
            1L,
            () ->
                baseDsl
                    .select(APPROVAL_DOC_SEQUENCE.NEXT_NUMBER)
                    .from(APPROVAL_DOC_SEQUENCE)
                    .where(APPROVAL_DOC_SEQUENCE.YEAR.eq(year))
                    .fetchOne(APPROVAL_DOC_SEQUENCE.NEXT_NUMBER));
    drafter = member();
    approver = member();
    reference = member();
    outsider = member();
    formId =
        callInTenant(
            1L,
            () ->
                formRepository
                    .insert(
                        drafter,
                        "첨부 양식",
                        "",
                        "",
                        List.of(new FormField("memo", "메모", FieldType.TEXT, false, List.of(), "")),
                        new DefaultLine(true, List.of()),
                        true,
                        99)
                    .id());
  }

  @AfterEach
  void cleanup() {
    cleanupInTenant(
        1L,
        () -> {
          // 결재선·이력·첨부 정션은 문서 FK CASCADE 로 함께 지워진다.
          baseDsl
              .deleteFrom(APPROVAL_DOCUMENT)
              .where(APPROVAL_DOCUMENT.DRAFTER_ID.in(users))
              .execute();
          baseDsl.deleteFrom(APPROVAL_FORM).where(APPROVAL_FORM.ID.eq(formId)).execute();
          if (sequenceBefore == null) {
            baseDsl
                .deleteFrom(APPROVAL_DOC_SEQUENCE)
                .where(APPROVAL_DOC_SEQUENCE.YEAR.eq(year))
                .execute();
          } else {
            baseDsl
                .update(APPROVAL_DOC_SEQUENCE)
                .set(APPROVAL_DOC_SEQUENCE.NEXT_NUMBER, sequenceBefore)
                .where(APPROVAL_DOC_SEQUENCE.YEAR.eq(year))
                .execute();
          }
          baseDsl.deleteFrom(FILE).where(FILE.UPLOADED_BY.in(users)).execute();
          baseDsl.deleteFrom(USER_ROLE).where(USER_ROLE.USER_ID.in(users)).execute();
        });
    baseDsl.deleteFrom(USER).where(USER.ID.in(users)).execute();
    TenantContext.clear();
  }

  /** 테넌트는 앱 롤이 지울 수 없어 소유자 연결로 지운다 — 그 테넌트의 문서·양식·역할을 먼저 걷는다. */
  private void dropTenant(long tenantId) throws Exception {
    cleanupInTenant(
        tenantId,
        () -> {
          baseDsl
              .deleteFrom(APPROVAL_DOCUMENT)
              .where(APPROVAL_DOCUMENT.DRAFTER_ID.in(users))
              .execute();
          baseDsl.deleteFrom(APPROVAL_FORM).where(APPROVAL_FORM.CREATED_BY.in(users)).execute();
          baseDsl.deleteFrom(USER_ROLE).where(USER_ROLE.USER_ID.in(users)).execute();
          baseDsl.deleteFrom(ROLE).where(ROLE.TENANT_ID.eq(tenantId)).execute();
        });
    try (Connection conn = RowLockWaits.ownerConnection();
        PreparedStatement ps = conn.prepareStatement("DELETE FROM tenant WHERE id = ?")) {
      ps.setLong(1, tenantId);
      ps.executeUpdate();
    }
  }

  @Test
  void 첨부를_올려_임시_저장에_붙이고_순서대로_돌려준다() throws Exception {
    JsonNode a = json(drafter, upload("가.txt", "하나".getBytes(StandardCharsets.UTF_8)), 201);
    long first = a.get("fileId").asLong();
    assertThat(a.get("name").asString()).isEqualTo("가.txt");
    assertThat(a.get("mimeType").asString()).startsWith("text/");
    assertThat(a.get("sizeBytes").asLong()).isEqualTo(6);
    assertThat(expiresAt(first)).isAfter(OffsetDateTime.now());
    long second = staged(drafter, "나.txt", "둘둘");

    JsonNode doc = create(List.of(second, first, second));

    assertThat(ids(doc)).containsExactly(second, first);
    assertThat(doc.get("attachments").get(1).get("name").asString()).isEqualTo("가.txt");
    assertThat(doc.get("attachments").get(1).get("sizeBytes").asLong()).isEqualTo(6);
    assertThat(ids(detail(drafter, doc))).containsExactly(second, first);
    // 붙은 파일은 영구가 된다.
    assertThat(expiresAt(first)).isNull();
    assertThat(expiresAt(second)).isNull();
    assertThat(create(null).get("attachments")).isEmpty();
  }

  @Test
  void 첨부를_빼면_파일이_만료되고_null_이면_그대로다() throws Exception {
    long a = staged(drafter, "a.txt", "a");
    long b = staged(drafter, "b.txt", "b");
    JsonNode doc = create(List.of(a, b));

    JsonNode saved = json(drafter, put(one(doc)), edit(List.of(a), 0), 200);

    assertThat(ids(saved)).containsExactly(a);
    assertThat(expired(b)).isTrue();
    assertThat(expiresAt(a)).isNull();
    assertThat(send(drafter, get(content(doc, b))).getStatus()).isEqualTo(404);
    assertThat(ids(json(drafter, put(one(doc)), edit(null, 1), 200))).containsExactly(a);
    assertThat(ids(json(drafter, put(one(doc)), edit(List.of(), 2), 200))).isEmpty();
    assertThat(expired(a)).isTrue();
  }

  @Test
  void 상신에_첨부를_함께_보내면_붙고_결재자가_내려받는다() throws Exception {
    JsonNode doc = create(null);
    long file = staged(drafter, "근거.txt", "내용입니다");

    JsonNode submitted = submit(doc, List.of(file));

    assertThat(ids(submitted)).containsExactly(file);
    for (long viewer : new long[] {approver, reference, drafter}) {
      MockHttpServletResponse download = send(viewer, get(content(doc, file)));
      assertThat(download.getStatus()).isEqualTo(200);
      assertThat(download.getContentAsString(StandardCharsets.UTF_8)).isEqualTo("내용입니다");
      assertThat(download.getHeader("Content-Disposition")).startsWith("attachment");
      assertThat(download.getHeader("Content-Security-Policy")).isEqualTo("sandbox");
    }
    assertThat(send(outsider, get(content(doc, file))).getStatus()).isEqualTo(404);
  }

  @Test
  void 상신된_문서의_첨부는_바꿀_수_없다() throws Exception {
    long a = staged(drafter, "a.txt", "a");
    JsonNode doc = create(List.of(a));
    submit(doc, null);
    long b = staged(drafter, "b.txt", "b");

    json(drafter, put(one(doc)), edit(List.of(b), 1), 409);
    json(drafter, post(one(doc) + "/submit"), edit(List.of(), 1), 409);

    assertThat(ids(detail(drafter, doc))).containsExactly(a);
    assertThat(expiresAt(a)).isNull();
    assertThat(expiresAt(b)).isNotNull();
  }

  @Test
  void 임시_저장의_첨부는_기안자만_받는다() throws Exception {
    long file = staged(drafter, "a.txt", "a");
    JsonNode doc = create(List.of(file));

    assertThat(send(drafter, get(content(doc, file))).getStatus()).isEqualTo(200);
    assertThat(send(approver, get(content(doc, file))).getStatus()).isEqualTo(404);
  }

  @Test
  void 남의_파일과_이미_붙은_파일은_400() throws Exception {
    long mine = staged(drafter, "내.txt", "x");
    long bound = staged(drafter, "붙음.txt", "x");
    long others = staged(outsider, "남.txt", "x");
    create(List.of(bound));
    JsonNode doc = create(List.of(mine));
    long fresh = staged(drafter, "새.txt", "x");

    for (long bad : new long[] {others, bound, 999_999_999L}) {
      json(drafter, put(one(doc)), edit(List.of(fresh, bad), 0), 400);
      json(drafter, post(one(doc) + "/submit"), edit(List.of(fresh, bad), 0), 400);
    }

    JsonNode after = detail(drafter, doc);
    assertThat(after.get("version").asInt()).isZero();
    assertThat(after.get("status").asString()).isEqualTo("DRAFT");
    assertThat(ids(after)).containsExactly(mine);
    assertThat(expiresAt(mine)).isNull();
    assertThat(expiresAt(fresh)).isNotNull();
    assertThat(expiresAt(others)).isNotNull();
  }

  @Test
  void 첨부가_21개면_400() throws Exception {
    List<Long> files = new ArrayList<>();
    for (int i = 0; i < 21; i++) {
      files.add(staged(drafter, i + ".txt", "x"));
    }

    JsonNode refused = json(drafter, post(DOCS), body(files), 400);

    assertThat(refused.get("message").asString()).isEqualTo("첨부는 20개까지 할 수 있습니다");
    assertThat(ids(create(files.subList(0, 20)))).containsExactlyElementsOf(files.subList(0, 20));
    List<Long> withNull = new ArrayList<>();
    withNull.add(null);
    json(drafter, post(DOCS), body(withNull), 400);
  }

  @Test
  void 큰_파일은_400() throws Exception {
    JsonNode over = json(drafter, upload("big.bin", new byte[25 * 1024 * 1024 + 1]), 400);

    assertThat(over.get("message").asString()).contains("25MB");
    json(drafter, multipart(UPLOAD), 400);
  }

  @Test
  void 다른_문서의_첨부_id_로는_404() throws Exception {
    long a = staged(drafter, "a.txt", "a");
    long b = staged(drafter, "b.txt", "b");
    JsonNode first = create(List.of(a));
    create(List.of(b));

    assertThat(send(drafter, get(content(first, a))).getStatus()).isEqualTo(200);

    assertThat(send(drafter, get(content(first, b))).getStatus()).isEqualTo(404);
  }

  @Test
  void 다른_테넌트에서는_내려받기가_404_붙이기가_400() throws Exception {
    long bound = staged(drafter, "붙음.txt", "x");
    JsonNode doc = create(List.of(bound));
    submit(doc, null);
    long free = staged(drafter, "임시.txt", "x");
    long other = TestFixtures.createTenant(baseDsl, "ACTIVE");
    try {
      // 다른 회사 사람, 그리고 그 회사에도 속한 기안자 본인 — 뒤는 소유 조건을 통과하므로 테넌트 격리만이 막는다.
      long foreigner = TestFixtures.createHuman(baseDsl);
      users.add(foreigner);
      long foreignForm =
          callInTenant(
              other,
              () -> {
                // 새 테넌트에는 역할이 없다 — 결재 권한 하나만 가진 역할을 만들어 준다.
                long role =
                    baseDsl
                        .insertInto(ROLE)
                        .set(ROLE.NAME, "APPROVER")
                        .returning(ROLE.ID)
                        .fetchSingle()
                        .getId();
                baseDsl
                    .insertInto(
                        ROLE_PERMISSION, ROLE_PERMISSION.ROLE_ID, ROLE_PERMISSION.PERMISSION_ID)
                    .select(
                        baseDsl
                            .select(DSL.val(role), PERMISSION.ID)
                            .from(PERMISSION)
                            .where(PERMISSION.CODE.eq("approval:use")))
                    .execute();
                for (long user : new long[] {foreigner, drafter}) {
                  TestFixtures.ensureActiveMember(baseDsl, user, other);
                  baseDsl
                      .insertInto(USER_ROLE)
                      .set(USER_ROLE.USER_ID, user)
                      .set(USER_ROLE.ROLE_ID, role)
                      .execute();
                }
                return formRepository
                    .insert(
                        foreigner,
                        "타사 양식",
                        "",
                        "",
                        List.of(),
                        new DefaultLine(true, List.of()),
                        true,
                        99)
                    .id();
              });
      Map<String, Object> body = new LinkedHashMap<>();
      body.put("formId", foreignForm);
      body.put("title", "타사 문서");

      for (long user : new long[] {foreigner, drafter}) {
        assertThat(send(user, other, get(content(doc, bound))).getStatus()).isEqualTo(404);
        // 첨부 없이는 만들어진다 — 아래 400 은 파일 때문이다.
        body.remove("attachmentFileIds");
        assertThat(send(user, other, jsonBody(post(DOCS), body)).getStatus()).isEqualTo(201);
        body.put("attachmentFileIds", List.of(free));
        MockHttpServletResponse refused = send(user, other, jsonBody(post(DOCS), body));
        assertThat(refused.getStatus()).isEqualTo(400);
        assertThat(refused.getContentAsString(StandardCharsets.UTF_8)).contains("첨부 파일을 사용할 수 없어요");
      }
      assertThat(expiresAt(free)).isNotNull();
    } finally {
      dropTenant(other);
      TenantContext.set(1L);
    }
  }

  @Test
  void 재기안은_첨부를_새_파일로_복사한다() throws Exception {
    long a = staged(drafter, "가.txt", "첫째");
    long b = staged(drafter, "나.txt", "둘째");
    JsonNode source = create(List.of(b, a));
    submit(source, null);
    json(approver, post(one(source) + "/reject"), Map.of("version", 1, "comment", "다시"), 200);

    JsonNode fresh = json(drafter, post(one(source) + "/redraft"), 201);

    List<Long> copies = ids(fresh);
    assertThat(copies).hasSize(2).doesNotContain(a, b);
    assertThat(fresh.get("attachments").get(0).get("name").asString()).isEqualTo("나.txt");
    assertThat(expiresAt(copies.get(0))).isNull();
    assertThat(
            send(drafter, get(content(fresh, copies.get(0))))
                .getContentAsString(StandardCharsets.UTF_8))
        .isEqualTo("둘째");
    // 둘째 사본도 이름·내용이 원문서 순서를 따른다.
    assertThat(fresh.get("attachments").get(1).get("name").asString()).isEqualTo("가.txt");
    assertThat(
            send(drafter, get(content(fresh, copies.get(1))))
                .getContentAsString(StandardCharsets.UTF_8))
        .isEqualTo("첫째");

    assertThat(send(drafter, delete(one(fresh) + "?version=0")).getStatus()).isEqualTo(204);

    assertThat(expired(copies.get(0))).isTrue();
    assertThat(ids(detail(drafter, source))).containsExactly(b, a);
    assertThat(expiresAt(b)).isNull();
    assertThat(send(approver, get(content(source, b))).getContentAsString(StandardCharsets.UTF_8))
        .isEqualTo("둘째");
  }

  @Test
  void 임시_저장을_지우면_첨부가_만료된다() throws Exception {
    long file = staged(drafter, "a.txt", "a");
    JsonNode doc = create(List.of(file));

    assertThat(send(drafter, delete(one(doc) + "?version=0")).getStatus()).isEqualTo(204);

    assertThat(expired(file)).isTrue();
  }

  /* ───────── 요청 ───────── */

  private static String one(JsonNode doc) {
    return DOCS + "/" + doc.get("id").asLong();
  }

  private static String content(JsonNode doc, long fileId) {
    return one(doc) + "/attachments/" + fileId + "/content";
  }

  /** 결재자·참조자를 둔 임시 저장 요청 — attachmentFileIds 가 null 이면 보내지 않는다. */
  private Map<String, Object> body(List<Long> files) {
    Map<String, Object> m = new LinkedHashMap<>();
    m.put("formId", formId);
    m.put("title", "첨부 문서");
    m.put(
        "line",
        List.of(
            Map.of("kind", "APPROVAL", "userId", approver),
            Map.of("kind", "REFERENCE", "userId", reference)));
    if (files != null) {
      m.put("attachmentFileIds", files);
    }
    return m;
  }

  private static Map<String, Object> edit(List<Long> files, int version) {
    Map<String, Object> m = new LinkedHashMap<>();
    m.put("version", version);
    if (files != null) {
      m.put("attachmentFileIds", files);
    }
    return m;
  }

  private JsonNode create(List<Long> files) throws Exception {
    return json(drafter, post(DOCS), body(files), 201);
  }

  private JsonNode submit(JsonNode doc, List<Long> files) throws Exception {
    return json(drafter, post(one(doc) + "/submit"), edit(files, 0), 200);
  }

  private JsonNode detail(long user, JsonNode doc) throws Exception {
    return json(user, get(one(doc)), 200);
  }

  private static List<Long> ids(JsonNode doc) {
    List<Long> ids = new ArrayList<>();
    doc.get("attachments").forEach(a -> ids.add(a.get("fileId").asLong()));
    return ids;
  }

  private static AbstractMockHttpServletRequestBuilder<?> upload(String name, byte[] bytes) {
    return multipart(UPLOAD).file(new MockMultipartFile("file", name, "text/plain", bytes));
  }

  /** 실제 스테이징 API 로 올린 임시 첨부. */
  private long staged(long userId, String name, String text) throws Exception {
    return json(
            userId, post("/api/v1/staged-files/text"), Map.of("name", name, "content", text), 201)
        .get("fileId")
        .asLong();
  }

  private MockHttpServletResponse send(
      long userId, AbstractMockHttpServletRequestBuilder<?> request) throws Exception {
    return send(userId, 1L, request);
  }

  /** 지정 테넌트의 토큰으로 보낸다. */
  private MockHttpServletResponse send(
      long userId, long tenantId, AbstractMockHttpServletRequestBuilder<?> request)
      throws Exception {
    request.header(
        "Authorization", "Bearer " + jwt.generateAccessToken(userId, "u-" + userId, tenantId));
    MockHttpServletResponse response = mvc.perform(request).andReturn().getResponse();
    TenantContext.set(1L);
    return response;
  }

  private JsonNode json(long userId, AbstractMockHttpServletRequestBuilder<?> request, int expected)
      throws Exception {
    MockHttpServletResponse response = send(userId, request);
    assertThat(response.getStatus())
        .as(response.getContentAsString(StandardCharsets.UTF_8))
        .isEqualTo(expected);
    return om.readTree(response.getContentAsString(StandardCharsets.UTF_8));
  }

  private JsonNode json(
      long userId, AbstractMockHttpServletRequestBuilder<?> request, Object body, int expected)
      throws Exception {
    return json(userId, jsonBody(request, body), expected);
  }

  private AbstractMockHttpServletRequestBuilder<?> jsonBody(
      AbstractMockHttpServletRequestBuilder<?> request, Object body) {
    return request.contentType(MediaType.APPLICATION_JSON).content(om.writeValueAsString(body));
  }

  /* ───────── 확인·심기 ───────── */

  private OffsetDateTime expiresAt(long fileId) {
    return callInTenant(
        1L,
        () ->
            baseDsl
                .select(FILE.EXPIRES_AT)
                .from(FILE)
                .where(FILE.ID.eq(fileId))
                .fetchSingle()
                .value1());
  }

  /** 정리 스윕이 지금 지울 수 있는 상태인가. */
  private boolean expired(long fileId) {
    OffsetDateTime at = expiresAt(fileId);
    return at != null && !at.isAfter(OffsetDateTime.now());
  }

  /** 테넌트 1 의 활성 구성원(USER 역할) — 끝나면 지우려고 id 를 모은다. */
  private long member() {
    long id = TestFixtures.createHuman(baseDsl);
    users.add(id);
    TestFixtures.ensureActiveMember(baseDsl, id, 1L);
    TestFixtures.grantRole(baseDsl, id, "USER");
    return id;
  }
}
