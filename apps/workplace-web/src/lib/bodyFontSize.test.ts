// WP-2269 본문 글자 크기 단계 표 — 순수 함수 검증.
import { describe, expect, it } from 'vitest'

import { BODY_FONT_SIZES, bodyFontPx, bodyFontScale, mailHtmlBaseFontPx } from './bodyFontSize'

describe('bodyFontSize', () => {
  it('값이 없으면 보통(14px)이다', () => {
    expect(bodyFontPx(null)).toBe(14)
    expect(bodyFontPx(undefined)).toBe(14)
  })
  it('각 단계의 px 는 13·14·16·18 이다', () => {
    expect(bodyFontPx('SMALL')).toBe(13)
    expect(bodyFontPx('MEDIUM')).toBe(14)
    expect(bodyFontPx('LARGE')).toBe(16)
    expect(bodyFontPx('XLARGE')).toBe(18)
  })
  it('배율은 크기/14 다', () => {
    expect(bodyFontScale('LARGE')).toBeCloseTo(16 / 14)
    expect(bodyFontScale(null)).toBe(1)
  })
  // 메일 HTML 본문은 iframe 기본(16px)을 기준으로 같은 배율 — 보통이면 머리말을 넣지 않아 지금 모습 그대로다.
  it('메일 HTML 기본 글자 크기는 보통·값 없음이면 없고, 그 밖은 16px×배율(소수 둘째 자리)', () => {
    expect(mailHtmlBaseFontPx(null)).toBeUndefined()
    expect(mailHtmlBaseFontPx('MEDIUM')).toBeUndefined()
    expect(mailHtmlBaseFontPx('SMALL')).toBe(14.86)
    expect(mailHtmlBaseFontPx('LARGE')).toBe(18.29)
    expect(mailHtmlBaseFontPx('XLARGE')).toBe(20.57)
  })
  it('화면 이름과 순서가 고정이다', () => {
    expect(BODY_FONT_SIZES.map((s) => s.label)).toEqual(['작게', '보통', '크게', '아주 크게'])
  })
})
