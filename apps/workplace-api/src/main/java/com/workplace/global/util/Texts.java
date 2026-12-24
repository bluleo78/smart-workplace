package com.workplace.global.util;

/** 문자열 가공 유틸. 알림 제목·미리보기, AI 요청 본문처럼 길이 제한이 있는 곳에서 공용으로 쓴다. */
public final class Texts {

  private Texts() {}

  /**
   * 코드포인트 기준 max 자로 자르고 말줄임표(…)를 붙인다. char 단위로 자르면 이모지 등 서로게이트 쌍이 반쪽으로 잘려 깨진 문자가 되므로 코드포인트로 센다.
   * null 은 빈 문자열.
   */
  public static String truncateCodePoints(String s, int max) {
    if (s == null) return "";
    if (s.codePointCount(0, s.length()) <= max) return s;
    return s.substring(0, s.offsetByCodePoints(0, max)) + "…";
  }

  /**
   * 앞 max 코드포인트만 남긴다(말줄임표 없음, 서로게이트 쌍을 가르지 않는다) — 길이가 같거나 짧으면 그대로. 메모리 정규화 키·사유 자르기와 메일 LLM 입력 본문
   * 앞부분이 같은 규칙을 쓰도록 한 곳에 둔다(WP-1346). s 는 null 이 아니어야 한다.
   */
  public static String headCodePoints(String s, int max) {
    if (s.codePointCount(0, s.length()) <= max) return s;
    return s.substring(0, s.offsetByCodePoints(0, max));
  }

  /**
   * 통합 검색 한 줄 발췌 — hit(글자 위치) 앞 lead 자부터 max 자를 남기고 앞뒤를 자르면 「…」를 붙인다(코드포인트 기준). 메시지·게시글 검색이 같은 모양으로
   * 보이도록 한 곳에 둔다. cutFront·cutBack 은 s 가 이미 앞뒤로 잘린 글의 일부인가.
   */
  public static String excerptAt(
      String s, int hit, int lead, int max, boolean cutFront, boolean cutBack) {
    int start = Math.max(0, s.codePointCount(0, hit) - lead);
    String rest = s.substring(s.offsetByCodePoints(0, start));
    String shown = headCodePoints(rest, max);
    String front = start > 0 || cutFront ? "…" : "";
    return front + shown + (shown.length() < rest.length() || cutBack ? "…" : "");
  }

  /**
   * 앞 max 글자(UTF-16 단위)만 남긴다 — 말줄임표 없음, null 은 그대로. 경계가 서로게이트 쌍(이모지 등) 한가운데면 한 글자 덜 잘라, 짝 잃은 high
   * surrogate 가 JSON 직렬화·전송에서 깨진 문자가 되지 않게 한다. AI 요청 본문 크기를 묶는 곳(위키 요약 입력·후속 질문 질문/답)이 같은 규칙을 쓰도록 한
   * 곳에 둔다. max 가 0 이하면 빈 문자열.
   */
  public static String headUtf16(String s, int max) {
    if (s == null || s.length() <= max) return s;
    if (max <= 0) return "";
    int end = Character.isHighSurrogate(s.charAt(max - 1)) ? max - 1 : max;
    return s.substring(0, end);
  }

  /**
   * 첫 비어 있지 않은 줄(앞뒤 공백 제거) — 앞쪽 빈 줄·공백은 건너뛴다. null·공백뿐이면 null. 여러 줄 글(챗 질문·보고 글)을 한 줄 자리에 보일 때 쓴다.
   * 줄 나누기는 lines() 로 필요한 첫 줄까지만 읽는다.
   */
  public static String firstLine(String s) {
    if (s == null) return null;
    return s.strip().lines().findFirst().map(String::strip).orElse(null);
  }

  /** 빈 문자열·공백뿐인 문자열은 null 로, 그 밖은 그대로 — 선택 값이 비어 오면 "없음"으로 통일해 저장·비교하려고 쓴다. */
  public static String blankToNull(String s) {
    return s == null || s.isBlank() ? null : s;
  }

  /**
   * 앞뒤 공백을 떼고, 남는 것이 없으면 null — 모델명처럼 사람이 붙여 넣는 식별자를 저장할 때 쓴다(WP-1395 — 공백만 든 값이 그대로 저장돼 기본값으로 대체되지
   * 않았고, 앞뒤 공백이 붙은 이름은 실행기가 찾지 못했다).
   */
  public static String stripToNull(String s) {
    return s == null || s.isBlank() ? null : s.strip();
  }

  /**
   * 앞뒤의 보이지 않는 문자를 떼고, 남는 것이 없으면 null — 웹·채팅에서 복사한 비밀값(토큰)처럼 앞뒤에 눈에 안 보이는 문자가 묻어 오는 값을 저장할 때
   * 쓴다(WP-1721). {@link #stripToNull} 은 {@link Character#isWhitespace} 기준이라 NBSP(U+00A0)·폭 없는
   * 공백(U+200B)·BOM (U+FEFF) 같은 문자를 남긴다. 지우는 범위는 사람 이름·제목과 같은 {@link InvisibleChars} 다 — 정의가 따로 놀지
   * 않게 한 곳을 쓴다. 가운데 문자는 건드리지 않는다.
   */
  public static String stripInvisibleToNull(String s) {
    if (s == null) return null;
    String stripped = InvisibleChars.stripEdges(s);
    return stripped.isEmpty() ? null : stripped;
  }

  /**
   * 앞뒤 공백을 떼고 대소문자를 무시해 같은 이름인가 — Outlook 범주 이름·메일 주소처럼 표기가 조금 달라도 같은 것으로 보는 비교. 어느 쪽이든 null 이면 같지
   * 않다.
   */
  public static boolean equalsStrippedIgnoreCase(String a, String b) {
    return a != null && b != null && a.strip().equalsIgnoreCase(b.strip());
  }
}
