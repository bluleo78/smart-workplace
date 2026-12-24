package com.workplace.board;

import static com.workplace.board.BoardFixtures.admin;
import static com.workplace.board.BoardFixtures.board;
import static com.workplace.board.BoardFixtures.department;
import static com.workplace.board.BoardFixtures.human;
import static com.workplace.board.BoardFixtures.join;
import static com.workplace.board.BoardFixtures.manager;
import static com.workplace.board.BoardFixtures.member;
import static com.workplace.jooq.Tables.BOARD;
import static com.workplace.jooq.Tables.BOARD_BOOKMARK;
import static com.workplace.jooq.Tables.BOARD_POST;
import static com.workplace.jooq.Tables.USER;
import static com.workplace.jooq.Tables.USER_GROUP_MEMBER;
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
import java.time.OffsetDateTime;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.Future;
import java.util.concurrent.TimeUnit;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.http.MediaType;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.ResultActions;
import org.springframework.test.web.servlet.request.MockHttpServletRequestBuilder;
import org.springframework.transaction.annotation.Propagation;
import org.springframework.transaction.annotation.Transactional;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.ObjectMapper;

/** 게시글 목록·검색·최근·북마크·조회·수정 충돌·멘션 후보 API(WP-3158)를 실제 보안 체인·DB·RLS 로 확인한다. */
@Transactional
class BoardPostApiTest extends IntegrationTestBase {

  private static final long TENANT = 1L;

  @Autowired private MockMvc mockMvc;
  @Autowired private JwtTokenProvider jwtTokenProvider;
  @Autowired private ObjectMapper objectMapper;

  @Test
  void list_pages_of_20_newest_number_first_with_total() throws Exception {
    long user = human(baseDsl);
    long boardId = companyBoard("공지");
    for (int i = 1; i <= 22; i++) {
      write(user, boardId, "글 " + i, "본문");
    }

    JsonNode first = body(call(user, get(posts(boardId))), 200);
    JsonNode second = body(call(user, get(posts(boardId)).param("page", "1")), 200);

    assertThat(first.get("size").asInt()).isEqualTo(20);
    assertThat(first.get("totalElements").asLong()).isEqualTo(22);
    assertThat(first.get("totalPages").asInt()).isEqualTo(2);
    assertThat(first.get("content")).hasSize(20);
    assertThat(first.get("content").get(0).get("postNo").asInt()).isEqualTo(22);
    assertThat(second.get("content")).hasSize(2);
    assertThat(second.get("content").get(1).get("postNo").asInt()).isEqualTo(1);
    JsonNode row = first.get("content").get(0);
    assertThat(row.get("boardName").asString()).isEqualTo("공지");
    assertThat(row.get("author").get("userId").asLong()).isEqualTo(user);
    assertThat(row.get("commentCount").asInt()).isZero();
    assertThat(row.get("hasAttachment").asBoolean()).isFalse();
    assertThat(row.get("bookmarked").asBoolean()).isFalse();
  }

  @Test
  void size_over_50_is_capped() throws Exception {
    long user = human(baseDsl);
    long boardId = companyBoard("공지");
    for (int i = 1; i <= 51; i++) {
      insertPost(boardId, i, user);
    }

    JsonNode page = body(call(user, get(posts(boardId)).param("size", "500")), 200);

    assertThat(page.get("size").asInt()).isEqualTo(50);
    assertThat(page.get("content")).hasSize(50);
    assertThat(page.get("totalPages").asInt()).isEqualTo(2);
  }

  @Test
  void search_matches_title_body_author() throws Exception {
    long user = human(baseDsl);
    long writer = human(baseDsl);
    rename(writer, "홍길동검색");
    long boardId = companyBoard("공지");
    long byTitle = write(user, boardId, "Budget 안내", "본문");
    long byBody = write(user, boardId, "안내", "올해 BUDGET 계획");
    long byAuthor = write(writer, boardId, "회식", "본문");
    write(user, boardId, "무관", "무관");

    assertThat(ids(search(user, boardId, "budget"))).containsExactly(byBody, byTitle);
    assertThat(ids(search(user, boardId, "길동검"))).containsExactly(byAuthor);
    assertThat(search(user, boardId, "  ").get("totalElements").asLong()).isEqualTo(4);
  }

  /** 그림 주소·이름과 멘션 토큰은 화면에 글자로 보이지 않으므로 걸리지 않고, 그 둘레의 글은 그대로 걸린다. */
  @Test
  void search_ignores_image_markdown_and_mention_tokens() throws Exception {
    long user = human(baseDsl);
    long boardId = companyBoard("공지");
    long id =
        write(
            user,
            boardId,
            "안내",
            "앞글<@987654>뒷글\n![표그림.png](/api/v1/boards/"
                + boardId
                + "/images/76543)\n"
                + "![외부표](https://cdn.example.com/a.png)\n![남의그림](/api/v1/boards/999999999/images/1)\n"
                + "[링크](/images)");

    for (String hidden :
        new String[] {"987654", "<@", "표그림", "76543", "외부표", "cdn.example", "앞글뒷글"}) {
      assertThat(ids(search(user, boardId, hidden))).as(hidden).isEmpty();
    }
    for (String visible : new String[] {"앞글", "뒷글", "링크", "남의그림"}) {
      assertThat(ids(search(user, boardId, visible))).as(visible).containsExactly(id);
    }
  }

  @Test
  void search_escapes_like_wildcards() throws Exception {
    long user = human(baseDsl);
    long boardId = companyBoard("공지");
    long percent = write(user, boardId, "할인 50% 안내", "본문");
    write(user, boardId, "할인 500원 안내", "본문");
    long underscore = write(user, boardId, "파일 a_b", "본문");
    write(user, boardId, "파일 axb", "본문");

    assertThat(ids(search(user, boardId, "50%"))).containsExactly(percent);
    assertThat(ids(search(user, boardId, "a_b"))).containsExactly(underscore);
  }

  @Test
  @Transactional(propagation = Propagation.NOT_SUPPORTED)
  void concurrent_creates_get_distinct_numbers() throws Exception {
    long[] seeded =
        callInTenant(
            TENANT,
            () -> {
              long user = human(baseDsl);
              long id = board(baseDsl, "동시", "COMPANY", null);
              admin(baseDsl, id, user);
              return new long[] {user, id};
            });
    long user = seeded[0];
    long boardId = seeded[1];
    ExecutorService pool = Executors.newFixedThreadPool(2);
    try {
      CountDownLatch start = new CountDownLatch(1);
      List<Future<List<Integer>>> results = new ArrayList<>();
      for (int t = 0; t < 2; t++) {
        results.add(
            pool.submit(
                () -> {
                  start.await();
                  List<Integer> numbers = new ArrayList<>();
                  for (int i = 0; i < 5; i++) {
                    JsonNode created =
                        body(call(user, post(posts(boardId)), request("글", "본문")), 201);
                    numbers.add(created.get("postNo").asInt());
                  }
                  return numbers;
                }));
      }
      start.countDown();
      List<Integer> all = new ArrayList<>();
      for (Future<List<Integer>> result : results) {
        all.addAll(result.get(60, TimeUnit.SECONDS));
      }

      assertThat(all).containsExactlyInAnyOrder(1, 2, 3, 4, 5, 6, 7, 8, 9, 10);
    } finally {
      pool.shutdownNow();
      cleanupInTenant(
          TENANT,
          () -> {
            baseDsl.deleteFrom(BOARD).where(BOARD.ID.eq(boardId)).execute();
            baseDsl.deleteFrom(USER).where(USER.ID.eq(user)).execute();
          });
    }
  }

  @Test
  void post_create_after_scope_loss_returns_403() throws Exception {
    long user = human(baseDsl);
    long dept = department(baseDsl, "개발부", null);
    join(baseDsl, dept, user);
    long boardId = board(baseDsl, "부서", "DEPARTMENT", dept);
    admin(baseDsl, boardId, human(baseDsl));
    write(user, boardId, "전", "본문");

    leave(dept, user);

    call(user, post(posts(boardId)), request("후", "본문")).andExpect(status().isForbidden());
  }

  @Test
  void admins_only_board_rejects_member_post() throws Exception {
    long member = human(baseDsl);
    long boardAdmin = human(baseDsl);
    long boardId = board(baseDsl, "공지", "COMPANY", null);
    admin(baseDsl, boardId, boardAdmin);
    baseDsl.update(BOARD).set(BOARD.WRITE_POLICY, "ADMINS").where(BOARD.ID.eq(boardId)).execute();

    call(member, post(posts(boardId)), request("제목", "본문")).andExpect(status().isForbidden());
    call(boardAdmin, post(posts(boardId)), request("제목", "본문")).andExpect(status().isCreated());
    call(member, post(posts(999_999_999L)), request("제목", "본문")).andExpect(status().isNotFound());
  }

  @Test
  void author_and_board_admin_edit_others_403() throws Exception {
    long author = human(baseDsl);
    long boardAdmin = human(baseDsl);
    long other = human(baseDsl);
    long boardId = board(baseDsl, "공지", "COMPANY", null);
    admin(baseDsl, boardId, boardAdmin);
    long id = write(author, boardId, "원본", "본문");

    assertThat(detail(other, id).get("canEdit").asBoolean()).isFalse();
    assertThat(detail(author, id).get("canEdit").asBoolean()).isTrue();
    call(other, put(one(id)), edit("남", "본문", 0)).andExpect(status().isForbidden());
    call(other, delete(one(id))).andExpect(status().isForbidden());

    JsonNode mine = body(call(author, put(one(id)), edit("내 수정", "새 본문", 0)), 200);
    assertThat(mine.get("title").asString()).isEqualTo("내 수정");
    assertThat(mine.get("body").asString()).isEqualTo("새 본문");
    assertThat(mine.get("version").asLong()).isEqualTo(1);
    assertThat(mine.get("edited").asBoolean()).isTrue();
    call(boardAdmin, put(one(id)), edit("관리자 수정", "본문", 1)).andExpect(status().isOk());

    call(author, delete(one(id))).andExpect(status().isNoContent());
    call(author, get(one(id))).andExpect(status().isNotFound());
    call(author, put(one(id)), edit("없음", "본문", 2)).andExpect(status().isNotFound());
  }

  @Test
  void stale_version_returns_409_BOARD_POST_CONFLICT() throws Exception {
    long author = human(baseDsl);
    long boardId = companyBoard("공지");
    long id = write(author, boardId, "원본", "본문");
    call(author, put(one(id)), edit("첫 수정", "본문", 0)).andExpect(status().isOk());

    JsonNode error = body(call(author, put(one(id)), edit("늦은 수정", "본문", 0)), 409);

    assertThat(error.get("errors").get("code").asString()).isEqualTo("BOARD_POST_CONFLICT");
    assertThat(detail(author, id).get("title").asString()).isEqualTo("첫 수정");
    // 버전 없이 고치면 덮어쓰기가 되므로 거절한다.
    call(author, put(one(id)), request("버전 없음", "본문")).andExpect(status().isBadRequest());
  }

  @Test
  void body_is_limited_to_1_000_000_characters() throws Exception {
    long author = human(baseDsl);
    long boardId = companyBoard("공지");
    String max = "a".repeat(1_000_000);
    String tooLong = max + "a";

    // 상한까지는 만들기·고치기 모두 저장된다.
    long id = write(author, boardId, "긴 글", max);
    assertThat(detail(author, id).get("body").asString()).hasSize(1_000_000);
    call(author, put(one(id)), edit("긴 글", max, 0)).andExpect(status().isOk());

    JsonNode created = body(call(author, post(posts(boardId)), request("넘침", tooLong)), 400);
    assertThat(created.toString()).contains("글 본문은 1,000,000자까지 입력할 수 있습니다");
    call(author, put(one(id)), edit("넘침", tooLong, 1)).andExpect(status().isBadRequest());
  }

  @Test
  void view_counts_without_touching_version_or_updated_at() throws Exception {
    long user = human(baseDsl);
    long boardId = companyBoard("공지");
    long id = write(user, boardId, "글", "본문");
    // 테스트 트랜잭션 안에서는 now() 가 같아, 옛 시각을 심어야 updated_at 을 건드리는 잘못이 드러난다.
    OffsetDateTime before = OffsetDateTime.parse("2026-01-01T00:00:00Z");
    baseDsl
        .update(BOARD_POST)
        .set(BOARD_POST.UPDATED_AT, before)
        .where(BOARD_POST.ID.eq(id))
        .execute();

    call(user, post(one(id) + "/view")).andExpect(status().isNoContent());
    call(user, post(one(id) + "/view")).andExpect(status().isNoContent());

    var row = baseDsl.selectFrom(BOARD_POST).where(BOARD_POST.ID.eq(id)).fetchSingle();
    assertThat(row.getViewCount()).isEqualTo(2);
    assertThat(row.getVersion()).isZero();
    assertThat(row.getUpdatedAt().toInstant()).isEqualTo(before.toInstant());
  }

  @Test
  void get_does_not_change_view_count() throws Exception {
    long user = human(baseDsl);
    long boardId = companyBoard("공지");
    String mention = "<@" + user + ">";
    // 실제로 있지만 이 워크스페이스 구성원이 아닌 사용자 — 없는 id 는 거르지 않아도 빠지므로 확인이 안 된다.
    long outsider = TestFixtures.createHuman(baseDsl);
    long id = write(user, boardId, "글", "안녕 " + mention + " <@" + outsider + ">");

    detail(user, id);
    JsonNode detail = detail(user, id);

    assertThat(detail.get("viewCount").asInt()).isZero();
    assertThat(detail.get("attachments")).isEmpty();
    assertThat(detail.get("commentsEnabled").asBoolean()).isTrue();
    assertThat(detail.get("board").get("id").asLong()).isEqualTo(boardId);
    assertThat(detail.get("board").get("name").asString()).isEqualTo("공지");
    assertThat(detail.get("board").get("scope").asString()).isEqualTo("COMPANY");
    // 멘션은 이 워크스페이스에 있는 사람만 싣는다.
    assertThat(detail.get("mentions")).hasSize(1);
    assertThat(detail.get("mentions").get(0).get("id").asLong()).isEqualTo(user);
  }

  @Test
  void recent_merges_only_readable_boards() throws Exception {
    long user = human(baseDsl);
    long first = companyBoard("첫째");
    long second = companyBoard("둘째");
    long hidden = board(baseDsl, "지정", "MEMBERS", null);
    admin(baseDsl, hidden, human(baseDsl));
    long older = insertPost(first, 1, user);
    long newer = insertPost(second, 1, user);
    long oldest = insertPost(first, 2, user);
    long secret = insertPost(hidden, 1, user);
    createdAt(older, "2030-01-02T00:00:00Z");
    createdAt(newer, "2030-01-03T00:00:00Z");
    createdAt(oldest, "2030-01-01T00:00:00Z");
    createdAt(secret, "2030-01-04T00:00:00Z");

    JsonNode page = body(call(user, get("/api/v1/board-posts/recent")), 200);

    assertThat(ids(page))
        .containsSubsequence(newer, older, oldest)
        .doesNotContain(Long.valueOf(secret));
    assertThat(page.get("content").get(0).get("boardName").asString()).isEqualTo("둘째");
  }

  @Test
  void bookmarks_hide_posts_out_of_scope() throws Exception {
    long user = human(baseDsl);
    long dept = department(baseDsl, "개발부", null);
    join(baseDsl, dept, user);
    long deptBoard = board(baseDsl, "부서", "DEPARTMENT", dept);
    admin(baseDsl, deptBoard, human(baseDsl));
    long company = companyBoard("공지");
    long inDept = write(user, deptBoard, "부서 글", "본문");
    long kept = write(user, company, "전사 글", "본문");
    call(user, put(one(kept) + "/bookmark")).andExpect(status().isNoContent());
    call(user, put(one(inDept) + "/bookmark")).andExpect(status().isNoContent());
    // 담은 때 내림차순 — 글 id 순서와 어긋나게 심는다.
    bookmarkedAt(kept, "2030-01-01T00:00:00Z");
    bookmarkedAt(inDept, "2030-01-02T00:00:00Z");

    assertThat(ids(bookmarks(user))).containsExactly(inDept, kept);

    leave(dept, user);

    JsonNode after = bookmarks(user);
    assertThat(ids(after)).containsExactly(kept);
    assertThat(after.get("totalElements").asLong()).isEqualTo(1);
    call(user, put(one(inDept) + "/bookmark")).andExpect(status().isForbidden());
    call(user, delete(one(inDept) + "/bookmark")).andExpect(status().isForbidden());
    call(user, get(one(inDept))).andExpect(status().isForbidden());
    call(user, post(one(inDept) + "/view")).andExpect(status().isForbidden());
  }

  @Test
  void bookmark_is_idempotent() throws Exception {
    long user = human(baseDsl);
    long boardId = companyBoard("공지");
    long id = write(user, boardId, "글", "본문");
    String url = one(id) + "/bookmark";

    call(user, put(url)).andExpect(status().isNoContent());
    call(user, put(url)).andExpect(status().isNoContent());
    assertThat(ids(bookmarks(user))).containsExactly(id);
    assertThat(detail(user, id).get("bookmarked").asBoolean()).isTrue();

    call(user, delete(url)).andExpect(status().isNoContent());
    call(user, delete(url)).andExpect(status().isNoContent());
    assertThat(ids(bookmarks(user))).isEmpty();
    call(user, put("/api/v1/board-posts/999999999/bookmark")).andExpect(status().isNotFound());
  }

  @Test
  void deleted_author_shows_unknown() throws Exception {
    long user = human(baseDsl);
    long boardId = companyBoard("공지");
    long id = write(user, boardId, "글", "본문");
    // 사용자 삭제 때 FK 가 하는 일(SET NULL).
    baseDsl.update(BOARD_POST).setNull(BOARD_POST.AUTHOR_ID).where(BOARD_POST.ID.eq(id)).execute();

    JsonNode row = body(call(user, get(posts(boardId))), 200).get("content").get(0);
    JsonNode detail = detail(user, id);

    for (JsonNode author : List.of(row.get("author"), detail.get("author"))) {
      assertThat(author.get("userId").isNull()).isTrue();
      assertThat(author.get("name").asString()).isEqualTo("알 수 없음");
    }
    assertThat(detail.get("canEdit").asBoolean()).isFalse();
  }

  @Test
  void mention_candidates_are_active_humans_in_scope_and_board_admins() throws Exception {
    long second = human(baseDsl);
    rename(second, "나후보");
    long first = human(baseDsl);
    rename(first, "가후보");
    long suspended = human(baseDsl);
    TestFixtures.suspendMember(baseDsl, suspended, TENANT);
    long agent = createAgentUserWithMembership("board-ai");
    // 범위 밖이어도 게시판 관리자는 글을 읽고 알림을 받으므로 후보다. board:manage 만 있는 사람은 아니다.
    long outsideAdmin = human(baseDsl);
    rename(outsideAdmin, "다후보");
    manager(baseDsl);
    long boardId = board(baseDsl, "지정", "MEMBERS", null);
    admin(baseDsl, boardId, outsideAdmin);
    for (long userId : new long[] {second, first, suspended, agent}) {
      member(baseDsl, boardId, userId);
    }
    String url = "/api/v1/boards/" + boardId + "/mention-candidates";

    JsonNode candidates = body(call(first, get(url)), 200);

    assertThat(candidates).hasSize(3);
    assertThat(candidates.get(0).get("userId").asLong()).isEqualTo(first);
    assertThat(candidates.get(0).get("name").asString()).isEqualTo("가후보");
    assertThat(candidates.get(0).get("username").asString()).isNotBlank();
    assertThat(candidates.get(0).get("kind").asString()).isEqualTo("HUMAN");
    assertThat(candidates.get(1).get("userId").asLong()).isEqualTo(second);
    assertThat(candidates.get(2).get("userId").asLong()).isEqualTo(outsideAdmin);
    // 글을 쓸 수 없는 사람에게는 후보를 주지 않는다.
    call(human(baseDsl), get(url)).andExpect(status().isForbidden());
  }

  @Test
  void mention_candidates_403_for_in_scope_member_on_admins_only_board() throws Exception {
    long member = human(baseDsl);
    long boardId = companyBoard("공지");
    baseDsl.update(BOARD).set(BOARD.WRITE_POLICY, "ADMINS").where(BOARD.ID.eq(boardId)).execute();

    call(member, get("/api/v1/boards/" + boardId + "/mention-candidates"))
        .andExpect(status().isForbidden());
  }

  @Test
  void author_out_of_scope_cannot_edit_or_delete() throws Exception {
    long author = human(baseDsl);
    long dept = department(baseDsl, "개발부", null);
    join(baseDsl, dept, author);
    long boardId = board(baseDsl, "부서", "DEPARTMENT", dept);
    admin(baseDsl, boardId, human(baseDsl));
    long id = write(author, boardId, "글", "본문");

    leave(dept, author);

    call(author, put(one(id)), edit("수정", "본문", 0)).andExpect(status().isForbidden());
    call(author, delete(one(id))).andExpect(status().isForbidden());
  }

  @Test
  void board_admin_deletes_others_post() throws Exception {
    long author = human(baseDsl);
    long boardAdmin = human(baseDsl);
    long boardId = board(baseDsl, "공지", "COMPANY", null);
    admin(baseDsl, boardId, boardAdmin);
    long id = write(author, boardId, "글", "본문");

    call(boardAdmin, delete(one(id))).andExpect(status().isNoContent());

    call(author, get(one(id))).andExpect(status().isNotFound());
  }

  /* ───────── 목록 요약·표지(WP-3168) ───────── */

  @Test
  void list_row_has_plain_summary_and_first_image_as_cover() throws Exception {
    long user = human(baseDsl);
    long boardId = companyBoard("공지");
    String image = "/api/v1/boards/" + boardId + "/images/7";
    write(
        user,
        boardId,
        "그림 글",
        "## 안내\n\n> **중요** [문서](https://example.com/doc) 확인 <@"
            + user
            + ">\n\n![설명]("
            + image
            + ")\n\n- [x] 끝\n![둘째](https://example.com/b.png)");

    JsonNode row = firstRow(user, boardId);

    assertThat(row.get("summary").asString()).isEqualTo("안내 중요 문서 확인 끝");
    assertThat(row.get("coverImageUrl").asString()).isEqualTo(image);
  }

  @Test
  void image_only_or_empty_body_gives_blank_summary() throws Exception {
    long user = human(baseDsl);
    long boardId = companyBoard("공지");
    write(user, boardId, "그림만", "![](https://example.com/a_(1).png \"제목\")");

    JsonNode row = firstRow(user, boardId);

    assertThat(row.get("summary").asString()).isEmpty();
    assertThat(row.get("coverImageUrl").asString()).isEqualTo("https://example.com/a_(1).png");
  }

  @Test
  void body_without_image_has_no_cover() throws Exception {
    long user = human(baseDsl);
    long boardId = companyBoard("공지");
    write(user, boardId, "글", "본문만 있습니다");

    JsonNode row = firstRow(user, boardId);

    assertThat(row.get("summary").asString()).isEqualTo("본문만 있습니다");
    assertThat(row.hasNonNull("coverImageUrl")).isFalse();
  }

  @Test
  void image_syntax_inside_code_is_not_a_cover() throws Exception {
    long user = human(baseDsl);
    long boardId = companyBoard("공지");
    write(
        user,
        boardId,
        "코드",
        "`![a](https://example.com/inline.png)`\n\n````md\n```\n![b](https://example.com/fence.png)\n"
            + "```\n````\n\n![c](https://example.com/real.png)");
    write(user, boardId, "닫지 않은 코드", "~~~\n![d](https://example.com/open.png)");

    JsonNode rows = body(call(user, get(posts(boardId))), 200).get("content");

    assertThat(rows.get(0).hasNonNull("coverImageUrl")).isFalse();
    assertThat(rows.get(1).get("coverImageUrl").asString())
        .isEqualTo("https://example.com/real.png");
  }

  @Test
  void cover_skips_images_the_screen_would_not_draw() throws Exception {
    long user = human(baseDsl);
    long boardId = companyBoard("공지");
    String mine = "/api/v1/boards/" + boardId + "/images/3";
    write(
        user,
        boardId,
        "글",
        "![a](http://example.com/a.png) ![b](/api/v1/boards/999999/images/1) ![c](/api/v1/users/me)"
            + " [![d]("
            + mine
            + ")](https://example.com)");

    JsonNode row = firstRow(user, boardId);

    assertThat(row.get("coverImageUrl").asString()).isEqualTo(mine);
    assertThat(row.get("summary").asString()).isEmpty();
  }

  @Test
  void long_body_is_summarised_to_120_chars_and_only_its_head_is_read() throws Exception {
    long user = human(baseDsl);
    long boardId = companyBoard("공지");
    write(user, boardId, "긴 글", "가".repeat(10_000) + "\n![a](https://example.com/late.png)");
    // 4000자 경계에서 잘린 그림 문법은 요약에 남지 않고 표지도 되지 않는다.
    write(user, boardId, "경계", "![a](https://example.com/" + "x".repeat(5_000) + ".png)");

    JsonNode rows = body(call(user, get(posts(boardId))), 200).get("content");

    assertThat(rows.get(0).get("summary").asString()).isEmpty();
    assertThat(rows.get(0).hasNonNull("coverImageUrl")).isFalse();
    assertThat(rows.get(1).get("summary").asString()).isEqualTo("가".repeat(120));
    assertThat(rows.get(1).hasNonNull("coverImageUrl")).isFalse();
  }

  @Test
  void recent_with_q_searches_readable_boards_and_counts_only_them() throws Exception {
    long user = human(baseDsl);
    long writer = human(baseDsl);
    long open = companyBoard("공지");
    long closed = board(baseDsl, "비밀", "MEMBERS", null);
    admin(baseDsl, closed, human(baseDsl));
    member(baseDsl, closed, writer);
    long found = write(writer, open, "zqrecent 제목", "본문");
    write(writer, open, "다른 글", "본문");
    write(writer, closed, "zqrecent 비밀", "본문");

    JsonNode searched = body(call(user, get(RECENT).param("q", "zqrecent")), 200);
    JsonNode blank = body(call(user, get(RECENT).param("q", " ")), 200);
    JsonNode all = body(call(user, get(RECENT)), 200);

    assertThat(ids(searched)).containsExactly(found);
    assertThat(searched.get("totalElements").asLong()).isEqualTo(1);
    assertThat(blank.get("totalElements").asLong()).isEqualTo(all.get("totalElements").asLong());
    assertThat(ids(blank)).isEqualTo(ids(all));
  }

  /* ───────── 심기 ───────── */

  /** 활성 관리자가 따로 있는 전사 게시판 — 접근 판정이 관리자 없음 규칙에 가려지지 않게. */
  private long companyBoard(String name) {
    long id = board(baseDsl, name, "COMPANY", null);
    admin(baseDsl, id, human(baseDsl));
    return id;
  }

  private long insertPost(long boardId, int postNo, long authorId) {
    return baseDsl
        .insertInto(BOARD_POST)
        .set(BOARD_POST.BOARD_ID, boardId)
        .set(BOARD_POST.POST_NO, postNo)
        .set(BOARD_POST.TITLE, "글 " + postNo)
        .set(BOARD_POST.BODY, "본문")
        .set(BOARD_POST.AUTHOR_ID, authorId)
        .returning(BOARD_POST.ID)
        .fetchOne()
        .getId();
  }

  private void createdAt(long postId, String at) {
    baseDsl
        .update(BOARD_POST)
        .set(BOARD_POST.CREATED_AT, OffsetDateTime.parse(at))
        .where(BOARD_POST.ID.eq(postId))
        .execute();
  }

  private void bookmarkedAt(long postId, String at) {
    baseDsl
        .update(BOARD_BOOKMARK)
        .set(BOARD_BOOKMARK.CREATED_AT, OffsetDateTime.parse(at))
        .where(BOARD_BOOKMARK.POST_ID.eq(postId))
        .execute();
  }

  private void rename(long userId, String name) {
    baseDsl.update(USER).set(USER.NAME, name).where(USER.ID.eq(userId)).execute();
  }

  /** 부서에서 뺀다. */
  private void leave(long groupId, long userId) {
    baseDsl
        .deleteFrom(USER_GROUP_MEMBER)
        .where(USER_GROUP_MEMBER.GROUP_ID.eq(groupId))
        .and(USER_GROUP_MEMBER.TARGET_ID.eq(userId))
        .execute();
  }

  /* ───────── 요청 ───────── */

  private static final String RECENT = "/api/v1/board-posts/recent";

  private static String posts(long boardId) {
    return "/api/v1/boards/" + boardId + "/posts";
  }

  private static String one(long postId) {
    return "/api/v1/board-posts/" + postId;
  }

  private static Map<String, Object> request(String title, String text) {
    Map<String, Object> body = new LinkedHashMap<>();
    body.put("title", title);
    body.put("body", text);
    return body;
  }

  private static Map<String, Object> edit(String title, String text, long version) {
    Map<String, Object> body = request(title, text);
    body.put("version", version);
    return body;
  }

  /** 글을 쓰고 id 를 돌려준다. */
  private long write(long userId, long boardId, String title, String text) throws Exception {
    return body(call(userId, post(posts(boardId)), request(title, text)), 201).get("id").asLong();
  }

  private JsonNode detail(long userId, long postId) throws Exception {
    return body(call(userId, get(one(postId))), 200);
  }

  private JsonNode search(long userId, long boardId, String q) throws Exception {
    return body(call(userId, get(posts(boardId)).param("q", q)), 200);
  }

  private JsonNode firstRow(long userId, long boardId) throws Exception {
    return body(call(userId, get(posts(boardId))), 200).get("content").get(0);
  }

  private JsonNode bookmarks(long userId) throws Exception {
    return body(call(userId, get("/api/v1/board-posts/bookmarks")), 200);
  }

  private static List<Long> ids(JsonNode page) {
    List<Long> ids = new ArrayList<>();
    page.get("content").forEach(row -> ids.add(row.get("id").asLong()));
    return ids;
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
            .getContentAsString());
  }
}
