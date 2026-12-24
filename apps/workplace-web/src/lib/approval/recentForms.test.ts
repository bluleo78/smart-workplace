// @vitest-environment jsdom
// 최근 쓴 결재 양식 기억(WP-3399) — 순서·상한, 깨진 기록, 사용자·워크스페이스 분리.
import { beforeEach, describe, expect, it, vi } from 'vitest'

import { memoryStorage } from '@/test/memoryStorage'

import { userScopedKey } from '../userScopedKey'
import { readRecentForms, rememberRecentForm } from './recentForms'

const me = { userId: 1, tenantId: 1 }
const key = userScopedKey('approval-recent-forms', me)

describe('최근 쓴 양식', () => {
  beforeEach(() => {
    vi.stubGlobal('localStorage', memoryStorage())
  })

  it('맨 앞에 넣고 중복 없이 3개까지만 남긴다', () => {
    for (const id of [1, 2, 3]) rememberRecentForm(me, id)
    expect(readRecentForms(me)).toEqual([3, 2, 1])
    rememberRecentForm(me, 1)
    expect(readRecentForms(me)).toEqual([1, 3, 2])
    rememberRecentForm(me, 4)
    expect(readRecentForms(me)).toEqual([4, 1, 3])
  })

  it.each([['{깨짐'], ['{"a":1}'], ['null'], ['7']])('깨진 기록(%s)은 빈 목록이고 다시 기록할 수 있다', (raw) => {
    localStorage.setItem(key, raw)
    expect(readRecentForms(me)).toEqual([])
    rememberRecentForm(me, 5)
    expect(readRecentForms(me)).toEqual([5])
  })

  it('숫자가 아닌 항목은 버린다', () => {
    localStorage.setItem(key, JSON.stringify(['1', 2, null, { id: 3 }, 1.5, 4]))
    expect(readRecentForms(me)).toEqual([2, 4])
  })

  it('겹친 id 는 앞의 것 하나만 남긴다', () => {
    localStorage.setItem(key, JSON.stringify([1, 1, 2, 1, 3]))
    expect(readRecentForms(me)).toEqual([1, 2, 3])
  })

  it('사용자·워크스페이스가 다르면 섞이지 않는다', () => {
    rememberRecentForm(me, 1)
    expect(readRecentForms({ userId: 2, tenantId: 1 })).toEqual([])
    expect(readRecentForms({ userId: 1, tenantId: 2 })).toEqual([])
  })

  it('주인이 없으면 빈 목록이고 기록하지 않는다', () => {
    rememberRecentForm(null, 1)
    expect(readRecentForms(null)).toEqual([])
    expect(localStorage.length).toBe(0)
  })
})
