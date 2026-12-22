// 글 목록 본문(WP-3158) — 게시판·최근 글·북마크가 함께 쓰는 로딩·실패·빈 상태·표(또는 카드)·쪽 이동. 화면 컨텍스트도 여기서 한 번 등록한다.
import type { UseQueryResult } from '@tanstack/react-query'
import { type LucideIcon, SearchX } from 'lucide-react'
import { type ReactNode, useEffect, useEffectEvent } from 'react'

import { useRegisterAiScreenContext } from '@/components/ai/screen-context/useAiScreenContext'
import { EmptyState } from '@/components/layout/EmptyState'
import { LoadErrorState } from '@/components/LoadErrorState'
import { SimplePagination } from '@/components/ui/simple-pagination'
import { Skeleton } from '@/components/ui/skeleton'
import { buildBoardContext } from '@/lib/aiScreenContext/builders/board'
import type { BoardListLayout, BoardPostRow } from '@/types/board'
import type { PageResponse } from '@/types/common'

import { BoardPostCards } from './BoardPostCards'
import { BoardPostTable } from './BoardPostTable'

export function BoardPostSection({
  label,
  q = '',
  query,
  page,
  onPageChange,
  showBoardName,
  layout = 'TABLE',
  empty,
}: {
  /** 목록 이름 — 게시판 이름 또는 「최근 글」·「북마크」. */
  label: string
  q?: string
  query: UseQueryResult<PageResponse<BoardPostRow>>
  /** 0부터. */
  page: number
  onPageChange: (page: number, options?: { replace?: boolean }) => void
  showBoardName?: boolean
  /** 게시판의 목록 모양 — 최근 글·북마크는 주지 않아 표다. */
  layout?: BoardListLayout
  /** 글이 하나도 없을 때(검색 포함)의 안내. */
  empty: { icon: LucideIcon; title: string; action?: ReactNode; searchReset?: ReactNode }
}) {
  const data = query.data
  // 앞 검색·쪽의 결과를 이어 보이는 중에는 건수를 지금 조건의 값으로 치지 않는다.
  const current = query.isPlaceholderData ? undefined : data
  useRegisterAiScreenContext(
    buildBoardContext({
      label,
      q,
      count: current?.totalElements,
      hasMore: current ? current.page + 1 < current.totalPages : undefined,
    }),
  )

  // 범위를 넘은 쪽 번호는 마지막 쪽으로 — 앞 결과를 이어 보이는 중(placeholder)에는 판단하지 않는다.
  const lastPage = data ? Math.max(data.totalPages - 1, 0) : 0
  const outOfRange = current != null && page > lastPage
  const clamp = useEffectEvent((to: number) => onPageChange(to, { replace: true }))
  useEffect(() => {
    if (outOfRange) clamp(lastPage)
  }, [outOfRange, lastPage])

  if (query.isError && !data) {
    return (
      <LoadErrorState title="글 목록을 불러오지 못했습니다" queries={[query]} error={query.error} testId="board-posts-error" />
    )
  }
  // 이어 보이는 앞 결과에 행이 없으면(0건, 범위를 넘은 쪽) 「글이 없습니다」나 빈 표가 아니라 로딩으로 둔다.
  if (!data || outOfRange || (query.isPlaceholderData && data.content.length === 0)) {
    return (
      <div role="status" aria-label="글 목록을 불러오는 중" className="space-y-2">
        {Array.from({ length: 5 }, (_, i) => (
          <Skeleton key={i} className="h-10 w-full" />
        ))}
      </div>
    )
  }
  if (data.totalElements === 0) {
    return q ? (
      <EmptyState icon={SearchX} title="검색 결과가 없습니다" action={empty.searchReset} className="gap-3 py-16" />
    ) : (
      <EmptyState icon={empty.icon} title={empty.title} action={empty.action} className="gap-3 py-16" />
    )
  }
  return (
    <div className="space-y-4">
      {layout === 'CARD' ? (
        <BoardPostCards posts={data.content} />
      ) : (
        <BoardPostTable posts={data.content} showBoardName={showBoardName} />
      )}
      <SimplePagination
        page={page}
        totalPages={data.totalPages}
        onPageChange={onPageChange}
        totalElements={data.totalElements}
      />
    </div>
  )
}
