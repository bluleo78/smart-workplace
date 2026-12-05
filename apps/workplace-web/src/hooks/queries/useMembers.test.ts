// fetchAllMembers(WP-2316) — 「모든 이슈」 담당자 칩이 첫 100명에서 끊기지 않게 구성원을 마지막 페이지까지 받는다.
import { describe, expect, it, vi } from 'vitest'

import type { MemberSummary } from '../../types/member'
import { fetchAllMembers } from './useMembers'

const member = (n: number) => ({ userId: n, username: `u${n}`, name: `사람 ${n}` }) as unknown as MemberSummary
const all = Array.from({ length: 230 }, (_, i) => member(i + 1))

describe('fetchAllMembers', () => {
  it('100명씩 마지막 페이지까지 받아 한 목록으로 합친다', async () => {
    const fetchPage = vi.fn(async (p: number, size: number) => ({
      content: all.slice(p * size, (p + 1) * size),
      page: p,
      size,
      totalElements: all.length,
      totalPages: Math.ceil(all.length / size),
    }))
    const res = await fetchAllMembers(fetchPage)
    expect(fetchPage.mock.calls).toEqual([
      [0, 100],
      [1, 100],
      [2, 100],
    ])
    expect(res.map((m) => m.userId)).toEqual(all.map((m) => m.userId))
  })

  it('두 페이지에 걸친 사람은 한 번만 남기고, 빈 목록(totalPages 0)은 한 번만 요청한다', async () => {
    const fetchPage = vi.fn(async (p: number) =>
      p === 0
        ? { content: all.slice(0, 100), page: 0, size: 100, totalElements: 101, totalPages: 2 }
        : { content: [all[99], all[100]], page: 1, size: 100, totalElements: 101, totalPages: 2 },
    )
    expect((await fetchAllMembers(fetchPage)).map((m) => m.userId)).toEqual(all.slice(0, 101).map((m) => m.userId))

    const empty = vi.fn(async () => ({ content: [], page: 0, size: 100, totalElements: 0, totalPages: 0 }))
    expect(await fetchAllMembers(empty)).toEqual([])
    expect(empty).toHaveBeenCalledTimes(1)
  })
})
