import { describe, expect, it } from 'vitest'

import { css } from './test/cssContrast'

// reducedMotionCss.test.ts — index.css 의 「동작 줄이기」 전역 규칙이 있는지 지킨다(WP-2479).
// jsdom 은 media query·cascade 를 계산하지 못해 실제 적용은 E2E(e2e/pages/reduced-motion.spec.ts)가 보고,
// 여기서는 규칙의 존재·위치(레이어 밖)·범위(열림·닫힘 선택자 둘뿐 — 진행 표시 제외)만 텍스트로 확인한다.

// 줄 맨 앞에서 시작하는(들여쓰기 없는) reduce 미디어 블록 중 [class*=…] 선택자로 시작하는 것: [1]=선택자 목록, [2]=선언부
const RULE = /^@media \(prefers-reduced-motion: reduce\) \{\s*(\[class\*=[^{}]+)\{([^{}]*)\}\s*\}/m

describe('index.css 동작 줄이기 전역 규칙', () => {
  const m = RULE.exec(css)

  it('열림·닫힘 선택자 둘뿐이라 진행 표시(spin·pulse)를 건드리지 않고 animation: none 을 준다', () => {
    expect(m, 'prefers-reduced-motion: reduce 규칙이 없다').not.toBeNull()
    // 선택자 목록을 정확히 비교한다 — [class*='animate-'] 처럼 넓히면 spinner·pulse 까지 꺼져 이 단언이 깨진다.
    const selectors = m![1].replace(/"/g, "'").split(',').map((s) => s.trim())
    expect(selectors).toEqual(["[class*='animate-in']", "[class*='animate-out']"])
    expect(m![2]).toMatch(/animation:\s*none/)
  })

  it('규칙이 @layer 안에 있지 않다', () => {
    expect(m).not.toBeNull()
    // 레이어 밖(앞선 중괄호가 모두 닫힘)이어야 utilities 레이어의 animate-in 보다 우선한다.
    const before = css.slice(0, m!.index)
    expect(before.split('{').length).toBe(before.split('}').length)
  })
})
