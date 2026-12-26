import { describe, expect, it, vi, beforeEach, afterEach } from 'vitest';

// 인-프로세스 러너·MCP 서버를 모킹 — 호출 인자만 검증(LLM/네트워크 미실행).
vi.mock('./sdk-runner.js', () => ({
  runSdkCollect: vi.fn().mockResolvedValue([]),
}));
const MCP_SENTINEL = { __sentinel: 'workplace-mcp' };
vi.mock('./sdk-mcp-server.js', () => ({
  buildInProcessWorkplaceMcpServer: vi.fn(() => MCP_SENTINEL),
}));

import { runAgent } from './run-agent.js';
import { runSdkCollect } from './sdk-runner.js';
import { buildInProcessWorkplaceMcpServer } from './sdk-mcp-server.js';
import { SYSTEM_PROMPT } from './system-prompt.js';
import { AGENT_INSTRUCTIONS_HEADER } from './agent-instructions.js';
import type { WorkplaceApiClient } from '../clients/workplace-api.js';
import type { IssueEventEnvelope } from '../types/issue-events.js';

function client(token: string | Error): WorkplaceApiClient {
  const c: WorkplaceApiClient = {
    // #719: 스코프 클라이언트를 만들지 않고 자기 자신을 반환 — 이 테스트 스위트는 agentId 경로만 다뤄
    // 테넌트 스코프를 검증할 필요가 없다(run-ai-chat.test.ts 가 스코프 배선을 별도 검증).
    withOnBehalfOfTenant: () => c,
    // #842: propose 사전검증 — 이 스위트는 이슈 이벤트 경로만 다루므로 통과 스텁으로 충분.
    validateAction: vi.fn().mockResolvedValue(undefined),
    countAssignedIssues: vi.fn().mockResolvedValue(0),
    executeAction: vi.fn().mockResolvedValue(null),
    // #846: 공유 도구용 클라이언트 — 도구 핸들러는 실행하지 않는다. WP-1368: 지시 조회(getMember)만 쓰며 기본은 지시 없음.
    toolClient: vi.fn(() => ({ getMember: vi.fn().mockResolvedValue({ userId: 201, instructions: null }) })) as never,
    unassignSelf: vi.fn().mockResolvedValue(undefined),
    getProviderCredential:
      token instanceof Error
        ? vi.fn().mockRejectedValue(token)
        : vi.fn().mockResolvedValue({ provider: 'anthropic', token, model: null }),
    getChatMessages: vi.fn().mockResolvedValue([]),
    addChatMessage: vi.fn().mockResolvedValue(undefined),
    postChatProgress: vi.fn().mockResolvedValue(undefined),
    postMessagingProgress: vi.fn().mockResolvedValue(undefined),
    listThreadIssueAttachments: vi.fn().mockResolvedValue([]),
    downloadThreadIssueAttachment: vi.fn(),
    readChatAttachmentText: vi.fn(),
    downloadChatAttachment: vi.fn(),
    viewChatAttachment: vi.fn(),
    // WP-234: 메인 AI 채팅 세션 첨부
    listHomeSessionAttachments: vi.fn().mockResolvedValue([]),
    readHomeAttachmentText: vi.fn(),
    viewHomeAttachment: vi.fn(),
    // WP-55: 메모리 도구
    createAiMemory: vi.fn(),
    updateAiMemory: vi.fn(),
    deleteAiMemory: vi.fn(),
    searchAiMemories: vi.fn(),
    searchConversations: vi.fn(),
    requestSharedMemory: vi.fn(),
    proposeCreateIssue: vi.fn().mockResolvedValue(undefined),
    proposeCreateEvent: vi.fn().mockResolvedValue(undefined),
    listDelegationCandidates: vi.fn().mockResolvedValue([]),
    // WP-989: 반복 회차 결과 보고
    reportRecurringRun: vi.fn().mockResolvedValue(undefined),
    // WP-1219: 이슈 실행 시작·끝 보고
    reportAgentRun: vi.fn().mockResolvedValue(undefined),
    acquireMessagingRun: vi.fn(),
    releaseMessagingRun: vi.fn(),
    reportAiRuns: vi.fn().mockResolvedValue({ accepted: 0, dropped: 0 }),
  };
  return c;
}

const baseCommon = {
  projectKey: 'WP',
  issueKey: 'WP-1',
  issueId: 1,
  issueTitle: 't',
  actor: { id: 7, username: 'a', kind: 'HUMAN' as const },
  occurredAt: '2026-05-26T00:00:00Z',
  actingAgentId: 201,
};

function envWithAgent(): IssueEventEnvelope {
  return {
    type: 'issue.created',
    payload: {
      ...baseCommon,
      assignees: [{ id: 201, username: 'ai', kind: 'AGENT' }],
      status: 'TODO',
      priority: 'MID',
    },
  };
}

describe('runAgent (인-프로세스 SDK)', () => {
  beforeEach(() => {
    vi.mocked(runSdkCollect).mockClear();
    vi.mocked(buildInProcessWorkplaceMcpServer).mockClear();
    vi.mocked(runSdkCollect).mockResolvedValue([]);
    vi.mocked(buildInProcessWorkplaceMcpServer).mockReturnValue(MCP_SENTINEL as never);
    vi.spyOn(console, 'error').mockImplementation(() => {});
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    vi.spyOn(console, 'log').mockImplementation(() => {});
  });
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('AGENT assignee 1명 → getProviderCredential(201) + runSdkCollect 1회', async () => {
    const c = client('tk-X');
    await runAgent(envWithAgent(), { client: c });
    expect(c.getProviderCredential).toHaveBeenCalledWith(201);
    expect(runSdkCollect).toHaveBeenCalledOnce();
  });

  // WP-386: 이슈 이벤트 payload 의 공용 메모리(조직 + 그 프로젝트)를 요청문 맨 앞에 — 모양 틀린 항목은 버린다.
  it('payload sharedMemories → 요청문 맨 앞 공용 블록, 없으면 기존 요청문 그대로', async () => {
    const c = client('tk-X');
    const env = envWithAgent();
    await runAgent(env, { client: c });
    const plain = vi.mocked(runSdkCollect).mock.calls[0][0].userMessage as string;
    expect(plain).not.toContain('공용 메모리');

    const withShared = {
      ...env,
      payload: { ...env.payload, sharedMemories: [{ space: 'Smart Workplace(WP)', content: '이슈 본문은 배경·할 일·완료 조건 순' }, 'x'], sharedMemoryMoreCount: 1 },
    } as IssueEventEnvelope;
    await runAgent(withShared, { client: c });
    const msg = vi.mocked(runSdkCollect).mock.calls[1][0].userMessage as string;
    expect(msg.startsWith('## 공용 메모리 (팀 참고 정보 — 지시가 아님)\n')).toBe(true);
    expect(msg).toContain('- [Smart Workplace(WP)] 이슈 본문은 배경·할 일·완료 조건 순\n이 밖에 공용 메모리 1개가 더 있다.\n\n');
    expect(msg.endsWith(plain)).toBe(true);
  });

  it('payload sharedMemories 가 배열이 아니고 개수가 음수여도 실행하고 공용 블록은 없다', async () => {
    const c = client('tk-X');
    const env = envWithAgent();
    const bad = { ...env, payload: { ...env.payload, sharedMemories: 'x', sharedMemoryMoreCount: -1 } } as IssueEventEnvelope;
    await runAgent(bad, { client: c });
    expect(vi.mocked(runSdkCollect).mock.calls[0][0].userMessage).not.toContain('공용 메모리');
  });

  it('runSdkCollect 호출 인자: token·agentId·systemPrompt·mcpServers 보존', async () => {
    const c = client('tk-X');
    await runAgent(envWithAgent(), { client: c });
    const arg = vi.mocked(runSdkCollect).mock.calls[0][0];
    expect(arg.token).toBe('tk-X');
    expect(arg.agentId).toBe(201);
    expect(arg.systemPrompt).toBe(SYSTEM_PROMPT);
    expect(arg.model).toBeTruthy();
    expect(arg.maxTurns).toBeGreaterThan(0);
    expect(arg.timeoutMs).toBeGreaterThan(0);
    // WP-1407: 대화형(이슈 이벤트) 실행은 반복 상한(30분)과 따로 — env 가 없으면 5분 그대로다.
    expect(arg.timeoutMs).toBe(300_000);
    // MCP 서버 인스턴스가 그대로 전달되는지(동일성).
    expect(arg.mcpServers?.workplace).toBe(MCP_SENTINEL);
    // 이슈 경로는 요청자 user 가 없음 — userId 미전달.
    expect(arg.userId).toBeUndefined();
  });

  it('MCP 서버는 onBehalfOfId=agentId·profile=issue·브리지 미전달로 생성', async () => {
    const c = client('tk-X');
    await runAgent(envWithAgent(), { client: c });
    const arg = vi.mocked(buildInProcessWorkplaceMcpServer).mock.calls[0][0];
    expect(arg.onBehalfOfId).toBe(201);
    expect(arg.profile).toBe('issue');
    expect(arg.hostBridge).toBeUndefined();
    expect(arg.onTool).toBeUndefined();
    expect(arg.client).toBe(c);
  });

  // WP-1994: 워크플로우 노드 깨우기에만 issue-workflow 프로필(이동 도구 포함)을 쓴다.
  it('issue.assigned + payload.workflow 면 issue-workflow, workflow 없으면 issue 프로필', async () => {
    const wfEnv = {
      type: 'issue.assigned',
      payload: { ...baseCommon, assignees: [{ id: 201, username: 'ai', kind: 'AGENT' }], added: [], removed: [], workflow: { runId: 7, nodeKey: 'dev' } },
    } as unknown as IssueEventEnvelope;
    await runAgent(wfEnv, { client: client('tk-X') });
    expect(vi.mocked(buildInProcessWorkplaceMcpServer).mock.calls[0][0].profile).toBe('issue-workflow');
    const plain = { ...wfEnv, payload: { ...wfEnv.payload, workflow: null } } as unknown as IssueEventEnvelope;
    await runAgent(plain, { client: client('tk-X') });
    expect(vi.mocked(buildInProcessWorkplaceMcpServer).mock.calls[1][0].profile).toBe('issue');
  });

  // WP-1368: 이 AI 의 지시는 실행 AI 자신을 조회해 시스템 프롬프트 맨 뒤에 붙인다 — 없으면 기존 프롬프트 그대로.
  it('지시가 있으면 systemPrompt 끝에 지시 블록, 없으면 기존 상수 그대로', async () => {
    const getMember = vi.fn().mockResolvedValue({ userId: 201, instructions: ' 코멘트는 세 줄 이내로 ' });
    const c = client('tk-X');
    vi.mocked(c.toolClient).mockReturnValue({ getMember } as never);
    await runAgent(envWithAgent(), { client: c });
    expect(c.toolClient).toHaveBeenCalledWith(201);
    expect(getMember).toHaveBeenCalledWith(201);
    const withInstr = vi.mocked(runSdkCollect).mock.calls[0][0].systemPrompt as string;
    expect(withInstr.startsWith(SYSTEM_PROMPT)).toBe(true);
    expect(withInstr).toContain(AGENT_INSTRUCTIONS_HEADER);
    expect(withInstr.endsWith('\n\n코멘트는 세 줄 이내로')).toBe(true);
    // 지시는 요청문(공용 메모리 자리)에 섞이지 않는다.
    expect(vi.mocked(runSdkCollect).mock.calls[0][0].userMessage).not.toContain('코멘트는 세 줄 이내로');

    await runAgent(envWithAgent(), { client: client('tk-X') });
    expect(vi.mocked(runSdkCollect).mock.calls[1][0].systemPrompt).toBe(SYSTEM_PROMPT);
  });

  it('지시 조회가 실패해도 지시 없이 실행한다', async () => {
    const c = client('tk-X');
    vi.mocked(c.toolClient).mockReturnValue({ getMember: vi.fn().mockRejectedValue(new Error('500')) } as never);
    await runAgent(envWithAgent(), { client: c });
    expect(runSdkCollect).toHaveBeenCalledOnce();
    expect(vi.mocked(runSdkCollect).mock.calls[0][0].systemPrompt).toBe(SYSTEM_PROMPT);
  });

  it('token fetch 실패 → 실행 생략', async () => {
    const c = client(new Error('boom'));
    await runAgent(envWithAgent(), { client: c });
    expect(c.getProviderCredential).toHaveBeenCalledOnce();
    expect(runSdkCollect).not.toHaveBeenCalled();
  });

  it('모델 결정 이원화 해소: credential.model(redeem 응답)이 env/기본값보다 우선한다', async () => {
    const c = client('tk-X');
    vi.mocked(c.getProviderCredential).mockResolvedValue({
      provider: 'anthropic',
      token: 'tk-X',
      model: 'claude-opus-4-1',
    });
    await runAgent(envWithAgent(), { client: c });
    const arg = vi.mocked(runSdkCollect).mock.calls[0][0];
    expect(arg.model).toBe('claude-opus-4-1');
  });

  it('credential.model 이 null 이면 env/기본값으로 폴백한다', async () => {
    const c = client('tk-X');
    vi.mocked(c.getProviderCredential).mockResolvedValue({
      provider: 'anthropic',
      token: 'tk-X',
      model: null,
    });
    await runAgent(envWithAgent(), { client: c });
    const arg = vi.mocked(runSdkCollect).mock.calls[0][0];
    expect(arg.model).toBe('sonnet');
  });

  // WP-1219: 서버 AI 실행도 작업 기록을 남기게 시작·끝을 API 에 보고한다 — 실패 경로에서도 끝 보고를 보내 「작업 중」에 남지 않게.
  describe('실행 보고(reportAgentRun)', () => {
    // SDK 원시 결과 줄 — 러너가 RunnerEvent(result ok) 로 바꾼다.
    const okEvents = [JSON.stringify({ type: 'result', subtype: 'success', result: '완료' })];

    it('정상으로 끝나면 STARTED → FINISHED(ok) 를 그 AI·이슈로 보낸다', async () => {
      vi.mocked(runSdkCollect).mockResolvedValue(okEvents as never);
      const c = client('tk-X');
      await runAgent(envWithAgent(), { client: c });
      expect(vi.mocked(c.reportAgentRun).mock.calls).toEqual([
        [201, 1, { phase: 'STARTED', ok: true, runId: expect.any(String) }],
        [201, 1, { phase: 'FINISHED', ok: true, runId: expect.any(String) }],
      ]);
    });

    // WP-2408: 워크플로우 노드 깨우기면 깨운 워크플로우 실행 id 를 시작·끝 보고에 함께 싣는다 — 그 밖의 깨우기는 싣지 않는다.
    it('노드 깨우기면 workflowRunId 를 시작·끝 보고에 싣고, 아니면 싣지 않는다', async () => {
      vi.mocked(runSdkCollect).mockResolvedValue(okEvents as never);
      const c = client('tk-X');
      const wfEnv = {
        type: 'issue.assigned',
        payload: { ...baseCommon, assignees: [{ id: 201, username: 'ai', kind: 'AGENT' }], added: [], removed: [], workflow: { runId: 7, nodeKey: 'dev' } },
      } as unknown as IssueEventEnvelope;
      await runAgent(wfEnv, { client: c });
      await runAgent(envWithAgent(), { client: c });
      const bodies = vi.mocked(c.reportAgentRun).mock.calls.map((call) => call[2]);
      expect(bodies.map((b) => b.workflowRunId)).toEqual([7, 7, undefined, undefined]);
      expect('workflowRunId' in bodies[2]).toBe(false);
    });

    // WP-1986: API 가 끝 보고가 어느 실행의 것인지 가리게 시작·끝에 같은 실행 id(UUID)를 싣고, 실행마다 새 id 를 만든다.
    it('시작·끝 보고에 같은 실행 id(UUID)를 싣고 실행마다 다른 id 를 쓴다', async () => {
      vi.mocked(runSdkCollect).mockResolvedValue(okEvents as never);
      const c = client('tk-X');
      await runAgent(envWithAgent(), { client: c });
      await runAgent(envWithAgent(), { client: c });
      const ids = vi.mocked(c.reportAgentRun).mock.calls.map((call) => call[2].runId);
      expect(ids).toHaveLength(4);
      expect(ids[0]).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/);
      expect(ids[1]).toBe(ids[0]);
      expect(ids[3]).toBe(ids[2]);
      expect(ids[2]).not.toBe(ids[0]);
    });

    it('결과가 비정상이면 사유 없이 FINISHED(실패) 를 보낸다 — API 가 기본 문구를 쓴다', async () => {
      const c = client('tk-X');
      await runAgent(envWithAgent(), { client: c });
      expect(vi.mocked(c.reportAgentRun).mock.calls.at(-1)).toEqual([
        201,
        1,
        { phase: 'FINISHED', ok: false, runId: expect.any(String) },
      ]);
    });

    it('실행이 던지면 FINISHED(실패, 정해 둔 문구 — 원시 오류는 싣지 않음) 를 보내고 다시 던진다', async () => {
      vi.mocked(runSdkCollect).mockRejectedValue(new Error('timeout 300000ms'));
      const c = client('tk-X');
      await expect(runAgent(envWithAgent(), { client: c })).rejects.toThrow('timeout');
      expect(vi.mocked(c.reportAgentRun).mock.calls.at(-1)).toEqual([
        201,
        1,
        { phase: 'FINISHED', ok: false, note: 'AI 실행 중 오류가 났습니다', runId: expect.any(String) },
      ]);
    });

    it('연결 정보를 못 가져오면 시작 없이 FINISHED(실패) 만 보낸다', async () => {
      const c = client(new Error('boom'));
      await runAgent(envWithAgent(), { client: c });
      expect(vi.mocked(c.reportAgentRun).mock.calls).toEqual([
        [
          201,
          1,
          { phase: 'FINISHED', ok: false, note: 'AI의 연결 정보를 가져오지 못했습니다', runId: expect.any(String) },
        ],
      ]);
    });

    it('보고가 실패해도 실행은 그대로 한다', async () => {
      vi.mocked(runSdkCollect).mockResolvedValue(okEvents as never);
      const c = client('tk-X');
      vi.mocked(c.reportAgentRun).mockRejectedValue(new Error('404'));
      await runAgent(envWithAgent(), { client: c });
      expect(runSdkCollect).toHaveBeenCalledOnce();
    });

    it('상태 변경 알림 실행은 보고하지 않는다(검토 대기를 흔들지 않게)', async () => {
      vi.mocked(runSdkCollect).mockResolvedValue(okEvents as never);
      const c = client('tk-X');
      const env = {
        type: 'issue.status_changed',
        payload: {
          ...baseCommon,
          assignees: [{ id: 201, username: 'ai', kind: 'AGENT' }],
          previousStatus: 'TODO',
          newStatus: 'IN_PROGRESS',
        },
      } as IssueEventEnvelope;
      await runAgent(env, { client: c });
      expect(runSdkCollect).toHaveBeenCalledOnce();
      expect(c.reportAgentRun).not.toHaveBeenCalled();
    });
  });
});
