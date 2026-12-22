// 쪽 이동(WP-3158, 디자인 시스템 04 §7) — 처음·이전·번호·다음·마지막. page 는 0부터, 화면 표기는 1부터.
// 한 쪽 이하면 아무것도 그리지 않는다. 좁은 화면에서는 처음·마지막을 숨긴다(번호의 양 끝으로 갈 수 있다).
import { ChevronLeft, ChevronRight, ChevronsLeft, ChevronsRight } from 'lucide-react'

import { cn } from '@/lib/utils'

import { Button } from './button'

/** 보일 쪽 번호(0부터) — 7쪽 이하면 모두, 넘으면 양 끝과 현재 ±2. 빠진 자리는 null(…). */
function visiblePages(page: number, totalPages: number): (number | null)[] {
  const all = Array.from({ length: totalPages }, (_, i) => i)
  if (totalPages <= 7) return all
  const shown = all.filter((i) => i === 0 || i === totalPages - 1 || Math.abs(i - page) <= 2)
  return shown.flatMap((p, i) => (i > 0 && p - shown[i - 1] > 1 ? [null, p] : [p]))
}

export function SimplePagination({
  page,
  totalPages,
  onPageChange,
  totalElements,
}: {
  page: number
  totalPages: number
  onPageChange: (page: number) => void
  /** 주면 「총 N건」을 함께 보인다. */
  totalElements?: number
}) {
  if (totalPages <= 1) return null
  const first = page <= 0
  const last = page >= totalPages - 1
  const edges = [
    { label: '첫 쪽', icon: ChevronsLeft, to: 0, disabled: first, className: 'hidden sm:inline-flex' },
    { label: '이전 쪽', icon: ChevronLeft, to: page - 1, disabled: first },
    { label: '다음 쪽', icon: ChevronRight, to: page + 1, disabled: last },
    { label: '마지막 쪽', icon: ChevronsRight, to: totalPages - 1, disabled: last, className: 'hidden sm:inline-flex' },
  ]
  const edge = ({ label, icon: Icon, to, disabled, className }: (typeof edges)[number]) => (
    <Button
      key={label}
      type="button"
      variant="ghost"
      size="icon-sm"
      aria-label={label}
      disabled={disabled}
      className={className}
      onClick={() => onPageChange(to)}
    >
      <Icon aria-hidden="true" />
    </Button>
  )
  return (
    <nav aria-label="쪽 이동" className="flex flex-wrap items-center justify-center gap-x-3 gap-y-1">
      <div className="flex items-center">
        {edges.slice(0, 2).map(edge)}
        <ul className="flex items-center">
          {visiblePages(page, totalPages).map((p, i) => (
            <li key={p ?? `gap-${i}`}>
              {p == null ? (
                <span className="px-1 text-sm text-muted-foreground">…</span>
              ) : (
                <Button
                  type="button"
                  variant="ghost"
                  size="icon-sm"
                  aria-label={`${p + 1}쪽`}
                  aria-current={p === page ? 'page' : undefined}
                  className={cn(p === page && 'bg-accent font-semibold')}
                  onClick={() => onPageChange(p)}
                >
                  {p + 1}
                </Button>
              )}
            </li>
          ))}
        </ul>
        {edges.slice(2).map(edge)}
      </div>
      {totalElements != null && <span className="text-xs text-muted-foreground">총 {totalElements}건</span>}
    </nav>
  )
}
