import { describe, expect, it, vi, beforeEach } from 'vitest';

// sdk-runner.ts(runSdkStream/runSdkCollect)를 모킹해 ClaudeSdkRunner 가 이를 올바른 인자로
// 호출하고, 반환/전달되는 라인을 mapSdkMessage 로 RunnerEvent 변환하는지만 검증한다.
vi.mock('./sdk-runner.js', () => ({
  runSdkStream: vi.fn(),
  runSdkCollect: vi.fn(),
}));
const MCP_SENTINEL = { __sentinel: 'workplace-mcp' };
vi.mock('./sdk-mcp-server.js', () => ({
  buildInProcessWorkplaceMcpServer: vi.fn(() => MCP_SENTINEL),
}));
// WP-351: 라우터 정의(ROUTER_AGENT_NAME·toRouterAgentDefinition)는 실제 구현을 쓴다.
vi.mock('./subagent-loader.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./subagent-loader.js')>()),
  loadSubagents: vi.fn(() => ({ 'issue-agent': { description: 'd', tools: [], prompt: 'p' } })),
  toAgentDefinitions: vi.fn((defs: Record<string, unknown>) => ({
    ...Object.fromEntries(Object.keys(defs).map((k) => [k, { __agentDef: k }])),
  })),
}));

import { ClaudeSdkRunner } from './claude-sdk-runner.js';
import { runSdkCollect, runSdkStream } from './sdk-runner.js';
import { buildInProcessWorkplaceMcpServer } from './sdk-mcp-server.js';
import { loadSubagents, ROUTER_AGENT_NAME, toAgentDefinitions } from './subagent-loader.js';
import { ASSISTANT_ROUTER_TOOLS } from '../mcp/tools.js';
import type { RunnerInput } from './agent-runner.js';
import type { WorkplaceApiClient } from '../clients/workplace-api.js';

function baseInput(over: Partial<RunnerInput> = {}): RunnerInput {
  return {
    userMessage: 'hello',
    systemPrompt: 'sys',
    model: 'claude-sonnet-4-6',
    maxTurns: 8,
    credential: { provider: 'anthropic', token: 'tok-abc', model: null },
    agentId: 7,
    timeoutMs: 60_000,
    logTag: 'test:7',
    ...over,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe('ClaudeSdkRunner.collect', () => {
  it('effort 를 SdkRunInput 으로 넘긴다 (WP-139)', async () => {
    vi.mocked(runSdkCollect).mockResolvedValue([]);
    await new ClaudeSdkRunner().collect(baseInput({ effort: 'low' }));
    expect(vi.mocked(runSdkCollect).mock.calls[0][0].effort).toBe('low');
  });
  // WP-1322: 사용자가 고른 깊이(thinkingEffort)는 내부 고정 effort 가 없을 때만 SDK effort 로 간다.
  it('effort 가 없으면 thinkingEffort 를, 둘 다 있으면 effort 를 넘긴다 (WP-1322)', async () => {
    vi.mocked(runSdkCollect).mockResolvedValue([]);
    await new ClaudeSdkRunner().collect(baseInput({ thinkingEffort: 'max' }));
    await new ClaudeSdkRunner().collect(baseInput({ effort: 'low', thinkingEffort: 'max' }));
    expect(vi.mocked(runSdkCollect).mock.calls.map((c) => c[0].effort)).toEqual(['max', 'low']);
  });
  it('runSdkCollect 라인을 mapSdkMessage 로 변환한 RunnerEvent[] 반환', async () => {
    vi.mocked(runSdkCollect).mockResolvedValue([
      JSON.stringify({ type: 'assistant', message: { content: [{ type: 'text', text: '중간' }] } }),
      JSON.stringify({ type: 'result', subtype: 'success', result: '최종' }),
    ]);
    const runner = new ClaudeSdkRunner();
    const events = await runner.collect(baseInput());
    expect(events).toEqual([
      // WP-1407: assistant 메시지마다 모델 호출 단계(model_step)가 앞선다.
      { type: 'model_step', startedAt: null, endedAt: null, inputTokens: null, outputTokens: null, parentToolUseId: null },
      { type: 'assistant_text', text: '중간' },
      { type: 'result', ok: true, text: '최종', usage: null },
    ]);
  });

  it('token·agentId·model·maxTurns 를 SdkRunInput 으로 위임', async () => {
    vi.mocked(runSdkCollect).mockResolvedValue([]);
    const runner = new ClaudeSdkRunner();
    await runner.collect(baseInput({ agentId: 42 }));
    const arg = vi.mocked(runSdkCollect).mock.calls[0][0];
    expect(arg.token).toBe('tok-abc');
    expect(arg.agentId).toBe(42);
    expect(arg.model).toBe('claude-sonnet-4-6');
    expect(arg.maxTurns).toBe(8);
  });

  // WP-1496: 사용자 API 키의 워크스페이스 ID 를 실행 입력으로 넘겨 헤더를 싣게 한다.
  it('credential.workspaceId 를 SdkRunInput.workspaceId 로 넘긴다', async () => {
    vi.mocked(runSdkCollect).mockResolvedValue([]);
    const runner = new ClaudeSdkRunner();
    await runner.collect(
      baseInput({ credential: { provider: 'anthropic', token: 'sk-ant-usr01-x', model: null, workspaceId: 'wrkspc_1' } }),
    );
    const arg = vi.mocked(runSdkCollect).mock.calls[0][0];
    expect(arg.token).toBe('sk-ant-usr01-x');
    expect(arg.workspaceId).toBe('wrkspc_1');
  });

  it('credential.workspaceId 가 없으면 SdkRunInput.workspaceId 는 null', async () => {
    vi.mocked(runSdkCollect).mockResolvedValue([]);
    const runner = new ClaudeSdkRunner();
    await runner.collect(baseInput());
    expect(vi.mocked(runSdkCollect).mock.calls[0][0].workspaceId).toBeNull();
  });

  it('비JSON 라인은 무시', async () => {
    vi.mocked(runSdkCollect).mockResolvedValue(['not-json{{', JSON.stringify({ type: 'result', subtype: 'success', result: 'ok' })]);
    const runner = new ClaudeSdkRunner();
    const events = await runner.collect(baseInput());
    expect(events).toEqual([{ type: 'result', ok: true, text: 'ok', usage: null }]);
  });

  it('opencode credential 전달 시 throw', async () => {
    const runner = new ClaudeSdkRunner();
    await expect(
      runner.collect(baseInput({ credential: { provider: 'opencode', payload: { providerId: 'x', options: {} }, model: null } })),
    ).rejects.toThrow();
  });

  it('mcp 지정 시 buildInProcessWorkplaceMcpServer 호출 인자 검증 + mcpServers.workplace 주입', async () => {
    vi.mocked(runSdkCollect).mockResolvedValue([]);
    const client = { getOAuthToken: vi.fn() } as unknown as WorkplaceApiClient;
    const runner = new ClaudeSdkRunner();
    await runner.collect(
      baseInput({
        mcp: {
          client,
          profile: 'issue',
          onBehalfOfId: 201,
          threadBinding: { channelId: 1, parentMessageId: 2 },
        },
      }),
    );
    expect(buildInProcessWorkplaceMcpServer).toHaveBeenCalledWith(
      expect.objectContaining({ client, onBehalfOfId: 201, profile: 'issue', threadBinding: { channelId: 1, parentMessageId: 2 } }),
    );
    const arg = vi.mocked(runSdkCollect).mock.calls[0][0];
    expect(arg.mcpServers?.workplace).toBe(MCP_SENTINEL);
  });

  // WP-244: chat 프로필 실행 스레드 바인딩이 인-프로세스 MCP 서버로 전달된다.
  it('mcp.chatThreadId → buildInProcessWorkplaceMcpServer 에 전달', async () => {
    vi.mocked(runSdkCollect).mockResolvedValue([]);
    const client = { getOAuthToken: vi.fn() } as unknown as WorkplaceApiClient;
    await new ClaudeSdkRunner().collect(
      baseInput({ mcp: { client, profile: 'chat', onBehalfOfId: 9, chatThreadId: 17 } }),
    );
    expect(buildInProcessWorkplaceMcpServer).toHaveBeenCalledWith(
      expect.objectContaining({ profile: 'chat', chatThreadId: 17 }),
    );
  });

  // WP-234: 메인 AI 채팅 세션 바인딩이 인-프로세스 MCP 서버로 전달된다(toSdkRunInput 은 필드를 하나씩 복사하므로 누락 위험).
  it('mcp.homeSessionId → buildInProcessWorkplaceMcpServer 에 전달', async () => {
    vi.mocked(runSdkCollect).mockResolvedValue([]);
    const client = { getOAuthToken: vi.fn() } as unknown as WorkplaceApiClient;
    await new ClaudeSdkRunner().collect(
      baseInput({ mcp: { client, profile: 'assistant', onBehalfOfId: 9, homeSessionId: '3f1c2a4e-8b7d-4c1e-9f2a-6d5b4c3a2e1f' } }),
    );
    expect(buildInProcessWorkplaceMcpServer).toHaveBeenCalledWith(
      expect.objectContaining({ profile: 'assistant', homeSessionId: '3f1c2a4e-8b7d-4c1e-9f2a-6d5b4c3a2e1f' }),
    );
  });

  it('mcp 미지정 시 mcpServers 미전달', async () => {
    vi.mocked(runSdkCollect).mockResolvedValue([]);
    const runner = new ClaudeSdkRunner();
    await runner.collect(baseInput());
    expect(buildInProcessWorkplaceMcpServer).not.toHaveBeenCalled();
    const arg = vi.mocked(runSdkCollect).mock.calls[0][0];
    expect(arg.mcpServers).toBeUndefined();
  });

  it('allowSubagents=true 시 loadSubagents/toAgentDefinitions 로 agents 구성', async () => {
    vi.mocked(runSdkCollect).mockResolvedValue([]);
    const runner = new ClaudeSdkRunner();
    await runner.collect(baseInput({ allowSubagents: true }));
    expect(loadSubagents).toHaveBeenCalled();
    expect(toAgentDefinitions).toHaveBeenCalled();
    const arg = vi.mocked(runSdkCollect).mock.calls[0][0];
    expect(arg.agents).toEqual({ 'issue-agent': { __agentDef: 'issue-agent' } });
  });

  it('WP-55: subagentPromptSuffix 를 toAgentDefinitions 로 넘긴다(라우터 정의에는 붙이지 않는다)', async () => {
    vi.mocked(runSdkCollect).mockResolvedValue([]);
    const client = { getOAuthToken: vi.fn() } as unknown as WorkplaceApiClient;
    await new ClaudeSdkRunner().collect(
      baseInput({ allowSubagents: true, subagentPromptSuffix: '\n\n## 사용자 메모리', mcp: { client, profile: 'assistant', onBehalfOfId: 1 } }),
    );
    expect(toAgentDefinitions).toHaveBeenCalledWith(expect.anything(), '\n\n## 사용자 메모리');
    const agents = vi.mocked(runSdkCollect).mock.calls[0][0].agents!;
    expect((agents[ROUTER_AGENT_NAME] as { prompt: string }).prompt).toBe('sys');
  });

  // WP-351: assistant 위임 실행은 메인 스레드를 라우터 에이전트로 돌린다 — 라우터 도구 + Agent 만 싣고, 서브에이전트 정의는 그대로.
  it('assistant + allowSubagents 면 라우터 메인 스레드 에이전트를 agents 에 더하고 mainAgent 로 지정', async () => {
    vi.mocked(runSdkCollect).mockResolvedValue([]);
    const client = { getOAuthToken: vi.fn() } as unknown as WorkplaceApiClient;
    await new ClaudeSdkRunner().collect(
      baseInput({ allowSubagents: true, mcp: { client, profile: 'assistant', onBehalfOfId: 9 } }),
    );
    const arg = vi.mocked(runSdkCollect).mock.calls[0][0];
    expect(arg.mainAgent).toBe(ROUTER_AGENT_NAME);
    expect(arg.agents?.['issue-agent']).toEqual({ __agentDef: 'issue-agent' });
    expect(arg.agents?.[ROUTER_AGENT_NAME]).toEqual({
      description: expect.any(String),
      prompt: 'sys',
      model: 'claude-sonnet-4-6',
      tools: [...ASSISTANT_ROUTER_TOOLS.map((n) => `mcp__workplace__${n}`), 'Agent(issue-agent)'],
    });
  });

  it('assistant 가 아니거나 위임하지 않으면 라우터 에이전트·mainAgent 없음', async () => {
    vi.mocked(runSdkCollect).mockResolvedValue([]);
    const client = { getOAuthToken: vi.fn() } as unknown as WorkplaceApiClient;
    await new ClaudeSdkRunner().collect(
      baseInput({ allowSubagents: true, mcp: { client, profile: 'messaging', onBehalfOfId: 9 } }),
    );
    await new ClaudeSdkRunner().collect(baseInput({ mcp: { client, profile: 'assistant', onBehalfOfId: 9 } }));
    for (const [arg] of vi.mocked(runSdkCollect).mock.calls) {
      expect(arg.mainAgent).toBeUndefined();
      expect(arg.agents?.[ROUTER_AGENT_NAME]).toBeUndefined();
    }
  });

  it('allowSubagents 미지정 시 agents 미전달', async () => {
    vi.mocked(runSdkCollect).mockResolvedValue([]);
    const runner = new ClaudeSdkRunner();
    await runner.collect(baseInput());
    expect(loadSubagents).not.toHaveBeenCalled();
    const arg = vi.mocked(runSdkCollect).mock.calls[0][0];
    expect(arg.agents).toBeUndefined();
  });
});

describe('ClaudeSdkRunner.stream', () => {
  it('onLine 라인을 mapSdkMessage 로 변환해 onEvent 로 emit', () => {
    let onLine: ((line: string) => void) | undefined;
    vi.mocked(runSdkStream).mockImplementation((_i, cb) => {
      onLine = cb;
      return { done: Promise.resolve(), kill: vi.fn() };
    });
    const runner = new ClaudeSdkRunner();
    const events: unknown[] = [];
    runner.stream(baseInput(), (e) => events.push(e));
    expect(onLine).toBeDefined();
    onLine!(JSON.stringify({ type: 'stream_event', parent_tool_use_id: null, event: { type: 'content_block_delta', delta: { type: 'text_delta', text: 'ab' } } }));
    onLine!('garbage-not-json');
    expect(events).toEqual([{ type: 'text_delta', text: 'ab', parentToolUseId: null }]);
  });

  it('done/kill 을 그대로 위임', async () => {
    const kill = vi.fn();
    vi.mocked(runSdkStream).mockReturnValue({ done: Promise.resolve(), kill });
    const runner = new ClaudeSdkRunner();
    const handle = runner.stream(baseInput(), () => {});
    handle.kill();
    expect(kill).toHaveBeenCalledOnce();
    await expect(handle.done).resolves.toBeUndefined();
  });
});

// WP-3187: 웹 검색은 라우터 정의에만 실리고 SdkRunInput.allowWebSearch 로 전달된다.
describe('allowWebSearch (WP-3187)', () => {
  it('라우터 정의 tools 에만 WebSearch, 서브에이전트 정의엔 없음', async () => {
    vi.mocked(runSdkCollect).mockResolvedValue([]);
    const client = { getOAuthToken: vi.fn() } as unknown as WorkplaceApiClient;
    await new ClaudeSdkRunner().collect(
      baseInput({ allowSubagents: true, allowWebSearch: true, mcp: { client, profile: 'assistant', onBehalfOfId: 1 } }),
    );
    const arg = vi.mocked(runSdkCollect).mock.calls[0][0];
    expect(arg.allowWebSearch).toBe(true);
    expect(arg.agents?.[ROUTER_AGENT_NAME].tools).toContain('WebSearch');
    expect(JSON.stringify(arg.agents?.['issue-agent'])).not.toContain('WebSearch');
  });
  // WP-3238: 가드가 확인한 주소 콜백이 SdkRunInput 에 그대로 실린다.
  it('onWebUrl 은 SdkRunInput 에 그대로 전달된다', async () => {
    vi.mocked(runSdkCollect).mockResolvedValue([]);
    const onWebUrl = vi.fn();
    await new ClaudeSdkRunner().collect(baseInput({ allowWebSearch: true, onWebUrl }));
    expect(vi.mocked(runSdkCollect).mock.calls.at(-1)![0].onWebUrl).toBe(onWebUrl);
  });
});
