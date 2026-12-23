package com.workplace.drive.m365.dto;

import java.util.List;

/** 같은 이름 확인 결과(WP-3310) — 겹치는 이름만 담는다. */
public record SharePointUploadCheckResponse(List<Conflict> conflicts) {

  /**
   * 겹친 한 건.
   *
   * @param name 요청에 온 문자열 그대로(화면이 고른 파일과 맞춰 본다)
   * @param item 이미 있는 항목
   */
  public record Conflict(String name, SharePointItem item) {}
}
