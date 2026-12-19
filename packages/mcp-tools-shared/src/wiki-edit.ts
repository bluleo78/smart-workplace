// src/wiki-edit.ts — 노트 마크다운 부분 읽기·수정용 순수 함수(WP-2505). 줄 단위 제목 해석기·찾아 바꾸기/섹션 교체 적용기·줄 차이 계산.
// 의존성 없이 줄 단위로만 다룬다(제목은 코드 펜스 밖의 ATX 제목 `#`~`######` 줄만 본다). 하위 「목차·섹션·줄 범위 읽기」(WP-2506)도 같은 해석기를 쓴다.

/** 한 번의 edit — 찾아 바꾸기(oldText→newText) 또는 섹션 통째 교체(section→content). */
export type WikiEdit = { oldText: string; newText: string } | { section: string; content: string };

/** 본문에서 찾은 제목 한 줄 — line 은 1부터 센 줄 번호다. */
export interface WikiHeading {
  level: number;
  title: string;
  line: number;
}

/** 코드 펜스 여는 줄(``` 또는 ~~~ 3개 이상, 앞 공백 3칸까지) — 닫는 줄은 같은 글자를 같거나 더 많이 쓴 줄이다. */
const FENCE_OPEN = /^ {0,3}(`{3,}|~{3,})/;
/** ATX 제목 — 공백 3칸까지 들여쓰기, # 1~6개, 공백, 제목 글자(끝의 닫는 # 은 뺀다). */
// 제목 글자가 없는 빈 제목(`##` 만 있는 줄)도 경계다. `#태그` 처럼 # 뒤에 바로 글자가 오면 제목이 아니다.
const ATX_HEADING = /^ {0,3}(#{1,6})(?:[ \t]+(.*?))?[ \t]*$/;
/** 제목 글자 끝의 닫는 # 을 걷어 낸다 — `## 일정 ##` 은 `일정`, 여는 # 바로 뒤의 `## #` 는 닫는 # 만 있는 빈 제목이다. */
function stripClosing(s: string): string {
  const t = s.trim();
  return /^#+$/.test(t) ? '' : t.replace(/[ \t]+#+$/, '').trim();
}
/** setext 제목의 밑줄 줄(`===`·`---`) — 바로 위가 일반 문단 줄일 때만 제목 표시다. */
const SETEXT_UNDERLINE = /^ {0,3}(=+|-+)[ \t]*$/;
/** 목록·인용 줄 — 뒤에 빈 줄 없이 이어지는 글은 게으른 이어짐이라 같은 블록이고, 그 뒤 `---` 는 setext 제목이 아니다. */
const LAZY_CONTAINER = /^\s*(?:[-*+]|\d+[.)])(?:[ \t]|$)|^\s*>/;
/** 문단이 될 수 없는 줄(목록·인용·표·들여쓴 코드·가로줄) — setext 제목의 글이 못 된다. */
const NOT_PARAGRAPH = /^(?: {4,}|\t|\s*(?:[-*+]|\d+[.)])(?:[ \t]|$)|\s*>|\s*\||\s*(?:[-*_][ \t]*){3,}$)/;

/** 줄 목록에서 코드 펜스 밖의 ATX 제목을 모두 찾는다(줄 번호는 1부터). */
export function parseHeadings(lines: readonly string[]): WikiHeading[] {
  const headings: WikiHeading[] = [];
  let fence: { char: string; len: number } | null = null;
  // 지금 이어지는 일반 문단(setext 제목 후보) — 첫 줄 번호(0부터)와 줄 글들. 여러 줄 문단은 첫 줄부터 제목이다.
  let paragraph: { start: number; texts: string[] } | null = null;
  let inContainer = false; // 목록·인용 블록 안(빈 줄 전까지) — 게으른 이어짐 줄은 문단이 아니다
  lines.forEach((rawText, i) => {
    const text = rawText.replace(/\r$/, ''); // CRLF 본문도 같은 규칙으로 본다
    const open = FENCE_OPEN.exec(text);
    if (fence) {
      // 닫는 펜스: 같은 글자 3개 이상 + 열 때보다 짧지 않고 뒤에 글자가 없다.
      const close = /^ {0,3}(`{3,}|~{3,})[ \t]*$/.exec(text);
      if (close && close[1][0] === fence.char && close[1].length >= fence.len) fence = null;
      return;
    }
    if (open) {
      fence = { char: open[1][0], len: open[1].length };
      paragraph = null;
      inContainer = false;
      return;
    }
    const m = ATX_HEADING.exec(text);
    if (m) {
      headings.push({ level: m[1].length, title: stripClosing(m[2] ?? ''), line: i + 1 });
      paragraph = null;
      inContainer = false;
      return;
    }
    const underline = SETEXT_UNDERLINE.exec(text);
    if (underline && paragraph !== null) {
      // setext 제목 — 문단의 첫 줄부터 밑줄 바로 위까지가 제목이다(여러 줄 문단도 한 제목).
      headings.push({ level: underline[1][0] === '=' ? 1 : 2, title: paragraph.texts.join(' '), line: paragraph.start + 1 });
      paragraph = null;
      return;
    }
    if (text.trim() === '') {
      paragraph = null;
      inContainer = false;
    } else if (LAZY_CONTAINER.test(text)) {
      paragraph = null;
      inContainer = true;
    } else if (NOT_PARAGRAPH.test(text) || inContainer) {
      paragraph = null;
    } else if (paragraph) {
      paragraph.texts.push(text.trim());
    } else {
      paragraph = { start: i, texts: [text.trim()] };
    }
  });
  return headings;
}

/** 줄 목록에서 제목 하나가 차지하는 구간 [start, end) (0부터, end 는 같은 단계 이하 다음 제목 줄 또는 끝). */
export function sectionRange(lines: readonly string[], headings: readonly WikiHeading[], heading: WikiHeading): [number, number] {
  const next = headings.find((h) => h.line > heading.line && h.level <= heading.level);
  return [heading.line - 1, next ? next.line - 1 : lines.length];
}

/** edits 로 받은 section 값(`## 일정` 또는 `일정`)에 맞는 제목을 모두 찾는다 — 단계(#)를 적었으면 단계까지, 안 적었으면 제목 글자만 본다. */
export function findSectionHeadings(headings: readonly WikiHeading[], section: string): WikiHeading[] {
  const wanted = section.trim();
  // 요청 값 끝의 닫는 # 은 걷어 낸다(`## 일정 ##` 도 `## 일정` 제목에 맞는다).
  const m = /^(#{1,6})(?:[ \t]+(.*))?$/.exec(wanted);
  const strip = stripClosing;
  return m
    ? headings.filter((h) => h.level === m[1].length && h.title === strip(m[2] ?? ''))
    : headings.filter((h) => h.title === strip(wanted));
}

/** 목차 한 항목 — line 은 1부터 센 제목 줄, lines 는 그 섹션(하위 제목 포함)이 차지하는 줄 수다. */
export interface OutlineEntry {
  level: number;
  title: string;
  line: number;
  lines: number;
}

/** 본문 줄 수 — 빈 본문은 0(''.split 은 1을 주므로 따로 본다). */
function countLines(body: string): number {
  return body === '' ? 0 : body.split('\n').length;
}

/** 본문의 목차 — 코드 펜스 밖 제목마다 줄 번호와 섹션 크기(sectionRange 와 같은 기준)를 담는다. 긴 노트를 통째로 읽기 전에 훑는 용도다. */
export function buildOutline(body: string): { totalLines: number; headings: OutlineEntry[] } {
  const lines = body.split('\n');
  const headings = parseHeadings(lines);
  return {
    totalLines: countLines(body),
    headings: headings.map((h) => {
      const [start, end] = sectionRange(lines, headings, h);
      return { level: h.level, title: h.title, line: h.line, lines: end - start };
    }),
  };
}

/**
 * 제목 하나가 차지하는 섹션을 읽는다 — 제목 줄부터 같은 단계 이하 다음 제목 전까지(하위 제목 포함). startLine·endLine 은 1부터, 끝 포함이다.
 * 제목이 없거나 둘 이상에 맞으면 던진다(applyWikiEdits 의 section 과 같은 해석, 저장 문구만 뺀다).
 */
export function readSection(body: string, section: string): { startLine: number; endLine: number; text: string } {
  const lines = body.split('\n');
  const headings = parseHeadings(lines);
  const found = findSectionHeadings(headings, section);
  if (found.length === 0) {
    throw new Error(`제목 '${section}' 을 찾지 못했습니다 — 목차(outline)로 제목 줄을 확인해 그대로 옮기세요.`);
  }
  if (found.length > 1) {
    throw new Error(`제목 '${section}' 이 ${found.length}곳에 있습니다(줄 ${found.map((h) => h.line).join(', ')}) — '## 제목' 처럼 단계를 붙이거나 줄 범위로 읽으세요.`);
  }
  const [start, end] = sectionRange(lines, headings, found[0]);
  return { startLine: start + 1, endLine: end, text: stripCr(lines.slice(start, end)).join('\n') };
}

/** 줄 범위를 읽는다 — offset(1부터)에서 limit 줄. 끝을 넘으면 끝까지, 시작이 본문 밖이면 text 는 빈 문자열이다(endLine 은 startLine-1). */
export function readLineRange(body: string, offset: number, limit: number): { totalLines: number; startLine: number; endLine: number; text: string } {
  const totalLines = countLines(body);
  if (totalLines === 0 || offset > totalLines || limit < 1) return { totalLines, startLine: offset, endLine: offset - 1, text: '' };
  const endLine = Math.min(totalLines, offset + limit - 1);
  return { totalLines, startLine: offset, endLine, text: stripCr(body.split('\n').slice(offset - 1, endLine)).join('\n') };
}

/** 돌려주는 줄 끝의 \r(CRLF 본문)을 지운다 — 줄 단위로 읽은 글에 \r 이 남아 모델이 보는 글과 어긋나지 않게 한다. */
function stripCr(lines: string[]): string[] {
  return lines.map((l) => l.replace(/\r$/, ''));
}

/**
 * oldText 의 줄바꿈을 \r?\n 으로 맞춘 정규식으로 겹치는 일치까지 세고, 첫 일치의 위치·길이·그 안의 줄끝들을 돌려준다.
 * 줄바꿈이 섞인 원본(CRLF·LF, HTML 문서에 흔하다 — WP-2631)에서도 부분 읽기(\r 을 뺀 글)로 받은 여러 줄 글이 맞고,
 * CRLF·LF 구간에 같은 구절이 하나씩 있으면 두 번으로 세어 「한 번만」 규칙이 그대로 막는다.
 */
function findOccurrences(text: string, needle: string): { at: number; length: number; eols: string[]; count: number } {
  const pattern = needle
    .split(/\r?\n/)
    .map((part) => part.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))
    .join('\\r?\\n');
  // 줄바꿈으로 시작하는 글은 CRLF 의 \n 자리에서 시작하지 못하게 한다 — 겹치는 일치를 한 글자씩 다시 찾으므로,
  // 막지 않으면 같은 CRLF 를 \r 자리와 \n 자리에서 두 번 맞춰 「2번 나옵니다」로 잘못 거절한다(WP-2631 리뷰).
  const re = new RegExp(/^\r?\n/.test(needle) ? `(?<!\\r)${pattern}` : pattern, 'g');
  let first: RegExpExecArray | null = null;
  let count = 0;
  // 겹치는 일치도 센다(일치 시작+1 부터 다시 찾는다) — 'ab ab ab' 에서 'ab ab' 는 두 번이라 모호하다.
  for (let m = re.exec(text); m !== null; re.lastIndex = m.index + 1, m = re.exec(text)) {
    if (count === 0) first = m;
    count++;
  }
  if (first === null) return { at: -1, length: 0, eols: [], count: 0 };
  return { at: first.index, length: first[0].length, eols: first[0].match(/\r?\n/g) ?? [], count };
}

/** 일치(at, length) 바로 뒤 줄끝, 없으면 바로 앞 줄끝, 둘 다 없으면 LF 를 돌려준다. */
function nearbyEol(text: string, at: number, length: number): string {
  const after = text.slice(at + length).match(/^[^\n]*?(\r?\n)/);
  if (after) return after[1];
  const before = text.slice(0, at).match(/(\r?\n)[^\n]*$/);
  return before ? before[1] : '\n';
}

/**
 * applyWikiEdits 선택 값 — rereadHint 는 oldText 를 못 찾았을 때 오류에 붙일 「다시 읽는 법」이다. HTML 문서는 뽑은 글자(body)가 아니라 원본(includeSource)을 읽어야 해서 호출자가 바꾼다.
 * label·rereadTool 은 노트 말고 다른 곳(이슈 update_issue 의 bodyEdits)이 이 적용기를 쓸 때 오류가 그 입력 이름·그 읽기 도구를 가리키게 한다(WP-3059).
 */
export interface ApplyWikiEditsOptions {
  rereadHint?: string;
  /** 오류 접두사 이름 — `${label}[i]`. 기본 'edits'. */
  label?: string;
  /** 오류가 본문을 다시 읽으라고 안내할 도구 이름. 기본 'get_wiki_page'. rereadHint 를 주지 않으면 그 기본 안내도 이 이름으로 만든다. */
  rereadTool?: string;
}

/**
 * edits 를 앞에서부터 차례로 적용한다 — 앞 edit 이 만든 글을 뒤 edit 이 찾을 수 있다. 하나라도 실패하면 던진다(호출자는 아무것도 저장하지 않는다).
 * oldText 는 그 시점 본문에서 정확히 한 번 나와야 하고, section 은 정확히 한 제목에만 맞아야 한다.
 */
export function applyWikiEdits(body: string, edits: readonly WikiEdit[], options: ApplyWikiEditsOptions = {}): string {
  return applyWikiEditSteps(body, edits, options).at(-1) as string;
}

/** edits 를 차례로 적용하며 거친 본문을 모두 돌려준다 — [원본, edits[0] 뒤, …, 마지막 뒤]. 세기가 edit 별 수를 필요할 때만 다시 쓰게 둔다(WP-2668 리뷰 후속). */
function applyWikiEditSteps(body: string, edits: readonly WikiEdit[], options: ApplyWikiEditsOptions): string[] {
  const steps = [body];
  const label = options.label ?? 'edits';
  const rereadTool = options.rereadTool ?? 'get_wiki_page';
  // 두 안내가 서로 다른 도구를 가리키지 않게 기본 안내는 rereadTool 로 만든다(HTML 문서처럼 다르게 읽어야 하면 호출자가 rereadHint 를 준다).
  const rereadHint = options.rereadHint ?? `${rereadTool} 로 다시 읽고 맞춰 보세요`;
  edits.forEach((edit, i) => steps.push(applyOneWikiEdit(steps[i], edit, `${label}[${i}]`, rereadHint, rereadTool)));
  return steps;
}

/** edit 하나를 적용한 본문을 돌려준다 — 실패하면 label(기본 edits[i])을 붙여 던진다. */
function applyOneWikiEdit(text: string, edit: WikiEdit, label: string, rereadHint: string, rereadTool: string): string {
  if ('oldText' in edit) {
    if (edit.oldText === '') throw new Error(`${label}: oldText 가 비어 있습니다 — 바꿀 글을 넣으세요.`);
    // 줄바꿈은 CRLF·LF 어느 쪽이든 맞춘다 — 부분 읽기는 \r 을 뺀 글을 돌려주므로(stripCr) 받은 여러 줄 글을 그대로 보내도 찾아야 한다.
    const { at, length, eols, count: n } = findOccurrences(text, edit.oldText);
    if (n === 0) throw new Error(`${label}: oldText 를 본문에서 찾지 못했습니다(그사이 다른 사람이 고쳤을 수 있습니다) — ${rereadHint}. 저장하지 않았습니다.`);
    if (n > 1) throw new Error(`${label}: oldText 가 ${n}번 나옵니다 — 앞뒤 글을 더 넣어 한 곳만 맞게 하세요. 저장하지 않았습니다.`);
    // 바꾼 글의 줄끝은 줄마다 원래 자리의 줄끝을 살린다. 원래보다 줄이 많으면 일치 안의 마지막 줄끝, 한 줄 일치면 일치 바로 뒤(없으면 앞) 줄끝을 쓴다
    // — 줄바꿈이 섞인 문서에서 LF 구간에 CRLF 가 끼지 않게(WP-2631 리뷰). 앞뒤에도 줄바꿈이 없으면(한 줄 문서) LF.
    const fallbackEol = eols.at(-1) ?? nearbyEol(text, at, length);
    const newLines = edit.newText.split(/\r?\n/);
    const newText = newLines.map((line, k) => (k === newLines.length - 1 ? line : line + (eols[k] ?? fallbackEol))).join('');
    // 문자열 이어 붙이기로 바꾼다 — String.replace 는 newText 의 $& 같은 패턴을 풀어 버린다.
    return text.slice(0, at) + newText + text.slice(at + length);
  }
  const lines = text.split('\n');
  const headings = parseHeadings(lines);
  const found = findSectionHeadings(headings, edit.section);
  if (found.length === 0) {
    throw new Error(`${label}: 제목 '${edit.section}' 을 찾지 못했습니다 — ${rereadTool} 로 본문을 다시 읽고 제목 줄을 그대로 옮기세요. 저장하지 않았습니다.`);
  }
  if (found.length > 1) {
    throw new Error(
      `${label}: 제목 '${edit.section}' 이 ${found.length}곳에 있습니다(줄 ${found.map((h) => h.line).join(', ')}) — '## 제목' 처럼 단계를 붙이거나 oldText 로 고치세요. 저장하지 않았습니다.`,
    );
  }
  const [start, end] = sectionRange(lines, headings, found[0]);
  // 구간 끝의 빈 줄(다음 제목 앞 간격)은 섹션 내용이 아니라 구분이라 남긴다.
  let contentEnd = end;
  // content 가 비면(섹션 지우기) 뒤 빈 줄까지 end 로 함께 지운다 — 앞 섹션과 다음 제목 사이 간격은 앞쪽 빈 줄이 남긴다.
  if (edit.content !== '') while (contentEnd > start + 1 && lines[contentEnd - 1].trim() === '') contentEnd--;
  // 새 내용 끝의 줄바꿈 한 개는 줄 구분이라 뺀다. 줄 끝은 본문 전체로 정한다(CRLF 본문이면 새 줄도 \r 을 붙인다).
  // 다만 본문 맨 끝 줄(뒤에 \n 이 없는 줄)에는 붙이지 않는다 — 끝에 \r 만 남지 않게.
  const eol = text.includes('\r\n') ? '\r' : '';
  const atEnd = contentEnd === lines.length;
  const replacement =
    edit.content === ''
      ? []
      : edit.content
          .replace(/\r?\n$/, '')
          .split(/\r?\n/)
          .map((l, k, all) => (atEnd && k === all.length - 1 ? l : l + eol));
  return [...lines.slice(0, start), ...replacement, ...lines.slice(contentEnd)].join('\n');
}

/**
 * edits 를 적용하고 바뀐 줄 수를 함께 돌려준다 (WP-2668, 리뷰 후속).
 * 먼저 원본→결과 전체 diff 로 센다 — 같은 줄을 다시 고치거나 일부 되돌린 edits 도 실제 바뀐 줄만 센다.
 * 왜 edit 별 합을 남기나: 전체 diff 가 LCS·Myers 상한을 모두 넘어 가운데 전체가 한 덩어리로 떨어지면(아주 긴 노트를 크게 고침)
 *     멀리 떨어진 변경 사이 줄까지 부풀려 세므로, 그때만 edit 마다 센 합을 쓴다(뒤 edit 가 앞 edit 결과를 다시 고치면 두 번 셀 수 있다 — 참고용 수).
 * 적용은 한 번만 한다 — 거친 본문을 남겨 두고, edit 별 수는 전체 diff 가 한 덩어리로 떨어졌을 때만 센다. 적용이 실패하면 applyWikiEdits 와 같이 던진다.
 */
export function applyWikiEditsWithCount(body: string, edits: readonly WikiEdit[], options: ApplyWikiEditsOptions = {}): { text: string; changedLines: number } {
  const steps = applyWikiEditSteps(body, edits, options);
  const text = steps.at(-1) as string;
  if (text === body) return { text, changedLines: 0 };
  const full = diffLinesDetailed(body.split('\n'), text.split('\n'));
  if (full.exact) return { text, changedLines: sumHunkLines(full.hunks) };
  return { text, changedLines: steps.slice(1).reduce((sum, after, i) => sum + countChangedLines(steps[i], after), 0) };
}

/** 줄 차이 한 덩어리 — before[beforeStart, beforeEnd) 가 after[afterStart, afterEnd) 로 바뀌었다(0부터). */
export interface LineHunk {
  beforeStart: number;
  beforeEnd: number;
  afterStart: number;
  afterEnd: number;
}

/** 앞뒤 같은 줄을 뺀 가운데에서 최장 공통 부분열을 구하는 칸 수 상한 — 넘으면 가운데 전체를 한 덩어리로 본다(수천 줄 노트에서 계산이 폭주하지 않게). */
const LCS_CELL_CAP = 4_000_000;

/** Myers 차분이 허용하는 편집 거리(지운 줄 + 더한 줄) 상한 — 탐색 상태를 d 마다 저장해 메모리가 ≈ D² 라서, LCS 표(LCS_CELL_CAP)와 같은 수백만 칸 규모로 묶는다. 한 줄을 고치면 지움·더함 2로 세므로 고친 줄로는 약 1,000줄이 상한이다. */
const MYERS_MAX_EDITS = 2000;

/** Myers 탐색의 줄 비교 횟수 상한 — 편집 수가 상한 안이어도 수십만 줄 문서에서는 O((n+m)·D) 비교가 될 수 있어, 응답이 늦어지지 않게 넘으면 포기하고 한 덩어리로 본다. */
const MYERS_MAX_COMPARES = 50_000_000;

/**
 * before[head, bEnd) 와 after[head, aEnd) 사이의 최소 편집 덩어리를 Myers O(ND) 차분으로 구한다(WP-2677).
 * LCS 표를 못 쓰는 긴 가운데에서도, 바뀐 곳이 적으면(편집 거리 D ≤ MYERS_MAX_EDITS) 멀리 떨어진 변경을 따로 센다.
 * D 가 상한을 넘으면 null — 호출자가 가운데 전체를 한 덩어리로 본다. 인덱스는 head 를 더한 절대값이다.
 */
export function myersHunks(
  before: readonly string[],
  after: readonly string[],
  head: number,
  bEnd: number,
  aEnd: number,
  maxCompares: number = MYERS_MAX_COMPARES,
): LineHunk[] | null {
  const n = bEnd - head;
  const m = aEnd - head;
  // 줄 수 차이만큼은 꼭 지우거나 더해야 하므로, 그것만으로 상한을 넘으면 탐색(최대 2001회차·trace 수십 MB) 없이 바로 포기한다(WP-2677 리뷰 후속).
  if (Math.abs(n - m) > MYERS_MAX_EDITS) return null;
  const off = MYERS_MAX_EDITS + 1;
  // v[off + k] = 대각선 k(= x - y)에서 지금까지 가장 멀리 간 x.
  const v = new Int32Array(2 * off + 1);
  // trace[d] = d 번째 탐색을 시작하기 전(= d-1 단계 결과)의 v 중 k ∈ [-d, d] 조각(인덱스 k + d). 되짚을 때 쓴다.
  const trace: Int32Array[] = [];
  let found = -1;
  // 대각선 미끄러짐에서 한 줄 비교 횟수 — maxCompares 를 넘으면 null 로 포기한다.
  let compares = 0;
  for (let d = 0; d <= MYERS_MAX_EDITS && found < 0; d++) {
    trace.push(v.slice(off - d, off + d + 1));
    for (let k = -d; k <= d; k += 2) {
      // 아래(더함)에서 오는 쪽이 더 멀리 갔으면 그쪽, 아니면 오른쪽(지움)에서 온다.
      let x = k === -d || (k !== d && v[off + k - 1] < v[off + k + 1]) ? v[off + k + 1] : v[off + k - 1] + 1;
      let y = x - k;
      const startX = x;
      // 같은 줄이면 대각선으로 미끄러진다(비용 0).
      while (x < n && y < m && before[head + x] === after[head + y]) {
        x++;
        y++;
      }
      compares += x - startX + 1;
      if (compares > maxCompares) return null;
      v[off + k] = x;
      if (x >= n && y >= m) {
        found = d;
        break;
      }
    }
  }
  if (found < 0) return null;

  // 끝에서부터 되짚어 (지움|더함) 한 칸짜리 편집을 모은다. 각 편집은 (px,py) → (x,y) 로 한 칸 움직인 것.
  const edits: { px: number; py: number; x: number; y: number }[] = [];
  let x = n;
  let y = m;
  for (let d = found; d > 0; d--) {
    const t = trace[d];
    const k = x - y;
    const prevK = k === -d || (k !== d && t[k - 1 + d] < t[k + 1 + d]) ? k + 1 : k - 1;
    const px = t[prevK + d];
    const py = px - prevK;
    // 아래에서 왔으면 after 한 줄을 더한 것, 오른쪽에서 왔으면 before 한 줄을 지운 것이다(그 뒤의 같은 줄 대각선은 편집이 아니다).
    const inserted = prevK === k + 1;
    edits.push({ px, py, x: inserted ? px : px + 1, y: inserted ? py + 1 : py });
    x = px;
    y = py;
  }
  edits.reverse();

  // 같은 줄로 끊기지 않고 이어진 편집(한 편집의 끝 = 다음 편집의 시작)은 한 덩어리로 묶는다.
  const hunks: LineHunk[] = [];
  let open: LineHunk | null = null;
  for (const e of edits) {
    if (open && open.beforeEnd === head + e.px && open.afterEnd === head + e.py) {
      open.beforeEnd = head + e.x;
      open.afterEnd = head + e.y;
    } else {
      if (open) hunks.push(open);
      open = { beforeStart: head + e.px, beforeEnd: head + e.x, afterStart: head + e.py, afterEnd: head + e.y };
    }
  }
  if (open) hunks.push(open);
  return hunks;
}

/** 두 줄 목록의 차이를 덩어리로 돌려준다. 앞·뒤의 같은 줄을 먼저 걷어 내고 가운데만 LCS(너무 크면 Myers)로 맞춘다. */
export function diffLines(before: readonly string[], after: readonly string[]): LineHunk[] {
  return diffLinesDetailed(before, after).hunks;
}

/** diffLines 와 같되, 상한을 넘어 가운데 전체를 한 덩어리로 떨어뜨렸으면 exact 가 false 다(WP-2668 리뷰 후속 — 그때만 edit 별로 센다). */
function diffLinesDetailed(before: readonly string[], after: readonly string[]): { hunks: LineHunk[]; exact: boolean } {
  let head = 0;
  while (head < before.length && head < after.length && before[head] === after[head]) head++;
  let tail = 0;
  while (tail < before.length - head && tail < after.length - head && before[before.length - 1 - tail] === after[after.length - 1 - tail]) tail++;
  const bEnd = before.length - tail;
  const aEnd = after.length - tail;
  const n = bEnd - head;
  const m = aEnd - head;
  if (n === 0 && m === 0) return { hunks: [], exact: true };
  const whole: LineHunk[] = [{ beforeStart: head, beforeEnd: bEnd, afterStart: head, afterEnd: aEnd }];
  if (n === 0 || m === 0) return { hunks: whole, exact: true };
  // LCS 표가 너무 크면 Myers 로 구하고, 편집 거리까지 크면 가운데 전체를 한 덩어리로 본다(WP-2677). LCS 를 남기는 까닭: 짧은 가운데를 크게 고쳐 쓴 경우(편집 거리 > MYERS_MAX_EDITS)도 LCS 는 정확히 맞추는데, Myers 로 대신하면 한 덩어리로 떨어진다.
  if (n * m > LCS_CELL_CAP) {
    const myers = myersHunks(before, after, head, bEnd, aEnd);
    return myers ? { hunks: myers, exact: true } : { hunks: whole, exact: false };
  }
  // lcs[i][j] = before[head+i..] 와 after[head+j..] 의 공통 부분열 길이.
  const width = m + 1;
  const lcs = new Uint32Array((n + 1) * width);
  for (let i = n - 1; i >= 0; i--) {
    for (let j = m - 1; j >= 0; j--) {
      lcs[i * width + j] =
        before[head + i] === after[head + j] ? lcs[(i + 1) * width + j + 1] + 1 : Math.max(lcs[(i + 1) * width + j], lcs[i * width + j + 1]);
    }
  }
  const hunks: LineHunk[] = [];
  let i = 0;
  let j = 0;
  let open: LineHunk | null = null;
  const close = () => {
    if (open) hunks.push(open);
    open = null;
  };
  while (i < n || j < m) {
    if (i < n && j < m && before[head + i] === after[head + j]) {
      close();
      i++;
      j++;
    } else {
      open ??= { beforeStart: head + i, beforeEnd: head + i, afterStart: head + j, afterEnd: head + j };
      if (j < m && (i === n || lcs[i * width + j + 1] >= lcs[(i + 1) * width + j])) {
        j++;
        open.afterEnd = head + j;
      } else {
        i++;
        open.beforeEnd = head + i;
      }
    }
  }
  close();
  return { hunks, exact: true };
}

/** 덩어리마다 지운 줄과 더한 줄 중 큰 쪽을 더한다. */
function sumHunkLines(hunks: readonly LineHunk[]): number {
  return hunks.reduce((sum, h) => sum + Math.max(h.beforeEnd - h.beforeStart, h.afterEnd - h.afterStart), 0);
}

/** 바뀐 줄 수 — 덩어리마다 지운 줄과 더한 줄 중 큰 쪽을 센다(한 줄을 고치면 1). 같으면 0. */
export function countChangedLines(before: string, after: string): number {
  if (before === after) return 0;
  return sumHunkLines(diffLines(before.split('\n'), after.split('\n')));
}

/**
 * 찾아 바꾸기 edits 가 바꾼 줄 수 — edit 마다 oldText→newText 의 줄 diff(countChangedLines)를 더한다(WP-2631 리뷰 후속).
 * 큰 HTML 문서에서 멀리 떨어진 두 곳을 고치면 문서 전체 줄 diff 가 LCS 상한에 걸려 사이 줄까지 바뀐 줄로 세므로,
 * HTML 문서 edits 는 문서 전체 diff 대신 이것으로 센다. edit 하나의 글은 작아 LCS 비용이 낮고, 한 곳만 맞게 넣은 앞뒤 문맥 줄은 세지 않는다.
 * 줄바꿈은 CRLF·LF 를 같게 본다(applyWikiEdits 가 원본 줄끝을 살리므로 줄끝만 다른 edit 는 바뀐 줄이 아니다).
 * 뒤 edit 가 앞 edit 가 넣은 글을 다시 고치면 같은 줄을 두 번 셀 수 있다 — 참고용 수라 받아들인다.
 */
export function countEditLines(edits: readonly { oldText: string; newText: string }[]): number {
  const lf = (text: string) => text.replace(/\r\n/g, '\n');
  return edits.reduce((sum, e) => sum + countChangedLines(lf(e.oldText), lf(e.newText)), 0);
}

/** mergeDiff 가 앞뒤로 함께 싣는 줄 수와 글자 수 상한(WP-2498 「결정과 이유」). */
export const MERGE_DIFF_CONTEXT_LINES = 2;
export const MERGE_DIFF_MAX_CHARS = 4000;

/**
 * 남의 수정이 섞였을 때 알리는 참고용 차이 — 보낸 본문(submitted)과 저장 응답 본문(saved)의 줄 차이에서, 내가 바꾼 줄(original→submitted 의 바뀐 곳)에만
 * 닿는 덩어리를 뺀다. 덩어리마다 `@@ 줄 N @@` 머리 아래 앞뒤 2줄과 `-`(보낸 쪽)·`+`(저장된 쪽) 줄을 싣고 4,000자에서 자른다.
 * 저장 뒤 표기(목록 기호·빈 줄·이스케이프) 차이가 섞일 수 있는 참고용이다.
 */
export function buildMergeDiff(original: string | undefined, submitted: string, saved: string): string {
  const submittedLines = submitted.split('\n');
  const savedLines = saved.split('\n');
  const mine = new Set<number>();
  if (original !== undefined) {
    for (const h of diffLines(original.split('\n'), submittedLines)) {
      for (let k = h.afterStart; k < h.afterEnd; k++) mine.add(k);
      // 줄을 지우기만 한 자리(보낸 쪽 afterStart==afterEnd)는 그 자리 앞뒤 줄을 내 줄로 본다.
      if (h.afterStart === h.afterEnd) {
        mine.add(h.afterStart - 1);
        mine.add(h.afterStart);
      }
    }
  }
  const parts: string[] = [];
  for (const h of diffLines(submittedLines, savedLines)) {
    let touchesOthers = h.beforeEnd === h.beforeStart; // 저장본이 줄을 더하기만 한 덩어리는 남의 것
    for (let k = h.beforeStart; k < h.beforeEnd; k++) if (!mine.has(k)) touchesOthers = true;
    if (!touchesOthers) continue;
    const from = Math.max(0, h.afterStart - MERGE_DIFF_CONTEXT_LINES);
    const to = Math.min(savedLines.length, h.afterEnd + MERGE_DIFF_CONTEXT_LINES);
    const lines = [`@@ 줄 ${h.afterStart + 1} @@`];
    for (let k = from; k < h.afterStart; k++) lines.push(`  ${savedLines[k]}`);
    for (let k = h.beforeStart; k < h.beforeEnd; k++) lines.push(`- ${submittedLines[k]}`);
    for (let k = h.afterStart; k < h.afterEnd; k++) lines.push(`+ ${savedLines[k]}`);
    for (let k = h.afterEnd; k < to; k++) lines.push(`  ${savedLines[k]}`);
    parts.push(lines.join('\n'));
  }
  const text = parts.join('\n');
  return text.length > MERGE_DIFF_MAX_CHARS ? `${text.slice(0, MERGE_DIFF_MAX_CHARS)}\n… (잘림)` : text;
}
