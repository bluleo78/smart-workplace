// 작업 화면 보기(WP-1277) — 제어 프레임 읽기·상태 전이·창 이름·열 수 있는 상태.
import { describe, expect, it } from 'vitest';

import {
  activeScreenWindow,
  AUTO_PICK_DONE,
  AUTO_PICK_START,
  canViewScreen,
  INITIAL_SCREEN_STATE,
  nextAutoPick,
  parseScreenFrame,
  reduceScreen,
  screenSocketClosed,
  screenTabs,
  screenWindowLabel,
  selectedScreenTab,
  workingPaneKeys,
} from './agentScreen';

const win = (index: number, name: string, active = false) => ({ index, name, width: 240, height: 60, active });

describe('parseScreenFrame', () => {
  it('reads known frames and drops malformed ones', () => {
    expect(parseScreenFrame('{"type":"status","state":"attached"}')).toEqual({ type: 'status', state: 'attached' });
    expect(parseScreenFrame('{"type":"status","state":"ended","reason":"끊김"}')).toEqual({ type: 'status', state: 'ended', reason: '끊김' });
    expect(parseScreenFrame('{"type":"input","enabled":true,"allowed":true}')).toEqual({ type: 'input', enabled: true, allowed: true });
    // allowed 가 없으면(옛 runner) 허용 안 함
    expect(parseScreenFrame('{"type":"input","enabled":false}')).toEqual({ type: 'input', enabled: false, allowed: false });
    expect(parseScreenFrame('{"type":"error","message":"다른 관리자가 이미 입력 중입니다"}')).toEqual({
      type: 'error',
      message: '다른 관리자가 이미 입력 중입니다',
    });
    // 창 목록은 모양이 맞는 것만
    expect(parseScreenFrame(JSON.stringify({ type: 'windows', items: [win(0, 'WP', true), { index: 'x' }] }))).toEqual({
      type: 'windows',
      items: [win(0, 'WP', true)],
    });
    expect(parseScreenFrame('not json')).toBeNull();
    expect(parseScreenFrame('{"type":"status","state":"weird"}')).toBeNull();
    expect(parseScreenFrame('{"type":"unknown"}')).toBeNull();
  });
});

describe('reduceScreen', () => {
  it('connecting → attached → input on → ended clears input; frames after end are ignored', () => {
    let s = reduceScreen(INITIAL_SCREEN_STATE, { type: 'status', state: 'attached' });
    expect(s.phase).toBe('attached');
    s = reduceScreen(s, { type: 'error', message: '다른 관리자가 이미 입력 중입니다' });
    expect(s.notice).toBe('다른 관리자가 이미 입력 중입니다');
    s = reduceScreen(s, { type: 'input', enabled: true, allowed: true });
    expect(s).toMatchObject({ input: true, inputAllowed: true, notice: null });
    s = reduceScreen(s, { type: 'status', state: 'ended', reason: 'AI 작업 공간이 떠 있지 않습니다' });
    expect(s).toMatchObject({ phase: 'ended', input: false, reason: 'AI 작업 공간이 떠 있지 않습니다' });
    expect(reduceScreen(s, { type: 'status', state: 'attached' })).toBe(s);
  });

  it('socket closed without a status frame ends with a generic reason, keeps an earlier reason', () => {
    expect(screenSocketClosed(INITIAL_SCREEN_STATE)).toMatchObject({ phase: 'ended', reason: '작업 화면 연결이 끊겼습니다' });
    const ended = reduceScreen(INITIAL_SCREEN_STATE, { type: 'status', state: 'ended', reason: 'x' });
    expect(screenSocketClosed(ended)).toBe(ended);
  });
});

describe('helpers', () => {
  it('labels the notification window and picks the active window', () => {
    expect(screenWindowLabel('events')).toBe('알림');
    expect(screenWindowLabel('WP')).toBe('WP');
    expect(activeScreenWindow([win(0, 'WP'), win(1, 'events', true)])?.index).toBe(1);
    expect(activeScreenWindow([win(0, 'WP')])?.index).toBe(0);
    expect(activeScreenWindow([])).toBeNull();
  });

  it('opens only while the workspace is up', () => {
    expect(canViewScreen('RUNNING', 'RUNNING')).toBe(true);
    expect(canViewScreen('APPLY_PENDING', 'RUNNING')).toBe(true);
    // WP-3034: 접속 감시 두 상태는 Pod 단계가 RUNNING 일 때만 연다(서버 isRunning 은 접속을 빼고 다시 계산해 RUNNING·APPLY_PENDING 만 허용).
    expect(canViewScreen('RECONNECTING', 'RUNNING')).toBe(true);
    expect(canViewScreen('CONNECT_FAILED', 'RUNNING')).toBe(true);
    // 다시 띄운 새 Pod 가 아직 뜨는 중이면 서버가 409 를 내므로 단추를 숨긴다.
    expect(canViewScreen('RECONNECTING', 'STARTING')).toBe(false);
    expect(canViewScreen('CONNECT_FAILED', 'STARTING')).toBe(false);
    expect(canViewScreen('RECONNECTING', null)).toBe(false);
    for (const s of ['OFF', 'STARTING', 'STOPPING', 'FAILED']) expect(canViewScreen(s, 'RUNNING')).toBe(false);
  });
});

describe('panes 프레임·칸 기억', () => {
  it('panes 프레임은 id 가 %N 인 항목만 남긴다', () => {
    expect(parseScreenFrame('{"type":"panes","items":[{"id":"%1","key":"WP","active":true},{"id":"x","key":"WD","active":false}]}')).toEqual({
      type: 'panes',
      items: [{ id: '%1', key: 'WP', active: true }],
    });
  });

  it('panes 프레임의 창 번호는 0 이상 정수일 때만 싣는다', () => {
    const item = '{"id":"%1","key":"WP","active":true}';
    const items = [{ id: '%1', key: 'WP', active: true }];
    expect(parseScreenFrame(`{"type":"panes","window":1,"items":[${item}]}`)).toEqual({ type: 'panes', window: 1, items });
    expect(parseScreenFrame(`{"type":"panes","window":0,"items":[${item}]}`)).toEqual({ type: 'panes', window: 0, items });
    for (const w of ['-1', '"1"', '1.5', 'null']) {
      expect(parseScreenFrame(`{"type":"panes","window":${w},"items":[${item}]}`)).toEqual({ type: 'panes', items });
    }
    expect(parseScreenFrame(`{"type":"panes","items":[${item}]}`)).toEqual({ type: 'panes', items });
  });

  it('panes 는 지금 창 index 에 기억하고, windows 가 줄면 사라진 창의 기억을 버린다', () => {
    let s = reduceScreen(INITIAL_SCREEN_STATE, { type: 'windows', items: [win(0, 'work', true), win(1, 'events')] });
    s = reduceScreen(s, {
      type: 'panes',
      items: [
        { id: '%1', key: 'WP', active: true },
        { id: '%2', key: 'WD', active: false },
      ],
    });
    expect(s.panesByWindow[0]).toHaveLength(2);
    s = reduceScreen(s, { type: 'windows', items: [win(1, 'events', true)] });
    expect(s.panesByWindow).not.toHaveProperty('0');
  });

  // runner 는 windows·panes 를 동시에 읽어 창 바꾸기와 겹치면 옛 창 표시 뒤에 새 창의 칸이 올 수 있다(경합).
  const keyed = [
    { id: '%1', key: 'WD', active: true },
    { id: '%2', key: 'WP', active: false },
  ];
  it('키 있는 칸을 기억한 창에 키 없는 칸 목록이 오면(알림 창 칸이 섞임) 기억을 지킨다', () => {
    let s = reduceScreen(INITIAL_SCREEN_STATE, { type: 'windows', items: [win(0, 'work', true), win(1, 'events')] });
    s = reduceScreen(s, { type: 'panes', items: keyed });
    s = reduceScreen(s, { type: 'panes', items: [{ id: '%9', key: '', active: true }] });
    expect(s.panesByWindow[0]).toEqual(keyed);
  });

  it('같은 칸 id 가 다른 창 기억에 있으면 그 창 기억을 버린다(한 칸은 한 창에만)', () => {
    // 알림 창을 보던 중 작업 창으로 바꾸는 사이 작업 창 칸이 알림 창 index 로 잘못 들어온 뒤, 바른 프레임이 온다
    let s = reduceScreen(INITIAL_SCREEN_STATE, { type: 'windows', items: [win(0, 'work'), win(1, 'events', true)] });
    s = reduceScreen(s, { type: 'panes', items: keyed });
    expect(s.panesByWindow[1]).toEqual(keyed);
    s = reduceScreen(s, { type: 'windows', items: [win(0, 'work', true), win(1, 'events')] });
    s = reduceScreen(s, { type: 'panes', items: keyed });
    expect(s.panesByWindow).toEqual({ 0: keyed });
    expect(screenTabs(s, ['WP']).map((t) => t.label)).toEqual(['WP', 'WD', '알림']);
  });

  it('지금 창이 없으면 panes 를 무시한다', () => {
    const s = reduceScreen(INITIAL_SCREEN_STATE, { type: 'panes', items: [{ id: '%1', key: 'WP', active: true }] });
    expect(s.panesByWindow).toEqual({});
  });

  it('창 번호가 없으면(옛 runner) 지금 규칙을 쓴다 — paneWindowKnown 은 false 로 남는다', () => {
    let s = reduceScreen(INITIAL_SCREEN_STATE, { type: 'windows', items: [win(0, 'work', true), win(1, 'events')] });
    s = reduceScreen(s, { type: 'panes', items: keyed });
    s = reduceScreen(s, { type: 'panes', items: [{ id: '%9', key: '', active: true }] });
    expect(s.panesByWindow[0]).toEqual(keyed);
    expect(s.paneWindowKnown).toBe(false);
    expect(INITIAL_SCREEN_STATE.paneWindowKnown).toBe(false);
  });

  it('창 번호가 있으면 그 창에 둔다(지금 창과 달라도)', () => {
    let s = reduceScreen(INITIAL_SCREEN_STATE, { type: 'windows', items: [win(0, 'work', true), win(1, 'events')] });
    s = reduceScreen(s, { type: 'panes', window: 0, items: keyed });
    const events = [{ id: '%9', key: '', active: true }];
    s = reduceScreen(s, { type: 'panes', window: 1, items: events });
    expect(s.panesByWindow[1]).toEqual(events);
    expect(s.panesByWindow[0]).toEqual(keyed);
    expect(s.paneWindowKnown).toBe(true);
  });

  it('창 번호가 있으면 키 없는 칸 목록도 그대로 따른다(키 있는 칸 기억을 지키지 않는다)', () => {
    let s = reduceScreen(INITIAL_SCREEN_STATE, { type: 'windows', items: [win(0, 'work', true), win(1, 'events')] });
    s = reduceScreen(s, { type: 'panes', window: 0, items: keyed });
    const keyless = [{ id: '%9', key: '', active: true }];
    s = reduceScreen(s, { type: 'panes', window: 0, items: keyless });
    expect(s.panesByWindow[0]).toEqual(keyless);
    // 키 있는 칸이 없으니 창 탭이 된다
    expect(screenTabs(s, ['WP']).map((t) => t.kind)).toEqual(['window', 'window']);
  });

  it('창 번호가 있으면 지금 창을 몰라도 받는다', () => {
    const s = reduceScreen(INITIAL_SCREEN_STATE, { type: 'panes', window: 0, items: keyed });
    expect(s.panesByWindow).toEqual({ 0: keyed });
    expect(s.paneWindowKnown).toBe(true);
  });

  it('창 번호가 있어도 같은 칸 id 를 가진 다른 창 기억은 버린다', () => {
    let s = reduceScreen(INITIAL_SCREEN_STATE, { type: 'windows', items: [win(0, 'work', true), win(1, 'events')] });
    s = reduceScreen(s, { type: 'panes', window: 1, items: keyed });
    s = reduceScreen(s, { type: 'panes', window: 0, items: keyed });
    expect(s.panesByWindow).toEqual({ 0: keyed });
  });
});

describe('screenTabs / selectedScreenTab', () => {
  const windows = [win(0, 'work', true), win(1, 'events')];

  it('칸 탭 창은 일하는 칸을 먼저 두고, 칸 탭이 없는 창은 창 탭이다', () => {
    const panesByWindow = {
      0: [
        { id: '%1', key: 'WD', active: true },
        { id: '%2', key: 'WP', active: false },
      ],
    };
    expect(screenTabs({ windows, panesByWindow }, ['WP'])).toEqual([
      { kind: 'pane', windowIndex: 0, paneId: '%2', label: 'WP', working: true },
      { kind: 'pane', windowIndex: 0, paneId: '%1', label: 'WD', working: false },
      { kind: 'window', windowIndex: 1, label: '알림' },
    ]);
  });

  it('다른 창의 키 없는 칸 목록은 그 창을 창 탭으로 둔다', () => {
    const tabs = screenTabs({ windows, panesByWindow: { 1: [{ id: '%9', key: '', active: true }] } }, []);
    expect(tabs[1]).toEqual({ kind: 'window', windowIndex: 1, label: '알림' });
  });

  it('칸 기억이 없으면(옛 이미지) 창마다 창 탭이다', () => {
    expect(screenTabs({ windows, panesByWindow: {} }, [])).toEqual([
      { kind: 'window', windowIndex: 0, label: '작업' },
      { kind: 'window', windowIndex: 1, label: '알림' },
    ]);
  });

  it('키 없는 칸은 「칸 n」 으로 부른다', () => {
    const tabs = screenTabs(
      {
        windows,
        panesByWindow: {
          0: [
            { id: '%1', key: 'WP', active: true },
            { id: '%2', key: '', active: false },
          ],
        },
      },
      [],
    );
    expect(tabs[1]).toMatchObject({ kind: 'pane', paneId: '%2', label: '칸 2' });
  });

  it('선택 탭: 지금 창이 칸 탭 창이면 active 칸, 아니면 창 탭', () => {
    const panesByWindow = {
      0: [
        { id: '%1', key: 'WP', active: true },
        { id: '%2', key: 'WD', active: false },
      ],
    };
    const tabs = screenTabs({ windows, panesByWindow }, []);
    expect(selectedScreenTab(tabs, { windows, panesByWindow })).toMatchObject({ kind: 'pane', paneId: '%1' });
    const w1 = [win(0, 'work'), win(1, 'events', true)];
    const tabs1 = screenTabs({ windows: w1, panesByWindow }, []);
    expect(selectedScreenTab(tabs1, { windows: w1, panesByWindow })).toEqual({ kind: 'window', windowIndex: 1, label: '알림' });
  });

  it('active 칸이 없으면 그 창 첫 칸 탭을 고른다', () => {
    const panesByWindow = { 0: [{ id: '%1', key: 'WP', active: false }] };
    const tabs = screenTabs({ windows, panesByWindow }, []);
    expect(selectedScreenTab(tabs, { windows, panesByWindow })).toMatchObject({ kind: 'pane', paneId: '%1' });
  });
});

describe('workingPaneKeys', () => {
  it('이슈 키에서 프로젝트 키를 뽑고 중복을 뺀다', () => {
    expect(workingPaneKeys({ agentIssueKeys: ['WP-12', 'WD-3', 'WP-9'] })).toEqual(['WP', 'WD']);
    expect(workingPaneKeys(undefined)).toEqual([]);
  });

  it('칸별 목록이 비면(옛 서버) agentIssueKey 하나로 고른다', () => {
    expect(workingPaneKeys({ agentIssueKey: 'WP-12', agentIssueKeys: [] })).toEqual(['WP']);
    expect(workingPaneKeys({ agentIssueKey: 'WP-12' })).toEqual(['WP']);
  });
});

describe('nextAutoPick — 자동 칸 고르기 한 걸음 (WP-2827 리뷰 후속)', () => {
  const pane = (id: string, key: string, active: boolean) => ({ id, key, active });
  const two = [pane('%1', 'WD', true), pane('%2', 'WP', false)];

  it('일하는 칸이 있으면 그 칸을 고르고 끝낸다', () => {
    expect(nextAutoPick(AUTO_PICK_START, two, ['WP'], false)).toEqual({ next: AUTO_PICK_DONE, paneId: '%2' });
  });

  it('일하는 칸이 없으면 첫 칸을 골라 두고(fallback), 같은 목록에는 다시 보내지 않는다', () => {
    const first = nextAutoPick(AUTO_PICK_START, two, [], false);
    expect(first).toEqual({ next: { step: 'fallback', id: '%1', seen: true }, paneId: '%1' });
    expect(nextAutoPick(first.next, two, [], false)).toEqual({ next: first.next, paneId: null });
  });

  it('fallback 에서 일하는 칸이 처음 생기면 한 번 다시 고른다', () => {
    expect(nextAutoPick({ step: 'fallback', id: '%1', seen: true }, two, ['WP'], false)).toEqual({ next: AUTO_PICK_DONE, paneId: '%2' });
  });

  it('fallback 에서 입력을 켰으면 다시 고르지 않고 끝낸다', () => {
    expect(nextAutoPick({ step: 'fallback', id: '%1', seen: true }, two, ['WP'], true)).toEqual({ next: AUTO_PICK_DONE, paneId: null });
  });

  it('골라 둔 칸이 active 인 것을 본 뒤 다른 칸이 active 면 끝내고, 보기 전의 옛 active 에는 끝내지 않는다', () => {
    const moved = [pane('%1', 'WD', false), pane('%2', 'WP', true)];
    expect(nextAutoPick({ step: 'fallback', id: '%1', seen: true }, moved, [], false)).toEqual({ next: AUTO_PICK_DONE, paneId: null });
    expect(nextAutoPick({ step: 'fallback', id: '%1', seen: false }, moved, [], false)).toEqual({ next: { step: 'fallback', id: '%1', seen: false }, paneId: null });
  });

  it('끝났거나 칸 탭 창이 아니면(키 없는 칸뿐·목록 없음) 아무것도 하지 않는다', () => {
    expect(nextAutoPick(AUTO_PICK_DONE, two, ['WP'], false)).toEqual({ next: AUTO_PICK_DONE, paneId: null });
    expect(nextAutoPick(AUTO_PICK_START, [pane('%9', '', true)], [], false)).toEqual({ next: AUTO_PICK_START, paneId: null });
    expect(nextAutoPick(AUTO_PICK_START, undefined, [], false)).toEqual({ next: AUTO_PICK_START, paneId: null });
  });
});
