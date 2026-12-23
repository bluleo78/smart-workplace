// 슬래시 메뉴가 활성 항목 id 를 알리는지 검증(WP-3256) — 편집 영역 aria-activedescendant 가 이 값을 그대로 쓴다.
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { createRef } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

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
  return { press, last, command, onPopupChange, update }
}

/** jsdom 의 MouseEvent 에는 movementX·Y 가 없어 직접 단다. */
function mouseMove(el: Element, movementX: number, movementY = 0) {
  const event = new MouseEvent('mousemove', { bubbles: true })
  Object.defineProperties(event, { movementX: { value: movementX }, movementY: { value: movementY } })
  fireEvent(el, event)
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

  it('표 크기 선택은 grid → row → gridcell 이고 고른 크기의 끝 칸만 선택으로 표시한다', () => {
    const { press, last } = setup()
    press('Enter')
    const grid = screen.getByRole('grid')
    const rows = Array.from(grid.children)
    expect(rows.map((r) => r.getAttribute('role'))).toEqual(Array(5).fill('row'))
    for (const row of rows) expect(within(row as HTMLElement).getAllByRole('gridcell')).toHaveLength(8)
    const selected = () => within(grid).getAllByRole('gridcell', { selected: true })
    expect(selected().map((c) => c.getAttribute('aria-label'))).toEqual(['3 × 3'])
    expect(selected()[0].id).toBe(last().activeId)
    press('ArrowRight')
    expect(selected().map((c) => c.getAttribute('aria-label'))).toEqual(['3 × 4'])
  })

  it('맞는 명령이 없으면 알림 영역에 안내를 채우고, 생기면 비운다', async () => {
    const { press, update } = setup()
    const status = screen.getByRole('status')
    expect(status.textContent).toBe('')
    update([])
    await waitFor(() => expect(status.textContent).toBe('일치하는 명령이 없습니다'))
    // listbox 의 자식은 option/group 뿐이어야 하므로 알림 영역은 밖에 둔다.
    expect(screen.getByRole('listbox').contains(status)).toBe(false)
    update(ALL)
    expect(status.textContent).toBe('')
    update([])
    expect(status.textContent).toBe('')
    await waitFor(() => expect(status.textContent).toBe('일치하는 명령이 없습니다'))
    update(ALL)
    press('Enter')
    expect(screen.getByRole('grid')).toBeTruthy()
    expect(screen.getByRole('status')).toBe(status)
  })

  it('처음부터 맞는 명령이 없는 채로 열려도 알린다', async () => {
    setup([])
    const status = screen.getByRole('status')
    expect(status.textContent).toBe('')
    await waitFor(() => expect(status.textContent).toBe('일치하는 명령이 없습니다'))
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

describe('WikiSlashMenu 고른 항목 스크롤', () => {
  // jsdom 은 레이아웃이 없어 위치를 흉내 낸다 — 목록 높이 40, 항목은 한 칸 40 씩 쌓이고 목록 스크롤만큼 올라간다.
  const ROW = 40
  // 첫 항목 위에 붙은 그룹 제목의 높이 — 제목이 맨 위인 목록을 흉내 낼 때만 준다.
  let titleHeight = 0

  beforeEach(() => {
    titleHeight = 0
    vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (this: Element) {
      const list = this.closest('[role="listbox"]')
      let top = 0
      if (list && list !== this) {
        const index = Array.from(list.querySelectorAll('[role="option"]')).indexOf(this)
        top = titleHeight + index * ROW - list.scrollTop
      }
      return DOMRect.fromRect({ y: top, height: ROW })
    })
  })
  afterEach(() => {
    vi.restoreAllMocks()
  })

  const scrollTop = () => screen.getByRole('listbox').scrollTop
  const selectedIndex = () => screen.getAllByRole('option').findIndex((o) => o.getAttribute('aria-selected') === 'true')

  it('화살표로 옮기면 고른 항목이 보이게 목록만 스크롤하고, 첫 항목이면 맨 위로 간다', () => {
    const { press } = setup()
    press('ArrowDown')
    press('ArrowDown')
    expect(scrollTop()).toBe(2 * ROW)
    press('ArrowUp')
    expect(scrollTop()).toBe(ROW)
    press('ArrowUp')
    expect(scrollTop()).toBe(0)
    press('ArrowUp') // 첫 항목에서 위로 — 끝 항목
    expect(scrollTop()).toBe((ALL.length - 1) * ROW)
    press('ArrowDown')
    expect(scrollTop()).toBe(0)
  })

  it('그룹 제목이 맨 위인 목록에서 첫 항목으로 돌아오면 제목까지 보이게 맨 위로 간다', () => {
    // 표 셀 안에서 연 메뉴처럼 삽입 항목이 없으면 「서식」 제목이 맨 위다.
    titleHeight = 24
    const { press } = setup(ALL.filter((item) => item.kind !== 'insert'))
    press('ArrowUp') // 첫 항목에서 위로 — 끝 항목
    expect(scrollTop()).toBeGreaterThan(titleHeight)
    press('ArrowDown')
    expect(selectedIndex()).toBe(0)
    expect(scrollTop()).toBe(0)
  })

  it('이미 고른 항목 위에서 마우스가 움직여도 다음 화살표 이동은 스크롤한다', () => {
    const { press } = setup()
    mouseMove(screen.getAllByRole('option')[0], 3)
    press('ArrowDown')
    expect(scrollTop()).toBe(ROW)
  })

  it('내려간 채 검색어로 목록이 바뀌면 첫 항목이 보인다', () => {
    const { press, update } = setup()
    press('ArrowDown')
    press('ArrowDown')
    update(ALL.slice(3))
    expect(scrollTop()).toBe(0)
  })

  it('고르던 항목이 새 목록의 첫 항목이 돼도 맨 위로 간다', () => {
    const { press, update } = setup()
    press('ArrowDown')
    expect(scrollTop()).toBe(ROW)
    update(ALL.slice(1))
    expect(scrollTop()).toBe(0)
  })

  it('표 크기에서 Escape 로 돌아온 목록에서도 고른 항목을 따라간다', () => {
    const { press } = setup()
    press('Enter')
    press('Escape')
    press('ArrowUp')
    expect(scrollTop()).toBe((ALL.length - 1) * ROW)
  })

  it('마우스로 고른 뒤 키 입력 없이 검색어가 바뀌어도(한글 조합) 첫 항목이 보이고 멈춘 포인터를 무시한다', () => {
    const { press, update } = setup()
    press('ArrowUp') // 끝까지 내려간 상태
    mouseMove(screen.getAllByRole('option')[5], 3)
    expect(scrollTop()).toBe((ALL.length - 1) * ROW)
    update(ALL.slice(3))
    expect(scrollTop()).toBe(0)
    fireEvent.mouseEnter(screen.getAllByRole('option')[2])
    expect(selectedIndex()).toBe(0)
  })

  it('마우스로 고르는 순간 검색어로 목록이 바뀌어도 첫 항목이 보인다', () => {
    const { press, update } = setup()
    press('ArrowUp') // 끝까지 내려간 상태
    act(() => {
      mouseMove(screen.getAllByRole('option')[5], 3)
      update(ALL.slice(3))
    })
    expect(selectedIndex()).toBe(0)
    expect(scrollTop()).toBe(0)
  })

  it('굴려서 고른 항목이 가려지면 가장 가까운 보이는 항목을 고르고, 절반 넘게 보이면 그대로 둔다', () => {
    const { press } = setup()
    const scrollTo = (top: number) => {
      const list = screen.getByRole('listbox')
      list.scrollTop = top
      fireEvent.scroll(list)
    }
    scrollTo(15) // 첫 항목이 조금 잘림
    expect(selectedIndex()).toBe(0)
    scrollTo(5 * ROW)
    expect(selectedIndex()).toBe(5)
    expect(scrollTop()).toBe(5 * ROW) // 굴린 자리를 되돌리지 않는다.
    scrollTo(2 * ROW)
    expect(selectedIndex()).toBe(2)
    press('ArrowDown')
    expect(scrollTop()).toBe(3 * ROW)
  })

  it('화살표로 옮긴 뒤 멈춘 마우스 밑 「표」를 눌렀다가 Escape 로 돌아오면 누른 항목이 골라져 있다', () => {
    const { press } = setup()
    press('ArrowDown')
    fireEvent.click(screen.getByTestId('wiki-slash-option-table'))
    expect(screen.getByRole('grid')).toBeTruthy()
    press('Escape')
    expect(selectedIndex()).toBe(0)
    press('ArrowDown')
    expect(scrollTop()).toBe(ROW)
  })

  it('마우스로 고르면 스크롤하지 않고, 움직이지 않은 mousemove 는 고르지 않는다', () => {
    const { press } = setup()
    const options = screen.getAllByRole('option')
    mouseMove(options[3], 0) // 목록이 스크롤돼 멈춘 마우스 밑에 항목이 온 경우
    expect(selectedIndex()).toBe(0)
    mouseMove(options[3], 3)
    expect(selectedIndex()).toBe(3)
    expect(scrollTop()).toBe(0)
    press('ArrowDown')
    expect(scrollTop()).toBe(4 * ROW)
  })
})

// 표 크기 그리드는 「표」를 고른 자리에 뜨므로 멈춘 마우스 밑에 칸이 나타날 수 있다.
describe('WikiSlashMenu 표 크기와 마우스 (WP-3329)', () => {
  const cell = (name: string) => screen.getByRole('gridcell', { name })

  it('멈춘 마우스 밑에 칸이 나타나도 3 × 3 이고 Enter 로 3 × 3 표를 넣는다', () => {
    const { press, last, command } = setup()
    press('Enter')
    fireEvent.mouseEnter(cell('5 × 7'))
    mouseMove(cell('5 × 7'), 0) // 움직이지 않았는데 브라우저가 내는 mousemove
    expect(cellLabel(last())).toBe('3 × 3')
    press('Enter')
    expect(command).toHaveBeenCalledWith(expect.objectContaining({ key: 'table', rows: 3, cols: 3 }))
  })

  it('마우스가 가로로든 세로로든 움직이면 그 칸의 크기를 고른다', () => {
    const { press, last } = setup()
    press('Enter')
    mouseMove(cell('5 × 7'), 3)
    expect(cellLabel(last())).toBe('5 × 7')
    mouseMove(cell('2 × 7'), 0, -3)
    expect(cellLabel(last())).toBe('2 × 7')
  })

  it('화살표로 바꾼 크기를 멈춘 마우스가 되돌리지 않는다', () => {
    const { press, last } = setup()
    press('Enter')
    press('ArrowRight')
    fireEvent.mouseEnter(cell('5 × 7'))
    expect(cellLabel(last())).toBe('3 × 4')
  })

  it('마우스로 표를 눌러 열어도 움직이기 전에는 3 × 3 이고, 그대로 누르면 마우스 밑 칸의 크기가 들어간다', () => {
    const { last, command } = setup()
    const table = screen.getAllByRole('option')[0]
    mouseMove(table, 3)
    fireEvent.click(table)
    fireEvent.mouseEnter(cell('1 × 5'))
    expect(cellLabel(last())).toBe('3 × 3')
    // 고른 칸이 아닌 칸은 마우스 밑에 있을 때 테두리로 드러난다.
    expect(cell('1 × 5').className).toContain('hover:ring-1')
    expect(cell('3 × 3').className).not.toContain('hover:ring-1')
    fireEvent.click(cell('1 × 5'))
    expect(command).toHaveBeenLastCalledWith(expect.objectContaining({ key: 'table', rows: 1, cols: 5 }))
  })

  // detail 0(보조기술·키보드의 클릭)은 위 테스트들의 fireEvent.click 기본값이 지킨다.
  it('「표」 더블클릭의 두 번째 클릭은 칸을 확정하지 않고, 그 뒤 한 번 누르면 들어간다 (WP-3346)', () => {
    const { last, command } = setup()
    fireEvent.click(screen.getAllByRole('option')[0], { detail: 1 })
    fireEvent.click(cell('1 × 5'), { detail: 2 })
    fireEvent.click(cell('1 × 5'), { detail: 3 })
    expect(command).not.toHaveBeenCalled()
    expect(cellLabel(last())).toBe('3 × 3')
    fireEvent.click(cell('1 × 5'), { detail: 1 })
    expect(command).toHaveBeenCalledTimes(1)
    expect(command).toHaveBeenCalledWith(expect.objectContaining({ key: 'table', rows: 1, cols: 5 }))
  })

  it('크기 선택 중에는 이어진 누름만 막고, 새로 누르기 시작한 뒤의 더블클릭은 막지 않는다 (WP-3346)', () => {
    setup()
    fireEvent.click(screen.getAllByRole('option')[0], { detail: 1 })
    // fireEvent 는 기본 동작이 막히면 false 를 돌려준다.
    expect(fireEvent.mouseDown(document.body, { detail: 2 })).toBe(false)
    // 바깥을 새로 더블클릭 — 첫 누름과 두 번째 누름 모두 그대로 둔다.
    expect(fireEvent.mouseDown(document.body, { detail: 1 })).toBe(true)
    expect(fireEvent.mouseDown(document.body, { detail: 2 })).toBe(true)
  })
})
