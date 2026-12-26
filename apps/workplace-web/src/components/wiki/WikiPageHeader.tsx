import { ChevronDown, FileCode, History, Link, Link2, Link2Off, ListTree, Loader2, Lock, Mic, MoreHorizontal, MoveHorizontal, Share2, Trash2 } from 'lucide-react'
import { type ReactNode, type RefObject, useRef } from 'react'

import { AiLabel } from '@/components/ai/AiLabel'
import { aiSignalBadgeClass } from '@/components/ai/aiMarker'
import { AiSignalBadge } from '@/components/ai/AiSignalBadge'
import { Breadcrumb, type BreadcrumbItem } from '@/components/layout/Breadcrumb'
import { Page } from '@/components/layout/Page'
import { useHeaderTier } from '@/components/layout/useHeaderTier'
import { MobileDetailBar } from '@/components/mobile/MobileDetailBar'
import { useMobileDetailHeader } from '@/components/mobile/MobileDetailContext'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuShortcut,
  DropdownMenuTrigger,
} from '@/components/overlay/dropdown-menu'
import { CopyLinkButton } from '@/components/share/CopyLinkButton'
import { LinkMenuItems } from '@/components/share/LinkMenuItems'
import { copyShareLink } from '@/components/share/shareActions'
import { ShareSheetButton } from '@/components/share/ShareSheetButton'
import { Button } from '@/components/ui/button'
import { Switch } from '@/components/ui/switch'
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from '@/components/ui/tooltip'
import { useIsMobile } from '@/hooks/useIsMobile'
import { shareShortcutLabels, type ShareTarget } from '@/lib/shareTarget'
import { cn } from '@/lib/utils'

import { isAccessLost, isTerminalStatus, type SyncStatus } from '../../lib/collab/collabStatus'
import { EDIT_LOCKED_REASON } from '../../lib/wiki/editLock'
import { CompactTooltip } from './CompactTooltip'
import { GENERATE_ACTIONS, type GenerateActionKey } from './wikiAiActions'
import { shortAiAttributionLabel } from './wikiAiAttribution'
import { WikiEditLockBadge } from './WikiEditLockBadge'
import { WikiShareStateBadge } from './WikiShareStateBadge'
import { WikiStarButton, WikiStarMenuItem } from './WikiStarButton'
import { WikiSyncStatusChip } from './WikiSyncStatusChip'

/**
 * AI 사용 가능 상태 3분기 — 예전엔 boolean(canUseAi) 하나였고 false 면 메뉴 자체를 숨겨서
 * "기능 없음"·"권한 없음"·"아직 로딩 중"이 사용자에게 전부 동일하게 보였다(#733).
 * 이제 버튼은 항상 렌더하고 상태에 따라 비활성 + 사유를 텍스트로 노출한다(색·시각 단독 의존 금지).
 * 'previewing' 은 버전 미리보기 중(WP-282) — 가려진 라이브 노트에 AI 결과가 보이지 않게 쓰이지 않도록 막는다.
 */
export type WikiAiState = 'loading' | 'denied' | 'ready' | 'previewing'

/** aiState 별 비활성 사유 툴팁 문구. ready 면 툴팁 없이 활성. */
const AI_DISABLED_REASON: Record<Exclude<WikiAiState, 'ready'>, string> = {
  loading: '권한을 확인하는 중입니다',
  denied: '읽기 전용 권한이라 AI 작성을 사용할 수 없습니다',
  previewing: '버전 미리보기 중에는 AI 작성을 사용할 수 없습니다',
}

/** 머리 줄 단계 한계값(WP-3644) — 머리 줄 폭이 이보다 좁으면 compact(아이콘 단추)·narrow(⋯ 메뉴). */
const HEADER_TIER_LIMITS = { compact: 832, narrow: 608 }
/**
 * 칩을 줄이는 한계값(WP-3644) — 704px 미만인지만 본다(narrow 는 쓰지 않아 0). 그보다 좁으면 접속자·잠김·동기화·AI 표식을 아이콘·숫자만 남긴다.
 * 단추 단계와 따로 두는 까닭: 도움말을 연 1024·1280px 창(384·640px)은 칩까지 줄여야 제목이 남지만, 도움말 없는 1024px 창(744px)은
 * 단추만 줄여도 넉넉해 접속자 아바타와 칩 글자를 그대로 보인다.
 */
const HEADER_DENSE_LIMITS = { compact: 704, narrow: 0 }

/**
 * 노트 페이지 뷰 헤더 — 브레드크럼(조상 경로) + 동기화 상태 칩 + AI 액션 버튼 + 더보기(삭제).
 * 데스크톱은 공용 Page.Header(h-14·border-b) 셸에 브레드크럼 nav(시맨틱 필요)를 leading 으로 넣는다.
 *
 * AI 버튼 상시 노출이 핵심 — 이전엔 ⋯ 드롭다운 안에 "AI 초안 작성" 하나만 묻혀 있어
 * 노트 화면에 보이는 AI 어피던스가 사실상 0개였다(#733).
 */
export function WikiPageHeader({
  crumbs,
  syncStatus,
  aiState,
  aiBusy,
  aiAttributed,
  aiLabel = null,
  pagePath,
  spaceCrumb,
  onAiAction,
  onDelete,
  canDelete,
  onViewSource,
  onViewHistory,
  onUploadRecording,
  presence,
  shared = false,
  shareExpired = false,
  onShare,
  sharedBy,
  fullWidth = false,
  onFullWidthChange,
  fullWidthSaving = false,
  editLocked = false,
  onEditLockChange,
  editLockSaving = false,
  shareTarget,
  tocOn = false,
  onToggleToc,
  tocPopover,
  onOpenTocPopover,
  onOpenTocSheet,
  pageMenuRef,
}: {
  crumbs: { id: number; title: string }[]
  /** 실시간 동기화 상태(WP-287) — 예전 저장 상태(저장 중/저장됨/충돌)를 대체한다. */
  syncStatus: SyncStatus
  aiState: WikiAiState
  aiBusy: boolean
  // #736: 이 페이지에 AI 생성 이력이 있는지 — 우측 AI 액션 버튼(기능 트리거)과는 별개로 좌측
  // 브레드크럼 옆에 콘텐츠 출처 신호를 노출한다(중첩 판정은 설계 문서 §5 참고).
  aiAttributed: boolean
  /**
   * AI 가 페이지 전체를 쓴 노트(리포트, WP-1483)의 출처 문구 — 「AI 작성」 / 「AI 작성 · 양동희 수정 오늘 10:12」.
   * 있으면 「AI 생성」 칩 자리에 이 글을 보인다(모바일·데스크톱 모두). 없으면(null) 지금처럼 aiAttributed 로 「AI 생성」.
   * AI 사용 이력이 있는 페이지에서만 나오므로 aiAttributed 가 참일 때만 넘긴다.
   */
  aiLabel?: string | null
  /** 같은 노트 안 페이지 주소 — 경로의 조상 항목이 이 주소로 가는 링크가 된다(공유 화면이면 공유 링크 안 주소). */
  pagePath: (pageId: number) => string
  /** 경로 시작점인 공간(§B-1 「시작점」, WP-979). 공유 링크 화면은 공간을 볼 수 없어 넘기지 않는다 — 공유한 맨 위 페이지가 시작점이다. */
  spaceCrumb?: { name: string; to: string }
  onAiAction: (action: GenerateActionKey) => void
  onDelete: () => void
  /** 페이지를 지울 수 있는지(WP-602) — 읽기 전용(VIEWER)이면 「페이지 삭제」를 감춘다(눌러도 403). */
  canDelete: boolean
  /** 마크다운 소스 모달 열기(#753). 읽기 권한만 있으면 되므로 canEdit 과 무관하게 노출한다. */
  onViewSource: () => void
  /** 버전 기록 열기(WP-282). 읽기 권한만 있으면 볼 수 있다 — 복원 버튼만 편집 권한으로 가린다. 없으면 항목을 두지 않는다. */
  onViewHistory?: () => void
  /** 회의 녹음 파일 고르기 열기(WP-3232). 올릴 수 있을 때(켜짐·편집 권한·일반 노트)만 넘긴다 — 없으면 「녹음」 메뉴를 두지 않는다. 휴대폰은 ⋯ 메뉴 안 항목. */
  onUploadRecording?: () => void
  /**
   * 접속자 아바타(WP-173) — WikiEditor 가 만든다. 다른 접속자가 없으면 아무것도 그리지 않는다. 동기화 칩 앞에 둔다(시안 collab-overview).
   * 좁은 머리 줄(WP-3644, 704px 미만)이면 condensed — 여럿을 인원수 동그라미 하나로 줄여 제목 자리를 지킨다.
   */
  presence?: (opts: { condensed: boolean }) => ReactNode
  /** 이 페이지를 링크로 공유 중인지(WP-579) — 버튼이 「공유 중」으로 바뀌고 모바일은 제목 옆에 표시한다. */
  shared?: boolean
  /** 공유 설정은 남았지만 만료돼 링크가 열리지 않는지(WP-1086) — 버튼이 「공유 만료」로 바뀌고 모바일은 제목 옆에 흐리게 표시한다. */
  shareExpired?: boolean
  /** 공유 창 열기(WP-579). 공유를 바꿀 수 없는 사람(읽기 전용·공유 링크로 들어온 사람)에겐 넘기지 않아 버튼을 두지 않는다. */
  onShare?: () => void
  /**
   * 공유 링크로 연 화면이면 공유한 사람·권한(WP-579) — 머리 오른쪽에 「○○님이 공유」로 보인다.
   * 보기 전용은 동기화 칩이 이미 「읽기 전용」으로 알리므로 편집 가능일 때만 덧붙인다.
   */
  sharedBy?: { name: string; canEdit: boolean }
  /** 본문을 화면 폭 전체로 펼친 페이지인지(WP-793) — ⋯ 메뉴 스위치의 현재 상태. */
  fullWidth?: boolean
  /** 「전체 폭」 바꾸기(WP-793). 편집할 수 없는 사람에겐 넘기지 않아 항목을 두지 않는다. 휴대폰은 이미 화면 폭을 다 써서 감춘다. */
  onFullWidthChange?: (next: boolean) => void
  /** 「전체 폭」 저장 중 — 항목을 잠가 연타로 요청이 겹치지 않게 한다. */
  fullWidthSaving?: boolean
  /** 수정 잠금 상태(WP-3210) — 잠기면 「잠김」 칩을 보이고 전체 폭·AI 작성을 막는다. */
  editLocked?: boolean
  /** 「수정 잠금」 바꾸기(WP-3210). 편집할 수 없는 사람에겐 넘기지 않아 스위치를 두지 않는다. 휴대폰 메뉴에도 둔다. */
  onEditLockChange?: (next: boolean) => void
  /** 「수정 잠금」 저장 중 — 스위치를 잠가 연타를 막는다. */
  editLockSaving?: boolean
  /** 지금 보는 노트의 링크(WP-1234) — 데스크톱 🔗·⋯ 「브라우저에서 열기」, 모바일 ⬆︎ 시트. */
  shareTarget?: ShareTarget
  /** WP-3209: 목차 고정 패널을 켠 상태 — 넓은 화면의 「목차」 단추 aria-pressed. */
  tocOn?: boolean
  /** WP-3209: 넓은 화면(패널 가능)의 「목차」 단추를 눌렀을 때. 없으면 단추를 두지 않는다. */
  onToggleToc?: () => void
  /** WP-3209: 패널을 둘 폭이 모자란 넓은 화면의 「목차」 — WikiEditor 가 만든 펼침 목록(단추 포함). 있으면 단추 대신 이것을 둔다. 좁은 머리 줄(WP-3644)이면 아이콘만(iconOnly) 또는 ⋯ 에 붙여(anchorRef) 띄운다. */
  tocPopover?: (opts: { iconOnly: boolean; anchorRef?: RefObject<HTMLButtonElement | null> }) => ReactNode
  /** WP-3644: 좁은 머리 줄의 ⋯ 「목차」 — 펼침 목록을 연다. tocPopover 와 함께 넘긴다. */
  onOpenTocPopover?: () => void
  /** WP-3209: 모바일 ⋯ 메뉴 「목차」 — 아래 시트를 연다. 없으면 항목을 두지 않는다. */
  onOpenTocSheet?: () => void
  /** ⋯ 「페이지 메뉴」 단추(WP-3555) — 여기서 연 화면(버전 기록)이 닫히며 초점이 사라지면 WikiEditor 가 이 단추로 돌린다. */
  pageMenuRef?: RefObject<HTMLButtonElement | null>
}) {
  const isMobile = useIsMobile()
  // WP-3644: 사이드 패널이 머리 줄을 좁히면 단추를 줄인다. compact = 아이콘·일부를 ⋯ 로, narrow = 더 많이 ⋯ 로. 모바일 헤더는 따로라 단계를 쓰지 않는다.
  const tier = useHeaderTier(HEADER_TIER_LIMITS)
  const narrow = !isMobile && tier === 'narrow'
  const compact = !isMobile && tier !== 'full'
  const denseTier = useHeaderTier(HEADER_DENSE_LIMITS)
  const dense = !isMobile && denseTier !== 'full'
  // ⋯ 단추 — 좁을 때 목차 목록이 여기에 붙는다. 부모가 ref 를 주면 그것을 함께 쓴다.
  const ownMenuRef = useRef<HTMLButtonElement>(null)
  const menuRef = pageMenuRef ?? ownMenuRef
  // ⋯ 「목차」가 할 일 — 모바일은 아래 시트, narrow 는 펼침 목록(패널 폭이면 패널 켜기).
  const menuToc = isMobile ? onOpenTocSheet : narrow ? (onOpenTocPopover ?? onToggleToc) : undefined
  // 출처 표지(모바일 제목 옆 칩·데스크톱 경로 뒤 칩)의 문구를 한 번에 정한다 — 리포트(WP-1483)면 aiLabel 의 「AI 작성」 문구,
  // 아니면 AI 생성 이력(#736)의 「AI 생성」. 리포트 모바일 칩은 좁은 폭이라 짧은 표지만 보이고 전체 문구는 title·스크린리더 글로 둔다.
  const aiBadge = aiLabel
    ? {
        mobileTitle: aiLabel,
        mobileText: (
          <>
            <span aria-hidden="true">{shortAiAttributionLabel(aiLabel)}</span>
            <span className="sr-only">{aiLabel}</span>
          </>
        ),
        // 데스크톱 경로 칸은 좁게 묶여 있어(#830) 제목이 우선이다 — 칩은 항상 짧은 「AI 작성」만 보이고,
        // 「{이름} 수정 {시각}」 같은 수정 정보를 담은 전체 문구는 호버(title)·스크린리더 글로 둔다.
        desktopReason: aiLabel,
        desktopClassName: 'whitespace-nowrap',
        desktopText: (
          <>
            {/* 좁으면 배지의 AI 아이콘만 보인다(WP-3644). */}
            {!dense && <span aria-hidden="true">AI 작성</span>}
            <span className="sr-only">{aiLabel}</span>
          </>
        ),
      }
    : aiAttributed
      ? {
          mobileTitle: 'AI가 생성한 콘텐츠를 포함합니다',
          mobileText: (
            <>
              AI 생성<span className="sr-only"> 콘텐츠 포함</span>
            </>
          ),
          desktopReason: 'AI가 생성한 콘텐츠를 포함합니다',
          desktopClassName: undefined,
          desktopText: dense ? (
            <span className="sr-only">생성 포함</span>
          ) : (
            <>
              AI<span className="sr-only"> 생성 포함</span>
            </>
          ),
        }
      : null
  // 공유 링크 화면(sharedBy 있음)엔 AI 작성을 두지 않는다 — 스페이스 멤버 전용 기능이다(WP-579).
  const aiHidden = sharedBy != null
  // 모바일 상세 분기 안이면 등록(→ 레이아웃 뒤로가기 바 숨김) 후 병합 헤더로 그린다(U2-8).
  const detail = useMobileDetailHeader(isMobile)
  // 툴팁 사유는 권한/로딩 사유만 노출(생성 중은 버튼 라벨이 "생성 중…"으로 이미 자명).
  // 잠긴 페이지(WP-3210)는 AI 작성도 서버가 거절하므로 사유로 보인다 — 권한·로딩 사유가 있으면 그쪽이 먼저.
  const disabledReason = aiState === 'ready' ? (editLocked ? EDIT_LOCKED_REASON : null) : AI_DISABLED_REASON[aiState]
  // 브레드크럼 = (공간) + 조상들 + 현재 페이지(마지막). 현재는 모바일 제목·숨은 h1 에도 쓴다.
  const current = crumbs.at(-1)
  const breadcrumbItems: BreadcrumbItem[] = [
    ...(spaceCrumb ? [{ key: 'space', label: spaceCrumb.name, title: spaceCrumb.name, to: spaceCrumb.to, testId: 'wiki-breadcrumb-space' }] : []),
    ...crumbs.map((c, i) =>
      i === crumbs.length - 1
        ? { key: c.id, label: c.title, title: c.title, testId: 'wiki-breadcrumb-current' }
        : { key: c.id, label: c.title, title: c.title, to: pagePath(c.id), testId: 'wiki-breadcrumb-ancestor' },
    ),
  ]

  /**
   * AI 버튼 본체. 아이콘 간격은 Button cva 가 자동 적용하므로 gap 유틸을 직접 붙이지 않는다
   * (디자인시스템 07 아이콘 규격). AI 마커는 직접 조립하지 않고 AiLabel 프리미티브를 쓴다(07 재사용 의무).
   * 기본 크기(h-9 = 36px, rounded-md = 8px)를 써서 이웃 아이콘 단추(즐겨찾기·링크 복사·페이지 메뉴)와 높이를 통일한다(WP-3096).
   *
   * disabled 대신 aria-disabled 를 쓰는 이유: 진짜 disabled 는 pointer-events-none + tab 제외라
   * 사유 툴팁이 hover·focus 어느 경로로도 열리지 않는다. 포커스 가능 상태를 유지하고
   * aria-disabled + 색/불투명도로 비활성을 전달한다(components/ui/calendar.tsx 의 in-repo 선례).
   * 불투명도를 버튼 요소가 아니라 자식에만 적용하는 이유: 요소에 걸면 focus-visible 링(box-shadow)까지
   * 함께 흐려져, 포커스 가능하게 남겨둔 이 버튼의 포커스 대비 전제가 깨진다.
   */
  const aiTrigger = (
    <Button
      type="button"
      variant="outline"
      aria-disabled={disabledReason != null || aiBusy}
      className={
        disabledReason != null || aiBusy
          ? 'text-muted-foreground [&_span]:text-muted-foreground [&_svg]:opacity-50'
          : undefined
      }
      data-testid="wiki-ai-header-button"
    >
      {aiBusy ? (
        <>
          <Loader2 className="animate-spin motion-reduce:animate-none" aria-hidden="true" />
          생성 중…
        </>
      ) : (
        <AiLabel>AI</AiLabel>
      )}
      <ChevronDown className="text-muted-foreground" aria-hidden="true" />
    </Button>
  )

  // 동기화 상태 칩 — 모바일은 헤더 폭(제목)을 지키려 정상일 땐 점 하나, 문제가 있을 때만 짧은 글자로 커진다.
  const syncChip = <WikiSyncStatusChip status={syncStatus} compact={isMobile || narrow} iconOnly={dense} />
  // 「잠김」 칩(WP-3210) — 메뉴를 열지 않아도 잠긴 페이지임을 알린다. 글자와 아이콘을 함께 쓴다(색 단독 금지).
  const lockChip = editLocked ? <WikiEditLockBadge compact={dense} /> : null
  // AI 액션 — 비활성이면 사유 툴팁, 활성이면 생성 메뉴.
  const aiControl = (
    <>
      {disabledReason ? (
        /* 비활성 — 드롭다운을 달지 않고 사유 툴팁만 연결한다. */
        <TooltipProvider>
          <Tooltip>
            <TooltipTrigger asChild>{aiTrigger}</TooltipTrigger>
            <TooltipContent side="bottom" data-testid="wiki-ai-header-reason">
              {disabledReason}
            </TooltipContent>
          </Tooltip>
        </TooltipProvider>
      ) : (
        <DropdownMenu>
          {/* 생성 중에는 메뉴를 열지 않는다 — 동시 스트림 방지(에디터 latest-wins 와 중복 방어). */}
          <DropdownMenuTrigger asChild disabled={aiBusy}>
            {aiTrigger}
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end" className="w-64">
            {GENERATE_ACTIONS.map((a) => (
              <DropdownMenuItem
                key={a.key}
                data-testid={`wiki-ai-header-${a.key}`}
                onSelect={() => setTimeout(() => onAiAction(a.key), 0)}
                className="flex-col items-start space-y-1"
              >
                <span className="text-sm font-medium leading-5">{a.label}</span>
                <span className="text-xs leading-4 text-muted-foreground">{a.hint}</span>
              </DropdownMenuItem>
            ))}
          </DropdownMenuContent>
        </DropdownMenu>
      )}
    </>
  )
  // 공유 버튼(WP-579) — 공유 중이면 「공유 중」으로 바뀌어 지금 스페이스 밖에 열려 있다는 것을 늘 보여 준다.
  // 만료된 공유는 링크가 열리지 않으므로 흐린 「공유 만료」로 — 설정은 남아 공유 창에서 만료를 미루면 다시 열린다(WP-1086).
  const shareState: ShareState = shared ? 'live' : shareExpired ? 'expired' : 'none'
  const shareUi = SHARE_UI[shareState]
  // 공유 버튼도 기본 크기(h-9, rounded-md)로 맞춰 헤더 액션 높이를 통일한다(WP-3096).
  const canOpenShare = onShare != null && !isAccessLost(syncStatus)
  const shareButton = canOpenShare && !narrow && (
    <CompactTooltip label={shareUi.button} enabled={compact}>
      <Button
        type="button"
        variant="outline"
        size={compact ? 'icon' : 'default'}
        onClick={onShare}
        data-testid="wiki-share-button"
        className={shareUi.className}
      >
        <shareUi.Icon aria-hidden="true" />
        <span className={compact ? 'sr-only' : undefined}>{shareUi.button}</span>
      </Button>
    </CompactTooltip>
  )
  // 즐겨찾기 별(WP-1765) — 현재 페이지(경로의 마지막) 기준. 공유 링크로 들어온 화면은 내 노트 접근이 아니라(서버가 멤버만 받는다)
  // 두지 않고, 지워졌거나 접근을 잃은 노트도 별을 눌러도 404 뿐이라 감춘다.
  // narrow 는 제목 자리를 지키려 같은 조건으로 ⋯ 메뉴에 둔다(WP-3644).
  const starPageId = current && !sharedBy && !isAccessLost(syncStatus) ? current.id : null
  const starButton = starPageId != null && !narrow ? <WikiStarButton pageId={starPageId} /> : null
  const presenceView = presence?.({ condensed: dense })
  // 공유 링크 화면 표시(WP-579) — 스페이스 화면이 아니라 누군가 링크로 보여 준 페이지라는 것.
  const sharedNote = sharedBy && (
    <span
      data-testid="wiki-page-shared-by"
      className="inline-flex min-w-0 items-center gap-1 rounded-full bg-primary/10 px-2 py-0.5 text-xs text-primary"
    >
      <Link2 className="size-3.5 shrink-0" aria-hidden="true" />
      <span className="truncate">
        {sharedBy.name}님이 공유{sharedBy.canEdit && ' · 편집 가능'}
      </span>
    </span>
  )
  // 「녹음」 메뉴(WP-3232, 데스크톱) — 항목은 「파일 올리기」 하나. 휴대폰·좁은 머리 줄은 아래 ⋯ 메뉴 안에 같은 항목을 둔다.
  const recordingControl =
    onUploadRecording && !isMobile && !compact && !isAccessLost(syncStatus) ? (
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button type="button" variant="outline" data-testid="wiki-recording-menu">
            <Mic aria-hidden="true" />
            녹음
            <ChevronDown aria-hidden="true" />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end">
          <DropdownMenuItem data-testid="wiki-recording-upload" onSelect={() => setTimeout(onUploadRecording, 0)}>
            파일 올리기
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
    ) : null
  // 페이지 메뉴(마크다운 소스·버전 기록·삭제).
  const pageMenu = (
    <DropdownMenu>
      <DropdownMenuTrigger
        ref={menuRef}
        aria-label="페이지 메뉴"
        data-testid="wiki-page-menu"
        // 모바일 병합 헤더에선 44px 터치 타깃, 데스크톱은 이웃(즐겨찾기·링크 복사)과 같은 36px(WP-2845).
        // 터치 태블릿(데스크톱 배치·굵은 포인터)에선 이웃 즐겨찾기처럼 44px 로 맞춘다.
        className={cn(
          // 데스크톱 이웃 단추(Button)와 라운드(rounded-md)를 맞춘다(WP-3096).
          'flex shrink-0 items-center justify-center rounded-md text-muted-foreground hover:bg-accent hover:text-foreground',
          isMobile ? 'h-11 w-11' : 'size-9 pointer-coarse:size-11',
        )}
      >
        <MoreHorizontal className="h-4 w-4" aria-hidden="true" />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className={isMobile || narrow ? 'w-64' : undefined}>
        {/* 「전체 폭」(WP-793) — 페이지마다 한 번 정해 두는 보기 설정이라 헤더 버튼이 아니라 메뉴 맨 위에 둔다.
            스위치 모양으로 지금 상태를 바로 보이고, 눌러도 메뉴를 닫지 않아(preventDefault) 뒤에서 넓어지는 본문을 보고 되돌릴 수 있다.
            스위치는 보이기만 하는 장식이다 — 상태는 항목의 menuitemcheckbox·aria-checked 가 알린다(메뉴 항목 안에 버튼을 두지 않으려고).
            DropdownMenuCheckboxItem 은 왼쪽에 체크 표시 자리를 고정으로 둬 스위치 모양과 맞지 않아 일반 항목에 역할만 붙인다. */}
        {/* 종단 상태(삭제·접근 상실·로그인 필요·새 버전)엔 저장이 실패할 뿐이라 두지 않는다. */}
        {!isMobile && onFullWidthChange && !isTerminalStatus(syncStatus) && (
          <>
            <DropdownMenuItem
              role="menuitemcheckbox"
              aria-checked={fullWidth}
              data-testid="wiki-menu-full-width"
              // 잠긴 페이지는 폭도 못 바꾼다(WP-3210) — 이유를 title 로 알린다.
              title={editLocked ? EDIT_LOCKED_REASON : undefined}
              // title 은 보조기술에 안 읽히는 경우가 있어 막힌 이유를 설명으로도 단다.
              aria-description={editLocked ? EDIT_LOCKED_REASON : undefined}
              disabled={fullWidthSaving || editLocked}
              onSelect={(e) => {
                e.preventDefault()
                onFullWidthChange(!fullWidth)
              }}
            >
              <MoveHorizontal className="mr-2 h-4 w-4" aria-hidden="true" /> 전체 폭
              <Switch size="sm" checked={fullWidth} tabIndex={-1} aria-hidden="true" className="pointer-events-none ml-auto" />
            </DropdownMenuItem>
            {!onEditLockChange && <DropdownMenuSeparator />}
          </>
        )}
        {/* 「수정 잠금」(WP-3210) — 전체 폭 바로 다음. 전체 폭과 달리 휴대폰에도 둔다. 잠금은 권한이 아니라 편집 권한자가 켜고 끈다. */}
        {onEditLockChange && !isTerminalStatus(syncStatus) && (
          <>
            <DropdownMenuItem
              role="menuitemcheckbox"
              aria-checked={editLocked}
              data-testid="wiki-menu-edit-lock"
              disabled={editLockSaving}
              onSelect={(e) => {
                e.preventDefault()
                onEditLockChange(!editLocked)
              }}
            >
              <Lock className="mr-2 h-4 w-4" aria-hidden="true" /> 수정 잠금
              <Switch size="sm" checked={editLocked} tabIndex={-1} aria-hidden="true" className="pointer-events-none ml-auto" />
            </DropdownMenuItem>
            <DropdownMenuSeparator />
          </>
        )}
        {/* 모바일: 헤더의 AI ▾ 대신 이 메뉴 맨 위 "AI 작성" 묶음(U3-R1) — 헤더의 AI 아이콘은 ✦(어시스턴트) 하나로 둔다.
            터치엔 툴팁이 없으므로 비활성 사유는 묶음 머리에 글자로 보인다(흐리게 칠하지 않음).
            좁은 머리 줄(WP-3644)도 같은 묶음을 쓴다. */}
        {(isMobile || narrow) && !aiHidden && (
          <>
            <DropdownMenuLabel className="text-xs text-muted-foreground">AI 작성</DropdownMenuLabel>
            {(disabledReason ?? (aiBusy ? '생성 중…' : null)) && (
              <p data-testid="wiki-ai-menu-reason" className="px-2 pb-1 text-xs text-foreground">
                {disabledReason ?? '생성 중…'}
              </p>
            )}
            {GENERATE_ACTIONS.map((a) => (
              <DropdownMenuItem
                key={a.key}
                data-testid={`wiki-ai-header-${a.key}`}
                disabled={disabledReason != null || aiBusy}
                onSelect={() => setTimeout(() => onAiAction(a.key), 0)}
                className="flex-col items-start gap-0.5"
              >
                <span className="text-sm font-medium leading-5">{a.label}</span>
                <span className="text-xs leading-4 text-muted-foreground">{a.hint}</span>
              </DropdownMenuItem>
            ))}
            <DropdownMenuSeparator />
          </>
        )}
        {/* 모바일 공유(WP-579)는 헤더 ⬆︎ 시트의 「외부 공유 링크…」로 옮겼다(WP-1234). */}
        {narrow && starPageId != null && <WikiStarMenuItem pageId={starPageId} />}
        {/* 좁은 머리 줄(WP-3644)에서 빠진 「공유」·🔗 — 링크 복사는 클립보드 권한 때문에 누른 그 자리에서 부른다. */}
        {narrow && canOpenShare && (
          <DropdownMenuItem data-testid="wiki-menu-share" onSelect={() => setTimeout(onShare, 0)}>
            <shareUi.Icon className="mr-2 h-4 w-4" aria-hidden="true" /> {shareUi.button}
          </DropdownMenuItem>
        )}
        {compact && shareTarget && (
          <DropdownMenuItem data-testid="wiki-menu-copy-link" onSelect={() => void copyShareLink(shareTarget)}>
            <Link className="mr-2 h-4 w-4" aria-hidden="true" /> 링크 복사
            <DropdownMenuShortcut>{shareShortcutLabels().link}</DropdownMenuShortcut>
          </DropdownMenuItem>
        )}
        {/* 데스크톱 링크 항목(WP-1234·WP-1235) — 「채팅·이슈로 보내기…」, 설치된 앱이면 「브라우저에서 열기」. */}
        {!isMobile && shareTarget && (
          <>
            <LinkMenuItems target={shareTarget} />
            <DropdownMenuSeparator />
          </>
        )}
        {/* WP-3209 목차 — 모바일은 아래 시트, 좁은 머리 줄(WP-3644)은 펼침 목록. */}
        {menuToc && (
          <DropdownMenuItem data-testid="wiki-menu-toc" onSelect={() => setTimeout(menuToc, 0)}>
            <ListTree className="mr-2 h-4 w-4" aria-hidden="true" /> 목차
          </DropdownMenuItem>
        )}
        {/* 휴대폰·좁은 머리 줄의 녹음 올리기(WP-3232·WP-3644) — 넓으면 헤더 「녹음」 메뉴가 맡는다. */}
        {(isMobile || compact) && onUploadRecording && !isAccessLost(syncStatus) && (
          <DropdownMenuItem data-testid="wiki-menu-recording-upload" onSelect={() => setTimeout(onUploadRecording, 0)}>
            <Mic className="mr-2 h-4 w-4" aria-hidden="true" /> 녹음 · 파일 올리기
          </DropdownMenuItem>
        )}
        {/* 소스 보기는 읽기 권한만으로 충분하다 — 이 드롭다운 자체가 권한 분기 밖에 있다. */}
        <DropdownMenuItem
          data-testid="wiki-menu-source"
          onSelect={() => setTimeout(onViewSource, 0)}
        >
          <FileCode className="mr-2 h-4 w-4" aria-hidden="true" /> 마크다운 소스
        </DropdownMenuItem>
        {/* 버전 기록(WP-282) — 지워졌거나 접근을 잃은 노트는 기록을 받을 수 없어(404/403) 감춘다. */}
        {onViewHistory && !isAccessLost(syncStatus) && (
          <DropdownMenuItem
            data-testid="wiki-menu-history"
            onSelect={() => setTimeout(onViewHistory, 0)}
          >
            <History className="mr-2 h-4 w-4" aria-hidden="true" /> 버전 기록
          </DropdownMenuItem>
        )}
        {/* 이미 지워졌거나 접근을 잃은 노트(종료 상태)는 지울 수 없다 — 눌러도 404 뿐이라 항목(과 구분선)을 감춘다. */}
        {!isAccessLost(syncStatus) && canDelete && (
          <>
            <DropdownMenuSeparator />
            <DropdownMenuItem
              variant="destructive"
              data-testid="wiki-menu-delete"
              onSelect={() => setTimeout(onDelete, 0)}
            >
              <Trash2 className="mr-2 h-4 w-4" aria-hidden="true" /> 페이지 삭제
            </DropdownMenuItem>
          </>
        )}
      </DropdownMenuContent>
    </DropdownMenu>
  )

  // 모바일 상세(노트 페이지): 레이아웃 뒤로가기 바와 두 줄로 쌓지 않고 ‹·✦ 를 품은 한 줄 헤더로 병합한다(U1-1 방식).
  // 제목 = 현재 페이지(브레드크럼 마지막) — 조상 경로는 좁은 폭에서 생략한다.
  if (detail) {
    // AI 생성 이력(#736)은 메뉴를 열지 않아도 보이게 제목 바로 뒤 작은 글자 칩으로(U3-C1) — ✦ 아이콘은 붙이지 않는다(R1: 헤더의 AI 아이콘은 ✦ 하나).
    return (
      <MobileDetailBar
        data-testid="wiki-page-header"
        title={current?.title ?? detail.title}
        titleAccessory={
          // 공유 중 표식과 AI 생성 표식은 서로 다른 신호라 함께 보인다(제목이 먼저 말줄임되고 표식은 줄어들지 않는다).
          shareState !== 'none' || aiAttributed ? (
            <>
              {shareState !== 'none' && <WikiShareStateBadge expired={shareState === 'expired'} showLabel />}
              {aiBadge && (
                <span
                  data-testid="wiki-page-ai-attribution-badge"
                  title={aiBadge.mobileTitle}
                  className={cn(aiSignalBadgeClass('info'), 'shrink-0 whitespace-nowrap text-[11px]')}
                >
                  {aiBadge.mobileText}
                </span>
              )}
            </>
          ) : undefined
        }
        // 생성 중 표시 — AI ▾ 버튼(스피너)이 메뉴로 들어가 헤더에서 사라졌으므로 작은 스피너로 남긴다(공지는 에디터의 라이브 리전 담당).
        trailing={
          <div className="flex shrink-0 items-center gap-1">
            {aiBusy && (
              <Loader2 data-testid="wiki-ai-header-busy" className="h-4 w-4 animate-spin text-ai-accent motion-reduce:animate-none" aria-hidden="true" />
            )}
            {lockChip}
            {presenceView}
            {syncChip}
            {starButton}
            {shareTarget && <ShareSheetButton target={shareTarget} />}
            {pageMenu}
          </div>
        }
      />
    )
  }

  // 데스크톱: 공용 Page.Header 의 leading 슬롯에 경로 nav 를 둔다 — 여백(본문 제목과 같은 16px 축)과
  // AI 칩 클램프(#830 — 예전엔 이 nav 에 max-w-[max(120px,calc(50vw-360px))] 를 직접 걸었다)는 Page.Header 가 소유한다.
  return (
    <Page.Header
      data-testid="wiki-page-header"
      leadingGrow
      // 본문 제목은 편집 칸(textarea)이라 제목 요소가 아니다 — 스크린리더 제목 이동용으로 노트 제목을 숨은 h1 로 둔다(WP-816).
      srTitle={current ? current.title || '제목 없음' : '노트'}
      leading={
        // 경로는 공용 Breadcrumb(§B-1, WP-979) — 시작점은 공간, 마지막은 현재 페이지. 4단계를 넘거나 폭이 모자라면
        // 시작·현재만 남기고 가운데를 「…」 메뉴로 접는다(예전 노트 전용 3단 컨테이너 접기를 대신한다).
        // AI 생성 표식(#736)은 경로 바로 뒤(trailing)에 둔다 — 우측 AI 액션 버튼(기능 트리거)과는 다른 클러스터. 접기 판정이 그 폭까지 센다.
        <Breadcrumb
          items={breadcrumbItems}
          aria-label="페이지 경로"
          data-testid="wiki-breadcrumb"
          // 접속자·잠금 칩까지 겹치면 「… ›」도 접어 제목을 남긴다(WP-3644) — 상위 페이지는 왼쪽 페이지 나무에 있다.
          // 공유 링크 화면엔 왼쪽 노트 트리가 없어 「…」가 상위로 가는 하나뿐인 길이다 — 접지 않는다.
          currentOnlyWhenTight={!sharedBy}
          trailing={
            aiBadge ? (
              <AiSignalBadge
                variant="info"
                reason={aiBadge.desktopReason}
                data-testid="wiki-page-ai-attribution-badge"
                className={aiBadge.desktopClassName}
              >
                {aiBadge.desktopText}
              </AiSignalBadge>
            ) : undefined
          }
        />
      }
      actions={
        <>
          {sharedNote}
          {/* narrow 는 「공유」 단추가 ⋯ 안이라 공유 중·만료만 작은 표식으로 남긴다. */}
          {narrow && canOpenShare && shareState !== 'none' && <WikiShareStateBadge expired={shareState === 'expired'} />}
          {lockChip}
          {presenceView}
          {syncChip}
          {shareButton}
          {starButton}
          {/* WP-1234 🔗 — 지금 노트 링크를 바로 복사. 외부 공유(「공유」)와 다른 일이라 아이콘도 다르다(공유는 Share2). */}
          {shareTarget && !compact && <CopyLinkButton target={shareTarget} />}
          {/* WP-3209 목차 — 패널을 둘 폭이면 켜고 끄는 단추, 아니면 펼침 목록(tocPopover). narrow 는 ⋯ 「목차」가 대신한다(WP-3644). */}
          {tocPopover
            ? // eslint-disable-next-line react-hooks/refs -- 받는 쪽은 ref 를 읽지 않고 목록의 위치 기준으로 넘기기만 한다(렌더 중 current 접근 없음).
              tocPopover({ iconOnly: compact && !narrow, anchorRef: narrow ? menuRef : undefined })
            : onToggleToc &&
              !narrow && (
                <CompactTooltip label="목차" enabled={compact}>
                  <Button
                    type="button"
                    variant="outline"
                    size={compact ? 'icon' : 'default'}
                    aria-pressed={tocOn}
                    onClick={onToggleToc}
                    data-testid="wiki-toc-button"
                  >
                    <ListTree aria-hidden="true" />
                    <span className={compact ? 'sr-only' : undefined}>목차</span>
                  </Button>
                </CompactTooltip>
              )}
          {recordingControl}
          {!aiHidden && !narrow && aiControl}
          {/* 좁으면 AI ▾ 가 ⋯ 안이라 생성 중 표시만 작은 스피너로 남긴다(모바일 헤더와 같다). */}
          {narrow && aiBusy && (
            <Loader2 data-testid="wiki-ai-header-busy" className="h-4 w-4 shrink-0 animate-spin text-ai-accent motion-reduce:animate-none" aria-hidden="true" />
          )}
          {pageMenu}
        </>
      }
    />
  )
}

/** 이 페이지 자신의 공유 상태(WP-1086) — 없음·살아 있음·만료됨. 서버의 shared·shareExpired 는 함께 참일 수 없다. */
type ShareState = 'none' | 'live' | 'expired'

/** 공유 상태별 공유 버튼 모양 — 만료된 공유는 링크가 열리지 않으므로 흐린 끊긴 링크로 보인다. */
// 공유 아이콘은 Share2 — 🔗(Link, 링크 복사)와 모양이 겹치지 않게(WP-1234). 만료는 끊긴 링크 그대로.
const SHARE_UI: Record<ShareState, { Icon: typeof Link2; button: string; className?: string }> = {
  none: { Icon: Share2, button: '공유' },
  live: { Icon: Share2, button: '공유 중', className: 'border-primary/40 text-primary hover:text-primary' },
  expired: { Icon: Link2Off, button: '공유 만료', className: 'text-muted-foreground' },
}
