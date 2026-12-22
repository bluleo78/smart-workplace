package com.workplace.wiki.recording.engine;

import java.nio.file.Path;

/** 소리 변환 결과(WP-3231). */
public sealed interface AudioOutcome {

  /** 변환 성공. 부른 쪽이 m4a 를 옮기거나 지운다. */
  record Success(Path m4a, long durationMs) implements AudioOutcome {}

  /**
   * 변환 실패.
   *
   * @param code NOT_AUDIO·TOO_LONG·TOO_LARGE(영구), BUSY·TIMEOUT·UNREACHABLE(연결 불가)·UNAVAILABLE(일시)
   * @param retryable 같은 원본으로 다시 해 볼 만한지
   */
  record Failure(String code, boolean retryable) implements AudioOutcome {}
}
