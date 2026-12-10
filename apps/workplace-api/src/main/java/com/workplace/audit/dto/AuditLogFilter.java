package com.workplace.audit.dto;

import java.time.LocalDateTime;
import java.util.LinkedHashMap;
import java.util.Map;

/**
 * 감사 로그 조회 조건(WP-2656) — 목록 조회와 CSV 내보내기가 같은 조건 해석을 쓰도록 묶은 값.
 *
 * @param search 사용자명/설명 검색어
 * @param userId 사용자 ID 정확 일치
 * @param actionType 액션 유형
 * @param resource 리소스 유형
 * @param result 결과(SUCCESS/FAILURE)
 * @param startDate 시작(포함, UTC 벽시계)
 * @param endDate 종료(포함, UTC 벽시계)
 */
public record AuditLogFilter(
    String search,
    Long userId,
    String actionType,
    String resource,
    String result,
    LocalDateTime startDate,
    LocalDateTime endDate) {

  /** 감사 기록의 metadata 로 남길 값 — 받은 조건 중 null·빈 문자열이 아닌 것만, 날짜는 ISO 문자열로 담는다. */
  public Map<String, Object> toMetadata() {
    Map<String, Object> m = new LinkedHashMap<>();
    putText(m, "search", search);
    if (userId != null) {
      m.put("userId", userId);
    }
    putText(m, "actionType", actionType);
    putText(m, "resource", resource);
    putText(m, "result", result);
    if (startDate != null) {
      m.put("startDate", startDate.toString());
    }
    if (endDate != null) {
      m.put("endDate", endDate.toString());
    }
    return m;
  }

  private static void putText(Map<String, Object> m, String key, String value) {
    if (value != null && !value.isBlank()) {
      m.put(key, value);
    }
  }
}
