import { useQueryClient } from '@tanstack/react-query'
import { FilePen } from 'lucide-react'
import { useEffect, useState } from 'react'
import { Link } from 'react-router-dom'

import { AiLabel } from '@/components/ai/AiLabel'
import { DiscardDraftDialog } from '@/components/board-app/DiscardDraftDialog'
import { EmptyState } from '@/components/layout/EmptyState'
import { Button } from '@/components/ui/button'
import { Skeleton } from '@/components/ui/skeleton'
import { boardKeys } from '@/hooks/queries/boardKeys'
import { useBoardDraft } from '@/hooks/queries/useBoardDrafts'
import { boardDraftPath } from '@/lib/boardPaths'
import { useNotFoundWithoutData } from '@/lib/queryFailure'

import { useWidgetLoadError } from './useWidgetLoadError'
import { WidgetError } from './WidgetError'
import { WidgetFrame } from './WidgetFrame'

const TITLE = '게시판'

/** 카드 대신 보이는 한 줄 안내 — 다시 시도할 것이 없는 상태(번호 없음·사라진 초안). */
function Notice({ title }: { title: string }) {
  return (
    <WidgetFrame title={TITLE}>
      <EmptyState icon={FilePen} title={title} testId="board_post_draft-notice" variant="widget" />
    </WidgetFrame>
  )
}

/**
 * 홈 AI 가 만든 게시판 초안 카드(WP-3169) — show_board_post_draft 지시를 받아 게시 전 초안을 보여 준다.
 * 게시는 여기서 하지 않는다 — 「열어서 확인」으로 글쓰기 화면에서 사람이 등록한다.
 */
export default function BoardPostDraftWidget({ params }: { params?: Record<string, unknown> }) {
  const draftId = typeof params?.draftId === 'number' ? params.draftId : null
  if (draftId === null) return <Notice title="초안 번호가 없습니다" />
  return <DraftCard draftId={draftId} />
}

function DraftCard({ draftId }: { draftId: number }) {
  const queryClient = useQueryClient()
  const draft = useBoardDraft(draftId)
  const [confirming, setConfirming] = useState(false)

  // 홈 AI 가 내 이름으로 만든 초안은 알림이 오지 않아, 카드가 뜰 때 사이드바 배지·초안 목록을 다시 받게 한다.
  useEffect(() => {
    void queryClient.invalidateQueries({ queryKey: boardKeys.draftLists() })
  }, [queryClient, draftId])

  // 게시·버려 사라진 초안(404) — 받아 둔 내용이 있어도, 다시 부르는 중에도 이 안내다.
  const gone = useNotFoundWithoutData(draft, draftId)
  const loadError = useWidgetLoadError([draft], draftId)
  if (gone) return <Notice title="이미 게시했거나 버린 초안입니다" />
  // 받아 둔 내용이 있으면 일시 실패로 카드나 열린 확인 창을 없애지 않는다.
  if (loadError && !draft.data) {
    return (
      <WidgetFrame title={TITLE}>
        <WidgetError {...loadError} testId="board_post_draft-error" />
      </WidgetFrame>
    )
  }
  const data = draft.data
  if (!data) {
    return (
      <WidgetFrame title={TITLE}>
        <Skeleton className="h-24 w-full" />
      </WidgetFrame>
    )
  }

  return (
    <WidgetFrame title={TITLE}>
      <div className="flex flex-col gap-2 p-1" data-testid="board_post_draft-detail">
        <AiLabel>AI 초안</AiLabel>
        <p className="text-sm font-medium break-words">{data.title}</p>
        <p className="text-xs text-muted-foreground">{data.boardName} · 아직 게시되지 않음</p>
        <div className="flex flex-wrap gap-2">
          <Button asChild variant="outline" size="sm">
            <Link to={boardDraftPath(draftId)}>열어서 확인</Link>
          </Button>
          <Button type="button" variant="ghost" size="sm" onClick={() => setConfirming(true)}>
            버리기
          </Button>
        </div>
      </div>
      <DiscardDraftDialog draft={data} open={confirming} onOpenChange={setConfirming} />
    </WidgetFrame>
  )
}
