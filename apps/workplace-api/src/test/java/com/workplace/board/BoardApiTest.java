package com.workplace.board;

import static com.workplace.board.BoardFixtures.admin;
import static com.workplace.board.BoardFixtures.board;
import static com.workplace.board.BoardFixtures.department;
import static com.workplace.board.BoardFixtures.human;
import static com.workplace.board.BoardFixtures.join;
import static com.workplace.board.BoardFixtures.manager;
import static com.workplace.board.BoardFixtures.member;
import static com.workplace.board.BoardFixtures.memberGroup;
import static com.workplace.board.BoardFixtures.personalGroup;
import static com.workplace.jooq.Tables.AUDIT_LOG;
import static com.workplace.jooq.Tables.BOARD;
import static com.workplace.jooq.Tables.BOARD_ADMIN;
import static com.workplace.jooq.Tables.BOARD_MEMBER;
import static com.workplace.jooq.Tables.BOARD_MEMBER_GROUP;
import static com.workplace.jooq.Tables.USER;
import static org.assertj.core.api.Assertions.assertThat;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.delete;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.put;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import com.workplace.global.security.JwtTokenProvider;
import com.workplace.support.IntegrationTestBase;
import com.workplace.support.TestFixtures;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.http.MediaType;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.ResultActions;
import org.springframework.test.web.servlet.request.MockHttpServletRequestBuilder;
import org.springframework.transaction.annotation.Transactional;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.ObjectMapper;

/** 게시판 만들기·설정·삭제·알림 끄기 API(WP-3158)를 실제 보안 체인·DB·RLS 로 확인한다. */
@Transactional
class BoardApiTest extends IntegrationTestBase {

  private static final long TENANT = 1L;

  @Autowired private MockMvc mockMvc;
  @Autowired private JwtTokenProvider jwtTokenProvider;
  @Autowired private ObjectMapper objectMapper;

  @Test
  void create_requires_board_manage() throws Exception {
    long plain = human(baseDsl);

    create(plain, request("공지", "COMPANY")).andExpect(status().isForbidden());
  }

  @Test
  void create_defaults_admin_to_creator() throws Exception {
    long creator = manager(baseDsl);
    long later = department(baseDsl, "나부서", null);
    long first = department(baseDsl, "가부서", null);
    join(baseDsl, later, creator);
    join(baseDsl, first, creator);

    JsonNode created = body(create(creator, request(" 공지 ", "COMPANY")), 201);

    assertThat(created.get("name").asString()).isEqualTo("공지");
    assertThat(created.get("canManage").asBoolean()).isTrue();
    assertThat(created.get("canWrite").asBoolean()).isTrue();
    assertThat(created.get("muted").asBoolean()).isFalse();
    assertThat(created.get("admins")).hasSize(1);
    JsonNode person = created.get("admins").get(0);
    assertThat(person.get("userId").asLong()).isEqualTo(creator);
    assertThat(person.get("kind").asString()).isEqualTo("HUMAN");
    // 소속 부서는 직접 속한 조직도 부서 중 이름순 첫 번째다.
    assertThat(person.get("department").asString()).startsWith("가부서");
  }

  @Test
  void creator_outside_scope_still_gets_created_board() throws Exception {
    long creator = manager(baseDsl);
    long other = human(baseDsl);
    Map<String, Object> request = request("비공개", "MEMBERS");
    request.put("memberUserIds", List.of(other));
    request.put("adminUserIds", List.of(other));

    JsonNode created = body(create(creator, request), 201);

    assertThat(created.get("canManage").asBoolean()).isFalse();
    assertThat(created.get("canWrite").asBoolean()).isFalse();
  }

  @Test
  void create_rejects_blank_name_foreign_user_personal_group_and_empty_members() throws Exception {
    long creator = manager(baseDsl);
    long foreign = TestFixtures.createHuman(baseDsl);
    long personal = personalGroup(baseDsl, creator);
    int before = baseDsl.fetchCount(BOARD);

    create(creator, request("   ", "COMPANY")).andExpect(status().isBadRequest());

    Map<String, Object> foreignMember = request("공지", "MEMBERS");
    foreignMember.put("memberUserIds", List.of(foreign));
    create(creator, foreignMember).andExpect(status().isBadRequest());

    Map<String, Object> foreignAdmin = request("공지", "COMPANY");
    foreignAdmin.put("adminUserIds", List.of(foreign));
    create(creator, foreignAdmin).andExpect(status().isBadRequest());

    Map<String, Object> personalMember = request("공지", "MEMBERS");
    personalMember.put("memberGroupIds", List.of(personal));
    create(creator, personalMember).andExpect(status().isBadRequest());

    Map<String, Object> personalDepartment = request("공지", "DEPARTMENT");
    personalDepartment.put("departmentId", personal);
    create(creator, personalDepartment).andExpect(status().isBadRequest());

    create(creator, request("공지", "DEPARTMENT")).andExpect(status().isBadRequest());
    create(creator, request("공지", "MEMBERS")).andExpect(status().isBadRequest());

    assertThat(baseDsl.fetchCount(BOARD)).isEqualTo(before);
  }

  @Test
  void list_shows_only_readable_boards_in_spec_order() throws Exception {
    long user = human(baseDsl);
    long other = human(baseDsl);
    long deptB = department(baseDsl, "나부서", null);
    long deptA = department(baseDsl, "가부서", null);
    join(baseDsl, deptA, user);
    join(baseDsl, deptB, user);
    long members = board(baseDsl, "가 지정", "MEMBERS", null);
    member(baseDsl, members, user);
    long inB = board(baseDsl, "가 부서글", "DEPARTMENT", deptB);
    long inA = board(baseDsl, "하 부서글", "DEPARTMENT", deptA);
    long companyLast = board(baseDsl, "하 전사", "COMPANY", null);
    long companyFirst = board(baseDsl, "가 전사", "COMPANY", null);
    long hidden = board(baseDsl, "숨김", "MEMBERS", null);
    List<Long> seeded = List.of(members, inB, inA, companyLast, companyFirst, hidden);
    seeded.forEach(id -> admin(baseDsl, id, other));

    JsonNode list = body(call(user, get("/api/v1/boards")), 200);

    List<Long> ids = new ArrayList<>();
    list.forEach(item -> ids.add(item.get("id").asLong()));
    ids.retainAll(seeded);
    assertThat(ids).containsExactly(companyFirst, companyLast, inA, inB, members);
    JsonNode departmentBoard = find(list, inA);
    assertThat(departmentBoard.get("departmentName").asString()).startsWith("가부서");
    assertThat(departmentBoard.get("canManage").asBoolean()).isFalse();
    assertThat(departmentBoard.get("canWrite").asBoolean()).isTrue();
  }

  @Test
  void member_through_two_departments_sees_board_once() throws Exception {
    long user = human(baseDsl);
    long first = department(baseDsl, "가부서", null);
    long second = department(baseDsl, "나부서", null);
    join(baseDsl, first, user);
    join(baseDsl, second, user);
    long id = board(baseDsl, "두 부서", "MEMBERS", null);
    memberGroup(baseDsl, id, first);
    memberGroup(baseDsl, id, second);
    member(baseDsl, id, user);
    admin(baseDsl, id, human(baseDsl));

    JsonNode list = body(call(user, get("/api/v1/boards")), 200);
    JsonNode detail = body(call(user, get("/api/v1/boards/" + id)), 200);

    List<Long> ids = new ArrayList<>();
    list.forEach(item -> ids.add(item.get("id").asLong()));
    assertThat(ids).containsOnlyOnce(id);
    assertThat(detail.get("memberCount").asInt()).isEqualTo(1);
    assertThat(detail.get("members")).hasSize(1);
    assertThat(detail.get("memberGroups")).hasSize(2);
    assertThat(detail.get("memberGroups").get(0).get("name").asString()).startsWith("가부서");
  }

  @Test
  void detail_out_of_scope_403_missing_404() throws Exception {
    long outsider = human(baseDsl);
    long id = board(baseDsl, "지정", "MEMBERS", null);
    admin(baseDsl, id, human(baseDsl));

    call(outsider, get("/api/v1/boards/" + id)).andExpect(status().isForbidden());
    call(outsider, get("/api/v1/boards/999999999")).andExpect(status().isNotFound());
  }

  @Test
  void admin_without_board_manage_updates_settings() throws Exception {
    long boardAdmin = human(baseDsl);
    long added = human(baseDsl);
    long dept = department(baseDsl, "가부서", null);
    long id = board(baseDsl, "이전", "COMPANY", null);
    admin(baseDsl, id, boardAdmin);
    Map<String, Object> request = request("새 이름", "MEMBERS");
    request.put("description", "  설명  ");
    request.put("memberUserIds", List.of(added, added));
    request.put("memberGroupIds", List.of(dept));
    request.put("writePolicy", "ADMINS");
    request.put("commentsEnabled", false);
    request.put("adminUserIds", List.of(boardAdmin));

    JsonNode updated = body(update(boardAdmin, id, request), 200);

    assertThat(updated.get("name").asString()).isEqualTo("새 이름");
    assertThat(updated.get("description").asString()).isEqualTo("설명");
    assertThat(updated.get("scope").asString()).isEqualTo("MEMBERS");
    assertThat(updated.get("writePolicy").asString()).isEqualTo("ADMINS");
    assertThat(updated.get("commentsEnabled").asBoolean()).isFalse();
    assertThat(updated.get("members")).hasSize(1);
    assertThat(updated.get("memberGroups")).hasSize(1);
  }

  @Test
  void in_scope_member_cannot_update() throws Exception {
    long plain = human(baseDsl);
    long id = board(baseDsl, "전사", "COMPANY", null);
    admin(baseDsl, id, human(baseDsl));
    Map<String, Object> request = request("바꿈", "COMPANY");
    request.put("adminUserIds", List.of(plain));

    update(plain, id, request).andExpect(status().isForbidden());
    call(plain, delete("/api/v1/boards/" + id), Map.of("confirmName", "전사"))
        .andExpect(status().isForbidden());
  }

  @Test
  void update_requires_at_least_one_admin() throws Exception {
    long boardAdmin = human(baseDsl);
    long id = board(baseDsl, "전사", "COMPANY", null);
    admin(baseDsl, id, boardAdmin);

    update(boardAdmin, id, request("전사", "COMPANY")).andExpect(status().isBadRequest());

    assertThat(baseDsl.fetchCount(BOARD_ADMIN, BOARD_ADMIN.BOARD_ID.eq(id))).isEqualTo(1);
  }

  @Test
  void update_keeps_suspended_existing_admin_and_member() throws Exception {
    long boardAdmin = human(baseDsl);
    long suspended = human(baseDsl);
    long id = board(baseDsl, "지정", "MEMBERS", null);
    admin(baseDsl, id, boardAdmin);
    admin(baseDsl, id, suspended);
    member(baseDsl, id, suspended);
    TestFixtures.suspendMember(baseDsl, suspended, TENANT);
    Map<String, Object> request = request("지정", "MEMBERS");
    request.put("memberUserIds", List.of(suspended));
    request.put("adminUserIds", List.of(boardAdmin, suspended));

    update(boardAdmin, id, request).andExpect(status().isOk());

    assertThat(
            baseDsl.fetchExists(
                BOARD_ADMIN, BOARD_ADMIN.BOARD_ID.eq(id).and(BOARD_ADMIN.USER_ID.eq(suspended))))
        .isTrue();
    assertThat(
            baseDsl.fetchExists(
                BOARD_MEMBER, BOARD_MEMBER.BOARD_ID.eq(id).and(BOARD_MEMBER.USER_ID.eq(suspended))))
        .isTrue();
  }

  @Test
  void scope_change_removes_old_member_rows() throws Exception {
    long boardAdmin = human(baseDsl);
    long dept = department(baseDsl, "가부서", null);
    long id = board(baseDsl, "지정", "MEMBERS", null);
    admin(baseDsl, id, boardAdmin);
    member(baseDsl, id, human(baseDsl));
    memberGroup(baseDsl, id, dept);
    Map<String, Object> request = request("부서", "DEPARTMENT");
    request.put("departmentId", dept);
    request.put("adminUserIds", List.of(boardAdmin));

    update(boardAdmin, id, request).andExpect(status().isOk());

    assertThat(baseDsl.fetchCount(BOARD_MEMBER, BOARD_MEMBER.BOARD_ID.eq(id))).isZero();
    assertThat(baseDsl.fetchCount(BOARD_MEMBER_GROUP, BOARD_MEMBER_GROUP.BOARD_ID.eq(id))).isZero();

    // 부서 범위를 벗어나면 부서 id 도 남지 않는다 — 넘겨 와도 버린다.
    request.put("scope", "COMPANY");
    update(boardAdmin, id, request).andExpect(status().isOk());

    assertThat(
            baseDsl
                .select(BOARD.DEPARTMENT_ID)
                .from(BOARD)
                .where(BOARD.ID.eq(id))
                .fetchSingle()
                .value1())
        .isNull();
  }

  @Test
  void suspended_person_cannot_move_into_the_other_role() throws Exception {
    long boardAdmin = human(baseDsl);
    long memberOnly = human(baseDsl);
    long adminOnly = human(baseDsl);
    long id = board(baseDsl, "지정", "MEMBERS", null);
    admin(baseDsl, id, boardAdmin);
    admin(baseDsl, id, adminOnly);
    member(baseDsl, id, memberOnly);
    TestFixtures.suspendMember(baseDsl, memberOnly, TENANT);
    TestFixtures.suspendMember(baseDsl, adminOnly, TENANT);

    Map<String, Object> promoted = request("지정", "MEMBERS");
    promoted.put("memberUserIds", List.of(memberOnly));
    promoted.put("adminUserIds", List.of(boardAdmin, memberOnly));
    update(boardAdmin, id, promoted).andExpect(status().isBadRequest());

    Map<String, Object> demoted = request("지정", "MEMBERS");
    demoted.put("memberUserIds", List.of(adminOnly));
    demoted.put("adminUserIds", List.of(boardAdmin));
    update(boardAdmin, id, demoted).andExpect(status().isBadRequest());
  }

  @Test
  void update_and_delete_missing_board_404() throws Exception {
    long user = manager(baseDsl);
    Map<String, Object> request = request("이름", "COMPANY");
    request.put("adminUserIds", List.of(user));

    update(user, 999_999_999L, request).andExpect(status().isNotFound());
    call(user, delete("/api/v1/boards/999999999"), Map.of("confirmName", "이름"))
        .andExpect(status().isNotFound());
  }

  @Test
  void deleted_department_boards_sort_after_departments_and_same_names_group_by_department()
      throws Exception {
    long user = human(baseDsl);
    long parentA = department(baseDsl, "가본부", null);
    long parentB = department(baseDsl, "나본부", null);
    long first = department(baseDsl, "같은팀", parentA);
    long second = department(baseDsl, "같은팀", parentB);
    join(baseDsl, first, user);
    join(baseDsl, second, user);
    long ofSecond = board(baseDsl, "가 게시판", "DEPARTMENT", second);
    long ofFirst = board(baseDsl, "하 게시판", "DEPARTMENT", first);
    long orphan = board(baseDsl, "가 부서 없음", "DEPARTMENT", null);
    admin(baseDsl, orphan, user);
    List<Long> seeded = List.of(ofSecond, ofFirst, orphan);

    JsonNode list = body(call(user, get("/api/v1/boards")), 200);

    List<Long> ids = new ArrayList<>();
    list.forEach(item -> ids.add(item.get("id").asLong()));
    ids.retainAll(seeded);
    assertThat(ids).containsExactly(ofFirst, ofSecond, orphan);
  }

  @Test
  void delete_requires_matching_name() throws Exception {
    long boardAdmin = human(baseDsl);
    long id = board(baseDsl, "공지", "COMPANY", null);
    admin(baseDsl, id, boardAdmin);

    call(boardAdmin, delete("/api/v1/boards/" + id), Map.of("confirmName", "다른 이름"))
        .andExpect(status().isBadRequest());
    assertThat(baseDsl.fetchExists(BOARD, BOARD.ID.eq(id))).isTrue();

    call(boardAdmin, delete("/api/v1/boards/" + id), Map.of("confirmName", " 공지 "))
        .andExpect(status().isNoContent());
    assertThat(baseDsl.fetchExists(BOARD, BOARD.ID.eq(id))).isFalse();
  }

  @Test
  void mute_is_idempotent_and_reflected_in_summary() throws Exception {
    long user = human(baseDsl);
    long id = board(baseDsl, "전사", "COMPANY", null);
    admin(baseDsl, id, human(baseDsl));
    long hidden = board(baseDsl, "지정", "MEMBERS", null);
    admin(baseDsl, hidden, human(baseDsl));
    String mute = "/api/v1/boards/" + id + "/mute";

    call(user, put(mute)).andExpect(status().isNoContent());
    call(user, put(mute)).andExpect(status().isNoContent());
    assertThat(find(body(call(user, get("/api/v1/boards")), 200), id).get("muted").asBoolean())
        .isTrue();

    call(user, delete(mute)).andExpect(status().isNoContent());
    call(user, delete(mute)).andExpect(status().isNoContent());
    assertThat(find(body(call(user, get("/api/v1/boards")), 200), id).get("muted").asBoolean())
        .isFalse();

    call(user, put("/api/v1/boards/" + hidden + "/mute")).andExpect(status().isForbidden());
    call(user, put("/api/v1/boards/999999999/mute")).andExpect(status().isNotFound());
  }

  @Test
  void create_update_delete_are_audited() throws Exception {
    long creator = manager(baseDsl);
    long id = body(create(creator, request("감사", "COMPANY")), 201).get("id").asLong();
    Map<String, Object> request = request("감사 2", "COMPANY");
    request.put("adminUserIds", List.of(creator));
    update(creator, id, request).andExpect(status().isOk());
    call(creator, delete("/api/v1/boards/" + id), Map.of("confirmName", "감사 2"))
        .andExpect(status().isNoContent());

    assertThat(
            baseDsl
                .select(AUDIT_LOG.ACTION_TYPE)
                .from(AUDIT_LOG)
                .where(AUDIT_LOG.RESOURCE.eq("board"))
                .and(AUDIT_LOG.RESOURCE_ID.eq(String.valueOf(id)))
                .and(AUDIT_LOG.USER_ID.eq(creator))
                .orderBy(AUDIT_LOG.ID)
                .fetch(AUDIT_LOG.ACTION_TYPE))
        .containsExactly("CREATE", "UPDATE", "DELETE");
  }

  @Test
  void stale_settings_save_returns_409_and_keeps_the_narrowed_scope() throws Exception {
    long first = manager(baseDsl);
    long second = human(baseDsl);
    long kept = human(baseDsl);
    Map<String, Object> made = request("공지", "COMPANY");
    made.put("adminUserIds", List.of(first, second));
    JsonNode created = body(create(first, made), 201);
    long id = created.get("id").asLong();
    int opened = created.get("version").asInt();

    // A 가 범위를 좁혀 저장한다. B 는 그 전에 연 화면(옛 버전·전사)으로 저장한다.
    Map<String, Object> narrow = request("공지", "MEMBERS");
    narrow.put("memberUserIds", List.of(kept));
    narrow.put("adminUserIds", List.of(first, second));
    narrow.put("version", opened);
    JsonNode saved = body(update(first, id, narrow), 200);
    assertThat(saved.get("version").asInt()).isEqualTo(opened + 1);

    Map<String, Object> stale = request("B 의 저장", "COMPANY");
    stale.put("adminUserIds", List.of(second));
    stale.put("version", opened);
    JsonNode error = body(update(second, id, stale), 409);

    assertThat(error.get("errors").get("code").asString()).isEqualTo("BOARD_CONFLICT");
    JsonNode now = body(call(first, get("/api/v1/boards/" + id)), 200);
    assertThat(now.get("name").asString()).isEqualTo("공지");
    assertThat(now.get("scope").asString()).isEqualTo("MEMBERS");
    assertThat(now.get("members")).hasSize(1);
    assertThat(now.get("admins")).hasSize(2);
    assertThat(now.get("version").asInt()).isEqualTo(opened + 1);
  }

  @Test
  void settings_save_without_version_is_rejected() throws Exception {
    long creator = manager(baseDsl);
    long id = body(create(creator, request("공지", "COMPANY")), 201).get("id").asLong();
    Map<String, Object> request = request("바꿈", "COMPANY");
    request.put("adminUserIds", List.of(creator));

    call(creator, put("/api/v1/boards/" + id), request).andExpect(status().isBadRequest());

    assertThat(body(call(creator, get("/api/v1/boards/" + id)), 200).get("name").asString())
        .isEqualTo("공지");
  }

  @Test
  void posts_and_mute_leave_the_board_version() throws Exception {
    long creator = manager(baseDsl);
    JsonNode created = body(create(creator, request("공지", "COMPANY")), 201);
    long id = created.get("id").asLong();
    assertThat(created.get("version").asInt()).isZero();
    Map<String, Object> post = new LinkedHashMap<>(Map.of("title", "글", "body", "본문"));

    long postId =
        body(call(creator, post("/api/v1/boards/" + id + "/posts"), post), 201).get("id").asLong();
    post.put("version", 0);
    call(creator, put("/api/v1/board-posts/" + postId), post).andExpect(status().isOk());
    call(creator, put("/api/v1/boards/" + id + "/mute")).andExpect(status().isNoContent());
    call(creator, delete("/api/v1/boards/" + id + "/mute")).andExpect(status().isNoContent());

    assertThat(body(call(creator, get("/api/v1/boards/" + id)), 200).get("version").asInt())
        .isZero();
  }

  @Test
  void list_layout_defaults_to_table_saves_card_and_keeps_it_when_omitted() throws Exception {
    long creator = manager(baseDsl);
    JsonNode created = body(create(creator, request("공지", "COMPANY")), 201);
    long id = created.get("id").asLong();
    assertThat(created.get("listLayout").asString()).isEqualTo("TABLE");
    Map<String, Object> card = request("공지", "COMPANY");
    card.put("adminUserIds", List.of(creator));
    card.put("listLayout", "CARD");

    assertThat(body(update(creator, id, card), 200).get("listLayout").asString()).isEqualTo("CARD");

    // 옛 클라이언트는 listLayout 을 보내지 않는다 — 기존 값이 남아야 한다.
    card.remove("listLayout");
    assertThat(body(update(creator, id, card), 200).get("listLayout").asString()).isEqualTo("CARD");
    assertThat(body(call(creator, get("/api/v1/boards/" + id)), 200).get("listLayout").asString())
        .isEqualTo("CARD");
    assertThat(
            find(body(call(creator, get("/api/v1/boards")), 200), id).get("listLayout").asString())
        .isEqualTo("CARD");
  }

  @Test
  void list_layout_can_be_chosen_on_create_and_rejects_unknown_values() throws Exception {
    long creator = manager(baseDsl);
    Map<String, Object> card = request("카드", "COMPANY");
    card.put("listLayout", "CARD");
    assertThat(body(create(creator, card), 201).get("listLayout").asString()).isEqualTo("CARD");

    Map<String, Object> wrong = request("잘못", "COMPANY");
    wrong.put("listLayout", "GRID");
    create(creator, wrong).andExpect(status().isBadRequest());
  }

  /** WP-3449: 관리자와 지정 구성원은 한글 먼저 이름순. */
  @Test
  void detail_admins_and_members_are_korean_first() throws Exception {
    long creator = manager(baseDsl);
    List<Long> people = new ArrayList<>();
    for (String name : List.of("Zed", "하준", "강민서")) {
      long id = human(baseDsl);
      baseDsl.update(USER).set(USER.NAME, name).where(USER.ID.eq(id)).execute();
      people.add(id);
    }
    Map<String, Object> request = request("표본", "MEMBERS");
    request.put("adminUserIds", people);
    request.put("memberUserIds", people);

    JsonNode created = body(create(creator, request), 201);

    for (String field : List.of("admins", "members")) {
      List<String> names = new ArrayList<>();
      created.get(field).forEach(p -> names.add(p.get("name").asString()));
      assertThat(names).containsExactly("강민서", "하준", "Zed");
    }
  }

  /* ───────── 요청 ───────── */

  /** 만들기·설정 요청 본문의 기본형 — 사람·부서·관리자는 비워 두고 테스트가 채운다. */
  private static Map<String, Object> request(String name, String scope) {
    Map<String, Object> body = new LinkedHashMap<>();
    body.put("name", name);
    body.put("scope", scope);
    body.put("writePolicy", "ALL");
    body.put("commentsEnabled", true);
    return body;
  }

  private ResultActions create(long userId, Map<String, Object> body) throws Exception {
    return call(userId, post("/api/v1/boards"), body);
  }

  /** 설정 저장. 요청에 version 이 없으면 지금 버전을 싣는다(없는 게시판이면 싣지 않는다). */
  private ResultActions update(long userId, long boardId, Map<String, Object> body)
      throws Exception {
    Map<String, Object> sent = new LinkedHashMap<>(body);
    Integer current =
        baseDsl
            .select(BOARD.VERSION)
            .from(BOARD)
            .where(BOARD.ID.eq(boardId))
            .fetchOne(BOARD.VERSION);
    if (current != null) {
      sent.putIfAbsent("version", current);
    }
    return call(userId, put("/api/v1/boards/" + boardId), sent);
  }

  private ResultActions call(long userId, MockHttpServletRequestBuilder request) throws Exception {
    return mockMvc.perform(
        request.header(
            "Authorization",
            "Bearer " + jwtTokenProvider.generateAccessToken(userId, "user-" + userId, TENANT)));
  }

  private ResultActions call(long userId, MockHttpServletRequestBuilder request, Object body)
      throws Exception {
    return call(
        userId,
        request
            .contentType(MediaType.APPLICATION_JSON)
            .content(objectMapper.writeValueAsString(body)));
  }

  private JsonNode body(ResultActions result, int expectedStatus) throws Exception {
    return objectMapper.readTree(
        result
            .andExpect(status().is(expectedStatus))
            .andExpect(jsonPath("$").exists())
            .andReturn()
            .getResponse()
            .getContentAsString(java.nio.charset.StandardCharsets.UTF_8));
  }

  private static JsonNode find(JsonNode list, long boardId) {
    for (JsonNode item : list) {
      if (item.get("id").asLong() == boardId) {
        return item;
      }
    }
    throw new AssertionError("목록에 게시판이 없습니다: " + boardId);
  }
}
