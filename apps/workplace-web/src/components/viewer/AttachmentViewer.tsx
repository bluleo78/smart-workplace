import { ChevronLeft, ChevronRight, Cloud, Download, Minus, Plus, SquarePen, X } from 'lucide-react'
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { useLocation } from 'react-router-dom'

import { useIsCoarsePointer } from '../../hooks/useIsCoarsePointer'
import { useIsLandscape } from '../../hooks/useIsLandscape'
import { useIsMobile } from '../../hooks/useIsMobile'
import { useObservedHeight } from '../../hooks/useObservedHeight'
import { useResetOnChange } from '../../hooks/useResetOnChange'
import { elementBackgroundRgb, useThemeColor } from '../../hooks/useThemeColor'
import { buildViewerContext } from '../../lib/aiScreenContext/builders/viewer'
import { appUrl } from '../../lib/appUrl'
import { formatFileSize } from '../../lib/formatters'
import { isIOSStandalone } from '../../lib/platform'
import { ghostToggleClass } from '../../lib/selectionStyles'
import type { ShareTarget } from '../../lib/shareTarget'
import { cn } from '../../lib/utils'
import { AiIcon } from '../ai/AiIcon'
import { isInAiPanelDom } from '../ai/aiPanelSurface'
import { useRegisterAiScreenContext } from '../ai/screen-context/useAiScreenContext'
import { useAiPanelAwareDialog } from '../ai/useAiPanelAwareDialog'
import { FileTypeIcon } from '../drive/FileTypeIcon'
import { CopyLinkButton } from '../share/CopyLinkButton'
import { ShareSheetButton } from '../share/ShareSheetButton'
import { useRegisterShareTarget } from '../share/useRegisterShareTarget'
import { Button } from '../ui/button'
import { Dialog, DialogClose, DialogContent } from '../ui/dialog'
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from '../ui/tooltip'
import { downloadViewerItem } from './downloadViewerItem'
import { AUTO_HIDE_BARS_MS, fullscreenJustExited, MEDIA_SEEK_SECONDS, seekTarget, shouldAutoplay } from './mediaPlayback'
import { MEDIA_ELEMENT_SELECTOR, type MediaSession } from './MediaPlayer'
import { seekUnlessNativeHandled } from './mediaSeek'
import type { ViewerItem } from './types'
import { useImportToDrive } from './useImportToDrive'
import { useItemState } from './useItemState'
import { usePanelAvailability } from './usePanelAvailability'
import { useViewerGestures, type ZoomAnchor } from './useViewerGestures'
import { actionSlots, resolveSaveMethod, resolveShareState, type SlotId } from './viewerActions'
import { ViewerBacklinks } from './ViewerBacklinks'
import { ViewerBody } from './ViewerBody'
import { anchoredScroll, roundZoom, stageTouchAction } from './viewerGestures'
import { ViewerHeaderTitle } from './ViewerHeaderTitle'
import { itemPreviewKind } from './viewerItems'
import { ViewerActionBar, ViewerMobileTopBar } from './ViewerMobileBars'
import { ViewerMoreMenu } from './ViewerMoreMenu'
import { isControl, navState, resolvePending, routeKey } from './viewerNav'
import { canShareFile, canShareFiles, shareFile } from './viewerShare'
import { ViewerSidePanel, ViewerSummarySheet } from './ViewerSidePanel'
import { type ViewerStar, ViewerStarButton } from './ViewerStarButton'

/** 확대 단계(25%)와 범위. */
const ZOOM_STEP = 0.25
const ZOOM_MIN = 0.5
const ZOOM_MAX = 3

/** 사이드 패널 마지막 열림 상태 저장 키('1' 열림 / '0' 닫힘) — 사용자가 직접 토글한 값만 기억한다. */
const PANEL_STORAGE_KEY = 'attachment-viewer:summary-panel'

/** 저장된 패널 상태를 읽는다 — 저장소 접근이 막힌 환경(사생활 모드 등)에서도 죽지 않게 try/catch. */
function readPanelPref(): boolean | null {
  try {
    const v = localStorage.getItem(PANEL_STORAGE_KEY)
    return v === '1' ? true : v === '0' ? false : null
  } catch {
    return null
  }
}

const edgeBtnClass =
  // 다크 배경 위 반투명 밝은 채움 + 테두리(시안 .nav) — 전경 토큰(.dark 에서 밝은색) 기준이라 하드코딩 색 없이 경계 대비 3:1 이상.
  'absolute top-1/2 z-10 flex size-11 -translate-y-1/2 items-center justify-center rounded-full border border-foreground/40 bg-foreground/15 text-foreground backdrop-blur-sm hover:bg-foreground/25 focus-visible:ring-2 focus-visible:ring-ring'

/**
 * 통합 첨부 뷰어(WP-276) — 다크 라이트박스. 묶음(items) 안에서 ‹ ›·←/→ 로 넘기고 이미지·PDF 는 확대한다(WP-277).
 * Radix Dialog 위에 그려 포커스 트랩·Esc·포커스 복귀를 그대로 쓰고,
 * useAiPanelAwareDialog 로 앱 AI 사이드 패널과 공존한다(WP-54) — side 모드면 패널 폭만큼 비켜선다.
 * 도움말 패널이 열려도 닫히거나 가리지 않고 옆으로 비켜선다(avoidHelp, WP-3507).
 * 열림·현재 항목은 호출부가 useHistoryParam 으로 들고 있다(뒤로가기 = 닫기).
 */
export function AttachmentViewer({
  items,
  index,
  onIndexChange,
  onClose,
  defaultPanelOpen,
  shareable = true,
  linkPath,
  onExternalShare,
  aboveAiSheet = false,
  star,
}: {
  items: ViewerItem[]
  index: number
  onIndexChange: (i: number) => void
  onClose: () => void
  /** 저장된 패널 상태가 없을 때 요약 패널을 펼친 채 열지(lg 이상에서만 적용). */
  defaultPanelOpen?: boolean
  /** URL 로 같은 뷰어를 다시 열 수 있는 호출부인지 — false 면 🔗·⬆︎·⇧⌘, 링크를 두지 않는다(이슈 본문 이미지처럼 히스토리 키가 없는 곳). */
  shareable?: boolean
  /**
   * 지금 항목의 링크 경로(WP-1234) — 드라이브 화면은 driveFilePath(공간·폴더·?preview)를 넘긴다.
   * 없으면 지금 주소(경로 + 쿼리, ?preview 포함)를 쓴다 — 이슈 첨부·첨부 모아보기처럼 주소가 곧 이 뷰어인 곳.
   */
  linkPath?: string
  /** 있으면 모바일 공유 시트에 「외부 공유 링크…」(드라이브 공유 링크 창, WP-1234). */
  onExternalShare?: () => void
  /**
   * 모바일 AI 시트(z-[60]) 안에서 연 뷰어인지(메인 AI 채팅 첨부, WP-279) — 모바일 배치에서만 레이어를 z-[80] 으로 올린다
   * (안 올리면 기본 z-50 이라 시트 아래에 깔려 보이지도 누를 수도 없다). 데스크톱 배치는 그대로 둔다.
   * 올린 동안 토스트·뷰어 안 포털(z-50)은 data-viewer-above-ai 표식의 index.css 규칙이 함께 올린다.
   */
  aboveAiSheet?: boolean
  /**
   * 있으면 머리줄에 별표 단추(WP-1698) — 항목마다 별표 상태와 바꾸는 함수를 돌려준다(별표할 수 없는 항목이면 null).
   * 드라이브 화면과 「별표」 목록처럼 드라이브 파일을 보는 곳만 넘긴다.
   */
  star?: (item: ViewerItem) => ViewerStar | null
}) {
  const aiAware = useAiPanelAwareDialog({ open: true, size: 'lightbox', avoidHelp: true })
  // 배치는 폭(모바일 셸 기준과 동일), 제스처는 coarse 포인터로 따로 판정한다(스펙 §3.2 — Task 5).
  const mobile = useIsMobile()
  // 모바일 AI 시트 위로 올린 뷰어인지 — 레이어(z-[80])와 index.css 표식이 같은 조건을 쓴다.
  const lifted = mobile && aboveAiSheet
  // 제스처는 폭이 아니라 coarse 포인터 기준 — iPad 가로(≥1024px)는 데스크톱 배치 + 터치 제스처(스펙 §3.2·시안 iPad).
  const coarse = useIsCoarsePointer()
  // 무대(본문 감싸기) — 제스처 리스너·끌기 transform 대상. 콜백 ref 로 state 에 담아 훅이 붙을 시점을 안다.
  const [stage, setStage] = useState<HTMLDivElement | null>(null)
  // 바 숨김 — 가로 모드는 기본 숨김(시안 M5), 탭으로 토글(모바일 배치만, 판정 R5).
  // 회전할 때마다 그 방향의 기본값으로 되돌린다 — useResetOnChange 의 렌더 중 수렴(이펙트 setState 아님).
  // 주의: "저장된 방향과 다를 때만 기본값" 식의 파생으로 두면 가로→(탭으로 표시)→세로→가로 에서 낡은 '표시'가 되살아난다(Review Focus 4).
  const landscape = useIsLandscape()
  const [barsPref, setBarsPref] = useResetOnChange(landscape, landscape)
  const topBarRef = useRef<HTMLElement>(null)
  // 아래로 닫기 때 옅어지는 배경 — 루트 배경을 이 레이어로 옮겨 투명도만 바꾼다(하드코딩 색 없이 토큰 유지).
  const [backdrop, setBackdrop] = useState<HTMLDivElement | null>(null)
  // 데스크톱 머리줄의 컨트롤 자리(WP-1282) — 본문(HTML 미리보기)이 포털로 컨트롤을 넣는다. 콜백 ref 라 붙은 뒤 다시 그려 본문에 넘어간다.
  const [toolbarSlot, setToolbarSlot] = useState<HTMLDivElement | null>(null)
  // 모바일 몰입형 화면 — 열린 동안 상태바를 뷰어 배경과 같은 색으로(스펙 §4.2, 판정 R15 수정).
  // 색을 리터럴로 두지 않고 배경 레이어(bg-background 토큰)의 실제 계산값을 rgb 로 읽는다 — 토큰이 바뀌어도 상태바가 따라온다.
  const chromeColor = useMemo(() => (backdrop ? elementBackgroundRgb(backdrop) : null), [backdrop])
  useThemeColor(chromeColor, mobile)
  // 하단 겹침 바의 실제 높이(px) — "참조된 곳" 띠가 바 위에 얹히면(판정 R11) 고정 4.5rem 으론 본문 끝줄이 가려진다.
  // 측정값을 루트 CSS 변수 --viewer-bottom-chrome 로 내려 ViewerBody 아래 여백이 띠까지 비켜서게 한다(안전영역 포함 값).
  // 바 요소는 콜백 ref 로 상태에 담는다 — Dialog 포털이 내용을 첫 커밋 뒤에 붙여, useRef + 마운트 effect 로는 요소를 놓친다.
  const [actionBarEl, setActionBarEl] = useState<HTMLDivElement | null>(null)
  const [bottomChrome, setBottomChrome] = useState<number | null>(null)
  // 띠는 참조 목록이 늦게 도착해 나중에 생기므로 한 번 재지 않고 크기 변화를 계속 따라간다(탭바와 같은 관측 훅).
  // 바는 모바일 배치에서만 붙고 값도 모바일에서만 쓰므로, 바가 사라질 때 null 로 지워져도 화면은 같다.
  useObservedHeight(actionBarEl, setBottomChrome)
  // 범위 밖 index(목록 재조회 직후 등)에도 죽지 않게 묶음 안으로 맞춘다 — 렌더 시 items 는 비어 있지 않다.
  const idx = Math.min(Math.max(index, 0), items.length - 1)
  const item = items[idx]
  const nav = navState(idx, items.length)
  // 변환 PDF(WP-431)도 PDF 와 같이 확대·축소한다 — 본문이 같은 PdfPages 로 그린다.
  const kind = itemPreviewKind(item)
  const zoomable = !item.unavailable && (kind === 'IMAGE' || kind === 'PDF' || kind === 'CONVERTED_PDF')
  // 형식(MIME)상 영상·오디오인가(WP-281). 실제 판정에 쓰는 media 는 재생 불가 보고를 반영해 아래에서 정한다.
  const mimeMedia = item.unavailable ? null : kind === 'VIDEO' ? 'video' : kind === 'AUDIO' ? 'audio' : null
  const itemKey = item.key
  // 지금 항목의 별표 상태(WP-1698) — 넘기면 항목마다 다시 묻는다.
  const itemStar = star?.(item) ?? null
  // WP-1234 지금 보는 파일 — 🔗(데스크톱)·⬆︎(모바일)·⇧⌘, 가 쓴다. 다시 열 수 없는 뷰어(shareable=false)·원본 유실 항목은 링크가 없다.
  // 뷰어는 목록 화면보다 나중에 등록하므로 열린 동안은 이 파일이, 닫히면 다시 아래 화면이 대상이 된다.
  const location = useLocation()
  const currentPath = location.pathname + location.search
  const itemName = item.name
  const unavailable = item.unavailable === true
  const shareTarget = useMemo<ShareTarget | null>(
    () =>
      shareable && !unavailable
        ? { kind: 'file', url: appUrl(linkPath ?? currentPath), title: itemName, onExternalShare }
        : null,
    [shareable, unavailable, linkPath, currentPath, itemName, onExternalShare],
  )
  // 뷰어는 화면 위에 뜨는 층(overlay) — 뷰어를 연 상세 화면(이슈 등)이 나중에 등록해도 뷰어가 대상이 된다.
  useRegisterShareTarget(shareTarget, 'overlay')
  // WP-1261 지금 보는 파일을 AI 화면 컨텍스트에 — 같은 overlay 층이라 페이지 컨텍스트(메일·이슈·채널)를 지우지 않고 그 위에 얹는다.
  // 넘기면 항목이 바뀌어 다시 등록되고, 닫히면(언마운트) 해제돼 페이지 컨텍스트로 돌아간다. 앱 셸 밖(공유 링크)은 Provider 가 없어 no-op.
  useRegisterAiScreenContext(buildViewerContext(item), 'overlay')
  // 재생 세션 — 직접 연 항목(뷰어를 연 순간의 항목)만 자동재생하고, 그 항목을 한 번 떠나면 다시 자동재생하지 않는다(스펙 §5.3 #5).
  // 재생 위치는 항목 key 별로 기억(넘기면 본문이 리마운트되며 플레이어가 남긴다). 뷰어가 열린 동안 고정 객체 — ViewerBody memo 를 흔들지 않게.
  const [openedKey] = useState(itemKey)
  const leftOpened = useRef(false)
  useEffect(() => {
    if (itemKey !== openedKey) leftOpened.current = true
  }, [itemKey, openedKey])
  const [mediaPlaying, setMediaPlaying] = useState(false)
  const mediaSession = useMemo<MediaSession>(() => {
    const positions = new Map<string, number>()
    return {
      autoplay: (key) => shouldAutoplay({ key, openedKey, leftOpened: leftOpened.current }),
      position: (key) => positions.get(key),
      savePosition: (key, seconds) => void positions.set(key, seconds),
      onPlaying: setMediaPlaying,
    }
  }, [openedKey])
  // 재생 중 자동 숨김(M7) — 사용자의 바 선호(barsPref)와 따로 든다. 항목이 바뀌거나 재생 상태가 바뀌면(정지·끝·넘김·닫기) 곧바로 거둬진다 —
  // 선호에 쓰면 일시정지 뒤에도, 다음 항목에서도 바가 숨은 채 남는다.
  const [autoHidden, setAutoHidden] = useResetOnChange(`${itemKey}|${mediaPlaying}`, false)
  // Esc 로 풀린 전체화면의 해제 시각 — 브라우저가 해제에 쓴 Esc 가 뒤늦게 와도 뷰어를 닫지 않게(스펙 §5.3 #7).
  // 전체화면 중 Esc 키(또는 뷰어가 Esc 로 직접 해제)를 본 뒤의 해제만 기록한다 — 네이티브 해제 버튼으로 풀고 바로 누른 Esc 는 평소대로 닫는다.
  const fullscreenExitAt = useRef<number | null>(null)
  const escInFullscreenAt = useRef<number | null>(null)
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && document.fullscreenElement) escInFullscreenAt.current = performance.now()
    }
    const onChange = () => {
      if (document.fullscreenElement) return
      const now = performance.now()
      fullscreenExitAt.current = fullscreenJustExited(escInFullscreenAt.current, now) ? now : null
      escInFullscreenAt.current = null
    }
    // 캡처 — Radix Esc 처리(onEscapeKeyDown)보다 먼저 Esc 를 본다.
    document.addEventListener('keydown', onKey, true)
    document.addEventListener('fullscreenchange', onChange)
    return () => {
      document.removeEventListener('keydown', onKey, true)
      document.removeEventListener('fullscreenchange', onChange)
    }
  }, [])
  // 확대·PDF 현재 페이지·원본 blob — 항목 key 와 함께 들어(useItemState) 다른 항목으로 넘어가면 자동으로 초기화(무시)된다.
  const [zoom, setZoom] = useItemState(itemKey, 1)
  // HTML 스크립트 허용(WP-1321) — 도움말 Provider 밖·휴대폰·모달 창 안에서는 AI 패널을 열면 대화상자가 non-modal 로 바뀌며
  // 본문(ViewerBody)이 다시 붙으므로(그 밖의 데스크톱은 WP-3507 로 다시 붙지 않는다) 허용 상태를 여기(대화상자 밖)서 항목별로 든다.
  // 다른 항목으로 넘기면 지워져(useItemState 처럼 무시가 아니라) 돌아와도 다시 차단된다.
  const [scriptsAllowedHtml, setScriptsAllowedHtml] = useResetOnChange<string | null>(itemKey, null)
  // 확대 단계 — 키보드(+/-/0)와 하단 확대 툴바가 같은 규칙을 쓴다(소수 오차는 둘째 자리에서 자른다).
  const zoomIn = () => setZoom(Math.min(ZOOM_MAX, roundZoom(zoom + ZOOM_STEP)))
  const zoomOut = () => setZoom(Math.max(ZOOM_MIN, roundZoom(zoom - ZOOM_STEP)))
  const zoomReset = () => setZoom(1)
  // 터치 확대 기준점 — 커밋 직후(레이아웃 반영 뒤) 그 점이 제자리에 남도록 스크롤을 맞춘다(판정 R1).
  const zoomAnchor = useRef<{ key: string; to: number; anchor: ZoomAnchor } | null>(null)
  /**
   * 핀치·두 번 탭 확정 — 배율을 바꾸고 기준(기준 요소·그 안 비율·화면 좌표, 제스처 시작 때 잰 값)을 기억한다.
   * 기준 요소가 없으면(아직 로딩) 배율만 바꾼다.
   */
  const zoomAt = (next: number, anchor: ZoomAnchor | null) => {
    if (next === zoom) return
    zoomAnchor.current = anchor ? { key: itemKey, to: next, anchor } : null
    setZoom(next)
  }
  useLayoutEffect(() => {
    const a = zoomAnchor.current
    // 확정 직후 다른 항목으로 넘어갔으면(배율이 1 로 초기화) 그 항목에 엉뚱한 스크롤을 걸지 않는다.
    if (!a || a.key !== itemKey || a.to !== zoom || !stage) return
    zoomAnchor.current = null
    // 이미지 = 본문 자신, PDF = pdf-document — 둘 다 확대 스크롤 영역 표식(data-hscroll)을 단다(판정 R4).
    const el = stage.querySelector<HTMLElement>('[data-hscroll]')
    if (!el || !a.anchor.el.isConnected) return
    // 새 배율이 레이아웃에 반영된 지금 기준 요소의 실제 위치를 다시 재서, 기준 비율 지점이 같은 화면 자리에 오게 한다(판정 R1 수정).
    const s = anchoredScroll({ scrollLeft: el.scrollLeft, scrollTop: el.scrollTop, box: a.anchor.el.getBoundingClientRect(), focus: a.anchor })
    el.scrollLeft = s.left
    el.scrollTop = s.top
  }, [zoom, stage, itemKey])
  const [pdfPage, setPdfPage] = useItemState<{ current: number; total: number } | null>(itemKey, null)
  // setter 가 항목 key 동안 고정이라 onPage 도 고정 — PdfPages 이펙트 의존성·memo(ViewerBody) 를 흔들지 않는다.
  const onPage = useCallback((current: number, total: number) => setPdfPage({ current, total }), [setPdfPage])
  const pageLabel = pdfPage ? `p.${pdfPage.current} / ${pdfPage.total}` : null
  const meta = [item.sizeBytes != null ? formatFileSize(item.sizeBytes) : null, nav.label || null, pageLabel]
    .filter(Boolean)
    .join(' · ')
  // 모바일 상단 2줄째는 순번·쪽만(시안 M1) — 크기는 데스크톱 헤더에만.
  const mobileMeta = [nav.label || null, pageLabel].filter(Boolean).join(' · ')
  // 데스크톱 사이드 패널 — 초기값 = 저장된 마지막 상태, 없으면 호출부 기본값(드라이브는 펼침). 묶음 안에서 넘겨도 유지된다.
  // 모바일 요약 시트는 아래 별도 상태라 이 값(과 저장)은 데스크톱 배치에서만 바뀐다(판정 R10 — 데스크톱 마지막 상태 보존).
  const [panelOpen, setPanelOpen] = useState(() => readPanelPref() ?? !!defaultPanelOpen)
  const togglePanel = (open: boolean) => {
    setPanelOpen(open)
    try {
      localStorage.setItem(PANEL_STORAGE_KEY, open ? '1' : '0')
    } catch {
      // 저장 실패는 무시 — 이번 세션 상태만 유지.
    }
  }
  // WP-1262: ✨·패널·시트는 요약 + 보안 점검을 합친 판정(show)으로 보인다.
  const panel = usePanelAvailability(item)
  const { summary, security, show: panelAvailable } = panel
  const showPanel = panelAvailable && panelOpen
  // 모바일 요약 시트 — 데스크톱 패널과 따로 든다. 모바일 배치로 들어올 때마다(회전·창 크기) 닫힌 채 시작한다(판정 R10).
  // 같이 들면 데스크톱 배치에서 펼친 패널이 회전 한 번에 본문 절반을 가리는 시트로 바뀐다. 전환은 바 숨김과 같은 useResetOnChange.
  const [sheetPref, setSheetPref] = useResetOnChange(mobile, false)
  // 열면 포커스를 시트로, 닫으면 ✨ 칸으로 돌린다(시트가 덮는 액션 바는 그동안 inert).
  // 사용자가 직접 열고 닫을 때만 옮긴다 — 넘김 중 요약 판정(loading↔show)으로 시트가 잠깐 사라졌다 생겨도 포커스를 흔들지 않게.
  const sheetOpen = mobile && panelAvailable && sheetPref
  const [sheetEl, setSheetEl] = useState<HTMLElement | null>(null)
  const sheetFocus = useRef<'open' | 'close' | null>(null)
  // ☁ 드라이브에 저장 — 저장할 대상(업로드 첨부·메일 첨부, importTarget)이 있는 항목에서만 보인다. 공간 조회는 누를 때 한다(WP-1400) —
  // 미리보기를 열기만 해서는 드라이브 요청·실패 토스트가 생기지 않는다. 누른 뒤 조회 중(busy)에만 잠시 막는다.
  // 막는 방식은 disabled 가 아니라 aria-disabled + 누름 무시다 — 포커스된 버튼에 disabled 를 달면 브라우저가 포커스를
  // body 로 떨어뜨려, 폴더 창이 닫힐 때 Radix 가 ☁ 가 아닌 body 로 포커스를 돌려 키보드 사용자가 자리를 잃는다.
  // ☁ 는 importTarget 이 있을 때만 그리므로 canImport 가 거짓인 경우는 조회 중(busy)뿐이다.
  const importTarget = item.importTarget
  const importer = useImportToDrive()
  const canImport = importTarget != null && !importer.busy
  const startImport = () => {
    // 조회 중 누름은 무시한다(aria-disabled 라 버튼은 눌린다) — begin 도 busy 면 바로 돌아가지만 여기서 먼저 거른다.
    if (importTarget != null && canImport) importer.begin(importTarget, { name: item.name, mimeType: item.mimeType })
  }
  // 현재 항목 blob — ViewerBody 가 보고하고, 다른 항목으로 넘기면 자동으로 무시된다(zoom 과 같은 useItemState).
  const [cur, setSource] = useItemState<{ blob: Blob | null; fetches: boolean; unplayable?: boolean } | null>(itemKey, null)
  const blob = cur?.blob ?? null
  // 실제 판정용 미디어 — 재생 불가로 미지원 화면이 되면 미디어가 아니다(Space·←/→·touch-action·전체화면 규칙을 문서처럼).
  const media = cur?.unplayable ? null : mimeMedia
  // 바 숨김은 모바일 배치 + 터치(coarse)에서만 — 좁은 창 + 마우스는 다시 보이게 할 탭이 없으므로 바 항상 표시(판정 R5), 데스크톱 배치도 항상 표시.
  // 오디오는 탭으로 바를 토글하지 않으므로(스펙 §5.3 오디오) 늘 표시 — 가로 기본 숨김·이전 항목의 숨김이 남으면 닫기·다운로드를 되살릴 길이 없다.
  const barsHidden = mobile && coarse && media !== 'audio' && (barsPref || autoHidden)
  // 공유 시트로 넘길 File — blob 이 메모리에 있고 canShare 가 받아 주는 경우만, 아니면 null.
  // blob 이 바뀔 때만 만든다(canShare 판정·공유 호출에 같은 객체를 쓴다) — 플랫폼 호출을 매 렌더(끌기·바 토글마다) 반복하지 않게.
  // 하단 4칸(공유·iOS 저장)은 모바일 배치에만 있으므로 데스크톱에서는 File 생성·판정을 하지 않는다.
  const shareableFile = useMemo(() => {
    if (!mobile || !blob) return null
    const f = new File([blob], item.name, { type: item.mimeType || blob.type })
    return canShareFile(f) ? f : null
  }, [mobile, blob, item.name, item.mimeType])
  // 플랫폼 파일 공유 지원 — blob 과 무관한 시험 파일로 마운트마다 한 번만 묻는다(blob 이 오면서 빈칸↔비활성으로 깜빡이지 않게).
  const platformShares = useMemo(() => mobile && canShareFiles(), [mobile])
  // 하단 4칸의 ⤴ 상태(판정 R12). cur 가 아직 없으면 = ViewerBody 첫 보고 전 → fetches 참으로 보고 "받는 중".
  // 미지원 형식은 첫 이펙트에서 곧바로 fetches 거짓이 와서 "공유할 수 없음"이 된다.
  const shareState = mobile
    ? resolveShareState({
        supported: platformShares,
        fetches: cur?.fetches ?? true,
        // 모바일에서는 blob 이 있으면 File 도 만들어진다 — blob 유무가 곧 준비 여부.
        blobReady: blob != null,
        canShareFile: shareableFile != null,
      })
    : null
  const slots =
    shareState &&
    actionSlots({
      unavailable: !!item.unavailable,
      share: shareState,
      importable: importTarget == null ? 'none' : canImport ? 'ready' : 'disabled',
      summary: panelAvailable,
      officeEdit: !!item.officeEditUrl,
    })
  /**
   * 하단 칸 누름. 공유·iOS 저장은 클릭 핸들러 안에서 await 없이 바로 공유 시트를 연다(제스처 직후 호출 규칙, 스펙 §5.4).
   * 저장 기본은 downloadViewerItem — 감사 경로가 따로 없으면 메모리 blob, 드라이브는 /download 로 다시 받는다. iOS 홈 화면 앱만 메모리 blob 을 공유 시트로(판정 R13).
   * 드라이브는 ☁ 와 같은 드라이브에 저장, 요약은 패널(모바일은 시트) 토글.
   * 편집(WP-3355)은 Office 웹을 새 창으로 — 역시 클릭과 같은 틱에 연다.
   */
  const onSlot = (id: SlotId) => {
    if (id === 'share') {
      if (shareableFile) void shareFile(shareableFile)
    } else if (id === 'save') {
      const method = resolveSaveMethod({ iosStandalone: isIOSStandalone(), shareable: shareableFile != null })
      if (method === 'share' && shareableFile) void shareFile(shareableFile)
      else void downloadViewerItem(item, blob)
    } else if (id === 'drive') startImport()
    else if (id === 'edit') window.open(item.officeEditUrl, '_blank', 'noopener')
    else if (id === 'summary') {
      // 하단 칸은 모바일 배치에만 있다 — 데스크톱 패널(과 저장된 상태)은 건드리지 않고 시트만 토글.
      sheetFocus.current = sheetOpen ? 'close' : 'open'
      setSheetPref(!sheetOpen)
    }
  }
  /** 안내 줄 점검 칩 → AI 패널 열기(WP-1262) — 데스크톱은 사이드 패널(저장 상태 갱신), 모바일은 시트. */
  const openPanel = () => {
    if (mobile) {
      sheetFocus.current = 'open'
      setSheetPref(true)
    } else togglePanel(true)
  }
  /** 시트의 요약 닫기 — 포커스를 연 자리(✨ 칸)로 돌려보낸다. */
  const closeSheet = () => {
    sheetFocus.current = 'close'
    setSheetPref(false)
  }
  const prevBtn = useRef<HTMLButtonElement>(null)
  const nextBtn = useRef<HTMLButtonElement>(null)
  // 시트 포커스 이동은 커밋 뒤(effect) — 열 땐 시트가 붙은 뒤, 닫을 땐 액션 바의 inert 가 풀린 뒤라야 focus() 가 먹는다.
  useEffect(() => {
    const intent = sheetFocus.current
    if (intent === 'open' && sheetOpen && sheetEl) {
      sheetEl.focus()
      sheetFocus.current = null
    } else if (intent === 'close' && !sheetOpen) {
      actionBarEl?.querySelector<HTMLElement>('[data-testid="viewer-slot-summary"]')?.focus()
      sheetFocus.current = null
    }
  }, [sheetOpen, sheetEl, actionBarEl])
  /**
   * 탭 = 바 토글(모바일 배치만). 숨기지 않는 경우:
   * - 포커스가 바(‹ › 포함) 안 — inert 로 빠질 요소 안에 포커스가 갇히지 않게(스펙 §5.1).
   * - 요약 시트가 열림 — 시트를 닫으면 ✨ 칸으로 포커스를 돌려야 하는데 그 칸이 숨김(inert)이면 포커스가 길을 잃는다.
   */
  /** 포커스가 바(‹ › 포함) 안인가 — 숨기면 inert 로 빠질 요소라 탭 토글·자동 숨김 모두 이때는 숨기지 않는다. */
  const focusInBars = () => {
    const a = document.activeElement
    return [topBarRef.current, actionBarEl, prevBtn.current, nextBtn.current].some((el) => el?.contains(a))
  }
  const toggleBars = () => {
    if (sheetOpen) return
    if (!barsHidden && focusInBars()) return
    // 보이기면 자동 숨김도 거둔다(재생 중이면 3초 뒤 다시 숨는다 — 사진 앱 동작).
    if (barsHidden) setAutoHidden(false)
    setBarsPref(!barsHidden)
  }

  // 영상 재생 시작 3초 뒤 바 자동 숨김(모바일 배치 + 터치, 스펙 §5.3 #2 — 사진 앱 동작).
  // 일시정지·넘김(플레이어 정리가 재생 거짓을 보고)·언마운트면 타이머를 거둔다. 탭 토글과 같은 규칙으로 시트가 열렸거나
  // 포커스가 바 안이면 숨기지 않는다(inert 로 빠질 요소 안에 포커스가 갇히지 않게).
  // 타이머 안에서 최신 판정을 쓰려고 ref 로(이펙트 의존성에 매 렌더 새 함수를 넣지 않게).
  const focusInBarsRef = useRef(focusInBars)
  useEffect(() => {
    focusInBarsRef.current = focusInBars
  })
  const autoHide = mobile && coarse && media === 'video' && mediaPlaying && !barsHidden && !sheetOpen
  useEffect(() => {
    if (!autoHide) return
    const t = setTimeout(() => {
      if (!focusInBarsRef.current()) setAutoHidden(true)
    }, AUTO_HIDE_BARS_MS)
    return () => clearTimeout(t)
  }, [autoHide, setAutoHidden])

  // 키 연타 대응 — 부모(URL 훅)는 직전 이동이 렌더에 반영되기 전의 호출을 무시할 수 있다(낡은 위치 스냅숏 방어, 훅은 그대로 둔다).
  // 그래서 "요청했지만 아직 반영 안 된 목표"를 항목 key 로 들고(목록이 바뀌어도 파일 자체를 가리키도록),
  // 현재 항목이 바뀔 때마다 현재 목록에서 다시 해석해 이어서 요청한다(resolvePending). 사라진 목표는 버린다.
  const pendingKey = useRef<string | null>(null)
  // 끝에 닿은 방향 — 눌린 버튼이 사라진 뒤 커밋된 시점에 포커스를 옮기기 위한 표식.
  const focusEdge = useRef<-1 | 1 | null>(null)
  useEffect(() => {
    const r = resolvePending(items, itemKey, pendingKey.current)
    if (r.kind === 'clear') pendingKey.current = null
    else onIndexChange(r.index)
    // onIndexChange 는 호출부가 매 렌더 새로 만들어도 현재 항목이 바뀐 시점에만 보면 된다.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [itemKey])
  // 끝에 닿았으면 반대쪽 버튼으로 포커스(WCAG 2.4.3) — 버튼이 커밋된 뒤(effect)에 옮기므로 마운트 타이밍에 흔들리지 않는다.
  useEffect(() => {
    const edge = focusEdge.current
    if (edge == null) return
    if (edge === 1 && !nav.hasNext) {
      prevBtn.current?.focus()
      focusEdge.current = null
    } else if (edge === -1 && !nav.hasPrev) {
      nextBtn.current?.focus()
      focusEdge.current = null
    } else if (pendingKey.current == null) focusEdge.current = null
  }, [idx, nav.hasPrev, nav.hasNext])
  /**
   * 이전/다음으로 이동 — 끝에서는 아무것도 하지 않는다(순환 없음).
   * moveFocus=false(제스처 넘김)면 끝에 닿아도 반대쪽 ‹ › 로 포커스를 옮기지 않는다 —
   * 숨김 대상인 ‹ › 안에 포커스가 생기면 다음 탭이 바를 숨기지 못한다(판정 R7). 키보드·버튼 넘김은 기존 규칙(WCAG 2.4.3).
   */
  const go = (dir: -1 | 1, opts?: { moveFocus?: boolean }) => {
    // 기준 위치 = 대기 중인 목표가 현재 목록에 있으면 그 위치, 없으면 현재 위치.
    const pend = pendingKey.current != null ? items.findIndex((i) => i.key === pendingKey.current) : -1
    const next = (pend >= 0 ? pend : idx) + dir
    if (next < 0 || next >= items.length) return
    pendingKey.current = items[next].key
    focusEdge.current = opts?.moveFocus === false ? null : dir
    onIndexChange(next)
  }
  // 연타 보호(pendingKey)를 그대로 타도록 넘김은 go 로 보낸다.
  useViewerGestures(stage, {
    enabled: coarse,
    hasPrev: nav.hasPrev,
    hasNext: nav.hasNext,
    zoom,
    onNav: (dir) => go(dir, { moveFocus: false }),
    backdrop,
    onDismiss: onClose,
    onTap: mobile ? toggleBars : undefined,
    zoomable,
    onZoom: zoomAt,
    media,
  })
  // 무대 touch-action — 맞춤 이미지 none, 확대 가능 형식 pan, 그 외 문서는 브라우저 핀치를 살리는 manipulation(판정 R2 + 최종 수정, WCAG 1.4.4).
  const stageTouch = stageTouchAction({ coarse, zoomable, image: kind === 'IMAGE', zoom, media: media != null })
  // 플로팅 확대 툴바 — 핀치·두 번 탭이 있는 "모바일 배치 + 터치"에서만 숨긴다(판정 R8 수정).
  // 좁은 창 + 마우스(1920 화면 반쪽 분할 등)는 제스처가 꺼져 있어 툴바가 유일하게 보이는 확대 수단이다.
  const showZoomBar = zoomable && !(mobile && coarse)

  // 키보드 — 판정은 routeKey(순수), 여기서는 DOM 맥락만 계산한다.
  const onKeyDown = (e: React.KeyboardEvent) => {
    // 포털로 그려진 자식(⋯ 드롭다운·폴더 선택 모달)의 키 이벤트도 React 트리를 따라 여기로 올라온다.
    // 뷰어 DOM 밖에서 난 키는 그 자식의 것이므로(메뉴 안 ←/→ 등) 넘김·확대로 쓰지 않는다.
    if (!e.currentTarget.contains(e.target as Node)) return
    // Esc 는 Radix(onEscapeKeyDown)가 먼저 처리한다 — 전체화면 가드도 거기서(아래).
    if (e.key === 'Escape') return
    const t = e.target as HTMLElement
    const scroller = t.closest<HTMLElement>('[data-hscroll]')
    const action = routeKey({
      key: e.key,
      ctrlOrMeta: e.ctrlKey || e.metaKey,
      inAiPanel: isInAiPanelDom(t),
      inEditable: t.isContentEditable || ['INPUT', 'TEXTAREA', 'SELECT'].includes(t.tagName),
      // 가로로 실제 스크롤되는 영역(표·확대한 이미지/PDF — 포커스 가능한 data-hscroll) 안이면 ←/→ 는 그 영역이 먼저 쓴다(스펙 §5.2).
      // preventDefault 하지 않으므로 브라우저 기본 동작으로 그 영역이 가로 스크롤된다.
      inHorizontalScroller: !!scroller && scroller.scrollWidth > scroller.clientWidth,
      zoomable,
      media,
      // 네이티브 컨트롤(재생 막대 등)은 shadow DOM 이라 대상이 미디어 요소 자신으로 보정되어 온다.
      inMedia: !!t.closest(MEDIA_ELEMENT_SELECTOR),
      // 미디어 요소 자신은 조작 요소로 치지 않는다(inMedia 가 따로 다룬다). 포커스 가능한 위젯 역할·label·tabindex 요소 위의 Space 는 그 요소 몫.
      onControl: isControl(t),
      fullscreen: !!document.fullscreenElement,
      repeat: e.repeat,
    })
    if (!action) return
    const player = stage?.querySelector<HTMLMediaElement>(MEDIA_ELEMENT_SELECTOR) ?? null
    if (action === 'playPause' || action === 'seekBack' || action === 'seekForward') {
      // 아직 받는 중(플레이어 없음)이면 아무것도 하지 않으므로 기본 동작도 막지 않는다.
      if (!player) return
      const delta = action === 'seekBack' ? -MEDIA_SEEK_SECONDS : MEDIA_SEEK_SECONDS
      if (action !== 'playPause' && t.closest(MEDIA_ELEMENT_SELECTOR)) {
        // 미디어 요소 포커스 — 그 안 네이티브 컨트롤(재생 막대·음량 막대)이 포커스를 가졌으면 브라우저가 처리한다(음량 막대를 탐색으로 빼앗지 않게).
        // 요소 자체 포커스는 브라우저가 처리하지 않으므로 그때만 우리가 탐색한다 — 판정은 기본 동작 뒤(seekUnlessNativeHandled).
        seekUnlessNativeHandled(player, delta)
        return
      }
      // 우리가 처리한 키는 기본 동작을 막는다 — 미디어 요소의 네이티브 키 처리와 겹쳐 두 번 탐색·재생 전환되지 않게.
      e.preventDefault()
      if (action === 'playPause') {
        if (player.paused) void player.play().catch(() => {})
        else player.pause()
      } else player.currentTime = seekTarget(player.currentTime, delta, player.duration)
      return
    }
    e.preventDefault()
    if (action === 'prev') go(-1)
    else if (action === 'next') go(1)
    else if (action === 'zoomIn') zoomIn()
    else if (action === 'zoomOut') zoomOut()
    else zoomReset()
  }

  return (
    <Dialog open modal={aiAware.modal} onOpenChange={(o) => !o && onClose()}>
      {aiAware.overlay}
      <DialogContent
        showCloseButton={false}
        // 기본 DialogContent 의 가운데 정렬·max-w·테두리를 덮어 전체 화면으로 — 기본의 w-full 은 w-auto 로 덮는다(width 100% 고정이 inset 을 과제약해 lg:right 패널 비움이 무시됨).
        // — 다크 토큰 강제(.dark).
        // 기본 DialogContent 의 높이 상한·창 안 스크롤(WP-1453)도 덮는다 — 안 덮으면 전체 화면 높이가 화면-2rem 으로 잘린다.
        // max-h-none 이 아니라 max-h-[none] — tailwind-merge 가 max-h-none 을 기본값과 같은 묶음으로 알아보지 못해 둘 다 남기 때문.
        className={cn(
          'dark fixed inset-0 top-0 left-0 flex h-[100dvh] max-h-[none] w-auto max-w-none translate-x-0 translate-y-0 flex-col gap-0 overflow-visible rounded-none border-0 bg-transparent p-0 text-foreground sm:max-w-none',
          // 모바일: 포털이라 MobileShell 의 --vvh·안전영역 처리 밖 — 직접 적용(스펙 §4.2). 키보드가 없으면 변수 미설정 → 100dvh·0.
          mobile && 'top-[var(--vv-top,0px)] h-[var(--vvh,100dvh)] pl-[env(safe-area-inset-left)] pr-[env(safe-area-inset-right)]',
          // AI 시트(z-[60]) 위 — 다른 AI 표면 레이어(확인창·첨부 바텀시트)와 같은 z-[80].
          lifted && 'z-[80]',
          aiAware.contentClassName,
        )}
        // 키보드 열림 다이얼로그 규칙(index.css)에서 이 전체 화면 레이어를 골라 제외하는 표식.
        data-viewer-root=""
        // AI 시트 위 뷰어 표식 — 열린 동안 토스트·뷰어 안 포털(⋯·폴더 선택 등)을 이 레이어 위로 올린다(index.css, WP-279).
        data-viewer-above-ai={lifted ? '' : undefined}
        style={mobile && bottomChrome != null ? ({ '--viewer-bottom-chrome': `${bottomChrome}px` } as React.CSSProperties) : undefined}
        {...aiAware.contentProps}
        // Esc — AI 패널 공존 처리를 먼저 돌리고, 막지 않았을 때 전체화면 가드(스펙 §5.3 #7).
        // 전체화면 중이거나 방금 풀렸으면 뷰어는 닫지 않고 전체화면만 해제한다(브라우저가 해제에 쓴 Esc 가 페이지에도 와서 이중 닫힘 방지).
        onEscapeKeyDown={(e) => {
          aiAware.contentProps.onEscapeKeyDown(e)
          if (e.defaultPrevented) return
          const fs = document.fullscreenElement
          if (!fs && !fullscreenJustExited(fullscreenExitAt.current, performance.now())) return
          e.preventDefault()
          if (fs) {
            // 뷰어가 Esc 로 직접 푼 해제 — 이어 오는 같은 Esc(늦은 keydown)도 가드 대상이 되게 표시한다.
            escInFullscreenAt.current = performance.now()
            void document.exitFullscreen().catch(() => {})
          }
        }}
        // 열릴 때 첫 포커스가 다운로드 아이콘 버튼에 가면 툴팁이 바로 뜨고, 첫 Escape 를 툴팁이 먹어
        // 뷰어가 닫히지 않는다 — 포커스는 다이얼로그 자체에 둔다. AI 패널 공존 훅의 처리를 먼저 돌리고, 막지 않았을 때만 바꾼다.
        onOpenAutoFocus={(e) => {
          aiAware.contentProps.onOpenAutoFocus(e)
          if (e.defaultPrevented) return
          e.preventDefault()
          ;(e.currentTarget as HTMLElement | null)?.focus()
        }}
        onKeyDown={onKeyDown}
        data-testid="attachment-viewer"
      >
        {/* 배경 레이어 — 루트는 투명, 배경색은 여기. 아래로 닫기 중 이 레이어만 옅어진다. */}
        <div ref={setBackdrop} aria-hidden data-testid="viewer-backdrop" className="pointer-events-none absolute inset-0 -z-10 bg-background" />
        {/* 모바일: 본문 위에 겹치는 상단 바(✕·이름·순번·⋯) — 데스크톱 헤더 대신. */}
        {mobile && (
          <ViewerMobileTopBar
            item={item}
            meta={mobileMeta}
            hidden={barsHidden}
            barRef={topBarRef}
            share={
              <>
                {itemStar && <ViewerStarButton star={itemStar} className="size-11 text-foreground" />}
                {shareTarget && <ShareSheetButton target={shareTarget} aboveAiSheet={lifted} className="text-foreground" />}
              </>
            }
            // 모바일 ⋯ 에는 링크 항목을 두지 않는다 — 링크는 ⬆︎ 시트에 모았다(WP-1234).
            more={<ViewerMoreMenu item={item} />}
          />
        )}
        {!mobile && (
          <header className="flex items-center gap-3 border-b border-border px-4 py-2">
            <div className="flex size-9 shrink-0 items-center justify-center rounded-md bg-muted" aria-hidden>
              <FileTypeIcon mimeType={item.mimeType} className="h-5 w-5" />
            </div>
            {/* 크기·순번·쪽 메타를 다이얼로그 설명으로 쓴다. */}
            {/* AI 옆 패널·도움말이 열렸든 닫혔든 상단 가운데 AI·검색·「?」 묶음이 머리 줄 위에 뜬다(WP-3483·WP-3490) — 제목과 단추 줄이 늘 표식을 달아 서로 비켜선다.
                앱 셸 밖(공유 링크)에는 묶음이 없어 표식을 읽는 곳이 없으므로 아무 영향이 없다. */}
            <ViewerHeaderTitle item={item} meta={meta} modal={aiAware.covers} />
            {/* 상단 가운데 묶음이 이 단추 앞에서 멈추게 하는 표식(WP-3483, useAiActionsWidth). */}
            <div className="flex shrink-0 items-center gap-1" data-ai-cover-actions="">
              {/* 본문이 머리줄에 내놓는 컨트롤 자리(WP-1282) — 지금은 HTML 스크립트 컨트롤(점검 칩·실행 스위치)이 포털로 들어온다. 비면 자리를 차지하지 않는다. */}
              <div ref={setToolbarSlot} className="flex items-center gap-1 empty:hidden" data-testid="viewer-toolbar-slot" />
              {/* Office 웹 편집(WP-3355) — 편집 주소가 있는 항목(Microsoft 365 의 docx·xlsx·pptx)만. */}
              {item.officeEditUrl && !item.unavailable && (
                <Button asChild size="sm" className="pointer-coarse:h-11">
                  <a href={item.officeEditUrl} target="_blank" rel="noopener noreferrer" data-testid="viewer-office-edit">
                    <SquarePen />
                    Office에서 편집
                  </a>
                </Button>
              )}
              {/* 헤더 아이콘 버튼(다운로드·☁)의 툴팁은 한 Provider 를 나눠 쓴다 — 버튼 사이를 옮겨 갈 때 지연 없이 바로 바뀐다.
                  폴더 창이 닫혀 포커스가 ☁ 로 돌아오면 ☁ 툴팁이 뜰 수 있고 첫 Esc 는 그 툴팁을 닫는다 — 다운로드·🔗 와 같은 Radix 기본 동작이다.
                  (☁ 는 조회 중에도 disabled 가 아닌 aria-disabled 라 포커스를 잃지 않아, 폴더 창이 닫히면 실제로 ☁ 로 돌아온다.) */}
              <TooltipProvider delayDuration={300}>
                {!item.unavailable && (
                  <Tooltip>
                    <TooltipTrigger asChild>
                      <Button
                        variant="ghost"
                        size="icon"
                        className="pointer-coarse:size-11"
                        onClick={() => void downloadViewerItem(item, blob)}
                        aria-label="다운로드"
                        data-testid="preview-download"
                      >
                        <Download />
                      </Button>
                    </TooltipTrigger>
                    {/* 툴팁도 body 로 포털되므로 뷰어와 같은 다크 토큰을 쓰게 dark 를 단다. */}
                    <TooltipContent side="bottom" className="dark">
                      다운로드
                    </TooltipContent>
                  </Tooltip>
                )}
                {/* ☁ 드라이브에 저장 — 아이콘만이라 다운로드처럼 툴팁으로 무엇인지 보인다(WP-1525). ⋯ 에는 같은 항목을 두지 않는다. */}
                {importTarget != null && (
                  <Tooltip>
                    <TooltipTrigger asChild>
                      <Button
                        variant="ghost"
                        size="icon"
                        aria-label="드라이브에 저장"
                        // 조회 중에는 aria-disabled 로만 막는다(포커스 유지 — 위 importer 주석). 모양은 Button 의 disabled 와 같게 흐리고 포인터를 막는다.
                        aria-disabled={!canImport || undefined}
                        className="pointer-coarse:size-11 aria-disabled:pointer-events-none aria-disabled:opacity-50"
                        onClick={startImport}
                      >
                        <Cloud />
                      </Button>
                    </TooltipTrigger>
                    <TooltipContent side="bottom" className="dark">
                      드라이브에 저장
                    </TooltipContent>
                  </Tooltip>
                )}
              </TooltipProvider>
              {panelAvailable && (
                <Button
                  variant="ghost"
                  size="icon"
                  className={cn('pointer-coarse:size-11', ghostToggleClass(panelOpen))}
                  aria-label="AI 요약"
                  aria-pressed={panelOpen}
                  onClick={() => togglePanel(!panelOpen)}
                >
                  {/* 켜짐이면 토글의 상태색(primary)을 상속, 꺼짐일 때만 AI 색 — §7.2 상태 색 우선 */}
                  <AiIcon className={cn(!panelOpen && 'text-ai-accent')} />
                </Button>
              )}
              {/* WP-1698 ☆ 별표 — 드라이브 파일을 보는 곳만 넘긴다. */}
              {itemStar && <ViewerStarButton star={itemStar} />}
              {/* WP-1234 🔗 — ⋯ 의 예전 「링크 복사」를 헤더로 꺼냈다. 툴팁은 body 포털이라 뷰어와 같은 다크 토큰을 단다. */}
              {shareTarget && <CopyLinkButton target={shareTarget} className="pointer-coarse:size-11" tooltipClassName="dark" />}
              <ViewerMoreMenu item={item} shareTarget={shareTarget} />
              <div className="mx-1 h-5 w-px bg-border" aria-hidden />
              <DialogClose asChild>
                <Button variant="ghost" size="icon" className="pointer-coarse:size-11" aria-label="닫기">
                  <X />
                </Button>
              </DialogClose>
            </div>
          </header>
        )}
        {/* 본문 영역 + 사이드 패널 — lg 미만은 세로로 쌓고, lg 이상은 오른쪽 열. › 는 본문 영역 끝(= 패널 왼쪽)에 붙는다. */}
        <div className="relative flex min-h-0 flex-1 flex-col lg:flex-row">
          <div className="relative flex min-h-0 min-w-0 flex-1 flex-col">
            {/* 항목별로 상태가 초기화되도록 key. */}
            {/* 무대 — 터치 제스처·끌기 이동·핀치 미리보기의 대상. 바·‹ ›·시트는 무대 밖이라 그 위의 터치는 제스처가 아니다. */}
            <div
              ref={setStage}
              data-testid="viewer-stage"
              data-viewer-stage={stageTouch}
              data-zoom={zoom}
              className="flex min-h-0 min-w-0 flex-1 flex-col"
            >
              <ViewerBody
                // 형식도 넣는다 — 이름을 바꿔 같은 항목의 형식이 달라지면 앞 형식의 내용이 남지 않게 새로 붙인다.
                key={`${item.key}|${kind}`}
                item={item}
                zoom={zoom}
                onPage={onPage}
                chromeInset={mobile}
                barsHidden={barsHidden}
                onSource={setSource}
                media={mediaSession}
                onOpenPanel={openPanel}
                toolbarSlot={mobile ? null : toolbarSlot}
                scriptsAllowedHtml={scriptsAllowedHtml}
                onScriptsAllowedHtmlChange={setScriptsAllowedHtml}
                sideInset={mobile && items.length > 1}
              />
            </div>
            {nav.hasPrev && (
              <button
                ref={prevBtn}
                type="button"
                aria-label="이전 파일"
                // 바와 함께 숨김 — inert 로 접근성 트리·Tab 순서에서도 뺀다.
                inert={barsHidden}
                onClick={() => go(-1)}
                className={cn(edgeBtnClass, 'left-3', barsHidden && 'pointer-events-none opacity-0')}
              >
                <ChevronLeft />
              </button>
            )}
            {nav.hasNext && (
              <button
                ref={nextBtn}
                type="button"
                aria-label="다음 파일"
                inert={barsHidden}
                onClick={() => go(1)}
                className={cn(edgeBtnClass, 'right-3', barsHidden && 'pointer-events-none opacity-0')}
              >
                <ChevronRight />
              </button>
            )}
            {/* 모바일 배치 + 터치는 확대를 핀치·두 번 탭으로 하므로 숨긴다(판정 R8 수정 — showZoomBar). */}
            {/* 모바일 배치(좁은 창 + 마우스)에서는 하단 겹침 액션 바 위로 띄운다 — 실측 높이(--viewer-bottom-chrome), 재기 전엔 4칸 바 + 안전영역. */}
            {showZoomBar && (
              <div
                data-testid="viewer-zoom-bar"
                className="absolute bottom-3 left-1/2 z-10 flex -translate-x-1/2 items-center gap-1 rounded-full border border-border bg-black/60 px-1 text-white"
                style={mobile ? { bottom: 'calc(var(--viewer-bottom-chrome, calc(3.5rem + env(safe-area-inset-bottom))) + 0.75rem)' } : undefined}
              >
                <Button variant="ghost" size="icon" aria-label="축소" disabled={zoom <= ZOOM_MIN} onClick={zoomOut}>
                  <Minus />
                </Button>
                <Button variant="ghost" className="min-w-16 px-2 text-xs" aria-label="맞춤" onClick={zoomReset}>
                  {zoom === 1 ? '폭 맞춤' : `${Math.round(zoom * 100)}%`}
                </Button>
                <Button variant="ghost" size="icon" aria-label="확대" disabled={zoom >= ZOOM_MAX} onClick={zoomIn}>
                  <Plus />
                </Button>
              </div>
            )}
            {/* 스크린리더용 위치 안내 — 넘길 때 파일명과 순번을 읽어 준다. */}
            <p className="sr-only" aria-live="polite" data-testid="viewer-live">
              {items.length > 1 ? `${item.name}, ${items.length}개 중 ${idx + 1}번째` : ''}
            </p>
          </div>
          {showPanel && !mobile && <ViewerSidePanel item={item} panel={panel} onClose={() => togglePanel(false)} />}
        </div>
        {/* ✨ 를 쓸 수 없어도(AI 꺼짐·요약 403) 참조된 곳은 얇은 띠로 보인다 — 비어 있으면 아무것도 그리지 않는다. */}
        {/* 요약 판정 중('loading')에는 띠도 그리지 않는다 — 곧 패널로 옮겨 갈 수 있어 띠→패널 깜빡임을 막는다. */}
        {!mobile && !security && (summary === 'hidden' || summary === 'none') && item.backlinksDriveFileId != null && (
          <div className="max-h-32 shrink-0 overflow-y-auto border-t border-border px-4 py-3">
            <ViewerBacklinks driveFileId={item.backlinksDriveFileId} />
          </div>
        )}
        {/* 모바일 하단 4칸 바 — 참조된 곳 띠는 바 위 같은 겹침 레이어에 얹는다(판정 R11). */}
        {mobile && slots && shareState && (
          <ViewerActionBar
            barRef={setActionBarEl}
            slots={slots}
            share={shareState}
            summaryOpen={sheetOpen}
            hidden={barsHidden}
            covered={sheetOpen}
            onAction={onSlot}
          >
            {!security && (summary === 'hidden' || summary === 'none') && item.backlinksDriveFileId != null && (
              <div className="max-h-24 overflow-y-auto border-b border-border px-4 py-2">
                <ViewerBacklinks driveFileId={item.backlinksDriveFileId} />
              </div>
            )}
          </ViewerActionBar>
        )}
        {/* 모바일 AI 요약 — 본문 아래 쌓는 대신 하단 바 위에 겹치는 반 높이 시트(스펙 §4.2). */}
        {sheetOpen && <ViewerSummarySheet item={item} panel={panel} sheetRef={setSheetEl} onClose={closeSheet} />}
        {/* 폴더 선택 모달 — 뷰어 Dialog 안에 그려 포커스 트랩 안에 둔다. */}
        {importer.picker}
      </DialogContent>
    </Dialog>
  )
}
