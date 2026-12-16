// 작업 화면 보기(WP-1277) — Works 가 SSE 로 「화면 열기」(agent-runtime.screen)를 알리면 runner 가 Works 쪽으로 화면 전용 WebSocket 을 열고,
// AI Pod 에 exec 로 이미지의 agent-screen 을 붙여 바이트를 잇는다. 실행 환경으로 들어오는 포트를 열지 않는다(runner 가 바깥으로만 연다).
// 프레임: 바이너리 = 터미널 바이트(Pod→Works 는 출력, Works→Pod 는 입력), 텍스트 = JSON 제어(계약 문서 agent-runner-api.md 「작업 화면」).
// 칸(pane) 프레임: 서버→브라우저 {type:'panes',window?:N,items:[{id,key,active}]}(agent-screen panes — 옛 이미지는 안 보냄. window 는 같은 회차 windows 의 보는 창 번호 —
// 칸 목록이 어느 창의 것인지 웹이 경합을 추측하지 않고 알게 한다, WP-2838), 브라우저→서버 {type:'pane',id:'%N',window?:N}(칸 확대 — window 가 지금 창과 다르면 창을 먼저 고른 뒤 확대).
// 창·칸 고르기는 붙는 중(다시 붙기 — 입력 허용 전환 등)에는 아직 없는 보기 세션에 걸지 않고 기억만 해 두었다가 붙은 뒤 건다(창 select 먼저, 끝나면 칸 pane).
// 보기 전용은 agent-screen 이 tmux read-only 로 붙고, 이쪽도 입력 바이트를 버린다(Works 가 막는 것과 함께 세 겹).
import { Writable, PassThrough, type Readable } from 'node:stream';
import type { Logger } from './works/events.js';

/** SSE agent-runtime.screen 의 data. */
export interface ScreenRequest {
  sessionId: string;
  agentUserId: number;
}

/** Works 쪽 화면 소켓 — ws 를 감싸 테스트에서 바꿔 끼운다. */
export interface ScreenSocket {
  send(data: Buffer | string): void;
  close(code: number, reason: string): void;
  onMessage(cb: (data: Buffer, isBinary: boolean) => void): void;
  onClose(cb: () => void): void;
}

/** Pod exec 한 번 — 끝나면 onExit(정상 0, 아니면 이유 한 줄). close 는 exec 를 끊는다(agent-screen 이 HUP 을 받아 보기 세션을 지운다). */
export interface ExecHandle {
  close(): void;
}
export interface PodExec {
  run(opts: {
    pod: string;
    command: string[];
    /** exec 할 컨테이너 — 없으면 agent. */
    container?: string;
    stdin: Readable | null;
    stdout: Writable;
    tty: boolean;
    onExit: (error: string | null, gotStatus: boolean) => void;
  }): Promise<ExecHandle>;
}

/**
 * Pod 에서 짧은 명령을 한 번 돌려 stdout 을 받는다(WP-2361 노드 디스크 측정용 df·du).
 * 명령 실패·0 아닌 종료·시간 초과(기본 10초)면 던진다.
 */
export interface PodCommand {
  capture(pod: string, container: string, command: string[], timeoutMs?: number): Promise<string>;
}

export interface ScreenDeps {
  /** Works 화면 소켓 열기 — 실패하면 던진다. */
  connect(sessionId: string): Promise<ScreenSocket>;
  exec: PodExec;
  /** 그 AI 의 Pod 가 내 위치에서 떠 있으면 Pod 이름, 아니면 null. */
  findAgentPod(agentUserId: number): Promise<string | null>;
  log: Logger;
  /** 이 실행 환경이 작업 화면 입력을 허용하는지(차트 screen.allowInput) — 아니면 입력 요청을 거절하고 늘 read-only 로 붙는다. */
  allowInput: boolean;
  /** 창 목록을 다시 보내는 주기(ms) — 창이 생기고 없어지는 것을 따라간다. */
  windowsIntervalMs?: number;
  /** 창·칸 고르기 exec 한 단계의 제한 시간(ms) — 넘으면 그 exec 를 닫고 다음 단계로 넘어간다(테스트가 줄인다). */
  controlStepTimeoutMs?: number;
  /** 창·칸 목록 조회 한 회차의 제한 시간(ms) — 넘으면 열린 exec 를 닫는다. windows 가 시간 초과면 그 회차 프레임을 보내지 않고, panes 만이면 panes 프레임만 뺀다(테스트가 줄인다, WP-2843). */
  listStepTimeoutMs?: number;
}

/** 이미지의 agent-screen 경로(계약 문서 「작업 화면」). */
export const AGENT_SCREEN = '/opt/genia/bin/agent-screen';
const SESSION_ID = /^[A-Za-z0-9-]{1,64}$/;
/** 한 runner 가 동시에 이어 주는 화면 수 — 관리자 실수·버그로 exec 가 쌓이지 않게. */
export const MAX_SCREENS = 10;
const WINDOWS_INTERVAL_MS = 15_000;
/**
 * 창·칸 고르기 한 단계 제한 시간 — 단계를 시작한 때부터 잰다(exec 열기가 멈춘 것도 잡게). agent-screen select·pane 은 스스로 준비 표시 3초·잠금 5초 안에 끝나므로
 * exec 열기 몇 초를 더해도 넉넉하다 — 이 시간이 지났다는 것은 거의 늘 원격 명령은 끝났는데 스트림이 닫히지 않은 경우다(그래서 다음 단계와 잠금을 다투지 않는다).
 * 끝나지 않는 exec 하나가 뒤 고르기를 모두 막지 않게 하는 마지막 안전망이다(WP-2831 리뷰 후속).
 */
const CONTROL_STEP_TIMEOUT_MS = 30_000;
/**
 * 창·칸 목록 조회 한 회차 제한 시간 — tmux 목록만 읽어 보통 1초 안에 끝난다. 조회도 고르기 줄에 서므로(WP-2838) 끝나지 않는 조회가
 * 사용자가 고른 창·칸을 고르기 제한 시간(30초)만큼 붙잡지 않게 따로 짧게 두고, 목록 새로 고침 주기(15초)보다 짧게 한다(WP-2843).
 * 이 시간은 조회 차례가 온 때(앞 고르기가 끝나 조회 단계를 시작한 때)부터 잰다 — 고르기 줄에서 앞 고르기(각 30초까지)를 기다리는 시간은
 * 따로라, 그동안은 조회가 끝나지 않아 다음 새로 고침 주기를 건너뛸 수 있다. 시간 초과는 exec 연결만 닫는다 — Pod 안의 agent-screen 은 스스로 끝날 때까지 남는다.
 */
const LIST_STEP_TIMEOUT_MS = 10_000;

/** 창 한 개 — agent-screen windows 의 한 줄. */
export interface ScreenWindow {
  index: number;
  name: string;
  width: number;
  height: number;
  active: boolean;
}

/** agent-screen windows 출력(번호·이름·폭·높이·보는 창, 탭 구분)을 읽는다. 모양이 틀린 줄은 버린다. */
export function parseWindows(out: string): ScreenWindow[] {
  return out
    .split('\n')
    .map((l) => l.split('\t'))
    .filter((c) => c.length === 5 && /^\d+$/.test(c[0]) && /^\d+$/.test(c[2]) && /^\d+$/.test(c[3]))
    .map(([i, name, w, h, a]) => ({ index: Number(i), name, width: Number(w), height: Number(h), active: a === '1' }));
}

/**
 * 칸 한 개 — agent-screen panes 의 한 줄(칸 id·칸 이름표(key, 없으면 빈 문자열)·확대해 보는 칸). 칸은 창의 것이라 panes 프레임이
 * 같은 회차 windows 의 보는 창 번호(window)를 함께 싣는다(WP-2838) — 웹이 지금 보이는 칸 목록이 어느 창의 것인지 추측하지 않게.
 */
export interface ScreenPane {
  id: string;
  key: string;
  active: boolean;
}

/** agent-screen panes 출력(칸 id `%N`·이름표·보는 칸 1|0, 탭 구분)을 읽는다. 모양이 틀린 줄은 버린다. */
export function parsePanes(out: string): ScreenPane[] {
  return out
    .split('\n')
    .map((l) => l.split('\t'))
    .filter((c) => c.length === 3 && /^%\d+$/.test(c[0]))
    .map(([id, key, a]) => ({ id, key, active: a === '1' }));
}

/** 창 번호 값 — 0 이상 정수면 그 수, 아니면 null(브라우저가 보낸 window·index 검사). */
export function windowIndex(v: unknown): number | null {
  return Number.isInteger(v) && (v as number) >= 0 ? (v as number) : null;
}

/** exec 오류를 관리자에게 보일 한 줄로 — 옛 차트(pods/exec 권한 없음)는 고칠 방법까지. */
export function execFailureReason(message: string): string {
  if (/\b403\b|forbidden/i.test(message)) return '실행 환경 runner 에 작업 화면 권한(pods/exec)이 없습니다 — runner 차트를 업그레이드하세요';
  if (/exit code 3|작업 화면이 아직 없습니다/.test(message)) return 'AI의 작업 화면이 아직 준비되지 않았습니다';
  return '작업 화면 연결이 끊겼습니다';
}

/** 열린 화면 수 — MAX_SCREENS 를 넘으면 새 요청을 받지 않는다. */
let openScreens = 0;
export function openScreenCount(): number {
  return openScreens;
}

/**
 * 화면 하나를 잇는다. Works 소켓이 닫히거나 exec 가 끝나면 둘 다 닫는다. 던지지 않는다(실패는 소켓 status 로 알리고 로그에 남긴다).
 */
export async function openScreen(deps: ScreenDeps, req: ScreenRequest): Promise<void> {
  if (!SESSION_ID.test(req.sessionId) || !Number.isInteger(req.agentUserId)) {
    deps.log.warn('작업 화면 요청 모양이 틀려 무시합니다');
    return;
  }
  if (openScreens >= MAX_SCREENS) {
    deps.log.warn('작업 화면이 너무 많이 열려 있어 새 요청을 받지 않습니다', { max: MAX_SCREENS });
    return;
  }
  openScreens++;
  let socket: ScreenSocket;
  try {
    socket = await deps.connect(req.sessionId);
  } catch (e) {
    openScreens--;
    deps.log.warn('작업 화면 소켓을 열지 못했습니다', { sessionId: req.sessionId, error: e instanceof Error ? e.message : String(e) });
    return;
  }
  const status = (state: 'attached' | 'ended', reason?: string) =>
    socket.send(JSON.stringify({ type: 'status', state, ...(reason ? { reason } : {}) }));

  // 지금 붙은 exec 와 그 상태 — 입력 허용을 바꾸면 끊고 다시 붙는다(tmux read-only 는 붙을 때 정해진다).
  let handle: ExecHandle | null = null;
  let input = false;
  // 마지막으로 고른 창 번호 — 붙는 중 고른 것은 기억만 하고 붙은 뒤 select 로 건다(attach --window 로 넘긴 값과 다르면).
  let window: number | null = null;
  // 마지막으로 고른 칸 id(검사를 통과한 것) — 다시 붙으면 새 보기 세션이 만들어지고 agent-screen attach 는 붙은 보기가 없을 때
  // 남은 확대를 안전망으로 풀기 때문에, 입력 허용 전환 같은 다시 붙기 뒤에는 이 칸을 다시 확대해야 한다. 창을 바꾸면 비운다(칸은 창의 것).
  let pane: string | null = null;
  let closed = false;
  let timer: ReturnType<typeof setInterval> | null = null;
  // 붙을 때마다 올린다 — 입력 허용을 바꾸려고 끊은 옛 exec 의 onExit(늦게 올 수 있다)가 새 화면을 닫지 않게,
  // 늦게 끝난 옛 attach 가 붙인 exec 를 바로 닫게. 보기 세션 이름(gw-view-<세션>-<회차>)에도 쓴다 — 옛 exec 의 정리(보기 세션 지우기)가
  // 새로 붙은 보기 세션을 지우지 않게 회차마다 다른 세션에 붙는다.
  let generation = 0;
  let view = `${req.sessionId}-0`;
  // 이번 세대의 끊개 — 다시 붙거나(attach) 닫히면(finish) 끊는다. 창·칸 고르기 단계(runControl)는 넣은 때의 끊개를 잡아,
  // 끊기면 줄에서 기다리던 단계는 건너뛰고 도는 단계는 exec 를 닫고 끝낸다(뒤처리 없이) — 새 세대의 고르기가 지워지는 보기 세션의 단계를 기다리지 않게.
  // finish 가 Pod 조회 중에도 불릴 수 있어 여기서 미리 둔다.
  let generationCtl = new AbortController();
  let stdin = new PassThrough();
  // tty 크기 — exec 가 rows·columns 가 있는 stdout 을 보고 'resize' 로 크기를 보낸다(client-node TerminalSizeQueue).
  // exec 마다 새 stdout 을 만든다 — Exec 가 stdout 에 단 'resize' 듣기가 옛 exec 에 남아 쌓이지 않게.
  const size = { rows: 30, columns: 100 };
  let term = newTerm();
  function newTerm() {
    return Object.assign(
      new Writable({
        write(chunk: Buffer, _enc, cb) {
          if (!closed) socket.send(chunk);
          cb();
        },
      }),
      { ...size },
    );
  }

  const finish = (reason?: string) => {
    if (closed) return;
    closed = true;
    if (timer) clearInterval(timer);
    generationCtl.abort();
    handle?.close();
    stdin.end();
    if (reason) status('ended', reason);
    socket.close(1000, 'ended');
    openScreens--;
  };
  // Pod 를 찾는 동안 Works 가 닫아도 놓치지 않게 바로 단다.
  socket.onClose(() => finish());

  // WP-2409: 조회가 던진 것(60초 제한 시간 등)을 「Pod 없음(null)」과 구별한다 — 작업 공간이 살아 있는데
  // 「떠 있지 않습니다」로 단정하지 않게, 경고 로그를 남기고 다른 안내로 끝낸다. 오류 메시지만 남긴다(키·토큰 원문 없음).
  let lookupFailed = false;
  const pod = await deps.findAgentPod(req.agentUserId).catch((e: unknown) => {
    lookupFailed = true;
    deps.log.warn('작업 화면용 Pod 조회 실패', { agentUserId: req.agentUserId, error: e instanceof Error ? e.message : String(e) });
    return null;
  });
  if (closed) return;
  if (lookupFailed) {
    finish('AI 작업 공간 상태를 확인하지 못했습니다 — 잠시 뒤 다시 열어 주세요');
    return;
  }
  if (!pod) {
    finish('AI 작업 공간이 떠 있지 않습니다');
    return;
  }

  // 창·칸 목록 — 조회가 겹치지 않게 하나씩 돌리고(느린 Pod 에 exec 가 쌓이지 않게), 바뀐 때만 보낸다(창·칸 고르기·다시 붙기 뒤에는 꼭 보낸다).
  let windowsBusy = false;
  let windowsAgain = false;
  let lastWindows = '';
  let lastPanes = '';
  // 시간 초과로 보내지 못한 force 회차를 다음 회차가 이어받는다(WP-2838 리뷰 후속).
  let forceNext = false;
  // 한 회차 조회 결과로 windows·panes 프레임을 보낸다(바뀐 때만, force 면 늘).
  const sendLists = (out: string, panesOut: string, force: boolean): void => {
    const windows = parseWindows(out);
    const frame = JSON.stringify({ type: 'windows', items: windows });
    if (!closed && (force || frame !== lastWindows)) {
      lastWindows = frame;
      socket.send(frame);
    }
    // 칸 목록 — panes 를 모르는 옛 이미지(빈 출력)·칸이 없는 때는 프레임을 보내지 않아 화면이 칸 고르기를 숨긴다.
    // 같은 회차 windows 의 보는 창 번호를 싣는다(보는 창이 없으면 키를 넣지 않는다). 비교도 이 번호를 포함한 프레임 문자열로 한다.
    const panes = parsePanes(panesOut);
    if (!closed && panes.length > 0) {
      const active = windows.find((w) => w.active);
      const paneFrame = JSON.stringify({ type: 'panes', ...(active ? { window: active.index } : {}), items: panes });
      if (force || paneFrame !== lastPanes) {
        lastPanes = paneFrame;
        socket.send(paneFrame);
      }
    }
  };
  const sendWindows = async (force = false): Promise<void> => {
    if (windowsBusy) {
      // 도는 중에 창 고르기 등으로 꼭 보내야 하면 끝난 뒤 한 번 더 돈다.
      windowsAgain ||= force;
      return;
    }
    windowsBusy = true;
    // 같은 busy 잠금 안에서 창·칸을 조회한다. 조회는 고르기 줄(controlChain)에서 차례를 기다린 뒤 돈다 — 도는 select·pane 이 끝난 뒤의 상태를 읽어,
    // windows 의 보는 창 번호가 같은 회차 panes 의 창과 어긋나지 않게(WP-2838).
    const v = view;
    const lists = await runList(v);
    windowsBusy = false;
    // 기다리는 사이 다시 붙어 보기 세션이 바뀌었으면(옛 세션은 지워졌다) 이 결과는 버린다 — 붙은 뒤 반영이 목록을 다시 보낸다(busy 였다면 windowsAgain).
    // windows 조회가 시간 초과·끊김으로 끝난 회차(null)는 보내지 않는다 — 그때까지 모은(대개 빈) 출력을 보내면 windows [] 가 웹의 탭을 모두 지운다(WP-2838 리뷰 후속).
    // 꼭 보내야 하는 회차(force — 고르기 직후)였으면 그 force 를 다음 회차로 넘긴다 — 바뀐 때만 보내는 주기 조회가 같은 목록을 건너뛰어
    // 고른 뒤 확인이 안 가지 않게. 바로 다시 돌리지 않는다(멈춘 Pod 에 조회를 잇달아 쌓지 않게).
    // panes 만 못 읽었으면(null) 끝난 windows 만 보내고(빈 칸 목록은 프레임을 보내지 않는다), 칸 프레임의 force 는 다음 회차로 넘긴다.
    if (v === view) {
      const f = force || forceNext;
      if (lists) sendLists(lists[0], lists[1] ?? '', f);
      forceNext = f && (!lists || lists[1] == null);
    }
    if (windowsAgain && !closed) {
      windowsAgain = false;
      return sendWindows(true);
    }
  };

  // 창·칸 고르기(select·pane)와 창·칸 목록 조회 exec 를 한 줄(controlChain)로 세운다 — 따로 띄우면 두 agent-screen 이 준비 표시를 기다린 뒤 잠금을 순서 없이 다퉈,
  // 앞서 고른 것이 나중에 걸릴 수 있다(붙은 직후 미뤄 둔 select 가 도는 사이 새로 고른 창 등). 앞 단계가 끝나야 다음 단계를 띄워 고른 순서대로 걸리게 한다.
  // 목록 조회도 같은 줄에 서서 도는 select·pane 이 끝난 뒤의 상태를 읽는다 — windows 의 보는 창 번호가 같은 회차 panes 의 창과 어긋나지 않게(WP-2838,
  // 보기 세션은 grouped 세션이라 현재 창이 우리 select 로만 바뀐다).
  // 한 단계는 명령 여럿을 함께 띄우고(목록 조회는 windows·panes) 모두 끝나면 끝난다. exec 를 띄우지 못해도(던짐) 그 명령은 끝난 것으로 보고 줄을 이어 간다.
  // 단계마다 제한 시간을 둔다(단계를 시작한 때부터) — 끝나지 않는 exec(스트림이 닫히지 않음) 하나가 그 화면의 뒤 단계를 모두 막지 않게, 시간이 지나면 열린 exec 를 닫고
  // 그때까지 모은 출력으로 끝낸다. 단계는 줄에 넣은 때의 세대 끊개(generationCtl)를 잡는다 — 다시 붙기 전 옛 보기 세션 앞으로 쌓인 단계는 다시 붙은 뒤 띄우지 않고,
  // 도는 단계는 exec 를 닫고 끝낸다(지워지는 보기 세션에 exec 를 쌓지 않고, 새 세대의 단계가 옛 단계를 기다리지 않게). 새 세대의 고르기는 attach 가 --window·--pane 과
  // 붙은 뒤 반영으로 다시 건다. 끝나면 after(명령별 출력, 끊김 여부, 명령별 끝남 여부)를 한 번 부른다 — 끊긴 단계의 출력은 빈 문자열이다(옛 보기 세션 것이라 쓰이지 않는다).
  // 명령별 끝남 여부는 시간 초과로 닫은 명령의 출력이 진짜 결과가 아님을 알린다(WP-2838 리뷰 후속 — 조회가 못 읽은 목록을 보내지 않게).
  let controlChain: Promise<void> = Promise.resolve();
  const runStep = (
    commands: string[][],
    label: string,
    timeoutMs: number,
    after: (outs: string[], aborted: boolean, exited: boolean[]) => void,
  ): void => {
    const { signal } = generationCtl;
    controlChain = controlChain.then(
      () =>
        new Promise<void>((resolve) => {
          const outs = commands.map(() => '');
          // 앞 단계를 기다리는 동안 화면이 닫혔거나 다시 붙었으면(닫기도 세대를 끊는다) 띄우지 않는다.
          if (signal.aborted) {
            resolve();
            return after(outs, true, commands.map(() => false));
          }
          // onExit·띄우기 실패·시간 초과·끊김이 겹쳐 와도 끝내기는 한 번만 한다.
          let settled = false;
          let remaining = commands.length;
          const exitedAll = commands.map(() => false);
          const closers: (() => void)[] = [];
          const done = () => {
            if (settled) return;
            settled = true;
            clearTimeout(timer);
            signal.removeEventListener('abort', abandon);
            resolve();
            // 그 시점까지 모은 출력의 사본으로 끝낸다 — 늦게 오는 출력이 이미 넘긴 결과를 바꾸지 않게.
            after(signal.aborted ? commands.map(() => '') : [...outs], signal.aborted, [...exitedAll]);
          };
          // 열린 exec 를 닫고 끝낸다 — 시간 초과·끊김. 아직 열리지 않은 exec 는 열리는 대로 닫힌다(아래 then).
          const abandon = () => {
            closers.forEach((c) => c());
            done();
          };
          const timer = setTimeout(() => {
            deps.log.warn(`작업 화면 창·칸 ${label}가 제한 시간 안에 끝나지 않아 닫고 넘어갑니다`, { sessionId: req.sessionId, step: commands[0][1] });
            abandon();
          }, timeoutMs);
          signal.addEventListener('abort', abandon, { once: true });
          commands.forEach((command, i) => {
            let exited = false;
            // 오류 없이 끝난 명령만 「끝남」으로 센다 — 오류로 끝났거나(세션 다시 뜨는 중 등) 띄우지 못한(아래 then 의 거절) 명령의 빈 출력도
            // 진짜 목록이 아니라서, 시간 초과처럼 보내지 않게 한다(WP-2838 리뷰 후속).
            // 상태 프레임 없이 연결만 끊긴 것(gotStatus false)도 끝난 결과로 보지 않는다.
            const exit = (error?: unknown, gotStatus = true) => {
              if (exited) return;
              exited = true;
              exitedAll[i] = error == null && gotStatus;
              if (--remaining === 0) done();
            };
            const sink = new Writable({
              write(chunk: Buffer, _e, cb) {
                outs[i] += chunk.toString('utf8');
                cb();
              },
            });
            deps.exec.run({ pod, command, stdin: null, stdout: sink, tty: false, onExit: exit }).then((h) => {
              // 이미 끝난 단계(시간 초과·끊김)에 늦게 열린 exec 는 바로 닫는다. 그 밖에는 시간 초과·끊김 때 닫도록 둔다(끝난 exec 는 닫지 않는다).
              if (settled) h.close();
              else closers.push(() => (exited ? undefined : h.close()));
            }, exit);
          });
        }),
    );
  };

  // 고르기 단계(select·pane) 하나 — 끊기지 않고 끝나면(시간 초과 포함) after 를 부른다.
  const runControl = (command: string[], after: () => void): void =>
    runStep([command], '고르기', deps.controlStepTimeoutMs ?? CONTROL_STEP_TIMEOUT_MS, (_outs, aborted) => {
      if (!aborted) after();
    });

  // 보기 세션 v 의 창·칸 목록 조회 한 회차(windows·panes 를 함께) — 결과는 [windows 출력, panes 출력]. 던지지 않는다(띄우지 못한 것은 빈 출력).
  // windows 가 오류 없이 끝나지 않았거나(시간 초과·오류·띄우기 실패) 끊긴 회차는 null, panes 만 그렇다면 panes 자리가 null 이다(WP-2838 리뷰 후속).
  // 제한 시간은 고르기보다 짧은 목록 조회용을 쓴다(WP-2843).
  const runList = (v: string): Promise<[string, string | null] | null> =>
    new Promise((resolveList) =>
      runStep(
        [[AGENT_SCREEN, 'windows', v], [AGENT_SCREEN, 'panes', v]],
        '조회',
        deps.listStepTimeoutMs ?? LIST_STEP_TIMEOUT_MS,
        ([out, panesOut], aborted, [windowsDone, panesDone]) => resolveList(aborted || !windowsDone ? null : [out, panesDone ? panesOut : null]),
      ),
    );

  // 보기 세션 v 에서 칸 확대를 한 번 돌리고 끝나면 목록을 다시 보낸다(칸을 고른 직후 — 다시 붙을 때는 attach --pane 이 한다).
  const runPane = (v: string, id: string): void => runControl([AGENT_SCREEN, 'pane', v, id], () => void sendWindows(true));

  // 보기 세션 v 에서 창 선택을 한 번 돌리고 끝나면 after 를 부른다(화면이 닫혔으면 부르지 않는다) — 보통은 목록 다시 보내기,
  // 붙은 뒤 반영에서는 「창을 먼저 바꾼 다음 칸을 건다」(창이 바뀌기 전에 칸을 걸면 다른 창의 칸에 걸린다).
  const runSelect = (v: string, index: number, after: () => void): void => runControl([AGENT_SCREEN, 'select', v, String(index)], after);

  const attach = async () => {
    const mine = ++generation;
    view = `${req.sessionId}-${mine}`;
    // 옛 보기 세션 앞으로 쌓이고 도는 고르기는 끊는다 — 새 세대의 고르기가 그것을 기다리지 않게.
    generationCtl.abort();
    generationCtl = new AbortController();
    // --pane 으로 넘긴 칸 — 붙는 동안 다른 칸을 고르면 붙은 뒤 그 칸을 다시 건다.
    const sentPane = pane;
    // --window 로 넘긴 창 — 붙는 동안 다른 창을 고르면 붙은 뒤 그 창을 다시 고른다.
    const sentWindow = window;
    // 고른 칸이 있으면 --pane 으로 넘겨 agent-screen 이 보기 세션을 만든 바로 뒤 같은 프로세스에서 확대하게 한다(다시 붙기 — 입력 허용 전환 등 — 뒤에도 칸 확대 유지).
    const command = [
      AGENT_SCREEN,
      'attach',
      view,
      ...(input ? ['--input'] : []),
      ...(window != null ? ['--window', String(window)] : []),
      ...(pane != null ? ['--pane', pane] : []),
    ];
    stdin.end();
    stdin = new PassThrough();
    term = newTerm();
    const h = await deps.exec.run({
      pod,
      command,
      stdin,
      stdout: term,
      tty: true,
      onExit: (error) => {
        if (mine !== generation || closed) return;
        finish(error ? execFailureReason(error) : '작업 화면이 닫혔습니다');
      },
    });
    // 기다리는 동안 다시 붙기·닫기가 왔으면 이 exec 는 버린다(남기면 tmux 클라이언트가 하나 더 붙은 채 출력을 겹쳐 쓴다).
    if (mine !== generation || closed) {
      h.close();
      return;
    }
    handle = h;
    status('attached');
    // allowed — 화면이 「입력 허용」 단추를 보일지 정한다(실행 환경이 허용하지 않으면 숨긴다).
    socket.send(JSON.stringify({ type: 'input', enabled: input, allowed: deps.allowInput }));
    // 붙는 동안 고른 창·칸이 있으면 이제 건다(agent-screen select·pane 은 보기 세션이 생길 때까지 잠깐 기다린다).
    // 창을 바꿨으면 select 가 끝난 뒤에 칸을 건다 — 이 회차의 보기 세션 이름을 잡아 두고, 그사이 닫히거나 또 다시 붙었으면(mine !== generation) 칸은 걸지 않는다.
    const v = view;
    const applyPane = () => (pane != null && pane !== sentPane ? runPane(v, pane) : void sendWindows(true));
    if (window != null && window !== sentWindow) {
      runSelect(v, window, () => {
        if (mine === generation) applyPane();
      });
    } else applyPane();
  };

  timer = setInterval(() => void sendWindows(), deps.windowsIntervalMs ?? WINDOWS_INTERVAL_MS);
  socket.onMessage((data, isBinary) => {
    if (closed) return;
    if (isBinary) {
      // 보기 전용이면 버린다 — Works 가 이미 막지만 한 번 더.
      if (input) stdin.write(data);
      return;
    }
    let msg: { type?: string; cols?: number; rows?: number; index?: number; id?: unknown; window?: unknown; enabled?: boolean };
    try {
      msg = JSON.parse(data.toString('utf8'));
    } catch {
      return;
    }
    if (msg.type === 'resize' && Number.isInteger(msg.cols) && Number.isInteger(msg.rows)) {
      size.columns = Math.min(Math.max(msg.cols as number, 10), 500);
      size.rows = Math.min(Math.max(msg.rows as number, 5), 200);
      Object.assign(term, size);
      term.emit('resize');
    } else if (msg.type === 'window' && windowIndex(msg.index) != null) {
      // 창을 바꾸면 고른 칸 기억을 버린다 — 다시 붙을 때 다른 창의 칸을 확대하지 않게. 같은 창을 다시 고른 것은 바꾼 것이 아니라 둔다.
      if (msg.index !== window) pane = null;
      window = msg.index as number;
      // 붙는 중(handle 없음)이면 아직 없는 보기 세션에 걸지 않고 기억만 해 두었다가 붙은 뒤 건다.
      if (handle) runSelect(view, window, () => void sendWindows(true));
    } else if (msg.type === 'pane' && typeof msg.id === 'string' && /^%\d{1,9}$/.test(msg.id)) {
      // 칸 확대 — 보기 세션에서 그 칸을 확대한다. id 모양을 검사해 명령 인자에 이상한 문자가 들어가지 않게.
      // 검사를 통과한 id 를 기억해 두었다가 다시 붙은 뒤 같은 칸을 확대한다.
      // 붙는 중(handle 없음)이면 아직 없는 보기 세션에 걸지 않고 기억만 해 두었다가 붙은 뒤 건다.
      // window 가 오면(0 이상 정수, WP-2838) 창을 먼저 고른 뒤 칸을 건다 — 웹이 칸 목록을 받은 창과 runner 의 창이 어긋나도
      // 그 칸이 있는 창에서 확대되게. 창을 바꿨어도 이 칸은 그 창의 칸이라 칸 기억을 비우지 않는다. select·pane 을 동기로 연달아 줄에 넣어
      // 그 사이 다른 고르기가 끼어들지 못하게 한다(select 의 뒤처리 안에서 넣으면 먼저 줄 선 다음 요청의 select 가 앞선다).
      // 창 번호가 실려 오면 기억한 창과 같아도 늘 select 를 건다(WP-2838 리뷰 후속) — 기억은 select 를 줄에 넣은 때 바꾸므로, 그 select 가 시간 초과로 끝나거나
      // 늦게 걸리면 기억과 실제 창이 어긋날 수 있다. 같은 창 select 는 바뀌는 것이 없어 해가 없고, 매번 거는 편이 어긋남을 다음 클릭에서 바로 바로잡는다.
      const w = windowIndex(msg.window);
      pane = msg.id;
      if (w != null) window = w;
      if (handle) {
        if (w != null) runSelect(view, w, () => {});
        runPane(view, msg.id);
      }
    } else if (msg.type === 'input' && typeof msg.enabled === 'boolean' && msg.enabled !== input) {
      if (msg.enabled && !deps.allowInput) {
        socket.send(JSON.stringify({ type: 'error', message: '이 실행 환경은 작업 화면 입력을 허용하지 않습니다' }));
        return;
      }
      input = msg.enabled;
      handle?.close();
      handle = null;
      attach().catch((e: unknown) => finish(execFailureReason(e instanceof Error ? e.message : String(e))));
    }
  });

  try {
    await attach();
    deps.log.info('작업 화면을 이었습니다', { sessionId: req.sessionId, agentUserId: req.agentUserId });
  } catch (e) {
    const message = e instanceof Error ? e.message : String(e);
    deps.log.warn('작업 화면 exec 실패', { sessionId: req.sessionId, error: message.split('\n')[0].slice(0, 200) });
    finish(execFailureReason(message));
  }
}
