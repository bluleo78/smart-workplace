package com.workplace.agentruntime.dto;

import java.time.Instant;
import java.time.OffsetDateTime;
import java.util.List;

/**
 * AI 실행 상태 요약 한 줄(WP-1254) — 관리자 AI 목록이 AI 마다 실행 설정을 따로 부르지 않고 한 번에 실행 상태를 그리게 한다. 실행 설정 행이
 * 있는(Works 가 작업 공간에서 띄우는) AI 만 나온다.
 *
 * @param templateTitle 템플릿 카드 제목(템플릿이 사라졌으면 null)
 * @param status 원하는 상태와 관찰 상태를 합친 화면용 실행 상태
 * @param agentState AI 스스로 보고한 상태(IDLE·WORKING·BLOCKED, 없으면 null) — 칸이 여럿이면 합친 상태(WP-1409)
 * @param agentIssueKey 현재 이슈 키 목록의 첫 키(없으면 null — 옛 화면 호환)
 * @param agentIssueKeys 현재 이슈 키 모두 — 칸 키 순(WP-1409, 보고 없으면 빈 목록)
 * @param locationName 실제 실행 위치 이름 — 지정한 위치, 미지정이면 워크스페이스 기본 위치의 이름(WP-1513, 기본 위치도 이름을 싣는다). 기본 위치가
 *     없으면 null
 * @param acceptNewWork 새 작업을 받는지(WP-1514) — false 면 하던 작업만 마치는 중
 * @param message runner 가 보고한 관찰 메시지(예: 실패 이유, 없으면 null)
 * @param agentLastReportAt AI 의 마지막 진행 보고 시각(WP-3006) — 끝나지 않은 작업 중 시작 전이 아닌 행의 updated_at 최댓값, 없으면
 *     null
 */
public record AgentRuntimeSummaryResponse(
    long agentUserId,
    String templateName,
    String templateTitle,
    AgentRuntimeStatus status,
    String agentState,
    String agentIssueKey,
    List<String> agentIssueKeys,
    OffsetDateTime agentNextCheckAt,
    String locationName,
    String message,
    boolean acceptNewWork,
    Instant agentLastReportAt) {}
