package com.workplace.wiki;

import static com.workplace.jooq.Tables.WIKI_REVISION;
import static org.assertj.core.api.Assertions.assertThat;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.put;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import com.workplace.global.security.JwtTokenProvider;
import com.workplace.global.tenant.TenantContext;
import com.workplace.support.IntegrationTestBase;
import com.workplace.support.TestFixtures;
import com.workplace.wiki.dto.CreatePageRequest;
import com.workplace.wiki.dto.WikiPublicShareResponse;
import com.workplace.wiki.outbound.WikiDomainEvents.WikiPageEditLockChangedEvent;
import com.workplace.wiki.outbound.WikiDomainEvents.WikiPageUpdatedEvent;
import com.workplace.wiki.service.WikiPageService;
import com.workplace.wiki.service.WikiSpaceService;
import java.time.OffsetDateTime;
import java.util.Map;
import java.util.UUID;
import org.jooq.DSLContext;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.http.MediaType;
import org.springframework.test.context.event.ApplicationEvents;
import org.springframework.test.context.event.RecordApplicationEvents;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.ResultActions;
import org.springframework.test.web.servlet.request.MockHttpServletRequestBuilder;
import org.springframework.transaction.annotation.Transactional;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.ObjectMapper;

/**
 * 노트 페이지 수정 잠금 저장·토글 API(WP-3210) — {@code PUT /wiki/pages/{id}/edit-lock}. 권한은 페이지 편집 권한(EDITOR
 * 이상)이고, 켬·끔은 버전 기록 행·SSE·동기화 서버 재검증 이벤트를 남기되 같은 상태로의 토글은 아무것도 남기지 않는다.
 *
 * <p>@Transactional: 요청이 테스트 트랜잭션에 합류해 시드를 보고 끝나면 롤백된다.
 */
@Transactional
@RecordApplicationEvents
class WikiPageEditLockTest extends IntegrationTestBase {

  @Autowired MockMvc mvc;
  @Autowired ObjectMapper om;
  @Autowired DSLContext dsl;
  @Autowired JwtTokenProvider jwt;
  @Autowired WikiSpaceService spaceService;
  @Autowired WikiPageService pageService;
  @Autowired ApplicationEvents appEvents;

  private long ownerId; // 스페이스 OWNER
  private long editorId; // 스페이스 EDITOR
  private long viewerId; // 스페이스 VIEWER
  private long strangerId; // 같은 워크스페이스, 스페이스 비멤버
  private long spaceId;
  private long pageId;

  @BeforeEach
  void seed() {
    TenantContext.set(1L);
    ownerId = human();
    editorId = human();
    viewerId = human();
    strangerId = human();
    spaceId = spaceService.createTeamSpace(ownerId, "수정잠금-" + UUID.randomUUID()).id();
    spaceService.addMember(ownerId, spaceId, editorId, "EDITOR");
    spaceService.addMember(ownerId, spaceId, viewerId, "VIEWER");
    pageId = pageService.create(ownerId, spaceId, new CreatePageRequest(null, "제품 로드맵")).id();
  }

  /** 기본은 풀림 — 새 페이지의 잠금 필드는 모두 null. */
  @Test
  void default_unlocked() throws Exception {
    JsonNode page = read(pageId, editorId);
    assertThat(page.get("editLockedBy").isNull()).isTrue();
    assertThat(page.get("editLockedAt").isNull()).isTrue();
  }

  /** 편집자가 잠그면 응답·GET 모두 잠근 사람·시각을 담고(GET 은 이름까지), 본문 version 은 그대로다. */
  @Test
  void editor_locks_then_get_shows_locker() throws Exception {
    int versionBefore = read(pageId, editorId).get("version").asInt();
    JsonNode res = json(call(putLock(pageId, true), editorId).andExpect(status().isOk()));
    assertThat(res.get("editLockedBy").asLong()).isEqualTo(editorId);
    assertThat(res.get("editLockedAt").isNull()).isFalse();
    JsonNode page = read(pageId, ownerId);
    assertThat(page.get("editLockedBy").asLong()).isEqualTo(editorId);
    assertThat(page.get("editLockedAt").isNull()).isFalse();
    String name = dsl.fetchValue("select name from \"user\" where id = ?", editorId).toString();
    assertThat(page.get("editLockedByName").asString()).isEqualTo(name);
    assertThat(page.get("version").asInt()).isEqualTo(versionBefore);
  }

  /** 잠근 뒤 {locked:false} 면 풀린다. */
  @Test
  void editor_unlocks() throws Exception {
    call(putLock(pageId, true), editorId).andExpect(status().isOk());
    JsonNode res = json(call(putLock(pageId, false), editorId).andExpect(status().isOk()));
    assertThat(res.get("editLockedBy").isNull()).isTrue();
    assertThat(read(pageId, editorId).get("editLockedAt").isNull()).isTrue();
  }

  /** 보기 권한은 403, 비멤버는 404(기존 규칙). 거절된 요청은 잠금을 바꾸지 않는다. */
  @Test
  void viewer_toggle_forbidden() throws Exception {
    call(putLock(pageId, true), viewerId).andExpect(status().isForbidden());
    call(putLock(pageId, true), strangerId).andExpect(status().isNotFound());
    assertThat(read(pageId, ownerId).get("editLockedBy").isNull()).isTrue();
  }

  /** 켬·끔이 버전 기록에 행으로 남는다 — 최신순 맨 위가 끔, 그다음이 켬이고 작성자는 토글한 사람. */
  @Test
  void toggle_records_revision_rows() throws Exception {
    call(putLock(pageId, true), editorId).andExpect(status().isOk());
    call(putLock(pageId, false), ownerId).andExpect(status().isOk());
    JsonNode items =
        json(call(get("/api/v1/wiki/pages/{id}/revisions", pageId), ownerId)
                .andExpect(status().isOk()))
            .get("items");
    assertThat(items.get(0).get("reason").asString()).isEqualTo("EDIT_UNLOCK");
    assertThat(items.get(0).get("restorable").asBoolean()).isFalse();
    assertThat(items.get(0).get("editors").get(0).get("id").asLong()).isEqualTo(ownerId);
    assertThat(items.get(1).get("reason").asString()).isEqualTo("EDIT_LOCK");
    assertThat(items.get(1).get("restorable").asBoolean()).isFalse();
    assertThat(items.get(1).get("editors").get(0).get("id").asLong()).isEqualTo(editorId);
  }

  /**
   * 목록은 표시 시각(editedAt) 최신순이다(WP-3210 리뷰) — 잠그기 전에 고친 판이 잠근 뒤에 늦게 적재돼도(created_at 이 더 늦어도) 잠금 줄 아래에
   * 온다. 적재 시각으로 줄 세우면 판이 잠금 줄 위로 올라가 화면의 날짜 묶음과 어긋난다.
   */
  @Test
  void list_orders_by_edited_at_not_created_at() throws Exception {
    call(putLock(pageId, true), editorId).andExpect(status().isOk());
    OffsetDateTime now = OffsetDateTime.now();
    // 10분 전에 고친 판이 잠금 뒤(1분 뒤)에 적재된 경우.
    dsl.insertInto(WIKI_REVISION)
        .set(WIKI_REVISION.PAGE_ID, pageId)
        .set(WIKI_REVISION.VERSION, 1)
        .set(WIKI_REVISION.TITLE, "제품 로드맵")
        .set(WIKI_REVISION.BODY, "잠그기 전 본문")
        .set(WIKI_REVISION.AUTHOR_ID, ownerId)
        .set(WIKI_REVISION.EDITOR_IDS, new Long[] {ownerId})
        .set(WIKI_REVISION.REASON, "SESSION")
        .set(WIKI_REVISION.EDITED_AT, now.minusMinutes(10))
        .set(WIKI_REVISION.CREATED_AT, now.plusMinutes(1))
        .execute();
    JsonNode items =
        json(call(get("/api/v1/wiki/pages/{id}/revisions", pageId), ownerId)
                .andExpect(status().isOk()))
            .get("items");
    assertThat(items).hasSize(2);
    assertThat(items.get(0).get("reason").asString()).isEqualTo("EDIT_LOCK");
    assertThat(items.get(1).get("reason").asString()).isEqualTo("SESSION");
    assertThat(items.get(1).get("restorable").asBoolean()).isTrue();
  }

  /** 이미 잠긴 페이지를 다시 잠그면 200, 상태 그대로, 기록 행·재검증 이벤트를 새로 남기지 않는다. */
  @Test
  void toggle_same_state_is_noop() throws Exception {
    call(putLock(pageId, true), editorId).andExpect(status().isOk());
    JsonNode first = read(pageId, ownerId);
    call(putLock(pageId, true), ownerId).andExpect(status().isOk());
    // 같은 상태 토글은 SSE(WikiPageUpdatedEvent)도 새로 보내지 않는다 — 첫 잠금의 1건뿐(WP-3210 리뷰 반영).
    assertThat(
            appEvents.stream(WikiPageUpdatedEvent.class).filter(e -> e.pageId() == pageId).count())
        .isEqualTo(1);
    JsonNode second = read(pageId, ownerId);
    assertThat(second.get("editLockedBy").asLong()).isEqualTo(editorId);
    assertThat(second.get("editLockedAt")).isEqualTo(first.get("editLockedAt"));
    long lockRows =
        dsl.fetchCount(
            org.jooq.impl.DSL.table("wiki_page_edit_lock_log"),
            org.jooq.impl.DSL.field("page_id").eq(pageId));
    assertThat(lockRows).isEqualTo(1);
    // 잠금 기록은 버전 기록(wiki_revision)에 쓰지 않는다.
    assertThat(
            dsl.fetchCount(
                org.jooq.impl.DSL.table("wiki_revision"),
                org.jooq.impl.DSL.field("page_id").eq(pageId)))
        .isZero();
    assertThat(appEvents.stream(WikiPageEditLockChangedEvent.class).count()).isEqualTo(1);
    // 풀린 페이지를 다시 풀어도 마찬가지.
    call(putLock(pageId, false), editorId).andExpect(status().isOk());
    call(putLock(pageId, false), editorId).andExpect(status().isOk());
    assertThat(appEvents.stream(WikiPageEditLockChangedEvent.class).count()).isEqualTo(2);
  }

  /** 켬 뒤 SSE(WikiPageUpdatedEvent)와 재검증(WikiPageEditLockChangedEvent)이 각 한 번 나간다. */
  @Test
  void toggle_publishes_updated_and_revalidate_events() throws Exception {
    long updatedBefore =
        appEvents.stream(WikiPageUpdatedEvent.class).filter(e -> e.pageId() == pageId).count();
    call(putLock(pageId, true), editorId).andExpect(status().isOk());
    assertThat(
            appEvents.stream(WikiPageUpdatedEvent.class).filter(e -> e.pageId() == pageId).count())
        .isEqualTo(updatedBefore + 1);
    assertThat(
            appEvents.stream(WikiPageEditLockChangedEvent.class)
                .filter(e -> e.pageId() == pageId)
                .count())
        .isEqualTo(1);
  }

  /** 공개 공유 응답 레코드에는 잠금 필드가 없다(완료 기준 11) — 필드가 생기면 이 테스트가 깨져 알린다. */
  @Test
  void locked_field_absent_from_public_share() {
    assertThat(
            java.util.Arrays.stream(WikiPublicShareResponse.class.getRecordComponents())
                .map(java.lang.reflect.RecordComponent::getName))
        .noneMatch(n -> n.startsWith("editLock"));
  }

  // ── 도우미 ─────────────────────────────────────────────────────────────

  private long human() {
    return withMembership(TestFixtures.createHuman(dsl));
  }

  private JsonNode read(long id, long userId) throws Exception {
    return json(call(get("/api/v1/wiki/pages/{id}", id), userId).andExpect(status().isOk()));
  }

  private MockHttpServletRequestBuilder putLock(long id, boolean locked) throws Exception {
    return put("/api/v1/wiki/pages/{id}/edit-lock", id)
        .contentType(MediaType.APPLICATION_JSON)
        .content(om.writeValueAsString(Map.of("locked", locked)));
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
