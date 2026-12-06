package com.workplace.issue.controller;

import static com.workplace.jooq.Tables.ISSUE;
import static org.assertj.core.api.Assertions.assertThat;

import com.workplace.issue.AgentWorkTestSupport;
import com.workplace.issue.dto.CreateIssueRequest;
import com.workplace.issue.dto.IssueResponse;
import com.workplace.issue.outbound.AgentWorkNoticeEvent;
import com.workplace.issue.repository.IssueTypeRepository;
import com.workplace.project.dto.CreateProjectRequest;
import com.workplace.support.TestFixtures;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.http.HttpMethod;
import org.springframework.http.ResponseEntity;
import org.springframework.test.context.event.ApplicationEvents;
import org.springframework.test.context.event.RecordApplicationEvents;

/** REVIEW 행 note 일괄 갱신 API(WP-2444) — 실제 HTTP 로 상태 유지·알림 없음·상위 이슈 합침·접근 검사(전부 거절)·입력 검증을 본다. */
@RecordApplicationEvents
class AgentWorkReviewNoteControllerTest extends AgentWorkTestSupport {

  private static final String PATH = "/api/v1/agent-work/review-notes";

  @Autowired ApplicationEvents events;
  @Autowired IssueTypeRepository issueTypeRepository;

  private String key(int number) {
    return projectKey + "-" + number;
  }

  /** 이슈에 AI(agentId) 작업 행을 시드한다. */
  private void seedRow(long issue, long worker, String state, String note) {
    inTenantRun(
        () ->
            agentWorkRepository.insertOutcome(
                issue, worker, "claude", state, note, null, null, null, null));
  }

  private IssueResponse newIssue(String title) {
    return inTenant(
        () ->
            issueService.create(
                humanId,
                projectKey,
                new CreateIssueRequest(title, "본문", "MID", null, List.of(), null, null, null)));
  }

  /** 상위 이슈에 잇는 진짜 하위 작업(SUBTASK 유형 + 상위 번호) — 서비스 경로로 만든다. */
  private IssueResponse newChild(int parentNumber, String title) {
    return inTenant(
        () -> {
          long typeId =
              issueTypeRepository.findByProjectAndName(projectId, "SUBTASK").orElseThrow().id();
          return issueService.create(
              humanId,
              projectKey,
              new CreateIssueRequest(
                  title, "본문", "MID", null, List.of(), typeId, parentNumber, null));
        });
  }

  /** 에픽 자식처럼 SUBTASK 가 아닌데 parent_issue_id 가 있는 이슈 — 유형 절차 없이 관계만 직접 잇는다. */
  private IssueResponse newEpicChild(long parentId, String title) {
    var c = newIssue(title);
    inTenantRun(
        () ->
            dsl.update(ISSUE)
                .set(ISSUE.PARENT_ISSUE_ID, parentId)
                .where(ISSUE.ID.eq(c.id()))
                .execute());
    return c;
  }

  private ResponseEntity<String> put(String token, List<String> keys, String note) {
    return call(HttpMethod.PUT, PATH, token, Map.of("issueKeys", keys, "note", note), null);
  }

  private String note(long issue, long worker) {
    return activeWork(issue, worker).orElseThrow().note();
  }

  private List<String> updated(ResponseEntity<String> res) {
    assertOk(res);
    var out = new ArrayList<String>();
    json(res).get("updated").forEach(n -> out.add(n.asText()));
    return out;
  }

  @Test
  void reviewRowMerged_becomesReleaseWaiting_stateKept_noNotice() {
    seedRow(issueId, agentId, "REVIEW", "머지됨");
    var res = put(patToken, List.of(key(issueNumber)), "출시 대기");
    assertThat(updated(res)).containsExactly(key(issueNumber));
    assertThat(note(issueId, agentId)).isEqualTo("출시 대기");
    assertThat(activeWork(issueId, agentId).orElseThrow().state()).isEqualTo("REVIEW");
    assertThat(events.stream(AgentWorkNoticeEvent.class)).isEmpty();
    assertThat(lastChatMessageOrNull(issueId)).isNull();
  }

  @Test
  void waitingNote_untouched() {
    seedRow(issueId, agentId, "REVIEW", "v1.2.3 반영 대기");
    var res = put(patToken, List.of(key(issueNumber)), "출시 대기");
    assertThat(updated(res)).isEmpty();
    assertThat(note(issueId, agentId)).isEqualTo("v1.2.3 반영 대기");
  }

  @Test
  void nonReviewRowAndNoRow_untouched() {
    var noRow = newIssue("행 없음");
    seedRow(issueId, agentId, "WORKING", "작업 중");
    var res = put(patToken, List.of(key(issueNumber), key(noRow.number())), "출시 대기");
    assertThat(updated(res)).isEmpty();
    assertThat(note(issueId, agentId)).isEqualTo("작업 중");
  }

  @Test
  void subtaskKey_updatesParentReviewRow() {
    var child = newChild(issueNumber, "하위");
    seedRow(issueId, agentId, "REVIEW", "머지됨");
    var res = put(patToken, List.of(key(child.number())), "출시 대기");
    assertThat(updated(res)).containsExactly(key(child.number()));
    assertThat(note(issueId, agentId)).isEqualTo("출시 대기");
  }

  @Test
  void subtaskWithOwnReviewRow_changesOwnRowOnly() {
    var child = newChild(issueNumber, "하위");
    seedRow(child.id(), agentId, "REVIEW", "머지됨");
    seedRow(issueId, agentId, "REVIEW", "머지됨");
    var res = put(patToken, List.of(key(child.number())), "출시 대기");
    assertThat(updated(res)).containsExactly(key(child.number()));
    assertThat(note(child.id(), agentId)).isEqualTo("출시 대기");
    assertThat(note(issueId, agentId)).isEqualTo("머지됨");
  }

  @Test
  void subtaskWithOwnWaitingRow_doesNotFallThroughToParent() {
    var child = newChild(issueNumber, "하위");
    seedRow(child.id(), agentId, "REVIEW", "v1.2.3 반영 대기");
    seedRow(issueId, agentId, "REVIEW", "머지됨");
    var res = put(patToken, List.of(key(child.number())), "출시 대기");
    assertThat(updated(res)).isEmpty();
    assertThat(note(issueId, agentId)).isEqualTo("머지됨");
  }

  @Test
  void epicChildWithoutOwnRow_parentUntouched() {
    var child = newEpicChild(issueId, "에픽 자식");
    seedRow(issueId, agentId, "REVIEW", "머지됨");
    var res = put(patToken, List.of(key(child.number())), "출시 대기");
    assertThat(updated(res)).isEmpty();
    assertThat(note(issueId, agentId)).isEqualTo("머지됨");
  }

  @Test
  void subtaskAndParentKeys_updateParentOnce() {
    var c1 = newChild(issueNumber, "하위1");
    var c2 = newChild(issueNumber, "하위2");
    seedRow(issueId, agentId, "REVIEW", "머지됨");
    var res =
        put(
            patToken,
            List.of(key(c1.number()), key(c2.number()), key(issueNumber), key(c1.number())),
            "출시 대기");
    assertThat(updated(res)).containsExactly(key(c1.number()));
  }

  @Test
  void otherAgentsRow_updatedByMember() {
    long other = addAgentMember("aw-agent2");
    seedRow(issueId, other, "REVIEW", "머지됨");
    var res = put(patToken, List.of(key(issueNumber)), "출시 대기");
    assertThat(updated(res)).containsExactly(key(issueNumber));
    assertThat(note(issueId, other)).isEqualTo("출시 대기");
  }

  /** 볼 수 있는(OPEN) 프로젝트의 비구성원은 403 — 호출자(human)가 구성원인 프로젝트와 섞어 보내도 아무것도 바뀌지 않는다. */
  @Test
  void nonMemberOfOpenProject_403_unchanged() {
    seedRow(issueId, agentId, "REVIEW", "머지됨");
    var open =
        inTenant(
            () ->
                projectService.create(
                    otherId,
                    new CreateProjectRequest(
                        TestFixtures.uniqueProjectKey("AO"), "P-open", "x", "OPEN")));
    var res = put(patToken, List.of(key(issueNumber), open.key() + "-1"), "출시 대기");
    assertThat(res.getStatusCode().value()).isEqualTo(403);
    assertThat(note(issueId, agentId)).isEqualTo("머지됨");
  }

  @Test
  void oneForeignProject_rejectsAllUnchanged() {
    seedRow(issueId, agentId, "REVIEW", "머지됨");
    // 다른 사람(other)이 만든 프로젝트 — human 은 구성원이 아니다.
    var foreign =
        inTenant(
            () ->
                projectService.create(
                    otherId,
                    new CreateProjectRequest(TestFixtures.uniqueProjectKey("AX"), "P-x", "x")));
    var res = put(patToken, List.of(key(issueNumber), foreign.key() + "-1"), "출시 대기");
    // 볼 수 없는(TEAM) 프로젝트는 없는 프로젝트와 같은 404 — 존재를 드러내지 않는다(WP-629).
    assertThat(res.getStatusCode().value()).isEqualTo(404);
    assertThat(note(issueId, agentId)).isEqualTo("머지됨");
  }

  @Test
  void invalidKeyFormat_400() {
    var res = put(patToken, List.of("wp-1"), "출시 대기");
    assertThat(res.getStatusCode().value()).isEqualTo(400);
  }

  @Test
  void blankNote_400() {
    var res = put(patToken, List.of(key(issueNumber)), "   ");
    assertThat(res.getStatusCode().value()).isEqualTo(400);
  }

  @Test
  void missingIssue_skipped() {
    seedRow(issueId, agentId, "REVIEW", "머지됨");
    var res = put(patToken, List.of(key(99999), key(issueNumber)), "출시 대기");
    assertThat(updated(res)).containsExactly(key(issueNumber));
  }
}
