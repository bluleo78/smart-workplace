// 「내 기안」 상태 필터(WP-3399) — 진행 중·완료·반려·회수 함을 오가는 알약 링크. 주소(/approval/my-*)가 곧 고른 상태다.
import { Link } from 'react-router-dom'

import { boxFromSlug, boxPath, MY_STATUS_SLUGS } from '@/lib/approval/boxes'
import { cn } from '@/lib/utils'

export function MyStatusFilter({ slug }: { slug: string }) {
  return (
    <nav aria-label="기안 상태" className="flex flex-wrap gap-2">
      {MY_STATUS_SLUGS.map((s) => {
        const active = s === slug
        return (
          <Link
            key={s}
            to={boxPath(s)}
            aria-current={active ? 'page' : undefined}
            className={cn(
              'inline-flex items-center rounded-full border px-3 py-1 text-sm transition-colors pointer-coarse:min-h-11',
              active ? 'border-primary bg-primary/10 text-primary' : 'text-muted-foreground hover:bg-accent/50',
            )}
          >
            {boxFromSlug(s)!.label}
          </Link>
        )
      })}
    </nav>
  )
}
