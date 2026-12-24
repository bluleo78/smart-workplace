// apps/workplace-web/src/components/layout/SettingsSidebar.tsx
// 설정 앱 2차 사이드바 — 개인 설정(전체) + 워크스페이스 관리·앱 설정(화면별 권한으로 항목 단위 노출) 3그룹.
// 관리 항목은 lib/adminAccess 의 화면 표(ADMIN_SCREENS)에서 그리고, 라우트 가드(AdminRoute)와 같은 판정(canOpenAdminScreen)을 쓴다(WP-3108).
// 앱 설정(WP-887): 앱마다 항목 하나(시안 A) — 들어가면 그 앱의 설정 묶음. 앱 설정이 늘어도 사이드바는 앱 수만큼만 는다.
import { ALargeSmall, Bell, Bot, KeyRound, Link2, Mail, Settings, User } from 'lucide-react'
import { NavLink } from 'react-router-dom'

import { SidebarTitle } from '@/components/layout/sidebar/SidebarTitle'
import { sidebarLinkClass } from '@/components/layout/sidebar-link'
import { useMyPermissions } from '@/hooks/queries/useMyPermissions'
import { useAuth } from '@/hooks/useAuth'
import { ADMIN_SCREENS, type AdminScreen, canOpenAdminScreen } from '@/lib/adminAccess'

// 개인 설정 — 모든 로그인 사용자에게 노출.
const PERSONAL_ITEMS = [
  { label: '프로필', href: '/settings/profile', icon: User },
  { label: '메일 계정', href: '/settings/mail', icon: Mail },
  // WP-2269 본문 글자 크기.
  { label: '화면', href: '/settings/display', icon: ALargeSmall },
  { label: '알림', href: '/settings/notifications', icon: Bell },
  { label: 'AI 비서', href: '/settings/assistant', icon: Bot },
  { label: 'API 토큰', href: '/settings/tokens', icon: KeyRound },
  // WP-579 내가 만든 노트 공유 링크.
  { label: '내 공유', href: '/settings/my-shares', icon: Link2 },
]

// 사이드바 그룹 헤더 — 섹션 구분용 소형 라벨.
function GroupLabel({ children }: { children: React.ReactNode }) {
  return (
    <p className="px-3 pb-1 pt-3 text-xs font-medium text-muted-foreground">{children}</p>
  )
}

/** 관리 그룹 하나 — 항목이 없으면 헤더·nav 모두 그리지 않는다(빈 그룹 헤더가 남지 않게). */
function AdminGroupNav({ label, testId, items }: { label: string; testId: string; items: AdminScreen[] }) {
  if (items.length === 0) return null
  return (
    <>
      <GroupLabel>{label}</GroupLabel>
      <nav aria-label={label} className="space-y-1" data-testid={testId}>
        {items.map(({ id, label: itemLabel, href, icon: Icon }) => (
          <NavLink key={id} to={href} className={sidebarLinkClass}>
            <Icon className="h-4 w-4" /> {itemLabel}
          </NavLink>
        ))}
      </nav>
    </>
  )
}

export function SettingsSidebar() {
  const { isAdmin } = useAuth()
  const my = useMyPermissions()
  // 권한 조회 중·실패(받아 둔 권한 없음)에는 관리 항목을 숨긴다 — 못 읽은 것을 있는 것처럼 보이지 않게(깜빡임보다 안전한 쪽).
  // ADMIN 은 조회하지 않으므로 항상 전부 보인다.
  const known = isAdmin || (!my.isLoading && !my.isError)
  const visible = known
    ? ADMIN_SCREENS.filter((screen) => canOpenAdminScreen(screen, { isAdmin, permissions: my.permissions }))
    : []
  return (
    // 랜드마크 이름(WP-1774) — 같은 화면의 aside·nav 를 스크린리더가 구분하도록 접근 이름을 붙인다.
    <aside
      className="flex w-56 shrink-0 flex-col border-r bg-sidebar/40"
      data-testid="settings-sidebar"
      aria-label="설정 사이드바"
    >
      {/* 앱 타이틀 헤더 — 레일과 동일 아이콘+이름으로 "설정" 앱임을 명시(Slack 모델) */}
      <SidebarTitle icon={<Settings className="h-[18px] w-[18px] shrink-0 text-muted-foreground" />}>설정</SidebarTitle>

      <div className="flex-1 overflow-y-auto p-3">
        <GroupLabel>개인 설정</GroupLabel>
        <nav aria-label="개인 설정" className="space-y-1">
          {PERSONAL_ITEMS.map(({ label, href, icon: Icon }) => (
            <NavLink key={href} to={href} className={sidebarLinkClass}>
              <Icon className="h-4 w-4" /> {label}
            </NavLink>
          ))}
        </nav>

        {/* 워크스페이스 관리·앱 설정 — 화면 권한이 있는 항목만(라우트 가드와 같은 판정). 보이는 항목이 없으면 그룹째 없다. */}
        <AdminGroupNav label="워크스페이스 관리" testId="settings-admin-group" items={visible.filter((s) => s.group === 'admin')} />
        <AdminGroupNav label="앱 설정" testId="settings-apps-group" items={visible.filter((s) => s.group === 'apps')} />
      </div>
    </aside>
  )
}
