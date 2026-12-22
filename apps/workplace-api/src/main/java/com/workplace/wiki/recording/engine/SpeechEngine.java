package com.workplace.wiki.recording.engine;

import java.nio.file.Path;

/** 음성 변환 엔진 — 소리를 접수하고 결과를 나중에 조회한다(WP-3231). 모든 호출은 트랜잭션 밖에서 한다(오래 걸리는 동안 DB 연결을 잡지 않게). */
public interface SpeechEngine {

  /** 엔진 이름 — 전문을 만든 엔진으로 녹음에 남긴다. */
  String name();

  /**
   * 소리를 접수한다. 같은 키로 다시 보내면 같은 접수 번호를 준다 — 응답을 잃어도 두 번 접수되지 않는다.
   *
   * @return 접수 번호
   * @throws SpeechEngineException 접수 실패
   */
  String submit(String idempotencyKey, Path audio, SpeechRequest req);

  /**
   * 접수한 작업의 지금 상태.
   *
   * @throws SpeechEngineException 조회 실패(접수 번호 없음 포함)
   */
  SpeechResult poll(String jobId);

  /** 엔진에 남은 소리·결과를 지운다. 실패는 무시한다. */
  void discard(String jobId);
}
