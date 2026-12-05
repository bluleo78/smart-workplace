// HttpWorksClient 의 요청 끊기 테스트(WP-2361 리뷰 후속).
import { describe, expect, it, vi } from 'vitest';
import { HttpWorksClient } from './client.js';

/** 받은 RequestInit 을 남기고 빈 성공 응답을 돌려주는 가짜 fetch. */
function fakeFetch() {
  const inits: RequestInit[] = [];
  const impl = vi.fn(async (_url: string | URL | Request, init?: RequestInit) => {
    inits.push(init ?? {});
    return new Response('{}', { status: 200, headers: { 'Content-Type': 'application/json' } });
  });
  return { impl: impl as unknown as typeof fetch, inits };
}

describe('HttpWorksClient.reportObserved', () => {
  it('abortsRequestWhenCallerSignalAborts', async () => {
    // 버린 관찰 보고의 signal 이 끊기면 그 요청의 fetch signal 도 끊긴다 — 제한 시간(10초)과 함께 묶는다
    const { impl, inits } = fakeFetch();
    const client = new HttpWorksClient('http://works', 'token', impl);
    const controller = new AbortController();
    await client.reportObserved([], undefined, undefined, undefined, controller.signal);
    const signal = inits[0]!.signal!;
    expect(signal.aborted).toBe(false);
    controller.abort();
    expect(signal.aborted).toBe(true);
  });

  it('usesTimeoutOnlyWithoutCallerSignal', async () => {
    const { impl, inits } = fakeFetch();
    const client = new HttpWorksClient('http://works', 'token', impl);
    await client.reportObserved([]);
    expect(inits[0]!.signal).toBeInstanceOf(AbortSignal);
    expect(inits[0]!.signal!.aborted).toBe(false);
  });
});

// 읽기 호출도 호출자 signal 을 fetch 로 넘긴다 — 끊긴 회차의 Works 호출이 남지 않게(WP-2409)
describe('HttpWorksClient passesTheSignalToFetch', () => {
  it('getDesired 와 issueAgentKey 가 받은 signal 을 fetch 에 묶는다', async () => {
    const { impl, inits } = fakeFetch();
    const client = new HttpWorksClient('http://works', 'token', impl);
    const controller = new AbortController();
    await client.getDesired(controller.signal);
    await client.issueAgentKey(1, controller.signal);
    expect(inits[0]!.signal!.aborted).toBe(false);
    expect(inits[1]!.signal!.aborted).toBe(false);
    controller.abort();
    expect(inits[0]!.signal!.aborted).toBe(true);
    expect(inits[1]!.signal!.aborted).toBe(true);
  });

  it('비밀 받기 세 호출도 signal 을 묶는다', async () => {
    const { impl, inits } = fakeFetch();
    const client = new HttpWorksClient('http://works', 'token', impl);
    const controller = new AbortController();
    await client.getClaudeSecret(1, controller.signal);
    await client.getLoginSecret(1, controller.signal);
    await client.getRepoSecrets(1, controller.signal);
    controller.abort();
    expect(inits.map((i) => i.signal!.aborted)).toEqual([true, true, true]);
  });
});
