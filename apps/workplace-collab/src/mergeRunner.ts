import { createRequire } from 'node:module'
import { pathToFileURL } from 'node:url'
import { Worker } from 'node:worker_threads'

import type { MergeResult } from '@smart-workplace/wiki-editor-schema/merge'

import { realClock, type Clock } from './clock'
import type { HttpErrorCode } from './internalRoutes'
import type { KeepLivePlan } from './markdownCodec'

/**
 * 워커 계산 한 번(정규화 또는 병합)의 시간 상한(ms). 넘기면 워커를 강제 종료하고 실패로 끝낸다 — 호출자는 아무것도 적용하지 않는다.
 * 실측 최악(10000 동일 블록 병합 4.8s·긴 문단 540개 전부 고침 3.9s)의 두 배 남짓. 호출자(server)는 요청 하나의 전체 기한으로도 쓴다.
 */
export const MERGE_TIMEOUT_MS = 10_000

/**
 * 워커 기동(무거운 모듈 싣기)의 상한(ms) — 넘기도록 WorkerReady 가 없으면 기동 중 멈춘 것으로 보고 그 워커를 버린다(WP-1709 리뷰).
 * 왜: 작업은 ready 뒤에만 보내므로 계산 시간 타이머가 걸리지 않는다 — 기동 중 멈춘 워커(ready·exit·error 모두 없음)는 아무도 끝내지 않아
 * 그 뒤 병합이 모두 「대기 중 시간 초과」로 끝나고 파드를 다시 띄울 때까지 회복되지 않았다.
 * 값: 부하 속 기동이 40초를 넘긴 적이 있어(push 게이트 E2E) 그보다 넉넉히 — 정상 기동을 버리지 않게.
 */
export const WORKER_BOOT_TIMEOUT_MS = 60_000

/** 시간 상한을 넘겼다 — 결과 없음(부분 적용 금지). */
export class MergeTimeoutError extends Error {}
/** 계산 자체가 실패했다(워커 예외·비정상 종료·실행기 종료). */
export class MergeFailedError extends Error {}

/** 정규화 요청 — AI본·기준본 후보(원문). 현재본은 싣지 않는다(server 의 빈 본문 판정, WP-330). */
export interface PrepareJob {
  body: string
  bases: string[]
  /** true 면 빈 본문(기준본의 내용을 모두 지우는 병합)도 거절하지 않는다 — 회의록 되돌리기가 넣었던 내용만 빼는 용도(WP-3233). */
  allowEmpty?: boolean
}
/** 정규화 결과 — 정규화된 AI본·기준본 후보, 또는 병합하면 안 되는 본문(빈 본문·파싱 실패)의 거부 사유. ai 가 비면 기준본도 모두 비었다. */
export type PrepareResult = { ai: string; bases: string[] } | { rejected: string; code: Exclude<HttpErrorCode, 'invalid_request'> }

/**
 * 병합 요청 — bases(기준본 후보, 1개 이상) 중 ai 에 가까운 것을 기준본으로 현재본과 3-way 병합. bases·ai 는 정규화된 마크다운.
 * live = 실시간 문서 상태(Y.encodeStateAsUpdate) — 워커가 여기서 현재본을 직렬화하고, 병합 결과를 실시간 블록에 짝지은 keepLive 계획까지 만든다
 * (메인 스레드는 계획을 인덱스로 적용만 한다). 같은 상태에서 현재본과 계획을 함께 만들므로 둘은 늘 같은 문서를 가리킨다.
 * live 의 버퍼는 보낼 때 워커로 옮겨진다(복사하지 않음 — transferOf) — 호출자는 넘긴 뒤 다시 쓰지 않는다.
 */
export interface MergeJob {
  bases: string[]
  live: Uint8Array
  ai: string
}

/** 병합 결과 + 적용 계획(markdown 은 병합본 — 로그·검증용, 적용은 plan 으로). */
export interface LiveMergeResult extends MergeResult {
  plan: KeepLivePlan
}

/**
 * 재병합 요청(WP-3524) — 권한 확인 저장(PUT)이 끝나고 보니 그사이 실시간 문서가 바뀌었을 때, 저장된 적용본을 지금 실시간 문서 위에 얹는
 * 목표 문서를 만든다. base = 복제하기 직전 문서 상태, live = 지금 실시간 문서 상태(둘 다 Y 업데이트), forked = 저장된 적용본 본문.
 * 보통 병합과 달리 사람이 막 친 글이 이긴다(mergeJob 의 mergeKeepingLive). 다시 보낼 수 있게 base 는 옮기지 않고 복사한다.
 */
export interface ResyncJob {
  base: Uint8Array
  live: Uint8Array
  forked: string
}

/** 워커 메시지 규약 — 처리는 mergeJob.ts(handleJob). */
export type MergeJobMessage = { id: number } & (
  | ({ kind: 'prepare' } & PrepareJob)
  | ({ kind: 'merge' } & MergeJob)
  | ({ kind: 'resync' } & ResyncJob)
)
export type WorkerValue = PrepareResult | LiveMergeResult
export type MergeReply = { id: number; ok: true; value: WorkerValue } | { id: number; ok: false; error: string }
/**
 * 워커가 기동(무거운 모듈 싣기)을 마쳤다는 알림 — 실행기는 이것을 받은 뒤에야 작업을 보낸다(WP-1709).
 * 기동은 부하에서 10초를 넘길 수 있어, 보낸 뒤 기동하면 계산 시간 상한이 기동에 다 쓰이고 워커가 버려졌다 — 다음 작업이 또 새 워커의
 * 기동을 치르며 시간 초과가 이어졌다.
 */
export type WorkerReady = { ready: true }

/**
 * 워커로 복사 없이 넘길 버퍼 — 병합·재병합 요청의 실시간 상태(Y.encodeStateAsUpdate 결과, 큰 노트에선 수 MB)는 보낸 뒤 다시 쓰지 않으므로 옮긴다.
 * 배열이 버퍼 전체를 쓸 때만 옮긴다(풀에서 잘라 낸 Buffer 처럼 남과 나눠 쓰는 버퍼를 떼어 가면 다른 값이 망가진다) — 아니면 평소처럼 복사.
 */
function transferOf(msg: MergeJobMessage): ArrayBuffer[] {
  if (msg.kind === 'prepare') return []
  const { buffer, byteOffset, byteLength } = msg.live
  return buffer instanceof ArrayBuffer && byteOffset === 0 && byteLength === buffer.byteLength ? [buffer] : []
}

/** 이벤트 루프 밖(워커 스레드)에서 정규화·병합을 돌리는 실행기. */
export interface MergeRunner {
  /** 기본 시간 상한(ms) — 호출자가 요청 하나의 전체 기한을 잡는 데도 쓴다. */
  readonly timeoutMs: number
  /** 정규화 + 빈 본문 판정(기준본 기준 — 현재본은 호출자). */
  prepare(job: PrepareJob, timeoutMs?: number): Promise<PrepareResult>
  /** 3-way 병합 + keepLive 적용 계획. */
  merge(job: MergeJob, timeoutMs?: number): Promise<LiveMergeResult>
  /** 저장된 적용본을 그사이 바뀐 실시간 문서 위에 얹는 재병합 + 적용 계획(WP-3524). */
  resync(job: ResyncJob, timeoutMs?: number): Promise<LiveMergeResult>
  /**
   * 워커를 미리 띄운다(이미 있으면 그대로) — 첫 병합이 기동을 기다리지 않게 진입점이 서버를 띄운 직후 부른다(WP-1709).
   * 부하 속 첫 기동은 수십 초가 걸린 적이 있어(게이트 E2E), 그동안 온 요청이 모두 「대기 중 시간 초과」로 끝났다.
   */
  warm(): void
  /** 워커 종료(서버 종료). 대기 중인 작업은 실패로 끝난다. */
  destroy(): Promise<void>
}

/**
 * 실행기 옵션 — spawnWorker 는 워커를 띄우는 방법(기본 = mergeWorker, execArgv = 소스 실행이면 tsx 로더), clock 은 기한 시계(기본 실제).
 * 기한은 대기열에 넣은 순간부터 재므로 워커 기동 시간도 들어간다 — 테스트는 손으로 돌리는 시계로 "기한이 왔다"를 사건으로 만든다(clock.ts).
 */
export interface MergeRunnerOptions {
  timeoutMs?: number
  /** 워커 기동 상한(ms) — 기본 WORKER_BOOT_TIMEOUT_MS. */
  bootTimeoutMs?: number
  spawnWorker?: (execArgv: string[] | undefined) => Worker
  clock?: Clock
}

/** 소스 실행(vitest·tsx)인가 — 그러면 워커 진입점도 .ts 소스이고 tsx 로더가 필요하다. */
const fromSource = import.meta.url.endsWith('.ts')

/** 소스 실행이면 워커에 tsx 로더를 건다 — tsx 로 띄운 프로세스는 이미 execArgv 에 있어 그대로 물려받고, vitest 는 없다. */
function workerExecArgv(): string[] | undefined {
  if (!fromSource || process.execArgv.some((a) => a.includes('tsx'))) return undefined
  const loader = pathToFileURL(createRequire(import.meta.url).resolve('tsx')).href
  return [...process.execArgv, '--import', loader]
}

interface Pending {
  msg: MergeJobMessage
  /** 이 시각(epoch ms)까지 끝나야 한다 — 대기열에서 기다린 시간도 포함(요청 하나의 응답 시간 상한). */
  deadline: number
  resolve: (v: WorkerValue) => void
  reject: (e: Error) => void
  /** 대기열에 있는 동안 기한이 오면 빼고 시간 초과로 끝내는 타이머(보낼 때 해제). */
  queueTimer?: unknown
}

/**
 * 워커 하나 + FIFO 대기열 — 한 번에 하나씩 보낸다.
 * 시간 제한은 기한(deadline, 요청 시각 + timeoutMs)으로 잰다 — 대기열에서 기한이 오면 보내지 않고 그 자리에서 시간 초과로 끝내,
 * 앞 문서의 느린 병합 뒤에 줄 선 요청도 응답 시간이 timeoutMs 를 넘지 않는다.
 * 작업은 워커가 기동을 마쳤다고 알린 뒤(WorkerReady)에만 보낸다(WP-1709) — 기동을 기다리는 동안은 대기열에 있는 것이라, 기한이 오면 그
 * 작업만 「대기 중 시간 초과」로 끝나고 기동 중인 워커는 그대로 둔다. 그래서 느린 기동이 워커를 버리게 하지 않고, 다음 작업은 기동을 마친
 * 워커가 받는다.
 * 계산 시간 초과·비정상 종료면 워커를 종료하고(CPU 를 붙잡은 계산은 이 방법으로만 멈춘다) 다음 작업 때 새로 띄운다.
 * 기동이 WORKER_BOOT_TIMEOUT_MS 안에 끝나지 않으면(기동 중 멈춤) 그 워커도 버린다 — ready 전에는 계산 타이머가 없어 이것이 유일한 회복 경로다.
 * 워커 파일: 번들(dist)에선 `dist/mergeWorker.js`(tsup 둘째 진입점), 소스 실행(vitest·tsx)에선 `src/mergeWorker.ts` 를 tsx 로더로.
 */
export function createMergeRunner(opts: MergeRunnerOptions = {}): MergeRunner {
  const timeoutMs = opts.timeoutMs ?? MERGE_TIMEOUT_MS
  const bootTimeoutMs = opts.bootTimeoutMs ?? WORKER_BOOT_TIMEOUT_MS
  const clock = opts.clock ?? realClock
  const workerUrl = new URL(fromSource ? './mergeWorker.ts' : './mergeWorker.js', import.meta.url)
  const queue: Pending[] = []
  let worker: Worker | null = null
  /** 지금 워커가 기동을 마쳤는가(WorkerReady 를 받음) — 마치기 전에는 작업을 보내지 않는다. */
  let ready = false
  /** 지금 워커의 기동 기한 타이머 — ready 를 받거나 워커를 버리면 해제한다. */
  let bootTimer: unknown
  let running: { p: Pending; timer: unknown } | null = null
  let nextId = 1
  let destroyed = false

  /** 현재 작업을 끝내고(성공·실패) 다음 작업을 보낸다. */
  function finish(outcome: { value: WorkerValue } | { error: Error }): void {
    if (!running) return
    const { p, timer } = running
    clock.clearTimeout(timer)
    running = null
    if ('value' in outcome) p.resolve(outcome.value)
    else p.reject(outcome.error)
    pump()
  }

  /** 워커를 버린다 — 다음 작업 때 새로 띄운다. */
  function discard(w: Worker): void {
    if (worker === w) {
      worker = null
      ready = false
      clock.clearTimeout(bootTimer)
      bootTimer = undefined
    }
    w.removeAllListeners()
    // 버린 워커의 늦은 error 를 삼킨다 — 듣는 이 없는 'error' 는 메인 프로세스를 죽인다.
    w.on('error', () => {})
    void w.terminate()
  }

  function spawn(): Worker {
    const execArgv = workerExecArgv()
    const w = opts.spawnWorker?.(execArgv) ?? new Worker(workerUrl, { execArgv })
    // 대기 작업이 없을 때 프로세스 종료를 붙잡지 않게(테스트·종료 신호).
    w.unref()
    w.on('message', (msg: MergeReply | WorkerReady) => {
      if ('ready' in msg) {
        // 기동을 마쳤다 — 기다리던 작업을 보낸다.
        if (worker === w) {
          ready = true
          clock.clearTimeout(bootTimer)
          bootTimer = undefined
          pump()
        }
        return
      }
      if (!running || msg.id !== running.p.msg.id) return
      finish(msg.ok ? { value: msg.value } : { error: new MergeFailedError(msg.error) })
    })
    w.on('error', (e) => lost(w, new MergeFailedError(`merge worker crashed: ${e.message}`)))
    w.on('exit', (code) => lost(w, new MergeFailedError(`merge worker exited (${code})`)))
    // 기동 기한 — 넘기도록 ready 가 없으면 기동 중 죽은 것과 같게 다룬다(버리고, 기다리던 맨 앞 작업만 실패, 다음 작업은 새 워커).
    // 기다리는 작업마다 한 번만 다시 띄우는 lost 의 규칙을 그대로 따라 끝없이 띄우지 않는다.
    bootTimer = clock.setTimeout(() => {
      if (worker === w && !ready) lost(w, new MergeFailedError(`merge worker did not boot within ${bootTimeoutMs}ms`))
    }, bootTimeoutMs)
    return w
  }

  /**
   * 워커가 죽었다 — 버리고, 계산 중이던 작업을 실패로 끝낸다. 기동 중에 죽었으면(보낸 작업이 없다) 맨 앞에 기다리던 작업을 실패로 끝내고
   * 다음 작업은 새 워커로 넘긴다 — 기동이 거듭 죽어도 기다리는 작업마다 한 번만 다시 띄워 끝없이 띄우지 않는다.
   */
  function lost(w: Worker, error: Error): void {
    const booting = worker === w && !ready
    discard(w)
    if (running) {
      finish({ error })
      return
    }
    if (booting && queue.length > 0) {
      const p = queue.shift()!
      clock.clearTimeout(p.queueTimer)
      p.reject(error)
      pump()
    }
  }

  function pump(): void {
    while (!running && !destroyed && queue.length > 0) {
      worker ??= spawn()
      // 기동을 마칠 때까지 보내지 않는다 — 기동 시간은 계산 시간 상한에 넣지 않는다(기다리는 동안의 기한은 queueTimer 가 잰다).
      if (!ready) return
      const p = queue.shift()!
      clock.clearTimeout(p.queueTimer)
      const left = p.deadline - clock.now()
      if (left <= 0) {
        // 줄 서 있는 동안 기한이 지났다 — 보내지 않는다.
        p.reject(new MergeTimeoutError('merge timed out while queued'))
        continue
      }
      const w = worker
      const timer = clock.setTimeout(() => {
        // 계산 중인 스레드를 강제 종료한다 — 결과는 버려지고 아무것도 적용되지 않는다.
        discard(w)
        finish({ error: new MergeTimeoutError(`merge timed out after ${left}ms`) })
      }, left)
      running = { p, timer }
      w.postMessage(p.msg, transferOf(p.msg))
    }
  }

  function run(msg: MergeJobMessage, limit: number): Promise<WorkerValue> {
    if (destroyed) return Promise.reject(new MergeFailedError('merge runner destroyed'))
    return new Promise<WorkerValue>((resolve, reject) => {
      const wait = Math.max(1, limit)
      const p: Pending = { msg, deadline: clock.now() + wait, resolve, reject }
      p.queueTimer = clock.setTimeout(() => {
        const i = queue.indexOf(p)
        if (i < 0) return
        queue.splice(i, 1)
        reject(new MergeTimeoutError('merge timed out while queued'))
      }, wait)
      queue.push(p)
      pump()
    })
  }

  return {
    timeoutMs,
    prepare(job, limit = timeoutMs) {
      return run({ id: nextId++, kind: 'prepare', ...job }, limit) as Promise<PrepareResult>
    },
    merge(job, limit = timeoutMs) {
      return run({ id: nextId++, kind: 'merge', ...job }, limit) as Promise<LiveMergeResult>
    },
    resync(job, limit = timeoutMs) {
      return run({ id: nextId++, kind: 'resync', ...job }, limit) as Promise<LiveMergeResult>
    },
    warm() {
      if (!destroyed) worker ??= spawn()
    },
    async destroy() {
      destroyed = true
      for (const p of queue.splice(0)) {
        clock.clearTimeout(p.queueTimer)
        p.reject(new MergeFailedError('merge runner destroyed'))
      }
      if (running) finish({ error: new MergeFailedError('merge runner destroyed') })
      if (worker) discard(worker)
    },
  }
}
