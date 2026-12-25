package com.workplace.issue.dto;

import java.time.Instant;
import java.time.LocalTime;

/**
 * 이슈 반복(WP-989) 리포지토리 행. 반복은 이슈당 하나라 issueId 가 키다.
 *
 * @param runTime KST 벽시계 실행 시각(분 단위)
 * @param agentUserId 회차를 실행할 AI(등록 당시 해석한 비서)
 * @param createdBy 등록한 사람(이슈 소유자)
 * @param nextRunAt 다음 회차 시각 — 꺼진 반복은 스케줄러가 집지 않는다
 * @param runCount 지금까지 보낸 회차 수(실행 지시문의 「N회차」)
 * @param pendingRunId 보냈지만 결과 보고가 아직 오지 않은 회차 id — 결과 보고는 이 값과 같을 때만 반영한다
 * @param deleted 회차 실행 중에 지운 반복의 묘비 — 조회·목록에서는 없는 반복이고, 진행 중 회차 결과만 받아 글로 남긴 뒤 지운다
 * @param assistantEnrolled 이 반복이 실행 AI 를 담당에 직접 넣었는지(WP-1119) — 비서가 바뀔 때 참이면 예전 비서를 담당에서 뺀다. 사람이 먼저
 *     넣은 담당이었으면 거짓이라 건드리지 않는다
 * @param pendingQuestionMessageId 회차·이어 처리가 남긴, 답을 기다리는 질문 글 id(WP-1312) — 없으면 null. 소유자가 이 글 뒤에 이슈
 *     챗에 답하면 같은 AI 가 이어 처리한다
 * @param pendingQuestionText 그 질문 본문 — 이어 처리 지시문에 싣는다
 * @param pendingQuestionAskedAt 질문을 남긴 시각 — {@code IssueRecurrenceFollowUpService#QUESTION_TTL} 이
 *     지나면 답으로 보지 않는다
 * @param followUpRunId 답을 받아 보낸 이어 처리의 실행 id(WP-1312) — 결과 보고는 정기 회차 id 와 이 값 중 하나와 같을 때 반영한다
 * @param followUpDispatchedAt 이어 처리를 보낸 시각 — 결과 대기 시간 초과 판정에 쓴다
 * @param testRunId 「지금 실행」으로 보낸 테스트 실행의 실행 id(WP-1313) — 결과 보고가 이 값과 같으면 테스트 결과로 받는다. 정기 회차의 결과
 *     대기·연속 실패 수·다음 회차와 따로다
 * @param testRunDispatchedAt 테스트 실행을 보낸 시각 — 결과 대기 시간 초과 판정에 쓴다
 * @param testRunRequestedBy 「지금 실행」을 누른 사람 — 테스트 실행이 남긴 질문에 답할 사람이다
 * @param pendingQuestionAnswerer 답을 기다리는 질문에 답할 사람(WP-1313). 값이 있으면 테스트 실행(또는 그 이어 처리)이 남긴 질문이고,
 *     없으면 정기 회차의 질문이라 반복을 저장한 사람(createdBy)이 답한다
 * @param pendingQuestionActions 테스트 실행이 멈춘 되돌릴 수 없는 쓰기 목록(JSON 배열) — 답을 받은 이어 처리가 이 쓰기만 실행한다. 쓰기를
 *     멈추지 않는 뒤 실행을 보내며 허락을 거두면 허락 없음 표지만 든다(WP-3622)
 * @param followUpTestBy 지금 도는 이어 처리가 테스트 질문의 답으로 보낸 것이면 답한 사람, 아니면 null
 * @param queuedAt 회차 시각이 됐는데 같은 AI 의 앞 회차가 끝나기를 기다리기 시작한 시각(WP-1407). 줄에 서지 않았으면 null
 * @param skipHolidays 공휴일·회사 휴무일 건너뛰기를 켰는지(WP-3036) — 켜면 건너뛸 날의 회차를 실행하지 않고 이슈 챗에 건너뜀 글만 남긴다
 */
public record IssueRecurrenceRow(
    long issueId,
    String rrule,
    LocalTime runTime,
    long agentUserId,
    long createdBy,
    boolean enabled,
    Instant nextRunAt,
    int consecutiveFailures,
    int runCount,
    String pendingRunId,
    Instant lastRunAt,
    boolean deleted,
    boolean assistantEnrolled,
    Long pendingQuestionMessageId,
    String pendingQuestionText,
    Instant pendingQuestionAskedAt,
    String followUpRunId,
    Instant followUpDispatchedAt,
    String testRunId,
    Instant testRunDispatchedAt,
    Long testRunRequestedBy,
    Long pendingQuestionAnswerer,
    String pendingQuestionActions,
    Long followUpTestBy,
    Instant queuedAt,
    boolean skipHolidays) {

  /** 답을 기다리는 질문이 테스트 실행(또는 그 이어 처리)이 남긴 것인지(WP-1313). */
  public boolean testQuestion() {
    return pendingQuestionAnswerer != null;
  }

  /** 이 질문에 답할 수 있는 사람 — 테스트 질문은 「지금 실행」을 누른(또는 이어 답한) 사람, 정기 회차 질문은 반복을 저장한 사람. */
  public long questionAnswerer() {
    return pendingQuestionAnswerer != null ? pendingQuestionAnswerer : createdBy;
  }

  /** 결과를 기다리는 일(정기 회차·이어 처리·테스트 실행)이 하나라도 있는지 — 지울 때 묘비로 남길지 정한다. */
  public boolean anyRunInFlight() {
    return pendingRunId != null || followUpRunId != null || testRunId != null;
  }
}
