import { ChevronDown, ChevronLeft, ChevronRight, Plus, SearchX, Star, Users, X } from 'lucide-react'
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { useSearchParams } from 'react-router-dom'

import { useRegisterAiScreenContext } from '@/components/ai/screen-context/useAiScreenContext'
import { type FacetDef, type FilterValue, QuickFilterBar } from '@/components/filter'
import { FilterLine } from '@/components/filter/FilterLine'
import { ListEmptyState } from '@/components/issue/ListEmptyState'
import { Breadcrumb, type BreadcrumbItem } from '@/components/layout/Breadcrumb'
import { Page } from '@/components/layout/Page'
import { LoadErrorState } from '@/components/LoadErrorState'
import { PeriodToggle } from '@/components/metrics/PeriodToggle'
import { HeaderIconAction } from '@/components/mobile/HeaderIconAction'
import { useHideTabBar } from '@/components/mobile/MobileChromeContext'
import { MobileDetailBar } from '@/components/mobile/MobileDetailBar'
import { MobileSidebarSheetTrigger } from '@/components/mobile/MobileSidebarSheetTrigger'
import { useMobileBack } from '@/components/mobile/useMobileBack'
import { ResultStatus } from '@/components/ResultStatus'
import { Button } from '@/components/ui/button'
import { FilterInput } from '@/components/ui/filter-input'
import { LoadMoreFooter } from '@/components/ui/load-more-footer'
import { useContactFacets } from '@/hooks/queries/useContactFacets'
import { useUserGroupDetail } from '@/hooks/queries/useUserGroupDetail'
import { useAuth } from '@/hooks/useAuth'
import { useHistoryParam } from '@/hooks/useHistoryParam'
import { useIsCoarsePointer } from '@/hooks/useIsCoarsePointer'
import { useIsMobile } from '@/hooks/useIsMobile'
import { useLatest } from '@/hooks/useLatest'
import { TRANSIENT_OVERLAY_SELECTOR, useListFocusRescue } from '@/hooks/useListFocusRescue'
import { useNarrowWidth } from '@/hooks/useNarrowWidth'
import { focusLostOrDetached } from '@/hooks/useRestoreFocusOnExit'
import { useSearchDraft } from '@/hooks/useSearchDraft'
import { buildContactsContext } from '@/lib/aiScreenContext/builders/contacts'
import { contactNeighbors } from '@/lib/contactDeleteFocus'
import { decodeContactParam, encodeContactParam } from '@/lib/contactParam'
import { contactResultAnnouncement, contactResultKey } from '@/lib/contactResultAnnouncement'
import { contactRowKey, groupByOrganization, organizationOf } from '@/lib/contactRows'
import { effectiveContactSort, isExternalView, readContactSort, writeContactSort } from '@/lib/contactSortPrefs'
import { flattenUniqueCursorPages } from '@/lib/cursorPaging'
import { failedWithoutData } from '@/lib/queryFailure'
import { andParticle, cn } from '@/lib/utils'

import { ContactDetailPanel } from '../../components/contacts/ContactDetailPanel'
import { ContactRow } from '../../components/contacts/ContactRow'
import { ExternalContactFormDialog } from '../../components/contacts/ExternalContactFormDialog'
import { GroupContactView } from '../../components/contacts/GroupContactView'
import { findGroupPath, findNode, parseGroupId } from '../../components/contacts/groupTree.helpers'
import type { ContactSelection } from '../../hooks/queries/useContactDetail'
import { useContactDetail } from '../../hooks/queries/useContactDetail'
import { readContactsListFilters, useContacts } from '../../hooks/queries/useContacts'
import { useGroupMemberSearch } from '../../hooks/queries/useGroupMemberSearch'
import { useUserGroups } from '../../hooks/queries/useUserGroups'
import type { ContactFacets, ContactSort, ContactSummary, ContactTypeFilter } from '../../types/contact'

// 보기 방식 단추·기본 칩 — 렌더마다 새 배열이 되지 않게 모듈에 둔다(WP-3320).
const SORT_OPTIONS: { value: ContactSort; label: string }[] = [
  { value: 'name', label: '이름순' },
  { value: 'organization', label: '소속별' },
]
const ORGANIZATION_CHIPS = ['organization'] as const

// 목록+상세를 감싼 요소가 이 폭 미만이면 한 칸만 보인다(WP-3661) — 1280px 창 + 도움말(약 641)은 이름이 잘리지 않아 두 칸으로 둔다.
const CONTACTS_ONE_PANE_WIDTH = 600

/**
 * 소속 칩 정의(WP-3320) — 옵션은 소속 이름 + 인원 수, 「소속 없음」은 고를 수 없어 뺀다.
 * 주소에만 있고 후보에 없는 소속(후보를 받기 전·지워진 소속)도 옵션에 넣어 「(알 수 없음)」 대신 이름을 보이고 풀 수 있게 한다.
 */
function organizationFacet(counts: ContactFacets['organizationCounts'] | undefined, selected: string[]): FacetDef {
  const known = (counts ?? []).filter((c): c is { organization: string; count: number } => c.organization != null)
  // 후보에 없는 선택값은 인원 수 없이 뒤에 붙인다.
  const extra = selected.filter((o) => !known.some((k) => k.organization === o)).map((o) => ({ organization: o, count: undefined }))
  return {
    key: 'organization',
    label: '소속',
    options: [...known, ...extra].map(({ organization, count }) => ({
      value: organization,
      label: organization,
      render: (
        <span className="flex min-w-0 flex-1 items-center justify-between gap-2 text-sm">
          <span className="truncate" title={organization}>{organization}</span>
          {count != null && <span className="shrink-0 text-xs text-muted-foreground">{count}</span>}
        </span>
      ),
    })),
  }
}

// WP-54: 연락처 화면 컨텍스트 등록 — 목록 필터 + 선택 연락처. 컨텍스트는 직렬화 키로 중복 제거되므로 useMemo 없이 매 렌더 만든다.
// 미로드 데이터는 보내지 않는다: 건수·hasMore 는 통합 목록 조회가 끝난 뒤(그룹 뷰에서는 통합 목록이 화면에 없어 생략)에만,
// 구성원 username 은 상세 쿼리가 끝난 뒤에만 싣는다(그 전에는 refs 비움 — 틀린 id 미전송).
function useContactsScreenContext(input: {
  q: string
  type: ContactTypeFilter
  organizations: string[]
  title: string
  groupId: number | null
  selected: ContactSelection | null
  items: ContactSummary[]
  listLoaded: boolean
  hasMore: boolean
}) {
  const { q, type, organizations, title, groupId, selected, items, listLoaded, hasMore } = input
  const detail = useContactDetail(selected).data
  const tree = useUserGroups().data
  // 그룹 트리 전체 탐색은 트리·그룹이 바뀔 때만 — 목록 로드·선택 변경 렌더마다 반복하지 않는다.
  const groupName = useMemo(
    () => (groupId != null && tree ? (findNode([...tree.shared, ...tree.personal], groupId)?.name ?? null) : null),
    [tree, groupId],
  )
  const row = selected ? items.find((c) => c.type === selected.type && c.id === selected.id) : undefined
  // 그룹 뷰에서는 통합 목록 행이 없으므로 상세 응답으로 이름·부가정보를 채운다. 둘 다 없으면 focus 를 만들지 않는다.
  const ext = selected?.type === 'EXTERNAL' ? (detail as { organization?: string | null } | undefined) : undefined
  const name = row?.name ?? detail?.name
  const showCount = groupId == null && listLoaded
  const ctx = buildContactsContext({
    q,
    type,
    organizations,
    title: title || null,
    groupId,
    groupName,
    count: showCount ? items.length : undefined,
    hasMore: showCount ? hasMore : undefined,
    selected:
      selected && name
        ? {
            type: selected.type,
            id: selected.id,
            name,
            username: selected.type === 'MEMBER' ? ((detail as { username?: string } | undefined)?.username ?? null) : null,
            organization: row?.organization ?? ext?.organization ?? null,
            title: row?.title ?? detail?.title ?? null,
            email: row?.email ?? detail?.email ?? null,
          }
        : null,
  })
  useRegisterAiScreenContext(ctx)
  // 열린 연락처 이름(목록 행 → 상세 응답 순) — 페이지가 모바일 상세 헤더 제목으로 재사용한다.
  // 그룹 이름은 목록 필터 줄의 범위 칩 문구로 재사용한다(트리 탐색을 한 번만).
  return { name, groupName }
}

/**
 * 그룹 보기의 위치 — 시작점(조직도·내 그룹)과 최상위 조상부터 현재 그룹까지의 경로, 각 단계로 가는 주소(WP-977, §B-1 「브레드크럼」).
 * 단계 주소는 지금 쿼리에서 group 만 바꾸고 열린 상세(contact)는 닫는다 — 검색어(q)는 보기를 바꿔도 이어 간다(WP-976).
 * 트리가 아직 없거나 그룹을 찾지 못하면 path 는 null 이고, 호출부는 예전 「연락처」 제목으로 둔다.
 */
function useGroupLocation(groupId: number | null, params: URLSearchParams) {
  const tree = useUserGroups().data
  const groupUrl = (id: number | null) => {
    const sp = new URLSearchParams(params)
    sp.delete('contact')
    if (id == null) sp.delete('group')
    else sp.set('group', String(id))
    const qs = sp.toString()
    return qs ? `/contacts?${qs}` : '/contacts'
  }
  if (groupId == null || !tree) return { items: null, parentUrl: groupUrl(null) }
  const shared = findGroupPath(tree.shared, groupId)
  const path = shared ?? findGroupPath(tree.personal, groupId)
  if (!path) return { items: null, parentUrl: groupUrl(null) }
  // 시작점은 조직 루트 — 공유 트리면 「조직도」, 개인 트리면 「내 그룹」. 둘 다 따로 열리는 화면이 없어 링크가 아닌 글자로 둔다(내가 정한 것).
  const items: BreadcrumbItem[] = [
    { key: 'root', label: shared ? '조직도' : '내 그룹', testId: 'contact-breadcrumb-root' },
    ...path.map((n) => ({ key: n.id, label: n.name, title: n.name, to: groupUrl(n.id), testId: `contact-breadcrumb-${n.id}` })),
  ]
  // 모바일 ‹ 가 돌아갈 기록이 없을 때 갈 곳 — 상위 조직, 최상위 그룹이면 그룹 보기를 푼 연락처 목록.
  const parentUrl = groupUrl(path.length >= 2 ? path[path.length - 2].id : null)
  return { items, parentUrl }
}

/**
 * 검색 범위 칩 — 그룹 보기에서 키워드 필터 칸 뒤에 「재경팀 ×」로 지금 어디 안에서 거르는지 보인다(WP-976, §B-1 「범위」).
 * 누르면(× 포함) 그룹 범위를 풀고 같은 검색어로 전체 연락처를 찾는다. 긴 그룹 이름은 말줄임해 필터 칸 폭을 지킨다.
 */
function SearchScopeChip({ name, onClear, className }: { name: string; onClear: () => void; className?: string }) {
  return (
    <button
      type="button"
      data-testid="contact-search-scope"
      aria-label={`${name} 범위 해제 — 전체에서 찾기`}
      title={name}
      onClick={onClear}
      className={cn(
        'inline-flex h-7 min-w-0 shrink-0 items-center gap-1 rounded-full border bg-muted pl-2.5 pr-1.5 text-xs font-medium text-foreground transition-colors hover:bg-accent',
        className,
      )}
    >
      <span className="truncate">{name}</span>
      <X className="h-3.5 w-3.5 shrink-0 text-muted-foreground" />
    </button>
  )
}

/** 결과 안내가 쓰는 값 — 목록·그룹 모드가 함께 받는다. */
type ContactResultStatusProps = {
  groupId: number | null
  search: string
  shownQuery: string
  type: ContactTypeFilter
  organizations: string[]
  title: string
  searching: boolean
  itemCount: number
  hasNextPage: boolean
  listReady: boolean
}

/** 모드별 안내 값 — 안내 영역이 아니라 조건 키·준비 여부·문구만 갈라 올린다. */
type ContactResultStatusValue = {
  key: string
  ready: boolean
  text: string
}

/**
 * 결과 건수를 스크린리더에 알리는 안내(WP-1943, SC 4.1.3) — 목록·그룹 모드를 갈라 둔다(리뷰 후속).
 * <ResultStatus>(role=status live region)는 늘 하나만 마운트해 두고 모드별 값(훅)은 {key, ready, text} 만 계산한다 —
 * 스크린리더는 미리 등록되지 않은 live region 의 글을 자주 읽지 않아, 모드 전환 때 영역이 새로 만들어지면
 * 안내가 main(#1614)의 늘 마운트된 영역보다 나빠진다(통합 PR #1622 반려).
 * 모드가 바뀌면 조건 키가 달라져 안내 영역이 스스로 다시 채운다(첫 키는 읽지 않는다 — 첫 진입 안내 없음은 그대로).
 */
function ContactResultStatus(props: ContactResultStatusProps) {
  const list = useListResultStatus(props)
  const group = useGroupResultStatus(props)
  // 훅은 늘 같은 순서로 부르고, 모드는 여기서만 가른다(모드별 값은 DOM 없이 계산만 한다).
  const status = props.groupId != null ? group : list
  return (
    <ResultStatus conditionKey={status.key} ready={status.ready} text={status.text} testId="contact-result-status" />
  )
}

/**
 * 통합 목록 모드 안내 값 — 조회를 부르지 않고 지금 보이는 목록에서만 계산한다
 * (그룹 조회 훅이 목록 모드에서 돌지 않게 하는 앞 지적 ③은 이 자리에 없다 — 아래 그룹 값(훅)에서 꺼 둔다).
 */
function useListResultStatus(props: ContactResultStatusProps): ContactResultStatusValue {
  return {
    key: contactResultKey({
      mode: 'list',
      query: props.shownQuery,
      type: props.type,
      organizations: props.organizations,
      title: props.title,
    }),
    ready: props.listReady,
    text: contactResultAnnouncement({
      mode: 'list',
      count: props.itemCount,
      more: props.hasNextPage,
      searching: props.searching,
      favorite: props.type === 'FAVORITE',
    }),
  }
}

/**
 * 그룹 모드 안내 값(WP-1943, SC 4.1.3) — 그룹 조회 훅을 그룹 모드에서만 켠다(목록 모드에서는 요청이 나가지 않는다).
 * 그룹 조회·안내는 값만 계산하고 안내 영역은 ContactResultStatus 가 그린다. 그룹 검색·상세는 GroupContactView 와
 * 같은 쿼리 키라 캐시를 공유한다(검색어가 비면 꺼짐). 상세가 실패하면 화면에 오류가 보이므로 검색이 성공해도 안내하지 않는다.
 * 그룹 보기는 검색어가 없으면 안내할 결과가 없어 ready 가 거짓이다.
 */
function useGroupResultStatus(props: ContactResultStatusProps): ContactResultStatusValue {
  const groupId = props.groupId
  const groupFound = useGroupMemberSearch(groupId ?? 0, props.search, groupId != null)
  const groupDetail = useUserGroupDetail(groupId)
  return {
    key: contactResultKey({ mode: 'group', groupId: groupId ?? 0, query: props.shownQuery }),
    ready:
      props.shownQuery !== '' &&
      groupDetail.isSuccess &&
      groupFound.isSuccess &&
      !groupFound.isFetching &&
      !groupFound.isPlaceholderData,
    text: contactResultAnnouncement({ mode: 'group', count: groupFound.data?.length ?? 0 }),
  }
}

/**
 * 검색 입력칸 — draft(타이핑 중 값) 상태를 페이지 밖 이 컴포넌트에 둔다(WP-1948).
 * draft 가 페이지에 있으면 키 입력마다 페이지 전체(행 수백 개)가 다시 그려진다. 여기 두면 키 입력은 이 입력칸만 다시 그린다.
 * 타이핑은 즉시 반영되되 URL(q)은 300ms debounce 뒤에만 쓴다 — q 가 URL 에 직접 묶이면 한글 IME 조합이 끊긴다(WP-974).
 * 내가 쓴 q 가 되돌아올 때 draft 를 덮지 않는 것(WP-999)·바깥 변경(지우기·뒤로 가기)에 맞추는 것은 useSearchDraft 가 맡는다.
 */
function ContactSearchInput({
  search,
  groupId,
  scopeName,
  onWrite,
  cancelKey,
  placeholder,
  inputRef,
}: {
  search: string
  groupId: number | null
  scopeName: string
  onWrite: (q: string) => void
  cancelKey: unknown
  /** 찾는 기준 — 보기마다 다르다(외부는 소속·직책까지, WP-3320). */
  placeholder: string
  /** 「필터 지우기」 뒤 초점을 돌려줄 입력 요소. */
  inputRef: React.Ref<HTMLInputElement>
}) {
  const { draft, setDraft } = useSearchDraft(search, onWrite, 300, cancelKey)
  return (
    <FilterInput
      placeholder={placeholder}
      value={draft}
      onChange={setDraft}
      // 그룹 보기 검색은 하위 조직까지 찾는다(WP-1000) — 범위 안내는 placeholder 가 아니라 접근성 이름으로 둔다.
      aria-label={groupId != null ? `${scopeName}${andParticle(scopeName)} 하위 조직에서 검색` : '연락처 검색'}
      inputTestId="contact-search"
      inputRef={inputRef}
    />
  )
}

/**
 * 본문 상세 제목(h2)에서 위로 올라가 가장 가까운 스크롤 조상(overflow-y 를 넘기는 요소)을 찾는다.
 * 찾지 못하면 null — IntersectionObserver 의 root 없음은 뷰포트 기준이라 어느 쪽이든 같은 판정이 난다(WP-3070).
 */
function findScrollRoot(target: HTMLElement | null): HTMLElement | null {
  for (let el = target?.parentElement ?? null; el && el !== document.body; el = el.parentElement) {
    const overflowY = getComputedStyle(el).overflowY
    if (overflowY === 'auto' || overflowY === 'scroll') return el
  }
  return null
}

/**
 * 본문 상세 제목(h2)이 스크롤 영역 안에서 보이는 동안 true — 그때만 상단 바 제목을 감춘다(WP-3070 리뷰 2).
 * 메일 상세의 `useScrolledPast` 와 같은 IntersectionObserver 방식이다. 대상이 없으면(불러오는 중·오류·없음) effect 가
 * 관찰을 걸지 않으므로 바깥에서 제목을 켜 두어, 상세가 아직·더는 이름을 그리지 않을 때 정보를 상단 바 제목이 맡는다(리뷰 1).
 * `isMobile` 을 함께 받는 것은 폭에 따라 스크롤 조상이 갈리는 배치(또는 폭 조건형 스크롤러)가 생겨도 낡은 조상으로
 * 관찰하지 않도록, 폭 신호가 바뀌면 관찰을 다시 걸기 위해서다(리뷰 후속 2).
 */
function useDetailTitleInView(target: HTMLElement | null, isMobile: boolean): boolean {
  // 대상이 처음 붙거나 바뀔 때는 「화면에 있는 쪽」으로 둔다 — IO 가 첫 보고를 내기 전 한 프레임 두 제목이 겹치지 않게.
  // effect 가 아니라 렌더 중 조정(React 의 props 가 바뀔 때 상태 고치는 법)으로 감싸, effect 안 setState 경고를 피한다.
  const [inView, setInView] = useState(true)
  const [prevTarget, setPrevTarget] = useState(target)
  if (prevTarget !== target) {
    setPrevTarget(target)
    setInView(true)
  }
  useEffect(() => {
    if (!target || typeof IntersectionObserver === 'undefined') return
    // 「화면에 있는 것」 — 겹치거나, 아래에 있어 아직 닿지 않았거나, 아래가 잘려 반만 남은 제목. 없다고 보는 것은
    // 위로 스크롤돼 완전히 벗어난 경우뿐 — 메일 useScrolledPast 가 「위로 지나감」만 나간 것으로 보는 것과 같은 기준
    // (아래·잘림 은 화면에 있는 것으로 둔다). 리뷰 후속 1.
    const io = new IntersectionObserver(
      ([e]) => setInView(e.isIntersecting || e.boundingClientRect.top >= (e.rootBounds?.top ?? 0)),
      { root: findScrollRoot(target) },
    )
    io.observe(target)
    return () => io.disconnect()
    // isMobile: 지금은 ContactModuleLayout 의 스크롤기가 두 폭 공통이라 조상이 같아도, 폭에 따라 갈리는 배치가 생기면
    // findScrollRoot 가 다른 요소를 가리킨다 — 렌더마다 새로 찾지 않고 폭 신호로 다시 건다.
  }, [target, isMobile])
  return inView
}

/** 검색어를 주소의 q 에 쓴다 — 빈 값이면 지운다. */
function setOrDeleteQuery(sp: URLSearchParams, q: string): void {
  if (q) sp.set('q', q)
  else sp.delete('q')
}

/** 통합 연락처 목록 + 마스터-디테일. 보기(type·group)는 ContactSidebar 와 URL searchParams 로 공유하고, 검색(q)은 목록 위 키워드 필터 줄이 쓴다(WP-976, WP-1355). */
// WP-2875 연락처 삭제 뒤 초점 다시 확인(50ms 간격).
// 옮기기 시도 — 8회 ≈ 400ms, 목록 갱신을 넘긴다. 마지막 회차엔 인접 행이 없어도 대체로 옮긴다.
const DELETE_FOCUS_MAX_TRIES = 8
// 상세가 닫히기를 기다리는 횟수 — 40회 ≈ 2초. 모바일 상세 닫기(popstate)가 느린 기기도 넘긴다.
const DELETE_FOCUS_MAX_WAITS = 40
// 옮긴 뒤 초점이 그대로인지 지켜보는 횟수 — 닫히는 확인 창이 늦게 트리거로 돌리는 초점을 다시 잡는다.
const DELETE_FOCUS_HOLD_CHECKS = 3

// 목록에서 빠진 행 대신 초점을 받을 자리(WP-3567) — 연락처 삭제와 같은 이름 단추(행 안 첫 button).
// 별에 두면 Enter 를 이어 누를 때 뒤 사람까지 해제된다.
const contactRowName = (row: HTMLElement) => row.querySelector<HTMLElement>('button')

// 빈 안내의 첫 단추(WP-3567) — 0건이라 행이 없을 때 초점을 받을 자리.
const emptyActionButton = () => document.querySelector<HTMLElement>('[data-testid="contact-empty"] button')
// 첫 소속 제목 단추(WP-3567) — 소속별 보기에서 모두 접어 두면 연락처가 있어도 행이 없다.
const groupHeadingButton = () => document.querySelector<HTMLElement>('[data-testid="contact-list"] h3 button')

// 목록에서 처음 초점을 받을 자리 — 첫 행의 이름 단추, 0건이면 빈 안내의 단추, 소속을 모두 접어 두었으면 첫 소속 제목.
const firstListTarget = () => {
  const row = document.querySelector<HTMLElement>('[data-contact-row]')
  return row ? contactRowName(row) : (emptyActionButton() ?? groupHeadingButton())
}

// 지금 목록이 무엇의 목록인지(WP-3567) — 보기·검색어·소속·직책·그룹. 열린 상세와 보기 방식은 같은 목록이라 넣지 않는다.
const contactListScope = (groupId: number | null, type: ContactTypeFilter, search: string, organizations: string[], title: string) =>
  JSON.stringify([groupId, type, search.trim(), organizations, title])

/**
 * 누르면 사라지는 단추(빈 안내의 단추, 필터 줄의 「필터 지우기」)를 눌러 갈 목록의 첫 행으로 초점을 옮기는 예약(WP-3567) — 누른 단추가 사라지므로 돌려준 함수를 부르면,
 * 그 뒤 처음 바뀐 목록이 왔을 때 초점을 잃은 채면 첫 행 이름 단추(0건이면 빈 안내의 단추, 소속을 모두 접어 두었으면 첫 소속 제목)로 옮긴다.
 * useListFocusRescue 보다 먼저 부른다 — 예약이 먼저 초점을 잡아야 0건 복구가 검색 칸으로 끌고 가지 않는다.
 */
function useFirstRowFocus(listScope: string, data: unknown): () => void {
  // from 은 누른 때의 목록, to 는 그 뒤 처음 바뀐 목록(주소가 바뀌기 전에는 null).
  const reserved = useRef<{ from: string; to: string | null } | null>(null)
  useEffect(() => {
    const pending = reserved.current
    if (!pending) return
    if (pending.to == null) {
      // 주소가 아직 바뀌지 않았다.
      if (listScope === pending.from) return
      pending.to = listScope
    } else if (listScope !== pending.to) {
      // 목록이 오기 전에 다른 보기·조건으로 떠났으면(누른 보기로 되돌아간 것도) 버린다.
      reserved.current = null
      return
    }
    // 아직 받는 중이거나 실패 — 「다시 시도」로 올 때까지 기다린다.
    if (data == null) return
    reserved.current = null
    // 그사이 사용자가 초점을 옮겼으면 빼앗지 않는다.
    if (!focusLostOrDetached()) return
    firstListTarget()?.focus()
  }, [listScope, data])
  return () => {
    reserved.current = { from: listScope, to: null }
  }
}

// 지금 그려진 연락처 행의 키(contactRowKey 꼴)를 순서대로(WP-3661) — 통합 목록 행과 그룹 보기의 구성원 행은 표식이 다르다.
const drawnRowKeys = (root: ParentNode) =>
  Array.from(
    root.querySelectorAll<HTMLElement>('[data-contact-row], [data-testid^="group-member-MEMBER-"], [data-testid^="group-member-EXTERNAL-"]'),
    (row) => row.dataset.testid!.replace(/^(contact-row|group-member)-/, ''),
  )
// 그 행에서 초점을 받을 단추 — 구성원 행은 그 자체가 단추다.
function drawnRowTarget(root: ParentNode, key: string): HTMLElement | null {
  const row = root.querySelector<HTMLElement>(`[data-testid="contact-row-${key}"], [data-testid="group-member-${key}"]`)
  return row && (contactRowName(row) ?? row)
}

/**
 * 방금 본 연락처의 행 단추, 목록에서 빠졌으면 있던 자리의 이웃 행(뒤 → 앞 순서로 남은 것), 이웃도 모르면 첫 행,
 * 행이 없으면 빈 안내의 단추·첫 소속 제목(WP-3661).
 * order 는 그 연락처가 아직 목록에 있을 때의 행 순서다 — 빠진 뒤에는 있던 자리를 알 수 없다.
 */
function returnRowTarget(panes: HTMLElement, last: ContactSelection | null, order: string[]): HTMLElement | null {
  const keys = drawnRowKeys(panes)
  const lastKey = last ? contactRowKey(last) : ''
  const key = [lastKey, ...contactNeighbors(order, lastKey)].find((k) => keys.includes(k)) ?? keys[0]
  return key != null ? drawnRowTarget(panes, key) : firstListTarget()
}

/**
 * 한 칸 배치에서 칸이 바뀔 때 키보드 초점을 잇는다(WP-3661) — 숨거나 사라지는 칸에 있던 초점은 body 로 떨어져 다음 Tab 이 화면 처음부터 시작한다.
 * 목록이 숨으면 「목록으로」로, 상세가 닫히면 방금 본 행으로 옮기고, 초점이 그 칸에 없었으면(주소로 바로 들어온 때 포함) 손대지 않는다.
 * 상세를 연 채 「목록으로」가 사라지며 초점을 잃으면, 두 칸으로 넓어진 때는 선택한 연락처의 행으로, 휴대폰 배치로 좁아진 때는 상세 헤더의 ‹ 로 옮긴다.
 * 돌려주는 두 함수에는 닫기 결과(close 의 반환값)를 넘긴다 — markReturn 은 「목록으로」로 닫은 것, skipNextReturn 은 삭제로 닫은 것
 * (그 초점은 handleContactDeleted 가 맡아 건너뛴다).
 */
function useOnePaneFocus(panes: HTMLElement | null, onePane: boolean, isMobile: boolean, selected: ContactSelection | null) {
  // 닫히는 커밋에서는 「목록으로」·상세 내용이 이미 DOM 에서 빠져 activeElement 로는 알 수 없어, 초점이 상세에 있었는지를 미리 적어 둔다.
  const detailHadFocus = useRef(false)
  const skipReturn = useRef(false)
  // 고른 연락처가 목록에 있을 때의 행 순서 — 그사이 목록에서 빠져도(즐겨찾기 해제 등) 있던 자리의 이웃으로 돌아간다.
  const rowOrder = useRef<string[]>([])
  const coarse = useIsCoarsePointer()
  const prev = useRef<{ listHidden: boolean; detailHidden: boolean; selected: ContactSelection | null }>({
    listHidden: false,
    detailHidden: false,
    selected: null,
  })

  useEffect(() => {
    if (!panes) return
    const onFocusIn = (e: FocusEvent) => {
      const target = e.target as HTMLElement
      const inDetail = panes.querySelector('[data-testid="contact-detail"]')?.contains(target) ?? false
      // 상세에서 연 수정·삭제 창에 머무는 동안은 기억을 둔다 — 창이 뜬 채 뒤로 가면 상세와 창이 함께 사라진다.
      if (!inDetail && target.closest(TRANSIENT_OVERLAY_SELECTOR)) return
      detailHadFocus.current = inDetail
    }
    // 빈 곳을 눌러 떠난 것은 잊는다 — 요소가 지워져 떠난 것(연결 끊김)은 이어야 해 남긴다(useListFocusRescue 와 같은 가름).
    const onFocusOut = (e: FocusEvent) => {
      if (e.relatedTarget) return
      const el = e.target as HTMLElement
      queueMicrotask(() => {
        if (el.isConnected && document.activeElement !== el) detailHadFocus.current = false
      })
    }
    // 문서에 단다 — 도움말·사이드바처럼 두 칸 밖으로 옮겨 간 초점도 알아야 한다.
    document.addEventListener('focusin', onFocusIn)
    document.addEventListener('focusout', onFocusOut)
    return () => {
      document.removeEventListener('focusin', onFocusIn)
      document.removeEventListener('focusout', onFocusOut)
    }
  }, [panes])

  // 커밋 직후(그리기 전)라야 숨은 목록의 요소가 아직 activeElement 다.
  useLayoutEffect(() => {
    const before = prev.current
    const listHidden = onePane && selected != null
    const detailHidden = onePane && selected == null
    prev.current = { listHidden, detailHidden, selected }
    const reselected = selected?.type !== before.selected?.type || selected?.id !== before.selected?.id
    if (panes && selected != null) {
      const keys = drawnRowKeys(panes)
      if (keys.includes(contactRowKey(selected))) rowOrder.current = keys
      else if (reselected) rowOrder.current = []
    }
    // 행도 단추도 없는 목록(빈 그룹·불러오는 중·오류)이면 늘 있는 검색 칸으로. 터치 기기는 화면 키보드가 목록을 가려 두지 않는다.
    const focusReturnRow = (list: HTMLElement, last: ContactSelection | null) => {
      const searchBox = coarse ? null : document.querySelector<HTMLElement>('[data-testid="contact-search"]')
      const target = returnRowTarget(list, last, rowOrder.current) ?? searchBox
      target?.focus()
    }
    if (panes && listHidden && !before.listHidden) {
      // 없는 연락처 안내의 「목록으로」도 좁아지면 빠진다 — 거기 있던 초점도 같은 이름의 위 단추로 잇는다.
      const listHadFocus = panes.querySelector('[data-testid="contact-list"]')?.contains(document.activeElement)
      if (listHadFocus || (detailHadFocus.current && focusLostOrDetached()))
        panes.querySelector<HTMLElement>('[data-testid="contact-back-to-list"]')?.focus()
    }
    if (panes && detailHidden && !before.detailHidden && detailHadFocus.current && !skipReturn.current) {
      // 닫히기를 기다리는 사이(popstate) 사용자가 다른 곳으로 옮겼으면 빼앗지 않는다.
      const detail = panes.querySelector('[data-testid="contact-detail"]')
      if (focusLostOrDetached() || detail?.contains(document.activeElement)) focusReturnRow(panes, before.selected)
    }
    // 넓어지면 「목록으로」가 빠진다 — 도움말 닫기(?·Esc·⌘K)는 초점을 옮기지 않고도 폭을 넓힌다. 상세에 초점이 살아 있으면 그대로 둔다.
    // 창이 휴대폰 배치로 좁아져도 「목록으로」가 빠진다 — 이때 목록은 여전히 숨어 있어, 같은 일을 하는 상세 헤더의 ‹ 로 잇는다.
    if (panes && !onePane && before.listHidden && selected != null && detailHadFocus.current && focusLostOrDetached()) {
      if (isMobile) panes.querySelector<HTMLElement>('[data-testid="contact-back"] button')?.focus()
      else focusReturnRow(panes, selected)
    }
    // 선택이 닫히거나 바뀌면 건너뛰기 표시를 버린다 — 남으면 나중의 상관없는 닫힘을 삼킨다.
    if (selected == null || reselected) skipReturn.current = false
    if (selected == null) detailHadFocus.current = false
  })

  // Safari 는 눌러도 단추에 초점을 주지 않아(있던 초점만 뗀다) 위의 추적으로는 알 수 없다 — 누른 사실을 직접 적는다.
  const markReturn = useCallback((closed: boolean) => {
    if (closed) detailHadFocus.current = true
  }, [])
  const skipNextReturn = useCallback((closed: boolean) => {
    skipReturn.current = closed
  }, [])
  return { markReturn, skipNextReturn }
}

export function ContactsPage() {
  const [params, setParams] = useSearchParams()
  // 목록 필터 읽기는 첫 진입 미리 요청과 같은 함수(WP-3217) — 쿼리 키가 같아야 미리 받은 목록을 그대로 쓴다
  const { search, type, organizations, title } = readContactsListFilters(params)
  const groupParam = params.get('group')
  const groupId = parseGroupId(groupParam)
  // WP-3567: 목록 조건이 바뀌면 목록이 기억한 초점을 잊는다.
  // 주소에서 읽은 자리에서 만든다 — 아래에서 만들면 React Compiler 가 organizations 를 뒤에 바뀔 수 있는 값으로 봐 메모를 버린다.
  const listScope = contactListScope(groupId, type, search, organizations, title)
  // WP-3320: 보기 전환(이름순·소속별)은 외부 보기에만 있고, 고른 값은 사용자·워크스페이스별로 남는다.
  const { user, activeTenant } = useAuth()
  const externalView = isExternalView(groupId, type)
  const tenantId = activeTenant?.tenantId ?? null
  const [savedSort, setSavedSort] = useState<ContactSort>(() => (user ? readContactSort(user.id, tenantId) : 'name'))
  const sort = effectiveContactSort(groupId, type, savedSort)
  const changeSort = (next: ContactSort): void => {
    setSavedSort(next)
    if (user) writeContactSort(user.id, tenantId, next)
  }
  // 소속 칩 — 외부 보기, 또는 주소에 소속이 걸린 보기. 그룹 보기는 그룹 안에서만 거르므로 두지 않는다.
  const showOrganizationChip = groupId == null && (type === 'EXTERNAL' || organizations.length > 0)
  const facets = useContactFacets(showOrganizationChip)
  // 칩의 값·옵션은 주소가 바뀔 때만 새로 만든다 — 렌더마다 새 객체면 useFacetToggle 의 낙관 상태가 되돌아가 연달아 고른 첫 값을 잃는다.
  const organizationKey = JSON.stringify(organizations)
  const filterValue = useMemo(() => ({ organization: JSON.parse(organizationKey) as string[] }), [organizationKey])
  const organizationFacets = useMemo(
    () => [organizationFacet(facets.data?.organizationCounts, filterValue.organization)],
    [facets.data, filterValue],
  )

  const isMobile = useIsMobile()
  // 데스크톱에서 도움말·AI 패널로 본문이 좁으면 목록·상세 중 한 칸만 보인다(WP-3661). 창 폭이 아닌 두 칸을 감싼 요소를 잰다 —
  // 칸 자체를 재면 배치가 바뀔 때 폭도 바뀌어 왔다 갔다 한다. 아직 못 쟀으면 두 칸, 휴대폰 배치는 그대로 둔다.
  const [panesEl, setPanesEl] = useState<HTMLDivElement | null>(null)
  const narrowPanes = useNarrowWidth(panesEl, CONTACTS_ONE_PANE_WIDTH)
  const onePane = !isMobile && narrowPanes === true

  // 열린 연락처 = URL ?contact(상태의 단일 원천, WP-206). 행 클릭은 push → 시스템 뒤로가기가 상세만 닫는다.
  // 필터(q·type·소속·직책·그룹) 변경은 그 navigate(ContactSidebar.patch·writeQuery·leaveGroup)가 contact 를 함께 지운다 —
  // 같은 히스토리 항목에서 처리해 리셋 이펙트 경합·이중 항목이 없다. 그룹 보기의 검색어 변경만 예외로 상세를 둔다(WP-999 — writeQuery).
  // 한 칸 배치에서는 목록이 숨어 있어, 이슈의 사람 카드·전체 검색으로 바로 들어온 상세도 닫으면 출발 화면이 아니라 목록이 보여야 한다(WP-3661).
  const contactParam = useHistoryParam('contact', { unmarkedClose: onePane ? 'replace' : 'back' })
  const selected = decodeContactParam(contactParam.value)
  // 행을 고르는 순간 남은 검색 debounce 를 접는 신호(WP-1948) — 300ms 안에 고르면 예약돼 있던 q 쓰기가
  // writeQuery 로 방금 연 상세(?contact)를 지운다. 접으면 입력칸 draft 도 URL q 로 되돌아간다.
  const [searchCancel, setSearchCancel] = useState(0)
  const selectContact = (sel: ContactSelection) => {
    setSearchCancel((n) => n + 1)
    contactParam.open(encodeContactParam(sel))
  }
  // 행에 넘기는 안정된 선택 콜백(WP-1948) — 렌더마다 새 함수를 주면 ContactRow memo 가 무력해진다.
  // 최신 selectContact 는 useLatest 의 ref 로 들고, 콜백 자체는 한 번만 만든다.
  const selectContactRef = useLatest(selectContact)
  const selectRow = useCallback((sel: ContactSelection) => selectContactRef.current(sel), [selectContactRef])
  // 모바일: 상세가 열려 있으면 하단 탭바를 숨긴다(WP-125).
  useHideTabBar(selected != null)
  const [createOpen, setCreateOpen] = useState(false)
  const paneFocus = useOnePaneFocus(panesEl, onePane, isMobile, selected)
  // 모바일에서 상세가 열리면 목록 헤더("연락처"·＋·☰·🔔) 대신 상세 헤더 한 줄만 둔다(U1-1).
  const showListChrome = !(isMobile && selected != null)

  // 좁은 폭 상단 바 제목 표시(WP-3070) — 본문 이름 제목(h2)이 화면에 있는 동안만 감춘다.
  // 제목이 그려지지 않는 분기(불러오는 중·오류·없음)에서는 상단 바 제목이 「어느 연락처인지」를 맡는다(리뷰 1),
  // 본문 제목이 스크롤로 화면 밖에 나가면 다시 보여 준다(리뷰 2 — 메일 상세와 같은 장치).
  const [detailTitleEl, setDetailTitleEl] = useState<HTMLHeadingElement | null>(null)
  // isMobile 을 함께 넘긴다 — 폭이 바뀌면 스크롤 조상이 갈릴 수 있어 관찰을 다시 걸어야 한다(리뷰 후속 2).
  const detailTitleInView = useDetailTitleInView(detailTitleEl, isMobile)
  // 감추는 조건: 본문 제목이 실제로 붙어 있고 화면에 있는 동안만 — 그 밖에는 상단 바 제목을 켠다(titleVisible=true).
  const hideBarTitle = detailTitleEl != null && detailTitleInView

  // q 갱신 — 통합 목록은 바뀐 목록에 없는 상세가 남지 않게 열린 상세(?contact)도 같은 항목에서 닫는다(WP-206).
  // 그룹 보기는 검색어가 바뀌어도 상세를 그대로 둔다(WP-999) — 그 검색은 서버가 그 그룹과 하위 조직에서 다시 찾는데(WP-1000),
  // 보던 사람이 새 결과에서 빠져도 그 사람을 두고 같은 조직의 다른 사람을 찾을 수 있게. 그룹 여부는 렌더 시점 값이 아닌 prev 로 본다(같은 틱의 범위 해제와 경합하지 않게).
  // 공백만 친 입력을 빈 검색어로 보는 것·q 가 그대로면 쓰지 않는 것은 useSearchDraft 가 맡는다.
  const writeQuery = (q: string) =>
    setParams(
      (prev) => {
        const sp = new URLSearchParams(prev)
        if (parseGroupId(sp.get('group')) == null) sp.delete('contact')
        setOrDeleteQuery(sp, q)
        return sp
      },
      { replace: true },
    )
  // 그룹 보기 떠나기 — 범위 칩 ×·「전체에서 찾기」(그룹만 풀고 검색어는 남겨 전체에서 같은 말로 찾는다)와
  // 보던 그룹(또는 조상)이 삭제됐을 때 통합 목록 복귀가 같은 동작이다. 열린 상세도 함께 닫는다.
  // typed 를 주면 검색 칸의 값을 같은 이동에서 q 로 쓴다(WP-3669) — 남은 debounce 가 뒤늦게 q 를 쓰면 목록이 한 번 더 바뀌어 초점 예약이 버려진다.
  const leaveGroup = (typed?: string) =>
    setParams(
      (prev) => {
        const sp = new URLSearchParams(prev)
        sp.delete('group')
        sp.delete('contact')
        // 공백뿐이면 빈 검색어로 본다(useSearchDraft 와 같은 규칙).
        if (typed != null) setOrDeleteQuery(sp, typed.trim() ? typed : '')
        return sp
      },
      { replace: true },
    )

  // 목록이 0건이 되며 초점 있던 행이 사라졌을 때 돌아갈 검색 칸(WP-3567).
  const searchInputRef = useRef<HTMLInputElement>(null)

  // 소속 칩 변경 — 반복 파라미터로 쓴다(쉼표가 든 소속이 쪼개지지 않게). 바뀐 목록에 없는 상세가 남지 않게 함께 닫는다.
  const changeOrganizations = (next: FilterValue): void =>
    setParams(
      (prev) => {
        const sp = new URLSearchParams(prev)
        sp.delete('organization')
        for (const o of next.organization ?? []) sp.append('organization', String(o))
        sp.delete('contact')
        return sp
      },
      { replace: true },
    )

  // 그룹 보기의 검색은 GroupContactView 가 소속 멤버 안에서 거른다 — 통합 목록 조회는 쓰지 않으니 끈다.
  const contactsQuery = useContacts(search, type, organizations, title, {
    enabled: groupId == null,
    sort,
    // 검색어가 외부 연락처의 소속·직책에도 맞게 한다 — 외부 보기뿐 아니라 전체·즐겨찾기의 외부 행에도 적용되고 멤버는 이름·이메일만이다.
    matchProfile: true,
  })
  // 오류 화면은 첫 페이지 실패만(failedWithoutData) — LoadMoreFooter 참조. 다시 시도 중(pending)에도 안내를 남긴다(WP-1820).
  const { data, isLoading, hasNextPage } = contactsQuery
  const reserveFirstRow = useFirstRowFocus(listScope, data)
  // 목록 스크롤 요소 — 무한 스크롤 sentinel 의 root(WP-182). 콜백 ref 라 마운트 후 재부착된다.
  const [listScrollEl, setListScrollEl] = useState<HTMLDivElement | null>(null)

  // 이름이 커서 키라 받는 사이 개명되면 같은 연락처가 두 페이지에 온다 — 행 key 와 같은 규칙으로 한 번만(WP-2898)
  const items = flattenUniqueCursorPages(data?.pages, contactRowKey)
  // WP-3320: 소속별 보기 — 접은 소속(null = 「소속 없음」)은 화면에만 두고 저장하지 않는다.
  const grouped = sort === 'organization'
  // 접힘은 그때의 검색어·소속·직책 조건에만 붙는다 — 조건을 바꾸면 펼쳐 보여 결과가 접힌 제목 뒤에 숨지 않는다.
  const collapseKey = JSON.stringify([search.trim(), organizations, title])
  const [collapsedFor, setCollapsedFor] = useState<{ key: string; set: ReadonlySet<string | null> } | null>(null)
  const collapsed: ReadonlySet<string | null> = collapsedFor?.key === collapseKey ? collapsedFor.set : new Set()
  const toggleCollapsed = (organization: string | null): void => {
    const next = new Set(collapsed)
    if (!next.delete(organization)) next.add(organization)
    setCollapsedFor({ key: collapseKey, set: next })
  }
  const groups = grouped ? groupByOrganization(items) : []
  // 인원 수는 서버의 소속 전체 수라 검색어·직책으로 좁힌 목록에는 붙이지 않는다.
  const showGroupCount = search.trim() === '' && title === ''
  // WP-3567: 초점 있던 행이 빠지면(즐겨찾기 해제 등) 같은 자리 행의 이름 단추로, 통합 목록이 0건이면 검색 칸으로 잇는다.
  // 빈 안내의 단추는 검색 칸으로 끌고 가지 않고 누를 때 갈 곳을 정한다(moveFocusBeforeClear·showAllContacts).
  const listEmpty = groupId == null && data != null && items.length === 0
  // 터치 기기는 검색 칸에 초점을 주면 화면 키보드가 빈 안내를 가려, 빈 안내의 단추로 보낸다.
  const coarse = useIsCoarsePointer()
  // 실패 안내의 「다시 시도」를 눌러 0건이 온 것이면 옮기지 않는다 — 안내(LoadErrorState)가 스스로 빈 안내의 단추로 옮긴다.
  const emptyListFallback = useCallback((lost: HTMLElement) => {
    if (!listEmpty || lost.matches('[data-load-error-retry]')) return null
    return coarse ? emptyActionButton() : searchInputRef.current
  }, [listEmpty, coarse])
  const setRescueList = useListFocusRescue(data, emptyListFallback, '[data-contact-row]', contactRowName, true, listScope)

  const renderRow = (c: ContactSummary) => (
    <ContactRow
      key={contactRowKey(c)}
      c={c}
      active={selected?.type === c.type && selected?.id === c.id}
      grouped={grouped}
      onSelect={selectRow}
    />
  )

  // WP-2875: 삭제 확인 뒤 초점 복귀. 확인 창이 닫히는 순간 Radix 가 아직 살아 있는 삭제 단추로 초점을 돌리고,
  // 삭제 성공 뒤 상세가 닫히며 그 단추가 사라져 초점이 BODY 로 떨어진다 — 상세를 닫은 뒤 초점이 사라졌을 때만
  // 인접 행(다음 → 이전) → 검색 칸 → 「새 외부 연락처」 로 옮긴다. 목록 갱신 지연을 위해 50ms 간격 최대 8회 다시 확인한다.
  const deleteFocusTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  // 화면을 떠나면 남은 타이머를 정리한다(언마운트 뒤 focus 호출 방지).
  useEffect(
    () => () => {
      if (deleteFocusTimer.current != null) clearTimeout(deleteFocusTimer.current)
    },
    [],
  )
  // 확인 시점의 렌더를 붙잡은 처리기라 최신 선택은 ref 로 본다 — 삭제를 기다리는 사이 다른 연락처를 열었으면 그 상세의 초점을 빼앗지 않는다.
  const latestSelected = useLatest(selected)
  const handleContactDeleted = (): void => {
    const deleted = selected
    // 접힌 소속의 행은 화면에 없으니 건너뛴다. 지운 행은 자리를 알아야 하므로 접혀 있어도 남긴다(WP-3320).
    const reachable = items.filter(
      (c) => !grouped || !collapsed.has(organizationOf(c)) || (c.type === deleted?.type && c.id === deleted.id),
    )
    // 그룹 보기는 통합 목록(items)이 아니라 구성원 행을 그린다 — 그려진 행에서 이웃을 고른다(WP-3661 리뷰 후속).
    const keys = groupId != null && panesEl ? drawnRowKeys(panesEl) : reachable.map(contactRowKey)
    const next = deleted ? contactNeighbors(keys, contactRowKey(deleted))[0] : undefined
    // 삭제로 닫힐 때 초점은 아래에서 인접 행으로 보낸다 — 한 칸 배치의 「방금 본 행」 복귀는 건너뛴다(WP-3661).
    paneFocus.skipNextReturn(contactParam.close())
    if (deleteFocusTimer.current != null) clearTimeout(deleteFocusTimer.current)
    let waits = 0
    let tries = 0
    let held = 0
    let placed: HTMLElement | null = null
    const retry = (): void => {
      deleteFocusTimer.current = setTimeout(attempt, 50)
    }
    const attempt = (): void => {
      deleteFocusTimer.current = null
      const now = latestSelected.current
      // 삭제를 기다리는 사이 다른 연락처를 열었으면 그 상세의 초점을 빼앗지 않는다.
      if (now != null && (deleted == null || now.type !== deleted.type || now.id !== deleted.id)) return
      // 상세가 아직 닫히지 않았으면(모바일은 popstate 로 늦게 닫힌다) 목록이 숨어 옮길 곳이 없다 — 닫힐 때까지 기다린다.
      if (now != null) {
        if (++waits < DELETE_FOCUS_MAX_WAITS) retry()
        return
      }
      // 옮긴 자리에 초점이 그대로면 몇 번 더 지켜본 뒤 끝낸다 — 닫히는 확인 창(Radix)이 늦게 트리거로 초점을 돌려도 다시 잡는다.
      if (placed != null && document.activeElement === placed) {
        if (++held < DELETE_FOCUS_HOLD_CHECKS) retry()
        return
      }
      // 본문·끊긴 요소(공용 focusLostOrDetached)에 더해, 사라질 상세 칸 안·닫히는 확인 창 안도 잃은 것으로 본다.
      const lost =
        focusLostOrDetached() ||
        document.activeElement?.closest('[data-testid="contact-detail"], [role="alertdialog"][data-state="closed"]') != null
      // 사용자가 그사이 다른 곳(검색 칸 등)을 눌러 초점이 살아 있으면 빼앗지 않는다.
      if (!lost) return
      // 인접 행이 그려졌으면 그 행. 인접 행이 없거나 마지막 회차면 검색 칸 → 「새 외부 연락처」 도 차례로 시도한다.
      // 같은 test id 가 화면 폭에 따라 여럿(숨은 것 포함)일 수 있어 모두 차례로 시도해 실제로 초점을 받은 것에서 멈춘다.
      const row = next != null ? drawnRowTarget(document, next) : null
      const fallbacks =
        next == null || tries >= DELETE_FOCUS_MAX_TRIES - 1
          ? [
              ...document.querySelectorAll<HTMLElement>('[data-testid="contact-search"]'),
              ...document.querySelectorAll<HTMLElement>('[data-testid="contact-create"]'),
            ]
          : []
      for (const target of row ? [row, ...fallbacks] : fallbacks) {
        target.focus()
        if (document.activeElement === target) {
          placed = target
          held = 0
          retry()
          return
        }
      }
      if (++tries < DELETE_FOCUS_MAX_TRIES) retry()
    }
    retry()
  }

  // 0건일 때 검색·소속·직책 조건이 하나라도 있으면 「검색 결과 없음」, 없으면 진짜 빈 목록(WP-1869).
  // 검색어 앞뒤 공백은 보이는 문구·판정에서 뺀다(useSearchDraft 는 q 의 앞뒤 공백을 그대로 둔다 — 그룹 보기 문구와 같게).
  const shownQuery = search.trim()
  const hasFilter = organizations.length > 0 || title !== ''
  const searching = shownQuery !== '' || hasFilter
  // 「검색어 지우기」·「필터 지우기」는 누르면 사라지는 단추라, 초점이 body 로 떨어지지 않게 검색 칸으로 먼저 옮긴다(WP-3320·WP-3567).
  // 터치 기기는 화면 키보드가 돌아온 목록을 가려, 검색 칸 대신 목록이 온 뒤 첫 행으로 간다.
  // ref 대신 test id 로 찾는다 — 빈 안내에 객체로 넘기는 처리기가 ref 를 읽으면 react-hooks/refs 가 렌더 중 읽기로 본다.
  const moveFocusBeforeClear = (): void => {
    const searchBox = document.querySelector<HTMLElement>('[data-testid="contact-search"]')
    if (coarse) {
      // 치던 중이면 단추를 눌러도 초점이 검색 칸에 남는 브라우저가 있다 — 떼어야 키보드가 내려가고 예약도 버려지지 않는다.
      searchBox?.blur()
      reserveFirstRow()
    } else searchBox?.focus()
  }
  // 범위 칩 ×·「전체에서 찾기」·없는 그룹(404) 안내의 「전체 연락처 보기」(WP-3669) — 누른 단추가 그룹 범위와 함께 사라져 초점이 body 로 떨어지므로 「검색어 지우기」와 같이 먼저 옮긴다.
  // 검색어는 남긴다 — debounce 중인 입력까지 바로 q 로 써서, 뒤늦은 쓰기는 같은 값이라 버려진다.
  const searchAllFromGroup = (): void => {
    const typed = document.querySelector<HTMLInputElement>('[data-testid="contact-search"]')?.value
    moveFocusBeforeClear()
    leaveGroup(typed)
  }
  // 검색어 지우기 — URL 의 q 만 writeQuery 로 지운다(통합 목록이라 열린 상세도 같은 항목에서 닫힌다, WP-1869).
  // 입력칸 draft 는 ContactSearchInput 안의 useSearchDraft 가 바깥 변경(내가 쓴 값이 아님)으로 보고 바로 비운다(WP-1948).
  // 남은 검색 debounce 도 접는다.
  const clearSearch = (): void => {
    moveFocusBeforeClear()
    setSearchCancel((n) => n + 1)
    writeQuery('')
  }
  // 필터 지우기(WP-3320) — 검색어·소속·직책을 모두 풀고(보기는 유지) 열린 상세도 닫는다. 필터 줄과 빈 결과가 같이 쓴다.
  // 남은 검색 debounce 도 접는다 — 접지 않으면 예약된 q 쓰기가 지운 검색어를 되살린다.
  const clearFilters = (): void => {
    moveFocusBeforeClear()
    setSearchCancel((n) => n + 1)
    setParams(
      (prev) => {
        const sp = new URLSearchParams(prev)
        sp.delete('q')
        sp.delete('organization')
        sp.delete('title')
        sp.delete('contact')
        return sp
      },
      { replace: true },
    )
  }

  // 복구 버튼 — 걸린 조건에 해당하는 것만 둔다. 둘 다면 검색어 지우기가 앞, 필터 지우기가 옆(WP-1869).
  const clearAction = shownQuery !== '' ? { label: '검색어 지우기', onClick: clearSearch, testId: 'contact-empty-clear-search' } : undefined
  const resetAction = hasFilter ? { label: '필터 지우기', onClick: clearFilters, testId: 'contact-empty-reset-filters' } : undefined

  // 즐겨찾기 빈 상태의 「전체 연락처 보기」 — 타입만 풀어 전체(ALL) 목록으로 돌아간다(WP-2467). 검색·소속·직책 조건은 없는 분기에서만 쓴다.
  // 누른 단추가 사라지므로 전체 목록이 오면 첫 행으로 옮기도록 예약한다(WP-3567).
  // 치던 검색어의 남은 debounce 도 접는다 — 늦게 쓰이면 전체 대신 검색 결과가 보이고 예약도 버려진다.
  const showAllContacts = (): void => {
    reserveFirstRow()
    setSearchCancel((n) => n + 1)
    setParams(
      (prev) => {
        const sp = new URLSearchParams(prev)
        sp.delete('type')
        sp.delete('contact')
        return sp
      },
      { replace: true },
    )
  }
  // 검색 조건이 없는 빈 상태의 설명·다음 행동(WP-2467, DS 06 §B 「빈 상태는 항상 생산적인 액션을 포함한다」) —
  // 즐겨찾기는 채우는 법 + 전체 보기, 전체 0건은 이유 + 헤더와 같은 「새 외부 연락처」.
  const plainEmptyDescription =
    type === 'FAVORITE'
      ? '연락처의 별 아이콘을 누르면 즐겨찾기에 모아집니다'
      : type === 'EXTERNAL'
        ? '외부 연락처를 추가하면 여기에 표시됩니다'
        : '구성원이 추가되면 여기에 표시됩니다'
  // 모바일에서는 목록 행의 별이 눌리지 않고 상세의 별로 추가하므로(WP-237) 「목록에서」 대신 「연락처의」라고 쓴다.
  // 멤버 보기는 외부 연락처를 만들어도 채워지지 않아 「전체 연락처 보기」로 돌려보낸다(최종 리뷰).
  const plainEmptyAction =
    type === 'FAVORITE' || type === 'MEMBER'
      ? { label: '전체 연락처 보기', onClick: showAllContacts, testId: 'contact-empty-show-all' }
      : { label: '새 외부 연락처', onClick: () => setCreateOpen(true), testId: 'contact-empty-create' }

  // 그룹 보기의 위치 — 데스크톱 헤더 브레드크럼, 모바일 「‹ 그룹 이름」 헤더의 ‹ 대체 경로(WP-977).
  const groupLocation = useGroupLocation(groupId, params)
  // ‹ = 기록상 뒤로(시스템 뒤로와 같은 곳). 링크로 바로 들어와 기록이 없을 때만 상위 조직으로(§B-1 「모바일 헤더와 ‹」).
  const groupBack = useMobileBack(groupLocation.parentUrl)

  // 모바일 상세 헤더 제목 = 열린 연락처 이름(채팅·노트와 같은 "‹ 항목 이름" 규칙).
  const { name: detailName, groupName } = useContactsScreenContext({
    q: search,
    type,
    organizations,
    title,
    groupId,
    selected,
    items,
    listLoaded: data != null,
    hasMore: !!hasNextPage,
  })

  // 범위 칩·검색 안내에 쓰는 그룹 이름 — 트리를 받기 전에는 「그룹」.
  const scopeName = groupName ?? '그룹'

  return (
    <>
      <Page>
        {/* 전폭 헤더 — 연락처 제목 + 새 외부 연락처 버튼(그룹·일반 공통). 모바일 상세가 열리면 숨김 — 상세 헤더 한 줄만(U1-1) */}
        {showListChrome && isMobile && groupId != null ? (
          // 모바일 그룹 보기 — 「‹ 그룹 이름」 한 줄(경로 전체는 넣지 않는다, §B-1). 우측은 목록 헤더와 같은 ＋·☰.
          <MobileDetailBar
            data-testid="contact-group-header"
            title={groupName ?? '그룹'}
            onBack={groupBack}
            // /contacts 는 탭 루트라 하단 탭바의 ✦ 가 남는다 — 헤더에 또 그리지 않는다.
            showAi={false}
            trailing={
              <>
                <HeaderIconAction label="새 외부 연락처" data-testid="contact-create" onClick={() => setCreateOpen(true)}><Plus /></HeaderIconAction>
                <MobileSidebarSheetTrigger />
              </>
            }
          />
        ) : showListChrome && (
          <Page.Header
            // 그룹 보기면 경로가 곧 제목 — 제목 자리(leading)에 브레드크럼을 두고 title 은 비운다(§B-1). 경로를 아직 모르면 예전 제목.
            title={groupLocation.items ? undefined : '연락처'}
            srTitle={groupName ?? undefined}
            leadingGrow
            leading={groupLocation.items && <Breadcrumb items={groupLocation.items} aria-label="조직 경로" data-testid="contact-breadcrumb" />}
            actions={
              <>
                {/* 헤더 주 액션 — size 미지정(default). 04-components §E 규정(#744/#747). */}
                <Button data-testid="contact-create" onClick={() => setCreateOpen(true)}>
                  새 외부 연락처
                </Button>
              </>
            }
            // 모바일: ＋ 를 인라인 아이콘으로(⋯ 없음) — testid 를 공유하므로 actions 는 모바일에서 렌더되지 않게 null.
            mobilePrimaryAction={
              <>
                <HeaderIconAction label="새 외부 연락처" data-testid="contact-create" onClick={() => setCreateOpen(true)}><Plus /></HeaderIconAction>
              </>
            }
            mobileActions={null}
          />
        )}
        {/* 본문 — 목록·상세 마스터-디테일이라 스크롤·여백은 각 칸이 소유(padded=false), 행은 px-4 페이지 여백. */}
        <Page.Body padded={false}>
          {/* 결과 안내(WP-1943, SC 4.1.3) — live region 은 바뀌기 전에 이미 있어야 읽히므로 분기 밖에 늘 두고,
              좁은 화면에서 display:none 이 되는 목록 칸이 아닌 Body 직속에 둔다. */}
          <ContactResultStatus
            groupId={groupId}
            search={search}
            shownQuery={shownQuery}
            type={type}
            organizations={organizations}
            title={title}
            searching={searching}
            itemCount={items.length}
            hasNextPage={!!hasNextPage}
            listReady={contactsQuery.isSuccess && !contactsQuery.isFetching}
          />
          {/* 두 칸을 감싼 요소 — 이 폭으로 한 칸 배치를 정한다(WP-3661). */}
          <div ref={setPanesEl} data-testid="contact-panes" className="flex min-h-0 min-w-0 flex-1">
            {/* 목록 (마스터) — 좁은 화면 + 선택 시 숨김 */}
            <div
              // 0건이 돼도 남는 칸에 단다 — 행만 담은 목록에 달면 마지막 행과 함께 사라진다(WP-3567).
              ref={setRescueList}
              className={cn(
                // 우측 구분선은 목록·상세가 나란히 있는 데스크톱(lg+)에서만 — 모바일 전체폭 목록 끝에 선이 남지 않게(U3-R14).
                'flex min-w-0 flex-1 flex-col',
                // 한 칸일 때는 옆 칸이 없어 구분선을 두지 않는다(WP-3661).
                !onePane && 'lg:border-r',
                selected != null && (onePane ? 'hidden' : 'hidden lg:flex'),
              )}
              data-testid="contact-list"
            >
              {/* 스크린리더 헤딩 탐색용 숨은 구역 제목(WP-1889) — 목록 칸을 h2 로 알린다(보이는 제목은 따로 없음). */}
              <h2 className="sr-only">연락처 목록</h2>
              {/* 목록 위 필터 줄(WP-1355) — 키워드(→ q) 다음에 그룹 범위 칩. 데스크톱·모바일 같은 줄이 폭에 맞춰 한 줄/두 줄로 바뀐다(돋보기 없음).
                  실제 찾는 범위(WP-3320): 외부 보기는 이름·이메일·소속·직책, 멤버 보기는 이름·이메일. 전체·즐겨찾기는 이름·이메일에 더해
                  외부 연락처 행만 소속·직책도 맞는다(자리표시는 「이름·이메일」). 그룹 보기는 서버의 그룹 구성원 검색이라
                  이름·이메일·직책(외부 연락처는 소속까지)을 찾는다. */}
              {/* 모바일에서 상세가 열려도 필터 줄은 내리지 않는다(WP-1948) — 목록 칸 전체가 hidden 이라 보이지 않고,
                  내리면 검색 draft 가 사라져 상세를 열기 직전 친 글자가 입력칸에서 증발한다. 행을 고르면 남은 debounce 를
                  접어(searchCancel) 예약된 q 쓰기가 방금 연 상세를 닫지 않게 한다. */}
              <FilterLine
                data-testid="contact-filter-line"
                className="border-b px-4 py-2"
                keyword={
                  <ContactSearchInput
                    search={search}
                    groupId={groupId}
                    scopeName={scopeName}
                    onWrite={writeQuery}
                    cancelKey={searchCancel}
                    placeholder={externalView ? '이름·이메일·소속·직책' : '이름·이메일'}
                    inputRef={searchInputRef}
                  />
                }
                chips={
                  groupId != null ? (
                    <SearchScopeChip name={scopeName} onClear={searchAllFromGroup} className="max-w-48" />
                  ) : showOrganizationChip ? (
                    <QuickFilterBar
                      facets={organizationFacets}
                      value={filterValue}
                      onChange={changeOrganizations}
                      defaultChips={ORGANIZATION_CHIPS}
                    />
                  ) : undefined
                }
                end={
                  externalView ? (
                    <PeriodToggle aria-label="보기 방식" options={SORT_OPTIONS} value={sort} onChange={changeSort} />
                  ) : undefined
                }
                clear={
                  groupId == null && hasFilter ? (
                    <Button variant="ghost" size="sm" data-testid="contact-filter-clear" onClick={clearFilters}>
                      필터 지우기
                    </Button>
                  ) : undefined
                }
              />
              {groupId != null ? (
                <GroupContactView
                  groupId={groupId}
                  selected={selected}
                  onSelect={selectContact}
                  search={search}
                  onSearchAll={searchAllFromGroup}
                  // WP-1937 — 삭제된 그룹 주소(404) 안내의 「전체 연락처 보기」: 그룹 범위를 풀어 통합 목록으로 돌아간다.
                  onLeaveGroup={searchAllFromGroup}
                />
              ) : failedWithoutData(contactsQuery) ? (
                // 실패 먼저 — 다시 시도하면 status 가 pending 으로 돌아가 안내·초점을 잃는다(WP-881·WP-1820, lib/queryFailure).
                <LoadErrorState variant="inline" title="연락처를 불러오지 못했습니다" queries={[contactsQuery]} testId="contact-list-error" className="m-4" />
              ) : isLoading ? (
                <div className="p-6 text-sm text-muted-foreground">불러오는 중…</div>
              ) : items.length === 0 ? (
                // 빈 상태 — 검색·소속·직책 조건이 있으면 「검색 결과 없음」(연락처가 사라진 것처럼 읽히던 문제, WP-1869),
                // 없으면 첫 사용 빈 목록(즐겨찾기 모드는 전용 문구). design.md 2.2·2.5(empty vs no results).
                // 이 분기는 그룹 보기가 아닐 때만 렌더되므로 그룹 조건은 보지 않는다.
                // 목록 칸은 좌우 여백이 없어(Page.Body padded=false) 긴 검색어·버튼이 칸 끝에 붙지 않게 px-4 를 준다.
                <ListEmptyState
                  icon={searching ? SearchX : type === 'FAVORITE' ? Star : Users}
                  title={searching ? '검색 결과가 없습니다' : type === 'FAVORITE' ? '즐겨찾기한 연락처가 없습니다' : '연락처가 없습니다'}
                  description={
                    !searching
                      ? plainEmptyDescription
                      : shownQuery
                        ? `「${shownQuery}」에 맞는 연락처가 없습니다`
                        : '선택한 소속·직책 조건에 맞는 연락처가 없습니다'
                  }
                  action={searching ? (clearAction ?? resetAction) : plainEmptyAction}
                  secondaryAction={clearAction && resetAction}
                  testId="contact-empty"
                  className="px-4"
                />
              ) : (
                <div ref={setListScrollEl} className="flex-1 overflow-y-auto">
                  {/* WP-3179: 행만 담은 목록(role=list) — 더 불러오기 줄은 연락처가 아니라 항목 수에 섞이지 않게 목록 밖 형제로 둔다.
                      소속별 보기는 제목 줄(h3) + 소속마다 목록 하나(WP-3320). */}
                  {grouped ? (
                    groups.map((g) => {
                      const label = g.organization ?? '소속 없음'
                      const open = !collapsed.has(g.organization)
                      const Chevron = open ? ChevronDown : ChevronRight
                      const count = showGroupCount
                        ? facets.data?.organizationCounts?.find((o) => o.organization === g.organization)?.count
                        : undefined
                      return (
                        <div key={JSON.stringify(g.organization)}>
                          <h3>
                            <button
                              type="button"
                              aria-expanded={open}
                              onClick={() => toggleCollapsed(g.organization)}
                              className="flex w-full min-w-0 items-center gap-2 border-b px-4 py-2 text-left text-xs font-medium text-muted-foreground transition-colors hover:bg-accent/50"
                            >
                              <Chevron aria-hidden="true" className="size-3.5 shrink-0" />
                              <span className="min-w-0 truncate" title={label}>{label}</span>
                              {count != null && <span className="shrink-0 tabular-nums">{count}</span>}
                            </button>
                          </h3>
                          {open && (
                            <div role="list" aria-label={label}>
                              {g.items.map(renderRow)}
                            </div>
                          )}
                        </div>
                      )
                    })
                  ) : (
                    <div role="list" aria-label="연락처 목록">
                      {items.map(renderRow)}
                    </div>
                  )}
                  {/* WP-182: 끝에 닿으면 자동 로드 — 실패했을 때만 다시 시도 버튼. 소속을 모두 접어도 뒤 소속의 제목까지 닿게 계속 받는다. */}
                  <LoadMoreFooter query={contactsQuery} root={listScrollEl} data-testid="contact-load-more" />
                </div>
              )}
            </div>

            {/* 상세 (디테일) — 좁은 화면은 선택 시 전체폭. 상단 바는 고정하고 본문 래퍼만 스크롤되도록 flex-col + min-h-0 을 준다(WP-3088). */}
            <div
              className={cn(
                'flex min-h-0 min-w-0 flex-1 flex-col',
                selected == null && (onePane ? 'hidden' : 'hidden lg:flex'),
              )}
              data-testid="contact-detail"
            >
              {/* 모바일 상세 헤더 — ‹·연락처 이름·✦ 한 줄(탭바가 숨으므로 ✦ 포함). URL 이 탭 루트라 레이아웃 상세 분기 대신 직접 그린다. */}
              {/* 상세가 열렸을 때만 그린다 — 숨긴 채 늘 두면 그룹 보기 헤더의 ‹(mobile-back)와 testid 가 겹친다(WP-977). */}
              {/* 본문 상세 카드에 같은 이름 제목(h2)이 있고 그 제목이 화면에 있는 동안만 상단 제목을 감춘다 — 화면·보조기술에서 한 번만 읽히게(WP-3070).
                  본문 제목이 아직·더는 없으면(불러오는 중·오류·없음) 상단 제목이 그대로 보인다(리뷰 1), 스크롤로 본문 제목이 화면 밖에 나가면 다시 보인다(리뷰 2). */}
              {isMobile && selected != null && (
                <MobileDetailBar data-testid="contact-back" title={detailName} titleVisible={!hideBarTitle} onBack={contactParam.close} />
              )}
              {/* 한 칸 배치에서는 목록이 숨어 있어 돌아갈 단추를 둔다(WP-3661) — 휴대폰의 상세 헤더와 따로다. */}
              {onePane && selected != null && (
                <div className="shrink-0 border-b px-2 py-1">
                  <Button variant="ghost" size="sm" data-testid="contact-back-to-list" onClick={() => paneFocus.markReturn(contactParam.close())}>
                    <ChevronLeft />
                    목록으로
                  </Button>
                </div>
              )}
              {/* 좁은 폭·긴 메모 등에서 상세 본문만 스크롤되도록 독립 스크롤 컨테이너를 둔다(MobileDetailBar 는 상단 고정).
                  overflow-y-auto 를 가진 이 요소가 findScrollRoot 가 찾는 가장 가까운 스크롤 조상이 되어 본문 제목 교차 판정(useDetailTitleInView)과도 연동된다(WP-3088). */}
              <div data-testid="contact-detail-scroll" className="min-h-0 flex-1 overflow-y-auto">
                {/* 한 칸에서는 위의 「목록으로」가 있어 없는 연락처 안내의 같은 단추는 두지 않는다(WP-3661). */}
                <ContactDetailPanel selected={selected} onDeleted={handleContactDeleted} onClose={onePane ? undefined : contactParam.close} titleRef={setDetailTitleEl} />
              </div>
            </div>
          </div>
        </Page.Body>
      </Page>

      {/* 새 외부 연락처 생성 모달 */}
      <ExternalContactFormDialog open={createOpen} onOpenChange={setCreateOpen} contact={null} />
    </>
  )
}
