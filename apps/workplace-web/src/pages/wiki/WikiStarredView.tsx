// WP-1765: 노트 「즐겨찾기」 — 내가 별표한 페이지를 공간을 가로질러 즐겨찾기한 순(최신 먼저)으로 보는 목록(/wiki/starred).
// 「최근」(WikiRecentView)과 같은 표 모양·상태 처리를 따르되 날짜 묶음은 없다. 목록 줄은 권한을 주지 않는다 —
// 제목을 눌러 열면 기존 노트 화면이 서버에서 다시 판정하고, 볼 수 없게 된 페이지는 서버가 목록에서 뺀다.

import { ExternalLink, FileText, Link as LinkIcon, MoreHorizontal, Star } from 'lucide-react'
import { useCallback, useMemo, useState } from 'react'
import { Link } from 'react-router-dom'

import { ActionMenuItems } from '@/components/ActionMenuItems'
import { Page, pageGutterClass } from '@/components/layout/Page'
import { LoadErrorState } from '@/components/LoadErrorState'
import type { MobileSheetAction } from '@/components/mobile/MobileActionSheet'
import { DropdownMenu, DropdownMenuContent, DropdownMenuTrigger } from '@/components/overlay/dropdown-menu'
import { copyShareLink } from '@/components/share/shareActions'
import { LoadMoreFooter } from '@/components/ui/load-more-footer'
import { WikiListEmptyState } from '@/components/wiki/WikiListEmptyState'
import { WikiStarButton } from '@/components/wiki/WikiStarButton'
import { useWikiStarred, useWikiStarredIdSet } from '@/hooks/queries/useWikiStars'
import { useListFocusRescue } from '@/hooks/useListFocusRescue'
import { wikiSpacePagePath } from '@/lib/appUrl'
import { preventHeldEnter } from '@/lib/busyControl'
import { ROW_ICON_BUTTON } from '@/lib/driveRecent'
import { formatRelativeTime } from '@/lib/formatters'
import { failedWithoutData } from '@/lib/queryFailure'
import { cn } from '@/lib/utils'
import type { WikiStarredItem } from '@/types/wiki'

import { wikiPathLine } from './wikiPathLine'
import { WIKI_NARROW_ONLY, WIKI_ROW_GRID, WIKI_WIDE_CELL, WIKI_WIDE_HEADER } from './wikiRowGrid'

/** 아직 받은 줄이 없을 때의 목록 — 매 렌더 같은 배열이라 memo 가 깨지지 않는다. */
const NO_ITEMS: WikiStarredItem[] = []

// WP-3666: 별을 빼면 행이 사라진다 — 초점은 이웃 행의 제목 링크로 옮긴다. 별로 옮기면 Enter 를 한 번 더 눌렀을 때 그 행까지 빠진다.
// 아래 두 함수는 useListFocusRescue 의 효과 의존성이라 모듈 수준에 둔다.
const rowTitle = (row: HTMLElement) => row.querySelector<HTMLElement>('a')

/** 갈 행이 없을 때의 자리(WP-3666) — 빈 안내의 단추, 빼기가 실패해 빈 안내가 사라진 것이면 돌아온 첫 행의 제목. */
function starredFallback(lost: HTMLElement): HTMLElement | null {
  // 실패 안내의 「다시 시도」는 안내(LoadErrorState)가 스스로 옮긴다.
  if (lost.matches('[data-load-error-retry]')) return null
  const emptyButton = document.querySelector<HTMLElement>('[data-testid="wiki-starred-empty"] button')
  if (emptyButton) return emptyButton
  return lost.closest('[data-testid="wiki-starred-empty"]') ? document.querySelector<HTMLElement>('[data-wiki-starred-row] a') : null
}

/** 노트 「즐겨찾기」 화면(/wiki/starred). */
export function WikiStarredView() {
  const query = useWikiStarred()
  // 별 상태의 단일 출처는 id 집합이다 — 별이 빠진 행은 바로 숨기고(빼기 낙관 갱신), 빼기가 실패해 집합이 되돌아오면 다시 보인다.
  // 집합을 아직 못 받았으면(null) 거르지 않고 서버 목록을 그대로 보인다.
  const starredIds = useWikiStarredIdSet()
  const items = useMemo(
    () => {
      const all = query.data?.pages.flatMap((p) => p.items) ?? NO_ITEMS
      return starredIds ? all.filter((it) => starredIds.has(it.pageId)) : all
    },
    [query.data, starredIds],
  )
  // 상대 시간의 기준 시각 — 데이터를 새로 받을 때만 갱신한다(렌더마다 바뀌어 문구가 떨리지 않게).
  // eslint-disable-next-line react-hooks/exhaustive-deps -- dataUpdatedAt 이 바뀔 때만 지금 시각을 다시 잡는 것이 의도다.
  const now = useMemo(() => new Date(), [query.dataUpdatedAt])
  // 본문 스크롤 요소 — 무한 스크롤 센티널의 root. 콜백 ref 라 마운트 뒤 다시 붙는다.
  const [scrollEl, setScrollEl] = useState<HTMLDivElement | null>(null)
  // WP-3666: 본문 전체를 지켜본다(빈 안내까지 담는다). 빈 곳을 눌러 떠난 초점은 잊는다 — 그 뒤 다시 받기로 행이 빠져도 끌어오지 않는다.
  const setRescueList = useListFocusRescue(items, starredFallback, '[data-wiki-starred-row]', rowTitle, true)
  const setBody = useCallback(
    (el: HTMLDivElement | null) => {
      setScrollEl(el)
      setRescueList(el)
    },
    [setRescueList],
  )

  let body
  // 실패 먼저 — 다시 시도하면 status 가 pending 으로 돌아가 안내·초점을 잃는다(WP-881·WP-1788, lib/queryFailure).
  if (failedWithoutData(query)) {
    body = <LoadErrorState title="즐겨찾기를 불러오지 못했습니다" queries={[query]} testId="wiki-starred-error" />
  } else if (query.isPending) {
    body = <div className="flex items-center justify-center py-16 text-sm text-muted-foreground">불러오는 중…</div>
  } else if (items.length === 0 && !query.hasNextPage) {
    // 다음 쪽이 남았으면 빈 상태가 아니다 — 받아 둔 행을 다 뺐거나 첫 쪽이 비어도 뒤에 줄이 있을 수 있어, 목록 + 더 보기를 그린다.
    body = (
      // WP-2459: 별을 누르는 곳을 알려 주는 설명을 더한다(드라이브 별표 빈 상태와 같은 구성).
      // WP-3097: 다음 행동 단추(새 페이지 만들기 / 노트로 가기)를 더한다.
      <WikiListEmptyState
        icon={Star}
        title="즐겨찾기 없음"
        description="페이지 제목 줄·최근 목록의 별이나 페이지 메뉴의 「즐겨찾기」를 누르면 여기에 모입니다."
        testId="wiki-starred-empty"
        className="gap-2 px-4 py-12"
      />
    )
  } else {
    body = (
      <div role="table" aria-label="즐겨찾기" data-testid="wiki-starred-list" className="@container">
        {/* 머리 줄 — 목록이 넓을 때만(좁으면 제목 칸 안 줄로 접는다). */}
        <div role="row" className={cn(WIKI_ROW_GRID, WIKI_WIDE_HEADER, 'border-b py-2 text-xs text-muted-foreground', pageGutterClass)}>
          <span role="columnheader">제목</span>
          <span role="columnheader">공간</span>
          <span role="columnheader">즐겨찾기한 때</span>
          <span role="columnheader" className="sr-only">
            즐겨찾기
          </span>
          <span role="columnheader" className="sr-only">
            메뉴
          </span>
        </div>
        <div role="rowgroup">
          {items.map((item) => (
            <StarredRow key={item.pageId} item={item} now={now} />
          ))}
        </div>
        <LoadMoreFooter query={query} root={scrollEl} data-testid="wiki-starred-more" />
      </div>
    )
  }

  return (
    <Page data-testid="wiki-starred-view">
      {/* WP-2459: 드라이브 별표와 같이 헤더에 무엇을 모으는 화면인지 meta 로 밝힌다(좁은 폭은 숨김). */}
      <Page.Header title="즐겨찾기" meta={<span className="hidden text-xs text-muted-foreground sm:inline">별표한 페이지</span>} />
      <Page.Body inset={false} scrollRef={setBody}>
        {body}
      </Page.Body>
    </Page>
  )
}

/** 목록 한 줄 — 제목(아이콘·제목 / 경로) · 공간 · 즐겨찾기한 때 · 별 · ⋯. 목록이 좁으면 세 줄(제목 / 경로 / 즐겨찾기한 때). */
function StarredRow({ item, now }: { item: WikiStarredItem; now: Date }) {
  const when = formatRelativeTime(item.starredAt, now)
  const title = item.title || '제목 없음'
  // 경로 줄 — 목록이 좁으면 「공간 › 상위」, 넓으면 상위만(공간은 오른쪽 「공간」 칸이 보여 준다, WP-2699).
  const { prefix, rest } = wikiPathLine(item)
  // ⋯ 메뉴 — 새 탭에서 열기(앱 안 경로) · 링크 복사(서버가 준 절대 주소 그대로). 「최근」과 같다.
  const actions: MobileSheetAction[] = [
    {
      key: 'open-tab',
      label: '새 탭에서 열기',
      icon: <ExternalLink />,
      onSelect: () => window.open(wikiSpacePagePath(item.spaceId, item.pageId), '_blank', 'noopener,noreferrer'),
    },
    {
      key: 'copy-link',
      label: '링크 복사',
      icon: <LinkIcon />,
      onSelect: () => void copyShareLink({ kind: 'page', url: item.url, title }),
    },
  ]
  return (
    <div
      role="row"
      data-testid={`wiki-starred-row-${item.pageId}`}
      // WP-3666: 초점 이어 주기의 행 표식.
      data-wiki-starred-row
      className={cn(WIKI_ROW_GRID, 'border-b py-2 text-sm hover:bg-accent/40', pageGutterClass)}
    >
      <div role="cell" className="flex min-w-0 items-center gap-3">
        <FileText aria-hidden className="h-5 w-5 shrink-0 text-muted-foreground" />
        <div className="min-w-0 flex-1">
          <Link
            to={wikiSpacePagePath(item.spaceId, item.pageId)}
            className="block max-w-full truncate font-medium hover:underline"
            title={title}
            // WP-3666: 별을 뺀 Enter 를 누르고 있으면 초점을 받은 옆 행이 열린다 — 반복 입력은 무시한다.
            onKeyDown={preventHeldEnter}
          >
            {title}
          </Link>
          <p data-testid={`wiki-starred-path-${item.pageId}`} title={prefix + rest} className={cn('truncate text-xs text-muted-foreground', !rest && WIKI_NARROW_ONLY)}>
            <span className={WIKI_NARROW_ONLY}>{prefix}</span>
            {rest}
          </p>
          {/* 좁은 목록 — 즐겨찾기한 때 칸이 없으니 셋째 줄로 접어 둔다. */}
          <p className={cn('truncate text-xs text-muted-foreground', WIKI_NARROW_ONLY)} data-testid={`wiki-starred-when-mobile-${item.pageId}`} title={when}>
            {when}
          </p>
        </div>
      </div>
      <span role="cell" title={item.spaceName} className={cn(WIKI_WIDE_CELL, 'min-w-0 truncate text-muted-foreground')}>
        {item.spaceName}
      </span>
      <span role="cell" data-testid={`wiki-starred-when-${item.pageId}`} className={cn(WIKI_WIDE_CELL, 'min-w-0 truncate text-muted-foreground')}>
        {when}
      </span>
      <div role="cell" className="flex justify-end">
        <WikiStarButton pageId={item.pageId} variant="row" className="size-8" />
      </div>
      <div role="cell" className="flex justify-end">
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <button type="button" aria-label={`${title} 메뉴`} data-testid={`wiki-starred-menu-${item.pageId}`} className={ROW_ICON_BUTTON}>
              <MoreHorizontal className="h-4 w-4" />
            </button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end" className="w-44 max-w-[calc(100vw-2rem)]">
            <ActionMenuItems actions={actions} itemTestId={(key) => `wiki-starred-action-${key}`} />
          </DropdownMenuContent>
        </DropdownMenu>
      </div>
    </div>
  )
}
