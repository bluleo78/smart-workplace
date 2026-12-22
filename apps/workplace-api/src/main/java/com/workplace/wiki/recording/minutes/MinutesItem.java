package com.workplace.wiki.recording.minutes;

import java.util.List;

/**
 * 회의록 항목 한 줄 — AI 가 녹음 전문에서 뽑은 안건·결정·할 일·확인 필요 한 건(WP-3233). owner·due 는 없으면 null/빈 문자열이고, refs 는
 * 근거가 된 발화 위치다(없을 수 있음).
 */
public record MinutesItem(
    Section section, String text, String owner, String due, List<EvidenceRef> refs) {

  /** 회의록 틀의 제목 — label 이 meetingNote.ts 의 틀 제목과 같은 글자다. */
  public enum Section {
    AGENDA("안건"),
    DECISION("결정"),
    TODO("할 일"),
    CHECK("확인 필요");

    private final String label;

    Section(String label) {
      this.label = label;
    }

    /** 본문 제목에 쓰는 글자. */
    public String label() {
      return label;
    }
  }

  /** 근거 발화 위치 — 녹음 id 와 시작 시각(밀리초). 본문에서는 「[▶ 18:42](/wiki/recordings/7?t=1122)」 링크가 된다. */
  public record EvidenceRef(long recordingId, long startMs) {}
}
