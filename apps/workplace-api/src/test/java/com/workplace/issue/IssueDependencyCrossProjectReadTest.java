package com.workplace.issue;

import static com.workplace.jooq.Tables.ISSUE;
import static com.workplace.jooq.Tables.ISSUE_HISTORY;
import static org.assertj.core.api.Assertions.assertThat;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import com.workplace.support.TestFixtures;
import java.util.LinkedHashMap;
import java.util.Map;
import org.junit.jupiter.api.Test;
import org.springframework.test.web.servlet.request.MockHttpServletRequestBuilder;
import org.springframework.transaction.annotation.Transactional;
import tools.jackson.databind.JsonNode;

/**
 * WP-2508 다른 프로젝트 차단(의존성) 읽기 경로 — 요약의 {@code projectKey}·{@code hidden}, 볼 수 없는 선행의 가림, 「막힘」 계산·필터가
 * 가려진 선행도 세는지, 이력({@code DEPENDENCY_*})의 상대 프로젝트 가림.
 *
 * <p>프로젝트: WP(alice 소유, reader 멤버), SYN(bob 소유, alice 멤버). reader 는 SYN 을 읽을 수 없다.
 */
@Transactional
class IssueDependencyCrossProjectReadTest extends CrossProjectDependencyTestBase {

  /** 교차 차단 요약에 상대 프로젝트 키가 실리고, 막힘이 켜지며, 반대쪽 blocks 에도 이쪽 키가 실린다. */
  @Test
  void detailShowsCrossProjectKey() throws Exception {
    link(wp, wp1, syn, syn1, "blockedBy");

    JsonNode s = detail(alice, wp, wp1).get("summary");
    assertThat(s.get("blockedBy").get(0).get("projectKey").asString()).isEqualTo(syn);
    assertThat(s.get("blockedBy").get(0).get("number").asInt()).isEqualTo(syn1);
    assertThat(s.get("blockedBy").get(0).get("hidden").asBoolean()).isFalse();
    assertThat(s.get("blocked").asBoolean()).isTrue();

    JsonNode other = detail(alice, syn, syn1).get("summary");
    assertThat(other.get("blocks").get(0).get("projectKey").asString()).isEqualTo(wp);
  }

  /** 상대 프로젝트를 읽을 수 없으면 키·번호·제목 없이 hidden 자리표시, 분류(status)만 남고 막힘은 그대로 켜진다. */
  @Test
  void unreadableViewerSeesHidden() throws Exception {
    link(wp, wp1, syn, syn1, "blockedBy");

    JsonNode s = detail(reader, wp, wp1).get("summary");
    JsonNode b = s.get("blockedBy").get(0);
    assertThat(b.get("hidden").asBoolean()).isTrue();
    assertThat(b.get("number").asInt()).isZero();
    assertThat(b.get("title").isNull()).isTrue();
    assertThat(b.get("projectKey").isNull()).isTrue();
    assertThat(b.get("status").asString()).isEqualTo("TODO");
    assertThat(s.get("blocked").asBoolean()).isTrue();
  }

  /** blocks 방향도 같다 — 상대(SYN)를 읽을 수 없는 조회자에게는 hidden 자리표시만 남는다. */
  @Test
  void unreadableViewerSeesHiddenOnBlocksSide() throws Exception {
    link(wp, wp1, syn, syn1, "blocks");

    JsonNode b = detail(reader, wp, wp1).get("summary").get("blocks").get(0);
    assertThat(b.get("hidden").asBoolean()).isTrue();
    assertThat(b.get("number").asInt()).isZero();
    assertThat(b.get("title").isNull()).isTrue();
    assertThat(b.get("projectKey").isNull()).isTrue();
  }

  /** 가려진 선행도 blocked=true 필터에 센다 — 목록 항목의 blockedBy 는 hidden. */
  @Test
  void hiddenBlockerStillBlocks() throws Exception {
    link(wp, wp1, syn, syn1, "blockedBy");

    JsonNode items = list(reader, wp, "blocked=true").get("items");
    assertThat(items).hasSize(1);
    assertThat(items.get(0).get("number").asInt()).isEqualTo(wp1);
    assertThat(items.get(0).get("blockedBy").get(0).get("hidden").asBoolean()).isTrue();
    assertThat(items.get(0).get("blockedBy").get(0).get("title").isNull()).isTrue();
  }

  /** 선행(SYN-1)을 완료하면 막힘이 풀린다. */
  @Test
  void closingBlockerClearsBlocked() throws Exception {
    link(wp, wp1, syn, syn1, "blockedBy");
    dsl.update(ISSUE)
        .set(ISSUE.STATUS, "DONE")
        .set(ISSUE.STATUS_ID, TestFixtures.defaultStatusId(ISSUE.PROJECT_ID, "DONE"))
        .where(ISSUE.PROJECT_ID.eq(synId).and(ISSUE.NUMBER.eq(syn1)))
        .execute();

    assertThat(detail(alice, wp, wp1).get("summary").get("blocked").asBoolean()).isFalse();
  }

  /** 이력의 DEPENDENCY_ADDED 는 읽을 수 없는 조회자에게 other 가 hidden, 읽을 수 있으면 상대 키가 보인다. */
  @Test
  void historyRedactsUnreadableDependency() throws Exception {
    link(wp, wp1, syn, syn1, "blockedBy");

    String hidden = dependencyAddedValue(detail(reader, wp, wp1));
    assertThat(hidden).contains("\"hidden\":true").doesNotContain(syn);
    String visible = dependencyAddedValue(detail(alice, wp, wp1));
    assertThat(visible).contains("\"projectKey\":\"" + syn + "\"");
  }

  /** 상대 키가 없는 옛 이력 행은 같은 프로젝트로 보고 가리지 않는다. */
  @Test
  void legacyDependencyHistoryNotRedacted() throws Exception {
    long issueId = issueId(wpId, wp1);
    String legacy = "{\"other\":{\"number\":2,\"title\":\"옛 상대\"},\"direction\":\"blocks\"}";
    dsl.insertInto(ISSUE_HISTORY)
        .set(ISSUE_HISTORY.ISSUE_ID, issueId)
        .set(ISSUE_HISTORY.ACTOR_ID, alice)
        .set(ISSUE_HISTORY.EVENT_TYPE, "DEPENDENCY_ADDED")
        .set(ISSUE_HISTORY.TO_VALUE, legacy)
        .execute();

    assertThat(dependencyAddedValue(detail(reader, wp, wp1)))
        .contains("옛 상대")
        .doesNotContain("hidden");
  }

  /** 같은 프로젝트 차단 요약에도 projectKey 가 실리고 hidden 은 아니다. */
  @Test
  void sameProjectSummaryHasProjectKey() throws Exception {
    link(wp, wp1, wp, wp2, "blockedBy");

    JsonNode b = detail(reader, wp, wp1).get("summary").get("blockedBy").get(0);
    assertThat(b.get("projectKey").asString()).isEqualTo(wp);
    assertThat(b.get("number").asInt()).isEqualTo(wp2);
    assertThat(b.get("hidden").asBoolean()).isFalse();
  }

  // ── 헬퍼 ────────────────────────────────────────────────────────────────────────────────

  /** alice 로 교차(또는 같은 프로젝트) 차단을 건다 — 쓰기 경로는 Task 1 의 API 를 그대로 쓴다. */
  private void link(String key, int number, String otherKey, int otherNumber, String direction)
      throws Exception {
    Map<String, Object> m = new LinkedHashMap<>();
    m.put("otherProjectKey", otherKey);
    m.put("otherNumber", otherNumber);
    m.put("direction", direction);
    call(
            post("/api/v1/projects/" + key + "/issues/" + number + "/dependencies")
                .content(om.writeValueAsString(m)),
            alice)
        .andExpect(status().isOk());
  }

  private JsonNode detail(long caller, String key, int number) throws Exception {
    return read(get("/api/v1/projects/" + key + "/issues/" + number), caller);
  }

  private JsonNode list(long caller, String key, String query) throws Exception {
    return read(get("/api/v1/projects/" + key + "/issues?" + query), caller);
  }

  private JsonNode read(MockHttpServletRequestBuilder req, long caller) throws Exception {
    String body =
        call(req, caller).andExpect(status().isOk()).andReturn().getResponse().getContentAsString();
    return om.readTree(body);
  }

  /** 상세 이력 중 DEPENDENCY_ADDED 의 toValue(JSON 문자열). */
  private String dependencyAddedValue(JsonNode detail) {
    for (JsonNode h : detail.get("history")) {
      if ("DEPENDENCY_ADDED".equals(h.get("eventType").asString())) {
        return h.get("toValue").asString();
      }
    }
    throw new AssertionError("DEPENDENCY_ADDED 이력 없음");
  }
}
