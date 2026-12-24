// 게시글 카드 목록(WP-3168) — 「카드」 모양 게시판의 글 목록·검색 결과. 카드 전체가 글로 가는 링크 하나다.
// 고정 핀·필독 배지·굵은 제목·읽음 수는 표와 같다(WP-3167).
import { useEffect, useRef, useState } from 'react'
import { Link } from 'react-router-dom'

import { BoardAiMark } from '@/components/board-app/BoardAiMark'
import { BoardMatchedAttachment } from '@/components/board-app/BoardMatchedAttachment'
import { MustReadBadge, PinnedMark, ReadOrViewCount } from '@/components/board-app/BoardPostBadges'
import { boardImageSource } from '@/components/mentions/bodyImageSource'
import { useApiBlobUrl } from '@/hooks/queries/useApiBlobUrl'
import { boardPostPath } from '@/lib/boardPaths'
import { formatNumericDateOmitThisYear } from '@/lib/formatters'
import { cn } from '@/lib/utils'
import type { BoardPostRow } from '@/types/board'

const COVER_IMAGE_CLASS = 'h-full w-full object-cover'

/** 표지가 없거나 불러오지 못한 카드의 빗금 무늬. */
function CoverPattern() {
  return (
    <span
      data-testid="board-card-cover-pattern"
      className="block h-full w-full bg-[repeating-linear-gradient(45deg,transparent_0,transparent_10px,var(--border)_10px,var(--border)_11px)]"
    />
  )
}

/**
 * 표지 그림 — 게시글 본문(BoardPostImage)과 같은 규칙: 이 게시판의 그림은 인증 blob, https 는 그대로, 그 밖은 요청하지 않는다.
 * 인증 그림은 <img loading="lazy"> 로 미룰 수 없어, 화면 가까이 온 뒤에야 받는다(카드 20장이 한꺼번에 요청하지 않게).
 */
function Cover({ boardId, src }: { boardId: number; src: string | null }) {
  const authed = src != null && boardImageSource(boardId).accepts(src)
  const ref = useRef<HTMLSpanElement>(null)
  const [near, setNear] = useState(false)
  const [broken, setBroken] = useState(false)

  useEffect(() => {
    const el = ref.current
    if (!authed || near || !el) return
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((e) => e.isIntersecting)) setNear(true)
      },
      { rootMargin: '200px' },
    )
    observer.observe(el)
    return () => observer.disconnect()
  }, [authed, near])

  const blob = useApiBlobUrl(authed && near ? src : null)
  const url = authed ? blob.url : src?.startsWith('https://') ? src : null
  const failed = broken || blob.isError || (!authed && url == null)

  return (
    <span ref={ref} className="block aspect-video w-full overflow-hidden border-b bg-muted">
      {failed ? (
        <CoverPattern />
      ) : (
        url && (
          // 장식 그림 — 링크 이름은 제목·요약이 만든다.
          <img
            src={url}
            alt=""
            loading="lazy"
            referrerPolicy="no-referrer"
            className={COVER_IMAGE_CLASS}
            onError={() => setBroken(true)}
          />
        )
      )}
    </span>
  )
}

/** 열 수는 화면이 아니라 목록 칸의 폭으로 정한다(사이드바·AI 패널에 따라 달라진다) — 3·2·1열, 휴대폰은 1열. */
export function BoardPostCards({ posts, q }: { posts: BoardPostRow[]; q: string }) {
  return (
    <div className="@container">
      <ul aria-label="게시글 목록" data-layout="card" className="grid grid-cols-1 gap-3 @lg:grid-cols-2 @3xl:grid-cols-3">
        {posts.map((post) => (
          <li key={post.id} className="min-w-0">
            <Link
              to={boardPostPath(post.id)}
              className="flex h-full flex-col overflow-hidden rounded-lg border hover:bg-muted/50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            >
              {/* 표지 주소가 바뀌면 실패 상태를 새로 시작한다. */}
              <Cover key={post.coverImageUrl} boardId={post.boardId} src={post.coverImageUrl} />
              <span className="flex flex-1 flex-col gap-1 p-3">
                <span className="flex min-w-0 items-center gap-1.5">
                  {post.pinned && <PinnedMark />}
                  {post.mustRead && <MustReadBadge />}
                  <span className={cn('truncate text-sm', post.mustRead ? 'font-semibold' : 'font-medium')} title={post.title}>
                    {post.title}
                  </span>
                </span>
                {/* 요약이 비어도 두 줄 높이를 지킨다(그림만 있는 글). 긴 주소는 아무 데서나 접어야 말줄임이 붙는다. */}
                <span className="line-clamp-2 min-h-10 text-sm leading-5 wrap-anywhere text-muted-foreground">{post.summary}</span>
                {post.matchedAttachment && <BoardMatchedAttachment match={post.matchedAttachment} q={q} />}
                <span className="mt-auto flex items-center gap-1 pt-1 text-xs text-muted-foreground">
                  <span className="truncate">{post.author.name}</span>{' '}
                  <BoardAiMark kind={post.author.kind} />{' '}
                  <span className="shrink-0">
                    · {formatNumericDateOmitThisYear(post.createdAt)}
                    {/* 댓글이 0개면 댓글 수를 적지 않는다 — 표 목록(BoardPostTable)과 같은 조건. */}
                    {post.commentCount > 0 && <> · 댓글 {post.commentCount}</>} · <ReadOrViewCount post={post} />
                  </span>
                </span>
              </span>
            </Link>
          </li>
        ))}
      </ul>
    </div>
  )
}
