package com.workplace.issue;

import static com.workplace.jooq.Tables.ISSUE;
import static com.workplace.jooq.Tables.ISSUE_HISTORY;
import static com.workplace.jooq.Tables.PROJECT;
import static com.workplace.support.TestFixtures.uniqueProjectKey;
import static org.assertj.core.api.Assertions.assertThat;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.delete;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.patch;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import com.workplace.global.security.JwtTokenProvider;
import com.workplace.global.tenant.TenantContext;
import com.workplace.issue.dto.CreateIssueRequest;
import com.workplace.issue.service.IssueService;
import com.workplace.project.dto.AddMemberRequest;
import com.workplace.project.dto.CreateProjectRequest;
import com.workplace.project.service.ProjectService;
import com.workplace.support.IntegrationTestBase;
import com.workplace.support.TestFixtures;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import org.jooq.DSLContext;
import org.jooq.Record2;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.http.MediaType;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.ResultActions;
import org.springframework.test.web.servlet.request.MockHttpServletRequestBuilder;
import org.springframework.transaction.annotation.Transactional;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.ObjectMapper;

/**
 * WP-2306 이슈 예상·남은 시간과 작업 기록 — 예상 PATCH, 기록 추가·고치기·지우기, 쓴/남은 계산, 권한(남긴 사람·프로젝트 관리자), 다른 이슈 기록 404,
 * 입력 검사, 이력.
 *
 * <p>프로젝트 셋: TW(TEAM — alice 소유, bob·dave 구성원), TO(OPEN — alice 소유, carol 은 비구성원
 * 보고자). @Transactional 이라 요청이 테스트 트랜잭션에 합류하고 끝나면 롤백된다.
 */
@Transactional
class IssueWorklogApiTest extends IntegrationTestBase {

  @Autowired MockMvc mvc;
  @Autowired ObjectMapper om;
  @Autowired DSLContext dsl;
  @Autowired JwtTokenProvider jwt;
  @Autowired ProjectService projectService;
  @Autowired IssueService issueService;

  private long alice;
  private long bob;
  private long dave;
  private long carol;
  private String tw;
  private String to;
  private int tw1;
  private int tw2;
  private int to1;

  @BeforeEach
  void seed() {
    TenantContext.set(1L);
    alice = user();
    bob = user();
    dave = user();
    carol = user();
    tw = uniqueProjectKey("TW");
    projectService.create(alice, new CreateProjectRequest(tw, "시간 기록 TW", "x"));
    projectService.addMember(alice, tw, new AddMemberRequest(bob, "MEMBER"));
    projectService.addMember(alice, tw, new AddMemberRequest(dave, "MEMBER"));
    to = uniqueProjectKey("TO");
    projectService.create(alice, new CreateProjectRequest(to, "시간 기록 TO", "x", "OPEN"));
    tw1 = newIssue(alice, tw, "TW 첫째");
    tw2 = newIssue(alice, tw, "TW 둘째");
    to1 = newIssue(carol, to, "TO 접수");
  }

  @AfterEach
  void clearTenant() {
    TenantContext.clear();
  }

  /** 예상 480분에 180·150분을 남기면 쓴 330·남은 150. 기록 목록은 최신(날짜 내림차순) 먼저. 목록 검색 항목도 같은 값을 싣는다. */
  @Test
  void estimate_and_worklogs_compute_spent_and_remaining() throws Exception {
    patchIssue(alice, tw, tw1, Map.of("estimateMinutes", 480)).andExpect(status().isOk());
    JsonNode first =
        json(
            addLog(bob, tw, tw1, worklog("2026-12-01", 180, "원인 찾기", null))
                .andExpect(status().isCreated()));
    assertThat(first.get("minutes").asInt()).isEqualTo(180);
    assertThat(first.get("note").asString()).isEqualTo("원인 찾기");
    assertThat(first.get("workDate").asString()).isEqualTo("2026-12-01");
    assertThat(first.get("author").get("username").asString()).isNotBlank();
    assertThat(first.get("canEdit").asBoolean()).isTrue();
    assertThat(first.get("canDelete").asBoolean()).isTrue();
    assertThat(first.get("createdAt").isNull()).isFalse();
    addLog(bob, tw, tw1, worklog("2026-12-02", 150, null, null)).andExpect(status().isCreated());

    JsonNode summary = detail(alice, tw, tw1).get("summary");
    assertThat(summary.get("estimateMinutes").asInt()).isEqualTo(480);
    assertThat(summary.get("spentMinutes").asInt()).isEqualTo(330);
    assertThat(summary.get("remainingMinutes").asInt()).isEqualTo(150);

    JsonNode logs = json(listLogs(alice, tw, tw1).andExpect(status().isOk()));
    assertThat(logs).hasSize(2);
    assertThat(logs.get(0).get("minutes").asInt()).isEqualTo(150);
    assertThat(logs.get(0).get("note").isNull()).isTrue();
    assertThat(logs.get(1).get("minutes").asInt()).isEqualTo(180);

    // 목록(검색) 항목도 쓴 시간을 한 번에 모아 싣는다 — 기록 없는 이슈는 0, 예상 없으면 남은 null.
    JsonNode items =
        json(call(get("/api/v1/projects/" + tw + "/issues"), alice).andExpect(status().isOk()))
            .get("items");
    for (JsonNode item : items) {
      if (item.get("number").asInt() == tw1) {
        assertThat(item.get("spentMinutes").asInt()).isEqualTo(330);
        assertThat(item.get("remainingMinutes").asInt()).isEqualTo(150);
      } else {
        assertThat(item.get("spentMinutes").asInt()).isZero();
        assertThat(item.get("remainingMinutes").isNull()).isTrue();
      }
    }

    // 프로젝트 페이지 목록(IssueService.list)도 같은 값을 싣는다.
    var page = issueService.list(alice, tw, 0, 50).content();
    var row = page.stream().filter(r -> r.number() == tw1).findFirst().orElseThrow();
    assertThat(row.spentMinutes()).isEqualTo(330);
    assertThat(row.remainingMinutes()).isEqualTo(150);
  }

  /** 저장된 남은 값은 기록을 지우면 지운 분만큼 되돌아오고, 분을 고치면 차이만큼 조정된다. */
  @Test
  void remaining_is_restored_on_delete_and_adjusted_on_edit() throws Exception {
    patchIssue(alice, tw, tw1, Map.of("estimateMinutes", 480, "remainingMinutes", 480))
        .andExpect(status().isOk());
    long id =
        json(addLog(bob, tw, tw1, worklog("2026-12-01", 300, null, null))
                .andExpect(status().isCreated()))
            .get("id")
            .asLong();
    assertThat(summary(tw, tw1).get("remainingMinutes").asInt()).isEqualTo(180);
    deleteLog(bob, tw, tw1, id).andExpect(status().isNoContent());
    assertThat(summary(tw, tw1).get("remainingMinutes").asInt()).isEqualTo(480);

    long id2 =
        json(addLog(bob, tw, tw1, worklog("2026-12-01", 300, null, null))
                .andExpect(status().isCreated()))
            .get("id")
            .asLong();
    updateLog(bob, tw, tw1, id2, Map.of("minutes", 60)).andExpect(status().isOk());
    assertThat(summary(tw, tw1).get("remainingMinutes").asInt()).isEqualTo(420);
  }

  /**
   * 사람이 예상보다 크게 정한 남은 값(예상 8h·남은 20h)은 보정이 깎지 않는다 — 메모만 고치면 그대로, 1h 기록이면 19h, 그 기록을 지우면 20h 로
   * 돌아온다(리뷰 지적 — 예전에는 예상 8h 로 말없이 깎였다).
   */
  @Test
  void remaining_above_estimate_is_not_clamped_by_worklogs() throws Exception {
    patchIssue(alice, tw, tw1, Map.of("estimateMinutes", 480)).andExpect(status().isOk());
    patchIssue(alice, tw, tw1, Map.of("remainingMinutes", 1200)).andExpect(status().isOk());
    assertThat(summary(tw, tw1).get("remainingMinutes").asInt()).isEqualTo(1200);
    long id =
        json(addLog(bob, tw, tw1, worklog("2026-12-01", 60, "처음", null))
                .andExpect(status().isCreated()))
            .get("id")
            .asLong();
    assertThat(summary(tw, tw1).get("remainingMinutes").asInt()).isEqualTo(1140);

    // 메모만 고침(분 그대로) — 남은 값은 손대지 않는다.
    updateLog(bob, tw, tw1, id, Map.of("note", "메모만")).andExpect(status().isOk());
    assertThat(summary(tw, tw1).get("remainingMinutes").asInt()).isEqualTo(1140);

    // 지우면 지운 분만큼 되돌아오되, 지금 값이 예상보다 커도 예상으로 깎이지 않는다.
    deleteLog(bob, tw, tw1, id).andExpect(status().isNoContent());
    assertThat(summary(tw, tw1).get("remainingMinutes").asInt()).isEqualTo(1200);
  }

  /** 예상 안쪽의 남은 값은 되돌릴 때 예상을 넘지 않는다(예상 8h·남은 7h 에서 2h 기록을 지우면 8h). */
  @Test
  void remaining_restore_is_capped_at_estimate() throws Exception {
    patchIssue(alice, tw, tw1, Map.of("estimateMinutes", 480, "remainingMinutes", 420))
        .andExpect(status().isOk());
    long id =
        json(addLog(bob, tw, tw1, worklog("2026-12-01", 120, null, 420))
                .andExpect(status().isCreated()))
            .get("id")
            .asLong();
    assertThat(summary(tw, tw1).get("remainingMinutes").asInt()).isEqualTo(420);
    deleteLog(bob, tw, tw1, id).andExpect(status().isNoContent());
    assertThat(summary(tw, tw1).get("remainingMinutes").asInt()).isEqualTo(480);
  }

  /** 기록에 남은 시간을 주면 그 값으로 저장되고, 다음 기록(남은 없음)은 저장된 남은 값에서 이번 분만큼 줄인다. */
  @Test
  void worklog_with_remaining_overrides() throws Exception {
    patchIssue(alice, tw, tw1, Map.of("estimateMinutes", 480)).andExpect(status().isOk());
    addLog(bob, tw, tw1, worklog("2026-12-01", 180, null, null)).andExpect(status().isCreated());
    addLog(bob, tw, tw1, worklog("2026-12-02", 150, null, null)).andExpect(status().isCreated());

    addLog(bob, tw, tw1, worklog("2026-12-03", 30, null, 180)).andExpect(status().isCreated());
    assertThat(summary(tw, tw1).get("remainingMinutes").asInt()).isEqualTo(180);

    addLog(bob, tw, tw1, worklog("2026-12-03", 60, null, null)).andExpect(status().isCreated());
    JsonNode s = summary(tw, tw1);
    assertThat(s.get("remainingMinutes").asInt()).isEqualTo(120);
    assertThat(s.get("spentMinutes").asInt()).isEqualTo(420);

    // 저장된 남은 값보다 많이 쓰면 0 에서 멈춘다.
    addLog(bob, tw, tw1, worklog("2026-12-03", 500, null, null)).andExpect(status().isCreated());
    assertThat(summary(tw, tw1).get("remainingMinutes").asInt()).isZero();
  }

  /** 예상을 지우면 저장된 남은 값도 지워져 남은 표시가 사라진다. 예상을 바꾸면 남은 값은 새 예상 기준 계산값이 된다. */
  @Test
  void clear_estimate_clears_remaining() throws Exception {
    patchIssue(alice, tw, tw1, Map.of("estimateMinutes", 480)).andExpect(status().isOk());
    addLog(bob, tw, tw1, worklog("2026-12-01", 60, null, 300)).andExpect(status().isCreated());
    assertThat(summary(tw, tw1).get("remainingMinutes").asInt()).isEqualTo(300);

    // 예상 변경 — 저장된 남은 값(300)을 지우고 600 − 60 = 540.
    patchIssue(alice, tw, tw1, Map.of("estimateMinutes", 600)).andExpect(status().isOk());
    assertThat(summary(tw, tw1).get("remainingMinutes").asInt()).isEqualTo(540);

    // 같은 요청에 남은 값을 함께 주면 그 값.
    patchIssue(alice, tw, tw1, Map.of("estimateMinutes", 700, "remainingMinutes", 100))
        .andExpect(status().isOk());
    assertThat(summary(tw, tw1).get("remainingMinutes").asInt()).isEqualTo(100);

    patchIssue(alice, tw, tw1, Map.of("clearEstimate", true)).andExpect(status().isOk());
    JsonNode s = summary(tw, tw1);
    assertThat(s.get("estimateMinutes").isNull()).isTrue();
    assertThat(s.get("remainingMinutes").isNull()).isTrue();
    assertThat(s.get("spentMinutes").asInt()).isEqualTo(60);
    Record2<Integer, Integer> stored =
        dsl.select(ISSUE.ESTIMATE_MINUTES, ISSUE.REMAINING_MINUTES)
            .from(ISSUE)
            .where(ISSUE.ID.eq(issueId(tw, tw1)))
            .fetchOne();
    assertThat(stored.value1()).isNull();
    assertThat(stored.value2()).isNull();

    // 남은 값만 직접 고치고(remainingMinutes) 지울 수도 있다(clearRemaining).
    patchIssue(alice, tw, tw1, Map.of("estimateMinutes", 120, "remainingMinutes", 30))
        .andExpect(status().isOk());
    patchIssue(alice, tw, tw1, Map.of("clearRemaining", true)).andExpect(status().isOk());
    assertThat(summary(tw, tw1).get("remainingMinutes").asInt()).isEqualTo(60);
  }

  /** 다른 구성원은 남의 기록을 고치거나 지울 수 없다. 프로젝트 관리자(OWNER)는 지울 수 있지만 고칠 수는 없다. */
  @Test
  void other_member_cannot_edit_or_delete_but_owner_can_delete() throws Exception {
    long id =
        json(addLog(bob, tw, tw1, worklog("2026-12-01", 90, "bob 기록", null))
                .andExpect(status().isCreated()))
            .get("id")
            .asLong();

    updateLog(dave, tw, tw1, id, Map.of("minutes", 30)).andExpect(status().isForbidden());
    deleteLog(dave, tw, tw1, id).andExpect(status().isForbidden());

    JsonNode asDave = json(listLogs(dave, tw, tw1).andExpect(status().isOk())).get(0);
    assertThat(asDave.get("canEdit").asBoolean()).isFalse();
    assertThat(asDave.get("canDelete").asBoolean()).isFalse();
    JsonNode asOwner = json(listLogs(alice, tw, tw1).andExpect(status().isOk())).get(0);
    assertThat(asOwner.get("canEdit").asBoolean()).isFalse();
    assertThat(asOwner.get("canDelete").asBoolean()).isTrue();

    updateLog(alice, tw, tw1, id, Map.of("minutes", 30)).andExpect(status().isForbidden());

    // 남긴 사람은 고칠 수 있다 — 메모 지우기(clearNote)와 남은 값 함께.
    JsonNode updated =
        json(
            updateLog(bob, tw, tw1, id, Map.of("minutes", 120, "clearNote", true))
                .andExpect(status().isOk()));
    assertThat(updated.get("minutes").asInt()).isEqualTo(120);
    assertThat(updated.get("note").isNull()).isTrue();

    deleteLog(alice, tw, tw1, id).andExpect(status().isNoContent());
    assertThat(json(listLogs(alice, tw, tw1)).size()).isZero();
  }

  /** 다른 이슈·다른 프로젝트 경로로 기록 id 를 부르면 404 — 남의 기록을 건드리지 못한다. */
  @Test
  void worklog_of_other_issue_is_404() throws Exception {
    long id =
        json(addLog(bob, tw, tw1, worklog("2026-12-01", 90, null, null))
                .andExpect(status().isCreated()))
            .get("id")
            .asLong();
    updateLog(bob, tw, tw2, id, Map.of("minutes", 30)).andExpect(status().isNotFound());
    deleteLog(bob, tw, tw2, id).andExpect(status().isNotFound());
    // OPEN 프로젝트 이슈(alice 가 소유자) 경로로도 404.
    updateLog(alice, to, to1, id, Map.of("minutes", 30)).andExpect(status().isNotFound());
    deleteLog(alice, to, to1, id).andExpect(status().isNotFound());
    updateLog(bob, tw, tw1, 999_999_999L, Map.of("minutes", 30)).andExpect(status().isNotFound());
    assertThat(summary(tw, tw1).get("spentMinutes").asInt()).isEqualTo(90);
  }

  /** 0 이하·7일(10080분) 초과·날짜 없음은 400 — 아무것도 저장하지 않는다. 예상 0 이하·남은 음수도 400. */
  @Test
  void invalid_minutes_400() throws Exception {
    addLog(bob, tw, tw1, worklog("2026-12-01", 0, null, null)).andExpect(status().isBadRequest());
    addLog(bob, tw, tw1, worklog("2026-12-01", -5, null, null)).andExpect(status().isBadRequest());
    addLog(bob, tw, tw1, worklog("2026-12-01", 10081, null, null))
        .andExpect(status().isBadRequest());
    addLog(bob, tw, tw1, worklog(null, 30, null, null)).andExpect(status().isBadRequest());
    addLog(bob, tw, tw1, worklog("2026-12-01", 30, null, -1)).andExpect(status().isBadRequest());
    assertThat(json(listLogs(bob, tw, tw1)).size()).isZero();

    long id =
        json(addLog(bob, tw, tw1, worklog("2026-12-01", 10080, null, null))
                .andExpect(status().isCreated()))
            .get("id")
            .asLong();
    updateLog(bob, tw, tw1, id, Map.of("minutes", 0)).andExpect(status().isBadRequest());

    patchIssue(alice, tw, tw1, Map.of("estimateMinutes", 0)).andExpect(status().isBadRequest());
    patchIssue(alice, tw, tw1, Map.of("remainingMinutes", -1)).andExpect(status().isBadRequest());
    // 한 값 최대 9999시간(599940분) — 넘으면 400, 딱 상한은 통과(WP-2306).
    patchIssue(alice, tw, tw1, Map.of("estimateMinutes", 599941))
        .andExpect(status().isBadRequest());
    patchIssue(alice, tw, tw1, Map.of("remainingMinutes", 599941))
        .andExpect(status().isBadRequest());
    patchIssue(alice, tw, tw1, Map.of("estimateMinutes", 599940)).andExpect(status().isOk());
  }

  /** OPEN 프로젝트의 비구성원 보고자는 내용만 고칠 수 있다 — 예상·남은 시간과 기록은 403. */
  @Test
  void non_member_reporter_cannot_set_estimate() throws Exception {
    patchIssue(carol, to, to1, Map.of("estimateMinutes", 60)).andExpect(status().isForbidden());
    patchIssue(carol, to, to1, Map.of("clearEstimate", true)).andExpect(status().isForbidden());
    patchIssue(carol, to, to1, Map.of("remainingMinutes", 60)).andExpect(status().isForbidden());
    addLog(carol, to, to1, worklog("2026-12-01", 30, null, null)).andExpect(status().isForbidden());
    // 읽기는 된다(OPEN).
    listLogs(carol, to, to1).andExpect(status().isOk());
  }

  /** 예상 변경·기록 추가·고침·지움이 이력에 남는다(값은 분 문자열). */
  @Test
  void history_records_estimate_and_worklogs() throws Exception {
    patchIssue(alice, tw, tw1, Map.of("estimateMinutes", 480)).andExpect(status().isOk());
    long id =
        json(addLog(bob, tw, tw1, worklog("2026-12-01", 180, null, null))
                .andExpect(status().isCreated()))
            .get("id")
            .asLong();
    updateLog(bob, tw, tw1, id, Map.of("minutes", 200)).andExpect(status().isOk());
    deleteLog(bob, tw, tw1, id).andExpect(status().isNoContent());

    assertThat(history(tw1, "ESTIMATE_CHANGED")).containsExactly(List.of("null", "480"));
    assertThat(history(tw1, "WORKLOG_ADDED")).containsExactly(List.of("null", "180"));
    assertThat(history(tw1, "WORKLOG_UPDATED")).containsExactly(List.of("180", "200"));
    assertThat(history(tw1, "WORKLOG_DELETED")).containsExactly(List.of("200", "null"));

    // 바뀐 게 없는 고침(같은 값)은 이력을 남기지 않는다.
    long again =
        json(addLog(bob, tw, tw1, worklog("2026-12-01", 60, "메모", null))).get("id").asLong();
    updateLog(bob, tw, tw1, again, Map.of("minutes", 60)).andExpect(status().isOk());
    assertThat(history(tw1, "WORKLOG_UPDATED")).hasSize(1);
    // 같은 예상 값 재전송도 이력 없음.
    patchIssue(alice, tw, tw1, Map.of("estimateMinutes", 480)).andExpect(status().isOk());
    assertThat(history(tw1, "ESTIMATE_CHANGED")).hasSize(1);
  }

  /** 상세의 viewerCanLogTime — 구성원 true, OPEN 비구성원 보고자 false. */
  @Test
  void viewer_can_log_time_flag() throws Exception {
    assertThat(detail(bob, tw, tw1).get("viewerCanLogTime").asBoolean()).isTrue();
    assertThat(detail(alice, to, to1).get("viewerCanLogTime").asBoolean()).isTrue();
    assertThat(detail(carol, to, to1).get("viewerCanLogTime").asBoolean()).isFalse();
  }

  // ── 헬퍼 ────────────────────────────────────────────────────────────────────────────────

  private long user() {
    long id = withMembership(TestFixtures.createHuman(dsl));
    TestFixtures.grantRole(dsl, id, "USER");
    return id;
  }

  private int newIssue(long caller, String projectKey, String title) {
    return issueService
        .create(
            caller,
            projectKey,
            new CreateIssueRequest(title, null, null, null, null, null, null, null))
        .number();
  }

  private long issueId(String projectKey, int number) {
    return dsl.select(ISSUE.ID)
        .from(ISSUE)
        .join(PROJECT)
        .on(PROJECT.ID.eq(ISSUE.PROJECT_ID))
        .where(PROJECT.KEY.eq(projectKey).and(ISSUE.NUMBER.eq(number)))
        .fetchOne(ISSUE.ID);
  }

  /** TW 이슈의 해당 종류 이력 [from, to] 들(null 은 "null" 문자열로). */
  private List<List<String>> history(int number, String eventType) {
    return dsl.select(ISSUE_HISTORY.FROM_VALUE, ISSUE_HISTORY.TO_VALUE)
        .from(ISSUE_HISTORY)
        .where(
            ISSUE_HISTORY
                .ISSUE_ID
                .eq(issueId(tw, number))
                .and(ISSUE_HISTORY.EVENT_TYPE.eq(eventType)))
        .orderBy(ISSUE_HISTORY.ID)
        .fetch(r -> List.of(String.valueOf(r.value1()), String.valueOf(r.value2())));
  }

  private Map<String, Object> worklog(
      String workDate, int minutes, String note, Integer remainingMinutes) {
    Map<String, Object> m = new LinkedHashMap<>();
    m.put("workDate", workDate);
    m.put("minutes", minutes);
    m.put("note", note);
    m.put("remainingMinutes", remainingMinutes);
    return m;
  }

  private String logsPath(String projectKey, int number) {
    return "/api/v1/projects/" + projectKey + "/issues/" + number + "/worklogs";
  }

  private ResultActions patchIssue(
      long caller, String projectKey, int number, Map<String, Object> body) throws Exception {
    return call(
        patch("/api/v1/projects/" + projectKey + "/issues/" + number)
            .content(om.writeValueAsString(body)),
        caller);
  }

  private ResultActions addLog(long caller, String projectKey, int number, Map<String, Object> body)
      throws Exception {
    return call(post(logsPath(projectKey, number)).content(om.writeValueAsString(body)), caller);
  }

  private ResultActions updateLog(
      long caller, String projectKey, int number, long id, Map<String, Object> body)
      throws Exception {
    return call(
        patch(logsPath(projectKey, number) + "/" + id).content(om.writeValueAsString(body)),
        caller);
  }

  private ResultActions deleteLog(long caller, String projectKey, int number, long id)
      throws Exception {
    return call(delete(logsPath(projectKey, number) + "/" + id), caller);
  }

  private ResultActions listLogs(long caller, String projectKey, int number) throws Exception {
    return call(get(logsPath(projectKey, number)), caller);
  }

  private JsonNode detail(long caller, String projectKey, int number) throws Exception {
    return json(
        call(get("/api/v1/projects/" + projectKey + "/issues/" + number), caller)
            .andExpect(status().isOk()));
  }

  private JsonNode summary(String projectKey, int number) throws Exception {
    return detail(alice, projectKey, number).get("summary");
  }

  private JsonNode json(ResultActions r) throws Exception {
    return om.readTree(r.andReturn().getResponse().getContentAsString());
  }

  private ResultActions call(MockHttpServletRequestBuilder req, long caller) throws Exception {
    req.header("Authorization", "Bearer " + jwt.generateAccessToken(caller, "u-" + caller, 1L))
        .contentType(MediaType.APPLICATION_JSON);
    ResultActions r = mvc.perform(req);
    TenantContext.set(1L);
    return r;
  }
}
