package com.workplace.wiki.recording.engine;

/** 소리 변환 결과(WP-3231). */
public sealed interface AudioOutcome {

  /** 변환 성공 — 결과는 부른 쪽이 준 파일에 있다. */
  record Success(long durationMs) implements AudioOutcome {}

  /**
   * 변환 실패.
   *
   * @param code NOT_AUDIO·TOO_LONG·TOO_LARGE(영구), BUSY·TIMEOUT·UNREACHABLE(연결 불가)·OUTAGE(변환 중 연결
   *     끊김·변환기가 내지 않은 503 — 변환기 재시작 등)·UNAVAILABLE(그 밖의 일시 실패, 변환기가 낸 503 포함)
   * @param retryable 같은 원본으로 다시 해 볼 만한지
   */
  record Failure(String code, boolean retryable) implements AudioOutcome {}
}
