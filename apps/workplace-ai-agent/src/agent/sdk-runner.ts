// Agent SDK query() 러너 — cli-runner 의 SDK 대체(#462). 파서 계약(onLine(line:string)) 보존을 위해
// 각 SDKMessage 를 JSON.stringify 로 다시 문자열화해 흘린다(CLI stream-json = 직렬화된 SDKMessage).
import os from 'node:os';
import type { AgentDefinition, EffortLevel, McpServerConfig, Options } from '@anthropic-ai/claude-agent-sdk';
import { query } from '@anthropic-ai/claude-agent-sdk';
import { log } from '../logger.js';
import { computeToolPolicy } from './tool-allowlist.js';
import {
  checkWebFetchUrl,
  displayFetchUrl,
  extractUrls,
  fetchResultText,
  normalizeUrl,
  redirectTargetUrl,
  searchResults,
  searchResultText,
  WEB_FETCH_BLOCKED_REASON,
  WEB_FETCH_PORT_REASON,
  WEB_FETCH_UNSEEN_REASON,
  type WebSource,
  type WebUrl,
  type WebUrlKind,
} from './web-fetch-guard.js';
import { RunnerLimitError } from './runner-limit.js';
import { safeWorkspaceId } from './anthropic-key.js';
import type { ToolUseLine } from './sdk-mcp-server.js';

/** WP-3188: 내장 웹 도구(WebSearch·WebFetch)의 단계 줄을 낼 곳 — 줄 발행 콜백과 MCP 어댑터가 나눠 쓰는 seq 공급. */
export interface WebToolLog {
  onTool: (line: ToolUseLine) => void;
  nextSeq: () => number;
}

export interface SdkRunInput {
  userMessage: string;
  systemPrompt: string;
  model: string;
  maxTurns: number;
  token: string; // Claude 토큰(구독 OAuth sk-ant-oat, 사용자 API 키 sk-ant-usr 등 — WP-1496)
  // WP-1496: Anthropic 워크스페이스 ID(선택) — 있으면 키 종류와 상관없이 anthropic-workspace-id 헤더로 싣는다.
  workspaceId?: string | null;
  agentId: number; // ACTING_AGENT_ID
  userId?: number; // ACTING_USER_ID (드라이브 등 사용자 귀속 리소스)
  timeoutMs: number;
  logTag: string;
  requestId?: string;
  includePartialMessages?: boolean; // 기본 true (cli-runner 동등)
  allowFileRead?: boolean;
  allowSubagents?: boolean;
  allowWebSearch?: boolean; // WP-3187: 라우터 전용 웹 검색 — 참이면 WebFetch 사내 주소 훅도 단다
  // WP-3187: WebFetch 가 읽어도 되는 주소의 시드 글 — 사용자가 쓴 글(요청·이전 대화)만. 화면 맥락·메모리·첨부처럼 남이 쓴 글이 섞인
  // 사용자 메시지 전체를 쓰면 그 안의 공격자 주소도 「사용자가 준 주소」가 된다. 없으면 검색 결과 주소만 읽을 수 있다.
  webFetchSeed?: string;
  // WP-3238: 서버가 저장해 보낸 웹 주소 — 시드 글을 거치지 않고 가드의 허용 집합에 바로 넣는다.
  webFetchSeedUrls?: string[];
  // WP-3238: 가드가 확인한 주소(검색 결과·리다이렉트 목적지·읽은 주소)를 종류와 함께 받는 콜백 — 서버가 저장해 다음 회차 시드로 쓴다.
  onWebUrl?: (u: WebUrl) => void;
  // WP-3188: 있으면 WebSearch·WebFetch 의 시작·결과 줄을 훅에서 낸다(내장 도구는 MCP 어댑터를 거치지 않아 단계가 안 보인다).
  webToolLog?: WebToolLog;
  cwd?: string; // 기본 os.tmpdir() — CLAUDE.md 자동로드 회피 + 설정 격리
  // 인-프로세스 MCP 서버 주입(슬라이스 3). 미지정 시 미주입 — 슬라이스 1·2(도구 미사용) 동작 불변.
  mcpServers?: Record<string, McpServerConfig>;
  // 코드정의 서브에이전트(슬라이스 4). 지정 시 Options.agents 로 전달 — 라우터 위임 대상.
  agents?: Record<string, AgentDefinition>;
  // WP-351: 메인 스레드로 돌릴 agents 의 이름(Options.agent). 그 정의의 tools 가 메인 스레드 도구를 좁힌다.
  mainAgent?: string;
  // WP-139: Options.effort 로 그대로 전달(미지정이면 SDK 기본).
  effort?: EffortLevel;
}

type HookMatcher = NonNullable<NonNullable<Options['hooks']>['PreToolUse']>[number];
type HookFn = HookMatcher['hooks'][number];
type WebToolName = 'WebSearch' | 'WebFetch';

/** 웹 도구 훅 항목 하나 — 매처·타임아웃 10초가 늘 같아 한 곳에서 만든다(막아야 하는 훅은 onFailure: 'block'). */
function webHookEntry(matcher: WebToolName, hook: HookFn, extra: { onFailure?: 'block' } = {}): HookMatcher {
  return { matcher, timeout: 10, ...extra, hooks: [hook] };
}

// WP-3187: WebFetch 훅 — 두 가지를 막는다.
// ① 사내 주소: 모델이 적은 URL 이 사설 IP·메타데이터·Works 자신이면 거절한다.
// ② 이 실행에서 나오지 않은 주소: 프롬프트 주입(검색 결과·페이지 글)으로 업무 자료를 공개 URL 쿼리에 실어 내보내는 것을 막는다.
//    시드(seedText — 요청·이전 대화의 사용자 줄, seedUrls — 서버가 저장해 보낸 주소. AI 답 글은 넣지 않는다)와 WebSearch 결과 주소(results 의 url 필드만 —
//    스니펫 글 속 주소는 아니다)만 실행별 Set 에 모아 그 주소만 읽게 한다. WebFetch 결과는 페이지 글(공격자가 쓸 수 있다)이라 모으지 않고,
//    정확한 리다이렉트 안내(3xx·원래 주소 일치)일 때만 그 목적지 주소 하나를 모은다 — 다른 호스트로 옮긴 페이지를 이어서 읽게
//    (사내 주소 판정은 그대로 받는다). 리뷰 후속: 문자열 통째 긁기는 페이지·스니펫 글로 우회됐다.
// Claude 는 permissionMode 가 bypassPermissions 라 canUseTool 이 불리지 않으므로 훅으로 막는다.
// 로그에는 호스트만 남기고 전체 URL(쿼리·사용자 정보 포함 가능)은 남기지 않는다.
// WP-3188: 단계 줄까지 함께 거는 실제 훅은 webToolHooks 다 — 이 함수는 단계 줄 없이 가드·주소 모으기만 보는 얇은 판(테스트·옛 호출용).
export function webFetchGuardHooks(
  seedText: string,
  check: typeof checkWebFetchUrl = checkWebFetchUrl,
  onUrl?: (u: WebUrl) => void,
  seedUrls?: string[],
): Options['hooks'] {
  return webToolHooks(seedText, check, { onUrl, seedUrls }).hooks;
}

/** webToolHooks 의 선택 입력 — 확인한 주소를 받을 곳(WP-3238), 저장된 시드 주소(WP-3238), 단계 줄을 낼 곳(WP-3188). */
export interface WebToolHookOptions {
  onUrl?: (u: WebUrl) => void;
  seedUrls?: string[];
  toolLog?: WebToolLog;
}

/**
 * WP-3187·3238·3188: 웹 검색이 열린 실행의 훅 — 도구·이벤트마다 항목 하나에 ① WebFetch 가드(사내 주소·이 실행에서 나온 주소만)
 * ② 가드가 확인한 주소 모으기(허용 Set + onUrl 로 종류와 함께) ③ 단계 줄(toolLog — 시작·결과·웹 출처)을 함께 둔다.
 * WebSearch 응답은 한 번만 읽어(searchResults) 허용 주소와 「웹 출처」를 함께 얻는다. 모든 상태(허용 Set·열린 단계)는 이 호출, 곧 실행 하나가 갖는다.
 * 단계 줄: 라우터(메인 스레드)의 호출만 낸다(서브에이전트 안 호출은 hook input 에 agent_id 가 있다). 입력은 WebSearch {query}·WebFetch {url} 만 싣는다.
 * 시작 줄은 도구가 실제로 돌 때(WebSearch 는 Pre, WebFetch 는 가드 통과 뒤) 내고 결과 줄은 같은 seq 로 낸다. 짝은 tool_use_id 로만 짓는다 —
 * id 가 없으면 줄을 내지 않는다(도구 이름을 키로 쓰면 동시 호출 둘이 서로 덮어 다른 단계가 실패로 닫히고 출처가 엇갈린다. SDK 는 늘 id 를 준다).
 * WP-3250: 성공 결과 줄에는 응답을 짧게 바꾼 글(result)을 싣는다 — 한도 정리 답의 수집기(ToolResultCollector)가 근거로 모은다(SSE 로는 나가지 않는다).
 * close 는 실행이 끝날 때 결과 줄 없이 남은 단계(중단·시간 초과·턴 한도·취소)를 isError 결과 줄로 닫는다 — 남은 seq 만, 한 번만.
 */
export function webToolHooks(
  seedText: string,
  check: typeof checkWebFetchUrl = checkWebFetchUrl,
  opts: WebToolHookOptions = {},
): { hooks: NonNullable<Options['hooks']>; close: () => void } {
  const { onUrl, seedUrls, toolLog } = opts;
  // 실행마다 새로 만든다 — 다른 실행·대화에서 본 주소를 이어 쓰지 않는다.
  const seen = new Set<string>(extractUrls(seedText));
  // WP-3238: 저장된 주소는 글로 이었다 다시 뽑지 않고 바로 넣는다 — extractUrls 가 끝 문장부호(`https://e.com/v1.`)를 잘라 다음 회차에 거절되던 것을 막는다.
  for (const u of seedUrls ?? []) seen.add(normalizeUrl(u) ?? u);
  const deny = (reason: string) => ({
    hookSpecificOutput: {
      hookEventName: 'PreToolUse' as const,
      permissionDecision: 'deny' as const,
      permissionDecisionReason: reason,
    },
  });
  const hostOf = (url: string): string | null => {
    try {
      return new URL(url).hostname;
    } catch {
      return null; // 파싱 실패 — 호스트 없이 남긴다.
    }
  };
  type HookInput = { tool_use_id?: unknown; agent_id?: unknown; tool_input?: { url?: unknown; query?: unknown }; tool_response?: unknown };

  // WP-3238: 가드가 확인한 주소를 허용 Set 에 더하고 종류와 함께 onUrl 로 내보낸다. fetched 는 PreToolUse 를 통과해 실제로 끝난
  // WebFetch(PostToolUse)의 요청 주소뿐이다 — 거절된 호출은 PostToolUse 가 오지 않으므로 실리지 않는다.
  const collect = (kind: WebUrlKind, u: string | null) => {
    if (!u) return;
    seen.add(u);
    onUrl?.({ url: u, kind });
  };
  // fetched 도 search·redirect 와 같이 정규화해 내보낸다 — 공백 등이 낀 원문이 다음 시드의 extractUrls 에서 끊기지 않게. 정규화 실패 시 원문.
  const fetchedUrl = (i: HookInput): string | null => {
    const u = i.tool_input?.url;
    return typeof u === 'string' ? (normalizeUrl(u) ?? u) : null;
  };

  // WP-3188: 시작했지만 결과 줄이 아직 없는 단계 — tool_use_id → seq.
  const pending = new Map<string, { seq: number; name: WebToolName }>();
  // 짝 키 — 훅 인자 toolUseID, 없으면 입력의 tool_use_id. 둘 다 없으면 null(줄을 내지 않는다).
  const idOf = (input: HookInput, toolUseID?: string): string | null =>
    toolUseID || (typeof input.tool_use_id === 'string' && input.tool_use_id ? input.tool_use_id : null);
  const startLine = (input: HookInput, name: WebToolName, toolUseID?: string) => {
    if (!toolLog || input.agent_id) return; // 서브에이전트 안의 호출은 줄을 내지 않는다.
    const id = idOf(input, toolUseID);
    if (!id) return;
    const seq = toolLog.nextSeq();
    pending.set(id, { seq, name });
    // WebFetch 주소는 userinfo·쿼리를 뗀 꼴만 싣는다 — 단계 줄은 저장·SSE 로 나가 토큰이 남으면 안 된다(리뷰 후속).
    const args = name === 'WebSearch' ? { query: input.tool_input?.query } : { url: displayFetchUrl(input.tool_input?.url) };
    toolLog.onTool({ seq, event: 'tool_use_start', toolName: name, args });
  };
  // WP-3250: text 는 훅이 만든 정리 답 근거 글 — 오류가 아니고 글이 있을 때만 result 키를 싣는다(undefined 값도 넣지 않는다).
  const resultLine = (input: HookInput, name: WebToolName, failed: boolean, toolUseID?: string, extra: { sources?: WebSource[]; text?: string } = {}) => {
    if (!toolLog || input.agent_id) return;
    const id = idOf(input, toolUseID);
    const open = id ? pending.get(id) : undefined;
    if (!id || !open) return; // 시작 줄이 없던 호출(거절·id 없음 등)은 결과 줄도 없다.
    pending.delete(id);
    const isError = failed || isErrorResponse(input.tool_response);
    const { sources = [], text } = isError ? {} : extra;
    toolLog.onTool({
      seq: open.seq,
      event: 'tool_result',
      toolName: name,
      isError,
      ...(sources.length > 0 ? { webSources: sources } : {}),
      ...(text ? { result: text } : {}),
    });
  };

  // WebFetch 가드 — 막으면 줄 없이 거절하고, 통과하면 시작 줄을 낸다.
  const preFetch: HookFn = async (raw, toolUseID) => {
    const input = raw as HookInput;
    const url = input.tool_input?.url;
    if (typeof url !== 'string') {
      log.warn('sdk-runner', 'web_fetch_blocked', { host: null, reason: 'no-url' });
      return deny(WEB_FETCH_BLOCKED_REASON);
    }
    // 사내 주소 판정이 먼저다 — 시드나 결과에 나왔어도 사내 주소는 읽지 않는다.
    const verdict = await check(url);
    if (!verdict.ok) {
      log.warn('sdk-runner', 'web_fetch_blocked', { host: hostOf(url), reason: verdict.reason });
      // 스킴·포트 거절은 사내 주소가 아니므로 문구를 따로 준다(공개 주소를 사내 주소로 잘못 안내하지 않게).
      const portLike = verdict.reason === 'scheme' || verdict.reason === 'port';
      return deny(portLike ? WEB_FETCH_PORT_REASON : WEB_FETCH_BLOCKED_REASON);
    }
    const normalized = normalizeUrl(url);
    if (normalized === null || !seen.has(normalized)) {
      log.warn('sdk-runner', 'web_fetch_unseen', { host: hostOf(url) });
      return deny(WEB_FETCH_UNSEEN_REASON);
    }
    startLine(input, 'WebFetch', toolUseID);
    return {};
  };
  // WebSearch 결과 — results 의 url 필드만 search 로 모으고(스니펫·해설 속 주소는 아니다), 같은 파싱의 출처를 결과 줄에 싣는다.
  const postSearch: HookFn = async (raw, toolUseID) => {
    const input = raw as HookInput;
    const { urls, sources, snippets, notes } = searchResults(input.tool_response);
    for (const u of urls) collect('search', u);
    resultLine(input, 'WebSearch', false, toolUseID, { sources, text: searchResultText({ sources, snippets, notes }, input.tool_input?.query) });
    return {};
  };
  // WebFetch 결과 — 페이지 글의 링크는 모으지 않고 정확한 리다이렉트 안내의 목적지(redirect)와 읽은 주소(fetched)만 모은다.
  const postFetch: HookFn = async (raw, toolUseID) => {
    const input = raw as HookInput;
    collect('redirect', redirectTargetUrl(input.tool_response, input.tool_input?.url));
    collect('fetched', fetchedUrl(input));
    resultLine(input, 'WebFetch', false, toolUseID, { text: fetchResultText(input.tool_response, input.tool_input?.url) });
    return {};
  };
  // 도구가 던져 실패한 호출 — 시작 줄이 나갔다면 실패 결과 줄로 닫아 단계가 돌고만 있지 않게 한다.
  const failed =
    (name: WebToolName): HookFn =>
    async (raw, toolUseID) => {
      resultLine(raw as HookInput, name, true, toolUseID);
      return {};
    };
  const preSearch: HookFn = async (raw, toolUseID) => {
    startLine(raw as HookInput, 'WebSearch', toolUseID);
    return {};
  };

  const hooks: NonNullable<Options['hooks']> = {
    // WebSearch 는 막을 것이 없어 단계 줄을 낼 때만 Pre 훅을 건다.
    PreToolUse: [webHookEntry('WebFetch', preFetch, { onFailure: 'block' }), ...(toolLog ? [webHookEntry('WebSearch', preSearch)] : [])],
    PostToolUse: [webHookEntry('WebSearch', postSearch), webHookEntry('WebFetch', postFetch)],
  };
  if (toolLog) hooks.PostToolUseFailure = [webHookEntry('WebSearch', failed('WebSearch')), webHookEntry('WebFetch', failed('WebFetch'))];
  const close = () => {
    if (!toolLog) return;
    const open = [...pending.values()].sort((a, b) => a.seq - b.seq);
    pending.clear();
    for (const p of open) toolLog.onTool({ seq: p.seq, event: 'tool_result', toolName: p.name, isError: true });
  };
  return { hooks, close };
}

/** 도구 응답이 오류인가 — SDK 응답 객체의 is_error·isError 표시(WP-3188). */
function isErrorResponse(response: unknown): boolean {
  if (!response || typeof response !== 'object') return false;
  const r = response as { is_error?: unknown; isError?: unknown };
  return r.is_error === true || r.isError === true;
}

// CLI 플래그 → query Options. 스파이크 1급 규칙 4종(allowedTools 화이트리스트/hermetic 3종/토큰 주입)을 고정.
/** WP-3188: buildSdkRun 의 옵션만 — 훅을 닫을 필요 없는 호출(테스트 등)용. */
export function buildSdkOptions(i: SdkRunInput): Options {
  return buildSdkRun(i).options;
}

/** query 옵션과, 실행이 끝날 때 불러 남은 웹 도구 단계를 닫는 함수(WP-3188)를 함께 만든다. */
export function buildSdkRun(i: SdkRunInput): { options: Options; closeWebTools: () => void } {
  const { allowed, disallowed } = computeToolPolicy({
    allowFileRead: i.allowFileRead,
    allowSubagents: i.allowSubagents,
    allowWebSearch: i.allowWebSearch,
  });
  // agentId/userId 는 MCP 서버가 X-On-Behalf-Of 로 쓴다.
  const env: NodeJS.ProcessEnv = { ...process.env };
  // 구독 모드 슬롯: API 키 변수를 지우고 토큰은 키 종류와 상관없이 CLAUDE_CODE_OAUTH_TOKEN 에 넣는다.
  // WP-1496: 워크스페이스에 묶인 사용자 API 키(sk-ant-usr)도 이 슬롯으로 동작함을 이슈 실측(WP-1496 댓글 15:18·15:23)으로 확인해
  // 이 슬롯을 첫 선택으로 둔다. 라이브 검증에서 실패하면 API 키 계열을 ANTHROPIC_API_KEY 로 옮긴다.
  delete env.ANTHROPIC_API_KEY;
  env.CLAUDE_CODE_OAUTH_TOKEN = i.token;
  // WP-1496: 호스트 env 에 걸린 커스텀 헤더가 모든 요청에 실리지 않게 늘 지운다. 워크스페이스 ID 가 있을 때만(키 종류 무관)
  // anthropic-workspace-id 헤더를 싣는다 — Claude Code 는 ANTHROPIC_CUSTOM_HEADERS("이름: 값")를 /v1/messages 등 API 요청에 싣는다(실측).
  // 공백·줄바꿈·제어 문자가 섞인 값은 버린다(헤더 주입 방지 — safeWorkspaceId).
  delete env.ANTHROPIC_CUSTOM_HEADERS;
  const workspaceId = safeWorkspaceId(i.workspaceId);
  if (workspaceId) env.ANTHROPIC_CUSTOM_HEADERS = `anthropic-workspace-id: ${workspaceId}`;
  env.ACTING_AGENT_ID = String(i.agentId);
  if (i.userId !== undefined) env.ACTING_USER_ID = String(i.userId);
  // WP-351: 위임하는 실행은 백그라운드 작업을 끈다. SDK 0.3.x 는 Agent 위임을 기본으로 백그라운드(비동기)로 띄워, 라우터가 서브에이전트
  // 결과를 받기 전에 턴을 끝내고 "완료되면 알려드리겠습니다" 같은 말을 먼저 흘린다(실측). 우리 러너는 위임 결과를 같은 실행 안에서 받아 답을 정하므로 동기로 돌린다.
  if (i.allowSubagents) env.CLAUDE_CODE_DISABLE_BACKGROUND_TASKS = '1';
  // WP-1320: SDK 0.3.302 부터 fork 서브에이전트(subagent_type "fork" — 자기 복제본에게 위임)가 기본으로 켜진다.
  // 위임은 우리가 정의한 서브에이전트에게만 가야 하므로(도구·프롬프트가 정해진 도우미) 0.3.284 까지처럼 끈다.
  // 거부 규칙 Agent(fork) 는 도구 정책(computeToolPolicy)이 함께 단다.
  env.CLAUDE_CODE_FORK_SUBAGENT = '0';

  const options: Options = {
    model: i.model,
    maxTurns: i.maxTurns,
    systemPrompt: i.systemPrompt, // string — ARG_MAX 무관(control protocol)
    includePartialMessages: i.includePartialMessages ?? true,
    permissionMode: 'bypassPermissions',
    // hermetic: 호스트 ~/.claude·repo 설정(serena MCP·슬래시 등) 누출 차단
    settingSources: [],
    cwd: i.cwd ?? os.tmpdir(),
    strictMcpConfig: true,
    // built-in 도구(Bash/Edit/Write 등)는 기본 로드되므로 화이트리스트로 차단
    allowedTools: allowed,
    disallowedTools: disallowed,
    env,
  };
  // WP-3187: 웹 검색이 열린 실행에만 WebFetch 훅(사내 주소 + 이 실행에서 나온 주소만). 시드는 이번 사용자 메시지.
  let closeWebTools = () => {};
  if (i.allowWebSearch) {
    const web = webToolHooks(i.webFetchSeed ?? '', checkWebFetchUrl, { onUrl: i.onWebUrl, seedUrls: i.webFetchSeedUrls, toolLog: i.webToolLog });
    options.hooks = web.hooks;
    closeWebTools = web.close;
  }
  // 인-프로세스 MCP 서버(슬라이스 3) — 지정된 경우에만 주입.
  if (i.mcpServers) options.mcpServers = i.mcpServers;
  // 코드정의 서브에이전트(슬라이스 4) — 지정된 경우에만 주입.
  if (i.agents) options.agents = i.agents;
  // WP-139: 추론 노력 — 지정된 경우에만(기존 실행의 옵션 불변).
  if (i.effort) options.effort = i.effort;
  // WP-351: 메인 스레드 에이전트. agents 목록에 같이 있어 위임 대상으로도 보이므로 자기 자신에게 위임하지 못하게 막는다
  // (Agent(<이름>) 거부 규칙 — 실측으로 해당 타입만 막히고 다른 서브에이전트 위임은 그대로 된다).
  if (i.mainAgent) {
    options.agent = i.mainAgent;
    options.disallowedTools = [...disallowed, `Agent(${i.mainAgent})`];
  }
  return { options, closeWebTools };
}

// 스트리밍 핸들 — cli-runner 의 StreamHandle 계약 그대로(호출부 변경 최소화).
export interface StreamHandle {
  done: Promise<void>;
  kill: () => void;
}

// query() generator 순회 → 각 SDKMessage 를 JSON.stringify 로 onLine 에 흘린다.
// 종료/timeout/kill 의미는 runClaudeCliStream 미러:
//  - 정상 완료(result, !is_error) → resolve(cli_done)
//  - timeout → interrupt() + reject(cli_timeout)
//  - kill()(상위 연결 종료) → interrupt() + 정상 resolve(cli_killed). interrupt 후 throw 는 sentinel 로 흡수.
//  - result.is_error / 그 외 throw → reject(cli_exit / cli_spawn_error)
//  - 턴 한도(result subtype 'error_max_turns')·timeout → RunnerLimitError 로 reject — 호출자가 한도 도달을
//    일반 실행 오류와 구분해 부분 결과로 마무리할 수 있게 한다(메시지는 종전과 같아 잡지 않는 호출자는 영향 없음).
export function runSdkStream(i: SdkRunInput, onLine: (line: string) => void): StreamHandle {
  const { options, closeWebTools } = buildSdkRun(i);
  const q = query({ prompt: i.userMessage, options });
  let manuallyKilled = false;
  let timedOut = false;
  const startedAt = Date.now();

  const done = (async () => {
    const timer = setTimeout(() => {
      timedOut = true;
      // interrupt 가 이미 끝난 query 에서 reject 해도 무시(unhandled rejection 방지)
      void q.interrupt().catch(() => {});
    }, i.timeoutMs);
    // 마지막 result 의 subtype — 'success' 가 아니면 실패(is_error 는 falsy 여도 오류일 수 있어 신뢰 안 함),
    // 'error_max_turns' 면 턴 한도 도달.
    let resultSubtype: string | undefined;
    // WP-1407: collect 와 같은 실패 판정(WP-1347) — subtype 이 success 여도 is_error 가 true 면(예: 'API Error: 529' 가 result 텍스트로 옴)
    // 오류다. 그 원인 텍스트(제공자 장애)를 오류 메시지에 실어 호출자가 가려내고 사람에게 보일 수 있게 한다.
    let resultIsError = false;
    let resultDetail = '';
    // 턴 한도 도달을 로그하고 한도 오류로 만든다(throw 경로·result 경로 공용).
    const maxTurnsError = (message: string) => {
      log.warn('cli-runner', 'cli_max_turns', { requestId: i.requestId, maxTurns: i.maxTurns });
      return new RunnerLimitError('max_turns', message);
    };
    try {
      for await (const msg of q) {
        onLine(JSON.stringify(msg));
        const m = msg as { type?: string; subtype?: string; is_error?: boolean; result?: unknown; errors?: unknown };
        if (m.type === 'result') {
          resultSubtype = m.subtype;
          resultIsError = m.subtype !== 'success' || m.is_error === true;
          resultDetail = resultErrorDetail(m);
        }
      }
    } catch (e) {
      // 자기-개시 interrupt(kill/timeout) 후의 throw 는 흡수, 그 외 spawn/실행 오류만 전파.
      if (!manuallyKilled && !timedOut) {
        // SDK 는 error result 를 흘린 뒤 "Claude Code returned an error result: Reached maximum number of turns"
        // 로 throw 한다(운영 실측) — 앞서 받은 result subtype 으로 턴 한도 도달을 구분해 한도 오류로 바꾼다.
        //   result 가 먼저 오지 않고 바로 throw 되는 경우에 대비해 SDK 오류 문구로도 판별한다.
        const message = e instanceof Error ? e.message : String(e);
        if (resultSubtype === 'error_max_turns' || /maximum number of turns/i.test(message)) throw maxTurnsError(message);
        log.error('cli-runner', 'cli_spawn_error', { requestId: i.requestId, error: message });
        // WP-1407: 오류 result 를 흘린 뒤 SDK 가 던졌으면 result 의 원인 텍스트를 실어 다시 던진다(collect 와 같은 문구).
        if (resultIsError && resultDetail) throw new Error(`${i.logTag} result is_error: ${resultDetail}`, { cause: e });
        throw e;
      }
    } finally {
      clearTimeout(timer);
      closeWebTools(); // 중단·시간 초과·턴 한도·취소로 끝나도 도는 채 남은 웹 단계를 닫는다.
    }
    const durationMs = Date.now() - startedAt;
    if (manuallyKilled) {
      log.info('cli-runner', 'cli_killed', { requestId: i.requestId, durationMs });
      return; // 의도적 종료 — 정상
    }
    if (timedOut) {
      log.error('cli-runner', 'cli_timeout', { requestId: i.requestId, timeoutMs: i.timeoutMs, durationMs });
      throw new RunnerLimitError('timeout', `${i.logTag} timeout after ${i.timeoutMs}ms`);
    }
    // throw 없이 error_max_turns result 로만 끝나는 경우도 같은 한도 오류로 다룬다.
    if (resultSubtype === 'error_max_turns') throw maxTurnsError(`${i.logTag} reached maxTurns ${i.maxTurns}`);
    if (resultIsError) {
      log.error('cli-runner', 'cli_exit', { requestId: i.requestId, durationMs });
      throw new Error(`${i.logTag} result is_error${resultDetail ? `: ${resultDetail}` : ''}`);
    }
    log.info('cli-runner', 'cli_done', { requestId: i.requestId, durationMs });
  })();

  // 상위 연결 종료 시 — interrupt 로 query 중단. done 의 manuallyKilled 분기가 정상 마무리.
  const kill = () => {
    manuallyKilled = true;
    // interrupt 가 이미 끝난 query 에서 reject 해도 무시(unhandled rejection 방지)
    void q.interrupt().catch(() => {});
  };

  return { done, kill };
}

// 실패 result 의 원인 텍스트(WP-1347) — result 문구와 errors 목록을 이어 500자로 자른다. stream·collect 가 같은 문구를 쓴다(WP-1407).
function resultErrorDetail(m: { result?: unknown; errors?: unknown }): string {
  const parts: string[] = [];
  if (typeof m.result === 'string' && m.result) parts.push(m.result);
  if (Array.isArray(m.errors) && m.errors.length) parts.push(m.errors.map(String).join('; '));
  return parts.join(' | ').slice(0, 500);
}

// runClaudeCliCollect 미러(동기·비스트리밍) — query() generator 를 순회해 각 SDKMessage 를
// JSON.stringify 로 배열에 수집한 뒤 반환한다. 동기·영속 경로라 실패가 빈 결과로 묻히면 안 되므로
// timeout / result.is_error / spawn-error 시 reject 한다(호출자 → 홈 라우트 502 전파).
export async function runSdkCollect(i: SdkRunInput): Promise<string[]> {
  const { options, closeWebTools } = buildSdkRun(i);
  const q = query({ prompt: i.userMessage, options });
  const lines: string[] = [];
  let timedOut = false;
  const startedAt = Date.now();
  const timer = setTimeout(() => {
    timedOut = true;
    // interrupt 가 이미 끝난 query 에서 reject 해도 무시(unhandled rejection 방지)
    void q.interrupt().catch(() => {});
  }, i.timeoutMs);
  let resultIsError = false;
  // 실패 결과의 원인 텍스트(WP-1347) — 제공자 장애(한도·인증 등)를 호출자가 가려내도록 오류 메시지에 싣는다.
  let resultDetail = '';
  try {
    for await (const msg of q) {
      lines.push(JSON.stringify(msg));
      const m = msg as { type?: string; subtype?: string; is_error?: boolean; result?: unknown; errors?: unknown };
      if (m.type === 'result') {
        // subtype 이 'success' 가 아니면 실패 — is_error 는 falsy 여도 오류일 수 있어 신뢰 안 함.
        // 반대로 subtype 이 success 여도 is_error 가 true 면(예: 'API Error: 529' 가 result 텍스트로 옴) 오류로 본다.
        resultIsError = m.subtype !== 'success' || m.is_error === true;
        resultDetail = resultErrorDetail(m);
      }
    }
  } catch (e) {
    // 자기-개시 interrupt(timeout) 후의 throw 는 흡수, 그 외 spawn/실행 오류만 전파.
    if (!timedOut) {
      log.error('cli-runner', 'cli_spawn_error', {
        requestId: i.requestId,
        error: e instanceof Error ? e.message : String(e),
      });
      throw e;
    }
  } finally {
    clearTimeout(timer);
    closeWebTools(); // 남은 웹 단계를 닫는다(중단·시간 초과 포함).
  }
  const durationMs = Date.now() - startedAt;
  if (timedOut) {
    log.error('cli-runner', 'cli_timeout', { requestId: i.requestId, timeoutMs: i.timeoutMs, durationMs });
    throw new Error(`${i.logTag} timeout after ${i.timeoutMs}ms`);
  }
  if (resultIsError) {
    log.error('cli-runner', 'cli_exit', { requestId: i.requestId, durationMs });
    throw new Error(`${i.logTag} result is_error${resultDetail ? `: ${resultDetail}` : ''}`);
  }
  log.info('cli-runner', 'cli_done', { requestId: i.requestId, durationMs, lines: lines.length });
  return lines;
}
