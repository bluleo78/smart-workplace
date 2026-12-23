import { describe, it, expect, vi, beforeEach } from 'vitest';
import express from 'express';
import request from 'supertest';

vi.mock('../agent/run-ai-chat.js', () => ({
  runAiChatStream: vi.fn(),
}));

vi.mock('../agent/run-home-priority-classify.js', () => ({
  runHomePriorityClassify: vi.fn(),
}));

vi.mock('../agent/run-home-context-summary.js', async (orig) => ({
  ...(await orig<typeof import('../agent/run-home-context-summary.js')>()),
  runHomeContextSummary: vi.fn(),
}));

vi.mock('../agent/run-suggestions.js', async (orig) => ({
  ...(await orig<typeof import('../agent/run-suggestions.js')>()),
  runSuggestions: vi.fn(),
}));

const logMock = vi.hoisted(() => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn() }));
vi.mock('../agent/run-memory-cleanup.js', async (orig) => ({
  ...(await orig<typeof import('../agent/run-memory-cleanup.js')>()),
  runMemoryCleanup: vi.fn(),
}));
vi.mock('../agent/run-shared-memory.js', async (orig) => ({
  ...(await orig<typeof import('../agent/run-shared-memory.js')>()),
  runSharedMemoryCheck: vi.fn(),
  runSharedMemoryExtract: vi.fn(),
}));
vi.mock('../logger.js', () => ({ log: logMock }));

import { createHomeRouter, chatSchema } from './home.js';
import { JSON_BODY_LIMIT } from '../index-config.js';
import { aiRunScopeMiddleware } from '../middleware/ai-run-scope.js';
import { currentAiRunScope } from '../ai-run/scope.js';
import type { AiRunRecord } from '../ai-run/types.js';
import { runAiChatStream } from '../agent/run-ai-chat.js';
import { runHomePriorityClassify } from '../agent/run-home-priority-classify.js';
import { runHomeContextSummary } from '../agent/run-home-context-summary.js';
import { runSuggestions } from '../agent/run-suggestions.js';
import { runMemoryCleanup } from '../agent/run-memory-cleanup.js';
import { runSharedMemoryCheck, runSharedMemoryExtract } from '../agent/run-shared-memory.js';

// 비서 필드를 포함한 유효 페이로드(요청 본문 계약).
function validBody(over: Record<string, unknown> = {}) {
  return {
    query: '내 할 일',
    assistantAgentId: 7,
    // #376: userId — MCP 도구 컨텍스트를 요청자로 설정하기 위해 필수 필드로 추가.
    userId: 1,
    model: 'claude-sonnet-4-6',
    thinkingDepth: 'DEFAULT',
    maxTurns: 8,
    timeoutMs: 60_000,
    ...over,
  };
}

function buildApp() {
  const app = express();
  app.use(express.json());
  app.use(createHomeRouter({ client: {} as never }));
  return app;
}

beforeEach(() => vi.clearAllMocks());

describe('chatSchema', () => {
  // WP-55: 구 API(필드 없음)도 받는다 — memories 는 빈 배열, memoryEnabled 는 없음(러너가 꺼짐으로 다룬다).
  it('memories·memoryEnabled 생략·null 도 파싱 성공(memories 는 빈 배열)', () => {
    const parsed = chatSchema.parse(validBody());
    expect(parsed.memories).toEqual({ items: [], dropped: 0 });
    expect(parsed.memoryEnabled).toBeUndefined();
    expect(chatSchema.parse(validBody({ memories: null, memoryEnabled: null })).memories).toEqual({ items: [], dropped: 0 });
  });
  it('WP-379: app 은 알려진 앱이면 보존, 없으면 undefined, 모르는 값이면 null(채팅은 막지 않는다)', () => {
    expect(chatSchema.parse(validBody({ app: 'MAIL' })).app).toBe('MAIL');
    expect(chatSchema.parse(validBody()).app).toBeUndefined();
    expect(chatSchema.parse(validBody({ app: 'CONTACTS' })).app).toBeNull();
  });
  it('WP-380: today 는 yyyy-MM-dd 면 보존, 없으면 undefined, 틀리면 null(채팅은 막지 않는다) — 메모리 expiresOn 보존', () => {
    expect(chatSchema.parse(validBody({ today: '2026-10-14' })).today).toBe('2026-10-14');
    expect(chatSchema.parse(validBody()).today).toBeUndefined();
    expect(chatSchema.parse(validBody({ today: '10/14' })).today).toBeNull();
    const memories = [{ id: 12, kind: 'PREFERENCE', content: '짧게', expiresOn: '2026-10-19' }];
    expect(chatSchema.parse(validBody({ memories, memoryEnabled: true })).memories.items).toEqual(memories);
  });

  it('WP-386: 공용 메모리·지금 공간 — 없으면 빈 배열·0·없음, 모르는 공간 종류는 null', () => {
    const shared = [{ space: '조직', content: '고객 이름은 쓰지 않는다' }];
    const parsed = chatSchema.parse(
      validBody({ sharedMemories: [...shared, 'x'], sharedMemoryMoreCount: 1, currentSpace: { type: 'PROJECT', name: 'A(A)' } }),
    );
    expect(parsed.sharedMemories).toEqual(shared);
    expect(parsed.sharedMemoryMoreCount).toBe(1);
    expect(parsed.currentSpace).toEqual({ type: 'PROJECT', name: 'A(A)' });
    const old = chatSchema.parse(validBody());
    expect(old.sharedMemories).toEqual([]);
    expect(old.sharedMemoryMoreCount).toBe(0);
    expect(old.currentSpace).toBeUndefined();
    expect(chatSchema.parse(validBody({ currentSpace: { type: 'ORG', name: '조직' } })).currentSpace).toBeNull();
  });

  it('WP-379: 메모리 항목의 scope 를 보존한다', () => {
    const memories = [{ id: 12, kind: 'PREFERENCE', content: '짧게', scope: 'ISSUE' }];
    expect(chatSchema.parse(validBody({ memories, memoryEnabled: true })).memories).toEqual({ items: memories, dropped: 0 });
  });

  // Review Focus 4: 구 API(필드 없음)·틀린 값은 0 — 채팅을 막지 않는다.
  it('WP-383: memoryMoreCount 는 0 이상 정수면 보존, 없거나 틀리면 0', () => {
    expect(chatSchema.parse(validBody({ memoryMoreCount: 7 })).memoryMoreCount).toBe(7);
    expect(chatSchema.parse(validBody()).memoryMoreCount).toBe(0);
    expect(chatSchema.parse(validBody({ memoryMoreCount: -1 })).memoryMoreCount).toBe(0);
    expect(chatSchema.parse(validBody({ memoryMoreCount: 'x' })).memoryMoreCount).toBe(0);
  });

  it('WP-383: 메모리 항목의 pinned 를 보존한다', () => {
    const memories = [{ id: 12, kind: 'PREFERENCE', content: '짧게', pinned: true }];
    expect(chatSchema.parse(validBody({ memories, memoryEnabled: true })).memories.items).toEqual(memories);
  });

  it('memories·memoryEnabled 가 보존된다', () => {
    const memories = [{ id: 12, kind: 'PREFERENCE', content: '짧은 목록으로 보여 준다' }];
    const parsed = chatSchema.parse(validBody({ memories, memoryEnabled: true }));
    expect(parsed.memories).toEqual({ items: memories, dropped: 0 });
    expect(parsed.memoryEnabled).toBe(true);
  });
  // F-k: 모르는(미래의) kind·모양이 틀린 항목은 그 항목만 버린다 — 채팅 요청 전체를 400 으로 막지 않는다.
  it('kind 가 enum 밖이거나 모양이 틀린 메모리는 그 항목만 버리고 요청은 통과한다', () => {
    const ok = { id: 12, kind: 'CONTEXT', content: '백엔드 팀이다' };
    const parsed = chatSchema.safeParse(
      validBody({ memories: [{ id: 1, kind: 'GOAL', content: 'y' }, ok, { id: 0, kind: 'PREFERENCE', content: 'z' }, 'x'], memoryEnabled: true }),
    );
    expect(parsed.success).toBe(true);
    expect(parsed.data?.memories).toEqual({ items: [ok], dropped: 3 });
  });
  it('memories 가 배열이 아니면 파싱 실패', () => {
    expect(chatSchema.safeParse(validBody({ memories: 'x' })).success).toBe(false);
  });

  it('유효 페이로드는 파싱 성공', () => {
    expect(chatSchema.safeParse(validBody()).success).toBe(true);
  });

  it('신규 필수 비서 필드 누락 → 파싱 실패', () => {
    const { assistantAgentId: _omit, ...rest } = validBody();
    void _omit;
    expect(chatSchema.safeParse(rest).success).toBe(false);
  });

  // #430: 공백 전용 쿼리는 trim 후 min(1) 에서 거부돼야 한다.
  it('공백 전용 쿼리("   ") → 파싱 실패', () => {
    expect(chatSchema.safeParse(validBody({ query: '   ' })).success).toBe(false);
  });

  // WP-674: API 와 같은 10000자 상한 — 넘는 글을 그대로 모델에 넘기지 않는다(trim 뒤 길이 기준).
  it('query 가 10000자를 넘으면 파싱 실패, 10000자는 통과', () => {
    expect(chatSchema.safeParse(validBody({ query: '가'.repeat(10000) })).success).toBe(true);
    expect(chatSchema.safeParse(validBody({ query: '가'.repeat(10001) })).success).toBe(false);
  });

  it('thinkingDepth 가 enum 밖이면 파싱 실패', () => {
    expect(chatSchema.safeParse(validBody({ thinkingDepth: 'WAT' })).success).toBe(false);
  });

  // WP-1322: 새 단계는 그대로, 옛 값은 롤링 배포 호환으로 받아 DEFAULT 로 바꾼다.
  it('thinkingDepth 새 단계는 그대로, 옛 값(NORMAL)은 DEFAULT 로', () => {
    expect(chatSchema.parse(validBody({ thinkingDepth: 'XHIGH' })).thinkingDepth).toBe('XHIGH');
    expect(chatSchema.parse(validBody({ thinkingDepth: 'NORMAL' })).thinkingDepth).toBe('DEFAULT');
  });

  it('WP-3249: queryOrigin·recentContext[].origin 을 받고, 없어도 모르는 값이어도 거절하지 않는다', () => {
    const p = chatSchema.parse(validBody({ queryOrigin: 'SUGGESTION', recentContext: [{ role: 'USER', content: 'a', origin: 'RETRY' }] }));
    expect(p.queryOrigin).toBe('SUGGESTION');
    expect(p.recentContext?.[0].origin).toBe('RETRY');
    expect(chatSchema.parse(validBody()).queryOrigin).toBeUndefined();
    expect(chatSchema.safeParse(validBody({ queryOrigin: 'FOO' })).success).toBe(true);
    expect(chatSchema.safeParse(validBody({ queryOrigin: 'x'.repeat(17) })).success).toBe(false);
  });
  it('WP-3238: webFetchSeedUrls 는 받되 501개·2049자는 거절한다', () => {
    expect(chatSchema.parse(validBody({ webFetchSeedUrls: ['https://a.example'] })).webFetchSeedUrls).toEqual(['https://a.example']);
    expect(chatSchema.safeParse(validBody()).success).toBe(true);
    expect(chatSchema.safeParse(validBody({ webFetchSeedUrls: Array(500).fill('https://a.example') })).success).toBe(true);
    expect(chatSchema.safeParse(validBody({ webFetchSeedUrls: Array(501).fill('https://a.example') })).success).toBe(false);
    expect(chatSchema.safeParse(validBody({ webFetchSeedUrls: ['x'.repeat(2049)] })).success).toBe(false);
  });

  it('WP-3175: webSearchEnabled 는 boolean·null·생략만 받는다', () => {
    expect(chatSchema.parse(validBody({ webSearchEnabled: false })).webSearchEnabled).toBe(false);
    expect(chatSchema.safeParse(validBody({ webSearchEnabled: null })).success).toBe(true);
    expect(chatSchema.safeParse(validBody({ webSearchEnabled: 'yes' })).success).toBe(false);
  });

  // #376: userId 필수 필드 검증.
  it('userId 누락 → 파싱 실패', () => {
    const { userId: _omit, ...rest } = validBody();
    void _omit;
    expect(chatSchema.safeParse(rest).success).toBe(false);
  });

  // #719: tenantId 는 선택 필드 — 미포함/null 모두 파싱 성공해야 한다(테넌트 미해결 경로 호환).
  it('tenantId 없어도 파싱 성공(선택 필드)', () => {
    expect(chatSchema.safeParse(validBody()).success).toBe(true);
  });

  it('tenantId 양수 포함 시 파싱 성공', () => {
    expect(chatSchema.safeParse(validBody({ tenantId: 1 })).success).toBe(true);
  });

  it('tenantId 가 0 이하면 파싱 실패', () => {
    expect(chatSchema.safeParse(validBody({ tenantId: 0 })).success).toBe(false);
  });
  // WP-54: 화면 컨텍스트 — 정상·null 허용, 상한 초과는 거부.
  it('screenContext 정상/null 은 파싱 성공하고 값이 보존된다', () => {
    const ctx = { view: '이슈 상세', focus: { type: '이슈', label: 'WP-1 a', refs: { issueKey: 'WP-1' } } };
    const parsed = chatSchema.safeParse(validBody({ screenContext: ctx }));
    expect(parsed.success && parsed.data.screenContext).toEqual(ctx);
    expect(chatSchema.safeParse(validBody({ screenContext: null })).success).toBe(true);
  });
  it('screenContext 상한 초과 → 파싱 실패', () => {
    expect(chatSchema.safeParse(validBody({ screenContext: { view: 'x'.repeat(51) } })).success).toBe(false);
  });
  it('contextSummary 문자열/null/생략 모두 파싱 성공하고 값이 보존된다 (WP-232)', () => {
    expect(chatSchema.parse(validBody({ contextSummary: '요약' })).contextSummary).toBe('요약');
    expect(chatSchema.safeParse(validBody({ contextSummary: null })).success).toBe(true);
    expect(chatSchema.safeParse(validBody()).success).toBe(true);
  });

  // WP-234: 메인 AI 채팅 첨부
  const SID = '3f1c2a4e-8b7d-4c1e-9f2a-6d5b4c3a2e1f';
  const att = (current: boolean) => ({
    fileId: 8, messageId: 3, originalName: 'a.pdf', mimeType: 'application/pdf', sizeBytes: 10, current,
    extraction: { status: 'READY', totalChars: 10, truncated: false, reasonCode: null, reason: null },
  });

  it('구 API 페이로드(sessionId·attachments 없음)도 파싱 성공 — attachments 는 빈 배열 (WP-234 롤링 배포)', () => {
    const parsed = chatSchema.parse(validBody());
    expect(parsed.attachments).toEqual([]);
    expect(parsed.sessionId).toBeUndefined();
  });

  it('sessionId(UUID)·attachments 가 보존된다, attachments null 은 빈 배열', () => {
    const parsed = chatSchema.parse(validBody({ sessionId: SID, attachments: [att(true)] }));
    expect(parsed.sessionId).toBe(SID);
    expect(parsed.attachments[0]).toMatchObject({ fileId: 8, current: true });
    expect(chatSchema.parse(validBody({ attachments: null })).attachments).toEqual([]);
  });

  it('sessionId 가 UUID 가 아니면 파싱 실패', () => {
    expect(chatSchema.safeParse(validBody({ sessionId: 'abc' })).success).toBe(false);
  });

  it('빈 query + 이번 메시지 첨부(current) 있음 → 파싱 성공', () => {
    expect(chatSchema.safeParse(validBody({ query: '', sessionId: SID, attachments: [att(true)] })).success).toBe(true);
  });

  it('빈 query + 이전 턴 첨부만(current 없음) → 파싱 실패', () => {
    expect(chatSchema.safeParse(validBody({ query: '  ', sessionId: SID, attachments: [att(false)] })).success).toBe(false);
  });
});

describe('POST /ai/chat', () => {
  it('WP-1828: 러너 성공 뒤 스트림 처리 오류면 error 이벤트를 쓰고 기록은 FAILED·stream_error', async () => {
    const records: AiRunRecord[] = [];
    const app = express();
    app.use(express.json());
    app.use(aiRunScopeMiddleware({ enqueue: (r) => void records.push(r) }));
    app.use(createHomeRouter({ client: {} as never }));
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    vi.mocked(runAiChatStream).mockImplementation(async () => {
      const s = currentAiRunScope()!;
      s.runnerStarted('m', 'c');
      s.runnerFinished({ ok: true, usage: null });
      throw new Error('stream broke');
    });
    const res = await request(app).post('/ai/chat').send(validBody());
    expect(res.text).toContain('event: error');
    await vi.waitFor(() => expect(records.map((r) => r.status)).toEqual(['RUNNING', 'FAILED']));
    expect(records[1]).toMatchObject({ errorReason: 'stream_error', errorDetail: 'stream broke' });
  });

  it('WP-379: app 을 runAiChatStream 입력으로 전달', async () => {
    vi.mocked(runAiChatStream).mockResolvedValue({ fullText: 'ok', widgets: null, pendingActions: [], source: 'router_prose', usage: null, webUrls: [] });
    await request(buildApp()).post('/ai/chat').send(validBody({ app: 'ISSUE' }));
    expect(vi.mocked(runAiChatStream).mock.calls[0][0]).toEqual(expect.objectContaining({ app: 'ISSUE' }));
  });

  // WP-3175: 웹 검색 사용 값을 받아 실행 입력으로 넘기기만 한다(도구·프롬프트 반영은 WP-3187).
  it('WP-3175: webSearchEnabled(true)를 runAiChatStream 입력으로 전달', async () => {
    vi.mocked(runAiChatStream).mockResolvedValue({ fullText: 'ok', widgets: null, pendingActions: [], source: 'router_prose', usage: null, webUrls: [] });
    await request(buildApp()).post('/ai/chat').send(validBody({ webSearchEnabled: true }));
    expect(vi.mocked(runAiChatStream).mock.calls[0][0]).toEqual(expect.objectContaining({ webSearchEnabled: true }));
  });

  it('WP-3175: webSearchEnabled 를 생략하면 입력에 값이 없다(구 API 호환)', async () => {
    vi.mocked(runAiChatStream).mockResolvedValue({ fullText: 'ok', widgets: null, pendingActions: [], source: 'router_prose', usage: null, webUrls: [] });
    const res = await request(buildApp()).post('/ai/chat').send(validBody());
    expect(res.status).toBe(200);
    expect(vi.mocked(runAiChatStream).mock.calls[0][0].webSearchEnabled ?? null).toBeNull();
  });

  it('WP-3238: webFetchSeedUrls 를 runAiChatStream 입력으로 전달', async () => {
    vi.mocked(runAiChatStream).mockResolvedValue({ fullText: 'ok', widgets: null, pendingActions: [], source: 'router_prose', usage: null, webUrls: [] });
    await request(buildApp()).post('/ai/chat').send(validBody({ webFetchSeedUrls: ['https://s.example/a'] }));
    expect(vi.mocked(runAiChatStream).mock.calls[0][0]).toEqual(expect.objectContaining({ webFetchSeedUrls: ['https://s.example/a'] }));
  });

  it('WP-3238: done 이벤트에 webUrls 가 실린다', async () => {
    vi.mocked(runAiChatStream).mockResolvedValue({
      fullText: 'ok', widgets: null, pendingActions: [], source: 'router_prose', usage: null,
      webUrls: [{ url: 'https://a.example', kind: 'search' }],
    });
    const res = await request(buildApp()).post('/ai/chat').send(validBody());
    expect(res.text).toContain('"webUrls":[{"url":"https://a.example","kind":"search"}]');
  });

  it('WP-379: 고침 결과의 scope·previousScope 를 memory 필드에 싣는다(공통 = null)', async () => {
    const updated = {
      action: 'updated',
      memoryId: 12,
      kind: 'PREFERENCE',
      content: '이슈는 짧게',
      previousContent: '짧게',
      source: 'AI',
      scope: 'ISSUE',
      previousScope: null,
    };
    vi.mocked(runAiChatStream).mockImplementation(async (_i, _d, _t, _s, _p, onTool) => {
      onTool?.({ seq: 1, event: 'tool_result', toolName: 'update_memory', isError: false, result: JSON.stringify(updated) });
      return { fullText: '고쳤어요.', widgets: null, pendingActions: [], source: 'router_prose', usage: null, webUrls: [] };
    });
    const res = await request(buildApp()).post('/ai/chat').send(validBody());
    const tools = [...res.text.matchAll(/event: tool\ndata: (.*)\n/g)].map((m) => JSON.parse(m[1]) as Record<string, unknown>);
    expect(tools[0].memory).toEqual(updated);
  });

  it('WP-386: remember_shared_memory 의 성공 결과도 tool SSE memory 필드로 싣는다', async () => {
    const shared = { action: 'shared', changeId: 5, memoryId: 9, spaceName: 'Smart Workplace(WP)', content: '배포는 API 먼저 한다' };
    vi.mocked(runAiChatStream).mockImplementation(async (_i, _d, _t, _s, _p, onTool) => {
      onTool?.({ seq: 1, event: 'tool_result', toolName: 'mcp__workplace__remember_shared_memory', isError: false, result: JSON.stringify(shared) });
      onTool?.({ seq: 2, event: 'tool_result', toolName: 'remember_shared_memory', isError: false, result: '지금은 공용 메모리에 저장하지 못했어요 …' });
      return { fullText: '기억했어요.', widgets: null, pendingActions: [], source: 'router_prose', usage: null, webUrls: [] };
    });
    const res = await request(buildApp()).post('/ai/chat').send(validBody());
    const tools = [...res.text.matchAll(/event: tool\ndata: (.*)\n/g)].map((m) => JSON.parse(m[1]) as Record<string, unknown>);
    expect(tools[0].memory).toEqual(shared);
    expect(tools[1].memory).toBeUndefined();
  });

  // WP-3188: 웹 검색 결과 줄의 webSources 를 tool SSE payload 에 싣는다. 없으면 키도 없다.
  it('WP-3188: tool SSE payload 에 webSources 를 싣고, 없으면 키가 없다 — raw result 는 싣지 않는다', async () => {
    const webSources = [{ title: '문서', url: 'https://a.example/x' }];
    vi.mocked(runAiChatStream).mockImplementation(async (_i, _d, _t, _s, _p, onTool) => {
      onTool?.({ seq: 1, event: 'tool_use_start', toolName: 'WebSearch', args: { query: 'q' } });
      onTool?.({ seq: 1, event: 'tool_result', toolName: 'WebSearch', isError: false, webSources, result: '원문' });
      onTool?.({ seq: 2, event: 'tool_result', toolName: 'WebFetch', isError: false, result: '원문' });
      return { fullText: 'ok', widgets: null, pendingActions: [], source: 'router_prose', usage: null, webUrls: [] };
    });
    const res = await request(buildApp()).post('/ai/chat').send(validBody());
    const tools = [...res.text.matchAll(/event: tool\ndata: (.*)\n/g)].map((m) => JSON.parse(m[1]) as Record<string, unknown>);
    expect(tools[0]).not.toHaveProperty('webSources');
    expect(tools[1]).toMatchObject({ seq: 1, phase: 'result', webSources });
    expect(tools[2]).not.toHaveProperty('webSources');
    // WP-3250: 웹 도구 줄의 result 는 정리 답 근거용이라 SSE 로 나가지 않는다.
    for (const t of tools) expect(t).not.toHaveProperty('result');
  });

  it('WP-55: memories·memoryEnabled 를 runAiChatStream 입력으로 전달', async () => {
    vi.mocked(runAiChatStream).mockResolvedValue({ fullText: 'ok', widgets: null, pendingActions: [], source: 'router_prose', usage: null, webUrls: [] });
    const memories = [{ id: 12, kind: 'PREFERENCE', content: '짧은 목록으로 보여 준다' }];
    await request(buildApp()).post('/ai/chat').send(validBody({ memories, memoryEnabled: true }));
    expect(runAiChatStream).toHaveBeenCalledWith(
      expect.objectContaining({ memories, memoryEnabled: true }),
      expect.anything(),
      expect.any(Function),
      expect.any(AbortSignal),
      expect.any(Function),
      expect.any(Function),
      expect.any(Function),
    );
  });

  // CR10: 모양이 틀린 메모리 항목을 버리면 개수만 WARN 으로 남긴다 — 내용(사용자 메모리)은 로그에 싣지 않는다.
  it('WP-55: 버린 메모리 항목 수를 WARN 으로 남기고 내용은 싣지 않는다', async () => {
    vi.mocked(runAiChatStream).mockResolvedValue({ fullText: 'ok', widgets: null, pendingActions: [], source: 'router_prose', usage: null, webUrls: [] });
    const ok = { id: 12, kind: 'PREFERENCE', content: '짧은 목록으로 보여 준다' };
    const bad = [{ id: 1, kind: 'GOAL', content: '비밀스러운 내용' }, 'x'];
    await request(buildApp()).post('/ai/chat').send(validBody({ memories: [ok, ...bad], memoryEnabled: true }));
    const warns = logMock.warn.mock.calls.filter((c) => c[1] === 'memories_dropped');
    expect(warns).toHaveLength(1);
    expect(warns[0][0]).toBe('ai-chat');
    expect(warns[0][2]).toEqual({ requestId: expect.any(String), dropped: 2 });
    expect(JSON.stringify(logMock.warn.mock.calls)).not.toContain('비밀스러운 내용');
  });

  it('WP-55: 버린 메모리 항목이 없으면 WARN 을 남기지 않는다', async () => {
    vi.mocked(runAiChatStream).mockResolvedValue({ fullText: 'ok', widgets: null, pendingActions: [], source: 'router_prose', usage: null, webUrls: [] });
    await request(buildApp()).post('/ai/chat').send(validBody({ memories: [{ id: 12, kind: 'PREFERENCE', content: 'a' }] }));
    await request(buildApp()).post('/ai/chat').send(validBody());
    expect(logMock.warn.mock.calls.filter((c) => c[1] === 'memories_dropped')).toHaveLength(0);
  });

  // CR1: 고침 결과의 이전 종류도 tool SSE memory 에 그대로 싣는다(API 가 블록에 남긴다).
  it('WP-55: 고침 결과의 previousKind 를 memory 필드에 싣는다', async () => {
    const updated = {
      action: 'updated',
      memoryId: 12,
      kind: 'CONTEXT',
      content: '백엔드 팀',
      previousContent: '짧은 목록',
      previousKind: 'PREFERENCE',
      source: 'AI',
    };
    vi.mocked(runAiChatStream).mockImplementation(async (_i, _d, _t, _s, _p, onTool) => {
      onTool?.({ seq: 1, event: 'tool_result', toolName: 'update_memory', isError: false, result: JSON.stringify(updated) });
      return { fullText: '고쳤어요.', widgets: null, pendingActions: [], source: 'router_prose', usage: null, webUrls: [] };
    });
    const res = await request(buildApp()).post('/ai/chat').send(validBody());
    const tools = [...res.text.matchAll(/event: tool\ndata: (.*)\n/g)].map((m) => JSON.parse(m[1]) as Record<string, unknown>);
    expect(tools[0].memory).toEqual(updated);
  });

  // WP-55: tool SSE 는 결과 원문을 계속 버리고, 메모리 도구(허용 목록)의 성공 결과만 파싱해 memory 필드로 싣는다.
  it('WP-55: 메모리 도구 성공 결과만 memory 필드로 싣는다(오류·다른 도구·깨진 JSON 제외)', async () => {
    const saved = { action: 'saved', memoryId: 12, kind: 'PREFERENCE', content: '짧은 목록', source: 'AI' };
    const forgotten = { action: 'forgotten', memoryId: 9, kind: 'CONTEXT', content: '백엔드 팀', source: 'USER' };
    vi.mocked(runAiChatStream).mockImplementation(async (_i, _d, _t, _s, _p, onTool) => {
      onTool?.({ seq: 1, event: 'tool_use_start', toolName: 'remember_memory', args: { kind: 'PREFERENCE', content: '짧은 목록' } });
      onTool?.({ seq: 1, event: 'tool_result', toolName: 'remember_memory', isError: false, result: JSON.stringify(saved) });
      onTool?.({ seq: 2, event: 'tool_result', toolName: 'workplace_forget_memory', isError: false, result: JSON.stringify(forgotten) });
      onTool?.({ seq: 3, event: 'tool_result', toolName: 'update_memory', isError: true, result: 'API 오류 409: 메모리가 가득 찼어요' });
      onTool?.({ seq: 4, event: 'tool_result', toolName: 'list_issues', isError: false, result: JSON.stringify(saved) });
      onTool?.({ seq: 5, event: 'tool_result', toolName: 'update_memory', isError: false, result: '{깨짐' });
      return { fullText: '기억할게요.', widgets: null, pendingActions: [], source: 'router_prose', usage: null, webUrls: [] };
    });
    const res = await request(buildApp()).post('/ai/chat').send(validBody());
    const tools = [...res.text.matchAll(/event: tool\ndata: (.*)\n/g)].map((m) => JSON.parse(m[1]) as Record<string, unknown>);
    expect(tools).toHaveLength(6);
    expect(tools[0].memory).toBeUndefined(); // start
    expect(tools[1].memory).toEqual(saved);
    expect(tools[2].memory).toEqual(forgotten); // opencode 접두(workplace_)도 같은 도구
    for (const t of tools.slice(3)) expect(t.memory).toBeUndefined();
    for (const t of tools) expect(t).not.toHaveProperty('result');
  });

  it('델타 2개 → event: delta 2개 + event: done 발행', async () => {
    // 러너가 onText 를 2회 호출(점진 write) 후 정상 종료. done에 fullText + widgets 포함.
    vi.mocked(runAiChatStream).mockImplementation(async (_i, _d, onText) => {
      onText('안');
      onText('녕');
      return { fullText: '안녕', widgets: null, pendingActions: [], source: 'router_prose', usage: { inputTokens: 100, outputTokens: 20 }, webUrls: [] };
    });
    const res = await request(buildApp()).post('/ai/chat').send(validBody());
    expect(res.status).toBe(200);
    // 점진 write: supertest 는 전체 본문을 모으므로 청크 분리(2개 delta)를 검증한다.
    const deltas = res.text.match(/event: delta\n/g) ?? [];
    expect(deltas).toHaveLength(2);
    expect(res.text).toContain('data: {"text":"안"}');
    expect(res.text).toContain('data: {"text":"녕"}');
    expect(res.text).toContain('event: done');
    expect(res.text).toContain('"fullText":"안녕"');
    // #432: done 이벤트에 usage(토큰 사용량) 포함.
    expect(res.text).toContain('"usage":{"inputTokens":100,"outputTokens":20}');
    // 러너에 파싱된 페이로드가 그대로 전달됐는지 회귀 가드(5번째 onProgress, 6번째 onTool, 7번째 onDelta 인자 포함).
    expect(runAiChatStream).toHaveBeenCalledWith(
      expect.objectContaining({ query: '내 할 일', assistantAgentId: 7 }),
      expect.anything(),
      expect.any(Function),
      expect.any(AbortSignal),
      expect.any(Function),
      expect.any(Function),
      expect.any(Function),
    );
  });

  it('query 누락(빈 문자열) → 400 (러너 미호출)', async () => {
    const res = await request(buildApp()).post('/ai/chat').send(validBody({ query: '' }));
    expect(res.status).toBe(400);
    expect(runAiChatStream).not.toHaveBeenCalled();
  });

  // #430: 공백 전용 쿼리는 trim 후 비어 있으므로 400 을 반환해야 한다.
  it('공백 전용 쿼리("   ") → 400 (러너 미호출)', async () => {
    const res = await request(buildApp()).post('/ai/chat').send(validBody({ query: '   ' }));
    expect(res.status).toBe(400);
    expect(runAiChatStream).not.toHaveBeenCalled();
  });

  it('done 이벤트에 답 출처 source 를 싣는다 (WP-139)', async () => {
    vi.mocked(runAiChatStream).mockResolvedValue({ fullText: 'ok', widgets: null, pendingActions: [], source: 'subagent', usage: null, webUrls: [] });
    const res = await request(buildApp()).post('/ai/chat').send(validBody());
    expect(res.text).toContain('"source":"subagent"');
  });

  // WP-234: 첨부 필드가 러너 입력까지 전달된다(plain z.object 는 미정의 키를 버리므로 스키마 명시 필요).
  it('sessionId·attachments 를 runAiChatStream 입력으로 전달', async () => {
    vi.mocked(runAiChatStream).mockResolvedValue({ fullText: 'ok', widgets: null, pendingActions: [], source: 'router_prose', usage: null, webUrls: [] });
    const sid = '3f1c2a4e-8b7d-4c1e-9f2a-6d5b4c3a2e1f';
    const attachment = {
      fileId: 8, messageId: 3, originalName: 'a.pdf', mimeType: 'application/pdf', sizeBytes: 10, current: true,
      extraction: { status: 'PENDING', totalChars: null, truncated: null, reasonCode: null, reason: null },
    };
    await request(buildApp()).post('/ai/chat').send(validBody({ query: '', sessionId: sid, attachments: [attachment] }));
    expect(runAiChatStream).toHaveBeenCalledWith(
      expect.objectContaining({ query: '', sessionId: sid, attachments: [attachment] }),
      expect.anything(), expect.any(Function), expect.anything(),
      expect.any(Function), expect.any(Function), expect.any(Function),
    );
  });

  it('비서 필드 누락 → 400 (러너 미호출)', async () => {
    const res = await request(buildApp()).post('/ai/chat').send({ query: 'x' });
    expect(res.status).toBe(400);
    expect(runAiChatStream).not.toHaveBeenCalled();
  });

  it('러너 오류 → event: error 발행', async () => {
    vi.mocked(runAiChatStream).mockRejectedValue(new Error('cli boom'));
    const res = await request(buildApp()).post('/ai/chat').send(validBody());
    expect(res.text).toContain('event: error');
    expect(res.text).toContain('chat_failed');
  });

  it('pendingActions 가 있으면 event: pending_action 을 done 앞에 배열로 발행', async () => {
    // #351: propose 도구가 사이드카에 제안을 쓴 경우 — 라우트가 done 앞에 pending_action(배열) 발행.
    vi.mocked(runAiChatStream).mockResolvedValue({ fullText: '제안했어요', widgets: null, pendingActions: [{ actionType: 'calendar.create_event', summary: 's', params: {} }], source: 'fallback', usage: null, webUrls: [] });
    const res = await request(buildApp()).post('/ai/chat').send(validBody());
    expect(res.text).toContain('event: pending_action');
    expect(res.text).toContain('"actionType":"calendar.create_event"');
    // 순서: pending_action 인덱스 < done 인덱스
    expect(res.text.indexOf('event: pending_action')).toBeLessThan(res.text.indexOf('event: done'));
  });

  it('위임 진행(onProgress) → event: progress 발행', async () => {
    // 러너가 onProgress 를 호출(위임 라벨) 후 정상 종료하도록 mock.
    // 라우트가 5번째 인자로 onProgress 콜백을 전달하고 event: progress 로 직렬화하는지 검증.
    vi.mocked(runAiChatStream).mockImplementation(async (_i, _d, _onText, _signal, onProgress) => {
      onProgress?.('이슈 전문가에게 위임 중');
      return { fullText: '처리했어요.', widgets: null, pendingActions: [], source: 'router_prose', usage: null, webUrls: [] };
    });
    const res = await request(buildApp()).post('/ai/chat').send(validBody());
    expect(res.status).toBe(200);
    expect(res.text).toContain('event: progress');
    expect(res.text).toContain('"label":"이슈 전문가에게 위임 중"');
    // 라우트가 onProgress(5번째 인자), onTool(6번째 인자), onDelta(7번째 인자)를 함수로 전달했는지 회귀 가드.
    expect(runAiChatStream).toHaveBeenCalledWith(
      expect.objectContaining({ query: '내 할 일' }),
      expect.anything(),
      expect.any(Function),
      expect.any(AbortSignal),
      expect.any(Function),
      expect.any(Function),
      expect.any(Function),
    );
  });

  // #463: 라우터 prose 라이브 스트리밍 — onDelta 호출 시 event: delta 다건 발행.
  it('라우터 prose 라이브 → event: delta 다건 발행', async () => {
    vi.mocked(runAiChatStream).mockImplementation(async (_i, _d, _onText, _sig, _onProg, _onTool, onDelta) => {
      onDelta?.('오늘 일정은 ');
      onDelta?.('2건입니다.');
      return { fullText: '오늘 일정은 2건입니다.', widgets: null, pendingActions: [], source: 'router_prose', usage: null, webUrls: [] };
    });
    const res = await request(buildApp()).post('/ai/chat').send(validBody());
    expect(res.status).toBe(200);
    const deltaEvents = res.text.match(/event: delta\n/g) ?? [];
    expect(deltaEvents).toHaveLength(2);
    expect(res.text).toContain('data: {"text":"오늘 일정은 "}');
    expect(res.text).toContain('data: {"text":"2건입니다."}');
    expect(res.text).toContain('event: done');
  });

  // #463: 위임 답(onText 경로) — 사이드카 최종 답은 event: delta 1건으로 발행.
  it('위임 답은 최종 delta 1건으로 발행', async () => {
    vi.mocked(runAiChatStream).mockImplementation(async (_i, _d, onText) => {
      onText('연락처 3건을 정리했어요.');
      return { fullText: '연락처 3건을 정리했어요.', widgets: null, pendingActions: [], source: 'router_prose', usage: null, webUrls: [] };
    });
    const res = await request(buildApp()).post('/ai/chat').send(validBody());
    expect(res.status).toBe(200);
    const deltaEvents = res.text.match(/event: delta\n/g) ?? [];
    expect(deltaEvents).toHaveLength(1);
    expect(res.text).toContain('data: {"text":"연락처 3건을 정리했어요."}');
    expect(res.text).toContain('event: done');
  });
});

describe('WP-2108: 사용 한도 응답', () => {
  const limitErr = new Error("Claude Code returned an error result: You've hit your limit · resets 3pm (UTC)");
  it('/ai/chat 러너 한도 오류 → error 이벤트에 reason·resetsAt', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    vi.mocked(runAiChatStream).mockRejectedValue(limitErr);
    const res = await request(buildApp()).post('/ai/chat').send(validBody());
    expect(res.text).toContain('event: error');
    expect(res.text).toContain('"reason":"PROVIDER_LIMIT"');
    expect(res.text).toContain('"resetsAt":"');
  });
  it('/home/priority-classify 한도 → 503 PROVIDER_LIMIT', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    vi.mocked(runHomePriorityClassify).mockRejectedValue(limitErr);
    const res = await request(buildApp()).post('/home/priority-classify').send({
      items: [{ sourceType: 'ISSUE_DUE', sourceId: '1', title: 'a', context: 'b' }],
      assistantAgentId: 99, model: 'm', maxTurns: 6, timeoutMs: 90000,
    });
    expect(res.status).toBe(503);
    expect(res.body.reason).toBe('PROVIDER_LIMIT');
    expect(res.body.error).toBe('home_priority_classify_unavailable');
  });
  it('WP-2137: 운영 주간 한도 문구 → 503 PROVIDER_LIMIT + resetsAt', async () => {
    // 실제 운영 문구(주간 한도)가 한도로 판정되어 같은 503 계약을 따르는지 고정한다
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    vi.mocked(runHomePriorityClassify).mockRejectedValue(
      new Error("Claude Code returned an error result: You've hit your weekly limit · resets 3pm (UTC)"),
    );
    const res = await request(buildApp()).post('/home/priority-classify').send({
      items: [{ sourceType: 'ISSUE_DUE', sourceId: '1', title: 'a', context: 'b' }],
      assistantAgentId: 99, model: 'm', maxTurns: 6, timeoutMs: 90000,
    });
    expect(res.status).toBe(503);
    expect(res.body.reason).toBe('PROVIDER_LIMIT');
    expect(res.body.error).toBe('home_priority_classify_unavailable');
    expect(res.body.resetsAt).toMatch(/T15:00:00\.000Z$/);
  });
  it('/home/priority-classify 일반 오류는 502 그대로', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    vi.mocked(runHomePriorityClassify).mockRejectedValue(new Error('boom'));
    const res = await request(buildApp()).post('/home/priority-classify').send({
      items: [{ sourceType: 'ISSUE_DUE', sourceId: '1', title: 'a', context: 'b' }],
      assistantAgentId: 99, model: 'm', maxTurns: 6, timeoutMs: 90000,
    });
    expect(res.status).toBe(502);
  });
});

describe('POST /home/priority-classify', () => {
  const validBody = {
    items: [{ sourceType: 'ISSUE_DUE', sourceId: '1', title: '이슈 A', context: '마감 오늘' }],
    assistantAgentId: 99,
    model: 'claude-sonnet-5',
    maxTurns: 6,
    timeoutMs: 90000,
  };

  it('유효하지 않은 바디는 400을 반환한다', async () => {
    const res = await request(buildApp()).post('/home/priority-classify').send({});
    expect(res.status).toBe(400);
    expect(runHomePriorityClassify).not.toHaveBeenCalled();
  });

  it('러너를 호출해 200과 결과를 반환한다', async () => {
    vi.mocked(runHomePriorityClassify).mockResolvedValue({
      results: [{ sourceType: 'ISSUE_DUE', sourceId: '1', importanceScore: 80, urgencyScore: 90, reason: '고객 마감' }],
    });
    const res = await request(buildApp()).post('/home/priority-classify').send(validBody);
    expect(res.status).toBe(200);
    expect(res.body.results[0].importanceScore).toBe(80);
    expect(runHomePriorityClassify).toHaveBeenCalledWith(
      expect.objectContaining({ assistantAgentId: 99 }),
      expect.anything(),
    );
  });

  it('러너 실패 시 502를 반환한다', async () => {
    vi.mocked(runHomePriorityClassify).mockRejectedValue(new Error('boom'));
    const res = await request(buildApp()).post('/home/priority-classify').send(validBody);
    expect(res.status).toBe(502);
  });
});

describe('/ai/chat 로그', () => {
  beforeEach(() => {
    logMock.info.mockClear();
    logMock.error.mockClear();
  });

  it('요청 시작 시 start 로그를 requestId·query 와 함께 발행한다', async () => {
    vi.mocked(runAiChatStream).mockImplementation(async (_input, _deps, onText) => {
      onText('답변');
      return { fullText: '답변', widgets: null, pendingActions: [], source: 'router_prose', usage: null, webUrls: [] };
    });
    await request(buildApp()).post('/ai/chat').send(validBody({ query: '내 현황' }));
    const startCall = logMock.info.mock.calls.find((c) => c[1] === 'start');
    expect(startCall).toBeTruthy();
    expect(startCall![2]).toMatchObject({ query: expect.stringContaining('내 현황'), agentId: 7 });
    expect(typeof startCall![2].requestId).toBe('string');
  });

  it('동일 requestId 가 start 와 done 에 함께 찍힌다', async () => {
    vi.mocked(runAiChatStream).mockImplementation(async (_input, _deps, onText) => {
      onText('답변');
      return { fullText: '답변', widgets: null, pendingActions: [], source: 'router_prose', usage: null, webUrls: [] };
    });
    await request(buildApp()).post('/ai/chat').send(validBody());
    const start = logMock.info.mock.calls.find((c) => c[1] === 'start');
    const done = logMock.info.mock.calls.find((c) => c[1] === 'done');
    expect(start![2].requestId).toBe(done![2].requestId);
  });
});

describe('JSON 본문 한도 (WP-232)', () => {
  it('128k 토큰 이력(약 400KB) 본문을 받을 수 있게 한도를 4mb 로 둔다', async () => {
    const app = express();
    app.use(express.json({ limit: JSON_BODY_LIMIT }));
    app.post('/echo', (req, res) => res.json({ len: JSON.stringify(req.body).length }));
    const big = { text: '가'.repeat(150_000) }; // UTF-8 약 450KB
    const res = await request(app).post('/echo').send(big);
    expect(res.status).toBe(200);
    expect(JSON_BODY_LIMIT).toBe('4mb');
  });
});

describe('POST /home/context-summary (WP-232)', () => {
  const body = {
    assistantAgentId: 7, model: 'm', maxTurns: 3, timeoutMs: 60_000,
    previousSummary: null, messages: [{ role: 'USER', content: 'a' }],
  };
  it('성공 → 200 { summary }', async () => {
    vi.mocked(runHomeContextSummary).mockResolvedValue({ summary: 's' });
    const res = await request(buildApp()).post('/home/context-summary').send(body);
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ summary: 's' });
  });
  it('스키마 위반 → 400 (러너 미호출)', async () => {
    const res = await request(buildApp()).post('/home/context-summary').send({ ...body, messages: [] });
    expect(res.status).toBe(400);
    expect(runHomeContextSummary).not.toHaveBeenCalled();
  });
  it('러너 실패 → 502', async () => {
    vi.mocked(runHomeContextSummary).mockRejectedValue(new Error('boom'));
    const res = await request(buildApp()).post('/home/context-summary').send(body);
    expect(res.status).toBe(502);
    expect(res.body).toEqual({ error: 'home_context_summary_failed' });
  });
});

describe('POST /home/suggestions (WP-139)', () => {
  const body = { mode: 'starter', agentId: 7, model: null, screenContext: null, recentTitles: ['a'], count: 4, timeoutMs: 15_000 };
  it('성공 → 200 { items }', async () => {
    vi.mocked(runSuggestions).mockResolvedValue({ items: ['오늘 일정 요약해줘'] });
    const res = await request(buildApp()).post('/home/suggestions').send(body);
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ items: ['오늘 일정 요약해줘'] });
    expect(vi.mocked(runSuggestions).mock.calls[0][0]).toMatchObject({ mode: 'starter', agentId: 7, count: 4 });
  });
  it('스키마 위반 → 400 (실행 안 함)', async () => {
    const res = await request(buildApp()).post('/home/suggestions').send({ ...body, count: 9 });
    expect(res.status).toBe(400);
    expect(runSuggestions).not.toHaveBeenCalled();
  });
  it('실행 실패 → 502', async () => {
    vi.mocked(runSuggestions).mockRejectedValue(new Error('timeout'));
    const res = await request(buildApp()).post('/home/suggestions').send(body);
    expect(res.status).toBe(502);
    expect(res.body).toEqual({ error: 'home_suggestions_failed' });
  });
  // WP-1569: API 가 이슈 챗 질문 글의 답 선택지를 뽑을 때 보내는 모양 그대로 — 빈 결과도 200 { items: [] }.
  it('answer 모드 → 200 { items } (빈 배열도 그대로)', async () => {
    const answerBody = { mode: 'answer', agentId: 7, model: 'claude-haiku-5-5', screenContext: null, recentTitles: null, question: 'A안과 B안 중 어느 쪽으로 갈까요?', answer: null, count: 4, timeoutMs: 20_000 };
    vi.mocked(runSuggestions).mockResolvedValue({ items: [] });
    const res = await request(buildApp()).post('/home/suggestions').send(answerBody);
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ items: [] });
    expect(vi.mocked(runSuggestions).mock.calls[0][0]).toMatchObject({ mode: 'answer', question: 'A안과 B안 중 어느 쪽으로 갈까요?', count: 4, timeoutMs: 20_000 });
  });
  it('answer 모드에 question 이 없으면 400 (실행 안 함)', async () => {
    const res = await request(buildApp()).post('/home/suggestions').send({ mode: 'answer', agentId: 7, count: 4, timeoutMs: 20_000, question: null });
    expect(res.status).toBe(400);
    expect(runSuggestions).not.toHaveBeenCalled();
  });
});

describe('POST /home/memory-cleanup (WP-385)', () => {
  const body = {
    agentId: 7, model: null, timeoutMs: 30_000, today: '2026-10-15',
    utterances: ['배포 체크리스트 만들어줘'], assistantNotes: null, memories: [],
  };
  it('성공 → 200 { ops }', async () => {
    const ops = [{ op: 'FORGET', targetIds: [3], content: null, kind: null, scope: null, expiresOn: null, evidence: 0, reason: 'r' }];
    vi.mocked(runMemoryCleanup).mockResolvedValue({ ops } as never);
    const res = await request(buildApp()).post('/home/memory-cleanup').send(body);
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ ops });
    expect(vi.mocked(runMemoryCleanup).mock.calls[0][0]).toMatchObject({ agentId: 7, assistantNotes: [], memories: [] });
  });
  it('스키마 위반 → 400 (실행 안 함)', async () => {
    const res = await request(buildApp()).post('/home/memory-cleanup').send({ ...body, utterances: [] });
    expect(res.status).toBe(400);
    expect(runMemoryCleanup).not.toHaveBeenCalled();
  });
  it('실행 실패 → 502', async () => {
    vi.mocked(runMemoryCleanup).mockRejectedValue(new Error('timeout'));
    const res = await request(buildApp()).post('/home/memory-cleanup').send(body);
    expect(res.status).toBe(502);
    expect(res.body).toEqual({ error: 'home_memory_cleanup_failed' });
  });
});

describe('POST /home/shared-memory-check · /home/shared-memory-extract (WP-386)', () => {
  const check = { agentId: 7, model: null, timeoutMs: 12_000, spaceType: 'PROJECT', spaceName: 'A(A)', candidates: ['배포는 API 먼저 한다'] };
  const extract = {
    agentId: 7, model: null, timeoutMs: 30_000, today: '2026-10-15', spaceType: 'PROJECT', spaceName: 'A(A)',
    utterances: ['배포는 API 먼저 하자'], memories: null,
  };

  it('검사 성공 → 200 { results }', async () => {
    const results = [{ teamWide: true, personal: false, reason: 'r' }];
    vi.mocked(runSharedMemoryCheck).mockResolvedValue({ results });
    const res = await request(buildApp()).post('/home/shared-memory-check').send(check);
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ results });
  });
  it('검사 스키마 위반(후보 0개·조직) → 400, 실행 안 함', async () => {
    expect((await request(buildApp()).post('/home/shared-memory-check').send({ ...check, candidates: [] })).status).toBe(400);
    expect((await request(buildApp()).post('/home/shared-memory-check').send({ ...check, spaceType: 'ORG' })).status).toBe(400);
    expect(runSharedMemoryCheck).not.toHaveBeenCalled();
  });
  it('검사 실행 실패 → 502', async () => {
    vi.mocked(runSharedMemoryCheck).mockRejectedValue(new Error('timeout'));
    const res = await request(buildApp()).post('/home/shared-memory-check').send(check);
    expect(res.status).toBe(502);
    expect(res.body).toEqual({ error: 'home_shared_memory_check_failed' });
  });
  it('검사 출력이 깨져 빈 results 이면 502 (API 가 모두 불통과로 본다)', async () => {
    vi.mocked(runSharedMemoryCheck).mockResolvedValue({ results: [] });
    const res = await request(buildApp()).post('/home/shared-memory-check').send(check);
    expect(res.status).toBe(502);
    expect(res.body).toEqual({ error: 'home_shared_memory_check_failed' });
  });
  it('추출 성공 → 200 { ops }, memories null 은 빈 배열로', async () => {
    const ops = [{ op: 'ADD', targetIds: [], content: '배포는 API 먼저 한다', evidence: 0, reason: 'r' }];
    vi.mocked(runSharedMemoryExtract).mockResolvedValue({ ops } as never);
    const res = await request(buildApp()).post('/home/shared-memory-extract').send(extract);
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ ops });
    expect(vi.mocked(runSharedMemoryExtract).mock.calls[0][0]).toMatchObject({ memories: [] });
  });
  it('추출 깨진 출력(빈 ops)은 200 그대로', async () => {
    vi.mocked(runSharedMemoryExtract).mockResolvedValue({ ops: [] });
    const res = await request(buildApp()).post('/home/shared-memory-extract').send(extract);
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ ops: [] });
  });
  it('추출 스키마 위반 → 400, 실행 실패 → 502', async () => {
    expect((await request(buildApp()).post('/home/shared-memory-extract').send({ ...extract, utterances: [] })).status).toBe(400);
    vi.mocked(runSharedMemoryExtract).mockRejectedValue(new Error('boom'));
    const res = await request(buildApp()).post('/home/shared-memory-extract').send(extract);
    expect(res.status).toBe(502);
    expect(res.body).toEqual({ error: 'home_shared_memory_extract_failed' });
  });
  it('오류 로그에 agentId 를 남기지 않는다', async () => {
    vi.mocked(runSharedMemoryExtract).mockRejectedValue(new Error('boom'));
    vi.mocked(runSharedMemoryCheck).mockRejectedValue(new Error('boom'));
    await request(buildApp()).post('/home/shared-memory-extract').send(extract);
    await request(buildApp()).post('/home/shared-memory-check').send(check);
    expect(logMock.error).toHaveBeenCalledTimes(2);
    expect(JSON.stringify(logMock.error.mock.calls)).not.toContain('agentId');
  });
});
