import { describe, expect, it, vi } from 'vitest';

import {
  atLimit,
  busyElsewhere,
  createChatStreams,
  currentSessionId,
  DRAFT_PREFIX,
  otherActivity,
  sendBlocked,
  sessionStatus,
  triggerActivityOf,
} from './chatStreams';
import { FAILED_EMPTY } from './chatTurns';

/** 메모리 Storage — 실패 주입 가능. */
function memStorage(fail = false) {
  const m = new Map<string, string>();
  return {
    getItem: (k: string) => { if (fail) throw new Error('blocked'); return m.get(k) ?? null; },
    setItem: (k: string, v: string) => { if (fail) throw new Error('blocked'); m.set(k, v); },
    raw: m,
  };
}

function setup(storage = memStorage()) {
  const s = createChatStreams({ storage: () => storage });
  const effects = { sessionsChanged: vi.fn(), refetch: vi.fn() };
  s.setEffects(effects);
  s.setOwner('1:1');
  return { s, effects, storage };
}
const ev = (s: ReturnType<typeof createChatStreams>, kind: string, data: Record<string, unknown>) =>
  s.applyEvent(`home.chat.${kind}`, data);
const turnsOf = (s: ReturnType<typeof createChatStreams>, key: string) => s.getSnapshot().entries.get(key)?.turns;

/**
 * 새 대화로 질문을 보내고 POST 응답까지 붙인다. 테스트가 읽기 쉬운 이름(corr)으로 이벤트를 보내도록 응답이 그 id 를 돌려준 것으로
 * 친다 — 웹이 정한 id 와 다르면 라우팅을 옮기는 구 API 호환 경로다(실제 서버는 받은 id 를 그대로 돌려준다).
 */
function ask(s: ReturnType<typeof createChatStreams>, q: string, corr: string, sid: string) {
  s.newConversation();
  const { correlationId } = s.startTurn(q);
  s.attach(correlationId, corr, sid);
}

describe('이벤트 라우팅·키 교체', () => {
  it('새 대화는 draft 키로 시작하고 POST 응답의 sessionId 로 바뀐다', () => {
    const { s } = setup();
    const { key, correlationId } = s.startTurn('A 질문');
    expect(key.startsWith(DRAFT_PREFIX)).toBe(true);
    expect(currentSessionId(s.getSnapshot())).toBeNull();
    expect(s.getSnapshot().entries.get(key)?.correlationId).toBe(correlationId);
    expect(s.attach(correlationId, correlationId, 's-a')).toBeNull();
    expect(s.getSnapshot().currentKey).toBe('s-a');
    expect(s.getSnapshot().active.get('s-a')).toBe(correlationId);
  });

  it('correlationId 로 각 대화 칸에 기록하고, 보지 않는 대화도 계속 쌓인다', () => {
    const { s } = setup();
    ask(s, 'A', 'corr-a', 's-a');
    ask(s, 'B', 'corr-b', 's-b'); // 현재 = B
    ev(s, 'delta', { correlationId: 'corr-a', sessionId: 's-a', text: 'A 답' });
    ev(s, 'delta', { correlationId: 'corr-b', sessionId: 's-b', text: 'B 답' });
    expect(turnsOf(s, 's-a')?.[1]).toMatchObject({ content: 'A 답' });
    expect(turnsOf(s, 's-b')?.[1]).toMatchObject({ content: 'B 답' });
  });

  it('POST 응답 전에 온 이벤트도 웹이 정한 correlationId 로 곧바로 그 칸에 붙는다(WP-267)', () => {
    const { s } = setup();
    const { correlationId } = s.startTurn('A');
    ev(s, 'delta', { correlationId, sessionId: 's-a', text: '먼저 온 ' });
    ev(s, 'pending_action', { correlationId, sessionId: 's-a', actions: [{ id: 7, actionType: 'x', summary: '일정 생성', params: {} }] });
    expect(s.getSnapshot().currentKey).toBe('s-a');
    expect(turnsOf(s, 's-a')?.[1]).toMatchObject({ content: '먼저 온 ' });
    expect(s.getSnapshot().entries.get('s-a')?.pendingActions).toHaveLength(1);
    s.attach(correlationId, correlationId, 's-a');
    ev(s, 'delta', { correlationId, sessionId: 's-a', text: '뒷부분' });
    expect(turnsOf(s, 's-a')?.[1]).toMatchObject({ content: '먼저 온 뒷부분' });
  });

  it('POST 응답보다 종결이 먼저 오면 칸을 마감하고, 늦은 응답은 생성 중으로 되살리지 않는다', () => {
    const { s } = setup();
    const { correlationId } = s.startTurn('A');
    ev(s, 'delta', { correlationId, sessionId: 's-a', text: '전체 답' });
    ev(s, 'done', { correlationId, sessionId: 's-a', widgets: null });
    expect(s.attach(correlationId, correlationId, 's-a')).toBeNull();
    expect(s.getSnapshot().entries.get('s-a')).toMatchObject({ pending: false, correlationId: null });
    expect(turnsOf(s, 's-a')?.[1]).toMatchObject({ content: '전체 답' });
    expect(s.getSnapshot().active.has('s-a')).toBe(false);
  });

  it('구 API(시작 응답에 sessionId 없음, 받은 id 무시)는 응답의 id 로 라우팅을 옮기고 done 의 sessionId 로 키를 확정한다', () => {
    const { s } = setup();
    const { correlationId } = s.startTurn('A');
    s.attach(correlationId, 'corr-a', undefined);
    expect(s.getSnapshot().entries.get(s.getSnapshot().currentKey!)?.correlationId).toBe('corr-a');
    ev(s, 'done', { correlationId: 'corr-a', sessionId: 's-a', widgets: null });
    expect(s.getSnapshot().currentKey).toBe('s-a');
    expect(s.getSnapshot().entries.get('s-a')?.pending).toBe(false);
  });

  it('끝난 correlationId 의 재전송은 무시한다(재연결 중복)', () => {
    const { s, effects } = setup();
    ask(s, 'A', 'corr-a', 's-a');
    ev(s, 'delta', { correlationId: 'corr-a', sessionId: 's-a', text: '답' });
    ev(s, 'done', { correlationId: 'corr-a', sessionId: 's-a', widgets: null });
    ev(s, 'delta', { correlationId: 'corr-a', sessionId: 's-a', text: '답' });
    ev(s, 'done', { correlationId: 'corr-a', sessionId: 's-a', widgets: null });
    expect(turnsOf(s, 's-a')?.[1]).toMatchObject({ content: '답' });
    expect(effects.sessionsChanged).toHaveBeenCalledTimes(1);
  });

  it('cancelled 로 마감하면 부분 답변이 중단됨으로 남는다', () => {
    const { s } = setup();
    ask(s, 'A', 'corr-a', 's-a');
    ev(s, 'delta', { correlationId: 'corr-a', sessionId: 's-a', text: '부분' });
    ev(s, 'cancelled', { correlationId: 'corr-a', sessionId: 's-a', reason: 'user' });
    expect(s.getSnapshot().entries.get('s-a')).toMatchObject({ pending: false });
    expect(turnsOf(s, 's-a')?.[1]).toMatchObject({ content: '부분', interrupted: 'stopped' });
    expect(s.getSnapshot().active.has('s-a')).toBe(false);
  });

  it('서버 시간 초과 취소는 사용자 정지와 구분해 시간 초과로 중단됨', () => {
    const { s } = setup();
    ask(s, 'A', 'corr-a', 's-a');
    ev(s, 'delta', { correlationId: 'corr-a', sessionId: 's-a', text: '부분' });
    ev(s, 'cancelled', { correlationId: 'corr-a', sessionId: 's-a', reason: 'timeout' });
    expect(turnsOf(s, 's-a')?.[1]).toMatchObject({ content: '부분', interrupted: 'timeout' });
    // 첫 토큰 전 시간 초과 — 빈 말풍선 대신 시간 초과 안내.
    ask(s, 'B', 'corr-b', 's-b');
    ev(s, 'cancelled', { correlationId: 'corr-b', sessionId: 's-b', reason: 'timeout' });
    expect(turnsOf(s, 's-b')?.[1]).toEqual({ role: 'assistant', content: '시간 초과로 중단됨' });
  });

  it('오류 종결은 오류로 중단됨', () => {
    const { s } = setup();
    ask(s, 'A', 'corr-a', 's-a');
    ev(s, 'delta', { correlationId: 'corr-a', sessionId: 's-a', text: '부분' });
    ev(s, 'error', { correlationId: 'corr-a', sessionId: 's-a', message: '실패' });
    expect(turnsOf(s, 's-a')?.[1]).toMatchObject({ interrupted: 'failed' });
  });

  // WP-2175: 텍스트 전에 오류로 끝나면 서버가 싣는 실패 사유를 그 말풍선 문구로 쓴다 — 개인 비서 Gen:iA 로그인 만료 안내가 화면에 보인다.
  it('첫 토큰 전 오류는 서버의 실패 사유를 말풍선에 남긴다', () => {
    const { s } = setup();
    ask(s, 'A', 'corr-a', 's-a');
    ev(s, 'error', {
      correlationId: 'corr-a',
      sessionId: 's-a',
      message: 'Gen:iA 로그인이 만료됐습니다 — 설정 › 개인 비서에서 다시 로그인해 주세요.',
    });
    expect(turnsOf(s, 's-a')?.[1]).toEqual({
      role: 'assistant',
      content: 'Gen:iA 로그인이 만료됐습니다 — 설정 › 개인 비서에서 다시 로그인해 주세요.',
    });
  });

  // WP-2175 리뷰: 사용자용이 아닌 원문(프로바이더·내부 예외 메시지)은 말풍선에 남기지 않고 빈 답 안내로 떨어뜨린다.
  it('첫 토큰 전 오류의 사유가 사용자용 문구가 아니면 빈 답 안내로 떨어진다', () => {
    const { s } = setup();
    ask(s, 'A', 'corr-a', 's-a');
    ev(s, 'error', { correlationId: 'corr-a', sessionId: 's-a', message: '500 Server Error: connection reset' });
    expect(turnsOf(s, 's-a')?.[1]).toEqual({ role: 'assistant', content: FAILED_EMPTY });
  });

  // 사용자용 문구여도 매번 붙는 숫자·남은 시간이 있는 것은 그대로 통과해야 한다 — 한도 문구는 시작 문자열로 가린다.
  it('한도 실패 사유는 남은 시간이 붙어도 말풍선에 그대로 남는다', () => {
    const { s } = setup();
    ask(s, 'A', 'corr-a', 's-a');
    ev(s, 'error', {
      correlationId: 'corr-a',
      sessionId: 's-a',
      message: '사용 한도에 걸렸습니다(오후 3:20 이후 다시 시도해 주세요)',
    });
    expect(turnsOf(s, 's-a')?.[1]).toEqual({ role: 'assistant', content: '사용 한도에 걸렸습니다(오후 3:20 이후 다시 시도해 주세요)' });
  });
});

describe('대화별 세대 가드', () => {
  it('A 를 멈춰도 B 의 이벤트는 그대로 반영된다', () => {
    const { s } = setup();
    ask(s, 'A', 'corr-a', 's-a');
    ask(s, 'B', 'corr-b', 's-b');
    s.select('s-a');
    expect(s.stopLocal('s-a')).toBe('corr-a');
    ev(s, 'delta', { correlationId: 'corr-a', sessionId: 's-a', text: '늦은 A' });
    ev(s, 'delta', { correlationId: 'corr-b', sessionId: 's-b', text: 'B 계속' });
    expect(turnsOf(s, 's-a')?.[1]).toEqual({ role: 'assistant', content: '응답을 중단했습니다.' });
    expect(turnsOf(s, 's-b')?.[1]).toMatchObject({ content: 'B 계속' });
  });

  it('■ 직후엔 서버 종결 전까지 같은 대화 전송을 막는다', () => {
    const { s } = setup();
    ask(s, 'A', 'corr-a', 's-a');
    s.stopLocal('s-a');
    expect(sendBlocked(s.getSnapshot())).toBe(true);
    ev(s, 'cancelled', { correlationId: 'corr-a', sessionId: 's-a', reason: 'user' });
    expect(sendBlocked(s.getSnapshot())).toBe(false);
  });

  it('POST 응답 전 ■ 이면 서버가 모르니 지금은 취소를 보내지 않고, attach 가 곧바로 취소를 요구한다', () => {
    const { s } = setup();
    const { key, correlationId } = s.startTurn('A');
    expect(s.stopLocal(key)).toBeNull();
    expect(s.attach(correlationId, correlationId, 's-a')).toBe(correlationId);
  });

  it('409·429 거절은 낙관적 두 턴을 걷고 빈 draft 칸을 지운다', () => {
    const { s } = setup();
    const { key, gen, correlationId } = s.startTurn('넷째');
    s.failStart(key, gen, correlationId, null);
    expect(s.getSnapshot().entries.has(key)).toBe(false);
    expect(s.getSnapshot().currentKey).toBeNull();
  });

  it('POST 응답 전 ■ 뒤 POST 가 거절되면(429) 칸을 정리하고 전송 막힘이 풀린다(I1)', () => {
    const { s } = setup();
    const { key, gen, correlationId } = s.startTurn('넷째');
    s.stopLocal(key);
    s.failStart(key, gen, correlationId, null);
    // 빈 draft 칸은 지워지고, 다른 대화의 종결도 그대로 반영된다.
    expect(s.getSnapshot().entries.has(key)).toBe(false);
    expect(sendBlocked(s.getSnapshot())).toBe(false);
    s.setActive([{ sessionId: 's-x', correlationId: 'corr-x', startedAt: '2026-10-05T00:00:00Z' }], 3, s.beginResync());
    ev(s, 'done', { correlationId: 'corr-x', sessionId: 's-x', widgets: null });
    expect(s.getSnapshot().active.has('s-x')).toBe(false);
  });

  it('기존 대화에서 POST 응답 전 ■ 뒤 POST 가 거절되면 낙관적 두 턴을 걷고 이후 이력 조회가 중복되지 않는다(I1)', () => {
    const { s } = setup();
    s.select('s-a');
    s.load('s-a', [{ role: 'user', content: '이전' }, { role: 'assistant', content: '이전 답' }], []);
    const { key, gen, correlationId } = s.startTurn('새 질문');
    s.stopLocal(key);
    s.failStart(key, gen, correlationId, null);
    expect(turnsOf(s, 's-a')).toHaveLength(2);
    expect(sendBlocked(s.getSnapshot())).toBe(false);
    s.load('s-a', [{ role: 'user', content: '이전' }, { role: 'assistant', content: '이전 답' }], []);
    expect(turnsOf(s, 's-a')).toHaveLength(2);
  });

  it('POST 응답 전 ■ 뒤 POST 가 일반 오류면 중단됨 표시는 두고 전송 막힘만 푼다(I1)', () => {
    const { s } = setup();
    const { key, gen, correlationId } = s.startTurn('A');
    s.stopLocal(key);
    s.failStart(key, gen, correlationId, '실패');
    const e = s.getSnapshot().entries.get(key);
    expect(e).toMatchObject({ correlationId: null, pending: false });
    expect(e?.turns[1]).toEqual({ role: 'assistant', content: '응답을 중단했습니다.' });
    expect(sendBlocked(s.getSnapshot())).toBe(false);
  });

  it('POST 응답 전 ■ 뒤엔 서버 종결까지 전송을 막고, 다른 창 안내는 띄우지 않는다(I3·R12)', () => {
    const { s } = setup();
    const { key, correlationId } = s.startTurn('A');
    s.stopLocal(key);
    expect(sendBlocked(s.getSnapshot())).toBe(true);
    expect(s.attach(correlationId, correlationId, 's-a')).toBe(correlationId);
    expect(sendBlocked(s.getSnapshot())).toBe(true);
    expect(busyElsewhere(s.getSnapshot())).toBe(false); // 이 창이 멈춘 생성이다
    ev(s, 'cancelled', { correlationId, sessionId: 's-a', reason: 'user' });
    expect(sendBlocked(s.getSnapshot())).toBe(false);
    expect(s.getSnapshot().entries.get('s-a')?.correlationId).toBeNull();
  });

  it('■ 뒤 다른 대화로 옮긴 사이 온 cancelled 는 멈춘 대화에 새 답변을 남기지 않는다(I2)', () => {
    const { s, effects } = setup();
    s.setPanelOpen(true);
    ask(s, 'A', 'corr-a', 's-a');
    s.stopLocal('s-a');
    ask(s, 'B', 'corr-b', 's-b'); // 현재 = B
    ev(s, 'cancelled', { correlationId: 'corr-a', sessionId: 's-a', reason: 'user' });
    const snap = s.getSnapshot();
    expect(snap.unseenDone.has('s-a')).toBe(false);
    expect(snap.active.has('s-a')).toBe(false);
    expect(sessionStatus(snap, 's-a')).toBeNull();
    expect(effects.sessionsChanged).toHaveBeenCalled();
    // 재전송은 무시된다(은퇴한 correlationId).
    ev(s, 'cancelled', { correlationId: 'corr-a', sessionId: 's-a', reason: 'user' });
    expect(s.getSnapshot().unseenDone.has('s-a')).toBe(false);
  });

  it('확인카드 처리 결과는 그 대화의 세대가 같을 때만 반영', () => {
    const { s } = setup();
    ask(s, 'A', 'corr-a', 's-a');
    const gen = s.getSnapshot().entries.get('s-a')!.gen;
    expect(s.appendTurn('s-a', gen, { role: 'action', outcome: 'done', content: '승인 완료' })).toBe(true);
    s.startTurn('다음');
    expect(s.appendTurn('s-a', gen, { role: 'action', outcome: 'done', content: '늦은 결과' })).toBe(false);
  });
});

describe('복원·자리표시·정리', () => {
  it('active 에 있는 대화를 읽으면 생성 중 자리표시를 붙이고, 중간 이벤트는 버린 채 종결 때 재조회한다', () => {
    const { s, effects } = setup();
    s.setActive([{ sessionId: 's-a', correlationId: 'corr-a', startedAt: '' }], 3, s.beginResync());
    s.select('s-a');
    s.load('s-a', [{ role: 'user', content: 'A' }], []);
    expect(s.getSnapshot().entries.get('s-a')).toMatchObject({ pending: true });
    expect(turnsOf(s, 's-a')).toEqual([{ role: 'user', content: 'A' }, { role: 'assistant', content: '' }]);
    ev(s, 'delta', { correlationId: 'corr-a', sessionId: 's-a', text: '중간' });
    expect(turnsOf(s, 's-a')?.[1]).toEqual({ role: 'assistant', content: '' });
    ev(s, 'done', { correlationId: 'corr-a', sessionId: 's-a', widgets: null });
    expect(effects.refetch).toHaveBeenCalledWith('s-a');
  });

  it('라이브 생성 중인 칸은 서버 이력으로 덮지 않는다', () => {
    const { s } = setup();
    ask(s, 'A', 'corr-a', 's-a');
    ev(s, 'delta', { correlationId: 'corr-a', sessionId: 's-a', text: '라이브' });
    s.load('s-a', [{ role: 'user', content: 'A' }], []);
    expect(turnsOf(s, 's-a')?.[1]).toMatchObject({ content: '라이브' });
  });

  it('이력을 읽는 동안은 그 대화의 전송을 막고, 이력이 오거나 실패하면 푼다(WP-268)', () => {
    const { s } = setup();
    s.select('s-a');
    s.beginLoading('s-a');
    expect(sendBlocked(s.getSnapshot())).toBe(true);
    s.load('s-a', [{ role: 'user', content: '옛 질문' }], []);
    expect(sendBlocked(s.getSnapshot())).toBe(false);
    s.select('s-b');
    s.endLoading('s-b', s.beginLoading('s-b')); // 조회 실패·시간 초과
    expect(sendBlocked(s.getSnapshot())).toBe(false);
    // 새 대화는 읽을 이력이 없어 막히지 않는다.
    s.beginLoading('s-b');
    s.newConversation();
    expect(sendBlocked(s.getSnapshot())).toBe(false);
  });

  it('같은 대화를 다시 열어 조회가 겹치면, 앞선 조회의 끝은 뒤 조회의 잠금을 풀지 않는다', () => {
    const { s } = setup();
    s.select('s-a');
    const first = s.beginLoading('s-a');
    s.beginLoading('s-a'); // 다른 대화를 들렀다 돌아와 다시 연다
    s.endLoading('s-a', first);
    expect(sendBlocked(s.getSnapshot())).toBe(true);
  });

  it('재연결로 자리표시가 된 POST 응답 전 칸은 늦게 온 이력이 덮지 않아, 응답 때 취소로 오인하지 않는다', () => {
    const { s } = setup();
    s.select('s-a'); // 이력 조회 실패 뒤 전송
    const { correlationId } = s.startTurn('새 질문');
    s.markReconnected();
    s.load('s-a', [{ role: 'user', content: '옛 질문' }], []);
    expect(s.attach(correlationId, correlationId, 's-a')).toBeNull();
    expect(s.getSnapshot().entries.get('s-a')).toMatchObject({ pending: true, correlationId });
  });

  it('구 API 가 돌려준 id 의 생성이 응답보다 먼저 끝났으면 칸을 마감하고 생성 중으로 넣지 않는다', () => {
    const { s } = setup();
    s.select('s-a');
    s.load('s-a', [], []);
    const { correlationId } = s.startTurn('A');
    ev(s, 'error', { correlationId: 'corr-old', sessionId: 's-a', message: '실패' });
    expect(s.attach(correlationId, 'corr-old', 's-a')).toBeNull();
    expect(s.getSnapshot().entries.get('s-a')).toMatchObject({ pending: false, correlationId: null });
    expect(s.getSnapshot().active.has('s-a')).toBe(false);
  });

  it('이력 조회가 실패한 대화에서 보낸 질문은 끝난 뒤 다시 열면 서버 이력으로 그대로 바뀐다(중복·누락 없음)', () => {
    const { s } = setup();
    s.select('s-a'); // 조회 실패 — 칸 없음
    const { correlationId } = s.startTurn('새 질문');
    s.attach(correlationId, correlationId, 's-a');
    expect(s.hasHistory('s-a')).toBe(false);
    ev(s, 'delta', { correlationId, sessionId: 's-a', text: '새 답' });
    // 생성 중에는 덮지 않는다.
    s.load('s-a', [{ role: 'user', content: '옛 질문' }, { role: 'user', content: '새 질문' }], []);
    expect(turnsOf(s, 's-a')?.map((t) => t.content)).toEqual(['새 질문', '새 답']);
    ev(s, 'done', { correlationId, sessionId: 's-a', widgets: null });
    const history = [
      { role: 'user' as const, content: '옛 질문' },
      { role: 'user' as const, content: '새 질문' },
      { role: 'assistant' as const, content: '새 답' },
    ];
    s.load('s-a', history, []);
    expect(turnsOf(s, 's-a')).toEqual(history);
    expect(s.hasHistory('s-a')).toBe(true);
  });

  it('새 대화(draft)는 불러올 이력이 없어 이력 반영된 칸으로 본다', () => {
    const { s } = setup();
    ask(s, 'A', 'corr-a', 's-a');
    expect(s.hasHistory('s-a')).toBe(true);
  });

  it('생성 중도 현재도 아닌 칸은 최근 연 5개만 남긴다', () => {
    const { s } = setup();
    for (let i = 0; i < 7; i++) { s.select(`s${i}`); s.load(`s${i}`, [{ role: 'user', content: String(i) }], []); }
    s.newConversation();
    const keys = [...s.getSnapshot().entries.keys()];
    expect(keys).toHaveLength(5);
    expect(keys).not.toContain('s0');
    expect(keys).not.toContain('s1');
  });

  it('재동기화: 서버에 없는 생성은 끝난 것으로 처리하되, 요청 이후 시작한 생성은 유지한다', () => {
    const { s, effects } = setup();
    ask(s, 'A', 'corr-a', 's-a');
    const token = s.beginResync();
    ask(s, 'B', 'corr-b', 's-b'); // 요청 뒤 시작
    s.setActive([], 3, token);
    expect(s.getSnapshot().active.has('s-a')).toBe(false);
    expect(s.getSnapshot().active.has('s-b')).toBe(true);
    expect(effects.refetch).toHaveBeenCalledWith('s-a');
  });

  it('새 대화 POST 응답 전에 재동기화가 그 생성을 먼저 알려도 자리표시로 바꾸지 않고 라이브로 이어 받는다', () => {
    const { s } = setup();
    const { correlationId } = s.startTurn('A');
    s.setActive([{ sessionId: 's-a', correlationId, startedAt: '' }], 3, s.beginResync());
    ev(s, 'delta', { correlationId, sessionId: 's-a', text: '앞부분 ' });
    s.attach(correlationId, correlationId, 's-a');
    ev(s, 'delta', { correlationId, sessionId: 's-a', text: '뒷부분' });
    ev(s, 'done', { correlationId, sessionId: 's-a', widgets: null });
    expect(turnsOf(s, 's-a')?.[1]).toMatchObject({ content: '앞부분 뒷부분' });
    expect(s.getSnapshot().entries.get('s-a')?.pending).toBe(false);
    expect(s.getSnapshot().active.has('s-a')).toBe(false);
  });

  it('재동기화 응답보다 먼저 온 종결은 그 생성을 끝난 것으로 기억해, 늦은 응답이 생성 중으로 되살리지 않는다(WP-264)', () => {
    const { s, effects } = setup();
    const token = s.beginResync(); // 새로고침 직후 — 응답 대기 중
    ev(s, 'done', { correlationId: 'corr-x', sessionId: 's-x', widgets: null });
    s.setActive([{ sessionId: 's-x', correlationId: 'corr-x', startedAt: '' }], 3, token);
    expect(s.getSnapshot().active.has('s-x')).toBe(false);
    expect(sessionStatus(s.getSnapshot(), 's-x')).toBeNull();
    expect(effects.sessionsChanged).toHaveBeenCalled();
  });

  it('재동기화가 알려 준 생성의 종결은 칸이 없어도 생성 중 표시를 지운다', () => {
    const { s } = setup();
    s.setActive([{ sessionId: 's-x', correlationId: 'corr-x', startedAt: '' }], 3, s.beginResync());
    expect(sessionStatus(s.getSnapshot(), 's-x')).toBe('generating');
    ev(s, 'done', { correlationId: 'corr-x', sessionId: 's-x', widgets: null });
    expect(s.getSnapshot().active.has('s-x')).toBe(false);
  });

  it('재동기화가 알려 준 생성의 대화를 이미 열어 뒀다면 이력을 다시 읽어 "답변 중" 을 보인다', () => {
    const { s, effects } = setup();
    s.select('s-a');
    s.load('s-a', [{ role: 'user', content: 'A' }, { role: 'assistant', content: '답' }], []);
    s.setActive([{ sessionId: 's-a', correlationId: 'corr-o', startedAt: '' }], 3, s.beginResync());
    expect(effects.refetch).toHaveBeenCalledWith('s-a');
    expect(busyElsewhere(s.getSnapshot())).toBe(true); // 이력이 오기 전 잠깐
    s.load('s-a', [{ role: 'user', content: 'A' }, { role: 'assistant', content: '답' }, { role: 'user', content: '다른 창 질문' }], []);
    expect(s.getSnapshot().entries.get('s-a')).toMatchObject({ pending: true, correlationId: 'corr-o' });
    expect(busyElsewhere(s.getSnapshot())).toBe(false);
  });

  it('삭제한 대화에 늦게 온 종결 이벤트는 새 답변 표시를 남기지 않는다', () => {
    const { s } = setup();
    ask(s, 'A', 'corr-a', 's-a');
    s.newConversation();
    s.forget('s-a');
    ev(s, 'cancelled', { correlationId: 'corr-a', sessionId: 's-a', reason: 'user' });
    expect(s.getSnapshot().unseenDone.has('s-a')).toBe(false);
    expect(s.getSnapshot().entries.has('s-a')).toBe(false);
    expect(sessionStatus(s.getSnapshot(), 's-a')).toBeNull();
  });

  it('삭제 전에 요청한 재동기화 응답이 삭제한 대화를 생성 중으로 되살리지 않는다', () => {
    const { s } = setup();
    ask(s, 'A', 'corr-a', 's-a');
    const token = s.beginResync();
    s.forget('s-a');
    s.setActive([{ sessionId: 's-a', correlationId: 'corr-a', startedAt: '' }], 3, token);
    expect(s.getSnapshot().active.has('s-a')).toBe(false);
    ev(s, 'done', { correlationId: 'corr-a', sessionId: 's-a', widgets: null });
    expect(s.getSnapshot().unseenDone.has('s-a')).toBe(false);
  });
});

describe('다른 창의 생성 이어받기(WP-266)', () => {
  it('열어 둔 대화의 낯선 생성 이벤트는 자리표시로 이어받고 이력을 다시 읽으며, 끝나면 다시 읽는다', () => {
    const { s, effects } = setup();
    s.select('s-a');
    s.load('s-a', [{ role: 'user', content: 'A' }, { role: 'assistant', content: '답' }], []);
    ev(s, 'delta', { correlationId: 'corr-o', sessionId: 's-a', text: '다른 창 답' });
    expect(s.getSnapshot().active.get('s-a')).toBe('corr-o');
    expect(busyElsewhere(s.getSnapshot())).toBe(true);
    expect(sendBlocked(s.getSnapshot())).toBe(true);
    expect(effects.refetch).toHaveBeenCalledTimes(1);
    // 중간 이벤트는 붙이지 않는다(자리표시).
    ev(s, 'delta', { correlationId: 'corr-o', sessionId: 's-a', text: '더' });
    expect(turnsOf(s, 's-a')).toHaveLength(2);
    ev(s, 'done', { correlationId: 'corr-o', sessionId: 's-a', widgets: null });
    expect(s.getSnapshot().active.has('s-a')).toBe(false);
    expect(effects.refetch).toHaveBeenCalledTimes(2);
    expect(busyElsewhere(s.getSnapshot())).toBe(false);
  });

  it('이 창이 모르는 대화(다른 워크스페이스일 수 있다)의 생성은 상한에 넣지 않는다', () => {
    const { s } = setup();
    ev(s, 'delta', { correlationId: 'corr-o', sessionId: 's-other', text: 'x' });
    expect(s.getSnapshot().active.size).toBe(0);
  });
});

describe('SSE 재연결(WP-265)', () => {
  it('라이브 생성은 받은 부분을 두고 더 붙이지 않다가, 끝나면 서버 이력을 다시 읽는다', () => {
    const { s, effects } = setup();
    ask(s, 'A', 'corr-a', 's-a');
    ev(s, 'delta', { correlationId: 'corr-a', sessionId: 's-a', text: '앞부분' });
    s.markReconnected();
    expect(s.getSnapshot().entries.get('s-a')).toMatchObject({ pending: true, reconnected: true });
    ev(s, 'delta', { correlationId: 'corr-a', sessionId: 's-a', text: ' 뒷부분' });
    expect(turnsOf(s, 's-a')?.[1]).toMatchObject({ content: '앞부분' });
    ev(s, 'done', { correlationId: 'corr-a', sessionId: 's-a', widgets: null });
    expect(s.getSnapshot().entries.get('s-a')).toMatchObject({ pending: false, reconnected: false });
    expect(effects.refetch).toHaveBeenCalledWith('s-a');
  });

  it('재연결 동안 끝나 종결을 놓친 생성은 재동기화가 마감하고 다시 읽는다', () => {
    const { s, effects } = setup();
    ask(s, 'A', 'corr-a', 's-a');
    const token = s.beginResync();
    s.markReconnected();
    s.setActive([], 3, token);
    expect(s.getSnapshot().entries.get('s-a')).toMatchObject({ pending: false, reconnected: false, correlationId: null });
    expect(effects.refetch).toHaveBeenCalledWith('s-a');
  });

  it('생성 중이 아닌 칸·멈춘 칸은 건드리지 않는다', () => {
    const { s } = setup();
    ask(s, 'A', 'corr-a', 's-a');
    s.stopLocal('s-a');
    s.markReconnected();
    expect(s.getSnapshot().entries.get('s-a')?.reconnected).toBe(false);
  });
});

describe('미확인 완료·집계', () => {
  it('보고 있지 않은 대화가 끝나면 새 답변, 열면 해제(+localStorage 영속)', () => {
    const { s, storage } = setup();
    s.setPanelOpen(true);
    ask(s, 'A', 'corr-a', 's-a');
    ask(s, 'B', 'corr-b', 's-b');
    ev(s, 'done', { correlationId: 'corr-a', sessionId: 's-a', widgets: null });
    ev(s, 'done', { correlationId: 'corr-b', sessionId: 's-b', widgets: null });
    expect(sessionStatus(s.getSnapshot(), 's-a')).toBe('unseen');
    expect(sessionStatus(s.getSnapshot(), 's-b')).toBeNull(); // 보고 있던 대화
    expect(JSON.parse(storage.raw.get('ai-chat-unseen:1:1')!)).toEqual(['s-a']);
    s.select('s-a');
    expect(sessionStatus(s.getSnapshot(), 's-a')).toBeNull();
  });

  it('패널이 닫혀 있으면 현재 대화도 새 답변, 패널을 열면 해제', () => {
    const { s } = setup();
    ask(s, 'A', 'corr-a', 's-a');
    ev(s, 'done', { correlationId: 'corr-a', sessionId: 's-a', widgets: null });
    expect(triggerActivityOf(s.getSnapshot(), false)).toBe('done');
    s.setPanelOpen(true);
    expect(triggerActivityOf(s.getSnapshot(), false)).toBe('idle');
  });

  it('localStorage 가 막혀도 메모리 표시는 동작한다', () => {
    const { s } = setup(memStorage(true));
    ask(s, 'A', 'corr-a', 's-a');
    ev(s, 'done', { correlationId: 'corr-a', sessionId: 's-a', widgets: null });
    expect(sessionStatus(s.getSnapshot(), 's-a')).toBe('unseen');
  });

  it('owner 가 바뀌면 칸·생성 중·미확인을 비우고 새 owner 의 미확인을 읽는다', () => {
    const storage = memStorage();
    storage.raw.set('ai-chat-unseen:2:1', JSON.stringify(['s-z']));
    const { s } = setup(storage);
    ask(s, 'A', 'corr-a', 's-a');
    s.setOwner('2:1');
    expect(s.getSnapshot().entries.size).toBe(0);
    expect(s.getSnapshot().active.size).toBe(0);
    expect([...s.getSnapshot().unseenDone]).toEqual(['s-z']);
  });

  it('triggerActivity: 생성 중 > 새 답변 > idle, 열려 있으면 idle', () => {
    const { s } = setup();
    expect(triggerActivityOf(s.getSnapshot(), false)).toBe('idle');
    ask(s, 'A', 'corr-a', 's-a');
    expect(triggerActivityOf(s.getSnapshot(), false)).toBe('pending');
    expect(triggerActivityOf(s.getSnapshot(), true)).toBe('idle');
  });

  it('otherActivity 는 현재 대화를 뺀다', () => {
    const { s } = setup();
    s.setPanelOpen(true);
    ask(s, 'A', 'corr-a', 's-a');
    expect(otherActivity(s.getSnapshot())).toBe('idle'); // 현재 = A
    s.newConversation();
    expect(otherActivity(s.getSnapshot())).toBe('pending');
    ev(s, 'done', { correlationId: 'corr-a', sessionId: 's-a', widgets: null });
    expect(otherActivity(s.getSnapshot())).toBe('done');
  });

  it('atLimit: 생성 중 수가 상한 이상이고 현재 대화가 생성 중이 아닐 때', () => {
    const { s } = setup();
    ask(s, 'A', 'corr-a', 's-a');
    ask(s, 'B', 'corr-b', 's-b');
    ask(s, 'C', 'corr-c', 's-c');
    expect(atLimit(s.getSnapshot())).toBe(false); // 현재 = C(생성 중)
    s.newConversation();
    expect(atLimit(s.getSnapshot())).toBe(true);
    expect(sendBlocked(s.getSnapshot())).toBe(true);
    ev(s, 'done', { correlationId: 'corr-a', sessionId: 's-a', widgets: null });
    expect(atLimit(s.getSnapshot())).toBe(false);
  });

  it('상한값은 서버 응답을 따른다', () => {
    const { s } = setup();
    s.setActive([{ sessionId: 's-x', correlationId: 'c-x', startedAt: '' }], 1, s.beginResync());
    expect(atLimit(s.getSnapshot())).toBe(true);
    expect(s.getSnapshot().limit).toBe(1);
  });

  it('목록이 완전할 때만 사라진 대화의 미확인 표시를 지운다', () => {
    const { s } = setup();
    ask(s, 'A', 'corr-a', 's-a');
    s.newConversation();
    ev(s, 'done', { correlationId: 'corr-a', sessionId: 's-a', widgets: null });
    s.pruneUnseen(['s-b'], false);
    expect(s.getSnapshot().unseenDone.has('s-a')).toBe(true);
    s.pruneUnseen(['s-b'], true);
    expect(s.getSnapshot().unseenDone.has('s-a')).toBe(false);
  });

  it('getSnapshot 은 변경이 없으면 같은 참조(useSyncExternalStore 무한 루프 방지)', () => {
    const { s } = setup();
    expect(s.getSnapshot()).toBe(s.getSnapshot());
  });
});

describe('첨부(WP-234)', () => {
  const att = (fileId: number, previewUrl?: string) => ({
    fileId, originalName: `f${fileId}.png`, mimeType: 'image/png', sizeBytes: 10, ...(previewUrl ? { previewUrl } : {}),
  });

  it('낙관적 사용자 턴에 첨부를 붙이고, 일반 오류로 거절되면 그 턴의 첨부만 뗀다(미리보기는 초안 소유라 해제하지 않음)', () => {
    const { s } = setup();
    const revoke = vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {});
    const { key, gen, correlationId, userTurn } = s.startTurn('사진 봐 줘', [att(7, 'blob:p7')]);
    expect(turnsOf(s, key)?.[0]).toMatchObject({ role: 'user', attachments: [{ fileId: 7 }] });
    s.failStart(key, gen, correlationId, '응답 생성에 실패했습니다. 다시 시도해 주세요.', userTurn);
    expect(turnsOf(s, key)?.[0]).toEqual({ role: 'user', content: '사진 봐 줘' });
    expect(turnsOf(s, key)?.[1]).toMatchObject({ content: '응답 생성에 실패했습니다. 다시 시도해 주세요.' });
    expect(revoke).not.toHaveBeenCalled();
    revoke.mockRestore();
  });

  it('POST 응답 전 ■ 뒤 늦게 온 일반 거절도 세대와 무관하게 그 턴의 첨부를 뗀다', () => {
    const { s } = setup();
    ask(s, '첫 질문', 'corr-1', 's-a');
    ev(s, 'done', { correlationId: 'corr-1', sessionId: 's-a' });
    const { key, gen, correlationId, userTurn } = s.startTurn('', [att(8)]);
    s.stopLocal(key); // 세대 증가
    s.failStart(key, gen, correlationId, 'x', userTurn);
    const turns = turnsOf(s, key)!;
    expect(turns.some((t) => t.role === 'user' && t.attachments?.length)).toBe(false);
  });

  it('대화 전환(새 대화·다른 대화 선택·현재 대화 삭제)마다 첨부 초안 초기화 신호가 오르고, 같은 대화 재선택은 오르지 않는다', () => {
    const { s } = setup();
    const n0 = s.getSnapshot().attachmentResetNonce;
    s.newConversation();
    expect(s.getSnapshot().attachmentResetNonce).toBe(n0 + 1);
    s.select('s-x');
    expect(s.getSnapshot().attachmentResetNonce).toBe(n0 + 2);
    s.select('s-x');
    expect(s.getSnapshot().attachmentResetNonce).toBe(n0 + 2);
    s.forget('s-x');
    expect(s.getSnapshot().attachmentResetNonce).toBe(n0 + 3);
  });

  it('칸을 버릴 때(삭제·서버 이력으로 교체) 보낸 턴의 미리보기를 해제한다', () => {
    const { s } = setup();
    const revoke = vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {});
    s.newConversation();
    const a = s.startTurn('A', [att(1, 'blob:a')]);
    s.attach(a.correlationId, 'corr-a', 's-a');
    ev(s, 'done', { correlationId: 'corr-a', sessionId: 's-a' });
    s.load('s-a', [{ role: 'user', content: 'A', attachments: [att(1)] }, { role: 'assistant', content: '답' }], []);
    expect(revoke).toHaveBeenCalledWith('blob:a');
    revoke.mockClear();
    s.newConversation();
    const b = s.startTurn('B', [att(2, 'blob:b')]);
    s.attach(b.correlationId, 'corr-b', 's-b');
    ev(s, 'done', { correlationId: 'corr-b', sessionId: 's-b' });
    s.forget('s-b');
    expect(revoke).toHaveBeenCalledWith('blob:b');
    revoke.mockRestore();
  });
});

describe('후속 질문 followups (WP-139)', () => {
  const items = ['내일 회의 준비할 것 정리해줘', '참석자 일정 알려줘', 'WP-12 상태 알려줘'];
  const last = (s: ReturnType<typeof createChatStreams>, key: string) => turnsOf(s, key)?.at(-1);

  it('done 뒤에 온 followups 는 그 대화의 마지막 답에 붙는다(끝난 생성 차단보다 먼저 처리)', () => {
    const { s } = setup();
    ask(s, 'A', 'corr-a', 's-a');
    ev(s, 'delta', { correlationId: 'corr-a', sessionId: 's-a', text: '답' });
    ev(s, 'done', { correlationId: 'corr-a', sessionId: 's-a', widgets: null });
    ev(s, 'followups', { correlationId: 'corr-a', sessionId: 's-a', messageId: 2, items });
    expect(last(s, 's-a')).toMatchObject({ role: 'assistant', content: '답', followups: items });
  });

  it('새 질문이 시작된 뒤 도착하면 버린다 (Review Focus 1)', () => {
    const { s } = setup();
    ask(s, 'A', 'corr-a', 's-a');
    ev(s, 'done', { correlationId: 'corr-a', sessionId: 's-a', widgets: null });
    s.startTurn('B'); // 같은 대화에서 다음 질문
    ev(s, 'followups', { correlationId: 'corr-a', sessionId: 's-a', messageId: 2, items });
    expect(turnsOf(s, 's-a')?.some((t) => 'followups' in t && t.followups)).toBe(false);
  });

  it('새 질문을 ■ 로 멈춘 뒤 도착한 이전 답의 followups 도 버린다(새 질문이 lastDoneCid 를 비운다)', () => {
    const { s } = setup();
    ask(s, 'A', 'corr-a', 's-a');
    ev(s, 'done', { correlationId: 'corr-a', sessionId: 's-a', widgets: null });
    s.startTurn('B');
    s.stopLocal('s-a'); // 답변 중이 아니고 마지막 턴은 B 의 "중단됨" 어시스턴트 턴 — pending 판정만으로는 막히지 않는다
    ev(s, 'followups', { correlationId: 'corr-a', sessionId: 's-a', messageId: 2, items });
    expect(turnsOf(s, 's-a')?.some((t) => 'followups' in t && t.followups)).toBe(false);
  });

  it('오류·취소로 끝난 생성에는 followups 를 붙이지 않는다', () => {
    const { s } = setup();
    ask(s, 'A', 'corr-a', 's-a');
    ev(s, 'error', { correlationId: 'corr-a', sessionId: 's-a', message: 'x' });
    ev(s, 'followups', { correlationId: 'corr-a', sessionId: 's-a', messageId: 2, items });
    expect(last(s, 's-a')).not.toHaveProperty('followups');
    ask(s, 'B', 'corr-b', 's-b');
    ev(s, 'cancelled', { correlationId: 'corr-b', sessionId: 's-b' });
    ev(s, 'followups', { correlationId: 'corr-b', sessionId: 's-b', messageId: 4, items });
    expect(last(s, 's-b')).not.toHaveProperty('followups');
  });

  it('다른 창의 생성(라우팅 표에 없는 종결)을 알게 된 뒤 도착한 이전 답의 followups 는 버린다', () => {
    const { s } = setup();
    ask(s, 'A', 'corr-a', 's-a');
    ev(s, 'delta', { correlationId: 'corr-a', sessionId: 's-a', text: 'A 답' });
    ev(s, 'done', { correlationId: 'corr-a', sessionId: 's-a', widgets: null });
    ev(s, 'cancelled', { correlationId: 'corr-b', sessionId: 's-a' }); // 다른 창이 같은 대화에서 보낸 B 의 종결
    s.load('s-a', [{ role: 'user', content: 'A' }, { role: 'assistant', content: 'A 답' }, { role: 'user', content: 'B' }, { role: 'assistant', content: 'B 답' }], []);
    ev(s, 'followups', { correlationId: 'corr-a', sessionId: 's-a', messageId: 2, items });
    expect(turnsOf(s, 's-a')?.some((t) => 'followups' in t && t.followups)).toBe(false);
  });

  it('다른 창의 진행 중 생성을 이어받은 뒤 도착한 이전 답의 followups 는 버린다', () => {
    const { s } = setup();
    ask(s, 'A', 'corr-a', 's-a');
    ev(s, 'done', { correlationId: 'corr-a', sessionId: 's-a', widgets: null });
    ev(s, 'delta', { correlationId: 'corr-b', sessionId: 's-a', text: 'B 조각' }); // 이어받기(자리표시)
    ev(s, 'followups', { correlationId: 'corr-a', sessionId: 's-a', messageId: 2, items });
    expect(turnsOf(s, 's-a')?.some((t) => 'followups' in t && t.followups)).toBe(false);
  });

  it('재동기화가 놓친 종결을 마감한 다른 생성이 있으면 이전 답의 followups 는 버린다', () => {
    const { s } = setup();
    ask(s, 'A', 'corr-a', 's-a');
    ev(s, 'done', { correlationId: 'corr-a', sessionId: 's-a', widgets: null });
    // 서버 목록이 다른 창의 B 를 생성 중으로 알려 주고(자리표시), 다음 재동기화에서 빠져 놓친 종결로 마감된다.
    s.setActive([{ sessionId: 's-a', correlationId: 'corr-b', startedAt: '2026-10-13T00:00:00Z' }], 3, s.beginResync());
    ev(s, 'followups', { correlationId: 'corr-a', sessionId: 's-a', messageId: 2, items }); // B 답변 중(이력 재조회 전)에 도착
    expect(last(s, 's-a')).not.toHaveProperty('followups');
    s.setActive([], 3, s.beginResync());
    s.load('s-a', [{ role: 'user', content: 'A' }, { role: 'assistant', content: 'A 답' }, { role: 'user', content: 'B' }, { role: 'assistant', content: 'B 답' }], []);
    ev(s, 'followups', { correlationId: 'corr-a', sessionId: 's-a', messageId: 2, items });
    expect(turnsOf(s, 's-a')?.some((t) => 'followups' in t && t.followups)).toBe(false);
  });

  it('문자열이 아닌 항목은 버린다(중복 제거는 ai-agent 몫)', () => {
    const { s } = setup();
    ask(s, 'A', 'corr-a', 's-a');
    ev(s, 'done', { correlationId: 'corr-a', sessionId: 's-a', widgets: null });
    ev(s, 'followups', { correlationId: 'corr-a', sessionId: 's-a', messageId: 2, items: ['x 알려줘', 3, null, 'y 알려줘'] });
    expect(last(s, 's-a')).toMatchObject({ followups: ['x 알려줘', 'y 알려줘'] });
  });

  it('다른 생성(correlationId)의 followups 는 버린다', () => {
    const { s } = setup();
    ask(s, 'A', 'corr-a', 's-a');
    ev(s, 'done', { correlationId: 'corr-a', sessionId: 's-a', widgets: null });
    ev(s, 'followups', { correlationId: 'corr-x', sessionId: 's-a', messageId: 2, items });
    expect(last(s, 's-a')).not.toHaveProperty('followups');
  });

  it('done 뒤 서버 이력으로 다시 읽은 대화에도 붙는다(자리표시 종결 재조회)', () => {
    const { s } = setup();
    ask(s, 'A', 'corr-a', 's-a');
    ev(s, 'done', { correlationId: 'corr-a', sessionId: 's-a', widgets: null });
    s.load('s-a', [{ role: 'user', content: 'A' }, { role: 'assistant', content: '서버 답' }], []);
    ev(s, 'followups', { correlationId: 'corr-a', sessionId: 's-a', messageId: 2, items });
    expect(last(s, 's-a')).toMatchObject({ content: '서버 답', followups: items });
  });

  it('모르는 대화·잘못된 항목은 무시한다', () => {
    const { s } = setup();
    expect(() => ev(s, 'followups', { correlationId: 'c', sessionId: 'nope', items })).not.toThrow();
    ask(s, 'A', 'corr-a', 's-a');
    ev(s, 'done', { correlationId: 'corr-a', sessionId: 's-a', widgets: null });
    ev(s, 'followups', { correlationId: 'corr-a', sessionId: 's-a', items: [1, 2] });
    expect(last(s, 's-a')).not.toHaveProperty('followups');
  });
});

describe('메모리 결과 줄 (WP-55)', () => {
  it('done 의 messageId 를 마지막 답에 싣고, markMemoryUndone 은 messageId 로 찾아 그 줄만 되돌림으로 바꾼다', () => {
    const { s } = setup();
    ask(s, 'A', 'corr-a', 's-a');
    ev(s, 'tool', {
      correlationId: 'corr-a', sessionId: 's-a', seq: 1, phase: 'result', toolName: 'remember_memory', isError: false,
      memory: { action: 'saved', memoryId: 12, kind: 'PREFERENCE', content: '짧은 목록', source: 'AI' },
    });
    ev(s, 'delta', { correlationId: 'corr-a', sessionId: 's-a', text: '기억할게요.' });
    ev(s, 'done', { correlationId: 'corr-a', sessionId: 's-a', widgets: null, messageId: 42 });
    expect(turnsOf(s, 's-a')?.[1]).toMatchObject({ messageId: 42, content: '기억할게요.' });

    const before = s.getSnapshot();
    s.markMemoryUndone(42, 0);
    expect(s.getSnapshot()).not.toBe(before);
    expect(turnsOf(s, 's-a')?.[1]).toMatchObject({ contentBlocks: [{ kind: 'text' }], memoryBlocks: [{ kind: 'memory', undone: true }] });

    const after = s.getSnapshot();
    s.markMemoryUndone(999, 0); // 없는 메시지 — 바뀐 게 없으면 통지하지 않는다
    expect(s.getSnapshot()).toBe(after);
  });

  // CR3: 오류·취소로 끝나도 서버가 부분 답변을 저장했으면 messageId 가 온다 — 다시 열지 않아도 되돌리기가 켜진다.
  const memoryTool = (cid: string, sid: string) => ({
    correlationId: cid, sessionId: sid, seq: 1, phase: 'result', toolName: 'remember_memory', isError: false,
    memory: { action: 'saved', memoryId: 12, kind: 'PREFERENCE', content: '짧은 목록', source: 'AI' },
  });

  it('error·시간 초과 cancelled 의 messageId 도 마지막 답에 싣는다', () => {
    const { s } = setup();
    ask(s, 'A', 'corr-a', 's-a');
    ev(s, 'tool', memoryTool('corr-a', 's-a'));
    ev(s, 'delta', { correlationId: 'corr-a', sessionId: 's-a', text: '반쯤' });
    ev(s, 'error', { correlationId: 'corr-a', sessionId: 's-a', message: '실패', messageId: 51 });
    expect(turnsOf(s, 's-a')?.[1]).toMatchObject({ messageId: 51, interrupted: 'failed' });

    ask(s, 'B', 'corr-b', 's-b');
    ev(s, 'tool', memoryTool('corr-b', 's-b'));
    ev(s, 'delta', { correlationId: 'corr-b', sessionId: 's-b', text: '반쯤' });
    ev(s, 'cancelled', { correlationId: 'corr-b', sessionId: 's-b', reason: 'timeout', messageId: 52 });
    expect(turnsOf(s, 's-b')?.[1]).toMatchObject({ messageId: 52, interrupted: 'timeout' });
  });

  it('저장하지 않은 종결(messageId null)은 id 를 싣지 않는다', () => {
    const { s } = setup();
    ask(s, 'A', 'corr-a', 's-a');
    ev(s, 'cancelled', { correlationId: 'corr-a', sessionId: 's-a', reason: 'timeout', messageId: null });
    expect(turnsOf(s, 's-a')?.[1]).not.toHaveProperty('messageId');
  });

  it('■ 뒤 서버 cancelled 의 messageId 는 멈춘 답에 싣는다', () => {
    const { s } = setup();
    ask(s, 'A', 'corr-a', 's-a');
    ev(s, 'tool', memoryTool('corr-a', 's-a'));
    ev(s, 'delta', { correlationId: 'corr-a', sessionId: 's-a', text: '멈출 답' });
    s.stopLocal('s-a');
    ev(s, 'cancelled', { correlationId: 'corr-a', sessionId: 's-a', reason: 'user', messageId: 53 });
    expect(turnsOf(s, 's-a')?.[1]).toMatchObject({ messageId: 53, interrupted: 'stopped', content: '멈출 답' });
    expect(s.getSnapshot().entries.get('s-a')?.correlationId).toBeNull();
  });

  it('■ 뒤 새 질문을 보낸 다음 온 이전 cancelled 의 messageId 는 새 답에 싣지 않는다', () => {
    const { s } = setup();
    ask(s, 'A', 'corr-a', 's-a');
    ev(s, 'delta', { correlationId: 'corr-a', sessionId: 's-a', text: '멈출 답' });
    s.stopLocal('s-a');
    const { correlationId } = s.startTurn('다음 질문');
    ev(s, 'cancelled', { correlationId: 'corr-a', sessionId: 's-a', reason: 'user', messageId: 53 });
    const turns = turnsOf(s, 's-a') ?? [];
    expect(turns.some((t) => 'messageId' in t)).toBe(false);
    expect(s.getSnapshot().entries.get('s-a')?.correlationId).toBe(correlationId);
  });
});

// WP-55 S13: 텍스트 전에 오류로 끝나도 서버가 결과 줄 때문에 답을 저장해 messageId 를 준다 — 결과 줄이 남고 되돌릴 수 있다.
// (본문 뒤 오류·시간 초과·■ 정지의 messageId 는 위 'error·시간 초과 cancelled'·'■ 뒤 서버 cancelled' 테스트가 담당)
describe('종결 이벤트의 messageId — 텍스트 전 오류 (WP-55)', () => {
  const memory = { action: 'saved', memoryId: 12, kind: 'PREFERENCE', content: '짧은 목록', source: 'AI' };

  it('텍스트 전에 오류로 끝나도 결과 줄이 남고 오류 종결의 messageId 를 싣는다', () => {
    const { s } = setup();
    ask(s, 'A', 'corr-a', 's-a');
    ev(s, 'tool', { correlationId: 'corr-a', sessionId: 's-a', seq: 1, phase: 'result', toolName: 'remember_memory', isError: false, memory });
    ev(s, 'error', { correlationId: 'corr-a', sessionId: 's-a', message: '실패', messageId: 9 });
    expect(turnsOf(s, 's-a')?.at(-1)).toMatchObject({ messageId: 9, memoryBlocks: [expect.objectContaining({ memoryId: 12, undone: false })] });
  });
});
