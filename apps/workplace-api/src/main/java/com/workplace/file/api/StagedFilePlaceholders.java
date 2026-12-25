package com.workplace.file.api;

import java.util.ArrayDeque;
import java.util.ArrayList;
import java.util.Deque;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Set;
import java.util.function.Function;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

/**
 * 본문의 스테이징 파일 자리표시 파서(WP-1634) — {@code ![설명](file:123)}·{@code [이름](file:123)} 처럼 마크다운 이미지·링크 대상이
 * {@code file:<숫자>} 인 곳을 찾는다(제목·꺾쇠 꼴도 받는다). 이슈와 게시판이 함께 쓴다(WP-3447) — 게시판은 issue 패키지를 쓸 수 없어
 * file.api 에 둔다.
 *
 * <p>왜 따로 두나: MCP(외부 AI)는 바이트를 본문에 넣을 수 없어 upload_file 로 올린 fileId 를 자리표시로 적고, 저장 때 서버가 그 자리를 실제
 * 주소로 바꾼다(바꾸는 규칙은 쓰는 도메인이 정한다). 코드 블록·인라인 코드 안의 자리표시는 예시로 쓴 글이라 건드리지 않는다.
 *
 * <p>코드 판정 범위(테스트로 고정): 펜스 코드 블록(``` 또는 ~~~, 3개 이상, 앞 공백 3칸까지 — 닫는 펜스는 같은 문자·같거나 긴 길이)과 한 줄 안의 인라인
 * 코드(같은 길이의 백틱 묶음 사이). 들여쓰기 코드 블록·여러 줄에 걸친 인라인 코드는 코드로 보지 않는다 — 드물고, 그 안에 자리표시를 예시로 적으면 파일 확인에 걸려
 * 저장이 거절될 수 있다(백슬래시로 막거나 펜스를 쓰면 된다).
 */
public final class StagedFilePlaceholders {

  private StagedFilePlaceholders() {}

  /** 빠른 거르기 표식 — 자리표시가 없는 본문(웹 편집기 저장 등 대부분)은 훑지 않고 돌려보낸다. */
  private static final String MARKER = "file:";

  /**
   * 자리표시의 닫는 대괄호부터 끝까지. 번호는 group(1)(꺾쇠 꼴 {@code <file:12>}) 또는 group(2), 뒤에 제목이 올 수 있다. \d{1,19} 는
   * Long 자릿수 — 그보다 길면 자리표시로 보지 않는다(본문 그대로). 제목 길이는 되풀이해 읽는 양을 묶으려고 막아 둔다.
   */
  private static final Pattern TARGET =
      Pattern.compile(
          "\\]\\([ \\t]*(?:<file:(\\d{1,19})>|file:(\\d{1,19}))"
              + "(?:[ \\t]+(?:\"(?:[^\"\\\\\\n]|\\\\.){0,500}\""
              + "|'(?:[^'\\\\\\n]|\\\\.){0,500}'"
              + "|\\((?:[^()\\\\\\n]|\\\\.){0,500}\\)))?[ \\t]*\\)");

  /** 펜스 코드 블록 여닫는 줄 — 앞 공백 3칸까지 + 같은 문자 3개 이상. 백틱은 같은 줄 뒤쪽에 백틱이 또 있으면 펜스가 아니라 인라인 코드다. */
  private static final Pattern FENCE = Pattern.compile("^ {0,3}(`{3,}(?=[^`]*$)|~{3,})");

  /**
   * 찾은 자리표시 한 곳.
   *
   * @param start 본문에서 시작 위치(포함)
   * @param end 끝 위치(제외)
   * @param alt 대괄호 안 설명
   * @param rawId 숫자 문자열 — Long 범위를 넘을 수 있어 해석은 호출자가 한다
   */
  public record Placeholder(int start, int end, String alt, String rawId) {

    /** 이 자리에 넣을 그림. 제목은 뺀다 — 웹 편집기는 주소 뒤에 제목이 붙은 그림을 읽지 못해 글자로 보여 준다. */
    public String asImage(String url) {
      return "![" + alt + "](" + url + ")";
    }
  }

  /**
   * 본문에서 코드 밖의 자리표시를 앞에서부터 찾는다. 없으면 빈 목록.
   *
   * <p>같은 줄의 대괄호 짝을 세어 설명의 시작을 정한다. 코드 안의 대괄호와 백슬래시로 막은 대괄호는 글자로 보아 세지 않는다.
   *
   * @throws IllegalArgumentException 자리표시를 안에 든 파일 링크({@code [![a](file:1)](file:2)}) — 둘 다 살릴 수
   *     없고, 바깥 것을 말없이 남기면 깨진 링크로 저장된다
   */
  public static List<Placeholder> find(String body) {
    if (body == null || !body.contains(MARKER)) return List.of();
    boolean[] code = codeMask(body);
    List<Placeholder> out = new ArrayList<>();
    Deque<Integer> opens = new ArrayDeque<>(); // 이 줄에서 아직 닫히지 않은 여는 대괄호
    Matcher m = TARGET.matcher(body);
    for (int i = 0; i < body.length(); i++) {
      char c = body.charAt(i);
      if (c == '\n') opens.clear();
      if (code[i]) continue;
      if (c == '\\' && i + 1 < body.length() && body.charAt(i + 1) != '\n') {
        i++; // 막힌 글자는 건너뛴다.
      } else if (c == '[') {
        opens.push(i);
      } else if (c == ']' && !opens.isEmpty()) {
        int open = opens.pop();
        if (!m.region(i, body.length()).lookingAt()) continue;
        String rawId = m.group(1) != null ? m.group(1) : m.group(2);
        if (!out.isEmpty() && out.getLast().start() >= open) throw nested(rawId);
        boolean image = open > 0 && body.charAt(open - 1) == '!' && !escaped(body, open - 1);
        out.add(
            new Placeholder(image ? open - 1 : open, m.end(), body.substring(open + 1, i), rawId));
        i = m.end() - 1;
      }
    }
    return out;
  }

  private static IllegalArgumentException nested(String rawId) {
    return new IllegalArgumentException(
        "본문의 file:" + rawId + " 은 넣을 수 없습니다 — 다른 파일 표기를 감싼 링크입니다. 바깥 링크를 빼고 따로 적어 주세요");
  }

  /** at 의 글자가 백슬래시로 막혔는지 — 바로 앞 백슬래시가 홀수 개. */
  private static boolean escaped(String body, int at) {
    int i = at;
    while (i > 0 && body.charAt(i - 1) == '\\') i--;
    return (at - i) % 2 == 1;
  }

  /**
   * 자리표시들의 파일 번호를 본문 순서대로(중복 없이) 모은다. Long 범위를 넘는 번호는 있을 수 없는 파일이라 unusable 이 만든 예외로 거절한다 — 문구는 쓰는
   * 도메인이 정한다.
   */
  public static Set<Long> fileIds(
      List<Placeholder> found, Function<String, ? extends RuntimeException> unusable) {
    Set<Long> ids = new LinkedHashSet<>();
    for (var p : found) {
      try {
        ids.add(Long.parseLong(p.rawId()));
      } catch (NumberFormatException e) {
        throw unusable.apply(p.rawId());
      }
    }
    return ids;
  }

  /** 본문의 자리표시 구간마다 replacement 가 돌려준 글로 갈아 끼운 본문을 만든다. found 는 같은 본문의 {@link #find} 결과다. */
  public static String replace(
      String body, List<Placeholder> found, Function<Placeholder, String> replacement) {
    StringBuilder out = new StringBuilder(body.length());
    int cursor = 0;
    for (var p : found) {
      out.append(body, cursor, p.start());
      out.append(replacement.apply(p));
      cursor = p.end();
    }
    out.append(body, cursor, body.length());
    return out.toString();
  }

  /** 본문 각 위치가 코드(펜스 블록·인라인 코드) 안인지 표시한다. */
  private static boolean[] codeMask(String body) {
    boolean[] code = new boolean[body.length()];
    char fenceChar = 0;
    int fenceLen = 0;
    int lineStart = 0;
    while (lineStart < body.length()) {
      int nl = body.indexOf('\n', lineStart);
      int lineEnd = nl < 0 ? body.length() : nl;
      String line = body.substring(lineStart, lineEnd);
      Matcher f = FENCE.matcher(line);
      if (fenceChar != 0) {
        // 펜스 안 — 닫는 펜스 줄까지 모두 코드. 닫는 펜스는 같은 문자·같거나 긴 길이이고 뒤에 공백만 온다.
        markRange(code, lineStart, lineEnd);
        if (f.find()
            && f.group(1).charAt(0) == fenceChar
            && f.group(1).length() >= fenceLen
            && line.substring(f.end()).isBlank()) {
          fenceChar = 0;
        }
      } else if (f.find()) {
        fenceChar = f.group(1).charAt(0);
        fenceLen = f.group(1).length();
        markRange(code, lineStart, lineEnd);
      } else {
        markInlineCode(code, line, lineStart);
      }
      lineStart = lineEnd + 1;
    }
    return code;
  }

  /** 한 줄 안의 인라인 코드 — 백틱 n개 묶음과 다음의 같은 길이 묶음 사이. 짝이 없는 백틱은 글자 그대로다. */
  private static void markInlineCode(boolean[] code, String line, int offset) {
    int i = 0;
    while (i < line.length()) {
      if (line.charAt(i) != '`') {
        i += line.charAt(i) == '\\' ? 2 : 1; // 백슬래시로 막은 백틱은 코드를 열지 않는다.
        continue;
      }
      int runEnd = runEnd(line, i);
      int len = runEnd - i;
      int close = findRun(line, runEnd, len);
      if (close < 0) {
        i = runEnd;
        continue;
      }
      markRange(code, offset + i, offset + close + len);
      i = close + len;
    }
  }

  /** from 부터 정확히 len 개의 백틱 묶음이 처음 나오는 위치, 없으면 -1. */
  private static int findRun(String line, int from, int len) {
    int i = from;
    while (i < line.length()) {
      if (line.charAt(i) != '`') {
        i++;
        continue;
      }
      int end = runEnd(line, i);
      if (end - i == len) return i;
      i = end;
    }
    return -1;
  }

  private static int runEnd(String line, int start) {
    int i = start;
    while (i < line.length() && line.charAt(i) == '`') i++;
    return i;
  }

  private static void markRange(boolean[] code, int from, int to) {
    for (int i = from; i < to && i < code.length; i++) code[i] = true;
  }
}
