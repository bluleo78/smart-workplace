package com.workplace.wiki.recording.dto;

import java.util.List;

/**
 * 전문 한 쪽.
 *
 * @param next 이어 받을 때 `after` 로 넘길 값(마지막 순번), 더 없으면 null
 */
public record UtterancePageResponse(List<Item> items, Integer next) {

  /** 발화 한 줄 — 시각은 소리 처음부터의 밀리초. */
  public record Item(int seq, long startMs, long endMs, Integer speakerNo, String text) {}
}
