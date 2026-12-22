package com.workplace.board;

import static com.workplace.board.BoardFixtures.admin;
import static com.workplace.board.BoardFixtures.board;
import static com.workplace.board.BoardFixtures.department;
import static com.workplace.board.BoardFixtures.human;
import static com.workplace.board.BoardFixtures.join;
import static com.workplace.board.BoardFixtures.manager;
import static com.workplace.board.BoardFixtures.member;
import static com.workplace.board.BoardFixtures.memberGroup;
import static com.workplace.jooq.Tables.BOARD;
import static com.workplace.jooq.Tables.BOARD_MEMBER;
import static com.workplace.jooq.Tables.BOARD_POST;
import static com.workplace.jooq.Tables.BOARD_POST_CONFIRMATION;
import static com.workplace.jooq.Tables.MEMBERSHIP;
import static com.workplace.jooq.Tables.USER;
import static org.assertj.core.api.Assertions.assertThat;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.put;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import com.workplace.board.repository.BoardConfirmationRepository;
import com.workplace.global.security.JwtTokenProvider;
import com.workplace.support.IntegrationTestBase;
import java.time.LocalDate;
import java.time.OffsetDateTime;
import java.time.ZoneId;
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

/** 게시판 필독·상단 고정·확인·읽음 현황 API(WP-3167)를 실제 보안 체인·DB·RLS 로 확인한다. */
@Transactional
class BoardMustReadApiTest extends IntegrationTestBase {

  private static final long TENANT = 1L;
  private static final String NOT_CONFIRMABLE = "확인할 필독 글이 아닙니다";

  @Autowired private MockMvc mockMvc;
  @Autowired private JwtTokenProvider jwtTokenProvider;
  @Autowired private ObjectMapper objectMapper;
  @Autowired private BoardConfirmationRepository confirmations;

  /* ───────── 게시판 설정 ───────── */

  @Test
  void board_settings_round_trip_and_null_keeps() throws Exception {
    long creator = manager(baseDsl);
    Map<String, Object> plain = boardRequest();

    JsonNode off = body(call(creator, post("/api/v1/boards"), plain), 201);
    for (String key : List.of("mustReadEnabled", "readStatusEnabled", "pinEnabled")) {
      assertThat(off.get(key).asBoolean()).as(key).isFalse();
    }
    String url = "/api/v1/boards/" + off.get("id").asLong();

    Map<String, Object> on = boardRequest();
    on.put("mustReadEnabled", true);
    on.put("readStatusEnabled", true);
    on.put("pinEnabled", true);
    on.put("version", 0);
    on.put("adminUserIds", List.of(creator));
    JsonNode saved = body(call(creator, put(url), on), 200);
    assertThat(saved.get("mustReadEnabled").asBoolean()).isTrue();

    Map<String, Object> keep = boardRequest();
    keep.put("version", 1);
    keep.put("adminUserIds", List.of(creator));
    JsonNode kept = body(call(creator, put(url), keep), 200);
    JsonNode listed = body(call(creator, get("/api/v1/boards")), 200);
    List<Long> listedIds = new ArrayList<>();
    listed.forEach(row -> listedIds.add(row.get("id").asLong()));
    assertThat(listedIds).contains(off.get("id").asLong());
    for (String key : List.of("mustReadEnabled", "readStatusEnabled", "pinEnabled")) {
      assertThat(kept.get(key).asBoolean()).as(key).isTrue();
      for (JsonNode row : listed) {
        if (row.get("id").asLong() == off.get("id").asLong()) {
          assertThat(row.get(key).asBoolean()).as(key).isTrue();
        }
      }
    }

    Map<String, Object> turnOff = boardRequest();
    turnOff.put("pinEnabled", false);
    turnOff.put("version", 2);
    turnOff.put("adminUserIds", List.of(creator));
    JsonNode after = body(call(creator, put(url), turnOff), 200);
    assertThat(after.get("pinEnabled").asBoolean()).isFalse();
    assertThat(after.get("mustReadEnabled").asBoolean()).isTrue();
  }

  /** 읽음 현황은 필독에 딸린 기능이다 — 필독이 꺼진 채로는 켜지지 않고, 필독을 끄면 함께 꺼진다. */
  @Test
  void read_status_cannot_be_on_without_must_read() throws Exception {
    long creator = manager(baseDsl);
    Map<String, Object> request = boardRequest();
    request.put("adminUserIds", List.of(creator));
    request.put("readStatusEnabled", true);
    JsonNode created = body(call(creator, post("/api/v1/boards"), request), 201);
    assertThat(created.get("readStatusEnabled").asBoolean()).isFalse();
    String url = "/api/v1/boards/" + created.get("id").asLong();

    request.put("version", 0);
    JsonNode still = body(call(creator, put(url), request), 200);
    assertThat(still.get("readStatusEnabled").asBoolean()).isFalse();

    request.put("mustReadEnabled", true);
    request.put("version", 1);
    JsonNode both = body(call(creator, put(url), request), 200);
    assertThat(both.get("readStatusEnabled").asBoolean()).isTrue();

    // 필독만 끄고 읽음 현황은 보내지 않아도(옛 클라이언트) 함께 꺼진다.
    request.remove("readStatusEnabled");
    request.put("mustReadEnabled", false);
    request.put("version", 2);
    JsonNode off = body(call(creator, put(url), request), 200);
    assertThat(off.get("readStatusEnabled").asBoolean()).isFalse();
  }

  /** 만들 때 세 기능을 모두 켜면 따로 읽어도 켜져 있다. */
  @Test
  void board_created_with_all_features_reads_back_on() throws Exception {
    long creator = manager(baseDsl);
    Map<String, Object> request = boardRequest();
    request.put("mustReadEnabled", true);
    request.put("readStatusEnabled", true);
    request.put("pinEnabled", true);
    long id = body(call(creator, post("/api/v1/boards"), request), 201).get("id").asLong();

    JsonNode read = body(call(creator, get("/api/v1/boards/" + id)), 200);

    for (String key : List.of("mustReadEnabled", "readStatusEnabled", "pinEnabled")) {
      assertThat(read.get(key).asBoolean()).as(key).isTrue();
    }
  }

  /* ───────── 글의 notice ───────── */

  @Test
  void notice_on_keep_and_off() throws Exception {
    long author = human(baseDsl);
    long boardId = featureBoard(author);
    long id = write(author, boardId, notice(today(), today().plusDays(3)));

    JsonNode created = detail(author, id);
    assertThat(created.get("mustRead").asBoolean()).isTrue();
    assertThat(created.get("pinned").asBoolean()).isTrue();
    assertThat(created.get("mustReadUntil").asString()).isEqualTo(today().toString());
    assertThat(created.get("pinnedUntil").asString()).isEqualTo(today().plusDays(3).toString());
    assertThat(created.get("version").asLong()).isZero();

    // notice 가 없으면 그대로.
    JsonNode kept = body(call(author, put(one(id)), edit("고친 제목", 0, null)), 200);
    assertThat(kept.get("mustReadUntil").asString()).isEqualTo(today().toString());
    assertThat(kept.get("pinnedUntil").asString()).isEqualTo(today().plusDays(3).toString());

    // 있으면 두 값을 통째로 바꾼다 — null 은 끔.
    JsonNode off = body(call(author, put(one(id)), edit("고친 제목", 1, notice(null, null))), 200);
    assertThat(off.get("mustRead").asBoolean()).isFalse();
    assertThat(off.get("pinned").asBoolean()).isFalse();
    assertThat(off.get("mustReadUntil").isNull()).isTrue();
    assertThat(off.get("pinnedUntil").isNull()).isTrue();
  }

  @Test
  void notice_only_save_bumps_version_without_edited_mark() throws Exception {
    long author = human(baseDsl);
    long boardId = featureBoard(author);
    long id = write(author, boardId, null);
    OffsetDateTime before = OffsetDateTime.parse("2026-01-01T00:00:00Z");
    baseDsl
        .update(BOARD_POST)
        .set(BOARD_POST.UPDATED_AT, before)
        .where(BOARD_POST.ID.eq(id))
        .execute();

    JsonNode saved = body(call(author, put(one(id)), edit("글", 0, notice(today(), null))), 200);

    assertThat(saved.get("version").asLong()).isEqualTo(1);
    assertThat(saved.get("edited").asBoolean()).isFalse();
    assertThat(OffsetDateTime.parse(saved.get("updatedAt").asString()).toInstant())
        .isEqualTo(before.toInstant());
    assertThat(saved.get("mustRead").asBoolean()).isTrue();

    // 아무것도 안 바뀌면 버전도 그대로.
    JsonNode same = body(call(author, put(one(id)), edit("글", 1, notice(today(), null))), 200);
    assertThat(same.get("version").asLong()).isEqualTo(1);
    // 내용과 함께 바뀌면 버전은 한 번만 오른다.
    JsonNode both = body(call(author, put(one(id)), edit("새 제목", 1, notice(null, today()))), 200);
    assertThat(both.get("version").asLong()).isEqualTo(2);
    assertThat(both.get("edited").asBoolean()).isTrue();
    // 옛 버전의 notice 저장은 409.
    call(author, put(one(id)), edit("새 제목", 1, notice(null, null)))
        .andExpect(status().isConflict());
  }

  @Test
  void disabled_feature_and_past_date_are_rejected_only_when_changed() throws Exception {
    long author = human(baseDsl);
    long plain = plainBoard();
    for (Map<String, Object> notice : List.of(notice(today(), null), notice(null, today()))) {
      call(author, post(posts(plain)), request("글", notice)).andExpect(status().isBadRequest());
    }
    long plainPost = write(author, plain, notice(null, null));
    call(author, put(one(plainPost)), edit("글", 0, notice(today(), null)))
        .andExpect(status().isBadRequest());

    long boardId = featureBoard(author);
    LocalDate yesterday = today().minusDays(1);
    call(author, post(posts(boardId)), request("글", notice(yesterday, null)))
        .andExpect(status().isBadRequest());
    call(author, post(posts(boardId)), request("글", notice(null, yesterday)))
        .andExpect(status().isBadRequest());
    long id = write(author, boardId, null);
    call(author, put(one(id)), edit("글", 0, notice(yesterday, null)))
        .andExpect(status().isBadRequest());

    // 지난 날짜가 그대로면 저장된다.
    until(id, yesterday, yesterday);
    JsonNode saved =
        body(call(author, put(one(id)), edit("수정", 0, notice(yesterday, yesterday))), 200);
    assertThat(saved.get("mustReadUntil").asString()).isEqualTo(yesterday.toString());

    // 기능을 끈 뒤에도 그대로 둔 값은 저장되고, 끄는 것도 된다.
    until(id, today(), today());
    features(boardId, false, false, false);
    call(author, put(one(id)), edit("또 수정", 1, notice(today(), today())))
        .andExpect(status().isOk());
    call(author, put(one(id)), edit("또 수정", 2, notice(null, null))).andExpect(status().isOk());
  }

  @Test
  void end_date_is_inclusive_and_disabled_feature_releases_marks() throws Exception {
    long author = human(baseDsl);
    long reader = human(baseDsl);
    long boardId = featureBoard(author);
    member(baseDsl, boardId, reader);
    long endsToday = write(author, boardId, null);
    long endedYesterday = write(author, boardId, null);
    until(endsToday, today(), today());
    until(endedYesterday, today().minusDays(1), today().minusDays(1));

    assertThat(detail(reader, endsToday).get("mustRead").asBoolean()).isTrue();
    assertThat(detail(reader, endsToday).get("pinned").asBoolean()).isTrue();
    assertThat(detail(reader, endedYesterday).get("mustRead").asBoolean()).isFalse();
    assertThat(detail(reader, endedYesterday).get("pinned").asBoolean()).isFalse();
    assertThat(detail(reader, endedYesterday).get("readCount").isNull()).isTrue();
    assertThat(ids(mustRead(reader))).containsExactly(endsToday);

    features(boardId, false, true, false);

    JsonNode off = detail(reader, endsToday);
    assertThat(off.get("mustRead").asBoolean()).isFalse();
    assertThat(off.get("pinned").asBoolean()).isFalse();
    assertThat(off.get("canConfirm").asBoolean()).isFalse();
    // 날짜는 남는다.
    assertThat(off.get("mustReadUntil").asString()).isEqualTo(today().toString());
    assertThat(ids(mustRead(reader))).isEmpty();
  }

  @Test
  void pinned_posts_come_first_and_recent_order_is_unchanged() throws Exception {
    long author = human(baseDsl);
    long boardId = featureBoard(author);
    long first = write(author, boardId, null);
    long second = write(author, boardId, null);
    long third = write(author, boardId, null);
    long fourth = write(author, boardId, null);
    until(first, null, today());
    until(second, null, today().minusDays(1));
    until(third, null, today().plusDays(1));

    JsonNode page = body(call(author, get(posts(boardId))), 200);

    assertThat(ids(page)).containsExactly(third, first, fourth, second);
    assertThat(page.get("content").get(0).get("pinned").asBoolean()).isTrue();
    assertThat(page.get("content").get(2).get("pinned").asBoolean()).isFalse();
    // 쪽 나누기 전에 정렬한다.
    assertThat(ids(body(call(author, get(posts(boardId)).param("size", "2")), 200)))
        .containsExactly(third, first);
    assertThat(ids(body(call(author, get("/api/v1/board-posts/recent")), 200)))
        .containsSubsequence(fourth, third, second, first);

    features(boardId, true, true, false);
    assertThat(ids(body(call(author, get(posts(boardId))), 200)))
        .containsExactly(fourth, third, second, first);
  }

  /** 고정 정렬과 카드 요약(WP-3168)이 함께 산다 — 요약은 정렬된 자리의 그 글 본문에서 나온다. */
  @Test
  void pinned_rows_keep_their_own_summary_and_marks() throws Exception {
    long author = human(baseDsl);
    long boardId = featureBoard(author);
    long pinned = write(author, boardId, null);
    long plain = write(author, boardId, null);
    until(pinned, today(), today());
    for (long id : List.of(pinned, plain)) {
      baseDsl
          .update(BOARD_POST)
          .set(BOARD_POST.BODY, "본문 " + id)
          .where(BOARD_POST.ID.eq(id))
          .execute();
    }

    JsonNode page = body(call(author, get(posts(boardId))), 200);

    assertThat(ids(page)).containsExactly(pinned, plain);
    JsonNode first = page.get("content").get(0);
    assertThat(first.get("summary").asString()).isEqualTo("본문 " + pinned);
    assertThat(first.get("mustRead").asBoolean()).isTrue();
    assertThat(first.get("readCount").isNull()).isFalse();
    JsonNode second = page.get("content").get(1);
    assertThat(second.get("summary").asString()).isEqualTo("본문 " + plain);
    assertThat(second.get("mustRead").asBoolean()).isFalse();
    assertThat(second.get("readCount").isNull()).isTrue();
  }

  /** DB DATE 가 담지 못하는 날짜는 500 이 아니라 400 이다(공용 날짜 범위 규칙 WP-725 가 막는다). */
  @Test
  void unstorable_date_is_bad_request() throws Exception {
    long author = human(baseDsl);
    long boardId = featureBoard(author);
    long id = write(author, boardId, null);

    for (String date : List.of("+999999999-12-31", "+10000000-01-01")) {
      for (String key : List.of("mustReadUntil", "pinnedUntil")) {
        Map<String, Object> notice = notice(null, null);
        notice.put(key, date);
        call(author, post(posts(boardId)), request("글", notice)).andExpect(status().isBadRequest());
        call(author, put(one(id)), edit("글", 0, notice)).andExpect(status().isBadRequest());
      }
    }
  }

  /** 한 사람 판정({@code isTarget})과 대상 명단({@code targetIds})은 모든 범위 종류에서 같다. */
  @Test
  void single_person_check_agrees_with_target_list() {
    long dept = department(baseDsl, "개발부", null);
    long child = department(baseDsl, "개발1팀", dept);
    long inDept = human(baseDsl);
    long inChild = human(baseDsl);
    long direct = human(baseDsl);
    long outsider = human(baseDsl);
    long outsideAdmin = human(baseDsl);
    long suspended = human(baseDsl);
    long agent = createAgentUserWithMembership("target-agree");
    join(baseDsl, dept, inDept);
    join(baseDsl, child, inChild);
    join(baseDsl, dept, suspended);
    com.workplace.support.TestFixtures.suspendMember(baseDsl, suspended, TENANT);
    List<Long> people = List.of(inDept, inChild, direct, outsider, outsideAdmin, suspended, agent);
    long company = board(baseDsl, "전사", "COMPANY", null);
    long department = board(baseDsl, "부서", "DEPARTMENT", dept);
    long members = board(baseDsl, "직접 지정", "MEMBERS", null);
    long groups = board(baseDsl, "부서 지정", "MEMBERS", null);
    for (long userId : List.of(direct, suspended, agent)) {
      member(baseDsl, members, userId);
    }
    memberGroup(baseDsl, groups, dept);

    for (long boardId : List.of(company, department, members, groups)) {
      admin(baseDsl, boardId, outsideAdmin);
      List<Long> targets = confirmations.targetIds(boardId);
      for (long userId : people) {
        assertThat(confirmations.isTarget(boardId, userId))
            .as("board %d user %d", boardId, userId)
            .isEqualTo(targets.contains(userId));
      }
    }
    // 빈 명단끼리 같아서 통과하지 않게.
    assertThat(confirmations.targetIds(department)).containsExactlyInAnyOrder(inDept, inChild);
    assertThat(confirmations.targetIds(members)).containsExactly(direct);
    assertThat(confirmations.targetIds(groups)).containsExactlyInAnyOrder(inDept, inChild);
    assertThat(confirmations.targetIds(company))
        .contains(inDept, inChild, direct, outsider, outsideAdmin)
        .doesNotContain(suspended, agent);
  }

  /* ───────── 확인 ───────── */

  @Test
  void author_is_confirmed_when_must_read_is_turned_on() throws Exception {
    long author = human(baseDsl);
    long boardAdmin = human(baseDsl);
    long boardId = featureBoard(author);
    member(baseDsl, boardId, boardAdmin);
    admin(baseDsl, boardId, boardAdmin);

    long created = write(author, boardId, notice(today(), null));
    JsonNode mine = detail(author, created);
    assertThat(mine.get("confirmedAt").isNull()).isFalse();
    assertThat(mine.get("canConfirm").asBoolean()).isFalse();
    assertThat(mine.get("readCount").asInt()).isEqualTo(1);
    assertThat(mine.get("targetCount").asInt()).isEqualTo(2);
    assertThat(ids(mustRead(author))).isEmpty();

    // 관리자가 켜도 확인되는 것은 글쓴이다.
    long later = write(author, boardId, null);
    call(boardAdmin, put(one(later)), edit("글", 0, notice(today(), null)))
        .andExpect(status().isOk());
    assertThat(confirmed(later)).containsExactly(author);
    assertThat(detail(boardAdmin, later).get("canConfirm").asBoolean()).isTrue();
    // 껐다 다시 켜도 한 번만.
    call(author, put(one(later)), edit("글", 1, notice(null, null))).andExpect(status().isOk());
    call(author, put(one(later)), edit("글", 2, notice(today(), null))).andExpect(status().isOk());
    assertThat(confirmed(later)).containsExactly(author);
  }

  /** 기간이 끝났거나 꺼진 필독을 다시 켜면 새 요청이라 모두 다시 확인하고, 필독 중에 끝 날짜만 옮기면 확인이 남는다. */
  @Test
  void reopening_asks_everyone_again_but_moving_the_end_date_does_not() throws Exception {
    long author = human(baseDsl);
    long reader = human(baseDsl);
    long boardId = featureBoard(author);
    member(baseDsl, boardId, reader);
    long id = write(author, boardId, notice(today(), null));
    call(reader, post(one(id) + "/confirm")).andExpect(status().isNoContent());

    // 필독 중에 늘리거나 줄인다.
    call(author, put(one(id)), edit("글", 0, notice(today().plusDays(3), null)))
        .andExpect(status().isOk());
    call(author, put(one(id)), edit("글", 1, notice(today(), null))).andExpect(status().isOk());
    assertThat(confirmed(id)).containsExactlyInAnyOrder(author, reader);
    assertThat(ids(mustRead(reader))).isEmpty();

    // 끝난 뒤 내용만 고치면 확인은 그대로다.
    until(id, today().minusDays(1), null);
    call(author, put(one(id)), edit("고친 글", 2, notice(today().minusDays(1), null)))
        .andExpect(status().isOk());
    assertThat(confirmed(id)).containsExactlyInAnyOrder(author, reader);

    // 끝난 필독을 다시 켠다.
    call(author, put(one(id)), edit("고친 글", 3, notice(today(), null))).andExpect(status().isOk());
    assertThat(confirmed(id)).containsExactly(author);
    assertThat(ids(mustRead(reader))).containsExactly(id);
    assertThat(detail(reader, id).get("canConfirm").asBoolean()).isTrue();
    assertThat(detail(author, id).get("readCount").asInt()).isEqualTo(1);

    // 껐다가 다시 켜도 같다.
    call(reader, post(one(id) + "/confirm")).andExpect(status().isNoContent());
    call(author, put(one(id)), edit("고친 글", 4, notice(null, null))).andExpect(status().isOk());
    call(author, put(one(id)), edit("고친 글", 5, notice(today(), null))).andExpect(status().isOk());
    assertThat(confirmed(id)).containsExactly(author);
  }

  @Test
  void confirm_is_idempotent_and_leaves_the_must_read_list() throws Exception {
    long author = human(baseDsl);
    long reader = human(baseDsl);
    long outsider = human(baseDsl);
    long boardId = featureBoard(author);
    member(baseDsl, boardId, reader);
    long older = write(author, boardId, notice(today(), null));
    long newer = write(author, boardId, notice(today(), null));
    long plain = write(author, boardId, null);

    JsonNode before = mustRead(reader);
    assertThat(ids(before)).containsExactly(newer, older);
    assertThat(before.get("totalElements").asLong()).isEqualTo(2);
    assertThat(before.get("content").get(0).get("mustRead").asBoolean()).isTrue();
    assertThat(before.get("content").get(0).get("readCount").asInt()).isEqualTo(1);
    assertThat(before.get("content").get(0).get("targetCount").asInt()).isEqualTo(2);
    assertThat(detail(reader, older).get("canConfirm").asBoolean()).isTrue();

    call(reader, post(one(older) + "/confirm")).andExpect(status().isNoContent());
    call(reader, post(one(older) + "/confirm")).andExpect(status().isNoContent());

    assertThat(ids(mustRead(reader))).containsExactly(newer);
    JsonNode after = detail(reader, older);
    assertThat(after.get("canConfirm").asBoolean()).isFalse();
    assertThat(after.get("confirmedAt").isNull()).isFalse();
    assertThat(after.get("readCount").asInt()).isEqualTo(2);

    assertThat(body(call(reader, post(one(plain) + "/confirm")), 400).toString())
        .contains(NOT_CONFIRMABLE);
    call(outsider, post(one(older) + "/confirm")).andExpect(status().isForbidden());
    call(reader, post("/api/v1/board-posts/999999999/confirm")).andExpect(status().isNotFound());
  }

  @Test
  void only_active_humans_in_scope_are_targets() throws Exception {
    long dept = department(baseDsl, "개발부", null);
    long child = department(baseDsl, "개발1팀", dept);
    long author = human(baseDsl);
    long reader = human(baseDsl);
    join(baseDsl, dept, author);
    join(baseDsl, child, reader);
    long outsideAdmin = human(baseDsl);
    long boardManager = manager(baseDsl);
    long boardId = board(baseDsl, "부서", "DEPARTMENT", dept);
    admin(baseDsl, boardId, outsideAdmin);
    features(boardId, true, true, true);
    long id = write(author, boardId, notice(today(), null));

    assertThat(detail(reader, id).get("targetCount").asInt()).isEqualTo(2);
    assertThat(ids(mustRead(reader))).containsExactly(id);
    // 범위 밖 게시판 관리자는 읽지만 대상이 아니다.
    assertThat(ids(mustRead(outsideAdmin))).isEmpty();
    assertThat(detail(outsideAdmin, id).get("canConfirm").asBoolean()).isFalse();
    assertThat(body(call(outsideAdmin, post(one(id) + "/confirm")), 400).toString())
        .contains(NOT_CONFIRMABLE);
    // board:manage 만 가진 범위 밖 사람은 활성 관리자가 있으면 읽지도 못한다.
    assertThat(ids(mustRead(boardManager))).isEmpty();
    call(boardManager, post(one(id) + "/confirm")).andExpect(status().isForbidden());

    // 활성 관리자가 없는 게시판은 board:manage 만으로 읽히지만, 범위 밖이면 대상은 아니다.
    long orphan = board(baseDsl, "관리자 없음", "MEMBERS", null);
    member(baseDsl, orphan, author);
    features(orphan, true, true, true);
    long readable = write(author, orphan, notice(today(), null));
    JsonNode seen = detail(boardManager, readable);
    assertThat(seen.get("canConfirm").asBoolean()).isFalse();
    assertThat(seen.get("targetCount").asInt()).isEqualTo(1);
    assertThat(ids(mustRead(boardManager))).isEmpty();
    assertThat(body(call(boardManager, post(one(readable) + "/confirm")), 400).toString())
        .contains(NOT_CONFIRMABLE);

    // AI 는 범위 안(지정 사람)이어도 대상이 아니다.
    long agent = createAgentUserWithMembership("must-read-ai");
    long members = featureBoard(author);
    member(baseDsl, members, agent);
    long forAgent = write(author, members, notice(today(), null));
    assertThat(detail(author, forAgent).get("targetCount").asInt()).isEqualTo(1);
    assertThat(mustRead(agent).get("content")).isEmpty();
    assertThat(mustRead(agent).get("totalElements").asLong()).isZero();
    assertThat(detail(agent, forAgent).get("canConfirm").asBoolean()).isFalse();
    call(agent, post(one(forAgent) + "/confirm")).andExpect(status().isBadRequest());
  }

  @Test
  void people_who_left_scope_drop_out_of_counts() throws Exception {
    long author = human(baseDsl);
    long leaver = human(baseDsl);
    long suspended = human(baseDsl);
    long boardId = featureBoard(author);
    member(baseDsl, boardId, leaver);
    member(baseDsl, boardId, suspended);
    long id = write(author, boardId, notice(today(), null));
    call(leaver, post(one(id) + "/confirm")).andExpect(status().isNoContent());
    call(suspended, post(one(id) + "/confirm")).andExpect(status().isNoContent());
    assertThat(detail(author, id).get("readCount").asInt()).isEqualTo(3);
    assertThat(detail(author, id).get("targetCount").asInt()).isEqualTo(3);

    baseDsl
        .deleteFrom(BOARD_MEMBER)
        .where(BOARD_MEMBER.BOARD_ID.eq(boardId).and(BOARD_MEMBER.USER_ID.eq(leaver)))
        .execute();
    com.workplace.support.TestFixtures.suspendMember(baseDsl, suspended, TENANT);

    JsonNode row = body(call(author, get(posts(boardId))), 200).get("content").get(0);
    assertThat(row.get("readCount").asInt()).isEqualTo(1);
    assertThat(row.get("targetCount").asInt()).isEqualTo(1);
    JsonNode status = body(call(author, get(one(id) + "/read-status")), 200);
    assertThat(status.get("total").asInt()).isEqualTo(1);
    assertThat(status.get("readCount").asInt()).isEqualTo(1);
    assertThat(status.get("read")).hasSize(1);
    assertThat(status.get("unread")).isEmpty();
  }

  /* ───────── 읽음 현황 ───────── */

  @Test
  void read_status_lists_people_for_author_and_admin_only() throws Exception {
    long author = human(baseDsl);
    long boardAdmin = human(baseDsl);
    long zed = human(baseDsl);
    long alpha = human(baseDsl);
    rename(author, "다글쓴");
    rename(boardAdmin, "라관리");
    rename(zed, "나중");
    rename(alpha, "가장");
    long dept = department(baseDsl, "개발부", null);
    join(baseDsl, dept, alpha);
    long boardId = featureBoard(author);
    member(baseDsl, boardId, zed);
    member(baseDsl, boardId, alpha);
    admin(baseDsl, boardId, boardAdmin);
    long id = write(author, boardId, notice(today(), null));
    String url = one(id) + "/read-status";

    call(zed, get(url)).andExpect(status().isForbidden());
    assertThat(detail(zed, id).get("canViewReadStatus").asBoolean()).isFalse();
    assertThat(detail(author, id).get("canViewReadStatus").asBoolean()).isTrue();

    JsonNode status = body(call(boardAdmin, get(url)), 200);
    assertThat(status.get("total").asInt()).isEqualTo(3);
    assertThat(status.get("readCount").asInt()).isEqualTo(1);
    assertThat(status.get("read").get(0).get("person").get("userId").asLong()).isEqualTo(author);
    assertThat(status.get("read").get(0).get("confirmedAt").isNull()).isFalse();
    assertThat(status.get("unread").get(0).get("userId").asLong()).isEqualTo(alpha);
    assertThat(status.get("unread").get(0).get("department").asString()).isEqualTo("개발부");
    assertThat(status.get("unread").get(1).get("userId").asLong()).isEqualTo(zed);
    assertThat(status.get("remindedToday").asBoolean()).isFalse();
    assertThat(status.get("canRemind").asBoolean()).isTrue();

    baseDsl
        .update(BOARD_POST)
        .set(BOARD_POST.LAST_REMINDED_ON, today())
        .where(BOARD_POST.ID.eq(id))
        .execute();
    JsonNode reminded = body(call(author, get(url)), 200);
    assertThat(reminded.get("remindedToday").asBoolean()).isTrue();
    assertThat(reminded.get("canRemind").asBoolean()).isFalse();

    // 기간이 끝난 글은 현황만 보인다.
    until(id, today().minusDays(1), null);
    baseDsl
        .update(BOARD_POST)
        .setNull(BOARD_POST.LAST_REMINDED_ON)
        .where(BOARD_POST.ID.eq(id))
        .execute();
    JsonNode expired = body(call(author, get(url)), 200);
    assertThat(expired.get("total").asInt()).isEqualTo(3);
    assertThat(expired.get("canRemind").asBoolean()).isFalse();
    assertThat(detail(author, id).get("canViewReadStatus").asBoolean()).isTrue();
  }

  @Test
  void can_remind_ignores_the_viewer() throws Exception {
    long author = human(baseDsl);
    long boardAdmin = human(baseDsl);
    long boardId = featureBoard(author);
    member(baseDsl, boardId, boardAdmin);
    admin(baseDsl, boardId, boardAdmin);
    long id = write(author, boardId, notice(today(), null));
    String url = one(id) + "/read-status";

    // 안 읽은 사람이 보는 사람 하나뿐이면 받을 사람이 없다.
    assertThat(body(call(boardAdmin, get(url)), 200).get("canRemind").asBoolean()).isFalse();
    assertThat(body(call(author, get(url)), 200).get("canRemind").asBoolean()).isTrue();
  }

  @Test
  void read_status_needs_the_feature_and_a_must_read_date() throws Exception {
    long author = human(baseDsl);
    long boardId = featureBoard(author);
    long plain = write(author, boardId, null);
    long id = write(author, boardId, notice(today(), null));

    call(author, get(one(plain) + "/read-status")).andExpect(status().isForbidden());

    features(boardId, true, false, true);
    call(author, get(one(id) + "/read-status")).andExpect(status().isForbidden());
    JsonNode detail = detail(author, id);
    assertThat(detail.get("canViewReadStatus").asBoolean()).isFalse();
    assertThat(detail.get("mustRead").asBoolean()).isTrue();
    assertThat(detail.get("readCount").isNull()).isTrue();
    assertThat(detail.get("targetCount").isNull()).isTrue();
    JsonNode row = body(call(author, get(posts(boardId))), 200).get("content").get(0);
    assertThat(row.get("targetCount").isNull()).isTrue();

    // 필독을 끈 게시판은 읽음 현황 값이 켜진 채 남아 있어도 열리지 않는다.
    features(boardId, false, true, true);
    call(author, get(one(id) + "/read-status")).andExpect(status().isForbidden());
    assertThat(detail(author, id).get("canViewReadStatus").asBoolean()).isFalse();
    assertThat(detail(author, id).get("readCount").isNull()).isTrue();
    JsonNode hidden = body(call(author, get(posts(boardId))), 200).get("content");
    hidden.forEach(r -> assertThat(r.get("readCount").isNull()).isTrue());
    JsonNode settings = body(call(author, get("/api/v1/boards/" + boardId)), 200);
    assertThat(settings.get("readStatusEnabled").asBoolean()).isFalse();
  }

  @Test
  void recent_and_bookmarks_show_marks_and_counts_per_board() throws Exception {
    long author = human(baseDsl);
    long reader = human(baseDsl);
    long small = featureBoard(author);
    long big = featureBoard(author);
    member(baseDsl, big, reader);
    member(baseDsl, big, human(baseDsl));
    long inSmall = write(author, small, notice(today(), null));
    long inBig = write(author, big, notice(today(), null));
    call(author, put(one(inSmall) + "/bookmark")).andExpect(status().isNoContent());
    call(author, put(one(inBig) + "/bookmark")).andExpect(status().isNoContent());

    for (String url : List.of("/api/v1/board-posts/recent", "/api/v1/board-posts/bookmarks")) {
      JsonNode page = body(call(author, get(url)), 200);
      assertThat(ids(page)).as(url).contains(inSmall, inBig);
      for (JsonNode row : page.get("content")) {
        long postId = row.get("id").asLong();
        if (postId == inSmall || postId == inBig) {
          assertThat(row.get("mustRead").asBoolean()).as(url).isTrue();
          assertThat(row.get("readCount").asInt()).as(url).isEqualTo(1);
          assertThat(row.get("targetCount").asInt()).as(url).isEqualTo(postId == inBig ? 3 : 1);
        }
      }
    }
  }

  @Test
  void other_tenant_sees_nothing() throws Exception {
    long author = human(baseDsl);
    long reader = human(baseDsl);
    long boardId = featureBoard(author);
    member(baseDsl, boardId, reader);
    long id = write(author, boardId, notice(today(), null));
    long other = ensureFixtureTenant("board-must-read");
    baseDsl
        .insertInto(MEMBERSHIP)
        .set(MEMBERSHIP.USER_ID, reader)
        .set(MEMBERSHIP.TENANT_ID, other)
        .set(MEMBERSHIP.STATUS, "ACTIVE")
        .execute();

    useTenant(other);

    assertThat(body(call(reader, other, get("/api/v1/board-posts/must-read")), 200).get("content"))
        .isEmpty();
    call(reader, other, post(one(id) + "/confirm")).andExpect(status().isNotFound());
    call(reader, other, get(one(id) + "/read-status")).andExpect(status().isNotFound());
    assertThat(baseDsl.fetchCount(BOARD_POST_CONFIRMATION, BOARD_POST_CONFIRMATION.POST_ID.eq(id)))
        .isZero();
    useTenant(TENANT);
  }

  /* ───────── 심기 ───────── */

  /** 오늘(KST) — 상수로 두면 자정을 넘길 때 서버의 오늘과 어긋난다. */
  private static LocalDate today() {
    return LocalDate.now(ZoneId.of("Asia/Seoul"));
  }

  /** 글쓴이만 지정한 MEMBERS 게시판(세 기능 켬) — 대상 수를 정확히 셀 수 있게. 관리자는 범위 밖의 따로 둔 사람이다. */
  private long featureBoard(long author) {
    long id = board(baseDsl, "지정 " + System.nanoTime(), "MEMBERS", null);
    admin(baseDsl, id, human(baseDsl));
    member(baseDsl, id, author);
    features(id, true, true, true);
    return id;
  }

  /** 기능을 켜지 않은 전사 게시판. */
  private long plainBoard() {
    long id = board(baseDsl, "일반", "COMPANY", null);
    admin(baseDsl, id, human(baseDsl));
    return id;
  }

  private void features(long boardId, boolean mustRead, boolean readStatus, boolean pin) {
    baseDsl
        .update(BOARD)
        .set(BOARD.MUST_READ_ENABLED, mustRead)
        .set(BOARD.READ_STATUS_ENABLED, readStatus)
        .set(BOARD.PIN_ENABLED, pin)
        .where(BOARD.ID.eq(boardId))
        .execute();
  }

  /** 끝 날짜를 DB 에 직접 심는다 — API 는 지난 날짜를 받지 않는다. */
  private void until(long postId, LocalDate mustRead, LocalDate pinned) {
    baseDsl
        .update(BOARD_POST)
        .set(BOARD_POST.MUST_READ_UNTIL, mustRead)
        .set(BOARD_POST.PINNED_UNTIL, pinned)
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

  private void rename(long userId, String name) {
    baseDsl.update(USER).set(USER.NAME, name).where(USER.ID.eq(userId)).execute();
  }

  /* ───────── 요청 ───────── */

  private static String posts(long boardId) {
    return "/api/v1/boards/" + boardId + "/posts";
  }

  private static String one(long postId) {
    return "/api/v1/board-posts/" + postId;
  }

  private static Map<String, Object> boardRequest() {
    Map<String, Object> body = new LinkedHashMap<>();
    body.put("name", "공지");
    body.put("scope", "COMPANY");
    body.put("writePolicy", "ALL");
    body.put("commentsEnabled", true);
    body.put("adminUserIds", List.of());
    return body;
  }

  private static Map<String, Object> notice(LocalDate mustRead, LocalDate pinned) {
    Map<String, Object> notice = new LinkedHashMap<>();
    notice.put("mustReadUntil", mustRead == null ? null : mustRead.toString());
    notice.put("pinnedUntil", pinned == null ? null : pinned.toString());
    return notice;
  }

  private static Map<String, Object> request(String title, Map<String, Object> notice) {
    Map<String, Object> body = new LinkedHashMap<>();
    body.put("title", title);
    body.put("body", "본문");
    if (notice != null) {
      body.put("notice", notice);
    }
    return body;
  }

  private static Map<String, Object> edit(String title, long version, Map<String, Object> notice) {
    Map<String, Object> body = request(title, notice);
    body.put("version", version);
    return body;
  }

  private long write(long userId, long boardId, Map<String, Object> notice) throws Exception {
    return body(call(userId, post(posts(boardId)), request("글", notice)), 201).get("id").asLong();
  }

  private JsonNode detail(long userId, long postId) throws Exception {
    return body(call(userId, get(one(postId))), 200);
  }

  private JsonNode mustRead(long userId) throws Exception {
    return body(call(userId, get("/api/v1/board-posts/must-read")), 200);
  }

  private static List<Long> ids(JsonNode page) {
    List<Long> ids = new ArrayList<>();
    page.get("content").forEach(row -> ids.add(row.get("id").asLong()));
    return ids;
  }

  private ResultActions call(long userId, long tenantId, MockHttpServletRequestBuilder request)
      throws Exception {
    return mockMvc.perform(
        request.header(
            "Authorization",
            "Bearer " + jwtTokenProvider.generateAccessToken(userId, "user-" + userId, tenantId)));
  }

  private ResultActions call(long userId, MockHttpServletRequestBuilder request) throws Exception {
    return call(userId, TENANT, request);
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
}
