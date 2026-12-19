// 떠난 AI 의 노드 작업 폴더 정리(WP-2358) — 기록 ConfigMap·정리 Pod 의 모양과 「언제 무엇을 할지」 판정(순수 함수).
// hostPath 작업 디스크는 AI 를 끄거나 옮겨도 노드에 폴더가 남는다. 일정 유예 뒤에도 돌아오지 않으면 일회성 Pod 로 그 폴더만 지운다.
// 클러스터 호출은 reconciler 가 한다 — 여기는 모양을 만들고 읽고 판정만 한다.
import type { KubernetesObject, V1ConfigMap, V1Pod } from '@kubernetes/client-node';
import type { RunnerConfig } from './config.js';
import type { ManagedResources } from './k8s/cluster.js';
import type { ActualAgent } from './plan.js';
import { ANN_WORK_NODE, LOCATION_LABEL, MANAGED_BY_KEY, MANAGED_BY_VALUE, podSchedulingSpec } from './k8s/manifest.js';

/**
 * 기록 ConfigMap·정리 Pod 의 AI id 라벨. 일부러 `genia.works/agent` 라벨은 쓰지 않는다 —
 * collectActual 은 그 라벨로 「지금 떠 있는 AI 의 리소스」를 모으므로, 같은 라벨을 달면 떠난 AI 의 기록이 살아 있는 리소스로
 * 보여 STOPPED 보고·삭제 판정에 섞인다.
 */
export const LEFTOVER_LABEL = 'genia.works/leftover';
export const SWEEP_LABEL = 'genia.works/sweep';
/** 기록 어노테이션 — AI 가 떠난(Secret 이 지워지기 직전 관찰한) 시각. 유예 기간의 시작점. */
export const ANN_LEFT_AT = 'genia.works/left-at';
/** 정리 Pod 가 실패했을 때 다시 만들기까지 기다리는 시간(10분) — 실패가 반복돼도 클러스터를 두드리지 않게. */
export const SWEEP_RETRY_MS = 600_000;

export const leftoverName = (id: number) => `agent-${id}-leftover`;
export const sweepPodName = (id: number) => `agent-sweep-${id}`;

/**
 * 폴더 한 곳을 지우는 셸 — 인자 $1 = AI id, $2 = 이 정리를 만든 위치 id. 둘 다 숫자일 때만(아니면 exit 2) `$BASE/agent-<id>` 를 대상으로 삼는다(경로 조작 방지).
 * BASE(기본 /base)·TERMINATION_LOG(기본 /dev/termination-log)는 시험에서 임시 경로로 바꾸려는 값이다 — Pod 에는 넣지 않는다.
 * 폴더 안 `.genia-location`(AI Pod 의 work-owner 가 적는 소유 위치 id)이 있는데 $2 와 다르면 그 폴더는 다른 위치로 옮겨 간 AI 가 지금 쓰는 것이므로
 * 지우지 않고 종료 메시지에 `skip` 을 남긴 채 성공(exit 0)한다. 표시가 없으면(이 표시가 생기기 전에 만든 폴더) 지금까지처럼 지운다.
 * 지우기 전 `du -sk` 의 첫 칸(KiB)을 재서 종료 메시지에 남기면 runner 가 해방한 용량을 읽는다.
 * 폴더가 이미 없으면 0 — 다시 돌려도 안전하다(멱등). rm 이 실패하면 set -e 로 비정상 종료해 Pod 가 Failed 가 된다.
 */
export const SWEEP_SCRIPT = [
  'set -e',
  'case "$1" in \'\'|*[!0-9]*) exit 2;; esac',
  'case "$2" in \'\'|*[!0-9]*) exit 2;; esac',
  'd="${BASE:-/base}/agent-$1"',
  'out="${TERMINATION_LOG:-/dev/termination-log}"',
  'if [ -f "$d/.genia-location" ] && [ "$(cat "$d/.genia-location")" != "$2" ]; then',
  '  printf \'%s\' skip > "$out"',
  '  exit 0',
  'fi',
  'if [ -d "$d" ]; then',
  '  kib=$(du -sk "$d" | cut -f1)',
  '  rm -rf -- "$d"',
  'else',
  '  kib=0',
  'fi',
  'printf \'%s\' "$kib" > "$out"',
].join('\n');

/** 기록 ConfigMap 의 data 는 비어 있다 — 노드·떠난 시각은 어노테이션에만 둔다(Secret 이 지워진 뒤에도 남는 유일한 기록). */
export function buildLeftoverConfigMap(id: number, locationId: number, namespace: string, node: string, leftAt: Date): V1ConfigMap {
  return {
    apiVersion: 'v1',
    kind: 'ConfigMap',
    metadata: {
      name: leftoverName(id),
      namespace,
      labels: { [MANAGED_BY_KEY]: MANAGED_BY_VALUE, [LOCATION_LABEL]: String(locationId), [LEFTOVER_LABEL]: String(id) },
      annotations: { [ANN_WORK_NODE]: node, [ANN_LEFT_AT]: leftAt.toISOString() },
    },
  };
}

/**
 * 폴더가 있는 노드에 못 박아 도는 일회성 정리 Pod. 작업 폴더의 상위(cfg.workHostPath)를 /base 로 꽂고 root 로 돌아
 * 안의 파일(agent·dind 소유 섞임)을 지운다. 일회성이라 capability 는 줄이지 않는다.
 * id 는 셸 인자·폴더 이름이 되므로 양의 정수만 받는다.
 */
export function buildSweepPod(id: number, locationId: number, cfg: RunnerConfig, node: string): V1Pod {
  if (!Number.isInteger(id) || id <= 0) throw new Error(`정리 Pod 의 AI id 가 양의 정수가 아닙니다: ${id}`);
  if (!Number.isInteger(locationId) || locationId <= 0) throw new Error(`정리 Pod 의 위치 id 가 양의 정수가 아닙니다: ${locationId}`);
  return {
    apiVersion: 'v1',
    kind: 'Pod',
    metadata: {
      name: sweepPodName(id),
      namespace: cfg.namespace,
      labels: { [MANAGED_BY_KEY]: MANAGED_BY_VALUE, [LOCATION_LABEL]: String(locationId), [SWEEP_LABEL]: String(id) },
    },
    spec: {
      // 스케줄러를 거치지 않고 그 노드에 바로 — 폴더는 그 노드에만 있다
      nodeName: node,
      restartPolicy: 'Never',
      activeDeadlineSeconds: 3600,
      terminationGracePeriodSeconds: 5,
      ...podSchedulingSpec(cfg, { pinned: true }),
      containers: [
        {
          name: 'sweep',
          image: cfg.workSweepImage,
          command: ['sh', '-c', SWEEP_SCRIPT, 'sweep', String(id), String(locationId)],
          securityContext: { runAsUser: 0 },
          // 네임스페이스 쿼터 승인을 위해 requests 를 둔다
          resources: { requests: { cpu: '50m', memory: '64Mi' } },
          volumeMounts: [{ name: 'base', mountPath: '/base' }],
        },
      ],
      volumes: [{ name: 'base', hostPath: { path: cfg.workHostPath, type: 'Directory' } }],
    },
  };
}

/** 클러스터에 남은 「떠난 AI」 기록 한 건. */
export interface Leftover {
  agentUserId: number;
  node: string;
  leftAt: Date;
}

/** 클러스터에서 읽은 정리 Pod 한 개의 상태. */
export interface SweepPod {
  agentUserId: number;
  /** pending: 아직 시작 전(Pending·알 수 없음), running: 돌고 있음. */
  phase: 'pending' | 'running' | 'succeeded' | 'failed';
  deleting: boolean;
  /** 지운 용량(KiB) — 종료 메시지가 숫자일 때만. */
  freedKib?: number;
  /** 종료 메시지가 `skip` — 폴더가 다른 위치의 것이라 지우지 않고 끝났다(SWEEP_SCRIPT). */
  skipped?: boolean;
  finishedAt?: Date;
  /** 읽은 시점 Pod 의 resourceVersion — 지우기 전제 조건으로 써서 읽은 뒤 바뀐 Pod 를 지우지 않게 한다(WP-3016). */
  resourceVersion?: string;
}

/** runner 라벨과 지정한 id 라벨이 모두 있는 리소스의 AI id — 아니면 null. */
export function labeledId(o: KubernetesObject, label: string): number | null {
  const labels = o.metadata?.labels ?? {};
  if (labels[MANAGED_BY_KEY] !== MANAGED_BY_VALUE) return null;
  const v = labels[label];
  return v && /^\d+$/.test(v) ? Number(v) : null;
}

/** Pod 의 컨테이너 상태 — 이름이 같은 컨테이너, 없으면 첫 컨테이너(정리·모델 목록 받기 Pod 는 컨테이너가 하나다). */
export function containerStatusOf(pod: V1Pod, name: string) {
  const statuses = pod.status?.containerStatuses ?? [];
  return statuses.find((s) => s.name === name) ?? statuses[0];
}

/** 시각 문자열·Date 를 Date 로 — 읽을 수 없으면 undefined. */
export function toDate(v: Date | string | undefined): Date | undefined {
  if (!v) return undefined;
  const at = new Date(v);
  return Number.isNaN(at.getTime()) ? undefined : at;
}

/**
 * Failed 정리 Pod 가 「언제 실패했는지」 — 재시도 간격(SWEEP_RETRY_MS)의 시계 시작점.
 * 컨테이너가 돌다 끝났으면 terminated.finishedAt 이 있지만, kubelet 이 컨테이너를 돌리지 않고 Pod 를 실패시키면(축출·노드 문제·승인 거절)
 * 그 값이 없다. 이때 판정 때마다 「지금」을 쓰면 간격이 영영 차지 않아 기록과 Pod 가 그대로 남으므로, Pod 에 적힌 값 중에서
 * 고정된 시각으로 대신한다: 종료 시각 → 조건 lastTransitionTime 중 가장 늦은 것 → startTime → creationTimestamp.
 * 그마저 없으면 undefined 로 두고, 판정(planLeftovers)이 「오래된 것」으로 보아 바로 재시도하게 한다.
 */
function failedAt(pod: V1Pod, terminatedAt: Date | undefined): Date | undefined {
  if (terminatedAt) return terminatedAt;
  const transitions = (pod.status?.conditions ?? [])
    .map((c) => toDate(c.lastTransitionTime))
    .filter((d): d is Date => d !== undefined)
    .sort((a, b) => b.getTime() - a.getTime());
  return transitions[0] ?? toDate(pod.status?.startTime) ?? toDate(pod.metadata?.creationTimestamp);
}

/** Pod phase 를 정리 Pod 상태로 — Pending·Unknown·없음은 모두 pending(아직 시작 전으로 본다). */
function sweepPhase(phase: string | undefined): SweepPod['phase'] {
  switch (phase) {
    case 'Succeeded':
      return 'succeeded';
    case 'Failed':
      return 'failed';
    case 'Running':
      return 'running';
    default:
      return 'pending';
  }
}

/** 정리 Pod 를 읽는다 — 종료 컨테이너가 없으면(아직 도는 중) 용량은 비우고, 실패한 Pod 의 끝난 시각은 {@link failedAt} 으로 채운다. */
function readSweepPod(id: number, pod: V1Pod): SweepPod {
  const sweep: SweepPod = {
    agentUserId: id,
    phase: sweepPhase(pod.status?.phase),
    deleting: Boolean(pod.metadata?.deletionTimestamp),
  };
  if (pod.metadata?.resourceVersion) sweep.resourceVersion = pod.metadata.resourceVersion;
  const terminated = containerStatusOf(pod, 'sweep')?.state?.terminated;
  const message = terminated?.message?.trim();
  if (message && /^\d+$/.test(message)) sweep.freedKib = Number(message);
  if (message === 'skip') sweep.skipped = true;
  const finishedAt = toDate(terminated?.finishedAt);
  const at = sweep.phase === 'failed' ? failedAt(pod, finishedAt) : finishedAt;
  if (at) sweep.finishedAt = at;
  return sweep;
}

/**
 * 나열한 리소스에서 기록과 정리 Pod 를 모은다. 라벨·어노테이션이 어긋난 것(노드 비어 있음·날짜 못 읽음 등)은 건너뛴다 —
 * 잘못된 기록으로 엉뚱한 노드에 정리 Pod 를 띄우지 않게.
 */
export function collectLeftovers(res: ManagedResources): { leftovers: Leftover[]; sweeps: Map<number, SweepPod> } {
  const leftovers: Leftover[] = [];
  for (const cm of res.configMaps) {
    const id = labeledId(cm, LEFTOVER_LABEL);
    if (id === null) continue;
    const node = cm.metadata?.annotations?.[ANN_WORK_NODE];
    const leftAt = toDate(cm.metadata?.annotations?.[ANN_LEFT_AT]);
    if (!node || !leftAt) continue;
    leftovers.push({ agentUserId: id, node, leftAt });
  }
  const sweeps = new Map<number, SweepPod>();
  for (const pod of res.pods) {
    const id = labeledId(pod, SWEEP_LABEL);
    if (id !== null) sweeps.set(id, readSweepPod(id, pod));
  }
  return { leftovers, sweeps };
}

export type LeftoverAction =
  // keepRecord: 그 AI 의 Secret 에 아직 work-node 가 없어 기록 ConfigMap 을 지우지 말라는 뜻
  | { kind: 'cancel'; agentUserId: number; keepRecord?: true }
  | { kind: 'sweep'; agentUserId: number; node: string }
  | { kind: 'finish'; agentUserId: number; node: string; freedKib: number | undefined; skipped?: true }
  | { kind: 'retry'; agentUserId: number }
  | { kind: 'wait'; agentUserId: number; reason: string };

/**
 * 기록마다 할 일 하나. 판정 순서(앞이 이긴다):
 * 1. desired 에 돌아옴 → cancel — 되살아난 AI 의 작업 폴더는 절대 지우지 않는다(가장 위험한 실수라 가장 먼저 본다).
 *    기록은 돌아온 AI 의 Secret 에 노드가 아직 없으면 keepRecord — 기록이 돌아온 AI 의 노드를 잇는 유일한 출처라 Secret 에 옮겨 적은 회차 다음에 지운다(WP-3002).
 *    정리 Pod 가 이미 Succeeded 면 폴더가 비었으니(또는 skip) 잇을 노드가 없어 keepRecord 없이 기록을 지운다.
 *    다만 정리 Pod 가 이미 Running(rm -rf 중)이면 지우지 않고 wait — Pod 를 중간에 끊으면 반쯤 지운 폴더(.git 등이 빠진)가 남아 다시 뜬 AI 가 깨진 폴더를 쓴다.
 *    끝날 때까지 기다려 폴더를 다 비운 뒤(그동안 reconciler 가 그 AI 를 조정하지 않는다) 다음 회차에 cancel 로 Pod·기록을 지우고 AI 를 만든다.
 * 2. runner 리소스(Pod·Secret 등)가 남음 → wait — 아직 끄는 중이라 폴더를 쓸 수 있다.
 * 3. 정리 Pod 가 지우는 중 → wait — 상태가 곧 사라지므로 판단을 미룬다.
 * 4. 정리 Pod 가 있음 → 끝났으면 finish(기록 정리), 실패면 간격 뒤 retry, 도는 중이면 wait.
 * 5. 정리 Pod 없음 → 유예(graceMs)가 지났으면 sweep, 아니면 wait.
 * 결과는 agentUserId 오름차순 — 로그·테스트가 안정적이도록.
 */
export function planLeftovers(input: {
  leftovers: Leftover[];
  sweeps: Map<number, SweepPod>;
  desiredIds: Set<number>;
  actualIds: Set<number>;
  /** Secret(지워지는 중 아님)에 work-node 가 적힌 AI — {@link workNodeIds}. */
  workNodeIds: Set<number>;
  now: Date;
  graceMs: number;
}): LeftoverAction[] {
  const { leftovers, sweeps, desiredIds, actualIds, workNodeIds, now, graceMs } = input;
  const actions = leftovers.map((l): LeftoverAction => {
    const id = l.agentUserId;
    if (desiredIds.has(id)) {
      const running = sweeps.get(id);
      if (running?.phase === 'running' && !running.deleting) return { kind: 'wait', agentUserId: id, reason: 'sweep pod running, cancel after it finishes' };
      // 정리 Pod 가 이미 성공했으면 폴더는 비었거나(지움) 다른 위치 것이라 건드리지 않았다(skip) — 돌아온 AI 를 옛 노드에 잇지 않으므로 기록은 남길 까닭이 없다
      if (running?.phase === 'succeeded') return { kind: 'cancel', agentUserId: id };
      return workNodeIds.has(id) ? { kind: 'cancel', agentUserId: id } : { kind: 'cancel', agentUserId: id, keepRecord: true };
    }
    if (actualIds.has(id)) return { kind: 'wait', agentUserId: id, reason: 'agent resources still present' };
    const sweep = sweeps.get(id);
    if (sweep) {
      if (sweep.deleting) return { kind: 'wait', agentUserId: id, reason: 'sweep pod terminating' };
      if (sweep.phase === 'succeeded') {
        return { kind: 'finish', agentUserId: id, node: l.node, freedKib: sweep.freedKib, ...(sweep.skipped ? { skipped: true as const } : {}) };
      }
      if (sweep.phase === 'failed') {
        // 끝난 시각을 끝내 모르는 Pod 는 오래된 것으로 본다(collectLeftovers 가 대체 시각을 채우므로 드문 경우) — 영영 안 도는 것보다 낫다
        const failedSince = sweep.finishedAt?.getTime() ?? 0;
        return now.getTime() - failedSince >= SWEEP_RETRY_MS
          ? { kind: 'retry', agentUserId: id }
          : { kind: 'wait', agentUserId: id, reason: 'sweep failed, retry later' };
      }
      return { kind: 'wait', agentUserId: id, reason: 'sweep pod running' };
    }
    return now.getTime() - l.leftAt.getTime() >= graceMs
      ? { kind: 'sweep', agentUserId: id, node: l.node }
      : { kind: 'wait', agentUserId: id, reason: 'within grace period' };
  });
  return actions.sort((a, b) => a.agentUserId - b.agentUserId);
}

/**
 * Secret 에 work-node 가 이미 적힌 AI 의 id(WP-3002). 지워지는 중인 Secret 은 곧 사라져 그 값이 새 Secret 으로 이어지지 않으므로
 * 「노드가 적혔다」로 보지 않는다 — 그래야 떠난 기록을 너무 일찍 지우지 않는다.
 */
export function workNodeIds(actual: ActualAgent[]): Set<number> {
  return new Set(actual.filter((a) => a.secret && !a.secretDeleting && a.workNode).map((a) => a.agentUserId));
}
