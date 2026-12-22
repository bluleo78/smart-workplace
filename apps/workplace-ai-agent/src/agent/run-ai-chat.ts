// 7b: 홈 컴포즈 러너 — 비서(assistant) agentId 토큰 fetch → 인-프로세스 MCP 서버 구성 → SDK query → 파서.
// #333: Task 7 — allowSubagents + Agent 위임 시 onProgress 라벨 발행.
// #381: 라우터 구조화 출력-라우팅 — 라우터의 자유 prose 는 사용자에게 절대 도달하지 않는다.
//   사용자가 보는 텍스트 = submit_response(서브에이전트) HostBridge OR 결정적 fallback.
// #462 슬라이스4: CLI + 파일 IPC(workDir / sidecar / ToolUseTailer) → 인-프로세스 SDK 전환.
//   runClaudeCliStream → runSdkStream, MCP stdio child → buildInProcessWorkplaceMcpServer,
//   사이드카 파일 읽기 → HostBridge 인메모리 콜백.
import { log } from '../logger.js';
import { extractUrls, WEB_URL_MAX_LENGTH, type WebUrl } from './web-fetch-guard.js';
import { assistantSystemPrompt, dateContextDirective, delegationLabel, seoulToday } from './assistant-system-prompt.js';
import type { ToolUseLine } from './sdk-mcp-server.js';
import { transcriptRequest, transcriptStreamLine, transcriptResult } from './ai-transcript-log.js';
import { runnerFor } from './agent-runner.js';
import type { RunnerEvent } from './runner-events.js';
import { parseChatEvents, type Usage } from './chat-parser.js';
import { effortFor, type ThinkingDepth } from './thinking.js';
import { streamWithEffortFallback } from './effort-fallback.js';
import { defaultSleep } from './sleep.js';
import { DEFAULT_MODEL } from './model-defaults.js';
import type { RunAgentDeps } from './run-agent.js';
import type { ProviderCredential } from './agent-runner.js';
import type { HostBridge } from '../mcp/tools.js';
import { formatScreenContext, type ScreenContext } from './screen-context.js';
import { OPENCODE_DELEGATION_TOOL, opencodeWebSearchAvailable } from './opencode-config.js';
import { opencodeVisionFor } from './opencode-vision.js';
import { formatMemoryBlock, type MemoryItem, type MemoryScope, subagentMemorySuffix } from './memory-block.js';
import {
  type CurrentSpace,
  formatSharedMemoryBlock,
  normalizeSharedMemory,
  subagentSharedMemorySuffix,
} from './shared-memory-block.js';
import { FINALIZE_PROGRESS_LABEL, FINALIZE_TIMEOUT_MS, finalizeAfterLimit, ToolResultCollector } from './ai-chat-finalize.js';
import { RunnerLimitError } from './runner-limit.js';
import { forgiveScopeRunnerFailure } from '../ai-run/scope.js';
import { awaitHomeExtraction, DEFAULT_ATTACHMENT_QUERY, EXTRACTION_WAIT_LABEL, formatHomeAttachmentsBlock, type HomeChatAttachment } from './home-attachments.js';

/** runAiChatStream 의존성 — sleep 은 추출 대기 테스트에서 실제로 기다리지 않게 주입한다(RunChatAgentDeps 와 같은 방식). */
export type RunAiChatDeps = RunAgentDeps & { sleep?: (ms: number) => Promise<void> };

/**
 * WP-139: 답 출처 — 트랜스크립트에 남기던 값을 done 이벤트로도 내보낸다. API 는 fallback(결정적 고정 문구)이면 후속 질문을 만들지 않는다.
 * 확인 카드만 있고 위젯이 없는 답(제안 안내 문구)도 fallback 이다 — API 는 확인 카드 턴을 따로 걸러낸다.
 */
export type AnswerSource = 'subagent' | 'limit_finalize' | 'router_prose' | 'widget' | 'fallback';

export interface ContextMessage {
  // 'USER' | 'ASSISTANT' | 'ACTION_DONE' | 'ACTION_FAILED' | 'ACTION_REJECTED'(#843 확인카드 처리 결과)
  role: string;
  content: string;
  // WP-3249: USER 줄의 요청 출처('TYPED'|'SUGGESTION'|'RETRY', 없음=TYPED). AI 가 쓴 글로 보낸 줄은 WebFetch 시드에서 뺀다.
  origin?: string | null;
}

/**
 * WP-3249: 사용자가 직접 친 글인지 — 없음·'TYPED'·모르는 값(롤링 배포 호환)은 true, AI 가 쓴 글을 눌러 보낸 'SUGGESTION'·'RETRY' 만 false.
 * AI 가 쓴 글의 주소는 프롬프트 주입으로 심길 수 있어 WebFetch 허용 시드·user 수집에 쓰지 않는다.
 */
export function isTypedOrigin(origin: string | null | undefined): boolean {
  return origin !== 'SUGGESTION' && origin !== 'RETRY';
}

// #843: 확인카드 처리 결과 행(ACTION_*) 판별 — 사용자 발화도 AI 발화도 아닌 시스템 기록이라 따로 라벨링한다.
function isActionResult(m: ContextMessage): boolean {
  return m.role.startsWith('ACTION_');
}
export interface ChatInput {
  query: string;
  // WP-3249: 이번 요청 글의 출처. TYPED 가 아니면 query 주소를 시드·user 수집에서 뺀다.
  queryOrigin?: string | null;
  recentContext?: ContextMessage[];
  // WP-232: 토큰 예산을 넘친 앞부분 대화의 누적 요약(nullable). 원문 이력(recentContext) 앞에 싣는다.
  contextSummary?: string | null;
  // 비서 설정 — workplace-api 가 요청별로 해석해 전달(env 미사용).
  assistantAgentId: number;
  // #376: 요청 사용자 ID — MCP 도구(드라이브·캘린더 등)를 assistantAgentId 아닌 실제 요청자 컨텍스트로 실행.
  userId: number;
  // #719: 요청자의 active-tenant(nullable). workplace-api 대리 호출에 X-On-Behalf-Of-Tenant 로
  // 되돌려 보내, 다중/무 멤버십 요청자에서 AgentTenantResolver 가 fail-closed 되는 것을 막는다.
  tenantId?: number | null;
  model: string;
  // WP-1322: DEFAULT(설정 안 함) 또는 추론 노력 단계 — 러너가 Claude effort·opencode variant 로 싣는다.
  thinkingDepth: ThinkingDepth;
  maxTurns: number;
  timeoutMs: number;
  // 요청 단위 추적 ID — 로그를 한 요청으로 묶는다(home.ts 가 생성·전달).
  requestId?: string;
  // WP-54: 사용자가 보고 있는 화면(대상·목록 상태). user 메시지 prefix 로 임베드(시스템 프롬프트 규칙과 짝).
  screenContext?: ScreenContext | null;
  // WP-234: 메인 AI 채팅 세션 — read_chat_attachment 를 이 세션 첨부에 묶는다(구 API 는 없음).
  sessionId?: string | null;
  // WP-234: 세션 전체 첨부(요약 경계 이전 포함, current=이번 메시지). 매 턴 "## 이 대화의 첨부" 블록으로 싣는다.
  attachments?: HomeChatAttachment[];
  // WP-55: 사용자 메모리(최신순 ≤50)와 사용 여부. memoryEnabled 가 없으면(구 API) 꺼짐으로 다룬다.
  memories?: MemoryItem[];
  memoryEnabled?: boolean | null;
  // WP-3175: 웹 검색 사용 여부(관리자 허용 AND 개인 값). 참이면 라우터에 웹 검색 도구·프롬프트 절을 싣는다(WP-3187, opencode 는 websearch 가 열린 제공자일 때만).
  webSearchEnabled?: boolean | null;
  // WP-3238: 서버가 이 세션에 저장해 둔, 앞 실행에서 가드가 확인한 웹 주소 — WebFetch 시드에 더한다. 없으면(구 API) 사용자 글만.
  webFetchSeedUrls?: string[];
  // WP-379: 지금 화면 앱(없으면 공통만 실린 블록). 블록 안내 줄에만 쓴다.
  app?: MemoryScope | null;
  // WP-380: 서버 오늘(yyyy-MM-dd) — 블록의 오늘 줄·기한 표기 기준. 없으면(구 API) 오늘 줄 없음.
  today?: string | null;
  // WP-383: 블록에 넣지 않은 유효 메모리 수 — 0 보다 크면 블록 끝에 "더 있음" 줄(search_memory 단서). 없으면(구 API) 0.
  memoryMoreCount?: number;
  // WP-386: 공용 메모리(조직 + 그 메시지의 공간)·넘친 개수·지금 공간. 구 API 는 없음 → 블록 없음(바이트 동일).
  sharedMemories?: readonly unknown[] | null;
  sharedMemoryMoreCount?: number | null;
  currentSpace?: CurrentSpace | null;
}

// #404: show_issue_detail 위젯에서 존재하지 않는 이슈 번호를 결정론적으로 차단한다.
// haiku가 이슈 존재 여부 확인 없이 show_issue_detail을 호출하는 비결정적 동작을
// 서버 검증으로 이중 방어한다. projectKey 가 없으면 검증 불가이므로 통과(pass-through).
async function filterIssueDetailWidgets(
  widgets: import('./chat-parser.js').Widget[],
  client: import('../clients/workplace-api.js').WorkplaceApiClient,
  agentId: number,
): Promise<import('./chat-parser.js').Widget[]> {
  const result: import('./chat-parser.js').Widget[] = [];
  for (const w of widgets) {
    if (w.type !== 'issue_detail') {
      result.push(w);
      continue;
    }
    const params = w.params as Record<string, unknown>;
    const num = params.number;
    const projectKey = params.projectKey;
    // projectKey 가 없으면 이슈키 구성 불가 — 통과(미검증).
    if (typeof projectKey !== 'string' || typeof num !== 'number') {
      result.push(w);
      continue;
    }
    const issueKey = `${projectKey}-${num}`;
    try {
      await client.toolClient(agentId).getIssueDetail(issueKey);
      result.push(w); // 존재하면 위젯 포함
    } catch {
      // 존재하지 않으면 위젯 드롭(not-found 시 에러 throw 하는 verifyEventExists 패턴 동일)
      console.log(`[run-ai-chat] #404 show_issue_detail 차단: ${issueKey} 없음`);
    }
  }
  return result;
}

// 라우터 실행과 한도 도달 마무리 호출의 토큰 사용량 합산(#432 비용 가시화) — 둘 다 없으면 null.
function addUsage(a: Usage | null, b: Usage | null): Usage | null {
  if (!a || !b) return a ?? b;
  return { inputTokens: a.inputTokens + b.inputTokens, outputTokens: a.outputTokens + b.outputTokens };
}

// unassign_self 도구 결과(HostBridge.onUnassignResult 페이로드).
type UnassignResult = { ok: boolean; canonical?: string };

// 이전 대화 줄 라벨 — ACTION_* 는 사용자 발화로 오인되지 않게 [승인 결과] 로 표시(시스템 프롬프트 규칙 7 과 짝).
// WP-232: 요약 러너도 같은 라벨을 쓰도록 export.
export function contextLabel(m: ContextMessage): string {
  if (m.role === 'ASSISTANT') return 'AI';
  if (isActionResult(m)) return '[승인 결과]';
  return '사용자';
}

// recentContext·화면 컨텍스트·첨부를 단발 프롬프트에 임베드(CLI 는 멀티턴 배열을 받지 않음).
// 순서: (사용자 메모리, WP-55) → (공용 메모리, WP-386) → 이전 대화 요약(WP-232) → 이전 대화 → 현재 화면 → 이 대화의 첨부(WP-234) → (미확인 승인 결과) → 현재 요청.
// 메모리는 맨 앞에만 붙인다 — 자주 안 바뀌는 것이 앞이어야 한 턴 안 도구 왕복에서 앞부분 캐시가 재사용된다. 기존 순서는 바꾸지 않는다.
// 모두 없으면 query 원문. imageVision 은 실행당 1회 판단한 값(러너 config 와 같은 값)이다. memoryBlock 은 턴마다 한 번 만든
// 메모리 블록(꺼짐이면 꺼짐 한 줄, 켜짐 + 0개면 '') — 하위 에이전트 접미사와 같은 값을 쓴다. sharedBlock 은 턴마다 한 번 만든 공용 블록(없으면 '').
function buildChatUserMessage(input: ChatInput, imageVision: boolean, memoryBlock: string, sharedBlock: string): string {
  const ctx = input.recentContext ?? [];
  const memoryPrefix = [memoryBlock, sharedBlock].filter(Boolean).map((b) => `${b}\n\n`).join('');
  const summary = input.contextSummary ? `이전 대화 요약:\n${input.contextSummary}\n\n` : '';
  const screen = input.screenContext ? `${formatScreenContext(input.screenContext)}\n\n` : '';
  const attachments = formatHomeAttachmentsBlock(input.attachments ?? [], imageVision);
  // WP-234: 첨부만 보낸 메시지(빈 query)는 기본 문구로 — 스키마가 이번 메시지 첨부가 있을 때만 빈 query 를 허용한다.
  const query = input.query.trim() ? input.query : DEFAULT_ATTACHMENT_QUERY;
  if (ctx.length === 0 && !screen && !summary && !attachments && !memoryPrefix) return query;
  const history = ctx.length ? `이전 대화:\n${ctx.map((m) => `${contextLabel(m)}: ${m.content}`).join('\n')}\n\n` : '';
  return `${memoryPrefix}${summary}${history}${screen}${attachments}${unseenResultsBlock(ctx)}현재 요청: ${query}`;
}

// #849: AI 가 아직 언급하지 않은 승인 결과(마지막 AI 답 이후의 ACTION_* 행)를 현재 요청 바로 앞에 다시 둔다.
// 이력 중간의 [승인 결과] 줄만으로는 소형 모델이 이를 무시하고 도구로 재조회해, "잘 됐어?" 에
// 실패 사실 없이 조회 결과만 답했다(라이브 검증). 결과가 없으면 빈 문자열.
function unseenResultsBlock(ctx: ContextMessage[]): string {
  const lastAi = ctx.map((m) => m.role).lastIndexOf('ASSISTANT');
  const unseen = ctx.slice(lastAi + 1).filter(isActionResult);
  if (unseen.length === 0) return '';
  const items = unseen.map((m) => `- ${m.content}`).join('\n');
  return `방금 사용자가 처리한 확인 카드 결과(규칙 7):\n${items}\n\n`;
}

/**
 * WP-3238: WebFetch 가 읽어도 되는 주소의 시드 글 — 이번 요청과 이전 대화의 사용자 줄만.
 * AI 답 글(「웹 출처」 목록 포함)·대화 요약은 넣지 않는다 — 프롬프트 주입으로 답에 실린 유출 주소가 다음 회차에 「사용자가 준 주소」로
 * 통과하지 않게. 앞 실행에서 가드가 확인한 주소는 서버가 따로 저장해 보내는 webFetchSeedUrls 로 가드에 바로 넘긴다(글을 거치지 않는다).
 * 화면 맥락(메일 본문 등)·메모리·첨부 블록도 남이 쓴 글이 섞여 넣지 않는다.
 */
export function webFetchSeedText(input: Pick<ChatInput, 'query' | 'queryOrigin' | 'recentContext'>): string {
  // WP-3249: AI 가 쓴 글로 보낸 query·USER 줄은 시드가 아니다.
  const lines = isTypedOrigin(input.queryOrigin) ? [input.query] : [];
  for (const m of input.recentContext ?? []) {
    // 사용자 줄은 role 'USER' 만 — AI 답·승인 결과(ACTION_*)나 앞으로 더해질 서버 글 줄이 시드가 되지 않게 허용 목록으로 고른다.
    if (m.role === 'USER' && isTypedOrigin(m.origin)) lines.push(m.content);
  }
  return lines.join('\n');
}

// #381: 라우터/서브에이전트가 자유 prose 대신 도구로 답을 제출하지 못한 극단 케이스의 결정적 fallback.
const ROUTER_FALLBACK_TEXT = '요청을 처리하지 못했어요. 다시 시도해 주세요.';

// 한 요청의 전체 예산 — api 쪽 HTTP read·레지스트리 타임아웃(300s)보다 조금 짧게. 한도 도달 마무리 호출은 이 안에서만 한다.
const REQUEST_BUDGET_MS = 290_000;
// 남은 예산이 이보다 적으면 마무리 호출을 하지 않는다(답을 만들기엔 너무 짧다).
const FINALIZE_MIN_MS = 10_000;

// SSE 라우트용 스트리밍 러너 — 라우터 자유 prose 를 onDelta 로 라이브 emit 하고,
// 서브에이전트 위임 답은 HostBridge.onSubmitResponse 콜백으로 수신한다.
// parseChatEvents 로 위젯을 산출해 반환한다.
// #333: assistant 프로파일 + allowSubagents + Agent 위임 라벨 발행.
// #462 슬라이스4: runSdkStream + buildInProcessWorkplaceMcpServer + HostBridge 인메모리 콜백.
//   workDir / 사이드카 파일 / ToolUseTailer 완전 제거.
// signal abort 시 SDK query 를 kill 해 자원 누수를 막는다.
export async function runAiChatStream(
  input: ChatInput,
  deps: RunAiChatDeps,
  onText: (t: string) => void,
  signal: AbortSignal,
  onProgress?: (label: string) => void, // #333: Agent 위임 시작 시 호출('이슈 전문가에게 위임 중')
  onTool?: (line: ToolUseLine) => void, // 도구 호출 라이브 발행(인-프로세스 어댑터에서 직접 emit)
  onDelta?: (text: string) => void, // #463: 라우터 자유 prose 라이브 스트리밍(text_delta 단위)
): Promise<{ fullText: string; widgets: unknown; pendingActions: unknown[]; source: AnswerSource; usage: import('./chat-parser.js').Usage | null; webUrls: WebUrl[] }> {
  const agentId = input.assistantAgentId;
  // 요청 시작 시각 — 토큰 fetch 소요와 한도 도달 마무리의 남은 예산 계산에 함께 쓴다.
  const requestStartedAt = Date.now();
  let credential: ProviderCredential;
  try {
    credential = await deps.client.getProviderCredential(agentId);
    log.info('ai-chat', 'token_fetch_ok', {
      requestId: input.requestId,
      agentId,
      durationMs: Date.now() - requestStartedAt,
    });
  } catch (e) {
    log.error('ai-chat', 'token_fetch_fail', {
      requestId: input.requestId,
      agentId,
      error: e instanceof Error ? e.message : String(e),
    });
    throw e;
  }

  // #462 슬라이스4: 인메모리 누산자 — 파일 사이드카 IPC 대체.
  // HostBridge 콜백이 SDK query 실행 중 이 변수에 비동기로 쓴다.
  // 타입 어노테이션 명시 필수: 클로저 전용 할당이면 TS 가 never 로 좁힘(#462 유의사항).
  const proposals: unknown[] = [];
  // #467: 한 턴에 ≥2 서브에이전트로 위임될 수 있다(예: 채널 공지 + 이슈 코멘트). 과거엔 첫 답만
  // 보존하는 first-write-guard 로 두 번째 이후 답이 조용히 누락됐다 — 배열로 전부 누적해 결합한다.
  const subagentTexts: string[] = [];
  // 클로저(onUnassignResult)에서만 할당돼 TS 가 never 로 좁히므로 as 캐스트로 타입을 고정한다.
  let unassign = null as UnassignResult | null;

  // HostBridge: MCP 도구(propose/submit_response/unassign_self)가 파일 대신 이 콜백으로 결과를 전달.
  const hostBridge: HostBridge = {
    onProposal: (action) => {
      proposals.push(action);
    },
    // #467: 위임 답은 호출 순서대로 전부 누적(더 이상 첫 답만 보존하지 않는다).
    onSubmitResponse: (text: string) => {
      subagentTexts.push(text);
    },
    onUnassignResult: (result: UnassignResult) => {
      unassign = result;
    },
  };

  // 우선순위: 요청 body(input.model) > redeem 응답(credential.model) > env/기본값.
  const model = input.model ?? credential.model ?? process.env.WORKPLACE_AI_MODEL ?? DEFAULT_MODEL;
  // 요청 시점 Seoul 기준 오늘 날짜를 상대 날짜 필터 앵커로 주입한다.
  const dateDirective = dateContextDirective(seoulToday());
  // WP-351·WP-1493: 두 러너 모두 라우터는 쓰기 도구 없이 위임만 한다 — 프롬프트는 위임 도구 표기(Claude `Agent`, opencode `task`)만 다르다.
  const runnerKind = credential.provider === 'anthropic' ? 'claude' : 'opencode';
  // WP-3187: 웹 검색은 켜짐(webSearchEnabled) 이고 러너가 실제로 도구를 줄 수 있을 때만 — Claude 는 늘, opencode 는 websearch 가 열린 제공자만.
  // 도구가 없는데 프롬프트만 웹을 권하지 않게 같은 값으로 프롬프트와 러너 입력을 함께 정한다.
  const allowWebSearch =
    input.webSearchEnabled === true &&
    (credential.provider === 'anthropic' || opencodeWebSearchAvailable(credential.payload.providerId));
  const systemPrompt = assistantSystemPrompt(runnerKind, { webSearch: allowWebSearch }) + dateDirective;
  // WP-3238: 가드가 확인한 웹 주소 — 이번 요청에 사용자가 쓴 주소(user)를 먼저, 러너가 알려 주는 주소를 이어 모은다.
  // (kind, url) 이 같으면 한 번만. Claude 러너 + 웹 검색 허용일 때만 모은다 — 웹 검색이 꺼지거나 opencode 러너면 빈 배열.
  // 키(kind+' '+url)로 중복을 막고 들어온 순서를 지키는 Map 하나로 모은다.
  const webUrls = new Map<string, WebUrl>();
  const collectWebUrl = (u: WebUrl): void => {
    // 상한(WEB_URL_MAX_LENGTH)을 넘는 주소는 저장해도 다음 요청이 거절되므로 사용자·러너 주소 모두 버린다.
    if (u.url.length > WEB_URL_MAX_LENGTH) return;
    const key = u.kind + ' ' + u.url;
    if (!webUrls.has(key)) webUrls.set(key, u);
  };
  const collectWebUrls = allowWebSearch && runnerKind === 'claude';
  // WP-3249: 직접 친 글(TYPED)일 때만 user 주소로 모은다 — AI 가 쓴 글의 주소가 다음 회차 시드가 되지 않게.
  if (collectWebUrls && isTypedOrigin(input.queryOrigin)) for (const url of extractUrls(input.query)) collectWebUrl({ url, kind: 'user' });
  // WP-1322: 생각의 깊이는 시스템 프롬프트 문장이 아니라 모델 추론 노력으로 — Claude 는 SDK effort, opencode 는 variant. 설정 안 함이면 둘 다 미지정.
  const effort = effortFor(input.thinkingDepth);
  // #376: MCP 도구(드라이브·캘린더·메일 등) 실행 주체(X-On-Behalf-Of)는 요청자(userId).
  //   stdio 서버(workplace-mcp-server.ts:36)와 동일 우선순위: userId ?? agentId.
  //   LLM 인증 자격(credential)은 여전히 getProviderCredential(agentId) — 비서 에이전트 자격 유지.
  // #719: tenantId 가 있으면 X-On-Behalf-Of-Tenant 를 실어 보내는 스코프 클라이언트로 교체.
  //   서브에이전트도 이 인-프로세스 MCP 서버(같은 클라이언트 인스턴스)를 공유하므로 위임 도구
  //   호출까지 한 번에 커버된다 — 요청자가 다중/무 멤버십일 때 AgentTenantResolver 가
  //   fail-closed 되어 이슈/캘린더/연락처 등 권한 도구가 전부 403 나는 문제를 막는다.
  const mcpClient = input.tenantId != null ? deps.client.withOnBehalfOfTenant(input.tenantId) : deps.client;

  // WP-234: 비전 판단은 실행당 1회 — 첨부 블록 문구와 러너 config(RunnerInput.opencodeVision)가 같은 값을 쓴다(WP-244 패턴).
  // Claude 는 항상 이미지를 본다. opencode 는 지원이 확인된 경우만(알 수 없음은 못 보는 것으로 안내 — 재첨부 요청 방지).
  // 이번 메시지 문서가 추출 중이면 잠시 기다려 상태를 갱신한다 — 재조회는 요청자(userId) 대행·테넌트 스코프로,
  // 웹과 같은 세션 첨부 엔드포인트를 쓴다. 세션이 없으면(구 API) 대기하지 않는다.
  // 둘은 서로 독립이라 함께 기다린다 — 비전 조회가 콜드여도 추출 대기와 직렬로 늘어나지 않게(opencodeVisionFor 는 reject 하지 않는다).
  const [opencodeVision, attachments] = await Promise.all([
    opencodeVisionFor(credential, model),
    input.sessionId
      ? awaitHomeExtraction({
          client: mcpClient,
          onBehalfOfId: input.userId,
          sessionId: input.sessionId,
          attachments: input.attachments ?? [],
          sleep: deps.sleep ?? defaultSleep,
          signal,
          onWait: () => onProgress?.(EXTRACTION_WAIT_LABEL),
        })
      : (input.attachments ?? []),
  ]);
  const imageVision = credential.provider === 'anthropic' || opencodeVision?.value === true;
  // WP-55: 메모리 블록은 한 번만 만든다 — 사용자 메시지 맨 앞과 하위 에이전트 접미사(아래)가 같은 값을 쓴다.
  // WP-383 판정 11: "더 있음" 줄은 search_memory 가 있는 라우터 블록에만 — 하위 에이전트 블록은 그 줄 없이 따로 만든다.
  const memoryCtx = { app: input.app, today: input.today };
  const memoryBlock = formatMemoryBlock(input.memories ?? [], input.memoryEnabled, {
    ...memoryCtx,
    moreCount: input.memoryMoreCount ?? 0,
  });
  const subagentMemoryBlock = formatMemoryBlock(input.memories ?? [], input.memoryEnabled, memoryCtx);
  // WP-386: 공용 블록도 턴마다 한 번 — 라우터는 지금 공간 줄(remember_shared_memory 의 기본 대상)을 싣고, 하위 에이전트엔 그 줄 없이 붙인다.
  const { items: sharedItems, moreCount } = normalizeSharedMemory(input);
  const sharedCtx = { moreCount };
  const sharedBlock = formatSharedMemoryBlock(sharedItems, { ...sharedCtx, home: true, currentSpace: input.currentSpace });
  const subagentSharedBlock = formatSharedMemoryBlock(sharedItems, sharedCtx);
  const userMessage = buildChatUserMessage({ ...input, attachments }, imageVision, memoryBlock, sharedBlock);

  const events: RunnerEvent[] = [];
  // 한도 도달 시 마무리 답의 근거 — 라이브 발행(onTool)과 함께 도구 결과를 모은다.
  const toolResults = new ToolResultCollector();
  const collectTool = (line: ToolUseLine) => {
    toolResults.add(line);
    onTool?.(line);
  };
  // #463: 라우터 자유 prose 를 onDelta 로 라이브 emit 하면서 동시에 누적. 완료 후 답 결정에 사용.
  let streamedText = '';
  // WP-1493: 라우터가 위임(Agent·task)한 뒤에 쓴 글은 라이브로 내보내지 않고 모아 둔다. 위임 답(submit_response)이 오면 그 답을 onText 로
  // 내보내므로, 위임 뒤 라우터 요약까지 라이브로 나가면 같은 답이 두 번 보였다(두 러너 공통 — 화면은 delta 를 이어 붙인다). 위임 답이 없을 때만
  // 끝에서 한 번에 내보내 종전처럼 라우터 글이 답이 된다.
  let delegated = false;
  let heldText = '';

  log.info('ai-chat', 'cli_spawn', {
    requestId: input.requestId,
    model,
    maxTurns: input.maxTurns,
    allowSubagents: true,
    webSearch: allowWebSearch,
  });
  // #458: 전체 트랜스크립트 — 보낸 요청 본문(쿼리·맥락·예산·CLI로 넘긴 실제 userMessage·시스템프롬프트 길이) 기록.
  transcriptRequest(input.requestId, {
    query: input.query,
    recentContext: input.recentContext ?? [],
    userMessage,
    model,
    thinkingDepth: input.thinkingDepth,
    maxTurns: input.maxTurns,
    timeoutMs: input.timeoutMs,
    systemPromptChars: systemPrompt.length,
  });

  // 인-프로세스 MCP 서버(assistant 프로파일 + hostBridge + onTool)·서브에이전트 정의는 러너 내부에서 구성.
  const runner = runnerFor(credential);
  // WP-1322: 고른 깊이(effort)를 이 Claude 모델이 받지 않아 거절되면 effort 없이 한 번 더 돈다(보인 것이 생기기 전에만).
  const handle = streamWithEffortFallback(
    runner,
    {
      userMessage,
      systemPrompt,
      model,
      maxTurns: input.maxTurns,
      credential,
      agentId,
      userId: input.userId,
      timeoutMs: input.timeoutMs,
      logTag: `ai-chat:${agentId}`,
      requestId: input.requestId,
      includePartialMessages: true, // partial text_delta 수신(스트리밍)
      allowSubagents: true, // #333: Agent 도구 허용(라우터 위임에 필요) — 러너가 subagent 정의를 구성
      allowWebSearch, // WP-3187: 라우터에만 웹 검색 도구 — 서브에이전트에는 러너가 싣지 않는다
      // WP-3187: WebFetch 시드는 사용자가 쓴 글만 — 화면 맥락·메모리·첨부 블록(남이 쓴 글)이 섞인 userMessage 를 쓰지 않는다.
      webFetchSeed: allowWebSearch ? webFetchSeedText(input) : undefined,
      // WP-3238: 가드가 확인한 주소(검색·리다이렉트·읽은 주소)를 모아 결과로 돌려준다. 웹 검색이 꺼지면 받을 일이 없다.
      onWebUrl: collectWebUrls ? collectWebUrl : undefined,
      // WP-3238: 저장된 주소는 시드 글을 거치지 않고 가드 허용 집합에 바로 넣는다(끝 문장부호 잘림 방지). opencode 는 무시한다.
      webFetchSeedUrls: allowWebSearch ? input.webFetchSeedUrls : undefined,
      allowFileRead: false, // 홈 컴포즈는 파일 읽기 불필요 — 보안 최소권한
      opencodeVision, // WP-234: 첨부 블록 문구에 쓴 판단을 러너 config 에도 그대로
      // WP-1322: 사용자가 고른 깊이 — Claude 는 SDK effort, opencode 는 variant 로 싣는다.
      thinkingEffort: effort,
      // WP-55: 하위 에이전트 프롬프트 끝에 같은 메모리 블록 — 켜짐 + 1개 이상일 때만(하위 에이전트엔 메모리 도구가 없어 꺼짐 줄은 붙이지 않는다,
      // 판정 13). 요청마다 다르므로 opencode 러너는 이 값이 있으면 웜 풀을 쓰지 않는다(opencode-runner poolKeyFor).
      // WP-386: 개인 블록(켜짐 + 1개 이상) 뒤에 공용 블록 — 공용은 개인 메모리가 꺼져도 붙인다.
      subagentPromptSuffix:
        subagentMemorySuffix(subagentMemoryBlock, input.memoryEnabled, (input.memories ?? []).length > 0) +
        subagentSharedMemorySuffix(subagentSharedBlock),
      mcp: {
        client: mcpClient,
        onBehalfOfId: input.userId ?? agentId,
        profile: 'assistant',
        hostBridge,
        onTool: collectTool,
        homeSessionId: input.sessionId ?? undefined, // WP-234: read_chat_attachment 세션 바인딩
        onBehalfOfTenantId: input.tenantId ?? undefined, // WP-259: opencode stdio MCP 도 같은 테넌트로 호출
      },
    },
    (ev) => {
      // 모든 이벤트를 누적(parseChatEvents 가 위젯 파싱에 사용).
      events.push(ev);
      // #458: 수신 즉시 트랜스크립트에 기록 — 이벤트 간 ts 간격이 곧 단계별 지연(LLM/도구) 분해 근거.
      transcriptStreamLine(input.requestId, JSON.stringify(ev));
      // #463: 라우터 자기 text_delta 를 라이브 emit(parentToolUseId null 필터 — 서브에이전트 누수 방지).
      //   누적한 streamedText 를 완료 후 답 결정 우선순위 2위로 사용한다.
      if (ev.type === 'text_delta' && ev.parentToolUseId == null && ev.text) {
        if (delegated) {
          heldText += ev.text;
        } else {
          streamedText += ev.text;
          onDelta?.(ev.text);
        }
      }
      // #333: assistant tool_use 중 Agent 위임을 검사·라벨링한다.
      // #462 슬라이스4: 화이트리스트(checkSubagentWhitelist) 제거 — Options.agents 로 정의된 에이전트만
      // SDK 가 호출하므로 미정의 에이전트 이름을 kill+throw 로 차단할 필요 없음.
      // WP-1493: opencode 라우터의 위임 도구는 `task` 다(입력 subagent_type 은 같다).
      if (ev.type === 'tool_use' && (ev.name === 'Agent' || ev.name === OPENCODE_DELEGATION_TOOL)) {
        if (ev.parentToolUseId == null) delegated = true;
        const rawSub = (ev.input as { subagent_type?: unknown })?.subagent_type;
        const subType = typeof rawSub === 'string' ? rawSub : '';
        const label = delegationLabel(subType);
        if (label && onProgress) onProgress(label);
      }
    },
    { logArea: 'ai-chat' },
  );

  // 상위 연결 종료 시 SDK query 중단(자원 누수 방지). 이미 abort 된 신호면 즉시 kill.
  if (signal.aborted) handle.kill();
  else signal.addEventListener('abort', () => handle.kill(), { once: true });

  // 턴/시간 한도 도달은 오류로 끝내지 않고 아래에서 지금까지의 결과로 마무리한다. 그 외 오류·연결 종료는 그대로 전파.
  let limit: RunnerLimitError | null = null;
  try {
    await handle.done;
  } catch (e) {
    if (!(e instanceof RunnerLimitError) || signal.aborted) throw e;
    limit = e; // 러너가 cli_max_turns/cli_timeout 으로 이미 로그했다.
  }

  // WP-1493: 위임 뒤 모아 둔 라우터 글 — 위임 답이 없으면 지금 내보내 라우터 글(streamedText)로 이어 쓴다. 위임 답이 있으면 버린다(답은 위임 답).
  if (heldText && subagentTexts.length === 0) {
    streamedText += heldText;
    onDelta?.(heldText);
  }
  // #351: HostBridge.onProposal 콜백이 누산한 제안 배열(proposals).
  const pendingActions: unknown[] = proposals;
  // #378: unassign_self 실패 시 HostBridge.onUnassignResult 가 {ok:false,canonical} 를 전달.
  // LLM 응답을 버리고 canonical 고정 문구로 override 한다.
  if (unassign && !unassign.ok && unassign.canonical) {
    log.warn('ai-chat', 'fallback', {
      requestId: input.requestId,
      reason: 'unassign_error',
    });
    return { fullText: unassign.canonical, widgets: null, pendingActions: [], source: 'fallback', usage: null, webUrls: [] };
  }
  // #463: parseChatEvents 로 위젯(tool_use 이벤트)만 산출. 텍스트는 아래 우선순위로 결정한다.
  const parsed = parseChatEvents(events);
  // #404: show_issue_detail 위젯 중 존재하지 않는 이슈 번호를 서버 검증으로 드롭한다.
  const filteredWidgets = await filterIssueDetailWidgets(parsed.widgets, deps.client, agentId);
  const widgets = filteredWidgets.length > 0 ? filteredWidgets : null;
  // 한도 도달 + 위임 답 없음 → 지금까지 조회한 도구 결과로 도구 없는 마무리 답을 한 번 더 받는다.
  //   라우터 prose(streamedText)는 보통 "확인해볼게요" 같은 머리말이라 답으로 충분하지 않다.
  let finalizeText = '';
  let finalizeUsage: Usage | null = null;
  // 마무리 호출은 남은 요청 예산 안에서만 — 넘기면 api 가 SSE 를 끊어 답이 버려진다. 연결이 끊겼으면 하지 않는다.
  const finalizeTimeoutMs = limit
    ? Math.min(FINALIZE_TIMEOUT_MS, REQUEST_BUDGET_MS - (Date.now() - requestStartedAt))
    : 0;
  if (limit && subagentTexts.length === 0 && !signal.aborted && finalizeTimeoutMs >= FINALIZE_MIN_MS) {
    onProgress?.(FINALIZE_PROGRESS_LABEL);
    // 한도 도달로 쌓인 러너 실패는 마무리 답이 나오면 용서한다 — 마무리 러너가 실패하면 새 실패로 기록된다(WP-1828).
    // 마지막 실패가 아니라 한도로 끝난 그 호출(effort 재시도가 있었으면 재시도 input)의 실패만 지워,
    // 겹쳐 돈 다른 러너의 한도 실패는 남긴다(WP-2126, WP-2122 와 같은 규칙).
    forgiveScopeRunnerFailure(handle.input);
    const fin = await finalizeAfterLimit({
      runner,
      credential,
      model,
      agentId,
      userId: input.userId,
      requestId: input.requestId,
      kind: limit.kind,
      originalUserMessage: userMessage,
      results: toolResults,
      dateDirective,
      timeoutMs: finalizeTimeoutMs,
    });
    finalizeText = fin.text;
    finalizeUsage = fin.usage;
  }
  // 한도 도달 후 마무리 답도 위임 답도 확인 카드·위젯도 없으면 종전처럼 오류로 끝낸다.
  //   라우터 prose 만 있는 경우도 오류 — "확인해볼게요" 같은 머리말을 성공 답으로 저장하지 않는다.
  if (limit && !finalizeText && subagentTexts.length === 0 && pendingActions.length === 0 && !widgets) throw limit;
  // #463/#467: 답 텍스트 결정(우선순위)
  //   1) subagentTexts — HostBridge.onSubmitResponse 로 수신한 서브에이전트 텍스트(들). 한 턴에
  //      ≥2 위임이 있으면 순서대로 결합한다(첫 답만 남기던 first-write-guard 버그 수정, #467).
  //   2) streamedText — onDelta 로 이미 라이브 emit 된 라우터 prose(별도 onText 불필요)
  //   3) pendingActions 있으면 제안 안내(서브에이전트가 propose 만 하고 submit_response 누락 시)
  //   4) 위젯만 있으면 빈 텍스트(show_* 단독 호출 — fallback 문구 오노출 방지)
  //   5) 결정적 fallback
  let answerText: string;
  if (subagentTexts.length > 0) {
    // 위임 답(들)은 onText 로 1회 emit(onDelta 미경유 — 최종 완성 텍스트). 여러 건이면 순서대로 결합.
    answerText = subagentTexts.join('\n\n');
    onText(answerText);
  } else if (finalizeText) {
    // 한도 도달 마무리 답 — 이미 라이브 emit 된 라우터 prose 가 있으면 그 뒤에 이어 붙인다.
    const sep = streamedText.trim() ? '\n\n' : '';
    onText(sep + finalizeText);
    answerText = streamedText + sep + finalizeText;
  } else if (streamedText.trim()) {
    // 라우터 prose 는 이미 onDelta 로 라이브 emit 됨 — onText 재호출 불필요.
    answerText = streamedText;
  } else if (pendingActions.length > 0) {
    // #381 후속: propose 도구 호출됐으나 submit_response 누락. 확인 카드와 모순되지 않는 결정적 안내.
    answerText = '요청하신 작업을 준비했어요. 확인 카드에서 확인해주세요.';
    onText(answerText);
  } else if (widgets) {
    answerText = ''; // 위젯만 표시 — 빈 버블 emit 안 함
  } else {
    answerText = ROUTER_FALLBACK_TEXT;
    onText(answerText);
    log.warn('ai-chat', 'fallback', { requestId: input.requestId, reason: 'no_output' });
  }
  // WP-139: 답 출처 — 트랜스크립트와 done 이벤트가 같은 값을 쓴다.
  const source: AnswerSource =
    subagentTexts.length > 0 ? 'subagent' : finalizeText ? 'limit_finalize' : streamedText.trim() ? 'router_prose' : widgets ? 'widget' : 'fallback';
  // #432: 라우터 result 이벤트의 토큰 사용량을 done 이벤트로 전달(LLM 인증 비용 가시화).
  log.info('ai-chat', 'cli_done', {
    requestId: input.requestId,
    subagentSidecar: subagentTexts.length > 0,
    streamedChars: streamedText.length,
    widgetCount: widgets ? widgets.length : 0,
    limit: limit?.kind ?? null,
  });
  // #458: 트랜스크립트 종료 레코드 — 최종 답·위젯·사용량·답 출처. 라인별 ts 와 합쳐 전체 분석.
  transcriptResult(input.requestId, {
    answerText,
    widgetCount: widgets ? widgets.length : 0,
    pendingActionCount: pendingActions.length,
    usage: parsed.usage,
    source,
  });
  return { fullText: answerText, widgets, pendingActions, source, usage: addUsage(parsed.usage, finalizeUsage), webUrls: [...webUrls.values()] };
}
