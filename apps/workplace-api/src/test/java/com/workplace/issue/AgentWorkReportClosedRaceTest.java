package com.workplace.issue;

import static com.workplace.jooq.Tables.ISSUE;
import static org.assertj.core.api.Assertions.assertThat;

import com.workplace.support.RowLockWaits;
import java.time.OffsetDateTime;
import java.util.Map;
import org.junit.jupiter.api.Test;
import org.springframework.http.ResponseEntity;

/**
 * 사람의 완료(DONE) 처리와 AI 의 작업 시작(WORKING) 보고가 동시에 와도 완료가 진행 중으로 되돌아가지 않는다(WP-2553).
 *
 * <p>보고는 이슈를 한 번 읽은 스냅샷(TODO)으로 종료 여부를 판정하고 TODO→IN_PROGRESS 로 쓰는데, 그 사이 DONE 이 커밋되면 스냅샷이 낡아 완료를
 * 덮어쓰고 closed_at 까지 지웠다. 사람 DONE 이 이슈 행을 쥔 채(커밋 전) 멈춘 동안 보고를 보내 낡은 스냅샷으로 잠금을 기다리게 만든 뒤 커밋시켜 순서를
 * 결정적으로 맞춘다.
 */
class AgentWorkReportClosedRaceTest extends AgentWorkTestSupport {

  @Test
  void 완료_처리가_먼저_잠그면_늦은_AI_시작_보고는_409_이고_완료가_유지된다() throws Exception {
    // 시드 이슈는 TODO. 사람 DONE 은 커밋 전에 멈춰 행 잠금을 쥔다.
    assertThat(issueStatus()).isEqualTo("TODO");

    Object result =
        RowLockWaits.race(
            txManager,
            TENANT_ID,
            () -> issueService.updateStatus(humanId, projectKey, issueNumber, "DONE"),
            () -> putReport(akToken, TOOL, Map.of("state", "WORKING", "note", "시작 보고")));

    // 완료가 먼저 쓰였으므로 늦은 시작 보고는 대조군(먼저 닫고 보고)과 같이 409 로 거절된다.
    var res = (ResponseEntity<?>) result;
    assertThat(res.getStatusCode().value()).as(String.valueOf(res.getBody())).isEqualTo(409);
    // 완료 상태와 완료 시각이 유지되고, 거절된 보고는 작업 행도 남기지 않는다.
    assertThat(issueStatus()).isEqualTo("DONE");
    var closedAt =
        inTenant(
            () ->
                dsl.select(ISSUE.CLOSED_AT)
                    .from(ISSUE)
                    .where(ISSUE.ID.eq(issueId))
                    .fetchOne(ISSUE.CLOSED_AT));
    assertThat(closedAt).isNotNull();
    assertThat(activeWork(issueId, agentId)).isEmpty();
  }

  /** 대조군: 다음 회차 대기(SCHEDULED) 보고는 이슈 상태를 건드리지 않는다(잠금·재확인 대상이 아니다). */
  @Test
  void SCHEDULED_보고는_이슈_상태를_바꾸지_않는다() {
    assertThat(issueStatus()).isEqualTo("TODO");

    ResponseEntity<String> res =
        putReport(
            akToken,
            TOOL,
            Map.of(
                "state",
                "SCHEDULED",
                "note",
                "다음 회차 대기",
                "nextRunAt",
                OffsetDateTime.now().plusHours(1).toString()));

    assertThat(res.getStatusCode().value()).as(String.valueOf(res.getBody())).isEqualTo(200);
    assertThat(issueStatus()).isEqualTo("TODO");
  }

  /** 대조군: 사람이 먼저 완료한(경합 없는) 이슈에 AI 가 시작 보고를 하면 409 로 거절되고 완료가 유지된다. */
  @Test
  void 먼저_닫힌_이슈에_보고하면_409() {
    issueService.updateStatus(humanId, projectKey, issueNumber, "DONE");

    ResponseEntity<String> res =
        putReport(akToken, TOOL, Map.of("state", "WORKING", "note", "시작 보고"));

    assertThat(res.getStatusCode().value()).as(String.valueOf(res.getBody())).isEqualTo(409);
    assertThat(issueStatus()).isEqualTo("DONE");
  }
}
