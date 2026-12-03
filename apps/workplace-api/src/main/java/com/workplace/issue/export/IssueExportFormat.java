package com.workplace.issue.export;

import com.workplace.issue.exception.InvalidIssueFilterException;

/** 내보내기 파일 형식. 지정이 없으면 엑셀(XLSX). */
public enum IssueExportFormat {
  XLSX,
  CSV;

  /** 쿼리 값을 형식으로 바꾼다 — null·빈 값은 XLSX, 대소문자는 무시, 모르는 값은 400(format). */
  public static IssueExportFormat parse(String raw) {
    if (raw == null || raw.isBlank()) {
      return XLSX;
    }
    for (IssueExportFormat f : values()) {
      if (f.name().equalsIgnoreCase(raw.trim())) {
        return f;
      }
    }
    throw new InvalidIssueFilterException("format", "지원하지 않는 형식입니다: " + raw + " (xlsx, csv)");
  }
}
