package com.workplace.global.export;

import static org.assertj.core.api.Assertions.assertThat;

import java.io.ByteArrayOutputStream;
import java.nio.charset.StandardCharsets;
import java.util.List;
import org.junit.jupiter.api.Test;

/** 공용 CSV 작성기(WP-2656) 단위 테스트 — BOM·CRLF·따옴표 처리·수식 방어. */
class CsvWriterTest {

  @Test
  void write_startsWithBomAndUsesCrlf() throws Exception {
    ByteArrayOutputStream out = new ByteArrayOutputStream();
    CsvWriter.write(List.of("A", "B"), List.of(List.of("1", "가")), out);
    byte[] b = out.toByteArray();
    assertThat(b[0]).isEqualTo((byte) 0xEF);
    assertThat(b[1]).isEqualTo((byte) 0xBB);
    assertThat(b[2]).isEqualTo((byte) 0xBF);
    String rest = new String(b, 3, b.length - 3, StandardCharsets.UTF_8);
    assertThat(rest).isEqualTo("A,B\r\n1,가\r\n");
  }

  @Test
  void cell_quotesCommaQuoteNewline() {
    assertThat(CsvWriter.cell("a,b")).isEqualTo("\"a,b\"");
    assertThat(CsvWriter.cell("say \"hi\"")).isEqualTo("\"say \"\"hi\"\"\"");
    assertThat(CsvWriter.cell("x\ny")).isEqualTo("\"x\ny\"");
    assertThat(CsvWriter.cell(null)).isEqualTo("");
  }

  @Test
  void sanitize_prefixesFormulaButNotNumbers() {
    assertThat(CsvWriter.sanitizeForSpreadsheet("=1+1")).isEqualTo("'=1+1");
    assertThat(CsvWriter.sanitizeForSpreadsheet("@SUM(A1)")).isEqualTo("'@SUM(A1)");
    assertThat(CsvWriter.sanitizeForSpreadsheet("-cmd")).isEqualTo("'-cmd");
    assertThat(CsvWriter.sanitizeForSpreadsheet("+A1")).isEqualTo("'+A1");
    assertThat(CsvWriter.sanitizeForSpreadsheet("-3")).isEqualTo("-3");
    assertThat(CsvWriter.sanitizeForSpreadsheet("+1.5")).isEqualTo("+1.5");
    assertThat(CsvWriter.sanitizeForSpreadsheet("abc")).isEqualTo("abc");
  }
}
