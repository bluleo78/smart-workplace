// 관리 화면 쓰기 단추 판정표(adminActions) 순수 함수 테스트.
import { describe, expect, it } from 'vitest'

import { adminActions } from '@/lib/adminActions'

const as = (...permissions: string[]) => adminActions({ isAdmin: false, permissions })

describe('adminActions', () => {
  it('ADMIN 은 전부 true', () => {
    expect(adminActions({ isAdmin: true, permissions: [] })).toEqual({
      addMember: true,
      setUserActive: true,
      assignRoles: true,
      readRoles: true,
      writeRole: true,
      deleteRole: true,
      editRolePermissions: true,
    })
  })

  it('권한이 없으면 전부 false', () => {
    expect(as()).toEqual({
      addMember: false,
      setUserActive: false,
      assignRoles: false,
      readRoles: false,
      writeRole: false,
      deleteRole: false,
      editRolePermissions: false,
    })
  })

  it('user:write 만 있으면 구성원 추가는 안 되고 활성 전환만 된다', () => {
    expect(as('user:write')).toMatchObject({ addMember: false, setUserActive: true })
  })

  it('구성원 추가는 user:write + role:assign', () => {
    expect(as('user:write', 'role:assign').addMember).toBe(true)
  })

  it('역할 할당은 role:assign 만으로는 안 되고 role:read 도 있어야 한다', () => {
    expect(as('role:assign').assignRoles).toBe(false)
    expect(as('role:assign', 'role:read').assignRoles).toBe(true)
  })

  it('role:write 만 있으면 역할 쓰기는 되고 권한 편집은 안 된다', () => {
    expect(as('role:write')).toMatchObject({ writeRole: true, editRolePermissions: false })
  })

  it('role:write + permission:read 면 역할 권한 편집이 된다', () => {
    expect(as('role:write', 'permission:read').editRolePermissions).toBe(true)
  })

  it('role:delete 가 역할 삭제를 정한다', () => {
    expect(as('role:delete').deleteRole).toBe(true)
    expect(as('role:write').deleteRole).toBe(false)
  })

  it('AND 규칙의 반쪽만으로는 열리지 않는다', () => {
    // 구성원 추가 = user:write + role:assign — 한쪽만으로는 안 된다.
    expect(as('role:assign').addMember).toBe(false)
    expect(as('user:write').addMember).toBe(false)
    // 활성 전환은 user:write 만 정한다 — role:assign 으로는 안 된다.
    expect(as('role:assign').setUserActive).toBe(false)
    // 역할 권한 편집 = role:write + permission:read.
    expect(as('permission:read').editRolePermissions).toBe(false)
  })

  it('역할 목록 조회는 role:read 가 정한다', () => {
    expect(as('role:read').readRoles).toBe(true)
    expect(as('role:write').readRoles).toBe(false)
  })
})
