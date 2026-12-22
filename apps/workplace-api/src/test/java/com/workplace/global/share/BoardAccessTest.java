package com.workplace.global.share;

import static com.workplace.jooq.Tables.BOARD;
import static com.workplace.jooq.Tables.BOARD_ADMIN;
import static com.workplace.jooq.Tables.BOARD_MEMBER;
import static com.workplace.jooq.Tables.BOARD_MEMBER_GROUP;
import static com.workplace.jooq.Tables.USER_GROUP;
import static com.workplace.jooq.Tables.USER_GROUP_MEMBER;
import static org.assertj.core.api.Assertions.assertThat;

import com.workplace.support.IntegrationTestBase;
import com.workplace.support.TestFixtures;
import java.util.List;
import java.util.UUID;
import org.jooq.Condition;
import org.jooq.Field;
import org.jooq.impl.DSL;
import org.junit.jupiter.api.Test;
import org.springframework.transaction.annotation.Transactional;

/** 게시판 접근 판정({@link BoardAccess}, WP-3158) — 범위·관리자·권한 조합을 실제 DB 와 RLS 로 확인한다. */
@Transactional
class BoardAccessTest extends IntegrationTestBase {

  private static final long TENANT = 1L;

  @Test
  void company_scope_includes_human_and_agent_excludes_suspended() {
    long board = board("COMPANY", null, "ALL");
    long human = human();
    long agent = agent();
    long suspended = human();
    TestFixtures.suspendMember(baseDsl, suspended, TENANT);

    assertThat(inScope(board, human)).isTrue();
    assertThat(inScope(board, agent)).isTrue();
    assertThat(inScope(board, suspended)).isFalse();
    assertThat(canRead(board, suspended, false)).isFalse();
    assertThat(users(BoardAccess.activeHumansInScope(DSL.val(board))))
        .contains(human)
        .doesNotContain(agent, suspended);
  }

  @Test
  void department_scope_includes_sub_department_excludes_parent_and_agent() {
    long parent = department(null);
    long dept = department(parent);
    long sub = department(dept);
    long board = board("DEPARTMENT", dept, "ALL");
    long inDept = human();
    long inSub = human();
    long inParent = human();
    long agent = agent();
    long directRowOnly = human();
    join(dept, inDept);
    join(sub, inSub);
    join(parent, inParent);
    join(dept, agent);
    // 범위를 바꾸고 남은 직접 지정 행은 부서 범위에서 아무것도 열지 않는다.
    member(board, directRowOnly);

    assertThat(inScope(board, inDept)).isTrue();
    assertThat(inScope(board, inSub)).isTrue();
    assertThat(inScope(board, inParent)).isFalse();
    assertThat(inScope(board, agent)).isFalse();
    assertThat(inScope(board, directRowOnly)).isFalse();
    assertThat(users(BoardAccess.activeHumansInScope(DSL.val(board))))
        .containsExactlyInAnyOrder(inDept, inSub);
  }

  @Test
  void members_scope_direct_and_group() {
    long dept = department(null);
    long sub = department(dept);
    long board = board("MEMBERS", null, "ALL");
    long direct = human();
    long directAgent = agent();
    long viaGroup = human();
    long groupAgent = agent();
    long outsider = human();
    long suspendedDirect = human();
    member(board, direct);
    member(board, directAgent);
    member(board, suspendedDirect);
    TestFixtures.suspendMember(baseDsl, suspendedDirect, TENANT);
    memberGroup(board, dept);
    join(sub, viaGroup);
    join(dept, groupAgent);

    assertThat(inScope(board, direct)).isTrue();
    assertThat(inScope(board, directAgent)).isTrue();
    assertThat(inScope(board, viaGroup)).isTrue();
    assertThat(inScope(board, groupAgent)).isFalse();
    assertThat(inScope(board, outsider)).isFalse();
    assertThat(inScope(board, suspendedDirect)).isFalse();
    // 목록 조회(부서 트리를 위에서 한 번 펼침)와 한 사람 판정(inScope)이 같은 답을 낸다.
    assertThat(users(BoardAccess.activeHumansInScope(DSL.val(board))))
        .containsExactlyInAnyOrder(direct, viaGroup);
  }

  @Test
  void deleted_department_nobody_in_scope_admin_still_reads() {
    long dept = department(null);
    long board = board("DEPARTMENT", dept, "ALL");
    long member = human();
    long admin = human();
    join(dept, member);
    admin(board, admin);

    baseDsl.deleteFrom(USER_GROUP).where(USER_GROUP.ID.eq(dept)).execute();

    assertThat(
            baseDsl
                .select(BOARD.DEPARTMENT_ID)
                .from(BOARD)
                .where(BOARD.ID.eq(board))
                .fetchSingle()
                .value1())
        .isNull();
    assertThat(inScope(board, member)).isFalse();
    assertThat(inScope(board, admin)).isFalse();
    assertThat(canRead(board, member, false)).isFalse();
    assertThat(canRead(board, admin, false)).isTrue();
    assertThat(canWrite(board, admin, false)).isTrue();
    assertThat(users(BoardAccess.activeHumansInScope(DSL.val(board)))).isEmpty();
    assertThat(users(BoardAccess.activeHumanAudience(DSL.val(board)))).containsExactly(admin);
  }

  @Test
  void manage_permission_out_of_scope_denied_while_active_admin_exists() {
    long board = board("MEMBERS", null, "ALL");
    long admin = human();
    long manager = human();
    admin(board, admin);

    assertThat(canRead(board, manager, true)).isFalse();
    assertThat(canManage(board, manager, true)).isFalse();
    assertThat(canWrite(board, manager, true)).isFalse();
    assertThat(canManage(board, admin, false)).isTrue();

    // 범위 안이면 board:manage 로 관리한다 — 권한이 없으면 못 한다.
    member(board, manager);
    assertThat(canManage(board, manager, true)).isTrue();
    assertThat(canManage(board, manager, false)).isFalse();
  }

  @Test
  void manage_permission_allowed_when_no_active_admin() {
    long manager = human();
    long noAdmin = board("MEMBERS", null, "ADMINS");
    long suspendedAdminOnly = board("MEMBERS", null, "ADMINS");
    long admin = human();
    admin(suspendedAdminOnly, admin);
    TestFixtures.suspendMember(baseDsl, admin, TENANT);

    for (long board : new long[] {noAdmin, suspendedAdminOnly}) {
      assertThat(canRead(board, manager, true)).isTrue();
      assertThat(canManage(board, manager, true)).isTrue();
      assertThat(canWrite(board, manager, true)).isTrue();
      assertThat(canRead(board, manager, false)).isFalse();
      assertThat(canManage(board, manager, false)).isFalse();
    }
    // 정지된 관리자는 알림 대상이 아니다.
    assertThat(users(BoardAccess.activeHumanAudience(DSL.val(suspendedAdminOnly)))).isEmpty();
    // 없는 게시판은 권한이 있어도 거짓 — 「활성 관리자 없음」이 빈 대상에서 참이 되면 안 된다.
    assertThat(canManage(-1L, manager, true)).isFalse();
  }

  @Test
  void write_policy_admins_blocks_in_scope_member() {
    long board = board("COMPANY", null, "ADMINS");
    long member = human();
    long admin = human();
    admin(board, admin);

    assertThat(canRead(board, member, false)).isTrue();
    assertThat(canWrite(board, member, false)).isFalse();
    assertThat(canWrite(board, admin, false)).isTrue();
    assertThat(canWrite(board, member, true)).isTrue();
    assertThat(canWrite(board("COMPANY", null, "ALL"), member, false)).isTrue();
  }

  @Test
  void audience_has_no_duplicates_and_no_agents() {
    long dept = department(null);
    long sub = department(dept);
    long board = board("MEMBERS", null, "ALL");
    long everyWay = human();
    long outsideAdmin = human();
    long agentAdmin = agent();
    long agentMember = agent();
    member(board, everyWay);
    memberGroup(board, dept);
    memberGroup(board, sub);
    join(sub, everyWay);
    admin(board, everyWay);
    admin(board, outsideAdmin);
    admin(board, agentAdmin);
    member(board, agentMember);

    assertThat(users(BoardAccess.activeHumanAudience(DSL.val(board))))
        .containsExactlyInAnyOrder(everyWay, outsideAdmin);
    assertThat(users(BoardAccess.activeHumansInScope(DSL.val(board)))).containsExactly(everyWay);
  }

  @Test
  void ai_admin_counts_as_active_admin_but_is_not_notified() {
    long board = board("MEMBERS", null, "ALL");
    long agentAdmin = agent();
    long manager = human();
    admin(board, agentAdmin);

    // AI 만 관리자여도 「관리자 있는 게시판」이다 — 범위 밖의 board:manage 는 읽지 못한다.
    assertThat(canRead(board, manager, true)).isFalse();
    assertThat(canManage(board, agentAdmin, false)).isTrue();
    assertThat(users(BoardAccess.activeHumanAudience(DSL.val(board)))).isEmpty();
  }

  @Test
  void leftover_rows_of_other_scopes_are_ignored() {
    long dept = department(null);
    long inDept = human();
    long listed = human();
    join(dept, inDept);
    // 부서 범위로 바꾼 뒤 남은 지정 행.
    long department = board("DEPARTMENT", dept, "ALL");
    member(department, listed);
    // 지정 범위로 바꾼 뒤 남은 부서 id.
    long members = board("MEMBERS", dept, "ALL");

    assertThat(inScope(department, listed)).isFalse();
    assertThat(inScope(department, inDept)).isTrue();
    assertThat(inScope(members, inDept)).isFalse();
    assertThat(users(BoardAccess.activeHumansInScope(DSL.val(department)))).containsExactly(inDept);
    assertThat(users(BoardAccess.activeHumansInScope(DSL.val(members)))).isEmpty();
  }

  @Test
  void outer_board_column_filters_each_row() {
    long user = human();
    long readable = board("MEMBERS", null, "ALL");
    long hidden = board("MEMBERS", null, "ALL");
    member(readable, user);
    admin(hidden, human());

    for (boolean permission : new boolean[] {false, true}) {
      assertThat(
              baseDsl
                  .select(BOARD.ID)
                  .from(BOARD)
                  .where(BOARD.ID.in(readable, hidden))
                  .and(BoardAccess.canRead(BOARD.ID, DSL.val(user), permission))
                  .fetch(BOARD.ID))
          .containsExactly(readable);
    }
  }

  @Test
  void other_tenant_rows_invisible() {
    long user = human();
    long other = TestFixtures.createTenant(baseDsl, "ACTIVE");
    useTenant(other);
    TestFixtures.addMember(baseDsl, user, other);
    long board = board("COMPANY", null, "ALL");
    admin(board, user);
    assertThat(canRead(board, user, false)).isTrue();

    useTenant(TENANT);

    assertThat(inScope(board, user)).isFalse();
    assertThat(holds(BoardAccess.isAdmin(DSL.val(board), DSL.val(user)))).isFalse();
    assertThat(canRead(board, user, true)).isFalse();
    assertThat(canManage(board, user, true)).isFalse();
    assertThat(canWrite(board, user, true)).isFalse();
    assertThat(users(BoardAccess.activeHumanAudience(DSL.val(board)))).isEmpty();
  }

  /* ───────── 판정 실행 ───────── */

  private boolean holds(Condition condition) {
    return baseDsl.fetchExists(DSL.selectOne().where(condition));
  }

  private boolean inScope(long board, long user) {
    return holds(BoardAccess.inScope(DSL.val(board), DSL.val(user)));
  }

  private boolean canRead(long board, long user, boolean permission) {
    return holds(BoardAccess.canRead(DSL.val(board), DSL.val(user), permission));
  }

  private boolean canManage(long board, long user, boolean permission) {
    return holds(BoardAccess.canManage(DSL.val(board), DSL.val(user), permission));
  }

  private boolean canWrite(long board, long user, boolean permission) {
    return holds(BoardAccess.canWrite(DSL.val(board), DSL.val(user), permission));
  }

  private List<Long> users(org.jooq.Select<org.jooq.Record1<Long>> query) {
    return baseDsl.fetch(query).map(org.jooq.Record1::value1);
  }

  /* ───────── 행 심기 ───────── */

  private long human() {
    return withMembershipInCurrentTenant(TestFixtures.createHuman(baseDsl));
  }

  private long agent() {
    return createAgentUserWithMembership("board-agent");
  }

  private long withMembershipInCurrentTenant(long userId) {
    return TestFixtures.activeMemberOfCurrentTenant(baseDsl, userId);
  }

  private long board(String scope, Long departmentId, String writePolicy) {
    return baseDsl
        .insertInto(BOARD)
        .set(BOARD.NAME, "게시판")
        .set(BOARD.SCOPE, scope)
        .set(BOARD.DEPARTMENT_ID, departmentId)
        .set(BOARD.WRITE_POLICY, writePolicy)
        .returning(BOARD.ID)
        .fetchOne()
        .getId();
  }

  private long department(Long parentId) {
    Field<Long> parent = DSL.val(parentId, USER_GROUP.PARENT_ID);
    return baseDsl
        .insertInto(USER_GROUP)
        .set(USER_GROUP.NAME, "부서-" + UUID.randomUUID().toString().substring(0, 8))
        .set(USER_GROUP.VISIBILITY, "SHARED")
        .set(USER_GROUP.PARENT_ID, parent)
        .returning(USER_GROUP.ID)
        .fetchOne()
        .getId();
  }

  private void join(long groupId, long userId) {
    baseDsl
        .insertInto(USER_GROUP_MEMBER)
        .set(USER_GROUP_MEMBER.GROUP_ID, groupId)
        .set(USER_GROUP_MEMBER.TARGET_TYPE, "MEMBER")
        .set(USER_GROUP_MEMBER.TARGET_ID, userId)
        .execute();
  }

  private void admin(long board, long user) {
    baseDsl
        .insertInto(BOARD_ADMIN)
        .set(BOARD_ADMIN.BOARD_ID, board)
        .set(BOARD_ADMIN.USER_ID, user)
        .execute();
  }

  private void member(long board, long user) {
    baseDsl
        .insertInto(BOARD_MEMBER)
        .set(BOARD_MEMBER.BOARD_ID, board)
        .set(BOARD_MEMBER.USER_ID, user)
        .execute();
  }

  private void memberGroup(long board, long group) {
    baseDsl
        .insertInto(BOARD_MEMBER_GROUP)
        .set(BOARD_MEMBER_GROUP.BOARD_ID, board)
        .set(BOARD_MEMBER_GROUP.GROUP_ID, group)
        .execute();
  }
}
