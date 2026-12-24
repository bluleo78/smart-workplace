// 이슈 삭제 확정 뒤 이웃 행으로 초점을 옮기는 훅(WP-3378) — 작은 목록으로 후보 순서·대기·중단 조건을 본다.
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { useEffect, useState } from 'react'
import { describe, expect, test } from 'vitest'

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

  test('기다리는 사이 사용자가 다른 곳을 누르면 그대로 둔다', async () => {
    const view = render(<List groups={BOTH} />)
    confirm(1)
    fireEvent.pointerDown(screen.getByRole('button', { name: '바깥' }))
    view.rerender(<List groups={{ a: [2], b: [3] }} />)
    await nextFrames()
    expect(document.body).toHaveFocus()
  })
})
