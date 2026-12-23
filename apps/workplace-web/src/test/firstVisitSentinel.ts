// 상세에서 돌아온 화면의 이어 받기를 보는 페이지 테스트가 함께 쓰는 목록 끝 감시 목(WP-3283).
import { vi } from 'vitest'

/**
 * 목록 끝 감시(IntersectionObserver)가 처음 방문에서만 다음 페이지를 받게 한다. 돌려준 함수를 부른 뒤에는 감시가 잠잠해
 * 돌아온 화면의 2페이지는 초점 복귀 훅만 받을 수 있다(자동 로드가 대신 받아 통과하지 않게).
 * 부른 테스트 파일이 afterEach 에서 vi.unstubAllGlobals() 로 되돌린다.
 */
export function stubFirstVisitSentinel() {
  let scrolling = true
  vi.stubGlobal(
    'IntersectionObserver',
    class {
      private readonly callback: IntersectionObserverCallback
      constructor(callback: IntersectionObserverCallback) {
        this.callback = callback
      }
      observe() {
        if (scrolling) this.callback([{ isIntersecting: true } as IntersectionObserverEntry], this as unknown as IntersectionObserver)
      }
      unobserve() {}
      disconnect() {}
    },
  )
  return () => {
    scrolling = false
  }
}
