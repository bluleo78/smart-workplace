// 7d: 메일 AI 러너 — 비서 OAuth 토큰 fetch → SDK 단발 실행 → 파서.
// 원본/개인 분석·답장·코칭·이슈 초안 모두 도구 미사용 텍스트 in/out. MCP 서버·임시 config 불필요.
import type { MailCategory } from '@smart-workplace/mcp-tools-shared';

import { runnerFor } from './agent-runner.js';
import { type MemoryItem, withReadOnlyMemory } from './memory-block.js';
import { type SharedMemoryInput, withSharedMemory } from './shared-memory-block.js';
import { finalText } from './runner-events.js';
import {
  parseClassifyBatchJson,
  parseContentAnalysisJson,
  parseComposeDraft,
  parseDraftCoachingJson,
  parseIssueDraftJson,
  parseLearnCategoryJson,
  parsePersonalAnalysisJson,
  parseReplyCheck,
  type ReplyCheckResult,
  parseTaskCheck,
  type TaskCheckResult,
  type MailTodo,
  type LearnCategoryResult,
} from './mail-parser.js';
import {
  buildClassifyBatchPrompt,
  buildComposeDraftPrompt,
  buildContentAnalysisPrompt,
  buildPersonalAnalysisPrompt,
  MAIL_DRAFT_COACHING_PROMPT,
  MAIL_ISSUE_DRAFT_PROMPT,
  MAIL_LEARN_CATEGORY_PROMPT,
  MAIL_REPLY_CHECK_PROMPT,
  MAIL_TASK_CHECK_PROMPT,
  MAIL_REPLY_DRAFT_PROMPT,
} from './mail-system-prompt.js';
import { DEFAULT_MODEL } from './model-defaults.js';
import type { RunAgentDeps } from './run-agent.js';
import { statusDisplay } from './status-display.js';

interface BaseConfig {
  assistantAgentId: number;
  model: string;
  maxTurns: number;
  timeoutMs: number;
}
export interface ThreadMsg { from: string; date: string; body: string; }
export interface ReplyDraftInput extends BaseConfig, SharedMemoryInput { thread: ThreadMsg[]; replyingAs: string; memories?: MemoryItem[]; }
export interface DraftCoachingInput extends BaseConfig, SharedMemoryInput {
  // WP-404: 작성 에디터의 HTML(빈 줄=빈 <p></p>) — API 가 bodyHtml 을 넘긴다(없으면 텍스트).
  draftBody: string;
  thread: ThreadMsg[];
  replyingAs: string;
  // WP-381 읽기 전용 메모리.
  memories?: MemoryItem[];
}

// 공통: 토큰 fetch → SDK 단발 실행 → 최종 텍스트. 도구 미사용이라 MCP 서버/임시 config 불필요.
// export: issue 등 다른 AI 러너도 동일 패턴으로 재사용.
export async function runText(
  systemPrompt: string,
  userMessage: string,
  cfg: BaseConfig,
  deps: RunAgentDeps,
  tag: string,
): Promise<string> {
  const credential = await deps.client.getProviderCredential(cfg.assistantAgentId);
  const events = await runnerFor(credential).collect({
    userMessage,
    systemPrompt,
    // 우선순위: 요청 body(cfg.model) > redeem 응답(credential.model) > env/기본값.
    model: cfg.model ?? credential.model ?? process.env.WORKPLACE_AI_MODEL ?? DEFAULT_MODEL,
    maxTurns: cfg.maxTurns,
    credential,
    agentId: cfg.assistantAgentId,
    timeoutMs: cfg.timeoutMs,
    logTag: `${tag}:${cfg.assistantAgentId}`,
    includePartialMessages: false,
  });
  return finalText(events);
}

// 답장 초안: 스레드 전체 + 발신자 → {draftBody}
export async function runMailReplyDraft(
  input: ReplyDraftInput,
  deps: RunAgentDeps,
): Promise<{ draftBody: string }> {
  const convo = input.thread.map((m) => `--- ${m.from} (${m.date})\n${m.body}`).join('\n\n');
  // WP-381: 읽기 전용 메모리 블록을 요청문 맨 앞에(시스템 프롬프트는 그대로). WP-386: 그 뒤에 공용 블록.
  const userMessage = withReadOnlyMemory(
    input.memories,
    withSharedMemory(input, `당신은 ${input.replyingAs} 로서 아래 대화의 마지막 메일에 답장합니다.\n\n${convo}`),
  );
  return { draftBody: (await runText(MAIL_REPLY_DRAFT_PROMPT, userMessage, input, deps, 'mail-reply-draft')).trim() };
}

export interface ComposeDraftInput extends BaseConfig, SharedMemoryInput {
  instruction: string;
  to: string[];
  cc: string[];
  // 비었으면 AI 가 제목도 만든다(WP-576).
  subject: string;
  replyingAs: string;
  // 보내는 사람 표시 이름 — 맺음 인사의 "{이름} 드림" 에 쓴다(없으면 이름 줄 생략).
  senderName?: string | null;
  memories?: MemoryItem[];
}

/** 새 메일 초안 사용자 메시지(WP-576) — 작성자·받는사람·제목·지시를 라벨 블록으로. 메모리 블록은 호출부가 앞에 붙인다. */
export function buildComposeDraftUserMessage(input: ComposeDraftInput): string {
  // 받는사람·제목은 사용자가 정한 값이라 줄바꿈으로 "[나] …" 같은 가짜 블록 줄을 만들지 못하게 oneLine 으로 접는다.
  const list = (a: string[]) => {
    const v = oneLines(a);
    return v.length ? v.join(', ') : '(없음)';
  };
  const subject = oneLine(input.subject);
  const name = oneLine(input.senderName);
  const lines = [
    `당신은 ${oneLine(input.replyingAs)} 로서 새 메일을 씁니다.`,
    ...(name ? [`[나] ${name}`] : []),
    `[받는사람] ${list(input.to)}`,
    `[참조] ${list(input.cc)}`,
    `[제목] ${subject || '(아직 없음)'}`,
    `[작성 지시]\n${input.instruction.trim()}`,
  ];
  return lines.join('\n');
}

// 새 메일 초안(WP-576): 지시·받는사람·제목 → {subject(제목이 비었을 때만), body(평문)}. 파싱 실패 시 전체를 본문으로.
export async function runMailComposeDraft(
  input: ComposeDraftInput,
  deps: RunAgentDeps,
): Promise<{ subject: string | null; body: string }> {
  const wantSubject = input.subject.trim() === '';
  const userMessage = withReadOnlyMemory(
    input.memories,
    withSharedMemory(input, buildComposeDraftUserMessage(input)),
  );
  const text = await runText(buildComposeDraftPrompt(wantSubject), userMessage, input, deps, 'mail-compose-draft');
  return parseComposeDraft(text, wantSubject);
}

export interface IssueDraftInput extends BaseConfig, SharedMemoryInput {
  subject: string;
  body: string;
  candidateProjects: { key: string; name: string }[];
  memories?: MemoryItem[]; // WP-381 읽기 전용 메모리 (WP-386 공용 메모리는 SharedMemoryInput)
}

// #520 메일→이슈 초안: 제목·본문·우선순위 + 후보 중 추천 projectKey.
export async function runMailIssueDraft(
  input: IssueDraftInput,
  deps: RunAgentDeps,
): Promise<{ title: string; body: string; priority: string; projectKey?: string }> {
  const projects = input.candidateProjects.map((p) => `- ${p.key}: ${p.name}`).join('\n') || '- (없음)';
  const userMessage = withReadOnlyMemory(
    input.memories,
    withSharedMemory(input, `제목: ${input.subject}\n\n본문:\n${input.body}\n\n후보 프로젝트:\n${projects}`),
  );
  return parseIssueDraftJson(
    await runText(MAIL_ISSUE_DRAFT_PROMPT, userMessage, input, deps, 'mail-issue-draft'),
  );
}

// 초안 코칭: 내 초안(+답장이면 원문 스레드) → {notes, improvedBodyHtml}
export async function runMailDraftCoaching(
  input: DraftCoachingInput,
  deps: RunAgentDeps,
): Promise<{ notes: { dimension: string; message: string }[]; improvedBodyHtml: string }> {
  const convo = input.thread.map((m) => `--- ${m.from} (${m.date})\n${m.body}`).join('\n\n');
  const context = convo ? `원문 대화(답장 상황):\n${convo}\n\n` : '';
  const userMessage = withReadOnlyMemory(
    input.memories,
    withSharedMemory(input, `${context}당신은 ${input.replyingAs} 입니다. 아래 내 초안을 코칭하세요.\n\n내 초안(HTML):\n${input.draftBody}`),
  );
  const text = await runText(MAIL_DRAFT_COACHING_PROMPT, userMessage, input, deps, 'mail-draft-coaching');
  return parseDraftCoachingJson(text);
}

// ───────────────────────────── WP-149 원본/개인 분석 ─────────────────────────────

/** ③ 원본 분석 입력 — 새 본문(api 의 NewContentExtractor 결과, 자동 발송이면 미리보기). */
export interface AnalyzeContentInput extends BaseConfig {
  subject: string;
  from: string;
  body: string;
  autoGenerated: boolean;
  /** WP-1342: 보낸 사람이 사내 구성원인가 — 구 API 는 보내지 않는다. */
  senderIsMember?: boolean;
  includeCategory: boolean;
  includeSummary: boolean;
}

/** 분류 일괄 입력 한 통(WP-185) — 본문은 API 가 새로 쓴 부분 앞 500자로 잘라 보낸다. */
export interface ClassifyBatchItem {
  id: number;
  from: string;
  subject: string;
  bodyHead: string;
  /** WP-1340: 대량·자동 발송 메일인가 — 구 API 는 보내지 않는다. */
  autoGenerated?: boolean;
  /** WP-1342: 보낸 사람이 사내 구성원인가 — 구 API 는 보내지 않는다. */
  senderIsMember?: boolean;
}

export interface ClassifyBatchInput extends BaseConfig {
  items: ClassifyBatchItem[];
}

/** To/CC 에서 [나]의 위치. UNKNOWN = 받는 사람 정보 없음(블록 생략). */
export type RecipientRole = 'TO' | 'CC' | 'NONE' | 'UNKNOWN';

/** 보낸 사람과 [나]의 관계(WP-150). SELF=나 자신, MEMBER=사내 구성원, CONTACT=내가 볼 수 있는 외부 연락처, UNKNOWN=알 수 없는 외부. */
export type SenderRelationKind = 'SELF' | 'MEMBER' | 'CONTACT' | 'UNKNOWN';

/** [나] — 주소는 필수(WP-149, ⑤ 규칙과 같은 집합). 이름·다른 이름·직함·소속은 WP-150 보강이며 api 가 조회에 실패하면 null 이다. */
export interface MeInfo {
  addresses: string[];
  name?: string | null;
  otherNames?: string[] | null;
  title?: string | null;
  groups?: string[] | null;
}

/** [보낸 사람] 관계 꼬리 — 관계 조회에 실패하면 api 가 null 로 보내고 꼬리를 생략한다. */
export interface SenderInfo {
  relation: SenderRelationKind;
  name?: string | null;
  title?: string | null;
  organization?: string | null;
  sameGroups?: string[] | null;
  favorite?: boolean | null;
}

/** [이전 메일] 1건 — 같은 스레드 직전 메일의 새로 쓴 부분(앞 500자, api 가 자름). */
export interface PriorMailInfo {
  fromMe: boolean;
  from: string;
  date: string;
  body: string;
}

/** [연결 이슈] — 이 메일로 만든 이슈. status 는 범주 TODO|IN_PROGRESS|DONE|CANCELED, statusName 은 프로젝트 상태 이름(구 API 는 없음, WP-869). */
export interface LinkedIssueInfo {
  key: string;
  title: string;
  status: string;
  statusName?: string | null;
}

/**
 * ④ 개인 분석 입력. WP-149 의 [나] 주소·받는 사람 위치에 WP-150 이 프로필·관계·이전 메일·연결 이슈·첨부를 더했다. 보강 필드는 모두 선택이다 —
 * 구버전 api 는 보내지 않고, 조회에 실패한 블록은 null 로 온다.
 */
export interface AnalyzePersonalInput extends BaseConfig {
  subject: string;
  fromAddress: string;
  fromName: string;
  body: string;
  autoGenerated: boolean;
  me: MeInfo;
  recipient: { myRole: RecipientRole; toCount: number; ccCount: number };
  sender?: SenderInfo | null;
  thread?: PriorMailInfo[] | null;
  linkedIssue?: LinkedIssueInfo | null;
  attachments?: string[] | null;
  includeNeedsReply: boolean;
  includePersonalSummary: boolean;
  includeCategory: boolean;
  /** WP-1341: 개인 비서일 때 메일 기억을 반영한 개인 분류를 받는다(구 API 는 생략). */
  includePersonalCategory?: boolean;
  /** WP-2391: 받은 메일에서 할 일 제안(todos)도 받는다(구 API 는 생략). */
  includeTodos?: boolean;
  /** WP-2393: 보낸 메일이면 SENT — 회신 대기(AWAITING_REPLY)만 뽑는다. 생략·RECEIVED 는 기존. */
  mailDirection?: 'RECEIVED' | 'SENT';
  /** WP-2391: 메일을 받은 시각(KST "YYYY-MM-DD(요일) HH:mm") — 「금요일까지」를 날짜로 바꾸는 기준. */
  receivedAt?: string | null;
  /** WP-1341: 공통 + 메일 범위 메모리(읽기 전용) — 개인 분류 판단 근거. 구 API 는 생략. */
  memories?: MemoryItem[];
}

/** 사내 구성원 신호 줄(WP-1342) — 분류 규칙(CATEGORY_RULE)이 이 줄 이름을 가리킨다. ③·분류 일괄·학습이 같은 문구를 쓴다. */
const MEMBER_SENDER_LINE = '[보낸 사람 구분] 사내 구성원';

/** ③ user message — [제목]·[보낸 사람]·([보낸 사람 구분])·([자동 발송])·[본문]. */
export function buildContentUserMessage(input: AnalyzeContentInput): string {
  const lines = [`[제목] ${input.subject}`, `[보낸 사람] ${input.from}`];
  if (input.senderIsMember) lines.push(MEMBER_SENDER_LINE);
  if (input.autoGenerated) lines.push('[자동 발송] 예');
  lines.push('[본문]', input.body);
  return lines.join('\n');
}

/** [받는 사람] 줄 — 위치를 모르면 null(블록 생략). */
function recipientLine(r: AnalyzePersonalInput['recipient']): string | null {
  const counts = `To ${r.toCount}명 · CC ${r.ccCount}명`;
  switch (r.myRole) {
    case 'TO':
      return `[받는 사람] 나는 To · ${counts}`;
    case 'CC':
      return `[받는 사람] 나는 CC · ${counts}`;
    case 'NONE':
      return `[받는 사람] 나는 To·CC 에 없음 · ${counts}`;
    default:
      return null;
  }
}

/**
 * 한 줄 값 — 줄바꿈을 공백으로 접는다. 표시 이름·파일명·이슈 제목은 발신자나 다른 사용자가 정할 수 있어, 줄바꿈을 넣어 "[나] …" 같은 가짜 블록
 * 줄을 만들지 못하게 한다(WP-150). 본문은 여러 줄 그대로 둔다.
 */
function oneLine(s: string | null | undefined): string {
  return (s ?? '').replace(/\s*[\r\n]+\s*/g, ' ').trim();
}

/** 한 줄 값 목록 — 접은 뒤 빈 값은 뺀다. */
function oneLines(list: string[] | null | undefined): string[] {
  return (list ?? []).map(oneLine).filter((s) => s.length > 0);
}

const RELATION_LABEL: Record<SenderRelationKind, string> = {
  SELF: '나 자신',
  MEMBER: '사내 구성원',
  CONTACT: '외부 연락처',
  UNKNOWN: '알 수 없는 외부',
};

/**
 * [나] 줄 — 이름이 있으면 "이름 (다른 이름: …) · 직함 · 소속: …" + 들여쓴 주소 줄, 없으면 WP-149 처럼 "[나] 주소: …" 한 줄.
 * ⚠️ api `UserMailProfile.render()` 와 같은 형식(양쪽 테스트로 고정).
 */
function meLines(me: MeInfo): string[] {
  const addresses = oneLines(me.addresses);
  const addressText = addresses.length > 0 ? `주소: ${addresses.join(', ')}` : null;
  const name = oneLine(me.name);
  if (!name) return addressText ? [`[나] ${addressText}`] : [];
  const others = oneLines(me.otherNames);
  const head = [others.length > 0 ? `${name} (다른 이름: ${others.join(', ')})` : name];
  const title = oneLine(me.title);
  if (title) head.push(title);
  const groups = oneLines(me.groups);
  if (groups.length > 0) head.push(`소속: ${groups.join(', ')}`);
  const lines = [`[나] ${head.join(' · ')}`];
  if (addressText) lines.push(`     ${addressText}`);
  return lines;
}

/** [보낸 사람] 관계 꼬리 — 사내 구성원은 같은 조직·직함·즐겨찾기, 외부 연락처는 소속 회사·직함·즐겨찾기. */
function senderTags(s: SenderInfo | null | undefined): string[] {
  if (!s) return [];
  const tags = [RELATION_LABEL[s.relation]];
  if (s.relation === 'MEMBER') {
    const groups = oneLines(s.sameGroups);
    if (groups.length > 0) tags.push(`같은 조직(${groups.join(', ')})`);
  }
  if (s.relation === 'CONTACT') {
    const org = oneLine(s.organization);
    if (org) tags.push(org);
  }
  if (s.relation === 'MEMBER' || s.relation === 'CONTACT') {
    const title = oneLine(s.title);
    if (title) tags.push(title);
    if (s.favorite) tags.push('즐겨찾기');
  }
  return tags;
}

/** [보낸 사람] 줄 — 헤더 이름이 없으면 관계(사내 구성원·외부 연락처)의 이름을 쓴다. */
function senderLine(input: AnalyzePersonalInput): string {
  const address = oneLine(input.fromAddress);
  const known = input.sender?.relation === 'MEMBER' || input.sender?.relation === 'CONTACT';
  const name = oneLine(input.fromName) || (known ? oneLine(input.sender?.name) : '');
  const base = name ? `${name} <${address}>` : address;
  const tags = senderTags(input.sender);
  return tags.length > 0 ? `[보낸 사람] ${base} — ${tags.join(' · ')}` : `[보낸 사람] ${base}`;
}

/** [이전 메일] 블록 — 오래된 순, 각 메일은 "--- 보낸 사람 · 날짜" 머리줄 + 새로 쓴 부분. 없으면 빈 배열. */
function threadLines(thread: PriorMailInfo[] | null | undefined): string[] {
  if (!thread || thread.length === 0) return [];
  const lines = ['[이전 메일] 같은 스레드의 직전 메일(오래된 순)'];
  for (const m of thread) {
    const who = m.fromMe ? '나' : oneLine(m.from) || '(알 수 없음)';
    const date = oneLine(m.date);
    lines.push(date ? `--- ${who} · ${date}` : `--- ${who}`, m.body);
  }
  return lines;
}

/** [연결 이슈] 줄 — "키 제목 (상태)". 키가 없으면 생략. 상태는 statusDisplay(이름이 있으면 범주와 함께, 모르는 범주 값은 그대로). */
function linkedIssueLine(issue: LinkedIssueInfo | null | undefined): string | null {
  if (!issue) return null;
  const key = oneLine(issue.key);
  if (!key) return null;
  const title = oneLine(issue.title);
  const status = statusDisplay(oneLine(issue.status), oneLine(issue.statusName));
  return `[연결 이슈] ${key}${title ? ` ${title}` : ''}${status ? ` (${status})` : ''}`;
}

/** [첨부] 줄 — 파일 이름을 쉼표로. 없으면 생략. */
function attachmentsLine(names: string[] | null | undefined): string | null {
  const list = oneLines(names);
  return list.length > 0 ? `[첨부] ${list.join(', ')}` : null;
}

/**
 * ④ user message — [나]·[보낸 사람]·[받는 사람]·[제목]·([받은 시각])·([자동 발송])·[본문]·[이전 메일]·[연결 이슈]·[첨부]. 비어 있거나 오지 않은 블록은 뺀다 —
 * 보강 필드가 없는 구버전 입력은 WP-149 와 같은 메시지가 된다.
 */
export function buildPersonalUserMessage(input: AnalyzePersonalInput): string {
  const lines: string[] = [...meLines(input.me), senderLine(input)];
  const recipient = recipientLine(input.recipient);
  if (recipient) lines.push(recipient);
  lines.push(`[제목] ${oneLine(input.subject)}`);
  if (input.receivedAt?.trim()) lines.push(`[받은 시각] ${oneLine(input.receivedAt)}`);
  if (input.autoGenerated) lines.push('[자동 발송] 예');
  lines.push('[본문]', input.body);
  lines.push(...threadLines(input.thread));
  const issue = linkedIssueLine(input.linkedIssue);
  if (issue) lines.push(issue);
  const files = attachmentsLine(input.attachments);
  if (files) lines.push(files);
  return lines.join('\n');
}

// ③ 원본 분석: {category?, summary?}
export async function runMailAnalyzeContent(
  input: AnalyzeContentInput,
  deps: RunAgentDeps,
): Promise<{ category: string | null; summary: string | null }> {
  const flags = { includeCategory: input.includeCategory, includeSummary: input.includeSummary };
  const text = await runText(buildContentAnalysisPrompt(flags), buildContentUserMessage(input), input, deps, 'mail-analyze-content');
  return parseContentAnalysisJson(text, flags);
}

/**
 * 메일마다 [메일 id=n] 블록 — 본문이 비면 제목·보낸 사람만으로 분류하도록 본문 줄을 뺀다.
 * WP-1340·1342: 사내 구성원·자동 발송 신호는 true 일 때만 줄을 넣는다(구 API 입력은 예전 메시지 그대로).
 */
export function buildClassifyBatchUserMessage(input: ClassifyBatchInput): string {
  return input.items
    .map((it) => {
      const lines = [`[메일 id=${it.id}]`, `[제목] ${it.subject}`, `[보낸 사람] ${it.from}`];
      if (it.senderIsMember) lines.push(MEMBER_SENDER_LINE);
      if (it.autoGenerated) lines.push('[자동 발송] 예');
      if (it.bodyHead.trim()) lines.push('[본문 앞부분]', it.bodyHead);
      return lines.join('\n');
    })
    .join('\n\n');
}

/** 분류 일괄(WP-185) — 여러 메일을 LLM 1회로 분류. 결과는 요청 id 순서이며 누락·허용 밖 값은 null. */
export async function runMailClassifyBatch(
  input: ClassifyBatchInput,
  deps: RunAgentDeps,
): Promise<{ results: { id: number; category: string | null }[] }> {
  const text = await runText(buildClassifyBatchPrompt(), buildClassifyBatchUserMessage(input), input, deps, 'mail-classify-batch');
  return { results: parseClassifyBatchJson(text, input.items.map((it) => it.id)) };
}

// ④ 개인 분석: {needsReply?, personalSummary?, personalSummaryValid, category?, personalCategory?}
// WP-1341: 메모리는 시스템 프롬프트가 아니라 요청문 맨 앞에 싣는다(다른 메일 AI 와 같이 — 프롬프트 캐시·권한 분리).
export async function runMailAnalyzePersonal(
  input: AnalyzePersonalInput,
  deps: RunAgentDeps,
): Promise<{
  needsReply: boolean | null;
  personalSummary: string | null;
  personalSummaryValid: boolean;
  category: string | null;
  personalCategory: string | null;
  todos: MailTodo[] | null;
}> {
  const flags = {
    includeNeedsReply: input.includeNeedsReply,
    includePersonalSummary: input.includePersonalSummary,
    includeCategory: input.includeCategory,
    includePersonalCategory: input.includePersonalCategory === true,
    includeTodos: input.includeTodos === true,
    mailDirection: input.mailDirection,
  };
  const userMessage = withReadOnlyMemory(input.memories, buildPersonalUserMessage(input));
  const text = await runText(buildPersonalAnalysisPrompt(flags), userMessage, input, deps, 'mail-analyze-personal');
  return parsePersonalAnalysisJson(text, flags);
}

// ───────────────────────────── WP-1341 분류 교정 학습 ─────────────────────────────

/** 학습 입력 — 바꾼 메일·바꾸기 전후 분류·사내 구성원 여부·내 메일 분류 기억(공통 + 메일 범위, id·문장). */
export interface LearnCategoryInput extends BaseConfig {
  subject: string;
  from: string;
  bodyHead: string;
  fromCategory?: string | null;
  toCategory: MailCategory;
  senderIsMember: boolean;
  memories: { id: number; content: string }[];
}

/**
 * 학습 user message — [제목]·[보낸 사람]·([보낸 사람 구분])·([본문 앞부분])·[바꾸기 전]·[바꾼 분류]·[나의 메일 분류 기억].
 * 제목·보낸 사람·기억 문장은 한 줄로 접어 가짜 블록 줄([기억 id=…] 등)을 만들지 못하게 한다. 본문은 여러 줄 그대로 둔다.
 */
export function buildLearnCategoryUserMessage(input: LearnCategoryInput): string {
  const lines = [`[제목] ${oneLine(input.subject)}`, `[보낸 사람] ${oneLine(input.from)}`];
  if (input.senderIsMember) lines.push(MEMBER_SENDER_LINE);
  if (input.bodyHead.trim()) lines.push('[본문 앞부분]', input.bodyHead);
  lines.push(`[바꾸기 전] ${oneLine(input.fromCategory) || '(없음)'}`, `[바꾼 분류] ${input.toCategory}`);
  const memories = input.memories
    .map((m) => ({ id: m.id, content: oneLine(m.content) }))
    .filter((m) => m.content.length > 0);
  if (memories.length === 0) {
    lines.push('[나의 메일 분류 기억] (없음)');
  } else {
    lines.push('[나의 메일 분류 기억]', ...memories.map((m) => `[기억 id=${m.id}] ${m.content}`));
  }
  return lines.join('\n');
}

/** 분류 교정 학습(WP-1341) — 도구 없이 1회 실행. UPDATE 는 요청한 기억 id 만 허용한다(파서가 검증, 어기면 throw → 502). */
export async function runMailLearnCategory(input: LearnCategoryInput, deps: RunAgentDeps): Promise<LearnCategoryResult> {
  const text = await runText(MAIL_LEARN_CATEGORY_PROMPT, buildLearnCategoryUserMessage(input), input, deps, 'mail-learn-category');
  return parseLearnCategoryJson(text, input.memories.map((m) => m.id));
}

// ───────────────────────────── WP-2394 회신 대기 답장 판정 ─────────────────────────────

/** 답장 판정 입력 — 요청(다음 행동·근거)과 받은 답장. 답장 본문은 앞 4000자만 쓴다(라우트 zod 도 자른다). */
export interface ReplyCheckInput extends BaseConfig {
  request: { action: string; evidence?: string | null };
  reply: { fromName?: string | null; fromAddress: string; subject?: string | null; body: string };
}

/** 판정 user message — [요청]·([요청 근거])·[답장 보낸 사람]·([답장 제목])·[답장 본문]. 한 줄 값은 접어 가짜 블록 줄을 막는다. */
export function buildReplyCheckUserMessage(input: ReplyCheckInput): string {
  const lines = [`[요청] ${oneLine(input.request.action)}`];
  const evidence = oneLine(input.request.evidence);
  if (evidence) lines.push(`[요청 근거] ${evidence}`);
  const name = oneLine(input.reply.fromName);
  lines.push(`[답장 보낸 사람] ${name ? `${name} <${oneLine(input.reply.fromAddress)}>` : oneLine(input.reply.fromAddress)}`);
  const subject = oneLine(input.reply.subject);
  if (subject) lines.push(`[답장 제목] ${subject}`);
  lines.push('[답장 본문]', input.reply.body);
  return lines.join('\n');
}

/** 회신 대기 답장 판정 — 도구 없이 1회 실행. */
export async function runMailReplyCheck(input: ReplyCheckInput, deps: RunAgentDeps): Promise<ReplyCheckResult> {
  const text = await runText(MAIL_REPLY_CHECK_PROMPT, buildReplyCheckUserMessage(input), input, deps, 'mail-reply-check');
  return parseReplyCheck(text);
}

// ───────────────────────────── WP-2395 내가 할 일 스레드 새 메일 판정 ─────────────────────────────

/** 할 일 판정 입력 — 담은 할 일(action·근거)과 같은 스레드에 새로 온 메일. 본문은 앞 4000자만 쓴다(라우트 zod 도 자른다). */
export interface TaskCheckInput extends BaseConfig {
  task: { action: string; evidence?: string | null };
  mail: { fromName?: string | null; fromAddress: string; subject?: string | null; body: string };
}

/** 판정 user message — [할 일]·([할 일 근거])·[새 메일 보낸 사람]·([새 메일 제목])·[새 메일 본문]. 한 줄 값은 접어 가짜 블록 줄을 막는다. */
export function buildTaskCheckUserMessage(input: TaskCheckInput): string {
  const lines = [`[할 일] ${oneLine(input.task.action)}`];
  const evidence = oneLine(input.task.evidence);
  if (evidence) lines.push(`[할 일 근거] ${evidence}`);
  const name = oneLine(input.mail.fromName);
  lines.push(`[새 메일 보낸 사람] ${name ? `${name} <${oneLine(input.mail.fromAddress)}>` : oneLine(input.mail.fromAddress)}`);
  const subject = oneLine(input.mail.subject);
  if (subject) lines.push(`[새 메일 제목] ${subject}`);
  lines.push('[새 메일 본문]', input.mail.body);
  return lines.join('\n');
}

/** 내가 할 일 스레드 새 메일 판정 — 도구 없이 1회 실행. */
export async function runMailTaskCheck(input: TaskCheckInput, deps: RunAgentDeps): Promise<TaskCheckResult> {
  const text = await runText(MAIL_TASK_CHECK_PROMPT, buildTaskCheckUserMessage(input), input, deps, 'mail-task-check');
  return parseTaskCheck(text);
}
