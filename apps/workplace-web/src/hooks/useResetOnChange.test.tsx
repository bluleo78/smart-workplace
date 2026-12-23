// useResetOnChange — 기준값이 바뀌면 기본값으로 되돌아가는 상태 훅.
import { act, renderHook } from '@testing-library/react'
import { describe, expect, test } from 'vitest'

import { useResetOnChange } from './useResetOnChange'

describe('useResetOnChange', () => {
  test('지금 값과 같은 값을 넣으면 다시 그리지 않는다', () => {
    let renders = 0
    const { result } = renderHook(() => {
      renders += 1
      return useResetOnChange<string | null>('a', null)
    })
    act(() => result.current[1]('row:1'))
    // React 는 상태를 바꾼 직후의 첫 「같은 값」 갱신에서 훅을 한 번 더 부를 수 있어, 두 번째부터 센다.
    act(() => result.current[1]('row:1'))
    const before = renders
    act(() => result.current[1]('row:1'))
    act(() => result.current[1]('row:1'))
    expect(renders).toBe(before)
    expect(result.current[0]).toBe('row:1')
  })

  test('기준값이 바뀌면 기본값으로 되돌아가고, 이후 같은 값도 새 기준에 저장한다', () => {
    const { result, rerender } = renderHook(({ dep }) => useResetOnChange<string | null>(dep, null), { initialProps: { dep: 'a' } })
    act(() => result.current[1]('row:1'))
    rerender({ dep: 'b' })
    expect(result.current[0]).toBeNull()
    act(() => result.current[1]('row:1'))
    expect(result.current[0]).toBe('row:1')
  })
})
