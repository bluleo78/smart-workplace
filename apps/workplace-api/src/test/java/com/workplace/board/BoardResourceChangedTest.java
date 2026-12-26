package com.workplace.board;

import static com.workplace.board.BoardFixtures.admin;
import static com.workplace.board.BoardFixtures.board;
import static com.workplace.board.BoardFixtures.human;
import static com.workplace.board.BoardFixtures.member;
import static com.workplace.jooq.Tables.BOARD;
import static org.assertj.core.api.Assertions.assertThat;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.delete;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.put;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import com.workplace.board.outbound.BoardAudienceResolver;
import com.workplace.global.realtime.ResourceChangedEvent;
import com.workplace.global.realtime.UserAudienceResolver;
import com.workplace.global.security.JwtTokenProvider;
import com.workplace.global.tenant.TenantContext;
import com.workplace.support.IntegrationTestBase;
import java.time.LocalDate;
import java.time.ZoneId;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.http.MediaType;
import org.springframework.test.context.event.ApplicationEvents;
import org.springframework.test.context.event.RecordApplicationEvents;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.ResultActions;
import org.springframework.test.web.servlet.request.MockHttpServletRequestBuilder;
import org.springframework.transaction.annotation.Transactional;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.ObjectMapper;

/** WP-3633 게시판 변경 신호 — 글·게시판 변경이 열린 화면을 갱신할 resource.changed(board·board-post) 를 누구에게 내는지 확인한다. */
@Transactional
@RecordApplicationEvents
class BoardResourceChangedTest extends IntegrationTestBase {

  @Autowired MockMvc mvc;
  @Autowired ObjectMapper om;
  @Autowired JwtTokenProvider jwt;
  @Autowired ApplicationEvents events;
  @Autowired BoardAudienceResolver resolver;

  private long boss;
  private long writer;
  private long reader;
  private long outsider;
  private long boardId;

  /** 지정(MEMBERS) 게시판 — 관리자 boss, 멤버 writer·reader, 범위 밖 outsider. 필독을 켤 수 있다. */
  @BeforeEach
  void seed() {
    TenantContext.set(1L);
    boss = human(baseDsl);
    writer = human(baseDsl);
    reader = human(baseDsl);
    outsider = human(baseDsl);
    boardId = board(baseDsl, "신호 게시판", "MEMBERS", null);
    baseDsl.update(BOARD).set(BOARD.MUST_READ_ENABLED, true).where(BOARD.ID.eq(boardId)).execute();
    admin(baseDsl, boardId, boss);
    member(baseDsl, boardId, writer);
    member(baseDsl, boardId, reader);
  }

  @AfterEach
  void clearTenant() {
    TenantContext.clear();
  }

  @Test
  void deleting_a_must_read_post_signals_readers() throws Exception {
    long postId = mustReadPost().get("id").asLong();
    int before = signals().size();

    call(delete("/api/v1/board-posts/" + postId), writer).andExpect(status().isNoContent());

    assertThat(since(before))
        .singleElement()
        .satisfies(
            e -> {
              assertPostSignal(e, ResourceChangedEvent.OP_DELETED, postId, writer);
              assertThat(e.scopeType()).isEqualTo("BOARD").isEqualTo(resolver.scopeType());
              assertThat(e.scopeId()).isEqualTo(boardId);
            });
    assertThat(resolver.resolve(boardId))
        .containsExactlyInAnyOrder(boss, writer, reader)
        .doesNotContain(outsider);
  }

  @Test
  void create_and_update_signal_once_and_unchanged_save_signals_nothing() throws Exception {
    int before = signals().size();
    JsonNode created = mustReadPost();
    long postId = created.get("id").asLong();
    assertThat(since(before))
        .singleElement()
        .satisfies(e -> assertPostSignal(e, ResourceChangedEvent.OP_CREATED, postId, writer));

    String url = "/api/v1/board-posts/" + postId;
    Map<String, Object> off = postRequest();
    off.put("version", created.get("version").asInt());
    off.put("notice", new LinkedHashMap<>());
    before = signals().size();
    JsonNode saved = body(send(put(url), off, writer).andExpect(status().isOk()));
    assertThat(since(before))
        .singleElement()
        .satisfies(e -> assertPostSignal(e, ResourceChangedEvent.OP_UPDATED, postId, writer));

    before = signals().size();
    off.put("version", saved.get("version").asInt());
    send(put(url), off, writer).andExpect(status().isOk());
    off.put("version", created.get("version").asInt());
    off.put("title", "옛 화면의 저장");
    send(put(url), off, writer).andExpect(status().isConflict());
    assertThat(since(before)).isEmpty();
  }

  /** 지난 날짜로 옮겨 온 글은 한꺼번에 많이 들어오므로 알림처럼 신호도 내지 않는다. */
  @Test
  void backdated_post_signals_nothing() throws Exception {
    Map<String, Object> req = postRequest();
    req.put("createdAt", "2020-01-02T03:04:05+09:00");
    long manager = BoardFixtures.manager(baseDsl);
    member(baseDsl, boardId, manager);
    int before = signals().size();

    send(post("/api/v1/boards/" + boardId + "/posts"), req, manager)
        .andExpect(status().isCreated());

    assertThat(since(before)).isEmpty();
  }

  @Test
  void confirm_signals_only_the_reader() throws Exception {
    long postId = mustReadPost().get("id").asLong();
    int before = signals().size();

    call(post("/api/v1/board-posts/" + postId + "/confirm"), reader)
        .andExpect(status().is2xxSuccessful());

    assertThat(since(before))
        .singleElement()
        .satisfies(
            e -> {
              // 글을 고친 신호와 구분돼야 확인한 사람의 다른 탭이 글 상세까지 다시 받는다.
              assertPostSignal(
                  e,
                  ResourceChangedEvent.OP_UPDATED,
                  postId,
                  reader,
                  Map.of("boardId", boardId, "change", "confirmed"));
              assertThat(e.scopeType()).isEqualTo(UserAudienceResolver.SCOPE);
              assertThat(e.scopeId()).isEqualTo(reader);
            });
  }

  @Test
  void views_bookmarks_and_mute_signal_nothing() throws Exception {
    long postId = mustReadPost().get("id").asLong();
    int before = signals().size();

    call(post("/api/v1/board-posts/" + postId + "/view"), reader)
        .andExpect(status().is2xxSuccessful());
    call(put("/api/v1/board-posts/" + postId + "/bookmark"), reader)
        .andExpect(status().is2xxSuccessful());
    call(put("/api/v1/boards/" + boardId + "/mute"), reader).andExpect(status().is2xxSuccessful());

    assertThat(since(before)).isEmpty();
  }

  @Test
  void narrowing_scope_reaches_removed_people() throws Exception {
    Map<String, Object> narrow = boardRequest();
    narrow.put("memberUserIds", List.of(writer));
    narrow.put("version", 0);
    int before = signals().size();

    send(put("/api/v1/boards/" + boardId), narrow, boss).andExpect(status().isOk());

    assertThat(since(before))
        .singleElement()
        .satisfies(
            e -> {
              assertBoardSignal(e, ResourceChangedEvent.OP_UPDATED, boardId, boss);
              assertThat(e.extraRecipients()).contains(reader).doesNotContain(outsider);
            });
    assertThat(resolver.resolve(boardId)).containsExactlyInAnyOrder(boss, writer);

    // 옛 화면의 저장은 거절되고 신호도 없다.
    before = signals().size();
    send(put("/api/v1/boards/" + boardId), narrow, boss).andExpect(status().isConflict());
    assertThat(since(before)).isEmpty();
  }

  @Test
  void deleting_a_board_reaches_former_readers() throws Exception {
    int before = signals().size();

    send(delete("/api/v1/boards/" + boardId), Map.of("confirmName", "신호 게시판"), boss)
        .andExpect(status().isNoContent());

    assertThat(since(before))
        .singleElement()
        .satisfies(
            e -> {
              assertBoardSignal(e, ResourceChangedEvent.OP_DELETED, boardId, boss);
              assertThat(e.extraRecipients()).containsExactlyInAnyOrder(boss, writer, reader);
            });
    // 커밋 때는 명단을 구할 수 없다 — 그래서 지우기 전 명단을 싣는다.
    assertThat(resolver.resolve(boardId)).isEmpty();
  }

  @Test
  void creating_a_board_signals_its_audience() throws Exception {
    long manager = BoardFixtures.manager(baseDsl);
    int before = signals().size();

    JsonNode created =
        body(send(post("/api/v1/boards"), boardRequest(), manager).andExpect(status().isCreated()));

    long id = created.get("id").asLong();
    assertThat(since(before))
        .singleElement()
        .satisfies(
            e -> {
              assertBoardSignal(e, ResourceChangedEvent.OP_CREATED, id, manager);
              assertThat(e.extraRecipients()).isEmpty();
            });
  }

  private void assertPostSignal(ResourceChangedEvent e, String op, long postId, long actor) {
    assertPostSignal(e, op, postId, actor, Map.of("boardId", boardId));
  }

  private void assertPostSignal(
      ResourceChangedEvent e, String op, long postId, long actor, Map<String, Object> attrs) {
    assertThat(e.resource()).isEqualTo("board-post");
    assertThat(e.op()).isEqualTo(op);
    assertThat(e.ids()).containsExactly(postId);
    assertThat(e.attrs()).isEqualTo(attrs);
    assertThat(e.actorId()).isEqualTo(actor);
  }

  private void assertBoardSignal(ResourceChangedEvent e, String op, long id, long actor) {
    assertThat(e.resource()).isEqualTo("board");
    assertThat(e.op()).isEqualTo(op);
    assertThat(e.scopeType()).isEqualTo(BoardAudienceResolver.SCOPE);
    assertThat(e.scopeId()).isEqualTo(id);
    assertThat(e.ids()).containsExactly(id);
    assertThat(e.attrs()).isEqualTo(Map.of("boardId", id));
    assertThat(e.actorId()).isEqualTo(actor);
  }

  private List<ResourceChangedEvent> signals() {
    return events.stream(ResourceChangedEvent.class)
        .filter(e -> e.resource().startsWith("board"))
        .toList();
  }

  private List<ResourceChangedEvent> since(int before) {
    List<ResourceChangedEvent> all = signals();
    return all.subList(before, all.size());
  }

  /** writer 가 오늘 이후까지 필독인 글을 쓴다. */
  private JsonNode mustReadPost() throws Exception {
    Map<String, Object> req = postRequest();
    req.put(
        "notice",
        Map.of("mustReadUntil", LocalDate.now(ZoneId.of("Asia/Seoul")).plusDays(3).toString()));
    return body(
        send(post("/api/v1/boards/" + boardId + "/posts"), req, writer)
            .andExpect(status().isCreated()));
  }

  private static Map<String, Object> postRequest() {
    Map<String, Object> req = new LinkedHashMap<>();
    req.put("title", "공지");
    req.put("body", "본문");
    return req;
  }

  /** 관리자 boss, 멤버 writer·reader 인 지정 게시판 설정 요청. */
  private Map<String, Object> boardRequest() {
    Map<String, Object> req = new LinkedHashMap<>();
    req.put("name", "신호 게시판");
    req.put("scope", "MEMBERS");
    req.put("memberUserIds", List.of(writer, reader));
    req.put("writePolicy", "ALL");
    req.put("commentsEnabled", true);
    req.put("adminUserIds", List.of(boss));
    return req;
  }

  private JsonNode body(ResultActions result) throws Exception {
    return om.readTree(result.andReturn().getResponse().getContentAsString());
  }

  private ResultActions send(MockHttpServletRequestBuilder req, Object content, long caller)
      throws Exception {
    return call(req.content(om.writeValueAsString(content)), caller);
  }

  private ResultActions call(MockHttpServletRequestBuilder req, long caller) throws Exception {
    req.header("Authorization", "Bearer " + jwt.generateAccessToken(caller, "u-" + caller, 1L))
        .contentType(MediaType.APPLICATION_JSON);
    ResultActions r = mvc.perform(req);
    TenantContext.set(1L);
    return r;
  }
}
