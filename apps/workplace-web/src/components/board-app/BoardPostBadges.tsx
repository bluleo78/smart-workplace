// 필독·상단 고정 표시(WP-3167) — 목록(표·모바일 행·카드)의 배지·핀·읽음 수, 글 화면 제목 위의 배지 줄.
import { Pin } from 'lucide-react'

import { Badge } from '@/components/ui/badge'
import { formatUntilDate } from '@/lib/formatters'
import type { BoardPostDetail, BoardPostRow } from '@/types/board'

/** 「필독」 배지 — 목록 행과 글 화면이 함께 쓴다. */
export function MustReadBadge() {
  return (
    <Badge variant="destructive" className="px-1.5">
      필독
    </Badge>
  )
}

/** 목록의 고정 표시 — 아이콘만이라 낭독기용 글자를 함께 둔다. */
export function PinnedMark() {
  return (
    <span className="inline-flex shrink-0 align-middle text-primary">
      <Pin className="h-3.5 w-3.5" aria-hidden="true" />
      <span className="sr-only">상단 고정</span>
    </span>
  )
}

/** 목록의 조회 자리 — 필독 중이고 현황을 켠 글은 「읽음 41/58」, 아니면 조회수. 머리글이 있는 표는 label 을 비운다. */
export function ReadOrViewCount({ post, label = '조회 ' }: { post: BoardPostRow; label?: string }) {
  return post.readCount == null ? `${label}${post.viewCount}` : `읽음 ${post.readCount}/${post.targetCount}`
}

/** 글 화면 — 「필독」「상단 고정 ~12-31」. 둘 다 아니면 없다. */
export function PostNoticeBadges({ post }: { post: BoardPostDetail }) {
  if (!post.mustRead && !post.pinned) return null
  return (
    <div data-testid="board-post-badges" className="flex flex-wrap items-center gap-2">
      {post.mustRead && <MustReadBadge />}
      {post.pinned && (
        <Badge variant="secondary">
          <Pin aria-hidden="true" />
          상단 고정 {formatUntilDate(post.pinnedUntil)}
        </Badge>
      )}
    </div>
  )
}
