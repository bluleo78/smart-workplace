// 묶음 전송기(WP-1828) — 버퍼·묶음 크기·주기·상한·실패 격리·동시 flush.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { AiRunReporter, formatRunIds } from './reporter.js';
import type { AiRunRecord } from './types.js';

/** 테스트용 레코드 — runId 로 구분한다. */
function rec(id: number, tenantId: number | null = 1): AiRunRecord {
  return {
    runId: `r-${id}`, tenantId, kind: 'ISSUE_CHAT', targetType: null, targetId: null, targetLabel: null,
    actorType: null, actorId: null, sourceAt: null, startedAt: '2026-01-01T00:00:00Z', endedAt: null,
    inputTokens: null, outputTokens: null, cacheReadTokens: null, cacheWriteTokens: null, model: null,
    credentialLabel: null, status: 'SUCCEEDED', errorReason: null, errorDetail: null, attempt: 1,
  };
}

describe('AiRunReporter', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('버퍼가 비어 있고 진행 중인 flush 도 없으면 flush 는 아무것도 보내지 않는다', async () => {
    const send = vi.fn().mockResolvedValue(undefined);
    await new AiRunReporter({ send }).flush();
    expect(send).not.toHaveBeenCalled();
  });

  it('tenantId 없는 레코드는 넣지 않는다', () => {
    const r = new AiRunReporter({ send: vi.fn().mockResolvedValue({}) });
    r.enqueue(rec(1, null));
    expect(r.size).toBe(0);
  });

  it('100건이 되면 바로 보낸다', async () => {
    const send = vi.fn().mockResolvedValue({});
    const r = new AiRunReporter({ send });
    for (let i = 0; i < 100; i++) r.enqueue(rec(i));
    await vi.advanceTimersByTimeAsync(0);
    expect(send).toHaveBeenCalledTimes(1);
    expect(send.mock.calls[0][0]).toHaveLength(100);
  });

  it('2초 지나면 쌓인 것을 보낸다', async () => {
    const send = vi.fn().mockResolvedValue({});
    const r = new AiRunReporter({ send });
    r.start();
    r.enqueue(rec(1));
    await vi.advanceTimersByTimeAsync(1_999);
    expect(send).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(2);
    expect(send).toHaveBeenCalledTimes(1);
    r.stop();
  });

  it('flush 는 500건씩 나눠 보낸다', async () => {
    const send = vi.fn().mockResolvedValue({});
    const r = new AiRunReporter({ send, batchSize: 100_000 });
    for (let i = 0; i < 1_200; i++) r.enqueue(rec(i));
    await r.flush();
    expect(send.mock.calls.map((c) => c[0].length)).toEqual([500, 500, 200]);
    expect(r.size).toBe(0);
  });

  it('상한 2000 을 넘으면 가장 오래된 것을 버리고 경고한다', async () => {
    const log = vi.fn();
    const send = vi.fn().mockReturnValue(new Promise(() => {}));
    const r = new AiRunReporter({ send, log, batchSize: 100_000 });
    for (let i = 0; i < 2_001; i++) r.enqueue(rec(i));
    expect(r.size).toBe(2_000);
    r.start();
    await vi.advanceTimersByTimeAsync(2_000);
    expect(log).toHaveBeenCalledTimes(1);
    expect(log.mock.calls[0][0]).toContain('1건');
    expect(send.mock.calls[0][0][0].runId).toBe('r-1');
    r.stop();
  });

  it('send 가 한 번 실패하면 retryDelayMs 뒤 같은 묶음을 한 번 더 보낸다 (WP-2235)', async () => {
    const log = vi.fn();
    const send = vi.fn().mockRejectedValueOnce(new Error('boom')).mockResolvedValueOnce({});
    const r = new AiRunReporter({ send, log });
    r.enqueue(rec(1));
    r.enqueue(rec(2));
    const p = r.flush();
    await vi.advanceTimersByTimeAsync(0);
    expect(send).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(500);
    await p;
    expect(send).toHaveBeenCalledTimes(2);
    expect(send.mock.calls[1][0].map((x: AiRunRecord) => x.runId)).toEqual(['r-1', 'r-2']);
    expect(log).not.toHaveBeenCalled();
  });

  it('send 가 두 번 다 reject 해도 throw 하지 않고 그 묶음은 버리며 run_id 를 남긴다', async () => {
    const log = vi.fn();
    const send = vi.fn().mockRejectedValue(new Error('boom'));
    const r = new AiRunReporter({ send, log });
    r.enqueue(rec(1));
    r.enqueue(rec(2));
    const p = r.flush();
    await vi.advanceTimersByTimeAsync(500);
    await expect(p).resolves.toBeUndefined();
    expect(send).toHaveBeenCalledTimes(2);
    expect(r.size).toBe(0);
    expect(log).toHaveBeenCalledTimes(1);
    expect(log.mock.calls[0][0]).toContain('run_id: r-1, r-2');
  });

  /** axios 오류 흉내 — isAxiosError 플래그와 response.status 만 갖춘다. */
  function httpError(status: number | undefined, message: string): Error {
    return Object.assign(new Error(message), { isAxiosError: true, response: status === undefined ? undefined : { status } });
  }

  it.each([400, 401, 403, 404])('HTTP %i 는 다시 보내도 똑같이 실패하므로 재시도 없이 바로 버리고 run_id 를 남긴다 (WP-2235)', async (status) => {
    const log = vi.fn();
    const send = vi.fn().mockRejectedValue(httpError(status, 'client-err'));
    const r = new AiRunReporter({ send, log });
    r.enqueue(rec(1));
    const p = r.flush();
    await vi.advanceTimersByTimeAsync(500);
    await p;
    expect(send).toHaveBeenCalledTimes(1);
    expect(r.size).toBe(0);
    expect(log).toHaveBeenCalledTimes(1);
    expect(log.mock.calls[0][0]).toContain('run_id: r-1');
  });

  /** 타임아웃 오류 흉내 — axios 가 응답 없이 10초 기다린 뒤 내는 오류. */
  function timeoutError(code: string): Error {
    return Object.assign(httpError(undefined, 'timeout of 10000ms exceeded'), { code });
  }

  // 코드·종료 여부별 기대 전송 횟수 — 평상시 타임아웃은 재시도(2회), 종료 중 타임아웃은 바로 버림(1회), 종료 중 5xx 는 재시도(2회).
  it.each([
    ['ECONNABORTED', false, 2],
    ['ETIMEDOUT', false, 2],
    ['ECONNABORTED', true, 1],
    ['ETIMEDOUT', true, 1],
    ['HTTP503', true, 2],
  ] as const)('오류 %s, 종료 중=%s 이면 send 를 %i번 부른다 (WP-2235 리뷰 후속)', async (code, shuttingDown, calls) => {
    const log = vi.fn();
    const err = code === 'HTTP503' ? httpError(503, 'unavailable') : timeoutError(code);
    const send = vi.fn().mockRejectedValueOnce(err).mockResolvedValue({});
    if (calls === 1) send.mockRejectedValue(err); // 재시도하지 않는 경우 — 호출이 늘면 실패하도록 계속 거부
    const r = new AiRunReporter({ send, log });
    r.enqueue(rec(1));
    if (shuttingDown) r.beginShutdown();
    const p = r.flush();
    await vi.advanceTimersByTimeAsync(500);
    await p;
    expect(send).toHaveBeenCalledTimes(calls);
    expect(log).toHaveBeenCalledTimes(calls === 1 ? 1 : 0);
    if (calls === 1) expect(log.mock.calls[0][0]).toContain('run_id: r-1');
  });

  it('formatRunIds 는 50개까지만 적고 나머지는 「외 n건」으로 줄인다', () => {
    const ids = Array.from({ length: 53 }, (_, i) => `r-${i}`);
    const s = formatRunIds(ids);
    expect(s).toContain('r-49');
    expect(s).not.toContain('r-50');
    expect(s.endsWith(' 외 3건')).toBe(true);
    expect(formatRunIds(['a', 'b'])).toBe('a, b');
  });

  it.each([500, 502, 503, 429, undefined])('HTTP 상태 %s 는 일시 오류로 보고 한 번 재시도한다 (WP-2235)', async (status) => {
    const log = vi.fn();
    const send = vi.fn().mockRejectedValueOnce(httpError(status, 'transient')).mockResolvedValueOnce({});
    const r = new AiRunReporter({ send, log });
    r.enqueue(rec(1));
    const p = r.flush();
    await vi.advanceTimersByTimeAsync(500);
    await p;
    expect(send).toHaveBeenCalledTimes(2);
    expect(log).not.toHaveBeenCalled();
  });

  it('두 번 다 실패하면 경고에 첫 오류와 재시도 오류를 모두 적는다 (WP-2235)', async () => {
    const log = vi.fn();
    const send = vi.fn().mockRejectedValueOnce(httpError(503, 'first-fail')).mockRejectedValueOnce(httpError(500, 'second-fail'));
    const r = new AiRunReporter({ send, log });
    r.enqueue(rec(1));
    const p = r.flush();
    await vi.advanceTimersByTimeAsync(500);
    await p;
    const m = log.mock.calls[0][0] as string;
    expect(m).toContain('첫 시도: first-fail');
    expect(m).toContain('재시도: second-fail');
  });

  it('버린 묶음의 run_id 는 50개까지만 적고 나머지 수를 붙인다', async () => {
    const log = vi.fn();
    const send = vi.fn().mockRejectedValue(new Error('boom'));
    const r = new AiRunReporter({ send, log, batchSize: 100_000 });
    for (let i = 0; i < 60; i++) r.enqueue(rec(i));
    const p = r.flush();
    await vi.advanceTimersByTimeAsync(500);
    await p;
    const m = log.mock.calls[0][0] as string;
    expect(m).toContain('r-49');
    expect(m).not.toContain('r-50');
    expect(m).toContain('외 10건');
  });

  it('send 가 동기 throw 해도 flush 는 throw 하지 않고 재시도 2회 뒤 버린다', async () => {
    const log = vi.fn();
    const send = vi.fn(() => {
      throw new Error('sync');
    });
    const r = new AiRunReporter({ send, log });
    r.enqueue(rec(1));
    const p = r.flush();
    await vi.advanceTimersByTimeAsync(500);
    await expect(p).resolves.toBeUndefined();
    expect(send).toHaveBeenCalledTimes(2);
    expect(log).toHaveBeenCalledTimes(1);
  });

  it('flush 동시 호출에도 같은 레코드를 두 번 보내지 않는다', async () => {
    const sent: string[] = [];
    const send = vi.fn(async (runs: AiRunRecord[]) => {
      await Promise.resolve();
      sent.push(...runs.map((x) => x.runId));
    });
    const r = new AiRunReporter({ send, batchSize: 100_000 });
    for (let i = 0; i < 700; i++) r.enqueue(rec(i));
    await Promise.all([r.flush(), r.flush()]);
    expect(sent).toHaveLength(700);
    expect(new Set(sent).size).toBe(700);
  });

  it('진행 중 flush 동안 쌓인 레코드도 flush 한 번으로 모두 한 번씩 보낸다', async () => {
    const sent: string[] = [];
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    let first = true;
    const send = vi.fn(async (runs: AiRunRecord[]) => {
      if (first) {
        first = false;
        await gate;
      }
      sent.push(...runs.map((x) => x.runId));
    });
    const r = new AiRunReporter({ send, batchSize: 100_000 });
    r.enqueue(rec(1));
    const inflight = r.flush();
    await Promise.resolve();
    r.enqueue(rec(2));
    r.enqueue(rec(3));
    const second = r.flush();
    release();
    await Promise.all([inflight, second]);
    await r.flush();
    expect(sent.sort()).toEqual(['r-1', 'r-2', 'r-3']);
    expect(r.size).toBe(0);
  });

  it('log 가 throw 해도 flush 는 reject 하지 않는다', async () => {
    const r = new AiRunReporter({
      send: vi.fn().mockRejectedValue(new Error('x')),
      log: () => {
        throw new Error('log');
      },
    });
    r.enqueue(rec(1));
    const p = r.flush();
    await vi.advanceTimersByTimeAsync(500);
    await expect(p).resolves.toBeUndefined();
  });

  it('진행 중 flush 가 있으면 batchSize 에 닿아도 새 flush 를 또 걸지 않는다', async () => {
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const send = vi.fn(async () => {
      await gate;
    });
    const r = new AiRunReporter({ send, batchSize: 2 });
    r.enqueue(rec(1));
    r.enqueue(rec(2));
    await Promise.resolve();
    r.enqueue(rec(3));
    r.enqueue(rec(4));
    expect(send).toHaveBeenCalledTimes(1);
    release();
    await r.flush();
    expect(r.size).toBe(0);
  });
});
