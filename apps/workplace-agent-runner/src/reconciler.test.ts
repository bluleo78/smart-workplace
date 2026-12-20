// Reconciler — 가짜 클러스터·Works 로 조정 한 회차씩 돌려 Review Focus(키 재발급 폭주·applyNow·STOPPED)를 단언한다.
import { describe, expect, it, vi } from 'vitest';
import type { V1ConfigMap, V1PersistentVolumeClaim, V1Pod, V1Secret } from '@kubernetes/client-node';
import { abortLater, ClusterCheck, ReconcileLoop, RETRY_ON_ERROR_MS, Reconciler, roundTimeoutMessage, skipWhileRunning, withReadTimeout, type ReconcileResult } from './reconciler.js';
import { ClusterError } from './k8s/cluster.js';
import { buildAgentResources, buildAgentSecret } from './k8s/manifest.js';
import { duCommand } from './k8s/nodeDisk.js';
import { ANN_SWEEP_PENDING_TRIES, ANN_SWEEP_RAN, buildLeftoverConfigMap, buildMovedConfigMap, buildMovedSweepPod, buildSweepPod, movedName, movedSweepPodName, SWEEP_GIVE_UP_MS, SWEEP_PENDING_MAX_TRIES, SWEEP_PENDING_WAIT_MS, SWEEP_RETRY_MS, type LeftoverMarks } from './leftover.js';
import { podRequests } from './k8s/quota.js';
import { formatNoticeTime, RESTART_NOTICE_MS } from './observe.js';
import { FakeCluster, FakePodCommand, FakeWorks } from './testing/fakes.js';
import { ctx, desiredAgent, runnerConfig } from './testing/fixtures.js';
import type { RunnerDesired, RunnerDesiredAgent } from './works/client.js';

const NOW = new Date('2026-11-10T00:00:00Z');
/** 픽스처 desired 의 repos version(문자열) — seedRunningAgent 가 이 값으로 받아 둔 상태를 만든다. */
const REPOS_V = '1730505600000';
const REPO_MOUNT = { version: REPOS_V, hosts: 'GITHUB:github.com' };

function desired(agents: RunnerDesiredAgent[]): RunnerDesired {
  return {
    locationId: ctx.locationId,
    locationName: '운영 클러스터',
    generatedAt: NOW.toISOString(),
    pollIntervalSeconds: 300,
    mcpUrl: ctx.mcpUrl,
    apiUrl: ctx.apiUrl,
    agents,
  };
}

/** runner 가 기록을 남긴 채 떠 있는 AI 한 명(재시작 직전 상태)을 클러스터에 넣는다. Pod 는 모델 연결 57·저장소 토큰 version REPOS_V 로 만든 것. */
function seedRunningAgent(cluster: FakeCluster, agent: RunnerDesiredAgent, locationId = ctx.locationId, loginVersion?: string) {
  const { pod, pvc, configMap } = buildAgentResources(agent, { ...ctx, locationId }, runnerConfig(), {
    claudeVersion: '57',
    repos: REPO_MOUNT,
    loginVersion,
  });
  cluster.seed(pod);
  cluster.seed(pvc!);
  cluster.seed(configMap);
  cluster.seed(
    buildAgentSecret(
      agent.agentUserId,
      locationId,
      'agents',
      {
        'agent-key': 'ak_old',
        'claude-token': 'sk-ant-old',
        'repo-github-github.com': 'ghp_old',
        ...(loginVersion ? { 'login-info': '{"old":true}' } : {}),
      },
      {
        'genia.works/agent-key-id': '812',
        'genia.works/agent-key-rotate-after': '2026-11-24T01:00:00.000Z',
        'genia.works/claude-version': '57',
        'genia.works/repos-version': REPOS_V,
        'genia.works/repo-hosts': 'GITHUB:github.com',
        ...(loginVersion ? { 'genia.works/login-version': loginVersion } : {}),
      },
    ),
  );
}

function makeReconciler(cluster: FakeCluster, works: FakeWorks, logs: unknown[] = [], cfg = runnerConfig(), now: () => Date = () => NOW) {
  const log = {
    info: (...a: unknown[]) => logs.push(a),
    warn: (...a: unknown[]) => logs.push(a),
    error: (...a: unknown[]) => logs.push(a),
  };
  return new Reconciler({ cluster, works, cfg, now, log });
}

function decodeSecret(cluster: FakeCluster, name: string) {
  const s = cluster.get<V1Secret>('Secret', name);
  return Object.fromEntries(Object.entries(s?.data ?? {}).map(([k, v]) => [k, Buffer.from(v, 'base64').toString()]));
}

describe('Reconciler', () => {
  it('findRunningAgentPodOnlyForRunningPodOfThisLocation', async () => {
    // WP-1277 — 작업 화면은 내 위치 라벨의 Running Pod 에만 붙는다(같은 네임스페이스 다른 runner 의 AI 는 null)
    const cluster = new FakeCluster();
    const mine = desiredAgent({ agentUserId: 7 });
    const other = desiredAgent({ agentUserId: 8 });
    seedRunningAgent(cluster, mine);
    seedRunningAgent(cluster, other, ctx.locationId + 1);
    const reconciler = makeReconciler(cluster, new FakeWorks(desired([mine])));
    // desired 를 받기 전에는 떠 있는지 모른다 — null 이 아니라 조회 실패(작업 화면이 「확인하지 못했습니다」로 안내)
    await expect(reconciler.findRunningAgentPod(7)).rejects.toThrow('아직 desired 를 받지 못해');
    await reconciler.reconcileOnce();
    const pod = cluster.get<V1Pod>('Pod', 'agent-7')!;
    pod.status = { phase: 'Running' };
    expect(await reconciler.findRunningAgentPod(7)).toBe('agent-7');
    expect(await reconciler.findRunningAgentPod(8)).toBeNull();
    pod.status = { phase: 'Pending' };
    expect(await reconciler.findRunningAgentPod(7)).toBeNull();
  });

  it('restartWithUnchangedDesiredDoesNotCallAgentKey', async () => {
    const cluster = new FakeCluster();
    const agent = desiredAgent();
    seedRunningAgent(cluster, agent);
    const works = new FakeWorks(desired([agent]));

    // runner 가 막 다시 떴다 — 메모리에는 아무것도 없고 Secret 어노테이션만 기록이다
    await makeReconciler(cluster, works).reconcileOnce();
    await makeReconciler(cluster, works).reconcileOnce();

    expect(works.issueAgentKey).not.toHaveBeenCalled();
    expect(works.getClaudeSecret).not.toHaveBeenCalled();
    expect(cluster.calls).toEqual([]);
  });

  it('fetchesAgentKeyOnceForNewAgentAndRecordsKeyId', async () => {
    const cluster = new FakeCluster();
    cluster.instantPodDelete = true;
    const logs: unknown[] = [];
    // 첫 발급 전 — Works 에 키가 없다(version null)
    const agent = desiredAgent({
      secrets: [
        { name: 'agent-key', source: 'WORKS', version: null, rotateAfter: null },
        { name: 'claude', source: 'WORKS', version: 57, rotateAfter: null },
      ],
    });
    const works = new FakeWorks(desired([agent]));
    const r = makeReconciler(cluster, works, logs);

    await r.reconcileOnce();
    expect(works.issueAgentKey).toHaveBeenCalledTimes(1);
    const secret = cluster.get<V1Secret>('Secret', 'agent-42');
    expect(secret?.metadata?.annotations).toEqual({
      'genia.works/agent-key-id': '942',
      'genia.works/agent-key-rotate-after': '2026-11-24T01:00:00.000Z',
      'genia.works/claude-version': '57',
    });
    expect(decodeSecret(cluster, 'agent-42')).toEqual({ 'agent-key': 'ak_plain_42', 'claude-token': 'sk-ant-plain' });
    expect(cluster.get('Pod', 'agent-42')).toBeDefined();

    // 다음 desired 는 받은 키 id 를 싣는다 — 다시 부르지 않는다
    works.desired = desired([
      { ...agent, secrets: [{ name: 'agent-key', source: 'WORKS', version: 942, rotateAfter: '2026-11-24T10:00:00+09:00' }, agent.secrets[1]!] },
    ]);
    await r.reconcileOnce();
    await makeReconciler(cluster, works, logs).reconcileOnce();
    expect(works.issueAgentKey).toHaveBeenCalledTimes(1);

    // 원문은 어떤 로그에도 남지 않는다
    expect(JSON.stringify(logs)).not.toContain('ak_plain_42');
    expect(JSON.stringify(logs)).not.toContain('sk-ant-plain');
  });

  it('reportsStoppedAfterPodGoneThenDeletesConfigMap', async () => {
    const cluster = new FakeCluster();
    seedRunningAgent(cluster, desiredAgent());
    const works = new FakeWorks(desired([]));

    // 1회차 — Pod·PVC·Secret 을 지우고 ConfigMap 은 남긴다. Pod 는 아직 지우는 중이라 STOPPED 를 보내지 않는다
    const first = await makeReconciler(cluster, works).reconcileOnce();
    expect(cluster.calls).toEqual(['delete Pod/agent-42', 'delete PersistentVolumeClaim/agent-42-work', 'delete Secret/agent-42']);
    expect(cluster.get('ConfigMap', 'agent-42')).toBeDefined();
    expect(works.reportObserved).not.toHaveBeenCalled();
    expect(first.retry).toBe('wait');

    // 지우는 중에 runner 가 다시 떠도 같은 판단(Pod 를 거듭 지우지 않는다)
    cluster.calls.length = 0;
    await makeReconciler(cluster, works).reconcileOnce();
    expect(cluster.calls).toEqual([]);

    // Pod 가 사라졌다 — STOPPED 보고가 실패하면 ConfigMap 을 남긴다
    cluster.finishPodDeletion('agent-42');
    works.reportObserved.mockRejectedValueOnce(new Error('503'));
    const failed = await makeReconciler(cluster, works).reconcileOnce();
    expect(cluster.get('ConfigMap', 'agent-42')).toBeDefined();
    expect(failed.retry).toBe('soon');

    // 다음 회차(재시작한 runner 라도) — STOPPED 가 받아들여진 뒤에 ConfigMap 을 지운다
    cluster.calls.length = 0;
    await makeReconciler(cluster, works).reconcileOnce();
    expect(works.reportObserved).toHaveBeenLastCalledWith([
      expect.objectContaining({ agentUserId: 42, phase: 'STOPPED' }),
    ]);
    expect(cluster.calls).toEqual(['delete ConfigMap/agent-42']);
    expect(cluster.objects.size).toBe(0);
  });

  // WP-2368: 버려진(skipWhileRunning 이 끊은) 관찰 보고가 멈춘 k8s 읽기를 끊개로 거두고, 그 끊김을 오류·경고로 삼키지 않는다
  describe.each([
    ['listManaged', 'managed'],
    ['podMetrics', 'metrics'],
    ['resourceQuota', 'quota'],
  ] as const)('관찰 보고의 %s 가 멈추면', (_name, op) => {
    it('abortsTheHungCallAndEndsWithoutReporting', async () => {
      const cluster = new FakeCluster();
      const works = new FakeWorks(desired([desiredAgent()]));
      const r = makeReconciler(cluster, works, [], { ...runnerConfig(), quotaName: 'agent-runner' });
      await r.reconcileOnce();
      cluster.hang.add(op);
      const controller = new AbortController();
      const reason = new Error('멈춘 관찰 보고를 버렸습니다');
      const outcome = r.reportObserved(controller.signal).then(() => 'resolved' as unknown, (e: unknown) => e);
      await vi.waitFor(() => expect(cluster.hungWithSignal).toBe(1));
      controller.abort(reason);
      expect(await outcome).toBe(reason);
      expect(works.reportObserved).not.toHaveBeenCalled();
    });
  });

  // WP-2368 후속: signal 이 끊긴 것으로 보여도 그 끊김 사유가 아닌 오류(진짜 k8s 오류)는 삼키지 않고 평소 경로로 처리한다
  describe('끊긴 signal 에서 끊김과 무관한 오류가 나면', () => {
    /** aborted 만 늘 true 로 보이는 signal — 진짜 abort 가 아니라 fetch·throwIfAborted 는 그대로 통과한다. */
    const looksAborted = () => {
      const signal = new AbortController().signal;
      Object.defineProperty(signal, 'aborted', { get: () => true });
      Object.defineProperty(signal, 'reason', { get: () => new Error('버렸습니다') });
      return signal;
    };

    it('treatsPodMetricsErrorAsUnknownUsageAndStillReports', async () => {
      const cluster = new FakeCluster();
      cluster.failMetrics = true; // 일반 Error('metrics.k8s.io unavailable')
      const works = new FakeWorks(desired([desiredAgent()]));
      const r = makeReconciler(cluster, works);
      await r.reconcileOnce();
      await r.reportObserved(looksAborted());
      expect(works.reportObserved).toHaveBeenCalled();
      expect(works.reportObserved.mock.calls.at(-1)?.[1]).toBeUndefined();
    });

    it('omitsQuotaWhenQuotaReadFailsForOtherReason', async () => {
      const cluster = new FakeCluster();
      cluster.quotaError = new Error('ECONNRESET');
      const works = new FakeWorks(desired([desiredAgent()]));
      const r = makeReconciler(cluster, works, [], { ...runnerConfig(), quotaName: 'agent-runner' });
      await r.reconcileOnce();
      await r.reportObserved(looksAborted());
      expect(works.reportObserved).toHaveBeenCalled();
      expect(works.reportObserved.mock.calls.at(-1)?.[2]).toBeUndefined();
    });
  });

  it('refusesDisallowedImageAndReportsFailed', async () => {
    const cluster = new FakeCluster();
    const works = new FakeWorks(desired([desiredAgent({ image: 'ghcr.io/evil/miner:1' })]));
    const r = makeReconciler(cluster, works);

    await r.reconcileOnce();
    expect(cluster.calls).toEqual([]);
    expect(works.issueAgentKey).not.toHaveBeenCalled();

    await r.reportObserved();
    expect(works.reportObserved).toHaveBeenCalledWith([
      expect.objectContaining({ agentUserId: 42, phase: 'FAILED', message: expect.stringContaining('ghcr.io/evil/miner:1') }),
    ], true, { capacity: null });
  });

  it('doesNotCreatePodBeforeAgentKeySecretExists', async () => {
    const cluster = new FakeCluster();
    const works = new FakeWorks(desired([desiredAgent()]));
    works.issueAgentKey.mockRejectedValueOnce(new Error('Works 503'));
    const r = makeReconciler(cluster, works);

    const result = await r.reconcileOnce();
    expect(cluster.get('Pod', 'agent-42')).toBeUndefined();
    expect(cluster.get('Secret', 'agent-42')).toBeUndefined();
    expect(result.retry).toBe('soon');

    await r.reconcileOnce();
    expect(cluster.get<V1Pod>('Pod', 'agent-42')?.metadata?.labels?.['genia.works/generation']).toBe('7');
    // Secret → PVC → ConfigMap → Pod 순서
    expect(cluster.calls).toEqual([
      'apply Secret/agent-42',
      'apply PersistentVolumeClaim/agent-42-work',
      'apply ConfigMap/agent-42',
      'apply Pod/agent-42',
    ]);
  });

  it('recreateDeletesOnlyPodThenCreatesNextRound', async () => {
    const cluster = new FakeCluster();
    seedRunningAgent(cluster, desiredAgent());
    const works = new FakeWorks(desired([desiredAgent({ generation: 8, applyNow: true })]));
    const r = makeReconciler(cluster, works);

    const first = await r.reconcileOnce();
    expect(cluster.calls).toEqual(['delete Pod/agent-42']);
    expect(first.retry).toBe('wait');

    cluster.finishPodDeletion('agent-42');
    cluster.calls.length = 0;
    await r.reconcileOnce();
    // PVC 는 남아 있어 다시 만들지 않는다, ConfigMap 은 새 generation 으로
    expect(cluster.calls).toEqual(['apply ConfigMap/agent-42', 'apply Pod/agent-42']);
    expect(cluster.get<V1Pod>('Pod', 'agent-42')?.metadata?.labels?.['genia.works/generation']).toBe('8');
    expect(works.issueAgentKey).not.toHaveBeenCalled();
  });

  it('refusesDisallowedImageOnRecreateKeepingRunningPod', async () => {
    const cluster = new FakeCluster();
    seedRunningAgent(cluster, desiredAgent());
    const works = new FakeWorks(desired([desiredAgent({ generation: 8, applyNow: true, image: 'ghcr.io/evil/miner:2' })]));
    const r = makeReconciler(cluster, works);

    await r.reconcileOnce();
    expect(cluster.calls).toEqual([]);
    expect(cluster.get('Pod', 'agent-42')).toBeDefined();
    await r.reportObserved();
    expect(works.reportObserved).toHaveBeenCalledWith([
      expect.objectContaining({ agentUserId: 42, phase: 'FAILED', message: expect.stringContaining('ghcr.io/evil/miner:2') }),
    ], true, { capacity: null });
  });

  it('옛 Pod 가 떠 있는데 새 generation 이 허용 밖 이미지면 failedGeneration 에 새 generation 을 싣는다 (WP-2019)', async () => {
    const cluster = new FakeCluster();
    seedRunningAgent(cluster, desiredAgent({ generation: 4 }));
    const works = new FakeWorks(desired([desiredAgent({ generation: 5, applyNow: true, image: 'ghcr.io/evil/miner:2' })]));
    const r = makeReconciler(cluster, works);
    await r.reconcileOnce();
    await r.reportObserved();
    expect(works.reportObserved.mock.calls.at(-1)?.[0]?.[0]).toMatchObject({ phase: 'FAILED', observedGeneration: 4, failedGeneration: 5 });
  });

  it('미뤄 둔 generation(Pod 4, desired 5, applyNow=false)의 Secret 단계 실패는 FAILED 이되 failedGeneration 을 싣지 않는다 (WP-2019)', async () => {
    const cluster = new FakeCluster();
    seedRunningAgent(cluster, desiredAgent({ generation: 4 }));
    const works = new FakeWorks(desired([
      desiredAgent({
        generation: 5,
        applyNow: false,
        secrets: [desiredAgent().secrets[0]!, { name: 'claude', source: 'WORKS', version: 58, rotateAfter: null }],
      }),
    ]));
    // 모델 연결 종류가 Anthropic 이 아니라 ensureSecret 이 실패한다
    works.getClaudeSecret.mockResolvedValue({ version: 57, provider: 'opencode', payload: '{}' });
    const r = makeReconciler(cluster, works);
    await r.reconcileOnce();
    await r.reportObserved();
    expect(works.reportObserved.mock.calls.at(-1)?.[0]?.[0]).toMatchObject({ phase: 'FAILED', failedGeneration: null });
  });

  // 리뷰 후속(PR #1684): 끝난 Pod 를 다시 만드는 회차는 미뤄 둔 generation 이 아니다 — 새 generation 으로 곧 만들므로
  // 이미지 검사 실패든 클러스터 거절이든 같은 기준으로 failedGeneration 에 desired generation 을 싣는다
  // 끝난 Pod·지워지는 중인 Pod 는 미뤄 둔 generation 이 아니다 — Secret 단계 실패(모델 연결 종류)도 failedGeneration 에 5 를 싣는다
  it.each([
    ['끝난', (pod: V1Pod) => { pod.status = { phase: 'Failed', reason: 'Terminated' }; }],
    ['지워지는 중인', (pod: V1Pod) => { pod.metadata = { ...pod.metadata, deletionTimestamp: new Date('2026-11-01T01:00:00Z') }; }],
  ] as const)('%s Pod(gen 4)에서 미뤄 둔 generation 5(applyNow=false)의 Secret 단계가 실패하면 failedGeneration 에 5 를 싣는다 (WP-2019)', async (_, mutatePod) => {
    const cluster = new FakeCluster();
    seedRunningAgent(cluster, desiredAgent({ generation: 4 }));
    mutatePod(cluster.get<V1Pod>('Pod', 'agent-42')!);
    const works = new FakeWorks(desired([
      desiredAgent({
        generation: 5,
        applyNow: false,
        secrets: [desiredAgent().secrets[0]!, { name: 'claude', source: 'WORKS', version: 58, rotateAfter: null }],
      }),
    ]));
    works.getClaudeSecret.mockResolvedValue({ version: 57, provider: 'opencode', payload: '{}' });
    const r = makeReconciler(cluster, works);
    await r.reconcileOnce();
    await r.reportObserved();
    expect(works.reportObserved.mock.calls.at(-1)?.[0]?.[0]).toMatchObject({ phase: 'FAILED', failedGeneration: 5 });
  });

  it('끝난 Pod(gen 4)를 미뤄 둔 generation 5(applyNow=false)로 다시 만들다 클러스터가 거절해도 failedGeneration 에 5 를 싣는다 (WP-2019)', async () => {
    const cluster = new FakeCluster();
    seedRunningAgent(cluster, desiredAgent({ generation: 4 }));
    cluster.get<V1Pod>('Pod', 'agent-42')!.status = { phase: 'Failed', reason: 'Terminated' };
    vi.spyOn(cluster, 'delete').mockRejectedValue(new ClusterError('delete', 'Pod', 'agent-42', 403, 'Forbidden', QUOTA_SERVER));
    const works = new FakeWorks(desired([desiredAgent({ generation: 5, applyNow: false })]));
    const r = makeReconciler(cluster, works);
    await r.reconcileOnce();
    await r.reportObserved();
    expect(works.reportObserved.mock.calls.at(-1)?.[0]?.[0]).toMatchObject({ phase: 'FAILED', failedGeneration: 5 });
  });

  it('실패가 없는 정상 보고는 failedGeneration 이 null 이다 (WP-2019)', async () => {
    const cluster = new FakeCluster();
    const agent = desiredAgent();
    seedRunningAgent(cluster, agent);
    const works = new FakeWorks(desired([agent]));
    const r = makeReconciler(cluster, works);
    await r.reconcileOnce();
    await r.reportObserved();
    expect(works.reportObserved.mock.calls.at(-1)?.[0]?.[0]).toMatchObject({ failedGeneration: null });
  });

  it('waitsForTerminatingPvcBeforeCreatingAgain', async () => {
    const cluster = new FakeCluster();
    const agent = desiredAgent();
    seedRunningAgent(cluster, agent);
    // 끄자마자 다시 켬 — Pod 는 사라졌고 PVC 는 아직 지워지는 중
    cluster.finishPodDeletion('agent-42');
    const pvc = cluster.get<V1PersistentVolumeClaim>('PersistentVolumeClaim', 'agent-42-work')!;
    pvc.metadata = { ...pvc.metadata, deletionTimestamp: new Date('2026-11-01T01:00:00Z') };
    const works = new FakeWorks(desired([agent]));
    const r = makeReconciler(cluster, works);

    const first = await r.reconcileOnce();
    expect(cluster.get('Pod', 'agent-42')).toBeUndefined();
    expect(first.retry).toBe('wait');

    cluster.objects.delete('PersistentVolumeClaim/agent-42-work');
    cluster.calls.length = 0;
    await r.reconcileOnce();
    expect(cluster.calls).toEqual([
      'apply PersistentVolumeClaim/agent-42-work',
      'apply ConfigMap/agent-42',
      'apply Pod/agent-42',
    ]);
  });

  describe('hostPath 작업 디스크(WP-1270)', () => {
    const hostCfg = () => runnerConfig({ workDiskType: 'hostPath' });

    /** hostPath 방식으로 떠 있는 AI — Pod 는 nodeName 노드에 배치됨, Secret 에는 workNode 가 있을 때만 노드 기록. */
    function seedHostPathAgent(cluster: FakeCluster, agent: RunnerDesiredAgent, nodeName: string, workNode?: string) {
      const { pod, configMap } = buildAgentResources(agent, ctx, hostCfg(), { claudeVersion: '57', workNode, repos: REPO_MOUNT });
      cluster.seed({ ...pod, spec: { ...pod.spec!, nodeName } } as V1Pod);
      cluster.seed(configMap);
      cluster.seed(
        buildAgentSecret(
          agent.agentUserId,
          ctx.locationId,
          'agents',
          { 'agent-key': 'ak_old', 'claude-token': 'sk-ant-old', 'repo-github-github.com': 'ghp_old' },
          {
            'genia.works/agent-key-id': '812',
            'genia.works/agent-key-rotate-after': '2026-11-24T01:00:00.000Z',
            'genia.works/claude-version': '57',
            'genia.works/repos-version': REPOS_V,
            'genia.works/repo-hosts': 'GITHUB:github.com',
            ...(workNode ? { 'genia.works/work-node': workNode } : {}),
          },
        ),
      );
    }

    it('recordsScheduledNodeOnSecretOnce', async () => {
      const cluster = new FakeCluster();
      seedHostPathAgent(cluster, desiredAgent(), 'node-a');
      const works = new FakeWorks(desired([desiredAgent()]));
      const r = makeReconciler(cluster, works, [], hostCfg());

      await r.reconcileOnce();
      expect(cluster.get<V1Secret>('Secret', 'agent-42')?.metadata?.annotations?.['genia.works/work-node']).toBe('node-a');
      // 원문(키·토큰)은 그대로
      expect(decodeSecret(cluster, 'agent-42')['agent-key']).toBe('ak_old');

      // 이미 적었으면 다시 쓰지 않는다
      cluster.calls.length = 0;
      await r.reconcileOnce();
      expect(cluster.calls).toEqual([]);
    });

    it('recreatePinsNewPodToRecordedNodeWithoutPvc', async () => {
      const cluster = new FakeCluster();
      seedHostPathAgent(cluster, desiredAgent(), 'node-a', 'node-a');
      const works = new FakeWorks(desired([desiredAgent({ generation: 8, applyNow: true })]));
      const r = makeReconciler(cluster, works, [], hostCfg());

      await r.reconcileOnce();
      cluster.finishPodDeletion('agent-42');
      cluster.calls.length = 0;
      await r.reconcileOnce();

      expect(cluster.calls).toEqual(['apply ConfigMap/agent-42', 'apply Pod/agent-42']);
      const pod = cluster.get<V1Pod>('Pod', 'agent-42')!;
      expect(pod.spec?.affinity?.nodeAffinity?.requiredDuringSchedulingIgnoredDuringExecution?.nodeSelectorTerms).toEqual([
        { matchFields: [{ key: 'metadata.name', operator: 'In', values: ['node-a'] }] },
      ]);
    });

    describe('고정 노드 디스크 예산 Pending(WP-2359)', () => {
      const diskCfg = () => runnerConfig({ workDiskType: 'hostPath', diskRequest: { work: '10Gi' } });
      const DISK_MSG = "0/3 nodes are available: 1 Insufficient ephemeral-storage, 2 node(s) didn't match Pod's node affinity";

      /** 노드에 고정된 AI 의 Pod 가 디스크 예산 때문에 배치 못 된(Pending) 상태 — skipped 면 예약 없이 만든 Pod. */
      function seedPending(cluster: FakeCluster, workNode: string | undefined, skipped = false, cfg = diskCfg()) {
        const agent = desiredAgent();
        seedHostPathAgent(cluster, agent, 'node-a', workNode);
        const { pod } = buildAgentResources(agent, ctx, cfg, {
          claudeVersion: '57',
          workNode,
          repos: REPO_MOUNT,
          skipDiskRequest: skipped,
        });
        cluster.seed({
          ...pod,
          status: { phase: 'Pending', conditions: [{ type: 'PodScheduled', status: 'False', reason: 'Unschedulable', message: DISK_MSG }] },
        } as V1Pod);
      }

      it('recreatesPinnedDiskPendingPodWithoutRequest', async () => {
        const cluster = new FakeCluster();
        seedPending(cluster, 'node-a');
        const works = new FakeWorks(desired([desiredAgent()]));
        const r = makeReconciler(cluster, works, [], diskCfg());

        cluster.calls.length = 0;
        await r.reconcileOnce();
        expect(cluster.calls).toContain('delete Pod/agent-42');
        cluster.finishPodDeletion('agent-42');
        await r.reconcileOnce();

        const pod = cluster.get<V1Pod>('Pod', 'agent-42')!;
        expect(pod.metadata?.annotations?.['genia.works/disk-request']).toBe('skipped');
        for (const c of pod.spec!.containers) expect(c.resources?.requests?.['ephemeral-storage']).toBeUndefined();
        expect(pod.spec?.affinity?.nodeAffinity?.requiredDuringSchedulingIgnoredDuringExecution?.nodeSelectorTerms).toEqual([
          { matchFields: [{ key: 'metadata.name', operator: 'In', values: ['node-a'] }] },
        ]);

        // 관찰 보고에 사유가 실린다
        await r.reportObserved();
        const reported = works.reportObserved.mock.calls.at(-1)![0][0];
        expect(reported.message).toContain('디스크 예약 없이 띄움 — 노드 node-a 디스크 예산 초과');
      });

      it('기능이 꺼져 있고 Pod 에 request 도 없으면 고정 Pod 가 디스크 Pending 이어도 지우지 않고 깨우지도 않는다', async () => {
        const cluster = new FakeCluster();
        const offCfg = runnerConfig({ workDiskType: 'hostPath' });
        seedPending(cluster, 'node-a', false, offCfg);
        const r = makeReconciler(cluster, new FakeWorks(desired([desiredAgent()])), [], offCfg);
        cluster.calls.length = 0;
        await r.reconcileOnce();
        expect(cluster.calls.filter((c) => c.startsWith('delete'))).toEqual([]);
        expect(await r.clusterNeedsReconcile()).toBe(false);
      });

      it('켜 두었을 때 만든 Pod 가 끈 뒤에도 디스크 Pending 이면 예약 없이(skipped) 한 번 다시 만들고 그 뒤로는 둔다', async () => {
        const cluster = new FakeCluster();
        seedPending(cluster, 'node-a'); // request 가 든 Pod
        const offCfg = runnerConfig({ workDiskType: 'hostPath' });
        const r = makeReconciler(cluster, new FakeWorks(desired([desiredAgent()])), [], offCfg);
        await r.reconcileOnce();
        expect(cluster.calls).toContain('delete Pod/agent-42');
        cluster.finishPodDeletion('agent-42');
        await r.reconcileOnce();
        const pod = cluster.get<V1Pod>('Pod', 'agent-42')!;
        expect(pod.metadata?.annotations?.['genia.works/disk-request']).toBe('skipped');
        for (const c of pod.spec!.containers) expect(c.resources?.requests?.['ephemeral-storage']).toBeUndefined();
        // 다시 Pending 이어도(예: LimitRange 기본값) 표시가 있어 되풀이해 지우지 않는다
        pod.status = { phase: 'Pending', conditions: [{ type: 'PodScheduled', status: 'False', reason: 'Unschedulable', message: DISK_MSG }] };
        cluster.calls.length = 0;
        await r.reconcileOnce();
        expect(cluster.calls.filter((c) => c.startsWith('delete'))).toEqual([]);
        expect(await r.clusterNeedsReconcile()).toBe(false);
      });

      /** 예약 없이 만든 Pod 로 만든 뒤 status 를 덮어 보고 message 를 본다. */
      async function skippedThen(status: V1Pod['status']) {
        const cluster = new FakeCluster();
        seedPending(cluster, 'node-a');
        const works = new FakeWorks(desired([desiredAgent()]));
        const r = makeReconciler(cluster, works, [], diskCfg());
        await r.reconcileOnce();
        cluster.finishPodDeletion('agent-42');
        await r.reconcileOnce();
        cluster.get<V1Pod>('Pod', 'agent-42')!.status = status;
        await r.reportObserved();
        return works.reportObserved.mock.calls.at(-1)![0][0];
      }

      it('디스크 알림은 컨테이너 재시작 알림 뒤에 \' / \' 로 이어 붙는다', async () => {
        const reported = await skippedThen({
          phase: 'Running',
          containerStatuses: [
            {
              name: 'agent',
              ready: true,
              restartCount: 1,
              image: 'x',
              imageID: 'x',
              lastState: { terminated: { reason: 'OOMKilled', exitCode: 137, finishedAt: new Date() } },
            },
          ],
        });
        const msg = reported.message as string;
        expect(msg).toContain('agent 컨테이너가 다시 시작됐습니다');
        expect(msg).toContain(' / 디스크 예약 없이 띄움 — 노드 node-a 디스크 예산 초과');
      });

      it('실패로 보고하는 회차에는 디스크 알림을 싣지 않는다', async () => {
        const reported = await skippedThen({
          phase: 'Running',
          containerStatuses: [
            {
              name: 'agent',
              ready: false,
              restartCount: 3,
              image: 'x',
              imageID: 'x',
              state: { waiting: { reason: 'CrashLoopBackOff', message: 'back-off 5m0s' } },
            },
          ],
        });
        expect(reported.phase).toBe('FAILED');
        expect(reported.message ?? '').not.toContain('디스크 예약 없이 띄움');
      });

      const SPREAD_MSG =
        '0/3 nodes are available: 3 Insufficient ephemeral-storage. preemption: 0/3 nodes are available: 3 No preemption victims found for incoming pod.';

      /** 처음 배치(Secret 에 노드 없음)라 고정되지 않은 Pod 가 디스크 예산 때문에 Pending. */
      function seedUnpinnedPending(cluster: FakeCluster, message: string, pendingMinutes = 6) {
        const agent = desiredAgent();
        // Secret 에는 work-node 를 적지 않는다(네 번째 인자 없음). 세 번째 인자 'node-a' 는 시드 Pod 의 nodeName 일 뿐이라 아래에서 Pod 를 다시 시드하며 지운다
        seedHostPathAgent(cluster, agent, 'node-a');
        const { pod } = buildAgentResources(agent, ctx, diskCfg(), { claudeVersion: '57', repos: REPO_MOUNT });
        cluster.seed({
          ...pod,
          spec: { ...pod.spec!, nodeName: undefined },
          status: { phase: 'Pending', conditions: [
              {
                type: 'PodScheduled',
                status: 'False',
                reason: 'Unschedulable',
                message,
                lastTransitionTime: new Date(NOW.getTime() - pendingMinutes * 60_000),
              },
            ],
          },
        } as V1Pod);
      }

      /** 비고정 Pod 를 예약 없이 다시 띄운 상태까지 진행한다. */
      async function relaunchUnpinned(cluster: FakeCluster, works: FakeWorks) {
        seedUnpinnedPending(cluster, SPREAD_MSG);
        const r = makeReconciler(cluster, works, [], diskCfg());
        cluster.calls.length = 0;
        await r.reconcileOnce();
        expect(cluster.calls).toContain('delete Pod/agent-42');
        cluster.finishPodDeletion('agent-42');
        await r.reconcileOnce();
        return r;
      }

      it('고정되지 않은 Pod 도 디스크만 모자라 Pending 이면 예약 없이 다시 띄우고 퍼뜨리기는 둔다', async () => {
        const cluster = new FakeCluster();
        const works = new FakeWorks(desired([desiredAgent()]));
        const r = await relaunchUnpinned(cluster, works);
        const pod = cluster.get<V1Pod>('Pod', 'agent-42')!;
        expect(pod.metadata?.annotations?.['genia.works/disk-request']).toBe('skipped');
        for (const c of pod.spec!.containers) expect(c.resources?.requests?.['ephemeral-storage']).toBeUndefined();
        expect(pod.spec?.affinity?.nodeAffinity).toBeUndefined();
        expect(pod.spec?.topologySpreadConstraints).toHaveLength(1);
        await r.reportObserved();
        const msg = works.reportObserved.mock.calls.at(-1)![0][0].message as string;
        expect(msg).toContain('디스크 예약 없이 띄움 — 디스크 예산이 남은 노드 없음');
        expect(msg).not.toContain('노드 node-a');
      });

      it('예약 없이 띄운 비고정 Pod 가 배치된 뒤에도 보고 문구는 비고정용이다', async () => {
        const cluster = new FakeCluster();
        const works = new FakeWorks(desired([desiredAgent()]));
        const r = await relaunchUnpinned(cluster, works);
        const pod = cluster.get<V1Pod>('Pod', 'agent-42')!;
        pod.spec = { ...pod.spec!, nodeName: 'node-b' };
        pod.status = { phase: 'Running' };
        await r.reportObserved();
        const msg = works.reportObserved.mock.calls.at(-1)![0][0].message as string;
        expect(msg).toContain('디스크 예약 없이 띄움 — 디스크 예산이 남은 노드 없음');
        expect(msg).not.toContain('node-b');
      });

      it('고정되지 않은 Pod 는 Pending 5분 전에는 지우지도 ClusterCheck 를 깨우지도 않고, 5분 뒤에 둘 다 한다(WP-3002)', async () => {
        const cluster = new FakeCluster();
        seedUnpinnedPending(cluster, SPREAD_MSG, 4);
        const clock = { t: NOW.getTime() };
        const log = { info: () => undefined, warn: () => undefined, error: () => undefined };
        const r = new Reconciler({ cluster, works: new FakeWorks(desired([desiredAgent()])), cfg: diskCfg(), now: () => new Date(clock.t), log });
        cluster.calls.length = 0;
        await r.reconcileOnce();
        expect(cluster.calls.filter((c) => c.startsWith('delete'))).toEqual([]);
        expect(await r.clusterNeedsReconcile()).toBe(false);
        // 2분 더 흘러 Pending 이 6분째
        clock.t += 2 * 60_000;
        expect(await r.clusterNeedsReconcile()).toBe(true);
        await r.reconcileOnce();
        expect(cluster.calls).toContain('delete Pod/agent-42');
      });

      it('한 회차는 시각을 한 번만 읽어 조정 판정과 디스크 예약 생략이 같은 5분 경계를 본다(WP-3002 리뷰 후속)', async () => {
        const cluster = new FakeCluster();
        cluster.instantPodDelete = true;
        seedUnpinnedPending(cluster, SPREAD_MSG, 4);
        // 앞의 세 읽기(생성자 시작 시각·접속 감시 기준 시각·목록 읽기 시각)는 회차 시각이 아니다 — 회차 시각만 6분째, 그 뒤 읽기는 4분째로
        // 두 판정(조정·디스크 예약 생략)이 같은 시각을 봤는지 가른다: 회차 안에서 시각을 두 번 읽으면 어긋난다(WP-3015 — main 병합으로 접속 감시 읽기가 늘어 인덱스 갱신)
        let reads = 0;
        const log = { info: () => undefined, warn: () => undefined, error: () => undefined };
        const r = new Reconciler({
          cluster,
          works: new FakeWorks(desired([desiredAgent()])),
          cfg: diskCfg(),
          now: () => new Date(reads++ < 4 ? NOW.getTime() + 2 * 60_000 : NOW.getTime()),
          log,
        });
        await r.reconcileOnce();
        expect(cluster.calls).toContain('delete Pod/agent-42');
        await r.reconcileOnce();
        // 지운 회차가 예약 생략을 기억해, 다시 만든 Pod 는 디스크 예약이 없다
        expect(cluster.get<V1Pod>('Pod', 'agent-42')?.metadata?.annotations?.['genia.works/disk-request']).toBe('skipped');
      });

      it('고정되지 않은 Pod 에 cpu 부족도 섞이면 지우지 않는다', async () => {
        const cluster = new FakeCluster();
        seedUnpinnedPending(cluster, '0/3 nodes are available: 1 Insufficient cpu, 2 Insufficient ephemeral-storage.');
        const r = makeReconciler(cluster, new FakeWorks(desired([desiredAgent()])), [], diskCfg());
        cluster.calls.length = 0;
        await r.reconcileOnce();
        expect(cluster.calls.filter((c) => c.startsWith('delete'))).toEqual([]);
        expect(await r.clusterNeedsReconcile()).toBe(false);
      });

      it('doesNotRecreateSkippedPod', async () => {
        const cluster = new FakeCluster();
        seedPending(cluster, 'node-a', true);
        const r = makeReconciler(cluster, new FakeWorks(desired([desiredAgent()])), [], diskCfg());
        cluster.calls.length = 0;
        await r.reconcileOnce();
        expect(cluster.calls.filter((c) => c.startsWith('delete'))).toEqual([]);
      });

      it('retriesDiskRequestOnNextGeneration', async () => {
        const cluster = new FakeCluster();
        seedPending(cluster, 'node-a');
        const works = new FakeWorks(desired([desiredAgent()]));
        const r = makeReconciler(cluster, works, [], diskCfg());
        await r.reconcileOnce();
        cluster.finishPodDeletion('agent-42');
        await r.reconcileOnce();
        expect(cluster.get<V1Pod>('Pod', 'agent-42')?.metadata?.annotations?.['genia.works/disk-request']).toBe('skipped');

        // 새 generation 으로 바뀌면 예약을 다시 시도한다
        works.desired = desired([desiredAgent({ generation: 8, applyNow: true })]);
        await r.reconcileOnce();
        cluster.finishPodDeletion('agent-42');
        await r.reconcileOnce();
        const pod = cluster.get<V1Pod>('Pod', 'agent-42')!;
        expect(pod.metadata?.annotations?.['genia.works/disk-request']).toBeUndefined();
        expect(pod.spec!.containers[0].resources?.requests?.['ephemeral-storage']).toBe('10Gi');
      });

      it('wakesClusterCheckForPinnedDiskPendingPod', async () => {
        const cluster = new FakeCluster();
        seedPending(cluster, 'node-a');
        const r = makeReconciler(cluster, new FakeWorks(desired([desiredAgent()])), [], diskCfg());
        await r.reconcileOnce();
        cluster.finishPodDeletion('agent-42');
        await r.reconcileOnce();
        // 예약 없이 만든 Pod 는 깨우지 않는다
        expect(await r.clusterNeedsReconcile()).toBe(false);
        cluster.seed({ ...cluster.get<V1Pod>('Pod', 'agent-42')!, metadata: { ...cluster.get<V1Pod>('Pod', 'agent-42')!.metadata, annotations: {} } } as V1Pod);
        cluster.seed({
          ...cluster.get<V1Pod>('Pod', 'agent-42')!,
          status: { phase: 'Pending', conditions: [{ type: 'PodScheduled', status: 'False', message: DISK_MSG }] },
        } as V1Pod);
        expect(await r.clusterNeedsReconcile()).toBe(true);
      });
    });

    describe('작업 노드 사라짐(WP-3012)', () => {
      const GONE_MSG = "0/2 nodes are available: 2 node(s) didn't satisfy plugin(s) [NodeAffinity]. preemption: 0/2 nodes are available: 2 Preemption is not helpful for scheduling.";
      const SICK_MSG = "0/3 nodes are available: 1 node(s) were unschedulable, 2 node(s) didn't satisfy plugin(s) [NodeAffinity].";
      const WORK_NODE = 'genia.works/work-node';

      /**
       * Secret 에는 secretNode 가 적혀 있고, Pod 는 podPin 노드에 고정된 채 message 사유로 Pending(아직 노드 배정 없음).
       * 스케줄 실패 조건 시각은 한 시간 전 — 유예는 이 시각이 아니라 runner 가 문구를 처음 본 때부터 센다.
       */
      function seedLost(
        cluster: FakeCluster,
        message: string,
        secretNode: string | undefined,
        podPin: string | undefined,
        cfg = hostCfg(),
        deleting = false,
      ) {
        const agent = desiredAgent();
        seedHostPathAgent(cluster, agent, 'node-a', secretNode);
        const { pod } = buildAgentResources(agent, ctx, cfg, { claudeVersion: '57', workNode: podPin, repos: REPO_MOUNT });
        const lastTransitionTime = new Date(NOW.getTime() - 60 * 60_000);
        cluster.seed({
          ...pod,
          metadata: { ...pod.metadata, ...(deleting ? { deletionTimestamp: new Date(NOW.getTime() - 1000) } : {}) },
          status: { phase: 'Pending', conditions: [{ type: 'PodScheduled', status: 'False', reason: 'Unschedulable', message, lastTransitionTime }] },
        } as V1Pod);
      }

      /** 시계를 움직일 수 있는 reconciler — 먼저 클러스터 다시 보기로 문구를 처음 보게 한 뒤 유예(5분)만큼 시계를 넘긴다. */
      async function lostReconciler(cluster: FakeCluster, works: FakeWorks, elapse = true, cfg = hostCfg()) {
        const clock = { t: NOW.getTime() };
        const r = makeReconciler(cluster, works, [], cfg, () => new Date(clock.t));
        await r.reconcileOnce();
        if (elapse) clock.t += 5 * 60_000;
        cluster.calls.length = 0;
        return { r, clock };
      }

      it('조건 시각이 오래됐어도 문구를 처음 본 지 5분이 안 됐으면 고정도 Pod 도 그대로 두고, 5분 뒤에 푼다', async () => {
        const cluster = new FakeCluster();
        seedLost(cluster, GONE_MSG, 'node-gone', 'node-gone');
        const works = new FakeWorks(desired([desiredAgent()]));
        const { r, clock } = await lostReconciler(cluster, works, false);
        // 처음 본 회차 — 다른 사유로 한 시간 Pending 이던 Pod 의 문구가 막 바뀐 것과 같다
        expect(cluster.get<V1Secret>('Secret', 'agent-42')?.metadata?.annotations?.[WORK_NODE]).toBe('node-gone');
        clock.t += 5 * 60_000 - 1;
        await r.reconcileOnce();
        expect(cluster.get<V1Secret>('Secret', 'agent-42')?.metadata?.annotations?.[WORK_NODE]).toBe('node-gone');
        expect(cluster.calls.filter((c) => c.startsWith('delete'))).toEqual([]);
        expect(await r.clusterNeedsReconcile()).toBe(false);
        clock.t += 1;
        expect(await r.clusterNeedsReconcile()).toBe(true);
        await r.reconcileOnce();
        expect(cluster.get<V1Secret>('Secret', 'agent-42')?.metadata?.annotations?.[WORK_NODE]).toBeUndefined();
        expect(cluster.calls).toContain('delete Pod/agent-42');
      });

      it('Secret 에 이미 고정이 없어도(앞 회차가 풀고 실패) Pod 가 고정된 채 사라지면 알림을 남기고 떠난 기록을 지운다', async () => {
        const cluster = new FakeCluster();
        seedLost(cluster, GONE_MSG, undefined, 'node-gone');
        cluster.seed(buildLeftoverConfigMap(42, ctx.locationId, 'agents', 'node-gone', new Date('2026-12-18T00:00:00Z')));
        const works = new FakeWorks(desired([desiredAgent()]));
        const { r } = await lostReconciler(cluster, works);
        await r.reconcileOnce();
        expect(cluster.calls).toContain('delete Pod/agent-42');
        expect(cluster.calls).toContain('delete ConfigMap/agent-42-leftover');
        cluster.finishPodDeletion('agent-42');
        await r.reconcileOnce();
        await r.reportObserved();
        const reported = works.reportObserved.mock.calls.at(-1)![0][0];
        expect(reported.message).toContain('작업 노드 node-gone 가 사라져 고정 없이 다시 띄움');
      });

      it('지우는 중인 Pod 는 계획이 keep 이라 Secret 의 고정을 풀지 않는다', async () => {
        const cluster = new FakeCluster();
        seedLost(cluster, GONE_MSG, 'node-gone', 'node-gone', hostCfg(), true);
        const { r } = await lostReconciler(cluster, new FakeWorks(desired([desiredAgent()])));
        await r.reconcileOnce();
        expect(cluster.get<V1Secret>('Secret', 'agent-42')?.metadata?.annotations?.[WORK_NODE]).toBe('node-gone');
        expect(cluster.calls.filter((c) => c.startsWith('delete'))).toEqual([]);
      });

      it('고정 노드가 사라져 Pending 이면 고정·Pod·떠난 기록을 지우고 고정 없이 다시 띄운다', async () => {
        const cluster = new FakeCluster();
        seedLost(cluster, GONE_MSG, 'node-gone', 'node-gone');
        // 옛 노드를 가리키는 떠난 기록 — 남기면 되살아나 같은 노드에 다시 고정시킨다
        cluster.seed(buildLeftoverConfigMap(42, ctx.locationId, 'agents', 'node-gone', new Date('2026-12-18T00:00:00Z')));
        const works = new FakeWorks(desired([desiredAgent()]));
        const { r } = await lostReconciler(cluster, works);

        await r.reconcileOnce();
        expect(cluster.get<V1Secret>('Secret', 'agent-42')?.metadata?.annotations?.[WORK_NODE]).toBeUndefined();
        expect(cluster.calls).toContain('delete Pod/agent-42');
        expect(cluster.calls).toContain('delete ConfigMap/agent-42-leftover');
        expect(cluster.get('ConfigMap', 'agent-42-leftover')).toBeUndefined();

        cluster.finishPodDeletion('agent-42');
        await r.reconcileOnce();
        const pod = cluster.get<V1Pod>('Pod', 'agent-42')!;
        expect(pod.spec?.affinity?.nodeAffinity).toBeUndefined();
      });

      it('관찰 보고에 사라진 노드 알림이 실린다', async () => {
        const cluster = new FakeCluster();
        seedLost(cluster, GONE_MSG, 'node-gone', 'node-gone');
        const works = new FakeWorks(desired([desiredAgent()]));
        const { r } = await lostReconciler(cluster, works);
        await r.reconcileOnce();
        cluster.finishPodDeletion('agent-42');
        await r.reconcileOnce();

        await r.reportObserved();
        const reported = works.reportObserved.mock.calls.at(-1)![0][0];
        expect(reported.message).toContain('작업 노드 node-gone 가 사라져 고정 없이 다시 띄움');
      });

      it('이 상태를 클러스터 다시 보기가 깨운다', async () => {
        const cluster = new FakeCluster();
        seedLost(cluster, GONE_MSG, 'node-gone', 'node-gone');
        // lostReconciler 의 첫 회차가 lastDesired 를 받고 문구를 처음 본다 — 유예가 지나면 다시 보기가 깨운다
        const { r } = await lostReconciler(cluster, new FakeWorks(desired([desiredAgent()])));
        expect(await r.clusterNeedsReconcile()).toBe(true);
      });

      it('사유가 NotReady·cordon 등과 섞이면 고정도 Pod 도 그대로 둔다', async () => {
        const cluster = new FakeCluster();
        seedLost(cluster, SICK_MSG, 'node-gone', 'node-gone');
        const { r } = await lostReconciler(cluster, new FakeWorks(desired([desiredAgent()])));
        await r.reconcileOnce();
        expect(cluster.get<V1Secret>('Secret', 'agent-42')?.metadata?.annotations?.[WORK_NODE]).toBe('node-gone');
        expect(cluster.calls.filter((c) => c.startsWith('delete'))).toEqual([]);
        expect(await r.clusterNeedsReconcile()).toBe(false);
      });

      it('고정되지 않은 Pod 는 친화 불일치만으로 Pending 이어도 아무것도 하지 않는다', async () => {
        const cluster = new FakeCluster();
        seedLost(cluster, GONE_MSG, undefined, undefined);
        const { r } = await lostReconciler(cluster, new FakeWorks(desired([desiredAgent()])));
        await r.reconcileOnce();
        expect(cluster.calls.filter((c) => c.startsWith('delete'))).toEqual([]);
      });

      it('Secret 의 노드가 Pod 의 고정 노드와 다르면 어노테이션을 지우지 않고, 알림·떠난 기록 삭제도 하지 않는다 — Pod 만 다시 만든다', async () => {
        const cluster = new FakeCluster();
        seedLost(cluster, GONE_MSG, 'node-b', 'node-gone');
        const works = new FakeWorks(desired([desiredAgent()]));
        const { r } = await lostReconciler(cluster, works);
        await r.reconcileOnce();
        expect(cluster.get<V1Secret>('Secret', 'agent-42')?.metadata?.annotations?.[WORK_NODE]).toBe('node-b');
        expect(cluster.calls).toContain('delete Pod/agent-42');
        expect(cluster.calls).not.toContain('delete ConfigMap/agent-42-leftover');
        cluster.finishPodDeletion('agent-42');
        await r.reconcileOnce();
        await r.reportObserved();
        const reported = works.reportObserved.mock.calls.at(-1)![0][0];
        expect(reported.message ?? '').not.toContain('고정 없이 다시 띄움');
      });

      it('pvc 방식이면 어노테이션을 건드리지 않는다', async () => {
        const cluster = new FakeCluster();
        seedLost(cluster, GONE_MSG, 'node-gone', 'node-gone');
        const pvcCfg = runnerConfig({ workDiskType: 'pvc' });
        const { r } = await lostReconciler(cluster, new FakeWorks(desired([desiredAgent()])), true, pvcCfg);
        await r.reconcileOnce();
        expect(cluster.get<V1Secret>('Secret', 'agent-42')?.metadata?.annotations?.[WORK_NODE]).toBe('node-gone');
        expect(cluster.calls).not.toContain('delete ConfigMap/agent-42-leftover');
      });
    });

    it('keepsExistingPvcAfterSwitchingLocationToHostPath', async () => {
      const cluster = new FakeCluster();
      // pvc 방식으로 떠 있던 AI — 위치를 hostPath 로 올린 뒤 generation 이 바뀌어 다시 만든다
      seedRunningAgent(cluster, desiredAgent());
      const works = new FakeWorks(desired([desiredAgent({ generation: 8, applyNow: true })]));
      const r = makeReconciler(cluster, works, [], hostCfg());
      await r.reconcileOnce();
      cluster.finishPodDeletion('agent-42');
      await r.reconcileOnce();

      const pod = cluster.get<V1Pod>('Pod', 'agent-42')!;
      // 끌 때까지는 예전 PVC 를 그대로 쓴다 — 작업 폴더를 잃지 않게
      expect(pod.spec?.volumes?.find((v) => v.name === 'work')?.persistentVolumeClaim?.claimName).toBe('agent-42-work');
      expect(pod.spec?.initContainers).toBeUndefined();
    });

    it('doesNotWaitForTerminatingPvcLeftFromPvcInstall', async () => {
      const cluster = new FakeCluster();
      const agent = desiredAgent();
      // pvc 방식으로 설치했던 위치를 hostPath 로 바꿈 — 옛 PVC 가 지워지는 중이어도 기다리지 않고 띄운다
      seedRunningAgent(cluster, agent);
      cluster.finishPodDeletion('agent-42');
      const pvc = cluster.get<V1PersistentVolumeClaim>('PersistentVolumeClaim', 'agent-42-work')!;
      pvc.metadata = { ...pvc.metadata, deletionTimestamp: new Date('2026-11-01T01:00:00Z') };
      const works = new FakeWorks(desired([agent]));

      await makeReconciler(cluster, works, [], hostCfg()).reconcileOnce();
      expect(cluster.calls).toEqual(['apply ConfigMap/agent-42', 'apply Pod/agent-42']);
      expect(cluster.get<V1Pod>('Pod', 'agent-42')?.spec?.volumes?.find((v) => v.name === 'work')?.hostPath?.path).toBe(
        '/var/lib/genia-agents/agent-42',
      );
    });
  });

  it('keepsPodAndConfigMapWhenApplyNowFalse', async () => {
    const cluster = new FakeCluster();
    seedRunningAgent(cluster, desiredAgent());
    const works = new FakeWorks(desired([desiredAgent({ generation: 8, applyNow: false })]));

    await makeReconciler(cluster, works).reconcileOnce();
    expect(cluster.calls).toEqual([]);
  });

  it('refusesToTakeOverUnlabeledResourceWithSameName', async () => {
    const cluster = new FakeCluster();
    cluster.seed({ apiVersion: 'v1', kind: 'Secret', metadata: { name: 'agent-42', namespace: 'agents' } });
    const works = new FakeWorks(desired([desiredAgent()]));
    const r = makeReconciler(cluster, works);

    await r.reconcileOnce();
    expect(cluster.calls).toEqual([]);
    expect(works.issueAgentKey).not.toHaveBeenCalled();
    await r.reportObserved();
    expect(works.reportObserved).toHaveBeenCalledWith([
      expect.objectContaining({ agentUserId: 42, phase: 'FAILED', message: expect.stringContaining('Secret/agent-42') }),
    ], true, { capacity: null });
  });

  it('failsNonAnthropicClaudeConnectionButKeepsAgentKey', async () => {
    const cluster = new FakeCluster();
    const works = new FakeWorks(desired([desiredAgent()]));
    works.getClaudeSecret.mockResolvedValue({ version: 57, provider: 'opencode', payload: '{}' });
    const r = makeReconciler(cluster, works);

    await r.reconcileOnce();
    // 받은 AI 키는 Secret 에 남겨 다음 회차에 다시 받지 않는다(받으면 곧 교체)
    expect(cluster.get<V1Secret>('Secret', 'agent-42')?.metadata?.annotations?.['genia.works/agent-key-id']).toBe('942');
    expect(cluster.get('Pod', 'agent-42')).toBeUndefined();
    // 다음 desired 는 받은 키 id(942)를 싣는다
    works.desired = desired([
      desiredAgent({ secrets: [{ name: 'agent-key', source: 'WORKS', version: 942, rotateAfter: null }, desiredAgent().secrets[1]!] }),
    ]);
    await r.reconcileOnce();
    expect(works.issueAgentKey).toHaveBeenCalledTimes(1);

    await r.reportObserved();
    expect(works.reportObserved).toHaveBeenCalledWith([
      expect.objectContaining({ agentUserId: 42, phase: 'FAILED', message: 'Claude Code 템플릿은 Anthropic 연결만 씁니다' }),
    ], true, { capacity: null });
  });

  it('applyRejectedReportsFailedWithReason', async () => {
    const cluster = new FakeCluster();
    // 쿼터가 Pod 를 거절한다(dind requests 누락 같은) — 다시 보내도 같은 답
    cluster.rejectApply = (obj) =>
      obj.kind === 'Pod'
        ? new ClusterError('apply', 'Pod', 'agent-42', 403, 'Forbidden', 'pods "agent-42" is forbidden: exceeded quota: agent-runner')
        : undefined;
    const works = new FakeWorks(desired([desiredAgent()]));
    const logs: unknown[] = [];
    const r = makeReconciler(cluster, works, logs);

    const result = await r.reconcileOnce();
    // 거절은 5초마다 두드리지 않고 30초 뒤에 다시
    expect(result.retry).toBe('later');

    await r.reportObserved();
    const sent = works.reportObserved.mock.calls.at(-1)?.[0]?.[0];
    expect(sent).toMatchObject({ agentUserId: 42, phase: 'FAILED' });
    expect(sent?.message).toContain('Pod/agent-42');
    expect(sent?.message).toContain('403');
    expect(sent?.message).toContain('exceeded quota');
    // 원문 비밀값은 사유·로그 어디에도 없다
    expect(JSON.stringify([sent, logs])).not.toContain('ak_plain_42');

    // 쿼터가 풀리면(일시 오류 회복) 다음 회차에 만들고 FAILED 를 지운다
    cluster.rejectApply = undefined;
    const ok = await r.reconcileOnce();
    expect(ok.retry).toBeUndefined();
    expect(cluster.get('Pod', 'agent-42')).toBeDefined();
    await r.reportObserved();
    expect(works.reportObserved.mock.calls.at(-1)?.[0]?.[0]).toMatchObject({ agentUserId: 42, phase: 'STARTING', message: null });
  });

  const QUOTA_SERVER =
    'pods "agent-42" is forbidden: exceeded quota: agent-runner, requested: requests.cpu=2260m, used: requests.cpu=4570m, limited: requests.cpu=6';

  it('quotaRejectionReportsFailedWithDesiredGenerationAndReadableReason', async () => {
    const cluster = new FakeCluster();
    cluster.rejectApply = (obj) =>
      obj.kind === 'Pod' ? new ClusterError('apply', 'Pod', 'agent-42', 403, 'Forbidden', QUOTA_SERVER) : undefined;
    const agent = desiredAgent();
    const works = new FakeWorks(desired([agent]));
    const r = makeReconciler(cluster, works);
    await r.reconcileOnce();

    await r.reportObserved();
    const sent = works.reportObserved.mock.calls.at(-1)?.[0]?.[0];
    expect(sent).toMatchObject({
      agentUserId: 42,
      phase: 'FAILED',
      observedGeneration: agent.generation,
      failedGeneration: agent.generation, // WP-2019
      message: '클러스터 자원 상한이 차서 AI를 띄우지 못했습니다 — CPU 상한 6코어(사용 4.57 · 요청 2.26). 자리가 나면 저절로 뜹니다.',
    });
  });

  it('nonQuotaRejectionKeepsRawMessageButCarriesGeneration', async () => {
    const cluster = new FakeCluster();
    cluster.rejectApply = (obj) =>
      obj.kind === 'Pod' ? new ClusterError('apply', 'Pod', 'agent-42', 403, 'Forbidden', 'violates PodSecurity') : undefined;
    const agent = desiredAgent();
    const works = new FakeWorks(desired([agent]));
    const r = makeReconciler(cluster, works);
    await r.reconcileOnce();
    await r.reportObserved();
    const sent = works.reportObserved.mock.calls.at(-1)?.[0]?.[0];
    expect(sent).toMatchObject({ phase: 'FAILED', observedGeneration: agent.generation, failedGeneration: agent.generation });
    expect(sent?.message).toContain('violates PodSecurity');
  });

  it('rejectedPodReportsGenerationOfRejectedRoundNotNewerDesired', async () => {
    const cluster = new FakeCluster();
    cluster.rejectApply = (obj) =>
      obj.kind === 'Pod' ? new ClusterError('apply', 'Pod', 'agent-42', 403, 'Forbidden', QUOTA_SERVER) : undefined;
    const works = new FakeWorks(desired([desiredAgent({ generation: 5 })]));
    const r = makeReconciler(cluster, works);
    await r.reconcileOnce();
    // desired 가 generation 6 으로 바뀐 뒤, 그 회차가 클러스터 조회에서 실패해 아직 새 generation 을 시도하지 못했다
    works.desired = desired([desiredAgent({ generation: 6 })]);
    vi.spyOn(cluster, 'listManaged').mockRejectedValueOnce(new Error('503'));
    await expect(r.reconcileOnce()).rejects.toThrow();
    await r.reportObserved();
    expect(works.reportObserved.mock.calls.at(-1)?.[0]?.[0]).toMatchObject({ phase: 'FAILED', observedGeneration: 5 });
  });

  it('recreateRejectionDoesNotSuppressWakeUp', async () => {
    // 끝난 Pod 를 지우다 거절됨(recreate) — Pod 는 그대로 있어 거절 표시를 남기지 않고, 클러스터 다시 보기는 계속 깨운다
    const cluster = new FakeCluster();
    const agent = desiredAgent();
    seedRunningAgent(cluster, agent);
    cluster.get<V1Pod>('Pod', 'agent-42')!.status = { phase: 'Failed', reason: 'Terminated' };
    const works = new FakeWorks(desired([agent]));
    // 끝난 Pod 를 다시 만들기 전 간격이 지나도록 시계를 움직일 수 있게 reconciler 를 직접 만든다
    const clock = { t: NOW.getTime() };
    const log = { info: () => undefined, warn: () => undefined, error: () => undefined };
    const r = new Reconciler({ cluster, works, cfg: runnerConfig(), now: () => new Date(clock.t), log });
    vi.spyOn(cluster, 'delete').mockRejectedValue(new ClusterError('delete', 'Pod', 'agent-42', 403, 'Forbidden', 'forbidden'));
    expect((await r.reconcileOnce()).retry).toBe('later');
    clock.t += 60 * 60 * 1000;
    expect(await r.clusterNeedsReconcile()).toBe(true);
  });

  it('secretRejectionWithoutPodReportsNullObservedGeneration', async () => {
    // Secret 거절은 키가 Pod 에 전달되지 않은 상태 — desired generation 을 실으면 Works 가 키 전달로 오판해 generation 이 폭주한다
    const cluster = new FakeCluster();
    cluster.rejectApply = (obj) =>
      obj.kind === 'Secret' ? new ClusterError('apply', 'Secret', obj.metadata?.name ?? '', 403, 'Forbidden') : undefined;
    const works = new FakeWorks(desired([desiredAgent()]));
    const r = makeReconciler(cluster, works);
    await r.reconcileOnce();
    await r.reportObserved();
    const sent = works.reportObserved.mock.calls.at(-1)?.[0]?.[0];
    // WP-2019: observedGeneration 은 null 그대로, 실패한 generation 은 따로 싣는다
    expect(sent).toMatchObject({ phase: 'FAILED', observedGeneration: null, failedGeneration: desiredAgent().generation });
  });

  it('doesNotWakeWhilePodRejectedAndWakesAgainAfterRecovery', async () => {
    const cluster = new FakeCluster();
    cluster.rejectApply = (obj) =>
      obj.kind === 'Pod' ? new ClusterError('apply', 'Pod', 'agent-42', 403, 'Forbidden', QUOTA_SERVER) : undefined;
    const works = new FakeWorks(desired([desiredAgent()]));
    const r = makeReconciler(cluster, works);
    await r.reconcileOnce();
    // 거절 중 — Pod 가 없어도 30초마다 깨우지 않는다
    expect(await r.clusterNeedsReconcile()).toBe(false);

    // 자리가 나 다음 조정이 성공하면 표시가 지워져, Pod 가 사라질 때 다시 깨운다
    cluster.rejectApply = undefined;
    await r.reconcileOnce();
    expect(cluster.get('Pod', 'agent-42')).toBeDefined();
    cluster.instantPodDelete = true;
    await cluster.delete('Pod', 'agent-42');
    expect(await r.clusterNeedsReconcile()).toBe(true);
  });

  it('pvcQuotaRejectionDoesNotWakeEither', async () => {
    const cluster = new FakeCluster();
    cluster.rejectApply = (obj) =>
      obj.kind === 'PersistentVolumeClaim'
        ? new ClusterError(
            'apply',
            'PersistentVolumeClaim',
            'agent-42-work',
            403,
            'Forbidden',
            'persistentvolumeclaims "agent-42-work" is forbidden: exceeded quota: q, requested: persistentvolumeclaims=1, used: persistentvolumeclaims=10, limited: persistentvolumeclaims=10',
          )
        : undefined;
    const works = new FakeWorks(desired([desiredAgent()]));
    const r = makeReconciler(cluster, works);
    await r.reconcileOnce();
    await r.reportObserved();
    expect(works.reportObserved.mock.calls.at(-1)?.[0]?.[0]).toMatchObject({
      phase: 'FAILED',
      message: expect.stringContaining('작업 폴더 상한 10개'),
    });
    expect(await r.clusterNeedsReconcile()).toBe(false);
  });

  it('transientApplyErrorRetriesSoonWithoutFailed', async () => {
    const cluster = new FakeCluster();
    cluster.rejectApply = (obj) => (obj.kind === 'Pod' ? new ClusterError('apply', 'Pod', 'agent-42', 503) : undefined);
    const works = new FakeWorks(desired([desiredAgent()]));
    const r = makeReconciler(cluster, works);

    const result = await r.reconcileOnce();
    expect(result.retry).toBe('soon');
    await r.reportObserved();
    expect(works.reportObserved.mock.calls.at(-1)?.[0]?.[0]).toMatchObject({ agentUserId: 42, phase: 'STARTING' });
  });

  it('recreatesPodWhenClaudeVersionChanges', async () => {
    const cluster = new FakeCluster();
    seedRunningAgent(cluster, desiredAgent());
    // 관리자가 모델 연결을 다시 등록 — generation 은 그대로, applyNow=false 라도 바로 다시 만든다(옛 토큰은 대개 끊겼다)
    const agent = desiredAgent({
      applyNow: false,
      secrets: [desiredAgent().secrets[0]!, { name: 'claude', source: 'WORKS', version: 58, rotateAfter: null }],
    });
    const works = new FakeWorks(desired([agent]));
    works.getClaudeSecret.mockResolvedValue({ version: 58, provider: 'anthropic', payload: 'sk-ant-new' });
    const r = makeReconciler(cluster, works);

    const first = await r.reconcileOnce();
    expect(cluster.calls).toEqual(['apply Secret/agent-42', 'delete Pod/agent-42']);
    expect(first.retry).toBe('wait');

    cluster.finishPodDeletion('agent-42');
    cluster.calls.length = 0;
    await r.reconcileOnce();
    expect(cluster.calls).toEqual(['apply ConfigMap/agent-42', 'apply Pod/agent-42']);
    expect(cluster.get<V1Pod>('Pod', 'agent-42')?.metadata?.annotations?.['genia.works/claude-version']).toBe('58');
    expect(works.issueAgentKey).not.toHaveBeenCalled();

    // 연결을 지움(값 → null)도 바뀐 것이다
    works.desired = desired([desiredAgent({ secrets: [desiredAgent().secrets[0]!, { name: 'claude', source: 'WORKS', version: null, rotateAfter: null }] })]);
    cluster.calls.length = 0;
    await r.reconcileOnce();
    expect(cluster.calls).toEqual(['apply Secret/agent-42', 'delete Pod/agent-42']);
  });

  it('keepsPodWhenClaudeVersionSame', async () => {
    const cluster = new FakeCluster();
    seedRunningAgent(cluster, desiredAgent());
    // generation 도 달라졌지만 applyNow=false — 연결이 같으면 하던 일을 마치게 둔다
    const works = new FakeWorks(desired([desiredAgent({ generation: 8, applyNow: false })]));

    await makeReconciler(cluster, works).reconcileOnce();
    expect(cluster.calls).toEqual([]);
    expect(works.getClaudeSecret).not.toHaveBeenCalled();
  });

  describe('미뤄 둔 generation 과 모델 연결 교체(WP-1515)', () => {
    // 사람이 AI 계정을 바꾸면 Works 가 generation 을 올리고(apply_mode IDLE) 모델 연결 version 도 바뀐다.
    // 일하는 중(applyNow=false)이면 Pod 는 그 generation 과 함께 쉴 때 가고, Secret 만 새 값으로 먼저 고친다.
    const claude58 = (overrides: Partial<RunnerDesiredAgent> = {}) =>
      desiredAgent({
        secrets: [desiredAgent().secrets[0]!, { name: 'claude', source: 'WORKS', version: 58, rotateAfter: null }],
        ...overrides,
      });

    it('deletesPodWhenGenerationSameAndClaudeVersionChanges', async () => {
      const cluster = new FakeCluster();
      seedRunningAgent(cluster, desiredAgent());
      // 키 교체(원문 교체) — generation 은 그대로라 applyNow 와 무관하게 바로 다시 만든다(기존 동작)
      const works = new FakeWorks(desired([claude58({ applyNow: false })]));
      works.getClaudeSecret.mockResolvedValue({ version: 58, provider: 'anthropic', payload: 'sk-ant-new' });

      await makeReconciler(cluster, works).reconcileOnce();
      expect(cluster.calls).toEqual(['apply Secret/agent-42', 'delete Pod/agent-42']);
    });

    it('keepsPodButUpdatesSecretWhenGenerationPendingAndApplyNowFalse', async () => {
      const cluster = new FakeCluster();
      seedRunningAgent(cluster, desiredAgent());
      // Pod 는 generation 7, desired 는 8 — 사람이 계정을 바꿨고 AI 는 일하는 중
      const works = new FakeWorks(desired([claude58({ generation: 8, applyNow: false })]));
      works.getClaudeSecret.mockResolvedValue({ version: 58, provider: 'anthropic', payload: 'sk-ant-new' });

      await makeReconciler(cluster, works).reconcileOnce();
      expect(cluster.calls).toEqual(['apply Secret/agent-42']);
      expect(cluster.get<V1Pod>('Pod', 'agent-42')?.metadata?.labels?.['genia.works/generation']).toBe('7');
      expect(cluster.get<V1Secret>('Secret', 'agent-42')?.metadata?.annotations?.['genia.works/claude-version']).toBe('58');
      expect(decodeSecret(cluster, 'agent-42')['claude-token']).toBe('sk-ant-new');
    });

    it('keepsPodWithoutGenerationLabelWhenApplyNowFalse', async () => {
      const cluster = new FakeCluster();
      seedRunningAgent(cluster, desiredAgent());
      // generation 라벨이 없는 옛 Pod — plan.ts 처럼 다른 generation 으로 보아 applyNow 규칙을 따른다
      delete cluster.get<V1Pod>('Pod', 'agent-42')!.metadata!.labels!['genia.works/generation'];
      const works = new FakeWorks(desired([claude58({ applyNow: false })]));
      works.getClaudeSecret.mockResolvedValue({ version: 58, provider: 'anthropic', payload: 'sk-ant-new' });

      await makeReconciler(cluster, works).reconcileOnce();
      expect(cluster.calls).toEqual(['apply Secret/agent-42']);
    });

    it('recreatesPodWhenGenerationPendingAndApplyNowTrue', async () => {
      const cluster = new FakeCluster();
      seedRunningAgent(cluster, desiredAgent());
      // 쉬는 때가 됨(applyNow=true) — 미뤄 둔 generation 과 새 계정이 함께 적용된다
      const works = new FakeWorks(desired([claude58({ generation: 8, applyNow: true })]));
      works.getClaudeSecret.mockResolvedValue({ version: 58, provider: 'anthropic', payload: 'sk-ant-new' });
      const r = makeReconciler(cluster, works);

      await r.reconcileOnce();
      expect(cluster.calls).toEqual(['apply Secret/agent-42', 'delete Pod/agent-42']);

      cluster.finishPodDeletion('agent-42');
      cluster.calls.length = 0;
      await r.reconcileOnce();
      expect(cluster.calls).toEqual(['apply ConfigMap/agent-42', 'apply Pod/agent-42']);
      const pod = cluster.get<V1Pod>('Pod', 'agent-42');
      expect(pod?.metadata?.labels?.['genia.works/generation']).toBe('8');
      expect(pod?.metadata?.annotations?.['genia.works/claude-version']).toBe('58');
    });
  });

  describe('로그인 정보(WP-1296)', () => {
    const LOGIN_PAYLOAD = '{"tokens":{"access_token":"fake-login-secret-value"}}';
    /** 기본 AI(claude·repos 는 seed 와 같아 안 흔들림)에 login 참조를 더한 AI. */
    const loginAgent = (version: number | null | 'none') =>
      desiredAgent({
        secrets: [
          ...desiredAgent().secrets,
          ...(version === 'none' ? [] : [{ name: 'login', source: 'WORKS' as const, version, rotateAfter: null }]),
        ],
      });
    const withLoginSecret = (works: FakeWorks, version = 88) =>
      works.getLoginSecret.mockResolvedValue({ version, provider: 'genia', payload: LOGIN_PAYLOAD });

    it('fetchesLoginForNewAgentAndStoresKeyAnnotationAndPodMount', async () => {
      const cluster = new FakeCluster();
      const logs: unknown[] = [];
      const agent = desiredAgent({
        secrets: [
          { name: 'agent-key', source: 'WORKS', version: null, rotateAfter: null },
          { name: 'login', source: 'WORKS', version: 88, rotateAfter: null },
        ],
      });
      const works = new FakeWorks(desired([agent]));
      withLoginSecret(works);
      await makeReconciler(cluster, works, logs).reconcileOnce();

      expect(works.getLoginSecret).toHaveBeenCalledWith(42, undefined);
      // claude 참조가 없으니 모델 연결은 건드리지 않는다(provider 검사도 없다)
      expect(works.getClaudeSecret).not.toHaveBeenCalled();
      expect(decodeSecret(cluster, 'agent-42')['login-info']).toBe(LOGIN_PAYLOAD);
      expect(cluster.get<V1Secret>('Secret', 'agent-42')?.metadata?.annotations?.['genia.works/login-version']).toBe('88');
      const pod = cluster.get<V1Pod>('Pod', 'agent-42')!;
      expect(pod.metadata?.annotations?.['genia.works/login-version']).toBe('88');
      const agentContainer = pod.spec?.containers.find((c) => c.name === 'agent');
      expect(agentContainer?.volumeMounts).toContainEqual({ name: 'agent-secret', mountPath: '/run/genia/login-info', subPath: 'login-info', readOnly: true });
      expect(agentContainer?.env).toContainEqual({ name: 'GENIA_LOGIN_VERSION', value: '88' });
      // 원문은 어떤 로그에도 남지 않는다
      expect(JSON.stringify(logs)).not.toContain('fake-login-secret-value');
    });

    it('clearsLoginKeyAndAnnotationWhenServerReturnsNotFound', async () => {
      const cluster = new FakeCluster();
      seedRunningAgent(cluster, loginAgent(89), ctx.locationId, '88');
      // 받으러 간 사이 연결이 없어짐(404 → null) — 지우고, 값 → 없음 이라 Pod 도 다시 만든다
      const works = new FakeWorks(desired([loginAgent(89)]));
      works.getLoginSecret.mockResolvedValue(null);
      await makeReconciler(cluster, works).reconcileOnce();

      expect(decodeSecret(cluster, 'agent-42')['login-info']).toBeUndefined();
      // desired 의 버전은 적어 둔다 — desired 가 다시 바뀔 때까지 회차마다 다시 받으러 가지 않게
      expect(cluster.get<V1Secret>('Secret', 'agent-42')?.metadata?.annotations?.['genia.works/login-version']).toBe('89');
      expect(cluster.calls).toContain('delete Pod/agent-42');

      // 다음 회차(옛 Pod 가 사라진 뒤) — 다시 받지 않고, 새 Pod 에는 로그인 정보를 꽂지 않는다
      cluster.instantPodDelete = true;
      await cluster.delete('Pod', 'agent-42');
      works.getLoginSecret.mockClear();
      await makeReconciler(cluster, works).reconcileOnce();
      expect(works.getLoginSecret).not.toHaveBeenCalled();
      const pod = cluster.get<V1Pod>('Pod', 'agent-42');
      expect(pod?.metadata?.deletionTimestamp).toBeUndefined();
      expect(pod).toBeDefined();
      expect(pod?.metadata?.annotations?.['genia.works/login-version']).toBeUndefined();
      expect(JSON.stringify(pod?.spec)).not.toContain('login-info');
    });

    it('recreatesRunningPodWhenLoginVersionChanges', async () => {
      const cluster = new FakeCluster();
      const logs: unknown[] = [];
      seedRunningAgent(cluster, loginAgent(88), ctx.locationId, '88');
      // 관리자가 로그인 정보를 다시 등록 — generation 은 그대로, applyNow=false 라도 바로 다시 만든다
      const agent = { ...loginAgent(89), applyNow: false };
      const works = new FakeWorks(desired([agent]));
      withLoginSecret(works, 89);
      const r = makeReconciler(cluster, works, logs);

      const first = await r.reconcileOnce();
      expect(cluster.calls).toEqual(['apply Secret/agent-42', 'delete Pod/agent-42']);
      expect(first.retry).toBe('wait');
      expect(decodeSecret(cluster, 'agent-42')['login-info']).toBe(LOGIN_PAYLOAD);

      cluster.finishPodDeletion('agent-42');
      cluster.calls.length = 0;
      await r.reconcileOnce();
      expect(cluster.calls).toEqual(['apply ConfigMap/agent-42', 'apply Pod/agent-42']);
      expect(cluster.get<V1Pod>('Pod', 'agent-42')?.metadata?.annotations?.['genia.works/login-version']).toBe('89');
      expect(works.issueAgentKey).not.toHaveBeenCalled();
      expect(JSON.stringify(logs)).not.toContain('fake-login-secret-value');
    });

    it('refreshesOnlySecretWhenOnlyLoginRevisionChanges', async () => {
      const cluster = new FakeCluster();
      const logs: unknown[] = [];
      seedRunningAgent(cluster, loginAgent(88), ctx.locationId, '88');
      // 옛 Secret 은 revision 3 으로 기록 — 서버가 갱신해 4 가 됨(loginVersion 은 그대로)
      const seeded = cluster.get<V1Secret>('Secret', 'agent-42')!;
      seeded.metadata!.annotations!['genia.works/login-revision'] = '3';
      const agent = { ...loginAgent(88), loginRevision: 4 };
      const works = new FakeWorks(desired([agent]));
      withLoginSecret(works, 88);
      await makeReconciler(cluster, works, logs).reconcileOnce();

      expect(works.getLoginSecret).toHaveBeenCalledWith(42, undefined);
      expect(cluster.calls).toEqual(['apply Secret/agent-42']);
      expect(cluster.calls).not.toContain('delete Pod/agent-42');
      expect(decodeSecret(cluster, 'agent-42')['login-info']).toBe(LOGIN_PAYLOAD);
      const ann = cluster.get<V1Secret>('Secret', 'agent-42')?.metadata?.annotations;
      expect(ann?.['genia.works/login-revision']).toBe('4');
      expect(ann?.['genia.works/login-version']).toBe('88');
      expect(JSON.stringify(logs)).not.toContain('fake-login-secret-value');

      // 다음 회차 — revision 이 같으니 다시 받지 않는다
      works.getLoginSecret.mockClear();
      cluster.calls.length = 0;
      await makeReconciler(cluster, works, logs).reconcileOnce();
      expect(works.getLoginSecret).not.toHaveBeenCalled();
      expect(cluster.calls).toEqual([]);
    });

    it('keepsLoginAndPodWhenRevisionOnlyRefetchReturnsNotFound', async () => {
      const cluster = new FakeCluster();
      const logs: unknown[] = [];
      seedRunningAgent(cluster, loginAgent(88), ctx.locationId, '88');
      const seeded = cluster.get<V1Secret>('Secret', 'agent-42')!;
      seeded.metadata!.annotations!['genia.works/login-revision'] = '3';
      // version 은 그대로, revision 만 오름 — 그런데 받으러 가니 404(복호화 실패·일시 불일치)
      const agent = { ...loginAgent(88), loginRevision: 4 };
      const works = new FakeWorks(desired([agent]));
      works.getLoginSecret.mockResolvedValue(null);
      await makeReconciler(cluster, works, logs).reconcileOnce();

      // 옛 로그인 정보·version·revision 은 그대로 두고 Pod 도 건드리지 않는다(경고만 남긴다)
      expect(decodeSecret(cluster, 'agent-42')['login-info']).toBe('{"old":true}');
      const ann = cluster.get<V1Secret>('Secret', 'agent-42')?.metadata?.annotations;
      expect(ann?.['genia.works/login-version']).toBe('88');
      expect(ann?.['genia.works/login-revision']).toBe('3');
      expect(cluster.calls).not.toContain('delete Pod/agent-42');
      expect(cluster.calls).toEqual([]);
      expect(JSON.stringify(logs)).toContain('로그인 정보를 다시 받지 못해');

      // 다음 회차 — revision 기록이 그대로라 다시 받으러 가고, 이번엔 받으면 Secret 만 바꾼다
      withLoginSecret(works, 88);
      works.getLoginSecret.mockClear();
      await makeReconciler(cluster, works, logs).reconcileOnce();
      expect(works.getLoginSecret).toHaveBeenCalledWith(42, undefined);
      expect(decodeSecret(cluster, 'agent-42')['login-info']).toBe(LOGIN_PAYLOAD);
      expect(cluster.get<V1Secret>('Secret', 'agent-42')?.metadata?.annotations?.['genia.works/login-revision']).toBe('4');
      expect(cluster.calls).not.toContain('delete Pod/agent-42');
    });

    it('recreatesPodWhenLoginVersionChangesEvenWithRevision', async () => {
      const cluster = new FakeCluster();
      seedRunningAgent(cluster, loginAgent(88), ctx.locationId, '88');
      const agent = { ...loginAgent(89), loginRevision: 1 };
      const works = new FakeWorks(desired([agent]));
      withLoginSecret(works, 89);
      await makeReconciler(cluster, works).reconcileOnce();

      expect(cluster.calls).toEqual(['apply Secret/agent-42', 'delete Pod/agent-42']);
      expect(cluster.get<V1Secret>('Secret', 'agent-42')?.metadata?.annotations?.['genia.works/login-revision']).toBe('1');
    });

    it('recreatesPodWhenLoginVersionBecomesNull', async () => {
      const cluster = new FakeCluster();
      seedRunningAgent(cluster, loginAgent(88), ctx.locationId, '88');
      // 연결이 지워지거나 템플릿 계정과 다른 종류로 바뀜(version null) — 받을 것이 없고 값 → 없음 이라 다시 만든다
      const works = new FakeWorks(desired([loginAgent(null)]));
      await makeReconciler(cluster, works).reconcileOnce();

      expect(works.getLoginSecret).not.toHaveBeenCalled();
      expect(cluster.calls).toEqual(['apply Secret/agent-42', 'delete Pod/agent-42']);
      expect(decodeSecret(cluster, 'agent-42')['login-info']).toBeUndefined();
    });

    it('recreatesPodWhenLoginAppearsOnPodWithoutIt', async () => {
      const cluster = new FakeCluster();
      seedRunningAgent(cluster, loginAgent('none'));
      // 없음 → 값
      const works = new FakeWorks(desired([loginAgent(88)]));
      withLoginSecret(works);
      await makeReconciler(cluster, works).reconcileOnce();
      expect(cluster.calls).toEqual(['apply Secret/agent-42', 'delete Pod/agent-42']);
    });

    it('keepsPodWhenLoginVersionSame', async () => {
      const cluster = new FakeCluster();
      seedRunningAgent(cluster, loginAgent(88), ctx.locationId, '88');
      const works = new FakeWorks(desired([loginAgent(88)]));
      await makeReconciler(cluster, works).reconcileOnce();
      expect(cluster.calls).toEqual([]);
      expect(works.getLoginSecret).not.toHaveBeenCalled();
    });

    it('keepsOldLoginAndStillWritesAgentKeyWhenFetchFails', async () => {
      const cluster = new FakeCluster();
      const logs: unknown[] = [];
      seedRunningAgent(cluster, loginAgent(88), ctx.locationId, '88');
      const agent = { ...loginAgent(89), secrets: [{ ...loginAgent(89).secrets[0]!, version: null }, ...loginAgent(89).secrets.slice(1)] };
      const works = new FakeWorks(desired([agent]));
      works.getLoginSecret.mockRejectedValue(new Error('boom'));
      await makeReconciler(cluster, works, logs).reconcileOnce();

      // 새 AI 키는 적고(받으면 곧 교체라 다시 받지 않게), 옛 로그인 정보·Pod 는 그대로
      expect(cluster.get<V1Secret>('Secret', 'agent-42')?.metadata?.annotations?.['genia.works/agent-key-id']).toBe('942');
      expect(decodeSecret(cluster, 'agent-42')['login-info']).toBe('{"old":true}');
      expect(cluster.calls).not.toContain('delete Pod/agent-42');
    });

    it('doesNotRecreateForLoginChangeWhenImageNowDisallowed', async () => {
      const cluster = new FakeCluster();
      seedRunningAgent(cluster, loginAgent(88), ctx.locationId, '88');
      const works = new FakeWorks(desired([{ ...loginAgent(89), image: 'ghcr.io/evil/miner:3' }]));
      withLoginSecret(works, 89);
      await makeReconciler(cluster, works).reconcileOnce();
      expect(cluster.calls).not.toContain('delete Pod/agent-42');
    });
  });

  describe('저장소 토큰(WP-1268)', () => {
    const withRepos = (agent: RunnerDesiredAgent, version: number | null | 'none') => ({
      ...agent,
      secrets: [
        ...agent.secrets.filter((x) => x.name !== 'repos'),
        ...(version === 'none' ? [] : [{ name: 'repos', source: 'WORKS' as const, version, rotateAfter: null }]),
      ],
    });
    /** agent-key·claude 는 이미 받은 상태로 둔 새 AI(repos 만 아직) — 키 교체 호출이 섞이지 않게. */
    const freshAgent = (id = 42) =>
      desiredAgent({
        agentUserId: id,
        secrets: [
          { name: 'agent-key', source: 'WORKS', version: null, rotateAfter: null },
          { name: 'claude', source: 'WORKS', version: 57, rotateAfter: null },
          { name: 'repos', source: 'WORKS', version: 1730505600000, rotateAfter: null },
        ],
      });

    it('fetchesReposForNewAgentAndWritesKeysAnnotationsAndPodVolume', async () => {
      const cluster = new FakeCluster();
      const works = new FakeWorks(desired([freshAgent()]));
      works.getRepoSecrets.mockResolvedValue({
        version: 1730505600000,
        tokens: [
          { kind: 'GITHUB', host: 'github.com', token: 'ghp_aaaaaaaaaaaaaaaa' },
          { kind: 'GITLAB', host: 'gitlab.iacloud.kr', token: 'glpat_bbbbbbbbbbbbbbbb' },
        ],
      });
      await makeReconciler(cluster, works).reconcileOnce();

      expect(decodeSecret(cluster, 'agent-42')).toMatchObject({
        'repo-github-github.com': 'ghp_aaaaaaaaaaaaaaaa',
        'repo-gitlab-gitlab.iacloud.kr': 'glpat_bbbbbbbbbbbbbbbb',
      });
      const ann = cluster.get<V1Secret>('Secret', 'agent-42')?.metadata?.annotations;
      expect(ann?.['genia.works/repos-version']).toBe('1730505600000');
      expect(ann?.['genia.works/repo-hosts']).toBe('GITHUB:github.com,GITLAB:gitlab.iacloud.kr');
      const pod = cluster.get<V1Pod>('Pod', 'agent-42');
      expect(pod?.metadata?.annotations?.['genia.works/repos-version']).toBe('1730505600000');
      expect(pod?.spec?.volumes?.find((v) => v.name === 'repo-tokens')?.secret?.items).toEqual([
        { key: 'repo-github-github.com', path: 'github/github.com' },
        { key: 'repo-gitlab-gitlab.iacloud.kr', path: 'gitlab/gitlab.iacloud.kr' },
      ]);
    });

    it('doesNotRefetchReposWhenVersionSameEvenAfterRunnerRestart', async () => {
      const cluster = new FakeCluster();
      seedRunningAgent(cluster, desiredAgent());
      const works = new FakeWorks(desired([desiredAgent()]));
      await makeReconciler(cluster, works).reconcileOnce();
      await makeReconciler(cluster, works).reconcileOnce();
      expect(works.getRepoSecrets).not.toHaveBeenCalled();
      expect(cluster.calls).toEqual([]);
    });

    it('refetchesReposAndRecreatesPodWhenVersionChanges', async () => {
      const cluster = new FakeCluster();
      seedRunningAgent(cluster, desiredAgent());
      // 토큰 교체 — generation 은 그대로, applyNow=false 라도 gh 로그인을 새로 하려면 Pod 를 다시 만들어야 한다
      const works = new FakeWorks(desired([withRepos(desiredAgent({ applyNow: false }), 1730509999999)]));
      works.getRepoSecrets.mockResolvedValue({
        version: 1730509999999,
        tokens: [{ kind: 'GITHUB', host: 'ghe.example.com', token: 'ghp_newnewnewnewnew1' }],
      });
      const r = makeReconciler(cluster, works);

      const first = await r.reconcileOnce();
      expect(works.getRepoSecrets).toHaveBeenCalledTimes(1);
      expect(cluster.calls).toEqual(['apply Secret/agent-42', 'delete Pod/agent-42']);
      expect(first.retry).toBe('wait');
      // 빠진 host(github.com)의 키는 지운다
      const data = decodeSecret(cluster, 'agent-42');
      expect(data['repo-github-ghe.example.com']).toBe('ghp_newnewnewnewnew1');
      expect(data['repo-github-github.com']).toBeUndefined();

      cluster.finishPodDeletion('agent-42');
      cluster.calls.length = 0;
      await r.reconcileOnce();
      expect(cluster.calls).toEqual(['apply ConfigMap/agent-42', 'apply Pod/agent-42']);
      expect(cluster.get<V1Pod>('Pod', 'agent-42')?.metadata?.annotations?.['genia.works/repos-version']).toBe('1730509999999');
    });

    it.each([
      ['refGone', 'none'],
      ['versionNull', null],
    ] as const)('clearsRepoKeysAndAnnotationsWhen_%s', async (_name, version) => {
      const cluster = new FakeCluster();
      seedRunningAgent(cluster, desiredAgent());
      const works = new FakeWorks(desired([withRepos(desiredAgent(), version)]));
      await makeReconciler(cluster, works).reconcileOnce();

      expect(works.getRepoSecrets).not.toHaveBeenCalled();
      expect(Object.keys(decodeSecret(cluster, 'agent-42')).filter((k) => k.startsWith('repo-'))).toEqual([]);
      const ann = cluster.get<V1Secret>('Secret', 'agent-42')?.metadata?.annotations ?? {};
      expect(ann['genia.works/repos-version']).toBeUndefined();
      expect(ann['genia.works/repo-hosts']).toBeUndefined();
      // 토큰이 사라졌으니 Pod 도 다시 만든다(gh 로그인 제거)
      expect(cluster.calls).toContain('delete Pod/agent-42');
    });

    it('recordsDesiredVersionWhenTokensVanishedBeforeFetch_soItDoesNotRefetchEveryRound', async () => {
      const cluster = new FakeCluster();
      seedRunningAgent(cluster, desiredAgent());
      // desired 는 버전 99 를 냈지만 받으러 간 사이 모두 폐기됨 — 응답은 version null
      const works = new FakeWorks(desired([withRepos(desiredAgent(), 99)]));
      works.getRepoSecrets.mockResolvedValue({ version: null, tokens: [] });
      const r = makeReconciler(cluster, works);
      await r.reconcileOnce();
      await r.reconcileOnce();

      expect(works.getRepoSecrets).toHaveBeenCalledTimes(1);
      expect(cluster.get<V1Secret>('Secret', 'agent-42')?.metadata?.annotations?.['genia.works/repos-version']).toBe('99');
    });

    it('givesEachAgentItsOwnTokens', async () => {
      const cluster = new FakeCluster();
      const works = new FakeWorks(desired([freshAgent(42), freshAgent(43)]));
      works.getRepoSecrets.mockImplementation(async (id: number) => ({
        version: 1730505600000,
        tokens: [{ kind: 'GITHUB' as const, host: 'github.com', token: `ghp_agent${id}_xxxxxxxxxxxx` }],
      }));
      await makeReconciler(cluster, works).reconcileOnce();
      expect(decodeSecret(cluster, 'agent-42')['repo-github-github.com']).toBe('ghp_agent42_xxxxxxxxxxxx');
      expect(decodeSecret(cluster, 'agent-43')['repo-github-github.com']).toBe('ghp_agent43_xxxxxxxxxxxx');
    });

    it('neverLogsTokenPlaintext', async () => {
      const cluster = new FakeCluster();
      const logs: unknown[] = [];
      const works = new FakeWorks(desired([freshAgent()]));
      works.getRepoSecrets.mockResolvedValue({
        version: 1730505600000,
        tokens: [{ kind: 'GITHUB', host: 'github.com', token: 'ghp_SECRETSECRETSECRET' }],
      });
      await makeReconciler(cluster, works, logs).reconcileOnce();
      expect(JSON.stringify(logs)).not.toContain('ghp_SECRETSECRETSECRET');
    });

    it('createsNoPodWhenReposFetchFailsForNewAgent', async () => {
      const cluster = new FakeCluster();
      const works = new FakeWorks(desired([freshAgent()]));
      works.getRepoSecrets.mockRejectedValue(new Error('boom'));
      const r = await makeReconciler(cluster, works).reconcileOnce();
      expect(cluster.get('Pod', 'agent-42')).toBeUndefined();
      expect(r.retry).toBeDefined();
    });
  });

  it('doesNotRecreateForClaudeChangeWhenImageNowDisallowed', async () => {
    const cluster = new FakeCluster();
    seedRunningAgent(cluster, desiredAgent());
    const agent = desiredAgent({
      image: 'ghcr.io/evil/miner:3',
      secrets: [desiredAgent().secrets[0]!, { name: 'claude', source: 'WORKS', version: 58, rotateAfter: null }],
    });
    const works = new FakeWorks(desired([agent]));
    await makeReconciler(cluster, works).reconcileOnce();
    // 지웠다가 다시 못 만드는 일이 없게 — 멀쩡한 Pod 를 그대로 둔다
    expect(cluster.calls).not.toContain('delete Pod/agent-42');
  });

  it('ignoresResourcesOfOtherLocationInSameNamespace', async () => {
    const cluster = new FakeCluster();
    // 같은 네임스페이스에 위치 9 의 runner 가 만든 AI 50 과 AI 42 가 있다
    seedRunningAgent(cluster, desiredAgent({ agentUserId: 50 }), 9);
    seedRunningAgent(cluster, desiredAgent({ agentUserId: 42 }), 9);
    // 이 runner(위치 3)는 50 을 모르고, 42 를 띄우려 한다
    const works = new FakeWorks(desired([desiredAgent({ agentUserId: 42 })]));
    const r = makeReconciler(cluster, works);

    await r.reconcileOnce();
    // 남의 위치 리소스는 지우지도 덮어쓰지도 않는다
    expect(cluster.calls).toEqual([]);
    expect(works.issueAgentKey).not.toHaveBeenCalled();
    expect(cluster.objects.size).toBe(8);

    await r.reportObserved();
    // 50 은 보고에 없고, 42 는 이름 충돌로 FAILED
    expect(works.reportObserved.mock.calls.at(-1)?.[0]).toEqual([
      expect.objectContaining({ agentUserId: 42, phase: 'FAILED', message: expect.stringContaining('agent-42') }),
    ]);
  });

  it('batchesStoppedReportsOncePerRound', async () => {
    const cluster = new FakeCluster();
    cluster.instantPodDelete = true;
    for (const id of [3, 1, 2]) seedRunningAgent(cluster, desiredAgent({ agentUserId: id }));
    const works = new FakeWorks(desired([]));
    const r = makeReconciler(cluster, works);

    // 1회차 — 세 AI 의 Pod·PVC·Secret 을 지운다(Pod 는 바로 사라짐), STOPPED 는 아직 보내지 않는다
    await r.reconcileOnce();
    expect(works.reportObserved).not.toHaveBeenCalled();

    // 2회차 — STOPPED 셋을 한 번에(id 순) 보내고 ConfigMap 을 모두 지운다
    const second = await r.reconcileOnce();
    expect(works.reportObserved).toHaveBeenCalledTimes(1);
    expect(works.reportObserved.mock.calls[0]?.[0]?.map((a) => [a.agentUserId, a.phase])).toEqual([
      [1, 'STOPPED'],
      [2, 'STOPPED'],
      [3, 'STOPPED'],
    ]);
    expect(cluster.objects.size).toBe(0);
    expect(second.retry).toBeUndefined();
  });

  it('doesNotRepeatStoppedWhilePvcTerminating', async () => {
    const cluster = new FakeCluster();
    cluster.lingeringPvcDelete = true;
    seedRunningAgent(cluster, desiredAgent());
    const works = new FakeWorks(desired([]));
    const r = makeReconciler(cluster, works);

    // 1회차 — Pod·PVC·Secret 삭제(Pod·PVC 는 지우는 중이 된다)
    await r.reconcileOnce();
    // Pod 가 지워지는 동안 PVC·Secret 삭제를 다시 내지 않는다
    cluster.calls.length = 0;
    await r.reconcileOnce();
    expect(cluster.calls).toEqual([]);

    // Pod 가 사라짐 — STOPPED 를 한 번 보내고 ConfigMap 을 지운다
    cluster.finishPodDeletion('agent-42');
    cluster.calls.length = 0;
    await r.reconcileOnce();
    expect(cluster.calls).toEqual(['delete ConfigMap/agent-42']);
    expect(works.reportObserved).toHaveBeenCalledTimes(1);

    // PVC 는 아직 Terminating — 삭제도 STOPPED 도 다시 보내지 않는다
    cluster.calls.length = 0;
    await r.reconcileOnce();
    await r.reconcileOnce();
    expect(cluster.calls).toEqual([]);
    expect(works.reportObserved).toHaveBeenCalledTimes(1);
  });

  it('reportsObservedForDesiredAndStoppingAgentsWithMetrics', async () => {
    const cluster = new FakeCluster();
    const running = desiredAgent({ agentUserId: 1 });
    seedRunningAgent(cluster, running);
    seedRunningAgent(cluster, desiredAgent({ agentUserId: 2 }));
    cluster.metrics.set('agent-1', { cpuMillicores: 1200, memoryBytes: 3221225472 });
    const works = new FakeWorks(desired([running]));
    const r = makeReconciler(cluster, works);
    await r.reconcileOnce(); // 2 는 지우는 중이 된다

    await r.reportObserved();
    const sent = works.reportObserved.mock.calls.at(-1)?.[0] ?? [];
    expect(sent).toEqual([
      expect.objectContaining({ agentUserId: 1, observedGeneration: 7, phase: 'STARTING', cpuMillicores: 1200, memoryBytes: 3221225472 }),
      expect.objectContaining({ agentUserId: 2, phase: 'STOPPING' }),
    ]);

    // 조회되면 사용량을 잴 수 있다고 함께 보낸다
    expect(works.reportObserved.mock.calls.at(-1)?.[1]).toBe(true);

    // 일시 오류여도 보고는 나가고, 잴 수 있는지는 모름(보내지 않음)
    cluster.failMetrics = true;
    await r.reportObserved();
    expect(works.reportObserved.mock.calls.at(-1)?.[0]?.[0]).toMatchObject({ agentUserId: 1, cpuMillicores: null });
    expect(works.reportObserved.mock.calls.at(-1)?.[1]).toBeUndefined();
  });

  it('reportsMetricsUnavailableWhenMetricsApiMissing', async () => {
    const cluster = new FakeCluster();
    cluster.missingMetricsApi = true;
    const works = new FakeWorks(desired([]));
    const r = makeReconciler(cluster, works);
    await r.reconcileOnce();
    await r.reportObserved();
    // AI 가 없어도 위치의 「잴 수 없음」은 알린다
    expect(works.reportObserved).toHaveBeenCalledWith([], false, undefined);
  });

  it('sendsEmptyObservedListToStayConnected', async () => {
    const cluster = new FakeCluster();
    const works = new FakeWorks(desired([]));
    const r = makeReconciler(cluster, works);
    await r.reconcileOnce();
    await r.reportObserved();
    expect(works.reportObserved).toHaveBeenCalledWith([], true, undefined);
  });

  describe('ServiceAccount 허용 목록(WP-2135)', () => {
    it('restartWithUnchangedAllowlistKeepsPod', async () => {
      // 허용 목록대로 떠 있는 Pod 는 runner 가 다시 떠도 건드리지 않는다
      const cluster = new FakeCluster();
      const agent = desiredAgent();
      const cfg = runnerConfig({ serviceAccounts: { 42: 'deploy-bot' } });
      const { pod } = buildAgentResources(agent, ctx, cfg, { claudeVersion: '57', repos: REPO_MOUNT });
      seedRunningAgent(cluster, agent);
      cluster.seed(pod);
      await makeReconciler(cluster, new FakeWorks(desired([agent])), [], cfg).reconcileOnce();
      expect(cluster.calls).toEqual([]);
    });

    it('addingAgentToAllowlistRecreatesPodWithServiceAccount', async () => {
      // Helm 값만 바뀜 — generation 은 그대로라 기록(어노테이션)으로 알아채 Pod 를 다시 만든다
      const cluster = new FakeCluster();
      const agent = desiredAgent();
      seedRunningAgent(cluster, agent);
      const r = makeReconciler(cluster, new FakeWorks(desired([agent])), [], runnerConfig({ serviceAccounts: { 42: 'deploy-bot' } }));

      const first = await r.reconcileOnce();
      expect(cluster.calls).toEqual(['delete Pod/agent-42']);
      expect(first.retry).toBe('wait');

      cluster.finishPodDeletion('agent-42');
      cluster.calls.length = 0;
      await r.reconcileOnce();
      expect(cluster.calls).toEqual(['apply ConfigMap/agent-42', 'apply Pod/agent-42']);
      const pod = cluster.get<V1Pod>('Pod', 'agent-42');
      expect(pod?.spec?.serviceAccountName).toBe('deploy-bot');
      expect(pod?.metadata?.annotations?.['genia.works/service-account']).toBe('deploy-bot');
    });

    it('removingAgentFromAllowlistRecreatesPodEvenWithPendingGeneration', async () => {
      // 권한 회수는 쉴 때까지 미루지 않는다 — 미뤄 둔 generation(applyNow=false)이 있어도 바로 간다
      const cluster = new FakeCluster();
      const running = desiredAgent();
      const { pod } = buildAgentResources(running, ctx, runnerConfig({ serviceAccounts: { 42: 'deploy-bot' } }), {
        claudeVersion: '57',
        repos: REPO_MOUNT,
      });
      seedRunningAgent(cluster, running);
      cluster.seed(pod);
      const pending = desiredAgent({ generation: running.generation + 1, applyNow: false });

      await makeReconciler(cluster, new FakeWorks(desired([pending]))).reconcileOnce();
      expect(cluster.calls).toEqual(['delete Pod/agent-42']);
    });
  });

  describe('쿼터 수용량 보고(WP-1819)', () => {
    const cfg = () => runnerConfig({ quotaName: 'agent-runner' });
    /** 이 AI 의 실제 Pod 요청량 — runner 가 띄우는 Pod 와 같은 경로(buildAgentResources)로 만든다. */
    const perPod = (a: RunnerDesiredAgent) => {
      const { pod, pvc } = buildAgentResources(a, ctx, cfg());
      return podRequests(pod, pvc);
    };
    const lastQuota = (works: FakeWorks) => works.reportObserved.mock.calls.at(-1)?.[2];

    it('reportsCapacityFromLargestDesiredPod', async () => {
      const cluster = new FakeCluster();
      const small = desiredAgent({ agentUserId: 1 });
      const big = desiredAgent({ agentUserId: 2, resources: { ...desiredAgent().resources, cpuRequest: '6', memoryRequest: '12Gi' } });
      const cpu = perPod(big).cpuMillicores;
      expect(cpu).toBeGreaterThan(perPod(small).cpuMillicores);
      cluster.quotaHard = { 'requests.cpu': '40', 'requests.memory': '640Gi', persistentvolumeclaims: '100' };
      const works = new FakeWorks(desired([small, big]));
      const r = makeReconciler(cluster, works, [], cfg());
      await r.reconcileOnce();
      await r.reportObserved();
      expect(cluster.quotaCalls).toEqual(['agent-runner']);
      expect(lastQuota(works)).toEqual({ capacity: Math.floor(40000 / cpu) });
    });

    it('reportsNullCapacityWhenQuotaMissing', async () => {
      const cluster = new FakeCluster();
      cluster.quotaHard = null;
      const works = new FakeWorks(desired([desiredAgent()]));
      const r = makeReconciler(cluster, works, [], cfg());
      await r.reconcileOnce();
      await r.reportObserved();
      expect(lastQuota(works)).toEqual({ capacity: null });
    });

    it.each([403, 500])('omitsQuotaOnReadError%i', async (status) => {
      const cluster = new FakeCluster();
      cluster.quotaError = new ClusterError('get', 'ResourceQuota', 'agent-runner', status);
      const works = new FakeWorks(desired([desiredAgent()]));
      const r = makeReconciler(cluster, works, [], cfg());
      await r.reconcileOnce();
      await r.reportObserved();
      expect(works.reportObserved).toHaveBeenCalled();
      expect(lastQuota(works)).toBeUndefined();
    });

    it('omitsQuotaOnNetworkError', async () => {
      const cluster = new FakeCluster();
      cluster.quotaError = new Error('ECONNRESET');
      const works = new FakeWorks(desired([desiredAgent()]));
      const r = makeReconciler(cluster, works, [], cfg());
      await r.reconcileOnce();
      await r.reportObserved();
      expect(lastQuota(works)).toBeUndefined();
    });

    it('reportsNullCapacityWithoutQuotaNameWithoutReadingQuota', async () => {
      const cluster = new FakeCluster();
      cluster.quotaHard = { 'requests.cpu': '16' };
      const works = new FakeWorks(desired([desiredAgent()]));
      const r = makeReconciler(cluster, works);
      await r.reconcileOnce();
      await r.reportObserved();
      // 차트가 쿼터를 껐다 — 읽지 않고 capacity null 로 화면의 묵은 경고를 지운다
      expect(cluster.quotaCalls).toEqual([]);
      expect(lastQuota(works)).toEqual({ capacity: null });
    });

    it('excludesBlockedAgentsFromPerPodRequest', async () => {
      const cluster = new FakeCluster();
      const small = desiredAgent({ agentUserId: 1 });
      // 허용 밖 이미지 — 띄울 수 없는 AI 라 가장 큰 요청량 계산에서 빠져야 한다
      const evil = desiredAgent({
        agentUserId: 2,
        image: 'ghcr.io/evil/agent:1',
        resources: { ...desiredAgent().resources, cpuRequest: '6', memoryRequest: '12Gi' },
      });
      cluster.quotaHard = { 'requests.cpu': '40', 'requests.memory': '640Gi', persistentvolumeclaims: '100' };
      const works = new FakeWorks(desired([small, evil]));
      const r = makeReconciler(cluster, works, [], cfg());
      await r.reconcileOnce();
      await r.reportObserved();
      const q = perPod(small);
      const expected = Math.min(Math.floor(40000 / q.cpuMillicores), Math.floor(640 * 1024 ** 3 / q.memoryBytes), 100);
      expect(lastQuota(works)).toEqual({ capacity: expected });
    });

    it('countsPvcLikeRealPodWhenExistingPvcKeepsDiskOnPvc', async () => {
      const cluster = new FakeCluster();
      const agent = desiredAgent();
      // 설정은 hostPath 지만 pvc 로 설치된 AI(PVC 가 이미 있음)는 실제 Pod 도 pvc 방식 — 수용량에도 PVC 1개로 센다
      seedRunningAgent(cluster, agent);
      cluster.quotaHard = { persistentvolumeclaims: '5' };
      const works = new FakeWorks(desired([agent]));
      const r = makeReconciler(cluster, works, [], runnerConfig({ quotaName: 'agent-runner', workDiskType: 'hostPath' }));
      await r.reconcileOnce();
      await r.reportObserved();
      expect(lastQuota(works)).toEqual({ capacity: 5 });
    });

    /** 실행 중 AI 하나를 심고(prepare 로 손질) 쿼터 hard·used 를 정해 보고된 수용량을 돌려준다. */
    const runQuota = async (
      agent: RunnerDesiredAgent,
      hard: Record<string, string>,
      used: Record<string, string>,
      prepare?: (c: FakeCluster) => void,
    ) => {
      const cluster = new FakeCluster();
      seedRunningAgent(cluster, agent);
      prepare?.(cluster);
      cluster.quotaHard = hard;
      cluster.quotaUsed = used;
      const works = new FakeWorks(desired([agent]));
      const r = makeReconciler(cluster, works, [], cfg());
      await r.reconcileOnce();
      await r.reportObserved();
      return lastQuota(works);
    };

    it('capacityIsRunningAiPlusHeadroom', async () => {
      const agent = desiredAgent();
      const cpu = perPod(agent).cpuMillicores;
      const hard = { 'requests.cpu': `${cpu * 3}m` };
      // 떠 있는 AI 1개 + 여유 floor((3cpu - 1cpu - 50m)/cpu)=1 → 2 (runner 등 50m 가 AI 몫 계산 없이 그대로 반영된다)
      expect(await runQuota(agent, hard, { 'requests.cpu': `${cpu + 50}m` })).toEqual({ capacity: 2 });
      // overhead 로 AI 하나가 요청보다 크게 센 경우도 used 만 믿는다
      expect(await runQuota(agent, hard, { 'requests.cpu': `${cpu + cpu / 2}m` })).toEqual({ capacity: 2 });
      // pods hard 2, used 2 → 떠 있는 AI 1 + 여유 0
      expect(await runQuota(agent, { pods: '2' }, { pods: '2' })).toEqual({ capacity: 1 });
      // used 가 없는 키는 hard 전체
      expect(await runQuota(agent, hard, {})).toEqual({ capacity: 3 });
    });

    it('excludesTerminatingPodsFromRunningAiCount', async () => {
      const agent = desiredAgent();
      // 떠 있는 Pod 1 + 여유 5 = 6
      expect(await runQuota(agent, { pods: '5' }, { pods: '0' })).toEqual({ capacity: 6 });
      // Terminating Pod 는 AI 수에서 뺀다 → 5
      const terminating = (c: FakeCluster) => {
        for (const o of c.objects.values()) if (o.kind === 'Pod') o.metadata = { ...o.metadata, deletionTimestamp: new Date() as never };
      };
      expect(await runQuota(agent, { pods: '5' }, { pods: '0' }, terminating)).toEqual({ capacity: 5 });
    });

    it('attachesQuotaOnlyToFirstBatch', async () => {
      const cluster = new FakeCluster();
      cluster.quotaHard = { 'requests.cpu': '40' };
      const agents = Array.from({ length: 201 }, (_, i) => desiredAgent({ agentUserId: i + 1 }));
      const works = new FakeWorks(desired(agents));
      const r = makeReconciler(cluster, works, [], cfg());
      await r.reconcileOnce();
      await r.reportObserved();
      const calls = works.reportObserved.mock.calls;
      expect(calls.length).toBeGreaterThan(1);
      expect(calls[0]?.[2]).toEqual({ capacity: expect.any(Number) });
      for (const c of calls.slice(1)) expect(c[2]).toBeUndefined();
    });

    it('omitsQuotaWhenNoDesiredAgents', async () => {
      const cluster = new FakeCluster();
      cluster.quotaHard = { 'requests.cpu': '16' };
      const works = new FakeWorks(desired([]));
      const r = makeReconciler(cluster, works, [], cfg());
      await r.reconcileOnce();
      await r.reportObserved();
      expect(cluster.quotaCalls).toEqual([]);
      expect(lastQuota(works)).toBeUndefined();
    });
  });
});

describe('클러스터 다시 보기(WP-1501)', () => {
  /** 떠 있는 AI 하나와, 한 회차를 돌려 마지막 desired 를 들고 있는 reconciler. Works 호출 수를 세려고 getDesired 를 엿본다. */
  async function runningSetup(overrides: Partial<RunnerDesiredAgent> = {}) {
    const cluster = new FakeCluster();
    const agent = desiredAgent(overrides);
    seedRunningAgent(cluster, agent);
    const works = new FakeWorks(desired([agent]));
    const getDesired = vi.spyOn(works, 'getDesired');
    const r = makeReconciler(cluster, works);
    await r.reconcileOnce();
    cluster.calls.length = 0;
    return { cluster, works, getDesired, r, podName: `agent-${agent.agentUserId}` };
  }

  it('recreatesPodDeletedOutsideRunnerOnNextReconcile', async () => {
    const { cluster, works, getDesired, r, podName } = await runningSetup();
    expect(await r.clusterNeedsReconcile()).toBe(false);

    // kubectl delete pod — 지우는 중인 동안은 기다리고(깨우지 않음), 사라지면 깨운다
    await cluster.delete('Pod', podName);
    expect(await r.clusterNeedsReconcile()).toBe(false);
    cluster.finishPodDeletion(podName);
    expect(await r.clusterNeedsReconcile()).toBe(true);
    // 다시 보기는 Works 를 부르지 않는다 — 오래된 desired 로 키를 다시 받는(=교체) 일이 없게
    expect(getDesired).toHaveBeenCalledTimes(1);
    expect(works.issueAgentKey).not.toHaveBeenCalled();

    cluster.calls.length = 0;
    await r.reconcileOnce();
    expect(cluster.calls).toContain(`apply Pod/${podName}`);
    expect(works.issueAgentKey).not.toHaveBeenCalled();
    expect(await r.clusterNeedsReconcile()).toBe(false);
  });

  it('recreatesCompletedPodOnNextReconcile', async () => {
    const { cluster, works, getDesired, r, podName } = await runningSetup();

    // 노드 재시작 뒤 Completed 로 남은 맨 Pod
    cluster.get<V1Pod>('Pod', podName)!.status = { phase: 'Succeeded' };
    expect(await r.clusterNeedsReconcile()).toBe(true);
    expect(getDesired).toHaveBeenCalledTimes(1);

    // 첫 회차는 끝난 Pod 를 지우고(15초 뒤 다시 봄), 사라진 뒤 회차가 새로 만든다
    const first = await r.reconcileOnce();
    expect(cluster.calls).toEqual([`delete Pod/${podName}`]);
    expect(first.retry).toBe('wait');
    cluster.finishPodDeletion(podName);
    cluster.calls.length = 0;
    await r.reconcileOnce();
    expect(cluster.calls).toContain(`apply Pod/${podName}`);
    expect(cluster.get<V1Pod>('Pod', podName)?.status).toBeUndefined();
    expect(works.issueAgentKey).not.toHaveBeenCalled();
  });

  it('recreatesErroredPodEvenWhenApplyNowFalse', async () => {
    const { cluster, r, podName } = await runningSetup({ applyNow: false });
    cluster.instantPodDelete = true;
    cluster.get<V1Pod>('Pod', podName)!.status = { phase: 'Failed', reason: 'Terminated' };
    expect(await r.clusterNeedsReconcile()).toBe(true);
    await r.reconcileOnce();
    await r.reconcileOnce();
    expect(cluster.calls).toEqual([`delete Pod/${podName}`, `apply ConfigMap/${podName}`, `apply Pod/${podName}`]);
  });

  it('listsOnlyPodsForCheck', async () => {
    const { cluster, r } = await runningSetup();
    cluster.lists.length = 0;
    await r.clusterNeedsReconcile();
    expect(cluster.lists).toEqual(['pods']);
  });

  it('wakesForDeletedPodEvenWithUnrelatedFailure', async () => {
    // 클러스터가 Secret 갱신을 거절함(쿼터·검증 등 — 저절로 나을 수 있는 실패) — 그 AI 의 Pod 가 지워지면 여전히 조정을 깨운다
    const { cluster, works, r, podName } = await runningSetup();
    works.getClaudeSecret.mockImplementation(async () => ({ version: 58, provider: 'anthropic', payload: 'sk-ant-new' }));
    works.desired = desired([
      desiredAgent({
        secrets: desiredAgent().secrets.map((ref) => (ref.name === 'claude' ? { ...ref, version: 58 } : ref)),
      }),
    ]);
    cluster.rejectApply = (obj) =>
      obj.kind === 'Secret' ? new ClusterError('apply', 'Secret', obj.metadata?.name ?? '', 403, 'Forbidden') : undefined;
    expect((await r.reconcileOnce()).retry).toBe('later');
    await r.reportObserved();
    expect(works.reportObserved.mock.calls.at(-1)?.[0]?.[0]).toMatchObject({ phase: 'FAILED' });

    cluster.instantPodDelete = true;
    await cluster.delete('Pod', podName);
    expect(await r.clusterNeedsReconcile()).toBe(true);
  });

  it('doesNotWakeBeforeDesiredOrForFailedAgent', async () => {
    const cluster = new FakeCluster();
    // 허용 밖 이미지 — Works 쪽이 바뀌어야 낫는다. Pod 가 없어도 간격마다 깨우지 않는다
    const agent = desiredAgent({ image: 'ghcr.io/evil/agent:1' });
    const r = makeReconciler(cluster, new FakeWorks(desired([agent])));
    expect(await r.clusterNeedsReconcile()).toBe(false);
    await r.reconcileOnce();
    expect(cluster.get('Pod', `agent-${agent.agentUserId}`)).toBeUndefined();
    expect(await r.clusterNeedsReconcile()).toBe(false);
  });
});

describe('계속 끝나는 Pod 의 간격·사유 보고(WP-1501)', () => {
  /** 시계를 움직일 수 있는 reconciler 와 떠 있는 AI 하나. Pod 삭제는 바로 끝난다(지우기 회차 → 만들기 회차). */
  async function loopSetup(overrides: Partial<RunnerDesiredAgent> = {}) {
    const cluster = new FakeCluster();
    cluster.instantPodDelete = true;
    const agent = desiredAgent(overrides);
    seedRunningAgent(cluster, agent);
    const works = new FakeWorks(desired([agent]));
    const logs: unknown[][] = [];
    const clock = { t: NOW.getTime() };
    const log = {
      info: (...a: unknown[]) => logs.push(a),
      warn: (...a: unknown[]) => logs.push(a),
      error: (...a: unknown[]) => logs.push(a),
    };
    const r = new Reconciler({ cluster, works, cfg: runnerConfig(), now: () => new Date(clock.t), log });
    await r.reconcileOnce();
    const name = `agent-${agent.agentUserId}`;
    /** 노드 압박으로 쫓겨난 것처럼 Pod 를 끝낸다. */
    const evict = () => {
      cluster.get<V1Pod>('Pod', name)!.status = { phase: 'Failed', reason: 'Evicted', message: 'low on ephemeral-storage' };
    };
    const lastObserved = () => works.reportObserved.mock.calls.at(-1)?.[0]?.find((a) => a.agentUserId === agent.agentUserId);
    return { cluster, works, r, logs, clock, name, evict, lastObserved };
  }

  it('backsOffRepeatedFinishesAndReportsFailedAfterThree', async () => {
    const { cluster, r, clock, name, evict, lastObserved } = await loopSetup();

    // 1번째 — 바로 다시 만든다
    evict();
    expect(await r.clusterNeedsReconcile()).toBe(true);
    await r.reconcileOnce();
    expect(cluster.get('Pod', name)).toBeUndefined();
    await r.reconcileOnce();
    expect(cluster.get('Pod', name)).toBeDefined();

    // 2번째 — 30초 간격 전에는 깨우지도 지우지도 않는다
    evict();
    clock.t += 10_000;
    expect(await r.clusterNeedsReconcile()).toBe(false);
    cluster.calls.length = 0;
    expect((await r.reconcileOnce()).retry).toBeUndefined();
    expect(cluster.calls).toEqual([]);
    clock.t += 20_000;
    expect(await r.clusterNeedsReconcile()).toBe(true);
    await r.reconcileOnce();
    await r.reconcileOnce();
    expect(cluster.get<V1Pod>('Pod', name)?.status).toBeUndefined();

    // 3번째 — 1분 간격. 다시 만든 뒤 관찰 보고는 FAILED + 끝난 사유
    evict();
    clock.t += 59_000;
    expect(await r.clusterNeedsReconcile()).toBe(false);
    clock.t += 1_000;
    expect(await r.clusterNeedsReconcile()).toBe(true);
    await r.reconcileOnce();
    await r.reconcileOnce();
    await r.reportObserved();
    expect(lastObserved()).toMatchObject({ phase: 'FAILED', message: expect.stringContaining('연속 3번') });
    expect(lastObserved()?.message).toContain('Evicted — low on ephemeral-storage');

    // 4번째 — 2분 간격
    evict();
    clock.t += 119_000;
    expect(await r.clusterNeedsReconcile()).toBe(false);
    clock.t += 1_000;
    expect(await r.clusterNeedsReconcile()).toBe(true);
  });

  it('resetsAfterPodStaysReadyOrGenerationChanges', async () => {
    const { cluster, works, r, clock, name, evict } = await loopSetup();
    evict();
    await r.reconcileOnce();
    await r.reconcileOnce();

    // 새 Pod 가 Ready 로 10분 떠 있었다 — 기록이 지워져 다음 끝남은 바로 다시 만든다
    clock.t += 11 * 60_000;
    cluster.get<V1Pod>('Pod', name)!.status = {
      phase: 'Running',
      conditions: [{ type: 'Ready', status: 'True', lastTransitionTime: new Date(clock.t - 10 * 60_000) }],
    };
    expect(await r.clusterNeedsReconcile()).toBe(false);
    evict();
    expect(await r.clusterNeedsReconcile()).toBe(true);
    await r.reconcileOnce();
    await r.reconcileOnce();

    // 곧바로 또 끝남 — 간격 중이지만 generation 이 바뀌면 다른 Pod 라 기록을 지우고 바로 다시 만든다
    evict();
    expect(await r.clusterNeedsReconcile()).toBe(false);
    works.desired = desired([desiredAgent({ generation: 8 })]);
    cluster.calls.length = 0;
    await r.reconcileOnce();
    expect(cluster.calls).toEqual([`delete Pod/${name}`]);
  });

  it('keepsFinishNoticeForSixHours', async () => {
    const { cluster, works, r, clock, logs, name, evict, lastObserved } = await loopSetup();
    const evictedAt = new Date(clock.t);
    evict();
    // generation 도 바뀐 Pod — 두 까닭을 함께 남긴다
    works.desired = desired([desiredAgent({ generation: 8 })]);
    cluster.calls.length = 0;
    await r.reconcileOnce();
    expect(cluster.calls).toEqual([`delete Pod/${name}`]);
    expect(logs).toContainEqual([
      '끝나 버렸고 generation 도 바뀐 Pod 를 다시 만듭니다',
      expect.objectContaining({ generation: 8, podGeneration: 7, reason: 'Evicted — low on ephemeral-storage', consecutive: 1 }),
    ]);

    // 첫 보고·두 번째 보고 모두 끝난 사유와 쫓겨난 시각을 싣는다(phase 는 지금 상태)
    const message = `이전 Pod 가 끝나 다시 띄웠습니다 — Evicted — low on ephemeral-storage · ${formatNoticeTime(evictedAt)}`;
    clock.t += 60_000;
    await r.reportObserved();
    expect(lastObserved()).toMatchObject({ phase: 'STARTING', message });
    await r.reportObserved();
    expect(lastObserved()).toMatchObject({ phase: 'STARTING', message });

    // 6시간이 지나면 조용히 지운다
    clock.t = evictedAt.getTime() + RESTART_NOTICE_MS + 1_000;
    await r.reconcileOnce();
    await r.reportObserved();
    expect(lastObserved()).toMatchObject({ message: null });
  });

  it('keepsFinishNoticeAfterPodBecomesStable', async () => {
    const { cluster, r, clock, name, evict, lastObserved } = await loopSetup();
    const evictedAt = new Date(clock.t);
    evict();
    await r.reconcileOnce();
    await r.reconcileOnce();

    // 새 Pod 가 Ready 로 10분 넘게 떠 finishLoops 가 지워져도 알림은 남는다
    clock.t += 11 * 60_000;
    cluster.get<V1Pod>('Pod', name)!.status = {
      phase: 'Running',
      conditions: [{ type: 'Ready', status: 'True', lastTransitionTime: new Date(clock.t - 10 * 60_000) }],
      containerStatuses: [{ name: 'agent', ready: true, restartCount: 0, image: 'x', imageID: 'x' }],
    };
    await r.reconcileOnce();
    await r.reportObserved();
    expect(lastObserved()).toMatchObject({
      phase: 'RUNNING',
      message: `이전 Pod 가 끝나 다시 띄웠습니다 — Evicted — low on ephemeral-storage · ${formatNoticeTime(evictedAt)}`,
    });
  });

  it('dropsFinishNoticeWhenGenerationChanges', async () => {
    const { works, r, evict, lastObserved } = await loopSetup();
    evict();
    await r.reconcileOnce();
    await r.reportObserved();
    expect(lastObserved()?.message).toContain('이전 Pod 가 끝나');

    // generation 이 바뀌면 다른 Pod 라 알림을 지운다
    works.desired = desired([desiredAgent({ generation: 9 })]);
    await r.reconcileOnce();
    await r.reportObserved();
    expect(lastObserved()?.message ?? '').not.toContain('이전 Pod 가 끝나');
  });

  it('dropsFinishNoticeWhenAgentLeavesDesired', async () => {
    const { works, r, clock, evict, lastObserved } = await loopSetup();
    evict();
    await r.reconcileOnce();
    await r.reportObserved();
    expect(lastObserved()?.message).toContain('이전 Pod 가 끝나');

    // desired 에서 빠졌다 돌아와도 옛 알림은 없다
    works.desired = desired([]);
    await r.reconcileOnce();
    clock.t += 1_000;
    works.desired = desired([desiredAgent()]);
    for (let i = 0; i < 3; i++) await r.reconcileOnce();
    await r.reportObserved();
    expect(lastObserved()?.message ?? '').not.toContain('이전 Pod 가 끝나');
  });

  it('stopsReportingFinishNoticeAfterSixHours_evenBeforeCleanup', async () => {
    const { r, clock, evict, lastObserved } = await loopSetup();
    const evictedAt = clock.t;
    evict();
    await r.reconcileOnce();
    // 정리 회차(reconcileOnce) 없이 보고만 해도 6시간이 지나면 싣지 않는다
    clock.t = evictedAt + RESTART_NOTICE_MS + 1_000;
    await r.reportObserved();
    expect(lastObserved()?.message ?? '').not.toContain('이전 Pod 가 끝나');
  });

  it('failureMessageWinsOverFinishNotice', async () => {
    const { r, clock, evict, lastObserved } = await loopSetup();
    for (const wait of [0, 30_000, 60_000]) {
      clock.t += wait;
      evict();
      await r.reconcileOnce();
      await r.reconcileOnce();
    }
    await r.reportObserved();
    expect(lastObserved()).toMatchObject({ phase: 'FAILED', message: expect.stringContaining('연속 3번') });
  });

  it('containerRestartNoticeCarriesFinishNoticeToo', async () => {
    const { cluster, r, clock, name, evict, lastObserved } = await loopSetup();
    evict();
    await r.reconcileOnce();
    await r.reconcileOnce();
    // 새 Pod 의 컨테이너가 OOM 으로 다시 시작됨 — 컨테이너 알림 뒤에 끝난 Pod 알림을 함께 싣는다
    clock.t += 60_000;
    cluster.get<V1Pod>('Pod', name)!.status = {
      phase: 'Running',
      containerStatuses: [
        {
          name: 'agent',
          ready: true,
          restartCount: 1,
          image: 'x',
          imageID: 'x',
          lastState: { terminated: { reason: 'OOMKilled', exitCode: 137, finishedAt: new Date(clock.t - 1_000) } },
        },
      ],
    };
    await r.reportObserved();
    expect(lastObserved()).toMatchObject({ phase: 'RUNNING', message: expect.stringContaining('agent 컨테이너가 다시 시작됐습니다') });
    const msg = lastObserved()!.message as string;
    expect(msg).toContain(' / 이전 Pod 가 끝나 다시 띄웠습니다');
    expect(msg.indexOf('agent 컨테이너')).toBeLessThan(msg.indexOf('이전 Pod'));
  });

  it('FAILED 관찰(예: CrashLoopBackOff) 이면 끝난 Pod 알림을 섞지 않고 실패 사유만 싣는다(WP-1795)', async () => {
    const { cluster, r, clock, name, evict, lastObserved } = await loopSetup();
    evict();
    await r.reconcileOnce();
    await r.reconcileOnce();
    // 다시 만든 Pod 의 컨테이너가 CrashLoopBackOff 대기 — toObserved 가 FAILED 를 낸다
    clock.t += 60_000;
    cluster.get<V1Pod>('Pod', name)!.status = {
      phase: 'Running',
      containerStatuses: [
        {
          name: 'agent',
          ready: false,
          restartCount: 3,
          image: 'x',
          imageID: 'x',
          state: { waiting: { reason: 'CrashLoopBackOff', message: 'back-off 5m0s' } },
        },
      ],
    };
    await r.reportObserved();
    expect(lastObserved()).toMatchObject({ phase: 'FAILED', message: expect.stringContaining('CrashLoopBackOff'), failedGeneration: null });
    expect(lastObserved()?.message ?? '').not.toContain('이전 Pod 가 끝나');
  });
});

describe('ClusterCheck', () => {
  const logs: unknown[][] = [];
  const log = {
    info: (...a: unknown[]) => logs.push(a),
    warn: (...a: unknown[]) => logs.push(a),
    error: (...a: unknown[]) => logs.push(a),
  };

  function fakeTimers() {
    const scheduled: { fn: () => void; ms: number }[] = [];
    return {
      scheduled,
      timers: {
        setTimeout: (fn: () => void, ms: number) => {
          scheduled.push({ fn, ms });
          return scheduled.length;
        },
        clearTimeout: () => {},
      },
    };
  }

  it('wakesLoopOnlyWhenClusterDiverges', async () => {
    const answers = [false, true];
    const wake = vi.fn();
    const { scheduled, timers } = fakeTimers();
    const check = new ClusterCheck(async () => answers.shift()!, wake, 30_000, log, timers);
    check.start();
    expect(scheduled.map((t) => t.ms)).toEqual([30_000]);

    await check.tick();
    expect(wake).not.toHaveBeenCalled();
    await check.tick();
    expect(wake).toHaveBeenCalledTimes(1);
    // 한 번 볼 때마다 다음 간격을 하나만 예약한다
    expect(scheduled.map((t) => t.ms)).toEqual([30_000, 30_000, 30_000]);
  });

  it('keepsCheckingAfterErrorAndStops', async () => {
    const wake = vi.fn();
    const { scheduled, timers } = fakeTimers();
    const check = new ClusterCheck(
      async () => {
        throw new Error('api server down');
      },
      wake,
      30_000,
      log,
      timers,
    );
    await check.tick();
    expect(wake).not.toHaveBeenCalled();
    expect(scheduled).toHaveLength(1);
    check.stop();
    await check.tick();
    expect(scheduled).toHaveLength(1);
  });
});

describe('ReconcileLoop', () => {
  const silent = { info: () => {}, warn: () => {}, error: () => {} };

  function fakeTimers() {
    const scheduled: number[] = [];
    return {
      scheduled,
      timers: {
        setTimeout: (_fn: () => void, ms: number) => {
          scheduled.push(ms);
          return scheduled.length;
        },
        clearTimeout: () => {},
      },
    };
  }

  it('coalescesTriggersWhileRunning', async () => {
    let release!: () => void;
    let runs = 0;
    const run = async () => {
      runs++;
      if (runs === 1) await new Promise<void>((r) => (release = r));
      return { pollIntervalSeconds: 300 };
    };
    const { scheduled, timers } = fakeTimers();
    const loop = new ReconcileLoop(run, silent, timers);

    const first = loop.trigger();
    await loop.trigger();
    await loop.trigger();
    release();
    await first;

    // 도는 중 온 두 트리거는 한 번으로 합쳐진다
    expect(runs).toBe(2);
    expect(scheduled).toEqual([300_000]);
  });

  it('schedulesRetrySoonOrAfterError', async () => {
    const results: (() => Promise<ReconcileResult>)[] = [
      async () => ({ retry: 'soon', pollIntervalSeconds: 300 }),
      // 지우는 중인 것이 사라지기만 기다림 — 15초 뒤
      async () => ({ retry: 'wait', pollIntervalSeconds: 300 }),
      // 클러스터가 거절한 AI 만 남음 — 30초 뒤
      async () => ({ retry: 'later', pollIntervalSeconds: 300 }),
      async () => {
        throw new Error('Works down');
      },
    ];
    const { scheduled, timers } = fakeTimers();
    const loop = new ReconcileLoop(() => results.shift()!(), silent, timers);
    await loop.trigger();
    await loop.trigger();
    await loop.trigger();
    await loop.trigger();
    expect(scheduled).toEqual([5_000, 15_000, 30_000, 30_000]);
  });
});

describe('떠난 AI 의 작업 폴더 정리(WP-2358)', () => {
  const DAY = 86_400_000;
  const sweepCfg = () => runnerConfig({ workDiskType: 'hostPath', workSweepGraceDays: 7 });

  /** 시계를 직접 옮길 수 있는 Reconciler — 유예 기간(일 단위)을 가짜 시계로 건넌다. */
  function makeSweeper(cluster: FakeCluster, works: FakeWorks, cfg = sweepCfg()) {
    const logs: unknown[][] = [];
    const clock = { now: new Date(NOW) };
    const log = {
      info: (...a: unknown[]) => logs.push(['info', ...a]),
      warn: (...a: unknown[]) => logs.push(['warn', ...a]),
      error: (...a: unknown[]) => logs.push(['error', ...a]),
    };
    const reconciler = new Reconciler({ cluster, works, cfg, now: () => clock.now, log });
    return { reconciler, clock, logs };
  }

  const advance = (clock: { now: Date }, ms: number) => {
    clock.now = new Date(NOW.getTime() + ms);
  };

  /** 떠난 AI 의 기록 ConfigMap 을 넣는다 — 정리 표시(sweep-started·sweep-ran)도 함께 넣을 수 있다. */
  function seedRecord(cluster: FakeCluster, id: number, node: string, leftAt: Date, marks: LeftoverMarks = {}) {
    cluster.seed(buildLeftoverConfigMap(id, ctx.locationId, 'agents', node, leftAt, marks));
  }

  /** 정리 Pod 를 넣는다 — status 로 상태(Running·Succeeded·Failed)를 만든다. */
  function seedSweep(cluster: FakeCluster, id: number, node: string, status: V1Pod['status']) {
    const pod = buildSweepPod(id, ctx.locationId, sweepCfg(), node);
    cluster.seed({ ...pod, status } as V1Pod);
  }

  const succeeded = (kib: string): V1Pod['status'] =>
    ({
      phase: 'Succeeded',
      containerStatuses: [{ name: 'sweep', state: { terminated: { exitCode: 0, message: kib, finishedAt: NOW } } }],
    }) as V1Pod['status'];

  const failedAt = (at: Date): V1Pod['status'] =>
    ({
      phase: 'Failed',
      containerStatuses: [{ name: 'sweep', state: { terminated: { exitCode: 1, finishedAt: at } } }],
    }) as V1Pod['status'];

  /** desired 에서 빠지는 AI — Pod(nodeName)·Secret(작업 노드 어노테이션 선택)·ConfigMap 이 아직 있다. */
  function seedLeaving(cluster: FakeCluster, opts: { podNode?: string; secretNode?: string; withPod?: boolean } = {}) {
    const agent = desiredAgent();
    const { pod, configMap } = buildAgentResources(agent, ctx, sweepCfg(), { claudeVersion: '57', repos: REPO_MOUNT });
    if (opts.withPod ?? true) cluster.seed({ ...pod, spec: { ...pod.spec!, nodeName: opts.podNode } } as V1Pod);
    cluster.seed(configMap);
    cluster.seed(
      buildAgentSecret(42, ctx.locationId, 'agents', { 'agent-key': 'ak_old' }, opts.secretNode ? { 'genia.works/work-node': opts.secretNode } : {}),
    );
  }

  const recordOf = (cluster: FakeCluster, id = 42) => cluster.get<V1ConfigMap>('ConfigMap', `agent-${id}-leftover`);
  const pinnedTerms = (node: string) => [{ matchFields: [{ key: 'metadata.name', operator: 'In', values: [node] }] }];
  const termsOf = (cluster: FakeCluster) =>
    cluster.get<V1Pod>('Pod', 'agent-42')?.spec?.affinity?.nodeAffinity?.requiredDuringSchedulingIgnoredDuringExecution?.nodeSelectorTerms;
  const workNodeOf = (cluster: FakeCluster) => cluster.get<V1Secret>('Secret', 'agent-42')?.metadata?.annotations?.['genia.works/work-node'];
  const deleted = (cluster: FakeCluster) => cluster.calls.includes('delete ConfigMap/agent-42-leftover');

  it('끄고 곧바로 켜면 새 Secret·Pod 가 옛 노드를 잇고, 기록은 Secret 에 노드가 보인 다음 회차에 지운다', async () => {
    const cluster = new FakeCluster();
    cluster.instantPodDelete = true;
    seedLeaving(cluster, { podNode: 'n1', secretNode: 'n1' });
    const works = new FakeWorks(desired([]));
    const { reconciler } = makeSweeper(cluster, works);
    await reconciler.reconcileOnce(); // 끄기 — 기록을 쓰고 Secret 을 지운다
    expect(recordOf(cluster)).toBeDefined();
    expect(cluster.get('Secret', 'agent-42')).toBeUndefined();

    works.desired = desired([desiredAgent()]); // 곧바로 켜기
    cluster.calls.length = 0;
    await reconciler.reconcileOnce();
    expect(workNodeOf(cluster)).toBe('n1');
    expect(termsOf(cluster)).toEqual(pinnedTerms('n1'));
    expect(deleted(cluster)).toBe(false);
    expect(recordOf(cluster)).toBeDefined();

    cluster.calls.length = 0;
    await reconciler.reconcileOnce(); // Secret 에 노드가 보인다 → 기록을 지운다
    expect(deleted(cluster)).toBe(true);
    expect(termsOf(cluster)).toEqual(pinnedTerms('n1'));
  });

  it('Secret 쓰기가 실패한 회차 뒤에도 기록이 남아 다음 회차에 노드를 잇는다', async () => {
    const cluster = new FakeCluster();
    seedRecord(cluster, 42, 'n1', NOW);
    const { reconciler } = makeSweeper(cluster, new FakeWorks(desired([desiredAgent()])));
    cluster.rejectApply = (obj) => (obj.kind === 'Secret' ? new ClusterError('apply', 'Secret', 'agent-42', 500, 'InternalError') : undefined);
    await reconciler.reconcileOnce();
    expect(deleted(cluster)).toBe(false);
    expect(recordOf(cluster)).toBeDefined();
    expect(cluster.get('Pod', 'agent-42')).toBeUndefined();

    cluster.rejectApply = undefined;
    await reconciler.reconcileOnce();
    expect(workNodeOf(cluster)).toBe('n1');
    expect(termsOf(cluster)).toEqual(pinnedTerms('n1'));
    cluster.calls.length = 0;
    await reconciler.reconcileOnce();
    expect(deleted(cluster)).toBe(true);
  });

  it('Secret 에 이미 다른 work-node 가 있으면 그 값을 두고 기록은 지운다', async () => {
    const cluster = new FakeCluster();
    seedRecord(cluster, 42, 'n1', NOW);
    cluster.seed(buildAgentSecret(42, ctx.locationId, 'agents', { 'agent-key': 'ak_old' }, { 'genia.works/work-node': 'n2' }));
    const { reconciler } = makeSweeper(cluster, new FakeWorks(desired([desiredAgent()])));
    await reconciler.reconcileOnce();
    expect(deleted(cluster)).toBe(true);
    expect(workNodeOf(cluster)).toBe('n2');
    expect(termsOf(cluster)).toEqual(pinnedTerms('n2'));
  });

  it('정리 Pod 가 이미 성공한 뒤 AI 가 돌아오면 노드를 잇지 않고 기록·정리 Pod 를 지운다(WP-3002)', async () => {
    const cluster = new FakeCluster();
    cluster.instantPodDelete = true;
    seedRecord(cluster, 42, 'n1', NOW);
    seedSweep(cluster, 42, 'n1', succeeded('1024'));
    const { reconciler } = makeSweeper(cluster, new FakeWorks(desired([desiredAgent()])));
    await reconciler.reconcileOnce();
    await reconciler.reconcileOnce();
    // 폴더는 이미 비었으니 옛 노드에 고정하지 않는다
    expect(workNodeOf(cluster)).toBeUndefined();
    expect(termsOf(cluster)).toBeUndefined();
    expect(recordOf(cluster)).toBeUndefined();
    expect(cluster.get('Pod', 'agent-sweep-42')).toBeUndefined();
  });

  it('정리가 성공한 기록의 취소는 기록을 먼저 지워, 기록 삭제가 실패해도 다음 회차에 옛 노드를 잇지 않는다(WP-3002 리뷰 후속)', async () => {
    const cluster = new FakeCluster();
    cluster.instantPodDelete = true;
    seedRecord(cluster, 42, 'n1', NOW);
    seedSweep(cluster, 42, 'n1', succeeded('1024'));
    let failDelete = true;
    const original = cluster.delete.bind(cluster);
    cluster.delete = async (kind, name) => {
      if (failDelete && kind === 'ConfigMap' && name === 'agent-42-leftover') {
        cluster.calls.push(`delete ${kind}/${name}`);
        throw new ClusterError('delete', 'ConfigMap', name, 500, 'InternalError');
      }
      return original(kind, name);
    };
    const { reconciler } = makeSweeper(cluster, new FakeWorks(desired([desiredAgent()])));
    await reconciler.reconcileOnce();
    // 기록 삭제가 실패했으니 정리 Pod(「정리 성공」 표시)는 남는다
    expect(recordOf(cluster)).toBeDefined();
    expect(cluster.get('Pod', 'agent-sweep-42')).toBeDefined();
    failDelete = false;
    await reconciler.reconcileOnce();
    await reconciler.reconcileOnce();
    expect(workNodeOf(cluster)).toBeUndefined();
    expect(termsOf(cluster)).toBeUndefined();
    expect(recordOf(cluster)).toBeUndefined();
    expect(cluster.get('Pod', 'agent-sweep-42')).toBeUndefined();
  });

  it('정리 Pod 가 시작 전이고 Secret 에 노드가 있는 AI 가 돌아오면 Pod 를 먼저 지워, Pod 삭제가 실패해도 기록이 남아 다시 취소한다(WP-3002 리뷰 후속)', async () => {
    const cluster = new FakeCluster();
    cluster.instantPodDelete = true;
    seedLeaving(cluster, { withPod: false, secretNode: 'n1' });
    seedRecord(cluster, 42, 'n1', NOW);
    seedSweep(cluster, 42, 'n1', { phase: 'Pending' });
    let failDelete = true;
    const original = cluster.delete.bind(cluster);
    cluster.delete = async (kind, name) => {
      if (failDelete && kind === 'Pod' && name === 'agent-sweep-42') {
        cluster.calls.push(`delete ${kind}/${name}`);
        throw new ClusterError('delete', 'Pod', name, 500, 'InternalError');
      }
      return original(kind, name);
    };
    const { reconciler } = makeSweeper(cluster, new FakeWorks(desired([desiredAgent()])));
    await reconciler.reconcileOnce();
    // Pod 삭제가 실패했으니 기록을 지우지 않는다 — 기록 없는 정리 Pod 가 돌아온 AI 의 폴더를 지우지 않게
    expect(recordOf(cluster)).toBeDefined();
    failDelete = false;
    await reconciler.reconcileOnce();
    expect(cluster.get('Pod', 'agent-sweep-42')).toBeUndefined();
    expect(recordOf(cluster)).toBeUndefined();
    expect(workNodeOf(cluster)).toBe('n1');
  });

  it('돌아온 AI 의 Pod 가 이미 다른 노드에 떠 있으면 기록 노드보다 그 nodeName 을 적는다', async () => {
    const cluster = new FakeCluster();
    seedRecord(cluster, 42, 'n1', NOW);
    seedLeaving(cluster, { podNode: 'n9' }); // Secret 노드 없음
    const { reconciler } = makeSweeper(cluster, new FakeWorks(desired([desiredAgent()])));
    await reconciler.reconcileOnce();
    expect(workNodeOf(cluster)).toBe('n9');
    expect(deleted(cluster)).toBe(false);
    cluster.calls.length = 0;
    await reconciler.reconcileOnce();
    expect(deleted(cluster)).toBe(true);
  });

  it('노드에 고정되지 않은 Pod 가 이미 있으면 기록 노드를 Secret 에 잇지 않고 기록은 남긴다', async () => {
    const cluster = new FakeCluster();
    seedRecord(cluster, 42, 'n1', NOW);
    seedLeaving(cluster, {}); // Pod 는 nodeName·affinity 없음, Secret 노드 없음
    const { reconciler } = makeSweeper(cluster, new FakeWorks(desired([desiredAgent()])));
    await reconciler.reconcileOnce();
    expect(workNodeOf(cluster)).toBeUndefined();
    expect(recordOf(cluster)).toBeDefined();
    expect(deleted(cluster)).toBe(false);
  });

  it('정리 기능이 꺼져 있으면 묵은 기록이 있어도 돌아온 AI 의 Secret 에 노드를 잇지 않는다', async () => {
    const cluster = new FakeCluster();
    seedRecord(cluster, 42, 'n1', new Date(NOW.getTime() - 8 * DAY)); // 켜져 있던 때 남은 묵은 기록
    const off = runnerConfig({ workDiskType: 'hostPath', workSweepGraceDays: 0 });
    const { reconciler } = makeSweeper(cluster, new FakeWorks(desired([desiredAgent()])), off);
    await reconciler.reconcileOnce();
    expect(cluster.get('Secret', 'agent-42')).toBeDefined();
    expect(workNodeOf(cluster)).toBeUndefined();
    expect(termsOf(cluster)).toBeUndefined();
  });

  it('기록 left-at 이 1시간 안이면 돌아온 AI 의 기록을 다시 쓰지 않는다', async () => {
    const cluster = new FakeCluster();
    const agent = desiredAgent();
    seedRunningAgent(cluster, agent);
    seedRecord(cluster, 42, 'n1', new Date(NOW.getTime() - 10 * 60_000));
    const { reconciler } = makeSweeper(cluster, new FakeWorks(desired([agent])));
    await reconciler.reconcileOnce();
    expect(cluster.calls).not.toContain('apply ConfigMap/agent-42-leftover');
  });

  it('기록을 둔 채 돌아온 AI 는 묵은 기록만 한 번 새로 쓰고 로그도 한 번만 남겨, 다시 떠나도 유예가 새로 시작된다', async () => {
    const cluster = new FakeCluster();
    const agent = desiredAgent();
    seedRunningAgent(cluster, agent);
    seedRecord(cluster, 42, 'n1', new Date(NOW.getTime() - 2 * 3_600_000)); // 2시간 묵은 기록
    const works = new FakeWorks(desired([agent]));
    const { reconciler, logs } = makeSweeper(cluster, works);
    await reconciler.reconcileOnce();
    const ann = recordOf(cluster)?.metadata?.annotations;
    expect(ann?.['genia.works/work-node']).toBe('n1');
    expect(ann?.['genia.works/left-at']).toBe(NOW.toISOString());
    await reconciler.reconcileOnce();
    expect(cluster.calls.filter((c) => c === 'apply ConfigMap/agent-42-leftover')).toHaveLength(1);
    expect(logs.filter((l) => String(l[1]).includes('기록을 둡니다'))).toHaveLength(1);

    works.desired = desired([]); // 다시 떠난다
    for (let i = 0; i < 3; i++) await reconciler.reconcileOnce();
    expect(cluster.calls).not.toContain('apply Pod/agent-sweep-42');
  });

  it('desired 에서 빠지는 회차에 Secret 을 지우기 전에 기록을 남긴다', async () => {
    const cluster = new FakeCluster();
    seedLeaving(cluster, { podNode: 'n1', secretNode: 'n1' });
    const { reconciler, logs } = makeSweeper(cluster, new FakeWorks(desired([])));
    await reconciler.reconcileOnce();

    // Secret 이 지워지면 노드 어노테이션도 사라지므로 기록이 반드시 먼저다
    const applyAt = cluster.calls.indexOf('apply ConfigMap/agent-42-leftover');
    const deleteAt = cluster.calls.indexOf('delete Secret/agent-42');
    expect(applyAt).toBeGreaterThanOrEqual(0);
    expect(deleteAt).toBeGreaterThan(applyAt);
    const ann = recordOf(cluster)?.metadata?.annotations;
    expect(ann).toEqual({ 'genia.works/work-node': 'n1', 'genia.works/left-at': NOW.toISOString() });
    expect(logs).toContainEqual(['info', '작업 폴더 정리 대상으로 기록했습니다', { agentUserId: 42, node: 'n1', graceDays: 7 }]);
  });

  it('Secret 어노테이션이 없으면 Pod 의 nodeName 으로, Pod 가 이미 없어도 남은 Secret 을 지우기 전에 기록한다', async () => {
    const cluster = new FakeCluster();
    seedLeaving(cluster, { podNode: 'n2' });
    const { reconciler } = makeSweeper(cluster, new FakeWorks(desired([])));
    await reconciler.reconcileOnce();
    expect(recordOf(cluster)?.metadata?.annotations?.['genia.works/work-node']).toBe('n2');

    // Pod 가 사라지고 Secret 만 남은 회차(reportStopped) — 노드는 Secret 어노테이션이 안다
    const other = new FakeCluster();
    seedLeaving(other, { withPod: false, secretNode: 'n3' });
    await makeSweeper(other, new FakeWorks(desired([]))).reconciler.reconcileOnce();
    expect(other.calls.indexOf('apply ConfigMap/agent-42-leftover')).toBeLessThan(other.calls.indexOf('delete Secret/agent-42'));
    expect(recordOf(other)?.metadata?.annotations?.['genia.works/work-node']).toBe('n3');
  });

  it('기록이 이미 있으면 다시 apply 하지 않아 left-at 을 보존한다', async () => {
    const cluster = new FakeCluster();
    seedLeaving(cluster, { podNode: 'n1', secretNode: 'n1' });
    const earlier = new Date(NOW.getTime() - 2 * DAY);
    seedRecord(cluster, 42, 'n1', earlier);
    await makeSweeper(cluster, new FakeWorks(desired([]))).reconciler.reconcileOnce();
    expect(cluster.calls).not.toContain('apply ConfigMap/agent-42-leftover');
    expect(recordOf(cluster)?.metadata?.annotations?.['genia.works/left-at']).toBe(earlier.toISOString());
  });

  it.each([
    ['노드를 모르는 AI', sweepCfg(), undefined],
    ['pvc 방식', runnerConfig({ workDiskType: 'pvc', workSweepGraceDays: 7 }), 'n1'],
    ['유예 0 일(끔)', runnerConfig({ workDiskType: 'hostPath', workSweepGraceDays: 0 }), 'n1'],
  ])('%s 는 기록을 남기지 않는다', async (_name, cfg, node) => {
    const cluster = new FakeCluster();
    seedLeaving(cluster, { podNode: node, secretNode: node });
    await makeSweeper(cluster, new FakeWorks(desired([])), cfg).reconciler.reconcileOnce();
    expect(cluster.calls).toContain('delete Secret/agent-42');
    expect(recordOf(cluster)).toBeUndefined();
  });

  it('유예 안에서는 정리 Pod 가 없고 유예가 지나면 그 노드에 정리 Pod 를 만든다', async () => {
    const cluster = new FakeCluster();
    seedRecord(cluster, 42, 'n1', NOW);
    const { reconciler, clock } = makeSweeper(cluster, new FakeWorks(desired([])));

    advance(clock, 7 * DAY - 60_000);
    const early = await reconciler.reconcileOnce();
    expect(cluster.calls).toEqual([]);
    expect(early.retry).toBeUndefined();

    advance(clock, 7 * DAY + 60_000);
    const late = await reconciler.reconcileOnce();
    // Pod 를 만든 뒤에 시작 표시(sweep-started)를 기록에 적는다 — 만들지 못하면 표시만 남지 않게(WP-3015 리뷰 7)
    expect(cluster.calls).toEqual(['apply Pod/agent-sweep-42', 'apply ConfigMap/agent-42-leftover']);
    expect(cluster.get<V1Pod>('Pod', 'agent-sweep-42')?.spec?.nodeName).toBe('n1');
    // 만든 직후(Pending)에는 짧은 재시도 힌트를 주지 않는다 — 다음 조정(주기 조회)이 끝남을 본다
    expect(late.retry).toBeUndefined();
  });

  it('정리 Pod 가 Pending 이면 짧은 재시도 힌트를 주지 않고 Running 일 때만 wait 를 준다', async () => {
    const cluster = new FakeCluster();
    seedRecord(cluster, 42, 'n1', NOW);
    seedSweep(cluster, 42, 'n1', { phase: 'Pending' });
    const { reconciler } = makeSweeper(cluster, new FakeWorks(desired([])));
    expect((await reconciler.reconcileOnce()).retry).toBeUndefined();

    cluster.get<V1Pod>('Pod', 'agent-sweep-42')!.status = { phase: 'Running' };
    expect((await reconciler.reconcileOnce()).retry).toBe('wait');
  });

  it('리소스를 다 잃은 돌아온 AI 의 기록은 남기고 정리 Pod 는 만들지 않는다(실상태)', async () => {
    const cluster = new FakeCluster();
    const agent = desiredAgent();
    // 리소스는 하나도 없는 실상태 — Pod·Secret·ConfigMap 전부 없고, 기록은 떠난 노드에 남았다
    seedRecord(cluster, 42, 'n1', NOW);
    const { reconciler, clock } = makeSweeper(cluster, new FakeWorks(desired([agent])));
    advance(clock, 8 * DAY);
    await reconciler.reconcileOnce();
    // 증거(sweep-ran)가 없어 폴더를 지우지 않는다 — 기록만 남고(Secret 에 노드를 잇기 전) 정리 Pod 는 만들지 않는다
    expect(cluster.calls).not.toContain('apply Pod/agent-sweep-42');
    expect(recordOf(cluster)).toBeDefined();
    expect(cluster.calls).not.toContain('delete ConfigMap/agent-42-leftover');
    // 정리 Pod 가 없어 held 가 아니므로 이 회차에 기록 노드로 AI 를 다시 띄운다
    expect(cluster.calls).toContain('apply Pod/agent-42');
    expect(termsOf(cluster)).toEqual(pinnedTerms('n1'));
  });

  it('유예 안에 AI 가 desired 로 돌아오면 정리 Pod 는 없고, Secret 에 노드가 없으면 기록은 남는다', async () => {
    const cluster = new FakeCluster();
    const agent = desiredAgent();
    seedRunningAgent(cluster, agent);
    seedRecord(cluster, 42, 'n1', NOW);
    const { reconciler, clock } = makeSweeper(cluster, new FakeWorks(desired([agent])));
    advance(clock, 8 * DAY);
    await reconciler.reconcileOnce();
    expect(recordOf(cluster)).toBeDefined();
    expect(cluster.get('Pod', 'agent-sweep-42')).toBeUndefined();
    expect(cluster.calls).not.toContain('apply Pod/agent-sweep-42');
  });

  it('정리 Pod 가 시작 전(Pending)일 때 AI 가 돌아오면 정리 Pod 를 지우고 기록은 노드를 잇도록 남긴다', async () => {
    const cluster = new FakeCluster();
    cluster.instantPodDelete = true;
    const agent = desiredAgent();
    // 폴더는 한 번도 뜨지 않은 노드(n1)를 기록한 채 시작 전(Pending) 정리 Pod 가 아직 있다 — 돌아온 AI 다
    seedRecord(cluster, 42, 'n1', NOW);
    seedSweep(cluster, 42, 'n1', { phase: 'Pending' });
    const { reconciler, logs } = makeSweeper(cluster, new FakeWorks(desired([agent])));
    await reconciler.reconcileOnce();
    // 아직 폴더를 건드리지 않았으니 지우고 돌아온 AI 를 살린다
    expect(cluster.get('Pod', 'agent-sweep-42')).toBeUndefined();
    // 돌아온 AI 의 Secret 에 노드가 아직 없어 기록은 남는다(WP-3002)
    expect(recordOf(cluster)).toBeDefined();
    expect(logs).toContainEqual(['warn', '아직 시작하지 않은 정리 Pod 를 지우고 정리를 취소합니다', { agentUserId: 42 }]);
    expect(logs).toContainEqual(['info', '작업 폴더 정리를 취소했습니다 — 노드를 Secret 에 옮겨 적을 때까지 기록을 둡니다', { agentUserId: 42 }]);
  });

  it('증거 없는 시작 전(Pending) 정리 Pod 는 기다리지 않고 바로 취소한다 — Pod 가 떠 rm 이 끝날 시간을 주지 않는다(WP-3015 리뷰 1)', async () => {
    const cluster = new FakeCluster();
    cluster.instantPodDelete = true;
    const agent = desiredAgent();
    // 표시(sweep-started)는 이미 적혀 있지만 증거(sweep-ran)는 없다 — Pod 는 아직 rm 을 돌리지 않았다
    seedRecord(cluster, 42, 'n1', NOW, { sweepStarted: NOW });
    seedSweep(cluster, 42, 'n1', { phase: 'Pending' });
    const { reconciler, logs } = makeSweeper(cluster, new FakeWorks(desired([agent])));

    await reconciler.reconcileOnce();
    // 기한을 기다리지 않고 첫 회차에 바로 지우고 취소한다(main 동작) — 기록은 Secret 에 노드가 올 때까지 남는다(WP-3002)
    expect(cluster.calls).toContain('delete Pod/agent-sweep-42');
    expect(cluster.get('Pod', 'agent-sweep-42')).toBeUndefined();
    expect(recordOf(cluster)).toBeDefined();
    expect(logs).toContainEqual(['info', '작업 폴더 정리를 취소했습니다 — 노드를 Secret 에 옮겨 적을 때까지 기록을 둡니다', { agentUserId: 42 }]);
    // 표시(sweep-started)는 있어도 기한을 기다린 적이 없으니 「기한 안에 시작되지 않아」가 아니다(WP-3015 리뷰 6)
    expect(logs).toContainEqual(['warn', '아직 시작하지 않은 정리 Pod 를 지우고 정리를 취소합니다', { agentUserId: 42 }]);
    // 첫 회차는 목록에 아직 정리 Pod 가 남아 있어 held(그 회차에 AI 를 만들지 않는다) — 다음 회차에는 기록 노드를 잇고 정상 조정으로 간다
    expect(cluster.calls).not.toContain('apply Pod/agent-42');
    await reconciler.reconcileOnce();
    expect(cluster.get('Pod', 'agent-42')).toBeDefined();
    expect(cluster.get<V1Secret>('Secret', 'agent-42')?.metadata?.annotations?.['genia.works/work-node']).toBe('n1');
    expect(logs.some((l) => l[1] === '떠나기 전 작업 디스크 노드를 이어 적었습니다')).toBe(true);
  });

  it('증거 있는 시작 전(Pending) 정리 Pod 는 기한 안에는 기다리고, 지나면 Pod 를 지워 다시 만든다(WP-3015 리뷰 1·4)', async () => {
    const cluster = new FakeCluster();
    cluster.instantPodDelete = true;
    const agent = desiredAgent();
    // 표시(sweep-started)와 증거(sweep-ran)가 모두 있는 기록 — 폴더는 반쯤 지워졌을 수 있다
    seedRecord(cluster, 42, 'n1', NOW, { sweepStarted: NOW, sweepRan: NOW });
    seedSweep(cluster, 42, 'n1', { phase: 'Pending' });
    const { reconciler, clock, logs } = makeSweeper(cluster, new FakeWorks(desired([agent])));

    // 기한 안 — 끊지 않고 끝나기를 기다린다. 긴 대기는 힌트를 내지 않는다(WP-3015 리뷰 5)
    const first = await reconciler.reconcileOnce();
    expect(cluster.calls).toEqual([]);
    expect(recordOf(cluster)).toBeDefined();
    expect(first.retry).toBeUndefined();

    // 기한이 지나면 기록을 남긴 채 Pod 만 지워 간격 뒤 다시 만든다(retry) — 취소로 기록을 잃지 않는다(WP-3015 리뷰 2)
    advance(clock, SWEEP_PENDING_WAIT_MS + 60_000);
    await reconciler.reconcileOnce();
    expect(cluster.calls).toEqual(['delete Pod/agent-sweep-42']);
    expect(recordOf(cluster)).toBeDefined();
    expect(recordOf(cluster)?.metadata?.annotations).toHaveProperty(ANN_SWEEP_RAN);
    expect(cluster.calls).not.toContain('apply Pod/agent-42');
    expect(logs).toContainEqual(['info', '정리 Pod 가 기한 안에 시작되지 않아 지웁니다 — 다시 만듭니다', { agentUserId: 42, phase: 'pending' }]);
  });

  describe('떠난 AI 의 시작 전(Pending) 정리 Pod 기한(WP-3094)', () => {
    const left = () => new Date(NOW.getTime() - 8 * DAY);
    const triesOf = (cluster: FakeCluster) => recordOf(cluster)?.metadata?.annotations?.[ANN_SWEEP_PENDING_TRIES];

    it('기한을 넘기면 횟수를 1 올리고 Pod 를 지운 뒤 간격 뒤 다시 만든다', async () => {
      const cluster = new FakeCluster();
      cluster.instantPodDelete = true;
      seedRecord(cluster, 42, 'n1', left(), { sweepStarted: NOW });
      seedSweep(cluster, 42, 'n1', { phase: 'Pending' });
      const { reconciler, clock, logs } = makeSweeper(cluster, new FakeWorks(desired([])));

      advance(clock, SWEEP_PENDING_WAIT_MS + 60_000);
      await reconciler.reconcileOnce();
      expect(cluster.calls).toContain('delete Pod/agent-sweep-42');
      expect(triesOf(cluster)).toBe('1');
      // 다른 표시(sweep-started)는 그대로다
      expect(recordOf(cluster)?.metadata?.annotations?.['genia.works/sweep-started']).toBe(NOW.toISOString());
      expect(logs).toContainEqual(['info', '정리 Pod 가 기한 안에 시작되지 않아 지웁니다 — 다시 만듭니다', { agentUserId: 42, phase: 'pending' }]);

      cluster.calls.length = 0;
      advance(clock, SWEEP_PENDING_WAIT_MS + SWEEP_RETRY_MS + 120_000);
      await reconciler.reconcileOnce();
      expect(cluster.calls).toContain('apply Pod/agent-sweep-42');
      expect(triesOf(cluster)).toBe('1'); // 다시 만들어도 횟수는 보존된다
    });

    it('상한에 닿은 뒤 또 기한을 넘기면 Pod 와 기록을 지우고 경고를 남긴다', async () => {
      const cluster = new FakeCluster();
      cluster.instantPodDelete = true;
      seedRecord(cluster, 42, 'n1', left(), { sweepStarted: NOW, sweepPendingTries: SWEEP_PENDING_MAX_TRIES });
      seedSweep(cluster, 42, 'n1', { phase: 'Pending' });
      const { reconciler, clock, logs } = makeSweeper(cluster, new FakeWorks(desired([])));

      advance(clock, SWEEP_PENDING_WAIT_MS + 60_000);
      await reconciler.reconcileOnce();
      expect(cluster.get('Pod', 'agent-sweep-42')).toBeUndefined();
      expect(recordOf(cluster)).toBeUndefined();
      expect(logs).toContainEqual([
        'warn',
        '기한 안에 시작하지 못하는 정리 Pod 를 포기하고 기록을 지웁니다 — 노드의 작업 폴더는 직접 지워야 합니다',
        { agentUserId: 42, node: 'n1', tries: SWEEP_PENDING_MAX_TRIES },
      ]);
    });

    it('기한 안의 Pending 정리 Pod 는 건드리지 않는다', async () => {
      const cluster = new FakeCluster();
      seedRecord(cluster, 42, 'n1', left(), { sweepStarted: NOW });
      seedSweep(cluster, 42, 'n1', { phase: 'Pending' });
      const { reconciler, clock } = makeSweeper(cluster, new FakeWorks(desired([])));

      advance(clock, SWEEP_PENDING_WAIT_MS - 60_000);
      await reconciler.reconcileOnce();
      expect(cluster.calls).toEqual([]);
    });

    it('정리 Pod 가 Running 이 돼 증거(sweep-ran)를 적으면 시도 횟수를 버린다', async () => {
      const cluster = new FakeCluster();
      seedRecord(cluster, 42, 'n1', left(), { sweepStarted: NOW, sweepPendingTries: 2 });
      seedSweep(cluster, 42, 'n1', { phase: 'Running' });
      const { reconciler } = makeSweeper(cluster, new FakeWorks(desired([])));

      await reconciler.reconcileOnce();
      expect(recordOf(cluster)?.metadata?.annotations).toHaveProperty(ANN_SWEEP_RAN);
      expect(recordOf(cluster)?.metadata?.annotations).not.toHaveProperty(ANN_SWEEP_PENDING_TRIES);
    });

    it('정리 Pod 를 다시 만들 때(sweep) 시도 횟수를 보존한다', async () => {
      const cluster = new FakeCluster();
      seedRecord(cluster, 42, 'n1', left(), { sweepStarted: new Date(NOW.getTime() - 2 * SWEEP_RETRY_MS), sweepPendingTries: 2 });
      const { reconciler } = makeSweeper(cluster, new FakeWorks(desired([])));

      await reconciler.reconcileOnce();
      expect(cluster.calls).toContain('apply Pod/agent-sweep-42');
      expect(triesOf(cluster)).toBe('2');
    });

    it('횟수를 쓰지 못하면 Pod 를 지우지 않고 다음 회차에 다시 한다 — 횟수가 쌓이지 않은 채 되풀이되지 않게', async () => {
      const cluster = new FakeCluster();
      cluster.instantPodDelete = true;
      seedRecord(cluster, 42, 'n1', left(), { sweepStarted: NOW });
      seedSweep(cluster, 42, 'n1', { phase: 'Pending' });
      const { reconciler, clock } = makeSweeper(cluster, new FakeWorks(desired([])));
      advance(clock, SWEEP_PENDING_WAIT_MS + 60_000);

      cluster.rejectApply = (obj) => (obj.kind === 'ConfigMap' ? new ClusterError('apply', 'ConfigMap', 'agent-42-leftover', 500, 'InternalError') : undefined);
      await reconciler.reconcileOnce();
      expect(cluster.calls).not.toContain('delete Pod/agent-sweep-42');
      expect(cluster.get('Pod', 'agent-sweep-42')).toBeDefined();

      cluster.rejectApply = undefined;
      await reconciler.reconcileOnce();
      expect(triesOf(cluster)).toBe('1');
      expect(cluster.get('Pod', 'agent-sweep-42')).toBeUndefined();
    });

    it('돌아온 AI 의 Pending retry 는 횟수 표시를 적지 않는다(WP-3015 그대로)', async () => {
      const cluster = new FakeCluster();
      cluster.instantPodDelete = true;
      seedRecord(cluster, 42, 'n1', NOW, { sweepStarted: NOW, sweepRan: NOW });
      seedSweep(cluster, 42, 'n1', { phase: 'Pending' });
      const { reconciler, clock } = makeSweeper(cluster, new FakeWorks(desired([desiredAgent()])));

      advance(clock, SWEEP_PENDING_WAIT_MS + 60_000);
      await reconciler.reconcileOnce();
      expect(cluster.calls).toContain('delete Pod/agent-sweep-42');
      expect(recordOf(cluster)?.metadata?.annotations).not.toHaveProperty(ANN_SWEEP_PENDING_TRIES);
    });
  });

  it('실패한 정리 Pod 는 취소 대신 기록된 노드에 다시 만든다 — 옛 노드 work-node 를 새 Secret 에 이어 적지 않는다', async () => {
    const cluster = new FakeCluster();
    cluster.instantPodDelete = true;
    const agent = desiredAgent();
    // 폴더는 한 번도 뜨지 않은 노드(n1)를 기록한 채 실패한 정리 Pod 가 아직 있다 — 돌아온 AI 다
    seedRecord(cluster, 42, 'n1', NOW);
    seedSweep(cluster, 42, 'n1', failedAt(NOW));
    const { reconciler, clock } = makeSweeper(cluster, new FakeWorks(desired([agent])));
    advance(clock, 8 * DAY);

    // 실패한 정리 Pod 는 지운다 — 새 정리 Pod 는 재시도 간격 뒤에 만들고, 그 AI 는 이 회차에 만들지 않는다(held)
    await reconciler.reconcileOnce();
    expect(cluster.calls).toContain('delete Pod/agent-sweep-42');
    expect(recordOf(cluster)).toBeDefined();
    expect(cluster.calls).not.toContain('apply Pod/agent-42');

    // 재시도 간격이 지나면 증거(sweep-ran)를 본 기록을 그대로 두고 기록된 노드에 새 정리 Pod 를 만든다 — 반쯤 지운 폴더를 처음부터 다시 정리한다(WP-3015 리뷰 2)
    cluster.calls.length = 0;
    advance(clock, 8 * DAY + SWEEP_RETRY_MS + 60_000);
    await reconciler.reconcileOnce();
    expect(cluster.calls).toContain('apply Pod/agent-sweep-42');
    expect(cluster.get<V1Pod>('Pod', 'agent-sweep-42')?.spec?.nodeName).toBe('n1');
    expect(recordOf(cluster)).toBeDefined();
    expect(cluster.calls).not.toContain('apply Pod/agent-42');

    // 새로 만든 정리 Pod 가 시작 전(Pending)인 동안에는 기록도 안 건드리고 재시도 힌트도 없다
    cluster.calls.length = 0;
    const pending = await reconciler.reconcileOnce();
    expect(cluster.calls).toEqual([]);
    expect(pending.retry).toBeUndefined();

    // 정리가 끝나면 기록과 정리 Pod 를 함께 지우고, 그다음 회차에 AI 를 만든다 — 새 Secret 은 work-node 없이 만들어진다
    seedSweep(cluster, 42, 'n1', succeeded('2048'));
    cluster.calls.length = 0;
    await reconciler.reconcileOnce();
    expect(recordOf(cluster)).toBeUndefined();
    expect(cluster.calls).toContain('delete Pod/agent-sweep-42');
    expect(cluster.calls).not.toContain('apply Pod/agent-42');
    cluster.calls.length = 0;
    await reconciler.reconcileOnce();
    expect(cluster.calls).toContain('apply Pod/agent-42');
    expect(cluster.get<V1Secret>('Secret', 'agent-42')?.metadata?.annotations?.['genia.works/work-node']).toBeUndefined();
  });
  it('정리 Pod 가 이미 Running(폴더 삭제 중)일 때 AI 가 돌아오면 끊지 않고 끝나기를 기다린 뒤 취소한다', async () => {
    const cluster = new FakeCluster();
    cluster.instantPodDelete = true;
    const agent = desiredAgent();
    seedRecord(cluster, 42, 'n1', NOW);
    seedSweep(cluster, 42, 'n1', { phase: 'Running' });
    const { reconciler } = makeSweeper(cluster, new FakeWorks(desired([agent])));

    // Pod 를 끊으면 반쯤 지운 폴더가 남는다 — 지우지 않고, 그 AI 는 만들지 않는다. 먼저 rm 이 돌았다는 증거(sweep-ran)를 기록에 적는다
    const first = await reconciler.reconcileOnce();
    expect(cluster.calls).toEqual(['apply ConfigMap/agent-42-leftover']);
    expect(cluster.get('Pod', 'agent-sweep-42')).toBeDefined();
    expect(recordOf(cluster)).toBeDefined();
    expect(first.retry).toBe('wait'); // 끝나기를 곧 다시 보러 온다

    // 폴더를 다 비우고 끝나면 정리 Pod·기록을 지우고, 그다음 회차에 AI 를 만든다
    cluster.get<V1Pod>('Pod', 'agent-sweep-42')!.status = succeeded('2048');
    cluster.calls.length = 0;
    await reconciler.reconcileOnce();
    // 폴더를 비운 뒤라 잇을 노드가 없다 — 기록을 먼저, 정리 Pod 를 나중에 지운다(WP-3002)
    expect(cluster.calls).toEqual(['delete ConfigMap/agent-42-leftover', 'delete Pod/agent-sweep-42']);
    expect(recordOf(cluster)).toBeUndefined();
    expect(cluster.calls).not.toContain('apply Pod/agent-42');
    await reconciler.reconcileOnce();
    expect(cluster.calls).toContain('apply Pod/agent-42');
  });

  it('목록 뒤 정리 Pod 가 Running 이 되면 취소가 그 Pod 를 지우지 않고 기록을 남긴 채 다음 회차로 미룬다', async () => {
    const cluster = new FakeCluster();
    cluster.instantPodDelete = true;
    const agent = desiredAgent();
    seedRecord(cluster, 42, 'n1', NOW);
    seedSweep(cluster, 42, 'n1', { phase: 'Pending' });
    cluster.get<V1Pod>('Pod', 'agent-sweep-42')!.metadata!.resourceVersion = '1';
    const { reconciler, logs } = makeSweeper(cluster, new FakeWorks(desired([agent])));

    // 목록을 돌려준 직후(= 판정 뒤, 삭제 전) 정리 Pod 가 Running(rm 시작)이 된 것처럼 바꾼다
    const realList = cluster.listManaged.bind(cluster);
    cluster.listManaged = async (signal) => {
      const snapshot = await realList(signal);
      const pod = cluster.get<V1Pod>('Pod', 'agent-sweep-42')!;
      pod.status = { phase: 'Running' };
      pod.metadata!.resourceVersion = '2';
      return snapshot;
    };
    const first = await reconciler.reconcileOnce();
    // 전제 조건이 어긋나 지우지 않았다 — 반쯤 지운 폴더가 남지 않게 정리 Pod·기록은 그대로 두고 AI 는 만들지 않는다
    expect(cluster.get<V1Pod>('Pod', 'agent-sweep-42')).toBeDefined();
    expect(recordOf(cluster)).toBeDefined();
    expect(cluster.calls).not.toContain('apply Pod/agent-42');
    // 409 로 지우지 못한 것은 실패가 아니라 목록 뒤 상태 변화 — 긴 대기와 같으니 힌트를 내지 않는다(WP-3015 리뷰 5)
    expect(first.retry).toBeUndefined();
    expect(logs).toContainEqual(['info', '정리 Pod 상태가 바뀌어 취소를 다음 회차로 미룹니다', { agentUserId: 42 }]);
    expect(logs.filter((l) => l[1] === '작업 폴더 정리 실패 — 다음 조정 때 다시 합니다')).toEqual([]);
    // delete 가 실패했으니 「지우고 정리를 취소합니다」 경고도 남지 않는다 — 로그가 실제와 어긋나지 않는다(WP-3015 리뷰 6)
    expect(logs.filter((l) => String(l[1]).includes('정리 Pod 를 지우고 정리를 취소합니다'))).toEqual([]);

    // 감싸기를 풀면 다음 회차는 Running — 지우지 않고, 그제야 돌았다는 증거를 기록에 적는다
    cluster.listManaged = realList;
    cluster.calls.length = 0;
    const second = await reconciler.reconcileOnce();
    expect(cluster.calls).toEqual(['apply ConfigMap/agent-42-leftover']);
    expect(cluster.get('Pod', 'agent-sweep-42')).toBeDefined();
    expect(recordOf(cluster)).toBeDefined();
    expect(second.retry).toBe('wait');
  });

  it('목록 뒤 바뀌지 않았으면 취소가 전제 조건을 걸고 지운다', async () => {
    const cluster = new FakeCluster();
    const agent = desiredAgent();
    seedRecord(cluster, 42, 'n1', NOW);
    seedSweep(cluster, 42, 'n1', { phase: 'Pending' });
    cluster.get<V1Pod>('Pod', 'agent-sweep-42')!.metadata!.resourceVersion = '1';
    const { reconciler } = makeSweeper(cluster, new FakeWorks(desired([agent])));

    await reconciler.reconcileOnce();
    // 전제 조건을 건 Pod 삭제만 성공했다 — Secret 에 노드가 아직 없어 기록은 남고(WP-3002), 그 AI 는 만들지 않는다
    expect(cluster.calls).toEqual(['delete Pod/agent-sweep-42']);
    expect(cluster.get<V1Pod>('Pod', 'agent-sweep-42')?.metadata?.deletionTimestamp).toBeDefined();
    expect(recordOf(cluster)).toBeDefined();
    expect(cluster.calls).not.toContain('delete ConfigMap/agent-42-leftover');
    expect(cluster.calls).not.toContain('apply Pod/agent-42');
  });

  it('돌아온 AI 는 정리 Pod 가 완전히 사라진 뒤 회차에야 만든다', async () => {
    const cluster = new FakeCluster(); // Pod 삭제는 「지우는 중」으로만 바뀐다 — 종료 유예 동안 정리 Pod 가 폴더를 계속 비울 수 있다
    const agent = desiredAgent();
    seedRecord(cluster, 42, 'n1', NOW);
    seedSweep(cluster, 42, 'n1', { phase: 'Pending' });
    const { reconciler, clock } = makeSweeper(cluster, new FakeWorks(desired([agent])));
    advance(clock, 8 * DAY);

    // 시작 전(Pending)이고 증거(sweep-ran)가 없으면 기다리지 않고 바로 취소한다(main 동작, 리뷰 1) — 끝나지 않는 Pod 에 AI 가 붙들리지 않게
    const first = await reconciler.reconcileOnce();
    expect(cluster.calls).toEqual(['delete Pod/agent-sweep-42', 'apply ConfigMap/agent-42-leftover']);
    expect(recordOf(cluster)).toBeDefined();
    // 이 회차에는 AI 의 리소스를 만들지 않는다(held) — 이번 회차에 정리 Pod 를 지웠으니 결과를 확인하러 'soon'(5초) 으로 다시 본다(WP-3015 리뷰 6)
    expect(first.retry).toBe('soon');

    // 정리 Pod 가 지우는 중인 동안에도 만들지 않는다 — 짧게('soon') 다시 보러 온다
    cluster.calls.length = 0;
    const second = await reconciler.reconcileOnce();
    expect(cluster.calls).toEqual([]); // 기록의 left-at 은 첫 회차에 새로 했으니 다시 쓰지 않는다
    expect(second.retry).toBe('soon');
    cluster.finishPodDeletion('agent-sweep-42');
    const third = await reconciler.reconcileOnce();
    expect(cluster.calls).toContain('apply Pod/agent-42');
    expect(third.retry).not.toBe('soon');
    // 새 Pod 는 기록 노드에 고정되고, 기록은 Secret 에 노드가 보인 다음 회차에 지운다
    expect(termsOf(cluster)).toEqual(pinnedTerms('n1'));
    cluster.calls.length = 0;
    await reconciler.reconcileOnce();
    expect(cluster.calls).toContain('delete ConfigMap/agent-42-leftover');
  });

  it('기록 없는 정리 Pod 가 남은 채 desired 에 있는 AI 도 그 Pod 가 사라질 때까지 만들지 않는다', async () => {
    const cluster = new FakeCluster();
    seedSweep(cluster, 42, 'n1', { phase: 'Running' });
    const { reconciler } = makeSweeper(cluster, new FakeWorks(desired([desiredAgent()])));
    const first = await reconciler.reconcileOnce();
    expect(cluster.calls).toEqual(['delete Pod/agent-sweep-42']);
    // 고아 정리 Pod 를 지운 held — 결과를 확인하러 'soon'(5초) 으로 다시 본다(WP-3015 리뷰 6). Pod 를 지우지 못한 held 만 주기 조회에 맡긴다
    expect(first.retry).toBe('soon');

    cluster.finishPodDeletion('agent-sweep-42');
    await reconciler.reconcileOnce();
    expect(cluster.calls).toContain('apply Pod/agent-42');
  });

  it('정리 Pod 삭제(취소)가 실패하면 기록을 두고 그 AI 는 이번 회차에 만들지 않는다', async () => {
    const cluster = new FakeCluster();
    const agent = desiredAgent();
    seedRecord(cluster, 42, 'n1', NOW);
    seedSweep(cluster, 42, 'n1', { phase: 'Pending' });
    let failDelete = true;
    const original = cluster.delete.bind(cluster);
    cluster.delete = async (kind, name) => {
      if (failDelete && kind === 'Pod' && name === 'agent-sweep-42') {
        cluster.calls.push(`delete ${kind}/${name}`);
        throw new ClusterError('delete', 'Pod', name, 500, 'InternalError');
      }
      return original(kind, name);
    };
    const { reconciler, clock } = makeSweeper(cluster, new FakeWorks(desired([agent])));
    advance(clock, 8 * DAY);

    const first = await reconciler.reconcileOnce();
    // 지우기가 실패한 회차 — 힌트 없이 경고 로그만 남고 다음 조정 주기에 다시 본다(WP-3015 리뷰 5)
    expect(first.retry).toBeUndefined();
    // 정리 Pod 가 아직 돌 수 있으니 기록을 남기고 AI 의 Pod·Secret 은 만들지 않는다
    expect(recordOf(cluster)).toBeDefined();
    expect(cluster.calls.some((c) => c.startsWith('apply Pod/agent-42') || c.startsWith('apply Secret/agent-42'))).toBe(false);

    // 삭제가 되면 다음 회차에 정리가 취소되고, 정리 Pod 가 사라진 회차에 AI 가 만들어진다
    failDelete = false;
    await reconciler.reconcileOnce();
    // 기록은 Secret 에 노드가 적힐 때까지 남는다(WP-3002)
    expect(recordOf(cluster)).toBeDefined();
    expect(cluster.calls).not.toContain('apply Pod/agent-42');
    cluster.finishPodDeletion('agent-sweep-42');
    await reconciler.reconcileOnce();
    expect(cluster.calls).toContain('apply Pod/agent-42');
  });

  it('기록을 못 쓰면 Secret 을 지우지 않고 다음 회차에 다시 한다', async () => {
    const cluster = new FakeCluster();
    seedLeaving(cluster, { podNode: 'n1', secretNode: 'n1' });
    cluster.rejectApply = (obj) =>
      obj.metadata?.name === 'agent-42-leftover' ? new ClusterError('apply', 'ConfigMap', 'agent-42-leftover', 403, 'Forbidden') : undefined;
    const { reconciler } = makeSweeper(cluster, new FakeWorks(desired([])));
    await reconciler.reconcileOnce();
    expect(cluster.calls).toContain('apply ConfigMap/agent-42-leftover');
    expect(cluster.calls).not.toContain('delete Secret/agent-42');
    expect(cluster.get('Secret', 'agent-42')).toBeDefined();

    cluster.rejectApply = undefined;
    await reconciler.reconcileOnce();
    expect(recordOf(cluster)).toBeDefined();
    expect(cluster.calls).toContain('delete Secret/agent-42');
  });

  it('그 AI 의 Pod 나 Secret 이 남아 있으면 유예가 지나도 정리 Pod 를 만들지 않는다', async () => {
    const cluster = new FakeCluster();
    seedLeaving(cluster, { podNode: 'n1', secretNode: 'n1' });
    seedRecord(cluster, 42, 'n1', NOW);
    const { reconciler, clock } = makeSweeper(cluster, new FakeWorks(desired([])));
    advance(clock, 8 * DAY);

    // Pod 는 지우는 중이고 Secret 도 지우는 회차 — 아직 폴더를 쓸 수 있다
    await reconciler.reconcileOnce();
    expect(cluster.calls).not.toContain('apply Pod/agent-sweep-42');

    // Pod 가 사라지고 Secret 만 남은 회차
    cluster.finishPodDeletion('agent-42');
    cluster.objects.delete('ConfigMap/agent-42');
    cluster.seed(buildAgentSecret(42, ctx.locationId, 'agents', {}, {}));
    cluster.calls.length = 0;
    await reconciler.reconcileOnce();
    expect(cluster.calls).not.toContain('apply Pod/agent-sweep-42');

    // 모두 사라진 다음 회차에야 정리 Pod — Pod 를 만든 뒤에 시작 표시를 적는다
    cluster.calls.length = 0;
    await reconciler.reconcileOnce();
    expect(cluster.calls).toEqual(['apply Pod/agent-sweep-42', 'apply ConfigMap/agent-42-leftover']);
  });

  it('정리 Pod 가 끝나면 Pod·기록을 지우고 다음 관찰 보고에 STOPPED 와 노드·크기를 싣는다', async () => {
    const cluster = new FakeCluster();
    cluster.instantPodDelete = true;
    seedRecord(cluster, 42, 'n1', NOW);
    seedSweep(cluster, 42, 'n1', succeeded('2048'));
    const works = new FakeWorks(desired([]));
    const { reconciler, clock, logs } = makeSweeper(cluster, works);
    advance(clock, 8 * DAY);
    await reconciler.reconcileOnce();
    expect(cluster.get('Pod', 'agent-sweep-42')).toBeUndefined();
    expect(recordOf(cluster)).toBeUndefined();
    expect(logs).toContainEqual(['info', '작업 폴더를 지웠습니다', { agentUserId: 42, node: 'n1', freedKiB: 2048 }]);

    await reconciler.reportObserved();
    const reported = works.reportObserved.mock.calls.at(-1)?.[0] ?? [];
    expect(reported).toEqual([
      {
        agentUserId: 42,
        observedGeneration: null,
        failedGeneration: null,
        phase: 'STOPPED',
        message: '작업 폴더를 정리했습니다 — n1 2.0 MiB',
        cpuMillicores: null,
        memoryBytes: null,
        startedAt: null,
        podUid: null,
      },
    ]);

    // 받아들여졌으니 다음 보고에는 되풀이하지 않는다(다른 위치로 옮긴 AI 의 STOPPING 보고와 번갈아 보이지 않게)
    advance(clock, 60_000);
    await reconciler.reportObserved();
    expect(works.reportObserved.mock.calls.at(-1)?.[0]).toEqual([]);
  });

  it('보내기가 실패하면 알림을 남겨 다음 보고에 다시 싣고, 받아들여지지 못한 채 6 시간이 지나면 버린다', async () => {
    const cluster = new FakeCluster();
    cluster.instantPodDelete = true;
    seedRecord(cluster, 42, 'n1', NOW);
    seedSweep(cluster, 42, 'n1', succeeded('2048'));
    const works = new FakeWorks(desired([]));
    const { reconciler, clock } = makeSweeper(cluster, works);
    advance(clock, 8 * DAY);
    await reconciler.reconcileOnce();

    works.reportObserved.mockRejectedValueOnce(new Error('503'));
    await expect(reconciler.reportObserved()).rejects.toThrow('503');
    await reconciler.reportObserved();
    expect(works.reportObserved.mock.calls.at(-1)?.[0]?.[0]).toMatchObject({ agentUserId: 42, message: '작업 폴더를 정리했습니다 — n1 2.0 MiB' });

    // 계속 못 보낸 알림은 6 시간 뒤 버린다
    const cluster2 = new FakeCluster();
    cluster2.instantPodDelete = true;
    seedRecord(cluster2, 42, 'n1', NOW);
    seedSweep(cluster2, 42, 'n1', succeeded('2048'));
    const works2 = new FakeWorks(desired([]));
    const second = makeSweeper(cluster2, works2);
    advance(second.clock, 8 * DAY);
    await second.reconciler.reconcileOnce();
    advance(second.clock, 8 * DAY + RESTART_NOTICE_MS + 60_000);
    await second.reconciler.reportObserved();
    expect(works2.reportObserved.mock.calls.at(-1)?.[0]).toEqual([]);
  });

  it('폴더가 이미 없어 해방한 용량이 0 이면 알림을 싣지 않는다', async () => {
    const cluster = new FakeCluster();
    cluster.instantPodDelete = true;
    seedRecord(cluster, 42, 'n1', NOW);
    seedSweep(cluster, 42, 'n1', succeeded('0'));
    const works = new FakeWorks(desired([]));
    const { reconciler, logs } = makeSweeper(cluster, works);
    await reconciler.reconcileOnce();
    expect(recordOf(cluster)).toBeUndefined();
    expect(logs).toContainEqual(['info', '지울 작업 폴더가 이미 없었습니다', { agentUserId: 42, node: 'n1' }]);
    await reconciler.reportObserved();
    expect(works.reportObserved.mock.calls.at(-1)?.[0]).toEqual([]);
  });

  it('지운 용량을 모르면 보고 문구에 크기를 뺀다', async () => {
    const cluster = new FakeCluster();
    cluster.instantPodDelete = true;
    seedRecord(cluster, 42, 'n1', NOW);
    seedSweep(cluster, 42, 'n1', succeeded(''));
    const works = new FakeWorks(desired([]));
    const { reconciler } = makeSweeper(cluster, works);
    await reconciler.reconcileOnce();
    await reconciler.reportObserved();
    expect(works.reportObserved.mock.calls.at(-1)?.[0]?.[0]?.message).toBe('작업 폴더를 정리했습니다 — n1');
  });

  it('연속 회차 — 표시가 남은 채 10 분이 지난 뒤 새 정리 Pod 를 만들고 표시 시각을 다시 적는다', async () => {
    const cluster = new FakeCluster();
    cluster.instantPodDelete = true;
    seedRecord(cluster, 42, 'n1', NOW);
    // 기록이 이미 정리를 시작한 상태 — 10 분 지나면 새 정리 Pod 를 만든다
    cluster.objects.set('ConfigMap/agent-42-leftover', {
      ...cluster.objects.get('ConfigMap/agent-42-leftover')!,
      metadata: {
        ...cluster.objects.get('ConfigMap/agent-42-leftover')!.metadata!,
        annotations: { ...cluster.objects.get('ConfigMap/agent-42-leftover')!.metadata!.annotations, 'genia.works/sweep-started': new Date(NOW.getTime() - SWEEP_RETRY_MS - 1).toISOString() },
      },
    });
    const { reconciler, clock } = makeSweeper(cluster, new FakeWorks(desired([])));
    advance(clock, 7 * DAY);
    await reconciler.reconcileOnce();
    // 새 정리 Pod 를 만들고, 표시는 이번 회차의 시각으로 다시 적는다
    expect(cluster.calls).toContain('apply Pod/agent-sweep-42');
    const marked = cluster.objects.get('ConfigMap/agent-42-leftover')?.metadata?.annotations?.['genia.works/sweep-started'];
    expect(marked).toBe(clock.now.toISOString());
  });

  it('실패한 정리 Pod 는 10 분이 지난 뒤에만 지워 다시 만든다', async () => {
    const cluster = new FakeCluster();
    cluster.instantPodDelete = true;
    seedRecord(cluster, 42, 'n1', NOW);
    seedSweep(cluster, 42, 'n1', failedAt(new Date(NOW.getTime() + 8 * DAY - 5 * 60_000)));
    const { reconciler, clock } = makeSweeper(cluster, new FakeWorks(desired([])));
    advance(clock, 8 * DAY);
    await reconciler.reconcileOnce();
    // 실패를 처음 본 회차 — 먼저 돌았다는 증거(sweep-ran)만 기록에 적고 Pod 는 아직 지우지 않는다(재시도 간격 전)
    expect(cluster.calls).toEqual(['apply ConfigMap/agent-42-leftover']);

    advance(clock, 8 * DAY + 6 * 60_000); // 실패한 지 11 분
    cluster.calls.length = 0;
    await reconciler.reconcileOnce();
    expect(cluster.calls).toEqual(['delete Pod/agent-sweep-42']);
    expect(recordOf(cluster)).toBeDefined();

    // 다음 회차에 다시 만들어진다 — Pod 를 만든 뒤에 시작 표시를 적는다
    cluster.calls.length = 0;
    await reconciler.reconcileOnce();
    expect(cluster.calls).toEqual(['apply Pod/agent-sweep-42', 'apply ConfigMap/agent-42-leftover']);
  });

  it('기능이 꺼진 설정이면 기존 기록·정리 Pod 가 있어도 아무것도 하지 않는다', async () => {
    for (const cfg of [
      runnerConfig({ workDiskType: 'hostPath', workSweepGraceDays: 0 }),
      runnerConfig({ workDiskType: 'pvc', workSweepGraceDays: 7 }),
    ]) {
      const cluster = new FakeCluster();
      seedRecord(cluster, 42, 'n1', NOW);
      seedRecord(cluster, 43, 'n1', NOW);
      seedSweep(cluster, 43, 'n1', succeeded('1'));
      const { reconciler, clock } = makeSweeper(cluster, new FakeWorks(desired([])), cfg);
      advance(clock, 30 * DAY);
      await reconciler.reconcileOnce();
      expect(cluster.calls).toEqual([]);
    }
  });

  it('기록·정리 Pod 는 genia.works/agent 라벨이 없어 기존 조정이 그 AI 를 만들거나 지우려 들지 않는다', async () => {
    const cluster = new FakeCluster();
    seedRecord(cluster, 42, 'n1', NOW);
    seedSweep(cluster, 42, 'n1', { phase: 'Running' });
    const { reconciler } = makeSweeper(cluster, new FakeWorks(desired([])));
    const result = await reconciler.reconcileOnce();
    // 정리 Pod 가 돌고 있음을 기록에 적는다(sweep-ran) — Pod 가 지워져도 폴더를 다시 정리할지 가릴 수 있는 유일한 증거(WP-3015 리뷰 3)
    expect(cluster.calls).toEqual(['apply ConfigMap/agent-42-leftover']);
    // 정리 Pod 가 도는 동안은 끝나기를 기다리러 곧 다시 온다
    expect(result.retry).toBe('wait');
  });

  it('기록 없는 정리 Pod 는 지운다(경고)', async () => {
    const cluster = new FakeCluster();
    cluster.instantPodDelete = true;
    seedSweep(cluster, 42, 'n1', { phase: 'Running' });
    const { reconciler, logs } = makeSweeper(cluster, new FakeWorks(desired([])));
    await reconciler.reconcileOnce();
    expect(cluster.calls).toEqual(['delete Pod/agent-sweep-42']);
    expect(logs.some((l) => l[0] === 'warn' && l[1] === '기록 없는 정리 Pod 를 지웁니다')).toBe(true);
  });

  it('읽을 수 없는 기록은 지우지 않고 경고한다', async () => {
    const cluster = new FakeCluster();
    const record = buildLeftoverConfigMap(42, ctx.locationId, 'agents', 'n1', NOW);
    record.metadata!.annotations = {};
    cluster.seed(record);
    const { reconciler, logs } = makeSweeper(cluster, new FakeWorks(desired([])));
    await reconciler.reconcileOnce();
    expect(cluster.calls).toEqual([]);
    expect(recordOf(cluster)).toBeDefined();
    expect(logs.some((l) => l[0] === 'warn' && l[1] === '읽을 수 없는 작업 폴더 정리 기록이 있습니다')).toBe(true);
  });

  it('한 건의 실패가 다른 기록을 막지 않고, 정리 쪽 실패는 짧은 재시도 힌트를 만들지 않는다', async () => {
    const cluster = new FakeCluster();
    seedRecord(cluster, 42, 'n1', NOW);
    seedRecord(cluster, 43, 'n2', NOW);
    cluster.rejectApply = (obj) =>
      obj.metadata?.name === 'agent-sweep-42' ? new ClusterError('apply', 'Pod', 'agent-sweep-42', 403, 'Forbidden') : undefined;
    const { reconciler, clock, logs } = makeSweeper(cluster, new FakeWorks(desired([])));
    advance(clock, 8 * DAY);

    await reconciler.reconcileOnce();
    // 42 가 거절돼도 43 은 만들어진다
    expect(cluster.get('Pod', 'agent-sweep-43')).toBeDefined();
    expect(cluster.get('Pod', 'agent-sweep-42')).toBeUndefined();
    expect(logs.some((l) => l[0] === 'warn' && String(l[1]).startsWith('작업 폴더 정리 실패'))).toBe(true);

    // 거절(쿼터·PodSecurity)이든 일시 오류든 정리 Pod 만들기 실패는 다음 주기에 맡긴다 — 짧은 힌트를 주면 실패가 이어지는 동안 조정이 계속 돈다
    const alone = new FakeCluster();
    seedRecord(alone, 42, 'n1', NOW);
    alone.rejectApply = () => new ClusterError('apply', 'Pod', 'agent-sweep-42', 403, 'Forbidden');
    const second = makeSweeper(alone, new FakeWorks(desired([])));
    advance(second.clock, 8 * DAY);
    expect((await second.reconciler.reconcileOnce()).retry).toBeUndefined();
    alone.rejectApply = () => new ClusterError('apply', 'Pod', 'agent-sweep-42', 500, 'InternalError');
    expect((await second.reconciler.reconcileOnce()).retry).toBeUndefined();
  });

  it('돌아온 AI 의 정리 Pod 만들기가 거절돼도 apply 전에 붙들어 그 회차에 AI 를 만들지 않는다(WP-3015 리뷰 3)', async () => {
    const cluster = new FakeCluster();
    const agent = desiredAgent();
    // 증거(sweep-ran)가 있는 기록 — 폴더는 반쯤 지워졌을 수 있어 정리를 마칠 때까지 그 AI 는 앉아 있을 수 없다
    seedRecord(cluster, 42, 'n1', NOW, { sweepRan: NOW });
    cluster.rejectApply = (obj) =>
      obj.metadata?.name === 'agent-sweep-42' ? new ClusterError('apply', 'Pod', 'agent-sweep-42', 403, 'Forbidden') : undefined;
    const { reconciler, clock, logs } = makeSweeper(cluster, new FakeWorks(desired([agent])));
    // 재시도 간격은 지났지만 총 기한(SWEEP_GIVE_UP_MS) 안 — 기한이 넘으면 포기(giveUp)가 판정을 이긴다(WP-3015 리뷰 3)
    advance(clock, SWEEP_RETRY_MS + 60_000);

    const first = await reconciler.reconcileOnce();
    // Pod 생성이 거절됐어도 held — 같은 회차에 AI Pod 를 만들지 않는다(apply 전에 붙들기 전엔 표시 쓰기 실패 때와 같이 틈이 났다)
    expect(cluster.get('Pod', 'agent-sweep-42')).toBeUndefined();
    expect(cluster.calls).not.toContain('apply Pod/agent-42');
    expect(logs.some((l) => l[0] === 'warn' && String(l[1]).startsWith('작업 폴더 정리 실패'))).toBe(true);
    // 정리 Pod 만들기 실패는 짧은 힌트를 만들지 않는다 — 다음 주기에 다시 한다(WP-3015 리뷰 5)
    expect(first.retry).toBeUndefined();
  });

  it('sweep-ran 표시를 쓰지 못하면 같은 회차에 실패한 정리 Pod 를 지우지 않는다(WP-3015 리뷰 4)', async () => {
    const cluster = new FakeCluster();
    const agent = desiredAgent();
    // 증거 표시가 아직 없는 실패 정리 Pod — 표시 쓰기가 실패하면 그 Failed Pod 가 유일한 증거라 이번 회차에 지우면 안 된다
    seedRecord(cluster, 42, 'n1', NOW);
    seedSweep(cluster, 42, 'n1', failedAt(NOW));
    cluster.rejectApply = (obj) =>
      obj.metadata?.name === 'agent-42-leftover' ? new ClusterError('apply', 'ConfigMap', 'agent-42-leftover', 500, 'InternalError') : undefined;
    const { reconciler, clock, logs } = makeSweeper(cluster, new FakeWorks(desired([agent])));
    advance(clock, 8 * DAY);

    await reconciler.reconcileOnce();
    // 기록에 증거가 없으니 Pod 를 지우지 않는다(wait) — 다음 회차가 표시를 다시 쓴다
    expect(cluster.calls).not.toContain('delete Pod/agent-sweep-42');
    expect(cluster.get('Pod', 'agent-sweep-42')).toBeDefined();
    expect(logs.some((l) => l[0] === 'warn' && String(l[1]).startsWith('정리를 시작했다는 표시를 쓰지 못했습니다'))).toBe(true);
    // 원인 없는 증거 기록과 무관하게 desired AI 는 held — 그 회차에 만들지 않는다
    expect(cluster.calls).not.toContain('apply Pod/agent-42');
  });

  it('정리 Pod 를 Running 으로 보면 증거(sweep-ran)를 적는다 — 지우는 중(deleting)도 rm 이 돌았기 때문에 증거다(WP-3015 리뷰 4)', async () => {
    // 도는 중 — rm 이 돌았다는 유일한 증거라 기록에 먼저 적는다(판정보다 먼저, 리뷰 4)
    const ran = new FakeCluster();
    seedRecord(ran, 42, 'n1', NOW);
    seedSweep(ran, 42, 'n1', { phase: 'Running' });
    const { reconciler, clock } = makeSweeper(ran, new FakeWorks(desired([])));
    advance(clock, 60_000);
    await reconciler.reconcileOnce();
    expect(recordOf(ran)?.metadata?.annotations).toHaveProperty(ANN_SWEEP_RAN);

    // 지우는 중(deleting)인 Running 도 증거다 — 취소·재시도의 DELETE 가 받아들여진 뒤 kubelet 이 rm 을 시작한 Pod 라,
    // 여기서 빼면 증거 없는 기록이 되어 keepRecord 로 다시 이어지고 반쯤 지워진 폴더에 고정될 수 있다(리뷰 4).
    // 취소와의 경합은 여기가 아니라 취소의 Pod 삭제 resourceVersion 전제 조건(409 → 다음 회차로 미룸)이 맡는다
    const deleting = new FakeCluster();
    seedRecord(deleting, 42, 'n1', NOW);
    seedSweep(deleting, 42, 'n1', { phase: 'Running' });
    deleting.get<V1Pod>('Pod', 'agent-sweep-42')!.metadata!.deletionTimestamp = NOW;
    const { reconciler: r2, clock: clock2 } = makeSweeper(deleting, new FakeWorks(desired([])));
    advance(clock2, 60_000);
    await r2.reconcileOnce();
    expect(recordOf(deleting)?.metadata?.annotations).toHaveProperty(ANN_SWEEP_RAN);
  });

  it('떠난 AI 의 지우는 중 정리 Pod 는 5초 soon 힌트를 내지 않는다 — 주기 조회에 맡긴다(WP-3015 리뷰 2)', async () => {
    const cluster = new FakeCluster();
    seedRecord(cluster, 42, 'n1', NOW, { sweepRan: NOW });
    seedSweep(cluster, 42, 'n1', { phase: 'Running' });
    // 죽은 노드에서 Terminating 에 멈춘 떠난 AI 의 정리 Pod — desired 가 아니면 힌트를 주면 5초마다 전체 조정이 끝없이 돈다
    cluster.get<V1Pod>('Pod', 'agent-sweep-42')!.metadata!.deletionTimestamp = NOW;
    const { reconciler } = makeSweeper(cluster, new FakeWorks(desired([])));
    const first = await reconciler.reconcileOnce();
    expect(first.retry).toBeUndefined();

    // desired(돌아온) AI 는 곧 사라지는 Pod 를 확인하러 짧게('soon') 다시 본다 — 기존 동작 유지
    const same = new FakeCluster();
    seedRecord(same, 42, 'n1', NOW, { sweepRan: NOW });
    seedSweep(same, 42, 'n1', { phase: 'Running' });
    same.get<V1Pod>('Pod', 'agent-sweep-42')!.metadata!.deletionTimestamp = NOW;
    const { reconciler: r2 } = makeSweeper(same, new FakeWorks(desired([desiredAgent()])));
    const second = await r2.reconcileOnce();
    expect(second.retry).toBe('soon');
  });

  it('정리 Pod 재시도 삭제가 실패해도 그 회차에 AI 를 만들지 않는다(WP-3015 리뷰 3)', async () => {
    const cluster = new FakeCluster();
    const agent = desiredAgent();
    // 증거(sweep-ran)가 기록에 있는 실패 정리 Pod — 지우기가 실패해도 폴더는 반쯤 지워졌을 수 있다
    seedRecord(cluster, 42, 'n1', NOW, { sweepRan: NOW });
    seedSweep(cluster, 42, 'n1', failedAt(NOW));
    const original = cluster.delete.bind(cluster);
    cluster.delete = async (kind, name) => {
      if (kind === 'Pod' && name === 'agent-sweep-42') {
        cluster.calls.push(`delete ${kind}/${name}`);
        throw new ClusterError('delete', 'Pod', name, 500, 'InternalError');
      }
      return original(kind, name);
    };
    const { reconciler, clock, logs } = makeSweeper(cluster, new FakeWorks(desired([agent])));
    advance(clock, 8 * DAY);

    const first = await reconciler.reconcileOnce();
    expect(cluster.calls).toContain('delete Pod/agent-sweep-42');
    // 지우기 전에 붙들었으므로 삭제가 실패해도 AI Pod 을 만들지 않는다
    expect(cluster.calls).not.toContain('apply Pod/agent-42');
    // 일시 오류는 힌트 없이 경고만 — 다음 주기에 다시 한다
    expect(first.retry).toBeUndefined();
    expect(logs.some((l) => l[0] === 'warn' && String(l[1]).startsWith('작업 폴더 정리 실패'))).toBe(true);
  });

  it('증거가 있는 돌아온 AI 는 실제 리소스가 남아 있는 동안 정리 Pod 를 만들지 않고 기록을 취소한다(WP-3015 리뷰 2)', async () => {
    const cluster = new FakeCluster();
    const agent = desiredAgent();
    // AI Pod 가 아직 살아 있고(sweepRan 기록) — 그 리소스가 지금 그 폴더를 쓴다
    seedRunningAgent(cluster, agent);
    seedRecord(cluster, 42, 'n1', NOW, { sweepStarted: NOW, sweepRan: NOW });
    const { reconciler, clock, logs } = makeSweeper(cluster, new FakeWorks(desired([agent])));
    // 재시도 간격은 지났지만 총 기한 안 — 지울 주체가 없어 기다려도 풀리지 않으므로 기록을 취소한다
    advance(clock, SWEEP_RETRY_MS + 60_000);

    const first = await reconciler.reconcileOnce();
    // 새 정리 Pod 를 만들지 않는다 — 만들면 그 Pod 가 지금 쓰는 폴더를 지운다
    expect(cluster.get('Pod', 'agent-sweep-42')).toBeUndefined();
    expect(cluster.calls).not.toContain('apply Pod/agent-sweep-42');
    // held 가 아니라 기록만 지우고 정상 조정으로 돌린다 — 영영 조정되지 않는 AI 를 막는다
    expect(recordOf(cluster)).toBeUndefined();
    expect(logs).toContainEqual(['warn', '돌아온 AI 가 이미 그 작업 폴더를 쓰고 있어 정리 기록을 취소했습니다 — 폴더는 그대로 둡니다', { agentUserId: 42 }]);
    expect(first.retry).toBeUndefined();
  });

  it('경고 취소는 회차의 기록 맵에서도 빼 같은 회차가 Secret 에 기록 노드를 이어 적지 않는다(WP-3015 리뷰 3)', async () => {
    const cluster = new FakeCluster();
    const agent = desiredAgent();
    // Pod 없이 Secret 만 남은 AI — 실제 리소스(Secret)가 남아 지울 주체가 없는 상태(경고 취소 갈래)
    cluster.seed(buildAgentSecret(42, ctx.locationId, 'agents', { 'agent-key': 'ak_old' }, {}));
    seedRecord(cluster, 42, 'n1', NOW, { sweepStarted: NOW, sweepRan: NOW });
    const { reconciler, clock, logs } = makeSweeper(cluster, new FakeWorks(desired([agent])));
    // 재시도 간격은 지났지만 총 기한(SWEEP_GIVE_UP_MS) 안 — giveUp 이 아니라 경고 취소로 간다
    advance(clock, SWEEP_RETRY_MS + 60_000);

    const first = await reconciler.reconcileOnce();
    // 기록 ConfigMap 을 지우면서 회차의 기록 맵(leftoverById)에서도 뺀다 — 남기면 같은 회차의 ensureSecret 이 기록 노드를
    // Secret 에 이어 적어(옛 코드) 새 Pod 를 반쯤 지워진 폴더 노드에 고정한다(리뷰 3)
    expect(recordOf(cluster)).toBeUndefined();
    expect(workNodeOf(cluster)).toBeUndefined();
    expect(logs).toContainEqual(['warn', '돌아온 AI 가 이미 그 작업 폴더를 쓰고 있어 정리 기록을 취소했습니다 — 폴더는 그대로 둡니다', { agentUserId: 42 }]);
    // held 가 아니므로 그 회차에 정상 조정으로 AI Pod 를 만든다
    expect(cluster.calls).toContain('apply Pod/agent-42');
    expect(first.retry).toBeUndefined();
  });

  it('정리가 총 기한(SWEEP_GIVE_UP_MS)을 넘으면 기록·정리 Pod 를 버리고 held 하지 않는다(WP-3015 리뷰 3·7)', async () => {
    const cluster = new FakeCluster();
    cluster.instantPodDelete = true;
    const agent = desiredAgent();
    // 증거만 있고 시작 표시·정리 Pod 가 없는 기록 — 첫 증거로부터 기한이 이미 지난 상태
    seedRecord(cluster, 42, 'n1', NOW, { sweepRan: NOW });
    const { reconciler, clock, logs } = makeSweeper(cluster, new FakeWorks(desired([agent])));
    // 첫 회차 — desired 로 처음 본 시각을 적어 둔다(기한은 증거·돌아온 시각 중 늦은 쪽부터 잰다, 리뷰 7).
    // 이 회차는 기한이 안 지나 기록을 그대로 두고 기다린다
    await reconciler.reconcileOnce();
    expect(recordOf(cluster)).toBeDefined();
    logs.length = 0;
    advance(clock, SWEEP_GIVE_UP_MS + 60_000);

    await reconciler.reconcileOnce();
    // 기록을 버린다 — ensureSecret 이 옛 노드를 잇지 않아 고정 없이 새 폴더로 뜬다
    expect(recordOf(cluster)).toBeUndefined();
    expect(logs).toContainEqual(['warn', '작업 폴더 정리가 기한을 넘겨 기록을 버렸습니다 — 고정 없이 새 작업 폴더로 뜹니다', { agentUserId: 42 }]);
    // held 로 잡지 않는다 — 기록이 없어 옛 노드를 잇지 않고 그 회차에 정상 조정으로 뜬다(기록 없는 고정)
    expect(logs.some((l) => l[1] === '떠나기 전 작업 디스크 노드를 이어 적었습니다')).toBe(false);
    expect(cluster.calls).toContain('apply Pod/agent-42');
    expect(cluster.calls).not.toContain('apply ConfigMap/agent-42-leftover');
  });

  it('giveUp 회차에 Pod 가 없어도 옛 노드 친화 제한(excludeNode)을 지킨다 — 제한 없이 옛 노드에 앉지 않는다(WP-3015 리뷰 1)', async () => {
    const cluster = new FakeCluster();
    cluster.instantPodDelete = true;
    const agent = desiredAgent();
    // 증거만 있고 Pod 는 없는 기록 — giveUp 은 정리 Pod 가 없는 회차에 난다
    seedRecord(cluster, 42, 'n1', NOW, { sweepRan: NOW });
    const { reconciler, clock } = makeSweeper(cluster, new FakeWorks(desired([agent])));
    // 첫 회차 — 기한이 안 지나 기록을 그대로 두고(held), Pod 를 만들지 않는다
    await reconciler.reconcileOnce();
    expect(cluster.calls).not.toContain('apply Pod/agent-42');
    advance(clock, SWEEP_GIVE_UP_MS + 60_000);

    // giveUp 회차 — Pod 가 없어 ensureSecret 이 지나가는데, 그래도 같은 회차에 만드는 Pod 는 옛 노드(n1)에서만 뜨지 않아야 한다.
    // Pod 없음을 이유로 제한을 풀면(옛 코드) 그 Pod 가 제한 없이 n1 에 앉아 반쯤 지워진 같은 hostPath 를 다시 쓴다(리뷰 1)
    await reconciler.reconcileOnce();
    expect(recordOf(cluster)).toBeUndefined();
    expect(cluster.calls).toContain('apply Pod/agent-42');
    expect(termsOf(cluster)).toEqual([{ matchFields: [{ key: 'metadata.name', operator: 'NotIn', values: ['n1'] }] }]);
    expect(workNodeOf(cluster)).toBeUndefined();

    // 다음 회차 — Pod 가 아직 노드를 모르면(Pending) 제한을 풀지 않는다(그 노드에 앉을 수 있다)
    await reconciler.reconcileOnce();
    expect(termsOf(cluster)).toEqual([{ matchFields: [{ key: 'metadata.name', operator: 'NotIn', values: ['n1'] }] }]);
    expect(workNodeOf(cluster)).toBeUndefined();

    // 다른 노드에 앉은 것(지우는 중 아님)을 확인하는 회차 — 기록이 아닌 **다른 해제 경로**(리뷰 1): 친화 제한과 옛 고정 비움을
    // 동시에 푼다. 풀리지 않으면 옛 고정 비움이 매 회차 되풀이되어 work-node 가 적히지 않는다
    cluster.get<V1Pod>('Pod', 'agent-42')!.spec!.nodeName = 'n2';
    await reconciler.reconcileOnce();
    expect(workNodeOf(cluster)).toBe('n2');

    // 풀린 뒤 새로 만드는 Pod 는 옛 노드 제한이 없고 고정(n2)으로만 간다 — n1 은 영영 뜨지 않는다
    await cluster.delete('Pod', 'agent-42');
    cluster.calls.length = 0;
    await reconciler.reconcileOnce();
    expect(cluster.calls).toContain('apply Pod/agent-42');
    expect(termsOf(cluster)).toEqual([{ matchFields: [{ key: 'metadata.name', operator: 'In', values: ['n2'] }] }]);
  });

  it('총 기한을 넘긴 정리가 Secret 에 이미 적힌 옛 고정도 비운다(WP-3015 리뷰 1·3·7)', async () => {
    const cluster = new FakeCluster();
    cluster.instantPodDelete = true;
    const agent = desiredAgent();
    seedRunningAgent(cluster, agent);
    // 앞 회차가 옛 노드를 Secret 에 잇고 난 뒤 증거가 생겨 기한이 지난 기록 + 아직 시작 전(Pending)인 정리 Pod
    const secret = cluster.get<V1Secret>('Secret', 'agent-42')!;
    secret.metadata!.annotations = { ...secret.metadata!.annotations, 'genia.works/work-node': 'n1' };
    seedRecord(cluster, 42, 'n1', NOW, { sweepStarted: NOW, sweepRan: NOW });
    seedSweep(cluster, 42, 'n1', { phase: 'Pending' });
    const { reconciler, clock, logs } = makeSweeper(cluster, new FakeWorks(desired([agent])));
    // 첫 회차 — desired 로 처음 본 시각을 적어 둔다(리뷰 7 — 기한은 돌아온 시각부터 잰다). 정리 Pod 가 있어 기록은 그대로 둔다
    await reconciler.reconcileOnce();
    expect(recordOf(cluster)).toBeDefined();
    logs.length = 0;
    advance(clock, SWEEP_GIVE_UP_MS + 60_000);

    // 정리 Pod 가 있는 회차는 기록을 버리지 않는다(리뷰 1) — 기한 초과 재시도로 Pod 만 지운다
    await reconciler.reconcileOnce();
    expect(recordOf(cluster)).toBeDefined();
    expect(cluster.get('Pod', 'agent-sweep-42')).toBeUndefined();

    // Pod 가 없어 마침내 포기한다 — 기록을 넘긴 옮긴 노드 기록도 함께 쓰고(리뷰 3 — 옛 폴더가 미정리로 남지 않게),
    // Secret 에 적힌 옛 고정까지 비운다
    logs.length = 0;
    await reconciler.reconcileOnce();
    expect(recordOf(cluster)).toBeUndefined();
    expect(cluster.get<V1Secret>('Secret', 'agent-42')!.metadata!.annotations).not.toHaveProperty('genia.works/work-node');
    expect(logs.some((l) => l[1] === '작업 폴더 고정을 지웠습니다 — 고정 없이 새 작업 폴더로 뜹니다')).toBe(true);
    expect(cluster.get('ConfigMap', movedName(42, 'n1'))).toBeDefined();
  });

  it('총 기한을 넘긴 정리는 Pod 가 있는 회차에 Pod 만 지우고, Pod 없는 다음 회차에 기록을 버린다 — held 없이 그 회차에 AI 를 띄운다(WP-3015 리뷰 1·3·5)', async () => {
    const cluster = new FakeCluster();
    cluster.instantPodDelete = true;
    const agent = desiredAgent();
    // 증거가 있고 시작 전(Pending) 정리 Pod 가 아직 남은 기록 — 첫 증거부터 기한이 지난 상태
    seedRecord(cluster, 42, 'n1', NOW, { sweepStarted: NOW, sweepRan: NOW });
    seedSweep(cluster, 42, 'n1', { phase: 'Pending' });
    const { reconciler, clock, logs } = makeSweeper(cluster, new FakeWorks(desired([agent])));
    // 첫 회차 — desired 시각을 적고 Pod 가 있어 기록을 버리지 않는다(리뷰 1: rm 이 도는 Pod 를 그대로 둔다)
    await reconciler.reconcileOnce();
    expect(recordOf(cluster)).toBeDefined();
    expect(cluster.get('Pod', 'agent-sweep-42')).toBeDefined();
    logs.length = 0;
    advance(clock, SWEEP_GIVE_UP_MS + 60_000);

    // 기한이 지나도 Pod 가 있으면 버리지 않는다 — 기한 초과 재시도(retry)로 **Pod 만** 지우고 기록은 남긴다(리뷰 1)
    await reconciler.reconcileOnce();
    expect(recordOf(cluster)).toBeDefined();
    expect(cluster.get('Pod', 'agent-sweep-42')).toBeUndefined();
    expect(cluster.calls).toContain('delete Pod/agent-sweep-42');
    expect(logs).not.toContainEqual(['warn', '작업 폴더 정리가 기한을 넘겨 기록을 버렸습니다 — 고정 없이 새 작업 폴더로 뜹니다', { agentUserId: 42 }]);

    // 다음 회차 — Pod 가 없어 마침내 기록을 버린다(giveUp). giveUp 은 정리 Pod 가 없는 회차에만 나므로(리뷰 5) held·`soon` 없이
    // 그 회차에 정상 조정으로 뜬다(기록 없는 고정)
    cluster.calls.length = 0;
    await reconciler.reconcileOnce();
    expect(recordOf(cluster)).toBeUndefined();
    expect(logs).toContainEqual(['warn', '작업 폴더 정리가 기한을 넘겨 기록을 버렸습니다 — 고정 없이 새 작업 폴더로 뜹니다', { agentUserId: 42 }]);
    expect(cluster.get<V1Secret>('Secret', 'agent-42')?.metadata?.annotations).not.toHaveProperty('genia.works/work-node');
  });

  it('재시도가 목록 뒤 바뀐 정리 Pod 를 resourceVersion 전제 조건으로 미룬다(WP-3016·리뷰)', async () => {
    const cluster = new FakeCluster();
    const agent = desiredAgent();
    // 기한이 지난 시작 전(Pending) 정리 Pod + 증거(sweep-ran) — 판정은 기록을 남긴 채 Pod 만 지우는 retry
    seedRecord(cluster, 42, 'n1', NOW, { sweepStarted: new Date(NOW.getTime() - SWEEP_PENDING_WAIT_MS - 60_000), sweepRan: NOW });
    seedSweep(cluster, 42, 'n1', { phase: 'Pending' });
    cluster.get<V1Pod>('Pod', 'agent-sweep-42')!.metadata!.resourceVersion = '1';
    const { reconciler, logs } = makeSweeper(cluster, new FakeWorks(desired([agent])));

    // 목록을 돌려준 직후(판정 뒤, 삭제 전) 정리 Pod 가 바뀐 것처럼(그사이 시작될 수 있다) 만든다
    const realList = cluster.listManaged.bind(cluster);
    cluster.listManaged = async (signal) => {
      const snapshot = await realList(signal);
      cluster.get<V1Pod>('Pod', 'agent-sweep-42')!.metadata!.resourceVersion = '2';
      return snapshot;
    };
    const first = await reconciler.reconcileOnce();
    // 전제 조건이 어긋나 지우지 않았다 — 기록·Pod 는 그대로, AI 는 만들지 않고, 경고 대신 알림만 남긴다
    expect(cluster.get<V1Pod>('Pod', 'agent-sweep-42')).toBeDefined();
    expect(recordOf(cluster)).toBeDefined();
    expect(cluster.calls).not.toContain('apply Pod/agent-42');
    expect(logs).toContainEqual(['info', '정리 Pod 상태가 바뀌어 재시도를 다음 회차로 미룹니다', { agentUserId: 42 }]);
    expect(logs.filter((l) => l[1] === '작업 폴더 정리 실패 — 다음 조정 때 다시 합니다')).toEqual([]);
    expect(first.retry).toBeUndefined();
  });

  it('정리 Pod 가 skip(다른 위치의 폴더)으로 끝나면 알림 없이 Pod·기록만 지운다', async () => {
    const cluster = new FakeCluster();
    cluster.instantPodDelete = true;
    seedRecord(cluster, 42, 'n1', NOW);
    seedSweep(cluster, 42, 'n1', succeeded('skip'));
    const works = new FakeWorks(desired([]));
    const { reconciler, logs } = makeSweeper(cluster, works);
    await reconciler.reconcileOnce();
    expect(cluster.get('Pod', 'agent-sweep-42')).toBeUndefined();
    expect(recordOf(cluster)).toBeUndefined();
    expect(logs).toContainEqual(['warn', '작업 폴더가 다른 위치의 것이라 지우지 않았습니다', { agentUserId: 42, node: 'n1' }]);
    expect(logs.some((l) => l[1] === '작업 폴더를 지웠습니다')).toBe(false);

    await reconciler.reportObserved();
    expect(works.reportObserved.mock.calls.at(-1)?.[0]).toEqual([]);
  });

  it('Works 가 STOPPED 보고를 ignored 로 답해도 오류 없이 지나가고 다음 회차도 정상이다', async () => {
    const cluster = new FakeCluster();
    cluster.instantPodDelete = true;
    seedRecord(cluster, 42, 'n1', NOW);
    seedSweep(cluster, 42, 'n1', succeeded('2048'));
    const works = new FakeWorks(desired([]));
    works.reportObserved.mockResolvedValue({ updated: 0, ignored: [42] });
    const { reconciler } = makeSweeper(cluster, works);
    await reconciler.reconcileOnce();
    await expect(reconciler.reportObserved()).resolves.toBeUndefined();
    expect(works.reportObserved.mock.calls.at(-1)?.[0]?.[0]).toMatchObject({ agentUserId: 42, phase: 'STOPPED' });
    cluster.calls.length = 0;
    const next = await reconciler.reconcileOnce();
    expect(cluster.calls).toEqual([]);
    expect(next.retry).toBeUndefined();
  });
});

describe('옮긴 노드 정리(WP-3081)', () => {
  const DAY = 86_400_000;
  const sweepCfg = () => runnerConfig({ workDiskType: 'hostPath', workSweepGraceDays: 7 });
  function makeSweeper(cluster: FakeCluster, works: FakeWorks, cfg = sweepCfg()) {
    const logs: unknown[][] = [];
    const clock = { now: new Date(NOW) };
    const log = {
      info: (...a: unknown[]) => logs.push(['info', ...a]),
      warn: (...a: unknown[]) => logs.push(['warn', ...a]),
      error: (...a: unknown[]) => logs.push(['error', ...a]),
    };
    const reconciler = new Reconciler({ cluster, works, cfg, now: () => clock.now, log });
    return { reconciler, clock, logs };
  }
  const advance = (clock: { now: Date }, ms: number) => {
    clock.now = new Date(NOW.getTime() + ms);
  };
  const seedLeft = (cluster: FakeCluster, node: string) => cluster.seed(buildLeftoverConfigMap(42, ctx.locationId, 'agents', node, NOW));
  const seedMoved = (cluster: FakeCluster, node: string, at = NOW, id = 42) => cluster.seed(buildMovedConfigMap(id, ctx.locationId, 'agents', node, at));
  const seedMovedSweep = (cluster: FakeCluster, node: string, status: V1Pod['status'], id = 42) =>
    cluster.seed({ ...buildMovedSweepPod(id, ctx.locationId, sweepCfg(), node), status } as V1Pod);
  const succeeded = (kib: string): V1Pod['status'] =>
    ({ phase: 'Succeeded', containerStatuses: [{ name: 'sweep', state: { terminated: { exitCode: 0, message: kib, finishedAt: NOW } } }] }) as V1Pod['status'];
  /** desired 의 AI — Secret 에 work-node 를 적는다(옵션 없으면 Pod 도 그 노드). */
  function seedAgent(cluster: FakeCluster, opts: { secretNode?: string; withPod?: boolean } = {}) {
    const { pod, configMap } = buildAgentResources(desiredAgent(), ctx, sweepCfg(), { claudeVersion: '57', repos: REPO_MOUNT });
    if (opts.withPod ?? true) cluster.seed({ ...pod, spec: { ...pod.spec!, nodeName: opts.secretNode } } as V1Pod);
    cluster.seed(configMap);
    cluster.seed(buildAgentSecret(42, ctx.locationId, 'agents', { 'agent-key': 'ak_old' }, opts.secretNode ? { 'genia.works/work-node': opts.secretNode } : {}));
  }
  const MV1 = () => movedName(42, 'n1');
  const MPOD1 = () => movedSweepPodName(42, 'n1');
  const leftoverOf = (cluster: FakeCluster) => cluster.get<V1ConfigMap>('ConfigMap', 'agent-42-leftover');

  it('떠난 기록의 노드와 다른 노드로 돌아오면 옛 노드를 옮긴 노드 기록으로 남기고 떠난 기록을 지운다', async () => {
    const cluster = new FakeCluster();
    seedLeft(cluster, 'n1');
    seedAgent(cluster, { secretNode: 'n2' });
    const { reconciler, logs } = makeSweeper(cluster, new FakeWorks(desired([desiredAgent()])));
    await reconciler.reconcileOnce();
    expect(leftoverOf(cluster)).toBeUndefined();
    const moved = cluster.get<V1ConfigMap>('ConfigMap', MV1());
    expect(moved?.metadata?.annotations?.['genia.works/work-node']).toBe('n1');
    expect(moved?.metadata?.annotations?.['genia.works/moved-at']).toBe(NOW.toISOString());
    expect(logs).toContainEqual(['info', '옮긴 노드의 작업 폴더를 정리 대상으로 기록했습니다', { agentUserId: 42, node: 'n1' }]);
  });

  it('같은 노드로 돌아오면 옮긴 기록 없이 떠난 기록만 지운다', async () => {
    const cluster = new FakeCluster();
    seedLeft(cluster, 'n1');
    seedAgent(cluster, { secretNode: 'n1' });
    await makeSweeper(cluster, new FakeWorks(desired([desiredAgent()]))).reconciler.reconcileOnce();
    expect(leftoverOf(cluster)).toBeUndefined();
    expect(cluster.get('ConfigMap', MV1())).toBeUndefined();
  });

  it('떠난 정리 Pod 가 이미 Succeeded 면 옮긴 기록을 쓰지 않는다', async () => {
    const cluster = new FakeCluster();
    cluster.instantPodDelete = true;
    seedLeft(cluster, 'n1');
    cluster.seed({ ...buildSweepPod(42, ctx.locationId, sweepCfg(), 'n1'), status: succeeded('10') } as V1Pod);
    seedAgent(cluster, { secretNode: 'n2' });
    await makeSweeper(cluster, new FakeWorks(desired([desiredAgent()]))).reconciler.reconcileOnce();
    expect(leftoverOf(cluster)).toBeUndefined();
    expect(cluster.get('ConfigMap', MV1())).toBeUndefined();
  });

  it('떠난 정리 Pod 가 Pending 인 채 다른 노드로 돌아오면 정리 Pod 를 지우고 옮긴 기록을 쓴다', async () => {
    const cluster = new FakeCluster();
    cluster.instantPodDelete = true;
    seedLeft(cluster, 'n1');
    cluster.seed({ ...buildSweepPod(42, ctx.locationId, sweepCfg(), 'n1'), status: { phase: 'Pending' } } as V1Pod);
    seedAgent(cluster, { secretNode: 'n2' });
    await makeSweeper(cluster, new FakeWorks(desired([desiredAgent()]))).reconciler.reconcileOnce();
    expect(cluster.get('Pod', 'agent-sweep-42')).toBeUndefined();
    expect(leftoverOf(cluster)).toBeUndefined();
    expect(cluster.get('ConfigMap', MV1())).toBeDefined();
  });

  it('옮긴 기록 쓰기가 실패하면 떠난 기록을 남기고 다음 회차에 쓴다', async () => {
    const cluster = new FakeCluster();
    seedLeft(cluster, 'n1');
    seedAgent(cluster, { secretNode: 'n2' });
    const { reconciler } = makeSweeper(cluster, new FakeWorks(desired([desiredAgent()])));
    cluster.rejectApply = (obj) => (obj.metadata?.name === MV1() ? new ClusterError('apply', 'ConfigMap', MV1(), 500, 'InternalError') : undefined);
    await reconciler.reconcileOnce();
    expect(leftoverOf(cluster)).toBeDefined();
    expect(cluster.get('ConfigMap', MV1())).toBeUndefined();
    cluster.rejectApply = undefined;
    await reconciler.reconcileOnce();
    expect(cluster.get('ConfigMap', MV1())).toBeDefined();
    expect(leftoverOf(cluster)).toBeUndefined();
  });

  it('옮긴 기록 쓰기가 실패해도 다른 노드로 옮긴 AI 는 held 로 잡지 않고 그 회차에 조정한다(WP-3081 리뷰 후속)', async () => {
    const cluster = new FakeCluster();
    seedLeft(cluster, 'n1');
    seedAgent(cluster, { secretNode: 'n2', withPod: false });
    const { reconciler } = makeSweeper(cluster, new FakeWorks(desired([desiredAgent()])));
    cluster.rejectApply = (obj) => (obj.metadata?.name === MV1() ? new ClusterError('apply', 'ConfigMap', MV1(), 500, 'InternalError') : undefined);
    const result = await reconciler.reconcileOnce();
    expect(leftoverOf(cluster)).toBeDefined();
    expect(cluster.calls).toContain('apply Pod/agent-42');
    expect(result.retry).not.toBe('soon');
  });

  it('같은 옮긴 기록이 이미 있으면 덮어쓰지 않는다', async () => {
    const cluster = new FakeCluster();
    const old = new Date(NOW.getTime() - 3 * DAY);
    seedLeft(cluster, 'n1');
    seedMoved(cluster, 'n1', old);
    seedAgent(cluster, { secretNode: 'n2' });
    await makeSweeper(cluster, new FakeWorks(desired([desiredAgent()]))).reconciler.reconcileOnce();
    expect(cluster.calls).not.toContain(`apply ConfigMap/${MV1()}`);
    expect(cluster.get<V1ConfigMap>('ConfigMap', MV1())?.metadata?.annotations?.['genia.works/moved-at']).toBe(old.toISOString());
    expect(leftoverOf(cluster)).toBeUndefined();
  });

  it('옮긴 기록은 유예 뒤에 옛 노드에 정리 Pod 를 만든다', async () => {
    const cluster = new FakeCluster();
    seedMoved(cluster, 'n1');
    seedAgent(cluster, { secretNode: 'n2' });
    const { reconciler, clock } = makeSweeper(cluster, new FakeWorks(desired([desiredAgent()])));
    await reconciler.reconcileOnce();
    expect(cluster.calls).not.toContain(`apply Pod/${MPOD1()}`);
    advance(clock, 8 * DAY);
    await reconciler.reconcileOnce();
    expect(cluster.calls).toContain(`apply Pod/${MPOD1()}`);
    const pod = cluster.get<V1Pod>('Pod', MPOD1())!;
    expect(pod.spec?.nodeName).toBe('n1');
    const expected = buildSweepPod(42, ctx.locationId, sweepCfg(), 'n1').spec!.containers[0]!;
    expect(pod.spec?.containers[0]?.command).toEqual(expected.command);
    expect(expected.command?.slice(-3)).toEqual(['sweep', '42', String(ctx.locationId)]);
  });

  it('다시 옛 노드로 돌아오면 정리 Pod 와 기록을 지운다(Running 이면 끝난 뒤)', async () => {
    const cluster = new FakeCluster();
    cluster.instantPodDelete = true;
    seedMoved(cluster, 'n1');
    seedMovedSweep(cluster, 'n1', { phase: 'Running' });
    seedAgent(cluster, { secretNode: 'n1' });
    const { reconciler } = makeSweeper(cluster, new FakeWorks(desired([desiredAgent()])));
    const first = await reconciler.reconcileOnce();
    expect(cluster.get('Pod', MPOD1())).toBeDefined();
    expect(cluster.get('ConfigMap', MV1())).toBeDefined();
    // 노드가 겹치는 AI 를 held 로 잡고, 그 옛 노드의 정리 Pod 가 끝나기를 기다린다 — 'wait'(15초).
    // held 만으로 5초 'soon' 을 내지 않는다(정리 Pod 를 이번 회차에 지운 경우가 아니라면 — WP-3015 리뷰 5)
    expect(first.retry).toBe('wait');
    cluster.get<V1Pod>('Pod', MPOD1())!.status = succeeded('10');
    cluster.calls.length = 0;
    await reconciler.reconcileOnce();
    // 앞 회차에 held 였던 AI 의 조정(Secret apply)도 이 회차에 함께 돈다 — 정리 쪽 호출만 본다
    expect(cluster.calls.filter((c) => c.includes('sweep') || c.includes('moved'))).toEqual([`delete Pod/${MPOD1()}`, `delete ConfigMap/${MV1()}`]);
  });

  it('작업 노드를 아직 모르는 desired AI 는 유예가 지나도 정리 Pod 를 만들지 않는다', async () => {
    const cluster = new FakeCluster();
    seedMoved(cluster, 'n1');
    seedAgent(cluster, {});
    const { reconciler, clock } = makeSweeper(cluster, new FakeWorks(desired([desiredAgent()])));
    advance(clock, 8 * DAY);
    await reconciler.reconcileOnce();
    expect(cluster.calls).not.toContain(`apply Pod/${MPOD1()}`);
  });

  it('옮긴 정리 Pod 가 있어도 그 AI 는 같은 회차에 조정한다', async () => {
    const cluster = new FakeCluster();
    seedMoved(cluster, 'n1');
    seedMovedSweep(cluster, 'n1', { phase: 'Running' });
    seedAgent(cluster, { secretNode: 'n2', withPod: false });
    await makeSweeper(cluster, new FakeWorks(desired([desiredAgent()]))).reconciler.reconcileOnce();
    expect(cluster.calls).toContain('apply Pod/agent-42');
  });

  it('정리 Pod 가 도는 중인데 desired AI 의 Secret 에 work-node 가 없으면 그 회차에 조정하지 않는다', async () => {
    const cluster = new FakeCluster();
    seedMoved(cluster, 'n1');
    seedMovedSweep(cluster, 'n1', { phase: 'Running' });
    seedAgent(cluster, { withPod: false });
    await makeSweeper(cluster, new FakeWorks(desired([desiredAgent()]))).reconciler.reconcileOnce();
    expect(cluster.calls).not.toContain('apply Pod/agent-42');
  });

  it('읽을 수 없는 옮긴 노드 기록은 경고만 남기고 지우지 않는다', async () => {
    const cluster = new FakeCluster();
    const bad = buildMovedConfigMap(42, ctx.locationId, 'agents', 'n1', NOW);
    cluster.seed({ ...bad, metadata: { ...bad.metadata, annotations: {} } } as V1ConfigMap);
    const { reconciler, logs } = makeSweeper(cluster, new FakeWorks(desired([])));
    await reconciler.reconcileOnce();
    expect(logs).toContainEqual(['warn', '읽을 수 없는 옮긴 노드 작업 폴더 정리 기록이 있습니다', { names: [MV1()] }]);
    expect(cluster.calls).not.toContain(`delete ConfigMap/${MV1()}`);
  });

  it('해방한 용량이 0 이면 지웠다고 하지 않고 이미 없었다고 남긴다', async () => {
    const cluster = new FakeCluster();
    cluster.instantPodDelete = true;
    seedMoved(cluster, 'n1');
    seedMovedSweep(cluster, 'n1', succeeded('0'));
    const { reconciler, logs } = makeSweeper(cluster, new FakeWorks(desired([])));
    await reconciler.reconcileOnce();
    expect(logs).toContainEqual(['info', '옮기기 전 노드의 작업 폴더가 이미 없었습니다', { agentUserId: 42, node: 'n1' }]);
    expect(logs.some((l) => l[1] === '옮기기 전 노드의 작업 폴더를 지웠습니다')).toBe(false);
  });

  it('AI 가 desired 에서 빠져도 떠난 기록과 옮긴 기록을 각각 판정한다', async () => {
    const cluster = new FakeCluster();
    seedLeft(cluster, 'nB');
    seedMoved(cluster, 'n1');
    const { reconciler, clock } = makeSweeper(cluster, new FakeWorks(desired([])));
    advance(clock, 8 * DAY);
    await reconciler.reconcileOnce();
    expect(cluster.calls).toContain('apply Pod/agent-sweep-42');
    expect(cluster.calls).toContain(`apply Pod/${MPOD1()}`);
    expect(cluster.get<V1Pod>('Pod', MPOD1())?.spec?.nodeName).toBe('n1');
    expect(cluster.get<V1Pod>('Pod', 'agent-sweep-42')?.spec?.nodeName).toBe('nB');
  });

  it('정리가 끝나면 기록 다음 Pod 순으로 지우고 로그를 남기며, skip 은 경고만 남긴다', async () => {
    const cluster = new FakeCluster();
    cluster.instantPodDelete = true;
    seedMoved(cluster, 'n1');
    seedMovedSweep(cluster, 'n1', succeeded('2048'));
    seedMoved(cluster, 'n3', NOW, 43);
    seedMovedSweep(cluster, 'n3', succeeded('skip'), 43);
    const { reconciler, logs } = makeSweeper(cluster, new FakeWorks(desired([])));
    await reconciler.reconcileOnce();
    const c = cluster.calls;
    expect(c.indexOf(`delete ConfigMap/${MV1()}`)).toBeLessThan(c.indexOf(`delete Pod/${MPOD1()}`));
    expect(c.indexOf(`delete ConfigMap/${MV1()}`)).toBeGreaterThanOrEqual(0);
    expect(logs.filter((l) => l[1] === '옮기기 전 노드의 작업 폴더를 지웠습니다')).toEqual([
      ['info', '옮기기 전 노드의 작업 폴더를 지웠습니다', { agentUserId: 42, node: 'n1', freedKiB: 2048 }],
    ]);
    expect(logs.some((l) => l[0] === 'warn' && (l[2] as { agentUserId?: number })?.agentUserId === 43)).toBe(true);
    expect(cluster.get('ConfigMap', movedName(43, 'n3'))).toBeUndefined();
    expect(cluster.get('Pod', movedSweepPodName(43, 'n3'))).toBeUndefined();
  });

  it('기능이 꺼져 있으면 옮긴 기록·정리 Pod 에 손대지 않고 떠난 기록 취소도 옮긴 기록을 쓰지 않는다', async () => {
    const cluster = new FakeCluster();
    seedMoved(cluster, 'n1');
    seedMovedSweep(cluster, 'n1', succeeded('10'));
    seedLeft(cluster, 'n1');
    seedAgent(cluster, { secretNode: 'n2' });
    const off = runnerConfig({ workDiskType: 'pvc', workSweepGraceDays: 0 });
    const { reconciler, clock } = makeSweeper(cluster, new FakeWorks(desired([desiredAgent()])), off);
    advance(clock, 30 * DAY);
    await reconciler.reconcileOnce();
    expect(cluster.calls.filter((c) => c.includes('moved') || c.includes('sweep'))).toEqual([]);
  });

  it('기록 없는 옮긴 정리 Pod(Pending)는 지우고, 노드가 다른 AI 는 held 로 잡지 않는다', async () => {
    const cluster = new FakeCluster();
    seedMovedSweep(cluster, 'n1', { phase: 'Pending' });
    seedAgent(cluster, { secretNode: 'n2', withPod: false });
    await makeSweeper(cluster, new FakeWorks(desired([desiredAgent()]))).reconciler.reconcileOnce();
    expect(cluster.calls).toContain(`delete Pod/${MPOD1()}`);
    expect(cluster.calls).toContain('apply Pod/agent-42');
  });

  it('기록 없는 옮긴 정리 Pod 가 Running 이면 끊지 않고 기다린다(노드가 다른 AI 는 조정)', async () => {
    const cluster = new FakeCluster();
    seedMovedSweep(cluster, 'n1', { phase: 'Running' });
    seedAgent(cluster, { secretNode: 'n2', withPod: false });
    const result = await makeSweeper(cluster, new FakeWorks(desired([desiredAgent()]))).reconciler.reconcileOnce();
    expect(cluster.calls).not.toContain(`delete Pod/${MPOD1()}`);
    expect(cluster.calls).toContain('apply Pod/agent-42');
    expect(result.retry).toBe('wait');
  });

  it('기록 없는 옮긴 정리 Pod 삭제는 목록 때 resourceVersion 을 전제로 건다 — 그사이 바뀌면 지우지 않고 겹칠 수 있는 AI 는 held', async () => {
    const cluster = new FakeCluster();
    seedMovedSweep(cluster, 'n1', { phase: 'Pending' });
    cluster.get<V1Pod>('Pod', MPOD1())!.metadata!.resourceVersion = '1';
    seedAgent(cluster, { withPod: false });
    const { reconciler, logs } = makeSweeper(cluster, new FakeWorks(desired([desiredAgent()])));
    const realList = cluster.listManaged.bind(cluster);
    cluster.listManaged = async (signal) => {
      const snap = await realList(signal);
      cluster.get<V1Pod>('Pod', MPOD1())!.metadata!.resourceVersion = '2';
      return snap;
    };
    await reconciler.reconcileOnce();
    expect(cluster.get('Pod', MPOD1())).toBeDefined();
    expect(cluster.calls).not.toContain('apply Pod/agent-42');
    expect(logs).toContainEqual(['info', '정리 Pod 상태가 바뀌어 취소를 다음 회차로 미룹니다', { agentUserId: 42 }]);
  });

  it('work-node 가 기록 노드와 같고 정리 Pod 가 Running 이면 AI 를 held 로 두고 정리 Pod 를 지우지 않는다', async () => {
    const cluster = new FakeCluster();
    seedMoved(cluster, 'n1');
    seedMovedSweep(cluster, 'n1', { phase: 'Running' });
    seedAgent(cluster, { secretNode: 'n1', withPod: false });
    await makeSweeper(cluster, new FakeWorks(desired([desiredAgent()]))).reconciler.reconcileOnce();
    expect(cluster.calls).not.toContain('apply Pod/agent-42');
    expect(cluster.calls).not.toContain(`delete Pod/${MPOD1()}`);
    expect(cluster.get('ConfigMap', MV1())).toBeDefined();
  });

  it('work-node 가 기록 노드와 같고 정리 Pod 가 Pending 이면 정리 Pod·기록을 지우고 그 회차에는 AI 를 held 로 둔다', async () => {
    const cluster = new FakeCluster();
    cluster.instantPodDelete = true;
    seedMoved(cluster, 'n1');
    seedMovedSweep(cluster, 'n1', { phase: 'Pending' });
    seedAgent(cluster, { secretNode: 'n1', withPod: false });
    await makeSweeper(cluster, new FakeWorks(desired([desiredAgent()]))).reconciler.reconcileOnce();
    expect(cluster.get('Pod', MPOD1())).toBeUndefined();
    expect(cluster.get('ConfigMap', MV1())).toBeUndefined();
    expect(cluster.calls).not.toContain('apply Pod/agent-42');
  });

  it('work-node 가 없는데 정리 Pod 가 Pending 이면 정리 Pod 만 지우고(기록 남김) 그 회차 held, 다음 회차에 AI 를 조정한다', async () => {
    const cluster = new FakeCluster();
    cluster.instantPodDelete = true;
    seedMoved(cluster, 'n1');
    seedMovedSweep(cluster, 'n1', { phase: 'Pending' });
    cluster.get<V1Pod>('Pod', MPOD1())!.metadata!.resourceVersion = '1';
    seedAgent(cluster, { withPod: false });
    const { reconciler } = makeSweeper(cluster, new FakeWorks(desired([desiredAgent()])));
    await reconciler.reconcileOnce();
    expect(cluster.calls).toContain(`delete Pod/${MPOD1()}`);
    expect(cluster.get('Pod', MPOD1())).toBeUndefined();
    expect(cluster.get('ConfigMap', MV1())).toBeDefined();
    expect(cluster.calls).not.toContain('apply Pod/agent-42');
    cluster.calls.length = 0;
    await reconciler.reconcileOnce();
    expect(cluster.calls).toContain('apply Pod/agent-42');
    expect(cluster.get('ConfigMap', MV1())).toBeDefined();
  });

  it('work-node 가 없는데 정리 Pod 가 Running 이면 끊지 않고 기다리며 AI 를 held 로 둔다', async () => {
    const cluster = new FakeCluster();
    seedMoved(cluster, 'n1');
    seedMovedSweep(cluster, 'n1', { phase: 'Running' });
    seedAgent(cluster, { withPod: false });
    const result = await makeSweeper(cluster, new FakeWorks(desired([desiredAgent()]))).reconciler.reconcileOnce();
    expect(cluster.calls).not.toContain(`delete Pod/${MPOD1()}`);
    expect(cluster.calls).not.toContain('apply Pod/agent-42');
    // held 라 정리 Pod 를 기다리며 'wait'(15초) 로 다시 본다 — held 만으로 5초 'soon' 을 내지 않는다(WP-3015 리뷰 5)
    expect(result.retry).toBe('wait');
  });

  it('취소의 정리 Pod 삭제가 409 면 그 회차에 AI 를 held 로 둔다', async () => {
    const cluster = new FakeCluster();
    seedMoved(cluster, 'n1');
    seedMovedSweep(cluster, 'n1', { phase: 'Pending' });
    cluster.get<V1Pod>('Pod', MPOD1())!.metadata!.resourceVersion = '1';
    seedAgent(cluster, { secretNode: 'n1', withPod: false });
    const { reconciler } = makeSweeper(cluster, new FakeWorks(desired([desiredAgent()])));
    const realList = cluster.listManaged.bind(cluster);
    cluster.listManaged = async (signal) => {
      const snap = await realList(signal);
      // 목록 뒤 Running 이 되고 resourceVersion 이 바뀐다 — 목록의 Pending 으로 판정한 취소는 409
      const pod = cluster.get<V1Pod>('Pod', MPOD1())!;
      pod.status = { phase: 'Running' };
      pod.metadata!.resourceVersion = '2';
      return snap;
    };
    await reconciler.reconcileOnce();
    expect(cluster.get('Pod', MPOD1())).toBeDefined();
    expect(cluster.calls).not.toContain('apply Pod/agent-42');
  });

  it('취소의 정리 Pod 삭제가 409 면 기록을 남기고 다음 회차로 미룬다', async () => {
    const cluster = new FakeCluster();
    seedMoved(cluster, 'n1');
    seedMovedSweep(cluster, 'n1', { phase: 'Pending' });
    cluster.get<V1Pod>('Pod', MPOD1())!.metadata!.resourceVersion = '1';
    seedAgent(cluster, { secretNode: 'n1' });
    const { reconciler, logs } = makeSweeper(cluster, new FakeWorks(desired([desiredAgent()])));
    const realList = cluster.listManaged.bind(cluster);
    cluster.listManaged = async (signal) => {
      const snap = await realList(signal);
      const pod = cluster.get<V1Pod>('Pod', MPOD1())!;
      pod.status = { phase: 'Running' };
      pod.metadata!.resourceVersion = '2';
      return snap;
    };
    await reconciler.reconcileOnce();
    expect(cluster.get('ConfigMap', MV1())).toBeDefined();
    expect(cluster.get('Pod', MPOD1())).toBeDefined();
    expect(logs).toContainEqual(['info', '정리 Pod 상태가 바뀌어 취소를 다음 회차로 미룹니다', { agentUserId: 42 }]);
  });
});

describe('노드 디스크(WP-2361)', () => {
  const HEADER = 'Filesystem 1024-blocks Used Available Capacity Mounted on\n';
  /** 100000KB 중 used% 를 쓴 df 출력. */
  const dfOut = (usedPercent: number) => HEADER + `/dev/sda1 100000 ${usedPercent * 1000} ${(100 - usedPercent) * 1000} ${usedPercent}% /dind-storage\n`;
  const duOut = (kb: number) => `${kb}\t/dind-storage\n`;
  /** FakePodCommand 키 — du 는 오류 줄을 버리고 늘 0 으로 끝나게 sh 로 감싸 부른다(duCommand). */
  const duKey = (pod: string, path: string) => `${pod} ${duCommand(path, 55).join(' ')}`;
  // 기본 설정(pvc)이라 측정 경로는 dind-gc 컨테이너에 마운트된 dind 저장소(/dind-storage)다. hostPath 는 마지막 테스트가 본다.
  const cfg = (workDiskType: 'hostPath' | 'pvc' = 'pvc') => runnerConfig({ workDiskType });

  function patchPod(cluster: FakeCluster, id: number, patch: (pod: V1Pod) => void) {
    patch(cluster.get<V1Pod>('Pod', `agent-${id}`)!);
  }

  /**
   * 조정을 한 번 돌려 desired 를 알린 상태의 reconciler — 그 뒤 Pod 상태를 마음대로 바꿔 관찰 보고를 본다.
   * podWork: Pod 의 실제 작업 볼륨(기본은 설정과 같다) — 설정은 hostPath 인데 pvc 로 설치된 AI 를 흉내 내려면 'pvc' 를 따로 준다.
   * 시드 Pod 는 pvc 모양으로 만들어지므로 hostPath 면 work 볼륨을 노드 폴더로 바꾼다.
   */
  async function setup(ids: number[], opts: { podCommand?: boolean; workDiskType?: 'hostPath' | 'pvc'; podWork?: 'hostPath' | 'pvc' } = {}) {
    const cluster = new FakeCluster();
    const works = new FakeWorks(desired(ids.map((id) => desiredAgent({ agentUserId: id }))));
    ids.forEach((id) => seedRunningAgent(cluster, desiredAgent({ agentUserId: id })));
    const podCommand = new FakePodCommand();
    const logs: unknown[][] = [];
    const clock = { now: new Date(NOW) };
    const log = { info: () => undefined, warn: (...a: unknown[]) => logs.push(a), error: () => undefined };
    const r = new Reconciler({ cluster, works, cfg: cfg(opts.workDiskType), now: () => clock.now, log, podCommand: opts.podCommand === false ? undefined : podCommand });
    await r.reconcileOnce();
    ids.forEach((id) =>
      patchPod(cluster, id, (pod) => {
        pod.spec!.nodeName = 'n1';
        pod.status = { phase: 'Running' };
        if ((opts.podWork ?? opts.workDiskType) === 'hostPath') {
          pod.spec!.volumes = pod.spec!.volumes!.map((v) =>
            v.name === 'work' ? { name: 'work', hostPath: { path: `/var/lib/genia-agents/agent-${id}`, type: 'DirectoryOrCreate' } } : v,
          );
        }
      }),
    );
    return { cluster, works, podCommand, logs, clock, r };
  }
  /** 마지막 reportObserved 호출들 중 nodeDisks(4번째 인자)를 모은다. */
  const nodeDisksOf = (works: FakeWorks) => works.reportObserved.mock.calls.map((c) => c[3]);
  /**
   * 측정은 보고를 기다리게 하지 않고 뒤에서 돈다 — 보고 한 번으로 측정을 시작하고, 끝나기를 기다린 뒤 다음 보고가 그 결과를 싣는다.
   * 측정 결과가 실린 보고는 마지막 호출이다.
   */
  async function reportMeasured(r: Reconciler) {
    await r.reportObserved();
    await r.nodeDiskMeasurement;
    await r.reportObserved();
  }

  it('reportsOverWithTopAgentsWhenAboveThreshold', async () => {
    const { works, podCommand, r } = await setup([1, 2, 3, 4]);
    podCommand.outputs.set('agent-1 df -kP /dind-storage', dfOut(85));
    podCommand.outputs.set(duKey('agent-1', '/dind-storage'), duOut(100));
    podCommand.outputs.set(duKey('agent-2', '/dind-storage'), duOut(400));
    podCommand.outputs.set(duKey('agent-3', '/dind-storage'), duOut(300));
    podCommand.outputs.set(duKey('agent-4', '/dind-storage'), duOut(200));
    await reportMeasured(r);
    // pvc 방식은 dind 저장소가 마운트된 dind-gc 컨테이너에서 잰다
    expect(new Set(podCommand.containers)).toEqual(new Set(['dind-gc']));
    // 측정을 시작한 첫 보고에는 아직 없다
    expect(nodeDisksOf(works)).toEqual([
      undefined,
      [
        {
          node: 'n1',
          state: 'OVER',
          usedPercent: 85,
          availableBytes: 15000 * 1024,
          thresholdPercent: 75,
          topAgents: [
            { agentUserId: 2, bytes: 400 * 1024 },
            { agentUserId: 3, bytes: 300 * 1024 },
            { agentUserId: 4, bytes: 200 * 1024 },
          ],
          pressureAgents: [],
        },
      ],
    ]);
  });

  it('reportsOkWithoutDuWhenBelowThreshold', async () => {
    const { works, podCommand, r } = await setup([1, 2]);
    podCommand.outputs.set('agent-1 df -kP /dind-storage', dfOut(60));
    await reportMeasured(r);
    expect(nodeDisksOf(works).at(-1)).toEqual([expect.objectContaining({ node: 'n1', state: 'OK', usedPercent: 60, topAgents: [] })]);
    expect(podCommand.calls).toEqual(['agent-1 df -kP /dind-storage']);
  });

  it('measuresOnlyOncePerIntervalThenAgain', async () => {
    const { works, podCommand, clock, r } = await setup([1]);
    podCommand.outputs.set('agent-1 df -kP /dind-storage', dfOut(60));
    await reportMeasured(r);
    expect(nodeDisksOf(works)[1]).toHaveLength(1);
    // 보낸 측정은 다시 싣지 않고, 간격 안에는 다시 재지 않는다
    await r.reportObserved();
    expect(r.nodeDiskMeasurement).toBeUndefined();
    expect(nodeDisksOf(works)[2]).toBeUndefined();
    expect(podCommand.calls).toHaveLength(1);
    clock.now = new Date(NOW.getTime() + 301_000);
    await reportMeasured(r);
    expect(nodeDisksOf(works)[4]).toHaveLength(1);
    expect(podCommand.calls).toHaveLength(2);
  });

  it('skipsNodeWhenDfFailsAndWarnsOnceThenRetriesAfterInterval', async () => {
    const { works, podCommand, logs, clock, r } = await setup([1]);
    podCommand.outputs.set('agent-1 df -kP /dind-storage', new Error('exec 실패'));
    await reportMeasured(r);
    expect(nodeDisksOf(works)).toEqual([undefined, undefined]);
    expect(logs.filter((l) => l[0] === '노드 디스크를 재지 못했습니다')).toEqual([['노드 디스크를 재지 못했습니다', { node: 'n1', error: 'exec 실패' }]]);
    // 실패해도 측정 시도 시각은 남아 간격 안에는 다시 재지 않는다
    await r.reportObserved();
    expect(r.nodeDiskMeasurement).toBeUndefined();
    expect(podCommand.calls).toHaveLength(1);
    clock.now = new Date(NOW.getTime() + 300_000);
    await reportMeasured(r);
    expect(podCommand.calls).toHaveLength(2);
  });

  it('dropsPodsWhoseDuFailsFromTopAgents', async () => {
    const { works, podCommand, r } = await setup([1, 2]);
    podCommand.outputs.set('agent-1 df -kP /dind-storage', dfOut(90));
    podCommand.outputs.set(duKey('agent-1', '/dind-storage'), new Error('timeout'));
    podCommand.outputs.set(duKey('agent-2', '/dind-storage'), duOut(500));
    await reportMeasured(r);
    expect(nodeDisksOf(works).at(-1)).toEqual([expect.objectContaining({ state: 'OVER', topAgents: [{ agentUserId: 2, bytes: 500 * 1024 }] })]);
  });

  it('reportsPressureFromEvictedPodEvenWithoutMeasuring', async () => {
    const { cluster, works, r } = await setup([1], { podCommand: false });
    patchPod(cluster, 1, (pod) => {
      pod.spec!.nodeName = 'n2';
      pod.status = { phase: 'Failed', reason: 'Evicted', message: 'The node was low on resource: ephemeral-storage.' };
    });
    await r.reportObserved();
    expect(nodeDisksOf(works)).toEqual([
      [
        {
          node: 'n2',
          state: 'PRESSURE',
          usedPercent: null,
          availableBytes: null,
          thresholdPercent: 75,
          topAgents: [],
          pressureAgents: [{ agentUserId: 1, reason: 'Evicted' }],
        },
      ],
    ]);
  });

  it('measuresWorkFolderInAgentContainerForHostPath', async () => {
    const { works, podCommand, r } = await setup([1, 2], { workDiskType: 'hostPath' });
    podCommand.outputs.set('agent-1 df -kP /work', dfOut(80));
    podCommand.outputs.set(duKey('agent-1', '/work'), duOut(100));
    podCommand.outputs.set(duKey('agent-2', '/work'), duOut(700));
    await reportMeasured(r);
    // hostPath 도 dind 저장소(dind-gc)를 함께 재 본다 — 여기서는 그 df 가 읽히지 않아 /work 값만 쓴다
    expect(new Set(podCommand.containers)).toEqual(new Set(['agent', 'dind-gc']));
    expect(nodeDisksOf(works)).toEqual([
      undefined,
      [
        expect.objectContaining({
          node: 'n1',
          state: 'OVER',
          usedPercent: 80,
          topAgents: [
            { agentUserId: 2, bytes: 700 * 1024 },
            { agentUserId: 1, bytes: 100 * 1024 },
          ],
        }),
      ],
    ]);
  });

  it('hostPathUsesFullerDindStorageWhenOnAnotherDisk', async () => {
    // hostPath 설치에서 /work 와 dind 저장소(kubelet 루트 디스크)가 다른 디스크면, dind 쪽이 찼을 때 /work 만 재면 OK 로 보고된다(리뷰 후속)
    // — 두 경로를 다 재고 더 찬 쪽을 그 노드의 값으로, 상위 AI 도 그 경로의 du 로 고른다
    const { works, podCommand, r } = await setup([1, 2], { workDiskType: 'hostPath' });
    podCommand.outputs.set('agent-1 df -kP /work', dfOut(50));
    podCommand.outputs.set('agent-1 df -kP /dind-storage', dfOut(90));
    podCommand.outputs.set(duKey('agent-1', '/dind-storage'), duOut(300));
    podCommand.outputs.set(duKey('agent-2', '/dind-storage'), duOut(100));
    await reportMeasured(r);
    expect(podCommand.calls).not.toContain(duKey('agent-1', '/work'));
    expect(nodeDisksOf(works)).toEqual([
      undefined,
      [
        expect.objectContaining({
          node: 'n1',
          state: 'OVER',
          usedPercent: 90,
          topAgents: [
            { agentUserId: 1, bytes: 300 * 1024 },
            { agentUserId: 2, bytes: 100 * 1024 },
          ],
        }),
      ],
    ]);
  });

  it('abortedReportSendsNothing', async () => {
    // skipWhileRunning 이 멈춘 것으로 보고 버린 보고(끊긴 signal)는 뒤늦게 풀려도 보내지 않는다 — 새 보고의 상태를 되돌리지 않게(리뷰 후속)
    const { works, r } = await setup([1], { podCommand: false });
    const controller = new AbortController();
    controller.abort(new Error('버림'));
    await expect(r.reportObserved(controller.signal)).rejects.toThrow('버림');
    expect(works.reportObserved).not.toHaveBeenCalled();
  });

  it('liveSignalIsPassedToWorks', async () => {
    // 끊기지 않은 보고는 그대로 보내되 signal 을 함께 넘겨 fetch 도 끊을 수 있게 한다
    const { works, r } = await setup([1], { podCommand: false });
    const controller = new AbortController();
    await r.reportObserved(controller.signal);
    expect(works.reportObserved).toHaveBeenCalledTimes(1);
    expect(works.reportObserved.mock.calls[0]![4]).toBe(controller.signal);
  });

  it('recordsEvictionDeletedByReconcileUntilReportedOnce', async () => {
    // 조정이 Evicted Pod 를 지우고 다시 만들면 60초 관찰 보고가 그 Pod 를 못 본다 — 지우기 전에 남긴 기록으로 PRESSURE 를 한 번 싣는다
    const { cluster, works, r } = await setup([1], { podCommand: false });
    cluster.instantPodDelete = true;
    patchPod(cluster, 1, (pod) => {
      pod.spec!.nodeName = 'n2';
      pod.status = { phase: 'Failed', reason: 'Evicted', message: 'The node was low on resource: ephemeral-storage.' };
    });
    await r.reconcileOnce();
    expect(cluster.get<V1Pod>('Pod', 'agent-1')).toBeUndefined();
    await r.reportObserved();
    expect(nodeDisksOf(works).at(-1)).toEqual([
      expect.objectContaining({ node: 'n2', state: 'PRESSURE', pressureAgents: [{ agentUserId: 1, reason: 'Evicted' }] }),
    ]);
    // 받아들여졌으니 다음 보고에는 없다
    await r.reportObserved();
    expect(nodeDisksOf(works).at(-1)).toBeUndefined();
  });

  it('keepsEvictionRecordWhenReportFailsAndDedupesWithLiveSignal', async () => {
    const { cluster, works, r } = await setup([1], { podCommand: false });
    patchPod(cluster, 1, (pod) => {
      pod.spec!.nodeName = 'n2';
      pod.status = { phase: 'Failed', reason: 'Evicted', message: 'low on ephemeral-storage' };
    });
    // 지우는 중(Terminating)으로 남은 Pod 도 같은 신호를 내지만 노드·AI 하나에 한 번만 싣는다
    await r.reconcileOnce();
    works.reportObserved.mockRejectedValueOnce(new Error('503'));
    await expect(r.reportObserved()).rejects.toThrow('503');
    expect(nodeDisksOf(works).at(-1)).toEqual([expect.objectContaining({ node: 'n2', pressureAgents: [{ agentUserId: 1, reason: 'Evicted' }] })]);
    // 보내지 못했으니 기록은 남는다 — Pod 가 다 지워진 뒤 보고에도 싣는다
    cluster.finishPodDeletion('agent-1');
    await r.reportObserved();
    expect(nodeDisksOf(works).at(-1)).toEqual([
      expect.objectContaining({ node: 'n2', state: 'PRESSURE', pressureAgents: [{ agentUserId: 1, reason: 'Evicted' }] }),
    ]);
  });

  it('countsDuOutputEvenWhenDuExitsNonZeroAndGivesDuLongTimeout', async () => {
    // hostPath 의 /work 는 못 읽는 하위 폴더가 있으면 du 가 합계를 내고도 1 로 끝난다 — sh 로 감싸 늘 0 으로 끝나게 부른다
    const { works, podCommand, r } = await setup([1], { workDiskType: 'hostPath' });
    podCommand.outputs.set('agent-1 df -kP /work', dfOut(80));
    podCommand.outputs.set(duKey('agent-1', '/work'), duOut(900));
    await reportMeasured(r);
    expect(podCommand.calls).toContain(duKey('agent-1', '/work'));
    expect(podCommand.timeouts[podCommand.calls.indexOf(duKey('agent-1', '/work'))]).toBe(60_000);
    expect(nodeDisksOf(works).at(-1)).toEqual([expect.objectContaining({ state: 'OVER', topAgents: [{ agentUserId: 1, bytes: 900 * 1024 }] })]);
  });

  it('capsConcurrentDuExecs', async () => {
    const ids = Array.from({ length: 10 }, (_, i) => i + 1);
    const { podCommand, r } = await setup(ids);
    podCommand.delayMs = 5;
    podCommand.outputs.set('agent-1 df -kP /dind-storage', dfOut(90));
    for (const id of ids) podCommand.outputs.set(duKey(`agent-${id}`, '/dind-storage'), duOut(id));
    await reportMeasured(r);
    expect(podCommand.calls.filter((c) => c.includes(' du '))).toHaveLength(10);
    expect(podCommand.maxInFlight).toBe(4);
  });

  it('trimsPressureAgentsToApiLimit', async () => {
    // API 는 pressureAgents 50개까지 — 넘기면 /observed 전체가 400 이다
    const ids = Array.from({ length: 60 }, (_, i) => i + 1);
    const { cluster, works, r } = await setup(ids, { podCommand: false });
    ids.forEach((id) =>
      patchPod(cluster, id, (pod) => {
        pod.spec!.nodeName = 'n3';
        pod.status = { phase: 'Failed', reason: 'Evicted', message: 'low on ephemeral-storage' };
      }),
    );
    await r.reportObserved();
    const disks = nodeDisksOf(works)[0]!;
    expect(disks).toHaveLength(1);
    expect(disks[0]!.pressureAgents).toHaveLength(50);
  });

  it('trimsNodeDisksToApiLimit', async () => {
    // API 는 nodeDisks 100개까지
    const ids = Array.from({ length: 120 }, (_, i) => i + 1);
    const { cluster, works, r } = await setup(ids, { podCommand: false });
    ids.forEach((id) =>
      patchPod(cluster, id, (pod) => {
        pod.spec!.nodeName = `n${id}`;
        pod.status = { phase: 'Failed', reason: 'Evicted', message: 'low on ephemeral-storage' };
      }),
    );
    await r.reportObserved();
    expect(nodeDisksOf(works)[0]).toHaveLength(100);
  });

  it('reportsWithoutWaitingForSlowMeasurementAndRunsOneAtATime', async () => {
    // 꽉 찬 노드의 du 는 몇 분 걸릴 수 있다 — 보고는 측정을 기다리지 않고, 도는 측정이 있으면 새로 시작하지 않는다
    const { works, podCommand, clock, r } = await setup([1]);
    let release!: () => void;
    podCommand.gate = new Promise<void>((res) => (release = res));
    podCommand.outputs.set('agent-1 df -kP /dind-storage', dfOut(60));
    await r.reportObserved();
    expect(nodeDisksOf(works)).toEqual([undefined]);
    expect(r.nodeDiskMeasurement).toBeDefined();
    // 간격이 지나도 앞 측정이 돌고 있으면 새로 시작하지 않는다
    clock.now = new Date(NOW.getTime() + 301_000);
    await r.reportObserved();
    expect(nodeDisksOf(works)).toEqual([undefined, undefined]);
    expect(podCommand.calls).toHaveLength(1);
    release();
    await r.nodeDiskMeasurement;
    await r.reportObserved();
    expect(nodeDisksOf(works)[2]).toEqual([expect.objectContaining({ node: 'n1', state: 'OK', usedPercent: 60 })]);
  });

  it('keepsFinishedMeasurementUntilReportAccepted', async () => {
    const { works, podCommand, r } = await setup([1]);
    podCommand.outputs.set('agent-1 df -kP /dind-storage', dfOut(80));
    podCommand.outputs.set(duKey('agent-1', '/dind-storage'), duOut(10));
    await r.reportObserved();
    await r.nodeDiskMeasurement;
    works.reportObserved.mockRejectedValueOnce(new Error('503'));
    await expect(r.reportObserved()).rejects.toThrow('503');
    // 보내지 못했으니 다음 보고에 다시 싣고, 받아들여진 뒤에는 싣지 않는다
    await r.reportObserved();
    expect(nodeDisksOf(works)[2]).toEqual([expect.objectContaining({ state: 'OVER', usedPercent: 80 })]);
    await r.reportObserved();
    expect(nodeDisksOf(works)[3]).toBeUndefined();
  });

  it('keepsEvictionRecordsCutByApiLimitForNextReport', async () => {
    // 한 노드에서 60명이 쫓겨나 지워졌다 — 한 항목에 50명까지만 실리므로 잘린 10명의 기록은 지우지 않고 다음 보고에 싣는다
    const ids = Array.from({ length: 60 }, (_, i) => i + 1);
    const { cluster, works, r } = await setup(ids, { podCommand: false });
    cluster.instantPodDelete = true;
    ids.forEach((id) =>
      patchPod(cluster, id, (pod) => {
        pod.spec!.nodeName = 'n2';
        pod.status = { phase: 'Failed', reason: 'Evicted', message: 'low on ephemeral-storage' };
      }),
    );
    await r.reconcileOnce();
    await r.reportObserved();
    const first = nodeDisksOf(works).at(-1)!;
    expect(first[0]!.pressureAgents).toHaveLength(50);
    await r.reportObserved();
    const second = nodeDisksOf(works).at(-1)!;
    expect(second[0]!.pressureAgents).toHaveLength(10);
    const sentIds = [...first[0]!.pressureAgents, ...second[0]!.pressureAgents].map((a) => a.agentUserId);
    expect(new Set(sentIds)).toEqual(new Set(ids));
    await r.reportObserved();
    expect(nodeDisksOf(works).at(-1)).toBeUndefined();
  });

  it('measuresDindStorageForPvcInstalledAgentEvenWhenConfigIsHostPath', async () => {
    // 설정은 hostPath 여도 pvc 로 설치된 AI 는 PVC 로 이어 간다 — 그 Pod 의 /work 는 PVC 라 노드 값이 아니므로 dind 저장소(노드)를 잰다
    const { works, podCommand, r } = await setup([1], { workDiskType: 'hostPath', podWork: 'pvc' });
    podCommand.outputs.set('agent-1 df -kP /dind-storage', dfOut(60));
    await reportMeasured(r);
    expect(podCommand.calls).toEqual(['agent-1 df -kP /dind-storage']);
    expect(nodeDisksOf(works).at(-1)).toEqual([expect.objectContaining({ node: 'n1', state: 'OK', usedPercent: 60 })]);
  });

  it('triesNextPodWhenDfFailsOnFirst', async () => {
    // 노드의 첫 Pod 에서 df 가 실패하면 같은 노드의 다음 Pod 로 잰다 — 한 Pod 의 exec 실패로 노드를 통째로 놓치지 않게
    const { works, podCommand, logs, r } = await setup([1, 2]);
    podCommand.outputs.set('agent-1 df -kP /dind-storage', new Error('exec 실패'));
    podCommand.outputs.set('agent-2 df -kP /dind-storage', dfOut(60));
    await reportMeasured(r);
    expect(podCommand.calls).toEqual(['agent-1 df -kP /dind-storage', 'agent-2 df -kP /dind-storage']);
    expect(nodeDisksOf(works).at(-1)).toEqual([expect.objectContaining({ node: 'n1', state: 'OK', usedPercent: 60 })]);
    expect(logs).toEqual([]);
  });

  it('warnsOnlyWhenEveryPodOnNodeFailsDf', async () => {
    const { works, podCommand, logs, r } = await setup([1, 2]);
    podCommand.outputs.set('agent-1 df -kP /dind-storage', new Error('exec 실패 1'));
    podCommand.outputs.set('agent-2 df -kP /dind-storage', new Error('exec 실패 2'));
    await reportMeasured(r);
    expect(nodeDisksOf(works).at(-1)).toBeUndefined();
    expect(logs).toEqual([['노드 디스크를 재지 못했습니다', { node: 'n1', error: 'exec 실패 2' }]]);
  });

  it('dropsPendingMeasurementOlderThanThreeIntervals', async () => {
    // Works 가 오래 멈춘 동안 새 측정도 실패하면 옛 OVER 가 남는다 — 복구 뒤 그것을 지금 값처럼 싣지 않고 버린다
    const { works, podCommand, clock, logs, r } = await setup([1]);
    podCommand.outputs.set('agent-1 df -kP /dind-storage', dfOut(80));
    podCommand.outputs.set(duKey('agent-1', '/dind-storage'), duOut(10));
    await r.reportObserved();
    await r.nodeDiskMeasurement;
    // 그 뒤 노드를 못 잰다(Pod 가 사라진 노드 등) — 간격마다 시도는 하지만 새 값이 없다
    podCommand.outputs.set('agent-1 df -kP /dind-storage', new Error('exec 실패'));
    clock.now = new Date(NOW.getTime() + 899_000);
    works.reportObserved.mockRejectedValueOnce(new Error('503'));
    await expect(r.reportObserved()).rejects.toThrow('503');
    await r.nodeDiskMeasurement;
    // 측정이 끝난 지 15분(간격 300초의 3배)이 넘었다
    clock.now = new Date(NOW.getTime() + 901_000);
    await r.reportObserved();
    expect(nodeDisksOf(works).at(-1)).toBeUndefined();
    expect(logs).toContainEqual(['오래된 노드 디스크 측정을 버립니다', { ageSeconds: 901 }]);
  });

  it('usesHighestUsageFilesystemWhenNodeMixesPathKinds', async () => {
    // 한 노드에 hostPath(/work)·pvc(/dind-storage) Pod 가 섞이면 두 경로는 다른 디스크일 수 있다 — 경로별로 재고 더 찬 쪽을 그 노드 값으로,
    // du 도 그 쪽 Pod 만 잰다(사용률과 상위 AI 가 같은 디스크를 말하게)
    const { cluster, works, podCommand, r } = await setup([1, 2]);
    // AI 2 만 hostPath 로 설치된 Pod
    patchPod(cluster, 2, (pod) => {
      pod.spec!.volumes = pod.spec!.volumes!.map((v) => (v.name === 'work' ? { name: 'work', hostPath: { path: '/var/lib/genia-agents/agent-2' } } : v));
    });
    podCommand.outputs.set('agent-1 df -kP /dind-storage', dfOut(40));
    podCommand.outputs.set('agent-2 df -kP /work', dfOut(95));
    podCommand.outputs.set(duKey('agent-2', '/work'), duOut(900));
    await reportMeasured(r);
    expect(podCommand.calls).not.toContain(duKey('agent-1', '/dind-storage'));
    expect(nodeDisksOf(works).at(-1)).toEqual([
      expect.objectContaining({ node: 'n1', state: 'OVER', usedPercent: 95, topAgents: [{ agentUserId: 2, bytes: 900 * 1024 }] }),
    ]);
  });

  it('sendsNoNodeDisksWithoutPodCommand', async () => {
    const { works, r } = await setup([1], { podCommand: false });
    await r.reportObserved();
    expect(nodeDisksOf(works)).toEqual([undefined]);
  });
});

describe('skipWhileRunning(WP-2361)', () => {
  it('skipsCallsWhilePreviousStillRunningThenRunsAgain', async () => {
    // 관찰 보고가 60초 안에 끝나지 않으면 다음 박자는 건너뛴다 — 보고가 겹쳐 돌지 않게
    let release!: () => void;
    const fn = vi.fn(() => new Promise<void>((res) => (release = res)));
    const run = skipWhileRunning(fn, { maxRunMs: 300_000 });
    const first = run();
    expect(first).toBeDefined();
    expect(run()).toBeUndefined();
    expect(fn).toHaveBeenCalledTimes(1);
    release();
    await first;
    const again = run();
    expect(again).toBeDefined();
    expect(fn).toHaveBeenCalledTimes(2);
    release();
    await again;
  });

  it('runsAgainAfterFailure', async () => {
    const fn = vi.fn(() => Promise.reject(new Error('실패')));
    const run = skipWhileRunning(fn, { maxRunMs: 300_000 });
    await expect(run()).rejects.toThrow('실패');
    await expect(run()).rejects.toThrow('실패');
    expect(fn).toHaveBeenCalledTimes(2);
  });

  it('swallowsRejectionOfAbandonedCall', async () => {
    // 버린 호출이 끊김으로 실패해도 부른 쪽에 실패로 올리지 않는다 — onStale 경고 뒤에 「관찰 보고 실패」가 또 찍히지 않게
    let t = 0;
    const fn = vi.fn(
      (signal: AbortSignal) =>
        new Promise<void>((_res, rej) => signal.addEventListener('abort', () => rej(signal.reason as Error))),
    );
    const run = skipWhileRunning(fn, { maxRunMs: 300_000, now: () => t });
    const first = run()!;
    t = 300_000;
    void run();
    await expect(first).resolves.toBeUndefined();
  });

  it('runsAgainAfterHungCallExceedsMaxRunMs', async () => {
    // 끝나지 않는 보고(연결이 반쯤 열린 채 멈춘 k8s 호출) 뒤에도 maxRunMs 가 지나면 다음 보고가 나간다 — 경고를 남기고
    let t = 0;
    const releases: (() => void)[] = [];
    const fn = vi.fn(() => new Promise<void>((res) => releases.push(res)));
    const onStale = vi.fn();
    const run = skipWhileRunning(fn, { maxRunMs: 300_000, now: () => t, onStale });
    void run(); // 영영 끝나지 않는 첫 보고
    t = 240_000;
    expect(run()).toBeUndefined(); // 아직 기다린다
    t = 300_000;
    const second = run();
    expect(second).toBeDefined();
    expect(onStale).toHaveBeenCalledWith(300_000);
    expect(fn).toHaveBeenCalledTimes(2);
    // 버린 첫 보고의 signal 은 끊기고, 새 보고의 것은 살아 있다 — 뒤늦게 풀린 옛 보고가 보내지 않게(리뷰 후속)
    const signals = fn.mock.calls.map((c) => (c as unknown as [AbortSignal])[0]);
    expect(signals[0]!.aborted).toBe(true);
    expect(signals[1]!.aborted).toBe(false);

    // 버린 첫 보고가 뒤늦게 끝나도 둘째의 「도는 중」 표시는 남는다(겹쳐 보내지 않는다)
    releases[0]!();
    await Promise.resolve();
    await Promise.resolve();
    t = 310_000;
    expect(run()).toBeUndefined();
    releases[1]!();
    await second;
    expect(run()).toBeDefined();
    expect(fn).toHaveBeenCalledTimes(3);
  });
});

// WP-2384 테스트 공용 — 조용한 로그, 제한 시간 20ms 인 Reconciler, 예약 간격만 모으는 가짜 타이머
const silent = { info: () => {}, warn: () => {}, error: () => {} };
const make = (cluster: FakeCluster, works: FakeWorks, log: typeof silent = silent) =>
  new Reconciler({ cluster, works, cfg: runnerConfig(), now: () => NOW, log, clusterReadTimeoutMs: 20 });
const recordingTimers = () => {
  const scheduled: number[] = [];
  const timers = {
    setTimeout: (_fn: () => void, ms: number) => {
      scheduled.push(ms);
      return scheduled.length;
    },
    clearTimeout: () => {},
  };
  return { timers, scheduled };
};

// WP-2384: 조정 회차의 k8s 목록 읽기가 영영 답하지 않아도 제한 시간 뒤 회차가 오류로 끝나 루프가 다시 돈다
describe('조정 회차의 목록 읽기가 멈추면 (WP-2384)', () => {
  it('endsTheRoundAfterTheTimeoutWithAKoreanReason', async () => {
    const cluster = new FakeCluster();
    const r = make(cluster, new FakeWorks(desired([desiredAgent()])));
    cluster.hang.add('managed');
    await expect(r.reconcileOnce()).rejects.toThrow('쿠버네티스 관리 리소스 목록 조회가 1초 안에 답하지 않았습니다');
    expect(cluster.hungWithSignal).toBe(1);
  });

  it('runsTheNextRoundAfterAHungOne', async () => {
    const cluster = new FakeCluster();
    const r = make(cluster, new FakeWorks(desired([desiredAgent()])));
    cluster.hang.add('managed');
    await expect(r.reconcileOnce()).rejects.toThrow('안에 답하지 않았습니다');
    cluster.hang.delete('managed');
    await r.reconcileOnce();
    expect(cluster.calls).toContain('apply Pod/agent-42');
  });

  it('passesRealErrorsThrough', async () => {
    const cluster = new FakeCluster();
    const r = make(cluster, new FakeWorks(desired([desiredAgent()])));
    vi.spyOn(cluster, 'listManaged').mockRejectedValueOnce(new Error('boom'));
    await expect(r.reconcileOnce()).rejects.toThrow('boom');
  });

  it('letsReconcileLoopLogAndRetryInsteadOfHanging', async () => {
    const cluster = new FakeCluster();
    const r = make(cluster, new FakeWorks(desired([desiredAgent()])));
    cluster.hang.add('managed');
    const errors: unknown[][] = [];
    const { timers, scheduled } = recordingTimers();
    const loop = new ReconcileLoop(() => r.reconcileOnce(), { ...silent, error: (...a: unknown[]) => errors.push(a) }, timers);
    await loop.trigger();
    expect(errors[0]?.[0]).toBe('조정 실패 — 다시 시도합니다');
    expect(scheduled).toEqual([RETRY_ON_ERROR_MS]);
  });
});

// WP-2384: 클러스터 다시 보기(30초)의 Pod 목록 읽기가 영영 답하지 않아도 제한 시간 뒤 오류로 끝나 다음 간격에 다시 본다
describe('클러스터 다시 보기의 Pod 목록이 멈추면 (WP-2384)', () => {
  it('rejectsAfterTheTimeout', async () => {
    const cluster = new FakeCluster();
    const r = make(cluster, new FakeWorks(desired([desiredAgent()])));
    await r.reconcileOnce();
    cluster.hang.add('pods');
    await expect(r.clusterNeedsReconcile()).rejects.toThrow('쿠버네티스 Pod 목록 조회가 1초 안에 답하지 않았습니다');
    expect(cluster.hungWithSignal).toBe(1);
  });

  it('clusterCheckWarnsAndSchedulesTheNext', async () => {
    const cluster = new FakeCluster();
    const r = make(cluster, new FakeWorks(desired([desiredAgent()])));
    await r.reconcileOnce();
    cluster.hang.add('pods');
    const logs: unknown[][] = [];
    const log = { ...silent, warn: (...a: unknown[]) => logs.push(a) };
    const { timers, scheduled } = recordingTimers();
    const wake = vi.fn();
    const check = new ClusterCheck(() => r.clusterNeedsReconcile(), wake, 30_000, log, timers);
    await check.tick();
    expect(wake).not.toHaveBeenCalled();
    expect(logs[0]?.[0]).toBe('클러스터 다시 보기 실패 — 다음 간격에 다시 봅니다');
    expect(String((logs[0]?.[1] as { error?: unknown })?.error)).toContain('쿠버네티스 Pod 목록 조회가 1초 안에 답하지 않았습니다');
    expect(scheduled).toEqual([30_000]);
  });
});

// WP-2384 코드 리뷰: signal 에 반응하지 않는 단계에서 멈춰도 제한 시간 뒤 제어를 돌려받고, 작업 화면 조회도 같은 제한 시간을 쓴다
describe('withReadTimeout (WP-2384)', () => {
  it('rejectsAfterTheTimeoutEvenIfFnIgnoresTheSignal', async () => {
    let seen: AbortSignal | undefined;
    const outcome = withReadTimeout(20, 'Pod 목록', (signal) => {
      seen = signal;
      return new Promise<never>(() => {});
    });
    await expect(outcome).rejects.toThrow('쿠버네티스 Pod 목록 조회가 1초 안에 답하지 않았습니다');
    expect(seen?.aborted).toBe(true);
  });

  it('returnsTheResultAndPassesRealErrorsThrough', async () => {
    await expect(withReadTimeout(1_000, 'Pod 목록', async () => 7)).resolves.toBe(7);
    await expect(withReadTimeout(1_000, 'Pod 목록', async () => { throw new Error('boom'); })).rejects.toThrow('boom');
  });

  it('roundsSecondsUpInTheReason', async () => {
    await expect(withReadTimeout(1_500, 'Pod 목록', () => new Promise<never>(() => {}))).rejects.toThrow('2초 안에');
  });

  // 리뷰 후속: fn 이 동기로 던져도 타이머가 지워지고 제한 시간 사유가 처리되지 않은 거부로 남지 않는다
  it('clearsTheTimerWhenFnThrowsSynchronously', async () => {
    vi.useFakeTimers();
    try {
      const outcome = withReadTimeout(20, 'Pod 목록', () => {
        throw new Error('sync boom');
      });
      await expect(outcome).rejects.toThrow('sync boom');
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });

  it('handsTheAbandonedCallToOnAbandonOnlyOnTimeout', async () => {
    const abandoned: Promise<unknown>[] = [];
    await withReadTimeout(1_000, 'Pod 목록', async () => 7, (late) => abandoned.push(late));
    expect(abandoned).toHaveLength(0);
    await expect(withReadTimeout(20, 'Pod 목록', () => new Promise<never>(() => {}), (late) => abandoned.push(late))).rejects.toThrow('1초 안에');
    expect(abandoned).toHaveLength(1);
  });
});

// 리뷰 후속: signal 을 무시하는 단계에서 멈춘 읽기는 경주에서 진 뒤에도 남는다 — 남은 채 새 읽기를 띄우면 경고하고, 끝나면 세지 않는다
describe('버려진 k8s 읽기가 쌓이면 (WP-2384 리뷰 후속)', () => {
  it('warnsOnlyWhenAbandonedReadsPileUpAndForgetsSettledOnes', async () => {
    const cluster = new FakeCluster();
    const warns: { msg: string; fields: unknown }[] = [];
    const log = {
      ...silent,
      warn: (...args: unknown[]) => {
        warns.push({ msg: String(args[0]), fields: args[1] });
      },
    };
    const piled = () => warns.filter((w) => w.msg.includes('끊긴 쿠버네티스 읽기'));
    const r = make(cluster, new FakeWorks(desired([desiredAgent()])), log);
    await r.reconcileOnce();
    // signal 을 무시하고 멈추는 Pod 목록 읽기 — releases 로 뒤늦게 끝낸다
    const releases: (() => void)[] = [];
    const late: Promise<unknown>[] = [];
    vi.spyOn(cluster, 'listManagedPods').mockImplementation(() => {
      const p = new Promise<[]>((resolve) => releases.push(() => resolve([])));
      late.push(p);
      return p;
    });
    // 버려진 읽기 하나는 경고하지 않는다
    await expect(r.clusterNeedsReconcile()).rejects.toThrow('Pod 목록 조회가 1초 안에');
    expect(piled()).toHaveLength(0);
    // 앞 읽기가 아직 멈춘 채 또 버려지면 쌓임 경고(남은 수 2)
    await expect(r.clusterNeedsReconcile()).rejects.toThrow('Pod 목록 조회가 1초 안에');
    expect(piled()).toHaveLength(1);
    expect(piled()[0]!.fields).toEqual({ what: 'Pod 목록', abandoned: 2 });
    // 버려진 읽기들이 뒤늦게 끝나면 세지 않는다 — 다음에 하나가 버려져도 쌓임이 아니다
    for (const release of releases) release();
    await Promise.allSettled(late);
    await new Promise((resolve) => setTimeout(resolve, 0));
    warns.length = 0;
    await expect(r.clusterNeedsReconcile()).rejects.toThrow('Pod 목록 조회가 1초 안에');
    expect(piled()).toHaveLength(0);
  });
});

describe('작업 화면 조회의 목록 읽기가 멈추면 (WP-2384)', () => {
  it('findRunningAgentPodRejectsAfterTheTimeout', async () => {
    const cluster = new FakeCluster();
    const r = make(cluster, new FakeWorks(desired([desiredAgent()])));
    await r.reconcileOnce();
    cluster.hang.add('managed');
    await expect(r.findRunningAgentPod(42)).rejects.toThrow('쿠버네티스 관리 리소스 목록 조회가 1초 안에 답하지 않았습니다');
    expect(cluster.hungWithSignal).toBe(1);
  });
});

// WP-2409: 조정 회차 전체에 제한 시간을 두고 끊개를 모든 외부 호출에 넘겨, 멈춘 Works·k8s 호출이 루프를 얼리지 못하게 한다
describe('조정 회차 제한 시간 (WP-2409)', () => {
  const TIMEOUT_REASON = '조정 회차가 1초 안에 끝나지 않았습니다';
  const roundLoop = (r: Reconciler, errors: unknown[][], timers: ReturnType<typeof recordingTimers>['timers']) =>
    new ReconcileLoop((s) => r.reconcileOnce(s), { ...silent, error: (...a: unknown[]) => errors.push(a) }, timers, { roundTimeoutMs: 20, abandonGraceMs: 20 });

  it('hungGetDesiredEndsTheRoundAndRetries', async () => {
    const works = new FakeWorks(desired([desiredAgent()]));
    works.hangDesired = true;
    const r = make(new FakeCluster(), works);
    const errors: unknown[][] = [];
    const { timers, scheduled } = recordingTimers();
    await roundLoop(r, errors, timers).trigger();
    expect(errors[0]?.[0]).toBe('조정 실패 — 다시 시도합니다');
    expect(JSON.stringify(errors[0]?.[1])).toContain(TIMEOUT_REASON);
    expect(scheduled.at(-1)).toBe(RETRY_ON_ERROR_MS);
  });

  it('hungWriteEndsTheRoundAndRetries', async () => {
    const cluster = new FakeCluster();
    cluster.hang.add('apply');
    const r = make(cluster, new FakeWorks(desired([desiredAgent()])));
    const errors: unknown[][] = [];
    const { timers, scheduled } = recordingTimers();
    await roundLoop(r, errors, timers).trigger();
    expect(JSON.stringify(errors[0]?.[1])).toContain(TIMEOUT_REASON);
    expect(scheduled.at(-1)).toBe(RETRY_ON_ERROR_MS);
    expect(cluster.hungWithSignal).toBeGreaterThanOrEqual(1);
  });

  it('abortedRoundRecordsNoFailure', async () => {
    const cluster = new FakeCluster();
    cluster.hang.add('apply');
    const works = new FakeWorks(desired([desiredAgent()]));
    const { timers } = recordingTimers();
    const actionErrors: unknown[][] = [];
    const r = make(cluster, works, { ...silent, error: (...a: unknown[]) => actionErrors.push(a) });
    await roundLoop(r, [], timers).trigger();
    // 끊긴 회차의 AI 별 오류는 「AI 조정 실패」 error 로그도 남기지 않는다
    expect(actionErrors.some((a) => a[0] === 'AI 조정 실패')).toBe(false);
    // 같은 Reconciler 의 관찰 보고에 실패(FAILED)가 실리지 않는다 — 끊김은 AI 의 실패가 아니다
    cluster.hang.clear();
    works.reportObserved.mockClear();
    await r.reportObserved();
    const reported = works.reportObserved.mock.calls.flatMap((c) => c[0]);
    expect(reported.some((a) => a.phase === 'FAILED')).toBe(false);
  });

  it('abandonedRoundStartsNoNewWork', async () => {
    const cluster = new FakeCluster();
    cluster.hang.add('apply');
    // CONCURRENCY(4)보다 많은 AI — 5번째 이후는 앞 할 일이 끝나길 기다리다 runAction 의 throwIfAborted 로 시작하지 않아야 한다
    const works = new FakeWorks(desired([42, 43, 44, 45, 46, 47].map((agentUserId) => desiredAgent({ agentUserId }))));
    const r = make(cluster, works);
    const { timers } = recordingTimers();
    await roundLoop(r, [], timers).trigger();
    const before = cluster.calls.length;
    await new Promise((res) => setTimeout(res, 0));
    expect(cluster.calls.length).toBe(before);
    expect(works.reportObserved).not.toHaveBeenCalled();
  });

  it('keepsIssuedAgentKeyWhenRoundAbortsDuringKeyRequest', async () => {
    const cluster = new FakeCluster();
    const works = new FakeWorks(desired([desiredAgent()]));
    const controller = new AbortController();
    // 키 발급 요청 중에 회차가 끊긴다 — 서버는 이미 회전했으니 응답을 버리지 않고 Secret 에 적어야 한다
    works.issueAgentKey.mockImplementationOnce(async (agentUserId: number) => {
      controller.abort(new Error('끊김'));
      return { keyId: 900 + agentUserId, plaintext: `ak_plain_${agentUserId}`, expiresAt: '2026-12-01T01:00:00Z', rotateAfter: '2026-11-24T01:00:00Z' };
    });
    const r = new Reconciler({ cluster, works, cfg: runnerConfig(), now: () => NOW, log: silent });
    await r.reconcileOnce(controller.signal).catch(() => {});
    // 상태를 바꾸는 POST 에는 회차 끊개를 넘기지 않는다
    expect(works.issueAgentKey).toHaveBeenCalledWith(42);
    expect(decodeSecret(cluster, 'agent-42')['agent-key']).toBe('ak_plain_42');
  });

  it('abandonedRoundsClusterListIsCutByTheRoundSignal', async () => {
    const cluster = new FakeCluster();
    cluster.hang.add('managed');
    // 목록 읽기 제한은 길고(10초) 유예도 길어(5초) — 회차 끊개가 목록 읽기를 끊어야 곧바로 끝난다
    const r = new Reconciler({ cluster, works: new FakeWorks(desired([desiredAgent()])), cfg: runnerConfig(), now: () => NOW, log: silent, clusterReadTimeoutMs: 10_000 });
    const { timers } = recordingTimers();
    const loop = new ReconcileLoop((s) => r.reconcileOnce(s), silent, timers, { roundTimeoutMs: 20, abandonGraceMs: 5_000 });
    const started = Date.now();
    await loop.trigger();
    expect(Date.now() - started).toBeLessThan(1_000);
  });

  it('keepsIssuedAgentKeyWhenRoundAbortsDuringModelFetch', async () => {
    const cluster = new FakeCluster();
    const works = new FakeWorks(desired([desiredAgent()]));
    // 모델 연결 받기가 멈춰 있다가 회차 끊김으로 거부된다
    works.getClaudeSecret.mockImplementation(
      (_id: number, signal?: AbortSignal) =>
        new Promise((_, reject) => {
          signal?.addEventListener('abort', () => reject(signal.reason), { once: true });
        }),
    );
    const r = make(cluster, works);
    const { timers } = recordingTimers();
    await roundLoop(r, [], timers).trigger();
    // 키는 이미 받았다(회전) — 끊겨도 Secret 에 새 키 원문이 적혀 있어야 다음 회차가 또 회전하지 않는다
    await new Promise((res) => setTimeout(res, 0));
    expect(works.issueAgentKey).toHaveBeenCalledTimes(1);
    expect(decodeSecret(cluster, 'agent-42')['agent-key']).toBe('ak_plain_42');
  });

  it('abortAtLastStepDoesNotUpdateLastSuccessAt', async () => {
    const cluster = new FakeCluster();
    seedRunningAgent(cluster, desiredAgent());
    const works = new FakeWorks(desired([]));
    const r = make(cluster, works);
    // 1회차 — Pod 를 지운다(지우는 중). Pod 가 사라진 뒤 2회차가 마지막 조각(STOPPED 보고)을 보낸다
    await r.reconcileOnce();
    cluster.finishPodDeletion('agent-42');
    const controller = new AbortController();
    // 마지막 STOPPED 보고가 풀린 직후 끊긴다 — 조각을 다 보냈어도 끊긴 회차는 성공 시각을 남기지 않는다
    works.reportObserved.mockImplementationOnce(async () => {
      controller.abort(new Error('끊김'));
      return { updated: 1, ignored: [] as number[] };
    });
    const before = r.lastSuccessAt;
    await expect(r.reconcileOnce(controller.signal)).rejects.toThrow('끊김');
    expect(r.lastSuccessAt).toBe(before);
  });

  it('syncThrowingRunLeavesNoTimerAndRetries', async () => {
    vi.useFakeTimers();
    try {
      const errors: unknown[][] = [];
      const { timers, scheduled } = recordingTimers();
      const loop = new ReconcileLoop(
        () => {
          throw new Error('동기 오류');
        },
        { ...silent, error: (...a: unknown[]) => errors.push(a) },
        timers,
      );
      await loop.trigger();
      expect(errors[0]?.[0]).toBe('조정 실패 — 다시 시도합니다');
      expect(scheduled.at(-1)).toBe(RETRY_ON_ERROR_MS);
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });

  it('waitsForTheAbandonedRoundBeforeTheNextOne', async () => {
    // 끊개를 무시하고 잠시 뒤 끝나는 회차(받은 키를 독립 제한 시간으로 적는 쓰기처럼) — 끝날 때까지 다음 회차로 넘어가지 않는다
    let finished = false;
    const { timers } = recordingTimers();
    const loop = new ReconcileLoop(
      () =>
        new Promise<ReconcileResult>((_, reject) => {
          setTimeout(() => {
            finished = true;
            reject(new Error('늦은 끝'));
          }, 40);
        }),
      silent,
      timers,
      { roundTimeoutMs: 5, abandonGraceMs: 1_000 },
    );
    await loop.trigger();
    expect(finished).toBe(true);
  });

  it('stopsWaitingForANeverEndingRoundAfterTheGrace', async () => {
    const errors: unknown[][] = [];
    const { timers, scheduled } = recordingTimers();
    const loop = new ReconcileLoop(
      () => new Promise<ReconcileResult>(() => {}),
      { ...silent, error: (...a: unknown[]) => errors.push(a) },
      timers,
      { roundTimeoutMs: 5, abandonGraceMs: 10 },
    );
    await loop.trigger();
    expect(JSON.stringify(errors[0]?.[1])).toContain('조정 회차가 1초 안에 끝나지 않았습니다');
    expect(scheduled.at(-1)).toBe(RETRY_ON_ERROR_MS);
  });

  it('timeoutReasonUsesMinutesForWholeMinutes', () => {
    expect(roundTimeoutMessage(300_000)).toBe('조정 회차가 5분 안에 끝나지 않았습니다');
    expect(roundTimeoutMessage(20)).toBe('조정 회차가 1초 안에 끝나지 않았습니다');
  });

  it('normalRoundKeepsScheduleAndClearsDeadline', async () => {
    vi.useFakeTimers();
    try {
      const r = make(new FakeCluster(), new FakeWorks(desired([desiredAgent()])));
      const { timers, scheduled } = recordingTimers();
      await new ReconcileLoop((s) => r.reconcileOnce(s), silent, timers).trigger();
      expect(scheduled.length).toBe(1);
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });
});

// WP-2409 리뷰: 받은 키 쓰기용 signal — 회차가 끊기지 않으면 끊기지 않고(정상 회차의 느린 apply 를 끊지 않음), 끊긴 뒤 ms 가 지나야 끊긴다
describe('abortLater (WP-2409)', () => {
  it('neverAbortsWhileTheSourceIsNotAborted', () => {
    vi.useFakeTimers();
    try {
      const source = new AbortController();
      const later = abortLater(source.signal, 10_000);
      vi.advanceTimersByTime(60_000);
      expect(later.signal.aborted).toBe(false);
      later.dispose();
    } finally {
      vi.useRealTimers();
    }
  });

  it('abortsMsAfterTheSourceAbortsWithItsReason', () => {
    vi.useFakeTimers();
    try {
      const source = new AbortController();
      const later = abortLater(source.signal, 10_000);
      const reason = new Error('끊김');
      source.abort(reason);
      vi.advanceTimersByTime(9_999);
      expect(later.signal.aborted).toBe(false);
      vi.advanceTimersByTime(1);
      expect(later.signal.reason).toBe(reason);
      later.dispose();
    } finally {
      vi.useRealTimers();
    }
  });

  it('disposeStopsAPendingAbort', () => {
    vi.useFakeTimers();
    try {
      const source = new AbortController();
      source.abort(new Error('끊김'));
      const later = abortLater(source.signal, 10_000);
      later.dispose();
      vi.advanceTimersByTime(20_000);
      expect(later.signal.aborted).toBe(false);
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });
});

// Gemini 계정 모델 목록 받기(WP-3014) — 조정 회차에 일회성 Pod 가 함께 돈다
describe('Reconciler 모델 목록 받기', () => {
  const probes = [{ id: 17, provider: 'gemini', image: 'docker.io/iacloudops/genia-works-agent-antigravity:1.2.3' }];

  it('desired 의 modelProbes 로 Secret·Pod 를 만들고 곧 다시 보자고 한다', async () => {
    const cluster = new FakeCluster();
    const works = new FakeWorks({ ...desired([]), modelProbes: probes });
    const result = await makeReconciler(cluster, works).reconcileOnce();
    expect(cluster.calls).toEqual(['apply Secret/model-probe-17', 'apply Pod/model-probe-17']);
    expect(result.retry).toBe('wait');
  });

  it('modelProbes 가 없는 옛 서버는 받기를 건드리지 않는다', async () => {
    const cluster = new FakeCluster();
    const works = new FakeWorks(desired([]));
    const result = await makeReconciler(cluster, works).reconcileOnce();
    expect(cluster.calls).toEqual([]);
    expect(works.getModelProbeSecret).not.toHaveBeenCalled();
    expect(result.retry).toBeUndefined();
  });

  it('받기 Pod 는 AI 리소스로 세지 않아 STOPPED 보고·AI 삭제에 섞이지 않는다', async () => {
    const cluster = new FakeCluster();
    const works = new FakeWorks({ ...desired([]), modelProbes: probes });
    const reconciler = makeReconciler(cluster, works);
    await reconciler.reconcileOnce();
    await reconciler.reconcileOnce();
    expect(works.reportObserved).not.toHaveBeenCalled();
    expect(cluster.calls.filter((c) => c.startsWith('delete'))).toEqual([]);
  });
});
describe('connection watch (WP-3034)', () => {
  const MIN = 60_000;
  /** 오래 끊긴 AI 의 마지막 활동 — 감시 시작보다 한참 전(기록 없음 null 은 다시 띄우지 않으므로 재시작 시험은 이 값을 쓴다). */
  const STALE = new Date(NOW.getTime() - 120 * MIN).toISOString();
  const watchCfg = () => runnerConfig({ reconnectAfterMinutes: 30, connectFailAfterMinutes: 15 });

  /** Pod 를 Ready 로 만든다 — readySince(ms)가 Ready 조건이 바뀐 시각이다. */
  function setReady(cluster: FakeCluster, readySinceMs: number) {
    const pod = cluster.get<V1Pod>('Pod', 'agent-42')!;
    pod.status = {
      phase: 'Running',
      containerStatuses: [{ name: 'agent', ready: true, restartCount: 0, image: 'x', imageID: 'x' }],
      conditions: [{ type: 'Ready', status: 'True', lastTransitionTime: new Date(readySinceMs) }],
    } as V1Pod['status'];
  }

  /**
   * 떠 있는 AI 하나와 시계. Reconciler 를 만든 뒤 시계를 밀어야 한다 — worksReachableSince 가 Reconciler 생성 시각이라
   * 만들자마자 31분을 기대하면 Works 장애 보호에 걸려 재시작이 없다.
   */
  function setup(opts: { lastSeenAt?: string | null; cfg?: ReturnType<typeof runnerConfig>; readyMinAgo: number; elapseMin?: number }) {
    const cluster = new FakeCluster();
    const logs: unknown[] = [];
    const agent = desiredAgent(opts.lastSeenAt === undefined ? {} : { lastSeenAt: opts.lastSeenAt });
    seedRunningAgent(cluster, desiredAgent());
    const works = new FakeWorks(desired([agent]));
    const clock = { t: NOW.getTime() };
    const r = makeReconciler(cluster, works, logs, opts.cfg ?? watchCfg(), () => new Date(clock.t));
    clock.t += (opts.elapseMin ?? 32) * MIN;
    setReady(cluster, clock.t - opts.readyMinAgo * MIN);
    return { cluster, works, logs, clock, r };
  }

  const lastReport = (works: FakeWorks) => works.reportObserved.mock.calls.at(-1)?.[0];

  it('recreatesPodOnceWhenNoWorksConnectionFor31Minutes', async () => {
    const { cluster, works, logs, r } = setup({ lastSeenAt: STALE, readyMinAgo: 31 });
    await r.reconcileOnce();
    expect(cluster.calls).toEqual([`delete Pod/${podNameOf(42)}`]);
    expect(logs).toContainEqual(expect.arrayContaining([expect.stringContaining('Works 접속이 없어')]));
    await r.reportObserved();
    expect(lastReport(works)).toEqual([
      expect.objectContaining({ agentUserId: 42, connection: 'RESTARTING', message: expect.stringContaining('다시 띄웠습니다') }),
    ]);
  });

  it('retriesRestartNextRoundWhenPodDeleteFailsOnce', async () => {
    // 삭제가 실패한 회차는 「다시 띄웠다」를 적지 않는다 — 보고에 RESTARTING 이 없고, 다음 회차가 다시 시도한다(WP-3034)
    const { cluster, works, clock, r } = setup({ lastSeenAt: STALE, readyMinAgo: 31 });
    const del = vi.spyOn(cluster, 'delete').mockRejectedValueOnce(new ClusterError('delete', 'Pod', 'agent-42', 503, 'ServiceUnavailable', 'down'));
    await r.reconcileOnce();
    expect(cluster.calls.filter((c) => c.startsWith('delete'))).toEqual([]);
    await r.reportObserved();
    expect(lastReport(works)![0]).not.toHaveProperty('connection');
    // 다음 회차 — 같은 Pod 가 그대로 떠 있으므로 다시 판정해 이번에는 지운다
    clock.t += 5_000;
    await r.reconcileOnce();
    expect(del).toHaveBeenCalledTimes(2);
    expect(cluster.calls.filter((c) => c.startsWith('delete'))).toEqual([`delete Pod/${podNameOf(42)}`]);
    await r.reportObserved();
    expect(lastReport(works)![0]).toMatchObject({ agentUserId: 42, connection: 'RESTARTING' });
  });

  it('restartsAtMostOnceEvenAfterAFailedDeleteRetry', async () => {
    // 삭제가 한 번 실패해도 성공한 뒤에는 같은 generation 에서 더 띄우지 않는다
    const { cluster, works, clock, r } = setup({ lastSeenAt: STALE, readyMinAgo: 31 });
    vi.spyOn(cluster, 'delete').mockRejectedValueOnce(new ClusterError('delete', 'Pod', 'agent-42', 503, 'ServiceUnavailable', 'down'));
    await r.reconcileOnce();
    clock.t += 5_000;
    await r.reconcileOnce();
    expect(cluster.calls.filter((c) => c.startsWith('delete'))).toHaveLength(1);
    // 새 Pod 가 떴지만 여전히 접속이 없다 — 15분이 지나도 더 띄우지 않고 실패로만 알린다
    cluster.finishPodDeletion(podNameOf(42));
    await r.reconcileOnce();
    setReady(cluster, clock.t);
    clock.t += 16 * MIN;
    await r.reconcileOnce();
    clock.t += 60 * MIN;
    await r.reconcileOnce();
    expect(cluster.calls.filter((c) => c.startsWith('delete'))).toHaveLength(1);
    await r.reportObserved();
    expect(lastReport(works)![0]).toMatchObject({ connection: 'CONNECT_FAILED' });
  });

  it('keepsPodReadyFor29Minutes', async () => {
    const { cluster, works, r } = setup({ lastSeenAt: STALE, readyMinAgo: 29 });
    await r.reconcileOnce();
    expect(cluster.calls.filter((c) => c.startsWith('delete'))).toEqual([]);
    await r.reportObserved();
    expect(lastReport(works)![0]).not.toHaveProperty('connection');
    expect(lastReport(works)![0]).not.toHaveProperty('connectionSince');
  });

  it('reportsConnectFailedAfter15MinutesAndStopsRestarting', async () => {
    const { cluster, works, clock, r } = setup({ lastSeenAt: STALE, readyMinAgo: 31 });
    await r.reconcileOnce();
    expect(cluster.calls).toEqual([`delete Pod/${podNameOf(42)}`]);
    // 지워진 Pod 가 사라지면 다음 회차가 새 Pod 를 만들고, 그 Pod 도 접속하지 않은 채 Ready 가 된다
    cluster.finishPodDeletion(podNameOf(42));
    await r.reconcileOnce();
    expect(cluster.get('Pod', podNameOf(42))).toBeDefined();
    setReady(cluster, clock.t);
    clock.t += 16 * MIN;
    cluster.calls.length = 0;
    await r.reconcileOnce();
    expect(cluster.calls.filter((c) => c.startsWith('delete'))).toEqual([]);
    await r.reportObserved();
    expect(lastReport(works)).toEqual([
      expect.objectContaining({
        connection: 'CONNECT_FAILED',
        message: expect.stringContaining('다시 띄운 뒤 15분 동안 Works 에 접속하지 않았습니다'),
      }),
    ]);
  });

  it('clusterCheckDoesNotWakeForConnectionLoss', async () => {
    // 감시는 조정 회차 박자로만 돈다 — 30초 다시 보기가 재시작을 깨우지 않는다
    const { cluster, clock, r } = setup({ lastSeenAt: STALE, readyMinAgo: 0, elapseMin: 0 });
    await r.reconcileOnce();
    clock.t += 31 * MIN;
    setReady(cluster, clock.t - 31 * MIN);
    expect(await r.clusterNeedsReconcile()).toBe(false);
    expect(cluster.calls.filter((c) => c.startsWith('delete'))).toEqual([]);
  });

  it('reconcilerResetsReachableSinceAfterDesiredFailure', async () => {
    // Review Focus 7 — Works 가 막혔다 돌아온 첫 회차에 한꺼번에 다시 띄우지 않는다
    const { cluster, works, clock, r } = setup({ readyMinAgo: 120, elapseMin: 60 });
    works.desired = desired([desiredAgent({ lastSeenAt: new Date(clock.t - 40 * MIN).toISOString() })]);
    vi.spyOn(works, 'getDesired').mockRejectedValueOnce(new Error('works down'));
    await expect(r.reconcileOnce()).rejects.toThrow('works down');
    await r.reconcileOnce();
    expect(cluster.calls.filter((c) => c.startsWith('delete'))).toEqual([]);
    clock.t += 29 * MIN;
    await r.reconcileOnce();
    expect(cluster.calls.filter((c) => c.startsWith('delete'))).toEqual([]);
    clock.t += 2 * MIN;
    await r.reconcileOnce();
    expect(cluster.calls.filter((c) => c.startsWith('delete'))).toEqual([`delete Pod/${podNameOf(42)}`]);
  });

  it('defaultFixtureConfigNeverWatches', async () => {
    const { cluster, works, r } = setup({ lastSeenAt: STALE, readyMinAgo: 31, cfg: runnerConfig() });
    await r.reconcileOnce();
    expect(cluster.calls.filter((c) => c.startsWith('delete'))).toEqual([]);
    await r.reportObserved();
    expect(lastReport(works)![0]).not.toHaveProperty('connection');
  });

  it('neverRestartsWhenImageIsNotAllowed', async () => {
    // PR #3043 리뷰 후속 — 허용 밖 이미지로 도는 Pod 은 지우면 다시 만들지 못해 이미지 차단 실패가 매 회차 「오류」로 쌓인다 — 다시 띄우지 않는다
    const cfg = runnerConfig({ reconnectAfterMinutes: 30, connectFailAfterMinutes: 15, allowedImagePrefixes: ['elsewhere.example/'] });
    const { cluster, works, r } = setup({ lastSeenAt: STALE, readyMinAgo: 31, cfg });
    await r.reconcileOnce();
    expect(cluster.calls.filter((c) => c.startsWith('delete'))).toEqual([]);
    await r.reportObserved();
    expect(lastReport(works)![0]).not.toHaveProperty('connection');
    expect(lastReport(works)![0]).not.toHaveProperty('phase', 'FAILED');
  });

  it('neverRestartsWhenLastSeenAtIsNull', async () => {
    // WP-3034 리뷰 — 접속·활동 기록이 한 번도 없으면(null) 이벤트 연결이 없는 이미지와 고장 난 Pod 를 가를 수 없어 다시 띄우지 않는다
    const { cluster, works, r } = setup({ lastSeenAt: null, readyMinAgo: 31 });
    await r.reconcileOnce();
    expect(cluster.calls.filter((c) => c.startsWith('delete'))).toEqual([]);
    await r.reportObserved();
    expect(lastReport(works)![0]).not.toHaveProperty('connection');
  });

  it('neverWatchesWhenServerOmitsLastSeenAt', async () => {
    const { cluster, r } = setup({ readyMinAgo: 31 });
    await r.reconcileOnce();
    expect(cluster.calls.filter((c) => c.startsWith('delete'))).toEqual([]);
  });
});

/** 테스트에서 Pod 이름 — manifest 의 podName 과 같은 규칙(agent-<id>). */
function podNameOf(id: number) {
  return `agent-${id}`;
}
