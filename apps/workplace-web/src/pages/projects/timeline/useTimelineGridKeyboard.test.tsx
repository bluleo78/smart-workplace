import type { IApi } from '@svar-ui/react-gantt'
import { fireEvent, renderHook } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { useTimelineGridKeyboard } from './useTimelineGridKeyboard'

// SVAR 표의 뼈대만 흉내 낸다 — `.wx-layout > .wx-table-box · .wx-chart`. SVAR 는 이 위쪽에서 키를 받으므로 바깥까지 전파되는지 본다.
function setup() {
  const outer = document.createElement('div')
  outer.innerHTML = `
    <div class="root"><div class="wx-layout">
      <div class="wx-table-box" role="treegrid" tabindex="-1">
        <div class="inside" tabindex="-1"></div><input /><textarea></textarea><div contenteditable="true"></div>
      </div>
      <div class="wx-chart" tabindex="-1"></div>
    </div></div>`
  document.body.appendChild(outer)
  const root = outer.querySelector<HTMLDivElement>('.root')!
  // jsdom 은 isContentEditable 을 구현하지 않아 브라우저 값을 직접 준다.
  Object.defineProperty(root.querySelector('[contenteditable]'), 'isContentEditable', { value: true })
  const api = { getState: () => ({ _tasks: [{ id: 1 }] }) } as unknown as IApi
  renderHook(() => useTimelineGridKeyboard({ current: root }, { current: api }, vi.fn()))
  const svar = vi.fn()
  outer.addEventListener('keydown', svar)
  return { root, svar, el: (selector: string) => root.querySelector<HTMLElement>(selector)! }
}

afterEach(() => {
  document.body.innerHTML = ''
})

describe('useTimelineGridKeyboard — 표 안의 다른 대상', () => {
  it('표(wx-table-box)와 그 안에서 온 삭제·편집 단축키는 SVAR 에 닿지 않는다', () => {
    const { el, svar } = setup()
    for (const selector of ['.wx-table-box', '.inside']) {
      expect(fireEvent.keyDown(el(selector), { key: 'Backspace' })).toBe(false)
      expect(fireEvent.keyDown(el(selector), { key: 'в', code: 'KeyD', ctrlKey: true })).toBe(false)
      expect(fireEvent.keyDown(el(selector), { key: 'x', metaKey: true })).toBe(false)
    }
    expect(svar).not.toHaveBeenCalled()
  })
  it('차트(wx-chart)에서 온 삭제·편집 단축키도 SVAR 에 닿지 않는다', () => {
    const { el, svar } = setup()
    expect(fireEvent.keyDown(el('.wx-chart'), { key: 'Backspace' })).toBe(false)
    expect(fireEvent.keyDown(el('.wx-chart'), { key: 'd', code: 'KeyD', ctrlKey: true })).toBe(false)
    expect(fireEvent.keyDown(el('.wx-chart'), { key: 'v', metaKey: true })).toBe(false)
    expect(svar).not.toHaveBeenCalled()
  })
  it('표·차트·표 뿌리에서 온 ↑↓ 와 수식 키 Backspace 는 SVAR 에 닿지 않는다', () => {
    const { el, svar } = setup()
    for (const selector of ['.wx-layout', '.wx-table-box', '.inside', '.wx-chart']) {
      for (const mods of [{}, { ctrlKey: true }, { metaKey: true }, { altKey: true }, { shiftKey: true }]) {
        for (const key of ['ArrowUp', 'ArrowDown']) {
          expect(fireEvent.keyDown(el(selector), { key, ...mods })).toBe(false)
        }
        expect(fireEvent.keyDown(el(selector), { key: 'Backspace', ...mods })).toBe(false)
      }
    }
    expect(svar).not.toHaveBeenCalled()
  })
  it('Alt·⌘·Ctrl + ←→ 는 SVAR 에 닿지 않되 브라우저 기본 동작은 남긴다', () => {
    const { el, svar } = setup()
    for (const selector of ['.wx-table-box', '.wx-chart']) {
      for (const mods of [{ ctrlKey: true }, { metaKey: true }, { altKey: true }]) {
        expect(fireEvent.keyDown(el(selector), { key: 'ArrowLeft', ...mods })).toBe(true)
      }
    }
    expect(svar).not.toHaveBeenCalled()
  })
  it('다른 키와 입력 칸의 키는 손대지 않는다', () => {
    const { el, svar } = setup()
    expect(fireEvent.keyDown(el('.wx-table-box'), { key: 'a' })).toBe(true)
    for (const selector of ['input', 'textarea', '[contenteditable]']) {
      expect(fireEvent.keyDown(el(selector), { key: 'Backspace' })).toBe(true)
    }
    expect(svar).toHaveBeenCalledTimes(4)
  })
})
