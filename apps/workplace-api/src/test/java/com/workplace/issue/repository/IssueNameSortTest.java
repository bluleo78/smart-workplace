package com.workplace.issue.repository;

import static com.workplace.jooq.Tables.ISSUE;
import static com.workplace.jooq.Tables.ISSUE_ASSIGNEE;
import static com.workplace.jooq.Tables.USER;
import static org.assertj.core.api.Assertions.assertThat;

import com.workplace.issue.MeIssuesTestFixtures;
import com.workplace.issue.MeIssuesTestFixtures.ProjectRef;
import com.workplace.issue.dto.IssueResponse;
import com.workplace.issue.dto.IssueSearchResponse;
import com.workplace.issue.service.IssueSearchService;
import com.workplace.support.IntegrationTestBase;
import com.workplace.support.NameOrderSamples;
import java.time.Instant;
import java.time.ZoneOffset;
import java.util.ArrayList;
import java.util.Comparator;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.function.BiFunction;
import org.jooq.DSLContext;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.transaction.annotation.Transactional;

/**
 * WP-3449: 이슈 목록의 이름 정렬(담당자·보고자·상태 이름)이 「한글 → 영문」 한 차례로 서고, ORDER BY 와 커서 비교가 같은 식이라 쪽을 나눠 받아도 한 번에
 * 받은 것과 같은지 본다.
 */
@Transactional
class IssueNameSortTest extends IntegrationTestBase {

  @Autowired IssueSearchService issueSearchService;
  @Autowired MeIssuesTestFixtures fx;
  @Autowired DSLContext dsl;

  private static final Instant T0 = Instant.parse("2026-10-01T00:00:00Z");

  private long me;
  private ProjectRef p;

  /** 시드마다 1초씩 늘리는 수정 시각 — 같은 이름끼리는 나중에 시드한 것이 앞선다. */
  private int tick;

  /** 시드한 이슈와 그 정렬 이름(비어 있으면 null). */
  private record Seeded(long id, String name, int tick) {}

  @BeforeEach
  void seedCaller() {
    me = fx.loginUser("c");
    p = fx.project(me, "P");
    tick = 0;
  }

  @Test
  void assigneeAndReporterNameOrderSurvivesPaging() {
    List<Seeded> seeded = new ArrayList<>();
    Map<String, Long> users = new HashMap<>();
    for (String name : NameOrderSamples.INPUT) {
      long user = namedUser(name);
      users.put(name, user);
      seeded.add(seedPerson(user, name));
    }
    // 똑같은 이름의 사용자 둘 — 이름이 같으면 다음 키(수정 시각·id)가 쪽 경계를 가른다.
    for (String name : List.of("강민", "Bob")) seeded.add(seedPerson(namedUser(name), name));
    // 담당자·보고자 없는 이슈 둘.
    for (int i = 0; i < 2; i++) {
      Seeded none = seedPerson(null, null);
      dsl.update(ISSUE).set(ISSUE.REPORTER_ID, (Long) null).where(ISSUE.ID.eq(none.id())).execute();
      seeded.add(none);
    }
    // 담당자 「Zed·하준」 은 앞서는 이름 「하준」 자리에 선다(보고자도 하준).
    Seeded both = seedPerson(users.get("하준"), "하준");
    dsl.insertInto(ISSUE_ASSIGNEE)
        .set(ISSUE_ASSIGNEE.ISSUE_ID, both.id())
        .set(ISSUE_ASSIGNEE.USER_ID, users.get("Zed"))
        .set(ISSUE_ASSIGNEE.ASSIGNED_BY, me)
        .execute();
    seeded.add(both);

    for (String key : List.of("assignee", "reporter")) {
      for (String direction : List.of("asc", "desc")) {
        List<Long> expected = expected(seeded, direction.equals("desc"));
        Map<String, String> params = Map.of("sort", key, "direction", direction);
        assertThat(ids(page(params, 100, null)))
            .as(key + " " + direction)
            .containsExactlyElementsOf(expected);
        for (int size : List.of(1, 3)) {
          assertThat(pageThrough(params, size))
              .as(key + " " + direction + " size=" + size)
              .containsExactlyElementsOf(expected);
        }
      }
    }
  }

  @Test
  void statusNameOrderPutsKoreanFirstAcrossProjects() {
    ProjectRef q = fx.project(me, "Q");
    long upper = seedStatus(p, "Review");
    long korean = seedStatus(p, "검토");
    long lower = seedStatus(q, "review");
    // 같은 상태의 둘째 이슈 — 나중에 시드해 같은 상태 안에서 앞선다.
    long upper2 = seedSameStatus(p, upper);
    long korean2 = seedSameStatus(p, korean);
    long lower2 = seedSameStatus(q, lower);

    Map<String, List<Long>> expected =
        Map.of(
            "asc", List.of(korean2, korean, lower2, lower, upper2, upper),
            "desc", List.of(upper2, upper, lower2, lower, korean2, korean));
    expected.forEach(
        (direction, order) -> {
          Map<String, String> params = Map.of("sort", "statusName", "direction", direction);
          assertThat(ids(mine(params, 100, null))).as(direction).containsExactlyElementsOf(order);
          for (int size : List.of(1, 3)) {
            assertThat(follow((s, c) -> mine(params, s, c), size))
                .as(direction + " size=" + size)
                .containsExactlyElementsOf(order);
          }
        });
  }

  // ---------------------------------------------------------------- 헬퍼

  private long namedUser(String name) {
    long id = fx.loginUser("u");
    dsl.update(USER).set(USER.NAME, name).where(USER.ID.eq(id)).execute();
    return id;
  }

  /** 담당자와 보고자가 같은 사람인 이슈 — 사람이 없으면 담당자 없이 만든다(보고자는 호출자가 비운다). */
  private Seeded seedPerson(Long user, String name) {
    int at = ++tick;
    long id = fx.issue(p, "i" + at, user == null ? me : user, user, null, null, T0.plusSeconds(at));
    return new Seeded(id, name, at);
  }

  private long seedStatus(ProjectRef proj, String statusName) {
    long id = seedPlain(proj);
    fx.moveToCustomStatus(id, proj, statusName, "IN_PROGRESS", "PURPLE");
    touch(id);
    return id;
  }

  private long seedSameStatus(ProjectRef proj, long sibling) {
    long id = seedPlain(proj);
    var status =
        dsl.select(ISSUE.STATUS, ISSUE.STATUS_ID)
            .from(ISSUE)
            .where(ISSUE.ID.eq(sibling))
            .fetchSingle();
    dsl.update(ISSUE)
        .set(ISSUE.STATUS, status.value1())
        .set(ISSUE.STATUS_ID, status.value2())
        .where(ISSUE.ID.eq(id))
        .execute();
    touch(id);
    return id;
  }

  private long seedPlain(ProjectRef proj) {
    int at = ++tick;
    return fx.issue(proj, "s" + at, me, me, null, null, T0.plusSeconds(at));
  }

  /** 상태를 바꾼 뒤 수정 시각을 다시 시드 차례로 맞춘다. */
  private void touch(long issueId) {
    dsl.update(ISSUE)
        .set(ISSUE.UPDATED_AT, T0.plusSeconds(tick).atOffset(ZoneOffset.UTC))
        .where(ISSUE.ID.eq(issueId))
        .execute();
  }

  /** 표본 차례(내림차순은 역순) → 같은 이름은 최근 수정 먼저, 이름 없는 것은 방향과 무관하게 맨 뒤. */
  private static List<Long> expected(List<Seeded> seeded, boolean desc) {
    Comparator<Integer> byRank = desc ? Comparator.reverseOrder() : Comparator.naturalOrder();
    Comparator<Seeded> byName =
        Comparator.comparing(
            s -> s.name() == null ? null : NameOrderSamples.SORTED.indexOf(s.name()),
            Comparator.nullsLast(byRank));
    return seeded.stream()
        .sorted(byName.thenComparing(Comparator.comparingInt(Seeded::tick).reversed()))
        .map(Seeded::id)
        .toList();
  }

  private IssueSearchResponse page(Map<String, String> base, int size, String cursor) {
    return issueSearchService.search(me, p.key(), params(base, size, cursor));
  }

  private IssueSearchResponse mine(Map<String, String> base, int size, String cursor) {
    return issueSearchService.searchMine(me, params(base, size, cursor));
  }

  private static Map<String, String> params(Map<String, String> base, int size, String cursor) {
    Map<String, String> params = new HashMap<>(base);
    params.put("size", String.valueOf(size));
    if (cursor != null) params.put("cursor", cursor);
    return params;
  }

  private List<Long> pageThrough(Map<String, String> base, int size) {
    return follow((s, c) -> page(base, s, c), size);
  }

  /** size 단위로 nextCursor 를 끝까지 따라가 모은 id — 끝나지 않으면 실패. */
  private static List<Long> follow(
      BiFunction<Integer, String, IssueSearchResponse> fetch, int size) {
    List<Long> out = new ArrayList<>();
    String cursor = null;
    for (int guard = 0; guard < 50; guard++) {
      IssueSearchResponse page = fetch.apply(size, cursor);
      out.addAll(ids(page));
      if (page.nextCursor() == null) return out;
      cursor = page.nextCursor();
    }
    throw new AssertionError("커서 순회가 끝나지 않았다");
  }

  private static List<Long> ids(IssueSearchResponse page) {
    return page.items().stream().map(IssueResponse::id).toList();
  }
}
