package com.workplace.board.service;

import com.workplace.board.repository.BoardPostRepository;
import com.workplace.global.util.ChatMarkdownText;
import com.workplace.global.util.MentionParser;
import com.workplace.global.util.Texts;
import java.util.ArrayList;
import java.util.List;
import java.util.regex.MatchResult;
import java.util.regex.Matcher;
import java.util.regex.Pattern;
import org.springframework.web.util.HtmlUtils;

/**
 * 글 목록(카드)의 요약·표지(WP-3168) — 본문 마크다운의 앞부분에서 평문 요약과 첫 그림 주소를 뽑는다. 목록은 본문 전체를 읽지 않으므로 잘린 입력을 전제로 한다:
 * 그림은 앞부분({@link BoardPostRepository#BODY_HEAD_LENGTH}) 안에 온전히 있는 것만 표지가 된다.
 */
final class BoardPostExcerpt {

  /** 요약 길이 상한(코드 포인트). */
  private static final int SUMMARY_LIMIT = 120;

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
    String cover = null;
    String fence = null;
    int fenceDepth = 0;
    List<Integer> containers = new ArrayList<>();
    for (String line : body.split("\\R")) {
      // 표지를 찾았고 요약이 상한을 넘었으면 뒤는 결과를 바꾸지 않는다. 공백을 접으면 줄어들 수 있어 접은 길이로 확정한다.
      if (cover != null && exceedsLimit(text) && exceedsLimit(collapse(text))) {
        break;
      }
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
        // 여는 펜스와 같은 글자로 그 길이 이상이어야 닫힌다. 닫히지 않으면 끝까지 코드다.
        Matcher close = FENCE_CLOSE.matcher(line).region(q, line.length());
        if (mayFence && close.matches() && close.group(1).startsWith(fence)) {
          fence = null;
        } else {
          text.append(line, p, line.length()).append(' ');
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
      if (cover == null) {
        cover = firstImage(line, boardId);
      }
      // 요약이 찼으면 표지만 더 찾는다.
      if (!exceedsLimit(text)) {
        String plain = plain(line).strip();
        if (!plain.isEmpty()) {
          text.append(plain).append(' ');
        }
      }
    }
    return new Excerpt(limit(collapse(text)), cover);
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
