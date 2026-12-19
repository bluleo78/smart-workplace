// Works runner API 클라이언트(docs/integrations/agent-runner-api.md) — 모양 정의와 HTTP 구현.
// 조정 로직은 WorksClient 인터페이스만 보고, 테스트는 가짜를 끼운다.

/** desired 의 비밀값 참조 — 원문 없이 이름·출처·버전만. */
export interface RunnerSecretRef {
  name: string;
  source: 'WORKS' | string;
  version: number | null;
  rotateAfter: string | null;
}

/** 템플릿 sidecar — dind 면 runner 가 고정 배선을 붙인다. */
export interface RunnerSidecar {
  name: string;
  image: string;
  privileged?: boolean;
}

export interface RunnerResources {
  cpuRequest?: string | null;
  memoryRequest?: string | null;
  cpuLimit?: string | null;
  memoryLimit?: string | null;
  workDisk?: string | null;
}

/** 이 위치에 떠 있어야 할 AI 한 명. */
export interface RunnerDesiredAgent {
  agentUserId: number;
  username: string;
  tenantId: number;
  generation: number;
  applyNow: boolean;
  templateName: string;
  templateVersion: string;
  image: string;
  resources: RunnerResources;
  sidecars: RunnerSidecar[];
  plugins: Record<string, unknown>[];
  config: Record<string, string>;
  secrets: RunnerSecretRef[];
  /** 묶인 로그인 계정의 내용 변경 번호(WP-1450) — 서버가 같은 계정의 로그인을 갱신하면 오른다. 로그인이 없으면 null. 옛 서버는 필드 없음. */
  loginRevision?: number | null;
  /**
   * Works 가 본 이 AI 의 마지막 활동 시각(ISO, WP-3034) — 이벤트 연결·하트비트(AI 세션이 도구를 쓰는 동안 10분마다) 중 늦은 것. null 이면 기록이 한 번도
   * 없어 다시 띄우지 않고, 키 자체가 없으면(옛 서버) runner 는 접속 감시를 하지 않는다 — 「기록 없음」과 「모름」을 갈라 옛 서버에서 멀쩡한 AI 를 다시 띄우지 않게.
   */
  lastSeenAt?: string | null;
}

/** 이 위치에서 돌려야 할 Gemini 계정 모델 목록 받기 한 건(WP-3014) — 일회성 Pod 를 image 로 띄운다. */
export interface RunnerModelProbe {
  id: number;
  provider: 'gemini' | string;
  image: string;
}

export interface RunnerDesired {
  locationId: number;
  locationName: string;
  generatedAt: string;
  pollIntervalSeconds: number;
  mcpUrl: string;
  apiUrl: string;
  agents: RunnerDesiredAgent[];
  /** 모델 목록 받기(WP-3014) — 옛 서버는 필드 없음. */
  modelProbes?: RunnerModelProbe[];
}

export type RunnerPhase = 'STARTING' | 'RUNNING' | 'STOPPING' | 'STOPPED' | 'FAILED';

/**
 * 접속 감시가 알리는 상태(WP-3034) — RESTARTING: Works 접속이 없어 한 번 다시 띄웠다 / CONNECT_FAILED: 다시 띄운 뒤에도 접속하지 않았다.
 * 값은 서버 DB CHECK·DTO 검증과 같다.
 */
export type ObservedConnection = 'RESTARTING' | 'CONNECT_FAILED';

/** 관찰 보고의 AI 한 명. 모르는 칸은 null 로 보낸다(Works 는 null 이면 그대로 둔다). */
export interface RunnerObservedAgent {
  agentUserId: number;
  observedGeneration: number | null;
  /** runner 가 새 설정(desired generation)을 반영하다 실패한 그 generation — 없으면 null. 옛 Pod 의 observedGeneration 과 따로 싣는다(WP-2019). */
  failedGeneration: number | null;
  phase: RunnerPhase;
  message: string | null;
  cpuMillicores: number | null;
  memoryBytes: number | null;
  startedAt: string | null;
  /** 지금 떠 있는 Pod 의 `metadata.uid` — 서버가 지금 Pod 판정에 쓴다(WP-1968). Pod 없으면 null. */
  podUid: string | null;
  /**
   * 접속 감시 결과(WP-3034) — 감시 중인 일이 없으면 키를 아예 싣지 않는다(서버는 생략을 null 로 받아 칸을 지운다).
   * connectionSince 는 그 상태가 시작된 시각(ISO).
   */
  connection?: ObservedConnection | null;
  connectionSince?: string | null;
}

export interface AgentKeyResponse {
  keyId: number;
  plaintext: string;
  expiresAt: string;
  rotateAfter: string;
}

/**
 * 모델 연결(claude)·로그인 정보(login, WP-1296)의 원문 응답 — 둘이 같은 모양이다. payload 는 claude 면 토큰·provider 설정 JSON,
 * login 이면 Gen:iA·ChatGPT 프로그램의 auth.json 내용(JSON 문자열). 원문이라 로그에 남기지 않는다.
 */
export interface SecretPayloadResponse {
  version: number;
  provider: string;
  payload: string;
}

/** 모델 목록 받기의 로그인 원문(WP-3014) — payload 는 계정에 저장된 Gemini 로그인 정보 JSON 문자열. 원문이라 로그에 남기지 않는다. */
export interface ModelProbeSecretResponse {
  id: number;
  provider: string;
  payload: string;
}

/** 받은 모델 한 개 — Works 의 ModelOption 과 같은 모양(efforts 는 선택). */
export interface ProbeModelOption {
  id: string;
  label: string;
  efforts?: string[];
}

/** 모델 목록 받기 결과 — 보고 본문이자 받기 Pod 를 읽은 결과다. ok 면 models, 아니면 reason(64자 이하 짧은 코드). */
export type ModelProbeResultBody = { ok: true; models: ProbeModelOption[]; usage?: ProbeUsage } | { ok: false; reason: string };

/** 받기 Pod 가 함께 돌려준 사용량 창 하나(WP-3043) — usedPercent 는 0~100, resetsAt 류는 ISO 시각. */
export interface ProbeUsageWindow {
  usedPercent: number;
  resetsAt?: string;
  secondaryUsedPercent?: number;
  secondaryResetsAt?: string;
}

/**
 * 종료 메시지에 있었지만 runner 가 버린 창(WP-3043 리뷰) — 빈 객체로 보내 Works 가 「보고 안 됨」과 갈라, 버린 창이 있는 보고로는
 * 저장된 창을 갈아 끼우지 않게 한다(버린 창의 옛 값이 지워지지 않게).
 */
export type RejectedUsageWindow = Record<string, never>;

/** 계정의 5시간·주간 사용량 — 읽은 창은 그 값, 있었지만 버린 창은 빈 객체, 종료 메시지에 없던 창은 키가 없다. */
export interface ProbeUsage {
  fiveHour?: ProbeUsageWindow | RejectedUsageWindow;
  weekly?: ProbeUsageWindow | RejectedUsageWindow;
}

/** AI 의 저장소 토큰 전부(활성만, host 오름차순) — 등록이 없으면 version null·빈 배열. */
export interface RepoSecretsResponse {
  version: number | null;
  tokens: { kind: 'GITHUB' | 'GITLAB'; host: string; token: string }[];
}

export type { ObservedNodeDisk } from '../k8s/nodeDisk.js';
import type { ObservedNodeDisk } from '../k8s/nodeDisk.js';

/** 관찰 보고에 싣는 쿼터 수용량 — capacity 는 쿼터가 없거나 계산할 수 없으면 null. */
export interface ObservedQuota {
  capacity: number | null;
}

export interface ObservedResponse {
  updated: number;
  ignored: number[];
}

/** runner 가 Works 에 하는 호출 전부. signal 을 받는 호출은 끊기면 그 요청도 끊는다(WP-2409 — 조정 회차 제한 시간). */
export interface WorksClient {
  getDesired(signal?: AbortSignal): Promise<RunnerDesired>;
  /** 부르면 곧 키 교체(generation+1)다 — 필요할 때만(secretFetches). */
  issueAgentKey(agentUserId: number, signal?: AbortSignal): Promise<AgentKeyResponse>;
  /** 등록된 연결이 없으면(404 RUNNER_SECRET_NOT_FOUND) null. */
  getClaudeSecret(agentUserId: number, signal?: AbortSignal): Promise<SecretPayloadResponse | null>;
  /** 로그인 정보(WP-1296) — 켜져 있지 않음·활성 연결 없음·템플릿 계정과 다른 종류면 404 라 null(=지운다). */
  getLoginSecret(agentUserId: number, signal?: AbortSignal): Promise<SecretPayloadResponse | null>;
  /** 저장소 토큰(WP-1268) — 원문이 들어 있으니 로그에 남기지 않는다. */
  getRepoSecrets(agentUserId: number, signal?: AbortSignal): Promise<RepoSecretsResponse>;
  /**
   * metricsAvailable — 사용량 API 가 있는지(WP-1280). 모르면(일시 오류) undefined 라 보내지 않는다.
   * quota — 네임스페이스 쿼터로 띄울 수 있는 AI 수(WP-1819). 설정이 없거나 읽지 못하면 undefined 라 보내지 않고, 쿼터가 없으면 capacity null.
   * nodeDisks — 노드 디스크 사용률·압박 신호(WP-2361). 보낼 것이 없으면 undefined 라 보내지 않는다.
   * signal — 끊기면 요청을 그만둔다(멈춘 것으로 보고 버린 옛 보고가 뒤늦게 도착하지 않게, WP-2361).
   */
  reportObserved(
    agents: RunnerObservedAgent[],
    metricsAvailable?: boolean,
    quota?: ObservedQuota,
    nodeDisks?: ObservedNodeDisk[],
    signal?: AbortSignal,
  ): Promise<ObservedResponse>;
  /** 모델 목록 받기의 로그인 원문(WP-3014) — 이 위치의 유효한 받기가 아니면(404 RUNNER_SECRET_NOT_FOUND) null. 원문이라 로그에 남기지 않는다. */
  getModelProbeSecret(id: number, signal?: AbortSignal): Promise<ModelProbeSecretResponse | null>;
  /** 모델 목록 받기 결과 보고(WP-3014) — 204(본문 없음). 이미 끝난 받기에 늦게 와도 서버가 받고 무시한다. */
  putModelProbeResult(id: number, body: ModelProbeResultBody, signal?: AbortSignal): Promise<void>;
}

/**
 * Works 가 2xx 가 아닌 답을 줬다. 메시지에는 경로·상태·오류 코드만 담는다 —
 * 요청·응답 본문(원문 키가 있을 수 있음)은 담지 않는다.
 */
export class WorksHttpError extends Error {
  constructor(
    readonly status: number,
    readonly path: string,
    readonly code: string | undefined,
  ) {
    super(`Works ${path} → ${status}${code ? ` (${code})` : ''}`);
    this.name = 'WorksHttpError';
  }
}

/** 오류 본문에서 errors.code 만 꺼낸다(다른 API 와 같은 status·message·errors 모양). */
async function errorCode(res: Response): Promise<string | undefined> {
  try {
    const body = (await res.json()) as { errors?: unknown };
    const errors = body?.errors;
    if (Array.isArray(errors)) {
      const first = errors[0] as { code?: unknown } | undefined;
      return typeof first?.code === 'string' ? first.code : undefined;
    }
    if (errors && typeof errors === 'object' && 'code' in errors) {
      const code = (errors as { code?: unknown }).code;
      return typeof code === 'string' ? code : undefined;
    }
  } catch {
    // 본문이 JSON 이 아니면 코드 없이
  }
  return undefined;
}

/** fetch 로 runner API 를 부르는 구현. 요청마다 10초 제한(멈춘 연결이 조정을 붙잡지 않게). */
export class HttpWorksClient implements WorksClient {
  private readonly base: string;

  constructor(
    worksUrl: string,
    private readonly token: string,
    private readonly fetchImpl: typeof fetch = fetch,
    private readonly timeoutMs = 10_000,
  ) {
    this.base = `${worksUrl}/api/v1/agent-runtime/runner`;
  }

  /** signal 을 주면 제한 시간과 함께 그 신호로도 끊는다. */
  private async call<T>(method: string, path: string, body?: unknown, signal?: AbortSignal): Promise<T> {
    const timeout = AbortSignal.timeout(this.timeoutMs);
    const res = await this.fetchImpl(`${this.base}${path}`, {
      method,
      headers: {
        Authorization: `Bearer ${this.token}`,
        Accept: 'application/json',
        ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: signal ? AbortSignal.any([timeout, signal]) : timeout,
    });
    if (!res.ok) throw new WorksHttpError(res.status, path, await errorCode(res));
    // 204(본문 없음)는 JSON 으로 읽지 않는다
    if (res.status === 204) return undefined as T;
    return (await res.json()) as T;
  }

  getDesired(signal?: AbortSignal): Promise<RunnerDesired> {
    return this.call('GET', '/desired', undefined, signal);
  }

  issueAgentKey(agentUserId: number, signal?: AbortSignal): Promise<AgentKeyResponse> {
    return this.call('POST', `/agents/${agentUserId}/agent-key`, undefined, signal);
  }

  getClaudeSecret(agentUserId: number, signal?: AbortSignal): Promise<SecretPayloadResponse | null> {
    return this.getSecretOrNull(agentUserId, 'claude', signal);
  }

  getLoginSecret(agentUserId: number, signal?: AbortSignal): Promise<SecretPayloadResponse | null> {
    return this.getSecretOrNull(agentUserId, 'login', signal);
  }

  /** `…/secrets/<name>` 를 받는다 — 등록된 연결이 없으면(404 RUNNER_SECRET_NOT_FOUND) null. 그 밖의 오류는 던진다. */
  private getSecretOrNull(agentUserId: number, name: 'claude' | 'login', signal?: AbortSignal): Promise<SecretPayloadResponse | null> {
    return this.getOrNull<SecretPayloadResponse>(`/agents/${agentUserId}/secrets/${name}`, signal);
  }

  /** GET 한 결과를 돌려주되 404 RUNNER_SECRET_NOT_FOUND 면 null — 그 밖의 오류는 던진다. */
  private async getOrNull<T>(path: string, signal?: AbortSignal): Promise<T | null> {
    try {
      return await this.call<T>('GET', path, undefined, signal);
    } catch (e) {
      if (e instanceof WorksHttpError && e.status === 404 && e.code === 'RUNNER_SECRET_NOT_FOUND') return null;
      throw e;
    }
  }

  getModelProbeSecret(id: number, signal?: AbortSignal): Promise<ModelProbeSecretResponse | null> {
    return this.getOrNull<ModelProbeSecretResponse>(`/model-probes/${id}/secret`, signal);
  }

  async putModelProbeResult(id: number, body: ModelProbeResultBody, signal?: AbortSignal): Promise<void> {
    await this.call<void>('PUT', `/model-probes/${id}/result`, body, signal);
  }

  getRepoSecrets(agentUserId: number, signal?: AbortSignal): Promise<RepoSecretsResponse> {
    return this.call('GET', `/agents/${agentUserId}/secrets/repos`, undefined, signal);
  }

  reportObserved(
    agents: RunnerObservedAgent[],
    metricsAvailable?: boolean,
    quota?: ObservedQuota,
    nodeDisks?: ObservedNodeDisk[],
    signal?: AbortSignal,
  ): Promise<ObservedResponse> {
    return this.call('POST', '/observed', { agents, metricsAvailable, quota, nodeDisks }, signal);
  }
}
