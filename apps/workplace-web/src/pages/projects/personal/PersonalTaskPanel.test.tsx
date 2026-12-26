// WP-2113: 데스크톱 개인 태스크 패널 제목 저장에 version 을 싣는지 — 화면 테스트(WP-971, 판정 기준은 PATCH 요청 본문).
// 저장 직전 캐시의 version 을 그대로 쓰면, 편집하는 사이 다른 곳에서 작업이 갱신됐을 때(재조회·SSE) 그새 올라간 version 을 싣고
// 남이 먼저 바꾼 제목을 모른 채 덮어쓴다 — 편집 시작 시점의 version 을 고정해 싣는지 모바일(PersonalTaskMobile.test)과 같이 본다.
import { act, screen, waitFor, within } from '@testing-library/react'
import { http, HttpResponse } from 'msw'
import { Route, Routes } from 'react-router-dom'
import { afterEach, expect, test, vi } from 'vitest'

import { useRegisterShareTarget } from '@/components/share/useRegisterShareTarget'
import { useShareHotkeys } from '@/components/share/useShareHotkeys'
import { PersonalProjectDetail } from '@/pages/projects/personal/PersonalProjectDetail'
import { shellHandlers } from '@/test/msw/baseHandlers'
import { renderScreen } from '@/test/renderScreen'
import { mockViewport } from '@/test/viewport'

import { createIssue, createIssueDetail, createIssueSearchResponse } from '../../../../e2e/factories/issue.factory'
import { createProject } from '../../../../e2e/factories/project.factory'

// 한 파일 = 뷰포트 하나 — 패널은 데스크톱 폭에서만 넓은 모달로 뜬다(모바일은 전체 화면 PersonalTaskMobile).
mockViewport({ width: 1440, height: 900, pointer: 'fine' })

afterEach(() => {
  vi.restoreAllMocks()
  // ⋯ 메뉴 테스트가 흉내 낸 설치 앱 표식 — 단언이 중간에 실패해도 다음 테스트로 새지 않게 여기서 지운다.
  delete (navigator as Navigator & { standalone?: boolean }).standalone
})

/** 1번 작업의 링크 — 팀 이슈와 같은 /projects/<KEY>/issues/<n> 주소. */
const taskLink = () => `${window.location.origin}/projects/${KEY}/issues/1`

const KEY = 'PME'
const TITLE = '연말정산 증빙서류 정리'
const BASE = `/api/v1/projects/${KEY}`
const PROJECT = createProject({ id: 7, key: KEY, name: '개인 작업', type: 'PERSONAL', isDefault: true })

/**
 * version 을 추적하는 개인 프로젝트 스텁 — 상세 GET 은 서버 version 을 그대로 싣고, PATCH 는 받은 본문을 server.patches 에 모은다.
 * 상세 재조회 수(detailGets)로 「다른 곳에서 갱신된 뒤」 시점을 잡을 수 있게 한다(모바일 테스트와 같은 방식).
 */
function stubVersioned() {
  // fail — 참이면 상세 GET 이 500 을 돌려준다(다시 불러오기 실패를 흉내 낸다, WP-2637 리뷰 후속).
  const server = { version: 3, detailGets: 0, patches: [] as Record<string, unknown>[], fail: false }
  const issue = () => createIssue({ projectKey: KEY, number: 1, title: TITLE, version: server.version })
  const detail = () => createIssueDetail({ summary: issue(), body: '영수증은 드라이브 폴더에 있음' })
  const handlers = [
    http.get(BASE, () => HttpResponse.json(PROJECT)),
    http.get(`${BASE}/issues`, () => HttpResponse.json(createIssueSearchResponse([issue()]))),
    http.get(`${BASE}/issues/1`, () => {
      server.detailGets++
      if (server.fail) return HttpResponse.json({ message: 'boom' }, { status: 500 })
      return HttpResponse.json(detail())
    }),
    http.patch(`${BASE}/issues/1`, async ({ request }) => {
      server.patches.push((await request.json()) as Record<string, unknown>)
      return HttpResponse.json(detail())
    }),
    ...['watchers', 'attachments', 'drive-links', 'labels'].map((sub) => http.get(`${BASE}/issues/1/${sub}`, () => HttpResponse.json([]))),
  ]
  return { server, handlers }
}

/** ?task=1 데스크톱 모달을 열고 제목 표시가 뜰 때까지 기다린다. */
async function openPanel() {
  const stub = stubVersioned()
  const view = renderScreen(
    <Routes>
      <Route path="/projects/:key" element={<PersonalProjectDetail project={PROJECT} onOpenCreate={() => {}} />} />
    </Routes>,
    { path: `/projects/${KEY}?task=1`, handlers: [...stub.handlers, ...shellHandlers] },
  )
  await screen.findByTestId('personal-task-modal')
  await screen.findByTestId('personal-task-panel-title')
  return { ...view, server: stub.server }
}

// WP-2113: 제목 저장 요청에 편집 시작 시점의 version 을 싣는다 — 안 싣거나 저장 시점 캐시로 싣면 남이 먼저 바꾼 제목을 덮어쓴다.
test('제목 저장 요청에 version 을 넣는다', async () => {
  const { user, server, queryClient } = await openPanel()
  const modal = screen.getByTestId('personal-task-modal')

  // 제목 편집 시작 — 아래서 싣는 version 을 이 시점(3)으로 고정한다.
  await user.click(within(modal).getByTestId('issue-title-edit'))
  const input = await within(modal).findByTestId('issue-title-input')
  await user.clear(input)
  await user.paste('새 제목')

  // 편집하는 사이 다른 곳에서 작업이 저장됐다 — 서버 version 3 → 4, 화면도 재조회로 다시 받는다(SSE·창 전환과 같은 갱신).
  server.version = 4
  const getsBefore = server.detailGets
  await act(() => queryClient.invalidateQueries())
  await waitFor(() => expect(server.detailGets).toBeGreaterThan(getsBefore))

  // 저장(Enter) — 요청 본문은 편집을 시작할 때의 version 을 싣는다(저장 시점 캐시의 4 가 아니라 3).
  await user.keyboard('{Enter}')
  await waitFor(() => expect(server.patches).toHaveLength(1))
  expect(server.patches[0]).toMatchObject({ title: '새 제목', version: 3 })
})

// WP-2637: 개인 작업 상세도 링크 공유 대상 — 열려 있는 동안 ⇧⌘, 가 이 작업의 링크를 복사한다.
// 단축키 리스너는 앱에선 AppLayout 이 건다 — renderScreen 은 셸이 없어 같은 훅을 함께 띄운다.
function ShareHotkeysHost() {
  useShareHotkeys()
  return null
}

test('열린 개인 작업에서 ⇧⌘, 를 누르면 이 작업의 링크를 복사하고 토스트를 띄운다', async () => {
  const stub = stubVersioned()
  renderScreen(
    <>
      <ShareHotkeysHost />
      <Routes>
        <Route path="/projects/:key" element={<PersonalProjectDetail project={PROJECT} onOpenCreate={() => {}} />} />
      </Routes>
    </>,
    { path: `/projects/${KEY}?task=1`, handlers: [...stub.handlers, ...shellHandlers] },
  )
  await screen.findByTestId('personal-task-panel-title')
  // 제목 표시는 데이터 전에도 뜬다(자리 글자 「작업」) — 상세가 도착해 공유 대상이 등록된 뒤(실제 제목이 보임) 누른다.
  await screen.findAllByText(TITLE)
  // 단축키는 Mac 이면 ⌘, 그 밖은 Ctrl 만 받는다 — 플랫폼을 Windows 로 고정해 Ctrl+Shift+, 를 보낸다.
  vi.spyOn(navigator, 'platform', 'get').mockReturnValue('Win32')
  act(() => {
    window.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, cancelable: true, code: 'Comma', key: '<', ctrlKey: true, shiftKey: true }))
  })
  await waitFor(async () => expect(await navigator.clipboard.readText()).toBe(taskLink()))
  expect(await screen.findByText('링크를 복사했어요')).toBeInTheDocument()
})

// WP-2637: 머리의 🔗 는 누르면 바로 복사하고, ⋯ 에는 키 복사·브라우저에서 열기가 있다(팀 이슈 상세와 같은 단추).
test('머리의 🔗 를 누르면 이 작업의 링크를 복사하고 토스트를 띄운다', async () => {
  const { user } = await openPanel()
  const modal = screen.getByTestId('personal-task-modal')
  await user.click(within(modal).getByRole('button', { name: /^링크 복사 (⇧⌘,|Ctrl\+Shift\+,)$/ }))
  await waitFor(async () => expect(await navigator.clipboard.readText()).toBe(taskLink()))
  expect(await screen.findByText('링크를 복사했어요')).toBeInTheDocument()
})

test('⋯ 메뉴에 키 복사·브라우저에서 열기가 있고 키 복사는 이슈 키를 복사한다', async () => {
  // 「브라우저에서 열기」는 설치된 앱(standalone)에만 보인다 — iOS 홈 화면 앱 표식으로 흉내 낸다(issueLinkShare.test 와 같게).
  Object.defineProperty(navigator, 'standalone', { value: true, configurable: true })
  const { user } = await openPanel()
  await user.click(within(screen.getByTestId('personal-task-modal')).getByTestId('issue-link-menu'))
  await screen.findByTestId('menu-copy-key')
  expect(screen.getByTestId('menu-open-in-browser')).toBeVisible()
  await user.click(screen.getByTestId('menu-copy-key'))
  await waitFor(async () => expect(await navigator.clipboard.readText()).toBe(`${KEY}-1`))
})

// 로딩·404 중엔 공유 대상이 없어 단추가 없다 — 존재하지 않는 작업(?task=99)으로 연다.
test('작업을 못 찾으면(404) 링크 단추가 없다', async () => {
  const stub = stubVersioned()
  renderScreen(
    <Routes>
      <Route path="/projects/:key" element={<PersonalProjectDetail project={PROJECT} onOpenCreate={() => {}} />} />
    </Routes>,
    {
      path: `/projects/${KEY}?task=99`,
      handlers: [http.get(`${BASE}/issues/99`, () => HttpResponse.json({ message: 'not found' }, { status: 404 })), ...stub.handlers, ...shellHandlers],
    },
  )
  // 404 가 처리돼 not-found 화면이 뜬 뒤에야 부재를 본다 — 그 전엔 로딩이라 단추가 없는 게 당연해 거짓 통과한다.
  await screen.findByTestId('personal-task-panel-notfound')
  expect(screen.queryByTestId('copy-link-button')).not.toBeInTheDocument()
  expect(screen.queryByTestId('issue-link-menu')).not.toBeInTheDocument()
})

// WP-2637 리뷰 후속: 다시 불러오기가 실패하면(500) 옛 data 가 남아도 공유 대상을 내린다 — 🔗·⋯ 가 사라진다.
test('다시 불러오기가 500 으로 실패하면 링크 단추가 사라진다', async () => {
  const { server, queryClient } = await openPanel()
  const modal = screen.getByTestId('personal-task-modal')
  expect(await within(modal).findByTestId('issue-link-menu')).toBeInTheDocument()
  server.fail = true
  await act(() => queryClient.invalidateQueries())
  await waitFor(() => expect(within(modal).queryByTestId('issue-link-menu')).not.toBeInTheDocument())
  expect(within(modal).queryByRole('button', { name: /^링크 복사/ })).not.toBeInTheDocument()
})

// WP-2637 리뷰 후속: 모달은 페이지 위 대화상자라 overlay 층 — 아래 목록이 줄 선택(selection)을 등록해 둬도 단축키는 이 작업을 쓴다.
const OTHER_ROW = { kind: 'issue', url: 'https://example.test/other', title: '다른 줄', key: 'PME-9' } as const
function SelectionTargetHost() {
  useRegisterShareTarget(OTHER_ROW, 'selection')
  return null
}

test('목록 줄 선택이 등록돼 있어도 열린 모달의 ⇧⌘, 는 이 작업의 링크를 복사한다', async () => {
  const stub = stubVersioned()
  renderScreen(
    <>
      <ShareHotkeysHost />
      <SelectionTargetHost />
      <Routes>
        <Route path="/projects/:key" element={<PersonalProjectDetail project={PROJECT} onOpenCreate={() => {}} />} />
      </Routes>
    </>,
    { path: `/projects/${KEY}?task=1`, handlers: [...stub.handlers, ...shellHandlers] },
  )
  await screen.findAllByText(TITLE)
  vi.spyOn(navigator, 'platform', 'get').mockReturnValue('Win32')
  act(() => {
    window.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, cancelable: true, code: 'Comma', key: '<', ctrlKey: true, shiftKey: true }))
  })
  await waitFor(async () => expect(await navigator.clipboard.readText()).toBe(taskLink()))
})
