// 결재 2차 사이드바(WP-3194) — 새 기안(WP-3193) 단추, 아이콘 있는 메뉴 한 덩어리와 건수 배지, 권한자에게만 보이는 「양식 관리」(WP-3399).
import { BadgeCheck, Building2, CircleCheck, Clock, Eye, FilePen, Inbox, type LucideIcon, Send, Settings, SquarePen } from 'lucide-react'
import { Link, useMatch, useSearchParams } from 'react-router-dom'

import { useSidebarAttention } from '@/components/layout/sidebar/sidebarContext'
import { SidebarTitle } from '@/components/layout/sidebar/SidebarTitle'
import { sidebarLinkClass } from '@/components/layout/sidebar-link'
import { Button } from '@/components/ui/button'
import { useApprovalBoxCount } from '@/hooks/queries/useApproval'
import { useMyPermissions } from '@/hooks/queries/useMyPermissions'
import { useAuth } from '@/hooks/useAuth'
import { canOpenAdminScreen, findAdminScreen } from '@/lib/adminAccess'
import { boxFromSlug, boxPath, COMPOSE_PATH, MENU_ITEMS, type MenuItem, menuItemOf } from '@/lib/approval/boxes'

/** 메뉴 아이콘 — boxes.ts 를 순수 모듈로 두려고 여기서 슬러그로 정한다. */
const MENU_ICONS: Record<string, LucideIcon> = {
  pending: Inbox,
  upcoming: Clock,
  done: CircleCheck,
  reference: Eye,
  'my-in-progress': Send,
  'my-drafts': FilePen,
  department: Building2,
}

/** 양식 관리 화면(설정 > 앱 > 결재). */
const FORMS_ADMIN_PATH = '/settings/apps/approval'

/** 메뉴 한 줄 — 건수를 보이는 함은 total 을 읽어 0 이 아닐 때만 배지를 그린다. */
function MenuLink({ item, active }: { item: MenuItem; active: boolean }) {
  const Icon = MENU_ICONS[item.slug]
  return (
    <Link to={boxPath(item.slug)} aria-current={active ? 'page' : undefined} className={sidebarLinkClass({ isActive: active })}>
      <Icon className="h-4 w-4 shrink-0" aria-hidden="true" />
      <span data-label className="min-w-0 flex-1 truncate">
        {item.label}
      </span>
      {item.showCount && <BoxCount slug={item.slug} />}
    </Link>
  )
}

/** 건수 배지 — 훅은 조건부로 부를 수 없어 건수를 보이는 함만 이 컴포넌트를 둔다. */
function BoxCount({ slug }: { slug: string }) {
  const { data } = useApprovalBoxCount(boxFromSlug(slug)!.box)
  if (!data) return null
  return (
    <span data-testid={`approval-count-${slug}`} className="shrink-0 rounded-full bg-muted px-2 py-0.5 text-xs text-muted-foreground">
      {data}
    </span>
  )
}

/** 「양식 관리」 — 설정 사이드바와 같은 판정(canOpenAdminScreen). 권한 조회 중·실패면 받아 둔 권한이 없어 숨는다. */
function FormsAdminLink() {
  const { isAdmin } = useAuth()
  const { permissions } = useMyPermissions()
  if (!canOpenAdminScreen(findAdminScreen(FORMS_ADMIN_PATH)!, { isAdmin, permissions })) return null
  return (
    <div className="pt-2">
      <Link to={FORMS_ADMIN_PATH} className={sidebarLinkClass({ isActive: false })}>
        <Settings className="h-4 w-4 shrink-0" aria-hidden="true" />
        양식 관리
      </Link>
    </div>
  )
}

export function ApprovalSidebar() {
  // 지금 함 — 함 화면은 주소의 슬러그, 문서 화면은 어느 함에서 왔는지 실은 ?box= 슬러그, 고치기 화면은 늘 임시 저장이다.
  const boxMatch = useMatch('/approval/:box')
  const docMatch = useMatch('/approval/documents/:id')
  const editMatch = useMatch('/approval/documents/:id/edit')
  const [search] = useSearchParams()
  const currentSlug = editMatch ? 'my-drafts' : docMatch ? search.get('box') : boxMatch?.params.box
  // 메뉴를 숨긴 동안 여는 버튼에 점을 띄운다 — 내가 결재할 문서만(예정·참조·진행 중·임시 저장은 새 일이 아니다, WP-3398).
  useSidebarAttention((useApprovalBoxCount('PENDING').data ?? 0) > 0)
  const current = menuItemOf(currentSlug)

  return (
    <aside aria-label="결재 사이드바" className="flex w-56 shrink-0 flex-col border-r bg-sidebar/40">
      <SidebarTitle icon={<BadgeCheck className="h-[18px] w-[18px] shrink-0 text-muted-foreground" aria-hidden="true" />}>결재</SidebarTitle>
      <div className="flex-1 space-y-3 overflow-y-auto p-3">
        <Button asChild className="w-full">
          <Link to={COMPOSE_PATH}>
            <SquarePen aria-hidden="true" />
            새 기안
          </Link>
        </Button>
        <nav aria-label="결재 목록" className="space-y-1">
          {MENU_ITEMS.map((item) => (
            <MenuLink key={item.slug} item={item} active={item === current} />
          ))}
        </nav>
        <FormsAdminLink />
      </div>
    </aside>
  )
}
