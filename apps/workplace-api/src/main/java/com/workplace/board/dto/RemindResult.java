package com.workplace.board.dto;

/** 다시 알림 결과(WP-3167) — 받는 사람 수(대상 − 확인한 사람 − 보낸 사람). 각자의 알림 설정은 알림을 만들 때 거르므로 반영하지 않는다. */
public record RemindResult(int recipientCount) {}
