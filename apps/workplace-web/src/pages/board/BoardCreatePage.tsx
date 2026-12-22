// 게시판 만들기(WP-3158) — board:manage 가 있어야 한다. 만든 뒤 새 게시판으로(내가 읽을 수 없으면 /board).
import { ShieldAlert } from 'lucide-react'
import { Link, useNavigate } from 'react-router-dom'

import { BoardForm } from '@/components/board-app/BoardForm'
import { Page } from '@/components/layout/Page'
import { ResourceErrorState } from '@/components/layout/ResourceErrorState'
import { LoadErrorState } from '@/components/LoadErrorState'
import { Button } from '@/components/ui/button'
import { Skeleton } from '@/components/ui/skeleton'
import { useCanCreateBoard, useCreateBoard } from '@/hooks/queries/useBoards'
import { useAuth } from '@/hooks/useAuth'
import { extractApiError } from '@/lib/api-error'
import { boardPath } from '@/lib/boardPaths'

const FORM_ID = 'board-create-form'

export function BoardCreatePage() {
  const navigate = useNavigate()
  const { user } = useAuth()
  const permission = useCanCreateBoard()
  const create = useCreateBoard()

  if (!permission.canCreate && !permission.isLoading && !permission.isError) {
    return (
      <ResourceErrorState
        icon={ShieldAlert}
        title="게시판을 만들 권한이 없습니다"
        description="필요한 권한: 게시판 만들기·관리"
        actionLabel="게시판으로"
        onAction={() => navigate('/board')}
        titleAs="h1"
      />
    )
  }

  const submitButton = (
    <Button type="submit" size="sm" form={FORM_ID} disabled={!permission.canCreate || create.isPending}>
      만들기
    </Button>
  )
  const cancel = (
    <Button asChild variant="ghost" size="sm">
      <Link to="/board">취소</Link>
    </Button>
  )
  return (
    <Page width="settings">
      <Page.Header
        title="게시판 만들기"
        actions={
          <>
            {cancel}
            {submitButton}
          </>
        }
        mobilePrimaryAction={submitButton}
        mobileActions={cancel}
      />
      <Page.Body>
        {permission.canCreate ? (
          <BoardForm
            id={FORM_ID}
            creator={user ? { id: user.id, name: user.name } : undefined}
            serverError={create.isError ? extractApiError(create.error, '게시판을 만들지 못했습니다') : null}
            saved={create.isSuccess}
            onSubmit={(body) =>
              create.mutate(body, { onSuccess: ({ id, readable }) => navigate(readable ? boardPath(id) : '/board') })
            }
          />
        ) : permission.isError ? (
          <LoadErrorState title="권한을 확인하지 못했습니다" onRetry={permission.refetch} testId="board-permission-error" />
        ) : (
          <Skeleton className="h-64 w-full" />
        )}
      </Page.Body>
    </Page>
  )
}
