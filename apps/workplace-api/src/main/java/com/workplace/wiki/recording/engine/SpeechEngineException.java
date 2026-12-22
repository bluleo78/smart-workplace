package com.workplace.wiki.recording.engine;

/** 음성 변환 엔진 호출 실패. 메시지에는 응답 본문(회의 내용이 섞일 수 있다)을 넣지 않는다. */
public class SpeechEngineException extends RuntimeException {

  /** 실패 종류 — 부른 쪽이 기다릴지·셀지·바로 끝낼지를 정한다. */
  public enum Reason {
    /** 연결 불가 — 실패로 세지 않고 기다린다. */
    UNREACHABLE,
    /** 접수 번호가 엔진에 없음 — 다시 접수한다. */
    UNKNOWN_JOB,
    /** 요청 거절(4xx, 조회의 401·403 은 제외) — 같은 요청은 다시 해도 같다. */
    REJECTED,
    /** 일시 오류(5xx·408·429·조회의 401·403·시간 초과·해석할 수 없는 응답) — 접수면 세고, 조회면 세지 않고 기다린다. */
    ERROR
  }

  private final Reason reason;

  public SpeechEngineException(Reason reason, String message) {
    super(message);
    this.reason = reason;
  }

  public Reason reason() {
    return reason;
  }
}
