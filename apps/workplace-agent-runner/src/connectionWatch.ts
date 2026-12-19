// Works 접속 감시(WP-3034) — Pod 는 Ready 인데 AI 가 Works 에서 활동하지 않는 경우를 알아채 한 번 다시 띄우고, 그래도 안 되면 실패로 알린다.
// 「활동」은 서버가 desired 의 lastSeenAt 에 모아 준다 — 이벤트 연결(SSE)·하트비트 중 늦은 것(이벤트 연결만 끊기고 MCP 로 일하는 AI 를 지우지 않게).
// 진행 보고(작업 행 updated_at)는 서버 경로도 갱신해 죽은 AI 가 살아 보이므로 넣지 않는다.
// 판단만 하는 순수 상태 기계다(k8s·Works 를 부르지 않는다). 언제 부르고 무엇을 하는지는 reconciler 가 정한다.
import type { ObservedConnection } from './works/client.js';

/**
 * 회복 판정 여유(ms) — 다시 띄운 뒤 `lastSeenAt` 이 다시 띄운 시각보다 이만큼 넘게 늦어야 새 접속으로 본다.
 * 지워진 옛 Pod 의 마지막 접속 기록은 연결이 끊긴 뒤 최대 1분 뒤에 한 번 더 적히므로, 여유 없이 견주면 그 늦은 기록을 회복으로 오인한다.
 */
export const RECOVERY_MARGIN_MS = 120_000;

/** 감시 기준(ms) — 둘 중 하나라도 0 이면 감시를 끈다. */
export interface ConnectionWatchConfig {
  /** Ready 인 Pod 가 이만큼 접속하지 않으면 한 번 다시 띄운다. */
  reconnectAfterMs: number;
  /** 다시 띄운 뒤 이만큼 안에도 접속하지 않으면 실패로 본다. */
  connectFailAfterMs: number;
}

/** 한 AI 를 한 회차 판정하는 데 필요한 입력. */
export interface WatchInput {
  /** desired 의 generation — 사람이 다시 시작하면 바뀌고, 그러면 옛 기억을 버린다. */
  generation: number;
  /** Pod 가 Ready 가 된 시각(ActualAgent.pod.readySince) — 없으면 아직 Ready 가 아니라 다시 띄우지 않는다. */
  readySince: Date | undefined;
  /** 이번 회차 할 일이 「generation 이 같아 그대로 둠(keep)」일 때만 true — 다른 이유로 Pod 를 만지는 중이면 거기에 맡긴다. */
  restartable: boolean;
  /**
   * Works 가 본 AI 의 마지막 활동 시각(ISO — 이벤트 연결·하트비트 중 늦은 것). undefined 는 「옛 서버라 모름」(감시하지 않는다),
   * null 은 「접속·활동 기록이 한 번도 없음」 — 이벤트 연결이 없는 이미지와 고장 난 Pod 를 가를 수 없어 다시 띄우지 않는다(그런 AI 는 배정에서 이미 접속 끊김이다).
   */
  lastSeenAt: string | null | undefined;
}

/** AI 한 명의 감시 기억 — 다시 띄운 때(ms)와, 그 뒤 실패로 정한 때(ms). */
interface WatchState {
  generation: number;
  restartedAt: number;
  failedAt?: number;
}

/**
 * AI 별 Works 접속 감시. 규칙은 {@link judge} 에 순서대로 적혀 있다.
 *
 * 한계(받아들인 것):
 * - **한 번만**: 같은 generation 에서는 다시 띄운 기억({@link commitRestart})이 남아 있는 동안 두 번 다시 띄우지 않는다. 실패 뒤에도 접속이 없으면 알리기만 한다.
 *   Pod 삭제가 실패한 회차는 기억이 없어 다음 회차에 다시 시도한다(삭제에 성공해야만 한 번으로 센다).
 * - **옛 Pod 의 늦은 기록**: 지워진 Pod 가 끊긴 뒤 남긴 접속 기록은 {@link RECOVERY_MARGIN_MS} 안이면 회복으로 치지 않는다.
 * - **runner 재시작 시 사라짐**: 기억은 메모리뿐이라 runner 가 다시 뜨면 처음부터 센다 — 활동이 끊긴 AI 는 시작 뒤 30분이 지나 한 번 더 다시 뜨고
 *   15분 뒤 다시 실패로 알려진다(시작 시각이 worksReachableSince 라 시작 직후 한꺼번에 다시 뜨지는 않는다).
 * - **기록 없음은 두지 않음**: 활동 기록이 한 번도 없는(lastSeenAt=null) AI 는 다시 띄우지 않는다 — 처음부터 접속하지 못하는 고장은 잡지 못한다.
 */
export class ConnectionWatch {
  private readonly states = new Map<number, WatchState>();
  /**
   * Works 장애 보호 기준 시각 — runner 시작 시각, 그리고 getDesired 가 실패한 뒤 처음 성공한 시각({@link noteDesiredFetch}). Works·DB 가
   * 멈췄다 돌아온 첫 회차에 AI 들이 한꺼번에 접속하지 못한 것처럼 보여도 곧바로 다시 띄우지 않게, 기준 시각을 이 시각 이후로 잡는다
   * (Pod 의 이벤트 연결이 다시 붙을 시간을 준다).
   */
  private worksReachableSince: Date;
  /** 마지막 getDesired 가 실패했는지 — 다음 성공 때 {@link worksReachableSince} 를 새로 잡는다. */
  private desiredFailing = false;

  /** @param startedAt runner(감시)가 시작한 시각 — 장애 보호의 처음 기준 시각이다. */
  constructor(
    private readonly cfg: ConnectionWatchConfig,
    startedAt: Date,
  ) {
    this.worksReachableSince = startedAt;
  }

  /** 감시 기능이 켜져 있는지 — 두 기준이 모두 0 보다 클 때만. */
  get enabled(): boolean {
    return this.cfg.reconnectAfterMs > 0 && this.cfg.connectFailAfterMs > 0;
  }

  /**
   * 한 AI 를 한 회차 판정한다. 순서:
   * 1. 감시가 꺼졌거나 `lastSeenAt` 이 undefined(옛 서버)면 기억을 지우고 아무것도 하지 않는다.
   * 2. 기억의 generation 이 다르면(사람이 다시 시작함) 기억을 지우고 아래 「기억 없음」 판정으로 간다.
   * 3. 기억이 있으면: 다시 띄운 뒤 새 접속이 보이면(여유 지남) 회복으로 지우고, 아니면 실패 시각을 정하고(한 번), 다시 띄우지는 않는다.
   * 4. 기억이 없으면: 활동 기록(lastSeenAt)이 없으면(null·읽을 수 없음) 아무것도 하지 않는다. 있으면 다시 띄울 수 있는 때(restartable)에
   *    Ready 가 된 지 reconnectAfterMs 가 지났고 그동안 활동이 없으면(기준 시각 = max(readySince, lastSeenAt, worksReachableSince)) 'restart' 를 돌려준다. **기억은 만들지 않는다** — Pod 를 실제로 지운 뒤에
   *    {@link commitRestart} 로 적는다(지우기 전에 적으면 삭제가 실패해도 「다시 띄웠다」고 알리고 다시 시도하지도 않는다).
   */
  judge(agentUserId: number, input: WatchInput, now: Date): 'restart' | 'none' {
    if (!this.enabled || input.lastSeenAt === undefined) {
      this.states.delete(agentUserId);
      return 'none';
    }
    const nowMs = now.getTime();
    let state = this.states.get(agentUserId);
    if (state && state.generation !== input.generation) {
      this.states.delete(agentUserId);
      state = undefined;
    }
    // 읽을 수 없는 시각은 「기록 없음」으로 본다
    const lastSeenMs = input.lastSeenAt === null ? Number.NaN : Date.parse(input.lastSeenAt);
    const lastSeen = Number.isNaN(lastSeenMs) ? undefined : lastSeenMs;

    if (state) {
      if (lastSeen !== undefined && lastSeen - state.restartedAt > RECOVERY_MARGIN_MS) {
        this.states.delete(agentUserId);
        return 'none';
      }
      if (state.failedAt === undefined && nowMs - state.restartedAt >= this.cfg.connectFailAfterMs) state.failedAt = nowMs;
      return 'none';
    }

    // 기록이 한 번도 없으면 다시 띄우지 않는다 — 이벤트 연결이 없는 이미지와 고장 난 Pod 를 가를 수 없다(다시 띄운 뒤의 실패 시계는 위에서 그대로 돈다).
    if (!input.restartable || !input.readySince || lastSeen === undefined) return 'none';
    const reference = Math.max(input.readySince.getTime(), lastSeen, this.worksReachableSince.getTime());
    if (nowMs - reference < this.cfg.reconnectAfterMs) return 'none';
    return 'restart';
  }

  /**
   * 다시 띄우기를 실제로 했다고 적는다 — reconciler 가 Pod 삭제에 성공한 직후 부른다. 이때부터 같은 generation 에서는 더 띄우지 않고
   * {@link report} 가 RESTARTING 을 싣고 실패 시계가 돈다. 삭제가 실패했거나 이번 회차가 끊겨 부르지 못했으면 기억이 없으므로
   * 다음 회차 {@link judge} 가 다시 'restart' 를 돌려준다(한 번만 — 적은 뒤에는 되풀이하지 않는다).
   */
  commitRestart(agentUserId: number, generation: number, now: Date): void {
    this.states.set(agentUserId, { generation, restartedAt: now.getTime() });
  }

  /**
   * getDesired 결과를 적는다(Works 장애 보호) — 실패하면 Works 가 멈춘 동안은 AI 의 접속도 못 본 것이라 감시가 믿을 수 없으므로 표시만 해 두고,
   * 그 뒤 처음 성공한 때 기준 시각을 새로 잡는다. 이어서 성공하는 동안에는 기준 시각을 건드리지 않는다.
   */
  noteDesiredFetch(ok: boolean, now: Date): void {
    if (!ok) {
      this.desiredFailing = true;
      return;
    }
    if (this.desiredFailing) {
      this.worksReachableSince = now;
      this.desiredFailing = false;
    }
  }

  /** desired 에서 빠진 AI 의 기억을 버린다 — 다시 들어오면 처음부터 센다. 호출자가 이미 가진 id 맵·집합을 그대로 넘긴다(`has` 만 쓴다). */
  retain(desired: { has(agentUserId: number): boolean }): void {
    for (const id of [...this.states.keys()]) if (!desired.has(id)) this.states.delete(id);
  }

  /**
   * 관찰 보고에 실을 접속 상태. 기억이 없거나 generation 이 다르면(옛 기억) undefined — 사람이 다시 시작한 뒤 옛 CONNECT_FAILED 를 다시 알리지 않는다.
   * 실패면 CONNECT_FAILED(since = 실패로 정한 때), 아니면 RESTARTING(since = 다시 띄운 때).
   */
  report(agentUserId: number, generation: number): { connection: ObservedConnection; connectionSince: string; message: string } | undefined {
    const state = this.states.get(agentUserId);
    if (!state || state.generation !== generation) return undefined;
    if (state.failedAt !== undefined) {
      return {
        connection: 'CONNECT_FAILED',
        connectionSince: new Date(state.failedAt).toISOString(),
        message: `다시 띄운 뒤 ${this.cfg.connectFailAfterMs / 60_000}분 동안 Works 에 접속하지 않았습니다`,
      };
    }
    return {
      connection: 'RESTARTING',
      connectionSince: new Date(state.restartedAt).toISOString(),
      message: `Works 접속이 ${this.cfg.reconnectAfterMs / 60_000}분 넘게 없어 작업 공간을 다시 띄웠습니다`,
    };
  }
}
