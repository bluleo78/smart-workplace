// apps/workplace-web/src/components/layout/SettingsSidebar.tsx
// 설정 앱 2차 사이드바 — 개인 설정(전체) + 워크스페이스 관리·앱 설정(어드민 전용) 3그룹.
// 앱 설정(WP-887): 앱마다 항목 하나(시안 A) — 들어가면 그 앱의 설정 묶음. 앱 설정이 늘어도 사이드바는 앱 수만큼만 는다.
import { Activity, ALargeSmall, Bell, BookOpen, Bot, CalendarOff, CircleHelp, FileText, KeyRound, LayoutList, Link2, LogIn, Mail, Settings, Shield, User, Users } from 'lucide-react'
import { NavLink } from 'react-router-dom'

import { sidebarLinkClass, sidebarTitleClass } from '@/components/layout/sidebar-link'
import { useAuth } from '@/hooks/useAuth'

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

// 워크스페이스 관리 — 어드민에게만 노출. 앱마다 다른 설정은 아래 「앱 설정」으로 간다.
const ADMIN_ITEMS = [
  { label: '구성원', href: '/settings/users', icon: Users },
  // 실행 환경은 에이전트 화면의 탭이다(WP-1281) — 하위 주소(/settings/agents/…)에서도 이 항목이 선택돼 보인다.
  { label: '에이전트', href: '/settings/agents', icon: Bot },
  // WP-1824 AI 실행 현황(개요) — 에이전트 관리 바로 아래.
  { label: 'AI 현황', href: '/settings/ai-status', icon: Activity },
  { label: '역할', href: '/settings/roles', icon: Shield },
  { label: 'SSO', href: '/settings/sso', icon: LogIn },
  // WP-3037 회사 휴무일 — 실행 일정 건너뛰기에 쓰인다.
  { label: '휴무일', href: '/settings/holidays', icon: CalendarOff },
  { label: '감사 로그', href: '/settings/audit-logs', icon: FileText },
  { label: '도움말 측정', href: '/settings/help-metrics', icon: CircleHelp },
]

// 앱 설정 — 어드민에게만 노출. 아이콘은 사이드 레일(AppRail)의 앱 아이콘과 같게 둔다.
const APP_ITEMS = [
  // WP-887 이슈 관계 유형.
  { label: '작업 관리', href: '/settings/apps/work', icon: LayoutList },
  // WP-579 외부 공유 정책·전체 공유 목록(옛 「워크스페이스 관리 › 노트 공유」).
  { label: '노트', href: '/settings/apps/wiki', icon: BookOpen },
]

// 사이드바 그룹 헤더 — 섹션 구분용 소형 라벨.
function GroupLabel({ children }: { children: React.ReactNode }) {
  return (
    <p className="px-3 pb-1 pt-3 text-xs font-medium text-muted-foreground">{children}</p>
  )
}

export function SettingsSidebar() {
  const { isAdmin } = useAuth()
  return (
    // 랜드마크 이름(WP-1774) — 같은 화면의 aside·nav 를 스크린리더가 구분하도록 접근 이름을 붙인다.
    <aside
      className="flex w-56 shrink-0 flex-col border-r bg-sidebar/40"
      data-testid="settings-sidebar"
      aria-label="설정 사이드바"
    >
      {/* 앱 타이틀 헤더 — 레일과 동일 아이콘+이름으로 "설정" 앱임을 명시(Slack 모델) */}
      <div className={sidebarTitleClass}>
        <Settings className="h-[18px] w-[18px] shrink-0 text-muted-foreground" />
        설정
      </div>

      <div className="flex-1 overflow-y-auto p-3">
        <GroupLabel>개인 설정</GroupLabel>
        <nav aria-label="개인 설정" className="space-y-1">
          {PERSONAL_ITEMS.map(({ label, href, icon: Icon }) => (
            <NavLink key={href} to={href} className={sidebarLinkClass}>
              <Icon className="h-4 w-4" /> {label}
            </NavLink>
          ))}
        </nav>

        {/* 워크스페이스 관리·앱 설정 — 어드민에게만 렌더(라우트 가드와 이중 게이팅) */}
        {isAdmin && (
          <>
            <GroupLabel>워크스페이스 관리</GroupLabel>
            <nav aria-label="워크스페이스 관리" className="space-y-1" data-testid="settings-admin-group">
              {ADMIN_ITEMS.map(({ label, href, icon: Icon }) => (
                <NavLink key={href} to={href} className={sidebarLinkClass}>
                  <Icon className="h-4 w-4" /> {label}
                </NavLink>
              ))}
            </nav>
            <GroupLabel>앱 설정</GroupLabel>
            <nav aria-label="앱 설정" className="space-y-1" data-testid="settings-apps-group">
              {APP_ITEMS.map(({ label, href, icon: Icon }) => (
                <NavLink key={href} to={href} className={sidebarLinkClass}>
                  <Icon className="h-4 w-4" /> {label}
                </NavLink>
              ))}
            </nav>
          </>
        )}
      </div>
    </aside>
  )
}
