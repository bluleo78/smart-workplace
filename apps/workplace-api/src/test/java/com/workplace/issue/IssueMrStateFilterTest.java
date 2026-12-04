package com.workplace.issue;

import static org.assertj.core.api.Assertions.assertThat;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import com.workplace.devlink.repository.DevLinkRepository;
import com.workplace.devlink.repository.DevLinkRepository.Link;
import com.workplace.issue.dto.MrSummary;
import java.time.Instant;
import java.util.ArrayList;
import java.util.HashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.transaction.annotation.Transactional;
import tools.jackson.databind.JsonNode;

/**
 * 이슈 목록의 MR 대표 상태 필터·응답 값(WP-2342) — 대표 = OPENED &gt; MERGED &gt; CLOSED 한 개, 값은
 * NONE|OPENED|MERGED|CLOSED (쉼표 복수는 OR, 소문자 허용, 그 밖은 400). 응답에는 대표 상태(mrState)와 나머지 MR 수(mrExtra)가
 * 실린다.
 */
@Transactional
class IssueMrStateFilterTest extends IssueComponentTestSupport {

  @Autowired DevLinkRepository devLinks;

  /** MR 없음. */
  private int none;

  /** OPENED 1개. */
  private int opened;

  /** OPENED + MERGED — 대표는 OPENED, mrExtra 1. */
  private int openedMerged;

  /** MERGED 만. */
  private int merged;

  /** CLOSED + MERGED — 대표는 MERGED. */
  private int closedMerged;

  /** CLOSED 만. */
  private int closed;

  /** 여섯 가지 MR 구성의 이슈를 시드한다. */
  @BeforeEach
  void seedIssues() throws Exception {
    none = issue();
    opened = issue("OPENED");
    openedMerged = issue("OPENED", "MERGED");
    merged = issue("MERGED");
    closedMerged = issue("CLOSED", "MERGED");
    closed = issue("CLOSED");
  }

  /** OPENED 대표인 두 건. */
  @Test
  void filterOpened() throws Exception {
    assertThat(search("OPENED")).containsExactlyInAnyOrder(opened, openedMerged);
  }

  /** MERGED 는 대표가 MERGED 인 이슈만 — OPENED 가 함께 있으면 빠지고, CLOSED 와 함께 있으면 든다. */
  @Test
  void filterMergedIsRepresentativeOnly() throws Exception {
    assertThat(search("MERGED")).containsExactlyInAnyOrder(merged, closedMerged);
  }

  /** CLOSED 는 CLOSED 만 있는 이슈. */
  @Test
  void filterClosed() throws Exception {
    assertThat(search("CLOSED")).containsExactly(closed);
  }

  /** NONE 은 MR 이 하나도 없는 이슈. */
  @Test
  void filterNone() throws Exception {
    assertThat(search("NONE")).containsExactly(none);
  }

  /** 쉼표로 이은 값은 OR. */
  @Test
  void filterOrCombination() throws Exception {
    assertThat(search("NONE,OPENED")).containsExactlyInAnyOrder(none, opened, openedMerged);
  }

  /** 값은 소문자도 받는다(파라미터 키는 mrState 그대로). */
  @Test
  void lowercaseAccepted() throws Exception {
    assertThat(search("merged")).containsExactlyInAnyOrder(merged, closedMerged);
  }

  /** 그 밖의 값은 400 이고 field 는 mrState. */
  @Test
  void invalidValue400() throws Exception {
    call(get("/api/v1/projects/" + key + "/issues").param("mrState", "bogus"), ownerId)
        .andExpect(status().isBadRequest())
        .andExpect(jsonPath("$.errors.mrState").exists());
  }

  /** 응답은 대표 상태와 나머지 MR 수를 싣고, MR 이 없는 이슈는 두 필드를 생략한다. */
  @Test
  void responseCarriesRepresentative() throws Exception {
    JsonNode res =
        json(call(get("/api/v1/projects/" + key + "/issues"), ownerId).andExpect(status().isOk()));
    JsonNode om1 = byNumber(res, openedMerged);
    assertThat(om1.get("mrState").asString()).isEqualTo("OPENED");
    assertThat(om1.get("mrExtra").asInt()).isEqualTo(1);
    JsonNode single = byNumber(res, closed);
    assertThat(single.get("mrState").asString()).isEqualTo("CLOSED");
    assertThat(single.get("mrExtra").asInt()).isZero();
    JsonNode cm = byNumber(res, closedMerged);
    assertThat(cm.get("mrState").asString()).isEqualTo("MERGED");
    assertThat(cm.get("mrExtra").asInt()).isEqualTo(1);
    JsonNode noMr = byNumber(res, none);
    assertThat(noMr.has("mrState")).isFalse();
    assertThat(noMr.has("mrExtra")).isFalse();
  }

  /** BRANCH·COMMIT 행(state=null)만 있는 이슈는 MR 이 없는 것으로 본다 — NONE 에만 걸리고 응답에 MR 필드가 없다. */
  @Test
  void branchAndCommitRowsDoNotCountAsMr() throws Exception {
    JsonNode created = createdIssue(ownerId, Map.of());
    long id = created.get("id").asLong();
    int number = created.get("number").asInt();
    for (String kind : List.of(DevLinkRepository.BRANCH, DevLinkRepository.COMMIT)) {
      devLinks.upsertLink(
          projectId,
          new Link(
              id,
              kind,
              "ext-" + kind,
              kind,
              "dev",
              "https://git.example/" + kind,
              null,
              null,
              null,
              null,
              Instant.now()));
    }
    assertThat(search("NONE")).contains(number);
    assertThat(search("OPENED")).doesNotContain(number);
    assertThat(search("MERGED")).doesNotContain(number);
    assertThat(search("CLOSED")).doesNotContain(number);
    JsonNode res =
        json(call(get("/api/v1/projects/" + key + "/issues"), ownerId).andExpect(status().isOk()));
    JsonNode row = byNumber(res, number);
    assertThat(row.has("mrState")).isFalse();
    assertThat(row.has("mrExtra")).isFalse();
  }

  /**
   * 알 수 없는 상태의 MR 만 있는 이슈는 열에서 대표가 없어(mrState 생략) 필터 NONE 에도 든다 — 열과 필터의 판정이 같다(WP-2342 리뷰 후속). 알려진
   * 상태 필터에는 걸리지 않고, 알려진 MR 이 함께 있으면 그 MR 의 대표를 따른다.
   */
  @Test
  void unknownStateMrCountsAsNone() throws Exception {
    int weird = issue("WEIRD");
    int weirdMerged = issue("WEIRD", "MERGED");
    assertThat(search("NONE")).contains(weird).doesNotContain(weirdMerged);
    assertThat(search("OPENED")).doesNotContain(weird);
    assertThat(search("MERGED")).contains(weirdMerged).doesNotContain(weird);
    assertThat(search("CLOSED")).doesNotContain(weird, weirdMerged);
    JsonNode res =
        json(call(get("/api/v1/projects/" + key + "/issues"), ownerId).andExpect(status().isOk()));
    assertThat(byNumber(res, weird).has("mrState")).isFalse();
    assertThat(byNumber(res, weirdMerged).get("mrState").asString()).isEqualTo("MERGED");
  }

  /** 프로젝트 횡단(/me/issues) 목록도 같은 필터를 쓴다. */
  @Test
  void crossProjectMeIssues() throws Exception {
    JsonNode res =
        json(
            call(get("/api/v1/me/issues").param("mrState", "OPENED"), ownerId)
                .andExpect(status().isOk()));
    List<Integer> numbers = new ArrayList<>();
    res.get("items").forEach(it -> numbers.add(it.get("number").asInt()));
    assertThat(numbers).containsExactlyInAnyOrder(opened, openedMerged);
  }

  /** size=1 로 쪽을 나눠 읽어도 합친 집합이 한 번에 읽은 것과 같다. */
  @Test
  void cursorSecondPage() throws Exception {
    Set<Integer> seen = new HashSet<>();
    String cursor = null;
    for (int i = 0; i < 5; i++) {
      var req =
          get("/api/v1/projects/" + key + "/issues").param("mrState", "OPENED").param("size", "1");
      if (cursor != null) {
        req.param("cursor", cursor);
      }
      JsonNode res = json(call(req, ownerId).andExpect(status().isOk()));
      res.get("items").forEach(it -> seen.add(it.get("number").asInt()));
      JsonNode next = res.get("nextCursor");
      if (next == null || next.isNull()) {
        break;
      }
      cursor = next.asString();
    }
    assertThat(seen).containsExactlyInAnyOrder(opened, openedMerged);
  }

  /** 대표 선택(OPENED &gt; MERGED &gt; CLOSED)과 나머지 수 — 순수 함수 단위 검증. */
  @Test
  void representativePicksByPriority() {
    var s = MrSummary.of(List.of("CLOSED", "MERGED"));
    assertThat(s.state()).isEqualTo("MERGED");
    assertThat(s.extra()).isEqualTo(1);
    var o = MrSummary.of(List.of("MERGED", "OPENED", "CLOSED"));
    assertThat(o.state()).isEqualTo("OPENED");
    assertThat(o.extra()).isEqualTo(2);
  }

  /** mrState 파라미터로 검색한 이슈 번호들(프로젝트 목록). */
  private List<Integer> search(String mrState) throws Exception {
    JsonNode res =
        json(
            call(get("/api/v1/projects/" + key + "/issues").param("mrState", mrState), ownerId)
                .andExpect(status().isOk()));
    List<Integer> out = new ArrayList<>();
    res.get("items").forEach(it -> out.add(it.get("number").asInt()));
    return out;
  }

  /** 응답 items 에서 번호로 한 건을 찾는다. */
  private static JsonNode byNumber(JsonNode res, int number) {
    for (JsonNode it : res.get("items")) {
      if (it.get("number").asInt() == number) {
        return it;
      }
    }
    throw new AssertionError("이슈 #" + number + " 가 응답에 없다");
  }

  /** 이슈를 만들고 주어진 상태의 MR 을 하나씩 연결한다 — 만든 이슈 번호. */
  private int issue(String... mrStates) throws Exception {
    JsonNode created = createdIssue(ownerId, Map.of());
    long id = created.get("id").asLong();
    int i = 0;
    for (String state : mrStates) {
      i++;
      devLinks.upsertLink(
          projectId,
          new Link(
              id,
              DevLinkRepository.MR,
              String.valueOf(i),
              "MR " + i,
              "dev",
              "https://git.example/mr/" + i,
              state,
              "feat/x",
              "main",
              null,
              Instant.now()));
    }
    return created.get("number").asInt();
  }
}
