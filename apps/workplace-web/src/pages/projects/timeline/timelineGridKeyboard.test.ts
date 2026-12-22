import { describe, expect, it } from 'vitest'

import { gridKeyAction, isEditKey, isNoEpicRowId, parseRowId } from './timelineGridKeyboard'

// 키 입력 흉내 — 수식 키는 기본 false.
const k = (key: string, mods: Partial<Record<'ctrlKey' | 'metaKey' | 'altKey' | 'shiftKey', boolean>> = {}) => ({
  key,
  ctrlKey: false,
  metaKey: false,
  altKey: false,
  shiftKey: false,
  ...mods,
})
const size = { rows: 3, cols: 3 }
const act = (key: string, row: number, col: number, mods?: Parameters<typeof k>[1]) =>
  gridKeyAction(k(key, mods), { row, col }, size)
const move = (row: number, col: number) => ({ type: 'move', to: { row, col } })
const block = { type: 'block' }

describe('gridKeyAction — 셀', () => {
  it('↑↓ 는 같은 열의 위아래 행, 첫 행 ↑ 는 열 이름, 마지막 행 ↓ 는 삼킨다', () => {
    expect(act('ArrowDown', 0, 0)).toEqual(move(1, 0))
    expect(act('ArrowUp', 2, 1)).toEqual(move(1, 1))
    expect(act('ArrowUp', 0, 0)).toEqual(move(-1, 0))
    expect(act('ArrowDown', 2, 0)).toEqual(block)
  })
  it('←→ 는 열을 옮기고 끝에서는 삼킨다', () => {
    expect(act('ArrowRight', 1, 0)).toEqual(move(1, 1))
    expect(act('ArrowLeft', 1, 2)).toEqual(move(1, 1))
    expect(act('ArrowLeft', 1, 0)).toEqual(block)
    expect(act('ArrowRight', 1, 2)).toEqual(block)
  })
  it('Home/End 는 첫·끝 열, Ctrl 을 함께 누르면 첫·끝 행', () => {
    expect(act('Home', 1, 2)).toEqual(move(1, 0))
    expect(act('End', 1, 0)).toEqual(move(1, 2))
    expect(act('Home', 2, 1, { ctrlKey: true })).toEqual(move(0, 1))
    expect(act('End', 0, 1, { ctrlKey: true })).toEqual(move(2, 1))
  })
  it('Enter 는 실행, Space 는 접기·펼치기', () => {
    expect(act('Enter', 1, 0)).toEqual({ type: 'activate' })
    expect(act(' ', 1, 0)).toEqual({ type: 'toggle' })
    expect(act(' ', 1, 0, { shiftKey: true })).toEqual(block)
  })
  it('수식 키+Enter 는 삼킨다 — SVAR 가 맨 Enter 로 받아 행을 접고 편다', () => {
    for (const mods of [{ shiftKey: true }, { ctrlKey: true }, { metaKey: true }, { altKey: true }])
      expect(act('Enter', 1, 0, mods)).toEqual(block)
  })
  it('SVAR 편집 단축키와 Shift+방향키는 삼킨다', () => {
    expect(act('Backspace', 1, 0)).toEqual(block)
    expect(act('Delete', 1, 0)).toEqual(block)
    for (const key of ['d', 'x', 'v', 'D']) {
      expect(act(key, 1, 0, { ctrlKey: true })).toEqual(block)
      expect(act(key, 1, 0, { metaKey: true })).toEqual(block)
    }
    for (const key of ['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight']) {
      expect(act(key, 1, 1, { shiftKey: true })).toEqual(block)
    }
  })
  it('Backspace 는 어떤 수식 키를 함께 눌러도 삼킨다', () => {
    for (const mod of ['ctrlKey', 'metaKey', 'altKey', 'shiftKey'] as const) {
      expect(act('Backspace', 1, 0, { [mod]: true })).toEqual(block)
      expect(act('Backspace', -1, 0, { [mod]: true })).toEqual(block)
    }
  })
  it('수식 키를 함께 누른 ↑↓ 는 셀·열 이름에서 삼킨다', () => {
    for (const mod of ['ctrlKey', 'metaKey', 'altKey', 'shiftKey'] as const) {
      for (const key of ['ArrowUp', 'ArrowDown']) {
        expect(act(key, 1, 1, { [mod]: true })).toEqual(block)
        expect(act(key, -1, 1, { [mod]: true })).toEqual(block)
      }
    }
  })
  it('Alt·⌘·Ctrl + ←→ 는 SVAR 에만 숨기고 브라우저에 맡긴다', () => {
    for (const mod of ['ctrlKey', 'metaKey', 'altKey'] as const) {
      for (const key of ['ArrowLeft', 'ArrowRight']) {
        expect(act(key, 1, 1, { [mod]: true })).toEqual({ type: 'native' })
        expect(act(key, -1, 1, { [mod]: true })).toEqual({ type: 'native' })
      }
    }
  })
  it('셀의 Tab·Shift+Tab 은 표 셀을 벗어난다', () => {
    expect(act('Tab', 1, 0)).toEqual({ type: 'leave' })
    expect(act('Tab', 1, 0, { shiftKey: true })).toEqual({ type: 'leave' })
    expect(act('Tab', -1, 0)).toBeNull()
    expect(act('Tab', 1, 0, { ctrlKey: true })).toBeNull()
  })
  it('그 밖의 키와 Alt·⌘ 조합은 손대지 않는다', () => {
    for (const key of ['PageUp', 'PageDown', 'a', 'd']) expect(act(key, 1, 0)).toBeNull()
    expect(act('c', 1, 1, { ctrlKey: true })).toBeNull()
  })
})

describe('gridKeyAction — 열 이름', () => {
  it('↓ 는 첫 행, 행이 없으면 삼킨다', () => {
    expect(act('ArrowDown', -1, 2)).toEqual(move(0, 2))
    expect(gridKeyAction(k('ArrowDown'), { row: -1, col: 0 }, { rows: 0, cols: 3 })).toEqual(block)
  })
  it('↑ 는 삼키고 ←→ 는 열 이름 사이를 옮긴다', () => {
    expect(act('ArrowUp', -1, 0)).toEqual(block)
    expect(act('ArrowRight', -1, 0)).toEqual(move(-1, 1))
    expect(act('ArrowLeft', -1, 1)).toEqual(move(-1, 0))
    expect(act('ArrowLeft', -1, 0)).toEqual(block)
    expect(act('ArrowRight', -1, 2)).toEqual(block)
  })
  it('Enter·Space·그 밖은 SVAR 에 맡긴다', () => {
    for (const key of ['Enter', ' ', 'Home', 'a']) expect(act(key, -1, 0)).toBeNull()
  })
})

describe('SVAR 편집 단축키 — 셀 밖과 다른 자판', () => {
  const coded = (key: string, code: string, mods?: Parameters<typeof k>[1]) => ({ ...k(key, mods), code })

  it('자판 배열이 달라도 물리 키(code)가 D·X·V 면 삼킨다', () => {
    for (const [key, code] of [['в', 'KeyD'], ['e', 'KeyD'], ['ч', 'KeyX'], ['м', 'KeyV']]) {
      expect(gridKeyAction(coded(key, code, { ctrlKey: true }), { row: 1, col: 0 }, size)).toEqual(block)
      expect(gridKeyAction(coded(key, code, { metaKey: true }), { row: -1, col: 0 }, size)).toEqual(block)
    }
  })
  it('Alt 조합은 물리 키가 같아도 손대지 않는다', () => {
    expect(gridKeyAction(coded('d', 'KeyD', { ctrlKey: true, altKey: true }), { row: 1, col: 0 }, size)).toBeNull()
  })
  it('열 이름에서도 삭제·편집 단축키는 삼킨다', () => {
    for (const key of ['Backspace', 'Delete']) expect(act(key, -1, 0)).toEqual(block)
    for (const key of ['d', 'x', 'v']) expect(act(key, -1, 0, { ctrlKey: true })).toEqual(block)
  })
  it('표 뿌리에서 가려낼 편집 키 판정', () => {
    expect(isEditKey(k('Delete'))).toBe(true)
    expect(isEditKey(k('Backspace'))).toBe(true)
    expect(isEditKey(coded('в', 'KeyD', { ctrlKey: true }))).toBe(true)
    expect(isEditKey(k('v', { metaKey: true }))).toBe(true)
    expect(isEditKey(k('d'))).toBe(false)
    expect(isEditKey(k('Delete', { altKey: true }))).toBe(false)
    expect(isEditKey(k('Delete', { metaKey: true }))).toBe(false)
    expect(isEditKey(k('Backspace', { altKey: true }))).toBe(true)
    expect(isEditKey(k('Backspace', { metaKey: true }))).toBe(true)
    expect(isEditKey(k('ArrowDown'))).toBe(false)
  })
})

describe('행 id', () => {
  it('DOM 의 data-row-id 를 SVAR task id 로 되돌린다', () => {
    expect(parseRowId(':group-no-epic')).toBe('group-no-epic')
    expect(parseRowId(':undated-13')).toBe('undated-13')
    expect(parseRowId('12')).toBe(12)
  })
  it('에픽 없음 그룹만 가려낸다(막대 없는 요약 포함)', () => {
    expect(isNoEpicRowId('group-no-epic')).toBe(true)
    expect(isNoEpicRowId('group-no-epic-nobar')).toBe(true)
    expect(isNoEpicRowId('group-epic-4')).toBe(false)
    expect(isNoEpicRowId(12)).toBe(false)
  })
})
