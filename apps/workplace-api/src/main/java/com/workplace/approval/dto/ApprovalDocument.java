package com.workplace.approval.dto;

import com.workplace.approval.domain.DocumentStatus;
import com.workplace.approval.domain.HistoryAction;
import com.workplace.approval.domain.StepKind;
import com.workplace.approval.domain.StepState;
import com.workplace.global.share.AttachmentFilePort;
import java.time.Instant;
import java.util.List;
import java.util.Map;

/**
 * 결재 문서 상세(WP-3190) — 단건 조회와 임시 저장·처리 응답이 같은 모양을 쓴다.
 *
 * @param docNumber 문서 번호(상신 전에는 null)
 * @param fields 칸 정의 — 임시 저장은 지금 양식, 상신 뒤에는 상신 때 복사한 양식
 * @param attachments 첨부(보여 주는 순서, 없으면 빈 목록)
 * @param myActions 지금 이 사람이 할 수 있는
 *     동작(EDIT·DELETE·SUBMIT·APPROVE·AGREE·REJECT·DISAGREE·HOLD·WITHDRAW·REDRAFT)
 * @param currentApproverUnavailable 차례인 사람이 정지·비활성인지(진행 중일 때만 true 가 될 수 있다)
 */
public record ApprovalDocument(
    long id,
    String docNumber,
    DocumentStatus status,
    long formId,
    String formName,
    List<FormField> fields,
    String title,
    String body,
    Map<String, Object> fieldValues,
    boolean urgent,
    long drafterId,
    String drafterName,
    Long draftDeptId,
    String draftDeptName,
    Long sourceDocumentId,
    List<LineStep> line,
    List<HistoryEntry> history,
    List<AttachmentFilePort.Attachment> attachments,
    int version,
    Instant submittedAt,
    Instant completedAt,
    Instant updatedAt,
    List<String> myActions,
    boolean currentApproverUnavailable) {

  /** 결재선 단계 한 칸 — 상태·보류·의견·처리 시각까지. */
  public record LineStep(
      int seq,
      StepKind kind,
      long userId,
      String userName,
      StepState state,
      boolean held,
      String comment,
      Instant actedAt) {}

  /** 처리 이력 한 줄 — 처리한 사람이 지워졌으면 actorId·actorName 이 null. */
  public record HistoryEntry(
      HistoryAction action,
      Long actorId,
      String actorName,
      Integer stepSeq,
      String comment,
      Instant at) {}

  /** 상신 때 문서에 복사해 둔 양식(form_snapshot JSONB 의 모양). */
  public record FormSnapshot(
      long formId, int formVersion, String name, String builtInCode, List<FormField> fields) {}
}
