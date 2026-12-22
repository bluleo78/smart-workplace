package com.workplace.wiki.recording.dto;

/** 녹음의 처리 상태(wiki_recording.status) — 올리는 중 → 변환 → 전사 → 준비됨, 어느 단계든 실패할 수 있다. */
public enum RecordingStatus {
  UPLOADING,
  CONVERTING,
  TRANSCRIBING,
  READY,
  FAILED
}
