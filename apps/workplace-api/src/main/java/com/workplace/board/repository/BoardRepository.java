package com.workplace.board.repository;

import static com.workplace.jooq.Tables.BOARD;
import static com.workplace.jooq.Tables.BOARD_ADMIN;
import static com.workplace.jooq.Tables.BOARD_MEMBER;
import static com.workplace.jooq.Tables.BOARD_MEMBER_GROUP;
import static com.workplace.jooq.Tables.BOARD_MUTE;
import static com.workplace.jooq.Tables.USER_GROUP;

import com.workplace.board.dto.BoardDetail;
import com.workplace.board.dto.SaveBoardRequest;
import com.workplace.global.org.Departments;
import com.workplace.global.share.BoardAccess;
import com.workplace.global.util.NameOrder;
import java.time.OffsetDateTime;
import java.util.Collection;
import java.util.HashSet;
import java.util.List;
import java.util.Objects;
import java.util.Optional;
import java.util.Set;
import lombok.RequiredArgsConstructor;
import org.jooq.Condition;
import org.jooq.DSLContext;
import org.jooq.Field;
import org.jooq.Record;
import org.jooq.Record1;
import org.jooq.Record2;
import org.jooq.SelectFieldOrAsterisk;
import org.jooq.SelectOnConditionStep;
import org.jooq.impl.DSL;
import org.springframework.stereotype.Repository;

/**
 * 게시판·관리자·지정 대상·알림 끄기 저장소. 접근 판정은 {@link BoardAccess} 조각을 질의에 끼워 넣는다 — 여기서 범위 규칙을 다시 쓰지 않는다. {@code
 * hasManage} 는 요청한 사람의 {@code board:manage} 보유 여부다.
 */
@Repository
@RequiredArgsConstructor
public class BoardRepository {

  private static final Field<Boolean> CAN_MANAGE = DSL.field(DSL.name("can_manage"), Boolean.class);
  private static final Field<Boolean> CAN_WRITE = DSL.field(DSL.name("can_write"), Boolean.class);
  private static final Field<Boolean> MUTED = DSL.field(DSL.name("muted"), Boolean.class);
  private static final Field<Boolean> ALLOWED = DSL.field(DSL.name("allowed"), Boolean.class);

  private final DSLContext dsl;

  /** 게시판 한 행과, 그 사람이 {@code allowed} 조건을 만족하는지. 없는 게시판이면 empty — 호출부가 404 와 403 을 가른다. */
  public Optional<Guarded> findGuarded(
      long boardId, long userId, boolean hasManage, Condition allowed) {
    return select(userId, hasManage, DSL.field(allowed).as(ALLOWED))
        .where(BOARD.ID.eq(boardId))
        .fetchOptional(r -> new Guarded(map(r), Boolean.TRUE.equals(r.get(ALLOWED))));
  }

  /** {@link #findGuarded} 의 결과. */
  public record Guarded(BoardRow row, boolean allowed) {}

  /** 판정 없이 한 행 — 방금 저장한 게시판을 돌려줄 때(저장한 사람이 범위 밖일 수 있다). */
  public Optional<BoardRow> find(long boardId, long userId, boolean hasManage) {
    return select(userId, hasManage, DSL.inline(true).as(ALLOWED))
        .where(BOARD.ID.eq(boardId))
        .fetchOptional(this::map);
  }

  /** 읽을 수 있는 게시판 — 전사 → 부서(부서 이름순, 부서가 지워진 것은 뒤) → 지정, 그 안에서는 이름순. 한 번의 조회다. */
  public List<BoardRow> findReadable(long userId, boolean hasManage) {
    return select(userId, hasManage, DSL.inline(true).as(ALLOWED))
        .where(BoardAccess.canRead(BOARD.ID, DSL.val(userId), hasManage))
        .orderBy(
            DSL.when(BOARD.SCOPE.eq("COMPANY"), DSL.inline(0))
                .when(BOARD.SCOPE.eq("DEPARTMENT"), DSL.inline(1))
                .otherwise(DSL.inline(2)),
            NameOrder.key(USER_GROUP.NAME).asc().nullsLast(),
            // 이름이 같은 부서의 게시판이 섞이지 않게.
            USER_GROUP.ID.asc(),
            NameOrder.key(BOARD.NAME).asc(),
            BOARD.ID.asc())
        .fetch(this::map);
  }

  /** 행·부서 이름·요청자 기준 판정 열의 공통 조회. 부서 이름은 부서 범위일 때만 붙는다. */
  private SelectOnConditionStep<Record> select(
      long userId, boolean hasManage, Field<Boolean> allowed) {
    Field<Long> user = DSL.val(userId);
    // 열이 jOOQ 의 타입 있는 select 상한에 가까워 목록으로 넘긴다(Record 로 읽는다).
    List<SelectFieldOrAsterisk> fields =
        List.of(
            BOARD.ID,
            BOARD.NAME,
            BOARD.DESCRIPTION,
            BOARD.SCOPE,
            BOARD.DEPARTMENT_ID,
            USER_GROUP.NAME,
            BOARD.WRITE_POLICY,
            BOARD.COMMENTS_ENABLED,
            BOARD.MUST_READ_ENABLED,
            BOARD.READ_STATUS_ENABLED,
            BOARD.PIN_ENABLED,
            BOARD.VERSION,
            BOARD.LIST_LAYOUT,
            DSL.field(BoardAccess.canManage(BOARD.ID, user, hasManage)).as(CAN_MANAGE),
            DSL.field(BoardAccess.canWrite(BOARD.ID, user, hasManage)).as(CAN_WRITE),
            DSL.field(
                    DSL.exists(
                        DSL.selectOne()
                            .from(BOARD_MUTE)
                            .where(BOARD_MUTE.BOARD_ID.eq(BOARD.ID))
                            .and(BOARD_MUTE.USER_ID.eq(userId))))
                .as(MUTED),
            allowed);
    return dsl.select(fields)
        .from(BOARD)
        .leftJoin(USER_GROUP)
        .on(USER_GROUP.ID.eq(BOARD.DEPARTMENT_ID))
        .and(BOARD.SCOPE.eq("DEPARTMENT"));
  }

  private BoardRow map(Record r) {
    return new BoardRow(
        r.get(BOARD.ID),
        r.get(BOARD.NAME),
        r.get(BOARD.DESCRIPTION),
        r.get(BOARD.SCOPE),
        r.get(BOARD.DEPARTMENT_ID),
        r.get(USER_GROUP.NAME),
        r.get(BOARD.WRITE_POLICY),
        r.get(BOARD.COMMENTS_ENABLED),
        r.get(BOARD.LIST_LAYOUT),
        r.get(BOARD.MUST_READ_ENABLED),
        // 읽음 현황은 필독에 딸린 기능이다 — 이 규칙 전에 저장된 「필독 끔·현황 켬」 행도 꺼진 것으로 읽는다.
        r.get(BOARD.MUST_READ_ENABLED) && r.get(BOARD.READ_STATUS_ENABLED),
        r.get(BOARD.PIN_ENABLED),
        Boolean.TRUE.equals(r.get(CAN_MANAGE)),
        Boolean.TRUE.equals(r.get(CAN_WRITE)),
        Boolean.TRUE.equals(r.get(MUTED)),
        r.get(BOARD.VERSION));
  }

  /** 게시판 행 잠금(FOR UPDATE) — 동시 설정 저장이 지정 행을 엇갈려 쓰거나 삭제와 겹치지 않게. 없는 게시판이면 아무것도 잠그지 않는다. */
  public void lock(long boardId) {
    dsl.select(BOARD.ID).from(BOARD).where(BOARD.ID.eq(boardId)).forUpdate().fetch();
  }

  /**
   * 글을 고치거나 지우기 전의 게시판 행 잠금(FOR NO KEY UPDATE) — 같은 게시판의 글 쓰기({@code nextPostNo} 의 갱신)·고치기·지우기와 게시판
   * 삭제가 한 줄로 선다. 그림을 다른 글로 넘길지 판정할 때 커밋 전의 새 본문을 놓치지 않으려는 것이다. 외래 키 확인(KEY SHARE)은 막지 않는다. 잠금 순서는
   * 게시판 → 글 → 파일. 잠근 뒤의 필독·고정 기능 값을 돌려준다 — 잠그기 전에 읽은 설정은 그사이 저장된 설정보다 옛것일 수 있다(WP-3167). 게시판이 이미
   * 지워졌으면 비어 있다.
   */
  public Optional<NoticeFeatures> lockForPostWrite(long boardId) {
    return dsl.select(BOARD.MUST_READ_ENABLED, BOARD.PIN_ENABLED)
        .from(BOARD)
        .where(BOARD.ID.eq(boardId))
        .forNoKeyUpdate()
        .fetchOptional(r -> new NoticeFeatures(r.value1(), r.value2()));
  }

  /** 글의 필독·상단 고정을 켤 수 있는지 정하는 게시판 설정(WP-3167). */
  public record NoticeFeatures(boolean mustReadEnabled, boolean pinEnabled) {}

  /**
   * 게시판에 딸린 행을 넣기 전의 잠금(FOR KEY SHARE) — 게시판 삭제·설정 저장({@link #lock})과만 부딪히고 글 쓰기나 다른 올리기는 막지 않는다.
   * 게시판이 이미 지워졌으면 false.
   */
  public boolean lockAgainstDelete(long boardId) {
    return dsl.select(BOARD.ID)
        .from(BOARD)
        .where(BOARD.ID.eq(boardId))
        .forKeyShare()
        .fetchOptional()
        .isPresent();
  }

  /** 게시판 행을 만든다. 지정 대상·관리자는 {@link #replaceTargets} 로. 읽음 현황은 필독을 켠 게시판만 켤 수 있다. */
  public long insert(SaveBoardRequest req, Long departmentId, long createdBy) {
    boolean mustRead = Boolean.TRUE.equals(req.mustReadEnabled());
    return dsl.insertInto(BOARD)
        .set(BOARD.NAME, req.name())
        .set(BOARD.DESCRIPTION, req.description())
        .set(BOARD.SCOPE, req.scope())
        .set(BOARD.DEPARTMENT_ID, departmentId)
        .set(BOARD.WRITE_POLICY, req.writePolicy())
        .set(BOARD.COMMENTS_ENABLED, req.commentsEnabled())
        .set(BOARD.LIST_LAYOUT, req.listLayout() == null ? "TABLE" : req.listLayout())
        .set(BOARD.MUST_READ_ENABLED, mustRead)
        .set(BOARD.READ_STATUS_ENABLED, mustRead && Boolean.TRUE.equals(req.readStatusEnabled()))
        .set(BOARD.PIN_ENABLED, Boolean.TRUE.equals(req.pinEnabled()))
        .set(BOARD.CREATED_BY, createdBy)
        .returning(BOARD.ID)
        .fetchOne()
        .getId();
  }

  /**
   * 게시판 설정을 덮어쓰고 version 을 올린다. version 은 설정 저장만 올린다 — 글 번호·글 쓰기·알림 끄기는 올리지 않는다. 목록 모양과 글 기능
   * 값(WP-3167)이 null 이면(옛 클라이언트) current(잠근 뒤 읽은 행)의 값을 둔다. 필독을 끄면 읽음 현황도 함께 꺼진다.
   */
  public void update(long boardId, SaveBoardRequest req, Long departmentId, BoardRow current) {
    boolean mustRead = Objects.requireNonNullElse(req.mustReadEnabled(), current.mustReadEnabled());
    boolean readStatus =
        Objects.requireNonNullElse(req.readStatusEnabled(), current.readStatusEnabled());
    dsl.update(BOARD)
        .set(BOARD.NAME, req.name())
        .set(BOARD.DESCRIPTION, req.description())
        .set(BOARD.SCOPE, req.scope())
        .set(BOARD.DEPARTMENT_ID, departmentId)
        .set(BOARD.WRITE_POLICY, req.writePolicy())
        .set(BOARD.COMMENTS_ENABLED, req.commentsEnabled())
        .set(BOARD.LIST_LAYOUT, Objects.requireNonNullElse(req.listLayout(), current.listLayout()))
        .set(BOARD.MUST_READ_ENABLED, mustRead)
        .set(BOARD.READ_STATUS_ENABLED, mustRead && readStatus)
        .set(BOARD.PIN_ENABLED, Objects.requireNonNullElse(req.pinEnabled(), current.pinEnabled()))
        .set(BOARD.VERSION, BOARD.VERSION.plus(1))
        .set(BOARD.UPDATED_AT, OffsetDateTime.now())
        .where(BOARD.ID.eq(boardId))
        .execute();
  }

  /** 관리자·지정 사람·지정 부서를 통째로 바꾼다. 지정 범위가 아니면 호출부가 빈 목록을 넘겨 옛 지정 행이 남지 않는다. */
  public void replaceTargets(
      long boardId,
      Collection<Long> adminIds,
      Collection<Long> memberIds,
      Collection<Long> groupIds) {
    dsl.deleteFrom(BOARD_ADMIN).where(BOARD_ADMIN.BOARD_ID.eq(boardId)).execute();
    dsl.deleteFrom(BOARD_MEMBER).where(BOARD_MEMBER.BOARD_ID.eq(boardId)).execute();
    dsl.deleteFrom(BOARD_MEMBER_GROUP).where(BOARD_MEMBER_GROUP.BOARD_ID.eq(boardId)).execute();
    for (long userId : adminIds) {
      dsl.insertInto(BOARD_ADMIN)
          .set(BOARD_ADMIN.BOARD_ID, boardId)
          .set(BOARD_ADMIN.USER_ID, userId)
          .execute();
    }
    for (long userId : memberIds) {
      dsl.insertInto(BOARD_MEMBER)
          .set(BOARD_MEMBER.BOARD_ID, boardId)
          .set(BOARD_MEMBER.USER_ID, userId)
          .execute();
    }
    for (long groupId : groupIds) {
      dsl.insertInto(BOARD_MEMBER_GROUP)
          .set(BOARD_MEMBER_GROUP.BOARD_ID, boardId)
          .set(BOARD_MEMBER_GROUP.GROUP_ID, groupId)
          .execute();
    }
  }

  /** 관리자 id. */
  public Set<Long> adminIds(long boardId) {
    return new HashSet<>(
        dsl.select(BOARD_ADMIN.USER_ID)
            .from(BOARD_ADMIN)
            .where(BOARD_ADMIN.BOARD_ID.eq(boardId))
            .fetch(BOARD_ADMIN.USER_ID));
  }

  /** 직접 지정 사람 id. */
  public Set<Long> memberIds(long boardId) {
    return new HashSet<>(
        dsl.select(BOARD_MEMBER.USER_ID)
            .from(BOARD_MEMBER)
            .where(BOARD_MEMBER.BOARD_ID.eq(boardId))
            .fetch(BOARD_MEMBER.USER_ID));
  }

  /** 지정 부서(이름순). */
  public List<BoardDetail.MemberGroup> memberGroups(long boardId) {
    return dsl.select(USER_GROUP.ID, USER_GROUP.NAME)
        .from(BOARD_MEMBER_GROUP)
        .join(USER_GROUP)
        .on(USER_GROUP.ID.eq(BOARD_MEMBER_GROUP.GROUP_ID))
        .where(BOARD_MEMBER_GROUP.BOARD_ID.eq(boardId))
        .orderBy(NameOrder.key(USER_GROUP.NAME).asc(), USER_GROUP.ID.asc())
        .fetch(this::toMemberGroup);
  }

  private BoardDetail.MemberGroup toMemberGroup(Record2<Long, String> r) {
    return new BoardDetail.MemberGroup(r.value1(), r.value2());
  }

  /** 범위 안 활성 사람 수. */
  public int countHumansInScope(long boardId) {
    return dsl.fetchCount(BoardAccess.activeHumansInScope(DSL.val(boardId)));
  }

  /** 게시판 변경 신호를 받을 사람(WP-3633) — 범위 안 활성 사람과 활성 게시판 관리자(AI 제외). 없는 게시판이면 빈 목록. */
  public List<Long> audienceIds(long boardId) {
    return dsl.fetch(BoardAccess.activeHumanAudience(DSL.val(boardId))).map(Record1::value1);
  }

  /** 주어진 id 중 이 워크스페이스의 조직도 부서인 것의 수 — 개인 그룹·없는 그룹·다른 워크스페이스(RLS) 는 빠진다. */
  public int countDepartments(Collection<Long> groupIds) {
    return dsl.fetchCount(
        USER_GROUP, USER_GROUP.ID.in(groupIds).and(USER_GROUP.VISIBILITY.eq(Departments.SHARED)));
  }

  /** 게시판을 지운다 — 글·댓글·지정·알림은 FK CASCADE. */
  public void delete(long boardId) {
    dsl.deleteFrom(BOARD).where(BOARD.ID.eq(boardId)).execute();
  }

  /** 알림 끄기(이미 껐으면 그대로). */
  public void mute(long boardId, long userId) {
    dsl.insertInto(BOARD_MUTE)
        .set(BOARD_MUTE.BOARD_ID, boardId)
        .set(BOARD_MUTE.USER_ID, userId)
        .onConflictDoNothing()
        .execute();
  }

  /** 알림 다시 켜기(끈 적이 없으면 아무 일도 없다). */
  public void unmute(long boardId, long userId) {
    dsl.deleteFrom(BOARD_MUTE)
        .where(BOARD_MUTE.BOARD_ID.eq(boardId))
        .and(BOARD_MUTE.USER_ID.eq(userId))
        .execute();
  }
}
