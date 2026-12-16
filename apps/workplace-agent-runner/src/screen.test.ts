// 작업 화면 중계(WP-1277) — 가짜 Works 소켓·가짜 exec 로 붙기·출력·입력 막기·입력 허용 다시 붙기·창 고르기·끝내기를 본다.
import { describe, expect, it, vi } from 'vitest';
import type { Readable, Writable } from 'node:stream';
import { AGENT_SCREEN, execFailureReason, openScreen, openScreenCount, parsePanes, parseWindows, type ExecHandle, type PodExec, type ScreenDeps, type ScreenSocket } from './screen.js';
import { screenSocketUrl } from './works/screenSocket.js';

const log = { info: vi.fn(), warn: vi.fn(), error: vi.fn() };

class FakeSocket implements ScreenSocket {
  sent: (Buffer | string)[] = [];
  closed: { code: number; reason: string } | null = null;
  private msg: ((d: Buffer, b: boolean) => void) | null = null;
  private closeCb: (() => void) | null = null;
  send(d: Buffer | string) {
    this.sent.push(d);
  }
  close(code: number, reason: string) {
    this.closed = { code, reason };
  }
  onMessage(cb: (d: Buffer, b: boolean) => void) {
    this.msg = cb;
  }
  onClose(cb: () => void) {
    this.closeCb = cb;
  }
  /** Works 에서 온 프레임 흉내 */
  text(o: unknown) {
    this.msg?.(Buffer.from(JSON.stringify(o)), false);
  }
  binary(s: string) {
    this.msg?.(Buffer.from(s), true);
  }
  remoteClose() {
    this.closeCb?.();
  }
  json() {
    return this.sent.filter((d): d is string => typeof d === 'string').map((d) => JSON.parse(d));
  }
}

interface Run {
  command: string[];
  stdin: Readable | null;
  stdout: Writable;
  tty: boolean;
  onExit: (e: string | null) => void;
  closed: boolean;
}

/** 가짜 exec — windows 는 정해 둔 출력, attach 는 열어 둔다(테스트가 stdout 에 쓰고 onExit 를 부른다). */
class FakeExec implements PodExec {
  runs: Run[] = [];
  windowsOut = '0\tWP\t240\t60\t1\n1\tevents\t240\t60\t0\n';
  /** agent-screen panes 출력 — 기본은 빈 문자열(panes 를 모르는 옛 이미지). */
  panesOut = '';
  failAttach: Error | null = null;
  /** true 면 windows 조회가 출력만 쓰고 끝나지(onExit) 않는다 — 멈춘 조회 흉내(WP-2838). */
  hangWindows = false;
  /** true 면 panes 조회가 끝나지 않는다(WP-2838 리뷰 후속). */
  hangPanes = false;
  /** true 면 windows 조회가 출력 없이 오류로 끝난다 — 세션이 다시 뜨는 중 흉내(WP-2838 리뷰 후속). */
  failWindows = false;
  async run(opts: Omit<Run, 'closed'> & { pod: string }): Promise<ExecHandle> {
    const r: Run = { ...opts, closed: false };
    this.runs.push(r);
    if (opts.command[1] === 'attach' && this.failAttach) throw this.failAttach;
    if (opts.command[1] === 'windows' && this.failWindows) {
      queueMicrotask(() => opts.onExit('command terminated with exit code 3'));
      return { close: () => (r.closed = true) };
    }
    if (opts.command[1] === 'panes' && this.hangPanes) return { close: () => (r.closed = true) };
    if (opts.command[1] === 'windows') {
      opts.stdout.write(Buffer.from(this.windowsOut));
      if (!this.hangWindows) queueMicrotask(() => opts.onExit(null));
    }
    if (opts.command[1] === 'panes') {
      opts.stdout.write(Buffer.from(this.panesOut));
      queueMicrotask(() => opts.onExit(null));
    }
    if (opts.command[1] === 'select' || opts.command[1] === 'pane') queueMicrotask(() => opts.onExit(null));
    return { close: () => (r.closed = true) };
  }
  attaches() {
    return this.runs.filter((r) => r.command[1] === 'attach');
  }
}

async function open(exec = new FakeExec(), pod: string | null = 'agent-7', allowInput = true, more: Partial<ScreenDeps> = {}) {
  const socket = new FakeSocket();
  await openScreen(
    { connect: async () => socket, exec, findAgentPod: async () => pod, log, allowInput, windowsIntervalMs: 60_000, ...more },
    { sessionId: 's-1', agentUserId: 7 },
  );
  await new Promise((r) => setTimeout(r, 0));
  return { socket, exec };
}

describe('openScreen', () => {
  it('attachesReadOnlyAndRelaysOutputThenSendsStatusInputAndWindows', async () => {
    const { socket, exec } = await open();
    const [a] = exec.attaches();
    expect(a.command).toEqual([AGENT_SCREEN, 'attach', 's-1-1']);
    expect(a.tty).toBe(true);
    a.stdout.write(Buffer.from('hello'));
    expect(socket.sent.some((d) => Buffer.isBuffer(d) && d.toString() === 'hello')).toBe(true);
    const j = socket.json();
    expect(j).toContainEqual({ type: 'status', state: 'attached' });
    expect(j).toContainEqual({ type: 'input', enabled: false, allowed: true });
    expect(j).toContainEqual({
      type: 'windows',
      items: [
        { index: 0, name: 'WP', width: 240, height: 60, active: true },
        { index: 1, name: 'events', width: 240, height: 60, active: false },
      ],
    });
    socket.remoteClose();
  });

  it('dropsInputBytesWhileReadOnlyAndReattachesWithInputWhenEnabled', async () => {
    const { socket, exec } = await open();
    const first = exec.attaches()[0];
    const seen: string[] = [];
    first.stdin!.on('data', (c: Buffer) => seen.push(c.toString()));
    socket.binary('rm -rf /');
    await new Promise((r) => setTimeout(r, 0));
    expect(seen).toEqual([]);

    socket.text({ type: 'input', enabled: true });
    await new Promise((r) => setTimeout(r, 0));
    expect(first.closed).toBe(true);
    // 옛 exec 가 늦게 끝나도 새 화면을 닫지 않는다
    first.onExit(null);
    expect(socket.closed).toBeNull();
    const second = exec.attaches()[1];
    // 회차마다 다른 보기 세션 — 옛 exec 의 정리가 새 보기 세션을 지우지 않게
    expect(second.command).toEqual([AGENT_SCREEN, 'attach', 's-1-2', '--input']);
    const got: string[] = [];
    second.stdin!.on('data', (c: Buffer) => got.push(c.toString()));
    socket.binary('1\r');
    await new Promise((r) => setTimeout(r, 0));
    expect(got).toEqual(['1\r']);
    expect(socket.json()).toContainEqual({ type: 'input', enabled: true, allowed: true });
    socket.remoteClose();
  });

  it('refusesInputWhenLocationDoesNotAllowItAndStaysReadOnly', async () => {
    const { socket, exec } = await open(new FakeExec(), 'agent-7', false);
    expect(socket.json()).toContainEqual({ type: 'input', enabled: false, allowed: false });
    const first = exec.attaches()[0];
    const seen: string[] = [];
    first.stdin!.on('data', (c: Buffer) => seen.push(c.toString()));
    socket.text({ type: 'input', enabled: true });
    socket.binary('rm -rf /');
    await new Promise((r) => setTimeout(r, 0));
    expect(socket.json()).toContainEqual({ type: 'error', message: '이 실행 환경은 작업 화면 입력을 허용하지 않습니다' });
    expect(exec.attaches()).toHaveLength(1);
    expect(first.closed).toBe(false);
    expect(seen).toEqual([]);
    socket.remoteClose();
  });

  it('selectsWindowInViewSessionAndRemembersItOnReattach', async () => {
    const { socket, exec } = await open();
    socket.text({ type: 'window', index: 1 });
    await new Promise((r) => setTimeout(r, 0));
    expect(exec.runs.some((r) => r.command.join(' ') === `${AGENT_SCREEN} select s-1-1 1`)).toBe(true);
    socket.text({ type: 'input', enabled: true });
    await new Promise((r) => setTimeout(r, 0));
    expect(exec.attaches()[1].command).toEqual([AGENT_SCREEN, 'attach', 's-1-2', '--input', '--window', '1']);
    // 모양이 틀린 제어 프레임은 무시
    socket.text({ type: 'window', index: -1 });
    socket.text({ type: 'window', index: '1; rm' });
    socket.remoteClose();
  });

  it('closesAnAttachThatResolvesAfterAnotherToggleOrClose', async () => {
    // attach 를 붙잡아 두는 exec — 테스트가 차례로 풀어 준다
    class SlowExec extends FakeExec {
      pending: (() => void)[] = [];
      async run(opts: Parameters<FakeExec['run']>[0]): Promise<ExecHandle> {
        if (opts.command[1] === 'attach' && this.runs.some((r) => r.command[1] === 'attach')) {
          await new Promise<void>((r) => this.pending.push(r));
        }
        return super.run(opts);
      }
    }
    const exec = new SlowExec();
    const { socket } = await open(exec);
    socket.text({ type: 'input', enabled: true });
    socket.text({ type: 'input', enabled: false });
    await new Promise((r) => setTimeout(r, 0));
    exec.pending.forEach((r) => r());
    await new Promise((r) => setTimeout(r, 0));
    const [first, second, third] = exec.attaches();
    expect(first.closed).toBe(true);
    // 늦게 풀린 두 번째(입력 켜기)는 이미 세 번째가 시작돼 바로 닫힌다
    expect(second.closed).toBe(true);
    expect(third.closed).toBe(false);
    expect(third.command).toEqual([AGENT_SCREEN, 'attach', 's-1-3']);
    socket.remoteClose();
    expect(third.closed).toBe(true);
    expect(openScreenCount()).toBe(0);
  });

  it('noticesWorksClosingWhileLookingUpThePod', async () => {
    const socket = new FakeSocket();
    const exec = new FakeExec();
    let found!: (p: string) => void;
    const done = openScreen(
      { connect: async () => socket, exec, findAgentPod: () => new Promise((r) => (found = r)), log, allowInput: false },
      { sessionId: 's-9', agentUserId: 7 },
    );
    await new Promise((r) => setTimeout(r, 0));
    socket.remoteClose();
    found('agent-7');
    await done;
    expect(exec.runs).toEqual([]);
    expect(openScreenCount()).toBe(0);
  });

  it('periodicWindowsPollSendsOnlyWhenTheListChanges', async () => {
    const socket = new FakeSocket();
    const exec = new FakeExec();
    await openScreen(
      { connect: async () => socket, exec, findAgentPod: async () => 'agent-7', log, allowInput: false, windowsIntervalMs: 5 },
      { sessionId: 's-w', agentUserId: 7 },
    );
    await new Promise((r) => setTimeout(r, 40));
    const windowsFrames = () => socket.json().filter((j) => j.type === 'windows').length;
    // 붙은 뒤 한 번 — 같은 목록이면 주기 조회가 다시 보내지 않는다
    expect(windowsFrames()).toBe(1);
    exec.windowsOut = '0\tWP\t240\t60\t1\n';
    await new Promise((r) => setTimeout(r, 40));
    expect(windowsFrames()).toBe(2);
    socket.remoteClose();
  });

  it('sendsPanesAfterWindowsWhenImageListsThem', async () => {
    const exec = new FakeExec();
    exec.panesOut = '%1\tWP\t1\n%2\tWD\t0\n';
    const { socket } = await open(exec);
    expect(exec.runs.some((r) => r.command.join(' ') === `${AGENT_SCREEN} panes s-1-1`)).toBe(true);
    const frames = socket.json();
    expect(frames).toContainEqual({
      type: 'panes',
      window: 0, // 같은 회차 windows 의 보는 창 번호(WP-2838)
      items: [
        { id: '%1', key: 'WP', active: true },
        { id: '%2', key: 'WD', active: false },
      ],
    });
    // windows 다음에 panes 순서
    expect(frames.findIndex((j) => j.type === 'windows')).toBeLessThan(frames.findIndex((j) => j.type === 'panes'));
    socket.remoteClose();
  });

  it('skipsPanesFrameForOldImage', async () => {
    const { socket } = await open(); // panesOut 빈 문자열
    const frames = socket.json();
    expect(frames.some((j) => j.type === 'panes')).toBe(false);
    expect(frames.some((j) => j.type === 'windows')).toBe(true);
    socket.remoteClose();
  });

  it('paneFrameRunsAgentScreenPaneAndResendsLists', async () => {
    const exec = new FakeExec();
    exec.panesOut = '%1\tWP\t1\n%2\tWD\t0\n';
    const { socket } = await open(exec);
    const panesFrames = () => socket.json().filter((j) => j.type === 'panes').length;
    expect(panesFrames()).toBe(1);
    socket.text({ type: 'pane', id: '%2' });
    await new Promise((r) => setTimeout(r, 0));
    expect(exec.runs.some((r) => r.command.join(' ') === `${AGENT_SCREEN} pane s-1-1 %2`)).toBe(true);
    // 같은 내용이어도 고른 뒤에는 다시 보낸다
    expect(panesFrames()).toBe(2);
    // 모양이 틀린 id 는 exec 없음
    const before = exec.runs.length;
    socket.text({ type: 'pane', id: '2;rm' });
    socket.text({ type: 'pane' });
    socket.text({ type: 'pane', id: 2 });
    await new Promise((r) => setTimeout(r, 0));
    expect(exec.runs).toHaveLength(before);
    socket.remoteClose();
  });

  it('reattachPassesSelectedPaneToAttachButNotAfterWindowChange', async () => {
    const exec = new FakeExec();
    exec.panesOut = '%1\tWP\t1\n%2\tWD\t0\n';
    const { socket } = await open(exec);
    const paneRuns = () => exec.runs.filter((r) => r.command[1] === 'pane').map((r) => r.command);
    socket.text({ type: 'pane', id: '%2' });
    await new Promise((r) => setTimeout(r, 0));
    expect(paneRuns()).toEqual([[AGENT_SCREEN, 'pane', 's-1-1', '%2']]);
    // 입력 허용으로 다시 붙으면 attach 가 --pane 으로 같은 칸을 새 보기 세션에서 확대한다(따로 pane 을 돌리지 않는다)
    socket.text({ type: 'input', enabled: true });
    await new Promise((r) => setTimeout(r, 10));
    expect(exec.attaches()[1].command).toEqual([AGENT_SCREEN, 'attach', 's-1-2', '--input', '--pane', '%2']);
    expect(paneRuns()).toHaveLength(1);
    // 창을 고르면 칸 기억을 버리니 이후 다시 붙기에는 --pane 이 없다
    socket.text({ type: 'window', index: 1 });
    await new Promise((r) => setTimeout(r, 0));
    socket.text({ type: 'input', enabled: false });
    await new Promise((r) => setTimeout(r, 10));
    expect(exec.attaches()).toHaveLength(3);
    expect(exec.attaches()[2].command).toEqual([AGENT_SCREEN, 'attach', 's-1-3', '--window', '1']);
    socket.remoteClose();
  });

  it('reselectingTheSameWindowKeepsTheSelectedPane', async () => {
    // 리뷰 후속 — 같은 창을 다시 고른 것은 창을 바꾼 것이 아니라 칸 기억을 두고, 다시 붙을 때 --pane 으로 넘긴다
    const exec = new FakeExec();
    exec.panesOut = '%1\tWP\t1\n%2\tWD\t0\n';
    const { socket } = await open(exec);
    socket.text({ type: 'window', index: 0 });
    socket.text({ type: 'pane', id: '%2' });
    socket.text({ type: 'window', index: 0 });
    await new Promise((r) => setTimeout(r, 0));
    socket.text({ type: 'input', enabled: true });
    await new Promise((r) => setTimeout(r, 10));
    expect(exec.attaches()[1].command).toEqual([AGENT_SCREEN, 'attach', 's-1-2', '--input', '--window', '0', '--pane', '%2']);
    socket.remoteClose();
  });

  it('paneChosenWhileReattachingIsAppliedAfterAttach', async () => {
    // 리뷰 후속 — 다시 붙는 중(exec 를 여는 중)에 고른 칸은 아직 없는 보기 세션에 걸지 않고, 붙은 뒤 새 보기 세션에 건다
    class SlowExec extends FakeExec {
      pending: (() => void)[] = [];
      async run(opts: Parameters<FakeExec['run']>[0]): Promise<ExecHandle> {
        if (opts.command[1] === 'attach' && this.runs.some((r) => r.command[1] === 'attach')) {
          await new Promise<void>((r) => this.pending.push(r));
        }
        return super.run(opts);
      }
    }
    const exec = new SlowExec();
    exec.panesOut = '%1\tWP\t1\n%2\tWD\t0\n';
    const { socket } = await open(exec);
    const paneRuns = () => exec.runs.filter((r) => r.command[1] === 'pane').map((r) => r.command);
    socket.text({ type: 'pane', id: '%1' });
    await new Promise((r) => setTimeout(r, 0));
    socket.text({ type: 'input', enabled: true });
    socket.text({ type: 'pane', id: '%2' });
    await new Promise((r) => setTimeout(r, 0));
    // 붙는 중이라 아직 pane 을 돌리지 않는다(처음 고른 %1 한 번뿐)
    expect(paneRuns()).toEqual([[AGENT_SCREEN, 'pane', 's-1-1', '%1']]);
    exec.pending.forEach((r) => r());
    await new Promise((r) => setTimeout(r, 10));
    // attach 는 붙기 시작할 때의 칸(%1)을 --pane 으로 받았고, 붙은 뒤 새로 고른 %2 를 새 보기 세션에 건다
    expect(exec.attaches()[1].command).toEqual([AGENT_SCREEN, 'attach', 's-1-2', '--input', '--pane', '%1']);
    expect(paneRuns()).toEqual([
      [AGENT_SCREEN, 'pane', 's-1-1', '%1'],
      [AGENT_SCREEN, 'pane', 's-1-2', '%2'],
    ]);
    socket.remoteClose();
  });

  // 두 번째 attach 의 run 을 풀어 줄 때까지 붙잡는 가짜 — 다시 붙는 중(handle 없음)을 만든다. holdSelect 면 select 의 onExit 도 붙잡는다.
  class SlowExec extends FakeExec {
    pending: (() => void)[] = [];
    holdSelect = false;
    releaseSelect: (() => void)[] = [];
    async run(opts: Parameters<FakeExec['run']>[0]): Promise<ExecHandle> {
      if (opts.command[1] === 'attach' && this.runs.some((r) => r.command[1] === 'attach')) {
        await new Promise<void>((r) => this.pending.push(r));
      }
      if (opts.command[1] === 'select' && this.holdSelect) {
        const onExit = opts.onExit;
        this.releaseSelect.push(() => onExit(null));
        const r = { ...opts, closed: false };
        this.runs.push(r);
        return { close: () => (r.closed = true) };
      }
      return super.run(opts);
    }
  }
  /** select 를 붙잡는 가짜로 열고 창 1 을 고른 상태 — 그 select 가 도는 중이다. */
  async function openWithRunningSelect(more: Partial<ScreenDeps> = {}) {
    const exec = new SlowExec();
    exec.holdSelect = true;
    const { socket } = await open(exec, 'agent-7', true, more);
    socket.text({ type: 'window', index: 1 });
    await new Promise((r) => setTimeout(r, 10));
    return { exec, socket, select: exec.runs.find((r) => r.command[1] === 'select')! };
  }
  const selectRuns = (exec: FakeExec) => exec.runs.filter((r) => r.command[1] === 'select').map((r) => r.command);
  const paneRunsOf = (exec: FakeExec) => exec.runs.filter((r) => r.command[1] === 'pane').map((r) => r.command);
  const tick = (ms = 10) => new Promise((r) => setTimeout(r, ms));

  it('windowChosenWhileReattachingIsSelectedAfterAttach', async () => {
    // WP-2831 — 다시 붙는 중에 고른 창은 아직 없는 보기 세션에 select 하지 않고, 붙은 뒤 새 보기 세션에 건다
    const exec = new SlowExec();
    const { socket } = await open(exec);
    socket.text({ type: 'input', enabled: true });
    await tick(0);
    socket.text({ type: 'window', index: 1 });
    await tick(0);
    expect(selectRuns(exec)).toEqual([]);
    exec.pending.forEach((r) => r());
    await tick();
    expect(selectRuns(exec)).toEqual([[AGENT_SCREEN, 'select', 's-1-2', '1']]);
    socket.remoteClose();
  });

  it('controlExecsRunOneAtATimeInChosenOrder', async () => {
    // WP-2831 — 앞 select 가 끝나기 전에 고른 창·칸은 앞 exec 가 끝난 뒤에 띄운다(따로 띄우면 잠금 다툼으로 앞 선택이 나중에 걸릴 수 있다)
    const exec = new SlowExec();
    exec.holdSelect = true;
    const { socket } = await open(exec);
    socket.text({ type: 'window', index: 1 });
    socket.text({ type: 'window', index: 0 });
    socket.text({ type: 'pane', id: '%3' });
    await tick();
    expect(selectRuns(exec)).toEqual([[AGENT_SCREEN, 'select', 's-1-1', '1']]);
    exec.releaseSelect.shift()?.();
    await tick();
    expect(selectRuns(exec)).toEqual([
      [AGENT_SCREEN, 'select', 's-1-1', '1'],
      [AGENT_SCREEN, 'select', 's-1-1', '0'],
    ]);
    expect(paneRunsOf(exec)).toEqual([]);
    exec.releaseSelect.shift()?.();
    await tick();
    expect(paneRunsOf(exec)).toEqual([[AGENT_SCREEN, 'pane', 's-1-1', '%3']]);
    socket.remoteClose();
  });

  it('controlStepThatNeverEndsIsClosedAfterTimeoutAndNextStepRuns', async () => {
    // WP-2831 리뷰 후속 — 끝나지 않는 select 하나가 뒤 고르기를 모두 막지 않게, 제한 시간이 지나면 그 exec 를 닫고 다음 단계로 넘어간다
    const { exec, socket, select } = await openWithRunningSelect({ controlStepTimeoutMs: 30 });
    socket.text({ type: 'pane', id: '%3' });
    await tick();
    expect(paneRunsOf(exec)).toEqual([]);
    await tick(60);
    expect(select.closed).toBe(true);
    expect(paneRunsOf(exec)).toEqual([[AGENT_SCREEN, 'pane', 's-1-1', '%3']]);
    socket.remoteClose();
  });

  it('controlStepWhoseExecNeverOpensTimesOutAndALateOpenIsClosed', async () => {
    // exec 열기 자체가 멈춰도 제한 시간이 단계 시작부터 재므로 뒤 고르기가 막히지 않고, 늦게 열린 exec 는 바로 닫는다
    let openSelect: ((h: ExecHandle) => void) | null = null;
    const late = { closed: false };
    class HangingOpen extends FakeExec {
      async run(opts: Parameters<FakeExec['run']>[0]): Promise<ExecHandle> {
        if (opts.command[1] === 'select') return new Promise<ExecHandle>((r) => (openSelect = r));
        return super.run(opts);
      }
    }
    const exec = new HangingOpen();
    const { socket } = await open(exec, 'agent-7', true, { controlStepTimeoutMs: 30 });
    socket.text({ type: 'window', index: 1 });
    socket.text({ type: 'pane', id: '%3' });
    await tick(60);
    expect(paneRunsOf(exec)).toEqual([[AGENT_SCREEN, 'pane', 's-1-1', '%3']]);
    openSelect!({ close: () => (late.closed = true) });
    await tick(0);
    expect(late.closed).toBe(true);
    socket.remoteClose();
  });

  it('controlStepsQueuedBeforeReattachAreSkippedAfterIt', async () => {
    // WP-2831 리뷰 후속 — 다시 붙기 전 옛 보기 세션 앞으로 쌓인 단계는 다시 붙은 뒤 돌지 않는다(새 세대는 attach --window 가 건다)
    const exec = new SlowExec();
    exec.holdSelect = true;
    const { socket } = await open(exec);
    socket.text({ type: 'window', index: 1 });
    socket.text({ type: 'window', index: 0 });
    await tick();
    expect(selectRuns(exec)).toEqual([[AGENT_SCREEN, 'select', 's-1-1', '1']]);
    // 앞 select 가 도는 사이 입력 허용을 바꿔 다시 붙는다(붙잡힘) — 쌓여 있던 select 0 은 옛 세대
    socket.text({ type: 'input', enabled: true });
    await tick(0);
    exec.releaseSelect.shift()?.();
    await tick();
    expect(selectRuns(exec)).toEqual([[AGENT_SCREEN, 'select', 's-1-1', '1']]);
    exec.pending.forEach((r) => r());
    await tick();
    // 새 보기 세션은 --window 0 으로 붙어 따로 select 하지 않는다
    expect(exec.attaches().at(-1)?.command).toEqual([AGENT_SCREEN, 'attach', 's-1-2', '--input', '--window', '0']);
    expect(selectRuns(exec)).toEqual([[AGENT_SCREEN, 'select', 's-1-1', '1']]);
    socket.remoteClose();
  });

  it('runningOldGenerationStepIsClosedOnReattachSoNewSelectDoesNotWait', async () => {
    // WP-2831 리뷰 후속 — 다시 붙으면 옛 보기 세션 앞으로 도는 고르기를 닫아, 새 세대의 select 가 그것을 기다리지 않는다
    const { exec, socket, select: old } = await openWithRunningSelect();
    expect(old.closed).toBe(false);
    socket.text({ type: 'input', enabled: true });
    await tick(0);
    expect(old.closed).toBe(true);
    // 붙는 중 다른 창을 고른다 — 붙은 뒤 새 보기 세션에 select 가 바로 돈다(옛 select 를 풀어 주지 않아도)
    exec.holdSelect = false;
    socket.text({ type: 'window', index: 0 });
    exec.pending.forEach((r) => r());
    await tick();
    expect(selectRuns(exec)).toEqual([
      [AGENT_SCREEN, 'select', 's-1-1', '1'],
      [AGENT_SCREEN, 'select', 's-1-2', '0'],
    ]);
    socket.remoteClose();
  });

  it('closingTheScreenClosesARunningControlStep', async () => {
    const { socket, select } = await openWithRunningSelect();
    socket.remoteClose();
    expect(select.closed).toBe(true);
  });

  it('windowThenPaneChosenWhileReattachingSelectsThenPanes', async () => {
    // WP-2831 — 창·칸을 모두 붙는 중에 골랐으면 select 를 먼저 돌리고, 그 select 가 끝난 뒤에야 pane 을 건다
    const exec = new SlowExec();
    exec.holdSelect = true;
    const { socket } = await open(exec);
    socket.text({ type: 'input', enabled: true });
    await tick(0);
    socket.text({ type: 'window', index: 1 });
    socket.text({ type: 'pane', id: '%5' });
    await tick(0);
    expect(selectRuns(exec)).toEqual([]);
    expect(paneRunsOf(exec)).toEqual([]);
    exec.pending.forEach((r) => r());
    await tick();
    expect(selectRuns(exec)).toEqual([[AGENT_SCREEN, 'select', 's-1-2', '1']]);
    // select 가 아직 끝나지 않았으니 pane 은 없다
    expect(paneRunsOf(exec)).toEqual([]);
    exec.releaseSelect.forEach((r) => r());
    await tick();
    expect(paneRunsOf(exec)).toEqual([[AGENT_SCREEN, 'pane', 's-1-2', '%5']]);
    const order = exec.runs.map((r) => r.command[1]);
    expect(order.indexOf('select')).toBeLessThan(order.indexOf('pane'));
    socket.remoteClose();
  });

  it('paneAfterSelectIsSkippedWhenScreenClosedMeanwhile', async () => {
    // select 가 끝나기 전에 화면이 닫히면 뒤따르는 pane 을 보내지 않는다
    const exec = new SlowExec();
    exec.holdSelect = true;
    const { socket } = await open(exec);
    socket.text({ type: 'input', enabled: true });
    await tick(0);
    socket.text({ type: 'window', index: 1 });
    socket.text({ type: 'pane', id: '%5' });
    exec.pending.forEach((r) => r());
    await tick();
    socket.remoteClose();
    exec.releaseSelect.forEach((r) => r());
    await tick();
    expect(paneRunsOf(exec)).toEqual([]);
  });

  it('paneAfterSelectIsSkippedWhenAnotherReattachStartedMeanwhile', async () => {
    // select 가 끝나기 전에 또 다시 붙기가 시작되면 옛 회차의 pane 은 보내지 않는다
    const exec = new SlowExec();
    exec.holdSelect = true;
    const { socket } = await open(exec);
    socket.text({ type: 'input', enabled: true });
    await tick(0);
    socket.text({ type: 'window', index: 1 });
    socket.text({ type: 'pane', id: '%5' });
    exec.pending.forEach((r) => r());
    await tick();
    // select 가 도는 중 입력 허용을 끈다 — 세 번째 attach(붙잡힘)
    socket.text({ type: 'input', enabled: false });
    await tick(0);
    exec.releaseSelect.forEach((r) => r());
    await tick();
    expect(paneRunsOf(exec)).toEqual([]);
    socket.remoteClose();
  });

  it('sameWindowWhileReattachingSendsNoSelect', async () => {
    // WP-2831 — 첫 붙기에서 이미 고른 창을 다시 붙는 중 또 고르면 attach --window 가 이미 그 창이라 select 를 더 보내지 않는다
    const exec = new SlowExec();
    const { socket } = await open(exec);
    socket.text({ type: 'window', index: 0 });
    await tick(0);
    expect(selectRuns(exec)).toEqual([[AGENT_SCREEN, 'select', 's-1-1', '0']]);
    socket.text({ type: 'input', enabled: true });
    await tick(0);
    socket.text({ type: 'window', index: 0 });
    exec.pending.forEach((r) => r());
    await tick();
    expect(exec.attaches()[1].command).toEqual([AGENT_SCREEN, 'attach', 's-1-2', '--input', '--window', '0']);
    expect(selectRuns(exec)).toEqual([[AGENT_SCREEN, 'select', 's-1-1', '0']]);
    socket.remoteClose();
  });

  // WP-2838 — panes 프레임에 같은 회차 windows 의 보는 창 번호를 싣고, 창·칸 조회도 고르기 줄에 세운다. 칸 고르기 요청은 창 번호까지 받는다.
  describe('windowStamp', () => {
    const listRuns = (exec: FakeExec) => exec.runs.filter((r) => r.command[1] === 'windows' || r.command[1] === 'panes').length;
    const controlOrder = (exec: FakeExec) =>
      exec.runs.filter((r) => r.command[1] === 'select' || r.command[1] === 'pane').map((r) => r.command.slice(1).join(' '));

    it('sendsPanesWithTheActiveWindowIndex', async () => {
      const exec = new FakeExec();
      exec.panesOut = '%1\tWP\t1\n';
      const { socket } = await open(exec);
      expect(socket.json().filter((j) => j.type === 'panes')).toEqual([
        { type: 'panes', window: 0, items: [{ id: '%1', key: 'WP', active: true }] },
      ]);
      socket.remoteClose();
    });

    it('omitsWindowWhenNoWindowIsActive', async () => {
      const exec = new FakeExec();
      exec.panesOut = '%1\tWP\t1\n';
      exec.windowsOut = '0\tWP\t240\t60\t0\n1\tevents\t240\t60\t0\n';
      const { socket } = await open(exec);
      const frames = socket.json().filter((j) => j.type === 'panes');
      expect(frames).toHaveLength(1);
      expect('window' in frames[0]).toBe(false);
      socket.remoteClose();
    });

    it('pollDuringSelectWaitsAndStampsTheNewWindow', async () => {
      const exec = new SlowExec();
      exec.holdSelect = true;
      exec.panesOut = '%1\tWP\t1\n';
      const { socket } = await open(exec, 'agent-7', true, { windowsIntervalMs: 5 });
      socket.text({ type: 'window', index: 1 });
      await tick(0);
      const before = listRuns(exec);
      // select 가 도는 동안 주기 조회가 여러 번 와도 조회 exec 는 새로 뜨지 않는다(줄에서 기다림)
      await tick(40);
      expect(listRuns(exec)).toBe(before);
      // tmux 가 그 사이 창 1 로 바뀐 것으로 흉내 — select 가 끝난 뒤의 조회가 새 창 번호를 싣는다
      exec.windowsOut = '0\tWP\t240\t60\t0\n1\tevents\t240\t60\t1\n';
      exec.releaseSelect.shift()?.();
      await tick(20);
      const panes = socket.json().filter((j) => j.type === 'panes');
      expect(panes.at(-1)?.window).toBe(1);
      expect(panes[0].window).toBe(0);
      socket.remoteClose();
    });

    it('paneWithWindowQueuesSelectThenPaneSynchronously', async () => {
      const exec = new FakeExec();
      const { socket } = await open(exec);
      socket.text({ type: 'pane', id: '%5', window: 1 });
      await tick(0);
      expect(controlOrder(exec)).toEqual(['select s-1-1 1', 'pane s-1-1 %5']);
      socket.remoteClose();

      // select 가 끝나기 전에 연달아 와도 A 의 pane 이 B 의 select 앞에 선다
      const held = new SlowExec();
      held.holdSelect = true;
      const second = await open(held);
      second.socket.text({ type: 'pane', id: '%5', window: 1 });
      second.socket.text({ type: 'pane', id: '%1', window: 0 });
      await tick(0);
      expect(controlOrder(held)).toEqual(['select s-1-1 1']);
      held.releaseSelect.shift()?.();
      await tick(0);
      expect(controlOrder(held)).toEqual(['select s-1-1 1', 'pane s-1-1 %5', 'select s-1-1 0']);
      held.releaseSelect.shift()?.();
      await tick(0);
      expect(controlOrder(held)).toEqual(['select s-1-1 1', 'pane s-1-1 %5', 'select s-1-1 0', 'pane s-1-1 %1']);
      second.socket.remoteClose();
    });

    it('paneWithWindowWhileReattachingIsAppliedAfterAttach', async () => {
      const exec = new SlowExec();
      const { socket } = await open(exec);
      socket.text({ type: 'input', enabled: true });
      await tick(0);
      socket.text({ type: 'pane', id: '%5', window: 1 });
      await tick(0);
      expect(controlOrder(exec)).toEqual([]);
      exec.pending.forEach((r) => r());
      await tick();
      expect(controlOrder(exec)).toEqual(['select s-1-2 1', 'pane s-1-2 %5']);
      socket.remoteClose();
    });

    it('paneWithSameWindowStillSelectsThatWindow', async () => {
      // 같은 창이어도 select 를 다시 건다(WP-2838 리뷰 후속 — 기억과 실제 창이 어긋났을 때 바로잡게)
      const exec = new FakeExec();
      const { socket } = await open(exec);
      socket.text({ type: 'window', index: 0 });
      await tick(0);
      socket.text({ type: 'pane', id: '%1', window: 0 });
      await tick(0);
      expect(controlOrder(exec)).toEqual(['select s-1-1 0', 'select s-1-1 0', 'pane s-1-1 %1']);
      socket.remoteClose();
    });

    it('paneWithInvalidWindowIgnoresTheWindow', async () => {
      const exec = new FakeExec();
      const { socket } = await open(exec);
      socket.text({ type: 'pane', id: '%1', window: -1 });
      socket.text({ type: 'pane', id: '%1', window: '1' });
      socket.text({ type: 'pane', id: '%1', window: 1.5 });
      await tick(0);
      expect(controlOrder(exec)).toEqual(['pane s-1-1 %1', 'pane s-1-1 %1', 'pane s-1-1 %1']);
      // 창 기억은 그대로 — 다시 붙을 때 --window 가 없다
      socket.text({ type: 'input', enabled: true });
      await tick();
      expect(exec.attaches()[1].command).toEqual([AGENT_SCREEN, 'attach', 's-1-2', '--input', '--pane', '%1']);
      socket.remoteClose();
    });

    // WP-2838 리뷰 후속 1 — 시간 초과로 끝난 조회의(대개 빈) 출력을 진짜 목록으로 보내면 windows [] 가 웹의 탭을 모두 지운다.
    it('listWhoseWindowsTimesOutSendsNoFramesAndCarriesForceToTheNextRound', async () => {
      const exec = new FakeExec();
      exec.panesOut = '%1\tWP\t1\n';
      const { socket } = await open(exec, 'agent-7', true, { controlStepTimeoutMs: 20, listStepTimeoutMs: 20, windowsIntervalMs: 200 });
      const frames = () => socket.json().filter((j) => j.type === 'windows' || j.type === 'panes');
      const before = frames().length;
      // 칸을 고른 뒤의(force) 조회는 windows 가 끝나지 않고 출력도 없다 — 시간 초과로 끝난다
      exec.windowsOut = '';
      exec.hangWindows = true;
      socket.text({ type: 'pane', id: '%1' });
      await tick(80);
      expect(frames()).toHaveLength(before);
      // 다음 주기 조회는 끝나고 목록이 같아도, 넘겨받은 force 로 한 번 보낸다
      exec.windowsOut = '0\tWP\t240\t60\t1\n1\tevents\t240\t60\t0\n';
      exec.hangWindows = false;
      await tick(250);
      const sent = frames().slice(before);
      expect(sent.some((j) => j.type === 'windows' && j.items.length === 2)).toBe(true);
      expect(sent.some((j) => j.type === 'windows' && j.items.length === 0)).toBe(false);
      socket.remoteClose();
    });

    it('listWhosePanesTimesOutStillSendsTheFinishedWindows', async () => {
      const exec = new FakeExec();
      exec.panesOut = '%1\tWP\t1\n';
      const { socket } = await open(exec, 'agent-7', true, { controlStepTimeoutMs: 20, listStepTimeoutMs: 20 });
      const panesBefore = socket.json().filter((j) => j.type === 'panes').length;
      exec.hangPanes = true;
      exec.windowsOut = '0\tWP\t240\t60\t0\n1\tevents\t240\t60\t1\n';
      socket.text({ type: 'window', index: 1 });
      await tick(80);
      const windows = socket.json().filter((j) => j.type === 'windows');
      expect(windows.at(-1)?.items.find((w: { active: boolean }) => w.active)?.index).toBe(1);
      expect(socket.json().filter((j) => j.type === 'panes')).toHaveLength(panesBefore);
      socket.remoteClose();
    });

    it('listWhoseWindowsExitsWithErrorSendsNoEmptyWindows', async () => {
      // 세션이 다시 뜨는 중 등으로 windows 가 오류로 끝나면(출력 없음) 빈 목록을 보내지 않는다
      const exec = new FakeExec();
      const { socket } = await open(exec);
      exec.failWindows = true;
      socket.text({ type: 'window', index: 1 });
      await tick(20);
      expect(socket.json().some((j) => j.type === 'windows' && j.items.length === 0)).toBe(false);
      socket.remoteClose();
    });

    it('panesTimeoutAfterAPickCarriesThePanesForceToTheNextRound', async () => {
      const exec = new FakeExec();
      exec.panesOut = '%1\tWP\t1\n';
      const { socket } = await open(exec, 'agent-7', true, { controlStepTimeoutMs: 20, listStepTimeoutMs: 20, windowsIntervalMs: 200 });
      const panesCount = () => socket.json().filter((j) => j.type === 'panes').length;
      const before = panesCount();
      exec.hangPanes = true;
      socket.text({ type: 'pane', id: '%1' });
      await tick(80);
      expect(panesCount()).toBe(before);
      // 다음 주기 조회의 칸 목록이 앞과 같아도 넘겨받은 force 로 한 번 보낸다
      exec.hangPanes = false;
      await tick(250);
      expect(panesCount()).toBe(before + 1);
      socket.remoteClose();
    });

    // WP-2838 리뷰 후속 2 — 창 번호가 실린 칸 요청은 기억한 창과 같아도 select 를 건다(앞 select 가 시간 초과·늦게 걸려 기억이 어긋나도 바로잡게).
    it('paneWithWindowAlwaysSelectsEvenAfterATimedOutSelect', async () => {
      const exec = new SlowExec();
      exec.holdSelect = true;
      const { socket } = await open(exec, 'agent-7', true, { controlStepTimeoutMs: 20 });
      socket.text({ type: 'pane', id: '%5', window: 1 });
      // select 가 끝나지 않아 시간 초과 — pane 은 그 뒤 돈다
      await tick(60);
      expect(controlOrder(exec)).toEqual(['select s-1-1 1', 'pane s-1-1 %5']);
      exec.holdSelect = false;
      socket.text({ type: 'pane', id: '%5', window: 1 });
      await tick(20);
      expect(controlOrder(exec)).toEqual(['select s-1-1 1', 'pane s-1-1 %5', 'select s-1-1 1', 'pane s-1-1 %5']);
      socket.remoteClose();
    });

    it('stuckListCaptureTimesOutAndNextControlRuns', async () => {
      const exec = new FakeExec();
      exec.hangWindows = true;
      exec.panesOut = '%1\tWP\t1\n';
      const { socket } = await open(exec, 'agent-7', true, { controlStepTimeoutMs: 20, listStepTimeoutMs: 20 });
      socket.text({ type: 'pane', id: '%1' });
      await tick(0);
      expect(controlOrder(exec)).toEqual([]);
      await tick(60);
      expect(controlOrder(exec)).toEqual(['pane s-1-1 %1']);
      expect(exec.runs.find((r) => r.command[1] === 'windows')?.closed).toBe(true);
      socket.remoteClose();
    });

    // WP-2843 — 목록 조회는 고르기(기본 30초)보다 짧은 자기 제한 시간으로 끝난다. 고르기 제한 시간은 기본으로 두고 목록 것만 줄여,
    // 끝나지 않는 windows 조회 뒤에도 다음 주기 새로 고침이 돌아 목록을 보내는지 본다(완료 기준).
    it('hungWindowsListEndsOnTheListTimeoutAndTheNextRefreshSendsTheList', async () => {
      const exec = new FakeExec();
      exec.hangWindows = true;
      const { socket } = await open(exec, 'agent-7', true, { listStepTimeoutMs: 20, windowsIntervalMs: 100 });
      const windowsFrames = () => socket.json().filter((j) => j.type === 'windows');
      await tick(60);
      // 첫 조회는 목록 제한 시간으로 닫혔고, 못 읽은 회차라 빈 목록을 보내지 않았다
      expect(exec.runs.find((r) => r.command[1] === 'windows')?.closed).toBe(true);
      expect(windowsFrames()).toEqual([]);
      exec.hangWindows = false;
      await tick(150);
      // 다음 주기 조회가 돌아 목록을 보냈다(잠금이 풀렸다)
      expect(windowsFrames().some((j) => j.items.length === 2)).toBe(true);
      socket.remoteClose();
    });

    it('hungPanesListEndsOnTheListTimeoutAndTheNextRefreshSendsThePanes', async () => {
      const exec = new FakeExec();
      exec.panesOut = '%1\tWP\t1\n';
      exec.hangPanes = true;
      const { socket } = await open(exec, 'agent-7', true, { listStepTimeoutMs: 20, windowsIntervalMs: 100 });
      const panesFrames = () => socket.json().filter((j) => j.type === 'panes');
      await tick(60);
      expect(exec.runs.find((r) => r.command[1] === 'panes')?.closed).toBe(true);
      expect(panesFrames()).toEqual([]);
      exec.hangPanes = false;
      await tick(150);
      expect(panesFrames()).toEqual([{ type: 'panes', window: 0, items: [{ id: '%1', key: 'WP', active: true }] }]);
      socket.remoteClose();
    });

    // 특정 보기 세션의 windows 조회만 끝나지 않게 하는 가짜 — 다시 붙기 전 옛 보기 세션의 멈춘 조회를 흉내(WP-2838 리뷰 후속). 다시 붙는 중은 SlowExec 이 붙잡는다.
    class HangOldViewList extends SlowExec {
      hangView = 's-1-1';
      async run(opts: Parameters<FakeExec['run']>[0]): Promise<ExecHandle> {
        this.hangWindows = opts.command[1] === 'windows' && opts.command[2] === this.hangView;
        return super.run(opts);
      }
    }

    it('hungListOnOldViewIsEndedOnReattachSoNewSelectDoesNotWaitForTimeout', async () => {
      // 제한 시간은 기본(30초)으로 둔다 — 다시 붙기만으로 옛 조회가 끝나야 하고 시간 초과에 기대면 이 시험이 시간 안에 못 끝난다
      const exec = new HangOldViewList();
      exec.panesOut = '%1\tWP\t1\n';
      const { socket } = await open(exec);
      const oldList = exec.runs.find((r) => r.command[1] === 'windows' && r.command[2] === 's-1-1')!;
      expect(oldList.closed).toBe(false);
      // 입력 허용을 바꿔 다시 붙는다(붙잡힘) — 붙는 중 다른 창을 골라 붙은 뒤 select 가 돌게 한다
      socket.text({ type: 'input', enabled: true });
      await tick(0);
      socket.text({ type: 'window', index: 1 });
      await tick(0);
      // 다시 붙기 시작과 함께 옛 세대의 멈춘 조회를 닫는다
      expect(oldList.closed).toBe(true);
      exec.pending.forEach((r) => r());
      await tick(20);
      expect(controlOrder(exec)).toEqual(['select s-1-2 1']);
      socket.remoteClose();
    });

    it('listRacingReattachDropsItsStaleResultAndSendsFreshFramesAfterIt', async () => {
      const exec = new HangOldViewList();
      exec.windowsOut = '0\tOLD\t240\t60\t1\n';
      exec.panesOut = '%1\tOLD\t1\n';
      const { socket } = await open(exec);
      socket.text({ type: 'input', enabled: true });
      await tick(0);
      // 다시 붙은 뒤의 새 보기 세션은 다른 창 목록을 돌려준다
      exec.windowsOut = '0\tNEW\t240\t60\t0\n1\tNEW2\t240\t60\t1\n';
      exec.panesOut = '%7\tNEW\t1\n';
      exec.pending.forEach((r) => r());
      await tick(20);
      // 옛 조회의 결과(빈 출력·옛 목록)는 버렸고, 다시 붙은 뒤 새 목록이 한 번 나갔다
      const windows = socket.json().filter((j) => j.type === 'windows');
      expect(windows).toHaveLength(1);
      expect(windows[0].items.map((w: { name: string }) => w.name)).toEqual(['NEW', 'NEW2']);
      const panes = socket.json().filter((j) => j.type === 'panes');
      expect(panes).toEqual([{ type: 'panes', window: 1, items: [{ id: '%7', key: 'NEW', active: true }] }]);
      socket.remoteClose();
    });
  });

  it('periodicPollSendsPanesOnlyWhenChanged', async () => {
    const socket = new FakeSocket();
    const exec = new FakeExec();
    exec.panesOut = '%1\tWP\t1\n';
    await openScreen(
      { connect: async () => socket, exec, findAgentPod: async () => 'agent-7', log, allowInput: false, windowsIntervalMs: 5 },
      { sessionId: 's-p', agentUserId: 7 },
    );
    await new Promise((r) => setTimeout(r, 40));
    const panesFrames = () => socket.json().filter((j) => j.type === 'panes').length;
    expect(panesFrames()).toBe(1);
    exec.panesOut = '%1\tWP\t0\n%2\tWD\t1\n';
    await new Promise((r) => setTimeout(r, 40));
    expect(panesFrames()).toBe(2);
    socket.remoteClose();
  });

  it('resizeEmitsTerminalSizeForTheExecTty', async () => {
    const { socket, exec } = await open();
    const term = exec.attaches()[0].stdout as Writable & { rows: number; columns: number };
    const sizes: string[] = [];
    term.on('resize', () => sizes.push(`${term.columns}x${term.rows}`));
    socket.text({ type: 'resize', cols: 132, rows: 40 });
    socket.text({ type: 'resize', cols: 99999, rows: 1 });
    expect(sizes).toEqual(['132x40', '500x5']);
    socket.remoteClose();
  });

  it('endsWithReasonWhenExecExitsOrPodMissing', async () => {
    const { socket, exec } = await open();
    exec.attaches()[0].onExit('Failure: command terminated with non-zero exit code: exit code 3');
    expect(socket.json()).toContainEqual({ type: 'status', state: 'ended', reason: 'AI의 작업 화면이 아직 준비되지 않았습니다' });
    expect(socket.closed).not.toBeNull();

    const missing = await open(new FakeExec(), null);
    expect(missing.socket.json()).toEqual([{ type: 'status', state: 'ended', reason: 'AI 작업 공간이 떠 있지 않습니다' }]);
    expect(missing.exec.runs).toEqual([]);
    expect(openScreenCount()).toBe(0);
  });

  // WP-2409: Pod 조회가 던지면 「떠 있지 않다」고 하지 않고 경고 로그와 다른 안내로 끝낸다.
  it('lookupFailureLogsAndShowsADifferentMessage', async () => {
    log.warn.mockClear();
    const exec = new FakeExec();
    const socket = new FakeSocket();
    const msg = '쿠버네티스 관리 리소스 목록 조회가 60초 안에 답하지 않았습니다';
    await openScreen(
      {
        connect: async () => socket,
        exec,
        findAgentPod: async () => {
          throw new Error(msg);
        },
        log,
        allowInput: false,
      },
      { sessionId: 's-1', agentUserId: 7 },
    );
    expect(socket.json()).toEqual([{ type: 'status', state: 'ended', reason: 'AI 작업 공간 상태를 확인하지 못했습니다 — 잠시 뒤 다시 열어 주세요' }]);
    expect(socket.closed).toEqual({ code: 1000, reason: 'ended' });
    expect(log.warn.mock.calls).toEqual([['작업 화면용 Pod 조회 실패', { agentUserId: 7, error: msg }]]);
    expect(exec.runs).toEqual([]);
    expect(openScreenCount()).toBe(0);
  });

  it('explainsMissingExecPermissionFromOldChart', async () => {
    const exec = new FakeExec();
    exec.failAttach = new Error('Unexpected server response: 403');
    const { socket } = await open(exec);
    expect(socket.json()).toContainEqual({
      type: 'status',
      state: 'ended',
      reason: '실행 환경 runner 에 작업 화면 권한(pods/exec)이 없습니다 — runner 차트를 업그레이드하세요',
    });
    expect(openScreenCount()).toBe(0);
  });

  it('closingFromWorksClosesExecAndIgnoresBadRequests', async () => {
    const { socket, exec } = await open();
    socket.remoteClose();
    expect(exec.attaches()[0].closed).toBe(true);
    const connect = vi.fn();
    await openScreen({ connect, exec, findAgentPod: async () => 'agent-7', log, allowInput: false }, { sessionId: '../x', agentUserId: 7 });
    expect(connect).not.toHaveBeenCalled();
  });
});

describe('helpers', () => {
  it('parseWindowsSkipsMalformedLines', () => {
    expect(parseWindows('0\tWP\t240\t60\t1\nbad\n2\tx\ty\t1\t0\n')).toEqual([{ index: 0, name: 'WP', width: 240, height: 60, active: true }]);
  });
  it('parsePanesSkipsMalformedLines', () => {
    expect(parsePanes('%1\tWP\t1\n%2\t\t0\nbad\n3\tX\t1\n')).toEqual([
      { id: '%1', key: 'WP', active: true },
      { id: '%2', key: '', active: false },
    ]);
  });
  it('execFailureReasonDefaultsToGenericLine', () => {
    expect(execFailureReason('socket hang up')).toBe('작업 화면 연결이 끊겼습니다');
  });
  it('screenSocketUrlUsesWsScheme', () => {
    expect(screenSocketUrl('https://works.example', 'a-b')).toBe('wss://works.example/api/v1/agent-runtime/runner/screen/a-b');
    expect(screenSocketUrl('http://127.0.0.1:6060', 's')).toBe('ws://127.0.0.1:6060/api/v1/agent-runtime/runner/screen/s');
  });
});
