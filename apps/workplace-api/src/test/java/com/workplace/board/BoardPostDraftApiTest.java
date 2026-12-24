package com.workplace.board;

import static com.workplace.board.BoardFixtures.admin;
import static com.workplace.board.BoardFixtures.board;
import static com.workplace.board.BoardFixtures.human;
import static com.workplace.board.BoardFixtures.manager;
import static com.workplace.board.BoardFixtures.member;
import static com.workplace.jooq.Tables.BOARD;
import static com.workplace.jooq.Tables.BOARD_MEMBER;
import static com.workplace.jooq.Tables.BOARD_POST;
import static com.workplace.jooq.Tables.BOARD_POST_DRAFT;
import static com.workplace.jooq.Tables.USER;
import static org.assertj.core.api.Assertions.assertThat;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.delete;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.put;

import com.workplace.board.dto.SavePostRequest;
import com.workplace.board.exception.BoardDraftGoneException;
import com.workplace.board.outbound.BoardPostDraftCreatedEvent;
import com.workplace.board.service.BoardPostService;
import com.workplace.global.security.JwtTokenProvider;
import com.workplace.global.util.MentionParser;
import com.workplace.support.IntegrationTestBase;
import com.workplace.support.RowLockWaits;
import com.workplace.support.TestFixtures;
import java.time.LocalDate;
import java.time.ZoneId;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.http.MediaType;
import org.springframework.test.context.event.ApplicationEvents;
import org.springframework.test.context.event.RecordApplicationEvents;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.request.MockHttpServletRequestBuilder;
import org.springframework.transaction.annotation.Propagation;
import org.springframework.transaction.annotation.Transactional;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.ObjectMapper;

/** 게시판 글 초안 API(WP-3169) — 저장·조회·버리기·게시를 실제 보안 체인·DB·RLS 로 확인한다. */
@Transactional
@RecordApplicationEvents
class BoardPostDraftApiTest extends IntegrationTestBase {

  private static final long TENANT = 1L;
  private static final String DRAFTS = "/api/v1/board-post-drafts";
  private static final String NOT_WRITABLE = "이 게시판에 글을 쓸 수 없는 사람입니다";

  @Autowired private MockMvc mockMvc;
  @Autowired private JwtTokenProvider jwtTokenProvider;
  @Autowired private ObjectMapper objectMapper;
  @Autowired private ApplicationEvents events;
  @Autowired private BoardPostService postService;

  @Value("${workplace.public-base-url}")
  private String publicBaseUrl;

  @Test
  void human_draft_is_own_and_listed_without_event() throws Exception {
    long person = human(baseDsl);
    long other = human(baseDsl);
    long boardId = companyBoard();

    JsonNode first = json(person, create(boardId), draft("첫 초안", "본문", null), 201);
    JsonNode second = json(person, create(boardId), draft("둘째", "본문2", username(person)), 201);

    long id = first.get("id").asLong();
    assertThat(first.get("reviewer").get("userId").asLong()).isEqualTo(person);
    assertThat(first.get("createdBy").get("userId").asLong()).isEqualTo(person);
    assertThat(first.get("canPublish").asBoolean()).isTrue();
    assertThat(first.get("url").asString()).isEqualTo(base() + "/board/drafts/" + id);

    JsonNode page = json(person, get(DRAFTS), 200);
    assertThat(page.get("totalElements").asLong()).isEqualTo(2);
    assertThat(ids(page)).containsExactly(second.get("id").asLong(), id);
    assertThat(page.get("content").get(0).has("body")).isFalse();
    assertThat(json(person, get(DRAFTS + "?size=1&page=1"), 200).get("content")).hasSize(1);
    assertThat(json(person, get(one(id)), 200).get("body").asString()).isEqualTo("본문");
    assertThat(published()).isEmpty();

    rejected(person, boardId, draft("남에게", "본문", username(other)), 400);
  }

  @Test
  void ai_must_name_an_active_human_who_can_write() throws Exception {
    long agent = createAgentUserWithMembership("draft-ai");
    long otherAgent = createAgentUserWithMembership("draft-ai2");
    long suspended = human(baseDsl);
    TestFixtures.suspendMember(baseDsl, suspended, TENANT);
    long foreigner = TestFixtures.createHuman(baseDsl);
    TestFixtures.ensureActiveMember(baseDsl, foreigner, ensureFixtureTenant("board-draft"));
    long writer = human(baseDsl);
    long boardId = companyBoard();

    assertThat(rejected(agent, boardId, draft("t", "b", null), 400)).isEqualTo("확인할 사람을 지정해 주세요");
    assertThat(rejected(agent, boardId, draft("t", "b", " "), 400)).isEqualTo("확인할 사람을 지정해 주세요");
    for (String reviewer :
        List.of(
            username(agent),
            username(otherAgent),
            username(suspended),
            username(foreigner),
            "no-such-user")) {
      rejected(agent, boardId, draft("t", "b", reviewer), 400);
    }

    long closed = board(baseDsl, "관리자만", "COMPANY", null);
    admin(baseDsl, closed, human(baseDsl));
    baseDsl.update(BOARD).set(BOARD.WRITE_POLICY, "ADMINS").where(BOARD.ID.eq(closed)).execute();
    assertThat(rejected(agent, closed, draft("t", "b", username(writer)), 400))
        .isEqualTo(NOT_WRITABLE);
    // 읽기만 되는 사람은 자기 초안도 만들 수 없다.
    assertThat(rejected(writer, closed, draft("t", "b", null), 400)).isEqualTo(NOT_WRITABLE);
    assertThat(baseDsl.fetchCount(BOARD_POST_DRAFT, BOARD_POST_DRAFT.BOARD_ID.in(boardId, closed)))
        .isZero();
  }

  @Test
  void ai_draft_is_visible_only_to_reviewer() throws Exception {
    long agent = createAgentUserWithMembership("draft-ai");
    long reviewer = human(baseDsl);
    long stranger = human(baseDsl);
    long boardAdmin = manager(baseDsl);
    long boardId = board(baseDsl, "공지", "COMPANY", null);
    admin(baseDsl, boardId, boardAdmin);

    JsonNode made = json(agent, create(boardId), draft("점검", "본문", username(reviewer)), 201);
    long id = made.get("id").asLong();

    assertThat(published())
        .containsExactly(new BoardPostDraftCreatedEvent(TENANT, boardId, id, agent, reviewer));
    JsonNode seen = json(reviewer, get(one(id)), 200);
    assertThat(seen.get("createdBy").get("userId").asLong()).isEqualTo(agent);
    assertThat(seen.get("createdBy").get("kind").asString()).isEqualTo("AGENT");
    for (long blocked : List.of(agent, stranger, boardAdmin)) {
      call(blocked, get(one(id)), 404);
      call(blocked, delete(one(id)), 404);
      assertThat(json(blocked, get(DRAFTS), 200).get("content")).isEmpty();
    }
    call(reviewer, delete(one(id)), 204);
    call(reviewer, get(one(id)), 404);
    call(reviewer, delete(one(id)), 404);
  }

  @Test
  void board_access_and_input_are_checked() throws Exception {
    long person = human(baseDsl);
    long boardId = companyBoard();
    long hidden = board(baseDsl, "비공개", "MEMBERS", null);
    admin(baseDsl, hidden, human(baseDsl));

    rejected(person, hidden, draft("t", "b", null), 403);
    rejected(person, 999_999_999L, draft("t", "b", null), 404);
    rejected(person, boardId, draft("  ", "b", null), 400);
    rejected(person, boardId, draft("가".repeat(201), "b", null), 400);
    rejected(person, boardId, draft("t", null, null), 400);
  }

  @Test
  void other_tenant_draft_is_not_found() throws Exception {
    long person = human(baseDsl);
    long id = createDraft(person, companyBoard());
    long other = ensureFixtureTenant("board-draft");
    TestFixtures.ensureActiveMember(baseDsl, person, other);

    useTenant(other);
    mockMvc.perform(authorized(person, other, get(one(id)))).andExpect(status(404));
    mockMvc.perform(authorized(person, other, delete(one(id)))).andExpect(status(404));
    useTenant(TENANT);

    call(person, get(one(id)), 200);
  }

  @Test
  void publishing_a_draft_marks_post_and_consumes_draft() throws Exception {
    long agent = createAgentUserWithMembership("draft-ai");
    long reviewer = human(baseDsl);
    long boardId = companyBoard();
    long id =
        json(agent, create(boardId), draft("초안 제목", "초안 본문", username(reviewer)), 201)
            .get("id")
            .asLong();

    JsonNode made = json(reviewer, posts(boardId), publish("고친 제목", "고친 본문", id), 201);
    long postId = made.get("id").asLong();

    assertThat(made.get("aiDrafted").asBoolean()).isTrue();
    assertThat(made.get("author").get("userId").asLong()).isEqualTo(reviewer);
    assertThat(made.get("title").asString()).isEqualTo("고친 제목");
    assertThat(made.get("body").asString()).isEqualTo("고친 본문");
    assertThat(made.get("url").asString()).isEqualTo(base() + "/board/posts/" + postId);
    call(reviewer, get(one(id)), 404);

    JsonNode again = json(reviewer, posts(boardId), publish("고친 제목", "고친 본문", id), 409);
    assertThat(again.get("errors").get("code").asString()).isEqualTo("BOARD_DRAFT_GONE");
    assertThat(again.get("message").asString()).isEqualTo("이미 게시했거나 버린 초안입니다");
    assertThat(postCount(boardId)).isEqualTo(1);

    Map<String, Object> edit = publish("또 고침", "본문", null);
    edit.put("version", 0);
    JsonNode edited = json(reviewer, put("/api/v1/board-posts/" + postId), edit, 200);
    assertThat(edited.get("aiDrafted").asBoolean()).isTrue();
    assertThat(edited.get("url").asString()).isEqualTo(base() + "/board/posts/" + postId);
    JsonNode read = json(reviewer, get("/api/v1/board-posts/" + postId), 200);
    assertThat(read.get("aiDrafted").asBoolean()).isTrue();
    assertThat(read.get("url").asString()).isEqualTo(base() + "/board/posts/" + postId);

    edit.put("version", 1);
    edit.put("draftId", id);
    json(reviewer, put("/api/v1/board-posts/" + postId), edit, 400);

    JsonNode plain = json(reviewer, posts(boardId), publish("직접", "본문", null), 201);
    assertThat(plain.get("aiDrafted").asBoolean()).isFalse();
  }

  @Test
  void someone_elses_or_other_boards_draft_is_gone() throws Exception {
    long owner = human(baseDsl);
    long stranger = human(baseDsl);
    long boardId = companyBoard();
    long otherBoard = companyBoard();
    long id = createDraft(owner, boardId);

    json(stranger, posts(boardId), publish("t", "b", id), 409);
    json(owner, posts(otherBoard), publish("t", "b", id), 409);

    assertThat(postCount(boardId) + postCount(otherBoard)).isZero();
    call(owner, get(one(id)), 200);
  }

  @Test
  void rejected_publish_keeps_draft() throws Exception {
    long person = human(baseDsl);
    long boardId = companyBoard();
    baseDsl.update(BOARD).set(BOARD.MUST_READ_ENABLED, true).where(BOARD.ID.eq(boardId)).execute();
    long id = createDraft(person, boardId);
    Map<String, Object> request = publish("t", "b", id);
    request.put(
        "notice",
        Map.of("mustReadUntil", LocalDate.now(ZoneId.of("Asia/Seoul")).minusDays(1).toString()));

    json(person, posts(boardId), request, 400);

    call(person, get(one(id)), 200);
    assertThat(postCount(boardId)).isZero();
  }

  @Test
  void reviewer_who_lost_access_still_sees_draft_but_cannot_publish() throws Exception {
    long person = human(baseDsl);
    long boardId = board(baseDsl, "지정", "MEMBERS", null);
    admin(baseDsl, boardId, human(baseDsl));
    member(baseDsl, boardId, person);
    long id = createDraft(person, boardId);

    baseDsl.update(BOARD).set(BOARD.WRITE_POLICY, "ADMINS").where(BOARD.ID.eq(boardId)).execute();
    assertThat(json(person, get(one(id)), 200).get("canPublish").asBoolean()).isFalse();
    json(person, posts(boardId), publish("t", "b", id), 403);

    baseDsl
        .deleteFrom(BOARD_MEMBER)
        .where(BOARD_MEMBER.BOARD_ID.eq(boardId))
        .and(BOARD_MEMBER.USER_ID.eq(person))
        .execute();
    assertThat(ids(json(person, get(DRAFTS), 200))).containsExactly(id);
    assertThat(json(person, get(one(id)), 200).get("canPublish").asBoolean()).isFalse();
  }

  @Test
  void body_mention_tokens_become_plain_names() throws Exception {
    long person = human(baseDsl);
    long mentioned = human(baseDsl);
    long boardId = companyBoard();
    long foreigner = TestFixtures.createHuman(baseDsl);
    String name =
        baseDsl.select(USER.NAME).from(USER).where(USER.ID.eq(mentioned)).fetchSingle(USER.NAME);

    String body = "<@" + mentioned + "> 확인, <@" + foreigner + "> 확인";
    JsonNode made = json(person, create(boardId), draft("t", body, null), 201);

    // 다른 워크스페이스 사람의 이름은 드러내지 않는다.
    assertThat(made.get("body").asString()).isEqualTo("@" + name + " 확인, @사용자 확인");
    assertThat(made.get("mentions")).isEmpty();
  }

  /** 이름은 본인이 바꿀 수 있다 — 링크·멘션 토큰·서식 모양 이름이 확인자의 글에서 효력을 갖지 않게 글자로 넣는다. */
  @Test
  void mentioned_name_stays_plain_text() throws Exception {
    long person = human(baseDsl);
    long victim = human(baseDsl);
    long mentioned = human(baseDsl);
    long boardId = companyBoard();

    assertThat(draftBodyFor(person, mentioned, boardId, "[공지](https://evil.example)"))
        .isEqualTo("@\\[공지\\](https：//evil.example) 확인");
    assertThat(draftBodyFor(person, mentioned, boardId, "WWW.evil.example"))
        .isEqualTo("@WWW．evil.example 확인");
    assertThat(draftBodyFor(person, mentioned, boardId, "kim_dev_")).isEqualTo("@kim\\_dev\\_ 확인");
    assertThat(draftBodyFor(person, mentioned, boardId, "김개발(영업)")).isEqualTo("@김개발(영업) 확인");
    assertThat(draftBodyFor(person, mentioned, boardId, "<@" + victim + ">"))
        .isEqualTo("@＜＠" + victim + "＞ 확인");
  }

  /** 바꾼 이름이 둘레 글자와 이어져 새 토큰이 되면 글자로 남긴다. */
  @Test
  void tokens_formed_around_a_replaced_name_stay_text() throws Exception {
    long person = human(baseDsl);
    long mentioned = human(baseDsl);
    long boardId = companyBoard();
    rename(mentioned, "1");

    String body = "<<@" + mentioned + ">2>";
    JsonNode made = json(person, create(boardId), draft("t", body, null), 201);

    assertThat(made.get("body").asString()).isEqualTo("＜＠12＞");
    assertThat(made.get("mentions")).isEmpty();
  }

  private String draftBodyFor(long person, long mentioned, long boardId, String name)
      throws Exception {
    rename(mentioned, name);
    JsonNode made = json(person, create(boardId), draft("t", "<@" + mentioned + "> 확인", null), 201);
    assertThat(MentionParser.parse(made.get("body").asString())).isEmpty();
    assertThat(made.get("mentions")).isEmpty();
    return made.get("body").asString();
  }

  private void rename(long userId, String name) {
    baseDsl.update(USER).set(USER.NAME, name).where(USER.ID.eq(userId)).execute();
  }

  @Test
  void board_delete_removes_drafts() throws Exception {
    long person = human(baseDsl);
    long boardId = companyBoard();
    long id = json(person, create(boardId), draft("t", "b", null), 201).get("id").asLong();

    baseDsl.deleteFrom(BOARD).where(BOARD.ID.eq(boardId)).execute();
    call(person, get(one(id)), 404);
  }

  /** 두 탭이 같은 초안을 동시에 게시한다 — 뒤의 요청은 앞이 커밋한 뒤 초안이 없어 409 이고 글은 하나다. */
  @Test
  @Transactional(propagation = Propagation.NOT_SUPPORTED)
  void concurrent_publish_creates_one_post() throws Exception {
    long[] seeded =
        callInTenant(
            TENANT,
            () -> {
              long person = human(baseDsl);
              // 받는 사람이 없는 게시판 — 커밋되는 글이 다른 테스트 사용자에게 새 글 알림을 내지 않게.
              long boardId = board(baseDsl, "동시 " + System.nanoTime(), "MEMBERS", null);
              admin(baseDsl, boardId, person);
              long draftId =
                  baseDsl
                      .insertInto(BOARD_POST_DRAFT)
                      .set(BOARD_POST_DRAFT.BOARD_ID, boardId)
                      .set(BOARD_POST_DRAFT.REVIEWER_ID, person)
                      .set(BOARD_POST_DRAFT.CREATED_BY, person)
                      .set(BOARD_POST_DRAFT.TITLE, "t")
                      .set(BOARD_POST_DRAFT.BODY, "b")
                      .returning(BOARD_POST_DRAFT.ID)
                      .fetchOne()
                      .getId();
              return new long[] {person, boardId, draftId};
            });
    long person = seeded[0];
    long boardId = seeded[1];
    SavePostRequest request =
        new SavePostRequest("t", "b", null, null, null, seeded[2], null, null);
    try {
      assertThat(
              RowLockWaits.race(
                  txManager,
                  TENANT,
                  () -> postService.create(boardId, person, request),
                  () -> postService.create(boardId, person, request)))
          .isInstanceOf(BoardDraftGoneException.class);
      assertThat(callInTenant(TENANT, () -> postCount(boardId))).isEqualTo(1);
    } finally {
      cleanupInTenant(
          TENANT,
          () -> {
            baseDsl.deleteFrom(BOARD).where(BOARD.ID.eq(boardId)).execute();
            baseDsl.deleteFrom(USER).where(USER.ID.eq(person)).execute();
          });
    }
  }

  /* ───────── 심기·실행 ───────── */

  private long companyBoard() {
    long id = board(baseDsl, "공지 " + System.nanoTime(), "COMPANY", null);
    admin(baseDsl, id, human(baseDsl));
    return id;
  }

  private long createDraft(long userId, long boardId) throws Exception {
    return json(userId, create(boardId), draft("t", "b", null), 201).get("id").asLong();
  }

  private int postCount(long boardId) {
    return baseDsl.fetchCount(BOARD_POST, BOARD_POST.BOARD_ID.eq(boardId));
  }

  private String username(long userId) {
    return baseDsl
        .select(USER.USERNAME)
        .from(USER)
        .where(USER.ID.eq(userId))
        .fetchSingle(USER.USERNAME);
  }

  private String base() {
    return publicBaseUrl.replaceAll("/+$", "");
  }

  private List<BoardPostDraftCreatedEvent> published() {
    return events.stream(BoardPostDraftCreatedEvent.class).toList();
  }

  private static String one(long id) {
    return DRAFTS + "/" + id;
  }

  private static MockHttpServletRequestBuilder create(long boardId) {
    return post("/api/v1/boards/" + boardId + "/post-drafts");
  }

  private static MockHttpServletRequestBuilder posts(long boardId) {
    return post("/api/v1/boards/" + boardId + "/posts");
  }

  private static Map<String, Object> draft(String title, String body, String reviewer) {
    Map<String, Object> m = new HashMap<>();
    m.put("title", title);
    m.put("body", body);
    m.put("reviewer", reviewer);
    return m;
  }

  private static Map<String, Object> publish(String title, String body, Long draftId) {
    Map<String, Object> m = new HashMap<>();
    m.put("title", title);
    m.put("body", body);
    m.put("draftId", draftId);
    return m;
  }

  private static List<Long> ids(JsonNode page) {
    List<Long> ids = new ArrayList<>();
    page.get("content").forEach(row -> ids.add(row.get("id").asLong()));
    return ids;
  }

  private static org.springframework.test.web.servlet.ResultMatcher status(int expected) {
    return org.springframework.test.web.servlet.result.MockMvcResultMatchers.status().is(expected);
  }

  private MockHttpServletRequestBuilder authorized(
      long userId, long tenantId, MockHttpServletRequestBuilder request) {
    return request.header(
        "Authorization",
        "Bearer " + jwtTokenProvider.generateAccessToken(userId, "user-" + userId, tenantId));
  }

  private String call(long userId, MockHttpServletRequestBuilder request, int expected)
      throws Exception {
    return mockMvc
        .perform(authorized(userId, TENANT, request))
        .andExpect(status(expected))
        .andReturn()
        .getResponse()
        .getContentAsString();
  }

  private JsonNode json(long userId, MockHttpServletRequestBuilder request, int expected)
      throws Exception {
    return objectMapper.readTree(call(userId, request, expected));
  }

  private JsonNode json(
      long userId, MockHttpServletRequestBuilder request, Object body, int expected)
      throws Exception {
    return json(
        userId,
        request
            .contentType(MediaType.APPLICATION_JSON)
            .content(objectMapper.writeValueAsString(body)),
        expected);
  }

  /** 초안 만들기가 거절되는 경우 — 오류 문구를 돌려준다. */
  private String rejected(long userId, long boardId, Map<String, Object> body, int expected)
      throws Exception {
    return json(userId, create(boardId), body, expected).get("message").asString();
  }
}
