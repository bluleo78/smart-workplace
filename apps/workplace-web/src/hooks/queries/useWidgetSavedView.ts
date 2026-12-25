// 홈 「이슈 목록」 위젯의 저장한 뷰 모드 공통 훅(WP-2319) — 데스크톱 본문(IssueListWidget)과 모바일 요약(IssueListSummary)이 함께 쓴다.
// 순서: params.savedViewId 읽기 → 볼 수 있는 뷰 목록 → id 로 뷰 찾기 → 그 뷰의 이슈. 두 화면이 같은 판정을 하도록 한 곳에 둔다.
import { useSavedViewIssues } from '@/hooks/queries/useSavedViewIssues'
import { useAccessibleSavedViews } from '@/hooks/queries/useSavedViews'
import { failedWithoutData, pausedWithoutData, showsLoadError, useAnyInterruptedWithoutData } from '@/lib/queryFailure'
import { savedViewIdOf } from '@/lib/savedViewPath'
import type { IssueResponse } from '@/types/issue'

export interface WidgetSavedView {
  /** params.savedViewId 가 양의 정수인가 — 아니면 저장한 뷰 모드가 아니다(나머지 필드는 의미 없음). */
  viewMode: boolean
  /**
   * loading = 뷰 목록 또는 결과를 기다리는 중 / error = 어느 조회든 실패 / missing = 뷰가 지워졌거나 공유가 풀림 / ready = 결과 사용 가능.
   * 판정 순서는 error → loading → missing → ready(실패 안내는 다시 부르는 동안에도 유지).
   */
  status: 'loading' | 'error' | 'missing' | 'ready'
  /** 뷰 목록·결과 조회가 받기 전에 연결이 끊겨 멈췄는지(WP-3565) — status 는 이때 loading 이나 ready(빈 결과)로 남는다. */
  paused: boolean
  /** 끊겨 멈춘 적이 있고 아직 다 받지 못했다 — 다시 연결돼 받는 동안에도 참(WP-3604). */
  interrupted: boolean
  /** 받은 이슈(첫 쪽) — 아직 없으면 undefined. */
  items: IssueResponse[] | undefined
  /** 첫 쪽 뒤에 더 있는지 — 건수에 「N+」를 붙이는 기준. */
  hasMore: boolean
  /** 뷰 목록·결과 중 하나라도 다시 받는 중. */
  retrying: boolean
  /** 실패 안내의 다시 시도. */
  retry: () => void
}

/**
 * 저장한 뷰 모드 위젯의 데이터·상태. enabled=false(미리보기 등)면 아무것도 부르지 않는다.
 * retry: 뷰 목록은 늘 다시 받는다 — 프로젝트가 지워졌거나 멤버를 잃어 결과 조회가 실패한 경우 새 목록에서 뷰가 사라져
 * 「뷰를 찾을 수 없음」으로 풀려야 한다. 뷰 목록 자체가 실패했으면 그것만, 아니면 뷰 결과 조회도 함께 다시 부른다.
 */
export function useWidgetSavedView(params: Record<string, unknown> | null | undefined, enabled = true): WidgetSavedView {
  const savedViewId = savedViewIdOf(params)
  const viewMode = savedViewId !== undefined
  // 볼 수 있는 뷰 목록에서 id 로 찾는다 — 지워졌거나 공유가 풀리면 없다.
  const views = useAccessibleSavedViews(viewMode && enabled)
  const view = viewMode ? views.data?.find((v) => v.id === savedViewId) : undefined
  const viewIssues = useSavedViewIssues(view)
  // 뷰 목록과 결과 조회를 한 묶음으로 본다 — 목록을 받고 결과를 받는 사이에도 끊김 안내가 이어지게.
  const queries = [views, ...viewIssues.queries]
  const interrupted = useAnyInterruptedWithoutData(queries, savedViewId)

  let status: WidgetSavedView['status'] = 'ready'
  if (failedWithoutData(views) || viewIssues.failed) status = 'error'
  else if (!views.data || viewIssues.isLoading) status = 'loading'
  else if (!view) status = 'missing'

  return {
    viewMode,
    status,
    paused: queries.some(pausedWithoutData),
    interrupted,
    items: viewIssues.items,
    hasMore: viewIssues.hasMore,
    retrying: views.isFetching || viewIssues.isFetching,
    retry: () => {
      void views.refetch()
      if (!showsLoadError(views)) viewIssues.refetch()
    },
  }
}
