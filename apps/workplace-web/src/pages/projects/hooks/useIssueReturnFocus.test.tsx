// 상세에서 돌아온 목록의 초점 복귀 훅(WP-3253) 중 창 렌더링 밖 행 처리 — jsdom 은 창이 켜지지 않아 작은 목록 컴포넌트로 흉내 낸다.
// 화면 연결(행 기록·복귀·재조회)은 ../issueReturnFocus.test.tsx 가 본다.
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { useState } from 'react'
import { BrowserRouter } from 'react-router-dom'
import { beforeEach, expect, test, vi } from 'vitest'

import { createIssue } from '../../../../e2e/factories/issue.factory'
import { resetIssueReturnFocusForTest, useIssueReturnFocus } from './useIssueReturnFocus'

const ITEM = createIssue({ id: 9, number: 9, projectKey: 'WP', title: '아래쪽 이슈' })

/** 행을 창 밖(그리지 않음)에 둘 수 있는 목록 — pinRow 가 불리면 그 행을 그린다. */
function List({ drawn, onPin, enabled = true }: { drawn: boolean; onPin: (n: number) => void; enabled?: boolean }) {
  const [root, setRoot] = useState<HTMLDivElement | null>(null)
  const [pinned, setPinned] = useState<number | null>(null)
  const { onClickCapture } = useIssueReturnFocus({
    root,
    items: [ITEM],
    settled: true,
    enabled,
    pinRow: (n) => {
      onPin(n)
      setPinned(n)
    },
  })
  return (
    <div ref={setRoot} onClickCapture={onClickCapture}>
      <table>
        <tbody>
          {(drawn || pinned === ITEM.number) && (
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

/** 목록에서 행을 열고 상세로 떠났다가 목록 주소로 돌아온 상태를 만든다. */
function openAndLeave() {
  window.history.replaceState(null, '', '/projects/WP/issues')
  const first = render(<List drawn onPin={() => {}} />, { wrapper: BrowserRouter })
  fireEvent.click(screen.getByRole('link', { name: ITEM.title }))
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
  expect(onPin).toHaveBeenCalledWith(9)
})

test('모바일 폭으로 돌아왔으면 나중에 화면을 넓혀도 초점을 옮기지 않는다', () => {
  openAndLeave()
  const view = render(<List drawn enabled={false} onPin={() => {}} />, { wrapper: BrowserRouter })
  view.rerender(<List drawn enabled onPin={() => {}} />)

  expect(document.body).toHaveFocus()
})
