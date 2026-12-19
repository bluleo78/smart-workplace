// 모델 목록 받기(WP-3014) — 일회성 Pod·Secret 의 모양, 종료 메시지 해석, 조정 흐름.
import { describe, expect, it, vi } from 'vitest';
import type { V1Pod, V1Secret } from '@kubernetes/client-node';
import {
  PROBE_LABEL,
  buildProbePod,
  buildProbeSecret,
  parseProbeMessage,
  probeName,
  reconcileModelProbes,
} from './model-probe.js';
import { collectActual, ownedByLocation } from './plan.js';
import { AGENT_LABEL, LOCATION_LABEL, MANAGED_BY_KEY, MANAGED_BY_VALUE } from './k8s/manifest.js';
import { ClusterError } from './k8s/cluster.js';
import { WorksHttpError, type RunnerDesired, type RunnerModelProbe } from './works/client.js';
import { FakeCluster, FakeWorks } from './testing/fakes.js';
import { ctx, runnerConfig } from './testing/fixtures.js';

const IMAGE = 'docker.io/iacloudops/genia-works-agent-antigravity:1.2.3';
const probe: RunnerModelProbe = { id: 17, provider: 'gemini', image: IMAGE };
const PAYLOAD = '{"token":"probe-secret-17"}';
const NOW = new Date('2026-12-18T01:00:00Z');
const MODELS_MSG = '{"models":[{"id":"gemini-4-neon-high","label":"Gemini 4 Neon (High)","efforts":["LOW","HIGH"]}]}';

const cfg = runnerConfig({
  allowedImagePrefixes: ['docker.io/iacloudops/genia-works-agent-'],
  tolerations: [{ key: 'dedicated', operator: 'Exists' }],
  imagePullSecrets: ['regcred'],
  nodeSelector: { pool: 'agents' },
});

const logger = () => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn() });

function desiredWith(modelProbes?: RunnerModelProbe[]): RunnerDesired {
  const d: RunnerDesired = { ...ctx, locationName: 'k8s', generatedAt: '2026-12-18T01:00:00Z', pollIntervalSeconds: 300, agents: [] };
  if (modelProbes) d.modelProbes = modelProbes;
  return d;
}

/** 클러스터에 받기 Pod 를 시험 상태로 넣는다(status 를 덮어 쓴다). */
function seedProbe(cluster: FakeCluster, status: V1Pod['status'], extra: Partial<V1Pod['metadata']> = {}) {
  const pod = buildProbePod(probe, ctx.locationId, cfg);
  pod.status = status;
  pod.metadata = { ...pod.metadata, creationTimestamp: new Date('2026-12-18T00:59:30Z'), ...extra };
  cluster.seed(pod);
  cluster.seed(buildProbeSecret(probe, ctx.locationId, cfg, PAYLOAD));
}

const terminated = (message: string | undefined, phase: 'Succeeded' | 'Failed' = 'Succeeded'): V1Pod['status'] => ({
  phase,
  containerStatuses: [
    { name: 'probe', image: IMAGE, imageID: '', ready: false, restartCount: 0, state: { terminated: { exitCode: phase === 'Succeeded' ? 0 : 1, message } } },
  ],
});

async function run(cluster: FakeCluster, works: FakeWorks, log = logger()) {
  // reconciler 처럼 이 위치의 runner 리소스만 넘긴다(ownedByLocation)
  const resources = ownedByLocation(await cluster.listManaged(), ctx.locationId);
  const retry = await reconcileModelProbes({ cluster, works, desired: works.desired, resources, cfg, now: () => NOW, log });
  return { retry, log };
}

describe('이름·라벨', () => {
  it('Pod·Secret 이름이 받기 id 로 정해진다', () => {
    expect(probeName(17)).toBe('model-probe-17');
  });
});

describe('buildProbePod', () => {
  const pod = buildProbePod(probe, 3, cfg);

  it('일회성 Pod 모양 — 재시작 없음·240초 Pod 제한·로그인 정보 읽기 전용 마운트', () => {
    expect(pod.metadata?.name).toBe('model-probe-17');
    expect(pod.metadata?.namespace).toBe('agents');
    expect(pod.metadata?.labels).toEqual({ [MANAGED_BY_KEY]: MANAGED_BY_VALUE, [LOCATION_LABEL]: '3', [PROBE_LABEL]: '17' });
    expect(pod.spec?.restartPolicy).toBe('Never');
    expect(pod.spec?.activeDeadlineSeconds).toBe(240);
    expect(pod.spec?.terminationGracePeriodSeconds).toBe(5);
    expect(pod.spec?.securityContext).toEqual({ fsGroup: 1001 });
    expect(pod.spec?.tolerations).toEqual([{ key: 'dedicated', operator: 'Exists' }]);
    expect(pod.spec?.imagePullSecrets).toEqual([{ name: 'regcred' }]);
    expect(pod.spec?.automountServiceAccountToken).toBe(false);
    const c = pod.spec?.containers[0];
    expect(c?.name).toBe('probe');
    expect(c?.image).toBe(IMAGE);
    expect(c?.command).toEqual(['/opt/genia/bin/model-probe']);
    expect(c?.securityContext).toEqual({ runAsUser: 1001, runAsGroup: 1001, runAsNonRoot: true });
    expect(c?.volumeMounts).toEqual([{ name: 'login-info', mountPath: '/run/genia/login-info', subPath: 'login-info', readOnly: true }]);
    expect(pod.spec?.volumes).toEqual([{ name: 'login-info', secret: { secretName: 'model-probe-17' } }]);
  });

  it('원문은 Pod 어디에도 없다 — env 도 비어 있다', () => {
    const withSecret = JSON.stringify(buildProbePod(probe, 3, cfg));
    expect(withSecret).not.toContain('probe-secret');
    expect(pod.spec?.containers[0]?.env).toBeUndefined();
  });

  it('genia.works/agent 라벨은 달지 않는다 — collectActual 이 AI 리소스로 보지 않게', () => {
    expect(pod.metadata?.labels).not.toHaveProperty(AGENT_LABEL);
    expect(collectActual({ pods: [pod], pvcs: [], secrets: [], configMaps: [] })).toEqual([]);
  });

  it('추가 CA·hostAliases 가 없으면 싣지 않는다', () => {
    expect(pod.spec?.hostAliases).toBeUndefined();
    expect(pod.spec?.volumes?.map((v) => v.name)).toEqual(['login-info']);
  });

  it('추가 CA ConfigMap·hostAliases 는 AI Pod 와 같은 규칙으로 싣는다 — /run/genia/ca 에 ca.crt, hostAliases 그대로', () => {
    const hostAliases = [{ ip: '10.0.0.9', hostnames: ['oauth2.googleapis.com'] }];
    const withCa = buildProbePod(probe, 3, runnerConfig({ ...cfg, caConfigMap: 'site-ca', hostAliases }));
    expect(withCa.spec?.hostAliases).toEqual(hostAliases);
    expect(withCa.spec?.containers[0]?.volumeMounts).toContainEqual({ name: 'ca-bundle', mountPath: '/run/genia/ca', readOnly: true });
    expect(withCa.spec?.volumes).toContainEqual({ name: 'ca-bundle', configMap: { name: 'site-ca', items: [{ key: 'ca.crt', path: 'ca.crt' }] } });
  });

  it('id 가 양의 정수가 아니면 만들지 않는다', () => {
    expect(() => buildProbePod({ ...probe, id: 0 }, 3, cfg)).toThrow();
  });
});

describe('buildProbeSecret', () => {
  it('login-info 키에 원문을 base64 로 담고 agent 라벨은 없다', () => {
    const secret = buildProbeSecret(probe, 3, cfg, PAYLOAD);
    expect(secret.metadata?.name).toBe('model-probe-17');
    expect(secret.metadata?.labels).toEqual({ [MANAGED_BY_KEY]: MANAGED_BY_VALUE, [LOCATION_LABEL]: '3', [PROBE_LABEL]: '17' });
    expect(secret.metadata?.labels).not.toHaveProperty(AGENT_LABEL);
    expect(secret.data).toEqual({ 'login-info': Buffer.from(PAYLOAD).toString('base64') });
    expect(collectActual({ pods: [], pvcs: [], secrets: [secret], configMaps: [] })).toEqual([]);
  });
});

describe('parseProbeMessage', () => {
  it('모델 목록이면 ok', () => {
    expect(parseProbeMessage(MODELS_MSG)).toEqual({
      ok: true,
      models: [{ id: 'gemini-4-neon-high', label: 'Gemini 4 Neon (High)', efforts: ['LOW', 'HIGH'] }],
    });
  });

  it('label·efforts 는 선택 — label 이 없으면 id 로 채운다', () => {
    expect(parseProbeMessage('{"models":[{"id":"m1"}],"truncated":true}')).toEqual({ ok: true, models: [{ id: 'm1', label: 'm1' }] });
  });

  it('빈 목록·JSON 아님·메시지 없음·모양이 틀리면 parse', () => {
    expect(parseProbeMessage('{"models":[]}')).toEqual({ ok: false, reason: 'parse' });
    expect(parseProbeMessage('not json')).toEqual({ ok: false, reason: 'parse' });
    expect(parseProbeMessage(undefined)).toEqual({ ok: false, reason: 'parse' });
    expect(parseProbeMessage('{"models":[{"label":"x"}]}')).toEqual({ ok: false, reason: 'parse' });
    expect(parseProbeMessage('[1]')).toEqual({ ok: false, reason: 'parse' });
  });

  describe('usage', () => {
    const msg = (usage: unknown) => JSON.stringify({ models: [{ id: 'g' }], usage });
    const base = { ok: true, models: [{ id: 'g', label: 'g' }] };

    it('5시간·주간 사용량을 골라 싣는다', () => {
      const r = parseProbeMessage(
        msg({ fiveHour: { usedPercent: 75, resetsAt: '2026-12-19T23:00:00Z', secondaryUsedPercent: 10 }, weekly: { usedPercent: 5 } }),
      );
      expect(r).toEqual({
        ...base,
        usage: { fiveHour: { usedPercent: 75, resetsAt: '2026-12-19T23:00:00Z', secondaryUsedPercent: 10 }, weekly: { usedPercent: 5 } },
      });
    });

    it('모르는 키·잘못된 형식의 선택 필드는 뺀다', () => {
      const r = parseProbeMessage(
        msg({ fiveHour: { usedPercent: 1, resetsAt: 5, secondaryUsedPercent: 'x', secondaryResetsAt: 'not-a-date', extra: 1 }, other: { usedPercent: 3 } }),
      );
      expect(r).toEqual({ ...base, usage: { fiveHour: { usedPercent: 1 } } });
    });

    it.each([['문자열', '5'], ['음수', -1], ['100 초과', 100.5], ['없음', undefined]])('usedPercent 가 %s 이면 그 창을 빈 객체(버림 표시)로 보낸다', (_n, v) => {
      const r = parseProbeMessage(msg({ fiveHour: { usedPercent: v }, weekly: { usedPercent: 5 } }));
      expect(r).toEqual({ ...base, usage: { fiveHour: {}, weekly: { usedPercent: 5 } } });
    });

    it('객체가 아닌 창도 빈 객체로, 없거나 null 인 창은 싣지 않는다', () => {
      expect(parseProbeMessage(msg({ fiveHour: 'x', weekly: { usedPercent: 5 } }))).toEqual({ ...base, usage: { fiveHour: {}, weekly: { usedPercent: 5 } } });
      expect(parseProbeMessage(msg({ fiveHour: null, weekly: { usedPercent: 5 } }))).toEqual({ ...base, usage: { weekly: { usedPercent: 5 } } });
    });

    it('시각은 엄격한 UTC ISO(Z)만 싣는다', () => {
      const w = (resetsAt: string) => parseProbeMessage(msg({ fiveHour: { usedPercent: 1, resetsAt } }));
      expect(w('2026-12-19')).toEqual({ ...base, usage: { fiveHour: { usedPercent: 1 } } });
      expect(w('2026-12-19T10:00:00+09:00')).toEqual({ ...base, usage: { fiveHour: { usedPercent: 1 } } });
      expect(w('2026-12-19T10:00:00.5Z')).toEqual({
        ...base,
        usage: { fiveHour: { usedPercent: 1, resetsAt: '2026-12-19T10:00:00.5Z' } },
      });
    });

    it('남은 창이 없으면 usage 키가 없고 models 는 ok', () => {
      const r = parseProbeMessage(msg({ fiveHour: { usedPercent: '5' } }));
      expect(r).toEqual(base);
      expect('usage' in r).toBe(false);
    });

    it.each([['배열', []], ['null', null], ['문자열', 'x']])('usage 가 %s 이면 usage 없이 ok', (_n, v) => {
      const r = parseProbeMessage(msg(v));
      expect(r).toEqual(base);
      expect('usage' in r).toBe(false);
    });

    it('error 결과에는 usage 가 없다', () => {
      const r = parseProbeMessage('{"error":"sign_in","usage":{"fiveHour":{"usedPercent":5}}}');
      expect(r).toEqual({ ok: false, reason: 'sign_in' });
    });
  });

  it('error 코드는 그대로(64자까지)', () => {
    expect(parseProbeMessage('{"error":"sign_in"}')).toEqual({ ok: false, reason: 'sign_in' });
    expect(parseProbeMessage(JSON.stringify({ error: 'x'.repeat(100) }))).toEqual({ ok: false, reason: 'x'.repeat(64) });
    expect(parseProbeMessage('{"error":""}')).toEqual({ ok: false, reason: 'parse' });
  });
});

describe('reconcileModelProbes', () => {
  it('새 받기 — 원문을 받아 Secret 을 먼저, 이어 Pod 를 만든다', async () => {
    const cluster = new FakeCluster();
    const works = new FakeWorks(desiredWith([probe]));
    const { retry, log } = await run(cluster, works);
    expect(cluster.calls).toEqual(['apply Secret/model-probe-17', 'apply Pod/model-probe-17']);
    expect(works.getModelProbeSecret).toHaveBeenCalledWith(17, undefined);
    const secret = cluster.get<V1Secret>('Secret', 'model-probe-17');
    expect(Buffer.from(secret?.data?.['login-info'] ?? '', 'base64').toString()).toBe(PAYLOAD);
    expect(retry).toBe('wait');
    // 로그에 원문이 없다
    expect(JSON.stringify([log.info.mock.calls, log.warn.mock.calls, log.error.mock.calls])).not.toContain('probe-secret');
  });

  it('원문이 null(404)이면 건너뛴다', async () => {
    const cluster = new FakeCluster();
    const works = new FakeWorks(desiredWith([probe]));
    works.getModelProbeSecret.mockResolvedValue(null);
    await run(cluster, works);
    expect(cluster.calls).toEqual([]);
  });

  it('허용 밖 이미지면 만들지 않고 reason image 로 보고한다', async () => {
    const cluster = new FakeCluster();
    const works = new FakeWorks(desiredWith([{ ...probe, image: 'evil.example/agy:1' }]));
    await run(cluster, works);
    expect(cluster.calls).toEqual([]);
    expect(works.getModelProbeSecret).not.toHaveBeenCalled();
    expect(works.putModelProbeResult).toHaveBeenCalledWith(17, { ok: false, reason: 'image' }, undefined);
  });

  it('이미 Pod 가 도는 중이면 아무것도 만들지 않고 곧 다시 본다', async () => {
    const cluster = new FakeCluster();
    seedProbe(cluster, { phase: 'Running' });
    const works = new FakeWorks(desiredWith([probe]));
    const { retry } = await run(cluster, works);
    expect(cluster.calls).toEqual([]);
    expect(works.putModelProbeResult).not.toHaveBeenCalled();
    expect(retry).toBe('wait');
  });

  it('Succeeded → ok 결과를 올리고 Pod 와 Secret 을 지운다', async () => {
    const cluster = new FakeCluster();
    cluster.instantPodDelete = true;
    seedProbe(cluster, terminated(MODELS_MSG));
    const works = new FakeWorks(desiredWith([probe]));
    await run(cluster, works);
    expect(works.putModelProbeResult).toHaveBeenCalledWith(
      17,
      { ok: true, models: [{ id: 'gemini-4-neon-high', label: 'Gemini 4 Neon (High)', efforts: ['LOW', 'HIGH'] }] },
      undefined,
    );
    expect(cluster.calls).toEqual(['delete Pod/model-probe-17', 'delete Secret/model-probe-17']);
    expect(cluster.get('Pod', 'model-probe-17')).toBeUndefined();
    expect(cluster.get('Secret', 'model-probe-17')).toBeUndefined();
  });

  it('Succeeded + usage → usage 를 그대로 올리고 로그에는 사용률 값이 없다', async () => {
    const cluster = new FakeCluster();
    seedProbe(cluster, terminated('{"models":[{"id":"g"}],"usage":{"fiveHour":{"usedPercent":73.5},"weekly":{"usedPercent":41.25}}}'));
    const works = new FakeWorks(desiredWith([probe]));
    const { log } = await run(cluster, works);
    expect(works.putModelProbeResult).toHaveBeenCalledWith(
      17,
      { ok: true, models: [{ id: 'g', label: 'g' }], usage: { fiveHour: { usedPercent: 73.5 }, weekly: { usedPercent: 41.25 } } },
      undefined,
    );
    expect(log.info).toHaveBeenCalledWith('모델 목록 받기를 마쳤습니다', { probeId: 17, ok: true, models: 1, usage: true });
    const logged = JSON.stringify([log.info.mock.calls, log.warn.mock.calls, log.error.mock.calls]);
    expect(logged).not.toContain('73.5');
    expect(logged).not.toContain('41.25');
  });

  it('Succeeded 인데 메시지가 error 면 그 사유로 실패 보고', async () => {
    const cluster = new FakeCluster();
    seedProbe(cluster, terminated('{"error":"sign_in"}'));
    const works = new FakeWorks(desiredWith([probe]));
    await run(cluster, works);
    expect(works.putModelProbeResult).toHaveBeenCalledWith(17, { ok: false, reason: 'sign_in' }, undefined);
  });

  it('Failed + DeadlineExceeded → reason deadline', async () => {
    const cluster = new FakeCluster();
    seedProbe(cluster, { phase: 'Failed', reason: 'DeadlineExceeded' });
    const works = new FakeWorks(desiredWith([probe]));
    await run(cluster, works);
    expect(works.putModelProbeResult).toHaveBeenCalledWith(17, { ok: false, reason: 'deadline' }, undefined);
    expect(cluster.calls).toContain('delete Pod/model-probe-17');
  });

  it('Failed + 종료 메시지의 error → 그 사유, 메시지 없으면 failed', async () => {
    const withError = new FakeCluster();
    seedProbe(withError, terminated('{"error":"timeout"}', 'Failed'));
    const w1 = new FakeWorks(desiredWith([probe]));
    await run(withError, w1);
    expect(w1.putModelProbeResult).toHaveBeenCalledWith(17, { ok: false, reason: 'timeout' }, undefined);

    const bare = new FakeCluster();
    seedProbe(bare, terminated(undefined, 'Failed'));
    const w2 = new FakeWorks(desiredWith([probe]));
    await run(bare, w2);
    expect(w2.putModelProbeResult).toHaveBeenCalledWith(17, { ok: false, reason: 'failed' }, undefined);
  });

  it('이미지를 1분 넘게 못 받으면 reason image', async () => {
    const cluster = new FakeCluster();
    seedProbe(
      cluster,
      { phase: 'Pending', containerStatuses: [{ name: 'probe', image: IMAGE, imageID: '', ready: false, restartCount: 0, state: { waiting: { reason: 'ImagePullBackOff' } } }] },
      { creationTimestamp: new Date('2026-12-18T00:58:30Z') },
    );
    const works = new FakeWorks(desiredWith([probe]));
    await run(cluster, works);
    expect(works.putModelProbeResult).toHaveBeenCalledWith(17, { ok: false, reason: 'image' }, undefined);
  });

  it('ContainerCreating 으로 200초 받는 중이어도(받기 오류 없음) 실패로 보지 않는다', async () => {
    const cluster = new FakeCluster();
    seedProbe(
      cluster,
      { phase: 'Pending', containerStatuses: [{ name: 'probe', image: IMAGE, imageID: '', ready: false, restartCount: 0, state: { waiting: { reason: 'ContainerCreating' } } }] },
      { creationTimestamp: new Date('2026-12-18T00:56:40Z') },
    );
    const works = new FakeWorks(desiredWith([probe]));
    const { retry } = await run(cluster, works);
    expect(works.putModelProbeResult).not.toHaveBeenCalled();
    expect(cluster.calls).toEqual([]);
    expect(retry).toBe('wait');
  });

  it('컨테이너가 시작한 지 100초면 아직 deadline 이 아니다(실행 제한 120초)', async () => {
    const cluster = new FakeCluster();
    seedProbe(cluster, {
      phase: 'Running',
      containerStatuses: [
        { name: 'probe', image: IMAGE, imageID: '', ready: true, restartCount: 0, state: { running: { startedAt: new Date('2026-12-18T00:58:20Z') } } },
      ],
    });
    const works = new FakeWorks(desiredWith([probe]));
    await run(cluster, works);
    expect(works.putModelProbeResult).not.toHaveBeenCalled();
  });

  it('컨테이너가 시작한 지 121초가 넘었으면 deadline 으로 올리고 치운다', async () => {
    const cluster = new FakeCluster();
    seedProbe(cluster, {
      phase: 'Running',
      containerStatuses: [
        { name: 'probe', image: IMAGE, imageID: '', ready: true, restartCount: 0, state: { running: { startedAt: new Date('2026-12-18T00:57:59Z') } } },
      ],
    });
    const works = new FakeWorks(desiredWith([probe]));
    await run(cluster, works);
    expect(works.putModelProbeResult).toHaveBeenCalledWith(17, { ok: false, reason: 'deadline' }, undefined);
    expect(cluster.calls).toEqual(['delete Pod/model-probe-17', 'delete Secret/model-probe-17']);
  });

  it('컨테이너가 시작한 지 30초면 더 기다린다', async () => {
    const cluster = new FakeCluster();
    seedProbe(cluster, {
      phase: 'Running',
      containerStatuses: [
        { name: 'probe', image: IMAGE, imageID: '', ready: true, restartCount: 0, state: { running: { startedAt: new Date('2026-12-18T00:59:30Z') } } },
      ],
    });
    const works = new FakeWorks(desiredWith([probe]));
    const { retry } = await run(cluster, works);
    expect(works.putModelProbeResult).not.toHaveBeenCalled();
    expect(cluster.calls).toEqual([]);
    expect(retry).toBe('wait');
  });

  it('이미지 받기가 1분 안이면 더 기다린다', async () => {
    const cluster = new FakeCluster();
    seedProbe(
      cluster,
      { phase: 'Pending', containerStatuses: [{ name: 'probe', image: IMAGE, imageID: '', ready: false, restartCount: 0, state: { waiting: { reason: 'ErrImagePull' } } }] },
      { creationTimestamp: new Date('2026-12-18T00:59:30Z') },
    );
    const works = new FakeWorks(desiredWith([probe]));
    const { retry } = await run(cluster, works);
    expect(works.putModelProbeResult).not.toHaveBeenCalled();
    expect(retry).toBe('wait');
  });

  it('보고가 실패하면 Pod·Secret 을 남기고 다음 회차에 다시 한다', async () => {
    const cluster = new FakeCluster();
    seedProbe(cluster, terminated(MODELS_MSG));
    const works = new FakeWorks(desiredWith([probe]));
    works.putModelProbeResult.mockRejectedValueOnce(new Error('network'));
    const first = await run(cluster, works);
    expect(cluster.calls).toEqual([]);
    expect(first.log.warn).toHaveBeenCalled();
    expect(first.retry).toBe('wait');
    await run(cluster, works);
    expect(works.putModelProbeResult).toHaveBeenCalledTimes(2);
    expect(cluster.calls).toEqual(['delete Pod/model-probe-17', 'delete Secret/model-probe-17']);
  });

  it('보고가 404(유효한 받기가 아님)면 더 올리지 않고 치운다', async () => {
    const cluster = new FakeCluster();
    seedProbe(cluster, terminated(MODELS_MSG));
    const works = new FakeWorks(desiredWith([probe]));
    works.putModelProbeResult.mockRejectedValueOnce(new WorksHttpError(404, '/model-probes/17/result', 'RUNNER_SECRET_NOT_FOUND'));
    await run(cluster, works);
    expect(cluster.calls).toEqual(['delete Pod/model-probe-17', 'delete Secret/model-probe-17']);
  });

  it('지우는 중인 Pod 는 다시 만들지도 보고하지도 않는다', async () => {
    const cluster = new FakeCluster();
    seedProbe(cluster, terminated(MODELS_MSG), { deletionTimestamp: new Date('2026-12-18T00:59:59Z') });
    const works = new FakeWorks(desiredWith([probe]));
    await run(cluster, works);
    expect(cluster.calls).toEqual([]);
    expect(works.putModelProbeResult).not.toHaveBeenCalled();
  });

  it('desired 에 없는 받기의 Pod·Secret 은 지운다', async () => {
    const cluster = new FakeCluster();
    seedProbe(cluster, { phase: 'Running' });
    const works = new FakeWorks(desiredWith([]));
    await run(cluster, works);
    expect(cluster.calls).toEqual(['delete Pod/model-probe-17', 'delete Secret/model-probe-17']);
    expect(works.putModelProbeResult).not.toHaveBeenCalled();
  });

  it('Pod 없이 남은 Secret 도 desired 에 없으면 지운다', async () => {
    const cluster = new FakeCluster();
    cluster.seed(buildProbeSecret(probe, ctx.locationId, cfg, PAYLOAD));
    const works = new FakeWorks(desiredWith([]));
    await run(cluster, works);
    expect(cluster.calls).toEqual(['delete Secret/model-probe-17']);
  });

  it('옛 서버(modelProbes 없음) — 아무것도 하지 않고 AI 용 리소스도 건드리지 않는다', async () => {
    const cluster = new FakeCluster();
    cluster.seed({ apiVersion: 'v1', kind: 'Pod', metadata: { name: 'agent-1', labels: { [MANAGED_BY_KEY]: MANAGED_BY_VALUE, [LOCATION_LABEL]: '3', [AGENT_LABEL]: '1' } } });
    const works = new FakeWorks(desiredWith(undefined));
    const { retry } = await run(cluster, works);
    expect(cluster.calls).toEqual([]);
    expect(works.getModelProbeSecret).not.toHaveBeenCalled();
    expect(retry).toBeUndefined();
  });

  it('한 건이 실패해도 다른 받기를 막지 않는다', async () => {
    const cluster = new FakeCluster();
    const works = new FakeWorks(desiredWith([probe, { ...probe, id: 18 }]));
    works.getModelProbeSecret.mockImplementation(async (id: number) => {
      if (id === 17) throw new Error('boom');
      return { id, provider: 'gemini', payload: PAYLOAD };
    });
    const { log } = await run(cluster, works);
    expect(cluster.calls).toEqual(['apply Secret/model-probe-18', 'apply Pod/model-probe-18']);
    expect(log.warn).toHaveBeenCalled();
  });
  it('같은 이름의 남의 Secret(runner 라벨 없음)이 있으면 원문을 받지 않고 conflict 로 보고하며 그 Secret 은 건드리지 않는다', async () => {
    const cluster = new FakeCluster();
    cluster.seed({ apiVersion: 'v1', kind: 'Secret', metadata: { name: 'model-probe-17' }, data: { other: 'eA==' } } as V1Secret);
    const works = new FakeWorks(desiredWith([probe]));
    const { retry } = await run(cluster, works);
    expect(works.getModelProbeSecret).not.toHaveBeenCalled();
    expect(works.putModelProbeResult).toHaveBeenCalledWith(17, { ok: false, reason: 'conflict' }, undefined);
    expect(cluster.calls).toEqual([]);
    expect(cluster.get<V1Secret>('Secret', 'model-probe-17')?.data).toEqual({ other: 'eA==' });
    expect(retry).toBeUndefined();
  });

  it('같은 이름의 Pod 가 다른 위치의 것이면 conflict — 지우지 않는다', async () => {
    const cluster = new FakeCluster();
    const other = buildProbePod(probe, ctx.locationId + 1, cfg);
    cluster.seed(other);
    const works = new FakeWorks(desiredWith([probe]));
    await run(cluster, works);
    expect(works.getModelProbeSecret).not.toHaveBeenCalled();
    expect(works.putModelProbeResult).toHaveBeenCalledWith(17, { ok: false, reason: 'conflict' }, undefined);
    expect(cluster.calls).toEqual([]);
    expect(cluster.get('Pod', 'model-probe-17')).toBeDefined();
  });

  it('우리 Secret 만 있고 Pod 가 없으면 원문을 다시 받지 않고 Pod 만 만든다', async () => {
    const cluster = new FakeCluster();
    cluster.seed(buildProbeSecret(probe, ctx.locationId, cfg, PAYLOAD));
    const works = new FakeWorks(desiredWith([probe]));
    const { retry } = await run(cluster, works);
    expect(works.getModelProbeSecret).not.toHaveBeenCalled();
    expect(cluster.calls).toEqual(['apply Pod/model-probe-17']);
    expect(retry).toBe('wait');
  });

  it('Pod 만들기가 거절되면(403 쿼터) rejected 로 보고하고 방금 만든 Secret 도 지운다 — 다시 시도하지 않는다', async () => {
    const cluster = new FakeCluster();
    cluster.rejectApply = (obj) => (obj.kind === 'Pod' ? new ClusterError('apply', 'Pod', 'model-probe-17', 403, 'Forbidden', 'exceeded quota') : undefined);
    const works = new FakeWorks(desiredWith([probe]));
    const { retry } = await run(cluster, works);
    expect(cluster.calls).toEqual(['apply Secret/model-probe-17', 'apply Pod/model-probe-17', 'delete Secret/model-probe-17']);
    expect(cluster.get('Secret', 'model-probe-17')).toBeUndefined();
    expect(works.putModelProbeResult).toHaveBeenCalledWith(17, { ok: false, reason: 'rejected' }, undefined);
    expect(retry).toBeUndefined();
  });

  it('Secret 만들기가 거절돼도(422) rejected 로 끝낸다', async () => {
    const cluster = new FakeCluster();
    cluster.rejectApply = () => new ClusterError('apply', 'Secret', 'model-probe-17', 422, 'Invalid');
    const works = new FakeWorks(desiredWith([probe]));
    await run(cluster, works);
    expect(works.putModelProbeResult).toHaveBeenCalledWith(17, { ok: false, reason: 'rejected' }, undefined);
    expect(cluster.calls).toEqual(['apply Secret/model-probe-17']);
  });

  it('일시 오류(500)는 보고하지 않고 다음 회차에 Pod 만 다시 만든다', async () => {
    const cluster = new FakeCluster();
    cluster.rejectApply = (obj) => (obj.kind === 'Pod' ? new ClusterError('apply', 'Pod', 'model-probe-17', 500) : undefined);
    const works = new FakeWorks(desiredWith([probe]));
    const first = await run(cluster, works);
    expect(first.retry).toBe('wait');
    expect(works.putModelProbeResult).not.toHaveBeenCalled();
    cluster.rejectApply = undefined;
    await run(cluster, works);
    expect(works.getModelProbeSecret).toHaveBeenCalledTimes(1);
    expect(cluster.calls).toEqual(['apply Secret/model-probe-17', 'apply Pod/model-probe-17', 'apply Pod/model-probe-17']);
  });

  it('CreateContainerConfigError 면 바로 config 로 보고하고 치운다', async () => {
    const cluster = new FakeCluster();
    seedProbe(cluster, {
      phase: 'Pending',
      containerStatuses: [{ name: 'probe', image: IMAGE, imageID: '', ready: false, restartCount: 0, state: { waiting: { reason: 'CreateContainerConfigError' } } }],
    });
    const works = new FakeWorks(desiredWith([probe]));
    await run(cluster, works);
    expect(works.putModelProbeResult).toHaveBeenCalledWith(17, { ok: false, reason: 'config' }, undefined);
    expect(cluster.calls).toEqual(['delete Pod/model-probe-17', 'delete Secret/model-probe-17']);
  });

  const unschedulable = (created: string) => {
    const cluster = new FakeCluster();
    seedProbe(
      cluster,
      { phase: 'Pending', conditions: [{ type: 'PodScheduled', status: 'False', reason: 'Unschedulable', message: '0/3 nodes are available: 3 Insufficient cpu.' }] },
      { creationTimestamp: new Date(created) },
    );
    return cluster;
  };

  it('배치되지 못한 채 3분이 넘으면 unschedulable 로 보고한다', async () => {
    const cluster = unschedulable('2026-12-18T00:56:30Z');
    const works = new FakeWorks(desiredWith([probe]));
    await run(cluster, works);
    expect(works.putModelProbeResult).toHaveBeenCalledWith(17, { ok: false, reason: 'unschedulable' }, undefined);
    expect(cluster.calls).toEqual(['delete Pod/model-probe-17', 'delete Secret/model-probe-17']);
  });

  it('배치되지 못한 지 3분이 안 됐으면(노드 추가 대기) 원문을 다시 받거나 다시 만들지 않고 기다린다', async () => {
    const cluster = unschedulable('2026-12-18T00:58:00Z');
    const works = new FakeWorks(desiredWith([probe]));
    const { retry } = await run(cluster, works);
    expect(retry).toBe('wait');
    expect(works.putModelProbeResult).not.toHaveBeenCalled();
    expect(works.getModelProbeSecret).not.toHaveBeenCalled();
    expect(cluster.calls).toEqual([]);
  });
});
