// 게시글 목록(WP-3158) — 데스크톱은 표, 모바일은 두 줄 행. 키보드·낭독기 진입점은 제목 링크다.
// 고정 글은 번호 대신 핀, 필독 글은 배지·굵은 제목, 읽음 현황이 있으면 조회 자리에 「읽음 41/58」(WP-3167).
import { Paperclip } from 'lucide-react'
import { Link, useNavigate } from 'react-router-dom'

import { BoardAiMark } from '@/components/board-app/BoardAiMark'
import { BoardMatchedAttachment } from '@/components/board-app/BoardMatchedAttachment'
import { MustReadBadge, PinnedMark, ReadOrViewCount } from '@/components/board-app/BoardPostBadges'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table'
import { useIsMobile } from '@/hooks/useIsMobile'
import { boardPostPath } from '@/lib/boardPaths'
import { formatDateOnly } from '@/lib/formatters'
import { ROW_ENTRY_LINK_CLASS } from '@/lib/rowEntryLink'
import { cn } from '@/lib/utils'
import type { BoardPostRow } from '@/types/board'

/** 제목 옆 첨부 표시·댓글 수. */
function PostMarks({ post }: { post: BoardPostRow }) {
  return (
    <>
      {post.hasAttachment && (
        <span className="shrink-0 text-muted-foreground">
          <Paperclip className="h-3.5 w-3.5" aria-hidden="true" />
          <span className="sr-only">첨부 있음</span>
        </span>
      )}
      {post.commentCount > 0 && (
        <span className="shrink-0 text-xs text-primary">
          <span className="sr-only">댓글 </span>[{post.commentCount}]
        </span>
      )}
    </>
  )
}

/** showBoardName — 최근 글·북마크처럼 여러 게시판이 섞이면 번호 대신 게시판 이름을 보인다. */
export function BoardPostTable({
  posts,
  showBoardName = false,
  q,
}: {
  posts: BoardPostRow[]
  showBoardName?: boolean
  /** 검색어 — 맞은 첨부 줄의 강조에 쓴다(WP-3451). */
  q: string
}) {
  const isMobile = useIsMobile()
  const navigate = useNavigate()
  // 번호가 있는 게시판 목록만 고정 글을 위로 올린다 — 섞인 목록은 순서·첫 열을 그대로 둔다.
  const pinned = (post: BoardPostRow) => post.pinned && !showBoardName
  const hasReadCount = posts.some((p) => p.readCount != null)

  if (isMobile) {
    return (
      <ul aria-label="게시글 목록" className="divide-y rounded-md border">
        {posts.map((post) => (
          <li key={post.id}>
            <Link to={boardPostPath(post.id)} className="block space-y-0.5 px-3 py-2.5 hover:bg-muted/50">
              <span className="flex items-center gap-1.5">
                {pinned(post) && <PinnedMark />}
                {post.mustRead && <MustReadBadge />}
                <span className={cn('truncate text-sm', post.mustRead && 'font-semibold')}>{post.title}</span>
                <PostMarks post={post} />
              </span>
              {/* 좁으면 게시판·작성자 이름만 따로 줄여(긴 게시판 이름이 작성자를 밀어내지 않게) AI 표식·날짜·수는 남긴다(WP-3169).
                  {' '} 는 읽는 이름의 띄어쓰기다. */}
              <span className="flex min-w-0 items-center gap-1 text-xs text-muted-foreground">
                {showBoardName && (
                  <>
                    <span className="truncate">{post.boardName}</span>{' '}
                    <span className="shrink-0">·</span>{' '}
                  </>
                )}
                <span className="truncate">{post.author.name}</span>{' '}
                <BoardAiMark kind={post.author.kind} />{' '}
                <span className="shrink-0">
                  · {formatDateOnly(post.createdAt)} · <ReadOrViewCount post={post} />
                </span>
              </span>
              {post.matchedAttachment && <BoardMatchedAttachment match={post.matchedAttachment} q={q} />}
            </Link>
          </li>
        ))}
      </ul>
    )
  }

  return (
    <div className="rounded-md border">
      <Table aria-label="게시글 목록" className="table-fixed">
        <TableHeader>
          <TableRow>
            <TableHead className={showBoardName ? 'w-36' : 'w-16'}>{showBoardName ? '게시판' : '번호'}</TableHead>
            <TableHead>제목</TableHead>
            <TableHead className="w-48">작성자</TableHead>
            <TableHead className="w-28">작성일</TableHead>
            <TableHead className={cn('text-right', hasReadCount ? 'w-32' : 'w-16')}>
              {hasReadCount ? '조회·읽음' : '조회'}
            </TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {posts.map((post) => (
            <TableRow key={post.id} className="cursor-pointer" onClick={() => navigate(boardPostPath(post.id))}>
              <TableCell className="truncate text-muted-foreground">
                {showBoardName ? post.boardName : pinned(post) ? <PinnedMark /> : post.postNo}
              </TableCell>
              <TableCell>
                <span className="flex min-w-0 items-center gap-1.5">
                  {post.mustRead && <MustReadBadge />}
                  <Link
                    to={boardPostPath(post.id)}
                    onClick={(e) => e.stopPropagation()}
                    className={cn(ROW_ENTRY_LINK_CLASS, 'truncate', post.mustRead && 'font-semibold')}
                    title={post.title}
                  >
                    {post.title}
                  </Link>
                  <PostMarks post={post} />
                </span>
                {post.matchedAttachment && <BoardMatchedAttachment match={post.matchedAttachment} q={q} className="mt-0.5" />}
              </TableCell>
              <TableCell>
                {/* 좁으면 부서가 먼저, 그다음 이름이 줄고 AI 표식은 남는다(WP-3169). */}
                <span className="flex min-w-0 items-center gap-1">
                  <span className="truncate">{post.author.name}</span>{' '}
                  <BoardAiMark kind={post.author.kind} />
                  {post.author.department && (
                    <>
                      {' '}
                      <span className="shrink-[100] truncate text-xs text-muted-foreground">{post.author.department}</span>
                    </>
                  )}
                </span>
              </TableCell>
              <TableCell className="text-muted-foreground">{formatDateOnly(post.createdAt)}</TableCell>
              <TableCell className="truncate text-right text-muted-foreground">
                <ReadOrViewCount post={post} label="" />
              </TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
    </div>
  )
}
