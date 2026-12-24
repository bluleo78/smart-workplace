package com.workplace.board;

import static com.workplace.board.BoardFixtures.admin;
import static com.workplace.board.BoardFixtures.board;
import static com.workplace.board.BoardFixtures.human;
import static com.workplace.board.BoardFixtures.manager;
import static com.workplace.jooq.Tables.AUDIT_LOG;
import static com.workplace.jooq.Tables.BOARD;
import static com.workplace.jooq.Tables.BOARD_POST;
import static com.workplace.jooq.Tables.BOARD_POST_CONFIRMATION;
import static com.workplace.jooq.Tables.BOARD_POST_DRAFT;
import static com.workplace.jooq.Tables.PERMISSION;
import static com.workplace.jooq.Tables.ROLE;
import static com.workplace.jooq.Tables.ROLE_PERMISSION;
import static com.workplace.jooq.Tables.USER;
import static com.workplace.jooq.Tables.USER_ROLE;
import static org.assertj.core.api.Assertions.assertThat;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.delete;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.put;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import com.workplace.auth.dto.IssueAgentKeyRequest;
import com.workplace.auth.service.AgentApiKeyService;
import com.workplace.board.dto.CreatePostDraftRequest;
import com.workplace.board.exception.BoardForbiddenException;
import com.workplace.board.service.BoardPostDraftService;
import com.workplace.board.service.BoardPostService;
import com.workplace.global.security.JwtTokenProvider;
import com.workplace.global.tenant.TenantContext;
import com.workplace.support.IntegrationTestBase;
import com.workplace.support.RowLockWaits;
import com.workplace.support.TestFixtures;
import java.time.OffsetDateTime;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.http.MediaType;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.ResultActions;
import org.springframework.test.web.servlet.request.MockHttpServletRequestBuilder;
import org.springframework.transaction.PlatformTransactionManager;
import org.springframework.transaction.annotation.Propagation;
import org.springframework.transaction.annotation.Transactional;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.ObjectMapper;

/** 테넌트 관리자의 게시글 작성자·작성일 지정(WP-3446) — 권한·값 확인·저장·목록 순서·감사 로그를 실제 보안 체인·DB·RLS 로 확인한다. */
@Transactional
class BoardPostAuthorshipApiTest extends IntegrationTestBase {

  private static final long TENANT = 1L;
  private static final String PAST = "2024-03-04T09:30:00+09:00";
  private static final String FUTURE_MESSAGE = "작성일은 지금보다 앞이어야 합니다";
  private static final String AUTHOR_MESSAGE = "작성자는 이 워크스페이스의 구성원이어야 합니다";

  private static final String TOO_EARLY_MESSAGE = "작성일은 1970년 1월 1일 이후여야 합니다";

  @Autowired private MockMvc mockMvc;
  @Autowired private JwtTokenProvider jwtTokenProvider;
  @Autowired private ObjectMapper objectMapper;
  @Autowired private BoardPostService service;
  @Autowired private BoardPostDraftService drafts;
  @Autowired private AgentApiKeyService agentKeys;
  @Autowired private PlatformTransactionManager txManager;

  @BeforeEach
  void tenant() {
    TenantContext.set(TENANT);
  }

  @AfterEach
  void clearTenant() {
    TenantContext.clear();
  }

  @Test
  void admin_creates_with_author_and_date() throws Exception {
    long root = manager(baseDsl);
    long writer = human(baseDsl);
    long boardId = companyBoard();
    write(root, boardId);

    JsonNode created =
        body(call(root, post(posts(boardId)), with(request("옛 글"), writer, PAST)), 201);

    assertThat(created.get("author").get("userId").asLong()).isEqualTo(writer);
    assertSameInstant(created.get("createdAt"), PAST);
    assertThat(created.get("edited").asBoolean()).isFalse();
    assertThat(created.get("postNo").asInt()).isEqualTo(2);
  }

  @Test
  void non_admin_sending_either_value_gets_403_and_nothing_changes() throws Exception {
    long boardId = companyBoard();
    long plain = human(baseDsl);
    long boardAdmin = human(baseDsl);
    admin(baseDsl, boardId, boardAdmin);
    long manageOnly = manageOnly();
    long other = human(baseDsl);

    for (long user : new long[] {plain, boardAdmin, manageOnly}) {
      long id = write(user, boardId);
      var before = row(id);
      int count = baseDsl.fetchCount(BOARD_POST, BOARD_POST.BOARD_ID.eq(boardId));
      for (Map<String, Object> extra :
          List.of(
              Map.<String, Object>of("authorId", other),
              Map.<String, Object>of("createdAt", PAST))) {
        Map<String, Object> create = request("새 글");
        create.putAll(extra);
        JsonNode denied = body(call(user, post(posts(boardId)), create), 403);
        assertThat(denied.get("message").asString()).isEqualTo("작성자와 작성일은 관리자만 바꿀 수 있습니다");
        Map<String, Object> change = edit("바꿈", 0);
        change.putAll(extra);
        call(user, put(one(id)), change).andExpect(status().isForbidden());
      }
      assertThat(baseDsl.fetchCount(BOARD_POST, BOARD_POST.BOARD_ID.eq(boardId))).isEqualTo(count);
      assertThat(row(id).intoMap()).isEqualTo(before.intoMap());
    }
  }

  @Test
  void agent_with_admin_role_gets_403() throws Exception {
    long root = manager(baseDsl);
    long writer = human(baseDsl);
    long boardId = companyBoard();
    long agent = TestFixtures.createAgentNoToken(baseDsl);
    TestFixtures.activeMemberOfCurrentTenant(baseDsl, agent);
    TestFixtures.grantRole(baseDsl, agent, "AGENT");
    TestFixtures.grantRole(baseDsl, agent, "ADMIN");
    String key =
        "Bearer " + agentKeys.issue(root, agent, new IssueAgentKeyRequest("board")).plaintextKey();

    // 값을 보내지 않으면 쓸 수 있다 — 403 이 작성자·작성일 때문임을 가른다.
    long id = body(asKey(key, post(posts(boardId)), request("글")), 201).get("id").asLong();
    asKey(key, put(one(id)), edit("고침", 0)).andExpect(status().isOk());
    asKey(key, post(posts(boardId)), with(request("글"), writer, null))
        .andExpect(status().isForbidden());
    asKey(key, post(posts(boardId)), with(request("글"), null, PAST))
        .andExpect(status().isForbidden());
    asKey(key, put(one(id)), with(edit("고침", 1), writer, null)).andExpect(status().isForbidden());
    asKey(key, put(one(id)), with(edit("고침", 1), null, PAST)).andExpect(status().isForbidden());
    assertThat(row(id).getVersion()).isEqualTo(1);
  }

  @Test
  void admin_still_needs_board_write_permission() throws Exception {
    long root = manager(baseDsl);
    // 범위 안의 ADMIN 은 board:manage 로 관리자 전용 게시판에도 쓸 수 있으므로, 범위 밖 지정 게시판으로 확인한다.
    long boardId = board(baseDsl, "지정", "MEMBERS", null);
    long boardAdmin = human(baseDsl);
    admin(baseDsl, boardId, boardAdmin);
    baseDsl.update(BOARD).set(BOARD.WRITE_POLICY, "ADMINS").where(BOARD.ID.eq(boardId)).execute();
    long id = write(boardAdmin, boardId);

    call(root, post(posts(boardId)), with(request("글"), root, PAST))
        .andExpect(status().isForbidden());
    call(root, put(one(id)), with(edit("글", 0), root, PAST)).andExpect(status().isForbidden());
    assertThat(row(id).getAuthorId()).isEqualTo(boardAdmin);
    assertThat(row(id).getVersion()).isZero();
  }

  @Test
  void suspended_member_can_be_author() throws Exception {
    long root = manager(baseDsl);
    long suspended = human(baseDsl);
    TestFixtures.suspendMember(baseDsl, suspended, TENANT);
    long boardId = companyBoard();

    JsonNode created =
        body(call(root, post(posts(boardId)), with(request("글"), suspended, null)), 201);
    assertThat(created.get("author").get("userId").asLong()).isEqualTo(suspended);

    long id = write(root, boardId);
    admin(baseDsl, boardId, root);
    call(root, put(one(id)), with(edit("제목", 0), suspended, null)).andExpect(status().isOk());
  }

  @Test
  void foreign_user_and_agent_author_are_400() throws Exception {
    long root = manager(baseDsl);
    long boardId = companyBoard();
    long id = write(root, boardId);
    long foreign = TestFixtures.createHuman(baseDsl);
    long agent = createAgentUserWithMembership("board-author");

    for (long author : new long[] {foreign, agent, 999_999_999L}) {
      JsonNode created =
          body(call(root, post(posts(boardId)), with(request("글"), author, null)), 400);
      assertThat(created.get("message").asString()).isEqualTo(AUTHOR_MESSAGE);
      JsonNode updated = body(call(root, put(one(id)), with(edit("제목", 0), author, null)), 400);
      assertThat(updated.get("message").asString()).isEqualTo(AUTHOR_MESSAGE);
    }
    assertThat(row(id).getAuthorId()).isEqualTo(root);
  }

  @Test
  void future_date_is_400() throws Exception {
    long root = manager(baseDsl);
    long boardId = companyBoard();
    long id = write(root, boardId);
    String tomorrow = OffsetDateTime.now().plusDays(1).toString();

    JsonNode created =
        body(call(root, post(posts(boardId)), with(request("글"), null, tomorrow)), 400);
    JsonNode updated = body(call(root, put(one(id)), with(edit("제목", 0), null, tomorrow)), 400);

    assertThat(created.get("message").asString()).isEqualTo(FUTURE_MESSAGE);
    assertThat(updated.get("message").asString()).isEqualTo(FUTURE_MESSAGE);
    assertThat(row(id).getVersion()).isZero();
  }

  @Test
  void date_before_1970_kst_is_400() throws Exception {
    long root = manager(baseDsl);
    long boardId = companyBoard();
    admin(baseDsl, boardId, root);
    long id = write(root, boardId);
    String oldest = "1970-01-01T00:00:00+09:00";

    // 1분 전, 연도를 두 자리로 넣은 0024 년, 표현할 수 있는 가장 이른 연도까지 500 이 아니라 400 이다.
    for (String early :
        List.of(
            "1969-12-31T23:59:00+09:00",
            "0024-03-04T09:30:00+09:00",
            "-999999999-01-02T00:00:00+09:00")) {
      JsonNode created =
          body(call(root, post(posts(boardId)), with(request("글"), null, early)), 400);
      JsonNode updated = body(call(root, put(one(id)), with(edit("글", 0), null, early)), 400);
      assertThat(created.get("message").asString()).isEqualTo(TOO_EARLY_MESSAGE);
      assertThat(updated.get("message").asString()).isEqualTo(TOO_EARLY_MESSAGE);
    }
    assertThat(row(id).getVersion()).isZero();

    // 경계 시각은 허용한다.
    JsonNode created =
        body(call(root, post(posts(boardId)), with(request("글"), null, oldest)), 201);
    assertSameInstant(created.get("createdAt"), oldest);
    call(root, put(one(id)), with(edit("글", 0), null, oldest)).andExpect(status().isOk());
  }

  @Test
  void deleted_author_can_be_replaced_or_kept_while_changing_date() throws Exception {
    long root = manager(baseDsl);
    long writer = human(baseDsl);
    long boardId = companyBoard();
    admin(baseDsl, boardId, root);
    long replaced = write(root, boardId);
    long dated = write(root, boardId);
    // 지워진 사용자의 글은 작성자가 null 이다.
    baseDsl
        .update(BOARD_POST)
        .setNull(BOARD_POST.AUTHOR_ID)
        .where(BOARD_POST.ID.in(replaced, dated))
        .execute();

    call(root, put(one(replaced)), with(edit("글", 0), writer, null)).andExpect(status().isOk());
    call(root, put(one(dated)), with(edit("글", 0), null, PAST)).andExpect(status().isOk());

    assertThat(row(replaced).getAuthorId()).isEqualTo(writer);
    JsonNode author =
        objectMapper.readTree(audits(replaced).getFirst().getMetadata().data()).get("author");
    assertThat(author.get("from").get("id").isNull()).isTrue();
    assertThat(author.get("from").get("name").asString()).isEqualTo("알 수 없음");
    assertThat(author.get("to").get("id").asLong()).isEqualTo(writer);

    assertThat(row(dated).getAuthorId()).isNull();
    assertThat(row(dated).getCreatedAt().toInstant())
        .isEqualTo(OffsetDateTime.parse(PAST).toInstant());
    JsonNode meta = objectMapper.readTree(audits(dated).getFirst().getMetadata().data());
    assertThat(meta.has("author")).isFalse();
    assertSameInstant(meta.get("createdAt").get("to"), PAST);
  }

  @Test
  void draft_with_author_or_date_is_400() throws Exception {
    long root = manager(baseDsl);
    long boardId = companyBoard();
    long draftId = drafts.create(boardId, root, new CreatePostDraftRequest("초안", "본문", null)).id();

    for (Map<String, Object> request :
        List.of(with(request("글"), root, null), with(request("글"), null, PAST))) {
      request.put("draftId", draftId);
      JsonNode error = body(call(root, post(posts(boardId)), request), 400);
      assertThat(error.get("message").asString()).isEqualTo("초안을 게시할 때는 작성자와 작성일을 바꿀 수 없습니다");
    }
    assertThat(baseDsl.fetchExists(BOARD_POST_DRAFT, BOARD_POST_DRAFT.ID.eq(draftId))).isTrue();
  }

  @Test
  void omitting_both_keeps_author_and_date() throws Exception {
    // 워크스페이스를 떠난 작성자 — 멤버십이 없는 사용자를 저장된 작성자로 심는다.
    long author = TestFixtures.createHuman(baseDsl);
    long boardAdmin = human(baseDsl);
    long boardId = board(baseDsl, "공지", "COMPANY", null);
    admin(baseDsl, boardId, boardAdmin);
    long id = write(boardAdmin, boardId);
    createdAt(id, PAST);
    baseDsl
        .update(BOARD_POST)
        .set(BOARD_POST.AUTHOR_ID, author)
        .where(BOARD_POST.ID.eq(id))
        .execute();

    call(boardAdmin, put(one(id)), edit("새 제목", 0)).andExpect(status().isOk());

    assertThat(row(id).getAuthorId()).isEqualTo(author);
    assertThat(row(id).getCreatedAt().toInstant())
        .isEqualTo(OffsetDateTime.parse(PAST).toInstant());
    // 떠난 작성자를 그대로 다시 보내는 것은 구성원 확인을 하지 않는다.
    long root = manager(baseDsl);
    admin(baseDsl, boardId, root);
    call(root, put(one(id)), with(edit("또 제목", 1), author, null)).andExpect(status().isOk());
  }

  @Test
  void changing_only_author_or_date_bumps_version_without_edited() throws Exception {
    long root = manager(baseDsl);
    long writer = human(baseDsl);
    long boardId = companyBoard();
    long id = write(root, boardId);
    OffsetDateTime old = OffsetDateTime.parse("2026-01-01T00:00:00Z");
    baseDsl
        .update(BOARD_POST)
        .set(BOARD_POST.UPDATED_AT, old)
        .where(BOARD_POST.ID.eq(id))
        .execute();

    JsonNode byAuthor = body(call(root, put(one(id)), with(edit("글", 0), writer, null)), 200);
    admin(baseDsl, boardId, root);
    JsonNode byDate = body(call(root, put(one(id)), with(edit("글", 1), null, PAST)), 200);

    assertThat(byAuthor.get("version").asLong()).isEqualTo(1);
    assertThat(byAuthor.get("edited").asBoolean()).isFalse();
    assertThat(byAuthor.get("author").get("userId").asLong()).isEqualTo(writer);
    assertThat(byDate.get("version").asLong()).isEqualTo(2);
    assertSameInstant(byDate.get("createdAt"), PAST);
    assertThat(byDate.get("edited").asBoolean()).isFalse();
    assertThat(row(id).getUpdatedAt().toInstant()).isEqualTo(old.toInstant());

    int audits = audits(id).size();
    JsonNode same = body(call(root, put(one(id)), with(edit("글", 2), writer, PAST)), 200);
    assertThat(same.get("version").asLong()).isEqualTo(2);
    assertThat(audits(id)).hasSize(audits);

    // 내용과 함께 바꾸면 「수정됨」과 두 값이 모두 저장된다.
    JsonNode both = body(call(root, put(one(id)), with(edit("새 제목", 2), root, null)), 200);
    assertThat(both.get("edited").asBoolean()).isTrue();
    assertThat(both.get("version").asLong()).isEqualTo(3);
    assertThat(both.get("author").get("userId").asLong()).isEqualTo(root);
    assertSameInstant(both.get("createdAt"), PAST);
  }

  @Test
  void stale_version_is_409() throws Exception {
    long root = manager(baseDsl);
    long writer = human(baseDsl);
    long boardId = companyBoard();
    long id = write(root, boardId);
    call(root, put(one(id)), edit("첫 수정", 0)).andExpect(status().isOk());

    call(root, put(one(id)), with(edit("첫 수정", 0), writer, PAST)).andExpect(status().isConflict());

    assertThat(row(id).getAuthorId()).isEqualTo(root);
  }

  @Test
  void previous_author_loses_edit_and_delete() throws Exception {
    long root = manager(baseDsl);
    long before = human(baseDsl);
    long after = human(baseDsl);
    long boardId = companyBoard();
    admin(baseDsl, boardId, root);
    long id = write(before, boardId);

    call(root, put(one(id)), with(edit("제목", 0), after, null)).andExpect(status().isOk());

    call(before, put(one(id)), edit("옛 작성자", 1)).andExpect(status().isForbidden());
    call(before, delete(one(id))).andExpect(status().isForbidden());
    call(after, put(one(id)), edit("새 작성자", 1)).andExpect(status().isOk());
    call(after, delete(one(id))).andExpect(status().isNoContent());
  }

  /** 지우려는 사이 작성자가 바뀌면 잠근 뒤의 작성자로 다시 판정한다. */
  @Test
  @Transactional(propagation = Propagation.NOT_SUPPORTED)
  void delete_rechecks_author_after_lock() throws Exception {
    long[] seeded =
        callInTenant(
            TENANT,
            () -> {
              long before = human(baseDsl);
              long after = human(baseDsl);
              long boardAdmin = human(baseDsl);
              long boardId = board(baseDsl, "잠금 " + System.nanoTime(), "COMPANY", null);
              admin(baseDsl, boardId, boardAdmin);
              long id = service.create(boardId, before, save("글")).id();
              return new long[] {boardId, id, before, after, boardAdmin};
            });
    long boardId = seeded[0];
    long id = seeded[1];
    try {
      assertThat(
              RowLockWaits.race(
                  txManager,
                  TENANT,
                  () ->
                      baseDsl
                          .update(BOARD_POST)
                          .set(BOARD_POST.AUTHOR_ID, seeded[3])
                          .where(BOARD_POST.ID.eq(id))
                          .execute(),
                  () -> {
                    service.delete(id, seeded[2]);
                    return "deleted";
                  }))
          .isInstanceOf(BoardForbiddenException.class);
      assertThat(callInTenant(TENANT, () -> baseDsl.fetchCount(BOARD_POST, BOARD_POST.ID.eq(id))))
          .isEqualTo(1);
    } finally {
      cleanupInTenant(
          TENANT,
          () -> {
            baseDsl.deleteFrom(BOARD).where(BOARD.ID.eq(boardId)).execute();
            baseDsl.deleteFrom(USER).where(USER.ID.in(seeded[2], seeded[3], seeded[4])).execute();
          });
    }
  }

  @Test
  void must_read_confirms_chosen_author() throws Exception {
    long root = manager(baseDsl);
    long first = human(baseDsl);
    long second = human(baseDsl);
    long third = human(baseDsl);
    long boardId = companyBoard();
    admin(baseDsl, boardId, root);
    baseDsl.update(BOARD).set(BOARD.MUST_READ_ENABLED, true).where(BOARD.ID.eq(boardId)).execute();
    Map<String, Object> until = new LinkedHashMap<>();
    until.put("mustReadUntil", "2099-01-01");

    Map<String, Object> create = with(request("필독"), first, null);
    create.put("notice", until);
    long id = body(call(root, post(posts(boardId)), create), 201).get("id").asLong();
    assertThat(confirmed(id)).containsExactly(first);

    call(root, put(one(id)), with(edit("필독", 0), second, null)).andExpect(status().isOk());
    assertThat(confirmed(id)).containsExactlyInAnyOrder(first, second);

    long plain = write(root, boardId);
    Map<String, Object> change = with(edit("켜기", 0), third, null);
    change.put("notice", until);
    call(root, put(one(plain)), change).andExpect(status().isOk());
    assertThat(confirmed(plain)).containsExactly(third);
  }

  @Test
  void list_orders_by_created_at_then_post_no_after_pinned() throws Exception {
    long root = manager(baseDsl);
    long boardId = companyBoard();
    baseDsl.update(BOARD).set(BOARD.PIN_ENABLED, true).where(BOARD.ID.eq(boardId)).execute();
    long newest = write(root, boardId);
    long sameLow = write(root, boardId);
    long sameHigh = write(root, boardId);
    long pinned = write(root, boardId);
    long old =
        body(call(root, post(posts(boardId)), with(request("글"), null, PAST)), 201)
            .get("id")
            .asLong();
    createdAt(newest, "2026-05-01T00:00:00Z");
    createdAt(sameLow, "2026-04-01T00:00:00Z");
    createdAt(sameHigh, "2026-04-01T00:00:00Z");
    createdAt(pinned, "2020-01-01T00:00:00Z");
    baseDsl
        .update(BOARD_POST)
        .set(BOARD_POST.PINNED_UNTIL, OffsetDateTime.now().toLocalDate().plusDays(30))
        .where(BOARD_POST.ID.eq(pinned))
        .execute();

    JsonNode list = body(call(root, get(posts(boardId))), 200);
    JsonNode searched = body(call(root, get(posts(boardId)).param("q", "글")), 200);

    assertThat(ids(list)).containsExactly(pinned, newest, sameHigh, sameLow, old);
    assertThat(ids(searched)).containsExactly(pinned, newest, sameHigh, sameLow, old);
  }

  @Test
  void paging_has_no_duplicates_or_gaps_with_same_created_at() throws Exception {
    long root = manager(baseDsl);
    long boardId = companyBoard();
    List<Long> all = new ArrayList<>();
    for (int i = 0; i < 25; i++) {
      long id = write(root, boardId);
      createdAt(id, PAST);
      all.add(id);
    }

    List<Long> seen = new ArrayList<>(ids(body(call(root, get(posts(boardId))), 200)));
    seen.addAll(ids(body(call(root, get(posts(boardId)).param("page", "1")), 200)));

    assertThat(seen).containsExactlyElementsOf(all.reversed());
  }

  @Test
  void recent_and_link_card_show_changed_author_and_date() throws Exception {
    long root = manager(baseDsl);
    long writer = human(baseDsl);
    baseDsl.update(USER).set(USER.NAME, "옛작성자").where(USER.ID.eq(writer)).execute();
    long boardId = companyBoard();
    admin(baseDsl, boardId, root);
    long id = write(root, boardId);
    // 최근 글의 첫 쪽에 남도록 아주 가까운 과거를 고른다.
    String recent = OffsetDateTime.now().minusSeconds(30).withNano(0).toString();
    call(root, put(one(id)), with(edit("글", 0), writer, recent)).andExpect(status().isOk());

    JsonNode rows = body(call(root, get("/api/v1/board-posts/recent?size=50")), 200).get("content");
    TenantContext.set(TENANT);
    var card = service.linkCard(id, root);

    assertThat(rows)
        .filteredOn(r -> r.get("id").asLong() == id)
        .singleElement()
        .satisfies(
            r -> {
              assertThat(r.get("author").get("userId").asLong()).isEqualTo(writer);
              assertSameInstant(r.get("createdAt"), recent);
            });
    assertThat(card.authorName()).isEqualTo("옛작성자");
    assertThat(card.createdAt().toInstant()).isEqualTo(OffsetDateTime.parse(recent).toInstant());
  }

  @Test
  void audit_log_records_from_and_to_without_title_or_body() throws Exception {
    long root = manager(baseDsl);
    long writer = human(baseDsl);
    baseDsl.update(USER).set(USER.NAME, "관리자이름").where(USER.ID.eq(root)).execute();
    baseDsl.update(USER).set(USER.NAME, "작성자이름").where(USER.ID.eq(writer)).execute();
    long boardId = companyBoard();
    admin(baseDsl, boardId, root);

    long plain = write(root, boardId);
    assertThat(audits(plain)).isEmpty();
    Map<String, Object> create = with(request("비밀제목"), writer, PAST);
    create.put("body", "비밀본문");
    long created = body(call(root, post(posts(boardId)), create), 201).get("id").asLong();
    String before = row(plain).getCreatedAt().toInstant().toString();
    Map<String, Object> change = with(edit("비밀제목", 0), writer, PAST);
    change.put("body", "비밀본문");
    call(root, put(one(plain)), change).andExpect(status().isOk());

    for (long id : new long[] {created, plain}) {
      var records = audits(id);
      assertThat(records).hasSize(1);
      var record = records.getFirst();
      assertThat(record.getActionType()).isEqualTo("BOARD_POST_AUTHORSHIP_CHANGED");
      assertThat(record.getResource()).isEqualTo("board_post");
      assertThat(record.getUserId()).isEqualTo(root);
      assertThat(record.getMetadata().data()).doesNotContain("비밀");
      assertThat(record.getDescription()).doesNotContain("비밀");
      JsonNode meta = objectMapper.readTree(record.getMetadata().data());
      assertThat(meta.get("boardId").asLong()).isEqualTo(boardId);
      assertThat(meta.get("newPost").asBoolean()).isEqualTo(id == created);
      assertThat(meta.get("author").get("from").get("id").asLong()).isEqualTo(root);
      assertThat(meta.get("author").get("from").get("name").asString()).isEqualTo("관리자이름");
      assertThat(meta.get("author").get("to").get("id").asLong()).isEqualTo(writer);
      assertThat(meta.get("author").get("to").get("name").asString()).isEqualTo("작성자이름");
      assertSameInstant(meta.get("createdAt").get("to"), PAST);
      if (id == created) {
        assertThat(meta.get("createdAt").get("from").isNull()).isTrue();
      } else {
        assertThat(meta.get("createdAt").get("from").asString()).isEqualTo(before);
      }
    }

    // 바뀐 것만 싣는다.
    call(root, put(one(plain)), with(edit("비밀제목", 1), root, null)).andExpect(status().isOk());
    JsonNode meta = objectMapper.readTree(audits(plain).getLast().getMetadata().data());
    assertThat(meta.has("author")).isTrue();
    assertThat(meta.has("createdAt")).isFalse();
  }

  /* ───────── 심기·조회 ───────── */

  /** 활성 관리자가 따로 있는 전사 게시판. */
  private long companyBoard() {
    long id = board(baseDsl, "공지 " + System.nanoTime(), "COMPANY", null);
    admin(baseDsl, id, human(baseDsl));
    return id;
  }

  /** ADMIN 역할 없이 {@code board:manage} 권한만 가진 구성원. */
  private long manageOnly() {
    long user = human(baseDsl);
    Long roleId =
        baseDsl
            .insertInto(ROLE)
            .set(ROLE.NAME, "BM_" + UUID.randomUUID().toString().substring(0, 8))
            .returning(ROLE.ID)
            .fetchOne()
            .getId();
    baseDsl
        .insertInto(ROLE_PERMISSION)
        .set(ROLE_PERMISSION.ROLE_ID, roleId)
        .set(
            ROLE_PERMISSION.PERMISSION_ID,
            baseDsl
                .select(PERMISSION.ID)
                .from(PERMISSION)
                .where(PERMISSION.CODE.eq("board:manage"))
                .fetchSingle(PERMISSION.ID))
        .execute();
    baseDsl
        .insertInto(USER_ROLE)
        .set(USER_ROLE.USER_ID, user)
        .set(USER_ROLE.ROLE_ID, roleId)
        .execute();
    return user;
  }

  private com.workplace.jooq.tables.records.BoardPostRecord row(long postId) {
    return baseDsl.selectFrom(BOARD_POST).where(BOARD_POST.ID.eq(postId)).fetchSingle();
  }

  private void createdAt(long postId, String at) {
    baseDsl
        .update(BOARD_POST)
        .set(BOARD_POST.CREATED_AT, OffsetDateTime.parse(at))
        .where(BOARD_POST.ID.eq(postId))
        .execute();
  }

  private List<Long> confirmed(long postId) {
    return baseDsl
        .select(BOARD_POST_CONFIRMATION.USER_ID)
        .from(BOARD_POST_CONFIRMATION)
        .where(BOARD_POST_CONFIRMATION.POST_ID.eq(postId))
        .fetch(BOARD_POST_CONFIRMATION.USER_ID);
  }

  private List<com.workplace.jooq.tables.records.AuditLogRecord> audits(long postId) {
    return baseDsl
        .selectFrom(AUDIT_LOG)
        .where(AUDIT_LOG.RESOURCE.eq("board_post"))
        .and(AUDIT_LOG.RESOURCE_ID.eq(String.valueOf(postId)))
        .orderBy(AUDIT_LOG.ID)
        .fetch();
  }

  private static void assertSameInstant(JsonNode actual, String expected) {
    assertThat(OffsetDateTime.parse(actual.asString()).toInstant())
        .isEqualTo(OffsetDateTime.parse(expected).toInstant());
  }

  /* ───────── 요청 ───────── */

  private static String posts(long boardId) {
    return "/api/v1/boards/" + boardId + "/posts";
  }

  private static String one(long postId) {
    return "/api/v1/board-posts/" + postId;
  }

  private static com.workplace.board.dto.SavePostRequest save(String title) {
    return new com.workplace.board.dto.SavePostRequest(
        title, "본문", null, null, null, null, null, null);
  }

  private static Map<String, Object> request(String title) {
    Map<String, Object> body = new LinkedHashMap<>();
    body.put("title", title);
    body.put("body", "본문");
    return body;
  }

  private static Map<String, Object> edit(String title, long version) {
    Map<String, Object> body = request(title);
    body.put("version", version);
    return body;
  }

  private static Map<String, Object> with(
      Map<String, Object> body, Long authorId, String createdAt) {
    if (authorId != null) {
      body.put("authorId", authorId);
    }
    if (createdAt != null) {
      body.put("createdAt", createdAt);
    }
    return body;
  }

  /** 제목 「글」인 글을 두 값 없이 쓰고 id 를 돌려준다. */
  private long write(long userId, long boardId) throws Exception {
    return body(call(userId, post(posts(boardId)), request("글")), 201).get("id").asLong();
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

  private ResultActions asKey(String key, MockHttpServletRequestBuilder request, Object body)
      throws Exception {
    return mockMvc.perform(
        request
            .header("Authorization", key)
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
}
