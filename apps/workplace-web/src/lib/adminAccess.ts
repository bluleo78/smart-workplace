// apps/workplace-web/src/lib/adminAccess.ts
// 설정 › 관리 화면(워크스페이스 관리·앱 설정)의 「화면 → 필요한 권한」 표(WP-3108, 구성원·역할·SSO·앱 설정은 WP-3109 가 열었다).
// ADMIN 역할이 아니어도 화면 API 가 요구하는 권한만 있으면 화면을 열 수 있게 하려는 것 —
// 라우트 가드와 사이드바가 이 표 하나를 보고 같은 판정을 한다(두 곳이 어긋나지 않게).
import {
  Activity,
  BookOpen,
  Bot,
  CalendarOff,
  CircleHelp,
  FileSignature,
  FileText,
  LayoutList,
  LogIn,
  type LucideIcon,
  Shield,
  SlidersHorizontal,
  Users,
} from 'lucide-react'

/** 사이드바 그룹 — admin: 워크스페이스 관리, apps: 앱 설정. */
export type AdminGroup = 'admin' | 'apps'

/** 관리 화면 하나의 사이드바 항목 + 접근 조건. */
export interface AdminScreen {
  id: string
  label: string
  /** 사이드바 링크 주소. */
  href: string
  group: AdminGroup
  icon: LucideIcon
  /** 이 화면이 맡는 경로 접두 — 접두 자체와 그 하위(`접두/…`)를 모두 맡는다. */
  prefixes: string[]
  /** 화면이 부르는 API 가 요구하는 권한 코드. 'ADMIN' 이면 ADMIN 역할만 연다. */
  permission: string | 'ADMIN'
  /**
   * 권한만으로 열어도 되는가. 화면이 부르는 다른 API 가 아직 ADMIN 전용이라
   * 열면 빈 화면·오류가 나는 화면은 false 로 두고, 그 API 를 풀 때 true 로 바꾼다.
   */
  opened: boolean
}

/**
 * 관리 화면 표 — 기존 SettingsSidebar 의 ADMIN_ITEMS → APP_ITEMS 순서·라벨·아이콘·주소 그대로.
 * `/settings/wiki-sharing`·`/settings/agent-locations` 는 리다이렉트라 넣지 않는다 — App.tsx 에서 가드 밖에 두고 도착지 화면이 가드한다.
 * 하위 경로(/settings/users/:id, /settings/agents/locations 등)는 접두 경계 일치로 상위 화면이 맡는다.
 */
export const ADMIN_SCREENS: readonly AdminScreen[] = [
  { id: 'users', label: '구성원', href: '/settings/users', group: 'admin', icon: Users, prefixes: ['/settings/users'], permission: 'user:read', opened: true },
  // 실행 환경은 에이전트 화면의 탭이다(WP-1281) — 하위 주소(/settings/agents/…)도 이 화면이 맡는다.
  { id: 'agents', label: '에이전트', href: '/settings/agents', group: 'admin', icon: Bot, prefixes: ['/settings/agents'], permission: 'ADMIN', opened: false },
  // WP-1824 AI 실행 현황(개요·이력).
  { id: 'ai-status', label: 'AI 현황', href: '/settings/ai-status', group: 'admin', icon: Activity, prefixes: ['/settings/ai-status'], permission: 'ADMIN', opened: false },
  // WP-3368 AI 정책 — 워크스페이스 전체에 거는 AI 허용 설정(지금은 AI 비서 웹 검색). 관리자 API 가 ADMIN 전용이다.
  { id: 'ai-policy', label: 'AI 정책', href: '/settings/ai-policy', group: 'admin', icon: SlidersHorizontal, prefixes: ['/settings/ai-policy'], permission: 'ADMIN', opened: false },
  { id: 'roles', label: '역할', href: '/settings/roles', group: 'admin', icon: Shield, prefixes: ['/settings/roles'], permission: 'role:read', opened: true },
  { id: 'sso', label: 'SSO', href: '/settings/sso', group: 'admin', icon: LogIn, prefixes: ['/settings/sso'], permission: 'sso:manage', opened: true },
  // WP-3037 회사 휴무일 — 실행 일정 건너뛰기에 쓰인다. 서버(CompanyHolidayAdminController)가 holiday:manage 를 요구하지만 화면이 부르는 다른 API 까지 확인되지 않아 아직 권한으로 열지 않는다(WP-3109 범위 밖).
  { id: 'holidays', label: '휴무일', href: '/settings/holidays', group: 'admin', icon: CalendarOff, prefixes: ['/settings/holidays'], permission: 'holiday:manage', opened: false },
  { id: 'audit-logs', label: '감사 로그', href: '/settings/audit-logs', group: 'admin', icon: FileText, prefixes: ['/settings/audit-logs'], permission: 'audit:read', opened: true },
  { id: 'help-metrics', label: '도움말 측정', href: '/settings/help-metrics', group: 'admin', icon: CircleHelp, prefixes: ['/settings/help-metrics'], permission: 'audit:read', opened: true },
  // WP-887 이슈 관계 유형.
  { id: 'apps-work', label: '작업 관리', href: '/settings/apps/work', group: 'apps', icon: LayoutList, prefixes: ['/settings/apps/work'], permission: 'issue_relation_type:manage', opened: true },
  // WP-579 외부 공유 정책·전체 공유 목록.
  { id: 'apps-wiki', label: '노트', href: '/settings/apps/wiki', group: 'apps', icon: BookOpen, prefixes: ['/settings/apps/wiki'], permission: 'wiki_share:manage', opened: true },
  // WP-3192 결재 양식 관리·문서 번호 접두.
  { id: 'apps-approval', label: '결재', href: '/settings/apps/approval', group: 'apps', icon: FileSignature, prefixes: ['/settings/apps/approval'], permission: 'approval_form:manage', opened: true },
]

/** 끝 슬래시를 떼어 비교용 경로로 만든다(루트 '/' 는 그대로). */
function trimTrailingSlash(pathname: string): string {
  return pathname.length > 1 ? pathname.replace(/\/+$/, '') : pathname
}

/**
 * 주소가 속한 관리 화면을 찾는다. 끝 슬래시는 무시하고, 접두는 경로 경계로 맞춘다 —
 * `/settings/users` 와 `/settings/users/5` 는 맞지만 `/settings/users2` 는 맞지 않는다.
 */
export function findAdminScreen(pathname: string): AdminScreen | undefined {
  const path = trimTrailingSlash(pathname)
  return ADMIN_SCREENS.find((screen) =>
    screen.prefixes.some((prefix) => path === prefix || path.startsWith(`${prefix}/`)),
  )
}

/**
 * 이 사용자가 화면을 열 수 있는가. ADMIN 이면 모두 열고, 아니면
 * ADMIN 전용·아직 열리지 않은(opened:false) 화면은 막고 나머지는 화면 권한 보유 여부로 정한다.
 */
export function canOpenAdminScreen(
  screen: AdminScreen,
  access: { isAdmin: boolean; permissions: readonly string[] },
): boolean {
  if (access.isAdmin) return true
  if (screen.permission === 'ADMIN' || !screen.opened) return false
  return access.permissions.includes(screen.permission)
}

/** ADMIN 역할만 열 수 있는(또는 아직 권한으로 열지 않은) 화면의 안내 문구 — 「필요한 권한:」 머리를 붙이지 않는다. */
export const ADMIN_ONLY_LABEL = 'ADMIN 역할 필요'

// 권한 코드 → 한국어 이름. 권한 없음 안내에서 「무슨 권한이 필요한가」를 보이는 데 쓴다.
// 권한으로 여는 화면의 코드와, 화면 안 쓰기 단추 판정에 쓰는 권한 이름을 함께 둔다.
const PERMISSION_NAMES: Record<string, string> = {
  'audit:read': '감사 로그 조회',
  'user:read': '구성원 조회',
  'role:read': '역할 조회',
  'permission:read': '권한 목록 조회',
  'sso:manage': 'SSO 관리',
  'holiday:manage': '휴무일 관리',
  'issue_relation_type:manage': '작업 관리 설정',
  'wiki_share:manage': '노트 공유 관리',
}

/**
 * 화면을 열려면 무엇이 필요한지 한 줄 문구. `canOpenAdminScreen` 과 같은 조건으로 — 화면이 없거나 ADMIN 전용이거나
 * 아직 권한으로 열지 않은(opened:false) 화면이면 ADMIN 만 열리므로 `ADMIN 역할 필요`(그 권한을 이미 가진 사람에게 「필요하다」고 하지 않게),
 * 아니면 `<한국어 이름>(<코드>)`. 이름 표에 없는 코드는 코드만 보인다.
 */
export function requiredPermissionLabel(screen: AdminScreen | undefined): string {
  if (!screen || screen.permission === 'ADMIN' || !screen.opened) return ADMIN_ONLY_LABEL
  const name = PERMISSION_NAMES[screen.permission]
  return name ? `${name}(${screen.permission})` : screen.permission
}
