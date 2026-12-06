// @vitest-environment jsdom
// 읽음 기준점 상세 고르기(WP-2453) — 평소엔 지금 상세(캐시 옛 값 → 새 값), 이 화면에서 참여했을 때만 참여 직전 값을 얼린다.
import { act, renderHook } from '@testing-library/react'
import { describe, expect, test } from 'vitest'

import type { ChannelResponse } from '@/types/messaging'

import { createChannel } from '../../e2e/factories/messaging.factory'
import { useReadBaselineDetail } from './useReadBaselineDetail'

function render(initial: ChannelResponse | undefined) {
  return renderHook(({ d }) => useReadBaselineDetail(d), { initialProps: { d: initial } })
}

describe('useReadBaselineDetail', () => {
  test('멤버가 캐시의 옛 상세로 들어온 뒤 다시 받은 상세가 오면 새 읽음 기준점을 쓴다', () => {
    const cached = createChannel({ id: 1, member: true, lastReadMessageId: 100 })
    const { result, rerender } = render(cached)
    expect(result.current.markSource?.lastReadMessageId).toBe(100)
    rerender({ d: { ...cached, lastReadMessageId: 150 } })
    expect(result.current.markSource?.lastReadMessageId).toBe(150)
  })

  test('이 화면에서 참여(freeze)하면 다시 받은 멤버 상세 대신 참여 직전 상세를 계속 쓴다', () => {
    const before = createChannel({ id: 1, member: false, role: null, lastReadMessageId: null })
    const { result, rerender } = render(before)
    act(() => result.current.freeze())
    rerender({ d: { ...before, member: true, role: 'MEMBER', lastReadMessageId: 40 } })
    expect(result.current.markSource).toBe(before)
    rerender({ d: { ...before, member: true, role: 'MEMBER', lastReadMessageId: 41 } })
    expect(result.current.markSource).toBe(before)
  })

  test('freeze 없이 캐시의 비멤버 상세가 멤버 상세로 다시 받아지면(다른 곳에서 참여) 새 기준점을 쓴다', () => {
    const cached = createChannel({ id: 1, member: false, role: null, lastReadMessageId: null })
    const { result, rerender } = render(cached)
    const fresh = { ...cached, member: true, role: 'MEMBER' as const, lastReadMessageId: 40 }
    rerender({ d: fresh })
    expect(result.current.markSource).toBe(fresh)
  })

  test('멤버 상세에서 freeze 를 불러도 얼리지 않는다', () => {
    const member = createChannel({ id: 1, member: true, lastReadMessageId: 10 })
    const { result, rerender } = render(member)
    act(() => result.current.freeze())
    const next = { ...member, lastReadMessageId: 20 }
    rerender({ d: next })
    expect(result.current.markSource).toBe(next)
  })

  test('다른 채널 상세가 오면 얼린 상세를 쓰지 않는다', () => {
    const before = createChannel({ id: 1, member: false, role: null, lastReadMessageId: null })
    const { result, rerender } = render(before)
    act(() => result.current.freeze())
    const other = createChannel({ id: 2, member: true, lastReadMessageId: 7 })
    rerender({ d: other })
    expect(result.current.markSource).toBe(other)
  })
})
