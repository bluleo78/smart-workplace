import { describe, expect, it } from 'vitest'

import { BRAND_THEMES, tokenContrast } from './test/cssContrast'

// AI 진행 배지 등 ai-accent 채움 위 글자(ai-accent-foreground)의 대비를 index.css 원본 값으로 고정한다(WP-2469).
// 다크의 ai-accent 는 명도 0.72 의 밝은 보라라 흰 글자는 2.49:1 로 WCAG AA 에 못 미쳤다 — 다크는 어두운 글자로 4.5:1 이상을 지킨다.
// 브랜드 테마(ocean·sunset)까지 6조합을 돈다.
describe.each(Object.entries(BRAND_THEMES))('ai-accent tokens (%s)', (theme, body) => {
  it(`ai-accent-foreground on ai-accent keeps 4.5:1 (${theme})`, () => {
    expect(tokenContrast(body, 'ai-accent-foreground', 'ai-accent')).toBeGreaterThanOrEqual(4.5)
  })
})
