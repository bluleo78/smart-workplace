// KubePodExec.capture 의 시간 초과 정리(WP-2361) — 실제 클러스터 없이 run() 만 가짜로 바꿔 본다.
import { EventEmitter } from 'node:events';
import { Exec, KubeConfig, type V1Status } from '@kubernetes/client-node';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ExecHandle } from '../screen.js';
import { KubePodExec } from './exec.js';

/** run() 을 부르는 쪽이 정한 시점에 풀거나 거절하게 바꾼 KubePodExec. */
class SlowPodExec extends KubePodExec {
  resolveRun: ((h: ExecHandle) => void) | undefined;
  rejectRun: ((e: Error) => void) | undefined;

  constructor() {
    super(new KubeConfig(), 'ns');
  }

  override run(): Promise<ExecHandle> {
    return new Promise<ExecHandle>((resolve, reject) => {
      this.resolveRun = resolve;
      this.rejectRun = reject;
    });
  }
}

describe('KubePodExec.capture', () => {
  it('closesLateHandleWhenTimeoutFiredBeforeRunResolved', async () => {
    // 시간 초과가 run() 보다 먼저면, 그 뒤에 열린 웹소켓은 바로 닫혀야 한다(그대로 두면 연결이 샌다)
    const exec = new SlowPodExec();
    await expect(exec.capture('agent-1', 'agent', ['df'], 5)).rejects.toThrow('5ms 안에 끝나지 않았습니다');
    const close = vi.fn();
    exec.resolveRun!({ close });
    await Promise.resolve();
    expect(close).toHaveBeenCalledTimes(1);
  });

  it('swallowsLateRunRejectionAfterTimeout', async () => {
    // 시간 초과 뒤 run() 이 거절돼도 처리되지 않은 거절이 생기지 않는다
    const unhandled = vi.fn();
    process.on('unhandledRejection', unhandled);
    try {
      const exec = new SlowPodExec();
      await expect(exec.capture('agent-1', 'agent', ['df'], 5)).rejects.toThrow('끝나지 않았습니다');
      exec.rejectRun!(new Error('늦은 실패'));
      await new Promise((r) => setTimeout(r, 10));
      expect(unhandled).not.toHaveBeenCalled();
    } finally {
      process.off('unhandledRejection', unhandled);
    }
  });
});

/**
 * 가짜 Exec.exec — stdout 에 out 을 쓰고, status 가 있으면 상태 프레임을 보낸 뒤 웹소켓을 닫는다(실제 순서와 같다).
 * status 가 없으면 상태 프레임 없이 닫는다(연결이 중간에 끊긴 경우).
 */
function fakeExec(out: string, status?: V1Status) {
  return vi.spyOn(Exec.prototype, 'exec').mockImplementation(async (...args: unknown[]) => {
    const stdout = args[4] as NodeJS.WritableStream;
    const onStatus = args[8] as (s: V1Status) => void;
    const ws = Object.assign(new EventEmitter(), { close: vi.fn() });
    setTimeout(() => {
      stdout.write(out);
      if (status) onStatus(status);
      ws.emit('close');
    }, 0);
    return ws as never;
  });
}

describe('KubePodExec.capture 상태 프레임(WP-2361)', () => {
  afterEach(() => vi.restoreAllMocks());

  it('resolvesStdoutWhenSuccessFrameArrives', async () => {
    fakeExec('47%\n', { status: 'Success' });
    await expect(new KubePodExec(new KubeConfig(), 'ns').capture('agent-1', 'agent', ['df'])).resolves.toBe('47%\n');
  });

  it('rejectsWhenClosedWithoutStatusFrame', async () => {
    // 상태 프레임 없이 닫힌 연결은 명령이 끝났는지 모른다 — 잘린 출력일 수 있어 성공으로 보지 않는다
    fakeExec('47');
    await expect(new KubePodExec(new KubeConfig(), 'ns').capture('agent-1', 'agent', ['df'])).rejects.toThrow('상태 없이 연결이 닫혔습니다');
  });

  it('rejectsOnFailureFrame', async () => {
    fakeExec('', { status: 'Failure', reason: 'NonZeroExitCode', message: 'command terminated with non-zero exit code' });
    await expect(new KubePodExec(new KubeConfig(), 'ns').capture('agent-1', 'agent', ['df'])).rejects.toThrow('NonZeroExitCode');
  });
});
