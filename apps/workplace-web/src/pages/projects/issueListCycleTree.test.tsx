// 이슈 목록 사이클 구간의 하위 태스크 묶기(WP-2652) — 같은 구간의 하위가 상위 바로 아래에 들여써 보이는지,
// 전량 받기·평면 폴백(다음 페이지 오류·「하위 태스크 표시」 끔)·화면 순서 알림을 목록 화면에서 판정한다.
import { useQueryClient } from '@tanstack/react-query'
import { screen, waitFor, within } from '@testing-library/react'
import { http, HttpResponse } from 'msw'
import { useState } from 'react'
import { describe, expect, test } from 'vitest'

import { API, fail, issueSearch, KEY, projectMeta } from '@/test/kits/projects/listBoard'
import { renderProjectScreen } from '@/test/kits/projects/projectDetailScreen'
import { renderScreen } from '@/test/renderScreen'
import type { CycleResponse } from '@/types/cycle'
import type { IssueResponse } from '@/types/issue'

import { createIssue } from '../../../e2e/factories/issue.factory'
import { makeTaskType } from '../../../e2e/factories/issueType.factory'
import { createMember } from '../../../e2e/factories/project.factory'
import { parseFilters, withDefaultIssueScope } from '../../lib/issueFilters'
import { DEFAULT_COLUMNS } from '../../lib/issueListColumns'
import { IssueCycleSection } from './components/IssueCycleSection'
import { useColumnDefs } from './components/issueListColumnDefs'

const CYCLE: CycleResponse = { id: 1, projectId: 1, name: '스프린트 12', goal: null, startDate: '2026-09-21', endDate: '2026-10-03', status: 'ACTIVE', capacityMinutes: null, createdAt: '', updatedAt: '' }

/** 상위 번호를 가진 하위 이슈. */
function child(number: number, parent: number, over: Partial<IssueResponse> = {}): IssueResponse {
  return createIssue({ id: number, number, title: `하위 ${number}`, parent: { number: parent, title: `상위 ${parent}`, type: makeTaskType() }, ...over })
}
const top = (number: number, over: Partial<IssueResponse> = {}) => createIssue({ id: number, number, title: `상위 ${number}`, ...over })

type Respond = Parameters<typeof issueSearch>[0]

/** 사이클 1 구간만 respond 로 답하고, 나머지(백로그)는 빈 목록. */
/** total — 구간 총건수 응답(group-counts 합). 큰 구간 판정(WP-2652)에 쓰이며 사이클 1 구간 요청에만 센다. */
function setup(cycleRespond: Respond, total = 10) {
  const countUrls: URL[] = []
  const search = issueSearch((url) => (url.searchParams.get('cycle') === '1' ? cycleRespond(url) : []))
  const handlers = [
    ...projectMeta([createMember({ userId: 10, name: '김개발', username: 'kim' })]),
    http.get(`${API}/projects/${KEY}/views`, () => HttpResponse.json([])),
    http.get(`${API}/projects/${KEY}/cycles`, () => HttpResponse.json([CYCLE])),
    http.get(`${API}/projects/${KEY}/cycles/progress`, () => HttpResponse.json([])),
    http.get(`${API}/projects/${KEY}/saved-views`, () => HttpResponse.json([])),
    http.get(`${API}/projects/${KEY}/issues/group-counts`, ({ request }) => {
      const url = new URL(request.url)
      countUrls.push(url)
      const n = url.searchParams.get('cycle') === '1' ? total : 0
      return HttpResponse.json({ groupBy: 'priority', groups: n > 0 ? [{ key: 'MID', count: n }] : [] })
    }),
    search.handler,
  ]
  const cycleUrls = () => search.urls.filter((u) => u.searchParams.get('cycle') === '1')
  return { handlers, cycleUrls, countUrls }
}

const FILTERS = withDefaultIssueScope(parseFilters(new URLSearchParams()))

/** 구간 하나를 직접 띄운다 — onVisibleNumbers 인자를 스파이로 받고, 재조회·접기·필터 변경 단추를 둔다. */
function SectionHarness({ onVisibleNumbers, filters: initial = FILTERS, autoLoadMore = true }: { onVisibleNumbers: (key: string, numbers: number[]) => void; filters?: typeof FILTERS; autoLoadMore?: boolean }) {
  const columns = useColumnDefs(KEY, DEFAULT_COLUMNS)
  const client = useQueryClient()
  const [expanded, setExpanded] = useState(true)
  const [filters, setFilters] = useState(initial)
  return (
    <>
      <button type="button" data-testid="refresh" onClick={() => void client.invalidateQueries({ queryKey: ['issues'] })}>재조회</button>
      <button type="button" data-testid="toggle" onClick={() => setExpanded((v) => !v)}>접기</button>
      <button type="button" data-testid="narrow" onClick={() => setFilters({ ...FILTERS, q: 'x' })}>필터</button>
      <button type="button" data-testid="restore" onClick={() => setFilters(initial)}>원래 필터</button>
      <IssueCycleSection
        def={{ kind: 'cycle', key: 'cycle-1', cycle: CYCLE, defaultExpanded: true }}
        expanded={expanded}
        onToggleExpanded={() => {}}
        projectKey={KEY}
        filters={filters}
        hasActiveFilters={false}
        progress={undefined}
        now={new Date(2026, 8, 30)}
        selected={new Set()}
        onToggleSelect={() => {}}
        columns={columns}
        onVisibleNumbers={onVisibleNumbers}
        autoLoadMore={autoLoadMore}
      />
    </>
  )
}

const body = () => screen.getByTestId('list-cycle-body-cycle-1')
const rowNumbers = () => within(body()).queryAllByTestId(/^issue-row-\d+$/).map((el) => Number(el.getAttribute('data-testid')!.split('-').at(-1)))

describe('사이클 구간 하위 태스크 묶기 (WP-2652)', () => {
  test('cycleSection_nestsChildUnderParentWithoutParentChip', async () => {
    // 자식이 상위보다 앞에 오는 응답 — 열린 자식 → 끝난 자식 순으로 상위 아래에 묶인다.
    const { handlers } = setup(() => [child(12, 10, { status: 'DONE' }), child(11, 10), top(10)])
    renderProjectScreen(`/projects/${KEY}`, { handlers })
    await waitFor(() => expect(rowNumbers()).toEqual([10, 11, 12]))
    expect(screen.getByTestId('issue-row-11')).toHaveAttribute('data-tree-child', 'true')
    expect(screen.getByTestId('issue-row-12')).toHaveAttribute('data-tree-child', 'true')
    expect(screen.getByTestId('issue-row-10')).not.toHaveAttribute('data-tree-child')
    expect(screen.queryByTestId('issue-row-11-parent')).not.toBeInTheDocument()
  })

  test('cycleSection_keepsOrphanChildStandaloneWithParentChip', async () => {
    // 상위가 이 구간에 없으면 단독 행 + 부모 칩.
    const { handlers } = setup(() => [child(21, 99)])
    renderProjectScreen(`/projects/${KEY}`, { handlers })
    await waitFor(() => expect(rowNumbers()).toEqual([21]))
    expect(screen.getByTestId('issue-row-21')).not.toHaveAttribute('data-tree-child')
    expect(screen.getByTestId('issue-row-21-parent')).toBeInTheDocument()
  })

  test('cycleSection_loadsAllPagesBeforeDrawingRows', async () => {
    let release: () => void = () => {}
    const held = new Promise<void>((r) => (release = r))
    const { handlers, cycleUrls } = setup(async (url) => {
      if (url.searchParams.get('cursor') === 'p2') {
        await held
        return HttpResponse.json({ items: [top(30)], nextCursor: null, hasMore: false })
      }
      return HttpResponse.json({ items: [child(31, 30)], nextCursor: 'p2', hasMore: true })
    })
    renderProjectScreen(`/projects/${KEY}`, { handlers })
    // 두 번째 요청이 자동으로 나간다.
    await waitFor(() => expect(cycleUrls().some((u) => u.searchParams.get('cursor') === 'p2')).toBe(true))
    // 둘째가 끝나기 전엔 행도 「더 보기」도 없다.
    expect(rowNumbers()).toEqual([])
    expect(within(body()).queryByTestId('list-cycle-more-cycle-1')).not.toBeInTheDocument()
    release()
    await waitFor(() => expect(rowNumbers()).toEqual([30, 31]))
    expect(screen.getByTestId('issue-row-31')).toHaveAttribute('data-tree-child', 'true')
    expect(within(body()).queryByRole('button', { name: /더 보기/ })).not.toBeInTheDocument()
  })

  test('cycleSection_fallsBackToFlatRowsWhenNextPageFails', async () => {
    const { handlers, cycleUrls } = setup((url) => {
      if (url.searchParams.get('cursor') === 'p2') return fail()
      return { items: [child(41, 40), top(40)], next: 'p2' }
    })
    renderProjectScreen(`/projects/${KEY}`, { handlers })
    // 받은 행이 평면(받은 순서·묶음 없음)으로 보이고 다시 시도 단추가 있다.
    await waitFor(() => expect(rowNumbers()).toEqual([41, 40]))
    expect(screen.getByTestId('issue-row-41')).not.toHaveAttribute('data-tree-child')
    expect(await screen.findByRole('button', { name: /다시 시도/ })).toBeInTheDocument()
    // 오류 뒤 무한 재시도가 없다 — p2 요청은 (재시도 끔 설정에서) 한 번만.
    await new Promise((r) => setTimeout(r, 200))
    expect(cycleUrls().filter((u) => u.searchParams.get('cursor') === 'p2')).toHaveLength(1)
  })

  test('cycleSection_subtasksOff_staysFlat', async () => {
    const { handlers, cycleUrls } = setup(() => ({ items: [child(51, 50), top(50)], next: 'p2' }))
    renderProjectScreen(`/projects/${KEY}?subtasks=off`, { handlers })
    await waitFor(() => expect(rowNumbers()).toEqual([51, 50]))
    await new Promise((r) => setTimeout(r, 200))
    expect(cycleUrls()).toHaveLength(1)
  })

  test('cycleSection_reportsVisibleNumbersInTreeOrder', async () => {
    // onVisibleNumbers — 받는 동안엔 [] (행이 없다), 다 받은 뒤엔 그려진 트리 순서의 번호(선택 내보내기가 쓴다, WP-2313).
    let release: () => void = () => {}
    const held = new Promise<void>((r) => (release = r))
    const { handlers } = setup(async (url) => {
      if (url.searchParams.get('cursor') === 'p2') {
        await held
        return HttpResponse.json({ items: [top(60)], nextCursor: null, hasMore: false })
      }
      return HttpResponse.json({ items: [child(61, 60), top(62)], nextCursor: 'p2', hasMore: true })
    })
    const calls: number[][] = []
    const onVisibleNumbers = (_key: string, numbers: number[]) => { calls.push(numbers) }
    renderScreen(<SectionHarness onVisibleNumbers={onVisibleNumbers} />, { handlers })
    await waitFor(() => expect(calls.length).toBeGreaterThan(0))
    // 둘째 페이지가 막힌 동안 알린 값은 모두 빈 배열 — 첫 페이지 행을 미리 알리지 않는다.
    expect(calls.every((c) => c.length === 0)).toBe(true)
    release()
    await waitFor(() => expect(calls.at(-1)).toEqual([62, 60, 61]))
  })

  test('cycleSection_fallsBackToFlatRowsAtItemCap', async () => {
    // 다음 페이지를 계속 주는 목 — 500건(50건 × 10쪽)에서 멈추고 평면 행 + 「더 보기」 푸터. 요청 수는 유한하다.
    const { handlers, cycleUrls } = setup((url) => {
      const page = Number(url.searchParams.get('cursor')?.slice(1) ?? '0')
      const items = Array.from({ length: 50 }, (_, k) => top(1000 + page * 50 + k))
      return { items, next: `p${page + 1}` }
    })
    renderProjectScreen(`/projects/${KEY}`, { handlers })
    const more = await screen.findByTestId('list-cycle-more-cycle-1', undefined, { timeout: 20000 })
    expect(within(more).getByRole('button', { name: /이 구간 이슈 더 보기/ })).toBeInTheDocument()
    expect(rowNumbers()).toHaveLength(500)
    expect(cycleUrls()).toHaveLength(10)
  }, 30000)

  test('cycleSection_keepsDrawnRowsWhenRefetchGathersAgain', async () => {
    // 다 받아 그린 뒤 재조회로 다시 이어 받게 돼도(목록이 자라 마지막 쪽에 다음 cursor 가 생김) 행을 스켈레톤으로 되돌리지 않는다.
    let phase = 1
    let release: () => void = () => {}
    const held = new Promise<void>((r) => (release = r))
    const { handlers } = setup(async (url) => {
      const cursor = url.searchParams.get('cursor')
      if (cursor === 'p3') {
        await held
        return HttpResponse.json({ items: [top(63)], nextCursor: null, hasMore: false })
      }
      if (cursor === 'p2') {
        return HttpResponse.json({ items: [top(60)], nextCursor: phase === 1 ? null : 'p3', hasMore: phase !== 1 })
      }
      return HttpResponse.json({ items: [child(61, 60), top(62)], nextCursor: 'p2', hasMore: true })
    })
    const calls: number[][] = []
    const user = renderScreen(<SectionHarness onVisibleNumbers={(_k, n) => { calls.push(n) }} />, { handlers }).user
    await waitFor(() => expect(rowNumbers()).toEqual([62, 60, 61]))
    phase = 2
    await user.click(screen.getByTestId('refresh'))
    // 셋째 쪽이 막힌 동안에도 이미 그린 행이 그대로 있고 불러오는 중 스켈레톤이 없다.
    await waitFor(() => expect(within(body()).queryByLabelText('이슈 불러오는 중')).not.toBeInTheDocument())
    await new Promise((r) => setTimeout(r, 300))
    expect(rowNumbers()).toEqual([62, 60, 61])
    expect(within(body()).queryByLabelText('이슈 불러오는 중')).not.toBeInTheDocument()
    expect(within(body()).queryByTestId('list-cycle-more-cycle-1')).not.toBeInTheDocument()
    release()
    await waitFor(() => expect(rowNumbers()).toEqual([62, 60, 61, 63]))
  })

  test('cycleSection_fallsBackToFlatRowsOnEmptyPageWithMore', async () => {
    // 빈 페이지인데 다음 cursor 가 있는 서버 — 더 받아도 늘지 않으므로 묶기를 포기하고 평면 행 + 푸터, 요청은 더 나가지 않는다.
    const { handlers, cycleUrls } = setup((url) => {
      if (url.searchParams.get('cursor') === 'p2') return { items: [], next: 'p3' }
      return { items: [child(71, 70), top(70)], next: 'p2' }
    })
    renderProjectScreen(`/projects/${KEY}`, { handlers })
    await waitFor(() => expect(rowNumbers()).toEqual([71, 70]))
    expect(screen.getByTestId('issue-row-71')).not.toHaveAttribute('data-tree-child')
    expect(await screen.findByTestId('list-cycle-more-cycle-1')).toBeInTheDocument()
    await new Promise((r) => setTimeout(r, 200))
    expect(cycleUrls().map((u) => u.searchParams.get('cursor'))).toEqual([null, 'p2'])
  })

  test('cycleSection_recoversTreeAfterRetrySucceeds', async () => {
    // 둘째 쪽 실패 → 평면 + 다시 시도, 다시 시도가 성공하면 묶음으로 돌아온다.
    let p2Calls = 0
    const { handlers } = setup((url) => {
      if (url.searchParams.get('cursor') === 'p2') {
        p2Calls += 1
        return p2Calls === 1 ? fail() : { items: [top(80)] }
      }
      return { items: [child(81, 80)], next: 'p2' }
    })
    const { user } = renderProjectScreen(`/projects/${KEY}`, { handlers })
    await user.click(await screen.findByRole('button', { name: /다시 시도/ }))
    await waitFor(() => expect(rowNumbers()).toEqual([80, 81]))
    expect(screen.getByTestId('issue-row-81')).toHaveAttribute('data-tree-child', 'true')
  })

  test('cycleSection_keepsFlatAfterCapEvenWhenLastPageArrives', async () => {
    // 상한(500)에 닿아 평면이 된 구간은 「더 보기」로 마지막 페이지를 받아 hasNextPage 가 꺼져도 트리로 재배열되지 않는다.
    const { handlers } = setup((url) => {
      const page = Number(url.searchParams.get('cursor')?.slice(1) ?? '0')
      if (page === 10) return { items: [top(5000)] }
      const items = Array.from({ length: 50 }, (_, k) => top(1000 + page * 50 + k))
      if (page === 0) items[0] = child(900, 5000)
      return { items, next: `p${page + 1}` }
    }, 400)
    const { user } = renderProjectScreen(`/projects/${KEY}`, { handlers })
    const more = await screen.findByTestId('list-cycle-more-cycle-1', undefined, { timeout: 20000 })
    await user.click(within(more).getByRole('button', { name: /이 구간 이슈 더 보기/ }))
    await waitFor(() => expect(rowNumbers()).toHaveLength(501))
    // 평면 그대로 — 하위(900)가 맨 앞에 있고 상위(5000)가 맨 뒤, 묶음 표시 없음.
    expect(rowNumbers()[0]).toBe(900)
    expect(rowNumbers().at(-1)).toBe(5000)
    expect(screen.getByTestId('issue-row-900')).not.toHaveAttribute('data-tree-child')
  }, 40000)

  test('cycleSection_keepsTreeWhenNextPageFailsAfterSettled', async () => {
    // 트리로 자리 잡은 뒤 재조회로 이어 받다 실패하면 트리를 평면으로 되돌리지 않고 다시 시도 푸터만 보인다.
    let phase = 1
    const { handlers } = setup((url) => {
      const cursor = url.searchParams.get('cursor')
      if (cursor === 'p3') return fail()
      if (cursor === 'p2') return { items: [top(60)], next: phase === 1 ? null : 'p3' }
      return { items: [child(61, 60), top(62)], next: 'p2' }
    })
    const { user } = renderScreen(<SectionHarness onVisibleNumbers={() => {}} />, { handlers })
    await waitFor(() => expect(rowNumbers()).toEqual([62, 60, 61]))
    phase = 2
    await user.click(screen.getByTestId('refresh'))
    expect(await screen.findByRole('button', { name: /다시 시도/ })).toBeInTheDocument()
    expect(rowNumbers()).toEqual([62, 60, 61])
    expect(screen.getByTestId('issue-row-61')).toHaveAttribute('data-tree-child', 'true')
  })

  test('cycleSection_staysFlatWithoutAutoLoadWhenTotalExceedsCap', async () => {
    // 총건수가 상한을 넘는 구간은 받기 전에 평면으로 정한다 — 구간 요청은 첫 페이지 1회뿐이고 「더 보기」가 보인다.
    const { handlers, cycleUrls, countUrls } = setup(() => ({ items: [child(91, 90), top(90)], next: 'p2' }), 600)
    renderProjectScreen(`/projects/${KEY}`, { handlers })
    const more = await screen.findByTestId('list-cycle-more-cycle-1')
    expect(within(more).getByRole('button', { name: /이 구간 이슈 더 보기/ })).toBeInTheDocument()
    expect(rowNumbers()).toEqual([91, 90])
    expect(screen.getByTestId('issue-row-91')).not.toHaveAttribute('data-tree-child')
    await new Promise((r) => setTimeout(r, 200))
    expect(cycleUrls()).toHaveLength(1)
    expect(countUrls.some((u) => u.searchParams.get('cycle') === '1')).toBe(true)
  })

  test('cycleSection_fallsBackToFlatWhenCursorRepeats', async () => {
    // 같은 cursor 가 또 오는 서버 — 더 받아도 같은 페이지라 묶기를 포기하고 평면 + 푸터, 요청은 더 나가지 않는다.
    const { handlers, cycleUrls } = setup((url) => {
      if (url.searchParams.get('cursor') === 'same') return { items: [top(200)], next: 'same' }
      return { items: [child(201, 200)], next: 'same' }
    })
    renderProjectScreen(`/projects/${KEY}`, { handlers })
    await waitFor(() => expect(rowNumbers()).toEqual([201, 200]))
    expect(screen.getByTestId('issue-row-201')).not.toHaveAttribute('data-tree-child')
    expect(await screen.findByTestId('list-cycle-more-cycle-1')).toBeInTheDocument()
    await new Promise((r) => setTimeout(r, 200))
    expect(cycleUrls().map((u) => u.searchParams.get('cursor'))).toEqual([null, 'same'])
  })

  test('cycleSection_doesNotPinFlatFromPlaceholderOfPreviousFilter', async () => {
    // 상한(500건)에 닿아 평면이던 구간에서 필터를 바꾸면, 앞 필터의 500건으로 포기를 새 키에 박지 않는다 — 새 소량 결과는 트리로 그려진다.
    // (지금 구간 쿼리는 placeholder 를 쓰지 않아 isPlaceholderData 방어 자체는 이 테스트로 가려지지 않는다 — 나중에 자리채움을 켜도 안전하게 해 둔 가드다.)
    const { handlers } = setup((url) => {
      if (url.searchParams.get('q') === 'x') return [child(301, 300), top(300)]
      const page = Number(url.searchParams.get('cursor')?.slice(1) ?? '0')
      return { items: Array.from({ length: 50 }, (_, k) => top(1000 + page * 50 + k)), next: `p${page + 1}` }
    }, 400)
    const { user } = renderScreen(<SectionHarness onVisibleNumbers={() => {}} />, { handlers })
    await screen.findByTestId('list-cycle-more-cycle-1', undefined, { timeout: 20000 })
    expect(rowNumbers()).toHaveLength(500)
    await user.click(screen.getByTestId('narrow'))
    await waitFor(() => expect(rowNumbers()).toEqual([300, 301]), { timeout: 10000 })
    expect(screen.getByTestId('issue-row-301')).toHaveAttribute('data-tree-child', 'true')
  }, 40000)

  test('cycleSection_staysFlatForTopLevelFilterWithoutGathering', async () => {
    // 최상위만(topLevel) 필터 — 하위가 응답에 없어 묶을 것이 없다. 전량 받기 없이 첫 페이지만 받고 「더 보기」가 남는다.
    const { handlers, cycleUrls } = setup(() => ({ items: [top(70), top(71)], next: 'p2' }))
    renderScreen(<SectionHarness onVisibleNumbers={() => {}} filters={{ ...FILTERS, topLevel: true }} />, { handlers })
    await screen.findByTestId('list-cycle-more-cycle-1')
    // 푸터가 그려진 시점 — 전량 받기였다면 푸터는 숨겨져 있었고 다음 페이지 요청이 이미 나갔을 것이다.
    expect(cycleUrls()).toHaveLength(1)
    expect(rowNumbers()).toEqual([70, 71])
  })

  test('cycleSection_ignoresCachedTotalWhenMultiPageCacheRevives', async () => {
    // 총건수가 600 이라 평면이던 구간에서 「더 보기」로 2페이지가 캐시된 뒤, 접었다 펴면 첫 페이지만 받은 상태를 거치지 않는다 —
    // 그때 캐시에 남은 옛 총건수(600)로 평면을 굳히지 않고(지금은 120건), 새로 받은 값이 없으니 묶어서 전량을 받아 트리로 그린다.
    let total = 600
    const { handlers } = setup((url) => {
      const c = url.searchParams.get('cursor')
      if (c === 'p3') return { items: [top(92)] }
      if (c === 'p2') return { items: [top(90)], next: 'p3' }
      return { items: [child(91, 90)], next: 'p2' }
    })
    const counts = http.get(`${API}/projects/${KEY}/issues/group-counts`, ({ request }) => {
      const n = new URL(request.url).searchParams.get('cycle') === '1' ? total : 0
      return HttpResponse.json({ groupBy: 'priority', groups: n > 0 ? [{ key: 'MID', count: n }] : [] })
    })
    const { user } = renderScreen(<SectionHarness onVisibleNumbers={() => {}} autoLoadMore={false} />, { handlers: [counts, ...handlers] })
    const more = await screen.findByTestId('list-cycle-more-cycle-1')
    await user.click(within(more).getByRole('button', { name: /이 구간 이슈 더 보기/ }))
    await waitFor(() => expect(rowNumbers()).toEqual([91, 90]))
    total = 120
    await user.click(screen.getByTestId('toggle'))
    await user.click(screen.getByTestId('toggle'))
    await waitFor(() => expect(rowNumbers()).toEqual([90, 91, 92]))
    expect(screen.getByTestId('issue-row-91')).toHaveAttribute('data-tree-child', 'true')
  })

  test('cycleSection_nestsChildrenUnderStoryForEpicFilter', async () => {
    // 에픽 필터(parent=N&descendants=true) — 응답에 스토리와 그 하위가 함께 오므로 하위를 스토리 아래로 묶는다.
    const { handlers } = setup(() => [child(21, 20), top(20)])
    renderScreen(<SectionHarness onVisibleNumbers={() => {}} filters={{ ...FILTERS, parentNumber: 10 }} />, { handlers })
    await waitFor(() => expect(rowNumbers()).toEqual([20, 21]))
    expect(screen.getByTestId('issue-row-21')).toHaveAttribute('data-tree-child', 'true')
  })

  test('cycleSection_ignoresFreshTotalOfPreviousKeyAfterFilterRoundTrip', async () => {
    // 필터 A 에서 총건수 600 을 받아 평면으로 「더 보기」 2쪽 캐시 → 한 쪽짜리 필터 B → A 로 돌아오면, 옛 600 이 아니라 새 값(120)으로 판정해 트리로 그린다.
    let total = 600
    const { handlers } = setup((url) => {
      if (url.searchParams.get('q') === 'x') return [top(95)]
      const c = url.searchParams.get('cursor')
      if (c === 'p2') return { items: [top(90)] }
      return { items: [child(91, 90)], next: 'p2' }
    })
    const counts = http.get(`${API}/projects/${KEY}/issues/group-counts`, ({ request }) => {
      const n = new URL(request.url).searchParams.get('cycle') === '1' ? total : 0
      return HttpResponse.json({ groupBy: 'priority', groups: n > 0 ? [{ key: 'MID', count: n }] : [] })
    })
    const { user } = renderScreen(<SectionHarness onVisibleNumbers={() => {}} autoLoadMore={false} />, { handlers: [counts, ...handlers] })
    const more = await screen.findByTestId('list-cycle-more-cycle-1')
    await user.click(within(more).getByRole('button', { name: /이 구간 이슈 더 보기/ }))
    await waitFor(() => expect(rowNumbers()).toEqual([91, 90]))
    await user.click(screen.getByTestId('narrow'))
    await waitFor(() => expect(rowNumbers()).toEqual([95]))
    total = 120
    await user.click(screen.getByTestId('restore'))
    await waitFor(() => expect(rowNumbers()).toEqual([90, 91]))
    expect(screen.getByTestId('issue-row-91')).toHaveAttribute('data-tree-child', 'true')
  })

  test('cycleSection_ignoresStaleCachedTotal', async () => {
    // 예전에 600건이라 캐시된 총건수로 지금(120건) 구간을 평면으로 고정하지 않는다 — 접었다 펴면 새로 받은 총건수로 판정해 트리로 그린다.
    let total = 600
    const { handlers } = setup(
      (url) => (url.searchParams.get('cursor') === 'p2' ? { items: [top(90)] } : { items: [child(91, 90)], next: 'p2' }),
      600,
    )
    // 총건수는 호출 시점 값 — setup 의 고정값 대신 이 핸들러가 먼저 걸리게 앞에 둔다.
    const counts = http.get(`${API}/projects/${KEY}/issues/group-counts`, ({ request }) => {
      const n = new URL(request.url).searchParams.get('cycle') === '1' ? total : 0
      return HttpResponse.json({ groupBy: 'priority', groups: n > 0 ? [{ key: 'MID', count: n }] : [] })
    })
    const { user } = renderScreen(<SectionHarness onVisibleNumbers={() => {}} />, { handlers: [counts, ...handlers] })
    await screen.findByTestId('list-cycle-more-cycle-1')
    expect(rowNumbers()).toEqual([91])
    total = 120
    await user.click(screen.getByTestId('toggle'))
    await user.click(screen.getByTestId('toggle'))
    await waitFor(() => expect(rowNumbers()).toEqual([90, 91]))
    expect(screen.getByTestId('issue-row-91')).toHaveAttribute('data-tree-child', 'true')
  })
})
