// 이슈 모듈 2차 사이드바 — 개인 영역(내 작업/AI 위임) + 프로젝트(컬러 식별자).
import { Layers, LayoutGrid, LayoutList, ListChecks, Plus, Star } from 'lucide-react'
import { lazy, type ReactNode, Suspense, useMemo, useState } from 'react'
import { Link, NavLink, useLocation } from 'react-router-dom'

import { AiIcon } from '@/components/ai/AiIcon'
import { SidebarTitle } from '@/components/layout/sidebar/SidebarTitle'
import { sidebarLinkClass } from '@/components/layout/sidebar-link'
import { ProjectBadge } from '@/components/ProjectBadge'
import { useAllProjects } from '@/hooks/queries/useProjects'
import { useMyPinnedViews } from '@/hooks/queries/useSavedViews'
import { useProjectFavorites } from '@/hooks/useProjectFavorites'
import { allIssuesQueryKey } from '@/lib/allIssuesViewQuery'
import { savedViewOpenPath } from '@/lib/savedViewPath'
import { queriesEqualIgnoringView, type SavedViewLinkState } from '@/lib/savedViewQuery'
import { tabFromPath } from '@/pages/projects/tabs/projectTabs'
import type { PinnedSavedViewResponse } from '@/types/savedView'

/**
 * 고정 뷰 한 줄의 이동 주소·활성 여부·범위 라벨 — 「모든 이슈」 뷰(projectKey 없음, WP-2318)와 프로젝트 뷰를 한 곳에서 가른다.
 * allKeys 는 고정된 모든 이슈 뷰의 정규 쿼리(id → allIssuesQueryKey), currentKey 는 지금 주소의 정규 쿼리 — 렌더마다 다시 계산하지 않도록 호출부가 메모해 준다.
 */
function pinnedViewTarget(
  v: PinnedSavedViewResponse,
  location: { pathname: string; search: string },
  currentKey: string,
  allKeys: Map<number, string>,
): { to: string; active: boolean; scopeLabel: string } {
  if (v.projectKey == null) {
    return {
      // 프로젝트 없는 「모든 이슈」 뷰는 /issues 로 — 쿼리를 그대로 붙인다.
      to: savedViewOpenPath(v),
      // /issues 경로에서 필터가 뷰와 같을 때만 활성.
      active: location.pathname === '/issues' && allKeys.get(v.id) === currentKey,
      scopeLabel: '모든 이슈',
    }
  }
  return {
    // group 없는 (사이클 그룹 도입 전) 저장 뷰는 group=none 을 붙여 예전처럼 평면 목록으로 연다(#878). 이슈 목록 고정 주소(WP-2085)
    to: savedViewOpenPath(v),
    // 홈(/projects/KEY)과 이슈 탭 정식 주소(/projects/KEY/issues, WP-2085) 둘 다 이슈 목록이다.
    active:
      tabFromPath(location.pathname, v.projectKey) === 'issues' && queriesEqualIgnoringView(location.search, v.query),
    scopeLabel: v.projectKey,
  }
}

/** 사이드바 항목 하나 — 아이콘 + 이름(+ 꼬리 글자). active 를 주면 NavLink 의 경로 판정 대신 그 값으로 선택을 그린다(고정 뷰, WP-607). */
function SidebarItem({
  to,
  end,
  icon,
  label,
  trailing,
  active,
  state,
  testId,
}: {
  to: string
  end?: boolean
  icon: ReactNode
  label: string
  trailing?: string
  active?: boolean
  /** 링크 이동에 실어 보낼 history state — 고정 뷰는 연 뷰 id 를 넘긴다(SavedViewLinkState, WP-1022). */
  state?: unknown
  testId?: string
}) {
  const content = (
    <>
      {icon}
      <span className="truncate">{label}</span>
      {trailing && <span className="ml-auto shrink-0 text-xs text-muted-foreground">{trailing}</span>}
    </>
  )
  return active === undefined ? (
    <NavLink to={to} end={end} data-testid={testId} className={sidebarLinkClass}>
      {content}
    </NavLink>
  ) : (
    <Link to={to} state={state} data-testid={testId} className={sidebarLinkClass({ isActive: active })} aria-current={active ? 'page' : undefined}>
      {content}
    </Link>
  )
}

/**
 * 섹션(고정된 뷰·개인·프로젝트) — 머리말 + 항목 목록. 머리말 DOM(.justify-between 줄 > .uppercase 라벨 + 버튼)은
 * 모바일 목록 래퍼(sidebarListClass)가 기대는 구조 규약이라 그대로 지킨다.
 */
function SidebarSection({ label, action, testId, children }: { label: string; action?: ReactNode; testId?: string; children: ReactNode }) {
  const labelClass = 'text-xs font-semibold uppercase tracking-wider text-muted-foreground'
  return (
    <div className="mt-5" data-testid={testId}>
      {action ? (
        <div className="flex items-center justify-between px-3">
          <span className={labelClass}>{label}</span>
          {action}
        </div>
      ) : (
        <div className={`px-3 ${labelClass}`}>{label}</div>
      )}
      <nav aria-label={label} className="mt-2 space-y-1">{children}</nav>
    </div>
  )
}

// 프로젝트 생성 다이얼로그는 처음 열 때 불러온다(WP-970) — 폼 검증(zod·react-hook-form)이 이슈 화면 첫 부팅에 실리지 않게.
const ProjectCreateDialog = lazy(() =>
  import('@/pages/projects/components/ProjectCreateDialog').then((m) => ({ default: m.ProjectCreateDialog })),
)

export function IssueSidebar() {
  // 프로젝트 생성 다이얼로그 열림 상태 — 섹션 헤더 + 버튼이 트리거한다.
  const [createOpen, setCreateOpen] = useState(false)
  // 한 번 연 다이얼로그는 계속 마운트해 둔다 — 닫힘 전환·폼 초기화가 예전과 같게.
  const [createMounted, setCreateMounted] = useState(false)
  if (createOpen && !createMounted) setCreateMounted(true)
  // 프로젝트 목록은 PageResponse<ProjectResponse> 형태 — data.content 로 접근한다.
  const projects = useAllProjects()
  // 사용자가 고정한 뷰 — 프로젝트 교차 빠른 접근(사이드바 상단 노출).
  const pinned = useMyPinnedViews()
  // 고정 뷰 활성 판정(WP-607) — NavLink 는 쿼리를 보지 않고 경로 접두만 맞춰, 그 프로젝트의 어느 화면(전체 목록·설정)에서도
  // 고정 뷰가 모두 선택돼 보였다. 프로젝트 목록 경로가 정확히 같고 필터 쿼리가 뷰와 같을 때만(뷰 칩과 같은 기준) 선택으로
  // 보고, 링크도 NavLink 대신 Link + 직접 계산한 aria-current 로 그린다(NavLink 는 자체 판정으로 aria-current 를 붙인다).
  const location = useLocation()
  // 고정된 「모든 이슈」 뷰의 활성 판정용 정규 쿼리 — 현재 주소 것은 주소가 바뀔 때만, 뷰 것은 목록이 바뀔 때만 계산한다.
  const currentKey = useMemo(() => allIssuesQueryKey(location.search), [location.search])
  const allIssuesViewKeys = useMemo(
    () => new Map((pinned.data ?? []).filter((v) => v.projectKey == null).map((v) => [v.id, allIssuesQueryKey(v.query)])),
    [pinned.data],
  )

  // 즐겨찾기(서버 저장, WP-1001) — 사이드바 팀 프로젝트 목록은 즐겨찾기한 것만 노출한다.
  const { isFav } = useProjectFavorites()

  // 프로젝트를 개인(PERSONAL)/팀(TEAM)으로 분리. 개인은 항상 노출, 팀은 즐겨찾기만.
  const all = projects.data?.content ?? []
  const personal = all.filter((p) => p.type === 'PERSONAL')
  const favTeam = all.filter((p) => p.type !== 'PERSONAL' && isFav(p.key))

  return (
    <>
    <aside
      className="flex w-56 shrink-0 flex-col border-r bg-sidebar/40"
      data-testid="issue-sidebar"
      // 랜드마크 이름(WP-1774) — 같은 화면의 aside·nav 를 스크린리더가 구분하도록 접근 이름을 붙인다.
      aria-label="작업 관리 사이드바"
    >
      {/* 앱 타이틀 헤더 — 레일과 동일한 앱 아이콘 + 이름으로 "작업 관리" 앱임을 명시(Slack 모델). */}
      <SidebarTitle icon={<LayoutList className="h-[18px] w-[18px] shrink-0 text-muted-foreground" />}>작업 관리</SidebarTitle>

      <div className="flex-1 overflow-y-auto p-3">
        {/* 개인 영역 — 경쟁 솔루션 공통 패턴: 개인 작업을 사이드바 최상단에 고정 */}
        <nav aria-label="내 작업 바로가기" className="space-y-1">
          <SidebarItem to="/me/tasks" icon={<ListChecks className="h-4 w-4 shrink-0" />} label="내 작업" />
          <SidebarItem to="/me/ai-tasks" icon={<AiIcon className="h-4 w-4 shrink-0" />} label="AI 위임 작업" />
          <SidebarItem to="/issues" icon={<Layers className="h-4 w-4 shrink-0" />} label="모든 이슈" />
        </nav>

        {(pinned.data?.length ?? 0) > 0 && (
          <SidebarSection label="고정된 뷰" testId="sidebar-pinned-views">
            {(pinned.data ?? []).map((v) => {
              const target = pinnedViewTarget(v, location, currentKey, allIssuesViewKeys)
              return (
                <SidebarItem
                  key={v.id}
                  to={target.to}
                  // 연 뷰를 「고른 뷰」로 — 주소만으로는 칩을 누른 것과 구분되지 않아, 이슈 화면에 있을 때 누르면 고른 뷰로 잡히지 않았다(WP-1022).
                  state={{ savedViewId: v.id } satisfies SavedViewLinkState}
                  testId={`pinned-view-${v.id}`}
                  active={target.active}
                  icon={<Star className="h-4 w-4 shrink-0 fill-current text-muted-foreground" />}
                  label={v.name}
                  trailing={target.scopeLabel}
                />
              )
            })}
          </SidebarSection>
        )}

        {/* 개인 영역 — 소유자 전용 비공개 개인 프로젝트(멤버 없음) 그룹. */}
        {personal.length > 0 && (
          <SidebarSection label="개인" testId="sidebar-personal-projects">
            {personal.map((p) => (
              <SidebarItem
                key={p.id}
                to={`/projects/${p.key}`}
                testId={`personal-project-${p.key}`}
                icon={<ProjectBadge projectKey={p.key} />}
                label={p.name}
              />
            ))}
          </SidebarSection>
        )}

        {/* 평범한 섹션 라벨(클릭 불가) — 진입로는 아래 "전체 보기" 항목이 담당 */}
        <SidebarSection
          label="프로젝트"
          action={
            // + 버튼: 새 프로젝트 생성 트리거
            <button
              type="button"
              data-testid="sidebar-create-project"
              aria-label="새 프로젝트"
              onClick={() => setCreateOpen(true)}
              // 히트 영역을 32×32 로 넓힌다(디자인 시스템 10장 §I 최소 32px, WP-2842).
              // 음수 여백(-my-1 -mr-1)으로 머리 줄 높이 24px 와 ＋ 아이콘 자리는 예전(p-1)과 같게 둔다.
              className="-my-1 -mr-1 inline-flex size-8 items-center justify-center rounded-md text-muted-foreground hover:bg-accent/50 hover:text-foreground"
            >
              <Plus className="h-4 w-4" />
            </button>
          }
        >
          {/* 첫 항목 = 전체 보기(전체 목록 /projects 진입로) */}
          <SidebarItem
            to="/projects"
            end
            testId="sidebar-all-projects"
            icon={<LayoutGrid className="h-4 w-4 shrink-0" />}
            label="전체 보기"
          />
          {/* 즐겨찾기한 팀 프로젝트만 노출(전체는 위 "전체 보기"). 개인 프로젝트는 위 "개인" 섹션에 항상 노출. */}
          {favTeam.map((p) => (
            <SidebarItem
              key={p.id}
              to={`/projects/${p.key}`}
              testId={`team-project-${p.key}`}
              icon={<ProjectBadge projectKey={p.key} />}
              label={p.name}
            />
          ))}
        </SidebarSection>
      </div>
    </aside>
    {/* 프로젝트 생성 다이얼로그 — aside 형제로 렌더해 z-index 스택 충돌 방지 */}
    {createMounted && (
      <Suspense fallback={null}>
        <ProjectCreateDialog open={createOpen} onOpenChange={setCreateOpen} />
      </Suspense>
    )}
    </>
  )
}
