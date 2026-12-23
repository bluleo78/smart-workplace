// 게시글 쓰기(/board/:boardId/write)·고치기(/board/posts/:postId/edit)(WP-3158). 폼은 BoardPostForm 이다.
import { useState } from 'react'
import { useParams } from 'react-router-dom'

import { BoardAccessError } from '@/components/board-app/BoardAccessError'
import { BoardEditorForbidden, BoardEditorLoading } from '@/components/board-app/BoardEditorStates'
import { BoardPostForm } from '@/components/board-app/BoardPostForm'
import { useOpenOnFreshData } from '@/components/board-app/useOpenOnFreshData'
import { useBoardPost } from '@/hooks/queries/useBoardPost'
import { useBoard } from '@/hooks/queries/useBoards'
import { boardPath, boardPostPath, parseBoardRouteId } from '@/lib/boardPaths'

export function BoardPostEditorPage() {
  const { boardId, postId } = useParams()
  return postId === undefined ? (
    <WritePost key={`write-${boardId}`} boardId={parseBoardRouteId(boardId ?? '')} />
  ) : (
    <EditPost key={`edit-${postId}`} postId={parseBoardRouteId(postId)} />
  )
}

function WritePost({ boardId }: { boardId: number | null }) {
  const board = useBoard(boardId)
  // 한 번 열면 붙잡는다 — 뒤의 재조회 실패·권한 변화가 쓰던 폼을 없애지 않게.
  const [opened, setOpened] = useState(false)
  if (!opened && board.data?.canWrite) setOpened(true)
  if (boardId == null) return <BoardAccessError error={null} />
  if (opened) return <BoardPostForm boardId={boardId} />
  if (board.isError) return <BoardAccessError error={board.error} query={board} />
  if (!board.data) return <BoardEditorLoading />
  return <BoardEditorForbidden title="글을 쓸 권한이 없습니다" to={boardPath(boardId)} label="게시판으로" />
}

function EditPost({ postId }: { postId: number | null }) {
  const post = useBoardPost(postId, { fresh: true })
  const { opened, fresh } = useOpenOnFreshData(post, (p) => p.canEdit)
  if (postId == null) return <BoardAccessError target="글" error={null} />
  if (opened) return <BoardPostForm boardId={opened.boardId} post={opened} />
  if (post.isError) return <BoardAccessError target="글" error={post.error} query={post} />
  if (!fresh) return <BoardEditorLoading />
  return <BoardEditorForbidden title="글을 고칠 권한이 없습니다" to={boardPostPath(postId)} label="글로" />
}
