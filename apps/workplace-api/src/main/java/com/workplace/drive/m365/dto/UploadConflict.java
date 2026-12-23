package com.workplace.drive.m365.dto;

import java.util.Locale;

/** 같은 이름의 파일이 있을 때의 처리(WP-3310). */
public enum UploadConflict {
  FAIL,
  RENAME,
  REPLACE;

  /** Graph {@code @microsoft.graph.conflictBehavior} 값. */
  public String behavior() {
    return name().toLowerCase(Locale.ROOT);
  }
}
