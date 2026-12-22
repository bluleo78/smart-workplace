// 게시판 설정(WP-3158) — 관리할 수 있는 사람만. 저장 뒤에는 게시판으로(읽지 못하게 됐으면 /board), 삭제 뒤에는 /board.
import { useQueryClient } from '@tanstack/react-query'
import { ShieldAlert } from 'lucide-react'
import { useState } from 'react'
import { Link, useNavigate, useParams } from 'react-router-dom'
import { toast } from 'sonner'

import { boardsApi } from '@/api/boards'
import { BoardAccessError } from '@/components/board-app/BoardAccessError'
import { BoardForm } from '@/components/board-app/BoardForm'
import { DeleteBoardDialog } from '@/components/board-app/DeleteBoardDialog'
import { ConfirmDiscard, SaveFailureBanner } from '@/components/board-app/SaveConflict'
import { Page, pageSettingsWidthClass } from '@/components/layout/Page'
import { ResourceErrorState } from '@/components/layout/ResourceErrorState'
import { Button } from '@/components/ui/button'
import { Skeleton } from '@/components/ui/skeleton'
import { boardKeys } from '@/hooks/queries/boardKeys'
import { useBoard, useDropBoardData, useUpdateBoard } from '@/hooks/queries/useBoards'
import { apiErrorStatus, extractApiError, extractApiErrorCode, handleApiError, isNotFoundOrForbiddenError } from '@/lib/api-error'
import { boardPath, parseBoardRouteId } from '@/lib/boardPaths'
import type { BoardDetail } from '@/types/board'

const FORM_ID = 'board-settings-form'

export function BoardSettingsPage() {
  const { boardId = '' } = useParams()
  return <BoardSettingsView key={boardId} boardId={parseBoardRouteId(boardId)} />
}

function BoardSettingsView({ boardId }: { boardId: number | null }) {
  const navigate = useNavigate()
  const board = useBoard(boardId, { fresh: true })
  // 화면을 열 때 이미 있던 캐시의 시각 — 이보다 새 응답을 받아야 폼을 연다. 캐시의 옛 값을 저장하면 남의 변경을 덮는다.
  const [cachedAt] = useState(board.dataUpdatedAt)
  const fresh = board.dataUpdatedAt > cachedAt
  if (boardId == null) return <BoardAccessError error={null} />
  // 다시 받지 못했으면 다시 시도. 폼이 열린 뒤의 백그라운드 실패는 404·403 이 아니면 여기 오지 않아 입력이 남는다.
  if (board.isError && (!board.data || !fresh || isNotFoundOrForbiddenError(board.error))) {
    return <BoardAccessError error={board.error} query={board} />
  }
  if (!board.data || !fresh) {
    return (
      <Page width="settings">
        <Page.Header title="게시판 설정" />
        <Page.Body>
          <Skeleton className="h-64 w-full" />
        </Page.Body>
      </Page>
    )
  }
  if (!board.data.canManage) {
    return (
      <ResourceErrorState
        icon={ShieldAlert}
        title="게시판을 관리할 권한이 없습니다"
        description="게시판 관리자에게 요청하세요."
        actionLabel="게시판으로"
        onAction={() => navigate(boardPath(boardId))}
        titleAs="h1"
      />
    )
  }
  return <BoardSettings board={board.data} />
}

function BoardSettings({ board }: { board: BoardDetail }) {
  const navigate = useNavigate()
  const update = useUpdateBoard(board.id)
  const dropBoardData = useDropBoardData()
  const queryClient = useQueryClient()
  // 폼을 연 때의 게시판을 붙잡는다 — 뒤의 재조회가 입력의 기준값·version 을 바꾸지 않게. 「새로 불러오기」만 바꾼다(seed 는 폼을 다시 만드는 번호).
  const [opened, setOpened] = useState({ board, seed: 0 })
  const [confirmingReload, setConfirmingReload] = useState(false)
  const [reloading, setReloading] = useState(false)
  const conflict =
    update.isError && apiErrorStatus(update.error) === 409 && extractApiErrorCode(update.error) === 'BOARD_CONFLICT'

  /** 409 뒤 — 최신 설정을 받아 폼을 그것으로 다시 만든다. 받지 못하면 쓰던 입력을 그대로 둔다. */
  const reload = async () => {
    setReloading(true)
    try {
      const latest = (await boardsApi.get(board.id)).data
      queryClient.setQueryData(boardKeys.detail(board.id), latest)
      setOpened((o) => ({ board: latest, seed: o.seed + 1 }))
      update.reset()
    } catch (error) {
      handleApiError(error, '게시판을 불러오지 못했습니다')
    } finally {
      setReloading(false)
    }
  }

  /** 화면을 먼저 옮기고 옛 캐시를 버린다. */
  const leave = (to: string) => {
    navigate(to)
    dropBoardData()
  }
  const submitButton = (
    <Button type="submit" size="sm" form={FORM_ID} disabled={update.isPending || reloading}>
      저장
    </Button>
  )
  const cancel = (
    <Button asChild variant="ghost" size="sm">
      <Link to={boardPath(board.id)}>취소</Link>
    </Button>
  )
  return (
    <Page width="settings">
      <Page.Header
        title="게시판 설정"
        meta={<span className="truncate text-xs text-muted-foreground">{board.name}</span>}
        actions={
          <>
            {cancel}
            {submitButton}
          </>
        }
        mobilePrimaryAction={submitButton}
        mobileActions={cancel}
      />
      {conflict && (
        <SaveFailureBanner
          message="다른 사람이 먼저 고쳤습니다"
          widthClass={pageSettingsWidthClass}
          onReload={() => setConfirmingReload(true)}
          reloadDisabled={reloading}
        />
      )}
      <Page.Body className="space-y-6">
        <BoardForm
          key={opened.seed}
          id={FORM_ID}
          initial={opened.board}
          serverError={update.isError && !conflict ? extractApiError(update.error, '게시판 설정을 저장하지 못했습니다') : null}
          saved={update.isSuccess}
          onSubmit={(body) =>
            !reloading &&
            update.mutate({ ...body, version: opened.board.version }, {
              onSuccess: ({ readable }) => {
                toast.success('게시판 설정을 저장했습니다')
                leave(readable ? boardPath(board.id) : '/board')
              },
            })
          }
        />
        <DeleteBoardDialog boardId={board.id} boardName={board.name} onDeleted={() => leave('/board')} />
      </Page.Body>
      <ConfirmDiscard
        open={confirmingReload}
        title="바꾼 설정을 버리고 새로 불러올까요?"
        description="저장하지 않은 설정 변경이 사라집니다."
        action="버리고 불러오기"
        cancel="계속 고치기"
        onCancel={() => setConfirmingReload(false)}
        onConfirm={() => {
          setConfirmingReload(false)
          void reload()
        }}
      />
    </Page>
  )
}
