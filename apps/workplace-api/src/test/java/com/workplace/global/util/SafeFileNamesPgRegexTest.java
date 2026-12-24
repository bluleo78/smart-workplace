package com.workplace.global.util;

import static org.assertj.core.api.Assertions.assertThat;

import com.workplace.support.IntegrationTestBase;
import java.util.ArrayList;
import java.util.List;
import java.util.regex.Pattern;
import org.jooq.DSLContext;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;

/**
 * DB 검색에 쓰는 금지 문자 정규식(WP-3474)이 Java 규칙({@link SafeFileNames#FORBIDDEN_CLASS})과 같은 글자를 바꾸는지 확인한다.
 */
class SafeFileNamesPgRegexTest extends IntegrationTestBase {

  @Autowired DSLContext dsl;

  @Test
  void pgRegex_replacesSameCharsAsJavaClass() {
    // U+0001~U+FFFF 의 각 글자(서로게이트 제외)를 쿼리 한 번으로 바꿔 본다
    var rows =
        dsl.fetch(
            "select n, regexp_replace(chr(n), ?, '_', 'g') from generate_series(1, 65535) n"
                + " where n not between 55296 and 57343",
            SafeFileNames.FORBIDDEN_PG_REGEX);
    Pattern java = Pattern.compile("[" + SafeFileNames.FORBIDDEN_CLASS + "]");

    List<String> diff = new ArrayList<>();
    for (var r : rows) {
      int code = r.get(0, Integer.class);
      String expected = java.matcher(Character.toString(code)).replaceAll("_");
      if (!expected.equals(r.get(1, String.class))) {
        diff.add(String.format("U+%04X", code));
      }
    }
    assertThat(rows).hasSize(65535 - 2048);
    assertThat(diff).isEmpty();
  }
}
