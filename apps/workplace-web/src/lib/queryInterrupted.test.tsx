// 끊겨 멈춘 적이 있고 아직 데이터가 없는지 기억하는 훅(WP-3473) — 상태 객체를 props 로 바꿔 가며 본다.
import type { FetchStatus } from '@tanstack/react-query'
import { renderHook } from '@testing-library/react'
import { describe, expect, test } from 'vitest'

import { useInterruptedWithoutData } from './queryFailure'

type Props = { q: { data?: unknown; fetchStatus: FetchStatus; isError: boolean }; key_?: unknown }

const paused = { data: undefined, fetchStatus: 'paused' as const, isError: false }
const fetching = { ...paused, fetchStatus: 'fetching' as const }

/** 처음 상태로 훅을 띄우고, 다음 상태를 넣어 그 판정을 돌려주는 함수를 준다. */
function track(q: Props['q'], key_: unknown = 'a') {
  const view = renderHook((p: Props) => useInterruptedWithoutData(p.q, p.key_), { initialProps: { q, key_ } as Props })
  return {
    result: view.result,
    next: (nextQ: Props['q'], nextKey: unknown = key_) => {
      view.rerender({ q: nextQ, key_: nextKey })
      return view.result.current
    },
  }
}

describe('useInterruptedWithoutData', () => {
  test('처음부터 받는 중이면 끊김이 아니다', () => {
    expect(track(fetching).result.current).toBe(false)
  })

  test('멈추면 참이고, 다시 받는 중에도 참이다', () => {
    const h = track(paused)
    expect(h.result.current).toBe(true)
    expect(h.next(fetching)).toBe(true)
  })

  test('데이터가 오면 거짓이고, 그 뒤 데이터 없이 받아도 되살아나지 않는다', () => {
    const h = track(paused)
    expect(h.next({ data: [], fetchStatus: 'idle', isError: false })).toBe(false)
    expect(h.next(fetching)).toBe(false)
  })

  test('실패로 끝나면 거짓이고 다시 부르는 중에도 거짓이다', () => {
    const h = track(paused)
    expect(h.next({ data: undefined, fetchStatus: 'idle', isError: true })).toBe(false)
    expect(h.next(fetching)).toBe(false)
  })

  test('key 가 바뀌면 넘어가지 않고, 돌아와도 되살아나지 않는다', () => {
    const h = track(paused, 'a')
    expect(h.next(fetching, 'b')).toBe(false)
    expect(h.next(fetching, 'a')).toBe(false)
  })
})
