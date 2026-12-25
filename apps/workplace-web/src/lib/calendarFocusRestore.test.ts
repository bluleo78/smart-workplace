// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest'

import { CONFIRM_DELETE_DIALOG_TESTID, EVENT_DIALOG_TESTID, keepPendingWhileFocused } from './calendarFocusRestore'

/** 테스트용 DOM 을 만들고 body 에 붙인다 — afterEach 에서 비운다. */
function mount(html: string): HTMLElement {
  const host = document.createElement('div')
  host.innerHTML = html
  document.body.appendChild(host)
  return host
}

describe('keepPendingWhileFocused (WP-2874)', () => {
  afterEach(() => {
    document.body.innerHTML = ''
  })

  it('초점이 우리가 준 요소(given)면 true', () => {
    const host = mount('<button id="chip">칩</button>')
    const chip = host.querySelector<HTMLElement>('#chip')!
    expect(keepPendingWhileFocused(chip, chip)).toBe(true)
  })

  it('일정 삭제 확인창 안의 button 이면 given 이 null 이어도 true', () => {
    const host = mount(`<div role="alertdialog" data-testid="${CONFIRM_DELETE_DIALOG_TESTID}"><button id="ok">삭제</button></div>`)
    expect(keepPendingWhileFocused(host.querySelector('#ok'), null)).toBe(true)
  })

  it('일정 삭제 확인창 안이면 given 이 다른 요소여도 true', () => {
    const host = mount(`<div role="alertdialog" data-testid="${CONFIRM_DELETE_DIALOG_TESTID}"><button id="ok">삭제</button></div><button id="chip">칩</button>`)
    const chip = host.querySelector<HTMLElement>('#chip')!
    expect(keepPendingWhileFocused(host.querySelector('#ok'), chip)).toBe(true)
  })

  it('다른 확인창(role=alertdialog, 캘린더 삭제 등) 안이고 given 과 다르면 false', () => {
    const host = mount('<div role="alertdialog" data-testid="calendar-delete-confirm"><button id="b">삭제</button></div>')
    expect(keepPendingWhileFocused(host.querySelector('#b'), null)).toBe(false)
  })

  it('일정 창 안의 button 이면 given 이 null 이어도 true (WP-3559)', () => {
    const host = mount(`<div role="dialog" data-testid="${EVENT_DIALOG_TESTID}"><button id="b">저장</button></div>`)
    expect(keepPendingWhileFocused(host.querySelector('#b'), null)).toBe(true)
  })

  it('일정 창이 아닌 role=dialog 안의 button 이고 given 과 다르면 false', () => {
    const host = mount('<div role="dialog"><button id="b">저장</button></div>')
    expect(keepPendingWhileFocused(host.querySelector('#b'), null)).toBe(false)
  })

  it('일반 div 안의 button 이고 given 과 다르면 false', () => {
    const host = mount('<div><button id="b">x</button></div><button id="chip">칩</button>')
    const chip = host.querySelector<HTMLElement>('#chip')!
    expect(keepPendingWhileFocused(host.querySelector('#b'), chip)).toBe(false)
  })

  it('active 가 null 이면 false', () => {
    expect(keepPendingWhileFocused(null, null)).toBe(false)
  })
})
