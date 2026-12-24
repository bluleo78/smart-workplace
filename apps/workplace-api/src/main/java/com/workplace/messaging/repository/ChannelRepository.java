package com.workplace.messaging.repository;

import static com.workplace.jooq.Tables.CHANNEL;
import static com.workplace.jooq.Tables.CHANNEL_MEMBER;
import static com.workplace.jooq.Tables.MEMBERSHIP;
import static com.workplace.jooq.Tables.MESSAGE;
import static com.workplace.jooq.Tables.THREAD_READ_STATE;
import static com.workplace.jooq.Tables.USER;

import com.workplace.global.tenant.WorkspaceActive;
import com.workplace.global.util.LikePatternUtils;
import com.workplace.global.util.NameOrder;
import com.workplace.messaging.dto.ChannelResponse;
import com.workplace.messaging.dto.DmParticipant;
import com.workplace.messaging.dto.DmResponse;
import java.time.OffsetDateTime;
import java.util.Comparator;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Optional;
import lombok.RequiredArgsConstructor;
import org.jooq.Condition;
import org.jooq.DSLContext;
import org.jooq.Field;
import org.jooq.Record;
import org.jooq.impl.DSL;
import org.springframework.stereotype.Repository;

/** channel 리포지토리. Phase 1 은 공개(PUBLIC) 채널만. */
@Repository
@RequiredArgsConstructor
public class ChannelRepository {

  /**
   * 채널 이름 잠금 전용 classId(WP-2820) — 2-인자 pg_advisory_xact_lock(classId, hash). 다른 잠금 classId 와 겹치지
   * 않는 값.
   */
  private static final int CHANNEL_NAME_LOCK_CLASS = 2820;

  private final DSLContext dsl;

  /** 채널 생성 후 id 반환. kind 는 DB default('CHANNEL'). */
  public long insert(String name, String visibility, long createdBy) {
    return dsl.insertInto(CHANNEL)
        .set(CHANNEL.NAME, name)
        .set(CHANNEL.VISIBILITY, visibility)
        .set(CHANNEL.CREATED_BY, createdBy)
        .returning(CHANNEL.ID)
        .fetchOne()
        .getId();
  }

  /** 공개 채널 생성(하위호환 래퍼) — visibility=PUBLIC 으로 insert 위임. */
  public long insertPublic(String name, long createdBy) {
    return insert(name, "PUBLIC", createdBy);
  }

  /** 채널 존재 여부 확인. */
  public boolean exists(long channelId) {
    return dsl.fetchExists(dsl.selectOne().from(CHANNEL).where(CHANNEL.ID.eq(channelId)));
  }

  /**
   * 같은 이름 채널 만들기를 차례로 세우는 잠금(WP-2820, 트랜잭션 종료 시 해제) — 위키 {@code
   * WikiSpaceRepository#lockTeamSpaceName} 과 같은 방식. 이름 검사({@link #existsVisibleChannelName})와 저장
   * 사이가 벌어져 있어 동시 요청이 모두 「없음」으로 읽고 함께 저장하는 TOCTOU 가 생긴다. 공개 채널은 DB 인덱스(V191)가 막지만 비공개는 사람마다 볼 수 있는
   * 범위가 달라 인덱스로 걸 수 없어 같은 이름이 여러 개 만들어졌다. 키는 검사와 같은 다듬은·대소문자 무시 이름이고, classId 는 기존
   * 잠금(55·358·772·7720 등)과 겹치지 않게 2820. hashtext 충돌은 서로 다른 이름이 잠깐 줄 서는 것뿐이라 정합성에는 영향이 없다.
   */
  public void lockChannelName(String name) {
    dsl.execute(
        "SELECT pg_advisory_xact_lock(?, hashtext(?))",
        CHANNEL_NAME_LOCK_CLASS,
        // 기기 언어(예: 터키어 I/İ)에 따라 키가 갈리지 않게 Locale.ROOT 로 소문자화한다.
        name.strip().toLowerCase(Locale.ROOT));
  }

  /**
   * callerId 가 볼 수 있는 활성(비아카이브) CHANNEL 중 같은 이름이 있는지(대소문자 무시, #688). 볼 수 있는 채널 = 공개 채널 + 자기가 멤버인
   * 비공개 채널(WP-590) — 볼 수 없는 비공개 채널까지 견주면 거절 여부로 그 채널이 있다는 게 드러난다. 공개 채널끼리의 유일성은 DB 인덱스(V191)도 막는다.
   * excludeId 는 이름변경 시 자기 자신 제외용(생성 시 null).
   */
  public boolean existsVisibleChannelName(String name, long callerId, Long excludeId) {
    Condition visible =
        CHANNEL
            .VISIBILITY
            .eq("PUBLIC")
            .or(
                DSL.exists(
                    DSL.selectOne()
                        .from(CHANNEL_MEMBER)
                        .where(
                            CHANNEL_MEMBER
                                .CHANNEL_ID
                                .eq(CHANNEL.ID)
                                .and(CHANNEL_MEMBER.USER_ID.eq(callerId)))));
    Condition cond =
        CHANNEL
            .KIND
            .eq("CHANNEL")
            .and(CHANNEL.ARCHIVED_AT.isNull())
            .and(visible)
            // 저장값도 다듬어 비교한다 — WP-592 이전에 공백째 저장된 옛 이름도 같은 이름으로 본다.
            .and(DSL.lower(DSL.trim(CHANNEL.NAME)).eq(name.strip().toLowerCase()));
    if (excludeId != null) {
      cond = cond.and(CHANNEL.ID.ne(excludeId));
    }
    return dsl.fetchExists(dsl.selectOne().from(CHANNEL).where(cond));
  }

  /**
   * 전체 공개 채널 + caller 멤버 여부. created_at 오름차순. (Phase 1 호환 — 사이드바는 Task B7 에서 findMyChannels 로 대체)
   */
  public List<ChannelResponse> findAllWithMembership(long callerId) {
    return dsl.select(
            CHANNEL.ID,
            CHANNEL.KIND,
            CHANNEL.NAME,
            CHANNEL.VISIBILITY,
            CHANNEL.ARCHIVED_AT,
            CHANNEL.CREATED_AT,
            dsl.selectCount()
                .from(CHANNEL_MEMBER)
                .where(
                    CHANNEL_MEMBER
                        .CHANNEL_ID
                        .eq(CHANNEL.ID)
                        .and(CHANNEL_MEMBER.USER_ID.eq(callerId)))
                .asField("is_member"),
            dsl.selectCount()
                .from(CHANNEL_MEMBER)
                .where(CHANNEL_MEMBER.CHANNEL_ID.eq(CHANNEL.ID))
                .asField("member_count"),
            dsl.select(CHANNEL_MEMBER.ROLE)
                .from(CHANNEL_MEMBER)
                .where(
                    CHANNEL_MEMBER
                        .CHANNEL_ID
                        .eq(CHANNEL.ID)
                        .and(CHANNEL_MEMBER.USER_ID.eq(callerId)))
                .asField("my_role"))
        .from(CHANNEL)
        .where(CHANNEL.VISIBILITY.eq("PUBLIC").and(CHANNEL.ARCHIVED_AT.isNull()))
        .orderBy(CHANNEL.CREATED_AT.asc(), CHANNEL.ID.asc())
        .fetch(ChannelRepository::mapChannel);
  }

  /** channelId 로 단건 조회. caller 멤버 여부 포함. */
  public Optional<ChannelResponse> findOne(long channelId, long callerId) {
    return findAllWithMembership(callerId).stream().filter(c -> c.id() == channelId).findFirst();
  }

  /** caller 가 멤버이고 아카이브되지 않은 채널 — 사이드바용. role/memberCount 포함, 이름 오름차순. */
  public List<ChannelResponse> findMyChannels(long callerId) {
    return dsl.select(
            CHANNEL.ID,
            CHANNEL.KIND,
            CHANNEL.NAME,
            CHANNEL.VISIBILITY,
            CHANNEL.ARCHIVED_AT,
            CHANNEL.CREATED_AT,
            DSL.inline(1).as("is_member"),
            dsl.selectCount()
                .from(CHANNEL_MEMBER)
                .where(CHANNEL_MEMBER.CHANNEL_ID.eq(CHANNEL.ID))
                .asField("member_count"),
            CHANNEL_MEMBER.ROLE.as("my_role"),
            unreadCountField(callerId),
            hasUnreadThreadsField(callerId))
        .from(CHANNEL)
        .join(CHANNEL_MEMBER)
        .on(CHANNEL_MEMBER.CHANNEL_ID.eq(CHANNEL.ID).and(CHANNEL_MEMBER.USER_ID.eq(callerId)))
        .where(CHANNEL.ARCHIVED_AT.isNull().and(CHANNEL.KIND.eq("CHANNEL")))
        .orderBy(NameOrder.key(CHANNEL.NAME).asc(), CHANNEL.ID.asc())
        .fetch(ChannelRepository::mapChannel);
  }

  /** 공개·비아카이브 채널 탐색 — 이름 ILIKE. q 가 비면 전체 공개 채널. */
  public List<ChannelResponse> searchDiscoverable(long callerId, String q) {
    Condition base = CHANNEL.VISIBILITY.eq("PUBLIC").and(CHANNEL.ARCHIVED_AT.isNull());
    Condition filtered =
        (q == null || q.isBlank())
            ? base
            : base.and(
                CHANNEL.NAME.likeIgnoreCase(LikePatternUtils.containsPattern(q.trim()), '\\'));
    return dsl.select(
            CHANNEL.ID,
            CHANNEL.KIND,
            CHANNEL.NAME,
            CHANNEL.VISIBILITY,
            CHANNEL.ARCHIVED_AT,
            CHANNEL.CREATED_AT,
            dsl.selectCount()
                .from(CHANNEL_MEMBER)
                .where(
                    CHANNEL_MEMBER
                        .CHANNEL_ID
                        .eq(CHANNEL.ID)
                        .and(CHANNEL_MEMBER.USER_ID.eq(callerId)))
                .asField("is_member"),
            dsl.selectCount()
                .from(CHANNEL_MEMBER)
                .where(CHANNEL_MEMBER.CHANNEL_ID.eq(CHANNEL.ID))
                .asField("member_count"),
            dsl.select(CHANNEL_MEMBER.ROLE)
                .from(CHANNEL_MEMBER)
                .where(
                    CHANNEL_MEMBER
                        .CHANNEL_ID
                        .eq(CHANNEL.ID)
                        .and(CHANNEL_MEMBER.USER_ID.eq(callerId)))
                .asField("my_role"))
        .from(CHANNEL)
        .where(filtered)
        .orderBy(NameOrder.key(CHANNEL.NAME).asc(), CHANNEL.ID.asc())
        .fetch(ChannelRepository::mapChannel);
  }

  /** 단건 상세 — visibility 무관 조회(접근제어는 서비스). caller 역할/멤버수 포함. */
  public Optional<ChannelResponse> findDetail(long channelId, long callerId) {
    return dsl.select(
            CHANNEL.ID,
            CHANNEL.KIND,
            CHANNEL.NAME,
            CHANNEL.VISIBILITY,
            CHANNEL.ARCHIVED_AT,
            CHANNEL.CREATED_AT,
            dsl.selectCount()
                .from(CHANNEL_MEMBER)
                .where(
                    CHANNEL_MEMBER
                        .CHANNEL_ID
                        .eq(CHANNEL.ID)
                        .and(CHANNEL_MEMBER.USER_ID.eq(callerId)))
                .asField("is_member"),
            dsl.selectCount()
                .from(CHANNEL_MEMBER)
                .where(CHANNEL_MEMBER.CHANNEL_ID.eq(CHANNEL.ID))
                .asField("member_count"),
            dsl.select(CHANNEL_MEMBER.ROLE)
                .from(CHANNEL_MEMBER)
                .where(
                    CHANNEL_MEMBER
                        .CHANNEL_ID
                        .eq(CHANNEL.ID)
                        .and(CHANNEL_MEMBER.USER_ID.eq(callerId)))
                .asField("my_role"),
            // caller 의 읽음 워터마크 — 미읽음 경계 계산용(프론트가 스냅샷해서 사용).
            dsl.select(CHANNEL_MEMBER.LAST_READ_MESSAGE_ID)
                .from(CHANNEL_MEMBER)
                .where(
                    CHANNEL_MEMBER
                        .CHANNEL_ID
                        .eq(CHANNEL.ID)
                        .and(CHANNEL_MEMBER.USER_ID.eq(callerId)))
                .asField("last_read_message_id"))
        .from(CHANNEL)
        .where(CHANNEL.ID.eq(channelId))
        .fetchOptional(ChannelRepository::mapChannel);
  }

  /** 채널 이름 조회. */
  public java.util.Optional<String> findName(long channelId) {
    return dsl.select(CHANNEL.NAME)
        .from(CHANNEL)
        .where(CHANNEL.ID.eq(channelId))
        .fetchOptional(CHANNEL.NAME);
  }

  /** 채널 이름 변경. */
  public void rename(long channelId, String name) {
    dsl.update(CHANNEL).set(CHANNEL.NAME, name).where(CHANNEL.ID.eq(channelId)).execute();
  }

  /** 아카이브 토글 — true 면 archived_at=NOW(), false 면 NULL. */
  public void setArchived(long channelId, boolean archived) {
    dsl.update(CHANNEL)
        .set(CHANNEL.ARCHIVED_AT, archived ? OffsetDateTime.now() : (OffsetDateTime) null)
        .where(CHANNEL.ID.eq(channelId))
        .execute();
  }

  /** 채널의 종류·공개 범위·보관 여부를 한 번에 읽는다(WP-1058) — 멤버 부서 추가·맞추기가 존재·DM·공개·보관을 따로 묻지 않게. 채널이 없으면 empty. */
  public Optional<ChannelState> findState(long channelId) {
    return dsl.select(CHANNEL.KIND, CHANNEL.VISIBILITY, CHANNEL.ARCHIVED_AT.isNotNull())
        .from(CHANNEL)
        .where(CHANNEL.ID.eq(channelId))
        .fetchOptional(r -> new ChannelState(r.value1(), r.value2(), r.value3()));
  }

  /**
   * 채널 상태를 읽으며 채널 행을 잠근다(FOR NO KEY UPDATE) — 멤버십을 바꾸는 쓰기(초대·내보내기·나가기·멤버 부서 추가/제거·부서 맞추기)를 채널마다 줄
   * 세운다(WP-1186). 잠금이 없을 때 부서 추가가 들어올 사람을 읽는 사이 내보내기가 끝나면, 내보내기는 아직 커밋되지 않은 부서를 보지 못해 개인 제외를 남기지
   * 않았고 다음 맞추기가 내보낸 사람을 다시 넣었다. 잠근 뒤의 읽기는 앞선 쓰기의 커밋을 본다(READ COMMITTED). 채널을 FK 로 거는 다른 쓰기(메시지 등)는
   * 막지 않는다(KEY SHARE 와 부딪히지 않는 잠금). 쓰기 트랜잭션 안에서 불러야 한다.
   */
  public Optional<ChannelState> lockState(long channelId) {
    return dsl.select(CHANNEL.KIND, CHANNEL.VISIBILITY, CHANNEL.ARCHIVED_AT.isNotNull())
        .from(CHANNEL)
        .where(CHANNEL.ID.eq(channelId))
        .forNoKeyUpdate()
        .fetchOptional(r -> new ChannelState(r.value1(), r.value2(), r.value3()));
  }

  /**
   * 채널 상태 — {@link #findState} 의 결과.
   *
   * @param kind CHANNEL | DM
   * @param visibility PUBLIC | PRIVATE
   * @param archived 보관됐는가
   */
  public record ChannelState(String kind, String visibility, boolean archived) {}

  /** 아카이브 여부. */
  public boolean isArchived(long channelId) {
    return dsl.fetchExists(
        dsl.selectOne()
            .from(CHANNEL)
            .where(CHANNEL.ID.eq(channelId).and(CHANNEL.ARCHIVED_AT.isNotNull())));
  }

  /** 보관된 공개 채널(DM 아님)인지 — 비멤버 읽기 전용 열람 판정용(WP-621). */
  public boolean isArchivedPublicChannel(long channelId) {
    return dsl.fetchExists(
        dsl.selectOne()
            .from(CHANNEL)
            .where(
                CHANNEL
                    .ID
                    .eq(channelId)
                    .and(CHANNEL.KIND.eq("CHANNEL"))
                    .and(CHANNEL.VISIBILITY.eq("PUBLIC"))
                    .and(CHANNEL.ARCHIVED_AT.isNotNull())));
  }

  /** 공개 채널(DM 아님)인지 — 비멤버 멤버 목록 열람 판정용(WP-2453). DM 은 공개 범위와 상관없이 늘 거짓. */
  public boolean isPublicChannel(long channelId) {
    return dsl.fetchExists(
        dsl.selectOne()
            .from(CHANNEL)
            .where(
                CHANNEL
                    .ID
                    .eq(channelId)
                    .and(CHANNEL.KIND.eq("CHANNEL"))
                    .and(CHANNEL.VISIBILITY.eq("PUBLIC"))));
  }

  /** 채널 공개 범위('PUBLIC'|'PRIVATE'). 채널이 없으면 빈 문자열 — 비멤버 존재 은닉 판단용(WP-511). */
  public String findVisibility(long channelId) {
    return dsl.select(CHANNEL.VISIBILITY)
        .from(CHANNEL)
        .where(CHANNEL.ID.eq(channelId))
        .fetchOptional(CHANNEL.VISIBILITY)
        .orElse("");
  }

  /** 채널 kind('CHANNEL'|'DM'). 트리거 판단용. 채널이 없으면 빈 문자열. */
  public String findKind(long channelId) {
    return dsl.select(CHANNEL.KIND)
        .from(CHANNEL)
        .where(CHANNEL.ID.eq(channelId))
        .fetchOptional(CHANNEL.KIND)
        .orElse("");
  }

  /** 하드 삭제 — channel_member/message 는 FK ON DELETE CASCADE 로 함께 삭제. */
  public void hardDelete(long channelId) {
    dsl.deleteFrom(CHANNEL).where(CHANNEL.ID.eq(channelId)).execute();
  }

  /** kind='DM' AND member_key=? 인 DM 채널 id. */
  public Optional<Long> findDmIdByMemberKey(String memberKey) {
    return dsl.select(CHANNEL.ID)
        .from(CHANNEL)
        .where(CHANNEL.KIND.eq("DM").and(CHANNEL.MEMBER_KEY.eq(memberKey)))
        .fetchOptional(CHANNEL.ID);
  }

  /** DM 채널 생성(name=null, visibility=PRIVATE). id 반환. 테스트 시딩 등 충돌 없음이 보장된 경로용. */
  public long insertDm(String memberKey, long createdBy) {
    return dsl.insertInto(CHANNEL)
        .set(CHANNEL.KIND, "DM")
        .set(CHANNEL.VISIBILITY, "PRIVATE")
        .set(CHANNEL.MEMBER_KEY, memberKey)
        .set(CHANNEL.CREATED_BY, createdBy)
        .returning(CHANNEL.ID)
        .fetchOne()
        .getId();
  }

  /**
   * DM 채널 생성. 동일 (tenant_id, member_key) 가 이미 있으면(동시 생성 레이스) 아무 것도 하지 않고 empty 반환.
   * uq_channel_dm_member_key 부분 유니크 인덱스(V51 이후 tenant_id 포함)를 충돌 타깃으로 사용 → 예외 없이 트랜잭션
   * 유지(@Transactional abort 방지). tenant_id 는 DEFAULT(GUC 에서 자동 채워짐)이므로 set 불필요; 충돌 타깃에는 명시.
   */
  public Optional<Long> insertDmIfAbsent(String memberKey, long createdBy) {
    return dsl.insertInto(CHANNEL)
        .set(CHANNEL.KIND, "DM")
        .set(CHANNEL.VISIBILITY, "PRIVATE")
        .set(CHANNEL.MEMBER_KEY, memberKey)
        .set(CHANNEL.CREATED_BY, createdBy)
        .onConflict(CHANNEL.TENANT_ID, CHANNEL.MEMBER_KEY)
        .where(CHANNEL.KIND.eq("DM"))
        .doNothing()
        .returning(CHANNEL.ID)
        .fetchOptional(CHANNEL.ID);
  }

  /** caller 가 멤버인 단일 DM 상세(참여자 동봉). 비멤버/비DM 이면 empty. */
  public Optional<DmResponse> findDmDetail(long channelId, long callerId) {
    boolean isMember =
        dsl.fetchExists(
            dsl.selectOne()
                .from(CHANNEL_MEMBER)
                .where(
                    CHANNEL_MEMBER
                        .CHANNEL_ID
                        .eq(channelId)
                        .and(CHANNEL_MEMBER.USER_ID.eq(callerId))));
    if (!isMember) return Optional.empty();
    var ch =
        dsl.select(
                CHANNEL.ID,
                CHANNEL.CREATED_AT,
                dsl.select(DSL.max(MESSAGE.CREATED_AT))
                    .from(MESSAGE)
                    .where(MESSAGE.CHANNEL_ID.eq(CHANNEL.ID))
                    .asField("last_message_at"))
            .from(CHANNEL)
            .where(CHANNEL.ID.eq(channelId).and(CHANNEL.KIND.eq("DM")))
            .fetchOne();
    if (ch == null) return Optional.empty();
    List<DmParticipant> parts = participantsOf(channelId);
    OffsetDateTime last = ch.get("last_message_at", OffsetDateTime.class);
    OffsetDateTime created = ch.get(CHANNEL.CREATED_AT);
    // 단건 상세는 사이드바 unread 집계(findMyDms) 와 별개 경로 — caller 멤버 row 를 조인하지 않으므로 0 으로 둔다.
    return Optional.of(
        new DmResponse(
            ch.get(CHANNEL.ID),
            parts,
            last == null ? null : last.toInstant(),
            created == null ? null : created.toInstant(),
            0L));
  }

  /** caller 가 멤버인 DM 목록(참여자 동봉). 최근 메시지 → 생성 시각 내림차순. */
  public List<DmResponse> findMyDms(long callerId) {
    var rows =
        dsl.select(
                CHANNEL.ID,
                CHANNEL.CREATED_AT,
                dsl.select(DSL.max(MESSAGE.CREATED_AT))
                    .from(MESSAGE)
                    .where(MESSAGE.CHANNEL_ID.eq(CHANNEL.ID))
                    .asField("last_message_at"),
                unreadCountField(callerId))
            .from(CHANNEL)
            .join(CHANNEL_MEMBER)
            .on(CHANNEL_MEMBER.CHANNEL_ID.eq(CHANNEL.ID).and(CHANNEL_MEMBER.USER_ID.eq(callerId)))
            .where(CHANNEL.KIND.eq("DM"))
            .and(notHiddenDm())
            .fetch();
    List<Long> ids = rows.map(r -> r.get(CHANNEL.ID));
    if (ids.isEmpty()) return List.of();
    // 참여자 일괄 조회(N+1 회피).
    Map<Long, List<DmParticipant>> byChannel =
        dsl.select(CHANNEL_MEMBER.CHANNEL_ID, USER.ID, USER.NAME, USER.KIND, PARTICIPANT_ACTIVE)
            .from(CHANNEL_MEMBER)
            .join(USER)
            .on(USER.ID.eq(CHANNEL_MEMBER.USER_ID))
            .leftJoin(MEMBERSHIP)
            .on(WorkspaceActive.join(CHANNEL_MEMBER.USER_ID, CHANNEL_MEMBER.TENANT_ID))
            .where(CHANNEL_MEMBER.CHANNEL_ID.in(ids))
            .fetchGroups(r -> r.get(CHANNEL_MEMBER.CHANNEL_ID), ChannelRepository::toParticipant);
    return rows.stream()
        .map(
            r -> {
              OffsetDateTime last = r.get("last_message_at", OffsetDateTime.class);
              OffsetDateTime created = r.get(CHANNEL.CREATED_AT);
              Integer unread = r.get("unread_count", Integer.class);
              return new DmResponse(
                  r.get(CHANNEL.ID),
                  byChannel.getOrDefault(r.get(CHANNEL.ID), List.of()),
                  last == null ? null : last.toInstant(),
                  created == null ? null : created.toInstant(),
                  unread == null ? 0 : unread);
            })
        .sorted(
            Comparator.comparing(
                    (DmResponse d) -> d.lastMessageAt() != null ? d.lastMessageAt() : d.createdAt(),
                    Comparator.nullsLast(Comparator.naturalOrder()))
                .reversed())
        .toList();
  }

  /**
   * 숨긴 DM 을 빼는 조건(WP-1676) — DM 목록(findMyDms)과 홈 대화 요약(MessagingSummaryRepository)이 같은 판정을 쓰도록 한 곳에
   * 둔다. caller 의 CHANNEL_MEMBER 행이 조인된 쿼리에서만 쓴다. 채널(KIND≠DM)은 숨길 수 없으므로 늘 통과한다.
   *
   * <p>DM 은 hidden_at 이 없거나, 숨긴 뒤 「새 메시지」가 있을 때만 남는다. 「새 메시지」는 목록 미리보기(LastMessageLookup)·안 읽음
   * 수(unreadCountField)와 같은 집합 — 삭제 안 된 최상위 메시지(스레드 답글 제외)다. 답글·삭제된 메시지로 되살아나면 미리보기는 숨기기 전 옛 글이고 안
   * 읽음도 0 이라 어색하기 때문이다. 경계 시각이 같으면 숨김을 유지한다(&gt;). 정렬용 last_message_at 은 기존대로 둔다.
   */
  static Condition notHiddenDm() {
    return CHANNEL
        .KIND
        .ne("DM")
        .or(CHANNEL_MEMBER.HIDDEN_AT.isNull())
        .or(
            DSL.exists(
                DSL.selectOne()
                    .from(MESSAGE)
                    .where(MESSAGE.CHANNEL_ID.eq(CHANNEL.ID))
                    .and(MESSAGE.DELETED_AT.isNull())
                    .and(MESSAGE.PARENT_MESSAGE_ID.isNull())
                    .and(MESSAGE.CREATED_AT.gt(CHANNEL_MEMBER.HIDDEN_AT))));
  }

  /** 채널 참여자(user 조인) — DM 표시명 파생용. */
  private List<DmParticipant> participantsOf(long channelId) {
    return dsl.select(USER.ID, USER.NAME, USER.KIND, PARTICIPANT_ACTIVE)
        .from(CHANNEL_MEMBER)
        .join(USER)
        .on(USER.ID.eq(CHANNEL_MEMBER.USER_ID))
        .leftJoin(MEMBERSHIP)
        .on(WorkspaceActive.join(CHANNEL_MEMBER.USER_ID, CHANNEL_MEMBER.TENANT_ID))
        .where(CHANNEL_MEMBER.CHANNEL_ID.eq(channelId))
        .fetch(ChannelRepository::toParticipant);
  }

  /** DM 참여자의 이 워크스페이스 활성 여부(WP-723) — 정지된 상대를 화면이 구분하도록 참여자 응답에 싣는다. */
  static final Field<Boolean> PARTICIPANT_ACTIVE = WorkspaceActive.field();

  /** 참여자 행(USER.ID·NAME·KIND·활성) → DmParticipant. */
  static DmParticipant toParticipant(Record r) {
    return new DmParticipant(
        r.get(USER.ID),
        r.get(USER.NAME),
        r.get(USER.KIND),
        Boolean.TRUE.equals(r.get(PARTICIPANT_ACTIVE)));
  }

  /** 이 채널에 caller 가 팔로우하는 미읽음 스레드가 하나라도 있으면 true. */
  private static org.jooq.Field<Boolean> hasUnreadThreadsField(long callerId) {
    com.workplace.jooq.tables.Message reply = MESSAGE.as("trs_reply");
    return DSL.field(
            DSL.exists(
                DSL.selectOne()
                    .from(THREAD_READ_STATE)
                    .join(MESSAGE)
                    .on(
                        MESSAGE
                            .ID
                            .eq(THREAD_READ_STATE.THREAD_ROOT_ID)
                            .and(MESSAGE.CHANNEL_ID.eq(CHANNEL.ID))
                            .and(MESSAGE.DELETED_AT.isNull()))
                    .join(reply)
                    .on(
                        reply
                            .PARENT_MESSAGE_ID
                            .eq(THREAD_READ_STATE.THREAD_ROOT_ID)
                            .and(reply.DELETED_AT.isNull())
                            .and(reply.AUTHOR_ID.ne(callerId))
                            .and(
                                reply.ID.gt(
                                    DSL.coalesce(
                                        THREAD_READ_STATE.LAST_READ_REPLY_ID, DSL.inline(0L)))))
                    .where(THREAD_READ_STATE.USER_ID.eq(callerId))))
        .as("has_unread_threads");
  }

  /**
   * caller 의 채널별 미읽음 메시지 수 상관 서브쿼리. caller 의 CHANNEL_MEMBER row 가 조인된 쿼리에서만 사용. 본인 작성·삭제된 메시지는
   * 제외하고, last_read_message_id(없으면 0) 초과 메시지를 센다.
   */
  private static org.jooq.Field<Integer> unreadCountField(long callerId) {
    return DSL.selectCount()
        .from(MESSAGE)
        .where(
            MESSAGE
                .CHANNEL_ID
                .eq(CHANNEL.ID)
                .and(MESSAGE.DELETED_AT.isNull())
                .and(MESSAGE.PARENT_MESSAGE_ID.isNull()) // 스레드 답글은 채널 뱃지에서 제외
                .and(MESSAGE.AUTHOR_ID.ne(callerId))
                .and(
                    MESSAGE.ID.gt(
                        DSL.coalesce(CHANNEL_MEMBER.LAST_READ_MESSAGE_ID, DSL.inline(0L)))))
        .asField("unread_count");
  }

  /** Record → ChannelResponse 공용 매퍼. select 절에 is_member/member_count/my_role 별칭이 있어야 한다. */
  static ChannelResponse mapChannel(org.jooq.Record r) {
    OffsetDateTime created = r.get(CHANNEL.CREATED_AT);
    Integer mc = r.get("is_member", Integer.class);
    Integer total = r.get("member_count", Integer.class);
    // unread_count 는 일부 쿼리에만 존재 — 없으면 0 으로 방어적 처리.
    Integer unread = r.field("unread_count") != null ? r.get("unread_count", Integer.class) : 0;
    // has_unread_threads 는 findMyChannels 에만 존재 — 없으면 false 로 방어적 처리.
    Boolean hasUnreadThreads =
        r.field("has_unread_threads") != null
            ? r.get("has_unread_threads", Boolean.class)
            : Boolean.FALSE;
    // last_read_message_id 는 findDetail 에만 존재 — 없으면 null(방어적).
    Long lastRead =
        r.field("last_read_message_id") != null ? r.get("last_read_message_id", Long.class) : null;
    return new ChannelResponse(
        r.get(CHANNEL.ID),
        r.get(CHANNEL.KIND),
        r.get(CHANNEL.NAME),
        r.get(CHANNEL.VISIBILITY),
        mc != null && mc > 0,
        r.get("my_role", String.class),
        r.get(CHANNEL.ARCHIVED_AT) != null,
        total == null ? 0 : total,
        unread == null ? 0 : unread,
        created == null ? null : created.toInstant(),
        hasUnreadThreads != null && hasUnreadThreads,
        lastRead);
  }
}
