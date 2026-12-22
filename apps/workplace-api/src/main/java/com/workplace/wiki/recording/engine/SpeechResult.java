package com.workplace.wiki.recording.engine;

import java.util.List;

/** 음성 변환 작업의 상태. */
public sealed interface SpeechResult {

  /** 차례를 기다리거나 변환하는 중. */
  record Running() implements SpeechResult {}

  /**
   * 변환 끝.
   *
   * @param diarized 화자를 구분했는지
   * @param utterances 발화 — 순서·시각·글은 저장하는 쪽이 바로잡는다
   */
  record Done(boolean diarized, List<Utterance> utterances) implements SpeechResult {}

  /**
   * 변환 실패.
   *
   * @param code 엔진이 정한 사유(형식을 믿지 않는다 — 그대로 저장하지 말 것)
   * @param retryable 다시 접수하면 나아질 수 있는지. 엔진이 알려 주지 않으면 true
   */
  record Failed(String code, boolean retryable) implements SpeechResult {}
}
