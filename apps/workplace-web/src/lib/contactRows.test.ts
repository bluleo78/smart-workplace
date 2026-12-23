// 연락처 행 보조 글과 소속별 묶기(WP-3320) 순수 함수.
import { describe, expect, it } from 'vitest'

import type { ContactSummary } from '../types/contact'
import { contactMeta, groupByOrganization } from './contactRows'

const row = (over: Partial<ContactSummary>): ContactSummary => ({
  type: 'EXTERNAL',
  id: 1,
  name: '이름',
  email: null,
  title: null,
  organization: null,
  isFavorite: false,
  ...over,
})

describe('contactMeta', () => {
  it('외부 연락처는 「소속 · 직책」', () => {
    expect(contactMeta(row({ organization: 'Corp', title: '대표' }), false)).toBe('Corp · 대표')
  })
  it('빈 값·공백은 빼서 「·」가 남지 않는다', () => {
    expect(contactMeta(row({ organization: 'Corp', title: ' ' }), false)).toBe('Corp')
    expect(contactMeta(row({ organization: '  ', title: '대표' }), false)).toBe('대표')
    expect(contactMeta(row({}), false)).toBe('')
  })
  it('멤버는 직책만', () => {
    expect(contactMeta(row({ type: 'MEMBER', organization: 'Corp', title: '팀장' }), false)).toBe('팀장')
  })
  it('소속별 보기에서는 직책만', () => {
    expect(contactMeta(row({ organization: 'Corp', title: '대표' }), true)).toBe('대표')
  })
})

describe('groupByOrganization', () => {
  it('연속한 같은 소속을 묶고, 공백뿐인 소속과 null 은 한 묶음이다', () => {
    const items = [
      row({ id: 1, organization: 'A' }),
      row({ id: 2, organization: 'A' }),
      row({ id: 3, organization: 'B' }),
      row({ id: 4, organization: ' ' }),
      row({ id: 5, organization: null }),
    ]
    expect(groupByOrganization(items).map((g) => [g.organization, g.items.map((c) => c.id)])).toEqual([
      ['A', [1, 2]],
      ['B', [3]],
      [null, [4, 5]],
    ])
  })
  it('빈 목록은 묶음이 없다', () => {
    expect(groupByOrganization([])).toEqual([])
  })
})
