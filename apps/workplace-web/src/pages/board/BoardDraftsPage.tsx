// 확인할 AI 초안(/board/drafts, WP-3169) — 링크를 잃어도 찾아 열거나 버린다. 쪽은 주소(?page=)에 둔다.
import { FilePen } from 'lucide-react'
import { useState } from 'react'
import { Link } from 'react-router-dom'

import { useRegisterAiScreenContext } from '@/components/ai/screen-context/useAiScreenContext'
import { DiscardDraftDialog } from '@/components/board-app/DiscardDraftDialog'
import { useClampPage, usePageParam } from '@/components/board-app/usePageParam'
import { EmptyState } from '@/components/layout/EmptyState'
import { Page } from '@/components/layout/Page'
import { LoadErrorState } from '@/components/LoadErrorState'
import { Button } from '@/components/ui/button'
import { SimplePagination } from '@/components/ui/simple-pagination'
import { Skeleton } from '@/components/ui/skeleton'
import { useBoardDrafts } from '@/hooks/queries/useBoardDrafts'
import { useAuth } from '@/hooks/useAuth'
import { buildBoardContext } from '@/lib/aiScreenContext/builders/board'
import { boardDraftPath } from '@/lib/boardPaths'
import { formatDateTimeMinute } from '@/lib/formatters'
import type { BoardPostDraftRow } from '@/types/board'

export function BoardDraftsPage() {
  return (
    <Page>
      <Page.Header title="AI 초안" />
      <Page.Body>
        <DraftList />
      </Page.Body>
    </Page>
  )
}

function DraftList() {
  const [page, setPage] = usePageParam()
  const drafts = useBoardDrafts(page)
  const { user } = useAuth()
  // 버릴 초안은 창이 닫힌 뒤에도 둔다 — 닫히는 동안 창의 제목이 비지 않게.
  const [discarding, setDiscarding] = useState<BoardPostDraftRow | null>(null)
  const [confirming, setConfirming] = useState(false)
  const data = drafts.data
  // 다른 탭에서 게시했거나 새 초안에 밀려 보이는 쪽에서 빠지면 닫는다 — 열림을 남기면 그 초안이 있는 쪽으로 갈 때 창이 저절로 열린다.
  if (confirming && !data?.content.some((draft) => draft.id === discarding?.id)) setConfirming(false)
  // 앞 쪽의 결과를 이어 보이는 중에는 건수를 싣지 않는다.
  const current = drafts.isPlaceholderData ? undefined : data
  useRegisterAiScreenContext(
    buildBoardContext({
      label: 'AI 초안',
      q: '',
      count: current?.totalElements,
      hasMore: current ? current.page + 1 < current.totalPages : undefined,
    }),
  )

  // 마지막 줄을 버리면 그 쪽이 비므로 마지막 쪽으로 간다.
  const outOfRange = useClampPage(drafts, page, setPage)

  if (drafts.isError && !data) {
    return (
      <LoadErrorState title="초안 목록을 불러오지 못했습니다" queries={[drafts]} error={drafts.error} testId="board-drafts-error" />
    )
  }
  if (!data || outOfRange) {
    return (
      <div role="status" aria-label="초안 목록을 불러오는 중">
        <Skeleton className="h-24 w-full" />
      </div>
    )
  }
  if (data.totalElements === 0) {
    return <EmptyState icon={FilePen} title="확인할 AI 초안이 없습니다" className="gap-3 py-16" />
  }
  return (
    <div className="space-y-4">
      <ul aria-label="확인할 AI 초안" className="divide-y rounded-md border">
        {data.content.map((draft) => (
          <li key={draft.id} className="flex flex-wrap items-center gap-3 px-3 py-3">
            <div className="min-w-0 flex-1 basis-60">
              <p className="font-medium break-words">{draft.title}</p>
              <p className="text-sm text-muted-foreground">
                {[
                  draft.boardName,
                  // 홈 AI 와 내 토큰으로 붙은 AI 는 내 이름으로 부른다.
                  draft.createdBy.userId === user?.id ? '내 AI 비서' : draft.createdBy.name,
                  formatDateTimeMinute(draft.createdAt),
                ].join(' · ')}
              </p>
            </div>
            <Button asChild variant="outline" size="sm">
              <Link to={boardDraftPath(draft.id)} aria-label={`열어서 확인: ${draft.title}`}>
                열어서 확인
              </Link>
            </Button>
            <Button
              type="button"
              variant="ghost"
              size="sm"
              aria-label={`버리기: ${draft.title}`}
              onClick={() => {
                setDiscarding(draft)
                setConfirming(true)
              }}
            >
              버리기
            </Button>
          </li>
        ))}
      </ul>
      <SimplePagination page={page} totalPages={data.totalPages} onPageChange={setPage} totalElements={data.totalElements} />
      <DiscardDraftDialog
        draft={discarding}
        open={confirming}
        onOpenChange={setConfirming}
      />
    </div>
  )
}
