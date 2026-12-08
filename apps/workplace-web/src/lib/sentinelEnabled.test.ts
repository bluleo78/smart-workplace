// MessageScrollArea 의 위쪽 sentinel 켜기 판정(WP-2550) — 행을 다 그리기 전엔 앞 페이지를 요청하지 않는다.
import { describe, expect, test } from 'vitest'

import { isSentinelEnabled } from '@/lib/sentinelEnabled'

const ready = { hasOlder: true, hasContainer: true, positioned: true, pageCount: 1, contentReady: true }

describe('isSentinelEnabled', () => {
  test('older-page request is not sent before rows complete', () => {
    expect(isSentinelEnabled({ ...ready, contentReady: false })).toBe(false)
  })
  test('켜지는 조건이 모두 갖춰지면 켠다', () => {
    expect(isSentinelEnabled(ready)).toBe(true)
  })
  test.each(['hasOlder', 'hasContainer', 'positioned'] as const)('%s 가 없으면 끈다', (k) => {
    expect(isSentinelEnabled({ ...ready, [k]: false })).toBe(false)
  })
  test('불러온 페이지가 없으면 끈다', () => {
    expect(isSentinelEnabled({ ...ready, pageCount: 0 })).toBe(false)
  })
})
