// 게시글 상세(WP-3158) — 게시판 › 이름, 제목·메타, 본문, 첨부, 북마크·수정·삭제, 댓글. 열 때 조회수를 한 번 올린다.
// 필독(WP-3167) — 배지·「확인」 상자, 볼 수 있는 사람에게는 읽음 현황을 넓으면 오른쪽 열, 좁으면 본문과 댓글 사이에 둔다.
import { Bookmark, MoreHorizontal } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import { Link, useNavigate, useParams } from 'react-router-dom'

import { AiLabel } from '@/components/ai/AiLabel'
import { useRegisterAiScreenContext } from '@/components/ai/screen-context/useAiScreenContext'
import { AttachmentList } from '@/components/attachments/AttachmentList'
import { BoardAccessError } from '@/components/board-app/BoardAccessError'
import { BoardAiMark } from '@/components/board-app/BoardAiMark'
import { BoardCommentSection } from '@/components/board-app/BoardCommentSection'
import { BoardConfirmBox } from '@/components/board-app/BoardConfirmBox'
import { PostNoticeBadges } from '@/components/board-app/BoardPostBadges'
import { BoardPostBody } from '@/components/board-app/BoardPostBody'
import { BoardReadStatusPanel } from '@/components/board-app/BoardReadStatusPanel'
import { Breadcrumb } from '@/components/layout/Breadcrumb'
import { Page } from '@/components/layout/Page'
import { useRegisterMobilePageHeading } from '@/components/mobile/MobilePageHeadingContext'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '@/components/overlay/dropdown-menu'
import { Button } from '@/components/ui/button'
import { DeleteConfirmDialog } from '@/components/ui/delete-confirm-dialog'
import { Skeleton } from '@/components/ui/skeleton'
import {
  useBoardPost,
  useDeleteBoardPost,
  useDropBoardPost,
  useRecordBoardView,
  useToggleBookmark,
} from '@/hooks/queries/useBoardPost'
import { useDocumentTitle } from '@/hooks/useDocumentTitle'
import { useIsMobile } from '@/hooks/useIsMobile'
import { buildBoardPostContext } from '@/lib/aiScreenContext/builders/board'
import { isNotFoundOrForbiddenError } from '@/lib/api-error'
import { boardPath, boardPostEditPath, parseBoardRouteId } from '@/lib/boardPaths'
import { formatDateTimeMinute } from '@/lib/formatters'
import { cn } from '@/lib/utils'
import type { BoardPostDetail } from '@/types/board'

export function BoardPostPage() {
  const { postId = '' } = useParams()
  // 글을 옮기면 새로 띄운다 — 조회수 기록·삭제 창이 앞 글 것을 물려받지 않게.
  return <BoardPostView key={postId} postId={parseBoardRouteId(postId)} />
}

function BoardPostView({ postId }: { postId: number | null }) {
  const post = useBoardPost(postId)
  if (postId == null) return <BoardAccessError target="글" error={null} />
  if (post.isError && (!post.data || isNotFoundOrForbiddenError(post.error))) {
    return <BoardAccessError target="글" error={post.error} query={post} />
  }
  if (!post.data) {
    return (
      <Page width="reading">
        <Page.Header />
        <Page.Body>
          <div role="status" aria-label="글을 불러오는 중" className="space-y-3">
            <Skeleton className="h-7 w-2/3" />
            <Skeleton className="h-40 w-full" />
          </div>
        </Page.Body>
      </Page>
    )
  }
  return <BoardPost post={post.data} />
}

/** 이 화면을 연 것을 한 번만 센다 — 다시 받기·다시 그리기·StrictMode 이중 실행에도. */
function useRecordViewOnce(boardId: number, postId: number) {
  const record = useRecordBoardView(boardId, postId)
  const recorded = useRef(false)
  useEffect(() => {
    if (recorded.current) return
    recorded.current = true
    void record()
  }, [record])
}

function BoardPost({ post }: { post: BoardPostDetail }) {
  const navigate = useNavigate()
  const isMobile = useIsMobile()
  const bookmark = useToggleBookmark(post.boardId, post.id)
  const remove = useDeleteBoardPost(post.boardId, post.id)
  const dropPost = useDropBoardPost()
  const [confirmingDelete, setConfirmingDelete] = useState(false)
  useRecordViewOnce(post.boardId, post.id)
  useDocumentTitle([post.title, '게시판'])
  // 이 화면은 글을 받은 뒤에만 그려지므로 불러오기 전·볼 수 없는 글은 싣지 않는다(WP-3169).
  useRegisterAiScreenContext(
    buildBoardPostContext({ boardId: post.boardId, boardName: post.boardName, postId: post.id, title: post.title }),
  )
  // 모바일 상세 바의 「게시판」은 제목이 아니라 글 제목이 화면의 h1 이다.
  useRegisterMobilePageHeading(true)

  const confirmDelete = () =>
    remove.mutate(undefined, {
      // 화면을 먼저 옮기고 지운 글의 캐시를 버린다.
      onSuccess: () => {
        navigate(boardPath(post.boardId), { replace: true })
        dropPost(post.id)
      },
    })

  const bookmarkButton = (
    <Button
      type="button"
      variant="ghost"
      size="icon"
      // 모바일 머리말에서는 44px 누름 영역.
      className="max-lg:size-11"
      aria-label="북마크"
      aria-pressed={post.bookmarked}
      onClick={() => !bookmark.isPending && bookmark.mutate(post.bookmarked)}
    >
      <Bookmark aria-hidden="true" className={cn(post.bookmarked && 'fill-current text-primary')} />
    </Button>
  )
  const editLink = (
    <Button asChild variant="outline" size="sm">
      <Link to={boardPostEditPath(post.id)}>수정</Link>
    </Button>
  )
  // 글쓴이 이름은 AI 표식을 사이에 두려고 따로 그린다(WP-3169).
  const meta = [
    post.author.department,
    formatDateTimeMinute(post.createdAt),
    `조회 ${post.viewCount}`,
    post.edited ? '(수정됨)' : null,
  ]

  return (
    // 현황이 있으면 오른쪽 열 자리가 필요해 읽기 폭 제한을 안쪽 열에 둔다.
    <Page width={post.canViewReadStatus ? 'full' : 'reading'}>
      <Page.Header
        leading={
          <Breadcrumb
            items={[
              { key: 'board-app', label: '게시판', to: '/board' },
              { key: post.boardId, label: post.board.name, to: boardPath(post.boardId) },
            ]}
            // 마지막 항목(게시판)도 돌아갈 링크다 — 지금 화면은 그 게시판의 글이다.
            renderItem={(item, { current, className }) =>
              current ? (
                <Link to={boardPath(post.boardId)} className={className}>
                  {item.label}
                </Link>
              ) : null
            }
          />
        }
        leadingGrow
        actions={
          <>
            {bookmarkButton}
            {post.canEdit && (
              <>
                {editLink}
                <DropdownMenu>
                  <DropdownMenuTrigger asChild>
                    <Button type="button" variant="ghost" size="icon" aria-label="글 메뉴">
                      <MoreHorizontal aria-hidden="true" />
                    </Button>
                  </DropdownMenuTrigger>
                  <DropdownMenuContent align="end">
                    <DropdownMenuItem variant="destructive" onSelect={() => setConfirmingDelete(true)}>
                      삭제
                    </DropdownMenuItem>
                  </DropdownMenuContent>
                </DropdownMenu>
              </>
            )}
          </>
        }
        mobilePrimaryAction={bookmarkButton}
        // 모바일 ⋯ 는 그 자체가 메뉴라 항목을 펼쳐 넣는다.
        mobileActions={
          post.canEdit ? (
            <>
              {editLink}
              <Button
                type="button"
                variant="ghost"
                size="sm"
                className="text-destructive"
                onClick={() => {
                  // ⋯ 패널은 항목을 누르면 숨어 확인 창이 이 단추로 초점을 돌릴 수 없다 — 먼저 ⋯ 로 옮겨 그리로 돌아오게 한다.
                  document.querySelector<HTMLElement>('[data-testid="mobile-header-more"]')?.focus()
                  setConfirmingDelete(true)
                }}
              >
                삭제
              </Button>
            </>
          ) : null
        }
      />
      <Page.Body>
        {/* 폭 판정은 뷰포트가 아니라 본문 폭(@container) — 레일·사이드바만큼 좁아지기 때문. */}
        <div className="@container">
          <div
            className={cn(
              'grid grid-cols-[minmax(0,1fr)] gap-6',
              post.canViewReadStatus && '@4xl:grid-cols-[minmax(0,48rem)_16rem] @4xl:grid-rows-[auto_1fr]',
            )}
          >
            <div className="min-w-0 space-y-6">
              <article className="space-y-4">
                <header className="space-y-1">
                  {/* 모바일 머리말에는 경로가 없어 게시판으로 돌아갈 링크를 본문 위에 둔다. */}
                  {isMobile && (
                    <Link to={boardPath(post.boardId)} className="text-xs text-muted-foreground">
                      {post.board.name}
                    </Link>
                  )}
                  <PostNoticeBadges post={post} />
                  <h1 className="text-xl font-semibold break-words">{post.title}</h1>
                  <p data-testid="board-post-meta" className="text-sm text-muted-foreground">
                    {post.author.name} <BoardAiMark kind={post.author.kind} />
                    {' · '}
                    {meta.filter(Boolean).join(' · ')}
                    {post.aiDrafted && (
                      <>
                        {' · '}
                        <AiLabel>AI 초안</AiLabel>
                      </>
                    )}
                  </p>
                </header>
                <BoardPostBody boardId={post.boardId} body={post.body} mentions={post.mentions} />
                <AttachmentList
                  files={post.attachments}
                  contentPath={(fileId) => `/board-posts/${post.id}/attachments/${fileId}/content`}
                  // 미리 보기를 연 채 「이 파일」이라고 물으면 AI 가 read_file 로 읽는다(WP-3450).
                  aiRefs={(fileId) => ({ source: 'board', postId: post.id, attachmentId: fileId })}
                />
              </article>
              <BoardConfirmBox post={post} />
            </div>
            {post.canViewReadStatus && (
              <div data-testid="board-post-aside" className="min-w-0 space-y-3 @4xl:col-start-2 @4xl:row-span-2 @4xl:row-start-1">
                <BoardReadStatusPanel post={post} />
              </div>
            )}
            <div className="min-w-0">
              <BoardCommentSection postId={post.id} boardId={post.boardId} enabled={post.commentsEnabled} />
            </div>
          </div>
        </div>
      </Page.Body>
      <DeleteConfirmDialog
        entityName="글"
        itemName={post.title}
        description="글과 댓글·첨부가 모두 지워지고 되돌릴 수 없습니다."
        open={confirmingDelete}
        // 닫으면 초점은 확인창 공용 규칙이 메뉴를 연 ⋯ 로 돌린다.
        onOpenChange={setConfirmingDelete}
        onConfirm={confirmDelete}
      />
    </Page>
  )
}
