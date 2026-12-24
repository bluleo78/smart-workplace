// AI 위임 작업 「AI별」 보기 본문(WP-1201) — 상태별 칩 + AI 명단(데스크톱 표 / 모바일 카드).
// 범위(나와 관련·전체)는 이슈별 보기와 같은 URL 값(scope)을, 상태 필터는 roster 값을 쓴다.
import { Bot, SearchX } from 'lucide-react'
import { useCallback, useMemo, useState } from 'react'
import { useSearchParams } from 'react-router-dom'

import { useRegisterAiScreenContext } from '@/components/ai/screen-context/useAiScreenContext'
import { ListEmptyState } from '@/components/issue/ListEmptyState'
import { ListLoadingSkeleton } from '@/components/issue/ListLoadingSkeleton'
import { LoadErrorState } from '@/components/LoadErrorState'
import { useAiAgents } from '@/hooks/queries/useAiAgents'
import { useIsMobile } from '@/hooks/useIsMobile'
import { focusRow, useListFocusRescue } from '@/hooks/useListFocusRescue'
import { parseRosterState, ROSTER_LABEL, rosterCounts, rosterRows, type RosterState } from '@/lib/aiRoster'
import { buildAiAgentsContext } from '@/lib/aiScreenContext/builders/issue'
import { failedWithoutData } from '@/lib/queryFailure'
import { RETURN_FOCUS_RING_CLASS, sameTitleLinkOf, useIssueReturnFocus } from '@/pages/projects/hooks/useIssueReturnFocus'

import { AiRosterChips, AiRosterMobileList, AiRosterTable } from './AiRoster'

export function AiAgentsView({ scope }: { scope: 'mine' | 'all' }) {
  const [params, setParams] = useSearchParams()
  const filter = parseRosterState(params.get('roster'))
  const query = useAiAgents(scope === 'all' ? 'ALL' : 'MINE')
  const isMobile = useIsMobile()

  // AI 마다 판정은 여기서 한 번 — 정렬·건수·거르기·그리기는 모두 이 결과를 읽는다.
  const rows = useMemo(() => rosterRows(query.data?.agents ?? []), [query.data])
  const counts = useMemo(() => (query.data ? rosterCounts(rows) : undefined), [query.data, rows])
  const shown = useMemo(() => (filter ? rows.filter((r) => r.state === filter) : rows), [rows, filter])
  // 「n분째」 기준 시각 — 다시 받을 때(30초)마다 새로 그려지므로 렌더 시각이면 충분하다.
  // eslint-disable-next-line react-hooks/purity -- 경과 시간 표시는 렌더 시각 기준이 맞다(30초 갱신마다 다시 그림)
  const now = Date.now()

  // WP-54: AI 화면 컨텍스트 — 보기·범위·켜진 상태 칩 + 보이는 AI 수(받기 전·이전 범위의 자리채움 값이면 생략).
  const visibleCount = query.data && !query.isPlaceholderData ? shown.length : undefined
  const rosterLabel = filter ? ROSTER_LABEL[filter] : null
  useRegisterAiScreenContext(
    useMemo(() => buildAiAgentsContext({ scope, rosterLabel, count: visibleCount }), [scope, rosterLabel, visibleCount]),
  )

  const setFilter = (s: RosterState | null) => {
    const next = new URLSearchParams(params)
    if (s) next.set('roster', s)
    else next.delete('roster')
    setParams(next, { replace: true })
  }

  // 「나와 관련」 범위가 비었을 때 view=agents 등 기존 쿼리 파라미터를 유지한 채 전체 범위로 전환한다.
  const switchToAllScope = () => {
    const next = new URLSearchParams(params)
    next.set('scope', 'all')
    setParams(next, { replace: true })
  }

  // 상세를 닫고 돌아오면 열었던 링크·칩에 초점을 돌린다(WP-3344). 감싼 칸은 명단이 비어 빈 상태가 돼도 남아 초점 대상이 된다.
  const [rootEl, setRootEl] = useState<HTMLDivElement | null>(null)
  const returnFocus = useIssueReturnFocus({
    root: rootEl,
    settled: query.data != null && !query.isFetching && !query.isPlaceholderData,
    enabled: !isMobile,
  })

  // 30초 갱신으로 초점 둔 링크·AI 행이 사라지면 같은 AI 행의 첫 링크, 링크가 없으면 그 행(행이 빠졌으면 같은 자리의 AI), AI 가 하나도 없으면 목록 영역으로 옮긴다(WP-3423).
  // useIssueReturnFocus 뒤에 불러야 한다 — 선언 순서가 효과 순서라 상세에서 돌아온 초점이 먼저 판단하고, 여기선 남은 것만 구한다.
  // 빈 곳을 눌러 떠난 뒤의 갱신이 초점을 끌어오지 않게, 초점이 떠나면 잊는다(마지막 인자).
  // 화면 폭이 바뀌어 표와 카드가 바뀔 때도 링크가 새로 만들어지므로 isMobile 을 함께 본다 — 이때는 새 화면의 같은 링크로 간다.
  const rescueItems = useMemo(() => ({ shown, isMobile }), [shown, isMobile])
  const focusList = useCallback(() => {
    if (rootEl) focusRow(rootEl)
    return null
  }, [rootEl])
  const rescueRef = useListFocusRescue(rescueItems, focusList, '[data-roster-row]', sameTitleLinkOf, true)
  const listRef = useCallback(
    (el: HTMLDivElement | null) => {
      setRootEl(el)
      rescueRef(el)
    },
    [rescueRef],
  )

  return (
    <>
      {failedWithoutData(query) ? (
        <LoadErrorState
          title="AI 현황을 불러오지 못했습니다"
          description="잠시 후 다시 시도해 주세요."
          queries={[query]}
          testId="ai-agents-error"
        />
      ) : query.isLoading ? (
        <ListLoadingSkeleton label="AI 현황 불러오는 중" />
      ) : (
        <>
          <AiRosterChips state={filter} counts={counts} onChange={setFilter} />
          <div ref={listRef} data-testid="ai-agents-list" className={RETURN_FOCUS_RING_CLASS} onClickCapture={returnFocus.onClickCapture}>
            {shown.length === 0 ? (
              <AiAgentsEmptyState
                filtered={filter != null}
                scope={scope}
                onResetFilter={() => setFilter(null)}
                onSwitchToAll={switchToAllScope}
              />
            ) : isMobile ? (
              <AiRosterMobileList rows={shown} now={now} />
            ) : (
              <AiRosterTable rows={shown} now={now} />
            )}
          </div>
        </>
      )}
    </>
  )
}

/**
 * AI별 보기 빈 상태를 공용 ListEmptyState 4요소 규격(아이콘·제목·설명·액션)으로 그린다(WP-3107).
 *
 * 상태 필터 적용 중 → 필터 지우기, 나와 관련 범위 비어 있음 → 전체 보기, 전체 범위 비어 있음 → 안내만 노출한다.
 */
function AiAgentsEmptyState({
  filtered,
  scope,
  onResetFilter,
  onSwitchToAll,
}: {
  filtered: boolean
  scope: 'mine' | 'all'
  onResetFilter: () => void
  onSwitchToAll: () => void
}) {
  if (filtered) {
    return (
      <ListEmptyState
        icon={SearchX}
        title="이 상태의 AI가 없습니다"
        description="다른 상태 필터를 고르거나 필터를 지워 보세요."
        action={{ label: '필터 지우기', onClick: onResetFilter, testId: 'ai-agents-empty-reset' }}
        testId="ai-agents-empty"
      />
    )
  }

  if (scope === 'mine') {
    return (
      <ListEmptyState
        icon={Bot}
        title="내 관련 이슈를 진행 중인 AI가 없습니다"
        description="「전체」에서 모든 AI를 볼 수 있습니다."
        action={{ label: '전체 보기', onClick: onSwitchToAll, testId: 'ai-agents-empty-all' }}
        testId="ai-agents-empty"
      />
    )
  }

  return (
    <ListEmptyState
      icon={Bot}
      title="AI 구성원이 없습니다"
      description="워크스페이스에 AI 구성원이 추가되면 여기에 표시됩니다."
      testId="ai-agents-empty"
    />
  )
}
