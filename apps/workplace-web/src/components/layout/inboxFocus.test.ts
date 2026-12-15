// @vitest-environment jsdom
// 알림 목록 포커스 도우미 순수 테스트 — 초점 링 표지의 부착·해제(WP-2876).
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'

import {
  focusInboxArea,
  focusInboxList,
  INBOX_FOCUS_RING_ATTR,
  INBOX_SCROLL_TESTID,
} from '@/components/layout/inboxFocus'

let area: HTMLElement
let other: HTMLButtonElement

beforeEach(() => {
  // 목록 영역(tabindex -1 — 프로그램 포커스만 받음)과 포커스를 옮겨 갈 다른 단추
  area = document.createElement('div')
  area.setAttribute('data-testid', INBOX_SCROLL_TESTID)
  area.tabIndex = -1
  other = document.createElement('button')
  document.body.append(area, other)
  // jsdom 의 document.hasFocus() 는 창 초점을 흉내 내지 않아 false 다 — 브라우저처럼 창에 초점이 있는 상태로 둔다.
  vi.spyOn(document, 'hasFocus').mockReturnValue(true)
})

afterEach(() => {
  document.body.innerHTML = ''
  vi.restoreAllMocks()
})

describe('focusInboxList 초점 링 (WP-2876)', () => {
  test('ring 이면 영역에 초점이 가고 표지가 달린다', () => {
    focusInboxList({ ring: true })
    expect(document.activeElement).toBe(area)
    expect(area.hasAttribute(INBOX_FOCUS_RING_ATTR)).toBe(true)
  })

  test('blur 하면 표지를 뗀다', () => {
    focusInboxList({ ring: true })
    other.focus()
    expect(area.hasAttribute(INBOX_FOCUS_RING_ATTR)).toBe(false)
  })

  test('ring 없이 부르면 초점만 가고 표지는 없다', () => {
    focusInboxList()
    expect(document.activeElement).toBe(area)
    expect(area.hasAttribute(INBOX_FOCUS_RING_ATTR)).toBe(false)
  })

  test('ring 을 두 번 불러도 blur 한 번에 표지가 떨어진다', () => {
    focusInboxList({ ring: true })
    focusInboxList({ ring: true })
    other.focus()
    expect(area.hasAttribute(INBOX_FOCUS_RING_ATTR)).toBe(false)
  })

  // focus() 가 먹지 않으면(숨은 영역 등) blur 도 오지 않아 표지가 남는다 — 초점이 실제로 옮겨졌을 때만 단다.
  test('초점이 옮겨지지 않으면 표지를 달지 않는다', () => {
    area.focus = () => {}
    focusInboxList({ ring: true })
    expect(document.activeElement).not.toBe(area)
    expect(area.hasAttribute(INBOX_FOCUS_RING_ATTR)).toBe(false)
  })

  // 창·탭을 떠났다 돌아오면 같은 영역에 초점이 돌아오는데 그때는 :focus-visible 이 아니다 — 표지를 남겨 링을 지킨다.
  test('창을 떠난 blur 에는 표지를 두고, 그 뒤 문서 안에서 옮기면 뗀다', () => {
    focusInboxList({ ring: true })
    const hasFocus = vi.mocked(document.hasFocus)
    hasFocus.mockReturnValue(false)
    area.dispatchEvent(new FocusEvent('blur'))
    expect(area.hasAttribute(INBOX_FOCUS_RING_ATTR)).toBe(true)
    hasFocus.mockReturnValue(true)
    other.focus()
    expect(area.hasAttribute(INBOX_FOCUS_RING_ATTR)).toBe(false)
  })

  test('영역이 없으면 오류 없이 지나간다', () => {
    area.remove()
    expect(() => focusInboxList({ ring: true })).not.toThrow()
  })
})

// WP-2878 — 영역 요소를 직접 쥔 호출부(보관함 되돌리기 복구)가 쓰는 같은 규칙.
describe('focusInboxArea 초점 링 (WP-2878)', () => {
  test('ring 이면 초점이 가고 표지가 달린다', () => {
    focusInboxArea(area, { ring: true })
    expect(document.activeElement).toBe(area)
    expect(area.hasAttribute(INBOX_FOCUS_RING_ATTR)).toBe(true)
  })

  test('blur 하면 표지를 뗀다', () => {
    focusInboxArea(area, { ring: true })
    other.focus()
    expect(area.hasAttribute(INBOX_FOCUS_RING_ATTR)).toBe(false)
  })

  test('ring 없이 부르면 표지가 없다', () => {
    focusInboxArea(area)
    expect(document.activeElement).toBe(area)
    expect(area.hasAttribute(INBOX_FOCUS_RING_ATTR)).toBe(false)
  })
})
