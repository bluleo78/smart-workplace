// AI 초안으로 글쓰기(/board/drafts/:draftId, WP-3169) — 확인할 사람이 초안을 고쳐 자기 이름으로 게시한다.
// 주소를 경로형으로 둔 까닭: 나가기 확인은 pathname 이 바뀔 때만 묻는다. ?draft= 였다면 다른 초안을 열 때 쓰던 글이 말없이 사라진다.
import { FileQuestion } from 'lucide-react'
import { useNavigate, useParams } from 'react-router-dom'

import { BoardEditorForbidden, BoardEditorLoading } from '@/components/board-app/BoardEditorStates'
import { BoardPostForm } from '@/components/board-app/BoardPostForm'
import { useOpenOnFreshData } from '@/components/board-app/useOpenOnFreshData'
import { Page } from '@/components/layout/Page'
import { ResourceErrorState } from '@/components/layout/ResourceErrorState'
import { LoadErrorState } from '@/components/LoadErrorState'
import { useBoardDraft } from '@/hooks/queries/useBoardDrafts'
import { isNotFoundError } from '@/lib/api-error'
import { boardDraftsPath, parseBoardRouteId } from '@/lib/boardPaths'

export function BoardDraftEditorPage() {
  const { draftId = '' } = useParams()
  // 다른 초안으로 옮기면 폼을 새로 띄운다 — 앞 초안의 값을 물려받지 않게.
  return <DraftEditor key={`draft-${draftId}`} draftId={parseBoardRouteId(draftId)} />
}

function DraftNotFound() {
  const navigate = useNavigate()
  return (
    <ResourceErrorState
      icon={FileQuestion}
      title="초안을 찾을 수 없습니다"
      description="이미 게시했거나 버렸거나 주소가 잘못되었습니다."
      actionLabel="게시판으로"
      onAction={() => navigate('/board')}
      titleAs="h1"
    />
  )
}

function DraftEditor({ draftId }: { draftId: number | null }) {
  const draft = useBoardDraft(draftId)
  const { opened, fresh } = useOpenOnFreshData(draft, (d) => d.canPublish)
  if (draftId == null) return <DraftNotFound />
  if (opened) return <BoardPostForm boardId={opened.boardId} draft={opened} />
  if (draft.isError) {
    if (isNotFoundError(draft.error)) return <DraftNotFound />
    return (
      <Page width="reading">
        <Page.Header title="글쓰기" />
        <Page.Body>
          <LoadErrorState title="초안을 불러오지 못했습니다" queries={[draft]} error={draft.error} testId="board-draft-error" />
        </Page.Body>
      </Page>
    )
  }
  if (!fresh) return <BoardEditorLoading />
  // 그 게시판을 읽지도 못할 수 있다 — 초안을 버릴 수 있는 목록으로 보낸다.
  return <BoardEditorForbidden title="글을 쓸 권한이 없습니다" to={boardDraftsPath} label="AI 초안으로" />
}
