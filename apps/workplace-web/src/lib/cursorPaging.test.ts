// 커서 페이징 합본 중복 제거 단위 테스트(WP-2898).
import { describe, expect, it } from 'vitest'

import { flattenUniqueCursorPages } from './cursorPaging'

type C = { type: 'MEMBER' | 'EXTERNAL'; id: number }
const key = (c: C) => `${c.type}-${c.id}`
const M1: C = { type: 'MEMBER', id: 1 }
const M2: C = { type: 'MEMBER', id: 2 }
const E1: C = { type: 'EXTERNAL', id: 1 }
const E3: C = { type: 'EXTERNAL', id: 3 }

describe('flattenUniqueCursorPages', () => {
  it('아직 조회 전(undefined)이면 빈 목록', () => {
    expect(flattenUniqueCursorPages(undefined, key)).toEqual([])
  })
  it('개명으로 다음 페이지에 다시 온 항목은 한 번만, 처음 나온 자리', () => {
    expect(flattenUniqueCursorPages([{ items: [M1, E1, M2] }, { items: [M2, E3] }], key)).toEqual([M1, E1, M2, E3])
  })
  it('type 이 다르면 id 가 같아도 둘 다 남는다', () => {
    expect(flattenUniqueCursorPages([{ items: [M1, E1] }], key)).toEqual([M1, E1])
  })
  it('세 페이지에 같은 항목이 와도 첫 페이지 자리에 한 번', () => {
    expect(flattenUniqueCursorPages([{ items: [M1] }, { items: [E1, M1] }, { items: [M1, E3] }], key)).toEqual([M1, E1, E3])
  })
})
