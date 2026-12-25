package com.workplace.board.repository;

import static com.workplace.jooq.Tables.BOARD;
import static com.workplace.jooq.Tables.BOARD_BOOKMARK;
import static com.workplace.jooq.Tables.BOARD_COMMENT;
import static com.workplace.jooq.Tables.BOARD_MUTE;
import static com.workplace.jooq.Tables.BOARD_POST;
import static com.workplace.jooq.Tables.BOARD_POST_ATTACHMENT;
import static com.workplace.jooq.Tables.BOARD_POST_CONFIRMATION;
import static com.workplace.jooq.Tables.FILE;
import static com.workplace.jooq.Tables.FILE_EXTRACTION;
import static com.workplace.jooq.Tables.USER;

import com.workplace.board.dto.MatchedAttachment;
import com.workplace.board.dto.MentionCandidate;
import com.workplace.global.share.BoardAccess;
import com.workplace.global.util.LikePatternUtils;
import com.workplace.global.util.MentionParser;
import com.workplace.global.util.NameOrder;
import com.workplace.global.util.Texts;
import com.workplace.jooq.tables.BoardPost;
import java.time.LocalDate;
import java.time.OffsetDateTime;
import java.util.ArrayList;
import java.util.Collection;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Optional;
import java.util.regex.Pattern;
import lombok.RequiredArgsConstructor;
import org.jooq.Condition;
import org.jooq.DSLContext;
import org.jooq.Field;
import org.jooq.OrderField;
import org.jooq.Record;
import org.jooq.SelectFieldOrAsterisk;
import org.jooq.Table;
import org.jooq.impl.DSL;
import org.springframework.stereotype.Repository;

/** 게시글·북마크 저장소. 읽을 수 있는 게시판인지는 {@link BoardAccess} 조각으로만 거른다. */
@Repository
@RequiredArgsConstructor
public class BoardPostRepository {

  /** 멘션 후보 상한(설계). */
  private static final int MENTION_CANDIDATE_LIMIT = 1000;

  private static final Field<Integer> COMMENT_COUNT =
      DSL.field(
              DSL.selectCount().from(BOARD_COMMENT).where(BOARD_COMMENT.POST_ID.eq(BOARD_POST.ID)))
          .as("comment_count");
  private static final Field<Boolean> BOOKMARKED = DSL.field(DSL.name("bookmarked"), Boolean.class);

  private static final Field<Boolean> HAS_ATTACHMENT =
      DSL.field(
              DSL.exists(
                  DSL.selectOne()
                      .from(BOARD_POST_ATTACHMENT)
                      .where(BOARD_POST_ATTACHMENT.POST_ID.eq(BOARD_POST.ID))))
          .as("has_attachment");

  /** 목록이 요약·표지를 뽑으려고 읽는 본문 앞부분 길이(글자). 본문은 최대 1MB 라 통째로 읽지 않는다. */
  public static final int BODY_HEAD_LENGTH = 4000;

  private static final BoardPost HEAD_POST = BOARD_POST.as("bp_head");

  /**
   * 본문 앞부분 — 서브쿼리로 둔다. 바로 substring 을 고르면 Postgres 가 정렬하기 전에 게시판의 모든 글 본문을 읽는다(고정 글 우선 정렬은 색인을 못
   * 쓴다). 서브쿼리는 정렬·LIMIT 뒤 남은 줄에만 돈다(WP-3167, 글 3,000개에서 54ms → 1ms).
   */
  private static final Field<String> BODY_HEAD =
      DSL.field(
              DSL.select(DSL.substring(HEAD_POST.BODY, 1, BODY_HEAD_LENGTH))
                  .from(HEAD_POST)
                  .where(HEAD_POST.ID.eq(BOARD_POST.ID)))
          .as("body_head");

  /** 첨부 발췌에서 맞은 곳 앞에 둘 글자 수 — 좁은 화면에서 긴 파일 이름과 함께 보여도 맞은 글자가 잘리지 않게 짧게 둔다(WP-3451). */
  private static final int ATTACHMENT_EXCERPT_LEAD = 8;

  /** 첨부 발췌의 최대 길이(글자, 「…」 빼고). */
  private static final int ATTACHMENT_EXCERPT_MAX = 160;

  /**
   * 맞은 자리 앞으로, 그리고 발췌 길이에 더해 뒤로 DB 에서 넉넉히 잘라 오는 글자 수 — 긴 추출 글자를 통째로 가져오지 않으면서, 공백을 접고도 발췌가 짧아지지 않게
   * 한다.
   */
  private static final int ATTACHMENT_EXCERPT_SLACK = 400;

  /**
   * 추출 글자에서 쪽 표식이 줄 처음부터 차지한 글자(SQL 정규식 조각) — 워커가 PDF 의 쪽 사이에 "\n\n[페이지 N]\n\n" 을
   * 넣는다(workplace-worker extract.py). 문서에 있는 말이 아니므로 검색·발췌에서 뺀다.
   */
  private static final String PAGE_MARKER = "\\[페이지 [0-9]+\\]$";

  /** 쪽 표식 줄 하나(줄 단위). */
  private static final String PAGE_MARKER_LINE = "(?n)^" + PAGE_MARKER;

  /** 발췌에서 한 칸으로 접는 공백 — 문서 추출 글자에 흔한 줄바꿈 안 되는 공백도 넣는다. */
  private static final Pattern SPACES = Pattern.compile("[\\s\\u00A0]++");

  private static final Field<Boolean> MUST_READ = DSL.field(DSL.name("must_read"), Boolean.class);
  private static final Field<Boolean> PINNED = DSL.field(DSL.name("pinned"), Boolean.class);

  private final DSLContext dsl;

  /**
   * 「필독 중」의 유일한 조건(WP-3167) — 게시판이 필독 지정을 켰고 끝 날짜가 오늘(KST) 이후(그날 포함). BOARD 를 조인한 질의에서 쓴다. NULL 날짜가
   * UNKNOWN 이 되지 않게 isNotNull 을 함께 건다.
   */
  public static Condition mustReadActive(LocalDate today) {
    return BOARD
        .MUST_READ_ENABLED
        .isTrue()
        .and(BOARD_POST.MUST_READ_UNTIL.isNotNull())
        .and(BOARD_POST.MUST_READ_UNTIL.ge(today));
  }

  /** 「상단 고정 중」의 유일한 조건(WP-3167) — {@link #mustReadActive} 와 같은 규칙. BOARD 를 조인한 질의에서 쓴다. */
  public static Condition pinActive(LocalDate today) {
    return BOARD
        .PIN_ENABLED
        .isTrue()
        .and(BOARD_POST.PINNED_UNTIL.isNotNull())
        .and(BOARD_POST.PINNED_UNTIL.ge(today));
  }

  /** 목록 한 줄의 저장 값 — 글쓴이는 id 만 두고 호출부가 사람 표시를 한 번에 붙인다. */
  public record ListRow(
      long id,
      long boardId,
      String boardName,
      int postNo,
      String title,
      Long authorId,
      OffsetDateTime createdAt,
      int viewCount,
      int commentCount,
      boolean hasAttachment,
      boolean bookmarked,
      boolean mustRead,
      boolean pinned,
      boolean readStatusEnabled,
      String bodyHead) {}

  /** 한 쪽과 전체 건수. */
  public record Slice(List<ListRow> rows, long total) {}

  /** 상세의 저장 값. */
  public record DetailRow(
      ListRow row,
      String body,
      long version,
      OffsetDateTime updatedAt,
      boolean edited,
      LocalDate mustReadUntil,
      LocalDate pinnedUntil,
      LocalDate lastRemindedOn,
      boolean aiDrafted) {}

  /** 접근 판정용 한 행. 없는 글이면 empty. */
  public Optional<PostRowRecord> findRow(long postId) {
    return dsl.select(BOARD_POST.ID, BOARD_POST.BOARD_ID, BOARD_POST.AUTHOR_ID)
        .from(BOARD_POST)
        .where(BOARD_POST.ID.eq(postId))
        .fetchOptional(r -> new PostRowRecord(r.value1(), r.value2(), r.value3()));
  }

  /** 링크 카드의 저장 값 — 글쓴이는 id 만. */
  public record LinkRow(String title, String boardName, Long authorId, OffsetDateTime createdAt) {}

  /** 링크 카드 한 건 — 읽을 수 있는 게시판의 글만. 없는 글과 읽을 수 없는 글은 똑같이 empty 다. */
  public Optional<LinkRow> findReadableLink(long postId, long userId, boolean hasManage) {
    return dsl.select(BOARD_POST.TITLE, BOARD.NAME, BOARD_POST.AUTHOR_ID, BOARD_POST.CREATED_AT)
        .from(BOARD_POST)
        .join(BOARD)
        .on(BOARD.ID.eq(BOARD_POST.BOARD_ID))
        .where(BOARD_POST.ID.eq(postId))
        .and(readable(userId, hasManage))
        .fetchOptional(r -> new LinkRow(r.value1(), r.value2(), r.value3(), r.value4()));
  }

  /** 저장된 내용 — 고치기 전 비교용. authorId 는 지워진 사용자면 null. */
  public record Content(
      String title,
      String body,
      long version,
      LocalDate mustReadUntil,
      LocalDate pinnedUntil,
      Long authorId,
      OffsetDateTime createdAt) {}

  /** 글 행을 잠그고 내용을 읽는다 — 같은 글의 고치기·지우기가 한 줄로 선다. 그사이 지워졌으면 empty. */
  public Optional<Content> lockContent(long postId) {
    return dsl.select(
            BOARD_POST.TITLE,
            BOARD_POST.BODY,
            BOARD_POST.VERSION,
            BOARD_POST.MUST_READ_UNTIL,
            BOARD_POST.PINNED_UNTIL,
            BOARD_POST.AUTHOR_ID,
            BOARD_POST.CREATED_AT)
        .from(BOARD_POST)
        .where(BOARD_POST.ID.eq(postId))
        .forUpdate()
        .fetchOptional(
            r ->
                new Content(
                    r.value1(),
                    r.value2(),
                    r.value3(),
                    r.value4(),
                    r.value5(),
                    r.value6(),
                    r.value7()));
  }

  /**
   * 게시판의 글 — 상단 고정 중 먼저(WP-3167), 그다음 작성일 내림차순, 작성일이 같으면 번호 내림차순(WP-3446). q 가 있으면 제목·본문·작성자
   * 이름·첨부(이름·추출 글자) 부분 일치.
   */
  public Slice findByBoard(
      long boardId, String q, long userId, LocalDate today, long offset, int limit) {
    return slice(
        BOARD_POST,
        BOARD_POST.BOARD_ID.eq(boardId).and(matchesIfGiven(q)),
        List.of(
            DSL.when(pinActive(today), DSL.inline(0)).otherwise(DSL.inline(1)).asc(),
            BOARD_POST.CREATED_AT.desc(),
            BOARD_POST.POST_NO.desc()),
        userId,
        today,
        offset,
        limit);
  }

  /** 읽을 수 있는 모든 게시판의 글 — 쓴 때 내림차순. q 가 있으면 {@link #findByBoard} 와 같은 조건으로 거른다. */
  public Slice findRecent(
      long userId, boolean hasManage, String q, LocalDate today, long offset, int limit) {
    return slice(
        BOARD_POST,
        readable(userId, hasManage).and(matchesIfGiven(q)),
        List.of(BOARD_POST.CREATED_AT.desc(), BOARD_POST.ID.desc()),
        userId,
        today,
        offset,
        limit);
  }

  /** 목록의 검색어 조건 — 비었으면 거르지 않는다. */
  private static Condition matchesIfGiven(String q) {
    return q == null || q.isBlank() ? DSL.noCondition() : matches(q.strip());
  }

  /**
   * 글마다 맞은 첨부 하나(WP-3451) — 제목·작성자·본문은 맞지 않고 첨부로만 맞은 글만 담는다. 파일 이름이 맞은 것 먼저, 그다음 첨부 순서다. postIds 는
   * 읽기 권한과 쪽 나누기를 이미 거친 글이어야 한다(여기서는 권한을 보지 않는다).
   */
  public Map<Long, MatchedAttachment> matchedAttachments(Collection<Long> postIds, String q) {
    if (postIds.isEmpty() || q == null || q.isBlank()) {
      return Map.of();
    }
    String term = q.strip();
    // 이 글들의 첨부를 먼저 모은다 — matchesAttachment 처럼 OFFSET 0 이 있어야 한다.
    // 없으면 Postgres 가 첨부 조건을 먼저 걸어 다른 글의 첨부 글자까지 모두 읽는다.
    Table<?> attached =
        DSL.select(
                BOARD_POST.ID,
                BOARD_POST_ATTACHMENT.POSITION,
                BOARD_POST_ATTACHMENT.FILE_ID,
                FILE.ORIGINAL_NAME,
                FILE_EXTRACTION.EXTRACTED_TEXT)
            .from(BOARD_POST)
            .join(BOARD_POST_ATTACHMENT)
            .on(BOARD_POST_ATTACHMENT.POST_ID.eq(BOARD_POST.ID))
            .join(FILE)
            .on(FILE.ID.eq(BOARD_POST_ATTACHMENT.FILE_ID))
            .leftJoin(FILE_EXTRACTION)
            .on(FILE_EXTRACTION.FILE_ID.eq(FILE.ID))
            .where(BOARD_POST.ID.in(postIds))
            .and(matchesText(term).not())
            .offset(DSL.inline(0))
            .asTable("attached");
    Field<Long> postId = attached.field(BOARD_POST.ID);
    Field<String> fileName = attached.field(FILE.ORIGINAL_NAME);
    Field<String> extracted = attached.field(FILE_EXTRACTION.EXTRACTED_TEXT);
    Field<Boolean> nameHit = DSL.field(nameContains(fileName, term)).as("name_hit");
    Table<?> picked =
        DSL.select(postId, fileName, extracted, nameHit)
            .distinctOn(postId)
            .from(attached)
            .where(attachmentContains(fileName, extracted, term))
            .orderBy(
                postId,
                nameHit.desc(),
                attached.field(BOARD_POST_ATTACHMENT.POSITION),
                attached.field(BOARD_POST_ATTACHMENT.FILE_ID))
            .asTable("picked");
    // 표식 빼기와 맞은 자리 찾기를 고른 첨부마다 한 번만 한다 — OFFSET 0 이 없으면 Postgres 가 서브쿼리를 펼쳐, 자리를 쓰는 곳마다 글자를 다시 훑는다.
    // 이름이 맞은 첨부는 발췌가 없으므로 글자를 읽지 않는다.
    Field<String> text = DSL.field(DSL.name("source", "text"), String.class);
    Table<?> source =
        DSL.select(withoutPageMarkers(picked.field(FILE_EXTRACTION.EXTRACTED_TEXT)).as("text"))
            .where(picked.field(nameHit).isFalse())
            .offset(DSL.inline(0))
            .asTable("source");
    Field<Integer> at = DSL.field(DSL.name("hit", "at"), Integer.class);
    Table<?> hit =
        DSL.select(DSL.greatest(DSL.inline(1), positionOf(term, text)).as("at"))
            .offset(DSL.inline(0))
            .asTable("hit");
    Field<String> before =
        DSL.substring(
                text,
                DSL.greatest(DSL.inline(1), at.minus(DSL.inline(ATTACHMENT_EXCERPT_SLACK))),
                DSL.least(at.minus(DSL.inline(1)), DSL.inline(ATTACHMENT_EXCERPT_SLACK)))
            .as("before_hit");
    Field<String> from =
        DSL.substring(text, at, DSL.inline(ATTACHMENT_EXCERPT_MAX + ATTACHMENT_EXCERPT_SLACK))
            .as("from_hit");
    return dsl.select(picked.field(BOARD_POST.ID), picked.field(FILE.ORIGINAL_NAME), before, from)
        .from(picked)
        .leftJoin(DSL.lateral(source))
        .on(DSL.trueCondition())
        .leftJoin(DSL.lateral(hit))
        .on(DSL.trueCondition())
        .fetchMap(
            r -> r.get(picked.field(BOARD_POST.ID)),
            r ->
                new MatchedAttachment(
                    r.get(picked.field(FILE.ORIGINAL_NAME)), excerpt(r.get(before), r.get(from))));
  }

  /**
   * 맞은 자리 앞뒤로 넉넉히 잘라 온 글자의 공백을 접고, 맞은 곳 앞 {@link #ATTACHMENT_EXCERPT_LEAD}자부터 {@link
   * #ATTACHMENT_EXCERPT_MAX}자를 남긴다. 글자가 없으면(이름이 맞은 첨부) null.
   */
  private static String excerpt(String before, String from) {
    if (from == null) {
      return null;
    }
    String lead = SPACES.matcher(before).replaceAll(" ").stripLeading();
    String rest = SPACES.matcher(from).replaceAll(" ").stripTrailing();
    // 잘라 온 창이 꽉 찼으면 그 너머에도 글자가 있다고 본다 — 공백만 수백 자 이어지는 문서는 없다시피 하다.
    return Texts.excerptAt(
        lead + rest,
        lead.length(),
        ATTACHMENT_EXCERPT_LEAD,
        ATTACHMENT_EXCERPT_MAX,
        before.codePointCount(0, before.length()) >= ATTACHMENT_EXCERPT_SLACK,
        from.codePointCount(0, from.length()) >= ATTACHMENT_EXCERPT_MAX + ATTACHMENT_EXCERPT_SLACK);
  }

  /** 통합 검색 한 행(WP-3444). matchedBody 는 본문에만 맞은 글의 본문 전체(발췌용), 그 밖은 null. */
  public record SearchRow(
      long id,
      long boardId,
      String boardName,
      String title,
      Long authorId,
      OffsetDateTime createdAt,
      String matchedBody) {}

  /**
   * 읽을 수 있는 모든 게시판에서 검색(WP-3444) — 쓴 때 내림차순(상단 고정은 올리지 않는다). beforeAt·beforeId 가 둘 다 있으면 그 행보다 뒤만
   * 읽는다(키셋). 건수는 세지 않는다.
   */
  public List<SearchRow> searchReadable(
      long userId, boolean hasManage, String q, OffsetDateTime beforeAt, Long beforeId, int limit) {
    Condition where = readable(userId, hasManage).and(matches(q));
    if (beforeAt != null && beforeId != null) {
      // 정렬 키와 같은 튜플 비교라 작성 시각이 같은 글이 쪽 경계에 걸려도 빠지거나 겹치지 않는다.
      where = where.and(DSL.row(BOARD_POST.CREATED_AT, BOARD_POST.ID).lt(beforeAt, beforeId));
    }
    // 제목·작성자에 맞았거나 첨부로만 맞은 글은 본문 발췌가 없으므로 본문(최대 1MB)을 읽지 않는다.
    Field<String> matchedBody =
        DSL.when(matchesTitleOrAuthor(q).not().and(matchesBody(q)), BOARD_POST.BODY)
            .as("matched_body");
    return dsl.select(
            BOARD_POST.ID,
            BOARD_POST.BOARD_ID,
            BOARD.NAME,
            BOARD_POST.TITLE,
            BOARD_POST.AUTHOR_ID,
            BOARD_POST.CREATED_AT,
            matchedBody)
        .from(BOARD_POST)
        .join(BOARD)
        .on(BOARD.ID.eq(BOARD_POST.BOARD_ID))
        .where(where)
        .orderBy(BOARD_POST.CREATED_AT.desc(), BOARD_POST.ID.desc())
        .limit(limit)
        .fetch(
            r ->
                new SearchRow(
                    r.get(BOARD_POST.ID),
                    r.get(BOARD_POST.BOARD_ID),
                    r.get(BOARD.NAME),
                    r.get(BOARD_POST.TITLE),
                    r.get(BOARD_POST.AUTHOR_ID),
                    r.get(BOARD_POST.CREATED_AT),
                    r.get(matchedBody)));
  }

  /** 내가 담은 글 — 담은 때 내림차순. 읽을 수 없게 된 게시판의 글은 뺀다(담은 행은 남는다). */
  public Slice findBookmarked(
      long userId, boolean hasManage, LocalDate today, long offset, int limit) {
    Table<?> source =
        BOARD_POST
            .join(BOARD_BOOKMARK)
            .on(BOARD_BOOKMARK.POST_ID.eq(BOARD_POST.ID))
            .and(BOARD_BOOKMARK.USER_ID.eq(userId));
    return slice(
        source,
        readable(userId, hasManage),
        List.of(BOARD_BOOKMARK.CREATED_AT.desc(), BOARD_POST.ID.desc()),
        userId,
        today,
        offset,
        limit);
  }

  /** 확인할 필독(WP-3167) — 필독 중이고 내가 대상이며 아직 확인하지 않은 글, 최신순. 대상 판정은 게시판 쪽에서 한 번에 거른다. */
  public Slice findMustRead(long userId, LocalDate today, long offset, int limit) {
    Condition where =
        mustReadActive(today)
            .and(
                BOARD_POST.BOARD_ID.in(
                    DSL.select(BOARD.ID)
                        .from(BOARD)
                        .where(BOARD.MUST_READ_ENABLED.isTrue())
                        .and(BoardAccess.activeHumanInScope(BOARD.ID, DSL.val(userId)))))
            .and(
                DSL.notExists(
                    DSL.selectOne()
                        .from(BOARD_POST_CONFIRMATION)
                        .where(BOARD_POST_CONFIRMATION.POST_ID.eq(BOARD_POST.ID))
                        .and(BOARD_POST_CONFIRMATION.USER_ID.eq(userId))));
    return slice(
        BOARD_POST,
        where,
        List.of(BOARD_POST.CREATED_AT.desc(), BOARD_POST.ID.desc()),
        userId,
        today,
        offset,
        limit);
  }

  /** 상세 한 건. */
  public Optional<DetailRow> findDetail(long postId, long userId, LocalDate today) {
    List<SelectFieldOrAsterisk> fields = new ArrayList<>(listFields(userId, today));
    fields.addAll(
        List.of(
            BOARD_POST.BODY,
            BOARD_POST.VERSION,
            BOARD_POST.UPDATED_AT,
            BOARD_POST.EDITED,
            BOARD_POST.MUST_READ_UNTIL,
            BOARD_POST.PINNED_UNTIL,
            BOARD_POST.LAST_REMINDED_ON,
            BOARD_POST.AI_DRAFTED));
    return dsl.select(fields)
        .from(BOARD_POST)
        .join(BOARD)
        .on(BOARD.ID.eq(BOARD_POST.BOARD_ID))
        .where(BOARD_POST.ID.eq(postId))
        .fetchOptional(
            r ->
                new DetailRow(
                    map(r, null),
                    r.get(BOARD_POST.BODY),
                    r.get(BOARD_POST.VERSION),
                    r.get(BOARD_POST.UPDATED_AT),
                    r.get(BOARD_POST.EDITED),
                    r.get(BOARD_POST.MUST_READ_UNTIL),
                    r.get(BOARD_POST.PINNED_UNTIL),
                    r.get(BOARD_POST.LAST_REMINDED_ON),
                    r.get(BOARD_POST.AI_DRAFTED)));
  }

  /**
   * 게시판의 다음 글 번호를 뽑는다. 게시판 행을 갱신하며 잠그므로 동시에 쓰는 트랜잭션은 차례로 받는다 — 글 INSERT 와 같은 트랜잭션에서 불러야 한다. 없는
   * 게시판이면 empty.
   */
  public Optional<Integer> nextPostNo(long boardId) {
    return dsl.update(BOARD)
        .set(BOARD.LAST_POST_NO, BOARD.LAST_POST_NO.plus(1))
        .where(BOARD.ID.eq(boardId))
        .returningResult(BOARD.LAST_POST_NO)
        .fetchOptional(BOARD.LAST_POST_NO);
  }

  /** 글을 넣고 id 를 돌려준다. createdAt 이 null 이면 DB 기본값(지금)이다. */
  public long insert(
      long boardId,
      int postNo,
      String title,
      String body,
      long authorId,
      OffsetDateTime createdAt,
      LocalDate mustReadUntil,
      LocalDate pinnedUntil,
      boolean aiDrafted) {
    return dsl.insertInto(BOARD_POST)
        .set(BOARD_POST.BOARD_ID, boardId)
        .set(BOARD_POST.POST_NO, postNo)
        .set(BOARD_POST.TITLE, title)
        .set(BOARD_POST.BODY, body)
        .set(BOARD_POST.AUTHOR_ID, authorId)
        .set(
            BOARD_POST.CREATED_AT,
            createdAt == null
                ? DSL.defaultValue(BOARD_POST.CREATED_AT)
                : DSL.val(createdAt, BOARD_POST.CREATED_AT))
        .set(BOARD_POST.MUST_READ_UNTIL, mustReadUntil)
        .set(BOARD_POST.PINNED_UNTIL, pinnedUntil)
        .set(BOARD_POST.AI_DRAFTED, aiDrafted)
        .returning(BOARD_POST.ID)
        .fetchOne()
        .getId();
  }

  /** 본문을 같은 글의 다른 저장 형태(NFC)로 바꾼다 — 고친 것이 아니므로 버전·고친 시각·「수정됨」은 그대로다(WP-3451). */
  public void replaceSameBody(long postId, String body) {
    dsl.update(BOARD_POST).set(BOARD_POST.BODY, body).where(BOARD_POST.ID.eq(postId)).execute();
  }

  /** 버전이 그대로일 때만 고친다(한 문장 — 읽고 쓰는 사이에 끼어들 수 없다). 고쳤으면 true. */
  public boolean updateIfVersion(long postId, long version, String title, String body) {
    return dsl.update(BOARD_POST)
            .set(BOARD_POST.TITLE, title)
            .set(BOARD_POST.BODY, body)
            .set(BOARD_POST.VERSION, BOARD_POST.VERSION.plus(1))
            .set(BOARD_POST.EDITED, true)
            .set(BOARD_POST.UPDATED_AT, OffsetDateTime.now())
            .where(BOARD_POST.ID.eq(postId))
            .and(BOARD_POST.VERSION.eq(version))
            .execute()
        == 1;
  }

  /**
   * 오늘 다시 알렸다고 표시한다(WP-3167). 조건과 갱신이 한 문장이라 동시에 온 두 요청 중 하나만 참이다. version·updated_at 은 두어 글을 고친
   * 것으로 보이지 않게 한다.
   */
  public boolean markReminded(long postId, LocalDate today) {
    return dsl.update(BOARD_POST)
            .set(BOARD_POST.LAST_REMINDED_ON, today)
            .where(BOARD_POST.ID.eq(postId))
            .and(
                BOARD_POST
                    .LAST_REMINDED_ON
                    .isNull()
                    .or(BOARD_POST.LAST_REMINDED_ON.lessThan(today)))
            .execute()
        == 1;
  }

  /**
   * 필독·고정 끝 날짜를 바꾼다(WP-3167). 내용 저장이 아니라 수정 시각·「수정됨」은 건드리지 않는다. 버전은 부른 쪽이 필요할 때 {@link
   * #bumpVersion} 로 올린다.
   */
  public void updateNotice(long postId, LocalDate mustReadUntil, LocalDate pinnedUntil) {
    dsl.update(BOARD_POST)
        .set(BOARD_POST.MUST_READ_UNTIL, mustReadUntil)
        .set(BOARD_POST.PINNED_UNTIL, pinnedUntil)
        .where(BOARD_POST.ID.eq(postId))
        .execute();
  }

  /**
   * 작성자·작성일을 바꾼다(WP-3446). 내용 저장이 아니라 수정 시각·「수정됨」은 두고, 버전은 부른 쪽이 올린다. authorId 는 지워진 작성자를 그대로 둘 때
   * null 이다.
   */
  public void updateAuthorship(long postId, Long authorId, OffsetDateTime createdAt) {
    dsl.update(BOARD_POST)
        .set(BOARD_POST.AUTHOR_ID, authorId)
        .set(BOARD_POST.CREATED_AT, createdAt)
        .where(BOARD_POST.ID.eq(postId))
        .execute();
  }

  /** 버전이 그대로일 때만 버전을 올린다 — 끝 날짜(WP-3167)나 작성자·작성일(WP-3446)만 바뀐 저장. 올렸으면 true. */
  public boolean bumpVersion(long postId, long version) {
    return dsl.update(BOARD_POST)
            .set(BOARD_POST.VERSION, BOARD_POST.VERSION.plus(1))
            .where(BOARD_POST.ID.eq(postId))
            .and(BOARD_POST.VERSION.eq(version))
            .execute()
        == 1;
  }

  /** 글을 지운다 — 댓글·북마크·알림은 FK CASCADE. */
  public void delete(long postId) {
    dsl.deleteFrom(BOARD_POST).where(BOARD_POST.ID.eq(postId)).execute();
  }

  /** 조회수 +1 — 버전·수정 시각은 건드리지 않는다. */
  public void incrementViews(long postId) {
    dsl.update(BOARD_POST)
        .set(BOARD_POST.VIEW_COUNT, BOARD_POST.VIEW_COUNT.plus(1))
        .where(BOARD_POST.ID.eq(postId))
        .execute();
  }

  /** 북마크(이미 담았으면 그대로 — 담은 때도 유지). */
  public void bookmark(long postId, long userId) {
    dsl.insertInto(BOARD_BOOKMARK)
        .set(BOARD_BOOKMARK.POST_ID, postId)
        .set(BOARD_BOOKMARK.USER_ID, userId)
        .onConflictDoNothing()
        .execute();
  }

  /** 북마크 빼기(담은 적이 없으면 아무 일도 없다). */
  public void unbookmark(long postId, long userId) {
    dsl.deleteFrom(BOARD_BOOKMARK)
        .where(BOARD_BOOKMARK.POST_ID.eq(postId))
        .and(BOARD_BOOKMARK.USER_ID.eq(userId))
        .execute();
  }

  /** 멘션 후보 — 이 게시판 글을 읽고 알림도 받는 활성 사람(범위 안 사람과 게시판 관리자, 이름순). */
  public List<MentionCandidate> mentionCandidates(long boardId) {
    return dsl.select(USER.ID, USER.USERNAME, USER.NAME, USER.KIND)
        .from(USER)
        .where(USER.ID.in(BoardAccess.activeHumanAudience(DSL.val(boardId))))
        .orderBy(NameOrder.key(USER.NAME).asc(), USER.ID.asc())
        .limit(MENTION_CANDIDATE_LIMIT)
        .fetch(r -> new MentionCandidate(r.value1(), r.value2(), r.value3(), r.value4()));
  }

  /** 그 사람이 읽을 수 있는 게시판의 글인가 — 게시판 쪽에서 한 번 거른다(글마다 판정하지 않게). */
  private static Condition readable(long userId, boolean hasManage) {
    return BOARD_POST.BOARD_ID.in(
        DSL.select(BOARD.ID)
            .from(BOARD)
            .where(BoardAccess.canRead(BOARD.ID, DSL.val(userId), hasManage)));
  }

  /** 검색 조건 — 글 자체({@link #matchesText}) 또는 첨부. 값싼 글 쪽 조건을 앞에 둔다. % · _ 는 글자 그대로 찾는다. */
  private static Condition matches(String q) {
    return DSL.or(matchesText(q), matchesAttachment(q));
  }

  /** 제목·작성자 이름·본문 부분 일치 — 검색 조건과 「첨부로만 맞은 글」 판정이 함께 쓴다. */
  private static Condition matchesText(String q) {
    return DSL.or(matchesTitleOrAuthor(q), matchesBody(q));
  }

  /**
   * 본문 부분 일치 — 화면에 글자로 보이지 않는 그림 마크다운과 멘션 토큰을 빼고 찾는다. 뺀 자리에는 줄바꿈을 두어 앞뒤 글자가 이어 붙어 걸리지 않게 한다. 정규식
   * 치환은 원문이 맞은 글에만 한다.
   */
  private static Condition matchesBody(String q) {
    String pattern = LikePatternUtils.containsPattern(q);
    return BOARD_POST
        .BODY
        .likeIgnoreCase(pattern, '\\')
        .and(
            DSL.regexpReplaceAll(BOARD_POST.BODY, hiddenInBody(), DSL.inline("\n"))
                .likeIgnoreCase(pattern, '\\'));
  }

  /**
   * 그 글의 첨부 가운데 하나라도 맞는가 — 조인이 아니라 EXISTS 라 글은 한 번만 나오고 건수도 글 수다.
   *
   * <p>OFFSET 0 은 결과를 바꾸지 않지만 지우면 안 된다. 없으면 Postgres 가 EXISTS 를 「맞은 첨부 전체를 먼저 모으는」 hashed SubPlan
   * 으로 바꿔, 게시판 하나만 찾아도 모든 게시판의 첨부 글자를 읽는다. 있으면 앞 조건을 통과한 글의 첨부만 글마다 읽는다.
   */
  private static Condition matchesAttachment(String q) {
    return DSL.exists(
        DSL.selectOne()
            .from(BOARD_POST_ATTACHMENT)
            .join(FILE)
            .on(FILE.ID.eq(BOARD_POST_ATTACHMENT.FILE_ID))
            .leftJoin(FILE_EXTRACTION)
            .on(FILE_EXTRACTION.FILE_ID.eq(FILE.ID))
            .where(BOARD_POST_ATTACHMENT.POST_ID.eq(BOARD_POST.ID))
            .and(attachmentContains(FILE.ORIGINAL_NAME, FILE_EXTRACTION.EXTRACTED_TEXT, q))
            .offset(DSL.inline(0)));
  }

  /** 파일 이름 또는 추출 글자 부분 일치. 추출 행이 없거나 글자가 없으면 이름으로만 맞는다(추출 상태는 보지 않는다). */
  private static Condition attachmentContains(Field<String> name, Field<String> text, String q) {
    Condition raw = textContains(text, q);
    // 쪽 표식에 걸릴 수 있는 검색어면 표식이 아닌 줄에도 있는지 한 번 더 본다 — 정규식은 원문이 맞은 첨부에만 돈다.
    return DSL.or(
        nameContains(name, q), canHitPageMarker(q) ? raw.and(outsidePageMarkers(text, q)) : raw);
  }

  /** 파일 이름 부분 일치 — 검색 조건과 「이름이 맞은 첨부 먼저」 판정이 함께 쓴다. */
  private static Condition nameContains(Field<String> name, String q) {
    return name.likeIgnoreCase(LikePatternUtils.containsPattern(q), '\\');
  }

  /**
   * 쪽 표식이 아닌 줄에 검색어가 있는가 — {@link #canHitPageMarker} 인 검색어(표식의 일부)에만 쓴다. 표식을 치환으로 지우고 찾는 것과 결과가 같지만
   * 첫 맞은 줄에서 멈추고 글자를 새로 만들지 않아 빠르다(첨부 1,000개·123MB 에서 「2026」 0.98초 → 0.54초).
   */
  private static Condition outsidePageMarkers(Field<String> text, String q) {
    // 표식의 일부인 검색어에서 정규식 기호는 대괄호뿐이다.
    String escaped = q.replaceAll("[\\[\\]]", "\\\\$0");
    return text.likeRegex("(?n)^(?!" + PAGE_MARKER + ").*" + escaped);
  }

  /** 쪽 표식 줄을 뺀 추출 글자 — 글자 전체를 새로 만들므로 여러 첨부를 훑는 조건에는 쓰지 않는다. */
  private static Field<String> withoutPageMarkers(Field<String> text) {
    return DSL.regexpReplaceAll(text, DSL.inline(PAGE_MARKER_LINE), DSL.inline("\n"));
  }

  /**
   * 쪽 표식 안에서 맞을 수 있는 검색어인가 — 표식은 앞뒤가 줄바꿈이라 줄바꿈 없는 검색어는 「[페이지 N]」의 일부일 때만 걸린다. 쪽 번호는 무엇이든 될 수 있어 숫자는
   * 하나로 본다.
   */
  private static boolean canHitPageMarker(String q) {
    return "[페이지 0]".contains(q.replaceAll("[0-9]+", "0"));
  }

  /**
   * 긴 글자의 부분 일치. 대소문자가 없는 검색어(한글·숫자 등)는 LIKE 로 찾는다 — 결과는 ILIKE 와 같고, 글자 전체를 소문자로 바꾸지 않아 훨씬 빠르다(첨부
   * 1,000개·123MB 에서 1.38초 → 0.34초).
   */
  private static Condition textContains(Field<String> text, String q) {
    String pattern = LikePatternUtils.containsPattern(q);
    return isCaseless(q) ? text.like(pattern, '\\') : text.likeIgnoreCase(pattern, '\\');
  }

  /**
   * 맞은 자리(1부터, 없으면 0) — {@link #textContains} 와 같은 까닭으로 대소문자가 있을 때만 소문자로 바꾼다. 글자 그대로 찾으므로 이스케이프하지
   * 않는다.
   */
  private static Field<Integer> positionOf(String q, Field<String> text) {
    return isCaseless(q)
        ? DSL.field("strpos({0}, {1})", Integer.class, text, DSL.val(q))
        : DSL.field("strpos(lower({0}), lower({1}))", Integer.class, text, DSL.val(q));
  }

  /** 대소문자를 바꿔도 그대로인 검색어인가. */
  private static boolean isCaseless(String q) {
    return q.equals(q.toLowerCase(Locale.ROOT)) && q.equals(q.toUpperCase(Locale.ROOT));
  }

  /** 제목 또는 작성자 이름 부분 일치 — 검색 조건과 「발췌가 필요 없는 글」 판정이 함께 쓴다. */
  private static Condition matchesTitleOrAuthor(String q) {
    String pattern = LikePatternUtils.containsPattern(q);
    return DSL.or(
        BOARD_POST.TITLE.likeIgnoreCase(pattern, '\\'),
        DSL.exists(
            DSL.selectOne()
                .from(USER)
                .where(USER.ID.eq(BOARD_POST.AUTHOR_ID))
                .and(USER.NAME.likeIgnoreCase(pattern, '\\'))));
  }

  /**
   * 그 글의 본문에서 글자로 보이지 않는 부분(SQL 정규식) — 그림으로 그려지는 마크다운(그 글이 있는 게시판의 그림과 https 그림, 화면의 {@code
   * BoardPostImage} 와 같은 기준)과 멘션 토큰({@code MentionParser} 와 같은 모양). 다른 게시판의 그림은 화면에 이름이 글자로 보이므로 빼지
   * 않는다. 게시판 번호는 글마다 다르므로 열에서 읽는다.
   */
  private static Field<String> hiddenInBody() {
    return DSL.concat(
        DSL.inline("!\\[[^]\\n]*\\]\\((/api/v1/boards/"),
        BOARD_POST.BOARD_ID.cast(String.class),
        DSL.inline("/images/[0-9]{1,18}|https://[^)\\n]*)\\)|" + MentionParser.tokenRegex()));
  }

  /**
   * 목록 공통 — 쪽(게시판 이름·댓글 수·북마크 여부·본문 앞부분까지)을 먼저 받고, 마지막 쪽이면 건수를 거기서 셈해 세는 질의를 아낀다(필독 배지가 주기적으로 부른다).
   * 필독 조건이 게시판 열을 보므로 두 질의 모두 BOARD 를 조인한다.
   */
  private Slice slice(
      Table<?> source,
      Condition where,
      List<? extends OrderField<?>> order,
      long userId,
      LocalDate today,
      long offset,
      int limit) {
    Table<?> joined = source.join(BOARD).on(BOARD.ID.eq(BOARD_POST.BOARD_ID));
    List<SelectFieldOrAsterisk> fields = new ArrayList<>(listFields(userId, today));
    fields.add(BODY_HEAD);
    List<ListRow> rows =
        dsl.select(fields)
            .from(joined)
            .where(where)
            .orderBy(order)
            .offset(offset)
            .limit(limit)
            .fetch(r -> map(r, r.get(BODY_HEAD)));
    boolean lastPage = rows.size() < limit && (offset == 0 || !rows.isEmpty());
    long total =
        lastPage
            ? offset + rows.size()
            : dsl.selectCount().from(joined).where(where).fetchSingle().value1();
    return new Slice(rows, total);
  }

  private static List<SelectFieldOrAsterisk> listFields(long userId, LocalDate today) {
    // 북마크 목록은 바깥에서 BOARD_BOOKMARK 를 조인하므로 별칭으로 본다.
    var mine = BOARD_BOOKMARK.as("bp_bm");
    return List.of(
        BOARD_POST.ID,
        BOARD_POST.BOARD_ID,
        BOARD.NAME,
        BOARD_POST.POST_NO,
        BOARD_POST.TITLE,
        BOARD_POST.AUTHOR_ID,
        BOARD_POST.CREATED_AT,
        BOARD_POST.VIEW_COUNT,
        COMMENT_COUNT,
        HAS_ATTACHMENT,
        DSL.field(
                DSL.exists(
                    DSL.selectOne()
                        .from(mine)
                        .where(mine.POST_ID.eq(BOARD_POST.ID))
                        .and(mine.USER_ID.eq(userId))))
            .as(BOOKMARKED),
        DSL.field(mustReadActive(today)).as(MUST_READ),
        DSL.field(pinActive(today)).as(PINNED),
        BOARD.READ_STATUS_ENABLED);
  }

  /** bodyHead 는 목록에서만 — 상세는 본문 전체를 따로 읽으므로 null 이다. */
  private ListRow map(Record r, String bodyHead) {
    return new ListRow(
        r.get(BOARD_POST.ID),
        r.get(BOARD_POST.BOARD_ID),
        r.get(BOARD.NAME),
        r.get(BOARD_POST.POST_NO),
        r.get(BOARD_POST.TITLE),
        r.get(BOARD_POST.AUTHOR_ID),
        r.get(BOARD_POST.CREATED_AT),
        r.get(BOARD_POST.VIEW_COUNT),
        r.get(COMMENT_COUNT),
        Boolean.TRUE.equals(r.get(HAS_ATTACHMENT)),
        Boolean.TRUE.equals(r.get(BOOKMARKED)),
        Boolean.TRUE.equals(r.get(MUST_READ)),
        Boolean.TRUE.equals(r.get(PINNED)),
        r.get(BOARD.READ_STATUS_ENABLED),
        bodyHead);
  }

  /**
   * 새 글 알림을 받을 사람 — 알림 후보({@link BoardAccess#activeHumanAudience})에서 excluded(글쓴이·등록한 사람)와 이 게시판
   * 알림을 끈 사람을 뺀다.
   */
  public List<Long> newPostRecipients(long boardId, Collection<Long> excluded) {
    return dsl.select(USER.ID)
        .from(USER)
        .where(USER.ID.in(BoardAccess.activeHumanAudience(DSL.val(boardId))))
        .and(USER.ID.notIn(excluded))
        .and(
            USER.ID.notIn(
                DSL.select(BOARD_MUTE.USER_ID)
                    .from(BOARD_MUTE)
                    .where(BOARD_MUTE.BOARD_ID.eq(boardId))))
        .fetch(USER.ID);
  }
}
