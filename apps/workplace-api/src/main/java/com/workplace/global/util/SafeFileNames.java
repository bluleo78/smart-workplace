package com.workplace.global.util;

import java.util.regex.Pattern;

/**
 * 파일·폴더 이름 안전 규칙(WP-335·WP-339) — 이름이 경로처럼 해석되거나(경로 구분자·"."·".."), 줄을 바꾸거나(제어 문자·줄 구분자), 확장자를 뒤집어
 * 보이게 하는(양방향 제어 문자, 예: "invoice‮fdp.exe") 문자를 한곳에서 정의한다.
 *
 * <p>사용자가 직접 짓는 이름(이름 변경·폴더 만들기)은 {@link #validate} 로 거절하고, 사용자가 고칠 수 없는 이름(업로드 원본 파일명·폴더 업로드 경로)은
 * {@link #sanitize} 로 바꿔 받는다 — 업로드 자체가 실패하거나 다른 파일과 이름이 합쳐지지 않게. 둘 다 NFC 로 정규화한다(UnicodeNames).
 */
public final class SafeFileNames {
  private SafeFileNames() {}

  /** 금지 문자 문자 클래스 본문 — 경로 구분자, 제어 문자(C0·C1), 줄/문단 구분자, 양방향 제어 문자. ZIP 처럼 문자를 더 막는 곳이 이어 붙여 쓴다. */
  public static final String FORBIDDEN_CLASS =
      "/\\\\\\p{Cc}\\u2028\\u2029\\u202A-\\u202E\\u2066-\\u2069";

  /**
   * {@link #FORBIDDEN_CLASS} 와 같은 글자의 PostgreSQL 정규식(WP-3474) — 정리한 이름으로 DB 에서 검색할 때 쓴다. PG 에는 제어
   * 문자 속성 클래스가 없어 범위로 적는다. 두 규칙이 갈리지 않는지는 SafeFileNamesPgRegexTest 가 확인한다.
   */
  public static final String FORBIDDEN_PG_REGEX =
      "[/\\\\\\u0001-\\u001f\\u007f-\\u009f\\u2028\\u2029\\u202a-\\u202e\\u2066-\\u2069]";

  private static final Pattern FORBIDDEN_CHARS = Pattern.compile("[" + FORBIDDEN_CLASS + "]");

  /** 이름 저장 칸 길이(문자 수) — file.original_name·drive_file.name·폴더 이름이 모두 varchar(255)(WP-561). */
  public static final int MAX_LENGTH = 255;

  /** 줄일 때 살리는 확장자 최대 길이(점 포함) — 이보다 긴 꼬리는 확장자가 아니라 이름의 일부로 본다. */
  private static final int MAX_EXTENSION_LENGTH = 16;

  /**
   * 사용자가 지은 이름 정규화·검사 — 앞뒤 공백(유니코드 공백 포함)을 지우고 NFC 로 맞춘 뒤, 빈 이름·"."·".."·금지 문자는
   * IllegalArgumentException(400).
   *
   * @param kind 오류 문구에 쓸 대상("파일"·"폴더")
   */
  public static String validate(String raw, String kind) {
    String name = UnicodeNames.toNfc(raw.strip());
    if (isReserved(name)) {
      throw reservedNameException(kind);
    }
    if (FORBIDDEN_CHARS.matcher(name).find()) {
      throw new IllegalArgumentException(kind + " 이름에 / \\ 나 제어 문자는 쓸 수 없습니다.");
    }
    if (name.codePointCount(0, name.length()) > MAX_LENGTH) {
      throw new IllegalArgumentException(kind + " 이름은 " + MAX_LENGTH + "자까지 쓸 수 있습니다.");
    }
    return name;
  }

  /**
   * 「.」·「..」 이름 사전 거절(WP-2704) — 업로드는 이런 이름을 "file" 로 바꿔 받는데, 그러면 이미 있는 "file" 에 조용히 새 판이 붙는다. 저장
   * 전에 호출해 {@link #validate} 와 같은 문구로 400 을 낸다. {@link #sanitize} 와 같은 정리(NFC·금지 문자 "_"·앞뒤 공백)를 거친
   * 뒤 판정해, sanitize 가 "."·".." 로 보고 대체할 이름만 거절한다(예: "..\u001F" 는 ".._" 로 저장되므로 통과). null·빈 문자열·그 밖의
   * 이름은 통과(빈 이름은 업로드에서 "file" 대체가 기존 동작이라 막지 않는다).
   *
   * @param kind 오류 문구에 쓸 대상("파일"·"폴더")
   */
  public static void requireNotReserved(String raw, String kind) {
    if (raw == null) {
      return;
    }
    String name = cleaned(raw);
    if (name.equals(".") || name.equals("..")) {
      throw reservedNameException(kind);
    }
  }

  /**
   * 대체 이름 없이 그대로 쓸 수 있는 이름인지 검사(WP-2704) — 「.」·「..」 는 {@link #requireNotReserved} 와 같은 문구로, 그 밖에
   * {@link #sanitize} 가 대체 이름으로 바꿀 이름(null·빈 이름·보이지 않는 글자뿐)은 「보이지 않는 글자」 문구로
   * IllegalArgumentException(400). 이름이 대체 이름으로 굳어 저장되면 나중에 같은 이름 파일에 흡수되는 곳(업로드 링크 발급)에서 쓴다.
   *
   * @param kind 오류 문구에 쓸 대상("파일"·"폴더")
   */
  public static void requireUsable(String raw, String kind) {
    requireNotReserved(raw, kind);
    if (needsFallback(raw)) {
      throw new IllegalArgumentException(kind + " 이름을 입력해주세요. 보이지 않는 글자만으로는 지을 수 없습니다.");
    }
  }

  /** validate 와 requireNotReserved 가 함께 쓰는 「.」·「..」 거절 예외(WP-2704) — 문구를 한곳에 둔다. */
  private static IllegalArgumentException reservedNameException(String kind) {
    return new IllegalArgumentException(kind + " 이름을 입력해주세요. \".\" 이나 \"..\" 만으로는 지을 수 없습니다.");
  }

  /**
   * {@link #sanitize} 가 fallback 을 돌려줄 이름인가(WP-2704) — null, 정리 뒤 빈 값·"."·"..", 보이지 않는 글자뿐. 호출부가
   * "이름이 대체된다"를 미리 알아 충돌 처리를 달리 하게 하며, sanitize 와 판정이 갈리지 않도록 sanitize 가 이 메서드를 쓴다.
   */
  public static boolean needsFallback(String raw) {
    if (raw == null) {
      return true;
    }
    String s = cleaned(raw);
    return isReserved(s) || !PersonNames.hasVisibleChar(s);
  }

  /** 고칠 수 없는 이름의 공통 정리 — NFC, 금지 문자 "_" 치환, 앞뒤 공백 제거(길이 맞춤 전). */
  private static String cleaned(String raw) {
    return replaceForbidden(raw).strip();
  }

  /** NFC 로 맞추고 금지 문자를 "_" 로만 바꾼다(WP-3474) — 정리한 이름과 견줄 검색어처럼 앞뒤 공백·길이는 그대로 둬야 하는 값에 쓴다. */
  public static String replaceForbidden(String raw) {
    return FORBIDDEN_CHARS.matcher(UnicodeNames.toNfc(raw)).replaceAll("_");
  }

  /**
   * 고칠 수 없는 이름 정리 — NFC 로 맞추고 금지 문자를 "_" 로 바꾼 뒤 앞뒤 공백을 지우고 저장 칸 길이에 맞춘다({@link #fitLength}). null·빈
   * 값·"."·".."·보이지 않는 글자(제로폭·점자 빈칸 등)뿐이면 fallback — 이름이 빈 칸인 파일이 생기지 않게(WP-781).
   */
  public static String sanitize(String raw, String fallback) {
    return needsFallback(raw) ? fallback : fitLength(cleaned(raw));
  }

  /**
   * 업로드 원본 파일명을 저장 칸({@link #MAX_LENGTH}자)에 맞춘다(WP-561) — 넘으면 확장자를 살리고 앞 이름을 줄인다. 이전에는 그대로 넣다가 DB 가
   * 거절해 409 「Data integrity violation」이 났다. 문자 수는 코드포인트로 세어 서로게이트 쌍(이모지)을 가르지 않는다. null 은 그대로.
   */
  public static String fitLength(String name) {
    if (name == null || name.codePointCount(0, name.length()) <= MAX_LENGTH) {
      return name;
    }
    int dot = name.lastIndexOf('.');
    String ext =
        dot > 0 && name.codePointCount(dot, name.length()) <= MAX_EXTENSION_LENGTH
            ? name.substring(dot)
            : "";
    String base = ext.isEmpty() ? name : name.substring(0, dot);
    int keep = MAX_LENGTH - ext.codePointCount(0, ext.length());
    return base.substring(0, base.offsetByCodePoints(0, keep)) + ext;
  }

  private static boolean isReserved(String name) {
    return name.isEmpty() || name.equals(".") || name.equals("..");
  }
}
