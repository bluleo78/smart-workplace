// 결재 2차 사이드바(WP-3194) — 새 기안(WP-3193) 단추와 결재함(결재 대기·결재 예정·참조·결재 완료)·기안함(진행 중·완료·반려·회수·임시 저장)·부서 문서함(완료 문서) 세 묶음의 링크와 건수 배지.
import { BadgeCheck, Plus } from 'lucide-react'
import { Link, useMatch, useSearchParams } from 'react-router-dom'

import { useSidebarAttention } from '@/components/layout/sidebar/sidebarContext'
import { SidebarTitle } from '@/components/layout/sidebar/SidebarTitle'
import { sidebarLinkClass } from '@/components/layout/sidebar-link'
import { Button } from '@/components/ui/button'
import { useApprovalBoxCount } from '@/hooks/queries/useApproval'
import { BOX_DEFS, type BoxDef, boxPath, COMPOSE_PATH } from '@/lib/approval/boxes'

/** 함 한 줄 — 건수를 보이는 함은 total 을 읽어 0 이 아닐 때만 배지를 그린다. */
function BoxLink({ def, active }: { def: BoxDef; active: boolean }) {
  return (
    <Link
      to={boxPath(def.slug)}
      aria-current={active ? 'page' : undefined}
      className={sidebarLinkClass({ isActive: active })}
    >
      <span data-label className="min-w-0 flex-1 truncate">
        {def.label}
      </span>
      {def.showCount && <BoxCount def={def} />}
    </Link>
  )
}

/** 건수 배지 — 훅은 조건부로 부를 수 없어 건수를 보이는 함만 이 컴포넌트를 둔다. */
function BoxCount({ def }: { def: BoxDef }) {
  const { data } = useApprovalBoxCount(def.box)
  if (!data) return null
  return (
    <span
      data-testid={`approval-count-${def.slug}`}
      className="shrink-0 rounded-full bg-muted px-2 py-0.5 text-xs text-muted-foreground"
    >
      {data}
    </span>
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
  const groups = Array.from(new Set(BOX_DEFS.map((b) => b.group)))

  return (
    <aside aria-label="결재 사이드바" className="flex w-56 shrink-0 flex-col border-r bg-sidebar/40">
      <SidebarTitle icon={<BadgeCheck className="h-[18px] w-[18px] shrink-0 text-muted-foreground" aria-hidden="true" />}>결재</SidebarTitle>
      <div className="flex-1 space-y-3 overflow-y-auto p-3">
        <Button asChild className="w-full">
          <Link to={COMPOSE_PATH}>
            <Plus aria-hidden="true" />
            새 기안
          </Link>
        </Button>
        <nav aria-label="결재 목록" className="space-y-3">
          {groups.map((group) => (
            <div key={group} role="group" aria-label={group} className="space-y-1">
              <p aria-hidden="true" className="px-3 text-xs font-semibold text-muted-foreground">
                {group}
              </p>
              {BOX_DEFS.filter((b) => b.group === group).map((def) => (
                <BoxLink key={def.slug} def={def} active={def.slug === currentSlug} />
              ))}
            </div>
          ))}
        </nav>
      </div>
    </aside>
  )
}
