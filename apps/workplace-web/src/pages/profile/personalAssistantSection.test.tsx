// 설정 > AI 비서 「개인 비서」 섹션 — 화면 컴포넌트 테스트(WP-971, WP-966).
// 등록 폼 payload(anthropic 토큰·opencode 프로브/모델/이미지 입력), 프로브 실패 폴백, 짧은 토큰·모델 미선택 차단,
// 등록 뒤 모델 목록·로딩·빈 목록 폴백, 이름·모델·생각의 깊이 변경 payload, API 실패 토스트, 토큰 라벨 표시는
// 브라우저 없이 판정되므로 e2e/pages/personal-assistant.spec.ts 에서 옮겼다. 화면 배선(@wiring)은 E2E 에 남는다.
// E2E 에서 옮김 — e2e/pages/personal-assistant.spec.ts (이미지 입력 선택 vision 전송 3건, 맨 아래 describe). 원 E2E 의 toBeFocused 는 닫힘이 끝나기 전 입력하면 포커스 되돌림이 커서를 빼앗는 간헐 실패를 피하려는 대기였지 앱 동작 단언이 아니어서, jsdom 에는 옮기지 않았다. 섹션 하나만 renderScreen 으로 띄운다(App 부팅·앱 셸 없이).
// Gen:iA 카드·브라우저 로그인 완료 → 등록 payload·연결됨 메타·다시 로그인도 여기서 판정한다(WP-2174) —
// 새 탭을 여는 것만 e2e/pages/personal-assistant.spec.ts @platform 이 잡는다.
import { screen, waitFor, within } from '@testing-library/react'
import type { UserEvent } from '@testing-library/user-event'
import { http, HttpResponse } from 'msw'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'

import { GENIA_LOGIN_POLL_MS } from '@/lib/geniaLogin'
import { PersonalAssistantSection } from '@/pages/profile/PersonalAssistantSection'
import { gate } from '@/test/loadErrorRetry'
import { renderScreen } from '@/test/renderScreen'

type Status = {
  configured: boolean
  tokenLabel: string | null
  tokenLastUsedAt: string | null
  model: string | null
  thinkingDepth: string | null
  name: string | null
  provider: string | null
  baseUrl: string | null
  vision?: boolean | null
  // WP-2174: Gen:iA 로그인 메타 — 직접 붙인 연결이면 없다(선택 필드, 구 응답 픽스처와 같은 이유로 고른다).
  loginSource?: string | null
  loginEmail?: string | null
  loginExpiresAt?: string | null
}

const unconfigured = (): Status => ({
  configured: false, tokenLabel: null, tokenLastUsedAt: null, model: null, thinkingDepth: null, name: null, provider: null, baseUrl: null,
})
const configured = (o: Partial<Status> = {}): Status => ({
  configured: true, tokenLabel: null, tokenLastUsedAt: null, model: 'claude-sonnet-4-6', thinkingDepth: 'HIGH', name: null, provider: 'anthropic', baseUrl: null, ...o,
})

type Model = { id: string; label: string; efforts?: string[] | null }
const SONNET: Model = { id: 'claude-sonnet-4-6', label: 'Claude Sonnet 4.6' }
const OPUS: Model = { id: 'claude-opus-4-8', label: 'Claude Opus 4.8' }
const BEDROCK_MODELS: Model[] = [
  { id: 'amazon-bedrock-openai/openai.gpt-oss-120b-1:0', label: 'GPT-OSS 120B' },
  { id: 'amazon-bedrock-openai/anthropic.claude-3-5-sonnet', label: 'Claude 3.5 Sonnet' },
]
/** 프로브 성공이지만 빈 목록일 때 보이는 한국어 안내(WP-1895). */
const PROBE_EMPTY = '이 연결에서 불러온 모델이 없습니다. 모델 id를 직접 입력하세요.'
/** 프로브 실패 시 보이는 한국어 안내(WP-1884). */
const PROBE_FALLBACK = '모델 목록을 불러오지 못했습니다. 모델 id를 직접 입력하세요.'

/** OpenAI 호환(opencode)으로 바꾸고 OpenAI 주소·키를 넣어 「모델 불러오기」를 누른다. */
async function probeOpenAi(user: UserEvent) {
  await user.click(await screen.findByTestId('credential-provider-opencode'))
  await user.clear(screen.getByTestId('credential-base-url'))
  await user.paste('https://api.openai.com/v1')
  await user.click(screen.getByTestId('credential-api-key'))
  await user.paste('sk-openai-test')
  await user.click(screen.getByTestId('credential-probe-models'))
}

const BEDROCK_URL = 'https://bedrock-mantle.us-east-1.api.aws/openai/v1'
const API = '/api/v1/users/me/assistant'
// WP-2174: Gen:iA 브라우저 로그인 — 서버가 계산해 실어 주는 API 주소와 성공 응답의 토큰 만료 시각(등록 메타로 그대로 간다).
const GENIA_BASE_URL = 'https://genia.example/v1'
const GENIA_TOKEN_EXPIRES = '2099-12-31T12:00:00+09:00'
/** 성공(SUCCEEDED) 상태 조회 응답 — accessToken·accountEmail·baseURL 을 웹이 등록으로 옮겨 담는다. */
const geniaSucceeded = () => ({
  id: 'login-1',
  status: 'SUCCEEDED',
  authorizeUrl: null,
  expiresAt: GENIA_TOKEN_EXPIRES,
  accountId: null,
  accountEmail: 'test@x',
  errorMessage: null,
  accessToken: 'at-genia',
  baseURL: GENIA_BASE_URL,
})
/** 시작(201) 응답 — 언제나 대기(PENDING)로 시작해 첫 조회가 성공으로 바뀐다. */
const geniaStart = () => ({
  id: 'login-1',
  status: 'PENDING',
  authorizeUrl: 'https://login.microsoftonline.com/authorize?state=abc',
  expiresAt: new Date(Date.now() + 600_000).toISOString(),
  accountId: null,
  accountEmail: null,
  errorMessage: null,
  accessToken: null,
  baseURL: GENIA_BASE_URL,
})

/**
 * 섹션을 띄운다. status 는 요청마다 불러 등록 뒤 재조회(캐시 무효화)처럼 응답을 바꿀 수 있다.
 * 쓰기 요청(PUT credential·settings·name, POST probe, DELETE)은 bodies 에 모으고, 응답 상태는 replies 로 정한다.
 */
function open(opts: {
  status: () => Status
  models?: Model[] | (() => Promise<Model[]>)
  provider?: string
  replies?: { credential?: number; settings?: number; name?: number; disable?: number; probe?: number }
  probeModels?: Model[]
  /** 주면 probe 응답을 이 함수가 만든다(호출 번호는 1부터) — 늦게 오는 응답을 흉내낸다(WP-1893). */
  probeReply?: (call: number) => Promise<Response>
  /** 두 번째 probe 부터의 응답 — 주면 첫 호출만 probeModels, 이후는 이 목록(WP-1895). */
  probeModelsAfterFirst?: Model[]
  /** 첫 probe 만 실패(502)시키고 이후는 정상 응답 — 실패 뒤 재시도 시나리오용(WP-1895). */
  probeFailFirst?: boolean
  /** probe 실패 응답 본문 message — 기본은 한국어 502 문구(WP-1884). */
  probeMessage?: string
  onCredential?: () => void
  /** 등록(PUT credential) 실패 본문 — 주면 그 ErrorResponse 를 400 으로 돌려준다(WP-1496 워크스페이스 ID 거절). */
  credentialError?: object
  /** Gen:iA 상태 조회 응답 본문 — 주면 기본 성공 대신 그대로(대기·실패 시나리오) 돌려준다(WP-2174). */
  geniaPoll?: object
}) {
  const bodies = { credential: [] as unknown[], settings: [] as unknown[], name: [] as unknown[], probe: [] as unknown[], disable: 0 }
  const r = opts.replies ?? {}
  let probeCalls = 0
  const fail = (status: number, message: string) => HttpResponse.json({ message }, { status })
  const handlers = [
    http.get(API, () => HttpResponse.json(opts.status())),
    http.get(`${API}/models`, async () => {
      const models = typeof opts.models === 'function' ? await opts.models() : (opts.models ?? [])
      return HttpResponse.json({ provider: opts.provider ?? 'anthropic', models })
    }),
    http.put(`${API}/credential`, async ({ request }) => {
      bodies.credential.push(await request.json())
      if (opts.credentialError) return HttpResponse.json(opts.credentialError, { status: 400 })
      if (r.credential && r.credential >= 400) return fail(r.credential, '서버 오류가 발생했습니다.')
      opts.onCredential?.()
      return new HttpResponse(null, { status: 204 })
    }),
    http.post(`${API}/models/probe`, async ({ request }) => {
      bodies.probe.push(await request.json())
      if (opts.probeReply) return opts.probeReply(bodies.probe.length)
      if (r.probe && r.probe >= 400) return fail(r.probe, opts.probeMessage ?? '프로바이더 연결에 실패했습니다')
      probeCalls++
      if (opts.probeFailFirst && probeCalls === 1) return fail(502, '프로바이더 연결에 실패했습니다')
      const models = probeCalls > 1 && opts.probeModelsAfterFirst ? opts.probeModelsAfterFirst : (opts.probeModels ?? [])
      return HttpResponse.json({ models })
    }),
    // Gen:iA 브라우저 로그인 진행(WP-2174) — 시작은 PENDING, 조회는 opts.geniaPoll(기본 성공), 취소는 204 멱등.
    http.post(`${API}/genia-logins`, () => HttpResponse.json(geniaStart(), { status: 201 })),
    http.get(`${API}/genia-logins/:id`, () => HttpResponse.json(opts.geniaPoll ?? geniaSucceeded())),
    http.delete(`${API}/genia-logins/:id`, () => new HttpResponse(null, { status: 204 })),
    http.put(`${API}/settings`, async ({ request }) => {
      bodies.settings.push(await request.json())
      if (r.settings && r.settings >= 400) return fail(r.settings, '서버 오류가 발생했습니다.')
      return new HttpResponse(null, { status: 204 })
    }),
    http.put(`${API}/name`, async ({ request }) => {
      bodies.name.push(await request.json())
      return new HttpResponse(null, { status: 204 })
    }),
    http.delete(API, () => {
      bodies.disable++
      if (r.disable && r.disable >= 400) return fail(r.disable, '권한이 없습니다.')
      return new HttpResponse(null, { status: 204 })
    }),
  ]
  const view = renderScreen(<PersonalAssistantSection />, { path: '/settings/assistant', handlers, auth: { refreshUser: vi.fn(async () => {}) } })
  return { ...view, bodies }
}

/** Radix Select 를 키보드로 열고 이름이 name 인 옵션을 고른다 — jsdom 은 포인터로 연 목록이 레이아웃 없이 바로 닫힌다. */
async function pick(user: UserEvent, trigger: HTMLElement, name: string) {
  trigger.focus()
  await user.keyboard('{Enter}')
  const option = await screen.findByRole('option', { name })
  option.focus()
  await user.keyboard('{Enter}')
}

const modelCombo = () => screen.getByRole('combobox', { name: '모델' })

/** 늦게 난 응답이 컴포넌트에 도착할 시간을 준다 — 끝난 뒤에 목록·오류가 남지 않는지 확인하기 위한 자리(WP-1900). */
const letLateResponseArrive = () => new Promise((r) => setTimeout(r, 50))

describe('개인 비서 — 미설정 등록 폼', () => {
  // opencode 등록의 전 과정 — 프리셋 기본 baseURL → 프로브 payload → 고른 모델로 제출 payload → 등록 뒤 재조회로 배지 반영.
  test('opencode 등록 — 프리셋 baseURL·프로브 payload·모델 선택·제출 payload·연결 배지', async () => {
    let done = false
    const { user, bodies } = open({
      status: () => (done ? configured({ provider: 'opencode' }) : unconfigured()),
      probeModels: BEDROCK_MODELS,
      onCredential: () => (done = true),
    })
    await user.click(await screen.findByTestId('credential-provider-opencode'))
    expect(screen.getByTestId('credential-base-url')).toHaveValue(BEDROCK_URL)
    await user.click(screen.getByTestId('credential-api-key'))
    await user.paste('sk-bedrock-test-key')
    await user.click(screen.getByTestId('credential-probe-models'))
    const providerConfig = { providerId: 'amazon-bedrock-openai', options: { baseURL: BEDROCK_URL, apiKey: 'sk-bedrock-test-key' } }
    await waitFor(() => expect(bodies.probe).toEqual([{ providerConfig }]))
    await pick(user, await screen.findByTestId('credential-model-select'), 'Claude 3.5 Sonnet')
    await user.click(screen.getByRole('button', { name: '등록' }))
    expect(await screen.findByText('개인 비서를 등록했습니다.')).toBeInTheDocument()
    expect(await screen.findByTestId('assistant-connection-badge')).toHaveTextContent('OpenAI 호환')
    expect(bodies.credential).toEqual([{ provider: 'opencode', providerConfig, model: 'amazon-bedrock-openai/anthropic.claude-3-5-sonnet' }])
  })

  // 프로브가 실패하면 모델 선택 대신 직접 입력이 보이고, 접두 없이 넣은 id 에 providerId/ 가 붙어 제출된다(실행 시점 splitOpencodeModel 실패 회귀).
  test('프로브 실패 → 직접 입력 폴백, 접두 없는 모델 id 에 providerId 접두가 붙어 제출된다', async () => {
    const { user, bodies } = open({ status: unconfigured, replies: { probe: 502 } })
    await probeOpenAi(user)
    const manual = await screen.findByTestId('credential-model-manual')
    expect(screen.queryByTestId('credential-model-select')).not.toBeInTheDocument()
    await user.click(manual)
    await user.paste('gpt-4o-mini')
    await user.click(screen.getByRole('button', { name: '등록' }))
    expect(await screen.findByText('개인 비서를 등록했습니다.')).toBeInTheDocument()
    expect(bodies.credential).toHaveLength(1)
    expect((bodies.credential[0] as { model: string }).model).toBe('amazon-bedrock-openai/gpt-4o-mini')
  })

  // 프로브가 성공했지만 목록이 비면 빈 Select 대신 안내와 직접 입력을 보인다(WP-1895).
  test('프로브가 빈 목록이면 안내와 직접 입력이 보이고, 입력한 id 에 접두가 붙어 등록된다 (WP-1895)', async () => {
    const { user, bodies } = open({ status: unconfigured })
    await probeOpenAi(user)
    expect(await screen.findByRole('alert')).toHaveTextContent(PROBE_EMPTY)
    expect(screen.queryByTestId('credential-model-select')).not.toBeInTheDocument()
    expect(screen.getByTestId('credential-vision')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: '등록' })).toBeDisabled()
    await user.click(screen.getByTestId('credential-model-manual'))
    await user.paste('gpt-4o-mini')
    await user.click(screen.getByRole('button', { name: '등록' }))
    expect(await screen.findByText('개인 비서를 등록했습니다.')).toBeInTheDocument()
    expect((bodies.credential[0] as { model: string }).model).toBe('amazon-bedrock-openai/gpt-4o-mini')
  })

  // 재시도가 실패하거나 빈 목록이면 Select 로 대체되지 않으므로 직접 입력한 id 를 지우지 않는다(WP-1895).
  test.each([
    ['다시 실패', { replies: { probe: 502 } }, '프로바이더 연결에 실패했습니다'],
    ['빈 목록', { probeFailFirst: true }, PROBE_EMPTY],
  ] as const)('프로브 실패 → 직접 입력 → 다시 불러와 %s 이면 입력값이 남는다 (WP-1895)', async (_, opts, notice) => {
    const { user } = open({ status: unconfigured, ...opts })
    await probeOpenAi(user)
    await user.click(await screen.findByTestId('credential-model-manual'))
    await user.paste('gpt-4o-mini')
    await user.click(screen.getByTestId('credential-probe-models'))
    await waitFor(() => expect(screen.getByTestId('credential-probe-models')).toBeEnabled())
    expect(screen.getByRole('alert')).toHaveTextContent(notice)
    expect(screen.getByTestId('credential-model-manual')).toHaveValue('gpt-4o-mini')
  })

  test('빈 목록 뒤 다시 불러와 목록이 오면 직접 입력이 사라지고 목록에서 고른다 (WP-1895)', async () => {
    const { user } = open({ status: unconfigured, probeModelsAfterFirst: BEDROCK_MODELS })
    await probeOpenAi(user)
    await user.click(await screen.findByTestId('credential-model-manual'))
    await user.paste('gpt-4o-mini')
    await user.click(screen.getByTestId('credential-probe-models'))
    expect(await screen.findByTestId('credential-model-select')).toBeInTheDocument()
    expect(screen.queryByTestId('credential-model-manual')).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: '등록' })).toBeDisabled()
  })

  // 프로브 실패 안내 — 5xx 내부 영문 문구는 숨기고 서버 한국어·4xx 문구는 그대로 보인다(WP-1884).
  test.each([
    [500, 'An unexpected error occurred', PROBE_FALLBACK],
    [502, '프로바이더 연결에 실패했습니다', '프로바이더 연결에 실패했습니다'],
    [400, '허용되지 않은 주소입니다', '허용되지 않은 주소입니다'],
  ])('프로브 %i 「%s」 → 「%s」 안내 (WP-1884)', async (status, message, shown) => {
    const { user } = open({ status: unconfigured, replies: { probe: status }, probeMessage: message })
    await probeOpenAi(user)
    expect(await screen.findByRole('alert')).toHaveTextContent(shown)
    expect(screen.getByTestId('credential-model-manual')).toBeInTheDocument()
  })

  // 모델을 고르기 전에는 등록할 수 없다 — 버튼 비활성, 요청 없음.
  test('opencode 모델 미선택이면 등록 버튼이 비활성이고 요청이 나가지 않는다', async () => {
    const { user, bodies } = open({ status: unconfigured })
    await user.click(await screen.findByTestId('credential-provider-opencode'))
    await user.click(screen.getByTestId('credential-api-key'))
    await user.paste('sk-openai-test')
    expect(screen.getByRole('button', { name: '등록' })).toBeDisabled()
    expect(bodies.credential).toHaveLength(0)
  })

  // #192 — 등록 API 가 실패하면 서버 메시지 토스트, 성공 토스트는 없다.
  test('토큰 등록 API 실패 시 오류 토스트를 보인다', async () => {
    const { user } = open({ status: unconfigured, replies: { credential: 500 } })
    await user.click(await screen.findByTestId('assistant-token-input'))
    await user.paste('x'.repeat(40))
    await user.click(screen.getByRole('button', { name: '등록' }))
    expect(await screen.findByText('서버 오류가 발생했습니다.')).toBeInTheDocument()
    expect(screen.queryByText('개인 비서 토큰을 저장했습니다.')).not.toBeInTheDocument()
  })

  // 최소 32자 검증 — 짧으면 형식 오류 토스트만 보이고 요청은 나가지 않는다.
  test('짧은 토큰이면 형식 오류 토스트를 보이고 요청하지 않는다', async () => {
    const { user, bodies } = open({ status: unconfigured })
    await user.click(await screen.findByTestId('assistant-token-input'))
    await user.paste('x'.repeat(16))
    await user.click(screen.getByRole('button', { name: '등록' }))
    expect(await screen.findByText('토큰 형식이 올바르지 않습니다.')).toBeInTheDocument()
    expect(bodies.credential).toHaveLength(0)
  })
})

// WP-1496: Anthropic 워크스페이스 ID(선택) — 토큰 칸 아래 늘 보이고, 비우면 싣지 않고, 넣으면 다듬어 싣는다.
describe('개인 비서 — Anthropic 워크스페이스 ID', () => {
  const TOKEN = 'sk-ant-usr-' + 'a'.repeat(40)
  const NEED_WORKSPACE_MESSAGE = '이 키는 Anthropic 워크스페이스 ID 가 필요합니다. Anthropic 콘솔 Workspaces 에서 ID 를 확인해 넣어 주세요.'

  test('칸이 토큰 아래 늘 보이고, 비우면 workspaceId 없이 보낸다', async () => {
    const { user, bodies } = open({ status: unconfigured })
    await user.click(await screen.findByTestId('assistant-token-input'))
    await user.paste(TOKEN)
    expect(screen.getByRole('textbox', { name: 'Anthropic 워크스페이스 ID(선택)' })).toHaveValue('')
    await user.click(screen.getByRole('button', { name: '등록' }))
    expect(await screen.findByText('개인 비서 토큰을 저장했습니다.')).toBeInTheDocument()
    expect(bodies.credential).toEqual([{ provider: 'anthropic', token: TOKEN }])
  })

  test('넣으면 앞뒤 공백을 다듬어 workspaceId 로 보낸다', async () => {
    const { user, bodies } = open({ status: unconfigured })
    await user.click(await screen.findByTestId('assistant-token-input'))
    await user.paste(TOKEN)
    await user.click(screen.getByTestId('anthropic-workspace-id-input'))
    await user.paste('  wrkspc_01AbC ')
    await user.click(screen.getByRole('button', { name: '등록' }))
    expect(await screen.findByText('개인 비서 토큰을 저장했습니다.')).toBeInTheDocument()
    expect(bodies.credential).toEqual([{ provider: 'anthropic', token: TOKEN, workspaceId: 'wrkspc_01AbC' }])
  })

  test('공백이 섞이면 칸 아래 오류를 보이고 보내지 않는다', async () => {
    const { user, bodies } = open({ status: unconfigured })
    await user.click(await screen.findByTestId('assistant-token-input'))
    await user.paste(TOKEN)
    await user.click(screen.getByTestId('anthropic-workspace-id-input'))
    await user.paste('wrkspc 01')
    await user.click(screen.getByRole('button', { name: '등록' }))
    expect(await screen.findByTestId('anthropic-workspace-id-error')).toHaveTextContent('공백')
    expect(bodies.credential).toHaveLength(0)
  })

  test('서버가 워크스페이스 ID 가 필요하다고 거절하면 칸 아래 안내를 보이고 칸으로 초점을 옮긴다(토큰 유지)', async () => {
    const { user, bodies } = open({
      status: unconfigured,
      credentialError: { status: 400, error: 'Bad Request', message: '입력값 검증에 실패했습니다', errors: { workspaceId: NEED_WORKSPACE_MESSAGE } },
    })
    await user.click(await screen.findByTestId('assistant-token-input'))
    await user.paste(TOKEN)
    await user.click(screen.getByRole('button', { name: '등록' }))
    expect(await screen.findByTestId('anthropic-workspace-id-error')).toHaveTextContent(NEED_WORKSPACE_MESSAGE)
    expect(screen.getByTestId('anthropic-workspace-id-input')).toHaveFocus()
    expect(screen.getByTestId('assistant-token-input')).toHaveValue(TOKEN)
    expect(bodies.credential).toHaveLength(1)
  })
})

describe('개인 비서 — 등록 뒤 설정', () => {
  // #261 — 모델·생각의 깊이는 shadcn Select(combobox)이고 native <select> 가 없다.
  test('모델·생각의 깊이 선택기는 shadcn Select 로 그려진다', async () => {
    const { container } = open({ status: () => configured(), models: [SONNET] })
    expect(await screen.findByRole('combobox', { name: '모델' })).toBeInTheDocument()
    expect(screen.getByRole('combobox', { name: '생각의 깊이' })).toBeInTheDocument()
    expect(container.querySelector('select')).toBeNull()
  })

  // 모델 옵션은 GET /models 응답 그대로 — 지금 모델은 라벨로 보이고 내부 id 는 옵션 이름이 아니다.
  test('모델 선택기 옵션이 서버 모델 목록을 그대로 보이고 내부 id 는 보이지 않는다', async () => {
    const { user } = open({
      status: () => configured({ model: 'claude-sonnet-5' }),
      models: [{ id: 'claude-sonnet-5', label: 'Claude Sonnet 5' }, OPUS, { id: 'claude-haiku-4-5', label: 'Claude Haiku 4.5' }],
    })
    const combo = await screen.findByRole('combobox', { name: '모델' })
    expect(combo).toHaveTextContent('Claude Sonnet 5')
    combo.focus()
    await user.keyboard('{Enter}')
    const list = await screen.findByRole('listbox')
    expect(within(list).getAllByRole('option').map((o) => o.textContent)).toEqual(['Claude Sonnet 5', 'Claude Opus 4.8', 'Claude Haiku 4.5'])
    expect(within(list).queryByRole('option', { name: 'claude-sonnet-5' })).not.toBeInTheDocument()
  })

  // #642 — 모델 목록 응답 전에는 스켈레톤, 도착하면 Select 로 바뀐다.
  test('모델 목록 로딩 중에는 스켈레톤, 응답 뒤에는 Select', async () => {
    let release!: () => void
    const gate = new Promise<void>((r) => (release = r))
    open({ status: () => configured({ model: 'claude-sonnet-5' }), models: async () => (await gate, [{ id: 'claude-sonnet-5', label: 'Claude Sonnet 5' }]) })
    expect(await screen.findByTestId('assistant-model-loading')).toBeInTheDocument()
    expect(screen.queryByRole('combobox', { name: '모델' })).not.toBeInTheDocument()
    release()
    expect(await screen.findByRole('combobox', { name: '모델' })).toBeInTheDocument()
    expect(screen.queryByTestId('assistant-model-loading')).not.toBeInTheDocument()
  })

  // 목록 조회를 지원하지 않는 연결 — Select 대신 현재값·안내·직접 입력.
  test('모델 목록이 비면 현재값과 직접 입력 폴백을 보인다', async () => {
    open({ status: () => configured(), models: [] })
    expect(await screen.findByTestId('assistant-model-empty')).toBeInTheDocument()
    expect(screen.getByTestId('assistant-model-current')).toHaveTextContent('claude-sonnet-4-6')
    expect(screen.getByTestId('assistant-model-manual-input')).toBeInTheDocument()
    expect(screen.getByTestId('assistant-model-manual-apply')).toBeInTheDocument()
  })

  // #192 — 해제 실패는 서버 메시지 토스트, 성공 토스트 없음.
  test('개인 비서 해제 API 실패 시 오류 토스트를 보인다', async () => {
    const { user, bodies } = open({ status: () => configured(), models: [SONNET], replies: { disable: 403 } })
    await user.click(await screen.findByRole('button', { name: '연결 해제' }))
    expect(await screen.findByText('권한이 없습니다.')).toBeInTheDocument()
    expect(bodies.disable).toBe(1)
    expect(screen.queryByText('개인 비서를 해제했습니다.')).not.toBeInTheDocument()
  })

  // #198 — 모델 변경 실패가 조용히 지나가지 않는다.
  test('모델 변경 API 실패 시 오류 토스트를 보인다', async () => {
    const { user } = open({ status: () => configured(), models: [SONNET, OPUS], replies: { settings: 500 } })
    await pick(user, await screen.findByRole('combobox', { name: '모델' }), 'Claude Opus 4.8')
    expect(await screen.findByText('서버 오류가 발생했습니다.')).toBeInTheDocument()
    expect(screen.queryByText('비서 설정을 변경했습니다.')).not.toBeInTheDocument()
  })

  // 라벨로 고른 모델의 내부 id 가 PUT 으로 간다. Claude 연결은 이미지 입력 선택이 없고 vision 도 싣지 않는다.
  test('모델을 고르면 내부 id 만 PUT 하고, Claude 연결은 이미지 입력 선택을 보이지 않는다', async () => {
    const { user, bodies } = open({ status: () => configured(), models: [SONNET, OPUS] })
    await screen.findByRole('combobox', { name: '모델' })
    expect(screen.queryByTestId('assistant-vision')).not.toBeInTheDocument()
    await pick(user, modelCombo(), 'Claude Opus 4.8')
    expect(await screen.findByText('비서 설정을 변경했습니다.')).toBeInTheDocument()
    expect(bodies.settings).toEqual([{ model: 'claude-opus-4-8' }])
  })

  // #198 — 생각의 깊이 변경은 성공 토스트와 thinkingDepth payload.
  test('생각의 깊이를 바꾸면 thinkingDepth 를 PUT 하고 성공 토스트를 보인다', async () => {
    const { user, bodies } = open({ status: () => configured(), models: [SONNET] })
    // 모델 목록을 받기 전에는 지원 단계를 몰라 선택기가 잠겨 있다(WP-1322).
    await screen.findByRole('combobox', { name: '모델' })
    await pick(user, screen.getByRole('combobox', { name: '생각의 깊이' }), '낮게')
    expect(await screen.findByText('비서 설정을 변경했습니다.')).toBeInTheDocument()
    expect(bodies.settings).toEqual([{ thinkingDepth: 'LOW' }])
  })

  // WP-1322: 선택지는 「설정 안 함」 + 고른 모델이 받는 단계. Claude 는 단계를 모르면 낮게·보통·높게.
  test('생각의 깊이 선택지는 고른 모델의 지원 단계를 따른다(Claude 단계 모름 → 낮게·보통·높게)', async () => {
    const { user } = open({ status: () => configured(), models: [SONNET] })
    const depth = await screen.findByRole('combobox', { name: '생각의 깊이' })
    await waitFor(() => expect(depth).toHaveTextContent('높게'))
    depth.focus()
    await user.keyboard('{Enter}')
    const names = (await screen.findAllByRole('option')).map((o) => o.textContent)
    expect(names).toEqual(['설정 안 함', '낮게', '보통', '높게'])
  })

  test('모델이 받는 단계가 있으면 그대로(매우 높게·최대 포함), 저장값을 받지 않으면 바로 아래 단계로 보인다', async () => {
    const { user } = open({
      status: () => configured({ thinkingDepth: 'MAX' }),
      models: [{ ...SONNET, efforts: ['LOW', 'HIGH', 'XHIGH'] }],
    })
    const depth = await screen.findByRole('combobox', { name: '생각의 깊이' })
    await waitFor(() => expect(depth).toHaveTextContent('매우 높게'))
    depth.focus()
    await user.keyboard('{Enter}')
    expect((await screen.findAllByRole('option')).map((o) => o.textContent)).toEqual(['설정 안 함', '낮게', '높게', '매우 높게'])
  })

  test('OpenAI 호환 모델이 단계를 모르면 「설정 안 함」만', async () => {
    const { user } = open({
      status: () => configured({ provider: 'opencode', model: 'p/qwen3', thinkingDepth: 'HIGH' }),
      provider: 'opencode',
      models: [{ id: 'p/qwen3', label: 'p/qwen3', efforts: null }],
    })
    const depth = await screen.findByRole('combobox', { name: '생각의 깊이' })
    await waitFor(() => expect(depth).toHaveTextContent('설정 안 함'))
    depth.focus()
    await user.keyboard('{Enter}')
    expect((await screen.findAllByRole('option')).map((o) => o.textContent)).toEqual(['설정 안 함'])
  })

  test('저장된 깊이를 받지 않는 모델로 바꾸면 보정한 깊이를 같은 요청으로 저장한다', async () => {
    const { user, bodies } = open({
      status: () => configured({ thinkingDepth: 'MAX' }),
      models: [
        { ...SONNET, efforts: ['LOW', 'MEDIUM', 'HIGH', 'XHIGH', 'MAX'] },
        { ...OPUS, efforts: ['LOW', 'MEDIUM'] },
      ],
    })
    await screen.findByRole('combobox', { name: '모델' })
    await pick(user, modelCombo(), 'Claude Opus 4.8')
    expect(await screen.findByText('비서 설정을 변경했습니다.')).toBeInTheDocument()
    expect(bodies.settings).toEqual([{ model: 'claude-opus-4-8', thinkingDepth: 'MEDIUM' }])
  })

  // WP-1322 회귀: OpenAI 호환 연결을 해제하고 Claude 를 등록하면 모델 드롭다운이 예전 OpenAI 호환 모델을 그대로 보였다(모델 목록 캐시가 남음).
  test('연결 해제 뒤 Claude 를 등록하면 모델 목록을 새 연결 기준으로 다시 불러온다', async () => {
    let state: 'opencode' | 'none' | 'claude' = 'opencode'
    const { user } = open({
      status: () =>
        state === 'opencode'
          ? configured({ provider: 'opencode', model: BEDROCK_MODELS[0].id })
          : state === 'claude'
            ? configured()
            : unconfigured(),
      models: async () => (state === 'opencode' ? BEDROCK_MODELS : [SONNET, OPUS]),
    })
    await waitFor(() => expect(modelCombo()).toHaveTextContent('GPT-OSS 120B'))
    state = 'none'
    await user.click(screen.getByRole('button', { name: '연결 해제' }))
    await user.click(await screen.findByTestId('assistant-token-input'))
    await user.paste('sk-ant-oat01-' + 'x'.repeat(40))
    state = 'claude'
    await user.click(screen.getByRole('button', { name: '등록' }))
    await waitFor(() => expect(modelCombo()).toHaveTextContent('Claude Sonnet 4.6'))
    modelCombo().focus()
    await user.keyboard('{Enter}')
    const names = (await screen.findAllByRole('option')).map((o) => o.textContent)
    expect(names).toEqual(['Claude Sonnet 4.6', 'Claude Opus 4.8'])
  })

  // 이름은 명시적 저장 — 서버값이 초깃값, 저장하면 PUT /name payload 와 성공 토스트.
  test('이름을 바꿔 저장하면 PUT /name 에 새 이름을 보내고 성공 토스트를 보인다', async () => {
    const { user, bodies } = open({ status: () => configured({ name: '개인 비서' }), models: [SONNET] })
    const input = await screen.findByTestId('assistant-name-input')
    expect(input).toHaveValue('개인 비서')
    await user.clear(input)
    await user.paste('나만의 비서')
    await user.click(screen.getByTestId('assistant-name-save'))
    expect(await screen.findByText('개인 비서 이름을 변경했습니다.')).toBeInTheDocument()
    expect(bodies.name).toEqual([{ name: '나만의 비서' }])
  })

  // #607 — 그대로·비움·공백뿐이면 저장 비활성, 새 이름이면 활성. 요청은 나가지 않는다.
  test('이름이 그대로이거나 비었거나 공백뿐이면 저장 버튼이 비활성이다', async () => {
    const { user, bodies } = open({ status: () => configured({ name: '개인 비서' }), models: [SONNET] })
    const input = await screen.findByTestId('assistant-name-input')
    const save = screen.getByTestId('assistant-name-save')
    expect(save).toBeDisabled()
    await user.clear(input)
    expect(save).toBeDisabled()
    await user.paste('   ')
    expect(save).toBeDisabled()
    await user.clear(input)
    await user.paste('나만의 비서')
    expect(save).toBeEnabled()
    expect(bodies.name).toHaveLength(0)
  })

  // #264 — tokenLabel 이 없으면 「라벨 없음」 같은 개발자 문구 없이 배지만, 있으면 라벨을 그대로 보인다.
  test('토큰 라벨이 없으면 라벨 없음 문구가 없고, 있으면 라벨을 보인다', async () => {
    const first = open({ status: () => configured(), models: [SONNET] })
    const box = await screen.findByTestId('assistant-configured')
    expect(box).not.toHaveTextContent('라벨 없음')
    expect(within(box).getByTestId('assistant-connection-badge')).toHaveTextContent('Claude 구독')
    first.unmount()
    open({ status: () => configured({ tokenLabel: '내 토큰' }), models: [SONNET] })
    expect(await screen.findByTestId('assistant-configured')).toHaveTextContent('내 토큰')
  })
})

// WP-1893: 「모델 불러오기」 응답이 오기 전에 연결(주소·키)을 바꾸면 늦게 온 앞 응답은 버린다.
describe('개인 비서 — 늦게 온 프로브 응답 (WP-1893)', () => {
  /** pending 이 끝나(버튼 문구가 돌아와) 응답이 처리됐음을 기다린다. */
  const probeSettled = () =>
    waitFor(() => expect(screen.getByTestId('credential-probe-models')).toHaveTextContent('모델 불러오기'))
  /** 「모델 불러오기」 502 실패 응답 — 서버 한국어 문구 그대로 보인다(WP-1884). */
  const probeFails = () => HttpResponse.json({ message: '프로바이더 연결에 실패했습니다' }, { status: 502 })

  test('프로브 도중 주소를 바꾸면 늦게 온 앞 목록을 버린다', async () => {
    const { promise: held, release } = gate()
    const { user } = open({
      status: unconfigured,
      probeReply: async () => {
        await held
        return HttpResponse.json({ models: BEDROCK_MODELS })
      },
    })
    await probeOpenAi(user)
    await user.type(screen.getByTestId('credential-base-url'), 'x')
    release()
    await probeSettled()
    expect(screen.queryByTestId('credential-model-select')).not.toBeInTheDocument()
  })

  test('프로브 도중 키를 바꾸면 늦게 온 앞 실패를 버린다', async () => {
    const { promise: held, release } = gate()
    const { user } = open({
      status: unconfigured,
      probeReply: async () => {
        await held
        return probeFails()
      },
    })
    await probeOpenAi(user)
    await user.type(screen.getByTestId('credential-api-key'), 'x')
    release()
    await probeSettled()
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
    expect(screen.queryByTestId('credential-model-manual')).not.toBeInTheDocument()
  })

  test('앞 응답을 버린 뒤 다시 불러오면 새 목록이 보인다', async () => {
    const { promise: held, release } = gate()
    const { user } = open({
      status: unconfigured,
      probeReply: async (call) => {
        if (call === 1) {
          await held
          return HttpResponse.json({ models: [SONNET] })
        }
        return HttpResponse.json({ models: BEDROCK_MODELS })
      },
    })
    await probeOpenAi(user)
    await user.type(screen.getByTestId('credential-base-url'), 'x')
    release()
    await probeSettled()
    await user.click(screen.getByTestId('credential-probe-models'))
    await pick(user, await screen.findByTestId('credential-model-select'), 'Claude 3.5 Sonnet')
    // 고른 뒤 트리거 글자가 고른 모델이어야 한다(닫힌 목록의 옵션 부재 단언은 늘 통과해 공허하다).
    expect(screen.getByTestId('credential-model-select')).toHaveTextContent('Claude 3.5 Sonnet')
  })

  test('같은 연결로 다시 불러와 성공하면 숨은 직접 입력 모델이 남지 않아 등록이 막힌다', async () => {
    const { user } = open({
      status: unconfigured,
      probeReply: async (call) => {
        if (call === 1) return probeFails()
        return HttpResponse.json({ models: BEDROCK_MODELS })
      },
    })
    await probeOpenAi(user)
    await user.click(await screen.findByTestId('credential-model-manual'))
    await user.paste('gpt-4o-mini')
    await user.click(screen.getByTestId('credential-probe-models'))
    await screen.findByTestId('credential-model-select')
    expect(screen.queryByTestId('credential-model-manual')).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: '등록' })).toBeDisabled()
  })

  test('직접 입력 뒤 다시 불러오는 동안에는 등록할 수 없다', async () => {
    const { promise: held, release } = gate()
    const { user, bodies } = open({
      status: unconfigured,
      probeReply: async (call) => {
        if (call === 1) return probeFails()
        await held
        return HttpResponse.json({ models: BEDROCK_MODELS })
      },
    })
    await probeOpenAi(user)
    await user.click(await screen.findByTestId('credential-model-manual'))
    await user.paste('gpt-4o-mini')
    expect(screen.getByRole('button', { name: '등록' })).toBeEnabled()
    await user.click(screen.getByTestId('credential-probe-models'))
    // 불러오는 중에는 숨겨질 직접 입력 값이 남아 있어도 등록 단추가 막힌다.
    await waitFor(() => expect(screen.getByRole('button', { name: '등록' })).toBeDisabled())
    release()
    await screen.findByTestId('credential-model-select')
    expect(bodies.credential).toHaveLength(0)
  })

  // WP-1900: 연결을 바꾸면 앞 요청을 끊으므로, 앞 요청이 끝나기를 기다리지 않고 곧바로 다시 불러오거나 등록할 수 있다.
  test('프로브 도중 주소를 바꾸면 앞 요청이 끝나기 전에 다시 불러올 수 있다 (WP-1900)', async () => {
    const { promise: held, release } = gate()
    const { user } = open({
      status: unconfigured,
      probeReply: async (call) => {
        if (call === 1) {
          await held
          return HttpResponse.json({ models: [SONNET] })
        }
        return HttpResponse.json({ models: BEDROCK_MODELS })
      },
    })
    await probeOpenAi(user)
    await user.type(screen.getByTestId('credential-base-url'), 'x')
    // 앞 요청은 아직 붙잡혀 있어도 단추가 곧바로 풀린다.
    const probeButton = screen.getByTestId('credential-probe-models')
    expect(probeButton).toHaveTextContent('모델 불러오기')
    expect(probeButton).toBeEnabled()
    await user.click(probeButton)
    expect(await screen.findByTestId('credential-model-select')).toBeInTheDocument()
    release()
  })

  test('프로브 도중 주소를 바꾸면 앞 요청이 도는 동안에도 직접 입력 모델로 등록할 수 있다 (WP-1900)', async () => {
    const { promise: held, release } = gate()
    const { user, bodies } = open({
      status: unconfigured,
      probeReply: async (call) => {
        if (call === 1) {
          await held
          return HttpResponse.json({ models: BEDROCK_MODELS })
        }
        return probeFails()
      },
    })
    await probeOpenAi(user)
    await user.type(screen.getByTestId('credential-base-url'), 'x')
    await user.click(screen.getByTestId('credential-probe-models'))
    await user.click(await screen.findByTestId('credential-model-manual'))
    await user.paste('gpt-4o-mini')
    await user.click(screen.getByRole('button', { name: '등록' }))
    expect(await screen.findByText('개인 비서를 등록했습니다.')).toBeInTheDocument()
    expect(bodies.credential).toHaveLength(1)
    const body = bodies.credential[0] as { model: string; providerConfig: { options: { baseURL: string } } }
    expect(body.model).toBe('amazon-bedrock-openai/gpt-4o-mini')
    expect(body.providerConfig.options.baseURL).toBe('https://api.openai.com/v1x')
    release()
  })

  test('불러온 목록이 있는 상태에서 주소를 고치면 모델 선택이 사라진다', async () => {
    const { user } = open({ status: unconfigured, probeModels: BEDROCK_MODELS })
    await probeOpenAi(user)
    await screen.findByTestId('credential-model-select')
    await user.type(screen.getByTestId('credential-base-url'), 'x')
    expect(screen.queryByTestId('credential-model-select')).not.toBeInTheDocument()
  })

  // WP-1900 리뷰 반려 ①: 연결 종류를 바꿔도 clearLoadedModels 를 부르지 않으면 고른 모델·직접 입력이 남아,
  // opencode 로 돌아왔을 때 화면에 없는 모델로 「등록」이 켜진다.
  test('모델을 고른 뒤 연결 종류를 바꿨다 돌아오면 「등록」이 막힌다 (WP-1900)', async () => {
    const { user, bodies } = open({ status: unconfigured, probeModels: BEDROCK_MODELS })
    await probeOpenAi(user)
    await pick(user, await screen.findByTestId('credential-model-select'), 'GPT-OSS 120B')
    expect(screen.getByRole('button', { name: '등록' })).toBeEnabled()

    await user.click(await screen.findByTestId('credential-provider-anthropic'))
    await user.click(await screen.findByTestId('credential-provider-opencode'))
    // 목록 칸이 사라졌고 남은 selectedModel 도 비어 있어 등록이 막혀야 한다(WP-1893·1895·1622 가 막던 숨은 id 등록).
    expect(screen.queryByTestId('credential-model-select')).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: '등록' })).toBeDisabled()
    expect(bodies.credential).toHaveLength(0)
  })

  // WP-1900 리뷰 후속: 연결 종류를 바꿔도 clear 를 부르지 않으면 앞 요청이 계속 돌아, 응답이 오면 늦은 목록·오류가
  // 남아 다시 opencode 로 돌아왔을 때 그대로 보인다.
  test('연결 종류를 바꾸면 진행 중이던 프로브가 끊기고 끝난 늦은 응답도 목록·오류로 남지 않는다 (WP-1900)', async () => {
    const { promise: held, release } = gate()
    let responded = false
    const { user } = open({
      status: unconfigured,
      probeReply: async () => {
        await held
        responded = true
        return HttpResponse.json({ models: BEDROCK_MODELS })
      },
    })
    await probeOpenAi(user)
    await waitFor(() => expect(screen.getByTestId('credential-probe-models')).toHaveTextContent('불러오는 중…'))
    await user.click(await screen.findByTestId('credential-provider-anthropic'))
    release()
    // 늦은 응답이 끝난 뒤에 단언한다 — 취소된 요청이라 결과를 받지 못해야 목록·오류가 없다.
    await waitFor(() => expect(responded).toBe(true))
    await letLateResponseArrive()
    await user.click(await screen.findByTestId('credential-provider-opencode'))
    expect(screen.queryByTestId('credential-model-select')).not.toBeInTheDocument()
    expect(screen.queryByTestId('credential-model-manual')).not.toBeInTheDocument()
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
    expect(screen.getByTestId('credential-probe-models')).toHaveTextContent('모델 불러오기')
  })
})

// WP-2174: 개인 비서 연결 방식 「Gen:iA」 — 토큰 칸 없는 브라우저 로그인, 완료 → 자동 프로브 → 등록 payload(토큰·메타),
// 연결됨 화면의 배지·이메일·만료 예정·다시 로그인. 폴링(시작 응답 캐시 → 2초 뒤 첫 조회)은 관리자 Gen:iA
// 테스트(agentAccountGeniaLogin.test.tsx)와 같은 가짜 시계 패턴으로 본다.
describe('개인 비서 — Gen:iA 연결 (WP-2174)', () => {
  beforeEach(() => {
    // clear* 도 함께 가짜로 — 빠뜨리면 가짜 setInterval 을 진짜 clearInterval 이 지우지 못해 성공 뒤에도 폴링 타이머가 남는다.
    vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'], shouldAdvanceTime: true })
  })
  afterEach(() => {
    vi.useRealTimers()
  })

  /** 상태 조회 한 번만큼 시계를 돌린다 — 시작 응답이 캐시에 실려 첫 폴링은 2초 뒤에야 나간다(GENIA_LOGIN_POLL_MS 공유). */
  const tickPoll = () => vi.advanceTimersByTimeAsync(GENIA_LOGIN_POLL_MS)

  // 완료 기준 1 — Gen:iA 카드를 고르면 토큰·BaseURL 칸 대신 브라우저 로그인 칸이 보인다.
  test('geniaCard_showsLoginButtonInsteadOfToken', async () => {
    const { user } = open({ status: unconfigured })
    await user.click(await screen.findByTestId('credential-provider-genia'))
    expect(screen.queryByTestId('assistant-token-input')).not.toBeInTheDocument()
    expect(screen.queryByTestId('credential-base-url')).not.toBeInTheDocument()
    expect(screen.queryByTestId('credential-api-key')).not.toBeInTheDocument()
    expect(screen.queryByTestId('credential-preset')).not.toBeInTheDocument()
    expect(await screen.findByTestId('genia-login-start')).toHaveTextContent('로그인')
  })

  // 완료 기준 2 — 폴링 SUCCEEDED 로 이메일이 보이고, 자동 프로브 모델에서 골라 등록하면
  // payload 에 providerId 'genia' 토큰·주소 와 geniaLogin 메타가 실린다.
  test('geniaLoginSuccess_showsEmailAndModels_thenRegisters', async () => {
    let done = false
    const { user, bodies } = open({
      status: () =>
        done
          ? configured({ provider: 'opencode', model: 'genia/gpt-5', loginSource: 'genia', loginEmail: 'test@x', loginExpiresAt: GENIA_TOKEN_EXPIRES })
          : unconfigured(),
      probeModels: [{ id: 'genia/gpt-5', label: 'GPT-5' }],
      models: [{ id: 'genia/gpt-5', label: 'GPT-5' }],
      onCredential: () => (done = true),
    })
    await user.click(await screen.findByTestId('credential-provider-genia'))
    await user.click(screen.getByTestId('genia-login-start'))
    // 시작 응답이 캐시에 실려 대기 화면(새 탭 링크)이 곧바로 보인다
    await screen.findByTestId('genia-login-open')
    await tickPoll()
    // 완료 → 「로그인됨」 + 자동 프로브 → 모델 목록
    expect(await screen.findByTestId('genia-login-done')).toHaveTextContent('로그인됨 — test@x')
    const select = await screen.findByTestId('credential-model-select')
    await pick(user, select, 'GPT-5')
    await user.click(screen.getByRole('button', { name: '등록' }))
    expect(await screen.findByText('개인 비서를 등록했습니다.')).toBeInTheDocument()
    expect(bodies.credential).toEqual([
      {
        provider: 'opencode',
        providerConfig: { providerId: 'genia', options: { baseURL: GENIA_BASE_URL, apiKey: 'at-genia' } },
        model: 'genia/gpt-5',
        geniaLogin: { email: 'test@x', expiresAt: GENIA_TOKEN_EXPIRES },
      },
    ])
    expect(await screen.findByTestId('assistant-connection-badge')).toHaveTextContent('Gen:iA')
  })

  // 완료 기준 5 — 연결됨 화면에 Gen:iA 배지·이메일·「로그인 만료 예정」 날짜·「다시 로그인」 이 보인다.
  // WP-2175: 만료까지 7일이 넘으면 배지가 없다(지금과 같은 화면) — 예정 문구와 단추 모양도 그대로다.
  test('connected_showsGeniaBadgeEmailExpiryAndRelogin', async () => {
    open({
      status: () =>
        configured({ provider: 'opencode', model: 'genia/gpt-5', loginSource: 'genia', loginEmail: 'test@x', loginExpiresAt: GENIA_TOKEN_EXPIRES }),
      models: [{ id: 'genia/gpt-5', label: 'GPT-5' }],
    })
    expect(await screen.findByTestId('assistant-connection-badge')).toHaveTextContent('Gen:iA')
    const row = await screen.findByTestId('assistant-genia-connected')
    expect(row).toHaveTextContent('test@x')
    expect(row).toHaveTextContent('로그인 만료 예정 2099-12-31')
    // 배지 없음(7일 넘음) — 예정 문구는 기존 그대로, 「다시 로그인」 은 평소 모양(outline)이다.
    expect(within(row).queryByTestId('assistant-login-expiry-badge')).not.toBeInTheDocument()
    expect(within(row).getByTestId('assistant-genia-relogin')).toHaveAttribute('data-variant', 'outline')
    expect(within(row).getByRole('button', { name: '다시 로그인' })).toBeInTheDocument()
  })

  // WP-2175: 만료가 이미 지난 로그인은 「만료 예정」이 아니라 파괴적 배지 「로그인 만료」로 보인다(미래처럼 읽히지 않게).
  test('connected_showsExpiredLoginWhenDatePassed', async () => {
    open({
      status: () =>
        configured({
          provider: 'opencode',
          model: 'genia/gpt-5',
          loginSource: 'genia',
          loginEmail: 'test@x',
          loginExpiresAt: '2020-01-01T12:00:00+09:00',
        }),
      models: [{ id: 'genia/gpt-5', label: 'GPT-5' }],
    })
    const row = await screen.findByTestId('assistant-genia-connected')
    const badge = within(row).getByTestId('assistant-login-expiry-badge')
    expect(badge).toHaveAttribute('data-variant', 'destructive')
    expect(badge).toHaveTextContent('로그인 만료')
    expect(row).not.toHaveTextContent('로그인 만료 예정')
    // 리뷰 후속 ④ — 배지가 뜬 자리에도 만료 날짜가 배지 옆에 나온다(배지만으로는 언제 만료됐는지 알 수 없다).
    expect(within(row).getByTestId('assistant-login-expiry-date')).toHaveTextContent('만료 2020-01-01')
  })

  // WP-2175: 만료 7일 안(정각 포함 — 서버 알림과 같은 기준)이면 경고 배지와 남은 일수를 보인다.
  test('7일_안이면_warning_배지와_일수를_보인다', async () => {
    vi.setSystemTime(new Date('2026-06-15T12:00:00+09:00'))
    open({
      status: () =>
        configured({
          provider: 'opencode',
          model: 'genia/gpt-5',
          loginSource: 'genia',
          loginEmail: 'test@x',
          loginExpiresAt: '2026-06-21T12:00:00+09:00',
        }),
      models: [{ id: 'genia/gpt-5', label: 'GPT-5' }],
    })
    const row = await screen.findByTestId('assistant-genia-connected')
    const badge = within(row).getByTestId('assistant-login-expiry-badge')
    expect(badge).toHaveAttribute('data-variant', 'warning')
    expect(badge).toHaveTextContent('만료 6일 전')
    expect(row).not.toHaveTextContent('로그인 만료 예정')
    // 리뷰 후속 ④ — 배지 옆에 만료 날짜가 함께 나온다.
    expect(within(row).getByTestId('assistant-login-expiry-date')).toHaveTextContent('만료 2026-06-21')
  })

  // WP-2175: 7일 안·만료일 때만 「다시 로그인」 단추를 primary 로 강조한다(시안 12280) — 그 밖은 평소 outline.
  test.each([
    ['7일 안', '2026-06-21T12:00:00+09:00'],
    ['만료', '2020-01-01T12:00:00+09:00'],
  ] as const)('%s 일 때 다시 로그인 단추가 강조된다', async (_, loginExpiresAt) => {
    vi.setSystemTime(new Date('2026-06-15T12:00:00+09:00'))
    open({
      status: () =>
        configured({
          provider: 'opencode',
          model: 'genia/gpt-5',
          loginSource: 'genia',
          loginEmail: 'test@x',
          loginExpiresAt,
        }),
      models: [{ id: 'genia/gpt-5', label: 'GPT-5' }],
    })
    const row = await screen.findByTestId('assistant-genia-connected')
    expect(within(row).getByTestId('assistant-genia-relogin')).toHaveAttribute('data-variant', 'default')
  })

  // 완료 기준 6(웹 쪽) — 다시 로그인 완료 → 같은 모델로 재등록만 한다. model 을 그대로,
  // thinkingDepth·name 은 등록 payload 에 싣지 않아 서버 값(깊이·이름)이 그대로 유지된다.
  // 이미지 입력 지정(vision)은 자격증명 payload 에 담아 승계한다 — revoke+insert 로 새 행을 세우는 재등록이라
  // 실어 보내지 않으면 지정이 사라져 셀렉트가 「자동 감지」로 돌아간다(WP-2174 리뷰 Important).
  test('relogin_keepsModelAndThinkingDepth', async () => {
    const { user, bodies } = open({
      status: () =>
        configured({
          provider: 'opencode',
          model: 'genia/gpt-5',
          thinkingDepth: 'HIGH',
          name: '내 비서',
          vision: false,
          loginSource: 'genia',
          loginEmail: 'test@x',
          loginExpiresAt: GENIA_TOKEN_EXPIRES,
        }),
      models: [{ id: 'genia/gpt-5', label: 'GPT-5' }],
    })
    await user.click(await screen.findByRole('button', { name: '다시 로그인' }))
    await user.click(await screen.findByTestId('genia-login-start'))
    await screen.findByTestId('genia-login-open')
    await tickPoll()
    await screen.findByTestId('genia-login-done')
    expect(await screen.findByText('개인 비서를 등록했습니다.')).toBeInTheDocument()
    await waitFor(() => expect(bodies.credential).toHaveLength(1))
    const body = bodies.credential[0] as Record<string, unknown>
    expect(body).toMatchObject({
      provider: 'opencode',
      providerConfig: {
        providerId: 'genia',
        options: { baseURL: GENIA_BASE_URL, apiKey: 'at-genia' },
        // 이미지 입력 지정 승계 — 지금 모델 키의 boolean 맵(자동 감지면 키 자체가 없다).
        vision: { 'genia/gpt-5': false },
      },
      model: 'genia/gpt-5',
      geniaLogin: { email: 'test@x', expiresAt: GENIA_TOKEN_EXPIRES },
    })
    expect(body).not.toHaveProperty('thinkingDepth')
    expect(body).not.toHaveProperty('name')
    // 설정 PUT 은 따로 없다 — 재등록이 모델·생각의 깊이를 건드리지 않음을 함께 본다
    expect(bodies.settings).toEqual([])
  })

  // 배선 — 실패(FAILED)도 개인 비서 경로에서 사유와 다시 시도로 보인다(관리자 칸과 같은 상태머신).
  test('geniaLoginFailed_showsServerReasonAndRetry', async () => {
    const { user } = open({
      status: unconfigured,
      geniaPoll: {
        id: 'login-1',
        status: 'FAILED',
        authorizeUrl: null,
        expiresAt: GENIA_TOKEN_EXPIRES,
        accountId: null,
        accountEmail: null,
        errorMessage: 'Microsoft 로그인에 실패했어요',
        accessToken: null,
        baseURL: null,
      },
    })
    await user.click(await screen.findByTestId('credential-provider-genia'))
    await user.click(screen.getByTestId('genia-login-start'))
    await screen.findByTestId('genia-login-open')
    await tickPoll()
    expect(await screen.findByTestId('genia-login-error')).toHaveTextContent('Microsoft 로그인에 실패했어요')
    expect(screen.getByTestId('genia-login-retry')).toBeInTheDocument()
  })
})

// 이미지 입력(vision) 선택 — 선택 상자 값 ↔ 모델 id 키의 vision 전송. 값 변환은 visionConfig.test.ts·suggestionModel.test.ts 가 맡고 여기서는 화면 연결을 본다.
describe('개인 비서 — 이미지 입력 선택 (E2E 에서 옮김)', () => {
  const GPT_OSS = 'amazon-bedrock-openai/openai.gpt-oss-120b-1:0'

  test('opencode 이미지 입력 — 기본 자동 감지, 볼 수 있음을 고르면 모델 id 키의 vision 이 전송된다', async () => {
    let done = false
    const { user, bodies } = open({
      status: () => (done ? configured({ provider: 'opencode' }) : unconfigured()),
      probeModels: BEDROCK_MODELS,
      onCredential: () => (done = true),
    })
    await user.click(await screen.findByTestId('credential-provider-opencode'))
    // 모델을 고르기 전에는 이미지 입력 선택이 없다.
    expect(screen.queryByTestId('credential-vision')).not.toBeInTheDocument()
    await user.click(screen.getByTestId('credential-api-key'))
    await user.paste('sk-bedrock-test-key')
    await user.click(screen.getByTestId('credential-probe-models'))
    await pick(user, await screen.findByTestId('credential-model-select'), 'GPT-OSS 120B')

    const vision = await screen.findByTestId('credential-vision')
    expect(vision).toHaveTextContent('자동 감지')
    await pick(user, vision, '볼 수 있음')
    await waitFor(() => expect(screen.getByTestId('credential-vision')).toHaveTextContent('볼 수 있음'))

    await user.click(screen.getByRole('button', { name: '등록' }))
    expect(await screen.findByText('개인 비서를 등록했습니다.')).toBeInTheDocument()
    expect(bodies.credential).toHaveLength(1)
    expect((bodies.credential[0] as { providerConfig: { vision?: unknown } }).providerConfig.vision).toEqual({ [GPT_OSS]: true })
  })

  // 직접 입력 중 키를 칠 때마다 선택이 지워지지 않는다 — 선택은 그때의 모델 id 에만 적용되고,
  // 같은 id 로 정리되는 입력(끝 공백)에는 유지, 다른 id 가 되면 자동 감지로 보인다(WP-250 최종 리뷰).
  test('opencode 수동 입력 — 선택은 그 모델 id 에만 적용되고 같은 id 로 정리되는 입력에는 유지된다', async () => {
    const { user, bodies } = open({ status: unconfigured, replies: { probe: 502 } })
    await probeOpenAi(user)
    const manual = await screen.findByTestId('credential-model-manual')
    await user.click(manual)
    await user.paste('gpt-4o')
    await pick(user, screen.getByTestId('credential-vision'), '볼 수 있음')
    await waitFor(() => expect(screen.getByTestId('credential-vision')).toHaveTextContent('볼 수 있음'))

    // 끝 공백은 제출 id 가 같아(앞뒤 공백 정리) 선택이 그대로다 — 지울 때도 마찬가지.
    await user.type(manual, ' ')
    expect(screen.getByTestId('credential-vision')).toHaveTextContent('볼 수 있음')
    await user.type(manual, '{Backspace}')
    expect(screen.getByTestId('credential-vision')).toHaveTextContent('볼 수 있음')

    // 다른 모델 id 가 되면 자동 감지로 보인다(이전 모델의 지정이 따라가지 않는다).
    await user.type(manual, '-mini')
    expect(screen.getByTestId('credential-vision')).toHaveTextContent('자동 감지')
    await pick(user, screen.getByTestId('credential-vision'), '볼 수 없음')

    await user.click(screen.getByRole('button', { name: '등록' }))
    expect(await screen.findByText('개인 비서를 등록했습니다.')).toBeInTheDocument()
    expect(bodies.credential).toHaveLength(1)
    const body = bodies.credential[0] as { model: string; providerConfig: { vision?: unknown } }
    expect(body.model).toBe('amazon-bedrock-openai/gpt-4o-mini')
    expect(body.providerConfig.vision).toEqual({ 'amazon-bedrock-openai/gpt-4o-mini': false })
  })

  // 등록 후에도 이미지 입력을 지정할 수 있다 — 설정 PUT 을 서버처럼 상태에 반영해 「모델 바꾸기 → vision:null(자동 감지에서 시작)」,
  // 「이미지 입력만 바꾸기 → 지금 모델에」 를 요청 본문으로 확인한다.
  test('등록 후 opencode(모델 목록 없음) — 직접 입력으로 모델을 바꿔도 vision:null 로 자동 감지에서 시작한다', async () => {
    // 생각의 깊이는 설정 안 함 — 단계를 모르는 OpenAI 호환 모델로 바꿔도 깊이 보정이 같은 요청에 섞이지 않게.
    let st = configured({ provider: 'opencode', model: 'openai/gpt-4.1', vision: false, thinkingDepth: 'DEFAULT' })
    const settingsSeen: { model?: string; vision?: boolean | null }[] = []
    const { user, bodies } = open({
      status: () => {
        // PUT 이 쌓인 만큼 서버 상태에 반영한다(모델이 바뀌면 vision 은 null 로 시작).
        for (const b of bodies.settings.slice(settingsSeen.length) as { model?: string; vision?: boolean | null }[]) {
          settingsSeen.push(b)
          st = { ...st, ...(b.model !== undefined && { model: b.model, vision: null }), ...('vision' in b && { vision: b.vision }) }
        }
        return st
      },
      models: [],
      provider: 'opencode',
    })
    const vision = await screen.findByTestId('assistant-vision')
    // 지금 모델에 저장된 지정이 초깃값으로 보인다.
    expect(vision).toHaveTextContent('볼 수 없음')

    await user.click(await screen.findByTestId('assistant-model-manual-input'))
    await user.paste('my-custom-vl')
    await user.click(screen.getByTestId('assistant-model-manual-apply'))
    await waitFor(() => expect(bodies.settings.at(-1)).toEqual({ model: 'openai/my-custom-vl', vision: null }))
    await waitFor(() => expect(screen.getByTestId('assistant-vision')).toHaveTextContent('자동 감지'))

    // 새 모델에 직접 지정하면 그 모델에만 저장된다.
    await pick(user, screen.getByTestId('assistant-vision'), '볼 수 없음')
    await waitFor(() => expect(bodies.settings.at(-1)).toEqual({ vision: false }))
  })
})
