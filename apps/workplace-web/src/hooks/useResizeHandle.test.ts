// 손잡이 포커스 링 회귀 테스트(WP-2758) — 클래스 문자열을 공백으로 쪼갠 토큰으로 단언한다. 부분 문자열 비교는 `focus-visible:outline-2` 안의 `outline-` 같은 우연한 일치에 속는다.
import { describe, expect, it } from 'vitest'

import { handleFocusRingClass, resizeHandleClass } from './useResizeHandle'

const ringTokens = handleFocusRingClass.split(/\s+/)
const tokens = resizeHandleClass.split(/\s+/)

describe('손잡이 포커스 링', () => {
  it('키보드 포커스(:focus-visible)에만 2px outline 을 --ring 색으로 그린다', () => {
    expect(ringTokens).toEqual(['focus-visible:outline-2', 'focus-visible:outline-solid', 'focus-visible:outline-ring'])
  })

  it('세로 손잡이 클래스가 그 링을 담고, 맨 outline-2·outline-ring 은 늘 그려지므로 달지 않는다', () => {
    expect(tokens).toEqual(expect.arrayContaining(ringTokens))
    expect(tokens).not.toContain('outline-2')
    expect(tokens).not.toContain('outline-ring')
  })

  it('outline-none·outline-hidden 은 접두사와 무관하게 달지 않는다 — Tailwind 4 에서 링의 style 을 죽인다', () => {
    expect(tokens.some((t) => /(^|:)outline-(none|hidden)$/.test(t))).toBe(false)
  })
})
