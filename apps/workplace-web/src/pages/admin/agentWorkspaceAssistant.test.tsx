// 설정 > 에이전트 — 공통 비서(AI 연결 및 모델) 화면 컴포넌트 테스트(WP-971, WP-966).
// 공통 비서 지정 프로브 실패 확인·취소, 해제 경고 확인·취소, 토큰 없음 게이트, 활성 토큰 없음 경고, 모델 목록·빈 목록·변경 실패 토스트,
// OpenAI 호환 연결의 이미지 입력 저장 규칙(모델을 바꾸면 vision:null)은 에이전트 상세의 AgentConnectionSection 하나로 판정되고,
// 진입 안내 배너 두 가지와 개인 비서 표시 토글(includePersonal 재조회)은 목록 화면(AgentManagementPage)으로 판정된다.
// e2e/pages/agent-workspace-assistant.spec.ts·workspace-assistant.spec.ts 에서 옮겼다 — 화면 배선(지정 → PUT)은
// agent-workspace-assistant.spec.ts 의 @wiring 1건이 지킨다. 둘 다 renderScreen 으로 띄운다(App 부팅·앱 셸 없이).
import { screen, waitFor, within } from '@testing-library/react'
import type { UserEvent } from '@testing-library/user-event'
import { http, HttpResponse } from 'msw'
import { describe, expect, test, vi } from 'vitest'

import AgentManagementPage from '@/pages/admin/AgentManagementPage'
import { AgentConnectionSection } from '@/pages/admin/components/AgentConnectionSection'
import { agentRuntimeApi } from '@/test/kits/admin/agentRuntime'
import { MOCK_ADMIN_ROLE, MOCK_USER_ROLE } from '@/test/msw/baseHandlers'
import { server } from '@/test/msw/server'
import { renderScreen } from '@/test/renderScreen'
import type { AgentResponse } from '@/types/agent'
import type { WorkspaceAssistant } from '@/types/assistant'
import type { ProviderCredentialMeta } from '@/types/providerCredential'

const AGENT_ID = 5
const ADMIN = { roles: [MOCK_ADMIN_ROLE, MOCK_USER_ROLE], isAdmin: true, refreshUser: vi.fn(async () => {}) }

const agent = (o: Partial<AgentResponse> = {}): AgentResponse =>
  ({
    id: AGENT_ID, username: 'ai_bot', name: 'AI 봇', email: 'ai@bot.local', kind: 'AGENT', isActive: true,
    createdAt: '2026-05-31T00:00:00Z', type: 'REGULAR', ownerName: null, ...o,
  }) as AgentResponse

const credential = (o: Partial<ProviderCredentialMeta> = {}): ProviderCredentialMeta => ({
  id: 1, provider: 'anthropic', baseUrl: null, label: 'ai-token', createdAt: '2026-05-31T00:00:00Z', lastUsedAt: null, ...o,
})

const unassigned = (): WorkspaceAssistant => ({ agentUserId: null, agentName: null, hasActiveToken: false, model: null, thinkingDepth: null })
const current = (o: Partial<WorkspaceAssistant> = {}): WorkspaceAssistant => ({
  agentUserId: AGENT_ID, agentName: 'AI 봇', hasActiveToken: true, model: 'claude-sonnet-4-6', thinkingDepth: 'HIGH', ...o,
})

type Model = { id: string; label: string; efforts?: string[] | null }

/**
 * 에이전트 상세의 「AI 연결 및 모델」 섹션을 띄운다. ws 는 요청마다 불러 PUT·DELETE 뒤 재조회를 서버처럼 반영한다.
 * 모델 목록은 models(배열 또는 상태 코드), 설정 PUT 은 settingsStatus 로 응답을 정한다. 쓰기 요청은 calls 에 모은다.
 */
function openSection(opts: {
  ws: WorkspaceAssistant
  credential: ProviderCredentialMeta | null
  models?: Model[] | 502 | (() => Model[])
  provider?: string
  settingsStatus?: number
  /** 관리자가 설정할 수 있는 에이전트인지 — 개인 비서면 false(WP-1170). 기본 true. */
  canConfigure?: boolean
}) {
  let ws = opts.ws
  let cred = opts.credential
  const calls = { put: [] as unknown[], del: 0, settings: [] as unknown[], modelGets: 0 }
  const handlers = [
    http.get('/api/v1/admin/workspace-assistant', () => HttpResponse.json(ws)),
    http.put('/api/v1/admin/workspace-assistant', async ({ request }) => {
      calls.put.push(await request.json())
      ws = { ...ws, agentUserId: AGENT_ID, agentName: 'AI 봇', hasActiveToken: true }
      return new HttpResponse(null, { status: 204 })
    }),
    http.delete('/api/v1/admin/workspace-assistant', () => {
      calls.del++
      ws = { ...ws, agentUserId: null }
      return new HttpResponse(null, { status: 204 })
    }),
    http.put('/api/v1/admin/workspace-assistant/settings', async ({ request }) => {
      const body = (await request.json()) as { model?: string; vision?: boolean | null }
      calls.settings.push(body)
      if (opts.settingsStatus && opts.settingsStatus >= 400) {
        return HttpResponse.json({ message: '서버 오류가 발생했습니다.' }, { status: opts.settingsStatus })
      }
      // 서버처럼 — 모델을 바꾸면 vision 은 null, vision 만 보내면 지금 모델에 저장.
      ws = { ...ws, ...(body.model !== undefined && { model: body.model, vision: null }), ...('vision' in body && { vision: body.vision ?? null }) }
      return new HttpResponse(null, { status: 204 })
    }),
    http.get('/api/v1/admin/agents/:id/provider-credential', () =>
      cred ? HttpResponse.json(cred) : HttpResponse.json({ message: '없음' }, { status: 404 }),
    ),
    http.delete('/api/v1/admin/agents/:id/provider-credential', () => {
      cred = null
      return new HttpResponse(null, { status: 204 })
    }),
    http.get('/api/v1/admin/agents/:id/models', () => {
      calls.modelGets++
      if (opts.models === 502) return HttpResponse.json({ message: '모델 목록 조회에 실패했습니다.' }, { status: 502 })
      const models = typeof opts.models === 'function' ? opts.models() : (opts.models ?? [])
      return HttpResponse.json({ provider: opts.provider ?? 'anthropic', models })
    }),
  ]
  const view = renderScreen(<AgentConnectionSection agentUserId={AGENT_ID} canConfigure={opts.canConfigure ?? true} />, { path: `/settings/agents?agent=${AGENT_ID}`, handlers, auth: ADMIN })
  return { ...view, calls }
}

/** Radix Select 를 키보드로 열고 이름이 name 인 옵션을 고른다 — jsdom 은 포인터로 연 목록이 레이아웃 없이 바로 닫힌다. */
async function pick(user: UserEvent, trigger: HTMLElement, name: string) {
  // 모델 목록이 오기 전에는 선택기가 비활성이다 — 활성이 된 뒤 연다.
  await waitFor(() => expect(trigger).toBeEnabled())
  trigger.focus()
  await user.keyboard('{Enter}')
  const option = await screen.findByRole('option', { name })
  option.focus()
  await user.keyboard('{Enter}')
}

const toggle = () => screen.getByTestId('agent-connection-assistant-toggle')

describe('공통 비서 지정·해제(#643)', () => {
  // 지정 전 모델 프로브가 실패(502)해도 바로 지정하지 않고 강제 확인을 묻는다 — 취소하면 PUT 없이 꺼진 채로 남는다.
  test('지정 → 모델 프로브 502 → 강제 확인 대화상자, 취소하면 지정되지 않는다', async () => {
    const { user, calls } = openSection({ ws: unassigned(), credential: credential(), models: 502 })
    await waitFor(() => expect(toggle()).toBeEnabled())
    expect(toggle()).not.toBeChecked()
    await user.click(toggle())
    expect(await screen.findByTestId('workspace-assistant-force-set-dialog')).toBeInTheDocument()
    expect(calls.put).toHaveLength(0)
    await user.click(screen.getByTestId('workspace-assistant-force-set-cancel'))
    await waitFor(() => expect(screen.queryByTestId('workspace-assistant-force-set-dialog')).not.toBeInTheDocument())
    expect(calls.put).toHaveLength(0)
    expect(toggle()).not.toBeChecked()
  })

  // 프로브가 모델 0개여도 강제 확인을 거친다 — 「그래도 지정」 뒤에야 PUT { agentUserId }.
  test('지정 → 모델 0개 → 강제 확인 뒤에만 PUT agentUserId 를 보낸다', async () => {
    const { user, calls } = openSection({ ws: unassigned(), credential: credential(), models: [] })
    await waitFor(() => expect(toggle()).toBeEnabled())
    await user.click(toggle())
    await screen.findByTestId('workspace-assistant-force-set-dialog')
    expect(calls.put).toHaveLength(0)
    await user.click(screen.getByTestId('workspace-assistant-force-set-confirm'))
    await waitFor(() => expect(calls.put).toEqual([{ agentUserId: AGENT_ID }]))
  })

  // 지금 공통 비서를 끄면 영향 경고를 먼저 묻는다 — 확인하면 DELETE 1회.
  test('현재 공통 비서를 끄면 경고 확인 뒤 DELETE 를 1번 보낸다', async () => {
    const { user, calls } = openSection({ ws: current(), credential: credential(), models: [] })
    expect(await screen.findByTestId('workspace-assistant-current')).toBeInTheDocument()
    await waitFor(() => expect(toggle()).toBeChecked())
    await user.click(toggle())
    expect(await screen.findByTestId('workspace-assistant-clear-confirm-dialog')).toBeInTheDocument()
    expect(calls.del).toBe(0)
    await user.click(screen.getByTestId('workspace-assistant-clear-confirm-confirm'))
    await waitFor(() => expect(calls.del).toBe(1))
  })

  // 경고에서 취소하면 DELETE 없이 켜진 채로 남는다.
  test('해제 경고에서 취소하면 DELETE 없이 토글이 켜진 채다', async () => {
    const { user, calls } = openSection({ ws: current(), credential: credential(), models: [] })
    await waitFor(() => expect(toggle()).toBeChecked())
    await user.click(toggle())
    await screen.findByTestId('workspace-assistant-clear-confirm-dialog')
    await user.click(screen.getByTestId('workspace-assistant-clear-confirm-cancel'))
    await waitFor(() => expect(screen.queryByTestId('workspace-assistant-clear-confirm-dialog')).not.toBeInTheDocument())
    expect(calls.del).toBe(0)
    expect(toggle()).toBeChecked()
  })

  // 자격증명이 없는(404) 에이전트는 지정할 수 없다 — 토글 비활성 + 토큰 안내.
  test('토큰 없는 에이전트는 지정 토글이 비활성이고 토큰 안내를 보인다', async () => {
    openSection({ ws: unassigned(), credential: null })
    expect(await screen.findByTestId('workspace-assistant-token-gate')).toBeInTheDocument()
    expect(toggle()).toBeDisabled()
  })

  // 공통 비서로 지정됐지만 토큰이 회수된 상태 — 현재 배지와 경고를 함께 보인다.
  test('공통 비서인데 활성 토큰이 없으면 현재 배지와 경고를 보인다', async () => {
    openSection({ ws: current({ hasActiveToken: false }), credential: null })
    expect(await screen.findByTestId('workspace-assistant-current')).toBeInTheDocument()
    expect(screen.getByTestId('workspace-assistant-warn')).toBeInTheDocument()
  })
})

describe('공통 비서 모델·이미지 입력', () => {
  // #198 — 모델 변경 PUT 실패가 조용히 지나가지 않는다.
  test('모델 변경 API 실패 시 오류 토스트를 보이고 성공 토스트는 없다', async () => {
    const { user } = openSection({
      ws: current(), credential: credential(), settingsStatus: 500,
      models: [{ id: 'claude-sonnet-5', label: 'Claude Sonnet 5' }, { id: 'claude-opus-4-8', label: 'Claude Opus 4.8' }],
    })
    await pick(user, await screen.findByTestId('workspace-assistant-model'), 'Claude Opus 4.8')
    expect(await screen.findByText('서버 오류가 발생했습니다.')).toBeInTheDocument()
    expect(screen.queryByText('설정을 변경했습니다.')).not.toBeInTheDocument()
  })

  // Task12 — 모델 옵션은 GET /admin/agents/{id}/models 응답 그대로.
  test('모델 선택기 옵션이 서버 모델 목록을 그대로 보인다', async () => {
    const { user, calls } = openSection({
      ws: current(), credential: credential(), provider: 'opencode',
      models: [{ id: 'amazon-bedrock-openai/openai.gpt-oss-120b-1:0', label: 'GPT-OSS 120B' }],
    })
    const trigger = await screen.findByTestId('workspace-assistant-model')
    await waitFor(() => expect(trigger).toBeEnabled())
    expect(calls.modelGets).toBeGreaterThan(0)
    trigger.focus()
    await user.keyboard('{Enter}')
    const list = await screen.findByRole('listbox')
    expect(within(list).getAllByRole('option').map((o) => o.textContent)).toEqual(['GPT-OSS 120B'])
  })

  // 모델 목록이 비면 선택기는 비활성이고 안내 문구를 보인다.
  test('모델 목록이 비면 선택기가 비활성이고 안내를 보인다', async () => {
    openSection({ ws: current(), credential: credential(), models: [] })
    expect(await screen.findByTestId('workspace-assistant-model-empty')).toBeInTheDocument()
    expect(screen.getByTestId('workspace-assistant-model')).toBeDisabled()
  })

  // WP-250 — OpenAI 호환 공통 비서: 이미지 입력만 바꾸면 지금 모델에 저장, 모델을 바꾸면 vision:null 로 자동 감지에서 시작.
  test('opencode 공통 비서 — 이미지 입력만 바꾸면 { vision }, 모델을 바꾸면 { model, vision: null } 이고 자동 감지로 보인다', async () => {
    const { user, calls } = openSection({
      // 생각의 깊이는 설정 안 함 — 단계를 모르는 OpenAI 호환 모델로 바꿔도 깊이 보정(WP-1322)이 같은 요청에 섞이지 않게.
      ws: current({ model: 'openai/gpt-4.1', vision: false, thinkingDepth: 'DEFAULT' }),
      credential: credential({ provider: 'opencode', baseUrl: 'https://api.example.com/v1', label: 'oc' }),
      provider: 'opencode',
      models: [{ id: 'openai/gpt-4.1', label: 'GPT-4.1' }, { id: 'openai/my-vl', label: 'My VL' }],
    })
    const vision = await screen.findByTestId('workspace-assistant-vision')
    await waitFor(() => expect(vision).toHaveTextContent('볼 수 없음'))
    await pick(user, vision, '볼 수 있음')
    await waitFor(() => expect(calls.settings).toEqual([{ vision: true }]))
    await waitFor(() => expect(screen.getByTestId('workspace-assistant-vision')).toHaveTextContent('볼 수 있음'))
    await pick(user, screen.getByTestId('workspace-assistant-model'), 'My VL')
    await waitFor(() => expect(calls.settings.at(-1)).toEqual({ model: 'openai/my-vl', vision: null }))
    // 이전 모델의 「볼 수 있음」 이 새 모델로 옮겨지지 않는다.
    await waitFor(() => expect(screen.getByTestId('workspace-assistant-vision')).toHaveTextContent('자동 감지'))
  })

  // Claude 연결은 이미지 입력 선택이 없다.
  test('Claude 공통 비서는 이미지 입력 선택을 보이지 않는다', async () => {
    openSection({ ws: current(), credential: credential(), models: [{ id: 'claude-sonnet-4-6', label: 'Claude Sonnet 4.6' }] })
    expect(await screen.findByTestId('workspace-assistant-model')).toBeInTheDocument()
    expect(screen.queryByTestId('workspace-assistant-vision')).not.toBeInTheDocument()
  })
})

describe('공통 비서 생각의 깊이(WP-1322)', () => {
  const depthCombo = () => screen.getByTestId('workspace-assistant-depth')
  const optionNames = async (user: UserEvent) => {
    await waitFor(() => expect(depthCombo()).toBeEnabled())
    depthCombo().focus()
    await user.keyboard('{Enter}')
    return (await screen.findAllByRole('option')).map((o) => o.textContent)
  }

  test('선택지는 「설정 안 함」 + 고른 모델의 지원 단계, 고르면 그 값을 PUT 한다', async () => {
    const { user, calls } = openSection({
      ws: current({ thinkingDepth: 'DEFAULT' }),
      credential: credential(),
      models: [{ id: 'claude-sonnet-4-6', label: 'Claude Sonnet 4.6', efforts: ['LOW', 'MEDIUM', 'HIGH', 'XHIGH', 'MAX'] }],
    })
    await screen.findByTestId('workspace-assistant-model')
    expect(await optionNames(user)).toEqual(['설정 안 함', '낮게', '보통', '높게', '매우 높게', '최대'])
    const max = await screen.findByRole('option', { name: '최대' })
    max.focus()
    await user.keyboard('{Enter}')
    await waitFor(() => expect(calls.settings).toEqual([{ thinkingDepth: 'MAX' }]))
  })

  test('OpenAI 호환 모델이 단계를 모르면 「설정 안 함」만, 저장값(HIGH)도 설정 안 함으로 보인다', async () => {
    const { user } = openSection({
      ws: current({ model: 'openai/qwen3', thinkingDepth: 'HIGH' }),
      credential: credential({ provider: 'opencode', baseUrl: 'https://api.example.com/v1' }),
      provider: 'opencode',
      models: [{ id: 'openai/qwen3', label: 'qwen3' }],
    })
    await screen.findByTestId('workspace-assistant-model')
    await waitFor(() => expect(depthCombo()).toHaveTextContent('설정 안 함'))
    expect(await optionNames(user)).toEqual(['설정 안 함'])
  })

  test('저장된 깊이를 받지 않는 모델로 바꾸면 보정한 깊이를 함께 저장한다(OpenAI 호환은 vision:null 도)', async () => {
    const { user, calls } = openSection({
      ws: current({ model: 'openai/gpt-5', thinkingDepth: 'HIGH' }),
      credential: credential({ provider: 'opencode', baseUrl: 'https://api.example.com/v1' }),
      provider: 'opencode',
      models: [
        { id: 'openai/gpt-5', label: 'GPT-5', efforts: ['LOW', 'MEDIUM', 'HIGH'] },
        { id: 'openai/qwen3', label: 'qwen3', efforts: [] },
      ],
    })
    await pick(user, await screen.findByTestId('workspace-assistant-model'), 'qwen3')
    await waitFor(() => expect(calls.settings).toEqual([{ model: 'openai/qwen3', vision: null, thinkingDepth: 'DEFAULT' }]))
  })

  // WP-1322 회귀: 연결을 끊으면 그 연결의 모델 목록도 다시 불러온다(예전엔 캐시가 남아 다음 연결에도 옛 모델이 보였다).
  test('AI 계정 연결을 끊으면 이 에이전트의 모델 목록을 다시 불러온다', async () => {
    let gets = 0
    const { user } = openSection({
      ws: current(),
      credential: credential(),
      models: () => {
        gets += 1
        return [{ id: 'claude-sonnet-4-6', label: 'Claude Sonnet 4.6' }]
      },
    })
    await screen.findByTestId('workspace-assistant-model')
    await waitFor(() => expect(gets).toBe(1))
    await user.click(screen.getByTestId('oauth-token-revoke'))
    await user.click(await screen.findByTestId('oauth-revoke-confirm'))
    await waitFor(() => expect(gets).toBe(2))
  })
})

describe('에이전트 목록 — 안내 배너·개인 비서 표시', () => {
  /**
   * 목록 화면을 띄운다 — agents(includePersonal) 로 목록 응답을 정하고(상태 코드를 돌려주면 그 상태의 오류 응답),
   * 목록 조회의 includePersonal 값과 공통 비서 조회 횟수(wsGets)를 모은다.
   */
  function openList(agents: (includePersonal: boolean) => AgentResponse[] | number, opts: { failPersonal?: boolean } = {}) {
    const includes: (string | null)[] = []
    const counts = { wsGets: 0 }
    const handlers = [
      http.get('/api/v1/admin/workspace-assistant', () => {
        counts.wsGets++
        return HttpResponse.json(unassigned())
      }),
      http.get('/api/v1/admin/agents', ({ request }) => {
        const include = new URL(request.url).searchParams.get('includePersonal')
        includes.push(include)
        // WP-2476 — 숨은 개인 비서 조회(includePersonal=true)만 실패시키는 경우.
        if (opts.failPersonal && include === 'true') return HttpResponse.json({ message: '서버 오류' }, { status: 500 })
        const res = agents(include === 'true')
        if (typeof res === 'number') return HttpResponse.json({ message: '서버 오류가 발생했습니다.' }, { status: res })
        return HttpResponse.json(res)
      }),
      // 목록 「실행」 열 요약(WP-1255) — 이 테스트는 실행 설정 없는 AI 만 쓴다.
      ...agentRuntimeApi().handlers,
      // WP-3175: 관리자에게는 탭 위 「AI 비서 웹 검색」 절이 이 값을 읽는다.
      http.get('/api/v1/admin/workspace-ai-settings', () => HttpResponse.json({ webSearchAllowed: true })),
    ]
    return { ...renderScreen(<AgentManagementPage />, { path: '/settings/agents', handlers, auth: ADMIN }), includes, counts }
  }

  // 에이전트는 있는데 공통 비서가 없으면 「지정하라」 안내만 — 「에이전트 추가」 안내는 아니다.
  test('에이전트가 있고 공통 비서가 없으면 지정 안내 배너를 보인다', async () => {
    openList(() => [agent()])
    expect(await screen.findByTestId('workspace-assistant-empty')).toBeInTheDocument()
    expect(screen.queryByTestId('agent-roster-empty')).not.toBeInTheDocument()
  })

  // 목록 조회가 실패하면 에이전트가 있는지 모른다 — 지정 안내 배너를 띄우면 거짓 안내가 되므로 오류 행만 보인다(WP-2480).
  // 공통 비서 조회 요청이 나간 뒤에 단언한다 — 요청 전이면 배너 부재가 우연히 통과한다(수정을 되돌리면 이 테스트가 실패함을 확인했다).
  test('에이전트 목록 조회가 실패하면 오류 행만 보이고 지정 안내 배너는 없다(WP-2480)', async () => {
    const { counts } = openList(() => 500)
    expect(await screen.findByText('목록을 불러오지 못했습니다')).toBeInTheDocument()
    await waitFor(() => expect(counts.wsGets).toBeGreaterThan(0))
    expect(screen.queryByTestId('workspace-assistant-empty')).not.toBeInTheDocument()
    expect(screen.queryByTestId('agent-roster-empty')).not.toBeInTheDocument()
  })

  // 개인 비서는 공통 비서로 지정할 수 없으므로, 개인 비서만 보이는 목록에서는 지정 안내가 무의미하다(WP-2480).
  test('개인 비서만 있을 때 「개인 비서 표시」를 켜도 지정 안내 배너는 없다(WP-2480)', async () => {
    const personal = agent({ id: 9, username: '__assistant_u1', name: '개인 비서', type: 'PERSONAL', ownerName: '양동희' })
    const { user, counts } = openList((include) => (include ? [personal] : []))
    await waitFor(() => expect(counts.wsGets).toBeGreaterThan(0))
    await user.click(await screen.findByTestId('include-personal-toggle'))
    expect(await screen.findByTestId('agent-row-9')).toBeInTheDocument()
    expect(screen.queryByTestId('workspace-assistant-empty')).not.toBeInTheDocument()
  })

  // 사용 중지·외부 실행 에이전트만 있으면 서버가 지정을 거절한다 — 공통 비서가 없다는 안내는 남기고, 먼저 바꾸라고 알린다(WP-2480 리뷰 후속).
  test('사용 중지된 에이전트만 있으면 먼저 사용으로 켜라는 배너를 보인다(WP-2480)', async () => {
    openList(() => [agent({ isActive: false })])
    const banner = await screen.findByTestId('workspace-assistant-empty')
    expect(banner).toHaveAttribute('data-kind', 'enableFirst')
    expect(banner).toHaveTextContent('공통 비서 미지정 — 사용으로 켜거나, 외부 실행이면 내부로 바꿔야 지정할 수 있음')
  })

  // 「개인 비서 표시」를 바꿔 새 목록을 받는 동안에도 이전 목록으로 배너를 둔다 — 사라졌다 다시 생기지 않는다(WP-2480 리뷰 후속).
  // 새 목록 응답을 붙잡아 둔 채 단언한다 — 응답이 온 뒤면 깜빡임이 있어도 우연히 통과한다.
  test('「개인 비서 표시」를 바꿔 새 목록을 받는 동안에도 지정 안내 배너가 그대로 있다(WP-2480)', async () => {
    let release: () => void = () => {}
    const gate = new Promise<void>((r) => {
      release = r
    })
    const personal = agent({ id: 9, username: '__assistant_u1', name: '개인 비서', type: 'PERSONAL', ownerName: '양동희' })
    const { user, includes } = openList((include) => (include ? [agent(), personal] : [agent()]))
    expect(await screen.findByTestId('workspace-assistant-empty')).toHaveAttribute('data-kind', 'designate')
    // 켠 뒤의 목록 응답(includePersonal=true)만 늦춘다
    server.use(
      http.get('/api/v1/admin/agents', async ({ request }) => {
        const include = new URL(request.url).searchParams.get('includePersonal') === 'true'
        includes.push(String(include))
        if (include) await gate
        return HttpResponse.json(include ? [agent(), personal] : [agent()])
      }),
    )
    await user.click(screen.getByTestId('include-personal-toggle'))
    await waitFor(() => expect(includes).toContain('true'))
    expect(screen.getByTestId('workspace-assistant-empty')).toBeInTheDocument()
    expect(screen.getByTestId(`agent-row-${AGENT_ID}`)).toBeInTheDocument()
    release()
    expect(await screen.findByTestId('agent-row-9')).toBeInTheDocument()
    expect(screen.getByTestId('workspace-assistant-empty')).toBeInTheDocument()
  })

  // WP-2476 — 0건이면 추가 안내는 표 빈 행 하나뿐이다(배너·힌트와 3중으로 반복하지 않는다).
  const EMPTY_MSG = '에이전트 없음'
  test('에이전트가 없으면 표 빈 행 하나로만 추가 안내를 보인다', async () => {
    const { user } = openList(() => [])
    const table = await screen.findByRole('table', { name: '에이전트 목록' })
    expect(await within(table).findByText(EMPTY_MSG)).toBeInTheDocument()
    expect(within(table).getByText('AI 에이전트를 만들어 이슈나 채팅에 배정해 보세요.')).toBeInTheDocument()
    expect(screen.getAllByText(EMPTY_MSG)).toHaveLength(1)
    expect(screen.queryByTestId('agent-roster-empty')).not.toBeInTheDocument()
    expect(screen.queryByTestId('workspace-assistant-empty')).not.toBeInTheDocument()
    expect(screen.queryByTestId('agent-personal-hint')).not.toBeInTheDocument()
    await user.click(within(table).getByRole('button', { name: '새 에이전트' }))
    expect(await screen.findByTestId('new-agent-dialog')).toBeInTheDocument()
  })

  test('에이전트도 개인 비서도 없으면 개인 비서 힌트를 보이지 않는다', async () => {
    const { user, includes } = openList(() => [])
    await screen.findByText(EMPTY_MSG)
    await waitFor(() => expect(includes).toContain('true'))
    expect(screen.queryByTestId('agent-personal-hint')).not.toBeInTheDocument()
    await user.click(screen.getByTestId('include-personal-toggle'))
    // 스위치가 켜진 뒤의 화면을 본다 — 켜기 전 화면에서 단언이 거짓으로 통과하지 않게.
    await waitFor(() => expect(screen.getByTestId('include-personal-toggle')).toBeChecked())
    expect(await screen.findByText(EMPTY_MSG)).toBeInTheDocument()
    expect(screen.queryByTestId('agent-personal-hint')).not.toBeInTheDocument()
  })

  // 두 조회 사이에 일반 에이전트가 생겨 개인 비서 포함 목록에만 보이면 — 개인 비서가 아니니 힌트를 보이지 않는다.
  test('개인 비서 포함 목록에 일반 에이전트만 있으면 힌트를 보이지 않는다', async () => {
    const { includes } = openList((include) => (include ? [agent({ username: 'ws_bot', name: 'WS 봇' })] : []))
    await screen.findByText(EMPTY_MSG)
    await waitFor(() => expect(includes).toContain('true'))
    expect(screen.queryByTestId('agent-personal-hint')).not.toBeInTheDocument()
  })

  test('개인 비서 조회가 실패하면 힌트 없이 빈 행 문구만 보인다', async () => {
    const { includes } = openList(() => [], { failPersonal: true })
    await screen.findByText(EMPTY_MSG)
    await waitFor(() => expect(includes).toContain('true'))
    expect(screen.getAllByText(EMPTY_MSG)).toHaveLength(1)
    expect(screen.queryByTestId('agent-personal-hint')).not.toBeInTheDocument()
  })

  // 개인 비서는 기본 숨김 — 처음엔 includePersonal 없이 조회하고, 켜면 includePersonal=true 로 다시 불러 유형·소유자·@ 없는 아이디를 보인다.
  test('개인 비서 표시 토글 — 기본 숨김(includePersonal 없이 조회), 켜면 includePersonal=true 로 다시 불러 유형·소유자·@ 없는 아이디를 보인다', async () => {
    const wsAgent = agent({ username: 'ws_bot', name: 'WS 봇' })
    const personal = agent({ id: 9, username: '__assistant_u1', name: '개인 비서', type: 'PERSONAL', ownerName: '양동희' })
    const { user, includes } = openList((include) => (include ? [personal, wsAgent] : [wsAgent]))
    await screen.findByTestId('agent-row-5')
    expect(screen.queryByTestId('agent-row-9')).not.toBeInTheDocument()
    expect(screen.getByTestId('include-personal-toggle')).not.toBeChecked()
    expect(includes).toEqual([null])
    await user.click(screen.getByTestId('include-personal-toggle'))
    expect(await screen.findByTestId('agent-row-9')).toBeInTheDocument()
    // 개인 배지에 소유자 이름이 글자로 보인다(터치 화면은 title 을 볼 수 없다, WP-2762)
    expect(screen.getByTestId('agent-type-9')).toHaveTextContent('개인 · 양동희')
    // 아이디 열은 없고 이름 아래 둘째 줄에 아이디·이메일(WP-2762)
    expect(screen.getByTestId('agent-contact-5')).toHaveTextContent('ws_bot · ai@bot.local')
    // 일반은 기본값이라 배지를 보이지 않는다(WP-2762)
    expect(screen.queryByTestId('agent-type-5')).not.toBeInTheDocument()
    expect(screen.queryByText('일반')).not.toBeInTheDocument()
    expect(includes).toEqual([null, 'true'])
    expect(screen.getByTestId('include-personal-toggle')).toBeChecked()
    // 다시 끄면 개인 비서가 사라진다(includePersonal 없는 조회 결과).
    await user.click(screen.getByTestId('include-personal-toggle'))
    await waitFor(() => expect(screen.queryByTestId('agent-row-9')).not.toBeInTheDocument())
    expect(screen.getByTestId('agent-row-5')).toBeInTheDocument()
  })

  // 개인 비서만 있는 워크스페이스 — 기본 숨김이라 빈 목록이지만, 켜는 곳을 알려 준다. 켜면 안내가 사라지고 개인 비서가 보인다.
  test('개인 비서만 있으면 빈 목록에 「개인 비서 표시」 안내를 보이고, 켜면 개인 비서가 보인다', async () => {
    const personal = agent({ id: 9, username: '__assistant_u1', name: '개인 비서', type: 'PERSONAL', ownerName: '양동희' })
    const { user } = openList((include) => (include ? [personal] : []))
    expect(await screen.findByTestId('agent-personal-hint')).toHaveTextContent('개인 비서는 「개인 비서 표시」를 켜면 보입니다.')
    await user.click(screen.getByTestId('include-personal-toggle'))
    expect(await screen.findByTestId('agent-row-9')).toBeInTheDocument()
    expect(screen.queryByTestId('agent-personal-hint')).not.toBeInTheDocument()
    expect(screen.queryByText(EMPTY_MSG)).not.toBeInTheDocument()
  })
})

// WP-1170 — 개인 비서는 공통 비서로 지정할 수 없지만, 예전에 지정된 채 남은 개인 비서는 관리자가 끌 수 있어야 한다.
describe('개인 비서의 공통 비서 지정 (WP-1170)', () => {
  // 관리자가 연결을 회수해 토큰이 없는 채로 지정만 남은 경우 — 끄는 데는 연결이 필요 없다.
  test('지정이 남은 개인 비서는 「✓ 지정됨」과 끄는 스위치를 보이고, 끄면 경고 확인 뒤 DELETE 를 보낸 뒤 블록이 사라진다', async () => {
    const { user, calls } = openSection({ ws: current({ hasActiveToken: false }), credential: null, canConfigure: false })
    expect(await screen.findByTestId('workspace-assistant-current')).toHaveTextContent('✓ 지정됨')
    await waitFor(() => expect(toggle()).toBeChecked())
    expect(toggle()).toBeEnabled()
    // 관리자가 할 수 없는 「토큰 등록」 안내는 보이지 않는다.
    expect(screen.queryByTestId('workspace-assistant-warn')).not.toBeInTheDocument()
    expect(screen.queryByTestId('workspace-assistant-token-gate')).not.toBeInTheDocument()

    await user.click(toggle())
    await user.click(await screen.findByTestId('workspace-assistant-clear-confirm-confirm'))
    await waitFor(() => expect(calls.del).toBe(1))
    expect(calls.put).toHaveLength(0)
    // 끈 뒤에는 다시 지정할 길이 없다.
    await waitFor(() => expect(screen.queryByTestId('agent-connection-assistant-toggle')).not.toBeInTheDocument())
    expect(screen.queryByTestId('workspace-assistant-current')).not.toBeInTheDocument()
  })

  test('지정되지 않은 개인 비서에는 공통 비서 지정 스위치·배지가 없다', async () => {
    openSection({ ws: unassigned(), credential: credential(), canConfigure: false })
    expect(await screen.findByTestId('credential-provider-badge')).toBeInTheDocument()
    expect(screen.getByTestId('connection-personal-hint')).toBeInTheDocument()
    expect(screen.queryByTestId('agent-connection-assistant-toggle')).not.toBeInTheDocument()
    expect(screen.queryByTestId('workspace-assistant-current')).not.toBeInTheDocument()
  })

  // 연결도 없고 둘 버튼도 없으면 빈 버튼 줄(flex gap)이 틈을 남기지 않게 그리지 않는다.
  test('연결이 없는 개인 비서는 빈 버튼 줄을 그리지 않는다', async () => {
    openSection({ ws: unassigned(), credential: null, canConfigure: false })
    await screen.findByText('AI 계정 연결 없음')
    const section = screen.getByTestId('agent-connection-section')
    expect(section.querySelector('div.flex.gap-2:empty')).toBeNull()
    expect(screen.queryByTestId('oauth-token-register')).not.toBeInTheDocument()
    expect(screen.queryByTestId('oauth-token-revoke')).not.toBeInTheDocument()
  })
})
