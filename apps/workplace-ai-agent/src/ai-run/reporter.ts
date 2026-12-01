// AI 처리 기록 묶음 전송기 (WP-1828).
// 범위가 만든 레코드를 메모리 버퍼에 모아 100건 또는 2초마다 API 로 묶어 보낸다. 기록은 부가 기능이라
// 전송 실패·버퍼 초과가 응답 경로를 절대 막거나 깨뜨리지 않게, 모든 오류를 안에서 삼키고 로그만 남긴다.
// 전송이 실패하면 잠시(retryDelayMs) 뒤 같은 묶음을 한 번만 더 보내고, 또 실패하면 버리되 run_id 를 로그에 남긴다(WP-2235).
// API upsert 가 (tenant_id, run_id) 로 합치므로 같은 묶음을 다시 보내도 중복되지 않아 재시도가 안전하다.
import axios from 'axios';

import { errorMessage } from './scope.js';
import type { AiRunRecord, AiRunSink } from './types.js';

export interface AiRunReporterOptions {
  /** 묶음을 API 로 보내는 함수. reject·동기 throw 모두 이 클래스가 처리한다. */
  send: (runs: AiRunRecord[]) => Promise<unknown>;
  /** 버퍼 상한 — 넘으면 가장 오래된 것부터 버린다. 기본 2000. */
  maxBuffer?: number;
  /** 이 건수에 닿으면 바로 비우기 시작한다. 기본 100. */
  batchSize?: number;
  /** 한 요청에 실을 최대 건수. 기본 500. */
  maxPerRequest?: number;
  /** 주기 비우기 간격(ms). 기본 2000. */
  intervalMs?: number;
  /** 전송 실패(5xx·429·네트워크 오류만 — 4xx 는 재시도 없이 바로 버린다) 뒤 한 번 더 보내기 전 대기(ms). 기본 500. 연결 거부·5xx 처럼 빨리 실패하면 종료 때 flush 상한(5초) 안에 재시도까지 들지만, API 가 응답하지 않아 요청 타임아웃(10초)까지 매달리면 재시도 전에 상한이 끝난다. */
  retryDelayMs?: number;
  /** 경고 로그 — 기본 console.warn. */
  log?: (m: string) => void;
}

/** 버린 묶음 경고에 적는 run_id 최대 개수 — 로그 한 줄이 너무 길어지지 않게. */
const MAX_LOGGED_RUN_IDS = 50;

/** 오류의 HTTP 상태 — axios 응답 오류가 아니거나(네트워크 오류·타임아웃 등) 응답이 없으면 undefined. */
function httpStatusOf(e: unknown): number | undefined {
  return axios.isAxiosError(e) ? e.response?.status : undefined;
}

/**
 * 다시 보낼 가치가 있는 오류(HTTP 상태, 응답 없으면 undefined)인가 (WP-2235). 4xx(400 검증·401/403 인증 등)는 같은 묶음을 다시 보내도 똑같이 실패하므로 제외하고,
 * 응답이 없는 오류(네트워크·타임아웃)와 5xx·429 처럼 잠시 뒤 나을 수 있는 오류만 재시도한다.
 */
function isRetryable(status: number | undefined): boolean {
  return status === undefined || status >= 500 || status === 429;
}

export class AiRunReporter implements AiRunSink {
  private buffer: AiRunRecord[] = [];
  private timer: NodeJS.Timeout | undefined;
  /** 진행 중인 flush — 동시 호출이 같은 레코드를 두 번 보내지 않게 재사용한다. */
  private flushing: Promise<void> | undefined;
  /** 직전 flush 이후 상한 초과로 버린 건수 — 레코드마다 경고하면 폭주 때 로그가 넘쳐 flush 주기마다 한 번만 알린다. */
  private overflowDropped = 0;

  private readonly send: (runs: AiRunRecord[]) => Promise<unknown>;
  private readonly maxBuffer: number;
  private readonly batchSize: number;
  private readonly maxPerRequest: number;
  private readonly intervalMs: number;
  private readonly retryDelayMs: number;
  private readonly log: (m: string) => void;

  constructor(opts: AiRunReporterOptions) {
    this.send = opts.send;
    this.maxBuffer = opts.maxBuffer ?? 2000;
    this.batchSize = opts.batchSize ?? 100;
    this.maxPerRequest = opts.maxPerRequest ?? 500;
    this.intervalMs = opts.intervalMs ?? 2000;
    this.retryDelayMs = opts.retryDelayMs ?? 500;
    this.log = opts.log ?? ((m) => console.warn(m));
  }

  /** 버퍼에 쌓인 건수. */
  get size(): number {
    return this.buffer.length;
  }

  /** 레코드를 버퍼에 넣는다. 테넌트를 모르면 API 가 받지 않으므로 넣지 않는다. 절대 throw·대기하지 않는다. */
  enqueue(record: AiRunRecord): void {
    try {
      if (record.tenantId == null) return;
      this.buffer.push(record);
      if (this.buffer.length > this.maxBuffer) {
        this.buffer.shift();
        this.overflowDropped++;
      }
      if (this.buffer.length >= this.batchSize && !this.flushing) void this.flush();
    } catch {
      // 기록은 부가 기능 — 응답 경로에 영향 없게 삼킨다.
    }
  }

  /** 버퍼가 빌 때까지 maxPerRequest 건씩 보낸다. 동시에 하나만 돌고, 진행 중이면 그 promise 를 쓴다. throw 하지 않는다. */
  async flush(): Promise<void> {
    // 보낼 것도 진행 중인 것도 없으면 빈 drain 을 만들지 않는다.
    if (this.buffer.length === 0 && !this.flushing) return;
    // 진행 중 flush 가 끝난 직후 finally 가 flushing 을 비우기 전 틈에 들어온 레코드가 남을 수 있어,
    // 버퍼가 빌 때까지 다시 돈다 — 종료 때 flush() 한 번이 모든 것을 보내도록 보장한다(WP-1828).
    do {
      if (!this.flushing) {
        this.flushing = this.drain().finally(() => {
          this.flushing = undefined;
        });
      }
      await this.flushing;
    } while (this.buffer.length > 0);
  }

  /** log 가 throw 해도 flush 가 reject 되지 않게 감싼다. */
  private warn(m: string): void {
    try {
      this.log(m);
    } catch {
      // 로그 실패는 무시한다.
    }
  }

  private async drain(): Promise<void> {
    if (this.overflowDropped > 0) {
      const n = this.overflowDropped;
      this.overflowDropped = 0;
      this.warn(`[ai-run] 버퍼 상한(${this.maxBuffer}) 초과로 오래된 기록 ${n}건을 버렸다`);
    }
    while (this.buffer.length > 0) {
      const batch = this.buffer.splice(0, this.maxPerRequest);
      try {
        await this.sendWithRetry(batch);
      } catch (e) {
        // sendWithRetry 가 버림 사유를 메시지에 담아 던진다 — 묶음을 버리고 run_id 를 남긴다.
        this.warnDropped(batch, errorMessage(e));
      }
    }
  }

  /**
   * 한 묶음을 보낸다 — 성공하면 끝, 4xx 는 재시도 없이, 일시 오류(배포 중 API 재기동 등)는 retryDelayMs 뒤 한 번 더 보낸다.
   * upsert 가 합치므로 중복 전송이 안전하다. 끝내 실패하면 경고에 쓸 사유(두 오류 포함)를 메시지로 담아 던진다.
   */
  private async sendWithRetry(batch: AiRunRecord[]): Promise<void> {
    try {
      await this.send(batch);
      return;
    } catch (first) {
      const status = httpStatusOf(first);
      if (!isRetryable(status)) {
        throw new Error(`재시도 없이(HTTP ${status}): ${errorMessage(first)}`);
      }
      await this.sleep(this.retryDelayMs);
      try {
        await this.send(batch);
      } catch (retry) {
        // 첫 오류가 사라지지 않게 두 오류를 함께 남긴다.
        throw new Error(`재시도 1회 뒤: 첫 시도: ${errorMessage(first)}, 재시도: ${errorMessage(retry)}`);
      }
    }
  }

  /** 버린 묶음 경고 — 나중에 추적할 수 있게 run_id 를 최대 50개까지 남긴다. */
  private warnDropped(batch: AiRunRecord[], why: string): void {
    const ids = batch.slice(0, MAX_LOGGED_RUN_IDS).map((x) => x.runId).join(', ');
    const rest = batch.length - MAX_LOGGED_RUN_IDS;
    this.warn(`[ai-run] 기록 ${batch.length}건 전송 실패(${why}), 버림 — run_id: ${ids}${rest > 0 ? ` 외 ${rest}건` : ''}`);
  }

  /** 재시도 대기 — 타이머를 unref 해 종료를 막지 않는다. */
  private sleep(ms: number): Promise<void> {
    return new Promise((resolve) => {
      setTimeout(resolve, ms).unref();
    });
  }

  /** 주기 비우기를 시작한다. unref 해 이 타이머가 프로세스 종료를 막지 않게 한다. */
  start(): void {
    if (this.timer) return;
    this.timer = setInterval(() => void this.flush(), this.intervalMs);
    this.timer.unref();
  }

  /** 주기 비우기를 멈춘다. */
  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = undefined;
  }
}
