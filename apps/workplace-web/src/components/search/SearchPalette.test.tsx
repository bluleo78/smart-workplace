// 통합 검색 팔레트(WP-1353) 화면 테스트 — 트리거·탭·「전체」 묶음·키보드·최근 검색·AI 요청·빈/실패 상태.
// 앱별 API 는 MSW 로 모킹한다(앱을 가리지 않고 같은 기본 핸들러에서 시작해 필요한 것만 덮어쓴다).
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react'
import { http, HttpResponse } from 'msw'
import { afterEach, beforeEach, expect, onTestFinished, test, vi } from 'vitest'

import { ChatSessionContext } from '@/hooks/chat-session-context'
import { LIST_PAUSED_LABEL, NEXT_PAGE_PAUSED_LABEL } from '@/hooks/useNextPageRequest'
import { hasLiveStateMark } from '@/lib/historyParam'
import { settleHistory } from '@/test/history'
import { controlIntersection } from '@/test/kits/layout'
import { gate } from '@/test/loadErrorRetry'
import { settleAbsence } from '@/test/nextFrames'
import { controlOnline, pausedAnnounced, reachEnd } from '@/test/offline'
import { renderScreen } from '@/test/renderScreen'
import { testAuthValue } from '@/test/renderWithProviders'

import { loadRecent, pushRecent } from './recentSearches'
import { SEARCH_TABS } from './searchApps'
import { SearchPaletteHost } from './SearchPaletteHost'
import { closeSearchPalette, openSearchPalette, SEARCH_PALETTE_HISTORY_KEY, searchPaletteSession } from './searchPaletteStore'
import { SearchTrigger } from './SearchTrigger'

// AI 표면은 공급자 없이 훅 결과만 바꿔 끼운다(실제 Provider 는 앱 셸 전체에 의존).
const ai = vi.hoisted(() => ({
  value: null as null | Record<string, unknown>,
}))
vi.mock('@/components/ai/AIAssistantContext', () => ({
  useOptionalAssistant: () => ai.value,
}))

const API = '/api/v1'

/** 모든 앱이 빈 결과를 주는 기본 핸들러 — 처리 안 된 요청은 테스트를 깨므로 「전체」 탭도 이것으로 안전하다. */
function emptyApis() {
  return [
    http.get(`${API}/wiki/search`, () => HttpResponse.json([])),
    http.get(`${API}/search/drive`, () => HttpResponse.json({ items: [], hasMore: false })),
    http.get(`${API}/search/ai-conversations`, () => HttpResponse.json({ items: [], hasMore: false })),
    http.get(`${API}/search/messages`, () => HttpResponse.json({ items: [], hasMore: false })),
    http.get(`${API}/me/issues`, () => HttpResponse.json({ items: [], nextCursor: null, hasMore: false })),
    http.get(`${API}/projects`, () =>
      HttpResponse.json({
        content: [],
        page: 0,
        size: 100,
        totalElements: 0,
        totalPages: 1,
      }),
    ),
    http.get(`${API}/contacts`, () => HttpResponse.json({ items: [], nextCursor: null, hasMore: false })),
    http.get(`${API}/search/mail`, () => HttpResponse.json({ items: [], hasMore: false })),
    http.get(`${API}/search/board-posts`, () => HttpResponse.json({ items: [], hasMore: false })),
    http.get(`${API}/messaging/channels/discover`, () => HttpResponse.json([])),
    http.get(`${API}/messaging/channels`, () => HttpResponse.json([])),
    http.get(`${API}/messaging/dms`, () => HttpResponse.json([])),
    http.get(`${API}/calendar/events/search`, () => HttpResponse.json({ items: [], nextCursor: null, truncated: false })),
    http.get(`${API}/auth/me`, () => HttpResponse.json({ id: 1, name: '나' })),
  ]
}

const wikiRow = (id: number, title = `배포 문서 ${id}`, ancestorTitles?: string[]) => ({
  id,
  // WP-3385: 상위 노트 제목(루트 → 부모). 주지 않으면 JSON 에서 빠져 옛 서버 응답과 같다.
  ancestorTitles,
  spaceId: 3,
  spaceName: '개발',
  title,
  snippet: `…${title}…`,
  updatedAt: '2026-01-01T00:00:00Z',
})

const wikiHandler = (rows: ReturnType<typeof wikiRow>[]) => http.get(`${API}/wiki/search`, () => HttpResponse.json(rows))

const issueHandler = () =>
  http.get(`${API}/me/issues`, () =>
    HttpResponse.json({
      items: [
        {
          id: 1,
          projectKey: 'WP',
          number: 1,
          title: '배포 이슈',
          status: 'OPEN',
          statusName: '열림',
          statusColor: '#000',
        },
      ],
      nextCursor: null,
      hasMore: false,
    }),
  )

afterEach(() => vi.unstubAllGlobals())

beforeEach(() => {
  ai.value = null
  localStorage.clear()
})

async function openPalette(user: ReturnType<typeof renderScreen>['user']) {
  await user.click(screen.getByTestId('global-search-toggle'))
  return screen.findByTestId('global-search-input')
}

test('트리거를 누르면 가운데 팔레트가 열리고 노트 경로에서는 노트 탭이 골라진다', async () => {
  const { user } = renderScreen(<SearchTrigger />, {
    path: '/wiki/spaces/3',
    handlers: emptyApis(),
  })
  const toggle = screen.getByTestId('global-search-toggle')
  expect(toggle).toHaveAttribute('aria-label', '검색 (/)')
  const input = await openPalette(user)
  expect(screen.getByTestId('global-search')).toBeInTheDocument()
  expect(input).toHaveAttribute('placeholder', '모든 앱에서 찾기')
  expect(input).toHaveFocus()
  expect(screen.getByTestId('global-search-tab-wiki')).toHaveAttribute('aria-selected', 'true')
  expect(screen.getByTestId('global-search-tab-all')).toHaveAttribute('aria-selected', 'false')
})

// WP-1356: 다른 화면(드라이브 「드라이브 전체에서 찾기」)이 검색어·탭을 정해 연다 — 입력에 그 검색어가 들어가 바로 찾고, 그 앱 탭이 골라진다.
test('openSearchPalette 로 열면 그 검색어가 입력되고 고른 앱 탭에서 바로 찾는다', async () => {
  const seen: string[] = []
  renderScreen(<SearchTrigger />, {
    path: '/',
    handlers: [
      http.get(`${API}/search/drive`, ({ request }) => {
        seen.push(new URL(request.url).searchParams.get('q') ?? '')
        return HttpResponse.json({
          items: [{ kind: 'FILE', id: 7, spaceId: 2, spaceName: '팀', folderId: null, name: '보고서.docx', mimeType: null, folderPath: '', snippet: '…올해 배포 계획…' }],
          hasMore: false,
        })
      }),
      ...emptyApis(),
    ],
  })
  expect(screen.queryByTestId('global-search')).toBeNull()
  act(() => openSearchPalette({ q: '배포', app: 'drive' }))
  const input = await screen.findByTestId('global-search-input')
  expect(input).toHaveValue('배포')
  // 홈(지금 앱 없음)이라 평소엔 「전체」지만, 바깥이 정한 드라이브 탭에서 시작한다.
  expect(screen.getByTestId('global-search-tab-drive')).toHaveAttribute('aria-selected', 'true')
  const row = await screen.findByRole('option', { name: /보고서\.docx/ })
  // 본문만 맞은 파일은 둘째 줄에 「본문: 발췌」.
  expect(row).toHaveTextContent('본문: …올해 배포 계획…')
  expect(seen).toContain('배포')

  // Esc 로 닫으면 스토어도 닫힌다 — 다음에 열 때 옛 검색어가 남지 않는다.
  fireEvent.keyDown(input, { key: 'Escape' })
  await waitFor(() => expect(screen.queryByTestId('global-search')).toBeNull())
  expect(searchPaletteSession()).toBeNull()
})

// WP-1356: 모바일 셸에는 🔍 트리거가 없어 호스트가 팔레트만 그린다 — 바깥에서 열면 뜨고, 「/」 단축키는 걸지 않는다.
test('트리거 없는 호스트는 openSearchPalette 로만 열리고 「/」 로는 열리지 않는다', async () => {
  renderScreen(<SearchPaletteHost />, { path: '/drive/spaces/1', handlers: [http.get(`${API}/search/drive`, () => HttpResponse.json({ items: [], hasMore: false })), ...emptyApis()] })
  fireEvent.keyDown(document.body, { key: '/' })
  expect(screen.queryByTestId('global-search')).toBeNull()
  act(() => openSearchPalette({ q: '회의록', app: 'drive' }))
  expect(await screen.findByTestId('global-search-input')).toHaveValue('회의록')
  expect(screen.getByTestId('global-search-tab-drive')).toHaveAttribute('aria-selected', 'true')
  act(() => closeSearchPalette())
  await waitFor(() => expect(screen.queryByTestId('global-search')).toBeNull())
})

test('홈에서는 전체 탭 — 묶음이 정해진 순서로, 묶음당 3건이고 「노트에서 더 보기」가 노트 탭으로 간다', async () => {
  const { user } = renderScreen(<SearchTrigger />, {
    path: '/',
    handlers: [wikiHandler([1, 2, 3, 4, 5].map((i) => wikiRow(i))), issueHandler(), ...emptyApis()],
  })
  const input = await openPalette(user)
  expect(screen.getByTestId('global-search-tab-all')).toHaveAttribute('aria-selected', 'true')
  fireEvent.change(input, { target: { value: '배포' } })

  const wikiGroup = await screen.findByTestId('global-search-group-wiki')
  const issueGroup = await screen.findByTestId('global-search-group-issues')
  // 작업 묶음이 노트 묶음보다 앞(탭 순서).
  expect(issueGroup.compareDocumentPosition(wikiGroup) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
  // 묶음 틀은 결과 도착 전(로딩 skeleton)에도 생기므로, 결과(option)가 나타날 때까지 기다린 뒤 센다(WP-1491).
  expect(await within(wikiGroup).findAllByRole('option')).toHaveLength(3)
  // 0건 앱(메일 등)의 묶음은 숨는다.
  expect(screen.queryByTestId('global-search-group-mail')).toBeNull()

  await user.click(screen.getByTestId('global-search-more-wiki'))
  expect(screen.getByTestId('global-search-tab-wiki')).toHaveAttribute('aria-selected', 'true')
})

test('한 앱이 500 이면 그 묶음만 「불러오지 못했습니다」이고 다른 묶음은 보이며 다시 시도하면 복구된다', async () => {
  let fail = true
  const { user } = renderScreen(<SearchTrigger />, {
    path: '/',
    handlers: [
      issueHandler(),
      http.get(`${API}/wiki/search`, () => (fail ? new HttpResponse(null, { status: 500 }) : HttpResponse.json([wikiRow(1)]))),
      ...emptyApis(),
    ],
  })
  const input = await openPalette(user)
  fireEvent.change(input, { target: { value: '배포' } })

  const retry = await screen.findByTestId('global-search-retry-wiki')
  expect(retry).toHaveTextContent('불러오지 못했습니다')
  expect(await screen.findByTestId('global-search-hit-issues:issue:1')).toBeInTheDocument()

  fail = false
  await user.click(within(retry).getByRole('button', { name: '다시 시도' }))
  expect(await screen.findByTestId('global-search-hit-wiki:1')).toBeInTheDocument()
  expect(screen.queryByTestId('global-search-retry-wiki')).toBeNull()
})

test('↓↓ 뒤 Enter 는 두 번째 결과로 이동하고 팔레트가 닫힌다', async () => {
  const { user, location } = renderScreen(<SearchTrigger />, {
    path: '/wiki/spaces/3',
    handlers: [wikiHandler([wikiRow(7), wikiRow(8), wikiRow(9)]), ...emptyApis()],
  })
  const input = await openPalette(user)
  fireEvent.change(input, { target: { value: '배포' } })
  await screen.findByTestId('global-search-hit-wiki:8')
  // 노트 탭은 입력이 settle 된 뒤에야 Enter 가 먹는다 — 결과가 보이면 settle 된 것.
  await waitFor(() => expect(screen.getByTestId('global-search-hit-wiki:7')).toBeInTheDocument())
  fireEvent.keyDown(input, { key: 'ArrowDown' })
  fireEvent.keyDown(input, { key: 'ArrowDown' })
  expect(screen.getByTestId('global-search-hit-wiki:8')).toHaveAttribute('aria-selected', 'true')
  fireEvent.keyDown(input, { key: 'Enter' })
  await waitFor(() => expect(location()).toBe('/wiki/spaces/3/pages/8'))
  expect(screen.queryByTestId('global-search')).toBeNull()
})

test('AI 대화 결과를 고르면 지금 경로를 유지한 채 aiChat 파라미터만 붙는다', async () => {
  const id = '11111111-1111-4111-8111-111111111111'
  const { user, location } = renderScreen(<SearchTrigger />, {
    path: '/wiki/spaces/3?x=1',
    handlers: [
      http.get(`${API}/search/ai-conversations`, () =>
        HttpResponse.json({
          items: [{ sessionId: id, title: '배포 대화', lastMessageAt: '2026-01-01T00:00:00Z', role: 'ASSISTANT', excerpt: '배포는 이렇게' }],
          hasMore: false,
        }),
      ),
      ...emptyApis(),
    ],
  })
  const input = await openPalette(user)
  await user.click(screen.getByTestId('global-search-tab-ai'))
  fireEvent.change(input, { target: { value: '배포' } })
  const hit = await screen.findByTestId(`global-search-hit-ai:${id}`)
  expect(hit).toHaveTextContent('답 · 배포는 이렇게')
  fireEvent.keyDown(input, { key: 'Enter' })
  await waitFor(() => expect(location()).toBe(`/wiki/spaces/3?x=1&aiChat=${id}`))
  expect(screen.queryByTestId('global-search')).toBeNull()
})

test('⌘+Enter 는 새 탭으로 열고 팔레트는 유지한다', async () => {
  const open = vi.spyOn(window, 'open').mockReturnValue(null)
  const { user, location } = renderScreen(<SearchTrigger />, {
    path: '/wiki',
    handlers: [wikiHandler([wikiRow(7)]), ...emptyApis()],
  })
  const input = await openPalette(user)
  fireEvent.change(input, { target: { value: '배포' } })
  await screen.findByTestId('global-search-hit-wiki:7')
  fireEvent.keyDown(input, { key: 'Enter', metaKey: true })
  expect(open).toHaveBeenCalledWith('/wiki/spaces/3/pages/7', '_blank', 'noopener')
  expect(screen.getByTestId('global-search')).toBeInTheDocument()
  expect(location()).toBe('/wiki')
  open.mockRestore()
})

test('Tab 은 다음 탭으로, Shift+Tab 은 이전 탭으로 옮기고 입력 포커스를 유지한다', async () => {
  const { user } = renderScreen(<SearchTrigger />, {
    path: '/',
    handlers: emptyApis(),
  })
  const input = await openPalette(user)
  fireEvent.keyDown(input, { key: 'Tab' })
  expect(screen.getByTestId('global-search-tab-ai')).toHaveAttribute('aria-selected', 'true')
  fireEvent.keyDown(input, { key: 'Tab', shiftKey: true })
  expect(screen.getByTestId('global-search-tab-all')).toHaveAttribute('aria-selected', 'true')
  expect(input).toHaveFocus()
})

test('검색어가 있어 AI 요청 버튼이 보여도 Shift+Tab 은 입력 포커스를 유지한다', async () => {
  // WP-1791: ask-ai 버튼(AI·채팅 컨텍스트가 있어야 보임)이 마지막 tabbable 일 때만 FocusScope 가
  // Shift+Tab 에 초점을 그 버튼으로 옮긴다 — 버튼 없는 위 테스트로는 잡히지 않는다.
  ai.value = { mode: 'closed', open: vi.fn(), dismiss: vi.fn() }
  const { user } = renderScreen(
    <ChatSessionContext.Provider
      value={{ newSession: vi.fn(), submitQuery: vi.fn().mockResolvedValue(true) } as never}
    >
      <SearchTrigger />
    </ChatSessionContext.Provider>,
    { path: '/wiki', handlers: [wikiHandler([wikiRow(7)]), ...emptyApis()] },
  )
  const input = await openPalette(user)
  fireEvent.change(input, { target: { value: '배포' } })
  await screen.findByTestId('global-search-hit-wiki:7')
  await screen.findByTestId('global-search-ask-ai')
  expect(input).toHaveFocus()
  // SEARCH_TABS 순서에서 wiki 바로 앞 탭 — 순서가 바뀌어도 이 테스트가 깨지지 않게 계산한다.
  const n = SEARCH_TABS.length
  const prev = SEARCH_TABS[(SEARCH_TABS.findIndex((t) => t.id === 'wiki') - 1 + n) % n].id
  await user.keyboard('{Shift>}{Tab}{/Shift}')
  expect(input).toHaveFocus()
  expect(screen.getByTestId(`global-search-tab-${prev}`)).toHaveAttribute('aria-selected', 'true')
  await user.keyboard('{Tab}')
  expect(input).toHaveFocus()
  expect(screen.getByTestId('global-search-tab-wiki')).toHaveAttribute('aria-selected', 'true')
  // 한글 조합 중(「배포」 마지막 글자 조합 중) Shift+Tab — 탭은 그대로, 초점도 입력에 남는다(WP-1791 리뷰 후속).
  expect(fireEvent.keyDown(input, { key: 'Tab', shiftKey: true, isComposing: true })).toBe(false)
  expect(input).toHaveFocus()
  expect(screen.getByTestId('global-search-tab-wiki')).toHaveAttribute('aria-selected', 'true')
  // Windows 한글 IME 는 조합 중 키를 key='Process'·keyCode 229 로 보낸다 — 물리 키(code)로 Tab 을 알아 기본 동작을 막는다.
  expect(fireEvent.keyDown(input, { key: 'Process', code: 'Tab', keyCode: 229, shiftKey: true })).toBe(false)
  expect(input).toHaveFocus()
  // Ctrl+Tab 은 창·브라우저 몫이라 검색 탭을 바꾸지 않는다.
  await user.keyboard('{Control>}{Tab}{/Control}')
  expect(screen.getByTestId('global-search-tab-wiki')).toHaveAttribute('aria-selected', 'true')
})

test('한글 조합 중 Enter·Tab 은 무시한다', async () => {
  const { user, location } = renderScreen(<SearchTrigger />, {
    path: '/wiki',
    handlers: [wikiHandler([wikiRow(7)]), ...emptyApis()],
  })
  const input = await openPalette(user)
  fireEvent.change(input, { target: { value: '배포' } })
  await screen.findByTestId('global-search-hit-wiki:7')
  fireEvent.keyDown(input, { key: 'Enter', isComposing: true })
  fireEvent.keyDown(input, { key: 'Tab', isComposing: true })
  expect(location()).toBe('/wiki')
  expect(screen.getByTestId('global-search-tab-wiki')).toHaveAttribute('aria-selected', 'true')
})

test('「/」 로 열리지만 다른 입력칸 안의 「/」 는 열지 않는다', async () => {
  renderScreen(
    <>
      <SearchTrigger />
      <input data-testid="other" />
    </>,
    { handlers: emptyApis() },
  )
  fireEvent.keyDown(screen.getByTestId('other'), { key: '/' })
  expect(screen.queryByTestId('global-search')).toBeNull()
  fireEvent.keyDown(document.body, { key: '/' })
  expect(await screen.findByTestId('global-search')).toBeInTheDocument()
})

test('최근 검색을 누르면 입력에 들어가고 바로 조회된다', async () => {
  pushRecent('배포')
  const { user } = renderScreen(<SearchTrigger />, {
    path: '/wiki',
    handlers: [wikiHandler([wikiRow(7)]), ...emptyApis()],
  })
  const input = await openPalette(user)
  expect(screen.getByText('최근 검색')).toBeInTheDocument()
  await user.click(screen.getByTestId('global-search-recent-0'))
  expect(input).toHaveValue('배포')
  expect(await screen.findByTestId('global-search-hit-wiki:7')).toBeInTheDocument()
})

test('「AI에게 검색 요청하기」는 팔레트를 닫고 새 대화로 검색 문구를 보낸다', async () => {
  const open = vi.fn()
  ai.value = { mode: 'closed', open, dismiss: vi.fn() }
  const newSession = vi.fn()
  const submitQuery = vi.fn().mockResolvedValue(true)
  const { user } = renderScreen(
    <ChatSessionContext.Provider value={{ newSession, submitQuery } as never}>
      <SearchTrigger />
    </ChatSessionContext.Provider>,
    { path: '/wiki', handlers: [wikiHandler([wikiRow(7)]), ...emptyApis()] },
  )
  const input = await openPalette(user)
  // 검색어가 없으면 줄이 없다.
  expect(screen.queryByTestId('global-search-ask-ai')).toBeNull()
  fireEvent.change(input, { target: { value: '배포' } })
  await user.click(await screen.findByTestId('global-search-ask-ai'))
  expect(open).toHaveBeenCalledWith('side')
  expect(newSession).toHaveBeenCalled()
  expect(submitQuery).toHaveBeenCalledWith('「배포」 검색해 줘')
  expect(screen.queryByTestId('global-search')).toBeNull()
})

const NO_AI_AUTH = { user: { ...testAuthValue.user!, aiAvailable: false } }

test('AI 를 쓸 수 없는 사용자에게는 「AI에게 검색 요청하기」 줄을 숨긴다(WP-1894)', async () => {
  ai.value = { mode: 'closed', open: vi.fn(), dismiss: vi.fn() }
  const { user } = renderScreen(
    <ChatSessionContext.Provider value={{ newSession: vi.fn(), submitQuery: vi.fn() } as never}>
      <SearchTrigger />
    </ChatSessionContext.Provider>,
    { path: '/wiki', handlers: [wikiHandler([wikiRow(7)]), ...emptyApis()], auth: NO_AI_AUTH },
  )
  const input = await openPalette(user)
  fireEvent.change(input, { target: { value: '배포' } })
  await screen.findByTestId('global-search-hit-wiki:7')
  expect(screen.queryByTestId('global-search-ask-ai')).toBeNull()
})

test('AI 를 쓸 수 없는 사용자는 Shift+Enter 로도 AI 에게 요청하지 않는다(WP-1894)', async () => {
  const open = vi.fn()
  ai.value = { mode: 'closed', open, dismiss: vi.fn() }
  const submitQuery = vi.fn().mockResolvedValue(true)
  const { user } = renderScreen(
    <ChatSessionContext.Provider value={{ newSession: vi.fn(), submitQuery } as never}>
      <SearchTrigger />
    </ChatSessionContext.Provider>,
    { path: '/wiki', handlers: [wikiHandler([wikiRow(7)]), ...emptyApis()], auth: NO_AI_AUTH },
  )
  const input = await openPalette(user)
  fireEvent.change(input, { target: { value: '배포' } })
  fireEvent.keyDown(input, { key: 'Enter', shiftKey: true })
  expect(submitQuery).not.toHaveBeenCalled()
  expect(open).not.toHaveBeenCalled()
  expect(screen.getByTestId('global-search')).toBeInTheDocument()
})

test('AI 공급자가 없으면 「AI에게 검색 요청하기」 줄을 숨긴다', async () => {
  const { user } = renderScreen(<SearchTrigger />, {
    path: '/wiki',
    handlers: [wikiHandler([wikiRow(7)]), ...emptyApis()],
  })
  const input = await openPalette(user)
  fireEvent.change(input, { target: { value: '배포' } })
  await screen.findByTestId('global-search-hit-wiki:7')
  expect(screen.queryByTestId('global-search-ask-ai')).toBeNull()
})

test('결과가 없으면 빈 문구와 「모든 앱에서 찾기 → 전체」가 보이고 누르면 전체 탭으로 간다', async () => {
  const { user } = renderScreen(<SearchTrigger />, {
    path: '/wiki',
    handlers: emptyApis(),
  })
  const input = await openPalette(user)
  fireEvent.change(input, { target: { value: '없는말' } })
  expect(await screen.findByTestId('global-search-empty')).toHaveTextContent('노트에 「없는말」과 맞는 것이 없습니다')
  await user.click(screen.getByTestId('global-search-go-all'))
  expect(screen.getByTestId('global-search-tab-all')).toHaveAttribute('aria-selected', 'true')
})

test('현재 앱 탭 목록 끝에는 「다른 앱에서도 찾기 → 전체」가 있다', async () => {
  const { user } = renderScreen(<SearchTrigger />, {
    path: '/wiki',
    handlers: [wikiHandler([wikiRow(7)]), ...emptyApis()],
  })
  const input = await openPalette(user)
  fireEvent.change(input, { target: { value: '배포' } })
  await screen.findByTestId('global-search-hit-wiki:7')
  await user.click(screen.getByTestId('global-search-go-all'))
  expect(screen.getByTestId('global-search-tab-all')).toHaveAttribute('aria-selected', 'true')
})

// WP-3385: 같은 공간의 같은 제목 노트를 상위 노트 경로로 구분한다.
test('노트 결과는 상위 노트까지 경로로 보이고 같은 제목을 구분한다', async () => {
  const { user } = renderScreen(<SearchTrigger />, {
    path: '/wiki',
    handlers: [wikiHandler([wikiRow(1, '회의록', ['주간 회의록 12월 4주']), wikiRow(2, '회의록', [])]), ...emptyApis()],
  })
  const input = await openPalette(user)
  fireEvent.change(input, { target: { value: '회의' } })
  const nested = await screen.findByTestId('global-search-hit-wiki:1')
  const root = screen.getByTestId('global-search-hit-wiki:2')
  expect(within(nested).getByTestId('global-search-hit-meta-group').textContent).toBe('개발 › 주간 회의록 12월 4주')
  expect(within(root).getByTestId('global-search-hit-meta-group').textContent).toBe('개발')
  // 좁아서 줄어도 마우스를 올리면 전체 경로가 보인다.
  expect(within(nested).getByTitle('개발 › 주간 회의록 12월 4주')).toBeInTheDocument()
})

test('snippet 의 HTML 은 태그를 벗겨 글자로만 그린다', async () => {
  const row = {
    ...wikiRow(7),
    snippet: '<b>배포</b> 가이드 <img src=x onerror=alert(1)>',
  }
  const { user } = renderScreen(<SearchTrigger />, {
    path: '/wiki',
    handlers: [wikiHandler([row]), ...emptyApis()],
  })
  const input = await openPalette(user)
  fireEvent.change(input, { target: { value: '배포' } })
  const hit = await screen.findByTestId('global-search-hit-wiki:7')
  expect(hit).toHaveTextContent('배포 가이드')
  expect(hit.querySelector('b, img')).toBeNull()
})

test('Esc 는 팔레트를 닫고 기본 동작을 막아 AI 패널의 Esc 처리까지 가지 않게 한다', async () => {
  const { user } = renderScreen(<SearchTrigger />, {
    path: '/',
    handlers: emptyApis(),
  })
  const input = await openPalette(user)
  // fireEvent 는 preventDefault 가 불렸으면 false.
  expect(fireEvent.keyDown(input, { key: 'Escape' })).toBe(false)
  await waitFor(() => expect(screen.queryByTestId('global-search')).toBeNull())
})

// WP-1354: 뒤로 가기로 닫는 히스토리 항목은 휴대폰 전체 화면(SearchPaletteHost)만 넣는다 — 데스크톱 트리거는 히스토리를 건드리지 않는다.
test('데스크톱 팔레트는 열고 닫아도 히스토리 항목을 넣거나 되돌리지 않는다', async () => {
  const { user, location } = renderScreen(<SearchTrigger />, { path: '/chat', handlers: emptyApis() })
  const idx = () => (window.history.state as { idx?: number } | null)?.idx
  const before = idx()
  const input = await openPalette(user)
  expect(idx()).toBe(before)
  expect(hasLiveStateMark(SEARCH_PALETTE_HISTORY_KEY)).toBe(false)
  fireEvent.keyDown(input, { key: 'Escape' })
  await waitFor(() => expect(screen.queryByTestId('global-search')).toBeNull())
  await settleHistory()
  expect(idx()).toBe(before)
  expect(location()).toBe('/chat')
})

test('Shift+Enter 는 AI 에게 검색을 요청한다', async () => {
  ai.value = { mode: 'side', open: vi.fn(), dismiss: vi.fn() }
  const newSession = vi.fn()
  const submitQuery = vi.fn().mockResolvedValue(true)
  const { user } = renderScreen(
    <ChatSessionContext.Provider value={{ newSession, submitQuery } as never}>
      <SearchTrigger />
    </ChatSessionContext.Provider>,
    { path: '/wiki', handlers: [wikiHandler([wikiRow(7)]), ...emptyApis()] },
  )
  const input = await openPalette(user)
  fireEvent.change(input, { target: { value: '배포' } })
  fireEvent.keyDown(input, { key: 'Enter', shiftKey: true })
  expect(submitQuery).toHaveBeenCalledWith('「배포」 검색해 줘')
  // 이미 열려 있는 AI 는 모드를 바꾸지 않는다.
  expect((ai.value as { open: ReturnType<typeof vi.fn> }).open).not.toHaveBeenCalled()
})

test('AI 가 전체 화면이면 이동 전에 옆 패널로 내린다', async () => {
  const dismiss = vi.fn()
  ai.value = { mode: 'fullscreen', open: vi.fn(), dismiss }
  const { user, location } = renderScreen(<SearchTrigger />, {
    path: '/wiki',
    handlers: [wikiHandler([wikiRow(7)]), ...emptyApis()],
  })
  const input = await openPalette(user)
  fireEvent.change(input, { target: { value: '배포' } })
  await screen.findByTestId('global-search-hit-wiki:7')
  fireEvent.keyDown(input, { key: 'Enter' })
  await waitFor(() => expect(location()).toBe('/wiki/spaces/3/pages/7'))
  expect(dismiss).toHaveBeenCalledWith('side')
})

test('한 글자 검색어는 어느 앱에도 요청을 보내지 않는다', async () => {
  let calls = 0
  const count = () => {
    calls += 1
    return HttpResponse.json([])
  }
  const { user } = renderScreen(<SearchTrigger />, {
    path: '/',
    handlers: [http.get(`${API}/wiki/search`, count), ...emptyApis()],
  })
  const input = await openPalette(user)
  fireEvent.change(input, { target: { value: '가' } })
  expect(await screen.findByText('두 글자 이상 입력하면 찾습니다')).toBeInTheDocument()
  // 디바운스(250ms)보다 길게 기다려도 요청이 없어야 한다 — 부재 확인이라 고정 대기가 불가피하다.
  await new Promise((r) => setTimeout(r, 400))
  expect(calls).toBe(0)
})

test('결과를 열면 검색어가 최근 검색에 저장된다', async () => {
  const { user } = renderScreen(<SearchTrigger />, {
    path: '/wiki',
    handlers: [wikiHandler([wikiRow(7)]), ...emptyApis()],
  })
  const input = await openPalette(user)
  fireEvent.change(input, { target: { value: '배포' } })
  await screen.findByTestId('global-search-hit-wiki:7')
  fireEvent.keyDown(input, { key: 'Enter' })
  await waitFor(() => expect(loadRecent()).toEqual(['배포']))
})

test('keyCode 229(조합 직후 Safari) Enter 는 무시한다', async () => {
  const { user, location } = renderScreen(<SearchTrigger />, {
    path: '/wiki',
    handlers: [wikiHandler([wikiRow(7)]), ...emptyApis()],
  })
  const input = await openPalette(user)
  fireEvent.change(input, { target: { value: '배포' } })
  await screen.findByTestId('global-search-hit-wiki:7')
  fireEvent.keyDown(input, { key: 'Enter', keyCode: 229 })
  expect(location()).toBe('/wiki')
})

test('열린 채 트리거를 다시 눌러도 팔레트가 닫혔다 다시 열리지 않는다(검색어 유지)', async () => {
  // 실제 앱에서는 TopCenterSlot(pointer-events-auto)이 트리거를 모달의 body 차단 밖에 둔다 — 같은 조건을 만든다.
  const { user } = renderScreen(
    <div style={{ pointerEvents: 'auto' }}>
      <SearchTrigger />
    </div>,
    { path: '/', handlers: emptyApis() },
  )
  const input = await openPalette(user)
  fireEvent.change(input, { target: { value: '배포' } })
  await user.click(screen.getByTestId('global-search-toggle'))
  expect(screen.getByTestId('global-search-input')).toHaveValue('배포')
  // non-modal 은 포커스 트랩이 없다 — 트리거를 눌러도 포커스가 버튼으로 옮겨 가지 않고 입력에 남아야 한다(WP-2534, 이어 치는 글자 보존).
  expect(screen.getByTestId('global-search-input')).toHaveFocus()
})

test('열린 팔레트는 body 를 잠그지 않는다(non-modal — 열기 비용 회귀 방지, WP-2534)', async () => {
  const { user } = renderScreen(<SearchTrigger />, { path: '/', handlers: emptyApis() })
  await openPalette(user)
  // modal 이면 Radix 가 body 에 pointer-events:none·스크롤 잠금 속성을 달아 문서 전체 스타일을 무효화한다 — 열기 INP 회귀.
  expect(document.body.style.pointerEvents).not.toBe('none')
  expect(document.body.hasAttribute('data-scroll-locked')).toBe(false)
})

test('포커스가 팔레트 밖으로 옮겨 가도 팔레트는 닫히지 않는다(non-modal — onFocusOutside 차단, WP-2534)', async () => {
  const { user } = renderScreen(
    <div style={{ pointerEvents: 'auto' }}>
      <SearchTrigger />
    </div>,
    { path: '/', handlers: emptyApis() },
  )
  await openPalette(user)
  // Tab 은 FocusScope loop 로 팔레트 안에서 돌고, 페이지 영역은 inert 라 못 간다. 그래도 body 직속 상단 틀(트리거)로는 프로그램 포커스가 갈 수 있다 — 그때 Radix 의 「포커스 바깥」 닫기가 걸리면 안 된다.
  act(() => screen.getByTestId('global-search-toggle').focus())
  // 닫힘은 비동기로 반영될 수 있어 실제 시간을 흘려보낸 뒤 확인한다(부재 확인이라 조건 대기가 없다).
  await settleAbsence()
  expect(screen.getByTestId('global-search')).toBeInTheDocument()
})

test('열린 동안 페이지 영역은 inert 이고 닫으면 풀린다(포커스·화면 낭독기가 딤 뒤로 새지 않게, WP-2534)', async () => {
  // 앱 셸의 페이지 영역 표식 — 실제 앱은 AppLayout 이 그린다. 트리거는 셸 밖(body 직속 상단 틀)에 둔다.
  const { user } = renderScreen(
    <>
      <div data-ai-page-root>
        <main data-testid="page-main">
          <button>페이지 단추</button>
        </main>
      </div>
      <SearchTrigger />
    </>,
    { path: '/', handlers: emptyApis() },
  )
  const main = screen.getByTestId('page-main') as HTMLElement
  expect(main.inert).not.toBe(true)
  const input = await openPalette(user)
  // 첫 그리기 뒤에 걸린다 — 팔레트·딤 배경은 body 직속 포털이라 대상이 아니라 입력은 그대로 포커스를 받는다.
  await waitFor(() => expect(main.inert).toBe(true))
  expect(input).toHaveFocus()
  await user.keyboard('{Escape}')
  await waitFor(() => expect(screen.queryByTestId('global-search')).not.toBeInTheDocument())
  expect(main.inert).toBe(false)
})

test('팔레트는 aria-modal 이고 딤 배경을 그린다', async () => {
  const { user } = renderScreen(<SearchTrigger />, { path: '/', handlers: emptyApis() })
  await openPalette(user)
  // non-modal 이어도 보조기술에는 모달로 알리고(aria-modal), 배경은 직접 그린 딤 레이어(PaletteBackdrop)가 맡는다.
  expect(screen.getByRole('dialog')).toHaveAttribute('aria-modal', 'true')
  expect(document.querySelector('[data-slot="dialog-overlay"]')).not.toBeNull()
})

test('딤 배경을 누르면 팔레트가 닫히고 배경이 사라진다', async () => {
  const { user } = renderScreen(<SearchTrigger />, { path: '/', handlers: emptyApis() })
  await openPalette(user)
  const overlay = document.querySelector('[data-slot="dialog-overlay"]') as HTMLElement
  // 딤 배경은 팔레트 바깥이라 pointerdown 이 「바깥 누름」으로 잡혀 닫힌다.
  await user.click(overlay)
  await waitFor(() => expect(screen.queryByTestId('global-search')).not.toBeInTheDocument())
  await waitFor(() => expect(document.querySelector('[data-slot="dialog-overlay"]')).toBeNull())
})

test('다음 쪽이 500 이면 자동으로 다시 부르지 않고 「다시 시도」만 보인다(WP-1353)', async () => {
  // 센티널이 늘 보이는 것으로 가장한 IntersectionObserver — 실패 뒤에도 자동 재조회가 멈추는지 본다.
  vi.stubGlobal(
    'IntersectionObserver',
    class {
      cb: (entries: { isIntersecting: boolean }[]) => void
      constructor(cb: (entries: { isIntersecting: boolean }[]) => void) {
        this.cb = cb
      }
      observe() {
        this.cb([{ isIntersecting: true }])
      }
      disconnect() {}
      unobserve() {}
    },
  )
  let page2 = 0
  const first = Array.from({ length: 20 }, (_, i) => wikiRow(i + 1))
  const handler = http.get(`${API}/wiki/search`, ({ request }) => {
    if (new URL(request.url).searchParams.get('offset') === '20') {
      page2 += 1
      return new HttpResponse(null, { status: 500 })
    }
    return HttpResponse.json(first)
  })
  const { user } = renderScreen(<SearchTrigger />, {
    path: '/wiki',
    handlers: [handler, ...emptyApis()],
  })
  const input = await openPalette(user)
  fireEvent.change(input, { target: { value: '배포' } })
  expect(await screen.findByTestId('global-search-error')).toBeInTheDocument()
  // 자동 재시도가 있다면 이 사이에 요청이 더 쌓인다 — 부재 확인이라 고정 대기가 불가피하다.
  await new Promise((r) => setTimeout(r, 300))
  expect(page2).toBe(1)
  expect(screen.getByTestId('global-search-hit-wiki:1')).toBeInTheDocument()
})

test('한 글자 번호(7)는 이슈만 조회하고 다른 앱은 보내지 않는다', async () => {
  let wiki = 0
  let issues = 0
  const { user } = renderScreen(<SearchTrigger />, {
    path: '/',
    handlers: [
      http.get(`${API}/wiki/search`, () => {
        wiki += 1
        return HttpResponse.json([])
      }),
      http.get(`${API}/me/issues`, () => {
        issues += 1
        return HttpResponse.json({
          items: [],
          nextCursor: null,
          hasMore: false,
        })
      }),
      ...emptyApis(),
    ],
  })
  const input = await openPalette(user)
  fireEvent.change(input, { target: { value: '7' } })
  await waitFor(() => expect(issues).toBeGreaterThan(0))
  await new Promise((r) => setTimeout(r, 200))
  expect(wiki).toBe(0)
})

/** 캘린더 검색 응답 한 줄 — 필요한 필드만 덮어쓴다. */
const calendarRow = (id: number, extra: object = {}) => ({
  id,
  title: `주간 회의 ${id}`,
  startsAt: '2026-11-06T01:00:00Z',
  endsAt: '2026-11-06T02:00:00Z',
  allDay: false,
  location: null,
  calendarName: '내 캘린더',
  calendarColor: 'blue',
  recurrenceRule: null,
  occurrenceStart: '2026-11-06T01:00:00Z',
  past: false,
  matchedField: 'TITLE',
  matchedText: null,
  ...extra,
})

const calendarHandler = () =>
  http.get(`${API}/calendar/events/search`, () =>
    HttpResponse.json({
      items: [
        calendarRow(1),
        calendarRow(2, { recurrenceRule: 'FREQ=WEEKLY', calendarName: '팀 캘린더' }),
        calendarRow(3, { matchedField: 'LOCATION', matchedText: '판교 주간회의실' }),
        calendarRow(4, { past: true, startsAt: '2026-10-30T01:00:00Z', occurrenceStart: '2026-10-30T01:00:00Z' }),
      ],
      nextCursor: null,
      truncated: false,
    }),
  )

test('캘린더 탭 — 다가오는/지난 소제목, 반복 아이콘, 캘린더 이름, 장소 둘째 줄 강조, 지난 일정은 흐리게', async () => {
  const { user } = renderScreen(<SearchTrigger />, {
    path: '/calendar',
    handlers: [calendarHandler(), ...emptyApis()],
  })
  const input = await openPalette(user)
  expect(screen.getByTestId('global-search-tab-calendar')).toHaveAttribute('aria-selected', 'true')
  fireEvent.change(input, { target: { value: '주간' } })

  const first = await screen.findByTestId('global-search-hit-calendar:1')
  expect(first).toHaveTextContent('내 캘린더')
  expect(screen.getByTestId('global-search-hit-calendar:2')).toHaveTextContent('매주')
  expect(screen.getByTestId('global-search-hit-calendar:2')).toHaveTextContent('팀 캘린더')
  // 장소 줄 — 라벨 + 맞은 곳 강조
  const loc = screen.getByTestId('global-search-hit-calendar:3')
  expect(loc).toHaveTextContent('장소: 판교 주간회의실')
  expect(within(loc).getAllByText('주간').some((el) => el.tagName === 'MARK')).toBe(true)
  // 소제목은 그룹이 바뀌는 두 자리(다가오는 → 지난)에만
  const subs = screen.getAllByTestId('global-search-subgroup')
  expect(subs.map((s) => s.textContent)).toEqual(['다가오는 일정', '지난 일정'])
  expect(screen.getByTestId('global-search-hit-calendar:4').className).toContain('text-muted-foreground')
  expect(first.className).not.toContain('text-muted-foreground')
})

test('전체 탭 묶음 — 캘린더 3건은 소제목·캘린더 이름 없이 짧은 날짜만', async () => {
  const { user } = renderScreen(<SearchTrigger />, {
    path: '/',
    handlers: [calendarHandler(), ...emptyApis()],
  })
  const input = await openPalette(user)
  fireEvent.change(input, { target: { value: '주간' } })
  await screen.findByTestId('global-search-hit-calendar:1')
  const group = screen.getByTestId('global-search-group-calendar')
  expect(within(group).getAllByRole('option')).toHaveLength(3)
  expect(within(group).queryByTestId('global-search-subgroup')).toBeNull()
  expect(group).not.toHaveTextContent('내 캘린더')
  expect(group).not.toHaveTextContent('(금)')
  expect(screen.getByTestId('global-search-more-calendar')).toBeInTheDocument()
})

/** 대화 탭(WP-1358) — 채널 이름 3건과 메시지 2건(채널 1·DM 답글 1)을 주는 핸들러. */
const chatHandlers = () => [
  http.get(`${API}/messaging/channels`, () =>
    HttpResponse.json([1, 2, 3].map((id) => ({ id, name: `보고-${id}`, member: true, archived: false }))),
  ),
  http.get(`${API}/search/messages`, () =>
    HttpResponse.json({
      items: [
        {
          id: 11,
          channelId: 9,
          channelKind: 'DM',
          channelName: '김보고',
          parentMessageId: null,
          authorName: '김보고',
          authorKind: 'HUMAN',
          excerpt: '오늘 보고 자료 공유드릴게요',
          createdAt: '2026-11-05T00:00:00.123456Z',
        },
        {
          id: 8,
          channelId: 1,
          channelKind: 'CHANNEL',
          channelName: '보고-1',
          parentMessageId: 7,
          authorName: '이답글',
          authorKind: 'HUMAN',
          excerpt: '보고 완료했습니다',
          createdAt: '2026-11-04T00:00:00Z',
        },
      ],
      hasMore: false,
    }),
  ),
]

test('대화 탭 — 「채널·DM」 다음 「메시지」 소제목, 메시지 줄은 보낸 사람·강조된 본문·# 채널/상대 이름', async () => {
  const { user } = renderScreen(<SearchTrigger />, {
    path: '/chat',
    handlers: [...chatHandlers(), ...emptyApis()],
  })
  const input = await openPalette(user)
  expect(screen.getByTestId('global-search-tab-chat')).toHaveAttribute('aria-selected', 'true')
  fireEvent.change(input, { target: { value: '보고' } })

  const dmMsg = await screen.findByTestId('global-search-hit-chat:message:11')
  expect(screen.getAllByTestId('global-search-subgroup').map((el) => el.textContent)).toEqual(['채널·DM', '메시지'])
  expect(within(dmMsg).getByTestId('global-search-hit-sender')).toHaveTextContent('김보고')
  expect(within(dmMsg).getAllByText('보고').some((el) => el.tagName === 'MARK')).toBe(true)
  const reply = screen.getByTestId('global-search-hit-chat:message:8')
  expect(reply).toHaveTextContent('# 보고-1')
  expect(reply).toHaveAttribute('href', '/chat/channels/1?thread=7&message=8')
  // 이름 줄은 보낸 사람이 없다.
  expect(within(screen.getByTestId('global-search-hit-chat:channel:1')).queryByTestId('global-search-hit-sender')).toBeNull()
})

test('전체 탭 대화 묶음 — 이름 2건 + 메시지 1건, 소제목 없이', async () => {
  const { user } = renderScreen(<SearchTrigger />, {
    path: '/',
    handlers: [...chatHandlers(), ...emptyApis()],
  })
  const input = await openPalette(user)
  fireEvent.change(input, { target: { value: '보고' } })
  await screen.findByTestId('global-search-hit-chat:message:11')
  const group = screen.getByTestId('global-search-group-chat')
  expect(within(group).getAllByRole('option').map((el) => el.getAttribute('data-testid'))).toEqual([
    'global-search-hit-chat:channel:1',
    'global-search-hit-chat:channel:2',
    'global-search-hit-chat:message:11',
  ])
  expect(within(group).queryByTestId('global-search-subgroup')).toBeNull()
  expect(screen.getByTestId('global-search-more-chat')).toBeInTheDocument()
})

test('전체 탭 대화 묶음 — 메시지만 2건이면 1건만 보이고 「대화에서 더 보기」가 뜬다', async () => {
  const { user } = renderScreen(<SearchTrigger />, {
    path: '/',
    handlers: [chatHandlers()[1], ...emptyApis()],
  })
  const input = await openPalette(user)
  fireEvent.change(input, { target: { value: '보고' } })
  await screen.findByTestId('global-search-hit-chat:message:11')
  const group = screen.getByTestId('global-search-group-chat')
  expect(within(group).getAllByRole('option')).toHaveLength(1)
  expect(screen.getByTestId('global-search-more-chat')).toBeInTheDocument()
})

// WP-1753: 입력은 자동완성 목록을 가진 combobox 로 읽히고, controls 는 실제로 그려진 listbox 만 가리킨다.
test('입력은 aria-autocomplete="list" 이고 결과가 보이면 aria-controls 가 결과 listbox 를 가리킨다', async () => {
  const { user } = renderScreen(<SearchTrigger />, { path: '/', handlers: [wikiHandler([wikiRow(1), wikiRow(2)]), ...emptyApis()] })
  const input = await openPalette(user)
  expect(input).toHaveAttribute('aria-autocomplete', 'list')
  fireEvent.change(input, { target: { value: '배포' } })
  await screen.findByTestId('global-search-hit-wiki:1')
  const controlsId = input.getAttribute('aria-controls')
  expect(controlsId).toBeTruthy()
  expect(document.getElementById(controlsId as string)).toHaveAttribute('role', 'listbox')
  fireEvent.change(input, { target: { value: '' } })
  expect(input).not.toHaveAttribute('aria-controls')
})

// WP-1753: 건수는 보이는 결과와 같은 말을 sr-only status 로 알린다. status 는 탭 전환에도 같은 노드라 새 탭 건수가 읽힌다.
test('결과가 자리 잡으면 건수를 status 로 알리고 Tab 으로 탭을 바꾸면 새 탭 건수를 알린다', async () => {
  const { user } = renderScreen(<SearchTrigger />, { path: '/', handlers: [wikiHandler([wikiRow(1), wikiRow(2)]), ...emptyApis()] })
  const input = await openPalette(user)
  fireEvent.change(input, { target: { value: '배포' } })
  const status = screen.getByTestId('global-search-status')
  await waitFor(() => expect(status).toHaveTextContent(/^전체 결과 \d+건$/))
  expect(status).toHaveAttribute('role', 'status')
  expect(status).toHaveAttribute('aria-live', 'polite')
  await user.keyboard('{Tab}')
  await waitFor(() => expect(status).toHaveTextContent('AI 대화에 「배포」와 맞는 것이 없습니다'))
  expect(screen.getByTestId('global-search-status')).toBe(status)
})

test('결과가 없으면 status 가 보이는 빈 문구와 같은 말을 알리고 controls 를 걸지 않는다', async () => {
  const { user } = renderScreen(<SearchTrigger />, { path: '/', handlers: emptyApis() })
  const input = await openPalette(user)
  fireEvent.change(input, { target: { value: '없는말' } })
  expect(await screen.findByTestId('global-search-empty')).toHaveTextContent('모든 앱에 「없는말」과 맞는 것이 없습니다')
  expect(screen.getByTestId('global-search-status')).toHaveTextContent('모든 앱에 「없는말」과 맞는 것이 없습니다')
  expect(input).not.toHaveAttribute('aria-controls')
})

test('입력 직후 디바운스 전에는 이전 결과 건수를 알리지 않는다', async () => {
  const { user } = renderScreen(<SearchTrigger />, { path: '/', handlers: [wikiHandler([wikiRow(1)]), ...emptyApis()] })
  const input = await openPalette(user)
  fireEvent.change(input, { target: { value: '배포' } })
  const status = screen.getByTestId('global-search-status')
  await waitFor(() => expect(status).toHaveTextContent(/^전체 결과 \d+건$/))
  fireEvent.change(input, { target: { value: '배포 문서' } })
  expect(status.textContent).toBe('')
})

// WP-1753: 검색어를 채워 연(WP-1356) 팔레트는 결과가 캐시에 있으면 첫 렌더부터 건수가 나올 수 있어, status 가 마운트된 채 채워지면 읽히지 않는다 — 첫 렌더는 빈 문구.
test('캐시된 결과가 있는 검색어를 채워 다시 열면 status 는 처음엔 비어 있다가 마운트 뒤 건수를 알린다', async () => {
  renderScreen(<SearchPaletteHost />, { path: '/', handlers: [wikiHandler([wikiRow(1)]), ...emptyApis()] })
  // 처음 열어 결과를 받아 캐시를 데운다.
  act(() => openSearchPalette({ q: '배포' }))
  const first = await screen.findByTestId('global-search-status')
  await waitFor(() => expect(first).toHaveTextContent(/^전체 결과 \d+건$/))
  act(() => closeSearchPalette())
  await waitFor(() => expect(screen.queryByTestId('global-search-status')).toBeNull())
  // 같은 검색어로 다시 연다 — 결과는 캐시에 있어 settled 라도, 마운트 직후 첫 렌더의 status 는 비어 있어야 한다.
  act(() => openSearchPalette({ q: '배포' }))
  const status = screen.getByTestId('global-search-status')
  expect(status.textContent).toBe('')
  await waitFor(() => expect(status).toHaveTextContent(/^전체 결과 \d+건$/))
})

test('AI 를 쓸 수 없는 사용자에게는 「AI 대화」 탭이 없고 Tab 순환도 건너뛴다(WP-1898)', async () => {
  const { user } = renderScreen(<SearchTrigger />, { path: '/', handlers: emptyApis(), auth: NO_AI_AUTH })
  const input = await openPalette(user)
  expect(screen.queryByTestId('global-search-tab-ai')).toBeNull()
  fireEvent.keyDown(input, { key: 'Tab' })
  expect(screen.getByTestId('global-search-tab-chat')).toHaveAttribute('aria-selected', 'true')
  fireEvent.keyDown(input, { key: 'Tab', shiftKey: true })
  fireEvent.keyDown(input, { key: 'Tab', shiftKey: true })
  expect(screen.getByTestId('global-search-tab-contacts')).toHaveAttribute('aria-selected', 'true')
})

/** WP-1898 — AI 대화 검색(`/search/ai-conversations`) 호출 수를 세는 핸들러와, 위키 결과 1건·나머지 빈 응답을 한 벌로 준다. */
function aiConversationsProbe() {
  const aiCalls = vi.fn()
  const handlers = [
    http.get(`${API}/search/ai-conversations`, () => {
      aiCalls()
      return HttpResponse.json({ items: [], hasMore: false })
    }),
    wikiHandler([wikiRow(7)]),
    ...emptyApis(),
  ]
  return { aiCalls, handlers }
}

test('AI 를 쓸 수 없는 사용자는 「전체」 검색에서 AI 대화를 조회하지 않는다(WP-1898)', async () => {
  const { aiCalls, handlers } = aiConversationsProbe()
  const { user } = renderScreen(<SearchTrigger />, {
    path: '/',
    handlers,
    auth: NO_AI_AUTH,
  })
  const input = await openPalette(user)
  fireEvent.change(input, { target: { value: '배포' } })
  await screen.findByTestId('global-search-hit-wiki:7')
  expect(aiCalls).not.toHaveBeenCalled()
  expect(screen.queryByTestId('global-search-group-ai')).toBeNull()
})

test('AI 를 쓸 수 없는 사용자가 AI 대화 탭으로 열어도 「전체」로 연다(WP-1898)', async () => {
  const { aiCalls, handlers } = aiConversationsProbe()
  renderScreen(<SearchPaletteHost />, {
    path: '/',
    handlers,
    auth: NO_AI_AUTH,
  })
  act(() => openSearchPalette({ q: '배포', app: 'ai' }))
  const all = await screen.findByTestId('global-search-tab-all')
  expect(all).toHaveAttribute('aria-selected', 'true')
  await screen.findByTestId('global-search-hit-wiki:7')
  expect(aiCalls).not.toHaveBeenCalled()
})

test('AI 를 쓸 수 있는 사용자는 「전체」 검색에서 AI 대화도 조회한다(WP-1898 대조군)', async () => {
  // 위 두 테스트의 「조회하지 않는다」가 핸들러·계수 설정 탓에 거짓 통과하지 않음을 보이는 양성 대조.
  const { aiCalls, handlers } = aiConversationsProbe()
  const { user } = renderScreen(<SearchTrigger />, {
    path: '/',
    handlers,
  })
  const input = await openPalette(user)
  fireEvent.change(input, { target: { value: '배포' } })
  await screen.findByTestId('global-search-hit-wiki:7')
  await waitFor(() => expect(aiCalls.mock.calls.length).toBeGreaterThanOrEqual(1))
})

// WP-3444: 「게시판」 탭 — 게시판 화면에서 열면 골라지고, 글 결과를 고르면 그 글로 간다.
const boardHandler = (count: number) =>
  http.get(`${API}/search/board-posts`, () =>
    HttpResponse.json({
      items: Array.from({ length: count }, (_, i) => ({
        id: i + 1,
        boardId: 4,
        boardName: '공지',
        title: `주차장 안내 ${i + 1}`,
        authorName: '김하늘',
        excerpt: null,
        createdAt: '2026-01-01T00:00:00Z',
      })),
      hasMore: false,
    }),
  )

test('게시판 화면에서 열면 「게시판」 탭이 골라지고 결과를 누르면 그 글로 간다', async () => {
  const { user, location } = renderScreen(<SearchTrigger />, { path: '/board', handlers: [boardHandler(1), ...emptyApis()] })
  const input = await openPalette(user)
  expect(screen.getByTestId('global-search-tab-board')).toHaveAttribute('aria-selected', 'true')
  fireEvent.change(input, { target: { value: '주차장' } })
  await user.click(await screen.findByTestId('global-search-hit-board:1'))
  await waitFor(() => expect(location()).toBe('/board/posts/1'))
})

test('게시판 탭에 맞는 글이 없으면 게시판을 가리켜 알린다', async () => {
  const { user } = renderScreen(<SearchTrigger />, { path: '/board', handlers: emptyApis() })
  const input = await openPalette(user)
  fireEvent.change(input, { target: { value: '주차장' } })
  expect(await screen.findByTestId('global-search-empty')).toHaveTextContent('게시판에 「주차장」과 맞는 것이 없습니다')
})

test('게시판 검색이 500 이면 게시판 묶음만 다시 시도이고 다른 묶음은 나온다', async () => {
  const { user } = renderScreen(<SearchTrigger />, {
    path: '/',
    handlers: [http.get(`${API}/search/board-posts`, () => new HttpResponse(null, { status: 500 })), issueHandler(), ...emptyApis()],
  })
  const input = await openPalette(user)
  fireEvent.change(input, { target: { value: '배포' } })
  expect(await screen.findByTestId('global-search-retry-board')).toHaveTextContent('불러오지 못했습니다')
  expect(await screen.findByTestId('global-search-hit-issues:issue:1')).toBeInTheDocument()
  expect(screen.queryByTestId('global-search-retry-issues')).toBeNull()
})

test('전체 탭 — 게시글 4건이면 3건과 「게시판에서 더 보기」', async () => {
  const { user } = renderScreen(<SearchTrigger />, { path: '/', handlers: [boardHandler(4), ...emptyApis()] })
  const input = await openPalette(user)
  fireEvent.change(input, { target: { value: '주차장' } })
  await screen.findByTestId('global-search-hit-board:1')
  expect(within(screen.getByTestId('global-search-group-board')).getAllByRole('option')).toHaveLength(3)
  const more = screen.getByTestId('global-search-more-board')
  expect(more).toHaveTextContent('게시판에서 더 보기')
  await user.click(more)
  expect(screen.getByTestId('global-search-tab-board')).toHaveAttribute('aria-selected', 'true')
})

// ── 연결이 끊긴 채 종류 탭의 목록 끝(WP-3401) ──
// 끊김은 onlineManager 로 만든다 — MSW 는 끊긴 동안에도 답하므로 「요청 수가 그대로」가 곧 요청이 멈췄다는 확인이다.
const { goOffline, goOnline } = controlOnline()

/** 노트 검색 두 쪽(20건 + 1건). failFirstNext 면 다음 쪽의 첫 요청만 500. next() 는 다음 쪽 요청 수. */
function pagedWiki({ failFirstNext = false, hold }: { failFirstNext?: boolean; hold?: Promise<void> } = {}) {
  let next = 0
  const handler = http.get(`${API}/wiki/search`, async ({ request }) => {
    if (new URL(request.url).searchParams.get('offset') !== '20') {
      return HttpResponse.json(Array.from({ length: 20 }, (_, i) => wikiRow(i + 1)))
    }
    next += 1
    if (next === 1) await hold
    if (failFirstNext && next === 1) return new HttpResponse(null, { status: 500 })
    return HttpResponse.json([wikiRow(21)])
  })
  return { handler, next: () => next }
}

test('종류 탭에서 끊긴 채 끝에 닿으면 알리고, 다시 연결되면 다음 쪽을 받는다(WP-3401)', async () => {
  const io = controlIntersection()
  const wiki = pagedWiki()
  const { user } = renderScreen(<SearchTrigger />, { path: '/wiki', handlers: [wiki.handler, ...emptyApis()] })
  fireEvent.change(await openPalette(user), { target: { value: '배포' } })
  await screen.findByTestId('global-search-hit-wiki:20')

  goOffline()
  await reachEnd(io, 'global-search-scroll')
  await waitFor(() => expect(screen.getByTestId('global-search-scroll')).toHaveTextContent(NEXT_PAGE_PAUSED_LABEL))
  expect(pausedAnnounced()).toBe(true)
  expect(wiki.next()).toBe(0)

  goOnline()
  expect(await screen.findByTestId('global-search-hit-wiki:21')).toBeInTheDocument()
  expect(wiki.next()).toBe(1)
  expect(screen.queryByText(NEXT_PAGE_PAUSED_LABEL)).toBeNull()
})

test('종류 탭의 다음 쪽 다시 시도를 끊긴 채 누르면 같은 버튼이 남고 끊김을 알린다(WP-3401)', async () => {
  const io = controlIntersection()
  const wiki = pagedWiki({ failFirstNext: true })
  const { user } = renderScreen(<SearchTrigger />, { path: '/wiki', handlers: [wiki.handler, ...emptyApis()] })
  fireEvent.change(await openPalette(user), { target: { value: '배포' } })
  await screen.findByTestId('global-search-hit-wiki:20')
  await reachEnd(io, 'global-search-scroll')
  const notice = await screen.findByTestId('global-search-error')
  const retry = within(notice).getByRole('button', { name: '다시 시도' })

  goOffline()
  await user.click(retry)
  await waitFor(() => expect(screen.getByTestId('global-search-error')).toHaveTextContent(NEXT_PAGE_PAUSED_LABEL))
  expect(pausedAnnounced()).toBe(true)
  await user.click(retry)
  await user.click(retry)
  fireEvent.scroll(screen.getByTestId('global-search-scroll'))
  expect(within(screen.getByTestId('global-search-error')).getByRole('button', { name: '다시 시도' })).toBe(retry)
  expect(retry).toHaveAttribute('aria-disabled', 'true')
  expect(document.activeElement).toBe(retry)
  expect(wiki.next()).toBe(1)

  goOnline()
  expect(await screen.findByTestId('global-search-hit-wiki:21')).toBeInTheDocument()
  expect(wiki.next()).toBe(2)
})

test('종류 탭의 첫 쪽 다시 시도를 끊긴 채 누르면 같은 버튼이 남고 끊김을 알린다(WP-3401)', async () => {
  let calls = 0
  const wiki = http.get(`${API}/wiki/search`, () => {
    calls++
    return calls === 1 ? new HttpResponse(null, { status: 500 }) : HttpResponse.json([wikiRow(1)])
  })
  const { user } = renderScreen(<SearchTrigger />, { path: '/wiki', handlers: [wiki, ...emptyApis()] })
  fireEvent.change(await openPalette(user), { target: { value: '배포' } })
  const retry = within(await screen.findByTestId('global-search-error')).getByRole('button', { name: '다시 시도' })

  goOffline()
  await user.click(retry)
  await waitFor(() => expect(screen.getByTestId('global-search-error')).toHaveTextContent(LIST_PAUSED_LABEL))
  expect(pausedAnnounced(LIST_PAUSED_LABEL)).toBe(true)
  expect(screen.queryByTestId('global-search-loading')).toBeNull()
  await user.click(retry)
  expect(retry).toBeInTheDocument()
  expect(retry).toHaveAttribute('aria-disabled', 'true')
  expect(document.activeElement).toBe(retry)
  expect(calls).toBe(1)

  goOnline()
  expect(await screen.findByTestId('global-search-hit-wiki:1')).toBeInTheDocument()
  expect(calls).toBe(2)
})

test('끊긴 채 종류 탭에서 검색하면 없다고 말하지 않고 끊김을 알린다(WP-3401)', async () => {
  const wiki = pagedWiki()
  const { user } = renderScreen(<SearchTrigger />, { path: '/wiki', handlers: [wiki.handler, ...emptyApis()] })
  const input = await openPalette(user)
  goOffline()
  fireEvent.change(input, { target: { value: '배포' } })
  await waitFor(() => expect(screen.getByTestId('global-search-error')).toHaveTextContent(LIST_PAUSED_LABEL))
  await waitFor(() => expect(pausedAnnounced(LIST_PAUSED_LABEL)).toBe(true))
  expect(screen.queryByText(/맞는 것이 없습니다/)).toBeNull()

  goOnline()
  expect(await screen.findByTestId('global-search-hit-wiki:20')).toBeInTheDocument()
})

test('받은 결과를 다시 받다 실패한 뒤 끊긴 채 다시 시도해도 끊김을 알리고 결과는 남는다(WP-3401)', async () => {
  let calls = 0
  const wiki = http.get(`${API}/wiki/search`, () => {
    calls++
    return calls === 2 ? new HttpResponse(null, { status: 500 }) : HttpResponse.json([wikiRow(1)])
  })
  const { user, queryClient } = renderScreen(<SearchTrigger />, { path: '/wiki', handlers: [wiki, ...emptyApis()] })
  fireEvent.change(await openPalette(user), { target: { value: '배포' } })
  await screen.findByTestId('global-search-hit-wiki:1')
  await act(() => queryClient.invalidateQueries({ queryKey: ['global-search', 'wiki'] }))
  const retry = within(await screen.findByTestId('global-search-error')).getByRole('button', { name: '다시 시도' })

  goOffline()
  await user.click(retry)
  await waitFor(() => expect(screen.getByTestId('global-search-error')).toHaveTextContent(LIST_PAUSED_LABEL))
  expect(pausedAnnounced(LIST_PAUSED_LABEL)).toBe(true)
  expect(screen.getByTestId('global-search-hit-wiki:1')).toBeInTheDocument()
  expect(document.activeElement).toBe(retry)
  expect(calls).toBe(2)

  goOnline()
  await waitFor(() => expect(screen.queryByTestId('global-search-error')).toBeNull())
  expect(calls).toBe(3)
})

test('끊긴 채 끝에 닿은 뒤 다음 쪽이 있는 다른 탭으로 옮기면 그 탭에는 끊김 안내가 없다(WP-3401)', async () => {
  const io = controlIntersection()
  const wiki = pagedWiki()
  const drive = http.get(`${API}/search/drive`, () =>
    HttpResponse.json({
      items: [{ kind: 'FILE', id: 7, spaceId: 2, spaceName: '팀', folderId: null, name: '배포.docx', mimeType: null, folderPath: '' }],
      hasMore: true,
    }),
  )
  const { user, queryClient } = renderScreen(<SearchTrigger />, { path: '/wiki', handlers: [wiki.handler, drive, ...emptyApis()] })
  fireEvent.change(await openPalette(user), { target: { value: '배포' } })
  await screen.findByTestId('global-search-hit-wiki:20')
  await user.click(screen.getByTestId('global-search-tab-drive'))
  await screen.findByTestId('global-search-hit-drive:FILE:7')
  await user.click(screen.getByTestId('global-search-tab-wiki'))
  await screen.findByTestId('global-search-hit-wiki:20')
  // 드라이브 결과를 낡음으로 표시 — 돌아가면 다시 받기가 걸리고, 끊겨 있어 멈춘다(다음 쪽 요청은 아니다).
  await act(() => queryClient.invalidateQueries({ queryKey: ['global-search', 'drive'], refetchType: 'none' }))
  goOffline()
  await reachEnd(io, 'global-search-scroll')
  await waitFor(() => expect(pausedAnnounced()).toBe(true))

  await user.click(screen.getByTestId('global-search-tab-drive'))
  await screen.findByTestId('global-search-hit-drive:FILE:7')
  await waitFor(() => expect(queryClient.isFetching()).toBe(0))
  expect(screen.queryByText(NEXT_PAGE_PAUSED_LABEL)).toBeNull()
})

test('다음 쪽 실패 뒤 끊긴 채 ↓ 를 누르면 끊김을 알리고, 다시 연결되면 한 번만 받는다(WP-3401)', async () => {
  const io = controlIntersection()
  const { promise, release } = gate()
  const wiki = pagedWiki({ failFirstNext: true, hold: promise })
  const { user } = renderScreen(<SearchTrigger />, { path: '/wiki', handlers: [wiki.handler, ...emptyApis()] })
  const input = await openPalette(user)
  fireEvent.change(input, { target: { value: '배포' } })
  await screen.findByTestId('global-search-hit-wiki:20')
  await reachEnd(io, 'global-search-scroll')
  // 「받는 중」이 그려진 뒤에 실패한다 — 실제 화면처럼 앞 요청의 기억이 지워진 상태에서 ↓ 를 누른다.
  await screen.findByTestId('global-search-loading')
  release()
  await screen.findByTestId('global-search-error')

  goOffline()
  // ↑ 로 마지막 줄에 간 뒤 ↓ — 다음 쪽을 부른다.
  await user.keyboard('{ArrowUp}{ArrowDown}')
  await waitFor(() => expect(screen.getByTestId('global-search-error')).toHaveTextContent(NEXT_PAGE_PAUSED_LABEL))
  expect(pausedAnnounced()).toBe(true)
  await user.keyboard('{ArrowDown}{ArrowDown}')
  expect(wiki.next()).toBe(1)

  goOnline()
  expect(await screen.findByTestId('global-search-hit-wiki:21')).toBeInTheDocument()
  expect(wiki.next()).toBe(2)
})

test('종류 탭 끝 감시가 잇달아 불려도 받는 중인 다음 쪽 요청을 취소하고 다시 보내지 않는다(WP-3401)', async () => {
  // 관찰을 새로 걸기 전에 같은 콜백이 또 불리는 때 — 콜백을 붙잡아 직접 두 번 부른다(controlIntersection 은 끊긴 관찰을 잊는다).
  const callbacks: IntersectionObserverCallback[] = []
  const original = globalThis.IntersectionObserver
  globalThis.IntersectionObserver = class {
    constructor(cb: IntersectionObserverCallback) {
      callbacks.push(cb)
    }
    observe() {}
    unobserve() {}
    disconnect() {}
  } as unknown as typeof IntersectionObserver
  onTestFinished(() => {
    globalThis.IntersectionObserver = original
  })
  const { promise, release } = gate()
  const wiki = pagedWiki({ hold: promise })
  const { user } = renderScreen(<SearchTrigger />, { path: '/wiki', handlers: [wiki.handler, ...emptyApis()] })
  fireEvent.change(await openPalette(user), { target: { value: '배포' } })
  await screen.findByTestId('global-search-hit-wiki:20')

  await waitFor(() => expect(callbacks.length).toBeGreaterThan(0))
  const reach = callbacks.at(-1)!
  const entry = [{ isIntersecting: true } as IntersectionObserverEntry]
  act(() => reach(entry, {} as IntersectionObserver))
  await waitFor(() => expect(wiki.next()).toBe(1))
  act(() => reach(entry, {} as IntersectionObserver))
  await settleAbsence()
  release()
  expect(await screen.findByTestId('global-search-hit-wiki:21')).toBeInTheDocument()
  expect(wiki.next()).toBe(1)
})

/**
 * 실제 IntersectionObserver 처럼 — 끝이 보이는 동안에는 관찰을 새로 걸 때마다 알린다. 돌려주는 함수를 부르면 끝이 보이기 시작한다.
 * (controlIntersection 은 부를 때 지켜보는 것에만 알려, 다시 거는 것에 기대는 동작을 볼 수 없다.)
 */
function stickyIntersection() {
  const live = new Set<() => void>()
  let visible = false
  const original = globalThis.IntersectionObserver
  globalThis.IntersectionObserver = class {
    private notify: () => void
    constructor(cb: IntersectionObserverCallback) {
      this.notify = () => act(() => cb([{ isIntersecting: true } as IntersectionObserverEntry], this as unknown as IntersectionObserver))
    }
    observe() {
      live.add(this.notify)
      if (visible) setTimeout(() => live.has(this.notify) && this.notify(), 0)
    }
    unobserve() {}
    disconnect() {
      live.delete(this.notify)
    }
  } as unknown as typeof IntersectionObserver
  onTestFinished(() => {
    globalThis.IntersectionObserver = original
  })
  return () => {
    visible = true
    for (const notify of [...live]) notify()
  }
}

test('낡은 탭으로 돌아와 다시 받는 중에 끝에 닿아도, 다시 받기가 끝나면 다음 쪽을 받는다(WP-3401)', async () => {
  const reachEnd = stickyIntersection()
  const { promise, release } = gate()
  let held = false
  let next = 0
  const wiki = http.get(`${API}/wiki/search`, async ({ request }) => {
    if (new URL(request.url).searchParams.get('offset') !== '20') {
      if (held) await promise
      return HttpResponse.json(Array.from({ length: 20 }, (_, i) => wikiRow(i + 1)))
    }
    next += 1
    return HttpResponse.json([wikiRow(21)])
  })
  const { user, queryClient } = renderScreen(<SearchTrigger />, { path: '/wiki', handlers: [wiki, ...emptyApis()] })
  fireEvent.change(await openPalette(user), { target: { value: '배포' } })
  await screen.findByTestId('global-search-hit-wiki:20')
  await user.click(screen.getByTestId('global-search-tab-drive'))
  await act(() => queryClient.invalidateQueries({ queryKey: ['global-search', 'wiki'], refetchType: 'none' }))
  held = true
  await user.click(screen.getByTestId('global-search-tab-wiki'))
  await screen.findByTestId('global-search-hit-wiki:20')
  await waitFor(() => expect(queryClient.isFetching()).toBe(1))

  reachEnd()
  release()
  expect(await screen.findByTestId('global-search-hit-wiki:21')).toBeInTheDocument()
  expect(next).toBe(1)
})

/** 그 안내의 「다시 시도」 단추. */
const retryButton = (testId: string) => within(screen.getByTestId(testId)).getByRole('button', { name: '다시 시도' })

/** 첫 요청은 500, 그 뒤 요청은 release() 까지 붙잡았다가 노트 1건을 준다. calls() 는 받은 요청 수. */
function failThenHeldWiki() {
  let calls = 0
  const { promise, release } = gate()
  const handler = http.get(`${API}/wiki/search`, async () => {
    calls += 1
    if (calls === 1) return new HttpResponse(null, { status: 500 })
    await promise
    return HttpResponse.json([wikiRow(1)])
  })
  return { handler, release, calls: () => calls }
}

/** 다시 받는 동안 — 같은 단추와 초점이 남고 뼈대로 바뀌지 않으며, 더 눌러도 요청이 늘지 않는다. */
async function expectRetryKept(testId: string, retry: HTMLElement) {
  await waitFor(() => expect(retry).toHaveAttribute('aria-busy', 'true'))
  expect(retryButton(testId)).toBe(retry)
  expect(retry).toHaveAttribute('aria-disabled', 'true')
  expect(retry).toHaveFocus()
  expect(screen.queryByTestId('global-search-loading')).toBeNull()
}

test('끊긴 채 「전체」 탭에서 찾으면 묶음마다 끊김을 알리고 「맞는 것이 없습니다」라고 읽지 않는다(WP-3473)', async () => {
  const { user } = renderScreen(<SearchTrigger />, { path: '/', handlers: [wikiHandler([wikiRow(1)]), ...emptyApis()] })
  const input = await openPalette(user)
  goOffline()
  fireEvent.change(input, { target: { value: '배포' } })

  await waitFor(() => expect(screen.getByTestId('global-search-status')).toHaveTextContent(LIST_PAUSED_LABEL))
  for (const { id } of SEARCH_TABS.filter((tab) => tab.id !== 'all')) {
    const notice = screen.getByTestId(`global-search-retry-${id}`)
    expect(notice).toHaveTextContent(LIST_PAUSED_LABEL)
    expect(notice).toHaveClass('text-muted-foreground')
  }
  expect(screen.queryByTestId('global-search-loading')).toBeNull()
  expect(screen.queryByText(/맞는 것이 없습니다/)).toBeNull()

  goOnline()
  expect(await screen.findByTestId('global-search-hit-wiki:1')).toBeInTheDocument()
  await waitFor(() => expect(screen.queryByTestId(/^global-search-retry-/)).toBeNull())
})

test('실패한 묶음을 끊긴 채 다시 시도해도 같은 단추와 초점이 남고, 받으면 초점이 검색 입력칸으로 간다(WP-3473)', async () => {
  const wiki = failThenHeldWiki()
  const { user } = renderScreen(<SearchTrigger />, { path: '/', handlers: [wiki.handler, ...emptyApis()] })
  const input = await openPalette(user)
  fireEvent.change(input, { target: { value: '배포' } })
  await screen.findByTestId('global-search-retry-wiki')
  const retry = retryButton('global-search-retry-wiki')

  goOffline()
  await user.click(retry)
  await waitFor(() => expect(screen.getByTestId('global-search-retry-wiki')).toHaveTextContent(LIST_PAUSED_LABEL))
  expect(retryButton('global-search-retry-wiki')).toBe(retry)
  expect(retry).toHaveFocus()

  goOnline()
  await expectRetryKept('global-search-retry-wiki', retry)
  // 받는 동안에도 끊김 문구와 흐린 색 그대로 — 오류색으로 바뀌거나 alert 로 다시 읽히지 않는다.
  const notice = screen.getByTestId('global-search-retry-wiki')
  expect(notice).toHaveTextContent(LIST_PAUSED_LABEL)
  expect(notice).toHaveClass('text-muted-foreground')
  expect(screen.queryByRole('alert')).toBeNull()
  await user.click(retry)
  expect(wiki.calls()).toBe(2)

  wiki.release()
  expect(await screen.findByTestId('global-search-hit-wiki:1')).toBeInTheDocument()
  await waitFor(() => expect(input).toHaveFocus())
})

test('일부 묶음만 멈추면 받은 결과와 끊김을 함께 알린다(WP-3473)', async () => {
  const wiki = failThenHeldWiki()
  const { user } = renderScreen(<SearchTrigger />, { path: '/', handlers: [issueHandler(), wiki.handler, ...emptyApis()] })
  fireEvent.change(await openPalette(user), { target: { value: '배포' } })
  await screen.findByTestId('global-search-retry-wiki')
  await screen.findByTestId('global-search-hit-issues:issue:1')

  goOffline()
  await user.click(retryButton('global-search-retry-wiki'))
  await waitFor(() =>
    expect(screen.getByTestId('global-search-status').textContent).toBe(`전체 결과 1건. ${LIST_PAUSED_LABEL}`),
  )
  expect(screen.getByTestId('global-search-hit-issues:issue:1')).toBeInTheDocument()
})

test('종류 탭의 첫 결과를 실패 뒤 다시 받는 동안 같은 단추와 초점이 남고, 받으면 초점이 검색 입력칸으로 간다(WP-3473)', async () => {
  const wiki = failThenHeldWiki()
  const { user } = renderScreen(<SearchTrigger />, { path: '/wiki', handlers: [wiki.handler, ...emptyApis()] })
  const input = await openPalette(user)
  fireEvent.change(input, { target: { value: '배포' } })
  await screen.findByTestId('global-search-error')
  const retry = retryButton('global-search-error')

  await user.click(retry)
  await expectRetryKept('global-search-error', retry)
  expect(screen.getByTestId('global-search-error')).toHaveTextContent('불러오지 못했습니다')

  wiki.release()
  expect(await screen.findByTestId('global-search-hit-wiki:1')).toBeInTheDocument()
  await waitFor(() => expect(input).toHaveFocus())
})

test('종류 탭의 첫 결과를 끊겼다 다시 받는 동안 같은 단추와 초점이 남고, 받으면 초점이 검색 입력칸으로 간다(WP-3473)', async () => {
  const { promise, release } = gate()
  const wiki = http.get(`${API}/wiki/search`, async () => {
    await promise
    return HttpResponse.json([wikiRow(1)])
  })
  const { user } = renderScreen(<SearchTrigger />, { path: '/wiki', handlers: [wiki, ...emptyApis()] })
  const input = await openPalette(user)
  goOffline()
  fireEvent.change(input, { target: { value: '배포' } })
  await waitFor(() => expect(screen.getByTestId('global-search-error')).toHaveTextContent(LIST_PAUSED_LABEL))
  const retry = retryButton('global-search-error')
  act(() => retry.focus())

  goOnline()
  await expectRetryKept('global-search-error', retry)
  const notice = screen.getByTestId('global-search-error')
  expect(notice).toHaveTextContent(LIST_PAUSED_LABEL)
  expect(notice).toHaveClass('text-muted-foreground')
  // 실제로 멈춘 것은 아니므로 읽기 도구 안내(status)는 비운다.
  expect(pausedAnnounced(LIST_PAUSED_LABEL)).toBe(false)

  release()
  expect(await screen.findByTestId('global-search-hit-wiki:1')).toBeInTheDocument()
  await waitFor(() => expect(input).toHaveFocus())
})

test('종류 탭의 다음 쪽을 다시 받는 동안 단추를 잠그고, 받으면 초점이 검색 입력칸으로 간다(WP-3473)', async () => {
  const io = controlIntersection()
  const { promise, release } = gate()
  let next = 0
  const wiki = http.get(`${API}/wiki/search`, async ({ request }) => {
    if (new URL(request.url).searchParams.get('offset') !== '20') {
      return HttpResponse.json(Array.from({ length: 20 }, (_, i) => wikiRow(i + 1)))
    }
    next += 1
    if (next === 1) return new HttpResponse(null, { status: 500 })
    await promise
    return HttpResponse.json([wikiRow(21)])
  })
  const { user } = renderScreen(<SearchTrigger />, { path: '/wiki', handlers: [wiki, ...emptyApis()] })
  const input = await openPalette(user)
  fireEvent.change(input, { target: { value: '배포' } })
  await screen.findByTestId('global-search-hit-wiki:20')
  await reachEnd(io, 'global-search-scroll')
  await screen.findByTestId('global-search-error')
  const retry = retryButton('global-search-error')

  await user.click(retry)
  await waitFor(() => expect(retry).toHaveAttribute('aria-busy', 'true'))
  await user.click(retry)
  expect(retry).toHaveFocus()
  expect(next).toBe(2)

  release()
  expect(await screen.findByTestId('global-search-hit-wiki:21')).toBeInTheDocument()
  await waitFor(() => expect(input).toHaveFocus())
})

test('받는 동안 다른 곳으로 옮긴 초점은 빼앗지 않는다(WP-3473)', async () => {
  const wiki = failThenHeldWiki()
  const { user } = renderScreen(<SearchTrigger />, { path: '/wiki', handlers: [wiki.handler, ...emptyApis()] })
  fireEvent.change(await openPalette(user), { target: { value: '배포' } })
  await screen.findByTestId('global-search-error')
  const retry = retryButton('global-search-error')
  await user.click(retry)
  await expectRetryKept('global-search-error', retry)

  const elsewhere = screen.getByTestId('global-search-tab-wiki')
  act(() => elsewhere.focus())
  wiki.release()
  expect(await screen.findByTestId('global-search-hit-wiki:1')).toBeInTheDocument()
  await settleAbsence()
  expect(elsewhere).toHaveFocus()
})
