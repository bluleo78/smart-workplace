package com.workplace.notify;

import static com.workplace.jooq.Tables.ISSUE;
import static com.workplace.jooq.Tables.ISSUE_TYPE_DEF;
import static com.workplace.jooq.Tables.NOTIFICATION;
import static com.workplace.jooq.Tables.PROJECT;
import static com.workplace.support.TestFixtures.uniqueProjectKey;
import static org.assertj.core.api.Assertions.assertThat;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import com.workplace.global.security.JwtTokenProvider;
import com.workplace.support.IntegrationTestBase;
import com.workplace.support.TestFixtures;
import java.time.OffsetDateTime;
import java.time.ZoneOffset;
import java.time.temporal.ChronoUnit;
import java.util.ArrayList;
import java.util.List;
import org.jooq.DSLContext;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.transaction.annotation.Transactional;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.ObjectMapper;

/**
 * WP-2373 — 알림 목록·보관함의 keyset 커서 페이지네이션 통합 테스트.
 *
 * <p>실 JWT + MockMvc 로 컨트롤러부터 DB 까지 통과시킨다. 핵심 결함: offset 으로 다음 쪽을 받으면 앞 쪽의 행이 서버 목록에서 빠졌을 때(보관 등) 뒤
 * 행이 앞으로 당겨져 경계 행을 건너뛴다 — (정렬 시각, id) 커서는 행이 빠져도 경계가 밀리지 않아야 한다.
 */
@Transactional
class NotificationKeysetPagingTest extends IntegrationTestBase {

  private static final ObjectMapper JSON = new ObjectMapper();

  @Autowired MockMvc mvc;
  @Autowired DSLContext dsl;
  @Autowired JwtTokenProvider jwtTokenProvider;

  /** 누구나 볼 수 있는 OPEN 프로젝트의 이슈 1건 — 알림 목록이 프로젝트 조회 권한을 따지므로(WP-491) 알림이 이슈를 가리키게 시드한다. */
  private long seedIssue(long ownerId) {
    long projectId =
        dsl.insertInto(PROJECT)
            .set(PROJECT.KEY, uniqueProjectKey("K"))
            .set(PROJECT.NAME, "keyset")
            .set(PROJECT.OWNER_ID, ownerId)
            .set(PROJECT.TYPE, "OPEN")
            .returning(PROJECT.ID)
            .fetchOne()
            .getId();
    long typeId =
        dsl.insertInto(ISSUE_TYPE_DEF)
            .set(ISSUE_TYPE_DEF.PROJECT_ID, projectId)
            .set(ISSUE_TYPE_DEF.NAME, "TASK")
            .set(ISSUE_TYPE_DEF.COLOR_TOKEN, "BLUE")
            .set(ISSUE_TYPE_DEF.ICON, "Circle")
            .returning(ISSUE_TYPE_DEF.ID)
            .fetchOne()
            .getId();
    return dsl.insertInto(ISSUE)
        .set(ISSUE.PROJECT_ID, projectId)
        .set(ISSUE.STATUS_ID, TestFixtures.defaultStatusId(projectId, "TODO"))
        .set(ISSUE.NUMBER, 1)
        .set(ISSUE.TITLE, "keyset 이슈")
        .set(ISSUE.REPORTER_ID, ownerId)
        .set(ISSUE.TYPE_ID, typeId)
        .returning(ISSUE.ID)
        .fetchOne()
        .getId();
  }

  /** created_at·archived_at 을 직접 정해 알림 1건을 넣고 id 를 돌려준다(정렬·커서를 결정적으로 만들려고). */
  private long seedNotification(
      long recipient, long issueId, OffsetDateTime createdAt, OffsetDateTime archivedAt) {
    return dsl.insertInto(NOTIFICATION)
        .set(NOTIFICATION.RECIPIENT_ID, recipient)
        .set(NOTIFICATION.TYPE, "ASSIGNED")
        .set(NOTIFICATION.ISSUE_ID, issueId)
        .set(NOTIFICATION.CREATED_AT, createdAt)
        .set(NOTIFICATION.ARCHIVED_AT, archivedAt)
        .returning(NOTIFICATION.ID)
        .fetchOne()
        .getId();
  }

  private String token(long userId) {
    return jwtTokenProvider.generateAccessToken(userId, "user-" + userId);
  }

  /** GET 해서 응답 JSON 배열을 돌려준다. */
  private JsonNode fetch(long user, String url) throws Exception {
    String body =
        mvc.perform(get(url).header("Authorization", "Bearer " + token(user)))
            .andExpect(status().isOk())
            .andReturn()
            .getResponse()
            .getContentAsString();
    return JSON.readTree(body);
  }

  private static List<Long> ids(JsonNode arr) {
    List<Long> out = new ArrayList<>();
    arr.forEach(n -> out.add(n.get("id").asLong()));
    return out;
  }

  /** 마이크로초 자리까지 가진 기준 시각 — 시각 문자열을 되돌려 보내도 같은 값으로 읽히는지도 함께 본다. */
  private static OffsetDateTime base() {
    return OffsetDateTime.now(ZoneOffset.UTC)
        .truncatedTo(ChronoUnit.SECONDS)
        .plusNanos(123_456_000);
  }

  @Test
  void cursor_page_does_not_skip_boundary_after_earlier_row_archived() throws Exception {
    long me = TestFixtures.createHuman(dsl);
    long issue = seedIssue(me);
    OffsetDateTime t = base();
    // n1(가장 오래됨) … n5(최신) — 목록은 최신순이라 [n5, n4, n3, n2, n1]
    long[] n = new long[6];
    for (int i = 1; i <= 5; i++) {
      n[i] = seedNotification(me, issue, t.plusMinutes(i), null);
    }

    JsonNode first = fetch(me, "/api/v1/notifications?limit=2");
    assertThat(ids(first)).containsExactly(n[5], n[4]);

    // 첫 쪽을 받은 뒤 n5 가 보관돼 목록에서 빠진다(다른 기기·되돌리기 경주 등)
    dsl.update(NOTIFICATION)
        .set(NOTIFICATION.ARCHIVED_AT, OffsetDateTime.now(ZoneOffset.UTC))
        .where(NOTIFICATION.ID.eq(n[5]))
        .execute();

    JsonNode last = first.get(1);
    String cursorAt = last.get("createdAt").asText();
    JsonNode byCursor =
        fetch(
            me,
            "/api/v1/notifications?limit=2&cursorAt=" + cursorAt + "&cursorId=" + last.get("id"));
    // 커서는 경계(n4) 바로 뒤부터 — n3 를 건너뛰지 않는다
    assertThat(ids(byCursor)).containsExactly(n[3], n[2]);

    // 웹은 커서와 offset 을 늘 함께 보낸다 — 커서가 오면 offset 은 무시되어 같은 결과여야 한다
    JsonNode byCursorAndOffset =
        fetch(
            me,
            "/api/v1/notifications?limit=2&offset=2&cursorAt="
                + cursorAt
                + "&cursorId="
                + last.get("id"));
    assertThat(ids(byCursorAndOffset)).containsExactly(n[3], n[2]);

    // 대조: 낡은 offset=2 는 n5 가 빠져 당겨진 목록 [n4,n3,n2,n1] 의 2번째부터라 n3 를 건너뛴다
    JsonNode byOffset = fetch(me, "/api/v1/notifications?limit=2&offset=2");
    assertThat(ids(byOffset)).containsExactly(n[2], n[1]);
  }

  @Test
  void cursor_splits_rows_with_same_created_at_by_id() throws Exception {
    long me = TestFixtures.createHuman(dsl);
    long issue = seedIssue(me);
    OffsetDateTime t = base();
    long a = seedNotification(me, issue, t, null);
    long b = seedNotification(me, issue, t, null);
    long c = seedNotification(me, issue, t, null);

    // 같은 시각이면 id 내림차순 [c, b, a]
    assertThat(ids(fetch(me, "/api/v1/notifications?limit=10"))).containsExactly(c, b, a);

    JsonNode page = fetch(me, "/api/v1/notifications?limit=10");
    String cursorAt = page.get(1).get("createdAt").asText();
    // 커서가 가운데(b) 행이면 id 가 더 작은 a 만
    JsonNode next =
        fetch(me, "/api/v1/notifications?limit=10&cursorAt=" + cursorAt + "&cursorId=" + b);
    assertThat(ids(next)).containsExactly(a);
  }

  @Test
  void archived_cursor_uses_archived_at_and_response_has_archivedAt() throws Exception {
    long me = TestFixtures.createHuman(dsl);
    long issue = seedIssue(me);
    OffsetDateTime t = base();
    // created_at 순서와 archived_at 순서를 일부러 다르게 둬 보관함 정렬이 archived_at 임을 가른다
    long x1 = seedNotification(me, issue, t.plusMinutes(3), t.plusHours(1));
    long x2 = seedNotification(me, issue, t.plusMinutes(2), t.plusHours(2));
    long x3 = seedNotification(me, issue, t.plusMinutes(1), t.plusHours(3));
    // 보관 안 한 알림 1건 — 목록 응답의 archivedAt 은 null
    seedNotification(me, issue, t.plusMinutes(9), null);

    JsonNode first = fetch(me, "/api/v1/notifications/archived?limit=2");
    assertThat(ids(first)).containsExactly(x3, x2);
    assertThat(first.get(0).get("archivedAt").asText()).isNotBlank();
    assertThat(first.get(1).get("archivedAt").asText()).isNotBlank();

    JsonNode last = first.get(1);
    JsonNode next =
        fetch(
            me,
            "/api/v1/notifications/archived?limit=2&offset=2&cursorAt="
                + last.get("archivedAt").asText()
                + "&cursorId="
                + last.get("id"));
    assertThat(ids(next)).containsExactly(x1);

    // 목록(보관 안 한 알림)의 archivedAt 은 null
    mvc.perform(get("/api/v1/notifications").header("Authorization", "Bearer " + token(me)))
        .andExpect(status().isOk())
        .andExpect(jsonPath("$[0].archivedAt").doesNotExist());
  }

  @Test
  void archived_cursor_splits_rows_with_same_archived_at_by_id() throws Exception {
    long me = TestFixtures.createHuman(dsl);
    long issue = seedIssue(me);
    OffsetDateTime t = base();
    OffsetDateTime archivedAt = t.plusHours(1);
    // created_at 은 제각각이어도 보관 시각이 같으면 id 내림차순으로 갈린다
    long a = seedNotification(me, issue, t.plusMinutes(3), archivedAt);
    long b = seedNotification(me, issue, t.plusMinutes(1), archivedAt);
    long c = seedNotification(me, issue, t.plusMinutes(2), archivedAt);

    JsonNode page = fetch(me, "/api/v1/notifications/archived?limit=10");
    assertThat(ids(page)).containsExactly(c, b, a);

    String cursorAt = page.get(1).get("archivedAt").asText();
    // 커서가 가운데(b) 행이면 id 가 더 작은 a 만
    JsonNode next =
        fetch(
            me, "/api/v1/notifications/archived?limit=10&cursorAt=" + cursorAt + "&cursorId=" + b);
    assertThat(ids(next)).containsExactly(a);
  }

  @Test
  void cursor_without_pair_or_bad_time_is_400() throws Exception {
    long me = TestFixtures.createHuman(dsl);
    String auth = "Bearer " + token(me);
    for (String url :
        List.of(
            "/api/v1/notifications?cursorAt=2026-12-05T01:00:00Z",
            "/api/v1/notifications?cursorId=5",
            "/api/v1/notifications?cursorAt=abc&cursorId=5",
            "/api/v1/notifications/archived?cursorAt=2026-12-05T01:00:00Z",
            "/api/v1/notifications/archived?cursorId=5",
            "/api/v1/notifications/archived?cursorAt=abc&cursorId=5")) {
      mvc.perform(get(url).header("Authorization", auth)).andExpect(status().isBadRequest());
    }
  }

  /**
   * 형식은 맞지만 연도가 0001..9999 밖인 cursorAt 은 400 — 파싱이 통과하는 값이라 연도 검사가 아니면 DB 변환에서 500 이 된다. 쿼리 문자열에
   * '+' 를 그대로 쓰면 형식 오류로 먼저 걸리므로 param 으로 디코딩된 값을 넘겨 연도 검사 분기를 탄다.
   */
  @Test
  void cursor_with_out_of_range_year_is_400() throws Exception {
    long me = TestFixtures.createHuman(dsl);
    String auth = "Bearer " + token(me);
    for (String path : List.of("/api/v1/notifications", "/api/v1/notifications/archived")) {
      for (String at :
          List.of("+999999999-12-31T23:59:59Z", "+10000-01-01T00:00:00Z", "0000-01-01T00:00:00Z")) {
        mvc.perform(
                get(path)
                    .param("cursorAt", at)
                    .param("cursorId", "5")
                    .header("Authorization", auth))
            .andExpect(status().isBadRequest());
      }
    }
  }

  @Test
  void no_cursor_keeps_offset_behavior() throws Exception {
    long me = TestFixtures.createHuman(dsl);
    long issue = seedIssue(me);
    OffsetDateTime t = base();
    long[] n = new long[6];
    for (int i = 1; i <= 5; i++) {
      n[i] = seedNotification(me, issue, t.plusMinutes(i), null);
    }
    assertThat(ids(fetch(me, "/api/v1/notifications?limit=2&offset=2")))
        .containsExactly(n[3], n[2]);
  }
}
