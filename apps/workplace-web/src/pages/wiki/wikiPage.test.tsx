// 노트 화면(사이드바 + /wiki 진입 + 페이지 본문·헤더) — 화면 테스트(WP-971, WP-995, WP-983).
// /wiki 진입 복원·기본 화면, 빈·로딩·없는 공간/페이지 안내, 헤더 ⋯(삭제·소스·기록·전체 폭)·AI 버튼 권한, AI 배지, 백링크,
// 공유 창(외부 공개·재발급·해제·접근 요청)·읽기 전용 숨김, 버전 기록 목록·뒤로 가기·복원 실패·뷰어는 브라우저 없이 판정되므로
// wiki.spec · wiki-last-visited · wiki-space-unavailable · wiki-space-create · wiki-header · wiki-full-width · wiki-permissions ·
// wiki-markdown-source · wiki-mentions · wiki-ai · wiki-summary · wiki-share-owner · wiki-revisions 에서 옮겼다.
// 본문(동기화 서버) 내용·입력·클립보드·기하는 E2E 에 남는다 — 여기선 /collab 연결을 받기만 하고(silentCollab) 본문은 동기화하지 않는다.
// App·인증 부팅 없이 노트 모듈 라우트만 renderScreen 으로 띄운다(WikiModuleRoutes).
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react'
import { http, HttpResponse, type RequestHandler } from 'msw'
import { toast } from 'sonner'
import { afterEach, describe, expect, test, vi } from 'vitest'

import { isEditorWarm, resetEditorWarmForTest } from '@/components/wiki/wikiEditorWarmState'
import { isShareExpired } from '@/components/wiki/wikiShare'
import { wikiKeys } from '@/hooks/queries/wikiKeys'
import { openCollabSession } from '@/lib/collab/collabSession'
import { shareTargetStore } from '@/lib/shareTarget'
import { wikiLastVisitedKey,writeWikiLastVisited } from '@/lib/wikiLastVisited'
import { htmlScriptsCheckHandlers } from '@/test/kits/wiki/htmlScriptsCheck'
import { attachSilentCollab,editorSideHandlers } from '@/test/kits/wiki/testkit-b3-msw'
import { clickRetryAndExpectErrorKept, gate } from '@/test/loadErrorRetry'
import { renderScreen } from '@/test/renderScreen'
import type {
  WikiBacklink,
  WikiPageDetail,
  WikiPageShare,
  WikiPageShareState,
  WikiPageSummary,
  WikiRevisionList,
  WikiRole,
  WikiSpace,
} from '@/types/wiki'

import { wikiPageDetail, wikiPageSummary, wikiSpace } from '../../../e2e/factories/wiki.factory'
import { WikiModuleRoutes } from './testkit-b3'

const PERSONAL = wikiSpace({ id: 1, type: 'PERSONAL', name: '내 위키', role: 'OWNER' })

type Opts = {
  path: string
  spaces?: () => WikiSpace[]
  tree?: (spaceId: number) => WikiPageSummary[]
  /** 페이지 상세 — null 이면 404 를 준다. */
  detail?: (id: number) => WikiPageDetail | null
  handlers?: RequestHandler[]
  auth?: Parameters<typeof renderScreen>[1] extends infer O ? (O extends { auth?: infer A } ? A : never) : never
}

/** 노트 모듈을 띄운다 — 스페이스·트리·상세는 함수로 받아 쓰기 뒤 재조회에 바뀐 값을 돌려줄 수 있다. */
function open({ path, spaces = () => [PERSONAL], tree = () => [], detail, handlers = [], auth }: Opts) {
  attachSilentCollab()
  return renderScreen(<WikiModuleRoutes />, {
    path,
    auth,
    handlers: [
      ...handlers,
      ...editorSideHandlers,
      // 노트를 열면 「최근」 기록(WP-1764)이 나간다 — 기본은 204. 호출을 검증하는 테스트는 자기 핸들러를 앞에 건다.
      http.post('/api/v1/wiki/pages/:id/open', () => new HttpResponse(null, { status: 204 })),
      http.get('/api/v1/wiki/spaces', () => HttpResponse.json(spaces())),
      http.get('/api/v1/wiki/spaces/:id/pages', ({ params }) => HttpResponse.json(tree(Number(params.id)))),
      http.get('/api/v1/wiki/spaces/:id/members', () => HttpResponse.json([])),
      http.get('/api/v1/wiki/pages/:id', ({ params }) => {
        const d = detail?.(Number(params.id)) ?? null
        return d ? HttpResponse.json(d) : HttpResponse.json({ status: 404, message: '페이지를 열 수 없습니다' }, { status: 404 })
      }),
      http.get('/api/v1/wiki/pages/:id/summary', () =>
        HttpResponse.json({ summary: null, status: 'TOO_SHORT', summaryVersion: null, pageVersion: 1, summarizedAt: null }),
      ),
    ],
  })
}

/** 헤더 ⋯ 메뉴를 연다. */
async function openPageMenu(user: ReturnType<typeof renderScreen>['user']) {
  const header = await screen.findByTestId('wiki-page-header')
  await user.click(within(header).getByRole('button', { name: '페이지 메뉴' }))
}

// ── /wiki 진입 · 마지막으로 본 노트(wiki-last-visited · wiki-space-create · wiki-members) ─────────────

const TEAM = wikiSpace({ id: 2, type: 'TEAM', name: '팀 위키', role: 'OWNER' })
const LAST_ID = 42
const LAST_TITLE = '마지막으로 본 팀 노트'
const KEY = wikiLastVisitedKey(1, 1)

/** 개인(첫 공간)·팀 공간과 팀 공간의 페이지 42 — 상세 응답 코드를 바꿔 복원 분기를 본다. */
function openLastVisited(path: string, pageStatus = 200) {
  const pageGets: number[] = []
  const view = open({
    path,
    spaces: () => [PERSONAL, TEAM],
    tree: (id) => (id === 2 ? [wikiPageSummary({ id: LAST_ID, title: LAST_TITLE })] : []),
    handlers: [
      http.get(`/api/v1/wiki/pages/${LAST_ID}`, () => {
        pageGets.push(LAST_ID)
        return pageStatus === 200
          ? HttpResponse.json(wikiPageDetail({ id: LAST_ID, spaceId: 2, title: LAST_TITLE }))
          : HttpResponse.json({ status: pageStatus, message: '페이지를 열 수 없습니다' }, { status: pageStatus })
      }),
      // 404 면 덮는 공유가 있는지 입구 판정을 묻는다(WP-987) — 같은 상태로 답해 공유 없음(안내 화면)으로 둔다.
      http.get(`/api/v1/wiki/pages/${LAST_ID}/entry`, () =>
        HttpResponse.json({ status: pageStatus, message: '페이지를 열 수 없습니다' }, { status: pageStatus === 200 ? 404 : pageStatus }),
      ),
    ],
  })
  return { ...view, pageGets }
}

describe('/wiki 진입', () => {
  test('노트를 열면 로그인 사용자·워크스페이스 키로 기록하고, 다음 /wiki 진입은 그 노트를 연다', async () => {
    const first = openLastVisited(`/wiki/spaces/2/pages/${LAST_ID}`)
    await screen.findByTestId('wiki-page-header')
    await waitFor(() => expect(localStorage.getItem(KEY)).toBe(String(LAST_ID)))
    first.unmount()
    const { location } = openLastVisited('/wiki')
    await waitFor(() => expect(location()).toBe(`/wiki/spaces/2/pages/${LAST_ID}`))
  })

  test.each([404, 403])('마지막으로 본 노트가 %i 이면 기록을 지우고 첫 공간으로 간다', async (status) => {
    writeWikiLastVisited(KEY, LAST_ID)
    const { location } = openLastVisited('/wiki', status)
    await waitFor(() => expect(location()).toBe('/wiki/spaces/1'))
    expect(await screen.findByTestId('wiki-empty-state')).toBeInTheDocument()
    expect(localStorage.getItem(KEY)).toBeNull()
  })

  test('일시 오류(500)면 첫 공간으로 가되 기록은 남긴다', async () => {
    writeWikiLastVisited(KEY, LAST_ID)
    const { location } = openLastVisited('/wiki', 500)
    await waitFor(() => expect(location()).toBe('/wiki/spaces/1'))
    expect(localStorage.getItem(KEY)).toBe(String(LAST_ID))
  })

  test('다른 사용자 키로 남은 기록은 복원하지 않고 조회도 하지 않는다', async () => {
    writeWikiLastVisited(wikiLastVisitedKey(99, 1), LAST_ID)
    const { location, pageGets } = openLastVisited('/wiki')
    await waitFor(() => expect(location()).toBe('/wiki/spaces/1'))
    expect(pageGets).toEqual([])
  })

  test('보던 노트가 404 면 skeleton 대신 안내를 보이고, 「노트 목록으로」는 같은 노트로 돌아오지 않는다', async () => {
    writeWikiLastVisited(KEY, LAST_ID)
    const { user, location } = openLastVisited(`/wiki/spaces/2/pages/${LAST_ID}`, 404)
    expect(await screen.findByText('페이지를 불러올 수 없습니다')).toBeInTheDocument()
    expect(screen.queryByTestId('wiki-page-skeleton')).not.toBeInTheDocument()
    expect(screen.getByText('요청한 노트 페이지가 존재하지 않거나 접근 권한이 없습니다.')).toBeInTheDocument()
    await waitFor(() => expect(localStorage.getItem(KEY)).toBeNull())
    await user.click(screen.getByRole('button', { name: '노트 목록으로' }))
    await waitFor(() => expect(location()).toBe('/wiki/spaces/1'))
  })

  test('스페이스가 하나도 없으면 「준비 중」에 멈추지 않고 빈 상태에서 공간을 만들어 그리로 간다(WP-143)', async () => {
    let created: WikiSpace | null = null
    const posts: unknown[] = []
    const { user, location } = open({
      path: '/wiki',
      spaces: () => (created ? [created] : []),
      handlers: [
        http.post('/api/v1/wiki/spaces', async ({ request }) => {
          const body = (await request.json()) as { name: string }
          posts.push(body)
          created = wikiSpace({ id: 5, name: body.name, role: 'OWNER' })
          return HttpResponse.json(created)
        }),
      ],
    })
    expect(await screen.findByTestId('wiki-no-spaces')).toBeInTheDocument()
    expect(screen.queryByText('노트 공간을 준비 중…')).not.toBeInTheDocument()
    // 데스크톱 사이드바는 빈 선택 상자를 그리지 않는다(빈 상태는 본문 한 곳).
    expect(screen.queryByRole('combobox')).not.toBeInTheDocument()
    expect(screen.getAllByTestId('wiki-no-spaces')).toHaveLength(1)
    await user.click(screen.getByTestId('wiki-no-spaces-create'))
    await user.type(await screen.findByTestId('wiki-space-create-input'), '제품팀 노트')
    await user.click(screen.getByTestId('wiki-space-create-confirm'))
    await waitFor(() => expect(location()).toBe('/wiki/spaces/5'))
    expect(posts).toEqual([{ name: '제품팀 노트' }])
    expect(await screen.findByRole('combobox')).toBeInTheDocument()
  })
})

// ── 공간 첫 화면 · 없는 공간/페이지(wiki.spec · wiki-space-unavailable · wiki-ai) ─────────────────

describe('공간 첫 화면', () => {
  test('빈 상태는 숨은 h1·아이콘·제목·설명·CTA 를 보이고, CTA 는 페이지를 만들어 그리로 간다(#245)', async () => {
    const creates: unknown[] = []
    const { user, location, container } = open({
      path: '/wiki/spaces/1',
      detail: (id) => wikiPageDetail({ id, title: '' }),
      handlers: [
        http.post('/api/v1/wiki/spaces/1/pages', async ({ request }) => {
          creates.push(await request.json())
          return HttpResponse.json(wikiPageDetail({ id: 50, title: '' }), { status: 201 })
        }),
      ],
    })
    const empty = await screen.findByTestId('wiki-empty-state')
    const heading = await screen.findByRole('heading', { level: 1, name: '노트 — 내 위키' })
    expect(heading).toBeInTheDocument()
    // WP-3101: 빈 상태 숨은 h1에도 섹션 타이틀 규격(15px·font-bold)이 적용되는지 검증한다.
    expect(heading).toHaveClass('sr-only', 'text-[15px]', 'font-bold')
    const icon = empty.querySelector('svg.lucide-book-open')
    expect(icon).not.toBeNull()
    // WP-1924: 아이콘은 /50 투명도 없이 text-muted-foreground, 제목·설명은 빈 상태 규격.
    expect(icon).toHaveClass('h-10', 'w-10', 'text-muted-foreground')
    expect(icon).not.toHaveClass('text-muted-foreground/50')
    // 0개라는 문구는 페이지 목록이 온 뒤에 나온다(WP-3535).
    expect(await within(empty).findByText('표시할 페이지가 없습니다')).toHaveClass('text-sm', 'font-medium')
    expect(within(empty).getByText('새 페이지를 만드세요')).toHaveClass('text-xs', 'text-muted-foreground')
    await user.click(within(empty).getByRole('button', { name: '새 페이지 만들기' }))
    await waitFor(() => expect(location()).toBe('/wiki/spaces/1/pages/50'))
    expect(creates).toEqual([{ parentId: null, title: '' }])
    expect(container).toBeTruthy()
  })

  // WP-3535: 빈 상태의 제목·설명은 페이지 목록으로 가른다 — 0개로 확인됐을 때만 「없다」고 하고, 있으면 고르라고 한다.
  const PICK = '페이지를 선택하세요'
  const NONE = '표시할 페이지가 없습니다'
  const ONE_PAGE = () => [wikiPageSummary({ id: 10, title: '있는 노트' })]

  test.each([
    { count: 1, role: 'OWNER', title: PICK, description: '목록에서 고르거나 새 페이지를 만드세요' },
    { count: 1, role: 'VIEWER', title: PICK, description: '목록에서 고르세요 — 이 공간은 읽기만 할 수 있습니다' },
    { count: 0, role: 'OWNER', title: NONE, description: '새 페이지를 만드세요' },
    { count: 0, role: 'VIEWER', title: NONE, description: '이 공간은 읽기만 할 수 있습니다' },
  ] as const)('페이지 $count개 · $role 공간의 빈 상태는 「$title」(WP-3535)', async ({ count, role, title, description }) => {
    open({
      path: '/wiki/spaces/1',
      spaces: () => [wikiSpace({ id: 1, type: 'TEAM', name: '팀 위키', role })],
      tree: () => (count === 0 ? [] : ONE_PAGE()),
    })
    const empty = await screen.findByTestId('wiki-empty-state')
    // 공간 목록(역할)과 페이지 목록이 모두 온 뒤의 문구를 본다 — 「1개」의 문구는 받기 전과 같아, 공간 이름과 사이드바의 행을 먼저 기다린다.
    await screen.findByRole('heading', { level: 1, name: '노트 — 팀 위키' })
    if (count > 0) expect(await screen.findByText('있는 노트')).toBeInTheDocument()
    expect(await within(empty).findByText(description)).toBeInTheDocument()
    expect(within(empty).getByText(title)).toBeInTheDocument()
    expect(within(empty).queryByText(title === PICK ? NONE : PICK)).not.toBeInTheDocument()
    expect(within(empty).queryByRole('button', { name: '새 페이지 만들기' }) != null).toBe(role === 'OWNER')
  })

  test('목록을 받는 동안은 없다고 하지 않는다(WP-3535)', async () => {
    const { promise: held, release } = gate()
    open({
      path: '/wiki/spaces/1',
      handlers: [
        http.get('/api/v1/wiki/spaces/1/pages', async () => {
          await held
          return HttpResponse.json([])
        }),
      ],
    })
    try {
      const empty = await screen.findByTestId('wiki-empty-state')
      expect(within(empty).getByText(PICK)).toBeInTheDocument()
      // 만들기 단추는 공간 목록(역할)이 온 뒤에 나타난다.
      expect(await within(empty).findByRole('button', { name: '새 페이지 만들기' })).toBeInTheDocument()
      expect(within(empty).queryByText(NONE)).not.toBeInTheDocument()
    } finally {
      release()
    }
    expect(await within(screen.getByTestId('wiki-empty-state')).findByText(NONE)).toBeInTheDocument()
  })

  test('목록을 못 받으면 없다고 하지 않는다(WP-3535)', async () => {
    open({
      path: '/wiki/spaces/1',
      handlers: [http.get('/api/v1/wiki/spaces/1/pages', () => HttpResponse.json({ status: 500, message: '서버 오류' }, { status: 500 }))],
    })
    // 사이드바의 실패 안내가 뜬 시점 = 목록 조회가 실패로 끝난 뒤.
    expect(await screen.findByText('페이지 목록을 불러오지 못했습니다')).toBeInTheDocument()
    const empty = screen.getByTestId('wiki-empty-state')
    expect(within(empty).getByText(PICK)).toBeInTheDocument()
    expect(within(empty).queryByText(NONE)).not.toBeInTheDocument()
  })

  // WP-3535 리뷰 후속: 역할을 모르는 동안(공간 목록을 받는 중·실패)에는 소유자·편집자에게도 읽기 전용이라고 하지 않는다.
  test.each([
    { count: 1, title: PICK, description: '목록에서 고르세요' },
    { count: 0, title: NONE, description: null },
  ])('공간 목록을 받는 동안은 읽기 전용이라고 하지 않는다 — 페이지 $count개(WP-3535)', async ({ count, title, description }) => {
    const { promise: held, release } = gate()
    const { queryClient } = open({
      path: '/wiki/spaces/1',
      tree: () => (count === 0 ? [] : ONE_PAGE()),
      handlers: [
        http.get('/api/v1/wiki/spaces', async () => {
          await held
          return HttpResponse.json([PERSONAL])
        }),
      ],
    })
    try {
      const empty = await screen.findByTestId('wiki-empty-state')
      // 페이지 목록이 온 뒤의 문구를 본다 — 「1개」의 문구는 받기 전과 같다.
      await waitFor(() => expect(queryClient.getQueryState(wikiKeys.tree(1))?.status).toBe('success'))
      expect(await within(empty).findByText(title)).toBeInTheDocument()
      if (description != null) expect(within(empty).getByText(description)).toBeInTheDocument()
      expect(within(empty).queryByText(/읽기만 할 수 있습니다/)).not.toBeInTheDocument()
      expect(within(empty).queryByRole('button')).not.toBeInTheDocument()
    } finally {
      release()
    }
    // 역할이 오면 소유자용 안내와 만들기 단추로 바뀐다.
    expect(await within(screen.getByTestId('wiki-empty-state')).findByRole('button', { name: '새 페이지 만들기' })).toBeInTheDocument()
  })

  test('공간 목록을 못 받으면 읽기 전용이라고 하지 않는다(WP-3535)', async () => {
    const { queryClient } = open({
      path: '/wiki/spaces/1',
      handlers: [http.get('/api/v1/wiki/spaces', () => HttpResponse.json({ status: 500, message: '서버 오류' }, { status: 500 }))],
    })
    const empty = await screen.findByTestId('wiki-empty-state')
    await waitFor(() => expect(queryClient.getQueryState(wikiKeys.spaces())?.status).toBe('error'))
    expect(await within(empty).findByText(NONE)).toBeInTheDocument()
    expect(within(empty).queryByText(/읽기만 할 수 있습니다/)).not.toBeInTheDocument()
    expect(within(empty).queryByRole('button')).not.toBeInTheDocument()
  })

  test('보는 중 목록이 바뀌면 문구도 바뀐다(WP-3535)', async () => {
    let pages = ONE_PAGE()
    const { queryClient } = open({ path: '/wiki/spaces/1', tree: () => pages })
    const empty = await screen.findByTestId('wiki-empty-state')
    // 목록이 온 것을 사이드바의 행으로 확인한다 — 받기 전에도 제목은 「선택하세요」다.
    expect(await screen.findByText('있는 노트')).toBeInTheDocument()
    expect(within(empty).getByText(PICK)).toBeInTheDocument()
    pages = []
    await act(async () => {
      await queryClient.invalidateQueries({ queryKey: wikiKeys.tree(1) })
    })
    expect(await within(empty).findByText(NONE)).toBeInTheDocument()
  })

  test('볼 수 없는 공간 주소는 만들기 대신 안내와 「노트 목록으로」를 보인다(WP-559)', async () => {
    const { user, location } = open({
      path: '/wiki/spaces/8',
      handlers: [
        http.get('/api/v1/wiki/spaces/8/pages', () => HttpResponse.json({ message: '위키 공간을 찾을 수 없습니다: 8' }, { status: 404 })),
      ],
    })
    const notices = await screen.findAllByTestId('wiki-space-unavailable')
    expect(notices[0]).toHaveTextContent('노트 공간을 찾을 수 없습니다')
    expect(screen.getAllByRole('heading', { level: 1, name: '노트 공간을 찾을 수 없습니다' }).length).toBeGreaterThan(0)
    // 눌러도 404 인 생성 진입점은 없다 — 빈 상태 버튼도, 사이드바 ＋ 도.
    expect(screen.queryByRole('button', { name: '새 페이지 만들기' })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: '새 페이지' })).not.toBeInTheDocument()
    await user.click(within(notices[notices.length - 1]).getByRole('button', { name: '노트 목록으로' }))
    await waitFor(() => expect(location()).toBe('/wiki/spaces/1'))
    await waitFor(() => expect(screen.queryByTestId('wiki-space-unavailable')).not.toBeInTheDocument())
  })

  test('숫자가 아닌 노트 주소는 오류 화면 대신 없는 공간·페이지 안내를 보인다(WP-612)', async () => {
    const first = open({ path: '/wiki/spaces/1/pages/undefined' })
    expect(await screen.findByTestId('wiki-page-unavailable')).toHaveTextContent('페이지를 불러올 수 없습니다')
    expect(screen.queryByText('페이지를 불러오는 중 문제가 발생했습니다')).not.toBeInTheDocument()
    first.unmount()
    open({ path: '/wiki/spaces/abc/pages/undefined' })
    const notices = await screen.findAllByTestId('wiki-space-unavailable')
    expect(notices.some((n) => n.textContent?.includes('노트 공간을 찾을 수 없습니다'))).toBe(true)
    expect(screen.queryByText('페이지를 불러오는 중 문제가 발생했습니다')).not.toBeInTheDocument()
  })

  test('페이지 상세를 기다리는 동안 skeleton 을 보이고(「불러오는 중…」 글자 없음), 도착하면 헤더로 바뀐다(#246)', async () => {
    let release!: () => void
    const held = new Promise<void>((r) => (release = r))
    open({
      path: '/wiki/spaces/1/pages/300',
      tree: () => [wikiPageSummary({ id: 300, title: '느린 페이지' })],
      handlers: [
        http.get('/api/v1/wiki/pages/300', async () => {
          await held
          return HttpResponse.json(wikiPageDetail({ id: 300, title: '느린 페이지' }))
        }),
      ],
    })
    expect(await screen.findByTestId('wiki-page-skeleton')).toBeInTheDocument()
    expect(screen.queryByText('불러오는 중…')).not.toBeInTheDocument()
    release()
    expect(await screen.findByTestId('wiki-page-header')).toBeInTheDocument()
    expect(screen.queryByTestId('wiki-page-skeleton')).not.toBeInTheDocument()
  })

  // WP-2860: ⇧⌘, 대상 — 스페이스 첫 화면은 스페이스 링크, 볼 수 없는 스페이스는 없음, 노트를 열면 노트 링크.
  test('스페이스 첫 화면의 공유 대상은 스페이스 링크다(WP-2860)', async () => {
    open({ path: '/wiki/spaces/1' })
    await screen.findByTestId('wiki-empty-state')
    await waitFor(() =>
      expect(shareTargetStore.get()).toMatchObject({ kind: 'space', title: '내 위키', url: `${window.location.origin}/wiki/spaces/1` }),
    )
  })

  // 목록에 없는 스페이스는 이름이 없어(spaceName null) 등록하지 않는다 — WikiPageView 의 spaceName 조건을 지우면 실패한다(WP-2860 리뷰)
  test('볼 수 없는 스페이스 화면에서는 공유 대상을 등록하지 않는다(WP-2860)', async () => {
    open({
      path: '/wiki/spaces/8',
      handlers: [http.get('/api/v1/wiki/spaces/8/pages', () => HttpResponse.json({ message: '없음' }, { status: 404 }))],
    })
    await screen.findAllByTestId('wiki-space-unavailable')
    expect(shareTargetStore.get()).toBeNull()
  })

  // 노트 상세 응답을 붙잡아 두고 그동안 공유 대상이 비어 있는지 본다 — 상세가 오면 에디터가 노트를 등록해 덮으므로,
  // 붙잡지 않으면 WikiPageView 의 pageId == null 조건을 지워도 통과한다(WP-2860 리뷰 후속).
  test('노트를 열면 공유 대상은 스페이스가 아니라 노트다(WP-2860)', async () => {
    const { promise: held, release } = gate()
    open({
      path: '/wiki/spaces/1/pages/300',
      tree: () => [wikiPageSummary({ id: 300, title: '노트' })],
      handlers: [
        http.get('/api/v1/wiki/pages/300', async () => {
          await held
          return HttpResponse.json(wikiPageDetail({ id: 300, title: '노트' }))
        }),
      ],
    })
    try {
      // 스페이스 ⋯ 메뉴는 스페이스 목록이 온 뒤에 그려진다 — 이때부터 스페이스 이름이 있어 조건이 없으면 스페이스를 등록한다.
      await screen.findByTestId('wiki-space-menu')
      expect(shareTargetStore.get()).toBeNull()
    } finally {
      // 단언이 실패해도 붙잡은 요청을 풀어 끝나지 않은 요청이 실패 원인을 가리지 않게 한다.
      release()
    }
    await screen.findByTestId('wiki-page-header')
    await waitFor(() => expect(shareTargetStore.get()?.kind).toBe('page'))
  })

})

// ── 노트 페이지 조회 실패(WP-3050) — 서버·네트워크 실패를 「없음·권한 없음」과 갈라 다시 시도를 둔다 ──────

describe('노트 페이지 조회 실패(WP-3050)', () => {
  const PAGE_PATH = '/wiki/spaces/1/pages/300'

  // 서버가 실패했을 뿐인데 「없다·권한 없다」로 단정하면 안 된다 — 500 도 연결 끊김도 같은 실패 안내.
  test.each([
    ['500', () => HttpResponse.json({ status: 500, message: '서버 오류' }, { status: 500 })],
    ['연결 끊김', () => HttpResponse.error()],
  ])('%s 이면 실패 안내와 다시 시도를 보이고, 없음·권한 없음 안내는 없다', async (_label, reply) => {
    open({ path: PAGE_PATH, handlers: [http.get('/api/v1/wiki/pages/300', reply)] })
    const error = await screen.findByTestId('wiki-page-load-error')
    expect(error).toHaveTextContent('노트 페이지를 불러오지 못했습니다')
    expect(within(error).getByRole('button', { name: /다시 시도/ })).toBeInTheDocument()
    expect(screen.queryByTestId('wiki-page-unavailable')).not.toBeInTheDocument()
  })

  // 서버가 계속 실패해도 다시 시도만 남지 않는다 — 404·403 안내와 같은 「노트 목록으로」로 나간다(WP-3050 리뷰 후속).
  test('계속 실패해도 「노트 목록으로」로 실패한 노트 밖 공간으로 나간다', async () => {
    const { user, location } = open({
      path: PAGE_PATH,
      handlers: [http.get('/api/v1/wiki/pages/300', () => HttpResponse.json({ status: 500, message: '서버 오류' }, { status: 500 }))],
    })
    const error = await screen.findByTestId('wiki-page-load-error')
    await user.click(within(error).getByRole('button', { name: '노트 목록으로' }))
    await waitFor(() => expect(location()).toBe('/wiki/spaces/1'))
    expect(screen.queryByTestId('wiki-page-load-error')).not.toBeInTheDocument()
  })

  test('다시 시도로 불러오면 노트가 열린다 — 다시 부르는 동안 안내·초점은 남는다', async () => {
    const { promise: held, release } = gate()
    let calls = 0
    const { user } = open({
      path: PAGE_PATH,
      tree: () => [wikiPageSummary({ id: 300, title: '복구된 노트' })],
      handlers: [
        http.get('/api/v1/wiki/pages/300', async () => {
          calls += 1
          // 첫 호출만 500 — renderScreen 은 자동 재시도를 끄므로 다시 시도 클릭이 두 번째 호출이 된다.
          if (calls === 1) return HttpResponse.json({ status: 500, message: '서버 오류' }, { status: 500 })
          // 두 번째 호출은 붙잡아 두고, 그동안(pending) 안내가 skeleton 으로 떼어지지 않는지 본다.
          await held
          return HttpResponse.json(wikiPageDetail({ id: 300, title: '복구된 노트' }))
        }),
      ],
    })
    try {
      await clickRetryAndExpectErrorKept(user, 'wiki-page-load-error', () => calls)
      expect(screen.queryByTestId('wiki-page-skeleton')).not.toBeInTheDocument()
    } finally {
      // 단언이 실패해도 붙잡은 요청을 풀어 끝나지 않은 요청이 실패 원인을 가리지 않게 한다.
      release()
    }
    const header = await screen.findByTestId('wiki-page-header')
    expect(header).toHaveTextContent('복구된 노트')
    expect(screen.queryByTestId('wiki-page-load-error')).not.toBeInTheDocument()
    expect(calls).toBe(2)
  })

  test('다시 시도가 또 실패하면 같은 안내가 남고 존재하지 않음 문구로 바뀌지 않는다', async () => {
    const { promise: held, release } = gate()
    let calls = 0
    const { user } = open({
      path: PAGE_PATH,
      handlers: [
        http.get('/api/v1/wiki/pages/300', async () => {
          calls += 1
          if (calls === 2) await held
          return HttpResponse.json({ status: 500, message: '서버 오류' }, { status: 500 })
        }),
      ],
    })
    let retry: HTMLElement
    try {
      retry = await clickRetryAndExpectErrorKept(user, 'wiki-page-load-error', () => calls)
    } finally {
      release()
    }
    // 두 번째 호출도 500 — 안내가 그대로 남고, 단추는 바쁨이 풀려 다시 누를 수 있다.
    await waitFor(() => expect(retry).not.toHaveAttribute('aria-busy', 'true'))
    expect(screen.getByTestId('wiki-page-load-error')).toHaveTextContent('노트 페이지를 불러오지 못했습니다')
    expect(screen.queryByTestId('wiki-page-unavailable')).not.toBeInTheDocument()
  })

  test('403 이면 기존 안내(존재하지 않거나 접근 권한이 없습니다)이고 다시 시도는 없다', async () => {
    open({
      path: PAGE_PATH,
      handlers: [http.get('/api/v1/wiki/pages/300', () => HttpResponse.json({ status: 403, message: '권한 없음' }, { status: 403 }))],
    })
    const notice = await screen.findByTestId('wiki-page-unavailable')
    expect(notice).toHaveTextContent('존재하지 않거나 접근 권한이 없습니다')
    expect(within(notice).queryByRole('button', { name: /다시 시도/ })).not.toBeInTheDocument()
    expect(screen.queryByTestId('wiki-page-load-error')).not.toBeInTheDocument()
  })
})

// ── 노트 열기 직후(WP-2790) — 캐시 경로 지연 마운트·에디터 마운트의 「데워짐」 표시 ─────────────

describe('노트 열기 직후(WP-2790)', () => {
  afterEach(() => resetEditorWarmForTest())

  // 실제 에디터가 떠 있으면(딥링크로 바로 연 노트) 유휴 덥히기를 건너뛴다: 마운트가 「데워짐」을 표시한다.
  test('노트 에디터가 마운트되면 유휴 덥히기를 건너뛰도록 데워짐을 표시한다(WP-2790)', async () => {
    open({
      path: '/wiki/spaces/1/pages/300',
      tree: () => [wikiPageSummary({ id: 300, title: '열 노트' })],
      detail: (id) => wikiPageDetail({ id, title: '열 노트' }),
    })
    expect(await screen.findByTestId('wiki-page-header')).toBeInTheDocument()
    expect(isEditorWarm()).toBe(true)
  })

  // 캐시에서 다시 여는 노트에 skeleton 이 붙지 않는다(WP-2790) — 화면 수준 회귀 지킨다.
  // holdEditorMount 는 네트워크로 처음 도착한 노트만 미루고(sawLoading), 캐시에서 바로 오는 노트는 미루지 않는다 —
  // 그 진리표는 wikiPageViewMode.test.ts 가 본다. 여기는 두 캐시 재경로(공간 화면 거쳐 뒤로 가기, 트리에서 다시 열기)에서
  // 본문 자리에 skeleton 이 한 번이라도 붙지 않아(본문이 비었다 붙는 깜박임 없음)를 실제 화면에서 확인한다.
  test('캐시로 다시 여는 노트에는 skeleton 이 붙지 않는다(WP-2790)', async () => {
    const { user, location } = open({
      path: '/wiki/spaces/1/pages/300',
      tree: () => [wikiPageSummary({ id: 300, title: '캐시 노트' })],
      detail: (id) => wikiPageDetail({ id, title: '캐시 노트' }),
    })
    // 첫 열기는 네트워크 도착이라 skeleton 을 거친다 — 관측은 그 뒤(캐시 경로)부터.
    await screen.findByTestId('wiki-page-header')
    await user.click(await screen.findByTestId('wiki-breadcrumb-space'))
    await waitFor(() => expect(location()).toBe('/wiki/spaces/1'))
    expect(await screen.findByTestId('wiki-empty-state')).toBeInTheDocument()
    // 재경로에서 skeleton 이 붙는 횟수를 센다 — 붙었다 바로 떨어져도 관측 기록(MutationRecord)은 남는다.
    const added = (records: MutationRecord[]) => {
      for (const r of records)
        for (const n of r.addedNodes)
          if (n instanceof Element && (n.matches('[data-testid="wiki-page-skeleton"]') || n.querySelector('[data-testid="wiki-page-skeleton"]'))) return true
      return false
    }
    let skeletonAdded = false
    const observer = new MutationObserver((records) => {
      if (added(records)) skeletonAdded = true
    })
    observer.observe(document.body, { childList: true, subtree: true })
    // ① 뒤로 가기로 다시 열기(이벤트 밖 재렌더 경로).
    act(() => window.history.back())
    expect(await screen.findByTestId('wiki-page-header')).toBeInTheDocument()
    expect(location()).toBe('/wiki/spaces/1/pages/300')
    // ② 트리에서 다시 열기(클릭 경로).
    await user.click(await screen.findByTestId('wiki-breadcrumb-space'))
    await waitFor(() => expect(location()).toBe('/wiki/spaces/1'))
    expect(await screen.findByTestId('wiki-empty-state')).toBeInTheDocument()
    await user.click(await screen.findByTestId('wiki-tree-open-300'))
    expect(await screen.findByTestId('wiki-page-header')).toBeInTheDocument()
    if (added(observer.takeRecords())) skeletonAdded = true
    observer.disconnect()
    expect(skeletonAdded).toBe(false)
    expect(screen.queryByTestId('wiki-page-skeleton')).not.toBeInTheDocument()
  })
})

// ── 헤더(wiki-header · wiki-permissions · wiki-markdown-source · wiki-ai · wiki-summary · wiki-full-width) ──

const HEADER_TREE = [wikiPageSummary({ id: 1, title: '제품 문서' }), wikiPageSummary({ id: 2, parentId: 1, title: '기획' })]
const headerDetail = (over: Partial<WikiPageDetail> = {}) => (id: number) =>
  wikiPageDetail({ id, parentId: id === 2 ? 1 : null, title: id === 2 ? '기획' : '제품 문서', body: '', ...over })

describe('노트 헤더', () => {
  test('⋯ → 페이지 삭제 확인 → DELETE 후 공간 첫 화면으로 간다', async () => {
    const deletes: string[] = []
    const { user, location } = open({
      path: '/wiki/spaces/1/pages/2',
      tree: () => HEADER_TREE,
      detail: headerDetail(),
      handlers: [
        http.delete('/api/v1/wiki/pages/:id', ({ request }) => {
          deletes.push(new URL(request.url).pathname)
          return new HttpResponse(null, { status: 204 })
        }),
      ],
    })
    await openPageMenu(user)
    await user.click(await screen.findByRole('menuitem', { name: '페이지 삭제' }))
    await user.click(within(await screen.findByTestId('wiki-delete-dialog')).getByRole('button', { name: '삭제' }))
    await waitFor(() => expect(deletes).toEqual(['/api/v1/wiki/pages/2']))
    await waitFor(() => expect(location()).toBe('/wiki/spaces/1'))
  })

  test('AI 생성 이력이 있으면 브레드크럼 옆에 「AI 생성 포함」 배지가, 없으면 배지가 없다(#736)', async () => {
    const first = open({
      path: '/wiki/spaces/1/pages/1',
      tree: () => HEADER_TREE,
      detail: headerDetail({ aiLastUsedAt: '2026-07-20T00:00:00Z', aiLastAction: 'draft' }),
    })
    expect(await screen.findByTestId('wiki-page-ai-attribution-badge')).toHaveTextContent('AI 생성 포함')
    first.unmount()
    open({ path: '/wiki/spaces/1/pages/1', tree: () => HEADER_TREE, detail: headerDetail() })
    await screen.findByTestId('wiki-page-header')
    expect(screen.queryByTestId('wiki-page-ai-attribution-badge')).not.toBeInTheDocument()
  })

  test('EDITOR 는 새 페이지 버튼과 ⋯ 의 버전 기록·삭제를 본다', async () => {
    const { user } = open({
      path: '/wiki/spaces/1/pages/1',
      spaces: () => [wikiSpace({ id: 1, name: '팀 노트', ownerId: 9, role: 'EDITOR' })],
      tree: () => HEADER_TREE,
      detail: headerDetail(),
    })
    // 메뉴를 열면 Radix 가 나머지를 aria-hidden 으로 가리므로 사이드바 버튼부터 본다.
    await screen.findByTestId('wiki-page-header')
    expect(await screen.findByRole('button', { name: '새 페이지' })).toBeInTheDocument()
    await openPageMenu(user)
    expect(await screen.findByTestId('wiki-menu-history')).toBeInTheDocument()
    expect(screen.getByTestId('wiki-menu-delete')).toBeInTheDocument()
  })

  // WP-3209 — jsdom 은 폭이 0 이라 패널을 둘 수 없는 넓은 화면(펼침 목록) 모양이 된다. 패널·시트 모양은 판정 함수와 머리 테스트가 본다.
  test('머리의 「목차」 단추를 누르면 펼침 목록이 열린다', async () => {
    const { user } = open({ path: '/wiki/spaces/1/pages/1', tree: () => HEADER_TREE, detail: headerDetail() })
    await screen.findByTestId('wiki-page-header')
    await user.click(await screen.findByRole('button', { name: '목차' }))
    expect(await screen.findByRole('dialog', { name: '목차 목록' })).toBeInTheDocument()
  })

  test('페이지 편집 화면의 제목 입력란은 「페이지 제목」이라는 접근 이름을 갖는다', async () => {
    open({ path: '/wiki/spaces/1/pages/1', tree: () => HEADER_TREE, detail: headerDetail() })
    await screen.findByTestId('wiki-page-header')
    expect(screen.getByRole('textbox', { name: '페이지 제목' })).toHaveValue('제품 문서')
  })

  // WP-3255 — 본문 편집 영역(ProseMirror 루트)이 이름 없는 입력란으로 읽히지 않게 접근 이름을 준다.
  test('페이지 편집 화면의 본문 편집 영역은 「페이지 본문」이라는 접근 이름을 가진 여러 줄 입력란이다(WP-3255)', async () => {
    // 본문 편집기는 동기화 연결이 이뤄진 뒤에 뜬다 — 편집 가능(read-write) 연결을 준비한다.
    syncCollab(1)
    open({ path: '/wiki/spaces/1/pages/1', tree: () => HEADER_TREE, detail: headerDetail() })
    const body = await screen.findByRole('textbox', { name: '페이지 본문' })
    expect(body).toHaveClass('ProseMirror')
    expect(body).toHaveAttribute('aria-multiline', 'true')
  })

  // WP-2951 — 제목 저장 실패를 알림 한 번으로 끝내지 않고, 알림이 사라진 뒤에도 제목 아래에 남긴다.
  test('제목 저장이 400 으로 끝나면 그 사실이 제목 아래에 남고, 다시 입력해 또 실패해도 다시 알린다', async () => {
    const { user } = open({
      path: '/wiki/spaces/1/pages/1',
      tree: () => HEADER_TREE,
      detail: headerDetail(),
      handlers: [
        // 제목 저장 실패 — 400 + 필드별 검증 문구(디바운스 400ms 뒤 제목 칸으로 PUT 이 간다).
        http.put('/api/v1/wiki/pages/1', () =>
          HttpResponse.json(
            { message: 'Validation failed', errors: { title: '최대 255까지 입력할 수 있습니다' } },
            { status: 400 },
          ),
        ),
      ],
    })
    const titleBox = await screen.findByRole('textbox', { name: '페이지 제목' })
    // 포커스를 켠 채 긴 제목을 넣는다 — 실패가 난 순간 입력 중이어야 입력이 원격 제목으로 되돌아 안내까지 지워지지 않는다.
    await user.click(titleBox)
    fireEvent.change(titleBox, { target: { value: 'ㄱ'.repeat(300) } })
    // 1) 디바운스(400ms)·실패 뒤 토스트가 정확히 1개 뜬다.
    await waitFor(
      () => {
        const toasts = document.querySelectorAll('[data-sonner-toast]')
        expect(toasts).toHaveLength(1)
        expect(toasts[0]).toHaveTextContent('최대 255까지 입력할 수 있습니다')
      },
      { timeout: 5000 },
    )
    // 2) 같은 실패가 제목 아래 role=alert 한 줄로도 남는다 — 토스트가 사라져도 같은 말이 계속 보인다.
    const inline = await screen.findByRole('alert')
    expect(inline).toHaveTextContent('이 제목은 저장되지 않았습니다 — 최대 255까지 입력할 수 있습니다')
    // 3) 칸과 안내는 ARIA 로 이어진다 — 안내 노드의 id 와 칸의 aria-describedby 가 같은 값인지까지.
    expect(titleBox).toHaveAttribute('aria-invalid', 'true')
    expect(titleBox).toHaveAttribute('aria-describedby', 'wiki-title-save-error')
    expect(titleBox.getAttribute('aria-describedby')).toBe(screen.getByTestId('wiki-title-save-error').id)
    // 4) 알림을 지우고 다른 긴 제목으로 다시 시도해 또 실패하면 토스트가 다시 뜬다.
    act(() => {
      toast.dismiss()
    })
    await waitFor(() => expect(document.querySelectorAll('[data-sonner-toast]')).toHaveLength(0))
    fireEvent.change(titleBox, { target: { value: 'ㄴ'.repeat(300) } })
    await waitFor(() => expect(document.querySelectorAll('[data-sonner-toast]')).toHaveLength(1), { timeout: 5000 })
    // 고쳐 다시 시도해 또 실패하면 안내도 다시 생긴다 — 지난 시도의 문구가 남아 있는 게 아니라 새 실패의 결과다.
    expect(screen.getByRole('alert')).toHaveTextContent('이 제목은 저장되지 않았습니다 — 최대 255까지 입력할 수 있습니다')
    // 5) 제목을 고쳐 바꾸는 순간 지난 실패 안내와 aria-invalid 는 칸에서 떨어진다.
    fireEvent.change(titleBox, { target: { value: '짧은 제목' } })
    expect(screen.queryByTestId('wiki-title-save-error')).not.toBeInTheDocument()
    expect(titleBox).not.toHaveAttribute('aria-invalid')
  })

  // WP-2951 — 포커스 중 400 포기로 남은 안내가, blur 로 입력이 저장된 제목으로 되돌아간 뒤에도 남지 않는다.
  test('제목 저장 실패 안내는 포커스를 떼 제목이 저장된 값으로 되돌면 사라진다', async () => {
    const { user } = open({
      path: '/wiki/spaces/1/pages/1',
      tree: () => HEADER_TREE,
      detail: headerDetail(),
      handlers: [
        http.put('/api/v1/wiki/pages/1', () =>
          HttpResponse.json(
            { message: 'Validation failed', errors: { title: '최대 255까지 입력할 수 있습니다' } },
            { status: 400 },
          ),
        ),
      ],
    })
    const titleBox = await screen.findByRole('textbox', { name: '페이지 제목' })
    // 포커스를 켠 채 넣어야 실패가 난 뒤에도 입력이 원격 제목으로 되돌지 않아(400 포기 시 포커스 유지) 안내가 남고, blur 경로를 진짜로 건넌다.
    await user.click(titleBox)
    fireEvent.change(titleBox, { target: { value: 'ㄱ'.repeat(300) } })
    await screen.findByRole('alert')
    // blur → 실패한 제목이 저장된(원격) 제목으로 되돌고, 안내·aria-invalid 도 함께 사라진다.
    fireEvent.blur(titleBox)
    expect(screen.queryByTestId('wiki-title-save-error')).not.toBeInTheDocument()
    expect(titleBox).not.toHaveAttribute('aria-invalid')
    expect(titleBox).toHaveValue('제품 문서')
  })

  test('VIEWER 는 ⋯ 에 버전 기록·마크다운 소스가 있고 삭제는 없다(WP-602·#753)', async () => {
    const { user } = open({
      path: '/wiki/spaces/1/pages/1',
      spaces: () => [wikiSpace({ id: 1, name: '팀 노트', ownerId: 9, role: 'VIEWER' })],
      tree: () => HEADER_TREE,
      detail: headerDetail(),
    })
    const title = await screen.findByRole('textbox', { name: '페이지 제목' })
    expect(title).toHaveAttribute('readonly')
    expect(title).toHaveValue('제품 문서')
    await openPageMenu(user)
    expect(await screen.findByTestId('wiki-menu-history')).toBeInTheDocument()
    expect(screen.getByTestId('wiki-menu-source')).toBeInTheDocument()
    expect(screen.queryByTestId('wiki-menu-delete')).not.toBeInTheDocument()
  })

  test('「전체 폭」 저장이 거절되면 켜짐을 되돌리고 서버 사유를 알린다(WP-793)', async () => {
    const puts: unknown[] = []
    const { user } = open({
      path: '/wiki/spaces/1/pages/1',
      tree: () => HEADER_TREE,
      detail: headerDetail({ fullWidth: false }),
      handlers: [
        http.put('/api/v1/wiki/pages/1', async ({ request }) => {
          puts.push(await request.json())
          return HttpResponse.json({ message: '편집 권한이 없습니다' }, { status: 403 })
        }),
      ],
    })
    await openPageMenu(user)
    await user.click(await screen.findByRole('menuitemcheckbox', { name: '전체 폭' }))
    expect(await screen.findByText('편집 권한이 없습니다')).toBeInTheDocument()
    expect(puts).toEqual([{ title: null, body: null, fullWidth: true }])
    await waitFor(() => expect(screen.getByRole('menuitemcheckbox', { name: '전체 폭' })).toHaveAttribute('aria-checked', 'false'))
  })

  test('뷰어도 상단 AI 요약 카드를 본다(WP-301)', async () => {
    open({
      path: '/wiki/spaces/1/pages/1',
      spaces: () => [wikiSpace({ id: 1, name: '팀 노트', role: 'VIEWER' })],
      tree: () => HEADER_TREE,
      detail: headerDetail(),
      handlers: [
        http.get('/api/v1/wiki/pages/1/summary', () =>
          HttpResponse.json({ summary: '배포를 10/9 로 확정했다.', status: 'READY', summaryVersion: 1, pageVersion: 1, summarizedAt: '2026-10-08T05:20:00Z' }),
        ),
      ],
    })
    expect(await screen.findByTestId('wiki-ai-summary')).toHaveTextContent('배포를 10/9 로 확정했다.')
  })
})

// ── 백링크(wiki-mentions) ────────────────────────────────────────────────

describe('백링크 패널', () => {
  test('참조하는 페이지를 제목·공간 이름으로 보이고, 누르면 그 페이지 자신의 공간 주소로 간다', async () => {
    const backlinks: WikiBacklink[] = [
      { pageId: 501, spaceId: 1, spaceName: '팀 위키', title: '회의록 2026', updatedAt: '2026-06-10T00:00:00Z' },
      { pageId: 502, spaceId: 2, spaceName: '엔지니어링', title: '제품 로드맵', updatedAt: '2026-06-11T00:00:00Z' },
    ]
    const { user, location } = open({
      path: '/wiki/spaces/1/pages/1',
      tree: () => HEADER_TREE,
      detail: headerDetail(),
      handlers: [http.get('/api/v1/wiki/pages/1/backlinks', () => HttpResponse.json({ items: backlinks }))],
    })
    const panel = await screen.findByTestId('wiki-backlinks-panel')
    expect(panel).toHaveTextContent('이 페이지를 참조하는 곳')
    expect(screen.getByTestId('wiki-backlink-501')).toHaveTextContent('회의록 2026')
    expect(screen.getByTestId('wiki-backlink-501')).toHaveTextContent('팀 위키')
    expect(screen.getByTestId('wiki-backlink-502')).toHaveTextContent('제품 로드맵')
    expect(screen.getByTestId('wiki-backlink-502')).toHaveTextContent('엔지니어링')
    await user.click(screen.getByTestId('wiki-backlink-502'))
    await waitFor(() => expect(location()).toBe('/wiki/spaces/2/pages/502'))
  })

  test('백링크가 없으면 패널을 그리지 않는다', async () => {
    open({ path: '/wiki/spaces/1/pages/1', tree: () => HEADER_TREE, detail: headerDetail() })
    await screen.findByTestId('wiki-page-header')
    // 백링크 조회가 끝난 뒤에도 없다.
    await act(() => new Promise((r) => setTimeout(r, 50)))
    expect(screen.queryByTestId('wiki-backlinks-panel')).not.toBeInTheDocument()
  })
})

describe('연결된 일정 패널', () => {
  const eventsUrl = '/api/v1/calendar/notes/1/events'
  const item = {
    eventId: 7,
    occurrenceDate: null,
    overrideEventId: null,
    title: '주간 회의',
    startsAt: '2026-11-18T01:00:00Z',
    endsAt: '2026-11-18T02:00:00Z',
    allDay: false,
    attendeeCount: 5,
  }

  test('이어진 일정을 제목·보조 글로 보이고, 행을 누르면 캘린더 딥링크로 간다', async () => {
    const { user, location } = open({
      path: '/wiki/spaces/1/pages/1',
      tree: () => HEADER_TREE,
      detail: headerDetail(),
      handlers: [http.get(eventsUrl, () => HttpResponse.json({ items: [item] }))],
    })
    const panel = await screen.findByTestId('wiki-linked-events-panel')
    expect(panel).toHaveTextContent('연결된 일정')
    const row = within(panel).getByTestId('wiki-linked-event-7-single')
    expect(row).toHaveTextContent('주간 회의')
    expect(row).toHaveTextContent('10:00 · 참석 5명')
    await user.click(row)
    await waitFor(() => expect(location()).toBe('/calendar?eventId=7'))
  })

  test('반복 회차 행은 occurrence 를 붙여 이동한다', async () => {
    const occ = '2026-11-25T01:00:00Z'
    const { user, location } = open({
      path: '/wiki/spaces/1/pages/1',
      tree: () => HEADER_TREE,
      detail: headerDetail(),
      handlers: [http.get(eventsUrl, () => HttpResponse.json({ items: [{ ...item, occurrenceDate: occ }] }))],
    })
    await user.click(await screen.findByTestId(`wiki-linked-event-7-${occ}`))
    await waitFor(() => expect(location()).toBe('/calendar?eventId=7&occurrence=2026-11-25T01%3A00%3A00Z'))
  })

  test('「이 회차만」 옮긴 회차 행은 testid 는 (마스터, 회차) 그대로, 이동은 override 일정으로(WP-1703)', async () => {
    const occ = '2026-11-25T01:00:00Z'
    const { user, location } = open({
      path: '/wiki/spaces/1/pages/1',
      tree: () => HEADER_TREE,
      detail: headerDetail(),
      handlers: [
        http.get(eventsUrl, () => HttpResponse.json({ items: [{ ...item, occurrenceDate: occ, overrideEventId: 42 }] })),
      ],
    })
    await user.click(await screen.findByTestId(`wiki-linked-event-7-${occ}`))
    await waitFor(() => expect(location()).toBe('/calendar?eventId=42'))
  })

  test('이어진 일정이 없으면 패널을 그리지 않는다', async () => {
    open({
      path: '/wiki/spaces/1/pages/1',
      tree: () => HEADER_TREE,
      detail: headerDetail(),
      handlers: [http.get(eventsUrl, () => HttpResponse.json({ items: [] }))],
    })
    await screen.findByTestId('wiki-page-header')
    await act(() => new Promise((r) => setTimeout(r, 50)))
    expect(screen.queryByTestId('wiki-linked-events-panel')).not.toBeInTheDocument()
  })

  test('조회가 404 여도 패널을 그리지 않는다', async () => {
    open({
      path: '/wiki/spaces/1/pages/1',
      tree: () => HEADER_TREE,
      detail: headerDetail(),
      handlers: [http.get(eventsUrl, () => HttpResponse.json({ status: 404, message: '없음' }, { status: 404 }))],
    })
    await screen.findByTestId('wiki-page-header')
    await act(() => new Promise((r) => setTimeout(r, 50)))
    expect(screen.queryByTestId('wiki-linked-events-panel')).not.toBeInTheDocument()
  })

  test('백링크 패널과 함께 있으면 연결된 일정이 DOM 순서상 앞이다', async () => {
    const backlinks: WikiBacklink[] = [{ pageId: 501, spaceId: 1, spaceName: '팀 위키', title: '회의록 2026', updatedAt: '2026-06-10T00:00:00Z' }]
    open({
      path: '/wiki/spaces/1/pages/1',
      tree: () => HEADER_TREE,
      detail: headerDetail(),
      handlers: [
        http.get(eventsUrl, () => HttpResponse.json({ items: [item] })),
        http.get('/api/v1/wiki/pages/1/backlinks', () => HttpResponse.json({ items: backlinks })),
      ],
    })
    const events = await screen.findByTestId('wiki-linked-events-panel')
    const links = await screen.findByTestId('wiki-backlinks-panel')
    expect(events.compareDocumentPosition(links) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
  })
})

// ── 공유하는 쪽(wiki-share-owner) ────────────────────────────────────────

const SHARE_SPACE = 9
const SHARE_PAGE = 101
const SHARE_TITLE = '제품 로드맵'
const tokenOf = (n: number) => `wsh_owner${n}`

/** 서버가 가진 공유 한 건 — 라우트가 읽고 써서 다음 GET(트리·상세·공유 상태)에 그대로 돌아온다. */
type ServerShare = { share: WikiPageShare | null; accessRequests: WikiPageShareState['accessRequests']; tokenSeq: number }

const existingShare = (over: Partial<WikiPageShare> = {}): WikiPageShare => ({
  pageId: SHARE_PAGE,
  token: tokenOf(1),
  audience: 'WORKSPACE',
  permission: 'VIEW',
  includeChildren: false,
  people: [],
  groups: [],
  createdBy: { userId: 1, name: '나' },
  createdAt: '2026-10-20T00:00:00Z',
  updatedAt: '2026-10-20T00:00:00Z',
  expiresAt: null,
  lastAccessedAt: null,
  viewCount: 0,
  ...over,
})

/** 공유하는 쪽 노트 화면 — 공유 상태·저장·재발급·해제·기록·접근 요청 처리. 요청은 calls 에 모은다. */
function openShareOwner(server: ServerShare, { role = 'OWNER' as WikiRole, path = `/wiki/spaces/${SHARE_SPACE}/pages/${SHARE_PAGE}` } = {}) {
  const calls: { method: string; path: string; body?: unknown }[] = []
  const sharePath = `/api/v1/wiki/pages/${SHARE_PAGE}/share`
  const record = async (request: Request) => {
    const body = request.method === 'PUT' ? await request.json() : undefined
    calls.push({ method: request.method, path: new URL(request.url).pathname, body })
  }
  const view = open({
    path,
    spaces: () => [wikiSpace({ id: SHARE_SPACE, type: 'PERSONAL', name: '내 노트', role })],
    tree: () => [
      {
        ...wikiPageSummary({ id: SHARE_PAGE, title: SHARE_TITLE }),
        share: server.share && { audience: server.share.audience, includeChildren: server.share.includeChildren, expired: shareExpired(server) },
      },
    ],
    // 서버처럼 만료된 공유는 shared 가 아니고 shareExpired 다(WP-1086).
    detail: (id) =>
      wikiPageDetail({ id, spaceId: SHARE_SPACE, title: SHARE_TITLE, shared: server.share != null && !shareExpired(server), shareExpired: shareExpired(server) }),
    handlers: [
      // 외부 공개 확인 창이 부르는 노트 스크립트 점검(WP-1290) — 스크립트 블록이 없는 노트.
      ...htmlScriptsCheckHandlers().handlers,
      http.get(sharePath, async ({ request }) => {
        await record(request)
        const state: WikiPageShareState = { share: server.share, externalShareEnabled: true, inheritedFrom: null, accessRequests: server.accessRequests, excludedFromParent: false, excludedPages: [] }
        return HttpResponse.json(state)
      }),
      http.put(sharePath, async ({ request }) => {
        const req = (await request.clone().json()) as { audience: WikiPageShare['audience']; permission: WikiPageShare['permission']; includeChildren: boolean; expiresAt: string | null }
        await record(request)
        server.share = existingShare({ ...req, token: server.share?.token ?? tokenOf(server.tokenSeq) })
        return HttpResponse.json(server.share)
      }),
      http.delete(sharePath, async ({ request }) => {
        await record(request)
        server.share = null
        return new HttpResponse(null, { status: 204 })
      }),
      http.post(`${sharePath}/regenerate`, async ({ request }) => {
        await record(request)
        server.tokenSeq += 1
        server.share = { ...(server.share as WikiPageShare), token: tokenOf(server.tokenSeq) }
        return HttpResponse.json(server.share)
      }),
      // 사람 지정 공유의 사람 고르기(MemberSearchPopover)가 미리 부르는 구성원 검색.
      http.get('/api/v1/members', () => HttpResponse.json({ content: [], page: 0, size: 20, totalElements: 0, totalPages: 0 })),
      http.get(`${sharePath}/events`, async ({ request }) => (await record(request), HttpResponse.json([]))),
      http.post(`${sharePath}/access-requests/:id/:decision`, async ({ request, params }) => {
        await record(request)
        server.accessRequests = server.accessRequests.filter((r) => r.id !== Number(params.id))
        return new HttpResponse(null, { status: 204 })
      }),
    ],
  })
  return { ...view, calls }
}

/** 서버의 만료 판정 대신 — 테스트의 Date 로 같은 판정을 한다. */
const shareExpired = (server: ServerShare) => isShareExpired(server.share?.expiresAt ?? null)

const newServer = (over: Partial<ServerShare> = {}): ServerShare => ({ share: null, accessRequests: [], tokenSeq: 1, ...over })
const shareDialog = () => screen.findByTestId('wiki-share-dialog')

describe('노트 공유 — 공유하는 쪽', () => {
  test('외부 공개로 바꾸면 확인을 받은 뒤 보기·이 페이지만·30일 만료로 저장한다', async () => {
    // 만료는 지금(Date)으로 정해진다 — 시각만 고정하고 타이머는 그대로 둔다.
    vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-10-21T03:00:00.000Z') })
    const server = newServer({ share: existingShare({ permission: 'EDIT', includeChildren: true }) })
    const { user, calls } = openShareOwner(server)
    await user.click(await screen.findByTestId('wiki-share-button'))
    const dialog = await shareDialog()
    await user.click(within(dialog).getByTestId('wiki-share-audience'))
    await user.click(await screen.findByRole('option', { name: /링크가 있는 누구나\(외부\)/ }))
    const confirm = await screen.findByTestId('wiki-share-confirm')
    expect(confirm).toHaveTextContent('외부에 공개할까요?')
    // 확인을 받기 전에는 저장하지 않는다.
    expect(calls.filter((c) => c.method === 'PUT')).toEqual([])
    await user.click(within(confirm).getByRole('button', { name: '외부 공개' }))
    await waitFor(() =>
      expect(calls.filter((c) => c.method === 'PUT').map((c) => c.body)).toEqual([
        { audience: 'PUBLIC', permission: 'VIEW', includeChildren: false, userIds: [], groupIds: [], expiresAt: '2026-11-20T03:00:00.000Z' },
      ]),
    )
    await waitFor(() => expect(within(dialog).getByTestId('wiki-share-permission')).toBeDisabled())
    expect(within(dialog).getByTestId('wiki-share-expiry')).toHaveTextContent('2026')
  })

  test('만료된 공유는 헤더 「공유 만료」·트리 끊긴 링크로 보이고, 공유 창에서 만료를 미루면 「공유 중」으로 돌아온다(WP-1086)', async () => {
    vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-10-29T03:00:00.000Z') })
    const server = newServer({ share: existingShare({ expiresAt: '2026-10-28T00:00:00.000Z' }) })
    const { user, calls } = openShareOwner(server)
    expect(await screen.findByTestId('wiki-share-button')).toHaveTextContent(/^공유 만료$/)
    expect(screen.getByTestId(`wiki-tree-shared-${SHARE_PAGE}`)).toHaveAttribute('data-mark', 'expired')
    expect(screen.getByTestId(`wiki-tree-shared-${SHARE_PAGE}`)).toHaveAccessibleName('링크 공유 만료됨')
    await user.click(screen.getByTestId('wiki-share-button'))
    const dialog = await shareDialog()
    await waitFor(() => expect(within(dialog).getByTestId('wiki-share-copy')).toBeDisabled())
    expect(within(dialog).getByTestId('wiki-share-expiry')).toHaveTextContent('만료됨')
    // 만료를 7일 뒤로 미루면 링크가 다시 열린다 — 헤더·트리도 살아 있는 공유로 돌아온다.
    await user.click(within(dialog).getByTestId('wiki-share-expiry'))
    await user.click(await screen.findByRole('option', { name: '7일 뒤' }))
    await waitFor(() =>
      expect(calls.filter((c) => c.method === 'PUT').map((c) => (c.body as { expiresAt: string }).expiresAt)).toEqual(['2026-11-05T03:00:00.000Z']),
    )
    await waitFor(() => expect(within(dialog).getByTestId('wiki-share-copy')).toBeEnabled())
    await waitFor(() => expect(screen.getByTestId('wiki-share-button')).toHaveTextContent(/^공유 중$/))
    expect(screen.getByTestId(`wiki-tree-shared-${SHARE_PAGE}`)).toHaveAttribute('data-mark', 'own')
  })

  test('재발급·해제는 확인을 받고, 해제하면 헤더·트리가 공유 전으로 돌아간다', async () => {
    const server = newServer({ share: existingShare() })
    const { user, calls } = openShareOwner(server)
    // 공유 중 — 헤더는 「공유 중」, 트리에 자기 공유 표시.
    expect(await screen.findByTestId('wiki-share-button')).toHaveTextContent('공유 중')
    expect(screen.getByTestId(`wiki-tree-shared-${SHARE_PAGE}`)).toHaveAttribute('data-mark', 'own')
    await user.click(screen.getByTestId('wiki-share-button'))
    const dialog = await shareDialog()
    const origin = window.location.origin
    await waitFor(() => expect(within(dialog).getByTestId('wiki-share-url')).toHaveValue(`${origin}/wiki/share/${tokenOf(1)}`))
    const posts = () => calls.filter((c) => c.method === 'POST' && c.path.endsWith('/regenerate'))
    const deletes = () => calls.filter((c) => c.method === 'DELETE')
    // 재발급 — 취소하면 보내지 않고, 확인하면 새 링크로 바뀐다.
    await user.click(within(dialog).getByTestId('wiki-share-regenerate'))
    expect(await screen.findByTestId('wiki-share-confirm')).toHaveTextContent('링크를 다시 만들까요?')
    await user.click(within(screen.getByTestId('wiki-share-confirm')).getByRole('button', { name: '취소' }))
    expect(posts()).toEqual([])
    await user.click(within(dialog).getByTestId('wiki-share-regenerate'))
    await user.click(within(await screen.findByTestId('wiki-share-confirm')).getByRole('button', { name: '다시 만들기' }))
    await waitFor(() => expect(within(dialog).getByTestId('wiki-share-url')).toHaveValue(`${origin}/wiki/share/${tokenOf(2)}`))
    expect(posts()).toHaveLength(1)
    // 해제 — 확인해야 DELETE 가 나가고, 끝나면 공유 전 화면으로 돌아간다.
    await user.click(within(dialog).getByTestId('wiki-share-switch'))
    expect(await screen.findByTestId('wiki-share-confirm')).toHaveTextContent('공유를 해제할까요?')
    expect(deletes()).toEqual([])
    await user.click(within(screen.getByTestId('wiki-share-confirm')).getByRole('button', { name: '해제' }))
    await waitFor(() => expect(within(dialog).queryByTestId('wiki-share-url')).not.toBeInTheDocument())
    expect(deletes()).toHaveLength(1)
    await user.click(within(dialog).getByTestId('wiki-share-close'))
    await waitFor(() => expect(screen.getByTestId('wiki-share-button')).toHaveTextContent(/^공유$/))
    await waitFor(() => expect(screen.queryByTestId(`wiki-tree-shared-${SHARE_PAGE}`)).not.toBeInTheDocument())
  })

  test('접근 요청을 승인·거절하면 그 API 를 부르고, 처리된 요청은 목록에서 사라진다', async () => {
    const server = newServer({
      share: existingShare({ audience: 'PEOPLE' }),
      accessRequests: [
        { id: 41, requester: { userId: 9, name: '최요청' }, requestedAt: '2026-10-20T02:00:00Z' },
        { id: 42, requester: { userId: 10, name: '정거절' }, requestedAt: '2026-10-20T03:00:00Z' },
      ],
    })
    const { user, calls } = openShareOwner(server)
    await user.click(await screen.findByTestId('wiki-share-button'))
    const requests = await screen.findByTestId('wiki-share-requests')
    expect(requests).toHaveTextContent('접근 요청 2건')
    const row = (name: string) => within(screen.getByTestId('wiki-share-requests')).getByText(name).closest('li') as HTMLElement
    await user.click(within(row('최요청')).getByRole('button', { name: '승인' }))
    await waitFor(() => expect(screen.getByTestId('wiki-share-requests')).toHaveTextContent('접근 요청 1건'))
    expect(screen.getByTestId('wiki-share-requests')).not.toHaveTextContent('최요청')
    await user.click(within(row('정거절')).getByRole('button', { name: '거절' }))
    await waitFor(() => expect(screen.queryByTestId('wiki-share-requests')).not.toBeInTheDocument())
    expect(calls.filter((c) => c.method === 'POST').map((c) => c.path)).toEqual([
      `/api/v1/wiki/pages/${SHARE_PAGE}/share/access-requests/41/approve`,
      `/api/v1/wiki/pages/${SHARE_PAGE}/share/access-requests/42/deny`,
    ])
  })

  test('접근 요청 알림으로 ?share=1 을 달고 열면 편집자에게 공유 창을 띄운다', async () => {
    openShareOwner(newServer(), { path: `/wiki/spaces/${SHARE_SPACE}/pages/${SHARE_PAGE}?share=1` })
    expect(await screen.findByRole('dialog')).toHaveTextContent('링크로 공유')
  })

  test('읽기 전용(VIEWER)에게는 공유 버튼이 없고 공유 상태도 조회하지 않으며, ?share=1 표시는 지운다', async () => {
    const server = newServer({ share: existingShare() })
    const { calls, location } = openShareOwner(server, { role: 'VIEWER', path: `/wiki/spaces/${SHARE_SPACE}/pages/${SHARE_PAGE}?share=1` })
    expect(await screen.findByTestId('wiki-page-menu')).toBeInTheDocument()
    await waitFor(() => expect(location()).toBe(`/wiki/spaces/${SHARE_SPACE}/pages/${SHARE_PAGE}`))
    expect(screen.queryByTestId('wiki-share-button')).not.toBeInTheDocument()
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    // 트리의 공유 표시는 읽기 전용에게도 보인다(트리 응답이 싣는 요약일 뿐 토큰은 없다).
    expect(screen.getByTestId(`wiki-tree-shared-${SHARE_PAGE}`)).toBeInTheDocument()
    expect(calls).toEqual([])
  })
})

// ── 버전 기록(wiki-revisions) ─────────────────────────────────────────────
// 미리보기의 변경 표시·복원은 라이브 문서(동기화 서버)와 편집 가능(첫 동기화 뒤)에 달려 E2E 에 남는다. 목록·주소 상태만 여기서 본다.

const REV_PAGE = 282
const REV_TITLE = '10월 1주차 스프린트 리뷰'
const KIM = { id: 2, name: '김철수' }
const LEE = { id: 5, name: '이영희' }
const PARK = { id: 3, name: '박민수' }
const CHOI = { id: 6, name: '최수진 (플랫폼개발팀 · 백엔드 파트 리드)' }
const revItem = (version: number, iso: string, editors: { id: number; name: string }[], aiActor: { id: number; name: string } | null = null) => ({
  version,
  title: REV_TITLE,
  editedAt: new Date(iso).toISOString(),
  createdAt: new Date(iso).toISOString(),
  reason: aiActor ? ('AI' as const) : ('SESSION' as const),
  editors,
  aiActor,
})
const REV_LIST: WikiRevisionList = {
  current: { version: 7, editedAt: new Date('2026-10-07T14:50:00+09:00').toISOString(), editors: [KIM, PARK, LEE] },
  items: [
    revItem(6, '2026-10-07T14:32:00+09:00', [LEE], LEE),
    revItem(5, '2026-10-07T14:05:00+09:00', [KIM, PARK]),
    revItem(4, '2026-10-07T11:20:00+09:00', [LEE]),
    revItem(3, '2026-10-06T17:48:00+09:00', [CHOI]),
    revItem(2, '2026-10-05T09:12:00+09:00', [KIM]),
  ],
}

/** 버전 기록 화면 — 날짜 묶음이 실행 시각에 흔들리지 않게 Date 만 2026-10-07 15:00(KST)으로 고정한다. */
function openRevisions(query = '') {
  vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-10-07T15:00:00+09:00') })
  return open({
    path: `/wiki/spaces/1/pages/${REV_PAGE}${query}`,
    tree: () => [wikiPageSummary({ id: REV_PAGE, title: REV_TITLE })],
    detail: (id) => wikiPageDetail({ id, title: REV_TITLE }),
    handlers: [
      http.get(`/api/v1/wiki/pages/${REV_PAGE}/revisions`, () => HttpResponse.json(REV_LIST)),
      http.get(`/api/v1/wiki/pages/${REV_PAGE}/revisions/:v`, ({ params }) => {
        const item = REV_LIST.items.find((i) => i.version === Number(params.v))
        return HttpResponse.json({ ...item, body: `${params.v}판 본문` })
      }),
    ],
  })
}
const revRow = (v: number | 'current') => screen.getByTestId(`wiki-revision-item-${v}`)
// 글자는 고르기 단추 밖(li)에 있다 — 이름이 사람 카드 트리거라 단추 안에 둘 수 없다(WP-1768).
const revText = (v: number | 'current') => revRow(v).closest('li')!

describe('노트 버전 기록', () => {
  test('⋯ → 버전 기록은 날짜로 묶은 목록을 보이고, 맨 위는 현재 버전, AI 판은 ✦ 표식이며 고른 줄로 선택이 옮겨 가고 ✕ 로 닫는다', async () => {
    const { user, location } = openRevisions()
    await openPageMenu(user)
    await user.click(await screen.findByTestId('wiki-menu-history'))
    const panel = await screen.findByTestId('wiki-revision-panel')
    expect(location()).toMatch(/[?&]history=1/)
    await waitFor(() => expect([...panel.querySelectorAll('h3')].map((h) => h.textContent)).toEqual(['오늘', '어제', '10월 5일']))
    expect(revText('current')).toHaveTextContent('현재 버전')
    expect(revText('current')).toHaveTextContent('김철수 외 2명 · 편집 중')
    expect(revRow('current')).toHaveAttribute('aria-current', 'true')
    expect(revText(6)).toHaveTextContent('14:32')
    expect(revText(6)).toHaveTextContent('이영희 (AI 수정)')
    expect(revText(6).querySelector('svg.lucide-sparkles')).not.toBeNull()
    expect(revText(5)).toHaveTextContent('김철수, 박민수')
    expect(revText(3)).toHaveTextContent('17:48')
    expect(revText(2)).toHaveTextContent('09:12')
    // 선택 줄(aria-current)만 선택 표시(막대 + bg-selected) — 판을 고르면 표시가 옮겨 간다(WP-368).
    expect(revRow('current').className).toMatch(/bg-selected/)
    expect(revRow(5).className).not.toMatch(/bg-selected/)
    await user.click(revRow(5))
    await waitFor(() => expect(revRow(5)).toHaveAttribute('aria-current', 'true'))
    expect(revRow(5).className).toMatch(/bg-selected/)
    expect(revRow(5).className).toMatch(/selection-bar/)
    expect(revRow('current')).not.toHaveAttribute('aria-current')
    await user.click(screen.getByTestId('wiki-revision-panel-close'))
    await waitFor(() => expect(screen.queryByTestId('wiki-revision-panel')).not.toBeInTheDocument())
    expect(location()).not.toMatch(/history=/)
  })

  test('판을 고르면 읽기 전용 미리보기가 열리고, 뒤로 가기는 미리보기 → 목록 → 노트 순으로 닫는다', async () => {
    const { user, location } = openRevisions()
    await openPageMenu(user)
    await user.click(await screen.findByTestId('wiki-menu-history'))
    await screen.findByTestId('wiki-revision-panel')
    await user.click(await screen.findByTestId('wiki-revision-item-5'))
    expect(await screen.findByTestId('wiki-revision-bar')).toHaveTextContent('10월 7일 14:05 버전 미리보기 — 읽기 전용')
    expect(location()).toMatch(/[?&]rev=5/)
    // 편집기는 마운트된 채 가려진다(inert) — 미리보기는 편집할 수 없다.
    expect(screen.getByTestId('wiki-editor-scroll')).toHaveAttribute('inert')
    // 미리보기 중엔 머리 「목차」 단추가 없다(WP-3209).
    expect(screen.queryByTestId('wiki-toc-button')).not.toBeInTheDocument()
    act(() => window.history.back())
    await waitFor(() => expect(screen.queryByTestId('wiki-revision-bar')).not.toBeInTheDocument())
    expect(screen.getByTestId('wiki-revision-panel')).toBeInTheDocument()
    expect(revRow('current')).toHaveAttribute('aria-current', 'true')
    expect(location()).toMatch(/[?&]history=1/)
    expect(location()).not.toMatch(/rev=/)
    act(() => window.history.back())
    await waitFor(() => expect(screen.queryByTestId('wiki-revision-panel')).not.toBeInTheDocument())
    expect(location()).toBe(`/wiki/spaces/1/pages/${REV_PAGE}`)
  })

  // 닫으면 누른 ✕ 가 패널과 함께 사라져 초점이 body 로 빠졌다(WP-3555) — 열었던 ⋯ 「페이지 메뉴」로 돌려준다.
  const closeByKeyboard = async (user: ReturnType<typeof openRevisions>['user']) => {
    act(() => screen.getByTestId('wiki-revision-panel-close').focus())
    await user.keyboard('{Enter}')
    await waitFor(() => expect(screen.queryByTestId('wiki-revision-panel')).not.toBeInTheDocument())
  }

  test('키보드로 연 버전 기록을 ✕ 로 닫으면 초점이 페이지 메뉴로 돌아온다(WP-3555)', async () => {
    const { user } = openRevisions()
    const menu = await screen.findByTestId('wiki-page-menu')
    act(() => menu.focus())
    await user.keyboard('{Enter}')
    const item = await screen.findByTestId('wiki-menu-history')
    act(() => item.focus())
    await user.keyboard('{Enter}')
    await screen.findByTestId('wiki-revision-panel')
    await closeByKeyboard(user)
    await waitFor(() => expect(screen.getByTestId('wiki-page-menu')).toHaveFocus())
  })

  test('주소로 바로 연 버전 기록(판 고름 포함)을 닫아도 초점이 페이지 메뉴로 돌아온다', async () => {
    const { user } = openRevisions('?history=1&rev=5')
    await screen.findByTestId('wiki-revision-bar')
    await closeByKeyboard(user)
    expect(screen.queryByTestId('wiki-revision-bar')).not.toBeInTheDocument()
    await waitFor(() => expect(screen.getByTestId('wiki-page-menu')).toHaveFocus())
  })

  test('다른 곳에 초점을 두고 뒤로 가기로 닫으면 그 자리를 지킨다', async () => {
    const { user } = openRevisions()
    await openPageMenu(user)
    await user.click(await screen.findByTestId('wiki-menu-history'))
    await screen.findByTestId('wiki-revision-panel')
    const title = screen.getByPlaceholderText('제목 없음')
    act(() => title.focus())
    expect(title).toHaveFocus()
    act(() => window.history.back())
    await waitFor(() => expect(screen.queryByTestId('wiki-revision-panel')).not.toBeInTheDocument())
    expect(title).toHaveFocus()
  })
})

afterEach(() => {
  vi.useRealTimers()
})

// ── 수정 잠금(WP-3210) ──────────────────────────────────────────────────

/** 노트의 동기화 세션을 첫 동기화까지 끝낸 상태로 만든다(silentCollab 은 서버가 답하지 않아 본문이 영영 준비되지 않는다). 연결 끊김은 disconnect 를 보낸다. */
function syncCollab(pageId: number, scope: 'read-write' | 'readonly' = 'read-write') {
  const provider = openCollabSession(pageId).provider as unknown as {
    emit: (e: string, ...a: unknown[]) => void
  }
  act(() => {
    Object.defineProperty(provider, 'isAuthenticated', { value: true, configurable: true })
    Object.defineProperty(provider, 'isSynced', { value: true, configurable: true })
    provider.emit('authenticated', { scope })
    provider.emit('synced', { state: true })
  })
  return provider
}
/** 잠금 해제 뒤 서버가 편집 역할을 되돌려 알리는 통지(collab:role) — 이걸 받아야 본문이 다시 편집 가능해진다. */
function restoreEditorRole(pageId: number) {
  const provider = openCollabSession(pageId).provider as unknown as { emit: (e: string, a: unknown) => void }
  act(() => provider.emit('stateless', { payload: '{"type":"collab:role","role":"EDITOR"}' }))
}
const proseMirror = () => document.querySelector('.ProseMirror') as HTMLElement
const syncChip = () => screen.getByTestId('wiki-sync-status')

describe('수정 잠금된 노트', () => {
  const LOCKED = { editLockedBy: 7, editLockedAt: '2026-12-20T03:00:00Z', editLockedByName: '김잠금' }
  const lockedDetail = (over: Partial<WikiPageDetail> = {}) => headerDetail({ ...LOCKED, ...over })

  test('locked page is read-only and shows banner not role notice', async () => {
    // 잠기면 서버가 편집 역할을 VIEWER 로 낮춰 알린다 — 그 통지(readonly)가 와도 「읽기 전용」 칩 대신 잠금 띠만 보인다.
    syncCollab(1, 'readonly')
    const { user } = open({ path: '/wiki/spaces/1/pages/1', tree: () => HEADER_TREE, detail: lockedDetail() })
    const banner = await screen.findByTestId('wiki-edit-lock-banner')
    await waitFor(() => expect(proseMirror()).toHaveAttribute('contenteditable', 'false'))
    // WP-3255 — 읽기 전용 본문은 입력란이 아니라 이름 있는 document 로 읽힌다(탐색 구조 유지).
    expect(screen.getByRole('document', { name: '페이지 본문' })).toBe(proseMirror())
    expect(proseMirror()).not.toHaveAttribute('aria-readonly')
    expect(proseMirror()).not.toHaveAttribute('aria-multiline')
    expect(syncChip()).toHaveAttribute('data-status', 'live')
    expect(banner).toHaveTextContent('수정 잠금 — 읽기만 할 수 있습니다 · 김잠금 님이')
    expect(screen.getByTestId('wiki-page-edit-lock-badge')).toHaveTextContent('잠김')
    expect(screen.getByRole('textbox', { name: '페이지 제목' })).toHaveAttribute('readonly')
    // 편집 권한은 그대로라 풀 수 있다 — 단추가 있고, 「보기 권한」류 읽기 전용 칩은 없다.
    expect(within(banner).getByRole('button', { name: '잠금 해제' })).toBeInTheDocument()
    expect(screen.queryByText('읽기 전용')).not.toBeInTheDocument()
    // 전체 폭은 막혀 보이고 삭제는 그대로(잠금은 권한이 아니다).
    await openPageMenu(user)
    expect(await screen.findByTestId('wiki-menu-edit-lock')).toHaveAttribute('aria-checked', 'true')
    expect(screen.getByRole('menuitemcheckbox', { name: '전체 폭' })).toHaveAttribute('aria-disabled', 'true')
    expect(screen.getByTestId('wiki-menu-delete')).toBeInTheDocument()
  })

  test('잠긴 페이지의 연결이 끊기면 칩이 live 가 아니라 실제 연결 상태를 보인다', async () => {
    const provider = syncCollab(1, 'readonly')
    open({ path: '/wiki/spaces/1/pages/1', tree: () => HEADER_TREE, detail: lockedDetail() })
    await screen.findByTestId('wiki-edit-lock-banner')
    await waitFor(() => expect(syncChip()).toHaveAttribute('data-status', 'live'))
    act(() => provider.emit('disconnect', { event: { code: 1006, reason: '' } }))
    await waitFor(() => expect(syncChip()).toHaveAttribute('data-status', 'reconnecting'))
    expect(screen.getByTestId('wiki-edit-lock-banner')).toBeInTheDocument()
  })

  test('잠긴 빈 페이지에는 AI 초안 안내가 없다', async () => {
    syncCollab(1, 'readonly')
    open({ path: '/wiki/spaces/1/pages/1', tree: () => HEADER_TREE, detail: lockedDetail() })
    await screen.findByTestId('wiki-edit-lock-banner')
    await waitFor(() => expect(syncChip()).toHaveAttribute('data-status', 'live'))
    expect(screen.queryByTestId('wiki-ai-empty-cta')).not.toBeInTheDocument()
  })

  test('unlock returns to editable', async () => {
    syncCollab(1, 'readonly')
    const puts: unknown[] = []
    let locked = true
    const { user } = open({
      path: '/wiki/spaces/1/pages/1',
      tree: () => HEADER_TREE,
      detail: (id) => (locked ? lockedDetail() : headerDetail())(id),
      handlers: [
        http.put('/api/v1/wiki/pages/1/edit-lock', async ({ request }) => {
          puts.push(await request.json())
          locked = false
          return HttpResponse.json(headerDetail()(1))
        }),
      ],
    })
    const banner = await screen.findByTestId('wiki-edit-lock-banner')
    await waitFor(() => expect(proseMirror()).toHaveAttribute('contenteditable', 'false'))
    await user.click(within(banner).getByRole('button', { name: '잠금 해제' }))
    await waitFor(() => expect(screen.queryByTestId('wiki-edit-lock-banner')).not.toBeInTheDocument())
    expect(puts).toEqual([{ locked: false }])
    // 해제 뒤 서버가 편집 역할을 되돌려 알리면(collab:role) 본문도 다시 편집할 수 있다.
    restoreEditorRole(1)
    await waitFor(() => expect(proseMirror()).toHaveAttribute('contenteditable', 'true'))
    expect(screen.getByRole('textbox', { name: '페이지 본문' })).toBe(proseMirror())
    expect(proseMirror()).toHaveAttribute('aria-multiline', 'true')
    expect(proseMirror()).not.toHaveAttribute('aria-readonly')
    expect(screen.getByRole('textbox', { name: '페이지 제목' })).not.toHaveAttribute('readonly')
    expect(screen.queryByTestId('wiki-page-edit-lock-badge')).not.toBeInTheDocument()
  })

  test('띠의 「잠금 해제」를 키보드로 누르면 초점이 「페이지 제목」으로 간다(WP-3554)', async () => {
    syncCollab(1, 'readonly')
    let locked = true
    const { user } = open({
      path: '/wiki/spaces/1/pages/1',
      tree: () => HEADER_TREE,
      detail: (id) => (locked ? lockedDetail() : headerDetail())(id),
      handlers: [
        http.put('/api/v1/wiki/pages/1/edit-lock', () => {
          locked = false
          return HttpResponse.json(headerDetail()(1))
        }),
      ],
    })
    const banner = await screen.findByTestId('wiki-edit-lock-banner')
    within(banner).getByRole('button', { name: '잠금 해제' }).focus()
    await user.keyboard('{Enter}')
    await waitFor(() => expect(screen.queryByTestId('wiki-edit-lock-banner')).not.toBeInTheDocument())
    const title = screen.getByRole('textbox', { name: '페이지 제목' })
    await waitFor(() => expect(title).toHaveFocus())
    // Enter 를 누르고 있어 반복 입력이 제목으로 와도 본문으로 넘어가지 않는다 — 본문이 편집 가능해야 넘어갈 수 있으므로 역할을 되돌린 뒤 본다.
    restoreEditorRole(1)
    await waitFor(() => expect(proseMirror()).toHaveAttribute('contenteditable', 'true'))
    fireEvent.keyDown(title, { key: 'Enter', repeat: true })
    expect(title).toHaveFocus()
  })

  test('해제가 실패해 띠가 돌아와도 초점은 제목에 남는다(WP-3554)', async () => {
    syncCollab(1, 'readonly')
    const hold = gate()
    const { user } = open({
      path: '/wiki/spaces/1/pages/1',
      tree: () => HEADER_TREE,
      detail: lockedDetail(),
      handlers: [
        http.put('/api/v1/wiki/pages/1/edit-lock', async () => {
          await hold.promise
          return HttpResponse.json({ status: 500, message: '실패' }, { status: 500 })
        }),
      ],
    })
    const banner = await screen.findByTestId('wiki-edit-lock-banner')
    within(banner).getByRole('button', { name: '잠금 해제' }).focus()
    await user.keyboard('{Enter}')
    await waitFor(() => expect(screen.queryByTestId('wiki-edit-lock-banner')).not.toBeInTheDocument())
    const title = screen.getByRole('textbox', { name: '페이지 제목' })
    await waitFor(() => expect(title).toHaveFocus())
    hold.release()
    expect(await screen.findByTestId('wiki-edit-lock-banner')).toBeInTheDocument()
    expect(title).toHaveFocus()
  })

  test('VIEWER 는 잠금 띠를 보지만 해제 단추와 스위치는 없다', async () => {
    syncCollab(1, 'readonly')
    const { user } = open({
      path: '/wiki/spaces/1/pages/1',
      spaces: () => [wikiSpace({ id: 1, name: '팀 노트', ownerId: 9, role: 'VIEWER' })],
      tree: () => HEADER_TREE,
      detail: lockedDetail(),
    })
    const banner = await screen.findByTestId('wiki-edit-lock-banner')
    expect(within(banner).queryByRole('button', { name: '잠금 해제' })).not.toBeInTheDocument()
    await waitFor(() => expect(proseMirror()).toHaveAttribute('contenteditable', 'false'))
    expect(screen.getByRole('document', { name: '페이지 본문' })).toBe(proseMirror())
    await openPageMenu(user)
    expect(screen.queryByTestId('wiki-menu-edit-lock')).not.toBeInTheDocument()
  })

  test('잠금 기록 행은 버전 기록에서 글자로만 보이고 눌러도 미리보기가 열리지 않으며 복원 단추가 없다', async () => {
    const iso = '2026-12-21T01:00:00Z'
    const list: WikiRevisionList = {
      current: { version: 3, editedAt: iso, editors: [] },
      items: [
        { version: 3, title: '제품 문서', editedAt: iso, createdAt: '2026-12-21T01:02:00Z', reason: 'EDIT_LOCK', editors: [{ id: 7, name: '김잠금' }], aiActor: null, restorable: false },
        { version: 3, title: '제품 문서', editedAt: iso, createdAt: '2026-12-21T01:00:00Z', reason: 'SESSION', editors: [{ id: 2, name: '김철수' }], aiActor: null, restorable: true },
      ],
    }
    const { user, location } = open({
      path: '/wiki/spaces/1/pages/1?history=1',
      tree: () => HEADER_TREE,
      detail: lockedDetail(),
      handlers: [
        http.get('/api/v1/wiki/pages/1/revisions', () => HttpResponse.json(list)),
        http.get('/api/v1/wiki/pages/1/revisions/3', () => HttpResponse.json({ ...list.items[1], body: '3판 본문' })),
      ],
    })
    const row = await screen.findByTestId(/^wiki-revision-lock-EDIT_LOCK-3-/)
    expect(row).toHaveTextContent('김잠금 님이 수정 잠금을 켬')
    await user.click(row)
    expect(location()).not.toMatch(/rev=/)
    expect(screen.queryByTestId('wiki-revision-bar')).not.toBeInTheDocument()
    // 같은 version(3)의 실제 판은 고를 수 있다 — 복원은 잠겨 있어 단추가 없다.
    await user.click(await screen.findByTestId('wiki-revision-item-3'))
    expect(location()).toMatch(/[?&]rev=3/)
    expect(await screen.findByTestId('wiki-revision-bar')).toBeInTheDocument()
    expect(screen.queryByTestId('wiki-revision-restore')).not.toBeInTheDocument()
  })
})


// ── 「최근」 기록(WP-1764) ─────────────────────────────────────────────────────────

describe('노트를 열면 「최근」에 기록한다', () => {
  test('opensOncePerPageId — 같은 id 는 재조회돼도 1번, id 가 바뀌면 1번 더', async () => {
    const opens: number[] = []
    let gets = 0
    const { user, queryClient } = open({
      path: '/wiki/spaces/1/pages/10',
      tree: () => [wikiPageSummary({ id: 10, title: '열 노트' }), wikiPageSummary({ id: 11, title: '다른 노트' })],
      detail: (id) => wikiPageDetail({ id, spaceId: 1, title: id === 10 ? '열 노트' : '다른 노트' }),
      handlers: [
        http.post('/api/v1/wiki/pages/:id/open', ({ params }) => {
          opens.push(Number(params.id))
          return new HttpResponse(null, { status: 204 })
        }),
        http.get('/api/v1/wiki/pages/10', () => {
          gets += 1
          return HttpResponse.json(wikiPageDetail({ id: 10, spaceId: 1, title: '열 노트' }))
        }),
      ],
    })
    await screen.findByTestId('wiki-page-header')
    await waitFor(() => expect(opens).toEqual([10]))
    // 같은 노트를 다시 받아도(재조회) 다시 기록하지 않는다.
    await act(async () => {
      await queryClient.invalidateQueries({ queryKey: ['wiki', 'page', 10] })
    })
    await waitFor(() => expect(gets).toBeGreaterThanOrEqual(2))
    expect(opens).toEqual([10])
    // 다른 노트로 가면 한 번 더.
    await user.click(await screen.findByText('다른 노트'))
    await waitFor(() => expect(opens).toEqual([10, 11]))
  })

  test('재조회가 실패했다가 회복돼도(id → undefined → id) 다시 기록하지 않는다', async () => {
    const opens: number[] = []
    let fail = false
    let gets = 0
    const { queryClient } = open({
      path: '/wiki/spaces/1/pages/10',
      tree: () => [wikiPageSummary({ id: 10, title: '열 노트' })],
      detail: (id) => wikiPageDetail({ id, spaceId: 1, title: '열 노트' }),
      handlers: [
        http.post('/api/v1/wiki/pages/:id/open', ({ params }) => {
          opens.push(Number(params.id))
          return new HttpResponse(null, { status: 204 })
        }),
        http.get('/api/v1/wiki/pages/10', () => {
          gets += 1
          return fail
            ? HttpResponse.json({ message: 'x' }, { status: 500 })
            : HttpResponse.json(wikiPageDetail({ id: 10, spaceId: 1, title: '열 노트' }))
        }),
      ],
    })
    await screen.findByTestId('wiki-page-header')
    await waitFor(() => expect(opens).toEqual([10]))
    // 재조회 실패 → 회복. 실패 중 loadedPageId 가 undefined 로 떨어졌다가 같은 id 로 돌아온다.
    fail = true
    const before = gets
    await act(async () => {
      await queryClient.invalidateQueries({ queryKey: ['wiki', 'page', 10] })
    })
    await waitFor(() => expect(gets).toBeGreaterThan(before))
    fail = false
    const mid = gets
    await act(async () => {
      await queryClient.invalidateQueries({ queryKey: ['wiki', 'page', 10] })
    })
    await waitFor(() => expect(gets).toBeGreaterThan(mid))
    await new Promise((r) => setTimeout(r, 100))
    expect(opens).toEqual([10])
  })

  test('열기 기록이 실패해도 노트는 그대로 보인다', async () => {
    open({
      path: '/wiki/spaces/1/pages/10',
      detail: (id) => wikiPageDetail({ id, spaceId: 1, title: '열 노트' }),
      handlers: [http.post('/api/v1/wiki/pages/:id/open', () => HttpResponse.json({ message: 'x' }, { status: 500 }))],
    })
    expect(await screen.findByTestId('wiki-page-header')).toBeInTheDocument()
  })

  test('못 읽는 노트(404)는 기록하지 않는다', async () => {
    const opens: number[] = []
    open({
      path: '/wiki/spaces/1/pages/10',
      handlers: [
        http.post('/api/v1/wiki/pages/:id/open', ({ params }) => {
          opens.push(Number(params.id))
          return new HttpResponse(null, { status: 204 })
        }),
        http.get('/api/v1/wiki/pages/10/entry', () => HttpResponse.json({ message: 'x' }, { status: 404 })),
      ],
    })
    await new Promise((r) => setTimeout(r, 300))
    expect(opens).toEqual([])
  })
})
