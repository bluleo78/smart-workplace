package com.workplace.approval.domain;

/** 결재선 단계의 상태(WP-3190) — approval_line_step.state 값과 이름이 같다. */
public enum StepState {
  /** 차례를 기다림. */
  WAITING,
  /** 지금 차례. */
  CURRENT,
  /** 결재자가 승인함. */
  APPROVED,
  /** 합의자가 동의함. */
  AGREED,
  /** 결재자가 반려함. */
  REJECTED,
  /** 합의자가 반대함. */
  DISAGREED,
  /** 참조 단계 — 차례 없이 열람만 한다. */
  REFERENCE
}
