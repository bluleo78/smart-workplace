// src/workflow-yaml-edits.ts — 워크플로우 YAML 초안의 부분 읽기·부분 수정(WP-2232).
// AI 가 노드 하나를 고치려고 137KB 초안 전체를 다시 쓰지 않도록, 파서(yaml)의 range 로 위치만 찾고 원문 문자열을 잘라 끼운다.
// 핵심 불변식: 편집 구간 밖의 줄은 바이트 단위로 그대로다 — Document 를 고친 뒤 다시 직렬화하지 않는다(흐름 목록·열 정렬이
// 바뀌는 WP-2196 류 회귀를 막기 위해). 규칙의 원본은 docs/superpowers/specs/2026-12-01-wp-2232-update-workflow-edits-design.md 「핵심 규칙」.
import {
  isMap,
  isNode,
  isScalar,
  isSeq,
  LineCounter,
  parseDocument,
  stringify,
  visit,
  type Document,
  type Pair,
  type YAMLMap,
} from 'yaml';
import { z } from 'zod';

/** update_workflow 의 edits 항목 하나 — op 별로 쓰는 칸이 다르다(set: path+yaml[+after], remove: path, replace: oldString+newString[+path, replaceAll]). */
export type WorkflowEdit = {
  op: 'set' | 'remove' | 'replace';
  path?: string;
  yaml?: string;
  after?: string;
  oldString?: string;
  newString?: string;
  replaceAll?: boolean;
};

/**
 * edits 항목 입력 스키마 — op 별 필수 칸을 superRefine 하나로 검사한다(spec 「스키마 모양」).
 * newString 은 빈 문자열이 「지우기」라 정당하므로 존재 여부(undefined)로만 본다. oldString 은 빈 문자열이면 어디나 일치하므로 막는다.
 */
export const workflowEditInput: z.ZodType<WorkflowEdit> = z
  .object({
    op: z.enum(['set', 'remove', 'replace']),
    path: z.string().min(1).optional(),
    yaml: z.string().optional(),
    after: z.string().min(1).optional(),
    oldString: z.string().min(1).optional(),
    newString: z.string().optional(),
    replaceAll: z.boolean().optional(),
  })
  .superRefine((v, ctx) => {
    const need = (field: keyof WorkflowEdit) => {
      if (v[field] === undefined)
        ctx.addIssue({
          code: 'custom',
          path: [field],
          message: `op ${v.op} 에는 ${field} 가 필요합니다`,
        });
    };
    if (v.op === 'set') {
      need('path');
      need('yaml');
    } else if (v.op === 'remove') {
      need('path');
    } else {
      need('oldString');
      need('newString');
    }
  });

/** outline 한 줄 — 줄 번호는 1부터, 끝 줄 포함. */
export interface OutlineEntry {
  path: string;
  startLine: number;
  endLine: number;
}

/** edit 하나가 바꾼 자리 — lines 는 그 edit 을 적용한 직후 텍스트 기준 「a–b」, context 는 앞뒤 2줄을 포함한 `n| 내용` 줄들. */
export interface WorkflowEditChange {
  edit: number;
  lines: string;
  context: string;
}

type AnyPair = Pair<unknown, unknown>;
type Range3 = [number, number, number];

/** 원문 안에서 잘라 끼울 구간 [start, end) — end 는 개행을 포함한 줄 끝. */
interface Span {
  start: number;
  end: number;
}

/** path 를 따라간 결과 — pair 가 null 이면 마지막 key 가 부모 맵에 없다(set 의 새 key 추가 자리). */
interface Resolved {
  segs: string[];
  key: string;
  pair: AnyPair | null;
  parent: YAMLMap;
  parentPath: string;
}

const NOT_SAVED = '아무것도 저장하지 않았습니다';

// ───────────────────────── 원문 위치 도우미 ─────────────────────────

/** pos 가 속한 줄의 시작 위치. */
function lineStartOf(src: string, pos: number): number {
  return src.lastIndexOf('\n', pos - 1) + 1;
}

/** pos 가 속한 줄의 끝(개행 다음 위치, 마지막 줄이면 원문 길이). */
function lineEndOf(src: string, pos: number): number {
  const nl = src.indexOf('\n', pos);
  return nl < 0 ? src.length : nl + 1;
}

/** pos 의 열(0부터) — 들여쓰기 비교용. */
function columnOf(src: string, pos: number): number {
  return pos - lineStartOf(src, pos);
}

/** 줄 앞 공백 수. */
function indentOf(line: string): number {
  return line.length - line.trimStart().length;
}

/** offset 이 몇 번째 줄(1부터)인지 — 편집 뒤 텍스트에도 쓰므로 LineCounter 없이 개행 수를 센다. */
function lineNumberAt(text: string, offset: number): number {
  let n = 1;
  for (let i = text.indexOf('\n'); i >= 0 && i < offset; i = text.indexOf('\n', i + 1)) n++;
  return n;
}

/** 원문 개행 방식 — CRLF 원문에 끼울 줄도 CRLF 로 맞춘다. */
function eolOf(src: string): string {
  return src.includes('\r\n') ? '\r\n' : '\n';
}

function rangeOf(node: unknown): Range3 | null {
  return isNode(node) && node.range ? (node.range as Range3) : null;
}

/** pair 의 key 이름 — 스칼라 key 만 path 로 다룬다. */
function keyName(key: unknown): string | null {
  return isScalar(key) ? String(key.value) : null;
}

/** key 가 range 를 가진 스칼라인 pair 만 위치 계산에 쓴다(파싱된 원문이면 항상 참). */
function keyRange(pair: AnyPair): Range3 {
  const r = rangeOf(pair.key);
  if (!r) throw new Error('key 위치를 알 수 없습니다');
  return r;
}

/** 값의 끝 위치(range[1]) — 값이 없으면(`key:`) key 끝. */
function valueEndOf(pair: AnyPair): number {
  const kr = keyRange(pair);
  const vr = rangeOf(pair.value);
  return vr ? Math.max(vr[1], kr[1]) : kr[1];
}

/** 값 안 스칼라들의 원문 범위 [시작, 끝) — 여러 줄 스칼라(블록·따옴표) 본문의 `#` 줄을 주석으로 오인하지 않으려고 쓴다. */
function scalarRanges(node: unknown): Array<[number, number]> {
  const out: Array<[number, number]> = [];
  if (!isNode(node)) return out;
  visit(node, {
    Scalar(_, s) {
      if (s.range) out.push([s.range[0], s.range[1]]);
    },
  });
  return out;
}

/** 블록 맵 pair 의 줄 구간 — trail 은 다음 key 에 넘긴 꼬리 줄(빈 줄·주석) 구간 [end, trail) 의 끝(그 key 줄 머리). 넘긴 줄이 없으면 end. */
interface PairSpan extends Span {
  trail: number;
}

/**
 * 블록 맵 안 pair 의 접합 구간 — key 줄 머리부터 값의 내용이 끝나는 줄의 끝(개행 포함)까지.
 * 블록 스칼라·블록 컬렉션의 range[1] 은 끝에 붙은 빈 줄·주석 줄은 물론 다음 key 줄의 들여쓰기 공백까지 삼킬 수 있다 —
 * 그래서 range[1] 에서 공백·개행을 걷어낸 마지막 글자가 있는 줄을 끝 줄로 잡고(안 그러면 다음 key 줄까지 지운다), 끝에 붙은 빈 줄·주석 줄을 걷어 내용 끝을 찾는다.
 * 스칼라 범위 안의 `#` 줄은 블록 스칼라 본문(마크다운 제목 등)이라 내용이다.
 * 내용 끝 뒤의 빈 줄·주석 줄은 누구 것인지 다음 내용 줄로 정한다(3차 리뷰 — 코디네이터 판정):
 * - 다음 내용 줄이 같은 최상위 구역 안의 key(열 > 0)면 — 형제든 조상의 형제든 — 모두 그 key 의 머리 주석이다. 범위에서 빼고 trail 로 알린다.
 * - 다음 내용 줄이 최상위 key(열 0)이거나 파일 끝이면 key 보다 깊은 주석 줄은 이 pair 자신의 것 — 범위에 넣어 함께 지우고 함께 읽는다.
 *   key 보다 얕은(같거나 작은) 주석은 바깥 key 의 머리 주석이라 넣지 않는다(그 뒤의 깊은 주석도).
 */
function pairSpan(src: string, pair: AnyPair): PairSpan {
  const keyStart = keyRange(pair)[0];
  const start = lineStartOf(src, keyStart);
  const keyCol = keyStart - start;
  let last = valueEndOf(pair);
  while (last > keyStart && /\s/.test(src[last - 1])) last--;
  let end = lineEndOf(src, Math.max(last - 1, keyStart));
  const scalars = scalarRanges(pair.value);
  while (end > start) {
    const ls = lineStartOf(src, end - 1);
    if (ls <= start) break;
    const line = src.slice(ls, end).replace(/\r?\n$/, '');
    const blank = line.trim() === '';
    const inScalar = scalars.some(([a, b]) => ls >= a && ls < b);
    const comment = line.trimStart().startsWith('#') && (indentOf(line) <= keyCol || !inScalar);
    if (!blank && !comment) break;
    end = ls;
  }
  // 내용 끝 뒤를 앞으로 훑는다 — 빈 줄·주석 줄을 지나 다음 내용 줄을 찾고, 그 앞까지 이어진 깊은 주석의 끝(ownEnd)을 기억한다.
  let pos = end;
  let ownEnd = end;
  let shallowSeen = false;
  while (pos < src.length) {
    const le = lineEndOf(src, pos);
    const line = src.slice(pos, le).replace(/\r?\n$/, '');
    if (line.trim() !== '') {
      if (!line.trimStart().startsWith('#')) break;
      if (indentOf(line) <= keyCol) shallowSeen = true;
      else if (!shallowSeen) ownEnd = le;
    }
    pos = le;
  }
  const sameSectionKeyFollows = pos < src.length && indentOf(src.slice(pos, lineEndOf(src, pos))) > 0;
  if (sameSectionKeyFollows) return { start, end, trail: pos };
  return { start, end: ownEnd, trail: ownEnd };
}

/**
 * 다음 key 에 넘긴 꼬리 주석 구간 [from, to) 이 편집 결과에서 블록 스칼라 본문으로 빨려들었으면, 그 주석 줄을 다음 key 열로 당겨 주석으로 되돌린다(2차 리뷰).
 * 블록 스칼라(`|`·`>`)로 끝나는 값을 새로 쓰거나, 앞 노드가 블록 스칼라로 끝나는데 사이 노드를 지우면 깊은 주석이 본문 줄이 된다 —
 * 파서 오류가 없어 assertParses 로도 안 잡히고 값이 조용히 바뀐다. 주석을 지우는 것보다 다음 key 열(블록 본문보다 반드시 얕다)로 당겨
 * 다음 key 의 머리 주석으로 남기는 편이 덜 놀랍다(내가 정함). 빨려들지 않았으면 바이트 그대로 둔다.
 */
function releaseHandoff(text: string, from: number, to: number): string {
  if (to <= from || to >= text.length) return text;
  const lines: Array<{ ls: number; line: string }> = [];
  for (let ls = from; ls < to; ls = lineEndOf(text, ls)) lines.push({ ls, line: text.slice(ls, lineEndOf(text, ls)) });
  const isComment = (l: string) => l.trimStart().startsWith('#');
  // 넘긴 구간에 주석 줄이 없으면(빈 줄뿐) 빨려들 것이 없다 — 큰 초안을 다시 파싱하지 않는다(3차 리뷰 perf).
  if (!lines.some((l) => isComment(l.line))) return text;
  const doc = parseDocument(text);
  if (firstParseError(doc) !== null) return text;
  const scalars = scalarRanges(doc.contents);
  const absorbed = lines.some((l) => isComment(l.line) && scalars.some(([a, b]) => l.ls >= a && l.ls < b));
  if (!absorbed) return text;
  const col = indentOf(text.slice(to, lineEndOf(text, to)));
  const region = lines
    .map((l) => (isComment(l.line) && indentOf(l.line) > col ? ' '.repeat(col) + l.line.trimStart() : l.line))
    .join('');
  return text.slice(0, from) + region + text.slice(to);
}

/** 흐름 맵 안 pair 의 텍스트 구간 — 줄 단위가 아니라 `key: 값` 글자만(같은 줄의 이웃 칸을 건드리지 않게). */
function pairTextSpan(pair: AnyPair): Span {
  return { start: keyRange(pair)[0], end: valueEndOf(pair) };
}

/** 구간의 첫 줄·끝 줄 번호(1부터) — end 직전 글자(개행 또는 마지막 글자)가 있는 줄이 끝 줄이다. */
function spanLines(lc: LineCounter, span: Span): { startLine: number; endLine: number } {
  return {
    startLine: lc.linePos(span.start).line,
    endLine: lc.linePos(Math.max(span.end - 1, span.start)).line,
  };
}

// ───────────────────────── 파싱·path 해석 ─────────────────────────

/** 파서 오류의 첫 줄 — 오류 문구들이 같은 모양으로 이유를 붙이게. 없으면 null. */
function firstParseError(doc: Document.Parsed): string | null {
  return doc.errors.length > 0 ? doc.errors[0].message.split('\n')[0] : null;
}

/** 원문을 파싱한다 — 오류가 있으면 path 로 위치를 정할 수 없으므로 거절하고, path 없는 replace 로 먼저 고치라고 안내한다. */
function parseStrict(src: string, lineCounter?: LineCounter): Document.Parsed {
  const doc = parseDocument(src, { lineCounter });
  const first = firstParseError(doc);
  if (first !== null) {
    throw new Error(
      `원문 YAML 에 문법 오류가 있어 path 로 위치를 찾을 수 없습니다(${first}) — path 없는 replace 로 먼저 고치세요`,
    );
  }
  return doc;
}

/** 없는 path 안내 — 그 부모에 있는 key 목록을 함께 알린다(spec: 「path 가 없으면 형제 key 목록」). */
function missingPath(path: string, parentPath: string, parent: YAMLMap): Error {
  const keys = parent.items.map((p) => keyName(p.key)).filter((k): k is string => k !== null);
  return new Error(`없는 path ${path} — ${parentPath || '최상위'} 에 있는 key: ${keys.join(', ')}`);
}

/** 흐름 맵(`done: { … }`) 부모의 칸은 위치를 줄 단위로 끊을 수 없어 거절한다. */
function flowParentError(parentPath: string): Error {
  return new Error(`한 줄 맵이라 칸 단위로 고칠 수 없습니다 — ${parentPath} 를 set 하세요`);
}

/** 한 단계 key 로 받는 모양 — 배열 인덱스(`[0]`·숫자만)·JSONPath(`$`·`*`)·공백은 path 문법이 아니다. */
const PLAIN_SEGMENT = /^(?!\d+$)[^[\]$*\s]+$/;

/**
 * path 문법 검사 — `<구역>` · `<구역>.<key>` · `<구역>.<key>.<칸>` 3단계까지, 각 단계는 평범한 key 만.
 * AI 가 JSONPath·배열 인덱스로 깊이 들어가려 하면 엉뚱한 위치를 고치지 않도록 해석 전에 거절한다(spec 「path 해석」, 리뷰 fix 1).
 */
function checkPath(path: string): string[] {
  const segs = path.split('.');
  if (segs.length > 3 || !segs.every((seg) => PLAIN_SEGMENT.test(seg))) {
    throw new Error('path 는 <구역>, <구역>.<key>, <구역>.<key>.<칸> 까지만 받습니다 (배열 인덱스·JSONPath 불가)');
  }
  return segs;
}

/**
 * `구역.key.칸` path 를 맵을 따라 푼다. 마지막 key 가 없으면 pair=null 로 돌려주고(set 의 추가), 중간 key 가 없으면 형제 목록과 함께 던진다.
 * key 에 `.` 이 든 경우·배열 인덱스는 지원하지 않는다(spec 비목표).
 */
function resolvePath(doc: Document.Parsed, path: string): Resolved {
  const segs = checkPath(path);
  let map: unknown = doc.contents;
  if (!isMap(map)) throw new Error('최상위가 맵이 아닙니다');
  for (let i = 0; ; i++) {
    const parent: YAMLMap = map as YAMLMap;
    const parentPath = segs.slice(0, i).join('.');
    const pair = (parent.items as AnyPair[]).find((p) => keyName(p.key) === segs[i]) ?? null;
    if (i === segs.length - 1) return { segs, key: segs[i], pair, parent, parentPath };
    if (!pair) throw missingPath(path, parentPath, parent);
    if (!isMap(pair.value))
      throw new Error(`${segs.slice(0, i + 1).join('.')} 는 맵이 아니라 그 아래 key 를 path 로 고를 수 없습니다`);
    map = pair.value;
  }
}

/** 있는 key 만 받는 해석(읽기·remove·path 있는 replace). */
function resolveExisting(doc: Document.Parsed, path: string): Resolved & { pair: AnyPair } {
  const r = resolvePath(doc, path);
  if (!r.pair) throw missingPath(path, r.parentPath, r.parent);
  return r as Resolved & { pair: AnyPair };
}

/** 해석된 pair 의 범위 — 흐름 맵 부모면 글자 구간, 아니면 줄 구간. */
function resolvedSpan(src: string, r: Resolved & { pair: AnyPair }): Span & { trail?: number } {
  return r.parent.flow ? pairTextSpan(r.pair) : pairSpan(src, r.pair);
}

// ───────────────────────── 공개 읽기 API ─────────────────────────

/**
 * outline — 구역(최상위 key)마다 줄 범위, 블록 맵 구역은 그 아래 key(`nodes.develop` 등)까지. 칸은 넣지 않는다.
 * 목록 구역(start)·스칼라 구역(name)·흐름 맵 구역은 구역 한 줄만 둔다.
 */
export function outlineWorkflow(source: string): OutlineEntry[] {
  const lc = new LineCounter();
  const doc = parseStrict(source, lc);
  if (!isMap(doc.contents)) throw new Error('최상위가 맵이 아닙니다');
  const out: OutlineEntry[] = [];
  for (const section of doc.contents.items as AnyPair[]) {
    const name = keyName(section.key);
    if (name === null) continue;
    out.push({ path: name, ...spanLines(lc, pairSpan(source, section)) });
    if (isMap(section.value) && !section.value.flow) {
      for (const child of section.value.items as AnyPair[]) {
        const childName = keyName(child.key);
        if (childName === null) continue;
        out.push({
          path: `${name}.${childName}`,
          ...spanLines(lc, pairSpan(source, child)),
        });
      }
    }
  }
  return out;
}

/**
 * path 의 원문 블록 — key 줄부터 블록 끝까지(끝 개행 제외)와 시작 줄.
 * 흐름 맵 안의 칸(`nodes.done.name`)이면 그 칸이 든 줄 전체를 돌려준다(줄 단위로 읽는 편이 문맥이 보여서).
 */
export function readWorkflowPath(source: string, path: string): { path: string; startLine: number; text: string } {
  const lc = new LineCounter();
  const doc = parseStrict(source, lc);
  const r = resolveExisting(doc, path);
  const span = resolvedSpan(source, r);
  const start = lineStartOf(source, span.start);
  const end = r.parent.flow ? lineEndOf(source, Math.max(span.end - 1, span.start)) : span.end;
  return {
    path,
    startLine: lc.linePos(start).line,
    text: source.slice(start, end).replace(/\r?\n$/, ''),
  };
}

/**
 * 노드 수 — update_workflow(yaml) 의 급감 검사용. 파싱 실패면 undefined(셀 수 없다), 파싱되지만 nodes 가 맵이 아니면 null.
 * 둘을 나눠 두어 호출자가 한 번의 파싱으로 「문법 오류」와 「nodes 없는 조각」을 가른다.
 */
export function countWorkflowNodes(source: string): number | null | undefined {
  const doc = parseDocument(source);
  if (firstParseError(doc) !== null) return undefined;
  if (!isMap(doc.contents)) return null;
  const nodes = doc.contents.get('nodes', true);
  return isMap(nodes) ? nodes.items.length : null;
}

// ───────────────────────── set 스니펫 ─────────────────────────

/** 스니펫을 놓는 방식 — 값의 종류로 정한다(줄 수로 정하지 않는다, spec 「set 스니펫」). */
type Placement =
  | { kind: 'inline'; lines: string[] } // 스칼라·흐름 맵·흐름 목록: 첫 줄은 key 줄, 나머지(여러 줄 흐름)는 본문 들여쓰기
  | { kind: 'block'; lines: string[] } // 블록 맵·블록 목록: key 다음 줄부터
  | { kind: 'blockScalar'; header: string; lines: string[] }; // `key: |` 머리 + 다음 줄부터 본문

/** 비지 않은 줄의 공통 들여쓰기를 걷어낸다 — 스니펫 안의 상대 들여쓰기는 유지된다. */
function dedent(lines: string[]): string[] {
  const indents = lines.filter((l) => l.trim() !== '').map(indentOf);
  const min = indents.length > 0 ? Math.min(...indents) : 0;
  return lines.map((l) => (l.trim() === '' ? '' : l.slice(min)));
}

/** 스니펫 텍스트 정리 — 개행을 LF 로, 앞뒤 빈 줄을 빼고 공통 들여쓰기를 걷는다. */
function tidySnippet(text: string): string {
  const lines = text.replace(/\r\n/g, '\n').split('\n');
  while (lines.length > 0 && lines[0].trim() === '') lines.shift();
  while (lines.length > 0 && lines[lines.length - 1].trim() === '') lines.pop();
  return dedent(lines).join('\n');
}

/** 스니펫을 따로 파싱한다 — 실패하면 거절. */
function parseSnippet(text: string): Document.Parsed {
  const doc = parseDocument(text);
  const first = firstParseError(doc);
  if (first !== null) throw new Error(`yaml 조각을 해석할 수 없습니다 — ${first}`);
  return doc;
}

/**
 * set 의 yaml 조각을 놓을 모양으로 바꾼다.
 * 조각이 대상 key 하나만 가진 블록 맵(`develop:\n  type: …`)이면 key 를 벗긴다(내가 정함 — AI 가 key 째 보내는 실수를 흡수).
 * 여러 줄 일반 스칼라는 블록 스칼라로 바꾸지 않고 거절한다.
 */
function placeSnippet(yamlText: string, key: string): Placement {
  let text = tidySnippet(yamlText);
  let doc = parseSnippet(text);
  const top = doc.contents;
  if (isMap(top) && !top.flow && top.items.length === 1 && keyName(top.items[0].key) === key) {
    const kr = rangeOf(top.items[0].key);
    if (kr) {
      const afterKey = text.slice(kr[1]).replace(/^[ \t]*:/, '');
      const nl = afterKey.indexOf('\n');
      const firstRest = (nl < 0 ? afterKey : afterKey.slice(0, nl)).trim();
      const remainder = nl < 0 ? '' : afterKey.slice(nl + 1);
      text = firstRest === '' ? tidySnippet(remainder) : tidySnippet(`${firstRest}\n${remainder}`);
      doc = parseSnippet(text);
    }
  }
  const node = doc.contents;
  const lines = text.split('\n');
  if (node === null || text.trim() === '') throw new Error('yaml 이 비었습니다');
  if (isScalar(node) && (node.type === 'BLOCK_LITERAL' || node.type === 'BLOCK_FOLDED')) {
    const header = lines[0].trim();
    if (!header.startsWith('|') && !header.startsWith('>'))
      throw new Error('블록 스칼라 조각은 `|` 또는 `>` 줄로 시작해야 합니다');
    return { kind: 'blockScalar', header, lines: dedent(lines.slice(1)) };
  }
  if (isMap(node) || isSeq(node))
    return node.flow
      ? { kind: 'inline', lines: [lines[0].trim(), ...dedent(lines.slice(1))] }
      : { kind: 'block', lines };
  if (lines.length > 1) throw new Error('여러 줄 글자는 한 줄 칸에 둘 수 없습니다 — 글자 칸은 `|` 블록으로 보내세요');
  return { kind: 'inline', lines: [text.trim()] };
}

/**
 * 블록 본문의 자식 들여쓰기(key 열 기준 오프셋) — 대상 값과 형제 값의 자식 들여쓰기를 차례로 보고, 없으면 2.
 * 블록 목록의 `-` 가 key 와 같은 열(오프셋 0)이면 맵 본문에 쓸 수 없으므로 건너뛴다.
 */
function childOffset(src: string, pairs: AnyPair[]): number {
  for (const p of pairs) {
    const kr = rangeOf(p.key);
    if (!kr) continue;
    const keyCol = columnOf(src, kr[0]);
    const v = p.value;
    let off = 0;
    if (isMap(v) && !v.flow && v.items.length > 0) {
      const first = rangeOf(v.items[0].key);
      if (first) off = columnOf(src, first[0]) - keyCol;
    } else if (isSeq(v) && !v.flow) {
      const r = rangeOf(v);
      if (r) off = columnOf(src, r[0]) - keyCol;
    } else if (isScalar(v) && (v.type === 'BLOCK_LITERAL' || v.type === 'BLOCK_FOLDED')) {
      const r = rangeOf(v);
      if (r) {
        const body = src
          .slice(lineEndOf(src, r[0]), r[1])
          .split('\n')
          .find((l) => l.trim() !== '');
        if (body !== undefined) off = indentOf(body) - keyCol;
      }
    }
    if (off > 0) return off;
  }
  return 2;
}

/** key 줄과 본문을 한 덩어리 텍스트로 만든다(끝 개행 없음). 본문 줄은 bodyIndent 칸 들여쓰고, 빈 줄은 빈 줄로 둔다. */
function renderEntry(prefix: string, keyText: string, place: Placement, bodyIndent: number, eol: string): string {
  const pad = ' '.repeat(bodyIndent);
  const body = (ls: string[]) => ls.map((l) => (l === '' ? '' : pad + l));
  if (place.kind === 'inline')
    return [`${prefix}${keyText}: ${place.lines[0]}`, ...body(place.lines.slice(1))].join(eol);
  if (place.kind === 'blockScalar') return [`${prefix}${keyText}: ${place.header}`, ...body(place.lines)].join(eol);
  return [`${prefix}${keyText}:`, ...body(place.lines)].join(eol);
}

// ───────────────────────── edit 적용 ─────────────────────────

/** edit 하나의 결과 — 새 텍스트와, 그 안에서 바뀐 구간 [start, end). end===start 면 지운 자리. */
interface Applied {
  yaml: string;
  start: number;
  end: number;
}

/**
 * 텍스트가 YAML 로 읽히는지 본다 — 접합 실수·깨진 anchor 가 서버까지 가지 않게 하는 안전망.
 * edit 마다가 아니라 묶음 끝에 한 번 부른다(3차 리뷰) — anchor 이름 바꾸기처럼 중간 결과만 깨지는 여러 단계 편집을 막지 않으려고.
 */
function assertParses(text: string): void {
  const doc = parseDocument(text);
  const first = firstParseError(doc);
  if (first !== null) throw new Error(`고친 결과(edits 전체 적용 뒤)를 YAML 로 해석할 수 없습니다 — ${first}`);
  // 갈 곳 없는 별칭(*x)은 parse errors 에 안 잡히고 toJS 에서야 드러난다 — anchor(&x) 를 가진 값을 set·remove 로 지운 경우다.
  try {
    doc.toJS();
  } catch (e) {
    throw new Error(`고친 결과(edits 전체 적용 뒤)를 YAML 로 해석할 수 없습니다 — ${(e as Error).message.split('\n')[0]}`);
  }
}

/** set — key 가 있으면 값 교체, 없으면 부모 맵 끝(또는 after 형제 뒤)에 추가. */
function applySet(src: string, edit: WorkflowEdit): Applied {
  const path = edit.path ?? '';
  const r = resolvePath(parseStrict(src), path);
  if (r.segs.length >= 2 && r.parent.flow) throw flowParentError(r.parentPath);
  const place = placeSnippet(edit.yaml ?? '', r.key);
  const eol = eolOf(src);
  const items = r.parent.items as AnyPair[];

  if (r.pair) {
    if (edit.after !== undefined) throw new Error(`after 는 새 key 를 넣을 때만 씁니다 — ${path} 는 이미 있습니다`);
    const pair = r.pair;
    const kr = keyRange(pair);
    const span = pairSpan(src, pair);
    const keyCol = kr[0] - span.start;
    const bodyIndent = keyCol + childOffset(src, [pair, ...items.filter((p) => p !== pair)]);
    const rendered = renderEntry(src.slice(span.start, kr[0]), src.slice(kr[0], kr[1]), place, bodyIndent, eol);
    const tail = src[span.end - 1] === '\n' ? eol : '';
    const spliced = src.slice(0, span.start) + rendered + tail + src.slice(span.end);
    const from = span.start + rendered.length + tail.length;
    const yaml = releaseHandoff(spliced, from, from + span.trail - span.end);
    return { yaml, start: span.start, end: span.start + rendered.length };
  }

  // 구역 자체는 교체만 된다(spec) — 오타(`strat`)로 새 구역이 생기지 않게 거절하고 있는 구역을 알린다.
  if (r.segs.length === 1) {
    throw new Error(
      `없는 구역 ${path} — 구역은 교체만 됩니다. ${missingPath(path, '', r.parent).message.split(' — ')[1]}`,
    );
  }

  // 새 key — 형제 key 들여쓰기에 맞춰 after 형제(없으면 마지막 형제) 블록 바로 뒤에 넣는다.
  let anchor = items[items.length - 1];
  if (edit.after !== undefined) {
    const sib = items.find((p) => keyName(p.key) === edit.after);
    if (!sib) throw missingPath(`${r.parentPath ? `${r.parentPath}.` : ''}${edit.after}`, r.parentPath, r.parent);
    anchor = sib;
  }
  if (!anchor) throw new Error(`${r.parentPath || '최상위'} 가 비어 있어 key 를 넣을 자리를 정할 수 없습니다`);
  const keyCol = columnOf(src, keyRange(items[0])[0]);
  const bodyIndent = keyCol + childOffset(src, items);
  const keyText = stringify(r.key).trimEnd();
  const rendered = renderEntry(' '.repeat(keyCol), keyText, place, bodyIndent, eol);
  const anchorSpan = pairSpan(src, anchor);
  const at = anchorSpan.end;
  const pre = at > 0 && src[at - 1] !== '\n' ? eol : '';
  const spliced = src.slice(0, at) + pre + rendered + eol + src.slice(at);
  const from = at + pre.length + rendered.length + eol.length;
  const yaml = releaseHandoff(spliced, from, from + anchorSpan.trail - anchorSpan.end);
  const start = at + pre.length;
  return { yaml, start, end: start + rendered.length };
}

/** remove — 구역 아래 key/칸의 줄 구간을 지운다. 바로 위 주석 줄은 범위 밖이라 남는다(내가 정함). */
function applyRemove(src: string, edit: WorkflowEdit): Applied {
  const path = edit.path ?? '';
  if (checkPath(path).length < 2) throw new Error(`구역 ${path} 는 지울 수 없습니다 — set 으로 교체하세요`);
  const r = resolveExisting(parseStrict(src), path);
  if (r.parent.flow) throw flowParentError(r.parentPath);
  const span = pairSpan(src, r.pair);
  const yaml = releaseHandoff(src.slice(0, span.start) + src.slice(span.end), span.start, span.start + span.trail - span.end);
  return { yaml, start: span.start, end: span.start };
}

/** oldString 첫 줄과 글자 바이그램이 가장 많이 겹치는 줄 — 0곳 일치일 때 고칠 자리를 짚어 준다. */
function closestLine(src: string, range: Span, needle: string): { line: number; text: string } | null {
  const first = needle.split('\n')[0].trim();
  const grams = new Set<string>();
  if (first.length < 2) grams.add(first);
  for (let i = 0; i + 1 < first.length; i++) grams.add(first.slice(i, i + 2));
  let best: { line: number; text: string; score: number } | null = null;
  let pos = lineStartOf(src, range.start);
  let line = lineNumberAt(src, pos);
  while (pos < range.end && pos < src.length) {
    const end = lineEndOf(src, pos);
    const text = src.slice(pos, end).replace(/\r?\n$/, '');
    let score = 0;
    for (const g of grams) if (g && text.includes(g)) score++;
    if (score > 0 && (!best || score > best.score)) best = { line, text, score };
    pos = end;
    line++;
  }
  return best && { line: best.line, text: best.text };
}

/** 원문이 오류 없이 YAML 로 읽히는지 — 이미 깨진 초안인지 가르는 데 쓴다. */
function parsesCleanly(text: string): boolean {
  try {
    assertParses(text);
    return true;
  } catch {
    return false;
  }
}

/** replace — path 가 있으면 그 블록 안에서만, 없으면 원문 전체에서(위치를 찾는 데 파싱하지 않는다 — 문법 오류 초안도 고칠 수 있게). */
function applyReplace(src: string, edit: WorkflowEdit): Applied {
  // CRLF 원문이면 LF 로 보낸 여러 줄 oldString·newString 을 원문 개행에 맞춘다 — 안 그러면 일치가 0곳이 되고, 끼운 줄만 LF 가 섞인다.
  const crlf = eolOf(src) === '\r\n';
  const toEol = (text: string) => (crlf ? text.replace(/\r?\n/g, '\r\n') : text);
  const oldString = toEol(edit.oldString ?? '');
  const newString = toEol(edit.newString ?? '');
  if (oldString === '') throw new Error('oldString 이 비었습니다');
  const range: Span & { trail?: number } =
    edit.path !== undefined
      ? resolvedSpan(src, resolveExisting(parseStrict(src), edit.path))
      : { start: 0, end: src.length };

  const hits: number[] = [];
  for (
    let i = src.indexOf(oldString, range.start);
    i >= 0 && i + oldString.length <= range.end;
    i = src.indexOf(oldString, i + oldString.length)
  ) {
    hits.push(i);
  }
  if (hits.length === 0) {
    const near = closestLine(src, range, oldString);
    throw new Error(
      `oldString 0곳 일치 — ${near ? `가장 비슷한 줄 ${near.line}: ${near.text.trim()}` : '비슷한 줄도 없습니다'}`,
    );
  }
  if (hits.length > 1 && !edit.replaceAll) {
    const lines = [...new Set(hits.map((h) => lineNumberAt(src, h)))];
    throw new Error(
      `oldString ${hits.length}곳 일치(줄 ${lines.join(', ')}) — 앞뒤 문맥을 더 넣거나 path 로 범위를 좁히거나 replaceAll 을 쓰세요`,
    );
  }

  // 일치 사이 조각을 모아 한 번에 잇는다 — 일치마다 전체 문자열을 다시 만들지 않게(replaceAll 이 많은 곳을 바꿀 때).
  const pieces: string[] = [];
  let at = 0;
  for (const h of hits) {
    pieces.push(src.slice(at, h), newString);
    at = h + oldString.length;
  }
  pieces.push(src.slice(at));
  const delta = newString.length - oldString.length;
  let yaml = pieces.join('');
  // path 블록 끝을 블록 스칼라로 바꿨으면 다음 형제에게 넘긴 꼬리 주석이 본문에 섞이지 않게 되돌린다(2차 리뷰).
  if (range.trail !== undefined) {
    const from = range.end + delta * hits.length;
    yaml = releaseHandoff(yaml, from, from + range.trail - range.end);
  }
  const start = hits[0];
  const end = hits[hits.length - 1] + delta * (hits.length - 1) + newString.length;
  return { yaml, start, end };
}

/** 바뀐 구간을 「a–b」와 앞뒤 2줄 문맥으로 적는다 — 지운 자리(end===start)는 지금 그 자리에 있는 줄 하나로 적는다(내가 정함). */
function describeChange(index: number, applied: Applied): WorkflowEditChange {
  const lines = applied.yaml.split('\n').map((l) => l.replace(/\r$/, ''));
  if (lines.length > 1 && lines[lines.length - 1] === '') lines.pop();
  const total = Math.max(lines.length, 1);
  const a = Math.min(lineNumberAt(applied.yaml, applied.start), total);
  const b = applied.end > applied.start ? Math.min(lineNumberAt(applied.yaml, applied.end - 1), total) : a;
  const context: string[] = [];
  for (let n = Math.max(1, a - 2); n <= Math.min(total, b + 2); n++) context.push(`${n}| ${lines[n - 1] ?? ''}`);
  return { edit: index, lines: `${a}–${b}`, context: context.join('\n') };
}

/** 문법 오류(parse errors)만 본다 — toJS 까지 보는 assertParses 와 달리 갈 곳 없는 별칭은 따지지 않는다. */
function assertSyntax(text: string): void {
  const first = firstParseError(parseDocument(text));
  if (first !== null) throw new Error(`고친 결과(edits 전체 적용 뒤)를 YAML 로 해석할 수 없습니다 — ${first}`);
}

/** 텍스트에 문법 오류가 있으면 그 첫 줄, 없으면 null. */
function syntaxError(text: string): string | null {
  return firstParseError(parseDocument(text));
}

/**
 * 끝까지 깨진 채 남은 구간을 시작한 edit 번호 — 뒤에서부터 깨진 결과가 이어지는 동안 거슬러 올라간다.
 * 처음 깨진 결과가 아니라 이것을 대는 까닭: 두 단계 anchor 바꾸기처럼 잠시 깨졌다 고쳐진 edit 을 탓하지 않게(리뷰 후속 ①).
 */
function brokeAndStayedBroken(results: string[], broken: (text: string) => boolean): number {
  let i = results.length - 1;
  while (i > 0 && broken(results[i - 1])) i--;
  return i;
}

/**
 * edits 를 차례로 적용한다 — 뒤 edit 은 앞 edit 의 결과 위에서 위치를 다시 찾는다.
 * 하나라도 실패하면 `failedEdit <i>: <이유> — 아무것도 저장하지 않았습니다` 를 던진다(원자성 — 호출자는 저장하지 않는다).
 * 결과가 YAML 로 읽히는지는 묶음 끝에 한 번 본다(중간 결과는 깨져도 된다 — anchor 이름 바꾸기처럼 두 단계가 필요한 경우).
 *   - 원문이 멀쩡했거나 path 를 쓴 edit 이 있으면 문법·별칭까지 본다.
 *   - 원문이 문법은 맞고 별칭만 갈 곳이 없으면 문법만 본다 — 원래 깨진 별칭으로 막지 않되, 새 문법 오류는 막는다(리뷰 후속 ③).
 *   - 원문에 문법 오류가 있으면 보지 않는다 — 깨진 초안을 path 없는 replace 로 고치는 길을 열어 둔다.
 * 끝 검사가 실패하면 같은 검사로 중간 결과를 다시 보고, 깨뜨린 뒤 끝까지 고쳐지지 않은 edit 번호를 댄다(리뷰 후속 ① — 실패 갈래에서만 다시 본다).
 * changed 의 줄 번호는 그 edit 을 적용한 직후 텍스트 기준이다(내가 정함).
 */
export function applyWorkflowEdits(
  source: string,
  edits: WorkflowEdit[],
): { yaml: string; changed: WorkflowEditChange[] } {
  const sourceSyntaxOk = syntaxError(source) === null;
  let current = source;
  const results: string[] = [];
  const changed: WorkflowEditChange[] = [];
  edits.forEach((edit, i) => {
    let applied: Applied;
    try {
      if (edit.op === 'set') applied = applySet(current, edit);
      else if (edit.op === 'remove') applied = applyRemove(current, edit);
      else applied = applyReplace(current, edit);
    } catch (e) {
      // 원문은 멀쩡했는데 앞 edit 이 문법을 깨서 이 edit 이 path 로 위치를 못 찾았으면, 원문 탓이 아니라 그 앞 edit 탓으로 알린다(리뷰 후속 ②).
      const usesPath = edit.op !== 'replace' || edit.path !== undefined;
      const broken = usesPath && sourceSyntaxOk ? syntaxError(current) : null;
      if (broken !== null) {
        const j = brokeAndStayedBroken(results, (text) => syntaxError(text) !== null);
        throw new Error(
          `failedEdit ${j}: 이 edit 뒤 YAML 문법이 깨져(${broken}) edit ${i} 이 path 로 위치를 찾을 수 없습니다 — ${NOT_SAVED}`,
        );
      }
      throw new Error(`failedEdit ${i}: ${(e as Error).message} — ${NOT_SAVED}`);
    }
    changed.push(describeChange(i, applied));
    current = applied.yaml;
    results.push(current);
  });
  const check =
    edits.some((e) => e.path !== undefined) || parsesCleanly(source)
      ? assertParses
      : sourceSyntaxOk
        ? assertSyntax
        : null;
  if (check !== null) {
    try {
      check(current);
    } catch (e) {
      const first = brokeAndStayedBroken(results, (text) => {
        try {
          check(text);
          return false;
        } catch {
          return true;
        }
      });
      throw new Error(`failedEdit ${first}: ${(e as Error).message} — ${NOT_SAVED}`);
    }
  }
  return { yaml: current, changed };
}
