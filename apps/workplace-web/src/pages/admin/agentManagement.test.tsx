// 설정 › 에이전트 — 목록 탭(/settings/agents)과 상세 페이지(/settings/agents/:id) 화면 컴포넌트 테스트(WP-971, WP-995, WP-1281).
// WP-1281 에서 상세가 오른쪽 시트(드로어)에서 페이지로 바뀌었다 — 목록 셀(생성일·실행 배지·마지막 접속), 상세 섹션(상태 · 기본 정보 · 역할 · 맡은 일과 지시 ·
// 실행 · 코드 저장소 · 위험 구역)의 확인창·PUT payload, 실행 방식 카드 전환(확인 창 요약·409 사유·공통 비서 잠금), 외부 연결 방법(도움말 절로 이동, WP-1507)은
// 응답 → 화면, 입력 → payload 라 브라우저 없이 판정되므로 e2e 에서 옮겼다. AI 아바타 바꾸기·되돌리기(WP-1222)도 여기서 본다.
// 상세 페이지는 라우트(:id)가 필요해 목록·상세 두 라우트를 Routes 로 묶어 renderScreen 으로 띄운다(앱 셸·가드는 거치지 않는다).
// 런모드별(기본·작업 공간·외부) 섹션 구성·도움말 문맥(data-help)과 시작 막힘 사유는 agentDetailPage.test.tsx 가 본다.
import type { QueryClient } from '@tanstack/react-query'
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react'
import { http, HttpResponse } from 'msw'
import { Route, Routes } from 'react-router-dom'
import { beforeEach, describe, expect, test } from 'vitest'

import { AvatarsProvider } from '@/components/users/AvatarsProvider'
import { currentHistoryIdx } from '@/lib/historyParam'
import { MCP_ENDPOINT } from '@/lib/mcpEndpoint'
import { needsServerUrlSetting } from '@/lib/pluginGuide'
import { goBack } from '@/test/history'
import { accountGroupsHandler, createAccount } from '@/test/kits/admin/agentAccounts'
import { currentScreenContext, withScreenContextProbe } from '@/test/kits/ai/ScreenContextProbe'
import { withAppProviders } from '@/test/kits/appProviders'
import { expectHelpTarget } from '@/test/kits/help/expectHelpTarget'
import { helpBundleHandlers } from '@/test/kits/help/helpBundleKit'
import { HelpPanelHost } from '@/test/kits/help/HelpPanelHost'
import { gate } from '@/test/loadErrorRetry'
import { shellHandlers } from '@/test/msw/baseHandlers'
import { server } from '@/test/msw/server'
import { pressTab } from '@/test/pressTab'
import { renderScreen } from '@/test/renderScreen'
import type { AgentResponse } from '@/types/agent'
import type { AvatarEntry } from '@/types/avatar'
import type { RoleResponse } from '@/types/role'

import { createRole, createUserDetail } from '../../../e2e/factories/auth.factory'
import { agentRuntimeApi, createLocations } from '../../test/kits/admin/agentRuntime'
import AgentDetailPage from './AgentDetailPage'
import AgentManagementPage from './AgentManagementPage'

// WP-1507: 에이전트 화면·상세는 AI 화면 참고를 매뉴얼 도움말 대표 절 요약으로 만들어 /help 묶음을 받는다 — 모든 테스트에 묶음을 깐다
// (테스트가 renderScreen 에 준 핸들러가 앞에 붙어 이긴다).
beforeEach(() => {
  // 앱 상태 Provider(withAppProviders)가 부르는 앱 셸 기본 조회도 깐다.
  server.use(...helpBundleHandlers(), ...shellHandlers)
})

const base = {
  email: null,
  isActive: true,
  createdAt: '2026-05-20T09:00:00Z',
  ownerName: null,
  lastKeyUsedAt: null,
  description: null,
  instructions: null,
} as const

// 일반 내부 1 · 외부(5분 전 키 사용) 1 · 외부(키 미사용) 1 · 공통 비서 1.
function makeAgents(): AgentResponse[] {
  return [
    { ...base, id: 100, username: 'ai-dev', name: '내부봇', type: 'REGULAR', runtime: 'INTERNAL', runMode: 'SERVER' },
    {
      ...base,
      id: 101,
      username: 'ext_bot',
      name: '외부봇',
      type: 'REGULAR',
      runtime: 'EXTERNAL', runMode: 'EXTERNAL',
      lastKeyUsedAt: new Date(Date.now() - 5 * 60_000).toISOString(),
    },
    { ...base, id: 102, username: 'ext_new', name: '외부신규', type: 'REGULAR', runtime: 'EXTERNAL', runMode: 'EXTERNAL' },
    { ...base, id: 103, username: 'ws_bot', name: '공통봇', type: 'WORKSPACE', runtime: 'INTERNAL', runMode: 'SERVER' },
    // 외부일 때 지시를 적고 내부로 바꾼 AI — 지시가 남아 있으면 칸을 보여 지울 수 있어야 한다(WP-1077).
    { ...base, id: 104, username: 'was_ext', name: '전외부봇', type: 'REGULAR', runtime: 'INTERNAL', runMode: 'SERVER', instructions: '옛 지시' },
  ]
}

const KEY_1 = {
  id: 1,
  userId: 100,
  keyPrefix: 'ak_test1',
  label: 'worker-1' as string | null,
  createdBy: 1 as number | null,
  createdAt: '2026-05-20T09:00:00Z',
  lastUsedAt: null,
  revokedAt: null,
  managed: false,
  expiresAt: null as string | null,
}

// 역할 목록 — AI 에게 줄 수 없는 ADMIN·관리 권한 역할(grantsAdmin)과 사람 전용 USER 가 섞였다(WP-728).
const ROLES: RoleResponse[] = [
  createRole({ id: 1, name: 'USER', description: '일반 사용자', isSystem: true }),
  { ...createRole({ id: 2, name: 'ADMIN', description: '시스템 관리자', isSystem: true }), grantsAdmin: true },
  createRole({ id: 3, name: 'AGENT', description: 'AI 에이전트', isSystem: true }),
  { ...createRole({ id: 4, name: 'HR', description: '인사', isSystem: false }), grantsAdmin: true },
  createRole({ id: 5, name: 'VIEWER', description: '보기 전용', isSystem: false }),
]

type Calls = {
  revokes: number
  deletes: number
  puts: unknown[]
  runtimes: unknown[]
  roleSaves: unknown[]
  actives: unknown[]
  agentListReads: number
}

/**
 * 에이전트 화면이 부르는 API — 목록은 runtime PUT 을 반영해 재조회에 보인다.
 * runtimeConflict 면 runtime PUT 이 409, deleteResult 는 DELETE 결과(DELETED/DEACTIVATED). 쓰기 요청은 calls 에 모은다.
 */
function agentApi(
  opts: {
    runtimeConflict?: string
    deleteResult?: 'DELETED' | 'DEACTIVATED'
    extraAgents?: AgentResponse[]
    /** 개인 비서(106)의 키 목록 — 남은 키 배열, 또는 'error' 면 500(WP-1162). 없으면 빈 목록. */
    personalKeys?: (typeof KEY_1)[] | 'error'
  } = {},
) {
  let agents = [...makeAgents(), ...(opts.extraAgents ?? [])]
  const calls: Calls = { revokes: 0, deletes: 0, puts: [], runtimes: [], roleSaves: [], actives: [], agentListReads: 0 }
  // 에이전트 상세의 역할·활성 상태(WP-1075)는 계정 상세(/users/:id)를 읽는다 — 활성 PUT 을 반영한다.
  const accountOf = (id: number) => {
    const a = agents.find((x) => x.id === id)!
    return createUserDetail({ id, username: a.username, name: a.name, kind: 'AGENT', isActive: a.isActive, roles: [ROLES[2]] })
  }
  const handlers = [
    http.get('/api/v1/admin/agents', () => {
      calls.agentListReads += 1
      return HttpResponse.json(agents)
    }),
    // 상세 페이지는 목록에서 찾지 않고 한 명을 따로 읽는다(WP-1281) — 없는 id 는 404.
    http.get('/api/v1/admin/agents/:id', ({ params }) => {
      const a = agents.find((x) => x.id === Number(params.id))
      return a ? HttpResponse.json(a) : HttpResponse.json({ message: '없음' }, { status: 404 })
    }),
    http.get('/api/v1/users/:id', ({ params }) => HttpResponse.json(accountOf(Number(params.id)))),
    http.get('/api/v1/roles', () => HttpResponse.json(ROLES)),
    http.put('/api/v1/users/:id/roles', async ({ request }) => {
      calls.roleSaves.push(await request.json())
      return new HttpResponse(null, { status: 204 })
    }),
    http.put('/api/v1/users/:id/active', async ({ params, request }) => {
      const body = (await request.json()) as { active: boolean }
      calls.actives.push(body)
      agents = agents.map((a) => (a.id === Number(params.id) ? { ...a, isActive: body.active } : a))
      return new HttpResponse(null, { status: 204 })
    }),
    http.put('/api/v1/admin/agents/:id/runtime', async ({ params, request }) => {
      const body = (await request.json()) as { runtime: AgentResponse['runtime'] }
      calls.runtimes.push(body)
      if (opts.runtimeConflict) return HttpResponse.json({ message: opts.runtimeConflict }, { status: 409 })
      // 서버가 판정하는 runMode 도 같이 바뀐다 — INTERNAL → SERVER, EXTERNAL(실행 설정 없음) → EXTERNAL.
      agents = agents.map((a) => (a.id === Number(params.id) ? { ...a, runtime: body.runtime, runMode: body.runtime === 'INTERNAL' ? 'SERVER' : 'EXTERNAL' } : a))
      return new HttpResponse(null, { status: 204 })
    }),
    http.put('/api/v1/admin/agents/:id', async ({ request }) => {
      calls.puts.push(await request.json())
      return new HttpResponse(null, { status: 204 })
    }),
    http.delete('/api/v1/admin/agents/:id', () => {
      calls.deletes += 1
      return HttpResponse.json({ result: opts.deleteResult ?? 'DELETED' })
    }),
    http.get('/api/v1/admin/agents/:id/keys', ({ params }) => {
      if (Number(params.id) === 106 && opts.personalKeys === 'error') {
        return HttpResponse.json({ message: '서버 오류' }, { status: 500 })
      }
      if (Number(params.id) === 106 && opts.personalKeys) return HttpResponse.json(opts.personalKeys)
      return HttpResponse.json(Number(params.id) === 100 ? [KEY_1] : [])
    }),
    http.post('/api/v1/admin/agents/:id/keys', () =>
      HttpResponse.json({ id: 9, keyPrefix: 'ak_new', plaintextKey: 'ak_new_SECRET', label: null }),
    ),
    http.delete('/api/v1/admin/agents/:id/keys/:keyId', () => {
      calls.revokes += 1
      return new HttpResponse(null, { status: 204 })
    }),
    http.get('/api/v1/admin/agents/:id/provider-credential', () => HttpResponse.json({ message: '없음' }, { status: 404 })),
    // 공통 비서(103) 상세는 모델 목록을 부른다.
    http.get('/api/v1/admin/agents/:id/models', () => HttpResponse.json({ models: [] })),
    http.get('/api/v1/admin/workspace-assistant', () =>
      HttpResponse.json({ agentUserId: 103, agentName: '공통봇', hasActiveToken: true, model: null, thinkingDepth: null }),
    ),
    // AI 실행(WP-1245) — 목록 「실행」 열 요약·상세 실행 방식 섹션의 템플릿·설정 조회(이 화면 테스트는 실행 설정 없는 AI 만 쓴다).
    ...agentRuntimeApi().handlers,
  ]
  return { calls, handlers }
}

/** 목록 탭을 띄우고 목록이 보일 때까지 기다린다. */
async function renderAgents(opts: Parameters<typeof agentApi>[0] = {}) {
  const api = agentApi(opts)
  const view = renderScreen(<AgentManagementPage />, { path: '/settings/agents', handlers: api.handlers })
  await screen.findByTestId('agent-row-100')
  return { ...view, calls: api.calls }
}

/** 막아 둔·걸어 둔 다시 받기가 모두 끝날 때까지 기다린다 — 테스트 정리 뒤에 풀린 요청이 다음 테스트로 새지 않게(WP-2377 리뷰). */
async function settle(queryClient: { isFetching: () => number }) {
  await waitFor(() => expect(queryClient.isFetching()).toBe(0))
}

/**
 * 목록 ↔ 상세 두 라우트 — 상세에서 목록으로 돌아가는 이동(삭제 뒤·뒤로 가기)까지 같은 화면 테스트로 본다.
 * 도움말 패널(「AI에게 묻기」)이 AI 패널 상태를 읽고 「연결 방법」이 패널을 열므로 앱 상태 Provider 로 감싸고, 열린 패널은 받침(HelpPanelHost)이 그린다.
 */
function Screens() {
  return withAppProviders(
    <>
      <Routes>
        <Route path="/settings/agents" element={<AgentManagementPage />} />
        <Route path="/settings/agents/:id" element={<AgentDetailPage />} />
      </Routes>
      <HelpPanelHost />
    </>,
  )
}

/** 상세 페이지를 바로 띄운다 — 페이지가 그려질 때까지 기다린다. */
async function renderDetail(id: number, opts: Parameters<typeof agentApi>[0] = {}, extra: ReturnType<typeof http.get>[] = []) {
  const api = agentApi(opts)
  // 관리자 — 도움말 패널이 관리자 장(17장)을 보인다.
  const view = renderScreen(<Screens />, { path: `/settings/agents/${id}`, handlers: [...extra, ...api.handlers], auth: { isAdmin: true } })
  await screen.findByTestId('agent-detail-page')
  return { ...view, calls: api.calls }
}

const PERSONAL: AgentResponse = { ...base, id: 106, username: '__assistant_u7', name: '홍길동의 비서', type: 'PERSONAL', runtime: 'INTERNAL', runMode: 'SERVER', ownerName: '홍길동' }

test('목록 — 생성일은 zero-pad 하이픈, 실행 배지는 기본/외부, 외부만 마지막 접속 시각을 보인다', async () => {
  await renderAgents()
  // #617: 로케일 기본(2026. 5. 20.)이 아니라 공용 formatDateOnly.
  const row = screen.getByTestId('agent-row-100')
  expect(row).toHaveTextContent('2026-05-20')
  expect(row.textContent).not.toMatch(/\d{4}\.\s?\d{1,2}\.\s?\d{1,2}\.?/)

  expect(screen.getByTestId('agent-runtime-cell-100')).toHaveTextContent('기본')
  expect(screen.getByTestId('agent-runtime-cell-101')).toHaveTextContent('외부')
  expect(screen.getByTestId('agent-key-status-101')).toHaveTextContent('마지막 접속 5분 전')
  expect(screen.getByTestId('agent-key-status-102')).toHaveTextContent('아직 접속 안 함')
  expect(screen.queryByTestId('agent-key-status-100')).not.toBeInTheDocument()
})

test('목록 — 외부 AI 가 옛 플러그인을 보고했으면 상태 칸·모바일 줄에 「업데이트 필요」, 최신·기본·보고 없음은 없다 (WP-1707)', async () => {
  const minute = new Date(Date.now() - 3 * 60_000).toISOString()
  await renderAgents({
    extraAgents: [
      { ...base, id: 110, username: 'ext_old', name: '옛플러그인', type: 'REGULAR', runtime: 'EXTERNAL', runMode: 'EXTERNAL', lastKeyUsedAt: minute, pluginVersion: '0.1.49', latestPluginVersion: '0.1.51' },
      { ...base, id: 111, username: 'ext_ok', name: '최신플러그인', type: 'REGULAR', runtime: 'EXTERNAL', runMode: 'EXTERNAL', lastKeyUsedAt: minute, pluginVersion: '0.1.51', latestPluginVersion: '0.1.51' },
      // 기본(서버) AI 는 보고가 남아 있어도 보이지 않는다.
      { ...base, id: 112, username: 'srv', name: '서버봇', type: 'REGULAR', runtime: 'INTERNAL', runMode: 'SERVER', pluginVersion: '0.1.1', latestPluginVersion: '0.1.51' },
    ],
  })
  const cell = screen.getByTestId('agent-runtime-state-cell-110')
  expect(cell).toHaveTextContent('마지막 접속 3분 전')
  const badge = within(cell).getByTestId('agent-plugin-update-110')
  expect(badge).toHaveTextContent('업데이트 필요')
  expect(badge).toHaveAttribute('title', '플러그인 0.1.49 → 0.1.51')
  // 모바일 이름 아래 줄에도 같은 배지.
  expect(within(screen.getByTestId('agent-meta-110')).getByText('업데이트 필요')).toBeInTheDocument()

  for (const id of [111, 112, 101, 102]) {
    expect(screen.getByTestId(`agent-row-${id}`)).not.toHaveTextContent('업데이트 필요')
  }
})

test('목록 탭 — 칸과 대화상자가 맞는 도움말 절로 이어진다 (WP-1507)', async () => {
  const { user } = await renderAgents()
  expectHelpTarget(screen.getByRole('table', { name: '에이전트 목록' }), 'agents.list')
  // 개인 비서 표시 토글은 탭 줄(탭 스크롤 칸과 같은 부모) 안, 목록 탭에서만 보인다(WP-2955).
  expect(screen.getByTestId('agent-tab-strip').parentElement).toContainElement(screen.getByTestId('include-personal-toggle'))
  expectHelpTarget(screen.getByTestId('include-personal-toggle'), 'agents.list.personal')
  expectHelpTarget(screen.getByText('개인 비서 표시'), 'agents.list.personal')
  expectHelpTarget(screen.getByTestId('new-agent-trigger'), 'agents.list.create')
  expectHelpTarget(screen.getByTestId('agent-tab-list'), 'agents.list')
  expectHelpTarget(screen.getByTestId('agent-tab-locations'), 'agents.locations')
  expectHelpTarget(screen.getByTestId('agent-tab-accounts'), 'agents.accounts')
  expectHelpTarget(screen.getByRole('tablist', { name: '에이전트 화면' }), 'agents')
  await user.click(screen.getByTestId('new-agent-trigger'))
  expectHelpTarget(await screen.findByTestId('new-agent-dialog'), 'agents.list.create')
})

test('개인 비서 표시 토글 — 계정 탭에서는 없다 (WP-2955)', async () => {
  const { user } = await renderAgents()
  expect(screen.getByTestId('include-personal-toggle')).toBeInTheDocument()
  await user.click(screen.getByTestId('agent-tab-accounts'))
  await waitFor(() => expect(screen.queryByTestId('include-personal-toggle')).toBeNull())
})

test('설정 탭 — 네 번째 탭이고 웹 검색 허용만 있고 머리 단추·개인 비서 표시가 없다 (WP-3397)', async () => {
  const api = agentApi()
  const { user, location } = renderScreen(<AgentManagementPage />, {
    path: '/settings/agents',
    handlers: [http.get('/api/v1/admin/workspace-ai-settings', () => HttpResponse.json({ webSearchAllowed: false })), ...api.handlers],
    auth: { isAdmin: true },
  })
  await screen.findByTestId('agent-row-100')
  expectHelpTarget(screen.getByTestId('agent-tab-settings'), 'agents.settings')
  await user.click(screen.getByTestId('agent-tab-settings'))
  expect(location()).toBe('/settings/agents/settings')
  expect(screen.getAllByRole('tab').map((t) => t.textContent)).toEqual(['목록', '실행 환경', '계정', '설정'])
  expect(await screen.findByRole('switch', { name: '웹 검색 허용' })).toHaveAttribute('aria-checked', 'false')
  // 다른 탭의 머리 단추·개인 비서 표시·표는 없다.
  for (const id of ['new-agent-trigger', 'agent-group-add', 'agent-location-new', 'agent-account-new', 'agent-account-group-add', 'include-personal-toggle']) {
    expect(screen.queryByTestId(id)).toBeNull()
  }
  expect(screen.queryByRole('table')).toBeNull()
})

// 에이전트 화면 탭 넷(목록·실행 환경·계정·설정). row 는 그 탭 본문이 그려졌다는 표지다.
const TAB_CASES = [
  {
    tab: '목록',
    path: '/settings/agents',
    handlers: () => agentApi().handlers,
    row: 'agent-row-100',
    help: 'agents.list',
    view: '설정 · 에이전트',
    facts: [
      { label: '소개', value: '에이전트 표 안내. 새 에이전트 로 만든다.' },
      { label: '개인 비서 표시', value: '개인 비서 표시 본문.' },
    ],
  },
  {
    tab: '실행 환경',
    path: '/settings/agents/locations',
    handlers: () => [
      http.get('/api/v1/admin/agent-locations', () => HttpResponse.json(createLocations())),
      http.get('/api/v1/admin/agent-runtime-summaries', () => HttpResponse.json([])),
    ],
    row: 'agent-location-row-1',
    help: 'agents.locations',
    view: '설정 · 실행 환경',
    facts: [{ label: '소개', value: '실행 환경 본문. 연결 프로그램을 설치한다.' }],
  },
  {
    tab: '계정',
    path: '/settings/agents/accounts',
    handlers: () => [http.get('/api/v1/admin/agent-accounts', () => HttpResponse.json([createAccount()])), accountGroupsHandler()],
    row: 'agent-account-row-1',
    help: 'agents.accounts',
    view: '설정 · 계정',
    facts: [{ label: '소개', value: '계정 본문. 사용률을 본다.' }],
  },
  {
    tab: '설정',
    path: '/settings/agents/settings',
    handlers: () => [http.get('/api/v1/admin/workspace-ai-settings', () => HttpResponse.json({ webSearchAllowed: true }))],
    row: 'workspace-ai-settings',
    help: 'agents.settings',
    view: '설정 · 에이전트 설정',
    facts: [{ label: '소개', value: '설정 본문. 웹 검색 허용을 정한다.' }],
  },
]

// 탭의 aria-controls 가 없는 id 를 가리키면 스크린리더가 탭과 본문을 잇지 못한다(WP-3434).
test.each(TAB_CASES)('$tab 탭 — 모든 탭이 탭 패널을 가리키고 고른 탭의 패널이 본문을 담는다 (WP-3434)', async ({ tab, path, handlers, row, help }) => {
  renderScreen(<AgentManagementPage />, { path, handlers: handlers(), auth: { isAdmin: true } })
  const body = await screen.findByTestId(row)
  const tabs = screen.getAllByRole('tab')
  expect(tabs).toHaveLength(4)
  for (const t of tabs) {
    // Radix id 에는 CSS 선택자 특수문자가 있어 getElementById 로 찾는다.
    const panel = document.getElementById(t.getAttribute('aria-controls')!)
    expect(panel).toHaveAttribute('role', 'tabpanel')
    expect(panel).toHaveAttribute('aria-labelledby', t.id)
  }
  const selected = screen.getByRole('tab', { selected: true })
  expect(selected).toHaveTextContent(tab)
  const panel = document.getElementById(selected.getAttribute('aria-controls')!)!
  expect(panel).toBeVisible()
  expect(panel).toContainElement(body)
  // 본문도 Tab 정지점이라, 초점이 오면 도움말 패널이 같은 절을 보여야 한다(WP-3434).
  expect(panel).toHaveAttribute('data-help', help)
})

// 만들기 창은 탭마다 다르다 — 창을 연 채 뒤로·앞으로 가기로 탭이 바뀌면 다른 탭의 창이 열리거나, 돌아왔을 때 되살아나면 안 된다.
test('만들기 창을 연 채 뒤로·앞으로 가기로 탭이 바뀌면 창이 닫히고 되살아나지 않는다 (WP-3434)', async () => {
  const api = agentApi()
  const { user, location } = renderScreen(<AgentManagementPage />, {
    path: '/settings/agents',
    handlers: [http.get('/api/v1/admin/agent-accounts', () => HttpResponse.json([createAccount()])), accountGroupsHandler(), ...api.handlers],
  })
  await screen.findByTestId('agent-row-100')
  await user.click(screen.getByTestId('agent-tab-accounts'))
  await screen.findByTestId('agent-account-row-1')
  await goBack()
  await user.click(screen.getByTestId('new-agent-trigger'))
  await screen.findByTestId('new-agent-dialog')
  act(() => window.history.forward())
  await waitFor(() => expect(location()).toBe('/settings/agents/accounts'))
  await screen.findByTestId('agent-account-row-1')
  expect(screen.queryByRole('dialog')).toBeNull()
  await goBack()
  await screen.findByTestId('agent-row-100')
  expect(screen.queryByRole('dialog')).toBeNull()
})

// 옛 설정 가이드 대신 매뉴얼 대표 절 요약이 AI 화면 참고에 실린다.
test.each(TAB_CASES)('$tab 탭 — 설정 가이드 단추·칸이 없고, 화면 참고에 화면 이름과 매뉴얼 설명이 실린다 (WP-1507)', async ({ path, handlers, row, view, facts }) => {
  renderScreen(withScreenContextProbe(<AgentManagementPage />), { path, handlers: handlers(), auth: { isAdmin: true } })
  await screen.findByTestId(row)
  await waitFor(() => expect(currentScreenContext()?.scope?.facts).toBeDefined())
  expect(currentScreenContext()!.view).toBe(view)
  for (const f of facts) expect(currentScreenContext()!.scope!.facts).toContainEqual(f)
})

// ── 새 에이전트 창 검증(WP-1559) — 칸 아래 한국어 오류, 창 안 서버 오류 줄 ──

/**
 * 목록을 띄우고 「새 에이전트」 창을 연다. POST /admin/agents 본문을 모으고, conflict 면 409 로 거절한다.
 * hold 를 주면 그 약속이 풀릴 때까지 응답을 붙잡는다(요청 중 창 닫기 검사용).
 */
async function renderNewAgent({ conflict = false, hold }: { conflict?: boolean; hold?: Promise<void> } = {}) {
  const posts: unknown[] = []
  const api = agentApi()
  const post = http.post('/api/v1/admin/agents', async ({ request }) => {
    posts.push(await request.json())
    if (hold) await hold
    if (conflict) return HttpResponse.json({ message: '이미 사용 중인 아이디입니다' }, { status: 409 })
    return HttpResponse.json({ ...base, id: 200, username: 'ws-agent-x', name: '에이전트', type: 'REGULAR', runtime: 'INTERNAL', runMode: 'SERVER' }, { status: 201 })
  })
  const view = renderScreen(<AgentManagementPage />, { path: '/settings/agents', handlers: [post, ...api.handlers] })
  await screen.findByTestId('agent-row-100')
  await view.user.click(screen.getByTestId('new-agent-trigger'))
  const dialog = await screen.findByTestId('new-agent-dialog')
  return { ...view, posts, dialog }
}

/** 세 칸을 값으로 채우고 「생성」을 누른다. */
async function fillNewAgent(
  user: ReturnType<typeof renderScreen>['user'],
  dialog: HTMLElement,
  values: { username: string; name: string; email: string },
) {
  for (const [label, value] of [['아이디', values.username], ['이름', values.name], ['이메일', values.email]]) {
    await user.click(within(dialog).getByLabelText(label))
    await user.paste(value)
  }
  await user.click(within(dialog).getByRole('button', { name: '생성' }))
}

test('새 에이전트 — 빈 제출은 세 칸 아래 오류를 한 번에 보이고 요청하지 않는다 (WP-1559)', async () => {
  const { user, posts, dialog } = await renderNewAgent()
  await user.click(within(dialog).getByRole('button', { name: '생성' }))
  expect(await within(dialog).findByText('아이디를 입력하세요')).toBeInTheDocument()
  expect(within(dialog).getByText('이름을 입력하세요')).toBeInTheDocument()
  expect(within(dialog).getByText('이메일을 입력하세요')).toBeInTheDocument()
  for (const label of ['아이디', '이름', '이메일']) {
    expect(within(dialog).getByLabelText(label)).toHaveAttribute('aria-invalid', 'true')
  }
  expect(posts).toEqual([])
})

test('새 에이전트 — 공백만 넣은 이름은 칸 오류로 막는다 (WP-1559)', async () => {
  const { user, posts, dialog } = await renderNewAgent()
  await fillNewAgent(user, dialog, { username: 'ws-agent-x', name: '   ', email: 'ws-agent-x@work-loop.local' })
  expect(await within(dialog).findByText('이름을 입력하세요')).toBeInTheDocument()
  expect(posts).toEqual([])
})

test('새 에이전트 — 정상 제출은 앞뒤 공백을 잘라 보내고 창을 닫는다 (WP-1559)', async () => {
  const { user, posts, dialog } = await renderNewAgent()
  await fillNewAgent(user, dialog, { username: ' ws-agent-x ', name: ' 에이전트 ', email: ' ws-agent-x@work-loop.local ' })
  await waitFor(() => expect(screen.queryByTestId('new-agent-dialog')).not.toBeInTheDocument())
  expect(posts).toEqual([{ username: 'ws-agent-x', name: '에이전트', email: 'ws-agent-x@work-loop.local' }])
})

test('새 에이전트 — 서버 거절은 창 안 오류 줄에 보이고 창을 유지한다 (WP-1559)', async () => {
  const { user, posts, dialog } = await renderNewAgent({ conflict: true })
  await fillNewAgent(user, dialog, { username: 'ws-agent-x', name: '에이전트', email: 'ws-agent-x@work-loop.local' })
  expect(await within(dialog).findByTestId('new-agent-error')).toHaveTextContent('이미 사용 중인 아이디입니다')
  expect(posts).toHaveLength(1)
  expect(screen.getByTestId('new-agent-dialog')).toBeInTheDocument()
  expect(screen.queryByText('에이전트 추가에 실패했습니다')).not.toBeInTheDocument()
})

test('새 에이전트 — 요청 중에 창을 닫은 뒤 서버가 거절하면 토스트로 알리고 다시 열어도 지난 오류가 없다 (WP-1559)', async () => {
  // 응답을 붙잡아 두었다가 창을 닫은 뒤 409 로 푼다 — 닫힌 창의 오류 줄은 보이지 않으므로 토스트로 알려야 한다.
  let release: () => void = () => {}
  const held = new Promise<void>((r) => {
    release = r
  })
  const { user, dialog } = await renderNewAgent({ conflict: true, hold: held })
  await fillNewAgent(user, dialog, { username: 'ws-agent-x', name: '에이전트', email: 'ws-agent-x@work-loop.local' })
  await user.click(within(dialog).getByRole('button', { name: '취소' }))
  await waitFor(() => expect(screen.queryByTestId('new-agent-dialog')).not.toBeInTheDocument())
  release()
  expect(await screen.findByText('이미 사용 중인 아이디입니다')).toBeInTheDocument()
  await user.click(screen.getByTestId('new-agent-trigger'))
  const again = await screen.findByTestId('new-agent-dialog')
  expect(within(again).queryByTestId('new-agent-error')).not.toBeInTheDocument()
})

test('새 에이전트 — 닫았다 다시 열면 값과 오류가 비어 있다 (WP-1559)', async () => {
  const { user, dialog } = await renderNewAgent()
  await user.click(within(dialog).getByRole('button', { name: '생성' }))
  expect(await within(dialog).findByText('아이디를 입력하세요')).toBeInTheDocument()
  await user.click(within(dialog).getByRole('button', { name: '취소' }))
  await waitFor(() => expect(screen.queryByTestId('new-agent-dialog')).not.toBeInTheDocument())
  await user.click(screen.getByTestId('new-agent-trigger'))
  const again = await screen.findByTestId('new-agent-dialog')
  expect(within(again).queryByText('아이디를 입력하세요')).not.toBeInTheDocument()
  for (const label of ['아이디', '이름', '이메일']) {
    expect(within(again).getByLabelText(label)).toHaveValue('')
  }
})

test('목록 — 행을 누르면 상세 페이지로 가고, ‹ 목록으로 돌아가기가 목록으로 되돌린다', async () => {
  const api = agentApi()
  const { user, location } = renderScreen(<Screens />, { path: '/settings/agents', handlers: api.handlers })
  await user.click(await screen.findByTestId('agent-row-100'))
  expect(location()).toBe('/settings/agents/100')
  expect(await screen.findByTestId('agent-detail-page')).toBeInTheDocument()
  await user.click(screen.getByRole('button', { name: '목록으로 돌아가기' }))
  expect(location()).toBe('/settings/agents')
  expect(await screen.findByTestId('agent-row-100')).toBeInTheDocument()
})

test('키 폐기 확인창에서 취소하면 DELETE 가 없고 폐기 버튼이 남고, 확인하면 DELETE 1회 (#136)', async () => {
  const { user, calls } = await renderDetail(100)
  await user.click(await screen.findByTestId('key-revoke-1'))
  const dialog = await screen.findByRole('alertdialog')
  expect(dialog).toHaveTextContent('키를 폐기할까요?')
  await user.click(within(dialog).getByRole('button', { name: '취소' }))
  await waitFor(() => expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument())
  expect(calls.revokes).toBe(0)
  expect(screen.getByTestId('key-revoke-1')).toBeInTheDocument()

  await user.click(screen.getByTestId('key-revoke-1'))
  await user.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: '키 폐기' }))
  await waitFor(() => expect(calls.revokes).toBe(1))
})

test('위험 구역 · 에이전트 삭제 — 확인창 문구(조사·사용 중지 안내) 뒤 DELETE 1회, 삭제 토스트, 목록으로 돌아간다', async () => {
  const { user, calls, location } = await renderDetail(100)
  await user.click(screen.getByTestId('agent-delete-100'))
  const dialog = await screen.findByTestId('agent-confirm-dialog')
  // 조사는 이름 받침에 맞춘다 — 「내부봇」은 받침 있음 → 「을」(WP-679). 기록이 있으면 사용 중지한다고 미리 알린다(WP-705).
  expect(dialog).toHaveTextContent('내부봇을 삭제할까요?')
  expect(dialog).toHaveTextContent('이 AI가 남긴 기록이 있으면 지우지 않고 사용 중지로 바꿉니다.')
  await user.click(within(dialog).getByTestId('agent-confirm-confirm'))

  expect(await screen.findByText('에이전트를 삭제했습니다')).toBeInTheDocument()
  expect(calls.deletes).toBe(1)
  await waitFor(() => expect(location()).toBe('/settings/agents'))
})

test('기록이 남아 서버가 사용 중지(DEACTIVATED)하면 삭제 대신 사용 중지 토스트를 띄우고 상세에 머문다 (WP-705)', async () => {
  const { user, calls, location } = await renderDetail(100, { deleteResult: 'DEACTIVATED' })
  await user.click(screen.getByTestId('agent-delete-100'))
  await user.click(await screen.findByTestId('agent-confirm-confirm'))

  expect(await screen.findByText('남은 기록이 있어 삭제 대신 사용을 중지했습니다')).toBeInTheDocument()
  expect(calls.deletes).toBe(1)
  expect(screen.queryByText('에이전트를 삭제했습니다')).not.toBeInTheDocument()
  // 다시 사용으로 바꿀 수 있게 상세에 남는다.
  expect(location()).toBe('/settings/agents/100')
})

test('기본 정보 — 이름·아이디를 바꿔 저장하면 PUT 하고 변경 토스트를 띄운다 (맡은 일은 싣지 않는다, WP-2279·WP-2381)', async () => {
  const { user, calls } = await renderDetail(100)
  const name = await screen.findByTestId('agent-name-input')
  await user.clear(name)
  await user.paste('내부봇 v2')
  const username = screen.getByTestId('agent-username-input')
  await user.clear(username)
  await user.paste('ai-dev-v2')
  await user.click(screen.getByTestId('agent-identity-save'))

  expect(await screen.findByText('에이전트를 변경했습니다')).toBeInTheDocument()
  // 기본 정보 저장은 맡은 일을 싣지 않는다 — 화면을 연 뒤 바뀐 맡은 일을 덮어쓰지 않게(WP-2279).
  expect(calls.puts).toEqual([{ username: 'ai-dev-v2', name: '내부봇 v2' }])
  expect(calls.puts[0]).not.toHaveProperty('description')
})

test('기본 정보 — 이름만 고치면 이름만 보낸다 (WP-2381)', async () => {
  const { user, calls } = await renderDetail(100)
  const name = await screen.findByTestId('agent-name-input')
  await user.clear(name)
  await user.paste('내부봇 v2')
  await user.click(screen.getByTestId('agent-identity-save'))

  expect(await screen.findByText('에이전트를 변경했습니다')).toBeInTheDocument()
  expect(calls.puts).toEqual([{ name: '내부봇 v2' }])
})

test('맡은 일과 지시 — 저장 본문에 이름·아이디가 없다 (WP-2381)', async () => {
  const { user, calls } = await renderDetail(100)
  await user.click(await screen.findByLabelText('맡은 일'))
  await user.paste('새 일')
  await user.click(screen.getByTestId('agent-duty-save'))

  expect(await screen.findByText('에이전트를 변경했습니다')).toBeInTheDocument()
  expect(calls.puts[0]).not.toHaveProperty('username')
  expect(calls.puts[0]).not.toHaveProperty('name')
})

// 상세 응답의 칸(이름·아이디·난이도 등)을 테스트 도중 바꿀 수 있는 핸들러 — 다른 관리자가 바꾼 뒤 다시 받는 상황을 흉내 낸다.
function mutableDetail(initial: Record<string, unknown>) {
  let current = initial
  const detail = http.get('/api/v1/admin/agents/:id', ({ params }) =>
    HttpResponse.json({ ...makeAgents().find((a) => a.id === Number(params.id)), ...current }),
  )
  return { detail, setDetail: (next: Record<string, unknown>) => { current = next } }
}

test('기본 정보 — 화면을 연 뒤 다른 관리자가 바꾼 이름·아이디를 다시 받으면 입력도 새 값을 보이고 저장이 꺼진다 (WP-2377)', async () => {
  const { detail, setDetail } = mutableDetail({ name: '봇1', username: 'bot-1' })
  const { queryClient } = await renderDetail(100, {}, [detail])
  expect(await screen.findByTestId('agent-name-input')).toHaveValue('봇1')

  setDetail({ name: '봇2', username: 'bot-2' })
  await queryClient.invalidateQueries()
  // 손대지 않은 칸은 다시 받은 값을 따르니 입력이 새 값이고, 저장 값과 같으니 저장은 꺼져 있다.
  await waitFor(() => expect(screen.getByTestId('agent-name-input')).toHaveValue('봇2'))
  expect(screen.getByTestId('agent-username-input')).toHaveValue('bot-2')
  expect(screen.getByTestId('agent-identity-save')).toBeDisabled()
})

test('기본 정보 — 이름만 고친 뒤 다른 관리자가 아이디를 바꾸면 고친 이름은 남고 저장할 때 새 아이디를 싣는다 (WP-2377)', async () => {
  const { detail, setDetail } = mutableDetail({ name: '봇1', username: 'bot-1' })
  const { user, calls, queryClient } = await renderDetail(100, {}, [detail])
  const name = await screen.findByTestId('agent-name-input')
  await user.clear(name)
  await user.paste('내 이름')

  // 다른 관리자가 이름·아이디를 바꾼 뒤 다시 받아도, 고친 칸(이름)은 남고 손대지 않은 칸(아이디)만 새 값을 따른다.
  setDetail({ name: '다른 이름', username: 'bot-2' })
  await queryClient.invalidateQueries()
  await waitFor(() => expect(screen.getByTestId('agent-username-input')).toHaveValue('bot-2'))
  expect(screen.getByTestId('agent-name-input')).toHaveValue('내 이름')

  await user.click(screen.getByTestId('agent-identity-save'))
  await waitFor(() => expect(calls.puts).toHaveLength(1))
  // 바뀐 칸(이름)만 보낸다 — 다시 받은 아이디는 저장 값과 같으니 싣지 않는다(WP-2381).
  expect(calls.puts[0]).toEqual({ name: '내 이름' })
})

test('기본 정보 — 저장하면 고친 값을 놓고 다시 받은 저장 값을 따른다 (WP-2377)', async () => {
  const { detail, setDetail } = mutableDetail({ name: '봇1', username: 'bot-1' })
  // 서버가 저장하며 이름을 바꿔 돌려주는 상황(예: 앞뒤 공백 걷음) — PUT 뒤 상세가 '서버 이름' 이 된다.
  const put = http.put('/api/v1/admin/agents/:id', () => {
    setDetail({ name: '서버 이름', username: 'bot-1' })
    return HttpResponse.json({})
  })
  const { user } = await renderDetail(100, {}, [detail, put])
  const name = await screen.findByTestId('agent-name-input')
  await user.clear(name)
  await user.paste('내 이름')
  await user.click(screen.getByTestId('agent-identity-save'))

  await waitFor(() => expect(screen.getByTestId('agent-name-input')).toHaveValue('서버 이름'))
  expect(screen.getByTestId('agent-identity-save')).toBeDisabled()
})

test('기본 정보 — 저장 뒤 다시 받는 동안에는 고친 값을 그대로 두고, 받은 뒤에 저장 값을 보인다 (WP-2377)', async () => {
  let current = { name: '봇1', username: 'bot-1' }
  // 저장(PUT) 뒤의 상세 조회는 release 를 부를 때까지 붙잡아 「다시 받는 중」을 만든다.
  let gate: Promise<void> | null = null
  let release: () => void = () => {}
  let detailGets = 0
  const detail = http.get('/api/v1/admin/agents/:id', async ({ params }) => {
    detailGets += 1
    if (gate) await gate
    return HttpResponse.json({ ...makeAgents().find((a) => a.id === Number(params.id)), ...current })
  })
  const put = http.put('/api/v1/admin/agents/:id', () => {
    current = { name: '서버 이름', username: 'bot-1' }
    gate = new Promise<void>((resolve) => { release = resolve })
    return HttpResponse.json({})
  })
  const { user, queryClient } = await renderDetail(100, {}, [detail, put])
  const name = await screen.findByTestId('agent-name-input')
  await user.clear(name)
  await user.paste('내 이름')
  const before = detailGets
  await user.click(screen.getByTestId('agent-identity-save'))

  // PUT 이 끝나 다시 받기가 시작됐지만 응답은 아직 — 이때 입력이 옛 이름(봇1)으로 되돌아가면 안 된다.
  // 고정 시간 대신 조건으로 기다린다(WP-2377 리뷰 후속): 저장 성공 처리(놓기·캐시 쓰기, 토스트)가 끝난 뒤에도 다시 받기가 도는 동안 본다.
  await waitFor(() => expect(detailGets).toBeGreaterThan(before))
  await screen.findByText('에이전트를 변경했습니다')
  await waitFor(() => expect(queryClient.getQueryState(['agents', 'detail', 100])?.fetchStatus).toBe('fetching'))
  expect(screen.getByTestId('agent-name-input')).toHaveValue('내 이름')

  release()
  await waitFor(() => expect(screen.getByTestId('agent-name-input')).toHaveValue('서버 이름'))
})

// 옮겨 갈 AI(101)의 상세를 먼저 열어 캐시에 둔다 — 캐시가 없으면 로딩 동안 섹션이 다시 그려져 key 가 없어도 통과한다.
// 캐시된 AI 로 옮기면 로딩 없이 같은 자리에 그려지므로, AI 마다 새로 그리는 key(AgentDetailPage 의 AgentDetail key)가
// 없으면 앞 AI 의 고친 이름이 남는다 — 그 key 를 빼면 이 테스트가 실패하는 것을 확인했다.
test('기본 정보 — 상세가 이미 캐시된 다른 AI 로 옮겨도 고친 이름이 남지 않고 저장도 꺼져 있다 (WP-2377)', async () => {
  const { user } = await renderDetail(101)
  await waitFor(() => expect(screen.getByTestId('agent-name-input')).toHaveValue('외부봇'))
  const go = (id: number) =>
    act(() => {
      window.history.pushState({}, '', `/settings/agents/${id}`)
      window.dispatchEvent(new PopStateEvent('popstate'))
    })

  go(100)
  await waitFor(() => expect(screen.getByTestId('agent-name-input')).toHaveValue('내부봇'))
  const name = screen.getByTestId('agent-name-input')
  await user.clear(name)
  await user.paste('고친 이름')

  // 101 은 앞서 열어 캐시에 있다 — 로딩 화면 없이 바로 그 AI 의 저장 값이 보여야 한다.
  go(101)
  await waitFor(() => expect(screen.getByTestId('agent-username-input')).toHaveValue('ext_bot'))
  expect(screen.getByTestId('agent-name-input')).toHaveValue('외부봇')
  expect(screen.getByTestId('agent-identity-save')).toBeDisabled()
})

// WP-2377 리뷰 후속: 저장 성공 때 상세 캐시에 쓰는 값은 서버가 저장할 모양이어야 한다 — 다시 받기가 실패하면 그 값이 그대로 보인다.
// 아이디는 서버 strip()(U+001C 같은 구분자도 뗀다 — JS trim() 은 남긴다)에 더해 JS trim() 범위(U+00A0 — 서버 형식 검사에 걸린다)도 떼고,
// 이름은 서버 PersonNames.normalize(앞뒤 제로폭 공백도 뗀다).
test('기본 정보 — 저장 뒤 다시 받기가 실패해도 서버가 다듬어 저장할 아이디·이름이 보인다 (WP-2377 리뷰 후속)', async () => {
  const bodies: unknown[] = []
  const { user } = await renderDetail(100)
  const name = await screen.findByTestId('agent-name-input')
  const username = screen.getByTestId('agent-username-input')
  server.use(
    http.put('/api/v1/admin/agents/:id', async ({ request }) => {
      bodies.push(await request.json())
      return new HttpResponse(null, { status: 204 })
    }),
    http.get('/api/v1/admin/agents/:id', () => HttpResponse.json({ message: '오류' }, { status: 500 })),
  )
  await user.clear(username)
  await user.paste('\u00A0\u001Cbot-9 ')
  await user.clear(name)
  await user.paste('\u200B새 이름 ')
  await user.click(screen.getByTestId('agent-identity-save'))

  await screen.findByText('에이전트를 변경했습니다')
  expect(bodies).toEqual([{ username: 'bot-9', name: '새 이름' }])
  expect(await screen.findByTestId('agent-detail-stale')).toBeInTheDocument()
  expect(screen.getByTestId('agent-username-input')).toHaveValue('bot-9')
  expect(screen.getByTestId('agent-name-input')).toHaveValue('새 이름')
})

// 자체 리뷰: 캐시에 쓰는 다듬은 값과 초안 훅의 비교가 같은 다듬기를 써야, 다듬어지는 글자가 붙은 이름도 저장 중에 친 끝 띄어쓰기가 남는다.
test('기본 정보 — 제로폭 공백이 붙은 이름도 저장이 도는 동안 친 끝 띄어쓰기가 저장 뒤에 남는다 (WP-2377 리뷰 후속)', async () => {
  let current = { name: '봇1', username: 'bot-1' }
  let release: () => void = () => {}
  let puts = 0
  const detail = http.get('/api/v1/admin/agents/:id', ({ params }) =>
    HttpResponse.json({ ...makeAgents().find((a) => a.id === Number(params.id)), ...current }),
  )
  const put = http.put('/api/v1/admin/agents/:id', async () => {
    puts += 1
    await new Promise<void>((resolve) => { release = resolve })
    current = { name: '새이름', username: 'bot-1' }
    return HttpResponse.json({})
  })
  const { user } = await renderDetail(100, {}, [detail, put])
  const name = await screen.findByTestId('agent-name-input')
  await user.clear(name)
  await user.paste('\u200B새이름')
  await user.click(screen.getByTestId('agent-identity-save'))
  await user.type(name, ' ')
  await waitFor(() => expect(puts).toBe(1))
  release()
  expect(await screen.findByText('에이전트를 변경했습니다')).toBeInTheDocument()
  await waitFor(() => expect(screen.getByTestId('agent-identity-save')).toBeDisabled())
  expect(screen.getByTestId('agent-name-input')).toHaveValue('\u200B새이름 ')
})

test('기본 정보 — 고쳤다 저장 값으로 되돌린 칸은 다시 받은 값을 따른다 (WP-2377)', async () => {
  const { detail, setDetail } = mutableDetail({ name: '봇1', username: 'bot-1' })
  const { user, queryClient } = await renderDetail(100, {}, [detail])
  const name = await screen.findByTestId('agent-name-input')
  await user.clear(name)
  await user.paste('임시')
  await user.clear(name)
  await user.paste('봇1')

  setDetail({ name: '봇3', username: 'bot-1' })
  await queryClient.invalidateQueries()
  await waitFor(() => expect(screen.getByTestId('agent-name-input')).toHaveValue('봇3'))
  expect(screen.getByTestId('agent-identity-save')).toBeDisabled()
})

test('맡은 일과 지시 — 기본(서버 실행) AI 도 지시 칸이 열려 있고, 맡은 일·지시 앞뒤 공백을 걷어 PUT 한다 (WP-455, WP-1077, WP-1368)', async () => {
  const { user, calls } = await renderDetail(100)
  const duty = await screen.findByLabelText('맡은 일')
  await user.click(duty)
  await user.paste('  코드 리뷰를 맡습니다.  ')
  // 지시는 실행 방식과 상관없이 따르므로 기본 방식도 칸이 열려 있고 막힌 이유 문구가 없다(WP-1368).
  const instructions = screen.getByTestId('agent-instructions-input')
  expect(instructions).not.toBeDisabled()
  expect(screen.queryByText(/지시를 읽지 않아요/)).not.toBeInTheDocument()
  await user.click(instructions)
  await user.paste('  - 리뷰 결과는 이슈 댓글로 남긴다.\n')
  await user.click(screen.getByTestId('agent-duty-save'))

  expect(await screen.findByText('에이전트를 변경했습니다')).toBeInTheDocument()
  expect(calls.puts).toEqual([
    { description: '코드 리뷰를 맡습니다.', instructions: '- 리뷰 결과는 이슈 댓글로 남긴다.' },
  ])
})

test('외부 AI 는 지시 칸이 열려 있고 앞뒤 공백을 걷어 PUT 한다 (WP-1077)', async () => {
  const { user, calls } = await renderDetail(101)
  const instructions = await screen.findByLabelText('지시')
  expect(instructions).toBeEnabled()
  await user.click(instructions)
  await user.paste('  - 기획 이슈는 다른 서비스 사례를 조사해 근거를 붙인다.\n')
  await user.click(screen.getByTestId('agent-duty-save'))

  expect(await screen.findByText('에이전트를 변경했습니다')).toBeInTheDocument()
  expect(calls.puts).toEqual([
    {
      instructions: '- 기획 이슈는 다른 서비스 사례를 조사해 근거를 붙인다.',
    },
  ])
})

// WP-1281 에서 기본 방식은 지시 칸을 막고 저장해도 지시를 보내지 않았다. WP-1368 부터 지시는 실행 방식과 상관없이 따르므로
// 기본 AI 의 적힌 지시도 열린 칸에 보인다. 다만 지시를 고치지 않았으면 보내지 않는다 — 빼면 서버가 저장된 값을 그대로 두므로,
// 화면을 연 뒤 다른 곳에서 바뀐 지시를 옛 값으로 덮어쓰지 않는다.
test('기본 AI 에 적힌 지시는 열린 칸에 보이고, 맡은 일만 고쳐 저장하면 지시는 보내지 않는다 (WP-1077·WP-1368)', async () => {
  const { user, calls } = await renderDetail(104)
  const instructions = await screen.findByLabelText('지시')
  expect(instructions).toHaveValue('옛 지시')
  expect(instructions).toBeEnabled()
  await user.click(screen.getByLabelText('맡은 일'))
  await user.paste('새 설명')
  await user.click(screen.getByTestId('agent-duty-save'))

  expect(await screen.findByText('에이전트를 변경했습니다')).toBeInTheDocument()
  expect(calls.puts).toEqual([{ description: '새 설명' }])
  expect(calls.puts[0]).not.toHaveProperty('instructions')
})

// WP-2279: 맡은 일(description)도 지시·난이도처럼 바뀌었을 때만 보낸다 — 안 바꿨는데 실어 보내면 다른 곳에서 바뀐 맡은 일을 옛 값으로 덮어쓴다.
test('맡은 일과 지시 — 지시만 바꿔 저장하면 맡은 일(description)은 보내지 않는다 (WP-2279)', async () => {
  const { user, calls } = await renderDetail(100)
  await user.click(await screen.findByTestId('agent-instructions-input'))
  await user.paste('- 새 지시')
  await user.click(screen.getByTestId('agent-duty-save'))

  expect(await screen.findByText('에이전트를 변경했습니다')).toBeInTheDocument()
  expect(calls.puts).toEqual([{ instructions: '- 새 지시' }])
  expect(calls.puts[0]).not.toHaveProperty('description')
})

test('맡은 일과 지시 — 맡은 일을 고쳤다 원래대로 되돌리면 보내지 않는다 (WP-2279)', async () => {
  const { user, calls } = await renderDetail(104)
  const duty = await screen.findByLabelText('맡은 일')
  await user.click(duty)
  await user.paste('x')
  await user.keyboard('{Backspace}')
  await user.click(screen.getByTestId('agent-instructions-input'))
  await user.paste(' 추가')
  await user.click(screen.getByTestId('agent-duty-save'))

  await waitFor(() => expect(calls.puts).toHaveLength(1))
  expect(calls.puts[0]).not.toHaveProperty('description')
  expect(calls.puts[0]).toHaveProperty('instructions')
})

// WP-2245: 맡을 수 있는 난이도 — 맡은 일과 지시 섹션의 고르기. 저장은 바뀐 칸만 보낸다(빼면 서버가 그대로 둔다).
const DIFFICULTY_AGENT = { maxDifficultySource: 'DEFAULT', maxDifficulty: 'LOW', defaultMaxDifficulty: 'LOW', difficultyTool: 'opencode' } as const
const SET_HIGH = { maxDifficulty: 'HIGH', maxDifficultySource: 'SET', defaultMaxDifficulty: 'LOW', difficultyTool: 'opencode' } as const

// 상세 응답을 makeAgents 의 해당 에이전트에 난이도 칸을 덮어 돌려주는 핸들러.
function detailWithDifficulty(difficulty: Record<string, unknown>) {
  return http.get('/api/v1/admin/agents/:id', ({ params }) =>
    HttpResponse.json({ ...makeAgents().find((a) => a.id === Number(params.id)), ...difficulty }),
  )
}

describe('맡을 수 있는 난이도 고르기 (WP-2245)', () => {
  test('고른 등급 「상」·기본 「기본 — 하 (opencode)」·도구 없음 「기본 — 중 (모름)」을 보이고 안내 문구가 있다', async () => {
    const { unmount } = await renderDetail(100, {}, [
      detailWithDifficulty(SET_HIGH),
    ])
    expect(await screen.findByTestId('agent-difficulty-select')).toHaveTextContent('상')
    expect(screen.getByTestId('agent-duty-section')).toHaveTextContent('개발자 할당 단계가 이슈 난이도 이상을 맡을 수 있는 AI만 고릅니다')
    unmount()

    await renderDetail(100, {}, [
      detailWithDifficulty(DIFFICULTY_AGENT),
    ])
    expect(await screen.findByTestId('agent-difficulty-select')).toHaveTextContent('기본 — 하 (opencode)')
  })

  test('도구를 모르면 「기본 — 중 (모름)」', async () => {
    await renderDetail(100, {}, [
      detailWithDifficulty({ maxDifficulty: 'MID', maxDifficultySource: 'DEFAULT', defaultMaxDifficulty: 'MID', difficultyTool: null }),
    ])
    expect(await screen.findByTestId('agent-difficulty-select')).toHaveTextContent('기본 — 중 (모름)')
  })

  test('「중」을 고르고 저장하면 maxDifficulty "MID", 「기본」을 고르고 저장하면 "" 를 보낸다', async () => {
    const detail = detailWithDifficulty(SET_HIGH)
    const { user, calls } = await renderDetail(100, {}, [detail])
    await user.click(await screen.findByTestId('agent-difficulty-select'))
    await user.click(await screen.findByRole('option', { name: '중' }))
    await user.click(screen.getByTestId('agent-duty-save'))
    await waitFor(() => expect(calls.puts).toHaveLength(1))
    expect(calls.puts[0]).toMatchObject({ maxDifficulty: 'MID' })

    await user.click(screen.getByTestId('agent-difficulty-select'))
    await user.click(await screen.findByRole('option', { name: '기본 — 하 (opencode)' }))
    await user.click(screen.getByTestId('agent-duty-save'))
    await waitFor(() => expect(calls.puts).toHaveLength(2))
    expect(calls.puts[1]).toMatchObject({ maxDifficulty: '' })
  })

  test('맡은 일과 지시 — 난이도만 바꿔 저장하면 맡은 일은 보내지 않는다 (WP-2279)', async () => {
    const { user, calls } = await renderDetail(100, {}, [detailWithDifficulty(SET_HIGH)])
    await user.click(await screen.findByTestId('agent-difficulty-select'))
    await user.click(await screen.findByRole('option', { name: '중' }))
    await user.click(screen.getByTestId('agent-duty-save'))
    await waitFor(() => expect(calls.puts).toHaveLength(1))
    expect(calls.puts[0]).toMatchObject({ maxDifficulty: 'MID' })
    expect(calls.puts[0]).not.toHaveProperty('description')
  })

  test('등급을 바꾸지 않고 맡은 일만 저장하면 body 에 maxDifficulty 가 없다', async () => {
    const detail = detailWithDifficulty(SET_HIGH)
    const { user, calls } = await renderDetail(100, {}, [detail])
    await user.click(await screen.findByLabelText('맡은 일'))
    await user.paste('설명')
    await user.click(screen.getByTestId('agent-duty-save'))
    await waitFor(() => expect(calls.puts).toHaveLength(1))
    expect(calls.puts[0]).not.toHaveProperty('maxDifficulty')
  })

  // 리뷰 후속(PR #2042): 화면을 연 뒤 다른 관리자가 등급을 바꾸면, 다시 받은 상세의 등급으로 고르기가 맞춰져야
  // 맡은 일만 고쳐 저장할 때 처음 본 옛 등급(상)이 새 등급(하)을 덮어쓰지 않는다.
  test('다시 받은 상세의 등급이 바뀌면 고르기가 그 값으로 맞춰지고, 맡은 일만 저장할 때 옛 등급을 보내지 않는다', async () => {
    const { detail, setDetail } = mutableDetail(SET_HIGH)
    const { user, calls } = await renderDetail(100, {}, [detail])
    expect(await screen.findByTestId('agent-difficulty-select')).toHaveTextContent('상')

    // 다른 관리자가 「하」로 바꿨다 — 내 저장 뒤 상세를 다시 받으면 그 값이 온다.
    setDetail({ ...SET_HIGH, maxDifficulty: 'LOW' })
    await user.click(screen.getByLabelText('맡은 일'))
    await user.paste('설명')
    await user.click(screen.getByTestId('agent-duty-save'))
    await waitFor(() => expect(calls.puts).toHaveLength(1))
    await waitFor(() => expect(screen.getByTestId('agent-difficulty-select')).toHaveTextContent('하'))

    await user.click(screen.getByLabelText('맡은 일'))
    await user.paste(' 더')
    await user.click(screen.getByTestId('agent-duty-save'))
    await waitFor(() => expect(calls.puts).toHaveLength(2))
    expect(calls.puts[1]).not.toHaveProperty('maxDifficulty')
  })

  // 리뷰 후속 리뷰: 고르고 아직 저장하지 않은 값은 다시 받은 저장 값이 말없이 덮지 않는다.
  test('고르고 저장하지 않은 등급은 다시 받은 상세의 등급이 바뀌어도 그대로 남는다', async () => {
    const { detail, setDetail } = mutableDetail(SET_HIGH)
    const { user, queryClient } = await renderDetail(100, {}, [detail])
    await user.click(await screen.findByTestId('agent-difficulty-select'))
    await user.click(await screen.findByRole('option', { name: '중' }))

    setDetail({ ...SET_HIGH, maxDifficulty: 'LOW' })
    await queryClient.invalidateQueries()
    // 다시 받은 뒤에도 고른 「중」이 남고, 저장할 수 있다.
    await waitFor(() => expect(screen.getByTestId('agent-duty-save')).toBeEnabled())
    expect(screen.getByTestId('agent-difficulty-select')).toHaveTextContent('중')
  })

  // WP-2377 리뷰: 저장 뒤 상세를 다시 받는 동안 새로 고른 등급은 보낸 값과 다르니 받은 뒤에도 남는다.
  test('저장 뒤 다시 받는 동안 새로 고른 등급은 받은 뒤에도 남는다 (WP-2377 리뷰)', async () => {
    let current: Record<string, unknown> = SET_HIGH
    let gate: Promise<void> | null = null
    let release: () => void = () => {}
    const detail = http.get('/api/v1/admin/agents/:id', async ({ params }) => {
      if (gate) await gate
      return HttpResponse.json({ ...makeAgents().find((a) => a.id === Number(params.id)), ...current })
    })
    let putBody: Record<string, unknown> = {}
    const put = http.put('/api/v1/admin/agents/:id', async ({ request }) => {
      putBody = (await request.json()) as Record<string, unknown>
      current = { ...SET_HIGH, maxDifficulty: 'MID' }
      gate = new Promise<void>((resolve) => { release = resolve })
      return HttpResponse.json({})
    })
    const { user, queryClient } = await renderDetail(100, {}, [detail, put])
    await user.click(await screen.findByTestId('agent-difficulty-select'))
    await user.click(await screen.findByRole('option', { name: '중' }))
    await user.click(screen.getByTestId('agent-duty-save'))
    await waitFor(() => expect(gate).not.toBeNull())
    // 저장 요청에는 처음 고른 「중」이 실렸다(WP-2377 리뷰).
    expect(putBody.maxDifficulty).toBe('MID')

    // 다시 받는 중에 「하」를 새로 고른다.
    await user.click(screen.getByTestId('agent-difficulty-select'))
    await user.click(await screen.findByRole('option', { name: '하' }))
    release()

    // 상세가 「중」으로 와도 새로 고른 「하」가 남고 저장할 수 있다 — 다시 받기가 끝까지 끝난 뒤에 본다(WP-2377 리뷰).
    await settle(queryClient)
    await waitFor(() => expect(screen.getByTestId('agent-duty-save')).toBeEnabled())
    expect(screen.getByTestId('agent-difficulty-select')).toHaveTextContent('하')
  })

  // WP-2411: 저장 중에 저장 전 값으로 되돌려 고르면 저장 뒤에도 그 선택이 남아야 한다 — 저장 값과 같다며 초안을 지우면 사라졌다.
  // 서버를 흉내 내 PUT 이 끝나면 상세 응답의 등급도 바뀐다.
  // beforeRespond: 서버가 저장한 뒤 응답 직전에 할 일(리뷰 후속 — 응답 전에 캐시에 다른 값이 들어오는 틈을 만든다).
  function slowDifficultyPut(initial: Record<string, unknown>, beforeRespond?: () => void) {
    const { detail, setDetail: setDifficulty } = mutableDetail(initial)
    const held = gate()
    const sent: Record<string, unknown>[] = []
    const put = http.put('/api/v1/admin/agents/:id', async ({ request }) => {
      const body = (await request.json()) as Record<string, unknown>
      sent.push(body)
      // 첫 저장만 붙든다 — 두 번째 저장은 바로 끝낸다.
      if (sent.length === 1) {
        await held.promise
        setDifficulty({ ...initial, maxDifficulty: body.maxDifficulty, maxDifficultySource: 'SET' })
        beforeRespond?.()
      }
      return new HttpResponse(null, { status: 204 })
    })
    return { handlers: [put, detail], sent, release: held.release, setDifficulty }
  }

  test('저장 중에 난이도를 저장 전 값으로 다시 고르면 저장 뒤에도 그 값이 남고 다시 저장할 수 있다 (WP-2411)', async () => {
    const { handlers, sent, release } = slowDifficultyPut(SET_HIGH)
    const { user } = await renderDetail(100, {}, handlers)
    await user.click(await screen.findByTestId('agent-difficulty-select'))
    await user.click(await screen.findByRole('option', { name: '중' }))
    await user.click(screen.getByTestId('agent-duty-save'))
    await waitFor(() => expect(sent).toHaveLength(1))
    expect(sent[0]).toMatchObject({ maxDifficulty: 'MID' })
    // 저장이 붙든 동안 저장 전 값 「상」으로 되돌려 고른다.
    await user.click(screen.getByTestId('agent-difficulty-select'))
    await user.click(await screen.findByRole('option', { name: '상' }))
    release()

    expect(await screen.findByText('에이전트를 변경했습니다')).toBeInTheDocument()
    await waitFor(() => expect(screen.getByTestId('agent-duty-save')).toBeEnabled())
    expect(screen.getByTestId('agent-difficulty-select')).toHaveTextContent('상')
    await user.click(screen.getByTestId('agent-duty-save'))
    await waitFor(() => expect(sent).toHaveLength(2))
    expect(sent[1]).toMatchObject({ maxDifficulty: 'HIGH' })
  })

  test('저장 중에 다른 등급을 고르면 저장 뒤 그 등급이 남는다 (WP-2411)', async () => {
    const { handlers, sent, release } = slowDifficultyPut(SET_HIGH)
    const { user } = await renderDetail(100, {}, handlers)
    await user.click(await screen.findByTestId('agent-difficulty-select'))
    await user.click(await screen.findByRole('option', { name: '중' }))
    await user.click(screen.getByTestId('agent-duty-save'))
    await waitFor(() => expect(sent).toHaveLength(1))
    await user.click(screen.getByTestId('agent-difficulty-select'))
    await user.click(await screen.findByRole('option', { name: '하' }))
    release()

    expect(await screen.findByText('에이전트를 변경했습니다')).toBeInTheDocument()
    await waitFor(() => expect(screen.getByTestId('agent-duty-save')).toBeEnabled())
    expect(screen.getByTestId('agent-difficulty-select')).toHaveTextContent('하')
  })

  // WP-2377 리뷰(회차3) 후속 2: 저장 뒤 다시 받기가 실패해도 고른 등급이 영영 붙들리지 않아(저장 값을 캐시에 먼저 쓰고 놓는다, WP-2279) 그 뒤 바뀐 등급을 따른다.
  test('저장 뒤 다시 받기가 실패해도 고른 등급이 붙들리지 않고, 그 뒤 다른 관리자가 바꾼 등급을 덮어쓰지 않는다 (WP-2377 리뷰)', async () => {
    const { detail, setDetail } = mutableDetail(SET_HIGH)
    const { user, calls, queryClient } = await renderDetail(100, {}, [detail])
    await user.click(await screen.findByTestId('agent-difficulty-select'))
    await user.click(await screen.findByRole('option', { name: '중' }))
    // 저장은 성공하지만 그 직후 상세 다시 받기만 500 으로 실패한다.
    server.use(http.get('/api/v1/admin/agents/:id', () => HttpResponse.json({ message: '오류' }, { status: 500 }), { once: true }))
    await user.click(screen.getByTestId('agent-duty-save'))
    await waitFor(() => expect(calls.puts).toHaveLength(1))
    await waitFor(() => expect(queryClient.getQueryState(['agents', 'detail', 100])?.status).toBe('error'))
    expect(screen.getByTestId('agent-difficulty-select')).toHaveTextContent('중')

    // 다시 받기가 성공해 저장 값이 「중」으로 오면 고른 값이 놓인다(저장 꺼짐).
    setDetail({ ...SET_HIGH, maxDifficulty: 'MID' })
    await queryClient.invalidateQueries()
    await waitFor(() => expect(screen.getByTestId('agent-duty-save')).toBeDisabled())

    // 다른 관리자가 「하」로 바꾸면 고르기가 따라가고, 맡은 일만 고친 저장은 등급을 싣지 않는다.
    setDetail({ ...SET_HIGH, maxDifficulty: 'LOW' })
    await queryClient.invalidateQueries()
    await waitFor(() => expect(screen.getByTestId('agent-difficulty-select')).toHaveTextContent('하'))
    await user.click(screen.getByLabelText('맡은 일'))
    await user.paste('설명')
    await user.click(screen.getByTestId('agent-duty-save'))
    await waitFor(() => expect(calls.puts).toHaveLength(2))
    expect(calls.puts[1]).not.toHaveProperty('maxDifficulty')
    await settle(queryClient)
  })

  // WP-2377 리뷰(회차3): 평소 다시 받는 동안(창 포커스 등) 저장 값과 같은 등급을 다시 골라도 붙들지 않는다 — 붙들면 뒤에 바뀐 등급을 덮어쓴다.
  test('평소 다시 받는 동안 저장 값과 같은 등급을 다시 골라도 그 뒤 다른 관리자가 바꾼 등급을 따른다 (WP-2377 리뷰)', async () => {
    let current: Record<string, unknown> = SET_HIGH
    // 다시 받기를 게이트로 막아 「다시 받는 중」에 고르게 한다 — 막지 않으면 고르기 전에 받기가 끝나 그 경우를 지나칠 수 있다(WP-2377 리뷰 후속).
    let gate: Promise<void> | null = null
    let release: () => void = () => {}
    let reads = 0
    const detail = http.get('/api/v1/admin/agents/:id', async ({ params }) => {
      reads += 1
      if (gate) await gate
      return HttpResponse.json({ ...makeAgents().find((a) => a.id === Number(params.id)), ...current })
    })
    const { user, queryClient, calls } = await renderDetail(100, {}, [detail])
    await user.click(await screen.findByTestId('agent-difficulty-select'))
    await user.click(await screen.findByRole('option', { name: '중' }))
    // 다시 받기를 걸어 둔 채(응답은 막힘) 저장 값 「상」으로 되돌려 고른 뒤 푼다.
    gate = new Promise<void>((resolve) => { release = resolve })
    const before = reads
    void queryClient.invalidateQueries({ queryKey: ['agents', 'detail', 100] })
    await waitFor(() => expect(reads).toBeGreaterThan(before))
    expect(queryClient.getQueryState(['agents', 'detail', 100])?.fetchStatus).toBe('fetching')
    await user.click(screen.getByTestId('agent-difficulty-select'))
    await user.click(await screen.findByRole('option', { name: '상' }))
    gate = null
    release()
    await settle(queryClient)
    expect(screen.getByTestId('agent-duty-save')).toBeDisabled()
    const setDetail = (next: Record<string, unknown>) => { current = next }

    // 다른 관리자가 「하」로 바꾸면 따라가고, 맡은 일만 고친 저장은 등급을 싣지 않는다.
    setDetail({ ...SET_HIGH, maxDifficulty: 'LOW' })
    await queryClient.invalidateQueries()
    await waitFor(() => expect(screen.getByTestId('agent-difficulty-select')).toHaveTextContent('하'))
    await user.click(screen.getByLabelText('맡은 일'))
    await user.paste('설명')
    await user.click(screen.getByTestId('agent-duty-save'))
    await waitFor(() => expect(calls.puts).toHaveLength(1))
    expect(calls.puts[0]).not.toHaveProperty('maxDifficulty')
    await settle(queryClient)
  })

  // WP-2377 리뷰(회차3): 저장 뒤 다시 받는 동안 옛 저장 값과 같은 등급을 다시 고르면, 다시 받은 값(보낸 값)이 그것을 대신하지 않는다.
  test('저장 뒤 다시 받는 동안 옛 저장 값과 같은 등급을 다시 고르면 받은 뒤에도 그 등급이 남는다 (WP-2377 리뷰)', async () => {
    let current: Record<string, unknown> = SET_HIGH
    let gate: Promise<void> | null = null
    let release: () => void = () => {}
    const detail = http.get('/api/v1/admin/agents/:id', async ({ params }) => {
      if (gate) await gate
      return HttpResponse.json({ ...makeAgents().find((a) => a.id === Number(params.id)), ...current })
    })
    const put = http.put('/api/v1/admin/agents/:id', () => {
      current = { ...SET_HIGH, maxDifficulty: 'MID' }
      gate = new Promise<void>((resolve) => { release = resolve })
      return HttpResponse.json({})
    })
    const { user, queryClient } = await renderDetail(100, {}, [detail, put])
    await user.click(await screen.findByTestId('agent-difficulty-select'))
    await user.click(await screen.findByRole('option', { name: '중' }))
    await user.click(screen.getByTestId('agent-duty-save'))
    await waitFor(() => expect(gate).not.toBeNull())

    // 다시 받는 중에 옛 저장 값 「상」을 다시 고른다 — 고른 값으로 보여야 한다.
    await user.click(screen.getByTestId('agent-difficulty-select'))
    await user.click(await screen.findByRole('option', { name: '상' }))
    expect(screen.getByTestId('agent-difficulty-select')).toHaveTextContent('상')
    release()

    // 다시 받기가 끝까지 끝난 뒤에도(상세 「중」) 고른 「상」이 남고 저장할 수 있다.
    await settle(queryClient)
    await waitFor(() => expect(screen.getByTestId('agent-duty-save')).toBeEnabled())
    expect(screen.getByTestId('agent-difficulty-select')).toHaveTextContent('상')
  })

  test('저장 중에 다른 관리자가 바꾼 등급을 다시 받은 뒤 그 등급을 고르면 저장 뒤에도 그 등급이 남는다 (WP-2411)', async () => {
    const { handlers, sent, release, setDifficulty } = slowDifficultyPut(SET_HIGH)
    const { user, queryClient } = await renderDetail(100, {}, handlers)
    await user.click(await screen.findByTestId('agent-difficulty-select'))
    await user.click(await screen.findByRole('option', { name: '중' }))
    await user.click(screen.getByTestId('agent-duty-save'))
    await waitFor(() => expect(sent).toHaveLength(1))
    // 저장이 붙든 동안 다른 관리자가 「하」로 바꿨고, 화면이 그 값을 다시 받는다.
    setDifficulty({ ...SET_HIGH, maxDifficulty: 'LOW' })
    await queryClient.invalidateQueries()
    await user.click(screen.getByTestId('agent-difficulty-select'))
    await user.click(await screen.findByRole('option', { name: '하' }))
    release()

    expect(await screen.findByText('에이전트를 변경했습니다')).toBeInTheDocument()
    await waitFor(() => expect(screen.getByTestId('agent-duty-save')).toBeEnabled())
    expect(screen.getByTestId('agent-difficulty-select')).toHaveTextContent('하')
  })

  // WP-2411 자체 리뷰: 저장 중 저장 전 값으로 되돌려 고른 뒤 다른 관리자의 변경을 다시 받아 그 선택이 화면에서 사라졌으면,
  // 저장이 끝나도 되살아나지 않는다 — 되살리면 저장 단추가 켜져 한 번 더 누를 때 남의 변경을 덮어쓴다.
  test('저장 중에 되돌려 고른 등급이 다시 받은 값에 가려졌으면 저장 뒤 되살아나지 않는다 (WP-2411)', async () => {
    const { handlers, sent, release, setDifficulty } = slowDifficultyPut(SET_HIGH)
    const { user, queryClient } = await renderDetail(100, {}, handlers)
    await user.click(await screen.findByTestId('agent-difficulty-select'))
    await user.click(await screen.findByRole('option', { name: '중' }))
    await user.click(screen.getByTestId('agent-duty-save'))
    await waitFor(() => expect(sent).toHaveLength(1))
    await user.click(screen.getByTestId('agent-difficulty-select'))
    await user.click(await screen.findByRole('option', { name: '상' }))
    // 다른 관리자가 「하」로 바꿨고 화면이 다시 받았다 — 되돌려 고른 「상」은 손대지 않은 것과 같아 「하」를 따른다.
    setDifficulty({ ...SET_HIGH, maxDifficulty: 'LOW' })
    await queryClient.invalidateQueries()
    await waitFor(() => expect(screen.getByTestId('agent-difficulty-select')).toHaveTextContent('하'))
    release()

    expect(await screen.findByText('에이전트를 변경했습니다')).toBeInTheDocument()
    await waitFor(() => expect(screen.getByTestId('agent-difficulty-select')).toHaveTextContent('중'))
    expect(screen.getByTestId('agent-duty-save')).toBeDisabled()
  })

  // WP-2411 리뷰 후속: 다시 받은 값이 캐시에 들어온 바로 그 틈(아직 다시 그리기 전)에 저장이 끝나도, 가려진 초안을 되살리지 않는다 —
  // 저장 성공 때 캐시의 지금 저장 값을 읽어 판단한다(렌더 뒤 effect 로 갱신하던 ref 는 이 틈에 옛 값이었다).
  test('다시 받은 값이 그려지기 전에 저장이 끝나도 가려진 등급을 되살리지 않는다 (WP-2411 리뷰 후속)', async () => {
    // 핸들러는 렌더 전에 만들어지므로 렌더가 돌려준 QueryClient 를 담아 둘 자리.
    const ref: { client?: QueryClient } = {}
    // 다른 관리자의 「하」가 캐시에 들어온 바로 뒤 저장 응답이 온다 — 화면이 「하」를 그리기 전에 저장 성공 처리가 돈다.
    const { handlers, sent, release } = slowDifficultyPut(SET_HIGH, () => {
      ref.client?.setQueryData<Record<string, unknown>>(['agents', 'detail', 100], (old) => (old ? { ...old, maxDifficulty: 'LOW' } : old))
    })
    const { user, queryClient } = await renderDetail(100, {}, handlers)
    ref.client = queryClient
    await user.click(await screen.findByTestId('agent-difficulty-select'))
    await user.click(await screen.findByRole('option', { name: '중' }))
    await user.click(screen.getByTestId('agent-duty-save'))
    await waitFor(() => expect(sent).toHaveLength(1))
    // 저장 중 저장 전 값 「상」으로 되돌려 고른다 — 「하」가 들어오면 손대지 않은 것과 같아 가려진다.
    await user.click(screen.getByTestId('agent-difficulty-select'))
    await user.click(await screen.findByRole('option', { name: '상' }))
    release()

    expect(await screen.findByText('에이전트를 변경했습니다')).toBeInTheDocument()
    await waitFor(() => expect(screen.getByTestId('agent-difficulty-select')).toHaveTextContent('중'))
    expect(screen.getByTestId('agent-duty-save')).toBeDisabled()
  })

  // 리뷰 후속(코드 리뷰): 저장 중 다른 까닭의 다시 받기가 이 저장의 결과(보낸 값)를 먼저 가져왔으면, 저장 중 고른 값을 남의 변경에 가려진 것으로 보고 버리지 않는다.
  test('저장 중 다시 받은 값이 이 저장의 결과면 저장 중 고른 등급을 버리지 않는다 (WP-2411 리뷰 후속)', async () => {
    const { handlers, sent, release, setDifficulty } = slowDifficultyPut(SET_HIGH)
    const { user, queryClient } = await renderDetail(100, {}, handlers)
    await user.click(await screen.findByTestId('agent-difficulty-select'))
    await user.click(await screen.findByRole('option', { name: '중' }))
    await user.click(screen.getByTestId('agent-duty-save'))
    await waitFor(() => expect(sent).toHaveLength(1))
    await user.click(screen.getByTestId('agent-difficulty-select'))
    await user.click(await screen.findByRole('option', { name: '상' }))
    // 서버는 이미 「중」을 저장했고, 창 포커스 같은 다시 받기가 응답보다 먼저 그 값을 가져온다.
    setDifficulty({ ...SET_HIGH, maxDifficulty: 'MID' })
    await queryClient.invalidateQueries({ queryKey: ['agents', 'detail', 100] })
    release()

    expect(await screen.findByText('에이전트를 변경했습니다')).toBeInTheDocument()
    await waitFor(() => expect(screen.getByTestId('agent-difficulty-select')).toHaveTextContent('상'))
    expect(screen.getByTestId('agent-duty-save')).toBeEnabled()
  })

  test('저장이 실패하면 고른 등급이 남고 다시 저장할 수 있다 (WP-2411)', async () => {
    const { user } = await renderDetail(100, {}, [
      detailWithDifficulty(SET_HIGH),
      http.put('/api/v1/admin/agents/:id', () => new HttpResponse(null, { status: 500 })),
    ])
    await user.click(await screen.findByTestId('agent-difficulty-select'))
    await user.click(await screen.findByRole('option', { name: '중' }))
    await user.click(screen.getByTestId('agent-duty-save'))
    await waitFor(() => expect(screen.getByTestId('agent-duty-save')).toBeEnabled())
    expect(screen.getByTestId('agent-difficulty-select')).toHaveTextContent('중')
  })

  test('개인 비서 — 고르기가 막힌다', async () => {
    await renderDetail(106, {}, [
      http.get('/api/v1/admin/agents/:id', () => HttpResponse.json({ ...PERSONAL, ...DIFFICULTY_AGENT })),
    ])
    expect(await screen.findByTestId('agent-difficulty-select')).toBeDisabled()
  })
})

// WP-2279 리뷰: 손대지 않은 맡은 일·지시는 다시 받은 상세를 따라가고 보내지 않는다 — 처음 연 값을 붙들면 창 포커스 등으로
// 다시 받은 뒤 「바뀜」이 되어 다른 칸만 고쳐 저장해도 옛 값이 실린다(방안 A 를 버린 까닭).
test('맡은 일과 지시 — 다시 받은 상세의 맡은 일·지시를 손대지 않은 칸이 따라가고, 지시만 고쳐 저장하면 맡은 일은 보내지 않는다 (WP-2279)', async () => {
  const { detail, setDetail } = mutableDetail({ description: '옛 설명', instructions: '옛 지시' })
  const { user, calls, queryClient } = await renderDetail(100, {}, [detail])
  expect(await screen.findByLabelText('맡은 일')).toHaveValue('옛 설명')

  // 다른 관리자가 맡은 일·지시를 바꿨고, 이 화면이 상세를 다시 받았다.
  setDetail({ description: '새 설명', instructions: '새 지시' })
  await queryClient.invalidateQueries()
  await waitFor(() => expect(screen.getByLabelText('맡은 일')).toHaveValue('새 설명'))
  expect(screen.getByLabelText('지시')).toHaveValue('새 지시')
  expect(screen.getByTestId('agent-duty-save')).toBeDisabled()

  const instructions = screen.getByLabelText('지시')
  await user.clear(instructions)
  await user.paste('내 지시')
  await user.click(screen.getByTestId('agent-duty-save'))
  await waitFor(() => expect(calls.puts).toHaveLength(1))
  expect(calls.puts[0]).toEqual({ instructions: '내 지시' })
})

// WP-2279 리뷰: 저장이 도는 동안 더 친 글자는 저장이 끝나도 사라지지 않는다 — 보낸 그대로인 고친 값만 놓는다.
test('맡은 일과 지시 — 저장 중에 맡은 일을 더 고치면 저장이 끝나도 더 친 글자가 남고 다시 저장할 수 있다 (WP-2279)', async () => {
  let release: () => void = () => {}
  const gate = new Promise<void>((resolve) => {
    release = resolve
  })
  const sent: unknown[] = []
  const slowPut = http.put('/api/v1/admin/agents/:id', async ({ request }) => {
    sent.push(await request.json())
    await gate
    return new HttpResponse(null, { status: 204 })
  })
  const { user } = await renderDetail(100, {}, [slowPut])
  const duty = await screen.findByLabelText('맡은 일')
  await user.click(duty)
  await user.paste('설명A')
  await user.click(screen.getByTestId('agent-duty-save'))
  await waitFor(() => expect(sent).toHaveLength(1))
  await user.click(duty)
  await user.paste('B')
  release()

  expect(await screen.findByText('에이전트를 변경했습니다')).toBeInTheDocument()
  expect(sent[0]).toMatchObject({ description: '설명A' })
  await waitFor(() => expect(screen.getByTestId('agent-duty-save')).toBeEnabled())
  expect(screen.getByLabelText('맡은 일')).toHaveValue('설명AB')
})

// WP-2279 리뷰 반려: 고쳤다 원래대로 되돌린 칸은 손대지 않은 칸과 같다 — 그 뒤 다시 받은 새 맡은 일을 따르고 보내지 않는다.
test('맡은 일과 지시 — 맡은 일을 고쳤다 되돌린 뒤 상세를 다시 받으면 새 맡은 일을 보이고, 지시만 저장할 때 맡은 일은 보내지 않는다 (WP-2279)', async () => {
  const { detail, setDetail } = mutableDetail({ description: '옛 설명' })
  const { user, calls, queryClient } = await renderDetail(100, {}, [detail])
  const duty = await screen.findByLabelText('맡은 일')
  expect(duty).toHaveValue('옛 설명')
  await user.click(duty)
  await user.paste('x')
  await user.keyboard('{Backspace}')
  expect(duty).toHaveValue('옛 설명')

  setDetail({ description: '새 설명' })
  await queryClient.invalidateQueries()
  await waitFor(() => expect(screen.getByLabelText('맡은 일')).toHaveValue('새 설명'))

  await user.click(screen.getByLabelText('지시'))
  await user.paste('내 지시')
  await user.click(screen.getByTestId('agent-duty-save'))
  await waitFor(() => expect(calls.puts).toHaveLength(1))
  expect(calls.puts[0]).not.toHaveProperty('description')
})

// WP-2279 리뷰 후속: 저장은 됐는데 상세 다시 받기가 실패해도 화면을 오류로 바꾸지 않고(저장하지 않은 입력을 잃지 않게),
// 고친 글을 놓지 않는다 — 놓으면 칸이 옛 글로 돌아가 저장한 것을 잃은 것처럼 보인다.
test('맡은 일과 지시 — 저장 뒤 상세 다시 받기가 실패해도 화면이 남고 고친 맡은 일이 칸에 남는다 (WP-2279)', async () => {
  let failDetail = false
  let failedReads = 0
  const detail = http.get('/api/v1/admin/agents/:id', ({ params }) => {
    if (!failDetail) return HttpResponse.json(makeAgents().find((a) => a.id === Number(params.id)))
    failedReads += 1
    return HttpResponse.json({ message: '서버 오류' }, { status: 500 })
  })
  const put = http.put('/api/v1/admin/agents/:id', () => {
    failDetail = true
    return new HttpResponse(null, { status: 204 })
  })
  const { user } = await renderDetail(100, {}, [detail, put])
  const duty = await screen.findByLabelText('맡은 일')
  await user.click(duty)
  await user.paste('새 설명')

  // 이름 칸에 저장하지 않은 입력을 두고 맡은 일을 저장한다 — 다시 받기가 실패해도 둘 다 남아야 한다.
  const name = screen.getByTestId('agent-name-input')
  await user.clear(name)
  await user.paste('저장 안 한 이름')
  await user.click(screen.getByTestId('agent-duty-save'))

  expect(await screen.findByText('에이전트를 변경했습니다')).toBeInTheDocument()
  await waitFor(() => expect(failedReads).toBeGreaterThan(0))
  expect(screen.queryByTestId('agent-detail-error')).not.toBeInTheDocument()
  expect(screen.getByLabelText('맡은 일')).toHaveValue('새 설명')
  expect(screen.getByTestId('agent-name-input')).toHaveValue('저장 안 한 이름')
  // 받아 둔 값을 보이는 중이라고 위에 한 줄 알린다(WP-2279 리뷰 후속) — 다시 시도해 받으면 사라지고 입력은 그대로다.
  const stale = await screen.findByTestId('agent-detail-stale')
  expect(stale).toHaveTextContent('최신 내용을 불러오지 못했습니다 — 보이는 값이 낡았을 수 있습니다.')
  failDetail = false
  await user.click(within(stale).getByRole('button', { name: '다시 시도' }))
  await waitFor(() => expect(screen.queryByTestId('agent-detail-stale')).not.toBeInTheDocument())
  expect(screen.getByTestId('agent-name-input')).toHaveValue('저장 안 한 이름')
})

// WP-2279 리뷰 후속: 열어 둔 사이 AI 가 지워져 다시 받기가 404 면, 낡은 값 안내(다시 시도) 대신 찾을 수 없다고 알린다.
test('상세를 연 뒤 AI 가 지워져 다시 받기가 404 면 찾을 수 없음 안내를 보인다 (WP-2279)', async () => {
  let gone = false
  const detail = http.get('/api/v1/admin/agents/:id', ({ params }) =>
    gone
      ? HttpResponse.json({ message: '찾을 수 없습니다' }, { status: 404 })
      : HttpResponse.json(makeAgents().find((a) => a.id === Number(params.id))),
  )
  const { queryClient } = await renderDetail(100, {}, [detail])
  await screen.findByLabelText('맡은 일')
  gone = true
  await queryClient.invalidateQueries()
  expect(await screen.findByTestId('agent-detail-notfound')).toBeInTheDocument()
  expect(screen.queryByTestId('agent-detail-stale')).not.toBeInTheDocument()
})

// WP-2279 리뷰 후속: 보내지 않은 칸(앞뒤 공백만 더해 바뀐 게 없는 칸)은 저장이 끝나도 친 글자를 지우지 않는다.
test('맡은 일과 지시 — 공백만 더한 맡은 일은 보내지 않고, 지시를 저장한 뒤에도 친 공백이 칸에 남는다 (WP-2279)', async () => {
  const { user, calls } = await renderDetail(100)
  const duty = await screen.findByLabelText('맡은 일')
  await user.click(duty)
  await user.paste('  ')
  await user.click(screen.getByLabelText('지시'))
  await user.paste('내 지시')
  await user.click(screen.getByTestId('agent-duty-save'))

  expect(await screen.findByText('에이전트를 변경했습니다')).toBeInTheDocument()
  expect(calls.puts[0]).not.toHaveProperty('description')
  expect(screen.getByLabelText('맡은 일')).toHaveValue('  ')
})

test('목록 — 이름 옆에 맡을 수 있는 난이도 글자를 보이지 않는다 (WP-2339)', async () => {
  await renderAgents({
    extraAgents: [
      { ...base, id: 110, username: 'dif_set', name: '정한봇', type: 'REGULAR', runtime: 'INTERNAL', runMode: 'SERVER', maxDifficulty: 'HIGH', maxDifficultySource: 'SET', defaultMaxDifficulty: 'LOW', difficultyTool: 'opencode' },
      { ...base, id: 111, username: 'dif_def', name: '기본봇', type: 'REGULAR', runtime: 'INTERNAL', runMode: 'SERVER', maxDifficulty: 'LOW', maxDifficultySource: 'DEFAULT', defaultMaxDifficulty: 'LOW', difficultyTool: 'opencode' },
    ],
  })
  // 행이 그려진 뒤에도 난이도 글자(상·중·하)가 이름 옆에 없어야 한다 — 난이도는 상세에서만 고른다.
  // (행이 그려지기 전에 단언하면 아직 안 그려서 거짓으로 통과하므로 행을 먼저 기다린다.)
  await screen.findByTestId('agent-row-110')
  expect(screen.queryByTestId('agent-difficulty-dif_set')).not.toBeInTheDocument()
  expect(screen.queryByTestId('agent-difficulty-dif_def')).not.toBeInTheDocument()
})

test('기본 → 외부 — PUT 뒤 「연결 방법」이 도움말 외부 도구 연결 절을 열고, 명령의 아이디가 채워지며 복사 단추가 그 명령을 복사한다 (WP-1507)', async () => {
  const { user, calls } = await renderDetail(100)
  expect(await screen.findByTestId('agent-ai-account-group')).toBeInTheDocument()
  expect(screen.queryByTestId('external-connect-card')).not.toBeInTheDocument()

  await user.click(screen.getByTestId('agent-run-mode-EXTERNAL'))
  // 펼침만으로는 저장하지 않는다.
  expect(await screen.findByTestId('agent-run-mode-pending')).toBeInTheDocument()
  expect(calls.runtimes).toEqual([])
  await user.click(screen.getByTestId('agent-run-mode-apply'))
  const confirm = await screen.findByTestId('agent-run-mode-confirm')
  expect(confirm).toHaveTextContent('실행 방식을 외부로 바꿀까요?')
  expect(confirm).toHaveTextContent('Works 는 이 AI의 이슈·멘션에 더는 바로 답하지 않습니다.')
  expect(calls.runtimes).toEqual([])
  await user.click(within(confirm).getByTestId('agent-run-mode-confirm-apply'))

  const card = await screen.findByTestId('external-connect-card')
  expect(calls.runtimes).toEqual([{ runtime: 'EXTERNAL' }])
  expect(await screen.findByText('실행 방식을 변경했습니다')).toBeInTheDocument()
  expect(screen.queryByTestId('agent-ai-account-group')).not.toBeInTheDocument()
  // 연결 순서는 화면 카드가 아니라 매뉴얼 도움말 절이다 — 카드에는 키 발급·표와 그 절을 여는 짧은 단추만.
  expect(within(card).queryByTestId('plugin-install-command')).not.toBeInTheDocument()
  expect(screen.queryByTestId('help-panel-body')).not.toBeInTheDocument()
  await user.click(within(card).getByTestId('external-connect-help-open'))

  const panel = await screen.findByTestId('help-panel-body')
  await within(panel).findByText('외부 연결 본문.')
  expect(within(panel).getByTestId('help-breadcrumb')).toHaveTextContent('외부 도구 연결')
  // 명령의 AI 아이디는 이 에이전트의 아이디로 채워진다 — 날것 자리표시가 새지 않는다.
  const codes = within(panel).getAllByRole('code').map((c) => c.textContent?.trim())
  expect(codes).toContain('/genia-works:as ai-dev')
  expect(codes).toContain('GENIA_WORKS_AS=ai-dev claude')
  expect(panel.textContent).not.toContain('{agent.username}')
  // 「기본 주소가 아닌 서버」 블록(/plugin configure + 서버 주소)은 이 앱의 MCP 주소가 기본이 아닐 때만 보이고, 주소는 앱 값으로 채운다.
  if (needsServerUrlSetting(MCP_ENDPOINT)) {
    expect(codes).toContain('/plugin configure genia-works@genia-works')
    expect(codes).toContain(MCP_ENDPOINT)
  } else {
    expect(panel).not.toHaveTextContent('/plugin configure')
  }
  // 그 블록의 복사 단추는 채워진 명령을 그대로 복사한다.
  const switchBlock = within(panel).getByText('/genia-works:as ai-dev').closest('div')!
  await user.click(within(switchBlock).getByTestId('help-code-copy'))
  await waitFor(async () => expect(await navigator.clipboard.readText()).toBe('/genia-works:as ai-dev'))

  // 키 발급 대화상자 — 외부 도구 연결 절로 이어지고, 로그인 안내만 있고 평문 키가 든 명령은 없다. 옛 「설정 가이드」 안내는 없다.
  await user.click(within(screen.getByTestId('key-issue-form')).getByRole('button', { name: '키 발급' }))
  const keyDialog = await screen.findByTestId('agent-key-issue-dialog')
  expect(keyDialog).toHaveAttribute('data-help', 'agent.run.keys.connect')
  expect(within(keyDialog).getByTestId('agent-key-login-guide')).toHaveTextContent('/genia-works:login')
  expect(within(keyDialog).getByTestId('agent-key-login-guide')).toHaveTextContent('ai-dev')
  // 대화상자가 열린 동안엔 도움말 패널을 열 수 없다 — 키를 먼저 복사하고 닫은 뒤 「접속 키」 아래 「연결 방법」 으로 가라고 안내한다.
  expect(within(keyDialog).getByTestId('agent-key-login-guide')).toHaveTextContent(
    '플러그인을 아직 설치하지 않았으면 키를 먼저 복사한 뒤 창을 닫고 「접속 키」 아래의 「연결 방법」 을 누르세요.',
  )
  expect(keyDialog).not.toHaveTextContent('도움말에 있어요')
  expect(keyDialog).not.toHaveTextContent('설정 가이드')
  expect(keyDialog).not.toHaveTextContent('GENIA_WORKS_TOKEN=ak_')
  expect(within(keyDialog).getByRole('button', { name: '키 복사' })).toBeInTheDocument()
})

test('실행 방식 변경이 409 면 서버 사유를 보이고 외부 카드로 바뀌지 않는다', async () => {
  const { user } = await renderDetail(100, { runtimeConflict: '공통 비서로 지정된 AI는 외부로 바꿀 수 없습니다' })
  await user.click(await screen.findByTestId('agent-run-mode-EXTERNAL'))
  await user.click(screen.getByTestId('agent-run-mode-apply'))
  await user.click(within(await screen.findByTestId('agent-run-mode-confirm')).getByTestId('agent-run-mode-confirm-apply'))
  expect(await screen.findByText('공통 비서로 지정된 AI는 외부로 바꿀 수 없습니다')).toBeInTheDocument()
  expect(screen.queryByTestId('external-connect-card')).not.toBeInTheDocument()
})

test('공통 비서는 다른 실행 방식 카드가 모두 막히고 「기본」만 선택돼 있으며 해제 먼저라는 사유가 보인다', async () => {
  await renderDetail(103)
  const basic = await screen.findByTestId('agent-run-mode-SERVER')
  expect(basic).toHaveAttribute('aria-checked', 'true')
  expect(screen.getByTestId('agent-run-mode-EXTERNAL')).toBeDisabled()
  expect(screen.getByTestId('agent-run-mode-claude-code')).toBeDisabled()
  expect(screen.getByTestId('agent-run-mode-lock')).toHaveTextContent('공통 비서는 기본 방식만 가능')
  expect(screen.getByTestId('agent-run-mode-lock')).toHaveTextContent('지정을 먼저 풀어야 바꿀 수 있음')
})

// ── WP-1075: 역할 할당·사용 상태가 구성원 화면에서 에이전트 상세로 옮겨 왔다 ──

test('일반 에이전트 상세 — AI 에게 줄 수 없는 역할은 빠지고, 고른 역할을 저장하면 roleIds 로 PUT 한다 (WP-1075·WP-728)', async () => {
  const { user, calls } = await renderDetail(100)
  const access = await waitFor(() => {
    const el = document.querySelector<HTMLElement>('[data-help="agent.roles"]')
    expect(el).not.toBeNull()
    expect(el!.querySelector('#role-1')).not.toBeNull()
    return el!
  })
  expect(within(access).getByText('관리자 역할·관리 권한이 든 역할은 줄 수 없음', { exact: false })).toBeInTheDocument()
  // 보이는 역할: USER·AGENT·VIEWER, 숨는 역할: ADMIN·HR(관리 권한).
  for (const id of [1, 3, 5]) expect(document.getElementById(`role-${id}`)).toBeInTheDocument()
  for (const id of [2, 4]) expect(document.getElementById(`role-${id}`)).not.toBeInTheDocument()

  await user.click(within(access).getByRole('checkbox', { name: /VIEWER/ }))
  await user.click(within(access).getByRole('button', { name: '역할 저장' }))
  await waitFor(() => expect(calls.roleSaves).toEqual([{ roleIds: [3, 5], expectedRoleIds: [3] }]))
  expect(await screen.findByText('역할이 저장되었습니다.')).toBeInTheDocument()
})

test('상태 — 사용 끄기는 확인창을 거쳐 active=false 로 저장되고, 상세에 「사용 중지」·키 발급 막힘 안내가, 목록에 「사용 중지」 배지가 보인다 (WP-1075)', async () => {
  const { user, calls } = await renderDetail(100)
  const toggle = await screen.findByRole('switch', { name: '사용' })
  expect(toggle).toBeChecked()
  const readsBefore = calls.agentListReads

  await user.click(toggle)
  const dialog = await screen.findByRole('alertdialog')
  expect(dialog).toHaveTextContent('사용을 중지할까요?')
  expect(dialog).toHaveTextContent('내부봇이 이 워크스페이스에 접속하거나 일할 수 없게 됩니다.')
  await user.click(within(dialog).getByRole('button', { name: '사용 중지' }))

  await waitFor(() => expect(calls.actives).toEqual([{ active: false, expectedActive: true }]))
  // 상세 머리에 배지, 정지된 AI 에는 새 키를 발급하지 않고(남은 키 폐기는 가능) AI 계정은 보기만.
  await waitFor(() => expect(screen.getByRole('switch', { name: '사용' })).not.toBeChecked())
  expect(await screen.findByTestId('key-issue-blocked')).toHaveTextContent('사용 중지된 AI는 새 키를 발급할 수 없음')
  expect(screen.queryByTestId('key-issue-form')).not.toBeInTheDocument()
  expect(screen.getByTestId('key-revoke-1')).toBeInTheDocument()
  expect(screen.queryByTestId('oauth-token-register')).not.toBeInTheDocument()
  expect(calls.agentListReads).toBeGreaterThanOrEqual(readsBefore)
  // 목록으로 돌아가면 배지가 붙어 있다.
  await user.click(screen.getByRole('button', { name: '목록으로 돌아가기' }))
  expect(await screen.findByTestId('agent-inactive-100')).toHaveTextContent('사용 중지')
})

// WP-2919 — 다른 관리자가 먼저 사용 상태를 바꿨으면 서버가 409 MEMBER_CONFLICT 로 막는다. 서버 문구를 띄우고 상세를 다시 읽어 스위치를 맞춘다.
test('사용 스위치가 MEMBER_CONFLICT 면 서버 문구를 띄우고 에이전트를 다시 읽어 스위치를 최신으로 맞춘다 (WP-2919)', async () => {
  const message = '다른 관리자가 먼저 이 구성원의 활성 상태를 바꿨습니다. 최신 상태를 확인한 뒤 다시 시도해 주세요.'
  const live: AgentResponse = { ...base, id: 107, username: 'race_bot', name: '충돌봇', type: 'REGULAR', runtime: 'INTERNAL', runMode: 'SERVER', isActive: true }
  const { user } = await renderDetail(107, { extraAgents: [live] })
  const toggle = await screen.findByRole('switch', { name: '사용' })
  expect(toggle).toBeChecked()
  // 이 뒤의 읽기는 다른 관리자가 이미 중지한 상태를 돌려준다.
  server.use(
    http.put('/api/v1/users/:id/active', () =>
      HttpResponse.json({ message, errors: { code: 'MEMBER_CONFLICT' } }, { status: 409 }),
    ),
    http.get('/api/v1/admin/agents/107', () => HttpResponse.json({ ...live, isActive: false })),
  )
  await user.click(toggle)
  await user.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: '사용 중지' }))

  expect(await screen.findByText(message)).toBeInTheDocument()
  await waitFor(() => expect(screen.getByRole('switch', { name: '사용' })).not.toBeChecked())
})

test('공통 비서 상세 — 사용 스위치는 막혀 있고 지정 해제가 먼저라는 이유가 보인다 (WP-1075)', async () => {
  const { calls } = await renderDetail(103)
  const toggle = await screen.findByRole('switch', { name: '사용' })
  expect(toggle).toBeChecked()
  expect(toggle).toBeDisabled()
  expect(within(screen.getByTestId('agent-use-toggle')).getByText('공통 비서 지정을 먼저 풀어야 함')).toBeInTheDocument()
  expect(calls.actives).toEqual([])
})

test('사용 중지된 에이전트는 목록에 배지가 보이고, 상세에서 켜면 확인창 없이 active=true 로 저장된다 (WP-1075·WP-705)', async () => {
  const stopped: AgentResponse = { ...base, id: 105, username: 'old_bot', name: '중지봇', type: 'REGULAR', runtime: 'INTERNAL', runMode: 'SERVER', isActive: false }
  const { user, calls } = await renderDetail(105, { extraAgents: [stopped] })
  const toggle = await screen.findByRole('switch', { name: '사용' })
  expect(toggle).not.toBeChecked()
  await user.click(toggle)
  await waitFor(() => expect(calls.actives).toEqual([{ active: true, expectedActive: false }]))
  expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument()
  await waitFor(() => expect(screen.getByRole('switch', { name: '사용' })).toBeChecked())
})

test('개인 비서 상세 — 역할 할당·위험 구역이 없고 사용 스위치는 주인이 관리한다며 막혀 있다 (WP-1075·WP-1163)', async () => {
  await renderDetail(106, { extraAgents: [PERSONAL] })
  const toggle = await screen.findByRole('switch', { name: '사용' })
  expect(toggle).toBeDisabled()
  expect(within(screen.getByTestId('agent-use-toggle')).getByText('주인이 관리')).toBeInTheDocument()
  expect(document.querySelector('[data-help="agent.roles"]')).toBeNull()
  expect(screen.queryByTestId('agent-delete-106')).not.toBeInTheDocument()
  expect(screen.queryByText('역할 할당')).not.toBeInTheDocument()
  expect(screen.queryByText('위험 구역')).not.toBeInTheDocument()
})

// WP-1153: 관리자가 개인 비서에게 키를 받으면 그 신원으로 주인의 개인 작업을 읽을 수 있었다 — 발급 폼 대신 안내만 보이고, 키 목록은 남는다.
test('개인 비서 상세에는 키 발급 폼 대신 안내가 보이고 키 목록은 그대로다 (WP-1153)', async () => {
  await renderDetail(106, { extraAgents: [PERSONAL] })
  const keys = await screen.findByTestId('agent-keys-block')
  expect(within(keys).getByTestId('key-issue-blocked')).toHaveTextContent('개인 비서의 키는 관리자가 발급할 수 없음')
  expect(within(keys).queryByTestId('key-issue-form')).not.toBeInTheDocument()
  expect(within(keys).queryByRole('button', { name: '키 발급' })).not.toBeInTheDocument()
  expect(await within(keys).findByText('발급한 키 없음')).toBeInTheDocument()
})

// WP-1162: 개인 비서의 남은 키는 인증되지 않으니 표에서 「활성」처럼 보이지 않게 「사용 불가」로 적고, 회수 안내를 붙인다.
test('개인 비서의 남은 키는 「사용 불가」로 보이고 폐기 안내가 붙는다 (WP-1162)', async () => {
  const legacy = { ...KEY_1, id: 7, userId: 106, keyPrefix: 'ak_legacy0' }
  await renderDetail(106, { extraAgents: [PERSONAL], personalKeys: [legacy] })
  const keys = await screen.findByTestId('agent-keys-block')
  expect(await within(keys).findByTestId('key-unusable-7')).toHaveTextContent('사용 불가')
  expect(within(keys).getByTestId('key-revoke-7')).toBeInTheDocument()
  expect(within(keys).getByTestId('key-issue-blocked')).toHaveTextContent('폐기해 정리')
})

// WP-1162: 목록을 못 불러와도 안내는 늘 보인다 — 예전에는 남은 키 유무로 안내를 켜고 꺼서 실패 때 숨겨졌다. WP-1281 에서 안내 문구가 늘 같아졌다.
test('개인 비서 키 목록을 불러오지 못해도 폐기 안내가 보인다 (WP-1162)', async () => {
  await renderDetail(106, { extraAgents: [PERSONAL], personalKeys: 'error' })
  const keys = await screen.findByTestId('agent-keys-block')
  expect(within(keys).getByTestId('key-issue-blocked')).toHaveTextContent('폐기해 정리')
})

// 일반 AI 의 회수 안 된 키는 회수 칸이 비어 있고 「사용 불가」가 붙지 않는다.
test('일반 AI 의 키에는 「사용 불가」가 붙지 않는다 (WP-1162)', async () => {
  await renderDetail(100)
  await screen.findByTestId('key-revoke-1')
  expect(screen.queryByTestId('key-unusable-1')).not.toBeInTheDocument()
})

// WP-1253: 만료된 키(Works 자동 발급 키의 수명이 다함)는 회수한 키처럼 쓸 수 없다 — 상태 칸에 「만료됨」, 폐기 버튼 없음.
test('만료된 키는 「만료됨」으로 보이고 폐기 버튼이 없다 (WP-1253)', async () => {
  const expired = { ...KEY_1, id: 8, userId: 106, keyPrefix: 'ak_expired', label: 'Works 자동 발급', createdBy: null, managed: true, expiresAt: '2020-01-01T00:00:00Z' }
  await renderDetail(106, { extraAgents: [PERSONAL], personalKeys: [expired] })
  const keys = await screen.findByTestId('agent-keys-block')
  expect(await within(keys).findByTestId('key-expired-8')).toHaveTextContent('만료됨')
  expect(within(keys).queryByTestId('key-revoke-8')).not.toBeInTheDocument()
  expect(within(keys).queryByTestId('key-unusable-8')).not.toBeInTheDocument()
})

test('없는 에이전트 주소는 찾을 수 없음 안내를 보이고 주소를 고치지 않는다', async () => {
  const api = agentApi()
  const { location } = renderScreen(<Screens />, { path: '/settings/agents/999', handlers: api.handlers })
  expect(await screen.findByTestId('agent-detail-notfound')).toHaveTextContent('에이전트를 찾을 수 없습니다')
  expect(location()).toBe('/settings/agents/999')
})

// ── AI 아바타(WP-1222) ─────────────────────────────────────────────────────────────
// 관리자가 AI 상세의 「기본 정보」에서 아바타를 바꾸고 되돌린다 — 내 아바타와 같은 자르기 창, API 만 /admin/agents/{id}/avatar.
// 아바타 표(GET /users/avatars)는 앱 루트의 AvatarsProvider 가 받으므로 화면을 그것으로 감싼다.

/** 아바타 표 + AI 아바타 쓰기 API — 표는 쓰기 뒤 다시 받으면 바뀐 값을 준다. 쓰기 요청과 multipart 글자 필드를 모은다. */
function agentAvatarApi(initial: AvatarEntry[], listFailsAfterWrite = false) {
  let avatars = [...initial]
  const writes: { method: string; id: number; fields: Record<string, string> }[] = []
  let listReads = 0
  const handlers = [
    http.get('/api/v1/users/avatars', () => {
      listReads += 1
      // listFailsAfterWrite — 저장 뒤 표 다시 받기가 실패하는 경우(저장 자체는 성공).
      if (listFailsAfterWrite && writes.length > 0) return HttpResponse.json({ message: 'boom' }, { status: 500 })
      return HttpResponse.json(avatars)
    }),
    http.put('/api/v1/admin/agents/:id/avatar', async ({ params, request }) => {
      const fields: Record<string, string> = {}
      ;(await request.formData()).forEach((v, k) => {
        fields[k] = typeof v === 'string' ? v : 'FILE'
      })
      const id = Number(params.id)
      writes.push({ method: 'PUT', id, fields })
      avatars = [...avatars.filter((a) => a.userId !== id), { userId: id, avatarUrl: `/api/v1/avatars/${id}/new` }]
      return HttpResponse.json({ avatarUrl: `/api/v1/avatars/${id}/new` })
    }),
    http.delete('/api/v1/admin/agents/:id/avatar', ({ params }) => {
      const id = Number(params.id)
      writes.push({ method: 'DELETE', id, fields: {} })
      avatars = avatars.filter((a) => a.userId !== id)
      return new HttpResponse(null, { status: 204 })
    }),
  ]
  return { handlers, writes, listReads: () => listReads }
}

/** 목록·상세를 아바타 제공자로 감싸 상세로 바로 띄운다. */
async function renderWithAvatars(
  path: string,
  initial: AvatarEntry[],
  opts: Parameters<typeof agentApi>[0] = {},
  listFailsAfterWrite = false,
) {
  const api = agentApi(opts)
  const av = agentAvatarApi(initial, listFailsAfterWrite)
  const view = renderScreen(
    <AvatarsProvider>
      <Screens />
    </AvatarsProvider>,
    // 아바타 표를 앞에 — 뒤의 `/users/:id`(계정 상세)가 `/users/avatars` 를 id 로 잡지 않게.
    { path, handlers: [...av.handlers, ...api.handlers] },
  )
  return { ...view, ...av }
}

/** 파일을 올리고 자르기 창의 이미지 크기를 정해 저장을 누른다. */
async function uploadAvatar(user: ReturnType<typeof renderScreen>['user'], section: HTMLElement, w: number, h: number) {
  await user.upload(within(section).getByLabelText('아바타 이미지 파일'), new File(['png'], 'bot.png', { type: 'image/png' }))
  const img = await screen.findByTestId('avatar-crop-image')
  Object.defineProperty(img, 'naturalWidth', { value: w })
  Object.defineProperty(img, 'naturalHeight', { value: h })
  fireEvent.load(img)
  await user.click(within(screen.getByTestId('avatar-crop-dialog')).getByRole('button', { name: '저장' }))
}

test('AI 아바타 — 목록에 올린 이미지가 보이고, 상세에서 바꾸면 자른 영역과 함께 관리자 API 로 올린 뒤 표를 다시 받는다 (WP-1222)', async () => {
  const { user, writes, listReads } = await renderWithAvatars('/settings/agents', [{ userId: 101, avatarUrl: '/api/v1/avatars/101/h' }])
  await screen.findByTestId('agent-row-100')
  // 이미지가 있는 AI(101)는 목록 칸에 이미지(28px → 64 벌), 없는 AI(100)는 첫 글자.
  await waitFor(() => expect(screen.getByTestId('agent-avatar-101').querySelector('img')).toHaveAttribute('src', '/api/v1/avatars/101/h/64'))
  expect(screen.getByTestId('agent-avatar-100').querySelector('img')).toBeNull()
  expect(screen.getByTestId('agent-avatar-100')).toHaveTextContent('내')

  await user.click(screen.getByTestId('agent-row-100'))
  const section = await screen.findByTestId('agent-avatar')
  expect(within(section).queryByRole('button', { name: '기본으로 되돌리기' })).not.toBeInTheDocument()
  const readsBefore = listReads()
  await uploadAvatar(user, section, 300, 500)

  await waitFor(() => expect(writes).toHaveLength(1))
  // 300×500 의 가운데 정사각 = (0, 100) 에서 300.
  expect(writes[0]).toEqual({ method: 'PUT', id: 100, fields: { file: 'FILE', cropX: '0', cropY: '100', cropSize: '300' } })
  expect(await screen.findByText('아바타를 바꿨습니다.')).toBeInTheDocument()
  // 표를 다시 받아 미리보기가 새 이미지가 된다.
  await waitFor(() => expect(listReads()).toBeGreaterThan(readsBefore))
  // AI 미리보기는 56px(WP-2823) — 2배 규칙으로 128 크기를 받는다.
  await waitFor(() =>
    expect(within(section).getByTestId('agent-avatar-preview').querySelector('img')).toHaveAttribute('src', '/api/v1/avatars/100/new/128'),
  )
  expect(within(section).getByRole('button', { name: '기본으로 되돌리기' })).toBeInTheDocument()
})

test('AI 아바타 — 저장 뒤 표 다시 받기가 실패해도 저장된 것으로 보고 창을 닫는다 (WP-1222)', async () => {
  const { user, writes, listReads } = await renderWithAvatars('/settings/agents/100', [], {}, true)
  const section = await screen.findByTestId('agent-avatar')
  const readsBefore = listReads()
  await uploadAvatar(user, section, 300, 300)
  await waitFor(() => expect(writes).toHaveLength(1))
  expect(await screen.findByText('아바타를 바꿨습니다.')).toBeInTheDocument()
  await waitFor(() => expect(screen.queryByTestId('avatar-crop-dialog')).not.toBeInTheDocument())
  expect(listReads()).toBeGreaterThan(readsBefore)
  expect(screen.queryByText('아바타를 바꾸지 못했습니다.')).not.toBeInTheDocument()
})

test('AI 아바타 되돌리기 — DELETE 후 첫 글자로 돌아간다 (WP-1222)', async () => {
  const { user, writes } = await renderWithAvatars('/settings/agents/101', [{ userId: 101, avatarUrl: '/api/v1/avatars/101/h' }])
  const section = await screen.findByTestId('agent-avatar')
  await user.click(await within(section).findByRole('button', { name: '기본으로 되돌리기' }))
  await waitFor(() => expect(writes).toEqual([{ method: 'DELETE', id: 101, fields: {} }]))
  expect(await screen.findByText('기본 아바타로 되돌렸습니다.')).toBeInTheDocument()
  await waitFor(() => expect(within(section).queryByRole('button', { name: '기본으로 되돌리기' })).not.toBeInTheDocument())
})

test('개인 비서는 주인 전용이라 아바타 바꾸기가 없고 이름·아이디는 보기만 한다 (WP-1222)', async () => {
  await renderWithAvatars('/settings/agents/106', [], { extraAgents: [PERSONAL] })
  const section = await screen.findByTestId('agent-basic-section')
  expect(screen.queryByTestId('agent-avatar')).not.toBeInTheDocument()
  expect(screen.queryByTestId('agent-name-input')).not.toBeInTheDocument()
  expect(section).toHaveTextContent('홍길동의 비서')
  expect(section).toHaveTextContent('__assistant_u7')
})

// WP-2377 코드 리뷰: 저장 뒤 다시 받기를 기다리는 동안 새로 고친 칸은, 받은 뒤 보낸 값과 다르니 지우지 않는다.
test('기본 정보 — 저장 뒤 다시 받는 동안 새로 고친 아이디는 받은 뒤에도 남는다 (WP-2377)', async () => {
  let current = { name: '봇1', username: 'bot-1' }
  let gate: Promise<void> | null = null
  let release: () => void = () => {}
  const detail = http.get('/api/v1/admin/agents/:id', async ({ params }) => {
    if (gate) await gate
    return HttpResponse.json({ ...makeAgents().find((a) => a.id === Number(params.id)), ...current })
  })
  const put = http.put('/api/v1/admin/agents/:id', () => {
    current = { name: '서버 이름', username: 'bot-1' }
    gate = new Promise<void>((resolve) => { release = resolve })
    return HttpResponse.json({})
  })
  const { user, queryClient } = await renderDetail(100, {}, [detail, put])
  const name = await screen.findByTestId('agent-name-input')
  await user.clear(name)
  await user.paste('내 이름')
  await user.click(screen.getByTestId('agent-identity-save'))

  // 다시 받는 중에 아이디를 고친다.
  await waitFor(() => expect(gate).not.toBeNull())
  const username = screen.getByTestId('agent-username-input')
  await user.clear(username)
  await user.paste('bot-x')
  release()
  // 다시 받기가 끝까지 끝난 뒤에 본다 — 막아 둔 GET 이 테스트 정리 뒤에 풀리지 않게(WP-2377 리뷰).
  await settle(queryClient)

  // 보낸 이름은 놓여 서버 값을 따르고, 보내지 않은 아이디 고침은 남는다.
  await waitFor(() => expect(screen.getByTestId('agent-name-input')).toHaveValue('서버 이름'))
  expect(screen.getByTestId('agent-username-input')).toHaveValue('bot-x')
  expect(screen.getByTestId('agent-identity-save')).toBeEnabled()
})

// WP-2377 코드 리뷰: 다시 받은 값이 고친 값과 같아지면 그 뒤의 변경도 따라간다(옛 고친 값으로 덮어쓰지 않게).
test('기본 정보 — 다른 관리자가 고친 값과 같은 이름으로 저장한 뒤 또 바꾸면 입력이 새 이름을 따른다 (WP-2377)', async () => {
  const { detail, setDetail } = mutableDetail({ name: '봇1', username: 'bot-1' })
  const { user, queryClient } = await renderDetail(100, {}, [detail])
  const name = await screen.findByTestId('agent-name-input')
  await user.clear(name)
  await user.paste('X')

  setDetail({ name: 'X', username: 'bot-1' })
  await queryClient.invalidateQueries()
  await waitFor(() => expect(screen.getByTestId('agent-identity-save')).toBeDisabled())

  setDetail({ name: 'Y', username: 'bot-1' })
  await queryClient.invalidateQueries()
  await waitFor(() => expect(screen.getByTestId('agent-name-input')).toHaveValue('Y'))
  expect(screen.getByTestId('agent-identity-save')).toBeDisabled()
})

// WP-2377 리뷰 후속: 렌더 중 놓기 비교는 trim 한 값으로 한다 — 앞뒤 공백만 더한 고친 값이 다시 받은 값과 같아지면 놓아야 한다.
test('기본 정보 — 앞뒤 공백만 더한 이름이 다시 받은 값과 같아지면 놓고, 그 뒤 다른 관리자가 바꾼 이름을 따른다 (WP-2377 리뷰)', async () => {
  const { detail, setDetail } = mutableDetail({ name: '봇1', username: 'bot-1' })
  const { user, queryClient } = await renderDetail(100, {}, [detail])
  const name = await screen.findByTestId('agent-name-input')
  await user.clear(name)
  await user.paste('봇2 ')

  setDetail({ name: '봇2', username: 'bot-1' })
  await queryClient.invalidateQueries()
  await waitFor(() => expect(screen.getByTestId('agent-identity-save')).toBeDisabled())

  setDetail({ name: '봇3', username: 'bot-1' })
  await queryClient.invalidateQueries()
  await waitFor(() => expect(screen.getByTestId('agent-name-input')).toHaveValue('봇3'))
  expect(screen.getByTestId('agent-identity-save')).toBeDisabled()
})

test('기본 정보 — 저장 뒤 상세 다시 받기가 실패하면 고친 이름이 입력에 남고, 다시 받으면 서버 값을 따른다 (WP-2377 리뷰)', async () => {
  const { user, queryClient } = await renderDetail(100)
  const name = await screen.findByTestId('agent-name-input')
  await user.clear(name)
  await user.paste('새이름')
  // PUT 은 성공하지만 그 뒤 상세 GET 은 500 — 다시 받기가 실패한다.
  server.use(
    http.put('/api/v1/admin/agents/:id', () => new HttpResponse(null, { status: 204 })),
    http.get('/api/v1/admin/agents/:id', () => HttpResponse.json({ message: '오류' }, { status: 500 })),
  )
  await user.click(screen.getByTestId('agent-identity-save'))

  // 저장 성공 토스트와 상세 다시 받기 실패(error 상태)가 모두 정해진 뒤에 값을 본다(WP-2377 리뷰).
  await screen.findByText('에이전트를 변경했습니다')
  await waitFor(() => expect(queryClient.getQueryState(['agents', 'detail', 100])?.status).toBe('error'))
  // 저장한 값을 상세 캐시에 먼저 써 두므로 보낸 이름이 남고 저장은 꺼진다 — 위에 낡은 값 안내(WP-2279)가 뜬다.
  expect(screen.getByTestId('agent-name-input')).toHaveValue('새이름')
  expect(screen.getByTestId('agent-identity-save')).toBeDisabled()
  const stale = await screen.findByTestId('agent-detail-stale')

  // 서버가 저장하며 다듬은 값이 다시 시도로 오면 입력이 그 값을 따르고 고친 이름이 남지 않는다(WP-2377 리뷰 후속 4).
  server.use(http.get('/api/v1/admin/agents/:id', ({ params }) =>
    HttpResponse.json({ ...makeAgents().find((a) => a.id === Number(params.id)), name: '서버가 다듬은 이름' }),
  ))
  await user.click(within(stale).getByRole('button', { name: '다시 시도' }))
  await waitFor(() => expect(screen.getByTestId('agent-name-input')).toHaveValue('서버가 다듬은 이름'))
  expect(screen.getByTestId('agent-identity-save')).toBeDisabled()
  expect(screen.queryByTestId('agent-detail-stale')).not.toBeInTheDocument()
  await settle(queryClient)
})

// WP-2377 리뷰 후속 1: 저장이 도는 동안 옛 이름으로 되돌려 치면, 저장이 끝난 뒤 보낸 이름이 되돌린 값을 말없이 대신하지 않는다.
test('기본 정보 — 저장 중에 옛 이름으로 되돌려 치면 저장 뒤에도 되돌린 이름이 남고 다시 저장할 수 있다 (WP-2377 리뷰)', async () => {
  const { detail, setDetail } = mutableDetail({ name: '봇1', username: 'bot-1' })
  let release: () => void = () => {}
  const gate = new Promise<void>((resolve) => { release = resolve })
  const sent: unknown[] = []
  const put = http.put('/api/v1/admin/agents/:id', async ({ request }) => {
    sent.push(await request.json())
    await gate
    setDetail({ name: '새이름', username: 'bot-1' })
    return new HttpResponse(null, { status: 204 })
  })
  const { user, queryClient } = await renderDetail(100, {}, [detail, put])
  const name = await screen.findByTestId('agent-name-input')
  await user.clear(name)
  await user.paste('새이름')
  await user.click(screen.getByTestId('agent-identity-save'))
  await waitFor(() => expect(sent).toHaveLength(1))

  // 저장 요청이 도는 중에 옛 이름으로 되돌린다.
  await user.clear(name)
  await user.paste('봇1')
  release()

  expect(await screen.findByText('에이전트를 변경했습니다')).toBeInTheDocument()
  await settle(queryClient)
  expect(sent[0]).toEqual({ name: '새이름' })
  expect(screen.getByTestId('agent-name-input')).toHaveValue('봇1')
  expect(screen.getByTestId('agent-identity-save')).toBeEnabled()
})

test('맡은 일과 지시 — 저장 뒤 상세 다시 받기가 실패하면 고른 등급이 남는다 (WP-2377 리뷰)', async () => {
  const { user, queryClient } = await renderDetail(100, {}, [mutableDetail(SET_HIGH).detail])
  await user.click(await screen.findByTestId('agent-difficulty-select'))
  await user.click(await screen.findByRole('option', { name: '중' }))
  server.use(
    http.put('/api/v1/admin/agents/:id', () => new HttpResponse(null, { status: 204 })),
    http.get('/api/v1/admin/agents/:id', () => HttpResponse.json({ message: '오류' }, { status: 500 })),
  )
  await user.click(screen.getByTestId('agent-duty-save'))
  await screen.findByText('에이전트를 변경했습니다')
  await waitFor(() => expect(queryClient.getQueryState(['agents', 'detail', 100])?.status).toBe('error'))
  // 저장한 등급을 상세 캐시에 먼저 써 두므로(WP-2279) 다시 받기가 실패해도 옛 등급(상)으로 돌아가지 않는다.
  expect(screen.getByTestId('agent-difficulty-select')).toHaveTextContent('중')
})

// WP-2377 리뷰(회차3): 받아 둔 상세 위에서 다시 받기만 실패하면 섹션은 두고 위에 안내·다시 시도를 띄운다 — 낡은 값 위에서 모르고 저장하지 않게.
test('상세 — 다시 받기가 실패하면 고치던 이름은 두고 낡은 값 안내(WP-2279)가 뜨고, 다시 시도로 받으면 사라진다 (WP-2377 리뷰)', async () => {
  const { user, queryClient } = await renderDetail(100)
  const name = await screen.findByTestId('agent-name-input')
  await user.clear(name)
  await user.paste('고치던 이름')
  expect(screen.queryByTestId('agent-detail-stale')).not.toBeInTheDocument()

  // 다시 받기만 500 — 화면을 지우지 않고 안내를 띄운다.
  server.use(http.get('/api/v1/admin/agents/:id', () => HttpResponse.json({ message: '오류' }, { status: 500 }), { once: true }))
  await queryClient.invalidateQueries({ queryKey: ['agents', 'detail', 100] })
  expect(await screen.findByTestId('agent-detail-stale')).toHaveTextContent('최신 내용을 불러오지 못했습니다 — 보이는 값이 낡았을 수 있습니다.')
  expect(screen.getByTestId('agent-name-input')).toHaveValue('고치던 이름')

  // 다시 시도해 받으면 안내가 사라지고 고치던 값은 그대로다.
  await user.click(screen.getByTestId('agent-detail-stale-retry'))
  await waitFor(() => expect(screen.queryByTestId('agent-detail-stale')).not.toBeInTheDocument())
  expect(screen.getByTestId('agent-name-input')).toHaveValue('고치던 이름')
  await settle(queryClient)
})

// WP-2377 리뷰: 렌더마다 공백 무시 비교로 놓으면 끝 띄어쓰기를 칠 수 없었다 — 키 하나씩 쳐서 공백이 남는지 본다.
test('기본 정보 — 이름 끝에 띄어쓰기를 치면 공백이 입력에 남는다 (WP-2377 리뷰)', async () => {
  const { user } = await renderDetail(100)
  const name = await screen.findByTestId('agent-name-input')
  const saved = (name as HTMLInputElement).value
  await user.click(name)
  await user.keyboard('{End}')
  await user.type(name, ' v2')
  expect(name).toHaveValue(saved + ' v2')
})

test('기본 정보 — 저장이 도는 동안 이름 끝에 친 띄어쓰기는 저장이 끝난 뒤에도 남는다 (WP-2377 자체 리뷰)', async () => {
  let current = { name: '봇1', username: 'bot-1' }
  // PUT 응답을 release 를 부를 때까지 붙잡아 「저장 중」을 만든다.
  let release: () => void = () => {}
  let puts = 0
  const detail = http.get('/api/v1/admin/agents/:id', ({ params }) =>
    HttpResponse.json({ ...makeAgents().find((a) => a.id === Number(params.id)), ...current }),
  )
  const put = http.put('/api/v1/admin/agents/:id', async () => {
    puts += 1
    await new Promise<void>((resolve) => { release = resolve })
    current = { name: '새이름', username: 'bot-1' }
    return HttpResponse.json({})
  })
  const { user } = await renderDetail(100, {}, [detail, put])
  const name = await screen.findByTestId('agent-name-input')
  await user.clear(name)
  await user.paste('새이름')
  await user.click(screen.getByTestId('agent-identity-save'))
  await user.type(name, ' ')
  expect(name).toHaveValue('새이름 ')

  // 저장이 끝나 캐시가 보낸 값(새이름)이 돼도, 그사이 친 끝 띄어쓰기는 지우지 않는다.
  // PUT 핸들러가 돌아 release 가 잡힌 뒤에 푼다(WP-2377 리뷰 후속) — 부하 때 핸들러보다 먼저 부르면 빈 함수라 시간 초과로 흔들린다.
  await waitFor(() => expect(puts).toBe(1))
  release()
  expect(await screen.findByText('에이전트를 변경했습니다')).toBeInTheDocument()
  await waitFor(() => expect(screen.getByTestId('agent-identity-save')).toBeDisabled())
  expect(screen.getByTestId('agent-name-input')).toHaveValue('새이름 ')
  await user.type(screen.getByTestId('agent-name-input'), 'v2')
  expect(screen.getByTestId('agent-name-input')).toHaveValue('새이름 v2')
})

test('에이전트 이름이 상세 링크이고 행에는 tabindex·aria-label 이 없다 (WP-2529)', async () => {
  // 키보드·스크린 리더 진입점은 이름 링크 — 행은 포커스 대상이 아니다(RoleListPage 와 같은 방식)
  await renderAgents()
  const row = screen.getByTestId('agent-row-100')
  const link = within(row).getByRole('link')
  expect(link).toHaveAttribute('href', '/settings/agents/100')
  expect(link).toHaveClass('focus-visible:outline-none', 'focus-visible:ring-2', 'focus-visible:ring-ring')
  expect(row).not.toHaveAttribute('tabindex')
  expect(row).not.toHaveAttribute('aria-label')
})

test('에이전트 이름 링크를 ctrl 클릭하면 행 클릭으로 이동하지 않는다 (WP-2529)', async () => {
  // ctrl 클릭은 브라우저가 새 탭으로 여는 동작 — 행 onClick 이 끼어들어 현재 탭이 이동하면 안 된다
  const api = agentApi()
  const { user, location } = renderScreen(<Screens />, { path: '/settings/agents', handlers: api.handlers })
  const link = within(await screen.findByTestId('agent-row-100')).getByRole('link')
  await user.keyboard('{Control>}')
  await user.click(link)
  await user.keyboard('{/Control}')
  expect(location()).toBe('/settings/agents')
})

test('에이전트 이름 링크 클릭은 한 번만 이동한다 (WP-2529)', async () => {
  const api = agentApi()
  const { user, location } = renderScreen(<Screens />, { path: '/settings/agents', handlers: api.handlers })
  const link = within(await screen.findByTestId('agent-row-100')).getByRole('link')
  const before = window.history.length
  await user.click(link)
  await waitFor(() => expect(location()).toBe('/settings/agents/100'))
  // 링크 클릭이 행 onClick 과 겹쳐 두 번 이동하지 않는다
  expect(window.history.length - before).toBe(1)
})

// WP-2866 — 키 표의 마지막 동작 열 머리는 보이지 않는 「작업」 이름을 가진다(스크린 리더가 그 열의 뜻을 읽는다).
test('키 표의 마지막 동작 열 머리는 「작업」으로 읽힌다 (WP-2866)', async () => {
  await renderDetail(106, { extraAgents: [PERSONAL] })
  const keys = await screen.findByTestId('agent-keys-block')
  expect(within(keys).getByRole('columnheader', { name: '작업' })).toBeInTheDocument()
})

test('탭을 한 번 누르면 방문 기록이 하나만 쌓여 뒤로 가기 한 번에 앞 탭으로 돌아온다(WP-3433)', async () => {
  const api = agentApi()
  const { location } = renderScreen(<Screens />, { path: '/settings/agents', handlers: api.handlers })
  await screen.findByTestId('agent-row-100')
  const start = currentHistoryIdx()!
  pressTab(screen.getByRole('tab', { name: /계정/ }))
  await waitFor(() => expect(location()).toBe('/settings/agents/accounts'))
  expect(currentHistoryIdx()).toBe(start + 1)

  await goBack()
  await waitFor(() => expect(location()).toBe('/settings/agents'))
  expect(screen.getByRole('tab', { name: /목록/ })).toHaveAttribute('aria-selected', 'true')
})
