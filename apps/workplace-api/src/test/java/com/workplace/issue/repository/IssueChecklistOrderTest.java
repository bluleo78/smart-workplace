package com.workplace.issue.repository;

import static com.workplace.jooq.Tables.ISSUE;
import static com.workplace.jooq.Tables.PROJECT_STATUS;
import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;

import com.workplace.global.security.JwtTokenProvider;
import com.workplace.issue.MeIssuesTestFixtures;
import com.workplace.issue.MeIssuesTestFixtures.ProjectRef;
import com.workplace.issue.dto.ChecklistCursor;
import com.workplace.issue.dto.IssueCursor;
import com.workplace.issue.dto.IssueResponse;
import com.workplace.issue.dto.IssueSearchResponse;
import com.workplace.issue.exception.InvalidCursorException;
import com.workplace.issue.exception.InvalidIssueFilterException;
import com.workplace.issue.service.IssueSearchService;
import com.workplace.support.IntegrationTestBase;
import com.workplace.support.TestFixtures;
import java.time.Instant;
import java.time.LocalDate;
import java.util.ArrayList;
import java.util.Arrays;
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
 * WP-918: 개인 작업 목록용 opt-in 정렬(order=checklist&mode=due|status|priority). 서버가 화면 섹션 순서(마감
 * 버킷·상태·우선순위) → 우선순위 → 마감 → id 로 내려 클라이언트가 페이지를 이어 붙여도 섹션이 섞이지 않는지, 복합 커서({@link ChecklistCursor})로
 * 끝까지 따라가도 중복·누락이 없는지, order 가 없으면 기존 (updated_at, id) 정렬·{@link IssueCursor} 그대로인지 본다. 시드는 테스트
 * 트랜잭션 안에서 하고 롤백한다.
 */
@Transactional
class IssueChecklistOrderTest extends IntegrationTestBase {

  @Autowired IssueSearchService issueSearchService;
  @Autowired MeIssuesTestFixtures fx;
  @Autowired DSLContext dsl;
  @Autowired MockMvc mvc;
  @Autowired JwtTokenProvider jwtTokenProvider;

  /** 클라이언트 로컬 기준 오늘·이번 주 끝 — 서버는 이 값으로만 버킷을 가른다. */
  private static final String TODAY = "2026-10-24";

  private static final String WEEK_END = "2026-10-25";

  private static final Instant T0 = Instant.parse("2026-10-01T00:00:00Z");

  private long me;
  private ProjectRef p;

  @BeforeEach
  void seedCaller() {
    me = fx.loginUser("c");
    // MockMvc 로 프로젝트 경로를 부를 때 역할 권한이 유효하려면 현재 테넌트의 ACTIVE 멤버여야 한다(WP-420).
    TestFixtures.activeMemberOfCurrentTenant(dsl, me);
    p = fx.project(me, "P");
  }

  @Test
  void dueModeOrdersBucketsThenPriorityThenDue() {
    // 시드 순서를 정렬 순서와 다르게 섞어 id 순으로 우연히 맞지 않게 한다.
    long done = seed("done", "HIGH", date(10, 1), "DONE");
    long noDue = seed("nodue", "HIGH", null, null);
    long later = seed("later", "LOW", date(11, 1), null);
    long week = seed("week", "MID", date(10, 25), null);
    long today = seed("today", "LOW", date(10, 24), null);
    long overLow = seed("over-low", "LOW", date(10, 1), null);
    long overHighLate = seed("over-high-late", "HIGH", date(10, 20), null);
    long overHighEarly = seed("over-high-early", "HIGH", date(10, 10), null);
    long canceled = seed("canceled", "LOW", null, "CANCELED");

    List<Long> ids = ids(page(due(), 100, null));
    // 버킷 0(지남: HIGH 마감 순 → LOW) → 1(오늘) → 2(이번 주) → 3(예정) → 4(마감 없음) → 5(완료) → 6(취소).
    assertThat(ids)
        .containsExactly(
            overHighEarly, overHighLate, overLow, today, week, later, noDue, done, canceled);
  }

  /** WP-3383 — 완료와 취소는 순위가 달라, 페이지를 이어 붙여도 「완료」·「취소」 접힘 묶음이 섞여 자라지 않는다. */
  @Test
  void dueModePutsCanceledAfterDone() {
    // 완료보다 우선순위가 높은 취소를 섞어, 우선순위가 아니라 섹션 순위로 갈리는지 본다.
    long canceledHigh = seed("canceled-high", "HIGH", null, "CANCELED");
    long doneLow = seed("done-low", "LOW", null, "DONE");
    long canceledLow = seed("canceled-low", "LOW", null, "CANCELED");
    long doneHigh = seed("done-high", "HIGH", null, "DONE");
    long todo = seed("todo", "LOW", null, null);

    assertThat(ids(page(due(), 100, null)))
        .containsExactly(todo, doneHigh, doneLow, canceledHigh, canceledLow);
    // 페이지를 1건씩 끊어도 같은 순서 — 완료·취소 경계에서 커서가 이어진다.
    assertThat(pageThrough(due(), 1))
        .containsExactly(todo, doneHigh, doneLow, canceledHigh, canceledLow);
  }

  @Test
  void statusModeOrdersStatusThenPriority() {
    long canceled = seed("canceled", "HIGH", null, "CANCELED");
    long doneLow = seed("done-low", "LOW", null, "DONE");
    long progress = seed("progress", "LOW", null, "IN_PROGRESS");
    long todoLow = seed("todo-low", "LOW", date(10, 1), null);
    long todoHighDue = seed("todo-high-due", "HIGH", date(10, 2), null);
    // 마감 없음은 같은 우선순위 안에서 마감 있는 행보다 앞 — 클라이언트 sortByPriorityThenDue 와 같다.
    long todoHighNoDue = seed("todo-high-nodue", "HIGH", null, null);
    long doneHigh = seed("done-high", "HIGH", null, "DONE");

    assertThat(ids(page(mode("status"), 100, null)))
        .containsExactly(
            todoHighNoDue, todoHighDue, todoLow, progress, doneHigh, doneLow, canceled);
  }

  @Test
  void customStatusSortsByCategory() {
    // 사용자 정의 상태(WP-807·809) — 섹션은 상태 이름이 아니라 범주로 가른다. 「검토 중」(IN_PROGRESS)은 진행 중 섹션, 「배포됨」(DONE)은 완료
    // 섹션.
    long shipped = seed("shipped", "HIGH", null, null);
    long todo = seed("todo", "LOW", null, null);
    long review = seed("review", "LOW", null, null);
    fx.moveToCustomStatus(shipped, p, "배포됨", "DONE", "GREEN");
    fx.moveToCustomStatus(review, p, "검토 중", "IN_PROGRESS", "PURPLE");

    IssueSearchResponse page = page(mode("status"), 100, null);
    assertThat(ids(page)).containsExactly(todo, review, shipped);
    // 행의 상태 이름·색은 상태 조인에서 온다(WP-870).
    IssueResponse reviewRow = page.items().get(1);
    assertThat(reviewRow.statusName()).isEqualTo("검토 중");
    assertThat(reviewRow.statusColor()).isEqualTo("PURPLE");
    // 마감 모드에서도 완료 범주 상태는 닫힘 버킷(맨 뒤)이다.
    assertThat(ids(page(due(), 100, null))).containsExactly(todo, review, shipped);
  }

  @Test
  void statusModeSeparatesStatusesInSameCategoryAcrossPages() {
    // 같은 범주(IN_PROGRESS)에 상태 둘 — 표시 순서는 진행 중(기본) → 검토 대기. 시드는 섞어 둔다(WP-2971).
    long review1 = seed("review1", "LOW", null, null);
    long todo = seed("todo", "LOW", null, null);
    long progress = seed("progress", "HIGH", null, "IN_PROGRESS");
    long review2 = seed("review2", "HIGH", null, null);
    long done = seed("done", "LOW", null, "DONE");
    fx.moveToCustomStatus(review1, p, "검토 대기", "IN_PROGRESS", "PURPLE");
    fx.moveToCustomStatus(review2, p, "검토 대기2", "IN_PROGRESS", "PURPLE");
    // 「검토 대기2」를 「검토 대기」 앞으로 — position 으로 순서가 정해짐을 본다.
    dsl.update(PROJECT_STATUS)
        .set(PROJECT_STATUS.POSITION, -1)
        .where(PROJECT_STATUS.PROJECT_ID.eq(p.id()).and(PROJECT_STATUS.NAME.eq("검토 대기2")))
        .execute();

    // 상태 순서(할 일 → 진행 중 범주 안에서 position 순 → 완료)가 우선순위보다 먼저다.
    List<Long> all = ids(page(mode("status"), 100, null));
    assertThat(all.get(0)).isEqualTo(todo);
    assertThat(all.indexOf(review2)).isLessThan(all.indexOf(progress));
    assertThat(all.indexOf(progress)).isLessThan(all.indexOf(review1));
    assertThat(all.get(all.size() - 1)).isEqualTo(done);
    // 페이지를 1건씩 끊어도 같은 순서 — 같은 범주 두 상태가 섹션 경계에서 섞이지 않는다.
    assertThat(pageThrough(mode("status"), 1)).containsExactlyElementsOf(all);
  }

  /** WP-3383 — 화면은 취소 상태가 여럿이어도 「취소」 묶음 하나로 보이므로, 서버도 상태를 가르지 않고 우선순위 순으로 내린다. */
  @Test
  void statusModeMergesCanceledStatuses() {
    long canceledLow = seed("canceled-low", "LOW", null, "CANCELED");
    long droppedHigh = seed("dropped-high", "HIGH", null, null);
    long done = seed("done", "LOW", null, "DONE");
    fx.moveToCustomStatus(droppedHigh, p, "폐기", "CANCELED", "GRAY");

    // 「취소」(기본)가 「폐기」보다 앞선 상태여도 우선순위가 높은 폐기 작업이 먼저다.
    assertThat(ids(page(mode("status"), 100, null)))
        .containsExactly(done, droppedHigh, canceledLow);
    assertThat(pageThrough(mode("status"), 1)).containsExactly(done, droppedHigh, canceledLow);
  }

  @Test
  void priorityModePutsCanceledLast() {
    long canceledHigh = seed("canceled-high", "HIGH", null, "CANCELED");
    long low = seed("low", "LOW", null, null);
    long doneMid = seed("done-mid", "MID", null, "DONE");
    long high = seed("high", "HIGH", date(10, 1), null);
    long canceledLow = seed("canceled-low", "LOW", null, "CANCELED");

    // 취소가 아닌 행(완료 포함)은 우선순위 순, 취소는 맨 뒤에서 다시 우선순위 순.
    assertThat(ids(page(mode("priority"), 100, null)))
        .containsExactly(high, doneMid, low, canceledHigh, canceledLow);
  }

  /** WP-3436 — 「매우 높음」이 「낮음」과 같은 순위로 밀리면 다음 페이지에서 와 이미 본 자리 위로 끼어든다. */
  @Test
  void priorityModeOrdersAllFiveLevels() {
    long lowest = seed("lowest", "LOWEST", null, null);
    long low = seed("low", "LOW", null, null);
    long mid = seed("mid", "MID", null, null);
    long high = seed("high", "HIGH", null, null);
    // 마감이 있어 같은 단계였다면 맨 뒤로 갈 행 — 우선순위가 마감보다 먼저임을 함께 본다.
    long highest = seed("highest", "HIGHEST", date(11, 1), null);

    assertThat(ids(page(mode("priority"), 100, null)))
        .containsExactly(highest, high, mid, low, lowest);
    assertThat(pageThrough(mode("priority"), 1)).containsExactly(highest, high, mid, low, lowest);
  }

  /** WP-3436 — 마감·상태 모드도 묶음(열린·완료·취소) 안에서 같은 5단계 순서다. */
  @Test
  void dueAndStatusModesOrderAllFiveLevelsWithinSection() {
    // 기대 순서: 할 일 5단계 → 완료 5단계 → 취소 5단계. 시드는 단계의 역순으로 넣어 id 순서에 기대지 않는다.
    List<Long> expected = new ArrayList<>();
    for (String status : Arrays.asList(null, "DONE", "CANCELED")) {
      List<Long> section = new ArrayList<>();
      for (String priority : List.of("LOWEST", "LOW", "MID", "HIGH", "HIGHEST")) {
        section.add(0, seed(status + "-" + priority, priority, null, status));
      }
      expected.addAll(section);
    }

    for (Map<String, String> base : List.of(due(), mode("status"))) {
      assertThat(ids(page(base, 100, null)))
          .as(base.toString())
          .containsExactlyElementsOf(expected);
      assertThat(pageThrough(base, 1)).as(base.toString()).containsExactlyElementsOf(expected);
    }
  }

  @Test
  void checklistPagesWithoutGapOrDuplicate() {
    // 같은 버킷·우선순위·마감 동률 행을 여럿 두어 id 동률 깨기와 센티널(마감 없음)이 페이지 경계에 걸리게 한다.
    seed("o1", "HIGH", date(10, 1), null);
    seed("o2", "HIGH", date(10, 1), null);
    seed("o3", "HIGH", date(10, 1), null);
    seed("t1", "MID", date(10, 24), null);
    seed("t2", "MID", date(10, 24), null);
    seed("n1", "LOW", null, null);
    seed("n2", "LOW", null, null);
    seed("n3", "HIGH", null, null);
    seed("d1", "LOW", null, "DONE");
    seed("d2", "LOW", null, "DONE");
    seed("c1", "MID", date(9, 1), "CANCELED");

    for (Map<String, String> base : List.of(due(), mode("status"), mode("priority"))) {
      List<Long> all = ids(page(base, 100, null));
      assertThat(all).hasSize(11);
      List<Long> paged = pageThrough(base, 2);
      assertThat(paged).as(base.toString()).containsExactlyElementsOf(all);
      assertThat(new HashSet<>(paged)).hasSize(paged.size());
    }
  }

  @Test
  void checklistOrderMatchesClientBucketOrder() {
    seed("later", "HIGH", date(11, 1), null);
    seed("over", "LOW", date(10, 1), null);
    seed("nodue", "HIGH", null, null);
    seed("today", "HIGH", date(10, 24), null);
    seed("week", "LOW", date(10, 25), null);
    seed("done", "HIGH", null, "DONE");

    IssueSearchResponse first = page(due(), 3, null);
    assertThat(first.items()).hasSize(3);
    int lastK1 = ChecklistCursor.decode(first.nextCursor()).k1();
    IssueSearchResponse second = page(due(), 100, first.nextCursor());
    assertThat(second.items()).isNotEmpty();
    // 둘째 페이지 모든 행의 버킷은 첫 페이지 마지막 행 버킷 이상 — 클라이언트가 이어 붙여도 섹션이 되돌아가지 않는다.
    for (IssueResponse it : second.items()) {
      assertThat(bucket(it)).isGreaterThanOrEqualTo(lastK1);
    }
  }

  @Test
  void dueModeRequiresTodayAndWeekEnd() throws Exception {
    Map<String, String> noToday = new HashMap<>(Map.of("order", "checklist", "mode", "due"));
    noToday.put("weekEnd", WEEK_END);
    assertThatThrownBy(() -> issueSearchService.search(me, p.key(), noToday))
        .isInstanceOf(InvalidIssueFilterException.class);
    // HTTP 로는 400.
    String url =
        "/api/v1/projects/" + p.key() + "/issues?order=checklist&mode=due&weekEnd=" + WEEK_END;
    assertThat(status(url)).isEqualTo(400);
    assertThat(status(url + "&today=2026-13-01")).isEqualTo(400);
    assertThat(status("/api/v1/projects/" + p.key() + "/issues?order=checklist&mode=nope"))
        .isEqualTo(400);
    assertThat(status("/api/v1/projects/" + p.key() + "/issues?order=nope")).isEqualTo(400);
    // 이번 주 끝이 오늘보다 앞서면 거꾸로 된 경계라 400.
    assertThat(status(url + "&today=2026-10-26")).isEqualTo(400);
  }

  @Test
  void sundayTodayEqualsWeekEndLeavesThisWeekEmpty() {
    // 일요일 — 오늘이 곧 이번 주 마지막 날. 내일 마감은 「이번 주」가 아니라 「예정」으로, 오늘 마감은 「오늘」로 간다.
    long tomorrow = seed("tomorrow", "HIGH", date(10, 26), null);
    long noDue = seed("nodue", "HIGH", null, null);
    long today = seed("today", "LOW", date(10, 25), null);
    long over = seed("over", "LOW", date(10, 24), null);
    Map<String, String> sunday =
        Map.of("order", "checklist", "mode", "due", "today", "2026-10-25", "weekEnd", "2026-10-25");

    assertThat(ids(page(sunday, 100, null))).containsExactly(over, today, tomorrow, noDue);
    // 페이지 경계마다 끊어 받아도 같은 순서 — 빈 「이번 주」 버킷을 건너뛰어도 커서가 이어진다.
    assertThat(pageThrough(sunday, 1)).containsExactly(over, today, tomorrow, noDue);
  }

  @Test
  void defaultOrderUnchangedWithoutOrderParam() {
    long a = fx.issue(p, "a", me, me, date(10, 1), null, T0.plusSeconds(60));
    long b = fx.issue(p, "b", me, me, null, null, T0.plusSeconds(180));
    long c = fx.issue(p, "c", me, me, null, null, T0.plusSeconds(120));

    IssueSearchResponse all = issueSearchService.search(me, p.key(), Map.of("size", "100"));
    assertThat(ids(all)).containsExactly(b, c, a);

    IssueSearchResponse first = issueSearchService.search(me, p.key(), Map.of("size", "2"));
    assertThat(IssueCursor.decode(first.nextCursor()).id()).isEqualTo(c);
    IssueSearchResponse second =
        issueSearchService.search(me, p.key(), Map.of("size", "2", "cursor", first.nextCursor()));
    assertThat(ids(second)).containsExactly(a);
  }

  @Test
  void checklistCursorRoundTripsAndRejectsOtherFormats() {
    ChecklistCursor c = new ChecklistCursor(2, 1, LocalDate.of(1, 1, 1), 42L);
    assertThat(ChecklistCursor.decode(c.encode())).isEqualTo(c);
    assertThatThrownBy(() -> ChecklistCursor.decode(IssueCursor.encode(T0, 1L)))
        .isInstanceOf(InvalidCursorException.class);
    // 기존 커서를 체크리스트 정렬에 보내면 400.
    seed("x", "LOW", null, null);
    assertThatThrownBy(() -> page(due(), 1, IssueCursor.encode(T0, 1L)))
        .isInstanceOf(InvalidCursorException.class);
  }

  // ---------------------------------------------------------------- 헬퍼

  private static LocalDate date(int month, int day) {
    return LocalDate.of(2026, month, day);
  }

  /** 우선순위·마감·상태를 정한 이슈 — 수정 시각은 모두 같게 두어 정렬이 updated_at 에 기대지 않음을 보인다. */
  private long seed(String title, String priority, LocalDate due, String status) {
    long id = fx.issue(p, title, me, me, due, status, T0);
    dsl.update(ISSUE).set(ISSUE.PRIORITY, priority).where(ISSUE.ID.eq(id)).execute();
    return id;
  }

  private static Map<String, String> mode(String mode) {
    return Map.of("order", "checklist", "mode", mode);
  }

  private static Map<String, String> due() {
    return Map.of("order", "checklist", "mode", "due", "today", TODAY, "weekEnd", WEEK_END);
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

  /** 응답 항목의 마감 버킷 — 서버 k1 과 같은 규칙(테스트 기준 today·weekEnd). */
  private static int bucket(IssueResponse it) {
    if ("DONE".equals(it.status())) return 5;
    if ("CANCELED".equals(it.status())) return 6;
    LocalDate d = it.dueDate();
    if (d == null) return 4;
    LocalDate today = LocalDate.parse(TODAY);
    if (d.isBefore(today)) return 0;
    if (d.equals(today)) return 1;
    if (!d.isAfter(LocalDate.parse(WEEK_END))) return 2;
    return 3;
  }

  private static List<Long> ids(IssueSearchResponse page) {
    return page.items().stream().map(IssueResponse::id).toList();
  }

  private int status(String url) throws Exception {
    return mvc.perform(
            get(url)
                .header(
                    "Authorization",
                    "Bearer " + jwtTokenProvider.generateAccessToken(me, "user-" + me)))
        .andReturn()
        .getResponse()
        .getStatus();
  }
}
