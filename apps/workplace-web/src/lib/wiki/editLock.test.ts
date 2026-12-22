// 노트 수정 잠금(WP-3210) 순수 함수 — 잠김 판정과 띠 문구.
import { describe, expect, it } from 'vitest'

import { EDIT_LOCKED_REASON, editLockBannerText, isEditLocked, PAGE_EDIT_LOCKED_CODE } from './editLock'

describe('isEditLocked', () => {
  it('editLockedBy 가 있을 때만 잠김', () => {
    expect(isEditLocked(null)).toBe(false)
    expect(isEditLocked(undefined)).toBe(false)
    expect(isEditLocked({ editLockedBy: null })).toBe(false)
    expect(isEditLocked({ editLockedBy: 3 })).toBe(true)
  })
})

describe('editLockBannerText', () => {
  it('이름과 날짜를 넣은 문구', () => {
    const t = editLockBannerText('김잠금', '2026-12-22T08:00:00Z')
    expect(t.startsWith('수정 잠금 — 읽기만 할 수 있습니다 · 김잠금 님이 ')).toBe(true)
    expect(t.endsWith('에 잠금')).toBe(true)
    expect(t).toContain('2026')
  })
  it('이름이 없으면 「구성원」', () => {
    expect(editLockBannerText(null, '2026-12-22T08:00:00Z')).toContain('구성원 님이')
  })
})

describe('상수', () => {
  it('시안 문구·오류 코드', () => {
    expect(EDIT_LOCKED_REASON).toBe('잠긴 페이지')
    expect(PAGE_EDIT_LOCKED_CODE).toBe('PAGE_EDIT_LOCKED')
  })
})
