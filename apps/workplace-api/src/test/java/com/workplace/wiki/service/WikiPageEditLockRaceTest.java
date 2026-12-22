package com.workplace.wiki.service;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import com.workplace.global.tenant.TenantContext;
import com.workplace.support.IntegrationTestBase;
import com.workplace.support.TestFixtures;
import com.workplace.wiki.dto.CreateHtmlPageRequest;
import com.workplace.wiki.dto.CreatePageRequest;
import com.workplace.wiki.dto.SavePageRequest;
import com.workplace.wiki.dto.WikiPageDetail;
import com.workplace.wiki.exception.WikiPageEditLockedException;
import java.util.UUID;
import org.jooq.DSLContext;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.transaction.annotation.Transactional;

/**
 * 잠그는 순간 저장 경합(WP-3210 리뷰) — 쓰기 경로는 페이지를 읽을 때 잠금을 보지만, 읽은 뒤 UPDATE 전에 누가 잠그면 그 판정만으로는 막지 못한다. 풀린 채
 * 읽은 상세로 저장하면 UPDATE 가 「아직 풀려 있음」을 같이 보고, 그 사이 잠겼으면 409 PAGE_EDIT_LOCKED 로 거절하는지 본다. 경합은 잠그기 전에 읽은
 * 상세(stale)를 잠근 뒤 저장 경로에 넘겨 재현한다 — 저장 경로(saveInTx·restoreInTx·saveAsSystem)가 패키지 전용이라 이 패키지에 둔다.
 *
 * <p>@Transactional: 끝나면 롤백된다. 테스트 프로필은 동기화 서버가 꺼져 있어 본문 저장은 낙관적 경로를 탄다.
 */
@Transactional
class WikiPageEditLockRaceTest extends IntegrationTestBase {

  @Autowired DSLContext dsl;
  @Autowired WikiSpaceService spaceService;
  @Autowired WikiPageService pageService;
  @Autowired WikiHtmlPageService htmlService;

  private long ownerId;
  private long editorId;
  private long spaceId;
  private long pageId;

  @BeforeEach
  void seed() {
    TenantContext.set(1L);
    ownerId = withMembership(TestFixtures.createHuman(dsl));
    editorId = withMembership(TestFixtures.createHuman(dsl));
    spaceId = spaceService.createTeamSpace(ownerId, "잠금경합-" + UUID.randomUUID()).id();
    spaceService.addMember(ownerId, spaceId, editorId, "EDITOR");
    pageId = pageService.create(ownerId, spaceId, new CreatePageRequest(null, "제품 로드맵")).id();
    pageService.save(
        ownerId,
        pageId,
        new SavePageRequest(null, "원래 본문", pageService.get(ownerId, pageId).version(), false));
  }

  /** 풀린 채 읽고 저장 직전에 잠기면 본문 저장은 잠금 409 — 본문·version 은 그대로다(version 충돌 409 가 아니다). */
  @Test
  void body_save_after_concurrent_lock_rejected() {
    WikiPageDetail stale = pageService.get(editorId, pageId);
    pageService.setEditLock(ownerId, pageId, true, null);
    SavePageRequest req = new SavePageRequest(null, "고친 본문", stale.version(), false);
    assertThatThrownBy(() -> pageService.saveInTx(stale, editorId, req))
        .isInstanceOf(WikiPageEditLockedException.class);
    WikiPageDetail now = pageService.get(ownerId, pageId);
    assertThat(now.body()).isEqualTo("원래 본문");
    assertThat(now.version()).isEqualTo(stale.version());
  }

  /** 제목만·전체 폭만 저장도 같은 경합에서 잠금 409 — 값은 그대로다. */
  @Test
  void title_and_full_width_after_concurrent_lock_rejected() {
    WikiPageDetail stale = pageService.get(editorId, pageId);
    pageService.setEditLock(ownerId, pageId, true, null);
    assertThatThrownBy(
            () ->
                pageService.saveInTx(
                    stale, editorId, new SavePageRequest("새 제목", null, null, false)))
        .isInstanceOf(WikiPageEditLockedException.class);
    assertThatThrownBy(
            () ->
                pageService.saveInTx(
                    stale, editorId, new SavePageRequest(null, null, null, false, true)))
        .isInstanceOf(WikiPageEditLockedException.class);
    WikiPageDetail now = pageService.get(ownerId, pageId);
    assertThat(now.title()).isEqualTo("제품 로드맵");
    assertThat(now.fullWidth()).isFalse();
  }

  /** HTML 문서 원본 쓰기(판 되돌리기 경로)도 같은 경합에서 잠금 409 — 원본은 그대로다. */
  @Test
  void html_write_after_concurrent_lock_rejected() {
    long htmlId =
        htmlService
            .create(editorId, spaceId, new CreateHtmlPageRequest(null, "회고", "<p>원본</p>"))
            .id();
    WikiPageDetail stale = pageService.get(editorId, htmlId);
    pageService.setEditLock(ownerId, htmlId, true, null);
    assertThatThrownBy(() -> htmlService.restoreInTx(stale, "<p>고침</p>", editorId))
        .isInstanceOf(WikiPageEditLockedException.class);
    assertThat(pageService.get(ownerId, htmlId).html()).isEqualTo("<p>원본</p>");
  }

  /** 잠금이 없으면 같은 저장이 된다 — 잠금 조건이 평소 저장을 막지 않는다. */
  @Test
  void unlocked_save_still_succeeds() {
    WikiPageDetail current = pageService.get(editorId, pageId);
    pageService.saveInTx(
        current, editorId, new SavePageRequest("새 제목", "고친 본문", current.version(), false));
    WikiPageDetail now = pageService.get(ownerId, pageId);
    assertThat(now.title()).isEqualTo("새 제목");
    assertThat(now.body()).isEqualTo("고친 본문");
  }

  /**
   * 서버 쓰기는 읽은 뒤 사람이 잠가도 그대로 쓴다(WP-3210 리뷰) — 잠금 조건은 읽은 상태가 아니라 경로(서버 쓰기 = requireUnlocked false)로
   * 정한다. saveAsSystem 이 loadUnchecked 로 풀린 상세를 읽은 뒤 잠긴 경우를, 풀린 상세를 쥔 채 잠그고 서버 경로의 저장(saveInTx,
   * false)을 불러 재현한다.
   */
  @Test
  void system_write_after_concurrent_lock_still_writes() {
    WikiPageDetail stale = pageService.get(ownerId, pageId);
    assertThat(stale.editLocked()).isFalse();
    pageService.setEditLock(editorId, pageId, true, null);
    pageService.saveInTx(
        stale,
        ownerId,
        new SavePageRequest("리포트 제목", "리포트 본문", stale.version(), false),
        null,
        false);
    pageService.saveInTx(
        stale, ownerId, new SavePageRequest(null, null, null, false, true), null, false);
    WikiPageDetail now = pageService.get(ownerId, pageId);
    assertThat(now.title()).isEqualTo("리포트 제목");
    assertThat(now.body()).isEqualTo("리포트 본문");
    assertThat(now.fullWidth()).isTrue();
    assertThat(now.editLocked()).isTrue();
  }

  /** 서버 쓰기는 이미 잠긴 페이지를 읽으면 조건 없이 쓴다(잠겨도 리포트 페이지는 계속 쓴다는 판정) — 제목·본문 모두 바뀐다. */
  @Test
  void system_write_to_locked_page_still_writes() {
    pageService.setEditLock(ownerId, pageId, true, null);
    int version = pageService.get(ownerId, pageId).version();
    pageService.saveAsSystem(
        ownerId, pageId, new SavePageRequest("리포트 제목", "리포트 본문", version, false), true, false);
    WikiPageDetail now = pageService.get(ownerId, pageId);
    assertThat(now.title()).isEqualTo("리포트 제목");
    assertThat(now.body()).isEqualTo("리포트 본문");
    assertThat(now.editLocked()).isTrue();
  }
}
