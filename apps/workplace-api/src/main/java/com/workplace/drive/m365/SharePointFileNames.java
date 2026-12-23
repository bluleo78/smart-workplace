package com.workplace.drive.m365;

import java.util.Locale;
import java.util.Set;
import java.util.regex.Pattern;

/**
 * SharePoint 파일 이름 규칙(WP-3310). Graph 에 보내기 전에 걸러 업로드 전에 이유를 알려 준다. 드라이브의 {@code SafeFileNames} 와
 * 규칙이 달라(금지 글자·예약 이름) 따로 둔다.
 */
final class SharePointFileNames {

  /** 이름 길이 상한(글자). */
  private static final int MAX_LENGTH = 255;

  /** 어디에도 쓸 수 없는 글자와 제어문자. */
  private static final Pattern FORBIDDEN =
      Pattern.compile("[\"*:<>?/\\\\|\\p{Cntrl}\\x{80}-\\x{9F}]");

  /** 이름 전체가 이것이면 안 되는 예약 이름(소문자로 비교). */
  private static final Set<String> RESERVED =
      Set.of(".lock", "desktop.ini", "con", "prn", "aux", "nul");

  /** 예약 장치 이름 COM0~9·LPT0~9. */
  private static final Pattern DEVICE = Pattern.compile("(com|lpt)[0-9]");

  private SharePointFileNames() {}

  /** SharePoint 에 올릴 수 있는 이름인지. */
  static boolean isValid(String name) {
    if (name == null || name.isEmpty() || name.length() > MAX_LENGTH) {
      return false;
    }
    // 앞뒤 공백(전각 공백 포함)·끝 점(현재/상위 폴더 이름 「.」「..」 포함)
    if (!name.equals(name.strip()) || name.endsWith(".")) {
      return false;
    }
    String lower = name.toLowerCase(Locale.ROOT);
    return !FORBIDDEN.matcher(name).find()
        && !lower.startsWith("~$")
        && !lower.contains("_vti_")
        && !RESERVED.contains(lower)
        && !DEVICE.matcher(lower).matches();
  }
}
