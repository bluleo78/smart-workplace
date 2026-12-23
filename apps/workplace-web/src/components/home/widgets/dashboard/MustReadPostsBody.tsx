// 홈 위젯 「확인하지 않은 필독」(WP-3167) — 확인 안 한 필독 글을 count 건 보인다. 조회는 사이드바 배지와 함께 쓰는 첫 쪽(useMustReadPosts).
// 머리의 건수 배지(MustReadPostsCount)는 카드가 제목 옆에 그린다.
import { Megaphone } from 'lucide-react'
import { useId } from 'react'
import { Link } from 'react-router-dom'

import { BoardAiMark } from '@/components/board-app/BoardAiMark'
import { CountBadge } from '@/components/CountBadge'
import { HOME_FOCUS_RING } from '@/components/home/focusRing'
import { Skeleton } from '@/components/ui/skeleton'
import { useMustReadPosts } from '@/hooks/queries/useBoardMustRead'
import { boardPostPath } from '@/lib/boardPaths'
import { formatDateOnly } from '@/lib/formatters'
import { HIT_AREA_Y_COARSE } from '@/lib/hitArea'
import { showsLoadError } from '@/lib/queryFailure'
import type { BoardPostRow } from '@/types/board'

import { WidgetError } from '../WidgetError'
import { WidgetEmptyState } from './WidgetEmptyState'

const ALL_LINK = { label: '게시판·필독 전체 보기', to: '/board/must-read' }

/** 제목 옆 빨간 건수 배지 — 보이는 행 수가 아니라 확인 안 한 전체 수. 0 이면 없다. 낭독은 맨 숫자 대신 「N건」. */
export function MustReadPostsCount() {
  const { data } = useMustReadPosts()
  const total = data?.totalElements ?? 0
  if (total <= 0) return null
  return (
    <>
      <span aria-hidden="true" className="inline-flex">
        <CountBadge count={total} data-testid="dash-must-read-count" />
      </span>
      {/* 앞 공백 — 낭독 이름이 「필독23건」으로 붙지 않게(flex 안 공백 글자는 자리를 차지하지 않는다). */}
      {' '}
      <span className="sr-only">{total}건</span>
    </>
  )
}

export default function MustReadPostsBody({
  count = 5,
  previewData,
}: {
  count?: number
  previewData?: BoardPostRow[]
}) {
  // 행 설명 id 접두 — 훅 규칙상 early return 전에 둔다.
  const base = useId()
  const query = useMustReadPosts(0, { enabled: !previewData })
  const { data, isLoading, refetch } = query
  // 실패 안내는 로딩보다 먼저 본다 — 다시 부르는 동안에도 안내를 둬야 다시 시도의 초점이 남는다(WP-881).
  if (!previewData && showsLoadError(query))
    return <WidgetError onRetry={() => refetch()} retrying={query.isFetching} testId="dash-must-read-error" />
  if (!previewData && isLoading)
    return (
      <div aria-busy="true" aria-label="불러오는 중">
        <Skeleton className="h-20 w-full" />
      </div>
    )

  const posts = previewData ?? data?.content ?? []
  if (posts.length === 0)
    return (
      <WidgetEmptyState
        icon={Megaphone}
        tone="positive"
        title="확인할 필독이 없습니다"
        description="새 필독 글이 올라오면 여기에 모입니다"
        cta={ALL_LINK}
        testId="dash-must-read-empty"
      />
    )

  return (
    <div data-testid="dash-must-read">
      <ul className="space-y-0.5">
        {posts.slice(0, count).map((post) => {
          const metaId = `${base}-${post.id}-meta`
          // AI 작성자는 이름과 날짜 사이에 표식이 끼어 조각으로 그린다(WP-3169). meta 는 마우스 툴팁 글이다.
          const date = formatDateOnly(post.createdAt)
          const meta = `${post.boardName} · ${post.author.name}${post.author.kind === 'AGENT' ? ' AI' : ''} · ${date}`
          return (
            <li key={post.id}>
              <Link
                to={boardPostPath(post.id)}
                data-testid="dash-must-read-row"
                aria-label={`글 열기: ${post.title}`}
                aria-describedby={metaId}
                className={`block rounded px-1 py-1.5 hover:bg-muted/50 ${HOME_FOCUS_RING}`}
              >
                <span className="block truncate text-sm font-medium" title={post.title}>
                  {post.title}
                </span>
                <span id={metaId} className="flex min-w-0 items-center gap-1 text-xs text-muted-foreground" title={meta}>
                  {/* 게시판·작성자 이름은 따로 줄어 긴 게시판 이름이 작성자를 밀어내지 않는다. */}
                  <span className="truncate">{post.boardName}</span>{' '}
                  <span className="shrink-0">·</span>{' '}
                  <span className="truncate">{post.author.name}</span>{' '}
                  <BoardAiMark kind={post.author.kind} />{' '}
                  <span className="shrink-0">· {date}</span>
                </span>
              </Link>
            </li>
          )
        })}
      </ul>
      <Link
        to={ALL_LINK.to}
        className={`mt-2 inline-block rounded px-1 py-1 text-xs text-ai-accent hover:underline ${HOME_FOCUS_RING} ${HIT_AREA_Y_COARSE}`}
      >
        {ALL_LINK.label}
      </Link>
    </div>
  )
}
