// 슬래시 메뉴가 활성 항목 id 를 알리는지 검증(WP-3256) — 편집 영역 aria-activedescendant 가 이 값을 그대로 쓴다.
import { act, render, screen } from '@testing-library/react'
import { createRef } from 'react'
import { describe, expect, it, vi } from 'vitest'

import { WikiSlashMenu, type WikiSlashMenuHandle, type WikiSlashPopupState } from './WikiSlashMenu'
import { filterSlashItems } from './wikiSlashSuggestion'

// 서식·AI 그룹까지 포함한 전체 항목. 첫 항목은 '표'다.
const ALL = filterSlashItems('', { inTable: false, aiEnabled: true })

function setup(items = ALL) {
  const ref = createRef<WikiSlashMenuHandle>()
  const onPopupChange = vi.fn<(state: WikiSlashPopupState) => void>()
  const command = vi.fn()
  const view = render(<WikiSlashMenu ref={ref} items={items} command={command} onPopupChange={onPopupChange} />)
  const press = (key: string) =>
    act(() => {
      ref.current!.onKeyDown({ event: new KeyboardEvent('keydown', { key }) })
    })
  const last = () => onPopupChange.mock.lastCall![0]
  /** 검색어나 노트가 바뀌어 항목이 새로 온 것처럼 다시 그린다. */
  const update = (next: typeof ALL, onChange = onPopupChange) =>
    view.rerender(<WikiSlashMenu ref={ref} items={next} command={command} onPopupChange={onChange} />)
  return { press, last, onPopupChange, update }
}

// 지금 알린 칸의 이름표(예: "3 × 4").
const cellLabel = (state: WikiSlashPopupState) => document.getElementById(state.activeId!)?.getAttribute('aria-label')

describe('WikiSlashMenu 활성 항목 알림', () => {
  it('처음 그리면 listbox id 와 첫 option id 를 알린다', () => {
    const { last } = setup()
    const listbox = screen.getByRole('listbox')
    const options = screen.getAllByRole('option')
    expect(listbox.id).not.toBe('')
    expect(options[0].id).not.toBe('')
    expect(last()).toEqual({ kind: 'listbox', popupId: listbox.id, activeId: options[0].id })
  })

  it('ArrowDown 이면 둘째 option id 를 알린다', () => {
    const { press, last } = setup()
    press('ArrowDown')
    const second = screen.getAllByRole('option')[1]
    expect(last().activeId).toBe(second.id)
    expect(second.getAttribute('aria-selected')).toBe('true')
  })

  it('모든 option id 가 서로 다르다', () => {
    setup()
    const options = screen.getAllByRole('option')
    expect(options).toHaveLength(ALL.length)
    expect(new Set(options.map((o) => o.id)).size).toBe(options.length)
  })

  it('끝 항목을 고른 채 항목이 줄면 화면에 있는 option 만 알린다', () => {
    const { press, update } = setup()
    press('ArrowUp') // 끝 항목
    const seen: boolean[] = []
    const onPopupChange = vi.fn((state: WikiSlashPopupState) => {
      seen.push(state.activeId === null || document.getElementById(state.activeId) !== null)
    })
    update(ALL.slice(0, 2), onPopupChange)
    expect(seen.length).toBeGreaterThan(0)
    expect(seen.every(Boolean)).toBe(true)
    // 옛 순번의 항목이나 '고른 것 없음'을 거치지 않고 바로 첫 항목을 알린다.
    const first = screen.getAllByRole('option')[0].id
    expect(onPopupChange.mock.calls.every(([state]) => state.activeId === first)).toBe(true)
  })

  it('검색어로 목록이 바뀌면 옛 순번을 거치지 않고 바로 첫 항목을 알린다', () => {
    const { press, update, onPopupChange } = setup()
    press('ArrowDown')
    press('ArrowDown')
    onPopupChange.mockClear()
    update(ALL.slice(3))
    const first = screen.getAllByRole('option')[0].id
    expect(onPopupChange.mock.calls.map(([state]) => state.activeId)).toEqual([first])
  })

  it('같은 목록이 새 배열로 와도 고른 항목과 표 크기가 그대로다', () => {
    // 다른 사람이 같은 노트의 앞쪽을 고치면 검색어가 그대로여도 새 배열이 온다.
    const { press, last, update } = setup()
    press('ArrowDown')
    update([...ALL])
    expect(screen.getAllByRole('option')[1].getAttribute('aria-selected')).toBe('true')
    press('ArrowUp')
    press('Enter')
    press('ArrowRight')
    update([...ALL])
    expect(cellLabel(last())).toBe('3 × 4')
  })

  it('항목이 없으면 activeId 가 null 이고 popupId 는 listbox id 다', () => {
    const { last } = setup([])
    expect(last()).toEqual({ kind: 'listbox', popupId: screen.getByRole('listbox').id, activeId: null })
  })

  it('표를 고르면 grid 와 칸을 알리고 Escape 면 listbox 로 돌아온다', () => {
    const { press, last } = setup()
    press('Enter')
    expect(last().kind).toBe('grid')
    expect(last().popupId).toBe(screen.getByRole('grid').id)
    expect(cellLabel(last())).toBe('3 × 3')
    press('ArrowRight')
    expect(cellLabel(last())).toBe('3 × 4')
    press('Escape')
    expect(last()).toEqual({
      kind: 'listbox',
      popupId: screen.getByRole('listbox').id,
      activeId: screen.getAllByRole('option')[0].id,
    })
  })

  it('메뉴 둘을 함께 그려도 겹치는 id 가 없고, 그룹 제목은 자기 메뉴 안의 것을 가리킨다', () => {
    setup()
    setup()
    const ids = Array.from(document.querySelectorAll('[id]'), (el) => el.id)
    expect(new Set(ids).size).toBe(ids.length)
    for (const menu of screen.getAllByRole('listbox')) {
      const groups = Array.from(menu.querySelectorAll('[role="group"]'))
      expect(groups).toHaveLength(2)
      for (const group of groups) {
        const title = document.getElementById(group.getAttribute('aria-labelledby')!)
        expect(group.contains(title)).toBe(true)
      }
    }
  })
})
