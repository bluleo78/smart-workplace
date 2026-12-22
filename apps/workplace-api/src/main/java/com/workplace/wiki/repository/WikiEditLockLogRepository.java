package com.workplace.wiki.repository;

import static com.workplace.jooq.Tables.WIKI_PAGE_EDIT_LOCK_LOG;

import java.time.OffsetDateTime;
import java.util.List;
import lombok.RequiredArgsConstructor;
import org.jooq.DSLContext;
import org.springframework.stereotype.Repository;

/**
 * 노트 수정 잠금 켬/끔 기록(WP-3210) — wiki_page_edit_lock_log. 버전 기록(wiki_revision)은 (page_id, version) 키라
 * version 을 올리지 않는 토글을 담을 수 없어 별도 표에 두고, 버전 기록 목록이 시각 순으로 섞어 보여 준다.
 */
@Repository
@RequiredArgsConstructor
public class WikiEditLockLogRepository {
  private final DSLContext dsl;

  /** 로그 한 줄 — locked=true 면 켬, false 면 끔. */
  public record LogRow(long actorId, boolean locked, int pageVersion, OffsetDateTime createdAt) {}

  /** 토글 한 번을 남긴다. created_at 은 DB 기본값(clock_timestamp)이라 같은 트랜잭션의 켬·끔도 순서가 갈린다. */
  public void insert(long pageId, long actorId, boolean locked, int pageVersion) {
    dsl.insertInto(WIKI_PAGE_EDIT_LOCK_LOG)
        .set(WIKI_PAGE_EDIT_LOCK_LOG.PAGE_ID, pageId)
        .set(WIKI_PAGE_EDIT_LOCK_LOG.ACTOR_ID, actorId)
        .set(WIKI_PAGE_EDIT_LOCK_LOG.LOCKED, locked)
        .set(WIKI_PAGE_EDIT_LOCK_LOG.PAGE_VERSION, pageVersion)
        .execute();
  }

  /** 페이지의 로그 최신순 최대 limit 개 — 목록이 판 행과 시각으로 합쳐 자른다. */
  public List<LogRow> list(long pageId, int limit) {
    return dsl.select(
            WIKI_PAGE_EDIT_LOCK_LOG.ACTOR_ID,
            WIKI_PAGE_EDIT_LOCK_LOG.LOCKED,
            WIKI_PAGE_EDIT_LOCK_LOG.PAGE_VERSION,
            WIKI_PAGE_EDIT_LOCK_LOG.CREATED_AT)
        .from(WIKI_PAGE_EDIT_LOCK_LOG)
        .where(WIKI_PAGE_EDIT_LOCK_LOG.PAGE_ID.eq(pageId))
        .orderBy(WIKI_PAGE_EDIT_LOCK_LOG.CREATED_AT.desc(), WIKI_PAGE_EDIT_LOCK_LOG.ID.desc())
        .limit(limit)
        .fetch(
            r ->
                new LogRow(
                    r.get(WIKI_PAGE_EDIT_LOCK_LOG.ACTOR_ID),
                    r.get(WIKI_PAGE_EDIT_LOCK_LOG.LOCKED),
                    r.get(WIKI_PAGE_EDIT_LOCK_LOG.PAGE_VERSION),
                    r.get(WIKI_PAGE_EDIT_LOCK_LOG.CREATED_AT)));
  }
}
