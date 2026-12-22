package com.workplace.wiki;

import static com.workplace.jooq.Tables.WIKI_PAGE_SHARE;
import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.delete;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.put;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import com.workplace.global.security.JwtTokenProvider;
import com.workplace.global.tenant.TenantContext;
import com.workplace.support.IntegrationTestBase;
import com.workplace.support.TestFixtures;
import com.workplace.wiki.dto.CreatePageRequest;
import com.workplace.wiki.dto.MovePageRequest;
import com.workplace.wiki.dto.SavePageRequest;
import com.workplace.wiki.dto.WikiAiAction;
import com.workplace.wiki.dto.WikiAiRequest;
import com.workplace.wiki.exception.WikiPageEditLockedException;
import com.workplace.wiki.repository.WikiPageRepository;
import com.workplace.wiki.service.WikiAiService;
import com.workplace.wiki.service.WikiPageService;
import com.workplace.wiki.service.WikiShareAccess;
import com.workplace.wiki.service.WikiSpaceService;
import java.util.HashMap;
import java.util.Map;
import java.util.UUID;
import org.jooq.DSLContext;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.http.MediaType;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.ResultActions;
import org.springframework.test.web.servlet.request.MockHttpServletRequestBuilder;
import org.springframework.transaction.annotation.Transactional;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.ObjectMapper;

/**
 * 수정 잠금 집행(WP-3210) — 잠긴 페이지의 제목·본문·전체 폭·복원·HTML 편집/저장·AI 작성은 409 PAGE_EDIT_LOCKED 로 거절하고, 동시 편집 접근
 * 판정(collab-access)은 편집 역할을 VIEWER 로 낮춘다. 잠금은 권한이 아니라서 즐겨찾기·하위 만들기·이동·내부 동기화 저장은 그대로 된다.
 *
 * <p>@Transactional: 요청이 테스트 트랜잭션에 합류해 시드를 보고 끝나면 롤백된다. 동기화 서버는 꺼진 채(기본)라 본문 저장은 낙관적 경로를 탄다.
 */
@Transactional
class WikiPageEditLockEnforcementTest extends IntegrationTestBase {

  private static final String LOCKED_CODE = "PAGE_EDIT_LOCKED";

  @Autowired MockMvc mvc;
  @Autowired ObjectMapper om;
  @Autowired DSLContext dsl;
  @Autowired JwtTokenProvider jwt;
  @Autowired WikiSpaceService spaceService;
  @Autowired WikiPageService pageService;
  @Autowired WikiAiService aiService;
  @Autowired WikiPageRepository pages;

  private long ownerId;
  private long editorId;
  private long otherEditorId;
  private long strangerId; // 스페이스 비멤버 — 편집 공유 링크로만 들어온다
  private long spaceId;
  private long pageId;

  @BeforeEach
  void seed() {
    TenantContext.set(1L);
    ownerId = human();
    editorId = human();
    otherEditorId = human();
    strangerId = human();
    spaceId = spaceService.createTeamSpace(ownerId, "잠금집행-" + UUID.randomUUID()).id();
    spaceService.addMember(ownerId, spaceId, editorId, "EDITOR");
    spaceService.addMember(ownerId, spaceId, otherEditorId, "EDITOR");
    pageId = pageService.create(ownerId, spaceId, new CreatePageRequest(null, "제품 로드맵")).id();
    pageService.save(
        ownerId, pageId, new SavePageRequest(null, "원래 본문", versionOf(pageId), false, null));
  }

  /** 본문 PUT 은 잠금이면 409 — 본문은 그대로다. */
  @Test
  void save_body_rejected_when_locked() throws Exception {
    pageService.setEditLock(editorId, pageId, true, null);
    Map<String, Object> body = new HashMap<>();
    body.put("body", "고친 본문");
    body.put("version", versionOf(pageId));
    JsonNode res =
        json(
            call(putJson("/api/v1/wiki/pages/" + pageId, body), editorId)
                .andExpect(status().isConflict()));
    assertThat(res.get("errors").get("code").asString()).isEqualTo(LOCKED_CODE);
    assertThat(pageService.get(ownerId, pageId).body()).isEqualTo("원래 본문");
  }

  /** 본문 없는 PUT(제목만·전체 폭만)도 거절 — 값은 그대로다. */
  @Test
  void save_title_only_and_full_width_rejected_when_locked() throws Exception {
    pageService.setEditLock(editorId, pageId, true, null);
    call(putJson("/api/v1/wiki/pages/" + pageId, Map.of("title", "새 제목")), editorId)
        .andExpect(status().isConflict());
    call(putJson("/api/v1/wiki/pages/" + pageId, Map.of("fullWidth", true)), editorId)
        .andExpect(status().isConflict());
    JsonNode page = read(pageId, ownerId);
    assertThat(page.get("title").asString()).isEqualTo("제품 로드맵");
    assertThat(page.get("fullWidth").asBoolean()).isFalse();
    // 풀리면 다시 된다.
    pageService.setEditLock(editorId, pageId, false, null);
    call(putJson("/api/v1/wiki/pages/" + pageId, Map.of("title", "새 제목")), editorId)
        .andExpect(status().isOk());
  }

  /**
   * 쓰기 문장 자체의 잠금 조건(WP-3210 리뷰) — 풀린 채 읽고(requireUnlocked=true) 그 사이 잠긴 페이지면 본문 UPDATE 는 0 행, 제목·전체
   * 폭은 잠금 예외다. 값은 그대로다. 서비스 단 경합 재현은 {@code service.WikiPageEditLockRaceTest}.
   */
  @Test
  void repository_writes_guarded_by_lock_condition() {
    int version = versionOf(pageId);
    pageService.setEditLock(editorId, pageId, true, null);
    assertThat(pages.saveIfVersion(pageId, "새 제목", "고친 본문", version, editorId, true)).isZero();
    assertThatThrownBy(() -> pages.saveTitle(pageId, "새 제목", editorId, true))
        .isInstanceOf(WikiPageEditLockedException.class);
    assertThatThrownBy(() -> pages.saveFullWidth(pageId, true, true))
        .isInstanceOf(WikiPageEditLockedException.class);
    var page = pageService.get(ownerId, pageId);
    assertThat(page.title()).isEqualTo("제품 로드맵");
    assertThat(page.body()).isEqualTo("원래 본문");
    assertThat(page.fullWidth()).isFalse();
    assertThat(page.version()).isEqualTo(version);
  }

  /** 버전 복원은 잠금이면 거절 — 대상 판을 찾기 전에 막는다. */
  @Test
  void restore_rejected_when_locked() throws Exception {
    pageService.setEditLock(editorId, pageId, true, null);
    JsonNode res =
        json(
            call(post("/api/v1/wiki/pages/{id}/revisions/{v}/restore", pageId, 1), editorId)
                .andExpect(status().isConflict()));
    assertThat(res.get("errors").get("code").asString()).isEqualTo(LOCKED_CODE);
  }

  /** HTML 문서 — 편집 세션 시작·원본 저장·판 복원 모두 거절. */
  @Test
  void html_save_and_session_rejected_when_locked() throws Exception {
    long htmlId = createHtml(editorId);
    pageService.setEditLock(editorId, htmlId, true, null);
    assertCode(call(post("/api/v1/wiki/pages/{id}/html-lock", htmlId), editorId));
    Map<String, Object> body = new HashMap<>();
    body.put("html", "<p>고침</p>");
    body.put("version", versionOf(htmlId));
    assertCode(call(putJson("/api/v1/wiki/pages/" + htmlId + "/html", body), editorId));
    assertCode(call(post("/api/v1/wiki/pages/{id}/revisions/{v}/restore", htmlId, 1), editorId));
    assertThat(read(htmlId, ownerId).get("html").asString()).isEqualTo("<p>원본</p>");
  }

  /** 남이 HTML 편집 세션을 쥐고 있으면 잠글 수 없다 — 그 사람이 취소한 뒤엔 잠긴다. */
  @Test
  void lock_refused_while_other_holds_html_session() throws Exception {
    long htmlId = createHtml(editorId);
    String otherToken =
        json(call(post("/api/v1/wiki/pages/{id}/html-lock", htmlId), otherEditorId)
                .andExpect(status().isOk()))
            .get("token")
            .asString();
    JsonNode res = json(call(putLock(htmlId, true), editorId).andExpect(status().isConflict()));
    assertThat(res.get("errors").get("code").asString()).isEqualTo("HTML_LOCKED");
    assertThat(res.get("message").asString()).contains("님이 편집 중 — 저장하거나 취소한 뒤 잠글 수 있습니다");
    call(
            delete("/api/v1/wiki/pages/{id}/html-lock", htmlId).param("token", otherToken),
            otherEditorId)
        .andExpect(status().is2xxSuccessful());
    call(putLock(htmlId, true), editorId).andExpect(status().isOk());
  }

  /** 내 편집 세션이면 잠글 수 있고, 잠근 뒤 그 세션의 원본 저장은 거절된다. */
  @Test
  void html_lock_by_self_allows_locking_then_save_rejected() throws Exception {
    long htmlId = createHtml(editorId);
    JsonNode acquired =
        json(
            call(post("/api/v1/wiki/pages/{id}/html-lock", htmlId), editorId)
                .andExpect(status().isOk()));
    call(putLock(htmlId, true), editorId).andExpect(status().isOk());
    Map<String, Object> body = new HashMap<>();
    body.put("html", "<p>고침</p>");
    body.put("version", versionOf(htmlId));
    body.put("lockToken", acquired.get("token").asString());
    assertCode(call(putJson("/api/v1/wiki/pages/" + htmlId + "/html", body), editorId));
  }

  /** AI 작성은 비서 해석 전에 서비스 단에서 거절된다. */
  @Test
  void ai_compose_rejected_when_locked() {
    pageService.setEditLock(editorId, pageId, true, null);
    assertThatThrownBy(
            () ->
                aiService.startCompose(
                    editorId, pageId, new WikiAiRequest(WikiAiAction.DRAFT, "써 줘", null)))
        .isInstanceOf(WikiPageEditLockedException.class);
  }

  /** 편집자·소유자 모두 잠긴 동안 collab-access 역할이 VIEWER, 풀리면 원래대로. */
  @Test
  void collab_access_demotes_editor_when_locked() throws Exception {
    assertThat(accessRole(editorId, null)).isEqualTo("EDITOR");
    pageService.setEditLock(editorId, pageId, true, null);
    assertThat(accessRole(editorId, null)).isEqualTo("VIEWER");
    assertThat(accessRole(ownerId, null)).isEqualTo("VIEWER");
    pageService.setEditLock(editorId, pageId, false, null);
    assertThat(accessRole(editorId, null)).isEqualTo("EDITOR");
  }

  /** 편집 공유 링크 사용자도 잠금을 우회하지 못한다. */
  @Test
  void collab_access_demotes_share_editor_when_locked() throws Exception {
    String token = share(pageId);
    assertThat(accessRole(strangerId, token)).isEqualTo("EDITOR");
    pageService.setEditLock(editorId, pageId, true, null);
    assertThat(accessRole(strangerId, token)).isEqualTo("VIEWER");
  }

  /** 동기화 서버의 내부 저장(PUT /doc)은 잠금과 무관하게 받는다. */
  @Test
  void internal_doc_store_accepted_when_locked() throws Exception {
    pageService.setEditLock(editorId, pageId, true, null);
    mvc.perform(
            put("/internal/wiki/pages/{id}/doc", pageId)
                .header("Authorization", "Internal test-token")
                .header("X-Tenant-Id", "1")
                .contentType(MediaType.APPLICATION_JSON)
                .content(
                    "{\"state\":\"AQID\",\"body\":\"동기화 본문\",\"editorIds\":[" + editorId + "]}"))
        .andExpect(status().is2xxSuccessful());
    TenantContext.set(1L);
    assertThat(pageService.get(ownerId, pageId).body()).isEqualTo("동기화 본문");
  }

  /** 잠금은 권한이 아니다 — 즐겨찾기·하위 페이지 만들기·이동은 그대로 된다. */
  @Test
  void move_star_share_and_child_create_allowed_when_locked() throws Exception {
    pageService.setEditLock(editorId, pageId, true, null);
    call(put("/api/v1/wiki/pages/{id}/star", pageId), editorId)
        .andExpect(status().is2xxSuccessful());
    long childId = pageService.create(editorId, spaceId, new CreatePageRequest(pageId, "하위")).id();
    assertThat(childId).isPositive();
    long targetId = pageService.create(ownerId, spaceId, new CreatePageRequest(null, "다른 곳")).id();
    pageService.move(editorId, pageId, new MovePageRequest(targetId, 0));
    assertThat(read(pageId, ownerId).get("editLockedBy").asLong()).isEqualTo(editorId);
  }

  // ── 도우미 ─────────────────────────────────────────────────────────────

  private long human() {
    return withMembership(TestFixtures.createHuman(dsl));
  }

  private int versionOf(long id) {
    return pageService.get(ownerId, id).version();
  }

  private long createHtml(long userId) throws Exception {
    Map<String, Object> body = new HashMap<>();
    body.put("title", "회고");
    body.put("html", "<p>원본</p>");
    JsonNode page =
        json(
            call(
                    post("/api/v1/wiki/spaces/{id}/html-pages", spaceId)
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(om.writeValueAsString(body)),
                    userId)
                .andExpect(status().isCreated()));
    return page.get("id").asLong();
  }

  /** 편집 공유(워크스페이스 전체 · EDIT) 행을 직접 만들고 토큰을 돌려준다. */
  private String share(long id) {
    String token = "wsh_test" + UUID.randomUUID().toString().replace("-", "");
    dsl.insertInto(WIKI_PAGE_SHARE)
        .set(WIKI_PAGE_SHARE.PAGE_ID, id)
        .set(WIKI_PAGE_SHARE.SPACE_ID, spaceId)
        .set(WIKI_PAGE_SHARE.TOKEN, token)
        .set(WIKI_PAGE_SHARE.AUDIENCE, "WORKSPACE")
        .set(WIKI_PAGE_SHARE.PERMISSION, "EDIT")
        .set(WIKI_PAGE_SHARE.INCLUDE_CHILDREN, false)
        .set(WIKI_PAGE_SHARE.CREATED_BY, ownerId)
        .execute();
    return token;
  }

  private String accessRole(long userId, String shareToken) throws Exception {
    MockHttpServletRequestBuilder req = get("/api/v1/wiki/pages/{id}/collab-access", pageId);
    if (shareToken != null) {
      req.header(WikiShareAccess.HEADER, shareToken);
    }
    return json(call(req, userId).andExpect(status().isOk())).get("role").asString();
  }

  private void assertCode(ResultActions r) throws Exception {
    JsonNode res = json(r.andExpect(status().isConflict()));
    assertThat(res.get("errors").get("code").asString()).isEqualTo(LOCKED_CODE);
  }

  private JsonNode read(long id, long userId) throws Exception {
    return json(call(get("/api/v1/wiki/pages/{id}", id), userId).andExpect(status().isOk()));
  }

  private MockHttpServletRequestBuilder putLock(long id, boolean locked) throws Exception {
    return putJson("/api/v1/wiki/pages/" + id + "/edit-lock", Map.of("locked", locked));
  }

  private MockHttpServletRequestBuilder putJson(String path, Map<String, Object> body)
      throws Exception {
    return put(path).contentType(MediaType.APPLICATION_JSON).content(om.writeValueAsString(body));
  }

  private ResultActions call(MockHttpServletRequestBuilder req, long userId) throws Exception {
    req.header("Authorization", "Bearer " + jwt.generateAccessToken(userId, "u-" + userId, 1L));
    ResultActions r = mvc.perform(req);
    TenantContext.set(1L);
    return r;
  }

  private JsonNode json(ResultActions r) throws Exception {
    return om.readTree(r.andReturn().getResponse().getContentAsString());
  }
}
