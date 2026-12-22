// 게시판 글 목록(WP-3158) — 제목·범위, 제목·내용·작성자 거르기, 새 글 알림·설정, 표와 쪽 이동. 쪽·검색어는 주소(?page=&q=)에 둔다.
import { Bell, BellOff, ClipboardList, Settings } from 'lucide-react'
import { type Ref, useRef } from 'react'
import { Link, useParams, useSearchParams } from 'react-router-dom'

import { BoardAccessError } from '@/components/board-app/BoardAccessError'
import { BoardPostSection } from '@/components/board-app/BoardPostSection'
import { usePageParam } from '@/components/board-app/usePageParam'
import { Page } from '@/components/layout/Page'
import { Button } from '@/components/ui/button'
import { FilterInput } from '@/components/ui/filter-input'
import { Skeleton } from '@/components/ui/skeleton'
import { useBoardPosts } from '@/hooks/queries/useBoardPosts'
import { useBoard, useToggleBoardMute } from '@/hooks/queries/useBoards'
import { useDocumentTitle } from '@/hooks/useDocumentTitle'
import { useIsMobile } from '@/hooks/useIsMobile'
import { useSearchDraft } from '@/hooks/useSearchDraft'
import { isNotFoundOrForbiddenError } from '@/lib/api-error'
import { boardScopeLabel } from '@/lib/boardGroups'
import { boardSettingsPath, boardWritePath, parseBoardRouteId } from '@/lib/boardPaths'
import type { BoardDetail } from '@/types/board'

/** 주소의 게시판마다 새로 그린다 — 앞 게시판의 입력 중 검색어가 옮겨 가지 않게. */
export function BoardPostListPage() {
  const { boardId = '' } = useParams()
  return <BoardPostListView key={boardId} boardId={parseBoardRouteId(boardId)} />
}

function BoardPostListView({ boardId }: { boardId: number | null }) {
  const board = useBoard(boardId)
  if (boardId == null) return <BoardAccessError error={null} />
  if (board.isError && (!board.data || isNotFoundOrForbiddenError(board.error))) {
    return <BoardAccessError error={board.error} query={board} />
  }
  if (!board.data) {
    return (
      <Page>
        <Page.Header title="게시판" />
        <Page.Body>
          <Skeleton className="h-40 w-full" />
        </Page.Body>
      </Page>
    )
  }
  return <BoardPosts board={board.data} />
}

/** 검색 칸 — 타이핑 중 값은 여기 두고 주소(q)는 잠시 뒤에 쓴다(한글 조합이 끊기지 않게). */
function BoardSearchInput({
  q,
  onWrite,
  inputRef,
  className,
}: {
  className: string
  q: string
  onWrite: (next: string) => void
  inputRef: Ref<HTMLInputElement>
}) {
  const { draft, setDraft } = useSearchDraft(q, onWrite)
  return <FilterInput placeholder="제목·내용·작성자" value={draft} onChange={setDraft} inputRef={inputRef} className={className} />
}

function BoardPosts({ board }: { board: BoardDetail }) {
  useDocumentTitle([board.name, '게시판'])
  const isMobile = useIsMobile()
  const [params, setParams] = useSearchParams()
  const q = params.get('q') ?? ''
  // 공백만 있는 주소의 q 는 검색이 아니다.
  const term = q.trim()
  const [page, setPage] = usePageParam()
  const posts = useBoardPosts(board.id, page, term)
  const mute = useToggleBoardMute(board.id)
  const inputRef = useRef<HTMLInputElement>(null)

  // 검색어가 바뀌면 1쪽부터 — 이력에는 쌓지 않는다.
  const writeQuery = (next: string) =>
    setParams(
      (prev) => {
        const sp = new URLSearchParams(prev)
        sp.delete('page')
        if (next) sp.set('q', next)
        else sp.delete('q')
        return sp
      },
      { replace: true },
    )

  // 목록 조회가 403·404 면(그사이 권한을 잃거나 지워짐) 게시판 접근 안내로 바꾼다.
  if (posts.isError && isNotFoundOrForbiddenError(posts.error)) return <BoardAccessError error={posts.error} />

  const muteLabel = board.muted ? '새 글 알림 켜기' : '새 글 알림 끄기'
  const MuteIcon = board.muted ? BellOff : Bell
  // 데스크톱은 머리말의 고정 폭, 모바일은 본문 위 전체 폭.
  const search = <BoardSearchInput q={q} onWrite={writeQuery} inputRef={inputRef} className={isMobile ? 'max-w-none' : 'w-64'} />
  // 알림·설정 — 데스크톱은 머리말의 아이콘 단추.
  const boardActions = (
    <>
      <Button
        type="button"
        variant="ghost"
        size="icon"
        className="pointer-coarse:size-11"
        aria-label={muteLabel}
        title={muteLabel}
        disabled={mute.isPending}
        onClick={() => mute.mutate(board.muted)}
      >
        <MuteIcon aria-hidden="true" />
      </Button>
      {board.canManage && (
        <Button asChild variant="ghost" size="icon" className="pointer-coarse:size-11">
          <Link to={boardSettingsPath(board.id)} aria-label="게시판 설정" title="게시판 설정">
            <Settings aria-hidden="true" />
          </Link>
        </Button>
      )}
    </>
  )
  // 모바일은 ⋯ 메뉴의 글자 항목 — 머리말에 두면 알림 종이 둘이 되고 게시판 이름이 잘린다.
  const mobileMenu = (
    <>
      <Button
        type="button"
        variant="ghost"
        size="sm"
        // 항목이 알림 하나뿐이어도(관리자가 아님) 머리말에 꺼내지 않고 ⋯ 에 둔다.
        data-keep-menu
        disabled={mute.isPending}
        onClick={() => mute.mutate(board.muted)}
      >
        <MuteIcon aria-hidden="true" />
        {muteLabel}
      </Button>
      {board.canManage && (
        <Button asChild variant="ghost" size="sm">
          <Link to={boardSettingsPath(board.id)}>
            <Settings aria-hidden="true" />
            게시판 설정
          </Link>
        </Button>
      )}
    </>
  )

  return (
    <Page>
      <Page.Header
        title={board.name}
        meta={<span className="shrink-0 text-xs text-muted-foreground">{boardScopeLabel(board)}</span>}
        actions={
          <>
            {search}
            {boardActions}
          </>
        }
        // 모바일은 검색 칸을 본문 위에 두고 알림·설정은 ⋯ 에 담는다.
        mobileActions={mobileMenu}
      />
      <Page.Body className="space-y-3">
        {isMobile && search}
        <BoardPostSection
          label={board.name}
          layout={board.listLayout}
          q={term}
          query={posts}
          page={page}
          onPageChange={setPage}
          empty={{
            icon: ClipboardList,
            title: '아직 글이 없습니다',
            action: board.canWrite && (
              <Button asChild size="sm">
                <Link to={boardWritePath(board.id)}>글쓰기</Link>
              </Button>
            ),
            searchReset: (
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => {
                  writeQuery('')
                  inputRef.current?.focus()
                }}
              >
                검색 초기화
              </Button>
            ),
          }}
        />
      </Page.Body>
    </Page>
  )
}
