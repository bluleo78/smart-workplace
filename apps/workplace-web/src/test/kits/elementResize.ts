import { act, screen } from '@testing-library/react'
import { vi } from 'vitest'

/**
 * testId 요소의 폭을 테스트가 정하게 한다 — jsdom 은 레이아웃이 없어 ResizeObserver 를 가짜로 바꾼다.
 * 화면에는 다른 관찰자도 있어 그 요소를 보는 것만 부른다. 화면을 그리기 전에 부르고, 쓴 테스트가 vi.unstubAllGlobals() 로 되돌린다.
 * @returns 폭을 알리는 함수 — 그린 뒤 여러 번 불러 폭을 바꿀 수 있다
 */
export function stubElementResize(testId: string): (width: number) => void {
  const observers = new Map<Element, ResizeObserverCallback>()
  vi.stubGlobal(
    'ResizeObserver',
    class {
      private readonly cb: ResizeObserverCallback
      constructor(cb: ResizeObserverCallback) {
        this.cb = cb
      }
      observe(el: Element) {
        observers.set(el, this.cb)
      }
      unobserve() {}
      disconnect() {}
    },
  )
  return (width) => {
    const target = screen.getByTestId(testId)
    const cb = observers.get(target)
    if (!cb) throw new Error(`${testId} 를 보는 ResizeObserver 가 없다`)
    act(() => cb([{ target, contentRect: { width, height: 500 } } as unknown as ResizeObserverEntry], {} as ResizeObserver))
  }
}
