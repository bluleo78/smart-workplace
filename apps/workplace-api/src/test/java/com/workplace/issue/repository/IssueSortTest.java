package com.workplace.issue.repository;

import static com.workplace.jooq.Tables.ISSUE;
import static com.workplace.jooq.Tables.ISSUE_ASSIGNEE;
import static com.workplace.jooq.Tables.ISSUE_WORKLOG;
import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;

import com.workplace.global.security.JwtTokenProvider;
import com.workplace.issue.MeIssuesTestFixtures;
import com.workplace.issue.MeIssuesTestFixtures.ProjectRef;
import com.workplace.issue.dto.IssueCursor;
import com.workplace.issue.dto.IssueResponse;
import com.workplace.issue.dto.IssueSearchResponse;
import com.workplace.issue.dto.IssueSortCursor;
import com.workplace.issue.exception.InvalidCursorException;
import com.workplace.issue.exception.InvalidIssueFilterException;
import com.workplace.issue.service.IssueSearchService;
import com.workplace.support.IntegrationTestBase;
import com.workplace.support.TestFixtures;
import java.time.Instant;
import java.time.LocalDate;
import java.time.ZoneOffset;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.HashSet;
import java.util.List;
import java.util.Map;
import org.jooq.DSLContext;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.transaction.annotation.Transactional;

/**
 * WP-1238: 이슈 목록 사용자 지정 정렬(sort·direction)과 수정일·시작일 범위 필터. 키마다 정렬 순서(비어 있는 값은 방향과 무관하게 맨 뒤), 여러 키
 * 조합, 복합 커서({@link IssueSortCursor})로 끝까지 따라가도 중복·누락이 없는지, 잘못된 입력·다른 정렬 커서는 400 인지, sort 가 없으면 기존
 * (updated_at, id) 정렬·{@link IssueCursor} 그대로인지, /me/issues 에서도 같은지 본다. 시드는 테스트 트랜잭션 안에서 하고 롤백한다.
 */
@Transactional
class IssueSortTest extends IntegrationTestBase {

  @Autowired IssueSearchService issueSearchService;
  @Autowired MeIssuesTestFixtures fx;
  @Autowired DSLContext dsl;
  @Autowired MockMvc mvc;
  @Autowired JwtTokenProvider jwtTokenProvider;

  private static final Instant T0 = Instant.parse("2026-10-01T00:00:00Z");

  private long me;
  private ProjectRef p;

  /** 시드마다 1초씩 늘리는 수정 시각 — 동률 깨기(updatedAt DESC)가 시드 순서의 역순이 되게 한다. */
  private int tick;

  @BeforeEach
  void seedCaller() {
    me = fx.loginUser("c");
    // MockMvc 로 프로젝트 경로를 부를 때 역할 권한이 유효하려면 현재 테넌트의 ACTIVE 멤버여야 한다(WP-420).
    TestFixtures.activeMemberOfCurrentTenant(dsl, me);
    p = fx.project(me, "P");
    tick = 0;
  }

  @Test
  void dueDateNullsLastInBothDirections() {
    long noDue1 = seed(p, "nodue1", "MID", null, null);
    long late = seed(p, "late", "MID", date(10, 20), null);
    long early = seed(p, "early", "MID", date(10, 5), null);
    long noDue2 = seed(p, "nodue2", "MID", null, null);
    long mid = seed(p, "mid", "MID", date(10, 10), null);

    // 마감 없음끼리는 동률 깨기(수정 시각 DESC) — 나중에 시드한 noDue2 가 앞.
    assertThat(ids(page(sort("dueDate", "asc"), 100, null)))
        .containsExactly(early, mid, late, noDue2, noDue1);
    assertThat(ids(page(sort("dueDate", "desc"), 100, null)))
        .containsExactly(late, mid, early, noDue2, noDue1);
    // direction 을 빼면 desc.
    assertThat(ids(page(Map.of("sort", "dueDate"), 100, null)))
        .containsExactly(late, mid, early, noDue2, noDue1);
  }

  @Test
  void priorityAscIsHighestFirstAndDescIsReverse() {
    long low = seed(p, "low", "LOW", null, null);
    long highest = seed(p, "highest", "HIGHEST", null, null);
    long mid = seed(p, "mid", "MID", null, null);
    long lowest = seed(p, "lowest", "LOWEST", null, null);
    long high = seed(p, "high", "HIGH", null, null);

    assertThat(ids(page(sort("priority", "asc"), 100, null)))
        .containsExactly(highest, high, mid, low, lowest);
    assertThat(ids(page(sort("priority", "desc"), 100, null)))
        .containsExactly(lowest, low, mid, high, highest);
  }

  @Test
  void statusSortsByCategoryThenPosition() {
    long canceled = seed(p, "canceled", "MID", null, "CANCELED");
    long done = seed(p, "done", "MID", null, "DONE");
    long review = seed(p, "review", "MID", null, null);
    long progress = seed(p, "progress", "MID", null, "IN_PROGRESS");
    long todo = seed(p, "todo", "MID", null, null);
    // 사용자 정의 상태는 기존 상태들 뒤 position — 같은 범주(IN_PROGRESS) 안에서 기본 「진행 중」 뒤.
    fx.moveToCustomStatus(review, p, "검토 중", "IN_PROGRESS", "PURPLE");

    assertThat(ids(page(sort("status", "asc"), 100, null)))
        .containsExactly(todo, progress, review, done, canceled);
    assertThat(ids(page(sort("status", "desc"), 100, null)))
        .containsExactly(canceled, done, review, progress, todo);
  }

  @Test
  void assigneeSortsByMinNameAndUnassignedLast() {
    long alice = fx.loginUser("aa");
    long bob = fx.loginUser("bb");
    long none1 = seedAssigned("none1", (Long) null);
    long bobOnly = seedAssigned("bob", bob);
    long both = seedAssigned("both", bob, alice); // 이름 최솟값 = aa…
    long aliceOnly = seedAssigned("alice", alice);
    long none2 = seedAssigned("none2", (Long) null);

    // 같은 이름(aa) 동률은 수정 시각 DESC — aliceOnly 가 both 보다 나중 시드.
    assertThat(ids(page(sort("assignee", "asc"), 100, null)))
        .containsExactly(aliceOnly, both, bobOnly, none2, none1);
    assertThat(ids(page(sort("assignee", "desc"), 100, null)))
        .containsExactly(bobOnly, aliceOnly, both, none2, none1);
  }

  /** 이슈 보고자를 시스템(NULL)으로 바꾼다 — 시스템이 만든 이슈. */
  private void makeSystem(long issueId) {
    dsl.update(ISSUE).set(ISSUE.REPORTER_ID, (Long) null).where(ISSUE.ID.eq(issueId)).execute();
  }

  /** 보고자를 정한 이슈 — 수정 시각은 시드 순서대로 1초씩 늘린다. */
  private long seedReported(String title, long reporter) {
    return fx.issue(p, title, reporter, null, null, null, T0.plusSeconds(++tick));
  }

  @Test
  void reporterSortsByNameAndSystemLast() {
    long ga = fx.loginUser("aa");
    long na = fx.loginUser("bb");
    long byNa = seedReported("na", na);
    long system = seedReported("system", me);
    makeSystem(system);
    long byGa = seedReported("ga", ga);

    assertThat(ids(page(sort("reporter", "asc"), 100, null))).containsExactly(byGa, byNa, system);
    assertThat(ids(page(sort("reporter", "desc"), 100, null))).containsExactly(byNa, byGa, system);
  }

  @Test
  void reporterSortPagingHasNoGapOrDuplicate() {
    long ga = fx.loginUser("aa");
    long na = fx.loginUser("bb");
    List<Long> gaIds = new ArrayList<>();
    List<Long> naIds = new ArrayList<>();
    List<Long> sysIds = new ArrayList<>();
    for (int i = 0; i < 5; i++) gaIds.add(seedReported("ga" + i, ga));
    for (int i = 0; i < 3; i++) naIds.add(seedReported("na" + i, na));
    for (int i = 0; i < 2; i++) {
      long id = seedReported("sys" + i, me);
      makeSystem(id);
      sysIds.add(id);
    }
    // 같은 보고자 안은 수정 시각 DESC(나중 시드 먼저), 시스템이 맨 뒤.
    List<Long> expected = new ArrayList<>();
    for (List<Long> g : List.of(gaIds, naIds, sysIds)) {
      List<Long> rev = new ArrayList<>(g);
      java.util.Collections.reverse(rev);
      expected.addAll(rev);
    }
    assertThat(pageThrough(sort("reporter", "asc"), 3)).containsExactlyElementsOf(expected);
  }

  @Test
  void groupCountsByReporterIncludesSystemAsNullKey() {
    long ga = fx.loginUser("aa");
    long na = fx.loginUser("bb");
    // 가의 한 건은 처음부터 DONE — 아래 status=TODO 필터에서 빠지는지 본다.
    fx.issue(p, "ga1", ga, null, null, "DONE", T0.plusSeconds(++tick));
    seedReported("ga2", ga);
    seedReported("na1", na);
    makeSystem(seedReported("sys", me));

    var counts = issueSearchService.groupCounts(me, p.key(), Map.of("groupBy", "reporter"));
    Map<String, Integer> byKey = new HashMap<>();
    counts.groups().forEach(g -> byKey.put(g.key(), g.count()));
    assertThat(counts.groupBy()).isEqualTo("reporter");
    assertThat(byKey)
        .hasSize(3)
        .containsEntry(String.valueOf(ga), 2)
        .containsEntry(String.valueOf(na), 1)
        .containsEntry(null, 1);

    // 검색 필터가 총계에도 걸린다 — DONE 한 건은 status=TODO 에서 빠진다.
    var todo =
        issueSearchService.groupCounts(
            me, p.key(), Map.of("groupBy", "reporter", "status", "TODO"));
    Map<String, Integer> todoByKey = new HashMap<>();
    todo.groups().forEach(g -> todoByKey.put(g.key(), g.count()));
    // 걸러진 총계 전체 — 가(1)·나(1)·시스템(null, 1) 세 묶음.
    assertThat(todoByKey)
        .hasSize(3)
        .containsEntry(String.valueOf(ga), 1)
        .containsEntry(String.valueOf(na), 1)
        .containsEntry(null, 1);
  }

  @Test
  void groupCountsInvalidGroupByMentionsReporter() {
    assertThatThrownBy(
            () -> issueSearchService.groupCounts(me, p.key(), Map.of("groupBy", "label")))
        // WP-2316 리뷰 — groupBy 오류는 커서 오류가 아니라 파라미터 오류(errors.groupBy)다.
        .isInstanceOf(InvalidIssueFilterException.class)
        .hasMessageContaining("reporter");
  }

  @Test
  void multiKeyPositionalDirections() {
    long aLow = seed(p, "a-low", "LOW", date(10, 1), null);
    long aHigh = seed(p, "a-high", "HIGH", date(10, 1), null);
    long bHigh = seed(p, "b-high", "HIGH", date(10, 2), null);
    long nLow = seed(p, "n-low", "LOW", null, null);
    long nHigh = seed(p, "n-high", "HIGH", null, null);

    // 마감 asc(없음 맨 뒤) → 같은 마감 안에서 우선순위 desc(낮은 것 먼저).
    assertThat(ids(page(sort("dueDate,priority", "asc,desc"), 100, null)))
        .containsExactly(aLow, aHigh, bHigh, nLow, nHigh);
    // direction 하나면 모든 키에 — 둘 다 asc.
    assertThat(ids(page(sort("dueDate,priority", "asc"), 100, null)))
        .containsExactly(aHigh, aLow, bHigh, nHigh, nLow);
  }

  @Test
  void pagingHasNoGapOrDuplicate() {
    long alice = fx.loginUser("aa");
    // 동률(같은 마감·우선순위·담당자·마감 없음 묶음)을 여럿 두어 페이지 경계에 걸리게 한다.
    seed(p, "o1", "HIGH", date(10, 1), null);
    seed(p, "o2", "HIGH", date(10, 1), null);
    seed(p, "o3", "MID", date(10, 1), "DONE");
    seed(p, "n1", "LOW", null, null);
    seed(p, "n2", "LOW", null, "IN_PROGRESS");
    seed(p, "n3", "LOW", null, null);
    long a1 = seed(p, "a1", "MID", date(10, 3), null);
    long a2 = seed(p, "a2", "MID", null, "CANCELED");
    assign(a1, alice);
    assign(a2, alice);

    List<Map<String, String>> sorts =
        List.of(
            sort("dueDate", "asc"),
            sort("dueDate", "desc"),
            sort("priority", "asc"),
            sort("priority,dueDate", "desc,asc"),
            sort("status,assignee", "asc"),
            sort("assignee", "desc"),
            sort("updatedAt", "asc"),
            sort("createdAt", "desc"));
    for (Map<String, String> base : sorts) {
      List<Long> all = ids(page(base, 100, null));
      assertThat(all).as(base.toString()).hasSize(8);
      for (int size : List.of(1, 2, 3)) {
        List<Long> paged = pageThrough(base, size);
        assertThat(paged).as(base + " size=" + size).containsExactlyElementsOf(all);
        assertThat(new HashSet<>(paged)).hasSize(paged.size());
      }
    }
  }

  @Test
  void updatedRangeUsesSeoulDayBoundsInclusive() {
    // 2026-10-10 KST 하루 = 2026-10-09T15:00Z ~ 2026-10-10T15:00Z(미포함).
    long before = seedAt("before", Instant.parse("2026-10-09T14:59:59Z"));
    long start = seedAt("start", Instant.parse("2026-10-09T15:00:00Z"));
    long end = seedAt("end", Instant.parse("2026-10-10T14:59:59Z"));
    long after = seedAt("after", Instant.parse("2026-10-10T15:00:00Z"));

    Map<String, String> oneDay = Map.of("updatedFrom", "2026-10-10", "updatedTo", "2026-10-10");
    assertThat(ids(page(oneDay, 100, null))).containsExactly(end, start);
    assertThat(ids(page(Map.of("updatedFrom", "2026-10-11"), 100, null))).containsExactly(after);
    assertThat(ids(page(Map.of("updatedTo", "2026-10-09"), 100, null))).containsExactly(before);
    // 같은 범위가 /me/issues 에도.
    Map<String, String> mine = new HashMap<>(oneDay);
    mine.put("size", "100");
    assertThat(ids(issueSearchService.searchMine(me, mine))).containsExactly(end, start);
  }

  @Test
  void startRangeIsInclusiveDateCompare() {
    long s1 = seedStart("s1", date(10, 1));
    long s5 = seedStart("s5", date(10, 5));
    long s9 = seedStart("s9", date(10, 9));
    seedStart("none", null);

    assertThat(ids(page(Map.of("startFrom", "2026-10-05", "startTo", "2026-10-09"), 100, null)))
        .containsExactly(s9, s5);
    assertThat(ids(page(Map.of("startTo", "2026-10-01"), 100, null))).containsExactly(s1);
    // 범위와 정렬을 함께.
    Map<String, String> sorted = new HashMap<>(sort("dueDate", "asc"));
    sorted.put("startFrom", "2026-10-01");
    assertThat(ids(page(sorted, 100, null))).containsExactlyInAnyOrder(s1, s5, s9);
  }

  @Test
  void invalidSortInputIs400() throws Exception {
    String base = "/api/v1/projects/" + p.key() + "/issues?";
    assertThat(status(base + "sort=nope")).isEqualTo(400);
    assertThat(status(base + "sort=dueDate,dueDate")).isEqualTo(400);
    assertThat(status(base + "sort=dueDate&direction=up")).isEqualTo(400);
    assertThat(status(base + "sort=dueDate,priority,status&direction=asc,desc")).isEqualTo(400);
    assertThat(status(base + "direction=asc")).isEqualTo(400);
    assertThat(status(base + "sort=dueDate&order=checklist&mode=status")).isEqualTo(400);
    assertThat(status(base + "updatedFrom=2026-13-01")).isEqualTo(400);
    assertThat(status(base + "startTo=x")).isEqualTo(400);
    assertThat(status("/api/v1/me/issues?sort=dueDate&group=due")).isEqualTo(400);
    // projectKey 로 단일 프로젝트 검색에 위임돼도 같은 규칙 — group 을 조용히 버리고 200 이 되면 안 된다.
    assertThat(status("/api/v1/me/issues?projectKey=" + p.key() + "&sort=dueDate&group=due"))
        .isEqualTo(400);
    assertThat(status("/api/v1/me/issues?projectKey=" + p.key() + "&sort=dueDate")).isEqualTo(200);
    // 정상 입력은 200 — 대소문자 무시.
    assertThat(status(base + "sort=DueDate,PRIORITY&direction=ASC,desc")).isEqualTo(200);
    assertThat(status("/api/v1/me/issues?sort=status&direction=asc")).isEqualTo(200);
    assertThatThrownBy(() -> issueSearchService.search(me, p.key(), Map.of("sort", "title")))
        .isInstanceOf(InvalidIssueFilterException.class);
  }

  @Test
  void cursorFromOtherSortOrLegacyIs400() {
    seed(p, "a", "MID", null, null);
    seed(p, "b", "MID", null, null);
    String dueCursor = page(sort("dueDate", "asc"), 1, null).nextCursor();
    assertThat(IssueSortCursor.decode(dueCursor).signature()).isEqualTo("dueDate:asc");

    // 같은 키라도 방향이 다르면 다른 정렬.
    assertThatThrownBy(() -> page(sort("dueDate", "desc"), 1, dueCursor))
        .isInstanceOf(InvalidCursorException.class);
    assertThatThrownBy(() -> page(sort("priority", "asc"), 1, dueCursor))
        .isInstanceOf(InvalidCursorException.class);
    // 기존 커서를 사용자 지정 정렬에, 사용자 지정 커서를 기본 정렬에 보내도 400.
    assertThatThrownBy(() -> page(sort("dueDate", "asc"), 1, IssueCursor.encode(T0, 1L)))
        .isInstanceOf(InvalidCursorException.class);
    assertThatThrownBy(() -> page(Map.of(), 1, dueCursor))
        .isInstanceOf(InvalidCursorException.class);
  }

  @Test
  void closedLastPutsClosedIssuesAtBottomWithDefaultOrder() {
    long open1 = seed(p, "open1", "MID", null, null);
    long done1 = seed(p, "done1", "MID", null, "DONE");
    long open2 = seed(p, "open2", "MID", null, null);
    long canceled1 = seed(p, "canceled1", "MID", null, "CANCELED");
    long open3 = seed(p, "open3", "MID", null, null);

    assertThat(ids(page(Map.of("closedLast", "true"), 100, null)))
        .containsExactly(open3, open2, open1, canceled1, done1);
  }

  @Test
  void closedLastKeepsChosenSortInsideEachGroup() {
    long openLow = seed(p, "open-low", "LOW", null, null);
    long doneHigh = seed(p, "done-high", "HIGH", null, "DONE");
    long openHigh = seed(p, "open-high", "HIGH", null, null);
    long canceledLow = seed(p, "canceled-low", "LOW", null, "CANCELED");

    Map<String, String> params = new HashMap<>(sort("priority", "asc"));
    params.put("closedLast", "true");
    assertThat(ids(page(params, 100, null)))
        .containsExactly(openHigh, openLow, doneHigh, canceledLow);
  }

  @Test
  void closedLastPagingHasNoGapOrDuplicate() {
    long alice = fx.loginUser("aa");
    seed(p, "o1", "HIGH", date(10, 1), null);
    seed(p, "o2", "HIGH", date(10, 1), null);
    long o3 = seed(p, "o3", "MID", date(10, 1), "DONE");
    seed(p, "n1", "LOW", null, null);
    seed(p, "n2", "LOW", null, "IN_PROGRESS");
    seed(p, "n3", "LOW", null, null);
    long a1 = seed(p, "a1", "MID", date(10, 3), null);
    long a2 = seed(p, "a2", "MID", null, "CANCELED");
    assign(a1, alice);
    assign(a2, alice);

    List<Map<String, String>> sorts =
        List.of(
            Map.of(),
            sort("dueDate", "asc"),
            sort("priority", "asc"),
            sort("priority,dueDate", "desc,asc"),
            sort("status,assignee", "asc"),
            sort("assignee", "desc"),
            sort("updatedAt", "asc"),
            sort("createdAt", "desc"));
    for (Map<String, String> s : sorts) {
      Map<String, String> base = new HashMap<>(s);
      base.put("closedLast", "true");
      List<Long> all = ids(page(base, 100, null));
      assertThat(all).as(base.toString()).hasSize(8);
      assertThat(all.subList(6, 8)).as(base.toString()).containsExactlyInAnyOrder(o3, a2);
      for (int size : List.of(1, 2, 3)) {
        List<Long> paged = pageThrough(base, size);
        assertThat(paged).as(base + " size=" + size).containsExactlyElementsOf(all);
        assertThat(new HashSet<>(paged)).hasSize(paged.size());
      }
    }
  }

  @Test
  void closedLastCursorMismatchIs400() {
    seed(p, "a", "MID", null, null);
    seed(p, "b", "MID", null, null);
    Map<String, String> on = new HashMap<>(sort("dueDate", "asc"));
    on.put("closedLast", "true");
    String closedCursor = page(on, 1, null).nextCursor();
    String plainCursor = page(sort("dueDate", "asc"), 1, null).nextCursor();
    assertThat(IssueSortCursor.decode(closedCursor).signature())
        .isEqualTo("closedLast;dueDate:asc");

    assertThatThrownBy(() -> page(sort("dueDate", "asc"), 1, closedCursor))
        .isInstanceOf(InvalidCursorException.class);
    assertThatThrownBy(() -> page(on, 1, plainCursor)).isInstanceOf(InvalidCursorException.class);
  }

  @Test
  void closedLastOtherValuesAreOff() {
    long a = seed(p, "a", "MID", null, "DONE");
    long b = seed(p, "b", "MID", null, null);
    long c = seed(p, "c", "MID", null, null);

    assertThat(ids(page(Map.of("closedLast", "off"), 100, null))).containsExactly(c, b, a);
    IssueSearchResponse first = page(Map.of("closedLast", "off"), 2, null);
    assertThat(IssueCursor.decode(first.nextCursor()).id()).isEqualTo(b);
  }

  @Test
  void closedLastWithChecklistOrderIs400() throws Exception {
    assertThat(
            status(
                "/api/v1/projects/"
                    + p.key()
                    + "/issues?order=checklist&mode=status&closedLast=true"))
        .isEqualTo(400);
    // sort 없이 closedLast 만 온 충돌은 field·문구가 closedLast 로 나간다(WP-2103).
    String body =
        body("/api/v1/projects/" + p.key() + "/issues?order=checklist&mode=status&closedLast=true");
    assertThat(body).contains("closedLast 는 order=checklist 와 함께 쓸 수 없습니다");
    assertThat(body).doesNotContain("sort 는");
    // 빈 sort= 는 정렬 키가 없으니 closedLast 가 원인이다 — 원시 파라미터 유무가 아니라 키로 가른다(WP-2103 리뷰).
    assertThat(
            body(
                "/api/v1/projects/"
                    + p.key()
                    + "/issues?order=checklist&mode=status&sort=&closedLast=true"))
        .contains("closedLast 는 order=checklist 와 함께 쓸 수 없습니다");

    String meBody = body("/api/v1/me/issues?group=due&closedLast=true");
    assertThat(meBody).contains("closedLast 는 group 과 함께 쓸 수 없습니다");
    // sort 가 함께 오면 기존 sort 문구 그대로.
    assertThat(body("/api/v1/me/issues?group=due&sort=dueDate&closedLast=true"))
        .contains("sort 는 group 과 함께 쓸 수 없습니다");
  }

  @Test
  void defaultOrderUnchangedWithoutSort() {
    long a = seed(p, "a", "HIGH", date(10, 1), null);
    long b = seed(p, "b", "LOW", null, null);
    long c = seed(p, "c", "MID", null, null);

    assertThat(ids(page(Map.of(), 100, null))).containsExactly(c, b, a);
    IssueSearchResponse first = page(Map.of(), 2, null);
    assertThat(IssueCursor.decode(first.nextCursor()).id()).isEqualTo(b);
    assertThat(ids(page(Map.of(), 2, first.nextCursor()))).containsExactly(a);
  }

  @Test
  void meIssuesSortsAcrossProjects() {
    ProjectRef q = fx.project(me, "Q");
    long pLow = seed(p, "p-low", "LOW", null, null);
    long qHigh = seed(q, "q-high", "HIGH", null, null);
    long pHighest = seed(p, "p-highest", "HIGHEST", null, null);
    long qMid = seed(q, "q-mid", "MID", null, null);

    Map<String, String> params = new HashMap<>(sort("priority", "asc"));
    params.put("size", "100");
    IssueSearchResponse all = issueSearchService.searchMine(me, params);
    assertThat(ids(all)).containsExactly(pHighest, qHigh, qMid, pLow);
    // 행마다 자기 프로젝트 키.
    assertThat(all.items().get(1).projectKey()).isEqualTo(q.key());

    List<Long> paged = new ArrayList<>();
    String cursor = null;
    for (int guard = 0; guard < 10; guard++) {
      Map<String, String> pp = new HashMap<>(sort("priority", "asc"));
      pp.put("size", "1");
      if (cursor != null) pp.put("cursor", cursor);
      IssueSearchResponse pg = issueSearchService.searchMine(me, pp);
      paged.addAll(ids(pg));
      cursor = pg.nextCursor();
      if (cursor == null) break;
    }
    assertThat(paged).containsExactly(pHighest, qHigh, qMid, pLow);
  }

  /** WP-2307: 예상 정렬 — 값 순서대로, 예상 없는 이슈는 방향과 무관하게 맨 뒤. */
  @Test
  void sort_by_estimate_asc_nulls_last() {
    long e60 = seedTime("e60", 60, null, 0);
    long e240 = seedTime("e240", 240, null, 0);
    long none = seedTime("none", null, null, 0);
    long e120 = seedTime("e120", 120, null, 100);

    assertThat(ids(page(sort("estimate", "asc"), 100, null)))
        .containsExactly(e60, e120, e240, none);
    assertThat(ids(page(sort("estimate", "desc"), 100, null)))
        .containsExactly(e240, e120, e60, none);
  }

  /**
   * WP-2307: 남은 정렬은 화면에 보이는 값(저장 남은 ?? max(예상 − 쓴, 0))으로 매긴다 — 저장 남은 없이 예상 120·기록 100 인 이슈는 20 으로,
   * 저장 남은 500 인 이슈는 예상(30)과 무관하게 500 으로. 예상도 저장 남은도 없으면 맨 뒤.
   */
  @Test
  void sort_by_remaining_uses_display_value() {
    long e60 = seedTime("e60", 60, null, 0);
    long e240 = seedTime("e240", 240, null, 0);
    long none = seedTime("none", null, null, 0);
    long e120 = seedTime("e120", 120, null, 100);
    long r500 = seedTime("r500", 30, 500, 0);

    assertThat(ids(page(sort("remaining", "asc"), 100, null)))
        .containsExactly(e120, e60, e240, r500, none);
    assertThat(ids(page(sort("remaining", "desc"), 100, null)))
        .containsExactly(r500, e240, e60, e120, none);
  }

  /** WP-2307: 예상·남은 정렬에서 커서로 다음 쪽을 이어 받아도 한 번에 받은 순서와 같다(값 없음 묶음이 쪽 경계에 걸려도). */
  @Test
  void sort_by_remaining_cursor_pages() {
    seedTime("e60", 60, null, 0);
    seedTime("e240", 240, null, 0);
    seedTime("none1", null, null, 0);
    seedTime("e120", 120, null, 100);
    seedTime("over", 60, null, 90); // 쓴 시간이 예상을 넘으면 남은 0
    seedTime("none2", null, null, 30);
    seedTime("r500", 30, 500, 0);

    List<Map<String, String>> sorts =
        List.of(
            sort("remaining", "asc"),
            sort("remaining", "desc"),
            sort("estimate", "asc"),
            sort("estimate,remaining", "desc,asc"));
    for (Map<String, String> base : sorts) {
      List<Long> all = ids(page(base, 100, null));
      assertThat(all).as(base.toString()).hasSize(7);
      for (int size : List.of(1, 2, 3)) {
        assertThat(pageThrough(base, size))
            .as(base + " size=" + size)
            .containsExactlyElementsOf(all);
      }
    }
    // /me/issues 횡단 정렬도 같은 식 — 남은 asc 첫 행은 남은 0 인 over.
    Map<String, String> mine = new HashMap<>(sort("remaining", "asc"));
    mine.put("size", "100");
    List<Long> mineIds = ids(issueSearchService.searchMine(me, mine));
    assertThat(mineIds).containsExactlyElementsOf(ids(page(sort("remaining", "asc"), 100, null)));
  }

  @Test
  void groupCountsIgnoresSortParams() {
    seed(p, "a", "HIGH", null, null);
    seed(p, "b", "LOW", null, null);
    var counts =
        issueSearchService.groupCounts(
            me, p.key(), Map.of("groupBy", "priority", "sort", "dueDate", "direction", "asc"));
    assertThat(counts.groups()).hasSize(2);
  }

  // ---------------------------------------------------------------- 헬퍼

  private static LocalDate date(int month, int day) {
    return LocalDate.of(2026, month, day);
  }

  private static Map<String, String> sort(String keys, String direction) {
    return Map.of("sort", keys, "direction", direction);
  }

  /** 우선순위·마감·상태를 정한 이슈 — 수정 시각은 시드 순서대로 1초씩 늘려 동률 깨기 순서를 정해 둔다(마지막에 쓴다). */
  private long seed(ProjectRef proj, String title, String priority, LocalDate due, String status) {
    Instant at = T0.plusSeconds(++tick);
    long id = fx.issue(proj, title, me, me, due, status, at);
    dsl.update(ISSUE)
        .set(ISSUE.PRIORITY, priority)
        .set(ISSUE.UPDATED_AT, at.atOffset(ZoneOffset.UTC))
        .where(ISSUE.ID.eq(id))
        .execute();
    return id;
  }

  /** 담당자를 정한 이슈(없으면 담당자 없음) — fx.issue 는 담당자 하나만 받아 나머지는 직접 넣는다. */
  private long seedAssigned(String title, Long... assignees) {
    Instant at = T0.plusSeconds(++tick);
    Long first = assignees.length == 0 ? null : assignees[0];
    long id = fx.issue(p, title, me, first, null, null, at);
    for (int i = 1; i < assignees.length; i++) assign(id, assignees[i]);
    return id;
  }

  /**
   * 예상·저장 남은·쓴 시간(작업 기록 한 줄)을 정한 이슈(WP-2307) — 수정 시각은 {@link #seed} 처럼 시드 순서대로 늘린다.
   *
   * @param spent 0 이면 작업 기록을 남기지 않는다
   */
  private long seedTime(String title, Integer estimate, Integer remaining, int spent) {
    Instant at = T0.plusSeconds(++tick);
    long id = fx.issue(p, title, me, me, null, null, at);
    dsl.update(ISSUE)
        .set(ISSUE.ESTIMATE_MINUTES, estimate)
        .set(ISSUE.REMAINING_MINUTES, remaining)
        .set(ISSUE.UPDATED_AT, at.atOffset(ZoneOffset.UTC))
        .where(ISSUE.ID.eq(id))
        .execute();
    if (spent > 0) {
      dsl.insertInto(ISSUE_WORKLOG)
          .set(ISSUE_WORKLOG.ISSUE_ID, id)
          .set(ISSUE_WORKLOG.USER_ID, me)
          .set(ISSUE_WORKLOG.WORK_DATE, date(10, 1))
          .set(ISSUE_WORKLOG.MINUTES, spent)
          .execute();
    }
    return id;
  }

  private void assign(long issueId, long userId) {
    dsl.insertInto(ISSUE_ASSIGNEE)
        .set(ISSUE_ASSIGNEE.ISSUE_ID, issueId)
        .set(ISSUE_ASSIGNEE.USER_ID, userId)
        .set(ISSUE_ASSIGNEE.ASSIGNED_BY, me)
        .execute();
  }

  private long seedAt(String title, Instant updatedAt) {
    return fx.issue(p, title, me, me, null, null, updatedAt);
  }

  private long seedStart(String title, LocalDate start) {
    long id = seed(p, title, "MID", null, null);
    dsl.update(ISSUE).set(ISSUE.START_DATE, start).where(ISSUE.ID.eq(id)).execute();
    return id;
  }

  private IssueSearchResponse page(Map<String, String> base, int size, String cursor) {
    Map<String, String> params = new HashMap<>(base);
    params.put("size", String.valueOf(size));
    if (cursor != null) params.put("cursor", cursor);
    return issueSearchService.search(me, p.key(), params);
  }

  /** size 단위로 nextCursor 를 끝까지 따라가 모은 id — 끝나지 않으면 실패. */
  private List<Long> pageThrough(Map<String, String> base, int size) {
    List<Long> out = new ArrayList<>();
    String cursor = null;
    for (int guard = 0; guard < 50; guard++) {
      IssueSearchResponse page = page(base, size, cursor);
      out.addAll(ids(page));
      if (page.nextCursor() == null) return out;
      cursor = page.nextCursor();
    }
    throw new AssertionError("커서 순회가 끝나지 않았다");
  }

  private static List<Long> ids(IssueSearchResponse page) {
    return page.items().stream().map(IssueResponse::id).toList();
  }

  /** 응답 본문 문자열 — 400 의 field·문구를 확인할 때 쓴다. */
  private String body(String url) throws Exception {
    return perform(url).getContentAsString(java.nio.charset.StandardCharsets.UTF_8);
  }

  private int status(String url) throws Exception {
    return perform(url).getStatus();
  }

  /** 내 토큰으로 GET 을 보내 응답을 돌려준다 — body·status 가 같이 쓴다. */
  private org.springframework.mock.web.MockHttpServletResponse perform(String url)
      throws Exception {
    return mvc.perform(
            get(url)
                .header(
                    "Authorization",
                    "Bearer " + jwtTokenProvider.generateAccessToken(me, "user-" + me)))
        .andReturn()
        .getResponse();
  }
}
