// deferBody — 긴 본문만 마크다운 렌더를 첫 페인트 뒤로 늦추는 판정과 스켈레톤 줄 수(WP-2803).
import { describe, expect, it } from 'vitest'

import { DEFER_BODY_MIN_CHARS, deferBodySkeletonLines, shouldDeferBody } from './deferBody'

describe('shouldDeferBody', () => {
  it('상한은_2000자', () => {
    expect(DEFER_BODY_MIN_CHARS).toBe(2000)
  })

  it('null_undefined_빈문자열은_늦추지_않는다', () => {
    expect(shouldDeferBody(null)).toBe(false)
    expect(shouldDeferBody(undefined)).toBe(false)
    expect(shouldDeferBody('')).toBe(false)
  })

  it('2000자까지는_늦추지_않고_2001자부터_늦춘다', () => {
    expect(shouldDeferBody('a'.repeat(2000))).toBe(false)
    expect(shouldDeferBody('a'.repeat(2001))).toBe(true)
  })
})

describe('deferBodySkeletonLines', () => {
  it('본문_길이에_비례해_5에서_6줄_상한', () => {
    expect(deferBodySkeletonLines('a'.repeat(2001))).toBe(5)
    expect(deferBodySkeletonLines('a'.repeat(3999))).toBe(5)
    expect(deferBodySkeletonLines('a'.repeat(4000))).toBe(6)
    expect(deferBodySkeletonLines('a'.repeat(50000))).toBe(6)
  })
})
