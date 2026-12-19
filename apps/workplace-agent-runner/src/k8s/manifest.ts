// AI 한 명의 Pod·PVC·ConfigMap·Secret 모양 — docs/integrations/agent-pod-contract.md 를 그대로 옮긴 순수 함수.
// 작업 공간 이미지(WP-1252)의 엔트리포인트가 같은 계약을 읽으므로 이름·경로·env 를 바꾸면 두 쪽을 함께 바꾼다.
import type {
  KubernetesObject,
  V1ConfigMap,
  V1Container,
  V1EnvVar,
  V1PersistentVolumeClaim,
  V1Pod,
  V1PodSpec,
  V1ResourceRequirements,
  V1Secret,
  V1Volume,
  V1VolumeMount,
} from '@kubernetes/client-node';
import type { RunnerConfig } from '../config.js';
import {
  DIND_GC_CRITICAL_COOLDOWN_SECONDS,
  DIND_GC_CRITICAL_PERCENT,
  DIND_GC_FAST_INTERVAL_SECONDS,
  DIND_GC_IMAGE_COOLDOWN_SECONDS,
  DIND_GC_INTERVAL_SECONDS,
  DIND_GC_SCRIPT,
} from './dind-gc.js';
import type { RunnerDesiredAgent, RunnerSidecar } from '../works/client.js';

/** runner 가 만든 리소스 표시 — 이 라벨이 없는 리소스는 만지지도 지우지도 않는다. */
export const MANAGED_BY_KEY = 'app.kubernetes.io/managed-by';
export const MANAGED_BY_VALUE = 'genia-agent-runner';
export const MANAGED_SELECTOR = `${MANAGED_BY_KEY}=${MANAGED_BY_VALUE}`;
export const AGENT_LABEL = 'genia.works/agent';
export const LOCATION_LABEL = 'genia.works/location';
export const GENERATION_LABEL = 'genia.works/generation';

/** Pod 라벨의 generation — 없거나 숫자가 아니면 null(다른 generation 으로 보아 applyNow 규칙을 따른다). */
export function podGeneration(pod: KubernetesObject): number | null {
  const g = pod.metadata?.labels?.[GENERATION_LABEL];
  return g !== undefined && /^\d+$/.test(g) ? Number(g) : null;
}

/** Secret 어노테이션 — runner 가 재시작해도 「이미 받은 키」를 아는 유일한 기록. */
export const ANN_AGENT_KEY_ID = 'genia.works/agent-key-id';
export const ANN_AGENT_KEY_ROTATE_AFTER = 'genia.works/agent-key-rotate-after';
/** Secret 에는 받은 모델 연결 version, Pod 에는 만들 때 넣은 version — 둘이 다르면 Pod 를 다시 만든다(토큰이 env 로 고정되므로). */
export const ANN_CLAUDE_VERSION = 'genia.works/claude-version';
/**
 * 로그인 정보(WP-1296, Gen:iA·ChatGPT) — Secret 에는 받은 login version, Pod 에는 만들 때 넣은 version. 둘이 다르면 Pod 를 다시 만든다
 * (이미지가 Pod 시작 때 파일을 시딩하므로 — 모델 연결과 같은 이유).
 */
export const ANN_LOGIN_VERSION = 'genia.works/login-version';
/**
 * 로그인 정보 내용 변경 번호(WP-1450) — Secret 에만 적는다(Pod 어노테이션·Pod 교체 조건에는 쓰지 않는다).
 * 서버가 같은 계정의 로그인을 갱신하면 login version 은 그대로고 이 번호만 올라, runner 는 Secret 의 login-info 만 새로 받는다
 * (Pod 는 subPath 로 마운트하므로 떠 있는 Pod 는 못 본다 — 다시 만들어질 때 새 값으로 시딩되게 하는 용도).
 */
export const ANN_LOGIN_REVISION = 'genia.works/login-revision';
/**
 * 저장소 토큰(WP-1268) — Secret 에는 받은 repos version, Pod 에는 만들 때 넣은 version. 둘이 다르면 Pod 를 다시 만든다
 * (작업 공간 이미지가 Pod 시작 때 gh 로그인을 해 고정되므로 — Claude 모델 연결과 같은 이유).
 */
export const ANN_REPOS_VERSION = 'genia.works/repos-version';
/** Secret 에 적는 토큰 호스트 목록(`GITHUB:github.com,GITLAB:gitlab.iacloud.kr`, 원문 없음) — Pod 를 만들 때 볼륨 items 를 이것으로 만든다. */
export const ANN_REPO_HOSTS = 'genia.works/repo-hosts';
/**
 * Secret 에 적는 작업 디스크 노드(hostPath 방식, WP-1270) — 처음 뜬 Pod 의 spec.nodeName. Secret 은 켜져 있는 동안 남고
 * 끄면 지워지므로, 다시 시작(generation·모델 연결 교체)해도 같은 노드·같은 작업 폴더를 쓰고, 끄고 켜면 새로 고른다.
 */
export const ANN_WORK_NODE = 'genia.works/work-node';
/**
 * Pod 에 적는 ServiceAccount(WP-2135) — 만들 때 붙인 이름. 설정(`AGENT_SERVICE_ACCOUNTS`)의 것과 다르면(없음 ↔ 값 포함) Pod 를 다시 만든다.
 * Helm 값만 바뀌면 runner 가 재시작될 뿐 desired generation 은 그대로라, 이 기록이 없으면 떠 있는 Pod 가 옛 권한을 계속 쥔다.
 */
export const ANN_SERVICE_ACCOUNT = 'genia.works/service-account';
/**
 * Pod 에 적는 디스크 요청 안전판 표식(WP-2359) — 값이 `skipped` 면 이 Pod 는 ephemeral-storage request 와 퍼뜨리기 없이 만들어졌다.
 * 노드에 고정된 Pod 가 디스크 예산 부족으로 Pending 일 때 요청 없이 다시 만들어, 표식으로 그 사실을 남긴다.
 */
export const ANN_DISK_REQUEST = 'genia.works/disk-request';
/** 디스크 예약에 쓰는 쿠버네티스 자원 이름 — manifest 가 넣고 plan 이 알아보는 값을 한곳에 둔다(WP-2359). */
export const EPHEMERAL_STORAGE = 'ephemeral-storage';
export const DISK_REQUEST_SKIPPED = 'skipped';
/** ServiceAccount 토큰을 꽂는 자리 — kubectl·client 라이브러리의 클러스터 안 설정이 찾는 표준 경로. */
export const SERVICE_ACCOUNT_MOUNT = '/var/run/secrets/kubernetes.io/serviceaccount';
/** 투영 토큰 수명(초) — kubelet 이 만료 전에 갈아 끼운다. 쿠버네티스 기본 자동 마운트와 같은 1시간. */
const SERVICE_ACCOUNT_TOKEN_SECONDS = 3600;

/** Secret 데이터 키. */
export const SECRET_AGENT_KEY = 'agent-key';
export const SECRET_CLAUDE_TOKEN = 'claude-token';
/** 로그인 정보(auth.json 내용) Secret 키 — Pod 에 `/run/genia/login-info` 파일로 꽂는다. */
export const SECRET_LOGIN_INFO = 'login-info';
/** 저장소 토큰 Secret 키 접두어 — 키는 `repo-<kind 소문자>-<host>`. */
export const SECRET_REPO_PREFIX = 'repo-';

export type RepoKind = 'GITHUB' | 'GITLAB';

/** 저장소 토큰의 Secret 데이터 키. */
export const repoSecretKey = (kind: RepoKind, host: string) => `${SECRET_REPO_PREFIX}${kind.toLowerCase()}-${host}`;

/** `repo-hosts` 어노테이션 값 — 원문 없이 kind:host 만, 순서를 고정해 같은 집합이면 같은 문자열. */
export function formatRepoHosts(tokens: { kind: RepoKind; host: string }[]): string {
  return tokens
    .map((t) => `${t.kind}:${t.host}`)
    .sort()
    .join(',');
}

/** `repo-hosts` 어노테이션을 읽는다 — 모양이 어긋난 항목은 건너뛴다. */
export function parseRepoHosts(value: string | undefined): { kind: RepoKind; host: string }[] {
  const out: { kind: RepoKind; host: string }[] = [];
  for (const part of (value ?? '').split(',')) {
    const [kind, host] = part.split(':');
    if ((kind === 'GITHUB' || kind === 'GITLAB') && host) out.push({ kind, host });
  }
  return out;
}

/** Pod 에 넣는 저장소 토큰 정보 — Secret 의 repos version(문자열)과 repo-hosts 어노테이션 값. */
export interface RepoMount {
  version?: string;
  hosts?: string;
}

/** agent 컨테이너 사용자 — 작업 공간 이미지의 agent 사용자와 같은 UID/GID. */
export const AGENT_UID = 1001;
const DIND_SOCKET_DIR = '/dind';

export const podName = (agentUserId: number) => `agent-${agentUserId}`;
export const pvcName = (agentUserId: number) => `agent-${agentUserId}-work`;
export const secretName = (agentUserId: number) => `agent-${agentUserId}`;
export const configMapName = (agentUserId: number) => `agent-${agentUserId}`;
/**
 * 일회성 Pod(정리·모델 목록 받기)가 쓰는 배치·이미지 받기 설정 — 설정에 값이 있을 때만 싣는다(nodeSelector·tolerations·imagePullSecrets).
 * `pinned` 는 Pod 가 nodeName 으로 이미 노드에 못 박혀 있다는 뜻 — 그러면 nodeSelector 는 싣지 않는다(정리 Pod 는 폴더가 있는 그 노드에 바로 간다).
 */
export function podSchedulingSpec(cfg: RunnerConfig, opts: { pinned?: boolean } = {}): Partial<Pick<V1PodSpec, 'nodeSelector' | 'tolerations' | 'imagePullSecrets'>> {
  return {
    ...(!opts.pinned && Object.keys(cfg.nodeSelector).length ? { nodeSelector: cfg.nodeSelector } : {}),
    ...(cfg.tolerations.length ? { tolerations: cfg.tolerations } : {}),
    ...(cfg.imagePullSecrets.length ? { imagePullSecrets: cfg.imagePullSecrets.map((name) => ({ name })) } : {}),
  };
}

/**
 * 추가 CA(WP-1276) 마운트 — 설정에 ConfigMap 이 있으면 그 `ca.crt` 를 `/run/genia/ca` 폴더째 꽂는 마운트·볼륨, 없으면 undefined.
 * AI Pod 와 모델 목록 받기 Pod(WP-3014)가 같은 규칙으로 꽂게 한 곳에 둔다 — 이미지가 이 경로를 시스템 CA 와 합친다(lib.sh setup_ca).
 */
export function caBundle(cfg: RunnerConfig): { mount: V1VolumeMount; volume: V1Volume } | undefined {
  if (!cfg.caConfigMap) return undefined;
  return {
    mount: { name: 'ca-bundle', mountPath: '/run/genia/ca', readOnly: true },
    volume: { name: 'ca-bundle', configMap: { name: cfg.caConfigMap, items: [{ key: 'ca.crt', path: 'ca.crt' }] } },
  };
}

/** hostPath 방식의 노드 쪽 작업 폴더 — `<상위 폴더>/agent-<id>`. */
export const workHostDir = (base: string, agentUserId: number) => `${base}/agent-${agentUserId}`;

/** desired 의 위치·주소 값 — 모든 AI 에 공통. */
export interface AgentContext {
  locationId: number;
  apiUrl: string;
  mcpUrl: string;
}

/** 네 리소스 공통 라벨. */
export function baseLabels(agentUserId: number, locationId: number): Record<string, string> {
  return {
    [MANAGED_BY_KEY]: MANAGED_BY_VALUE,
    [AGENT_LABEL]: String(agentUserId),
    [LOCATION_LABEL]: String(locationId),
  };
}

/**
 * agent 컨테이너 requests 기본값 — 템플릿에 값이 없을 때. 네임스페이스 ResourceQuota(requests.cpu/memory)가 켜져 있으면
 * requests 없는 컨테이너가 하나라도 있는 Pod 는 승인에서 거절되므로 늘 채운다(계약 문서 「자원」).
 */
const AGENT_DEFAULT_REQUESTS = { cpu: '1', memory: '2Gi' };
/** dind 가 아닌 사이드카 requests 기본값 — 템플릿에 사이드카 자원 칸이 없어 작게 잡는다. */
const SIDECAR_DEFAULT_REQUESTS = { cpu: '100m', memory: '128Mi' };

/**
 * hostPath 작업 폴더 주인 맞추기(init 컨테이너) — kubelet 이 DirectoryOrCreate 로 만든 폴더는 root 소유이고 fsGroup 도
 * hostPath 에는 적용되지 않아, agent(1001)가 쓸 수 있게 폴더 자체만 넘긴다(안의 파일은 agent 가 만든 것이라 이미 1001).
 * 이어서 폴더에 소유한 위치 id 를 `.genia-location` 파일로 적는다(Pod 가 뜰 때마다 덮어쓴다) — 위치가 다른 runner 가 같은 노드·같은 hostPath 를
 * 나눠 쓸 때, 옛 위치의 정리 Pod 가 AI 가 옮겨 가 지금 쓰는 폴더를 지우지 않도록 정리 Pod 가 이 표시와 견준다(leftover.ts SWEEP_SCRIPT).
 * 표시는 안전망이라 못 적어도 init 이 실패하면 안 된다 — 같은 이름의 디렉터리 등이 있으면 먼저 지우고, 그래도 쓰기에 실패하면 무시한다(표시가 없으면 정리 Pod 가 지금까지처럼 지운다).
 * 위치 id 는 셸 문자열에 끼워 넣지 않고 인자($1)로 넘긴다. 작업 공간 이미지를 그대로 써서 허용 이미지 밖의 것을 띄우지 않는다.
 */
function workOwnerContainer(image: string, locationId: number): V1Container {
  if (!Number.isInteger(locationId) || locationId <= 0) throw new Error(`위치 id 가 양의 정수가 아닙니다: ${locationId}`);
  return {
    name: 'work-owner',
    image,
    command: ['sh', '-c', `chown ${AGENT_UID}:${AGENT_UID} /work && { rm -rf -- /work/.genia-location; printf %s "$1" > /work/.genia-location || true; }`, 'work-owner', String(locationId)],
    securityContext: { runAsUser: 0, runAsGroup: 0, runAsNonRoot: false },
    resources: { requests: { ...SIDECAR_DEFAULT_REQUESTS } },
    volumeMounts: [{ name: 'work', mountPath: '/work' }],
  };
}

/**
 * 템플릿 자원 → requests/limits. requests 는 늘 cpu·memory 둘 다 둔다(쿼터 승인):
 * 템플릿 request → 없으면 템플릿 limit(기본값이 limit 보다 커 검증에 걸리지 않게) → 없으면 기본값. limits 는 템플릿에 있을 때만.
 */
function resourcesOf(agent: RunnerDesiredAgent): V1ResourceRequirements {
  const r = agent.resources ?? {};
  const limits: Record<string, string> = {};
  if (r.cpuLimit) limits.cpu = r.cpuLimit;
  if (r.memoryLimit) limits.memory = r.memoryLimit;
  const out: V1ResourceRequirements = {
    requests: {
      cpu: r.cpuRequest || r.cpuLimit || AGENT_DEFAULT_REQUESTS.cpu,
      memory: r.memoryRequest || r.memoryLimit || AGENT_DEFAULT_REQUESTS.memory,
    },
  };
  if (Object.keys(limits).length) out.limits = limits;
  return out;
}

/**
 * 템플릿 sidecar 한 개 → 컨테이너. 이름이 dind 면 계약의 고정 배선(소켓·그룹·저장소)과 위치 값 자원(DIND_RESOURCES)을 붙인다.
 * 다른 사이드카도 쿼터에 걸리지 않게 작은 requests 를 둔다.
 */
function sidecarContainer(s: RunnerSidecar, cfg: RunnerConfig): V1Container {
  if (s.name === 'dind') {
    return {
      name: 'dind',
      image: s.image,
      securityContext: { privileged: true },
      resources: structuredClone(cfg.dindResources),
      args: [`--host=unix://${DIND_SOCKET_DIR}/docker.sock`, `--group=${AGENT_UID}`],
      env: [{ name: 'DOCKER_TLS_CERTDIR', value: '' }],
      volumeMounts: [
        { name: 'dind-storage', mountPath: '/var/lib/docker' },
        { name: 'dind-socket', mountPath: DIND_SOCKET_DIR },
      ],
    };
  }
  return {
    name: s.name,
    image: s.image,
    securityContext: { privileged: s.privileged === true },
    resources: { requests: { ...SIDECAR_DEFAULT_REQUESTS } },
  };
}

/** runner 가 넣는 DinD 정리 컨테이너 이름 — 템플릿 사이드카와 겹치면 넣지 않는다. */
const DIND_GC_NAME = 'dind-gc';
/** dind-gc 자원 — 대부분 잠들어 있어 쿼터에 걸리지 않을 만큼 작은 requests, du·docker CLI 가 넘치지 않게 메모리만 묶는다. */
const DIND_GC_RESOURCES: V1ResourceRequirements = { requests: { cpu: '10m', memory: '32Mi' }, limits: { memory: '128Mi' } };

/**
 * dind 가 있으면 함께 넣는 정리 컨테이너(WP-1581) — DinD 저장 공간이 상한의 일정 비율을 넘으면 쓰지 않는 것을 지운다.
 * 이미지는 dind 의 것을 다시 쓴다(docker CLI 포함, 이미지 허용 목록 그대로). 특권 없이 소켓으로 이 Pod 의 DinD 에만 닿는다.
 * 사용량은 저장 볼륨을 읽기 전용으로 꽂아 du 로 잰다(스크립트·근거는 dind-gc.ts).
 */
function dindGcContainer(dindImage: string, cfg: RunnerConfig): V1Container {
  const thresholdKib = Math.floor((cfg.dindStorageLimitKib * cfg.dindGcThresholdPercent) / 100);
  return {
    name: DIND_GC_NAME,
    image: dindImage,
    command: ['sh', '-c', DIND_GC_SCRIPT],
    // du 가 root 전용(0700) 레이어 폴더까지 읽어야 사용량이 맞는다 — 이미지 기본 USER 에 기대지 않고 root 로 못 박는다.
    // AppArmor 는 agent 컨테이너와 같은 이유(Ubuntu 26.04 노드 기본 프로필이 같은 컨테이너 안 kill 을 막음)로 끈다.
    securityContext: { privileged: false, runAsUser: 0, appArmorProfile: { type: 'Unconfined' } },
    env: [
      { name: 'DOCKER_HOST', value: `unix://${DIND_SOCKET_DIR}/docker.sock` },
      { name: 'DIND_GC_THRESHOLD_KIB', value: String(thresholdKib) },
      // 위급선 — 임계값보다 낮아지지 않게(임계 비율을 90 이상으로 둔 경우)
      { name: 'DIND_GC_CRITICAL_KIB', value: String(Math.max(thresholdKib, Math.floor((cfg.dindStorageLimitKib * DIND_GC_CRITICAL_PERCENT) / 100))) },
      { name: 'DIND_GC_INTERVAL_SECONDS', value: String(DIND_GC_INTERVAL_SECONDS) },
      { name: 'DIND_GC_FAST_INTERVAL_SECONDS', value: String(DIND_GC_FAST_INTERVAL_SECONDS) },
      { name: 'DIND_GC_IMAGE_COOLDOWN_SECONDS', value: String(DIND_GC_IMAGE_COOLDOWN_SECONDS) },
      { name: 'DIND_GC_CRITICAL_COOLDOWN_SECONDS', value: String(DIND_GC_CRITICAL_COOLDOWN_SECONDS) },
    ],
    resources: structuredClone(DIND_GC_RESOURCES),
    volumeMounts: [
      { name: 'dind-socket', mountPath: DIND_SOCKET_DIR },
      { name: 'dind-storage', mountPath: '/dind-storage', readOnly: true },
    ],
  };
}

/** config.json — 엔트리포인트가 읽는 AI·Works·템플릿 정보. config·plugins 는 desired 그대로. */
function configJson(agent: RunnerDesiredAgent, ctx: AgentContext): string {
  return JSON.stringify(
    {
      agent: {
        userId: agent.agentUserId,
        username: agent.username,
        tenantId: agent.tenantId,
        generation: agent.generation,
      },
      works: { apiUrl: ctx.apiUrl, mcpUrl: ctx.mcpUrl },
      template: { name: agent.templateName, version: agent.templateVersion },
      config: agent.config ?? {},
      plugins: agent.plugins ?? [],
    },
    null,
    2,
  );
}

/** buildAgentResources 의 선택 입력. */
export interface BuildAgentOptions {
  /** 지금 Secret 에 든 모델 연결 version — Pod 어노테이션에 적어 두고, 나중에 Secret 의 것과 다르면 Pod 를 다시 만든다. */
  claudeVersion?: string;
  /** 지금 Secret 에 든 로그인 정보 version — 있으면 `/run/genia/login-info` 마운트·env·Pod 어노테이션을 넣고, 나중에 Secret 의 것과 다르면 Pod 를 다시 만든다. */
  loginVersion?: string;
  /** hostPath 방식에서 Secret 에 적어 둔 작업 디스크 노드 — 있으면 그 노드에만 뜨게 고정한다. */
  workNode?: string;
  /** Secret 의 저장소 토큰 기록 — version 은 Pod 어노테이션으로, hosts 는 볼륨 repo-tokens 의 items 로 옮긴다(호스트가 없으면 볼륨·마운트 없음). */
  repos?: RepoMount;
  /** 이 AI 의 작업 디스크 방식 — 없으면 설정(cfg.workDiskType). 설정은 hostPath 인데 pvc 로 설치된 AI 를 이어 가는 때 pvc 로 넘긴다. */
  workDisk?: 'pvc' | 'hostPath';
  /** true 면 디스크 요청값(ephemeral-storage request)·노드 퍼뜨리기를 넣지 않고 Pod 어노테이션 `disk-request=skipped` 만 남긴다(설정에 diskRequest 가 있을 때만). */
  skipDiskRequest?: boolean;
  /**
   * 정리를 포기한 AI(WP-3015 리뷰 2·6)의 옛 노드 — 그 노드에는 앉지 않게 한다. 반쯤 지워진 옛 작업 폴더가 남아 있어, 같은
   * hostPath 경로(`<base>/agent-<id>`)를 그대로 쓰면 깨진 폴더를 재사용한다. `workNode`(고정)가 있으면 고정이 이긴다 — 둘을 함께
   * 넣으면 모순된 친화로 영영 스케줄링되지 않는다(고정된 AI 는 정의상 옛 노드에만 뜰 수 있다).
   */
  excludeNode?: string;
}

/**
 * AI 한 명의 Pod·PVC·ConfigMap. Secret 은 원문이 필요해 따로({@link buildAgentSecret}).
 * 모든 객체에 apiVersion·kind·namespace 를 채운다 — server-side apply 가 이 값으로 경로를 정한다.
 * claudeVersion 은 지금 Secret 에 든 모델 연결 version — Pod 어노테이션에 적어 두고, 나중에 Secret 의 것과 다르면 Pod 를 다시 만든다.
 * pvc 는 pvc 방식에서만 돌려준다.
 */
export function buildAgentResources(
  agent: RunnerDesiredAgent,
  ctx: AgentContext,
  cfg: RunnerConfig,
  opts: BuildAgentOptions = {},
): { pod: V1Pod; pvc?: V1PersistentVolumeClaim; configMap: V1ConfigMap } {
  const { claudeVersion, loginVersion, workNode, repos = {} } = opts;
  const hostPathDisk = (opts.workDisk ?? cfg.workDiskType) === 'hostPath';
  const id = agent.agentUserId;
  const labels = baseLabels(id, ctx.locationId);
  const hasClaude = agent.secrets.some((s) => s.name === 'claude');
  // 디스크 요청 켜짐 — 설정에 값이 있고 안전판(skipDiskRequest)이 꺼져 있을 때만(값은 agent 의 작업 폴더 예산)
  const configuredDiskWork = cfg.diskRequest?.work;
  // 디스크 예약 기능 자체가 켜진 설정인가 — Pod 별 안전판(skipDiskRequest)과 무관하다
  const diskFeature = configuredDiskWork !== undefined;
  const diskWork = opts.skipDiskRequest ? undefined : configuredDiskWork;
  const diskOn = diskWork !== undefined;
  const sidecars = agent.sidecars ?? [];
  const dindSidecar = sidecars.find((s) => s.name === 'dind');
  // 템플릿이 이미 같은 이름을 쓰면 넣지 않는다 — 이름이 겹치면 API 서버가 Pod 를 거절한다
  const gcContainers =
    dindSidecar && !sidecars.some((s) => s.name === DIND_GC_NAME) ? [dindGcContainer(dindSidecar.image, cfg)] : [];

  const env: V1EnvVar[] = [
    { name: 'GENIA_AGENT_NAME', value: agent.username },
    { name: 'GENIA_AGENT_GENERATION', value: String(agent.generation) },
    // WP-1968 — Pod 자체 uid 를 downward API 로 싣는다: 옛/새 Pod 를 시계가 아니라 정체로 가르게 하려고
    { name: 'GENIA_AGENT_POD_UID', valueFrom: { fieldRef: { fieldPath: 'metadata.uid' } } },
    { name: 'GENIA_WORKS_TENANT', value: String(agent.tenantId) },
    { name: 'GENIA_WORKS_API_URL', value: ctx.apiUrl },
    { name: 'GENIA_WORKS_MCP_URL', value: ctx.mcpUrl },
  ];
  // dind 가 있을 때만 — 없는 Pod(배포용 템플릿, WP-2146)에 넣으면 엔트리포인트가 오지 않을 소켓을 60초 기다린다
  if (dindSidecar) env.push({ name: 'DOCKER_HOST', value: `unix://${DIND_SOCKET_DIR}/docker.sock` });
  if (hasClaude) {
    // optional — 연결이 지워져 키가 없어도 Pod 는 뜬다(모델만 못 부름)
    env.push({
      name: 'CLAUDE_CODE_OAUTH_TOKEN',
      valueFrom: { secretKeyRef: { name: secretName(id), key: SECRET_CLAUDE_TOKEN, optional: true } },
    });
  }

  // 파일마다 subPath 로 붙인다 — /run/genia 디렉터리는 이미지 쪽에 두고, 세 파일만 읽기 전용으로 꽂는다.
  const volumeMounts: V1VolumeMount[] = [
    { name: 'genia-config', mountPath: '/run/genia/config.json', subPath: 'config.json', readOnly: true },
    { name: 'agent-secret', mountPath: '/run/genia/agent-key', subPath: SECRET_AGENT_KEY, readOnly: true },
    { name: 'work', mountPath: '/work' },
    { name: 'dind-socket', mountPath: DIND_SOCKET_DIR },
  ];
  const volumes: V1Volume[] = [
    { name: 'genia-config', configMap: { name: configMapName(id) } },
    { name: 'agent-secret', secret: { secretName: secretName(id) } },
    hostPathDisk
      ? { name: 'work', hostPath: { path: workHostDir(cfg.workHostPath, id), type: 'DirectoryOrCreate' } }
      : { name: 'work', persistentVolumeClaim: { claimName: pvcName(id) } },
    { name: 'dind-socket', emptyDir: {} },
  ];
  // 로그인 정보(WP-1296) — Secret 에 version 이 있을 때만 꽂는다. 이미지가 Pod 시작 때 version 표식을 보고 시딩한다(계약 문서 「로그인 정보」)
  if (loginVersion) {
    env.push({ name: 'GENIA_LOGIN_VERSION', value: loginVersion });
    volumeMounts.push({ name: 'agent-secret', mountPath: '/run/genia/login-info', subPath: SECRET_LOGIN_INFO, readOnly: true });
  }
  // 저장소 토큰 — 호스트마다 `<kind 소문자>/<host>` 파일. 이미지가 폴더를 훑어 gh 로그인한다(계약 문서 「저장소 토큰」)
  const repoHosts = parseRepoHosts(repos.hosts);
  if (repoHosts.length) {
    volumeMounts.push({ name: 'repo-tokens', mountPath: '/run/genia/repo-tokens', readOnly: true });
    volumes.push({
      name: 'repo-tokens',
      secret: {
        secretName: secretName(id),
        items: repoHosts.map((h) => ({ key: repoSecretKey(h.kind, h.host), path: `${h.kind.toLowerCase()}/${h.host}` })),
      },
    });
  }
  // 쿠버네티스 API 권한(WP-2135) — 허용 목록에 든 AI 만. 자동 마운트는 끈 채 agent 컨테이너에만 투영 볼륨으로 꽂는다 —
  // automount 를 켜면 dind·dind-gc·사이드카에도 토큰이 들어가 특권 dind 를 통해서도 권한이 새어 나간다.
  // (토큰 파일은 노드의 kubelet 폴더에도 있어 같은 노드의 다른 특권 dind 까지 막지는 못한다 — 노드 격리는 위치·노드 배치의 몫.)
  // 토큰·CA·네임스페이스는 kubectl 의 클러스터 안 설정이 읽는 표준 경로·파일 이름 그대로 둔다.
  const serviceAccount = cfg.serviceAccounts[id];
  if (serviceAccount) {
    volumeMounts.push({ name: 'service-account', mountPath: SERVICE_ACCOUNT_MOUNT, readOnly: true });
    volumes.push({
      name: 'service-account',
      projected: {
        sources: [
          { serviceAccountToken: { path: 'token', expirationSeconds: SERVICE_ACCOUNT_TOKEN_SECONDS } },
          { configMap: { name: 'kube-root-ca.crt', items: [{ key: 'ca.crt', path: 'ca.crt' }] } },
          { downwardAPI: { items: [{ path: 'namespace', fieldRef: { fieldPath: 'metadata.namespace' } }] } },
        ],
      },
    });
  }
  // 추가 CA(WP-1276) — 위치에 둔 ConfigMap 의 ca.crt 를 폴더째 꽂는다. 이미지가 시스템 CA 와 합친다(계약 문서 「추가 CA」).
  const ca = caBundle(cfg);
  if (ca) {
    volumeMounts.push(ca.mount);
    volumes.push(ca.volume);
  }
  if (dindSidecar) volumes.push({ name: 'dind-storage', emptyDir: { sizeLimit: cfg.dindStorageLimit } });

  // 배치 예약용 ephemeral-storage request — hostPath 방식의 작업 폴더만 agent 가 노드 디스크를 쓰므로 그때만 agent 에 넣는다
  const agentResources = resourcesOf(agent);
  if (diskWork !== undefined && hostPathDisk) {
    agentResources.requests = { ...agentResources.requests, [EPHEMERAL_STORAGE]: diskWork };
  }
  // dind 는 emptyDir 상한만큼 노드 디스크를 쓴다 — cfg.dindResources 는 건드리지 않고 복사본(structuredClone 결과)에 더한다
  const sidecarContainers = sidecars.map((sc) => {
    const c = sidecarContainer(sc, cfg);
    if (diskOn && sc.name === 'dind') {
      c.resources = { ...c.resources, requests: { ...c.resources?.requests, [EPHEMERAL_STORAGE]: cfg.dindStorageLimit } };
    }
    return c;
  });

  const agentContainer: V1Container = {
    name: 'agent',
    image: agent.image,
    env,
    resources: agentResources,
    // AppArmor 는 끈다 — Ubuntu 26.04 노드의 containerd 기본 프로필이 같은 컨테이너 안 kill 까지 막아(라벨이 `…//&unconfined` 로 겹쳐 붙음)
    // vitest 워커 정리·커밋 훅이 깨진다. dind 없는 템플릿에도 똑같이 막히므로 늘 끈다(차트가 네임스페이스를 privileged 로 둔다).
    securityContext: { runAsUser: AGENT_UID, runAsGroup: AGENT_UID, runAsNonRoot: true, appArmorProfile: { type: 'Unconfined' } },
    volumeMounts,
  };

  // 어노테이션은 값이 있는 것만 — 둘 다 없으면 annotations 자체를 두지 않는다
  const annotations: Record<string, string> = {
    ...(claudeVersion ? { [ANN_CLAUDE_VERSION]: claudeVersion } : {}),
    ...(loginVersion ? { [ANN_LOGIN_VERSION]: loginVersion } : {}),
    ...(repos.version ? { [ANN_REPOS_VERSION]: repos.version } : {}),
    ...(serviceAccount ? { [ANN_SERVICE_ACCOUNT]: serviceAccount } : {}),
    // 예약 없이 띄운 표시는 설정과 무관하게 적는다 — 꺼진 뒤(또는 LimitRange 기본값으로) Pending 이던 Pod 를 안전장치가 다시 만들 때도
    // 이 표시가 있어야 같은 사유로 되풀이해 지우지 않는다(평소 꺼진 설정에서는 skipDiskRequest 가 오지 않아 Pod 는 지금과 같다)
    ...(opts.skipDiskRequest ? { [ANN_DISK_REQUEST]: DISK_REQUEST_SKIPPED } : {}),
  };
  // 노드에 고정되지 않은 첫 배치(pvc 이거나 workNode 없음)는 노드에 고르게 퍼뜨린다 — 같은 위치의 AI Pod 끼리, 부족하면 그래도 배치(ScheduleAnyway)
  // 판정은 Pod 별 예약(diskOn)이 아니라 설정의 디스크 예약 기능 — 예약 없이 다시 띄운 비고정 Pod(WP-3002)도 계속 퍼뜨린다
  const spread = diskFeature && (!hostPathDisk || !workNode);

  const pod: V1Pod = {
    apiVersion: 'v1',
    kind: 'Pod',
    metadata: {
      name: podName(id),
      namespace: cfg.namespace,
      labels: { ...labels, [GENERATION_LABEL]: String(agent.generation) },
      ...(Object.keys(annotations).length ? { annotations } : {}),
    },
    spec: {
      restartPolicy: 'Always',
      terminationGracePeriodSeconds: cfg.terminationGraceSeconds,
      // 대부분의 AI 는 쿠버네티스 API 를 쓸 일이 없다 — 토큰을 자동으로 넣지 않는다(실측: 기본값이면 마운트된다).
      // 허용 목록(AGENT_SERVICE_ACCOUNTS)에 든 AI 만 그 ServiceAccount 로 돌고, 토큰은 위에서 agent 컨테이너에만 꽂는다(WP-2135).
      ...(serviceAccount ? { serviceAccountName: serviceAccount } : {}),
      automountServiceAccountToken: false,
      ...(cfg.imagePullSecrets.length ? { imagePullSecrets: cfg.imagePullSecrets.map((name) => ({ name })) } : {}),
      // Pod 수준에는 fsGroup 만 — runAsNonRoot 를 여기 두면 root 로 도는 특권 dind 가 막힌다
      securityContext: { fsGroup: AGENT_UID },
      ...(hostPathDisk ? { initContainers: [workOwnerContainer(agent.image, ctx.locationId)] } : {}),
      containers: [
        agentContainer,
        ...sidecarContainers,
        ...gcContainers,
      ],
      volumes,
      ...(spread
        ? {
            topologySpreadConstraints: [
              {
                maxSkew: 1,
                topologyKey: 'kubernetes.io/hostname',
                whenUnsatisfiable: 'ScheduleAnyway',
                labelSelector: { matchLabels: { [MANAGED_BY_KEY]: MANAGED_BY_VALUE, [LOCATION_LABEL]: String(ctx.locationId) } },
              },
            ],
          }
        : {}),
      ...(Object.keys(cfg.nodeSelector).length ? { nodeSelector: cfg.nodeSelector } : {}),
      // 노드 로컬 작업 폴더는 다른 노드에서 보이지 않는다 — 처음 뜬 노드에 묶는다(그 노드가 사라지면 Pending, 끄고 켜면 풀린다).
      // spec.nodeName 과 같은 값인 노드 이름(metadata.name)으로 맞춘다 — hostname 라벨은 노드 이름과 다를 수 있다.
      // 고정이 없을 때는 정리를 포기한 옛 노드에서만 뜨지 않게 한다(WP-3015 리뷰 2·6) — 반쯤 지워진 폴더를 재사용하지 않기 위해
      ...(hostPathDisk && (workNode || opts.excludeNode)
        ? {
            affinity: {
              nodeAffinity: {
                requiredDuringSchedulingIgnoredDuringExecution: {
                  nodeSelectorTerms: [
                    {
                      matchFields: [
                        workNode
                          ? { key: 'metadata.name', operator: 'In', values: [workNode] }
                          : { key: 'metadata.name', operator: 'NotIn', values: [opts.excludeNode as string] },
                      ],
                    },
                  ],
                },
              },
            },
          }
        : {}),
      ...(cfg.tolerations.length ? { tolerations: cfg.tolerations } : {}),
      ...(cfg.hostAliases.length ? { hostAliases: cfg.hostAliases } : {}),
    },
  };

  const pvc: V1PersistentVolumeClaim | undefined = hostPathDisk ? undefined : {
    apiVersion: 'v1',
    kind: 'PersistentVolumeClaim',
    metadata: { name: pvcName(id), namespace: cfg.namespace, labels },
    spec: {
      accessModes: ['ReadWriteOnce'],
      ...(cfg.storageClass ? { storageClassName: cfg.storageClass } : {}),
      resources: { requests: { storage: agent.resources?.workDisk || '50Gi' } },
    },
  };

  const configMap: V1ConfigMap = {
    apiVersion: 'v1',
    kind: 'ConfigMap',
    metadata: { name: configMapName(id), namespace: cfg.namespace, labels },
    data: { 'config.json': configJson(agent, ctx) },
  };

  return { pod, pvc, configMap };
}

/**
 * AI 의 Secret — data 는 원문을 받아 base64 로 넣는다. server-side apply 는 빠진 키를 지우므로
 * 늘 남길 키 전부를 넘긴다(그래야 claude-token 지우기도 같은 apply 로 된다).
 */
export function buildAgentSecret(
  agentUserId: number,
  locationId: number,
  namespace: string,
  data: Record<string, string>,
  annotations: Record<string, string>,
): V1Secret {
  return {
    apiVersion: 'v1',
    kind: 'Secret',
    type: 'Opaque',
    metadata: {
      name: secretName(agentUserId),
      namespace,
      labels: baseLabels(agentUserId, locationId),
      annotations,
    },
    data: Object.fromEntries(Object.entries(data).map(([k, v]) => [k, Buffer.from(v, 'utf8').toString('base64')])),
  };
}
