package com.workplace.approval.dto;

import com.workplace.approval.domain.DocumentStatus;
import java.time.Instant;

/**
 * 결재 목록의 문서 한 줄(WP-3190). doneSteps/totalSteps 는 참조를 뺀 결재·합의 단계 기준의 진행(n/m).
 *
 * @param docNumber 문서 번호(임시 저장은 null)
 * @param submittedAt 상신 시각(임시 저장은 null)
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
    int version) {}
