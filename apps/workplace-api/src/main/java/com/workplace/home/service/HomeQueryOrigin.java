package com.workplace.home.service;

/**
 * 홈 AI 요청의 출처(WP-3249). 사용자가 직접 쓴 글(TYPED)과 AI 가 쓴 글을 눌러 보낸 요청(SUGGESTION·RETRY)을 구분해, ai-agent 가
 * AI 가 쓴 글의 주소를 WebFetch 허용 시드로 믿지 않게 한다.
 *
 * <p>없음·모르는 값(대소문자 다른 값 포함)은 400 없이 TYPED — 구·신 웹이 엇갈리는 롤링 배포 중에도 채팅을 막지 않는다.
 */
public enum HomeQueryOrigin {
  /** 사용자가 직접 입력(기본). */
  TYPED,
  /** 후속 질문 칩·빈 대화 추천을 눌러 보냄. */
  SUGGESTION,
  /** 승인 실패 뒤 다시 제안을 눌러 보냄. */
  RETRY;

  /** 요청 문자열 → 출처. null·모르는 값은 TYPED(대소문자 그대로 비교). */
  public static HomeQueryOrigin from(String raw) {
    if (raw == null) return TYPED;
    for (HomeQueryOrigin o : values()) {
      if (o.name().equals(raw)) return o;
    }
    return TYPED;
  }

  /** DB 에 남길 값 — TYPED 는 null(열이 비면 TYPED), 그 밖은 이름. */
  public String storedValue() {
    return this == TYPED ? null : name();
  }
}
