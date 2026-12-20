// 조정 — desired 를 받아 planReconcile 대로 Pod·PVC·Secret·ConfigMap 을 맞추고, 관찰 상태를 보고한다.
// 메모리에 들고 있는 것은 「마지막 desired」·「AI 별 실패 사유」·「AI 별 연속 끝남 기록(WP-1501)」·「끝난 Pod 알림(WP-1794)」·「디스크 예약 생략 기록(WP-2359)」과 노드 디스크(WP-2361)의
// 「아직 못 보낸 디스크 축출 기록·측정」·「마지막 측정 시각」뿐이다. 받은 키·STOPPED 미보고 같은 기록은 모두 클러스터(Secret 어노테이션·남은 ConfigMap)에 있어
// runner 가 언제 다시 떠도 같은 판단을 한다(연속 끝남 기록은 재시작하면 0 부터, 못 보낸 축출 기록·측정은 재시작하면 사라진다).
import type { V1Pod, V1Secret } from '@kubernetes/client-node';
import type { RunnerConfig } from './config.js';
import { ClusterError, isAbortCause, type ClusterApi, type ManagedKind, type ManagedResources, type PodUsage } from './k8s/cluster.js';
import {
  ANN_AGENT_KEY_ID,
  ANN_AGENT_KEY_ROTATE_AFTER,
  ANN_CLAUDE_VERSION,
  ANN_LOGIN_REVISION,
  ANN_LOGIN_VERSION,
  ANN_REPO_HOSTS,
  ANN_REPOS_VERSION,
  ANN_DISK_REQUEST,
  ANN_WORK_NODE,
  DISK_REQUEST_SKIPPED,
  SECRET_AGENT_KEY,
  SECRET_CLAUDE_TOKEN,
  SECRET_LOGIN_INFO,
  SECRET_REPO_PREFIX,
  formatRepoHosts,
  repoSecretKey,
  type RepoMount,
  buildAgentResources,
  buildAgentSecret,
  configMapName,
  podName,
  pvcName,
  secretName,
  type AgentContext,
} from './k8s/manifest.js';
import { maxRequests, podRequests, quotaCapacity, quotaReason, type AiUsage, type PodRequests } from './k8s/quota.js';
import {
  buildLeftoverConfigMap,
  buildSweepPod,
  buildMovedConfigMap,
  buildMovedSweepPod,
  collectLeftovers,
  workNodeById,
  leftoverMarks,
  LEFTOVER_LABEL,
  leftoverName,
  movedName,
  planLeftovers,
  planMovedNodes,
  sweepPodName,
  SWEEP_PENDING_WAIT_MS,
  type Leftover,
  type LeftoverAction,
  type LeftoverMarks,
} from './leftover.js';
import {
  duCommand,
  labelAgentId,
  MAX_NODE_DISKS,
  MAX_PRESSURE_AGENTS,
  parseDf,
  parseDuKb,
  pressureSignals,
  probePaths,
  probePods,
  topAgents,
  type DfResult,
  type ObservedNodeDisk,
  type PressureAgent,
} from './k8s/nodeDisk.js';
import { ConnectionWatch } from './connectionWatch.js';
import { clip, formatNoticeTime, isWithinNoticeWindow, toObserved } from './observe.js';
import {
  checkImages,
  collectActual,
  emptyActual,
  needsDiskSkip,
  ownedByLocation,
  planReconcile,
  workNodeLost,
  stampNodeLost,
  type NodeLostSeen,
  REASON_NO_POD,
  pinnedNodeOf,
  REASON_CONNECTION_LOST,
  REASON_DISK_BUDGET,
  REASON_GENERATION_MATCHES,
  REASON_POD_FINISHED,
  REASON_WORK_NODE_LOST,
  type Action,
  type ActualAgent,
} from './plan.js';
import { refVersion, secretFetches } from './secrets.js';
import { reconcileModelProbes } from './model-probe.js';
import type { PodCommand } from './screen.js';
import type { ObservedQuota, RunnerDesired, RunnerDesiredAgent, RunnerObservedAgent, WorksClient } from './works/client.js';
import type { Logger } from './works/events.js';

/** 관찰 보고 한 번에 실을 수 있는 최대 AI 수(Works 제한). */
const OBSERVED_BATCH = 200;
/** AI 별 조정을 동시에 몇 명까지 — AI 끼리는 독립이라 나눠 돌리되 API 서버를 한꺼번에 두드리지 않게. */
const CONCURRENCY = 4;
/** du 한 번의 제한 시간(ms) — 큰 작업 폴더(/work)는 10초 안에 다 못 센다(WP-2361). df 는 capture 기본값(10초). */
const DU_TIMEOUT_MS = 60_000;
/** 기록을 둔 채 돌아온 AI 의 떠난 기록(left-at)을 다시 쓰는 최소 간격(WP-3002) — 회차마다 apply·로그가 쌓이지 않게 1시간 넘게 묵었을 때만. */
const KEEP_RECORD_REFRESH_MS = 3_600_000;
/** Pod 안에서 du 를 끝내는 시간(초) — capture 시간 초과보다 조금 짧게 두어 결과가 시간 안에 돌아오고 du 가 Pod 에 남지 않게. */
const DU_LIMIT_SECONDS = DU_TIMEOUT_MS / 1000 - 5;
const NON_ANTHROPIC_MESSAGE = 'Claude Code 템플릿은 Anthropic 연결만 씁니다';

/**
 * 남은 일이 있을 때 다음 회차를 언제 볼지.
 * - soon: 일시 오류·키 받기 실패·STOPPED 보고 실패 — 곧 다시 시도한다
 * - wait: 지우는 중인 Pod·PVC 가 사라지기만 기다린다 — 클러스터가 할 일이라 조금 느긋하게
 * - later: 클러스터가 apply·delete 를 거절함(쿼터·PodSecurity·검증) — 다시 보내도 대개 같은 답이라 늦게.
 *   쿼터가 풀리는 것처럼 저절로 나으면 그 회차에 그대로 만든다.
 */
export type Retry = 'soon' | 'wait' | 'later';

/** Retry 별 다음 회차까지의 간격. 여러 AI 의 결과를 합칠 때는 짧은 쪽이 이긴다({@link sooner}). */
export const RETRY_MS: Record<Retry, number> = { soon: 5_000, wait: 15_000, later: 30_000 };
/** desired·목록 조회 자체가 실패했을 때 다음 회차까지. */
export const RETRY_ON_ERROR_MS = 30_000;

/** 조정 한 회차의 제한 시간(WP-2409) — 멈춘 Works·k8s 호출이 있어도 회차가 이 안에 끝나, 루프가 얼지 않고 {@link RETRY_ON_ERROR_MS} 뒤 다시 돈다. */
export const ROUND_TIMEOUT_MS = 300_000;

/** 받은 AI 키를 적는 Secret 쓰기가 회차가 끊긴 뒤 더 기다리는 시간(ms, WP-2409) — 끊기지 않은 회차에서는 끊지 않는다({@link abortLater}). */
const SECRET_WRITE_TIMEOUT_MS = 10_000;
/**
 * 끊긴 회차가 끝나기를 기다리는 최대 시간(WP-2409). 끊긴 뒤에도 마저 끝내는 일의 최악 — 회차 끊개를 받지 않는 키 발급 요청(Works HTTP 10초)
 * 뒤 받은 키 쓰기({@link SECRET_WRITE_TIMEOUT_MS}, {@link abortLater} 로 끊긴 때부터 다시 잰다) — 보다 길게 둬, 다음 회차가 키를 또 회전시키지 않게.
 */
export const ABANDON_GRACE_MS = 25_000;

/**
 * signal 이 끊긴 뒤 ms 가 지나서야 끊기는 signal(WP-2409) — 받은 AI 키 쓰기처럼 회차가 끊겨도 마저 끝내야 하는 짧은 일에 쓴다.
 * signal 이 끊기지 않으면 끊기지 않는다(정상 경로 그대로). 다 쓰면 dispose 로 리스너·타이머를 거둔다.
 */
export function abortLater(signal: AbortSignal, ms: number): { signal: AbortSignal; dispose: () => void } {
  const controller = new AbortController();
  let timer: NodeJS.Timeout | undefined;
  const onAbort = () => {
    timer = setTimeout(() => controller.abort(signal.reason), ms);
  };
  if (signal.aborted) onAbort();
  else signal.addEventListener('abort', onAbort, { once: true });
  return {
    signal: controller.signal,
    dispose: () => {
      signal.removeEventListener('abort', onAbort);
      clearTimeout(timer);
    },
  };
}

/** 회차 제한 시간 초과 사유 — 60000 의 배수면 분, 아니면 초(테스트가 주입하는 짧은 값). */
export function roundTimeoutMessage(ms: number): string {
  const span = ms % 60_000 === 0 ? `${ms / 60_000}분` : `${Math.ceil(ms / 1000)}초`;
  return `조정 회차가 ${span} 안에 끝나지 않았습니다`;
}
/**
 * 조정 회차의 클러스터 목록 읽기 제한 시간(WP-2384) — 쿠버네티스 목록 호출이 영영 답하지 않으면 회차가 끝나지 않아
 * {@link ReconcileLoop} 가 running 에 걸린 채 이후 트리거를 모두 합쳐 버리고 다음 예약도 못 한다. 이 시간이 지나면 끊고 회차를 오류로 끝내
 * 루프가 {@link RETRY_ON_ERROR_MS} 뒤 다시 시도하게 한다.
 */
export const CLUSTER_READ_TIMEOUT_MS = 60_000;

/**
 * fn 에 제한 시간 신호(AbortSignal)를 넘겨 돌리고, ms 안에 끝나지 않으면 한국어 사유의 Error 를 reason 으로 abort 한다(WP-2384).
 * fn 이 signal 에 반응하면(이미 끊겼으면 즉시) 그 reason 으로 reject 한다. 끝나면 타이머를 지운다. 진짜 오류는 그대로 던진다.
 * signal 에 반응하지 않는 단계(요청을 보내기 전의 인증 플러그인 등 — 끊개는 요청 미들웨어에서야 걸린다)에서 멈춰도 부르는 쪽은
 * ms 뒤 같은 사유로 제어를 돌려받게 abort 와 경주시킨다(코드 리뷰 지적) — 늦게 끝난 fn 의 결과·오류는 버린다.
 * 문구의 초는 올림한다 — 1초 미만 제한 시간이 「0초」로 보이지 않게.
 * fn 이 동기로 던져도 finally 가 타이머를 지운다(리뷰 후속) — fn 호출을 try 안에서 한다.
 *
 * @param onAbandon 제한 시간으로 경주에서 진 fn 의 약속(아직 안 끝남)을 받는다 — 부르는 쪽이 버려진 읽기가 쌓이는지 센다(리뷰 후속).
 */
export async function withReadTimeout<T>(
  ms: number,
  what: string,
  fn: (signal: AbortSignal) => Promise<T>,
  onAbandon?: (late: Promise<T>) => void,
): Promise<T> {
  const controller = new AbortController();
  const reason = new Error(`쿠버네티스 ${what} 조회가 ${Math.ceil(ms / 1000)}초 안에 답하지 않았습니다`);
  let timer: ReturnType<typeof setTimeout> | undefined;
  let call: Promise<T> | undefined;
  // 제한 시간이 지나면 끊개를 끊고, signal 을 무시하는 fn 이어도 같은 사유로 reject 하는 쪽
  const timedOut = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      controller.abort(reason);
      // 부르는 쪽 콜백이 던져도 제어를 돌려받게 reject 를 먼저 한다
      reject(reason);
      if (call) onAbandon?.(call);
    }, ms);
  });
  try {
    // fn 이 동기로 던지면 여기서 finally 로 가 타이머가 지워진다 — timedOut 은 영영 거부되지 않아 처리되지 않은 거부도 없다
    call = fn(controller.signal);
    // 경주에서 진 fn 이 뒤늦게 실패해도 처리되지 않은 거부로 남지 않게 삼킨다(경주 결과는 아래 race 가 낸다)
    call.catch(() => {});
    return await Promise.race([call, timedOut]);
  } finally {
    clearTimeout(timer);
  }
}

/**
 * 끝나 버린 Pod 를 다시 만들기 전 기다릴 간격(WP-1501) — 연속으로 다시 만든 횟수(앞서 끝나 다시 만든 수)로 고르고 마지막 값에서 멈춘다.
 * 첫 번째는 바로(노드 재시작 뒤 1분 안 회복), 그 뒤 30초·1분·2분·5분. DinD emptyDir sizeLimit 초과·노드 압박으로 계속 쫓겨나는(Evicted) AI 가
 * 끝없이 바로 다시 떠 노드를 흔들지 않게. 간격은 마지막으로 다시 만든(끝난 Pod 를 지운) 때부터 잰다.
 * 기다리는 동안 조정은 Works 를 다시 부르지 않고(재시도 없음), 클러스터 다시 보기가 간격이 지난 뒤 조정을 깨운다 — 그래서 실제 간격은 최대 CLUSTER_CHECK_SECONDS 만큼 늦다.
 */
export const FINISH_BACKOFF_MS = [0, 30_000, 60_000, 120_000, 300_000] as const;
/** 연속으로 이만큼 다시 만들었으면 FAILED(끝난 사유)로 관리자에게 알린다 — 한두 번은 노드 재시작으로 흔하고, 세 번째부터는 스스로 낫지 않는 문제로 본다. */
export const FINISH_FAIL_AFTER = 3;
/**
 * 새 Pod 가 Ready 로 이만큼 떠 있으면 연속 끝남 기록을 지운다. 10분 — 쫓겨남은 대개 작업이 디스크를 채우는 몇 분 안에 다시 오고,
 * 너무 길면 한참 전 일로 첫 회복이 늦어진다. 이보다 오래 떠 있다 쫓겨나는 AI 는 매번 0 부터라 실패로 알리지 못한다(알려진 한계).
 */
export const FINISH_STABLE_MS = 10 * 60_000;

/** AI 하나의 연속 끝남 기록 — count: 연속으로 끝난 Pod 를 지운 수, lastAt: 마지막으로 지운 때(ms), generation: 그때의 desired generation. */
interface FinishLoop {
  count: number;
  lastAt: number;
  generation: number;
  /** 마지막으로 끝난 Pod 의 사유(podFinishReason). */
  reason: string;
}

/**
 * 끝나 지우고 다시 띄운 Pod 의 알림(WP-1794) — reason: 끝난 사유, at: 알린 때(ms), generation: 그때의 desired generation.
 * finishLoops 와 따로 둔다 — 새 Pod 가 안정돼 연속 끝남 기록이 지워져도 사람이 볼 수 있게 {@link RESTART_NOTICE_MS}(6시간) 동안 남긴다.
 */
interface FinishNotice {
  reason: string;
  at: number;
  generation: number;
}

/**
 * 고정 노드가 사라져 고정을 풀고 다시 띄운 알림(WP-3012) — node: 사라진 옛 노드, at: 알린 때(ms), generation: 그때의 desired generation.
 * finishNotices 와 같은 수명(generation 이 바뀌거나 {@link RESTART_NOTICE_MS}(6시간)이 지나면 지운다). 메모리뿐이라 runner 재시작 시 사라진다.
 */
interface NodeLostNotice {
  node: string;
  at: number;
  generation: number;
}

/**
 * 작업 폴더를 지운 알림(WP-2358) — at: 지운 때(ms), node: 폴더가 있던 노드, freedKib: 해방한 용량(모르면 undefined).
 * AI 가 desired 에도 클러스터에도 없어 관찰 보고에 실릴 곳이 없으므로 STOPPED 로 한 번 싣는다. 실린 묶음이 받아들여지면 버리고(매 보고에 되풀이하면
 * 다른 위치로 옮긴 AI 의 그 위치 STOPPING 보고와 번갈아 보인다), 보내지 못하면 다음 보고에 다시 싣는다 — 받아들여지지 못한 채 {@link RESTART_NOTICE_MS}(6시간)이 지나면 버린다.
 */
interface SweepNotice {
  at: number;
  node: string;
  freedKib: number | undefined;
}

/** sweepLeftovers 가 한 회차에 하는 일의 종류 — planLeftovers 의 판정에 「기록 없는 정리 Pod 치우기(orphan)」를 더한 것. */
type SweepTaskKind = LeftoverAction['kind'] | 'orphan' | 'moved-cancel' | 'moved-stop' | 'moved-sweep' | 'moved-finish' | 'moved-retry' | 'moved-wait' | 'moved-orphan';

/** sweepLeftovers 한 건의 실패 처리 표시 — kind 목록을 공용 catch 에 나열하지 않게 할 일이 스스로 말한다. */
interface SweepTaskOpts {
  /** 실패했을 때 그 AI 를 이번 회차 조정에서 뺄지(정리 Pod 가 아직 돌 수 있어 AI 와 겹칠 수 있으면 true). */
  holdOnFailure?: () => boolean;
  /** 정리 Pod 를 목록 때 resourceVersion 전제 조건으로 지우는 일 — 409 는 실패가 아니라 목록 뒤 Pod 가 바뀐 것이다(WP-3016). */
  podPrecondition?: true;
}

/** KiB 를 읽기 쉬운 크기로 — 1MiB 미만은 KiB, 1GiB 미만은 MiB, 그 이상은 GiB(소수 한 자리). */
function formatKib(kib: number): string {
  if (kib < 1024) return `${kib} KiB`;
  if (kib < 1024 * 1024) return `${(kib / 1024).toFixed(1)} MiB`;
  return `${(kib / 1024 / 1024).toFixed(1)} GiB`;
}

/** 두 재시도 중 더 빨리 다시 봐야 하는 쪽(없으면 다른 쪽). */
export function sooner(a: Retry | undefined, b: Retry | undefined): Retry | undefined {
  if (!a || !b) return a ?? b;
  return RETRY_MS[a] <= RETRY_MS[b] ? a : b;
}

export interface ReconcileResult {
  /** 곧 다시 볼 일이 남았으면 언제 볼지 — 없으면 desired 의 주기 조회에 맡긴다. */
  retry?: Retry;
  /** desired 가 알려 준 주기 조회 간격. */
  pollIntervalSeconds: number;
}

export interface ReconcilerDeps {
  cluster: ClusterApi;
  works: WorksClient;
  cfg: RunnerConfig;
  now?: () => Date;
  log: Logger;
  /** Pod 에서 df·du 를 돌리는 실행기(WP-2361) — 없으면 노드 디스크 사용률은 재지 않고 압박 신호만 보고한다. */
  podCommand?: PodCommand;
  /** 조정 회차의 클러스터 목록 읽기 제한 시간(ms, WP-2384) — 기본 {@link CLUSTER_READ_TIMEOUT_MS}. */
  clusterReadTimeoutMs?: number;
}

/**
 * Secret 준비 결과 — ok 면 agent-key 가 Secret 에 있다(Pod 를 만들어도 된다). claudeVersion·loginVersion 은 지금 Secret 에 적힌
 * 모델 연결·로그인 정보 version(없으면 undefined) — Pod 어노테이션과 비교해 다르면 Pod 를 다시 만든다.
 */
type SecretState = { claudeVersion: string | undefined; loginVersion: string | undefined; repos: RepoMount; workNode: string | undefined };
type SecretOutcome = ({ ok: true } & SecretState) | { ok: false; message?: string };

/**
 * 알림 맵에서 낡은 알림을 지운다 — desired 에서 빠졌거나 generation 이 바뀌었거나(다른 Pod 다) {@link RESTART_NOTICE_MS} 가 지난 것.
 * finishNotices·nodeLostNotices 가 같은 수명이라 함께 쓴다.
 */
function pruneNotices(notices: Map<number, { at: number; generation: number }>, generationById: Map<number, number>, now: number) {
  for (const [id, notice] of [...notices]) {
    if (generationById.get(id) !== notice.generation || !isWithinNoticeWindow(notice.at, now)) notices.delete(id);
  }
}

const errMessage = (e: unknown) => (e instanceof Error ? e.message : String(e));

function decodeData(secret: V1Secret | undefined): Record<string, string> {
  return Object.fromEntries(
    Object.entries(secret?.data ?? {}).map(([k, v]) => [k, Buffer.from(v, 'base64').toString('utf8')]),
  );
}

/** 같은 이름의 남의 리소스(runner 라벨 없음·다른 위치)가 있어 만들지 않을 때의 사유. */
const foreignMessage = (kind: ManagedKind, name: string) => `같은 이름의 리소스(${kind}/${name})가 이미 있어 만들지 않습니다`;

/**
 * 비밀값 version 이 Pod(만들 때 어노테이션에 넣은 것)와 Secret(지금) 사이에 다른지 — 없음 ↔ 값 포함도 다름이다.
 * 모델 연결 토큰·gh 로그인은 Pod 시작 때 고정되므로 등록·교체·폐기하면 Pod 를 다시 만들어야 반영된다.
 */
const versionChanged = (podVersion: string | undefined, secretVersion: string | undefined) =>
  (podVersion ?? null) !== (secretVersion ?? null);

/** items 를 limit 개씩 동시에 fn 에 넘기고 결과를 같은 순서로 돌려준다. fn 은 던지지 않아야 한다(부르는 쪽이 잡는다). */
async function mapLimit<T, R>(items: T[], limit: number, fn: (item: T) => Promise<R>): Promise<R[]> {
  const out = new Array<R>(items.length);
  let next = 0;
  const worker = async () => {
    while (next < items.length) {
      const i = next++;
      out[i] = await fn(items[i]!);
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  return out;
}

/** 한 회차 동안 AI 별 조정이 함께 보는 값. stops 는 STOPPED 를 모아 보낼 AI(회차 끝에 한 번에). */
interface Round {
  actualById: Map<number, ActualAgent>;
  desiredById: Map<number, RunnerDesiredAgent>;
  secretsByName: Map<string, V1Secret>;
  ctx: AgentContext;
  stops: ActualAgent[];
  /** 회차 처음 목록의 떠난 기록(AI id → 기록, WP-3002) — 돌아온 AI 의 Secret 에 work-node 가 없을 때 그 노드를 잇고, 정리 판정도 같은 목록을 쓴다. */
  leftovers: Map<number, Leftover>;
  /** 정리 Pod 가 이미 성공한 AI id — ensureSecret 이 이 AI 의 기록 노드를 잇지 않는다(WP-3002). */
  sweptIds: Set<number>;
  /** 회차 시각 — 끝난 Pod 기록 정리·조정 판정·디스크 예약 생략(5분)이 한 회차 안에서 같은 시각을 보게 한 번만 읽는다(WP-3002). */
  now: Date;
  /** 회차 끊개(WP-2409) — 제한 시간이 지나면 끊겨, AI 별 할 일이 멈춘 외부 호출을 거두고 새 일을 시작하지 않는다. */
  signal?: AbortSignal;
}

const sameRecord = (a: Record<string, string>, b: Record<string, string>) => {
  const ka = Object.keys(a);
  return ka.length === Object.keys(b).length && ka.every((k) => a[k] === b[k]);
};

/** 디스크 예약 생략 알림의 노드 부분(WP-2359) — 노드를 알면 '노드 <이름> ', 모르면 '노드 ' (이름 없이 문구만 어색하지 않게). */
function diskNodeText(pod: V1Pod): string {
  const node = pod.spec?.nodeName ?? pinnedNodeOf(pod);
  return node ? `노드 ${node} ` : '노드 ';
}

/**
 * 미뤄 둔 generation 인지(WP-2019) — 떠 있는 Pod 의 generation ≠ desired generation 이고 applyNow=false. 라벨이 없는(null) 옛 Pod 도
 * 다른 generation 으로 본다(plan.ts 와 같다). keep 이 Pod 를 갈지 않는 판정(swapPod)과, 그 generation 에서 난 실패에
 * failedGeneration 을 싣지 않는 판정이 이 한 함수를 쓴다 — 두 곳이 어긋나지 않게.
 * 끝나 버린 Pod(finished)·지워지는 중인 Pod(deleting)는 미루지 않는다 — 일하는 AI 가 없고 다음 Pod 는 applyNow 와 무관하게
 * desired generation 으로 뜨므로, 그 회차의 실패는 종류(Secret·클러스터 거절 등)와 무관하게 새 설정 실패로 싣는다(PR #1684 리뷰 후속).
 */
function isGenerationPending(agent: RunnerDesiredAgent, current: ActualAgent): boolean {
  return (
    current.pod !== undefined &&
    !current.pod.finished &&
    !current.pod.deleting &&
    current.pod.generation !== agent.generation &&
    !agent.applyNow
  );
}

/**
 * 관찰 보고에 새 설정 실패로 실을 generation(WP-2019) — 미뤄 둔 generation 의 실패면 null, 아니면 desired generation.
 * 판정 조건은 {@link isGenerationPending} 한 곳에만 둔다.
 */
function failedGenerationOf(agent: RunnerDesiredAgent, current: ActualAgent): number | null {
  return isGenerationPending(agent, current) ? null : agent.generation;
}

export class Reconciler {
  private readonly cluster: ClusterApi;
  private readonly works: WorksClient;
  private readonly cfg: RunnerConfig;
  private readonly now: () => Date;
  private readonly log: Logger;
  private readonly podCommand: PodCommand | undefined;
  /** 노드 디스크를 마지막으로 재 본 시각(ms, 측정을 시도한 때 — 실패해도 간격 뒤에 다시) — 없으면 아직 안 쟀다. */
  private lastNodeDiskAt: number | undefined;
  /** 뒤에서 도는 노드 디스크 측정(WP-2361) — 한 번에 하나만. 끝나면 비운다. */
  private measuringNodeDisks: Promise<void> | undefined;
  /**
   * 끝났지만 아직 관찰 보고에 실려 받아들여지지 않은 마지막 측정(OK·OVER 항목들)과 그 측정이 끝난 시각(ms) — 보낸 뒤 비우고, 새 측정이 끝나면 덮어쓴다.
   * 오래된 측정(측정 간격의 3배)은 싣지 않고 버린다 — Works 가 오래 멈췄다 돌아왔을 때 옛 OVER 가 지금 값처럼 실리지 않게.
   */
  private pendingNodeDisks: { entries: ObservedNodeDisk[]; at: number } | undefined;

  /** 마지막으로 받은 desired — 관찰 보고가 「보고할 AI」를 정할 때 쓴다. */
  private lastDesired: RunnerDesired | undefined;
  /**
   * AI 별 실패(허용 밖 이미지·이름 충돌·모델 연결 종류·클러스터 거절) — 관찰 보고에서 FAILED 로 덮는다.
   * - blocking: Works 쪽이 바뀌어야 낫는 실패(허용 밖 이미지·이름 충돌·모델 연결 종류)라 클러스터 다시 보기가 헛 조정을 깨우지 않게 뺀다.
   *   클러스터 거절(쿼터 등)은 저절로 나을 수 있어 넣지 않는다.
   * - rejectedGeneration: 클러스터가 Pod 만들기(create)를 거절한 실패(쿼터·PodSecurity·검증)에서 거절당한 그 회차의 desired generation.
   *   관찰 보고가 이 generation 으로 실패를 알린다(report 참고). 거절이 이어지는 동안 클러스터 다시 보기가 30초마다
   *   「Pod 없음」으로 조정을 깨우지 않게 뺀다. 재시도는 actionFailed 의 'later'(30초)가 맡는다.
   * - generation: 그 실패가 일어난 회차의 desired generation(WP-2019). 관찰 보고가 failedGeneration 으로 따로 싣는다 —
   *   옛 Pod 가 떠 있어 observedGeneration 이 옛 것이어도 Works 가 「새 설정 자체의 실패」를 알아보게.
   * 성공·clearFailure 때 지운다.
   */
  private readonly failures = new Map<number, { message: string; blocking: boolean; rejectedGeneration?: number; generation: number | null }>();
  /**
   * 디스크 예약을 생략해 다시 띄운 AI(WP-2359) — AI id → 생략한 desired generation. 같은 generation 의 create 에서만 예약을 뺀다
   * (generation 이 바뀌면 다시 예약을 시도). 메모리 맵이라 runner 재시작으로 사라지면 한 번 더 Pending 을 거친 뒤 다시 생략으로 수렴한다.
   */
  private readonly diskSkips = new Map<number, number>();
  /** AI 별 연속 끝남 기록(WP-1501) — failures 와 따로 둔다(reconcileDesired 가 할 일을 마치면 failures 를 지우므로). */
  private readonly finishLoops = new Map<number, FinishLoop>();
  /** AI 별 「끝나 다시 띄운 Pod」 알림(WP-1794) — 관찰 보고 message 에 6시간 싣는다. 메모리뿐이라 runner 재시작 시 사라진다. */
  private readonly finishNotices = new Map<number, FinishNotice>();
  /** AI 별 「고정 노드가 사라져 고정 없이 다시 띄운 Pod」 알림(WP-3012) — finishNotices 와 같은 수명으로 관찰 보고 message 에 6시간 싣는다. */
  private readonly nodeLostNotices = new Map<number, NodeLostNotice>();
  /**
   * AI 별 「고정 노드 없음」 문구를 처음 본 때(WP-3012) — 유예 5분을 여기서 센다(PodScheduled 조건 시각은 message 가 바뀌어도 그대로라 쓰지 않는다).
   * 조정 회차·관찰 보고·클러스터 다시 보기가 Pod 를 읽을 때마다 {@link stampNodeLost} 로 고친다. 메모리뿐이라 runner 재시작 시 처음부터 센다.
   */
  private readonly nodeLostSeen = new Map<number, NodeLostSeen>();
  /** AI 별 「작업 폴더를 지웠다」 알림(WP-2358) — 관찰 보고에 6시간 STOPPED 로 싣는다. 메모리뿐이라 runner 재시작 시 사라진다. */
  private readonly sweepNotices = new Map<number, SweepNotice>();
  /** 「기록을 둡니다」 로그를 이미 남긴 AI(WP-3002) — 기록을 두는 동안 회차마다 같은 로그가 쌓이지 않게 AI 마다 한 번만. 기록 ConfigMap 을 지우면 뺀다(메모리만). */
  private readonly keptRecordLogged = new Set<number>();
  /**
   * 총 기한을 넘겨 정리를 포기한 AI → 그때 기록에 있던 옛 노드(WP-3015 리뷰 3). ensureSecret 이 Secret 에 남은 옛 고정을 비우고,
   * Pod 가 그 옛 노드에서 물러날 때(없어짐·지워짐·다른 노드)까지 비운다 — 기록은 이미 지웠으니 새 Pod 가 반쯤 지워진 폴더에 앉지 않게.
   * 메모리뿐이라 runner 재시작 시 사라진다(재시작하면 기록도 없어 고정을 이어 잇지 않는다).
   */
  private readonly sweepGiveUp = new Map<number, string>();
  /**
   * AI 가 desired 로 (다시) 처음 본 시각(WP-3015 리뷰 7) — 정리 포기(giveUp) 기한을 「첫 증거로부터 1시간」이 아니라
   * 「증거·돌아온 시각 중 늦은 쪽부터 1시간」으로 잰다. 오래 떠있었다가 방금 돌아온 AI 를 바로 버리지 않기 위해서다.
   * 메모리뿐이라 runner 재시작 시 사라진다 — 재시작하면 돌아온 시각을 처음부터 다시 세므로 기한이 길어질 뿐 짧아지지 않는다.
   */
  private readonly desiredSince = new Map<number, Date>();
  /**
   * 조정이 지운 「임시 저장소 때문에 쫓겨난 Pod」 기록(WP-2361) — 키 `<노드>|<AI id>`. 조정은 끝난 Pod 를 곧바로 지우고 다시 만들어
   * 60초 관찰 보고가 Evicted Pod 를 보지 못하고 지나가는 일이 잦다. 그래서 지우기 직전에 여기 남기고, 다음 관찰 보고가 PRESSURE 로 싣고
   * 첫 묶음이 받아들여진 뒤에 지운다(보내지 못하면 다음 보고에 다시 싣는다). 메모리뿐이라 runner 재시작 시 사라진다.
   * 크기는 노드×AI 로 묶이고, 같은 노드·AI 가 다시 쫓겨나도 한 칸을 덮어쓴다.
   */
  private readonly diskEvictions = new Map<string, { node: string; agentUserId: number }>();
  /** AI 별 Works 접속 감시(WP-3034) — 접속 없는 Ready Pod 를 한 번 다시 띄우고 실패를 알린다. 메모리뿐이라 runner 재시작 시 사라진다. */
  private readonly connectionWatch: ConnectionWatch;
  /** 마지막으로 조정이 끝까지 돈 시각(/healthz). */
  lastSuccessAt: Date | undefined;
  /** 조정 회차의 목록 읽기 제한 시간(WP-2384). */
  private readonly clusterReadTimeoutMs: number;
  /**
   * 제한 시간에 끊겼는데 아직 끝나지 않은 k8s 읽기 수(리뷰 후속) — signal 을 무시하는 단계에서 멈춘 읽기는 경주에서 져도 남아,
   * k8s 가 계속 멈춰 있으면 다시 보기(30초)·회차마다 쌓인다. 새로 버려질 때 앞서 버려진 것이 아직 남아 있으면(쌓임) 경고를 남긴다.
   */
  private abandonedReads = 0;

  constructor(deps: ReconcilerDeps) {
    this.clusterReadTimeoutMs = deps.clusterReadTimeoutMs ?? CLUSTER_READ_TIMEOUT_MS;
    this.cluster = deps.cluster;
    this.works = deps.works;
    this.cfg = deps.cfg;
    this.now = deps.now ?? (() => new Date());
    this.log = deps.log;
    this.podCommand = deps.podCommand;
    // 분 → ms. 시작 시각이 Works 장애 보호의 처음 기준 시각이라 now 를 정한 뒤에 만든다
    this.connectionWatch = new ConnectionWatch(
      {
        reconnectAfterMs: deps.cfg.reconnectAfterMinutes * 60_000,
        connectFailAfterMs: deps.cfg.connectFailAfterMinutes * 60_000,
      },
      this.now(),
    );
  }

  /**
   * 조정 한 회차. desired·목록 조회가 실패하면 던진다(부르는 쪽이 다시 시도). AI 하나의 실패는 다른 AI 를 막지 않는다.
   * AI 별 조정은 동시에 {@link CONCURRENCY} 명까지 돌고, STOPPED 는 회차 끝에 모아 보낸다.
   * 클러스터 목록 읽기는 {@link CLUSTER_READ_TIMEOUT_MS} 안에 답하지 않으면 끊고 던진다(WP-2384).
   */
  async reconcileOnce(signal?: AbortSignal): Promise<ReconcileResult> {
    // signal(WP-2409): ReconcileLoop 의 회차 제한 시간 끊개 — getDesired 와 AI 별 할 일의 Works·k8s 호출에 넘겨 멈춘 호출을 거둔다
    let desired: RunnerDesired;
    try {
      desired = await this.works.getDesired(signal);
    } catch (e) {
      // Works 가 멈췄던 동안은 AI 의 접속도 못 본 것이라 접속 감시가 믿을 수 없다 — 돌아온 첫 성공 때 기준 시각을 새로 잡는다(WP-3034)
      this.connectionWatch.noteDesiredFetch(false, this.now());
      throw e;
    }
    this.connectionWatch.noteDesiredFetch(true, this.now());
    this.lastDesired = desired;
    // 멈춘 목록 조회가 회차를 영영 붙들지 않게 제한 시간을 둔다(WP-2384) — 끊기면 한국어 사유로 던져 ReconcileLoop 가 재시도한다
    const { resources, actual } = await this.observeClusterTimed(desired.locationId, signal);
    const desiredById = new Map(desired.agents.map((a) => [a.agentUserId, a]));
    // 떠난 기록·정리 Pod 는 회차 처음에 한 번만 읽는다 — 조정과 정리 판정이 같은 목록을 본다
    const collected = collectLeftovers(resources);
    const round: Round = {
      actualById: new Map(actual.map((a) => [a.agentUserId, a])),
      desiredById,
      secretsByName: new Map(resources.secrets.map((s) => [s.metadata?.name ?? '', s])),
      ctx: { locationId: desired.locationId, apiUrl: desired.apiUrl, mcpUrl: desired.mcpUrl },
      stops: [],
      // 정리 기능이 꺼져 있으면 기록을 비워 둔다 — 켜져 있던 때 남은 묵은 기록이 돌아온 AI 를 옛 노드에 고정시키지 않게(WP-3002)
      leftovers: this.sweepEnabled() ? new Map(collected.leftovers.map((l) => [l.agentUserId, l])) : new Map(),
      // 정리 Pod 가 이미 성공한 AI — 폴더가 비었거나 다른 위치 것이라 돌아온 AI 에 기록 노드를 이으면 안 된다
      sweptIds: new Set([...collected.sweeps.values()].filter((s) => s.phase === 'succeeded').map((s) => s.agentUserId)),
      now: this.now(),
      signal,
    };

    // desired 에서 빠진 AI 의 실패 기록은 버린다
    for (const id of [...this.failures.keys()]) if (!desiredById.has(id)) this.clearFailure(id);
    // 디스크 예약 생략 기록도 같다
    for (const id of [...this.diskSkips.keys()]) if (!desiredById.has(id)) this.diskSkips.delete(id);
    this.trackFinishLoops(desired.agents, actual, round.now);
    // desired 에서 빠진 AI 의 접속 감시 기억도 버린다(WP-3034)
    this.connectionWatch.retain(desiredById);
    // 정리를 포기한 AI 도 desired 에서 빠지면 기억을 버린다 — 떠나는 동안에는 비울 고정이 없고(이미 비워 뒀다), 돌아와도 기록이 없어 옛 노드를 잇지 않는다(WP-3015 리뷰 3)
    for (const id of [...this.sweepGiveUp.keys()]) if (!desiredById.has(id)) this.sweepGiveUp.delete(id);
    // desired 로 처음 본 시각을 적어 두고(돌아온 시각 — giveUp 기한의 기점, 리뷰 7), desired 에서 빠지면 지운다 — 다음에 다시 돌아오면
    // 그때를 다시 센다(떠 있는 동안 세던 기한을 이어가지 않는다)
    for (const id of [...this.desiredSince.keys()]) if (!desiredById.has(id)) this.desiredSince.delete(id);
    for (const id of desiredById.keys()) if (!this.desiredSince.has(id)) this.desiredSince.set(id, this.now());

    // planReconcile 은 AI 마다 할 일 하나지만 id 로 한 번 더 거른다 — desired 에 같은 id 가 두 번 와도 한 AI 를 동시에 두 번 다루지 않게
    const seen = new Set<number>();
    const planned = planReconcile(desired.agents, actual, { diskRequestEnabled: Boolean(this.cfg.diskRequest), now: round.now }).filter((a) => {
      if (seen.has(a.agentUserId)) return false;
      seen.add(a.agentUserId);
      return true;
    });
    // 접속 없는 Ready Pod 는 plan 이 keep 이라도 한 번 다시 띄운다(WP-3034). plan 의 판단은 건드리지 않고 그 결과를 바꿔 끼운다
    const actions = this.watchConnections(planned, round);
    // 떠난 AI 의 노드 폴더 정리 판정(WP-2358)은 AI 조정보다 먼저 한다 — 정리 Pod 가 도는 중에 AI 가 desired 로 돌아왔다면(cancel) 그 Pod 부터
    // 지워야 한다. 조정이 먼저 돌면 새 Pod 가 뜬 뒤에야 정리 Pod 가 지워져, 그 사이(종료 유예 동안) 되살아난 AI 의 작업 폴더를 계속 비운다.
    // 판정은 회차 처음에 읽은 목록 기준이라 먼저 돌아도 안전하다 — 이번 회차의 삭제가 새로 쓰는 기록은 목록에 없어 같은 회차에 정리되지 않고,
    // runner 리소스가 하나라도 있는 AI 는 wait 다. 다만 정리 Pod 를 지워도 종료 유예(셸이 SIGTERM 을 무시하면 몇 초) 동안 폴더를 계속 비울 수 있어,
    // 그 AI 의 정리 Pod 가 목록에 있었거나 이번 회차에 지웠거나 지우지 못했다면(held) 이번 회차에는 그 AI 를 조정하지 않는다 — Pod 가 사라진 뒤 회차에 만든다.
    const actualIds = new Set(round.actualById.keys());
    // 끊긴 회차는 새 일(정리·AI 별 할 일·STOPPED 보고)을 시작하지 않는다(WP-2409)
    signal?.throwIfAborted();
    const sweep = await this.sweepLeftovers(desired.locationId, resources, collected, round.leftovers, new Set(desiredById.keys()), actualIds, workNodeById(actual), signal);
    // Gemini 계정 모델 목록 받기(WP-3014) — AI 와 상관없는 일회성 Pod 라 정리 다음에 따로 돈다. 끊김 말고는 던지지 않고, 도는 중인 받기가 있으면 곧 다시 보자는 힌트를 낸다
    signal?.throwIfAborted();
    const probeRetry = await reconcileModelProbes({
      cluster: this.cluster,
      works: this.works,
      desired,
      resources,
      cfg: this.cfg,
      signal,
      log: this.log,
      now: this.now,
    });
    const runnable = actions.filter((a) => !sweep.held.has(a.agentUserId));
    const retries = await mapLimit(runnable, CONCURRENCY, (action) => this.runAction(action, round));
    signal?.throwIfAborted();
    const afterStopped = sooner(retries.reduce(sooner, undefined), await this.reportStopped(round.stops, signal));
    const retry = sooner(sooner(afterStopped, sweep.retry), probeRetry);

    // 마지막 STOPPED 보고 조각에서 끊긴 회차는 성공이 아니다 — /healthz 가 쓰는 성공 시각을 남기지 않는다(WP-2409)
    signal?.throwIfAborted();
    this.lastSuccessAt = this.now();
    return { retry, pollIntervalSeconds: desired.pollIntervalSeconds };
  }

  /**
   * 접속 감시(WP-3034) — desired 의 모든 AI 를 {@link ConnectionWatch.judge} 에 넘기고, 'restart' 면 그 AI 의 할 일을 recreate(REASON_CONNECTION_LOST)로 바꾼다.
   * judge 는 모든 desired AI 에 부른다(Pod 를 갈아 끼우는 중에도 「다시 띄운 뒤 15분」 실패 시계는 돌아야 하므로). 다시 띄우는 결정은 generation 이 같아
   * 그대로 두기로 한 AI(keep, REASON_GENERATION_MATCHES)에만 한다 — 다른 이유로 Pod 를 만지는 중이면 그쪽에 맡긴다.
   * 클러스터 다시 보기(clusterNeedsReconcile)는 이것을 부르지 않아 재시작을 깨우지 않는다 — 감시는 조정 회차(주기 조회·이벤트) 박자로만 돈다.
   * 「다시 띄웠다」는 기억은 여기서 만들지 않는다 — convergePod 가 Pod 삭제에 성공한 뒤 `commitRestart` 로 적는다(삭제 전에 어디서 끝나도 다음 회차가 다시 시도).
   */
  private watchConnections(actions: Action[], round: Round): Action[] {
    return actions.map((action) => {
      const id = action.agentUserId;
      const agent = round.desiredById.get(id);
      if (!agent) return action;
      const verdict = this.connectionWatch.judge(
        id,
        {
          generation: agent.generation,
          readySince: round.actualById.get(id)?.pod?.readySince,
          // 띄울 수 없는 AI(허용 밖 이미지·blocked 실패)는 다시 띄우지 않는다(PR #3043 리뷰 후속) — 지운 뒤 다시 만들지 못해 실패가 매 회차 「오류」로 쌓인다
          restartable: action.kind === 'keep' && action.reason === REASON_GENERATION_MATCHES && !this.cannotLaunch(agent),
          lastSeenAt: agent.lastSeenAt,
        },
        round.now,
      );
      return verdict === 'restart' ? { kind: 'recreate', agentUserId: id, reason: REASON_CONNECTION_LOST } : action;
    });
  }

  /**
   * 띄울 수 없는 AI 인지 — 허용 밖 이미지이거나 Works 쪽이 바뀌어야 낫는 실패(blocked — 이름 충돌·모델 연결 종류 등)가 기록돼 있다.
   * 쿼터 수용량 계산과 접속 감시의 다시 띄우기(PR #3043 리뷰 후속)가 같은 판정을 쓴다.
   */
  private cannotLaunch(agent: RunnerDesiredAgent): boolean {
    return Boolean(this.failures.get(agent.agentUserId)?.blocking) || checkImages(agent, this.cfg.allowedImagePrefixes) !== null;
  }

  /**
   * collectActual 에 「노드 없음 문구를 처음 본 때」(nodeLostSince, WP-3012)를 함께 싣는다 — 둘은 늘 짝이라 한곳에 둔다.
   * 빼먹으면 nodeLostSince 가 영영 비어 사라진 노드의 고정을 조용히 풀지 못한다.
   */
  private collectStamped(resources: ManagedResources): ActualAgent[] {
    const actual = collectActual(resources);
    stampNodeLost(actual, this.nodeLostSeen, this.now());
    return actual;
  }

  /** 내 위치의 runner 리소스와 그것을 AI 별로 묶은 것 — 다른 위치 runner 리소스는 「내 것」이 아니라 지우지도 보고하지도 않는다. */
  private async observeCluster(locationId: number, signal?: AbortSignal): Promise<{ resources: ManagedResources; actual: ActualAgent[] }> {
    // signal 은 관찰 보고(WP-2368, 버려진 보고)·조정 회차·작업 화면(WP-2384, 제한 시간)이 넘긴다 — 멈춘 목록 조회를 끊개로 거두려고 listManaged 에 전한다
    const resources = ownedByLocation(await this.cluster.listManaged(signal), locationId);
    return { resources, actual: this.collectStamped(resources) };
  }

  /** {@link observeCluster} 를 목록 읽기 제한 시간({@link withReadTimeout}, WP-2384) 안에서 — 조정 회차·작업 화면이 같이 쓴다. */
  private observeClusterTimed(
    locationId: number,
    roundSignal?: AbortSignal,
  ): Promise<{ resources: ManagedResources; actual: ActualAgent[] }> {
    // 조정 회차의 끊개(WP-2409)도 함께 넘긴다 — 끊긴 회차의 목록 읽기가 60초 제한까지 살아 다음 회차와 겹치지 않게
    return this.timedRead('관리 리소스 목록', (signal) =>
      this.observeCluster(locationId, roundSignal ? AbortSignal.any([signal, roundSignal]) : signal),
    );
  }

  /**
   * k8s 읽기를 제한 시간({@link withReadTimeout}) 안에서 하고, 끊겨 버려진 읽기가 아직 남았는지 센다(리뷰 후속).
   * 새 읽기를 막지 않고, 버려진 읽기가 둘 이상으로 쌓이는 순간에만 경고한다 — 막으면 영영 끝나지 않는 버려진 호출 하나가 k8s 가 나은 뒤에도
   * 회차를 막고, 새 읽기마다 경고하면 그런 호출 하나 때문에 k8s 가 나은 뒤에도 로그가 끝없이 남는다(코드 리뷰).
   */
  private timedRead<T>(what: string, fn: (signal: AbortSignal) => Promise<T>): Promise<T> {
    return withReadTimeout(this.clusterReadTimeoutMs, what, fn, (late) => {
      this.abandonedReads += 1;
      if (this.abandonedReads > 1) {
        this.log.warn('제한 시간에 끊긴 쿠버네티스 읽기가 끝나지 않은 채 쌓입니다 — 쿠버네티스가 계속 멈춰 있습니다', {
          what,
          abandoned: this.abandonedReads,
        });
      }
      const settled = () => {
        this.abandonedReads -= 1;
      };
      late.then(settled, settled);
    });
  }

  /** AI 한 명의 할 일. 던지지 않는다 — 실패는 재시도 간격으로 바꿔 돌려준다. */
  private async runAction(action: Action, round: Round): Promise<Retry | undefined> {
    const id = action.agentUserId;
    const current = round.actualById.get(id) ?? emptyActual(id);
    try {
      // 끊긴 회차의 남은 AI 는 시작하지 않는다 — 던진 끊김은 아래 catch 의 actionFailed 가 실패로 치지 않고 넘긴다(WP-2409)
      round.signal?.throwIfAborted();
      switch (action.kind) {
        case 'create':
        case 'recreate':
        case 'keep':
          return await this.reconcileDesired(
            action.kind,
            round.desiredById.get(id)!,
            current,
            round.secretsByName.get(secretName(id)),
            round.ctx,
            round.sweptIds.has(id) ? undefined : round.leftovers.get(id),
            round.now,
            round.signal,
            // 접속 감시가 시킨 재시작인지(WP-3034) — 할 일의 사유로 한 번 정해 넘기고, 아래에서는 문자열을 다시 견주지 않는다
            action.reason === REASON_CONNECTION_LOST,
          );
        case 'delete':
          await this.deleteAgent(current, round.ctx.locationId, round.signal);
          return 'wait';
        case 'reportStopped': {
          // 남은 PVC·Secret 을 지우고, STOPPED 를 보낼 일이 있으면 회차 끝 묶음에 넣는다(결과는 reportStopped 가 정한다)
          const issued = await this.deleteLeftovers(current, round.ctx.locationId, round.signal);
          // ConfigMap 이 이미 없고(= STOPPED 가 받아들여짐) 남은 것이 모두 지워지는 중이면 아무것도 다시 보내지 않는다 —
          // 남은 PVC 가 사라지는 것은 클러스터 몫이라 곧 다시 볼 필요도 없다(주기 조회가 확인)
          if (current.configMap || issued) round.stops.push(current);
          return undefined;
        }
      }
    } catch (e) {
      const desiredAgent = round.desiredById.get(id);
      // 미뤄 둔 generation 에서 난 실패는 failedGeneration 을 싣지 않는다(null) — reconcileDesired 와 같은 판정(WP-2019)
      const failedGeneration = desiredAgent ? failedGenerationOf(desiredAgent, current) : null;
      return this.actionFailed(id, action.kind, e, desiredAgent?.generation, failedGeneration, round.signal);
    }
  }

  /**
   * AI 조정 실패를 재시도 간격으로. 클러스터가 거절했으면(쿼터·PodSecurity·검증) — 로그만 남기면 관리자 화면엔 STARTING 으로만
   * 보이므로 사유를 FAILED 로 알리고 늦게 다시 본다. desired 에서 빠진(지우는 중) AI 는 관찰 보고가 STOPPING/STOPPED 라
   * FAILED 를 싣지 않고 로그로만 남긴다. 그 밖(404·409·429·5xx·네트워크)은 일시 오류로 곧 다시.
   * 쿼터 초과면 사유를 사람이 읽는 문구로 다듬고, create 중 Secret 이 아닌 거절(Pod·PVC)이면 그 generation 을 실패 기록에 남겨
   * 클러스터 다시 보기가 헛 조정을 깨우지 않게 한다(recreate·delete 중 거절은 Pod 가 안 비니 깨움을 막지 않는다).
   * generation: 이 AI 의 desired generation — undefined 면 desired 에 없는 AI.
   * signal: 회차 끊개(WP-2409) — 끊긴 뒤의 오류는 실패 기록 없이 'soon' 으로 넘긴다.
   * failedGeneration: 관찰 보고에 새 설정 실패로 실을 generation(WP-2019). 미뤄 둔 generation 의 실패면 null — 그 실패는 WP-2000 의
   *   「쉴 때로 미룬 실패」가 이미 FAILED 로 보이고, 실으면 API 「켜기」가 일하는 Pod 를 끊는다({@link isGenerationPending}).
   */
  private actionFailed(
    id: number,
    action: string,
    e: unknown,
    generation: number | undefined,
    failedGeneration: number | null,
    signal?: AbortSignal,
  ): Retry {
    // 회차가 끊겨 난 오류는 AI 의 실패가 아니다(WP-2409) — 실패 기록·error 로그 없이 넘긴다(회차는 이미 ReconcileLoop 가 오류로 끝냈다)
    if (signal?.aborted) return 'soon';
    if (e instanceof ClusterError && e.rejected) {
      if (generation !== undefined) {
        const podless = action === 'create' && e.kind !== 'Secret';
        this.fail(id, quotaReason(e.quotaExceeded ?? []) ?? e.message, { rejectedGeneration: podless ? generation : undefined, generation: failedGeneration });
      }
      this.log.error('클러스터가 AI 조정을 거절했습니다 — 30초 뒤 다시 봅니다', { agentUserId: id, action, error: e.message });
      return 'later';
    }
    this.log.error('AI 조정 실패', { agentUserId: id, action, error: errMessage(e) });
    return 'soon';
  }

  /** desired 에 있는 AI 한 명. 끝났으면 undefined, 남은 일이 있으면 언제 다시 볼지. */
  private async reconcileDesired(
    kind: 'create' | 'recreate' | 'keep',
    agent: RunnerDesiredAgent,
    current: ActualAgent,
    existingSecret: V1Secret | undefined,
    ctx: AgentContext,
    leftover: Leftover | undefined,
    now: Date,
    signal?: AbortSignal,
    connectionRestart = false,
  ): Promise<Retry | undefined> {
    const id = agent.agentUserId;
    // 이미지 검사는 Pod 를 지우거나 만들기 직전에 쓴다. create·recreate 는 키를 받기 전에 본다 — 띄우지 못할 AI 의 키를 받으면
    // 그 자체가 교체(generation+1)이고, recreate 는 허용 밖 이미지로 바뀐 템플릿 때문에 멀쩡히 돌던 Pod 를 지우지 않게.
    const imageProblem = checkImages(agent, this.cfg.allowedImagePrefixes);
    // 미뤄 둔 generation 인지(Pod generation ≠ desired, applyNow=false) 한 번 계산해 실패 기록·swapPod 가 함께 쓴다(WP-2019)
    const generationPending = isGenerationPending(agent, current);
    // 미뤄 둔 generation 의 실패는 failedGeneration 을 싣지 않는다(null) — 쉴 때로 미룬 실패가 이미 FAILED 로 보이고, 실으면 API 켜기가 일하는 Pod 를 끊는다
    const failedGeneration = failedGenerationOf(agent, current);
    // 모든 fail() 이 failedGeneration 한 판정을 거친다 — 이미지 검사·이름 충돌(create·recreate)은 값이 desired generation 그대로지만 기준이 갈리지 않게(PR #1684 리뷰 후속)
    if (kind !== 'keep' && imageProblem) {
      this.fail(id, imageProblem, { blocking: true, generation: failedGeneration });
      return undefined;
    }
    // 끝나 버린 Pod 를 연속으로 다시 만드는 중이면 간격이 지날 때까지 두고 본다(재시도 없음 — 클러스터 다시 보기가 간격 뒤 깨운다)
    if (kind === 'recreate' && current.pod?.finished) {
      const waitMs = this.finishBackoffLeft(id);
      if (waitMs > 0) {
        this.log.info('끝나 버린 Pod 를 간격을 두고 다시 만듭니다', { agentUserId: id, waitMs, reason: current.pod.finishReason });
        return undefined;
      }
    }
    if (kind === 'create' && this.diskFor(current) === 'pvc' && current.pvcDeleting) {
      // 끄고 곧바로 다시 켬 — 지워지는 중인 PVC 에 새 Pod 를 붙이면 서로 기다리며 멈춘다. 사라진 뒤 새로 만든다(그동안 키도 받지 않는다)
      this.log.info('지워지는 중인 작업 디스크가 사라지기를 기다립니다', { agentUserId: id });
      this.clearFailure(id);
      return 'wait';
    }
    if (kind === 'create') {
      const foreign = await this.findForeign(current, id, signal);
      if (foreign) {
        this.fail(id, foreign, { blocking: true, generation: failedGeneration });
        return undefined;
      }
    }

    // 키 교체·모델 연결 변경은 Pod 를 두고도 Secret 에 반영한다(keep 포함 — agent-key 는 파일로 마운트돼 떠 있는 Pod 도 새 키를 본다)
    const secret = await this.ensureSecret(kind, agent, current, existingSecret, ctx, leftover, signal);
    if (!secret.ok) {
      // 바뀌지 않을 실패(provider·이름 충돌)는 주기 조회에 맡기고, 키를 아직 못 받았으면 곧 다시
      // 이름 충돌·모델 연결 종류 — 둘 다 Works(또는 사람이 남의 리소스를 치움)가 바뀌어야 낫는다
      if (secret.message) {
        this.fail(id, secret.message, { blocking: true, generation: failedGeneration });
        return undefined;
      }
      return 'soon';
    }
    // keep 인데 모델 연결이 바뀜 → Pod 를 갈아야 한다. 지우기 전에 이미지를 본다 — 허용 밖이면 지운 뒤 다시 만들지 못한다
    // 단, 미뤄 둔 generation 이 있으면(Pod generation ≠ desired, applyNow=false) 갈지 않는다(WP-1515) — 사람이 AI 계정을 바꾸면
    // Works 가 generation 을 올려 「쉴 때 적용」으로 미루는데, 같은 변경이 모델 연결 version 도 바꾸므로 여기서 바로 갈면 일하던 AI 가 끊긴다.
    // Secret 은 위에서 이미 새 값으로 고쳤고(떠 있는 Pod 의 토큰은 env 로 시작 때 고정이라 옛 계정으로 계속 일한다), 쉴 때 applyNow=true 가 되면
    // plan 이 recreate 해 새 Secret 으로 뜬다. 라벨이 없는(null) 옛 Pod 도 plan.ts 처럼 다른 generation 으로 본다.
    // 바로 적용해야 하는 교체(키·저장소 토큰 교체)는 Works 가 미뤄 둔 generation 을 NOW 로 바꿔 applyNow=true 로 온다.
    // ServiceAccount 가 바뀐 Pod(WP-2135)는 미뤄 둔 generation 과 무관하게 바로 간다 — 허용 목록에서 뺀 AI 의 클러스터 권한이
    // 쉴 때까지 남지 않게. Helm 값을 바꿔 runner 가 재시작한 회차에 생기는 드문 일이라 일하던 AI 가 끊기는 것을 받아들인다.
    const serviceAccountChanged =
      current.pod !== undefined && (current.pod.serviceAccount ?? '') !== (this.cfg.serviceAccounts[id] ?? '');
    const swapPod =
      kind === 'keep' &&
      current.pod !== undefined &&
      !current.pod.deleting &&
      (serviceAccountChanged ||
        (!generationPending &&
          (versionChanged(current.pod.claudeVersion, secret.claudeVersion) ||
            versionChanged(current.pod.loginVersion, secret.loginVersion) ||
            versionChanged(current.pod.reposVersion, secret.repos.version))));
    if (swapPod && imageProblem) {
      this.fail(id, imageProblem, { blocking: true, generation: failedGeneration });
      return undefined;
    }
    // 실패 기록은 이 AI 의 할 일이 끝까지 된 뒤에 지운다 — 중간(Pod apply 거절 등)에 관찰 보고가 끼어들어도 사유가 사라지지 않게
    const done = await this.convergePod(kind, agent, current, swapPod, secret, ctx, now, signal, connectionRestart);
    this.clearFailure(id);
    return done ? undefined : 'wait';
  }

  /**
   * Secret 이 준비된 AI 의 Pod 를 맞춘다. true 끝남 · false 지우는 중인 Pod 가 사라지기를 기다림.
   * swapPod: keep 인데 모델 연결이 바뀌어 Pod 를 다시 만들어야 함(이미지 검사는 부르는 쪽이 끝냈다).
   */
  private async convergePod(
    kind: 'create' | 'recreate' | 'keep',
    agent: RunnerDesiredAgent,
    current: ActualAgent,
    swapPod: boolean,
    secret: SecretState,
    ctx: AgentContext,
    now: Date,
    signal?: AbortSignal,
    connectionRestart = false,
  ): Promise<boolean> {
    const id = agent.agentUserId;

    if (kind === 'keep') {
      // 지우는 중인 Pod 는 사라지면 다음 회차에 create
      if (!swapPod) return !current.pod?.deleting;
      // 모델 연결 토큰은 env(CLAUDE_CODE_OAUTH_TOKEN)로 들어가 Pod 시작 때 고정된다. Works 는 연결 재등록에 generation 을
      // 올리지 않으므로(언제 다시 만들지는 runner 몫) Secret 의 version 이 Pod 의 것과 다르면 applyNow 와 무관하게
      // 바로 다시 만든다 — 재등록은 대개 옛 토큰이 끊겼을 때라 기다리면 AI 가 모델을 못 부른 채 남는다.
      // 다만 미뤄 둔 generation 이 있으면(사람의 AI 계정 변경 등, WP-1515) swapPod 가 false 라 여기 오지 않고, 그 교체와 함께 쉴 때 간다.
      // 저장소 토큰도 같다 — gh 로그인이 Pod 시작 때 고정되고 Works 는 토큰 변경에 generation 을 올리지 않는다.
      // 로그인 정보(Gen:iA·ChatGPT)도 같다 — 이미지가 Pod 시작 때 파일을 시딩한다.
      // ServiceAccount 허용 목록(WP-2135)이 바뀐 때도 같은 길 — 붙은 계정은 Pod 를 만들 때만 정해진다.
      this.log.info('모델 연결·로그인 정보·저장소 토큰·ServiceAccount 가 바뀌어 Pod 를 다시 만듭니다', { agentUserId: id });
      await this.cluster.delete('Pod', podName(id), signal);
      return false;
    }

    if (kind === 'recreate') {
      // Pod 만 지운다 — PVC·Secret 은 그대로. 사라지면 다음 회차에 create. 끝나 버린 Pod(WP-1501)도 같은 길로 갈아 끼운다
      const pod = current.pod;
      if (pod?.finished) {
        // 끝난 사유(Evicted 등)는 지우면 사라지므로 지우기 전에 남기고, 연속 끝남 기록에 적고 6시간 알림에도 남긴다.
        // generation 도 바뀐 Pod 면 두 까닭을 함께 남긴다(끝남이 먼저 고른 까닭이라 generation 만 보면 왜 다시 만들었는지 놓친다)
        const generationChanged = pod.generation !== agent.generation;
        const loop = this.noteFinished(id, agent.generation, pod.finishReason ?? 'Pod 가 끝났습니다');
        // 임시 저장소 축출이면 Pod 를 지우면 압박 신호도 사라지므로 노드 디스크 기록에 남긴다(다음 관찰 보고가 PRESSURE 로 싣는다)
        if (pod.diskEvicted && pod.nodeName) {
          this.diskEvictions.set(`${pod.nodeName}|${id}`, { node: pod.nodeName, agentUserId: id });
        }
        this.log.info(
          generationChanged ? '끝나 버렸고 generation 도 바뀐 Pod 를 다시 만듭니다' : '끝나 버린 Pod 를 다시 만듭니다',
          {
            agentUserId: id,
            generation: agent.generation,
            ...(generationChanged ? { podGeneration: pod.generation } : {}),
            reason: loop.reason,
            consecutive: loop.count,
          },
        );
        if (loop.count >= FINISH_FAIL_AFTER) {
          this.log.warn('AI Pod 가 계속 끝납니다 — FAILED 로 알립니다', { agentUserId: id, consecutive: loop.count, reason: loop.reason });
        }
      } else if (pod && workNodeLost(pod, now)) {
        // 고정 노드가 클러스터에서 사라져(유예 지남) 영영 Pending(WP-3012).
        // 알림·떠난 기록 삭제는 「이번 회차에 풀었나」가 아니라 「Secret 에 고정이 없나」로 정한다 — 앞 회차가 고정을 풀고 여기 오기 전에 실패했어도
        // 다음 회차가 알림과 정리를 마저 한다. pvc 방식은 Secret 에 노드를 쓰지 않으므로 대상이 아니다.
        if (this.cfg.workDiskType === 'hostPath' && secret.workNode === undefined) {
          // 알림을 남기고, 떠난 AI 기록(`agent-<id>-leftover`)도 지운다. 남기면 옛 노드를 가리키는 기록이 되살아나 같은 노드에 다시
          // 고정시킨다(WP-3002). 기록이 없어도 delete 는 404 를 무시한다.
          this.nodeLostNotices.set(id, { node: pod.pinnedNode, at: this.now().getTime(), generation: agent.generation });
          await this.cluster.delete('ConfigMap', leftoverName(id), signal);
        } else {
          // Secret 이 다른 노드에 고정돼 있거나 pvc 방식 — 새 Pod 는 Secret 의 노드에 고정되므로 「고정 없이 다시 띄움」 알림도
          // 떠난 기록 삭제도 하면 거짓이다. Pod 만 다시 만든다.
          this.log.info('고정 노드가 사라졌지만 Secret 의 고정은 풀지 않아 Pod 만 다시 만듭니다', { agentUserId: id, node: pod.pinnedNode });
        }
      } else if (pod && needsDiskSkip(pod, Boolean(this.cfg.diskRequest), now)) {
        // 디스크 예산 부족(WP-2359·WP-3002) — 이 generation 의 다음 create 는 디스크 예약을 뺀다
        this.diskSkips.set(id, agent.generation);
        this.log.info(
          pod.pinnedNode ? '고정 노드의 디스크 예산이 모자라 디스크 예약 없이 다시 띄웁니다' : '디스크 예산이 남은 노드가 없어 디스크 예약 없이 다시 띄웁니다',
          { agentUserId: id, ...(pod.pinnedNode ? { node: pod.pinnedNode } : {}) },
        );
      } else if (connectionRestart) {
        // 접속 감시(WP-3034)가 시킨 재시작 — generation 은 그대로라 아래 else 의 「generation 이 바뀌어」는 거짓 로그가 된다
        this.log.info('Works 접속이 없어 Pod 를 다시 만듭니다', { agentUserId: id, generation: agent.generation });
      } else {
        this.log.info('generation 이 바뀌어 Pod 를 다시 만듭니다', { agentUserId: id, generation: agent.generation });
      }
      await this.cluster.delete('Pod', podName(id), signal);
      // 접속 감시(WP-3034)가 시킨 재시작은 삭제가 성공한 뒤에야 「다시 띄웠다」고 적는다 — 삭제가 던졌거나 회차가 끊겨 여기 못 오면
      // 기억이 없어 다음 회차가 다시 시도하고, 관찰 보고도 RESTARTING 을 거짓으로 싣지 않는다
      if (connectionRestart) this.connectionWatch.commitRestart(id, agent.generation, now);
      return false;
    }

    // create — PVC 는 pvc 방식에서 없을 때만(크기를 줄이거나 바꾸는 apply 는 실패할 수 있다), ConfigMap 은 새 generation 으로.
    // hostPath 방식은 Secret 에 적어 둔 노드에 고정한다(처음이면 아무 노드 — 뜬 뒤 ensureSecret 이 노드를 적는다)
    // 디스크 예약 생략은 그 generation 에서만 — 다른 generation 이면 예약을 다시 시도한다(WP-2359. 남은 기록은 desired 에서 빠질 때 지운다)
    const { pod, pvc, configMap } = buildAgentResources(agent, ctx, this.cfg, {
      skipDiskRequest: this.diskSkips.get(id) === agent.generation,
      claudeVersion: secret.claudeVersion,
      loginVersion: secret.loginVersion,
      workNode: secret.workNode,
      // 정리를 포기한 옛 노드는 친화에서 뺀다(WP-3015 리뷰 2·6) — 반쯤 지워진 옛 폴더가 같은 경로에 남아 있다.
      // workNode(고정)가 있으면 그쪽이 이기고(위 buildAgentResources 도 같은 우선순위) 여기서는 뺀다
      excludeNode: secret.workNode ? undefined : this.sweepGiveUp.get(id),
      repos: secret.repos,
      workDisk: this.diskFor(current),
    });
    if (pvc && !current.pvc) await this.cluster.apply(pvc, signal);
    await this.cluster.apply(configMap, signal);
    await this.cluster.apply(pod, signal);
    this.log.info('Pod 를 만들었습니다', { agentUserId: id, generation: agent.generation });
    return true;
  }

  /**
   * 이 AI 의 작업 디스크 방식. 설정이 pvc 이거나, pvc 방식으로 설치했던 위치를 hostPath 로 올린 직후라 이미 (지워지는 중이 아닌) PVC 가 있으면
   * pvc — 끌 때까지 그 PVC 를 계속 써 작업 폴더를 잃지 않게. 끄면 PVC 가 지워지고 다음에 켤 때부터 노드 폴더를 쓴다.
   */
  private diskFor(current: ActualAgent): 'pvc' | 'hostPath' {
    return this.cfg.workDiskType === 'pvc' || (current.pvc && !current.pvcDeleting) ? 'pvc' : 'hostPath';
  }

  /** runner 라벨이 없는데 이름이 같은 리소스 — 덮어쓰면 남의 것을 가져가게 되니 찾아서 사유를 돌려준다(없으면 null). */
  private async findForeign(current: ActualAgent, id: number, signal?: AbortSignal): Promise<string | null> {
    // hostPath 방식은 PVC 를 만들지 않으니 이름 겹침도 보지 않는다(diskFor 가 정한 방식 기준)
    const checks: [ManagedKind, string, boolean][] = [
      ['Secret', secretName(id), current.secret],
      ...(this.diskFor(current) === 'pvc' ? [['PersistentVolumeClaim', pvcName(id), current.pvc] as [ManagedKind, string, boolean]] : []),
      ['ConfigMap', configMapName(id), current.configMap],
      ['Pod', podName(id), Boolean(current.pod)],
    ];
    // 서로 독립인 GET 이라 한꺼번에 묻고, 알릴 때는 위 순서의 첫 것을 쓴다
    const found = await Promise.all(
      checks
        .filter(([, , managed]) => !managed)
        .map(async ([kind, name]) => ((await this.cluster.exists(kind, name, signal)) ? foreignMessage(kind, name) : null)),
    );
    return found.find((m) => m !== null) ?? null;
  }

  /**
   * Secret 을 desired 의 비밀값 버전에 맞춘다. 받은 키·버전은 원문과 같은 apply 로 어노테이션에 적는다 —
   * 중간에 죽어도 「원문은 있는데 기록이 없어 다시 받는(=교체)」 일이 없게. 원문은 로그에 남기지 않는다.
   */
  private async ensureSecret(
    kind: 'create' | 'recreate' | 'keep',
    agent: RunnerDesiredAgent,
    current: ActualAgent,
    existing: V1Secret | undefined,
    ctx: AgentContext,
    leftover: Leftover | undefined,
    signal?: AbortSignal,
  ): Promise<SecretOutcome> {
    const id = agent.agentUserId;
    // create 는 findForeign 이 방금 같은 이름을 봤다 — 한 번만 묻는다
    if (kind !== 'create' && !current.secret && (await this.cluster.exists('Secret', secretName(id), signal))) {
      return { ok: false, message: foreignMessage('Secret', secretName(id)) };
    }
    const oldAnn = { ...(existing?.metadata?.annotations ?? {}) };
    const oldData = decodeData(existing);
    const ann = { ...oldAnn };
    const data = { ...oldData };
    const fetches = secretFetches(agent.secrets, ann, this.now(), agent.loginRevision);

    // 원문을 받다 실패함 — 이미 떠 있는 Pod 는 옛 값으로 두고, 새 Pod 는 다 받은 뒤에 만든다
    let fetchError: unknown;
    // 이 호출에서 AI 키를 이미 받았나 — 키 발급은 회전(generation+1, Pod 재생성)이라 받았으면 회차가 끊겨도 Secret 에 적어야 한다(WP-2409)
    let keyIssued = false;
    if (fetches.agentKey) {
      try {
        // 키 발급은 서버의 회전(상태 변경)이다 — 끊긴 회차는 부르기 전에 멈추고, 요청에는 회차 끊개를 넘기지 않는다.
        // 요청 중에 끊겨도 서버는 이미 회전했으니 응답을 받아 Secret 에 적어야 다음 회차가 또 회전하지 않는다(Works HTTP 10초 제한은 그대로)
        signal?.throwIfAborted();
        const key = await this.works.issueAgentKey(id);
        keyIssued = true;
        data[SECRET_AGENT_KEY] = key.plaintext;
        ann[ANN_AGENT_KEY_ID] = String(key.keyId);
        ann[ANN_AGENT_KEY_ROTATE_AFTER] = new Date(key.rotateAfter).toISOString();
        this.log.info('AI 키를 받았습니다', { agentUserId: id, keyId: key.keyId });
      } catch (e) {
        // 끊긴 회차의 받기 실패는 옛 값으로 두는 처리가 아니라 회차 중단이다(WP-2409)
        if (signal?.aborted) throw e;
        fetchError = e;
        this.log.warn('AI 키를 받지 못했습니다', { agentUserId: id, error: errMessage(e) });
        // 쓸 키가 하나도 없으면 아무것도 쓰지 않고 다음 회차에 다시 받는다
        if (!data[SECRET_AGENT_KEY]) return { ok: false };
      }
    }

    let failure: string | undefined;
    const clearClaude = () => {
      delete data[SECRET_CLAUDE_TOKEN];
      delete ann[ANN_CLAUDE_VERSION];
    };
    if (fetches.claude === 'clear') {
      // 연결 없음 — 남은 토큰을 지운다
      clearClaude();
    } else if (fetches.claude === 'fetch' && !signal?.aborted) {
      // 이미 끊긴 회차(받은 키만 적으러 내려온 경우)면 남은 받기는 하지 않는다 — 시도하지도 않은 받기 실패 경고를 남기지 않게(WP-2409)
      try {
        const s = await this.works.getClaudeSecret(id, signal);
        if (!s) {
          clearClaude();
        } else if (s.provider !== 'anthropic') {
          failure = NON_ANTHROPIC_MESSAGE;
        } else {
          data[SECRET_CLAUDE_TOKEN] = s.payload;
          ann[ANN_CLAUDE_VERSION] = String(s.version);
        }
      } catch (e) {
        // 모델 연결을 못 받아도 받은 AI 키는 아래에서 꼭 적는다
        // 끊긴 회차의 받기 실패는 옛 값으로 두는 처리가 아니라 회차 중단이다(WP-2409)
        if (signal?.aborted && !keyIssued) throw e;
        this.log.warn('모델 연결을 받지 못했습니다', { agentUserId: id, error: errMessage(e) });
        fetchError = fetchError ?? e;
      }
    }

    // 로그인 정보(WP-1296) — 서버가 템플릿의 계정과 맞을 때만 version 을 싣고 아니면 404 라 provider 는 보지 않는다.
    // 원문(payload)은 Secret 에만 두고 로그·오류 메시지에 싣지 않는다.
    const clearLogin = () => {
      delete data[SECRET_LOGIN_INFO];
      delete ann[ANN_LOGIN_VERSION];
      delete ann[ANN_LOGIN_REVISION];
    };
    if (fetches.login === 'clear') {
      clearLogin();
    } else if (fetches.login === 'fetch' && !signal?.aborted) {
      // version 은 그대로이고 revision 만 올라 다시 받는 경우(WP-1450 서버 갱신) — 계정 자체는 바뀌지 않았다
      const desiredLoginVersion = refVersion(agent.secrets, 'login');
      const revisionOnly =
        desiredLoginVersion !== undefined && oldAnn[ANN_LOGIN_VERSION] === desiredLoginVersion && !!oldData[SECRET_LOGIN_INFO];
      try {
        const s = await this.works.getLoginSecret(id, signal);
        if (!s && revisionOnly) {
          // 갱신본만 받으러 갔는데 404(복호화 실패·일시적 템플릿 불일치) — 지우면 Pod 가 로그인 없이 다시 만들어진다(목표의 반대).
          // 옛 login-info·version 을 그대로 두고 revision 기록도 올리지 않아 다음 회차에 다시 받으러 간다.
          this.log.warn('로그인 정보를 다시 받지 못해 옛 값을 둡니다', { agentUserId: id, loginRevision: agent.loginRevision });
        } else if (!s) {
          clearLogin();
          // desired 는 버전을 냈는데 받으러 간 사이 끊김·다른 종류로 바뀜 — desired 의 버전만 적어 두어 desired 가 다시 바뀔 때까지
          // 회차마다 다시 받으러 가지 않게 한다(원문 없이 둔다 — Pod 는 원문이 있을 때만 마운트한다. 저장소 토큰과 같은 규칙)
          const desired = refVersion(agent.secrets, 'login');
          if (desired !== undefined) ann[ANN_LOGIN_VERSION] = desired;
        } else {
          data[SECRET_LOGIN_INFO] = s.payload;
          ann[ANN_LOGIN_VERSION] = String(s.version);
          this.log.info('로그인 정보를 받았습니다', { agentUserId: id, version: s.version });
        }
        // 받은 로그인의 변경 번호를 적는다(받음·버전 바뀐 404 공통) — 같으면 다음 회차에 다시 받지 않고, 오르면 Secret 만 새로 받는다(Pod 는 건드리지 않는다).
        // revision 만 오른 404 는 적지 않는다(위 — 다음 회차에 다시 받는다).
        if (s || !revisionOnly) {
          if (agent.loginRevision == null) delete ann[ANN_LOGIN_REVISION];
          else ann[ANN_LOGIN_REVISION] = String(agent.loginRevision);
        }
      } catch (e) {
        // 못 받아도 받은 AI 키는 아래에서 꼭 적는다(옛 값은 그대로)
        // 끊긴 회차의 받기 실패는 옛 값으로 두는 처리가 아니라 회차 중단이다(WP-2409)
        if (signal?.aborted && !keyIssued) throw e;
        this.log.warn('로그인 정보를 받지 못했습니다', { agentUserId: id, error: errMessage(e) });
        fetchError = fetchError ?? e;
      }
    }

    const clearRepos = () => {
      for (const k of Object.keys(data)) if (k.startsWith(SECRET_REPO_PREFIX)) delete data[k];
      delete ann[ANN_REPOS_VERSION];
      delete ann[ANN_REPO_HOSTS];
    };
    if (fetches.repos === 'clear') {
      // 등록 없음·템플릿이 요구하지 않음 — 남은 토큰을 지운다
      clearRepos();
    } else if (fetches.repos === 'fetch' && !signal?.aborted) {
      try {
        const r = await this.works.getRepoSecrets(id, signal);
        // 기존 repo-* 키를 모두 바꿔 넣는다 — 빠진 호스트의 키는 남기지 않는다. 원문은 로그에 남기지 않는다.
        clearRepos();
        if (r.version !== null) {
          for (const t of r.tokens) data[repoSecretKey(t.kind, t.host)] = t.token;
          ann[ANN_REPOS_VERSION] = String(r.version);
          if (r.tokens.length) ann[ANN_REPO_HOSTS] = formatRepoHosts(r.tokens);
          this.log.info('저장소 토큰을 받았습니다', { agentUserId: id, hosts: r.tokens.length });
        } else {
          // desired 는 버전을 냈는데 받으러 간 사이 모두 폐기됨 — desired 의 버전을 적어 두어 desired 가 다시 바뀔 때까지
          // 회차마다 다시 받으러 가지 않게 한다(토큰 없이 둔다)
          const desired = refVersion(agent.secrets, 'repos');
          if (desired !== undefined) ann[ANN_REPOS_VERSION] = desired;
        }
      } catch (e) {
        // 끊긴 회차의 받기 실패는 옛 값으로 두는 처리가 아니라 회차 중단이다(WP-2409)
        if (signal?.aborted && !keyIssued) throw e;
        this.log.warn('저장소 토큰을 받지 못했습니다', { agentUserId: id, error: errMessage(e) });
        fetchError = fetchError ?? e;
      }
    }

    // 고정 노드가 사라져(유예 지남) 영영 Pending 인 Pod(WP-3012) — Secret 의 고정 기록을 지워 다시 만드는 Pod 가 노드에 고정되지 않게 한다.
    // 다시 만드는 호출(recreate)에서만 푼다 — 지우는 중이라 keep 인 Pod 는 풀어도 새 Pod 를 만들지 않아 고정만 조용히 사라진다.
    // 판정은 plan 과 같은 workNodeLost 라 둘이 어긋나지 않는다. Secret 의 노드와 Pod 의 고정 노드가 같을 때만 지운다(그새 다른 노드로
    // 바뀐 기록은 건드리지 않는다). 알림·떠난 기록 삭제는 recreate 분기가 「Secret 에 고정 없음」으로 정하므로 따로 상태를 두지 않는다.
    // pvc 방식은 노드 기록을 쓰지 않아 건드리지 않는다.
    if (
      kind === 'recreate' &&
      this.cfg.workDiskType === 'hostPath' &&
      current.pod &&
      !current.pod.deleting &&
      workNodeLost(current.pod, this.now()) &&
      current.pod.pinnedNode === ann[ANN_WORK_NODE]
    ) {
      this.log.info('작업 노드가 사라져 고정을 풉니다', { agentUserId: id, node: ann[ANN_WORK_NODE] });
      delete ann[ANN_WORK_NODE];
    }

    // 정리를 포기한 AI(WP-3015 리뷰 3 — 총 기한 초과) — 기록 ConfigMap 은 이미 지웠으니 Secret 에 남은 옛 고정도 비운다.
    // Pod 가 아직 그 옛 노드에 있으면 아래에서 같은 노드로 다시 적으므로(고정된 Pod 는 그 노드에만 뜬다), Pod 가 물러날 때까지
    // 비운 상태를 유지한다. 친화 제한(excludeNode)도 Pod 가 **다른 노드에 앉은 것을 확실히** 확인했을 때만 푼다 — Pod 가 없거나
    // 지우는 중이라 여기서 지우면 같은 회차에 아래(947)에서 만드는 Pod 가 제한 없이 옛 노드에 앉아 반쯤 지워진 폴더를 다시 쓴다
    // (WP-3015 리뷰 1). 제한이 풀린 회차에는 그 Pod 노드를 같은 회차 아래(1175)가 Secret 에 기록한다. 넘겨 둔 옮긴 기록이
    // 사라지면 sweepLeftovers 맨 루프(다음 회차)가 먼저 푼다
    const giveUpNode = this.sweepGiveUp.get(id);
    if (giveUpNode !== undefined) {
      if (ann[ANN_WORK_NODE]) this.log.info('작업 폴더 고정을 지웠습니다 — 고정 없이 새 작업 폴더로 뜹니다', { agentUserId: id, node: ann[ANN_WORK_NODE] });
      delete ann[ANN_WORK_NODE];
      // 아직 노드에 앉지 않은 Pod(Pending — nodeName 없음)는 옛 노드에 앉을 수 있어 물러간 것으로 보지 않는다 — 고정된 쪽(pinnedNode)을
      // 먼저 본다(WP-3015 리뷰 5). 지우는 중(deleting) 도 곧 그 자리에서 다시 만드는 Pod 가 되니 물러난 것으로 보지 않는다.
      // 물러난 것으로 보는 것은 다른 노드가 확실히 아닐 때뿐이다(고정 없는 Pending 은 아래 친화 제한(excludeNode)이 옛 노드를 막는다)
      const podNode = current.pod?.pinnedNode ?? current.pod?.nodeName;
      if (podNode !== undefined && podNode !== giveUpNode && !current.pod?.deleting) this.sweepGiveUp.delete(id);
    }

    // hostPath 작업 디스크 노드 — Pod 가 처음 배치되면 그 노드를 적어 둔다. 다시 만들 때(generation·모델 연결 교체) 같은 노드에
    // 고정해 작업 폴더를 잃지 않게. 이미 적힌 값은 바꾸지 않는다(고정된 Pod 는 그 노드에만 뜨므로 같은 값이다).
    // 출처 우선순위: Secret 기존 값 → 떠 있는 Pod 의 nodeName → 떠난 기록의 노드(끄고 곧바로 켠 AI 가 옛 폴더가 있는 노드에 붙게, WP-3002).
    // 정리를 포기한 AI(위 sweepGiveUp)는 Pod 가 물러날 때까지 어느 쪽도 잇지 않는다 — 옛 폴더로 되돌아가지 않게(WP-3015 리뷰 3)
    if (this.cfg.workDiskType === 'hostPath' && !ann[ANN_WORK_NODE] && this.sweepGiveUp.get(id) === undefined) {
      if (current.pod?.nodeName && !current.pod.deleting) {
        ann[ANN_WORK_NODE] = current.pod.nodeName;
        this.log.info('작업 디스크 노드를 기록했습니다', { agentUserId: id, node: current.pod.nodeName });
      } else if (leftover && !current.pod) {
        // Pod 가 없을 때만 — 노드에 고정되지 않은 Pod 가 이미 있으면(Pending·배치 중) 다른 노드에 앉을 수 있어 기록 노드를 잇지 않는다
        ann[ANN_WORK_NODE] = leftover.node;
        this.log.info('떠나기 전 작업 디스크 노드를 이어 적었습니다', { agentUserId: id, node: leftover.node });
      }
    }

    // 키를 받지 않은 채 끊긴 회차는 쓰지 않고 멈춘다
    if (!keyIssued) signal?.throwIfAborted();
    if (!sameRecord(data, oldData) || !sameRecord(ann, oldAnn)) {
      // 키를 이미 받았으면 회차가 끊겨도 받은 키 원문은 마저 적어 다음 회차의 불필요한 회전을 막는다(아래 abortLater)
      const secret = buildAgentSecret(id, ctx.locationId, this.cfg.namespace, data, ann);
      if (keyIssued && signal) {
        // 받은 키 쓰기는 회차가 끊긴 뒤에도 SECRET_WRITE_TIMEOUT_MS 더 기다렸다 끊는다 — 정상 회차의 느린 apply 는 끊지 않는다
        const write = abortLater(signal, SECRET_WRITE_TIMEOUT_MS);
        try {
          await this.cluster.apply(secret, write.signal);
        } finally {
          write.dispose();
        }
      } else {
        await this.cluster.apply(secret, signal);
      }
    }
    // 쓰고 난 뒤에는 끊긴 회차를 중단으로 알린다(받은 키는 위에서 적었다)
    signal?.throwIfAborted();

    if (failure) return { ok: false, message: failure };
    if (!data[SECRET_AGENT_KEY]) return { ok: false };
    if (fetchError && !current.pod) return { ok: false };
    return {
      ok: true,
      claudeVersion: ann[ANN_CLAUDE_VERSION],
      // 원문이 없으면(받으러 간 사이 끊김) 버전 기록만 있어도 Pod 에는 「로그인 정보 없음」
      loginVersion: data[SECRET_LOGIN_INFO] ? ann[ANN_LOGIN_VERSION] : undefined,
      repos: { version: ann[ANN_REPOS_VERSION], hosts: ann[ANN_REPO_HOSTS] },
      workNode: ann[ANN_WORK_NODE],
    };
  }

  /**
   * PVC·Secret 중 아직 지우지 않은 것을 지운다. 이미 deletionTimestamp 가 있으면(파이널라이저 — PVC 는 Pod 가 남아 있는 동안
   * pvc-protection 으로 Terminating 에 머문다) 삭제를 다시 내지 않는다. 하나라도 냈으면 true.
   */
  private async deleteLeftovers(a: ActualAgent, locationId: number, signal?: AbortSignal): Promise<boolean> {
    const id = a.agentUserId;
    // Secret 을 지우기 전에 노드 폴더를 정리 대상으로 기록한다(WP-2358)
    await this.recordLeftover(a, locationId, signal);
    let issued = false;
    if (a.pvc && !a.pvcDeleting) {
      await this.cluster.delete('PersistentVolumeClaim', pvcName(id), signal);
      issued = true;
    }
    if (a.secret && !a.secretDeleting) {
      await this.cluster.delete('Secret', secretName(id), signal);
      issued = true;
    }
    return issued;
  }

  /** desired 에서 빠진 AI — Pod·PVC·Secret 을 지운다. ConfigMap 은 STOPPED 보고 뒤까지 남긴다. */
  private async deleteAgent(a: ActualAgent, locationId: number, signal?: AbortSignal): Promise<void> {
    const id = a.agentUserId;
    if (a.pod && !a.pod.deleting) {
      this.log.info('desired 에서 빠져 Pod 를 지웁니다', { agentUserId: id });
      await this.cluster.delete('Pod', podName(id), signal);
    }
    await this.deleteLeftovers(a, locationId, signal);
  }

  /** 떠난 AI 의 노드 폴더를 정리하는 기능이 켜져 있는지 — hostPath 방식이고 유예 일수가 0 보다 클 때만. */
  private sweepEnabled(): boolean {
    return this.cfg.workDiskType === 'hostPath' && this.cfg.workSweepGraceDays > 0;
  }

  /**
   * 떠나는 AI 의 노드 폴더를 정리 대상으로 기록한다(WP-2358) — 기록 ConfigMap(노드·떠난 시각)을 만든다.
   * 반드시 Secret 을 지우기 전에 부른다: 폴더가 있는 노드는 Secret 어노테이션(`work-node`)이 거의 유일한 기록이라 Secret 이 지워지면 잃는다.
   * 기록을 못 쓰면 던져서 Secret 을 지우지 않고 다음 회차에 다시 한다. 이미 있으면 건드리지 않는다 — 떠난 시각(left-at)이 유예 기간의 시작점이라 바꾸면 안 된다.
   * 노드는 Secret 어노테이션, 없으면 Pod 가 배치된 노드. 둘 다 모르면(한 번도 뜬 적 없음) 지울 폴더도 없으니 기록하지 않는다.
   */
  private async recordLeftover(a: ActualAgent, locationId: number, signal?: AbortSignal): Promise<void> {
    if (!this.sweepEnabled()) return;
    const node = a.workNode ?? a.pod?.nodeName;
    if (!node) return;
    const id = a.agentUserId;
    if (await this.cluster.exists('ConfigMap', leftoverName(id), signal)) return;
    await this.writeLeftover(id, locationId, node, this.now(), undefined, signal);
    this.log.info('작업 폴더 정리 대상으로 기록했습니다', { agentUserId: id, node, graceDays: this.cfg.workSweepGraceDays });
  }

  /**
   * 떠난 기록 ConfigMap 을 쓴다 — 처음 기록(recordLeftover)·keepRecord 의 left-at 갱신·정리 표시(sweep-started·sweep-ran) 갱신이
   * 같은 모양으로 쓴다. 표시(marks)를 넘기지 않으면 표시가 없는 기록이 되니, 이미 있는 기록을 다시 쓸 때는 {@link leftoverMarks} 로
   * 기존 표시를 그대로 넘겨 잃지 않게 한다. 새로 만든 객체라 목록에서 읽은 서버 메타데이터(managedFields·resourceVersion)가 섞이지 않는다.
   */
  private async writeLeftover(id: number, locationId: number, node: string, leftAt: Date, marks?: LeftoverMarks, signal?: AbortSignal): Promise<void> {
    await this.cluster.apply(buildLeftoverConfigMap(id, locationId, this.cfg.namespace, node, leftAt, marks), signal);
  }

  /**
   * 떠난 AI 의 노드 작업 폴더 정리(WP-2358) — 기록(ConfigMap)마다 {@link planLeftovers} 가 정한 일을 한다.
   * 판정은 이번 회차 처음에 읽은 목록 기준이고 AI 조정보다 먼저 돈다(이유는 reconcileOnce). AI 의 Pod·Secret 등 runner 리소스가 하나라도 남아 있으면 정리하지 않는다 —
   * 아직 끄는 중이거나 되살아나는 중이라 폴더를 쓰고 있을 수 있어서다(판정은 planLeftovers 가 한다).
   * 한 건의 실패(ClusterError 등)는 다른 건을 막지 않고 로그만 남긴다. 돌려주는 값: 돌고 있는(Running) 정리 Pod 의 끝남을 'wait'(15초)로,
   * 지우는 중(deleting)인 Pod 을 **desired(돌아온) AI 일 때에만** 'soon'(5초)으로 다시 보러 온다 — 떠난 AI 의 죽은 노드 정리 Pod 는
   * 5초마다 전체 조정을 돌리지 않게 주기 조회에 맡긴다(WP-3015 리뷰 2). **이번 회차에 정리 Pod 를 지운 held(돌아온) 도 'soon'** — 지우는 결과를
   * 확인하러 곧 다시 본다(WP-3015 리뷰 6). 시작 전(Pending)·실패 뒤 대기·재시도 간격처럼 길게 기다리는 일은
   * 힌트를 내지 않고 다음 주기(desired 의 pollIntervalSeconds)에 맡긴다 — 풀리지 않는 동안 조정이 계속 돌지 않게(WP-3015 리뷰 5).
   * 힌트와 무관하게 held 인 AI 는 이번 회차 조정에서 뺀다(부르는 쪽이 알아서 빼고, 던지지 않는다).
   */
  private async sweepLeftovers(
    locationId: number,
    resources: ManagedResources,
    collected: ReturnType<typeof collectLeftovers>,
    leftoverById: Map<number, Leftover>,
    desiredIds: Set<number>,
    actualIds: Set<number>,
    workNodeMap: Map<number, string>,
    signal?: AbortSignal,
  ): Promise<{ retry: Retry | undefined; held: Set<number> }> {
    const held = new Set<number>();
    if (!this.sweepEnabled()) return { retry: undefined, held };
    const { sweeps, moved: movedRecords, movedSweeps } = collected;
    // 기록 맵은 회차의 `round.leftovers` 를 그대로 쓴다 — 같은 회차의 ensureSecret 도 그 맵을 보기 때문에, 여기서 기록을 빼면(giveUp)
    // 같은 회차에 옛 노드를 잇지 않는다. 따로 새로 만들면 빈 자리가 보이지 않아 옛 고정이 이어진다(WP-3015 리뷰 3)
    const leftovers = collected.leftovers;
    const known = new Set(leftovers.map((l) => l.agentUserId));
    // 이번 회차 목록에 있는 옮긴 기록 이름 — 같은 회차에 쓴 것은 더한다(클러스터에 다시 묻지 않는다)
    const movedNames = new Set(movedRecords.map((r) => r.name));
    // 정리를 포기한 옛 노드의 친화 제한(excludeNode) — giveUp 이 넘겨 둔 **옮긴 기록이 남아 있는 동안만** 지킨다(그 옛 폴더가 아직
    // 거기 있기 때문). 기록이 사라지면 옛 폴더는 이미 지워진 것이니 제한도 풀어 그 노드를 다시 쓰게 한다(WP-3015 리뷰 2·6).
    // giveUp 은 기록을 넘긴 뒤에만 제한을 걸어(같은 회차) 다음 회차 목록에 기록이 없을 리 없다
    for (const [id, node] of this.sweepGiveUp) {
      if (!movedRecords.some((r) => r.agentUserId === id && r.node === node)) this.sweepGiveUp.delete(id);
    }
    // 다른 길로(관리자 삭제 등) 사라진 기록의 로그 표시는 버린다 — 묵은 id 가 쌓이지 않게
    for (const id of this.keptRecordLogged) if (!known.has(id)) this.keptRecordLogged.delete(id);
    // desired 에 있는 AI 의 정리 Pod 는 기록이 있든 없든 폴더를 비우는 중일 수 있다 — 사라질 때까지 그 AI 는 조정하지 않는다
    for (const id of sweeps.keys()) if (desiredIds.has(id)) held.add(id);

    // 라벨은 있는데 노드·시각을 읽을 수 없는 기록 — 엉뚱한 노드에 정리 Pod 를 띄우지 않으려 건너뛰므로, 사람이 알도록 경고만 한다(지우지 않는다)
    const validNames = new Set(leftovers.map((l) => leftoverName(l.agentUserId)));
    const invalid = resources.configMaps
      .filter((cm) => cm.metadata?.labels?.[LEFTOVER_LABEL] !== undefined && !validNames.has(cm.metadata?.name ?? ''))
      .map((cm) => cm.metadata?.name ?? '');
    if (invalid.length > 0) this.log.warn('읽을 수 없는 작업 폴더 정리 기록이 있습니다', { names: invalid });

    const graceMs = this.cfg.workSweepGraceDays * 86_400_000;
    // 정리 Pod 를 Running·Failed 로 **본 적 있음**을 기록에 적는다(sweep-ran) — rm 이 돌았다는 유일한 증거다.
    // Pod 를 만들기 직후에 적는 sweep-started 와 달리, 이 표시가 있어야 Pod 가 지워진 뒤에도 「다시 정리할지(증거 있음) 폴더를 남길지
    // (증거 없음)」를 가릴 수 있다(WP-3015 리뷰 3). 시작 전(Pending) Pod 는 아직 rm 이 돌지 않았으니 적지 않는다.
    // 기록이 이미 표시를 가졌으면 쓰지 않는다 — 회차마다 apply 가 쌓이지 않게.
    // 판정(planLeftovers)보다 **먼저** 적는다 — 표시를 쓴 뒤에야 Pod 를 지우는 판정(retry)을 내릴 수 있다. 표시 쓰기가 실패하면
    // 기록에 증거가 없으니 plan 은 Pod 를 지우지 않고(wait) 다음 회차에 다시 시도한다(WP-3015 리뷰 4).
    // 지우는 중(deleting)인 Running·Failed 도 증거로 적는다 — rm 이 돌다 끝나는 Pod 는 취소·재시도가 지운 것이어도 rm 이 돌았다는
    // 사실이 변하지 않고, 증거가 없으면 그 폴더가 keepRecord 로 다시 이어져 반쯤 지워진 폴더에 고정된다(WP-3015 7차 리뷰 4).
    // 취소와의 경합은 여기가 아니라 취소의 Pod 삭제 전제 조건(resourceVersion → 409 를 다음 회차로 미룸)이 맡는다(WP-3016)
    for (const [id, sweep] of sweeps) {
      const record = leftoverById.get(id);
      if (!record || record.sweepRan) continue;
      if (sweep.phase !== 'running' && sweep.phase !== 'failed') continue;
      try {
        const stamp = this.now();
        // 정리 Pod 가 Running·Failed 까지 갔으니 시작 전(Pending) 기한을 넘겨 다시 만든 횟수(WP-3094)는 의미를 잃는다 — 표시를 쓸 때 함께 버린다
        const marks = { ...leftoverMarks(record), sweepRan: stamp };
        delete marks.sweepPendingTries;
        await this.writeLeftover(id, locationId, record.node, record.leftAt, marks, signal);
        // 방금 쓴 표시를 같은 회차의 판정이 보게 기록에도 싣는다(writeLeftover 는 클러스터만 바꾼다)
        record.sweepRan = stamp;
        delete record.sweepPendingTries;
      } catch (e) {
        // 표시를 못 써도 이번 회차의 판정은 그대로 진행한다 — 다음 회차가 Pod 를 다시 보고 다시 적는다
        if (signal?.aborted) throw e;
        this.log.warn('정리를 시작했다는 표시를 쓰지 못했습니다 — 다음 조정 때 다시 합니다', { agentUserId: id, error: errMessage(e) });
      }
    }
    const actions = planLeftovers({ leftovers, sweeps, desiredIds, actualIds, workNodeIds: new Set(workNodeMap.keys()), desiredSince: this.desiredSince, now: this.now(), graceMs });
    const tasks: ({ id: number; kind: SweepTaskKind; run: () => Promise<Retry | undefined> } & SweepTaskOpts)[] = [];
    // 한 건의 할 일을 묶음에 넣는다 — 힌트를 내지 않는 일은 run 이 undefined 를 돌려준다
    const addTask = (id: number, kind: SweepTaskKind, run: () => Promise<Retry | undefined>, opts: SweepTaskOpts = {}): void => {
      tasks.push({ id, kind, run, ...opts });
    };

    // 이번 회차에 정리 Pod 를 지운 AI — held 와 함께 곧(5초) 다시 보러 온다(아래 반환부, WP-3015 리뷰 6)
    const dropped = new Set<number>();
    for (const action of actions) {
      const id = action.agentUserId;
      const sweep = sweeps.get(id);
      switch (action.kind) {
        case 'cancel':
          // 돌아온 AI 의 폴더는 지우면 안 된다 — 시작 전·끝난 정리 Pod 가 남았으면 그것부터 지운다(Running 인 정리 Pod 는 planLeftovers 가 wait 로 돌려 여기 오지 않는다 — 끊으면 반쯤 지운 폴더가 남는다)
          addTask(id, action.kind, async () => {
            // 목록을 읽은 뒤 정리 Pod 가 Running(rm 시작)이 됐을 수 있다 — 목록 때의 resourceVersion 을 전제 조건으로 걸어 바뀌었으면 서버가 409 로
            // 거절하게 한다(WP-3016). 거절되면 뒤 ConfigMap 삭제까지 가지 않아 기록이 남고, 아래 공용 catch 가 다음 회차로 미룬다
            const dropSweepPod = async () => {
              if (sweep && !sweep.deleting) {
                // 목록 때 resourceVersion 전제 조건 — 그사이 Pod 가 바뀌었으면 409 로 지우지 않는다(WP-3016)
                await this.cluster.delete('Pod', sweepPodName(id), signal, { resourceVersion: sweep.resourceVersion });
                dropped.add(id);
                // 시작 전(Pending) Pod 를 지우는 순간 — 영영 시작 못 하는 Pod(고정 노드 사라짐·cordon·이미지 받기 실패)가
                // 돌아온 AI 를 계속 붙들지 않게 경고로 남긴다(WP-3015 리뷰 1). delete 가 성공한 뒤에 남긴다 — 409 로 미뤄지면
                // 로그와 실제가 어긋나고(WP-3015 리뷰 6), 문구는 기한(sweep-started)을 실제로 쟀는지에 따라 고른다
                if (sweep.phase === 'pending') {
                  // 기한(SWEEP_PENDING_WAIT_MS)을 실제로 쟀을 때만 기한 문구를 쓴다 — 증거 없는 취소(리뷰 1)는 기다림이 없어
                  // 표시만 있다고 「기한 초과」로 적으면 로그가 실제와 어긋난다(WP-3015 리뷰 6)
                  const started = leftoverById.get(id)?.sweepStarted?.getTime();
                  const waitedOut = started !== undefined && this.now().getTime() - started >= SWEEP_PENDING_WAIT_MS;
                  this.log.warn(waitedOut ? '정리 Pod 가 기한 안에 시작되지 않아 지우고 정리를 취소합니다' : '아직 시작하지 않은 정리 Pod 를 지우고 정리를 취소합니다', {
                    agentUserId: id,
                  });
                }
              }
            };
            if (action.keepRecord) {
              await dropSweepPod();
              // 기록이 돌아온 AI 의 노드를 잇는 유일한 출처 — Secret 에 work-node 가 적힐 때까지 둔다(WP-3002)
              // 그동안 AI 는 돌아와 있으니 left-at 을 지금으로 새로 한다 — 옛 시각이 남으면 Secret 에 잇기 전에 다시 떠날 때
              // 유예가 이미 지났다고 보고 바로 정리해 새 작업을 지우고, 이어 적지 못한 채 오래 머물러도 마찬가지다. 노드는 그대로 둔다.
              // 다만 회차마다 쓰면 apply 가 쌓이므로 left-at 이 KEEP_RECORD_REFRESH_MS 이상 묵었을 때만 다시 쓴다(유예 일 단위라 1시간 오차는 무해).
              // 이 취소는 「폴더를 손대지 않았다」는 뜻이라 옛 정리 표시(sweep-started)는 함께 지운다 — 남기면 AI 가 다시 떠날 때
              // 유예(7일)를 건너뛰고 10분 뒤 바로 정리된다(WP-3015 리뷰 5). rm 증거(sweep-ran)는 남긴다(그 폴더는 다시 정리해야 한다)
              const record = leftoverById.get(id);
              const now = this.now();
              const stale = record ? now.getTime() - record.leftAt.getTime() >= KEEP_RECORD_REFRESH_MS : false;
              // 돌아온 AI 의 기록이라 시작 전 정리 Pod 의 시도 횟수(sweepPendingTries)는 일부러 잇지 않는다 — 다시 떠나면 0 부터 센다(WP-3094)
              const marks = record?.sweepRan ? { sweepRan: record.sweepRan } : {};
              const hasOldMark = Boolean(record?.sweepStarted);
              if (record && (stale || hasOldMark)) {
                // 표시만 지우는 쓰기일 때는 left-at 을 건드리지 않는다 — 유예의 시작점이 1시간도 안 됐는데 앞으로 밀리지 않게
                await this.writeLeftover(id, locationId, record.node, stale ? now : record.leftAt, marks, signal);
                if (hasOldMark) delete record.sweepStarted;
              }
              // 로그는 AI 마다 한 번만 — 기록을 두는 동안 회차마다 같은 줄이 쌓이지 않게
              if (!this.keptRecordLogged.has(id)) {
                this.keptRecordLogged.add(id);
                this.log.info('작업 폴더 정리를 취소했습니다 — 노드를 Secret 에 옮겨 적을 때까지 기록을 둡니다', { agentUserId: id });
              }
            } else {
              // AI 가 떠나 있는 사이 다른 노드로 옮겨졌으면(Secret 의 work-node 가 기록 노드와 다름) 옛 노드의 폴더는 이 기록이 지워지면 아무도 모르게 남는다(WP-3081)
              // — 지우기 전에 「옮긴 노드」 기록을 먼저 남긴다. 정리 Pod 가 이미 성공했으면 옛 폴더가 비었으니 남기지 않는다(Pending 이어도 지우는 것이라 남긴다).
              // 같은 (AI, 노드) 기록이 이미 있으면(앞 회차가 쓰고 이 기록 삭제만 실패) 덮어쓰지 않는다 — moved-at 이 유예 시작점이라 밀리면 안 된다.
              // 옮긴 기록 쓰기 실패는 그 자리에서 잡고, 뒤의 삭제가 던지면 아래 공용 catch 가 받아 떠난 기록이 남고 다음 회차에 다시 한다.
              const leftover = leftoverById.get(id);
              const nowNode = workNodeMap.get(id);
              if (leftover && nowNode && nowNode !== leftover.node && sweep?.phase !== 'succeeded') {
                const movedRecordName = movedName(id, leftover.node);
                if (!movedNames.has(movedRecordName)) {
                  // 옮긴 기록 쓰기 실패는 따로 잡는다(WP-3081 리뷰 후속) — AI 는 다른 노드(nowNode)로 옮겨 정리 Pod 의 노드와 겹치지 않으니
                  // 공용 catch 의 held 로 조정을 막을 까닭이 없다. 떠난 기록·정리 Pod 는 그대로 두고 다음 회차에 다시 쓴다.
                  try {
                    await this.cluster.apply(buildMovedConfigMap(id, locationId, this.cfg.namespace, leftover.node, this.now()), signal);
                  } catch (e) {
                    if (signal?.aborted) throw e;
                    this.log.warn('옮긴 노드 기록을 쓰지 못했습니다 — 다음 조정 때 다시 합니다', { agentUserId: id, node: leftover.node, error: errMessage(e) });
                    return undefined;
                  }
                  movedNames.add(movedRecordName);
                  this.log.info('옮긴 노드의 작업 폴더를 정리 대상으로 기록했습니다', { agentUserId: id, node: leftover.node });
                }
              }
              // 정리가 성공한 기록은 기록을 먼저 지운다(done 경로와 같은 순서) — 정리 Pod 를 먼저 지우고 기록 삭제만 실패하면 다음 회차에
              // 「정리 성공」 표시가 사라져 keepRecord 로 떨어지고 폴더가 비워진 옛 노드에 고정된다.
              // 정리 Pod 가 아직 성공하지 않았으면(시작 전·실패) 거꾸로 Pod 를 먼저 — 기록만 지워지고 Pod 삭제가 실패하면 기록 없는 Pod 가
              // 돌아온 AI 의 폴더를 지우기 시작할 수 있다. 기록이 남아 있으면 다음 회차의 취소가 Pod 삭제를 다시 한다
              const swept = sweep?.phase === 'succeeded';
              if (!swept) await dropSweepPod();
              await this.cluster.delete('ConfigMap', leftoverName(id), signal);
              if (swept) await dropSweepPod();
              this.keptRecordLogged.delete(id);
              // 이미 떠 있는(실제 리소스가 남은) 돌아온 AI — 지울 주체가 없어 기다려도 풀리지 않으므로 기록만 지우고 정상 조정으로
              // 돌린다. 폴더는 그 AI 가 지금 쓰고 있어 그대로 두고, 사람이 볼 수 있게 경고로 남긴다(WP-3015 리뷰 2).
              // 회차의 leftovers 에서도 함께 뺀다 — 기록을 지우고 맵에 남기면 같은 회차의 ensureSecret 이 그 기록 노드를 Secret 에
              // 이어 적어 새 Pod 를 반쯤 지워진 폴더 노드에 고정한다(로그는 「폴더는 그대로」 — 증거 있는 기록은 고정에 쓰지 않는다,
              // WP-3015 리뷰 3. giveUp 과 같은 처리)
              if (action.warn) {
                leftoverById.delete(id);
                this.log.warn('돌아온 AI 가 이미 그 작업 폴더를 쓰고 있어 정리 기록을 취소했습니다 — 폴더는 그대로 둡니다', { agentUserId: id });
              }
              this.log.info('작업 폴더 정리를 취소했습니다', { agentUserId: id });
            }
            return undefined;
          }, { holdOnFailure: () => desiredIds.has(id), podPrecondition: true });
          break;
        case 'sweep':
          addTask(id, action.kind, async () => {
            // apply 전에 먼저 붙든다 — 표시 쓰기 실패는 물론 Pod 생성이 거절(quota·PodSecurity·5xx)돼도 그 AI 를 이번 회차에
            // 만들지 않는다: 기록에 증거(sweep-ran)가 있는 폴더는 정리가 끝날 때까지 앉아 있을 수 없다(WP-3015 리뷰 3)
            if (desiredIds.has(id)) held.add(id);
            // Pod 를 만든 다음에 표시를 적는다 — 만들지 못하면(quota·PodSecurity·검증) 표시만 남아 10 분 뒤로 밀리지 않고
            // 다음 주기에 곧바로 다시 시도한다(WP-3015 리뷰 7). 간격을 다시 시작하려 매번 새 시각을 적고, 이미 적힌 표시(sweep-ran)는
            // 남긴다. 노드는 기록 어노테이션을 다시 읽지 않고 action.node 를 쓴다(목록 때 값과 어긋나지 않게)
            await this.cluster.apply(buildSweepPod(id, locationId, this.cfg, action.node), signal);
            const record = leftoverById.get(id);
            if (record) {
              await this.writeLeftover(id, locationId, action.node, record.leftAt, { ...leftoverMarks(record), sweepStarted: this.now() }, signal);
            }
            this.log.info('작업 폴더 정리 Pod 를 만들었습니다', { agentUserId: id, node: action.node });
            return undefined;
          });
          break;
        case 'finish':
          // 기록을 먼저 지운다 — 정리 Pod 지우기가 실패해도 기록 없는 정리 Pod 로 다음 회차에 치워지고, 반대면 이미 끝난 정리를 처음부터 다시 돌린다
          addTask(id, action.kind, async () => {
            await this.cluster.delete('ConfigMap', leftoverName(id), signal);
            this.keptRecordLogged.delete(id);
            if (action.skipped) {
              // 폴더에 적힌 소유 위치가 이 위치가 아니다 — AI 가 다른 위치로 옮겨 가 지금 쓰는 폴더라 지우지 않았다. 지웠다는 알림은 싣지 않는다
              this.log.warn('작업 폴더가 다른 위치의 것이라 지우지 않았습니다', { agentUserId: id, node: action.node });
            } else if (action.freedKib === 0) {
              // 폴더가 이미 없었다 — 해방한 것이 없으니 「정리했습니다 — 0 KiB」 알림은 싣지 않는다
              this.log.info('지울 작업 폴더가 이미 없었습니다', { agentUserId: id, node: action.node });
            } else {
              this.sweepNotices.set(id, { at: this.now().getTime(), node: action.node, freedKib: action.freedKib });
              this.log.info('작업 폴더를 지웠습니다', { agentUserId: id, node: action.node, freedKiB: action.freedKib });
            }
            await this.cluster.delete('Pod', sweepPodName(id), signal);
            return undefined;
          });
          break;
        case 'retry':
          // 실패한 정리 Pod 만 지운다 — 기록이 남아 있어 사라진 뒤 다음 회차에 새로 만든다.
          // 돌아온 AI 의 재시도 — 새 정리 Pod 가 폴더를 지우는 동안 AI 를 만들지 않는다(held)
          addTask(id, action.kind, async () => {
            // 지우기 전에 먼저 붙든다 — 삭제가 실패해도(Pod 가 그대로 있어도) 기록에 증거(sweep-ran)가 있는 그 폴더는
            // 반쯤 지워졌을 수 있어 AI 를 앉힐 수 없다(WP-3015 리뷰 3)
            if (desiredIds.has(id)) held.add(id);
            // 떠난(desired 아님) AI 의 시작 전(Pending) 기한 초과 — 다시 만든 횟수를 먼저 1 올려 기록에 남긴다(WP-3094). 횟수를 올린 뒤에야 Pod 를
            // 지운다: 거꾸로면 쓰기가 실패하는 회차마다 Pod 만 지워져 횟수가 안 쌓이고 영영 되풀이된다. 쓰기가 던지면 Pod 는 그대로 두고
            // 공용 catch 로 간다(다음 회차에 다시). 돌아온 AI 는 총 기한(SWEEP_GIVE_UP_MS)이 끊어 횟수를 적지 않는다
            if (!desiredIds.has(id) && sweep?.phase === 'pending') {
              const record = leftoverById.get(id);
              if (record) {
                const tries = (record.sweepPendingTries ?? 0) + 1;
                await this.writeLeftover(id, locationId, record.node, record.leftAt, { ...leftoverMarks(record), sweepPendingTries: tries }, signal);
                record.sweepPendingTries = tries;
              }
            }
            // 목록 때 resourceVersion 전제 조건 — 기한을 넘긴 시작 전 Pod 가 그사이 시작(Succeeded·Running, rm 시작)됐으면 409 로
            // 지우지 않고 다음 회차의 새 목록으로 다시 판정한다(WP-3016 과 같은 막다름 — 취소가 아니라 재시도여도 멈춰야 한다)
            await this.cluster.delete('Pod', sweepPodName(id), signal, sweep && !sweep.deleting ? { resourceVersion: sweep.resourceVersion } : undefined);
            // 시작 전(Pending) 은 실패가 아니라 기한 초과 재시도다 — 로그가 실패만 찾지 않게 구분하고 상태를 함께 남긴다
            this.log.info(sweep?.phase === 'pending' ? '정리 Pod 가 기한 안에 시작되지 않아 지웁니다 — 다시 만듭니다' : '실패한 작업 폴더 정리 Pod 를 지웁니다 — 다시 만듭니다', {
              agentUserId: id,
              phase: sweep?.phase,
            });
            dropped.add(id);
            return undefined;
          }, { holdOnFailure: () => desiredIds.has(id), podPrecondition: true });
          break;
        case 'abandon':
          // 떠난 AI 의 시작 전(Pending) 정리 Pod 가 기한을 넘기고 다시 만든 횟수도 상한에 닿았다(WP-3094) — 기록 노드가 사라지는 등으로
          // 영영 시작하지 못하는 Pod 와 기록을 버린다. 기록은 떠난 AI 의 것이라 옮긴 노드 기록으로 넘기지 않는다(그 노드의 폴더는 사람이 지운다).
          // Pod 를 먼저 지운다 — Pod 삭제가 실패하면 기록이 남아 다음 회차에 같은 판정을 다시 하고, 기록을 먼저 지우면 기록 없는 정리 Pod 만 남는다.
          // 목록 때 resourceVersion 전제 조건 — 그사이 Pod 가 시작됐으면 409 로 미루고 다음 회차에 새 목록으로 다시 판정한다.
          // 떠난 AI 만 오므로 held 로 붙들지 않는다
          addTask(id, action.kind, async () => {
            await this.cluster.delete('Pod', sweepPodName(id), signal, sweep && !sweep.deleting ? { resourceVersion: sweep.resourceVersion } : undefined);
            await this.cluster.delete('ConfigMap', leftoverName(id), signal);
            leftoverById.delete(id);
            this.keptRecordLogged.delete(id);
            this.log.warn('기한 안에 시작하지 못하는 정리 Pod 를 포기하고 기록을 지웁니다 — 노드의 작업 폴더는 직접 지워야 합니다', {
              agentUserId: id,
              node: action.node,
              tries: action.tries,
            });
            return undefined;
          }, { podPrecondition: true });
          break;
        case 'giveUp':
          // 총 기한을 넘긴 정리 — 기록과 옛 고정을 버려 고정 없이 새 폴더로 뜨게 한다(WP-3015 리뷰 3·5 — 정리 Pod 는 없는 회차에만 온다).
          // held 로 잡지 않는다 — 기다려도 끝나지 않는 기록이 그 AI 를 영영 조정하지 못하게 붙들어 두기 때문이다.
          // 정리 Pod 를 지우는 갈래는 없다 — planLeftovers 는 정리 Pod 가 없을 때만 이 결과를 내므로(증거가 있고 Pod 없는 회차),
          // Pod 삭제·dropped 는 이 자리에서 할 수 없다(WP-3015 리뷰 5 — 늘 거짓이던 죽은 갈래를 지움)
          addTask(id, action.kind, async () => {
            const record = leftoverById.get(id);
            // 기록을 지우기 전에 **옮긴 노드 기록으로 넘긴다** — 떠난 기록을 통째로 지우면 아무도 옛 폴더를 지우지 않아 디스크가 샌다
            // (WP-3015 리뷰 3). 넘긴 기록은 main 의 planMovedNodes·moved 정리 Pod 가 유예(7일) 뒤 옛 노드 폴더를 지우고, 그동안
            // ensureSecret 이 옛 노드를 잇지 않아(sweepGiveUp) 옛 폴더를 다시 쓰지 않는다. 쓰기가 실패하면 기록도 지우지 않고
            // 다음 회차에 다시 시도한다 — 기록만 지워지면 되돌릴 수 없다
            if (record) {
              const movedRecordName = movedName(id, record.node);
              if (!movedNames.has(movedRecordName)) {
                await this.cluster.apply(buildMovedConfigMap(id, locationId, this.cfg.namespace, record.node, this.now()), signal);
                movedNames.add(movedRecordName);
              }
            }
            await this.cluster.delete('ConfigMap', leftoverName(id), signal);
            // 같은 회차의 ensureSecret 이 옛 노드를 잇지 않게 기록부터 뺀다(round.leftovers 는 이 맵과 같다)
            leftoverById.delete(id);
            this.keptRecordLogged.delete(id);
            // Secret 에 이미 옛 노드가 적혀 있으면(앞 회차가 잇고 난 뒤에 증거가 생긴 경우) 고정까지 비운다 — 옛 노드를 함께
            // 기억해 Pod 가 그 노드에서 물러날 때까지 ensureSecret 이 다시 잇지 않게 한다
            if (record) this.sweepGiveUp.set(id, record.node);
            this.log.warn('작업 폴더 정리가 기한을 넘겨 기록을 버렸습니다 — 고정 없이 새 작업 폴더로 뜹니다', { agentUserId: id });
            return undefined;
          }); // Pod 없는 회차에만 나오므로 전제 조건(podPrecondition)이 없다 — 리뷰 5
          break;
        case 'wait':
          // 돌고 있는(Running) 정리 Pod 만 끝나기를 곧 다시 보러 온다('wait', 15초). 지우는 중(deleting)은 곧 사라지니 짧게('soon', 5초) 다시 본다 —
          // 단 desired(돌아온) AI 일 때만: 떠난 AI 의 죽은 노드에서 Terminating 에 멈춘 정리 Pod 하나가 5초마다 전체 조정을 끝없이
          // 돌리는 일이 없도록 주기 조회에 맡긴다(WP-3015 리뷰 2). deleting 은 phase 와 무관하게 여기서 먼저 가른다(지우는 중 Running 도
          // 아직 'running' 이다). 시작 전(Pending)·실패 뒤 대기·재시도 간격처럼 길게 기다리는 일은 힌트를 내지 않는다(리뷰 5)
          if (sweep?.deleting) {
            if (desiredIds.has(id)) addTask(id, action.kind, async () => 'soon');
          } else if (sweep?.phase === 'running') addTask(id, action.kind, async () => 'wait');
          // desired 에 돌아온 AI 의 'wait' 는 폴더를 지우지 않고 기다리는 것 — 그 AI 는 이번 회차에 조정하지 않는다(반쯤 지워진 폴더를 새로 만드는 사고를 막는다)
          if (desiredIds.has(id)) held.add(id);
          break;
      }
    }

    // 옮긴 노드 기록(WP-3081) — 떠난 기록과 따로 판정한다. 정리 Pod 가 떠난 정리 Pod 와 라벨·이름이 달라 서로의 수집·orphan 판정에 섞이지 않는다.
    // held 규칙 하나: desired AI 가 정리 Pod 의 노드와 「겹칠 수 있음」(Secret work-node 가 없거나 그 노드와 같음 — 고정이 풀린 AI Pod(WP-3012)가
    // 옛 노드에 앉거나 옛 폴더를 다시 쓴다)이고 그 정리 Pod 가 끝나지 않았으면(Pending·Running·지우는 중 — 기록이 있든 없든) 그 AI 는 이번 회차에
    // 조정하지 않는다. rm -rf 중인 폴더를 AI 가 함께 쓰지 않게. work-node 가 확실히 다른 노드면 옛 노드 폴더라 AI 와 무관하다.
    const mayOverlap = (id: number, node: string | undefined): boolean => {
      if (!desiredIds.has(id)) return false;
      const current = workNodeMap.get(id);
      // 정리 Pod 의 노드를 모르면 겹칠 수 있다고 본다(안전한 쪽)
      return current === undefined || node === undefined || current === node;
    };
    // 정리 Pod 의 노드는 sweep.nodeName — 기록이 있으면 기록 노드(collectLeftovers 가 채움), 없으면 Pod 의 spec.nodeName
    for (const sweep of movedSweeps.values()) {
      if (sweep.phase === 'succeeded' || sweep.phase === 'failed') continue;
      if (mayOverlap(sweep.agentUserId, sweep.nodeName)) held.add(sweep.agentUserId);
    }
    // 실패했을 때 그 AI 와 정리 Pod 의 노드가 겹칠 수 있으면 조정하지 않는다(WP-3081, 떠난 기록 cancel 과 같은 뜻)
    const holdIfOverlap = (id: number, node: string | undefined) => ({ holdOnFailure: () => mayOverlap(id, node), podPrecondition: true as const });
    // 읽을 수 없는 옮긴 노드 기록(라벨은 있는데 노드·시각·이름 해시가 맞지 않아 건너뛴 것) — 떠난 기록의 invalid 와 같이 경고만 한다(지우지 않는다)
    if (collected.invalidMoved.length > 0) this.log.warn('읽을 수 없는 옮긴 노드 작업 폴더 정리 기록이 있습니다', { names: collected.invalidMoved });
    for (const action of planMovedNodes({ moved: movedRecords, movedSweeps, workNodeById: workNodeMap, desiredIds, now: this.now(), graceMs })) {
      const { record } = action;
      const id = record.agentUserId;
      const podName = record.podName;
      const sweep = movedSweeps.get(podName);
      switch (action.kind) {
        case 'cancel':
          // 옛 폴더를 다시 쓰는 중 — 정리 Pod(있으면)부터 지우고 기록을 지운다. 정리 Pod 는 목록 때 resourceVersion 을 전제로 걸어 그 뒤 Running 이 됐으면 409 로 거절되게 한다(WP-3016)
          addTask(
            id,
            'moved-cancel',
            async () => {
              if (sweep && !sweep.deleting) await this.cluster.delete('Pod', podName, signal, { resourceVersion: sweep.resourceVersion });
              await this.cluster.delete('ConfigMap', record.name, signal);
              this.log.info('옮긴 노드 작업 폴더 정리를 취소했습니다', { agentUserId: id, node: record.node });
              return undefined;
            },
            holdIfOverlap(id, record.node),
          );
          break;
        case 'stop':
          // work-node 를 아직 모르는 desired AI 의 시작 전(Pending) 정리 Pod — 정리 Pod 만 지우고 기록은 남긴다. 영영 안 뜨는 Pending 이 AI 를
          // 영영 held 로 막지 않게 하려는 것이다. Pod 가 사라진 회차에 held 가 풀려 AI 가 조정되고 work-node 가 적히면 기록을 다시 판정한다.
          // 목록 때 resourceVersion 을 전제로 걸어 그사이 Running(rm 시작)이 됐으면 409 로 끊지 않는다(WP-3016)
          addTask(
            id,
            'moved-stop',
            async () => {
              if (sweep && !sweep.deleting) await this.cluster.delete('Pod', podName, signal, { resourceVersion: sweep.resourceVersion });
              this.log.info('작업 노드가 정해지지 않아 옮긴 노드 정리 Pod 를 멈춥니다 — 기록은 둡니다', { agentUserId: id, node: record.node });
              return undefined;
            },
            holdIfOverlap(id, record.node),
          );
          break;
        case 'sweep':
          addTask(id, 'moved-sweep', async () => {
            await this.cluster.apply(buildMovedSweepPod(id, locationId, this.cfg, record.node), signal);
            this.log.info('옮긴 노드의 작업 폴더 정리 Pod 를 만들었습니다', { agentUserId: id, node: record.node });
            return undefined;
          });
          break;
        case 'finish':
          // 기록을 먼저 지운다 — 떠난 기록의 finish 와 같은 이유
          addTask(id, 'moved-finish', async () => {
            await this.cluster.delete('ConfigMap', record.name, signal);
            if (action.skipped) {
              this.log.warn('옮기기 전 노드의 작업 폴더가 다른 위치의 것이라 지우지 않았습니다', { agentUserId: id, node: record.node });
            } else if (action.freedKib === 0) {
              // 지울 폴더가 없었다 — 떠난 기록의 0 KiB 가지와 같게 「지웠다」고 말하지 않는다
              this.log.info('옮기기 전 노드의 작업 폴더가 이미 없었습니다', { agentUserId: id, node: record.node });
            } else {
              this.log.info('옮기기 전 노드의 작업 폴더를 지웠습니다', { agentUserId: id, node: record.node, freedKiB: action.freedKib });
            }
            await this.cluster.delete('Pod', podName, signal);
            return undefined;
          });
          break;
        case 'retry':
          addTask(id, 'moved-retry', async () => {
            await this.cluster.delete('Pod', podName, signal);
            this.log.info('실패한 옮긴 노드 정리 Pod 를 지웁니다 — 다시 만듭니다', { agentUserId: id, node: record.node });
            return undefined;
          });
          break;
        case 'wait':
          // 돌고 있는(Running) 정리 Pod 만 끝남을 곧 다시 보러 온다 — 떠난 기록의 wait 와 같다
          if (sweep?.phase === 'running' && !sweep.deleting) addTask(id, 'moved-wait', async () => 'wait');
          break;
      }
    }
    // 기록 없는 옮긴 노드 정리 Pod — 기록이 취소·삭제됐는데 Pod 가 남은 것이라 치운다. 다만 Running(rm 중)이면 끊지 않고 끝나기를 기다린다
    // (끊으면 반쯤 지운 폴더가 남는다 — 끝나면 다음 회차에 Succeeded 로 지운다). 그 밖은 목록 때 resourceVersion 을 전제로 지운다(WP-3016).
    // held 는 위의 규칙 하나가 정한다(노드가 겹칠 수 있는 desired AI 만)
    const recordedPods = new Set(movedRecords.map((r) => r.podName));
    for (const [podName, sweep] of movedSweeps) {
      if (recordedPods.has(podName) || sweep.deleting) continue;
      if (sweep.phase === 'running') {
        addTask(sweep.agentUserId, 'moved-wait', async () => 'wait');
        continue;
      }
      addTask(
        sweep.agentUserId,
        'moved-orphan',
        async () => {
          this.log.warn('기록 없는 옮긴 노드 정리 Pod 를 지웁니다', { agentUserId: sweep.agentUserId, podName });
          await this.cluster.delete('Pod', podName, signal, { resourceVersion: sweep.resourceVersion });
          return undefined;
        },
        holdIfOverlap(sweep.agentUserId, sweep.nodeName),
      );
    }

    // 기록 없는 정리 Pod — 기록이 취소·삭제됐는데 Pod 가 남은 것(지우기 실패 등)이라, 돌아온 AI 의 폴더를 지우지 않게 치운다
    for (const sweep of sweeps.values()) {
      if (known.has(sweep.agentUserId) || sweep.deleting) continue;
      const id = sweep.agentUserId;
      addTask(
        id,
        'orphan',
        async () => {
          this.log.warn('기록 없는 정리 Pod 를 지웁니다', { agentUserId: id });
          await this.cluster.delete('Pod', sweepPodName(id), signal);
          dropped.add(id);
          return undefined;
        },
        { holdOnFailure: () => desiredIds.has(id) },
      );
    }

    const results = await mapLimit(tasks, CONCURRENCY, async (task): Promise<Retry | undefined> => {
      try {
        // 끊긴 회차는 남은 정리 일을 시작하지 않는다(WP-2409)
        signal?.throwIfAborted();
        return await task.run();
      } catch (e) {
        // 끊김은 정리 실패가 아니다 — held·경고 없이 넘기고, 회차는 ReconcileLoop 가 이미 오류로 끝냈다(WP-2409)
        if (signal?.aborted) return undefined;
        // 취소·고아 정리 Pod 삭제가 실패하면 그 AI 는 이번 회차에 만들지 않는다(정리 Pod 가 아직 돌 수 있다). 재시도 힌트는 아래 held 한 곳에서만 낸다
        // 옮긴 노드 정리 Pod 를 지우는 일도 같다(409 포함) — 노드가 겹칠 수 있는 AI 만(WP-3081)
        if (task.holdOnFailure?.()) held.add(task.id);
        // 취소·재시도의 전제 조건(목록 때 resourceVersion)이 어긋난 409 는 실패가 아니라 목록 뒤 정리 Pod 가 바뀐 것 —
        // 끊으면 반쯤 지운 폴더가 남으니 기록을 둔 채 다음 회차에 새 목록으로 다시 판정한다(WP-3016). 경고 대신 알림 로그만 남기고,
        // 문구는 그 회차가 미룬 일(취소·재시도)에 맞춘다(WP-3015 리뷰 6 — 로그와 실제가 어긋나지 않는다. giveUp 은 Pod 없는
        // 회차에만 나와 podPrecondition 이 없으므로 이 분기에 오지 않는다 — 리뷰 5)
        if (task.podPrecondition && e instanceof ClusterError && e.status === 409) {
          const what = task.kind === 'retry' ? '재시도' : task.kind === 'abandon' ? '포기' : '취소';
          this.log.info(`정리 Pod 상태가 바뀌어 ${what}를 다음 회차로 미룹니다`, { agentUserId: task.id });
          return undefined;
        }
        this.log.warn('작업 폴더 정리 실패 — 다음 조정 때 다시 합니다', { agentUserId: task.id, action: task.kind, error: errMessage(e) });
        return undefined;
      }
    });
    // held 라고 곧 다시 보자는 힌트를 내지는 않는다 — Pending 대기·재시도 간격처럼 길게 기다리는 동안은 주기 조회에 맡긴다(WP-3015 리뷰 5).
    // 짧게 기다리는 일은 위 할 일이 각각 'soon'·'wait' 로 스스로 말하고, 여기서는 **이번 회차에 정리 Pod 를 지운** held(돌아온) AI 만
    // 곧(5초) 그 결과를 다시 보러 가게 한다 — 지우는 중(deleting)의 'soon' 은 wait 할 일이 이미 낸다(desired AI — WP-3015 리뷰 6·2)
    let retry = results.reduce(sooner, undefined);
    if ([...held].some((id) => dropped.has(id))) retry = sooner(retry, 'soon');
    return { retry, held };
  }

  /**
   * Pod 가 사라진 AI 들의 STOPPED 를 모아 {@link OBSERVED_BATCH} 명씩 보내고, 받아들여진 묶음의 ConfigMap 을 지운다.
   * 2xx 면 updated 든 ignored(다른 위치로 옮김·AI 삭제)든 더 보낼 곳이 없다. 보내지 못한 묶음은 ConfigMap 을 남겨 곧 다시 보낸다.
   */
  private async reportStopped(stops: ActualAgent[], signal?: AbortSignal): Promise<Retry | undefined> {
    const sorted = [...stops].sort((a, b) => a.agentUserId - b.agentUserId);
    let retry: Retry | undefined;
    for (let i = 0; i < sorted.length; i += OBSERVED_BATCH) {
      // 끊긴 회차는 다음 묶음을 보내지 않는다(WP-2409)
      signal?.throwIfAborted();
      const chunk = sorted.slice(i, i + OBSERVED_BATCH);
      try {
        const observed = chunk.map((a) => ({ agentUserId: a.agentUserId, ...toObserved(undefined, true), failedGeneration: null, cpuMillicores: null, memoryBytes: null }));
        // signal 이 있을 때만 5번째 인자까지 넘긴다(WP-2409) — 없으면 옛 호출 모양 그대로
        if (signal) await this.works.reportObserved(observed, undefined, undefined, undefined, signal);
        else await this.works.reportObserved(observed);
      } catch (e) {
        // 끊긴 회차의 보고 실패는 재시도 대상이 아니라 회차 중단이다(WP-2409)
        if (signal?.aborted) throw e;
        this.log.warn('STOPPED 보고 실패 — 다시 보냅니다', { agentUserIds: chunk.map((a) => a.agentUserId), error: errMessage(e) });
        retry = sooner(retry, 'soon');
        continue;
      }
      const results = await mapLimit(chunk, CONCURRENCY, async (a): Promise<Retry | undefined> => {
        const id = a.agentUserId;
        try {
          if (a.configMap) await this.cluster.delete('ConfigMap', configMapName(id), signal);
        } catch (e) {
          return this.actionFailed(id, 'reportStopped', e, undefined, null, signal);
        }
        this.log.info('STOPPED 를 보내고 정리를 끝냈습니다', { agentUserId: id });
        // 남은 PVC·Secret 은 방금 삭제를 냈거나 지워지는 중 — 사라지기만 기다린다
        return a.pvc || a.secret ? 'wait' : undefined;
      });
      retry = results.reduce(sooner, retry);
    }
    return retry;
  }

  /**
   * 실패 사유를 적는다(한 AI 의 실패는 항상 한 건 — 덮어쓴다). 옵션의 뜻은 {@link failures}.
   */
  private fail(id: number, message: string, opts: { blocking?: boolean; rejectedGeneration?: number; generation: number | null }) {
    if (this.failures.get(id)?.message !== message) this.log.warn('AI 를 띄우지 않습니다', { agentUserId: id, reason: message });
    this.failures.set(id, { message, blocking: opts.blocking ?? false, rejectedGeneration: opts.rejectedGeneration, generation: opts.generation });
  }

  private clearFailure(id: number) {
    this.failures.delete(id);
  }

  /**
   * 연속 끝남 기록·끝난 Pod 알림을 정리한다(조정 회차·클러스터 다시 보기마다). 둘 다 desired 에서 빠졌거나 generation 이 바뀐 AI(템플릿·설정이
   * 바뀌어 다른 Pod 다)는 지운다. 연속 끝남 기록은 더해 새 Pod 가 Ready 로 {@link FINISH_STABLE_MS} 넘게 떠 있으면 지우고,
   * 알림은 안정돼도 남겨 {@link RESTART_NOTICE_MS} 가 지나야 지운다.
   */
  private trackFinishLoops(desired: RunnerDesiredAgent[], actual: ActualAgent[], at: Date) {
    if (this.finishLoops.size === 0 && this.finishNotices.size === 0 && this.nodeLostNotices.size === 0) return;
    const generationById = new Map(desired.map((d) => [d.agentUserId, d.generation]));
    const actualById = new Map(actual.map((a) => [a.agentUserId, a]));
    const now = at.getTime();
    pruneNotices(this.finishNotices, generationById, now);
    pruneNotices(this.nodeLostNotices, generationById, now);
    for (const [id, loop] of [...this.finishLoops]) {
      const readySince = actualById.get(id)?.pod?.readySince;
      const stable = readySince !== undefined && now - readySince.getTime() >= FINISH_STABLE_MS;
      if (generationById.get(id) !== loop.generation || stable) this.finishLoops.delete(id);
    }
  }

  /** 끝난 Pod 를 지우기 직전에 부른다 — 연속 횟수를 올리고, 사유를 6시간 알림({@link finishNotices})에 적는다. */
  private noteFinished(id: number, generation: number, reason: string): FinishLoop {
    const prev = this.finishLoops.get(id);
    const loop: FinishLoop = {
      count: (prev?.count ?? 0) + 1,
      lastAt: this.now().getTime(),
      generation,
      reason,
    };
    this.finishLoops.set(id, loop);
    this.finishNotices.set(id, { reason, at: loop.lastAt, generation });
    return loop;
  }

  /** 끝난 Pod 를 다시 만들기까지 남은 시간(ms) — 0 이면 지금 다시 만든다. 첫 번째(기록 없음)는 늘 0. */
  private finishBackoffLeft(id: number): number {
    const loop = this.finishLoops.get(id);
    if (!loop) return 0;
    const delay = FINISH_BACKOFF_MS[Math.min(loop.count, FINISH_BACKOFF_MS.length - 1)]!;
    return Math.max(0, loop.lastAt + delay - this.now().getTime());
  }

  /** 연속 끝남이 {@link FINISH_FAIL_AFTER} 번에 닿은 AI 의 실패 사유 — 아니면 undefined. */
  private finishFailure(id: number): string | undefined {
    const loop = this.finishLoops.get(id);
    if (!loop || loop.count < FINISH_FAIL_AFTER) return undefined;
    return `AI Pod 가 연속 ${loop.count}번 끝나 간격을 늘려 다시 띄웁니다 — ${loop.reason}`;
  }

  /**
   * 클러스터 다시 보기(WP-1501) — 마지막 desired 와 지금 Pod 목록(Pod 만 — Secret·ConfigMap·PVC 는 나열하지 않는다)으로 planReconcile 을 돌려,
   * 「Pod 없음(create)·Pod 끝남(recreate)」 할 일이 있으면 true(조정을 깨운다). 조정과 같은 계획 함수를 써 기준이 어긋나지 않게 한다.
   * Works 는 부르지 않는다 — 조정 자체는 늘 desired 를 새로 받는 온전한 회차가 하므로, 오래된 desired 로 키를 다시 받는(=교체) 일이 없다.
   * 클러스터에서 생긴 변화(kubectl 로 지움·노드 재시작으로 끝남)만 본다. generation 차이·STOPPED 미보고는 Works 쪽 변화라 변경 스트림·주기 조회 몫이다.
   * 빼는 AI: Works 쪽이 바뀌어야 낫는 실패(허용 밖 이미지·이름 충돌·모델 연결 종류 — {@link failures} 의 blocking)는 간격마다 헛 조정을 깨우지 않게,
   * 끝난 Pod 를 간격을 두고 다시 만드는 중({@link FINISH_BACKOFF_MS})이면 간격이 지날 때까지, 클러스터가 Pod 만들기를 거절한 AI({@link failures} 의 rejectedGeneration)도
   * 거절이 이어지는 동안은 깨우지 않는다(재시도는 30초 'later'). 그 밖의 실패는 깨운다.
   * desired 를 아직 못 받았으면 false — 조정 루프가 30초 재시도로 받고 있다.
   * Pod 목록 읽기는 {@link CLUSTER_READ_TIMEOUT_MS}(60초) 안에 답하지 않으면 오류로 끝난다(WP-2384) — ClusterCheck 가 경고 뒤 다음 간격에 다시 본다.
   */
  async clusterNeedsReconcile(): Promise<boolean> {
    const desired = this.lastDesired;
    if (!desired) return false;
    // WP-2384: Pod 목록이 영영 답하지 않으면 ClusterCheck.tick 이 끝나지 않아 다음 예약도 못 하므로(30초 다시 보기가 영구히 멈춤) 제한 시간을 둔다.
    // 시간이 지나면 한국어 사유 오류로 끝나 ClusterCheck 가 경고만 남기고 다음 간격에 다시 본다.
    const listed = await this.timedRead('Pod 목록', (signal) => this.cluster.listManagedPods(signal));
    const pods = ownedByLocation({ pods: listed, pvcs: [], secrets: [], configMaps: [] }, desired.locationId);
    const actual = this.collectStamped(pods);
    // 조정 회차처럼 시각을 한 번만 읽어 두 판정이 같은 5분 경계를 보게 한다
    const now = this.now();
    this.trackFinishLoops(desired.agents, actual, now);
    // Pod 만 넣었으니 desired 에 없는 AI 의 delete·reportStopped 도 나올 수 있으나 create·recreate 만 본다
    return planReconcile(desired.agents, actual, { diskRequestEnabled: Boolean(this.cfg.diskRequest), now }).some((a) => {
      const failure = this.failures.get(a.agentUserId);
      if (failure?.blocking || failure?.rejectedGeneration !== undefined) return false;
      if (a.kind === 'create' && a.reason === REASON_NO_POD) return true;
      if (a.kind === 'recreate' && (a.reason === REASON_DISK_BUDGET || a.reason === REASON_WORK_NODE_LOST)) return true;
      return a.kind === 'recreate' && a.reason === REASON_POD_FINISHED && this.finishBackoffLeft(a.agentUserId) === 0;
    });
  }

  /**
   * 작업 화면 보기(WP-1277) — 그 AI 의 Pod 가 내 위치에서 떠 있으면(Running, 지우는 중 아님) Pod 이름, 아니면 null. desired 를 아직 못 받았으면 던진다.
   * 위치 라벨로 거르므로 같은 네임스페이스의 다른 runner 가 띄운 AI 에는 붙지 않는다.
   */
  async findRunningAgentPod(agentUserId: number): Promise<string | null> {
    const desired = this.lastDesired;
    // desired 를 아직 못 받았으면(시작 직후·desired 조회가 계속 실패) Pod 가 떠 있는지 모른다 — null(떠 있지 않음)이 아니라
    // 조회 실패로 던져 작업 화면이 「상태를 확인하지 못했습니다」로 안내하게 한다(WP-2409)
    if (!desired) throw new Error('아직 desired 를 받지 못해 Pod 를 찾을 수 없습니다');
    // 조정 회차와 같은 목록 읽기 제한 시간(WP-2384) — 응답 없는 k8s 에 작업 화면 요청이 영영 쌓이지 않게
    const { resources } = await this.observeClusterTimed(desired.locationId);
    const name = podName(agentUserId);
    const pod = resources.pods.find((p) => p.metadata?.name === name);
    return pod && !pod.metadata?.deletionTimestamp && pod.status?.phase === 'Running' ? name : null;
  }

  /**
   * 관찰 보고(60초마다) — desired 의 모든 AI + 지우는 중인 AI. 변화가 없어도, AI 가 하나도 없어도 보낸다
   * (위치의 「연결됨」이 이 호출로 정해진다). metrics.k8s.io 가 없으면 사용량은 비우고 metricsAvailable=false 를 함께 보낸다.
   *
   * @param signal 끊기면(멈춘 보고를 skipWhileRunning 이 버림) 더 보내지 않는다 — 묶음마다 보내기 전에 확인하고 fetch 에도 넘긴다(WP-2361).
   *   k8s 읽기(목록·사용량·쿼터)에도 넘겨 멈춘 호출을 거두고, 끊기면 signal.reason 그대로 던져 끝난다(WP-2368)
   */
  async reportObserved(signal?: AbortSignal): Promise<void> {
    const desired = this.lastDesired;
    if (!desired) return;
    const { resources, actual } = await this.observeCluster(desired.locationId, signal);
    const podsByName = new Map(resources.pods.map((p) => [p.metadata?.name ?? '', p]));
    // 사용량을 잴 수 있는지(WP-1280) — 조회되면 true, 사용량 API 가 없으면(404 — metrics-server 미설치) false,
    // 그 밖의 실패는 일시 오류라 모름(undefined, 보내지 않아 Works 가 마지막 값을 둔다). 어느 쪽이든 사용량 없이 보고는 나간다.
    // 사용량 조회와 쿼터 읽기는 서로 독립이라 함께 시작한다(보고가 끊기지 않는 한 둘 다 던지지 않는다).
    const fetchMetrics = async (): Promise<{ usage: Map<string, PodUsage>; available: boolean | undefined }> => {
      try {
        return { usage: await this.cluster.podMetrics(signal), available: true };
      } catch (e) {
        // 버려진 보고가 끊겨 난 오류는 「사용량 모름」이 아니라 보고 중단이다 — 삼키면 끊긴 보고가 계속 달려 옛 상태를 보낸다(WP-2368).
        // 끊김 사유로 난 오류만 그렇게 본다 — signal 이 끊겼다는 이유만으로 진짜 k8s 오류까지 던지면 그 오류가 가려진다
        if (isAbortCause(e, signal)) throw e;
        return { usage: new Map(), available: e instanceof ClusterError && e.status === 404 ? false : undefined };
      }
    };
    const [{ usage, available: metricsAvailable }, quota] = await Promise.all([fetchMetrics(), this.observeQuota(desired, actual, signal)]);

    // desired 를 id 로 한 번만 묶어 「desired 에 있는가」와 「지금 generation」을 함께 읽는다
    const desiredById = new Map(desired.agents.map((a) => [a.agentUserId, a]));
    const report = (id: number, stopping: boolean): RunnerObservedAgent => {
      const name = podName(id);
      const pod = podsByName.get(name);
      const state = toObserved(pod, stopping, this.now());
      // 실패 사유가 이기고, 없으면 연속 끝남(FINISH_FAIL_AFTER 번 이상) 실패
      const failureEntry = stopping ? undefined : this.failures.get(id);
      const failure = failureEntry?.message ?? (stopping ? undefined : this.finishFailure(id));
      // 끝나 지운 Pod 의 사유는 6시간 싣는다 — 사람이 한참 뒤에 봐도 왜 다시 떴는지 알 수 있게. phase 는 지금 상태 그대로 두고
      // message 만 채우며, 지금 상태가 이미 message 를 내면(컨테이너 재시작 알림) 버리지 않고 `재시작 알림 / 끝난 Pod 알림` 으로
      // 이어 함께 싣는다(둘 다 사람이 알아야 할 사건). 실패면(runner 의 실패든 관찰상 FAILED 든) 실패 사유만 싣는다.
      // 6시간을 정리 주기와 무관하게 정확히 지키려 보고 때에도 나이를 본다.
      const kept = stopping || failure || state.phase === 'FAILED' ? undefined : this.finishNotices.get(id);
      const notice = kept && isWithinNoticeWindow(kept.at, this.now().getTime()) ? kept : undefined;
      const finishText = notice
        ? `이전 Pod 가 끝나 다시 띄웠습니다 — ${notice.reason} · ${formatNoticeTime(new Date(notice.at))}`
        : undefined;
      // 디스크 예약 없이 띄운 Pod(WP-2359)면 그 사실을 알린다 — 노드 디스크 예산 초과라 사람이 노드 디스크를 봐야 한다. 같은 방식으로 이어 붙인다.
      // 고정 여부는 nodeName 이 아니라 nodeAffinity(pinnedNodeOf)로 본다 — 비고정 Pod 는 나중에 배치돼 nodeName 이 생겨도 비고정 문구 그대로
      const diskText =
        !stopping && !failure && state.phase !== 'FAILED' && pod?.metadata?.annotations?.[ANN_DISK_REQUEST] === DISK_REQUEST_SKIPPED
          ? `디스크 예약 없이 띄움 — ${pinnedNodeOf(pod) ? `${diskNodeText(pod)}디스크 예산 초과` : '디스크 예산이 남은 노드 없음'}`
          : undefined;
      // 고정 노드가 사라져 고정 없이 다시 띄웠으면(WP-3012) 그 사실을 알린다 — 작업 폴더가 옛 노드에 있어 새 노드에서는 비어 시작한다. 같은 방식으로 이어 붙인다
      const lostKept = !stopping && !failure && state.phase !== 'FAILED' ? this.nodeLostNotices.get(id) : undefined;
      const lostText =
        lostKept && isWithinNoticeWindow(lostKept.at, this.now().getTime())
          ? `작업 노드 ${lostKept.node} 가 사라져 고정 없이 다시 띄움 · ${formatNoticeTime(new Date(lostKept.at))}`
          : undefined;
      const extras = [finishText, diskText, lostText].filter((t): t is string => Boolean(t));
      const lastFinish = extras.length > 0 ? [state.message, ...extras].filter(Boolean).join(' / ') : undefined;
      const u = pod ? usage.get(name) : undefined;
      // 접속 감시 결과(WP-3034) — 실패 기록이 있거나 내려가는 중이면 싣지 않는다(FAILED 가 이긴다). 지금 desired 의 generation 과 같은 기억만 싣는다
      const generation = desiredById.get(id)?.generation;
      const watch = !stopping && !failure && generation !== undefined ? this.connectionWatch.report(id, generation) : undefined;
      // Pod 를 못 만든 실패(클러스터 거절)는 Pod 가 없어 generation 이 null — 거절당한 그 회차의 desired generation 을 실어야 Works 가
      // 「이 요청의 실패」로 받아들이고, 옛 generation 의 실패가 새 요청을 가리지 않는다(그새 새 generation 이 와도 새 요청이 덮이지 않게
      // 지금 desired 의 것이 아니다). Secret 거절은 rejectedGeneration 이 없다 — 키가 Pod 에 전달된 것으로 읽혀 Works 가 키를 재발급하지 않게.
      const observedGeneration =
        failure && state.observedGeneration === null ? (failureEntry?.rejectedGeneration ?? state.observedGeneration) : state.observedGeneration;
      return {
        agentUserId: id,
        ...state,
        observedGeneration,
        // WP-2019: 새 설정 자체의 실패(runner 실패 기록)가 일어난 desired generation — 실패 기록이 없으면(연속 끝남·관찰 FAILED 포함) null
        failedGeneration: failureEntry?.generation ?? null,
        ...(lastFinish ? { message: clip(lastFinish) } : {}),
        // 감시 결과가 없으면 키를 넣지 않는다 — 서버는 생략을 null 로 받아 칸을 지운다. 이유 문구는 기존 message 앞에 붙인다
        ...(watch
          ? {
              connection: watch.connection,
              connectionSince: watch.connectionSince,
              message: clip([watch.message, lastFinish ?? state.message].filter(Boolean).join(' / ')),
            }
          : {}),
        ...(failure ? { phase: 'FAILED' as const, message: clip(failure) } : {}),
        cpuMillicores: u?.cpuMillicores ?? null,
        memoryBytes: u?.memoryBytes ?? null,
      };
    };
    const agents = [
      ...desired.agents.map((a) => report(a.agentUserId, false)),
      ...actual.filter((a) => !desiredById.has(a.agentUserId)).map((a) => report(a.agentUserId, true)),
      ...this.sweptReports(desiredById, new Set(actual.map((a) => a.agentUserId))),
    ];
    // 작업 폴더 정리 알림은 실린 묶음이 받아들여진 뒤에만 지운다(보내기가 던지면 남아 다음 보고에 다시 싣는다)
    const sweptIds = new Set(this.sweepNotices.keys());
    const dropSwept = (batch: RunnerObservedAgent[]) => {
      for (const a of batch) if (sweptIds.has(a.agentUserId) && !desiredById.has(a.agentUserId)) this.sweepNotices.delete(a.agentUserId);
    };

    // 노드 디스크(WP-2361) — 압박 신호와 마지막으로 끝난(아직 못 보낸) 측정만 싣는다. 측정(df·du)은 뒤에서 따로 돌아 보고를 늦추지 않는다
    const disks = this.observeNodeDisks(resources.pods);
    const nodeDisks = disks.entries;
    // 실린 축출 기록·측정은 nodeDisks 가 실린 첫 묶음이 받아들여진 뒤에만 지운다(던지면 남아 다음 보고에 다시 싣는다).
    // 잘려 실리지 못한 축출 기록은 남긴다(다음 보고에서 다시 노린다).
    const markSent = () => {
      for (const k of disks.sentEvictionKeys) this.diskEvictions.delete(k);
      // 그새 더 새 측정이 끝났으면 그것은 남긴다(다음 보고가 싣는다)
      if (disks.measurement && this.pendingNodeDisks?.entries === disks.measurement) this.pendingNodeDisks = undefined;
    };

    // signal 이 없으면 nodeDisks 가 없을 때 4번째 인자를 아예 넘기지 않는다(옛 호출 모양 유지). signal 이 있으면(main.ts 의 60초 보고)
    // 5번째 자리에 넘겨야 해 nodeDisks 자리는 undefined 로 채운다 — 본문 JSON 은 같다(undefined 필드는 빠진다)
    // 끊긴 보고(버린 옛 보고)는 보내지 않고 던진다 — 뒤늦게 도착해 새 보고의 상태를 되돌리지 않게. 축출 기록·측정도 지우지 않는다
    const send = (batch: RunnerObservedAgent[], q: ObservedQuota | undefined, nd: ObservedNodeDisk[] | undefined) => {
      signal?.throwIfAborted();
      if (signal) return this.works.reportObserved(batch, metricsAvailable, q, nd, signal);
      return nd ? this.works.reportObserved(batch, metricsAvailable, q, nd) : this.works.reportObserved(batch, metricsAvailable, q);
    };
    // quota·nodeDisks 는 위치 단위 값이라 첫 묶음에만 싣는다(AI 가 없으면 빈 묶음 하나)
    if (agents.length === 0) {
      await send([], quota, nodeDisks);
      markSent();
      return;
    }
    for (let i = 0; i < agents.length; i += OBSERVED_BATCH) {
      const batch = agents.slice(i, i + OBSERVED_BATCH);
      await send(batch, i === 0 ? quota : undefined, i === 0 ? nodeDisks : undefined);
      dropSwept(batch);
      if (i === 0) markSent();
    }
  }

  /**
   * 작업 폴더를 지운 AI 의 STOPPED 보고(WP-2358) — 아직 받아들여지지 않았고 지운 지 {@link RESTART_NOTICE_MS} 안이며 desired·클러스터 어디에도 없는 AI 만.
   * 받아들여진 알림은 reportObserved 가 묶음을 보낸 뒤 지운다.
   * 문구는 `작업 폴더를 정리했습니다 — <노드> <크기>`(크기를 모르면 생략). 6시간이 지난 알림은 여기서 버린다.
   */
  private sweptReports(desiredIds: { has(agentUserId: number): boolean }, actualIds: Set<number>): RunnerObservedAgent[] {
    const now = this.now().getTime();
    const out: RunnerObservedAgent[] = [];
    for (const [id, notice] of [...this.sweepNotices]) {
      if (!isWithinNoticeWindow(notice.at, now)) {
        this.sweepNotices.delete(id);
        continue;
      }
      if (desiredIds.has(id) || actualIds.has(id)) continue;
      const size = notice.freedKib === undefined ? '' : ` ${formatKib(notice.freedKib)}`;
      out.push({
        agentUserId: id,
        ...toObserved(undefined, true),
        message: clip(`작업 폴더를 정리했습니다 — ${notice.node}${size}`),
        failedGeneration: null,
        cpuMillicores: null,
        memoryBytes: null,
      });
    }
    return out;
  }

  /**
   * 뒤에서 도는 노드 디스크 측정(테스트용 엿보기) — 돌고 있으면 그 끝을 기다릴 promise, 아니면 undefined. 측정은 던지지 않는다.
   */
  get nodeDiskMeasurement(): Promise<void> | undefined {
    return this.measuringNodeDisks;
  }

  /**
   * 노드 디스크 관찰(WP-2361) — ① 디스크 압박 신호(쫓겨난·못 뜨는 Pod)는 매 보고마다 PRESSURE 로 싣고(사용률 없음),
   * 조정이 이미 지운 축출 Pod({@link diskEvictions})도 함께 싣는다(노드·AI 하나에 한 번만).
   * ② 사용률은 비싸서(exec — 꽉 찬 노드의 du 는 몇 분 걸릴 수 있다) 보고가 기다리지 않는다. 마지막 측정이 nodeDiskIntervalSeconds 보다
   * 오래됐고 도는 측정이 없을 때만 뒤에서 새로 시작하고(한 번에 하나), 이번 보고에는 이미 끝났지만 아직 못 보낸 측정({@link pendingNodeDisks})만 싣는다.
   * 그래서 보고는 늘 60초 박자로 나가고, 앞 보고가 늦게 끝나 뒤 보고보다 나중에 도착하는 일이 없다.
   * API 상한(항목 {@link MAX_NODE_DISKS}·항목당 pressureAgents {@link MAX_PRESSURE_AGENTS})을 넘기면 /observed 전체가 400 이라 여기서 자른다 —
   * PRESSURE 를 사용률 항목보다 앞에 두어 자를 때 경보 신호가 먼저 남게 한다. 잘린 뒤 실제로 실린 축출 기록 키와,
   * 측정 항목이 하나도 잘리지 않고 다 실렸을 때 그 측정을 함께 돌려준다(보낸 뒤 그것만 지운다).
   * 던지지 않는다 — 노드 하나를 못 재도 다른 노드·나머지 보고는 그대로 나간다.
   */
  private observeNodeDisks(pods: V1Pod[]): {
    entries: ObservedNodeDisk[] | undefined;
    sentEvictionKeys: string[];
    measurement: ObservedNodeDisk[] | undefined;
  } {
    const threshold = this.cfg.nodeDiskThresholdPercent;
    const entries: ObservedNodeDisk[] = [];

    // 살아 있는 신호와 조정이 지운 축출 기록을 노드별로 합친다 — 같은 노드·AI 는 한 번만(살아 있는 신호가 먼저)
    const pressure = pressureSignals(pods);
    for (const { node, agentUserId } of this.diskEvictions.values()) {
      const list = pressure.get(node) ?? [];
      if (!list.some((a) => a.agentUserId === agentUserId)) pressure.set(node, [...list, { agentUserId, reason: 'Evicted' }]);
    }
    for (const [node, agents] of pressure) {
      const pressureAgents: PressureAgent[] = agents.slice(0, MAX_PRESSURE_AGENTS);
      entries.push({ node, state: 'PRESSURE', usedPercent: null, availableBytes: null, thresholdPercent: threshold, topAgents: [], pressureAgents });
    }

    // 간격이 지났고 도는 측정이 없으면 뒤에서 새로 시작한다 — 기다리지 않는다
    const nowMs = this.now().getTime();
    const podCommand = this.podCommand;
    if (
      podCommand &&
      !this.measuringNodeDisks &&
      (this.lastNodeDiskAt === undefined || nowMs - this.lastNodeDiskAt >= this.cfg.nodeDiskIntervalSeconds * 1000)
    ) {
      // 측정을 시도한 시각을 먼저 적는다 — 실패해도 간격 안에는 다시 재지 않는다
      this.lastNodeDiskAt = nowMs;
      this.measuringNodeDisks = this.measureNodes(podCommand, pods, threshold)
        .then((m) => {
          // 잰 노드가 하나도 없으면 실을 것이 없다 — 앞서 못 보낸 측정은 그대로 둔다
          if (m.length > 0) this.pendingNodeDisks = { entries: m, at: this.now().getTime() };
        })
        .catch((e: unknown) => this.log.warn('노드 디스크를 재지 못했습니다', { error: errMessage(e) }))
        .finally(() => {
          this.measuringNodeDisks = undefined;
        });
    }
    // 끝난 지 오래된 측정은 버린다 — 보고가 계속 실패하는 동안 새 측정도 실패하면(노드를 못 잼) 옛 값이 남아 있다가 복구 뒤 지금 값처럼 실린다
    // 최대 나이는 측정 간격의 3배 — 그보다 오래면 그사이 새 측정이 두 번 넘게 실패한 것이라 지금 값으로 볼 수 없다
    if (this.pendingNodeDisks && nowMs - this.pendingNodeDisks.at > this.cfg.nodeDiskIntervalSeconds * 3 * 1000) {
      this.log.warn('오래된 노드 디스크 측정을 버립니다', { ageSeconds: Math.round((nowMs - this.pendingNodeDisks.at) / 1000) });
      this.pendingNodeDisks = undefined;
    }
    const measurement = this.pendingNodeDisks?.entries;
    if (measurement) entries.push(...measurement);

    const kept = entries.slice(0, MAX_NODE_DISKS);
    // 잘린 뒤 실제로 실린 (노드, AI) 만 「보낸 축출 기록」으로 센다
    const sentPairs = new Set(
      kept.filter((e) => e.state === 'PRESSURE').flatMap((e) => e.pressureAgents.map((a) => `${e.node}|${a.agentUserId}`)),
    );
    const sentEvictionKeys = [...this.diskEvictions.keys()].filter((k) => sentPairs.has(k));
    // 측정은 항목이 다 실렸을 때만 보낸 것으로 친다(PRESSURE 가 앞이라 잘리면 측정 쪽이 잘린다)
    const measurementSent = measurement !== undefined && kept.length === entries.length;
    return {
      entries: kept.length > 0 ? kept : undefined,
      sentEvictionKeys,
      measurement: measurementSent ? measurement : undefined,
    };
  }

  /**
   * 노드들의 디스크를 잰다 — ① 노드마다 첫 측정 가능 Pod 에서 df, ② 기준 이상(OVER)인 노드들의 Pod 마다 du 로 용량 큰 AI 상위 3.
   * df·du exec 는 모두 동시에 {@link CONCURRENCY} 개까지만 — 노드·AI 가 많아도 API 서버·노드에 exec 를 한꺼번에 쏟지 않게.
   * df 를 못 읽은 노드(exec 실패·시간 초과·형식 이상)는 경고 한 줄 남기고 항목을 내지 않는다. du 를 못 읽은 Pod 는 상위 목록에서 뺀다.
   */
  private async measureNodes(
    exec: PodCommand,
    pods: V1Pod[],
    threshold: number,
  ): Promise<ObservedNodeDisk[]> {
    const nodes = [...probePods(pods)].flatMap(([node, nodePods]) => {
      const probes = nodePods.flatMap((pod) => probePaths(pod).map((target) => ({ pod, target })));
      return probes.length > 0 ? [{ node, probes }] : [];
    });

    // ① df — 한 노드에 경로가 다른 측정 곳(hostPath 의 /work, 모든 Pod 의 /dind-storage)이 있으면 둘은 다른 파일 시스템일 수 있다.
    // 그래서 경로별로 묶어 묶음마다 Pod 를 차례로 시도해 처음 읽힌 값을 쓰고(한 Pod 의 exec 실패로 놓치지 않게), 사용률이 가장 높은 묶음을
    // 그 노드의 값으로 삼는다 — du 도 그 묶음의 Pod 만 재서 사용률과 상위 AI 가 같은 디스크를 말하게 한다. 모든 묶음이 실패한 노드만 뺀다.
    const dfs = await mapLimit(nodes, CONCURRENCY, async ({ node, probes }) => {
      const groups = new Map<string, typeof probes>();
      for (const p of probes) {
        const group = groups.get(p.target.path);
        if (group) group.push(p);
        else groups.set(p.target.path, [p]);
      }
      const errors: unknown[] = [];
      const reads: { node: string; probes: typeof probes; df: DfResult }[] = [];
      for (const group of groups.values()) {
        const df = await firstDf(exec, group, errors);
        if (df) reads.push({ node, probes: group, df });
      }
      if (reads.length === 0) {
        this.log.warn('노드 디스크를 재지 못했습니다', { node, error: errMessage(errors.at(-1)) });
        return null;
      }
      return reads.reduce((a, b) => (b.df.usedPercent > a.df.usedPercent ? b : a));
    });
    const measured = dfs.filter((m): m is NonNullable<typeof m> => m !== null);

    // ② du — 기준 이상 노드들의 Pod 전부를 한 줄로 세워 동시 개수를 묶는다. 제한 시간은 큰 폴더를 위해 길게(DU_TIMEOUT_MS)
    const duJobs = measured
      .filter((m) => m.df.usedPercent >= threshold)
      .flatMap((m) => m.probes.map((p) => ({ node: m.node, ...p })));
    const sizes = await mapLimit(duJobs, CONCURRENCY, async ({ node, pod, target }) => {
      const id = labelAgentId(pod);
      if (id === null) return null;
      try {
        const bytes = parseDuKb(
          await exec.capture(pod.metadata?.name ?? '', target.container, duCommand(target.path, DU_LIMIT_SECONDS), DU_TIMEOUT_MS),
        );
        return bytes === null ? null : { node, agentUserId: id, bytes };
      } catch {
        return null;
      }
    });

    return measured.map(({ node, df }) => {
      const over = df.usedPercent >= threshold;
      const nodeSizes = sizes.flatMap((s) => (s && s.node === node ? [{ agentUserId: s.agentUserId, bytes: s.bytes }] : []));
      return {
        node,
        state: over ? ('OVER' as const) : ('OK' as const),
        usedPercent: df.usedPercent,
        availableBytes: df.availableBytes,
        thresholdPercent: threshold,
        topAgents: over ? topAgents(nodeSizes) : [],
        pressureAgents: [],
      };
    });
  }

  /**
   * 네임스페이스 쿼터로 띄울 수 있는 AI 수(WP-1819) — 화면이 「설정한 최대 AI 수가 쿼터보다 크다」를 경고하는 데 쓴다.
   * AI 가 하나도 없으면 읽지 않고(undefined), 쿼터 이름 설정이 없거나(차트가 쿼터를 끔) 쿼터가 없으면(404) capacity null.
   * 읽기 실패(403·5xx·네트워크)는 모름이라 undefined — 보고는 쿼터 없이 나가고 Works 가 마지막 값을 둔다.
   * Pod 하나의 요청량은 자원별로 desired 중 가장 큰 값(가장 큰 AI 기준으로 보수적으로) — 실제 Pod 를 만드는 경로로 계산한다.
   * 쿼터의 남은 여유(hard−used)와 떠 있는 AI 수로 셈하고 `pods` 상한도 반영한다(quotaCapacity).
   */
  private async observeQuota(desired: RunnerDesired, actual: ActualAgent[], signal?: AbortSignal): Promise<ObservedQuota | undefined> {
    const name = this.cfg.quotaName;
    if (desired.agents.length === 0) return undefined;
    // 쿼터 이름 설정이 없다 = 차트가 쿼터를 껐다 — 수용량 없음(null)을 보내 화면의 묵은 경고를 지운다
    if (!name) return { capacity: null };
    try {
      const quota = await this.cluster.resourceQuota(name, signal);
      if (!quota) return { capacity: null };
      const ctx: AgentContext = { locationId: desired.locationId, apiUrl: desired.apiUrl, mcpUrl: desired.mcpUrl };
      const actualById = new Map(actual.map((a) => [a.agentUserId, a]));
      let perPod: PodRequests = { cpuMillicores: 0, memoryBytes: 0, pvcs: 0 };
      for (const agent of desired.agents) {
        // 띄울 수 없는 AI(허용 밖 이미지·모델 연결 종류 등 blocked)는 쿼터를 쓰지 않으니 센 값에서 뺀다
        if (this.cannotLaunch(agent)) continue;
        // 실제 Pod 를 만들 때와 같은 작업 디스크 방식으로 만들어 PVC 개수가 어긋나지 않게 한다
        const { pod, pvc } = buildAgentResources(agent, ctx, this.cfg, {
          workDisk: this.diskFor(actualById.get(agent.agentUserId) ?? emptyActual(agent.agentUserId)),
        });
        perPod = maxRequests(perPod, podRequests(pod, pvc));
      }
      // 쿼터가 세는 지금 떠 있는 AI — 끝난 Pod(Succeeded·Failed)는 쿼터에 세지 않는다. 지우는 중(Terminating)인 Pod 는 grace 안에서는
      // 세지만 넘기면 안 세는데 actual 에서 그 시각을 가리기 어려워 통째로 뺀다(여유가 조금 작게 나오는 안전한 쪽). PVC 는 있는 대로.
      const ai: AiUsage = { pods: 0, pvcs: 0 };
      for (const a of actual) {
        if (a.pvc) ai.pvcs += 1;
        if (a.pod && !a.pod.finished && !a.pod.deleting) ai.pods += 1;
      }
      return { capacity: quotaCapacity(quota.hard, perPod, quota.used, ai) };
    } catch (e) {
      // 끊긴 보고의 오류는 읽기 실패가 아니다 — 경고를 남기지 않고 그대로 던져 보고를 끝낸다(WP-2368).
      // 끊김 사유로 난 오류만 — 그 밖의 진짜 오류를 가리지 않으려고 아래 경고 경로로 보낸다
      if (isAbortCause(e, signal)) throw e;
      this.log.warn('쿼터를 읽지 못해 수용량 보고를 건너뜁니다', { error: e instanceof Error ? e.message : String(e) });
      return undefined;
    }
  }
}

/**
 * 같은 경로 묶음의 Pod 를 차례로 df 해 처음 읽힌 값을 돌려준다(WP-2361) — 한 Pod 의 exec 실패로 묶음을 통째로 놓치지 않게.
 * 모두 실패하면 null 이고 실패 사유는 errors 에 덧붙인다.
 */
async function firstDf(exec: PodCommand, group: { pod: V1Pod; target: { container: string; path: string } }[], errors: unknown[]): Promise<DfResult | null> {
  for (const { pod, target } of group) {
    try {
      const df = parseDf(await exec.capture(pod.metadata?.name ?? '', target.container, ['df', '-kP', target.path]));
      if (df) return df;
      errors.push(new Error('df 출력을 읽지 못했습니다'));
    } catch (e) {
      errors.push(e);
    }
  }
  return null;
}

/**
 * 앞 호출이 아직 돌고 있으면 이번 호출을 건너뛰는 래퍼(WP-2361) — 60초 관찰 보고가 느려져도 보고가 겹쳐 돌지 않게 한다
 * (겹치면 늦게 끝난 옛 보고가 새 보고 뒤에 도착해 Works 의 상태를 되돌릴 수 있다). 건너뛰면 undefined, 아니면 그 호출의 promise.
 *
 * 단 앞 호출이 maxRunMs 넘게 끝나지 않았으면 멈춘 것으로 보고(예: k8s 호출이 연결이 반쯤 열린 채 응답 없이 멈춤 — 클라이언트에 제한 시간이 없다)
 * onStale 로 알린 뒤 더 기다리지 않고 새로 부른다. 그러지 않으면 이후 보고가 로그 없이 영영 건너뛰어져 실행 환경이 「끊김」이 되고 압박 알림도 멈춘다.
 * 버린 호출이 나중에 끝나도 새 호출의 「도는 중」 표시를 지우지 않는다(호출마다 표식을 따로 둔다).
 * 버릴 때는 그 호출에 넘긴 AbortSignal 을 끊는다 — 멈췄던 옛 보고가 뒤늦게 풀려 새 보고 뒤에 도착하면 옛 상태로 되돌리므로,
 * fn 은 보내기 전에 신호를 확인하고 fetch 에도 넘겨 끊긴 호출을 보내지 않는다(리뷰 후속).
 */
export function skipWhileRunning(
  fn: (signal: AbortSignal) => Promise<void>,
  opts: { maxRunMs: number; now?: () => number; onStale?: (ageMs: number) => void },
): () => Promise<void> | undefined {
  const now = opts.now ?? Date.now;
  // 지금 도는 호출의 시작 시각(없으면 도는 호출이 없다)과 호출 번호 — 버린 호출이 늦게 끝나도 새 호출의 표시를 지우지 않게 번호로 가른다
  let startedAt: number | undefined;
  let seq = 0;
  // 지금 도는 호출의 끊개 — 멈춘 것으로 보고 버릴 때 끊는다
  let running: AbortController | undefined;
  return () => {
    const t = now();
    if (startedAt !== undefined) {
      const age = t - startedAt;
      if (age < opts.maxRunMs) return undefined;
      opts.onStale?.(age);
      running?.abort(new Error('멈춘 관찰 보고를 버렸습니다'));
    }
    const id = ++seq;
    startedAt = t;
    const controller = new AbortController();
    running = controller;
    // 버린 호출이 뒤늦게 끊김으로 끝나면 그 실패는 삼킨다 — onStale 로 이미 알렸고 잃은 보고도 없어, 「관찰 보고 실패」로 다시 남기면 오해를 산다
    const call = fn(controller.signal).catch((e: unknown) => {
      // 끊김 사유 그 자체일 때만 삼킨다 — 끊긴 뒤라도 다른 실패는 그대로 올린다
      if (controller.signal.aborted && e === controller.signal.reason) return;
      throw e;
    });
    return call.finally(() => {
      if (seq === id) {
        startedAt = undefined;
        running = undefined;
      }
    });
  };
}

export interface LoopTimers {
  setTimeout(fn: () => void, ms: number): unknown;
  clearTimeout(handle: unknown): void;
}

/** 실제 타이머 — ReconcileLoop·ClusterCheck 의 기본값. 테스트는 가짜를 넘긴다. */
export const realTimers: LoopTimers = {
  setTimeout: (fn, ms) => setTimeout(fn, ms),
  clearTimeout: (h) => clearTimeout(h as NodeJS.Timeout),
};

/**
 * 다음 예약을 늘 하나만 두는 타이머 — ReconcileLoop·ClusterCheck 가 같은 「앞 예약 지우고 하나 두기·멈추면 더 두지 않기」를 나눠 쓴다.
 */
class SingleTimer {
  private handle: unknown;
  stopped = false;

  constructor(private readonly timers: LoopTimers) {}

  /** ms 뒤에 fn 을 한 번 부른다. 앞 예약은 지운다. 멈췄으면 아무것도 하지 않는다. */
  schedule(fn: () => void, ms: number) {
    if (this.stopped) return;
    this.cancel();
    this.handle = this.timers.setTimeout(() => {
      this.handle = undefined;
      fn();
    }, ms);
  }

  /** 예약을 지우고 다시는 두지 않는다. */
  stop() {
    this.stopped = true;
    this.cancel();
  }

  private cancel() {
    if (this.handle !== undefined) this.timers.clearTimeout(this.handle);
    this.handle = undefined;
  }
}

/**
 * 조정은 한 번에 하나만 돈다. 트리거(시작·SSE 이벤트·주기·재시도)가 도는 중에 오면 하나로 합쳐 끝난 뒤 한 번 더 돈다.
 * 회차가 끝나면 다음 예약을 하나만 둔다 — 남은 일이 있으면 {@link RETRY_MS}(곧 5초·지우는 중 기다림 15초·거절 30초),
 * 없으면 desired 의 pollIntervalSeconds.
 */
export class ReconcileLoop {
  private running = false;
  private pending = false;
  private readonly timer: SingleTimer;
  private readonly roundTimeoutMs: number;
  private readonly abandonGraceMs: number;

  constructor(
    private readonly run: (signal: AbortSignal) => Promise<ReconcileResult>,
    private readonly log: Logger,
    timers: LoopTimers = realTimers,
    opts: { roundTimeoutMs?: number; abandonGraceMs?: number } = {},
  ) {
    this.roundTimeoutMs = opts.roundTimeoutMs ?? ROUND_TIMEOUT_MS;
    this.abandonGraceMs = opts.abandonGraceMs ?? ABANDON_GRACE_MS;
    this.timer = new SingleTimer(timers);
  }

  /** 조정을 깨운다. 도는 중이면 끝난 뒤 한 번 더. 끝나면 돌려준 promise 가 풀린다(테스트용). */
  async trigger(): Promise<void> {
    if (this.timer.stopped) return;
    if (this.running) {
      this.pending = true;
      return;
    }
    this.running = true;
    let nextMs = RETRY_ON_ERROR_MS;
    try {
      do {
        this.pending = false;
        try {
          const r = await this.runWithDeadline();
          nextMs = r.retry ? RETRY_MS[r.retry] : Math.max(1, r.pollIntervalSeconds) * 1000;
        } catch (e) {
          nextMs = RETRY_ON_ERROR_MS;
          this.log.error('조정 실패 — 다시 시도합니다', { error: errMessage(e), retryMs: nextMs });
        }
      } while (this.pending && !this.timer.stopped);
    } finally {
      this.running = false;
    }
    this.timer.schedule(() => void this.trigger(), nextMs);
  }

  /**
   * 한 회차를 제한 시간(WP-2409) 안에 돌린다 — 지나면 끊개를 끊고 같은 사유로 회차를 오류로 끝내 trigger 가 재시도를 예약하게 한다.
   * run 이 끊개를 무시하는 곳에서 멈춰도 경주로 제어를 되찾고, 경주에서 진 run 의 늦은 거부는 삼킨다(처리되지 않은 거부 방지).
   * 타이머는 주입된 LoopTimers 가 아닌 전역 setTimeout 을 쓴다 — 테스트의 기록용 타이머는 예약만 모으고 불리지 않는다.
   */
  private async runWithDeadline(): Promise<ReconcileResult> {
    const controller = new AbortController();
    const reason = new Error(roundTimeoutMessage(this.roundTimeoutMs));
    let timer: NodeJS.Timeout | undefined;
    let grace: NodeJS.Timeout | undefined;
    try {
      // run 은 타이머를 걸기 전에 부른다 — 동기로 던지면 타이머가 아예 생기지 않는다(WP-2409)
      const call = this.run(controller.signal);
      // 끝나기만 기다리는 promise — 경주에서 진 run 의 늦은 거부도 여기서 삼킨다(처리되지 않은 거부 방지)
      const settled = call.then(
        () => {},
        () => {},
      );
      const deadline = new Promise<never>((_, reject) => {
        timer = setTimeout(() => {
          controller.abort(reason);
          // 끊은 뒤 버려진 회차가 끝나기를 잠깐(ABANDON_GRACE_MS) 기다렸다 끝낸다 — 받은 AI 키를 적는 짧은 쓰기(최대 10초)가
          // 다음 회차(쌓인 트리거면 곧바로 돈다)와 겹치면 다음 회차가 키가 안 적힌 Secret 을 보고 키를 또 회전시킨다.
          // 끊개를 무시하는 곳에서 영영 멈춘 회차는 기다리지 않는다(이 시간 뒤 끝낸다).
          const graceOver = new Promise<void>((res) => {
            grace = setTimeout(res, this.abandonGraceMs);
          });
          void Promise.race([settled, graceOver]).then(() => reject(reason));
        }, this.roundTimeoutMs);
      });
      return await Promise.race([call, deadline]);
    } finally {
      clearTimeout(timer);
      clearTimeout(grace);
    }
  }

  stop() {
    this.timer.stop();
  }
}

/**
 * 클러스터 다시 보기 타이머(WP-1501). intervalMs 마다 check(Works 를 부르지 않는 클러스터 목록 조회)를 돌려 true 면 wake(조정 루프 깨우기)를 부른다.
 * Pod watch 대신 짧은 주기 조회를 고른 까닭: Pod 목록 조회(listManagedPods)·ReconcileLoop(트리거 합치기)를 그대로 쓰고, watch 의 끊김·재연결·
 * 410 Gone(resourceVersion 만료)·디바운스를 따로 다루지 않아도 된다. 지워짐과 끝남을 한 길로 잡고, 1분 안 회복에는 30초 주기로 충분하다.
 * 한 번에 하나만 돈다 — 앞 조회가 늦어져도 겹쳐 쌓이지 않게 끝난 뒤 다음을 예약한다. 실패는 경고만 남기고 다음 간격에 다시 본다.
 * Pod 목록 읽기에는 60초 제한 시간이 있고(WP-2384) 시간이 지나도 같은 길(경고만 남기고 다음 간격에 다시 본다)을 탄다.
 */
export class ClusterCheck {
  private readonly timer: SingleTimer;

  constructor(
    private readonly check: () => Promise<boolean>,
    private readonly wake: () => void,
    private readonly intervalMs: number,
    private readonly log: Logger,
    timers: LoopTimers = realTimers,
  ) {
    this.timer = new SingleTimer(timers);
  }

  /** 첫 조회를 intervalMs 뒤로 예약한다(시작 직후는 조정 루프의 첫 회차가 본다). */
  start() {
    this.schedule();
  }

  /** 한 번 본다 — 클러스터가 desired 와 어긋났으면 조정을 깨운다. 끝나면 다음을 예약한다(테스트는 직접 부른다). */
  async tick(): Promise<void> {
    if (this.timer.stopped) return;
    try {
      if (await this.check()) {
        this.log.info('클러스터에서 AI Pod 가 사라졌거나 끝나 조정을 깨웁니다');
        this.wake();
      }
    } catch (e) {
      this.log.warn('클러스터 다시 보기 실패 — 다음 간격에 다시 봅니다', { error: errMessage(e) });
    }
    this.schedule();
  }

  private schedule() {
    this.timer.schedule(() => void this.tick(), this.intervalMs);
  }

  stop() {
    this.timer.stop();
  }
}
