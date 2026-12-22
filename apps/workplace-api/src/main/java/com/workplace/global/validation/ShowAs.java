package com.workplace.global.validation;

import java.util.Set;

/**
 * 일정 「표시 형식」(WP-2928) — 그 시간에 내가 어떻게 보이는지(바쁨·자리 비움 등). Microsoft Graph 의 showAs 와 같은 다섯 값을 그대로 쓴다.
 *
 * <p>저장 열({@code calendar_event.show_as})의 NULL 은 busy 로 읽는다(롤링 배포·기존 행 호환). 값 판정을 한 곳에 모아 요청
 * 검증·Graph 동기화·응답이 같은 기준을 쓰게 한다.
 */
public final class ShowAs {

  // 다섯 값의 리터럴은 여기 한 번만 쓴다 — PATTERN·MESSAGE 는 이 상수들의 연결식이라 컴파일 상수로 남아 @Pattern 에 쓸 수 있고, VALUES 도
  // 같은 상수에서 만든다.
  private static final String FREE = "free";
  private static final String WORKING_ELSEWHERE = "workingElsewhere";

  /** 미정 — free-busy 투영(WP-3170)이 바쁨 종류를 가를 때도 이 상수를 쓴다. */
  public static final String TENTATIVE = "tentative";

  /** 바쁨(기본). */
  public static final String BUSY = "busy";

  /** 부재. */
  public static final String OOF = "oof";

  /** 허용하는 다섯 값 — 요청 검증 정규식. 대소문자를 구분한다(Graph 값 그대로). */
  public static final String PATTERN =
      FREE + "|" + WORKING_ELSEWHERE + "|" + TENTATIVE + "|" + BUSY + "|" + OOF;

  /** 값이 없을 때 읽는 기본 — 저장 NULL 도 이 값으로 보인다. */
  public static final String DEFAULT = BUSY;

  /** 허용 값이 아닐 때의 검증 메시지. */
  public static final String MESSAGE =
      "표시 형식은 "
          + FREE
          + ", "
          + WORKING_ELSEWHERE
          + ", "
          + TENTATIVE
          + ", "
          + BUSY
          + ", "
          + OOF
          + " 중 하나여야 합니다";

  /** 허용 값 집합 — normalize 의 판정 기준. 테스트가 PATTERN·MESSAGE 와 같은 값인지 대조한다. */
  static final Set<String> VALUES = Set.of(FREE, WORKING_ELSEWHERE, TENTATIVE, BUSY, OOF);

  private ShowAs() {}

  /**
   * 외부 값을 앱 값으로 거른다 — 다섯 값 중 하나면 그대로, 아니면(null·{@code unknown}·그 밖) null. 저장·비교 전에 써서 알 수 없는 값이 열에
   * 들어가지 않게 한다.
   */
  public static String normalize(String raw) {
    return raw != null && VALUES.contains(raw) ? raw : null;
  }

  /** 저장값을 화면·API 에 낼 값으로 — null 이면 기본(busy). 응답의 showAs 는 늘 non-null 이다. */
  public static String orDefault(String stored) {
    return stored == null ? DEFAULT : stored;
  }
}
