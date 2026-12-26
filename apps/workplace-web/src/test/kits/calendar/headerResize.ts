// 캘린더 머리 줄 폭 흉내(WP-3582) — jsdom 은 크기를 재지 못하므로 ResizeObserver 를 관찰 대상별 콜백을 붙드는 가짜로 바꾼다.
import { act, screen } from '@testing-library/react'
import { onTestFinished, vi } from 'vitest'

/**
 * 테스트 안에서 렌더 전에 부른다. 돌려준 함수가 머리 줄(page-header)의 폭을 관찰자들에게 알린다.
 * whenNotified 는 알림 직후, 미뤄 둔 갱신이 처리되기 전에 불린다 — 브라우저가 그리기 전에 바뀌었는지를 본다.
 * 전역 바꿔치기는 그 테스트가 끝나면 스스로 되돌린다.
 */
export function stubHeaderResize() {
  const observers = new Set<FakeResizeObserver>()
  class FakeResizeObserver implements ResizeObserver {
    readonly targets = new Set<Element>()
    readonly callback: ResizeObserverCallback
    constructor(callback: ResizeObserverCallback) {
      this.callback = callback
      observers.add(this)
    }
    observe(el: Element) {
      this.targets.add(el)
    }
    unobserve(el: Element) {
      this.targets.delete(el)
    }
    disconnect() {
      this.targets.clear()
    }
  }
  vi.stubGlobal('ResizeObserver', FakeResizeObserver)
  onTestFinished(() => void vi.unstubAllGlobals())
  return (width: number, whenNotified?: () => void) => {
    const header = screen.getByTestId('page-header')
    act(() => {
      for (const observer of observers) {
        if (observer.targets.has(header)) observer.callback([{ target: header, contentRect: { width } } as unknown as ResizeObserverEntry], observer)
      }
      whenNotified?.()
    })
  }
}
