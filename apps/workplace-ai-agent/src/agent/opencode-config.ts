// Task9: RunnerInput → opencode Config 빌더. opencode 는 별도 프로세스(opencode CLI)로 스폰되며
// createOpencode({config}) 가 OPENCODE_CONFIG_CONTENT 환경변수(JSON)로 config 를 그 프로세스에 주입한다
// (비밀 포함). 단 에이전트 프롬프트는 환경 변수 길이 한도 때문에 스폰 직전 파일로 빼고 `{file:}` 로 가리킨다
// (opencode-spawn.externalizeAgentPrompts, WP-1319).
// 실제 타입은 node_modules/@opencode-ai/sdk 의 gen/types.gen.d.ts 기준(Config/AgentConfig/McpLocalConfig).
import type { Config as OpencodeConfig, AgentConfig as OpencodeAgentConfig } from '@opencode-ai/sdk';

import { DEFAULT_API_BASE_URL, DEFAULT_PORT } from '../constants.js';
import { routerToolsFor } from '../mcp/tools.js';
import type { RunnerInput } from './agent-runner.js';
import type { OpencodeModelLimit, OpencodeModelSettings, OpencodeVision } from './opencode-vision.js';
import { loadSubagents, type SubagentDefinition } from './subagent-loader.js';
import type { EffortLevel } from './thinking.js';
import { slimPermits } from '../mcp/recurring-permits.js';

// opencode 모델 표기 'providerId/modelId' 를 첫 '/' 기준으로 분해. 이 프로젝트의 opencode 모델
// 저장 규약(Task 1-3 DB 설계)은 항상 이 형식이므로, 없으면 설정 오류로 간주해 명확히 throw 한다.
export function splitOpencodeModel(model: string): { providerID: string; modelID: string } {
  const idx = model.indexOf('/');
  if (idx < 0) {
    throw new Error(`opencode 모델은 'providerId/modelId' 형식이어야 합니다(받은 값: ${model})`);
  }
  return { providerID: model.slice(0, idx), modelID: model.slice(idx + 1) };
}

// dev(tsx, src/*.ts 실행) 인지 build(dist/*.js 실행) 인지 판별. 이 모듈이 .ts 로 로드되면 dev,
// 컴파일된 .js 로 로드되면 build 로 간주 — import.meta.url 확장자 기반의 실용적 판별(기존 패턴 부재).
export function isDev(): boolean {
  return import.meta.url.endsWith('.ts');
}

// opencode 러너가 stdio MCP 자식 프로세스로 spawn 할 커맨드. dev 는 tsx 로 소스(.ts) 직접 실행,
// build 는 컴파일된 dist/mcp/stdio-entry.js 를 현재 node 실행파일로 실행.
export function resolveStdioEntryCmd(): string[] {
  if (isDev()) {
    // 이 파일: <root>/src/agent/opencode-config.ts → 형제 mcp/stdio-entry.ts
    const entry = new URL('../mcp/stdio-entry.ts', import.meta.url).pathname;
    return ['npx', 'tsx', entry];
  }
  // 빌드 산출물: dist/agent/opencode-config.js → dist/mcp/stdio-entry.js
  const entry = new URL('../mcp/stdio-entry.js', import.meta.url).pathname;
  return [process.execPath, entry];
}

// stdio MCP 자식 프로세스에 전달할 환경변수. stdio-entry.ts 의 parseConfigFromEnv 가 요구하는
// 키를 정확히 채운다(WORKPLACE_API_BASE_URL/INTERNAL_SERVICE_TOKEN/MCP_PROFILE/MCP_ON_BEHALF_OF/
// MCP_THREAD_BINDING/MCP_DELEGATION_CONTEXT/MCP_BRIDGE_URL/MCP_BRIDGE_RUN_ID).
// baseURL/internalToken 은 RunnerMcpConfig 에 없으므로(client 뒤에 캡슐화) 메인 프로세스 자신의
// 부트스트랩 env(index.ts 가 이미 필수 검증)를 그대로 재사용한다 — 자식도 같은 workplace-api 를 호출.
function buildMcpEnvironment(i: RunnerInput, runId: string, vision: OpencodeVision): Record<string, string> {
  const mcp = i.mcp;
  if (!mcp) return {};
  const env: Record<string, string> = {
    WORKPLACE_API_BASE_URL: process.env.WORKPLACE_API_BASE_URL ?? DEFAULT_API_BASE_URL,
    INTERNAL_SERVICE_TOKEN: process.env.INTERNAL_SERVICE_TOKEN ?? '',
    MCP_PROFILE: mcp.profile,
    MCP_ON_BEHALF_OF: String(mcp.onBehalfOfId),
    // WP-241: 미지원이 확실할 때만 0 — 도구 결과의 이미지를 안내 문구로 바꾼다(stdio-entry). 알 수 없으면 그대로 넘긴다.
    MCP_VISION: vision === false ? '0' : '1',
  };
  // WP-250: 페이지 보기(read_file pages)는 이미지를 볼 수 있다고 확인된 모델(vision === true)에만 연다 — 알 수 없음·미지원 모델에는
  // 쓸 수 없는 인자를 보이지 않는다.
  if (vision === true) env.MCP_IMAGE_TOOLS = '1';
  if (mcp.threadBinding) env.MCP_THREAD_BINDING = JSON.stringify(mcp.threadBinding);
  if (mcp.delegationContext) env.MCP_DELEGATION_CONTEXT = JSON.stringify(mcp.delegationContext);
  // WP-244: chat 도구의 실행 스레드 바인딩. env 는 스폰 시 고정되므로 chat 이 웜 풀 대상이 아님을 전제로 한다(opencode-runner.ts).
  if (mcp.chatThreadId != null) env.MCP_CHAT_THREAD_ID = String(mcp.chatThreadId);
  // WP-234: 메인 AI 채팅 세션 바인딩. env 는 스폰 시 고정되므로 homeSessionId 실행은 웜 풀에서 뺀다(opencode-runner.ts poolKeyFor).
  if (mcp.homeSessionId) env.MCP_HOME_SESSION_ID = mcp.homeSessionId;
  // WP-259: 요청자 테넌트 — 없으면 stdio MCP 의 api 호출이 X-On-Behalf-Of-Tenant 없이 나가 다중 멤버십 사용자는 fail-closed 된다.
  if (mcp.onBehalfOfTenantId != null) env.MCP_ON_BEHALF_OF_TENANT = String(mcp.onBehalfOfTenantId);
  // WP-1313: 테스트 이어 처리의 허락된 쓰기(JSON 배열). env 는 스폰 시 고정되지만 recurring-test 는 hostBridge 를 넘겨 웜 풀에서 빠진다.
  // WP-3602: opencode 는 설정 글의 {env:…}·{file:…} 를 치환해, 메일 본문 같은 인자가 실리면 설정 읽기가 깨질 수 있다 — 대조에 쓰는 것만 싣는다.
  if (mcp.recurringPermits?.length) env.MCP_RECURRING_PERMITS = JSON.stringify(slimPermits(mcp.recurringPermits));
  // WP-1816: 도구 신원이 AI 자신인 반복 실행만 add_issue_chat 을 싣는다 — 미설정이면 닫힘(사람 대행으로 본다).
  if (mcp.recurringSelfIdentity) env.MCP_RECURRING_SELF = '1';
  // hostBridge(propose/submit/unassign 콜백)가 필요하면 브리지 좌표를 심는다. 실제 등록(registerBridge)은 러너가 수행 — 이 함수는 순수 config 조립만 담당.
  // WP-1489: onTool 만으로는 심지 않는다 — opencode 경로의 onTool 은 러너가 세션 이벤트(도구 part)에서 직접 부르고 브리지(kind: proposal·
  // submit_response·unassign)를 타지 않는다. 러너는 hostBridge 가 있을 때만 registerBridge 하므로, onTool 만 넘긴 실행(메시징)에 좌표를 심으면
  // 등록되지 않은 runId 를 가리키는 브리지가 MCP 쪽에 생겨, 그 프로필이 언젠가 hostBridge 를 쓰면 콜백이 조용히 버려진다.
  if (mcp.hostBridge) {
    const port = process.env.PORT ?? String(DEFAULT_PORT);
    env.MCP_BRIDGE_URL = `http://localhost:${port}/internal/bridge`;
    env.MCP_BRIDGE_RUN_ID = runId;
  }
  return env;
}

// SubagentDefinition → opencode AgentConfig(mode:'subagent'). model 미지정 = primary 상속.
// tools 는 frontmatter allowlist 만 허용한다(#844). 예전엔 'workplace*' 전체를 열어 opencode 경로에서
// allowlist 가 무력했다 — Claude SDK 경로와 도구 경계를 일치시킨다. 빌트인(bash/edit 등)은 '*': false 로 차단.
// promptSuffix 는 primary 와 같은 조건부 규칙(WP-241 비전 미지원 안내)을 서브에이전트에도 붙일 때 쓴다.
export function toOpencodeSubagents(
  defs: Record<string, SubagentDefinition>,
  promptSuffix = '',
): Record<string, OpencodeAgentConfig> {
  const out: Record<string, OpencodeAgentConfig> = {};
  for (const [name, d] of Object.entries(defs)) {
    const cfg: OpencodeAgentConfig = {
      mode: 'subagent',
      description: d.description,
      prompt: d.prompt + promptSuffix,
      // frontmatter 도구명(mcp__workplace__X) → opencode 도구명(workplace_X, '<서버명>_<도구명>' 규칙).
      tools: { '*': false, ...Object.fromEntries(d.tools.map((t) => [t.replace(/^mcp__workplace__/, 'workplace_'), true])) },
    };
    if (typeof d.maxTurns === 'number') cfg.maxSteps = d.maxTurns;
    out[name] = cfg;
  }
  return out;
}

/**
 * opencode 위임 도구 이름(WP-1493). config(primary tools·task 권한), 러너(도구 줄 제외·허용 목록 가드), run-ai-chat(위임 진행 라벨)이 함께 쓴다.
 */
export const OPENCODE_DELEGATION_TOOL = 'task';

/** opencode 웹 검색 도구 이름(WP-3187). config(primary tools·permission)가 쓴다. */
export const OPENCODE_WEB_SEARCH_TOOL = 'websearch';

/**
 * 이 provider·환경에서 opencode 가 websearch 도구를 실제로 싣는지(WP-3187).
 *
 * opencode 1.19.5 packages/opencode/src/tool/registry.ts 의 webSearchEnabled(providerID, flags) 는
 * providerID 가 'opencode'·'opencode-go' 이거나 flags.exa·flags.parallel 이 참일 때만 true 다.
 * flags 는 packages/opencode/src/effect/runtime-flags.ts 가 bool("OPENCODE_ENABLE_EXA") / 옛 이름 bool("OPENCODE_EXPERIMENTAL_EXA"),
 * bool("OPENCODE_ENABLE_PARALLEL") / 옛 이름 bool("OPENCODE_EXPERIMENTAL_PARALLEL") 로 읽는다.
 * opencode 자식 프로세스는 ai-agent 의 process.env 를 상속하므로(opencode-spawn.ts) ai-agent 의 env 가 결정한다.
 * 호출부가 이 값으로 allowWebSearch 를 정해, 도구가 없는 모델에게 프롬프트 절만 싣는 일을 막는다.
 */
export function opencodeWebSearchAvailable(providerId: string, env: NodeJS.ProcessEnv = process.env): boolean {
  if (providerId === 'opencode' || providerId === 'opencode-go') return true;
  const on = (k: string): boolean => {
    const v = env[k]?.toLowerCase();
    return v === 'true' || v === '1';
  };
  return on('OPENCODE_ENABLE_EXA') || on('OPENCODE_EXPERIMENTAL_EXA') || on('OPENCODE_ENABLE_PARALLEL') || on('OPENCODE_EXPERIMENTAL_PARALLEL');
}

/**
 * 위임하는 라우터 primary 의 도구 — 위임 도구(task) + 라우터 도구(opencode 표기 workplace_<이름>).
 *
 * WP-1493: assistant 실행은 MCP 서버에 전 도구 union(~130)을 등록하는데, primary 가 'workplace*' 로 전부 받으면 도구 128개 상한 모델
 * (genia/gpt-6-luna 등)이 "array too long ... maximum length 128" 로 거절했다. Claude 경로처럼 라우터 도구만 싣고 쓰기는 서브에이전트가 한다.
 * opencode 1.19.5 실측: '*': false 뒤에 task: true 를 이름으로 적으면 위임 도구가 다시 켜지고, 서브에이전트는 primary 가 끈 workplace
 * 도구도 자기 tools 대로 쓴다(primary {"*":false,"task":true,"workplace_list_issues":true} + subagent {"*":false,"workplace_update_issue":true}
 * → 서브에이전트가 update_issue 호출 성공).
 */
function routerPrimaryTools(names: readonly string[]): Record<string, boolean> {
  return { [OPENCODE_DELEGATION_TOOL]: true, ...Object.fromEntries(names.map((n) => [`workplace_${n}`, true])) };
}

/**
 * task 권한 허용 목록 — 우리 서브에이전트 이름만 allow, 나머지는 deny(뒤 규칙이 이긴다 — 1.19.5 `debug agent` 의 규칙 순서로 확인).
 * opencode v1 SDK 타입의 permission 에는 task 가 없지만 서버는 받는다(1.19.5 실측) — 그래서 반환 타입을 넓게 둔다.
 */
function taskAllowlist(subagents: Record<string, OpencodeAgentConfig>): Record<string, 'allow' | 'deny'> {
  return { '*': 'deny', ...Object.fromEntries(Object.keys(subagents).map((n) => [n, 'allow' as const])) };
}

/**
 * 에이전트 tools 맵이 모델에 싣는 도구 수 — 실행 로그(opencode_tool_count)로 도구 상한 회귀를 바로 보이게 한다(WP-1493).
 * 이름으로 연 도구만 정확히 센다. 'workplace*' 같은 와일드카드는 실제 수를 MCP 서버가 정하므로 1로 세고 wildcard 로 표시한다.
 */
export function opencodeToolCount(tools: Record<string, boolean> | undefined): { count: number; wildcard: boolean } {
  const enabled = Object.entries(tools ?? {}).filter(([k, v]) => v === true && k !== '*');
  return { count: enabled.length, wildcard: enabled.some(([k]) => k.includes('*')) };
}

// WP-241: 비전 지원이 확인되지 않은 모델(미지원·알 수 없음)의 시스템 프롬프트에 덧붙이는 규칙. 이미지를 못 보면
// 모델이 "다시 첨부해 달라"고 되묻는데(실측), 재업로드로는 해결되지 않으므로 모델 전환을 안내하게 한다.
export const NO_VISION_PROMPT_RULE = `

## 이미지 입력
현재 모델은 이미지를 보지 못할 수 있습니다. 도구 결과의 이미지를 볼 수 없거나 이미지 대신 안내 문구가 오면 사용자에게 파일을 다시 올려 달라고 요청하지 말고, 이미지 내용을 보려면 비서 설정에서 비전(이미지) 지원 모델로 전환해야 한다고 안내하세요. 파일 이름 등 텍스트로 알 수 있는 정보는 그대로 활용하세요.`;

// opencode 모델 엔트리 — 비전 모델은 이미지 입력을 선언해야 opencode 가 이미지를 버리지 않는다(WP-233 실측).
// 미지원·알 수 없음은 비워 opencode 자체 판단(custom=텍스트 전용, models.dev 등록 모델=자체 capability)에 맡긴다.
// WP-250: limit(provider /models 가 알려 준 컨텍스트 한도)이 있으면 함께 선언한다 — opencode 는 limit 이 없는 custom 모델을 한도 0 으로 보고
// 미리 압축하지 않는다(opencode-vision.limitFrom 참고). 없으면 비워 opencode 판단(models.dev 등록 모델은 자체 한도)에 맡긴다.
// WP-1322: 생각의 깊이(variant)를 고른 실행은 reasoning: true 를 선언한다 — opencode 는 custom provider 모델을 reasoning 으로 선언해야만
// variant(low/medium/high 등)를 만든다(1.19.5 실측, 모델 id 로 판단). 고르지 않았으면 선언하지 않아 지금과 같다.
function modelEntry(vision: OpencodeVision, limit: OpencodeModelLimit, variant?: EffortLevel) {
  return {
    ...(vision === true ? { modalities: { input: ['text' as const, 'image' as const], output: ['text' as const] } } : {}),
    ...(limit ? { limit } : {}),
    ...(variant ? { reasoning: true } : {}),
  };
}

/**
 * 도구가 없는 실행(단발 분석)의 단계 상한(WP-2109).
 * 1 이면 첫 단계가 곧 마지막 단계라 opencode 가 「MAXIMUM STEPS REACHED — text only」 지시를 붙여 JSON 대신 안내문이 나온다.
 * 2 면 첫 단계는 평소대로 돌고, 모델이 없는 도구를 부르는 등 이상하게 이어져도 둘째 단계에서 끝난다(시간 제한까지 돌지 않게).
 */
const NO_TOOL_MAX_STEPS = 2;

// RunnerInput → opencode Config. i.credential 은 반드시 opencode credential 이어야 한다
// (호출부는 OpencodeRunner 뿐이지만, credential 오분기를 조기에 잡기 위해 방어적으로 재확인).
// opts 는 opencode-vision.resolveOpencodeModelSettings 결과 — 비전(vision)과 모델 한도(limit, WP-250). 러너가 판단해 넘긴다.
export function buildOpencodeConfig(
  i: RunnerInput,
  runId: string,
  stdioEntryCmd: string[],
  opts: OpencodeModelSettings,
): OpencodeConfig {
  if (i.credential.provider !== 'opencode') {
    throw new Error('buildOpencodeConfig 는 opencode credential 만 지원합니다');
  }
  const { payload } = i.credential;
  const { providerID, modelID } = splitOpencodeModel(i.model);
  const promptSuffix = opts.vision === true ? '' : NO_VISION_PROMPT_RULE;
  const subagents = i.allowSubagents ? toOpencodeSubagents(loadSubagents(), promptSuffix + (i.subagentPromptSuffix ?? '')) : undefined;
  // WP-1493: 위임하는 실행에서만 라우터 도구로 좁힌다(지금은 assistant 만 — routerToolsFor). 위임이 없으면 쓰기를 맡길 곳이 없어 종전처럼 연다.
  const routerTools = subagents ? routerToolsFor(i.mcp?.profile) : undefined;

  // WP-2109: 닿을 수 있는 도구가 하나도 없는 실행(mcp·파일 읽기·위임 모두 없음 = 단발 분석)인지 판정한다.
  // opencode 는 step >= steps 인 마지막 단계에 「MAXIMUM STEPS REACHED — text only」 지시를 붙인다. maxSteps=1 이면 첫 단계부터
  // 그 지시 아래서 돌아 모델이 JSON 대신 안내문으로 답한다 — 도구가 없으면 상한을 NO_TOOL_MAX_STEPS 로 둔다.
  const hasTools = Boolean(i.mcp) || Boolean(i.allowFileRead) || Boolean(subagents);

  const config: OpencodeConfig = {
    provider: {
      [payload.providerId]: {
        npm: payload.npm ?? '@ai-sdk/openai-compatible',
        options: payload.options,
        models: { [modelID]: modelEntry(opts.vision, opts.limit, i.thinkingEffort) },
      },
    },
    agent: {
      primary: {
        mode: 'primary',
        prompt: i.systemPrompt + promptSuffix,
        // WP-2109: 도구가 있으면 maxTurns 를 그대로, 없으면 NO_TOOL_MAX_STEPS(첫 단계가 마지막 단계가 되지 않으면서 상한은 남긴다).
        maxSteps: hasTools ? i.maxTurns : NO_TOOL_MAX_STEPS,
        // MCP-only: opencode 빌트인 도구(bash/edit/write/read 등)는 전부 차단하고 workplace MCP
        // 도구만 허용. 이름은 stdio-entry 서버명 'workplace' 접두 네임스페이스와 일치.
        // 예외(WP-236): allowFileRead(이슈 챗 첨부)면 read 를 연다. 러너가 인스턴스 디렉터리를 실행 첨부 폴더로
        // 지정하므로 read 는 그 안만 닿고, 바깥은 external_directory 로 막는다.
        // WP-1493: 위임하는 라우터(assistant + allowSubagents)는 와일드카드 대신 라우터 도구 + 위임 도구(task)만 연다(routerPrimaryTools).
        // WP-2109: 도구가 없는 실행은 전부 끈다({ '*': false }) — 그래도 모델이 없는 도구를 부르면 둘째 단계(NO_TOOL_MAX_STEPS)에서 끝난다.
        tools: hasTools
          ? {
              '*': false,
              ...(routerTools ? routerPrimaryTools(routerTools) : { 'workplace*': true }),
              ...(i.allowFileRead ? { read: true } : {}),
              // WP-3187: 웹 검색을 허용한 라우터만 websearch 를 연다(서브에이전트 tools 는 그대로라 싣지 않는다).
              ...(i.allowWebSearch ? { [OPENCODE_WEB_SEARCH_TOOL]: true } : {}),
            }
          : { '*': false },
        permission: {
          edit: 'deny',
          bash: 'deny',
          webfetch: 'deny',
          // WP-3187: websearch 권한 — 허용한 실행만 allow, 나머지는 deny. v1 SDK permission 타입에 websearch 가 없을 수 있어(task 권한처럼)
          // 서버는 받는 넓은 타입으로 넣는다. webfetch 는 사내 주소 차단 수단이 없어 늘 deny.
          ...{ [OPENCODE_WEB_SEARCH_TOOL]: i.allowWebSearch ? ('allow' as const) : ('deny' as const) },
          ...(i.allowFileRead ? { external_directory: 'deny' as const } : {}),
          // WP-1493: 위임은 우리 서브에이전트로만 — 나머지 이름은 막는다(아래 내장 서브에이전트 끄기와 이중 방어).
          ...(subagents && routerTools ? { [OPENCODE_DELEGATION_TOOL]: taskAllowlist(subagents) } : {}),
        },
      },
      // WP-55: 서브에이전트에는 비전 규칙 뒤에 요청별 메모리 블록을 붙인다(primary 는 블록이 사용자 메시지에 있다).
      ...(subagents ?? {}),
      // WP-1493: opencode 내장 서브에이전트(general·explore)를 끈다. 1.19.5 실측(`opencode debug agent general`): general 은
      // bash·edit·write·webfetch 와 모든 MCP 도구가 열려 있어, 라우터가 그쪽으로 위임하면 도구 경계를 우회하고 서버 셸까지 닿는다
      // (Claude 경로가 general-purpose 를 막는 것과 같은 이유). disable 하면 `opencode agent list` 에서 사라진다(실측).
      ...(subagents && routerTools ? { general: { disable: true }, explore: { disable: true } } : {}),
    },
    mcp: i.mcp
      ? {
          workplace: {
            type: 'local',
            command: stdioEntryCmd,
            environment: buildMcpEnvironment(i, runId, opts.vision),
          },
        }
      : {},
  };
  // 진단용 옵트인 — WORKPLACE_OPENCODE_DEBUG=1 이면 opencode CLI 를 --log-level=debug 로 띄워
  // ~/.local/share/opencode/log/opencode.log 에 상세 로그를 남긴다(콘솔에는 요약 메시지만 나가므로
  // "Unexpected error" 류의 opencode 자체 크래시를 조사할 때 유용). 기본은 off(로그 폭증 방지).
  if (process.env.WORKPLACE_OPENCODE_DEBUG === '1') {
    config.logLevel = 'DEBUG';
  }
  // providerID 는 splitOpencodeModel 검증용으로만 쓰이고(모델 registration 은 payload.providerId
  // 기준 — 둘이 다르면 opencode 가 provider 미스매치로 실패하므로 방어적으로 확인).
  if (providerID !== payload.providerId) {
    throw new Error(
      `opencode 모델의 providerID(${providerID}) 가 credential.payload.providerId(${payload.providerId}) 와 다릅니다`,
    );
  }
  return config;
}
