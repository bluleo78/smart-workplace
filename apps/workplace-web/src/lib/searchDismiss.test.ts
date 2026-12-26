// @vitest-environment jsdom
// 상단 검색에서 온 「바깥 누름」을 창이 무시하는 판정 (WP-3640).
import { afterEach, describe, expect, it } from 'vitest'

import { preventDismissOnSearch } from './searchDismiss'

afterEach(() => {
  document.body.innerHTML = ''
})

/** target 을 원본 대상으로 한 Radix 의 바깥 상호작용 이벤트를 판정에 넣고, 닫힘이 막혔는지 돌려준다. */
function prevented(target: Element): boolean {
  const originalEvent = new Event('pointerdown', { bubbles: true })
  Object.defineProperty(originalEvent, 'target', { value: target })
  const event = new CustomEvent('outside', { cancelable: true, detail: { originalEvent } })
  preventDismissOnSearch(event)
  return event.defaultPrevented
}

function mount(html: string): Element {
  document.body.innerHTML = html
  return document.querySelector('[data-target]')!
}

describe('preventDismissOnSearch', () => {
  it.each([
    ['검색 단추', '<button data-search-trigger><svg data-target></svg></button>'],
    ['검색 팔레트 안', '<div data-search-palette data-state="open"><input data-target /></div>'],
    // 열림 검사와 따로 표식만으로도 막는다 — 누름을 받은 팔레트가 판정 전에 닫히기 시작할 수 있다.
    ['닫히는 중인 검색 팔레트 안', '<div data-search-palette data-state="closed"><input data-target /></div>'],
  ])('%s 에서 온 누름은 닫힘을 막는다', (_name, html) => {
    expect(prevented(mount(html))).toBe(true)
  })

  it('일반 요소의 누름은 막지 않는다', () => {
    expect(prevented(mount('<button data-target>바깥</button>'))).toBe(false)
  })

  it('팔레트가 열려 있으면 이미 문서에서 떨어진 요소가 대상이어도 막는다(터치는 판정이 click 까지 밀린다)', () => {
    mount('<div data-search-palette data-state="open" data-target></div>')
    expect(prevented(document.createElement('button'))).toBe(true)
  })

  it('팔레트가 닫히는 중이면 일반 요소의 누름은 막지 않는다', () => {
    const target = mount('<div data-search-palette data-state="closed"></div><button data-target>바깥</button>')
    expect(prevented(target)).toBe(false)
  })
})
