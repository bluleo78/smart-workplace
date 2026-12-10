package com.workplace.issue.export;

import com.workplace.global.export.CsvWriter;
import com.workplace.issue.dto.IssueResponse;
import java.io.IOException;
import java.io.OutputStream;
import java.util.List;
import org.dhatim.fastexcel.Workbook;
import org.dhatim.fastexcel.Worksheet;

/** 내보내기 파일 쓰기(WP-2313) — 열 정의대로 xlsx(스트리밍) 또는 CSV(UTF-8 BOM, CRLF)를 출력 스트림에 쓴다. */
public final class IssueExportWriter {

  private IssueExportWriter() {}

  /** 형식에 맞춰 쓴다. 스트림은 닫지 않는다(호출자 몫). */
  public static void write(
      IssueExportFormat format,
      List<IssueExportColumn> cols,
      List<IssueResponse> rows,
      OutputStream out)
      throws IOException {
    if (format == IssueExportFormat.CSV) {
      writeCsv(cols, rows, out);
    } else {
      writeXlsx(cols, rows, out);
    }
  }

  /** CSV — 머리글·행을 문자열 리스트로 만들어 공용 {@link CsvWriter} 에 넘긴다(규칙은 거기 한 곳). */
  private static void writeCsv(
      List<IssueExportColumn> cols, List<IssueResponse> rows, OutputStream out) throws IOException {
    List<String> headers = cols.stream().map(IssueExportColumn::header).toList();
    // 행을 쓰는 순간에 셀로 바꾼다 — 셀 목록 전체를 미리 만들지 않는다.
    Iterable<List<String>> body =
        () ->
            rows.stream()
                .map(row -> cols.stream().map(c -> c.value().apply(row)).toList())
                .iterator();
    CsvWriter.write(headers, body, out);
  }

  /** xlsx — 시트 "이슈", 첫 줄 머리글(굵게), 값은 모두 문자열 셀. */
  private static void writeXlsx(
      List<IssueExportColumn> cols, List<IssueResponse> rows, OutputStream out) throws IOException {
    Workbook wb = new Workbook(out, "Gen:iA Works", "1.0");
    try {
      Worksheet ws = wb.newWorksheet("이슈");
      for (int c = 0; c < cols.size(); c++) {
        ws.value(0, c, cols.get(c).header());
        ws.style(0, c).bold().set();
      }
      for (int r = 0; r < rows.size(); r++) {
        for (int c = 0; c < cols.size(); c++) {
          ws.value(r + 1, c, cols.get(c).value().apply(rows.get(r)));
        }
      }
    } finally {
      // 도중에 예외가 나도 zip 을 마무리해 내부 자원을 놓는다(out 은 닫지 않음).
      wb.finish();
    }
  }
}
