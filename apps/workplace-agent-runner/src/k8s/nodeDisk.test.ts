// 노드 디스크 측정 출력·압박 신호 해석 순수 함수 테스트(WP-2361).
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import type { V1Pod } from '@kubernetes/client-node';
import { blockedOnlyByDiskPressure, duCommand, parseDf, parseDuKb, pressureSignals, probePaths, probePods, topAgents } from './nodeDisk.js';

const HEADER = 'Filesystem 1024-blocks Used Available Capacity Mounted on\n';

/** 테스트용 Pod — AI id 라벨·노드·phase 를 고른다. */
function pod(id: number, o: { node?: string; phase?: string; deleting?: boolean; dind?: boolean; work?: 'hostPath' | 'pvc' } = {}): V1Pod {
  return {
    metadata: {
      name: `agent-${id}`,
      labels: { 'genia.works/agent': String(id) },
      ...(o.deleting ? { deletionTimestamp: new Date() } : {}),
    },
    spec: {
      ...(o.node ? { nodeName: o.node } : {}),
      containers: [
        { name: 'agent', volumeMounts: [] },
        { name: 'dind-gc', volumeMounts: o.dind ? [{ name: 'dind-storage', mountPath: '/dind-storage' }] : [] },
      ],
      // 작업 볼륨 — 실제 Pod 처럼 hostPath 면 노드 폴더, pvc 면 PVC(probePaths 가 이것으로 잴 곳을 고른다)
      ...(o.work
        ? { volumes: [o.work === 'hostPath' ? { name: 'work', hostPath: { path: `/var/lib/genia-agents/agent-${id}` } } : { name: 'work', persistentVolumeClaim: { claimName: `agent-${id}` } }] }
        : {}),
    },
    status: { phase: o.phase ?? 'Running' },
  };
}
const idOf = (p: V1Pod) => Number(p.metadata?.labels?.['genia.works/agent']);

describe('parseDf', () => {
  it('roundsUpLikeDf', () => {
    // df 는 사용률을 올려 적는다 — 74.4% 는 75% 로(반올림이면 기준 75 를 넘지 않은 것으로 읽힌다)
    expect(parseDf(HEADER + '/dev/sda1 100000 74400 25600 75% /work\n')?.usedPercent).toBe(75);
  });
  it('parsesSecondLine', () => {
    expect(parseDf(HEADER + '/dev/sda1 100000 85000 15000 85% /work\n')).toEqual({
      usedPercent: 85,
      availableBytes: 15000 * 1024,
      sizeBytes: 100000 * 1024,
    });
  });
  it('returnsNullOnBadInput', () => {
    expect(parseDf('')).toBeNull();
    expect(parseDf(HEADER)).toBeNull();
    expect(parseDf(HEADER + '/dev/sda1 x y z 1% /work')).toBeNull();
  });
});

describe('parseDuKb', () => {
  it('convertsKbToBytes', () => expect(parseDuKb('63963136\t/work\n')).toBe(63963136 * 1024));
  it('returnsNullOnEmpty', () => expect(parseDuKb('')).toBeNull());
});

describe('probePaths', () => {
  // hostPath 는 /work(작업 디스크)와 dind 저장소(kubelet 루트 디스크)를 둘 다 잰다 — 두 디스크가 다르면 어느 쪽이 차도 잡히게(리뷰 후속)
  it('hostPathMeasuresWorkAndDindStorage', () =>
    expect(probePaths(pod(1, { work: 'hostPath', dind: true }))).toEqual([
      { container: 'agent', path: '/work' },
      { container: 'dind-gc', path: '/dind-storage' },
    ]));
  it('hostPathWithoutDindMount', () => expect(probePaths(pod(1, { work: 'hostPath' }))).toEqual([{ container: 'agent', path: '/work' }]));
  it('pvcWithDindGcMount', () => expect(probePaths(pod(1, { work: 'pvc', dind: true }))).toEqual([{ container: 'dind-gc', path: '/dind-storage' }]));
  it('pvcWithoutMount', () => expect(probePaths(pod(1, { work: 'pvc' }))).toEqual([]));
  // 설정은 hostPath 여도 pvc 로 설치된 AI 는 Pod 의 work 볼륨이 PVC 다 — 그 /work 를 재면 PVC 사용률이 나오므로 dind 저장소(노드)만 잰다
  it('pvcPodRegardlessOfGlobalSetting', () => expect(probePaths(pod(1, { work: 'pvc', dind: true }))).toEqual([{ container: 'dind-gc', path: '/dind-storage' }]));
});

describe('probePods', () => {
  it('groupsRunningByNodeSortedById', () => {
    const m = probePods([
      pod(3, { node: 'n1' }),
      pod(1, { node: 'n1' }),
      pod(2, { node: 'n1', phase: 'Pending' }),
      pod(4, { node: 'n1', deleting: true }),
      pod(5),
      pod(6, { node: 'n2' }),
    ]);
    expect([...m.keys()]).toEqual(['n1', 'n2']);
    expect(m.get('n1')!.map(idOf)).toEqual([1, 3]);
  });
});

describe('pressureSignals', () => {
  const evicted = (id: number, message: string): V1Pod => ({
    ...pod(id, { node: 'n1', phase: 'Failed' }),
    status: { phase: 'Failed', reason: 'Evicted', message },
  });
  const pending = (id: number, node?: string): V1Pod => ({
    ...pod(id, { phase: 'Pending' }),
    spec: {
      containers: [],
      ...(node
        ? {
            affinity: {
              nodeAffinity: {
                requiredDuringSchedulingIgnoredDuringExecution: {
                  nodeSelectorTerms: [{ matchFields: [{ key: 'metadata.name', operator: 'In', values: [node] }] }],
                },
              },
            },
          }
        : {}),
    },
    status: {
      phase: 'Pending',
      conditions: [{ type: 'PodScheduled', status: 'False', message: '0/3 nodes: 1 node(s) had untolerated taint {node.kubernetes.io/disk-pressure: }' }],
    },
  });

  it('evictedNodeLowOnEphemeralStorage', () => {
    // kubelet 의 노드 디스크 압박 축출 문구
    const m = pressureSignals([
      evicted(1, 'The node was low on resource: ephemeral-storage. Threshold quantity: 10Gi, available: 4Gi. Container agent was using 30Gi, request is 0, has larger consumption of ephemeral-storage. '),
    ]);
    expect(m.get('n1')).toEqual([{ agentUserId: 1, reason: 'Evicted' }]);
  });
  it('ignoresPodOwnLimitEvictions', () => {
    // Pod·컨테이너·EmptyDir 자신의 상한 초과 축출은 노드 디스크 문제가 아니다(dind 저장소는 dind-gc 가 정리)
    const m = pressureSignals([
      evicted(1, 'Pod ephemeral local storage usage exceeds the total limit of containers 10Gi. '),
      evicted(2, 'Container agent exceeded its local ephemeral storage limit "10Gi". '),
      evicted(3, 'Usage of EmptyDir volume "dind-storage" exceeds the limit "20Gi". '),
    ]);
    expect(m.size).toBe(0);
  });
  it('ignoresEvictedMemory', () => {
    expect(pressureSignals([evicted(1, 'The node was low on resource: memory.')]).size).toBe(0);
  });
  it('pendingDiskPressureWithAffinity', () => {
    expect(pressureSignals([pending(2, 'n9')]).get('n9')).toEqual([{ agentUserId: 2, reason: 'disk-pressure' }]);
  });
  it('pendingDiskPressureWithoutAffinity', () => {
    expect(pressureSignals([pending(2)]).get('(배치 전)')).toEqual([{ agentUserId: 2, reason: 'disk-pressure' }]);
  });
});

describe('blockedOnlyByDiskPressure', () => {
  const PRE = " preemption: 0/3 nodes are available: 3 Preemption is not helpful for scheduling.";
  it('pinnedNodeUnderDiskPressure', () =>
    expect(
      blockedOnlyByDiskPressure(
        "0/3 nodes are available: 1 node(s) had untolerated taint {node.kubernetes.io/disk-pressure: }, 2 node(s) didn't match Pod's node affinity/selector." + PRE,
      ),
    ).toBe(true));
  it('allNodesUnderDiskPressure', () =>
    expect(blockedOnlyByDiskPressure('0/2 nodes are available: 2 node(s) had untolerated taint {node.kubernetes.io/disk-pressure: }.')).toBe(true));
  it('pinnedNodeShortOfCpuWhileOtherNodeHasDiskPressure', () =>
    // 다른 노드(n2)의 압박이 문구에 섞여도 고정된 노드는 CPU 가 모자란 것이다 — 디스크 신호가 아니다
    expect(
      blockedOnlyByDiskPressure(
        "0/3 nodes are available: 1 Insufficient cpu, 1 node(s) had untolerated taint {node.kubernetes.io/disk-pressure: }, 1 node(s) didn't match Pod's node affinity/selector." + PRE,
      ),
    ).toBe(false));
  it('unpinnedPodWithOtherReasons', () =>
    expect(blockedOnlyByDiskPressure('0/3 nodes are available: 2 Insufficient memory, 1 node(s) had untolerated taint {node.kubernetes.io/disk-pressure: }.')).toBe(false));
  it('noDiskPressure', () => expect(blockedOnlyByDiskPressure('0/3 nodes are available: 3 Insufficient cpu.')).toBe(false));
  it('empty', () => expect(blockedOnlyByDiskPressure(undefined)).toBe(false));
});

describe('duCommand', () => {
  it('endsDuInsidePodWithTimeoutWhenAvailable', () => {
    // capture 시간 초과는 웹소켓만 닫는다 — Pod 안에서도 끝나야 측정마다 du 가 쌓이지 않는다
    const [sh, flag, script] = duCommand('/work', 55);
    expect([sh, flag]).toEqual(['sh', '-c']);
    expect(script).toContain('T="timeout 55"; $T du -sk /work');
    expect(script).toMatch(/; true$/);
  });
  it('runsUnderShAndPrintsKb', () => {
    // 실제 sh 로 돌려 du 합계 한 줄이 나오는지(timeout 이 있든 없든 같은 모양)
    // 작은 임시 폴더를 잰다 — 호스트 tmpdir 전체를 재면 폴더 크기에 따라 5초를 넘긴다(WP-3333).
    const dir = mkdtempSync(join(tmpdir(), 'du-'));
    try {
      writeFileSync(join(dir, 'f'), Buffer.alloc(8192, 1));
      const out = execFileSync('sh', ['-c', duCommand(dir, 55)[2]!], { encoding: 'utf8' });
      expect(parseDuKb(out)).toBeGreaterThan(0);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('topAgents', () => {
  it('picksLargestThree', () => {
    const sizes = [10, 50, 30, 20, 40].map((bytes, i) => ({ agentUserId: i + 1, bytes }));
    expect(topAgents(sizes)).toEqual([
      { agentUserId: 2, bytes: 50 },
      { agentUserId: 5, bytes: 40 },
      { agentUserId: 3, bytes: 30 },
    ]);
  });
});
