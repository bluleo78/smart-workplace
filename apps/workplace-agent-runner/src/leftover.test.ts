// 떠난 AI 작업 폴더 정리(WP-2358)의 순수 함수 — 기록 ConfigMap·정리 Pod 모양, 클러스터 수집, 판정 표.
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { V1ConfigMap, V1Pod } from '@kubernetes/client-node';
import {
  ANN_LEFT_AT,
  ANN_MOVED_AT,
  LEFTOVER_LABEL,
  MOVED_LABEL,
  MOVED_SWEEP_LABEL,
  SWEEP_LABEL,
  SWEEP_RETRY_MS,
  SWEEP_SCRIPT,
  buildLeftoverConfigMap,
  buildMovedConfigMap,
  buildMovedSweepPod,
  buildSweepPod,
  collectLeftovers,
  leftoverName,
  movedName,
  movedSweepPodName,
  planLeftovers,
  planMovedNodes,
  workNodeById,
  sweepPodName,
  workNodeIds,
  type Leftover,
  type MovedRecord,
  type SweepPod,
} from './leftover.js';
import { collectActual, emptyActual, type ActualAgent } from './plan.js';
import { ANN_WORK_NODE, AGENT_LABEL, LOCATION_LABEL, MANAGED_BY_KEY, MANAGED_BY_VALUE } from './k8s/manifest.js';
import { runnerConfig } from './testing/fixtures.js';

const MANAGED = { [MANAGED_BY_KEY]: MANAGED_BY_VALUE, [LOCATION_LABEL]: '3' };
const LEFT_AT = new Date('2026-11-20T00:00:00Z');

describe('이름', () => {
  it('기록과 정리 Pod 이름이 AI id 로 정해진다', () => {
    expect(leftoverName(7)).toBe('agent-7-leftover');
    expect(sweepPodName(7)).toBe('agent-sweep-7');
  });
});

describe('buildLeftoverConfigMap', () => {
  it('라벨·어노테이션을 채우고 data 는 없다', () => {
    const cm = buildLeftoverConfigMap(7, 3, 'agents', 'node-a', LEFT_AT);
    expect(cm.metadata?.name).toBe('agent-7-leftover');
    expect(cm.metadata?.namespace).toBe('agents');
    expect(cm.metadata?.labels).toEqual({ ...MANAGED, [LEFTOVER_LABEL]: '7' });
    expect(cm.metadata?.annotations).toEqual({ [ANN_WORK_NODE]: 'node-a', [ANN_LEFT_AT]: '2026-11-20T00:00:00.000Z' });
    expect(cm.data).toBeUndefined();
  });

  it('collectActual 이 보는 genia.works/agent 라벨은 달지 않는다', () => {
    const cm = buildLeftoverConfigMap(7, 3, 'agents', 'node-a', LEFT_AT);
    expect(cm.metadata?.labels).not.toHaveProperty(AGENT_LABEL);
    expect(collectActual({ pods: [], pvcs: [], secrets: [], configMaps: [cm] })).toEqual([]);
  });
});

describe('buildSweepPod', () => {
  const cfg = runnerConfig({
    workHostPath: '/var/lib/genia-agents',
    workSweepImage: 'busybox:1.37',
    tolerations: [{ key: 'dedicated', operator: 'Exists' }],
    imagePullSecrets: ['regcred'],
  });

  it('노드에 고정되고 상위 폴더를 /base 로 꽂아 root 로 돈다', () => {
    const pod = buildSweepPod(7, 3, cfg, 'node-a');
    expect(pod.metadata?.name).toBe('agent-sweep-7');
    expect(pod.metadata?.namespace).toBe('agents');
    expect(pod.metadata?.labels).toEqual({ ...MANAGED, [SWEEP_LABEL]: '7' });
    expect(pod.spec?.nodeName).toBe('node-a');
    expect(pod.spec?.tolerations).toEqual(cfg.tolerations);
    expect(pod.spec?.imagePullSecrets).toEqual([{ name: 'regcred' }]);
    expect(pod.spec?.restartPolicy).toBe('Never');
    expect(pod.spec?.activeDeadlineSeconds).toBe(3600);
    expect(pod.spec?.terminationGracePeriodSeconds).toBe(5);
    expect(pod.spec?.volumes).toEqual([{ name: 'base', hostPath: { path: '/var/lib/genia-agents', type: 'Directory' } }]);
    const c = pod.spec?.containers[0];
    expect(c?.name).toBe('sweep');
    expect(c?.image).toBe('busybox:1.37');
    expect(c?.securityContext).toEqual({ runAsUser: 0 });
    expect(c?.resources).toEqual({ requests: { cpu: '50m', memory: '64Mi' } });
    expect(c?.volumeMounts).toEqual([{ name: 'base', mountPath: '/base' }]);
    // 위치 id 를 두 번째 인자로 넘긴다 — 폴더의 위치 표시와 견줘 다른 위치의 폴더를 지우지 않으려고
    expect(c?.command).toEqual(['sh', '-c', SWEEP_SCRIPT, 'sweep', '7', '3']);
  });

  it('genia.works/agent 라벨이 없어 collectActual 이 무시한다', () => {
    const pod = buildSweepPod(7, 3, cfg, 'node-a');
    expect(pod.metadata?.labels).not.toHaveProperty(AGENT_LABEL);
    expect(collectActual({ pods: [pod], pvcs: [], secrets: [], configMaps: [] })).toEqual([]);
  });

  it('톨러레이션·이미지 풀 시크릿이 없으면 칸을 두지 않는다', () => {
    const pod = buildSweepPod(7, 3, runnerConfig(), 'node-a');
    expect(pod.spec).not.toHaveProperty('tolerations');
    expect(pod.spec).not.toHaveProperty('imagePullSecrets');
  });

  it.each([0, -1, 1.5, Number.NaN])('양의 정수가 아닌 id(%s)는 던진다', (id) => {
    expect(() => buildSweepPod(id, 3, cfg, 'node-a')).toThrow();
  });

  it.each([0, -1, 1.5, Number.NaN])('양의 정수가 아닌 위치 id(%s)는 던진다', (locationId) => {
    expect(() => buildSweepPod(7, locationId, cfg, 'node-a')).toThrow();
  });
});

describe('SWEEP_SCRIPT (sh 로 실제 실행)', () => {
  const dirs: string[] = [];
  afterEach(() => {
    for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
  });

  /** 임시 /base 를 만들고 agent-<id> 폴더(파일 하나)를 둔다. marker 가 있으면 위치 표시 파일도 쓴다. */
  function setup(id: string, marker?: string) {
    const base = mkdtempSync(join(tmpdir(), 'sweep-'));
    dirs.push(base);
    const folder = join(base, `agent-${id}`);
    mkdirSync(folder);
    writeFileSync(join(folder, 'work.txt'), 'x'.repeat(8192));
    if (marker !== undefined) writeFileSync(join(folder, '.genia-location'), marker);
    return { base, folder, log: join(base, 'termination-log') };
  }

  /** 스크립트를 Pod 와 같은 인자(id, 위치 id)로 돌린다 — BASE·TERMINATION_LOG 만 임시 경로로 바꾼다. */
  function run(base: string, log: string, id: string, location: string) {
    const r = spawnSync('sh', ['-c', SWEEP_SCRIPT, 'sweep', id, location], {
      env: { ...process.env, BASE: base, TERMINATION_LOG: log },
      encoding: 'utf8',
    });
    return { status: r.status, message: existsSync(log) ? readFileSync(log, 'utf8') : undefined };
  }

  it('폴더를 지우고 지운 용량(KiB)을 종료 메시지에 쓴다', () => {
    const { base, folder, log } = setup('7');
    const r = run(base, log, '7', '3');
    expect(r.status).toBe(0);
    expect(r.message).toMatch(/^[1-9][0-9]*$/);
    expect(existsSync(folder)).toBe(false);
  });

  it('위치 표시가 같으면 지운다', () => {
    const { base, folder, log } = setup('7', '3\n');
    const r = run(base, log, '7', '3');
    expect(r.status).toBe(0);
    expect(r.message).toMatch(/^[0-9]+$/);
    expect(existsSync(folder)).toBe(false);
  });

  it('위치 표시가 다르면 지우지 않고 skip 을 남긴다(다른 위치의 살아 있는 폴더)', () => {
    const { base, folder, log } = setup('7', '4');
    const r = run(base, log, '7', '3');
    expect(r.status).toBe(0);
    expect(r.message).toBe('skip');
    expect(existsSync(join(folder, 'work.txt'))).toBe(true);
  });

  it('위치 표시가 비어 있어도 같다고 볼 수 없어 지우지 않는다', () => {
    const { base, folder, log } = setup('7', '');
    expect(run(base, log, '7', '3').message).toBe('skip');
    expect(existsSync(folder)).toBe(true);
  });

  it('폴더가 이미 없으면 0 을 남기고 성공한다(다시 돌려도 안전)', () => {
    const base = mkdtempSync(join(tmpdir(), 'sweep-'));
    dirs.push(base);
    const log = join(base, 'termination-log');
    const r = run(base, log, '7', '3');
    expect(r.status).toBe(0);
    expect(r.message).toBe('0');
  });

  it.each([
    ['7;rm', '3'],
    ['', '3'],
    ['a7', '3'],
    ['../7', '3'],
    ['7', ''],
    ['7', '3x'],
  ])('숫자가 아닌 인자(%j, %j)는 exit 2 로 거절하고 아무것도 지우지 않는다', (id, location) => {
    const { base, folder, log } = setup('7');
    const r = run(base, log, id, location);
    expect(r.status).toBe(2);
    expect(existsSync(folder)).toBe(true);
  });
});

function cm(labels: Record<string, string>, annotations: Record<string, string>): V1ConfigMap {
  return { metadata: { name: 'x', labels, annotations } };
}
const goodAnn = { [ANN_WORK_NODE]: 'node-a', [ANN_LEFT_AT]: LEFT_AT.toISOString() };

function sweepPod(
  id: string,
  status: V1Pod['status'],
  extra: { deleting?: boolean } = {},
): V1Pod {
  return {
    metadata: {
      name: 'p',
      labels: { ...MANAGED, [SWEEP_LABEL]: id },
      ...(extra.deleting ? { deletionTimestamp: new Date('2026-12-01T00:00:00Z') } : {}),
    },
    status,
  };
}
const term = (message: string | undefined, finishedAt = '2026-12-01T00:00:00Z') => ({
  containerStatuses: [
    { name: 'sweep', image: 'i', imageID: 'i', ready: false, restartCount: 0, state: { terminated: { exitCode: 0, message, finishedAt: new Date(finishedAt) } } },
  ],
});

describe('collectLeftovers', () => {
  it('올바른 기록만 모으고 라벨·어노테이션이 어긋난 것은 건너뛴다', () => {
    const { leftovers } = collectLeftovers({
      pods: [],
      pvcs: [],
      secrets: [],
      configMaps: [
        cm({ ...MANAGED, [LEFTOVER_LABEL]: '7' }, goodAnn),
        cm({ ...MANAGED, [LEFTOVER_LABEL]: '5' }, { ...goodAnn, [ANN_WORK_NODE]: 'node-b' }),
        cm({ ...MANAGED, [LEFTOVER_LABEL]: 'abc' }, goodAnn),
        cm({ ...MANAGED, [LEFTOVER_LABEL]: '8' }, { ...goodAnn, [ANN_WORK_NODE]: '' }),
        cm({ ...MANAGED, [LEFTOVER_LABEL]: '9' }, { ...goodAnn, [ANN_LEFT_AT]: 'not-a-date' }),
        cm({ ...MANAGED, [LEFTOVER_LABEL]: '10' }, { [ANN_WORK_NODE]: 'node-a' }),
        // 라벨 자체가 없는 ConfigMap(일반 AI ConfigMap 등)
        cm({ ...MANAGED, [AGENT_LABEL]: '11' }, goodAnn),
        // runner 라벨이 없는 남의 것
        cm({ [LEFTOVER_LABEL]: '12' }, goodAnn),
      ],
    });
    expect(leftovers).toEqual<Leftover[]>([
      { agentUserId: 7, node: 'node-a', leftAt: LEFT_AT },
      { agentUserId: 5, node: 'node-b', leftAt: LEFT_AT },
    ]);
  });

  it('collectLeftovers 는 정리 Pod 의 resourceVersion 을 읽는다', () => {
    const withRv = sweepPod('1', { phase: 'Running' });
    withRv.metadata = { ...withRv.metadata, resourceVersion: '12' };
    const { sweeps } = collectLeftovers({ pods: [withRv, sweepPod('2', { phase: 'Running' })], pvcs: [], secrets: [], configMaps: [] });
    expect(sweeps.get(1)?.resourceVersion).toBe('12');
    // 없으면 필드를 두지 않는다
    expect(sweeps.get(2)).not.toHaveProperty('resourceVersion');
  });

  it('정리 Pod 의 세 상태·지운 용량·끝난 시각을 읽는다', () => {
    const { sweeps } = collectLeftovers({
      pods: [
        sweepPod('1', { phase: 'Pending' }),
        sweepPod('2', { phase: 'Running' }),
        sweepPod('3', { phase: 'Succeeded', ...term('2048') }),
        sweepPod('4', { phase: 'Failed', ...term('boom', '2026-12-02T00:00:00Z') }),
        sweepPod('5', { phase: 'Succeeded', ...term('') }),
        sweepPod('6', { phase: 'Succeeded' }, { deleting: true }),
        // 라벨이 어긋난 것
        sweepPod('x', { phase: 'Running' }),
        { metadata: { name: 'q', labels: { [SWEEP_LABEL]: '9' } }, status: { phase: 'Running' } },
        { metadata: { name: 'agent-9', labels: { ...MANAGED, [AGENT_LABEL]: '9' } }, status: { phase: 'Running' } },
      ],
      pvcs: [],
      secrets: [],
      configMaps: [],
    });
    expect([...sweeps.keys()].sort((a, b) => a - b)).toEqual([1, 2, 3, 4, 5, 6]);
    // Pending(아직 시작 전)은 running 과 따로 둔다 — 돌고 있는 Pod 만 짧은 재시도 힌트를 받는다
    expect(sweeps.get(1)).toEqual({ agentUserId: 1, phase: 'pending', deleting: false });
    expect(sweeps.get(2)?.phase).toBe('running');
    expect(sweeps.get(3)).toEqual({
      agentUserId: 3,
      phase: 'succeeded',
      deleting: false,
      freedKib: 2048,
      finishedAt: new Date('2026-12-01T00:00:00Z'),
    });
    // 숫자 아닌 message 는 freedKib 를 비운다
    expect(sweeps.get(4)).toMatchObject({ phase: 'failed', finishedAt: new Date('2026-12-02T00:00:00Z') });
    expect(sweeps.get(4)?.freedKib).toBeUndefined();
    expect(sweeps.get(5)?.freedKib).toBeUndefined();
    expect(sweeps.get(6)?.deleting).toBe(true);
  });

  // kubelet 이 컨테이너를 돌리지 않고 Pod 를 실패시키면(축출·승인 거절) terminated.finishedAt 이 없다 — 그래도 재시도 시계가 돌아야 한다
  it('종료 시각이 없는 Failed Pod 는 조건·startTime·creationTimestamp 로 끝난 시각을 대신한다', () => {
    const failed = (status: V1Pod['status'], creationTimestamp?: Date): V1Pod => ({
      metadata: { name: 'p', labels: { ...MANAGED, [SWEEP_LABEL]: '1' }, ...(creationTimestamp ? { creationTimestamp } : {}) },
      status: { phase: 'Failed', ...status },
    });
    const finishedAt = (p: V1Pod) => collectLeftovers({ pods: [p], pvcs: [], secrets: [], configMaps: [] }).sweeps.get(1)?.finishedAt;
    const t = (s: string) => new Date(s);
    // 조건의 lastTransitionTime 중 가장 늦은 것
    expect(
      finishedAt(
        failed({
          startTime: t('2026-12-01T00:00:00Z'),
          conditions: [
            { type: 'Ready', status: 'False', lastTransitionTime: t('2026-12-01T00:05:00Z') },
            { type: 'DisruptionTarget', status: 'True', lastTransitionTime: t('2026-12-01T00:09:00Z') },
          ],
        }),
      ),
    ).toEqual(t('2026-12-01T00:09:00Z'));
    // 조건이 없으면 startTime, 그것도 없으면 creationTimestamp
    expect(finishedAt(failed({ startTime: t('2026-12-01T00:01:00Z') }, t('2026-12-01T00:00:00Z')))).toEqual(t('2026-12-01T00:01:00Z'));
    expect(finishedAt(failed(undefined, t('2026-12-01T00:00:00Z')))).toEqual(t('2026-12-01T00:00:00Z'));
    // 아무 시각도 없으면 비워 둔다(판정이 오래된 것으로 본다)
    expect(finishedAt(failed(undefined))).toBeUndefined();
    // 컨테이너 종료 시각이 있으면 그것이 먼저
    expect(
      finishedAt(failed({ ...term('boom', '2026-12-02T00:00:00Z'), startTime: t('2026-12-01T00:00:00Z') }, t('2026-12-01T00:00:00Z'))),
    ).toEqual(t('2026-12-02T00:00:00Z'));
  });

  it('종료 시각 없이 실패한 Pod 는 생성·시작 10분 뒤에 재시도하고 그 전엔 기다린다', () => {
    const now = new Date('2026-12-04T00:00:00Z');
    const ago = (ms: number) => new Date(now.getTime() - ms);
    const run = (res: V1Pod) => {
      const { leftovers, sweeps } = collectLeftovers({
        pods: [res],
        pvcs: [],
        secrets: [],
        configMaps: [cm({ ...MANAGED, [LEFTOVER_LABEL]: '1' }, goodAnn)],
      });
      return planLeftovers({ leftovers, sweeps, desiredIds: new Set(), actualIds: new Set(), workNodeIds: new Set(), now, graceMs: 0 })[0]?.kind;
    };
    const failed = (extra: Partial<V1Pod['status']> & { created?: Date }): V1Pod => ({
      metadata: { name: 'p', labels: { ...MANAGED, [SWEEP_LABEL]: '1' }, ...(extra.created ? { creationTimestamp: extra.created } : {}) },
      status: { phase: 'Failed', ...(extra.startTime ? { startTime: extra.startTime } : {}) },
    });
    // (a) 10분 이상 지남 → retry
    expect(run(failed({ created: ago(SWEEP_RETRY_MS) }))).toBe('retry');
    expect(run(failed({ startTime: ago(SWEEP_RETRY_MS + 1000) }))).toBe('retry');
    // (b) 10분 미만 → wait — 판정 때마다 「지금」으로 밀리지 않고 고정된 시각 기준으로 흐른다
    expect(run(failed({ created: ago(SWEEP_RETRY_MS - 1) }))).toBe('wait');
    expect(run(failed({ startTime: ago(60_000) }))).toBe('wait');
  });
});

describe('planLeftovers', () => {
  const DAY = 86_400_000;
  const graceMs = 7 * DAY;
  const now = new Date('2026-12-04T00:00:00Z');
  const old = new Date(now.getTime() - 8 * DAY);
  const recent = new Date(now.getTime() - 1 * DAY);
  const left = (id: number, leftAt: Date, node = 'node-a'): Leftover => ({ agentUserId: id, node, leftAt });
  const sweep = (id: number, s: Partial<SweepPod> & Pick<SweepPod, 'phase'>): [number, SweepPod] => [
    id,
    { agentUserId: id, deleting: false, ...s },
  ];
  const plan = (
    leftovers: Leftover[],
    sweeps: [number, SweepPod][] = [],
    desired: number[] = [],
    actual: number[] = [],
    workNodes: number[] = [],
  ) =>
    planLeftovers({
      leftovers,
      sweeps: new Map(sweeps),
      desiredIds: new Set(desired),
      actualIds: new Set(actual),
      workNodeIds: new Set(workNodes),
      now,
      graceMs,
    });

  it('desired 에 돌아온 AI 는 기록을 취소한다(다른 조건보다 먼저)', () => {
    expect(plan([left(1, old)], [sweep(1, { phase: 'failed' })], [1], [1])).toEqual([{ kind: 'cancel', agentUserId: 1, keepRecord: true }]);
  });

  it('정리 Pod 가 이미 성공했으면(폴더를 지웠거나 skip) 돌아온 AI 에 잇지 않으므로 keepRecord 없이 취소한다(WP-3002)', () => {
    expect(plan([left(1, old)], [sweep(1, { phase: 'succeeded' })], [1], [])).toEqual([{ kind: 'cancel', agentUserId: 1 }]);
    expect(plan([left(1, old)], [sweep(1, { phase: 'succeeded', skipped: true })], [1], [])).toEqual([{ kind: 'cancel', agentUserId: 1 }]);
  });

  it('돌아온 AI 의 Secret 에 노드가 아직 없으면 기록을 남기는 취소, 있으면 지우는 취소', () => {
    expect(plan([left(1, old)], [], [1], [])).toEqual([{ kind: 'cancel', agentUserId: 1, keepRecord: true }]);
    expect(plan([left(1, old)], [], [1], [1], [1])).toEqual([{ kind: 'cancel', agentUserId: 1 }]);
    // Running 정리 Pod 를 기다리는 판정은 그대로
    expect(plan([left(1, old)], [sweep(1, { phase: 'running' })], [1], [], [])[0]).toMatchObject({ kind: 'wait' });
  });

  it('workNodeIds 는 지워지는 중이 아닌 Secret 에 work-node 가 있는 AI 만 고른다', () => {
    const a = (id: number, o: Partial<ActualAgent>): ActualAgent => ({ ...emptyActual(id), ...o });
    expect(
      workNodeIds([
        a(1, { secret: true, workNode: 'n1' }),
        a(2, { secret: true }),
        a(3, { secret: true, secretDeleting: true, workNode: 'n3' }),
      ]),
    ).toEqual(new Set([1]));
  });

  it('정리 Pod 가 Running 일 때 돌아온 AI 는 끊지 않고 끝나기를 기다린다', () => {
    const [a] = plan([left(1, old)], [sweep(1, { phase: 'running' })], [1], []);
    expect(a).toMatchObject({ kind: 'wait', agentUserId: 1 });
    // 지우는 중이거나 시작 전이면 취소한다
    expect(plan([left(1, old)], [sweep(1, { phase: 'running', deleting: true })], [1], [])).toEqual([{ kind: 'cancel', agentUserId: 1, keepRecord: true }]);
    expect(plan([left(1, old)], [sweep(1, { phase: 'pending' })], [1], [])).toEqual([{ kind: 'cancel', agentUserId: 1, keepRecord: true }]);
  });

  it('runner 리소스가 남아 있으면 기다린다', () => {
    const [a] = plan([left(1, old)], [], [], [1]);
    expect(a).toMatchObject({ kind: 'wait', agentUserId: 1 });
  });

  it('정리 Pod 가 끝났으면 finish 에 지운 용량을 싣는다', () => {
    expect(plan([left(1, old)], [sweep(1, { phase: 'succeeded', freedKib: 5 })])).toEqual([
      { kind: 'finish', agentUserId: 1, node: 'node-a', freedKib: 5 },
    ]);
    expect(plan([left(1, old)], [sweep(1, { phase: 'succeeded' })])).toEqual([
      { kind: 'finish', agentUserId: 1, node: 'node-a', freedKib: undefined },
    ]);
  });

  it('종료 메시지가 skip 이면 지우지 않고 끝낸 것으로 읽어 finish 에 skipped 를 싣는다', () => {
    const { sweeps } = collectLeftovers({
      pods: [sweepPod('1', { phase: 'Succeeded', ...term('skip') })],
      pvcs: [],
      secrets: [],
      configMaps: [],
    });
    expect(sweeps.get(1)).toMatchObject({ phase: 'succeeded', skipped: true });
    expect(sweeps.get(1)?.freedKib).toBeUndefined();
    expect(plan([left(1, old)], [sweep(1, { phase: 'succeeded', skipped: true })])).toEqual([
      { kind: 'finish', agentUserId: 1, node: 'node-a', freedKib: undefined, skipped: true },
    ]);
  });

  it('정리 Pod 가 실패하면 재시도 간격이 지난 뒤에만 retry', () => {
    const fin = (ms: number) => new Date(now.getTime() - ms);
    expect(plan([left(1, old)], [sweep(1, { phase: 'failed', finishedAt: fin(SWEEP_RETRY_MS) })])[0]?.kind).toBe('retry');
    expect(plan([left(1, old)], [sweep(1, { phase: 'failed', finishedAt: fin(SWEEP_RETRY_MS - 1) })])[0]?.kind).toBe('wait');
    // 끝난 시각을 끝내 모르면 오래된 것으로 본다 — 영영 재시도하지 않는 일이 없게(collectLeftovers 가 대체 시각을 채워 드문 경우)
    expect(plan([left(1, old)], [sweep(1, { phase: 'failed' })])[0]?.kind).toBe('retry');
  });

  it('정리 Pod 가 도는 중이거나 지우는 중이면 기다린다', () => {
    expect(plan([left(1, old)], [sweep(1, { phase: 'running' })])[0]?.kind).toBe('wait');
    expect(plan([left(1, old)], [sweep(1, { phase: 'succeeded', deleting: true })])[0]?.kind).toBe('wait');
    expect(plan([left(1, old)], [sweep(1, { phase: 'failed', deleting: true, finishedAt: old })])[0]?.kind).toBe('wait');
  });

  it('정리 Pod 가 없으면 유예가 지난 뒤에만 sweep', () => {
    expect(plan([left(1, old)])).toEqual([{ kind: 'sweep', agentUserId: 1, node: 'node-a' }]);
    expect(plan([left(1, recent)])[0]?.kind).toBe('wait');
    // 정확히 유예 기간이면 지난 것으로 본다
    expect(plan([left(1, new Date(now.getTime() - graceMs))])[0]?.kind).toBe('sweep');
  });

  it('결과는 agentUserId 오름차순', () => {
    const out = plan([left(9, old), left(2, old), left(5, recent)]);
    expect(out.map((a) => [a.agentUserId, a.kind])).toEqual([
      [2, 'sweep'],
      [5, 'wait'],
      [9, 'sweep'],
    ]);
  });
});

describe('옮긴 노드 — 이름·모양', () => {
  const cfg = runnerConfig({ workHostPath: '/var/lib/genia-agents', workSweepImage: 'busybox:1.37' });

  it('이름에 노드 해시 8자가 들어가고 노드가 다르면 해시도 다르다', () => {
    expect(movedName(42, 'n1')).toMatch(/^agent-42-moved-[0-9a-f]{8}$/);
    const hash = movedName(42, 'n1').slice('agent-42-moved-'.length);
    expect(movedSweepPodName(42, 'n1')).toBe(`agent-sweep-42-${hash}`);
    expect(movedName(42, 'n2')).not.toBe(movedName(42, 'n1'));
  });

  it('buildMovedConfigMap 은 moved 라벨만 달고 노드·옮긴 시각을 어노테이션에 둔다', () => {
    const c = buildMovedConfigMap(42, 1, 'agents', 'n1', LEFT_AT);
    expect(c.metadata?.name).toBe(movedName(42, 'n1'));
    expect(c.metadata?.labels).toEqual({ [MANAGED_BY_KEY]: MANAGED_BY_VALUE, [LOCATION_LABEL]: '1', [MOVED_LABEL]: '42' });
    expect(c.metadata?.labels).not.toHaveProperty(LEFTOVER_LABEL);
    expect(c.metadata?.labels).not.toHaveProperty(AGENT_LABEL);
    expect(c.metadata?.annotations).toEqual({ [ANN_WORK_NODE]: 'n1', [ANN_MOVED_AT]: '2026-11-20T00:00:00.000Z' });
  });

  it('buildMovedSweepPod 는 떠난 정리 Pod 와 spec 이 같고 이름·라벨만 다르다', () => {
    const pod = buildMovedSweepPod(42, 1, cfg, 'n1');
    expect(pod.spec).toEqual(buildSweepPod(42, 1, cfg, 'n1').spec);
    expect(pod.metadata?.name).toBe(movedSweepPodName(42, 'n1'));
    expect(pod.metadata?.labels).toEqual({ [MANAGED_BY_KEY]: MANAGED_BY_VALUE, [LOCATION_LABEL]: '1', [MOVED_SWEEP_LABEL]: '42' });
    expect(pod.metadata?.labels).not.toHaveProperty(SWEEP_LABEL);
  });
});

describe('옮긴 노드 — collectLeftovers', () => {
  const movedCm = (name: string, node: string | undefined, at: string | undefined, id = '42'): V1ConfigMap => ({
    metadata: {
      name,
      labels: { ...MANAGED, [MOVED_LABEL]: id },
      annotations: { ...(node ? { [ANN_WORK_NODE]: node } : {}), ...(at ? { [ANN_MOVED_AT]: at } : {}) },
    },
  });

  it('올바른 기록만 moved 로 모으고 노드 없음·시각 불량·해시 불일치는 건너뛴다', () => {
    const at = '2026-12-01T00:00:00Z';
    const out = collectLeftovers({
      pods: [],
      pvcs: [],
      secrets: [],
      configMaps: [
        movedCm(movedName(42, 'n1'), 'n1', at),
        movedCm(movedName(42, 'n2'), undefined, at),
        movedCm(movedName(42, 'n3'), 'n3', 'nope'),
        movedCm(movedName(42, 'other'), 'n4', at),
      ],
    });
    expect(out.moved).toEqual([{ agentUserId: 42, node: 'n1', movedAt: new Date(at), name: movedName(42, 'n1'), podName: movedSweepPodName(42, 'n1') }]);
    expect(out.leftovers).toEqual([]);
  });

  it('moved-sweep Pod 는 Pod 이름 키의 movedSweeps 로, 떠난 sweep Pod 는 sweeps 로 갈라 모은다', () => {
    const moved: V1Pod = { metadata: { name: movedSweepPodName(42, 'n1'), labels: { ...MANAGED, [MOVED_SWEEP_LABEL]: '42' } }, status: { phase: 'Running' } };
    const left = sweepPod('42', { phase: 'Running' });
    const out = collectLeftovers({ pods: [moved, left], pvcs: [], secrets: [], configMaps: [] });
    expect([...out.movedSweeps.keys()]).toEqual([movedSweepPodName(42, 'n1')]);
    expect(out.movedSweeps.get(movedSweepPodName(42, 'n1'))?.phase).toBe('running');
    expect([...out.sweeps.keys()]).toEqual([42]);
  });
});

describe('planMovedNodes', () => {
  const DAY = 86_400_000;
  const graceMs = 7 * DAY;
  const now = new Date('2026-12-04T00:00:00Z');
  const old = new Date(now.getTime() - 8 * DAY);
  const recent = new Date(now.getTime() - 1 * DAY);
  const rec = (id: number, node: string, movedAt: Date): MovedRecord => ({ agentUserId: id, node, movedAt, name: movedName(id, node), podName: movedSweepPodName(id, node) });
  const sw = (id: number, node: string, s: Partial<SweepPod> & Pick<SweepPod, 'phase'>): [string, SweepPod] => [
    movedSweepPodName(id, node),
    { agentUserId: id, deleting: false, ...s },
  ];
  const plan = (moved: MovedRecord[], o: { sweeps?: [string, SweepPod][]; nodes?: [number, string][]; desired?: number[] } = {}) =>
    planMovedNodes({
      moved,
      movedSweeps: new Map(o.sweeps ?? []),
      workNodeById: new Map(o.nodes ?? []),
      desiredIds: new Set(o.desired ?? []),
      now,
      graceMs,
    });
  const kinds = (a: ReturnType<typeof plan>) => a.map((x) => x.kind);

  it('work-node 가 기록 노드와 같으면 cancel(desired 여부 무관), 정리 Pod 가 Running 이면 wait', () => {
    const r = rec(1, 'n1', old);
    expect(kinds(plan([r], { nodes: [[1, 'n1']] }))).toEqual(['cancel']);
    expect(kinds(plan([r], { nodes: [[1, 'n1']], desired: [1] }))).toEqual(['cancel']);
    expect(kinds(plan([r], { nodes: [[1, 'n1']], sweeps: [sw(1, 'n1', { phase: 'running' })] }))).toEqual(['wait']);
    for (const phase of ['pending', 'failed', 'succeeded'] as const) {
      expect(kinds(plan([r], { nodes: [[1, 'n1']], sweeps: [sw(1, 'n1', { phase })] }))).toEqual(['cancel']);
    }
    // 지우는 중인 Running 은 끊을 것이 없다
    expect(kinds(plan([r], { nodes: [[1, 'n1']], sweeps: [sw(1, 'n1', { phase: 'running', deleting: true })] }))).toEqual(['cancel']);
  });

  it('desired 인데 work-node 가 없으면 유예가 지나도 wait, desired 에서 빠졌으면 유예 뒤 sweep', () => {
    const r = rec(1, 'n1', old);
    expect(kinds(plan([r], { desired: [1] }))).toEqual(['wait']);
    expect(plan([r])[0]).toMatchObject({ kind: 'sweep', record: r });
    expect(kinds(plan([rec(1, 'n1', recent)]))).toEqual(['wait']);
  });

  it('desired 인데 work-node 가 없으면 정리 Pod Running 은 wait(끊지 않음), Pending 은 stop, 없음·지우는 중·끝남은 wait', () => {
    const r = rec(1, 'n1', old);
    const o = (s: [string, SweepPod]) => ({ desired: [1], sweeps: [s] });
    expect(plan([r], o(sw(1, 'n1', { phase: 'running' })))[0]).toMatchObject({ kind: 'wait', record: r });
    expect(plan([r], o(sw(1, 'n1', { phase: 'pending' })))[0]).toMatchObject({ kind: 'stop', record: r });
    expect(kinds(plan([r], { desired: [1] }))).toEqual(['wait']);
    expect(kinds(plan([r], o(sw(1, 'n1', { phase: 'pending', deleting: true }))))).toEqual(['wait']);
    expect(kinds(plan([r], o(sw(1, 'n1', { phase: 'running', deleting: true }))))).toEqual(['wait']);
    expect(kinds(plan([r], o(sw(1, 'n1', { phase: 'succeeded' }))))).toEqual(['wait']);
    expect(kinds(plan([r], o(sw(1, 'n1', { phase: 'failed' }))))).toEqual(['wait']);
  });

  it('work-node 가 다른 노드면 유예 전 wait, 지나면 sweep', () => {
    expect(kinds(plan([rec(1, 'n1', recent)], { nodes: [[1, 'n2']], desired: [1] }))).toEqual(['wait']);
    expect(kinds(plan([rec(1, 'n1', old)], { nodes: [[1, 'n2']], desired: [1] }))).toEqual(['sweep']);
  });

  it('정리 Pod 상태별 — 지우는 중 wait, Succeeded finish, Failed 는 간격 뒤 retry, 도는 중 wait', () => {
    const r = rec(1, 'n1', old);
    const o = (s: [string, SweepPod]) => ({ nodes: [[1, 'n2']] as [number, string][], sweeps: [s] });
    expect(kinds(plan([r], o(sw(1, 'n1', { phase: 'succeeded', deleting: true }))))).toEqual(['wait']);
    expect(plan([r], o(sw(1, 'n1', { phase: 'succeeded', freedKib: 12 })))[0]).toMatchObject({ kind: 'finish', freedKib: 12 });
    expect(plan([r], o(sw(1, 'n1', { phase: 'succeeded', skipped: true })))[0]).toMatchObject({ kind: 'finish', skipped: true });
    const fin = (ms: number) => new Date(now.getTime() - ms);
    expect(kinds(plan([r], o(sw(1, 'n1', { phase: 'failed', finishedAt: fin(SWEEP_RETRY_MS - 1) }))))).toEqual(['wait']);
    expect(kinds(plan([r], o(sw(1, 'n1', { phase: 'failed', finishedAt: fin(SWEEP_RETRY_MS) }))))).toEqual(['retry']);
    expect(kinds(plan([r], o(sw(1, 'n1', { phase: 'running' }))))).toEqual(['wait']);
    expect(kinds(plan([r], o(sw(1, 'n1', { phase: 'pending' }))))).toEqual(['wait']);
  });

  it('다른 노드 기록의 정리 Pod 는 섞이지 않는다', () => {
    const out = plan([rec(1, 'n1', old)], { nodes: [[1, 'n2']], sweeps: [sw(1, 'n3', { phase: 'succeeded' })] });
    expect(kinds(out)).toEqual(['sweep']);
  });

  it('결과는 기록 이름 오름차순', () => {
    const rs = [rec(9, 'a', old), rec(2, 'b', old), rec(5, 'c', recent)];
    const out = plan(rs);
    expect(out.map((a) => a.record.name)).toEqual(rs.map((r) => r.name).sort());
  });
});

describe('workNodeById', () => {
  it('지워지는 중인 Secret·workNode 없음은 뺀다', () => {
    const a = (agentUserId: number, o: Partial<ActualAgent>): ActualAgent => ({ ...emptyActual(agentUserId), ...o });
    const out = workNodeById([
      a(1, { secret: true, workNode: 'n1' }),
      a(2, { secret: true, secretDeleting: true, workNode: 'n2' }),
      a(3, { secret: true }),
      a(4, { workNode: 'n4' }),
    ]);
    expect([...out]).toEqual([[1, 'n1']]);
  });
});
