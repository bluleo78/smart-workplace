// 「전체」 탭의 묶음 목록(WP-1353) — 앱마다 상위 3건(대화는 이름 2 + 메시지 1, WP-1358). 묶음 제목(sticky, 누르면 그 앱 탭)과 「○○에서 더 보기」.
// 로딩 중엔 스켈레톤, 0건 묶음은 숨기고, 실패한 묶음만 「불러오지 못했습니다 · 다시 시도」로 보여 다른 앱 결과를 막지 않는다.
import type { UseQueryResult } from '@tanstack/react-query'
import type { ReactNode } from 'react'

import { SEARCH_TABS, type SearchAppId } from './searchApps'
import { dedupeHits, pickGroupHits, type SearchHit, type SearchPage } from './searchProviders'
import { allHasListbox, emptyResultText, GROUP_SIZE, isSkippedQuery } from './searchRules'
import { RetryNotice, RowSkeletons } from './SearchStates'

interface Props {
  /** 결과 listbox 의 id — 입력의 aria-controls 가 가리킨다(WP-1753). */
  listboxId: string
  order: SearchAppId[]
  groups: UseQueryResult<SearchPage, Error>[]
  term: string
  /** compact: 좁은 묶음 자리(짧은 meta·꼬리표 없음). */
  rowFor: (hit: SearchHit, compact?: boolean) => ReactNode
  onOpenTab: (app: SearchAppId) => void
}

export function SearchAllResults({ listboxId, order, groups, term, rowFor, onOpenTab }: Props) {
  // 모든 묶음이 끝났는데 한 건도 없고 실패도 없으면 빈 화면 문구(판정은 입력의 aria-controls 와 공유 — allHasListbox).
  // 검색어가 짧아 아직 조회하지 않는 앱(한 글자 번호는 이슈만)은 대기 중이 아니라 건너뛴 것으로 본다(isSkippedQuery).
  if (!allHasListbox(groups)) {
    // WP-3246: wrap-anywhere — 공백 없는 긴 검색어가 overflow:hidden 팔레트 밖으로 넘쳐 문구 끝이 잘리지 않게 어디서든 줄바꿈.
    return (
      <p className="px-2 py-8 text-center text-sm text-muted-foreground wrap-anywhere" data-testid="global-search-empty">
        {emptyResultText(true, '전체', term)}
      </p>
    )
  }
  return (
    <div className="min-h-0 flex-1 overflow-y-auto p-1" data-testid="global-search-scroll">
      <div id={listboxId} role="listbox" aria-label="전체 검색 결과">
        {order.map((app, i) => {
          const q = groups[i]
          const label = SEARCH_TABS.find((t) => t.id === app)?.label ?? ''
          if (isSkippedQuery(q)) return null
          // 대화 묶음은 이름 2 + 메시지 1 로 나눈다(WP-1358). 묶음 안에서는 소제목 없이 줄만 — 줄 모양(보낸 사람·# 채널)으로 구분된다.
          const hits = pickGroupHits(app, dedupeHits(q.data?.hits ?? []))
          // 0건 묶음은 숨긴다(성공한 빈 응답만 — 로딩·실패는 자리를 보인다).
          if (q.isSuccess && hits.length === 0) return null
          return (
            <div key={app} role="group" aria-label={label} data-testid={`global-search-group-${app}`}>
              <button
                type="button"
                tabIndex={-1}
                data-testid={`global-search-group-title-${app}`}
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => onOpenTab(app)}
                className="sticky top-0 z-10 w-full bg-background px-2 py-1 text-left text-xs font-medium text-muted-foreground"
              >
                {label}
              </button>
              {q.isPending && <RowSkeletons count={GROUP_SIZE} />}
              {q.isError && <RetryNotice testId={`global-search-retry-${app}`} onRetry={() => void q.refetch()} />}
              {hits.map((h) => rowFor(h, true))}
              {/* 보인 줄보다 받은 것이 많거나 다음 쪽이 있으면 — 대화 묶음은 3건 이하여도 메시지를 1건만 보여 숨은 줄이 있을 수 있다. */}
              {q.isSuccess && (q.data.next !== null || dedupeHits(q.data.hits).length > hits.length) && (
                <button
                  type="button"
                  tabIndex={-1}
                  data-testid={`global-search-more-${app}`}
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={() => onOpenTab(app)}
                  className="w-full rounded-md px-2 py-1 text-left text-xs text-primary hover:bg-accent"
                >
                  {label}에서 더 보기
                </button>
              )}
            </div>
          )
        })}
      </div>
    </div>
  )
}
