// @vitest-environment jsdom
// WP-3641 — 글자 고치기가 동료 편집으로 끝나면, 편집기를 다시 쓰겠다는 키를 누를 때만 포커스를 돌려준다.
import type { EditorView } from '@tiptap/pm/view'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { stopReturnKeyWait, waitForReturnKey } from './wikiReturnKey'

describe('편집기로 돌아올 키 기다리기', () => {
  const run = vi.fn()
  // 기다림은 편집기를 구분하는 열쇠로만 쓴다
  const view = {} as EditorView
  const otherView = {} as EditorView
  /** 문서에 키를 보내고 기본 동작이 막혔는지 돌려준다. */
  const press = (key: string, init: KeyboardEventInit = {}) => {
    const e = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...init })
    document.body.dispatchEvent(e)
    return e.defaultPrevented
  }

  beforeEach(() => {
    run.mockClear()
  })
  afterEach(() => {
    stopReturnKeyWait(view)
    stopReturnKeyWait(otherView)
    vi.useRealTimers()
    vi.restoreAllMocks()
  })

  it('시간이 아무리 지나도 스스로 하지 않는다(WP-3641)', () => {
    vi.useFakeTimers()
    waitForReturnKey(view, run)
    vi.advanceTimersByTime(60_000)
    expect(run).not.toHaveBeenCalled()
  })

  it('글자·지우기·잘라내기·붙여넣기·한/영 전환과 Ctrl·⌘·Alt 만 누른 것은 막지도 하지도 않고 계속 기다린다(WP-3641)', () => {
    waitForReturnKey(view, run)
    const keys: [string, KeyboardEventInit?][] = [
      ['a'],
      ['Backspace'],
      ['Delete'],
      ['Enter'],
      ['Process'],
      ['Control', { ctrlKey: true }],
      ['Backspace', { ctrlKey: true }],
      ['Meta', { metaKey: true }],
      ['x', { ctrlKey: true, code: 'KeyX' }],
      ['v', { metaKey: true, code: 'KeyV' }],
      [' ', { ctrlKey: true, code: 'Space' }],
      ['Alt', { altKey: true }],
      ['z', { ctrlKey: true, altKey: true, code: 'KeyZ' }],
      ['z', { code: 'KeyZ' }],
      // 드보락 자판의 Ctrl+F — 자리는 Y 지만 되돌리기가 아니다
      ['f', { ctrlKey: true, code: 'KeyY' }],
    ]
    for (const [key, init] of keys) expect(press(key, init)).toBe(false)
    expect(run).not.toHaveBeenCalled()
    press('z', { ctrlKey: true })
    expect(run).toHaveBeenCalledTimes(1)
  })

  it.each([
    ['z', { ctrlKey: true }, 'Win32'],
    ['Z', { ctrlKey: true, shiftKey: true }, 'Win32'],
    ['y', { ctrlKey: true }, 'Win32'],
    ['ㅋ', { ctrlKey: true, code: 'KeyZ' }, 'Win32'],
    ['z', { metaKey: true }, 'MacIntel'],
  ])('되돌리기·다시 하기 %s %o(%s)는 그 키를 넘겨 한 번만 한다(WP-3641)', (key, init, platform) => {
    vi.spyOn(navigator, 'platform', 'get').mockReturnValue(platform)
    waitForReturnKey(view, run)
    press(key, init)
    press(key, init)
    expect(run).toHaveBeenCalledTimes(1)
    expect(run.mock.calls[0][0]).toMatchObject({ key })
  })

  it.each([
    ['y', { ctrlKey: true }, 'MacIntel'],
    ['z', { metaKey: true }, 'Win32'],
  ])('그 플랫폼의 되돌리기 키가 아닌 %s %o(%s)는 계속 기다린다(WP-3641)', (key, init, platform) => {
    vi.spyOn(navigator, 'platform', 'get').mockReturnValue(platform)
    waitForReturnKey(view, run)
    press(key, init)
    expect(run).not.toHaveBeenCalled()
  })

  it('Esc 는 키를 넘기지 않고 한다(WP-3641)', () => {
    waitForReturnKey(view, run)
    press('Escape')
    expect(run).toHaveBeenCalledTimes(1)
    expect(run.mock.calls[0][0]).toBeUndefined()
  })

  it.each(['pointerdown', 'focusin'])('다른 곳을 누르거나 포커스가 옮겨 가면(%s) 그만둔다(WP-3641)', (type) => {
    waitForReturnKey(view, run)
    document.body.dispatchEvent(new Event(type, { bubbles: true }))
    press('z', { ctrlKey: true })
    press('Escape')
    expect(run).not.toHaveBeenCalled()
  })

  it('같은 편집기의 새 기다림은 앞 기다림을 대신한다. 다른 편집기는 따로다(WP-3641)', () => {
    const next = vi.fn()
    const other = vi.fn()
    waitForReturnKey(view, run)
    waitForReturnKey(view, next)
    waitForReturnKey(otherView, other)
    stopReturnKeyWait(otherView)
    press('z', { ctrlKey: true })
    expect(run).not.toHaveBeenCalled()
    expect(next).toHaveBeenCalledTimes(1)
    expect(other).not.toHaveBeenCalled()
  })
})
