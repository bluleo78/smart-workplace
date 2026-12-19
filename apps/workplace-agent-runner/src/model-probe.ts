// Gemini 계정 모델 목록 받기(WP-3014) — 일회성 Pod·Secret 의 모양, 종료 메시지 해석, 조정 흐름.
// Works 가 desired 의 modelProbes 로 맡긴 일을 한 번만 돌린다: 로그인 원문을 받아 Secret 에 넣고, 작업 공간 이미지로 Pod 를 띄워
// `agy models` 결과를 종료 메시지(termination message)로 받아 Works 에 올린 뒤 Pod·Secret 을 지운다(계약 문서 「모델 목록 받기」).
// leftover.ts(떠난 AI 정리)와 같은 모양 — 모양을 만들고 읽는 함수는 순수하고, 클러스터·Works 호출은 reconcileModelProbes 한 곳이 한다.
import type { KubernetesObject, V1Pod, V1Secret } from '@kubernetes/client-node';
import type { RunnerConfig } from './config.js';
import { ClusterError, type ClusterApi, type ManagedResources } from './k8s/cluster.js';
import { AGENT_UID, LOCATION_LABEL, MANAGED_BY_KEY, MANAGED_BY_VALUE, SECRET_LOGIN_INFO, caBundle, podSchedulingSpec } from './k8s/manifest.js';
import { containerStatusOf, labeledId, toDate } from './leftover.js';
import { isAllowedImage, podScheduledCondition } from './plan.js';
import type { Retry } from './reconciler.js';
import type { Logger } from './works/events.js';
import { WorksHttpError, type ModelProbeResultBody, type ProbeModelOption, type ProbeUsage, type ProbeUsageWindow, type RunnerModelProbe, type WorksClient } from './works/client.js';

/**
 * 받기 Pod·Secret 의 받기 id 라벨. 일부러 `genia.works/agent` 라벨은 쓰지 않는다 — collectActual 은 그 라벨로
 * 「지금 떠 있는 AI 의 리소스」를 모으므로, 같은 라벨을 달면 받기 Pod 가 AI 리소스로 보여 STOPPED 보고·삭제 판정에 섞인다.
 */
export const PROBE_LABEL = 'genia.works/model-probe';
/** Pod·Secret 이름 — 받기 id 로 정해 같은 받기를 두 번 만들지 않는다(멱등). */
export const probeName = (id: number) => `model-probe-${id}`;

/**
 * 받기 Pod 의 제한 시간(초) — kubelet 이 Pod 를 받은 때부터 재므로 이미지 받기 시간도 먹는다. 이미지를 아직 받지 못한 노드(수 GB)의
 * 첫 받기가 `deadline` 으로 끊기지 않게 넉넉히 두되, Works 가 받기를 실패로 보는 5분보다는 짧게 잡는다.
 */
const PROBE_DEADLINE_SECONDS = 240;
/** 컨테이너가 시작한 뒤 이만큼(120초 = 이미지의 agy models 60초 + agy usage 30초 제한 + 여유)을 넘기면 runner 가 `deadline` 으로 본다 — 이미지 받기 시간은 세지 않는다. */
const PROBE_RUN_LIMIT_MS = 120_000;
/** 이미지를 받지 못한 채 Pending 으로 이만큼(1분) 넘으면 `image` 실패로 본다. */
const IMAGE_PULL_GRACE_MS = 60_000;
/**
 * 배치되지 못한(Unschedulable) Pod 를 `unschedulable` 로 보기까지의 유예(3분) — 오토스케일러가 노드를 더하는 데 1~3분이 걸려
 * 1분이면 곧 뜰 받기를 버린다. Works 의 받기 시간 초과(5분)보다는 짧아 사유 있는 실패로 먼저 끝난다.
 */
const UNSCHEDULABLE_GRACE_MS = 180_000;
/** 실패 사유 코드의 최대 길이 — Works 도 64자로 자른다. */
const REASON_MAX = 64;
/** 이미지를 못 받고 있다는 컨테이너 waiting 사유. */
const IMAGE_PULL_REASONS = new Set(['ErrImagePull', 'ImagePullBackOff']);
/** 컨테이너 이름 — 종료 메시지를 읽을 컨테이너. */
const PROBE_CONTAINER = 'probe';

/**
 * runner 가 스스로 붙이는 실패 사유 코드(이미지가 붙이는 sign_in·timeout·parse·failed 와 별개, 계약 문서 「모델 목록 받기」).
 * - conflict: 같은 이름(model-probe-<id>)의 남의 Pod·Secret 이 있어 만들지 않았다(절대 규칙 — 남의 리소스는 덮어쓰지 않는다).
 * - rejected: 클러스터가 Pod·Secret 만들기를 거절했다(쿼터·PodSecurity·검증 — 다시 보내도 같은 답).
 * - config: 컨테이너를 만들 설정이 맞지 않다(CreateContainerConfigError — 추가 CA ConfigMap 이 없는 등).
 * - unschedulable: 3분(UNSCHEDULABLE_GRACE_MS)이 지나도 노드에 배치되지 못했다 — activeDeadlineSeconds 는 kubelet 이 재므로 배치 전 Pod 에는 닿지 않는다.
 */
export const REASON_CONFLICT = 'conflict';
export const REASON_REJECTED = 'rejected';
export const REASON_CONFIG = 'config';
export const REASON_UNSCHEDULABLE = 'unschedulable';

/** 받기 Secret — 로그인 원문을 `login-info` 키에 그대로 둔다(해석하지 않는다). 에이전트 Pod 의 Secret 과 같은 키라 마운트가 같다. */
export function buildProbeSecret(probe: RunnerModelProbe, locationId: number, cfg: RunnerConfig, payload: string): V1Secret {
  assertPositive(probe.id, '받기 id');
  assertPositive(locationId, '위치 id');
  return {
    apiVersion: 'v1',
    kind: 'Secret',
    metadata: { name: probeName(probe.id), namespace: cfg.namespace, labels: probeLabels(probe.id, locationId) },
    type: 'Opaque',
    data: { [SECRET_LOGIN_INFO]: Buffer.from(payload, 'utf8').toString('base64') },
  };
}

/**
 * 받기 Pod — 한 번 돌고 끝나는(restartPolicy Never) 제한 시간 Pod(240초 — 실제 실행 120초 제한은 runner 가 컨테이너 시작 시각으로 잰다). 이미지의 `/opt/genia/bin/model-probe` 가 로그인 정보를 시딩해
 * `agy models` 를 돌리고 결과를 종료 메시지에 남긴다. 원문은 Secret 볼륨으로만 들어간다(env·인자에 없음) — 에이전트 Pod 와 같은 경로·권한.
 * 쿠버네티스 API 토큰은 마운트하지 않는다(원문을 쥔 Pod 의 권한을 최소로).
 */
export function buildProbePod(probe: RunnerModelProbe, locationId: number, cfg: RunnerConfig): V1Pod {
  assertPositive(probe.id, '받기 id');
  assertPositive(locationId, '위치 id');
  // 추가 CA — AI Pod 와 같은 규칙(manifest caBundle). 이미지의 model-probe 가 setup_ca 로 시스템 CA 와 합쳐 agy 가 쓰게 한다
  const ca = caBundle(cfg);
  return {
    apiVersion: 'v1',
    kind: 'Pod',
    metadata: { name: probeName(probe.id), namespace: cfg.namespace, labels: probeLabels(probe.id, locationId) },
    spec: {
      restartPolicy: 'Never',
      activeDeadlineSeconds: PROBE_DEADLINE_SECONDS,
      terminationGracePeriodSeconds: 5,
      automountServiceAccountToken: false,
      securityContext: { fsGroup: AGENT_UID },
      ...podSchedulingSpec(cfg),
      // AI Pod 와 같은 이름 풀이 — 사이트에 따라 Google 등 바깥 주소를 hostAliases 로만 찾을 수 있다
      ...(cfg.hostAliases.length ? { hostAliases: cfg.hostAliases } : {}),
      containers: [
        {
          name: PROBE_CONTAINER,
          image: probe.image,
          command: ['/opt/genia/bin/model-probe'],
          securityContext: { runAsUser: AGENT_UID, runAsGroup: AGENT_UID, runAsNonRoot: true },
          // 네임스페이스 쿼터 승인을 위해 requests 를 둔다
          resources: { requests: { cpu: '100m', memory: '256Mi' } },
          volumeMounts: [
            { name: 'login-info', mountPath: '/run/genia/login-info', subPath: SECRET_LOGIN_INFO, readOnly: true },
            ...(ca ? [ca.mount] : []),
          ],
        },
      ],
      volumes: [{ name: 'login-info', secret: { secretName: probeName(probe.id) } }, ...(ca ? [ca.volume] : [])],
    },
  };
}

function probeLabels(id: number, locationId: number): Record<string, string> {
  return { [MANAGED_BY_KEY]: MANAGED_BY_VALUE, [LOCATION_LABEL]: String(locationId), [PROBE_LABEL]: String(id) };
}

/** id 는 리소스 이름·라벨이 되므로 양의 정수만 받는다. */
function assertPositive(n: number, what: string): void {
  if (!Number.isInteger(n) || n <= 0) throw new Error(`모델 받기 ${what} 가 양의 정수가 아닙니다: ${n}`);
}

/** 배열이 아닌 객체(null 제외)인지 — 종료 메시지 JSON 의 각 층을 읽기 전에 모양을 좁힌다. */
const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

/** `{error:"<코드>"}` 모양이면 그 코드(64자까지), 아니면 undefined. */
function errorCodeOf(parsed: unknown): string | undefined {
  if (!isRecord(parsed)) return undefined;
  const error = parsed.error;
  return typeof error === 'string' && error.length > 0 ? error.slice(0, REASON_MAX) : undefined;
}

/** 종료 메시지 문자열을 JSON 으로(앞뒤 공백은 뗀다) — 읽을 수 없으면 undefined. */
function parseJson(msg: string | undefined): unknown {
  if (!msg) return undefined;
  try {
    return JSON.parse(msg.trim());
  } catch {
    return undefined;
  }
}

/**
 * 종료 메시지를 결과로 읽는다. `{models:[…]}` 이고 id 가 있는 모델이 1개 이상이면 ok, `{error:c}` 면 그 코드(64자),
 * 그 밖(없음·JSON 아님·빈 목록·모양 다름)은 `parse`. 모델의 label 이 없으면 id 로 채우고, efforts 는 문자열 배열일 때만 싣는다.
 */
export function parseProbeMessage(msg: string | undefined): ModelProbeResultBody {
  const parsed = parseJson(msg);
  const code = errorCodeOf(parsed);
  if (code) return { ok: false, reason: code };
  const list = typeof parsed === 'object' && parsed !== null ? (parsed as { models?: unknown }).models : undefined;
  if (!Array.isArray(list)) return { ok: false, reason: 'parse' };
  const models: ProbeModelOption[] = [];
  for (const raw of list) {
    if (typeof raw !== 'object' || raw === null) continue;
    const { id, label, efforts } = raw as { id?: unknown; label?: unknown; efforts?: unknown };
    if (typeof id !== 'string' || id === '') continue;
    const model: ProbeModelOption = { id, label: typeof label === 'string' && label !== '' ? label : id };
    if (Array.isArray(efforts) && efforts.every((e) => typeof e === 'string')) model.efforts = efforts as string[];
    models.push(model);
  }
  if (models.length === 0) return { ok: false, reason: 'parse' };
  const usage = usageOf((parsed as { usage?: unknown }).usage);
  return usage ? { ok: true, models, usage } : { ok: true, models };
}

/** 0 이상 100 이하의 유한한 수인지 — 사용률(%)로 받을 수 있는 값. */
const isPercent = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v) && v >= 0 && v <= 100;

/** 서버가 Instant 로 읽으므로 agy_usage_json 과 같은 엄격한 UTC ISO-8601(Z 로 끝남)만 통과시킨다 — 날짜만·오프셋 시각은 버린다. */
const ISO_UTC = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?Z$/;
const isIso = (v: unknown): v is string => typeof v === 'string' && ISO_UTC.test(v) && !Number.isNaN(Date.parse(v));

/**
 * 사용량 창 하나를 고른다 — usedPercent 가 사용률이 아니면 창째 버리고(undefined), 선택 필드는 형식이 맞을 때만 싣는다.
 * 모르는 키는 싣지 않는다(서버 본문 검증이 400 으로 보고 전체를 막지 않게).
 */
function usageWindowOf(raw: unknown): ProbeUsageWindow | undefined {
  if (!isRecord(raw)) return undefined;
  const w = raw;
  if (!isPercent(w.usedPercent)) return undefined;
  const out: ProbeUsageWindow = { usedPercent: w.usedPercent };
  if (isIso(w.resetsAt)) out.resetsAt = w.resetsAt;
  if (isPercent(w.secondaryUsedPercent)) out.secondaryUsedPercent = w.secondaryUsedPercent;
  if (isIso(w.secondaryResetsAt)) out.secondaryResetsAt = w.secondaryResetsAt;
  return out;
}

/**
 * 종료 메시지의 usage 에서 5시간·주간 창을 고른다 — 받은 창은 그 값, 있었지만 버린 창은 빈 객체(Works 가 저장된 창을 지우지 않게, WP-3043 리뷰),
 * 없거나 null 인 창은 싣지 않는다. 받은 창이 하나도 없으면 undefined(사용량 실패는 모델 결과를 바꾸지 않는다).
 */
function usageOf(raw: unknown): ProbeUsage | undefined {
  if (!isRecord(raw)) return undefined;
  const usage: ProbeUsage = {};
  let kept = false;
  for (const key of ['fiveHour', 'weekly'] as const) {
    if (raw[key] === undefined || raw[key] === null) continue;
    const window = usageWindowOf(raw[key]);
    usage[key] = window ?? {};
    if (window) kept = true;
  }
  return kept ? usage : undefined;
}

/** 받기 Pod 의 컨테이너 상태 — 종료 컨테이너(없으면 첫 컨테이너). */
const probeContainerStatus = (pod: V1Pod) => containerStatusOf(pod, PROBE_CONTAINER);

/** 받기 Pod·Secret 의 받기 id 라벨 — runner 가 만든 리소스가 아니거나 라벨이 없으면 null. */
const probeIdOf = (o: KubernetesObject) => labeledId(o, PROBE_LABEL);

/**
 * 받기 Pod 를 읽어 「이제 올릴 결과」를 정한다 — 아직 끝나지 않았으면 undefined.
 * - Succeeded: 종료 메시지를 그대로 해석({@link parseProbeMessage}).
 * - Failed: 제한 시간 초과(status.reason DeadlineExceeded)는 `deadline`, 종료 메시지에 error 코드가 있으면 그것, 없으면 `failed`.
 * - 컨테이너가 시작한 지 120초를 넘겼는데도 안 끝났으면 `deadline`(시작 시각은 running·terminated 의 startedAt — 이미지 받기 시간은 세지 않는다).
 * - Pending 이고 이미지를 못 받는(ErrImagePull·ImagePullBackOff) 채 1분을 넘기면 `image`. 정상적으로 받는 중(ContainerCreating)은 실패가 아니다.
 * - 컨테이너를 만들 설정이 맞지 않으면(CreateContainerConfigError) 기다려도 낫지 않으니 바로 `config`.
 * - 배치되지 못한(PodScheduled=False·Unschedulable) 채 만든 지 3분을 넘기면 `unschedulable`(노드 추가를 기다릴 만큼) — 배치 전 Pod 에는 activeDeadlineSeconds 가 닿지 않아
 *   그냥 두면 Works 의 5분 시간 초과까지 사유 없이 남는다. 시작 시각은 creationTimestamp(PodScheduled 의 lastTransitionTime 은 다른 사유로
 *   Pending 이던 때부터일 수 있어 쓰지 않는다 — 어차피 만든 지 3분이면 짧은 받기에는 충분하다).
 */
function judgePod(pod: V1Pod, now: Date): ModelProbeResultBody | undefined {
  const message = probeContainerStatus(pod)?.state?.terminated?.message;
  switch (pod.status?.phase) {
    case 'Succeeded':
      return parseProbeMessage(message);
    case 'Failed': {
      if (pod.status.reason === 'DeadlineExceeded') return { ok: false, reason: 'deadline' };
      return { ok: false, reason: errorCodeOf(parseJson(message)) ?? 'failed' };
    }
    default: {
      const state = probeContainerStatus(pod)?.state;
      // 실행 시간 — 컨테이너가 실제로 시작한 때부터 잰다(Pod 시작부터 재면 큰 이미지를 받는 시간까지 먹는다)
      const started = state?.running?.startedAt ?? state?.terminated?.startedAt;
      const startedAt = toDate(started);
      if (startedAt && now.getTime() - startedAt.getTime() > PROBE_RUN_LIMIT_MS) return { ok: false, reason: 'deadline' };
      const waiting = state?.waiting?.reason;
      if (waiting === 'CreateContainerConfigError') return { ok: false, reason: REASON_CONFIG };
      const created = toDate(pod.metadata?.creationTimestamp);
      // 만든 시각을 모르면 기다림이 얼마나 됐는지 알 수 없어 판정하지 않는다(Works 의 5분 시간 초과가 어차피 끝낸다)
      const waitedAtLeast = (ms: number) => !!created && now.getTime() - created.getTime() >= ms;
      if (waiting && IMAGE_PULL_REASONS.has(waiting)) return waitedAtLeast(IMAGE_PULL_GRACE_MS) ? { ok: false, reason: 'image' } : undefined;
      const scheduled = podScheduledCondition(pod);
      if (scheduled?.status === 'False' && scheduled.reason === 'Unschedulable' && waitedAtLeast(UNSCHEDULABLE_GRACE_MS)) return { ok: false, reason: REASON_UNSCHEDULABLE };
      return undefined;
    }
  }
}

export interface ReconcileModelProbesInput {
  cluster: ClusterApi;
  works: WorksClient;
  /** 이번 회차에 받은 desired — modelProbes 가 없으면(옛 서버) 빈 목록으로 본다. */
  desired: { modelProbes?: RunnerModelProbe[]; locationId: number };
  /** 이번 회차 처음에 읽은 이 위치의 runner 리소스. */
  resources: ManagedResources;
  cfg: RunnerConfig;
  signal?: AbortSignal;
  log: Logger;
  now?: () => Date;
}

/**
 * 모델 목록 받기 한 회차 — 받기마다 독립이라 한 건이 실패해도 다른 건을 막지 않는다(끊김은 던진다).
 * (a) desired 에 있는데 Pod 가 없으면: 허용 밖 이미지는 `image`, 같은 이름의 남의 Pod·Secret 이 있으면 `conflict` 실패로 보고한다(원문을 받기 전에 본다).
 *     아니면 우리 Secret 이 없을 때만 원문을 받아(null=유효하지 않은 받기라 건너뜀) Secret 을 만들고 Pod 를 만든다 — Secret 이 이미 있으면(Pod 만들기가
 *     일시 오류로 실패한 뒤 등) 원문을 다시 받지 않고 Pod 만 만든다(받기 id 하나는 원문 한 판이다). 클러스터가 만들기를 거절하면 `rejected` 로 보고하고 치운다.
 * (b) Pod 가 끝났으면(또는 이미지를 못 받으면) 결과를 Works 에 올린 뒤에야 Pod·Secret 을 지운다 — 올리지 못하면 남겨 다음 회차에 다시 올린다
 *     (보고는 멱등 — 이미 끝난 받기는 서버가 204 로 받고 무시). 보고가 404 면 이 위치의 유효한 받기가 아니라 올릴 곳이 없으니 치운다.
 * (c) desired 에 없는 받기의 Pod·Secret 은 지운다(요청이 취소·시간 초과된 것).
 * 로그에는 받기 id·사유만 — 원문(payload)은 어디에도 남기지 않는다.
 * 돌려주는 값: 도는 중이거나 실패해 다시 봐야 하는 받기가 있으면 'wait'(15초), 없으면 undefined.
 */
export async function reconcileModelProbes(input: ReconcileModelProbesInput): Promise<Retry | undefined> {
  const { cluster, works, desired, resources, cfg, signal, log } = input;
  const now = input.now?.() ?? new Date();
  const wanted = new Map((desired.modelProbes ?? []).map((p) => [p.id, p]));
  const podById = new Map<number, V1Pod>();
  for (const pod of resources.pods) {
    const id = probeIdOf(pod);
    if (id !== null) podById.set(id, pod);
  }
  const secretIds = new Set<number>();
  for (const secret of resources.secrets) {
    const id = probeIdOf(secret);
    if (id !== null) secretIds.add(id);
  }

  let retry: Retry | undefined;
  /** 한 받기의 일 — 끊김이 아니면 실패를 로그만 남기고 다음 회차로 미룬다. */
  const guarded = async (id: number, what: string, work: () => Promise<Retry | undefined>): Promise<void> => {
    signal?.throwIfAborted();
    try {
      const r = await work();
      if (r) retry = r;
    } catch (e) {
      if (signal?.aborted) throw e;
      log.warn(`모델 목록 받기 ${what} 실패 — 다음 조정 때 다시 합니다`, { probeId: id, error: e instanceof Error ? e.message : String(e) });
      retry = 'wait';
    }
  };
  /** Pod 를 먼저(Secret 을 쥔 채 도는 일이 없게), 이어 Secret 을 지운다 — 없거나 이미 지우는 중인 Pod 는 건너뛰고 없는 리소스(404)는 cluster.delete 가 조용히 넘긴다. */
  const removeResources = async (id: number): Promise<void> => {
    // 이미 지우는 중인 Pod 는 가는 길이라 다시 지우지 않는다
    const pod = podById.get(id);
    if (pod && !pod.metadata?.deletionTimestamp) await cluster.delete('Pod', probeName(id), signal);
    if (secretIds.has(id)) await cluster.delete('Secret', probeName(id), signal);
  };

  // (c) 요청이 사라진 받기의 리소스 — 지우는 중인 Pod 는 removeResources 가 건너뛴다
  for (const id of new Set([...podById.keys(), ...secretIds])) {
    if (wanted.has(id)) continue;
    await guarded(id, '정리', async () => {
      await removeResources(id);
      log.info('요청이 사라진 모델 목록 받기 리소스를 지웠습니다', { probeId: id });
      return undefined;
    });
  }

  for (const probe of wanted.values()) {
    await guarded(probe.id, '처리', async () => {
      const pod = podById.get(probe.id);
      if (!pod) {
        // (a) 새 받기 — 허용 밖 이미지에는 로그인 원문을 보내지 않는다(에이전트 이미지와 같은 규칙)
        if (!isAllowedImage(probe.image, cfg.allowedImagePrefixes)) {
          log.warn('허용되지 않은 이미지라 모델 목록 받기를 하지 않습니다', { probeId: probe.id });
          await reportAndClean(probe.id, { ok: false, reason: 'image' });
          return undefined;
        }
        // 같은 이름의 남의 리소스(runner 라벨 없음·다른 위치) — 덮어쓰면 남의 Secret 에 토큰을 넣고 치울 때 지우게 되니 만들지 않는다(절대 규칙).
        // podById·secretIds 는 이 위치의 runner 리소스만 담으므로, 거기 없는데 이름이 있으면 남의 것이다. 원문을 받기 전에 본다.
        const name = probeName(probe.id);
        const ownSecret = secretIds.has(probe.id);
        // 두 조회는 서로 기대지 않아 함께 낸다(새 받기 하나에 k8s 왕복 한 번 분량)
        const [foreignSecret, foreignPod] = await Promise.all([
          ownSecret ? false : cluster.exists('Secret', name, signal),
          cluster.exists('Pod', name, signal),
        ]);
        const foreign = foreignSecret || foreignPod;
        if (foreign) {
          log.warn('같은 이름의 다른 리소스가 있어 모델 목록 받기를 하지 않습니다', { probeId: probe.id, name });
          await reportAndClean(probe.id, { ok: false, reason: REASON_CONFLICT });
          return undefined;
        }
        try {
          if (!ownSecret) {
            const secret = await works.getModelProbeSecret(probe.id, signal);
            if (!secret) {
              // 유효한 받기가 아니다(다른 위치·끝남·시간 초과·원문 바뀜) — 그만둔다
              log.info('유효하지 않은 모델 목록 받기라 건너뜁니다', { probeId: probe.id });
              return undefined;
            }
            await cluster.apply(buildProbeSecret(probe, desired.locationId, cfg, secret.payload), signal);
            // 이제 우리 Secret 이다 — 뒤 Pod 만들기가 거절돼 치울 때 함께 지우게 적어 둔다(토큰을 남기지 않게)
            secretIds.add(probe.id);
          }
          await cluster.apply(buildProbePod(probe, desired.locationId, cfg), signal);
        } catch (e) {
          // 거절(쿼터·PodSecurity·검증)은 다시 보내도 같은 답이라 15초마다 되풀이하지 않고 바로 실패로 끝낸다. 일시 오류는 guarded 가 다음 회차로 미룬다
          if (!(e instanceof ClusterError && e.rejected) || signal?.aborted) throw e;
          log.warn('클러스터가 모델 목록 받기 리소스 만들기를 거절했습니다', { probeId: probe.id, error: e.message });
          await reportAndClean(probe.id, { ok: false, reason: REASON_REJECTED });
          return undefined;
        }
        log.info('모델 목록 받기 Pod 를 만들었습니다', { probeId: probe.id });
        return 'wait';
      }
      // 지우는 중인 Pod 는 사라질 때까지 둔다 — 같은 이름으로 다시 만들면 충돌한다
      if (pod.metadata?.deletionTimestamp) return 'wait';
      // (b) 끝났는가
      const outcome = judgePod(pod, now);
      if (!outcome) return 'wait';
      await reportAndClean(probe.id, outcome);
      return undefined;
    });
  }
  return retry;

  /** 결과를 올리고(성공해야) 리소스를 지운다. 404 는 올릴 곳이 없는 받기라 올리지 못한 채 지운다. */
  async function reportAndClean(id: number, outcome: ModelProbeResultBody): Promise<void> {
    try {
      await works.putModelProbeResult(id, outcome, signal);
    } catch (e) {
      if (!(e instanceof WorksHttpError && e.status === 404)) throw e;
      log.warn('Works 가 모델 목록 받기를 유효하지 않다고 해 결과를 올리지 않고 지웁니다', { probeId: id });
    }
    await removeResources(id);
    log.info('모델 목록 받기를 마쳤습니다', { probeId: id, ok: outcome.ok, ...(outcome.ok ? { models: outcome.models.length, usage: !!outcome.usage } : { reason: outcome.reason }) });
  }
}
