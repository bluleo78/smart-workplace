// 이슈 목록 창 렌더링(WP-2241) — 100건을 넘으면 스크롤 영역에 보이는 행(+overscan)만 그린다.
// jsdom 에는 레이아웃이 없어 스크롤 영역의 clientHeight·scrollTop 을 직접 준다(행 높이 측정값은 0 이라 기본 37·33·32 를 쓴다).
// 기본 행 높이 37px·overscan 400px·영역 600px 이면 맨 위에서 대략 27행이 그려진다 — 행 수 상한은 느슨하게(250 미만)만 본다.
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'

import { issueListHandlers } from '@/test/kits/projects/issueDetailStubs'
import { renderProjectScreen } from '@/test/kits/projects/projectDetailScreen'
import { SCREEN_LOAD_TIMEOUT } from '@/test/kits/projects/routeScreen'
import type { IssueResponse } from '@/types/issue'

import { createIssue, createIssueSearchResponse } from '../../../../e2e/factories/issue.factory'

const KEY = 'WP'
const VIEWPORT = 600

/** 스크롤 요소의 가상 scrollTop — 테스트가 옮기고 scroll 이벤트를 쏜다. */
let scrollTop = 0
const origClientHeight = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'clientHeight')
const origScrollTop = Object.getOwnPropertyDescriptor(Element.prototype, 'scrollTop')
const origScrollTo = Element.prototype.scrollTo

beforeEach(() => {
  scrollTop = 0
  // 스크롤 영역(issue-list-scroll)에만 레이아웃 값을 준다 — 그 밖의 요소는 jsdom 기본(0).
  Object.defineProperty(HTMLElement.prototype, 'clientHeight', {
    configurable: true,
    get(this: HTMLElement) {
      return this.dataset.testid === 'issue-list-scroll' ? VIEWPORT : 0
    },
  })
  Object.defineProperty(Element.prototype, 'scrollTop', {
    configurable: true,
    get(this: HTMLElement) {
      return this.dataset?.testid === 'issue-list-scroll' ? scrollTop : 0
    },
    set() {},
  })
  // 스크롤 영역의 scrollTo 는 가상 scrollTop 을 옮긴다 — 앵커 보정이 scrollTop 을 맞췄는지 읽는다(그 밖의 요소는 setup.ts 의 빈 구현).
  Element.prototype.scrollTo = function (this: Element, opts?: ScrollToOptions | number) {
    if ((this as HTMLElement).dataset?.testid === 'issue-list-scroll' && typeof opts === 'object') scrollTop = opts.top ?? scrollTop
  } as typeof Element.prototype.scrollTo
})

afterEach(() => {
  if (origClientHeight) Object.defineProperty(HTMLElement.prototype, 'clientHeight', origClientHeight)
  if (origScrollTop) Object.defineProperty(Element.prototype, 'scrollTop', origScrollTop)
  Element.prototype.scrollTo = origScrollTo
})

function makeIssues(n: number): IssueResponse[] {
  return Array.from({ length: n }, (_, i) => createIssue({ id: i + 1, number: i + 1, title: `이슈 ${i + 1}`, priority: i % 2 === 0 ? 'HIGH' : 'LOW' }))
}

async function openList(n: number, query = '') {
  const issues = makeIssues(n)
  const view = renderProjectScreen(`/projects/${KEY}${query}`, { handlers: issueListHandlers({ issues: () => createIssueSearchResponse(issues) }) })
  await screen.findByTestId('issue-row-1', {}, { timeout: SCREEN_LOAD_TIMEOUT })
  return view
}

const rowCount = () => document.querySelectorAll('tr[data-testid^="issue-row-"]').length
const isRow = (n: number) => screen.queryByTestId(`issue-row-${n}`) !== null

/** 스크롤 요소를 맨 밑으로 — scrollTop 을 크게 주고 scroll 이벤트를 쏜다. */
function scrollToBottom() {
  scrollTop = 1_000_000
  act(() => {
    fireEvent.scroll(screen.getByTestId('issue-list-scroll'))
  })
}

describe('창 렌더링', () => {
  test('250건이면 보이는 행만 그린다 — 첫 행은 있고 마지막 행은 없다', async () => {
    await openList(250)
    await waitFor(() => expect(rowCount()).toBeLessThan(250))
    expect(isRow(1)).toBe(true)
    expect(isRow(250)).toBe(false)
  })

  test('맨 밑으로 스크롤하면 마지막 행이 생기고 첫 행은 사라진다', async () => {
    await openList(250)
    await waitFor(() => expect(rowCount()).toBeLessThan(250))
    scrollToBottom()
    await waitFor(() => expect(isRow(250)).toBe(true))
    expect(isRow(1)).toBe(false)
    expect(rowCount()).toBeLessThan(250)
  })

  test('전체선택은 창 밖 행까지 포함해 「선택 250개」로 보인다', async () => {
    const { user } = await openList(250)
    await waitFor(() => expect(rowCount()).toBeLessThan(250))
    await user.click(screen.getByTestId('issue-select-all'))
    expect(await within(screen.getByTestId('issue-bulk-toolbar')).findByText('선택 250개')).toBeInTheDocument()
  })

  test('100건 이하(80건)는 전부 그린다', async () => {
    await openList(80)
    expect(rowCount()).toBe(80)
  })

  test('접힌 그룹을 펼쳐도 오류 없이 범위가 유지된다', async () => {
    const { user } = await openList(250, '?group=priority')
    await waitFor(() => expect(rowCount()).toBeLessThan(250))
    // 맨 위 그룹(HIGH, 125건)을 접으면 행이 줄고 다음 그룹 머리가 올라온다 — 그래도 항목이 100건을 넘어 창은 유지된다.
    await user.click(screen.getByTestId('list-group-toggle-HIGH'))
    expect(await screen.findByTestId('list-group-toggle-LOW')).toBeInTheDocument()
    expect(isRow(1)).toBe(false)
    await user.click(screen.getByTestId('list-group-toggle-HIGH'))
    expect(await screen.findByTestId('issue-row-1')).toBeInTheDocument()
    expect(isRow(1)).toBe(true)
    expect(rowCount()).toBeLessThan(250)
    scrollToBottom()
    await waitFor(() => expect(isRow(1)).toBe(false))
    expect(rowCount()).toBeGreaterThan(0)
  })

  test('초점이 있는 행은 맨 밑으로 스크롤해도 DOM 에 남는다', async () => {
    await openList(250)
    await waitFor(() => expect(rowCount()).toBeLessThan(250))
    const link = within(screen.getByTestId('issue-row-1')).getByRole('link', { name: /이슈 1$/ })
    act(() => link.focus())
    scrollToBottom()
    await waitFor(() => expect(isRow(250)).toBe(true))
    expect(isRow(1)).toBe(true)
    expect(isRow(2)).toBe(false)
  })

  test('행 메뉴를 연 행은 맨 밑으로 스크롤해도 DOM 에 남는다', async () => {
    const { user } = await openList(250)
    await waitFor(() => expect(rowCount()).toBeLessThan(250))
    await user.click(screen.getByTestId('issue-row-1-menu'))
    scrollToBottom()
    await waitFor(() => expect(isRow(250)).toBe(true))
    expect(isRow(1)).toBe(true)
    expect(isRow(2)).toBe(false)
  })

  test('초점이 그룹 머리 토글에 있으면 맨 밑으로 스크롤해도 그 머리가 DOM 에 남는다', async () => {
    await openList(250, '?group=priority')
    await waitFor(() => expect(rowCount()).toBeLessThan(250))
    act(() => screen.getByTestId('list-group-toggle-HIGH').focus())
    scrollToBottom()
    await waitFor(() => expect(isRow(250)).toBe(true))
    expect(screen.queryByTestId('list-group-toggle-HIGH')).not.toBeNull()
    expect(isRow(1)).toBe(false)
  })

  test('초점이 머리 밖으로 가면(실제 요소로 이동) 고정이 풀려 창 밖 머리는 사라진다', async () => {
    await openList(250, '?group=priority')
    await waitFor(() => expect(rowCount()).toBeLessThan(250))
    act(() => screen.getByTestId('list-group-toggle-HIGH').focus())
    // 같은 표 밖의 다른 요소로 초점을 옮긴다 — relatedTarget 이 표 안이 아니라 고정을 푼다.
    const outside = document.createElement('button')
    document.body.appendChild(outside)
    act(() => outside.focus())
    scrollToBottom()
    await waitFor(() => expect(isRow(250)).toBe(true))
    expect(screen.queryByTestId('list-group-toggle-HIGH')).toBeNull()
    outside.remove()
  })

  describe('창을 바꿨다 돌아오는 blur(relatedTarget 없음 · 문서 초점 없음)', () => {
    afterEach(() => vi.restoreAllMocks())

    test('문서에 초점이 없으면 pin 을 풀지 않아 초점 행이 남는다', async () => {
      await openList(250)
      await waitFor(() => expect(rowCount()).toBeLessThan(250))
      const link = within(screen.getByTestId('issue-row-1')).getByRole('link', { name: /이슈 1$/ })
      act(() => link.focus())
      vi.spyOn(document, 'hasFocus').mockReturnValue(false)
      act(() => {
        fireEvent.focusOut(link, { relatedTarget: null })
      })
      scrollToBottom()
      await waitFor(() => expect(isRow(250)).toBe(true))
      expect(isRow(1)).toBe(true)
    })

    test('문서에 초점이 있는데 relatedTarget 이 없으면(그냥 흐려짐) pin 을 푼다', async () => {
      await openList(250)
      await waitFor(() => expect(rowCount()).toBeLessThan(250))
      const link = within(screen.getByTestId('issue-row-1')).getByRole('link', { name: /이슈 1$/ })
      act(() => link.focus())
      vi.spyOn(document, 'hasFocus').mockReturnValue(true)
      act(() => {
        fireEvent.focusOut(link, { relatedTarget: null })
      })
      scrollToBottom()
      await waitFor(() => expect(isRow(250)).toBe(true))
      expect(isRow(1)).toBe(false)
    })
  })

  describe('앵커 보정 — 앞쪽 항목 수가 바뀌어도 보던 행이 같은 자리에 있다', () => {
    test('위쪽 그룹을 접으면 scrollTop 이 줄어든 높이만큼 따라가 보던 행이 그대로 보인다', async () => {
      const { user } = await openList(250, '?group=priority')
      await waitFor(() => expect(rowCount()).toBeLessThan(250))
      // 맨 위 그룹(HIGH) 머리를 접을 수 있게 초점으로 고정해 두고, LOW 그룹 한가운데로 스크롤한다.
      act(() => screen.getByTestId('list-group-toggle-HIGH').focus())
      // 기본 높이: 머리 33·행 37·thead 32 → LOW 머리는 33+125*37=4658, LOW 의 35번째(0부터) 행은 4691+35*37=5986.
      scrollTop = 6000
      act(() => {
        fireEvent.scroll(screen.getByTestId('issue-list-scroll'))
      })
      await waitFor(() => expect(isRow(72)).toBe(true)) // LOW 의 35번째 = 번호 72
      await user.click(screen.getByTestId('list-group-toggle-HIGH'))
      // 접힌 HIGH 는 머리(33)만 남아 72번 행의 윗면이 1361 이 된다. 화면 맨 위에서의 거리(18)를 지키려면 scrollTop = 1361-18+32.
      await waitFor(() => expect(scrollTop).toBe(1375))
      expect(isRow(72)).toBe(true)
    })

    test('앵커 행이 사라지면(그 그룹을 접음) 보정하지 않는다', async () => {
      const { user } = await openList(250, '?group=priority')
      await waitFor(() => expect(rowCount()).toBeLessThan(250))
      // LOW 머리(4658~4691) 바로 아래로 스크롤 — 머리가 overscan 안에 있어 DOM 에 있고, 앵커는 LOW 의 2번째 행(번호 6)이다.
      scrollTop = 4800
      act(() => {
        fireEvent.scroll(screen.getByTestId('issue-list-scroll'))
      })
      await waitFor(() => expect(isRow(6)).toBe(true))
      await user.click(screen.getByTestId('list-group-toggle-LOW'))
      await waitFor(() => expect(isRow(6)).toBe(false))
      // 앵커 행이 사라졌으니 scrollTop 은 건드리지 않는다.
      expect(scrollTop).toBe(4800)
    })
  })
})
