// 노트 스페이스 삭제 메뉴 노출 판정(WP-580) — TEAM + OWNER 만, 프로젝트 노트 공간은 제외(WP-1480).
import { describe, expect, it } from 'vitest'

import { canDeleteWikiSpace, canRenameWikiSpace } from './wikiSpaces'

describe('canDeleteWikiSpace', () => {
  it('팀 스페이스 OWNER 만 지울 수 있다', () => {
    expect(canDeleteWikiSpace({ type: 'TEAM', role: 'OWNER' })).toBe(true)
  })

  it('팀 스페이스라도 EDITOR·VIEWER 는 지울 수 없다', () => {
    expect(canDeleteWikiSpace({ type: 'TEAM', role: 'EDITOR' })).toBe(false)
    expect(canDeleteWikiSpace({ type: 'TEAM', role: 'VIEWER' })).toBe(false)
  })

  it('개인 스페이스는 OWNER 여도 지울 수 없다 — 다음 접속 때 다시 생긴다', () => {
    expect(canDeleteWikiSpace({ type: 'PERSONAL', role: 'OWNER' })).toBe(false)
  })

  it('프로젝트 노트 공간은 OWNER 여도 지울 수 없다(WP-1480) — 프로젝트를 따라가는 공간이다', () => {
    expect(canDeleteWikiSpace({ type: 'TEAM', role: 'OWNER', projectKey: 'WP' })).toBe(false)
    expect(canDeleteWikiSpace({ type: 'TEAM', role: 'OWNER', projectKey: null })).toBe(true)
  })

  it('스페이스를 아직 모르면(로딩 중·없는 주소) 지울 수 없다', () => {
    expect(canDeleteWikiSpace(null)).toBe(false)
    expect(canDeleteWikiSpace(undefined)).toBe(false)
  })
})

// 노트 스페이스 이름 바꾸기 메뉴 노출 판정(WP-2271) — 삭제와 같은 규칙: TEAM + OWNER, 프로젝트 노트 공간 제외.
describe('canRenameWikiSpace', () => {
  it('팀 스페이스 OWNER 만 이름을 바꿀 수 있다', () => {
    expect(canRenameWikiSpace({ type: 'TEAM', role: 'OWNER' })).toBe(true)
  })

  it('팀 스페이스라도 EDITOR 는 바꿀 수 없다', () => {
    expect(canRenameWikiSpace({ type: 'TEAM', role: 'EDITOR' })).toBe(false)
  })

  it('개인 스페이스는 OWNER 여도 바꿀 수 없다', () => {
    expect(canRenameWikiSpace({ type: 'PERSONAL', role: 'OWNER' })).toBe(false)
  })

  it('프로젝트 노트 공간은 OWNER 여도 바꿀 수 없다 — 프로젝트 이름을 따라간다', () => {
    expect(canRenameWikiSpace({ type: 'TEAM', role: 'OWNER', projectKey: 'WP' })).toBe(false)
  })

  it('스페이스를 아직 모르면 바꿀 수 없다', () => {
    expect(canRenameWikiSpace(null)).toBe(false)
  })
})
