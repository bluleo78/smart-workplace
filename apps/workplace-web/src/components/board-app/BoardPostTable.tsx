// 게시글 목록(WP-3158) — 데스크톱은 표, 모바일은 두 줄 행. 키보드·낭독기 진입점은 제목 링크다.
import { Paperclip } from 'lucide-react'
import { Link, useNavigate } from 'react-router-dom'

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
export function BoardPostTable({ posts, showBoardName = false }: { posts: BoardPostRow[]; showBoardName?: boolean }) {
  const isMobile = useIsMobile()
  const navigate = useNavigate()

  if (isMobile) {
    return (
      <ul aria-label="게시글 목록" className="divide-y rounded-md border">
        {posts.map((post) => (
          <li key={post.id}>
            <Link to={boardPostPath(post.id)} className="block space-y-0.5 px-3 py-2.5 hover:bg-muted/50">
              <span className="flex items-center gap-1.5">
                <span className="truncate text-sm">{post.title}</span>
                <PostMarks post={post} />
              </span>
              <span className="block truncate text-xs text-muted-foreground">
                {showBoardName && `${post.boardName} · `}
                {post.author.name} · {formatDateOnly(post.createdAt)} · 조회 {post.viewCount}
              </span>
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
            <TableHead className="w-16 text-right">조회</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {posts.map((post) => (
            <TableRow key={post.id} className="cursor-pointer" onClick={() => navigate(boardPostPath(post.id))}>
              <TableCell className="truncate text-muted-foreground">
                {showBoardName ? post.boardName : post.postNo}
              </TableCell>
              <TableCell>
                <span className="flex min-w-0 items-center gap-1.5">
                  <Link
                    to={boardPostPath(post.id)}
                    onClick={(e) => e.stopPropagation()}
                    className={cn(ROW_ENTRY_LINK_CLASS, 'truncate')}
                    title={post.title}
                  >
                    {post.title}
                  </Link>
                  <PostMarks post={post} />
                </span>
              </TableCell>
              <TableCell className="truncate">
                {post.author.name}
                {post.author.department && (
                  <span className="ml-1 text-xs text-muted-foreground">{post.author.department}</span>
                )}
              </TableCell>
              <TableCell className="text-muted-foreground">{formatDateOnly(post.createdAt)}</TableCell>
              <TableCell className="text-right text-muted-foreground">{post.viewCount}</TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
    </div>
  )
}
