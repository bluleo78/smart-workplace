package com.workplace.global.share;

import static com.workplace.jooq.Tables.BOARD;
import static com.workplace.jooq.Tables.BOARD_ADMIN;
import static com.workplace.jooq.Tables.BOARD_MEMBER;
import static com.workplace.jooq.Tables.BOARD_MEMBER_GROUP;
import static com.workplace.jooq.Tables.MEMBERSHIP;
import static com.workplace.jooq.Tables.USER;

import com.workplace.global.org.Departments;
import com.workplace.global.tenant.WorkspaceActive;
import com.workplace.jooq.tables.Board;
import com.workplace.jooq.tables.BoardAdmin;
import com.workplace.jooq.tables.BoardMember;
import com.workplace.jooq.tables.BoardMemberGroup;
import com.workplace.jooq.tables.Membership;
import com.workplace.jooq.tables.User;
import com.workplace.user.dto.UserKind;
import java.util.function.Function;
import org.jooq.Condition;
import org.jooq.Field;
import org.jooq.Record1;
import org.jooq.Select;
import org.jooq.impl.DSL;

/**
 * 게시판 접근 판정(WP-3158)의 <b>유일한 규칙</b> — 범위 안·게시판 관리자·읽기·관리·쓰기와 알림 받는 사람. 게시판(board)과 알림 목록(notify)이
 * 함께 써야 하고 도메인끼리는 import 하지 않으므로 {@link WikiSpaceMembership} 처럼 공용(global)에 둔다. 조회를 실행하지 않고 jOOQ
 * 조각만 만든다. 인자는 값(DSL.val)이나 바깥 질의의 열이라, 안쪽 테이블은 섞이지 않게 모두 별칭을 쓴다. 다른 워크스페이스의 게시판 행은 RLS 로 보이지 않는다.
 *
 * <p>{@code hasManagePermission} 은 그 사람에게 {@code board:manage} 권한이 있는지다 — 부르는 쪽이 {@code
 * PermissionChecker} 로 구해 넘긴다.
 */
public final class BoardAccess {

  /** 게시판 만들기·관리 권한 코드(V418) — 부르는 쪽이 이 코드로 {@code hasManagePermission} 을 구한다. */
  public static final String MANAGE_PERMISSION = "board:manage";

  private BoardAccess() {}

  /**
   * 사람(userId)이 게시판 범위 안인가. 전사는 이 워크스페이스의 활성 구성원(사람·AI), 부서는 그 부서와 하위 부서의 활성 사람({@link
   * Departments#withAncestorsOf} — AI 는 걸리지 않는다), 지정은 직접 행(활성 사람·AI)이나 멤버 부서다. 범위에 맞지 않게 남은
   * department_id·멤버 행은 보지 않는다.
   */
  public static Condition inScope(Field<Long> boardId, Field<Long> userId) {
    // 한 사람을 물을 때는 그 사람의 부서에서 위로 올라간다.
    BoardMemberGroup g = BOARD_MEMBER_GROUP.as("ba_in_g");
    return scope(
        boardId,
        userId,
        // 두 람다는 부서 범위·지정 부서에 걸리는지를 「그 사람의 상위 부서들」로 본다.
        b -> b.DEPARTMENT_ID.in(Departments.withAncestorsOf(userId)),
        b ->
            DSL.exists(
                DSL.selectOne()
                    .from(g)
                    .where(g.BOARD_ID.eq(b.ID))
                    .and(g.GROUP_ID.in(Departments.withAncestorsOf(userId)))),
        b -> activeMember(userId, b.TENANT_ID));
  }

  /**
   * 범위 규칙의 본체 — 부서에 걸리는지를 어느 방향으로 볼지와, 전사·직접 지정의 활성 구성원 확인을 부르는 쪽이 정한다(한 사람은 {@link #inScope}, 목록은
   * 바깥 질의에서 이미 활성만 거르는 {@link #activeHumans}).
   */
  private static Condition scope(
      Field<Long> boardId,
      Field<Long> userId,
      Function<Board, Condition> underDepartment,
      Function<Board, Condition> underMemberGroup,
      Function<Board, Condition> active) {
    Board b = BOARD.as("ba_in_b");
    BoardMember m = BOARD_MEMBER.as("ba_in_m");
    Condition direct =
        DSL.exists(DSL.selectOne().from(m).where(m.BOARD_ID.eq(b.ID)).and(m.USER_ID.eq(userId)))
            .and(active.apply(b));
    return DSL.exists(
        DSL.selectOne()
            .from(b)
            .where(b.ID.eq(boardId))
            .and(
                DSL.or(
                    b.SCOPE.eq("COMPANY").and(active.apply(b)),
                    b.SCOPE.eq("DEPARTMENT").and(underDepartment.apply(b)),
                    b.SCOPE.eq("MEMBERS").and(direct.or(underMemberGroup.apply(b))))));
  }

  /**
   * 사람(userId) 한 명이 필독 대상인가(WP-3167) — 범위 안의 활성 사람. {@link #activeHumansInScope} 와 같은 정의를 한 사람에게 묻는
   * 것이라 AI 와 범위 밖 관리자는 거짓이다.
   */
  public static Condition activeHumanInScope(Field<Long> boardId, Field<Long> userId) {
    Board b = BOARD.as("ba_ih_b");
    User u = USER.as("ba_ih_u");
    Membership ms = MEMBERSHIP.as("ba_ih_ms");
    return DSL.exists(
        DSL.selectOne()
            .from(b)
            .join(ms)
            .on(WorkspaceActive.join(ms, userId, b.TENANT_ID))
            .join(u)
            .on(u.ID.eq(ms.USER_ID))
            .where(b.ID.eq(boardId))
            .and(activeHuman(u, ms))
            .and(inScope(b.ID, userId)));
  }

  /** 사람(userId)이 게시판 관리자로 지정돼 있는가. */
  public static Condition isAdmin(Field<Long> boardId, Field<Long> userId) {
    BoardAdmin a = BOARD_ADMIN.as("ba_ad_a");
    return DSL.exists(
        DSL.selectOne().from(a).where(a.BOARD_ID.eq(boardId)).and(a.USER_ID.eq(userId)));
  }

  /**
   * 읽기 — 범위 안이거나 관리할 수 있는 사람(게시판 관리자 포함). {@code board:manage} 가 있으면 관리 규칙이 「범위 안」을 이미 담으므로 ({@link
   * #inScope} 는 게시판 행이 있어야 참) 관리 규칙만 본다.
   */
  public static Condition canRead(
      Field<Long> boardId, Field<Long> userId, boolean hasManagePermission) {
    Condition manage = canManage(boardId, userId, hasManagePermission);
    return hasManagePermission ? manage : inScope(boardId, userId).or(manage);
  }

  /**
   * 관리 — 게시판 관리자, 또는 {@code board:manage} 가 있으면서 범위 안이거나 활성 관리자가 한 명도 없는 게시판. 뒤의 경우는 관리자가 모두 떠나거나
   * 부서가 지워져도 손쓸 사람이 있게 하려는 것이다. 게시판 행이 있어야만 참이다(없는 게시판의 「관리자 없음」이 참이 되지 않게).
   */
  public static Condition canManage(
      Field<Long> boardId, Field<Long> userId, boolean hasManagePermission) {
    if (!hasManagePermission) {
      return isAdmin(boardId, userId);
    }
    Board b = BOARD.as("ba_mg_b");
    BoardAdmin a = BOARD_ADMIN.as("ba_mg_a");
    Condition noActiveAdmin =
        DSL.notExists(
            DSL.selectOne()
                .from(a)
                .where(a.BOARD_ID.eq(b.ID))
                .and(activeMember(a.USER_ID, a.TENANT_ID)));
    return isAdmin(boardId, userId)
        .or(
            DSL.exists(
                DSL.selectOne()
                    .from(b)
                    .where(b.ID.eq(boardId))
                    .and(inScope(b.ID, userId).or(noActiveAdmin))));
  }

  /** 글쓰기 — 관리할 수 있거나, 글쓰기 정책이 「범위 안 모두」이고 범위 안. {@code board:manage} 가 있으면 뒤의 경우는 관리에 담긴다. */
  public static Condition canWrite(
      Field<Long> boardId, Field<Long> userId, boolean hasManagePermission) {
    Condition manage = canManage(boardId, userId, hasManagePermission);
    if (hasManagePermission) {
      return manage;
    }
    Board b = BOARD.as("ba_wr_b");
    return manage.or(
        DSL.exists(
            DSL.selectOne()
                .from(b)
                .where(b.ID.eq(boardId))
                .and(b.WRITE_POLICY.eq("ALL"))
                .and(inScope(b.ID, userId))));
  }

  /** 새 글 알림·멘션의 후보 — 범위 안 활성 사람과 활성 사람 게시판 관리자(중복 없음, AI 제외). */
  public static Select<Record1<Long>> activeHumanAudience(Field<Long> boardId) {
    return activeHumans(boardId, true);
  }

  /** 범위 안 활성 사람(중복 없음, AI 제외) — 인원 수. */
  public static Select<Record1<Long>> activeHumansInScope(Field<Long> boardId) {
    return activeHumans(boardId, false);
  }

  /**
   * 게시판 워크스페이스의 활성 사람 중 범위 안(withAdmins 면 관리자도)인 사람. 멤버십에서 출발해 범위 규칙({@link #scope})으로 거르므로 정의가
   * 하나이고 여러 길로 걸려도 한 번만 나온다. 부서는 {@link #inScope} 와 달리 대상 부서 트리를 아래로 한 번 펼친다 — 구성원마다 상위 부서 재귀를 돌지
   * 않게.
   */
  private static Select<Record1<Long>> activeHumans(Field<Long> boardId, boolean withAdmins) {
    Board b = BOARD.as("ba_hu_b");
    User u = USER.as("ba_hu_u");
    Membership ms = MEMBERSHIP.as("ba_hu_ms");
    Board target = BOARD.as("ba_td_b");
    BoardMemberGroup g = BOARD_MEMBER_GROUP.as("ba_td_g");
    Departments.SubtreeMembers inDepartment =
        Departments.subtreeMembers(
            "ba_td_dept",
            DSL.select(target.DEPARTMENT_ID).from(target).where(target.ID.eq(boardId)));
    Departments.SubtreeMembers inGroups =
        Departments.subtreeMembers(
            "ba_td_group", DSL.select(g.GROUP_ID).from(g).where(g.BOARD_ID.eq(boardId)));
    Condition included =
        scope(
            b.ID,
            u.ID,
            x -> u.ID.in(DSL.select(inDepartment.userId()).from(inDepartment.table())),
            x -> u.ID.in(DSL.select(inGroups.userId()).from(inGroups.table())),
            x -> DSL.noCondition());
    return DSL.select(u.ID)
        .from(b)
        .join(ms)
        .on(ms.TENANT_ID.eq(b.TENANT_ID))
        .join(u)
        .on(u.ID.eq(ms.USER_ID))
        .where(b.ID.eq(boardId))
        .and(activeHuman(u, ms))
        .and(withAdmins ? included.or(isAdmin(b.ID, u.ID)) : included);
  }

  /** 활성 사람(AI 제외) — 한 사람 판정과 명단이 함께 쓴다(WP-3167). */
  private static Condition activeHuman(User u, Membership ms) {
    return u.KIND.eq(UserKind.HUMAN).and(WorkspaceActive.condition(u, ms));
  }

  /** 이 워크스페이스의 활성({@link WorkspaceActive}) 구성원인가 — 사람·AI 를 가리지 않는다. */
  private static Condition activeMember(Field<Long> userId, Field<Long> tenantId) {
    User u = USER.as("ba_am_u");
    Membership ms = MEMBERSHIP.as("ba_am_ms");
    return DSL.exists(
        DSL.selectOne()
            .from(u)
            .join(ms)
            .on(WorkspaceActive.join(ms, u.ID, tenantId))
            .where(u.ID.eq(userId))
            .and(WorkspaceActive.condition(u, ms)));
  }
}
