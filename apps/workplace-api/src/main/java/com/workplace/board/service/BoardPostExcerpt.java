package com.workplace.board.service;

import com.workplace.board.repository.BoardPostRepository;
import com.workplace.global.util.ChatMarkdownText;
import com.workplace.global.util.MentionParser;
import com.workplace.global.util.Texts;
import java.util.ArrayDeque;
import java.util.ArrayList;
import java.util.Deque;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.regex.MatchResult;
import java.util.regex.Matcher;
import java.util.regex.Pattern;
import org.springframework.web.util.HtmlUtils;

/**
 * 글 목록(카드)의 요약·표지(WP-3168) — 본문 마크다운의 앞부분에서 평문 요약과 첫 그림 주소를 뽑는다. 목록은 본문 전체를 읽지 않으므로 잘린 입력을 전제로 한다:
 * 코드 블록(펜스) 안의 줄은 요약·표지에서 뺀다. 그림은 앞부분({@link BoardPostRepository#BODY_HEAD_LENGTH}) 안에 온전히 있는 것만
 * 표지가 된다.
 *
 * <p>통합 검색의 발췌({@link #around}, WP-3444)도 여기서 만든다 — 줄을 읽으며 코드 블록을 가르는 방식({@link #walk})을 요약과 함께 쓴다.
 */
final class BoardPostExcerpt {

  /** 요약 길이 상한(코드 포인트). */
  private static final int SUMMARY_LIMIT = 120;

  /** 검색 발췌에서 맞은 곳 앞에 남길 글자 수(코드 포인트) — 메시지 검색과 같다. */
  private static final int LEAD_LIMIT = 12;

  /** 이보다 긴 줄은 맞은 곳 둘레만 잘라 평문으로 바꾼다 — 아래 정규식들은 긴 줄에서 시간이 제곱으로 늘 수 있다. */
  private static final int LONG_LINE = 1_000;

  /** 긴 줄에서 맞은 곳 앞뒤로 남기는 길이(글자). */
  private static final int WINDOW = 300;

  /**
   * 검색 발췌가 본문 하나에서 평문으로 바꾸는 글자 수의 누적 상한(WP-3444). 원문에는 맞고 보이는 곳에는 안 맞는 줄이 이어지면 줄마다 평문 변환을 다시 하므로, 줄
   * 길이만 막아서는 1MB 본문 하나가 요청 스레드를 수십 초 붙든다. 검색 한 쪽은 이런 본문을 50개까지 처리할 수 있다.
   */
  private static final int PLAIN_BUDGET = 8_000;

  /** 잘린 끝이 주소 중간이 되지 않게 공백까지 더 넓히는 상한(글자). */
  private static final int WINDOW_STRETCH = 500;

  /*
   * 자바 정규식은 반복 그룹을 (소유 수량자여도) 한 번마다 재귀한다. 그래서 글자는 문자 클래스 반복으로 한꺼번에 먹고, 그룹 반복에는 모두 상한을 둔다 —
   * 본문 4000자 안의 어떤 입력에도 스택이 넘치지 않게.
   */

  /** 괄호 한 겹까지의 비지 않은 주소. */
  private static final String URL = "(?!\\))[^()\\s<>]*+(?:\\([^()\\s]*+\\)[^()\\s<>]*+){0,50}+";

  /** 대체 글·링크 글 — 대괄호 한 겹까지. 줄은 넘지 않는다(닫히지 않은 {@code ![} 글자가 뒤 요약을 지우지 않게). */
  private static final String ALT =
      "[^\\[\\]\\r\\n]*+(?:\\[[^\\[\\]\\r\\n]*+\\][^\\[\\]\\r\\n]*+){0,50}+";

  /** 잘린 끝의 주소 조각 — 짝 맞는 괄호와 닫히지 않은 마지막 괄호까지. */
  private static final String CUT_URL =
      "[^()\\n]*+(?:\\([^()\\n]*+\\)[^()\\n]*+){0,50}+(?:\\([^()\\n]*+)?+";

  private static final String TITLE = "(?:\\s++(?:\"[^\"]*+\"|'[^']*+'))?+\\s*+";

  /** 링크·그림의 주소 괄호(제목 포함). 그룹 1개=주소. */
  private static final String DEST = "\\(\\s*+<?(" + URL + ")>?" + TITLE + "\\)";

  /** 그림 문법. 그룹 1개=주소. */
  private static final String IMAGE = "!\\[" + ALT + "\\]" + DEST;

  /**
   * 왼쪽부터 먼저 맞는 것 — 인라인 코드(그 안의 그림 문법은 글자다) 또는 그림. 그림은 링크로 감싼 것({@code [![..](..)](..)})까지 통째로. 그룹:
   * 1=코드 백틱, 2=코드 내용, 3=감싼 그림 주소, 4=그림 주소.
   */
  private static final Pattern CODE_OR_IMAGE =
      Pattern.compile(
          "(?<![\\\\`])(`++)(.+?)(?<!`)\\1(?!`)"
              + "|(?<!\\\\)\\["
              + IMAGE
              + "\\]\\("
              + URL
              + TITLE
              + "\\)"
              + "|(?<!\\\\)"
              + IMAGE);

  /** 요약용 — 그림 문법에 더해 자동 링크 {@code <https://…>}(5=주소)까지 한 번에 왼쪽부터 본다. */
  private static final Pattern INLINE =
      Pattern.compile(CODE_OR_IMAGE.pattern() + "|(?<!\\\\)<((?:https?://|mailto:)[^<>\\s]*+)>");

  /** 링크(제목 붙은 것 포함). 1=글, 2=주소. */
  private static final Pattern LINK = Pattern.compile("(?<!\\\\)\\[(" + ALT + ")\\]" + DEST);

  /** 맨 주소 — 안의 밑줄을 강조로 보지 않게 지킨다. 끝의 문장 부호·강조 기호는 주소가 아니다. */
  private static final Pattern BARE_URL =
      Pattern.compile("https?://[^\\s<>]*[^\\s<>_*~)\\]\\\\.,]");

  /* 밑줄 강조 — 바깥이 글자·숫자면 강조가 아니다(snake_case). */
  private static final Pattern UNDERSCORE_BOLD =
      Pattern.compile("(?<![\\p{L}\\p{N}_\\\\])__(?=\\S)(.+?)(?<![\\s\\\\])__(?![\\p{L}\\p{N}_])");

  private static final Pattern UNDERSCORE_ITALIC =
      Pattern.compile(
          "(?<![\\p{L}\\p{N}_\\\\])_(?=[^\\s_])(.+?)(?<![\\s\\\\])_(?![\\p{L}\\p{N}_])");

  /** 펜스 여는 줄(컨테이너 표시를 벗긴 뒤). 1=펜스, 2=언어 이름. */
  private static final Pattern FENCE_OPEN = Pattern.compile("(`{3,}+|~{3,}+)(.*)");

  private static final Pattern FENCE_CLOSE = Pattern.compile("(`{3,}+|~{3,}+)[ \\t]*+");

  private static final Pattern LIST_MARKER = Pattern.compile("(?:[-*+]|\\d{1,9}+[.)])(?=[ \\t]|$)");

  /** 컨테이너 목록에서 인용을 뜻하는 값 — 0 이상은 목록 항목의 내용 들여쓰기다. */
  private static final int QUOTE = -1;

  /** 따라가는 컨테이너 중첩 상한. */
  private static final int MAX_DEPTH = 20;

  /** 글자가 없는 줄 — 구분선·표 구분 줄·제목 밑줄. */
  private static final Pattern RULE_LINE = Pattern.compile("^[ \\t|:*_=-]*+$");

  /** 줄머리의 인용·제목 표시. */
  private static final Pattern BLOCK_PREFIX =
      Pattern.compile("^[ \\t]*+(?:>[ \\t]*+){0,20}+(?:#{1,6}+(?:[ \\t]++|$))?+");

  /** 목록 표시 뒤 할 일 상자. 1=목록 표시. */
  private static final Pattern TASK_BOX =
      Pattern.compile("^([ \\t]*+(?:[-*+]|\\d{1,3}+[.)])[ \\t]++)\\[[ xX]\\](?=\\s|$)");

  /** 긴 줄에서 {@code ](} 자리마다 맞춰 보는 주소 괄호. */
  private static final Pattern LONG_DEST = Pattern.compile(DEST);

  /** 앞부분만 읽어 닫히지 않은 채 끝난 링크·그림. 링크로 감싼 그림에서 바깥 링크만 잘렸으면 온전한 안쪽 그림(1)은 남긴다(표지가 될 수 있다). */
  private static final Pattern CUT_LINK =
      Pattern.compile(
          "(?:\\[(!\\["
              + ALT
              + "\\]\\("
              + CUT_URL
              + "\\))(?:\\](?:\\("
              + CUT_URL
              + ")?+)?+"
              + "|\\[?+!\\[[^\\[\\]\\r\\n]*+(?:\\](?:\\("
              + CUT_URL
              + ")?+)?+"
              + "|\\[[^\\[\\]\\r\\n]*+\\]\\("
              + CUT_URL
              + ")$");

  private static final Pattern SPACES = Pattern.compile("[\\s\\u00A0]++");

  /** 화면이 그릴 수 있는 바깥 그림 주소. */
  private static final Pattern HTTPS_URL = Pattern.compile("https://.++");

  private BoardPostExcerpt() {}

  /** 요약(비면 빈 문자열)과 표지 그림 주소(없으면 null). */
  record Excerpt(String summary, String coverImageUrl) {}

  /** 목록이 읽은 본문 앞부분에서 요약·표지를 뽑는다. */
  static Excerpt of(long boardId, String head) {
    // DB 의 substring 은 코드 포인트 단위다 — 상한을 채웠으면 뒤가 잘린 것으로 본다.
    return of(
        boardId,
        head,
        head.codePointCount(0, head.length()) >= BoardPostRepository.BODY_HEAD_LENGTH);
  }

  /**
   * 본문 앞부분에서 요약·표지를 뽑는다. truncated 는 뒤가 잘린 본문인가. 표지는 화면이 그릴 수 있는 주소(이 게시판의 본문 그림·https)만 — 그 밖의 그림은
   * 건너뛰고 다음 그림을 본다.
   */
  static Excerpt of(long boardId, String head, boolean truncated) {
    String body = truncated ? CUT_LINK.matcher(head).replaceFirst("$1") : head;
    StringBuilder text = new StringBuilder();
    String[] cover = {null};
    walk(
        body,
        (line, start, code) -> {
          // 코드 블록은 요약·표지에 넣지 않는다.
          if (code) {
            return true;
          }
          if (cover[0] == null) {
            cover[0] = firstImage(line, boardId);
          }
          // 요약이 찼으면 표지만 더 찾는다.
          if (!exceedsLimit(text)) {
            String plain = plain(line).strip();
            if (!plain.isEmpty()) {
              text.append(plain).append(' ');
            }
          }
          // 표지를 찾았고 요약이 상한을 넘었으면 뒤는 결과를 바꾸지 않는다. 공백을 접으면 줄어들 수 있어 접은 길이로 확정한다.
          return !(cover[0] != null && exceedsLimit(text) && exceedsLimit(collapse(text)));
        });
    return new Excerpt(limit(collapse(text)), cover[0]);
  }

  /**
   * 검색 발췌 — 검색어가 글자로 보이는 첫 줄을 평문으로 바꿔, 맞은 곳 앞 {@value #LEAD_LIMIT}자부터 {@value #SUMMARY_LIMIT}자(코드
   * 포인트)를 돌려준다. 앞뒤를 자르면 「…」. 코드 블록 안의 줄은 글자 그대로 낸다. 링크 주소처럼 화면에 보이지 않는 곳에만 맞았으면 null. 평문으로 바꾼 글자가
   * {@value #PLAIN_BUDGET}자를 넘도록 보이는 일치를 못 찾아도 null 이다 — 뒤에 보이는 일치가 있어도 시간을 지키려고 발췌를 포기한다(글은 검색 결과에
   * 그대로 나온다).
   *
   * <p>대소문자는 원문 위에서 정규식으로 무시한다 — 소문자로 바꾼 문자열의 위치를 원문에 쓰면 길이가 바뀌는 글자('İ') 뒤에서 밀린다.
   */
  static String around(String body, String q) {
    if (body == null || q == null || q.isBlank()) {
      return null;
    }
    Pattern raw = literal(q.strip());
    Pattern shown = literal(collapse(q));
    String[] excerpt = {null};
    int[] spent = {0};
    walk(
        body,
        (source, start, code) -> {
          // 원문에 검색어가 없는 줄은 평문으로 바꿔 보지 않는다 — 1MB 본문도 빠르게 지나간다.
          if (!raw.matcher(source).find(start)) {
            return true;
          }
          // 긴 줄은 링크 주소를 걷어 낸 뒤 자른다 — 자른 자리가 링크 안이면 보이지 않는 주소 조각이 글자로 남는다.
          String line =
              !code && source.length() - start > LONG_LINE
                  ? withoutAddresses(source, start)
                  : source;
          Matcher hit = raw.matcher(line);
          // 긴 줄은 맞은 곳 둘레씩 본다 — 그 둘레에 보이는 일치가 없으면 같은 줄의 다음 일치로 넘어간다.
          int next = start;
          while (hit.find(next)) {
            int from = start;
            int to = line.length();
            if (to - from > LONG_LINE) {
              from = windowStart(line, from, hit.start() - WINDOW);
              to = windowEnd(line, hit.end() + WINDOW);
            }
            // 코드가 아닌 줄은 요약(of)처럼 목록·인용 표시까지 넘긴다 — plain 이 표시를 보고 할 일 상자를 지운다.
            String part = line.substring(!code && from == start ? 0 : from, to);
            // 코드 줄은 평문 변환(정규식)을 거치지 않아 시간이 길이에 비례하므로 예산에서 뺀다. 예산을 넘기면 그만 읽고 발췌 없이(null) 둔다.
            if (!code) {
              spent[0] += part.length();
              if (spent[0] > PLAIN_BUDGET) {
                return false;
              }
            }
            String text = collapse(code ? MentionParser.replace(part, id -> " ") : plain(part));
            Matcher seen = shown.matcher(text);
            if (seen.find()) {
              excerpt[0] =
                  Texts.excerptAt(
                      text,
                      seen.start(),
                      LEAD_LIMIT,
                      SUMMARY_LIMIT,
                      from > start,
                      to < line.length());
              return false;
            }
            if (to == line.length()) {
              return true;
            }
            // 이미 본 둘레의 끝에 걸친 일치도 놓치지 않게 검색어 길이만큼 겹친다.
            next = Math.max(hit.end(), to - (hit.end() - hit.start()));
          }
          return true;
        });
    return excerpt[0];
  }

  /** 대소문자를 무시하고 글자 그대로 찾는 정규식. */
  private static Pattern literal(String q) {
    return Pattern.compile(Pattern.quote(q), Pattern.CASE_INSENSITIVE | Pattern.UNICODE_CASE);
  }

  /** 아직 닫히지 않은 여는 대괄호. start 는 결과에서의 시작 위치(그림은 느낌표). */
  private record OpenBracket(int start, boolean image) {}

  /**
   * 긴 줄의 start 뒤에서 그림은 지우고 링크는 이름만 남긴다. 화면에 주소가 보이는 이름 없는 링크와 인라인 코드는 그대로 둔다. {@link #plain} 의 정규식을
   * 줄 전체에 돌리면 1MB 줄에서 수백 ms 가 걸려, 한 번 지나가며 {@code ](} 자리에서만 주소를 맞춰 본다. 되짚지 않도록 여는 대괄호는 스택에 쌓고, 지울
   * 대괄호는 NUL(DB 본문에 없는 글자)로 바꿔 두었다가 끝에 한꺼번에 지운다.
   */
  private static String withoutAddresses(String line, int start) {
    if (line.indexOf("](", start) < 0) {
      return line;
    }
    StringBuilder out = new StringBuilder(line.length()).append(line, 0, start);
    Matcher dest = LONG_DEST.matcher(line);
    Map<Integer, Integer> lastTicks = lastBackticksByLength(line);
    Deque<OpenBracket> brackets = new ArrayDeque<>();
    // 결과의 마지막 글자(공백 아님) 위치 — 여는 대괄호보다 뒤가 아니면 이름이 빈 링크다.
    int ink = -1;
    int p = start;
    while (p < line.length()) {
      char c = line.charAt(p);
      int end = p + 1;
      if (c == '\\') {
        // 이스케이프한 글자는 문법이 아니다.
        end = Math.min(p + 2, line.length());
      } else if (c == '`') {
        end = codeEnd(line, p, lastTicks);
      } else if (c == '[' || line.startsWith("![", p)) {
        boolean image = c == '!';
        brackets.push(new OpenBracket(out.length(), image));
        end = image ? p + 2 : end;
      } else if (c == ']' && !brackets.isEmpty()) {
        OpenBracket open = brackets.pop();
        if (dest.region(end, line.length()).lookingAt()) {
          end = dest.end();
          if (open.image()) {
            out.setLength(open.start());
            out.append(' ');
            // 그림만 감싼 링크는 주소가 화면에 나오지 않는다 — 지운 그림도 이름으로 친다.
            ink = open.start();
            p = end;
            continue;
          }
          if (ink > open.start()) {
            out.setCharAt(open.start(), '\0');
            p = end;
            continue;
          }
        }
      }
      out.append(line, p, end);
      if (!Character.isWhitespace(c)) {
        ink = out.length() - 1;
      }
      p = end;
    }
    return out.toString().replace("\0", "");
  }

  /** 백틱 묶음의 길이 → 그 길이의 마지막 묶음 위치. 닫는 짝이 없는 코드를 줄 끝까지 찾지 않게 한다. */
  private static Map<Integer, Integer> lastBackticksByLength(String line) {
    Map<Integer, Integer> last = new HashMap<>();
    for (int p = line.indexOf('`'); p >= 0; ) {
      int end = backticksEnd(line, p);
      last.put(end - p, p);
      p = line.indexOf('`', end);
    }
    return last;
  }

  /** p 의 백틱 묶음이 여는 인라인 코드의 끝 — 같은 길이의 묶음이 닫는다. 닫히지 않으면 묶음만 지난 위치. */
  private static int codeEnd(String line, int p, Map<Integer, Integer> lastTicks) {
    int open = backticksEnd(line, p);
    int length = open - p;
    if (lastTicks.getOrDefault(length, -1) <= p) {
      return open;
    }
    int q = line.indexOf('`', open);
    while (q >= 0) {
      int end = backticksEnd(line, q);
      if (end - q == length) {
        return end;
      }
      q = line.indexOf('`', end);
    }
    return open;
  }

  /** p 부터 이어지는 백틱의 끝 위치. */
  private static int backticksEnd(String line, int p) {
    while (p < line.length() && line.charAt(p) == '`') {
      p++;
    }
    return p;
  }

  /** 긴 줄에서 자를 시작 위치 — 공백까지 당기고, 서로게이트 쌍은 가르지 않는다. */
  private static int windowStart(String line, int min, int at) {
    int p = Math.max(min, at);
    int stop = Math.max(min, p - WINDOW_STRETCH);
    while (p > stop && !Character.isWhitespace(line.charAt(p - 1))) {
      p--;
    }
    return p > min && Character.isLowSurrogate(line.charAt(p)) ? p - 1 : p;
  }

  /** 긴 줄에서 자를 끝 위치 — {@link #windowStart} 와 같은 규칙. */
  private static int windowEnd(String line, int at) {
    int p = Math.min(line.length(), at);
    int stop = Math.min(line.length(), p + WINDOW_STRETCH);
    while (p < stop && !Character.isWhitespace(line.charAt(p))) {
      p++;
    }
    return p < line.length() && Character.isLowSurrogate(line.charAt(p)) ? p + 1 : p;
  }

  /** 펜스 줄을 뺀 본문 한 줄. start 는 인용·목록 표시를 지난 위치, code 는 코드 블록 안인가. false 를 돌려주면 그만 읽는다. */
  @FunctionalInterface
  private interface LineVisitor {
    boolean visit(String line, int start, boolean code);
  }

  /** 본문을 줄로 읽으며 코드 블록(펜스)을 가른다 — 요약과 검색 발췌가 함께 쓴다. */
  private static void walk(String body, LineVisitor visitor) {
    String fence = null;
    int fenceDepth = 0;
    List<Integer> containers = new ArrayList<>();
    for (String line : body.split("\\R")) {
      int p = matchContainers(line, containers);
      // 펜스를 담은 인용·목록이 끝나면 펜스도 끝난다 — 이 줄은 보통 줄로 본다.
      if (fence != null && containers.size() < fenceDepth) {
        fence = null;
      }
      if (fence == null) {
        p = openContainers(line, p, containers);
      }
      int q = spaceEnd(line, p);
      // 컨테이너 안에서 4칸 이상 들여 쓴 ``` 는 펜스가 아니다.
      boolean mayFence = width(line, p, q) <= 3;
      if (fence != null) {
        // 여는 펜스와 같은 글자로 그 길이 이상이어야 닫히고, 닫히지 않으면 끝까지 코드다.
        Matcher close = FENCE_CLOSE.matcher(line).region(q, line.length());
        if (mayFence && close.matches() && close.group(1).startsWith(fence)) {
          fence = null;
        } else if (!visitor.visit(line, p, true)) {
          return;
        }
        continue;
      }
      Matcher open = FENCE_OPEN.matcher(line).region(q, line.length());
      if (mayFence
          && open.matches()
          && !(open.group(1).startsWith("`") && open.group(2).contains("`"))) {
        fence = open.group(1);
        fenceDepth = containers.size();
        continue;
      }
      if (!visitor.visit(line, p, false)) {
        return;
      }
    }
  }

  /** 이 줄에서도 이어지는 컨테이너만 남기고, 그 표시·들여쓰기를 지난 위치를 돌려준다. */
  private static int matchContainers(String line, List<Integer> containers) {
    int p = 0;
    int matched = 0;
    for (int indent : containers) {
      int q = spaceEnd(line, p);
      if (indent == QUOTE) {
        if (q >= line.length() || line.charAt(q) != '>' || width(line, p, q) > 3) {
          break;
        }
        p = afterQuote(line, q);
      } else if (q < line.length()) {
        // 빈 줄은 목록 항목을 끝내지 않는다.
        if (width(line, p, q) < indent) {
          break;
        }
        for (int w = 0; w < indent; p++) {
          w += line.charAt(p) == '\t' ? 4 - w % 4 : 1;
        }
      }
      matched++;
    }
    containers.subList(matched, containers.size()).clear();
    return p;
  }

  /** p 뒤에서 새로 열리는 인용·목록 항목을 쌓고, 내용이 시작하는 위치를 돌려준다. */
  private static int openContainers(String line, int p, List<Integer> containers) {
    while (containers.size() < MAX_DEPTH) {
      int q = spaceEnd(line, p);
      if (q >= line.length() || width(line, p, q) > 3) {
        break;
      }
      if (line.charAt(q) == '>') {
        containers.add(QUOTE);
        p = afterQuote(line, q);
        continue;
      }
      Matcher marker = LIST_MARKER.matcher(line).region(q, line.length());
      if (!marker.lookingAt() || isThematicBreak(line, q)) {
        break;
      }
      int end = marker.end();
      int content = spaceEnd(line, end);
      int padding = width(line, end, content);
      // 표시 뒤가 비었거나 5칸 이상이면 내용은 표시 한 칸 뒤부터다.
      if (padding == 0 || padding > 4 || content == line.length()) {
        padding = 1;
        content = Math.min(end + 1, line.length());
      }
      containers.add(width(line, p, q) + (end - q) + padding);
      p = content;
    }
    return p;
  }

  /** 인용 표시와 뒤따르는 공백 한 칸을 지난 위치. */
  private static int afterQuote(String line, int marker) {
    int p = marker + 1;
    return p < line.length() && line.charAt(p) == ' ' ? p + 1 : p;
  }

  /** {@code - - -}·{@code * * *} 구분선은 목록 표시가 아니다. */
  private static boolean isThematicBreak(String line, int from) {
    char mark = line.charAt(from);
    if (mark != '-' && mark != '*') {
      return false;
    }
    int count = 0;
    for (int i = from; i < line.length(); i++) {
      char c = line.charAt(i);
      if (c == mark) {
        count++;
      } else if (c != ' ' && c != '\t') {
        return false;
      }
    }
    return count >= 3;
  }

  /** p 부터 이어지는 공백·탭의 끝 위치. */
  private static int spaceEnd(String line, int p) {
    while (p < line.length() && (line.charAt(p) == ' ' || line.charAt(p) == '\t')) {
      p++;
    }
    return p;
  }

  /** 공백·탭 구간의 칸 수(탭은 4칸 자리맞춤). */
  private static int width(String line, int from, int to) {
    int w = 0;
    for (int i = from; i < to; i++) {
      w += line.charAt(i) == '\t' ? 4 - w % 4 : 1;
    }
    return w;
  }

  /** 줄에서 화면이 그릴 수 있는 첫 그림 주소 — 코드 안의 그림 문법은 건너뛴다. 없으면 null. */
  private static String firstImage(String line, long boardId) {
    Matcher m = CODE_OR_IMAGE.matcher(line);
    while (m.find()) {
      String url = m.group(3) != null ? m.group(3) : m.group(4);
      if (url != null && isDrawable(url, boardId)) {
        return url;
      }
    }
    return null;
  }

  /** https 이거나 이 게시판의 본문 그림 주소인가. */
  private static boolean isDrawable(String url, long boardId) {
    if (HTTPS_URL.matcher(url).matches()) {
      return true;
    }
    Matcher image = BoardImageService.REF.matcher(url);
    return image.matches() && image.group(1).equals(String.valueOf(boardId));
  }

  /** 본문 한 줄 → 평문. 그림은 대체 글자까지 지우고, 멘션 토큰(id 뿐이다)은 지운다. */
  private static String plain(String line) {
    if (RULE_LINE.matcher(line).matches()) {
      return "";
    }
    String s = BLOCK_PREFIX.matcher(line).replaceFirst("");
    s = TASK_BOX.matcher(s).replaceFirst("$1");
    if (s.startsWith("|")) {
      s = s.replaceAll("(?<!\\\\)\\|", " ");
    }
    // 코드·자동 링크의 내용은 역슬래시 이스케이프해 두면 뒤 단계가 손대지 않고, toPlain 이 글자로 되돌린다.
    s = INLINE.matcher(s).replaceAll(m -> Matcher.quoteReplacement(inlineText(m)));
    s =
        LINK.matcher(s)
            .replaceAll(
                m ->
                    Matcher.quoteReplacement(
                        m.group(1).isBlank() ? escape(m.group(2)) : m.group(1)));
    // 맨 주소는 밑줄만 지킨다 — 다른 기호까지 지키면 주소를 감싼 강조가 남는다.
    s =
        BARE_URL
            .matcher(s)
            .replaceAll(m -> Matcher.quoteReplacement(m.group().replaceAll("(?<!\\\\)_", "\\\\_")));
    s = UNDERSCORE_BOLD.matcher(s).replaceAll("$1");
    s = UNDERSCORE_ITALIC.matcher(s).replaceAll("$1");
    s = MentionParser.replace(s, id -> " ");
    return HtmlUtils.htmlUnescape(ChatMarkdownText.toPlain(s));
  }

  /** 코드는 내용만, 자동 링크는 주소만 남기고, 그림은 지운다. */
  private static String inlineText(MatchResult m) {
    if (m.group(1) != null) {
      String code = m.group(2);
      // 백틱을 품으려고 양끝에 둔 공백 한 칸씩은 내용이 아니다.
      if (code.length() > 2 && code.startsWith(" ") && code.endsWith(" ")) {
        code = code.substring(1, code.length() - 1);
      }
      return escape(code);
    }
    return m.group(5) != null ? escape(m.group(5)) : " ";
  }

  /** ASCII 문장 부호를 모두 역슬래시 이스케이프한다. */
  private static String escape(String s) {
    StringBuilder sb = new StringBuilder(s.length() * 2);
    for (int i = 0; i < s.length(); i++) {
      char c = s.charAt(i);
      if (c > ' ' && c < 127 && !Character.isLetterOrDigit(c)) {
        sb.append('\\');
      }
      sb.append(c);
    }
    return sb.toString();
  }

  /** 이어진 공백을 한 칸으로 접고 앞뒤를 뗀다. */
  private static String collapse(CharSequence s) {
    return SPACES.matcher(s).replaceAll(" ").strip();
  }

  /** 요약 상한(코드 포인트)을 넘었는가. */
  private static boolean exceedsLimit(CharSequence s) {
    return Character.codePointCount(s, 0, s.length()) > SUMMARY_LIMIT;
  }

  /** 요약을 상한(코드 포인트)에서 자른다. */
  private static String limit(String s) {
    return Texts.headCodePoints(s, SUMMARY_LIMIT).strip();
  }
}
