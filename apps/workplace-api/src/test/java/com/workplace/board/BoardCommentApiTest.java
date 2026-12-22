package com.workplace.board;

import static com.workplace.board.BoardFixtures.admin;
import static com.workplace.board.BoardFixtures.board;
import static com.workplace.board.BoardFixtures.department;
import static com.workplace.board.BoardFixtures.human;
import static com.workplace.board.BoardFixtures.join;
import static com.workplace.jooq.Tables.BOARD;
import static com.workplace.jooq.Tables.BOARD_COMMENT;
import static com.workplace.jooq.Tables.BOARD_POST;
import static com.workplace.jooq.Tables.USER_GROUP_MEMBER;
import static org.assertj.core.api.Assertions.assertThat;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.delete;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.put;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import com.workplace.global.security.JwtTokenProvider;
import com.workplace.support.IntegrationTestBase;
import java.time.OffsetDateTime;
import java.util.ArrayList;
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

/** 게시글 댓글 API(WP-3158)를 실제 보안 체인·DB·RLS 로 확인한다. */
@Transactional
class BoardCommentApiTest extends IntegrationTestBase {

  private static final long TENANT = 1L;
  private static final String PAST = "2020-01-01T00:00:00Z";

  @Autowired private MockMvc mockMvc;
  @Autowired private JwtTokenProvider jwtTokenProvider;
  @Autowired private ObjectMapper objectMapper;

  @Test
  void create_list_oldest_first_and_count() throws Exception {
    long writer = human(baseDsl);
    long reader = human(baseDsl);
    long boardId = companyBoard();
    // 글쓰기가 관리자 전용이어도 읽을 수 있으면 댓글은 쓴다.
    long postId = insertPost(boardId, writer);
    baseDsl.update(BOARD).set(BOARD.WRITE_POLICY, "ADMINS").where(BOARD.ID.eq(boardId)).execute();

    postUpdatedAt(postId, PAST);
    JsonNode first = comment(reader, postId, "  첫 댓글\n둘째 줄  ");
    JsonNode second = comment(writer, postId, "둘째 댓글");
    // 한 트랜잭션이라 now() 가 같다 — id 순서와 반대로 시각을 심어 정렬 기준이 작성 시각임을 본다.
    createdAt(first.get("id").asLong(), "2021-01-02T00:00:00Z");
    createdAt(second.get("id").asLong(), "2021-01-01T00:00:00Z");

    assertThat(first.get("body").asString()).isEqualTo("첫 댓글\n둘째 줄");
    assertThat(first.get("author").get("userId").asLong()).isEqualTo(reader);
    assertThat(first.get("edited").asBoolean()).isFalse();
    assertThat(first.get("canEdit").asBoolean()).isTrue();
    assertThat(first.get("canDelete").asBoolean()).isTrue();
    JsonNode list = list(reader, postId);
    assertThat(ids(list)).containsExactly(second.get("id").asLong(), first.get("id").asLong());
    assertThat(list.get(0).get("author").get("userId").asLong()).isEqualTo(writer);
    assertThat(list.get(0).get("canEdit").asBoolean()).isFalse();
    assertThat(list.get(0).get("canDelete").asBoolean()).isFalse();
    assertThat(commentCount(reader, postId)).isEqualTo(2);
    assertPostUntouched(reader, postId);
  }

  @Test
  void deleted_author_is_unknown() throws Exception {
    long user = human(baseDsl);
    long postId = insertPost(companyBoard(), user);
    long id = comment(user, postId, "댓글").get("id").asLong();
    baseDsl
        .update(BOARD_COMMENT)
        .setNull(BOARD_COMMENT.AUTHOR_ID)
        .where(BOARD_COMMENT.ID.eq(id))
        .execute();

    JsonNode row = list(user, postId).get(0);

    assertThat(row.get("author").get("userId").isNull()).isTrue();
    assertThat(row.get("author").get("name").asString()).isEqualTo("알 수 없음");
    assertThat(row.get("canEdit").asBoolean()).isFalse();
  }

  @Test
  void blank_or_over_2000_rejected() throws Exception {
    long user = human(baseDsl);
    long postId = insertPost(companyBoard(), user);
    long id = comment(user, postId, "  " + "가".repeat(2000) + "\n ").get("id").asLong();

    for (String bad : List.of("", " \n ", "가".repeat(2001))) {
      String message = bad.isBlank() ? "댓글을 입력해 주세요" : "댓글은 2000자까지 입력할 수 있습니다";
      assertThat(message(call(user, post(comments(postId)), text(bad)), 400)).contains(message);
      assertThat(message(call(user, put(one(id)), text(bad)), 400)).contains(message);
    }
    assertThat(message(call(user, post(comments(postId)), Map.of()), 400)).contains("댓글을 입력해 주세요");
    assertThat(list(user, postId)).hasSize(1);
    assertThat(list(user, postId).get(0).get("body").asString()).isEqualTo("가".repeat(2000));
  }

  @Test
  void only_author_edits() throws Exception {
    long author = human(baseDsl);
    long other = human(baseDsl);
    long boardId = companyBoard();
    long boardAdmin = human(baseDsl);
    admin(baseDsl, boardId, boardAdmin);
    long postId = insertPost(boardId, other);
    long id = comment(author, postId, "원문").get("id").asLong();
    updatedAt(id, PAST);
    postUpdatedAt(postId, PAST);

    call(other, put(one(id)), text("남의 수정")).andExpect(status().isForbidden());
    call(boardAdmin, put(one(id)), text("관리자 수정")).andExpect(status().isForbidden());
    // 내용이 그대로면 「수정됨」도 수정 시각도 그대로다.
    JsonNode same = body(call(author, put(one(id)), text(" 원문 ")), 200);
    assertThat(same.get("edited").asBoolean()).isFalse();
    assertThat(time(same, "updatedAt")).isEqualTo(OffsetDateTime.parse(PAST));

    JsonNode changed = body(call(author, put(one(id)), text("고친 글")), 200);

    assertThat(changed.get("body").asString()).isEqualTo("고친 글");
    assertThat(changed.get("edited").asBoolean()).isTrue();
    assertThat(time(changed, "updatedAt")).isAfter(OffsetDateTime.parse(PAST));
    assertPostUntouched(author, postId);
  }

  @Test
  void author_or_board_admin_deletes() throws Exception {
    long author = human(baseDsl);
    long other = human(baseDsl);
    long boardId = companyBoard();
    long boardAdmin = human(baseDsl);
    admin(baseDsl, boardId, boardAdmin);
    long postId = insertPost(boardId, other);
    long mine = comment(author, postId, "내 것").get("id").asLong();
    long second = comment(author, postId, "관리자가 지울 것").get("id").asLong();
    postUpdatedAt(postId, PAST);

    call(other, delete(one(mine))).andExpect(status().isForbidden());
    assertThat(list(boardAdmin, postId).get(0).get("canDelete").asBoolean()).isTrue();
    assertThat(list(boardAdmin, postId).get(0).get("canEdit").asBoolean()).isFalse();
    call(author, delete(one(mine))).andExpect(status().isNoContent());
    assertThat(commentCount(author, postId)).isEqualTo(1);
    call(boardAdmin, delete(one(second))).andExpect(status().isNoContent());

    assertThat(list(author, postId)).isEmpty();
    assertThat(commentCount(author, postId)).isZero();
    assertPostUntouched(author, postId);
  }

  @Test
  void disabled_board_rejects_create_and_edit_409_but_lists_and_deletes() throws Exception {
    long author = human(baseDsl);
    long other = human(baseDsl);
    long boardId = companyBoard();
    long postId = insertPost(boardId, author);
    long id = comment(author, postId, "원문").get("id").asLong();
    baseDsl.update(BOARD).set(BOARD.COMMENTS_ENABLED, false).where(BOARD.ID.eq(boardId)).execute();

    JsonNode created = body(call(author, post(comments(postId)), text("새 댓글")), 409);
    JsonNode edited = body(call(author, put(one(id)), text("고친 글")), 409);

    assertThat(created.get("errors").get("code").asString()).isEqualTo("BOARD_COMMENTS_DISABLED");
    assertThat(edited.get("errors").get("code").asString()).isEqualTo("BOARD_COMMENTS_DISABLED");
    // 권한 판정이 먼저다.
    call(other, put(one(id)), text("남의 수정")).andExpect(status().isForbidden());
    JsonNode row = list(author, postId).get(0);
    assertThat(row.get("body").asString()).isEqualTo("원문");
    assertThat(row.get("canEdit").asBoolean()).isFalse();
    assertThat(row.get("canDelete").asBoolean()).isTrue();
    call(author, delete(one(id))).andExpect(status().isNoContent());
    assertThat(list(author, postId)).isEmpty();
  }

  @Test
  void out_of_scope_403() throws Exception {
    long author = human(baseDsl);
    long outsider = human(baseDsl);
    long dept = department(baseDsl, "개발팀", null);
    join(baseDsl, dept, author);
    long boardId = board(baseDsl, "부서", "DEPARTMENT", dept);
    admin(baseDsl, boardId, human(baseDsl));
    long postId = insertPost(boardId, author);
    long id = comment(author, postId, "원문").get("id").asLong();

    call(outsider, get(comments(postId))).andExpect(status().isForbidden());
    call(outsider, post(comments(postId)), text("댓글")).andExpect(status().isForbidden());
    call(outsider, put(one(id)), text("수정")).andExpect(status().isForbidden());
    call(outsider, delete(one(id))).andExpect(status().isForbidden());

    // 댓글이 꺼져 있어도 범위 밖에는 409 가 아니라 403 이다.
    baseDsl.update(BOARD).set(BOARD.COMMENTS_ENABLED, false).where(BOARD.ID.eq(boardId)).execute();
    call(outsider, post(comments(postId)), text("댓글")).andExpect(status().isForbidden());

    // 글쓴이라도 범위에서 빠지면 고치기·지우기를 못 한다.
    baseDsl
        .deleteFrom(USER_GROUP_MEMBER)
        .where(USER_GROUP_MEMBER.GROUP_ID.eq(dept))
        .and(USER_GROUP_MEMBER.TARGET_ID.eq(author))
        .execute();
    call(author, put(one(id)), text("수정")).andExpect(status().isForbidden());
    call(author, delete(one(id))).andExpect(status().isForbidden());
  }

  @Test
  void missing_post_or_comment_404() throws Exception {
    long user = human(baseDsl);

    assertThat(message(call(user, get(comments(999_999L))), 404)).contains("글을 찾을 수 없습니다");
    assertThat(message(call(user, post(comments(999_999L)), text("댓글")), 404))
        .contains("글을 찾을 수 없습니다");
    assertThat(message(call(user, put(one(999_999L)), text("댓글")), 404)).contains("댓글을 찾을 수 없습니다");
    assertThat(message(call(user, delete(one(999_999L))), 404)).contains("댓글을 찾을 수 없습니다");
  }

  /* ───────── 데이터 ───────── */

  private long companyBoard() {
    long id = board(baseDsl, "공지", "COMPANY", null);
    admin(baseDsl, id, human(baseDsl));
    return id;
  }

  private long insertPost(long boardId, long authorId) {
    return baseDsl
        .insertInto(BOARD_POST)
        .set(BOARD_POST.BOARD_ID, boardId)
        .set(BOARD_POST.POST_NO, 1)
        .set(BOARD_POST.TITLE, "글")
        .set(BOARD_POST.BODY, "본문")
        .set(BOARD_POST.AUTHOR_ID, authorId)
        .returning(BOARD_POST.ID)
        .fetchOne()
        .getId();
  }

  private void createdAt(long commentId, String at) {
    baseDsl
        .update(BOARD_COMMENT)
        .set(BOARD_COMMENT.CREATED_AT, OffsetDateTime.parse(at))
        .where(BOARD_COMMENT.ID.eq(commentId))
        .execute();
  }

  private void updatedAt(long commentId, String at) {
    baseDsl
        .update(BOARD_COMMENT)
        .set(BOARD_COMMENT.UPDATED_AT, OffsetDateTime.parse(at))
        .where(BOARD_COMMENT.ID.eq(commentId))
        .execute();
  }

  private void postUpdatedAt(long postId, String at) {
    baseDsl
        .update(BOARD_POST)
        .set(BOARD_POST.UPDATED_AT, OffsetDateTime.parse(at))
        .where(BOARD_POST.ID.eq(postId))
        .execute();
  }

  /** 댓글은 글의 버전·수정 시각·「수정됨」을 바꾸지 않는다. */
  private void assertPostUntouched(long userId, long postId) throws Exception {
    JsonNode detail = body(call(userId, get("/api/v1/board-posts/" + postId)), 200);
    assertThat(detail.get("version").asLong()).isZero();
    assertThat(detail.get("edited").asBoolean()).isFalse();
    assertThat(time(detail, "updatedAt")).isEqualTo(OffsetDateTime.parse(PAST));
  }

  /* ───────── 요청 ───────── */

  private static String comments(long postId) {
    return "/api/v1/board-posts/" + postId + "/comments";
  }

  private static String one(long commentId) {
    return "/api/v1/board-comments/" + commentId;
  }

  private static Map<String, Object> text(String body) {
    return Map.of("body", body);
  }

  private static OffsetDateTime time(JsonNode node, String field) {
    return OffsetDateTime.parse(node.get(field).asString());
  }

  private static List<Long> ids(JsonNode list) {
    List<Long> ids = new ArrayList<>();
    list.forEach(row -> ids.add(row.get("id").asLong()));
    return ids;
  }

  private JsonNode comment(long userId, long postId, String text) throws Exception {
    return body(call(userId, post(comments(postId)), text(text)), 201);
  }

  private JsonNode list(long userId, long postId) throws Exception {
    return body(call(userId, get(comments(postId))), 200);
  }

  private int commentCount(long userId, long postId) throws Exception {
    return body(call(userId, get("/api/v1/board-posts/" + postId)), 200)
        .get("commentCount")
        .asInt();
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
            .andReturn()
            .getResponse()
            .getContentAsString());
  }

  /** 오류 응답 본문 전체(문구 단언용). */
  private String message(ResultActions result, int expectedStatus) throws Exception {
    return body(result, expectedStatus).toString();
  }
}
