// 게시판 2차 사이드바(WP-3158) — 글쓰기 · 필독(안 읽은 수, WP-3167) · AI 초안(확인할 수, WP-3169) · 최근 글 · 북마크 · 범위별 게시판 · 게시판 만들기.
import { Bell, Bookmark, FileText, Lock, Newspaper, Plus } from 'lucide-react'
import { Link, NavLink, useMatch } from 'react-router-dom'

import { AiIcon } from '@/components/ai/AiIcon'
import { CountBadge } from '@/components/CountBadge'
import { useSidebarAttention } from '@/components/layout/sidebar/sidebarContext'
import { SidebarTitle } from '@/components/layout/sidebar/SidebarTitle'
import { sidebarLinkClass } from '@/components/layout/sidebar-link'
import { LoadErrorState } from '@/components/LoadErrorState'
import { Button } from '@/components/ui/button'
import { Skeleton } from '@/components/ui/skeleton'
import { useBoardDrafts } from '@/hooks/queries/useBoardDrafts'
import { useMustReadPosts } from '@/hooks/queries/useBoardMustRead'
import { useCachedPostBoardId } from '@/hooks/queries/useBoardPost'
import { useBoards, useCanCreateBoard } from '@/hooks/queries/useBoards'
import { groupBoards } from '@/lib/boardGroups'
import { boardDraftsPath, boardPath, boardWritePath } from '@/lib/boardPaths'

export function BoardSidebar() {
  const boards = useBoards()
  const { canCreate } = useCanCreateBoard()
  const mustReadCount = useMustReadPosts().data?.totalElements ?? 0
  // 메뉴를 숨긴 동안 여는 버튼에 점을 띄운다 — 확인 안 한 필독 글(WP-3398).
  useSidebarAttention(mustReadCount > 0)
  const draftCount = useBoardDrafts().data?.totalElements ?? 0
  // 초안이 없어도 그 화면에 있는 동안은 항목을 남긴다.
  const onDrafts = useMatch(`${boardDraftsPath}/*`) != null
  // 지금 게시판 — /board/:boardId 와 그 아래 화면. recent·new·posts 는 숫자가 아니라 걸리지 않는다.
  const match = useMatch('/board/:boardId/*')
  // 글 화면(/board/posts/:postId)은 주소에 게시판이 없어 그 글의 게시판을 본다.
  const postMatch = useMatch('/board/posts/:postId/*')
  const postId = Number(postMatch?.params.postId)
  const postBoardId = useCachedPostBoardId(Number.isInteger(postId) ? postId : null)
  const currentId = postBoardId ?? Number(match?.params.boardId)
  const groups = groupBoards(boards.data ?? [])
  const ordered = groups.flatMap((g) => g.boards)
  // 글쓰기 대상 — 지금 게시판에 쓸 수 있으면 거기, 아니면 쓸 수 있는 첫 게시판.
  const writeTarget = ordered.find((b) => b.id === currentId && b.canWrite) ?? ordered.find((b) => b.canWrite)

  return (
    <aside aria-label="게시판 사이드바" className="flex w-56 shrink-0 flex-col border-r bg-sidebar/40">
      <SidebarTitle icon={<Newspaper className="h-[18px] w-[18px] shrink-0 text-muted-foreground" aria-hidden="true" />}>게시판</SidebarTitle>
      <div className="flex-1 space-y-3 overflow-y-auto p-3">
        {writeTarget && (
          <Button asChild className="w-full">
            <Link to={boardWritePath(writeTarget.id)}>
              <Plus aria-hidden="true" />
              글쓰기
            </Link>
          </Button>
        )}
        <nav aria-label="게시판 목록" className="space-y-3">
          <div className="space-y-1">
            <NavLink
              to="/board/must-read"
              className={sidebarLinkClass}
              aria-label={mustReadCount > 0 ? `필독 확인 안 한 글 ${mustReadCount}건` : undefined}
            >
              <Bell className="h-4 w-4 shrink-0" aria-hidden="true" />
              필독
              <CountBadge count={mustReadCount} className="ml-auto" />
            </NavLink>
            {(draftCount > 0 || onDrafts) && (
              <NavLink
                to={boardDraftsPath}
                className={sidebarLinkClass}
                aria-label={draftCount > 0 ? `확인할 AI 초안 ${draftCount}건` : undefined}
              >
                <AiIcon className="h-4 w-4 shrink-0" aria-hidden="true" />
                AI 초안
                <CountBadge count={draftCount} className="ml-auto" />
              </NavLink>
            )}
            <NavLink to="/board/recent" className={sidebarLinkClass}>
              <FileText className="h-4 w-4 shrink-0" aria-hidden="true" />
              최근 글
            </NavLink>
            <NavLink to="/board/bookmarks" className={sidebarLinkClass}>
              <Bookmark className="h-4 w-4 shrink-0" aria-hidden="true" />
              북마크
            </NavLink>
          </div>
          {boards.isPending && <Skeleton className="h-24 w-full" />}
          {boards.isError && !boards.data && (
            <LoadErrorState
              variant="inline"
              title="게시판 목록을 불러오지 못했습니다"
              queries={[boards]}
              error={boards.error}
              testId="board-sidebar-error"
            />
          )}
          {groups.map((group) => (
            <div key={group.key} role="group" aria-label={group.label} className="space-y-1">
              <p aria-hidden="true" className="px-3 text-xs font-semibold text-muted-foreground">
                {group.label}
              </p>
              {group.boards.map((board) => {
                const Icon = board.scope === 'MEMBERS' ? Lock : Newspaper
                // 글 화면은 주소가 게시판이 아니라 NavLink 로는 켜지지 않는다 — 모든 게시판을 Link 로 두고 켜짐을 직접 단다
                // (요소 종류가 바뀌면 다시 만들어져 포커스를 잃는다).
                const active = board.id === currentId
                return (
                  <Link
                    key={board.id}
                    to={boardPath(board.id)}
                    aria-current={active ? 'page' : undefined}
                    className={sidebarLinkClass({ isActive: active })}
                  >
                    <Icon className="h-4 w-4 shrink-0" aria-hidden="true" />
                    <span className="truncate" title={board.name}>
                      {board.name}
                    </span>
                  </Link>
                )
              })}
            </div>
          ))}
        </nav>
        {canCreate && (
          <NavLink to="/board/new" className={sidebarLinkClass}>
            <Plus className="h-4 w-4 shrink-0" aria-hidden="true" />
            게시판 만들기
          </NavLink>
        )}
      </div>
    </aside>
  )
}
