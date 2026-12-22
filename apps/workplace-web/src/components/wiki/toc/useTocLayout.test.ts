// WP-3209 — 목차 모양 판정: 모바일 시트·전체 폭 펼침 목록·폭 경계(1087/1088).
import { describe, expect, it } from 'vitest'

import { tocLayoutFor } from './useTocLayout'

describe('tocLayoutFor', () => {
  it('모바일은 폭과 무관하게 시트', () => {
    expect(tocLayoutFor({ isMobile: true, fullWidth: false, width: 2000 })).toBe('sheet')
  })

  it('전체 폭 노트는 넓어도 펼침 목록', () => {
    expect(tocLayoutFor({ isMobile: false, fullWidth: true, width: 2000 })).toBe('popover')
  })

  it('1087 은 펼침 목록, 1088 부터 패널', () => {
    expect(tocLayoutFor({ isMobile: false, fullWidth: false, width: 1087 })).toBe('popover')
    expect(tocLayoutFor({ isMobile: false, fullWidth: false, width: 1088 })).toBe('panel')
  })
})
