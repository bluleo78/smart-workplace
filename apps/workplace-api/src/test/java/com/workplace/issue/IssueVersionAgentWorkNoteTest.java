package com.workplace.issue;

import static org.assertj.core.api.Assertions.assertThat;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import com.workplace.issue.outbound.AgentWorkNoticeEvent;
import com.workplace.issue.repository.AgentWorkRepository;
import java.util.List;
import java.util.Map;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.test.context.event.ApplicationEvents;
import org.springframework.test.context.event.RecordApplicationEvents;
import org.springframework.transaction.annotation.Transactional;

/**
 * 수정 버전(FIX)이 붙으면 REVIEW 인 AI 작업 보고의 note 를 「&lt;버전&gt; 반영 대기」 로 바꾼다(WP-2364) — 작업 중 행·영향 버전·이미 붙은
 * 버전 재저장은 그대로, 상태·알림은 바뀌지 않는다.
 */
@Transactional
@RecordApplicationEvents
class IssueVersionAgentWorkNoteTest extends IssueVersionTestSupport {

  @Autowired AgentWorkRepository workRepo;
  @Autowired ApplicationEvents events;

  /** 이슈에 작업 행을 시드하고 (이슈 id, 번호) 를 돌려준다. */
  private long[] issueWithWork(String state, String note) throws Exception {
    var issue = createdIssue(ownerId, Map.of());
    long issueId = issue.get("id").asLong();
    workRepo.insertOutcome(issueId, woodyId, "claude", state, note, null, null, null, null);
    return new long[] {issueId, issue.get("number").asInt()};
  }

  private String note(long issueId) {
    return workRepo.findActive(issueId, woodyId).orElseThrow().note();
  }

  private String state(long issueId) {
    return workRepo.findActive(issueId, woodyId).orElseThrow().state();
  }

  @Test
  void REVIEW_행은_FIX_추가로_반영_대기_note() throws Exception {
    long[] w = issueWithWork("REVIEW", "검토 요청");
    long v = version("v1.2.3");
    replaceVersions(ownerId, (int) w[1], List.of(v), null).andExpect(status().isOk());
    assertThat(note(w[0])).isEqualTo("v1.2.3 반영 대기");
    assertThat(state(w[0])).isEqualTo("REVIEW");
    assertThat(events.stream(AgentWorkNoticeEvent.class)).isEmpty();
  }

  @Test
  void 여러_버전이면_목록_마지막() throws Exception {
    long[] w = issueWithWork("REVIEW", null);
    long a = version("v1");
    long b = version("v2");
    replaceVersions(ownerId, (int) w[1], List.of(a, b), null).andExpect(status().isOk());
    assertThat(note(w[0])).isEqualTo("v2 반영 대기");
  }

  @Test
  void WORKING_행은_그대로() throws Exception {
    long[] w = issueWithWork("WORKING", "작업 중");
    replaceVersions(ownerId, (int) w[1], List.of(version("v1")), null).andExpect(status().isOk());
    assertThat(note(w[0])).isEqualTo("작업 중");
  }

  @Test
  void AFFECTS_추가는_그대로() throws Exception {
    long[] w = issueWithWork("REVIEW", "검토 요청");
    replaceVersions(ownerId, (int) w[1], null, List.of(version("v1"))).andExpect(status().isOk());
    assertThat(note(w[0])).isEqualTo("검토 요청");
  }

  @Test
  void 수정_버전을_모두_떼면_검토_필요로_되돌린다() throws Exception {
    long[] w = issueWithWork("REVIEW", "검토 요청");
    long v = version("v1");
    replaceVersions(ownerId, (int) w[1], List.of(v), null).andExpect(status().isOk());
    assertThat(note(w[0])).isEqualTo("v1 반영 대기");
    replaceVersions(ownerId, (int) w[1], List.of(), null).andExpect(status().isOk());
    assertThat(note(w[0])).isEqualTo("검토 필요");
    assertThat(state(w[0])).isEqualTo("REVIEW");
    assertThat(events.stream(AgentWorkNoticeEvent.class)).isEmpty();
  }

  @Test
  void 일부만_떼면_남은_마지막_버전으로_다시_쓴다() throws Exception {
    long[] w = issueWithWork("REVIEW", "검토 요청");
    long a = version("v1");
    long b = version("v2");
    replaceVersions(ownerId, (int) w[1], List.of(a, b), null).andExpect(status().isOk());
    assertThat(note(w[0])).isEqualTo("v2 반영 대기");
    replaceVersions(ownerId, (int) w[1], List.of(a), null).andExpect(status().isOk());
    assertThat(note(w[0])).isEqualTo("v1 반영 대기");
  }

  @Test
  void 반영_대기가_아닌_note_는_버전을_떼도_그대로() throws Exception {
    long[] w = issueWithWork("REVIEW", "검토 요청");
    long v = version("v1");
    replaceVersions(ownerId, (int) w[1], List.of(v), null).andExpect(status().isOk());
    // 사람이 note 를 바꾼 뒤 버전을 떼도 덮어쓰지 않는다.
    dsl.execute("UPDATE agent_work SET note = '수동' WHERE issue_id = ?", w[0]);
    replaceVersions(ownerId, (int) w[1], List.of(), null).andExpect(status().isOk());
    assertThat(note(w[0])).isEqualTo("수동");
  }

  @Test
  void 이미_붙은_버전_재저장은_변화_없음() throws Exception {
    long[] w = issueWithWork("REVIEW", "검토 요청");
    long v = version("v1");
    replaceVersions(ownerId, (int) w[1], List.of(v), null).andExpect(status().isOk());
    // 사람이 note 를 바꾼 뒤 같은 집합을 다시 저장해도 덮어쓰지 않는다.
    dsl.execute("UPDATE agent_work SET note = '수동' WHERE issue_id = ?", w[0]);
    replaceVersions(ownerId, (int) w[1], List.of(v), null).andExpect(status().isOk());
    assertThat(note(w[0])).isEqualTo("수동");
  }
}
