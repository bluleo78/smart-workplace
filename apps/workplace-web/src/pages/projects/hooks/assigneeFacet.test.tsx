// 멤버 facet 선택지(WP-2917) — 서버가 내린 구성원 순서(사람 → AI 그룹·순서)를 다시 정렬하지 않고 그대로 쓴다.
import { describe, expect, it } from 'vitest'

import { memberFacetOptions } from './assigneeFacet'

describe('memberFacetOptions', () => {
  it('「나」가 멤버가 아니어도 나머지는 서버 순서([사람 H, AI B, AI A]) 그대로', () => {
    const members = [
      { userId: 10, username: 'h', name: 'H' },
      { userId: 22, username: 'b', name: 'B' },
      { userId: 21, username: 'a', name: 'A' },
    ]
    const { me, others } = memberFacetOptions(members, 1)
    expect(me).toEqual([])
    expect(others.map((o) => o.value)).toEqual([10, 22, 21])
  })

  it('「나」는 따로 빼고 나머지 순서는 그대로 둔다', () => {
    const members = [
      { userId: 10, username: 'h', name: 'H' },
      { userId: 1, username: 'me', name: '나' },
      { userId: 22, username: 'b', name: 'B' },
      { userId: 21, username: 'a', name: 'A' },
    ]
    const { me, others } = memberFacetOptions(members, 1)
    expect(me.map((o) => o.value)).toEqual([1])
    expect(others.map((o) => o.value)).toEqual([10, 22, 21])
  })
})
