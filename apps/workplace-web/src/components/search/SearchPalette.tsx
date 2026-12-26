// 통합 검색 팔레트(WP-1353) — 화면 가운데 모달. 입력 + 앱 종류 탭 + 결과(종류 탭은 한 앱 20건씩, 「전체」는 앱별 3건 묶음).
// 상단 이슈 전용 펼침 검색(WP-1324)을 대체한다. 열릴 때마다 본문이 새로 마운트돼 탭=지금 앱·검색어=빈 값으로 시작한다.
// 다른 화면이 openSearchPalette({ q, app }) 로 열면 그 검색어·탭으로 시작한다(WP-1356, 드라이브 「드라이브 전체에서 찾기」).
// 휴대폰(lg 미만, WP-1354)에서는 같은 본문을 전체 화면으로 그린다 — 맨 위 입력 + 「취소」, 결과 목록을 터치로 밀면 키보드를 내린다.
// 히스토리는 데스크톱에서 쓰지 않고, 휴대폰은 호스트(SearchPaletteHost)가 항목 하나를 넣어 뒤로 가기로 닫히게 한다 —
// 그래서 결과로 이동할 때 그 항목이 남아 있으면 그 위에 쌓지 않고 대체한다(이동한 화면에서 뒤로 가면 검색 전 화면).
// 한글 조합 중(isComposing)에는 모든 키를 무시한다.
import { Search } from 'lucide-react'
import { Dialog as DialogPrimitive } from 'radix-ui'
import { type KeyboardEvent, useContext, useEffect, useId, useLayoutEffect, useRef, useState } from 'react'
import { useLocation, useNavigate } from 'react-router-dom'

import { useOptionalAssistant } from '@/components/ai/AIAssistantContext'
import { inertPageArea } from '@/components/ai/aiPanelSurface'
import { RawSheetContent, RawSheetRoot } from '@/components/mobile/RawSheetContent'
import { Dialog, DialogContent, DialogDescription, DialogPortal, DialogTitle } from '@/components/ui/dialog'
import { ChatSessionContext } from '@/hooks/chat-session-context'
import { useAiAvailable } from '@/hooks/useAiAvailable'
import { useDebounceValue } from '@/hooks/useDebounceValue'
import { useIsMobile } from '@/hooks/useIsMobile'
import { useNextPageRequest } from '@/hooks/useNextPageRequest'
import { chatLinkSessionId, withChatParam } from '@/lib/aiChatLink'
import { hasLiveStateMark } from '@/lib/historyParam'
import { isImeComposing } from '@/lib/imeKey'
import { revealInScrollX } from '@/lib/revealInScrollX'
import { SEARCH_QUERY_MAX_LENGTH } from '@/lib/searchLimits'
import { cn } from '@/lib/utils'

import { pushRecent } from './recentSearches'
import { RecentSearchList } from './RecentSearchList'
import { SearchAllResults } from './SearchAllResults'
import { currentAppFromPath, groupOrder, SEARCH_TABS, type SearchTabId, visibleSearchTabs } from './searchApps'
import { SearchKindResults } from './SearchKindResults'
import { SEARCH_PALETTE_HISTORY_KEY, type SearchPaletteSession } from './searchPaletteStore'
import type { SearchHit } from './searchProviders'
import { SearchResultRow } from './SearchResultRow'
import { allHasListbox, kindHasListbox, kindIsPaused, moveActive, newTabHint, SEARCH_DEBOUNCE_MS, searchResultAnnouncement } from './searchRules'
import { useSearchQueries } from './useSearchQueries'

interface Props {
  open: boolean
  onOpenChange: (open: boolean) => void
  /** 연 세션 — 처음 검색어·탭을 정하고, 세션이 바뀌면 본문을 새로 마운트한다. 없으면 빈 검색어·지금 앱 탭. */
  session?: SearchPaletteSession | null
  /**
   * 팔레트가 닫힌 뒤(휴대폰: 히스토리 항목을 걷어 낸 뒤) 할 일을 맡긴다 — 「AI에게 검색 요청하기」가 AI 시트를 여는 데 쓴다.
   * 걷어 내기(history.back)는 비동기라 그 전에 AI 시트가 자기 항목을 넣으면 함께 되돌려져 닫힌다. 없으면 바로 실행한다(데스크톱).
   */
  afterClose?: (fn: () => void) => void
}

/**
 * 팔레트 껍데기 — 대화상자(배경·Esc·포커스 순환)만 맡고 상태는 열릴 때마다 새로 만드는 본문에 둔다. 휴대폰은 전체 화면 껍데기.
 * non-modal 이라 Radix 가 포커스를 가두지(trapped)·바깥을 숨기지(aria-hidden) 않는다 — 대신 열린 동안 페이지 영역을 inert 로 만들어(아래 effect) Tab·보조기기가 딤 뒤로 새지 않게 한다.
 */
export function SearchPalette({ open, onOpenChange, session, afterClose }: Props) {
  const isMobile = useIsMobile()
  // 데스크톱 팔레트가 열린 동안 페이지 영역(AppRail·main)을 inert — non-modal 이라 Radix 가 해 주지 않는 포커스 가두기·바깥 숨기기를 대신한다(WP-2534).
  // Tab/Shift+Tab 이 흐린 페이지로 새거나 화면 낭독기가 딤 뒤를 읽고 누르는 것을 막는다. 포털(팔레트·딤 배경)·body 직속 상단 틀은 대상이 아니다.
  // 선례: useAiPanelAwareDialog·MailComposeDock. 닫힘·언마운트·휴대폰 전환 때 cleanup 으로 해제한다(셸이 바뀌면 새 셸 DOM 에 다시 건다).
  // 휴대폰은 화면 전체를 덮는 시트(RawSheetRoot)라 대상이 아니다.
  // 첫 그리기 뒤(rAF → 다음 태스크)로 미룬다 — 열기 클릭 안에서 걸면 inert 가 페이지 영역 전체의 스타일·접근성 트리를 다시 계산해 첫 열기가 ~55ms 느려졌다(운영 빌드·CPU 4x 측정).
  // 그 한 프레임 동안은 입력칸이 이미 포커스를 가진 채라 키 입력이 페이지로 새지 않는다. 그 전에 닫히면 거는 일 없이 정리만 한다.
  useEffect(() => {
    if (!open || isMobile) return
    let release: (() => void) | undefined
    let timer: ReturnType<typeof setTimeout> | undefined
    const frame = requestAnimationFrame(() => {
      timer = setTimeout(() => {
        release = inertPageArea()
      }, 0)
    })
    return () => {
      cancelAnimationFrame(frame)
      clearTimeout(timer)
      release?.()
    }
  }, [open, isMobile])
  // Esc — AI 패널의 전역 Esc 처리까지 닿지 않게 기본 동작을 막고(defaultPrevented) 검색만 닫는다. 조합 중 Esc 는 조합 취소 몫.
  const onEscapeKeyDown = (e: globalThis.KeyboardEvent) => {
    e.preventDefault()
    if (!e.isComposing) onOpenChange(false)
  }
  const body = (
    <>
      <DialogTitle className="sr-only">통합 검색</DialogTitle>
      <DialogDescription className="sr-only">대화·메일·작업·드라이브·노트·게시판·연락처를 앱 종류별로 찾습니다.</DialogDescription>
      <PaletteBody
        key={session?.id}
        initialQ={session?.q ?? ''}
        initialTab={session?.app ?? null}
        onClose={() => onOpenChange(false)}
        afterClose={afterClose ?? ((fn) => fn())}
        mobile={isMobile}
      />
    </>
  )
  if (isMobile) {
    return (
      <RawSheetRoot open={open} onOpenChange={onOpenChange}>
        <DialogPrimitive.Portal>
          {/* 원시 Content — ui/DialogContent 의 data-slot 이 붙으면 index.css 의 휴대폰 대화상자 규칙(탭바 위 가운데·키보드 열림 시 가운데·
              max-height·바깥 스크롤)이 전체 화면을 줄이고 옮긴다. 「채팅·이슈로 보내기」 전체 화면(SendToChatMobileFrame)과 같은 방식으로
              보이는 뷰포트(--vv-top·--vvh)에 붙여 키보드가 올라와도 입력·결과가 가려지지 않게 한다. 입력 autoFocus 를 막지 않는다(키보드). */}
          <RawSheetContent
            data-testid="global-search"
            onEscapeKeyDown={onEscapeKeyDown}
            className="fixed inset-x-0 top-[var(--vv-top,0px)] z-50 flex h-[var(--vvh,100dvh)] flex-col overflow-hidden bg-background pt-[env(safe-area-inset-top)] pb-[env(safe-area-inset-bottom)] outline-none [:root[data-keyboard-open]_&]:pb-0"
          >
            {body}
          </RawSheetContent>
        </DialogPrimitive.Portal>
      </RawSheetRoot>
    )
  }
  return (
    // modal={false} — modal 이면 Radix 가 열 때 body 에 pointer-events:none·스크롤 잠금 style·형제 aria-hidden 을 달아 문서 전체의
    // 스타일 재계산을 강제해 열기 클릭이 느렸다(INP ~280ms@4x, WP-2534). IssueSortMenu·AuditResultFilter(WP-2072)와 같은 원인·같은 수정이다.
    // modal 이 해 주던 것은 직접 채운다 — 딤 배경은 PaletteBackdrop, 스크린리더 모달 안내는 aria-modal="true",
    // 포커스·화면 낭독기가 딤 뒤 페이지로 새지 않게 하는 것은 위 effect 의 페이지 영역 inert, 바깥 누름 닫기는 non-modal 에서도 되는 Radix 기본 동작(딤 배경 pointerdown),
    // 포커스가 트리거로 새지 않게 하는 것은 onFocusOutside 차단과 SearchTrigger 의 mousedown 막기가 맡는다. (이 modal={false} 를 지우지 말 것 — 열기 비용 회귀.)
    <Dialog open={open} onOpenChange={onOpenChange} modal={false}>
      <PaletteBackdrop open={open} />
      <DialogContent
        data-testid="global-search"
        showCloseButton={false}
        // 새 이슈 창처럼 검색 중에도 남는 창이 팔레트 안 누름을 알아보는 표식(lib/searchDismiss, WP-3640).
        data-search-palette
        // 아래 모달 창(Dialog RemoveScroll)의 스크롤 잠금 리스너가 결과의 휠·터치 이동을 막지 않게 여기서 전파를 끊는다(WP-3640, WP-1380 과 같은 방식).
        onWheel={(e) => e.stopPropagation()}
        onTouchMove={(e) => e.stopPropagation()}
        // non-modal 은 Dialog 가 aria-modal 을 달지 않는다 — 호출부에서 직접 모달로 알린다.
        aria-modal="true"
        // 포커스가 바깥으로 옮겨 가도(트리거·딤 배경 등) 「바깥 상호작용」으로 닫지 않는다 — 포커스 트랩이 없는 대신 입력 포커스를 지킨다.
        onFocusOutside={(e) => e.preventDefault()}
        // 화면 가운데·폭 min(680px, 100vw-32px)·높이 약 60vh(내부 스크롤).
        className="flex h-[60vh] w-[min(680px,calc(100vw-2rem))] max-w-none flex-col gap-0 overflow-hidden p-0 sm:max-w-none"
        onEscapeKeyDown={onEscapeKeyDown}
      >
        {body}
      </DialogContent>
    </Dialog>
  )
}

/**
 * 데스크톱 팔레트의 딤 배경 — non-modal Dialog 는 DialogContent 가 오버레이를 그리지 않아 직접 그린다(WP-2534).
 * ui/dialog.tsx 의 DialogOverlay 와 같은 클래스·data-slot 이다 — 딤 색·애니메이션을 바꾸면 그쪽과 함께 고친다(ui/dialog 는 수정 금지라 복사해 둔다).
 * Radix Overlay 는 modal 일 때만 렌더돼 쓸 수 없어 일반 div 로 둔다. 같은 방식의 선례: components/ai/useAiPanelAwareDialog.tsx 의 non-modal 오버레이.
 * (전역 Radix 패치 WP-2531 이 들어오면 이 보정 묶음 — PaletteBackdrop·aria-modal·onFocusOutside·SearchTrigger mousedown — 을 걷어낼 수 있다.)
 * DialogPortal 이 열림에 맞춰 마운트하고 퇴장 애니메이션이 끝난 뒤 해제한다(data-state 는 Presence 가 읽는 값과 맞춘다).
 */
function PaletteBackdrop({ open }: { open: boolean }) {
  return (
    <DialogPortal>
      <div
        data-slot="dialog-overlay"
        data-state={open ? 'open' : 'closed'}
        aria-hidden
        // 딤 누름도 아래 창에는 팔레트에서 온 누름이다(WP-3640). pointer-events-auto — 아래 창이 모달이면 body 의
        // pointer-events:none 을 물려받아 누름이 딤을 지나 아래 창으로 빠진다.
        data-search-palette
        className="pointer-events-auto data-[state=open]:animate-in data-[state=closed]:animate-out data-[state=closed]:fade-out-0 data-[state=open]:fade-in-0 fixed inset-0 z-50 bg-black/50"
      />
    </DialogPortal>
  )
}

function PaletteBody({
  initialQ,
  initialTab,
  onClose,
  afterClose,
  mobile,
}: {
  /** 처음 검색어 — 바깥에서 검색어를 정해 연 경우(WP-1356). 보통은 빈 값. */
  initialQ: string
  /** 처음 탭 — 바깥에서 앱을 정해 연 경우. null 이면 지금 앱(없으면 전체). */
  initialTab: SearchTabId | null
  onClose: () => void
  /** 닫힌 뒤 할 일 맡기기 — Props.afterClose 참고. */
  afterClose: (fn: () => void) => void
  /** 휴대폰 전체 화면인가 — 「취소」 버튼·목록 터치 시 키보드 내리기. */
  mobile: boolean
}) {
  const location = useLocation()
  const navigate = useNavigate()
  const listId = useId()
  const inputRef = useRef<HTMLInputElement>(null)
  // 종류 탭 줄 — 고른 탭이 보이게 옆으로 밀 때 쓴다.
  const tabListRef = useRef<HTMLDivElement>(null)
  // 열 때의 현재 앱 — 탭 초기값과 「전체」 묶음 순서의 기준(열려 있는 동안 고정).
  const [current] = useState(() => currentAppFromPath(location.pathname))
  // AI 를 못 쓰면 「AI 대화」 탭·묶음도 뺀다(WP-1898) — 처음 탭과 「전체」 묶음 순서가 이 값에 달려 있어 useState 앞에서 읽는다.
  const aiAvailable = useAiAvailable()
  const tabs = visibleSearchTabs(aiAvailable)
  const [tab, setTab] = useState<SearchTabId>(() => {
    const first = initialTab ?? current ?? 'all'
    // 보이지 않는 탭(AI 대화)으로 열라고 해도 「전체」로 연다 — 없는 탭을 고른 채 조회하지 않게.
    return tabs.some((t) => t.id === first) ? first : 'all'
  })
  // 바깥에서 준 검색어도 입력 길이 상한을 지킨다 — 입력란 maxLength 는 타이핑에만 걸린다.
  const [q, setQ] = useState(() => initialQ.slice(0, SEARCH_QUERY_MAX_LENGTH))
  const [active, setActive] = useState(-1)
  const [order] = useState(() => groupOrder(current, aiAvailable))

  const ai = useOptionalAssistant()
  const chat = useContext(ChatSessionContext)
  // AI 표면 — AI 를 쓸 수 없는 사용자(앱 셸이 AI 시트를 그리지 않음)·비서 없는 워크스페이스·테스트에서는
  // 「AI에게 검색 요청하기」를 숨긴다. 공급자 컨텍스트는 늘 있어 훅 존재만으로는 판정할 수 없다(WP-1894).
  const canAskAi = aiAvailable && ai != null && chat != null

  const trimmed = q.trim()
  const term = useDebounceValue(trimmed, SEARCH_DEBOUNCE_MS)
  // 검색 가능 여부와 앱별 최소 길이 판정은 각 provider 의 isSearchable 에 있고, 어느 앱이든 보낼 만하면 결과 영역을 연다.
  const { kind, groups, visible, indexByKey, searchable, fetching } = useSearchQueries(tab, term, order)
  // 입력이 디바운스·응답보다 앞서 있으면 보이는 줄은 이전 검색어의 결과다 — 그동안 Enter 로 엉뚱한 곳을 열지 않게 막는다.
  const settled = term === trimmed && !fetching
  const showResults = searchable && trimmed.length > 0
  // 종류 탭의 다음 쪽 요청·끊김 판정(WP-3401) — ↓ 키와 결과 목록이 함께 쓴다. 탭·검색어가 바뀌면 요청 기억을 지운다.
  const { paused, requestNextPage } = useNextPageRequest(kind, `${tab}:${term}`)

  // 화면 읽기 프로그램용 결과 안내(WP-1753) — 보이는 결과·빈 문구와 같은 말을 sr-only status 로 알린다.
  // 자리 잡기 전(타이핑·디바운스·로딩 중)에는 빈 문구라 이전 검색어의 건수를 읽지 않는다.
  const isAll = tab === 'all'
  const tabLabel = SEARCH_TABS.find((t) => t.id === tab)?.label ?? ''
  const count = visible.length
  // 처음 그릴 때 이미 문구가 들어 있으면 live region 이 마운트된 채 채워져 읽히지 않는 리더가 많다(검색어를 채워 연 경우, WP-1356) —
  // 마운트 뒤에 채우도록 첫 렌더는 빈 문구로 둔다.
  const [mounted, setMounted] = useState(false)
  useEffect(() => {
    const t = setTimeout(() => setMounted(true), 0)
    return () => clearTimeout(t)
  }, [])
  const announcement = searchResultAnnouncement({
    showResults: showResults && mounted,
    // 첫 쪽이 끊겨 멈췄으면 아직 모르는 것이다 — 「맞는 것이 없습니다」로 읽지 않는다(끊김은 결과 목록이 알린다, WP-3401).
    settled: settled && (isAll || !kindIsPaused(kind)),
    tabLabel,
    isAll,
    count,
    more: !isAll && !!kind.hasNextPage,
    failed: isAll ? groups.some((g) => g.isError) : kind.isError,
    // 「전체」 탭의 멈춘 묶음은 여기서 읽는다(WP-3473). 종류 탭의 멈춤은 결과 목록이 알린다.
    paused: isAll && groups.some(kindIsPaused),
    term,
  })
  // 결과 컴포넌트가 role=listbox 를 실제로 그리는 조건과 같은 판정을 쓴다(전체: 로딩·묶음 실패도 그림, 종류: 줄이 있을 때만) —
  // 없는 id 를 aria-controls 로 가리키거나 팝업이 없는데 펼침으로 알리지 않게.
  const listboxId = `${listId}-list`
  const hasListbox = showResults && (isAll ? allHasListbox(groups) : kindHasListbox(kind, count))

  // 고른 줄이 보이게 스크롤(jsdom 에는 없어 optional).
  useEffect(() => {
    if (active >= 0) document.getElementById(`${listId}-${active}`)?.scrollIntoView?.({ block: 'nearest' })
  }, [active, listId])

  // 고른 탭이 탭 줄 안에 다 보이게(WP-1464) — 휴대폰에서 노트처럼 오른쪽 끝 탭으로 열면 줄이 맨 왼쪽에 머물러
  // 고른 탭이 화면 밖에 있었다. 열 때와 탭을 바꿀 때(Tab 키·「더 보기」) 줄의 scrollLeft 만 민다(칩 줄과 같은 도우미 —
  // scrollIntoView 는 넘침이 숨겨진 조상·문서까지 굴릴 수 있다). 여유 8px 은 탭 줄 안쪽 여백(px-2)과 같게. 그려진 직후 맞추려 layout effect.
  useLayoutEffect(() => {
    const list = tabListRef.current
    const btn = list?.querySelector<HTMLElement>('[aria-selected="true"]')
    if (list && btn) revealInScrollX(list, btn, 8)
  }, [tab])

  const changeTab = (next: SearchTabId) => {
    setTab(next)
    setActive(-1)
  }

  const pick = (hit: SearchHit, newTab: boolean) => {
    pushRecent(trimmed)
    if (newTab) {
      // 새 탭 — 팔레트는 유지해 다음 결과도 이어 연다.
      window.open(hit.href, '_blank', 'noopener')
      return
    }
    // 휴대폰에서 연 팔레트의 히스토리 항목이 아직 있으면 그 위에 쌓지 않고 대체한다 — 쌓으면 이동한 화면에서 뒤로 갈 때
    // 같은 주소의 빈 항목(검색이 열렸던 자리)을 한 번 더 거친다. 대체했으니 닫기 쪽(useSheetHistory)은 걷어 낼 항목이 없어 되돌리지 않는다.
    // 데스크톱은 항목이 없어 그대로 push 다.
    const replace = hasLiveStateMark(SEARCH_PALETTE_HISTORY_KEY)
    onClose()
    // 전체 화면 AI 가 콘텐츠를 덮고 있으면 이동한 화면이 보이지 않는다 — 히스토리를 건드리지 않고 옆 패널로 내린다.
    if (ai?.mode === 'fullscreen') ai.dismiss('side')
    // AI 대화 결과 — 화면은 그대로 두고 aiChat 파라미터만 붙여 AI 패널이 그 대화를 복원하게 한다(AiChatDeepLink).
    const chatId = chatLinkSessionId(hit.href)
    if (chatId) {
      navigate({ search: withChatParam(location.search, chatId) }, { replace })
      return
    }
    navigate(hit.href, { replace })
  }

  const askAi = () => {
    if (!canAskAi || !trimmed) return
    onClose()
    // AI 시트 열기는 팔레트가 닫힌 뒤로 미룬다(휴대폰: 검색 히스토리 항목을 걷어 낸 뒤 — 먼저 열면 AI 항목까지 함께 되돌려진다).
    const assistant = ai
    afterClose(() => {
      if (assistant.mode === 'closed') assistant.open('side')
    })
    chat.newSession()
    void chat.submitQuery(`「${trimmed}」 검색해 줘`)
  }

  const onKeyDown = (e: KeyboardEvent<HTMLInputElement>) => {
    // 수식키 없는 Tab(Ctrl·Alt·Meta+Tab 은 창·브라우저 몫이라 넘긴다)은 초점을 입력에 둔다 — Dialog 포커스
    // 트랩(FocusScope)은 defaultPrevented 를 보지 않고 Shift+Tab 때 마지막 버튼(AI 요청)으로 초점을 옮겨
    // 이어 친 글자를 잃게 하므로 전파까지 막는다(WP-1791). 한글 조합 중에도 막고(탭은 바꾸지 않는다),
    // Windows 한글 IME 는 조합 중 키를 key='Process' 로 보내므로 물리 키(code)도 본다.
    const plainTab = (e.key === 'Tab' || e.code === 'Tab') && !e.ctrlKey && !e.altKey && !e.metaKey
    if (plainTab) {
      e.preventDefault()
      e.stopPropagation()
    }
    if (isImeComposing(e.nativeEvent)) return
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault()
      const down = e.key === 'ArrowDown'
      // 종류 탭에서 ↓ 가 마지막 줄에 닿으면 처음으로 돌지 않고 다음 쪽을 받는다.
      if (down && tab !== 'all' && active === visible.length - 1 && kind.hasNextPage) {
        // 끊겨 멈춘 요청은 누를 때마다 취소하고 다시 걸지 않는다(WP-3401).
        if (!paused && !kind.isFetchingNextPage) void requestNextPage()
        return
      }
      setActive((cur) => moveActive(cur, down ? 1 : -1, visible.length))
    } else if (plainTab) {
      // 다음/이전 탭.
      const i = tabs.findIndex((t) => t.id === tab)
      changeTab(tabs[moveActive(i, e.shiftKey ? -1 : 1, tabs.length)].id)
    } else if (e.key === 'Enter') {
      if (e.shiftKey) {
        e.preventDefault()
        askAi()
        return
      }
      const target = showResults && settled ? visible[active >= 0 ? active : 0] : undefined
      if (target) {
        e.preventDefault()
        pick(target, e.metaKey || e.ctrlKey)
      }
    }
  }

  // 다시 시도 단추가 사라지면 초점은 입력칸으로(WP-3473). 휴대폰은 입력칸에 초점을 주면 키보드가 올라와 받은 결과를 가린다.
  const retryReturnFocus = mobile ? undefined : inputRef

  /** 결과 줄 하나 — 보이는 줄 전체에서의 인덱스로 활성·id 를 정한다. */
  const rowFor = (hit: SearchHit, compact?: boolean) => {
    const i = indexByKey.get(hit.key) ?? -1
    return (
      <SearchResultRow
        key={hit.key}
        hit={hit}
        q={term}
        id={`${listId}-${i}`}
        active={i === active}
        onPick={pick}
        onHover={() => setActive(i)}
        compact={compact}
      />
    )
  }

  return (
    <>
      <div className="flex items-center gap-2 border-b px-3 py-2.5">
        <Search className="h-4 w-4 shrink-0 text-muted-foreground" aria-hidden />
        <input
          ref={inputRef}
          autoFocus
          data-testid="global-search-input"
          role="combobox"
          aria-label="통합 검색"
          aria-expanded={hasListbox}
          aria-autocomplete="list"
          aria-controls={hasListbox ? listboxId : undefined}
          aria-activedescendant={hasListbox && active >= 0 ? `${listId}-${active}` : undefined}
          placeholder="모든 앱에서 찾기"
          // GET 요청 줄 길이 상한(WP-732) — 긴 본문을 붙여 넣어도 서버가 요청을 거절하지 않게 자른다.
          maxLength={SEARCH_QUERY_MAX_LENGTH}
          value={q}
          onChange={(e) => {
            setQ(e.target.value)
            // 검색어가 바뀌면 고른 줄을 처음으로 — 이전 결과의 인덱스가 새 결과에 남지 않게.
            setActive(-1)
          }}
          onKeyDown={onKeyDown}
          className="min-w-0 flex-1 bg-transparent text-sm outline-none placeholder:text-muted-foreground"
        />
        {/* 휴대폰 전체 화면은 Esc·바깥이 없으니 닫는 길을 입력 줄 오른쪽에 둔다(시스템 뒤로 가기와 같은 닫기). */}
        {mobile && (
          <button
            type="button"
            data-testid="global-search-cancel"
            onClick={onClose}
            className="-my-2 h-11 shrink-0 px-2 text-sm text-primary"
          >
            취소
          </button>
        )}
        {/* 키 안내는 키보드가 있는 데스크톱(lg 이상)에만. */}
        <span className="hidden shrink-0 text-xs text-muted-foreground lg:inline" title={`새 탭으로 열기: ${newTabHint()}`}>
          ↑↓ · ↵ · Tab · esc
        </span>
      </div>
      <div ref={tabListRef} role="tablist" aria-label="검색할 앱" className="flex shrink-0 gap-1 overflow-x-auto border-b px-2 py-1.5">
        {tabs.map((t) => (
          <button
            key={t.id}
            type="button"
            role="tab"
            tabIndex={-1}
            aria-selected={t.id === tab}
            data-testid={`global-search-tab-${t.id}`}
            // 클릭해도 입력 포커스를 빼앗기지 않게.
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => changeTab(t.id)}
            className={cn(
              'shrink-0 rounded-full px-2.5 py-1 text-xs',
              t.id === tab ? 'bg-primary text-primary-foreground' : 'text-muted-foreground hover:bg-accent',
            )}
          >
            {t.label}
          </button>
        ))}
      </div>
      {/* 결과 건수 안내 — 결과 영역 밖에 두어 탭을 바꿔도 같은 노드로 남는다(내용 변화만 읽힌다). */}
      <div role="status" aria-live="polite" aria-atomic="true" className="sr-only" data-testid="global-search-status">
        {announcement}
      </div>
      <div
        className="flex min-h-0 flex-1 flex-col"
        // 휴대폰 — 결과를 손가락으로 밀면 입력을 놓아 키보드를 내린다(안쪽 어느 스크롤 영역이든 여기까지 올라온다).
        // onScroll 이 아닌 이유: 무한 스크롤·고른 줄 scrollIntoView 도 스크롤을 일으켜 타이핑 중 키보드가 내려간다.
        onTouchMove={mobile ? () => inputRef.current?.blur() : undefined}
      >
        {!showResults ? (
          <RecentSearchList
            hasInput={trimmed.length > 0}
            onPick={(r) => {
              setQ(r)
              setActive(-1)
              inputRef.current?.focus()
            }}
          />
        ) : tab === 'all' ? (
          <SearchAllResults listboxId={listboxId} order={order} groups={groups} term={term} rowFor={rowFor} onOpenTab={changeTab} returnFocus={retryReturnFocus} />
        ) : (
          <SearchKindResults
            // 탭·검색어가 바뀌면 새 목록 — 스크롤 자리와 live region 을 새로 시작한다.
            key={`${tab}:${term}`}
            listboxId={listboxId}
            app={tab}
            term={term}
            current={current}
            query={kind}
            paused={paused}
            requestNextPage={requestNextPage}
            hits={visible}
            rowFor={rowFor}
            onGoAll={() => changeTab('all')}
            returnFocus={retryReturnFocus}
          />
        )}
        {showResults && canAskAi && (
          <button
            type="button"
            data-testid="global-search-ask-ai"
            onMouseDown={(e) => e.preventDefault()}
            onClick={askAi}
            className="shrink-0 border-t px-3 py-2 text-left text-sm text-primary hover:bg-accent"
          >
            AI에게 검색 요청하기
          </button>
        )}
      </div>
    </>
  )
}
