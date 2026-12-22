package com.workplace.approval.dto;

import com.workplace.approval.domain.StepKind;

/**
 * 문서 요청의 결재선 단계 하나(WP-3190) — 순서는 목록 안의 위치가 정한다.
 *
 * @param kind 단계 종류(결재·합의·참조)
 * @param userId 단계 담당자
 */
public record LineStepInput(StepKind kind, Long userId) {}
