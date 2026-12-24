package com.workplace.global.util;

import static com.workplace.support.TestFixtures.BOM;
import static com.workplace.support.TestFixtures.NBSP;
import static com.workplace.support.TestFixtures.NNBSP;
import static com.workplace.support.TestFixtures.ZWSP;
import static org.assertj.core.api.Assertions.assertThat;

import org.junit.jupiter.api.Test;

/**
 * Texts.truncateCodePoints — 코드포인트 기준 자르기(서로게이트 쌍 보존)·말줄임표·null 처리. Texts.headUtf16 — UTF-16 단위 앞부분
 * 자르기(서로게이트 쌍을 가르지 않음·말줄임표 없음·null 그대로).
 */
class TextsTest {

  @Test
  void truncate_keepsCodePoints() {
    assertThat(Texts.truncateCodePoints("가".repeat(130), 120)).hasSize(121).endsWith("…");
    assertThat(Texts.truncateCodePoints("짧다", 120)).isEqualTo("짧다");
  }

  @Test
  void truncate_doesNotSplitSurrogatePair() {
    // 이모지(서로게이트 쌍) 3개를 2개로 자르면 char 4개 + 말줄임표 — 반쪽 문자가 남지 않는다.
    assertThat(Texts.truncateCodePoints("😀😀😀", 2)).isEqualTo("😀😀…");
  }

  @Test
  void truncate_null_isEmpty() {
    assertThat(Texts.truncateCodePoints(null, 10)).isEmpty();
  }

  @Test
  void headUtf16_서로게이트_쌍을_가르지_않고_null_은_그대로() {
    assertThat(Texts.headUtf16("ab😀", 3))
        .isEqualTo("ab"); // 😀 은 UTF-16 두 단위 — 경계가 쌍 가운데면 한 글자 덜 자른다
    assertThat(Texts.headUtf16("ab😀c", 4)).isEqualTo("ab😀");
    assertThat(Texts.headUtf16("abc", 3)).isEqualTo("abc");
    assertThat(Texts.headUtf16("abcd", 2)).isEqualTo("ab");
    assertThat(Texts.headUtf16("abc", 0)).isEmpty();
    assertThat(Texts.headUtf16(null, 3)).isNull();
  }

  /** 앞 max 코드 포인트만 남긴다 — 서로게이트 쌍(이모지)을 반으로 가르지 않고, 짧으면 같은 객체 그대로(OAuth CIMD 이름 자르기, 리뷰 D3.2). */
  @Test
  void headCodePoints_서로게이트_쌍을_가르지_않고_짧으면_그대로() {
    // 이모지 하나 = UTF-16 두 단위. 99자 + 이모지 2개(101 코드 포인트) → 100 코드 포인트(마지막 이모지 하나만 빠짐).
    String cut = Texts.headCodePoints("a".repeat(99) + "😀😀", 100);
    assertThat(cut).isEqualTo("a".repeat(99) + "😀");
    assertThat(Character.isHighSurrogate(cut.charAt(cut.length() - 1))).isFalse();
    String name = "😀".repeat(100);
    assertThat(Texts.headCodePoints(name, 100)).isSameAs(name);
  }

  @Test
  void blankToNull_빈값과_공백만_null_그_밖은_그대로() {
    assertThat(Texts.blankToNull(null)).isNull();
    assertThat(Texts.blankToNull("")).isNull();
    assertThat(Texts.blankToNull("  ")).isNull();
    assertThat(Texts.blankToNull(" a ")).isEqualTo(" a ");
  }

  /** WP-1721: 앞뒤의 공백·NBSP·폭 없는 공백·BOM 을 떼고 가운데는 그대로, 남는 것이 없으면 null. */
  @Test
  void stripInvisibleToNull_앞뒤_보이지_않는_문자를_떼고_비면_null() {
    assertThat(Texts.stripInvisibleToNull(null)).isNull();
    assertThat(Texts.stripInvisibleToNull(" " + NBSP + ZWSP + BOM + "\n")).isNull();
    assertThat(Texts.stripInvisibleToNull(BOM + NBSP + " tok en" + ZWSP + NNBSP + "\r\n"))
        .isEqualTo("tok en");
    assertThat(Texts.stripInvisibleToNull("a" + ZWSP + "b")).isEqualTo("a" + ZWSP + "b");
  }

  @Test
  void equalsStrippedIgnoreCase_앞뒤_공백과_대소문자를_무시하고_null_은_다르다() {
    assertThat(Texts.equalsStrippedIgnoreCase(" Ops ", "ops")).isTrue();
    assertThat(Texts.equalsStrippedIgnoreCase("a", "b")).isFalse();
    assertThat(Texts.equalsStrippedIgnoreCase(null, "a")).isFalse();
    assertThat(Texts.equalsStrippedIgnoreCase("a", null)).isFalse();
    assertThat(Texts.equalsStrippedIgnoreCase(null, null)).isFalse();
  }

  /** 통합 검색 발췌 — 맞은 곳 앞 lead 자부터 max 자, 자른 쪽에만 말줄임표. 이모지를 가르지 않는다. */
  @Test
  void excerptAt_keeps_lead_and_marks_cut_sides() {
    assertThat(Texts.excerptAt("가나다라마", 2, 5, 10, false, false)).isEqualTo("가나다라마");
    assertThat(Texts.excerptAt("😀😀😀 hit 뒤", 7, 2, 4, false, false)).isEqualTo("…😀 hi…");
    assertThat(Texts.excerptAt("가나", 0, 2, 5, true, true)).isEqualTo("…가나…");
  }
}
