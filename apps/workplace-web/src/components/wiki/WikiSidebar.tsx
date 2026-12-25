import {
  closestCenter,
  DndContext,
  type DragEndEvent,
  type DragMoveEvent,
  type DragOverEvent,
  type DragStartEvent,
  KeyboardSensor,
  PointerSensor,
  useSensor,
  useSensors,
} from '@dnd-kit/core'
import {
  arrayMove,
  SortableContext,
  sortableKeyboardCoordinates,
  verticalListSortingStrategy,
} from '@dnd-kit/sortable'
import { BookOpen, ChevronDown, ClipboardPaste, Clock, FileCode, FilePlus, FileText, FileUp, MoreHorizontal, Plus, Star } from 'lucide-react'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { NavLink, useLocation, useNavigate, useParams } from 'react-router-dom'
import { toast } from 'sonner'

import { useCloseSidebarPeek } from '@/components/layout/sidebar/sidebarContext'
import { SidebarTitle } from '@/components/layout/sidebar/SidebarTitle'
import { sidebarLinkClass } from '@/components/layout/sidebar-link'
import { LoadErrorState } from '@/components/LoadErrorState'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/overlay/dropdown-menu'
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectLabel,
  SelectSeparator,
  SelectTrigger,
  SelectValue,
} from '@/components/overlay/select'
import { copyShareLink } from '@/components/share/shareActions'
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from '@/components/ui/tooltip'
import { useIsMobile } from '@/hooks/useIsMobile'
import { useLatestLayout } from '@/hooks/useLatest'
import { useWikiLastSpaceKey } from '@/hooks/useWikiLastVisitedKey'
import { isNotFoundOrForbiddenError } from '@/lib/api-error'
import { BUSY_ICON_CLASS, preventHeldEnter } from '@/lib/busyControl'
import { parseId } from '@/lib/historyParam'
import { failedWithoutData, useFailureKindWithoutData } from '@/lib/queryFailure'
import { wikiSpaceShareTarget } from '@/lib/shareTarget'
import { cn } from '@/lib/utils'
import { pickFocusAfterDelete } from '@/lib/wikiDeleteFocus'
import { readWikiLastVisited } from '@/lib/wikiLastVisited'
import { groupWikiSpaces, isProjectWikiSpace } from '@/lib/wikiSpaceGroups'
import { canDeleteWikiSpace, canRenameWikiSpace } from '@/lib/wikiSpaces'
import { childrenByParent, groupDateChildren, INITIAL_VISIBLE_CHILDREN, isTreeIndentCapped, SHOW_MORE_STEP, TREE_INDENT, visibleChildLimit } from '@/lib/wikiTree'

import { useDeletePage, useDeleteSpace, useMovePage } from '../../hooks/queries/useWikiMutations'
import { useWikiSpaces } from '../../hooks/queries/useWikiSpaces'
import { useWikiTree } from '../../hooks/queries/useWikiTree'
import type { WikiPageSummary } from '../../types/wiki'
import { isHtmlPage } from './html-document/wikiHtmlDocument'
import { WikiHtmlPasteDialog } from './html-document/WikiHtmlPasteDialog'
import { useCreateWikiPageAndOpen } from './useCreateWikiPageAndOpen'
import { useWikiCreateSpaceDialog } from './useWikiCreateSpaceDialog'
import { WikiDeletePageDialog } from './WikiDeletePageDialog'
import { WikiDeleteSpaceDialog } from './WikiDeleteSpaceDialog'
import { WIKI_DND_SCREEN_READER_INSTRUCTIONS, wikiDndAnnouncements } from './wikiDndAnnouncements'
import { dragMovePosition } from './wikiDragPosition'
import { dragPreviewDepth } from './wikiDragPreviewDepth'
import { WikiGroupRow } from './WikiGroupRow'
import { WikiHtmlFileInput } from './WikiHtmlFileInput'
import { WikiMoreRow } from './WikiMoreRow'
import { WikiMovePageDialog } from './WikiMovePageDialog'
import { WikiMoveShareDialog } from './WikiMoveShareDialog'
import { lastChildPosition } from './wikiMoveTargets'
import { WikiNoPages } from './WikiNoPages'
import { WikiNoSpaces } from './WikiNoSpaces'
import { WikiRenameSpaceDialog } from './WikiRenameSpaceDialog'
import { useWikiRoutes } from './WikiRoutesContext'
import { hasShareMoveImpact, shareMoveImpact, treeShareMarks } from './wikiShare'
import { WikiSharedPagesDialog } from './WikiSharedPagesDialog'
import { WikiSpaceMemberDialog } from './WikiSpaceMemberDialog'
import { canEditWikiSpace, isWikiSpaceUnavailable } from './wikiSpaceUnavailable'
import { WikiSpaceUnavailableState } from './WikiSpaceUnavailableState'
import { WikiTreeRow } from './WikiTreeRow'

// 다른 스페이스로 옮길 때 새 부모의 맨 아래를 뜻하는 position — 서버가 범위를 넘으면 맨 끝으로 맞춘다.
const MOVE_TO_END = 1_000_000

// KeyboardSensor 옵션 — 모듈 상수로 둬 useSensor 메모가 렌더마다 옵션 참조로 갈리지 않게 한다(DriveDnd KEYBOARD_OPTIONS 선례).
// 키보드 드래그 시작은 Space 만 — Enter 는 행에 초점이 있을 때 페이지 열기 몫이다(WP-1779). 놓기는 Space·Enter, 취소는 Esc.
const KEYBOARD_OPTIONS = {
  coordinateGetter: sortableKeyboardCoordinates,
  keyboardCodes: { start: ['Space'], cancel: ['Escape'], end: ['Space', 'Enter'] },
}

// Select 하단 "새 스페이스" 항목의 sentinel value — 실제 스페이스 id 와 충돌하지 않는 문자열.
// 선택되어도 Select 는 controlled(value={spaceId}) 라 표시 값이 바뀌지 않는다.
const CREATE_SENTINEL = '__create__'
// 프로젝트 노트 공간의 비활성 「이름 바꾸기」 이유(WP-2271) — 공간 이름은 프로젝트 이름을 따라간다.
const PROJECT_SPACE_RENAME_REASON = '프로젝트 이름을 따라갑니다 — 프로젝트 설정에서 바꾸세요'

// 평면화된 트리 항목 — DnD 정렬/투영의 단위.
interface FlatItem {
  id: number
  parentId: number | null
  // 논리 depth — 묶이지 않은 형제와 같다. getProjection·position 계산은 이것만 본다.
  depth: number
  // 화면 들여쓰기 depth(WP-2527) — 날짜 묶음 안 페이지는 논리 depth + 2(연·월 단계만큼), 아니면 depth 와 같다.
  displayDepth: number
  title: string
  hasChildren: boolean
  // #736: AI 생성 attribution 존재 여부 — 사이드바 배지 판단용.
  aiLastUsedAt: string | null
  // WP-1307: 「HTML 문서」 페이지인지 — 트리 행 HTML 표시.
  html: boolean
}

// 트리에 그리는 행(WP-2527) — 페이지 · 날짜 묶음(연/월) · 「N개 더 보기」. DnD 항목은 page 행만이다.
type TreeRow =
  | { kind: 'page'; item: FlatItem }
  | { kind: 'group'; key: string; label: string; count: number; open: boolean; displayDepth: number }
  | {
      kind: 'more'
      // 한도 상태 키 — 부모의 (나머지) 자식은 'p:<id>', 월 묶음은 그 묶음 key.
      key: string
      // 페이지 부모의 더 보기면 그 id, 월 묶음의 더 보기면 null.
      parentId: number | null
      displayDepth: number
      count: number
      limit: number
      // 이번에 새로 보일 첫 항목 id(포커스 이동용).
      nextId: number | null
    }

// 행의 화면 depth.
function rowDepth(row: TreeRow): number {
  return row.kind === 'page' ? row.item.displayDepth : row.displayDepth
}

// 묶음 펼침 명시 토글 — atActive 는 토글한 시점의 열린 페이지. 지금 열린 페이지와 다르면 무시한다(페이지를 옮기면 기본값으로 돌아가 열린 페이지가 숨지 않는다).
type GroupToggle = { open: boolean; atActive: number | null }

// 평면 목록 → depth-first 행 배열(rows) + DnD 용 페이지 항목(items). 형제는 position 순서 유지.
// collapsed 집합에 포함된 노드의 자손(묶음 포함)은 제외(렌더·DnD 모두 보이는 항목만 대상).
// parentId 가 목록에 없는(고아) 페이지는 루트로 취급한다.
// WP-2526: 최상위가 아닌 부모의 자식은 shownLimit(없으면 처음 10개)까지만 내고 뒤쪽은 「더 보기」 행으로 남긴다.
// 열린 페이지와 그 조상 사슬은 늘 보이게 한다.
// WP-2527: 날짜 제목 자식이 대부분인 부모는 연 → 월 묶음으로 보인다(논리 depth·parentId 는 그대로, 화면 depth 만 +2).
// groupedParents 는 자식이 묶여 보이는 부모 id — 같은 부모 안 재정렬(드롭)을 막는 데 쓴다.
function flattenTree(
  pages: WikiPageSummary[],
  collapsed: Set<number>,
  shownLimit: Map<string, number>,
  activePageId: number | null,
  groupToggle: Map<string, GroupToggle>,
): { items: FlatItem[]; rows: TreeRow[]; groupedParents: Set<number> } {
  const byParent = childrenByParent(pages)

  // 열린 페이지부터 위로 올라가는 사슬 — 각 부모 아래에서 사슬에 놓인 자식 id(그 자식까지는 반드시 보여야 한다).
  const chain = new Map<number | null, number>()
  const byId = new Map(pages.map((p) => [p.id, p]))
  const seen = new Set<number>()
  for (let cur = activePageId != null ? byId.get(activePageId) : undefined; cur && !seen.has(cur.id); ) {
    seen.add(cur.id)
    const key = cur.parentId != null && byId.has(cur.parentId) ? cur.parentId : null
    chain.set(key, cur.id)
    cur = key != null ? byId.get(key) : undefined
  }

  // 묶음 열림 — 명시 토글이 지금 열린 페이지에서 한 것일 때만 기본값을 덮는다.
  const isOpen = (key: string, def: boolean) => {
    const t = groupToggle.get(key)
    return t && t.atActive === activePageId ? t.open : def
  }

  const items: FlatItem[] = []
  const rows: TreeRow[] = []
  const groupedParents = new Set<number>()
  const walk = (parentId: number | null, depth: number, dd: number) => {
    const siblings = byParent.get(parentId) ?? []
    const grouped = parentId != null ? groupDateChildren(parentId, siblings) : null
    const chainId = chain.get(parentId)

    const pushPage = (c: WikiPageSummary, pageDd: number) => {
      const item: FlatItem = {
        id: c.id,
        parentId,
        depth,
        displayDepth: pageDd,
        title: c.title,
        hasChildren: (byParent.get(c.id) ?? []).length > 0,
        aiLastUsedAt: c.aiLastUsedAt,
        html: isHtmlPage(c),
      }
      items.push(item)
      rows.push({ kind: 'page', item })
      // 접힌 노드의 자손은 평면화에서 제외(렌더·DnD 모두 보이는 항목만 대상).
      if (!collapsed.has(c.id)) walk(c.id, depth + 1, pageDd + 1)
    }
    // 한 목록을 한도(shownLimit/열린 페이지 필요 개수)까지 내고, 잘린 뒤쪽은 「더 보기」 행으로 남긴다.
    const pushLimited = (list: WikiPageSummary[], key: string, pageDd: number, moreParent: number | null) => {
      const required = chainId != null ? list.findIndex((c) => c.id === chainId) + 1 : 0
      const { limit, hiddenCount, moreCount } = visibleChildLimit(list.length, shownLimit.get(key), required)
      for (const c of list.slice(0, limit)) pushPage(c, pageDd)
      if (hiddenCount > 0) {
        rows.push({ kind: 'more', key, parentId: moreParent, displayDepth: pageDd, count: moreCount, limit, nextId: list[limit]?.id ?? null })
      }
    }

    if (!grouped) {
      if (parentId == null) for (const c of siblings) pushPage(c, dd)
      else pushLimited(siblings, `p:${parentId}`, dd, parentId)
      return
    }

    groupedParents.add(parentId as number)
    // 날짜가 아닌 자식은 묶음 위에 원래 순서로(한도 적용).
    pushLimited(grouped.rest, `p:${parentId}`, dd, parentId)
    grouped.years.forEach((y, yi) => {
      const yearHasActive = chainId != null && y.months.some((m) => m.pages.some((p) => p.id === chainId))
      const yearOpen = isOpen(y.key, yi === 0 || yearHasActive)
      rows.push({ kind: 'group', key: y.key, label: `${y.year}년`, count: y.count, open: yearOpen, displayDepth: dd })
      if (!yearOpen) return
      y.months.forEach((m, mi) => {
        const monthHasActive = chainId != null && m.pages.some((p) => p.id === chainId)
        const monthOpen = isOpen(m.key, (yi === 0 && mi === 0) || monthHasActive)
        rows.push({ kind: 'group', key: m.key, label: `${m.month}월`, count: m.pages.length, open: monthOpen, displayDepth: dd + 1 })
        if (monthOpen) pushLimited(m.pages, m.key, dd + 2, null)
      })
    })
  }
  walk(null, 0, 0)
  return { items, rows, groupedParents }
}

/** 트리 안내(스크린리더·놓일 부모 표시)에 쓰는 페이지 제목 — 비어 있거나 트리에 없으면 「제목 없음」. */
function titleInTree(items: FlatItem[], id: number): string {
  return items.find((i) => i.id === id)?.title || '제목 없음'
}

// #760 드래그 중인 노드의 후손을 평면 배열에서 제거한다(dnd-kit SortableTree 예제의 removeChildrenOf).
// 후손이 남아 있으면 getProjection 이 후손을 parentId 로 돌려줘 서버가 400 으로 거부할 이동이 나간다.
// 평면 배열은 depth-first 라 activeId 뒤에서 depth 가 더 깊은 연속 구간이 곧 그 노드의 후손 전체다.
function removeDescendantsOf(items: FlatItem[], activeId: number): FlatItem[] {
  const activeIdx = items.findIndex((i) => i.id === activeId)
  if (activeIdx < 0) return items
  const activeDepth = items[activeIdx].depth
  const result = items.slice(0, activeIdx + 1)
  let i = activeIdx + 1
  while (i < items.length && items[i].depth > activeDepth) i++
  return result.concat(items.slice(i))
}

// 드래그 중 투영 결과 — active 항목이 드롭될 위치의 depth 와 새 부모 id.
// dnd-kit "SortableTree" 예제의 getProjection 을 미러링한다.
// 핵심: prev/next 는 "이동 후" 배열(newItems)에서 읽어야 depth 클램핑이 정확하다.
function getProjection(
  items: FlatItem[],
  activeId: number,
  overId: number,
  offsetLeft: number,
  indentWidth: number,
): { depth: number; parentId: number | null } | null {
  const overIdx = items.findIndex((i) => i.id === overId)
  const activeIdx = items.findIndex((i) => i.id === activeId)
  // 배열에 없는 id 방어(#760 에서 함께 정리) — flatItems 는 useWikiTree 결과에서 파생되므로
  // 드래그 도중 백그라운드 refetch 가 도착하면 overId 가 배열에서 사라질 수 있다. 그대로 두면
  // items[-2] → undefined 로 depth 0 이 되어 "루트로 이동" 이 조용히 나간다(#760 이전부터 있던 갭).
  if (overIdx < 0 || activeIdx < 0) return null
  const activeItem = items[activeIdx]
  // active 를 over 위치로 옮긴 가상 배열 — 이웃(prev/next)을 여기서 읽는다.
  const newItems = arrayMove(items, activeIdx, overIdx)
  const previousItem = newItems[overIdx - 1]
  const nextItem = newItems[overIdx + 1]

  // 가로 이동량 → depth 변화. active 의 원래 depth 기준으로 가감.
  const dragDepth = Math.round(offsetLeft / indentWidth)
  const projectedDepth = activeItem.depth + dragDepth
  // 위 항목보다 한 단계 더 깊게(자식)까지, 아래 항목 depth 이상으로 클램프.
  const maxDepth = previousItem ? previousItem.depth + 1 : 0
  const minDepth = nextItem ? nextItem.depth : 0
  let depth = projectedDepth
  if (depth >= maxDepth) depth = maxDepth
  else if (depth < minDepth) depth = minDepth

  // 투영된 depth 에서의 부모 id 도출.
  let parentId: number | null
  if (depth === 0 || !previousItem) {
    parentId = null
  } else if (depth === previousItem.depth) {
    // 같은 depth → 위 항목과 형제(같은 부모).
    parentId = previousItem.parentId
  } else if (depth > previousItem.depth) {
    // 더 깊음 → 위 항목의 자식.
    parentId = previousItem.id
  } else {
    // 더 얕음 → 위로 거슬러 올라가 같은 depth 인 항목의 부모를 채택.
    parentId =
      newItems
        .slice(0, overIdx)
        .reverse()
        .find((i) => i.depth === depth)?.parentId ?? null
  }
  return { depth, parentId }
}


/** 위키 2차 사이드바 — 스페이스 선택 + 페이지 트리(드래그앤드롭 재정렬/재부모). */
/** 공간 선택 상자 자리표시 — 고른 공간이 없거나 이름을 아직 모를 때(목록 받는 중·없는 id). */
const SPACE_PLACEHOLDER = '노트 스페이스 선택'

/** 주소에 공간이 없는 노트 화면 경로(「최근」·「즐겨찾기」) — 사이드바가 마지막 공간을 이어 보인다. */
const WIKI_SPACELESS_ROUTES = ['/wiki/recent', '/wiki/starred']

/**
 * 「페이지」 머리 줄의 아이콘 단추(새 페이지 ＋·새로 만들 종류 ▾) 공통 클래스(WP-2845).
 * 히트 영역 32px, 음수 세로 여백(-my-1)으로 머리 줄 높이(py-2 + 24)는 그대로 둔다. 터치는 44px 이라 여백을 없앤다.
 */
const PAGES_HEAD_ICON_BUTTON =
  '-my-1 flex size-8 items-center justify-center rounded text-muted-foreground hover:bg-accent pointer-coarse:my-0 pointer-coarse:size-11'

/**
 * 노트 사이드바. props 가 없으면 노트 앱처럼 주소(useParams)에서 공간·페이지를 읽는다.
 * 프로젝트 「노트」 탭(WP-1481)은 공간·열린 페이지를 props 로 지정하고 `embedded` 로 띄운다 —
 * embedded 면 앱 제목·공간 선택 상자·공간 만들기·공간 삭제를 그리지 않는다(공간은 프로젝트가 정한다).
 */
export function WikiSidebar({
  spaceId: spaceIdProp,
  activePageId: activePageIdProp,
  embedded = false,
}: { spaceId?: number; activePageId?: number | null; embedded?: boolean } = {}) {
  const navigate = useNavigate()
  const routes = useWikiRoutes()
  const { spaceId: spaceIdParam, pageId: pageIdParam } = useParams()
  // 숫자가 아닌 주소 번호는 없는 것으로 본다(WP-612) — NaN 으로 트리·삭제 API 를 부르지 않게.
  // props 가 주어지면(탭 모드) 주소 값보다 우선한다.
  const spaceIdFromRoute = spaceIdProp ?? parseId(spaceIdParam ?? null)
  const activePageId = activePageIdProp !== undefined ? activePageIdProp : parseId(pageIdParam ?? null)

  const spacesQuery = useWikiSpaces()
  const spaces = spacesQuery.data
  // 「최근」 목록(/wiki/recent, WP-1764)은 주소에 공간이 없다 — 사이드바가 비지 않게 마지막으로 고른 공간을 이어서 보여 준다.
  // 지금도 접근 가능한 공간일 때만 쓴다(없어진 공간이면 빈 트리 대신 선택 안 됨으로 둔다).
  // 「즐겨찾기」(/wiki/starred, WP-1765)도 주소에 공간이 없어 같은 방식으로 이어 보인다.
  // 끝 슬래시는 useMatch 처럼 무시한다(「/wiki/recent/」도 같은 화면).
  const { pathname } = useLocation()
  const onSpacelessRoute = WIKI_SPACELESS_ROUTES.includes(pathname.replace(/\/+$/, ''))
  const lastSpaceKey = useWikiLastSpaceKey()
  const rememberedSpaceId = onSpacelessRoute && !embedded && lastSpaceKey ? readWikiLastVisited(lastSpaceKey) : null
  const spaceId =
    spaceIdFromRoute ?? (rememberedSpaceId != null && spaces?.some((s) => s.id === rememberedSpaceId) ? rememberedSpaceId : null)
  // 트리 조회 결과 전체를 쥔다 — data 만 쓰면 첫 조회 실패(500·연결 끊김)가 빈 트리로 읽혀 「페이지가 없다」처럼 보인다(WP-3079).
  const treeQuery = useWikiTree(spaceId)
  const pages = treeQuery.data
  const {
    create: createPage,
    createFromHtml,
    createHtmlDocument,
    createHtmlDocumentFromFile,
    isPending: createPending,
  } = useCreateWikiPageAndOpen(spaceId)
  // 「새 노트 ▾」의 HTML 문서(WP-1307) — 파일 올리기는 블록 변환(htmlInputRef)과 다른 숨은 input, 소스 붙여 넣기는 대화상자.
  const htmlDocInputRef = useRef<HTMLInputElement>(null)
  const [htmlPasteOpen, setHtmlPasteOpen] = useState(false)
  // HTML 파일로 새 노트(WP-1241) — 숨은 파일 input 하나를 루트(스페이스 ⋯)·하위(행 메뉴)가 함께 쓴다. 고른 파일을 넣을 부모는 연 쪽이 남긴다.
  const htmlInputRef = useRef<HTMLInputElement>(null)
  const htmlParentRef = useRef<number | null>(null)
  const pickHtmlFile = (parentId: number | null) => {
    htmlParentRef.current = parentId
    htmlInputRef.current?.click()
  }
  const deletePage = useDeletePage(spaceId ?? 0)
  const movePage = useMovePage(spaceId ?? 0)
  // 멤버 관리 다이얼로그 열림 상태 — TEAM 스페이스에서만 노출.
  const [membersOpen, setMembersOpen] = useState(false)
  // 스페이스 삭제 확인 열림 상태(WP-580).
  const [spaceDeleteOpen, setSpaceDeleteOpen] = useState(false)
  // 스페이스 이름 바꾸기 창 열림 상태(WP-2271).
  const [spaceRenameOpen, setSpaceRenameOpen] = useState(false)
  // 공유 중인 페이지 목록 열림 상태(WP-579).
  const [sharedOpen, setSharedOpen] = useState(false)
  // 지운 뒤 /wiki 로 보내 남은 첫 스페이스(또는 빈 상태)를 연다.
  const deleteSpace = useDeleteSpace({
    onDeleted: () => {
      setSpaceDeleteOpen(false)
      toast.success('스페이스를 삭제했습니다')
      navigate('/wiki', { replace: true })
    },
  })
  // 스페이스 Select 트리거 — 새 스페이스 다이얼로그를 닫을 때 포커스를 돌려줄 곳(WP-2602).
  const spaceTriggerRef = useRef<HTMLButtonElement>(null)
  // 스페이스 생성 다이얼로그(선택 상자 "＋ 새 스페이스"·공간 0개 빈 상태의 [공간 만들기]가 함께 연다).
  const { openCreateSpace, dialog: createSpaceDialog } = useWikiCreateSpaceDialog(spaceTriggerRef)
  const isMobile = useIsMobile()
  // 접힌 노드 id 집합 — 영속화하지 않음(새로고침 시 전부 펼침).
  const [collapsed, setCollapsed] = useState<Set<number>>(new Set())
  // 삭제 확인 대상 pageId(없으면 닫힘).
  const [deleteTarget, setDeleteTarget] = useState<number | null>(null)
  // 「이동…」 위치 고르기 대상 pageId(없으면 닫힘, WP-839).
  const [moveTarget, setMoveTarget] = useState<number | null>(null)

  // 「더 보기」로 늘린 보일 항목 수 — 키는 부모의 (나머지) 자식 'p:<id>' 또는 월 묶음 key. 영속화하지 않는다(WP-2526). 없으면 처음 10개.
  const [shownLimit, setShownLimit] = useState<Map<string, number>>(new Map())
  // 날짜 묶음(연·월) 펼침 명시 토글(WP-2527) — 기본값(최신 연·월 + 열린 페이지가 든 연·월)을 덮는다. 열린 페이지가 바뀌면 무시된다.
  const [groupToggle, setGroupToggle] = useState<Map<string, GroupToggle>>(new Map())
  // 「더 보기」를 누른 직후 포커스를 옮길 목표(더 보기 key 와 새로 보일 첫 항목) — 다시 그린 뒤 effect 가 소비한다.
  const treeNavRef = useRef<HTMLElement>(null)
  const pendingMoreFocus = useRef<{ key: string; firstNewId: number | null } | null>(null)
  // 마지막 페이지를 지워 트리가 비었을 때 포커스를 받을 「새 페이지」 단추(WP-3156 리뷰).
  const newPageButtonRef = useRef<HTMLButtonElement>(null)

  // 스페이스 Select 에서 「＋ 새 스페이스」를 골라 다이얼로그를 여는 중인지(WP-2602).
  // Select 는 닫힐 때 트리거로 포커스를 되돌리는데(onCloseAutoFocus), 그 시점이 다이얼로그의 열림 자동 포커스 뒤에 와
  // 입력에 간 포커스를 덮어쓴다 → Tab 이 모달 뒤 화면으로 나간다. 타이머로 순서를 맞추는 대신(B안: 취약)·다이얼로그 쪽에서
  // 다시 포커스를 주는 대신(C안: Select 복귀가 더 늦으면 여전히 덮임) Select 의 복귀 자체를 이때만 막는다(A안) — 순서에 의존하지 않는다.
  // 다이얼로그를 닫을 때의 복귀는 Radix 기본에 맡길 수 없다 — 이 다이얼로그엔 DialogTrigger 가 없어 기본 복귀가 body 로 떨어진다.
  // 그래서 returnFocusRef(spaceTriggerRef)로 직접 복귀시킨다: 선택 상자가 있으면 그 트리거, 공간 0개 모바일 빈 상태면 [공간 만들기] 단추(둘은 동시에 그려지지 않는다).
  const openingCreateSpaceRef = useRef(false)
  // 행 목록(페이지·묶음·더 보기)과 DnD 용 페이지 항목. 숨겨진 형제는 늘 뒤쪽 접미라 position 계산은 그대로다.
  const flat = useMemo(
    () => flattenTree(pages ?? [], collapsed, shownLimit, activePageId, groupToggle),
    [pages, collapsed, shownLimit, activePageId, groupToggle],
  )
  const flatItems = flat.items
  // 그 더 보기 행의 한도를 한 번에 SHOW_MORE_STEP 만큼 올린다(현재 보이는 limit 기준).
  const showMore = (key: string) => {
    const info = flat.rows.find((r) => r.kind === 'more' && r.key === key)
    const more = info?.kind === 'more' ? info : null
    const base = more?.limit ?? INITIAL_VISIBLE_CHILDREN
    // 눌린 단추는 다시 그릴 때 사라지거나 다른 자리로 옮겨 포커스가 body 로 떨어진다 — 새로 보일 첫 항목을 기억해 두었다가 아래 effect 가 포커스를 옮긴다.
    pendingMoreFocus.current = { key, firstNewId: more?.nextId ?? null }
    setShownLimit((prev) => new Map(prev).set(key, base + SHOW_MORE_STEP))
  }
  // 날짜 묶음 접기/펴기 — 지금 상태의 반대를 지금 열린 페이지와 함께 기억한다.
  const toggleGroup = (key: string, open: boolean) =>
    setGroupToggle((prev) => new Map(prev).set(key, { open: !open, atActive: activePageId }))
  // 「더 보기」를 누른 뒤 포커스 — 남은 「더 보기」가 있으면 그 단추, 없으면 새로 보인 첫 항목 행의 열기 단추(WP-2526 리뷰 후속).
  // 키보드·스크린리더 사용자가 누른 자리에서 길을 잃지 않게 한다.
  useEffect(() => {
    const pending = pendingMoreFocus.current
    if (!pending) return
    pendingMoreFocus.current = null
    // 이 사이드바의 트리 영역 안에서만 찾는다 — 사이드바가 둘 그려져도 다른 쪽으로 새지 않고, 터치 행 ⋯ 메뉴와도 섞이지 않는다.
    const nav = treeNavRef.current
    const target =
      nav?.querySelector<HTMLElement>(`[data-more-key="${pending.key}"]`) ??
      (pending.firstNewId != null
        ? nav?.querySelector<HTMLElement>(`[data-open-page="${pending.firstNewId}"]`)
        : null)
    // preventScroll — 포커스만 옮기고 스크롤은 건드리지 않는다. 버튼을 눌러도 포커스가 안 가는 Safari·iOS 에서 남은 「더 보기」로 focus() 하면
    // 트리가 그 단추까지 내려가 방금 펼친 행을 건너뛰기 때문이다(WP-2526 리뷰 후속).
    target?.focus({ preventScroll: true })
  }, [shownLimit])
  // 트리 영역 안의 행 열기 단추로 포커스를 옮긴다(WP-3156). 스크롤은 건드리지 않는다.
  // id 가 null(남은 행 없음)이면 트리 영역이 이름 없는 role=none 이라(WP-1774) 화면 읽기가 읽을 이름이 있는 「새 페이지」 단추로,
  // 대상 행이 접힘·「더 보기」로 DOM 에 없으면 트리 영역 자체로 보낸다.
  const focusTreeRow = (id: number | null) => {
    const nav = treeNavRef.current
    const target =
      id == null
        ? newPageButtonRef.current
        : nav?.querySelector<HTMLElement>(`[data-open-page="${id}"]`)
    ;(target ?? nav)?.focus({ preventScroll: true })
  }
  // 포커스가 떨어졌는지(body·없음) 또는 트리 영역 안인지 — 늦게 온 삭제 결과가 사용자가 옮겨 간 포커스(에디터·다른 스페이스)를 빼앗지 않게 한다(WP-3156 리뷰).
  const focusIsLost = () => {
    const active = document.activeElement
    return active == null || active === document.body || (treeNavRef.current?.contains(active) ?? false)
  }
  // 확인창을 연 행 — 취소로 닫히면 그 행의 ⋯ 단추로 포커스를 직접 돌려주고, 확정하면 비워 삭제 결과가 포커스를 정하게 한다(WP-3156).
  // Radix 기본 복귀는 메뉴 닫힘 복귀 타이머와 확인창 열기 타이머의 순서에 따라 ⋯ 단추 또는 body 로 갈려 확정적이지 않다.
  const deleteDialogRowId = useRef<number | null>(null)
  const requestDeletePage = useCallback((id: number) => {
    deleteDialogRowId.current = id
    setDeleteTarget(id)
  }, [])
  // 삭제 확정 뒤 포커스 목표(WP-3156) — 확인창 닫힘과 삭제 결과 중 늦게 온 쪽이 옮긴다.
  // 결과가 닫힘 애니메이션보다 먼저 오면 포커스가 아직 닫히는 확인창 안에 있어 옮겨도 확인창이 사라지며 body 로 떨어진다(라이브 검증에서 확인).
  // target: undefined = 결과 전, null = 남은 행 없음(「새 페이지」 단추), 숫자 = 옮길 행.
  const deleteFocus = useRef<{ closed: boolean; target?: number | null } | null>(null)
  // 삭제 결과가 왔을 때 — 확인창이 이미 닫혔으면 바로 옮기고(사용자가 다른 곳으로 옮겼으면 그대로), 아니면 닫힐 때 옮기게 남겨 둔다.
  const settleDeleteFocus = (target: number | null) => {
    const pending = deleteFocus.current
    if (!pending) return
    if (!pending.closed) {
      pending.target = target
      return
    }
    deleteFocus.current = null
    if (focusIsLost()) focusTreeRow(target)
  }
  // 확인창이 닫힌 뒤 자동 포커스 — 기본 복귀는 늘 막는다. 취소였으면(연 행이 남아 있으면) 그 행의 ⋯ 단추(없으면 그 행·트리 영역)로,
  // 확정이었으면 결과가 이미 왔을 때 그 목표로 옮기고, 아직이면 결과가 옮기게 닫혔다고 표시한다.
  const handleDeleteDialogCloseAutoFocus = (e: Event) => {
    e.preventDefault()
    const rowId = deleteDialogRowId.current
    deleteDialogRowId.current = null
    if (rowId == null) {
      const pending = deleteFocus.current
      if (!pending) return
      pending.closed = true
      if (pending.target === undefined) return
      deleteFocus.current = null
      focusTreeRow(pending.target)
      return
    }
    const menu = treeNavRef.current?.querySelector<HTMLElement>(`[data-row-menu="${rowId}"]`)
    if (menu) menu.focus({ preventScroll: true })
    else focusTreeRow(rowId)
  }

  // 링크 공유 표시(WP-579) — 자기 공유·상위 공유 포함.
  const shareMarks = useMemo(() => treeShareMarks(pages ?? []), [pages])
  // 하위 포함 공유 안팎으로 옮기기 전 확인(WP-579) — 확정하면 move 를 보낸다.
  const [moveConfirm, setMoveConfirm] = useState<{
    move: { pageId: number; parentId: number | null; position: number }
    impact: ReturnType<typeof shareMoveImpact>
    title: string
  } | null>(null)

  // DnD 상태 — 드래그 중 active/over id 와 가로 오프셋(투영용).
  const [activeId, setActiveId] = useState<number | null>(null)
  const [overId, setOverId] = useState<number | null>(null)
  const [offsetLeft, setOffsetLeft] = useState(0)

  // #760 렌더·SortableContext·투영이 모두 쓰는 단일 배열 — 드래그 중에는 active 의 후손을 뺀다.
  // 셋 중 하나라도 다른 배열을 보면 parentId 와 position 이 서로 다른 기준으로 계산돼 어긋난다.
  const dndItems = useMemo(
    () => (activeId != null ? removeDescendantsOf(flatItems, activeId) : flatItems),
    [flatItems, activeId],
  )

  // SortableContext items — id 배열을 dndItems 가 바뀔 때만 새로 만든다(WP-2882). 렌더마다 새 배열이면 dnd-kit 이 매번 항목 변경으로 본다.
  const dndItemIds = useMemo(() => dndItems.map((i) => i.id), [dndItems])

  // 그릴 행 — 드래그 중에는 active 의 후손 행(화면 depth 가 더 깊은 연속 구간, 묶음 행 포함)과 「더 보기」·연/월 묶음 행을 뺀다.
  // dndItems(후손 제외)와 같은 집합의 페이지 행을 그리므로 SortableContext 항목과 어긋나지 않는다.
  const visibleRows = useMemo(() => {
    if (activeId == null) return flat.rows
    const activeIdx = flat.rows.findIndex((r) => r.kind === 'page' && r.item.id === activeId)
    if (activeIdx < 0) return flat.rows.filter((r) => r.kind === 'page')
    const activeDepth = rowDepth(flat.rows[activeIdx])
    let end = activeIdx + 1
    while (end < flat.rows.length && rowDepth(flat.rows[end]) > activeDepth) end++
    // 연·월 묶음 행은 sortable 이 아니라 translate 된 형제와 겹치거나 틈이 생기므로 함께 숨긴다(페이지 행은 displayDepth 그대로).
    return flat.rows.filter((r, i) => r.kind === 'page' && !(i > activeIdx && i < end))
  }, [flat.rows, activeId])

  // 드래그 중 active 행에 적용할 투영(depth/parentId). 정지 시 null.
  const projected = useMemo(() => {
    if (activeId != null && overId != null) {
      return getProjection(dndItems, activeId, overId, offsetLeft, TREE_INDENT)
    }
    return null
  }, [dndItems, activeId, overId, offsetLeft])

  // 스크린리더 안내(WP-838) — 제목·놓을 자리·들어갈 부모를 한국어로. 자리는 드롭과 같은 투영(현재 가로 오프셋)으로 구한다.
  const accessibility = useMemo(() => {
    const titleOf = (id: number) => titleInTree(flatItems, id)
    return {
      announcements: wikiDndAnnouncements(
        (id) => titleOf(Number(id)),
        (activeId, overId) => {
          const projection = getProjection(dndItems, Number(activeId), Number(overId), offsetLeft, TREE_INDENT)
          if (!projection) return null
          // 날짜 묶음 부모 안에서 같은 부모로 놓으면 드롭 처리(handleDragEnd)가 요청을 보내지 않는다 — 안내도 제자리라고 읽는다(WP-2527).
          const current = dndItems.find((i) => i.id === Number(activeId))
          const keepsOrder =
            current != null && current.parentId != null && projection.parentId === current.parentId && flat.groupedParents.has(current.parentId)
          return {
            overTitle: titleOf(Number(overId)),
            parentTitle: projection.parentId != null ? titleOf(projection.parentId) : null,
            keepsOrder,
          }
        },
      ),
      screenReaderInstructions: WIKI_DND_SCREEN_READER_INSTRUCTIONS,
    }
  }, [flatItems, dndItems, offsetLeft, flat.groupedParents])

  // PointerSensor distance:5 — 짧은 클릭(제목 이동)과 드래그를 구분.
  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 5 } }),
    useSensor(KeyboardSensor, KEYBOARD_OPTIONS),
  )

  // 현재 선택된 스페이스 — 멤버 버튼/다이얼로그 노출은 TEAM 스페이스에 한정.
  const selectedSpace = useMemo(
    () => (spaces ?? []).find((s) => s.id === spaceId) ?? null,
    [spaces, spaceId],
  )
  const isTeamSpace = selectedSpace?.type === 'TEAM'
  // 이 공간에 페이지를 만들고·지우고·옮길 수 있는지(WP-602) — VIEWER 에게 쓰기 버튼을 보여 주면 눌러도 403 이다.
  const canEdit = canEditWikiSpace(spaces, spaceId)
  // 스페이스 삭제는 TEAM + OWNER 만 — 개인 스페이스는 다음 접속 때 자동으로 다시 생기므로 대상이 아니다(WP-580).
  const canDeleteSpace = canDeleteWikiSpace(selectedSpace)
  // 이름 바꾸기(WP-2271) — 삭제와 같은 TEAM + OWNER. 프로젝트 노트 공간의 OWNER 에게는 왜 못 바꾸는지 알리는 비활성 항목을 보인다
  // (편집자·보기 멤버는 원래도 못 바꾸므로 프로젝트 공간이어도 항목 자체가 없다).
  const canRenameSpace = canRenameWikiSpace(selectedSpace)
  const showRenameDisabled = isProjectWikiSpace(selectedSpace) && selectedSpace?.role === 'OWNER'
  // 선택 상자 묶음(WP-1480) — 개인 / 팀 / 프로젝트.
  const spaceGroups = useMemo(() => groupWikiSpaces(spaces ?? []), [spaces])
  // 모바일 빈 공간(페이지 0개) — 트리 대신 생성 진입점 빈 상태(WP-179). 데스크톱은 본문(WikiPageView)이 빈 상태를 그린다.
  const showNoPages = isMobile && pages?.length === 0
  // 볼 수 없거나 없는 공간 주소(WP-559) — 만들어도 404 라 ＋ 를 숨기고, 모바일은 목록이 화면 전체라 여기서 안내한다(데스크톱은 본문이 그린다).
  const spaceUnavailable = isWikiSpaceUnavailable(spacesQuery, spaceId)
  const showSpaceUnavailable = isMobile && spaceUnavailable
  // 페이지 트리 첫 조회 실패(WP-3079) — 데이터 없이 실패했을 때만 트리 자리에 실패 안내 + 다시 시도(공간 목록 WP-865 와 같은 기준).
  // 없거나 볼 수 없는 공간(공간 없음 판정, 또는 트리 404·403 — 공간 목록이 다시 불리는 동안에도 마지막 실패 종류로)은 안내하지 않는다.
  const treeGone = useFailureKindWithoutData(treeQuery, spaceId, isNotFoundOrForbiddenError) === true
  // 트리는 404·403 인데 공간 목록에는 아직 남은 공간(권한을 막 잃음 등 — WP-3079 리뷰 후속) — 목록이 그 실패보다 낡았으면 한 번 다시 불러
  // 공간 없음 판정이 돌게 하고, 다시 불러도(성공이든 실패든) 목록에 남으면 빈 트리로 두지 않고 실패 안내 + 다시 시도를 보인다.
  // 목록 응답(성공·실패) 시각이 트리 실패 시각보다 늦으면 다시 부르지 않는다 — 목록 조회가 실패해도 되풀이되지 않는다.
  // 같은 밀리초면 순서를 알 수 없어 한 번 다시 부른다(다시 부른 응답은 늦으므로 한 번에 그친다).
  const spacesCheckedAt = Math.max(spacesQuery.dataUpdatedAt, spacesQuery.errorUpdatedAt)
  const spacesOlderThanTreeGone = treeGone && !spaceUnavailable && spacesCheckedAt <= treeQuery.errorUpdatedAt
  const refetchSpaces = spacesQuery.refetch
  const spacesFetching = spacesQuery.isFetching
  useEffect(() => {
    if (spacesOlderThanTreeGone && !spacesFetching) void refetchSpaces()
  }, [spacesOlderThanTreeGone, spacesFetching, refetchSpaces])
  // 한 번 보인 안내는 다시 시도가 또 403·404 로 끝나 목록을 다시 부르는 동안에도 그대로 둔다 — 안내(와 누른 다시 시도 단추)가 빠졌다
  // 다시 그려지면 초점이 body 로 떨어진다(WP-881). 공간 없음 판정이 서거나 트리가 회복되면 그때 사라진다(/code-review).
  const [treeErrorShownFor, setTreeErrorShownFor] = useState<number | null>(null)
  const treeFailedHere = failedWithoutData(treeQuery) && !spaceUnavailable
  const treeError =
    treeFailedHere && (!treeGone || (!spacesOlderThanTreeGone && !spacesFetching) || treeErrorShownFor === spaceId)
  // 렌더 중 보정(useFailureKindWithoutData 와 같은 방식) — 같은 값이면 다시 쓰지 않아 렌더가 되풀이되지 않는다.
  if (treeError && treeErrorShownFor !== spaceId) setTreeErrorShownFor(spaceId)
  // 트리가 회복되면 표시를 지운다 — 같은 공간이 나중에 다시 실패하면 그때도 목록을 먼저 확인하게(/simplify).
  else if (treeQuery.isSuccess && treeErrorShownFor !== null) setTreeErrorShownFor(null)

  // 공간이 정해지지 않았으면(null) 열 곳이 없다 — 예전엔 /wiki/spaces/null/... 로 가던 죽은 경로.
  // 보고 있는 페이지를 다시 골라도(주소가 그대로) 잠깐 연 메뉴가 닫히게 고른 순간 닫는다(WP-3398). 행의 Enter 도 여기로 온다.
  const closeSidebarPeek = useCloseSidebarPeek()
  const openPage = (id: number) => {
    closeSidebarPeek()
    if (spaceId != null) navigate(routes.pagePath(spaceId, id))
  }


  const toggleCollapse = (id: number) =>
    setCollapsed((prev) => {
      const next = new Set(prev)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })

  // 부모를 펼친다 — 하위에 새로 만든 페이지(빈 페이지·HTML 파일)가 트리에 바로 보이게.
  const expandParent = (parentId: number) =>
    setCollapsed((prev) => {
      const next = new Set(prev)
      next.delete(parentId)
      return next
    })

  // 하위 페이지 생성 — 부모를 자동 펼친 뒤 생성 페이지로 이동.
  const addSubPage = async (parentId: number) => {
    if (spaceId == null) return
    expandParent(parentId)
    await createPage(parentId)
  }

  // 행에 넘기는 콜백을 안정 참조로(WP-2882) — 렌더마다 새 함수면 행 본문 memo 가 매번 깨져 접기·펼치기에 300행이 다시 그려진다.
  // latest ref 로 늘 최신 함수를 부르므로(spaceId 가 바뀐 뒤에도 옛 공간으로 가지 않는다) 참조는 한 번만 만든다.
  // ref 는 useLatestLayout 으로 그리기 전에 고친다 — 공용 useLatest(passive effect)는 다시 그린 직후 클릭이 옛 함수를 부를 틈이 있다.
  const latest = useLatestLayout({ toggleCollapse, openPage, addSubPage, pickHtmlFile, toggleGroup, showMore })
  const stableToggleCollapse = useCallback((id: number) => latest.current.toggleCollapse(id), [latest])
  const stableOpenPage = useCallback((id: number) => latest.current.openPage(id), [latest])
  const stableAddSubPage = useCallback((id: number) => latest.current.addSubPage(id), [latest])
  const stablePickHtmlFile = useCallback((id: number | null) => latest.current.pickHtmlFile(id), [latest])
  const stableToggleGroup = useCallback((key: string, open: boolean) => latest.current.toggleGroup(key, open), [latest])
  const stableShowMore = useCallback((key: string) => latest.current.showMore(key), [latest])

  // 삭제 확정 — 열려 있던 페이지가 삭제되면 스페이스 루트로 이동.
  // 포커스(WP-3156): 지운 행이 사라지면 포커스가 body 로 떨어지므로 확정 때 인접 행을 골라 두고 결과가 오면 한 번 옮긴다(settleDeleteFocus).
  // 훅의 onSuccess 가 트리 재조회를 기다린 뒤 아래 onSuccess 가 불리고, 고른 행은 지운 행이 아니라 지우기 전후 모두 있다.
  const confirmDelete = () => {
    const id = deleteTarget
    setDeleteTarget(null)
    deleteDialogRowId.current = null
    if (id == null || spaceId == null) return
    const targetId = pickFocusAfterDelete(flatItems, id)
    deleteFocus.current = { closed: false }
    deletePage.mutate(id, {
      // 실패하면 지우려던 행이 그대로 있으니 거기로 돌려준다.
      onError: () => settleDeleteFocus(id),
      onSuccess: () => {
        if (activePageId === id) navigate(routes.spacePath(spaceId))
        settleDeleteFocus(targetId)
      },
    })
  }

  function resetDnd() {
    setActiveId(null)
    setOverId(null)
    setOffsetLeft(0)
  }

  function handleDragStart({ active }: DragStartEvent) {
    setActiveId(Number(active.id))
    setOverId(Number(active.id))
    setOffsetLeft(0)
  }

  function handleDragMove({ delta }: DragMoveEvent) {
    setOffsetLeft(delta.x)
  }

  function handleDragOver({ over }: DragOverEvent) {
    setOverId(over ? Number(over.id) : null)
  }

  // 드롭 — 최종 over + 투영에서 부모/목표 index 를 계산해 movePage 호출.
  // 백엔드가 형제 position 을 재시퀀스하므로 0-based 목표 index 만 보낸다.
  function handleDragEnd({ active, over, delta }: DragEndEvent) {
    resetDnd()
    if (spaceId == null || !over) return
    const aId = Number(active.id)
    const oId = Number(over.id)
    // 종료 시점은 event.delta 로 오프셋을 직접 계산(상태 stale 회피).
    // #760 배열은 투영·index 계산 모두 dndItems(후손 제외) 로 통일한다.
    const projection = getProjection(dndItems, aId, oId, delta.x, TREE_INDENT)
    if (!projection) return
    const { parentId } = projection

    // 이동 후 배열에서 active 의 새 슬롯 앞에 위치하며 같은 부모인 형제 수 = 목표 index.
    const activeIdx = dndItems.findIndex((i) => i.id === aId)
    const overIdx = dndItems.findIndex((i) => i.id === oId)
    const newItems = arrayMove(dndItems, activeIdx, overIdx)
    const newActiveIdx = newItems.findIndex((i) => i.id === aId)
    let position = 0
    for (let i = 0; i < newActiveIdx; i++) {
      if (newItems[i].parentId === parentId) position++
    }

    // no-op 가드 — 현재 부모/형제 index 와 동일하면 호출 생략.
    const current = dndItems[activeIdx]
    const currentSiblingsBefore = dndItems
      .slice(0, activeIdx)
      .filter((i) => i.parentId === current.parentId).length
    if (parentId === current.parentId && position === currentSiblingsBefore) return
    // 날짜 묶음 부모(자식이 연·월로 묶여 보임, WP-2527) 안의 재정렬은 요청하지 않는다 — 화면 순서가 position 순서가 아니라
    // 어느 자리에 놓든 position 으로 옮길 수 없다. 다른 페이지 아래로(부모가 바뀌는) 이동만 보낸다.
    if (parentId === current.parentId && current.parentId != null && flat.groupedParents.has(current.parentId)) return

    // 묶음 부모 아래로 옮길 때는 화면에서 센 index 가 서버 형제 index 가 아니므로 맨 끝으로 보낸다.
    const sendPosition = dragMovePosition({
      parentId,
      currentParentId: current.parentId,
      countedPosition: position,
      groupedParents: flat.groupedParents,
      moveToEnd: MOVE_TO_END,
    })
    requestMove({ pageId: aId, parentId, position: sendPosition }, current.title)
  }

  // 끌어 놓기와 「이동…」이 함께 쓰는 옮기기 — 공유 범위는 지금 위치로 정해진다. 하위 포함 공유에서 빠지거나 새로 들어가면
  // 링크로 보이는 것이 바뀌므로 먼저 묻는다(WP-579).
  function requestMove(move: { pageId: number; parentId: number | null; position: number }, title: string) {
    const impact = shareMoveImpact(pages ?? [], move.pageId, move.parentId)
    // 제외된 페이지(WP-1031)는 범위가 그대로여도 새 위치 공유로 열리지 않는다고 알리기 위해 확인 창을 연다.
    if (hasShareMoveImpact(impact)) {
      setMoveConfirm({ move, impact, title })
      return
    }
    movePage.mutate(move)
  }

  // 앱 타이틀 헤더 — 레일과 동일한 아이콘 + 이름으로 "노트" 앱임을 명시(다른 앱과 한 선 정렬). 세 갈래(실패·공간 0개·평소)가 같이 쓴다.
  // 탭 모드(embedded)는 탭 자체가 제목이라 그리지 않는다.
  const appTitle = embedded ? null : (
    <SidebarTitle icon={<BookOpen className="h-[18px] w-[18px] shrink-0 text-muted-foreground" />}>노트</SidebarTitle>
  )
  // 「최근」(WP-1764)·「즐겨찾기」(WP-1765) — 공간을 가로질러 노트를 다시 찾는 입구. 공간 선택 상자 위. 탭 모드(embedded)는 그리지 않는다.
  const recentLink = embedded ? null : (
    <div className="border-b p-2">
      <NavLink to="/wiki/recent" data-testid="wiki-nav-recent" className={sidebarLinkClass}>
        <Clock className="h-4 w-4 shrink-0" />
        <span className="min-w-0 truncate">최근</span>
      </NavLink>
      <NavLink to="/wiki/starred" data-testid="wiki-nav-starred" className={sidebarLinkClass}>
        <Star className="h-4 w-4 shrink-0" />
        <span className="min-w-0 truncate">즐겨찾기</span>
      </NavLink>
    </div>
  )
  // 공간 목록 첫 조회 실패(WP-865) — 공간을 고르기 전(/wiki, 모바일 목록)엔 빈 선택 상자 대신 실패 안내 + 다시 시도.
  // 공간 안에서는 트리가 따로 조회되므로 아래에서 선택 상자 자리만 바꾸고 트리·새 노트는 그대로 둔다.
  const spacesError = failedWithoutData(spacesQuery) ? (
    <LoadErrorState
      variant="inline"
      title="노트 공간을 불러오지 못했습니다"
      queries={[spacesQuery]}
      testId="wiki-sidebar-spaces-error"
    />
  ) : null
  if (spacesError && spaceId == null) {
    return (
      <aside aria-label="노트 사이드바" className="flex w-56 shrink-0 flex-col border-r bg-sidebar/40">
        {appTitle}
        {recentLink}
        {spacesError}
      </aside>
    )
  }

  // 공간 0개(WP-143) — 선택 상자·페이지 트리 대신 빈 상태. 모바일은 이 목록이 화면 전체라 여기 그리고,
  // 데스크톱은 본문(/wiki, WikiIndexRedirect)이 같은 빈 상태를 그리므로 사이드바는 타이틀만 남긴다.
  // 단 탭 모드(embedded)는 늘 공간 id 가 정해져 있으니 목록이 비었어도(stale) 그 공간 트리를 그린다 — 프로젝트가 공간을 정한다.
  if (spaces?.length === 0 && !embedded) {
    return (
      <aside aria-label="노트 사이드바" className="flex w-56 shrink-0 flex-col border-r bg-sidebar/40">
        {appTitle}
        {recentLink}
        {isMobile && <WikiNoSpaces className="flex-1" onCreate={openCreateSpace} createButtonRef={spaceTriggerRef as React.Ref<HTMLButtonElement>} />}
        {createSpaceDialog}
      </aside>
    )
  }

  return (
    <aside aria-label="노트 사이드바" className="flex w-56 shrink-0 flex-col border-r bg-sidebar/40">
      {appTitle}
      {recentLink}
      {/* 공간 목록 실패 중이면 선택 상자 자리에 안내(WP-865) — 트리는 아래에 그대로.
          스페이스 전환 — shadcn/ui Select로 디자인 시스템 일관성 유지. 옆 ⋯ 는 스페이스 단위 메뉴(WP-582: 멤버, WP-580: 삭제) */}
      {spacesError ? (
        <div className="border-b">
          {spacesError}
        </div>
      ) : (
        <div className={cn('flex items-center gap-1 border-b p-2', embedded && 'justify-end')}>
          {!embedded && (
            <Select
              value={String(spaceId ?? '')}
              onOpenChange={(o) => {
                // 목록을 열 때 플래그를 초기화 — 닫힌 트리거에서 글자 입력으로 생성 항목이 골라지면 목록이 열리지 않아
                // onCloseAutoFocus 가 안 불리고 플래그가 남아, 다음 일반 선택의 포커스 복귀를 막기 때문.
                if (o) openingCreateSpaceRef.current = false
              }}
              onValueChange={(v) => {
                // 생성 항목은 이동 대신 다이얼로그를 연다.
                if (v === CREATE_SENTINEL) {
                  openingCreateSpaceRef.current = true
                  openCreateSpace()
                  return
                }
                // 공간을 고른 뒤 이어서 페이지를 고르므로, 잠깐 연 메뉴를 닫지 않는다(WP-3398).
                navigate(`/wiki/spaces/${v}`, { state: { keepSidebarPeek: true } })
              }}
            >
              {/* 보이는 라벨이 없어 스크린리더가 「콤보박스」로만 읽던 것에 이름을 준다(WP-1436) — 선택 값은 그대로 값으로 읽힌다. */}
              <SelectTrigger ref={spaceTriggerRef} className="h-8 w-full min-w-0 flex-1 text-sm" aria-label="노트 스페이스">
                {/* 표시 값은 이름만 — 항목 안의 프로젝트 key(작은 글자)가 선택 칸에 함께 찍히지 않게 직접 준다(WP-1480).
                    공간 목록을 받는 중이거나 목록에 없는 id 면 이름을 모르니 빈 칸 대신 자리표시 문구를 보인다. */}
                <SelectValue placeholder={SPACE_PLACEHOLDER}>
                  {selectedSpace ? (
                    selectedSpace.name
                  ) : (
                    <span className="text-muted-foreground" data-testid="wiki-space-select-placeholder">
                      {SPACE_PLACEHOLDER}
                    </span>
                  )}
                </SelectValue>
              </SelectTrigger>
              {/* popper: 선택 상자 바로 아래에 펼친다. 기본(item-aligned)은 고른 항목을 상자 위치에 맞추느라
                  목록을 위로 밀어 올려, 아래쪽 묶음(프로젝트)을 고른 상태에서는 「개인 / 팀」 제목이 화면 밖으로 잘린다. */}
              <SelectContent
                position="popper"
                align="start"
                onCloseAutoFocus={(e) => {
                  // 새 스페이스 다이얼로그를 여는 닫힘이면 트리거 복귀를 막아 다이얼로그가 포커스를 갖게 한다. 일반 선택·Esc 는 기본 복귀 유지.
                  if (openingCreateSpaceRef.current) {
                    openingCreateSpaceRef.current = false
                    e.preventDefault()
                  }
                }}
              >
                {/* 「개인 / 팀 / 프로젝트」 묶음 제목 아래로 나눠 보인다(WP-1480 A안) — 빈 묶음은 제목도 숨긴다(groupWikiSpaces). */}
                {spaceGroups.map((g) => (
                  <SelectGroup key={g.kind} data-testid={`wiki-space-group-${g.kind}`}>
                    <SelectLabel>{g.label}</SelectLabel>
                    {g.spaces.map((s) => (
                      <SelectItem key={s.id} value={String(s.id)}>
                        {s.name}
                        {/* 빈칸은 화면 낭독 이름(「모바일 앱 MOB」)용 — 항목이 flex 라 화면에서는 gap 만 보인다. */}
                        {s.projectKey && (
                          <>
                            {' '}
                            <span className="text-xs text-muted-foreground">{s.projectKey}</span>
                          </>
                        )}
                      </SelectItem>
                    ))}
                  </SelectGroup>
                ))}
                <SelectSeparator />
                <SelectItem value={CREATE_SENTINEL} data-testid="wiki-space-create-item">
                  ＋ 새 스페이스
                </SelectItem>
              </SelectContent>
            </Select>
          )}
          {/* 스페이스 ⋯ — 링크 복사(WP-2860)·공유 중인 페이지(WP-579)는 모든 스페이스, 멤버(WP-582)·삭제(WP-580)는 팀 스페이스만. 드라이브 공간 줄 ⋯ 와 같은 자리. */}
          {selectedSpace && !spaceUnavailable && (
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <button
                  type="button"
                  aria-label={`${selectedSpace?.name ?? '스페이스'} 메뉴`}
                  data-testid="wiki-space-menu"
                  className="flex size-8 shrink-0 items-center justify-center rounded text-muted-foreground hover:bg-accent hover:text-foreground pointer-coarse:size-11"
                >
                  <MoreHorizontal className="h-4 w-4" />
                </button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end">
                {/* 이름 바꾸기는 맨 위 — 임베디드 사이드바(프로젝트 탭)는 삭제와 같이 숨긴다. */}
                {!embedded && canRenameSpace && (
                  <DropdownMenuItem data-testid="wiki-space-rename" onSelect={() => setSpaceRenameOpen(true)}>
                    이름 바꾸기
                  </DropdownMenuItem>
                )}
                {!embedded && showRenameDisabled && (
                  // Radix disabled 를 쓰지 않는다 — disabled 항목은 화살표 이동에서 건너뛰어 키보드 사용자가 이유를 볼 수 없다.
                  // 대신 aria-disabled 로 막힌 것을 알리고 고르기를 무시하며, 초점·호버 모두 툴팁을 띄우고 이유는 aria-describedby 로 보조기기에도 잇는다.
                  <TooltipProvider>
                    <Tooltip>
                      <TooltipTrigger asChild>
                        <DropdownMenuItem
                          aria-disabled="true"
                          className="opacity-50 cursor-not-allowed"
                          data-testid="wiki-space-rename-disabled"
                          aria-describedby="wiki-space-rename-disabled-reason"
                          onSelect={(e) => e.preventDefault()}
                        >
                          이름 바꾸기
                        </DropdownMenuItem>
                      </TooltipTrigger>
                      <TooltipContent side="left">{PROJECT_SPACE_RENAME_REASON}</TooltipContent>
                    </Tooltip>
                    {/* 항목 밖에 두어 항목 이름에 섞이지 않게 한다 — 설명으로만 읽힌다. */}
                    <span id="wiki-space-rename-disabled-reason" className="sr-only">
                      {PROJECT_SPACE_RENAME_REASON}
                    </span>
                  </TooltipProvider>
                )}
                {isTeamSpace && (
                  <DropdownMenuItem data-testid="wiki-space-members" onSelect={() => setMembersOpen(true)}>
                    멤버
                  </DropdownMenuItem>
                )}
                {/* 링크 복사(WP-2860) — 임베디드·읽기 전용 포함 모든 스페이스에 보인다. 주소만 복사하므로 권한이 필요 없다. */}
                <DropdownMenuItem
                  data-testid="wiki-space-copy-link"
                  onSelect={() => void copyShareLink(wikiSpaceShareTarget(routes.spacePath(selectedSpace.id), selectedSpace.name))}
                >
                  링크 복사
                </DropdownMenuItem>
                <DropdownMenuItem data-testid="wiki-space-shared-pages" onSelect={() => setSharedOpen(true)}>
                  공유 중인 페이지
                </DropdownMenuItem>
                {canEdit && (
                  <DropdownMenuItem data-testid="wiki-space-import-html" onSelect={() => pickHtmlFile(null)}>
                    HTML 파일로 새 노트
                  </DropdownMenuItem>
                )}
                {/* 삭제는 소유자에게만 — 되돌릴 수 없는 동작이라 구분선으로 떼어 둔다. */}
                {!embedded && canDeleteSpace && (
                  <>
                    <DropdownMenuSeparator />
                    <DropdownMenuItem
                      variant="destructive"
                      data-testid="wiki-space-delete"
                      onSelect={() => setSpaceDeleteOpen(true)}
                    >
                      스페이스 삭제
                    </DropdownMenuItem>
                  </>
                )}
              </DropdownMenuContent>
            </DropdownMenu>
          )}
        </div>
      )}
      <div className="flex items-center justify-between px-3 py-2">
        <span className="text-xs font-semibold uppercase text-muted-foreground">페이지</span>
        <div className="flex items-center gap-1">
          {!spaceUnavailable && canEdit && (
            // 나눈 단추(WP-1307) — ＋ 는 지금처럼 한 번에 빈 노트, ▾ 는 만들 종류(노트·HTML 문서)를 고른다.
            <>
              <button
                type="button"
                ref={newPageButtonRef}
                // WP-3556 생성 요청 중에도 끄지 않는다 — disabled 가 되면 키보드 초점이 본문으로 떨어진다. 알리기만 하고 누르기는 무시한다.
                // 같은 틱 중복 클릭은 훅 가드가 막고, 이어지는 클릭(HTML 문서를 만드는 중 포함)은 여기서 막는다(WP-2893).
                aria-disabled={createPending || undefined}
                aria-busy={createPending || undefined}
                onClick={() => {
                  if (!createPending) void createPage(null)
                }}
                onKeyDown={preventHeldEnter}
                // WP-2845: 히트 영역 32px(머리 줄 높이는 그대로 — PAGES_HEAD_ICON_BUTTON, WP-2842 선례).
                className={cn(PAGES_HEAD_ICON_BUTTON, createPending && `cursor-progress ${BUSY_ICON_CLASS}`)}
                aria-label="새 페이지"
              >
                <Plus className="size-4" aria-hidden="true" />
              </button>
              <DropdownMenu>
                <DropdownMenuTrigger
                  aria-label="새로 만들 종류"
                  data-testid="wiki-new-menu"
                  className={PAGES_HEAD_ICON_BUTTON}
                >
                  <ChevronDown className="h-3.5 w-3.5" aria-hidden="true" />
                </DropdownMenuTrigger>
                <DropdownMenuContent align="end" className="w-48">
                  {/* 생성 요청 중 비활성 — ＋ 단추와 같은 기준으로 중복 생성을 막는다(WP-2893). */}
                  <DropdownMenuItem data-testid="wiki-new-note" disabled={createPending} onSelect={() => void createPage(null)}>
                    <FileText />
                    노트
                  </DropdownMenuItem>
                  <DropdownMenuSeparator />
                  <DropdownMenuLabel className="flex items-center gap-1.5 text-xs text-muted-foreground">
                    <FileCode className="size-3.5" aria-hidden="true" />
                    HTML 문서
                  </DropdownMenuLabel>
                  <DropdownMenuItem data-testid="wiki-new-html-upload" onSelect={() => htmlDocInputRef.current?.click()}>
                    <FileUp />
                    파일 올리기
                  </DropdownMenuItem>
                  {/* 메뉴가 닫힌 뒤 대화상자를 연다 — 닫히는 메뉴의 포커스 복귀와 겹치지 않게. */}
                  <DropdownMenuItem data-testid="wiki-new-html-paste" onSelect={() => setTimeout(() => setHtmlPasteOpen(true), 0)}>
                    <ClipboardPaste />
                    소스 붙여 넣기
                  </DropdownMenuItem>
                  <DropdownMenuItem
                    data-testid="wiki-new-html-blank"
                    disabled={createPending}
                    onSelect={() => void createHtmlDocument(null, { title: '', html: '' })}
                  >
                    <FilePlus />
                    빈 문서
                  </DropdownMenuItem>
                </DropdownMenuContent>
              </DropdownMenu>
            </>
          )}
        </div>
      </div>
      {/* 모바일은 공간 화면이 목록이라 본문 빈 상태가 없다 — 페이지 0개면 트리 대신 생성 진입점을 준다(WP-179). */}
      {showSpaceUnavailable ? (
        <WikiSpaceUnavailableState onBack={() => navigate(routes.homePath())} />
      ) : treeError ? (
        // 트리 자리를 대신해 flex-1 영역을 채운다 — 실패해도 위 ＋(새 노트)·공간 메뉴는 그대로 쓴다(WP-3079).
        // 감싸는 div 를 두지 않는다 — 다시 시도 성공 뒤 초점을 옮길 영역(안내의 부모)이 트리 nav 로 바뀌며 사라지면 초점이 body 로 떨어진다.
        <LoadErrorState
          variant="inline"
          title="페이지 목록을 불러오지 못했습니다"
          queries={[treeQuery]}
          testId="wiki-sidebar-tree-error"
          className="min-h-0 flex-1"
        />
      ) : showNoPages ? (
        <WikiNoPages
          className="flex-1"
          onCreate={canEdit ? (withAiDraft) => createPage(null, withAiDraft) : undefined}
          pending={createPending}
        />
      ) : (
        // data-tree-scroller: 선택 행이 스스로 드러날 스크롤 영역(WikiTreeRow, WP-1462).
        // WP-1774: 트리 행이 있을 때만 「페이지 목록」 랜드마크다 — 스페이스를 고르지 않았거나 행이 0개면
        // 스크롤 영역(레이아웃·testid)은 두고 랜드마크 역할만 뺀다(빈 navigation 이 랜드마크 목록에 뜨지 않게).
        <nav
          aria-label={dndItems.length > 0 ? '페이지 목록' : undefined}
          role={dndItems.length > 0 ? undefined : 'none'}
          ref={treeNavRef}
          data-testid="wiki-tree-nav"
          tabIndex={-1}
          data-tree-scroller
          // 끄는 동안의 Esc 를 잠깐 연 메뉴가 가로채지 않게 알린다(SidebarProvider).
          data-sidebar-dragging={activeId != null ? '' : undefined}
          // pb-8: 맨 아래 행을 끌 때 그 밑에 뜨는 놓일 부모 안내(약 26px)가 잘리지 않는 여백(WP-3534 리뷰 후속).
          className="min-h-0 flex-1 overflow-y-auto px-1 pb-8 outline-none"
        >
          <DndContext
            sensors={sensors}
            collisionDetection={closestCenter}
            accessibility={accessibility}
            onDragStart={handleDragStart}
            onDragMove={handleDragMove}
            onDragOver={handleDragOver}
            onDragEnd={handleDragEnd}
            onDragCancel={resetDnd}
          >
            <SortableContext
              items={dndItemIds}
              strategy={verticalListSortingStrategy}
            >
              {/* 행 평면 배열을 목록으로 묶는다(WP-2601) — 행이 listitem 이라 부모 list 가 필요하다. DndContext 의 live region(status)이
                  이 div 밖에 남도록 SortableContext 의 자식으로 둔다. 행이 없으면 빈 list 를 내지 않는다. */}
              <div role={dndItems.length > 0 ? 'list' : undefined} data-testid="wiki-tree-list">
                {visibleRows.map((row) => {
                  if (row.kind === 'group') {
                    return (
                      <WikiGroupRow
                        key={`group-${row.key}`}
                        groupKey={row.key}
                        label={row.label}
                        count={row.count}
                        open={row.open}
                        depth={row.displayDepth}
                        onToggle={stableToggleGroup}
                      />
                    )
                  }
                  if (row.kind === 'more') {
                    return (
                      <WikiMoreRow
                        key={`more-${row.key}`}
                        moreKey={row.key}
                        parentId={row.parentId}
                        depth={row.displayDepth}
                        count={row.count}
                        onClick={stableShowMore}
                      />
                    )
                  }
                  const item = row.item
                  // 드래그 중 active 는 투영 부모가 같으면 제자리 화면 depth, 다르면 투영 부모의 화면 depth 기준으로 그린다.
                  const dragging = activeId === item.id
                  const depth = dragging ? dragPreviewDepth(item, projected, flat.items, flat.groupedParents) : item.displayDepth
                  return (
                    <WikiTreeRow
                      key={item.id}
                      id={item.id}
                      title={item.title}
                      aiAttributed={item.aiLastUsedAt != null}
                      htmlDocument={item.html}
                      shareMark={shareMarks.get(item.id)}
                      depth={depth}
                      // 들여쓰기 상한에 닿은 곳부터는 단계 차이가 보이지 않아, 놓일 부모의 제목을 끄는 행에 띄운다(WP-3534 리뷰 후속).
                      dropParentTitle={
                        dragging && projected?.parentId != null && isTreeIndentCapped(depth) ? titleInTree(flatItems, projected.parentId) : undefined
                      }
                      hasChildren={item.hasChildren}
                      collapsed={collapsed.has(item.id)}
                      selected={item.id === activePageId}
                      onToggle={stableToggleCollapse}
                      onOpen={stableOpenPage}
                      onAddChild={stableAddSubPage}
                      onRequestDelete={requestDeletePage}
                      onRequestMove={setMoveTarget}
                      onImportHtmlChild={stablePickHtmlFile}
                      canEdit={canEdit}
                    />
                  )
                })}
              </div>
            </SortableContext>
          </DndContext>
        </nav>
      )}

      {/* HTML 파일로 새 노트(WP-1241) — 고른 파일을 변환해 남긴 부모(루트면 null) 아래 새 노트로 만들고 연다. 하위면 부모를 펼친다. */}
      <WikiHtmlFileInput
        inputRef={htmlInputRef}
        testId="wiki-html-new-page-input"
        onFile={(file) => {
          const parentId = htmlParentRef.current
          if (parentId != null) expandParent(parentId)
          void createFromHtml(parentId, file)
        }}
      />
      {/* 「새 노트 ▾ › HTML 문서 › 파일 올리기」(WP-1307) — 원본을 그대로 보관하는 HTML 문서로 만든다(블록 변환 없음). 크기 검사는 input 이 한다. */}
      <WikiHtmlFileInput
        inputRef={htmlDocInputRef}
        testId="wiki-html-document-input"
        onFile={(file) => void createHtmlDocumentFromFile(null, file)}
      />
      <WikiHtmlPasteDialog
        open={htmlPasteOpen}
        onOpenChange={setHtmlPasteOpen}
        pending={createPending}
        onCreate={(doc) => createHtmlDocument(null, doc)}
      />
      {/* 멤버 관리 다이얼로그 — TEAM 스페이스 선택 시에만 렌더. */}
      {isTeamSpace && selectedSpace && (
        <WikiSpaceMemberDialog
          space={selectedSpace}
          open={membersOpen}
          onOpenChange={setMembersOpen}
        />
      )}
      {selectedSpace && (
        <WikiSharedPagesDialog
          open={sharedOpen}
          onOpenChange={setSharedOpen}
          spaceId={selectedSpace.id}
          spaceName={selectedSpace.name}
          onOpenPage={openPage}
        />
      )}
      {createSpaceDialog}
      {selectedSpace && (
        <WikiRenameSpaceDialog
          open={spaceRenameOpen}
          onOpenChange={setSpaceRenameOpen}
          spaceId={selectedSpace.id}
          currentName={selectedSpace.name}
        />
      )}
      <WikiDeleteSpaceDialog
        open={spaceDeleteOpen}
        onOpenChange={setSpaceDeleteOpen}
        spaceName={selectedSpace?.name ?? ''}
        pageCount={pages?.length ?? null}
        pending={deleteSpace.isPending}
        // 이동·토스트는 useDeleteSpace 의 onDeleted 가 한다.
        onConfirm={() => spaceId != null && deleteSpace.mutate(spaceId)}
      />
      <WikiMovePageDialog
        spaceId={spaceId ?? 0}
        spaces={spaces}
        pages={pages ?? []}
        pageId={moveTarget}
        onClose={() => setMoveTarget(null)}
        onPick={(parentId, targetSpaceId) => {
          const target = moveTarget
          setMoveTarget(null)
          if (target == null) return
          // 다른 스페이스로(WP-988) — 경고는 대화상자에서 이미 보였다. 새 부모의 맨 아래로 보내고(서버가 범위를 넘으면 끝으로 맞춘다)
          // 끝나면 새 주소로 따라간다(예전 주소도 열면 새 주소로 연결되지만 한 번 덜 거친다).
          if (targetSpaceId !== spaceId) {
            movePage.mutate(
              { pageId: target, parentId, position: MOVE_TO_END, targetSpaceId },
              {
                onSuccess: () => {
                  const name = spaces?.find((s) => s.id === targetSpaceId)?.name ?? '다른 스페이스'
                  toast.success(`「${name}」 스페이스로 옮겼습니다`)
                  navigate(routes.pagePath(targetSpaceId, target))
                },
              },
            )
            return
          }
          // 고른 페이지의 맨 아래 하위로 — 펼쳐 둬야 옮긴 페이지가 바로 보인다.
          if (parentId != null) setCollapsed((prev) => (prev.has(parentId) ? new Set([...prev].filter((v) => v !== parentId)) : prev))
          const title = pages?.find((p) => p.id === target)?.title ?? ''
          requestMove({ pageId: target, parentId, position: lastChildPosition(pages ?? [], target, parentId) }, title)
        }}
      />
      <WikiMoveShareDialog
        state={moveConfirm}
        onCancel={() => setMoveConfirm(null)}
        onConfirm={() => {
          if (moveConfirm) movePage.mutate(moveConfirm.move)
          setMoveConfirm(null)
        }}
      />
      {/* 페이지 삭제 확인(사이드바 행 ⋯). hasChildren 은 flatItems 에서 파생. */}
      <WikiDeletePageDialog
        open={deleteTarget != null}
        onOpenChange={(open) => {
          if (!open) setDeleteTarget(null)
        }}
        pageTitle={flatItems.find((i) => i.id === deleteTarget)?.title ?? ''}
        hasChildren={flatItems.find((i) => i.id === deleteTarget)?.hasChildren ?? false}
        onConfirm={confirmDelete}
        onCloseAutoFocus={handleDeleteDialogCloseAutoFocus}
      />
    </aside>
  )
}
