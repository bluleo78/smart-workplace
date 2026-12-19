// ConnectionWatch — Works 접속 감시 상태 기계(WP-3034). 가짜 시계로 30분 재시작·15분 실패·회복·한 번만 규칙을 단언한다.
import { describe, expect, it } from 'vitest';
import { ConnectionWatch, type WatchInput } from './connectionWatch.js';

const T0 = new Date('2026-12-19T00:00:00Z');
const at = (min: number) => new Date(T0.getTime() + min * 60_000);
const cfg = { reconnectAfterMs: 30 * 60_000, connectFailAfterMs: 15 * 60_000 };

/** 기본 시작 시각 — 장애 보호가 끼지 않게 한참 전으로 둔다. */
const START = at(-600);

/** 기본 입력 — 마지막 활동은 Ready 한참 전(오래 끊긴 AI). 기록 없음(null)은 다시 띄우지 않으므로 따로 단언한다. */
const input = (o: Partial<WatchInput> = {}): WatchInput => ({
  generation: 7,
  readySince: T0,
  restartable: true,
  lastSeenAt: at(-60).toISOString(),
  ...o,
});

/** 재시작 판정을 받고 Pod 삭제가 성공했다고 치고 적는다 — reconciler 가 삭제 직후 하는 일. */
const restartAndCommit = (w: ConnectionWatch, i: WatchInput, now: Date, id = 42) => {
  const verdict = w.judge(id, i, now);
  if (verdict === 'restart') w.commitRestart(id, i.generation, now);
  return verdict;
};

describe('ConnectionWatch', () => {
  it('doesNotRestartPodReadyFor29Minutes', () => {
    // Review Focus 1
    const w = new ConnectionWatch(cfg, START);
    expect(w.judge(42, input(), at(29))).toBe('none');
    expect(w.report(42, 7)).toBeUndefined();
  });

  it('restartsWhenActivityStaleAfter31Minutes', () => {
    const w = new ConnectionWatch(cfg, START);
    expect(restartAndCommit(w, input(), at(31))).toBe('restart');
    expect(w.report(42, 7)).toMatchObject({ connection: 'RESTARTING', connectionSince: at(31).toISOString() });
  });

  it('doesNotRestartWhenLastSeenAtIsNull', () => {
    // WP-3034 리뷰 — lastSeenAt null(접속·활동 기록이 한 번도 없음) → 다시 띄우지 않음. 이벤트 연결이 없는 이미지와 고장 난 Pod 를 가를 수 없다.
    const w = new ConnectionWatch(cfg, START);
    expect(w.judge(42, input({ lastSeenAt: null }), at(31))).toBe('none');
    expect(w.judge(42, input({ lastSeenAt: null }), at(600))).toBe('none');
    expect(w.report(42, 7)).toBeUndefined();
  });

  it('doesNotRestartWhileWorkingViaMcpWithoutSse', () => {
    // WP-3034 리뷰 — SSE 없이 MCP 로 일하는 중 → 다시 띄우지 않음. 서버가 하트비트를 lastSeenAt 에 모아 주므로 최근 활동으로 보인다.
    const w = new ConnectionWatch(cfg, START);
    expect(w.judge(42, input({ readySince: at(-300), lastSeenAt: at(118).toISOString() }), at(120))).toBe('none');
    expect(w.report(42, 7)).toBeUndefined();
  });

  it('judgeAloneRecordsNothingUntilCommitRestart', () => {
    // Pod 삭제가 성공하기 전에는 「다시 띄웠다」를 적지 않는다 — 삭제가 실패한 회차에 거짓 RESTARTING 을 싣지 않고 다음 회차에 다시 판정한다
    const w = new ConnectionWatch(cfg, START);
    expect(w.judge(42, input(), at(31))).toBe('restart');
    expect(w.report(42, 7)).toBeUndefined();
    expect(w.judge(42, input(), at(32))).toBe('restart');
    w.commitRestart(42, 7, at(32));
    expect(w.report(42, 7)).toMatchObject({ connection: 'RESTARTING', connectionSince: at(32).toISOString() });
    expect(w.judge(42, input({ readySince: at(34) }), at(40))).toBe('none');
  });

  it('doesNotRestartWhenLastSeenWithin30Minutes', () => {
    const w = new ConnectionWatch(cfg, START);
    expect(w.judge(42, input({ lastSeenAt: at(5).toISOString() }), at(34))).toBe('none');
  });

  it('restartsWhenLastSeenOlderThan30Minutes', () => {
    const w = new ConnectionWatch(cfg, START);
    expect(w.judge(42, input({ readySince: at(-60), lastSeenAt: at(0).toISOString() }), at(31))).toBe('restart');
  });

  it('neverWatchesWhenServerOmitsLastSeenAt', () => {
    // Review Focus 2 (옛 서버 — lastSeenAt 키가 없다)
    const w = new ConnectionWatch(cfg, START);
    expect(w.judge(42, input({ lastSeenAt: undefined }), at(120))).toBe('none');
    expect(w.report(42, 7)).toBeUndefined();
  });

  it('neverRestartsWhenNotRestartable', () => {
    const w = new ConnectionWatch(cfg, START);
    expect(w.judge(42, input({ restartable: false }), at(120))).toBe('none');
    expect(w.report(42, 7)).toBeUndefined();
  });

  it('neverRestartsPodThatIsNotReadyYet', () => {
    const w = new ConnectionWatch(cfg, START);
    expect(w.judge(42, input({ readySince: undefined }), at(120))).toBe('none');
  });

  it('failsAfter15MinutesWithoutConnection', () => {
    const w = new ConnectionWatch(cfg, START);
    expect(restartAndCommit(w, input(), at(31))).toBe('restart');
    expect(w.judge(42, input({ readySince: at(33) }), at(45))).toBe('none');
    expect(w.report(42, 7)).toMatchObject({ connection: 'RESTARTING' });
    expect(w.judge(42, input({ readySince: at(33) }), at(46))).toBe('none');
    expect(w.report(42, 7)).toEqual({
      connection: 'CONNECT_FAILED',
      connectionSince: at(46).toISOString(),
      message: '다시 띄운 뒤 15분 동안 Works 에 접속하지 않았습니다',
    });
  });

  it('reportsRestartingMessageInMinutes', () => {
    const w = new ConnectionWatch(cfg, START);
    restartAndCommit(w, input(), at(31));
    expect(w.report(42, 7)?.message).toBe('Works 접속이 30분 넘게 없어 작업 공간을 다시 띄웠습니다');
  });

  it('restartsAtMostOncePerGeneration', () => {
    // Review Focus 4
    const w = new ConnectionWatch(cfg, START);
    expect(restartAndCommit(w, input(), at(31))).toBe('restart');
    expect(w.judge(42, input({ readySince: at(33) }), at(46))).toBe('none');
    expect(w.judge(42, input({ readySince: at(33) }), at(200))).toBe('none');
    expect(w.report(42, 7)).toMatchObject({ connection: 'CONNECT_FAILED' });
  });

  it('recoversWhenConnectedAfterFailure', () => {
    // Review Focus 5
    const w = new ConnectionWatch(cfg, START);
    restartAndCommit(w, input(), at(31));
    w.judge(42, input({ readySince: at(33) }), at(46));
    expect(w.judge(42, input({ readySince: at(33), lastSeenAt: at(59).toISOString() }), at(60))).toBe('none');
    expect(w.report(42, 7)).toBeUndefined();
    // 새 30분 창(기준 = lastSeenAt 59분) 전이라 아직 다시 띄우지 않는다
    expect(w.judge(42, input({ readySince: at(33), lastSeenAt: at(59).toISOString() }), at(80))).toBe('none');
  });

  it('ignoresLateTouchOfDeletedPod', () => {
    // Review Focus 5 — 지워진 옛 Pod 의 끊긴 뒤 기록(여유 2분 안)은 회복이 아니다
    const w = new ConnectionWatch(cfg, START);
    restartAndCommit(w, input(), at(31));
    expect(w.judge(42, input({ readySince: at(32), lastSeenAt: at(32).toISOString() }), at(33))).toBe('none');
    expect(w.report(42, 7)).toMatchObject({ connection: 'RESTARTING' });
  });

  it('generationChangeClearsWatchAndReport', () => {
    // Review Focus 3 — 사람이 다시 시작해 generation 이 바뀌면 옛 CONNECT_FAILED 를 다시 알리지 않는다
    const w = new ConnectionWatch(cfg, START);
    restartAndCommit(w, input(), at(31));
    w.judge(42, input({ readySince: at(33) }), at(46));
    expect(w.report(42, 8)).toBeUndefined();
    expect(w.judge(42, input({ generation: 8, readySince: at(47) }), at(50))).toBe('none');
    expect(w.report(42, 8)).toBeUndefined();
    expect(w.report(42, 7)).toBeUndefined();
  });

  it('freshWatchAfterRunnerRestartRestartsOnceThenFailsAgain', () => {
    // Review Focus 6(받아들인 위험) — runner 메모리가 사라지면 한 번 더 다시 띄운다
    const w1 = new ConnectionWatch(cfg, START);
    restartAndCommit(w1, input(), at(31));
    w1.judge(42, input({ readySince: at(33) }), at(46));
    expect(w1.report(42, 7)).toMatchObject({ connection: 'CONNECT_FAILED' });

    const w2 = new ConnectionWatch(cfg, at(60));
    const after = input({ readySince: at(33) });
    expect(w2.judge(42, after, at(89))).toBe('none');
    expect(restartAndCommit(w2, after, at(91))).toBe('restart');
    expect(w2.judge(42, { ...after, readySince: at(93) }, at(106))).toBe('none');
    expect(w2.report(42, 7)).toMatchObject({ connection: 'CONNECT_FAILED' });
    expect(w2.judge(42, { ...after, readySince: at(93) }, at(300))).toBe('none');
  });

  it('waitsFullWindowAfterWorksComesBack', () => {
    // Review Focus 7 — Works 가 멈췄다 돌아온 첫 회차에 한꺼번에 다시 띄우지 않는다
    const w = new ConnectionWatch(cfg, at(0));
    const i = input({ readySince: at(-120), lastSeenAt: at(-40).toISOString() });
    expect(w.judge(42, i, at(1))).toBe('none');
    expect(w.judge(42, i, at(29))).toBe('none');
    expect(w.judge(42, i, at(31))).toBe('restart');
  });

  it('noteDesiredFetchRestampsOnlyAfterAFailedFetch', () => {
    // 장애 보호 — getDesired 가 실패한 뒤 처음 성공한 때만 기준 시각을 새로 잡는다(이어지는 성공은 건드리지 않는다)
    const w = new ConnectionWatch(cfg, START);
    const i = input({ readySince: at(-120), lastSeenAt: at(-40).toISOString() });
    w.noteDesiredFetch(true, at(5)); // 실패 없이 성공 — 기준 그대로
    expect(w.judge(42, i, at(6))).toBe('restart');
    w.noteDesiredFetch(false, at(10));
    w.noteDesiredFetch(false, at(11)); // 실패가 이어져도 한 번 실패로 본다
    w.noteDesiredFetch(true, at(20)); // 돌아온 첫 성공 — 기준 = 20분
    expect(w.judge(43, i, at(49))).toBe('none');
    expect(w.judge(43, i, at(51))).toBe('restart');
    w.noteDesiredFetch(true, at(60)); // 이어지는 성공 — 기준 그대로
    expect(w.judge(44, i, at(61))).toBe('restart');
  });

  it('isDisabledWhenEitherThresholdIsZero', () => {
    const a = new ConnectionWatch({ reconnectAfterMs: 0, connectFailAfterMs: 15 * 60_000 }, START);
    const b = new ConnectionWatch({ reconnectAfterMs: 30 * 60_000, connectFailAfterMs: 0 }, START);
    expect(a.enabled).toBe(false);
    expect(b.enabled).toBe(false);
    expect(a.judge(42, input(), at(120))).toBe('none');
    expect(b.judge(42, input(), at(120))).toBe('none');
    expect(new ConnectionWatch(cfg, START).enabled).toBe(true);
  });

  it('retainDropsAgentsLeavingDesired', () => {
    const w = new ConnectionWatch(cfg, START);
    restartAndCommit(w, input(), at(31));
    restartAndCommit(w, input(), at(31), 43);
    w.retain(new Set([43]));
    expect(w.report(42, 7)).toBeUndefined();
    expect(w.report(43, 7)).toMatchObject({ connection: 'RESTARTING' });
  });
});
