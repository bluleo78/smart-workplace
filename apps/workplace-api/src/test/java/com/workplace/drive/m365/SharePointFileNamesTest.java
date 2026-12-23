package com.workplace.drive.m365;

import static org.assertj.core.api.Assertions.assertThat;

import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.ValueSource;

/** WP-3310 SharePoint 파일 이름 규칙 — 쓸 수 없는 이름을 Graph 에 보내기 전에 거른다. */
class SharePointFileNamesTest {

  @ParameterizedTest
  @ValueSource(
      strings = {
        "a.txt",
        "회의록 (최종).docx",
        "a#b%c & d'.txt",
        ".env",
        "~memo.txt",
        "console.log",
        "com10",
        "CON.txt",
        "vti.txt",
        "a.lock"
      })
  void valid(String name) {
    assertThat(SharePointFileNames.isValid(name)).isTrue();
  }

  @ParameterizedTest
  @ValueSource(
      strings = {
        "",
        " a.txt",
        "a.txt ",
        "\u3000a",
        "a\"b",
        "a*b",
        "a:b",
        "a<b",
        "a>b",
        "a?b",
        "a/b",
        "a\\b",
        "a|b",
        "a\tb",
        "a\u0000b",
        "a\u007fb",
        ".",
        "..",
        "a.",
        "~$a.docx",
        "x_vti_y",
        "x_VTI_y",
        ".lock",
        "desktop.ini",
        "Desktop.INI",
        "CON",
        "con",
        "PRN",
        "AUX",
        "NUL",
        "COM0",
        "com9",
        "LPT0",
        "lpt9"
      })
  void invalid(String name) {
    assertThat(SharePointFileNames.isValid(name)).isFalse();
  }

  @Test
  void length_limit_is_255() {
    assertThat(SharePointFileNames.isValid("a".repeat(255))).isTrue();
    assertThat(SharePointFileNames.isValid("a".repeat(256))).isFalse();
    assertThat(SharePointFileNames.isValid(null)).isFalse();
  }
}
