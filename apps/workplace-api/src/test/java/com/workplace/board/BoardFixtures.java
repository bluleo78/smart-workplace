package com.workplace.board;

import static com.workplace.jooq.Tables.BOARD;
import static com.workplace.jooq.Tables.BOARD_ADMIN;
import static com.workplace.jooq.Tables.BOARD_MEMBER;
import static com.workplace.jooq.Tables.BOARD_MEMBER_GROUP;
import static com.workplace.jooq.Tables.USER_GROUP;
import static com.workplace.jooq.Tables.USER_GROUP_MEMBER;

import com.workplace.support.TestFixtures;
import org.jooq.DSLContext;
import org.jooq.impl.DSL;

/**
 * 게시판 통합 테스트의 행 심기(WP-3158) — 구성원·부서·게시판·관리자. 모두 현재 테넌트(RLS GUC)에 넣는다. 접근 판정을 가리지 않으려면 게시판에는 활성
 * 관리자를 함께 심는다(관리자 없는 게시판은 {@code board:manage} 만으로 읽힌다).
 */
public final class BoardFixtures {

  private BoardFixtures() {}

  /** 이 워크스페이스의 활성 구성원 사람 — USER 역할(board:manage 없음). */
  public static long human(DSLContext dsl) {
    long id = TestFixtures.activeMemberOfCurrentTenant(dsl, TestFixtures.createHuman(dsl));
    TestFixtures.grantRole(dsl, id, "USER");
    return id;
  }

  /** {@code board:manage} 를 가진(ADMIN 역할) 활성 구성원 사람. */
  static long manager(DSLContext dsl) {
    long id = human(dsl);
    TestFixtures.grantRole(dsl, id, "ADMIN");
    return id;
  }

  /**
   * 조직도(SHARED) 부서. parentId 는 null 이면 최상위. 이름은 그대로 넣는다 — 테스트 DB 콜레이션은 뒤에 붙은 영숫자를 한글보다 먼저 비교해, 임의
   * 접미사를 붙이면 이름순 단언이 흔들린다.
   */
  static long department(DSLContext dsl, String name, Long parentId) {
    return group(dsl, name, "SHARED", null, parentId);
  }

  /** 개인 그룹 — 게시판 범위로 받을 수 없는 대상. */
  static long personalGroup(DSLContext dsl, long ownerId) {
    return group(dsl, "개인 그룹", "PERSONAL", ownerId, null);
  }

  private static long group(
      DSLContext dsl, String name, String visibility, Long ownerId, Long parentId) {
    return dsl.insertInto(USER_GROUP)
        .set(USER_GROUP.NAME, name)
        .set(USER_GROUP.VISIBILITY, visibility)
        .set(USER_GROUP.OWNER_ID, ownerId)
        .set(USER_GROUP.PARENT_ID, DSL.val(parentId, USER_GROUP.PARENT_ID))
        .returning(USER_GROUP.ID)
        .fetchOne()
        .getId();
  }

  /** 사람을 부서에 직접 넣는다. */
  static void join(DSLContext dsl, long groupId, long userId) {
    dsl.insertInto(USER_GROUP_MEMBER)
        .set(USER_GROUP_MEMBER.GROUP_ID, groupId)
        .set(USER_GROUP_MEMBER.TARGET_TYPE, "MEMBER")
        .set(USER_GROUP_MEMBER.TARGET_ID, userId)
        .execute();
  }

  /** 게시판 한 개(글쓰기 ALL, 댓글 켬). departmentId 는 DEPARTMENT 범위일 때만. */
  public static long board(DSLContext dsl, String name, String scope, Long departmentId) {
    return dsl.insertInto(BOARD)
        .set(BOARD.NAME, name)
        .set(BOARD.SCOPE, scope)
        .set(BOARD.DEPARTMENT_ID, departmentId)
        .set(BOARD.WRITE_POLICY, "ALL")
        .returning(BOARD.ID)
        .fetchOne()
        .getId();
  }

  /** 게시판 관리자 지정. */
  public static void admin(DSLContext dsl, long boardId, long userId) {
    dsl.insertInto(BOARD_ADMIN)
        .set(BOARD_ADMIN.BOARD_ID, boardId)
        .set(BOARD_ADMIN.USER_ID, userId)
        .execute();
  }

  /** 지정 범위의 직접 지정 사람. */
  public static void member(DSLContext dsl, long boardId, long userId) {
    dsl.insertInto(BOARD_MEMBER)
        .set(BOARD_MEMBER.BOARD_ID, boardId)
        .set(BOARD_MEMBER.USER_ID, userId)
        .execute();
  }

  /** 지정 범위의 멤버 부서. */
  static void memberGroup(DSLContext dsl, long boardId, long groupId) {
    dsl.insertInto(BOARD_MEMBER_GROUP)
        .set(BOARD_MEMBER_GROUP.BOARD_ID, boardId)
        .set(BOARD_MEMBER_GROUP.GROUP_ID, groupId)
        .execute();
  }
}
