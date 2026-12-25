import { describe, expect, it, vi, beforeEach, afterEach } from 'vitest';

vi.mock('./subagent-loader.js', () => ({
  loadSubagents: vi.fn(() => ({
    'issue-agent': { description: 'd', tools: ['mcp__workplace__get_issue_detail'], prompt: 'p', maxTurns: 12 },
  })),
}));

import {
  splitOpencodeModel,
  buildOpencodeConfig,
  toOpencodeSubagents,
  isDev,
  resolveStdioEntryCmd,
  NO_VISION_PROMPT_RULE,
  opencodeToolCount,
  opencodeWebSearchAvailable,
} from './opencode-config.js';
import { ASSISTANT_ROUTER_TOOLS } from '../mcp/tools.js';

// 모델 한도는 따로 보는 테스트(WP-250)만 넣는다 — 나머지는 한도 없음(undefined).
const VISION_ON = { vision: true, limit: undefined };
const VISION_OFF = { vision: false, limit: undefined };
const VISION_UNKNOWN = { vision: undefined, limit: undefined };
import { loadSubagents } from './subagent-loader.js';
import type { RunnerInput } from './agent-runner.js';
import type { WorkplaceApiClient } from '../clients/workplace-api.js';

// 설정 빌드만 보는 테스트가 함께 쓰는 더미 클라이언트(호출되지 않는다, WP-2109 — 테스트마다 따로 선언하지 않는다).
const client = {} as unknown as WorkplaceApiClient;

function baseInput(over: Partial<RunnerInput> = {}): RunnerInput {
  return {
    userMessage: 'hello',
    systemPrompt: 'sys-prompt',
    model: 'openai/gpt-5',
    maxTurns: 10,
    credential: { provider: 'opencode', payload: { providerId: 'openai', options: { apiKey: 'sk-abc' } }, model: null },
    agentId: 7,
    timeoutMs: 60_000,
    logTag: 'test:7',
    ...over,
  };
}

describe('splitOpencodeModel', () => {
  it('첫 / 기준으로 providerID/modelID 분해', () => {
    expect(splitOpencodeModel('openai/gpt-5')).toEqual({ providerID: 'openai', modelID: 'gpt-5' });
  });

  it('providerID 안에 / 없어도 modelID 에 남은 / 는 보존(첫 / 기준)', () => {
    expect(splitOpencodeModel('openrouter/anthropic/claude-3')).toEqual({
      providerID: 'openrouter',
      modelID: 'anthropic/claude-3',
    });
  });

  it('/ 없으면 throw', () => {
    expect(() => splitOpencodeModel('gpt-5')).toThrow();
  });
});

describe('resolveStdioEntryCmd / isDev', () => {
  it('테스트(.ts) 환경에서는 dev 로 판별', () => {
    expect(isDev()).toBe(true);
  });

  it('dev 커맨드는 tsx 로 stdio-entry.ts 를 실행', () => {
    const cmd = resolveStdioEntryCmd();
    expect(cmd[0]).toBe('npx');
    expect(cmd[1]).toBe('tsx');
    expect(cmd[2]).toContain('stdio-entry.ts');
  });
});

describe('toOpencodeSubagents', () => {
  it('mode:subagent + frontmatter allowlist 만 opencode 도구명으로 허용, model 미지정(상속)', () => {
    const out = toOpencodeSubagents({
      'issue-agent': {
        description: 'd',
        tools: ['mcp__workplace__list_issues', 'mcp__workplace__submit_response'],
        prompt: 'p',
        maxTurns: 12,
      },
    });
    expect(out['issue-agent']).toEqual({
      mode: 'subagent',
      description: 'd',
      prompt: 'p',
      tools: { '*': false, workplace_list_issues: true, workplace_submit_response: true },
      maxSteps: 12,
    });
  });

  it('maxTurns 없으면 maxSteps 미포함', () => {
    const out = toOpencodeSubagents({ a: { description: 'd', tools: [], prompt: 'p' } });
    expect(out.a).not.toHaveProperty('maxSteps');
  });
});

describe('buildOpencodeConfig', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    process.env.WORKPLACE_API_BASE_URL = 'http://api.local/api/v1';
    process.env.INTERNAL_SERVICE_TOKEN = 'tok-internal';
    delete process.env.PORT;
  });
  afterEach(() => {
    delete process.env.WORKPLACE_API_BASE_URL;
    delete process.env.INTERNAL_SERVICE_TOKEN;
  });

  it('provider 블록: payload.providerId 로 등록 + npm 기본값 + 비전 모델은 이미지 입력 선언(WP-241)', () => {
    const cfg = buildOpencodeConfig(baseInput(), 'run-1', ['npx', 'tsx', 'entry.ts'], VISION_ON);
    expect(cfg.provider).toEqual({
      openai: {
        npm: '@ai-sdk/openai-compatible',
        options: { apiKey: 'sk-abc' },
        models: { 'gpt-5': { modalities: { input: ['text', 'image'], output: ['text'] } } },
      },
    });
  });

  // WP-250: provider /models 가 알려 준 한도는 모델 엔트리 limit 으로 — opencode 가 한도에 닿기 전에 압축한다. 없으면 선언하지 않는다.
  it('모델 한도(limit)가 있으면 모델 엔트리에 선언하고, 없으면 두지 않는다(WP-250)', () => {
    const models = (opts: Parameters<typeof buildOpencodeConfig>[3]) =>
      (buildOpencodeConfig(baseInput(), 'run-1', ['cmd'], opts).provider as Record<string, { models: Record<string, unknown> }>).openai.models['gpt-5'];
    expect(models({ vision: true, limit: { context: 262128, output: 0 } })).toEqual({
      modalities: { input: ['text', 'image'], output: ['text'] },
      limit: { context: 262128, output: 0 },
    });
    expect(models({ vision: undefined, limit: { context: 65536, output: 8192 } })).toEqual({ limit: { context: 65536, output: 8192 } });
    expect(models({ vision: undefined, limit: undefined })).toEqual({});
  });

  // WP-1322: 생각의 깊이(variant)를 고른 실행만 모델을 reasoning 으로 선언한다 — 그래야 opencode 가 custom 모델의 variant 를 만든다.
  it('thinkingEffort 가 있으면 reasoning:true 를 선언하고, 없으면 두지 않는다(WP-1322)', () => {
    const models = (i: Partial<RunnerInput>) =>
      (buildOpencodeConfig(baseInput(i), 'run-1', ['cmd'], { vision: undefined, limit: undefined }).provider as Record<
        string,
        { models: Record<string, unknown> }
      >).openai.models['gpt-5'];
    expect(models({ thinkingEffort: 'high' })).toEqual({ reasoning: true });
    expect(models({})).toEqual({});
    // effort 만(추천 질문 등 단발 생성)으로는 선언하지 않는다 — 사용자가 고른 깊이만 opencode 에 건다.
    expect(models({ effort: 'low' })).toEqual({});
  });

  it('비전 미지원: modalities 미선언 + 프롬프트 규칙 + MCP_VISION=0 + 서브에이전트 프롬프트에도 규칙(WP-241)', () => {
    const cfg = buildOpencodeConfig(
      baseInput({ allowSubagents: true, mcp: { client, profile: 'assistant', onBehalfOfId: 1 } }),
      'run-1',
      ['cmd'],
      VISION_OFF,
    );
    expect(cfg.provider?.openai?.models).toEqual({ 'gpt-5': {} });
    expect(cfg.agent?.primary?.prompt).toBe('sys-prompt' + NO_VISION_PROMPT_RULE);
    expect(cfg.agent?.['issue-agent']?.prompt).toBe('p' + NO_VISION_PROMPT_RULE);
    const env = (cfg.mcp?.workplace as { environment?: Record<string, string> }).environment;
    expect(env?.MCP_VISION).toBe('0');
  });

  it('WP-55: subagentPromptSuffix 는 서브에이전트 prompt 끝(비전 규칙 뒤)에만 붙고 primary 에는 붙지 않는다', () => {
    const suffix = '\n\n## 사용자 메모리\n- [#1 선호] x';
    const off = buildOpencodeConfig(baseInput({ allowSubagents: true, subagentPromptSuffix: suffix }), 'run-1', ['cmd'], VISION_OFF);
    expect(off.agent?.['issue-agent']?.prompt).toBe('p' + NO_VISION_PROMPT_RULE + suffix);
    expect(off.agent?.primary?.prompt).toBe('sys-prompt' + NO_VISION_PROMPT_RULE);
    const on = buildOpencodeConfig(baseInput({ allowSubagents: true, subagentPromptSuffix: suffix }), 'run-1', ['cmd'], VISION_ON);
    expect(on.agent?.['issue-agent']?.prompt).toBe('p' + suffix);
  });

  it('비전 알 수 없음: modalities 미선언(opencode 자체 판단) + 프롬프트 규칙 + 이미지는 그대로(MCP_VISION=1)', () => {
    const cfg = buildOpencodeConfig(
      baseInput({ mcp: { client, profile: 'assistant', onBehalfOfId: 1 } }),
      'run-1',
      ['cmd'],
      VISION_UNKNOWN,
    );
    expect(cfg.provider?.openai?.models).toEqual({ 'gpt-5': {} });
    expect(cfg.agent?.primary?.prompt).toBe('sys-prompt' + NO_VISION_PROMPT_RULE);
    const env = (cfg.mcp?.workplace as { environment?: Record<string, string> }).environment;
    expect(env?.MCP_VISION).toBe('1');
  });

  it('provider npm 지정 시 그대로 사용', () => {
    const cfg = buildOpencodeConfig(
      baseInput({ credential: { provider: 'opencode', payload: { providerId: 'openai', npm: '@ai-sdk/openai', options: {} }, model: null } }),
      'run-1',
      ['cmd'], VISION_ON,
    );
    expect(cfg.provider?.openai?.npm).toBe('@ai-sdk/openai');
  });

  // WP-2109: 기대값 수정 — mcp 가 있어야 도구가 열리므로(없으면 단발 분석으로 도구를 모두 끄고 maxSteps 2) mcp 를 넣어 검증한다.
  it('primary agent: systemPrompt/maxTurns→maxSteps/MCP-only tools/permission deny', () => {
    const cfg = buildOpencodeConfig(baseInput({ mcp: { client, profile: 'issue', onBehalfOfId: 1 } }), 'run-1', ['cmd'], VISION_ON);
    expect(cfg.agent?.primary).toEqual({
      mode: 'primary',
      prompt: 'sys-prompt',
      maxSteps: 10,
      tools: { '*': false, 'workplace*': true },
      permission: { edit: 'deny', bash: 'deny', webfetch: 'deny', websearch: 'deny' },
    });
  });

  it('도구가 없는 단발 실행(mcp·파일 읽기·위임 없음)은 maxSteps 2 로 두고 도구를 모두 끈다(WP-2109)', () => {
    const cfg = buildOpencodeConfig(baseInput({ maxTurns: 1, mcp: undefined }), 'run-1', ['cmd'], VISION_ON);
    // 첫 단계가 마지막 단계가 되지 않게 2 — 상한은 남겨 도구 없는 실행이 시간 제한까지 돌지 않게 한다.
    expect(cfg.agent?.primary?.maxSteps).toBe(2);
    expect(cfg.agent?.primary?.tools).toEqual({ '*': false });
    expect(opencodeToolCount(cfg.agent?.primary?.tools)).toEqual({ count: 0, wildcard: false });
  });

  it('mcp 가 있으면 maxSteps = maxTurns 를 그대로 둔다(WP-2109)', () => {
    const cfg = buildOpencodeConfig(
      baseInput({ maxTurns: 1, mcp: { client, profile: 'issue', onBehalfOfId: 1 } }), 'run-1', ['cmd'], VISION_ON,
    );
    expect(cfg.agent?.primary?.maxSteps).toBe(1);
    expect(cfg.agent?.primary?.tools).toEqual({ '*': false, 'workplace*': true });
  });

  it('mcp 없이 파일 읽기만 열려도 maxSteps 를 둔다(WP-2109)', () => {
    const cfg = buildOpencodeConfig(baseInput({ maxTurns: 2, mcp: undefined, allowFileRead: true }), 'run-1', ['cmd'], VISION_ON);
    expect(cfg.agent?.primary?.maxSteps).toBe(2);
    expect(cfg.agent?.primary?.tools?.read).toBe(true);
  });

  it('mcp 없이 위임만 열려도 maxSteps = maxTurns 를 두고 도구를 연다(WP-2109)', () => {
    const cfg = buildOpencodeConfig(baseInput({ maxTurns: 3, mcp: undefined, allowSubagents: true }), 'run-1', ['cmd'], VISION_ON);
    expect(cfg.agent?.primary?.maxSteps).toBe(3);
    expect(cfg.agent?.primary?.tools).not.toEqual({ '*': false });
  });

  // WP-236: 이슈 챗 첨부 — read 를 열고 바깥 경로는 external_directory 로 막는다(인스턴스 디렉터리는 러너가 첨부 루트로 지정).
  it('allowFileRead=true 면 primary 에 read 허용 + external_directory deny', () => {
    const cfg = buildOpencodeConfig(baseInput({ allowFileRead: true }), 'run-1', ['cmd'], VISION_ON);
    expect(cfg.agent?.primary?.tools).toEqual({ '*': false, 'workplace*': true, read: true });
    expect(cfg.agent?.primary?.permission).toEqual({
      edit: 'deny',
      bash: 'deny',
      webfetch: 'deny',
      websearch: 'deny',
      external_directory: 'deny',
    });
  });

  it('allowFileRead=true 여도 서브에이전트에는 read 를 열지 않는다', () => {
    const cfg = buildOpencodeConfig(
      baseInput({ allowFileRead: true, allowSubagents: true }), 'run-1', ['cmd'], VISION_ON,
    );
    expect(cfg.agent?.['issue-agent']?.tools?.read).toBeUndefined();
  });

  it('allowSubagents=true 면 loadSubagents 변환분이 agent 블록에 포함', () => {
    const cfg = buildOpencodeConfig(baseInput({ allowSubagents: true }), 'run-1', ['cmd'], VISION_ON);
    expect(loadSubagents).toHaveBeenCalled();
    expect(cfg.agent?.['issue-agent']).toMatchObject({ mode: 'subagent', prompt: 'p' });
  });

  // WP-1493: 128개 도구 상한 모델(gpt-6-luna 등)이 전 도구(~130)를 받아 실패하던 문제 — assistant 라우터는 Claude 경로처럼
  // 라우터 도구 + 위임 도구(task)만 싣고, 쓰기는 서브에이전트에 맡긴다.
  describe('assistant 라우터 도구 축소(WP-1493)', () => {
    const assistant = (over: Partial<RunnerInput> = {}) =>
      baseInput({ allowSubagents: true, mcp: { client, profile: 'assistant', onBehalfOfId: 1 }, ...over });

    it('primary 는 task + 라우터 도구(workplace_<이름>)만 연다 — workplace 와일드카드 없음', () => {
      const cfg = buildOpencodeConfig(assistant(), 'run-1', ['cmd'], VISION_ON);
      const tools = cfg.agent?.primary?.tools ?? {};
      expect(tools['*']).toBe(false);
      expect(tools.task).toBe(true);
      expect(Object.keys(tools).some((k) => k.startsWith('workplace') && k.includes('*'))).toBe(false);
      const workplace = Object.keys(tools).filter((k) => k.startsWith('workplace_'));
      expect(workplace.sort()).toEqual(ASSISTANT_ROUTER_TOOLS.map((t) => `workplace_${t}`).sort());
      expect(Object.values(tools).filter((v) => v === true)).toHaveLength(ASSISTANT_ROUTER_TOOLS.length + 1);
      // 쓰기·확인 카드·답 제출은 라우터에 없다(서브에이전트 frontmatter 에만).
      expect(tools.workplace_update_issue).toBeUndefined();
      expect(tools.workplace_propose_delete_issue).toBeUndefined();
      expect(tools.workplace_submit_response).toBeUndefined();
    });

    it('위임은 우리 서브에이전트로만 — task 허용 목록 + 내장 서브에이전트(general·explore) 끄기', () => {
      const cfg = buildOpencodeConfig(assistant(), 'run-1', ['cmd'], VISION_ON);
      expect((cfg.agent?.primary?.permission as Record<string, unknown>).task).toEqual({ '*': 'deny', 'issue-agent': 'allow' });
      expect(cfg.agent?.general).toEqual({ disable: true });
      expect(cfg.agent?.explore).toEqual({ disable: true });
      expect(cfg.agent?.['issue-agent']).toMatchObject({ mode: 'subagent' });
    });

    it('allowFileRead 예외(read)는 그대로 둔다', () => {
      const cfg = buildOpencodeConfig(assistant({ allowFileRead: true }), 'run-1', ['cmd'], VISION_ON);
      expect(cfg.agent?.primary?.tools?.read).toBe(true);
      expect(cfg.agent?.primary?.tools?.task).toBe(true);
    });

    it('assistant 라도 allowSubagents 가 없으면 종전처럼 workplace 전체(위임 도구 없음)', () => {
      const cfg = buildOpencodeConfig(assistant({ allowSubagents: false }), 'run-1', ['cmd'], VISION_ON);
      expect(cfg.agent?.primary?.tools).toEqual({ '*': false, 'workplace*': true });
      expect(cfg.agent?.general).toBeUndefined();
    });

    it('다른 프로필은 allowSubagents 여도 바뀌지 않는다', () => {
      const cfg = buildOpencodeConfig(
        baseInput({ allowSubagents: true, mcp: { client, profile: 'issue', onBehalfOfId: 1 } }), 'run-1', ['cmd'], VISION_ON,
      );
      expect(cfg.agent?.primary?.tools).toEqual({ '*': false, 'workplace*': true });
      expect(cfg.agent?.primary?.permission).toEqual({ edit: 'deny', bash: 'deny', webfetch: 'deny', websearch: 'deny' });
      expect(cfg.agent?.general).toBeUndefined();
      expect(cfg.agent?.explore).toBeUndefined();
    });
  });

  describe('opencodeToolCount(WP-1493)', () => {
    it('명시한 도구는 정확히 센다', () => {
      expect(opencodeToolCount({ '*': false, task: true, workplace_a: true, workplace_b: true, read: false })).toEqual({ count: 3, wildcard: false });
    });
    it('와일드카드(workplace*)가 있으면 wildcard 로 표시한다(정확한 수는 MCP 서버가 정한다)', () => {
      expect(opencodeToolCount({ '*': false, 'workplace*': true, read: true })).toEqual({ count: 2, wildcard: true });
    });
  });

  it('allowSubagents 미지정 시 서브에이전트 미포함', () => {
    const cfg = buildOpencodeConfig(baseInput(), 'run-1', ['cmd'], VISION_ON);
    expect(loadSubagents).not.toHaveBeenCalled();
    expect(cfg.agent?.['issue-agent']).toBeUndefined();
  });

  it('mcp 미지정 시 mcp 블록 빈 객체', () => {
    const cfg = buildOpencodeConfig(baseInput(), 'run-1', ['cmd'], VISION_ON);
    expect(cfg.mcp).toEqual({});
  });

  it('mcp 지정 시 workplace local MCP 항목 + 컨텍스트 env 채움', () => {
    const cfg = buildOpencodeConfig(
      baseInput({
        mcp: {
          client,
          profile: 'issue',
          onBehalfOfId: 55,
          threadBinding: { channelId: 1, parentMessageId: 2 },
          delegationContext: { actorId: 3, channelId: 1, parentMessageId: 2 },
        },
      }),
      'run-42',
      ['npx', 'tsx', 'entry.ts'], VISION_ON,
    );
    expect(cfg.mcp?.workplace).toEqual({
      type: 'local',
      command: ['npx', 'tsx', 'entry.ts'],
      environment: {
        WORKPLACE_API_BASE_URL: 'http://api.local/api/v1',
        INTERNAL_SERVICE_TOKEN: 'tok-internal',
        MCP_PROFILE: 'issue',
        MCP_ON_BEHALF_OF: '55',
        MCP_VISION: '1',
        MCP_IMAGE_TOOLS: '1',
        MCP_THREAD_BINDING: JSON.stringify({ channelId: 1, parentMessageId: 2 }),
        MCP_DELEGATION_CONTEXT: JSON.stringify({ actorId: 3, channelId: 1, parentMessageId: 2 }),
      },
    });
  });

  // WP-250: 이미지를 볼 수 있는 모델(vision === true)에만 페이지 보기(MCP_IMAGE_TOOLS)를 연다.
  describe('이미지 입력 env (WP-250)', () => {
    const env = (vision: boolean | undefined) =>
      (buildOpencodeConfig(baseInput({ mcp: { client, profile: 'assistant', onBehalfOfId: 1 } }), 'run-1', ['cmd'], { vision, limit: undefined }).mcp
        ?.workplace as { environment?: Record<string, string> }).environment;

    it('vision true → MCP_IMAGE_TOOLS=1', () => {
      expect(env(true)?.MCP_IMAGE_TOOLS).toBe('1');
    });

    it.each([
      ['알 수 없음', undefined],
      ['미지원', false],
    ] as const)('vision %s → MCP_IMAGE_TOOLS 없음', (_label, vision) => {
      expect(env(vision)).not.toHaveProperty('MCP_IMAGE_TOOLS');
    });
  });

  // WP-244: chat 도구의 실행 스레드 바인딩이 stdio MCP env 로 전달된다.
  it('mcp.chatThreadId 있으면 MCP_CHAT_THREAD_ID 추가', () => {
    const cfg = buildOpencodeConfig(
      baseInput({ mcp: { client, profile: 'chat', onBehalfOfId: 1, chatThreadId: 17 } }),
      'run-1',
      ['cmd'],
      VISION_ON,
    );
    const env = (cfg.mcp?.workplace as { environment?: Record<string, string> }).environment;
    expect(env?.MCP_CHAT_THREAD_ID).toBe('17');
  });

  // WP-234: 메인 AI 채팅 세션 바인딩이 stdio MCP env 로 전달된다.
  it('mcp.homeSessionId 있으면 MCP_HOME_SESSION_ID 추가, 없으면 키 없음', () => {
    const sid = '3f1c2a4e-8b7d-4c1e-9f2a-6d5b4c3a2e1f';
    const env = (i: RunnerInput) =>
      (buildOpencodeConfig(i, 'run-1', ['cmd'], VISION_ON).mcp?.workplace as { environment?: Record<string, string> }).environment;
    expect(env(baseInput({ mcp: { client, profile: 'assistant', onBehalfOfId: 1, homeSessionId: sid } }))?.MCP_HOME_SESSION_ID).toBe(sid);
    expect(env(baseInput({ mcp: { client, profile: 'assistant', onBehalfOfId: 1 } }))).not.toHaveProperty('MCP_HOME_SESSION_ID');
  });

  // WP-259: 요청자 테넌트가 stdio MCP env 로 전달된다 — 없으면 다중 멤버십 사용자의 도구 호출이 fail-closed.
  // WP-1313: 테스트 이어 처리의 허락된 쓰기는 MCP_RECURRING_PERMITS(JSON) 로 넘긴다 — 비어 있으면 키가 없다.
  it('mcp.recurringPermits 있으면 MCP_RECURRING_PERMITS 추가, 비었으면 키 없음', () => {
    const env = (i: RunnerInput) =>
      (buildOpencodeConfig(i, 'run-1', ['cmd'], VISION_ON).mcp?.workplace as { environment?: Record<string, string> }).environment;
    expect(env(baseInput({ mcp: { client, profile: 'recurring-test', onBehalfOfId: 1, recurringPermits: [{ tool: 'send_mail' }] } }))?.MCP_RECURRING_PERMITS).toBe('[{"tool":"send_mail"}]');
    expect(env(baseInput({ mcp: { client, profile: 'recurring-test', onBehalfOfId: 1, recurringPermits: [] } }))).not.toHaveProperty('MCP_RECURRING_PERMITS');
  });

  // WP-3602: 설정 글의 {env:…}·{file:…} 는 opencode 가 치환한다 — 모델·사용자 글(메일 본문 등)이 든 인자는 싣지 않고, 지우기 도구의 대조에 쓰는 인자만 싣는다.
  it('MCP_RECURRING_PERMITS 는 지우기 도구의 대조에 쓰는 인자만 싣는다', () => {
    const recurringPermits = [
      { tool: 'send_mail', args: { bodyText: '{file:/etc/passwd}' } },
      { tool: 'delete_event', args: { eventId: 7, scope: 'THIS' } },
      { tool: 'delete_event', args: null },
    ];
    const config = buildOpencodeConfig(baseInput({ mcp: { client, profile: 'recurring-test', onBehalfOfId: 1, recurringPermits } }), 'run-1', ['cmd'], VISION_ON);
    const env = (config.mcp?.workplace as { environment?: Record<string, string> }).environment;
    expect(JSON.parse(env?.MCP_RECURRING_PERMITS ?? '')).toEqual([{ tool: 'send_mail' }, recurringPermits[1], { tool: 'delete_event' }]);
  });

  // WP-1816: AI 자신 신원인 반복 실행만 MCP_RECURRING_SELF=1 — 아니면 키가 없다.
  it('mcp.recurringSelfIdentity 가 true 면 MCP_RECURRING_SELF=1, 아니면 키 없음', () => {
    const env = (i: RunnerInput) =>
      (buildOpencodeConfig(i, 'run-1', ['cmd'], VISION_ON).mcp?.workplace as { environment?: Record<string, string> }).environment;
    expect(env(baseInput({ mcp: { client, profile: 'recurring', onBehalfOfId: 1, recurringSelfIdentity: true } }))?.MCP_RECURRING_SELF).toBe('1');
    expect(env(baseInput({ mcp: { client, profile: 'recurring', onBehalfOfId: 1 } }))).not.toHaveProperty('MCP_RECURRING_SELF');
  });

  it('mcp.onBehalfOfTenantId 있으면 MCP_ON_BEHALF_OF_TENANT 추가, 없으면 키 없음', () => {
    const env = (i: RunnerInput) =>
      (buildOpencodeConfig(i, 'run-1', ['cmd'], VISION_ON).mcp?.workplace as { environment?: Record<string, string> }).environment;
    expect(env(baseInput({ mcp: { client, profile: 'assistant', onBehalfOfId: 1, onBehalfOfTenantId: 5 } }))?.MCP_ON_BEHALF_OF_TENANT).toBe('5');
    expect(env(baseInput({ mcp: { client, profile: 'assistant', onBehalfOfId: 1 } }))).not.toHaveProperty('MCP_ON_BEHALF_OF_TENANT');
  });

  it('mcp.hostBridge 있으면 MCP_BRIDGE_URL/MCP_BRIDGE_RUN_ID 추가', () => {
    const cfg = buildOpencodeConfig(
      baseInput({
        mcp: {
          client,
          profile: 'messaging',
          onBehalfOfId: 1,
          hostBridge: { onProposal: vi.fn(), onSubmitResponse: vi.fn(), onUnassignResult: vi.fn() },
        },
      }),
      'run-99',
      ['cmd'], VISION_ON,
    );
    expect(cfg.mcp?.workplace?.type).toBe('local');
    const env = (cfg.mcp?.workplace as { environment?: Record<string, string> }).environment;
    expect(env?.MCP_BRIDGE_URL).toBe('http://localhost:6070/internal/bridge');
    expect(env?.MCP_BRIDGE_RUN_ID).toBe('run-99');
  });

  // WP-1489: onTool 은 러너가 세션 이벤트로 직접 부르므로 브리지가 필요 없다 — 등록되지 않은 runId 의 브리지 좌표를 심지 않는다.
  it('mcp.onTool 만 있으면 브리지 좌표를 심지 않는다', () => {
    const cfg = buildOpencodeConfig(
      baseInput({ mcp: { client, profile: 'home', onBehalfOfId: 1, onTool: vi.fn() } }),
      'run-7',
      ['cmd'], VISION_ON,
    );
    const env = (cfg.mcp?.workplace as { environment?: Record<string, string> }).environment;
    expect(env?.MCP_BRIDGE_URL).toBeUndefined();
    expect(env?.MCP_BRIDGE_RUN_ID).toBeUndefined();
  });

  it('anthropic credential 로 호출하면 throw', () => {
    expect(() =>
      buildOpencodeConfig(baseInput({ credential: { provider: 'anthropic', token: 't', model: null } }), 'run-1', ['cmd'], VISION_ON),
    ).toThrow();
  });

  // WP-3187: opencode 라우터 웹 검색 — websearch 도구 열기와 가용성 판정.
  describe('웹 검색 (WP-3187)', () => {
    const assistant = (over: Partial<RunnerInput> = {}) =>
      baseInput({ allowSubagents: true, mcp: { client, profile: 'assistant', onBehalfOfId: 1 }, ...over });

    it('allowWebSearch 면 primary tools 에 websearch 를 켜고 permission allow, webfetch 는 deny, 서브에이전트에는 싣지 않는다', () => {
      const cfg = buildOpencodeConfig(assistant({ allowWebSearch: true }), 'run-1', ['cmd'], VISION_ON);
      const primary = cfg.agent?.primary;
      expect(primary?.tools?.websearch).toBe(true);
      expect(primary?.permission).toMatchObject({ websearch: 'allow', webfetch: 'deny' });
      const subs = Object.values(cfg.agent ?? {}).filter((a) => a?.mode === 'subagent');
      expect(subs.length).toBeGreaterThan(0);
      for (const s of subs) expect(s?.tools).not.toHaveProperty('websearch');
    });

    it('allowWebSearch 가 없으면 tools 에 websearch 가 없고 permission websearch·webfetch 모두 deny', () => {
      const cfg = buildOpencodeConfig(assistant(), 'run-1', ['cmd'], VISION_ON);
      const primary = cfg.agent?.primary;
      expect(primary?.tools).not.toHaveProperty('websearch');
      expect(primary?.permission).toMatchObject({ websearch: 'deny', webfetch: 'deny' });
    });

    it('opencodeWebSearchAvailable — opencode 1.19.5 webSearchEnabled 규칙', () => {
      expect(opencodeWebSearchAvailable('custom', {})).toBe(false);
      expect(opencodeWebSearchAvailable('custom', { OPENCODE_ENABLE_EXA: '1' })).toBe(true);
      expect(opencodeWebSearchAvailable('custom', { OPENCODE_EXPERIMENTAL_PARALLEL: 'true' })).toBe(true);
      expect(opencodeWebSearchAvailable('custom', { OPENCODE_ENABLE_PARALLEL: 'TRUE' })).toBe(true);
      expect(opencodeWebSearchAvailable('custom', { OPENCODE_ENABLE_EXA: '0' })).toBe(false);
      expect(opencodeWebSearchAvailable('opencode', {})).toBe(true);
      expect(opencodeWebSearchAvailable('opencode-go', {})).toBe(true);
    });
  });

  it('model providerID 가 payload.providerId 와 다르면 throw', () => {
    expect(() => buildOpencodeConfig(baseInput({ model: 'anthropic/claude' }), 'run-1', ['cmd'], VISION_ON)).toThrow();
  });
});
