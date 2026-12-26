// 노트 「즐겨찾기」(WP-1765) — 화면 컴포넌트 테스트(renderScreen + MSW). wikiRecent.test.tsx 를 본뜸.
// 즐겨찾기한 순서·공간 경로·제목 링크, 빈·오류(다시 시도) 상태, 별을 눌러 뺀 뒤 재조회로 줄이 사라지는 흐름을 본다.
// 별 토글 뒤 id 다시 받기(받는 중·실패 상태에서도 다른 행이 안 사라짐), 연타 시 한 번만 다시 받기,
// 받아 둔 행이 비거나 첫 쪽이 비어도 다음 쪽이 남으면 빈 상태가 아니고 다음 쪽 행이 이어 보이는 경우를 본다.
import type { QueryClient } from '@tanstack/react-query'
import { act, screen, waitFor, within } from '@testing-library/react'
import { delay, http, HttpResponse, type RequestHandler } from 'msw'
import { afterEach, describe, expect, onTestFinished, test } from 'vitest'

import { wikiKeys } from '@/hooks/queries/wikiKeys'
import { expectHeldEnterIgnored } from '@/test/dialogSubmit'
import { controlIntersection } from '@/test/kits/layout'
import { wikiSpace, wikiSpacesHandler } from '@/test/kits/wiki/wikiSpaces'
import { clickRetryAndExpectErrorKept, gate } from '@/test/loadErrorRetry'
import { nextFrames } from '@/test/nextFrames'
import { renderScreen } from '@/test/renderScreen'
import type { WikiStarredItem } from '@/types/wiki'

import { WikiStarredView } from './WikiStarredView'

function item(id: number, patch: Partial<WikiStarredItem> = {}): WikiStarredItem {
  return {
    pageId: id, title: `노트${id}`, spaceId: 7, spaceName: '제품팀', ancestorTitles: ['회의록'],
    starredAt: new Date(Date.now() - 5_000).toISOString(), url: `http://localhost/wiki/spaces/7/pages/${id}`, ...patch,
  }
}

const starredHandler = (items: WikiStarredItem[]) =>
  http.get('/api/v1/wiki/starred', () => HttpResponse.json({ items, nextCursor: null }))

// 목록은 id 집합으로 거르므로 집합 응답도 목록과 맞춰 준다.
const idsHandler = (ids: number[]) => http.get('/api/v1/wiki/starred/ids', () => HttpResponse.json({ pageIds: ids }))

/**
 * 행이 한순간이라도 사라지는지 지켜본다 — DOM 이 바뀔 때마다 확인하는 감시자. 반환 함수가 사라진 적 있으면 true.
 * waitFor 폴링은 중간 상태를 놓칠 수 있어, 「한순간도 안 사라진다」 단언은 이 감시자로 한다.
 */
const observers: MutationObserver[] = []
// 단언이 중간에 실패해도 감시자가 남지 않게 매 테스트 뒤 모두 끊는다.
afterEach(() => {
  observers.splice(0).forEach((o) => o.disconnect())
})

function watchRowGone(testId: string) {
  let gone = false
  const check = () => {
    if (!screen.queryByTestId(testId)) gone = true
  }
  const observer = new MutationObserver(check)
  observer.observe(document.body, { childList: true, subtree: true })
  observers.push(observer)
  return () => {
    observer.disconnect()
    return gone
  }
}

/** 진행 중인 뮤테이션과 요청이 모두 끝날 때까지 기다린다 — 토글 뒤 다시 받기까지 마친 상태를 본다. */
const settle = (queryClient: QueryClient) =>
  waitFor(() => {
    expect(queryClient.isMutating()).toBe(0)
    expect(queryClient.isFetching()).toBe(0)
  })

/**
 * 「토글이 서버에 닿기 전까지 id 받기는 계속 500」 핸들러 세트 — 마운트 재시도가 결과를 가리지 않게 한다.
 * 닿은 뒤(PUT 응답 직전)엔 pageIds 를 준다. counts 로 id 받기·PUT 호출 수를 센다.
 */
function idsFailUntilToggle({
  putStatus = 204,
  putDelay = 0,
  putGate,
  pageIds = [1, 2],
}: { putStatus?: number; putDelay?: number; putGate?: Promise<void>; pageIds?: number[] } = {}) {
  const counts = { ids: 0, puts: 0 }
  let toggled = false
  const handlers = [
    http.get('/api/v1/wiki/starred/ids', () => {
      counts.ids += 1
      return toggled ? HttpResponse.json({ pageIds }) : HttpResponse.json({ message: 'x' }, { status: 500 })
    }),
    http.put('/api/v1/wiki/pages/:id/star', async () => {
      counts.puts += 1
      if (putDelay) await delay(putDelay)
      // putGate 가 있으면 풀릴 때까지 PUT 을 붙든다 — 고정 지연과 달리 부하와 무관하게 「첫 PUT 이 끝나기 전」 구간을 보장한다.
      if (putGate) await putGate
      toggled = true
      return putStatus === 204 ? new HttpResponse(null, { status: 204 }) : HttpResponse.json({ message: 'x' }, { status: putStatus })
    }),
  ]
  return { handlers, counts }
}

/**
 * 넣기·빼기를 기억하는 서버 — 목록·id 응답이 상태를 따라가고 calls 에 호출 순서를 남긴다(되돌리기 확인용, WP-3139).
 */
function statefulStarServer(ids: number[]) {
  const starred = new Set(ids)
  const calls: string[] = []
  const handlers = [
    http.get('/api/v1/wiki/starred', () => HttpResponse.json({ items: ids.filter((id) => starred.has(id)).map((id) => item(id)), nextCursor: null })),
    http.get('/api/v1/wiki/starred/ids', () => HttpResponse.json({ pageIds: [...starred] })),
    http.put('/api/v1/wiki/pages/:id/star', ({ params }) => {
      calls.push(`PUT ${params.id}`)
      starred.add(Number(params.id))
      return new HttpResponse(null, { status: 204 })
    }),
    http.delete('/api/v1/wiki/pages/:id/star', ({ params }) => {
      calls.push(`DELETE ${params.id}`)
      starred.delete(Number(params.id))
      return new HttpResponse(null, { status: 204 })
    }),
    wikiSpacesHandler([wikiSpace(2, 'PERSONAL', 'OWNER')]), // 비면 빈 상태가 공간 목록을 받는다(WP-3097).
  ]
  return { handlers, calls }
}

/** 그 행의 채워진 별을 눌러 빼고, 행이 사라질 때까지 기다린다. */
async function unstarRow(user: ReturnType<typeof renderScreen>['user'], id: number) {
  const row = await screen.findByTestId(`wiki-starred-row-${id}`)
  await user.click(await within(row).findByRole('button', { name: '즐겨찾기', pressed: true }))
  await waitFor(() => expect(screen.queryByTestId(`wiki-starred-row-${id}`)).not.toBeInTheDocument())
}

describe('노트 즐겨찾기 화면', () => {
  test('listsStarredNewestFirst — 응답 순서대로 제목·경로, 제목 링크는 페이지 주소', async () => {
    renderScreen(<WikiStarredView />, {
      path: '/wiki/starred',
      handlers: [starredHandler([item(2, { spaceId: 3, ancestorTitles: [] }), item(1)]), idsHandler([2, 1])],
    })
    const list = await screen.findByTestId('wiki-starred-list')
    const rows = within(list).getAllByTestId(/^wiki-starred-row-/)
    expect(rows.map((r) => r.dataset.testid)).toEqual(['wiki-starred-row-2', 'wiki-starred-row-1'])
    const path1 = screen.getByTestId('wiki-starred-path-1')
    const path2 = screen.getByTestId('wiki-starred-path-2')
    expect(path1).toHaveTextContent('제품팀 › 회의록')
    expect(path2).toHaveTextContent('제품팀')
    // WP-2699: 넓은 폭 경로 줄 — 공간 구간은 span.@min-[44rem]:hidden 에 숨고 상위(회의록)가 그 뒤에 형제로 남아
    // 오른쪽 「공간」 칸과 겹치지 않는다. 조상 없는 행(2)은 줄 자체가 넓은 폭에서 감춰진다.
    expect(path1).not.toHaveClass('@min-[44rem]:hidden')
    const spaceSpan = path1.firstElementChild
    expect(spaceSpan).toHaveClass('@min-[44rem]:hidden')
    expect(spaceSpan).toHaveTextContent('제품팀')
    expect(spaceSpan?.nextSibling?.textContent).toBe('회의록')
    expect(path2).toHaveClass('@min-[44rem]:hidden')
    expect(within(rows[0]).getByRole('link', { name: '노트2' })).toHaveAttribute('href', '/wiki/spaces/3/pages/2')
  })

  test('목록 폭 기준으로 접는다 (WP-3654)', async () => {
    // 옆 패널(도움말·AI)이 열리면 창은 넓어도 목록이 좁아진다 — 창 폭(sm:)이 아니라 목록 폭으로 열을 정해야 제목 칸이 남는다.
    renderScreen(<WikiStarredView />, { path: '/wiki/starred', handlers: [starredHandler([item(1), item(2, { title: '' })]), idsHandler([1, 2])] })
    const list = await screen.findByTestId('wiki-starred-list')
    expect(list).toHaveClass('@container')
    const columns = '@min-[44rem]:grid-cols-[minmax(0,1fr)_9rem_12rem_2rem_2rem]'
    expect(within(list).getByRole('columnheader', { name: '제목' }).parentElement).toHaveClass(columns)
    expect(within(list).getByTestId('wiki-starred-row-1')).toHaveClass(columns)
    expect(list.outerHTML).not.toMatch(/(^|[\s"])sm:/)
  })

  test('잘린 글은 title 로 읽는다 (WP-3654)', async () => {
    renderScreen(<WikiStarredView />, { path: '/wiki/starred', handlers: [starredHandler([item(1), item(2, { title: '' })]), idsHandler([1, 2])] })
    const link = await screen.findByRole('link', { name: '노트1' })
    expect(link).toHaveAttribute('title', '노트1')
    // 제목이 빈 페이지는 보이는 글(「제목 없음」)과 title 이 같다.
    expect(screen.getByRole('link', { name: '제목 없음' })).toHaveAttribute('title', '제목 없음')
    // 경로 줄은 넓은 폭에서 공간 구간이 숨어도 「공간 › 상위」 전체를 담는다.
    expect(screen.getByTestId('wiki-starred-path-1')).toHaveAttribute('title', '제품팀 › 회의록')
    const folded = screen.getByTestId('wiki-starred-when-mobile-1')
    expect(folded).toHaveAttribute('title', folded.textContent!)
    // 상위가 없는 행은 넓은 폭에서 경로 줄도 숨으니, 잘린 공간 이름은 공간 칸에서 읽는다.
    expect(screen.getAllByTitle('제품팀', { exact: true })[0]).toHaveAttribute('role', 'cell')
  })

  test('showsEmpty — 「즐겨찾기 없음」과 다음 행동 단추', async () => {
    renderScreen(<WikiStarredView />, { path: '/wiki/starred', handlers: [starredHandler([]), wikiSpacesHandler([wikiSpace(2, 'PERSONAL', 'OWNER')])] })
    const empty = await screen.findByTestId('wiki-starred-empty')
    expect(empty).toHaveTextContent('즐겨찾기 없음')
    // WP-3097: 새 페이지 만들기 단추(편집할 공간이 없으면 「노트로 가기」).
    expect(await within(empty).findByRole('button', { name: '새 페이지 만들기' })).toBeInTheDocument()
    // WP-2459: 빈 상태 안내 문구와 헤더 meta.
    expect(within(empty).getByText('페이지 제목 줄·최근 목록의 별이나 페이지 메뉴의 「즐겨찾기」를 누르면 여기에 모입니다.')).toBeInTheDocument()
    expect(screen.getByText('별표한 페이지')).toBeInTheDocument()
    // WP-1924: 빈 상태 규격(제목 14px 500, 600 아님).
    const title = within(empty).getByText('즐겨찾기 없음')
    expect(title).toHaveClass('text-sm', 'font-medium')
    expect(title).not.toHaveClass('font-semibold')
  })

  test('emptyGoesToNotesWhenNoEditableSpace — 편집할 공간이 없으면 「노트로 가기」', async () => {
    const { user, location } = renderScreen(<WikiStarredView />, {
      path: '/wiki/starred',
      handlers: [starredHandler([]), wikiSpacesHandler([wikiSpace(4, 'TEAM', 'VIEWER')])],
    })
    await user.click(await screen.findByTestId('wiki-starred-empty-go-notes'))
    await waitFor(() => expect(location()).toBe('/wiki'))
  })

  test('showsErrorWithRetry — 500 이면 오류 안내, 다시 시도로 재요청', async () => {
    let calls = 0
    const { user } = renderScreen(<WikiStarredView />, {
      path: '/wiki/starred',
      handlers: [
        idsHandler([1]),
        http.get('/api/v1/wiki/starred', () => {
          calls += 1
          return calls === 1 ? HttpResponse.json({ message: 'x' }, { status: 500 }) : HttpResponse.json({ items: [item(1)], nextCursor: null })
        }),
      ],
    })
    const error = await screen.findByTestId('wiki-starred-error')
    expect(error).toHaveTextContent('즐겨찾기를 불러오지 못했습니다')
    await user.click(within(error).getByRole('button', { name: /다시 시도/ }))
    expect(await screen.findByTestId('wiki-starred-row-1')).toBeInTheDocument()
    expect(calls).toBe(2)
  })

  test('unstarRemovesRowAndShowsEmpty — 별을 누르면 DELETE, 재조회된 빈 목록에 「즐겨찾기 없음」', async () => {
    const server = [item(1)]
    const calls: string[] = []
    const { user } = renderScreen(<WikiStarredView />, {
      path: '/wiki/starred',
      handlers: [
        http.get('/api/v1/wiki/starred', () => HttpResponse.json({ items: server, nextCursor: null })),
        http.get('/api/v1/wiki/starred/ids', () => HttpResponse.json({ pageIds: server.map((s) => s.pageId) })),
        http.delete('/api/v1/wiki/pages/:id/star', ({ params }) => {
          calls.push(`DELETE ${params.id}`)
          server.length = 0
          return new HttpResponse(null, { status: 204 })
        }),
        wikiSpacesHandler([wikiSpace(2, 'PERSONAL', 'OWNER')]), // 비면 빈 상태가 공간 목록을 받는다(WP-3097).
      ],
    })
    const row = await screen.findByTestId('wiki-starred-row-1')
    await user.click(await within(row).findByRole('button', { name: '즐겨찾기', pressed: true }))
    expect(await screen.findByTestId('wiki-starred-empty')).toBeInTheDocument()
    expect(calls).toEqual(['DELETE 1'])
  })

  test('unstarRemovesRowAtOnce — 별을 누르면 목록 재조회가 끝나기 전에 행이 사라진다', async () => {
    const server = [item(1), item(2)]
    let gets = 0
    let release: () => void = () => {}
    const gate = new Promise<void>((resolve) => {
      release = resolve
    })
    const { user } = renderScreen(<WikiStarredView />, {
      path: '/wiki/starred',
      handlers: [
        http.get('/api/v1/wiki/starred', async () => {
          gets += 1
          // 첫 조회는 즉시, 이후(무효화 재조회)는 붙들어 낙관적 제거만 보이게 한다.
          if (gets > 1) await gate
          return HttpResponse.json({ items: server, nextCursor: null })
        }),
        http.get('/api/v1/wiki/starred/ids', () => HttpResponse.json({ pageIds: server.map((s) => s.pageId) })),
        http.delete('/api/v1/wiki/pages/:id/star', ({ params }) => {
          const i = server.findIndex((s) => s.pageId === Number(params.id))
          if (i >= 0) server.splice(i, 1)
          return new HttpResponse(null, { status: 204 })
        }),
      ],
    })
    const row = await screen.findByTestId('wiki-starred-row-1')
    await user.click(await within(row).findByRole('button', { name: '즐겨찾기', pressed: true }))
    await waitFor(() => expect(screen.queryByTestId('wiki-starred-row-1')).not.toBeInTheDocument())
    expect(screen.getByTestId('wiki-starred-row-2')).toBeInTheDocument()
    release()
  })

  // WP-3139: 누른 행이 목록에서 사라진 뒤에도 토스트가 뜨고 되돌릴 수 있어야 한다.
  test('unstarToastUndoes — 행이 사라진 뒤 「되돌리기」를 누르면 다시 담긴다', async () => {
    const { handlers, calls } = statefulStarServer([1, 2])
    const { user } = renderScreen(<WikiStarredView />, { path: '/wiki/starred', handlers })
    await unstarRow(user, 1)
    expect(await screen.findByText('즐겨찾기 뺌')).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: '되돌리기' }))
    expect(await screen.findByTestId('wiki-starred-row-1')).toBeInTheDocument()
    await waitFor(() => expect(calls).toEqual(['DELETE 1', 'PUT 1']))
    await waitFor(() => expect(screen.queryByText('즐겨찾기 뺌')).not.toBeInTheDocument())
  })

  test('eachToastUndoesItsOwnPage — 두 페이지를 연달아 빼면 각자 되돌린다', async () => {
    const { handlers, calls } = statefulStarServer([1, 2])
    const { user } = renderScreen(<WikiStarredView />, { path: '/wiki/starred', handlers })
    await unstarRow(user, 1)
    // 토스트의 DOM 순서에 기대지 않게, 둘째를 빼기 전에 첫 페이지의 단추를 잡아 둔다.
    const undoFirst = await screen.findByRole('button', { name: '되돌리기' })
    await unstarRow(user, 2)
    await waitFor(() => expect(screen.getAllByRole('button', { name: '되돌리기' })).toHaveLength(2))
    await user.click(undoFirst)
    expect(await screen.findByTestId('wiki-starred-row-1')).toBeInTheDocument()
    await waitFor(() => expect(calls).toEqual(['DELETE 1', 'DELETE 2', 'PUT 1']))
    expect(screen.queryByTestId('wiki-starred-row-2')).not.toBeInTheDocument()
  })

  // 별 토글 뒤 id 목록 다시 받기 — 낙관 갱신이 받는 중/실패한 캐시 위에 얹혀도 끝나면 서버 기준으로 맞춰야 한다(WP-1765 리뷰 후속).
  test('refetchesIdsAfterToggleWhileIdsLoading — id 목록을 받는 중 별을 눌러도 끝나면 다른 페이지 별이 채워진다', async () => {
    let idsCalls = 0
    // 첫 id 응답을 게이트로 붙든다. 고정 지연(300ms)은 부하로 클릭이 늦으면 id 가 먼저 도착해
    // 「받는 중」 전제가 깨지고 PUT 대신 DELETE 가 나간다(WP-1944).
    const { promise: firstIds, release } = gate()
    // 단언에 실패해도 붙든 요청이 남지 않게 테스트가 끝나면 푼다. 단언 전에 풀면 첫 응답만으로 별이 채워져 다시 받기를 확인하지 못한다.
    onTestFinished(release)
    const { user } = renderScreen(<WikiStarredView />, {
      path: '/wiki/starred',
      handlers: [
        starredHandler([item(1), item(2)]),
        http.get('/api/v1/wiki/starred/ids', async () => {
          idsCalls += 1
          if (idsCalls === 1) await firstIds
          return HttpResponse.json({ pageIds: [1, 2] })
        }),
        http.put('/api/v1/wiki/pages/:id/star', async () => {
          // 현실적 왕복 지연 — 낙관값만 있는 구간이 길어도 다른 행이 사라지면 안 된다.
          await delay(50)
          return new HttpResponse(null, { status: 204 })
        }),
      ],
    })
    const row1 = await screen.findByTestId('wiki-starred-row-1')
    // 첫 id 요청이 나가 붙들린 상태에서만 누른다.
    await waitFor(() => expect(idsCalls).toBeGreaterThanOrEqual(1))
    const wasGone = watchRowGone('wiki-starred-row-2')
    await user.click(within(row1).getByRole('button', { name: '즐겨찾기', pressed: false }))
    const row2 = screen.getByTestId('wiki-starred-row-2')
    await waitFor(() => expect(within(row2).getByTestId('wiki-star-button')).toHaveAttribute('aria-pressed', 'true'))
    expect(idsCalls).toBeGreaterThanOrEqual(2)
    // 누른 뒤부터 끝날 때까지 다른 행이 한순간도 사라지지 않았다.
    expect(wasGone()).toBe(false)
  })

  test('refetchesIdsAfterToggleWhenIdsFailed — id 받기가 실패한 뒤 토글하면 다시 받는다', async () => {
    const { handlers, counts } = idsFailUntilToggle({ putDelay: 50 })
    const { user } = renderScreen(<WikiStarredView />, {
      path: '/wiki/starred',
      handlers: [starredHandler([item(1), item(2)]), ...handlers],
    })
    const row1 = await screen.findByTestId('wiki-starred-row-1')
    await waitFor(() => expect(counts.ids).toBeGreaterThanOrEqual(1))
    const wasGone = watchRowGone('wiki-starred-row-2')
    await user.click(within(row1).getByRole('button', { name: '즐겨찾기', pressed: false }))
    const row2 = screen.getByTestId('wiki-starred-row-2')
    await waitFor(() => expect(within(row2).getByTestId('wiki-star-button')).toHaveAttribute('aria-pressed', 'true'))
    expect(counts.ids).toBeGreaterThanOrEqual(2)
    // ids 받기가 실패한 상태에서도 다른 행은 끝까지 보인다(왕복 중 포함).
    expect(wasGone()).toBe(false)
  })

  test('burstTogglesRefetchIdsOnce — id 를 받은 적 없을 때 연타하면 id 목록은 마지막 뒤 한 번만 다시 받는다', async () => {
    // 서버 값을 받은 적 없는 상태에서 눌러 「다시 받기」 표지가 켜지게 한다.
    // 첫 PUT 을 게이트로 붙들어, 부하로 두 번째 클릭이 늦어도 첫 PUT 이 먼저 끝나지 않게 한다(WP-1944).
    const { promise: putGate, release } = gate()
    // 클릭이 실패해도 붙든 PUT 이 남지 않게 테스트가 끝나면 푼다(두 클릭 뒤에도 바로 푼다 — 두 번 풀어도 무해).
    onTestFinished(release)
    const { handlers, counts } = idsFailUntilToggle({ putGate })
    const { user, queryClient } = renderScreen(<WikiStarredView />, {
      path: '/wiki/starred',
      handlers: [starredHandler([item(1), item(2)]), ...handlers],
    })
    const row1 = await screen.findByTestId('wiki-starred-row-1')
    const row2 = screen.getByTestId('wiki-starred-row-2')
    await settle(queryClient)
    // 클릭 뒤 생긴 ids 요청만 센다 — 준비가 끝난 뒤 카운터를 0 으로 되돌린다.
    counts.ids = 0
    await user.click(within(row2).getByRole('button', { name: '즐겨찾기', pressed: false }))
    await user.click(within(row1).getByRole('button', { name: '즐겨찾기', pressed: false }))
    release()
    await waitFor(() => expect(counts.puts).toBe(2))
    await settle(queryClient)
    expect(counts.ids).toBe(1)
  })

  test('noIdsRefetchWhenServerCacheFresh — id 가 이미 서버 값이면 성공한 토글 뒤 id 를 다시 받지 않는다', async () => {
    let idsCalls = 0
    const { user, queryClient } = renderScreen(<WikiStarredView />, {
      path: '/wiki/starred',
      handlers: [
        starredHandler([item(1), item(2)]),
        http.get('/api/v1/wiki/starred/ids', () => {
          idsCalls += 1
          return HttpResponse.json({ pageIds: [1, 2] })
        }),
        http.delete('/api/v1/wiki/pages/:id/star', () => new HttpResponse(null, { status: 204 })),
      ],
    })
    const row1 = await screen.findByTestId('wiki-starred-row-1')
    await waitFor(() => expect(within(row1).getByTestId('wiki-star-button')).toHaveAttribute('aria-pressed', 'true'))
    await settle(queryClient)
    idsCalls = 0
    await user.click(within(row1).getByRole('button', { name: '즐겨찾기', pressed: true }))
    await waitFor(() => expect(screen.queryByTestId('wiki-starred-row-1')).not.toBeInTheDocument())
    await settle(queryClient)
    expect(idsCalls).toBe(0)
  })

  test('failedToggleWithoutServerIdsDoesNotRollbackWrongly — id 를 받기 전 실패한 토글은 캐시를 잘못 되돌리지 않는다', async () => {
    // 바꾸기가 실패 응답을 받기 전까지 id 받기는 계속 실패한다.
    const { handlers } = idsFailUntilToggle({ putStatus: 500, pageIds: [1] })
    const { user, queryClient } = renderScreen(<WikiStarredView />, {
      path: '/wiki/starred',
      handlers: [starredHandler([item(1)]), ...handlers],
    })
    const row1 = await screen.findByTestId('wiki-starred-row-1')
    await settle(queryClient)
    await user.click(within(row1).getByRole('button', { name: '즐겨찾기', pressed: false }))
    await settle(queryClient)
    // 서버 값은 [1] — 실패한 토글이 없던 값을 [] 로 되돌려 별이 꺼진 채 남으면 안 된다.
    await waitFor(() => expect(within(screen.getByTestId('wiki-starred-row-1')).getByTestId('wiki-star-button')).toHaveAttribute('aria-pressed', 'true'))
  })

  test('keepsLoadMoreWhenPageEmptiedButNextExists — 받아 둔 행을 모두 빼도 다음 쪽이 있으면 빈 상태가 아니다', async () => {
    // 서버도 빼기를 반영한다 — 재조회한 첫 쪽은 비었지만 다음 쪽 cursor 는 남는다.
    let removed = false
    const { user } = renderScreen(<WikiStarredView />, {
      path: '/wiki/starred',
      handlers: [
        http.get('/api/v1/wiki/starred', ({ request }) => {
          const cursor = new URL(request.url).searchParams.get('cursor')
          return HttpResponse.json(cursor ? { items: [], nextCursor: null } : { items: removed ? [] : [item(1)], nextCursor: 'c2' })
        }),
        http.get('/api/v1/wiki/starred/ids', () => HttpResponse.json({ pageIds: removed ? [] : [1] })),
        http.delete('/api/v1/wiki/pages/:id/star', () => {
          removed = true
          return new HttpResponse(null, { status: 204 })
        }),
      ],
    })
    const row = await screen.findByTestId('wiki-starred-row-1')
    await user.click(await within(row).findByRole('button', { name: '즐겨찾기', pressed: true }))
    await waitFor(() => expect(screen.queryByTestId('wiki-starred-row-1')).not.toBeInTheDocument())
    expect(screen.queryByTestId('wiki-starred-empty')).not.toBeInTheDocument()
    expect(screen.getByTestId('wiki-starred-more')).toBeInTheDocument()
  })

  test('emptyFirstPageWithCursorIsNotEmptyState — 빈 쪽에 nextCursor 가 와도 빈 상태가 아니고 다음 쪽 행이 이어 보인다', async () => {
    const io = controlIntersection()
    renderScreen(<WikiStarredView />, {
      path: '/wiki/starred',
      handlers: [
        http.get('/api/v1/wiki/starred', ({ request }) => {
          const cursor = new URL(request.url).searchParams.get('cursor')
          return HttpResponse.json(cursor ? { items: [item(5)], nextCursor: null } : { items: [], nextCursor: 'c2' })
        }),
        idsHandler([5]),
      ],
    })
    // 센티널이 보이는 것으로 취급해 다음 쪽(행 5)을 받아 오게 한다 — 빈 상태가 아니라 목록 + 더 보기 흐름이어야 한다.
    await screen.findByTestId('wiki-starred-more')
    await io.setUntil(() => expect(screen.getByTestId('wiki-starred-row-5')).toBeInTheDocument())
    expect(screen.queryByTestId('wiki-starred-empty')).not.toBeInTheDocument()
  })
})

// WP-1788: 실패 뒤 다시 시도하면 status 가 pending 으로 되돌아간다 — 그 동안에도 오류 안내·초점이 남아야 한다.
describe('노트 즐겨찾기 화면 — 실패 뒤 다시 시도하는 동안 안내와 초점이 남는다(WP-1788)', () => {
  test('WP-1788 다시 시도 성공 — 응답 전에도 안내·초점 유지, 응답 뒤 목록', async () => {
    let calls = 0
    const { promise, release } = gate()
    const { user } = renderScreen(<WikiStarredView />, {
      path: '/wiki/starred',
      handlers: [
        idsHandler([1]),
        http.get('/api/v1/wiki/starred', async () => {
          calls += 1
          if (calls === 1) return HttpResponse.json({ message: 'x' }, { status: 500 })
          await promise
          return HttpResponse.json({ items: [item(1)], nextCursor: null })
        }),
      ],
    })
    await clickRetryAndExpectErrorKept(user, 'wiki-starred-error', () => calls)
    await act(async () => { release() })
    expect(await screen.findByTestId('wiki-starred-row-1')).toBeInTheDocument()
    expect(screen.queryByTestId('wiki-starred-error')).toBeNull()
  })

  test('WP-1788 첫 진입 로딩 — 실패 전 첫 조회 중에는 「불러오는 중…」', async () => {
    const { promise, release } = gate()
    renderScreen(<WikiStarredView />, {
      path: '/wiki/starred',
      handlers: [
        idsHandler([]),
        http.get('/api/v1/wiki/starred', async () => { await promise; return HttpResponse.json({ items: [], nextCursor: null }) }),
        wikiSpacesHandler([wikiSpace(2, 'PERSONAL', 'OWNER')]), // 비면 빈 상태가 공간 목록을 받는다(WP-3097).
      ],
    })
    expect(await screen.findByText('불러오는 중…')).toBeInTheDocument()
    await act(async () => { release() })
    expect(await screen.findByTestId('wiki-starred-empty')).toBeInTheDocument()
  })
})

// WP-3666: 별을 빼면 그 행이 바로 사라진다 — 키보드 초점이 body 로 떨어지지 않고 이웃 행의 제목 링크(별이 아니다)로 간다.
describe('노트 즐겨찾기 화면 — 별을 뺀 뒤 초점(WP-3666)', () => {
  const rowStar = (id: number) => within(screen.getByTestId(`wiki-starred-row-${id}`)).getByTestId('wiki-star-button')
  const rowLink = (id: number) => within(screen.getByTestId(`wiki-starred-row-${id}`)).getByRole('link')
  const rowGone = (id: number) => waitFor(() => expect(screen.queryByTestId(`wiki-starred-row-${id}`)).not.toBeInTheDocument())
  const editable = [wikiSpace(2, 'PERSONAL', 'OWNER')]
  const readonly = [wikiSpace(4, 'TEAM', 'VIEWER')]

  /** id 집합이 와 별이 켜진 뒤 초점을 두고 Enter — 키보드로 뺀다. */
  async function unstarByKeyboard(user: ReturnType<typeof renderScreen>['user'], id: number) {
    await screen.findByTestId(`wiki-starred-row-${id}`)
    await waitFor(() => expect(rowStar(id)).toHaveAttribute('aria-pressed', 'true'))
    act(() => rowStar(id).focus())
    await user.keyboard('{Enter}')
  }

  /** 상태를 기억하는 서버로 그린다. 공간 목록은 실제 화면(노트 틀)처럼 미리 받아 두어 빈 안내 단추가 도중에 바뀌지 않게 한다. */
  function renderStarred(ids: number[], spaces = editable, extra: RequestHandler[] = []) {
    const { handlers } = statefulStarServer(ids)
    const view = renderScreen(<WikiStarredView />, { path: '/wiki/starred', handlers: [...extra, wikiSpacesHandler(spaces), ...handlers] })
    act(() => {
      view.queryClient.setQueryData(wikiKeys.spaces(), spaces)
    })
    return view
  }

  test('가운데 행을 빼면 다음 행의 제목 링크로 간다 (WP-3666)', async () => {
    const { user } = renderStarred([1, 2, 3])
    await unstarByKeyboard(user, 2)
    await rowGone(2)
    await waitFor(() => expect(rowLink(3)).toHaveFocus())
  })

  test('끝 행을 빼면 앞 행의 제목 링크로 간다 (WP-3666)', async () => {
    const { user } = renderStarred([1, 2, 3])
    await unstarByKeyboard(user, 3)
    await rowGone(3)
    await waitFor(() => expect(rowLink(2)).toHaveFocus())
  })

  test('하나뿐인 행을 빼면 빈 안내의 「새 페이지 만들기」로 간다 (WP-3666)', async () => {
    const { user } = renderStarred([1])
    await unstarByKeyboard(user, 1)
    await waitFor(() => expect(screen.getByTestId('wiki-starred-empty-create')).toHaveFocus())
  })

  test('편집할 공간이 없으면 「노트로 가기」로 가고, 누르고 있던 Enter 는 무시한다 (WP-3666)', async () => {
    const { user } = renderStarred([1], readonly)
    await unstarByKeyboard(user, 1)
    await waitFor(() => expect(screen.getByTestId('wiki-starred-empty-go-notes')).toHaveFocus())
    expectHeldEnterIgnored(screen.getByTestId('wiki-starred-empty-go-notes'))
  })

  test('행의 제목 링크는 누르고 있던 Enter 를 무시한다 (WP-3666)', async () => {
    renderStarred([1])
    await screen.findByTestId('wiki-starred-row-1')
    expectHeldEnterIgnored(rowLink(1))
  })

  test('빼기가 실패하면 돌아온 행의 제목 링크로 간다 (WP-3666)', async () => {
    const { promise, release } = gate()
    onTestFinished(release)
    const { user } = renderStarred([1], editable, [
      http.delete('/api/v1/wiki/pages/:id/star', async () => {
        await promise
        return HttpResponse.json({ message: 'x' }, { status: 500 })
      }),
    ])
    await unstarByKeyboard(user, 1)
    await waitFor(() => expect(screen.getByTestId('wiki-starred-empty-create')).toHaveFocus())
    await act(async () => release())
    await waitFor(() => expect(rowLink(1)).toHaveFocus())
  })

  test('첫 쪽의 행을 다 빼고 다음 쪽이 남으면 다음 쪽 행이 온 뒤 그 링크로 간다 (WP-3666)', async () => {
    const io = controlIntersection()
    let removed = false
    const { user } = renderScreen(<WikiStarredView />, {
      path: '/wiki/starred',
      handlers: [
        http.get('/api/v1/wiki/starred', ({ request }) => {
          const cursor = new URL(request.url).searchParams.get('cursor')
          return HttpResponse.json(cursor ? { items: [item(5)], nextCursor: null } : { items: removed ? [] : [item(1)], nextCursor: 'c2' })
        }),
        http.get('/api/v1/wiki/starred/ids', () => HttpResponse.json({ pageIds: removed ? [5] : [1, 5] })),
        http.delete('/api/v1/wiki/pages/:id/star', () => {
          removed = true
          return new HttpResponse(null, { status: 204 })
        }),
      ],
    })
    await unstarByKeyboard(user, 1)
    await rowGone(1)
    await io.setUntil(() => expect(screen.getByTestId('wiki-starred-row-5')).toBeInTheDocument())
    await waitFor(() => expect(rowLink(5)).toHaveFocus())
  })

  test('행이 빠지기 전에 다른 곳으로 옮겼으면 초점을 빼앗지 않는다 (WP-3666)', async () => {
    const { handlers } = statefulStarServer([1, 2])
    renderScreen(
      <>
        <WikiStarredView />
        <button type="button">바깥 단추</button>
      </>,
      { path: '/wiki/starred', handlers },
    )
    await screen.findByTestId('wiki-starred-row-1')
    await waitFor(() => expect(rowStar(1)).toHaveAttribute('aria-pressed', 'true'))
    const star = rowStar(1)
    const outside = screen.getByRole('button', { name: '바깥 단추' })
    act(() => star.focus())
    act(() => {
      star.click()
      outside.focus()
    })
    await rowGone(1)
    // 늦게 도는 초점 옮김이 있었다면 끝났을 만큼 기다린 뒤 본다.
    await nextFrames()
    expect(outside).toHaveFocus()
  })

  test('빈 곳을 눌러 초점이 떠난 뒤 다시 받기로 행이 빠지면 끌어오지 않는다 (WP-3666)', async () => {
    const { queryClient } = renderStarred([1, 2])
    await screen.findByTestId('wiki-starred-row-1')
    act(() => rowLink(1).focus())
    // 떠났는지는 훅이 마이크로태스크 뒤에 본다.
    await act(async () => rowLink(1).blur())
    expect(document.body).toHaveFocus()
    // 다른 기기에서 별을 뺀 것처럼 캐시의 목록만 바꾼다.
    act(() => {
      queryClient.setQueryData<{ pages: { items: WikiStarredItem[]; nextCursor: string | null }[]; pageParams: unknown[] }>(wikiKeys.starred(), (old) =>
        old && { ...old, pages: old.pages.map((p) => ({ ...p, items: p.items.filter((it) => it.pageId !== 1) })) },
      )
    })
    await rowGone(1)
    await nextFrames()
    expect(document.body).toHaveFocus()
  })
})
