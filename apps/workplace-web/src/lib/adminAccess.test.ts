// 관리 화면→권한 표(adminAccess) 순수 함수 테스트.
import { describe, expect, it } from 'vitest'

import { RAIL_MODULES } from '@/components/layout/appRailModules'
import {
  ADMIN_SCREENS,
  canOpenAdminScreen,
  findAdminScreen,
  requiredPermissionLabel,
} from '@/lib/adminAccess'

/** 주소로 화면을 꼭 찾아 돌려준다(없으면 테스트 실패). */
function screenOf(pathname: string) {
  const screen = findAdminScreen(pathname)
  if (!screen) throw new Error(`화면을 찾지 못함: ${pathname}`)
  return screen
}

const none = { isAdmin: false, permissions: [] as string[] }

describe('findAdminScreen', () => {
  it('감사 로그 주소는 끝 슬래시가 있어도 감사 로그 화면이다', () => {
    expect(findAdminScreen('/settings/audit-logs')?.label).toBe('감사 로그')
    expect(findAdminScreen('/settings/audit-logs/')?.label).toBe('감사 로그')
  })

  it('하위 경로는 상위 화면이 맡는다', () => {
    expect(findAdminScreen('/settings/users/5')?.label).toBe('구성원')
    expect(findAdminScreen('/settings/roles/3')?.label).toBe('역할')
    expect(findAdminScreen('/settings/agents/locations')?.label).toBe('에이전트')
    expect(findAdminScreen('/settings/agents/accounts')?.label).toBe('에이전트')
    expect(findAdminScreen('/settings/agents/7')?.label).toBe('에이전트')
    expect(findAdminScreen('/settings/ai-status/history')?.label).toBe('AI 현황')
    // WP-3368 끝 슬래시 주소도 AI 정책 화면이다
    expect(findAdminScreen('/settings/ai-policy/')?.label).toBe('AI 정책')
  })

  it('결재 설정은 레일의 결재와 같은 아이콘이다(WP-3303)', () => {
    expect(findAdminScreen('/settings/apps/approval')?.icon).toBe(RAIL_MODULES.find((m) => m.href === '/approval')?.icon)
  })

  it('경로 경계가 아니거나 관리 화면이 아니면 undefined', () => {
    expect(findAdminScreen('/settings/users2')).toBeUndefined()
    expect(findAdminScreen('/settings/profile')).toBeUndefined()
    // 리다이렉트 주소는 표에 두지 않는다
    expect(findAdminScreen('/settings/wiki-sharing')).toBeUndefined()
  })
})

describe('canOpenAdminScreen', () => {
  it('ADMIN 은 모든 화면을 연다', () => {
    const admin = { isAdmin: true, permissions: [] as string[] }
    for (const screen of ADMIN_SCREENS) {
      expect(canOpenAdminScreen(screen, admin)).toBe(true)
    }
  })

  it('audit:read 는 감사 로그·도움말 측정만 연다', () => {
    const access = { isAdmin: false, permissions: ['audit:read'] }
    expect(canOpenAdminScreen(screenOf('/settings/audit-logs'), access)).toBe(true)
    expect(canOpenAdminScreen(screenOf('/settings/help-metrics'), access)).toBe(true)
    expect(canOpenAdminScreen(screenOf('/settings/users'), access)).toBe(false)
    expect(canOpenAdminScreen(screenOf('/settings/agents'), access)).toBe(false)
  })

  it('다른 권한은 감사 로그를 열지 못한다', () => {
    const audit = screenOf('/settings/audit-logs')
    expect(canOpenAdminScreen(audit, { isAdmin: false, permissions: ['audit:write'] })).toBe(false)
    expect(canOpenAdminScreen(audit, { isAdmin: false, permissions: ['user:read'] })).toBe(false)
    expect(canOpenAdminScreen(audit, none)).toBe(false)
  })

  it.each([
    ['/settings/users', 'user:read'],
    ['/settings/roles', 'role:read'],
    ['/settings/sso', 'sso:manage'],
    ['/settings/apps/work', 'issue_relation_type:manage'],
    ['/settings/apps/wiki', 'wiki_share:manage'],
    ['/settings/apps/approval', 'approval_form:manage'],
    ['/settings/apps/approval/forms/3', 'approval_form:manage'],
  ])('%s 는 %s 권한만으로 열린다', (path, code) => {
    expect(canOpenAdminScreen(screenOf(path), { isAdmin: false, permissions: [code] })).toBe(true)
    expect(canOpenAdminScreen(screenOf(path), none)).toBe(false)
  })

  it('휴무일·에이전트는 해당 권한이 있어도 열리지 않는다', () => {
    expect(canOpenAdminScreen(screenOf('/settings/holidays'), { isAdmin: false, permissions: ['holiday:manage'] })).toBe(false)
    expect(canOpenAdminScreen(screenOf('/settings/agents'), { isAdmin: false, permissions: ['user:read'] })).toBe(false)
  })
})

describe('requiredPermissionLabel', () => {
  it('감사 로그는 한국어 이름과 코드를 함께 보인다', () => {
    expect(requiredPermissionLabel(screenOf('/settings/audit-logs'))).toBe('감사 로그 조회(audit:read)')
  })

  it('도움말 측정도 감사 로그 조회 권한이다', () => {
    expect(requiredPermissionLabel(screenOf('/settings/help-metrics'))).toBe('감사 로그 조회(audit:read)')
  })

  it('권한으로 여는 화면은 한국어 이름과 코드를 보인다', () => {
    expect(requiredPermissionLabel(screenOf('/settings/users'))).toBe('구성원 조회(user:read)')
    expect(requiredPermissionLabel(screenOf('/settings/roles'))).toBe('역할 조회(role:read)')
    expect(requiredPermissionLabel(screenOf('/settings/sso'))).toBe('SSO 관리(sso:manage)')
  })

  // 아직 권한으로 열지 않은 화면(휴무일)은 ADMIN 만 열린다 — 그 권한을 이미 가진 사람에게 「필요한 권한」이라 안내하지 않는다.
  it('opened:false 화면(휴무일)은 ADMIN 역할 필요', () => {
    expect(requiredPermissionLabel(screenOf('/settings/holidays'))).toBe('ADMIN 역할 필요')
  })

  it('ADMIN 전용 화면·화면 없음은 ADMIN 역할 필요', () => {
    expect(requiredPermissionLabel(screenOf('/settings/agents'))).toBe('ADMIN 역할 필요')
    expect(requiredPermissionLabel(screenOf('/settings/ai-status'))).toBe('ADMIN 역할 필요')
    expect(requiredPermissionLabel(screenOf('/settings/ai-policy'))).toBe('ADMIN 역할 필요')
    expect(requiredPermissionLabel(undefined)).toBe('ADMIN 역할 필요')
  })
})

describe('ADMIN_SCREENS', () => {
  it('href 가 중복 없이 기존 사이드바 순서를 지킨다', () => {
    expect(ADMIN_SCREENS.map((s) => s.href)).toEqual([
      '/settings/users',
      '/settings/agents',
      '/settings/ai-status',
      '/settings/ai-policy',
      '/settings/roles',
      '/settings/sso',
      '/settings/holidays',
      '/settings/audit-logs',
      '/settings/help-metrics',
      '/settings/apps/work',
      '/settings/apps/wiki',
      '/settings/apps/approval',
    ])
  })

  it('그룹은 admin 9개 뒤에 apps 3개', () => {
    expect(ADMIN_SCREENS.map((s) => s.group)).toEqual([
      'admin', 'admin', 'admin', 'admin', 'admin', 'admin', 'admin', 'admin', 'admin', 'apps', 'apps', 'apps',
    ])
  })

  it('휴무일·에이전트·AI 현황·AI 정책만 닫혀 있다', () => {
    expect(ADMIN_SCREENS.filter((s) => !s.opened).map((s) => s.href)).toEqual([
      '/settings/agents',
      '/settings/ai-status',
      '/settings/ai-policy',
      '/settings/holidays',
    ])
  })
})
