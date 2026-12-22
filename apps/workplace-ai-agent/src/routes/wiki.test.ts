import { describe, it, expect, vi, beforeEach } from 'vitest';
import express from 'express';
import request from 'supertest';

vi.mock('../agent/run-wiki-compose.js', () => ({
  runWikiCompose: vi.fn(),
}));

vi.mock('../agent/run-wiki-minutes.js', () => ({
  runWikiMinutes: vi.fn(),
}));

vi.mock('../agent/run-wiki-summarize.js', () => ({
  runWikiSummarize: vi.fn(),
}));

import { createWikiRouter, wikiComposeSchema } from './wiki.js';
import { aiRunScopeMiddleware } from '../middleware/ai-run-scope.js';
import { currentAiRunScope } from '../ai-run/scope.js';
import type { AiRunRecord } from '../ai-run/types.js';
import { runWikiCompose } from '../agent/run-wiki-compose.js';
import { runWikiSummarize } from '../agent/run-wiki-summarize.js';
import { runWikiMinutes } from '../agent/run-wiki-minutes.js';

// 유효 페이로드(요청 본문 계약).
function validBody(over: Record<string, unknown> = {}) {
  return {
    action: 'continue',
    pageTitle: '온보딩 가이드',
    pageBody: '## 개요\n절차.',
    assistantAgentId: 7,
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
  app.use(createWikiRouter({ client: {} as never }));
  return app;
}

beforeEach(() => vi.clearAllMocks());

describe('wikiComposeSchema', () => {
  // WP-1322: 새 단계는 그대로, 옛 값(DEEP)은 롤링 배포 호환으로 받아 DEFAULT 로 바꾼다.
  it('thinkingDepth 새 단계는 그대로, 옛 값은 DEFAULT, 그 밖은 거절', () => {
    expect(wikiComposeSchema.parse(validBody({ thinkingDepth: 'LOW' })).thinkingDepth).toBe('LOW');
    expect(wikiComposeSchema.parse(validBody({ thinkingDepth: 'DEEP' })).thinkingDepth).toBe('DEFAULT');
    expect(wikiComposeSchema.safeParse(validBody({ thinkingDepth: 'low' })).success).toBe(false);
  });

  it('유효 페이로드는 파싱 성공', () => {
    expect(wikiComposeSchema.safeParse(validBody()).success).toBe(true);
  });

  // WP-674: 초안 지시문(prompt)은 API 와 같은 4000자 상한.
  it('prompt 가 4000자를 넘으면 파싱 실패, 4000자는 통과', () => {
    expect(wikiComposeSchema.safeParse(validBody({ prompt: '가'.repeat(4000) })).success).toBe(true);
    expect(wikiComposeSchema.safeParse(validBody({ prompt: '가'.repeat(4001) })).success).toBe(false);
  });

  it('action 이 enum 밖이면 파싱 실패', () => {
    expect(wikiComposeSchema.safeParse(validBody({ action: 'unknown_action' })).success).toBe(
      false
    );
  });

  // WP-1302: HTML 블록 고치기 — fix_html 액션과 고른 요소 설명(targets, 10개 · 개당 2000자 상한).
  it('fix_html 과 targets 를 받고, targets 상한을 넘으면 파싱 실패', () => {
    const ok = wikiComposeSchema.safeParse(
      validBody({ action: 'fix_html', selection: '<p>x</p>', prompt: '색', targets: ['a'.repeat(2000)] }),
    );
    expect(ok.success).toBe(true);
    expect(ok.success && ok.data.targets).toEqual(['a'.repeat(2000)]);
    expect(wikiComposeSchema.safeParse(validBody({ action: 'fix_html', targets: ['a'.repeat(2001)] })).success).toBe(false);
    expect(
      wikiComposeSchema.safeParse(validBody({ action: 'fix_html', targets: Array.from({ length: 11 }, () => 'x') })).success,
    ).toBe(false);
    // API 는 targets 가 없으면 필드를 뺀다 — null 은 받지 않는다(zod optional).
    expect(wikiComposeSchema.safeParse(validBody({ targets: null })).success).toBe(false);
  });

  it('비서 필드 누락 → 파싱 실패', () => {
    const { assistantAgentId: _omit, ...rest } = validBody();
    void _omit;
    expect(wikiComposeSchema.safeParse(rest).success).toBe(false);
  });
});

describe('POST /wiki/compose', () => {
  it('델타 2개 → event: delta 2개 + event: done 발행', async () => {
    // 러너가 onDelta 를 2회 호출(점진 write) 후 정상 종료.
    vi.mocked(runWikiCompose).mockImplementation(async (_input, _deps, onDelta) => {
      onDelta('요약: ');
      onDelta('핵심 내용');
    });
    const res = await request(buildApp()).post('/wiki/compose').send(validBody());
    expect(res.status).toBe(200);
    // 점진 write: supertest 는 전체 본문을 모으므로 타이밍이 아닌 청크 분리(2개 delta)를 검증한다.
    const deltas = res.text.match(/event: delta\n/g) ?? [];
    expect(deltas).toHaveLength(2);
    expect(res.text).toContain('data: {"text":"요약: "}');
    expect(res.text).toContain('data: {"text":"핵심 내용"}');
    expect(res.text).toContain('event: done\ndata: {}');
    // 러너에 파싱된 페이로드가 그대로 전달됐는지 회귀 가드.
    expect(runWikiCompose).toHaveBeenCalledWith(
      expect.objectContaining({ action: 'continue', assistantAgentId: 7 }),
      expect.anything(),
      expect.any(Function),
      expect.anything(),
    );
  });

  it('잘못된 페이로드 → 400 (러너 미호출)', async () => {
    const res = await request(buildApp()).post('/wiki/compose').send(validBody({ action: 'nope' }));
    expect(res.status).toBe(400);
    expect(runWikiCompose).not.toHaveBeenCalled();
  });

  it('러너 오류 → event: error 발행', async () => {
    vi.mocked(runWikiCompose).mockRejectedValue(new Error('cli boom'));
    const res = await request(buildApp()).post('/wiki/compose').send(validBody());
    expect(res.text).toContain('event: error');
    expect(res.text).toContain('compose_failed');
  });

  // WP-1828: 러너는 성공했어도 SSE 단계 오류면 기록은 FAILED·stream_error.
  it('WP-1828: 러너 성공 뒤 오류가 나면 기록은 FAILED·stream_error', async () => {
    const records: AiRunRecord[] = [];
    const app = express();
    app.use(express.json());
    app.use(aiRunScopeMiddleware({ enqueue: (r) => void records.push(r) }));
    app.use(createWikiRouter({ client: {} as never }));
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    vi.mocked(runWikiCompose).mockImplementation(async () => {
      const s = currentAiRunScope()!;
      s.runnerStarted('m', 'c');
      s.runnerFinished({ ok: true, usage: null });
      throw new Error('stream broke');
    });
    const res = await request(app).post('/wiki/compose').send(validBody());
    expect(res.text).toContain('event: error');
    await vi.waitFor(() => expect(records.map((r) => r.status)).toEqual(['RUNNING', 'FAILED']));
    expect(records[1]).toMatchObject({ errorReason: 'stream_error', errorDetail: 'stream broke' });
  });
});

describe('wikiComposeSchema — WP-301', () => {
  it('summarize 액션은 제거되어 파싱 실패', () => {
    expect(wikiComposeSchema.safeParse(validBody({ action: 'summarize' })).success).toBe(false);
  });
});

// WP-301 노트 상단 요약 — 비스트리밍 단발.
describe('POST /wiki/summarize', () => {
  const body = {
    title: '주간회의',
    body: '## 결정\n배포 확정.',
    assistantAgentId: 7,
    model: 'claude-sonnet-4-6',
    maxTurns: 3,
    timeoutMs: 60_000,
  };

  it('러너 결과를 {summary} 로 반환', async () => {
    vi.mocked(runWikiSummarize).mockResolvedValue({ summary: '배포를 확정했다.' });
    const res = await request(buildApp()).post('/wiki/summarize').send(body);
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ summary: '배포를 확정했다.' });
    expect(runWikiSummarize).toHaveBeenCalledWith(expect.objectContaining({ title: '주간회의', assistantAgentId: 7 }), expect.anything());
  });

  it('필수 필드 누락 → 400, 러너 미호출', async () => {
    const { body: _b, ...rest } = body;
    void _b;
    const res = await request(buildApp()).post('/wiki/summarize').send(rest);
    expect(res.status).toBe(400);
    expect(runWikiSummarize).not.toHaveBeenCalled();
  });

  it('러너 실패 → 502', async () => {
    vi.mocked(runWikiSummarize).mockRejectedValue(new Error('boom'));
    const res = await request(buildApp()).post('/wiki/summarize').send(body);
    expect(res.status).toBe(502);
    expect(res.body).toEqual({ error: 'wiki-summarize_failed' });
  });
});

describe('compose 스키마 — 읽기 전용 메모리 (WP-381)', () => {
  it('memories 를 받는다(없으면 빈 배열)', () => {
    const ok = { id: 3, kind: 'PREFERENCE', content: '개조식', scope: 'WIKI' };
    expect(wikiComposeSchema.parse(validBody({ memories: [ok, 'x'] })).memories).toEqual([ok]);
    expect(wikiComposeSchema.parse(validBody()).memories).toEqual([]);
  });

  it('WP-386: sharedMemories 를 걸러 받고, 없으면 빈 배열·0', () => {
    const ok = { space: '개발팀 노트', content: '용어집은 이 스페이스에' };
    const parsed = wikiComposeSchema.parse(validBody({ sharedMemories: [ok, 'x'], sharedMemoryMoreCount: 1 }));
    expect(parsed.sharedMemories).toEqual([ok]);
    expect(parsed.sharedMemoryMoreCount).toBe(1);
    expect(wikiComposeSchema.parse(validBody()).sharedMemories).toEqual([]);
  });
});

// WP-3233 회의록 항목 뽑기
describe('POST /wiki/minutes', () => {
  const body = (over: Record<string, unknown> = {}) => ({
    step: 'extract',
    title: '주간회의',
    notes: '',
    utterances: [{ n: 1, speaker: '김', text: '안녕' }],
    assistantAgentId: 7,
    model: 'claude-sonnet-4-6',
    maxTurns: 1,
    timeoutMs: 180_000,
    ...over,
  });

  it('항목을 {items} 로 돌려준다', async () => {
    vi.mocked(runWikiMinutes).mockResolvedValue({ items: [] });
    const res = await request(buildApp()).post('/wiki/minutes').send(body());
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ items: [] });
  });

  it('API 가 쓰지 않는 쪽을 null 로 보내도 받는다(extract 의 items·merge 의 utterances)', async () => {
    vi.mocked(runWikiMinutes).mockResolvedValue({ items: [] });
    const extract = await request(buildApp()).post('/wiki/minutes').send(body({ items: null }));
    expect(extract.status).toBe(200);
    const item = { section: 'todo', text: '정리', owner: null, due: null, refs: [1] };
    const merge = await request(buildApp())
      .post('/wiki/minutes')
      .send(body({ step: 'merge', utterances: null, items: [item] }));
    expect(merge.status).toBe(200);
  });

  it('발화가 비면 400 이고 AI 를 부르지 않는다', async () => {
    const res = await request(buildApp()).post('/wiki/minutes').send(body({ utterances: [] }));
    expect(res.status).toBe(400);
    expect(runWikiMinutes).not.toHaveBeenCalled();
  });

  it('merge 에 항목이 없으면 400', async () => {
    const res = await request(buildApp()).post('/wiki/minutes').send(body({ step: 'merge', utterances: undefined }));
    expect(res.status).toBe(400);
  });

  it('모델 출력이 깨져 실패하면 502', async () => {
    vi.mocked(runWikiMinutes).mockRejectedValue(new Error('invalid_minutes'));
    const res = await request(buildApp()).post('/wiki/minutes').send(body());
    expect(res.status).toBe(502);
  });
});
