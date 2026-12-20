// 노드 디스크 사용량 측정 출력 해석·압박 신호 수집 순수 함수(WP-2361).
// 클러스터·exec 호출은 reconciler 쪽이 맡고, 여기서는 문자열·Pod 객체만 다룬다.
import type { V1Pod } from '@kubernetes/client-node';
import { AGENT_LABEL } from './manifest.js';

/** df 측정 결과 — 사용률(%)과 남은·전체 바이트. */
export interface DfResult {
  usedPercent: number;
  availableBytes: number;
  sizeBytes: number;
}

/**
 * `df -kP <path>` 출력의 둘째 줄을 읽는다. 사용률은 df 의 Capacity 와 같은 셈(Used/(Used+Available) 올림 — df 는 사용률을 올려 적는다)으로 직접 구한다.
 * 반올림하면 74.4% 가 74 로 내려가 df 가 보이는 75% 와 어긋나고 기준(75)을 넘지 않은 것으로 읽힌다.
 * 형식이 다르면 null.
 */
export function parseDf(stdout: string): DfResult | null {
  const line = stdout.split('\n')[1];
  if (!line) return null;
  const cols = line.trim().split(/\s+/);
  if (cols.length < 4) return null;
  const [size, used, avail] = cols.slice(1, 4).map((c) => (/^\d+$/.test(c) ? Number(c) : NaN));
  if ([size, used, avail].some(Number.isNaN) || used + avail <= 0) return null;
  return {
    usedPercent: Math.ceil((used / (used + avail)) * 100),
    availableBytes: avail * 1024,
    sizeBytes: size * 1024,
  };
}

/** `du -sk <path>` 출력의 첫 칸(KB)을 바이트로. 읽지 못하면 null. */
export function parseDuKb(stdout: string): number | null {
  const first = stdout.trim().split(/\s+/)[0];
  return first && /^\d+$/.test(first) ? Number(first) * 1024 : null;
}

/** 디스크를 재 볼 곳 — exec 할 컨테이너와 그 안의 경로. */
export interface ProbeTarget {
  container: string;
  path: string;
}

/**
 * 디스크를 재 볼 곳들 — 그 Pod 의 실제 작업 볼륨(`work`)으로 고른다. 전역 설정(workDiskType)이 아니라 Pod 를 보는 까닭은 설정이 hostPath 여도
 * pvc 로 설치된 AI 를 pvc 로 이어 가기 때문이다(manifest 의 workDisk) — 그 Pod 의 /work 를 재면 노드가 아니라 PVC 사용률이 나온다.
 * - dind 저장소(/dind-storage — 노드의 EmptyDir, kubelet 루트 디스크)가 마운트된 첫 컨테이너(실제로는 dind-gc — agent 에는 그 마운트가 없다)는
 *   작업 볼륨과 상관없이 늘 잰다.
 * - work 가 hostPath 면 agent 컨테이너의 작업 폴더(/work — 노드 디스크)도 앞에 더한다. /work 와 kubelet 루트가 다른 디스크면 /work 만 재서는
 *   dind 저장소 쪽이 차도 OK 로 보고되기 때문이다(리뷰 후속) — measureNodes 가 경로별로 재고 가장 찬 쪽을 그 노드의 값으로 삼는다.
 * 측정할 곳이 없으면 빈 배열.
 */
export function probePaths(pod: V1Pod): ProbeTarget[] {
  const targets: ProbeTarget[] = [];
  if (pod.spec?.volumes?.some((v) => v.name === 'work' && v.hostPath)) targets.push({ container: 'agent', path: '/work' });
  const holder = pod.spec?.containers?.find((c) => c.volumeMounts?.some((m) => m.mountPath === '/dind-storage'));
  if (holder) targets.push({ container: holder.name, path: '/dind-storage' });
  return targets;
}

/** Pod 의 AI id 라벨(숫자) — 없거나 숫자가 아니면 null. */
export function labelAgentId(pod: V1Pod): number | null {
  const v = pod.metadata?.labels?.[AGENT_LABEL];
  return v && /^\d+$/.test(v) ? Number(v) : null;
}

/** 노드 이름 → 그 노드에서 측정에 쓸 수 있는 AI Pod(Running·지우는 중 아님, AI id 오름차순). nodeName 없는 Pod 는 뺀다. */
export function probePods(pods: V1Pod[]): Map<string, V1Pod[]> {
  const byNode = new Map<string, V1Pod[]>();
  for (const pod of pods) {
    const node = pod.spec?.nodeName;
    if (!node || pod.status?.phase !== 'Running' || pod.metadata?.deletionTimestamp) continue;
    const list = byNode.get(node) ?? [];
    list.push(pod);
    byNode.set(node, list);
  }
  for (const list of byNode.values()) {
    list.sort((a, b) => (labelAgentId(a) ?? Infinity) - (labelAgentId(b) ?? Infinity));
  }
  return byNode;
}

/** 디스크 압박 신호를 낸 AI 와 그 사유(Evicted·disk-pressure). */
export interface PressureAgent {
  agentUserId: number;
  reason: string;
}

/** 노드를 아직 모르는 Pending Pod 의 키. */
const NO_NODE_KEY = '(배치 전)';

/**
 * required nodeAffinity 의 metadata.name 고정 값(work-node 고정) — `In` 만 고정으로 본다.
 * `NotIn`(친화 제한 excludeNode) 은 고정이 아니므로 디스크 판정에도 섞지 않는다(WP-3015 리뷰 1)
 */
function pinnedNode(pod: V1Pod): string | undefined {
  const terms = pod.spec?.affinity?.nodeAffinity?.requiredDuringSchedulingIgnoredDuringExecution?.nodeSelectorTerms ?? [];
  for (const t of terms) {
    const f = t.matchFields?.find((x) => x.key === 'metadata.name' && x.operator === 'In');
    if (f?.values?.[0]) return f.values[0];
  }
  return undefined;
}

/** 관찰 보고 한 항목의 pressureAgents 상한 — API(RunnerNodeDisk @Size(max = 50))를 넘기면 /observed 전체가 400 이라 runner 가 미리 자른다. */
export const MAX_PRESSURE_AGENTS = 50;
/** 관찰 보고 nodeDisks 항목 수 상한 — API(RunnerObservedRequest @Size(max = 100))와 같다. */
export const MAX_NODE_DISKS = 100;

/**
 * 임시 저장소 때문에 쫓겨난 Pod 인지(Failed·Evicted·message 에 ephemeral-storage) — 압박 신호와, 조정이 그 Pod 를 지우기 전에
 * 남겨 두는 기록(reconciler 의 디스크 축출 기록)이 같은 판정을 쓰게 한 곳에 둔다.
 * 일부러 노드 디스크 압박 축출(kubelet 의 「The node was low on resource: ephemeral-storage …」)만 센다 — 판정을 넓히지 않는다.
 * Pod 자신의 상한 초과 축출(「Pod ephemeral local storage usage exceeds …」·「Container … exceeded its local ephemeral storage limit …」·
 * 「Usage of EmptyDir volume … exceeds the limit …」)은 이 문구가 없어 빠지는데, 그것은 노드가 아니라 그 Pod 의 상한 문제이고
 * dind 저장소(EmptyDir)는 dind-gc 가 정리하므로 노드 디스크 알림의 대상이 아니다.
 */
export function isDiskEviction(pod: V1Pod): boolean {
  const st = pod.status;
  return st?.phase === 'Failed' && st.reason === 'Evicted' && Boolean(st.message?.includes('ephemeral-storage'));
}

/**
 * du 를 돌리는 명령 — hostPath 의 /work 는 AI(uid 1001)가 못 읽는 하위 폴더가 있으면 du 가 합계를 내고도 1 로 끝나
 * capture 가 던진다(가장 많이 쓰는 AI 가 빠진다). 그래서 sh 로 감싸 오류 줄을 버리고 늘 0 으로 끝낸다.
 * 또 Pod 안에서 `timeout` 으로 limitSeconds 뒤 du 를 끝낸다 — capture 시간 초과는 웹소켓만 닫고 Pod 안의 du 는 남으므로, 꽉 찬 노드에서
 * 측정 간격마다 du 가 쌓여 디스크 IO 를 더 조이지 않게(timeout 이 없는 이미지면 그냥 du — 그때는 쌓일 수 있다).
 * path 는 probePaths 가 고른 고정 상수(/work·/dind-storage)라 사용자 입력이 셸에 들어가지 않는다.
 */
export function duCommand(path: string, limitSeconds: number): string[] {
  return ['sh', '-c', `T=; command -v timeout >/dev/null 2>&1 && T="timeout ${limitSeconds}"; $T du -sk ${path} 2>/dev/null; true`];
}

/**
 * 스케줄러의 못 뜸 문구가 「디스크 압박 말고는 막는 것이 없다」를 말하는지 — 문구는 클러스터의 모든 노드 사유를 나열한다
 * (예: `0/3 nodes are available: 1 Insufficient cpu, 1 node(s) had untolerated taint {node.kubernetes.io/disk-pressure: }, 1 node(s) didn't match Pod's node affinity/selector.`).
 * 그래서 disk-pressure 가 들어 있다는 것만으로는 이 Pod 가 디스크 때문에 못 뜨는지 모른다 — 다른 노드의 압박이거나, 고정된 노드는 CPU 가 모자랄 수 있다.
 * 노드 친화(affinity·selector) 불일치 줄은 「원래 갈 수 없는 노드」라 빼고, 남은 사유가 모두 disk-pressure 일 때만 참이다.
 * 고정된 Pod(work-node)는 친화가 맞는 노드가 하나뿐이라, 남은 사유가 곧 그 노드의 사유다. 뒤에 붙는 `preemption: …` 부분은 보지 않는다.
 */
export function blockedOnlyByDiskPressure(message: string | undefined): boolean {
  if (!message?.includes('disk-pressure')) return false;
  const body = message.split(/\bpreemption:/)[0]!;
  const colon = body.indexOf(':');
  if (colon < 0) return false;
  const reasons = body
    .slice(colon + 1)
    .split(/,\s*/)
    .map((s) => s.trim().replace(/\.$/, ''))
    .filter((s) => s.length > 0 && !/node affinity|node selector|nodeSelector/i.test(s));
  return reasons.length > 0 && reasons.every((s) => s.includes('disk-pressure'));
}

/**
 * 노드별 디스크 압박 신호 — ① 임시 저장소 때문에 쫓겨난 Pod(Failed·Evicted·message 에 ephemeral-storage)는 spec.nodeName 키,
 * ② disk-pressure 로 못 뜨는 Pending Pod(PodScheduled 조건 message)는 노드 고정 값(없으면 '(배치 전)') 키.
 * AI id 를 못 읽는 Pod 는 건너뛴다.
 */
export function pressureSignals(pods: V1Pod[]): Map<string, PressureAgent[]> {
  const out = new Map<string, PressureAgent[]>();
  // 노드 키의 목록을 없으면 만들어 덧붙인다
  const add = (node: string, a: PressureAgent) => {
    const list = out.get(node) ?? [];
    list.push(a);
    out.set(node, list);
  };
  for (const pod of pods) {
    const id = labelAgentId(pod);
    if (id === null) continue;
    const st = pod.status;
    if (isDiskEviction(pod)) {
      if (pod.spec?.nodeName) add(pod.spec.nodeName, { agentUserId: id, reason: 'Evicted' });
    } else if (st?.phase === 'Pending' && st.conditions?.some((c) => c.type === 'PodScheduled' && blockedOnlyByDiskPressure(c.message))) {
      add(pinnedNode(pod) ?? NO_NODE_KEY, { agentUserId: id, reason: 'disk-pressure' });
    }
  }
  return out;
}

export type NodeDiskState = 'OK' | 'OVER' | 'PRESSURE';

/** 한 노드의 관찰 결과 — 사용률·상태·용량 큰 AI·압박 신호 AI. */
export interface ObservedNodeDisk {
  node: string;
  state: NodeDiskState;
  usedPercent: number | null;
  availableBytes: number | null;
  thresholdPercent: number;
  topAgents: { agentUserId: number; bytes: number }[];
  pressureAgents: PressureAgent[];
}

/** 디스크를 많이 쓰는 AI 상위 n(기본 3)명 — bytes 내림차순. */
export function topAgents(sizes: { agentUserId: number; bytes: number }[], n = 3): { agentUserId: number; bytes: number }[] {
  return [...sizes].sort((a, b) => b.bytes - a.bytes).slice(0, n);
}
