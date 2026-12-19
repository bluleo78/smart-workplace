// 조정 계획 — desired 와 클러스터에 남은 runner 리소스를 맞대어 AI 마다 할 일 하나를 고른다(순수 함수).
import type { KubernetesObject, V1Pod } from '@kubernetes/client-node';
import type { ManagedResources } from './k8s/cluster.js';
import {
  AGENT_LABEL,
  ANN_CLAUDE_VERSION,
  ANN_DISK_REQUEST,
  DISK_REQUEST_SKIPPED,
  EPHEMERAL_STORAGE,
  ANN_LOGIN_VERSION,
  ANN_REPOS_VERSION,
  ANN_SERVICE_ACCOUNT,
  ANN_WORK_NODE,
  LOCATION_LABEL,
  MANAGED_BY_KEY,
  MANAGED_BY_VALUE,
  podGeneration,
} from './k8s/manifest.js';
import { isDiskEviction } from './k8s/nodeDisk.js';
import { podFinishReason } from './observe.js';
import type { RunnerDesiredAgent } from './works/client.js';

/** 클러스터에 남은 AI 한 명의 runner 리소스. */
export interface ActualAgent {
  agentUserId: number;
  /**
   * Pod 가 있으면 그 generation 라벨, 지우는 중인지, 만들 때 넣은 모델 연결 version(어노테이션, 없으면 undefined),
   * 배치된 노드(spec.nodeName — 아직 배치 전이면 undefined), 끝나 버렸는지(finished — {@link podFinished}),
   * 끝난 사유(finishReason — 끝났을 때만), 준비된 시각(readySince — Running 이고 Ready 조건이 True 면 그 조건이 바뀐 시각).
   * readySince 는 연속 끝남 횟수를 「오래 잘 떠 있었으면」 지우는 데 쓴다(WP-1501).
   */
  pod?: {
    generation: number | null;
    deleting: boolean;
    claudeVersion?: string;
    loginVersion?: string;
    reposVersion?: string;
    /** 만들 때 붙인 ServiceAccount(어노테이션, WP-2135) — 없으면 undefined(기본 계정·토큰 없음). */
    serviceAccount?: string;
    nodeName?: string;
    finished?: boolean;
    finishReason?: string;
    /** 끝난 까닭이 임시 저장소 축출인지(WP-2361) — 조정이 지우기 전에 노드 디스크 압박 기록으로 남긴다. */
    diskEvicted?: boolean;
    readySince?: Date;
    /** 노드에 고정된 Pod 의 노드(spec.affinity 의 metadata.name 매치, WP-2359) — 고정 안 된 Pod 는 undefined. */
    pinnedNode?: string;
    /** 디스크(ephemeral-storage) 예산 부족으로 배치 못 된 Pending 인지({@link podDiskUnschedulable}). */
    diskUnschedulable?: boolean;
    /**
     * 디스크 부족 Pending 이 시작된 시각(WP-3002) — PodScheduled=False 의 lastTransitionTime, 없거나 잘못된 값이면 Pod 의 creationTimestamp,
     * 그것도 없으면 undefined. 고정되지 않은 Pod 는 일시적 부족일 수 있어 {@link UNPINNED_DISK_SKIP_AFTER_MS} 가 지난 뒤에만 예약을 뺀다.
     */
    diskUnschedulableSince?: Date;
    /** 고정 노드가 사라졌다는 스케줄러 문구로 Pending 인지(WP-3012, {@link podNodeLost}) — 고정된 Pod 만 true. */
    nodeLost?: boolean;
    /**
     * 그 문구를 runner 가 처음 본 때(WP-3012) — collectActual 은 채우지 않고 reconciler 가 {@link stampNodeLost} 로 메모리 기록에서 채운다.
     * PodScheduled 조건의 lastTransitionTime 은 status 가 바뀔 때만 고쳐지고 message 가 바뀔 때는 그대로라(다른 사유로 오래 Pending 이던 Pod 의
     * 문구가 노드 없음으로 바뀌어도 옛 시각) 유예의 시작점으로 쓰지 않는다. 없으면 유예가 차지 않은 것으로 본다({@link workNodeLost}).
     */
    nodeLostSince?: Date;
    /** 디스크 예약 없이 만든 Pod(어노테이션 disk-request=skipped) — 안전장치를 한 번 쓴 Pod 라 다시 갈지 않는다. */
    diskRequestSkipped?: boolean;
    /** 컨테이너 중 하나라도 ephemeral-storage request 를 가졌는지(runner 가 넣었든 LimitRange 기본값이든). */
    diskRequested?: boolean;
  };
  pvc: boolean;
  /** PVC 가 지워지는 중(deletionTimestamp) — 끄고 바로 켠 AI 는 사라질 때까지 기다렸다 새로 만든다. */
  pvcDeleting?: boolean;
  secret: boolean;
  /** Secret 이 지워지는 중(파이널라이저) — 삭제를 다시 내지 않는다. */
  secretDeleting?: boolean;
  configMap: boolean;
  /**
   * Secret 의 `work-node` 어노테이션(hostPath 작업 폴더가 있는 노드, WP-2358) — Secret 이 없거나 기록이 없으면 undefined.
   * AI 가 떠날 때(Secret 삭제 직전) 이 값으로 「떠난 AI」 기록을 남겨 유예 뒤 폴더를 지운다.
   */
  workNode?: string;
}

/** 리소스가 하나도 없는 AI(아직 만들지 않음). */
export function emptyActual(agentUserId: number): ActualAgent {
  return { agentUserId, pvc: false, secret: false, configMap: false };
}

/** planReconcile 의 사유 중 「클러스터에서 생긴 변화」 둘 — 클러스터 다시 보기(WP-1501)가 이것으로 조정을 깨울지 정한다. */
export const REASON_NO_POD = 'no pod';
export const REASON_POD_FINISHED = 'pod finished';
/** Pod 가 디스크 예산 부족으로 Pending(노드 고정 여부 무관) — 예약 없이 다시 띄우는 안전장치(WP-2359·WP-3002). */
export const REASON_DISK_BUDGET = 'out of disk budget';
/** 노드에 고정된 Pod 의 노드가 클러스터에서 사라져 영영 Pending — 고정을 풀고 다시 띄운다(WP-3012). */
export const REASON_WORK_NODE_LOST = 'pinned work node lost';
/**
 * Pod 가 Ready 인데 Works 접속이 한참 없어 자동으로 다시 띄운다(WP-3034). planReconcile 이 내는 사유가 아니라 reconcileOnce 가
 * ConnectionWatch 판정으로 keep 을 recreate 로 바꿀 때 붙인다 — 그래서 클러스터 다시 보기(clusterNeedsReconcile)가 이 사유로 조정을 깨우지 않는다.
 */
export const REASON_CONNECTION_LOST = 'no works connection';
/** generation 이 같아 그대로 두는 keep 의 사유 — 접속 감시는 이때만 Pod 를 다시 띄운다(WP-3034). */
export const REASON_GENERATION_MATCHES = 'generation matches';

/**
 * 고정 노드 사라짐 판정의 유예(ms, WP-3012) — PodScheduled=False 가 이 시간 이상 이어져야 사라진 것으로 센다.
 * 노드를 지웠다 같은 이름으로 다시 등록하거나 점검으로 잠시 빠지는 경우 곧 돌아오므로 바로 풀면 작업 폴더를 버린다.
 * 사유 목록이 빈 변형처럼 증거가 약한 문구도 이 유예로 한 번 더 거른다.
 */
export const WORK_NODE_LOST_GRACE_MS = 300_000;

export type ActionKind = 'create' | 'recreate' | 'keep' | 'delete' | 'reportStopped';

export interface Action {
  kind: ActionKind;
  agentUserId: number;
  reason: string;
}

/**
 * Pod 가 끝나 버렸는지(WP-1501) — phase 가 Succeeded·Failed. AI Pod 는 Deployment 없는 맨 Pod 라 끝나면 아무도 다시 띄우지 않는다
 * (노드 재시작 뒤 Completed·Error 로 남는 경우). phase 만 본다 — restartPolicy Always 라 컨테이너가 terminated·CrashLoopBackOff 인 것은
 * kubelet 이 다시 띄우는 중이라 runner 가 지우면 서로 다툰다. Unknown(노드와 연락 끊김)도 끝난 것으로 보지 않는다 —
 * hostPath 작업 디스크면 같은 노드에 고정되어 다시 만들어도 낫지 않는다.
 */
export function podFinished(pod: V1Pod): boolean {
  const phase = pod.status?.phase;
  return phase === 'Succeeded' || phase === 'Failed';
}

/** Pod 의 PodScheduled 조건 — 스케줄 결과(디스크 예산 부족·노드 사라짐 판정과 조건 시각)를 읽는 곳이 함께 쓴다. */
export function podScheduledCondition(pod: V1Pod) {
  return pod.status?.conditions?.find((c) => c.type === 'PodScheduled');
}

/** 조건 시각 값(Date 또는 문자열)을 Date 로 — 없거나 읽을 수 없으면 undefined. 조건 시각을 읽는 곳이 같은 방식으로 거르게 한다. */
function validTime(t: Date | string | undefined): Date | undefined {
  if (!t) return undefined;
  const d = new Date(t);
  return Number.isNaN(d.getTime()) ? undefined : d;
}

/**
 * 디스크 예산 때문에 배치 못 된 Pod 인지(WP-2359) — PodScheduled 조건이 False 이고 스케줄러 message 에 Insufficient ephemeral-storage 가 있을 때.
 * cpu·memory 부족·Pod 수 상한(Too many pods) 등 다른 사유가 함께 있으면 디스크 예약을 빼도 낫지 않으므로 false.
 */
export function podDiskUnschedulable(pod: V1Pod): boolean {
  const c = podScheduledCondition(pod);
  if (c?.status !== 'False') return false;
  const message = c.message ?? '';
  // Pod 수 상한(Too many pods)도 함께 걸렸으면 디스크 예약을 빼도 낫지 않는다 — 지우지 않고, 관찰 보고도 「디스크 예산 초과」로 잘못 말하지 않게
  if (message.includes('Too many pods')) return false;
  // 「Insufficient <자원>」 사유를 모두 모은다 — 디스크만 모자랄 때만 참(cpu 도 모자라면 예약을 빼도 계속 Pending 이고 보고 문구도 틀린다).
  // 사유가 목록 끝이면 스케줄러가 「… ephemeral-storage. preemption: …」처럼 마침표를 바로 붙이므로 끝의 「.」·「,」를 뗀다
  // (nvidia.com/gpu 처럼 이름 안의 점은 그대로 둔다)
  const lacking = [...message.matchAll(/Insufficient ([A-Za-z0-9./-]+)/g)].map((m) => m[1].replace(/[.,]+$/, ''));
  return lacking.length > 0 && lacking.every((r) => r === EPHEMERAL_STORAGE);
}

/** 고정되지 않은 Pod 가 디스크 부족 Pending 이어도 이 시간(5분)이 지나기 전에는 예약을 빼지 않는다 — 다른 Pod 가 곧 끝나 자리가 날 수 있어서. */
export const UNPINNED_DISK_SKIP_AFTER_MS = 300_000;

/**
 * 디스크 부족 Pending 이 시작된 시각 — PodScheduled 조건의 lastTransitionTime, 없거나 잘못된 값이면 creationTimestamp, 그것도 없으면 undefined.
 * (undefined 면 얼마나 기다렸는지 몰라 비고정 Pod 는 예약을 건너뛰지 않는다.)
 */
// PodScheduled 의 lastTransitionTime 은 어떤 사유든 처음 못 뜨게 된 때라 cpu 등으로 Pending 이던 시간도 5분에 든다 — 받아들인다(AI 가 뜨는 쪽으로 기운다)
function diskUnschedulableSince(pod: V1Pod): Date | undefined {
  const c = pod.status?.conditions?.find((x) => x.type === 'PodScheduled');
  for (const raw of [c?.lastTransitionTime, pod.metadata?.creationTimestamp]) {
    if (raw === undefined || raw === null) continue;
    const t = new Date(raw);
    if (!Number.isNaN(t.getTime())) return t;
  }
  return undefined;
}

/**
 * 고정 노드가 클러스터에서 사라졌음을 말하는 사유 조각 — NodeAffinity PreFilter 가 `matchFields metadata.name` 을 노드 집합으로 좁힌 뒤(k8s 1.24+)
 * 집합 밖 노드는 버전마다 다르게 보고된다: 1.32+ 는 `didn't satisfy plugin(s) [NodeAffinity]`, 1.30.0 은 `filtered out by the prefilter result`.
 * (`didn't match Pod's node affinity/selector`·`didn't match node selector` 는 일부러 넣지 않는다 — 살아 있는 고정 노드도 nodeSelector·라벨이
 * 바뀌면 그 사유를 내므로 사라짐의 증거가 아니다. 풀면 살아 있는 노드의 작업 폴더를 버린다.)
 */
const NODE_ABSENT_REASONS = ["didn't satisfy plugin(s) [NodeAffinity]", 'filtered out by the prefilter result'];

/**
 * 고정 노드가 사라져 배치 못 된 Pod 인지(WP-3012) — PodScheduled 조건이 False 이고 스케줄러 message 가 아래 중 하나일 때.
 * - `nodeinfo not found for node name "<노드>"` 이고 그 노드가 Pod 의 고정 노드(pinnedNode)일 때 (k8s 1.24–1.31 의 일부 변형: 스케줄 사이클이
 *   오류로 끝나 노드 목록이 없다). 다른 노드 이름이면 고정 노드가 사라졌다는 증거가 아니라 false.
 * - `0/N nodes are available:` 뒤 사유 중 「노드 없음」 사유({@link NODE_ABSENT_REASONS})의 개수 합이 N 과 같을 때 — 모든 노드가 PreFilter 집합 밖이라는 뜻.
 *   고정 노드가 살아 있으면 그 노드는 taint·cordon·자원 부족·셀렉터 불일치 같은 자기 사유를 내므로 합이 N 에 못 미친다.
 * 사유 목록은 `nodes are available:` 뒤에서 `preemption:` 앞까지를 `, ` 로 나눠 읽고 끝 마침표를 뗀다. 사유 앞의 숫자가 그 사유를 낸 노드 수다.
 * - 사유 목록이 비었을 때(k8s 1.28·1.29 후반 패치, 1.30.x 후반·1.31) — PreFilter 집합이 고정 노드 하나인데 그 노드가 스케줄러 목록에 없어 평가한 노드가 없다.
 *   고정 노드가 살아 있으면 그 노드를 평가해 자기 사유를 내므로 목록이 비지 않는다. 증거가 약한 문구라 유예({@link workNodeLost}) 뒤에만 쓰인다.
 * 풀지 못하는 형태(k8s ≤1.23 의 `didn't match Pod's node affinity/selector` 전부)는 false — Pod 는 전과 같이 Pending 으로 남는다.
 * 파싱하지 못하면 false(고정을 풀지 않는 쪽이 안전하다).
 */
export function podNodeLost(pod: V1Pod, pinnedNode: string): boolean {
  const c = podScheduledCondition(pod);
  if (c?.status !== 'False') return false;
  const message = c.message ?? '';
  // 문구 속 노드 이름(따옴표 있든 없든)이 고정 노드와 같을 때만 — 다른 노드의 nodeinfo 오류로 살아 있는 고정을 풀지 않게
  const info = /nodeinfo not found for node name "?([^"\s,]+)"?/.exec(message);
  if (info) return info[1] === pinnedNode;
  const head = /\b0\/(\d+) nodes are available:/.exec(message);
  if (!head) return false;
  const total = Number(head[1]);
  if (!(total > 0)) return false;
  const rest = message.slice(head.index + head[0].length);
  const end = rest.indexOf('preemption:');
  const reasons = (end < 0 ? rest : rest.slice(0, end))
    .split(', ')
    .map((r) => r.trim().replace(/\.+$/, '').trim())
    .filter((r) => r.length > 0);
  // 평가한 노드가 하나도 없다 — 고정 노드가 스케줄러 목록에 없다(1.28 후반~1.31 변형)
  if (reasons.length === 0) return true;
  let absent = 0;
  for (const r of reasons) {
    const m = /^(\d+)\s/.exec(r);
    if (m && NODE_ABSENT_REASONS.some((k) => r.includes(k))) absent += Number(m[1]);
  }
  return absent === total;
}

/** {@link stampNodeLost} 의 메모리 기록 한 칸 — 노드 없음 문구를 처음 본 때와 그때의 Pod(generation·고정 노드). */
export interface NodeLostSeen {
  since: Date;
  generation: number | null;
  node: string;
}

/**
 * 노드 없음 문구를 처음 본 시각을 기록하고 Pod 에 nodeLostSince 로 싣는다(WP-3012) — 유예는 이 시각부터 센다.
 * 문구가 아니게 됐거나, 다른 Pod(generation·고정 노드가 다름)이거나, Pod 가 없어지면 기록을 지워 다음에 처음부터 센다.
 * runner 가 다시 뜨면 기록이 사라져 유예를 처음부터 다시 센다(풀지 않는 쪽으로 늦어질 뿐이다).
 */
export function stampNodeLost(actual: ActualAgent[], seen: Map<number, NodeLostSeen>, now: Date): void {
  const present = new Set<number>();
  for (const a of actual) {
    const pod = a.pod;
    if (!pod?.nodeLost || !pod.pinnedNode) continue;
    present.add(a.agentUserId);
    let entry = seen.get(a.agentUserId);
    if (!entry || entry.generation !== pod.generation || entry.node !== pod.pinnedNode) {
      entry = { since: now, generation: pod.generation, node: pod.pinnedNode };
      seen.set(a.agentUserId, entry);
    }
    pod.nodeLostSince = entry.since;
  }
  // 대개 기록이 비어 있다 — 지울 것이 있을 때만 훑는다(Map 은 돌며 지워도 된다)
  if (seen.size > present.size) for (const id of seen.keys()) if (!present.has(id)) seen.delete(id);
}

/**
 * 고정 노드가 사라졌다고 보고 고정을 풀어도 되는 Pod 인지(WP-3012) — 고정됐고({@link podNodeLost} 문구), runner 가 그 문구를 처음 본 때
 * ({@link stampNodeLost}) 부터 유예({@link WORK_NODE_LOST_GRACE_MS}) 이상 이어졌을 때. 처음 본 때가 없으면 아직 아님(풀지 않는 쪽).
 * planReconcile(recreate 사유)·recreate 분기(알림·떠난 기록 삭제)·ensureSecret(고정 풀기)가 이 한 함수로 판정해 셋이 어긋나지 않게 한다.
 */
export function workNodeLost(
  pod: NonNullable<ActualAgent['pod']>,
  now: Date,
): pod is NonNullable<ActualAgent['pod']> & { pinnedNode: string; nodeLostSince: Date } {
  if (!pod.pinnedNode || !pod.nodeLostSince) return false;
  return now.getTime() - pod.nodeLostSince.getTime() >= WORK_NODE_LOST_GRACE_MS;
}

/** Pod 의 컨테이너(init 포함) 중 하나라도 ephemeral-storage request 를 가졌는지 — 기능을 끈 뒤에도 옛 request 로 Pending 인 Pod 를 알아보는 데 쓴다. */
function podRequestsDisk(pod: V1Pod): boolean {
  const all = [...(pod.spec?.initContainers ?? []), ...(pod.spec?.containers ?? [])];
  return all.some((c) => c.resources?.requests?.[EPHEMERAL_STORAGE] !== undefined);
}

/**
 * 디스크 예약 없이 다시 띄울 Pod 인지(WP-2359 안전장치) — 디스크만 모자라 Pending 이고, 아직 예약 없이 띄운 Pod 가 아닐 때.
 * 노드 고정 여부와 무관하다(WP-3002) — 고정되지 않은 Pod 의 스케줄러 문구는 모든 노드의 사유를 나열하므로, `podDiskUnschedulable` 이
 * ephemeral-storage 말고 다른 Insufficient 가 하나라도 있으면 거짓으로 보아 보수적으로 판정한다. spread 는 ScheduleAnyway 라 예약을 빼도
 * 퍼뜨리기는 그대로다. 오토스케일러가 있으면 예약 부족 Pending 이 노드 추가 신호일 수 있으나, AI 가 무한히 못 뜨는 쪽이 더 나빠 같은 선택을 한다.
 * 기능이 켜져 있거나, 꺼졌어도 Pod 가 request 를 가진 때만(켜 두었던 때 만든 Pod 가 끈 뒤에도 Pending 에 남지 않게).
 * 단 고정되지 않은 Pod 는 디스크 부족 Pending 이 {@link UNPINNED_DISK_SKIP_AFTER_MS}(5분) 이상 이어졌을 때만 참이다(일시적 부족이면 곧 배치되므로).
 * 시작 시각을 모르면(diskUnschedulableSince 없음) 건너뛰지 않는다. 고정 Pod 는 기다려도 다른 노드로 못 가므로 바로 참.
 * planReconcile 과 reconciler 가 이 한 함수로 판정해 둘이 어긋나지 않게 한다.
 */
export function needsDiskSkip(pod: NonNullable<ActualAgent['pod']>, diskRequestEnabled: boolean, now: Date): boolean {
  if (pod.diskUnschedulable !== true || pod.diskRequestSkipped || !(diskRequestEnabled || pod.diskRequested === true)) return false;
  if (pod.pinnedNode) return true;
  return pod.diskUnschedulableSince !== undefined && now.getTime() - pod.diskUnschedulableSince.getTime() >= UNPINNED_DISK_SKIP_AFTER_MS;
}

/**
 * hostPath 방식으로 노드에 고정한 Pod 의 노드 — nodeAffinity 필수 조건의 matchFields(metadata.name) 중 **`In`(고정)** 첫 값.
 * `NotIn`(친화 제한 excludeNode — WP-3015 리뷰 2·6) 은 고정이 아니므로 제외한다: 제한 값을 고정으로 읽으면
 * 「다른 노드에 앉은 것 확인 후 제한 해제」(WP-3015 리뷰 1)가 고정과 같다고 보아 영영 풀리지 않는다.
 * 없으면 undefined.
 */
export function pinnedNodeOf(pod: V1Pod): string | undefined {
  const terms = pod.spec?.affinity?.nodeAffinity?.requiredDuringSchedulingIgnoredDuringExecution?.nodeSelectorTerms ?? [];
  for (const t of terms) {
    const f = t.matchFields?.find((m) => m.key === 'metadata.name' && m.operator === 'In');
    if (f?.values?.[0]) return f.values[0];
  }
  return undefined;
}

/** Running 이고 Ready 조건이 True 면 그 조건이 True 가 된 시각 — 아니면 undefined. */
function readySince(pod: V1Pod): Date | undefined {
  if (pod.status?.phase !== 'Running') return undefined;
  const ready = pod.status.conditions?.find((c) => c.type === 'Ready');
  return ready?.status === 'True' ? validTime(ready.lastTransitionTime) : undefined;
}

/** runner 라벨과 AI id 라벨이 모두 있는 리소스의 AI id — 아니면 null(만지지 않는다). */
function managedAgentId(o: KubernetesObject): number | null {
  const labels = o.metadata?.labels ?? {};
  if (labels[MANAGED_BY_KEY] !== MANAGED_BY_VALUE) return null;
  const id = labels[AGENT_LABEL];
  return id && /^\d+$/.test(id) ? Number(id) : null;
}

/**
 * 이 위치(locationId)의 리소스만 남긴다. 한 네임스페이스에 runner 가 둘(위치 둘)이면 managed-by 라벨만으로는 서로의 리소스를
 * 지우게 되므로, `genia.works/location` 이 내 위치인 것만 「내 것」으로 본다. 남의 위치 리소스와 이름이 겹치면
 * 만들기 전 이름 검사(findForeign)가 FAILED 로 알린다.
 */
export function ownedByLocation(res: ManagedResources, locationId: number): ManagedResources {
  const mine = <T extends KubernetesObject>(list: T[]) =>
    list.filter((o) => o.metadata?.labels?.[LOCATION_LABEL] === String(locationId));
  return { pods: mine(res.pods), pvcs: mine(res.pvcs), secrets: mine(res.secrets), configMaps: mine(res.configMaps) };
}

/**
 * 나열한 리소스를 AI 별로 묶는다. listManaged 가 이미 라벨로 골라 오지만 여기서 한 번 더 거른다 —
 * 라벨 없는 리소스(손으로 만든 시험 Pod 등)가 지울 대상에 섞이지 않게.
 */
export function collectActual(res: ManagedResources): ActualAgent[] {
  const byId = new Map<number, ActualAgent>();
  const entry = (id: number) => {
    let a = byId.get(id);
    if (!a) {
      a = emptyActual(id);
      byId.set(id, a);
    }
    return a;
  };
  for (const p of res.pods) {
    const id = managedAgentId(p);
    if (id === null) continue;
    const pod = p as V1Pod;
    // 디스크 부족 Pending 판정 — 두 칸이 같은 값을 쓰도록 한 번만 계산한다
    const diskUnschedulable = podDiskUnschedulable(pod);
    const finished = podFinished(pod);
    const pinnedNode = pinnedNodeOf(pod);
    entry(id).pod = {
      generation: podGeneration(p),
      deleting: Boolean(p.metadata?.deletionTimestamp),
      claudeVersion: p.metadata?.annotations?.[ANN_CLAUDE_VERSION],
      loginVersion: p.metadata?.annotations?.[ANN_LOGIN_VERSION],
      reposVersion: p.metadata?.annotations?.[ANN_REPOS_VERSION],
      serviceAccount: p.metadata?.annotations?.[ANN_SERVICE_ACCOUNT],
      nodeName: pod.spec?.nodeName || undefined,
      finished,
      finishReason: finished ? podFinishReason(pod) : undefined,
      diskEvicted: finished && isDiskEviction(pod) ? true : undefined,
      readySince: readySince(pod),
      pinnedNode,
      diskUnschedulable,
      diskUnschedulableSince: diskUnschedulable ? diskUnschedulableSince(pod) : undefined,
      nodeLost: (pinnedNode !== undefined && podNodeLost(pod, pinnedNode)) || undefined,
      diskRequestSkipped: p.metadata?.annotations?.[ANN_DISK_REQUEST] === DISK_REQUEST_SKIPPED,
      diskRequested: podRequestsDisk(pod),
    };
  }
  // [목록, 있음 칸, 지우는 중 칸] — 한 번 돌며 둘 다 채운다(ConfigMap 은 지우는 중을 따로 보지 않는다)
  const table = [
    [res.pvcs, 'pvc', 'pvcDeleting'],
    [res.secrets, 'secret', 'secretDeleting'],
    [res.configMaps, 'configMap', undefined],
  ] as const;
  for (const [list, field, deletingField] of table) {
    for (const o of list as KubernetesObject[]) {
      const id = managedAgentId(o);
      if (id === null) continue;
      const a = entry(id);
      a[field] = true;
      if (field === 'secret') a.workNode = o.metadata?.annotations?.[ANN_WORK_NODE] || undefined;
      if (deletingField && o.metadata?.deletionTimestamp) a[deletingField] = true;
    }
  }
  return [...byId.values()].sort((a, b) => a.agentUserId - b.agentUserId);
}

/**
 * AI 마다 할 일. 규칙(계획 Task 3 · runner API 계약):
 * - desired 에 있고 Pod 없음 → create(applyNow 무관 — 새 AI 는 바로 띄운다)
 * - Pod 가 지우는 중 → keep(사라지면 다음 회차에 create)
 * - Pod 가 끝남(Succeeded·Failed) → recreate(generation·applyNow 무관 — 끝난 Pod 는 하던 일이 없고, 두면 영영 다시 뜨지 않는다)
 * - 노드에 고정된 Pod 가 그 노드가 사라져 Pending → recreate(WP-3012, {@link podNodeLost}). generation·applyNow 무관 — 못 뜨는 Pod 라 하던 일이 없다.
 *   고정을 푸는 일은 reconciler 몫이고 여기서는 다시 만들 사유만 낸다.
 *   판정은 {@link workNodeLost} — 문구가 5분(opts.now 기준) 이상 이어졌을 때만(노드 재등록·점검으로 곧 돌아오는 경우를 거른다)
 * - Pod 가 디스크만 모자라 Pending(노드 고정 여부 무관, 예약 없이 띄운 Pod 는 제외) → recreate(WP-2359). 판정은 {@link needsDiskSkip} —
 *   기능이 켜졌거나(opts.diskRequestEnabled), 꺼졌어도 Pod 가 request 를 가졌을 때만. 이 규칙은 generation 검사보다 앞이라 applyNow=false 로 기다리던
 *   새 generation 도 이때 함께 반영된다(Pod 가 Pending 이라 하던 일이 없어 해롭지 않다)
 * - generation 같음 → keep / 다르고 applyNow → recreate / applyNow=false → keep(하던 일을 마치게)
 * - desired 에 없고 Pod 가 있음 → delete(Pod·PVC·Secret, ConfigMap 은 남김 — 끝난 Pod 도 같다)
 * - desired 에 없고 Pod 는 없는데 리소스가 남음 → reportStopped(STOPPED 가 받아들여지면 ConfigMap 을 지움)
 */
export function planReconcile(
  desired: RunnerDesiredAgent[],
  actual: ActualAgent[],
  opts: { diskRequestEnabled?: boolean; now?: Date } = {},
): Action[] {
  // 비고정 Pod 의 Pending 5분 판정 기준 시각 — 조정·ClusterCheck 가 같은 시계(this.now())를 넘기게 해 테스트에서 시간을 속일 수 있다
  const now = opts.now ?? new Date();
  const actualById = new Map(actual.map((a) => [a.agentUserId, a]));
  const desiredIds = new Set(desired.map((d) => d.agentUserId));
  const actions: Action[] = [];

  for (const d of desired) {
    const id = d.agentUserId;
    const pod = actualById.get(id)?.pod;
    if (!pod) {
      actions.push({ kind: 'create', agentUserId: id, reason: REASON_NO_POD });
    } else if (pod.deleting) {
      actions.push({ kind: 'keep', agentUserId: id, reason: 'pod terminating' });
    } else if (pod.finished) {
      actions.push({ kind: 'recreate', agentUserId: id, reason: REASON_POD_FINISHED });
    } else if (workNodeLost(pod, now)) {
      // 고정 노드가 사라져(유예 지남) 영영 못 뜬다 — 고정을 풀고 다시 띄운다(generation·applyNow 무관). 고정이 없는 Pod 는 설정 오류라 건드리지 않는다
      actions.push({ kind: 'recreate', agentUserId: id, reason: REASON_WORK_NODE_LOST });
    } else if (needsDiskSkip(pod, opts.diskRequestEnabled === true, now)) {
      // 디스크 예산이 모자라 못 뜬다(비고정은 5분 이상 이어질 때) — 디스크 예약 없이 다시 띄운다(generation·applyNow 무관, 한 번만)
      actions.push({ kind: 'recreate', agentUserId: id, reason: REASON_DISK_BUDGET });
    } else if (pod.generation === d.generation) {
      actions.push({ kind: 'keep', agentUserId: id, reason: REASON_GENERATION_MATCHES });
    } else if (d.applyNow) {
      actions.push({ kind: 'recreate', agentUserId: id, reason: `generation ${pod.generation} → ${d.generation}` });
    } else {
      actions.push({ kind: 'keep', agentUserId: id, reason: `generation ${pod.generation} → ${d.generation} waits (applyNow=false)` });
    }
  }

  for (const a of actual) {
    if (desiredIds.has(a.agentUserId)) continue;
    if (a.pod) {
      actions.push({ kind: 'delete', agentUserId: a.agentUserId, reason: 'not in desired' });
    } else if (a.pvc || a.secret || a.configMap) {
      actions.push({ kind: 'reportStopped', agentUserId: a.agentUserId, reason: 'pod gone, STOPPED not yet reported' });
    }
  }
  return actions;
}

/** 이미지가 있고 허용 접두어 안인지 — 에이전트 Pod 와 모델 목록 받기 Pod 가 같은 규칙을 쓴다. */
export function isAllowedImage(image: string | undefined, allowedPrefixes: string[]): boolean {
  if (!image) return false;
  return allowedPrefixes.some((p) => image.startsWith(p));
}

/** 템플릿 이미지·sidecar 이미지가 허용 접두어 안인지. 밖이면 사유, 안이면 null. */
export function checkImages(agent: RunnerDesiredAgent, allowedPrefixes: string[]): string | null {
  const images = [agent.image, ...(agent.sidecars ?? []).map((s) => s.image)];
  const bad = images.filter((img) => !isAllowedImage(img, allowedPrefixes));
  if (bad.length === 0) return null;
  return `허용되지 않은 이미지라 띄우지 않습니다: ${bad.join(', ')}`;
}
