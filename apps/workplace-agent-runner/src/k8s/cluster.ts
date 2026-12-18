// 쿠버네티스 호출 — 네임스페이스 하나 안에서만, runner 라벨이 붙은 리소스만 다룬다.
// 조정 로직은 ClusterApi 인터페이스만 보고, 테스트는 가짜(testing/fakes.ts)를 끼운다.
import {
  ApiException,
  CoreV1Api,
  CustomObjectsApi,
  KubeConfig,
  KubernetesObjectApi,
  Observable,
  PatchStrategy,
  type PodMetricsList,
  type KubernetesObject,
  type V1ConfigMap,
  type V1PersistentVolumeClaim,
  type V1Pod,
  type V1Secret,
  type ObservableMiddleware,
} from '@kubernetes/client-node';
import { MANAGED_SELECTOR } from './manifest.js';
import { parseCpuMillicores, parseMemoryBytes } from '../observe.js';
import { parseQuotaExceeded, type QuotaExceeded } from './quota.js';

export type ManagedKind = 'Pod' | 'PersistentVolumeClaim' | 'Secret' | 'ConfigMap';

/** runner 라벨이 붙은 리소스 전부(네임스페이스 하나). */
export interface ManagedResources {
  pods: V1Pod[];
  pvcs: V1PersistentVolumeClaim[];
  secrets: V1Secret[];
  configMaps: V1ConfigMap[];
}

export interface PodUsage {
  cpuMillicores?: number;
  memoryBytes?: number;
}

/**
 * 읽기 호출 4개(listManaged·listManagedPods·podMetrics·resourceQuota)는 AbortSignal 을 받는다 — 응답 없는 k8s 호출이
 * 관찰 보고를 영영 붙들지 않게 버려진 보고가 끊는다. 끊기면 signal.reason 으로 끝나며 ClusterError 로 감싸지 않는다(WP-2368).
 */
export interface ClusterApi {
  /** runner 라벨(managed-by=genia-agent-runner)로 고른 리소스만 돌려준다. */
  listManaged(signal?: AbortSignal): Promise<ManagedResources>;
  /** runner 라벨이 붙은 Pod 만 — 클러스터 다시 보기(WP-1501)가 30초마다 Secret·ConfigMap·PVC 까지 나열하지 않게. */
  listManagedPods(signal?: AbortSignal): Promise<V1Pod[]>;
  /** 같은 이름의 리소스가 있는지 — 라벨 없는 남의 리소스를 덮어쓰지 않으려고 만들기 전에 본다. */
  exists(kind: ManagedKind, name: string, signal?: AbortSignal): Promise<boolean>;
  /** server-side apply(fieldManager genia-agent-runner). signal 이 끊기면 signal.reason 으로 끝난다(WP-2409 — exists·delete 도 같다). */
  apply(obj: KubernetesObject, signal?: AbortSignal): Promise<void>;
  /**
   * 없으면(404) 조용히 넘어간다. 부르는 쪽은 listManaged 로 찾은 이름만 넘긴다.
   * opts.resourceVersion 을 주면 삭제 전제 조건(preconditions)으로 실어, 그 사이 객체가 바뀌었으면(409) ClusterError(status 409)로 던진다 —
   * 「내가 읽은 그 판」만 지우려는 호출이 읽은 뒤 바뀐 객체를 지우지 않게(WP-3016).
   */
  delete(kind: ManagedKind, name: string, signal?: AbortSignal, opts?: { resourceVersion?: string }): Promise<void>;
  /** Pod 이름 → 사용량. metrics.k8s.io 가 없으면 실패한다(부르는 쪽이 무시). */
  podMetrics(signal?: AbortSignal): Promise<Map<string, PodUsage>>;
  /** 네임스페이스 ResourceQuota 의 hard(상한)·used(사용량, 아직 없으면 빈 객체) — 그 이름의 쿼터가 없으면(404) null, 그 밖의 오류는 ClusterError(WP-1819). */
  resourceQuota(name: string, signal?: AbortSignal): Promise<{ hard: Record<string, string>; used: Record<string, string> } | null>;
}

export const FIELD_MANAGER = 'genia-agent-runner';

/** 서버 사유 한 줄의 최대 길이 — 관찰 보고 message(500자)에 종류·이름과 함께 들어간다. */
const SERVER_MESSAGE_MAX = 200;

/**
 * k8s 호출 실패. message 는 종류·이름·HTTP 상태·서버 사유(Status.reason)와 서버 메시지 첫 줄만 담는다 —
 * ApiException 의 본문에는 보낸 객체(Secret 원문)가 되돌아올 수 있어 원문 본문은 절대 쓰지 않는다. Secret 은 서버 메시지도 뺀다.
 */
export class ClusterError extends Error {
  /** 쿼터 초과 거절이면 넘은 자원 — 200자로 잘리기 전 서버 메시지 전체에서 읽어 잘린 숫자를 읽을 일이 없다. 아니면 undefined. */
  readonly quotaExceeded?: QuotaExceeded[];

  constructor(
    readonly op: string,
    readonly kind: string,
    readonly resourceName: string,
    readonly status: number | undefined,
    readonly reason?: string,
    serverMessage?: string,
  ) {
    const detail = [status, reason].filter((x) => x !== undefined && x !== '').join(' ');
    const line = kind === 'Secret' ? undefined : serverMessage?.split('\n')[0]?.trim().slice(0, SERVER_MESSAGE_MAX);
    const paren = detail || line ? ` (${detail}${line ? `${detail ? ': ' : ''}${line}` : ''})` : '';
    super(`k8s ${op} ${kind}/${resourceName} 실패${paren}`);
    this.name = 'ClusterError';
    if (kind !== 'Secret' && serverMessage) this.quotaExceeded = parseQuotaExceeded(serverMessage) ?? undefined;
  }

  /**
   * 클러스터가 요청 자체를 거절했는지(쿼터 403·PodSecurity 403·검증 422·잘못된 요청 400) — 다시 보내도 같은 답이라
   * 그 AI 를 FAILED 로 알리고 재시도를 늦춘다. 404·409·429·5xx·네트워크 오류는 일시 오류로 본다.
   */
  get rejected(): boolean {
    return this.status === 400 || this.status === 403 || this.status === 422;
  }
}

/**
 * ApiException 본문에서 k8s Status 의 reason·message·code 를 꺼낸다(본문은 문자열 JSON 이거나 이미 풀린 객체).
 * code 는 본문이 v1 Status(kind === 'Status')이고 숫자일 때만 — HTTP 상태와 다른 code 를 싣는 응답(404 를 실은 500)을
 * podMetrics 가 가르려고 쓴다.
 */
function statusOf(body: unknown): { reason?: string; message?: string; code?: number } {
  let obj: unknown = body;
  if (typeof body === 'string') {
    try {
      obj = JSON.parse(body);
    } catch {
      return {};
    }
  }
  if (typeof obj !== 'object' || obj === null) return {};
  const { kind, code, reason, message } = obj as { kind?: unknown; code?: unknown; reason?: unknown; message?: unknown };
  return {
    reason: typeof reason === 'string' ? reason : undefined,
    message: typeof message === 'string' ? message : undefined,
    code: kind === 'Status' && typeof code === 'number' ? code : undefined,
  };
}

/** k8s 오류를 {@link ClusterError} 로 바꾼다. */
function wrap(e: unknown, op: string, kind: string, name: string): ClusterError {
  if (!(e instanceof ApiException)) return new ClusterError(op, kind, name, undefined);
  const { reason, message } = statusOf(e.body);
  return new ClusterError(op, kind, name, e.code, reason, message);
}

/** 이름으로 한 개를 다루는 호출의 인자. 삭제는 body(V1DeleteOptions)로 전제 조건을 더할 수 있다(WP-3016). */
type NameQuery = { name: string; namespace: string; body?: { preconditions: { resourceVersion: string } } };

/** 생성 API 호출의 마지막 options 인자 모양 — byKind 표가 읽기·삭제에도 signal 을 싣게 한다(WP-2409). */
type CallOptions = { middleware: ObservableMiddleware[]; middlewareMergeStrategy: 'append' };

/**
 * 생성 API 호출에 signal 을 싣는 옵션 — 요청을 보내기 전 단계(pre)에서 RequestContext 에 signal 을 걸어 fetch 가 끊기게 한다.
 * signal 이 없으면 undefined(기존 호출과 같다).
 */
function callOptions(signal?: AbortSignal): CallOptions | undefined {
  if (!signal) return undefined;
  return {
    middleware: [
      {
        pre: (ctx) => {
          ctx.setSignal(signal);
          return new Observable(Promise.resolve(ctx));
        },
        post: (res) => new Observable(Promise.resolve(res)),
      },
    ],
    middlewareMergeStrategy: 'append',
  };
}

/**
 * 이 오류가 signal 이 끊겨서 난 것인지 — signal 이 끊겼고(`signal.aborted`) 오류가 `signal.reason` 과 같거나 `name === 'AbortError'` 이거나
 * `cause` 가 그 둘 중 하나일 때만 true. signal 이 없거나 끊기지 않았으면 false.
 * signal 이 끊겼다는 사실만으로는 부족하다 — 끊기기 직전에 난 진짜 오류(연결 끊김 등)까지 끊김으로 보면 그 오류가 가려진다.
 */
export function isAbortCause(e: unknown, signal: AbortSignal | undefined): boolean {
  if (!signal?.aborted) return false;
  const isCause = (x: unknown): boolean => x === signal.reason || (x instanceof Error && x.name === 'AbortError');
  return isCause(e) || (e instanceof Error && isCause(e.cause));
}

/**
 * 읽기 호출 실패를 던질 값으로 — 끊김 사유로 난 오류({@link isAbortCause}, 서버 응답 오류가 아님)는 signal.reason 그대로,
 * 그 밖에는 {@link ClusterError}. 끊김은 클러스터 오류가 아니라 부르는 쪽의 결정이라 감싸지 않는다.
 */
function fail(e: unknown, signal: AbortSignal | undefined, op: string, kind: string, name: string): unknown {
  if (!(e instanceof ApiException) && isAbortCause(e, signal)) return signal?.reason;
  return wrap(e, op, kind, name);
}

const isNotFound = (e: unknown) => e instanceof ApiException && e.code === 404;

/** @kubernetes/client-node 2.x 로 만든 실제 구현. */
export class KubeCluster implements ClusterApi {
  private readonly core: CoreV1Api;
  private readonly objects: KubernetesObjectApi;
  /** metrics.k8s.io 읽기용 — Metrics 클래스는 signal 을 못 받아 CustomObjectsApi 로 읽는다. */
  private readonly custom: CustomObjectsApi;

  constructor(
    kc: KubeConfig,
    private readonly namespace: string,
  ) {
    this.core = kc.makeApiClient(CoreV1Api);
    this.objects = KubernetesObjectApi.makeApiClient(kc);
    this.custom = kc.makeApiClient(CustomObjectsApi);
  }

  /**
   * 종류별 이름 조회·삭제 — 표 하나로 두어 종류를 더하면 타입(Record<ManagedKind, …>)이 빠진 칸을 잡는다.
   * Pod 삭제 유예 시간은 Pod 의 terminationGracePeriodSeconds 를 따른다.
   */
  private readonly byKind: Record<
    ManagedKind,
    { read(q: NameQuery, o?: CallOptions): Promise<unknown>; remove(q: NameQuery, o?: CallOptions): Promise<unknown> }
  > = {
    Pod: { read: (q, o) => this.core.readNamespacedPod(q, o), remove: (q, o) => this.core.deleteNamespacedPod(q, o) },
    PersistentVolumeClaim: {
      read: (q, o) => this.core.readNamespacedPersistentVolumeClaim(q, o),
      remove: (q, o) => this.core.deleteNamespacedPersistentVolumeClaim(q, o),
    },
    Secret: { read: (q, o) => this.core.readNamespacedSecret(q, o), remove: (q, o) => this.core.deleteNamespacedSecret(q, o) },
    ConfigMap: { read: (q, o) => this.core.readNamespacedConfigMap(q, o), remove: (q, o) => this.core.deleteNamespacedConfigMap(q, o) },
  };

  /**
   * signal 을 실은 KubernetesObjectApi — WP-2409. KubernetesObjectApi 는 options 인자로 중간자(middleware)를 못 받고(받으면 서버·인증까지 통째로 바꿈)
   * 늘 자기 configuration.middleware 만 쓰므로, 호출마다 중간자에 signal 을 더한 configuration 으로 덮은 사본을 만든다.
   * Object.create 로 원본을 prototype 에 두어 리소스 발견 캐시·기본 네임스페이스는 그대로 함께 쓴다(발견 요청도 같은 signal 로 끊긴다).
   */
  private objectsFor(signal?: AbortSignal): KubernetesObjectApi {
    const opts = callOptions(signal);
    if (!opts) return this.objects;
    const cfg = (this.objects as unknown as { configuration: { middleware: ObservableMiddleware[] } }).configuration;
    return Object.create(this.objects, {
      configuration: { value: { ...cfg, middleware: [...cfg.middleware, ...opts.middleware] } },
    }) as KubernetesObjectApi;
  }

  async listManaged(signal?: AbortSignal): Promise<ManagedResources> {
    signal?.throwIfAborted();
    const q = { namespace: this.namespace, labelSelector: MANAGED_SELECTOR };
    const opts = callOptions(signal);
    try {
      const [pods, pvcs, secrets, configMaps] = await Promise.all([
        this.core.listNamespacedPod(q, opts),
        this.core.listNamespacedPersistentVolumeClaim(q, opts),
        this.core.listNamespacedSecret(q, opts),
        this.core.listNamespacedConfigMap(q, opts),
      ]);
      return { pods: pods.items, pvcs: pvcs.items, secrets: secrets.items, configMaps: configMaps.items };
    } catch (e) {
      throw fail(e, signal, 'list', 'managed', MANAGED_SELECTOR);
    }
  }

  async listManagedPods(signal?: AbortSignal): Promise<V1Pod[]> {
    signal?.throwIfAborted();
    try {
      const pods = await this.core.listNamespacedPod(
        { namespace: this.namespace, labelSelector: MANAGED_SELECTOR },
        callOptions(signal),
      );
      return pods.items;
    } catch (e) {
      throw fail(e, signal, 'list', 'Pod', MANAGED_SELECTOR);
    }
  }

  async exists(kind: ManagedKind, name: string, signal?: AbortSignal): Promise<boolean> {
    // WP-2409: 이미 끊긴 signal 이면 요청을 보내지 않는다
    signal?.throwIfAborted();
    try {
      await this.byKind[kind].read({ name, namespace: this.namespace }, callOptions(signal));
      return true;
    } catch (e) {
      if (isNotFound(e)) return false;
      throw fail(e, signal, 'read', kind, name);
    }
  }

  async apply(obj: KubernetesObject, signal?: AbortSignal): Promise<void> {
    signal?.throwIfAborted();
    // 네임스페이스를 늘 우리 것으로 — 빠지면 kubeconfig 기본 네임스페이스로 가 버린다
    const spec = { ...obj, metadata: { ...obj.metadata, namespace: this.namespace } };
    try {
      await this.objectsFor(signal).patch(spec, undefined, undefined, FIELD_MANAGER, true, PatchStrategy.ServerSideApply);
    } catch (e) {
      throw fail(e, signal, 'apply', obj.kind ?? '?', obj.metadata?.name ?? '?');
    }
  }

  async delete(kind: ManagedKind, name: string, signal?: AbortSignal, opts?: { resourceVersion?: string }): Promise<void> {
    signal?.throwIfAborted();
    try {
      // resourceVersion 이 있을 때만 본문을 싣는다 — 없으면 예전처럼 본문 없는 삭제
      const precondition = opts?.resourceVersion ? { body: { preconditions: { resourceVersion: opts.resourceVersion } } } : {};
      await this.byKind[kind].remove({ name, namespace: this.namespace, ...precondition }, callOptions(signal));
    } catch (e) {
      if (isNotFound(e)) return;
      throw fail(e, signal, 'delete', kind, name);
    }
  }

  async resourceQuota(
    name: string,
    signal?: AbortSignal,
  ): Promise<{ hard: Record<string, string>; used: Record<string, string> } | null> {
    signal?.throwIfAborted();
    try {
      const q = await this.core.readNamespacedResourceQuota({ name, namespace: this.namespace }, callOptions(signal));
      // status.hard 는 컨트롤러가 채운 실제 적용값 — 아직 없으면 spec.hard
      // used 는 컨트롤러가 채우는 status.used — AI 가 아닌 Pod 의 몫을 가려내는 데 쓴다
      return { hard: q.status?.hard ?? q.spec?.hard ?? {}, used: q.status?.used ?? {} };
    } catch (e) {
      if (isNotFound(e)) return null;
      throw fail(e, signal, 'get', 'ResourceQuota', name);
    }
  }

  async podMetrics(signal?: AbortSignal): Promise<Map<string, PodUsage>> {
    signal?.throwIfAborted();
    // 네임스페이스를 꼭 넘긴다 — 빼면 클러스터 전체 조회라 네임스페이스 Role 이 막는다
    // 실패는 ClusterError 로 — 부르는 쪽이 HTTP 상태로 「API 없음(404)」과 일시 오류를 가른다(WP-1280)
    // Metrics 클래스는 signal 을 못 받아 같은 경로(/apis/metrics.k8s.io/v1beta1/namespaces/<ns>/pods)를 CustomObjectsApi 로 읽는다
    let list: PodMetricsList;
    try {
      list = (await this.custom.listNamespacedCustomObject(
        { group: 'metrics.k8s.io', version: 'v1beta1', namespace: this.namespace, plural: 'pods' },
        callOptions(signal),
      )) as PodMetricsList;
    } catch (e) {
      // 예전 Metrics.metricsApiRequest 와 같게 — 404 를 실은 500 이 사용량 없음으로 분류되게:
      // 본문이 Status 이고 code 가 있으면 HTTP 상태 대신 그 code 를 쓴다(다른 호출의 분류는 그대로)
      if (e instanceof ApiException) {
        const s = statusOf(e.body);
        throw new ClusterError('list', 'PodMetrics', this.namespace, s.code ?? e.code, s.reason, s.message);
      }
      throw fail(e, signal, 'list', 'PodMetrics', this.namespace);
    }
    const out = new Map<string, PodUsage>();
    for (const item of list.items) {
      let cpu = 0;
      let memory = 0;
      let cpuKnown = false;
      let memoryKnown = false;
      for (const c of item.containers) {
        const cm = parseCpuMillicores(c.usage.cpu);
        const mb = parseMemoryBytes(c.usage.memory);
        if (cm !== undefined) {
          cpu += cm;
          cpuKnown = true;
        }
        if (mb !== undefined) {
          memory += mb;
          memoryKnown = true;
        }
      }
      out.set(item.metadata.name, {
        cpuMillicores: cpuKnown ? cpu : undefined,
        memoryBytes: memoryKnown ? memory : undefined,
      });
    }
    return out;
  }
}
