package com.workplace.search;

import static com.workplace.board.BoardFixtures.admin;
import static com.workplace.board.BoardFixtures.board;
import static com.workplace.board.BoardFixtures.human;
import static com.workplace.board.BoardFixtures.member;
import static com.workplace.jooq.Tables.BOARD_POST;
import static com.workplace.jooq.Tables.USER;
import static org.assertj.core.api.Assertions.assertThat;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import com.workplace.global.security.JwtTokenProvider;
import com.workplace.support.IntegrationTestBase;
import java.nio.charset.StandardCharsets;
import java.text.Normalizer;
import java.time.Instant;
import java.time.LocalDate;
import java.time.OffsetDateTime;
import java.util.ArrayList;
import java.util.List;
import java.util.UUID;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.ResultActions;
import org.springframework.test.web.servlet.request.MockHttpServletRequestBuilder;
import org.springframework.transaction.annotation.Transactional;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.ObjectMapper;

/**
 * 통합 검색의 게시글 검색(WP-3444) — 읽을 수 있는 모든 게시판의 글을 제목·본문·작성자 이름으로 찾고, 작성일 최신순 키셋 커서로 이어 받으며, 본문에만 맞은 글에
 * 평문 발췌를 준다.
 */
@Transactional
class SearchBoardPostsIT extends IntegrationTestBase {

  private static final long TENANT = 1L;

  @Autowired private MockMvc mvc;
  @Autowired private JwtTokenProvider jwt;
  @Autowired private ObjectMapper om;

  private long me;
  private String word;
  private int nextPostNo;

  /** 테스트마다 고유한 검색어를 만든다 — 다른 테스트 데이터와 섞이지 않게. */
  @BeforeEach
  void seed() {
    word = "zq" + UUID.randomUUID().toString().replace("-", "").substring(0, 8);
    me = human(baseDsl);
  }

  @Test
  void finds_posts_across_boards_newest_first() throws Exception {
    long first = companyBoard("공지");
    long second = companyBoard("자유");
    long author = human(baseDsl);
    baseDsl.update(USER).set(USER.NAME, "작성 " + word).where(USER.ID.eq(author)).execute();
    long byTitle = insert(first, "제목 " + word, "본문", me, "2026-03-01T00:00:00Z");
    long byBody = insert(second, "제목", "본문 " + word, me, "2026-03-03T00:00:00Z");
    long byAuthor = insert(first, "제목", "본문", author, "2026-03-02T00:00:00Z");
    long pinnedOld = insert(second, "고정 " + word, "본문", me, "2026-02-01T00:00:00Z");
    baseDsl
        .update(BOARD_POST)
        .set(BOARD_POST.PINNED_UNTIL, LocalDate.parse("2099-01-01"))
        .where(BOARD_POST.ID.eq(pinnedOld))
        .execute();

    JsonNode page = search(word);

    assertThat(ids(page)).containsExactly(byBody, byAuthor, byTitle, pinnedOld);
    JsonNode hit = page.get("items").get(1);
    assertThat(hit.get("boardId").asLong()).isEqualTo(first);
    assertThat(hit.get("boardName").asString()).isEqualTo("공지");
    assertThat(hit.get("title").asString()).isEqualTo("제목");
    assertThat(hit.get("authorName").asString()).isEqualTo("작성 " + word);
    assertThat(hit.get("excerpt").isNull()).isTrue();
    assertThat(Instant.parse(hit.get("createdAt").asString()))
        .isEqualTo(Instant.parse("2026-03-02T00:00:00Z"));
    assertThat(page.get("hasMore").asBoolean()).isFalse();
  }

  @Test
  void hides_unreadable_boards_until_scope_is_granted() throws Exception {
    long open = companyBoard("공지");
    long closed = board(baseDsl, "비밀", "MEMBERS", null);
    admin(baseDsl, closed, human(baseDsl));
    long readable = insert(open, word, "본문", me, "2026-03-01T00:00:00Z");
    long hidden = insert(closed, word, "본문", me, "2026-03-02T00:00:00Z");

    JsonNode before = read(call(request(word).param("size", "1")));
    assertThat(ids(before)).containsExactly(readable);
    assertThat(before.get("hasMore").asBoolean()).isFalse();
    assertThat(before.has("total")).isFalse();

    member(baseDsl, closed, me);

    assertThat(ids(search(word))).containsExactly(hidden, readable);
  }

  @Test
  void escapes_like_wildcards() throws Exception {
    long boardId = companyBoard("공지");
    long percent = insert(boardId, word + " 50%", "본문", me, "2026-03-01T00:00:00Z");
    insert(boardId, word + " 50개", "본문", me, "2026-03-02T00:00:00Z");
    long underscore = insert(boardId, "제목", word + " a_b", me, "2026-03-03T00:00:00Z");
    insert(boardId, "제목", word + " axb", me, "2026-03-04T00:00:00Z");

    assertThat(ids(search(word + " 50%"))).containsExactly(percent);
    assertThat(ids(search(word + " a_b"))).containsExactly(underscore);
  }

  @Test
  void hides_own_board_image_names_and_mention_tokens() throws Exception {
    long a = companyBoard("가");
    long b = companyBoard("나");
    insert(a, "제목", image(word, a), me, "2026-03-01T00:00:00Z");
    insert(b, "제목", image(word, b), me, "2026-03-02T00:00:00Z");

    assertThat(ids(search(word))).isEmpty();

    // 남의 게시판 그림 주소는 화면에 이름이 글자로 보이므로 찾아진다.
    long cross = insert(a, "제목", image(word, b), me, "2026-03-03T00:00:00Z");
    long visible = insert(b, "제목", "글자 " + word, me, "2026-03-04T00:00:00Z");

    assertThat(ids(search(word))).containsExactly(visible, cross);
    List<Long> perBoard = new ArrayList<>();
    for (long boardId : new long[] {a, b}) {
      read(call(get("/api/v1/boards/" + boardId + "/posts").param("q", word)))
          .get("content")
          .forEach(row -> perBoard.add(row.get("id").asLong()));
    }
    assertThat(perBoard).containsExactlyInAnyOrder(visible, cross);

    String digits = "987654321012";
    insert(a, "제목", "<@" + digits + "> " + "안녕", me, "2026-03-05T00:00:00Z");
    assertThat(ids(search(digits))).isEmpty();
  }

  @Test
  void pages_21_as_20_and_1_without_overlap_even_at_same_instant() throws Exception {
    long boardId = companyBoard("공지");
    String at = "2026-05-01T10:00:00.123456Z";
    List<Long> all = new ArrayList<>();
    for (int i = 0; i < 21; i++) {
      all.add(insert(boardId, word + " " + i, "본문", me, at));
    }

    JsonNode first = search(word);
    assertThat(first.get("items")).hasSize(20);
    assertThat(first.get("hasMore").asBoolean()).isTrue();
    JsonNode last = first.get("items").get(19);
    assertThat(Instant.parse(last.get("createdAt").asString())).isEqualTo(Instant.parse(at));

    JsonNode second =
        read(
            call(
                request(word)
                    .param("beforeAt", last.get("createdAt").asString())
                    .param("beforeId", last.get("id").asString())));
    assertThat(second.get("items")).hasSize(1);
    assertThat(second.get("hasMore").asBoolean()).isFalse();

    List<Long> seen = new ArrayList<>(ids(first));
    seen.addAll(ids(second));
    assertThat(seen).doesNotHaveDuplicates().containsExactlyInAnyOrderElementsOf(all);
  }

  @Test
  void body_only_match_gives_plain_excerpt() throws Exception {
    long boardId = companyBoard("공지");
    // 발췌는 맞은 곳 앞 12자부터다 — 검색어를 강조·멘션·링크 가까이 두어 기호가 지워지는지 본다.
    String body = "## 안내\n**담당자**가 <@1> 여름 " + word + " 휴가 중이면 [총무팀](https://x.y)으로";
    insert(boardId, word, body, me, "2026-03-01T00:00:00Z");

    // 제목에 맞으면 발췌가 없다.
    assertThat(search(word).get("items").get(0).get("excerpt").isNull()).isTrue();

    insert(boardId, "제목", body, me, "2026-03-02T00:00:00Z");
    // 흔한 말로 찾으면 다른 테스트가 남긴 글이 먼저 나올 수 있어 고유한 검색어를 쓴다.
    String excerpt = search(word).get("items").get(0).get("excerpt").asString();
    assertThat(excerpt).contains("담당자가", word, "총무팀").doesNotContain("*", "[", "<@", "https");
  }

  @Test
  void link_address_only_match_has_no_excerpt() throws Exception {
    long boardId = companyBoard("공지");
    long id =
        insert(boardId, "제목", "[자료](https://example.com/" + word + ")", me, "2026-03-01T00:00:00Z");

    JsonNode page = search(word);

    assertThat(ids(page)).containsExactly(id);
    assertThat(page.get("items").get(0).get("excerpt").isNull()).isTrue();
  }

  @Test
  void short_query_is_empty() throws Exception {
    insert(companyBoard("공지"), "휴가 안내", "휴가", me, "2026-03-01T00:00:00Z");

    // 분해형(NFD) 한 글자는 코드 단위로는 둘이지만 합성형으로 세어 빈 결과다.
    String decomposed = Normalizer.normalize("휴", Normalizer.Form.NFD);
    assertThat(decomposed).hasSizeGreaterThan(1);

    for (String q : new String[] {"휴", " 휴 ", "", decomposed}) {
      JsonNode page = search(q);
      assertThat(page.get("items")).as(q).isEmpty();
      assertThat(page.get("hasMore").asBoolean()).as(q).isFalse();
    }
  }

  @Test
  void size_out_of_range_is_400() throws Exception {
    for (String size : new String[] {"0", "51"}) {
      call(request(word).param("size", size)).andExpect(status().isBadRequest());
    }
  }

  private long companyBoard(String name) {
    long id = board(baseDsl, name, "COMPANY", null);
    admin(baseDsl, id, human(baseDsl));
    return id;
  }

  private static String image(String name, long boardId) {
    return "![" + name + "](/api/v1/boards/" + boardId + "/images/1)";
  }

  /** 글 한 행을 직접 넣는다 — 작성 시각을 정해 순서를 확인한다. */
  private long insert(long boardId, String title, String body, long authorId, String createdAt) {
    return baseDsl
        .insertInto(BOARD_POST)
        .set(BOARD_POST.BOARD_ID, boardId)
        .set(BOARD_POST.POST_NO, ++nextPostNo)
        .set(BOARD_POST.TITLE, title)
        .set(BOARD_POST.BODY, body)
        .set(BOARD_POST.AUTHOR_ID, authorId)
        .set(BOARD_POST.CREATED_AT, OffsetDateTime.parse(createdAt))
        .returning(BOARD_POST.ID)
        .fetchOne()
        .getId();
  }

  private static List<Long> ids(JsonNode page) {
    List<Long> ids = new ArrayList<>();
    page.get("items").forEach(row -> ids.add(row.get("id").asLong()));
    return ids;
  }

  private static MockHttpServletRequestBuilder request(String q) {
    return get("/api/v1/search/board-posts").param("q", q);
  }

  private JsonNode search(String q) throws Exception {
    return read(call(request(q)));
  }

  private JsonNode read(ResultActions r) throws Exception {
    r.andExpect(status().isOk());
    return om.readTree(r.andReturn().getResponse().getContentAsString(StandardCharsets.UTF_8));
  }

  private ResultActions call(MockHttpServletRequestBuilder req) throws Exception {
    return mvc.perform(
        req.header("Authorization", "Bearer " + jwt.generateAccessToken(me, "u-" + me, TENANT)));
  }
}
