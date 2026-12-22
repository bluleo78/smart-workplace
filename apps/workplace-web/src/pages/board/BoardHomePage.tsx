// /board(WP-3158) — 읽을 수 있는 첫 게시판(사이드바 순서)으로 보내고, 없으면 빈 상태.
import { ClipboardList } from 'lucide-react'
import { Link, Navigate } from 'react-router-dom'

import { EmptyState } from '@/components/layout/EmptyState'
import { Page } from '@/components/layout/Page'
import { LoadErrorState } from '@/components/LoadErrorState'
import { Button } from '@/components/ui/button'
import { Skeleton } from '@/components/ui/skeleton'
import { useBoards, useCanCreateBoard } from '@/hooks/queries/useBoards'
import { groupBoards } from '@/lib/boardGroups'
import { boardPath } from '@/lib/boardPaths'

export function BoardHomePage() {
  const boards = useBoards()
  const { canCreate } = useCanCreateBoard()
  const first = groupBoards(boards.data ?? [])[0]?.boards[0]
  if (first) return <Navigate to={boardPath(first.id)} replace />

  return (
    <Page>
      <Page.Header title="게시판" />
      <Page.Body>
        {boards.data ? (
          <EmptyState
            icon={ClipboardList}
            title="게시판이 없습니다"
            action={
              canCreate && (
                <Button asChild size="sm">
                  <Link to="/board/new">게시판 만들기</Link>
                </Button>
              )
            }
            className="gap-3 py-16"
          />
        ) : boards.isError ? (
          <LoadErrorState title="게시판 목록을 불러오지 못했습니다" queries={[boards]} error={boards.error} testId="board-home-error" />
        ) : (
          <Skeleton className="h-40 w-full" />
        )}
      </Page.Body>
    </Page>
  )
}
