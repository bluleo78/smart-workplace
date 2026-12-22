import { describe, expect, it } from 'vitest'

import { BRAND_THEMES, contrast, luminance, oklchOf, stackedLuminance } from './test/cssContrast'

// 키보드 포커스 링 색(WP-2923) — --ring 원색이 라이트·다크·브랜드 6조합 모두 카드·본문 위에서 3:1 을 넘는다.
// ring-ring 에 알파 50% 를 얹은 값은 이 기준을 2:1 대까지 떨어뜨리므로 호출부에 알파를 쓰지 않는다.
describe.each(Object.entries(BRAND_THEMES))('focus ring contrast (%s)', (_theme, body) => {
  const ring = luminance(oklchOf(body, 'ring'))
  const bg = stackedLuminance(body, ['background'])
  const card = stackedLuminance(body, ['background', 'card'])
  // 오류 링은 알파 없는 --destructive 원색이라 이 색이 곧 오류 칸의 초점 표시다(WP-3237).
  const destructive = luminance(oklchOf(body, 'destructive'))

  it('본문 배경 위에서 ≥3:1', () => {
    expect(contrast(ring, bg)).toBeGreaterThanOrEqual(3)
  })
  it('카드 위에서 ≥3:1', () => {
    expect(contrast(ring, card)).toBeGreaterThanOrEqual(3)
  })
  it('--destructive 원색(오류 링)이 본문 배경·카드 위에서 ≥3:1(WP-3237)', () => {
    expect(contrast(destructive, bg)).toBeGreaterThanOrEqual(3)
    expect(contrast(destructive, card)).toBeGreaterThanOrEqual(3)
  })
})
