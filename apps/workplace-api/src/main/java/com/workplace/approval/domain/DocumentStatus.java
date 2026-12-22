package com.workplace.approval.domain;

/** 결재 문서의 상태(WP-3190) — approval_document.status 값과 이름이 같다. */
public enum DocumentStatus {
  /** 임시 저장 — 기안자만 보고 고친다. */
  DRAFT,
  /** 상신되어 결재 진행 중. */
  IN_PROGRESS,
  /** 모든 결재가 끝나 승인됨. */
  APPROVED,
  /** 결재자가 반려하거나 합의자가 반대함. */
  REJECTED,
  /** 기안자가 회수함. */
  WITHDRAWN
}
