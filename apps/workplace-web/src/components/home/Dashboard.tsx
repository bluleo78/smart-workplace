// 홈 대시보드 — 위젯 열 배치 + 편집 모드.
// synthesis/quick_actions 같은 합성·액션 위젯도 다른 시스템 위젯과 동일하게 저장 순서의 항목으로 렌더된다(고정
// 풀폭 레이어 아님). 데스크톱은 본문 폭에 따른 1~3열에 돌아가며 놓고 wide 로 표시된 위젯만 한 줄 전체를 쓴다(dashboard/columnLayout).
// 편집 모드는 배치 전체에 적용: 표시/숨김·순서 이동·항목 수·설정(카탈로그)·삭제(카탈로그)·되돌리기 → 저장/취소.
// 위젯은 두 종류다 — 시스템 위젯(싱글턴, count 기반)과 카탈로그 위젯(다중 인스턴스, params 기반,
// chatWidgetRegistry 컴포넌트를 그대로 재사용).
// 구성(WP-161): 이 파일은 머리·편집 배너·위젯 추가 모달만 그린다. 편집 초안·액션은 useDashboardEditDraft,
// 목록 골격(dnd·카드 ref)은 DashboardWidgetList, 카드들은 dashboard/ 아래 각 파일이 맡는다.
import { Home, Pencil, Plus, Undo2 } from 'lucide-react'
import { useMemo, useRef } from 'react'

import { useRegisterAiScreenContext } from '@/components/ai/screen-context/useAiScreenContext'
import { Page } from '@/components/layout/Page'
import { LoadErrorState } from '@/components/LoadErrorState'
import { HeaderIconAction } from '@/components/mobile/HeaderIconAction'
import { Button } from '@/components/ui/button'
import { Skeleton } from '@/components/ui/skeleton'
import { useDashboardLayout, useIsCollapseSaving } from '@/hooks/queries/useDashboard'
import { useIsMobile } from '@/hooks/useIsMobile'
import { useListUnavailable } from '@/hooks/useListUnavailable'
import { useRestoreFocusOnExit } from '@/hooks/useRestoreFocusOnExit'
import { buildHomeContext } from '@/lib/aiScreenContext/builders/mobileLists'
import { failedWithoutData } from '@/lib/queryFailure'
import type { DashboardDevice } from '@/types/dashboard'

import { GRID_COLUMNS_CLASS } from './dashboard/columnLayout'
import { DashboardWidgetList } from './dashboard/DashboardWidgetList'
import { entryTitle, MAX_WIDGETS, type ResolvedEntry, resolveEntries } from './dashboard/resolvedEntry'
import { useDashboardEditDraft } from './dashboard/useDashboardEditDraft'
import { useHomeColumnCount } from './dashboard/useHomeColumnCount'
import { AddWidgetModal } from './widgets/AddWidgetModal'
import { allCatalogWidgets } from './widgets/catalogRegistry'
import { allDashboardWidgets, getDashboardWidget } from './widgets/registry'
import { WidgetPausedAnnouncer } from './widgets/WidgetPausedAnnouncer'

/** 레이아웃 로딩 중 스켈레톤 그리드 — 데스크톱은 위젯 격자와 같은 폭 기준으로 열 수를 정하고(WP-3647), 모바일은 한 열이다. */
function DashboardSkeleton({ isMobile }: { isMobile: boolean }) {
  const { columnCount, gridRef } = useHomeColumnCount(false)
  return (
    <div ref={gridRef} className={`grid gap-4 ${GRID_COLUMNS_CLASS[isMobile ? 1 : columnCount]}`} data-testid="dashboard-skeleton">
      {Array.from({ length: 5 }).map((_, i) => (
        <Skeleton key={i} className="h-40 w-full" />
      ))}
    </div>
  )
}

/** 홈 대시보드 — 위젯 그리드(저장 레이아웃 기반) + 편집. */
export function Dashboard() {
  // 기기 판단은 셸과 같은 기준(lg 미만 = 모바일). 폭이 lg 경계를 넘으면 그 기기 레이아웃을 새로 조회한다(WP-142).
  const isMobile = useIsMobile()
  const device: DashboardDevice = isMobile ? 'mobile' : 'desktop'
  const layoutQuery = useDashboardLayout(device)
  const { data, isLoading } = layoutQuery
  // WP-1850: 레이아웃 조회가 데이터 없이 실패하면 「보이는 위젯이 없습니다」 빈 상태로 위장하지 않는다 — 사용자가 위젯이 사라졌다고
  // 오해하고, 편집→저장하면 빈 초안으로 저장된 레이아웃을 덮어쓸 수 있다. 다시 부르는 중에도 안내를 유지(failedWithoutData).
  // 이미 받은 레이아웃의 재조회 실패는 data 가 남아 있으므로 해당 없음(위젯 그대로).
  const loadFailed = failedWithoutData(layoutQuery)
  // 받은 적 없이 끊겨 멈춘 경우(WP-3604)도 빈 상태가 아니다 — 실패와 같은 자리에 안내를 그린다. 다시 연결돼 받는 동안에도 남는다.
  // 편집 세션을 끝내는 판정(layoutFailed)에는 넣지 않는다 — 끊김만으로 편집 중인 초안을 버리지 않는다.
  const { paused, errorProps } = useListUnavailable(layoutQuery, device, '홈 위젯을 불러오지 못했습니다')
  const unavailable = errorProps !== null
  // 접기 저장 중엔 편집 진입을 막는다 — 늦게 도착한 접기 PUT 이 편집 저장을 덮어쓰지 않게(데스크톱은 접기가 없어 항상 false).
  const collapseSaving = useIsCollapseSaving()
  // 편집 초안·액션 — 편집은 시작한 기기에 묶인다(editing = 시작 기기 === 현재 기기, 저장도 시작 기기로).
  // 편집 가능 판정(canEnterEdit·editing)과 조회 실패 시 편집 세션 끝내기는 훅이 한 곳에서 정한다(WP-1850 리뷰 후속).
  const edit = useDashboardEditDraft({ device, savedWidgets: data?.widgets, savedVersion: data?.version, collapseSaving, layoutFailed: loadFailed })
  const { editing, draft } = edit

  // 편집을 저장·취소로 끝내면 초점을 가진 배너 단추가 사라져 초점이 body 로 빠진다 — 헤더에 돌아온 「편집」 단추로 되돌린다(WP-2594).
  // 데스크톱·모바일 헤더 단추가 한 ref 를 나눠 쓴다(둘 중 하나만 마운트).
  const editToggleRef = useRef<HTMLButtonElement>(null)
  useRestoreFocusOnExit(editing, editToggleRef)

  // 저장된 레이아웃 → 알려진 위젯만 해석(알 수 없는 타입은 조용히 스킵).
  const savedEntries = useMemo<ResolvedEntry[]>(() => resolveEntries(data?.widgets ?? []), [data])

  // WP-191: 모바일 홈은 탭 루트 — 위젯 제목으로 화면 컨텍스트를 등록한다(데스크톱 홈은 기존대로 미등록).
  const homeCtx = useMemo(
    // 조회 실패·끊김이면 등록하지 않는다 — 빈 위젯 목록으로 알리면 AI 도 「위젯이 없다」로 오해한다(WP-1850).
    () => (isMobile && !unavailable ? buildHomeContext({ widgets: savedEntries.map(entryTitle) }) : null),
    [isMobile, unavailable, savedEntries],
  )
  useRegisterAiScreenContext(homeCtx)

  const homeIcon = <Home className="h-5 w-5 text-muted-foreground" />

  // 실패·끊김 뒤 다시 부르는 중(isLoading 이 다시 참)에도 스켈레톤으로 바꾸지 않고 안내를 유지한다(초점 보존, WP-881·WP-1850).
  if (isLoading && !unavailable)
    return (
      <Page width="home">
        <Page.Header data-testid="canvas-header" title="홈" icon={homeIcon} />
        <Page.Body>
          <DashboardSkeleton isMobile={isMobile} />
        </Page.Body>
      </Page>
    )

  // 시스템 위젯 갤러리 — draft 에 아예 없는 시스템 타입만(싱글턴 재추가 경로). 카탈로그는 갤러리에 항상 전부 노출.
  const draftSystemTypes = new Set(draft.filter((w) => getDashboardWidget(w.type)).map((w) => w.type))
  const absentSystemWidgets = allDashboardWidgets().filter((w) => !draftSystemTypes.has(w.type))

  return (
    <Page width="home">
      <Page.Header
        data-testid="canvas-header"
        title="홈"
        icon={homeIcon}
        actions={
          !editing ? (
            <Button
              type="button"
              variant="outline"
              size="sm"
              ref={editToggleRef}
              data-testid="dashboard-edit-toggle"
              // disabled 가 아니라 aria-disabled — 편집을 끝낸 순간 잠겨 있어도(접기 저장 중·조회 실패) 초점을 받아야 한다(WP-2594 리뷰 후속).
              // 눌러도(키보드 Enter) 아무 일도 하지 않게 잠긴 동안은 onClick 을 떼고, enterEdit 도 canEnterEdit 를 다시 검사한다.
              aria-disabled={!edit.canEnterEdit}
              // 편집 화면이 반영되기 전(비긴급 전환, WP-2929) — 눌린 것을 알리고 살짝 흐리게 한다.
              aria-busy={edit.entering || undefined}
              className="aria-disabled:pointer-events-none aria-disabled:opacity-50 aria-busy:opacity-70"
              // 진입 전환 중(entering)에도 onClick 을 뗀다 — 흐려진 단추가 계속 눌리지 않게(WP-2929 리뷰 후속).
              onClick={edit.canEnterEdit && !edit.entering ? edit.enterEdit : undefined}
            >
              <Pencil className="h-4 w-4" />
              편집
            </Button>
          ) : (
            <Button
              type="button"
              variant="outline"
              size="sm"
              data-testid="dashboard-add-widget-open"
              disabled={draft.length >= MAX_WIDGETS}
              onClick={() => edit.setAddModalOpen(true)}
            >
              <Plus className="h-4 w-4" />
              위젯 추가
            </Button>
          )
        }
        // 모바일: [편집]/[위젯 추가] 텍스트 버튼 대신 같은 testid 의 아이콘 액션 하나(⋯ 없음, U1-2·U1-3).
        // 홈 아이콘(homeIcon)은 장식이라 모바일 헤더에선 생략된다(Page.Header 는 모바일에서 icon 을 그리지 않음).
        mobilePrimaryAction={
          !editing ? (
            <HeaderIconAction
              ref={editToggleRef}
              label="홈 편집"
              data-testid="dashboard-edit-toggle"
              softDisabled={!edit.canEnterEdit}
              busy={edit.entering}
              onClick={edit.enterEdit}
            >
              <Pencil />
            </HeaderIconAction>
          ) : (
            <HeaderIconAction
              label="위젯 추가"
              data-testid="dashboard-add-widget-open"
              disabled={draft.length >= MAX_WIDGETS}
              onClick={() => edit.setAddModalOpen(true)}
            >
              <Plus />
            </HeaderIconAction>
          )
        }
        mobileActions={null}
      />
      {/* 본문 — 표준 스크롤·여백(Page.Body). 편집 배너·위젯 그리드 사이 간격만 space-y-4. */}
      <Page.Body className="space-y-4">
        {editing && (
          <div
            className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-ai-accent/40 bg-ai-accent/5 px-4 py-2"
            data-testid="dashboard-edit-banner"
          >
            <span className="text-sm font-medium text-ai-accent">편집 중</span>
            <div className="flex items-center gap-2">
              <Button
                type="button"
                variant="ghost"
                size="sm"
                data-testid="dashboard-edit-undo"
                disabled={!edit.canUndo}
                onClick={edit.undo}
              >
                <Undo2 className="h-4 w-4" />
                되돌리기
              </Button>
              <Button
                type="button"
                variant="outline"
                size="sm"
                data-testid="dashboard-edit-cancel"
                onClick={edit.cancelEdit}
              >
                취소
              </Button>
              <Button
                type="button"
                size="sm"
                data-testid="dashboard-edit-save"
                // 위젯이 하나도 없으면 서버가 거부하므로 미리 막는다 — 안내는 목록 자리의 빈 상태가 한다(WP-520).
                disabled={edit.saveBlocked || draft.length === 0}
                onClick={edit.saveEdit}
              >
                {edit.isSaving ? '저장 중…' : '저장'}
              </Button>
            </div>
            {/* 상한 안내(WP-521) — 「위젯 추가」가 말없이 회색이 되지 않게 이유와 풀 방법을 보인다. 비활성 버튼은 hover 를 받지 않아
                툴팁 대신 배너 한 줄로 둔다(모바일도 같은 자리). 숨긴 위젯도 저장되는 위젯이라 상한에 들어간다. */}
            {draft.length >= MAX_WIDGETS && (
              <p className="basis-full text-xs text-muted-foreground" data-testid="dashboard-widget-limit">
                위젯은 숨긴 위젯을 포함해 최대 {MAX_WIDGETS}개까지 둘 수 있습니다. 더 추가하려면 위젯을 삭제하세요.
              </p>
            )}
          </div>
        )}

        <div className="sr-only" aria-live="polite" data-testid="dashboard-edit-live">
          {edit.liveMsg}
        </div>

        {/* 끊김 안내는 alert 로 읽지 않는다 — 배치 조회와 위젯들의 끊김을 여기 status 하나가 한 번만 읽는다(WP-3604). */}
        <WidgetPausedAnnouncer paused={paused}>
          {errorProps ? (
            <LoadErrorState {...errorProps} testId="dashboard-load-error" />
          ) : (
            <DashboardWidgetList isMobile={isMobile} savedEntries={savedEntries} edit={edit} />
          )}
        </WidgetPausedAnnouncer>

        {editing && (
          <AddWidgetModal
            open={edit.addModalOpen}
            onOpenChange={edit.setAddModalOpen}
            systemWidgets={absentSystemWidgets}
            catalogWidgets={allCatalogWidgets()}
            disabled={draft.length >= MAX_WIDGETS}
            onAdd={edit.addWidget}
            mobile={isMobile}
          />
        )}
      </Page.Body>
    </Page>
  )
}
