import { createHash } from 'node:crypto';

import { describe, expect, it, vi, beforeEach } from 'vitest';

// opencode 스폰(opencode-spawn.js)을 모킹해 실제 프로세스 스폰/데이터 디렉터리 격리 없이 이벤트
// 매핑만 검증한다(격리 로직 자체는 opencode-spawn.test.ts 에서 검증). vi.mock 은 파일 최상단으로
// 호이스팅되므로, 그 안에서 참조할 변수는 vi.hoisted 로 선언해야 한다.
const { sessionCreate, sessionAbort, sessionPromptAsync, eventSubscribe, serverClose, createIsolatedOpencode } = vi.hoisted(() => {
  const sessionCreate = vi.fn();
  const sessionAbort = vi.fn();
  const sessionPromptAsync = vi.fn();
  const eventSubscribe = vi.fn();
  const serverClose = vi.fn();
  const createIsolatedOpencode = vi.fn(async () => ({
    client: {
      session: { create: sessionCreate, abort: sessionAbort, promptAsync: sessionPromptAsync },
      event: { subscribe: eventSubscribe },
    },
    server: { url: 'http://127.0.0.1:12345', close: serverClose },
  }));
  return { sessionCreate, sessionAbort, sessionPromptAsync, eventSubscribe, serverClose, createIsolatedOpencode };
});
vi.mock('./opencode-spawn.js', () => ({ createIsolatedOpencode }));

vi.mock('./opencode-config.js', async (importActual) => ({
  // WP-1493: 도구 수 세기는 실제 구현을 쓴다(config 만 갈아 끼운다).
  opencodeToolCount: (await importActual<typeof import('./opencode-config.js')>()).opencodeToolCount,
  OPENCODE_DELEGATION_TOOL: 'task',
  buildOpencodeConfig: vi.fn(() => ({})),
  resolveStdioEntryCmd: vi.fn(() => ['npx', 'tsx', 'entry.ts']),
  splitOpencodeModel: vi.fn((model: string) => {
    const idx = model.indexOf('/');
    return { providerID: model.slice(0, idx), modelID: model.slice(idx + 1) };
  }),
}));

// WP-241: provider /models 조회를 막고 vision 판단을 테스트에서 고른다(기본 = 지원). WP-250: 모델 한도도(기본 = 모름).
const { resolveOpencodeModelSettings } = vi.hoisted(() => ({
  // 기본: 호출자가 비전을 넘기면 그 값, 아니면 지원(true). 한도는 없음.
  resolveOpencodeModelSettings: vi.fn(
    async (
      _payload: unknown,
      _model: string,
      known?: { value: boolean | undefined },
    ): Promise<{ vision: boolean | undefined; limit: { context: number; output: number } | undefined }> => ({
      vision: known ? known.value : true,
      limit: undefined,
    }),
  ),
}));
vi.mock('./opencode-vision.js', () => ({ resolveOpencodeModelSettings }));

// WP-1322: variant 확인을 갈아 끼운다 — 기본은 캐시에 없음 + 실행 서버가 요청한 단계를 그대로 받는다고 답하는 모델.
const { opencodeVariantFor, cachedOpencodeEfforts } = vi.hoisted(() => ({
  opencodeVariantFor: vi.fn(async (_h: unknown, t: { level: string }) => t.level),
  cachedOpencodeEfforts: vi.fn((): string[] | undefined => undefined),
}));
vi.mock('./opencode-efforts.js', () => ({ opencodeVariantFor, cachedOpencodeEfforts }));

// registerBridge/releaseBridge 페어링을 정확히 카운트하기 위해 registry 자체를 모킹.
const { registerBridge, releaseBridge } = vi.hoisted(() => ({
  registerBridge: vi.fn(),
  releaseBridge: vi.fn(),
}));
vi.mock('./bridge-registry.js', () => ({
  registerBridge,
  releaseBridge,
  takeBridge: vi.fn(),
}));

// 실제 풀을 쓰면 테스트 간 캐시된 서버 handle 이 새어나갈 수 있으므로 모킹한다. 기본 구현은
// spawn() 을 그대로 호출하는 패스스루(캐시 미스처럼 동작) — 풀 자체의 캐싱/TTL/축출 로직은
// opencode-server-pool.test.ts 에서 별도로 검증한다.
// WP-1368: 풀 키 끝에 붙는 시스템 프롬프트 해시 — baseInput 의 systemPrompt('sys') 기준 sha256 앞 12자리.
const promptKey = (prompt: string): string => createHash('sha256').update(prompt).digest('hex').slice(0, 12);
const SYS_KEY = promptKey('sys');

const { acquireServer, releaseServer, evictServer } = vi.hoisted(() => ({
  acquireServer: vi.fn((_key: string, spawn: () => Promise<unknown>) => spawn()),
  releaseServer: vi.fn(),
  evictServer: vi.fn(),
}));
vi.mock('./opencode-server-pool.js', () => ({ acquireServer, releaseServer, evictServer }));

// WP-236: 첨부 루트(실제 tmpdir 폴더 생성)를 고정값으로.
vi.mock('./attachment-prep.js', () => ({ attachmentRootDir: vi.fn((agentId: number) => `/att-root/${agentId}`) }));

import { OpencodeRunner } from './opencode-runner.js';
import { buildOpencodeConfig } from './opencode-config.js';
import { classifyProviderError } from './provider-error.js';
import { log } from '../logger.js';
import type { RunnerInput } from './agent-runner.js';
import type { RunnerEvent } from './runner-events.js';
import type { WorkplaceApiClient } from '../clients/workplace-api.js';
import type { HostBridge } from '../mcp/tools.js';

function baseInput(over: Partial<RunnerInput> = {}): RunnerInput {
  return {
    userMessage: 'hi',
    systemPrompt: 'sys',
    model: 'openai/gpt-5',
    maxTurns: 10,
    credential: { provider: 'opencode', payload: { providerId: 'openai', options: {} }, model: null },
    agentId: 3,
    timeoutMs: 5_000,
    logTag: 'test:3',
    ...over,
  };
}

// 제어 가능한 async event 스트림 — push()/finish() 로 테스트가 타이밍을 통제한다.
function makeEventStream() {
  const queue: unknown[] = [];
  let waiter: (() => void) | null = null;
  let finished = false;
  const push = (ev: unknown) => {
    queue.push(ev);
    if (waiter) {
      const w = waiter;
      waiter = null;
      w();
    }
  };
  const finish = () => {
    finished = true;
    if (waiter) {
      const w = waiter;
      waiter = null;
      w();
    }
  };
  async function* gen() {
    for (;;) {
      while (queue.length) yield queue.shift();
      if (finished) return;
      await new Promise<void>((r) => {
        waiter = r;
      });
    }
  }
  return { push, finish, stream: gen() };
}

beforeEach(() => {
  vi.clearAllMocks();
  sessionCreate.mockResolvedValue({ data: { id: 'sess-1' }, error: undefined });
  sessionPromptAsync.mockResolvedValue({ data: undefined, error: undefined });
  sessionAbort.mockResolvedValue({ data: true, error: undefined });
  acquireServer.mockImplementation((_key: string, spawn: () => Promise<unknown>) => spawn());
});

describe('OpencodeRunner.stream', () => {
  it('anthropic credential 로 호출하면 즉시 throw', () => {
    const runner = new OpencodeRunner();
    expect(() => runner.stream(baseInput({ credential: { provider: 'anthropic', token: 't', model: null } }), () => {})).toThrow();
  });

  it('격리 스폰(createIsolatedOpencode)을 거친다 — 포트 충돌(port:0)과 데이터 디렉터리 격리를 함께 처리하는 경로(세부는 opencode-spawn.test.ts)', async () => {
    const es = makeEventStream();
    eventSubscribe.mockResolvedValue({ stream: es.stream });
    es.push({ type: 'session.idle', properties: { sessionID: 'sess-1' } });

    const runner = new OpencodeRunner();
    const handle = runner.stream(baseInput(), () => {});
    await handle.done;

    expect(createIsolatedOpencode).toHaveBeenCalledOnce();
  });

  it('텍스트 part 2회 업데이트 → suffix-diff 로 text_delta 2회 합성 후 idle→result', async () => {
    const es = makeEventStream();
    eventSubscribe.mockResolvedValue({ stream: es.stream });
    // assistant 메시지 선언이 그 메시지의 text part 갱신보다 먼저 와야 델타로 인식된다(user 메시지
    // echo 방지 가드 — opencode-runner.ts 참고).
    es.push({
      type: 'message.updated',
      properties: { info: { id: 'm1', sessionID: 'sess-1', role: 'assistant', tokens: { input: 0, output: 0 } } },
    });
    es.push({ type: 'message.part.updated', properties: { part: { id: 'p1', sessionID: 'sess-1', messageID: 'm1', type: 'text', text: 'Hel' } } });
    es.push({ type: 'message.part.updated', properties: { part: { id: 'p1', sessionID: 'sess-1', messageID: 'm1', type: 'text', text: 'Hello' } } });
    es.push({ type: 'session.idle', properties: { sessionID: 'sess-1' } });

    const runner = new OpencodeRunner();
    const events: RunnerEvent[] = [];
    const handle = runner.stream(baseInput(), (e) => events.push(e));
    await handle.done;

    expect(events).toEqual([
      { type: 'text_delta', text: 'Hel', parentToolUseId: null },
      { type: 'text_delta', text: 'lo', parentToolUseId: null },
      { type: 'result', ok: true, text: 'Hello', usage: { inputTokens: 0, outputTokens: 0 } },
    ]);
  });

  // WP-1407: 회차 실행 기록 — assistant 메시지(모델 한 단계)가 완료될 때 model_step 을 한 번 낸다.
  describe('model_step(WP-1407)', () => {
    const asst = (id: string, time: { created: number; completed?: number }, extra: Record<string, unknown> = {}, sessionID = 'sess-1') => ({
      type: 'message.updated',
      properties: { info: { id, sessionID, role: 'assistant', time, tokens: { input: 50, output: 7 }, ...extra } },
    });
    const run = async (pushes: unknown[]) => {
      const es = makeEventStream();
      eventSubscribe.mockResolvedValue({ stream: es.stream });
      for (const p of pushes) es.push(p as never);
      es.push({ type: 'session.idle', properties: { sessionID: 'sess-1' } });
      const events: RunnerEvent[] = [];
      await new OpencodeRunner().stream(baseInput(), (e) => events.push(e)).done;
      return events.filter((e) => e.type === 'model_step');
    };

    it('created → completed 시퀀스에서 완료 때 한 번만 낸다(시각·토큰 포함)', async () => {
      const steps = await run([asst('m1', { created: 1000 }), asst('m1', { created: 1000, completed: 4000 }), asst('m1', { created: 1000, completed: 4000 })]);
      expect(steps).toEqual([{ type: 'model_step', startedAt: 1000, endedAt: 4000, inputTokens: 50, outputTokens: 7, parentToolUseId: null }]);
    });

    it('같은 단계에서 도구가 돌았으면 모델 시간은 첫 도구 시작에서 끝난다(도구 실행 시간 제외)', async () => {
      const toolPart = (id: string, start: number, status = 'completed') => ({
        type: 'message.part.updated',
        properties: {
          part: { id, sessionID: 'sess-1', messageID: 'm1', type: 'tool', callID: id, tool: 'workplace_list_issues', state: { status, input: {}, output: '', time: { start, end: start + 5000 } } },
        },
      });
      const steps = await run([asst('m1', { created: 1000 }), toolPart('t2', 3000), toolPart('t1', 2500), asst('m1', { created: 1000, completed: 9000 })]);
      expect(steps).toEqual([{ type: 'model_step', startedAt: 1000, endedAt: 2500, inputTokens: 50, outputTokens: 7, parentToolUseId: null }]);
    });

    it('압축 요약 메시지는 내지 않는다', async () => {
      const steps = await run([asst('m1', { created: 1000, completed: 2000 }, { summary: true }), asst('m2', { created: 1000, completed: 2000 }, { mode: 'compaction' })]);
      expect(steps).toEqual([]);
    });

    it('자식 세션 메시지는 parentToolUseId 에 자식 세션 id 를 싣는다', async () => {
      const steps = await run([
        { type: 'session.created', properties: { info: { id: 'child-1', parentID: 'sess-1' } } },
        asst('c1', { created: 10, completed: 30 }, {}, 'child-1'),
      ]);
      expect(steps).toEqual([{ type: 'model_step', startedAt: 10, endedAt: 30, inputTokens: 50, outputTokens: 7, parentToolUseId: 'child-1' }]);
    });
  });

  // WP-263: 메인 AI 채팅 라우터가 도구를 부른 단계에서 덧붙이는 진행 서술("먼저 확인하겠습니다")은 내보내지 않는다.
  describe('assistant 라우터 진행 서술 걸러내기(WP-263)', () => {
    const asstMsg = (id: string, sessionID = 'sess-1') => ({
      type: 'message.updated',
      properties: { info: { id, sessionID, role: 'assistant', tokens: { input: 0, output: 0 } } },
    });
    const text = (id: string, messageID: string, t: string, sessionID = 'sess-1') => ({
      type: 'message.part.updated',
      properties: { part: { id, sessionID, messageID, type: 'text', text: t } },
    });
    const tool = (id: string, messageID: string, name: string, sessionID = 'sess-1') => ({
      type: 'message.part.updated',
      properties: {
        part: { id, sessionID, messageID, type: 'tool', callID: id, tool: name, state: { status: 'running', input: { fileId: 1 }, time: { start: 0 } } },
      },
    });
    const assistant = (over: Partial<RunnerInput['mcp'] & object> = {}) =>
      baseInput({ mcp: { client: {} as unknown as WorkplaceApiClient, profile: 'assistant', onBehalfOfId: 1, ...over } });
    const textOf = (events: RunnerEvent[]) =>
      events.flatMap((e) => (e.type === 'text_delta' ? [e.text] : [])).join('');
    const run = async (input: RunnerInput, pushes: unknown[]) => {
      const es = makeEventStream();
      eventSubscribe.mockResolvedValue({ stream: es.stream });
      for (const p of pushes) es.push(p as never);
      es.push({ type: 'session.idle', properties: { sessionID: 'sess-1' } });
      const events: RunnerEvent[] = [];
      await new OpencodeRunner().stream(input, (e) => events.push(e)).done;
      return events;
    };

    it('도구가 나온 메시지의 이후 text 는 버리고, 도구 없는 다음 메시지의 답만 내보낸다(result 도 같게)', async () => {
      const events = await run(assistant(), [
        asstMsg('m1'),
        text('p1', 'm1', ''), // 실측: text part 가 빈 채로 도구보다 먼저 생긴다
        tool('t1', 'm1', 'workplace_read_chat_attachment'),
        text('p1', 'm1', 'PDF 파일을 먼저 확인하겠습니다.'),
        asstMsg('m2'),
        text('p2', 'm2', '매출은 12억입니다.'),
      ]);
      expect(textOf(events)).toBe('매출은 12억입니다.');
      expect(events.at(-1)).toMatchObject({ type: 'result', text: '매출은 12억입니다.' });
    });

    it('도구보다 먼저 나온 text 는 그대로 둔다(이미 스트리밍된 몫)', async () => {
      const events = await run(assistant(), [
        asstMsg('m1'),
        text('p1', 'm1', '확인해 볼게요.'),
        tool('t1', 'm1', 'workplace_list_events'),
        text('p1', 'm1', '확인해 볼게요. 잠시만요.'),
      ]);
      expect(textOf(events)).toBe('확인해 볼게요.');
    });

    it.each(['workplace_show_calendar', 'workplace_propose_create_event', 'mcp__workplace__show_issue_list'])(
      '결과 없이 답을 쓰는 도구(%s)와 같은 메시지의 text 는 남긴다',
      async (name) => {
        const events = await run(assistant(), [asstMsg('m1'), tool('t1', 'm1', name), text('p1', 'm1', '오늘 일정이에요.')]);
        expect(textOf(events)).toBe('오늘 일정이에요.');
      },
    );

    // WP-1408(리뷰): 반복 회차·테스트 실행은 걸러내지 않는다 — 도구를 부른 같은 단계에서 도구 뒤에 쓴 최종 답이 버려지면 결과 글을 잃는다.
    // 중간 말 덜어 내기는 run-recurring 이 도구 경계로 나눈 조각(answerChunks·lastAnswerText)으로 한다.
    it.each(['recurring', 'recurring-test'] as const)('%s 프로필은 걸러내지 않는다(도구 뒤 같은 단계의 답을 잃지 않게)', async (profile) => {
      const events = await run(
        baseInput({ mcp: { client: {} as unknown as WorkplaceApiClient, profile, onBehalfOfId: 1 } }),
        [asstMsg('m1'), tool('t1', 'm1', 'workplace_update_issue'), text('p1', 'm1', '사이클에 넣었습니다.')],
      );
      expect(textOf(events)).toBe('사이클에 넣었습니다.');
    });

    it('assistant 가 아닌 프로필은 걸러내지 않는다', async () => {
      const events = await run(
        baseInput({ mcp: { client: {} as unknown as WorkplaceApiClient, profile: 'issue', onBehalfOfId: 1 } }),
        [asstMsg('m1'), tool('t1', 'm1', 'workplace_get_issue'), text('p1', 'm1', '이슈를 확인하겠습니다.')],
      );
      expect(textOf(events)).toBe('이슈를 확인하겠습니다.');
    });

    it('서브에이전트(자식 세션) text 는 걸러내지 않는다', async () => {
      const events = await run(assistant(), [
        { type: 'session.updated', properties: { info: { id: 'sess-2', parentID: 'sess-1' } } },
        asstMsg('c1', 'sess-2'),
        tool('t1', 'c1', 'workplace_get_issue', 'sess-2'),
        text('p1', 'c1', '하위 진행', 'sess-2'),
      ]);
      expect(events).toContainEqual({ type: 'text_delta', text: '하위 진행', parentToolUseId: 'sess-2' });
    });
  });

  it('properties.delta 가 있으면 그 값을 그대로 text_delta 로 사용', async () => {
    const es = makeEventStream();
    eventSubscribe.mockResolvedValue({ stream: es.stream });
    es.push({
      type: 'message.updated',
      properties: { info: { id: 'm1', sessionID: 'sess-1', role: 'assistant', tokens: { input: 0, output: 0 } } },
    });
    es.push({
      type: 'message.part.updated',
      properties: { part: { id: 'p1', sessionID: 'sess-1', messageID: 'm1', type: 'text', text: 'Hi!' }, delta: '!!!' },
    });
    es.push({ type: 'session.idle', properties: { sessionID: 'sess-1' } });

    const runner = new OpencodeRunner();
    const events: RunnerEvent[] = [];
    const handle = runner.stream(baseInput(), (e) => events.push(e));
    await handle.done;

    expect(events[0]).toEqual({ type: 'text_delta', text: '!!!', parentToolUseId: null });
  });

  // WP-2174: reasoning-only 응답 빈 답 방어 — 모델이 답을 text 파트가 아니라 reasoning 에만 남긴 실행에서
  // session.idle 결과가 빈칸이 되지 않아야 한다(개인 비서 Gen:iA 로그인 모델의 실측 결함).
  describe('reasoning-only 응답 빈 답 방어(WP-2174)', () => {
    const asst = (id: string, sessionID = 'sess-1') => ({
      type: 'message.updated',
      properties: { info: { id, sessionID, role: 'assistant', tokens: { input: 0, output: 0 } } },
    });
    const reasoning = (id: string, messageID: string, text: string, sessionID = 'sess-1') => ({
      type: 'message.part.updated',
      properties: { part: { id, sessionID, messageID, type: 'reasoning', text } },
    });
    const text = (id: string, messageID: string, t: string, sessionID = 'sess-1') => ({
      type: 'message.part.updated',
      properties: { part: { id, sessionID, messageID, type: 'text', text: t } },
    });
    const tool = (id: string, messageID: string, name: string, sessionID = 'sess-1') => ({
      type: 'message.part.updated',
      properties: {
        part: { id, sessionID, messageID, type: 'tool', callID: id, tool: name, state: { status: 'running', input: { fileId: 1 }, time: { start: 0 } } },
      },
    });
    const run = async (pushes: unknown[], over: Partial<RunnerInput> = {}) => {
      const es = makeEventStream();
      eventSubscribe.mockResolvedValue({ stream: es.stream });
      for (const p of pushes) es.push(p as never);
      es.push({ type: 'session.idle', properties: { sessionID: 'sess-1' } });
      const events: RunnerEvent[] = [];
      await new OpencodeRunner().stream(baseInput(over), (e) => events.push(e)).done;
      return events;
    };

    it('text 파트 없이 reasoning 만 온 뒤 idle → 결과가 빈칸이 아니라 reasoning 텍스트다', async () => {
      const events = await run([
        asst('m1'),
        reasoning('r1', 'm1', '사용자 질문을 분석한다. 매출은 12억으로 보인다.'),
      ]);
      expect(events.at(-1)).toEqual({
        type: 'result',
        ok: true,
        text: '사용자 질문을 분석한다. 매출은 12억으로 보인다.',
        usage: { inputTokens: 0, outputTokens: 0 },
      });
    });

    it('같은 reasoning part 가 갱신되면 마지막(누적) 텍스트를 답으로 쓴다', async () => {
      const events = await run([
        asst('m1'),
        reasoning('r1', 'm1', '일단 생각'),
        reasoning('r1', 'm1', '일단 생각. 결론: 답은 42.'),
      ]);
      expect(events.at(-1)).toMatchObject({ type: 'result', ok: true, text: '일단 생각. 결론: 답은 42.' });
    });

    it('text 와 reasoning 이 다 있으면 기존 text 가 그대로 답이다(reasoning 을 덮지 않는다)', async () => {
      const events = await run([
        asst('m1'),
        reasoning('r1', 'm1', '생각 thoughts'),
        text('p1', 'm1', '매출은 12억입니다.'),
      ]);
      expect(events.at(-1)).toMatchObject({ type: 'result', ok: true, text: '매출은 12억입니다.' });
    });

    it('자식(서브에이전트) 세션의 reasoning 은 primary 답이 되지 않는다 — result 텍스트는 primary 글만', async () => {
      const events = await run([
        { type: 'session.created', properties: { info: { id: 'child-1', parentID: 'sess-1' } } },
        asst('c1', 'child-1'),
        reasoning('r1', 'c1', '하위 생각', 'child-1'),
      ]);
      expect(events.at(-1)).toMatchObject({ type: 'result', ok: true, text: '' });
    });

    // WP-2174 리뷰 후속: 폴백은 마지막 assistant 메시지의 reasoning 만 — 앞 단계의 도구 계획 생각이 답으로 나가면 안 된다.
    it('앞 단계의 reasoning 은 답이 되지 않는다 — 마지막 assistant 메시지에 reasoning 이 없으면 결과도 빈칸이다', async () => {
      const events = await run([
        asst('m1'),
        reasoning('r1', 'm1', '파일을 먼저 읽어 보겠다(앞 단계의 도구 계획).'),
        asst('m2'),
      ]);
      expect(events.at(-1)).toMatchObject({ type: 'result', ok: true, text: '' });
    });

    it('마지막 단계의 reasoning 은 쓰인다 — 앞 단계 reasoning 을 덮어쓴다', async () => {
      const events = await run([
        asst('m1'),
        reasoning('r1', 'm1', '앞 단계 생각.'),
        asst('m2'),
        reasoning('r2', 'm2', '결론: 답은 42.'),
      ]);
      expect(events.at(-1)).toMatchObject({ type: 'result', ok: true, text: '결론: 답은 42.' });
    });

    // WP-2174 리뷰 후속: 도구를 부른 단계(narration)의 reasoning 은 도구 결과를 보기 전에 쓴 것이라 답이 될 수 없다.
    it('narration 메시지(도구를 부른 단계)의 reasoning 은 폴백에서 빠진다 — assistant 프로필에서', async () => {
      const events = await run(
        [
          asst('m1'),
          reasoning('r1', 'm1', '이슈를 조회해 보겠다(서술 단계 생각).'),
          tool('t1', 'm1', 'mcp__workplace__get_issue'),
        ],
        { mcp: { client: {} as unknown as WorkplaceApiClient, profile: 'assistant', onBehalfOfId: 1 } },
      );
      expect(events.at(-1)).toMatchObject({ type: 'result', ok: true, text: '' });
    });
  });

  // WP-262: 실제 opencode 순서 — pending 은 인자 스트리밍 중이라 input {}, running 에서 채워진다(라이브 실측).
  it('tool part 전이(pending{}→running→completed) → running 의 실제 인자로 tool_use/tool_done + onTool 미러', async () => {
    const es = makeEventStream();
    eventSubscribe.mockResolvedValue({ stream: es.stream });
    es.push({
      type: 'message.part.updated',
      properties: {
        part: { id: 't1', sessionID: 'sess-1', messageID: 'm1', type: 'tool', callID: 'c1', tool: 'mcp__workplace__get_issue', state: { status: 'pending', input: {}, raw: '{"key":' } },
      },
    });
    es.push({
      type: 'message.part.updated',
      properties: {
        part: { id: 't1', sessionID: 'sess-1', messageID: 'm1', type: 'tool', callID: 'c1', tool: 'mcp__workplace__get_issue', state: { status: 'running', input: { key: 'ABC-1' }, time: { start: 0 } } },
      },
    });
    es.push({
      type: 'message.part.updated',
      properties: {
        part: {
          id: 't1',
          sessionID: 'sess-1',
          messageID: 'm1',
          type: 'tool',
          callID: 'c1',
          tool: 'mcp__workplace__get_issue',
          state: { status: 'completed', input: { key: 'ABC-1' }, output: '{"ok":true}', title: 't', metadata: {}, time: { start: 0, end: 1 } },
        },
      },
    });
    es.push({ type: 'session.idle', properties: { sessionID: 'sess-1' } });

    const onTool = vi.fn();
    const runner = new OpencodeRunner();
    const events: RunnerEvent[] = [];
    const handle = runner.stream(
      baseInput({ mcp: { client: {} as unknown as WorkplaceApiClient, profile: 'issue', onBehalfOfId: 1, onTool } }),
      (e) => events.push(e),
    );
    await handle.done;

    expect(events).toEqual([
      { type: 'tool_use', name: 'mcp__workplace__get_issue', input: { key: 'ABC-1' }, parentToolUseId: null },
      { type: 'tool_done' },
      { type: 'result', ok: true, text: '', usage: null },
    ]);
    expect(onTool).toHaveBeenNthCalledWith(1, { seq: 1, event: 'tool_use_start', toolName: 'mcp__workplace__get_issue', args: { key: 'ABC-1' } });
    expect(onTool).toHaveBeenNthCalledWith(2, {
      seq: 1,
      event: 'tool_result',
      toolName: 'mcp__workplace__get_issue',
      isError: false,
      result: '{"ok":true}',
    });
  });

  // WP-3188: websearch 완료 결과 글에서 출처를 뽑아 result 줄에 싣는다. 실패 결과·다른 도구는 싣지 않는다.
  it('websearch 완료 결과는 webSources 로, 오류는 없이 onTool 에 낸다', async () => {
    const es = makeEventStream();
    eventSubscribe.mockResolvedValue({ stream: es.stream });
    const output = 'Title: 문서 A\nURL: https://a.example/x\nText: 본문\n';
    for (const [id, status, extra] of [['w1', 'completed', { output }], ['w2', 'error', { error: 'boom' }]] as const) {
      es.push({ type: 'message.part.updated', properties: { part: { id, sessionID: 'sess-1', messageID: 'm1', type: 'tool', callID: id, tool: 'websearch', state: { status: 'running', input: { query: 'q' }, time: { start: 0 } } } } });
      es.push({ type: 'message.part.updated', properties: { part: { id, sessionID: 'sess-1', messageID: 'm1', type: 'tool', callID: id, tool: 'websearch', state: { status, input: { query: 'q' }, ...extra, time: { start: 0, end: 1 } } } } });
    }
    es.push({ type: 'session.idle', properties: { sessionID: 'sess-1' } });
    const onTool = vi.fn();
    await new OpencodeRunner().stream(baseInput({ mcp: { client: {} as unknown as WorkplaceApiClient, profile: 'assistant', onBehalfOfId: 1, onTool } }), () => {}).done;
    const results = onTool.mock.calls.map((c) => c[0]).filter((l) => l.event === 'tool_result');
    expect(results[0]).toMatchObject({ toolName: 'websearch', isError: false, webSources: [{ title: '문서 A', url: 'https://a.example/x' }] });
    expect(results[1]).toMatchObject({ toolName: 'websearch', isError: true });
    expect(results[1]).not.toHaveProperty('webSources');
  });

  // WP-3349: 정리 답 근거로 쓰는 result 는 websearch 만 근거 글로 바꾼다.
  it('websearch 완료 결과의 result 는 검색어와 출처를 앞에 둔 근거 글이고, 오류는 그대로다', async () => {
    const es = makeEventStream();
    eventSubscribe.mockResolvedValue({ stream: es.stream });
    const output = 'Title: 문서 A\nURL: https://a.example/x\nText: 본문\n';
    es.push({ type: 'session.created', properties: { info: { id: 'child-1', parentID: 'sess-1' } } });
    for (const [id, tool, status, extra, sessionID] of [
      ['w1', 'websearch', 'completed', { output }, 'sess-1'],
      ['w2', 'websearch', 'error', { error: 'boom' }, 'sess-1'],
      ['f1', 'webfetch', 'completed', { output }, 'sess-1'],
      ['w3', 'websearch', 'completed', { output }, 'child-1'],
    ] as const) {
      es.push({ type: 'message.part.updated', properties: { part: { id, sessionID, messageID: 'm1', type: 'tool', callID: id, tool, state: { status, input: { query: 'q' }, ...extra, time: { start: 0, end: 1 } } } } });
    }
    es.push({ type: 'session.idle', properties: { sessionID: 'sess-1' } });
    const onTool = vi.fn();
    await new OpencodeRunner().stream(baseInput({ mcp: { client: {} as unknown as WorkplaceApiClient, profile: 'assistant', onBehalfOfId: 1, onTool } }), () => {}).done;
    const results = onTool.mock.calls.map((c) => c[0]).filter((l) => l.event === 'tool_result');
    const evidence = '검색어: q\n- 문서 A — https://a.example/x\n\n문서 A\n본문';
    // 마지막은 서브에이전트(자식 세션)의 검색 — 같은 근거 글이다.
    expect(results.map((l) => l.result)).toEqual([evidence, 'boom', output, evidence]);
  });

  // WP-3188 리뷰 후속: webfetch 시작 줄 args 도 userinfo·쿼리를 뗀 주소만(sdk-runner 와 같은 규칙).
  it('webfetch 시작 줄 args 의 주소는 userinfo·쿼리를 뗀다', async () => {
    const es = makeEventStream();
    eventSubscribe.mockResolvedValue({ stream: es.stream });
    const input = { url: 'https://u:p@a.example/p?token=secret', format: 'markdown' };
    es.push({ type: 'message.part.updated', properties: { part: { id: 'f1', sessionID: 'sess-1', messageID: 'm1', type: 'tool', callID: 'f1', tool: 'webfetch', state: { status: 'running', input, time: { start: 0 } } } } });
    es.push({ type: 'session.idle', properties: { sessionID: 'sess-1' } });
    const onTool = vi.fn();
    await new OpencodeRunner().stream(baseInput({ mcp: { client: {} as unknown as WorkplaceApiClient, profile: 'assistant', onBehalfOfId: 1, onTool } }), () => {}).done;
    expect(onTool.mock.calls.map((c) => c[0]).find((l) => l.event === 'tool_use_start')).toMatchObject({ toolName: 'webfetch', args: { url: 'https://a.example/p' } });
  });

  it('도구 2개가 인터리브(A시작→B시작→A완료→B완료)돼도 각 result 의 seq 가 자신의 start 와 일치 — 프론트 useChatSession.ts 의 seq 매칭(running→done)이 순서와 무관하게 성립함을 보증', async () => {
    const es = makeEventStream();
    eventSubscribe.mockResolvedValue({ stream: es.stream });
    const toolPart = (id: string, status: 'pending' | 'running' | 'completed', extra: Record<string, unknown> = {}) => ({
      type: 'message.part.updated',
      properties: {
        part: {
          id,
          sessionID: 'sess-1',
          messageID: 'm1',
          type: 'tool',
          callID: id,
          tool: 'mcp__workplace__get_issue',
          state:
            status === 'pending'
              ? { status: 'pending', input: {}, raw: '' }
              : status === 'running'
                ? { status: 'running', input: { key: id }, time: { start: 0 } }
                : { status: 'completed', input: { key: id }, output: `{"id":"${id}"}`, title: 't', metadata: {}, time: { start: 0, end: 1 }, ...extra },
        },
      },
    });
    es.push(toolPart('a', 'pending'));
    es.push(toolPart('b', 'pending'));
    es.push(toolPart('a', 'running'));
    es.push(toolPart('b', 'running'));
    es.push(toolPart('a', 'completed'));
    es.push(toolPart('b', 'completed'));
    es.push({ type: 'session.idle', properties: { sessionID: 'sess-1' } });

    const onTool = vi.fn();
    const runner = new OpencodeRunner();
    const handle = runner.stream(
      baseInput({ mcp: { client: {} as unknown as WorkplaceApiClient, profile: 'issue', onBehalfOfId: 1, onTool } }),
      () => {},
    );
    await handle.done;

    const calls = onTool.mock.calls.map((c) => c[0]);
    const startA = calls.find((c) => c.event === 'tool_use_start' && c.args?.key === 'a');
    const resultA = calls.find((c) => c.event === 'tool_result' && c.result === '{"id":"a"}');
    const startB = calls.find((c) => c.event === 'tool_use_start' && c.args?.key === 'b');
    const resultB = calls.find((c) => c.event === 'tool_result' && c.result === '{"id":"b"}');
    expect(resultA.seq).toBe(startA.seq);
    expect(resultB.seq).toBe(startB.seq);
    expect(startA.seq).not.toBe(startB.seq);
  });

  it('session.updated 로 parentID 일치하는 자식 세션이 알려지면 그 세션의 tool part 가 드롭되지 않고 parentToolUseId 에 자식 세션 id 가 실림', async () => {
    const es = makeEventStream();
    eventSubscribe.mockResolvedValue({ stream: es.stream });
    // primary(sess-1) 가 서브에이전트에 위임 → opencode 가 parentID: 'sess-1' 인 자식 세션(sess-2) 생성.
    es.push({ type: 'session.updated', properties: { info: { id: 'sess-2', parentID: 'sess-1' } } });
    es.push({
      type: 'message.part.updated',
      properties: {
        part: { id: 'ct1', sessionID: 'sess-2', messageID: 'm2', type: 'tool', callID: 'c2', tool: 'mcp__workplace__list_issues', state: { status: 'pending', input: {}, raw: '' } },
      },
    });
    es.push({
      type: 'message.part.updated',
      properties: {
        part: {
          id: 'ct1',
          sessionID: 'sess-2',
          messageID: 'm2',
          type: 'tool',
          callID: 'c2',
          tool: 'mcp__workplace__list_issues',
          state: { status: 'completed', input: {}, output: '{"ok":true}', title: 't', metadata: {}, time: { start: 0, end: 1 } },
        },
      },
    });
    es.push({ type: 'session.idle', properties: { sessionID: 'sess-1' } });

    const runner = new OpencodeRunner();
    const events: RunnerEvent[] = [];
    const handle = runner.stream(baseInput(), (e) => events.push(e));
    await handle.done;

    expect(events).toEqual([
      { type: 'tool_use', name: 'mcp__workplace__list_issues', input: {}, parentToolUseId: 'sess-2' },
      { type: 'tool_done' },
      { type: 'result', ok: true, text: '', usage: null },
    ]);
  });

  it('parentID 가 primary 와 다른 세션은 알려진 세션에 편입되지 않아 그 세션의 part 는 계속 드롭됨', async () => {
    const es = makeEventStream();
    eventSubscribe.mockResolvedValue({ stream: es.stream });
    // 무관한 세션(parentID 없음/불일치) — 알려진 세션 집합에 들어가지 않아야 함.
    es.push({ type: 'session.updated', properties: { info: { id: 'sess-99', parentID: 'other-root' } } });
    es.push({
      type: 'message.part.updated',
      properties: { part: { id: 'p9', sessionID: 'sess-99', messageID: 'm9', type: 'text', text: 'nope' } },
    });
    es.push({ type: 'session.idle', properties: { sessionID: 'sess-1' } });

    const runner = new OpencodeRunner();
    const events: RunnerEvent[] = [];
    const handle = runner.stream(baseInput(), (e) => events.push(e));
    await handle.done;

    expect(events).toEqual([{ type: 'result', ok: true, text: '', usage: null }]);
  });

  it('primary 세션 part 는 여전히 parentToolUseId: null', async () => {
    const es = makeEventStream();
    eventSubscribe.mockResolvedValue({ stream: es.stream });
    es.push({
      type: 'message.part.updated',
      properties: {
        part: { id: 't1', sessionID: 'sess-1', messageID: 'm1', type: 'tool', callID: 'c1', tool: 'mcp__workplace__get_issue', state: { status: 'running', input: { key: 'ABC-1' }, time: { start: 0 } } },
      },
    });
    es.push({ type: 'session.idle', properties: { sessionID: 'sess-1' } });

    const runner = new OpencodeRunner();
    const events: RunnerEvent[] = [];
    const handle = runner.stream(baseInput(), (e) => events.push(e));
    await handle.done;

    expect(events[0]).toEqual({ type: 'tool_use', name: 'mcp__workplace__get_issue', input: { key: 'ABC-1' }, parentToolUseId: null });
  });

  // WP-1493: assistant 라우터가 위임(task)하면 도구 진행·확인 카드·오류가 자식 세션에서 일어난다 — UI 와 오류 처리에 닿아야 한다.
  describe('위임 자식 세션 이벤트(WP-1493)', () => {
    const toolPart = (id: string, sessionID: string, name: string, status: 'running' | 'completed', input: unknown = {}, output = '{"ok":true}') => ({
      type: 'message.part.updated',
      properties: {
        part: {
          id,
          sessionID,
          messageID: `m-${id}`,
          type: 'tool',
          callID: id,
          tool: name,
          state: status === 'running' ? { status, input, time: { start: 0 } } : { status, input, output, title: 't', metadata: {}, time: { start: 0, end: 1 } },
        },
      },
    });
    const run = async (input: RunnerInput, pushes: unknown[]) => {
      const es = makeEventStream();
      eventSubscribe.mockResolvedValue({ stream: es.stream });
      for (const p of pushes) es.push(p as never);
      es.push({ type: 'session.idle', properties: { sessionID: 'sess-1' } });
      const events: RunnerEvent[] = [];
      await new OpencodeRunner().stream(input, (e) => events.push(e)).done;
      return events;
    };

    it('자식 세션의 확인 카드 제안(propose_*)이 onTool 로 라이브 발행되고 브리지는 실행당 한 번만 등록된다', async () => {
      const onTool = vi.fn();
      const hostBridge = { onProposal: vi.fn(), onSubmitResponse: vi.fn(), onUnassignResult: vi.fn() } as unknown as HostBridge;
      const events = await run(
        baseInput({ mcp: { client: {} as unknown as WorkplaceApiClient, profile: 'assistant', onBehalfOfId: 1, hostBridge, onTool } }),
        [
          { type: 'session.created', properties: { info: { id: 'child-1', parentID: 'sess-1' } } },
          toolPart('p1', 'child-1', 'workplace_propose_delete_issue', 'running', { issueKey: 'WP-1' }),
          toolPart('p1', 'child-1', 'workplace_propose_delete_issue', 'completed', { issueKey: 'WP-1' }, '제안 카드를 올렸습니다.'),
        ],
      );
      expect(events).toContainEqual({ type: 'tool_use', name: 'workplace_propose_delete_issue', input: { issueKey: 'WP-1' }, parentToolUseId: 'child-1' });
      expect(onTool.mock.calls.map((c) => c[0])).toEqual([
        { seq: 1, event: 'tool_use_start', toolName: 'workplace_propose_delete_issue', args: { issueKey: 'WP-1' } },
        { seq: 1, event: 'tool_result', toolName: 'workplace_propose_delete_issue', isError: false, result: '제안 카드를 올렸습니다.' },
      ]);
      expect(registerBridge).toHaveBeenCalledTimes(1);
    });

    it('손자 세션(자식이 다시 만든 세션)도 알려진 세션으로 편입한다', async () => {
      const events = await run(baseInput(), [
        { type: 'session.created', properties: { info: { id: 'child-1', parentID: 'sess-1' } } },
        { type: 'session.created', properties: { info: { id: 'grand-1', parentID: 'child-1' } } },
        toolPart('g1', 'grand-1', 'workplace_update_issue', 'running', { issueKey: 'WP-2' }),
      ]);
      expect(events).toContainEqual({ type: 'tool_use', name: 'workplace_update_issue', input: { issueKey: 'WP-2' }, parentToolUseId: 'grand-1' });
    });

    it('위임 도구(task) 자체는 tool_use 로만 낸다(위임 라벨용) — onTool 도구 줄에는 싣지 않는다(Claude 경로의 Agent 와 같게)', async () => {
      vi.mocked(buildOpencodeConfig).mockReturnValueOnce({ agent: { 'issue-agent': { mode: 'subagent' } } });
      const onTool = vi.fn();
      const input = { description: '이슈 상태 변경', prompt: 'WP-1 진행중', subagent_type: 'issue-agent' };
      const events = await run(
        baseInput({ mcp: { client: {} as unknown as WorkplaceApiClient, profile: 'assistant', onBehalfOfId: 1, onTool } }),
        [toolPart('t1', 'sess-1', 'task', 'running', input), toolPart('t1', 'sess-1', 'task', 'completed', input, '하위 결과')],
      );
      expect(events).toContainEqual({ type: 'tool_use', name: 'task', input, parentToolUseId: null });
      expect(onTool).not.toHaveBeenCalled();
    });

    it('자식 세션 session.error 는 원인을 로그로 남기고 실행을 끝내지 않는다 — 위임 도구 오류를 받은 primary 가 이어서 답한다', async () => {
      const errSpy = vi.spyOn(log, 'error');
      const error = { name: 'APIError', data: { message: 'tools too long' } };
      const events = await run(baseInput(), [
        { type: 'session.created', properties: { info: { id: 'child-1', parentID: 'sess-1' } } },
        { type: 'session.error', properties: { sessionID: 'child-1', error } },
        { type: 'message.updated', properties: { info: { id: 'm9', sessionID: 'sess-1', role: 'assistant', tokens: { input: 1, output: 2 } } } },
        { type: 'message.part.updated', properties: { part: { id: 'x9', sessionID: 'sess-1', messageID: 'm9', type: 'text', text: '처리하지 못했습니다.' } } },
      ]);
      expect(errSpy).toHaveBeenCalledWith('opencode-runner', 'opencode_subsession_error', expect.objectContaining({ sessionId: 'child-1', error }));
      expect(events.at(-1)).toEqual({ type: 'result', ok: true, text: '처리하지 못했습니다.', usage: { inputTokens: 1, outputTokens: 2 } });
      errSpy.mockRestore();
    });

    // WP-1828: opencode tokens.cache.{read,write} 를 result usage 의 캐시 토큰으로 싣는다. 없으면 키 없음.
    it('tokens.cache 가 있으면 result usage 에 캐시 읽기·쓰기 토큰을 싣는다 (WP-1828)', async () => {
      const events = await run(baseInput(), [
        { type: 'message.updated', properties: { info: { id: 'm1', sessionID: 'sess-1', role: 'assistant', tokens: { input: 10, output: 5, cache: { read: 7, write: 3 } } } } },
      ]);
      expect(events.at(-1)).toMatchObject({ type: 'result', usage: { inputTokens: 10, outputTokens: 5, cacheReadTokens: 7, cacheWriteTokens: 3 } });
    });

    it('tokens.cache 가 없으면 캐시 키가 없다 (WP-1828)', async () => {
      const events = await run(baseInput(), [
        { type: 'message.updated', properties: { info: { id: 'm1', sessionID: 'sess-1', role: 'assistant', tokens: { input: 10, output: 5 } } } },
      ]);
      expect((events.at(-1) as { usage: unknown }).usage).toEqual({ inputTokens: 10, outputTokens: 5 });
    });

    // WP-1828 후속: 사용량은 마지막 메시지가 아니라 모든 메시지(자식 세션 포함)의 합. 같은 id 의 중복 갱신은 마지막 값으로 한 번만.
    it('result usage 는 주·자식 세션 모든 메시지의 합이다(같은 id 중복 갱신은 한 번만) (WP-1828)', async () => {
      const msg = (id: string, sessionID: string, tokens: Record<string, unknown>) =>
        ({ type: 'message.updated', properties: { info: { id, sessionID, role: 'assistant', tokens } } });
      const events = await run(baseInput(), [
        { type: 'session.created', properties: { info: { id: 'child-1', parentID: 'sess-1' } } },
        msg('m1', 'sess-1', { input: 1, output: 1, cache: { read: 1, write: 0 } }),
        msg('m1', 'sess-1', { input: 10, output: 5, cache: { read: 7, write: 3 } }),
        msg('c1', 'child-1', { input: 100, output: 50, cache: { read: 70, write: 30 } }),
        msg('m2', 'sess-1', { input: 1000, output: 500, cache: { read: 700, write: 300 } }),
      ]);
      expect((events.at(-1) as { usage: unknown }).usage).toEqual({
        inputTokens: 1110, outputTokens: 555, cacheReadTokens: 777, cacheWriteTokens: 333,
      });
    });

    it('result 텍스트는 라우터(primary) 글만 — 서브에이전트 글은 text_delta 로만 낸다', async () => {
      const events = await run(baseInput(), [
        { type: 'session.created', properties: { info: { id: 'child-1', parentID: 'sess-1' } } },
        { type: 'message.updated', properties: { info: { id: 'c1', sessionID: 'child-1', role: 'assistant', tokens: { input: 0, output: 0 } } } },
        { type: 'message.part.updated', properties: { part: { id: 'cp', sessionID: 'child-1', messageID: 'c1', type: 'text', text: '하위 답' } } },
        { type: 'message.updated', properties: { info: { id: 'm1', sessionID: 'sess-1', role: 'assistant', tokens: { input: 0, output: 0 } } } },
        { type: 'message.part.updated', properties: { part: { id: 'pp', sessionID: 'sess-1', messageID: 'm1', type: 'text', text: '라우터 답' } } },
      ]);
      expect(events).toContainEqual({ type: 'text_delta', text: '하위 답', parentToolUseId: 'child-1' });
      expect(events.at(-1)).toMatchObject({ type: 'result', ok: true, text: '라우터 답' });
    });

    it('오류로 끝나도 result 텍스트에 서브에이전트 글이 섞이지 않는다', async () => {
      const es = makeEventStream();
      eventSubscribe.mockResolvedValue({ stream: es.stream });
      es.push({ type: 'session.created', properties: { info: { id: 'child-1', parentID: 'sess-1' } } });
      es.push({ type: 'message.updated', properties: { info: { id: 'c1', sessionID: 'child-1', role: 'assistant', tokens: { input: 0, output: 0 } } } });
      es.push({ type: 'message.part.updated', properties: { part: { id: 'cp', sessionID: 'child-1', messageID: 'c1', type: 'text', text: '하위 답' } } });
      es.push({ type: 'session.error', properties: { sessionID: 'sess-1', error: { name: 'UnknownError' } } });
      const events: RunnerEvent[] = [];
      await expect(new OpencodeRunner().stream(baseInput(), (e) => events.push(e)).done).rejects.toThrow();
      // WP-1828: 자식 세션 메시지의 사용량도 합산에 들어간다(0 토큰이어도 사용량 객체는 생긴다).
      expect(events.at(-1)).toEqual({ type: 'result', ok: false, text: null, usage: { inputTokens: 0, outputTokens: 0 } });
    });

    it('kill() 은 primary 와 알려진 자식 세션을 모두 abort 한다(개별 실패는 무시)', async () => {
      const es = makeEventStream();
      eventSubscribe.mockResolvedValue({ stream: es.stream });
      sessionAbort.mockImplementation(async ({ path }: { path: { id: string } }) => {
        es.finish();
        if (path.id === 'child-1') throw new Error('already gone');
        return { data: true, error: undefined };
      });
      es.push({ type: 'session.created', properties: { info: { id: 'child-1', parentID: 'sess-1' } } });
      const handle = new OpencodeRunner().stream(baseInput(), () => {});
      await vi.waitFor(() => expect(eventSubscribe).toHaveBeenCalled());
      // session.created 가 처리될 때까지 기다린다(이벤트 루프 한 바퀴).
      await new Promise((r) => setTimeout(r, 10));
      handle.kill();
      await expect(handle.done).resolves.toBeUndefined();
      expect(sessionAbort.mock.calls.map((c) => (c[0] as { path: { id: string } }).path.id).sort()).toEqual(['child-1', 'sess-1']);
    });

    it('우리 서브에이전트가 아닌 이름으로 위임하면(허용 목록이 무시된 경우) 경고를 남기고 실행을 끊는다', async () => {
      vi.mocked(buildOpencodeConfig).mockReturnValueOnce({ agent: { 'issue-agent': { mode: 'subagent' } } });
      const warnSpy = vi.spyOn(log, 'warn');
      const es = makeEventStream();
      eventSubscribe.mockResolvedValue({ stream: es.stream });
      es.push(toolPart('t1', 'sess-1', 'task', 'running', { description: 'x', prompt: 'y', subagent_type: 'general' }));
      const events: RunnerEvent[] = [];
      const handle = new OpencodeRunner().stream(baseInput(), (e) => events.push(e));
      await expect(handle.done).rejects.toThrow(/unknown subagent: general/);
      expect(warnSpy).toHaveBeenCalledWith('opencode-runner', 'opencode_unknown_subagent', expect.objectContaining({ subagentType: 'general' }));
      expect(sessionAbort).toHaveBeenCalledWith(expect.objectContaining({ path: { id: 'sess-1' } }));
      expect(events.at(-1)).toMatchObject({ type: 'result', ok: false });
      warnSpy.mockRestore();
    });

    it('무관한 세션의 session.error 는 무시한다', async () => {
      const errSpy = vi.spyOn(log, 'error');
      const events = await run(baseInput(), [{ type: 'session.error', properties: { sessionID: 'other', error: { name: 'UnknownError' } } }]);
      expect(events.at(-1)).toMatchObject({ type: 'result', ok: true });
      expect(errSpy).not.toHaveBeenCalledWith('opencode-runner', 'opencode_subsession_error', expect.anything());
      errSpy.mockRestore();
    });
  });

  // WP-1493: 모델에 넘기는 도구 수를 실행마다 남긴다 — 128개 상한 같은 회귀가 로그에 바로 보이게.
  it('실행마다 primary 와 서브에이전트에 싣는 도구 수를 로그로 남긴다', async () => {
    const infoSpy = vi.spyOn(log, 'info');
    vi.mocked(buildOpencodeConfig).mockReturnValueOnce({
      agent: {
        primary: { mode: 'primary', tools: { '*': false, task: true, workplace_list_issues: true } },
        'issue-agent': { mode: 'subagent', tools: { '*': false, workplace_update_issue: true, workplace_get_issue_detail: true } },
        general: { disable: true },
      },
    });
    const es = makeEventStream();
    eventSubscribe.mockResolvedValue({ stream: es.stream });
    es.push({ type: 'session.idle', properties: { sessionID: 'sess-1' } });
    await new OpencodeRunner().stream(baseInput({ requestId: 'r-1' }), () => {}).done;
    expect(infoSpy).toHaveBeenCalledWith('opencode-runner', 'opencode_tool_count', {
      requestId: 'r-1',
      profile: null,
      primary: 2,
      primaryWildcard: false,
      subagentMax: 2,
    });
    infoSpy.mockRestore();
  });

  it('primary 가 와일드카드면 도구 수는 null(모름)로 남기고 primaryWildcard 로 표시한다', async () => {
    const infoSpy = vi.spyOn(log, 'info');
    vi.mocked(buildOpencodeConfig).mockReturnValueOnce({ agent: { primary: { mode: 'primary', tools: { '*': false, 'workplace*': true } } } });
    const es = makeEventStream();
    eventSubscribe.mockResolvedValue({ stream: es.stream });
    es.push({ type: 'session.idle', properties: { sessionID: 'sess-1' } });
    await new OpencodeRunner().stream(baseInput(), () => {}).done;
    expect(infoSpy).toHaveBeenCalledWith('opencode-runner', 'opencode_tool_count', expect.objectContaining({ primary: null, primaryWildcard: true, subagentMax: null }));
    infoSpy.mockRestore();
  });

  // WP-262: pending(input {}) 만으로는 시작을 내지 않는다 — 빈 인자 카드·로그가 남지 않게.
  it('pending 만 온 도구는 시작 이벤트를 내지 않는다', async () => {
    const es = makeEventStream();
    eventSubscribe.mockResolvedValue({ stream: es.stream });
    es.push({
      type: 'message.part.updated',
      properties: {
        part: { id: 't1', sessionID: 'sess-1', messageID: 'm1', type: 'tool', callID: 'c1', tool: 'mcp__workplace__get_issue', state: { status: 'pending', input: {}, raw: '' } },
      },
    });
    es.push({ type: 'session.idle', properties: { sessionID: 'sess-1' } });

    const onTool = vi.fn();
    const events: RunnerEvent[] = [];
    await new OpencodeRunner().stream(
      baseInput({ mcp: { client: {} as unknown as WorkplaceApiClient, profile: 'issue', onBehalfOfId: 1, onTool } }),
      (e) => events.push(e),
    ).done;

    expect(events).toEqual([{ type: 'result', ok: true, text: '', usage: null }]);
    expect(onTool).not.toHaveBeenCalled();
  });

  // WP-262: running 을 건너뛰고 바로 끝난 도구(예: 입력 검증 오류)도 시작→결과 짝이 맞아야 한다.
  it('pending 에서 바로 error 로 끝나면 종료 시점 인자로 시작을 먼저 내고 같은 seq 로 결과를 낸다', async () => {
    const es = makeEventStream();
    eventSubscribe.mockResolvedValue({ stream: es.stream });
    const part = (state: Record<string, unknown>) => ({
      type: 'message.part.updated',
      properties: { part: { id: 't1', sessionID: 'sess-1', messageID: 'm1', type: 'tool', callID: 'c1', tool: 'mcp__workplace__get_issue', state } },
    });
    es.push(part({ status: 'pending', input: {}, raw: '' }));
    es.push(part({ status: 'error', input: { key: 'X' }, error: 'bad input', time: { start: 0, end: 1 } }));
    es.push({ type: 'session.idle', properties: { sessionID: 'sess-1' } });

    const onTool = vi.fn();
    const events: RunnerEvent[] = [];
    await new OpencodeRunner().stream(
      baseInput({ mcp: { client: {} as unknown as WorkplaceApiClient, profile: 'issue', onBehalfOfId: 1, onTool } }),
      (e) => events.push(e),
    ).done;

    expect(events.slice(0, 2)).toEqual([
      { type: 'tool_use', name: 'mcp__workplace__get_issue', input: { key: 'X' }, parentToolUseId: null },
      { type: 'tool_done' },
    ]);
    expect(onTool.mock.calls.map((c) => c[0])).toEqual([
      { seq: 1, event: 'tool_use_start', toolName: 'mcp__workplace__get_issue', args: { key: 'X' } },
      { seq: 1, event: 'tool_result', toolName: 'mcp__workplace__get_issue', isError: true, result: 'bad input' },
    ]);
  });

  it('session.error → done 이 reject', async () => {
    const es = makeEventStream();
    eventSubscribe.mockResolvedValue({ stream: es.stream });
    es.push({ type: 'session.error', properties: { sessionID: 'sess-1', error: { name: 'UnknownError', data: { message: 'boom' } } } });

    const runner = new OpencodeRunner();
    const events: RunnerEvent[] = [];
    const handle = runner.stream(baseInput(), (e) => events.push(e));
    await expect(handle.done).rejects.toThrow();
    expect(events).toEqual([{ type: 'result', ok: false, text: null, usage: null }]);
  });

  it('session.error 의 원본 오류를 cause 로 남겨 PROVIDER_RATE 로 분류된다(WP-1347)', async () => {
    const es = makeEventStream();
    eventSubscribe.mockResolvedValue({ stream: es.stream });
    const error = { name: 'APIError', data: { statusCode: 429, message: 'rate limited' } };
    es.push({ type: 'session.error', properties: { sessionID: 'sess-1', error } });

    const runner = new OpencodeRunner();
    const handle = runner.stream(baseInput(), () => {});
    const err = await handle.done.catch((e: unknown) => e);
    expect((err as Error).cause).toBe(error);
    expect((err as Error).message).toContain('rate limited');
    expect(classifyProviderError(err)).toBe('PROVIDER_RATE');
  });

  // WP-250: 컨텍스트 압축(compaction) — opencode 1.17.18 라이브 실측(이미지 쪽 보기 24장 실행)의 이벤트 순서를 그대로 옮겼다.
  describe('컨텍스트 압축(WP-250)', () => {
    const assistant = (id: string, extra: Record<string, unknown> = {}, tokens = { input: 0, output: 0 }) => ({
      type: 'message.updated',
      properties: { info: { id, sessionID: 'sess-1', role: 'assistant', mode: 'primary', tokens, ...extra } },
    });
    const user = (id: string) => ({ type: 'message.updated', properties: { info: { id, sessionID: 'sess-1', role: 'user' } } });
    const text = (messageID: string, t: string, extra: Record<string, unknown> = {}) => ({
      type: 'message.part.updated',
      properties: { part: { id: `${messageID}-t`, sessionID: 'sess-1', messageID, type: 'text', text: t, ...extra } },
    });
    // 압축 요약 메시지 — opencode 는 summary·mode 'compaction' 표시가 달린 message.updated 를 요약 text 보다 먼저 낸다.
    const summaryMessage = (id: string, tokens = { input: 0, output: 0 }) => assistant(id, { summary: true, mode: 'compaction' }, tokens);
    const compactedTail = (summaryId: string, tokens = { input: 0, output: 0 }) => [
      user('u-compact'),
      summaryMessage(summaryId, tokens),
      text(summaryId, '## Objective\n- Read pages 1–24 ...'),
      user('u-continue'),
      text('u-continue', 'Continue if you have next steps, or stop and ask for clarification if you are unsure how to proceed.', { synthetic: true }),
      { type: 'session.compacted', properties: { sessionID: 'sess-1' } },
    ];

    async function run(events: unknown[]) {
      const es = makeEventStream();
      eventSubscribe.mockResolvedValue({ stream: es.stream });
      for (const e of events) es.push(e);
      const out: RunnerEvent[] = [];
      const handle = new OpencodeRunner().stream(baseInput(), (e) => out.push(e));
      return { handle, out };
    }

    it('한도에 닿아 미리 압축하면 요약 text 는 답으로 내보내지 않고 이어진 답만 낸다(요약 메시지의 토큰은 과금되는 모델 호출이라 사용량 합에 넣는다)', async () => {
      const { handle, out } = await run([
        assistant('m1', {}, { input: 805, output: 39 }),
        ...compactedTail('m-sum', { input: 300, output: 30 }),
        assistant('m2', {}, { input: 6610, output: 29 }),
        text('m2', 'P1, P2, P3'),
        { type: 'session.idle', properties: { sessionID: 'sess-1' } },
      ]);
      await handle.done;
      expect(out).toEqual([
        { type: 'text_delta', text: 'P1, P2, P3', parentToolUseId: null },
        { type: 'result', ok: true, text: 'P1, P2, P3', usage: { inputTokens: 7715, outputTokens: 98 } },
      ]);
    });

    it('provider 가 한도 초과로 거절하면(ContextOverflowError session.error) 실행을 끝내지 않고 압축 뒤 이어진 답을 낸다', async () => {
      const { handle, out } = await run([
        assistant('m1', {}, { input: 22600, output: 20 }),
        {
          type: 'session.error',
          properties: {
            sessionID: 'sess-1',
            error: { name: 'ContextOverflowError', data: { message: "Bad Request: This model's maximum context length is 32768 tokens." } },
          },
        },
        ...compactedTail('m-sum'),
        assistant('m2', {}, { input: 1000, output: 20 }),
        text('m2', 'FINAL'),
        { type: 'session.idle', properties: { sessionID: 'sess-1' } },
      ]);
      await handle.done;
      expect(out).toEqual([
        { type: 'text_delta', text: 'FINAL', parentToolUseId: null },
        { type: 'result', ok: true, text: 'FINAL', usage: { inputTokens: 23600, outputTokens: 40 } },
      ]);
    });

    it('한도 초과 뒤 압축이 끝나지 못하면(session.compacted 없이 idle) 오류로 끝낸다', async () => {
      const { handle, out } = await run([
        { type: 'session.error', properties: { sessionID: 'sess-1', error: { name: 'ContextOverflowError', data: { message: 'too long' } } } },
        user('u-compact'),
        summaryMessage('m-sum'),
        { type: 'session.idle', properties: { sessionID: 'sess-1' } },
      ]);
      await expect(handle.done).rejects.toThrow('opencode session.error');
      expect(out).toEqual([{ type: 'result', ok: false, text: null, usage: { inputTokens: 0, outputTokens: 0 } }]);
    });
  });

  it('timeout → RunnerLimitError(kind=timeout) 로 reject — 호출자가 부분 결과로 마무리할 수 있게', async () => {
    const es = makeEventStream();
    eventSubscribe.mockResolvedValue({ stream: es.stream });
    // abort 요청 시 스트림 종료(실제 opencode 가 세션 abort 로 스트림을 끊는 상황 근사)
    sessionAbort.mockImplementation(async () => {
      es.finish();
      return { data: true, error: undefined };
    });

    const runner = new OpencodeRunner();
    const handle = runner.stream(baseInput({ timeoutMs: 30 }), () => {});
    await expect(handle.done).rejects.toMatchObject({ name: 'RunnerLimitError', kind: 'timeout' });
  });

  it('kill() 은 abort 요청 후 정상 resolve', async () => {
    const es = makeEventStream();
    eventSubscribe.mockResolvedValue({ stream: es.stream });
    // abort 호출 시 스트림 종료(실제 opencode 가 세션 종료로 스트림을 끊는 상황을 근사)
    sessionAbort.mockImplementation(async () => {
      es.finish();
      return { data: true, error: undefined };
    });

    const runner = new OpencodeRunner();
    const events: RunnerEvent[] = [];
    const handle = runner.stream(baseInput(), (e) => events.push(e));
    // session.create/event.subscribe 가 끝나 client/sessionId 준비될 때까지 대기 후 kill
    // (그 전에 kill 하면 abort 대상 client 가 아직 없어 요청 자체가 no-op 이 됨).
    await vi.waitFor(() => expect(eventSubscribe).toHaveBeenCalled());
    handle.kill();
    await expect(handle.done).resolves.toBeUndefined();
    expect(events).toEqual([]);
  });

  // WP-236: 첨부 읽기 실행은 인스턴스 디렉터리를 첨부 루트로 고정해 read 를 그 안으로 가둔다.
  it('allowFileRead=true 면 session.create/event.subscribe/promptAsync/abort 에 첨부 루트 directory 를 넘긴다', async () => {
    const es = makeEventStream();
    eventSubscribe.mockResolvedValue({ stream: es.stream });
    sessionAbort.mockImplementation(async () => es.finish());

    const runner = new OpencodeRunner();
    const handle = runner.stream(baseInput({ allowFileRead: true }), () => {});
    await vi.waitFor(() => expect(sessionPromptAsync).toHaveBeenCalled());
    handle.kill();
    await handle.done;

    const query = { directory: '/att-root/3' }; // baseInput agentId=3 — 에이전트별 루트
    expect(sessionCreate).toHaveBeenCalledWith({ body: { title: 'workplace-ai-agent' }, query });
    expect(eventSubscribe).toHaveBeenCalledWith({ query });
    expect(sessionPromptAsync).toHaveBeenCalledWith(expect.objectContaining({ query }));
    expect(sessionAbort).toHaveBeenCalledWith({ path: { id: 'sess-1' }, query });
  });

  // WP-244: 실행 폴더가 있으면 에이전트 루트 대신 그 폴더로 좁혀, 같은 에이전트의 다른 스레드 첨부가 보이지 않게 한다.
  it('allowFileRead=true + cwd 면 실행 폴더를 directory 로 넘긴다', async () => {
    const es = makeEventStream();
    eventSubscribe.mockResolvedValue({ stream: es.stream });
    es.push({ type: 'session.idle', properties: { sessionID: 'sess-1' } });

    await new OpencodeRunner().stream(baseInput({ allowFileRead: true, cwd: '/att-root/3/chat-agent-5-x' }), () => {}).done;

    const query = { directory: '/att-root/3/chat-agent-5-x' };
    expect(sessionCreate).toHaveBeenCalledWith({ body: { title: 'workplace-ai-agent' }, query });
    expect(sessionPromptAsync).toHaveBeenCalledWith(expect.objectContaining({ query }));
  });

  it('allowFileRead 미지정이면 directory 없이 서버 기본 디렉터리를 쓴다', async () => {
    const es = makeEventStream();
    eventSubscribe.mockResolvedValue({ stream: es.stream });
    es.push({ type: 'session.idle', properties: { sessionID: 'sess-1' } });

    await new OpencodeRunner().stream(baseInput(), () => {}).done;

    expect(sessionCreate).toHaveBeenCalledWith({ body: { title: 'workplace-ai-agent' }, query: undefined });
    expect(eventSubscribe).toHaveBeenCalledWith({ query: undefined });
  });

  // WP-2801: 제목 없는 세션은 첫 프롬프트에서 제목 생성 요청을 모델에 하나 더 보낸다 — 제목을 넘겨 낭비를 막는다.
  it('session.create 에 제목(body.title)을 넘긴다', async () => {
    const es = makeEventStream();
    eventSubscribe.mockResolvedValue({ stream: es.stream });
    es.push({ type: 'session.idle', properties: { sessionID: 'sess-1' } });

    await new OpencodeRunner().stream(baseInput(), () => {}).done;

    expect(sessionCreate).toHaveBeenCalledWith({ body: { title: 'workplace-ai-agent' }, query: undefined });
  });

  it('promptAsync 를 splitOpencodeModel 결과 + agent:primary + userMessage 로 호출', async () => {
    const es = makeEventStream();
    eventSubscribe.mockResolvedValue({ stream: es.stream });
    es.push({ type: 'session.idle', properties: { sessionID: 'sess-1' } });

    const runner = new OpencodeRunner();
    const handle = runner.stream(baseInput({ userMessage: '안녕' }), () => {});
    await handle.done;

    expect(sessionPromptAsync).toHaveBeenCalledWith({
      path: { id: 'sess-1' },
      body: {
        agent: 'primary',
        model: { providerID: 'openai', modelID: 'gpt-5' },
        parts: [{ type: 'text', text: '안녕' }],
      },
    });
  });
});

describe('OpencodeRunner 생각의 깊이(WP-1322)', () => {
  const idle = () => {
    const es = makeEventStream();
    eventSubscribe.mockResolvedValue({ stream: es.stream });
    es.push({ type: 'session.idle', properties: { sessionID: 'sess-1' } });
  };
  const lastConfigInput = () => vi.mocked(buildOpencodeConfig).mock.calls.at(-1)![0];

  it('캐시에 없으면 고른 단계로 reasoning 을 선언해 띄우고, 그 실행 서버에 물어 받은 variant 를 싣는다(조회용 서버를 따로 띄우지 않는다)', async () => {
    idle();
    await new OpencodeRunner().stream(baseInput({ userMessage: '안녕', thinkingEffort: 'medium' }), () => {}).done;

    expect(lastConfigInput().thinkingEffort).toBe('medium');
    expect(opencodeVariantFor).toHaveBeenCalledWith(expect.objectContaining({ client: expect.anything() }), {
      npm: undefined,
      providerId: 'openai',
      modelID: 'gpt-5',
      level: 'medium',
    });
    expect(createIsolatedOpencode).toHaveBeenCalledTimes(1);
    expect(sessionPromptAsync).toHaveBeenCalledWith({
      path: { id: 'sess-1' },
      body: {
        agent: 'primary',
        model: { providerID: 'openai', modelID: 'gpt-5' },
        parts: [{ type: 'text', text: '안녕' }],
        variant: 'medium',
      },
    });
  });

  it('실행 서버가 그 단계를 받지 않는다고 답하면 variant 를 싣지 않는다', async () => {
    idle();
    opencodeVariantFor.mockResolvedValueOnce(undefined as never);
    await new OpencodeRunner().stream(baseInput({ thinkingEffort: 'max' }), () => {}).done;
    expect(sessionPromptAsync.mock.calls[0][0].body).not.toHaveProperty('variant');
  });

  it('캐시가 단계를 알면 config 전에 바로 아래 받는 단계로 맞춘다', async () => {
    idle();
    cachedOpencodeEfforts.mockReturnValueOnce(['low', 'high']);
    await new OpencodeRunner().stream(baseInput({ thinkingEffort: 'max' }), () => {}).done;
    expect(lastConfigInput().thinkingEffort).toBe('high');
    expect(opencodeVariantFor.mock.calls.at(-1)![1]).toMatchObject({ level: 'high' });
  });

  it('캐시가 받는 단계가 없다고 알면 reasoning 도 선언하지 않고 묻지도 않는다', async () => {
    idle();
    cachedOpencodeEfforts.mockReturnValueOnce([]);
    await new OpencodeRunner().stream(baseInput({ thinkingEffort: 'max' }), () => {}).done;
    expect(lastConfigInput().thinkingEffort).toBeUndefined();
    expect(opencodeVariantFor).not.toHaveBeenCalled();
    expect(sessionPromptAsync.mock.calls[0][0].body).not.toHaveProperty('variant');
  });

  it('effort 만 있으면(opencode 는 무시) variant 를 싣지 않고 확인도 하지 않는다', async () => {
    idle();
    await new OpencodeRunner().stream(baseInput({ effort: 'low' }), () => {}).done;
    expect(sessionPromptAsync.mock.calls[0][0].body).not.toHaveProperty('variant');
    expect(opencodeVariantFor).not.toHaveBeenCalled();
  });
});

describe('OpencodeRunner.collect', () => {
  it('stream 을 내부 소비해 RunnerEvent[] 반환', async () => {
    const es = makeEventStream();
    eventSubscribe.mockResolvedValue({ stream: es.stream });
    es.push({ type: 'session.idle', properties: { sessionID: 'sess-1' } });

    const runner = new OpencodeRunner();
    const events = await runner.collect(baseInput());
    expect(events).toEqual([{ type: 'result', ok: true, text: '', usage: null }]);
  });
});

describe('registerBridge/releaseBridge 페어링', () => {
  it('hostBridge 있으면 성공 경로에서 register/release 각 정확히 1회, 같은 runId', async () => {
    const es = makeEventStream();
    eventSubscribe.mockResolvedValue({ stream: es.stream });
    es.push({ type: 'session.idle', properties: { sessionID: 'sess-1' } });
    const bridge: HostBridge = { onProposal: vi.fn(), onSubmitResponse: vi.fn(), onUnassignResult: vi.fn() };

    const runner = new OpencodeRunner();
    const handle = runner.stream(
      baseInput({ mcp: { client: {} as unknown as WorkplaceApiClient, profile: 'messaging', onBehalfOfId: 1, hostBridge: bridge } }),
      () => {},
    );
    await handle.done;

    expect(registerBridge).toHaveBeenCalledOnce();
    expect(releaseBridge).toHaveBeenCalledOnce();
    const runId = registerBridge.mock.calls[0][0];
    expect(releaseBridge.mock.calls[0][0]).toBe(runId);
    expect(registerBridge.mock.calls[0][1]).toBe(bridge);
  });

  it('session.error 경로에서도 register/release 페어링 유지', async () => {
    const es = makeEventStream();
    eventSubscribe.mockResolvedValue({ stream: es.stream });
    es.push({ type: 'session.error', properties: { sessionID: 'sess-1' } });
    const bridge: HostBridge = { onProposal: vi.fn(), onSubmitResponse: vi.fn(), onUnassignResult: vi.fn() };

    const runner = new OpencodeRunner();
    const handle = runner.stream(
      baseInput({ mcp: { client: {} as unknown as WorkplaceApiClient, profile: 'messaging', onBehalfOfId: 1, hostBridge: bridge } }),
      () => {},
    );
    await expect(handle.done).rejects.toThrow();

    expect(registerBridge).toHaveBeenCalledOnce();
    expect(releaseBridge).toHaveBeenCalledOnce();
  });

  it('kill() 경로에서도 register/release 페어링 유지', async () => {
    const es = makeEventStream();
    eventSubscribe.mockResolvedValue({ stream: es.stream });
    sessionAbort.mockImplementation(async () => {
      es.finish();
      return { data: true, error: undefined };
    });
    const bridge: HostBridge = { onProposal: vi.fn(), onSubmitResponse: vi.fn(), onUnassignResult: vi.fn() };

    const runner = new OpencodeRunner();
    const handle = runner.stream(
      baseInput({ mcp: { client: {} as unknown as WorkplaceApiClient, profile: 'messaging', onBehalfOfId: 1, hostBridge: bridge } }),
      () => {},
    );
    await vi.waitFor(() => expect(eventSubscribe).toHaveBeenCalled());
    handle.kill();
    await handle.done;

    expect(registerBridge).toHaveBeenCalledOnce();
    expect(releaseBridge).toHaveBeenCalledOnce();
  });

  it('hostBridge 없으면 register/release 둘 다 호출 안 함', async () => {
    const es = makeEventStream();
    eventSubscribe.mockResolvedValue({ stream: es.stream });
    es.push({ type: 'session.idle', properties: { sessionID: 'sess-1' } });

    const runner = new OpencodeRunner();
    const handle = runner.stream(baseInput(), () => {});
    await handle.done;

    expect(registerBridge).not.toHaveBeenCalled();
    expect(releaseBridge).not.toHaveBeenCalled();
  });
});

describe('opencode 서버 정리', () => {
  it('idle 성공 경로에서도 server.close() 로 자식 프로세스를 정리', async () => {
    const es = makeEventStream();
    eventSubscribe.mockResolvedValue({ stream: es.stream });
    es.push({ type: 'session.idle', properties: { sessionID: 'sess-1' } });

    const runner = new OpencodeRunner();
    const handle = runner.stream(baseInput(), () => {});
    await handle.done;

    expect(serverClose).toHaveBeenCalledOnce();
  });
});

describe('OpencodeRunner 웜 캐시 통합', () => {
  // WP-55: 하위 에이전트 프롬프트(=opencode config)에 사용자 메모리가 실리므로, 재사용 서버면 다른 사용자에게 섞인다 — 매번 새로 스폰해야 한다.
  it("profile='assistant' + subagentPromptSuffix(hostBridge·homeSessionId 없음)도 풀을 거치지 않는다", async () => {
    const es = makeEventStream();
    eventSubscribe.mockResolvedValue({ stream: es.stream });
    es.push({ type: 'session.idle', properties: { sessionID: 'sess-1' } });
    await new OpencodeRunner()
      .stream(
        baseInput({
          subagentPromptSuffix: '\n\n## 사용자 메모리',
          mcp: { client: {} as unknown as WorkplaceApiClient, profile: 'assistant', onBehalfOfId: 1 },
        }),
        () => {},
      )
      .done;
    expect(acquireServer).not.toHaveBeenCalled();
    expect(serverClose).toHaveBeenCalledOnce();
  });

  // WP-55: 홈 채팅 실행 모양(hostBridge + homeSessionId + 메모리 접미사) 그대로 — 웜 풀 제외 전제를 고정한다(스펙 §4).
  it('홈 채팅 실행(hostBridge·homeSessionId·메모리 접미사)은 풀을 거치지 않는다', async () => {
    const es = makeEventStream();
    eventSubscribe.mockResolvedValue({ stream: es.stream });
    es.push({ type: 'session.idle', properties: { sessionID: 'sess-1' } });
    const hostBridge = { onProposal: vi.fn(), onSubmitResponse: vi.fn(), onUnassignResult: vi.fn() };
    await new OpencodeRunner()
      .stream(
        baseInput({
          allowSubagents: true,
          subagentPromptSuffix: '\n\n## 사용자 메모리',
          mcp: {
            client: {} as unknown as WorkplaceApiClient,
            profile: 'assistant',
            onBehalfOfId: 1,
            hostBridge,
            homeSessionId: '3f1c2a4e-8b7d-4c1e-9f2a-6d5b4c3a2e1f',
          },
        }),
        () => {},
      )
      .done;
    expect(acquireServer).not.toHaveBeenCalled();
  });

  it("profile='issue' 는 acquireServer 를 agentId:profile:onBehalfOfId:model 키로 호출하고, 종료 시 releaseServer 를 같은 키로 호출한다", async () => {
    const es = makeEventStream();
    eventSubscribe.mockResolvedValue({ stream: es.stream });
    es.push({ type: 'session.idle', properties: { sessionID: 'sess-1' } });

    const runner = new OpencodeRunner();
    const handle = runner.stream(
      baseInput({ agentId: 7, model: 'openai/gpt-5', mcp: { client: {} as unknown as WorkplaceApiClient, profile: 'issue', onBehalfOfId: 42 } }),
      () => {},
    );
    await handle.done;

    const expectedKey = `7:issue:42:-:openai/gpt-5:true:${SYS_KEY}`;
    expect(acquireServer).toHaveBeenCalledWith(expectedKey, expect.any(Function));
    expect(releaseServer).toHaveBeenCalledWith(expectedKey);
    expect(serverClose).not.toHaveBeenCalled(); // 풀 대상이므로 서버 자체는 닫지 않음
  });

  // WP-1368: 시스템 프롬프트(AI 별 지시 포함)는 스폰 때 config 에 고정된다 — 지시를 고치면 옛 서버를 재사용하지 않아야 한다.
  it('시스템 프롬프트가 다르면 풀 키가 달라지고, 같으면 같은 키로 재사용한다(WP-1368)', async () => {
    const mcp = { client: {} as unknown as WorkplaceApiClient, profile: 'issue' as const, onBehalfOfId: 42 };
    const runWith = async (systemPrompt: string) => {
      const es = makeEventStream();
      eventSubscribe.mockResolvedValue({ stream: es.stream });
      es.push({ type: 'session.idle', properties: { sessionID: 'sess-1' } });
      await new OpencodeRunner().stream(baseInput({ agentId: 7, model: 'openai/gpt-5', mcp, systemPrompt }), () => {}).done;
    };

    await runWith('sys\n\n## 이 AI 의 지시\n옛 지시');
    await runWith('sys\n\n## 이 AI 의 지시\n옛 지시');
    await runWith('sys\n\n## 이 AI 의 지시\n새 지시');

    const keys = acquireServer.mock.calls.map((c) => c[0]);
    expect(keys).toHaveLength(3);
    expect(keys[0]).toBe(keys[1]); // 같은 프롬프트 → 같은 키(웜 서버 재사용)
    expect(keys[2]).not.toBe(keys[0]); // 지시가 바뀌면 → 다른 키(새 서버)
    expect(keys[2]).toBe(`7:issue:42:-:openai/gpt-5:true:${promptKey('sys\n\n## 이 AI 의 지시\n새 지시')}`);
  });

  // WP-259: 테넌트는 stdio MCP env 로 고정되므로 같은 사용자라도 테넌트가 다르면 다른 서버를 써야 한다.
  it('mcp.onBehalfOfTenantId 를 풀 키에 넣는다(WP-259)', async () => {
    const es = makeEventStream();
    eventSubscribe.mockResolvedValue({ stream: es.stream });
    es.push({ type: 'session.idle', properties: { sessionID: 'sess-1' } });

    const mcp = { client: {} as unknown as WorkplaceApiClient, profile: 'issue' as const, onBehalfOfId: 42, onBehalfOfTenantId: 5 };
    await new OpencodeRunner().stream(baseInput({ agentId: 7, model: 'openai/gpt-5', mcp }), () => {}).done;

    expect(acquireServer).toHaveBeenCalledWith(`7:issue:42:5:openai/gpt-5:true:${SYS_KEY}`, expect.any(Function));
  });

  // WP-1816: add_issue_chat 을 싣는지(MCP_RECURRING_SELF)도 env 로 고정되므로 AI 자신 신원 실행은 키를 나눈다.
  it('mcp.recurringSelfIdentity 를 풀 키에 넣는다(WP-1816)', async () => {
    const es = makeEventStream();
    eventSubscribe.mockResolvedValue({ stream: es.stream });
    es.push({ type: 'session.idle', properties: { sessionID: 'sess-1' } });

    const mcp = { client: {} as unknown as WorkplaceApiClient, profile: 'recurring' as const, onBehalfOfId: 7, recurringSelfIdentity: true };
    await new OpencodeRunner().stream(baseInput({ agentId: 7, model: 'openai/gpt-5', mcp }), () => {}).done;

    expect(acquireServer).toHaveBeenCalledWith(`7:recurring:7:-:openai/gpt-5:true:self:${SYS_KEY}`, expect.any(Function));
  });

  // WP-3187: websearch 열림 여부는 config 에 고정되므로 allowWebSearch 만 다른 실행은 다른 웜 서버를 써야 한다.
  it('allowWebSearch 가 다르면 풀 키가 달라진다(WP-3187)', async () => {
    const mcp = { client: {} as unknown as WorkplaceApiClient, profile: 'issue' as const, onBehalfOfId: 42 };
    const runWith = async (allowWebSearch: boolean) => {
      const es = makeEventStream();
      eventSubscribe.mockResolvedValue({ stream: es.stream });
      es.push({ type: 'session.idle', properties: { sessionID: 'sess-1' } });
      await new OpencodeRunner().stream(baseInput({ agentId: 7, model: 'openai/gpt-5', mcp, allowWebSearch }), () => {}).done;
    };
    await runWith(false);
    await runWith(true);
    const keys = acquireServer.mock.calls.map((c) => c[0]);
    expect(keys).toHaveLength(2);
    expect(keys[0]).not.toBe(keys[1]);
    expect(keys[1]).toBe(`7:issue:42:-:openai/gpt-5:true:web:${SYS_KEY}`);
  });

  it('vision 판단 결과를 config 에 넘기고 풀 키에도 반영한다(WP-241)', async () => {
    resolveOpencodeModelSettings.mockResolvedValueOnce({ vision: false, limit: undefined });
    const es = makeEventStream();
    eventSubscribe.mockResolvedValue({ stream: es.stream });
    es.push({ type: 'session.idle', properties: { sessionID: 'sess-1' } });

    const input = baseInput({ agentId: 7, model: 'openai/gpt-5', mcp: { client: {} as unknown as WorkplaceApiClient, profile: 'issue', onBehalfOfId: 42 } });
    await new OpencodeRunner().stream(input, () => {}).done;

    expect(resolveOpencodeModelSettings).toHaveBeenCalledWith(
      (input.credential as { payload: unknown }).payload,
      'openai/gpt-5',
      undefined,
    );
    expect(buildOpencodeConfig).toHaveBeenCalledWith(input, expect.any(String), expect.any(Array), { vision: false, limit: undefined });
    expect(acquireServer).toHaveBeenCalledWith(`7:issue:42:-:openai/gpt-5:false:${SYS_KEY}`, expect.any(Function));
  });

  // WP-250: provider /models 의 컨텍스트 한도가 있으면 config 의 모델 limit 으로 넘기고, 같은 한도의 서버만 재사용하도록 풀 키에 넣는다.
  it('모델 한도를 config 에 넘기고 풀 키에도 반영한다(WP-250)', async () => {
    resolveOpencodeModelSettings.mockResolvedValueOnce({ vision: true, limit: { context: 262128, output: 131072 } });
    const es = makeEventStream();
    eventSubscribe.mockResolvedValue({ stream: es.stream });
    es.push({ type: 'session.idle', properties: { sessionID: 'sess-1' } });

    const input = baseInput({ agentId: 7, model: 'openai/gpt-5', mcp: { client: {} as unknown as WorkplaceApiClient, profile: 'issue', onBehalfOfId: 42 } });
    await new OpencodeRunner().stream(input, () => {}).done;

    // 비전·한도는 한 번의 판단(같은 /models 조회)으로 얻는다.
    expect(resolveOpencodeModelSettings).toHaveBeenCalledOnce();
    expect(buildOpencodeConfig).toHaveBeenCalledWith(input, expect.any(String), expect.any(Array), {
      vision: true,
      limit: { context: 262128, output: 131072 },
    });
    expect(acquireServer).toHaveBeenCalledWith(`7:issue:42:-:openai/gpt-5:true:262128/131072:${SYS_KEY}`, expect.any(Function));
  });

  it('호출자가 판단한 opencodeVision 을 넘기면 그 값을 판단에 넘겨 config 에 쓴다', async () => {
    const es = makeEventStream();
    eventSubscribe.mockResolvedValue({ stream: es.stream });
    es.push({ type: 'session.idle', properties: { sessionID: 'sess-1' } });

    const input = baseInput({ opencodeVision: { value: undefined } });
    await new OpencodeRunner().stream(input, () => {}).done;

    expect(resolveOpencodeModelSettings).toHaveBeenCalledWith(expect.anything(), input.model, { value: undefined });
    expect(buildOpencodeConfig).toHaveBeenCalledWith(input, expect.any(String), expect.any(Array), { vision: undefined, limit: undefined });
  });

  it('비전 판단이 throw 해도 등록한 브리지를 해제한다(try/finally 안)', async () => {
    resolveOpencodeModelSettings.mockRejectedValueOnce(new Error('boom'));
    const hostBridge = { onProposal: vi.fn(), onSubmitResponse: vi.fn(), onUnassignResult: vi.fn() };
    const input = baseInput({ mcp: { client: {} as unknown as WorkplaceApiClient, profile: 'messaging', onBehalfOfId: 1, hostBridge } });
    await expect(new OpencodeRunner().stream(input, () => {}).done).rejects.toThrow('boom');
    expect(registerBridge).toHaveBeenCalledOnce();
    expect(releaseBridge).toHaveBeenCalledOnce();
  });

  it("profile='messaging' 은 acquireServer 를 호출하지 않고 기존처럼 요청 종료 시 server.close() 한다", async () => {
    const es = makeEventStream();
    eventSubscribe.mockResolvedValue({ stream: es.stream });
    es.push({ type: 'session.idle', properties: { sessionID: 'sess-1' } });

    const runner = new OpencodeRunner();
    const handle = runner.stream(
      baseInput({ mcp: { client: {} as unknown as WorkplaceApiClient, profile: 'messaging', onBehalfOfId: 1 } }),
      () => {},
    );
    await handle.done;

    expect(acquireServer).not.toHaveBeenCalled();
    expect(releaseServer).not.toHaveBeenCalled();
    expect(serverClose).toHaveBeenCalledTimes(1);
  });

  // #849: 풀 대상 프로필이라도 hostBridge 를 쓰면 재사용 서버의 MCP 가 이전 실행의 브리지 runId 로
  // 고정돼 있어 제안이 유실된다 — 매번 새로 스폰해야 한다.
  it("profile='assistant' 라도 hostBridge 가 있으면 풀을 거치지 않고 요청 종료 시 server.close() 한다", async () => {
    const es = makeEventStream();
    eventSubscribe.mockResolvedValue({ stream: es.stream });
    es.push({ type: 'session.idle', properties: { sessionID: 'sess-1' } });
    const bridge = { onProposal: vi.fn(), onSubmitResponse: vi.fn(), onUnassignResult: vi.fn() };

    const runner = new OpencodeRunner();
    const handle = runner.stream(
      baseInput({ mcp: { client: {} as unknown as WorkplaceApiClient, profile: 'assistant', onBehalfOfId: 1, hostBridge: bridge } }),
      () => {},
    );
    await handle.done;

    expect(acquireServer).not.toHaveBeenCalled();
    expect(serverClose).toHaveBeenCalledTimes(1);
  });

  // WP-244: chat 프로필의 add_chat_message 실행당 1회 가드는 stdio MCP 프로세스(클로저)에 산다 — 서버를 재사용하면
  // 첫 답변 후 가드가 남아 이후 답변이 모두 버려졌다. 매 실행 새로 스폰해야 한다.
  it("profile='chat' 은 풀을 거치지 않고 실행마다 새로 스폰한 뒤 요청 종료 시 server.close() 한다", async () => {
    const es = makeEventStream();
    eventSubscribe.mockResolvedValue({ stream: es.stream });
    es.push({ type: 'session.idle', properties: { sessionID: 'sess-1' } });

    const runner = new OpencodeRunner();
    const handle = runner.stream(
      baseInput({ mcp: { client: {} as unknown as WorkplaceApiClient, profile: 'chat', onBehalfOfId: 1 } }),
      () => {},
    );
    await handle.done;

    expect(acquireServer).not.toHaveBeenCalled();
    expect(releaseServer).not.toHaveBeenCalled();
    expect(serverClose).toHaveBeenCalledTimes(1);
  });

  // WP-234: read_chat_attachment 는 세션을 env(MCP_HOME_SESSION_ID)로 고정한다 — 재사용 서버면 이전 대화 세션에 묶인다.
  it("profile='assistant' + homeSessionId(hostBridge 없음)도 풀을 거치지 않는다", async () => {
    const es = makeEventStream();
    eventSubscribe.mockResolvedValue({ stream: es.stream });
    es.push({ type: 'session.idle', properties: { sessionID: 'sess-1' } });

    const runner = new OpencodeRunner();
    const handle = runner.stream(
      baseInput({
        mcp: { client: {} as unknown as WorkplaceApiClient, profile: 'assistant', onBehalfOfId: 1, homeSessionId: '3f1c2a4e-8b7d-4c1e-9f2a-6d5b4c3a2e1f' },
      }),
      () => {},
    );
    await handle.done;

    expect(acquireServer).not.toHaveBeenCalled();
    expect(serverClose).toHaveBeenCalledTimes(1);
  });

  it('mcp 가 없으면(mcp undefined) 풀을 거치지 않고 기존처럼 완전 스폰/종료한다', async () => {
    const es = makeEventStream();
    eventSubscribe.mockResolvedValue({ stream: es.stream });
    es.push({ type: 'session.idle', properties: { sessionID: 'sess-1' } });

    const runner = new OpencodeRunner();
    const handle = runner.stream(baseInput(), () => {});
    await handle.done;

    expect(acquireServer).not.toHaveBeenCalled();
    expect(serverClose).toHaveBeenCalledTimes(1);
  });

  it('풀에서 꺼낸 서버로 session.create 가 실패하면 evictServer 후 1회 재시도해서 성공한다', async () => {
    const es = makeEventStream();
    eventSubscribe.mockResolvedValue({ stream: es.stream });
    es.push({ type: 'session.idle', properties: { sessionID: 'sess-1' } });

    sessionCreate
      .mockResolvedValueOnce({ data: undefined, error: { message: 'stale connection' } })
      .mockResolvedValueOnce({ data: { id: 'sess-1' }, error: undefined });

    const runner = new OpencodeRunner();
    const events: RunnerEvent[] = [];
    const handle = runner.stream(
      baseInput({ agentId: 1, mcp: { client: {} as unknown as WorkplaceApiClient, profile: 'assistant', onBehalfOfId: 9 } }),
      (e) => events.push(e),
    );
    await handle.done;

    const expectedKey = `1:assistant:9:-:openai/gpt-5:true:${SYS_KEY}`;
    expect(evictServer).toHaveBeenCalledWith(expectedKey);
    expect(acquireServer).toHaveBeenCalledTimes(2);
    expect(acquireServer).toHaveBeenNthCalledWith(1, expectedKey, expect.any(Function));
    expect(acquireServer).toHaveBeenNthCalledWith(2, expectedKey, expect.any(Function));
    expect(events.at(-1)).toEqual({ type: 'result', ok: true, text: '', usage: null });
  });

  it('풀에서 꺼낸 서버로 재시도까지 실패하면 에러로 전파된다(추가 재시도 없음)', async () => {
    sessionCreate.mockResolvedValue({ data: undefined, error: { message: 'still stale' } });

    const runner = new OpencodeRunner();
    const handle = runner.stream(
      baseInput({ mcp: { client: {} as unknown as WorkplaceApiClient, profile: 'assistant', onBehalfOfId: 1 } }),
      () => {},
    );

    await expect(handle.done).rejects.toThrow('opencode session 생성 실패');
    expect(acquireServer).toHaveBeenCalledTimes(2); // 최초 1회 + 재시도 1회, 그 이상 없음
  });

  it('재시도로 새로 스폰한 서버까지 session.create 가 실패하면 evictServer 가 2회 호출된다(깨진 서버를 캐시에 남기지 않음)', async () => {
    const expectedKey = `1:assistant:9:-:openai/gpt-5:true:${SYS_KEY}`;
    sessionCreate
      .mockResolvedValueOnce({ data: undefined, error: { message: 'stale connection' } })
      .mockResolvedValueOnce({ data: undefined, error: { message: 'still stale after retry' } });

    const runner = new OpencodeRunner();
    const handle = runner.stream(
      baseInput({ agentId: 1, mcp: { client: {} as unknown as WorkplaceApiClient, profile: 'assistant', onBehalfOfId: 9 } }),
      () => {},
    );

    await expect(handle.done).rejects.toThrow('opencode session 생성 실패');
    expect(acquireServer).toHaveBeenCalledTimes(2); // 최초 1회 + 재시도 1회, 그 이상 없음
    expect(evictServer).toHaveBeenCalledTimes(2); // 최초 stale 서버 폐기 + 재시도로 스폰한 서버도 폐기
    expect(evictServer).toHaveBeenNthCalledWith(1, expectedKey);
    expect(evictServer).toHaveBeenNthCalledWith(2, expectedKey);
  });

  it("profile='messaging' 은 session.create 실패 시 재시도 없이 즉시 에러(기존 동작 유지)", async () => {
    sessionCreate.mockResolvedValue({ data: undefined, error: { message: 'boom' } });

    const runner = new OpencodeRunner();
    const handle = runner.stream(
      baseInput({ mcp: { client: {} as unknown as WorkplaceApiClient, profile: 'messaging', onBehalfOfId: 1 } }),
      () => {},
    );

    await expect(handle.done).rejects.toThrow('opencode session 생성 실패');
    expect(acquireServer).not.toHaveBeenCalled();
    expect(evictServer).not.toHaveBeenCalled();
  });
});
