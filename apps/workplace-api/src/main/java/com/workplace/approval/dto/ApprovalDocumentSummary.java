package com.workplace.approval.dto;

import com.workplace.approval.domain.DocumentStatus;
import com.workplace.approval.domain.StepKind;
import java.time.Instant;

/**
 * 결재 목록의 문서 한 줄(WP-3190). doneSteps/totalSteps 는 참조를 뺀 결재·합의 단계 기준의 진행(n/m).
 *
 * @param docNumber 문서 번호(임시 저장은 null)
 * @param submittedAt 상신 시각(임시 저장은 null)
 * @param myTurnKind 조회자가 지금 차례인 결재선 단계의 종류(APPROVAL|AGREEMENT) — 조회자 차례가 아니면 null. 홈·알림에서 바로 승인·동의
 *     단추를 보일지 가른다.
 */
public record ApprovalDocumentSummary(
    long id,
    String docNumber,
    String formName,
    String title,
    long drafterId,
    String drafterName,
    DocumentStatus status,
    int doneSteps,
    int totalSteps,
    boolean urgent,
    Instant submittedAt,
    Instant updatedAt,
    int version,
    StepKind myTurnKind) {}
