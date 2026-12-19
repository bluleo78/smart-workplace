import { describe, expect, it } from 'vitest'

import type { WikiRole, WikiSpace, WikiSpaceType } from '../../types/wiki'
import { pickWikiCreateSpaceId } from './wikiEmptyNextAction'

/** 테스트용 공간 — 고르기에 쓰이는 id·type·role 만 의미가 있다. */
function space(id: number, type: WikiSpaceType, role: WikiRole): WikiSpace {
  return { id, type, name: `공간 ${id}`, ownerId: 1, role, createdAt: '2026-01-01T00:00:00Z' }
}

describe('pickWikiCreateSpaceId — 빈 상태에서 새 페이지를 만들 공간', () => {
  it('목록이 없거나 비면 null', () => {
    expect(pickWikiCreateSpaceId(undefined)).toBeNull()
    expect(pickWikiCreateSpaceId([])).toBeNull()
  })

  it('내가 주인인 개인 공간을 고른다(앞에 편집할 수 있는 팀 공간이 있어도)', () => {
    expect(pickWikiCreateSpaceId([space(1, 'TEAM', 'EDITOR'), space(2, 'PERSONAL', 'OWNER')])).toBe(2)
  })

  it('내 개인 공간이 없으면 편집할 수 있는 팀 공간이 있어도 null — 남이 보는 곳에 빈 페이지를 만들지 않는다', () => {
    expect(pickWikiCreateSpaceId([space(3, 'TEAM', 'OWNER'), space(5, 'TEAM', 'EDITOR')])).toBeNull()
  })

  it('남이 공유한 개인 공간(EDITOR·VIEWER)은 고르지 않는다', () => {
    expect(pickWikiCreateSpaceId([space(2, 'PERSONAL', 'VIEWER'), space(6, 'PERSONAL', 'EDITOR')])).toBeNull()
  })
})
