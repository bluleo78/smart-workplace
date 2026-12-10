package com.workplace.global.export;

import java.io.BufferedWriter;
import java.io.IOException;
import java.io.OutputStream;
import java.io.OutputStreamWriter;
import java.nio.charset.StandardCharsets;
import java.util.List;
import java.util.regex.Pattern;

/**
 * 공용 CSV 작성기(WP-2656) — UTF-8 BOM + CRLF, 수식 방어를 적용해 출력 스트림에 쓴다. 이슈·감사 로그 등 여러 내보내기가 같은 규칙을 쓰도록
 * global 에 둔다.
 */
public final class CsvWriter {

  /** 엑셀이 UTF-8 CSV 를 한글 깨짐 없이 열도록 앞에 붙이는 BOM(U+FEFF — UTF-8 로 EF BB BF). */
  private static final char BOM = '\uFEFF';

  /** 부호 붙은 순수 숫자 — 수식 방어 접두를 붙이지 않는 값. */
  private static final Pattern PLAIN_NUMBER = Pattern.compile("^[+-]?\\d+(\\.\\d+)?$");

  private CsvWriter() {}

  /**
   * CSV — 머리글 + 행. 쉼표·따옴표·줄바꿈이 든 값은 따옴표로 감싸고 따옴표는 두 번 쓴다. 64KB 버퍼 writer 로 쓰고 끝에 flush 만 한다(서블릿
   * 스트림은 닫지 않는다). rows 는 Iterable 이라 행을 쓰는 순간에 셀로 바꾸는 지연 변환을 넘길 수 있다 — 큰 내보내기에서 셀 목록 전체를 한 번 더 메모리에
   * 만들지 않게(WP-2656).
   */
  public static void write(
      List<String> headers, Iterable<? extends List<String>> rows, OutputStream out)
      throws IOException {
    BufferedWriter w =
        new BufferedWriter(new OutputStreamWriter(out, StandardCharsets.UTF_8), 64 * 1024);
    w.write(BOM);
    writeLine(w, headers);
    for (List<String> row : rows) {
      writeLine(w, row);
    }
    w.flush();
  }

  /** 한 줄을 쓴다 — 셀을 쉼표로 잇고 CRLF 로 끝낸다. */
  private static void writeLine(BufferedWriter w, List<String> cells) throws IOException {
    for (int c = 0; c < cells.size(); c++) {
      if (c > 0) {
        w.write(',');
      }
      w.write(cell(cells.get(c)));
    }
    w.write("\r\n");
  }

  /** CSV 셀 하나를 만든다 — 수식 시작 문자 방어 후 필요하면 따옴표로 감싼다. null 은 빈칸. */
  public static String cell(String v) {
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
   * 스프레드시트 수식 방어(CSV 인젝션) — 엑셀이 = + - @ 탭 CR 로 시작하는 셀을 수식으로 실행할 수 있어(사용자 입력이 원천) 앞에 작은따옴표를 붙여 문자열로
   * 읽히게 한다. 숫자로 인정할 값(-3, +1.5 같은 순수 숫자)만 그대로 둔다.
   */
  public static String sanitizeForSpreadsheet(String s) {
    if (!s.isEmpty()
        && "=+-@\t\r".indexOf(s.charAt(0)) >= 0
        && !PLAIN_NUMBER.matcher(s).matches()) {
      return "'" + s;
    }
    return s;
  }
}
