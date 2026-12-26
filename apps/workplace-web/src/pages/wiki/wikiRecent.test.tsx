// 노트 「최근」(WP-1764) — 화면 컴포넌트 테스트(renderScreen + MSW). driveRecent.test.tsx 를 본뜸.
// 날짜 묶음·공간 경로·마지막 활동 문구, 빈·오류(다시 시도)·다음 쪽 상태, 제목 링크 주소, ⋯ 링크 복사를 본다.
import { act, screen, waitFor, within } from '@testing-library/react'
import { delay, http, HttpResponse } from 'msw'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'

import { controlIntersection } from '@/test/kits/layout'
import { wikiSpace, wikiSpacesHandler } from '@/test/kits/wiki/wikiSpaces'
import { clickRetryAndExpectErrorKept, gate } from '@/test/loadErrorRetry'
import { renderScreen } from '@/test/renderScreen'
import type { WikiRecentItem, WikiRecentPage } from '@/types/wiki'

import { WikiRecentView } from './WikiRecentView'

// 지금 시각을 KST 낮 15시로 고정한다(자정 직후에 돌아도 「오늘」 묶음이 깨지지 않게 — driveRecent.test 와 같은 이유). Date 만 가짜.
beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(new Date(2026, 5, 10, 15, 0, 0))
})
afterEach(() => {
  vi.useRealTimers()
})

const ago = (ms: number) => new Date(Date.now() - ms).toISOString()

function item(id: number, patch: Partial<WikiRecentItem> = {}): WikiRecentItem {
  return {
    pageId: id, title: `노트${id}`, spaceId: 7, spaceName: '제품팀', ancestorTitles: ['회의록'],
    lastAction: 'OPEN', lastAt: ago(5_000), url: `http://localhost/wiki/spaces/7/pages/${id}`, ...patch,
  }
}

const recentHandler = (page: WikiRecentPage) => http.get('/api/v1/wiki/recent', () => HttpResponse.json(page))

describe('노트 최근 화면', () => {
  test('groupsTodayAndShowsSpacePath — 오늘 묶음에 두 줄, 「제품팀 › 회의록」과 마지막 활동', async () => {
    renderScreen(<WikiRecentView />, {
      path: '/wiki/recent',
      handlers: [recentHandler({ items: [item(1, { lastAction: 'EDIT' }), item(2, { lastAt: ago(3_600_000) })], nextCursor: null })],
    })
    expect(await screen.findByTestId('wiki-recent-group-today')).toHaveTextContent('오늘')
    const path = screen.getByTestId('wiki-recent-path-1')
    expect(path).toHaveTextContent('제품팀 › 회의록')
    // WP-2699: 넓은 폭 경로 줄 — 공간 구간은 span.@min-[44rem]:hidden 에 숨고 상위(회의록)가 그 뒤에 형제로 남아
    // 오른쪽 「공간」 칸과 겹치지 않는다.
    expect(path).not.toHaveClass('@min-[44rem]:hidden')
    const spaceSpan = path.firstElementChild
    expect(spaceSpan).toHaveClass('@min-[44rem]:hidden')
    expect(spaceSpan).toHaveTextContent('제품팀')
    expect(spaceSpan?.nextSibling?.textContent).toBe('회의록')
    expect(screen.getByTestId('wiki-recent-activity-1')).toHaveTextContent('방금 내가 고침')
    expect(screen.getByTestId('wiki-recent-activity-2')).toHaveTextContent('1시간 전 내가 열었음')
  })

  test('루트 직속 노트는 경로에 공간 이름만 나온다', async () => {
    renderScreen(<WikiRecentView />, { path: '/wiki/recent', handlers: [recentHandler({ items: [item(1, { ancestorTitles: [] })], nextCursor: null })] })
    const path = await screen.findByTestId('wiki-recent-path-1')
    expect(path).toHaveTextContent(/^제품팀$/)
    // WP-2699: 조상이 없어 좁은 폭·넓은 폭 표시가 같으니 경로 줄 자체를 넓은 폭에서 감춘다.
    expect(path).toHaveClass('@min-[44rem]:hidden')
  })

  test('목록 폭 기준으로 접는다 (WP-3654)', async () => {
    // 옆 패널(도움말·AI)이 열리면 창은 넓어도 목록이 좁아진다 — 창 폭(sm:)이 아니라 목록 폭으로 열을 정해야 제목 칸이 남는다.
    renderScreen(<WikiRecentView />, { path: '/wiki/recent', handlers: [recentHandler({ items: [item(1), item(2, { title: '' })], nextCursor: null })] })
    const list = await screen.findByTestId('wiki-recent-list')
    expect(list).toHaveClass('@container')
    const columns = '@min-[44rem]:grid-cols-[minmax(0,1fr)_9rem_12rem_2rem_2rem]'
    expect(within(list).getByRole('columnheader', { name: '제목' }).parentElement).toHaveClass(columns)
    expect(within(list).getByTestId('wiki-recent-row-1')).toHaveClass(columns)
    expect(list.outerHTML).not.toMatch(/(^|[\s"])sm:/)
  })

  test('잘린 글은 title 로 읽는다 (WP-3654)', async () => {
    renderScreen(<WikiRecentView />, { path: '/wiki/recent', handlers: [recentHandler({ items: [item(1), item(2, { title: '' })], nextCursor: null })] })
    const link = await screen.findByRole('link', { name: '노트1' })
    expect(link).toHaveAttribute('title', '노트1')
    // 제목이 빈 페이지는 보이는 글(「제목 없음」)과 title 이 같다.
    expect(screen.getByRole('link', { name: '제목 없음' })).toHaveAttribute('title', '제목 없음')
    // 경로 줄은 넓은 폭에서 공간 구간이 숨어도 「공간 › 상위」 전체를 담는다.
    expect(screen.getByTestId('wiki-recent-path-1')).toHaveAttribute('title', '제품팀 › 회의록')
    const folded = screen.getByTestId('wiki-recent-activity-mobile-1')
    expect(folded).toHaveAttribute('title', '방금 내가 열었음')
    // 상위가 없는 행은 넓은 폭에서 경로 줄도 숨으니, 잘린 공간 이름은 공간 칸에서 읽는다.
    expect(screen.getAllByTitle('제품팀', { exact: true })[0]).toHaveAttribute('role', 'cell')
  })

  test('emptyState — 「최근 노트 없음」과 설명, 다음 행동 단추', async () => {
    renderScreen(<WikiRecentView />, {
      path: '/wiki/recent',
      handlers: [recentHandler({ items: [], nextCursor: null }), wikiSpacesHandler([wikiSpace(2, 'PERSONAL', 'OWNER')])],
    })
    const empty = await screen.findByTestId('wiki-recent-empty')
    expect(empty).toHaveTextContent('최근 노트 없음')
    // WP-3097: 무엇이 모이는지 설명하고 다음 행동 단추를 둔다.
    expect(within(empty).getByText('노트를 열거나 고치면 여기에 모입니다.')).toBeInTheDocument()
    expect(await within(empty).findByRole('button', { name: '새 페이지 만들기' })).toBeInTheDocument()
    // WP-1924: 드라이브 「최근」과 같은 빈 상태 규격(제목 14px 500, 600 아님).
    const title = within(empty).getByText('최근 노트 없음')
    expect(title).toHaveClass('text-sm', 'font-medium')
    expect(title).not.toHaveClass('font-semibold')
  })

  test('emptyCreatesInPersonalSpace — 「새 페이지 만들기」가 개인 공간에 빈 페이지를 만들고 연다', async () => {
    let body: unknown = null
    const { user, location } = renderScreen(<WikiRecentView />, {
      path: '/wiki/recent',
      handlers: [
        recentHandler({ items: [], nextCursor: null }),
        wikiSpacesHandler([wikiSpace(4, 'TEAM', 'OWNER'), wikiSpace(2, 'PERSONAL', 'OWNER')]),
        http.post('/api/v1/wiki/spaces/2/pages', async ({ request }) => {
          body = await request.json()
          return HttpResponse.json({ id: 99, title: '', version: 1 })
        }),
      ],
    })
    await user.click(await screen.findByTestId('wiki-recent-empty-create'))
    await waitFor(() => expect(location()).toBe('/wiki/spaces/2/pages/99'))
    expect(body).toEqual({ parentId: null, title: '' })
  })

  test('emptyGoesToNotesWhenNoEditableSpace — 편집할 공간이 없으면 「노트로 가기」', async () => {
    // 응답 전에도 「노트로 가기」라 「만들기 없음」은 화면에서 시간 기대 없이 가릴 수 없다 — 고르기 규칙은 wikiEmptyNextAction.test 가 지키고,
    // 여기서는 그 단추가 노트 홈으로 가는지를 본다.
    const { user, location } = renderScreen(<WikiRecentView />, {
      path: '/wiki/recent',
      handlers: [recentHandler({ items: [], nextCursor: null }), wikiSpacesHandler([wikiSpace(4, 'TEAM', 'VIEWER')])],
    })
    await user.click(await screen.findByTestId('wiki-recent-empty-go-notes'))
    await waitFor(() => expect(location()).toBe('/wiki'))
  })

  test('emptyGoesToNotesWhenSpacesFail — 공간 목록을 못 받으면 만들기 대신 「노트로 가기」', async () => {
    renderScreen(<WikiRecentView />, {
      path: '/wiki/recent',
      handlers: [recentHandler({ items: [], nextCursor: null }), http.get('/api/v1/wiki/spaces', () => HttpResponse.json({ message: 'x' }, { status: 500 }))],
    })
    expect(await screen.findByTestId('wiki-recent-empty-go-notes')).toHaveTextContent('노트로 가기')
    expect(screen.queryByTestId('wiki-recent-empty-create')).toBeNull()
  })

  test('emptyShowsGoNotesWhileSpacesLoading — 공간 목록을 받는 동안에는 「노트로 가기」, 받으면 「새 페이지 만들기」', async () => {
    const { promise, release } = gate()
    renderScreen(<WikiRecentView />, {
      path: '/wiki/recent',
      handlers: [
        recentHandler({ items: [], nextCursor: null }),
        http.get('/api/v1/wiki/spaces', async () => { await promise; return HttpResponse.json([wikiSpace(2, 'PERSONAL', 'OWNER')]) }),
      ],
    })
    expect(await screen.findByTestId('wiki-recent-empty-go-notes')).toBeInTheDocument()
    await act(async () => { release() })
    expect(await screen.findByTestId('wiki-recent-empty-create')).toBeInTheDocument()
  })

  test('emptyDoubleClickCreatesOnce — 같은 틱에 두 번 눌러도 페이지는 한 번만 만든다', async () => {
    let posts = 0
    renderScreen(<WikiRecentView />, {
      path: '/wiki/recent',
      handlers: [
        recentHandler({ items: [], nextCursor: null }),
        wikiSpacesHandler([wikiSpace(2, 'PERSONAL', 'OWNER')]),
        http.post('/api/v1/wiki/spaces/2/pages', async () => {
          posts += 1
          await delay(50)
          return HttpResponse.json({ id: 99, title: '', version: 1 })
        }),
      ],
    })
    const button = await screen.findByTestId('wiki-recent-empty-create')
    // 한 act 안에서 두 번 — disabled 가 다시 그려지기 전의 같은 틱 중복 클릭을 흉내 낸다.
    act(() => {
      button.dispatchEvent(new MouseEvent('click', { bubbles: true }))
      button.dispatchEvent(new MouseEvent('click', { bubbles: true }))
    })
    await waitFor(() => expect(posts).toBe(1))
    await delay(100)
    expect(posts).toBe(1)
  })

  test('errorStateRetries — 실패 안내의 다시 시도로 재요청한다', async () => {
    let calls = 0
    const { user } = renderScreen(<WikiRecentView />, {
      path: '/wiki/recent',
      handlers: [
        http.get('/api/v1/wiki/recent', () => {
          calls += 1
          return calls === 1 ? HttpResponse.json({ message: 'x' }, { status: 500 }) : HttpResponse.json({ items: [item(1)], nextCursor: null })
        }),
      ],
    })
    const error = await screen.findByTestId('wiki-recent-error')
    await user.click(within(error).getByRole('button', { name: /다시 시도/ }))
    expect(await screen.findByTestId('wiki-recent-row-1')).toBeInTheDocument()
    expect(calls).toBe(2)
  })

  // WP-3138: 머리 meta 「내가 열거나 고친 페이지」는 형제 화면과 같은 모양(좁은 폭 숨김)이고, 목록이 있을 때·빈 상태일 때 모두 보인다.
  test('headerMeta — 목록이 있을 때 머리에 「내가 열거나 고친 페이지」(좁은 폭 숨김)', async () => {
    renderScreen(<WikiRecentView />, { path: '/wiki/recent', handlers: [recentHandler({ items: [item(1)], nextCursor: null })] })
    await screen.findByTestId('wiki-recent-row-1')
    expect(screen.getByText('내가 열거나 고친 페이지')).toHaveClass('hidden', 'text-xs', 'text-muted-foreground', 'sm:inline')
  })

  test('headerMeta — 빈 상태에서도 머리에 「내가 열거나 고친 페이지」(좁은 폭 숨김)', async () => {
    renderScreen(<WikiRecentView />, { path: '/wiki/recent', handlers: [recentHandler({ items: [], nextCursor: null }), wikiSpacesHandler([wikiSpace(2, 'PERSONAL', 'OWNER')])] })
    await screen.findByTestId('wiki-recent-empty')
    expect(screen.getByText('내가 열거나 고친 페이지')).toHaveClass('hidden', 'text-xs', 'text-muted-foreground', 'sm:inline')
  })

  test('titleLinksToPage — 제목 링크는 노트 화면 주소', async () => {
    renderScreen(<WikiRecentView />, { path: '/wiki/recent', handlers: [recentHandler({ items: [item(5, { spaceId: 3 })], nextCursor: null })] })
    const row = await screen.findByTestId('wiki-recent-row-5')
    expect(within(row).getByRole('link', { name: '노트5' })).toHaveAttribute('href', '/wiki/spaces/3/pages/5')
  })

  test('copyLinkCopiesUrl — ⋯ 「링크 복사」가 응답 url 을 클립보드에 넣는다', async () => {
    const { user } = renderScreen(<WikiRecentView />, {
      path: '/wiki/recent',
      handlers: [recentHandler({ items: [item(5, { url: 'https://app.example/wiki/spaces/7/pages/5' })], nextCursor: null })],
    })
    await user.click(await screen.findByTestId('wiki-recent-menu-5'))
    await user.click(await screen.findByTestId('wiki-recent-action-copy-link'))
    expect(await navigator.clipboard.readText()).toBe('https://app.example/wiki/spaces/7/pages/5')
  })

  test('openInNewTab — ⋯ 「새 탭에서 열기」가 앱 안 노트 주소를 새 탭으로 연다', async () => {
    const openSpy = vi.spyOn(window, 'open').mockImplementation(() => null)
    const { user } = renderScreen(<WikiRecentView />, {
      path: '/wiki/recent',
      handlers: [recentHandler({ items: [item(5, { spaceId: 3 })], nextCursor: null })],
    })
    await user.click(await screen.findByTestId('wiki-recent-menu-5'))
    await user.click(await screen.findByTestId('wiki-recent-action-open-tab'))
    expect(openSpy).toHaveBeenCalledWith('/wiki/spaces/3/pages/5', '_blank', 'noopener,noreferrer')
    openSpy.mockRestore()
  })

  test('nextCursor 가 있으면 줄이 비어 있어도 센티널이 보일 때 다음 쪽을 받는다', async () => {
    const io = controlIntersection()
    const cursors: (string | null)[] = []
    renderScreen(<WikiRecentView />, {
      path: '/wiki/recent',
      handlers: [
        http.get('/api/v1/wiki/recent', ({ request }) => {
          const cursor = new URL(request.url).searchParams.get('cursor')
          cursors.push(cursor)
          return HttpResponse.json(cursor ? { items: [item(2)], nextCursor: null } : { items: [item(1)], nextCursor: 'c1' })
        }),
      ],
    })
    await screen.findByTestId('wiki-recent-row-1')
    await io.setUntil(() => expect(screen.getByTestId('wiki-recent-row-2')).toBeInTheDocument())
    expect(cursors).toEqual([null, 'c1'])
  })
})

// WP-1788: 실패 뒤 다시 시도하면 TanStack Query 가 status 를 pending 으로 되돌린다 — 그 동안에도 오류 안내·초점이 남아야 한다.
describe('노트 최근 화면 — 실패 뒤 다시 시도하는 동안 안내와 초점이 남는다(WP-1788)', () => {
  test('WP-1788 다시 시도 성공 — 응답 전에도 안내·초점 유지, 응답 뒤 목록', async () => {
    let calls = 0
    const { promise, release } = gate()
    const { user } = renderScreen(<WikiRecentView />, {
      path: '/wiki/recent',
      handlers: [
        http.get('/api/v1/wiki/recent', async () => {
          calls += 1
          if (calls === 1) return HttpResponse.json({ message: 'x' }, { status: 500 })
          await promise
          return HttpResponse.json({ items: [item(1)], nextCursor: null })
        }),
      ],
    })
    await clickRetryAndExpectErrorKept(user, 'wiki-recent-error', () => calls)
    await act(async () => { release() })
    expect(await screen.findByTestId('wiki-recent-row-1')).toBeInTheDocument()
    expect(screen.queryByTestId('wiki-recent-error')).toBeNull()
  })

  test('WP-1788 다시 시도도 실패 — 안내가 사라졌다 다시 그려지지 않고 남는다', async () => {
    let calls = 0
    const { promise, release } = gate()
    const { user } = renderScreen(<WikiRecentView />, {
      path: '/wiki/recent',
      handlers: [
        http.get('/api/v1/wiki/recent', async () => {
          calls += 1
          if (calls > 1) await promise
          return HttpResponse.json({ message: 'x' }, { status: 500 })
        }),
      ],
    })
    const retry = await clickRetryAndExpectErrorKept(user, 'wiki-recent-error', () => calls)
    await act(async () => { release() })
    await waitFor(() => expect(retry).not.toHaveAttribute('aria-busy'))
    expect(screen.getByTestId('wiki-recent-error')).toBeInTheDocument()
    expect(screen.queryByText('불러오는 중…')).toBeNull()
    // 안내가 새로 그려지지 않고 같은 노드·초점이 남는다.
    expect(retry.isConnected).toBe(true)
    expect(document.activeElement).toBe(retry)
  })

  test('WP-1788 첫 진입 로딩 — 실패 전 첫 조회 중에는 「불러오는 중…」', async () => {
    const { promise, release } = gate()
    renderScreen(<WikiRecentView />, {
      path: '/wiki/recent',
      handlers: [
        http.get('/api/v1/wiki/recent', async () => { await promise; return HttpResponse.json({ items: [], nextCursor: null }) }),
        wikiSpacesHandler([wikiSpace(2, 'PERSONAL', 'OWNER')]), // 비면 빈 상태가 공간 목록을 받는다(WP-3097).
      ],
    })
    expect(await screen.findByText('불러오는 중…')).toBeInTheDocument()
    await act(async () => { release() })
    expect(await screen.findByTestId('wiki-recent-empty')).toBeInTheDocument()
  })
})
