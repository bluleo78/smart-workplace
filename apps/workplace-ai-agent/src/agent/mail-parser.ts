// 7d·WP-149: 원본/개인 분석·코칭·이슈 초안 JSON 파싱 유틸.
// ⚠️ 과거 CLI stream-json 라인 → 최종 텍스트 추출은 `extractResultText` 가 맡았으나,
// collect 경로가 AgentRunner(Task 5)로 이관되며 provider-neutral `finalText`(runner-events.ts)
// 로 대체됐다(의미 동일: result.text 우선, 없으면 assistant_text join). 이 함수는 제거.

import { MAIL_CATEGORIES } from '@smart-workplace/mcp-tools-shared';

import { normalizePriority } from './issue-priority.js';
import { oneLine } from './memory-block.js';
import { parseJsonLenient, topLevelJsonObjectSpans } from './json-extract.js';
import { ModelOutputError } from './provider-error.js';

/** 메일 분류 5종 — 공용 정의(mcp-tools-shared, API EmailMessageRepository.CATEGORIES 와 같은 순서) 하나를 쓴다(WP-1346). */
const CATEGORIES: readonly string[] = MAIL_CATEGORIES;

/** 코칭 평가 차원 화이트리스트. */
const COACHING_DIMENSIONS = ['TONE', 'CLARITY', 'COMPLETENESS'];

/**
 * 초안 코칭 JSON 파싱: {notes:[{dimension,message}], improvedBodyHtml}.
 * 알 수 없는 dimension 노트는 (유효 JSON 안에서만) 제외한다.
 * ⚠️ JSON 이 없거나 깨졌으면 throw — 빈 결과로 폴백하면 "고칠 곳 없어요"라는 거짓 신호가 되므로
 * 호출부(러너→라우트)가 502 로 전파하고 프론트는 에러 UI 를 띄운다.
 */
export function parseDraftCoachingJson(text: string): {
  notes: { dimension: string; message: string }[];
  improvedBodyHtml: string;
} {
  const m = text.match(/\{[\s\S]*\}/);
  if (!m) throw new ModelOutputError(`코칭 JSON 없음: ${text.slice(0, 120)}`);
  // JSON.parse 실패 시 그대로 throw (폴백 금지).
  const obj = JSON.parse(m[0]) as { notes?: unknown; improvedBodyHtml?: unknown };
  const rawNotes = Array.isArray(obj.notes) ? obj.notes : [];
  const notes = rawNotes
    .map((n) => n as { dimension?: unknown; message?: unknown })
    .filter(
      (n) =>
        typeof n.dimension === 'string' &&
        COACHING_DIMENSIONS.includes(n.dimension) &&
        typeof n.message === 'string' &&
        n.message.length > 0,
    )
    .map((n) => ({ dimension: n.dimension as string, message: n.message as string }));
  const improvedBodyHtml = typeof obj.improvedBodyHtml === 'string' ? obj.improvedBodyHtml : '';
  return { notes, improvedBodyHtml };
}

// #520 메일→이슈 초안 JSON 파싱. 코드펜스 제거 후 JSON.parse. 실패 시 throw(빈 폴백 금지 — 거짓 성공 신호 방지).
export function parseIssueDraftJson(text: string): {
  title: string;
  body: string;
  priority: string;
  projectKey?: string;
} {
  const cleaned = text.trim().replace(/^```(?:json)?/i, '').replace(/```$/i, '').trim();
  const obj = JSON.parse(cleaned) as Record<string, unknown>;
  const title = String(obj.title ?? '').trim();
  const body = String(obj.body ?? '').trim();
  if (!title) throw new Error('issue-draft: title 누락');
  // 우선순위 5단계(WP-886)만 통과, 그 밖은 MID — 서버 @Pattern 에 걸려 승격이 400 나지 않게. trim+대문자는 분류 러너와 같은 규칙.
  const priority: string = normalizePriority(obj.priority);
  const projectKey =
    typeof obj.projectKey === 'string' && obj.projectKey.trim() ? obj.projectKey.trim() : undefined;
  return { title, body, priority, projectKey };
}

// ───────────────────────────── WP-149 원본/개인 분석 파서 ─────────────────────────────

/**
 * 모델 출력에서 JSON 객체 하나를 꺼낸다. 코드펜스·앞뒤 잡설을 걷고, 각 '{' 에서 짝 맞는 '}' 까지(문자열 안 중괄호는 무시)를
 * 순서대로 읽어 처음 파싱되는 객체를 돌려준다 — 모델이 객체를 이어 붙여 내도({..}{..}) 첫 완결 객체를 읽는다(WP-2105).
 * 모델이 문자열 안에 날 줄바꿈을 넣으면 JSON.parse 가 실패하므로 문자열 안 제어문자만 이스케이프해 한 번 더 읽는다 —
 * 그렇지 않으면 같은 메일이 매 백필마다 실패·재시도된다.
 */
export function extractJsonObject(text: string): Record<string, unknown> {
  // 바깥을 감싼 코드펜스만 걷는다(맨 앞 ```json·맨 뒤 ```) — 문자열 값 안의 코드펜스(예: body 의 코드 예시)는 본문이므로 지우지 않는다.
  const s = text.trim().replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/i, '');
  // 최상위 후보만 훑는다(json-extract) — 잘려서 짝 없는 '{' 이후의 중첩 객체는 후보로 나오지 않는다.
  let firstError = '';
  let sawCandidate = false;
  for (const span of topLevelJsonObjectSpans(s)) {
    sawCandidate = true;
    let parsed: unknown;
    try {
      parsed = parseJsonLenient(span.text);
    } catch (e) {
      // 이 후보는 JSON 이 아니다 — 첫 후보의 오류만 사유로 남기고 다음 최상위 후보로 넘어간다.
      if (!firstError) firstError = (e as Error).message;
      continue;
    }
    // 후보는 '{' 로 시작하는 범위라 파싱 결과가 늘 객체다(배열·원시값은 나올 수 없다) — 그래서 모양 검사·「객체가 아님」 갈래를 두지 않는다.
    return parsed as Record<string, unknown>;
  }
  if (!sawCandidate) throw new ModelOutputError(`분석 JSON 없음: ${text.slice(0, 120)}`);
  throw new ModelOutputError(`분석 JSON 파싱 실패: ${firstError}`);
}

/**
 * 5종 밖 이름(근접어) → 분류(WP-1340, 설계 3.3). 모델이 "광고"처럼 허용 밖 이름을 내면 예전엔 null 로 버려져 그 메일이 업무 보기에 영구히 남았다.
 * 키는 소문자다 — pickCategory 가 소문자·trim 후 정확히 일치할 때만 찾는다(부분 일치는 "업무용"→업무 같은 오판을 만들어 쓰지 않는다).
 * 영문 이름은 모델이 영어로 답하는 경우를 위한 것이다.
 */
const CATEGORY_SYNONYMS: Record<string, string> = {
  광고: '프로모션',
  홍보: '프로모션',
  마케팅: '프로모션',
  할인: '프로모션',
  이벤트: '프로모션',
  promotion: '프로모션',
  promotions: '프로모션',
  ad: '프로모션',
  ads: '프로모션',
  advertisement: '프로모션',
  marketing: '프로모션',
  구독: '뉴스레터',
  소식지: '뉴스레터',
  뉴스: '뉴스레터',
  newsletter: '뉴스레터',
  newsletters: '뉴스레터',
  시스템: '알림',
  거래: '알림',
  영수증: '알림',
  notification: '알림',
  notifications: '알림',
  receipt: '알림',
  일: '업무',
  협업: '업무',
  work: '업무',
  지인: '개인',
  personal: '개인',
};

/** 허용 카테고리(+근접어)만. 맞출 수 없는 값은 null — 예전 '업무' 폴백은 원본 분류를 오염시켰다. */
function pickCategory(v: unknown): string | null {
  if (typeof v !== 'string') return null;
  const t = v.trim();
  if (CATEGORIES.includes(t)) return t;
  return CATEGORY_SYNONYMS[t.toLowerCase()] ?? null;
}

/** 공백 아닌 문자열만(공백·비문자열 → null). */
function pickText(v: unknown): string | null {
  return typeof v === 'string' && v.trim() ? v.trim() : null;
}

/** ③ 응답 파싱. 요청하지 않은 항목은 null. */
export function parseContentAnalysisJson(
  text: string,
  flags: { includeCategory: boolean; includeSummary: boolean },
): { category: string | null; summary: string | null } {
  const obj = extractJsonObject(text);
  return {
    category: flags.includeCategory ? pickCategory(obj.category) : null,
    summary: flags.includeSummary ? pickText(obj.summary) : null,
  };
}

/**
 * 분류 일괄 응답 파싱 — {"results":[{"id":n,"category":"..."}]}.
 * 요청한 ids 순서대로 결과를 만든다: 응답에 없거나 허용 밖 값이면 null, 요청하지 않은 id 는 버린다
 * (다른 메일에 분류가 잘못 저장되지 않게). id 는 숫자 또는 정수 문자열("7")을 받는다.
 * results 배열이 없거나, 요청 id 가 하나도 응답에 없으면(전혀 다른 id 만 돌려준 경우) 형식 오류로 던진다 —
 * 그대로 두면 배치 전체가 null 로 기록돼 분류 대상에서 영구히 빠진다. 일부만 빠진 건 항목별 null 로 둔다.
 */
export function parseClassifyBatchJson(
  text: string,
  ids: number[],
): { id: number; category: string | null }[] {
  const obj = extractJsonObject(text);
  if (!Array.isArray(obj.results)) {
    throw new ModelOutputError('classify-batch 응답에 results 배열이 없습니다');
  }
  const byId = new Map<number, string | null>();
  for (const r of obj.results as unknown[]) {
    if (r && typeof r === 'object') {
      const { id, category } = r as { id?: unknown; category?: unknown };
      // 모델이 id 를 "7" 처럼 숫자 문자열로 돌려주는 경우도 있어 정수 문자열은 숫자로 받아들인다
      // (거르면 그 배치 전체가 null 로 기록돼 다음 분류 대상에서 빠진다).
      const numericId = typeof id === 'string' && /^\d+$/.test(id) ? Number(id) : id;
      if (typeof numericId === 'number') byId.set(numericId, pickCategory(category));
    }
  }
  if (ids.length > 0 && !ids.some((id) => byId.has(id))) {
    throw new ModelOutputError('classify-batch 응답에 요청한 id 가 하나도 없습니다');
  }
  return ids.map((id) => ({ id, category: byId.get(id) ?? null }));
}

/** WP-2391: 메일에서 뽑은 할 일 제안 한 건. */
export interface MailTodo {
  kind: 'MY_TASK' | 'AWAITING_REPLY';
  action: string;
  dueDate: string | null;
  evidence: string | null;
}
const TODO_KINDS: readonly string[] = ['MY_TASK', 'AWAITING_REPLY'];
/** WP-2393 보낸 메일(mailDirection=SENT)에서 남기는 종류 — 내가 보낸 메일에서 「내가 할 일」은 뽑지 않는다. */
const SENT_TODO_KINDS: readonly string[] = ['AWAITING_REPLY'];
const TODO_MAX_COUNT = 5;
const TODO_ACTION_MAX = 120; // DB title VARCHAR(200) 안쪽
const TODO_EVIDENCE_MAX = 300;

/** YYYY-MM-DD 이면서 실제 있는 날짜일 때만 돌려준다(그 외 「금요일」·2026-13-40 은 null). */
function pickIsoDate(v: unknown): string | null {
  if (typeof v !== 'string') return null;
  const s = v.trim();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) return null;
  const d = new Date(`${s}T00:00:00Z`);
  return Number.isNaN(d.getTime()) || d.toISOString().slice(0, 10) !== s ? null : s;
}

/** 앞에서 코드 포인트 max 개만 남긴다 — String.slice 는 UTF-16 단위라 이모지 같은 서로게이트 쌍을 반쪽으로 자를 수 있다(API 의 Texts.headCodePoints 와 같은 기준). */
function headCodePoints(s: string, max: number): string {
  // UTF-16 길이가 코드 포인트 수 이상이므로 짧으면 배열을 만들지 않는다
  if (s.length <= max) return s;
  const cps = Array.from(s);
  return cps.length <= max ? s : cps.slice(0, max).join('');
}

/**
 * todos 배열을 걸러 돌려준다 — 허용 kind 만, action 이 비지 않은 것만(120자 자름), evidence 300자 자름, dueDate 는 날짜 형식만, 최대 5건.
 * kinds 를 주면 그 종류만 남긴다(WP-2393 보낸 메일은 회신 대기만) — 종류를 먼저 거르고 5건 상한을 세어, 버릴 종류가 앞에 많아도 남길 항목이 밀려나지 않게 한다.
 * 형식이 틀려도 throw 하지 않고 [] — 할 일 제안 때문에 needsReply 저장이 막히면 안 된다.
 */
function pickTodos(v: unknown, kinds: readonly string[] = TODO_KINDS): MailTodo[] {
  if (!Array.isArray(v)) return [];
  const out: MailTodo[] = [];
  for (const raw of v as unknown[]) {
    if (out.length >= TODO_MAX_COUNT) break;
    if (!raw || typeof raw !== 'object') continue;
    const t = raw as Record<string, unknown>;
    // kinds 는 TODO_KINDS 의 부분집합이다(기본값 TODO_KINDS) — 허용 종류 거르기를 겸한다
    if (typeof t.kind !== 'string' || !kinds.includes(t.kind)) continue;
    const action = typeof t.action === 'string' ? t.action.trim() : '';
    if (!action) continue;
    const evidence = typeof t.evidence === 'string' ? t.evidence.trim() : '';
    out.push({
      kind: t.kind as MailTodo['kind'],
      action: headCodePoints(action, TODO_ACTION_MAX),
      dueDate: pickIsoDate(t.dueDate),
      evidence: evidence ? headCodePoints(evidence, TODO_EVIDENCE_MAX) : null,
    });
  }
  return out;
}

/**
 * ④ 응답 파싱(WP-1341: 요청했으면 personalCategory 도). needsReply 를 요청했는데 boolean 이 아니면 throw(→ 502 → api 는 시도 기록 안 함, 다음 백필 재시도).
 * personalSummary 는 문자열(공백이면 null)·null 이면 유효, 그 외(누락·숫자 등)는 personalSummaryValid=false 로 알려
 * api 가 needsReply 만 저장하게 한다.
 */
export function parsePersonalAnalysisJson(
  text: string,
  flags: { includeNeedsReply: boolean; includePersonalSummary: boolean; includeCategory: boolean; includePersonalCategory?: boolean; includeTodos?: boolean; mailDirection?: 'RECEIVED' | 'SENT' },
): {
  needsReply: boolean | null;
  personalSummary: string | null;
  personalSummaryValid: boolean;
  category: string | null;
  personalCategory: string | null;
  /** WP-2391: 요청 안 했으면 null, 요청했으면 걸러진 배열(없거나 틀리면 []). */
  todos: MailTodo[] | null;
} {
  const obj = extractJsonObject(text);
  let needsReply: boolean | null = null;
  if (flags.includeNeedsReply) {
    if (typeof obj.needsReply !== 'boolean') throw new ModelOutputError(`needsReply 누락: ${text.slice(0, 120)}`);
    needsReply = obj.needsReply;
  }
  let personalSummary: string | null = null;
  let personalSummaryValid = false;
  if (flags.includePersonalSummary) {
    const v = obj.personalSummary;
    if (v === null) {
      personalSummaryValid = true;
    } else if (typeof v === 'string') {
      personalSummaryValid = true;
      personalSummary = v.trim() || null;
    }
  }
  return {
    needsReply,
    personalSummary,
    personalSummaryValid,
    category: flags.includeCategory ? pickCategory(obj.category) : null,
    // WP-1341: 개인 분류도 같은 허용 목록·근접어 규칙. 맞출 수 없으면 null(API 는 공용 분류를 그대로 쓴다).
    personalCategory: flags.includePersonalCategory ? pickCategory(obj.personalCategory) : null,
    // WP-2393: 보낸 메일(mailDirection=SENT)은 모델이 MY_TASK 를 섞어 내도 회신 대기만 남긴다(종류를 먼저 걸러 5건 상한에 밀리지 않게).
    todos: flags.includeTodos ? pickTodos(obj.todos, flags.mailDirection === 'SENT' ? SENT_TODO_KINDS : TODO_KINDS) : null,
  };
}

// ───────────────────────────── WP-1341 분류 교정 학습 ─────────────────────────────

/** 학습 판단 — 새 기억(CREATE)·기존 기억 고치기(UPDATE)·할 것 없음(NONE). */
export type LearnCategoryAction = 'CREATE' | 'UPDATE' | 'NONE';
export interface LearnCategoryResult {
  action: LearnCategoryAction;
  memoryId: number | null;
  content: string | null;
}
const LEARN_ACTIONS: readonly string[] = ['CREATE', 'UPDATE', 'NONE'];
/** 기억 한 줄 상한(코드포인트) — 프롬프트의 「120자 이내」와 같다. */
export const LEARN_CONTENT_MAX = 120;

/**
 * 학습 응답 파싱 — {"action":…,"memoryId"?:n,"content"?:"…"}.
 * 형식을 어기면 throw 한다(→ 라우트 502 → API 는 학습만 NONE 으로 돌려준다). 잘못된 기억을 저장하거나 남의 기억 id 를 고치는 것보다 아무것도 하지 않는 편이 안전하다.
 * - action 이 CREATE·UPDATE·NONE 밖이면 throw
 * - UPDATE 의 memoryId 가 요청 기억 목록(memoryIds)에 없으면 throw — 모델이 지어낸 id 로 다른 기억을 덮지 않게
 * - CREATE·UPDATE 의 content 가 (줄바꿈을 접고 trim 한 뒤) 1~120자 밖이면 throw
 */
export function parseLearnCategoryJson(text: string, memoryIds: number[]): LearnCategoryResult {
  const obj = extractJsonObject(text);
  const action = obj.action;
  if (typeof action !== 'string' || !LEARN_ACTIONS.includes(action)) {
    throw new ModelOutputError(`learn-category: 알 수 없는 action: ${text.slice(0, 120)}`);
  }
  if (action === 'NONE') return { action: 'NONE', memoryId: null, content: null };
  // 기억은 한 줄로 저장·표시되므로 줄바꿈·연속 공백을 한 칸으로 접는다.
  const content = typeof obj.content === 'string' ? oneLine(obj.content) : '';
  const length = [...content].length;
  if (length < 1 || length > LEARN_CONTENT_MAX) {
    throw new ModelOutputError(`learn-category: content 길이 ${length}자(1~${LEARN_CONTENT_MAX}자)`);
  }
  if (action === 'CREATE') return { action: 'CREATE', memoryId: null, content };
  const raw = obj.memoryId;
  const memoryId = typeof raw === 'string' && /^\d+$/.test(raw) ? Number(raw) : raw;
  if (typeof memoryId !== 'number' || !memoryIds.includes(memoryId)) {
    throw new ModelOutputError(`learn-category: 요청에 없는 기억 id: ${String(raw)}`);
  }
  return { action: 'UPDATE', memoryId, content };
}

/** JSON 문자열 값의 이스케이프(\n·\r·\t·\"·\\·\/)를 풀어 원문으로 되돌린다 — 느슨한 추출 전용. */
function unescapeJsonString(s: string): string {
  return s.replace(/\\([nrt"\\/])/g, (_m, c: string) =>
    c === 'n' ? '\n' : c === 'r' ? '\r' : c === 't' ? '\t' : c,
  );
}

/**
 * 깨진 JSON 에서 `"key":"…"` 문자열 값을 느슨하게 꺼낸다. 모델이 본문 안 큰따옴표를 이스케이프하지 않아도 값 끝을 찾도록,
 * 끝을 "다른 키가 뒤따르는 따옴표(`","other":`)" 또는 "마지막 `"}`" 로 잡는다(값 안쪽의 따옴표는 그대로 본문으로 본다).
 * 끝을 못 찾으면(출력이 잘림) null — 잘린 본문을 그대로 쓰면 사용자가 불완전한 메일을 모르고 보내기 때문에 복구하지 않는다.
 */
function looseStringValue(text: string, key: string, otherKey: string): string | null {
  const head = new RegExp(`"${key}"\\s*:\\s*"`).exec(text);
  if (!head) return null;
  const rest = text.slice(head.index + head[0].length);
  const next = new RegExp(`"\\s*,\\s*"${otherKey}"\\s*:`).exec(rest);
  let end = next ? next.index : -1;
  if (end < 0) {
    const closers = [...rest.matchAll(/"\s*\}/g)];
    if (closers.length === 0) return null;
    end = closers[closers.length - 1].index;
  }
  return unescapeJsonString(rest.slice(0, end));
}

/**
 * WP-576 새 메일 초안 출력 파싱. 모델이 JSON({subject?, body})을 주면 그 값을 쓴다.
 * - 출력이 `{` 로 시작(코드펜스 제외)하면 JSON 으로 본다. 파싱이 깨졌으면 body·subject 문자열만 느슨하게 꺼내고, body 를 못 꺼내면 throw —
 *   깨진 JSON 원문(`{"subject":…`)이 메일 본문으로 들어가는 것을 막는다(라우트가 502 로 돌려준다).
 * - `{` 로 시작하지 않는 평문이면 코드펜스를 걷은 전체를 본문으로 쓴다.
 * - 본문이 비면 throw. wantSubject=false 면 subject 는 항상 null(사용자가 이미 쓴 제목을 덮지 않는다).
 */
export function parseComposeDraft(
  text: string,
  wantSubject: boolean,
): { subject: string | null; body: string } {
  const plain = text.trim().replace(/^```[a-z]*\s*/i, '').replace(/\s*```$/, '').trim();
  let subject = '';
  let body = plain;
  if (plain.startsWith('{')) {
    let obj: Record<string, unknown> | null = null;
    try {
      obj = extractJsonObject(plain);
    } catch {
      // 깨진 JSON → 아래 느슨한 추출
    }
    if (obj && typeof obj.body === 'string') {
      body = obj.body;
      subject = typeof obj.subject === 'string' ? obj.subject : '';
    } else {
      body = looseStringValue(plain, 'body', 'subject') ?? '';
      subject = looseStringValue(plain, 'subject', 'body') ?? '';
    }
  }
  body = body.trim();
  if (!body) throw new ModelOutputError(`compose-draft: 본문을 얻지 못함: ${text.slice(0, 120)}`);
  subject = wantSubject ? subject.trim() : '';
  return { subject: subject || null, body };
}

// ───────────────────────────── WP-2394 회신 대기 답장 판정 ─────────────────────────────

/** 답장 판정 — 요청을 충족(ANSWERED)·나중에 답하겠다는 중간 답(INTERIM)·무관(UNRELATED). */
export type ReplyVerdict = 'ANSWERED' | 'INTERIM' | 'UNRELATED';
export interface ReplyCheckResult {
  verdict: ReplyVerdict;
  nextAction: string | null;
  evidence: string | null;
}
const REPLY_VERDICTS: readonly string[] = ['ANSWERED', 'INTERIM', 'UNRELATED'];
const REPLY_NEXT_ACTION_MAX = 200; // 제안 제목(DB title VARCHAR(200)) 안쪽
const REPLY_EVIDENCE_MAX = 300;

/**
 * 답장 판정 응답 파싱 — verdict 가 셋 밖이면 UNRELATED(자동 완료를 하지 않는 안전한 쪽), nextAction 은 INTERIM 일 때만(200자),
 * evidence 는 300자까지. JSON 이 없으면 extractJsonObject 가 throw → 502 → 호출 측이 커서를 옮기지 않고 다음 회차에 재시도한다.
 */
export function parseReplyCheck(text: string): ReplyCheckResult {
  const obj = extractJsonObject(text);
  const verdict = typeof obj.verdict === 'string' && REPLY_VERDICTS.includes(obj.verdict) ? (obj.verdict as ReplyVerdict) : 'UNRELATED';
  const next = typeof obj.nextAction === 'string' ? obj.nextAction.trim() : '';
  const evidence = typeof obj.evidence === 'string' ? obj.evidence.trim() : '';
  return {
    verdict,
    nextAction: verdict === 'INTERIM' && next ? headCodePoints(next, REPLY_NEXT_ACTION_MAX) : null,
    evidence: evidence ? headCodePoints(evidence, REPLY_EVIDENCE_MAX) : null,
  };
}

// ───────────────────────────── WP-2395 내가 할 일 스레드 새 메일 판정 ─────────────────────────────

/** 할 일 판정 — 요청 취소(CANCELED)·동료가 대신 처리(DONE_BY_OTHER)·그 밖(NONE). */
export type TaskCheckVerdict = 'CANCELED' | 'DONE_BY_OTHER' | 'NONE';
export interface TaskCheckResult {
  verdict: TaskCheckVerdict;
  evidence: string;
}
const TASK_CHECK_VERDICTS: readonly string[] = ['CANCELED', 'DONE_BY_OTHER', 'NONE'];
const TASK_CHECK_EVIDENCE_MAX = 300;

/**
 * 할 일 판정 응답 파싱 — verdict 가 셋 밖이면 NONE(자동 완료를 하지 않는 안전한 쪽), evidence 는 300자까지(없으면 '').
 * JSON 이 없으면 extractJsonObject 가 throw → 502 → 호출 측이 다음 회차에 재시도한다.
 */
export function parseTaskCheck(text: string): TaskCheckResult {
  const obj = extractJsonObject(text);
  const verdict = typeof obj.verdict === 'string' && TASK_CHECK_VERDICTS.includes(obj.verdict) ? (obj.verdict as TaskCheckVerdict) : 'NONE';
  const evidence = typeof obj.evidence === 'string' ? obj.evidence.trim() : '';
  return { verdict, evidence: headCodePoints(evidence, TASK_CHECK_EVIDENCE_MAX) };
}
