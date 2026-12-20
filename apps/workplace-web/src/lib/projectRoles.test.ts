// 프로젝트 멤버 역할 라벨·고르기 목록 테스트 (WP-3066)
import { describe, expect, it } from 'vitest'

import { projectRoleLabel, roleOptionsFor } from './projectRoles'

describe('projectRoles (WP-3066)', () => {
  it('역할 글자: OWNER 소유자·MEMBER 멤버·VIEWER 보기 전용', () => {
    expect(projectRoleLabel('OWNER')).toBe('소유자')
    expect(projectRoleLabel('MEMBER')).toBe('멤버')
    expect(projectRoleLabel('VIEWER')).toBe('보기 전용')
  })

  it('사람은 멤버·보기 전용·소유자, AI 는 멤버·소유자(보기 전용 불가)', () => {
    expect(roleOptionsFor('HUMAN')).toEqual(['MEMBER', 'VIEWER', 'OWNER'])
    expect(roleOptionsFor('AGENT')).toEqual(['MEMBER', 'OWNER'])
  })
})
