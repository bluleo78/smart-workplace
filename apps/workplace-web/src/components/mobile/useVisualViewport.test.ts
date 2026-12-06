// @vitest-environment jsdom
// 가상 키보드 열림 판정 단위 테스트(WP-412) — 이전 E2E mobile/keyboard 의 "키보드로 보지 않는" 세 경우를 옮겼다.
// 키보드가 열렸을 때 셸·다이얼로그·시트 배치(모바일 레이아웃)는 E2E 가 계속 지킨다.
import { renderHook } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'

import { detectKeyboard, useVisualViewport } from './useVisualViewport'

const BASE = 800

describe('detectKeyboard', () => {
  it('기준 높이보다 150px 넘게 줄고 편집 요소에 포커스가 있으면 열림', () => {
    expect(detectKeyboard({ height: BASE - 300, scale: 1 }, BASE, true)).toBe(true)
  })
  it('주소창 높이 변화 정도(임계값 이하)는 열림이 아니다', () => {
    expect(detectKeyboard({ height: BASE - 80, scale: 1 }, BASE, true)).toBe(false)
    expect(detectKeyboard({ height: BASE - 150, scale: 1 }, BASE, true)).toBe(false)
  })
  it('핀치 줌(배율≠1)으로 줄어든 것은 포커스가 있어도 열림이 아니다', () => {
    expect(detectKeyboard({ height: BASE - 300, scale: 1.5 }, BASE, true)).toBe(false)
  })
  it('편집 요소 포커스가 없으면 줄어도 열림이 아니다', () => {
    expect(detectKeyboard({ height: BASE - 300, scale: 1 }, BASE, false)).toBe(false)
  })
})

// E2E 에서 옮김 — e2e/pages/mobile/keyboard.spec.ts (홈 화면 앱: innerHeight 도 키보드와 함께 줄어드는 경우)
describe('useVisualViewport — :root data-keyboard-open', () => {
  type FakeViewport = EventTarget & { height: number; offsetTop: number; scale: number }
  const original = Object.getOwnPropertyDescriptor(window, 'innerHeight')

  afterEach(() => {
    document.body.innerHTML = ''
    if (original) Object.defineProperty(window, 'innerHeight', original)
    Reflect.deleteProperty(window, 'visualViewport')
    document.documentElement.removeAttribute('data-keyboard-open')
  })

  /** 가짜 visualViewport(높이 800) + innerHeight 800 + 입력칸 포커스로 훅을 붙인다. */
  function setup() {
    Object.defineProperty(window, 'innerHeight', { configurable: true, writable: true, value: BASE })
    const vv: FakeViewport = Object.assign(new EventTarget(), { height: BASE, offsetTop: 0, scale: 1 })
    Object.defineProperty(window, 'visualViewport', { configurable: true, value: vv })
    const input = document.createElement('input')
    document.body.appendChild(input)
    input.focus()
    const hook = renderHook(() => useVisualViewport())
    return { vv, hook }
  }

  it('innerHeight 도 키보드와 함께 줄어도(홈 화면 앱) 지금까지 본 최대 높이 기준으로 열림으로 판정한다', () => {
    const { vv, hook } = setup()
    expect(document.documentElement.dataset.keyboardOpen).toBeUndefined()
    // innerHeight 대비 비교로는 차이가 0 이다 — 최대 높이(800)와 비교해야 300px 감소를 안다.
    const shrunk = BASE - 300
    Object.defineProperty(window, 'innerHeight', { configurable: true, writable: true, value: shrunk })
    vv.height = shrunk
    vv.dispatchEvent(new Event('resize'))
    expect(document.documentElement.dataset.keyboardOpen).toBe('true')
    expect(document.documentElement.style.getPropertyValue('--vvh')).toBe('500px')
    hook.unmount()
    expect(document.documentElement.dataset.keyboardOpen).toBeUndefined()
  })

  it('키보드가 닫혀 높이가 돌아오면 표식을 지운다', () => {
    const { vv, hook } = setup()
    Object.defineProperty(window, 'innerHeight', { configurable: true, writable: true, value: BASE - 300 })
    vv.height = BASE - 300
    vv.dispatchEvent(new Event('resize'))
    expect(document.documentElement.dataset.keyboardOpen).toBe('true')
    vv.height = BASE
    Object.defineProperty(window, 'innerHeight', { configurable: true, writable: true, value: BASE })
    vv.dispatchEvent(new Event('resize'))
    expect(document.documentElement.dataset.keyboardOpen).toBeUndefined()
    hook.unmount()
  })
})
