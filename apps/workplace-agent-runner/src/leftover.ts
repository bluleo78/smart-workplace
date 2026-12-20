// 떠난 AI 의 노드 작업 폴더 정리(WP-2358) — 기록 ConfigMap·정리 Pod 의 모양과 「언제 무엇을 할지」 판정(순수 함수).
// hostPath 작업 디스크는 AI 를 끄거나 옮겨도 노드에 폴더가 남는다. 일정 유예 뒤에도 돌아오지 않으면 일회성 Pod 로 그 폴더만 지운다.
// 클러스터 호출은 reconciler 가 한다 — 여기는 모양을 만들고 읽고 판정만 한다.
import { createHash } from 'node:crypto';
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
/**
 * 「옮긴 노드」 기록(WP-3081)·그 정리 Pod 의 id 라벨. 떠난 기록과 같은 이유로 `genia.works/agent` 라벨은 달지 않고,
 * 떠난 기록(LEFTOVER_LABEL·SWEEP_LABEL)과 라벨을 나눠 서로의 수집·고아 판정에 섞이지 않게 한다.
 */
export const MOVED_LABEL = 'genia.works/moved';
export const MOVED_SWEEP_LABEL = 'genia.works/moved-sweep';
/** 옮긴 노드 기록 어노테이션 — AI 의 work-node 가 바뀐 것을 처음 본 시각. 유예 기간의 시작점. */
export const ANN_MOVED_AT = 'genia.works/moved-at';
/** 정리 Pod 를 만든 뒤 적는 표시 — 다시 만들기 간격(SWEEP_RETRY_MS·시작 전 대기 SWEEP_PENDING_WAIT_MS)의 시계. Pod 가 지워져도 남는다. */
export const ANN_SWEEP_STARTED = 'genia.works/sweep-started';
/**
 * 정리 Pod 를 Running·Failed 로 **본 적이 있다는** 표시 — rm 이 돌았다는 유일한 증거. Pod 가 지워져도 남는다.
 * sweep-started 는 Pod 를 만들기 전/직후에 적어 그 자체로는 증거가 아니다(시작 전 Pod 만 지워진 기록이 멀쩡한 폴더를 지우지 않게).
 */
export const ANN_SWEEP_RAN = 'genia.works/sweep-ran';
/**
 * 떠난 AI 의 시작 전(Pending) 정리 Pod 를 기한(SWEEP_PENDING_WAIT_MS) 넘겨 지우고 다시 만든 횟수(WP-3094) — Pod 가 지워져도 남는다.
 * 상한(SWEEP_PENDING_MAX_TRIES)에 닿으면 더 다시 만들지 않고 기록·Pod 를 버린다(abandon).
 */
export const ANN_SWEEP_PENDING_TRIES = 'genia.works/sweep-pending-tries';
/** 정리 Pod 가 실패했을 때 다시 만들기까지 기다리는 시간(10분) — 실패가 반복돼도 클러스터를 두드리지 않게. */
export const SWEEP_RETRY_MS = 600_000;
/**
 * 시작 전(Pending) 정리 Pod 를 기다리는 최대 시간(10분) — 고정 노드 사라짐·cordon·이미지 받기 실패로 영영 시작 못 하는 Pod 가
 * 돌아온 AI 를 끝없이 붙들지 않게. 돌아온 AI 갈래는 증거(sweep-ran)가 있는 기록에만 쓴다(증거 없으면 기다리지 않고 바로 취소 — 리뷰 1).
 * 떠난(desired 아님) AI 갈래는 증거와 무관하게 이 기한을 쓰고, 넘으면 다시 만든 횟수(sweep-pending-tries)가 상한(SWEEP_PENDING_MAX_TRIES)
 * 미만일 때 retry·닿았으면 abandon 한다(WP-3094).
 * 기준 시각은 sweep-started(Pod 를 만든 때), 그 표시가 없으면(표시 쓰기 실패) Pod 생성 시각, 그것도 없으면 증거 시각(WP-3015 리뷰 4) —
 * 기점이 없어 매 회차 「기한 지남」으로 보여 Pod 를 지우고 다시 만드는 일이 없게 한다.
 */
export const SWEEP_PENDING_WAIT_MS = 600_000;
/**
 * 떠난 AI 의 시작 전(Pending) 정리 Pod 를 기한 넘겨 다시 만드는 최대 횟수(WP-3094) — 기록 노드가 사라져 영영 시작하지 못하는 Pod 를
 * 10분마다 지우고 다시 만드는 일이 끝없이 되풀이되지 않게 한다. 이 횟수만큼 다시 만든 뒤 기한을 또 넘기면 abandon 한다.
 * 돌아온(desired) AI 갈래에는 쓰지 않는다 — 그쪽은 총 기한(SWEEP_GIVE_UP_MS)이 끊는다.
 */
export const SWEEP_PENDING_MAX_TRIES = 3;
/**
 * 돌아온 AI 정리의 총 기한(1시간) — 증거(sweep-ran)가 있는 정리는 정리가 끝날 때까지 기다리지만(그동안 held),
 * 이 시간이 넘도록 끝나지 않으면 기록·고정을 버리고 고정 없이 새 폴더로 뜨게 한다 — 기록 노드가 사라졌거나 rm 이 계속 실패하는
 * 기록이 돌아온 AI 를 영영 뜨지 않게 붙들지 않기 위해서다(WP-3015 리뷰 3).
 * 기준은 **증거 시각(sweep-ran)과 돌아온(desired 가 된) 시각 중 늦은 쪽**이다 — 오래 떠있었다가 방금 돌아온 AI 를 곧바로 버리지 않고,
 * 증거 표시는 한 번만 적으므로 재시도가 되풀이돼도 다시 밀리지 않는다(WP-3015 리뷰 7).
 */
export const SWEEP_GIVE_UP_MS = 3_600_000;

export const leftoverName = (id: number) => `agent-${id}-leftover`;
export const sweepPodName = (id: number) => `agent-sweep-${id}`;

/** 노드 이름의 짧은 해시(sha256 앞 8자 hex) — 한 AI 가 여러 노드를 거쳐도 노드마다 기록·정리 Pod 이름이 겹치지 않게 한다. */
export function nodeHash(node: string): string {
  return createHash('sha256').update(node).digest('hex').slice(0, 8);
}
/** 옮긴 노드 기록·정리 Pod 이름 — 해시를 한 번만 계산해 둘을 함께 만든다. */
function movedNamesOf(id: number, node: string): { name: string; podName: string } {
  const h = nodeHash(node);
  return { name: `agent-${id}-moved-${h}`, podName: `agent-sweep-${id}-${h}` };
}
export const movedName = (id: number, node: string) => movedNamesOf(id, node).name;
export const movedSweepPodName = (id: number, node: string) => movedNamesOf(id, node).podName;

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

/** 정리 표시 — 기록을 다시 쓸 때(sweep-started 갱신·keepRecord 의 left-at 갱신) 표시가 잃지 않게 넘겨 준다. */
export interface LeftoverMarks {
  /** Pod 를 만든 때 — 간격·시작 전 대기의 시계. */
  sweepStarted?: Date;
  /** Pod 를 Running·Failed 로 본 때 — rm 이 돌았다는 증거. */
  sweepRan?: Date;
  /** 시작 전 정리 Pod 를 기한 넘겨 다시 만든 횟수(WP-3094) — 양의 정수일 때만 적는다. */
  sweepPendingTries?: number;
}

/** 기록 ConfigMap 의 data 는 비어 있다 — 노드·떠난 시각은 어노테이션에만 둔다(Secret 이 지워진 뒤에도 남는 유일한 기록). */
export function buildLeftoverConfigMap(id: number, locationId: number, namespace: string, node: string, leftAt: Date, marks: LeftoverMarks = {}): V1ConfigMap {
  return recordConfigMap(leftoverName(id), LEFTOVER_LABEL, ANN_LEFT_AT, id, locationId, namespace, node, leftAt, marks);
}

/**
 * 기록 ConfigMap 공용 몸통 — 이름·id 라벨·시각 어노테이션 키만 떠난/옮긴 기록이 다르다.
 * 정리 표시(sweep-started·sweep-ran·sweep-pending-tries)는 떠난 기록에만 쓴다 — 옮긴 기록(WP-3081)은 증거·포기 규칙이 없는 판정이라 표시를 싣지 않는다.
 */
function recordConfigMap(name: string, idLabel: string, atKey: string, id: number, locationId: number, namespace: string, node: string, at: Date, marks: LeftoverMarks = {}): V1ConfigMap {
  return {
    apiVersion: 'v1',
    kind: 'ConfigMap',
    metadata: {
      name,
      namespace,
      labels: { [MANAGED_BY_KEY]: MANAGED_BY_VALUE, [LOCATION_LABEL]: String(locationId), [idLabel]: String(id) },
      annotations: {
        [ANN_WORK_NODE]: node,
        [atKey]: at.toISOString(),
        ...(marks.sweepStarted ? { [ANN_SWEEP_STARTED]: marks.sweepStarted.toISOString() } : {}),
        ...(marks.sweepRan ? { [ANN_SWEEP_RAN]: marks.sweepRan.toISOString() } : {}),
        ...(Number.isInteger(marks.sweepPendingTries) && (marks.sweepPendingTries as number) > 0
          ? { [ANN_SWEEP_PENDING_TRIES]: String(marks.sweepPendingTries) }
          : {}),
      },
    },
  };
}

/**
 * 폴더가 있는 노드에 못 박아 도는 일회성 정리 Pod. 작업 폴더의 상위(cfg.workHostPath)를 /base 로 꽂고 root 로 돌아
 * 안의 파일(agent·dind 소유 섞임)을 지운다. 일회성이라 capability 는 줄이지 않는다.
 * id 는 셸 인자·폴더 이름이 되므로 양의 정수만 받는다.
 */
export function buildSweepPod(id: number, locationId: number, cfg: RunnerConfig, node: string): V1Pod {
  return sweepPodOf(id, locationId, cfg, node, sweepPodName(id), { [SWEEP_LABEL]: String(id) });
}

/** 옮긴 노드의 정리 Pod — {@link buildSweepPod} 와 spec 이 같고 이름(노드 해시)·라벨(moved-sweep)만 다르다. */
export function buildMovedSweepPod(id: number, locationId: number, cfg: RunnerConfig, node: string): V1Pod {
  return sweepPodOf(id, locationId, cfg, node, movedSweepPodName(id, node), { [MOVED_SWEEP_LABEL]: String(id) });
}

/** 정리 Pod 공용 몸통 — 이름·id 라벨만 호출한 쪽이 정한다. */
function sweepPodOf(id: number, locationId: number, cfg: RunnerConfig, node: string, name: string, idLabel: Record<string, string>): V1Pod {
  if (!Number.isInteger(id) || id <= 0) throw new Error(`정리 Pod 의 AI id 가 양의 정수가 아닙니다: ${id}`);
  if (!Number.isInteger(locationId) || locationId <= 0) throw new Error(`정리 Pod 의 위치 id 가 양의 정수가 아닙니다: ${locationId}`);
  return {
    apiVersion: 'v1',
    kind: 'Pod',
    metadata: {
      name,
      namespace: cfg.namespace,
      labels: { [MANAGED_BY_KEY]: MANAGED_BY_VALUE, [LOCATION_LABEL]: String(locationId), ...idLabel },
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

/** 옮긴 노드 기록 ConfigMap — {@link buildLeftoverConfigMap} 와 같은 모양, 노드마다 하나(이름에 노드 해시). */
export function buildMovedConfigMap(id: number, locationId: number, namespace: string, node: string, movedAt: Date): V1ConfigMap {
  return recordConfigMap(movedName(id, node), MOVED_LABEL, ANN_MOVED_AT, id, locationId, namespace, node, movedAt);
}

/** 클러스터에 남은 「옮긴 노드」 기록 한 건. */
export interface MovedRecord {
  agentUserId: number;
  /** 옛 노드 — 지울 폴더가 있는 곳. */
  node: string;
  movedAt: Date;
  /** 기록 ConfigMap 이름 — 지울 때·정렬에 쓴다. */
  name: string;
  /** 이 기록의 정리 Pod 이름({@link movedSweepPodName}) — 기록마다 한 번만 계산해 싣는다. */
  podName: string;
}

/** 클러스터에 남은 「떠난 AI」 기록 한 건. */
export interface Leftover {
  agentUserId: number;
  node: string;
  leftAt: Date;
  /** 정리 Pod 를 만든 때 — 기록 ConfigMap 에 적힌 시각(Pod 가 없는 기록에서는 없을 수 있다). 간격·시작 전 대기의 시계. */
  sweepStarted?: Date;
  /** 정리 Pod 를 Running·Failed 로 본 때 — rm 이 돌았다는 증거. 없으면 폴더를 아직 건드리지 않은 것으로 본다. */
  sweepRan?: Date;
  /** 시작 전 정리 Pod 를 기한 넘겨 다시 만든 횟수(WP-3094) — 기록 어노테이션에서 읽는다. 없으면 0 으로 본다. */
  sweepPendingTries?: number;
}

/** 기록에 적힌 정리 표시 — 기록을 다시 쓸 때 그대로 넘겨 표시가 잃지 않게 한다. */
export function leftoverMarks(l: Leftover): LeftoverMarks {
  return {
    ...(l.sweepStarted ? { sweepStarted: l.sweepStarted } : {}),
    ...(l.sweepRan ? { sweepRan: l.sweepRan } : {}),
    ...(l.sweepPendingTries ? { sweepPendingTries: l.sweepPendingTries } : {}),
  };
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
  /** Pod 가 고정된 노드(spec.nodeName) — 기록 없는 옮긴 노드 정리 Pod 가 어느 노드 폴더를 지우는지 알 때 쓴다(WP-3081). */
  nodeName?: string;
  /** Pod 생성 시각 — sweep-started 표시를 못 쓴 Pod 의 시작 전(Pending) 기한 시작점으로 쓴다(WP-3015 리뷰 4). */
  createdAt?: Date;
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
  if (pod.spec?.nodeName) sweep.nodeName = pod.spec.nodeName;
  const createdAt = toDate(pod.metadata?.creationTimestamp);
  if (createdAt) sweep.createdAt = createdAt;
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
export function collectLeftovers(res: ManagedResources): {
  leftovers: Leftover[];
  sweeps: Map<number, SweepPod>;
  moved: MovedRecord[];
  /** 키 = 정리 Pod 이름(한 AI 에 노드마다 하나). 기록이 있는 Pod 의 nodeName 은 기록 노드로 채운다. */
  movedSweeps: Map<string, SweepPod>;
  /** 라벨은 있는데 노드·시각·이름 해시가 맞지 않아 건너뛴 옮긴 기록의 이름 — 부르는 쪽이 경고만 한다. */
  invalidMoved: string[];
} {
  const leftovers: Leftover[] = [];
  const moved: MovedRecord[] = [];
  const invalidMoved: string[] = [];
  for (const cm of res.configMaps) {
    if (cm.metadata?.labels?.[MOVED_LABEL] !== undefined) {
      const movedId = labeledId(cm, MOVED_LABEL);
      const node = cm.metadata?.annotations?.[ANN_WORK_NODE];
      const movedAt = toDate(cm.metadata?.annotations?.[ANN_MOVED_AT]);
      // 이름의 노드 해시가 노드와 맞지 않으면(손으로 고친 기록) 건너뛴다 — 엉뚱한 노드에 정리 Pod 를 띄우지 않게
      const names = movedId !== null && node ? movedNamesOf(movedId, node) : undefined;
      if (movedId !== null && node && movedAt && names && cm.metadata?.name === names.name) moved.push({ agentUserId: movedId, node, movedAt, name: names.name, podName: names.podName });
      else invalidMoved.push(cm.metadata?.name ?? '');
      continue;
    }
    const id = labeledId(cm, LEFTOVER_LABEL);
    if (id === null) continue;
    const node = cm.metadata?.annotations?.[ANN_WORK_NODE];
    const leftAt = toDate(cm.metadata?.annotations?.[ANN_LEFT_AT]);
    if (!node || !leftAt) continue;
    const sweepStarted = toDate(cm.metadata?.annotations?.[ANN_SWEEP_STARTED]);
    const sweepRan = toDate(cm.metadata?.annotations?.[ANN_SWEEP_RAN]);
    // 횟수는 양의 정수 문자열일 때만 읽는다 — 손으로 고친 값(0·음수·소수·글자)은 없는 것으로 본다
    const triesText = cm.metadata?.annotations?.[ANN_SWEEP_PENDING_TRIES];
    const sweepPendingTries = triesText !== undefined && /^[1-9]\d*$/.test(triesText) ? Number(triesText) : undefined;
    leftovers.push({
      agentUserId: id,
      node,
      leftAt,
      ...(sweepStarted ? { sweepStarted } : {}),
      ...(sweepRan ? { sweepRan } : {}),
      ...(sweepPendingTries !== undefined ? { sweepPendingTries } : {}),
    });
  }
  const sweeps = new Map<number, SweepPod>();
  const movedSweeps = new Map<string, SweepPod>();
  const movedNodeByPod = new Map(moved.map((r) => [r.podName, r.node] as const));
  for (const pod of res.pods) {
    const movedSweepId = labeledId(pod, MOVED_SWEEP_LABEL);
    if (movedSweepId !== null && pod.metadata?.name) {
      const sweep = readSweepPod(movedSweepId, pod);
      // 기록이 있으면 기록 노드가 정리 대상 노드다(이름의 해시와 맞다) — 없으면 Pod 의 spec.nodeName 을 그대로 쓴다
      const recordNode = movedNodeByPod.get(pod.metadata.name);
      if (recordNode !== undefined) sweep.nodeName = recordNode;
      movedSweeps.set(pod.metadata.name, sweep);
      continue;
    }
    const id = labeledId(pod, SWEEP_LABEL);
    if (id !== null) sweeps.set(id, readSweepPod(id, pod));
  }
  return { leftovers, sweeps, moved, movedSweeps, invalidMoved };
}

export type LeftoverAction =
  // keepRecord: 그 AI 의 Secret 에 아직 work-node 가 없어 기록 ConfigMap 을 지우지 말라는 뜻
  // warn: 지울 주체가 없는(이미 떠 있는) AI 에게 남기는 경고 — 정상 조정으로 돌리기 위해 기록만 지운다(WP-3015 리뷰 2)
  | { kind: 'cancel'; agentUserId: number; keepRecord?: true; warn?: true }
  | { kind: 'sweep'; agentUserId: number; node: string }
  | { kind: 'finish'; agentUserId: number; node: string; freedKib: number | undefined; skipped?: true }
  | { kind: 'retry'; agentUserId: number }
  | { kind: 'wait'; agentUserId: number; reason: string }
  /** 총 기한(SWEEP_GIVE_UP_MS)을 넘긴 정리 — 기록·고정을 버려 고정 없이 새 폴더로 뜨게 한다(WP-3015 리뷰 3) */
  | { kind: 'giveUp'; agentUserId: number }
  /** 떠난 AI 의 시작 전 정리 Pod 가 기한(SWEEP_PENDING_WAIT_MS)을 넘기고 다시 만든 횟수도 상한(SWEEP_PENDING_MAX_TRIES)에 닿았다 — 기록·Pod 를 지운다(WP-3094) */
  | { kind: 'abandon'; agentUserId: number; node: string; tries: number };

/** 정리 Pod 상태 사다리의 결과 — 떠난 기록·옮긴 기록이 각자의 모양으로 옮겨 담는다. */
type SweepStep =
  | { kind: 'wait'; reason: string }
  | { kind: 'finish'; freedKib?: number; skipped?: true }
  | { kind: 'retry' }
  | { kind: 'sweep' };

/**
 * 정리 Pod 상태 사다리(떠난·옮긴 기록 공용): 지우는 중 wait → Succeeded finish → Failed 는 간격(SWEEP_RETRY_MS) 뒤 retry·아니면 wait →
 * 그 밖(도는 중·시작 전) wait → Pod 없음이면 유예(graceMs, since 부터)가 지났을 때 sweep·아니면 wait.
 *
 * `evidence` 를 넘기면 떠난 기록(WP-3015)만의 규칙이 붙는다: **증거(sweep-ran) 없이는 Failed Pod 를 지우지 않는다** — Pod 를 지우는 순간
 * 그 Failed Pod 가 rm 이 돌았다는 유일한 증거라, 표시 쓰기가 실패한 회차에 지우면 다음 회차가 증거 없는 기록으로 판정해
 * 반쯤 지워진 폴더를 그대로 이어받는다(WP-3015 리뷰 4). 옮긴 기록(WP-3081)은 기록에 표시를 싣지 않으므로 이 규칙을 쓰지 않는다.
 */
function sweepStep(sweep: SweepPod | undefined, since: Date, now: Date, graceMs: number, evidence?: { ran?: Date }): SweepStep {
  if (sweep) {
    if (sweep.deleting) return { kind: 'wait', reason: 'sweep pod terminating' };
    if (sweep.phase === 'succeeded') {
      return { kind: 'finish', ...(sweep.freedKib !== undefined ? { freedKib: sweep.freedKib } : {}), ...(sweep.skipped ? { skipped: true as const } : {}) };
    }
    if (sweep.phase === 'failed') {
      if (evidence && !evidence.ran) return { kind: 'wait', reason: 'sweep failed, evidence not recorded yet' };
      // 끝난 시각을 끝내 모르는 Pod 는 오래된 것으로 본다(collectLeftovers 가 대체 시각을 채우므로 드문 경우) — 영영 안 도는 것보다 낫다
      const failedSince = sweep.finishedAt?.getTime() ?? 0;
      return now.getTime() - failedSince >= SWEEP_RETRY_MS ? { kind: 'retry' } : { kind: 'wait', reason: 'sweep failed, retry later' };
    }
    return { kind: 'wait', reason: 'sweep pod running' };
  }
  return now.getTime() - since.getTime() >= graceMs ? { kind: 'sweep' } : { kind: 'wait', reason: 'within grace period' };
}

/**
 * 기록마다 할 일 하나. 판정 순서(앞이 이긴다):
 * 1. desired 에 돌아옴 → 되살아난 AI 의 작업 폴더는 절대 지우지 않는다(가장 위험한 실수라 가장 먼저 본다).
 *    **한 방안(WP-3015 리뷰 6 — 아래 네 갈래 모두 이 한 방안에서 나온다)**:
 *    증거(sweep-ran — rm 이 돌았다는 유일한 증거)가 **없으면 폴더를 남긴다** — 기다림·재시도 없이 main 동작 그대로 취소(keepRecord 포함).
 *    증거가 **있으면 정리를 끝날 때까지 기다리되**(그동안 held), 정리 Pod 가 없는 회차에 기한이 넘으면
 *    **기록·고정을 버리고(giveUp) 고정 없이 새 폴더로 뜨게** 한다 — 영영 뜨지 않는 AI 를 막기 위해서다.
 *    기한의 기점은 **증거 시각과 돌아온(desired 가 된) 시각 중 늦은 쪽**(리뷰 7) — 오래 떠있었다가 방금 돌아온 AI 를 증거 시각으로
 *    바로 버리지 않는다. **정리 Pod 가 있으면(Running·deleting 포함) giveUp 하지 않는다**(리뷰 1) — rm 이 도는 중에 Pod 를 지우면
 *    반쯤 지운 폴더가 그대로 남기 때문이다(실패·시작 전 Pod 는 아래 갈래가 10분 뒤 Pod 를 지우고, 그 다음 회차에 giveUp 할 수 있다).
 *    **이미 AI 리소스가 있어 지울 주체가 없으면 기다리지 않고 기록을 취소한다**(warn) — 그 AI 를 영영 조정하지 못하게 붙들지 않는다.
 *    갈래별:
 *    - 지우는 중(deleting)·도는 중(Running)이면 wait — 끊으면 반쯤 지운 폴더(.git 등이 빠진)가 남아 다시 뜬 AI 가 깨진 폴더를 쓴다.
 *    - 실패(Failed)면 기록에 증거가 남아 있을 때만 Pod 를 지워 다시 만든다(증거를 먼저 기록에 남긴다 — 기록만 믿고 Pod 를 지우면
 *      다음 회차가 증거 없는 기록으로 취소해 반쯤 지워진 폴더에 고정된다, WP-3015 리뷰 4).
 *    - 시작 전(Pending)이면 증거가 없을 때는 **바로 취소**한다(main 동작 — Pod 는 아직 rm 을 돌리지 않았다, 리뷰 1). 증거가 있으면
 *      기한(SWEEP_PENDING_WAIT_MS — 기점은 sweep-started, 없으면 Pod 생성 시각, 그것도 없으면 증거 시각 — 리뷰 4) 안에는 wait, 넘으면 retry.
 *    - Pod 없는 기록도 같은 방안 — 단 AI 의 실제 리소스가 남아 있으면 기록을 취소한다(위 「지울 주체가 없으면」).
 *    - 기록은 돌아온 AI 의 Secret 에 work-node 가 아직 없을 때만 두고(keepRecord) — 기록이 옛 노드를 잇는 유일한 출처라 Secret 에
 *      옮겨 적은 회차 다음에 지운다(WP-3002). 정리가 시작된 기록(sweep-ran)은 keepRecord 로 잇지 않는다.
 *    - 정리 Pod 가 이미 Succeeded 면 폴더가 비었으니(또는 skip) 잇을 노드가 없어 keepRecord 없이 기록을 지운다.
 *    - 그동안 reconciler 가 그 AI 를 조정하지 않는다(held). 단 위 giveUp·(3)취소 **자체는** held 를 만들지 않고, held 를 만드는 것은 「목록에 정리 Pod 가 있으면 그 회차는 조정하지 않는다」는 기존 규칙이다 — 정리 Pod 가 있던 회차는 지운 뒤 다음 회차에 조정으로 간다(지운 held 는 `soon` 으로 다시 본다).
 * 2. runner 리소스(Pod·Secret 등)가 남음 → wait — 아직 끄는 중이라 폴더를 쓸 수 있다.
 * 3. 정리 Pod 가 지우는 중 → wait — 상태가 곧 사라지므로 판단을 미룬다.
 * 4. 정리 Pod 가 있음 → 끝났으면 finish(기록 정리), 실패면 간격 뒤 retry, 도는 중이면 wait.
 *    단 떠난 AI 의 시작 전(Pending) 정리 Pod 는 기한(SWEEP_PENDING_WAIT_MS) 안에는 wait, 넘으면 retry, 다시 만든 횟수가 상한(SWEEP_PENDING_MAX_TRIES)에 닿았으면 abandon(WP-3094).
 * 5. 정리 Pod 없음 → 떠난 AI 는 정리 표시(sweep-started)가 있으면 간격 뒤 다시 정리하고, 없으면 유예(graceMs)가 지났을 때 정리, 아니면 wait.
 * 결과는 agentUserId 오름차순 — 로그·테스트가 안정적이도록.
 */
export function planLeftovers(input: {
  leftovers: Leftover[];
  sweeps: Map<number, SweepPod>;
  desiredIds: Set<number>;
  actualIds: Set<number>;
  /** Secret(지워지는 중 아님)에 work-node 가 적힌 AI — {@link workNodeIds}. */
  workNodeIds: Set<number>;
  /** AI 가 desired 로 (다시) 돌아온 시각 — giveUp 기한의 기점(리뷰 7). 없으면 증거 시각만 쓴다. */
  desiredSince?: Map<number, Date>;
  now: Date;
  graceMs: number;
}): LeftoverAction[] {
  const { leftovers, sweeps, desiredIds, actualIds, workNodeIds, desiredSince, now, graceMs } = input;
  const actions = leftovers.map((l): LeftoverAction => {
    const id = l.agentUserId;
    // 증거 없는 기록의 취소 — 폴더를 남긴다. 기록은 Secret 에 옛 노드(`work-node`)가 아직 없을 때만 남기고(keepRecord),
    // 이미 옛 노드를 알고 있으면 잇을 까닭이 없어 함께 지운다(WP-3002)
    const keepFolder = (): LeftoverAction => (workNodeIds.has(id) ? { kind: 'cancel', agentUserId: id } : { kind: 'cancel', agentUserId: id, keepRecord: true });
    if (desiredIds.has(id)) {
      const sweep = sweeps.get(id);
      // 총 기한 — 증거가 있는 정리가 아직 성공하지 않았다면, **정리 Pod 가 없는 회차에** 기한이 넘는 순간 기록·고정을 버린다(WP-3015 리뷰 3).
      // Pod 가 있으면 giveUp 하지 않는다 — rm 이 도는 중(Running·deleting)에 Pod 를 지우면 반쯤 지운 폴더가 그대로 남는다(리뷰 1).
      // 실패·시작 전 Pod 는 아래 갈래가 10분 뒤 Pod 를 지우고, 그 다음 회차(= Pod 없음)에 여기로 온다.
      // 성공(Succeeded)한 정리는 아래 취소가 더 맞다(폴더가 이미 비어 기록을 지우고 옛 노드에도 잇지 않는다) — 경고 없이 거기로 보낸다.
      // 기점은 증거 시각과 돌아온 시각 중 늦은 쪽 — 오래 떠있었다가 방금 돌아온 AI 를 바로 버리지 않는다(리뷰 7)
      if (l.sweepRan && !sweep) {
        const returnedAt = desiredSince?.get(id)?.getTime() ?? 0;
        const giveUpSince = Math.max(l.sweepRan.getTime(), returnedAt);
        if (now.getTime() - giveUpSince >= SWEEP_GIVE_UP_MS) return { kind: 'giveUp', agentUserId: id };
      }
      if (sweep) {
        // 지우는 중·도는 중 — 끊으면 반쯤 지운 폴더(.git 등이 빠진)가 남아 다시 뜬 AI 가 깨진 폴더를 쓴다. Pod 가 사라지기만 기다린다
        if (sweep.deleting) return { kind: 'wait', agentUserId: id, reason: 'sweep pod deleting, cancel after it finishes' };
        if (sweep.phase === 'running') return { kind: 'wait', agentUserId: id, reason: 'sweep pod running, cancel after it finishes' };
        if (sweep.phase === 'failed') {
          // 실패한 폴더 정리는 기록된 노드에 다시 실행한다 — 반쯤 지워진 폴더를 그대로 쓰지 않는다(sweep-ran 증거는 reconciler 가 먼저 적는다).
          // 다만 기록에 증거가 없으면(표시 쓰기 실패) Pod 를 지우는 순간 유일한 증거가 사라진다 — 다음 회차가 증거 없는 기록으로
          // 취소해 반쯤 지워진 폴더에 고정되니, 기록에 남을 때까지 Pod 를 지우지 않는다(WP-3015 리뷰 4)
          if (!l.sweepRan) return { kind: 'wait', agentUserId: id, reason: 'sweep failed, evidence not recorded yet' };
          const failedSince = sweep.finishedAt?.getTime() ?? 0;
          return now.getTime() - failedSince >= SWEEP_RETRY_MS
            ? { kind: 'retry', agentUserId: id }
            : { kind: 'wait', agentUserId: id, reason: 'sweep failed, retry later' };
        }
        if (sweep.phase === 'pending') {
          // 증거 없는 시작 전(Pending) — 아직 rm 을 돌리지 않았으니 기다리지 않고 바로 취소한다(main 동작, WP-3015 리뷰 1).
          // 기다리는 사이 Pod 가 떠 rm 이 끝나면 지킬 수 있었던 작업 폴더를 잃는다(회귀)
          if (!l.sweepRan) return keepFolder();
          // 증거 있는 시작 전 — 기한(sweep-started 기점) 안에는 기다리고 넘으면 Pod 를 지워 다시 만든다.
          // 표시(sweep-started)는 Pod 를 만든 직후에 적으므로 Pod 생성 시각보다 늦다 — 다만 지난 Pod 가 남긴 표시일 수 있어
          // 둘 중 늦은 쪽을 기점으로 삼는다. 표시가 없는(쓰기 실패) 기록은 Pod 생성 시각으로 기한을 잰다(리뷰 4),
          // 둘 다 없으면 증거 시각을 쓴다
          const starts = [l.sweepStarted?.getTime(), sweep.createdAt?.getTime()].filter((t): t is number => t !== undefined);
          const since = starts.length > 0 ? Math.max(...starts) : l.sweepRan.getTime();
          if (now.getTime() - since < SWEEP_PENDING_WAIT_MS) {
            return { kind: 'wait', agentUserId: id, reason: 'sweep pod pending, cancel after it finishes' };
          }
          // 기한을 넘겼다 — 영영 시작 못 하는 Pod 가 돌아온 AI 를 붙들지 않게 Pod 는 지우되(리뷰 1), rm 증거(sweep-ran)가 있는 기록은
          // 취소로 지우지 않는다 — 기록을 잃으면 고정 없이 떠나 반쯤 지워진 폴더에 앉을 수 있다(WP-3015 리뷰 2).
          // 기록을 남기고 Pod 만 지우면 다음 회차가 간격 뒤 다시 만들어 정리를 끝낸다(그동안 held)
          return { kind: 'retry', agentUserId: id };
        }
        // 성공·스킵 — 폴더를 건드리지 않았거나 이미 비워졌다: 옛 노드에 잇을 까닭이 없어 기록도 남기지 않는다
        return { kind: 'cancel', agentUserId: id };
      }
      // Pod 없는 기록 — rm 이 돌았다는 증거(sweep-ran)가 있을 때만 다시 정리한다. sweep-started 는 Pod 를 만들기 직후의 표시라
      // 그 자체로는 rm 이 돌았다는 증거가 아니다(증거 없는 기록은 폴더를 남기는 취소로 바로 끝낸다)
      if (l.sweepRan) {
        // AI 의 실제 리소스가 남아 있으면 지울 주체가 없다 — 기다려도 풀리지 않아 그 AI 는 영영 조정되지 않으니(WP-3015 리뷰 2),
        // 기록을 취소해 정상 조정으로 돌리고 경고로 남긴다. 폴더는 이미 뜬 AI 가 쓰고 있어 그대로 둔다
        if (actualIds.has(id)) return { kind: 'cancel', agentUserId: id, warn: true };
        const since = l.sweepStarted ?? l.sweepRan;
        return now.getTime() - since.getTime() >= SWEEP_RETRY_MS
          ? { kind: 'sweep', agentUserId: id, node: l.node }
          : { kind: 'wait', agentUserId: id, reason: 'sweep ran, retry later' };
      }
      // 증거 없는 기록 — 폴더를 지우지 않는다(keepFolder — 기록은 Secret 에 옮겨 적은 회차 다음에 지운다)
      return keepFolder();
    }
    if (actualIds.has(id)) return { kind: 'wait', agentUserId: id, reason: 'agent resources still present' };
    // 떠난(desired 아님) 기록 — 정리를 시작한 기록(sweep-started)이 있으면 그 표시를 기점으로 10분(SWEEP_RETRY_MS) 간격을 다시 잡아
    // 정리 Pod 가 지워져도 표시만 남아 있으면 다시 정리하고, 표시가 없으면 유예(graceMs, left-at 부터)가 지난 뒤 정리한다.
    // 판정 자체는 떠난·옮긴 기록이 함께 쓰는 사다리(sweepStep)로 — Failed 증거 규칙(evidence)만 떠난 기록에 붙는다(WP-3015 리뷰 4)
    // 시작 전(Pending)이고 지우는 중이 아닌 정리 Pod 는 기한·시도 상한을 둔다(WP-3094) — 기록 노드가 사라지는 등으로 영영 시작하지 못하는
    // Pod 가 기록·Pod 를 끝없이 붙들지 않게. 기점은 sweep-started 와 Pod 생성 시각 중 늦은 쪽(지난 Pod 가 남긴 표시일 수 있어서),
    // 둘 다 없으면 left-at. 증거(sweep-ran)와 무관하다 — 떠난 AI 는 지켜야 할 돌아온 AI 폴더가 없다.
    // 기한 안이면 wait, 넘으면 횟수가 상한 미만일 때 retry(Pod 만 지우고 횟수를 늘리는 것은 reconciler), 상한이면 abandon.
    const pendingSweep = sweeps.get(id);
    if (pendingSweep && pendingSweep.phase === 'pending' && !pendingSweep.deleting) {
      const starts = [l.sweepStarted?.getTime(), pendingSweep.createdAt?.getTime()].filter((t): t is number => t !== undefined);
      const startedAt = starts.length > 0 ? Math.max(...starts) : l.leftAt.getTime();
      if (now.getTime() - startedAt < SWEEP_PENDING_WAIT_MS) return { kind: 'wait', agentUserId: id, reason: 'sweep pod pending' };
      const tries = l.sweepPendingTries ?? 0;
      return tries >= SWEEP_PENDING_MAX_TRIES ? { kind: 'abandon', agentUserId: id, node: l.node, tries } : { kind: 'retry', agentUserId: id };
    }
    const since = l.sweepStarted ?? l.leftAt;
    const step = sweepStep(sweeps.get(id), since, now, l.sweepStarted ? SWEEP_RETRY_MS : graceMs, { ran: l.sweepRan });
    switch (step.kind) {
      case 'finish':
        return { kind: 'finish', agentUserId: id, node: l.node, freedKib: step.freedKib, ...(step.skipped ? { skipped: true as const } : {}) };
      case 'sweep':
        return { kind: 'sweep', agentUserId: id, node: l.node };
      case 'retry':
        return { kind: 'retry', agentUserId: id };
      case 'wait':
        return { kind: 'wait', agentUserId: id, reason: step.reason };
    }
  });
  return actions.sort((a, b) => a.agentUserId - b.agentUserId);
}

/**
 * Secret 에 work-node 가 이미 적힌 AI 의 id(WP-3002). 지워지는 중인 Secret 은 곧 사라져 그 값이 새 Secret 으로 이어지지 않으므로
 * 「노드가 적혔다」로 보지 않는다 — 그래야 떠난 기록을 너무 일찍 지우지 않는다.
 */
export function workNodeIds(actual: ActualAgent[]): Set<number> {
  return new Set(workNodeById(actual).keys());
}

export type MovedAction = { kind: 'cancel' | 'stop' | 'sweep' | 'finish' | 'retry' | 'wait'; record: MovedRecord; freedKib?: number; skipped?: true; reason?: string };

/**
 * 옮긴 노드 기록마다 할 일 하나(WP-3081). 판정 순서(앞이 이긴다):
 * 1. AI 의 work-node 가 기록 노드와 같음 → 옛 폴더를 다시 쓰는 중이라 cancel(desired 여부 무관).
 *    다만 정리 Pod 가 Running(rm -rf 중)이면 끊지 않고 wait — 반쯤 지운 폴더를 남기지 않는다.
 * 2. desired 에 있는데 work-node 가 아직 없음 — 노드를 아직 못 정한 것이라 어느 폴더가 옛 것인지 알 수 없다(유예가 지나도 정리하지 않는다).
 *    고정이 풀린 AI Pod 가 옛 노드에 앉을 수 있어 정리 Pod 가 그 AI 와 겹치면 안 된다(그동안 reconciler 가 AI 를 held 로 잡는다):
 *    정리 Pod 가 Running(지우는 중 아님)이면 끊지 않고 wait(반쯤 지운 폴더를 남기지 않는다) · Pending(지우는 중 아님)이면 stop —
 *    정리 Pod 만 지우고 기록은 남긴다(영영 안 뜨는 Pending 정리 Pod 가 AI 를 영영 held 로 막지 않게. Pod 가 사라지면 held 가 풀려
 *    AI 가 조정되고 work-node 가 적힌다) · 그 밖(없음·지우는 중·끝남)은 wait.
 * 3. 그 밖(다른 노드로 옮김, 또는 desired 에서 빠지고 Secret 도 없음) → 정리 Pod 상태에 따라
 *    지우는 중 wait · Succeeded finish · Failed 는 간격 뒤 retry · 도는 중 wait · 없음은 유예(graceMs) 지나면 sweep.
 * 결과는 기록 이름 오름차순 — 로그·테스트가 안정적이도록.
 */
export function planMovedNodes(input: {
  moved: MovedRecord[];
  movedSweeps: Map<string, SweepPod>;
  workNodeById: Map<number, string>;
  desiredIds: Set<number>;
  now: Date;
  graceMs: number;
}): MovedAction[] {
  const { moved, movedSweeps, workNodeById, desiredIds, now, graceMs } = input;
  const actions = moved.map((record): MovedAction => {
    const id = record.agentUserId;
    const sweep = movedSweeps.get(record.podName);
    const current = workNodeById.get(id);
    if (current === record.node) {
      if (sweep?.phase === 'running' && !sweep.deleting) return { kind: 'wait', record, reason: 'sweep pod running, cancel after it finishes' };
      return { kind: 'cancel', record };
    }
    if (current === undefined && desiredIds.has(id)) {
      if (sweep && !sweep.deleting && sweep.phase === 'running') return { kind: 'wait', record, reason: 'work node not decided yet, sweep pod running' };
      if (sweep && !sweep.deleting && sweep.phase === 'pending') return { kind: 'stop', record };
      return { kind: 'wait', record, reason: 'work node not decided yet' };
    }
    return { ...sweepStep(sweep, record.movedAt, now, graceMs), record };
  });
  return actions.sort((a, b) => (a.record.name < b.record.name ? -1 : a.record.name > b.record.name ? 1 : 0));
}

/** AI id → Secret(지워지는 중 아님)에 적힌 work-node — {@link workNodeIds} 와 같은 조건. */
export function workNodeById(actual: ActualAgent[]): Map<number, string> {
  const m = new Map<number, string>();
  for (const a of actual) if (a.secret && !a.secretDeleting && a.workNode) m.set(a.agentUserId, a.workNode);
  return m;
}
