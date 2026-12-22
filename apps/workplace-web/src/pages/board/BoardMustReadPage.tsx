// 필독(WP-3167) — 내가 아직 확인하지 않은 필독 글. 쪽은 주소(?page=)에 둔다.
import { CircleCheck } from 'lucide-react'

import { BoardPostSection } from '@/components/board-app/BoardPostSection'
import { usePageParam } from '@/components/board-app/usePageParam'
import { Page } from '@/components/layout/Page'
import { useMustReadPosts } from '@/hooks/queries/useBoardMustRead'

export function BoardMustReadPage() {
  const [page, setPage] = usePageParam()
  const posts = useMustReadPosts(page)
  return (
    <Page>
      <Page.Header title="필독" />
      <Page.Body>
        <BoardPostSection
          label="필독"
          query={posts}
          page={page}
          onPageChange={setPage}
          showBoardName
          empty={{ icon: CircleCheck, title: '확인할 필독이 없습니다' }}
        />
      </Page.Body>
    </Page>
  )
}
