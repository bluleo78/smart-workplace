import { describe, expect, it } from 'vitest'

import { anchoredTop, keepsClampedPlace, topAnchor } from './pdfAnchor'

// PDF 폭 변화 전후에 같은 자리를 화면 위쪽에 두는 계산(WP-3507).
describe('topAnchor', () => {
  it('위쪽 선이 걸친 쪽과 그 쪽 안 비율을 돌려준다', () => {
    expect(topAnchor(0, [{ top: -300, height: 200 }, { top: -84, height: 200 }])).toEqual({ index: 1, ratio: 0.42 })
  })

  it('선이 쪽 사이 간격이면 바로 아래 쪽의 처음으로 잡는다', () => {
    expect(topAnchor(0, [{ top: -210, height: 200 }, { top: 6, height: 200 }])).toEqual({ index: 1, ratio: 0 })
  })

  it('마지막 쪽을 지났으면 마지막 쪽의 끝이다', () => {
    expect(topAnchor(0, [{ top: -500, height: 200 }, { top: -284, height: 200 }])).toEqual({ index: 1, ratio: 1 })
  })

  it('첫 쪽 위(여백)면 첫 쪽의 처음이다', () => {
    expect(topAnchor(0, [{ top: 16, height: 200 }, { top: 232, height: 200 }])).toEqual({ index: 0, ratio: 0 })
  })

  it('쪽이 없으면 null', () => {
    expect(topAnchor(0, [])).toBeNull()
  })
})

describe('anchoredTop', () => {
  it('잡아 둔 지점이 다시 위쪽 선에 오는 scrollTop 을 돌려준다', () => {
    expect(anchoredTop(500, 0, { top: -60, height: 100 }, 0.42)).toBe(482)
  })
})

describe('keepsClampedPlace', () => {
  it('닿은 값 그대로면 움직이지 않은 것이다 — 끝이 멀어져도(가로 스크롤바) 같다', () => {
    expect(keepsClampedPlace(828.4, 843, 828)).toBe(true)
  })

  it('브라우저가 끝에 맞춰 옮긴 것은 움직이지 않은 것이다', () => {
    expect(keepsClampedPlace(700, 700, 828)).toBe(true)
  })

  it('끝에서 벗어나 다른 자리에 있으면 사용자가 옮긴 것이다', () => {
    expect(keepsClampedPlace(628, 828, 828)).toBe(false)
  })
})
