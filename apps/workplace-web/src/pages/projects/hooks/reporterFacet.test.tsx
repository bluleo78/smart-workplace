// 「보고자」 facet(WP-2320) — 담당자 facet 과 달리 「미지정」이 없고, 「나」는 로그인 사용자가 멤버일 때만 맨 위에 둔다.
import { describe, expect, it } from 'vitest'

import type { MemberResponse } from '../../../types/project'
import { buildReporterFacet } from './reporterFacet'

const member = (userId: number, name: string) => ({ userId, username: name, name }) as unknown as MemberResponse
const members = [member(1, '김'), member(2, '이'), member(3, '박')]

describe('buildReporterFacet', () => {
  it('내가 멤버이면 「나 (이름)」이 맨 위, 나머지는 멤버 순서 — 「미지정」은 없다', () => {
    const facet = buildReporterFacet(members, 2)
    expect(facet.key).toBe('reporter')
    expect(facet.label).toBe('보고자')
    expect(facet.countUnit).toBe('명')
    expect(facet.options.map((o) => o.value)).toEqual([2, 1, 3])
    expect(facet.options[0].label).toBe('나 (이)')
    expect(facet.options.map((o) => o.value)).not.toContain('none')
  })

  it('내가 멤버가 아니면 「나」 없이 멤버 순서 그대로', () => {
    const facet = buildReporterFacet(members, 99)
    expect(facet.options.map((o) => o.value)).toEqual([1, 2, 3])
    expect(facet.options.some((o) => o.label.startsWith('나 ('))).toBe(false)
  })
})
