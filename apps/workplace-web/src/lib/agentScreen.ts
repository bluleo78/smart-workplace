// 작업 화면 보기(WP-1277) — Works 의 작업 화면 WebSocket 제어 프레임 읽기·상태 전이·창 이름·글자 크기 같은 순수 판정.
// 바이너리 프레임은 터미널 바이트라 여기서 다루지 않는다(xterm 이 그대로 그린다).

import { currentIssueKeys, isConnectionWatchStatus, isPodUp } from './agentRuntimeStatus';

/** 화면 연결이 끊겼을 때의 기본 이유 — runner 가 이유를 주지 않을 때와 소켓이 닫힐 때 같은 문구를 쓴다. */
const SCREEN_DISCONNECTED_REASON = '작업 화면 연결이 끊겼습니다';

/** AI tmux 창 한 개 — runner 가 agent-screen windows 로 읽어 보낸다. */
export interface AgentScreenWindow {
  index: number;
  name: string;
  width: number;
  height: number;
  active: boolean;
}

/** 한 창 안의 tmux 칸(pane) — runner 가 panes 프레임으로 보낸다. key 는 칸에 붙은 @gw_key(프로젝트 키), 없으면 빈 문자열. */
export interface AgentScreenPane {
  /** tmux 칸 id (예: %3) */
  id: string;
  key: string;
  active: boolean;
}

/** 화면 연결 상태 — connecting: 세션·소켓을 여는 중, attached: AI 화면에 붙음, ended: 끝남(reason 이 이유). */
export interface AgentScreenState {
  phase: 'connecting' | 'attached' | 'ended';
  /** 입력 허용 — runner 가 실제로 다시 붙은 뒤의 값(서버가 확인한 것만). */
  input: boolean;
  /** 이 실행 환경이 입력을 허용하는지(runner 차트 screen.allowInput) — 아니면 「입력 허용」 단추를 숨긴다. */
  inputAllowed: boolean;
  windows: AgentScreenWindow[];
  /**
   * 창 index → 그 창에서 마지막으로 받은 칸 목록. panes 프레임은 보는 창의 칸만 주므로
   * 창을 옮길 때마다 그 창 몫을 기억해 두어 다른 창의 칸 탭도 만들 수 있게 한다.
   */
  panesByWindow: Record<number, AgentScreenPane[]>;
  /**
   * 이 연결에서 창 번호(window)가 실린 panes 프레임을 한 번이라도 받았는가 — 받았으면 runner 가 pane 프레임의 window 를 알아듣는다
   * (창을 먼저 옮기고 칸을 확대). 못 받았으면 옛 runner 라 window·pane 을 따로 순서 맞춰 보내야 한다. 연결마다 false 에서 시작한다.
   */
  paneWindowKnown: boolean;
  reason: string | null;
  /** 잠깐 보이는 오류(예: 다른 관리자가 입력 중) — 연결은 유지. */
  notice: string | null;
}

export const INITIAL_SCREEN_STATE: AgentScreenState = { phase: 'connecting', input: false, inputAllowed: false, windows: [], panesByWindow: {}, paneWindowKnown: false, reason: null, notice: null };

/** 서버가 보내는 텍스트 프레임. 모르는 type 은 null. */
export type AgentScreenFrame =
  | { type: 'status'; state: 'attached' | 'ended'; reason?: string }
  | { type: 'windows'; items: AgentScreenWindow[] }
  // window: 이 칸 목록이 속한 창 index — 옛 runner 는 보내지 않는다(없으면 지금 창의 것으로 본다)
  | { type: 'panes'; window?: number; items: AgentScreenPane[] }
  | { type: 'input'; enabled: boolean; allowed: boolean }
  | { type: 'error'; message: string };

/**
 * 작업 화면을 열 수 있는 상태 — 작업 공간이 떠 있을 때(실행 중·쉴 때 적용 대기)만. 서버도 같은 기준으로 409 를 낸다.
 * 접속 감시의 두 상태(다시 띄우는 중·접속 실패, WP-3034)는 관찰 단계(phase)가 RUNNING 일 때만 연다 — 서버 AgentScreenService.isRunning 은
 * 접속 판정을 빼고 상태를 다시 계산해 RUNNING·APPLY_PENDING 만 허용하므로, 다시 띄운 새 Pod 가 아직 STARTING 이면 409 다.
 *
 * @param phase runner 가 본 Pod 단계(observed.phase, 없으면 null)
 */
export function canViewScreen(status: string, phase: string | null): boolean {
  return isPodUp(status) && (!isConnectionWatchStatus(status) || phase === 'RUNNING');
}

/** 텍스트 프레임 한 개를 읽는다 — 모양이 틀리면 null(무시). */
export function parseScreenFrame(text: string): AgentScreenFrame | null {
  let o: unknown;
  try {
    o = JSON.parse(text);
  } catch {
    return null;
  }
  if (!o || typeof o !== 'object') return null;
  const f = o as Record<string, unknown>;
  if (f.type === 'status' && (f.state === 'attached' || f.state === 'ended')) {
    return { type: 'status', state: f.state, ...(typeof f.reason === 'string' ? { reason: f.reason } : {}) };
  }
  if (f.type === 'windows' && Array.isArray(f.items)) {
    const items = f.items.filter(
      (w): w is AgentScreenWindow =>
        !!w && Number.isInteger(w.index) && typeof w.name === 'string' && Number.isInteger(w.width) && Number.isInteger(w.height) && typeof w.active === 'boolean',
    );
    return { type: 'windows', items };
  }
  // 칸 목록 — 옛 이미지는 이 프레임을 보내지 않는다. id 는 tmux 칸 id(%숫자) 모양만 받는다
  if (f.type === 'panes' && Array.isArray(f.items)) {
    const items = f.items
      .filter((p): p is AgentScreenPane => !!p && typeof p.id === 'string' && /^%\d+$/.test(p.id) && typeof p.key === 'string' && typeof p.active === 'boolean')
      .map((p) => ({ id: p.id, key: p.key, active: p.active }));
    // 창 번호는 0 이상 정수일 때만 싣는다 — 그 밖의 값(음수·문자열·소수)은 없는 것으로 본다
    const window = Number.isInteger(f.window) && (f.window as number) >= 0 ? (f.window as number) : undefined;
    return { type: 'panes', ...(window !== undefined ? { window } : {}), items };
  }
  // allowed 가 없으면(옛 runner) 허용하지 않은 것으로 본다
  if (f.type === 'input' && typeof f.enabled === 'boolean') return { type: 'input', enabled: f.enabled, allowed: f.allowed === true };
  if (f.type === 'error' && typeof f.message === 'string') return { type: 'error', message: f.message };
  return null;
}

/**
 * 창 index 의 칸 기억을 items 로 바꾼다. (2) 칸 id 는 한 창에만 있다 — 같은 id 를 가진 다른 창의 기억은 잘못 들어온 것이라 버린다(중복 탭 방지).
 */
function putWindowPanes(panesByWindow: Record<number, AgentScreenPane[]>, index: number, items: AgentScreenPane[]): Record<number, AgentScreenPane[]> {
  const ids = new Set(items.map((p) => p.id));
  const others = Object.entries(panesByWindow).filter(([i, panes]) => Number(i) !== index && !panes.some((p) => ids.has(p.id)));
  return { ...Object.fromEntries(others), [index]: items };
}

/** 프레임 → 다음 상태. 끝난 뒤에 온 프레임은 무시한다. */
export function reduceScreen(state: AgentScreenState, frame: AgentScreenFrame): AgentScreenState {
  if (state.phase === 'ended') return state;
  switch (frame.type) {
    case 'status':
      return frame.state === 'attached'
        ? { ...state, phase: 'attached', reason: null }
        : { ...state, phase: 'ended', input: false, reason: frame.reason ?? SCREEN_DISCONNECTED_REASON };
    case 'windows': {
      // 사라진 창의 칸 기억은 버린다 — 같은 index 가 새 창에 재사용돼도 옛 칸이 남지 않게
      const alive = new Set(frame.items.map((w) => w.index));
      const panesByWindow = Object.fromEntries(Object.entries(state.panesByWindow).filter(([index]) => alive.has(Number(index))));
      return { ...state, windows: frame.items, panesByWindow };
    }
    case 'panes': {
      // 창 번호가 실려 있으면 그 창의 칸 목록이다 — 지금 창과 달라도, 지금 창을 몰라도 그 창에 둔다.
      // runner 가 창마다 칸을 따로 읽어 보내 경합으로 섞이지 않으니 추측 규칙 (1)(키 없는 칸 목록 무시)은 쓰지 않고 목록을 그대로 따른다.
      if (frame.window !== undefined) return { ...state, paneWindowKnown: true, panesByWindow: putWindowPanes(state.panesByWindow, frame.window, frame.items) };
      // 옛 runner 호환 — 창 번호가 없으면 보는 창(지금 창)의 칸 목록이다. 지금 창을 모르면 어느 창 것인지 알 수 없어 무시
      const current = activeScreenWindow(state.windows);
      if (!current) return state;
      // runner 는 windows·panes 를 동시에 읽어, 창 바꾸기와 겹치면 옛 창 표시 뒤에 새 창의 칸이 올 수 있다.
      // 옛 runner 호환 (1) 키 있는 칸을 기억한 창에 키 없는 칸만 오면 알림 창 칸이 섞인 것으로 보고 기억을 지킨다.
      const prev = state.panesByWindow[current.index];
      if (isPaneTabWindow(prev) && !isPaneTabWindow(frame.items)) return state;
      return { ...state, panesByWindow: putWindowPanes(state.panesByWindow, current.index, frame.items) };
    }
    case 'input':
      return { ...state, input: frame.enabled, inputAllowed: frame.allowed, notice: null };
    case 'error':
      return { ...state, notice: frame.message };
  }
}

/** 소켓이 서버 프레임 없이 닫혔을 때 — 이미 끝났으면 그 이유를 둔다. */
export function screenSocketClosed(state: AgentScreenState): AgentScreenState {
  return state.phase === 'ended' ? state : { ...state, phase: 'ended', input: false, reason: SCREEN_DISCONNECTED_REASON };
}

/** 창 탭 이름 — 알림 감시 창(events)은 「알림」, 작업 창(work)은 「작업」, 그 밖은 tmux 창 이름(프로젝트 키) 그대로. */
export function screenWindowLabel(name: string): string {
  if (name === 'events') return '알림';
  if (name === 'work') return '작업';
  return name;
}

/** 지금 보는 창 — active 가 없으면 첫 창. */
export function activeScreenWindow(windows: AgentScreenWindow[]): AgentScreenWindow | null {
  return windows.find((w) => w.active) ?? windows[0] ?? null;
}

/** 탭 한 개 — pane: 칸 하나(칸 탭 창), window: 창 하나(칸 목록이 없거나 키 있는 칸이 없는 창). */
export type ScreenTab =
  | { kind: 'pane'; windowIndex: number; paneId: string; label: string; working: boolean }
  | { kind: 'window'; windowIndex: number; label: string };

/** 칸 탭 창인가 — 기억된 칸 중 key 가 있는 것이 하나라도 있어야 한다(키 없는 칸뿐이면 창 탭으로 둔다). */
function isPaneTabWindow(panes: AgentScreenPane[] | undefined): panes is AgentScreenPane[] {
  return !!panes && panes.some((p) => p.key !== '');
}

/**
 * 자동 칸 고르기 단계(연결마다 처음부터) — none: 아직 안 함 · fallback: 일하는 칸이 없어 첫 칸(id)만 골라 둠
 * (seen = 서버가 그 칸을 active 로 알려 왔는지) · done: 끝(일하는 칸을 골랐거나, 관리자가 탭을 눌렀거나, 입력을 켰거나, 다른 칸으로 옮겨 갔다).
 */
export type AutoPickStep = { step: 'none' } | { step: 'fallback'; id: string; seen: boolean } | { step: 'done' };
export const AUTO_PICK_START: AutoPickStep = { step: 'none' };
export const AUTO_PICK_DONE: AutoPickStep = { step: 'done' };

/**
 * 지금 창의 칸 목록을 받을 때 자동 칸 고르기 한 걸음 — 다음 단계와 보낼 칸 id(없으면 null).
 * 일하는 칸이 있으면 그 칸을 고르고 끝, 없으면 처음 한 번 첫 칸을 골라 둔다(fallback). fallback 에서는 일하는 칸이 처음 생길 때 한 번 다시 고른다.
 * 다만 fallback 중 입력을 켰거나(치는 키가 다른 칸으로 가지 않게), 골라 둔 첫 칸이 active 인 것을 본 뒤 다른 칸이 active 가 되면(입력 중 tmux 키 등) 다시 고르지 않고 끝낸다.
 * 첫 칸을 보낸 직후 아직 옛 active 를 알려 오는 목록에는 끝내지 않는다 — seen 뒤에 옮겨 갔을 때만.
 */
export function nextAutoPick(
  prev: AutoPickStep,
  panes: AgentScreenPane[] | undefined,
  workingKeys: readonly string[],
  input: boolean,
): { next: AutoPickStep; paneId: string | null } {
  if (prev.step === 'done' || !isPaneTabWindow(panes)) return { next: prev, paneId: null };
  let next = prev;
  if (prev.step === 'fallback') {
    const active = panes.find((p) => p.active);
    const seen = prev.seen || active?.id === prev.id;
    if (input || (seen && active && active.id !== prev.id)) return { next: AUTO_PICK_DONE, paneId: null };
    next = { ...prev, seen };
  }
  const working = workingKeys.map((k) => panes.find((p) => p.key === k)).find((p) => p);
  if (working) return { next: AUTO_PICK_DONE, paneId: working.id };
  if (prev.step === 'none') return { next: { step: 'fallback', id: panes[0].id, seen: panes[0].active }, paneId: panes[0].id };
  return { next, paneId: null };
}

/**
 * 화면 위쪽 탭 목록 — 창 순서대로.
 * 칸 탭 창은 칸마다 탭(이름 = key, 키 없는 칸은 「칸 n」, n 은 그 창 안 1부터 위치)을 만들고,
 * 일하는 칸(workingKeys 에 key 가 있음)을 먼저 둔다(안정 정렬 — 나머지 순서는 그대로).
 */
export function screenTabs(state: Pick<AgentScreenState, 'windows' | 'panesByWindow'>, workingKeys: readonly string[]): ScreenTab[] {
  const tabs: ScreenTab[] = [];
  for (const w of state.windows) {
    const panes = state.panesByWindow[w.index];
    if (!isPaneTabWindow(panes)) {
      tabs.push({ kind: 'window', windowIndex: w.index, label: screenWindowLabel(w.name) });
      continue;
    }
    const paneTabs = panes.map((p, i) => ({
      kind: 'pane' as const,
      windowIndex: w.index,
      paneId: p.id,
      label: p.key !== '' ? p.key : `칸 ${i + 1}`,
      working: workingKeys.includes(p.key), // workingKeys 에는 빈 키가 없다
    }));
    // Array.prototype.sort 는 안정 정렬이라 같은 쪽끼리 원래 순서가 유지된다
    paneTabs.sort((a, b) => Number(b.working) - Number(a.working));
    tabs.push(...paneTabs);
  }
  return tabs;
}

/**
 * 지금 선택된 탭 — 지금 창이 칸 탭 창이면 그 창의 active 칸(없으면 첫 칸), 아니면 지금 창의 창 탭.
 * 지금 창이 없거나 맞는 탭이 없으면 null.
 */
export function selectedScreenTab(tabs: ScreenTab[], state: Pick<AgentScreenState, 'windows' | 'panesByWindow'>): ScreenTab | null {
  const current = activeScreenWindow(state.windows);
  if (!current) return null;
  const inWindow = tabs.filter((t) => t.windowIndex === current.index);
  const panes = inWindow.filter((t): t is Extract<ScreenTab, { kind: 'pane' }> => t.kind === 'pane');
  if (panes.length === 0) return inWindow.find((t) => t.kind === 'window') ?? null;
  const activeId = state.panesByWindow[current.index]?.find((p) => p.active)?.id;
  return panes.find((t) => t.paneId === activeId) ?? panes[0];
}

/** 일하는 칸의 key 목록 — 진행 중 이슈 키(WP-12)의 마지막 `-` 앞부분(프로젝트 키), 중복 제외. */
export function workingPaneKeys(observed: { agentIssueKey?: string | null; agentIssueKeys?: string[] | null } | null | undefined): string[] {
  const keys = new Set<string>();
  // 이슈 표기와 같은 규칙 — 칸별 목록이 비면(옛 서버 응답) agentIssueKey 하나를 쓴다
  for (const k of currentIssueKeys(observed ?? {})) {
    const dash = k.lastIndexOf('-');
    if (dash > 0) keys.add(k.slice(0, dash));
  }
  return [...keys];
}
