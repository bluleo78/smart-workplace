// useLastPresent(WP-3479) — null 이 아닌 마지막 값을 들고 있고, 새 값은 곧바로 돌려주는지 본다.
import { renderHook } from '@testing-library/react'
import { describe, expect, test } from 'vitest'

import { useLastPresent } from './useLastPresent'

describe('useLastPresent', () => {
  test('처음 null 이면 null, 값이 생기면 그 값, 비워지면 마지막 값, 다른 값이면 바로 새 값', () => {
    const a = { name: 'A' }
    const b = { name: 'B' }
    const { result, rerender } = renderHook(({ value }) => useLastPresent<{ name: string }>(value), {
      initialProps: { value: null as { name: string } | null },
    })
    expect(result.current).toBeNull()
    rerender({ value: a })
    expect(result.current).toBe(a)
    rerender({ value: null })
    expect(result.current).toBe(a)
    rerender({ value: b })
    expect(result.current).toBe(b)
    rerender({ value: null })
    expect(result.current).toBe(b)
  })
})
