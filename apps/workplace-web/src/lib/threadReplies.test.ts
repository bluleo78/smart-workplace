import { describe, expect, it } from 'vitest'

import type { MessageResponse } from '../types/messaging'
import { orderThreadReplies } from './threadReplies'

const msg = (id: number, createdAt = '2026-12-01T00:00:00Z') => ({ id, createdAt }) as unknown as MessageResponse
const ids = (list: MessageResponse[]) => list.map((m) => m.id)

// WP-3678: 여러 쪽으로 받은 스레드 답글의 표시 순서·중복 규칙.
describe('orderThreadReplies', () => {
  it('쪽을 합쳐 순서대로 놓고, 같은 id 는 뒤쪽 쪽의 것을 한 번만 쓴다', () => {
    const later = msg(5)
    const result = orderThreadReplies([{ items: [msg(1), msg(2), msg(5)] }, { items: [msg(3), msg(4), later] }])
    expect(ids(result)).toEqual([1, 2, 3, 4, 5])
    expect(result[4]).toBe(later)
  })

  it('보내는 중(음수 id) 답글은 배열 순서대로 맨 끝에 둔다', () => {
    expect(ids(orderThreadReplies([{ items: [msg(1), msg(2), msg(-9)] }, { items: [msg(3)] }]))).toEqual([1, 2, 3, -9])
    expect(ids(orderThreadReplies([{ items: [msg(1), msg(-9), msg(-3)] }, { items: [msg(2)] }]))).toEqual([1, 2, -9, -3])
  })

  it('시각이 같으면 id 순, 다르면 id 가 작아도 시각 순이다', () => {
    expect(ids(orderThreadReplies([{ items: [msg(2), msg(1)] }]))).toEqual([1, 2])
    // 소수 초 자릿수가 달라도 시각으로 비교한다.
    const early = msg(9, '2026-12-01T00:00:00Z')
    const late = msg(4, '2026-12-01T00:00:00.500Z')
    expect(ids(orderThreadReplies([{ items: [late, early] }]))).toEqual([9, 4])
  })

  it('빈 배열은 빈 배열이다', () => {
    expect(orderThreadReplies([])).toEqual([])
  })
})
