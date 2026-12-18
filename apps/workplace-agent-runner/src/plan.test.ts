// planReconcile·collectActual — desired 와 클러스터에 남은 runner 리소스를 맞춰 AI 마다 할 일을 고르는 규칙.
import { describe, expect, it } from 'vitest';
import type { V1ConfigMap, V1PersistentVolumeClaim, V1Pod, V1Secret } from '@kubernetes/client-node';
import { checkImages, collectActual, needsDiskSkip, planReconcile, podDiskUnschedulable, REASON_DISK_BUDGET, type ActualAgent } from './plan.js';
import { desiredAgent } from './testing/fixtures.js';

const MANAGED = { 'app.kubernetes.io/managed-by': 'genia-agent-runner' };

function actual(overrides: Partial<ActualAgent> & { agentUserId: number }): ActualAgent {
  return { pvc: true, secret: true, configMap: true, ...overrides };
}

describe('planReconcile', () => {
  it('createsMissingAgentRegardlessOfApplyNow', () => {
    const actions = planReconcile(
      [desiredAgent({ agentUserId: 1, applyNow: false }), desiredAgent({ agentUserId: 2, applyNow: true })],
      // 1 은 PVC·Secret 만 남아 있고(Pod 없음) 2 는 아무것도 없다
      [actual({ agentUserId: 1, configMap: false })],
    );
    expect(actions.map((a) => [a.agentUserId, a.kind])).toEqual([
      [1, 'create'],
      [2, 'create'],
    ]);
  });

  it('keepsPodWhenGenerationDiffersAndApplyNowFalse', () => {
    const actions = planReconcile(
      [desiredAgent({ agentUserId: 1, generation: 8, applyNow: false })],
      [actual({ agentUserId: 1, pod: { generation: 7, deleting: false } })],
    );
    expect(actions).toEqual([{ kind: 'keep', agentUserId: 1, reason: expect.stringContaining('applyNow') }]);
  });

  it('recreatesWhenGenerationDiffersAndApplyNowTrue', () => {
    const actions = planReconcile(
      [
        desiredAgent({ agentUserId: 1, generation: 8, applyNow: true }),
        desiredAgent({ agentUserId: 2, generation: 7, applyNow: true }),
        // 지우는 중인 Pod 는 사라질 때까지 기다린다(다음 회차에 create)
        desiredAgent({ agentUserId: 3, generation: 8, applyNow: true }),
      ],
      [
        actual({ agentUserId: 1, pod: { generation: 7, deleting: false } }),
        actual({ agentUserId: 2, pod: { generation: 7, deleting: false } }),
        actual({ agentUserId: 3, pod: { generation: 7, deleting: true } }),
      ],
    );
    expect(actions.map((a) => [a.agentUserId, a.kind])).toEqual([
      [1, 'recreate'],
      [2, 'keep'],
      [3, 'keep'],
    ]);
    expect(actions[2]?.reason).toContain('terminating');
  });

  it('deletesAgentsNotInDesiredKeepingConfigMapUntilStopped', () => {
    const actions = planReconcile(
      [],
      [
        // Pod 가 아직 있음 → delete(Pod·PVC·Secret), ConfigMap 은 남긴다
        actual({ agentUserId: 1, pod: { generation: 7, deleting: false } }),
        // Pod 는 사라지고 ConfigMap 만 남음 → STOPPED 를 보내고 ConfigMap 을 지운다
        actual({ agentUserId: 2, pvc: false, secret: false, configMap: true }),
        // Pod 는 사라졌는데 PVC 가 아직 지워지는 중 → 그래도 STOPPED 보고 단계
        actual({ agentUserId: 3, pvc: true, secret: false, configMap: true }),
      ],
    );
    expect(actions.map((a) => [a.agentUserId, a.kind])).toEqual([
      [1, 'delete'],
      [2, 'reportStopped'],
      [3, 'reportStopped'],
    ]);
  });

  it('recreatesFinishedPodRegardlessOfGenerationAndApplyNow', () => {
    // 노드 재시작 뒤 Completed·Error 로 남은 맨 Pod(WP-1501) — 아무도 다시 띄우지 않으므로 runner 가 갈아 끼운다
    const actions = planReconcile(
      [
        desiredAgent({ agentUserId: 1, generation: 7, applyNow: false }),
        desiredAgent({ agentUserId: 2, generation: 8, applyNow: false }),
        // 끝났지만 이미 지우는 중이면 사라질 때까지 기다린다(다음 회차에 create)
        desiredAgent({ agentUserId: 3, generation: 7, applyNow: true }),
      ],
      [
        actual({ agentUserId: 1, pod: { generation: 7, deleting: false, finished: true } }),
        actual({ agentUserId: 2, pod: { generation: 7, deleting: false, finished: true } }),
        actual({ agentUserId: 3, pod: { generation: 7, deleting: true, finished: true } }),
      ],
    );
    expect(actions.map((a) => [a.agentUserId, a.kind, a.reason])).toEqual([
      [1, 'recreate', 'pod finished'],
      [2, 'recreate', 'pod finished'],
      [3, 'keep', 'pod terminating'],
    ]);
  });

  it('deletesFinishedPodNotInDesired', () => {
    // 끈 AI 의 끝난 Pod 는 다시 만들지 않고 여느 때처럼 지운다(Pod·PVC·Secret)
    const actions = planReconcile([], [actual({ agentUserId: 1, pod: { generation: 7, deleting: false, finished: true } })]);
    expect(actions.map((a) => [a.agentUserId, a.kind])).toEqual([[1, 'delete']]);
  });

  it('marksOnlySucceededOrFailedPodAsFinished', () => {
    const pod = (id: number, phase: string | undefined): V1Pod => ({
      metadata: { name: `agent-${id}`, labels: { ...MANAGED, 'genia.works/agent': String(id), 'genia.works/generation': '7' } },
      status: phase ? { phase } : undefined,
    });
    const found = collectActual({
      // Running·Pending·Unknown(노드와 연락 끊김)·상태 없음은 끝난 것이 아니다
      pods: [pod(1, 'Succeeded'), pod(2, 'Failed'), pod(3, 'Running'), pod(4, 'Pending'), pod(5, 'Unknown'), pod(6, undefined)],
      pvcs: [],
      secrets: [],
      configMaps: [],
    });
    expect(found.map((a) => [a.agentUserId, a.pod?.finished])).toEqual([
      [1, true],
      [2, true],
      [3, false],
      [4, false],
      [5, false],
      [6, false],
    ]);
  });

  it('ignoresResourcesWithoutRunnerLabel', () => {
    const pods: V1Pod[] = [
      { metadata: { name: 'agent-1', labels: { ...MANAGED, 'genia.works/agent': '1', 'genia.works/generation': '7' } } },
      // 손으로 만든 시험 Pod — runner 라벨이 없다
      { metadata: { name: 'agent-pod-test', labels: { 'genia.works/agent': '9' } } },
      // 다른 관리자가 만든 Pod
      { metadata: { name: 'agent-8', labels: { 'app.kubernetes.io/managed-by': 'helm', 'genia.works/agent': '8' } } },
    ];
    const pvcs: V1PersistentVolumeClaim[] = [{ metadata: { name: 'agent-9-work', labels: { 'genia.works/agent': '9' } } }];
    const secrets: V1Secret[] = [{ metadata: { name: 'agent-8', labels: { 'genia.works/agent': '8' } } }];
    const configMaps: V1ConfigMap[] = [{ metadata: { name: 'agent-8', labels: { 'genia.works/agent': '8' } } }];

    const found = collectActual({ pods, pvcs, secrets, configMaps });
    expect(found).toEqual([
      {
        agentUserId: 1,
        pod: { generation: 7, deleting: false, finished: false, diskUnschedulable: false, diskRequestSkipped: false, diskRequested: false },
        pvc: false,
        secret: false,
        configMap: false,
      },
    ]);
    // desired 가 비어도 라벨 없는 8·9 는 지울 대상이 아니다
    expect(planReconcile([], found).map((a) => a.agentUserId)).toEqual([1]);
  });
});

describe('collectActual workNode', () => {
  const secret = (annotations?: Record<string, string>): V1Secret => ({
    metadata: { name: 'agent-1', labels: { ...MANAGED, 'genia.works/agent': '1' }, annotations },
  });

  it('Secret 의 work-node 어노테이션을 workNode 로 읽는다', () => {
    const [a] = collectActual({ pods: [], pvcs: [], secrets: [secret({ 'genia.works/work-node': 'node-a' })], configMaps: [] });
    expect(a?.workNode).toBe('node-a');
  });

  it('어노테이션이 없거나 비어 있으면 undefined', () => {
    const none = collectActual({ pods: [], pvcs: [], secrets: [secret()], configMaps: [] });
    expect(none[0]?.workNode).toBeUndefined();
    const empty = collectActual({ pods: [], pvcs: [], secrets: [secret({ 'genia.works/work-node': '' })], configMaps: [] });
    expect(empty[0]?.workNode).toBeUndefined();
  });
});

describe('checkImages', () => {
  const allowed = ['docker.io/iacloudops/genia-works-agent-', 'docker:'];

  it('allowsImagesUnderPrefixes', () => {
    expect(checkImages(desiredAgent(), allowed)).toBeNull();
  });

  // 템플릿은 dind 를 digest 로 고정한다(WP-1574) — 접두 허용이 digest 꼴도 통과시켜야 한다
  it('allowsDigestPinnedDindSidecar', () => {
    const image = `docker:29-dind@sha256:${'a'.repeat(64)}`;
    expect(checkImages(desiredAgent({ sidecars: [{ name: 'dind', image, privileged: true }] }), allowed)).toBeNull();
  });

  it('rejectsAgentOrSidecarImageOutsidePrefixes', () => {
    expect(checkImages(desiredAgent({ image: 'ghcr.io/x/y:1' }), allowed)).toContain('ghcr.io/x/y:1');
    expect(
      checkImages(desiredAgent({ sidecars: [{ name: 'dind', image: 'quay.io/docker:27-dind', privileged: true }] }), allowed),
    ).toContain('quay.io/docker:27-dind');
  });
});

describe('디스크 예산 Pending 안전장치(WP-2359)', () => {
  const pendingPod = (message: string, status = 'False'): V1Pod =>
    ({
      status: { phase: 'Pending', conditions: [{ type: 'PodScheduled', status, reason: 'Unschedulable', message }] },
    }) as V1Pod;
  const DISK_MSG = "0/3 nodes are available: 1 Insufficient ephemeral-storage, 2 node(s) didn't match Pod's node affinity";

  it('podDiskUnschedulable', () => {
    expect(podDiskUnschedulable(pendingPod(DISK_MSG))).toBe(true);
    expect(podDiskUnschedulable(pendingPod('0/3 nodes are available: 3 Insufficient cpu'))).toBe(false);
    expect(podDiskUnschedulable(pendingPod(DISK_MSG, 'True'))).toBe(false);
    expect(podDiskUnschedulable({ status: { phase: 'Pending' } } as V1Pod)).toBe(false);
    // 고정 노드에 cpu 도 모자라면 디스크 예약을 빼도 낫지 않는다
    expect(
      podDiskUnschedulable(pendingPod("0/3 nodes are available: 1 Insufficient cpu, 1 Insufficient ephemeral-storage, 2 node(s) didn't match Pod's node affinity")),
    ).toBe(false);
    // 디스크 사유가 목록 끝이면 마침표가 바로 붙는다(실제 스케줄러 메시지 모양) — 그래도 디스크만 모자란 것으로 본다
    expect(
      podDiskUnschedulable(
        pendingPod(
          "0/3 nodes are available: 2 node(s) didn't match Pod's node affinity/selector, 1 Insufficient ephemeral-storage. preemption: 0/3 nodes are available: 1 No preemption victims found for incoming pod, 2 Preemption is not helpful for scheduling.",
        ),
      ),
    ).toBe(true);
    expect(
      podDiskUnschedulable(pendingPod('0/1 nodes are available: 1 Insufficient ephemeral-storage. preemption: 0/1 nodes are available: 1 No preemption victims found for incoming pod.')),
    ).toBe(true);
    // 점이 든 자원 이름은 그대로 견준다 — gpu 가 모자라면 디스크 사유가 아니다
    expect(podDiskUnschedulable(pendingPod('0/1 nodes are available: 1 Insufficient ephemeral-storage, 1 Insufficient nvidia.com/gpu.'))).toBe(false);
    // Pod 수 상한도 걸렸으면 디스크 예약을 빼도 낫지 않는다
    expect(podDiskUnschedulable(pendingPod('0/1 nodes are available: 1 Insufficient ephemeral-storage, 1 Too many pods.'))).toBe(false);
  });

  const T = new Date('2026-12-18T00:00:00Z');
  const minAgo = (m: number) => new Date(T.getTime() - m * 60_000);
  const plan = (pod: Partial<NonNullable<ActualAgent['pod']>>, opts: { diskRequestEnabled?: boolean } = { diskRequestEnabled: true }) =>
    planReconcile(
      [desiredAgent({ agentUserId: 1, generation: 7 })],
      [actual({ agentUserId: 1, pod: { generation: 7, deleting: false, ...pod } })],
      { ...opts, now: T },
    );

  it('recreatesPinnedDiskUnschedulablePod', () => {
    expect(plan({ pinnedNode: 'node-a', diskUnschedulable: true })).toEqual([
      { kind: 'recreate', agentUserId: 1, reason: REASON_DISK_BUDGET },
    ]);
  });

  it('기능이 꺼져 있으면(옵션 없음·false) 고정 Pod 가 디스크 Pending 이어도 keep', () => {
    const pod = { pinnedNode: 'node-a', diskUnschedulable: true };
    expect(plan(pod, {})[0].kind).toBe('keep');
    expect(plan(pod, { diskRequestEnabled: false })[0].kind).toBe('keep');
  });

  it('꺼져 있어도 Pod 가 request 를 가졌으면(켜 두었을 때 만든 Pod) recreate', () => {
    expect(plan({ pinnedNode: 'node-a', diskUnschedulable: true, diskRequested: true }, {})[0]).toEqual({
      kind: 'recreate',
      agentUserId: 1,
      reason: REASON_DISK_BUDGET,
    });
  });

  it('고정되지 않은 Pod 도 디스크만 모자라 Pending 이면 recreate(WP-3002)', () => {
    expect(plan({ diskUnschedulable: true, diskUnschedulableSince: minAgo(6) })).toEqual([
      { kind: 'recreate', agentUserId: 1, reason: REASON_DISK_BUDGET },
    ]);
  });

  it('needsDiskSkip — 비고정은 Pending 5분 뒤, 고정은 바로(WP-3002)', () => {
    const base = { generation: 7, deleting: false, diskUnschedulable: true };
    expect(needsDiskSkip({ ...base, diskUnschedulableSince: minAgo(4) }, true, T)).toBe(false);
    expect(needsDiskSkip({ ...base, diskUnschedulableSince: minAgo(5) }, true, T)).toBe(true);
    expect(needsDiskSkip({ ...base, diskUnschedulableSince: minAgo(6) }, true, T)).toBe(true);
    expect(needsDiskSkip({ ...base, pinnedNode: 'node-a', diskUnschedulableSince: minAgo(1) }, true, T)).toBe(true);
    // 시작 시각을 모르면 비고정 Pod 는 건너뛰지 않는다
    expect(needsDiskSkip({ ...base }, true, T)).toBe(false);
  });

  it('collectActual — 시작 시각은 lastTransitionTime, 없거나 잘못되면 creationTimestamp, 둘 다 없으면 undefined', () => {
    const since = (cond: object, creationTimestamp?: Date) =>
      collectActual({
        pods: [
          {
            metadata: { name: 'agent-1', labels: { ...MANAGED, 'genia.works/agent': '1' }, creationTimestamp },
            status: { phase: 'Pending', conditions: [{ type: 'PodScheduled', status: 'False', message: DISK_MSG, ...cond }] },
          } as V1Pod,
        ],
        pvcs: [],
        secrets: [],
        configMaps: [],
      })[0].pod?.diskUnschedulableSince;
    expect(since({ lastTransitionTime: minAgo(6) }, minAgo(30))).toEqual(minAgo(6));
    expect(since({}, minAgo(6))).toEqual(minAgo(6));
    expect(since({ lastTransitionTime: new Date('invalid') }, minAgo(6))).toEqual(minAgo(6));
    expect(since({})).toBeUndefined();
  });

  it('keepsAlreadySkippedPod', () => {
    expect(plan({ diskUnschedulable: true, diskRequestSkipped: true })[0].kind).toBe('keep');
    expect(plan({ pinnedNode: 'node-a', diskUnschedulable: true, diskRequestSkipped: true })[0].kind).toBe('keep');
  });
});
