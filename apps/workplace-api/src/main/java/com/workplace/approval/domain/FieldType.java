package com.workplace.approval.domain;

/** 결재 양식 칸 종류(WP-3189) — 화면이 어떤 입력 위젯을 그릴지 정한다. */
public enum FieldType {
  TEXT,
  TEXTAREA,
  NUMBER,
  MONEY,
  DATE,
  DATE_RANGE,
  SELECT,
  USER
}
