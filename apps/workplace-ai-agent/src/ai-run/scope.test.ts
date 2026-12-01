import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AiRunScope, closeOpenAiRunScopes, currentAiRunScope, resetAiRunShutdownForTest, withAiRunScope } from './scope.js';
import { RunnerLimitError } from '../agent/runner-limit.js';
import type { AiRunRecord } from './types.js';

const NOW = new Date('2026-01-01T00:00:00.000Z');

function make(extra: Record<string, unknown> = {}) {
  const sink: AiRunRecord[] = [];
  const scope = new AiRunScope({ kind: 'AI_CHAT', tenantId: 1, ...extra }, { enqueue: (r) => void sink.push(r) }, () => NOW);
  return { sink, scope };
}

// AiRunScope 동작 검증 (WP-1828)
describe('AiRunScope', () => {
  // WP-2105: 모델 출력 원문 기억·강제 실패 사유
  it('noteOutput 뒤 markFailed 하고 close 하면 사유·상세가 기록된다', () => {
    const { sink, scope } = make();
    scope.runnerStarted('m', 'c');
    scope.runnerFinished({ ok: true, usage: null });
    scope.noteOutput('abc', 1);
    scope.markFailed('model_output_invalid', 'd');
    scope.close({ ok: false });
    expect(sink[1]).toMatchObject({ status: 'FAILED', errorReason: 'model_output_invalid', errorDetail: 'd' });
  });

  it('러너 실패 뒤 markFailed 해도 사유는 runner_error', () => {
    const { sink, scope } = make();
    scope.runnerStarted('m', 'c');
    scope.runnerFinished({ ok: false, usage: null, error: new Error('x') });
    scope.markFailed('model_output_invalid', 'd');
    scope.close({ ok: false });
    expect(sink[1]).toMatchObject({ errorReason: 'runner_error' });
  });

  it('noteOutput 은 앞 1000자와 전체 길이를 기억한다', () => {
    const { scope } = make();
    expect(scope.lastOutput).toBeNull();
    scope.noteOutput('a'.repeat(1500), 3);
    expect(scope.lastOutput).toEqual({ head: 'a'.repeat(1000), length: 1500, chunks: 3 });
  });

  it('hasForcedFailure 는 markFailed 뒤에만 true', () => {
    const { scope } = make();
    expect(scope.hasForcedFailure).toBe(false);
    scope.markFailed('r');
    expect(scope.hasForcedFailure).toBe(true);
  });

  it('runner 없이 close 하면 아무것도 넣지 않는다', () => {
    const { sink, scope } = make();
    scope.close({ ok: true });
    expect(sink).toHaveLength(0);
  });

  it('첫 runnerStarted 때 RUNNING 한 건, 두 번째 호출은 더 넣지 않는다', () => {
    const { sink, scope } = make();
    scope.runnerStarted('m1', 'cred');
    scope.runnerStarted('m2', 'cred');
    expect(sink).toHaveLength(1);
    expect(sink[0]).toMatchObject({ status: 'RUNNING', startedAt: NOW.toISOString(), endedAt: null, attempt: 1, kind: 'AI_CHAT', tenantId: 1 });
  });

  it('두 번 호출한 usage 를 합치고 모델은 마지막 값', () => {
    const { sink, scope } = make();
    scope.runnerStarted('m1', 'cred');
    scope.runnerFinished({ ok: true, usage: { inputTokens: 10, outputTokens: 5, cacheReadTokens: 7 } });
    scope.runnerStarted('m2', 'cred');
    scope.runnerFinished({ ok: true, usage: { inputTokens: 1, outputTokens: 2 } });
    scope.close({ ok: true });
    expect(sink).toHaveLength(2);
    expect(sink[1]).toMatchObject({
      status: 'SUCCEEDED', inputTokens: 11, outputTokens: 7, cacheReadTokens: 7, cacheWriteTokens: null,
      model: 'm2', credentialLabel: 'cred', errorReason: null,
    });
  });

  it('러너 하나라도 실패면 FAILED·runner_error, detail 은 오류 메시지 2000자 자름', () => {
    const { sink, scope } = make();
    scope.runnerStarted('m', 'c');
    scope.runnerFinished({ ok: false, usage: null, error: new Error('x'.repeat(3000)) });
    scope.close({ ok: true });
    expect(sink[1].status).toBe('FAILED');
    expect(sink[1].errorReason).toBe('runner_error');
    expect(sink[1].errorDetail).toHaveLength(2000);
    expect(sink[1].inputTokens).toBeNull();
  });

  it('close 사유가 우선한다', () => {
    const { sink, scope } = make();
    scope.runnerStarted('m', 'c');
    scope.close({ ok: false, reason: 'http_500', detail: 'boom' });
    expect(sink[1]).toMatchObject({ status: 'FAILED', errorReason: 'http_500', errorDetail: 'boom' });
  });

  it('close 두 번 불러도 한 건', () => {
    const { sink, scope } = make();
    scope.runnerStarted('m', 'c');
    scope.close({ ok: true });
    scope.close({ ok: false });
    expect(sink.filter((r) => r.status !== 'RUNNING')).toHaveLength(1);
  });

  it('withAiRunScope 안 async 경계 뒤에도 currentAiRunScope 가 같은 범위, close 뒤에는 undefined', async () => {
    const { scope } = make();
    await withAiRunScope(scope, async () => {
      await new Promise((r) => setTimeout(r, 1));
      expect(currentAiRunScope()).toBe(scope);
      scope.close({ ok: true });
      expect(currentAiRunScope()).toBeUndefined();
    });
    expect(currentAiRunScope()).toBeUndefined();
  });

  it('sink.enqueue 가 throw 해도 close 가 throw 하지 않는다', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      const scope = new AiRunScope({ kind: 'K' }, { enqueue: () => { throw new Error('boom'); } }, () => NOW);
      expect(() => {
        scope.runnerStarted('m', 'c');
        scope.close({ ok: true });
      }).not.toThrow();
      expect(warn).toHaveBeenCalled();
    } finally {
      warn.mockRestore();
    }
  });

  it('유한수가 아닌 토큰 값은 합에서 건너뛴다', () => {
    const { sink, scope } = make();
    scope.runnerStarted('m', 'c');
    scope.runnerFinished({ ok: true, usage: { inputTokens: Number.NaN, outputTokens: 4, cacheReadTokens: Infinity } });
    scope.close({ ok: true });
    expect(sink[1]).toMatchObject({ inputTokens: null, outputTokens: 4, cacheReadTokens: null });
  });

  it('러너 실패 뒤 forgiveRunnerFailure 하고 재시도가 성공하면 SUCCEEDED, 토큰은 합쳐 둔다', () => {
    const { sink, scope } = make();
    const first = {};
    const s1 = scope.runnerStarted('m', 'c', first);
    scope.runnerFinished({ ok: false, usage: { inputTokens: 3, outputTokens: 0 }, error: new Error('effort'), startSeq: s1 });
    scope.forgiveRunnerFailure(first);
    scope.runnerStarted('m', 'c');
    scope.runnerFinished({ ok: true, usage: { inputTokens: 4, outputTokens: 0 } });
    scope.close({ ok: true });
    expect(sink[1]).toMatchObject({ status: 'SUCCEEDED', errorReason: null, errorDetail: null, inputTokens: 7 });
  });

  it('forgive 는 그 호출의 실패만 지운다 — 다른 호출의 실패가 남으면 FAILED, 사유는 남은 것', () => {
    const { sink, scope } = make();
    const a = {};
    const b = {};
    const sa = scope.runnerStarted('m', 'c', a);
    const sb = scope.runnerStarted('m', 'c', b);
    scope.runnerFinished({ ok: false, usage: null, error: new Error('A'), startSeq: sa });
    scope.runnerFinished({ ok: false, usage: null, error: new Error('B'), startSeq: sb });
    scope.forgiveRunnerFailure(b);
    scope.runnerFinished({ ok: true, usage: null });
    scope.close({ ok: true });
    expect(sink[1]).toMatchObject({ status: 'FAILED', errorReason: 'runner_error', errorDetail: 'A' });
  });

  it('markFailed 하면 close(ok) 도 FAILED 와 그 사유로 기록한다', () => {
    const { sink, scope } = make();
    scope.runnerStarted('m', 'c');
    scope.runnerFinished({ ok: true, usage: null });
    scope.markFailed('stream_error', 'boom');
    scope.close({ ok: true });
    expect(sink[1]).toMatchObject({ status: 'FAILED', errorReason: 'stream_error', errorDetail: 'boom' });
  });

  it('러너 실패 + markFailed(stream_error) 면 사유는 runner_error, 상세는 러너 오류', () => {
    const { sink, scope } = make();
    scope.runnerStarted('m', 'c');
    scope.runnerFinished({ ok: false, usage: null, error: new Error('provider 401') });
    scope.markFailed('stream_error', 'sse broke');
    scope.close({ ok: true });
    expect(sink[1]).toMatchObject({ status: 'FAILED', errorReason: 'runner_error', errorDetail: 'provider 401' });
  });

  it('러너 성공 + markFailed 면 stream_error', () => {
    const { sink, scope } = make();
    scope.runnerStarted('m', 'c');
    scope.runnerFinished({ ok: true, usage: null });
    scope.markFailed('stream_error', 'sse broke');
    scope.close({ ok: true });
    expect(sink[1]).toMatchObject({ status: 'FAILED', errorReason: 'stream_error', errorDetail: 'sse broke' });
  });

  // 원인별 실패 사유 (WP-2106)
  const LIMIT = new Error("API Error: You've hit your org's monthly spend limit");

  // 용서는 그 호출의 실패만 지운다 (WP-2122)
  it('forgive_withCall_removesOnlyThatCallsFailure', () => {
    const { sink, scope } = make();
    const a = {};
    const b = {};
    const sa = scope.runnerStarted('m', 'c', a);
    const sb = scope.runnerStarted('m', 'c', b);
    scope.runnerFinished({ ok: false, usage: null, error: new Error('effort rejected'), startSeq: sa });
    scope.runnerFinished({ ok: false, usage: null, error: LIMIT, startSeq: sb });
    scope.forgiveRunnerFailure(a);
    const retry = scope.runnerStarted('m', 'c', a);
    scope.runnerFinished({ ok: true, usage: null, startSeq: retry });
    scope.close({ ok: true });
    expect(sink[1]).toMatchObject({ status: 'FAILED', errorReason: 'provider_limit' });
  });

  it('forgive_unknownCall_removesNothing', () => {
    const { sink, scope } = make();
    const x = {};
    const sx = scope.runnerStarted('m', 'c', x);
    scope.runnerFinished({ ok: false, usage: null, error: LIMIT, startSeq: sx });
    scope.forgiveRunnerFailure({});
    scope.close({ ok: true });
    expect(sink[1]).toMatchObject({ status: 'FAILED' });
  });

  it('forgive_callWithoutFailure_removesNothing', () => {
    const { sink, scope } = make();
    const a = {};
    const b = {};
    const sa = scope.runnerStarted('m', 'c', a);
    const sb = scope.runnerStarted('m', 'c', b);
    scope.runnerFinished({ ok: true, usage: null, startSeq: sa });
    scope.runnerFinished({ ok: false, usage: null, error: LIMIT, startSeq: sb });
    scope.forgiveRunnerFailure(a);
    scope.close({ ok: true });
    expect(sink[1]).toMatchObject({ status: 'FAILED' });
  });

  it('close_limitRunnerError_beatsHttpReason', () => {
    const { sink, scope } = make();
    scope.runnerStarted('m', 'c');
    scope.runnerFinished({ ok: false, usage: null, error: LIMIT });
    scope.close({ ok: false, reason: 'http_503' });
    expect(sink[1]).toMatchObject({ status: 'FAILED', errorReason: 'provider_limit' });
  });

  it('close_withoutRunnerError_keepsHttpReason', () => {
    const { sink, scope } = make();
    scope.runnerStarted('m', 'c');
    scope.close({ ok: false, reason: 'http_502' });
    expect(sink[1].errorReason).toBe('http_502');
  });

  it('close_limitRunnerError_thenHttp422_keepsHttp422', () => {
    const { sink, scope } = make();
    scope.runnerStarted('m', 'c');
    scope.runnerFinished({ ok: false, usage: null, error: LIMIT });
    scope.close({ ok: false, reason: 'http_422' });
    expect(sink[1].errorReason).toBe('http_422');
  });

  it('close_multipleRunnerErrors_classifiesLast', () => {
    const { sink, scope } = make();
    scope.runnerStarted('m', 'c');
    scope.runnerFinished({ ok: false, usage: null, error: LIMIT });
    scope.runnerFinished({ ok: false, usage: null, error: new RunnerLimitError('timeout', 'x timeout after 1ms') });
    scope.close({ ok: false, reason: 'http_502' });
    expect(sink[1].errorReason).toBe('timeout');
  });

  it('close_unclassifiedRunnerError_keepsHttpReason', () => {
    const { sink, scope } = make();
    scope.runnerStarted('m', 'c');
    scope.runnerFinished({ ok: false, usage: null, error: new Error('boom') });
    scope.close({ ok: false, reason: 'http_502' });
    expect(sink[1].errorReason).toBe('http_502');
  });

  it('close_limitRunnerError_beatsHandlerError_whenFailureCameFromIt', () => {
    // 라우트의 실패 오류가 그 러너 오류 자체이거나, cause 로 감싼 것이거나, 같은 메시지로 다시 던진 것이면 분류 사유가 이긴다.
    for (const error of [LIMIT, new Error('wrapped', { cause: LIMIT }), new Error(LIMIT.message)]) {
      const { sink, scope } = make();
      scope.runnerStarted('m', 'c');
      scope.runnerFinished({ ok: false, usage: null, error: LIMIT });
      scope.close({ ok: false, reason: 'handler_error', error });
      expect(sink[1].errorReason).toBe('provider_limit');
    }
  });

  it('close_bypassedLimitRunnerError_thenOtherFailure_keepsRouteReason', () => {
    // 앞서 우회된 러너 한도 오류가 있어도 라우트가 다른 오류로 실패했으면 그 표지가 남는다 — 한도 초과로 실패율에서 빠지면 안 된다.
    const { sink, scope } = make();
    scope.runnerStarted('m', 'c');
    scope.runnerFinished({ ok: false, usage: null, error: LIMIT });
    scope.runnerStarted('m', 'c');
    scope.runnerFinished({ ok: true, usage: null });
    scope.close({ ok: false, reason: 'handler_error', error: new Error('db down') });
    expect(sink[1]).toMatchObject({ status: 'FAILED', errorReason: 'handler_error', errorDetail: LIMIT.message });
  });

  it('close_limitRunnerError_withoutRouteError_onlyBeatsGenericReasons', () => {
    // 오류 객체 없이 닫으면(미들웨어) 없음·http_5xx·runner_error 에만 이기고, handler_error·stream_error·failed 는 그대로 둔다.
    for (const reason of [undefined, 'http_500', 'runner_error']) {
      const { sink, scope } = make();
      scope.runnerStarted('m', 'c');
      scope.runnerFinished({ ok: false, usage: null, error: LIMIT });
      scope.close({ ok: false, reason });
      expect(sink[1].errorReason).toBe('provider_limit');
    }
    for (const reason of ['handler_error', 'stream_error', 'failed']) {
      const { sink, scope } = make();
      scope.runnerStarted('m', 'c');
      scope.runnerFinished({ ok: false, usage: null, error: LIMIT });
      scope.close({ ok: false, reason });
      expect(sink[1].errorReason).toBe(reason);
    }
  });

  /** 한도 오류로 실패한 러너를 다음 러너 호출로 우회해 성공시킨 범위. */
  function bypassedLimit() {
    const { sink, scope } = make();
    scope.runnerStarted('m', 'c');
    scope.runnerFinished({ ok: false, usage: null, error: LIMIT });
    const startSeq = scope.runnerStarted('m', 'c');
    scope.runnerFinished({ ok: true, usage: null, startSeq });
    return { sink, scope };
  }

  it('close_bypassedLimit_routeOk_keepsProviderLimit', () => {
    // 라우트가 성공하면 우회된 한도 실패는 분류 사유를 지켜 실패율에서 빠진다 — runner_error 로 실패율에 다시 들어가지 않는다.
    const { sink, scope } = bypassedLimit();
    scope.close({ ok: true });
    expect(sink[1]).toMatchObject({ status: 'FAILED', errorReason: 'provider_limit' });
  });

  it('close_bypassedLimit_routeHttp500_keepsHttp500', () => {
    const { sink, scope } = bypassedLimit();
    scope.close({ ok: false, reason: 'http_500' });
    expect(sink[1].errorReason).toBe('http_500');
  });

  it('close_bypassedLimit_routeMarkedStreamError_losesClassification', () => {
    // 라우트가 markFailed 로 스스로 실패를 알렸으면 우회된 한도 실패는 진다.
    const { sink, scope } = bypassedLimit();
    scope.markFailed('stream_error', 'socket');
    scope.close({ ok: true });
    expect(sink[1].errorReason).not.toBe('provider_limit');
  });

  it('close_bypassedLimit_eventErrorFromRunner_keepsProviderLimit', () => {
    // 이벤트 경로: 우회됐더라도 라우트 실패가 바로 그 러너 오류에서 왔으면 분류 사유가 이긴다.
    const { sink, scope } = bypassedLimit();
    scope.close({ ok: false, reason: 'handler_error', error: LIMIT });
    expect(sink[1].errorReason).toBe('provider_limit');
  });

  it('close_limitNotBypassed_http502_providerLimit', () => {
    const { sink, scope } = make();
    scope.runnerStarted('m', 'c');
    scope.runnerFinished({ ok: false, usage: null, error: LIMIT });
    scope.close({ ok: false, reason: 'http_502' });
    expect(sink[1].errorReason).toBe('provider_limit');
  });

  it('close_concurrentRunnerSuccess_doesNotBypassOtherRunnersFailure', () => {
    // 함께 돌던 다른 러너(실패보다 먼저 시작)의 성공은 그 실패를 우회한 것이 아니다 — 우회되지 않은 실패처럼 http_5xx 에 이긴다.
    const { sink, scope } = make();
    const a = scope.runnerStarted('m', 'c');
    const b = scope.runnerStarted('m', 'c');
    scope.runnerFinished({ ok: false, usage: null, error: LIMIT, startSeq: a });
    scope.runnerFinished({ ok: true, usage: null, startSeq: b });
    scope.close({ ok: false, reason: 'http_500' });
    expect(sink[1].errorReason).toBe('provider_limit');
  });

  it('cameFrom_sameMessage_onlyForClassifiedErrorInstances', () => {
    // 같은 문구 비교는 둘 다 Error 이고 저장된 실패가 분류됐을 때만 — 분류 불가 실패·문자열 오류는 같은 문구여도 오지 않은 것으로 본다.
    const boom = new Error('boom');
    const unclassified = make();
    unclassified.scope.runnerStarted('m', 'c');
    unclassified.scope.runnerFinished({ ok: false, usage: null, error: boom });
    unclassified.scope.close({ ok: false, reason: 'handler_error', error: new Error('boom') });
    expect(unclassified.sink[1].errorReason).toBe('handler_error');

    const str = make();
    str.scope.runnerStarted('m', 'c');
    str.scope.runnerFinished({ ok: false, usage: null, error: LIMIT });
    str.scope.close({ ok: false, reason: 'handler_error', error: LIMIT.message });
    expect(str.sink[1].errorReason).toBe('handler_error');
  });

  it('close_clientClosed_stays', () => {
    const { sink, scope } = make();
    scope.runnerStarted('m', 'c');
    scope.runnerFinished({ ok: false, usage: null, error: LIMIT });
    scope.close({ ok: false, reason: 'client_closed' });
    expect(sink[1].errorReason).toBe('client_closed');
  });
});

// 종료 시 열린 범위를 한꺼번에 닫는 레지스트리 (WP-2235)
describe('closeOpenAiRunScopes (WP-2235)', () => {
  // 앞선 describe 가 닫지 않고 남긴 범위가 섞이지 않게 시작 전과 끝난 뒤 모두 비운다.
  // 종료 표지는 모듈 전역이라 테스트 사이에 되돌린다.
  beforeEach(() => {
    closeOpenAiRunScopes('test', 'cleanup');
    resetAiRunShutdownForTest();
  });
  afterEach(() => {
    closeOpenAiRunScopes('test', 'cleanup');
    resetAiRunShutdownForTest();
  });
  const DETAIL = '종료 대기 상한(330000ms)에 걸려 중단';

  it('러너를 시작한 열린 범위를 shutdown FAILED 로 닫고 목록을 돌려준다', () => {
    const a = make({ kind: 'RECURRING_RUN' });
    const b = make({ kind: 'HOME_PRIORITY_CLASSIFY' });
    a.scope.runnerStarted('m', 'c');
    b.scope.runnerStarted('m', 'c');
    a.scope.runnerFinished({ ok: true, usage: { inputTokens: 10, outputTokens: 1, cacheReadTokens: 0, cacheWriteTokens: 0 } as never });
    const closed = closeOpenAiRunScopes('shutdown', DETAIL);
    expect(closed).toHaveLength(2);
    expect(closed).toEqual(
      expect.arrayContaining([
        { runId: a.scope.runId, kind: 'RECURRING_RUN' },
        { runId: b.scope.runId, kind: 'HOME_PRIORITY_CLASSIFY' },
      ]),
    );
    for (const x of [a, b]) {
      const last = x.sink[x.sink.length - 1];
      expect(last).toMatchObject({ status: 'FAILED', errorReason: 'shutdown', errorDetail: DETAIL });
      expect(last.endedAt).not.toBeNull();
    }
    expect(a.sink[a.sink.length - 1].inputTokens).toBe(10);
  });

  it('러너를 시작하지 않은 범위는 닫지도 기록하지도 않는다', () => {
    const a = make();
    expect(closeOpenAiRunScopes('shutdown', DETAIL)).toEqual([]);
    expect(a.sink).toHaveLength(0);
  });

  it('이미 닫힌 범위는 대상이 아니고, shutdown 으로 닫힌 범위를 다시 close 해도 기록이 늘지 않는다', () => {
    const a = make();
    const b = make();
    a.scope.runnerStarted('m', 'c');
    a.scope.close({ ok: true });
    b.scope.runnerStarted('m', 'c');
    const closed = closeOpenAiRunScopes('shutdown', DETAIL);
    expect(closed).toEqual([{ runId: b.scope.runId, kind: 'AI_CHAT' }]);
    b.scope.close({ ok: true });
    expect(b.sink).toHaveLength(2);
  });

  it('종료 표지가 켜진 뒤 처음 러너를 시작하는 범위는 RUNNING 을 낸 즉시 같은 사유로 닫힌다 (WP-2235 리뷰 후속)', () => {
    closeOpenAiRunScopes('shutdown', DETAIL);
    const a = make();
    a.scope.runnerStarted('m', 'c');
    expect(a.sink.map((r) => r.status)).toEqual(['RUNNING', 'FAILED']);
    expect(a.sink[1]).toMatchObject({ errorReason: 'shutdown', errorDetail: DETAIL });
    expect(a.scope.closed).toBe(true);
    expect(closeOpenAiRunScopes('shutdown', DETAIL)).toEqual([]);
  });

  it('종료 표지를 되돌리면 새 범위는 평소처럼 RUNNING 으로 남는다', () => {
    closeOpenAiRunScopes('shutdown', DETAIL);
    resetAiRunShutdownForTest();
    const a = make();
    a.scope.runnerStarted('m', 'c');
    expect(a.sink.map((r) => r.status)).toEqual(['RUNNING']);
  });

  it('종료 표지 뒤 늦게 시작해 바로 닫히는 범위는 runId·kind 를 경고 로그로 남긴다 (WP-2235 리뷰 후속)', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      closeOpenAiRunScopes('shutdown', DETAIL);
      const a = make();
      a.scope.runnerStarted('m', 'c');
      expect(warn).toHaveBeenCalledTimes(1);
      expect(String(warn.mock.calls[0][0])).toContain(`${a.scope.runId}(AI_CHAT)`);
      expect(String(warn.mock.calls[0][0])).toContain('shutdown');
    } finally {
      warn.mockRestore();
    }
  });

  it('호출 뒤 열린 범위 수는 0', () => {
    const a = make();
    a.scope.runnerStarted('m', 'c');
    expect(closeOpenAiRunScopes('shutdown', DETAIL)).toHaveLength(1);
    expect(closeOpenAiRunScopes('shutdown', DETAIL)).toHaveLength(0);
  });
});
