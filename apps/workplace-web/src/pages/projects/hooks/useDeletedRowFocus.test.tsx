// 이슈 삭제 확정 뒤 이웃 행으로 초점을 옮기는 훅(WP-3378) — 작은 목록으로 후보 순서·대기·중단 조건을 본다.
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { useEffect, useState } from 'react'
import { afterEach, describe, expect, test, vi } from 'vitest'

import { nextFrames } from '@/test/nextFrames'

import { useDeletedRowFocus } from './useDeletedRowFocus'

type Api = ReturnType<typeof useDeletedRowFocus>
type Groups = Record<string, number[]>

const api: { current: Api | null } = { current: null }

/** 묶음 목록. 행이 하나도 없으면 목록 대신 빈 칸을 그린다(실제 목록 화면과 같은 root 교체). */
function List({ groups, dialog = false, keepRoot = false }: { groups: Groups; dialog?: boolean; keepRoot?: boolean }) {
  const [root, setRoot] = useState<HTMLElement | null>(null)
  const focus = useDeletedRowFocus(root)
  useEffect(() => {
    api.current = focus
  })
  // keepRoot — 보드 열·사이클 구간처럼 행이 다 빠져도 목록 요소는 남는 화면.
  const empty = !keepRoot && Object.values(groups).every((rows) => rows.length === 0)
  return (
    <>
      <button type="button">바깥</button>
      {empty ? (
        <div key="empty" ref={setRoot} data-testid="empty">
          없음
        </div>
      ) : (
        <div key="list" ref={setRoot} data-testid="list">
          {Object.entries(groups).map(([group, rows]) => (
            <ul key={group} data-row-group={group}>
              {rows.map((n) => (
                <li key={n} data-menu-origin={`WP-${n}`}>
                  <button type="button" aria-haspopup="menu">{`WP-${n} 메뉴`}</button>
                </li>
              ))}
            </ul>
          ))}
        </div>
      )}
      {dialog && (
        <div role="alertdialog">
          <button type="button">확인</button>
        </div>
      )}
    </>
  )
}

const BOTH: Groups = { a: [1, 2], b: [3] }
const menu = (n: number) => screen.getByRole('button', { name: `WP-${n} 메뉴` })

/** n 번 행의 ⋯ 에 초점을 두고 삭제를 확정한 것처럼 훅의 함수를 부른다. */
function confirm(n: number, deleted: number[] = [n]) {
  act(() => menu(n).focus())
  act(() => api.current!(menu(n), deleted.map((d) => `WP-${d}`)))
}

const blur = () => act(() => (document.activeElement as HTMLElement).blur())

/** scrollIntoView 를 가로채 스크롤 대상과 옵션을 모은다(jsdom 은 스크롤하지 않는다). */
function spyScroll() {
  const calls: { key: string | null; options: unknown }[] = []
  vi.spyOn(Element.prototype, 'scrollIntoView').mockImplementation(function (this: Element, options) {
    calls.push({ key: this.getAttribute('data-menu-origin'), options })
  })
  return calls
}

afterEach(() => vi.restoreAllMocks())

describe('useDeletedRowFocus', () => {
  test('지운 행이 사라지면 같은 묶음 다음 행의 ⋯ 로', async () => {
    const view = render(<List groups={BOTH} />)
    confirm(1)
    view.rerender(<List groups={{ a: [2], b: [3] }} />)
    await waitFor(() => expect(menu(2)).toHaveFocus())
  })

  test('묶음의 마지막 행이면 같은 묶음 이전 행으로', async () => {
    const view = render(<List groups={BOTH} />)
    confirm(2)
    view.rerender(<List groups={{ a: [1], b: [3] }} />)
    await waitFor(() => expect(menu(1)).toHaveFocus())
  })

  test('묶음에 남은 행이 없으면 목록 전체의 이웃으로', async () => {
    const view = render(<List groups={BOTH} />)
    confirm(3)
    view.rerender(<List groups={{ a: [1, 2], b: [] }} />)
    await waitFor(() => expect(menu(2)).toHaveFocus())
  })

  test('함께 지우는 행은 후보에서 뺀다', async () => {
    const view = render(<List groups={BOTH} />)
    // 2 가 아직 남아 있어도 함께 지우는 중이면 3 으로 간다.
    confirm(1, [1, 2])
    view.rerender(<List groups={{ a: [2], b: [3] }} />)
    await waitFor(() => expect(menu(3)).toHaveFocus())
  })

  test('옮겨 간 행이 뒤이은 재조회에서 빠지면(함께 지워진 하위) 다음 후보로 다시 옮긴다', async () => {
    const view = render(<List groups={{ a: [1], b: [2, 3] }} />)
    confirm(1)
    view.rerender(<List groups={{ a: [], b: [2, 3] }} />)
    await waitFor(() => expect(menu(2)).toHaveFocus())
    view.rerender(<List groups={{ a: [], b: [3] }} />)
    await waitFor(() => expect(menu(3)).toHaveFocus())
  })

  test('옮긴 뒤 사용자가 키를 누르면 그만 지켜본다', async () => {
    const view = render(<List groups={{ a: [1], b: [2, 3] }} />)
    confirm(1)
    view.rerender(<List groups={{ a: [], b: [2, 3] }} />)
    await waitFor(() => expect(menu(2)).toHaveFocus())
    fireEvent.keyDown(menu(2), { key: 'Shift' })
    view.rerender(<List groups={{ a: [], b: [3] }} />)
    await nextFrames()
    expect(document.body).toHaveFocus()
  })

  test('적어 둔 후보가 모두 없으면(창 렌더링·전체 선택) 지운 자리에 온 행으로', async () => {
    const view = render(<List groups={{ a: [1, 2, 3] }} />)
    confirm(2, [1, 2, 3])
    view.rerender(<List groups={{ a: [11, 12, 13] }} />)
    await waitFor(() => expect(menu(12)).toHaveFocus())
  })

  test('함께 지우려던 행이 실패해 남으면 그 행으로', async () => {
    const view = render(<List groups={{ a: [1, 2] }} />)
    confirm(1, [1, 2])
    view.rerender(<List groups={{ a: [2] }} />)
    await waitFor(() => expect(menu(2)).toHaveFocus())
  })

  test('이웃 행으로 옮기면 그 행이 화면 안에 보이게 한다', async () => {
    const scrolled = spyScroll()
    const view = render(<List groups={BOTH} />)
    confirm(2)
    view.rerender(<List groups={{ a: [1], b: [3] }} />)
    await waitFor(() => expect(menu(1)).toHaveFocus())
    expect(scrolled).toEqual([{ key: 'WP-1', options: { block: 'nearest' } }])
  })

  test('후보가 없어 지운 자리에 온 행으로 갈 때도 그 행이 보이게 한다', async () => {
    const scrolled = spyScroll()
    const view = render(<List groups={{ a: [1, 2, 3] }} />)
    confirm(2, [1, 2, 3])
    view.rerender(<List groups={{ a: [11, 12, 13] }} />)
    await waitFor(() => expect(menu(12)).toHaveFocus())
    expect(scrolled).toEqual([{ key: 'WP-12', options: { block: 'nearest' } }])
  })

  test.each([
    ['휠', () => fireEvent.wheel(document.body)],
    ['스크롤 키', () => fireEvent.keyDown(menu(2), { key: 'PageDown' })],
  ])('기다리는 사이 사용자가 화면을 굴렸으면(%s) 초점만 옮기고 보던 자리는 그대로 둔다', async (_name, scroll) => {
    const scrolled = spyScroll()
    const view = render(<List groups={BOTH} />)
    confirm(2)
    scroll()
    view.rerender(<List groups={{ a: [1], b: [3] }} />)
    await waitFor(() => expect(menu(1)).toHaveFocus())
    expect(scrolled).toEqual([])
  })

  test('목록 요소로 갈 때는 스크롤하지 않는다', async () => {
    const scrolled = spyScroll()
    const view = render(<List groups={{ a: [1] }} keepRoot />)
    confirm(1)
    view.rerender(<List groups={{ a: [] }} keepRoot />)
    await waitFor(() => expect(screen.getByTestId('list')).toHaveFocus())
    expect(scrolled).toEqual([])
  })

  test('남은 행이 없으면 목록 요소로, 목록이 바뀌면 새 목록 요소로', async () => {
    const view = render(<List groups={{ a: [1] }} />)
    confirm(1)
    view.rerender(<List groups={{ a: [] }} />)
    await waitFor(() => expect(screen.getByTestId('empty')).toHaveFocus())
  })

  test('행이 다 빠져도 목록 요소가 남으면 그 요소로', async () => {
    const view = render(<List groups={{ a: [1] }} keepRoot />)
    confirm(1)
    view.rerender(<List groups={{ a: [] }} keepRoot />)
    await waitFor(() => expect(screen.getByTestId('list')).toHaveFocus())
  })

  test('확인 창에 초점이 있는 사이 행이 먼저 빠지면 창이 닫힌 뒤 이웃으로', async () => {
    const view = render(<List groups={BOTH} dialog />)
    confirm(1)
    act(() => screen.getByRole('button', { name: '확인' }).focus())
    view.rerender(<List groups={{ a: [2], b: [3] }} dialog />)
    await nextFrames()
    expect(screen.getByRole('button', { name: '확인' })).toHaveFocus()
    view.rerender(<List groups={{ a: [2], b: [3] }} />)
    await waitFor(() => expect(menu(2)).toHaveFocus())
  })

  // WP-3467 — 메뉴를 연 채 두 번 바꾸면 두 번째 확정 때 행은 이미 빠지고 origin 은 끊겨 있다.
  test('확정한 행이 이미 빠진 뒤 다시 불러도(메뉴를 연 채 두 번 바꿈) 처음 적은 이웃으로', async () => {
    // 묶음의 마지막 행을 빼야 갈린다 — 처음 적은 후보는 2, 후보를 새로 적었다면 첫 행 1, 지운 자리에 온 행은 4 다.
    const view = render(<List groups={{ a: [1, 2, 3], b: [4] }} dialog />)
    const origin = menu(3)
    confirm(3)
    act(() => screen.getByRole('button', { name: '확인' }).focus())
    view.rerender(<List groups={{ a: [1, 2], b: [4] }} dialog />)
    await nextFrames()
    act(() => api.current!(origin, []))
    view.rerender(<List groups={{ a: [1, 2], b: [4] }} />)
    await waitFor(() => expect(menu(2)).toHaveFocus())
  })

  // WP-3467 — 낙관적 패치 없는 일괄 변경: 재조회가 그 행을 다른 묶음에 새로 그리면 초점이 빠진다.
  test('행이 다른 묶음에 새로 그려져 초점을 잃으면 그 행으로, 그 뒤 빠지면 이웃으로', async () => {
    const calls = spyScroll()
    const view = render(<List groups={BOTH} />)
    confirm(1, [])
    view.rerender(<List groups={{ a: [2], b: [1, 3] }} />)
    await waitFor(() => expect(menu(1)).toHaveFocus())
    // 옮겨 간 행을 따라 화면을 굴리지 않는다.
    expect(calls).toEqual([])
    view.rerender(<List groups={{ a: [2], b: [3] }} />)
    await waitFor(() => expect(menu(2)).toHaveFocus())
  })

  // WP-3467 — modal 메뉴가 열린 채 바깥을 누르면 대상이 html 이다.
  test('메뉴 바깥을 눌러 닫은 것(대상 html)은 떠난 것으로 보지 않고 이웃으로', async () => {
    const view = render(<List groups={BOTH} />)
    confirm(1)
    fireEvent.pointerDown(document.documentElement)
    blur()
    view.rerender(<List groups={{ a: [2], b: [3] }} />)
    await waitFor(() => expect(menu(2)).toHaveFocus())
  })

  test('행이 아직 있으면 옮기지 않는다', async () => {
    const view = render(<List groups={BOTH} />)
    confirm(1)
    blur()
    view.rerender(<List groups={{ a: [1, 2], b: [3, 4] }} />)
    await nextFrames()
    expect(document.body).toHaveFocus()
  })

  test('기다리는 사이 사용자가 다른 단추로 옮기면 그대로 둔다', async () => {
    const view = render(<List groups={BOTH} />)
    confirm(1)
    act(() => screen.getByRole('button', { name: '바깥' }).focus())
    // 그 뒤 초점이 비어도 다시 끼어들지 않는다.
    blur()
    view.rerender(<List groups={{ a: [2], b: [3] }} />)
    await nextFrames()
    expect(document.body).toHaveFocus()
  })

  // 행이 남는 상태 변경 뒤 — 빈 칸을 눌러 초점이 빈 행이 창 렌더링으로 창 밖에 나가도 빠진 것으로 보지 않는다.
  test('기다리는 사이 사용자가 그 행을 누르면 그대로 둔다', async () => {
    const view = render(<List groups={BOTH} />)
    confirm(1)
    fireEvent.pointerDown(menu(1).closest('li')!)
    blur()
    view.rerender(<List groups={{ a: [2], b: [3] }} />)
    await nextFrames()
    expect(document.body).toHaveFocus()
  })

  test('기다리는 사이 사용자가 다른 곳을 누르면 그대로 둔다', async () => {
    const view = render(<List groups={BOTH} />)
    confirm(1)
    fireEvent.pointerDown(screen.getByRole('button', { name: '바깥' }))
    view.rerender(<List groups={{ a: [2], b: [3] }} />)
    await nextFrames()
    expect(document.body).toHaveFocus()
  })
})
