// 노트 휴대폰 화면 — 없는 공간·잘못된 주소 안내, ⋯ 메뉴의 공유 창, 받는 사람 공유 화면의 「공유된 페이지」 선택 상자(WP-971, WP-995, WP-983).
// 휴대폰 분기(useIsMobile)의 조건부 렌더·이동은 브라우저 없이 판정되므로 wiki-space-unavailable(모바일) · wiki-share-owner(휴대폰 ⋯) ·
// wiki-share-view(휴대폰 선택 상자) · mobile/wiki-revisions(‹ 뒤로가기 이동) 에서 옮겼다. 표식이 헤더 폭 안에 드는지(@layout)는 E2E 에 남는다.
// matchMedia 결과가 파일 안에서 캐시되므로 휴대폰 뷰포트 판정만 이 파일에 모은다. 노트 모듈(레이아웃 + 페이지)은 AppLayout 의 상태
// Provider(모바일 크롬·AI)만 감싸 renderScreen 으로 띄운다 — 탭바·AI 시트·인증 부팅은 건너뛴다(WP-1002). 받는 사람 공유 화면은 앱 셸 밖이라 그대로 띄운다.
import { screen, waitFor, within } from '@testing-library/react'
import { http, HttpResponse, type RequestHandler } from 'msw'
import { Route, Routes } from 'react-router-dom'
import { afterEach, describe, expect, test, vi } from 'vitest'

import { withAppProviders } from '@/test/kits/appProviders'
import { attachSilentCollab,editorSideHandlers } from '@/test/kits/wiki/testkit-b3-msw'
import { shellHandlers } from '@/test/msw/baseHandlers'
import { renderScreen } from '@/test/renderScreen'
import { mockViewport } from '@/test/viewport'
import type { WikiPageShare, WikiPageShareState, WikiRevisionList, WikiShareResolved } from '@/types/wiki'

import { wikiPageDetail, wikiPageSummary, wikiSpace } from '../../../e2e/factories/wiki.factory'
import { WikiModuleRoutes } from './testkit-b3'
import { WikiSharePage } from './WikiSharePage'

mockViewport()

const MINE = wikiSpace({ id: 1, type: 'PERSONAL', name: '내 노트', role: 'OWNER' })

/** 노트 모듈(레이아웃 + 페이지)을 앱 상태 Provider 와 띄운다 — 모바일 헤더가 부르는 부가 조회는 shellHandlers 가 받는다. */
const renderModule = (path: string, handlers: RequestHandler[]) =>
  renderScreen(withAppProviders(<WikiModuleRoutes />), { path, handlers: [...handlers, ...shellHandlers] })

/** 노트 모듈(휴대폰) — 내 공간은 1번 하나, 8번 공간 트리는 서버처럼 404. */
function openModule(path: string) {
  attachSilentCollab()
  return renderModule(path, [
      ...editorSideHandlers,
      http.get('/api/v1/wiki/spaces', () => HttpResponse.json([MINE])),
      http.get('/api/v1/wiki/spaces/8/pages', () => HttpResponse.json({ message: '위키 공간을 찾을 수 없습니다: 8' }, { status: 404 })),
      http.get('/api/v1/wiki/spaces/:id/pages', () => HttpResponse.json([])),
  ])
}

describe('휴대폰 — 없는 공간·잘못된 주소', () => {
  test('볼 수 없는 공간 주소는 만들기 대신 안내와 「노트 목록으로」를 보이고, 누르면 내 공간으로 간다(WP-559)', async () => {
    const { user, location } = openModule('/wiki/spaces/8')
    const notice = await screen.findByTestId('wiki-space-unavailable')
    expect(notice).toHaveTextContent('노트 공간을 찾을 수 없습니다')
    expect(screen.getAllByRole('heading', { level: 1, name: '노트 공간을 찾을 수 없습니다' }).length).toBeGreaterThan(0)
    expect(screen.queryByRole('button', { name: '새 페이지 만들기' })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: '새 페이지' })).not.toBeInTheDocument()
    await user.click(within(notice).getByRole('button', { name: '노트 목록으로' }))
    await waitFor(() => expect(location()).toBe('/wiki/spaces/1'))
    await waitFor(() => expect(screen.queryByTestId('wiki-space-unavailable')).not.toBeInTheDocument())
  })

  test('숫자가 아닌 노트 주소는 오류 화면 대신 없는 공간·페이지 안내를 보인다(WP-612)', async () => {
    const first = openModule('/wiki/spaces/1/pages/undefined')
    expect(await screen.findByTestId('wiki-page-unavailable')).toHaveTextContent('페이지를 불러올 수 없습니다')
    expect(screen.queryByText('페이지를 불러오는 중 문제가 발생했습니다')).not.toBeInTheDocument()
    first.unmount()
    openModule('/wiki/spaces/abc/pages/undefined')
    const notices = await screen.findAllByTestId('wiki-space-unavailable')
    expect(notices.some((n) => n.textContent?.includes('노트 공간을 찾을 수 없습니다'))).toBe(true)
    expect(screen.queryByText('페이지를 불러오는 중 문제가 발생했습니다')).not.toBeInTheDocument()
  })
})

describe('휴대폰 — 공유', () => {
  test('헤더 공유 버튼 대신 「공유 중」 표식과 ⬆︎ 공유 시트의 「외부 공유 링크…」로 공유 창을 연다(WP-1234)', async () => {
    const share: WikiPageShare = {
      pageId: 101, token: 'wsh_owner1', audience: 'WORKSPACE', permission: 'VIEW', includeChildren: false, people: [], groups: [],
      createdBy: { userId: 1, name: '나' }, createdAt: '2026-10-20T00:00:00Z', updatedAt: '2026-10-20T00:00:00Z',
      expiresAt: null, lastAccessedAt: null, viewCount: 0,
    }
    const state: WikiPageShareState = { share, externalShareEnabled: true, inheritedFrom: null, accessRequests: [], excludedFromParent: false, excludedPages: [] }
    attachSilentCollab()
    const { user } = renderModule('/wiki/spaces/9/pages/101', [
        ...editorSideHandlers,
        http.get('/api/v1/wiki/spaces', () => HttpResponse.json([wikiSpace({ id: 9, type: 'PERSONAL', name: '내 노트', role: 'OWNER' })])),
        http.get('/api/v1/wiki/spaces/9/pages', () => HttpResponse.json([{ ...wikiPageSummary({ id: 101, title: '제품 로드맵' }), share: { audience: 'WORKSPACE', includeChildren: false } }])),
        http.get('/api/v1/wiki/spaces/9/members', () => HttpResponse.json([])),
        http.get('/api/v1/wiki/pages/101', () => HttpResponse.json(wikiPageDetail({ id: 101, spaceId: 9, title: '제품 로드맵', shared: true }))),
        http.get('/api/v1/wiki/pages/101/summary', () => HttpResponse.json({ summary: null, status: 'TOO_SHORT', summaryVersion: null, pageVersion: 1, summarizedAt: null })),
        http.get('/api/v1/wiki/pages/101/share', () => HttpResponse.json(state)),
        http.get('/api/v1/wiki/pages/101/share/events', () => HttpResponse.json([])),
        http.get('/api/v1/members', () => HttpResponse.json({ content: [], page: 0, size: 20, totalElements: 0, totalPages: 0 })),
    ])
    expect(await screen.findByTestId('wiki-page-shared-badge')).toBeInTheDocument()
    expect(screen.queryByTestId('wiki-share-button')).not.toBeInTheDocument()
    // ⋯ 에는 공유 항목이 없다 — 링크·공유는 ⬆︎ 시트에 모았다.
    await user.click(screen.getByTestId('wiki-page-menu'))
    expect(await screen.findByTestId('wiki-menu-source')).toBeInTheDocument()
    expect(screen.queryByTestId('wiki-menu-share')).not.toBeInTheDocument()
    await user.keyboard('{Escape}')
    await user.click(screen.getByTestId('mobile-share-button'))
    let sheet = await screen.findByTestId('share-sheet')
    // 시트 머리는 노트 제목. 「링크 복사」는 스페이스를 몰라도 열리는 노트 링크를 복사한다.
    expect(within(sheet).getByRole('heading')).toHaveTextContent('제품 로드맵')
    await user.click(within(sheet).getByTestId('mobile-action-copy-link'))
    await waitFor(async () => expect(await navigator.clipboard.readText()).toBe(`${window.location.origin}/wiki/open/101`))
    await waitFor(() => expect(screen.queryByTestId('share-sheet')).not.toBeInTheDocument())
    await user.click(screen.getByTestId('mobile-share-button'))
    sheet = await screen.findByTestId('share-sheet')
    await user.click(within(sheet).getByTestId('mobile-action-external-share'))
    const dialog = await screen.findByTestId('wiki-share-dialog')
    await waitFor(() => expect(within(dialog).getByTestId('wiki-share-url')).toHaveValue(`${window.location.origin}/wiki/share/wsh_owner1`))
  })

  test('받는 사람 공유 화면은 트리 대신 「공유된 페이지」 선택 상자로 하위 페이지 주소로 옮긴다', async () => {
    const TOKEN = 'wsh_e2eShare1'
    const resolved: WikiShareResolved = {
      rootPageId: 31, spaceId: 9, permission: 'VIEW', includeChildren: true, sharedBy: { userId: 2, name: '김민지' }, member: false,
      pages: [wikiPageSummary({ id: 31, title: '제품 로드맵' }), wikiPageSummary({ id: 32, parentId: 31, title: '하반기 계획' })],
    }
    attachSilentCollab()
    const { user, location } = renderScreen(
      <Routes>
        <Route path="/wiki/share/:token" element={<WikiSharePage />} />
        <Route path="/wiki/share/:token/pages/:pageId" element={<WikiSharePage />} />
      </Routes>,
      {
        path: `/wiki/share/${TOKEN}`,
        handlers: [
          ...editorSideHandlers,
          http.get('/api/v1/wiki/spaces', () => HttpResponse.json([MINE])),
          http.get(`/api/v1/wiki/shares/${TOKEN}`, () => HttpResponse.json(resolved)),
          http.get('/api/v1/wiki/pages/:id', ({ params }) => HttpResponse.json(wikiPageDetail({ id: Number(params.id), spaceId: 9 }))),
          http.get('/api/v1/wiki/pages/:id/summary', () => HttpResponse.json({ summary: null, status: 'TOO_SHORT', summaryVersion: null, pageVersion: 1, summarizedAt: null })),
        ],
      },
    )
    const select = await screen.findByRole('combobox', { name: '공유된 페이지' })
    expect(screen.queryByTestId('wiki-share-tree')).not.toBeInTheDocument()
    await waitFor(() => expect(select).toHaveValue('31'))
    await user.selectOptions(select, '32')
    await waitFor(() => expect(location()).toBe(`/wiki/share/${TOKEN}/pages/32`))
    await waitFor(() => expect(screen.getByRole('combobox', { name: '공유된 페이지' })).toHaveValue('32'))
  })
})

// ── 휴대폰 버전 기록(mobile/wiki-revisions) — ‹ 는 시스템 뒤로가기와 같다 ─────────────────────────────
// 가려진 제목 입력의 포커스 해제(inert)·44px 하단 고정은 jsdom 이 못 재므로 E2E 에 남는다.

const REV_PAGE = 282
const REV_TITLE = '10월 1주차 스프린트 리뷰'
const REV_EDITOR = { id: 5, name: '이영희' }
const revEntry = (version: number, iso: string) => ({
  version, title: REV_TITLE, editedAt: new Date(iso).toISOString(), createdAt: new Date(iso).toISOString(),
  reason: 'SESSION' as const, editors: [REV_EDITOR], aiActor: null,
})
const REV_LIST: WikiRevisionList = {
  current: { version: 7, editedAt: new Date('2026-10-07T14:50:00+09:00').toISOString(), editors: [REV_EDITOR] },
  items: [
    revEntry(5, '2026-10-07T14:05:00+09:00'),
    revEntry(4, '2026-10-07T11:20:00+09:00'),
  ],
}

// openRevisionsMobile 이 Date 만 가짜로 돌리므로 테스트가 끝나면 진짜 타이머로 되돌린다.
afterEach(() => vi.useRealTimers())

/** 버전 기록 층 — 날짜 표기가 실행 시각에 흔들리지 않게 Date 만 2026-10-07 15:00(KST)으로 고정한다. */
function openRevisionsMobile(search: string) {
  vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-10-07T15:00:00+09:00') })
  attachSilentCollab()
  return renderModule(`/wiki/spaces/1/pages/${REV_PAGE}${search}`, [
    ...editorSideHandlers,
    http.get('/api/v1/wiki/spaces', () => HttpResponse.json([MINE])),
    http.get('/api/v1/wiki/spaces/1/pages', () => HttpResponse.json([wikiPageSummary({ id: REV_PAGE, title: REV_TITLE })])),
    http.get('/api/v1/wiki/spaces/:id/members', () => HttpResponse.json([])),
    http.get(`/api/v1/wiki/pages/${REV_PAGE}`, () => HttpResponse.json(wikiPageDetail({ id: REV_PAGE, spaceId: 1, title: REV_TITLE }))),
    http.get(`/api/v1/wiki/pages/${REV_PAGE}/revisions`, () => HttpResponse.json(REV_LIST)),
    http.get(`/api/v1/wiki/pages/${REV_PAGE}/revisions/:v`, ({ params }) => {
      const item = REV_LIST.items.find((i) => i.version === Number(params.v))
      return HttpResponse.json({ ...item, body: `${params.v}판 본문` })
    }),
  ])
}
const REV_PATH = `/wiki/spaces/1/pages/${REV_PAGE}`
const previewBack = () => within(screen.getByTestId('wiki-revision-mobile-preview')).getByTestId('mobile-back')
const listBack = () => within(screen.getByTestId('wiki-revision-mobile')).getAllByTestId('mobile-back')[0]

describe('휴대폰 — 버전 기록 ‹ 뒤로가기', () => {
  test('목록에서 고른 판의 미리보기 ‹ 는 목록으로, 목록 ‹ 는 노트로 닫는다', async () => {
    const { user, location } = openRevisionsMobile('?history=1')
    await user.click(await screen.findByTestId('wiki-revision-item-4'))
    await waitFor(() => expect(within(screen.getByTestId('wiki-revision-mobile-preview')).getByTestId('mobile-back-title')).toHaveTextContent('11:20 버전'))
    expect(location()).toMatch(/[?&]rev=4/)

    await user.click(previewBack())
    await waitFor(() => expect(screen.queryByTestId('wiki-revision-mobile-preview')).not.toBeInTheDocument())
    expect(location()).toMatch(/[?&]history=1/)
    expect(location()).not.toMatch(/rev=/)
    await user.click(listBack())
    await waitFor(() => expect(screen.queryByTestId('wiki-revision-mobile')).not.toBeInTheDocument())
    expect(location()).toBe(REV_PATH)
  })

  test('미리보기 주소로 바로 들어와도 ‹ 는 목록 → 노트 순으로 닫는다', async () => {
    const { user, location } = openRevisionsMobile('?history=1&rev=5')
    await waitFor(() => expect(within(screen.getByTestId('wiki-revision-mobile-preview')).getByTestId('mobile-back-title')).toHaveTextContent('14:05 버전'))

    await user.click(previewBack())
    await waitFor(() => expect(screen.queryByTestId('wiki-revision-mobile-preview')).not.toBeInTheDocument())
    expect(screen.getByTestId('wiki-revision-mobile')).toBeInTheDocument()
    expect(location()).toBe(`${REV_PATH}?history=1`)
    await user.click(listBack())
    await waitFor(() => expect(screen.queryByTestId('wiki-revision-mobile')).not.toBeInTheDocument())
    expect(location()).toBe(REV_PATH)
  })
})
