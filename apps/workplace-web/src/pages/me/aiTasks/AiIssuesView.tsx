// AI 위임 작업 「이슈별」 보기 본문(WP-377) — AI 진행 빠른 필터 칩 + 이슈 목록(무한 스크롤).
// 조회는 서버 조건(/me/ai-tasks: 범위·AI 진행 상태·facet)이고 정렬도 서버 순서(급한 순) 그대로 쓴다.
// 칩 건수·AI 화면 컨텍스트 건수는 /me/ai-tasks/counts 에서 받는다(로드된 행 수가 아니라 서버 건수).
import { useCallback, useMemo, useRef, useState } from 'react'
import { useSearchParams } from 'react-router-dom'

import { useRegisterAiScreenContext } from '@/components/ai/screen-context/useAiScreenContext'
import { ListLoadingSkeleton } from '@/components/issue/ListLoadingSkeleton'
import { LoadErrorState } from '@/components/LoadErrorState'
import { LoadMoreFooter } from '@/components/ui/load-more-footer'
import { useAiTaskCounts, useAiTasks } from '@/hooks/queries/useAiTasks'
import { useIsMobile } from '@/hooks/useIsMobile'
import { focusRow } from '@/hooks/useListFocusRescue'
import { useResetOnChange } from '@/hooks/useResetOnChange'
import { buildAiTasksContext } from '@/lib/aiScreenContext/builders/issue'
import { failedWithoutData } from '@/lib/queryFailure'
import { RETURN_FOCUS_RING_CLASS, toReturnPager, useIssueReturnFocus } from '@/pages/projects/hooks/useIssueReturnFocus'
import type { IssueResponse } from '@/types/issue'

import { aiTaskParams, QUICK_STATE_META, QUICK_STATES } from './aiTaskParams'
import { AiTasksEmptyState } from './AiTasksEmptyState'
import { AiTasksMobileList } from './AiTasksMobileList'
import { AiTasksTable } from './AiTasksTable'
import { ToggleChips } from './ToggleChips'

export function AiIssuesView({ scrollEl }: { scrollEl: HTMLDivElement | null }) {
  const [params, setParams] = useSearchParams()
  // facet 은 이 화면이 서버에 실제로 보내는 것(status/priority)만 — 빈 상태 판정·AI 화면 컨텍스트도 같은 값을 쓴다.
  const { list, counts, facets, filtered, doneView, scope, state } = useMemo(() => aiTaskParams(params), [params])
  const query = useAiTasks(list)
  const countsQuery = useAiTaskCounts(counts)
  const isMobile = useIsMobile()

  // WP-54: AI 화면 컨텍스트 — 범위·켜진 칩·facet + 보이는 집합의 서버 건수(칩이 켜졌으면 그 칩 건수, 아니면 미완료 all).
  // 건수를 받기 전·이전 조건의 자리채움(keepPreviousData) 값일 땐 생략(현재 조건으로 로드 안 된 값은 보내지 않는다).
  const visibleCount = countsQuery.data && !countsQuery.isPlaceholderData
    ? state
      ? countsQuery.data[QUICK_STATE_META[state].countKey]
      : countsQuery.data.all
    : undefined
  const stateLabel = state ? QUICK_STATE_META[state].label : null
  useRegisterAiScreenContext(
    useMemo(
      () => buildAiTasksContext({ facets, count: visibleCount, scope, stateLabel }),
      [facets, visibleCount, scope, stateLabel],
    ),
  )

  // 빠른 필터 칩 — 미완료(기본, 키를 지운다) + 상태 다섯 + 완료(WP-396). 모두 배타적 단일 선택이고 다른 쿼리(facet 등)는 보존.
  // 기본 칩 라벨은 「미완료」(진행 중 작업이 있는 이슈 전부). 「진행 중」이 아닌 이유: 하위 칩 「작업 중」(WORKING)과 헷갈리고,
  // 이슈 상태 facet(할 일/진행 중/완료/취소)의 「진행 중」과도 단어가 겹친다. 칩 키는 counts 응답 필드명과 같다(미완료는 옛 「전체」 자리라 all).
  const setState = (value: string | null) => {
    const next = new URLSearchParams(params)
    if (value) next.set('state', value)
    else next.delete('state')
    setParams(next, { replace: true })
  }
  const chips = [
    { key: 'all', label: '미완료', on: state === null, count: countsQuery.data?.all, onClick: () => setState(null) },
    ...QUICK_STATES.map((s) => {
      const { countKey, label } = QUICK_STATE_META[s]
      return { key: countKey, label, on: state === s, count: countsQuery.data?.[countKey], onClick: () => setState(s) }
    }),
  ]

  // 쪽 데이터가 바뀔 때만 새 배열 — 다른 상태(칩·건수) 변화로 매번 새 배열이 되어 표가 다시 그려지지 않게(WP-2804).
  const pages = query.data?.pages
  const items = useMemo(() => pages?.flatMap((p) => p.items ?? []).filter((x) => x != null) ?? [], [pages])
  // 표가 행을 나눠 붙이기를 다시 시작할 기준(WP-2804) — 지금 화면의 데이터를 낳은 조회 조건의 키.
  // keepPreviousData 가 이전 조건의 행을 아직 보이는 동안(isPlaceholderData)은 키를 바꾸지 않는다. 렌더 중 상태 갱신 패턴.
  const listKey = JSON.stringify(list)
  const [dataKey, setDataKey] = useState(listKey)
  if (!query.isPlaceholderData && dataKey !== listKey) setDataKey(listKey)
  // 마지막 페이지까지 받은 뒤에만 빈 상태 — 받는 동안 이전 조건이나 캐시에 남은 옛 0건으로 깜빡이지 않게.
  // 다만 이 조건의 빈 상태를 이미 보이고 있었으면 다시 받는 동안(AI 작업 보고마다)에도 둔다 — 거두면 단추에 둔 초점이 사라진다(WP-3671).
  const [emptyShown, setEmptyShown] = useResetOnChange(listKey, false)
  const empty = items.length === 0 && !query.hasNextPage && (!query.isFetching || emptyShown)
  if (emptyShown !== empty) setEmptyShown(empty)

  // 상세를 닫고 돌아오면 열었던 행·에픽 머리에 초점을 돌린다(WP-3344). 감싼 칸은 빈 상태에서도 남아, 열었던 항목이 빠졌을 때 초점을 받는다.
  const [rootEl, setRootEl] = useState<HTMLDivElement | null>(null)
  // 표가 끝까지 붙인 배열 — items 와 같아야 「행이 없다」를 빠진 것으로 판정할 수 있다(표는 나눠 붙인다).
  const [committedItems, setCommittedItems] = useState<IssueResponse[] | null>(null)
  const { hasNextPage, fetchNextPage } = query
  const loaded = items.length
  const returnPager = useCallback(
    () => toReturnPager(loaded, hasNextPage, fetchNextPage),
    [loaded, hasNextPage, fetchNextPage],
  )
  // 창 렌더링으로 그려지지 않은 행도 초점 복귀가 찾게 표에 고정을 부탁한다(WP-3574). 표만 다시 그려지면 이 화면의 복귀 효과가 돌지 않으므로 함께 다시 그린다.
  const pinRowRef = useRef<((issueKey: string) => boolean) | null>(null)
  const [, setPinCount] = useState(0)
  const pinRow = useCallback((issueKey: string) => {
    const found = pinRowRef.current?.(issueKey) ?? false
    if (found) setPinCount((n) => n + 1)
    return found
  }, [])
  const returnFocus = useIssueReturnFocus({
    root: rootEl,
    pinRow,
    settled:
      query.data != null && !query.isFetching && !query.isPlaceholderData && (items.length === 0 || committedItems === items),
    enabled: !isMobile,
    pager: returnPager,
  })

  return (
    <>
      <ToggleChips chips={chips} label="AI 진행 빠른 필터" testIds={{ row: 'ai-quick-chips', chip: 'ai-quick', count: 'ai-quick-count' }} />
      {failedWithoutData(query) ? (
        // 첫 페이지 실패만 오류 화면 — 다음 페이지 실패는 받은 행을 두고 LoadMoreFooter 가 다시 시도를 보인다.
        // (이 분기가 없으면 실패가 "맡긴 작업 없음" 빈 상태로 보인다.) 로딩보다 먼저 본다 — 다시 시도로 부르는 동안(pending)에도
        // 안내를 두어 키보드 초점이 다시 시도에 남게 한다(WP-893, 내 작업·프로젝트 목록과 같은 기준).
        // 목록 칸 밖에 둔다 — 안내는 사라질 때 자기 부모 안에서 다음 초점을 찾아, 칸 안에 있으면 누를 것이 없는 빈 상태에서 초점을 잃는다(WP-3344).
        <LoadErrorState
          title="AI 위임 작업을 불러오지 못했습니다"
          description="잠시 후 다시 시도해 주세요."
          queries={[query]}
          testId="ai-tasks-error"
        />
      ) : (
        <div ref={setRootEl} data-testid="ai-tasks-list" className={RETURN_FOCUS_RING_CLASS} onClickCapture={returnFocus.onClickCapture}>
          {query.isLoading ? (
            // 첫 로딩 — 표 자리 스켈레톤(DS 06 §A-2). 내 작업 목록과 같은 모양(모바일은 행이 높아 3행).
            <ListLoadingSkeleton label="AI 위임 작업 불러오는 중" />
          ) : empty ? (
            // 「필터 지우기」 초점은 빈 상태가 목록으로 바뀌어도 남는 목록 칸으로(WP-3671). 응답 뒤가 아니라 누르는 순간 옮긴다 —
            // 받는 동안에도 초점이 body 가 아니고, 그사이 사용자가 옮긴 초점을 나중에 빼앗지 않는다.
            <AiTasksEmptyState
              filtered={filtered}
              doneView={doneView}
              onBeforeReset={() => {
                if (rootEl) focusRow(rootEl)
              }}
            />
          ) : isMobile ? (
            <AiTasksMobileList items={items} />
          ) : (
            <AiTasksTable
              items={items}
              done={state === 'DONE'}
              resetKey={dataKey}
              onRowsCommitted={setCommittedItems}
              scrollEl={scrollEl}
              hasMore={hasNextPage}
              pinRowRef={pinRowRef}
            />
          )}
        </div>
      )}
      {/* 목록 끝 — 자동 로드, 다음 페이지 실패 시에만 다시 시도(공용 LoadMoreFooter). */}
      <LoadMoreFooter query={query} root={scrollEl} data-testid="ai-row-more" />
    </>
  )
}
