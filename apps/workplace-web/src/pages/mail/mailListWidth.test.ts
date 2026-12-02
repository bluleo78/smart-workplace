// @vitest-environment jsdom
// 메일 목록 폭(WP-2268) — 범위 맞춤과 저장값 해석. 끌기·화면 반영은 MailListFrame.test.tsx.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { memoryStorage } from '@/test/memoryStorage'

import {
  clearMailListWidth,
  MAIL_LIST_DEFAULT_WIDTH,
  MAIL_LIST_WIDTH_KEY,
  mailListMaxFor,
  readSavedMailListWidth,
  writeMailListWidth,
} from './mailListWidth'

beforeEach(() => vi.stubGlobal('localStorage', memoryStorage()))
afterEach(() => vi.unstubAllGlobals())

describe('mailListMaxFor', () => {
  it('부모 폭의 60% — 좁은 영역에서는 최소 폭(320)보다 작아져 상한이 하한보다 먼저 걸린다', () => {
    expect(mailListMaxFor(1000)).toBe(600)
    expect(mailListMaxFor(400)).toBe(240)
  })
})

describe('readSavedMailListWidth', () => {
  it('저장값이 없으면 null(조절한 적 없음)', () => {
    expect(readSavedMailListWidth()).toBeNull()
  })

  it('저장값을 읽고, 숫자가 아니면 null, 320 미만도 끌어올리지 않고 그대로(좁은 영역에서 고른 값)', () => {
    localStorage.setItem(MAIL_LIST_WIDTH_KEY, '500')
    expect(readSavedMailListWidth()).toBe(500)
    localStorage.setItem(MAIL_LIST_WIDTH_KEY, 'abc')
    expect(readSavedMailListWidth()).toBeNull()
    localStorage.setItem(MAIL_LIST_WIDTH_KEY, '240')
    expect(readSavedMailListWidth()).toBe(240)
    localStorage.setItem(MAIL_LIST_WIDTH_KEY, '240.4')
    expect(readSavedMailListWidth()).toBe(240)
  })

  it('빈 문자열·공백·0 이하는 저장값 없음(null) — 320 고정 폭으로 읽지 않는다', () => {
    for (const v of ['', '   ', '0', '-5']) {
      localStorage.setItem(MAIL_LIST_WIDTH_KEY, v)
      expect(readSavedMailListWidth()).toBeNull()
    }
  })

  it('저장소 읽기가 막혀도 던지지 않고 null', () => {
    vi.stubGlobal('localStorage', { getItem: () => { throw new Error('blocked') } })
    expect(readSavedMailListWidth()).toBeNull()
  })
})

describe('writeMailListWidth', () => {
  it('폭을 저장하고, 기본 폭과 같아도 저장하며, clear 가 키를 지운다', () => {
    writeMailListWidth(500)
    expect(localStorage.getItem('mail-list-width')).toBe('500')
    writeMailListWidth(MAIL_LIST_DEFAULT_WIDTH)
    expect(localStorage.getItem('mail-list-width')).toBe('448')
    clearMailListWidth()
    expect(localStorage.getItem('mail-list-width')).toBeNull()
  })

  it('저장소 쓰기가 막혀도 던지지 않고 이 탭에서는 쓴 값을 읽는다', () => {
    vi.stubGlobal('localStorage', { setItem: () => { throw new Error('quota') }, getItem: () => null, removeItem: () => { throw new Error('quota') } })
    expect(() => writeMailListWidth(500)).not.toThrow()
    expect(readSavedMailListWidth()).toBe(500)
    // 지움도 메모리에 기억 — 다음 테스트로 새지 않게 정리한다.
    clearMailListWidth()
    expect(readSavedMailListWidth()).toBeNull()
  })
})
