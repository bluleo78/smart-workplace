package com.workplace.audit.service;

import com.workplace.audit.dto.AuditLogResponse;
import java.time.ZoneId;
import java.time.ZoneOffset;
import java.time.format.DateTimeFormatter;
import java.util.List;

/** 감사 로그 한 행을 CSV 열로 바꾼다(WP-2656) — 열 순서·시각 표기를 한곳에 둔다. 셀 이스케이프는 CsvWriter 가 한다. */
public final class AuditLogCsv {

  /** 열 머리글 — 화면 표 순서와 맞춘다. */
  public static final List<String> HEADERS =
      List.of(
          "시각(KST)",
          "사용자",
          "액션",
          "리소스",
          "리소스 ID",
          "설명",
          "결과",
          "IP",
          "User-Agent",
          "오류 메시지",
          "메타데이터");

  private static final DateTimeFormatter TIME = DateTimeFormatter.ofPattern("yyyy-MM-dd HH:mm:ss");
  private static final ZoneId KST = ZoneId.of("Asia/Seoul");

  private AuditLogCsv() {}

  /** 한 행의 셀 값. action_time 은 UTC 벽시계로 저장돼 있어(V209) UTC 로 읽어 KST 로 옮긴다. null 은 빈 문자열. */
  public static List<String> toRow(AuditLogResponse r) {
    String time =
        r.actionTime() == null
            ? ""
            : TIME.format(r.actionTime().atOffset(ZoneOffset.UTC).atZoneSameInstant(KST));
    return List.of(
        time,
        nz(r.username()),
        nz(r.actionType()),
        nz(r.resource()),
        nz(r.resourceId()),
        nz(r.description()),
        nz(r.result()),
        nz(r.ipAddress()),
        nz(r.userAgent()),
        nz(r.errorMessage()),
        nz(r.metadata()));
  }

  private static String nz(String v) {
    return v == null ? "" : v;
  }
}
