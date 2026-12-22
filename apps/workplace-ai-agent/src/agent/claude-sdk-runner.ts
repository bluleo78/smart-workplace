// Claude Agent SDK 러너 — AgentRunner 계약을 기존 sdk-runner.ts(runSdkStream/runSdkCollect) 로 구현한다.
// 내부 SDKMessage(JSON 라인)는 mapSdkMessage(Task 4)로 provider-neutral RunnerEvent 로 변환해 흘린다.
import type { AgentDefinition, McpServerConfig } from '@anthropic-ai/claude-agent-sdk';
import type { AgentRunner, ProviderCredential, RunnerInput, RunnerStreamHandle } from './agent-runner.js';
import type { SdkRunInput } from './sdk-runner.js';
import { runSdkCollect, runSdkStream } from './sdk-runner.js';
import { buildInProcessWorkplaceMcpServer } from './sdk-mcp-server.js';
import { loadSubagents, ROUTER_AGENT_NAME, toAgentDefinitions, toRouterAgentDefinition } from './subagent-loader.js';
import { routerToolsFor } from '../mcp/tools.js';
import { mapSdkMessage, type RunnerEvent } from './runner-events.js';

// credential 이 anthropic 이 아니면 이 러너를 쓸 수 없음(팩토리가 보장하지만 방어적으로 재확인).
// WP-1496: 토큰과 함께 워크스페이스 ID(선택, 없으면 null)도 꺼낸다.
function requireAnthropicCredential(credential: ProviderCredential): { token: string; workspaceId: string | null } {
  if (credential.provider !== 'anthropic') {
    throw new Error('ClaudeSdkRunner 는 anthropic credential 만 지원합니다');
  }
  return { token: credential.token, workspaceId: credential.workspaceId ?? null };
}

// RunnerInput → SdkRunInput. mcp/서브에이전트는 지정된 경우에만 러너 내부에서 구성한다
// (기존 buildInProcessWorkplaceMcpServer/loadSubagents+toAgentDefinitions 재사용 — 로직 중복 없음).
function toSdkRunInput(i: RunnerInput): SdkRunInput {
  // WP-3188: MCP 어댑터와 내장 웹 도구 훅이 한 seq 공급을 나눠 쓴다 — 도구 줄 번호가 실행 안에서 겹치지 않게.
  let toolSeq = 0;
  const nextSeq = () => (toolSeq += 1);
  let mcpServers: Record<string, McpServerConfig> | undefined;
  if (i.mcp) {
    const workplace = buildInProcessWorkplaceMcpServer({
      client: i.mcp.client,
      onBehalfOfId: i.mcp.onBehalfOfId,
      profile: i.mcp.profile,
      threadBinding: i.mcp.threadBinding,
      delegationContext: i.mcp.delegationContext,
      hostBridge: i.mcp.hostBridge,
      onTool: i.mcp.onTool,
      nextSeq,
      chatThreadId: i.mcp.chatThreadId,
      homeSessionId: i.mcp.homeSessionId, // WP-234: 메인 AI 채팅 세션 바인딩
      recurringPermits: i.mcp.recurringPermits, // WP-1313: 테스트 이어 처리의 허락된 쓰기
      recurringSelfIdentity: i.mcp.recurringSelfIdentity, // WP-1816: AI 자신 신원일 때만 add_issue_chat
    });
    mcpServers = { workplace };
  }

  let agents: Record<string, AgentDefinition> | undefined;
  let mainAgent: string | undefined;
  if (i.allowSubagents) {
    const subagents = loadSubagents();
    // WP-55: 요청별 사용자 메모리 블록을 서브에이전트 prompt 끝에(라우터 정의는 systemPrompt 그대로 — 블록은 사용자 메시지에 있다).
    agents = toAgentDefinitions(subagents, i.subagentPromptSuffix);
    // WP-351: 라우터 도구가 정해진 프로필(assistant)이면 메인 스레드를 라우터 에이전트로 돌려 라우터가 싣는 도구를 좁힌다.
    // MCP 서버는 전 도구 그대로라 서브에이전트는 자기 도구를 계속 쓴다.
    const routerTools = routerToolsFor(i.mcp?.profile);
    if (routerTools) {
      agents[ROUTER_AGENT_NAME] = toRouterAgentDefinition(routerTools, {
        prompt: i.systemPrompt,
        model: i.model,
        subagents: Object.keys(subagents), // 우리 서브에이전트만 위임 대상(내장 에이전트 제외)
        allowFileRead: i.allowFileRead,
        allowWebSearch: i.allowWebSearch, // WP-3187
      });
      mainAgent = ROUTER_AGENT_NAME;
    }
  }

  const { token, workspaceId } = requireAnthropicCredential(i.credential);
  return {
    userMessage: i.userMessage,
    systemPrompt: i.systemPrompt,
    model: i.model,
    maxTurns: i.maxTurns,
    token,
    workspaceId,
    agentId: i.agentId,
    userId: i.userId,
    timeoutMs: i.timeoutMs,
    logTag: i.logTag,
    requestId: i.requestId,
    includePartialMessages: i.includePartialMessages,
    allowFileRead: i.allowFileRead,
    allowSubagents: i.allowSubagents,
    allowWebSearch: i.allowWebSearch, // WP-3187
    webFetchSeed: i.webFetchSeed, // WP-3187: WebFetch 가 읽어도 되는 주소의 시드
    webFetchSeedUrls: i.webFetchSeedUrls, // WP-3238: 저장된 웹 주소를 가드 허용 집합에 바로
    onWebUrl: i.onWebUrl, // WP-3238
    webToolLog: i.mcp?.onTool ? { onTool: i.mcp.onTool, nextSeq } : undefined, // WP-3188: 웹 도구 단계 줄
    cwd: i.cwd,
    mcpServers,
    agents,
    mainAgent,
    // WP-1322: 내부 고정 effort(추천 질문 'low' 등)가 우선, 없으면 사용자가 고른 생각의 깊이.
    effort: i.effort ?? i.thinkingEffort,
  };
}

export class ClaudeSdkRunner implements AgentRunner {
  // 스트리밍: 기존 runSdkStream 의 onLine(문자열) 을 JSON.parse → mapSdkMessage 로 변환해 onEvent 에 흘린다.
  stream(i: RunnerInput, onEvent: (e: RunnerEvent) => void): RunnerStreamHandle {
    // WP-1407: 같은 API 메시지의 model_step 을 한 번만 내도록 실행마다 본 메시지 id 를 모은다.
    const seen = new Set<string>();
    const handle = runSdkStream(toSdkRunInput(i), (line) => {
      let parsed: unknown;
      try {
        parsed = JSON.parse(line);
      } catch {
        return; // 비JSON 라인 무시(기존 파서들과 동일 관용)
      }
      for (const ev of mapSdkMessage(parsed, seen)) onEvent(ev);
    });
    return { done: handle.done, kill: handle.kill };
  }

  // collect: runSdkCollect 가 모은 문자열 라인을 전부 mapSdkMessage 로 변환해 RunnerEvent[] 로 반환.
  async collect(i: RunnerInput): Promise<RunnerEvent[]> {
    const lines = await runSdkCollect(toSdkRunInput(i));
    const events: RunnerEvent[] = [];
    const seen = new Set<string>(); // WP-1407: API 메시지당 model_step 한 번
    for (const line of lines) {
      let parsed: unknown;
      try {
        parsed = JSON.parse(line);
      } catch {
        continue;
      }
      events.push(...mapSdkMessage(parsed, seen));
    }
    return events;
  }
}
