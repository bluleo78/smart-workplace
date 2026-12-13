package com.workplace.messaging.repository;

import static com.workplace.jooq.Tables.MESSAGE;
import static com.workplace.jooq.Tables.USER;

import com.workplace.global.dto.MentionResponse;
import com.workplace.global.time.SupportedDates;
import com.workplace.messaging.dto.MessagePage;
import com.workplace.messaging.dto.MessageResponse;
import java.nio.charset.StandardCharsets;
import java.time.Instant;
import java.time.OffsetDateTime;
import java.time.ZoneOffset;
import java.util.Base64;
import java.util.List;
import java.util.Optional;
import lombok.RequiredArgsConstructor;
import lombok.SneakyThrows;
import org.jooq.Condition;
import org.jooq.DSLContext;
import org.jooq.Field;
import org.jooq.JSONB;
import org.jooq.Record;
import org.jooq.Record5;
import org.jooq.SelectConditionStep;
import org.jooq.impl.DSL;
import org.springframework.stereotype.Repository;
import tools.jackson.databind.ObjectMapper;

/**
 * message 리포지토리. cursor = base64(epochSecond|nano|id) DESC. soft-deleted 메시지는 body 를 "(삭제됨)" 으로
 * 마스킹해 응답에 포함 (UI 순서 보존). mentions 는 user.id 의 long[] 형태로 JSONB 저장하고, 조회 시 MentionResolver 로
 * hydrate.
 */
@Repository
@RequiredArgsConstructor
public class MessageRepository {

  private static final String DELETED_BODY = "(삭제됨)";
  private static final int MAX_LIMIT = 100;

  private final DSLContext dsl;
  private final ObjectMapper objectMapper;

  /** 메시지 작성 후 ID 반환. mentions 는 user.id 의 long[] 형태로 저장. parentMessageId 있으면 스레드 답글. */
  public long insert(
      long channelId, long authorId, String body, List<Long> mentionUserIds, Long parentMessageId) {
    return dsl.insertInto(MESSAGE)
        .set(MESSAGE.CHANNEL_ID, channelId)
        .set(MESSAGE.AUTHOR_ID, authorId)
        .set(MESSAGE.BODY, body)
        .set(MESSAGE.MENTIONS, JSONB.valueOf(toJson(mentionUserIds)))
        .set(MESSAGE.PARENT_MESSAGE_ID, parentMessageId)
        .returning(MESSAGE.ID)
        .fetchOne()
        .getId();
  }

  /**
   * 메시지 body·mentions·edited_at 수정. 삭제된 메시지는 건드리지 않는다(WP-509 — 삭제 뒤 수정 요청이 가려진 본문을 덮어썼다). 바뀐 행 수를
   * 돌려준다(0 = 없거나 삭제됨).
   */
  public int update(long id, String body, java.util.List<Long> mentionUserIds) {
    return dsl.update(MESSAGE)
        .set(MESSAGE.BODY, body)
        .set(MESSAGE.MENTIONS, JSONB.valueOf(toJson(mentionUserIds)))
        .set(MESSAGE.EDITED_AT, java.time.OffsetDateTime.now())
        .where(MESSAGE.ID.eq(id))
        .and(MESSAGE.DELETED_AT.isNull())
        .execute();
  }

  /** soft-delete: deleted_at 설정. 이미 삭제된 메시지는 처음 삭제 시각을 지킨다. 바뀐 행 수를 돌려준다(0 = 이미 삭제됨). */
  public int softDelete(long id) {
    return dsl.update(MESSAGE)
        .set(MESSAGE.DELETED_AT, java.time.OffsetDateTime.now())
        .where(MESSAGE.ID.eq(id))
        .and(MESSAGE.DELETED_AT.isNull())
        .execute();
  }

  /** 메시지 작성자 id 조회. 미존재 시 Optional.empty(). */
  public Optional<Long> findAuthorId(long id) {
    return dsl.select(MESSAGE.AUTHOR_ID)
        .from(MESSAGE)
        .where(MESSAGE.ID.eq(id))
        .fetchOptional(MESSAGE.AUTHOR_ID);
  }

  /** 메시지 채널 id 조회. 미존재 시 Optional.empty(). */
  public Optional<Long> findChannelId(long id) {
    return dsl.select(MESSAGE.CHANNEL_ID)
        .from(MESSAGE)
        .where(MESSAGE.ID.eq(id))
        .fetchOptional(MESSAGE.CHANNEL_ID);
  }

  /**
   * 메시지 행 잠금(SELECT … FOR NO KEY UPDATE, WP-778) — 같은 메시지에 대한 리액션 추가의 「개수 확인 → 삽입」을 트랜잭션 끝까지 직렬화한다.
   * 잠그지 않으면 동시 요청이 모두 상한 미만으로 읽고 함께 삽입해 1인 20개·이모지 50종 상한을 넘었다. 리액션 행 삽입이 거는 FK 공유 잠금과는 충돌하지 않는다.
   */
  public void lockForReaction(long id) {
    dsl.select(MESSAGE.ID).from(MESSAGE).where(MESSAGE.ID.eq(id)).forNoKeyUpdate().fetch();
  }

  /**
   * 살아 있는 메시지 행을 잠근다(SELECT … FOR NO KEY UPDATE, WP-1679) — 수정에서 첨부를 뺄 때 「지금 첨부 읽기 → keep 비교 → 연결
   * 삭제」를 트랜잭션 끝까지 직렬화한다. 잠그지 않으면 같은 메시지를 동시에 고치는 두 요청이 같은 옛 첨부 목록과 비교해, 이미 빠진 첨부를 남기라는 요청이 통과한다.
   *
   * <p>FOR UPDATE 가 아니라 NO KEY UPDATE 인 이유: FOR UPDATE 는 이 메시지를 FK 로 가리키는 반응·답글·첨부 행 삽입이 거는 KEY
   * SHARE 잠금과도 충돌해, 수정 트랜잭션이 끝날 때까지 남의 반응·답글이 막힌다. NO KEY UPDATE 는 KEY SHARE 와는 충돌하지 않고 같은 행의 NO
   * KEY UPDATE·UPDATE 와는 충돌하므로, 동시 수정끼리의 직렬화는 그대로 지킨다({@link #lockForReaction} 과 같은 잠금 수준).
   *
   * @return 잠갔으면 true, 없거나 삭제된 메시지면 false
   */
  public boolean lockActive(long id) {
    return !dsl.select(MESSAGE.ID)
        .from(MESSAGE)
        .where(MESSAGE.ID.eq(id))
        .and(MESSAGE.DELETED_AT.isNull())
        .forNoKeyUpdate()
        .fetch()
        .isEmpty();
  }

  /** soft-delete 된 메시지인가(없는 메시지는 false). */
  public boolean isDeleted(long id) {
    return dsl.fetchExists(MESSAGE, MESSAGE.ID.eq(id).and(MESSAGE.DELETED_AT.isNotNull()));
  }

  /** 메시지가 해당 채널 소속인지. 다운로드 시 메시지-채널 정합성 검증용. */
  public boolean belongsToChannel(long messageId, long channelId) {
    return dsl.fetchExists(
        dsl.selectFrom(MESSAGE)
            .where(MESSAGE.ID.eq(messageId))
            .and(MESSAGE.CHANNEL_ID.eq(channelId)));
  }

  /** 메시지의 channel_id + parent_message_id + author_id 조회(스레드 부모 검증·팔로우용). 미존재 시 empty. */
  public Optional<MessageRef> findRef(long id) {
    return dsl.select(MESSAGE.CHANNEL_ID, MESSAGE.PARENT_MESSAGE_ID, MESSAGE.AUTHOR_ID)
        .from(MESSAGE)
        .where(MESSAGE.ID.eq(id))
        .fetchOptional(
            r ->
                new MessageRef(
                    r.get(MESSAGE.CHANNEL_ID),
                    r.get(MESSAGE.PARENT_MESSAGE_ID),
                    r.get(MESSAGE.AUTHOR_ID)));
  }

  /** 부모 검증/팔로우용 경량 메시지 참조. parentMessageId == null 이면 최상위 메시지. */
  public record MessageRef(long channelId, Long parentMessageId, long authorId) {}

  /** 스레드의 최신 답글 id(없으면 0). 패널 열기 시 watermark 설정용. */
  public long maxReplyId(long rootId) {
    Long v =
        dsl.select(DSL.max(MESSAGE.ID))
            .from(MESSAGE)
            .where(MESSAGE.PARENT_MESSAGE_ID.eq(rootId).and(MESSAGE.DELETED_AT.isNull()))
            .fetchOne(0, Long.class);
    return v == null ? 0L : v;
  }

  /** 이 메시지에 달린 답글 수 상관 서브쿼리(삭제 포함 — 패널 표시와 일치). */
  private static Field<Integer> replyCountField() {
    com.workplace.jooq.tables.Message child = MESSAGE.as("child");
    return DSL.selectCount()
        .from(child)
        .where(child.PARENT_MESSAGE_ID.eq(MESSAGE.ID))
        .asField("reply_count");
  }

  /** id 로 단건 조회. soft-deleted 도 body 마스킹해 반환. */
  public Optional<MessageResponse> findById(long id, MentionResolver resolver) {
    return dsl.select(
            MESSAGE.ID,
            MESSAGE.CHANNEL_ID,
            MESSAGE.AUTHOR_ID,
            USER.NAME,
            USER.KIND,
            MESSAGE.BODY,
            MESSAGE.MENTIONS,
            MESSAGE.CREATED_AT,
            MESSAGE.EDITED_AT,
            MESSAGE.DELETED_AT,
            MESSAGE.PARENT_MESSAGE_ID,
            MESSAGE.LINK_PREVIEWS_DISMISSED,
            replyCountField())
        .from(MESSAGE)
        .join(USER)
        .on(USER.ID.eq(MESSAGE.AUTHOR_ID))
        .where(MESSAGE.ID.eq(id))
        .fetchOptional(r -> toResponse(r, resolver));
  }

  /**
   * Cursor 페이징. nextCursor 는 base64(epochSecond|nano|id). DESC 정렬. parent IS NULL 인 최상위 메시지만 반환.
   */
  public MessagePage findPage(long channelId, String cursor, int limit, MentionResolver resolver) {
    // 0·음수 limit 는 subList 범위 오류(400 원문)를 냈다 — 1~MAX_LIMIT 로 맞춘다(WP-512).
    int safeLimit = Math.clamp(limit, 1, MAX_LIMIT);
    SelectConditionStep<?> query =
        dsl.select(
                MESSAGE.ID,
                MESSAGE.CHANNEL_ID,
                MESSAGE.AUTHOR_ID,
                USER.NAME,
                USER.KIND,
                MESSAGE.BODY,
                MESSAGE.MENTIONS,
                MESSAGE.CREATED_AT,
                MESSAGE.EDITED_AT,
                MESSAGE.DELETED_AT,
                MESSAGE.PARENT_MESSAGE_ID,
                MESSAGE.LINK_PREVIEWS_DISMISSED,
                replyCountField())
            .from(MESSAGE)
            .join(USER)
            .on(USER.ID.eq(MESSAGE.AUTHOR_ID))
            .where(MESSAGE.CHANNEL_ID.eq(channelId).and(MESSAGE.PARENT_MESSAGE_ID.isNull()));

    if (cursor != null && !cursor.isEmpty()) {
      Cursor c = Cursor.decode(cursor);
      OffsetDateTime cursorTs = OffsetDateTime.ofInstant(c.createdAt(), ZoneOffset.UTC);
      query =
          query.and(
              MESSAGE
                  .CREATED_AT
                  .lessThan(cursorTs)
                  .or(MESSAGE.CREATED_AT.eq(cursorTs).and(MESSAGE.ID.lessThan(c.id()))));
    }

    List<MessageResponse> items =
        query
            .orderBy(MESSAGE.CREATED_AT.desc(), MESSAGE.ID.desc())
            .limit(safeLimit + 1)
            .fetch(r -> toResponse(r, resolver));

    boolean hasMore = items.size() > safeLimit;
    if (hasMore) items = items.subList(0, safeLimit);
    String nextCursor = null;
    if (hasMore && !items.isEmpty()) {
      MessageResponse last = items.get(items.size() - 1);
      nextCursor = Cursor.encode(new Cursor(last.createdAt(), last.id()));
    }
    return new MessagePage(items, nextCursor, hasMore);
  }

  /** 특정 부모 메시지의 답글 페이지. 오래된→최신(ASC) keyset. soft-deleted 답글도 마스킹해 포함. */
  public MessagePage findThreadPage(
      long parentMessageId, long channelId, String cursor, int limit, MentionResolver resolver) {
    // 0·음수 limit 는 subList 범위 오류(400 원문)를 냈다 — 1~MAX_LIMIT 로 맞춘다(WP-512).
    int safeLimit = Math.clamp(limit, 1, MAX_LIMIT);
    SelectConditionStep<?> query =
        dsl.select(
                MESSAGE.ID,
                MESSAGE.CHANNEL_ID,
                MESSAGE.AUTHOR_ID,
                USER.NAME,
                USER.KIND,
                MESSAGE.BODY,
                MESSAGE.MENTIONS,
                MESSAGE.CREATED_AT,
                MESSAGE.EDITED_AT,
                MESSAGE.DELETED_AT,
                MESSAGE.PARENT_MESSAGE_ID,
                MESSAGE.LINK_PREVIEWS_DISMISSED,
                replyCountField())
            .from(MESSAGE)
            .join(USER)
            .on(USER.ID.eq(MESSAGE.AUTHOR_ID))
            // 부모와 같은 채널의 답글만(WP-726 — 다른 채널 메시지가 답글로 붙어 있으면 새지 않게).
            .where(MESSAGE.PARENT_MESSAGE_ID.eq(parentMessageId))
            .and(MESSAGE.CHANNEL_ID.eq(channelId));

    if (cursor != null && !cursor.isEmpty()) {
      Cursor c = Cursor.decode(cursor);
      OffsetDateTime cursorTs = OffsetDateTime.ofInstant(c.createdAt(), ZoneOffset.UTC);
      query =
          query.and(
              MESSAGE
                  .CREATED_AT
                  .greaterThan(cursorTs)
                  .or(MESSAGE.CREATED_AT.eq(cursorTs).and(MESSAGE.ID.greaterThan(c.id()))));
    }

    List<MessageResponse> items =
        query
            .orderBy(MESSAGE.CREATED_AT.asc(), MESSAGE.ID.asc())
            .limit(safeLimit + 1)
            .fetch(r -> toResponse(r, resolver));

    boolean hasMore = items.size() > safeLimit;
    if (hasMore) items = items.subList(0, safeLimit);
    String nextCursor = null;
    if (hasMore && !items.isEmpty()) {
      MessageResponse last = items.get(items.size() - 1);
      nextCursor = Cursor.encode(new Cursor(last.createdAt(), last.id()));
    }
    return new MessagePage(items, nextCursor, hasMore);
  }

  /**
   * Record → MessageResponse 변환. soft-deleted 메시지는 body 를 "(삭제됨)" 으로 마스킹. mentions 는 resolver 로
   * hydrate.
   */
  private MessageResponse toResponse(Record r, MentionResolver resolver) {
    boolean deleted = r.get(MESSAGE.DELETED_AT) != null;
    String body = deleted ? DELETED_BODY : r.get(MESSAGE.BODY);
    List<Long> mentionIds = fromJson(r.get(MESSAGE.MENTIONS));
    List<MentionResponse> mentions = resolver.resolve(mentionIds);
    OffsetDateTime created = r.get(MESSAGE.CREATED_AT);
    OffsetDateTime edited = r.get(MESSAGE.EDITED_AT);
    Integer replyCount = r.get("reply_count", Integer.class);
    return new MessageResponse(
        r.get(MESSAGE.ID),
        r.get(MESSAGE.CHANNEL_ID),
        r.get(MESSAGE.AUTHOR_ID),
        r.get(USER.NAME),
        r.get(USER.KIND),
        body,
        mentions,
        r.get(MESSAGE.PARENT_MESSAGE_ID),
        replyCount == null ? 0 : replyCount,
        java.util.List.of(), // reactions 는 service 가 batch enrich
        java.util.List.of(), // attachments 는 service 가 batch enrich
        java.util.List.of(), // driveLinks 는 service 가 batch enrich
        created == null ? null : created.toInstant(),
        edited == null ? null : edited.toInstant(),
        deleted,
        0, // unreadReplyCount — service 가 enrich
        false, // followed — service 가 enrich
        null, // proposal — service 가 batch enrich
        List.of(), // linkPreviews — service 가 batch enrich
        Boolean.TRUE.equals(r.get(MESSAGE.LINK_PREVIEWS_DISMISSED)));
  }

  @SneakyThrows
  private String toJson(List<Long> ids) {
    return objectMapper.writeValueAsString(ids);
  }

  @SneakyThrows
  private List<Long> fromJson(JSONB jsonb) {
    if (jsonb == null) return List.of();
    // Jackson 은 List<Long> 타입 힌트 없이 읽으면 List<Integer> 로 반환한다.
    // 람다 진입 시 자동 (Long) checkcast 가 실패하므로 와일드카드로 받아 명시 변환.
    List<?> raw = objectMapper.readValue(jsonb.data(), List.class);
    return raw.stream().map(n -> ((Number) n).longValue()).toList();
  }

  // ──────────────────────────────────────────────────────────────────────────
  // 어텐션 신호 조회 3종 (#476)
  // ──────────────────────────────────────────────────────────────────────────

  /**
   * 분류 입력용 — 채널의 watermark(uptoExclusiveReadId) 이후·미삭제 채널 본문 메시지 중 오래된 쪽부터 N건(오래된→최신). 배치로
   * watermark 를 앞으로 옮겨 가며 차례로 다 보는 쪽이 쓴다 — 한 번에 최근 것을 봐야 하면 listLatestUnreadForChannel.
   */
  public List<RecentUnread> listRecentUnreadForChannel(
      long channelId, long uptoExclusiveReadId, int limit) {
    return unreadSelect(channelId, uptoExclusiveReadId)
        .orderBy(MESSAGE.ID.asc())
        .limit(limit)
        .fetch(this::toRecentUnread);
  }

  /**
   * 캐치업 요약 입력 — since 이후·미삭제 채널 본문 메시지 중 가장 최근 limit 건(오래된→최신). 상한을 넘으면 오래된 쪽을 버린다: 위
   * listRecentUnreadForChannel(오래된 쪽부터 — 배치 처리용)로 자르면 최근 대화·멘션이 빠졌다(WP-1183).
   */
  public List<RecentUnread> listLatestUnreadForChannel(long channelId, long since, int limit) {
    return latest(unreadSelect(channelId, since), limit);
  }

  /** since 이후·미삭제 채널 본문 메시지 수 — 캐치업 「안 읽은 N건」(요약 상한과 무관한 실제 수, WP-1183). */
  public int countUnreadForChannel(long channelId, long since) {
    return dsl.fetchCount(MESSAGE, unreadCondition(channelId, since));
  }

  /**
   * (fromExclusive, uptoInclusive] 구간에서 남이 쓴 미삭제 메시지 수(WP-2796) — 읽음 위치가 이런 메시지를 새로 덮을 때만 읽음 이벤트를
   * 낸다. 본인 메시지는 배지·읽음 표시에 없어 이벤트가 불필요하다. 답글은 미삭제 기준 배지 집계(본문만 센다)와 달리 읽음 표시(DM)에 남을 수 있어 여기서는 센다 —
   * 남이 쓴 답글만 덮은 읽음도 반향하는 쪽이 안전하다. 미삭제만 제외한다 — 다 지워진 구간은 배지·표시에 아무것도 안 바뀐다.
   */
  public int countByOthersInRange(
      long channelId, long readerId, long fromExclusive, long uptoInclusive) {
    return dsl.fetchCount(
        MESSAGE,
        MESSAGE
            .CHANNEL_ID
            .eq(channelId)
            .and(MESSAGE.DELETED_AT.isNull())
            .and(MESSAGE.ID.gt(fromExclusive))
            .and(MESSAGE.ID.le(uptoInclusive))
            .and(MESSAGE.AUTHOR_ID.ne(readerId)));
  }

  /**
   * since 초과·beforeId 미만의 미삭제 채널 본문 메시지 중 userId 를 멘션한 가장 최근 limit 건(오래된→최신) — 캐치업 「내 차례」를 요약 상한
   * 밖(요약 창보다 오래된) 미읽음에서도 찾는다(WP-1183). 창 안의 멘션이 상한을 다 쓰지 않게 beforeId 로 자른다.
   */
  public List<RecentUnread> listUnreadMentioningBefore(
      long channelId, long since, long beforeId, long userId, int limit) {
    JSONB needle = JSONB.valueOf("[" + userId + "]");
    return latest(
        unreadSelect(channelId, since)
            .and(MESSAGE.ID.lt(beforeId))
            .and(DSL.condition("{0} @> {1}", MESSAGE.MENTIONS, DSL.val(needle))),
        limit);
  }

  /** 캐치업이 「안 읽음」으로 보는 메시지 — since 이후·미삭제 채널 본문(스레드 답글 제외). 목록·수가 같은 기준을 쓴다. */
  private Condition unreadCondition(long channelId, long since) {
    return MESSAGE
        .CHANNEL_ID
        .eq(channelId)
        .and(MESSAGE.DELETED_AT.isNull())
        .and(MESSAGE.PARENT_MESSAGE_ID.isNull())
        .and(MESSAGE.ID.gt(since));
  }

  /** 캐치업 미읽음 조회의 공통 부분 — 작성자 이름을 붙인 unreadCondition 메시지. */
  private SelectConditionStep<Record5<Long, Long, String, String, JSONB>> unreadSelect(
      long channelId, long since) {
    return dsl.select(MESSAGE.ID, MESSAGE.AUTHOR_ID, USER.NAME, MESSAGE.BODY, MESSAGE.MENTIONS)
        .from(MESSAGE)
        .join(USER)
        .on(USER.ID.eq(MESSAGE.AUTHOR_ID))
        .where(unreadCondition(channelId, since));
  }

  /** 조회 중 가장 최근 limit 건을 오래된→최신 순으로 돌려준다. */
  private List<RecentUnread> latest(
      SelectConditionStep<Record5<Long, Long, String, String, JSONB>> select, int limit) {
    return select.orderBy(MESSAGE.ID.desc()).limit(limit).fetch(this::toRecentUnread).reversed();
  }

  private RecentUnread toRecentUnread(Record5<Long, Long, String, String, JSONB> r) {
    return new RecentUnread(r.value1(), r.value2(), r.value3(), r.value4(), fromJson(r.value5()));
  }

  /** 채널에 실제로 있는 가장 큰 메시지 id(삭제·답글 포함). 메시지 없으면 0 — 읽음 위치 상한용(WP-514). */
  public long maxIdInChannel(long channelId) {
    Long v =
        dsl.select(DSL.max(MESSAGE.ID))
            .from(MESSAGE)
            .where(MESSAGE.CHANNEL_ID.eq(channelId))
            .fetchOne(0, Long.class);
    return v == null ? 0L : v;
  }

  /** watermark 게이트용 — 채널의 미삭제 최신 채널 본문 메시지 id. 메시지 없으면 0. */
  public long maxMessageId(long channelId) {
    Long v =
        dsl.select(DSL.max(MESSAGE.ID))
            .from(MESSAGE)
            .where(MESSAGE.CHANNEL_ID.eq(channelId))
            .and(MESSAGE.DELETED_AT.isNull())
            .and(MESSAGE.PARENT_MESSAGE_ID.isNull())
            .fetchOne(0, Long.class);
    return v == null ? 0L : v;
  }

  /** 분류 입력 배치용 메시지 경량 레코드. */
  public record RecentUnread(
      long id, long authorId, String authorName, String body, List<Long> mentions) {}

  /** mentionUserIds → MentionResponse[] 변환 책임. */
  public interface MentionResolver {
    List<MentionResponse> resolve(List<Long> mentionUserIds);
  }

  /**
   * Cursor record + 인코딩. base64(epochSecond|nano|id).
   *
   * <p>created_at(TIMESTAMPTZ)은 마이크로초 정밀도이므로 밀리초로 절단하면 같은 밀리초 내 메시지가 키셋 경계에서 영구 누락될 수 있다 (스크롤백 시 동일
   * 절단 커서 재생성 → 도달 불가). epochSecond + nano 로 풀 정밀도를 보존한다.
   */
  public record Cursor(Instant createdAt, long id) {
    public static String encode(Cursor c) {
      return Base64.getUrlEncoder()
          .withoutPadding()
          .encodeToString(
              (c.createdAt.getEpochSecond() + "|" + c.createdAt.getNano() + "|" + c.id)
                  .getBytes(StandardCharsets.UTF_8));
    }

    /**
     * 커서 해석. 깨진 값은 base64·숫자 파싱 원문 대신 한국어 안내의 IllegalArgumentException(→ 400)으로 바꾼다(WP-512). 칸 수가
     * 3이 아니거나 시각이 지원 범위 밖인 값도 같은 문구로 거절한다(WP-1583).
     */
    public static Cursor decode(String s) {
      try {
        String raw = new String(Base64.getUrlDecoder().decode(s), StandardCharsets.UTF_8);
        // limit -1: 끝의 빈 칸(…|id|)도 칸으로 세어 아래 칸 수 검사가 보게 한다.
        String[] parts = raw.split("\\|", -1);
        // 칸이 덧붙은 값(epochSecond|nano|id|junk, epochSecond|nano|id|)은 넷째 칸을 버리고 조용히 받던 것을
        // 막는다(WP-1583).
        if (parts.length != 3) {
          throw new IllegalArgumentException("커서 칸 수가 3이 아님: " + parts.length);
        }
        Instant createdAt =
            Instant.ofEpochSecond(Long.parseLong(parts[0]), Long.parseLong(parts[1]));
        // 앱이 받는 시각 범위(1900-01-01 ~ 9999-12-31) 밖이면 거절한다(WP-1583) — Instant 끝 시각은 호출부의
        // OffsetDateTime 변환에서 500, DB 범위 밖 시각은 409 로 새던 것을 이 자리에서 400 으로 막는다.
        if (!SupportedDates.isSupported(createdAt)) {
          throw new IllegalArgumentException("커서 시각이 지원 범위 밖: " + createdAt);
        }
        return new Cursor(createdAt, Long.parseLong(parts[2]));
      } catch (RuntimeException e) {
        throw new IllegalArgumentException("목록 위치(cursor)가 올바르지 않습니다", e);
      }
    }
  }
}
