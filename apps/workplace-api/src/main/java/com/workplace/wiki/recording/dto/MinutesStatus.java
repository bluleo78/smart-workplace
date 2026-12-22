package com.workplace.wiki.recording.dto;

/**
 * 회의록 작업 상태(WP-3233) — wiki_minutes_job.status 와 같은 글자다. RUNNING(항목 뽑는 중) → GENERATED(뽑은 항목을 본문에 넣는
 * 중) → APPLIED(넣음) → UNDONE(되돌림), 실패는 FAILED. 노트마다 RUNNING·GENERATED 는 하나뿐이다.
 */
public enum MinutesStatus {
  RUNNING,
  GENERATED,
  APPLIED,
  UNDONE,
  FAILED;

  /** 아직 끝나지 않은(진행 중인) 상태인지. */
  public boolean active() {
    return this == RUNNING || this == GENERATED;
  }
}
