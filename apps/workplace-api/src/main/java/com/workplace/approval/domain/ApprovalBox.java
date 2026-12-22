package com.workplace.approval.domain;

/** 결재 목록함(WP-3190) — 받은 쪽(PENDING·UPCOMING·REFERENCE·DONE)과 내가 기안한 쪽(MY_*). */
public enum ApprovalBox {
  /** 내 차례 — 진행 중이고 내 단계가 지금 차례. */
  PENDING,
  /** 결재 예정 — 진행 중이고 내 결재·합의 단계가 아직 대기. */
  UPCOMING,
  /** 참조 — 상신된 문서 중 내가 참조자. */
  REFERENCE,
  /** 내가 승인·동의·반려·반대한 문서. */
  DONE,
  MY_IN_PROGRESS,
  MY_APPROVED,
  MY_REJECTED,
  MY_WITHDRAWN,
  MY_DRAFTS
}
