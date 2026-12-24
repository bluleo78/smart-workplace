// 앱 하나를 고른 탭의 결과 목록(WP-1353) — 20건씩 무한 스크롤(스크롤이 끝에 닿으면 다음 쪽, ↓ 가 마지막에 닿아도 다음 쪽은 팔레트가 부른다).
// 지금 앱 탭이면 목록 끝에 「다른 앱에서도 찾기 → 전체」, 0건이면 빈 문구 + 「모든 앱에서 찾기 → 전체」.
// 연결이 끊겨 다음 쪽 요청이 멈추면 알린다(WP-3401) — 요청·판정은 ↓ 키와 함께 쓰도록 팔레트가 useNextPageRequest 로 만들어 준다.
import type { FetchNextPageOptions, UseInfiniteQueryResult } from '@tanstack/react-query'
import { Fragment, type RefObject, type UIEvent, useEffect, useRef } from 'react'

import { LiveStatus } from '@/components/ui/live-status'
import { LIST_PAUSED_LABEL, NEXT_PAGE_PAUSED_LABEL } from '@/hooks/useNextPageRequest'
import { failedWithoutData, useInterruptedWithoutData } from '@/lib/queryFailure'

import { SEARCH_TABS, type SearchAppId } from './searchApps'
import type { SearchHit, SearchPage } from './searchProviders'
import { emptyResultText, kindHasListbox, kindIsFailed, kindIsLoading, kindIsPaused } from './searchRules'
import { RetryNotice, RowSkeletons } from './SearchStates'

/** 스크롤 바닥까지 남은 거리(px)가 이보다 작으면 다음 쪽을 받는다. */
const NEAR_BOTTOM_PX = 80

interface Props {
  /** 결과 listbox 의 id — 입력의 aria-controls 가 가리킨다(WP-1753). */
  listboxId: string
  app: SearchAppId
  term: string
  /** 지금 화면이 속한 앱 — 같으면 끝에 「다른 앱에서도 찾기」를 보인다. */
  current: SearchAppId | null
  query: UseInfiniteQueryResult<{ pages: SearchPage[] }, Error>
  hits: SearchHit[]
  /** 다음 쪽 요청이 끊김으로 멈췄는가(WP-3401). */
  paused: boolean
  requestNextPage: (options?: FetchNextPageOptions) => unknown
  rowFor: (hit: SearchHit) => React.ReactNode
  onGoAll: () => void
  /** 다시 시도 단추가 초점을 가진 채 사라질 때 초점이 갈 곳(WP-3473). */
  returnFocus?: RefObject<HTMLElement | null>
}

export function SearchKindResults({ listboxId, app, term, current, query, hits, paused, requestNextPage, rowFor, onGoAll, returnFocus }: Props) {
  const label = SEARCH_TABS.find((t) => t.id === app)?.label ?? ''

  const sentinelRef = useRef<HTMLDivElement>(null)
  const scrollRef = useRef<HTMLDivElement>(null)
  const { hasNextPage, isFetching, isFetchingNextPage, isFetchNextPageError } = query
  // 목록 끝 sentinel 이 보이면 다음 쪽 — 첫 쪽이 상자를 못 채워 스크롤이 안 생겨도 이어 받는다.
  // 쪽이 늘 때마다 관찰을 새로 시작해(초기 콜백) 새 쪽도 아직 상자를 못 채웠으면 한 번 더 받는다. IntersectionObserver 가 없으면 onScroll 만.
  useEffect(() => {
    const el = sentinelRef.current
    // 다음 쪽 조회가 실패한 상태면 자동으로 다시 부르지 않는다 — 센티널이 계속 보여 무한 재시도하므로 「다시 시도」 버튼이 대신한다.
    // 재조회 중에는 걸지 않고 끝난 뒤 새로 건다 — cancelRefetch: false 요청이 그 재조회에 합류만 하면 다음 쪽이 빠진다(useLoadMoreSentinel 과 같게).
    if (!el || !hasNextPage || isFetching || isFetchingNextPage || isFetchNextPageError || typeof IntersectionObserver === 'undefined') return
    const io = new IntersectionObserver(
      (entries) => {
        // 이미 받는 중이거나 멈춘 요청은 취소하지 않고 합류한다(WP-3401).
        if (entries.some((e) => e.isIntersecting)) void requestNextPage({ cancelRefetch: false })
      },
      { root: scrollRef.current },
    )
    io.observe(el)
    return () => io.disconnect()
  }, [hasNextPage, isFetching, isFetchingNextPage, isFetchNextPageError, requestNextPage, hits.length])

  const onScroll = (e: UIEvent<HTMLDivElement>) => {
    const el = e.currentTarget
    if (
      el.scrollHeight - el.scrollTop - el.clientHeight < NEAR_BOTTOM_PX &&
      query.hasNextPage &&
      !query.isFetchingNextPage &&
      !query.isFetchNextPageError &&
      // 끊겨 멈춘 요청을 스크롤마다 취소하고 다시 걸지 않는다(WP-3401).
      !paused
    ) {
      void requestNextPage()
    }
  }

  // 첫 쪽이 끊겨 멈췄으면(WP-3401) 실패 안내와 같은 자리에 그려 눌렀던 「다시 시도」와 초점이 남는다. live region 은 멈추기 전부터 있어야 읽혀 스켈레톤·실패 때도 붙여 둔다.
  const firstPaused = kindIsPaused(query)
  // 받은 결과를 다시 받다 실패한 뒤, 그 다시 받기가 끊겨 멈췄다 — 다음 쪽 요청의 멈춤(paused)과 따로 본다.
  const refetchPaused = query.isError && !query.isFetchNextPageError && query.isPaused
  // 첫 쪽이 끊겨 멈춘 적이 있고 아직 결과가 없다 — 다시 연결돼 받는 동안에도 끊김 안내를 남긴다(WP-3473).
  const interrupted = useInterruptedWithoutData(query, `${app}:${term}`)
  // 첫 쪽 실패 — 다시 받는 중(pending)에도 참이라 안내·초점이 남는다(WP-3473).
  const firstFailed = failedWithoutData(query)
  // 첫 진입 로딩만 스켈레톤.
  const showSkeleton = !interrupted && !firstFailed && kindIsLoading(query)
  // 이어 받기가 아닌 멈춤과 그 문구(읽기 도구 안내는 실제로 멈춘 동안만) — 다음 쪽 멈춤보다 먼저 본다.
  const listPaused = firstPaused || refetchPaused
  const listPausedLabel = listPaused ? LIST_PAUSED_LABEL : undefined
  // 로딩·실패·listbox 판정은 입력의 aria-controls 와 같은 searchRules 의 술어를 쓴다(판정이 갈라지지 않게).
  if (interrupted || firstFailed || kindIsLoading(query) || kindIsFailed(query, hits.length)) {
    return (
      <>
        <LiveStatus>{listPausedLabel}</LiveStatus>
        {showSkeleton ? (
          <RowSkeletons count={6} />
        ) : (
          <RetryNotice
            testId="global-search-error"
            pausedLabel={interrupted ? LIST_PAUSED_LABEL : listPausedLabel}
            paused={listPaused}
            retrying={query.isFetching}
            returnFocus={returnFocus}
            onRetry={() => void query.refetch()}
          />
        )}
      </>
    )
  }
  if (!kindHasListbox(query, hits.length)) {
    return (
      <div
        className="flex flex-col items-center gap-2 px-2 py-8 text-center text-sm text-muted-foreground"
        data-testid="global-search-empty"
      >
        {/* WP-3246: wrap-anywhere — flex 안 <p> 는 break-words 로 min-content 가 줄지 않아, 긴 검색어가 팔레트 밖으로 넘치지 않게 어디서든 줄바꿈 */}
        <p className="wrap-anywhere">{emptyResultText(false, label, term)}</p>
        <button
          type="button"
          data-testid="global-search-go-all"
          onClick={onGoAll}
          className="text-xs text-primary underline hover:no-underline"
        >
          모든 앱에서 찾기 → 전체
        </button>
      </div>
    )
  }
  return (
    <div ref={scrollRef} className="min-h-0 flex-1 overflow-y-auto p-1" onScroll={onScroll} data-testid="global-search-scroll">
      {/* 연결 끊김 안내를 읽기 도구에 알린다(WP-3401). */}
      <LiveStatus>{listPausedLabel ?? (paused ? NEXT_PAGE_PAUSED_LABEL : '')}</LiveStatus>
      <div id={listboxId} role="listbox" aria-label={`${label} 검색 결과`}>
        {hits.map((h, i) => (
          <Fragment key={h.key}>
            {/* 그룹이 바뀌는 자리(첫 줄 포함)에 소제목 — 캘린더의 「다가오는 일정」/「지난 일정」 */}
            {h.group && h.group !== hits[i - 1]?.group && (
              <div role="presentation" data-testid="global-search-subgroup" className="px-2 pb-0.5 pt-2 text-xs font-medium text-muted-foreground">
                {h.group}
              </div>
            )}
            {rowFor(h)}
          </Fragment>
        ))}
      </div>
      <div ref={sentinelRef} aria-hidden className="h-px" />
      {query.isFetchingNextPage && <RowSkeletons count={2} />}
      {paused && !query.isError && <p className="px-2 py-2 text-xs text-muted-foreground">{NEXT_PAGE_PAUSED_LABEL}</p>}
      {query.isError && (
        <RetryNotice
          testId="global-search-error"
          pausedLabel={listPausedLabel ?? (paused && query.isFetchNextPageError ? NEXT_PAGE_PAUSED_LABEL : undefined)}
          retrying={query.isFetching}
          returnFocus={returnFocus}
          onRetry={() => void (query.isFetchNextPageError ? requestNextPage() : query.refetch())}
        />
      )}
      {current === app && !query.hasNextPage && (
        <button
          type="button"
          data-testid="global-search-go-all"
          onClick={onGoAll}
          className="mt-1 w-full rounded-md px-2 py-2 text-left text-xs text-primary hover:bg-accent"
        >
          다른 앱에서도 찾기 → 전체
        </button>
      )}
    </div>
  )
}
