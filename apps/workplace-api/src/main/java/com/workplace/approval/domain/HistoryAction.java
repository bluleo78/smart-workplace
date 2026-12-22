package com.workplace.approval.domain;

/** 결재 문서 이력의 동작(WP-3190) — approval_history.action 값과 이름이 같다. */
public enum HistoryAction {
  SUBMIT,
  APPROVE,
  AGREE,
  DISAGREE,
  REJECT,
  HOLD,
  WITHDRAW,
  REDRAFT
}
