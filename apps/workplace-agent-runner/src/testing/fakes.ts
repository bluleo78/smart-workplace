// 테스트용 가짜 클러스터·Works — 실제 쿠버네티스·HTTP 없이 조정 흐름을 단언하려고 메모리에 둔다.
import { vi } from 'vitest';
import type { KubernetesObject, V1ConfigMap, V1PersistentVolumeClaim, V1Pod, V1Secret } from '@kubernetes/client-node';
import { ClusterError, type ClusterApi, type ManagedKind, type ManagedResources } from '../k8s/cluster.js';
import type {
  AgentKeyResponse,
  ObservedNodeDisk,
  ObservedQuota,
  SecretPayloadResponse,
  ModelProbeResultBody,
  ModelProbeSecretResponse,
  RepoSecretsResponse,
  RunnerDesired,
  RunnerObservedAgent,
  WorksClient,
} from '../works/client.js';
import type { PodCommand } from '../screen.js';
import { MANAGED_BY_KEY, MANAGED_BY_VALUE } from '../k8s/manifest.js';

/** 메모리 클러스터 — kind/name 으로 객체를 둔다. Pod 삭제는 기본적으로 「지우는 중」(deletionTimestamp)으로만 바꾼다. */
export class FakeCluster implements ClusterApi {
  readonly objects = new Map<string, KubernetesObject>();
  readonly calls: string[] = [];
  /** 나열 호출 기록(managed·pods) — calls 와 따로 두어 기존 apply·delete 순서 단언을 흔들지 않는다. */
  readonly lists: string[] = [];
  /** true 면 Pod 삭제를 바로 끝낸다(유예 없이 사라짐). */
  instantPodDelete = false;
  /** true 면 PVC 삭제도 「지우는 중」으로만 바꾼다(pvc-protection 파이널라이저로 Terminating 에 머무는 것처럼). */
  lingeringPvcDelete = false;
  /** apply 를 클러스터가 거절하게 한다 — 오류를 돌려주면 그 오류로 던진다(쿼터 403 등). */
  rejectApply: ((obj: KubernetesObject) => Error | undefined) | undefined;
  metrics = new Map<string, { cpuMillicores?: number; memoryBytes?: number }>();
  failMetrics = false;
  /** 사용량 API(metrics.k8s.io)가 없는 클러스터 — 404 ClusterError 를 던진다(WP-1280). */
  missingMetricsApi = false;
  /** resourceQuota 응답 — null 이면 쿼터 없음(404), 객체면 그 hard. 기본은 쿼터 없음. */
  quotaHard: Record<string, string> | null = null;
  /** resourceQuota 의 used(사용량) — 기본 비어 있음(컨트롤러가 아직 안 채운 것과 같다). */
  quotaUsed: Record<string, string> = {};
  /** 설정하면 resourceQuota 가 이 오류로 던진다(403·5xx·네트워크 등). */
  quotaError: Error | undefined;
  /** resourceQuota 호출 기록(이름) — 쿼터 이름이 없을 때 부르지 않았는지 단언한다. */
  readonly quotaCalls: string[] = [];
  /** 멈춰 둘 읽기 종류 — 들어 있는 읽기는 signal 이 끊길 때까지(signal 이 없으면 영영) 끝나지 않는다(WP-2368). */
  readonly hang = new Set<'managed' | 'pods' | 'metrics' | 'quota' | 'exists' | 'apply' | 'delete'>();
  /** 멈춘 채 signal 을 받은 호출 수 — 보고가 끊개를 k8s 읽기에 실제로 넘겼는지 단언한다. */
  hungWithSignal = 0;

  /**
   * hang 에 든 읽기를 멈춘다 — 실제 클러스터 호출처럼 signal 이 끊기면(이미 끊겼으면 즉시) signal.reason 으로 reject 한다.
   * 멈춘 호출이 끊개에 반응하는지 시험하려는 것이라, signal 이 없으면 끝내지 않는다.
   */
  private async maybeHang(op: 'managed' | 'pods' | 'metrics' | 'quota' | 'exists' | 'apply' | 'delete', signal?: AbortSignal): Promise<void> {
    if (!this.hang.has(op)) return;
    if (!signal) return new Promise<void>(() => {});
    this.hungWithSignal += 1;
    return new Promise<void>((_, reject) => {
      if (signal.aborted) return reject(signal.reason);
      signal.addEventListener('abort', () => reject(signal.reason), { once: true });
    });
  }

  private key(kind: string, name: string) {
    return `${kind}/${name}`;
  }

  /** 시험 준비용 — runner 를 거치지 않고 객체를 넣는다. */
  seed(obj: KubernetesObject) {
    this.objects.set(this.key(obj.kind ?? '', obj.metadata?.name ?? ''), structuredClone(obj));
  }

  get<T extends KubernetesObject>(kind: ManagedKind, name: string): T | undefined {
    return this.objects.get(this.key(kind, name)) as T | undefined;
  }

  /** 지우는 중인 Pod 를 kubelet 이 정리 끝낸 것처럼 없앤다. */
  finishPodDeletion(name: string) {
    this.objects.delete(this.key('Pod', name));
  }

  async listManaged(signal?: AbortSignal): Promise<ManagedResources> {
    this.lists.push('managed');
    await this.maybeHang('managed', signal);
    return this.snapshot();
  }

  async listManagedPods(signal?: AbortSignal): Promise<V1Pod[]> {
    this.lists.push('pods');
    await this.maybeHang('pods', signal);
    return this.snapshot().pods;
  }

  /** runner 라벨이 붙은 객체를 종류별로 복사해 돌려준다. */
  private snapshot(): ManagedResources {
    const managed = [...this.objects.values()].filter(
      (o) => o.metadata?.labels?.[MANAGED_BY_KEY] === MANAGED_BY_VALUE,
    );
    const of = <T>(kind: string) => managed.filter((o) => o.kind === kind).map((o) => structuredClone(o) as T);
    return {
      pods: of<V1Pod>('Pod'),
      pvcs: of<V1PersistentVolumeClaim>('PersistentVolumeClaim'),
      secrets: of<V1Secret>('Secret'),
      configMaps: of<V1ConfigMap>('ConfigMap'),
    };
  }

  async exists(kind: ManagedKind, name: string, signal?: AbortSignal): Promise<boolean> {
    await this.maybeHang('exists', signal); // WP-2409
    return this.objects.has(this.key(kind, name));
  }

  async apply(obj: KubernetesObject, signal?: AbortSignal): Promise<void> {
    await this.maybeHang('apply', signal); // WP-2409
    this.calls.push(`apply ${obj.kind}/${obj.metadata?.name}`);
    const rejection = this.rejectApply?.(obj);
    if (rejection) throw rejection;
    this.objects.set(this.key(obj.kind ?? '', obj.metadata?.name ?? ''), structuredClone(obj));
  }

  async delete(kind: ManagedKind, name: string, signal?: AbortSignal, opts?: { resourceVersion?: string }): Promise<void> {
    await this.maybeHang('delete', signal); // WP-2409
    this.calls.push(`delete ${kind}/${name}`);
    const k = this.key(kind, name);
    const obj = this.objects.get(k);
    if (!obj) return;
    // 실제 서버처럼 — 전제 조건의 resourceVersion 이 지금 객체와 다르면 지우지 않고 409(WP-3016)
    if (opts?.resourceVersion !== undefined && obj.metadata?.resourceVersion !== opts.resourceVersion) {
      throw new ClusterError('delete', kind, name, 409, 'Conflict', 'Precondition failed: resourceVersion');
    }
    if ((kind === 'Pod' && !this.instantPodDelete) || (kind === 'PersistentVolumeClaim' && this.lingeringPvcDelete)) {
      obj.metadata = { ...obj.metadata, deletionTimestamp: new Date('2026-11-01T01:00:00Z') };
      return;
    }
    this.objects.delete(k);
  }

  async resourceQuota(name: string, signal?: AbortSignal) {
    this.quotaCalls.push(name);
    await this.maybeHang('quota', signal);
    if (this.quotaError) throw this.quotaError;
    return this.quotaHard ? { hard: { ...this.quotaHard }, used: { ...this.quotaUsed } } : null;
  }

  async podMetrics(signal?: AbortSignal) {
    await this.maybeHang('metrics', signal);
    if (this.missingMetricsApi) throw new ClusterError('list', 'PodMetrics', 'agents', 404, 'NotFound');
    if (this.failMetrics) throw new Error('metrics.k8s.io unavailable');
    return this.metrics;
  }
}

/** 가짜 Works — desired 는 칸을 바꿔 가며 쓰고, 나머지 호출은 vi.fn 으로 센다. */
export class FakeWorks implements WorksClient {
  desired: RunnerDesired;
  issueAgentKey = vi.fn(async (agentUserId: number, _signal?: AbortSignal): Promise<AgentKeyResponse> => ({
    keyId: 900 + agentUserId,
    plaintext: `ak_plain_${agentUserId}`,
    expiresAt: '2026-12-01T01:00:00Z',
    rotateAfter: '2026-11-24T01:00:00Z',
  }));
  getClaudeSecret = vi.fn(async (_agentUserId: number, _signal?: AbortSignal): Promise<SecretPayloadResponse | null> => ({
    version: 57,
    provider: 'anthropic',
    payload: 'sk-ant-plain',
  }));
  /** 기본: 로그인 정보 없음(404) — 켜 보려면 mockImplementation. 값은 가짜. */
  getLoginSecret = vi.fn(async (_agentUserId: number, _signal?: AbortSignal): Promise<SecretPayloadResponse | null> => null);
  /** 기본: 모든 AI 가 GitHub 토큰 하나 — AI 별로 다르게 하려면 mockImplementation. */
  getRepoSecrets = vi.fn(async (agentUserId: number, _signal?: AbortSignal): Promise<RepoSecretsResponse> => ({
    version: 1730505600000,
    tokens: [{ kind: 'GITHUB', host: 'github.com', token: `ghp_plain_${agentUserId}` }],
  }));
  /** 기본: 받기 원문 있음(가짜 JSON) — 404(null) 를 보려면 mockImplementation. */
  getModelProbeSecret = vi.fn(async (id: number, _signal?: AbortSignal): Promise<ModelProbeSecretResponse | null> => ({
    id,
    provider: 'gemini',
    payload: `{"token":"probe-secret-${id}"}`,
  }));
  /** 기본: 204 로 받음. */
  putModelProbeResult = vi.fn(async (_id: number, _body: ModelProbeResultBody, _signal?: AbortSignal): Promise<void> => {});
  reportObserved = vi.fn(async (agents: RunnerObservedAgent[], _metricsAvailable?: boolean, _quota?: ObservedQuota, _nodeDisks?: ObservedNodeDisk[], _signal?: AbortSignal) => ({
    updated: agents.length,
    ignored: [] as number[],
  }));

  constructor(desired: RunnerDesired) {
    this.desired = desired;
  }

  /** true 면 getDesired 가 signal 이 끊길 때까지(signal 없으면 영영) 끝나지 않는다 — 회차 끊기 시험용(WP-2409). */
  hangDesired = false;

  async getDesired(signal?: AbortSignal): Promise<RunnerDesired> {
    if (this.hangDesired) {
      if (!signal) return new Promise<RunnerDesired>(() => {});
      await new Promise<void>((_, reject) => {
        if (signal.aborted) return reject(signal.reason);
        signal.addEventListener('abort', () => reject(signal.reason), { once: true });
      });
    }
    return structuredClone(this.desired);
  }
}

/** 가짜 Pod 명령 실행기(WP-2361) — 「<Pod> <명령 …>」 키(컨테이너는 키에 넣지 않고 containers 에 기록)로 출력(문자열) 또는 오류(Error)를 미리 정한다. 없는 키는 던진다. */
export class FakePodCommand implements PodCommand {
  readonly outputs = new Map<string, string | Error>();
  /** 호출 기록 — 「<Pod> <명령 …>」(컨테이너는 containers 에 따로). */
  readonly calls: string[] = [];

  readonly containers: string[] = [];
  /** 호출마다 받은 제한 시간(ms, 안 넘기면 undefined) — calls 와 같은 순서. */
  readonly timeouts: (number | undefined)[] = [];
  /** 0 보다 크면 출력을 내기 전에 이만큼(ms) 기다린다 — 동시에 몇 개가 도는지(maxInFlight) 보려고 쓴다. */
  delayMs = 0;
  /** 있으면 출력을 내기 전에 이 promise 가 풀릴 때까지 기다린다 — 오래 걸리는 측정(du)을 흉내 낸다. */
  gate: Promise<void> | undefined;
  /** 지금 도는 호출 수와 그 최댓값 — 동시 exec 상한 검증용. */
  private inFlight = 0;
  maxInFlight = 0;

  async capture(pod: string, container: string, command: string[], timeoutMs?: number): Promise<string> {
    this.containers.push(container);
    const key = `${pod} ${command.join(' ')}`;
    this.calls.push(key);
    this.timeouts.push(timeoutMs);
    this.inFlight += 1;
    this.maxInFlight = Math.max(this.maxInFlight, this.inFlight);
    try {
      if (this.delayMs > 0) await new Promise((r) => setTimeout(r, this.delayMs));
      if (this.gate) await this.gate;
      const out = this.outputs.get(key);
      if (out === undefined) throw new Error(`준비되지 않은 명령: ${key}`);
      if (out instanceof Error) throw out;
      return out;
    } finally {
      this.inFlight -= 1;
    }
  }
}
