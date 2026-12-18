import { describe, expect, it } from 'vitest'

import { canZoomIn, canZoomOut, MAIL_ZOOM_DEFAULT, MAIL_ZOOM_MIN, zoomBarFocusTarget, zoomFactor, zoomIn, zoomOut } from './mailZoom'

describe('mailZoom', () => {
  it('막대를 열 때 초점은 켜진 단추 — + 먼저, 최대면 −', () => {
    expect(zoomBarFocusTarget(100)).toBe('in')
    expect(zoomBarFocusTarget(200)).toBe('out')
    expect(zoomBarFocusTarget(MAIL_ZOOM_MIN)).toBe('in')
  })

  it('한 단계씩 10% 올리고 내린다', () => {
    expect(zoomIn(100)).toBe(110)
    expect(zoomIn(zoomIn(100))).toBe(120)
    expect(zoomOut(100)).toBe(90)
  })

  it('끝(80·200)에서 고정된다', () => {
    expect(zoomIn(200)).toBe(200)
    expect(zoomOut(80)).toBe(80)
  })

  it('끝에서는 해당 방향 단추를 막는다', () => {
    expect(canZoomIn(200)).toBe(false)
    expect(canZoomOut(80)).toBe(false)
    expect(canZoomIn(190)).toBe(true)
    expect(canZoomOut(90)).toBe(true)
  })

  it('100 에서 10번 올리면 부동소수 누적 오차 없이 정확히 200 이다', () => {
    let pct = MAIL_ZOOM_DEFAULT
    for (let i = 0; i < 10; i++) pct = zoomIn(pct)
    expect(pct).toBe(200)
  })

  it('배율은 pct/100 이다', () => {
    expect(zoomFactor(120)).toBe(1.2)
    expect(zoomFactor(80)).toBe(0.8)
  })
})
