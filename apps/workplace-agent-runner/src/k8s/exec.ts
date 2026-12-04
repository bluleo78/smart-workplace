// Pod exec(WP-1277) — @kubernetes/client-node 의 Exec 로 AI Pod 의 agent 컨테이너에서 명령을 돌린다. 작업 화면 보기와 노드 디스크 측정(WP-2361)이 쓴다.
// Exec 는 tty 크기 큐를 인스턴스에 두므로 exec 마다 새로 만든다. 오류 문구에는 서버 응답 본문을 넣지 않는다(상태·첫 줄만).
import { Exec, type KubeConfig, type V1Status } from '@kubernetes/client-node';
import { Writable, type Readable } from 'node:stream';
import type { ExecHandle, PodCommand, PodExec } from '../screen.js';

/** agent 컨테이너 이름 — 계약 문서 「컨테이너」. */
const AGENT_CONTAINER = 'agent';

/** capture 가 모으는 stdout 상한(바이트) — df·du 한 줄이면 충분하다. 넘는 부분은 버린다. */
const CAPTURE_MAX_BYTES = 64 * 1024;
/** capture 기본 제한 시간(ms). */
const CAPTURE_TIMEOUT_MS = 10_000;

export class KubePodExec implements PodExec, PodCommand {
  constructor(
    private readonly kc: KubeConfig,
    private readonly namespace: string,
  ) {}

  async run(opts: {
    pod: string;
    command: string[];
    container?: string;
    stdin: Readable | null;
    stdout: Writable;
    tty: boolean;
    /**
     * 끝나면 부른다 — error 는 정상이면 null, gotStatus 는 상태 프레임(V1Status)을 받았는지. 상태 프레임은 명령이 끝났을 때 오므로,
     * 없이 닫혔다면 연결이 중간에 끊긴 것이다 — 그것을 실패로 볼지는 부르는 쪽이 정한다(capture 는 실패, 화면 보기는 사용자가 닫는 것도 정상).
     */
    onExit: (error: string | null, gotStatus: boolean) => void;
  }): Promise<ExecHandle> {
    let done = false;
    const exit = (error: string | null, gotStatus = false) => {
      if (done) return;
      done = true;
      opts.onExit(error, gotStatus);
    };
    const ws = await new Exec(this.kc).exec(
      this.namespace,
      opts.pod,
      opts.container ?? AGENT_CONTAINER,
      opts.command,
      opts.stdout,
      // tty 면 stderr 가 stdout 에 섞인다. 아니면 버린다(명령의 오류 줄은 종료 상태로 본다).
      null,
      opts.stdin,
      opts.tty,
      (status: V1Status) =>
        exit(status.status === 'Success' ? null : `${status.reason ?? 'Failure'}: ${(status.message ?? '').split('\n')[0].slice(0, 200)}`, true),
    );
    ws.on('close', () => exit(null));
    ws.on('error', (e: Error) => exit(e.message.split('\n')[0].slice(0, 200)));
    return { close: () => ws.close() };
  }

  /**
   * 지정한 컨테이너에서 명령을 한 번 돌려 stdout 을 문자열로 돌려준다(64KB 까지). 오류·0 아닌 종료·시간 초과·상태 프레임 없이 닫힌 연결이면 던진다.
   * 시간 초과 때는 exec 웹소켓을 닫아 runner 쪽 연결·버퍼만 정리한다 — 웹소켓을 닫아도 Pod 안에서 도는 명령은 죽지 않고
   * 스스로 끝날 때까지 남는다(그래서 du 같은 긴 명령은 부르는 쪽이 동시 개수를 묶는다).
   */
  async capture(pod: string, container: string, command: string[], timeoutMs = CAPTURE_TIMEOUT_MS): Promise<string> {
    const chunks: Buffer[] = [];
    let size = 0;
    const stdout = new Writable({
      write(chunk: Buffer, _enc, cb) {
        if (size < CAPTURE_MAX_BYTES) {
          const part = chunk.subarray(0, CAPTURE_MAX_BYTES - size);
          chunks.push(part);
          size += part.length;
        }
        cb();
      },
    });
    let timer: ReturnType<typeof setTimeout> | undefined;
    let handle: ExecHandle | undefined;
    // capture 가 이미 끝났는지(시간 초과·종료·오류) — run() 이 그 뒤에야 풀리면 늦게 열린 웹소켓을 바로 닫아 연결이 새지 않게 한다
    let settled = false;
    try {
      await new Promise<void>((resolve, reject) => {
        timer = setTimeout(() => reject(new Error(`명령이 ${timeoutMs}ms 안에 끝나지 않았습니다`)), timeoutMs);
        this.run({
          pod,
          container,
          command,
          stdin: null,
          stdout,
          tty: false,
          // 상태 프레임 없이 닫힌 연결은 출력이 잘렸을 수 있어 실패로 본다
          onExit: (error, gotStatus) => {
            if (error !== null) reject(new Error(error));
            else if (!gotStatus) reject(new Error('상태 없이 연결이 닫혔습니다'));
            else resolve();
          },
        }).then(
          (h) => {
            if (settled) h.close();
            else handle = h;
          },
          // 끝난 뒤의 늦은 거절은 reject 가 아무 일도 하지 않으므로 처리되지 않은 거절로 남지 않고 조용히 버려진다
          (e: unknown) => reject(e instanceof Error ? e : new Error(String(e))),
        );
      });
    } finally {
      settled = true;
      if (timer) clearTimeout(timer);
      handle?.close();
    }
    return Buffer.concat(chunks).toString('utf8');
  }
}
