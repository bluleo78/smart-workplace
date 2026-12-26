import { Link2Off, Share2 } from 'lucide-react'

import { cn } from '@/lib/utils'

/**
 * 공유 상태 표식 — 이 페이지가 스페이스 밖에 열려 있다는 것(또는 만료)을 메뉴를 열지 않고 알게 한다. 노트와 HTML 문서 머리 줄이 같이 쓴다.
 * 좁은 데스크톱 머리 줄(WP-3644, 「공유」 단추가 ⋯ 안)은 아이콘만 — 이름은 title·스크린리더 글. 모바일 제목 옆은 글자까지 보인다(showLabel).
 */
export function WikiShareStateBadge({ expired, showLabel = false }: { expired: boolean; showLabel?: boolean }) {
  const label = expired ? '공유 만료' : '공유 중'
  const Icon = expired ? Link2Off : Share2
  return (
    <span
      data-testid={expired ? 'wiki-page-share-expired-badge' : 'wiki-page-shared-badge'}
      title={showLabel ? undefined : label}
      className={cn(
        'inline-flex shrink-0 items-center rounded',
        showLabel ? 'gap-0.5 whitespace-nowrap px-1 text-[11px]' : 'p-1',
        expired ? 'bg-muted text-muted-foreground' : 'bg-primary/10 text-primary',
      )}
    >
      <Icon className="size-3" aria-hidden="true" />
      {showLabel ? label : <span className="sr-only">{label}</span>}
    </span>
  )
}
