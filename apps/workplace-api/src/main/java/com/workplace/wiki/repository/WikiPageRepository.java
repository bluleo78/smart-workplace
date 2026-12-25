package com.workplace.wiki.repository;

import static com.workplace.jooq.Tables.USER;
import static com.workplace.jooq.Tables.WIKI_PAGE;
import static com.workplace.jooq.Tables.WIKI_PAGE_BODY_HISTORY;
import static com.workplace.jooq.Tables.WIKI_PAGE_SHARE;
import static com.workplace.jooq.Tables.WIKI_PAGE_SHARE_EXCLUSION;
import static com.workplace.jooq.Tables.WIKI_SPACE;

import com.workplace.global.share.WikiSpaceMembership;
import com.workplace.global.util.Texts;
import com.workplace.jooq.tables.User;
import com.workplace.wiki.dto.WikiBacklink;
import com.workplace.wiki.dto.WikiMentionRef;
import com.workplace.wiki.dto.WikiPageCard;
import com.workplace.wiki.dto.WikiPageDetail;
import com.workplace.wiki.dto.WikiPageKind;
import com.workplace.wiki.dto.WikiPageSummary;
import com.workplace.wiki.dto.WikiSearchResult;
import com.workplace.wiki.dto.WikiTreeShare;
import com.workplace.wiki.exception.WikiPageEditLockedException;
import com.workplace.wiki.exception.WikiPageNotFoundException;
import com.workplace.wiki.service.WikiHtmlText;
import com.workplace.wiki.service.WikiPlainText;
import java.time.OffsetDateTime;
import java.util.ArrayList;
import java.util.Collection;
import java.util.Collections;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.UUID;
import java.util.stream.LongStream;
import java.util.stream.Stream;
import lombok.RequiredArgsConstructor;
import org.jooq.CommonTableExpression;
import org.jooq.Condition;
import org.jooq.DSLContext;
import org.jooq.Field;
import org.jooq.Record;
import org.jooq.SelectOnConditionStep;
import org.jooq.SelectSelectStep;
import org.jooq.impl.DSL;
import org.springframework.stereotype.Repository;

/** wiki_page 접근. 트리는 (space_id, parent_id, position) 기준. */
@Repository
@RequiredArgsConstructor
public class WikiPageRepository {
  private final DSLContext dsl;

  /** 형제 중 최대 position+1 (말단 추가용). */
  public int nextPosition(long spaceId, Long parentId) {
    Integer max =
        dsl.select(org.jooq.impl.DSL.max(WIKI_PAGE.POSITION))
            .from(WIKI_PAGE)
            .where(WIKI_PAGE.SPACE_ID.eq(spaceId))
            .and(parentId == null ? WIKI_PAGE.PARENT_ID.isNull() : WIKI_PAGE.PARENT_ID.eq(parentId))
            .fetchOne(0, Integer.class);
    return max == null ? 0 : max + 1;
  }

  public long insert(long spaceId, Long parentId, String title, int position) {
    return insert(spaceId, parentId, title, position, WikiPageKind.NOTE);
  }

  /** 종류를 정해 만든다(WP-1307). HTML 문서는 원본 없이 만들고 곧바로 {@link #saveHtmlIfVersion} 으로 첫 원본을 넣는다. */
  public long insert(long spaceId, Long parentId, String title, int position, WikiPageKind kind) {
    return dsl.insertInto(WIKI_PAGE)
        .set(WIKI_PAGE.SPACE_ID, spaceId)
        .set(WIKI_PAGE.PARENT_ID, parentId)
        .set(WIKI_PAGE.TITLE, title)
        .set(WIKI_PAGE.POSITION, position)
        .set(WIKI_PAGE.KIND, kind.name())
        .returning(WIKI_PAGE.ID)
        .fetchOne()
        .getId();
  }

  /**
   * 공간의 전체 페이지(경량, 본문 제외) — 클라이언트 트리 구성용. 페이지 자신의 공유(WP-579)를 LEFT JOIN 으로 함께 싣는다(페이지당 공유는 하나라 행이
   * 늘지 않는다). 만료된 공유도 싣는다 — 공유 창이 보여 주는 상태와 트리 표시가 어긋나지 않게. 상위 공유 제외 표시(WP-987)도 EXISTS 로 함께
   * 싣는다(WP-1031 — 이동 경고가 제외된 페이지·조상에서 상속을 멈추게).
   */
  public List<WikiPageSummary> listBySpace(long spaceId) {
    Field<Boolean> excluded =
        DSL.field(
            DSL.exists(
                DSL.selectOne()
                    .from(WIKI_PAGE_SHARE_EXCLUSION)
                    .where(WIKI_PAGE_SHARE_EXCLUSION.PAGE_ID.eq(WIKI_PAGE.ID))));
    // 만료 판정은 DB 시계로 한다 — 접근 판정(stopsInheritance)과 같은 기준이라 앱 시계와 어긋나지 않는다(WP-1043).
    Field<Boolean> expired = DSL.field(WikiShareRepository.expired());
    return dsl.select(
            WIKI_PAGE.ID,
            WIKI_PAGE.PARENT_ID,
            WIKI_PAGE.TITLE,
            WIKI_PAGE.POSITION,
            WIKI_PAGE.AI_LAST_USED_AT,
            WIKI_PAGE.AI_LAST_ACTION,
            WIKI_PAGE_SHARE.AUDIENCE,
            WIKI_PAGE_SHARE.INCLUDE_CHILDREN,
            expired,
            excluded,
            WIKI_PAGE.KIND)
        .from(WIKI_PAGE)
        .leftJoin(WIKI_PAGE_SHARE)
        .on(WIKI_PAGE_SHARE.PAGE_ID.eq(WIKI_PAGE.ID))
        .where(WIKI_PAGE.SPACE_ID.eq(spaceId))
        // 기존 동률 위치도 ID로 순서를 고정해 트리를 다시 조회할 때 형제 순서가 흔들리지 않게 한다(WP-1438).
        .orderBy(
            WIKI_PAGE.PARENT_ID.asc().nullsFirst(), WIKI_PAGE.POSITION.asc(), WIKI_PAGE.ID.asc())
        .fetch(
            r ->
                new WikiPageSummary(
                    r.get(WIKI_PAGE.ID),
                    r.get(WIKI_PAGE.PARENT_ID),
                    r.get(WIKI_PAGE.TITLE),
                    r.get(WIKI_PAGE.POSITION),
                    r.get(WIKI_PAGE.AI_LAST_USED_AT),
                    r.get(WIKI_PAGE.AI_LAST_ACTION),
                    r.get(WIKI_PAGE_SHARE.AUDIENCE) == null
                        ? null
                        : new WikiTreeShare(
                            r.get(WIKI_PAGE_SHARE.AUDIENCE),
                            r.get(WIKI_PAGE_SHARE.INCLUDE_CHILDREN),
                            Boolean.TRUE.equals(r.get(expired))),
                    Boolean.TRUE.equals(r.get(excluded)),
                    WikiPageKind.of(r.get(WIKI_PAGE.KIND))));
  }

  /**
   * 이 페이지 자신이 공유 중인지(WP-579) — 상세 응답의 {@code shared}. 서브쿼리라 CTE({@link
   * #findDetailRecordingBase})·단건 조회 어디에나 같은 컬럼으로 붙는다. 만료된 공유는 링크로 열리지 않으므로 빼고(WP-1086 — 토큰 판정과 같은
   * DB 시계), 따로 {@link #SHARE_EXPIRED} 로 알린다.
   */
  private static final Field<Boolean> SHARED =
      DSL.field(
              DSL.exists(
                  DSL.selectOne()
                      .from(WIKI_PAGE_SHARE)
                      .where(WIKI_PAGE_SHARE.PAGE_ID.eq(WIKI_PAGE.ID))
                      .and(WikiShareRepository.notExpired())))
          .as("shared");

  /**
   * 이 페이지의 공유가 만료됐는지(WP-1086) — 상세 응답의 {@code shareExpired}. 만료된 공유도 설정은 남아 공유 창에서 고칠 수 있으므로 헤더가
   * 「공유 만료」로 알린다. 트리의 만료 판정({@link #listBySpace})과 같은 조건({@link WikiShareRepository#expired()})이다.
   */
  private static final Field<Boolean> SHARE_EXPIRED =
      DSL.field(
              DSL.exists(
                  DSL.selectOne()
                      .from(WIKI_PAGE_SHARE)
                      .where(WIKI_PAGE_SHARE.PAGE_ID.eq(WIKI_PAGE.ID))
                      .and(WikiShareRepository.expired())))
          .as("share_expired");

  /** 상세 응답의 본문·version 밖 컬럼 — {@link #findDetailWithBody} 처럼 본문 TEXT 를 읽지 않는 조회가 쓴다. */
  private static final List<Field<?>> DETAIL_META_FIELDS =
      List.of(
          WIKI_PAGE.ID,
          WIKI_PAGE.SPACE_ID,
          WIKI_PAGE.PARENT_ID,
          WIKI_PAGE.TITLE,
          WIKI_PAGE.UPDATED_BY,
          WIKI_PAGE.UPDATED_AT,
          WIKI_PAGE.AI_LAST_USED_AT,
          WIKI_PAGE.AI_LAST_ACTION,
          WIKI_PAGE.FULL_WIDTH,
          WIKI_PAGE.KIND,
          WIKI_PAGE.EDIT_LOCKED_BY,
          WIKI_PAGE.EDIT_LOCKED_AT,
          SHARED,
          SHARE_EXPIRED);

  /** 상세 응답 컬럼 — {@link #findDetail} 과 {@link #findDetailRecordingBase} 가 공유한다. */
  private static final List<Field<?>> DETAIL_FIELDS =
      Stream.concat(
              DETAIL_META_FIELDS.stream(),
              Stream.of(WIKI_PAGE.BODY, WIKI_PAGE.VERSION, WIKI_PAGE.HTML_SOURCE))
          .toList();

  public Optional<WikiPageDetail> findDetail(long pageId) {
    return dsl.select(DETAIL_FIELDS)
        .from(WIKI_PAGE)
        .where(WIKI_PAGE.ID.eq(pageId))
        .fetchOptional(r -> detailOf(r, r.get(WIKI_PAGE.BODY), r.get(WIKI_PAGE.VERSION)));
  }

  /**
   * 페이지 상세 조회 + 그 판의 기준본 기록을 한 SQL 문(데이터 변경 CTE)으로 한다. 한 문장은 한 스냅샷이라 응답의 (version, body) 와 기록되는
   * (version, body) 가 동시 저장과 겹쳐도 같은 판이고, 읽은 본문 TEXT 를 DB 로 되보내지 않으며 왕복도 한 번이다. 기록은 UPSERT: 이미 있으면
   * 본문은 두고 read_at 만 갱신한다(다시 읽으면 보관 연장만, 저장 응답의 제출 본문 보존). 직전 갱신이 {@link
   * WikiBodyHistoryRepository#REFRESH_THROTTLE} 안이면 행을 건드리지 않는다. 페이지가 없으면(또는 RLS 로 안 보이면) 아무것도 기록하지
   * 않고 빈 값.
   *
   * <pre>
   * WITH p AS (SELECT 상세 컬럼(DETAIL_COLUMNS) FROM wiki_page WHERE id = :pageId),
   *      rec AS (INSERT INTO wiki_page_body_history (page_id, version, body) SELECT id, version, body FROM p
   *              ON CONFLICT (page_id, version) DO UPDATE SET read_at = now() WHERE read_at < :cutoff RETURNING page_id)
   * SELECT * FROM p
   * </pre>
   */
  public Optional<WikiPageDetail> findDetailRecordingBase(long pageId) {
    var h = WIKI_PAGE_BODY_HISTORY;
    CommonTableExpression<Record> p =
        DSL.name("p").as(DSL.select(DETAIL_FIELDS).from(WIKI_PAGE).where(WIKI_PAGE.ID.eq(pageId)));
    // tenant_id 는 넣지 않는다 — 기존 기록처럼 GUC 기본값으로 채워지고 RLS WITH CHECK 를 받는다.
    CommonTableExpression<?> rec =
        DSL.name("rec")
            .as(
                DSL.insertInto(h, h.PAGE_ID, h.VERSION, h.BODY)
                    .select(
                        DSL.select(
                                p.field(WIKI_PAGE.ID),
                                p.field(WIKI_PAGE.VERSION),
                                p.field(WIKI_PAGE.BODY))
                            .from(p))
                    .onConflict(h.PAGE_ID, h.VERSION)
                    .doUpdate()
                    .set(h.READ_AT, DSL.currentOffsetDateTime())
                    .where(WikiBodyHistoryRepository.readAtStale())
                    .returning(h.PAGE_ID));
    return dsl.with(p)
        .with(rec)
        .select(p.fields())
        .from(p)
        .fetchOptional(
            r -> detailOf(r, r.get(p.field(WIKI_PAGE.BODY)), r.get(p.field(WIKI_PAGE.VERSION))));
  }

  /**
   * 상세 조회 — body·version 은 호출자가 이미 아는 값으로 채운다(본문 TEXT 를 읽지 않는다). 동기화 서버 위임 저장의 응답처럼 저장된
   * body·version 을 따로 받아 두었을 때 쓴다.
   */
  public Optional<WikiPageDetail> findDetailWithBody(long pageId, String body, int version) {
    return dsl.select(DETAIL_META_FIELDS)
        .from(WIKI_PAGE)
        .where(WIKI_PAGE.ID.eq(pageId))
        .fetchOptional(r -> detailOf(r, body, version));
  }

  /**
   * 상세 행 → DTO(body·version 은 인자로). {@link #findDetailRecordingBase} 는 CTE 행을 넘기므로 {@code
   * WIKI_PAGE.*} 필드는 jOOQ 의 비한정 이름 폴백으로 찾는다 — CTE 에 같은 이름 컬럼이 둘 생기면(조인 등) 모호해져 깨진다.
   */
  private static WikiPageDetail detailOf(Record r, String body, int version) {
    return new WikiPageDetail(
        r.get(WIKI_PAGE.ID),
        r.get(WIKI_PAGE.SPACE_ID),
        r.get(WIKI_PAGE.PARENT_ID),
        r.get(WIKI_PAGE.TITLE),
        body,
        version,
        r.get(WIKI_PAGE.UPDATED_BY),
        r.get(WIKI_PAGE.UPDATED_AT),
        r.get(WIKI_PAGE.AI_LAST_USED_AT),
        r.get(WIKI_PAGE.AI_LAST_ACTION),
        Boolean.TRUE.equals(r.get(SHARED)),
        Boolean.TRUE.equals(r.get(SHARE_EXPIRED)),
        r.get(WIKI_PAGE.FULL_WIDTH),
        WikiPageKind.of(r.get(WIKI_PAGE.KIND)),
        // 원본 HTML 은 상세 컬럼(DETAIL_FIELDS)으로 읽은 행에만 있다 — 본문을 읽지 않는 조회(findDetailWithBody)는 노트 전용 경로라
        // null.
        r.field(WIKI_PAGE.HTML_SOURCE.getName()) != null ? r.get(WIKI_PAGE.HTML_SOURCE) : null,
        // 수정자 이름은 노트를 여는 조회(WikiPageService.get/read)만 채운다(WP-1483).
        null,
        // WP-3210: 수정 잠금 — 잠근 사람·시각, 이름은 조회 쪽에서 얹는다.
        r.get(WIKI_PAGE.EDIT_LOCKED_BY),
        r.get(WIKI_PAGE.EDIT_LOCKED_AT),
        null);
  }

  /** 페이지 제목과 스페이스 이름(채팅 앱 링크 카드, WP-896) — 본문은 읽지 않는다. 권한은 호출자가 spaceId 로 확인한다. */
  public Optional<TitleInSpace> findTitleInSpace(long pageId) {
    return dsl.select(WIKI_PAGE.SPACE_ID, WIKI_PAGE.TITLE, WIKI_SPACE.NAME)
        .from(WIKI_PAGE)
        .join(WIKI_SPACE)
        .on(WIKI_SPACE.ID.eq(WIKI_PAGE.SPACE_ID))
        .where(WIKI_PAGE.ID.eq(pageId))
        .fetchOptional(
            r ->
                new TitleInSpace(
                    r.get(WIKI_PAGE.SPACE_ID), r.get(WIKI_PAGE.TITLE), r.get(WIKI_SPACE.NAME)));
  }

  /** {@link #findTitleInSpace} 결과. */
  public record TitleInSpace(long spaceId, String title, String spaceName) {}

  /** 공간 id 만 빠르게(인가 해석용). */
  public Optional<Long> findSpaceId(long pageId) {
    return dsl.select(WIKI_PAGE.SPACE_ID)
        .from(WIKI_PAGE)
        .where(WIKI_PAGE.ID.eq(pageId))
        .fetchOptional(WIKI_PAGE.SPACE_ID);
  }

  /**
   * 이 트랜잭션의 잠금 대기를 2초로 줄인다(WP-3524). 확인 저장을 부른 동기화 서버의 제한 시간(최소 3초)이 지난 뒤에 커밋하면 "저장 안 됨"으로 답한 내용이
   * DB 에만 남는다. 기본값(10초)보다 짧게 끊어 잠금 하나를 오래 기다리지 않는다(잠금마다의 상한이라, 합까지 묶는 전체 기한은 {@code commitWithinMs}
   * 가 맡는다). 트랜잭션이 끝나면 원래 값으로 돌아간다.
   */
  public void limitLockWaitForCheckedStore() {
    dsl.execute("set local lock_timeout = '2s'");
  }

  /**
   * 노트 행을 트랜잭션 끝까지 잠그고 그 공간 id 를 돌려준다(WP-3416). 다른 트랜잭션(스페이스 이동·삭제)이 행을 쥐고 있으면 그 커밋을 기다린 뒤 최신 행의 값을
   * 돌려주며, 그 사이 지워졌으면 비어 있다. FOR UPDATE 가 아닌 NO KEY UPDATE 는 첨부·백링크 FK 의 KEY SHARE 와 부딪히지 않게 하려는
   * 것이다. 잠금이 남아야 뜻이 있으므로 트랜잭션 안에서 부른다.
   */
  public Optional<Long> lockSpaceId(long pageId) {
    return dsl.select(WIKI_PAGE.SPACE_ID)
        .from(WIKI_PAGE)
        .where(WIKI_PAGE.ID.eq(pageId))
        .forNoKeyUpdate()
        .fetchOptional(WIKI_PAGE.SPACE_ID);
  }

  /** 검색 평문 백필(WP-1243) 대상 한 행 — 읽은 판(version)이 그대로일 때만 채운다. */
  public record SearchTextSource(long id, int version, String body) {}

  /**
   * 검색 평문이 아직 없는 페이지를 id 순으로 limit 개(부분 인덱스 {@code idx_wiki_page_search_text_missing}). 지금
   * 테넌트(GUC)의 행만 보인다(RLS).
   */
  public List<SearchTextSource> findMissingSearchText(int limit) {
    return dsl.select(WIKI_PAGE.ID, WIKI_PAGE.VERSION, WIKI_PAGE.BODY)
        .from(WIKI_PAGE)
        .where(WIKI_PAGE.SEARCH_TEXT.isNull())
        .orderBy(WIKI_PAGE.ID)
        .limit(limit)
        .fetch(r -> new SearchTextSource(r.value1(), r.value2(), r.value3()));
  }

  /**
   * 백필한 검색 평문을 채운다 — 아직 비어 있고 읽은 뒤 본문이 바뀌지 않았을 때만(본문 저장은 늘 version 을 올린다). 사이에 저장이 끼었으면 그 저장이 이미
   * 평문을 썼으므로 덮지 않는다. version·수정 시각·수정자는 건드리지 않는다(사람이 고친 것이 아니다).
   *
   * @return 채웠으면 true
   */
  public boolean fillSearchText(long pageId, int version, String searchText) {
    return dsl.update(WIKI_PAGE)
            .set(WIKI_PAGE.SEARCH_TEXT, searchText)
            .where(WIKI_PAGE.ID.eq(pageId))
            .and(WIKI_PAGE.VERSION.eq(version))
            .and(WIKI_PAGE.SEARCH_TEXT.isNull())
            .execute()
        > 0;
  }

  /** 부모 id(최상위면 null) — 이동 전 위치를 기억해 공유 범위 변화를 계산할 때 쓴다. 페이지가 있는지는 호출자가 이미 확인했다. */
  public Long findParentId(long pageId) {
    return dsl.select(WIKI_PAGE.PARENT_ID)
        .from(WIKI_PAGE)
        .where(WIKI_PAGE.ID.eq(pageId))
        .fetchOne(WIKI_PAGE.PARENT_ID);
  }

  /** 링크 미리보기 원본(WP-895) — 제목과 본문 앞부분. */
  public record PreviewSource(String title, String bodyHead) {}

  /**
   * 링크 미리보기 원본 — 제목과 본문 앞 bodyChars 글자만(DB 에서 자른다 — 긴 노트 전체를 읽지 않게). 공유 링크 HTML 을 낼 때마다 불리므로 상세
   * 조회({@link #findDetail})의 다른 컬럼·하위 질의는 읽지 않는다.
   */
  public Optional<PreviewSource> findPreviewSource(long pageId, int bodyChars) {
    return dsl.select(WIKI_PAGE.TITLE, DSL.left(WIKI_PAGE.BODY, bodyChars))
        .from(WIKI_PAGE)
        .where(WIKI_PAGE.ID.eq(pageId))
        .fetchOptional(r -> new PreviewSource(r.value1(), r.value2()));
  }

  /** 마지막 수정 시각만(없으면 빈 값) — 리포트 「AI 작성」 표지 시각을 정할 때 본문까지 읽지 않으려고 쓴다(WP-1486). */
  public Optional<OffsetDateTime> findUpdatedAt(long pageId) {
    return dsl.select(WIKI_PAGE.UPDATED_AT)
        .from(WIKI_PAGE)
        .where(WIKI_PAGE.ID.eq(pageId))
        .fetchOptional(WIKI_PAGE.UPDATED_AT);
  }

  /** 제목만(없으면 빈 값) — 공유 기록 문구·변경 이벤트 제목처럼 제목만 필요한 곳에서 쓴다. */
  public Optional<String> findTitle(long pageId) {
    return dsl.select(WIKI_PAGE.TITLE)
        .from(WIKI_PAGE)
        .where(WIKI_PAGE.ID.eq(pageId))
        .fetchOptional(WIKI_PAGE.TITLE);
  }

  /**
   * 낙관적 동시성 저장: version 일치할 때만 갱신하고 version+1. 영향 행수 반환(0 이면 충돌). 검색 평문(WP-1243)도 같은 UPDATE 로 바꾼다 —
   * 본문을 쓰는 곳은 이것과 {@link #saveDerivedBody} 둘뿐이라(REST 저장·AI 적용·복원·동기화 서버 저장이 모두 여기로 온다) 색인이 본문과 어긋나지
   * 않는다.
   *
   * <p>WP-3210: requireUnlocked 면 수정 잠금이 풀린 행만 바꾼다 — 잠금 토글은 version 을 올리지 않으므로, 읽을 때 풀려 있던 페이지를 저장
   * 도중 누가 잠가도 version 검사만으로는 막지 못한다. 잠금 판정을 쓰기와 같은 문장에 넣어 그 사이 잠금을 놓치지 않는다. 0 이면 호출자가 잠금·version 중
   * 무엇 때문인지 가린다.
   *
   * <p>WP-3339: title 이 null 이면 제목 컬럼을 그대로 둔다(자기 자신으로 set). 제목만 바꾸는 저장은 version 을 올리지 않아 version
   * 검사로는 알 수 없으므로, 앞서 읽은 제목을 다시 쓰면 그 사이 커밋된 새 제목이 사라진다. 자기 대입은 행 잠금을 기다린 뒤 최신 행으로 다시 계산되어 그 제목이
   * 남는다.
   *
   * @param title 바꿀 제목 — null 이면 유지
   * @param requireUnlocked 사람 경로면 true — 수정 잠금을 무시하는 서버 쓰기(saveAsSystem)는 false
   */
  public int saveIfVersion(
      long pageId,
      String title,
      String body,
      int expectedVersion,
      long editorId,
      boolean requireUnlocked) {
    return dsl.update(WIKI_PAGE)
        .set(WIKI_PAGE.TITLE, titleOrKeep(title))
        .set(WIKI_PAGE.BODY, body)
        .set(WIKI_PAGE.SEARCH_TEXT, WikiPlainText.fromMarkdown(body))
        .set(WIKI_PAGE.VERSION, WIKI_PAGE.VERSION.plus(1))
        .set(WIKI_PAGE.UPDATED_BY, editorId)
        .set(WIKI_PAGE.UPDATED_AT, org.jooq.impl.DSL.currentOffsetDateTime())
        .where(WIKI_PAGE.ID.eq(pageId))
        .and(WIKI_PAGE.VERSION.eq(expectedVersion))
        .and(unlockedIf(requireUnlocked))
        .execute();
  }

  /** 저장이 제목 컬럼에 넣을 값(WP-3339) — null 이면 컬럼 자신이다. 제목을 안 실은 저장은 읽어 둔 값이 아니라 지금 행의 값을 둔다. */
  private static Field<String> titleOrKeep(String title) {
    return title != null ? DSL.val(title, WIKI_PAGE.TITLE) : WIKI_PAGE.TITLE;
  }

  /**
   * 수정 잠금 쓰기 조건(WP-3210) — requireUnlocked 면 「아직 풀려 있음」, 아니면 조건 없음. 읽은 뒤 잠긴 페이지에 쓰기가 끼어들지 않게 UPDATE
   * 의 WHERE 에 붙인다.
   */
  private static Condition unlockedIf(boolean requireUnlocked) {
    return requireUnlocked ? WIKI_PAGE.EDIT_LOCKED_BY.isNull() : DSL.noCondition();
  }

  /**
   * 잠금 조건을 건 쓰기가 0 행일 때 원인이 수정 잠금이면 409 로 던진다(WP-3210). 본문·HTML 원본·제목 저장이 함께 쓴다 — 잠기지 않았으면 그냥 돌아오고,
   * 호출자가 자기 예외(version 충돌·없는 페이지 등)로 이어 간다.
   *
   * @throws WikiPageEditLockedException 지금 수정 잠금이 켜져 있을 때
   */
  public void throwIfEditLocked(long pageId) {
    if (isEditLocked(pageId)) {
      throw new WikiPageEditLockedException(pageId);
    }
  }

  /**
   * HTML 문서 저장(WP-1307): version 일치할 때만 원본 HTML·뽑은 글자(body)·검색 평문을 함께 바꾸고 version+1. 영향 행수(0 이면
   * 충돌). 종류가 HTML 인 행만 바꾼다 — 노트 행을 이 경로로 덮지 않게(종류 판정은 서비스가 먼저 하지만 SQL 에서도 막는다).
   *
   * <p>WP-1308: 편집 잠금도 같은 문장에서 본다 — lockToken 과 다른 편집 세션의 살아 있는 잠금이 있으면 바꾸지 않는다(0). 따로 읽고 쓰면 그 사이에
   * 잡힌 잠금을 놓친다. 0 이면 호출자가 잠금·version 중 무엇 때문인지 가린다.
   *
   * <p>WP-3210: 수정 잠금이 풀린 행만 바꾼다(EDIT_LOCKED_BY IS NULL, {@link #saveIfVersion} 와 같은 이유) — HTML 원본
   * 쓰기(만들기·저장·되돌리기)는 모두 사람 경로라 잠금을 무시하는 서버 쓰기가 없어 조건을 늘 건다.
   *
   * <p>WP-3339: title 이 null 이면 제목 컬럼을 그대로 둔다({@link #saveIfVersion} 와 같은 이유).
   *
   * @param title 바꿀 제목 — null 이면 유지
   * @param text 원본에서 뽑은 본문 글자(줄 유지) — body 에 두어 검색·요약·미리보기가 태그 대신 글자를 읽게 한다
   * @param lockToken 저장하는 편집 세션(없으면 null — 살아 있는 잠금이 하나라도 있으면 막힌다)
   * @param lockCutoff 이보다 오래전에 마지막으로 입력한 잠금은 풀린 것으로 본다
   */
  public int saveHtmlIfVersion(
      long pageId,
      String title,
      String html,
      String text,
      int expectedVersion,
      long editorId,
      UUID lockToken,
      OffsetDateTime lockCutoff) {
    return dsl.update(WIKI_PAGE)
        .set(WIKI_PAGE.TITLE, titleOrKeep(title))
        .set(WIKI_PAGE.HTML_SOURCE, html)
        .set(WIKI_PAGE.BODY, text)
        // 뽑은 글자는 이미 평문이다 — 마크다운 정리(fromMarkdown)를 거치면 화면 글자의 '*'·'#'·'<…>' 등이 지워져 검색에 빠진다. 공백만 접는다.
        .set(WIKI_PAGE.SEARCH_TEXT, WikiHtmlText.oneLine(text))
        .set(WIKI_PAGE.VERSION, WIKI_PAGE.VERSION.plus(1))
        .set(WIKI_PAGE.UPDATED_BY, editorId)
        .set(WIKI_PAGE.UPDATED_AT, org.jooq.impl.DSL.currentOffsetDateTime())
        .where(WIKI_PAGE.ID.eq(pageId))
        .and(WIKI_PAGE.KIND.eq(WikiPageKind.HTML.name()))
        .and(WIKI_PAGE.VERSION.eq(expectedVersion))
        .and(WikiHtmlLockRepository.noOtherLiveLock(WIKI_PAGE.ID, lockToken, lockCutoff))
        .and(WIKI_PAGE.EDIT_LOCKED_BY.isNull())
        .execute();
  }

  /** 페이지 종류(WP-1307) — 없거나 RLS 로 안 보이면 empty. 동기화 서버 경로가 HTML 문서를 거절할 때 쓴다(본문을 읽지 않는다). */
  public Optional<WikiPageKind> findKind(long pageId) {
    return dsl.select(WIKI_PAGE.KIND)
        .from(WIKI_PAGE)
        .where(WIKI_PAGE.ID.eq(pageId))
        .fetchOptional(r -> WikiPageKind.of(r.value1()));
  }

  /**
   * 제목만 저장(WP-290) — 버전 검사도 version 증가도 없다(나중 값 우선). version 은 파생 body 갱신 순번이라 제목과 무관하고, 동시 편집 중에는
   * 수 초마다 올라 검사하면 제목 저장이 409 를 자주 맞는다.
   *
   * @param requireUnlocked 사람 경로면 true — 그 사이 잠기면 바꾸지 않고 409(WP-3210). 서버 쓰기는 false
   * @throws WikiPageNotFoundException 페이지가 없거나 RLS 로 보이지 않을 때
   * @throws WikiPageEditLockedException requireUnlocked 인데 그 사이 잠겼을 때
   */
  public void saveTitle(long pageId, String title, long editorId, boolean requireUnlocked) {
    int n =
        dsl.update(WIKI_PAGE)
            .set(WIKI_PAGE.TITLE, title)
            .set(WIKI_PAGE.UPDATED_BY, editorId)
            .set(WIKI_PAGE.UPDATED_AT, org.jooq.impl.DSL.currentOffsetDateTime())
            .where(WIKI_PAGE.ID.eq(pageId))
            .and(unlockedIf(requireUnlocked))
            .execute();
    if (n == 0) {
      if (requireUnlocked) {
        throwIfEditLocked(pageId);
      }
      throw new WikiPageNotFoundException(pageId);
    }
  }

  /**
   * 「전체 폭」 설정만 저장(WP-793) — 보기 설정이라 version·수정자·수정 시각을 건드리지 않는다(바꿔도 「누가 언제 고쳤나」·버전 기록의 정적 간격 기준이
   * 움직이지 않게). 제목처럼 나중 값 우선.
   *
   * <p>먼저 행을 잠그고 지금 값을 읽어 비교한다. 값이 다를 때만 바꾸는 조건부 UPDATE 하나로 합치지 않는다 — 앞 요청이 커밋 전이면 WHERE 가 옛 행으로
   * 판정되어 기다리지 않고 0 행으로 끝나, 나중 값이 버려진다(WP-3413). 트랜잭션 안에서 불러야 잠금이 UPDATE 까지 이어진다.
   *
   * @param requireUnlocked 사람 경로면 true — 그 사이 잠기면 바꾸지 않고 409(WP-3210). 서버 쓰기는 false
   * @throws WikiPageNotFoundException 페이지가 없거나 RLS 로 보이지 않을 때
   * @throws WikiPageEditLockedException requireUnlocked 인데 그 사이 잠겼고 값을 바꾸려 할 때
   * @return 실제로 바꿨으면 true, 이미 그 값이면 false
   */
  public boolean saveFullWidth(long pageId, boolean fullWidth, boolean requireUnlocked) {
    var now =
        dsl.select(WIKI_PAGE.FULL_WIDTH, WIKI_PAGE.EDIT_LOCKED_BY)
            .from(WIKI_PAGE)
            .where(WIKI_PAGE.ID.eq(pageId))
            .forNoKeyUpdate()
            .fetchOptional()
            .orElseThrow(() -> new WikiPageNotFoundException(pageId));
    if (now.get(WIKI_PAGE.FULL_WIDTH) == fullWidth) {
      return false;
    }
    if (requireUnlocked && now.get(WIKI_PAGE.EDIT_LOCKED_BY) != null) {
      throw new WikiPageEditLockedException(pageId);
    }
    // 행을 쥐고 있으므로 위에서 본 값이 그대로다 — 조건 없이 바꾼다.
    dsl.update(WIKI_PAGE)
        .set(WIKI_PAGE.FULL_WIDTH, fullWidth)
        .where(WIKI_PAGE.ID.eq(pageId))
        .execute();
    return true;
  }

  /**
   * 수정 잠금 저장(WP-3210) — lockedBy 가 null 이면 풀고, 아니면 지금 시각으로 건다. 잠금은 보기 설정처럼 본문 판이 아니므로
   * version·수정자·수정 시각을 건드리지 않는다({@link #saveFullWidth} 와 같게).
   *
   * <p>조건 없이 바꾼다 — 「이미 그 상태」 판정은 호출자가 노트 행을 잠근 뒤 읽은 값으로 끝낸다. 그래서 겹친 켜기·끄기는 나중 요청이 남는다(WP-3416).
   * 트랜잭션 안에서, 행을 쥔 채 부른다.
   *
   * <p>바꾼 행의 version 을 돌려준다 — 잠금 기록에는 행을 쥔 뒤의 버전이 남아야 한다. 먼저 읽어 둔 버전은 겹친 본문 저장이 커밋되면 옛
   * 값이다(WP-3413).
   *
   * @return 그 행의 version
   * @throws WikiPageNotFoundException 페이지가 없거나 RLS 로 보이지 않을 때
   */
  public int saveEditLock(long pageId, Long lockedBy) {
    return dsl.update(WIKI_PAGE)
        .set(WIKI_PAGE.EDIT_LOCKED_BY, lockedBy)
        .set(
            WIKI_PAGE.EDIT_LOCKED_AT,
            lockedBy == null ? null : org.jooq.impl.DSL.currentOffsetDateTime())
        .where(WIKI_PAGE.ID.eq(pageId))
        .returning(WIKI_PAGE.VERSION)
        .fetchOptional()
        .orElseThrow(() -> new WikiPageNotFoundException(pageId))
        .get(WIKI_PAGE.VERSION);
  }

  /** 수정 잠금 여부(WP-3210) — 본문을 읽지 않는다. 없거나 RLS 로 안 보이면 false(호출자가 존재를 먼저 확인한다). */
  public boolean isEditLocked(long pageId) {
    return dsl.fetchExists(
        dsl.selectOne()
            .from(WIKI_PAGE)
            .where(WIKI_PAGE.ID.eq(pageId))
            .and(WIKI_PAGE.EDIT_LOCKED_BY.isNotNull()));
  }

  /**
   * 동기화 서버 파생 저장(WP-286) — 버전 검사 없이 body 를 갱신하고 version+1 한 값을 돌려준다. 동시 편집 병합은 이미 Yjs 가 끝냈으므로 낙관적
   * 동시성 검사를 하지 않는다. 검색 평문(WP-1243)도 함께 바꾼다.
   *
   * @param editorId 이번 저장의 수정자. null 이면 updated_by 를 건드리지 않는다(편집자 없는 서버 내부 적용 — 직전 수정자 유지)
   * @return 갱신 후 version
   */
  public int saveDerivedBody(long pageId, String body, Long editorId) {
    var update =
        dsl.update(WIKI_PAGE)
            .set(WIKI_PAGE.BODY, body)
            .set(WIKI_PAGE.SEARCH_TEXT, WikiPlainText.fromMarkdown(body))
            .set(WIKI_PAGE.VERSION, WIKI_PAGE.VERSION.plus(1))
            .set(WIKI_PAGE.UPDATED_AT, org.jooq.impl.DSL.currentOffsetDateTime());
    if (editorId != null) {
      update = update.set(WIKI_PAGE.UPDATED_BY, editorId);
    }
    return update
        .where(WIKI_PAGE.ID.eq(pageId))
        .returning(WIKI_PAGE.VERSION)
        .fetchOptional()
        .map(r -> r.get(WIKI_PAGE.VERSION))
        .orElseThrow(() -> new WikiPageNotFoundException(pageId));
  }

  /**
   * #736 AI 생성 attribution 기록 — {@code ai_last_used_at}/{@code ai_last_action} 두 컬럼만 갱신한다.
   *
   * <p><b>{@code version}/{@code updated_at}/{@code updated_by} 는 절대 건드리지 않는다.</b> {@link
   * #saveIfVersion} 처럼 version 을 올리면, 스트림 도중/직후 진행 중이던 에디터가 들고 있던 낙관적 동시성 버전이 서버 기준으로 낡아져 뒤이은 자동저장
   * PUT 이 매번 {@code affected == 0} → 충돌 처리되는 회귀가 생긴다(AI 생성 = 사람 편집 아님).
   */
  public void recordAiUsage(long pageId, String action, java.time.OffsetDateTime at) {
    dsl.update(WIKI_PAGE)
        .set(WIKI_PAGE.AI_LAST_USED_AT, at)
        .set(WIKI_PAGE.AI_LAST_ACTION, action)
        .where(WIKI_PAGE.ID.eq(pageId))
        .execute();
  }

  /**
   * WP-301 요약 상태 계산에 필요한 값 한 행 — 권한 확인용 공간 id, 현재 버전, 앞뒤 공백을 뺀 본문 길이, 요약 저장본(요약·요약 당시 버전·시각). 본문 전체
   * 대신 길이만 받아 노트를 열 때마다 호출되는 요약 GET 이 큰 본문을 읽지 않게 한다.
   */
  public record SummaryState(
      long spaceId,
      int version,
      int bodyLength,
      String summary,
      Integer summaryVersion,
      java.time.OffsetDateTime summarizedAt) {}

  /**
   * 요약 대상 판정용 글자 수 — 검색 평문(WP-1243, 태그·CSS·HTML 블록 소스를 뺀 글자)이 있으면 그 길이, 아직 없으면(백필 전) 앞뒤
   * 공백(스페이스·탭·개행·CR·FF·VT)을 뺀 본문 글자 수. 요약 입력도 평문이라(WikiSummaryService) 스타일·HTML 블록만 큰 노트가 「요약할 만큼
   * 길다」로 잡혀 빈 입력을 보내지 않게 한다. 평문은 공백이 접혀 있어 이미 strip 된 값이다. DB 는 코드 포인트로 세므로 이모지 등 보조 문자는 Java
   * {@code length()} 보다 1 적게 센다(요약 대상 400자 경계에서만 차이).
   */
  private static final org.jooq.Field<Integer> STRIPPED_BODY_LENGTH =
      org.jooq
          .impl
          .DSL
          .field(
              "coalesce(char_length({1}), char_length(btrim({0}, E' \\t\\n\\r\\f\\v')), 0)",
              Integer.class, WIKI_PAGE.BODY, WIKI_PAGE.SEARCH_TEXT)
          // 별칭을 붙여 SELECT·RETURNING 결과에서 같은 이름으로 꺼낸다.
          .as("stripped_body_length");

  /** {@link SummaryState} 를 이루는 컬럼 — 조회(SELECT)와 저장(RETURNING)이 같은 목록을 쓴다. */
  private static final List<org.jooq.SelectField<?>> SUMMARY_STATE_FIELDS =
      List.of(
          WIKI_PAGE.SPACE_ID,
          WIKI_PAGE.VERSION,
          STRIPPED_BODY_LENGTH,
          WIKI_PAGE.AI_SUMMARY,
          WIKI_PAGE.AI_SUMMARY_VERSION,
          WIKI_PAGE.AI_SUMMARIZED_AT);

  private static SummaryState toSummaryState(org.jooq.Record r) {
    return new SummaryState(
        r.get(WIKI_PAGE.SPACE_ID),
        r.get(WIKI_PAGE.VERSION),
        r.get(STRIPPED_BODY_LENGTH),
        r.get(WIKI_PAGE.AI_SUMMARY),
        r.get(WIKI_PAGE.AI_SUMMARY_VERSION),
        r.get(WIKI_PAGE.AI_SUMMARIZED_AT));
  }

  /** WP-301 요약 상태 단일 조회(본문은 길이만). 페이지가 없으면 empty. */
  public Optional<SummaryState> findSummaryState(long pageId) {
    return dsl.select(SUMMARY_STATE_FIELDS)
        .from(WIKI_PAGE)
        .where(WIKI_PAGE.ID.eq(pageId))
        .fetchOptional(WikiPageRepository::toSummaryState);
  }

  /**
   * WP-301 요약 저장 — 요약 3컬럼만 갱신한다. {@code version}/{@code updated_at}/{@code updated_by} 는 건드리지 않는다
   * (recordAiUsage 와 같은 이유: 편집기 낙관적 동시성 보호).
   *
   * <p>더 오래된 버전으로 만든 결과가 이미 저장된 새 요약을 덮지 않도록 {@code ai_summary_version <= sourceVersion} 조건을 건다.
   * 갱신된 행의 상태를 RETURNING 으로 함께 받아, AI 호출 중 다른 저장이 있었어도(버전·본문 길이 변화) 따로 되읽지 않고 최신 상태를 계산할 수 있게 한다.
   *
   * @return 갱신된 행의 상태(empty 면 더 새 요약이 이미 있음)
   */
  public Optional<SummaryState> saveSummaryIfNotOlder(
      long pageId, String summary, int sourceVersion, java.time.OffsetDateTime at) {
    return dsl.update(WIKI_PAGE)
        .set(WIKI_PAGE.AI_SUMMARY, summary)
        .set(WIKI_PAGE.AI_SUMMARY_VERSION, sourceVersion)
        .set(WIKI_PAGE.AI_SUMMARIZED_AT, at)
        .where(WIKI_PAGE.ID.eq(pageId))
        .and(
            WIKI_PAGE
                .AI_SUMMARY_VERSION
                .isNull()
                .or(WIKI_PAGE.AI_SUMMARY_VERSION.le(sourceVersion)))
        .returningResult(SUMMARY_STATE_FIELDS)
        .fetchOptional()
        .map(WikiPageRepository::toSummaryState);
  }

  /**
   * #758 pageId 에서 parent_id 를 따라 루트까지 올라가며 만나는 모든 조상 id — <b>자기 자신을 포함</b>한다. 이동 가드에서 "새 부모의 조상
   * 체인에 이동 대상이 들어 있는가" 를 묻는 데 쓴다(자기 자신을 부모로 지정하는 경우도 체인 첫 행이라 같은 검사로 걸린다).
   *
   * <p>재귀항은 UNION ALL 이 아니라 UNION 이어야 한다 — 이 가드가 생기기 전에 만들어진 사이클 데이터가 남아 있으면 UNION ALL 은 같은 id 를 무한
   * 재생산해 working table 이 비지 않아 쿼리가 끝나지 않는다(statement_timeout 미설정). UNION 은 이미 나온 행을 걸러 정상 종료한다.
   */
  public java.util.List<Long> ancestorIdsInclusive(long pageId) {
    return dsl.fetch(
            """
            WITH RECURSIVE chain(id, parent_id) AS (
              SELECT id, parent_id FROM wiki_page WHERE id = ?
              UNION
              SELECT p.id, p.parent_id FROM wiki_page p JOIN chain c ON p.id = c.parent_id
            )
            SELECT id FROM chain
            """,
            pageId)
        .map(r -> r.get(0, Long.class));
  }

  /**
   * 여러 페이지의 조상 제목 체인을 쿼리 한 번에 돌려준다(WP-1764 「최근」 — 줄마다 조회하지 않는다). 값은 공간 루트 → 부모 순 제목 목록이고, 루트 직속이면 빈
   * 목록이다. 재귀항 깊이를 100 으로 막아 사이클 데이터에도 끝난다.
   *
   * <p>호출자가 권한을 확인한 뒤 따로 도는 조회라, 그 사이 노트가 다른 공간으로 옮겨질 수 있다. 그래서 확인한 공간에 있는 노트와 상위 노트만 따라간다 — 볼 수 없는
   * 공간의 제목이 실리지 않는다(WP-3385).
   *
   * @param spaceIdByPageId 페이지 id → 호출자가 권한을 확인한 공간 id. 지금 그 공간에 없는 페이지는 빈 목록
   */
  public Map<Long, List<String>> ancestorTitleChains(Map<Long, Long> spaceIdByPageId) {
    Map<Long, List<String>> result = new LinkedHashMap<>();
    if (spaceIdByPageId.isEmpty()) return result;
    List<Object> binds = new ArrayList<>();
    spaceIdByPageId.forEach(
        (pageId, spaceId) -> {
          result.put(pageId, new ArrayList<>());
          binds.add(pageId);
          binds.add(spaceId);
        });
    String marks = String.join(",", Collections.nCopies(spaceIdByPageId.size(), "(?, ?)"));
    dsl.fetch(
            """
            WITH RECURSIVE chain(origin, space_id, id, parent_id, title, depth) AS (
              SELECT id, space_id, id, parent_id, title, 0
                FROM wiki_page WHERE (id, space_id) IN (%s)
              UNION ALL
              SELECT c.origin, c.space_id, p.id, p.parent_id, p.title, c.depth + 1
                FROM wiki_page p JOIN chain c ON p.id = c.parent_id AND p.space_id = c.space_id
               WHERE c.depth < 100
            )
            SELECT origin, title FROM chain WHERE depth > 0 ORDER BY origin, depth DESC
            """
                .formatted(marks),
            binds.toArray())
        .forEach(r -> result.get(r.get(0, Long.class)).add(r.get(1, String.class)));
    return result;
  }

  /**
   * rootPageId 와 그 모든 하위 페이지 id(자기 자신 포함) — 삭제 시 CASCADE 로 함께 사라질 페이지 목록(WP-285 연결 재검증용). 삭제
   * <b>전에</b> 조회해야 한다. 재귀항은 {@link #ancestorIdsInclusive} 와 같은 이유로 UNION(사이클 데이터에도 종료).
   */
  public java.util.List<Long> subtreeIdsInclusive(long rootPageId) {
    return dsl.fetch(
            """
            WITH RECURSIVE tree(id) AS (
              SELECT id FROM wiki_page WHERE id = ?
              UNION
              SELECT p.id FROM wiki_page p JOIN tree t ON p.parent_id = t.id
            )
            SELECT id FROM tree
            """,
            rootPageId)
        .map(r -> r.get(0, Long.class));
  }

  /**
   * 하위 트리(자기 자신 포함)의 페이지 행을 잠그고 id 를 돌려준다(WP-3231 페이지 삭제) — {@link #lockPageIdsOfSpace} 와 같은 이유다.
   * 잠금을 기다리는 사이 새 하위 페이지가 커밋될 수 있어, 더 나오지 않을 때까지 다시 본다(잠근 페이지 아래에는 새로 만들 수 없다).
   */
  public java.util.List<Long> lockSubtreeIdsInclusive(long rootPageId) {
    java.util.Set<Long> locked = new java.util.HashSet<>();
    java.util.List<Long> ids = subtreeIdsInclusive(rootPageId);
    while (!locked.containsAll(ids)) {
      dsl.select(WIKI_PAGE.ID)
          .from(WIKI_PAGE)
          .where(WIKI_PAGE.ID.in(ids))
          .orderBy(WIKI_PAGE.ID)
          .forUpdate()
          .fetch();
      locked.addAll(ids);
      ids = subtreeIdsInclusive(rootPageId);
    }
    return ids;
  }

  /**
   * 공간의 페이지 id 를 모으며 행을 잠근다(WP-580 스페이스 삭제). 첨부 매핑(wiki_page_attachment.page_id FK)이 페이지 행에 KEY
   * SHARE 를 걸어 FOR UPDATE 와 충돌하므로, 진행 중인 첨부 업로드는 커밋을 기다렸다가 회수 대상에 들어오고 새 업로드는 삭제 뒤 FK 위반으로 실패한다.
   */
  public java.util.List<Long> lockPageIdsOfSpace(long spaceId) {
    return dsl.select(WIKI_PAGE.ID)
        .from(WIKI_PAGE)
        .where(WIKI_PAGE.SPACE_ID.eq(spaceId))
        .forUpdate()
        .fetch(WIKI_PAGE.ID);
  }

  /** 위키 트리 이동 잠금 전용 classId — 2-인자 pg_advisory_xact_lock(classId, spaceId) 형태에서 사용. */
  private static final int WIKI_TREE_LOCK_CLASS = 758;

  /**
   * #758 같은 공간의 트리 이동을 직렬화한다. 사이클 검사({@link #ancestorIdsInclusive})와 실제 {@link #move} 사이에는
   * check-then-act 간극이 있고, READ COMMITTED 에서 "X 를 Y 밑으로" 와 "Y 를 X 밑으로" 는 서로 다른 행을 UPDATE 하므로 행 잠금이
   * 충돌하지 않아 둘 다 통과해 사이클이 만들어진다. 행 단위 FOR UPDATE 로는 3자 사이클(A→B, B→C, C→A)이 서로 겹치지 않는 행 쌍을 건드려
   * 빠져나가므로, 공간 단위 어드바이저리 락이 올바른 입도다. 트랜잭션 종료 시 자동 해제.
   */
  public void lockSpaceTree(long spaceId) {
    dsl.execute("SELECT pg_advisory_xact_lock(?, ?)", WIKI_TREE_LOCK_CLASS, (int) spaceId);
  }

  /** 여러 공간의 트리 락을 늘 id 순으로 잡는다 — 서로 반대 방향으로 옮기는 두 요청이 서로를 기다리는 교착을 막는다. */
  public void lockSpaceTrees(long... spaceIds) {
    LongStream.of(spaceIds).distinct().sorted().forEach(this::lockSpaceTree);
  }

  /**
   * {@link #lockSpaceTree} 와 같은 잠금을 기다리지 않고 시도만 한다(WP-3458). 이미 다른 스페이스의 트리 락을 쥔 채 잡을 때 쓴다 — 거기서
   * 기다리면 id 순으로 두 락을 잡는 스페이스 사이 이동과 서로 기다릴 수 있다. 잡았으면 트랜잭션 종료 시 자동 해제.
   *
   * @return 잡았으면 true, 다른 트랜잭션이 쥐고 있으면 false
   */
  public boolean tryLockSpaceTree(long spaceId) {
    return dsl.fetchOne(
            "SELECT pg_try_advisory_xact_lock(?, ?)", WIKI_TREE_LOCK_CLASS, (int) spaceId)
        .get(0, Boolean.class);
  }

  public void move(long pageId, Long parentId, int position) {
    dsl.update(WIKI_PAGE)
        .set(WIKI_PAGE.PARENT_ID, parentId)
        .set(WIKI_PAGE.POSITION, position)
        .where(WIKI_PAGE.ID.eq(pageId))
        .execute();
  }

  /**
   * 서브트리 전체의 스페이스를 바꾼다(WP-988 — 스페이스 사이 이동). 페이지 id 는 그대로라 판 기록·첨부·멘션·백링크는 id 에 묶인 채 함께 따라간다.
   * 부모·순서는 호출자가 {@link #move} 로 따로 정한다.
   */
  public void moveToSpace(Collection<Long> pageIds, long spaceId) {
    dsl.update(WIKI_PAGE)
        .set(WIKI_PAGE.SPACE_ID, spaceId)
        .where(WIKI_PAGE.ID.in(pageIds))
        .execute();
  }

  /** 페이지 제목 일괄 조회 — 이동 미리보기가 공유 목록에 제목을 붙인다. 없는 id 는 빠진다. */
  public Map<Long, String> findTitles(Collection<Long> pageIds) {
    if (pageIds.isEmpty()) {
      return Map.of();
    }
    return dsl.select(WIKI_PAGE.ID, WIKI_PAGE.TITLE)
        .from(WIKI_PAGE)
        .where(WIKI_PAGE.ID.in(pageIds))
        .fetchMap(WIKI_PAGE.ID, WIKI_PAGE.TITLE);
  }

  /**
   * 리포트 목록 한 줄에 필요한 페이지 값(WP-1483) — 공간(옮겨진 페이지 거르기), 지금 제목, 수정 시각과 AI 작성 시각(「수정됨」 판정). 본문은 읽지 않는다.
   */
  public record EditMark(
      long id, long spaceId, String title, OffsetDateTime updatedAt, OffsetDateTime aiLastUsedAt) {

    /** AI 가 쓴 뒤 사람이 고쳤는지 — 수정 시각이 AI 작성 시각보다 늦으면. 같으면(열기만 함) 고치지 않은 것이다. */
    public boolean editedAfterAi() {
      return updatedAt != null && aiLastUsedAt != null && updatedAt.isAfter(aiLastUsedAt);
    }
  }

  /** 여러 페이지의 {@link EditMark}(없는 id 는 빠진다) — 리포트 목록이 페이지마다 따로 읽지 않게 한 번에. */
  public Map<Long, EditMark> findEditMarks(Collection<Long> pageIds) {
    if (pageIds.isEmpty()) {
      return Map.of();
    }
    return dsl.select(
            WIKI_PAGE.ID,
            WIKI_PAGE.SPACE_ID,
            WIKI_PAGE.TITLE,
            WIKI_PAGE.UPDATED_AT,
            WIKI_PAGE.AI_LAST_USED_AT)
        .from(WIKI_PAGE)
        .where(WIKI_PAGE.ID.in(pageIds))
        .fetchMap(
            WIKI_PAGE.ID,
            r -> new EditMark(r.value1(), r.value2(), r.value3(), r.value4(), r.value5()));
  }

  /** 같은 부모(공간 스코프)의 자식 id 들을 position,id 순으로 — 재배열 기준 순서. */
  public java.util.List<Long> childIdsOrdered(long spaceId, Long parentId) {
    return dsl.select(WIKI_PAGE.ID)
        .from(WIKI_PAGE)
        .where(WIKI_PAGE.SPACE_ID.eq(spaceId))
        .and(parentId == null ? WIKI_PAGE.PARENT_ID.isNull() : WIKI_PAGE.PARENT_ID.eq(parentId))
        .orderBy(WIKI_PAGE.POSITION.asc(), WIKI_PAGE.ID.asc())
        .fetch(WIKI_PAGE.ID);
  }

  /** 단건 position 갱신(타이 제거 재부여용). */
  public void setPosition(long pageId, int position) {
    dsl.update(WIKI_PAGE)
        .set(WIKI_PAGE.POSITION, position)
        .where(WIKI_PAGE.ID.eq(pageId))
        .execute();
  }

  public void delete(long pageId) {
    dsl.deleteFrom(WIKI_PAGE).where(WIKI_PAGE.ID.eq(pageId)).execute();
  }

  /**
   * 검색에 쓰는 본문 글자 — 검색 평문(WP-1243)이 있으면 그것, 아직 없으면(백필 전 기존 행) 본문 원문. 원문으로 찾는 동안은 예전처럼 태그 이름도 걸리지만
   * 결과에서 빠지지는 않는다.
   */
  private static final Field<String> SEARCHABLE_BODY =
      DSL.coalesce(WIKI_PAGE.SEARCH_TEXT, WIKI_PAGE.BODY);

  /** 검색 결과 스니펫 길이(글자). */
  private static final int SNIPPET_CHARS = 300;

  /** 검색 결과에서 평문이 없는 행의 원문 열 별칭. */
  private static final String RAW_BODY = "raw_body";

  /**
   * 백필 전 행의 스니펫을 만들 때 읽는 원문 앞부분 길이 — 스타일·HTML 블록이 앞에 있어도 300자 평문이 나오기에 넉넉하고, 큰 본문(최대 100만 자)을 통째로
   * 읽어 오지 않는다. 잘린 끝의 닫히지 않은 HTML 블록은 추출기가 끝까지 지운다.
   */
  private static final int RAW_SNIPPET_SOURCE_CHARS = 8000;

  /** 마지막으로 고친 사람(user) 조인 별칭 — 검색 결과·읽기 카드가 이름을 싣는다(WP-1701). */
  private static final User UPDATER = USER.as("wp_updater");

  /** 검색 결과 스니펫 열 별칭 — 평문 앞부분만 DB 에서 잘라 읽는다. */
  private static final String SNIPPET_TEXT = "snippet_text";

  /**
   * 호출자가 멤버인 스페이스의 위키 페이지를 제목·본문 평문(WP-1243, 없으면 원문) ILIKE 로 검색한다. spaceId 가 null 이면 호출자가 멤버인 전체
   * 스페이스 대상, 지정되면 해당 스페이스 한정. 멤버십 조건(직접 또는 조직도 부서, WP-1052)으로 접근 불가 스페이스는 결과에서 자연 배제(RLS+멤버십 이중
   * 스코핑).
   */
  public List<WikiSearchResult> search(
      long callerId, Long spaceId, String pattern, int limit, int offset) {
    // 실효 멤버(직접 또는 조직도 부서, WP-1052)인 스페이스만 — 조인이 아니라 EXISTS 라 양쪽에 걸려도 페이지가 한 번만 나온다.
    Condition cond =
        isMember(callerId)
            .and(
                WIKI_PAGE
                    .TITLE
                    .likeIgnoreCase(pattern, '\\')
                    .or(SEARCHABLE_BODY.likeIgnoreCase(pattern, '\\')));
    if (spaceId != null) {
      cond = cond.and(WIKI_PAGE.SPACE_ID.eq(spaceId));
    }
    return withUpdater(
            fromPageSpace(
                dsl.select(
                    WIKI_PAGE.ID,
                    WIKI_PAGE.SPACE_ID,
                    WIKI_SPACE.NAME,
                    WIKI_PAGE.TITLE,
                    // 스니펫에 쓸 앞부분만 읽는다 — 평문·원문이 클 수 있어 행마다 통째로 싣지 않는다.
                    DSL.left(WIKI_PAGE.SEARCH_TEXT, SNIPPET_CHARS).as(SNIPPET_TEXT),
                    // 평문이 없는 행만 원문 앞부분을 싣는다.
                    DSL.when(
                            WIKI_PAGE.SEARCH_TEXT.isNull(),
                            DSL.left(WIKI_PAGE.BODY, RAW_SNIPPET_SOURCE_CHARS))
                        .as(RAW_BODY),
                    WIKI_PAGE.UPDATED_AT,
                    // 마지막으로 고친 사람 이름(WP-1701) — 고친 사람이 없으면 NULL 이라 LEFT JOIN.
                    UPDATER.NAME)))
        .where(cond)
        // 동률일 때 id 로 한 번 더 정렬 — offset 페이지 경계에서 행이 겹치거나 빠지지 않게(WP-1353).
        .orderBy(WIKI_PAGE.UPDATED_AT.desc(), WIKI_PAGE.ID.desc())
        .limit(limit)
        .offset(offset)
        .fetch(
            r -> {
              // 스니펫도 평문에서 — 백필 전 행은 원문을 그 자리에서 평문으로 바꿔 태그·CSS 가 보이지 않게 한다.
              String text = r.get(SNIPPET_TEXT, String.class);
              if (text == null) {
                text = WikiPlainText.fromMarkdown(r.get(RAW_BODY, String.class));
              }
              String snippet = Texts.headUtf16(text, SNIPPET_CHARS);
              return new WikiSearchResult(
                  r.get(WIKI_PAGE.ID),
                  r.get(WIKI_PAGE.SPACE_ID),
                  r.get(WIKI_SPACE.NAME),
                  r.get(WIKI_PAGE.TITLE),
                  snippet,
                  r.get(WIKI_PAGE.UPDATED_AT),
                  r.get(UPDATER.NAME),
                  // 상위 제목은 서비스가 쪽 전체를 모아 한 번에 채운다(WP-3385).
                  List.of());
            });
  }

  /**
   * pageIds 중 호출자가 멤버인 스페이스의 페이지만 백링크 형태로 반환한다. search() 와 동일한 멤버십 조건(실효 멤버 EXISTS, WP-1052)으로 접근
   * 불가 스페이스의 페이지를 자연 배제. 빈 ids 면 빈 리스트.
   */
  public List<WikiBacklink> findVisibleBacklinks(long callerId, List<Long> pageIds) {
    if (pageIds == null || pageIds.isEmpty()) return List.of();
    return visiblePagesQuery(callerId, pageIds)
        .orderBy(WIKI_PAGE.UPDATED_AT.desc())
        .fetch(
            r ->
                new WikiBacklink(
                    r.get(WIKI_PAGE.ID),
                    r.get(WIKI_PAGE.SPACE_ID),
                    r.get(WIKI_SPACE.NAME),
                    r.get(WIKI_PAGE.TITLE),
                    r.get(WIKI_PAGE.UPDATED_AT)));
  }

  /**
   * 페이지 멘션 하이드레이션용 — pageIds 중 호출자가 멤버인 스페이스의 페이지를 칩 메타(type=PAGE, label=title, spaceId)로 반환한다. 가시성
   * 스코핑은 {@link #findVisibleBacklinks} 와 동일. projectKey/number 는 PAGE 에 무의미하므로 null. 빈 ids 면 빈 리스트.
   */
  public List<WikiMentionRef> findVisiblePageRefs(long callerId, List<Long> pageIds) {
    if (pageIds == null || pageIds.isEmpty()) return List.of();
    return visiblePagesQuery(callerId, pageIds)
        .fetch(
            r ->
                new WikiMentionRef(
                    "PAGE",
                    r.get(WIKI_PAGE.ID),
                    r.get(WIKI_PAGE.TITLE),
                    r.get(WIKI_PAGE.SPACE_ID),
                    null,
                    null));
  }

  /**
   * pageIds 중 호출자가 읽을 수 있는(실효 멤버, WP-1052) 노트의 카드를 쿼리 한 번에 id 키로 돌려준다(WP-1701). 멤버십 조건은 {@link
   * #visiblePagesQuery} 와 같은 {@link WikiSpaceMembership#isMember} 이고, 마지막으로 고친 사람 이름만 {@code
   * "user"} LEFT JOIN 으로 더한다(고친 사람이 없으면 null). 다른 테넌트의 노트는 RLS 로 보이지 않는다.
   */
  public Map<Long, WikiPageCard> findReadableCards(long callerId, Collection<Long> pageIds) {
    Map<Long, WikiPageCard> result = new LinkedHashMap<>();
    if (pageIds == null || pageIds.isEmpty()) return result;
    withUpdater(
            fromPageSpace(
                dsl.select(
                    WIKI_PAGE.ID,
                    WIKI_PAGE.TITLE,
                    WIKI_PAGE.SPACE_ID,
                    WIKI_SPACE.NAME,
                    UPDATER.NAME,
                    WIKI_PAGE.UPDATED_AT)))
        .where(isMember(callerId))
        .and(WIKI_PAGE.ID.in(pageIds))
        .fetch()
        .forEach(
            r ->
                result.put(
                    r.get(WIKI_PAGE.ID),
                    new WikiPageCard(
                        r.get(WIKI_PAGE.ID),
                        r.get(WIKI_PAGE.TITLE),
                        r.get(WIKI_PAGE.SPACE_ID),
                        r.get(WIKI_SPACE.NAME),
                        r.get(UPDATER.NAME),
                        r.get(WIKI_PAGE.UPDATED_AT))));
    return result;
  }

  /**
   * pageIds 중 호출자가 멤버인 스페이스의 페이지 행을 고르는 공통 가시성 쿼리(id/spaceId/spaceName/title/updatedAt 컬럼). 백링크·페이지
   * 멘션 하이드레이션이 같은 멤버십 조건을 재사용한다.
   */
  private org.jooq.SelectConditionStep<
          org.jooq.Record5<Long, Long, String, String, java.time.OffsetDateTime>>
      visiblePagesQuery(long callerId, List<Long> pageIds) {
    return fromPageSpace(
            dsl.select(
                WIKI_PAGE.ID,
                WIKI_PAGE.SPACE_ID,
                WIKI_SPACE.NAME,
                WIKI_PAGE.TITLE,
                WIKI_PAGE.UPDATED_AT))
        // 실효 멤버(직접 또는 조직도 부서, WP-1052) — EXISTS 라 중복 행이 없다.
        .where(isMember(callerId))
        .and(WIKI_PAGE.ID.in(pageIds));
  }

  /** 노트 → 스페이스 조인까지 붙인 FROM 절 — 가시성 쿼리·검색·읽기 카드가 공유한다(WP-1701). */
  private static <R extends Record> SelectOnConditionStep<R> fromPageSpace(
      SelectSelectStep<R> select) {
    return select.from(WIKI_PAGE).join(WIKI_SPACE).on(WIKI_SPACE.ID.eq(WIKI_PAGE.SPACE_ID));
  }

  /** 마지막으로 고친 사람 LEFT JOIN(고친 사람이 없으면 이름 NULL) — 검색·읽기 카드가 공유한다(WP-1701). */
  private static <R extends Record> SelectOnConditionStep<R> withUpdater(
      SelectOnConditionStep<R> from) {
    return from.leftJoin(UPDATER).on(UPDATER.ID.eq(WIKI_PAGE.UPDATED_BY));
  }

  /** 호출자가 그 페이지 스페이스의 실효 멤버(직접 또는 조직도 부서, WP-1052)인 조건(WP-1701). */
  private static Condition isMember(long callerId) {
    return WikiSpaceMembership.isMember(WIKI_PAGE.SPACE_ID, DSL.val(callerId));
  }
}
