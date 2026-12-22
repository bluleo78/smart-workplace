// 게시판·게시글을 열 수 없을 때의 안내(WP-3158) — 403·404 는 게시판으로 돌아가고, 그 밖의 실패는 다시 시도.
import { useQueryClient } from '@tanstack/react-query'
import { FileQuestion, Lock } from 'lucide-react'
import { useEffect } from 'react'
import { useNavigate } from 'react-router-dom'

import { ResourceErrorState } from '@/components/layout/ResourceErrorState'
import { LoadErrorState, type RetryableQuery } from '@/components/LoadErrorState'
import { boardKeys } from '@/hooks/queries/boardKeys'
import { apiErrorStatus, isNotFoundOrForbiddenError } from '@/lib/api-error'

export function BoardAccessError({
  error,
  query,
  target = '게시판',
}: {
  error: unknown
  query?: RetryableQuery
  /** 열려던 것 — 문구만 다르다. */
  target?: '게시판' | '글'
}) {
  const navigate = useNavigate()
  const queryClient = useQueryClient()
  // 없거나 볼 수 없게 된 게시판이 목록 캐시에 남아 있으면 /board 가 다시 거기로 보낸다 — 목록을 새로 받게 한다.
  const gone = error == null || isNotFoundOrForbiddenError(error)
  useEffect(() => {
    if (gone) void queryClient.invalidateQueries({ queryKey: boardKeys.list() })
  }, [gone, queryClient])

  if (!gone && query) {
    return (
      <LoadErrorState
        title={target === '글' ? '글을 불러오지 못했습니다' : '게시판을 불러오지 못했습니다'}
        queries={[query]}
        error={error}
        testId="board-error"
      />
    )
  }
  const forbidden = apiErrorStatus(error) === 403
  return (
    <ResourceErrorState
      icon={forbidden ? Lock : FileQuestion}
      title={forbidden ? `볼 수 없는 ${target}입니다` : `없는 ${target}입니다`}
      description={forbidden ? '게시판 범위에 들어 있지 않습니다.' : '삭제되었거나 주소가 잘못되었습니다.'}
      actionLabel="게시판으로"
      onAction={() => navigate('/board')}
      titleAs="h1"
    />
  )
}
