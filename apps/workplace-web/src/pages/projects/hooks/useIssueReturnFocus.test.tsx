// 상세에서 돌아온 목록의 초점 복귀 훅(WP-3253) 중 창 렌더링 밖 행 처리 — jsdom 은 창이 켜지지 않아 작은 목록 컴포넌트로 흉내 낸다.
// 화면 연결(행 기록·복귀·재조회)은 ../issueReturnFocus.test.tsx 가 본다.
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { type ReactElement, useState } from 'react'
import { BrowserRouter } from 'react-router-dom'
import { beforeEach, expect, test, vi } from 'vitest'

import { createIssue } from '../../../../e2e/factories/issue.factory'
import { resetIssueReturnFocusForTest, type ReturnPager, useIssueReturnFocus, useOpenedGroupKey } from './useIssueReturnFocus'

const ITEM = createIssue({ id: 9, number: 9, projectKey: 'WP', title: '아래쪽 이슈' })

/** 행을 창 밖(그리지 않음)에 둘 수 있는 목록 — pinRow 가 불리면 그 행을 그린다. */
function List({
  drawn,
  onPin,
  enabled = true,
}: {
  drawn: boolean
  onPin: (issueKey: string, groupKey?: string | null) => void
  enabled?: boolean
}) {
  const [root, setRoot] = useState<HTMLDivElement | null>(null)
  const [pinned, setPinned] = useState(false)
  const { onClickCapture } = useIssueReturnFocus({
    root,
    settled: true,
    enabled,
    pinRow: (issueKey, groupKey) => {
      onPin(issueKey, groupKey)
      setPinned(true)
      return true
    },
  })
  return (
    <div ref={setRoot} onClickCapture={onClickCapture}>
      <table>
        <tbody>
          {(drawn || pinned) && (
            <tr data-menu-origin="WP-9">
              <td data-testid="issue-row-9-title-cell">
                <a href="/projects/WP/issues/9" data-row-title="" onClick={(e) => e.preventDefault()}>
                  {ITEM.title}
                </a>
              </td>
            </tr>
          )}
        </tbody>
      </table>
    </div>
  )
}

beforeEach(() => resetIssueReturnFocusForTest())

/**
 * 표가 아닌 카드 목록 — pinRow 없이 훅을 쓴다. loaded 가 열 때(60) 이상이어야 카드를 그린다(removed 면 결과에서 빠진 것).
 * grow 면 이어 받기가 60건으로 늘리고, 아니면 받는 중(settled false)만 거치고 그대로다(요청 실패).
 */
function Cards({
  initial = 60,
  removed = false,
  more = false,
  grow = true,
  step = 30,
  onPager,
  onLoadMore,
  onRootFocus,
}: {
  initial?: number
  removed?: boolean
  more?: boolean
  grow?: boolean
  /** 이어 받기 한 번에 늘어나는 건수. */
  step?: number
  /** pager 가 받은 묶음 키. */
  onPager?: (groupKey: string | null) => void
  onLoadMore?: () => void
  onRootFocus?: () => void
}) {
  const [root, setRoot] = useState<HTMLDivElement | null>(null)
  const [loaded, setLoaded] = useState(initial)
  const [settled, setSettled] = useState(true)
  const pager = (opened: string | null): ReturnPager => {
    onPager?.(opened)
    return {
      loaded,
      loadMore: more
        ? () => {
            onLoadMore?.()
            setSettled(false)
            setTimeout(() => {
              if (grow) setLoaded((n) => Math.min(60, n + step))
              setSettled(true)
            })
          }
        : null,
    }
  }
  const { onClickCapture } = useIssueReturnFocus({ root, settled, enabled: true, pager })
  const groupKey = useOpenedGroupKey()
  return (
    <div
      ref={setRoot}
      data-testid="cards-root"
      onClickCapture={onClickCapture}
      onFocus={(e) => e.target === e.currentTarget && onRootFocus?.()}
    >
      <output data-testid="opened-group">{String(groupKey)}</output>
      <section data-row-group="cycle-2">
        {!removed && loaded >= 60 && (
          <div data-menu-origin="WP-9">
            <a href="/projects/WP/issues/9" data-row-title="" onClick={(e) => e.preventDefault()}>
              {ITEM.title}
            </a>
          </div>
        )}
      </section>
    </div>
  )
}

/** 같은 이슈가 두 묶음에 보이는 목록 — mine 이 false 면 둘째 묶음(여는 묶음)의 행이 아직 없다. */
function Groups({ mine = true, settled = true, loadMore = null }: { mine?: boolean; settled?: boolean; loadMore?: (() => void) | null }) {
  const [root, setRoot] = useState<HTMLDivElement | null>(null)
  const { onClickCapture } = useIssueReturnFocus({
    root,
    settled,
    enabled: true,
    pager: () => ({ loaded: loadMore ? 0 : 1, loadMore }),
  })
  return (
    <div ref={setRoot} onClickCapture={onClickCapture}>
      {['cycle-1', 'cycle-2'].map((key) => (
        <section key={key} data-row-group={key}>
          {(key === 'cycle-1' || mine) && (
            <div data-menu-origin="WP-9">
              <a href="/projects/WP/issues/9" data-row-title="" onClick={(e) => e.preventDefault()}>
                {key}
              </a>
            </div>
          )}
        </section>
      ))}
    </div>
  )
}

/**
 * 창 렌더링하는 묶음 목록 — has 는 이슈가 든 묶음, drawn 은 처음부터 그리는 묶음.
 * 나머지는 pinRow 가 불려야 그린다(IssueListView 처럼 고정하면 든 묶음의 행을 모두 그린다).
 */
function WindowedGroups({
  has = ['cycle-1', 'cycle-2'],
  drawn,
  settled = true,
  onPin,
  onFocusRow,
}: {
  has?: string[]
  drawn: string[]
  settled?: boolean
  onPin?: (issueKey: string, groupKey?: string | null) => void
  onFocusRow?: (groupKey: string) => void
}) {
  const [root, setRoot] = useState<HTMLDivElement | null>(null)
  const [pinned, setPinned] = useState(false)
  const { onClickCapture } = useIssueReturnFocus({
    root,
    settled,
    enabled: true,
    pinRow: (issueKey, groupKey) => {
      onPin?.(issueKey, groupKey)
      const found = groupKey === undefined ? has.length > 0 : has.some((k) => k === groupKey)
      if (found) setPinned(true)
      return found
    },
  })
  return (
    <div ref={setRoot} onClickCapture={onClickCapture}>
      {['cycle-1', 'cycle-2'].map((key) => (
        <section key={key} data-row-group={key}>
          {has.includes(key) && (pinned || drawn.includes(key)) && (
            <div data-menu-origin="WP-9">
              <a href="/projects/WP/issues/9" data-row-title="" onClick={(e) => e.preventDefault()} onFocus={() => onFocusRow?.(key)}>
                {key}
              </a>
            </div>
          )}
        </section>
      ))}
    </div>
  )
}

/** 목록에서 행을 열고 상세로 떠났다가 목록 주소로 돌아온 상태를 만든다. */
function openAndLeave(list: ReactElement = <List drawn onPin={() => {}} />, linkName: string = ITEM.title) {
  window.history.replaceState(null, '', '/projects/WP/issues')
  const first = render(list, { wrapper: BrowserRouter })
  fireEvent.click(screen.getByRole('link', { name: linkName }))
  // 실제 흐름처럼 상세 주소로 바뀐 뒤 언마운트해야 연 행 기록이 남는다.
  window.history.replaceState(null, '', '/projects/WP/issues/9')
  first.unmount()
  window.history.replaceState(null, '', '/projects/WP/issues')
}

test('창 밖 행이면 pinRow 를 부르고, 그려진 뒤 그 링크에 초점을 준다', async () => {
  const onPin = vi.fn()
  openAndLeave()
  // 새로 마운트한 BrowserRouter 의 이동 유형은 POP 이다.
  render(<List drawn={false} onPin={onPin} />, { wrapper: BrowserRouter })

  await waitFor(() => expect(screen.getByRole('link', { name: ITEM.title })).toHaveFocus())
  expect(onPin).toHaveBeenCalledWith('WP-9', null)
})

test('모바일 폭으로 돌아왔으면 나중에 화면을 넓혀도 초점을 옮기지 않는다', () => {
  openAndLeave()
  const view = render(<List drawn enabled={false} onPin={() => {}} />, { wrapper: BrowserRouter })
  view.rerender(<List drawn enabled onPin={() => {}} />)

  expect(document.body).toHaveFocus()
})

test('표가 아닌 행(카드)도 표식이 있으면 그 링크에 초점을 준다', async () => {
  openAndLeave(<Cards />)
  render(<Cards />, { wrapper: BrowserRouter })

  await waitFor(() => expect(screen.getByRole('link', { name: ITEM.title })).toHaveFocus())
})

test('캐시가 비어 첫 페이지만 돌아왔으면 열 때 불러온 만큼 이어 받은 뒤 그 행에 초점을 준다', async () => {
  const onLoadMore = vi.fn()
  const onRootFocus = vi.fn()
  openAndLeave(<Cards />)
  render(<Cards initial={30} more onLoadMore={onLoadMore} onRootFocus={onRootFocus} />, { wrapper: BrowserRouter })

  await waitFor(() => expect(screen.getByRole('link', { name: ITEM.title })).toHaveFocus())
  expect(onLoadMore).toHaveBeenCalledTimes(1)
  expect(onRootFocus).not.toHaveBeenCalled()
})

test('이어 받아도 늘지 않으면 다시 부르지 않고 목록 영역에 초점을 준다', async () => {
  const onLoadMore = vi.fn()
  openAndLeave(<Cards />)
  render(<Cards initial={30} more grow={false} onLoadMore={onLoadMore} />, { wrapper: BrowserRouter })

  // focusRow 가 목록 영역에 초점을 준다.
  await waitFor(() => expect(screen.getByTestId('cards-root')).toHaveFocus())
  expect(onLoadMore).toHaveBeenCalledTimes(1)
})

test('열 때만큼 이미 불러왔으면 이어 받지 않고 목록 영역에 초점을 준다', async () => {
  const onLoadMore = vi.fn()
  openAndLeave(<Cards />)
  render(<Cards removed more onLoadMore={onLoadMore} />, { wrapper: BrowserRouter })

  // removed — 그 이슈가 결과에서 빠졌다.
  await waitFor(() => expect(screen.getByTestId('cards-root')).toHaveFocus())
  expect(onLoadMore).not.toHaveBeenCalled()
})

test('useOpenedGroupKey 는 뒤로 가기로 돌아왔을 때만 열었던 묶음 키를 준다', () => {
  // 기록이 없으면 null.
  const fresh = render(<Cards />, { wrapper: BrowserRouter })
  expect(screen.getByTestId('opened-group')).toHaveTextContent('null')
  fresh.unmount()

  openAndLeave(<Cards />)
  // StrictMode 의 정리가 기록을 지워도 첫 렌더에서 읽은 값이 남는다.
  render(<Cards />, { wrapper: BrowserRouter, reactStrictMode: true })
  expect(screen.getByTestId('opened-group')).toHaveTextContent('cycle-2')
})

test('다른 묶음의 행이 먼저 그려져도 확정 전에는 초점을 주지 않고, 열었던 묶음의 행이 오면 그 행에 준다', async () => {
  openAndLeave(<Groups />, 'cycle-2')
  const view = render(<Groups mine={false} settled={false} />, { wrapper: BrowserRouter })
  expect(document.body).toHaveFocus()

  view.rerender(<Groups settled={false} />)
  await waitFor(() => expect(screen.getByRole('link', { name: 'cycle-2' })).toHaveFocus())
})

test('확정됐는데 열었던 묶음에 행이 없으면, 더 받을 것을 먼저 받고 없을 때 다른 묶음의 행에 초점을 준다', async () => {
  openAndLeave(<Groups />, 'cycle-2')
  // 열 때 불러온 건수(1)보다 적은 상태 — 늘지 않는 이어 받기(요청 실패)를 한 번 시도한 뒤 마친다.
  const loadMore = vi.fn()
  const view = render(<Groups mine={false} loadMore={loadMore} />, { wrapper: BrowserRouter })
  expect(loadMore).toHaveBeenCalledTimes(1)
  expect(document.body).toHaveFocus()

  // 받는 중을 알리기 전에 다른 까닭으로 다시 그려져도 실패로 보지 않고 기다린다.
  view.rerender(<Groups mine={false} loadMore={loadMore} />)
  expect(document.body).toHaveFocus()

  view.rerender(<Groups mine={false} settled={false} loadMore={loadMore} />)
  view.rerender(<Groups mine={false} loadMore={loadMore} />)
  await waitFor(() => expect(screen.getByRole('link', { name: 'cycle-1' })).toHaveFocus())
  expect(loadMore).toHaveBeenCalledTimes(1)
})

test('여러 번 이어 받고(30→45→60), pager 는 열었던 묶음 키를 받는다', async () => {
  const onLoadMore = vi.fn()
  const onPager = vi.fn()
  openAndLeave(<Cards />)
  render(<Cards initial={30} step={15} more onLoadMore={onLoadMore} onPager={onPager} />, { wrapper: BrowserRouter })

  await waitFor(() => expect(screen.getByRole('link', { name: ITEM.title })).toHaveFocus())
  expect(onLoadMore).toHaveBeenCalledTimes(2)
  expect(new Set(onPager.mock.calls.map(([key]) => key))).toEqual(new Set(['cycle-2']))
})

test('기다리는 동안 스크롤 키를 누르면 나중에 행이 와도 초점을 옮기지 않는다', () => {
  openAndLeave(<Groups />, 'cycle-2')
  const view = render(<Groups mine={false} settled={false} />, { wrapper: BrowserRouter })
  fireEvent.keyDown(document.body, { key: 'PageDown' })

  view.rerender(<Groups />)
  expect(document.body).toHaveFocus()
})

test('스크롤과 상관없는 키는 대기를 끝내지 않는다', () => {
  openAndLeave(<Groups />, 'cycle-2')
  const view = render(<Groups mine={false} settled={false} />, { wrapper: BrowserRouter })
  fireEvent.keyDown(document.body, { key: 'Shift' })

  view.rerender(<Groups />)
  expect(screen.getByRole('link', { name: 'cycle-2' })).toHaveFocus()
})

test.each(['ArrowDown', ' ', 'End', 'PageDown'])('초점을 돌려준 링크에서 스크롤 키(%j)를 눌러도 계속 지켜봐, 늦게 행이 옮겨 가면 그 행에 다시 준다', async (key) => {
  openAndLeave(<Groups />, 'cycle-2')
  const view = render(<Groups />, { wrapper: BrowserRouter })
  const given = screen.getByRole('link', { name: 'cycle-2' })
  await waitFor(() => expect(given).toHaveFocus())
  fireEvent.keyDown(given, { key })

  // 늦은 저장으로 열었던 묶음에서 행이 빠진다.
  const other = screen.getByRole('link', { name: 'cycle-1' })
  const focus = vi.spyOn(other, 'focus')
  view.rerender(<Groups mine={false} />)
  await waitFor(() => expect(other).toHaveFocus())
  // 굴려 읽던 자리가 옮겨 간 행으로 튀지 않는다.
  expect(focus).toHaveBeenCalledWith({ preventScroll: true })
})

test('초점을 돌려준 뒤 사용자가 다른 링크로 옮겼으면 행이 빠져도 빼앗지 않는다', async () => {
  openAndLeave(<Groups />, 'cycle-1')
  const view = render(<Groups />, { wrapper: BrowserRouter })
  await waitFor(() => expect(screen.getByRole('link', { name: 'cycle-1' })).toHaveFocus())
  const moved = screen.getByRole('link', { name: 'cycle-2' })
  act(() => moved.focus())

  // 옮긴 링크의 행이 사라져 초점을 잃어도, 이미 떠났으니 되돌리지 않는다.
  view.rerender(<Groups mine={false} />)
  expect(document.body).toHaveFocus()
})

test('다른 묶음의 같은 이슈 행이 그려져 있어도, 열었던 묶음의 행이 창 밖이면 그리게 한 뒤 그 행에 초점을 준다', async () => {
  const onPin = vi.fn()
  const onFocusRow = vi.fn()
  openAndLeave(<WindowedGroups drawn={['cycle-1', 'cycle-2']} />, 'cycle-2')
  render(<WindowedGroups drawn={['cycle-1']} onPin={onPin} onFocusRow={onFocusRow} />, { wrapper: BrowserRouter })

  await waitFor(() => expect(screen.getByRole('link', { name: 'cycle-2' })).toHaveFocus())
  expect(onPin).toHaveBeenNthCalledWith(1, 'WP-9', 'cycle-2')
  expect(onFocusRow).not.toHaveBeenCalledWith('cycle-1')
})

test('열었던 묶음에서 빠졌고 남은 묶음의 행이 창 밖이면, 확정된 뒤 그 행을 그리게 해 초점을 준다', async () => {
  const onPin = vi.fn()
  openAndLeave(<WindowedGroups drawn={['cycle-1', 'cycle-2']} />, 'cycle-2')
  const view = render(<WindowedGroups has={['cycle-1']} drawn={[]} settled={false} onPin={onPin} />, { wrapper: BrowserRouter })
  // 재조회 중에는 다른 묶음의 행을 부르지 않는다.
  expect(document.body).toHaveFocus()
  expect(onPin.mock.calls.every(([, groupKey]) => groupKey === 'cycle-2')).toBe(true)

  view.rerender(<WindowedGroups has={['cycle-1']} drawn={[]} onPin={onPin} />)
  await waitFor(() => expect(screen.getByRole('link', { name: 'cycle-1' })).toHaveFocus())
  expect(onPin).toHaveBeenCalledWith('WP-9', undefined)
})
