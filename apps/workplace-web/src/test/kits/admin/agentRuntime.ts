// AI 실행(WP-1245 웨이브 D) 화면 테스트 도구 — 템플릿·위치·설정·요약 팩토리와 상태를 가진 MSW 핸들러.
// 실행 방식 섹션·에이전트 목록·실행 위치 화면 테스트가 같은 데이터 모양을 쓴다(시안 e2e 의 목 데이터와 같은 모양).
import { http, HttpResponse } from 'msw'

import type { AgentResponse } from '@/types/agent'
import type { AgentAccountGroup, AgentAccountResponse } from '@/types/agentAccount'
import type {
  AgentLocation,
  AgentRepoCredential,
  AgentRuntimeProject,
  AgentRuntimeSetting,
  AgentRuntimeSummary,
  AgentTemplate,
  PutAgentRuntimeSettingRequest,
} from '@/types/agentRuntime'
import type { CredentialProvider } from '@/types/providerCredential'

const API = '/api/v1'

/** 서버가 바로 답하는 「기본」 템플릿 — 설정 칸이 없다. */
export const DEFAULT_TEMPLATE: AgentTemplate = {
  name: 'default',
  version: '1',
  kind: 'SERVER',
  card: { title: '기본', description: '이슈·멘션에 바로 답합니다', skills: [] },
  image: null,
  requires: [],
  config: [],
  resources: null,
}

/** 작업 공간 템플릿 — 모델(select)·추론 강도(select)·대기열 라벨(text) 세 칸, Claude 연결 필요. */
export const CLAUDE_TEMPLATE: AgentTemplate = {
  name: 'claude-code',
  version: '1',
  kind: 'WORKSPACE',
  card: { title: 'Claude Code', description: '작업 공간에서 개발·테스트하고 PR 을 올립니다', skills: ['개발', '테스트', 'PR'] },
  image: 'x',
  requires: ['claude', 'repo'],
  account: 'anthropic',
  config: [
    {
      key: 'model',
      label: '모델',
      type: 'select',
      optionsFrom: 'account-models',
      options: [
        { value: 'opus', label: 'Opus(최신)' },
        { value: 'sonnet', label: 'Sonnet(최신)' },
      ],
      default: 'opus',
      required: true,
    },
    {
      key: 'effort',
      label: '추론 강도',
      type: 'select',
      options: ['low', 'medium', 'high', 'xhigh', 'max'].map((v) => ({ value: v, label: v })),
      default: 'high',
      required: true,
    },
    { key: 'queue', label: '대기열 라벨', type: 'text', options: [], default: 'AI 개발팀', required: false },
  ],
  resources: { cpuRequest: '4', memoryRequest: '8Gi', cpuLimit: '8', memoryLimit: '16Gi', workDisk: '50Gi' },
}

/** ChatGPT 로그인으로 일하는 작업 공간 템플릿(WP-1297 모양) — 계정만 다르고 설정 칸은 Claude Code 와 같다. */
export const CODEX_TEMPLATE: AgentTemplate = {
  ...CLAUDE_TEMPLATE,
  name: 'codex',
  card: { title: 'Codex', description: '작업 공간에서 Codex 로 개발합니다', skills: ['개발'] },
  requires: ['chatgpt', 'repo'],
  account: 'chatgpt',
}

export const TEMPLATES: AgentTemplate[] = [DEFAULT_TEMPLATE, CLAUDE_TEMPLATE]

/** AI 계정 메타 — 로그인 정보면 계정 이메일이 있다. */
function credentialMeta(provider: CredentialProvider) {
  const login = provider === 'genia' || provider === 'chatgpt'
  return { id: 1, provider, baseUrl: null, label: null, account: login ? 'ai-dev@example.com' : null, createdAt: '2026-10-20T00:00:00Z', lastUsedAt: null }
}

export function createLocation(overrides: Partial<AgentLocation> = {}): AgentLocation {
  return {
    id: 1,
    name: '운영',
    description: 'iacloud-prod · genia-agents 네임스페이스',
    isDefault: true,
    capacity: 4,
    quotaCapacity: null,
    used: 3,
    agents: [],
    settingCount: 0,
    connection: 'CONNECTED',
    lastSeenAt: new Date(Date.now() - 30_000).toISOString(),
    tokenPrefix: 'rt_8f2a',
    metricsAvailable: true,
    ...overrides,
  }
}

/** 운영(기본·연결됨 3/4) · PoC(끊김 1/2) · 사내 GPU(설치 대기 0/2). */
export function createLocations(): AgentLocation[] {
  return [
    createLocation(),
    createLocation({ id: 2, name: 'PoC', description: 'iacloud-poc-smart · agent-runner', isDefault: false, capacity: 2, used: 1, connection: 'DISCONNECTED', lastSeenAt: new Date(Date.now() - 42 * 60_000).toISOString(), tokenPrefix: 'rt_19cd' }),
    createLocation({ id: 3, name: '사내 GPU', description: null, isDefault: false, capacity: 2, used: 0, connection: 'PENDING', lastSeenAt: null, tokenPrefix: 'rt_c07e' }),
  ]
}

/** 저장된 실행 설정 — status·observed 만 바꿔 쓴다. 기본은 종료됨(observed 없음). */
export function createSetting(
  agentUserId: number,
  overrides: Partial<AgentRuntimeSetting> = {},
): AgentRuntimeSetting {
  return {
    agentUserId,
    templateName: 'claude-code',
    templateVersion: '1',
    templateMissing: false,
    updateAvailable: false,
    locationId: null,
    effectiveLocation: createLocation(),
    config: { model: 'opus', queue: 'AI 개발팀' },
    desired: 'STOP',
    applyMode: 'IDLE',
    generation: 3,
    status: 'OFF',
    // 서버가 판정해 내려주는 적용 시점(WP-2000) — 기본은 기다리는 적용 없음·계정 바로 적용. 필요한 테스트가 덮어쓴다.
    pendingApply: null,
    accountChangeAppliesNow: true,
    observed: null,
    acceptNewWork: true,
    // 「동시 진행」(WP-1754) — 기본은 템플릿 기본값(1)을 따른다.
    slotLimit: null,
    defaultSlotLimit: 1,
    effectiveSlotLimit: 1,
    ...overrides,
  }
}

/** runner 가 본 상태 — 켜진 지 72분·CPU 4.2 코어·메모리 3.2GiB 가 기본. */
export function createObserved(overrides: Partial<NonNullable<AgentRuntimeSetting['observed']>> = {}) {
  return {
    observedGeneration: 3,
    phase: 'Running',
    message: null,
    cpuMillicores: 4200,
    memoryBytes: 3.2 * 1024 ** 3,
    startedAt: new Date(Date.now() - 72 * 60_000).toISOString(),
    observedAt: new Date().toISOString(),
    agentState: null,
    agentIssueKey: null,
    agentIssueKeys: [],
    agentNextCheckAt: null,
    ...overrides,
  }
}

export function createSummary(agentUserId: number, overrides: Partial<AgentRuntimeSummary> = {}): AgentRuntimeSummary {
  return {
    agentUserId,
    templateName: 'claude-code',
    templateTitle: 'Claude Code',
    status: 'OFF',
    agentState: null,
    agentIssueKey: null,
    agentIssueKeys: [],
    agentNextCheckAt: null,
    // 서버는 기본 위치여도 실제 실행 위치 이름을 싣는다(WP-1513) — 기본값도 기본 위치 이름.
    locationName: '기본 클러스터',
    message: null,
    acceptNewWork: true,
    agentLastReportAt: null,
    ...overrides,
  }
}

export function createAgent(id: number, overrides: Partial<AgentResponse> = {}): AgentResponse {
  return {
    id,
    username: `agent${id}`,
    email: null,
    name: `AI ${id}`,
    isActive: true,
    createdAt: '2026-10-20T00:00:00Z',
    type: 'REGULAR',
    ownerName: null,
    runtime: 'INTERNAL',
    runMode: 'SERVER',
    description: null,
    instructions: null,
    lastKeyUsedAt: null,
    groupId: null,
    ...overrides,
  }
}

export const PROJECTS: AgentRuntimeProject[] = [
  { projectKey: 'WD', name: 'Gen:iA Data', repositoryUrl: 'https://github.com/bluleo78/smart-fire-hub.git', repositoryBranch: 'main', repositoryHost: 'github.com' },
]

/** 요청 기록 — 쓰기 요청 본문·경로를 순서대로 모은다. */
export interface RuntimeCalls {
  /** PUT /admin/agents/:id/runtime-setting 본문 */
  saves: PutAgentRuntimeSettingRequest[]
  /** DELETE /admin/agents/:id/runtime-setting 횟수 */
  settingDeletes: number
  /** POST /admin/agents/:id/runtime-setting/{start|stop|restart} */
  actions: string[]
  /** PUT /admin/agents/:id/runtime 본문(실행 방식 INTERNAL/EXTERNAL) */
  runtimes: { runtime: string }[]
  /** POST /admin/agents/:id/repo-credentials 본문(토큰 포함 — 테스트 안에서만 본다) */
  repoRegisters: { kind: string; host: string; token: string }[]
  /** DELETE /admin/agents/:id/repo-credentials/:credentialId 의 id 들 */
  repoRevokes: number[]
  /** POST /admin/agents/:id/provider-credential 본문(로그인 정보 포함 — 테스트 안에서만 본다) */
  credentialRegisters: { provider?: string; loginInfo?: string; token?: string }[]
  /** PUT /admin/agents/:id/agent-account 본문(계정 고르기, WP-1451) */
  binds: { accountId: number }[]
  /** PUT /admin/agents/:id/runtime-setting/accept-new-work 본문(「새 작업 받기」 스위치, WP-1514) */
  acceptNewWorks: { acceptNewWork: boolean }[]
  /** PUT /admin/agents/:id/runtime-setting/slot-limit 본문(「동시 진행」, WP-1754) */
  slotLimits: { slotLimit: number | null }[]
  /** GET /me/ai-agents 호출 수(WP-1775) — 에이전트 상세가 전체 AI 목록을 읽지 않는지(0) 본다. */
  rosterReads: number
  /** GET /admin/agents/:id/runtime-setting/slots 호출 수(WP-1775) — 상세는 「n개 진행 중」 문구를 없애(WP-2823) 더는 부르지 않으니 0 인지 본다. */
  slotsReads: number
  /** 호출 순서 — 「삭제 → 실행 방식 PUT」처럼 순서를 볼 때 */
  order: string[]
}

export interface RuntimeApiOptions {
  /** 에이전트 id → 저장된 설정. 없으면 404(기본·외부). */
  settings?: Record<number, AgentRuntimeSetting>
  summaries?: AgentRuntimeSummary[]
  locations?: AgentLocation[]
  templates?: AgentTemplate[]
  projects?: AgentRuntimeProject[]
  /** Claude(anthropic) AI 연결이 있는 에이전트 id — 그 밖은 404. */
  claudeFor?: number[]
  /** 에이전트 id → 연결된 AI 계정 종류(claudeFor 보다 앞선다, WP-1296). 등록하면 여기에 반영돼 재조회에 보인다. */
  credentials?: Record<number, CredentialProvider>
  /** 저장소 토큰 — 처음 목록(기본 빈 목록). 등록·끊기는 이 목록에 반영돼 재조회에 보인다. */
  repoCredentials?: AgentRepoCredential[]
  /** 저장소 토큰 등록을 이 상태로 실패시킨다. */
  failRepoRegister?: { status: number; message: string }
  /** 설정 PUT·시작 등 쓰기를 이 상태로 실패시킨다(메시지 포함). */
  failWrites?: { status: number; message: string }
  /** 계정 목록(GET /admin/agent-accounts, WP-1451) — 기본 빈 목록. */
  accounts?: AgentAccountResponse[]
  /** 계정 그룹 목록(GET /admin/agent-account-groups, WP-2905) — 계정 고르기 창의 소제목. 기본 빈 목록(소제목 없음). */
  accountGroups?: AgentAccountGroup[]
  /** 에이전트 id → 묶인 계정 id(accounts 안의 것). 없으면 묶인 계정 조회가 404(안 묶임). 고르면 여기에 반영돼 재조회에 보인다.
   *  묶인 계정의 종류가 옛 연결보다 먼저 모델 목록 원천이 된다(WP-1458). */
  boundAccounts?: Record<number, number>
  /** 묶인 계정 조회를 이 상태로 실패시킨다(404 가 아닌 실패). */
  failBoundGet?: number
  /** 묶인 계정 조회가 이 약속이 풀릴 때까지 답하지 않는다 — 받는 중 화면을 본다. */
  holdBoundGet?: Promise<unknown>
  /** 계정 고르기(PUT)를 이 상태·문구·코드로 실패시킨다. */
  failBind?: { status: number; message: string; code?: string }
}

/**
 * AI 실행 관련 API 전부 — 템플릿·설정(조회·저장·삭제·시작/종료/재시작)·요약·프로젝트·위치 조회와 에이전트 실행 방식 PUT.
 * 쓰기 요청은 calls 에 모은다. 저장·삭제는 settings 에 반영해 재조회에 보인다.
 */
export function agentRuntimeApi(opts: RuntimeApiOptions = {}) {
  const settings = { ...(opts.settings ?? {}) }
  const credentials: Record<number, CredentialProvider> = {
    ...Object.fromEntries((opts.claudeFor ?? []).map((id) => [id, 'anthropic' as const])),
    ...(opts.credentials ?? {}),
  }
  const calls: RuntimeCalls = { saves: [], settingDeletes: 0, actions: [], runtimes: [], repoRegisters: [], repoRevokes: [], credentialRegisters: [], binds: [], acceptNewWorks: [], slotLimits: [], rosterReads: 0, slotsReads: 0, order: [] }
  const accounts = opts.accounts ?? []
  const boundAccounts = { ...(opts.boundAccounts ?? {}) }
  let repoCredentials = [...(opts.repoCredentials ?? [])]
  const fail = () =>
    opts.failWrites
      ? HttpResponse.json({ message: opts.failWrites.message }, { status: opts.failWrites.status })
      : null

  const handlers = [
    // 에이전트 그룹 목록(WP-2916) — 목록 탭이 늘 부른다. 기본은 그룹 없음(평평한 목록).
    http.get(`${API}/admin/agent-groups`, () => HttpResponse.json([])),
    http.get(`${API}/admin/agent-templates`, () => HttpResponse.json(opts.templates ?? TEMPLATES)),
    http.get(`${API}/admin/agent-runtime-summaries`, () => HttpResponse.json(opts.summaries ?? [])),
    http.get(`${API}/admin/agent-locations`, () => HttpResponse.json(opts.locations ?? createLocations())),
    http.get(`${API}/admin/agents/:id/runtime-setting/projects`, () => HttpResponse.json(opts.projects ?? PROJECTS)),
    http.get(`${API}/admin/agents/:id/runtime-setting`, ({ params }) => {
      const s = settings[Number(params.id)]
      return s ? HttpResponse.json(s) : HttpResponse.json({ message: '없음' }, { status: 404 })
    }),
    http.put(`${API}/admin/agents/:id/runtime-setting`, async ({ params, request }) => {
      const body = (await request.json()) as PutAgentRuntimeSettingRequest
      calls.saves.push(body)
      calls.order.push('PUT setting')
      const err = fail()
      if (err) return err
      const id = Number(params.id)
      settings[id] = { ...(settings[id] ?? createSetting(id)), templateName: body.templateName, locationId: body.locationId, config: body.config }
      return HttpResponse.json(settings[id])
    }),
    // 「새 작업 받기」 스위치(WP-1514) — 값만 바꿔 설정에 반영한다(generation·desired 는 그대로). failWrites 면 그 상태로 실패.
    http.put(`${API}/admin/agents/:id/runtime-setting/accept-new-work`, async ({ params, request }) => {
      const body = (await request.json()) as { acceptNewWork: boolean }
      calls.acceptNewWorks.push(body)
      const err = fail()
      if (err) return err
      const id = Number(params.id)
      settings[id] = { ...(settings[id] ?? createSetting(id)), acceptNewWork: body.acceptNewWork }
      return HttpResponse.json(settings[id])
    }),
    // AI 한 명의 자리(WP-1775) — 옛 상세 「지금 n개 진행 중」용 엔드포인트. 웹은 WP-2823 부터 아무 곳에서도 부르지 않는다 —
    // 상세가 다시 부르기 시작하면 잡도록 호출 수만 센다(slotsReads 가 0 인지 본다).
    http.get(`${API}/admin/agents/:id/runtime-setting/slots`, () => {
      calls.slotsReads += 1
      return HttpResponse.json({ used: 0, limit: 5 })
    }),
    // 「동시 진행」(WP-1754) — 고른 값(null 이면 기본)을 설정에 반영하고 적용값(effective)을 다시 계산해 돌려준다.
    http.put(`${API}/admin/agents/:id/runtime-setting/slot-limit`, async ({ params, request }) => {
      const body = (await request.json()) as { slotLimit: number | null }
      calls.slotLimits.push(body)
      const err = fail()
      if (err) return err
      const id = Number(params.id)
      const cur = settings[id] ?? createSetting(id)
      settings[id] = { ...cur, slotLimit: body.slotLimit, effectiveSlotLimit: body.slotLimit ?? cur.defaultSlotLimit }
      return HttpResponse.json(settings[id])
    }),
    // AI별 현황 — 상세는 부르지 않아야 한다(WP-1775, 「지금 n개」는 AI 한 명 자리 조회). 불리면 호출 수만 세고 빈 목록.
    http.get(`${API}/me/ai-agents`, () => {
      calls.rosterReads += 1
      return HttpResponse.json({ agents: [], slotLimit: 5 })
    }),
    http.delete(`${API}/admin/agents/:id/runtime-setting`, ({ params }) => {
      calls.settingDeletes += 1
      calls.order.push('DELETE setting')
      delete settings[Number(params.id)]
      return new HttpResponse(null, { status: 204 })
    }),
    http.post(`${API}/admin/agents/:id/runtime-setting/:action`, ({ params }) => {
      calls.actions.push(String(params.action))
      const err = fail()
      if (err) return err
      return HttpResponse.json(settings[Number(params.id)] ?? createSetting(Number(params.id)))
    }),
    http.put(`${API}/admin/agents/:id/runtime`, async ({ request }) => {
      calls.runtimes.push((await request.json()) as { runtime: string })
      calls.order.push('PUT runtime')
      return new HttpResponse(null, { status: 204 })
    }),
    http.get(`${API}/admin/agents/:id/provider-credential`, ({ params }) => {
      const provider = credentials[Number(params.id)]
      return provider
        ? HttpResponse.json(credentialMeta(provider))
        : HttpResponse.json({ message: '없음' }, { status: 404 })
    }),
    http.post(`${API}/admin/agents/:id/provider-credential`, async ({ params, request }) => {
      const body = (await request.json()) as RuntimeCalls['credentialRegisters'][number]
      calls.credentialRegisters.push(body)
      const provider = (body.provider ?? 'anthropic') as CredentialProvider
      credentials[Number(params.id)] = provider
      return HttpResponse.json(credentialMeta(provider), { status: 201 })
    }),
    http.get(`${API}/admin/agent-accounts`, () => HttpResponse.json(accounts)),
    http.get(`${API}/admin/agent-account-groups`, () => HttpResponse.json(opts.accountGroups ?? [])),
    http.get(`${API}/admin/agents/:id/agent-account`, async ({ params }) => {
      if (opts.holdBoundGet) await opts.holdBoundGet
      if (opts.failBoundGet) return HttpResponse.json({ message: '실패' }, { status: opts.failBoundGet })
      const account = accounts.find((a) => a.id === boundAccounts[Number(params.id)])
      return account
        ? HttpResponse.json(account)
        : HttpResponse.json({ message: '이 AI가 쓰는 계정이 없습니다', errors: { code: 'AGENT_ACCOUNT_NOT_BOUND' } }, { status: 404 })
    }),
    http.put(`${API}/admin/agents/:id/agent-account`, async ({ params, request }) => {
      const body = (await request.json()) as { accountId: number }
      calls.binds.push(body)
      if (opts.failBind) {
        const { status, message, code } = opts.failBind
        return HttpResponse.json({ status, message, errors: code ? { code } : undefined }, { status })
      }
      boundAccounts[Number(params.id)] = body.accountId
      return HttpResponse.json(accounts.find((a) => a.id === body.accountId))
    }),
    http.get(`${API}/admin/agents/:id/repo-credentials`, () => HttpResponse.json(repoCredentials)),
    http.post(`${API}/admin/agents/:id/repo-credentials`, async ({ request }) => {
      const body = (await request.json()) as { kind: AgentRepoCredential['kind']; host: string; token: string }
      calls.repoRegisters.push(body)
      if (opts.failRepoRegister) return HttpResponse.json({ message: opts.failRepoRegister.message }, { status: opts.failRepoRegister.status })
      const meta: AgentRepoCredential = { id: 100 + calls.repoRegisters.length, kind: body.kind, host: body.host, createdAt: new Date().toISOString(), lastUsedAt: null }
      // 같은 호스트는 교체 — 서버가 이전 것을 폐기하고 새로 저장한다.
      repoCredentials = [...repoCredentials.filter((c) => c.host !== body.host), meta].sort((a, b) => a.host.localeCompare(b.host))
      return HttpResponse.json(meta, { status: 201 })
    }),
    http.delete(`${API}/admin/agents/:id/repo-credentials/:credentialId`, ({ params }) => {
      const id = Number(params.credentialId)
      calls.repoRevokes.push(id)
      repoCredentials = repoCredentials.filter((c) => c.id !== id)
      return new HttpResponse(null, { status: 204 })
    }),
  ]
  return { handlers, calls, settings }
}
