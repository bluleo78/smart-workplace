package com.workplace.global.util;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import org.junit.jupiter.api.Test;

/** SafeFileNames 길이 규칙(WP-561) — 저장 칸(255자)에 맞춰 업로드 이름은 줄이고, 사용자가 짓는 이름은 거절한다. */
class SafeFileNamesTest {

  @Test
  void fitLength_keepsShortNameAsIs() {
    assertThat(SafeFileNames.fitLength("보고서.pdf")).isEqualTo("보고서.pdf");
    assertThat(SafeFileNames.fitLength("a".repeat(255))).hasSize(255);
  }

  @Test
  void fitLength_cutsBaseAndKeepsExtension() {
    String fitted = SafeFileNames.fitLength("a".repeat(300) + ".png");
    assertThat(fitted).hasSize(255).endsWith(".png").startsWith("aaaa");
  }

  @Test
  void fitLength_countsCodePoints_andDoesNotSplitSurrogatePair() {
    String fitted = SafeFileNames.fitLength("😀".repeat(300) + ".txt");
    assertThat(fitted.codePointCount(0, fitted.length())).isEqualTo(255);
    assertThat(fitted).endsWith(".txt").doesNotContain("�");
    assertThat(Character.isHighSurrogate(fitted.charAt(fitted.length() - 5))).isFalse();
  }

  @Test
  void fitLength_withoutUsableExtension_cutsWholeName() {
    assertThat(SafeFileNames.fitLength("b".repeat(300))).hasSize(255);
    // 확장자처럼 보이는 꼬리가 너무 길면 확장자로 보지 않는다.
    assertThat(SafeFileNames.fitLength("c".repeat(100) + "." + "d".repeat(200))).hasSize(255);
  }

  @Test
  void sanitize_fitsLength() {
    assertThat(SafeFileNames.sanitize("x".repeat(400) + ".docx", "file"))
        .hasSize(255)
        .endsWith(".docx");
  }

  @Test
  void validate_rejectsNameLongerThan255() {
    assertThat(SafeFileNames.validate("가".repeat(255), "파일")).hasSize(255);
    assertThatThrownBy(() -> SafeFileNames.validate("가".repeat(256), "폴더"))
        .isInstanceOf(IllegalArgumentException.class)
        .hasMessageContaining("255자");
  }

  /** WP-781: 보이지 않는 글자(제로폭·점자 빈칸·한글 채움)뿐인 업로드 이름은 fallback, 보이는 글자가 있으면 그대로. */
  @Test
  void sanitize_invisibleOnlyName_fallsBack() {
    assertThat(SafeFileNames.sanitize("\u200B\u2800", "file")).isEqualTo("file");
    assertThat(SafeFileNames.sanitize("\u3164", "file")).isEqualTo("file");
    assertThat(SafeFileNames.sanitize("\u200B보고서.pdf", "file")).isEqualTo("\u200B보고서.pdf");
  }

  /** WP-2704: "." 과 ".." 는 앞뒤 공백·NFC 를 정리한 뒤에도 예약 이름이라 validate 와 같은 문구로 거절한다. */
  @Test
  void requireNotReserved_rejectsDotAndDotDot() {
    for (String name : new String[] {".", "..", " .. ", "\u3000.\u3000"}) {
      assertThatThrownBy(() -> SafeFileNames.requireNotReserved(name, "파일"))
          .isInstanceOf(IllegalArgumentException.class)
          .hasMessage("파일 이름을 입력해주세요. \".\" 이나 \"..\" 만으로는 지을 수 없습니다.");
    }
  }

  /** WP-2704: 점 셋·점으로 시작하는 정상 이름과 null·빈·보이지 않는 이름(업로드에서 fallback 으로 받는다)은 막지 않는다. */
  @Test
  void requireNotReserved_allowsOtherNames() {
    // "..\u001F" 는 sanitize 가 ".._" 로 저장하는 이름이라 거절하지 않는다(판정이 sanitize 와 같은 정리를 거친다).
    for (String name : new String[] {null, "", "...", "..a.txt", "a.txt", "\u200B", "..\u001F"}) {
      SafeFileNames.requireNotReserved(name, "파일");
    }
  }

  /** WP-2704: requireUsable 은 "."·".." 와 보이지 않는 글자뿐인 이름을 각자의 문구로 거절하고, 보이는 이름은 통과시킨다. */
  @Test
  void requireUsable_rejectsReservedAndInvisibleOnly() {
    assertThatThrownBy(() -> SafeFileNames.requireUsable("..", "파일"))
        .hasMessage("파일 이름을 입력해주세요. \".\" 이나 \"..\" 만으로는 지을 수 없습니다.");
    assertThatThrownBy(() -> SafeFileNames.requireUsable("\u200B", "파일"))
        .isInstanceOf(IllegalArgumentException.class)
        .hasMessage("파일 이름을 입력해주세요. 보이지 않는 글자만으로는 지을 수 없습니다.");
    SafeFileNames.requireUsable("a.txt", "파일");
  }

  /** WP-2704: needsFallback 은 sanitize 가 fallback 을 돌려주는 경우와 항상 일치한다. */
  @Test
  void needsFallback_matchesSanitize() {
    for (String name : new String[] {null, "", ".", "..", "\u200B\u200B"}) {
      assertThat(SafeFileNames.needsFallback(name)).isTrue();
    }
    for (String name : new String[] {"a.txt", "...", "../x"}) {
      assertThat(SafeFileNames.needsFallback(name)).isFalse();
    }
    for (String name :
        new String[] {null, "", ".", "..", "\u200B\u200B", "a.txt", "...", "../x", " .. "}) {
      assertThat(SafeFileNames.needsFallback(name))
          .isEqualTo(SafeFileNames.sanitize(name, "FB").equals("FB"));
    }
  }
}
