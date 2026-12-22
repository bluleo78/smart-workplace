// WP-3233 회의록 항목 뽑기 러너 — 녹음 전문에서 근거 번호가 붙은 항목을 뽑고(extract), 구간별 결과를 합친다(merge).
// 도구 없는 1턴 텍스트 in/out 이라 runText 를 쓴다. 회의 내용(발화·본문)은 로그에 남기지 않는다.
import { firstJsonArray, firstJsonObject } from './json-extract.js';
import { escapeClosingTags } from './prompt-escape.js';
import { WIKI_MINUTES_EXTRACT_PROMPT, WIKI_MINUTES_MERGE_PROMPT } from './prompts/wiki.js';
import { runText } from './run-mail-ai.js';
import type { RunAgentDeps } from './run-agent.js';

export const MINUTES_SECTIONS = ['agenda', 'decision', 'todo', 'check'] as const;
export type MinutesSection = (typeof MINUTES_SECTIONS)[number];

/** 회의록 항목 한 건 — API AgentItem 과 1:1. */
export interface MinutesItem {
  section: MinutesSection;
  text: string;
  owner: string | null;
  due: string | null;
  refs: number[];
}

export interface MinutesUtterance {
  n: number;
  speaker: string | null;
  text: string;
}

export interface WikiMinutesInput {
  step: 'extract' | 'merge';
  title: string;
  notes: string;
  utterances?: MinutesUtterance[] | null;
  items?: MinutesItem[] | null;
  assistantAgentId: number;
  model: string;
  maxTurns: number;
  timeoutMs: number;
}

/** 모델 출력은 항목 목록이 아니면(JSON 아님·모양 틀림) 두 번 시도한 뒤 이 메시지로 실패한다 — 빈 목록으로 바꾸지 않는다. */
export const INVALID_MINUTES = 'invalid_minutes';

/** 긴 전문의 항목 JSON 은 기본 파싱 상한(8000자)을 넘을 수 있어 넉넉히 연다. */
const PARSE_LIMIT = 400_000;

/**
 * 제목·전문·본문·항목 안의 닫는 태그(`</title`·`</transcript`·`</notes`·`</items`, 대소문자 무관)를 `<\/…` 로 바꾼다 —
 * 자료가 경계를 닫고 그 뒤에 지시문을 끼워 넣는 프롬프트 주입을 막는다. 읽는 뜻은 그대로다.
 */
export function escapeMinutesText(text: string): string {
  return escapeClosingTags(text, ['title', 'transcript', 'notes', 'items']);
}

/**
 * 발화 글·화자 안의 「[숫자]」(`[12]`·`[ 3 ]`)를 `\[12\]` 로 이스케이프한다 — 줄 머리의 발화 번호 「[번호]」 와 같은 꼴이라, 그대로 두면 한 발화
 * 안에 가짜 발화 줄을 끼워 넣어 모델이 엉뚱한 번호를 근거로 대게 할 수 있다. 읽는 뜻은 그대로다.
 */
export function escapeRefMarks(text: string): string {
  return text.replace(/\[(\s*\d+\s*)\]/g, '\\[$1\\]');
}

/** 발화 한 줄 — 줄바꿈은 공백으로 접어 한 발화가 한 줄이 되게 한다(번호 위치를 흐리지 않는다). 글 안의 번호 꼴은 이스케이프한다. */
function utteranceLine(u: MinutesUtterance): string {
  const text = escapeRefMarks(escapeMinutesText(u.text).replace(/\s*\n\s*/g, ' '));
  const speaker = u.speaker ? escapeRefMarks(escapeMinutesText(u.speaker).replace(/\s+/g, ' ')) : '화자 미상';
  return `[${u.n}] ${speaker}: ${text}`;
}

/**
 * 모델 출력에서 항목을 꺼낸다. 컨테이너(`{items:[…]}` 또는 배열)를 못 찾으면 null, 모양이 틀린 항목은 버린다. 내용이 있는 항목이 모두 모양이
 * 틀렸으면 null — 빈 목록으로 돌리면 「기록할 내용 없음」 으로 잘못 끝난다. 빈 목록이거나 글이 빈 자리표시 항목뿐이면 빈 목록이다(잡담뿐인 한
 * 부분 때문에 긴 회의 전체가 실패하지 않게).
 */
function parseItems(text: string): MinutesItem[] | null {
  const obj = firstJsonObject(text, PARSE_LIMIT);
  const raw = obj && Array.isArray(obj.items) ? obj.items : firstJsonArray(text, PARSE_LIMIT);
  if (!raw) return null;
  const items: MinutesItem[] = [];
  let malformed = false; // 내용은 있는데 모양이 틀린 항목이 있었는지
  for (const r of raw) {
    if (r === null) continue;
    if (typeof r !== 'object') {
      malformed = true;
      continue;
    }
    const o = r as Record<string, unknown>;
    const section = MINUTES_SECTIONS.find((s) => s === o.section);
    const itemText = typeof o.text === 'string' ? o.text.trim() : '';
    if (!itemText && (o.text == null || typeof o.text === 'string')) continue;
    const str = (v: unknown): string | null => (typeof v === 'string' && v.trim() ? v.trim() : null);
    // 번호를 글자로 준 근거("3")도 받는다.
    const given: unknown[] = Array.isArray(o.refs) ? o.refs : [];
    const refs = given
      .map((n) => (typeof n === 'string' && /^\d+$/.test(n.trim()) ? Number(n) : n))
      .filter((n): n is number => Number.isInteger(n));
    if (!section || !itemText || !Array.isArray(o.refs) || (given.length > 0 && refs.length === 0)) {
      malformed = true;
      continue;
    }
    items.push({ section, text: itemText, owner: str(o.owner), due: str(o.due), refs });
  }
  return malformed && items.length === 0 ? null : items;
}

/**
 * 허용한 번호 밖의 근거를 버리고(중복 제거), 근거가 하나도 안 남은 항목은 뺀다 — 근거 없는 항목은 환각일 수 있어 싣지 않는다.
 */
export function keepEvidenced(items: MinutesItem[], allowed: ReadonlySet<number>): MinutesItem[] {
  return items
    .map((it) => ({ ...it, refs: [...new Set(it.refs.filter((n) => allowed.has(n)))] }))
    .filter((it) => it.refs.length > 0);
}

/** extract·merge 한 단계를 실행한다. 입력이 비면 호출부(라우트 스키마)가 400 으로 막는다. */
export async function runWikiMinutes(i: WikiMinutesInput, deps: RunAgentDeps): Promise<{ items: MinutesItem[] }> {
  let system: string;
  let material: string;
  let allowed: Set<number>;
  if (i.step === 'extract') {
    const utterances = i.utterances ?? [];
    system = WIKI_MINUTES_EXTRACT_PROMPT;
    material = `<transcript>\n${utterances.map(utteranceLine).join('\n')}\n</transcript>`;
    allowed = new Set(utterances.map((u) => u.n));
  } else {
    const items = i.items ?? [];
    system = WIKI_MINUTES_MERGE_PROMPT;
    material = `<items>\n${escapeMinutesText(JSON.stringify(items))}\n</items>`;
    allowed = new Set(items.flatMap((it) => it.refs));
  }
  // 노트 제목도 사람이 쓴 글이라 지시문이 들어 있을 수 있다 — 태그 안의 자료로 싣고, 줄바꿈은 접어 한 줄로 둔다.
  const title = escapeMinutesText(i.title).replace(/\s*\n\s*/g, ' ');
  const userMessage = `<title>${title}</title>\n\n<notes>\n${escapeMinutesText(i.notes)}\n</notes>\n\n${material}`;

  // JSON 이 아니거나 항목의 모양이 모두 틀리면 한 번 더 요청한다. 그래도 아니면 실패 — 빈 목록으로 얼버무리지 않는다.
  for (let attempt = 0; attempt < 2; attempt++) {
    const text = await runText(system, userMessage, i, deps, 'wiki-minutes');
    const parsed = parseItems(text);
    if (parsed) return { items: keepEvidenced(parsed, allowed) };
  }
  throw new Error(INVALID_MINUTES);
}
