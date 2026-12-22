// Agent SDK query() 러너 — cli-runner 의 SDK 대체(#462). 파서 계약(onLine(line:string)) 보존을 위해
// 각 SDKMessage 를 JSON.stringify 로 다시 문자열화해 흘린다(CLI stream-json = 직렬화된 SDKMessage).
import os from 'node:os';
import type { AgentDefinition, EffortLevel, McpServerConfig, Options } from '@anthropic-ai/claude-agent-sdk';
import { query } from '@anthropic-ai/claude-agent-sdk';
import { log } from '../logger.js';
import { computeToolPolicy } from './tool-allowlist.js';
import {
  checkWebFetchUrl,
  extractUrls,
  normalizeUrl,
  redirectTargetUrl,
  searchResultUrls,
  WEB_FETCH_BLOCKED_REASON,
  WEB_FETCH_PORT_REASON,
  WEB_FETCH_UNSEEN_REASON,
  type WebUrl,
  type WebUrlKind,
} from './web-fetch-guard.js';
import { RunnerLimitError } from './runner-limit.js';
import { safeWorkspaceId } from './anthropic-key.js';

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

// WP-3187: WebFetch 훅 — 두 가지를 막는다.
// ① 사내 주소: 모델이 적은 URL 이 사설 IP·메타데이터·Works 자신이면 거절한다.
// ② 이 실행에서 나오지 않은 주소: 프롬프트 주입(검색 결과·페이지 글)으로 업무 자료를 공개 URL 쿼리에 실어 내보내는 것을 막는다.
//    시드(seedText — 요청·이전 대화의 사용자 줄, seedUrls — 서버가 저장해 보낸 주소. AI 답 글은 넣지 않는다)와 WebSearch 결과 주소(results 의 url 필드만 —
//    스니펫 글 속 주소는 아니다)만 실행별 Set 에 모아 그 주소만 읽게 한다. WebFetch 결과는 페이지 글(공격자가 쓸 수 있다)이라 모으지 않고,
//    정확한 리다이렉트 안내(3xx·원래 주소 일치)일 때만 그 목적지 주소 하나를 모은다 — 다른 호스트로 옮긴 페이지를 이어서 읽게
//    (사내 주소 판정은 그대로 받는다). 리뷰 후속: 문자열 통째 긁기는 페이지·스니펫 글로 우회됐다.
// Claude 는 permissionMode 가 bypassPermissions 라 canUseTool 이 불리지 않으므로 훅으로 막는다.
// 로그에는 호스트만 남기고 전체 URL(쿼리·사용자 정보 포함 가능)은 남기지 않는다.
export function webFetchGuardHooks(
  seedText: string,
  check: typeof checkWebFetchUrl = checkWebFetchUrl,
  onUrl?: (u: WebUrl) => void,
  seedUrls?: string[],
): Options['hooks'] {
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
  // 도구 결과에서 extract 가 고른 주소만 Set 에 더한다 — WebSearch 는 검색 결과 주소 필드만, WebFetch 는 리다이렉트 목적지 하나만
  // (일반 페이지 글의 링크는 공격자가 고를 수 있다).
  type PostInput = { tool_response?: unknown; tool_input?: { url?: unknown } };
  // WP-3238: 모은 주소는 종류와 함께 onUrl 로도 내보낸다. fetched 는 PreToolUse 를 통과해 실제로 끝난 WebFetch(PostToolUse)의 요청 주소뿐이다
  // — 거절된 호출은 PostToolUse 가 오지 않으므로 실리지 않는다. 주소는 정규화한 형태(실패하면 원문).
  const collect = (extract: (i: PostInput) => [WebUrlKind, string | null][]) => async (input: unknown) => {
    for (const [kind, u] of extract(input as PostInput)) {
      if (!u) continue;
      seen.add(u);
      onUrl?.({ url: u, kind });
    }
    return {};
  };
  // fetched 도 search·redirect 와 같이 정규화해 내보낸다 — 공백 등이 낀 원문이 다음 시드의 extractUrls 에서 끊기지 않게. 정규화 실패 시 원문.
  const fetchedUrl = (i: PostInput): string | null => {
    const u = i.tool_input?.url;
    return typeof u === 'string' ? (normalizeUrl(u) ?? u) : null;
  };
  return {
    PreToolUse: [
      {
        matcher: 'WebFetch',
        timeout: 10,
        onFailure: 'block',
        hooks: [
          async (input) => {
            const url = (input as { tool_input?: { url?: unknown } }).tool_input?.url;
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
            return {};
          },
        ],
      },
    ],
    PostToolUse: [
      { matcher: 'WebSearch', timeout: 10, hooks: [collect((i) => searchResultUrls(i.tool_response).map((u): [WebUrlKind, string | null] => ['search', u]))] },
      {
        matcher: 'WebFetch',
        timeout: 10,
        // 한 훅에서 읽은 주소(fetched)와 리다이렉트 목적지(redirect)를 함께 처리한다.
        hooks: [collect((i) => [['redirect', redirectTargetUrl(i.tool_response, i.tool_input?.url)], ['fetched', fetchedUrl(i)]])],
      },
    ],
  };
}

// CLI 플래그 → query Options. 스파이크 1급 규칙 4종(allowedTools 화이트리스트/hermetic 3종/토큰 주입)을 고정.
export function buildSdkOptions(i: SdkRunInput): Options {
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
  if (i.allowWebSearch) options.hooks = webFetchGuardHooks(i.webFetchSeed ?? '', checkWebFetchUrl, i.onWebUrl, i.webFetchSeedUrls);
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
  return options;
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
  const q = query({ prompt: i.userMessage, options: buildSdkOptions(i) });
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
  const q = query({ prompt: i.userMessage, options: buildSdkOptions(i) });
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
