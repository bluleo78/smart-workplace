package com.workplace.fileai.security;

import static org.assertj.core.api.Assertions.assertThat;

import java.nio.file.Files;
import java.nio.file.Path;
import java.time.Duration;
import java.util.LinkedHashMap;
import java.util.Map;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.CsvSource;
import org.junit.jupiter.params.provider.ValueSource;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.json.JsonMapper;

/** HTML 스크립트 판정 규칙(WP-1262) — 웹 {@code htmlHasScripts} 와 같은 예시 JSON 을 함께 읽어 두 판정이 어긋나지 않게 한다. */
class HtmlScriptRulesTest {

  /** 웹 테스트와 공유하는 판정 예시 — 하나라도 다르면 실패한다. */
  @Test
  void hasScripts_matchesSharedCases() throws Exception {
    Path path = Path.of("../workplace-web/src/lib/htmlHasScripts.cases.json");
    JsonNode cases =
        JsonMapper.builderWithJackson2Defaults().build().readTree(Files.readString(path));
    assertThat(cases.size()).isGreaterThanOrEqualTo(10);
    for (JsonNode c : cases) {
      String html = c.get("html").asString();
      boolean expected = c.get("hasScripts").asBoolean();
      assertThat(HtmlScriptRules.hasScripts(html))
          .as("%s — %s", c.get("note").asString(), html)
          .isEqualTo(expected);
    }
  }

  /** 태그가 끝나기 전에 문서가 끊겨도 예외 없이 거짓이다(WP-3510) — 끝의 {@code <} 뒤를 읽으려다 넘치지 않게. */
  @ParameterizedTest
  @ValueSource(strings = {"", "<", "<svg/onload", "<a x=\"", "<img src=x onerror "})
  void hasScripts_truncatedInput_isFalse(String html) {
    assertThat(HtmlScriptRules.hasScripts(html)).isFalse();
  }

  /** 신뢰할 수 없는 수 MB 입력에서도 선형 시간이다(WP-3510) — 제곱이 되면 1초를 훌쩍 넘는다. */
  @Test
  void hasScripts_largeInput_isLinear() {
    Map<String, String> inputs = new LinkedHashMap<>();
    inputs.put("닫히지 않는 태그", "<a ".repeat(1_000_000));
    inputs.put("닫히지 않는 따옴표", "<a x=\"".repeat(500_000));
    inputs.put("엇갈린 따옴표", "<a x='<a x=\"".repeat(300_000));
    inputs.put("= 뒤 긴 공백", "=" + " ".repeat(3_000_000));
    inputs.put("http-equiv 뒤 긴 공백", "http-equiv" + " ".repeat(3_000_000));
    inputs.put("긴 속성 이름", "<a " + "on".repeat(1_500_000));
    inputs.put("animate 문서의 긴 ; 목록", "<animate " + "; ".repeat(1_500_000));
    inputs.put("평범한 큰 문서", "<p class=\"a\">회의 😀 기록 &amp; 정리</p>\n".repeat(100_000));

    inputs.forEach(
        (name, html) -> {
          long start = System.nanoTime();
          boolean result = HtmlScriptRules.hasScripts(html);
          Duration elapsed = Duration.ofNanos(System.nanoTime() - start);
          assertThat(result).as(name).isFalse();
          assertThat(elapsed).as(name).isLessThan(Duration.ofSeconds(1));
        });
  }

  /** mime 이 HTML 이거나, 비었거나 범용이면서 확장자가 .html/.htm 일 때만 HTML 로 본다. */
  @ParameterizedTest
  @CsvSource(
      value = {
        "text/html; charset=utf-8|a.txt|true",
        "application/octet-stream|Deck.HTM|true",
        "NULL|x.html|true",
        "text/plain|x.html|false",
        "application/octet-stream|x.svg|false",
        "TEXT/HTML|x|true",
        "|page.htm|true",
        "binary/octet-stream|NULL|false"
      },
      delimiter = '|',
      nullValues = "NULL")
  void isHtml_followsWebMimeRules(String mime, String filename, boolean expected) {
    assertThat(HtmlScriptRules.isHtml(mime, filename)).isEqualTo(expected);
  }
}
