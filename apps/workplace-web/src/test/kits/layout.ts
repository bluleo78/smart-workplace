// 레이아웃 흉내 키트(WP-1372) — jsdom 은 레이아웃이 없어 스크롤·화면 진입을 잴 수 없다.
// 「어느 칸을 스크롤했나」「요소가 화면에 들어왔다/나갔다」를 테스트가 직접 보거나 일으킬 수 있게 한다.
// 실제 위치·교차 판정(기하)은 여전히 E2E(@layout) 몫이다. 둘 다 그 테스트가 끝나면 스스로 되돌린다.
import { act, waitFor } from '@testing-library/react'
import { onTestFinished, vi } from 'vitest'

/**
 * Element.prototype.scrollTo 호출을 모은다 — 어느 요소(this)를 스크롤했는지 본다.
 * setup.ts 의 빈 구현을 감싸므로 동작은 그대로이고, 이 스파이만 되돌린다(파일 맨 위 mockViewport 같은 다른 스파이는 건드리지 않는다).
 */
export function spyScrollTo(): Element[] {
  const scrolled: Element[] = []
  const spy = vi.spyOn(Element.prototype, 'scrollTo').mockImplementation(function (this: Element) {
    scrolled.push(this)
  })
  onTestFinished(() => spy.mockRestore())
  return scrolled
}

/** targets 는 지켜보는 요소 → 마지막으로 알린 교차 상태(아직 알린 적 없으면 undefined). */
type Observer = {
  callback: IntersectionObserverCallback
  targets: Map<Element, boolean | undefined>
  self: IntersectionObserver
}

/**
 * 손으로 움직이는 IntersectionObserver — set(predicate) 로 지켜보는 요소마다 화면 안/밖을 정해 콜백을 부른다.
 * 결과를 기다릴 때는 setUntil, 지켜보기를 시작했는지 볼 때는 watching 을 쓴다.
 * setup.ts 의 전역 빈 구현 대신 이 테스트 동안만 쓴다(첫 렌더 전에 부른다).
 */
export function controlIntersection() {
  const observers = new Set<Observer>()
  class FakeIntersectionObserver {
    readonly root = null
    readonly rootMargin = ''
    readonly thresholds = []
    private entry: Observer
    constructor(callback: IntersectionObserverCallback) {
      this.entry = { callback, targets: new Map(), self: this as unknown as IntersectionObserver }
      observers.add(this.entry)
    }
    observe(el: Element) {
      // 이미 지켜보는 요소는 그대로 둔다 — 기록을 지우면 같은 상태를 다시 알리게 된다(WP-3653).
      if (!this.entry.targets.has(el)) this.entry.targets.set(el, undefined)
    }
    unobserve(el: Element) {
      this.entry.targets.delete(el)
    }
    disconnect() {
      observers.delete(this.entry)
    }
    takeRecords() {
      return []
    }
  }
  // 이 전역만 바꾸고 되돌린다(unstubAllGlobals 는 다른 스텁까지 푼다).
  const original = globalThis.IntersectionObserver
  globalThis.IntersectionObserver = FakeIntersectionObserver as unknown as typeof IntersectionObserver
  onTestFinished(() => {
    globalThis.IntersectionObserver = original
  })
  /** 지켜보는 요소의 inView(el) 결과를 교차 이벤트로 보낸다. onlyChanged 면 마지막으로 알린 상태와 다른 요소만. */
  function notify(inView: (el: Element) => boolean, onlyChanged: boolean) {
    act(() => {
      for (const o of [...observers]) {
        const entries: IntersectionObserverEntry[] = []
        for (const [target, last] of [...o.targets]) {
          const isIntersecting = inView(target)
          if (onlyChanged && isIntersecting === last) continue
          // 콜백보다 먼저 적는다 — 콜백 안의 unobserve 가 뒤의 기록에 덮이지 않게.
          o.targets.set(target, isIntersecting)
          entries.push({ target, isIntersecting } as IntersectionObserverEntry)
        }
        if (entries.length > 0) o.callback(entries, o.self)
      }
    })
  }
  /** 지켜보는 요소마다 inView(el) 결과로 교차 이벤트를 보낸다(상태가 그대로여도 늘 알린다). */
  function set(inView: (el: Element) => boolean) {
    notify(inView, false)
  }
  return {
    set,
    /**
     * done() 이 통과할 때까지 상태가 바뀐(아직 안 알린 것 포함) 요소에 신호를 보내고 done 의 값을 돌려준다(inView 기본은 지켜보는 요소가 모두 보임).
     * 진짜 관찰자는 상태가 바뀔 때만 알린다 — 되풀이해 알리면 화면이 실패를 그리기 전에 실패한 요청이 두 번 나간 것처럼 보인다(WP-3653).
     * 지켜보기 전에 보낸 신호는 받을 대상이 없어 사라지는데, 느린 CI 에서는 화면이 그려진 뒤에야 목록 끝을 지켜보기 시작할 수 있다(WP-3264·WP-3288). 이미 통과하면 더 보내지 않는다 —
     * 더 보내면 그다음 쪽까지 불린다. 끝내 통과하지 못하면 done 의 오류로 실패한다. done 은 동기여야 한다(findBy 말고 getBy).
     */
    setUntil<T>(done: () => T, inView: (el: Element) => boolean = () => true): Promise<T> {
      return waitFor(() => {
        try {
          return done()
        } catch {
          notify(inView, true)
          return done()
        }
      })
    },
    /** 지금 지켜보는 요소들(disconnect·unobserve 한 것은 없다). */
    watching(): Element[] {
      return [...observers].flatMap((o) => [...o.targets.keys()])
    },
  }
}
