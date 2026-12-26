// 지운 행의 이웃으로 초점 옮기기(WP-3566) — 확인 창 닫힘과 삭제 결과의 순서·후보 고르기를 본다.
import { render, renderHook, screen } from '@testing-library/react'
import { describe, expect, test } from 'vitest'

import { useNeighborFocusAfterDelete } from './useNeighborFocusAfterDelete'

/** 행 목록과 추가 단추. plain 행은 메뉴 단추가 없는 읽기 전용 행(체크 상자만). add=false 면 추가 단추가 없는 목록. */
function setup({ ids = [1, 2, 3], plain = [] as number[], add = true } = {}) {
  render(
    <>
      <button data-mobile-sidebar-trigger>☰</button>
      <input aria-label="다른 곳" />
      <div>
        {add && <button data-focus-add>추가</button>}
        {ids.map((id) => (
          <div key={id} data-focus-row={`r-${id}`}>
            {plain.includes(id) ? <input type="checkbox" aria-label={`체크 ${id}`} /> : <button aria-haspopup="menu">메뉴 {id}</button>}
          </div>
        ))}
      </div>
    </>,
  )
  return renderHook(() => useNeighborFocusAfterDelete()).result.current
}

const menu = (id: number) => screen.getByRole('button', { name: `메뉴 ${id}` })
const closeEvent = () => new Event('closeautofocus', { cancelable: true })

/** 삭제 성공 → 창 닫힘 순서로 끝낸다. */
function deleteThenClose(focus: ReturnType<typeof setup>, key: string) {
  focus.begin(key).succeeded()
  const e = closeEvent()
  focus.onCloseAutoFocus(e)
  return e
}

describe('useNeighborFocusAfterDelete', () => {
  test('결과가 먼저 오면 창이 닫힐 때 다음 행의 메뉴 단추로 옮기고 기본 복귀를 막는다', () => {
    const e = deleteThenClose(setup(), 'r-2')
    expect(menu(3)).toHaveFocus()
    expect(e.defaultPrevented).toBe(true)
  })

  test('창이 먼저 닫히면 기본 복귀에 맡기고 결과가 올 때 옮긴다', () => {
    const focus = setup()
    const pending = focus.begin('r-2')
    const e = closeEvent()
    focus.onCloseAutoFocus(e)
    expect(e.defaultPrevented).toBe(false)
    menu(2).focus()
    pending.succeeded()
    expect(menu(3)).toHaveFocus()
  })

  test.each([
    { label: '마지막 행을 지우면 이전 행', ids: [1, 2], key: 'r-2', name: '메뉴 1' },
    { label: '하나뿐이면 추가 단추', ids: [1], key: 'r-1', name: '추가' },
  ])('마지막 행을 지우면 이전 행, 하나뿐이면 추가 단추로 옮긴다 — $label', ({ ids, key, name }) => {
    deleteThenClose(setup({ ids }), key)
    expect(screen.getByRole('button', { name })).toHaveFocus()
  })

  test('메뉴 단추가 없는 행이면 첫 조작 대상으로 옮긴다', () => {
    deleteThenClose(setup({ plain: [2] }), 'r-1')
    expect(screen.getByRole('checkbox', { name: '체크 2' })).toHaveFocus()
  })

  test('행이 화면에 없으면 ☰ 단추로 옮긴다', () => {
    const e = deleteThenClose(setup(), 'r-9')
    expect(screen.getByRole('button', { name: '☰' })).toHaveFocus()
    expect(e.defaultPrevented).toBe(true)
  })

  test('지우는 중 사용자가 다른 곳으로 옮겼으면 빼앗지 않는다', () => {
    const focus = setup()
    const pending = focus.begin('r-2')
    focus.onCloseAutoFocus(closeEvent())
    const other = screen.getByRole('textbox', { name: '다른 곳' })
    other.focus()
    pending.succeeded()
    expect(other).toHaveFocus()
  })

  test('실패하면 기억을 지워 창이 닫힐 때 기본 복귀에 맡긴다', () => {
    const focus = setup()
    focus.begin('r-2').failed()
    const e = closeEvent()
    focus.onCloseAutoFocus(e)
    expect(e.defaultPrevented).toBe(false)
    expect(document.body).toHaveFocus()
  })

  test('다른 행을 이어 지우면 앞 삭제의 늦은 결과는 무시한다', () => {
    const focus = setup()
    const first = focus.begin('r-1')
    focus.onCloseAutoFocus(closeEvent())
    const second = focus.begin('r-2')
    first.failed()
    first.succeeded()
    second.succeeded()
    focus.onCloseAutoFocus(closeEvent())
    expect(menu(3)).toHaveFocus()
  })

  test('앞서 지운 행이 아직 화면에 있어도 그 행으로는 옮기지 않는다', () => {
    const focus = setup()
    deleteThenClose(focus, 'r-2')
    deleteThenClose(focus, 'r-3')
    expect(menu(1)).toHaveFocus()
  })

  test('행이 하나뿐이면 목록 밖 후보로 간다', () => {
    render(<button>밖</button>)
    const outside = screen.getByRole('button', { name: '밖' })
    const focus = setup({ ids: [1], add: false })
    focus.begin('r-1', outside).succeeded()
    const e = closeEvent()
    focus.onCloseAutoFocus(e)
    expect(outside).toHaveFocus()
    expect(e.defaultPrevented).toBe(true)
  })

  test('이웃 행이 있으면 목록 밖 후보로 가지 않는다', () => {
    render(<button>밖</button>)
    const focus = setup({ ids: [1, 2], add: false })
    focus.begin('r-1', screen.getByRole('button', { name: '밖' })).succeeded()
    focus.onCloseAutoFocus(closeEvent())
    expect(menu(2)).toHaveFocus()
  })

  test('창을 취소하면 넘긴 행의 메뉴 단추로 돌아간다', () => {
    const focus = setup()
    const e = closeEvent()
    focus.onCloseAutoFocus(e, 'r-2')
    expect(menu(2)).toHaveFocus()
    expect(e.defaultPrevented).toBe(true)
  })

  test('화면을 떠난 뒤 늦게 불린 창 닫힘은 다른 화면의 ☰ 로 초점을 옮기지 않는다', () => {
    render(<button data-mobile-sidebar-trigger>다른 화면 ☰</button>)
    const { result, unmount } = renderHook(() => useNeighborFocusAfterDelete())
    unmount()
    result.current.onCloseAutoFocus(closeEvent(), 'r-1')
    expect(document.body).toHaveFocus()
  })
})
