// useStableElements 훅(WP-2805) — 내용이 같은 재계산은 다시 그리기를 더 부르지 않고 같은 참조를 돌려주며, 바뀐 것만 새 객체가 된다.
import { renderHook } from '@testing-library/react'
import { describe, expect, it } from 'vitest'

import { useStableElements } from './stableElements'

describe('useStableElements', () => {
  function setup(first: { id: string; v: number }[]) {
    let renders = 0
    const hook = renderHook(({ next }) => { renders += 1; return useStableElements(next) }, { initialProps: { next: first } })
    return { hook, renders: () => renders }
  }

  it('sameContentNewArray_sameReference_noExtraRender', () => {
    const { hook, renders } = setup([{ id: 'a', v: 1 }, { id: 'b', v: 2 }])
    const first = hook.result.current
    const before = renders()
    hook.rerender({ next: [{ id: 'a', v: 1 }, { id: 'b', v: 2 }] })
    expect(hook.result.current).toBe(first)
    // 호스트 렌더는 바뀐 입력 하나에 한 번뿐이다(렌더 중 상태 조정으로 한 번 더 돌지 않는다)
    expect(renders() - before).toBe(1)
  })

  it('oneChanged_keepsOthersAndConvergesInOneExtraRender', () => {
    const { hook, renders } = setup([{ id: 'a', v: 1 }, { id: 'b', v: 2 }])
    const first = hook.result.current
    const before = renders()
    hook.rerender({ next: [{ id: 'a', v: 1 }, { id: 'b', v: 9 }] })
    expect(hook.result.current).not.toBe(first)
    expect(hook.result.current[0]).toBe(first[0])
    expect(hook.result.current[1]).toEqual({ id: 'b', v: 9 })
    // 바뀐 입력에 한 번 + 안정한 값으로 수렴하는 상태 조정 한 번
    expect(renders() - before).toBe(2)
  })
})
