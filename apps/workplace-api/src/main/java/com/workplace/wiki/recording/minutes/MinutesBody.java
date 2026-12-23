package com.workplace.wiki.recording.minutes;

import com.workplace.wiki.recording.minutes.MinutesItem.EvidenceRef;
import com.workplace.wiki.recording.minutes.MinutesItem.Section;
import java.util.ArrayList;
import java.util.Collections;
import java.util.HashSet;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Set;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

/**
 * 회의록을 노트 본문(마크다운)에 넣는 순수 함수 모음(WP-3233).
 *
 * <p>사람이 쓴 글을 지키는 것이 핵심이다 — 본문 전체를 다시 쓰지 않고, 안건·결정·할 일 제목으로 이뤄진 「틀」 을 줄 단위로 찾아 그 안에만 항목을
 * 넣거나(채우기·바꾸기) 본문 맨 아래에 새 틀을 붙인다(새로 추가). 틀의 글자는 웹 meetingNote.ts 의 meetingNoteTemplate 와 같다. 동기화
 * 서버가 본문을 정규화해도(* 목록, 이스케이프된 링크 글자) 틀과 근거 링크를 찾는다.
 */
public final class MinutesBody {

  /** 넣는 방식 — FILL: 틀을 채움, ADD: 한 단계 낮은 제목으로 새 틀 추가, REPLACE: 근거 있는 항목만 새 항목으로 바꿈. */
  enum Mode {
    FILL,
    ADD,
    REPLACE
  }

  /** 조립 결과 — 새 본문과, 이번에 만든 사실 줄(다음 바꾸기에서 사람이 고쳤는지 비교하는 기준). */
  record Composed(String body, List<String> factLines) {}

  /** 항목 한 줄에 다는 근거 링크 수 — 녹음마다 하나는 이 수를 넘어도 남긴다({@link #shownRefs}). */
  private static final int MAX_REFS = 3;

  /** 근거 링크 「[▶ 18:42](/wiki/recordings/7?t=1122)」 — 정규화로 붙은 역슬래시·절대 주소도 받는다. */
  private static final Pattern EVIDENCE =
      Pattern.compile("▶[^\\]\\n]*\\]\\((?:https?://[^/\\s)]+)?/wiki/recordings/(\\d+)[^)\\n]*\\)");

  /** 절대 주소로 바뀐 근거 링크 — 이미 넣었는지 비교할 때 상대 주소로 되돌린다({@link #landed}). */
  private static final Pattern ABSOLUTE_EVIDENCE =
      Pattern.compile("\\]\\(https?://[^/\\s)]+/wiki/recordings/");

  private static final Pattern HEADING =
      Pattern.compile("^ {0,3}(#{1,6})[ \\t]+(.*?)(?:[ \\t]+#+)?[ \\t]*$");
  private static final Pattern FENCE = Pattern.compile("^ {0,3}(`{3,}|~{3,})(.*)$");
  private static final Pattern FACT = Pattern.compile("^\\s*[-*+]\\s*(일시|장소|참석)\\s*:.*$");
  private static final Pattern LIST_MARK = Pattern.compile("^\\s*[-*+]\\s*");
  private static final List<String> FACT_LABELS = List.of("일시", "장소", "참석");

  /** 순서 목록 표식(숫자 + 「.」) — 항목 글이 이것으로 시작하면 「.」 을 이스케이프한다. */
  private static final Pattern ORDERED_MARK = Pattern.compile("(\\d{1,9})\\.");

  /** AI 항목 글에서 이스케이프하는 문자. */
  private static final String ITEM_SPECIALS = "\\`*_[]<>()#~|!";

  /** 사실 줄 값에서 이스케이프하는 문자 — 괄호는 뺀다({@link #factText}). */
  private static final String FACT_SPECIALS = "\\`*_[]<>#~|!";

  /** 마크다운 역슬래시 이스케이프 한 글자. */
  private static final Pattern BACKSLASH_ESCAPE = Pattern.compile("\\\\(\\p{Punct})");

  private MinutesBody() {}

  /**
   * 본문을 한 번 읽어 본 회의록 흔적.
   *
   * @param referenced 본문 전체에서 근거 링크가 가리키는 녹음 id
   * @param lastTemplate 마지막 틀 안의 근거 링크가 가리키는 녹음 id(틀이 없으면 빈 집합)
   */
  record Scan(Set<Long> referenced, Set<Long> lastTemplate) {

    /** 마지막 틀 안에 근거 링크가 있으면 true — 이 노트에 회의록이 들어가 있다는 뜻. */
    boolean hasMinutes() {
      return !lastTemplate.isEmpty();
    }
  }

  /** 본문을 한 번만 나눠 근거 링크를 찾는다 — 상태 조회마다 같은 본문을 여러 번 나누지 않게. */
  static Scan scan(String body) {
    List<String> lines = split(body);
    boolean[] fenced = fenced(lines);
    Template t = findLastTemplate(lines, fenced);
    return new Scan(
        recordingsIn(lines, fenced, 0, lines.size()),
        t == null ? new LinkedHashSet<>() : recordingsIn(lines, fenced, t.agenda, t.end));
  }

  /** 마지막 틀 안에 근거 링크가 있으면 true — 이 노트에 회의록이 들어가 있다는 뜻. */
  static boolean hasMinutes(String body) {
    return scan(body).hasMinutes();
  }

  /** 본문 전체에서 근거 링크가 가리키는 녹음 id. */
  static Set<Long> referencedRecordings(String body) {
    return scan(body).referenced();
  }

  /** 마지막 틀 안의 근거 링크가 가리키는 녹음 id. 틀이 없으면 빈 집합. */
  static Set<Long> lastTemplateRecordings(String body) {
    return scan(body).lastTemplate();
  }

  /**
   * 본문에 회의록 항목을 넣은 새 본문을 만든다. 틀이 없거나 ADD 면 맨 아래에 새 틀을 붙이고, 아니면 마지막 틀 안에 넣는다.
   *
   * @param addTitle ADD 일 때 새 틀 위에 붙일 제목 글자(예: 「회의록 · 12월 22일 15:10」)
   * @param previousFactLines 지난번에 만든 사실 줄 — 지금 줄이 이것과 같으면 사람이 안 고친 줄이라 새 값으로 바꾼다
   * @param replacing 틀 안에서 걷어 낼 항목의 녹음 — 이 녹음을 근거로 대는 항목만 지운다. 바꾸기는 다시 뽑는 녹음을 넘기고(다시 뽑지 않는 녹음 — 그새
   *     지웠거나 변환에 실패해 못 쓰게 된 것 — 의 항목까지 지우면 그 결정·할 일이 말없이 사라진다), 채우기·새로 추가는 빈 집합을 넘긴다(아무것도 걷어 내지
   *     않는다)
   */
  static Composed compose(
      String body,
      Mode mode,
      MinutesFacts facts,
      List<MinutesItem> items,
      String addTitle,
      List<String> previousFactLines,
      Set<Long> replacing) {
    List<String> factLines = factLines(facts);
    List<String> lines = split(body);
    Template t = mode == Mode.ADD ? null : findLastTemplate(lines, fenced(lines));
    if (t == null) {
      return new Composed(
          appendNewBlock(body == null ? "" : body, mode, addTitle, factLines, items), factLines);
    }
    fillTemplate(lines, t, replacing, items);
    mergeFacts(
        lines, t.agenda, factLines, previousFactLines == null ? List.of() : previousFactLines);
    return new Composed(String.join("\n", lines), factLines);
  }

  // ---------------------------------------------------------------- 틀 찾기

  /** 찾은 틀 — 각 제목 줄 번호(check 는 없으면 -1)와 틀 끝(다음 같거나 높은 제목 줄, 없으면 줄 수). */
  private static final class Template {
    int level;
    int agenda;
    int decision;
    int todo;
    int check = -1;
    int end;
  }

  private record Heading(int idx, int level, String title) {}

  /**
   * 줄마다 코드 울타리(여닫는 줄 포함) 안인지 — 제목 찾기와 근거 링크 세기가 같은 규칙을 쓴다. 코드 예시 속 「## 안건」 이나 근거 링크는 본문에 쓴 틀·근거가
   * 아니다.
   */
  private static boolean[] fenced(List<String> lines) {
    boolean[] out = new boolean[lines.size()];
    char fenceChar = 0;
    int fenceLen = 0;
    for (int i = 0; i < lines.size(); i++) {
      Matcher f = FENCE.matcher(lines.get(i));
      if (f.matches()) {
        String run = f.group(1);
        if (fenceChar == 0) {
          fenceChar = run.charAt(0);
          fenceLen = run.length();
          out[i] = true;
          continue;
        } else if (run.charAt(0) == fenceChar && run.length() >= fenceLen && f.group(2).isBlank()) {
          fenceChar = 0;
          out[i] = true;
          continue;
        }
      }
      out[i] = fenceChar != 0;
    }
    return out;
  }

  /** 코드 울타리 밖의 제목들 — fenced 는 {@link #fenced}(lines) 결과(부르는 쪽이 한 번만 계산해 넘긴다). */
  private static List<Heading> headings(List<String> lines, boolean[] fenced) {
    List<Heading> out = new ArrayList<>();
    for (int i = 0; i < lines.size(); i++) {
      if (fenced[i]) continue;
      Matcher h = HEADING.matcher(lines.get(i));
      if (h.matches()) out.add(new Heading(i, h.group(1).length(), h.group(2).trim()));
    }
    return out;
  }

  /** 같은 수준의 안건·결정·할 일(·확인 필요) 제목이 순서대로 있는 마지막 묶음. 더 깊은 제목은 사이에 있어도 된다. */
  private static Template findLastTemplate(List<String> lines, boolean[] fenced) {
    List<Heading> hs = headings(lines, fenced);
    Template found = null;
    for (int k = 0; k < hs.size(); k++) {
      Heading a = hs.get(k);
      if (!a.title.equals(Section.AGENDA.label())) continue;
      int level = a.level;
      int d = nextAtOrAbove(hs, k, level);
      if (d < 0 || !is(hs.get(d), level, Section.DECISION)) continue;
      int td = nextAtOrAbove(hs, d, level);
      if (td < 0 || !is(hs.get(td), level, Section.TODO)) continue;
      Template t = new Template();
      t.level = level;
      t.agenda = a.idx;
      t.decision = hs.get(d).idx;
      t.todo = hs.get(td).idx;
      int next = nextAtOrAbove(hs, td, level);
      if (next >= 0 && is(hs.get(next), level, Section.CHECK)) {
        t.check = hs.get(next).idx;
        next = nextAtOrAbove(hs, next, level);
      }
      t.end = next < 0 ? lines.size() : hs.get(next).idx;
      found = t;
    }
    return found;
  }

  private static int nextAtOrAbove(List<Heading> hs, int from, int level) {
    for (int j = from + 1; j < hs.size(); j++) if (hs.get(j).level <= level) return j;
    return -1;
  }

  private static boolean is(Heading h, int level, Section s) {
    return h.level == level && h.title.equals(s.label());
  }

  // ---------------------------------------------------------------- 틀 채우기

  /**
   * 마지막 틀의 각 제목 아래에 항목을 넣는다. 뒤 제목부터 처리해 앞 제목의 줄 번호가 밀리지 않게 한다.
   *
   * @param replace 걷어 낼 항목의 녹음({@link #compose} 의 replacing). 비었으면 걷어 내지 않는다
   */
  private static void fillTemplate(
      List<String> lines, Template t, Set<Long> replace, List<MinutesItem> items) {
    List<String> checkItems = itemLines(items, Section.CHECK);
    if (t.check < 0 && !checkItems.isEmpty()) {
      // 틀에 「확인 필요」 제목이 없으면 틀 끝에 만든다.
      List<String> ins = new ArrayList<>();
      if (t.end > 0 && !lines.get(t.end - 1).isBlank()) ins.add("");
      ins.add("#".repeat(t.level) + " " + Section.CHECK.label());
      t.check = t.end + ins.size() - 1;
      lines.addAll(t.end, ins);
      t.end += ins.size();
    }
    if (t.check >= 0) editSection(lines, t.check, t.end, checkItems, replace);
    editSection(
        lines, t.todo, t.check >= 0 ? t.check : t.end, itemLines(items, Section.TODO), replace);
    editSection(lines, t.decision, t.todo, itemLines(items, Section.DECISION), replace);
    editSection(lines, t.agenda, t.decision, itemLines(items, Section.AGENDA), replace);
  }

  /** 제목 줄(heading) 아래 [heading+1, end) 에서 replace 녹음의 근거 항목을 걷어내고 새 항목을 마지막 내용 뒤에 붙인다. */
  private static void editSection(
      List<String> lines, int heading, int end, List<String> items, Set<Long> replace) {
    int a = heading + 1;
    List<String> sub = new ArrayList<>(lines.subList(a, end));
    boolean removed = false;
    if (!replace.isEmpty()) {
      List<String> kept = removeEvidenceItems(sub, replace);
      removed = kept.size() != sub.size() || !kept.equals(sub);
      if (removed) sub = collapseBlanks(kept);
    }
    if (items.isEmpty() && !removed) return;
    boolean nextHeadingFollows = end < lines.size();
    List<String> out = new ArrayList<>();
    int last = -1;
    for (int i = 0; i < sub.size(); i++) if (!sub.get(i).isBlank()) last = i;
    if (items.isEmpty()) {
      out = sub;
    } else if (last < 0) {
      out.add("");
      out.addAll(items);
      if (nextHeadingFollows) out.add("");
    } else {
      out.addAll(sub.subList(0, last + 1));
      out.addAll(items);
      out.addAll(sub.subList(last + 1, sub.size()));
      if (last + 1 == sub.size() && nextHeadingFollows) out.add("");
    }
    lines.subList(a, end).clear();
    lines.addAll(a, out);
  }

  /** 줄이 replacing 의 녹음을 근거로 대는지 — 바꾸기가 걷어 낼 줄. */
  private static boolean cites(String line, Set<Long> replacing) {
    Matcher m = EVIDENCE.matcher(line);
    while (m.find()) {
      if (replacing.contains(Long.parseLong(m.group(1)))) return true;
    }
    return false;
  }

  /**
   * 걷어 낼 녹음(replacing)의 근거 링크가 든 목록 줄과 그 아래 더 들여쓴 줄 중 그런 근거 줄을 지운다. 근거 없는 사람 줄은 부모 항목만큼 한 단계
   * 올려(내어쓰기) 남긴다. 지운 항목의 범위는 들여쓰기가 그 항목 이하인 첫 비빈 줄 앞까지다 — 사이에 빈 줄이 있어도 자식 줄을 고아로 남기지 않는다.
   */
  private static List<String> removeEvidenceItems(List<String> sub, Set<Long> replacing) {
    List<String> out = new ArrayList<>();
    int skipIndent = -1; // 지운 항목의 들여쓰기 — 이보다 깊은 줄이 그 아래 줄이다
    int delta = 0;
    for (int i = 0; i < sub.size(); i++) {
      String line = sub.get(i);
      if (line.isBlank()) {
        // 빈 줄로는 지운 항목이 끝나지 않는다 — 빈 줄 뒤에도 더 들여 쓴 줄은 그 항목의 자식이다. 항목은 들여쓰기가 skipIndent 이하인 첫
        // 비빈 줄에서 끝난다(아래).
        out.add(line);
        continue;
      }
      int ind = indent(line);
      if (skipIndent >= 0 && ind > skipIndent) {
        if (cites(line, replacing)) continue;
        out.add(outdent(line, delta));
        continue;
      }
      skipIndent = -1;
      if (isListLine(line) && cites(line, replacing)) {
        skipIndent = ind;
        int minChild = Integer.MAX_VALUE;
        for (int j = i + 1; j < sub.size(); j++) {
          String c = sub.get(j);
          if (c.isBlank()) continue; // 빈 줄을 건너 그 뒤 자식 줄까지 본다
          if (indent(c) <= ind) break;
          minChild = Math.min(minChild, indent(c));
        }
        delta = minChild == Integer.MAX_VALUE ? 0 : minChild - ind;
        continue;
      }
      out.add(line);
    }
    return out;
  }

  private static List<String> collapseBlanks(List<String> in) {
    List<String> out = new ArrayList<>();
    for (String l : in) {
      if (l.isBlank() && !out.isEmpty() && out.get(out.size() - 1).isBlank()) continue;
      out.add(l);
    }
    return out;
  }

  private static boolean isListLine(String line) {
    return LIST_MARK.matcher(line).find()
        && line.stripLeading().length() > 1
        && "-*+".indexOf(line.stripLeading().charAt(0)) >= 0
        && Character.isWhitespace(line.stripLeading().charAt(1));
  }

  private static int indent(String line) {
    int cols = 0;
    for (int k = 0; k < line.length(); k++) {
      char c = line.charAt(k);
      if (c == ' ') cols++;
      else if (c == '\t') cols += 4; // 탭은 네 칸으로 센다
      else break;
    }
    return cols;
  }

  /** 앞 공백을 amount 칸만큼 덜어낸다(탭은 하나를 한 칸 단위 4 로 센다). */
  private static String outdent(String line, int amount) {
    int removed = 0;
    int i = 0;
    while (i < line.length() && removed < amount) {
      char c = line.charAt(i);
      if (c == ' ') removed++;
      else if (c == '\t') removed += 4;
      else break;
      i++;
    }
    return line.substring(i);
  }

  // ---------------------------------------------------------------- 사실 줄

  /** 사실 줄(일시·장소·참석) — 비어 있는 값은 줄째 뺀다. */
  private static List<String> factLines(MinutesFacts facts) {
    List<String> out = new ArrayList<>();
    if (facts == null) return out;
    if (facts.when() != null && !facts.when().isBlank()) out.add("- 일시: " + factText(facts.when()));
    if (facts.place() != null && !facts.place().isBlank()) {
      out.add("- 장소: " + factText(facts.place()));
    }
    if (facts.attendees() != null) {
      List<String> names =
          facts.attendees().stream()
              .filter(n -> n != null && !n.isBlank())
              .map(MinutesBody::factText)
              .toList();
      if (!names.isEmpty()) out.add("- 참석: " + String.join(", ", names));
    }
    return out;
  }

  /**
   * 사실 줄 값 — 일정 제목·장소·이름은 사람이 쓴 글이라 링크·HTML·멘션이 될 수 있어 서식 문자를 이스케이프한다. 괄호는 그대로 둔다 — 「[」 를 이스케이프해
   * 링크가 될 수 없고, 「12월 22일 (화)」 처럼 틀(meetingNote.ts)과 같은 글자로 남아야 사람이 고쳤는지 비교할 수 있다.
   */
  private static String factText(String s) {
    return escape(flat(s), FACT_SPECIALS);
  }

  private static String flat(String s) {
    return s.strip().replaceAll("\\s*\\R\\s*", " ");
  }

  /**
   * 틀 바로 위 사실 줄을 새 값과 합친다 — 사람이 쓴 줄은 하나도 지우지 않는다. 이름마다 첫 줄만 비교해, 지난번에 만든 그대로이고 새 값과 다르면 그 줄만 새 값으로
   * 바꾸고, 그 밖에는(새 값과 같거나 사람이 고친 줄) 둔다. 같은 이름의 둘째 줄부터(예: 「- 참석: (외부) 박」)는 사람이 더한 줄이라 그대로 둔다. 본문에 없는
   * 이름의 새 줄만 사실 줄 묶음 끝에 더하고, 묶음이 없으면 틀 위에 새로 넣는다.
   */
  private static void mergeFacts(
      List<String> lines, int agendaIdx, List<String> newLines, List<String> previous) {
    int end = agendaIdx;
    while (end > 0 && lines.get(end - 1).isBlank()) end--;
    int start = end;
    while (start > 0 && FACT.matcher(lines.get(start - 1)).matches()) start--;
    List<String> missing = new ArrayList<>();
    for (String label : FACT_LABELS) {
      String nw = firstWithLabel(newLines, label);
      if (nw == null) continue;
      int at = indexWithLabel(lines, start, end, label);
      if (at < 0) {
        missing.add(nw);
        continue;
      }
      String ex = lines.get(at);
      String prev = firstWithLabel(previous, label);
      if (!norm(ex).equals(norm(nw)) && prev != null && norm(ex).equals(norm(prev))) {
        lines.set(at, nw); // 그 줄 하나만 바꾼다 — 줄 수가 그대로라 start·end 가 밀리지 않는다.
      }
    }
    if (missing.isEmpty()) return;
    if (start == end) {
      List<String> ins = new ArrayList<>();
      if (agendaIdx > 0 && !lines.get(agendaIdx - 1).isBlank()) ins.add("");
      ins.addAll(missing);
      ins.add("");
      lines.addAll(agendaIdx, ins);
    } else {
      lines.addAll(end, missing);
    }
  }

  /** 줄들 중 그 이름(일시·장소·참석)의 첫 사실 줄. 없으면 null. */
  private static String firstWithLabel(List<String> in, String label) {
    int i = indexWithLabel(in, 0, in.size(), label);
    return i < 0 ? null : in.get(i);
  }

  /** [from, to) 줄 중 그 이름(일시·장소·참석)의 첫 사실 줄 번호. 없으면 -1. */
  private static int indexWithLabel(List<String> in, int from, int to, String label) {
    for (int i = from; i < to; i++) if (labelOf(in.get(i)).equals(label)) return i;
    return -1;
  }

  private static String labelOf(String line) {
    Matcher m = FACT.matcher(line);
    return m.matches() ? m.group(1) : "";
  }

  private static String norm(String line) {
    // 동기화 서버가 필요 없는 이스케이프를 걷어 내도 같은 줄로 보도록 역슬래시 이스케이프를 풀어 비교한다.
    return BACKSLASH_ESCAPE
        .matcher(LIST_MARK.matcher(line).replaceFirst("- ").strip())
        .replaceAll("$1");
  }

  // ---------------------------------------------------------------- 새 틀 붙이기

  /** 본문 맨 아래에 새 틀을 붙인다. ADD 는 「## 제목」 아래 한 단계 낮은 제목, 그 밖에는 ## 제목의 틀. */
  private static String appendNewBlock(
      String body, Mode mode, String addTitle, List<String> factLines, List<MinutesItem> items) {
    boolean add = mode == Mode.ADD;
    String mark = add ? "###" : "##";
    List<String> block = new ArrayList<>();
    if (add) {
      block.add("## " + (addTitle == null || addTitle.isBlank() ? "회의록" : flat(addTitle)));
      block.add("");
    }
    if (!factLines.isEmpty()) {
      block.addAll(factLines);
      block.add("");
    }
    for (Section s : Section.values()) {
      List<String> its = itemLines(items, s);
      if (s == Section.CHECK && its.isEmpty()) continue;
      block.add(mark + " " + s.label());
      block.add("");
      if (!its.isEmpty()) {
        block.addAll(its);
        block.add("");
      }
    }
    String text = String.join("\n", block).stripTrailing();
    String head = body.stripTrailing();
    return head.isEmpty() ? text : head + "\n\n" + text;
  }

  // ---------------------------------------------------------------- 항목 한 줄

  private static List<String> itemLines(List<MinutesItem> items, Section section) {
    List<String> out = new ArrayList<>();
    if (items == null) return out;
    for (MinutesItem it : items) if (it.section() == section) out.add(itemLine(it));
    return out;
  }

  /**
   * 「- 내용 · 담당 · 기한 [▶ 18:42](/wiki/recordings/7?t=1122)」 — 없는 담당·기한은 뺀다. AI 글은 글자로만 들어가게 이스케이프한다.
   */
  private static String itemLine(MinutesItem it) {
    StringBuilder sb = new StringBuilder("- ").append(literal(it.text()));
    if (it.owner() != null && !it.owner().isBlank()) sb.append(" · ").append(literal(it.owner()));
    if (it.due() != null && !it.due().isBlank()) sb.append(" · ").append(literal(it.due()));
    for (EvidenceRef r : shownRefs(it.refs())) {
      long sec = r.startMs() / 1000;
      sb.append(" [▶ ")
          .append(clock(sec))
          .append("](/wiki/recordings/")
          .append(r.recordingId())
          .append("?t=")
          .append(sec)
          .append(")");
    }
    return sb.toString();
  }

  /**
   * 줄에 달 근거 — 앞에서 {@value #MAX_REFS}개까지, 그 뒤로는 아직 링크가 없는 녹음의 첫 근거만. 본문의 링크로 「쓴 녹음」 을 세므로({@link
   * #scan}) 근거로 쓴 녹음의 링크가 하나도 없으면 안 쓴 녹음으로 보여 「새로 추가」 가 같은 내용을 또 넣는다.
   */
  private static List<EvidenceRef> shownRefs(List<EvidenceRef> refs) {
    List<EvidenceRef> out = new ArrayList<>();
    if (refs == null) return out;
    Set<Long> linked = new HashSet<>();
    for (EvidenceRef r : refs) {
      if (linked.add(r.recordingId()) || out.size() < MAX_REFS) out.add(r);
    }
    return out;
  }

  private static String clock(long sec) {
    long h = sec / 3600;
    long m = (sec % 3600) / 60;
    long s = sec % 60;
    return h > 0 ? String.format("%d:%02d:%02d", h, m, s) : String.format("%d:%02d", m, s);
  }

  /** 한 줄로 펴고 마크다운·HTML·링크 문자를 역슬래시로 이스케이프한다 — 어떤 글도 서식·링크·멘션이 되지 않게. */
  private static String literal(String text) {
    return listSafe(escape(text == null ? "" : flat(text), ITEM_SPECIALS));
  }

  /** 맨 앞의 「- 」·「+ 」·「1. 」 이 「- 」 뒤에서 중첩 목록이 되지 않게 표식 문자를 이스케이프한다(「*」·「1)」 은 이미 이스케이프된다). */
  private static String listSafe(String s) {
    if (s.startsWith("-") || s.startsWith("+")) return "\\" + s;
    Matcher m = ORDERED_MARK.matcher(s);
    return m.lookingAt() ? m.group(1) + "\\." + s.substring(m.end()) : s;
  }

  /** specials 의 문자와 「://」 의 「:」(맨 주소 자동 링크) 앞에 역슬래시를 붙인다. */
  private static String escape(String s, String specials) {
    StringBuilder sb = new StringBuilder();
    for (int i = 0; i < s.length(); i++) {
      char c = s.charAt(i);
      if (specials.indexOf(c) >= 0 || (c == ':' && s.startsWith("//", i + 1))) sb.append('\\');
      sb.append(c);
    }
    return sb.toString();
  }

  // ---------------------------------------------------------------- 이미 넣었나

  /**
   * 이 작업의 결과(base → next)가 이미 지금 본문(current)에 들어 있는지 — 결과를 모르는 넣기(응답을 잃은 병합, 넣은 뒤 기록 실패)를 다시 보내거나
   * 실패로 끝내기 전에 본다. 판정은 next 가 새로 넣은 항목 줄(근거 링크가 든 목록 줄 중 base 에 없는 것)이 지금 본문에 하나라도 있는지다 — 녹음 링크만 보면
   * base 에 같은 녹음의 옛 항목이 있는 바꾸기를 틀리게 보고, 본문 전체 비교는 그사이 동료가 한 줄만 고쳐도 틀린다. 동기화 서버가 목록 표식·이스케이프·링크 주소를
   * 정규화해도 같은 줄로 본다. 새로 넣은 항목 줄이 없으면(같은 항목으로 바꾼 바꾸기) 본문이 next 와 같을 때만 넣은 것으로 본다.
   */
  static boolean landed(String base, String next, String current) {
    if (next == null || current == null) return false;
    Set<String> added = addedKeys(base, next);
    if (added.isEmpty()) return next.strip().equals(current.strip());
    return !Collections.disjoint(added, itemKeys(current));
  }

  /**
   * 이 작업(base → next)이 이미 본문에서 되돌려졌는지 — 결과를 모르는 되돌리기(응답을 잃은 병합)를 실패로 끝내기 전에 본다. 지금 본문(current)이 넣기
   * 전 본문과 같거나, 되돌리기 직전(before)에는 있던 이 작업의 항목 줄이 지금은 하나도 없으면 되돌린 것이다. 직전에도 없었으면(사람이 먼저 지움) 없다는 것만으로는
   * 되돌렸다고 볼 수 없다 — 제목·사실 줄이 남아 있을 수 있다.
   *
   * @param before 되돌리기 직전 본문. 병합이 거절된 것이 분명하면 null — 그때는 넣기 전 본문과 같은지만 본다
   */
  static boolean reverted(String base, String next, String before, String current) {
    if (base == null || next == null || current == null) return false;
    if (base.strip().equals(current.strip())) return true;
    if (before == null) return false;
    Set<String> added = addedKeys(base, next);
    return !Collections.disjoint(added, itemKeys(before))
        && Collections.disjoint(added, itemKeys(current));
  }

  /** next 가 base 에 새로 넣은 항목 줄(비교용 글자). */
  private static Set<String> addedKeys(String base, String next) {
    Set<String> added = itemKeys(next);
    added.removeAll(itemKeys(base));
    return added;
  }

  /** 본문의 항목 줄(코드 울타리 밖, 근거 링크가 든 목록 줄)을 비교용 글자로. */
  private static Set<String> itemKeys(String body) {
    Set<String> out = new HashSet<>();
    List<String> lines = split(body);
    boolean[] fenced = fenced(lines);
    for (int i = 0; i < lines.size(); i++) {
      String line = lines.get(i);
      if (fenced[i] || !isListLine(line) || !EVIDENCE.matcher(line).find()) continue;
      out.add(ABSOLUTE_EVIDENCE.matcher(norm(line)).replaceAll("](/wiki/recordings/"));
    }
    return out;
  }

  // ---------------------------------------------------------------- 공통

  private static List<String> split(String body) {
    return new ArrayList<>(List.of((body == null ? "" : body).split("\n", -1)));
  }

  /** [from, to) 줄의 근거 링크가 가리키는 녹음 id — 코드 울타리 안은 건너뛴다({@link #fenced}). */
  private static Set<Long> recordingsIn(List<String> lines, boolean[] fenced, int from, int to) {
    Set<Long> out = new LinkedHashSet<>();
    for (int i = from; i < to && i < lines.size(); i++) {
      if (fenced[i]) continue;
      Matcher m = EVIDENCE.matcher(lines.get(i));
      while (m.find()) out.add(Long.parseLong(m.group(1)));
    }
    return out;
  }
}
