package com.workplace.issue.export;

import com.workplace.issue.dto.IssueResponse;
import java.io.BufferedWriter;
import java.io.IOException;
import java.io.OutputStream;
import java.io.OutputStreamWriter;
import java.nio.charset.StandardCharsets;
import java.util.List;
import java.util.regex.Pattern;
import org.dhatim.fastexcel.Workbook;
import org.dhatim.fastexcel.Worksheet;

/** 내보내기 파일 쓰기(WP-2313) — 열 정의대로 xlsx(스트리밍) 또는 CSV(UTF-8 BOM, CRLF)를 출력 스트림에 쓴다. */
public final class IssueExportWriter {

  /** 엑셀이 UTF-8 CSV 를 한글 깨짐 없이 열도록 앞에 붙이는 BOM(U+FEFF — UTF-8 로 EF BB BF). */
  private static final char BOM = '\uFEFF';

  /** 부호 붙은 순수 숫자 — 수식 방어 접두를 붙이지 않는 값. */
  private static final Pattern PLAIN_NUMBER = Pattern.compile("^[+-]?\\d+(\\.\\d+)?$");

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

  /**
   * CSV — 머리글 + 행. 쉼표·따옴표·줄바꿈이 든 값은 따옴표로 감싸고 따옴표는 두 번 쓴다. 64KB 버퍼 writer 로 쓰고 끝에 flush 만 한다(서블릿
   * 스트림은 닫지 않는다).
   */
  private static void writeCsv(
      List<IssueExportColumn> cols, List<IssueResponse> rows, OutputStream out) throws IOException {
    BufferedWriter w =
        new BufferedWriter(new OutputStreamWriter(out, StandardCharsets.UTF_8), 64 * 1024);
    w.write(BOM);
    for (int c = 0; c < cols.size(); c++) {
      if (c > 0) {
        w.write(',');
      }
      w.write(csv(cols.get(c).header()));
    }
    w.write("\r\n");
    for (IssueResponse row : rows) {
      for (int c = 0; c < cols.size(); c++) {
        if (c > 0) {
          w.write(',');
        }
        w.write(csv(cols.get(c).value().apply(row)));
      }
      w.write("\r\n");
    }
    w.flush();
  }

  /** CSV 셀 하나를 만든다 — 수식 시작 문자 방어 후 필요하면 따옴표로 감싼다. */
  private static String csv(String v) {
    String s = sanitizeForSpreadsheet(v == null ? "" : v);
    if (s.indexOf(',') >= 0
        || s.indexOf('"') >= 0
        || s.indexOf('\n') >= 0
        || s.indexOf('\r') >= 0) {
      return '"' + s.replace("\"", "\"\"") + '"';
    }
    return s;
  }

  /**
   * 스프레드시트 수식 방어(CSV 인젝션) — 엑셀이 = + - @ 탭 CR 로 시작하는 셀을 수식으로 실행할 수 있어(제목 등 사용자 입력이 원천) 앞에 작은따옴표를 붙여
   * 문자열로 읽히게 한다. 내보내기의 모든 열 값은 텍스트라 숫자로 인정할 값(-3, +1.5 같은 순수 숫자)만 그대로 둔다. xlsx 는 값을 문자열 셀로 써서 해당
   * 없음.
   */
  private static String sanitizeForSpreadsheet(String s) {
    if (!s.isEmpty()
        && "=+-@\t\r".indexOf(s.charAt(0)) >= 0
        && !PLAIN_NUMBER.matcher(s).matches()) {
      return "'" + s;
    }
    return s;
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
