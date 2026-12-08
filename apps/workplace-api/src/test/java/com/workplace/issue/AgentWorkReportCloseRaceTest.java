package com.workplace.issue;

import static org.assertj.core.api.Assertions.assertThat;

import com.workplace.support.RowLockWaits;
import java.time.OffsetDateTime;
import java.util.Map;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.http.ResponseEntity;

/**
 * 진행 중 이슈를 사람이 완료(DONE)하는 것과 AI 의 WORKING·SCHEDULED 보고가 동시에 와도, 보고가 닫힌 이슈에 작업 행을 남기지 않는다(WP-2554).
 *
 * <p>보고는 이슈 행을 잠그지 않은 스냅샷으로 닫힘을 판정해, 사람 DONE 이 행을 쥔 동안 낡은 스냅샷(IN_PROGRESS)으로 통과한 뒤 닫힌 이슈에 작업 행을
 * 만들었다. 사람 DONE 이 커밋 전에 멈춘 동안 보고를 보내 잠금을 기다리게 한 뒤 커밋시켜 순서를 결정적으로 맞춘다.
 */
class AgentWorkReportCloseRaceTest extends AgentWorkTestSupport {

  /** 시드 이슈를 진행 중으로 올린다 — TODO→IN_PROGRESS 전이가 끼지 않는 보고만 겨눈다. */
  @BeforeEach
  void 이슈를_진행_중으로() {
    issueService.updateStatus(humanId, projectKey, issueNumber, "IN_PROGRESS");
  }

  @Test
  void 진행_중_이슈를_완료가_먼저_잠그면_늦은_WORKING_보고는_409이고_작업_행이_남지_않는다() throws Exception {
    assertReportRejectedAfterClose(Map.of("state", "WORKING", "note", "작업 중"));
    assertThat(activeWork(issueId, agentId)).isEmpty();
  }

  @Test
  void 진행_중_이슈를_완료가_먼저_잠그면_늦은_SCHEDULED_보고는_409이고_작업_행이_남지_않는다() throws Exception {
    assertReportRejectedAfterClose(
        Map.of(
            "state",
            "SCHEDULED",
            "note",
            "다음 회차 대기",
            "nextRunAt",
            OffsetDateTime.now().plusHours(1).toString()));
    assertThat(activeWork(issueId, agentId)).isEmpty();
  }

  @Test
  void 진행_중_이슈를_완료가_먼저_잠그면_늦은_종료_보고는_409이고_챗_글을_남기지_않는다() throws Exception {
    // 작업 중인 행이 있어야 종료 보고가 챗 글 작성 경로까지 갈 수 있다.
    seedActive(issueId, agentId, "WORKING");

    assertReportRejectedAfterClose(Map.of("state", "COMPLETED", "message", "마쳤습니다"));

    // 마지막 글만 보면 뒤에 다른 글이 붙을 때 새어 나간 보고 글을 놓친다 — 이슈 챗 전체에서 그 글을 센다.
    assertThat(chatMessagesContaining(issueId, "마쳤습니다")).as("늦은 종료 보고의 챗 글").isZero();
    // 시드한 작업 행은 사람의 완료가 닫는다(endAllOnIssueDone) — 거절된 종료 보고가 아니라 완료 경로가 정리한다.
    assertThat(activeWork(issueId, agentId)).isEmpty();
  }

  /** 사람 DONE 이 먼저 잠그고 보고가 기다리게 한 뒤, 보고가 409 이고 완료가 유지됨을 확인한다(작업 행·챗 글 검증은 호출부). */
  private void assertReportRejectedAfterClose(Map<String, Object> body) throws Exception {
    Object result =
        RowLockWaits.race(
            txManager,
            TENANT_ID,
            () -> issueService.updateStatus(humanId, projectKey, issueNumber, "DONE"),
            () -> putReport(akToken, TOOL, body));

    var res = (ResponseEntity<?>) result;
    assertThat(res.getStatusCode().value()).as(String.valueOf(res.getBody())).isEqualTo(409);
    assertThat(issueStatus()).isEqualTo("DONE");
  }
}
