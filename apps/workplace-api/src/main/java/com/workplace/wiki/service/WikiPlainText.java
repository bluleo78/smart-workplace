package com.workplace.wiki.service;

import com.workplace.global.util.ChatMarkdownText;
import java.text.Normalizer;
import java.util.ArrayList;
import java.util.List;
import java.util.function.UnaryOperator;
import java.util.regex.Matcher;
import java.util.regex.Pattern;
import org.springframework.web.util.HtmlUtils;

/**
 * 노트 본문(마크다운 + HTML 혼합) → 사람이 읽는 글자만 남긴 평문(WP-1243). 검색 색인({@code wiki_page.search_text})·AI 요약
 * 입력·링크 미리보기가 모두 이 한 곳을 쓴다 — 쓰는 곳마다 따로 지우면 어떤 곳은 태그·CSS 가 남고 어떤 곳은 글자가 빠진다.
 *
 * <p>WP-1240·1242 뒤로 본문에는 마크다운 말고도 다음이 들어 있다. 글자로 보이지 않는 것은 지우고, 글자는 남긴다.
 *
 * <ul>
 *   <li>페이지 스타일 {@code <style data-wp-style>…</style>} — CSS 째 지운다(태그만 지우면 {@code .card{…}} 가 남는다).
 *       닫는 태그가 없으면(앞부분만 잘라 읽은 본문) 끝까지 지운다.
 *   <li>HTML 블록 {@code ```html-embed} 펜스 — 격리 iframe 에서 도는 HTML 문서 소스라 소스는 빼고(태그·CSS·스크립트 글자가 검색에
 *       걸리지 않게) 그 자리에 블록의 보이는 글자({@link WikiHtmlText})를 끼운다(WP-2632 — 지우기만 하면 HTML 블록만 있는 노트가
 *       요약·검색에서 통째로 빠진다). 검색은 평문만, 요약은 {@code [HTML 블록 시작]}·구조 보존 글자·{@code [HTML 블록 끝]}. 닫는 펜스가
 *       없으면(앞부분만 읽은 본문) HTML 블록이 아니어서 끝까지 지운다.
 *   <li>스타일 컨테이너 {@code <div class style>}·{@code <span>} 등 HTML 태그 — 태그만 지우고 안의 글자는 남긴다.
 *   <li>그 밖의 코드 블록 — 지금까지 검색이 본문 원문으로 코드 글자도 찾았으므로 펜스 줄만 빼고 내용은 남긴다.
 *   <li>마크다운 표기(제목·인용·표·구분선·할 일 상자·강조·링크) — 링크 미리보기({@link WikiPreviewText})가 하던 대로 지운다. 요약은 제목
 *       단계·목록 깊이(WP-2499)와 할 일 상태({@code [ ]}·{@code [x]}, WP-2632)를 남긴다.
 *   <li>이미지 — 대체 글자를 남긴다(WP-2632). 검색은 대체 글자만(없으면 없음), 요약은 {@code [이미지: 대체 글자]}·{@code [이미지]}.
 *   <li>멘션 토큰 {@code <@id>}·{@code <#종류:id>}(칩 HTML·이스케이프 형태 포함) — 숫자 id 일 뿐 읽을 글자가 아니라 지운다(이름은
 *       화면에서 하이드레이션된다).
 * </ul>
 *
 * <p>공백은 접는다 — {@link #fromMarkdown} 은 한 줄로(검색·미리보기: 줄을 건너는 구절도 찾게), {@link
 * #fromMarkdownKeepingLines} 는 줄 구조를 남긴다(AI 요약: 문단 경계가 요약 품질에 도움이 된다).
 */
public final class WikiPlainText {

  /** 이미지 {@code ![대체 글자](주소)}(1=대체 글자). */
  private static final Pattern IMAGE = Pattern.compile("!\\[([^\\]\\n]*)\\]\\([^)\\n]*\\)");

  private static final Pattern HEADING = Pattern.compile("(?m)^\\s{0,3}#{1,6}\\s+");

  /** 인용 표시 — 앞 공백 3칸까지(1=앞 공백). */
  private static final Pattern QUOTE = Pattern.compile("(?m)^(\\s{0,3})>\\s?");

  private static final Pattern RULE = Pattern.compile("(?m)^\\s{0,3}([-*_])(\\s*\\1){2,}\\s*$");
  private static final Pattern TABLE_DIVIDER =
      Pattern.compile("(?m)^\\s*\\|?\\s*:?-{3,}:?\\s*(\\|\\s*:?-{3,}:?\\s*)*\\|?\\s*$");

  /**
   * 할 일 상자 — 상자 뒤는 같은 줄의 공백({@code [ \t]+})이거나 줄 끝이다. {@code \s+} 로 두면 빈 할 일({@code - [ ]})의 줄바꿈까지
   * 먹어 다음 항목과 {@code - - next} 로 붙는다. 표시 앞뒤 공백도 같은 줄 안으로만 본다(표시 뒤 줄바꿈을 건너 다음 줄의 {@code [x]} 를 상자로
   * 읽지 않게). 1=목록 표시와 뒤 공백, 2=상자 안 글자(공백·x·X).
   */
  private static final Pattern TASK_BOX =
      Pattern.compile("(?m)^([ \\t]*(?:[-*+]|\\d{1,3}[.)])[ \\t]+)\\[([ xX])\\](?:[ \\t]+|$)");

  /**
   * 글자로 보이지 않는 HTML 블록 — 스타일(WP-1240 페이지 스타일)·스크립트는 내용째 지운다. 본문이 잘려 닫는 태그가 없으면 끝까지 지운다(여러 줄·대소문자
   * 무시). 여는 태그 속성은 {@code <} 를 건너지 않는다 — 닫는 {@code >} 없는 {@code <style} 이 이어진 본문에서 시작점마다 끝까지 훑지
   * 않게(본문이 100만 자까지라 입력 길이에 선형이어야 한다).
   */
  private static final Pattern INVISIBLE_BLOCK =
      Pattern.compile("(?is)<(style|script)\\b[^<>]*>.*?(?:</\\1\\s*>|\\z)");

  /** HTML 주석 — 닫히지 않았으면 끝까지(브라우저도 그렇게 삼킨다). */
  private static final Pattern HTML_COMMENT = Pattern.compile("(?s)<!--.*?(?:-->|\\z)");

  /** HTML 태그 — 한 줄 안에서만, 태그 이름 바로 뒤가 공백·/·> 일 때만(본문의 {@code a<b}·{@code x > y} 비교식을 지우지 않게). */
  private static final Pattern HTML_TAG =
      Pattern.compile("</?[A-Za-z][A-Za-z0-9-]*(?:\\s[^<>\\n]*)?/?>");

  /**
   * {@link ChatMarkdownText} 가 펜스로 보지 못하고 남긴 펜스 줄 — 백틱 4개 이상·물결 펜스(바깥 펜스가 안쪽 백틱보다 길어진 코드 블록). 펜스
   * 표시만 있는 줄이라 글자가 아니다.
   */
  private static final Pattern LEFTOVER_FENCE =
      Pattern.compile("(?m)^[ \\t]*(?:`{3,}|~{3,})[^`\\n]*$");

  /**
   * 코드(펜스 코드 블록·인라인 코드) 속 {@code <} 를 잠시 바꿔 둘 글자(사용자 영역). 코드 예시의 {@code `<style>`}·{@code <!--} 가
   * 아래 HTML 규칙에 걸리면 닫는 태그가 없어 문서 끝까지 지워지고, 코드 속 태그 글자도 사라진다 — 코드 글자는 그대로 남긴다. HTML 규칙 뒤에 되돌린다.
   */
  private static final char CODE_LT = '\uE03C';

  /** 펜스 코드 블록 여는 줄 — 앞 공백·목록·인용 표시 뒤 백틱·물결 3개 이상(1=펜스). */
  private static final Pattern CODE_FENCE_OPEN =
      Pattern.compile("^[ \\t]*(?:(?:[>*+-]|\\d{1,9}[.)])[ \\t]*)*(`{3,}|~{3,})");

  /** 펜스 닫는 줄 앞의 들여쓰기·인용 표시. */
  private static final Pattern CODE_FENCE_CLOSE_PREFIX = Pattern.compile("^[ \\t]*(?:>[ \\t]*)*");

  /** 인라인 코드 — 한 줄 안에서 같은 수의 백틱으로 닫히는 구간. */
  private static final Pattern INLINE_CODE = Pattern.compile("(?<!`)(`+)(?!`)(.+?)(?<!`)\\1(?!`)");

  private static final Pattern SPACES = Pattern.compile("\\s+");

  /** 줄 안 공백(줄바꿈 제외) — 줄 구조를 남기는 변환에서 접는다. */
  private static final Pattern INLINE_SPACES = Pattern.compile("[ \\t\\x0B\\f\\r\\u00A0]+");

  /** 빈 줄 — 공백만 남은 줄과 연속 줄바꿈을 한 줄바꿈으로 접는다. */
  private static final Pattern BLANK_LINES = Pattern.compile("\\n(?:[ ]*\\n)+");

  /**
   * 줄 구조를 남기는 변환의 자리표시(사용자 영역). {@link ChatMarkdownText} 가 쓰는 U+E021–E07E 와 {@link
   * #CODE_LT}(U+E03C) 와 겹치지 않는 구간 — 목록·제목 표시는 {@code ChatMarkdownText}·공백 접기가 지우거나 뭉개기 전에 이 글자로 바꿔
   * 두고 마지막에 되돌린다.
   */
  private static final char LIST_MARK = '\uE0B0';

  private static final char HEADING_MARK = '\uE0B1';

  /**
   * 들여쓴 제목(1~3칸)의 자리표시 — 항목 안에 남을 수 있는 제목이다. {@link #markHeadings} 가 달고 글자 앞에 들여쓰기 칸 수만큼 공백을 임시로 실어
   * 두면, {@link #markListItems} 가 항목 소속 열(들여쓰기+2)과 견줘 목록에 남으면 이 표시 그대로(공백은 뗀다), 목록을 끝내면 {@link
   * #HEADING_MARK} 로 바꾼다. 목록에 남은 제목의 소속 깊이는 늘 1 이다(남는 건 들여쓰기 1~3칸이라 최상위 항목의 소속 열에만 닿는다) — 복원은 공백
   * 2칸(깊이 1 이어지는 줄과 같은 들여쓰기) + {@code "#"×단계 + " "}, 빈 항목 하위 올리기는 깊이 1 이어지는 줄처럼 다룬다.
   */
  private static final char NESTED_HEADING_MARK = '\uE0B3';

  /** 목록에 남은 들여쓴 제목의 소속 깊이 — 늘 1 이다({@link #NESTED_HEADING_MARK} 참고). 빈 항목 하위 올리기와 복원이 같은 값을 쓴다. */
  private static final int NESTED_HEADING_DEPTH = 1;

  /**
   * 목록 항목에 딸린 이어지는 줄(느슨한 목록의 문단·하드 브레이크)의 자리표시. 뒤 글자가 소속 항목의 깊이 — 공백 접기가 줄 앞 공백을 지우므로 들여쓰기를 이 글자로
   * 실어 나르고 마지막에 {@code " "×깊이} 로 되돌린다(모델이 최상위 항목으로 오독하지 않게).
   */
  private static final char CONT_MARK = '\uE0B2';

  /** 깊이·단계를 나르는 글자의 기준점(기준 + 값). 깊이는 {@link #MAX_DEPTH} 로 막는다. */
  private static final char LEVEL_BASE = '\uE0C0';

  private static final int MAX_DEPTH = 30;

  /** 엔티티가 풀려 만들 수 있는 줄 끝 글자(LF·CR·NEL·LS·PS) — 표시를 단 뒤라 줄로 남으면 가짜 최상위 줄이 된다. */
  private static final Pattern LINE_TERMINATORS = Pattern.compile("[\\n\\r\\u0085\\u2028\\u2029]");

  /**
   * 유니코드 줄 구분 글자(NEL·LS·PS) — 날것으로 있으면 줄로 갈리므로 공백으로 바꾼다. LF·CR 까지 담은 {@link #LINE_TERMINATORS} 와
   * 쓰임이 달라 따로 둔다.
   */
  private static final Pattern UNICODE_LINE_SEPARATORS = Pattern.compile("[\\u0085\\u2028\\u2029]");

  /** 복원할 들여쓰기 단계 상한 — 이보다 깊은 항목은 6단계로 그린다(깊은 개요가 입력 상한을 먹지 않게). */
  private static final int MAX_INDENT_DEPTH = 6;

  /**
   * 자리표시 구간의 끝 글자 — 구간은 {@link #LIST_MARK}(U+E0B0)부터 여기(U+E0DF)까지, 깊이 글자({@link #LEVEL_BASE}+값)를
   * 포함한다.
   */
  private static final char MARK_RANGE_END = '\uE0DF';

  /** 자리표시 구간(U+E0B0–E0DF) 글자 — 본문에 섞여 있으면 가짜 표시가 되므로 표시를 달기 전에 지운다. */
  private static final Pattern MARK_RANGE_CHARS =
      Pattern.compile("[" + LIST_MARK + "-" + MARK_RANGE_END + "]");

  /**
   * 끼움 자리표시(사용자 영역, WP-2632) — HTML 블록·이미지 자리에 {@code INSERT_OPEN + 번호 + INSERT_CLOSE} 를 두고, 뒤
   * 규칙(마크다운·태그·엔티티·목록 처리)을 모두 지난 맨 끝에 번호의 글자로 바꾼다. 뽑은 글자의 {@code * # | &} 가 뒤 규칙에 걸려 지워지거나 구조를 깨지
   * 않게. {@link ChatMarkdownText}(U+E021–E07E)·{@link #CODE_LT}(U+E03C)·줄 머리 표시 구간(U+E0B0–E0DF)과 겹치지
   * 않는 U+E0E0–E0EF 를 쓴다.
   */
  private static final char INSERT_OPEN = '\uE0E0';

  private static final char INSERT_CLOSE = '\uE0E1';

  /** 요약 경로의 할 일 상자 자리표시 — 남은 일. 항목 글자 앞에 두어 목록 처리·공백 접기를 지나게 하고 맨 끝에 {@code "[ ] "} 로 되돌린다. */
  private static final char TASK_OPEN_MARK = '\uE0E2';

  /** 요약 경로의 할 일 상자 자리표시 — 끝낸 일({@code [x]}·{@code [X]}). 맨 끝에 {@code "[x] "} 로 되돌린다. */
  private static final char TASK_DONE_MARK = '\uE0E3';

  /** 끼움 자리표시 구간의 끝 글자 — 구간은 {@link #INSERT_OPEN}(U+E0E0)부터 여기(U+E0EF)까지. */
  private static final char INSERT_RANGE_END = '\uE0EF';

  /** 끼움 자리표시 구간 글자 — 본문(원문·엔티티)에 섞여 있으면 가짜 끼움이 되므로 지운다. */
  private static final Pattern INSERT_RANGE_CHARS =
      Pattern.compile("[" + INSERT_OPEN + "-" + INSERT_RANGE_END + "]");

  /**
   * 줄 머리 표시 구간(U+E0B0–E0DF)과 끼움 구간(U+E0E0–E0EF)을 한 번에 — 둘이 붙어 있어 한 패턴으로 지운다(엔티티가 풀려 생긴 가짜 표시를 지울 때
   * 두 번 훑지 않게).
   */
  private static final Pattern ALL_PLACEHOLDER_CHARS =
      Pattern.compile("[" + LIST_MARK + "-" + INSERT_RANGE_END + "]");

  /** 우리가 단 끼움·할 일 자리표시(1=끼움 번호). 할 일 표시 뒤 공백 하나는 함께 먹는다 — 되돌린 {@code "[x] "} 가 공백을 붙이므로 겹치지 않게. */
  private static final Pattern INSERT_TOKEN =
      Pattern.compile(
          INSERT_OPEN
              + "(\\d{1,9})"
              + INSERT_CLOSE
              + "|["
              + TASK_OPEN_MARK
              + TASK_DONE_MARK
              + "] ?");

  /** 요약 입력의 HTML 블록 시작·끝 표시(WP-2632) — 요약 프롬프트가 이 뜻을 안다. */
  private static final String EMBED_START = "[HTML 블록 시작]";

  private static final String EMBED_END = "[HTML 블록 끝]";

  /** 되돌린 끼움 글자 줄 앞에서 들여쓰기로 이어 쓸 접두 — 공백과 목록 표시({@code "- "})뿐인 줄 머리. */
  private static final Pattern INDENT_PREFIX = Pattern.compile("[ ]*(?:- )?");

  /** ATX 제목의 닫는 # 열(예: {@code ## 일정 ##}) — 앞에 공백이 있는 뒤쪽 # 만(C# 은 남긴다). */
  private static final Pattern ATX_CLOSING = Pattern.compile("[ \\t]+#+[ \\t]*$");

  /** 제목 줄 — 앞 공백 3칸까지, # 1~6개, 공백, 글자(1=들여쓰기, 2=#, 3=글자). */
  private static final Pattern HEADING_LINE = Pattern.compile("^( {0,3})(#{1,6})[ \\t]+(.*)$");

  /**
   * 목록 줄 — 들여쓰기, 표시({@code - * +}·{@code 1.}·{@code 1)}) + 뒤 공백(또는 줄 끝: 글자 없는 {@code -} 도 항목),
   * 글자(1=들여쓰기, 2=표시+공백, 3=글자).
   */
  /** 목록 표시 한 개 — {@code - * +}·{@code 1.}·{@code 1)}(번호는 세 자리까지). 목록 줄과 펜스 앞 표지 판정이 함께 쓴다. */
  private static final String LIST_MARKER_UNIT = "(?:[-*+]|\\d{1,3}[.)])";

  private static final Pattern LIST_LINE =
      Pattern.compile("^([ \\t]*)(" + LIST_MARKER_UNIT + "(?:[ \\t]+|$))(.*)$");

  /**
   * 펜스 줄 머리의 목록 표지(앞 공백 + {@code - }·{@code 1. }; 할 일 상자 뒤 펜스는 공유 스캐너가 HTML 블록으로 보지 않는다) — 인용 안이거나
   * 표지가 없으면 빈 글자.
   */
  private static final Pattern FENCE_LIST_MARKER =
      Pattern.compile("^([ ]*)(?:" + LIST_MARKER_UNIT + "[ ]+)+(?=```|~~~)");

  /**
   * 항목의 소속 열 = 들여쓰기 너비 + 이 값. 줄(항목·문단·들여쓴 제목)의 열이 소속 열 이상이면 그 항목 안이다.
   *
   * <p>항목과 문단이 같은 기준을 쓴다 — 표시 뒤 공백 수·번호 자릿수에 따라 내용 열이 달라져 같은 들여쓰기가 항목이면 하위, 문단이면 목록 밖으로 갈리던 불일치를
   * 없앤다. CommonMark 는 번호 목록({@code 1. }, 내용 열 3) 아래 2칸 들여쓴 항목을 하위로 보지 않지만, 노트 편집기는 2칸 들여쓰기를 하위로
   * 만들므로 의도적으로 하위로 본다.
   */
  private static final int MEMBER_COLUMN_GAP = 2;

  /** 항목(들여쓰기 너비 {@code indent})의 소속 열 — 소속 규칙을 한곳에 둔다. */
  private static int memberColumn(int indent) {
    return indent + MEMBER_COLUMN_GAP;
  }

  /**
   * 줄 안의 "빈 글자" — {@link Character#isWhitespace}(전각 공백 등 포함)와 같은 정의, 줄바꿈 제외. 빈 항목 판정이 한 정의만 쓰게 한곳에
   * 둔다.
   */
  private static final String BLANK = "[\\p{javaWhitespace}&&[^\\n]]*";

  /** 자리표시만 남고 글자가 없는 줄 — 빈 목록 항목·빈 제목(예: 태그만 있던 항목)은 정보가 없어 지운다. */
  private static final Pattern EMPTY_MARK_LINE =
      Pattern.compile(
          "(?m)^["
              + LIST_MARK
              + HEADING_MARK
              + NESTED_HEADING_MARK
              + CONT_MARK
              + "]."
              + BLANK
              + "(?:\\n|\\z)");

  /**
   * 글자 없는 목록 항목 표시줄 + (글자 없는 이어지는 줄들) + 글자 있는 첫 이어지는 줄의 표시(1=항목 표시와 깊이 — 이어지는 줄의 표시는 버린다). 이어지는 줄들의
   * 깊이 글자는 빈 항목의 깊이와 같아야 한다(역참조) — 더 얕은 깊이의 줄은 윗 항목에 딸린 줄이라 빈 항목의 내용이 아니다(WP-2502). 빈 이어지는 줄이 연달아
   * 와도 한 번에 삼켜 첫 글자 줄이 항목 줄이 된다.
   */
  private static final Pattern EMPTY_ITEM_THEN_CONTINUATION =
      Pattern.compile(
          "(?m)^(" + LIST_MARK + "(.))" + BLANK + "\\n(?:" + CONT_MARK + "\\2" + BLANK + "\\n)*"
              + CONT_MARK + "\\2");

  /** 줄바꿈 양옆의 공백 하나 — 줄 안 공백을 하나로 접은 뒤라 양옆에 많아야 하나씩이다. */
  private static final Pattern SPACE_AROUND_NEWLINE = Pattern.compile(" ?\\n ?");

  /** 펜스 순회에서 줄의 자리 — 펜스 밖 글자 줄, 펜스 여는 줄, 펜스 닫는 줄, 펜스 안 코드 줄. */
  private enum LinePlace {
    TEXT,
    FENCE_OPEN,
    FENCE_CLOSE,
    CODE
  }

  /** 줄 하나를 자리에 따라 바꾸는 함수 — {@link #mapLinesByFence} 가 줄마다 부른다. */
  @FunctionalInterface
  private interface FenceLineMapper {
    String map(String line, LinePlace place);
  }

  private WikiPlainText() {}

  /** 본문 → 한 줄 평문(공백 하나로 접음). null·빈 본문은 빈 문자열. 검색 색인과 링크 미리보기용. */
  public static String fromMarkdown(String markdown) {
    List<String> inserts = new ArrayList<>();
    String s = strip(markdown, false, inserts);
    // HTML 블록 글자·이미지 대체 글자는 공백 접기 전에 끼운다 — 블록의 여러 줄도 한 줄로 접히게.
    return SPACES.matcher(restoreInserts(s, inserts, false)).replaceAll(" ").strip();
  }

  /**
   * 본문 → 줄 구조를 남긴 평문(줄 안 공백은 하나로, 빈 줄은 접음). null·빈 본문은 빈 문자열. AI 요약 입력용.
   *
   * <p>목록 깊이와 제목 단계는 남긴다(WP-2499) — 깊이를 지우면 요약이 중첩 목록의 상하 관계를 잘못 읽는다. 목록 줄은 {@code " ".repeat(깊이-1)
   * + "- " + 글자}, 제목 줄은 {@code "#".repeat(단계) + " " + 글자}. 결과는 NFC 로 정규화한다(맥에서 붙여넣은 NFD 한글이 토큰을
   * 낭비하고 요약을 흐리지 않게).
   */
  public static String fromMarkdownKeepingLines(String markdown) {
    List<String> inserts = new ArrayList<>();
    String s = INLINE_SPACES.matcher(strip(markdown, true, inserts)).replaceAll(" ");
    s = SPACE_AROUND_NEWLINE.matcher(s).replaceAll("\n");
    s = BLANK_LINES.matcher(s).replaceAll("\n");
    // 항목 표시줄이 글자 없이 비었는데(태그만 있던 항목) 바로 뒤에 이어지는 줄이 있으면 그 줄이 항목의 내용이다 — 항목 줄로 합친다.
    // 안 합치면 표시줄만 지워져 이어지는 줄이 윗 항목에 딸린 것으로 읽힌다. 사이의 빈 이어지는 줄은 패턴이 한 번에 삼킨다(반복 없이 입력 길이에 선형).
    s = EMPTY_ITEM_THEN_CONTINUATION.matcher(s).replaceAll("$1");
    s = liftChildrenOfEmptyItems(s);
    s = EMPTY_MARK_LINE.matcher(s).replaceAll("");
    // HTML 블록·이미지·할 일 상태는 맨 끝에 끼운다(WP-2632) — 끼울 글자는 만들 때 이미 NFC 로 맞춰 두었다.
    return restoreInserts(
        Normalizer.normalize(restoreMarks(s).strip(), Normalizer.Form.NFC), inserts, true);
  }

  /**
   * 표기·태그를 지운 글자(공백은 아직 접지 않는다). {@code keepMarks} 면 목록 깊이·제목 단계·할 일 상태를 자리표시 글자로 남긴다(공백 접기를 지나도록).
   * 아니면 모두 지운다. HTML 블록·이미지 자리에는 끼움 자리표시를 두고 끼울 글자를 {@code inserts} 에 차례로 담는다(WP-2632 — 호출부가 {@link
   * #restoreInserts} 로 되돌린다).
   */
  private static String strip(String markdown, boolean keepMarks, List<String> inserts) {
    if (markdown == null || markdown.isBlank()) {
      return "";
    }
    // ⓪ 본문에 섞인 끼움 자리표시 구간 글자는 두 경로 모두 지운다 — 우리가 둔 자리표시만 끼움 단계에 닿게(가짜 HTML 블록 글자가 끼워지지 않게).
    markdown = INSERT_RANGE_CHARS.matcher(markdown).replaceAll("");
    // ⓪ 본문에 섞인 자리표시 구간 글자는 지운다 — 우리가 단 표시만 복원 단계에 닿게. 줄 구분 글자(NEL·LS·PS)도 공백으로 — 줄로 갈리면 가짜 최상위 줄이
    // 된다(요약 경로만). 홀로 쓰인 CR(옛 맥 줄 끝)은 줄바꿈으로 — 자바 정규식이 CR 을 줄 끝으로 봐 목록·제목 줄 판정이 어긋나지 않게.
    if (keepMarks) {
      markdown = markdown.replace("\r\n", "\n").replace('\r', '\n');
      markdown = UNICODE_LINE_SEPARATORS.matcher(markdown).replaceAll(" ");
      markdown = MARK_RANGE_CHARS.matcher(markdown).replaceAll("");
    }
    // ① HTML 블록 펜스를 가장 먼저 자리표시로 바꾼다 — 소스 안의 <style>·# 주석·> 가 아래 규칙에 걸려 펜스 밖 글자까지 먹지 않게.
    String s = dropHtmlEmbeds(markdown.replace("\r\n", "\n"), keepMarks, inserts);
    // ①' 코드 속 꺾쇠는 숨긴다 — 코드 예시의 <style>·<!-- 가 아래 규칙에서 문서 끝까지 지우지 않게(⑤ 뒤에 되돌린다).
    s = protectCode(s);
    // ② 스타일·스크립트·주석은 내용째 — CSS 의 # · > · | 가 제목·인용·표 규칙에 걸리지 않게 다른 표기 정리보다 먼저.
    s = INVISIBLE_BLOCK.matcher(s).replaceAll(" ");
    s = HTML_COMMENT.matcher(s).replaceAll(" ");
    // ③ 노트에만 있는 블록 표기(링크 미리보기 WP-895 와 같은 규칙).
    // 이미지는 대체 글자를 끼움 자리표시로 — 대체 글자가 뒤 규칙(강조·엔티티)을 타지 않게(WP-2632).
    s =
        IMAGE
            .matcher(s)
            .replaceAll(
                m -> Matcher.quoteReplacement(insert(inserts, imageText(m.group(1), keepMarks))));
    s = TABLE_DIVIDER.matcher(s).replaceAll("");
    s = RULE.matcher(s).replaceAll("");
    if (keepMarks) {
      s = markHeadings(s);
    }
    s = HEADING.matcher(s).replaceAll("");
    // 줄 구조를 남길 때는 인용 표시만 떼고 앞 들여쓰기는 둔다 — 목록 항목 안 인용(`  > ```)이 0열 줄이 되어 목록을 끝내지 않게(WP-2502).
    s = QUOTE.matcher(s).replaceAll(keepMarks ? "$1" : "");
    s = keepMarks ? markTaskBoxes(s) : TASK_BOX.matcher(s).replaceAll("$1");
    if (keepMarks) {
      s = markListItems(s);
    }
    // ④ 태그는 떼고 안 글자는 남긴다(스타일 컨테이너·span). 멘션 칩 span 은 태그가 빠지고 안의 이스케이프 토큰이 ⑤에서 지워진다.
    s = HTML_TAG.matcher(s).replaceAll(" ");
    // ⑤ 멘션 토큰 — 숫자 id 라 글자가 아니다.
    s = WikiPublicMarkdownMasker.MENTION_TOKEN.matcher(s).replaceAll(" ");
    s = s.replace(CODE_LT, '<');
    // ⑥ 강조·코드·링크·목록 표시 — 채팅 미리보기 규칙에 맡긴다(코드 블록은 펜스 줄만 빠지고 내용은 남는다).
    s = ChatMarkdownText.toPlain(s).replace('|', ' ');
    s = LEFTOVER_FENCE.matcher(s).replaceAll("");
    // ⑦ 본문에 원래 있던 엔티티(&amp;amp; 등)는 글자로 푼다 — 태그를 지운 뒤라 &lt;div&gt; 같은 글자는 글자로 남는다.
    // 끼움 자리표시는 엔티티 풀기 밖에 둔다 — 자리표시 사이 글자만 풀고, 엔티티가 풀려 만든 자리표시 구간 글자는 지운다.
    return keepMarks ? unescapeKeepingMarks(s) : mapOutsideTokens(s, WikiPlainText::unescapeText);
  }

  /** 검색 경로 엔티티 풀기 — 풀린 글자에서 끼움 자리표시 구간 글자(엔티티가 만든 가짜)만 지운다. */
  private static String unescapeText(String text) {
    String u = HtmlUtils.htmlUnescape(text);
    return u.equals(text) ? text : INSERT_RANGE_CHARS.matcher(u).replaceAll("");
  }

  /**
   * 우리가 단 끼움·할 일 자리표시({@link #INSERT_TOKEN}) 밖의 글자에만 {@code f} 를 적용한다 — 엔티티 풀기·자리표시 구간 글자 지우기가 우리
   * 자리표시를 지우거나 엔티티가 자리표시를 가로질러 풀리지 않게.
   */
  private static String mapOutsideTokens(String s, UnaryOperator<String> f) {
    Matcher m = INSERT_TOKEN.matcher(s);
    if (!m.find()) {
      return f.apply(s);
    }
    StringBuilder out = new StringBuilder(s.length());
    int last = 0;
    do {
      out.append(f.apply(s.substring(last, m.start()))).append(m.group());
      last = m.end();
    } while (m.find());
    return out.append(f.apply(s.substring(last))).toString();
  }

  /** 끼울 글자를 목록에 담고 그 자리표시({@code INSERT_OPEN + 번호 + INSERT_CLOSE})를 돌려준다. */
  private static String insert(List<String> inserts, String text) {
    inserts.add(text);
    return "" + INSERT_OPEN + (inserts.size() - 1) + INSERT_CLOSE;
  }

  /**
   * 이미지 자리에 끼울 글자 — 요약은 {@code [이미지: 대체 글자]}(없으면 {@code [이미지]}), 검색은 대체 글자(없으면 빈 글자). 대체 글자의 엔티티는
   * 풀고, 풀려 생긴 줄 끝·자리표시 구간 글자는 지운다(끼운 뒤에는 더 거르지 않으므로). 코드 보호 글자는 {@code <} 로 되돌린다.
   */
  private static String imageText(String alt, boolean keepMarks) {
    String a = HtmlUtils.htmlUnescape(alt.replace(CODE_LT, '<'));
    // 엔티티를 푼 뒤 태그·멘션 토큰을 뗀다 — 대체 글자는 끼운 뒤 더 걸러지지 않으므로 여기서 태그 글자가 새지 않게(WP-2632 최종 리뷰).
    a = HTML_TAG.matcher(a).replaceAll(" ");
    a = WikiPublicMarkdownMasker.MENTION_TOKEN.matcher(a).replaceAll(" ");
    a = LINE_TERMINATORS.matcher(a).replaceAll(" ");
    a = ALL_PLACEHOLDER_CHARS.matcher(a).replaceAll("");
    a = SPACES.matcher(a).replaceAll(" ").strip();
    if (!keepMarks) {
      return a;
    }
    String label = a.isEmpty() ? "[이미지]" : "[이미지: " + a + "]";
    return Normalizer.normalize(label, Normalizer.Form.NFC);
  }

  /**
   * 요약 경로의 할 일 상자를 상태 자리표시로 바꾼다 — 상자 뒤 글자가 있으면 {@link #TASK_OPEN_MARK}·{@link #TASK_DONE_MARK} 를 항목
   * 글자 앞에 둔다(목록 처리가 상자를 항목 글자로 보고, 맨 끝에 {@code "[ ] "}·{@code "[x] "} 로 되돌린다). 글자 없는 할 일(상자뿐인 항목)은
   * 상자만 지운다 — 정보가 없는 빈 항목이라 지금처럼 지워지게.
   */
  private static String markTaskBoxes(String s) {
    return TASK_BOX
        .matcher(s)
        .replaceAll(
            m -> {
              int eol = s.indexOf('\n', m.end());
              String rest = s.substring(m.end(), eol < 0 ? s.length() : eol);
              if (isTextlessItem(rest)) {
                return Matcher.quoteReplacement(m.group(1));
              }
              char box = m.group(2).equals(" ") ? TASK_OPEN_MARK : TASK_DONE_MARK;
              return Matcher.quoteReplacement(m.group(1) + box);
            });
  }

  /**
   * 끼움·할 일 자리표시를 글자로 되돌린다(WP-2632). 검색({@code keepLines} 아님)은 끼울 글자를 앞뒤 공백과 함께 넣어 호출부가 한 줄로 접는다.
   * 요약은 여러 줄 글자(HTML 블록)의 둘째 줄부터 자리표시가 있던 줄 머리만큼 들여 쓴다 — 목록 항목 안 블록이 목록을 깨지 않게. 할 일 표시는 남은 일·끝낸 일
   * 상자 글자(빈칸·x)와 뒤 공백 하나로 되돌린다.
   */
  private static String restoreInserts(String s, List<String> inserts, boolean keepLines) {
    Matcher m = INSERT_TOKEN.matcher(s);
    if (!m.find()) {
      return s;
    }
    StringBuilder out = new StringBuilder(s.length() + 64);
    int last = 0;
    do {
      out.append(s, last, m.start());
      if (m.group(1) == null) {
        out.append(m.group().charAt(0) == TASK_DONE_MARK ? "[x] " : "[ ] ");
      } else {
        int index = Integer.parseInt(m.group(1));
        String text = index < inserts.size() ? inserts.get(index) : "";
        if (!keepLines) {
          out.append(' ').append(text).append(' ');
        } else if (text.indexOf('\n') < 0) {
          out.append(text); // 한 줄 글자(이미지 표시)는 들여 쓸 것이 없다 — 긴 줄에서 줄 머리를 거슬러 찾지 않게
        } else {
          // HTML 블록 자리표시는 자기 줄에 있다(빈 줄 뒤에 둔다) — 줄 머리가 짧다.
          int lineStart = s.lastIndexOf('\n', m.start() - 1) + 1;
          String head = s.substring(lineStart, m.start());
          int indent =
              INDENT_PREFIX.matcher(head).matches()
                  ? head.length()
                  : leadingWhitespace(head).length();
          out.append(indent == 0 ? text : text.replace("\n", "\n" + " ".repeat(indent)));
        }
      }
      last = m.end();
    } while (m.find());
    return out.append(s, last, s.length()).toString();
  }

  /**
   * 엔티티를 풀되 우리가 단 줄 머리 표시(표시+단계 글자 2자)는 건드리지 않는다. 엔티티({@code &#xE0B0;} 등)가 풀려 만든 자리표시 구간 글자는 줄 머리
   * 표시 뒤 글자에서도 지운다 — 그래야 복원 단계에 우리 표시만 닿는다.
   */
  private static String unescapeKeepingMarks(String s) {
    // 엔티티가 없으면 풀 것도, 엔티티가 만든 자리표시 구간 글자도 없다(본문의 구간 글자는 ⓪에서 이미 지웠다).
    if (s.indexOf('&') < 0) {
      return s;
    }
    String[] lines = s.split("\n", -1);
    for (int i = 0; i < lines.length; i++) {
      String line = lines[i];
      if (line.indexOf('&') < 0) {
        continue; // 엔티티가 없으면 풀 것도, 엔티티가 만든 구간 글자도 없다
      }
      boolean marked = line.length() >= 2 && isMark(line.charAt(0));
      String head = marked ? line.substring(0, 2) : "";
      String raw = marked ? line.substring(2) : line;
      // 끼움·할 일 자리표시(WP-2632) 사이 글자만 푼다 — 자리표시 구간 글자 지우기가 우리 자리표시를 지우지 않게.
      lines[i] = head + mapOutsideTokens(raw, WikiPlainText::unescapeLineText);
    }
    return String.join("\n", lines);
  }

  /**
   * 요약 경로 줄 안 글자의 엔티티 풀기 — 풀린 줄바꿈({@code &#10;} 등)은 공백으로(표시를 단 뒤라 줄로 남으면 가짜 최상위 줄이 된다), 풀려 생긴 자리표시
   * 구간 글자(줄 머리 표시·끼움)는 지운다. 엔티티가 없으면 그대로.
   */
  private static String unescapeLineText(String raw) {
    String rest = HtmlUtils.htmlUnescape(raw);
    if (rest.equals(raw)) {
      return raw;
    }
    rest = LINE_TERMINATORS.matcher(rest).replaceAll(" ");
    return ALL_PLACEHOLDER_CHARS.matcher(rest).replaceAll("");
  }

  /**
   * 글자 없이 비어 지워질 목록 항목의 하위 줄을 한 단계 올린다 — 안 올리면 지워진 항목 대신 윗 항목의 자식으로 읽힌다. 빈 항목의 깊이를 스택에 쌓고, 줄 깊이가 그
   * 이하로 돌아오면 꺼낸다(스택 크기 = 올릴 단계 수). 표시 없는 줄(제목 아닌 일반 줄 포함)을 만나면 비운다. 이어지는 줄은 자기 깊이보다 깊은 빈 항목만 꺼내고(같은
   * 깊이는 그 줄의 소속 항목이라 남긴다), 올린 깊이가 1 미만이면 표시 없이 글자만 둔다. 줄 수에 선형.
   */
  private static String liftChildrenOfEmptyItems(String s) {
    if (s.indexOf(LIST_MARK) < 0) {
      return s;
    }
    String[] lines = s.split("\n", -1);
    List<Integer> emptyDepths = new ArrayList<>();
    for (int i = 0; i < lines.length; i++) {
      String line = lines[i];
      // 목록 항목·이어지는 줄만 목록 안이다 — 제목 표시 줄은 목록을 끝낸 줄이라 일반 줄처럼 스택을 비운다.
      // 목록에 남은 들여쓴 제목은 소속 깊이 1 의 이어지는 줄처럼 다룬다 — 깊이 2 이상 빈 항목은 꺼내고, 깊이 1 빈 항목이 남아 있으면
      // 그 항목이 지워지므로 제목은 목록 밖 제목(HEADING_MARK)이 된다. 남은 빈 항목이 없으면 그대로 둔다. 제목 단계는 level 이라 깊이와 무관.
      if (line.length() >= 2 && line.charAt(0) == NESTED_HEADING_MARK) {
        while (!emptyDepths.isEmpty()
            && emptyDepths.get(emptyDepths.size() - 1) > NESTED_HEADING_DEPTH) {
          emptyDepths.remove(emptyDepths.size() - 1);
        }
        if (!emptyDepths.isEmpty()) {
          lines[i] = mark(HEADING_MARK, levelOf(line), line.substring(2));
        }
        continue;
      }
      boolean marked =
          line.length() >= 2 && isMark(line.charAt(0)) && line.charAt(0) != HEADING_MARK;
      if (!marked) {
        emptyDepths.clear();
        continue;
      }
      int level = levelOf(line);
      boolean cont = line.charAt(0) == CONT_MARK;
      // 이어지는 줄(깊이 d)은 깊이 d 항목에 딸린다 — 깊이가 d 보다 깊은 빈 항목만 꺼내고, 목록 항목은 같은 깊이 이상을 꺼낸다.
      int popFrom = cont ? level + 1 : level;
      while (!emptyDepths.isEmpty() && emptyDepths.get(emptyDepths.size() - 1) >= popFrom) {
        emptyDepths.remove(emptyDepths.size() - 1);
      }
      if (line.charAt(0) == LIST_MARK && isBlankFrom(line, 2)) {
        emptyDepths.add(level); // 이 줄은 뒤에서 지워진다 — 자식을 올릴 기준
        continue;
      }
      if (emptyDepths.isEmpty()) {
        continue;
      }
      int lifted = level - emptyDepths.size();
      if (cont && lifted < 1) {
        lines[i] = line.substring(2); // 소속 항목이 모두 지워져 목록 밖 — 표시 없이 글자만 둔다
      } else {
        lines[i] = mark(line.charAt(0), Math.max(lifted, 1), line.substring(2));
      }
    }
    return String.join("\n", lines);
  }

  /**
   * 펜스 코드 블록 안과 인라인 코드 안의 {@code <} 를 {@link #CODE_LT} 로 바꾼다. 닫는 펜스가 없으면 문서 끝까지 코드다(CommonMark).
   */
  private static String protectCode(String s) {
    if (s.indexOf('<') < 0) {
      return s;
    }
    return mapLinesByFence(
        s,
        (line, place) ->
            switch (place) {
              case CODE -> line.replace('<', CODE_LT);
              case FENCE_OPEN, FENCE_CLOSE -> line;
              case TEXT ->
                  line.indexOf('`') < 0
                      ? line
                      : INLINE_CODE
                          .matcher(line)
                          .replaceAll(
                              m -> Matcher.quoteReplacement(m.group().replace('<', CODE_LT)));
            });
  }

  /**
   * 줄마다 펜스 코드 블록 안팎을 가려 {@code mapper} 로 바꾼다 — 코드 보호·제목 표시·목록 표시가 같은 펜스 판정을 쓰게 순회를 한곳에 둔다(판정이 갈리면 뒤
   * 줄 전체가 코드로 오인된다). 닫는 펜스가 없으면 문서 끝까지 코드다(CommonMark).
   */
  private static String mapLinesByFence(String s, FenceLineMapper mapper) {
    String[] lines = s.split("\n", -1);
    String fence = null; // 열린 펜스 표시(문자·길이) — null 이면 코드 블록 밖
    for (int i = 0; i < lines.length; i++) {
      String line = lines[i];
      LinePlace place;
      if (fence != null) {
        if (isFenceClose(line, fence)) {
          fence = null;
          place = LinePlace.FENCE_CLOSE;
        } else {
          place = LinePlace.CODE;
        }
      } else {
        String opened = openFence(line);
        if (opened != null) {
          fence = opened;
          place = LinePlace.FENCE_OPEN;
        } else {
          place = LinePlace.TEXT;
        }
      }
      lines[i] = mapper.map(line, place);
    }
    return String.join("\n", lines);
  }

  /**
   * 펜스 코드 블록을 여는 줄이면 펜스 표시(문자·길이), 아니면 null. 백틱 펜스의 정보 문자열에는 백틱이 없어야 한다(CommonMark) — {@code
   * ```코드```} 한 줄은 인라인 코드라 펜스가 아니다. 코드 보호·제목·목록 표시 모두 이 한 곳으로 판정한다(판정이 갈리면 뒤 줄 전체가 코드로 오인된다).
   */
  private static String openFence(String line) {
    Matcher open = CODE_FENCE_OPEN.matcher(line);
    if (!open.find()) {
      return null;
    }
    if (open.group(1).charAt(0) == '`' && line.indexOf('`', open.end()) >= 0) {
      return null;
    }
    return open.group(1);
  }

  /** 열린 펜스를 닫는 줄인지 — 같은 문자를 여는 펜스 길이 이상, 그 밖에는 공백뿐. */
  private static boolean isFenceClose(String line, String fence) {
    String t = CODE_FENCE_CLOSE_PREFIX.matcher(line).replaceFirst("").strip();
    return t.length() >= fence.length() && t.chars().allMatch(c -> c == fence.charAt(0));
  }

  /**
   * HTML 블록 펜스({@code ```html-embed})를 끼움 자리표시 줄로 바꾼다(WP-2632) — 소스는 빼고(태그·CSS·스크립트 글자가 새지 않게) 블록의
   * 보이는 글자를 {@code inserts} 에 담는다. 요약({@code keepMarks})은 {@code [HTML 블록 시작]} + 구조 보존 글자({@link
   * WikiHtmlText#extractStructured}) + {@code [HTML 블록 끝]}, 검색은 표시 없는 평문({@link
   * WikiHtmlText#extract}). 자리표시 줄은 빈 줄 뒤에 펜스의 컨테이너 접두 폭만큼 들여 둔다 — 목록 항목 안 블록은 그 항목에 딸리고 최상위 블록은
   * 목록을 끝내게(펜스를 지울 때처럼). 닫는 펜스 없이 끝난 블록(앞부분만 잘라 읽은 본문)은 HTML 블록이 아니어서 지금처럼 끝까지 지운다. 판정과 소스(컨테이너 접두
   * 떼기)는 공개 공유 가림과 같은 스캐너를 쓴다.
   */
  private static String dropHtmlEmbeds(String md, boolean keepMarks, List<String> inserts) {
    var fences = WikiPublicMarkdownMasker.htmlEmbedFences(md, true);
    if (fences.isEmpty()) {
      return md;
    }
    StringBuilder out = new StringBuilder(md.length());
    int last = 0;
    for (var f : fences) {
      out.append(md, last, f.start()).append('\n');
      if (!f.unclosed()) {
        String marker = listMarkerBefore(md, f.start());
        String source = WikiPublicMarkdownMasker.embedSource(md, f);
        String text = keepMarks ? embedSummaryText(source) : WikiHtmlText.extract(source);
        // 블록 안 멘션 토큰(<@id>)은 숫자 id 일 뿐이라 펜스 밖처럼 지운다 — 끼운 글자는 뒤 규칙(⑤)을 타지 않으므로 여기서.
        text = WikiPublicMarkdownMasker.MENTION_TOKEN.matcher(text).replaceAll("");
        // 목록 표지 위에서 연 블록(`- ```html-embed`)은 그 표지를 자리표시 앞에 다시 써 항목으로 남긴다(표지를 버리면 앞 항목의 이어지는 줄이 된다).
        out.append(marker.isEmpty() ? " ".repeat(embedIndent(f.prefix())) : marker)
            .append(insert(inserts, text))
            .append('\n');
      }
      last = f.end();
    }
    return out.append(md, last, md.length()).toString();
  }

  /** {@code start} 에서 시작하는 펜스 줄의 목록 표지. 번호 표지는 요약 목록 표지({@code - })로 통일한다. */
  private static String listMarkerBefore(String md, int start) {
    int end = md.indexOf('\n', start);
    Matcher m = FENCE_LIST_MARKER.matcher(md).region(start, end < 0 ? md.length() : end);
    return m.lookingAt() ? m.group(1) + "- " : "";
  }

  /**
   * 자리표시 줄 들여쓰기 폭 — 컨테이너 접두에서 첫 인용 표시({@code >}) 앞 공백만 센다. 인용 표시는 뒤 단계(QUOTE)가 떼고 앞 공백만 남기므로, 접두 전체
   * 폭으로 들이면 최상위 인용 안 블록이 앞 목록 항목의 자식으로 읽힌다. 인용 표시가 없으면(목록 항목 안) 접두 전체 폭.
   */
  private static int embedIndent(String prefix) {
    int quote = prefix.indexOf('>');
    return quote < 0 ? prefix.length() : quote;
  }

  /** 요약 입력에 끼울 HTML 블록 글자 — 시작·끝 표시 사이에 구조 보존 글자(없으면 표시만). NFC 로 맞춘다(요약 결과 전체와 같게). */
  private static String embedSummaryText(String source) {
    String body = WikiHtmlText.extractStructured(source);
    String text = EMBED_START + "\n" + (body.isEmpty() ? "" : body + "\n") + EMBED_END;
    return Normalizer.normalize(text, Normalizer.Form.NFC);
  }

  /** 펜스 밖 제목 줄({@code ## 글})의 # 표시를 자리표시로 바꾼다 — 코드 블록 속 # 줄은 건드리지 않는다. */
  private static String markHeadings(String s) {
    return mapLinesByFence(
        s,
        (line, place) -> {
          if (place != LinePlace.TEXT) {
            return line;
          }
          Matcher h = HEADING_LINE.matcher(line);
          if (!h.matches()) {
            return line;
          }
          // 들여쓴 제목(항목 안일 수 있다)은 별도 표시에 들여쓰기 칸 수만큼 공백을 실어 둔다 — 목록 처리가 항목 소속 열(들여쓰기+2)과 견줘 목록을 끝낼지
          // 정한다.
          String indent = h.group(1);
          String text = indent + ATX_CLOSING.matcher(h.group(3)).replaceFirst("");
          return mark(
              indent.isEmpty() ? HEADING_MARK : NESTED_HEADING_MARK, h.group(2).length(), text);
        });
  }

  /**
   * 펜스 밖 목록 줄의 들여쓰기+표시를 깊이 자리표시로 바꾼다. 깊이는 들여쓰기 너비(공백 1칸, 탭은 다음 4의 배수 칸)의 스택으로 정한다 — 2칸·4칸·탭 어느
   * 들여쓰기든 상대 깊이가 같게. 빈 스택이면 1, 위 항목의 소속 열에 닿으면 +1, 못 닿지만 너비가 맨 위 항목 이상이면 형제로 보고 맨 위 항목을 이 너비로 갈아
   * 끼운다(예: 스택 [0,2] 에 너비 3 — 2 의 소속 열 4 에 못 닿으니 1칸 더 깊어도 형제), 너비가 맨 위 항목보다 작으면 꺼내고 다시 본다. 목록이 아닌
   * 줄(이어지는 문단)은 스택을 유지한다(빈 줄만으로는 끝내지 않는다). 제목 줄은 자기 들여쓰기가 소속 열에 못 닿는 항목만 끝낸다(들여쓰기 없는 제목은 목록 전체).
   * 제목·빈 항목 바로 다음의 표시 없는 줄도 빈 줄 뒤 문단처럼 자기 들여쓰기로 소속을 가른다. 여는 펜스 줄도 자기 열이 소속 열에 닿는 항목만 남긴다(들여쓰지 않은
   * 펜스는 목록 전체를 끝낸다). 단 목록 표시 위에서 연 펜스({@code - ```})는 그 표시를 새 항목으로 넣고 빈 항목 표시줄을 내며, 그 코드 줄은 항목의
   * 이어지는 줄로 표시한다 — 닫는 펜스·코드 줄은 스택을 건드리지 않는다.
   */
  private static String markListItems(String s) {
    List<Integer> levels = new ArrayList<>(); // 열린 항목들의 들여쓰기 너비 스택
    boolean[] breakBefore = {
      false
    }; // 직전 줄이 빈 줄·제목인지 — 문단을 끊는 줄 뒤의 표시 없는 줄은 자기 들여쓰기로 소속을 가른다(빈 줄만으로 목록을 끝내지는 않는다)
    boolean[] afterParagraph = {
      false
    }; // 직전 줄이 목록 밖 문단 글자인지 — 표시뿐인 줄이 문단을 끊는 빈 항목이 될 수 없다(CommonMark)
    boolean[] afterEmptyItem = {
      false
    }; // 직전 줄이 글자 없는 항목 표시줄인지 — 그 바로 뒤 줄은 빈 줄 없이도 자기 들여쓰기로 소속을 가른다(WP-2502)
    int[] fenceItem = {
      0, 0
    }; // 목록 표시 위에서 연 펜스 코드 블록 안이면 {그 항목 깊이, 소속 열}(밖이면 깊이 0) — 코드 줄을 그 항목의 이어지는 줄로 표시한다
    return mapLinesByFence(
        s,
        (line, place) -> {
          if (place != LinePlace.TEXT) {
            // 펜스 줄·코드 줄은 빈 줄이 아니다 — 펜스 뒤 첫 줄은 문단을 끊은 줄 뒤가 아니다.
            breakBefore[0] = false;
            afterParagraph[0] = false;
            afterEmptyItem[0] = false; // 펜스·코드 줄 뒤 줄은 빈 항목 바로 뒤가 아니다(WP-2502)
            if (place == LinePlace.FENCE_OPEN) {
              Matcher item = LIST_LINE.matcher(line);
              if (item.matches()) {
                // 목록 표시 위에서 연 펜스(`  - ```)는 그 표시가 새 항목이다 — 스택에 넣고 빈 항목 표시줄을 따로 내 구조가 보이게 한다. 코드 줄은
                // 이 항목의 이어지는 줄로 표시해 빈 항목 합치기가 첫 코드 줄을 항목 글자로 붙인다(`- code`).
                int width = indentWidth(item.group(1));
                pushItem(levels, width);
                fenceItem[0] = Math.min(levels.size(), MAX_DEPTH);
                fenceItem[1] = memberColumn(width);
                return mark(LIST_MARK, fenceItem[0], "") + "\n" + item.group(3);
              }
              // 여는 펜스는 코드 블록이라 자기 열이 소속 열에 닿는 항목에만 딸린다 — 못 닿는 항목은 끝난다(들여쓰지 않은 펜스는 목록 전체).
              popLevelsBelow(levels, fenceColumn(line), 0);
            } else if (place == LinePlace.FENCE_CLOSE) {
              fenceItem[0] = 0;
            } else if (isFenceItemCode(line, fenceItem)) {
              return mark(CONT_MARK, fenceItem[0], line.strip());
            }
            // 닫는 펜스·그 밖의 코드 줄은 그대로 두고 스택도 건드리지 않는다.
            return line;
          }
          if (line.isBlank()) {
            breakBefore[0] = true;
            afterParagraph[0] = false;
            return line;
          }
          boolean prevEmptyItem = afterEmptyItem[0]; // 이 줄 바로 앞이 빈 항목 표시줄인지
          afterEmptyItem[0] = false;
          boolean prevBreak = breakBefore[0]; // 이 줄 바로 앞이 빈 줄·제목인지 — 이어지는 문단인지 목록 밖 문단인지 가른다
          breakBefore[0] = false;
          if (line.charAt(0) == HEADING_MARK || line.charAt(0) == NESTED_HEADING_MARK) {
            // 제목은 문단을 끊으므로 빈 줄 없이도 목록 소속을 가른다 — 항목 소속 열(들여쓰기+2)에 못 닿는 제목은 그 항목들을 끝낸다(들여쓰기 없는 제목은 목록
            // 전체).
            int level = levelOf(line);
            String text = line.substring(2);
            // 들여쓴 제목은 글자 앞에 들여쓰기 칸 수만큼 공백이 실려 있다(들여쓰기 없는 제목은 0).
            int headingIndent =
                line.charAt(0) == HEADING_MARK ? 0 : indentWidth(leadingWhitespace(text));
            String heading = text.stripLeading();
            popLevelsBelow(levels, headingIndent, 0);
            afterParagraph[0] = false;
            breakBefore[0] = true;
            // 목록에 남는 들여쓴 제목만 별도 표시를 유지해, 뒤 단계(빈 항목 하위 올리기)가 목록 안 제목임을 알게 한다.
            return levels.isEmpty()
                ? mark(HEADING_MARK, level, heading)
                : mark(NESTED_HEADING_MARK, level, heading);
          }
          Matcher m = LIST_LINE.matcher(line);
          // 글자 없는 표시뿐인 줄은 목록 밖 문단 바로 뒤에서는 항목이 아니다 — 문서 맨 앞·빈 줄 뒤·열린 목록 안에서만 빈 항목.
          boolean notItem =
              !m.matches() || (m.group(3).isEmpty() && afterParagraph[0] && levels.isEmpty());
          if (notItem) {
            // 빈 줄 뒤 문단은 자기 들여쓰기가 닿는 가장 깊은 항목의 소속 열(들여쓰기+2)까지만 목록에 남는다 — 하위 목록 뒤 윗 항목의 문단은 그 윗
            // 항목에 딸리고, 소속 열에 못 닿으면 목록 밖 문단이다.
            if (prevBreak) {
              popLevelsBelow(levels, indentWidth(leadingWhitespace(line)), 0);
            } else if (prevEmptyItem) {
              // 빈 항목 바로 뒤(빈 줄 없음)의 게으른 이어짐은 목록을 끝내지 못한다 — 자기 들여쓰기로 소속을 가르되 맨 아래 항목은 남긴다.
              popLevelsBelow(levels, indentWidth(leadingWhitespace(line)), 1);
            }
            // 항목에 딸린 이어지는 줄 — 목록 안(스택이 비어 있지 않음)이면 소속 항목 깊이를 표시해 둔다.
            afterParagraph[0] = levels.isEmpty();
            return levels.isEmpty()
                ? line
                : mark(CONT_MARK, Math.min(levels.size(), MAX_DEPTH), line.strip());
          }
          afterParagraph[0] = false;
          afterEmptyItem[0] = isTextlessItem(m.group(3));
          pushItem(levels, indentWidth(m.group(1)));
          return mark(LIST_MARK, Math.min(levels.size(), MAX_DEPTH), m.group(3));
        });
  }

  /**
   * 목록 항목 글자가 뒤 단계에서 지워져 빈 항목이 되는지 — 태그·멘션 토큰은 목록 표시 뒤에 떼고(④⑤) 엔티티는 풀어 공백으로 접으므로(⑦) 그것만 있던 항목(예:
   * span·멘션 칩·{@code &nbsp;})도 비었다고 본다. 꺾쇠·엔티티가 없으면 정규식 없이 공백 여부만 본다(목록 줄마다 부르므로).
   *
   * <p>강조·링크(⑥)는 보지 않는다 — 그 표기만 남은 항목({@code **<span></span>**}·{@code [](url)})은 뒤 단계에서도 글자가 남아 빈
   * 항목이 아니다.
   */
  private static boolean isTextlessItem(String text) {
    String rest = text;
    if (text.indexOf('<') >= 0 || text.indexOf('&') >= 0) {
      rest = HTML_TAG.matcher(rest).replaceAll("");
      rest = WikiPublicMarkdownMasker.MENTION_TOKEN.matcher(rest).replaceAll("");
      // 풀면 공백인 엔티티(&nbsp;·&#32;)도 뒤 단계에서 공백으로 접혀 지워진다.
      rest = HtmlUtils.htmlUnescape(rest);
    }
    // NBSP(글자로 든 것·엔티티가 풀린 것)도 뒤 단계(INLINE_SPACES)가 공백으로 접는다 — isBlank 는 NBSP 를 공백으로 보지 않아 따로 본다.
    return isBlankOrNbsp(rest);
  }

  /** 공백·NBSP 뿐인지 — 목록 줄마다 부르므로 문자열을 새로 만들지 않고 훑는다. */
  private static boolean isBlankOrNbsp(String s) {
    for (int i = 0; i < s.length(); i++) {
      char c = s.charAt(i);
      if (c != '\u00A0' && !Character.isWhitespace(c)) {
        return false;
      }
    }
    return true;
  }

  /**
   * 목록 표시 위에서 연 펜스({@code fenceItem} = {깊이, 소속 열}, 깊이 0 이면 그런 펜스 밖)의 코드 줄 가운데 그 항목의 이어지는 줄로 표시할 줄인지
   * — 빈 줄·항목 소속 열에 못 닿는 줄(CommonMark 에서는 항목과 코드 블록이 끝난다)·펜스 글자뿐인 줄(뒤 단계 LEFTOVER_FENCE 가 지워야 한다)은
   * 두지 않는다.
   */
  private static boolean isFenceItemCode(String line, int[] fenceItem) {
    return fenceItem[0] > 0
        && !line.isBlank()
        && indentWidth(leadingWhitespace(line)) >= fenceItem[1]
        && !LEFTOVER_FENCE.matcher(line).matches();
  }

  /**
   * 들여쓰기 {@code width} 의 새 항목을 스택에 넣는다 — 소속 열 기준(MEMBER_COLUMN_GAP)으로 맨 위 항목의 소속 열에 닿으면 자식, 못 닿고
   * 들여쓰기가 같거나 더 깊으면 형제(맨 위 항목을 갈아 끼움), 맨 위보다 얕으면 꺼내고 다시 본다. 목록 줄과 목록 표시 위에서 연 펜스가 같은 규칙을 쓴다.
   */
  private static void pushItem(List<Integer> levels, int width) {
    while (!levels.isEmpty()
        && width < memberColumn(levels.getLast())
        && levels.getLast() > width) {
      levels.removeLast();
    }
    if (!levels.isEmpty() && width < memberColumn(levels.getLast())) {
      levels.removeLast(); // 형제 — 같은 단계(들여쓰기 1칸 차이 포함)는 맨 위 항목을 갈아 끼운다
    }
    levels.add(width); // 자식이거나(소속 열에 닿음) 갈아 끼운 형제, 빈 스택이면 첫 항목
  }

  /**
   * 여는 펜스 줄에서 펜스 글자가 시작하는 열 — 앞 공백뿐 아니라 같은 줄의 인용 표시({@code > ```})도 센다(목록 표시 위 펜스는 {@link
   * #pushItem} 이 맡는다).
   */
  private static int fenceColumn(String line) {
    Matcher open = CODE_FENCE_OPEN.matcher(line);
    return open.find()
        ? indentWidth(line.substring(0, open.start(1)))
        : indentWidth(leadingWhitespace(line));
  }

  /**
   * 들여쓰기 {@code col} 이 소속 열(들여쓰기+2)에 못 닿는 항목들을 스택 위에서부터 뺀다 — 남은 맨 위 항목이 이 줄이 딸린 항목이다(비면 목록 밖). 아래
   * {@code keep} 개는 남긴다(목록을 끝내지 못하는 게으른 이어짐은 1).
   */
  private static void popLevelsBelow(List<Integer> levels, int col, int keep) {
    while (levels.size() > keep && col < memberColumn(levels.getLast())) {
      levels.removeLast();
    }
  }

  /** 줄 머리 표시 글자(목록·제목·들여쓴 제목·이어지는 줄)인지. */
  private static boolean isMark(char c) {
    return c == LIST_MARK || c == HEADING_MARK || c == NESTED_HEADING_MARK || c == CONT_MARK;
  }

  /** 줄 머리 표시 — 표시 글자 + 단계 글자({@link #LEVEL_BASE}+단계) + 글자. */
  private static String mark(char kind, int level, String text) {
    return "" + kind + (char) (LEVEL_BASE + level) + text;
  }

  /** 표시 줄의 단계 — 두 번째 글자({@link #LEVEL_BASE}+단계)에서 읽는다. */
  private static int levelOf(String line) {
    return line.charAt(1) - LEVEL_BASE;
  }

  /** {@code from} 부터 끝까지 공백뿐인지 — 부분 문자열을 만들지 않고 훑는다. */
  private static boolean isBlankFrom(String line, int from) {
    for (int i = from; i < line.length(); i++) {
      if (!Character.isWhitespace(line.charAt(i))) {
        return false;
      }
    }
    return true;
  }

  /** 줄 앞의 공백·탭. */
  private static String leadingWhitespace(String line) {
    int n = 0;
    while (n < line.length() && (line.charAt(n) == ' ' || line.charAt(n) == '\t')) {
      n++;
    }
    return line.substring(0, n);
  }

  /** 줄 머리 들여쓰기 너비 — 공백 1칸, 탭은 다음 4의 배수 칸까지. */
  private static int indentWidth(String indent) {
    int col = 0;
    for (int i = 0; i < indent.length(); i++) {
      col = indent.charAt(i) == '\t' ? (col / 4 + 1) * 4 : col + 1; // 탭은 고정 4칸이 아니라 다음 4의 배수 칸까지
    }
    return col;
  }

  /**
   * 자리표시를 되돌린다 — 목록은 {@code " "×(깊이-1) + "- "}, 제목은 {@code "#"×단계 + " "}(목록에 남은 제목은 앞에 2칸), 이어지는 줄은
   * {@code " "×깊이}(소속 항목 글자 정렬 위치). 표시 뒤의 공백은 건너뛴다 — 맨 앞 글자가 태그·멘션이라 지워지며 남긴 공백이 {@code "- 글"} 처럼
   * 겹치지 않게.
   */
  private static String restoreMarks(String s) {
    StringBuilder out = new StringBuilder(s.length() + 16);
    for (int i = 0; i < s.length(); i++) {
      char c = s.charAt(i);
      if (isMark(c) && i + 1 < s.length()) {
        int level = s.charAt(++i) - LEVEL_BASE;
        if (c == LIST_MARK) {
          out.append("  ".repeat(Math.clamp(level, 1, MAX_INDENT_DEPTH) - 1)).append("- ");
        } else if (c == CONT_MARK) {
          out.append("  ".repeat(Math.clamp(level, 1, MAX_INDENT_DEPTH)));
        } else if (c == NESTED_HEADING_MARK) {
          // 목록에 남은 제목은 소속 깊이가 늘 1 — 2칸 들여 윗 항목의 글자 정렬 위치에 붙인다(level 은 제목 단계).
          out.append("  ".repeat(NESTED_HEADING_DEPTH))
              .append("#".repeat(Math.clamp(level, 1, 6)))
              .append(' ');
        } else {
          out.append("#".repeat(Math.clamp(level, 1, 6))).append(' ');
        }
        while (i + 1 < s.length() && s.charAt(i + 1) == ' ') {
          i++;
        }
      } else {
        out.append(c);
      }
    }
    return out.toString();
  }
}
