package com.workplace.global.util;

/**
 * 한국어 조사 고르기 — 이름 뒤에 붙는 조사를 마지막 음절 받침에 맞춘다. 서버가 만드는 문구(푸시 등)가 웹 인박스(lib/utils.ts
 * directionParticle)와 같은 말로 보이게 같은 규칙을 둔다.
 */
public final class KoreanParticles {
  private KoreanParticles() {}

  private static final char HANGUL_FIRST = '가';
  private static final char HANGUL_LAST = '힣';
  // 종성 인덱스 — 0: 받침 없음, 8: ㄹ 받침.
  private static final int JONG_COUNT = 28;
  private static final int JONG_RIEUL = 8;

  /**
   * 방향 조사 「로/으로」(「'완료'로」·「'진행 중'으로」). 받침 없음·ㄹ 받침은 「로」, 그 밖의 받침은 「으로」. 한글 음절로 끝나지 않는 이름(영문·숫자 등)은 읽는
   * 법을 알 수 없어 「(으)로」로 둔다.
   */
  public static String direction(String name) {
    if (name == null || name.isEmpty()) return "(으)로";
    char last = name.charAt(name.length() - 1);
    if (last < HANGUL_FIRST || last > HANGUL_LAST) return "(으)로";
    int jong = (last - HANGUL_FIRST) % JONG_COUNT;
    return jong == 0 || jong == JONG_RIEUL ? "로" : "으로";
  }

  /**
   * 주격 조사 「이/가」(「개발팀장이」·「봇이」·「AI 개발자가」). 받침 있으면 「이」, 받침 없으면 「가」. 한글 음절로 끝나지 않는 이름(영문·숫자 등)은 읽는 법을 알
   * 수 없어 「이(가)」로 둔다(WP-3243 — 담당 없음 멈춤 문구에 AI 이름을 끼울 때).
   */
  public static String subject(String name) {
    if (name == null || name.isEmpty()) return "이(가)";
    char last = name.charAt(name.length() - 1);
    if (last < HANGUL_FIRST || last > HANGUL_LAST) return "이(가)";
    return (last - HANGUL_FIRST) % JONG_COUNT == 0 ? "가" : "이";
  }

  /**
   * 주제 조사 「은/는」(「'승인'은」·「'개발자'는」). 받침 있으면 「은」, 받침 없으면 「는」. 한글 음절로 끝나지 않는 이름(영문·숫자 등)은 읽는 법을 알 수 없어
   * 「은(는)」으로 둔다(WP-2179 — 워크플로우 검사 문구에 AI 이름을 끼울 때).
   */
  public static String topic(String name) {
    if (name == null || name.isEmpty()) return "은(는)";
    char last = name.charAt(name.length() - 1);
    if (last < HANGUL_FIRST || last > HANGUL_LAST) return "은(는)";
    return (last - HANGUL_FIRST) % JONG_COUNT == 0 ? "는" : "은";
  }
}
