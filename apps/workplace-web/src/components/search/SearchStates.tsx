// 통합 검색 팔레트(WP-1353)의 공용 상태 조각 — 스켈레톤·실패(다시 시도)·빈 결과.
import { Skeleton } from '@/components/ui/skeleton'
import { NEXT_PAGE_PAUSED_LABEL } from '@/hooks/useNextPageRequest'
import { cn } from '@/lib/utils'

/** 결과 줄 모양의 스켈레톤 — 로딩 중 레이아웃이 튀지 않게. */
export function RowSkeletons({ count }: { count: number }) {
  return (
    <div className="flex flex-col gap-1 px-2 py-1" aria-hidden data-testid="global-search-loading">
      {Array.from({ length: count }, (_, i) => (
        <Skeleton key={i} className="h-7 w-full" />
      ))}
    </div>
  )
}

/**
 * 한 쪽(또는 한 묶음)을 못 불러왔을 때 — 그 조회만 다시 시도한다.
 * paused 면 다시 시도가 연결 끊김으로 멈춘 상태(WP-3401) — 같은 단추를 남겨 초점을 지키고, 다시 연결되면 스스로 이어 받으므로 누름은 무시한다.
 */
export function RetryNotice({ onRetry, testId, paused = false }: { onRetry: () => void; testId: string; paused?: boolean }) {
  return (
    <p className={cn('flex items-center gap-1 px-2 py-2 text-xs', paused ? 'text-muted-foreground' : 'text-destructive')} data-testid={testId}>
      {paused ? NEXT_PAGE_PAUSED_LABEL : '불러오지 못했습니다'} ·
      <button
        type="button"
        aria-disabled={paused || undefined}
        onClick={() => {
          if (!paused) onRetry()
        }}
        className="underline hover:no-underline"
      >
        다시 시도
      </button>
    </p>
  )
}
