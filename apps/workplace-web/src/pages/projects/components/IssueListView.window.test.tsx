// 이슈 목록 창 렌더링(WP-2241) — 100건을 넘으면 스크롤 영역에 보이는 행(+overscan)만 그린다.
// jsdom 에는 레이아웃이 없어 스크롤 영역의 clientHeight·scrollTop 을 직접 준다(행 높이 측정값은 0 이라 기본 37·33·32 를 쓴다).
// 기본 행 높이 37px·overscan 400px·영역 600px 이면 맨 위에서 대략 27행이 그려진다 — 행 수 상한은 느슨하게(250 미만)만 본다.
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react'
import { http, HttpResponse } from 'msw'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'

import { SendToChatHost } from '@/components/share/SendToChatHost'
import { closeSendToChat } from '@/lib/sendToChat'
import { issueListHandlers } from '@/test/kits/projects/issueDetailStubs'
import { renderProjectScreen } from '@/test/kits/projects/projectDetailScreen'
import { SCREEN_LOAD_TIMEOUT } from '@/test/kits/projects/routeScreen'
import { server } from '@/test/msw/server'
import { renderWithProviders } from '@/test/renderWithProviders'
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

/** 목록 응답을 테스트가 바꿀 수 있게 띄운다 — reload 는 새 목록으로 바꾼 뒤 앱 캐시를 무효화해 다시 받게 한다. */
async function openMutableList(initial: IssueResponse[], query = '') {
  let issues = initial
  const view = renderProjectScreen(`/projects/${KEY}${query}`, { handlers: issueListHandlers({ issues: () => createIssueSearchResponse(issues) }) })
  await screen.findByTestId('issue-row-1', {}, { timeout: SCREEN_LOAD_TIMEOUT })
  const reload = async (next: IssueResponse[]) => {
    issues = next
    await act(() => view.queryClient.invalidateQueries())
  }
  return { ...view, reload }
}

/** n 건짜리 목록을 띄운다. */
const openList = (n: number, query = '') => openMutableList(makeIssues(n), query)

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

  // E2E 에서 옮김 — e2e/pages/projects/issue-list-window.spec.ts (스크롤로 새로 그려진 행도 클릭하면 상세로 이동).
  test('스크롤로 새로 그려진 행을 클릭해도 그 이슈 상세로 이동한다', async () => {
    const { user } = await openList(250)
    await waitFor(() => expect(rowCount()).toBeLessThan(250))
    expect(isRow(130)).toBe(false) // 처음에는 DOM 에 없던 행
    scrollTop = 4800 // 행 높이 37 기준 대략 130번째 행 부근
    act(() => {
      fireEvent.scroll(screen.getByTestId('issue-list-scroll'))
    })
    await waitFor(() => expect(isRow(130)).toBe(true))
    await user.click(screen.getByTestId('issue-row-130-due'))
    await waitFor(() => expect(window.location.pathname).toBe(`/projects/${KEY}/issues/130`))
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

  // 메뉴·확인 창이 열린 사이 목록이 다시 받아져 그 행이 창 밖으로 옮겨 가도, 닫으면 초점이 그 행으로 돌아온다(WP-3302).
  describe('메뉴가 열린 사이 행이 멀리 옮겨 가도', () => {
    afterEach(() => {
      document.querySelectorAll('[data-test-outside]').forEach((el) => el.remove())
    })

    /** 이슈 1 을 배열 맨 뒤로 옮긴 목록. */
    const firstToLast = (list: IssueResponse[]) => [...list.slice(1), list[0]]

    /** 250건을 띄우고, 옮겨 갔다는 신호(이슈 2 가 맨 위)를 기다리는 move 를 함께 준다. */
    async function openMovable() {
      const list = makeIssues(250)
      const view = await openMutableList(list)
      await waitFor(() => expect(rowCount()).toBeLessThan(250))
      const move = async () => {
        await view.reload(firstToLast(list))
        await waitFor(() => expect(screen.getByTestId('issue-row-2')).toHaveAttribute('aria-rowindex', '2'))
      }
      return { ...view, move }
    }

    const focusInRow = (n: number) => screen.queryByTestId(`issue-row-${n}`)?.contains(document.activeElement) ?? false

    test('⋯ 로 연 메뉴를 Esc 로 닫으면 옮겨 간 행의 ⋯ 에 초점이 있다', async () => {
      const { user, move } = await openMovable()
      await user.click(screen.getByTestId('issue-row-1-menu'))
      await screen.findByTestId('issue-row-menu')
      await move()
      await user.keyboard('{Escape}')
      await waitFor(() => expect(screen.getByTestId('issue-row-1-menu')).toHaveFocus())
      // 전부 그려서 통과한 것이 아니다.
      expect(isRow(249)).toBe(false)
    })

    test('우클릭으로 연 메뉴도 닫으면 그 행 안에 초점이 있다', async () => {
      const { user, move } = await openMovable()
      expect(document.body).toHaveFocus()
      fireEvent.contextMenu(screen.getByTestId('issue-row-1'))
      await screen.findByTestId('issue-row-menu')
      await move()
      await user.keyboard('{Escape}')
      await waitFor(() => expect(focusInRow(1)).toBe(true))
      expect(isRow(249)).toBe(false)
    })

    test('삭제 확인 창이 열린 사이 옮겨 가도 행이 남고, 취소하면 그 행 안에 초점이 있다', async () => {
      const { user, move } = await openMovable()
      await user.click(screen.getByTestId('issue-row-1-menu'))
      await user.click(await screen.findByTestId('row-menu-delete'))
      const dialog = await screen.findByRole('alertdialog')
      await move()
      expect(isRow(1)).toBe(true)
      await user.click(within(dialog).getByRole('button', { name: '취소' }))
      await waitFor(() => expect(screen.getByTestId('issue-row-1-menu')).toHaveFocus())
      expect(isRow(249)).toBe(false)
    })

    test('창을 쓰지 않는 작은 목록(80건)에서도 우클릭 메뉴의 삭제를 취소하면 그 행 안에 초점이 있다', async () => {
      const { user } = await openMutableList(makeIssues(80))
      fireEvent.contextMenu(screen.getByTestId('issue-row-1'))
      await user.click(await screen.findByTestId('row-menu-delete'))
      const dialog = await screen.findByRole('alertdialog')
      await user.click(within(dialog).getByRole('button', { name: '취소' }))
      await waitFor(() => expect(focusInRow(1)).toBe(true))
    })

    test('초점이 돌아온 뒤 표 밖으로 옮기면 고정이 풀려 창 밖 행은 사라진다', async () => {
      const { user, move } = await openMovable()
      await user.click(screen.getByTestId('issue-row-1-menu'))
      await screen.findByTestId('issue-row-menu')
      await move()
      await user.keyboard('{Escape}')
      await waitFor(() => expect(screen.getByTestId('issue-row-1-menu')).toHaveFocus())
      const outside = document.createElement('button')
      outside.setAttribute('data-test-outside', '')
      document.body.appendChild(outside)
      act(() => outside.focus())
      await waitFor(() => expect(isRow(1)).toBe(false))
    })

    test('상태로 묶은 목록에서 상태가 바뀌어 창 밖 묶음으로 가도, 닫으면 그 행 안에 초점이 있다', async () => {
      const list = makeIssues(250).map((it) =>
        createIssue({ id: it.id, number: it.number, title: it.title, status: it.number <= 125 ? 'TODO' : 'IN_PROGRESS' }),
      )
      const view = await openMutableList(list, '?group=status')
      await waitFor(() => expect(rowCount()).toBeLessThan(250))
      await view.user.click(screen.getByTestId('issue-row-1-menu'))
      await screen.findByTestId('issue-row-menu')
      await view.reload([...list.slice(1), createIssue({ id: 1, number: 1, title: '이슈 1', status: 'DONE' })])
      // 머리 행 1 + TODO 그룹 머리 1 다음이 첫 행이다.
      await waitFor(() => expect(screen.getByTestId('issue-row-2')).toHaveAttribute('aria-rowindex', '3'))
      await view.user.keyboard('{Escape}')
      await waitFor(() => expect(focusInRow(1)).toBe(true))
      expect(isRow(249)).toBe(false)
    })

    test('불러온 항목이 늘어 창이 켜져도 이미 초점이 있던 행은 스크롤 뒤에도 남는다', async () => {
      const view = await openMutableList(makeIssues(80))
      const link = within(screen.getByTestId('issue-row-1')).getByRole('link', { name: /이슈 1$/ })
      act(() => link.focus())
      await view.reload(makeIssues(250))
      await waitFor(() => expect(screen.getByRole('table')).toHaveAttribute('aria-rowcount', '251'))
      scrollToBottom()
      await waitFor(() => expect(isRow(250)).toBe(true))
      expect(isRow(1)).toBe(true)
      expect(isRow(2)).toBe(false)
    })
  })

  // 메뉴·창은 80건(창 꺼짐)에서 열고, 그 사이 새 이슈 150건이 앞에 와 창이 켜진다 — 연 행은 뒤(150번째 부근)로 밀려 범위 밖이 된다(WP-3378).
  describe('메뉴·창을 연 사이 창 렌더링이 켜져도', () => {
    afterEach(() => act(() => closeSendToChat()))

    /** 80건을 띄우고, 창이 켜질 때까지 기다리는 grow(앞에 새 이슈 150건)를 함께 준다. */
    async function openSmall() {
      const view = await openMutableList(makeIssues(80))
      const grow = async () => {
        await view.reload([...makeIssues(230).slice(80), ...makeIssues(80)])
        // 열린 메뉴·창이 표를 aria-hidden 으로 가려 hidden 까지 찾는다.
        await waitFor(() => expect(screen.getByRole('table', { hidden: true })).toHaveAttribute('aria-rowcount', '231'))
        // 고정하지 않은 옛 행이 빠졌다 — 범위 계산까지 끝나 전부 그리는 중이 아니다.
        await waitFor(() => expect(isRow(80)).toBe(false))
      }
      return { ...view, grow }
    }

    const more = () => screen.getByTestId('issue-row-1-menu')

    test('행 메뉴를 연 사이 목록이 100건을 넘어도 Esc 뒤 그 행의 ⋯ 로 초점이 돌아온다(WP-3378)', async () => {
      const { user, grow } = await openSmall()
      await user.click(more())
      await screen.findByTestId('issue-row-menu')
      await grow()
      await user.keyboard('{Escape}')
      await waitFor(() => expect(more()).toHaveFocus())
    })

    test('삭제 확인 창을 연 사이 100건을 넘어도 취소 뒤 그 행의 ⋯ 로 돌아온다(WP-3378)', async () => {
      const { user, grow } = await openSmall()
      await user.click(more())
      await user.click(await screen.findByTestId('row-menu-delete'))
      const dialog = await screen.findByRole('alertdialog')
      await grow()
      expect(isRow(1)).toBe(true)
      await user.click(within(dialog).getByRole('button', { name: '취소' }))
      await waitFor(() => expect(more()).toHaveFocus())
    })

    test('보내기 창을 연 사이 100건을 넘어도 Esc 뒤 그 행의 ⋯ 로 돌아온다(WP-3378)', async () => {
      const { user, grow } = await openSmall()
      // 앱 셸(AppLayout)이 까는 대화상자 호스트 — 화면 테스트에는 셸이 없어 옆에 띄운다.
      server.use(http.get('/api/v1/messaging/channels', () => HttpResponse.json([])))
      renderWithProviders(<SendToChatHost />)
      await user.click(more())
      await user.click(await screen.findByTestId('row-menu-send-to-chat'))
      await screen.findByTestId('send-to-chat-dialog')
      await grow()
      expect(isRow(1)).toBe(true)
      await user.keyboard('{Escape}')
      await waitFor(() => expect(screen.queryByTestId('send-to-chat-dialog')).not.toBeInTheDocument())
      await waitFor(() => expect(more()).toHaveFocus())
    })

    /** 행 1 의 메뉴를 열었다 닫아 초점이 ⋯ 로 돌아온 상태까지. */
    async function openAndCloseMenu() {
      const view = await openSmall()
      await view.user.click(more())
      await screen.findByTestId('issue-row-menu')
      await view.user.keyboard('{Escape}')
      await waitFor(() => expect(more()).toHaveFocus())
      return view
    }

    test('메뉴를 닫고 목록 밖에 초점을 둔 뒤 100건을 넘으면 옛 행을 고정하지 않는다', async () => {
      const { grow } = await openAndCloseMenu()
      const outside = document.createElement('button')
      document.body.appendChild(outside)
      act(() => outside.focus())
      await grow()
      expect(isRow(1)).toBe(false)
      outside.remove()
    })

    // 작은 목록에는 blur 핸들러가 없어, 빈 곳으로 흐려진 초점은 창이 켜질 때 비워야만 풀린다.
    test('메뉴를 닫고 초점이 빠진(body) 뒤 100건을 넘으면 옛 행을 고정하지 않는다', async () => {
      const { grow } = await openAndCloseMenu()
      act(() => more().blur())
      expect(document.body).toHaveFocus()
      await grow()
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
  describe('화면 읽기 도구 안내(aria-rowcount·aria-rowindex)', () => {
    test('창을 쓰면 표 전체 행 수와 각 행의 순번을 붙인다 — 머리 행이 1번', async () => {
      await openList(250)
      await waitFor(() => expect(rowCount()).toBeLessThan(250))
      // 머리 행 1 + 항목 250.
      expect(screen.getByRole('table')).toHaveAttribute('aria-rowcount', '251')
      expect(document.querySelector('thead tr')).toHaveAttribute('aria-rowindex', '1')
      expect(screen.getByTestId('issue-row-1')).toHaveAttribute('aria-rowindex', '2')
      // 초점 고정 훅이 항목을 찾는 평탄 인덱스(WP-3302).
      expect(screen.getByTestId('issue-row-1')).toHaveAttribute('data-index', '0')
      scrollToBottom()
      await waitFor(() => expect(isRow(250)).toBe(true))
      expect(screen.getByTestId('issue-row-250')).toHaveAttribute('aria-rowindex', '251')
    })

    test('묶음 보기에서는 그룹 머리도 순번을 가진다', async () => {
      await openList(250, '?group=priority')
      await waitFor(() => expect(rowCount()).toBeLessThan(250))
      // 머리 행 1 + (그룹 머리 2 + 행 250).
      expect(screen.getByRole('table')).toHaveAttribute('aria-rowcount', '253')
      expect(document.querySelector('tr[data-group-head="HIGH"]')).toHaveAttribute('aria-rowindex', '2')
      expect(screen.getByTestId('issue-row-1')).toHaveAttribute('aria-rowindex', '3')
    })

    test('창을 쓰지 않는 작은 목록(80건)에는 붙이지 않는다', async () => {
      await openList(80)
      expect(screen.getByRole('table')).not.toHaveAttribute('aria-rowcount')
      expect(screen.getByTestId('issue-row-1')).not.toHaveAttribute('aria-rowindex')
      expect(screen.getByTestId('issue-row-1')).not.toHaveAttribute('data-index')
    })
  })

  describe('행 높이 측정 — 두 번째~세 번째 행의 top-to-top, 폭이 바뀌면 다시 잰다', () => {
    const origRect = Element.prototype.getBoundingClientRect
    let pitch = 40.5
    let width = 900
    const observers: Array<(entries: unknown[]) => void> = []

    beforeEach(() => {
      pitch = 40.5
      width = 900
      observers.length = 0
      // 첫 행은 border-collapse 로 0.5px 짧은 pitch-0.5 이고 두 번째 행부터 pitch 다 — 행 n(≥2)의 윗면 = (n-1)*pitch-0.5. 스크롤 영역의 폭은 width.
      Element.prototype.getBoundingClientRect = function (this: Element) {
        const id = this.getAttribute('data-testid') ?? ''
        const m = /^issue-row-(\d+)$/.exec(id)
        if (m) {
          const n = Number(m[1])
          return { top: n === 1 ? 0 : (n - 1) * pitch - 0.5, height: n === 1 ? pitch - 0.5 : pitch, width: 0 } as DOMRect
        }
        if (id === 'issue-list-scroll') return { top: 0, height: VIEWPORT, width } as DOMRect
        return origRect.call(this)
      }
      vi.stubGlobal(
        'ResizeObserver',
        class {
          constructor(cb: (entries: unknown[]) => void) {
            observers.push(cb)
          }
          observe() {}
          disconnect() {}
        },
      )
    })
    afterEach(() => {
      Element.prototype.getBoundingClientRect = origRect
      vi.unstubAllGlobals()
    })

    /** 맨 아래 생략 구간(spacer)의 높이 = (전체 - 그린 끝) × 행 높이 — 잰 행 높이의 정수배다. */
    const bottomSpacerHeight = () => {
      const spacers = document.querySelectorAll<HTMLElement>('tr[aria-hidden="true"]')
      return parseFloat(spacers[spacers.length - 1].style.height)
    }
    const isMultipleOf = (h: number, unit: number) => h > 0 && Math.abs(h / unit - Math.round(h / unit)) < 1e-6

    test('행 높이로 top-to-top(40.5)을 쓰고, 폭이 바뀐 뒤 다시 재면 새 값(45)을 쓴다', async () => {
      await openList(250)
      await waitFor(() => expect(isMultipleOf(bottomSpacerHeight(), 40.5)).toBe(true))
      // 첫 행 높이(40)로 재면 40 의 배수가 된다 — 40.5 의 배수여야 두 번째~세 번째 행의 top-to-top 이다.
      expect(isMultipleOf(bottomSpacerHeight(), 40)).toBe(false)
      // 에픽 패널을 열어 폭이 줄고 칩이 생겨 행 높이가 45 로 달라졌다.
      pitch = 45
      width = 700
      // 다른 구독자(Radix 등)가 entries 를 순회하므로 빈 배열을 넘긴다.
      act(() => observers.forEach((cb) => cb([])))
      await waitFor(() => expect(isMultipleOf(bottomSpacerHeight(), 45)).toBe(true))
    })
  })
})

// WP-3663 — 일괄 바가 사라지고 목록까지 비면 표가 빈 상태로 바뀐다. 초점이 body 로 떨어지지 않고 빈 상태 영역에 남아야 한다.
describe('일괄 바가 사라진 뒤 목록이 비면 (WP-3663)', () => {
  const emptyArea = () => screen.getByTestId('empty-no-issues')

  test('선택이 먼저 비고 목록이 뒤에 비면, 전체선택으로 갔던 초점이 빈 상태 영역으로 간다', async () => {
    const { user, reload } = await openList(2)
    await user.click(screen.getByTestId('select-issue-1'))
    // 초점 복귀는 키보드로 다룬 때만 한다 — 「선택 해제」를 Enter 로 누른다.
    const clear = await screen.findByTestId('bulk-clear')
    act(() => clear.focus())
    await user.keyboard('{Enter}')
    await waitFor(() => expect(document.activeElement).toBe(screen.getByTestId('issue-select-all')))
    await reload([])
    await waitFor(() => expect(document.activeElement).toBe(emptyArea()))
  })

  test('선택이 남은 채 목록이 먼저 비면, 바에 있던 초점이 빈 상태 영역으로 간다', async () => {
    const { user, reload } = await openList(2)
    await user.click(screen.getByTestId('select-issue-1'))
    act(() => screen.getByTestId('bulk-status-trigger').focus())
    await reload([])
    await waitFor(() => expect(document.activeElement).toBe(emptyArea()))
  })
})
