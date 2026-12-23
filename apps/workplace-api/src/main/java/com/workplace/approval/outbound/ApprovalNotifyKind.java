package com.workplace.approval.outbound;

/** 결재 알림 종류(WP-3196) — 차례·참조·완료·반려·보류·결재자 처리 불가. */
public enum ApprovalNotifyKind {
  TURN,
  REFERENCE,
  APPROVED,
  REJECTED,
  HELD,
  APPROVER_UNAVAILABLE
}
