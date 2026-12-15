// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest'

import { pickMarkAllCloseFocus } from './mailMarkAllFocus'

/** 테스트용 DOM 을 깐다. 각 항목은 [testid, disabled 여부]. */
function mount(items: Array<[string, boolean?]>) {
  document.body.innerHTML = items
    .map(([id, disabled]) => `<button data-testid="${id}"${disabled ? ' disabled' : ''}></button>`)
    .join('')
}

describe('pickMarkAllCloseFocus (WP-2872)', () => {
  afterEach(() => {
    document.body.innerHTML = ''
  })

  it('트리거가 켜져 있으면 트리거', () => {
    mount([['mail-mark-all-read'], ['mail-unread-toggle'], ['mail-list-scroll']])
    expect(pickMarkAllCloseFocus(document)?.dataset.testid).toBe('mail-mark-all-read')
  })

  it('트리거가 disabled 면 안 읽은 메일만 토글', () => {
    mount([['mail-mark-all-read', true], ['mail-unread-toggle'], ['mail-list-scroll']])
    expect(pickMarkAllCloseFocus(document)?.dataset.testid).toBe('mail-unread-toggle')
  })

  it('트리거 disabled + 토글 없음이면 목록 스크롤 영역', () => {
    mount([['mail-mark-all-read', true], ['mail-list-scroll']])
    expect(pickMarkAllCloseFocus(document)?.dataset.testid).toBe('mail-list-scroll')
  })

  it('트리거 없음(보기에 단추 없음)이면 토글', () => {
    mount([['mail-unread-toggle'], ['mail-list-scroll']])
    expect(pickMarkAllCloseFocus(document)?.dataset.testid).toBe('mail-unread-toggle')
  })

  it('skipTrigger 면 트리거가 켜져 있어도 건너뛴다', () => {
    mount([['mail-mark-all-read'], ['mail-unread-toggle'], ['mail-list-scroll']])
    expect(pickMarkAllCloseFocus(document, true)?.dataset.testid).toBe('mail-unread-toggle')
  })

  it('토글·목록 스크롤 영역이 없으면(빈 목록) 필터 줄 검색 칸', () => {
    mount([['mail-mark-all-read', true], ['mail-search']])
    expect(pickMarkAllCloseFocus(document)?.dataset.testid).toBe('mail-search')
  })

  it('아무것도 없으면 null', () => {
    mount([])
    expect(pickMarkAllCloseFocus(document)).toBeNull()
  })
})
