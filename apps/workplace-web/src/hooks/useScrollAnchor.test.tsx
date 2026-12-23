// useScrollAnchor — 앞쪽 항목이 늘어도 보던 항목을 같은 자리에 두는 보정 훅 테스트 (WP-2241).
// jsdom 은 레이아웃이 없으니 clientHeight·scrollTop 을 흉내 낸 div 를 넘기고, scrollTop 에 쓰인 값을 읽어 보정을 확인한다.
import { act, renderHook } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'

import { prefixOffsets } from '@/lib/rowWindow'

import { useScrollAnchor } from './useScrollAnchor'

/** clientHeight·scrollTop 을 가진 스크롤 영역 대역. scrollTo({top}) 로 옮긴 값은 writes 에 쌓인다. */
function makeScrollEl(scrollTop: number, clientHeight = 600) {
  const el = document.createElement('div')
  let top = scrollTop
  const writes: number[] = []
  Object.defineProperty(el, 'clientHeight', { configurable: true, get: () => clientHeight })
  Object.defineProperty(el, 'scrollTop', { configurable: true, get: () => top, set: (v: number) => (top = v) })
  el.scrollTo = ((opts: ScrollToOptions) => {
    top = opts.top ?? top
    writes.push(top)
  }) as typeof el.scrollTo
  return { el, writes }
}

/** 키 k0..k(n-1), 균일 40px 항목. */
const keysOf = (n: number, prefix = 'k') => Array.from({ length: n }, (_, i) => `${prefix}${i}`)
const offsetsOf = (n: number) => prefixOffsets(Array.from({ length: n }, () => 40))

const scrollTo = (el: HTMLElement, top: number) =>
  act(() => {
    el.scrollTop = top
    el.dispatchEvent(new Event('scroll'))
  })

describe('useScrollAnchor', () => {
  it('앞쪽에 항목이 끼면 같은 키의 항목이 같은 자리에 오도록 scrollTop 을 늘린다', () => {
    const { el, writes } = makeScrollEl(0)
    const keys = keysOf(100)
    const { rerender } = renderHook((p) => useScrollAnchor(el, true, p.keys, p.offsets, 32), {
      initialProps: { keys, offsets: offsetsOf(100) },
    })
    scrollTo(el, 1234) // 화면 맨 위 첫 항목 = k30 (아랫면 1240 > 1234)
    writes.length = 0
    // 앞에 항목 30개(x0..x29)가 끼어 k30 의 오프셋이 1200 커진다.
    rerender({ keys: [...keysOf(30, 'x'), ...keys], offsets: offsetsOf(130) })
    expect(writes).toEqual([1234 + 1200])
  })

  it('맨 위(scrollTop 0)에서는 앞쪽에 항목이 끼어도 보정하지 않는다 — 맨 위에 있던 사용자가 밀려나지 않게', () => {
    const { el, writes } = makeScrollEl(0)
    const keys = keysOf(100)
    const { rerender } = renderHook((p) => useScrollAnchor(el, true, p.keys, p.offsets, 32), {
      initialProps: { keys, offsets: offsetsOf(100) },
    })
    scrollTo(el, 0)
    writes.length = 0
    rerender({ keys: [...keysOf(30, 'x'), ...keys], offsets: offsetsOf(130) })
    expect(writes).toEqual([])
  })

  it('앵커 위치가 그대로(뒤에만 항목이 붙음)이면 scrollTop 을 건드리지 않는다', () => {
    const { el, writes } = makeScrollEl(0)
    const keys = keysOf(100)
    const { rerender } = renderHook((p) => useScrollAnchor(el, true, p.keys, p.offsets, 32), {
      initialProps: { keys, offsets: offsetsOf(100) },
    })
    scrollTo(el, 1234)
    writes.length = 0
    rerender({ keys: [...keys, ...keysOf(30, 'y')], offsets: offsetsOf(130) })
    expect(writes).toEqual([])
  })

  it('1px 이하 차이는 건드리지 않는다', () => {
    const { el, writes } = makeScrollEl(0)
    const keys = keysOf(100)
    const { rerender } = renderHook((p) => useScrollAnchor(el, true, p.keys, p.offsets, 32), {
      initialProps: { keys, offsets: offsetsOf(100) },
    })
    scrollTo(el, 1234)
    writes.length = 0
    // 모든 항목 높이가 0.01px 씩 늘어 앵커(k30)의 오프셋이 0.3px 밀린다.
    rerender({ keys, offsets: prefixOffsets(Array.from({ length: 100 }, () => 40.01)) })
    expect(writes).toEqual([])
  })

  it('앵커 항목이 스스로 옮겨 가면 따라가지 않고 다음 항목을 제자리에 둔다', () => {
    const { el, writes } = makeScrollEl(0)
    const keys = keysOf(100)
    const { rerender } = renderHook((p) => useScrollAnchor(el, true, p.keys, p.offsets, 32), {
      initialProps: { keys, offsets: offsetsOf(100) },
    })
    scrollTo(el, 1234) // 앵커 k30, 다음 항목 k31
    writes.length = 0
    // k30 이 맨 뒤로 — k31 이 한 칸(40px) 당겨진 만큼만 줄인다.
    const others = keys.filter((k) => k !== 'k30')
    rerender({ keys: [...others, 'k30'], offsets: offsetsOf(100) })
    expect(writes).toEqual([1234 - 40])
    // 다시 맨 앞으로 옮겨 가면 앵커(k29)는 제 순서를 지켜 한 칸 밀린 만큼 늘린다.
    writes.length = 0
    rerender({ keys: ['k30', ...others], offsets: offsetsOf(100) })
    expect(writes).toEqual([1234])
  })

  it('보던 행의 위아래 행이 함께 맨 앞으로 옮겨 가도 보던 행을 제자리에 둔다 (WP-3301)', () => {
    const { el, writes } = makeScrollEl(0)
    const keys = keysOf(100)
    const { rerender } = renderHook((p) => useScrollAnchor(el, true, p.keys, p.offsets, 32), {
      initialProps: { keys, offsets: offsetsOf(100) },
    })
    scrollTo(el, 1234) // 앵커 k30, 위아래 행 k29·k31
    writes.length = 0
    // k30 앞에 한 행(k31)이 늘었으니 한 칸(40px)만 늘린다.
    rerender({ keys: ['k29', 'k31', ...keys.filter((k) => k !== 'k29' && k !== 'k31')], offsets: offsetsOf(100) })
    expect(writes).toEqual([1234 + 40])
  })

  it('보던 행이 다음 행과 함께 맨 앞으로 옮겨 가면 그다음 행을 제자리에 둔다 (WP-3301)', () => {
    const { el, writes } = makeScrollEl(0)
    const keys = keysOf(100)
    const { rerender } = renderHook((p) => useScrollAnchor(el, true, p.keys, p.offsets, 32), {
      initialProps: { keys, offsets: offsetsOf(100) },
    })
    scrollTo(el, 1234) // 앵커 k30, 다음 행 k31, 그다음 k32
    writes.length = 0
    // 새 행(new)도 맨 앞에 끼어 k32 가 한 칸(40px) 밀린다 — 그만큼만 늘린다(보정을 포기한 것과 가린다).
    rerender({ keys: ['new', 'k30', 'k31', ...keys.filter((k) => k !== 'k30' && k !== 'k31')], offsets: offsetsOf(101) })
    expect(writes).toEqual([1234 + 40])
  })

  it('화면 밖의 많은 행이 한꺼번에 맨 앞으로 옮겨 가도 보던 행을 제자리에 둔다 (WP-3301)', () => {
    const { el, writes } = makeScrollEl(0) // 600px = 15행
    const keys = keysOf(100)
    const { rerender } = renderHook((p) => useScrollAnchor(el, true, p.keys, p.offsets, 32), {
      initialProps: { keys, offsets: offsetsOf(100) },
    })
    scrollTo(el, 1234) // 앵커 k30
    writes.length = 0
    // 화면 아래의 k50~k99(건너뛴 k0~k49 와 같은 수)가 맨 앞으로 — k30 앞에 는 50행만큼 늘린다.
    rerender({ keys: [...keys.slice(50), ...keys.slice(0, 50)], offsets: offsetsOf(100) })
    expect(writes).toEqual([1234 + 50 * 40])
  })

  it('앵커 키가 사라지면(필터·접힘) 보정하지 않는다', () => {
    const { el, writes } = makeScrollEl(0)
    const { rerender } = renderHook((p) => useScrollAnchor(el, true, p.keys, p.offsets, 32), {
      initialProps: { keys: keysOf(100), offsets: offsetsOf(100) },
    })
    scrollTo(el, 1234)
    writes.length = 0
    rerender({ keys: keysOf(100, 'z'), offsets: offsetsOf(100) })
    expect(writes).toEqual([])
  })

  it('enabled=false 이면 보정하지 않고 다시 켜도 옛 앵커를 쓰지 않는다', () => {
    const { el, writes } = makeScrollEl(0)
    const keys = keysOf(100)
    const { rerender } = renderHook((p) => useScrollAnchor(el, p.on, keys, p.offsets, 32), {
      initialProps: { on: true, offsets: offsetsOf(100) },
    })
    scrollTo(el, 1234)
    rerender({ on: false, offsets: offsetsOf(100) })
    writes.length = 0
    rerender({ on: false, offsets: prefixOffsets(Array.from({ length: 100 }, () => 50)) })
    expect(writes).toEqual([])
    // 꺼진 동안 쌓인 변화는 다시 켤 때 옛 앵커로 보정하지 않는다(앵커는 켜질 때 새로 기록).
    rerender({ on: true, offsets: prefixOffsets(Array.from({ length: 100 }, () => 60)) })
    expect(writes).toEqual([])
  })

  it('높이 측정값이 바뀌어 오프셋이 달라져도(thead 포함) 화면상 위치를 지킨다', () => {
    const { el, writes } = makeScrollEl(0)
    const keys = keysOf(100)
    const { rerender } = renderHook((p) => useScrollAnchor(el, true, keys, p.offsets, p.thead), {
      initialProps: { offsets: offsetsOf(100), thead: 32 },
    })
    scrollTo(el, 1234) // 앵커 k30(1200~1240): 화면 맨 위에서 윗면까지 delta = 1200 - (1234-32) = -2 (윗부분이 thead 에 일부 가려짐)
    writes.length = 0
    // 행 높이 38px 로 다시 측정 — 앵커(k30)의 오프셋 1200 → 1140. delta 는 그대로라 scrollTop = 1140 + 2 + 32 = 1174.
    rerender({ offsets: prefixOffsets(Array.from({ length: 100 }, () => 38)), thead: 32 })
    expect(writes).toHaveLength(1)
    expect(writes[0]).toBeCloseTo(1234 - 60, 5)
  })

  it('resetKey 가 바뀐 커밋은 옛 앵커 행으로 보정하지 않는다 — 필터·묶음이 바뀌어 맨 위로 가는 때', () => {
    const { el, writes } = makeScrollEl(0)
    const keys = keysOf(100)
    const { rerender } = renderHook((p) => useScrollAnchor(el, true, p.keys, p.offsets, 32, p.reset), {
      initialProps: { keys, offsets: offsetsOf(100), reset: 'a' },
    })
    scrollTo(el, 1234)
    writes.length = 0
    // 같은 키가 새 목록 앞쪽에 30개 끼었지만 resetKey 도 바뀌었다 — 옛 앵커(k30)를 찾아 스크롤하지 않는다.
    const afterReset = [...keysOf(30, 'x'), ...keys]
    rerender({ keys: afterReset, offsets: offsetsOf(130), reset: 'b' })
    expect(writes).toEqual([])
    // 그 뒤 같은 resetKey 에서는 새로 기록한 앵커로 다시 보정한다 — 새 목록(x0..x29,k0..)의 1234 위치(x30 = k0 이 아닌 새 목록의 항목)에서 앞에 10개가 끼면 10 × 40px 만큼 늘린다.
    scrollTo(el, 1234)
    writes.length = 0
    rerender({ keys: [...keysOf(10, 'w'), ...afterReset], offsets: offsetsOf(140), reset: 'b' })
    expect(writes).toEqual([1234 + 10 * 40])
  })

  it('영역 높이가 0(숨김)이면 보정하지 않는다', () => {
    const { el, writes } = makeScrollEl(0, 0)
    const keys = keysOf(100)
    const { rerender } = renderHook((p) => useScrollAnchor(el, true, p.keys, p.offsets, 32), {
      initialProps: { keys, offsets: offsetsOf(100) },
    })
    scrollTo(el, 1234)
    writes.length = 0
    rerender({ keys: [...keysOf(30, 'x'), ...keys], offsets: offsetsOf(130) })
    expect(writes).toEqual([])
  })

  it('unmount 하면 달았던 scroll 리스너를 같은 함수로 뗀다', () => {
    const { el } = makeScrollEl(0)
    const add = vi.spyOn(el, 'addEventListener')
    const remove = vi.spyOn(el, 'removeEventListener')
    const { unmount } = renderHook(() => useScrollAnchor(el, true, keysOf(10), offsetsOf(10), 32))
    const added = add.mock.calls.find(([type]) => type === 'scroll')
    expect(added).toBeDefined()
    unmount()
    expect(remove).toHaveBeenCalledWith('scroll', added![1])
  })
})
