package com.workplace.board.service;

import java.time.LocalDate;
import java.time.ZoneId;

/**
 * 게시판의 「오늘」(WP-3167) — 필독·고정 끝 날짜는 사용자가 보는 한국 날짜라 Asia/Seoul 로 판정한다. 서버 기본 시간대나 DB CURRENT_DATE 를
 * 쓰지 않는다.
 */
final class BoardDates {

  private static final ZoneId KST = ZoneId.of("Asia/Seoul");

  private BoardDates() {}

  /** 오늘(Asia/Seoul). */
  static LocalDate today() {
    return LocalDate.now(KST);
  }
}
