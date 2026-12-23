// 창을 켤 수 있는 브라우저 판정(WP-3282) — 스크롤 앵커링이 없는 브라우저에서만 끄는지 본다.
import { afterEach, describe, expect, test, vi } from 'vitest'

import { supportsScrollAnchoring } from './messageRowWindow'

describe('supportsScrollAnchoring', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
  })

  test.each([
    ['지원하면 켠다', { supports: () => true }, true],
    ['지원하지 않으면 끈다', { supports: () => false }, false],
    ['CSS.supports 가 없으면 지원으로 본다', {}, true],
    ['CSS 가 없으면 지원으로 본다', undefined, true],
  ])('%s', (_, css, expected) => {
    vi.stubGlobal('CSS', css)
    expect(supportsScrollAnchoring()).toBe(expected)
  })
})
