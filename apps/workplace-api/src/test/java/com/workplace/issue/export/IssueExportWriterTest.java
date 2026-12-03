package com.workplace.issue.export;

import static com.workplace.issue.export.IssueExportTestFixtures.*;
import static org.assertj.core.api.Assertions.assertThat;

import java.io.ByteArrayInputStream;
import java.io.ByteArrayOutputStream;
import java.nio.charset.StandardCharsets;
import java.util.List;
import org.dhatim.fastexcel.reader.ReadableWorkbook;
import org.dhatim.fastexcel.reader.Row;
import org.dhatim.fastexcel.reader.Sheet;
import org.junit.jupiter.api.Test;

/** 내보내기 파일 쓰기 단위 테스트 — CSV 바이트 규격과 xlsx 왕복. */
class IssueExportWriterTest {

  private static final List<IssueExportColumn> COLS =
      List.of(
          new IssueExportColumn("ID", i -> "WP-" + i.number()),
          new IssueExportColumn("제목", i -> i.title()));

  @Test
  void csvHasBomAndEscapes() throws Exception {
    var out = new ByteArrayOutputStream();
    IssueExportWriter.write(IssueExportFormat.CSV, COLS, List.of(issue(1, "가")), out);
    byte[] b = out.toByteArray();
    assertThat(b[0]).isEqualTo((byte) 0xEF);
    assertThat(b[1]).isEqualTo((byte) 0xBB);
    assertThat(b[2]).isEqualTo((byte) 0xBF);
    assertThat(new String(b, 3, b.length - 3, StandardCharsets.UTF_8))
        .isEqualTo("ID,제목\r\nWP-1,가\r\n");
  }

  @Test
  void csvEscapesCommaQuoteNewline() throws Exception {
    var out = new ByteArrayOutputStream();
    IssueExportWriter.write(IssueExportFormat.CSV, COLS, List.of(issue(2, "a,\"b\"\nc")), out);
    String s = new String(out.toByteArray(), 3, out.size() - 3, StandardCharsets.UTF_8);
    assertThat(s).contains("WP-2,\"a,\"\"b\"\"\nc\"\r\n");
  }

  @Test
  void csvGuardsFormulaInjection() throws Exception {
    var out = new ByteArrayOutputStream();
    IssueExportWriter.write(
        IssueExportFormat.CSV,
        COLS,
        List.of(
            issue(1, "=1+1"),
            issue(2, "-3"),
            issue(3, "@x"),
            issue(4, "+1.5"),
            issue(5, "abc"),
            issue(6, "-cmd"),
            issue(7, "+A1")),
        out);
    String s = new String(out.toByteArray(), 3, out.size() - 3, StandardCharsets.UTF_8);
    assertThat(s)
        .contains(
            "WP-1,'=1+1\r\n",
            "WP-2,-3\r\n",
            "WP-3,'@x\r\n",
            "WP-4,+1.5\r\n",
            "WP-5,abc\r\n",
            "WP-6,'-cmd\r\n",
            "WP-7,'+A1\r\n");
  }

  @Test
  void xlsxReadsBack() throws Exception {
    var out = new ByteArrayOutputStream();
    IssueExportWriter.write(
        IssueExportFormat.XLSX, COLS, List.of(issue(1, "첫째"), issue(2, "둘째")), out);
    try (var wb = new ReadableWorkbook(new ByteArrayInputStream(out.toByteArray()))) {
      Sheet sheet = wb.getFirstSheet();
      assertThat(sheet.getName()).isEqualTo("이슈");
      List<Row> rows = sheet.read();
      assertThat(rows).hasSize(3);
      assertThat(rows.get(0).getCellText(0)).isEqualTo("ID");
      assertThat(rows.get(0).getCellText(1)).isEqualTo("제목");
      assertThat(rows.get(2).getCellText(1)).isEqualTo("둘째");
    }
  }
}
