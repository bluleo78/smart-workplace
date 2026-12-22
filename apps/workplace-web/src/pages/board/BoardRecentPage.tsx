// 최근 글(WP-3158) — 읽을 수 있는 모든 게시판의 새 글. 쪽은 주소(?page=)에 둔다.
import { FileText } from 'lucide-react'

import { BoardPostSection } from '@/components/board-app/BoardPostSection'
import { usePageParam } from '@/components/board-app/usePageParam'
import { Page } from '@/components/layout/Page'
import { useRecentPosts } from '@/hooks/queries/useBoardPosts'

export function BoardRecentPage() {
  const [page, setPage] = usePageParam()
  const posts = useRecentPosts(page)
  return (
    <Page>
      <Page.Header title="최근 글" />
      <Page.Body>
        <BoardPostSection
          label="최근 글"
          query={posts}
          page={page}
          onPageChange={setPage}
          showBoardName
          empty={{ icon: FileText, title: '최근 글이 없습니다' }}
        />
      </Page.Body>
    </Page>
  )
}
