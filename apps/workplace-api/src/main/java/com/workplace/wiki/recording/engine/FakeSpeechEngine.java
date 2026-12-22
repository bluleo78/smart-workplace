package com.workplace.wiki.recording.engine;

import java.nio.file.Path;
import java.util.List;

/** 개발·테스트용 가짜 엔진 — 소리를 읽지 않고 두 화자의 정해진 발화 4개를 바로 돌려준다. 운영 프로필에서는 쓸 수 없다. */
public class FakeSpeechEngine implements SpeechEngine {

  private static final List<Utterance> UTTERANCES =
      List.of(
          new Utterance(1, 0, 4_000, 1, "안녕하세요. 회의를 시작하겠습니다."),
          new Utterance(2, 4_500, 9_000, 2, "네, 지난주에 정한 일부터 확인하겠습니다."),
          new Utterance(3, 9_500, 14_000, 1, "화면 시안은 금요일까지 마무리하기로 했습니다."),
          new Utterance(4, 14_500, 18_000, 2, "좋습니다. 다음 회의에서 다시 보겠습니다."));

  @Override
  public String name() {
    return "fake";
  }

  @Override
  public String submit(String idempotencyKey, Path audio, SpeechRequest req) {
    return "fake-" + idempotencyKey;
  }

  @Override
  public SpeechResult poll(String jobId) {
    return new SpeechResult.Done(true, UTTERANCES);
  }

  @Override
  public void discard(String jobId) {
    // 남긴 것이 없다.
  }
}
