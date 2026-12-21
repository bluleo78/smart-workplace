// apps/workplace-web/src/lib/adminActions.ts
// 관리 화면(구성원·역할) 안 쓰기 단추를 「서버 API 가 요구하는 권한」대로 보일지 정하는 순수 판정(WP-3109).
// 화면은 이 표 하나를 보고 단추를 숨긴다 — 허용 권한이 없으면 비활성이 아니라 보이지 않게 한다.

/** 단추별 표시 여부. */
export interface AdminActions {
  /** 구성원 추가 — POST /users 가 user:write + role:assign 을 함께 요구한다. */
  addMember: boolean
  /** 구성원 활성/비활성 — PUT /users/{id}/active = user:write. */
  setUserActive: boolean
  /** 역할 할당 — PUT /users/{id}/roles = role:assign, 할당할 역할 목록을 읽어야 하니 role:read 도 필요. */
  assignRoles: boolean
  /** 역할 목록 조회(GET /roles) — role:read. 구성원 목록의 역할 필터·역할 할당 목록이 쓴다. */
  readRoles: boolean
  /** 역할 생성·수정 — POST/PUT /roles = role:write. */
  writeRole: boolean
  /** 역할 삭제 — DELETE /roles/{id} = role:delete. */
  deleteRole: boolean
  /** 역할 권한 편집 — PUT /roles/{id}/permissions = role:write, 권한 카탈로그(GET /permissions = permission:read)도 필요. */
  editRolePermissions: boolean
}

/**
 * 내 권한으로 쓰기 단추 판정을 만든다. ADMIN 이면 서버가 모두 허용하므로 전부 true,
 * 아니면 각 API 가 요구하는 권한 코드를 모두 가졌는지로 정한다.
 */
export function adminActions(access: { isAdmin: boolean; permissions: readonly string[] }): AdminActions {
  // ADMIN 은 서버가 모두 허용하니 어떤 권한 코드든 가진 것으로 본다 — 규칙표는 이 하나뿐
  const has = (code: string) => access.isAdmin || access.permissions.includes(code)
  return {
    addMember: has('user:write') && has('role:assign'),
    setUserActive: has('user:write'),
    assignRoles: has('role:assign') && has('role:read'),
    readRoles: has('role:read'),
    writeRole: has('role:write'),
    deleteRole: has('role:delete'),
    editRolePermissions: has('role:write') && has('permission:read'),
  }
}
