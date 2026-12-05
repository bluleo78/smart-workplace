package com.workplace.issue;

import static com.workplace.jooq.Tables.CYCLE;
import static com.workplace.jooq.Tables.ISSUE;
import static com.workplace.jooq.Tables.ISSUE_TYPE_DEF;
import static com.workplace.jooq.Tables.PROJECT_STATUS;
import static org.assertj.core.api.Assertions.assertThat;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;

import com.workplace.global.security.JwtTokenProvider;
import com.workplace.issue.MeIssuesTestFixtures.ProjectRef;
import com.workplace.issue.dto.IssueResponse;
import com.workplace.issue.repository.IssueCycleRepository;
import com.workplace.issue.service.IssueSearchService;
import com.workplace.support.IntegrationTestBase;
import java.nio.charset.StandardCharsets;
import java.time.Instant;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import org.jooq.DSLContext;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.mock.web.MockHttpServletResponse;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.transaction.annotation.Transactional;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.ObjectMapper;

/**
 * WP-2316: /me/issues 의 project(여러 프로젝트 키) 필터와 프로젝트별 총계(group-counts?groupBy=project). 키
 * 정규화(공백·대소문자·빈 값), 볼 수 없는 키의 조용한 0건, 정렬 경로 적용, projectKey 우선, 총계의 필터 적용·0건 프로젝트 제외·groupBy 검증을 본다.
 */
@Transactional
class MeIssuesProjectFilterTest extends IntegrationTestBase {

  @Autowired IssueSearchService searchService;
  @Autowired MeIssuesTestFixtures fx;
  @Autowired MockMvc mvc;
  @Autowired ObjectMapper om;
  @Autowired JwtTokenProvider jwtTokenProvider;
  @Autowired DSLContext dsl;
  @Autowired IssueCycleRepository issueCycleRepository;

  private static final Instant T0 = Instant.parse("2026-10-01T00:00:00Z");

  /** 검색 결과의 프로젝트 키 집합(중복 제거) — 어느 프로젝트의 이슈가 나왔는지만 본다. */
  private List<String> keysOf(long caller, Map<String, String> params) {
    return searchService.searchMine(caller, params).items().stream()
        .map(i -> i.projectKey())
        .distinct()
        .toList();
  }

  @Test
  void projectFilter_twoKeys_returnsOnlyThoseProjects() {
    var s = fx.twoProjectsOneForeign();
    var res =
        searchService.searchMine(
            s.callerId(), Map.of("project", s.projectAKey() + "," + s.projectBKey()));
    assertThat(res.items())
        .extracting(i -> i.projectKey())
        .containsExactlyInAnyOrder(s.projectAKey(), s.projectBKey());
  }

  @Test
  void projectFilter_normalizesCaseSpacesAndBlanks() {
    var s = fx.twoProjectsOneForeign();
    String a = s.projectAKey();
    var res =
        searchService.searchMine(
            s.callerId(), Map.of("project", " " + a.toLowerCase() + " , " + a + ",,"));
    assertThat(res.items()).extracting(i -> i.projectKey()).containsExactly(a);

    var all = searchService.searchMine(s.callerId(), Map.of("project", ""));
    assertThat(all.items())
        .extracting(i -> i.projectKey())
        .contains(s.projectAKey(), s.projectBKey());
  }

  @Test
  void projectFilter_foreignKey_returnsEmptyNotError() {
    var s = fx.twoProjectsOneForeign();
    var res = searchService.searchMine(s.callerId(), Map.of("project", s.projectCKey()));
    assertThat(res.items()).isEmpty();
  }

  @Test
  void projectFilter_appliesToSortedPath() {
    var s = fx.twoProjectsOneForeign();
    var res =
        searchService.searchMine(
            s.callerId(),
            Map.of("project", s.projectBKey(), "sort", "priority", "direction", "desc"));
    assertThat(res.items()).extracting(i -> i.projectKey()).containsExactly(s.projectBKey());
  }

  @Test
  void projectFilter_projectKeyWins() {
    var s = fx.twoProjectsOneForeign();
    var res =
        searchService.searchMine(
            s.callerId(), Map.of("projectKey", s.projectAKey(), "project", s.projectBKey()));
    assertThat(res.items()).extracting(i -> i.projectKey()).containsExactly(s.projectAKey());
  }

  @Test
  void groupCounts_byProject_countsPerKeyWithFilters() throws Exception {
    long me = fx.loginUser("pf");
    ProjectRef a = fx.project(me, "A");
    ProjectRef b = fx.project(me, "B");
    long a1 = fx.issue(a, "a1", me, me, null, null, T0);
    fx.issue(a, "a2", me, me, null, null, T0.plusSeconds(60));
    fx.issue(a, "a3", me, me, null, null, T0.plusSeconds(120));
    fx.issue(b, "b1", me, me, null, null, T0);
    fx.issue(b, "b2", me, me, null, null, T0.plusSeconds(60));
    dsl.update(ISSUE).set(ISSUE.PRIORITY, "HIGH").where(ISSUE.ID.eq(a1)).execute();

    String base = "/api/v1/me/issues/group-counts?groupBy=project";
    assertThat(counts(me, base)).containsEntry(a.key(), 3).containsEntry(b.key(), 2);
    assertThat(counts(me, base + "&priority=HIGH")).isEqualTo(Map.of(a.key(), 1));
    assertThat(counts(me, base + "&project=" + b.key())).isEqualTo(Map.of(b.key(), 2));
    assertThat(counts(me, base + "&project=ZZZNONE")).isEmpty();
    // 키 오름차순
    assertThat(new ArrayList<>(counts(me, base).keySet())).isSorted();
  }

  @Test
  void groupCounts_unknownGroupBy_400() throws Exception {
    long me = fx.loginUser("pf");
    // WP-2317: status·priority·assignee 는 지원한다 — 지원 밖은 reporter 같은 값.
    assertThat(perform(me, "/api/v1/me/issues/group-counts?groupBy=reporter").getStatus())
        .isEqualTo(400);
    assertThat(perform(me, "/api/v1/me/issues/group-counts").getStatus()).isEqualTo(400);
    // WP-2316 리뷰 — 커서 오류가 아니라 groupBy 파라미터 오류(errors.groupBy)로 알린다.
    var res = perform(me, "/api/v1/me/issues/group-counts?groupBy=reporter");
    JsonNode body = om.readTree(res.getContentAsString(StandardCharsets.UTF_8));
    assertThat(body.get("errors").get("groupBy").asString()).contains("project");
  }

  /** WP-2317 — 두 프로젝트의 같은 이름 사용자 정의 상태는 한 그룹으로 합쳐 센다(대소문자만 달라도). */
  @Test
  void groupCounts_byStatus_merges_same_name_across_projects() throws Exception {
    long me = fx.loginUser("gs");
    ProjectRef a = fx.project(me, "A");
    ProjectRef b = fx.project(me, "B");
    for (int i = 0; i < 2; i++) {
      long id = fx.issue(a, "a" + i, me, me, null, null, T0);
      moveTo(id, a, "리뷰대기");
    }
    for (int i = 0; i < 3; i++) {
      long id = fx.issue(b, "b" + i, me, me, null, null, T0);
      moveTo(id, b, "리뷰대기");
    }
    var counts = countsBy(me, "/api/v1/me/issues/group-counts?groupBy=status", "status");
    assertThat(counts).containsEntry("리뷰대기", 5);
  }

  /** WP-2317 — 담당자(미지정 null 키 포함)·우선순위 총계. */
  @Test
  void groupCounts_byAssignee_and_priority() throws Exception {
    long me = fx.loginUser("ga");
    ProjectRef a = fx.project(me, "A");
    ProjectRef b = fx.project(me, "B");
    long a1 = fx.issue(a, "a1", me, me, null, null, T0);
    fx.issue(a, "a2", me, null, null, null, T0);
    fx.issue(b, "b1", me, me, null, null, T0);
    dsl.update(ISSUE).set(ISSUE.PRIORITY, "HIGH").where(ISSUE.ID.eq(a1)).execute();

    var byAssignee = countsBy(me, "/api/v1/me/issues/group-counts?groupBy=assignee", "assignee");
    assertThat(byAssignee).containsEntry(String.valueOf(me), 2).containsEntry(null, 1);
    var byPriority = countsBy(me, "/api/v1/me/issues/group-counts?groupBy=priority", "priority");
    assertThat(byPriority).containsEntry("HIGH", 1).containsEntry("MID", 2);
  }

  /** WP-2317 — statusName 정렬은 프로젝트가 달라도 같은 이름 상태를 쪽을 넘어 이웃하게 둔다. */
  @Test
  void sort_statusName_keeps_same_name_contiguous_across_pages() {
    long me = fx.loginUser("sn");
    ProjectRef a = fx.project(me, "A");
    ProjectRef b = fx.project(me, "B");
    for (int i = 0; i < 3; i++) {
      long x = fx.issue(a, "a" + i, me, me, null, null, T0.plusSeconds(i * 2L));
      moveTo(x, a, i % 2 == 0 ? "가나" : "다라");
      long y = fx.issue(b, "b" + i, me, me, null, null, T0.plusSeconds(i * 2L + 1));
      moveTo(y, b, i % 2 == 0 ? "가나" : "다라");
    }
    var items = readAllPages(me, Map.of("sort", "statusName", "direction", "asc", "size", "2"));
    assertThat(items).hasSize(6);
    List<String> runs = new ArrayList<>();
    for (var it : items) {
      String n = it.statusName();
      if (runs.isEmpty() || !runs.get(runs.size() - 1).equals(n)) runs.add(n);
    }
    assertThat(runs).containsExactly("가나", "다라");
  }

  /** 정렬 경로로 모든 쪽을 이어 읽는다 — 다음 커서를 따라가며 쪽마다 size 건씩 받는다. */
  private List<IssueResponse> readAllPages(long caller, Map<String, String> params) {
    List<IssueResponse> out = new ArrayList<>();
    String cursor = null;
    for (int guard = 0; guard < 50; guard++) {
      var p = new HashMap<>(params);
      if (cursor != null) p.put("cursor", cursor);
      var res = searchService.searchMine(caller, p);
      out.addAll(res.items());
      if (!res.hasMore()) return out;
      cursor = res.nextCursor();
    }
    throw new AssertionError("쪽이 끝나지 않는다");
  }

  /**
   * WP-2316 리뷰 — 「모든 이슈」 프로젝트 묶음은 sort=project 를 맨 앞에 붙인다. 수정 시각이 프로젝트끼리 엇갈려도 쪽을 넘어서 한 프로젝트 행이
   * 연속이고(키 오름차순), 중복·누락이 없다. 묶음 안은 뒤 키(없으면 최근 수정 순)를 따른다.
   */
  @Test
  void projectSort_keepsProjectRowsContiguousAcrossPages() {
    long me = fx.loginUser("ps");
    ProjectRef a = fx.project(me, "A");
    ProjectRef b = fx.project(me, "B");
    ProjectRef c = fx.project(me, "C");
    List<Long> all = new ArrayList<>();
    // 수정 시각을 프로젝트끼리 번갈아 둔다 — 최근 수정 순이면 A·B·C 가 한 쪽 안에서 섞인다.
    for (int i = 0; i < 4; i++) {
      for (ProjectRef p : List.of(a, b, c)) {
        all.add(fx.issue(p, p.key() + i, me, me, null, null, T0.plusSeconds(i * 10L + all.size())));
      }
    }

    var rows = readAllPages(me, Map.of("sort", "project", "direction", "asc", "size", "2"));
    assertThat(rows).extracting(IssueResponse::id).containsExactlyInAnyOrderElementsOf(all);
    List<String> keys = rows.stream().map(IssueResponse::projectKey).toList();
    assertThat(keys).isSorted();
    // 묶음 안은 동률 깨기(최근 수정 DESC)
    for (ProjectRef p : List.of(a, b, c)) {
      List<Instant> updated =
          rows.stream()
              .filter(r -> r.projectKey().equals(p.key()))
              .map(r -> r.updatedAt())
              .toList();
      assertThat(updated).isSortedAccordingTo(java.util.Comparator.reverseOrder());
    }
  }

  /** WP-2316 리뷰 — 프로젝트 키 뒤의 사용자 정렬(마감 asc)이 묶음 안 순서를 정하고, 쪽을 넘어서도 묶음이 이어진다. */
  @Test
  void projectSort_thenUserSortInsideGroups() {
    long me = fx.loginUser("pu");
    ProjectRef a = fx.project(me, "A");
    ProjectRef b = fx.project(me, "B");
    java.time.LocalDate d0 = java.time.LocalDate.of(2026, 11, 1);
    long a1 = fx.issue(a, "a1", me, me, d0.plusDays(3), null, T0.plusSeconds(50));
    long a2 = fx.issue(a, "a2", me, me, d0.plusDays(1), null, T0);
    long a3 = fx.issue(a, "a3", me, me, null, null, T0.plusSeconds(90));
    long b1 = fx.issue(b, "b1", me, me, d0.plusDays(2), null, T0.plusSeconds(10));
    long b2 = fx.issue(b, "b2", me, me, d0, null, T0.plusSeconds(70));

    var rows =
        readAllPages(me, Map.of("sort", "project,dueDate", "direction", "asc,asc", "size", "2"));
    // a.key < b.key — 프로젝트 순, 그 안은 마감 빠른 순·마감 없음은 맨 뒤.
    List<Long> expected =
        a.key().compareTo(b.key()) < 0 ? List.of(a2, a1, a3, b2, b1) : List.of(b2, b1, a2, a1, a3);
    assertThat(rows).extracting(IssueResponse::id).containsExactlyElementsOf(expected);
  }

  /** 검색 결과의 이슈 id 집합 — 기본 범위 플래그가 무엇을 숨기는지 본다. */
  private List<Long> idsOf(long caller, Map<String, String> params) {
    return searchService.searchMine(caller, new HashMap<>(params)).items().stream()
        .map(IssueResponse::id)
        .toList();
  }

  /** 프로젝트의 이름 붙은 유형(EPIC·SUBTASK)으로 이슈 유형을 바꾼다 — 유형 이름 기준 제외를 보는 시드. */
  private void setType(long issueId, ProjectRef p, String typeName) {
    Long typeId =
        dsl.select(ISSUE_TYPE_DEF.ID)
            .from(ISSUE_TYPE_DEF)
            .where(ISSUE_TYPE_DEF.PROJECT_ID.eq(p.id()).and(ISSUE_TYPE_DEF.NAME.eq(typeName)))
            .fetchOne(ISSUE_TYPE_DEF.ID);
    assertThat(typeId).as(typeName + " 유형").isNotNull();
    dsl.update(ISSUE).set(ISSUE.TYPE_ID, typeId).where(ISSUE.ID.eq(issueId)).execute();
  }

  private long cycle(ProjectRef p, String status) {
    return dsl.insertInto(CYCLE)
        .set(CYCLE.PROJECT_ID, p.id())
        .set(CYCLE.NAME, "c-" + status)
        .set(CYCLE.STATUS, status)
        .returning(CYCLE.ID)
        .fetchOne()
        .getId();
  }

  /** WP-2316 리뷰 — /me/issues 도 프로젝트 목록처럼 hideInactiveClosed 면 활성 사이클 밖 종료 이슈를 숨긴다. */
  @Test
  void hideInactiveClosed_hidesClosedOutsideActiveCycle_acrossProjects() {
    long me = fx.loginUser("hc");
    ProjectRef a = fx.project(me, "A");
    ProjectRef b = fx.project(me, "B");
    long open = fx.issue(a, "open", me, me, null, null, T0);
    long doneOld = fx.issue(a, "done-old", me, me, null, "DONE", T0);
    long canceledOld = fx.issue(b, "canceled-old", me, me, null, "CANCELED", T0);
    long doneActive = fx.issue(b, "done-active", me, me, null, "DONE", T0);
    long donePast = fx.issue(b, "done-past", me, me, null, "DONE", T0);
    issueCycleRepository.add(doneActive, cycle(b, "ACTIVE"));
    issueCycleRepository.add(donePast, cycle(b, "COMPLETED"));

    assertThat(idsOf(me, Map.of("hideInactiveClosed", "true")))
        .containsExactlyInAnyOrder(open, doneActive);
    assertThat(idsOf(me, Map.of()))
        .containsExactlyInAnyOrder(open, doneOld, canceledOld, doneActive, donePast);
    // 정렬 경로도 같은 조건을 쓴다.
    assertThat(idsOf(me, Map.of("hideInactiveClosed", "true", "sort", "priority")))
        .containsExactlyInAnyOrder(open, doneActive);
  }

  /** WP-2316 리뷰 — excludeEpics·excludeSubtasks 는 프로젝트마다 그 이름의 유형을 뺀다(프로젝트 id 없이). */
  @Test
  void excludeEpicsAndSubtasks_excludeByTypeNameAcrossProjects() {
    long me = fx.loginUser("ty");
    ProjectRef a = fx.project(me, "A");
    ProjectRef b = fx.project(me, "B");
    long task = fx.issue(a, "task", me, me, null, null, T0);
    long epicA = fx.issue(a, "epic-a", me, me, null, null, T0);
    long epicB = fx.issue(b, "epic-b", me, me, null, null, T0);
    long subB = fx.issue(b, "sub-b", me, me, null, null, T0);
    setType(epicA, a, "EPIC");
    setType(epicB, b, "EPIC");
    setType(subB, b, "SUBTASK");

    assertThat(idsOf(me, Map.of("excludeEpics", "true"))).containsExactlyInAnyOrder(task, subB);
    assertThat(idsOf(me, Map.of("excludeSubtasks", "true")))
        .containsExactlyInAnyOrder(task, epicA, epicB);
    assertThat(idsOf(me, Map.of("excludeEpics", "true", "excludeSubtasks", "true")))
        .containsExactly(task);
    assertThat(idsOf(me, Map.of())).containsExactlyInAnyOrder(task, epicA, epicB, subB);
  }

  /** WP-2316 리뷰 — 같은 플래그면 프로젝트별 총계가 목록과 어긋나지 않는다. */
  @Test
  void groupCounts_honorDefaultScopeFlags_likeTheList() throws Exception {
    long me = fx.loginUser("gc");
    ProjectRef a = fx.project(me, "A");
    ProjectRef b = fx.project(me, "B");
    fx.issue(a, "open-a", me, me, null, null, T0);
    fx.issue(a, "done-old-a", me, me, null, "DONE", T0);
    long epicB = fx.issue(b, "epic-b", me, me, null, null, T0);
    long subB = fx.issue(b, "sub-b", me, me, null, null, T0);
    fx.issue(b, "open-b", me, me, null, null, T0);
    setType(epicB, b, "EPIC");
    setType(subB, b, "SUBTASK");

    String flags = "hideInactiveClosed=true&excludeEpics=true&excludeSubtasks=true";
    var counts = counts(me, "/api/v1/me/issues/group-counts?groupBy=project&" + flags);
    assertThat(counts).isEqualTo(Map.of(a.key(), 1, b.key(), 1));

    var listed =
        searchService
            .searchMine(
                me,
                new HashMap<>(
                    Map.of(
                        "hideInactiveClosed", "true",
                        "excludeEpics", "true",
                        "excludeSubtasks", "true")))
            .items();
    assertThat(listed).hasSize(counts.values().stream().mapToInt(Integer::intValue).sum());
  }

  private MockHttpServletResponse perform(long user, String url) throws Exception {
    return mvc.perform(
            get(url)
                .header(
                    "Authorization",
                    "Bearer " + jwtTokenProvider.generateAccessToken(user, "user-" + user)))
        .andReturn()
        .getResponse();
  }

  /** group-counts 응답을 key → count 맵(응답 순서 유지)으로 읽는다. */
  private Map<String, Integer> counts(long user, String url) throws Exception {
    var res = perform(user, url);
    String body = res.getContentAsString(StandardCharsets.UTF_8);
    assertThat(res.getStatus()).as(body).isEqualTo(200);
    JsonNode json = om.readTree(body);
    assertThat(json.get("groupBy").asString()).isEqualTo("project");
    Map<String, Integer> out = new LinkedHashMap<>();
    json.get("groups").forEach(g -> out.put(g.get("key").asString(), g.get("count").asInt()));
    return out;
  }

  /** WP-2317 — 지정한 groupBy 의 총계를 key → count 맵으로 읽는다(null 키 허용). */
  private Map<String, Integer> countsBy(long user, String url, String groupBy) throws Exception {
    var res = perform(user, url);
    String body = res.getContentAsString(StandardCharsets.UTF_8);
    assertThat(res.getStatus()).as(body).isEqualTo(200);
    JsonNode json = om.readTree(body);
    assertThat(json.get("groupBy").asString()).isEqualTo(groupBy);
    Map<String, Integer> out = new LinkedHashMap<>();
    json.get("groups")
        .forEach(
            g ->
                out.put(
                    g.get("key").isNull() ? null : g.get("key").asString(),
                    g.get("count").asInt()));
    return out;
  }

  /** WP-2317 — 프로젝트의 사용자 정의 상태(없으면 만든다)로 이슈를 옮긴다. 같은 이름 상태는 프로젝트당 하나라 이슈마다 새로 만들지 않는다. */
  private void moveTo(long issueId, ProjectRef p, String statusName) {
    Long sid =
        dsl.select(PROJECT_STATUS.ID)
            .from(PROJECT_STATUS)
            .where(PROJECT_STATUS.PROJECT_ID.eq(p.id()).and(PROJECT_STATUS.NAME.eq(statusName)))
            .fetchOne(PROJECT_STATUS.ID);
    if (sid == null) {
      fx.moveToCustomStatus(issueId, p, statusName, "IN_PROGRESS", "gray");
      return;
    }
    dsl.update(ISSUE)
        .set(ISSUE.STATUS_ID, sid)
        .set(ISSUE.STATUS, "IN_PROGRESS")
        .where(ISSUE.ID.eq(issueId))
        .execute();
  }
}
