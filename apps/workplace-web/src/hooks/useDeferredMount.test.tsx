// useDeferredMount — 첫 렌더에는 false, 첫 페인트 뒤 transition 으로 true, 한 번 true 면 유지(WP-2803).
// RTL render 는 act 안에서 effect·transition 을 모두 flush 하므로 「렌더마다의 값」을 기록해 순서(false → true)를 본다.
import { act, render } from '@testing-library/react'
import { describe, expect, it } from 'vitest'

import { useDeferredMount } from './useDeferredMount'

/** 렌더될 때마다 훅 값을 log 에 쌓는 프로브. */
function Probe({ log, tick, enabled }: { log: boolean[]; tick: number; enabled?: boolean }) {
  const ready = useDeferredMount(enabled)
  log.push(ready)
  return <span data-tick={tick}>{String(ready)}</span>
}

describe('useDeferredMount', () => {
  it('처음엔_false_flush뒤_true', () => {
    const log: boolean[] = []
    const { container } = render(<Probe log={log} tick={0} />)
    // 첫 렌더는 false, 그 뒤(act 가 flush 한 transition) true 로 바뀐다.
    expect(log[0]).toBe(false)
    expect(log.at(-1)).toBe(true)
    expect(container.textContent).toBe('true')
  })

  it('한번_true면_유지', () => {
    const log: boolean[] = []
    const { rerender } = render(<Probe log={log} tick={0} />)
    const afterReady = log.length
    act(() => rerender(<Probe log={log} tick={1} />))
    act(() => rerender(<Probe log={log} tick={2} />))
    // 준비된 뒤의 렌더는 전부 true — 다시 false 로 돌아가지 않는다.
    expect(log.slice(afterReady - 1).every((v) => v === true)).toBe(true)
    expect(log.length).toBeGreaterThan(afterReady)
  })

  it('enabled_false면_처음부터_true_재렌더_없음', () => {
    const log: boolean[] = []
    render(<Probe log={log} tick={0} enabled={false} />)
    // 지연할 게 없으면 effect 뒤 한 번 더 그리지 않는다 — 렌더 1번, 값은 true.
    expect(log).toEqual([true])
  })

  it('enabled_는_마운트_때_값만_본다', () => {
    const log: boolean[] = []
    const { rerender } = render(<Probe log={log} tick={0} enabled={false} />)
    act(() => rerender(<Probe log={log} tick={1} enabled />))
    // 마운트 뒤에 켜져도 다시 false(스켈레톤)로 돌아가지 않는다.
    expect(log.every((v) => v === true)).toBe(true)
  })
})
