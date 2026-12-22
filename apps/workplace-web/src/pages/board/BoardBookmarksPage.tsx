// 북마크(WP-3158) — 내가 담은 글(담은 때 내림차순). 쪽은 주소(?page=)에 둔다.
import { Bookmark } from 'lucide-react'

import { BoardPostSection } from '@/components/board-app/BoardPostSection'
import { usePageParam } from '@/components/board-app/usePageParam'
import { Page } from '@/components/layout/Page'
import { useBookmarkPosts } from '@/hooks/queries/useBoardPosts'

export function BoardBookmarksPage() {
  const [page, setPage] = usePageParam()
  const posts = useBookmarkPosts(page)
  return (
    <Page>
      <Page.Header title="북마크" />
      <Page.Body>
        <BoardPostSection
          label="북마크"
          query={posts}
          page={page}
          onPageChange={setPage}
          showBoardName
          empty={{ icon: Bookmark, title: '북마크한 글이 없습니다' }}
        />
      </Page.Body>
    </Page>
  )
}
