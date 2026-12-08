package com.workplace.issue;

import static com.workplace.jooq.Tables.ISSUE;
import static com.workplace.jooq.Tables.ISSUE_DEPENDENCY;
import static com.workplace.jooq.Tables.ISSUE_HISTORY;
import static org.assertj.core.api.Assertions.assertThat;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.delete;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import com.workplace.global.realtime.ResourceChangedEvent;
import com.workplace.project.dto.CreateProjectRequest;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.test.context.event.ApplicationEvents;
import org.springframework.test.context.event.RecordApplicationEvents;
import org.springframework.test.web.servlet.ResultActions;
import org.springframework.transaction.annotation.Transactional;

/**
 * WP-2508 다른 프로젝트 차단(의존성) 쓰기 경로 — 교차 추가·삭제, 권한(상대 읽기)·개인 프로젝트 거절, 존재 비노출, 순환 409, 양쪽 이력(상대 프로젝트
 * 키)·양쪽 알림.
 *
 * <p>프로젝트: WP(TEAM — alice 소유, reader 멤버), SYN(TEAM — bob 소유, alice 멤버). reader 는 SYN 을 읽을 수
 * 없다. @Transactional 이라 MockMvc 요청이 테스트 트랜잭션에 합류하고 끝나면 롤백된다 — 알림은 원인 이벤트({@link
 * ResourceChangedEvent})로 단언한다.
 */
@Transactional
@RecordApplicationEvents
class IssueDependencyCrossProjectApiTest extends CrossProjectDependencyTestBase {

  @Autowired ApplicationEvents events;

  /** SYN-1 이 WP-1 을 막는다(blockedBy) — 한 줄 (syn1 → wp1), 양쪽 이력에 상대 프로젝트 키. */
  @Test
  void crossProjectBlockedByAddsBothSides() throws Exception {
    add(alice, wp, wp1, syn, syn1, "blockedBy").andExpect(status().isOk());

    assertThat(
            dsl.fetchCount(
                ISSUE_DEPENDENCY,
                ISSUE_DEPENDENCY
                    .ISSUE_ID
                    .eq(issueId(synId, syn1))
                    .and(ISSUE_DEPENDENCY.BLOCKS_ISSUE_ID.eq(issueId(wpId, wp1)))))
        .isEqualTo(1);
    String mine = history(issueId(wpId, wp1), "DEPENDENCY_ADDED").get(0);
    assertThat(om.readTree(mine).get("other").get("projectKey").asString()).isEqualTo(syn);
    assertThat(om.readTree(mine).get("other").get("number").asInt()).isEqualTo(syn1);
    assertThat(om.readTree(mine).get("direction").asString()).isEqualTo("blockedBy");
    String theirs = history(issueId(synId, syn1), "DEPENDENCY_ADDED").get(0);
    assertThat(om.readTree(theirs).get("other").get("projectKey").asString()).isEqualTo(wp);
    assertThat(om.readTree(theirs).get("direction").asString()).isEqualTo("blocks");
  }

  /** 지우기 — 204, 행 없음, 양쪽에 DEPENDENCY_REMOVED. */
  @Test
  void crossProjectRemove() throws Exception {
    add(alice, wp, wp1, syn, syn1, "blockedBy").andExpect(status().isOk());
    call(
            delete(path(wp, wp1))
                .param("otherProjectKey", syn)
                .param("otherNumber", String.valueOf(syn1))
                .param("direction", "blockedBy"),
            alice)
        .andExpect(status().isNoContent());

    assertThat(depCount()).isZero();
    assertThat(history(issueId(wpId, wp1), "DEPENDENCY_REMOVED")).hasSize(1);
    assertThat(history(issueId(synId, syn1), "DEPENDENCY_REMOVED")).hasSize(1);
  }

  /** SYN-1 → WP-1 차단이 있을 때 WP-1 이 SYN-1 을 막으면 순환 — 409. */
  @Test
  void crossCycleIs409() throws Exception {
    add(alice, wp, wp1, syn, syn1, "blockedBy").andExpect(status().isOk());
    add(alice, wp, wp1, syn, syn1, "blocks").andExpect(status().isConflict());
    assertThat(depCount()).isEqualTo(1);
  }

  /** 읽을 수 없는 프로젝트의 이슈·없는 프로젝트·없는 번호는 모두 같은 400 본문 — 존재가 드러나지 않는다. */
  @Test
  void unreadableTargetIs400SameAsMissing() throws Exception {
    String unreadable = body(reader, wp, wp1, syn, syn1, "blockedBy");
    String noProject = body(reader, wp, wp1, "NOPE", 1, "blockedBy");
    String noNumber = body(reader, wp, wp1, syn, 999, "blockedBy");
    // timestamp 는 요청마다 달라 message 로 비교한다.
    String message = om.readTree(unreadable).get("message").asString();
    assertThat(message).isNotBlank();
    assertThat(om.readTree(noProject).get("message").asString()).isEqualTo(message);
    assertThat(om.readTree(noNumber).get("message").asString()).isEqualTo(message);
    assertThat(depCount()).isZero();
  }

  /** 개인 프로젝트가 낀 교차 차단은 어느 쪽이든 400 RELATION_CROSS_PROJECT_NOT_ALLOWED. */
  @Test
  void personalTargetRejected() throws Exception {
    String personal = personalProject();
    int p1 = newIssue(alice, personal, "개인");
    assertCode(add(alice, wp, wp1, personal, p1, "blocks"), "RELATION_CROSS_PROJECT_NOT_ALLOWED");
  }

  @Test
  void personalSourceRejected() throws Exception {
    String personal = personalProject();
    int p1 = newIssue(alice, personal, "개인");
    assertCode(add(alice, personal, p1, wp, wp1, "blocks"), "RELATION_CROSS_PROJECT_NOT_ALLOWED");
  }

  /** 상대 프로젝트 키를 소문자로 이 프로젝트 키로 줘도 같은 프로젝트로 본다. */
  @Test
  void explicitSameProjectKeyIsSameProject() throws Exception {
    add(alice, wp, wp1, wp.toLowerCase(), wp2, "blocks").andExpect(status().isOk());
    assertThat(
            dsl.fetchCount(
                ISSUE_DEPENDENCY,
                ISSUE_DEPENDENCY
                    .ISSUE_ID
                    .eq(issueId(wpId, wp1))
                    .and(ISSUE_DEPENDENCY.BLOCKS_ISSUE_ID.eq(issueId(wpId, wp2)))))
        .isEqualTo(1);
    // 같은 프로젝트여도 이력에 상대 프로젝트 키를 싣는다.
    String h = history(issueId(wpId, wp1), "DEPENDENCY_ADDED").get(0);
    assertThat(om.readTree(h).get("other").get("projectKey").asString()).isEqualTo(wp);
  }

  /** 옛 요청 모양 {otherNumber, direction} 은 같은 프로젝트로 200. */
  @Test
  void legacyOtherNumberOnlyStillWorks() throws Exception {
    Map<String, Object> m = new LinkedHashMap<>();
    m.put("otherNumber", wp2);
    m.put("direction", "blocks");
    call(post(path(wp, wp1)).content(om.writeValueAsString(m)), alice).andExpect(status().isOk());
    assertThat(depCount()).isEqualTo(1);
  }

  /** 읽을 수 없는 상대 DELETE 는 204 로 아무 일도 하지 않는다 — 행 그대로. */
  @Test
  void removeUnreadableIsNoop204() throws Exception {
    add(alice, wp, wp1, syn, syn1, "blockedBy").andExpect(status().isOk());
    call(
            delete(path(wp, wp1))
                .param("otherProjectKey", syn)
                .param("otherNumber", String.valueOf(syn1))
                .param("direction", "blockedBy"),
            reader)
        .andExpect(status().isNoContent());
    assertThat(depCount()).isEqualTo(1);
    assertThat(history(issueId(wpId, wp1), "DEPENDENCY_REMOVED")).isEmpty();
  }

  /** 존재하지 않는 상대 프로젝트 키로 DELETE 해도 204 로 아무 일도 하지 않는다 — 기존 행 그대로. */
  @Test
  void removeNonexistentProjectKeyIsNoop204() throws Exception {
    add(alice, wp, wp1, syn, syn1, "blockedBy").andExpect(status().isOk());
    call(
            delete(path(wp, wp1))
                .param("otherProjectKey", "NOPE" + System.nanoTime() % 100000)
                .param("otherNumber", String.valueOf(syn1))
                .param("direction", "blockedBy"),
            alice)
        .andExpect(status().isNoContent());
    assertThat(depCount()).isEqualTo(1);
    assertThat(history(issueId(wpId, wp1), "DEPENDENCY_REMOVED")).isEmpty();
  }

  /** 개인 프로젝트를 상대로 DELETE 해도 204 로 아무 일도 하지 않는다 — 기존 행 그대로. */
  @Test
  void removeAcrossPersonalProjectIsNoop204() throws Exception {
    String personal = personalProject();
    int p1 = newIssue(alice, personal, "개인");
    add(alice, wp, wp1, syn, syn1, "blockedBy").andExpect(status().isOk());
    call(
            delete(path(wp, wp1))
                .param("otherProjectKey", personal)
                .param("otherNumber", String.valueOf(p1))
                .param("direction", "blockedBy"),
            alice)
        .andExpect(status().isNoContent());
    assertThat(depCount()).isEqualTo(1);
    assertThat(history(issueId(wpId, wp1), "DEPENDENCY_REMOVED")).isEmpty();
  }

  /** 추가·삭제 모두 화면 갱신 신호가 두 이슈 각자의 프로젝트(WP·SYN)로 나간다. */
  @Test
  void notifiesBothProjects() throws Exception {
    events.clear();
    add(alice, wp, wp1, syn, syn1, "blockedBy").andExpect(status().isOk());
    assertThat(events.stream(ResourceChangedEvent.class).map(ResourceChangedEvent::scopeId))
        .containsExactlyInAnyOrder(wpId, synId);

    events.clear();
    call(
            delete(path(wp, wp1))
                .param("otherProjectKey", syn)
                .param("otherNumber", String.valueOf(syn1))
                .param("direction", "blockedBy"),
            alice)
        .andExpect(status().isNoContent());
    assertThat(events.stream(ResourceChangedEvent.class).map(ResourceChangedEvent::scopeId))
        .containsExactlyInAnyOrder(wpId, synId);
  }

  // ── 헬퍼 ────────────────────────────────────────────────────────────────────────────────

  private String personalProject() {
    return projectService
        .create(alice, new CreateProjectRequest(null, "alice 개인", null, "PERSONAL"))
        .key();
  }

  /** WP·SYN 이슈가 끝인 의존성 행 수 — 공유 DB 의 다른 행과 섞이지 않게 이 테스트의 프로젝트로 한정한다. */
  private int depCount() {
    var mine = dsl.select(ISSUE.ID).from(ISSUE).where(ISSUE.PROJECT_ID.in(wpId, synId));
    return dsl.fetchCount(
        ISSUE_DEPENDENCY,
        ISSUE_DEPENDENCY.ISSUE_ID.in(mine).or(ISSUE_DEPENDENCY.BLOCKS_ISSUE_ID.in(mine)));
  }

  private List<String> history(long issueId, String eventType) {
    return dsl.select(ISSUE_HISTORY.TO_VALUE)
        .from(ISSUE_HISTORY)
        .where(ISSUE_HISTORY.ISSUE_ID.eq(issueId).and(ISSUE_HISTORY.EVENT_TYPE.eq(eventType)))
        .orderBy(ISSUE_HISTORY.ID)
        .fetch(ISSUE_HISTORY.TO_VALUE);
  }

  private String path(String projectKey, int number) {
    return "/api/v1/projects/" + projectKey + "/issues/" + number + "/dependencies";
  }

  private ResultActions add(
      long caller, String key, int number, String otherKey, int otherNumber, String direction)
      throws Exception {
    Map<String, Object> m = new LinkedHashMap<>();
    m.put("otherProjectKey", otherKey);
    m.put("otherNumber", otherNumber);
    m.put("direction", direction);
    return call(post(path(key, number)).content(om.writeValueAsString(m)), caller);
  }

  /** 400 응답 본문 전체 — 같은 응답인지 비교한다. */
  private String body(
      long caller, String key, int number, String otherKey, int otherNumber, String direction)
      throws Exception {
    return add(caller, key, number, otherKey, otherNumber, direction)
        .andExpect(status().isBadRequest())
        .andReturn()
        .getResponse()
        .getContentAsString();
  }

  private void assertCode(ResultActions r, String code) throws Exception {
    r.andExpect(status().isBadRequest()).andExpect(jsonPath("$.errors.code").value(code));
  }
}
