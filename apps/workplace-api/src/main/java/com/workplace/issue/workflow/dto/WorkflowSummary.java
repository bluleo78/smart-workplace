package com.workplace.issue.workflow.dto;

/**
 * 워크플로우 목록 한 줄(원문·모델 없음).
 *
 * @param activeVersionNo 게시한 적 없으면 null
 * @param draftChanged 활성 버전이 없거나 초안이 활성 원문과 다름
 * @param manualStart 활성 게시본에 수동 시작 트리거가 있는지(WP-2182 — triggers 키가 없으면 있음, 게시 전이면 false). 이슈의 「워크플로우
 *     시작」 고르기·MCP 이름 없는 시작이 이 값이 참인 정의만 본다
 * @param assignedStart 활성 게시본에 담당 지정 트리거가 있는지(WP-2182 — manualStart 와 같은 규칙: triggers 키가 없으면 있음, 게시
 *     전이면 false). 이슈 카드·담당 팝오버가 「담당을 지정하면 워크플로우가 시작돼요」를 약속해도 되는지 판단한다
 */
public record WorkflowSummary(
    long id,
    String name,
    boolean enabled,
    Integer activeVersionNo,
    boolean draftChanged,
    boolean manualStart,
    boolean assignedStart) {}
