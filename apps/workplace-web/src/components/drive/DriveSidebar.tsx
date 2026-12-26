import { useQueryClient } from '@tanstack/react-query'
import { ChevronDown, ChevronRight, Clock, HardDrive, MoreHorizontal, Paperclip, Plus, Star, UserRoundPlus } from 'lucide-react'
import { useId, useRef, useState } from 'react'
import { matchPath, NavLink, useNavigate } from 'react-router-dom'

import { SidebarTitle } from '@/components/layout/sidebar/SidebarTitle'
import { sidebarLinkClass } from '@/components/layout/sidebar-link'
import { LoadErrorState } from '@/components/LoadErrorState'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@/components/overlay/dropdown-menu'
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { FormError, FormField } from '@/components/ui/form-field'
import { Input } from '@/components/ui/input'
import { RenameDialog } from '@/components/ui/rename-dialog'
import { useListUnavailable } from '@/hooks/useListUnavailable'
import { useSingleLineEnter } from '@/hooks/useSingleLineEnter'
import { extractApiError, handleApiError } from '@/lib/api-error'
import { canManageDriveSpace, hasDriveSpaceMembers, partitionSpaces,spaceDisplayName } from '@/lib/driveSpaces'
import { formatStorageSize } from '@/lib/formatters'
import { HIT_AREA_COARSE_TIGHT } from '@/lib/hitArea'
import { SELECTED_NAV_CLASS } from '@/lib/selectionStyles'
import { cn } from '@/lib/utils'

import { driveApi } from '../../api/drive'
import { driveKeys } from '../../hooks/queries/driveKeys'
import { useDriveQuota } from '../../hooks/queries/useDriveQuota'
import { useDriveSpaces } from '../../hooks/queries/useDriveSpaces'
import { useSharedWithMe } from '../../hooks/queries/useSharedWithMe'
import { DRIVE_UPLOAD_LIMIT_TEXT } from '../../pages/drive/uploadLimit'
import type { DriveQuota, DriveQuotaBreakdown, DriveSpace } from '../../types/drive'
import { DriveM365Group } from './DriveM365Group'
import { DriveSpaceMemberDialog } from './DriveSpaceMemberDialog'

/** 사용량 바 경고 단계 — 임계치 기반 색상 분기(#822). */
type DriveUsageLevel = 'normal' | 'warning' | 'critical'

/**
 * 사용률(0~∞)을 경고 단계로 변환한다(#822).
 * - `< 80%` normal · `80% ~ <100%` warning · `>= 100%` critical(한도 도달/초과).
 * 색상만으로 정보를 전달하지 않도록 텍스트 표기는 호출측에서 그대로 유지한다(WCAG 1.4.1).
 */
function driveUsageLevel(ratio: number): DriveUsageLevel {
  if (ratio >= 1) return 'critical'
  if (ratio >= 0.8) return 'warning'
  return 'normal'
}

// 단계별 막대 색상 — shadcn 시맨틱 토큰만 사용(hex 금지).
const USAGE_BAR_CLASS: Record<DriveUsageLevel, string> = {
  normal: 'bg-primary',
  warning: 'bg-warning',
  critical: 'bg-destructive',
}

/** 종류별 내역 한 줄 — 이름·값과, 이름만으로 헷갈릴 때 붙이는 작은 설명. */
interface UsageRow {
  key: keyof DriveQuotaBreakdown
  label: string
  note?: string
}

/**
 * 종류별 내역 줄 순서(WP-1391 시안) — 보통 큰 것부터: 드라이브 → 이슈 → 이슈챗 → 노트 → 그 밖의 첨부 → 휴지통.
 * 「올리는 중·임시」(unlinked)는 0 이 대부분이라 값이 있을 때만 맨 끝에 덧붙인다(아래 렌더에서 처리).
 */
const USAGE_ROWS: UsageRow[] = [
  { key: 'drive', label: '드라이브', note: '옛 버전 포함' },
  { key: 'issue', label: '이슈 첨부·본문 이미지' },
  { key: 'issueChat', label: '이슈챗 첨부' },
  { key: 'wiki', label: '노트 첨부' },
  { key: 'otherAttachments', label: '채팅·홈·메일 초안', note: '보낸 메일 사본 포함' },
  { key: 'trash', label: '휴지통' },
]

/**
 * 사이드바 맨 아래 「저장 공간」 블록(#81 → WP-1391).
 * - 합계(사용/한도)와 막대를 늘 보이고, 내역(breakdown)이 오면 머리 줄 전체가 펼침 버튼이 된다 — 누르면 종류별 내역이
 *   사이드바 안에서 아래로 펼쳐지고 다시 누르면 접힌다. 기본은 접힘이고 상태는 기억하지 않는다(가끔 확인하는 정보라서).
 * - 롤링 배포 중 옛 API 는 breakdown 을 주지 않으므로, 그때는 버튼 없이 합계만 보인다.
 * - 메일 첨부 임시 보관은 한도에 들어가지 않아 구분선 아래 흐린 색으로 따로 보인다(필드가 있을 때만).
 */
function DriveUsageBlock({ quota }: { quota: DriveQuota }) {
  const [expanded, setExpanded] = useState(false)
  // 펼친 목록 id — 사이드바가 두 번 그려지는 화면(모바일·데스크톱 동시)이 있어도 겹치지 않게 useId 로 만든다.
  const breakdownId = useId()
  // 사용률·경고 단계(#822) — quotaBytes 0 은 나눗셈 방지로 1 처리.
  const usageRatio = quota.usedBytes / Math.max(1, quota.quotaBytes)
  const usageLevel = driveUsageLevel(usageRatio)
  const { breakdown } = quota
  const total = (
    <span data-testid="drive-usage-text">
      {formatStorageSize(quota.usedBytes)} / {formatStorageSize(quota.quotaBytes)}
    </span>
  )
  const Chevron = expanded ? ChevronDown : ChevronRight

  return (
    <div className="mt-3 border-t pt-3" data-testid="drive-usage-bar">
      {breakdown ? (
        // 머리 줄 전체가 버튼 — 좁은 사이드바에서 작은 셰브론만 누르게 하지 않으려고 줄 전체를 눌림 영역으로 둔다.
        <button
          type="button"
          aria-expanded={expanded}
          aria-controls={expanded ? breakdownId : undefined}
          data-testid="drive-usage-toggle"
          onClick={() => setExpanded((v) => !v)}
          // WP-2768: 박스 높이를 WCAG 2.5.8 최소 타겟 24px 로 키운다(min-h-6). 위·아래로 늘어난 4px 은
          // 음수 위 여백(-mt-0.5)과 아래 여백(mb-0.5 로 줄임)으로 상쇄해 푸터 높이·막대 위치는 그대로 둔다.
          className="-mx-1 -mt-0.5 mb-0.5 flex min-h-6 w-[calc(100%+0.5rem)] items-center justify-between rounded-md px-1 text-xs text-muted-foreground hover:bg-accent/50 hover:text-foreground"
        >
          <span className="flex items-center gap-1">
            저장 공간
            <Chevron className="h-3 w-3" aria-hidden />
          </span>
          {total}
        </button>
      ) : (
        <div className="mb-1 flex items-center justify-between text-xs text-muted-foreground">
          <span>저장 공간</span>
          {total}
        </div>
      )}
      {/* 임계치 경고색(#822) — 80%↑ warning, 100%↑ destructive. 텍스트는 항상 유지. */}
      <div className="h-1.5 w-full overflow-hidden rounded-full bg-muted">
        <div
          data-testid="drive-usage-fill"
          data-usage-level={usageLevel}
          className={cn('h-full', USAGE_BAR_CLASS[usageLevel])}
          style={{ width: `${Math.min(100, usageRatio * 100)}%` }}
        />
      </div>
      {/* WP-2600: 파일 하나의 업로드 상한 — 저장 공간 블록이 보일 때 함께 보인다(형식과 무관하게 같은 값). */}
      <p className="mt-1 text-xs text-muted-foreground" data-testid="drive-upload-limit">
        {DRIVE_UPLOAD_LIMIT_TEXT}
      </p>
      {breakdown && expanded && (
        <ul id={breakdownId} data-testid="drive-usage-breakdown" className="mt-2 space-y-1 text-xs">
          {USAGE_ROWS.map((row) => (
            <UsageLine key={row.key} label={row.label} note={row.note} bytes={breakdown[row.key]} testId={`drive-usage-row-${row.key}`} />
          ))}
          {breakdown.unlinked > 0 && (
            <UsageLine label="올리는 중·임시" bytes={breakdown.unlinked} testId="drive-usage-row-unlinked" />
          )}
          {quota.mailCacheBytes != null && (
            <UsageLine
              label="메일 첨부 임시 보관"
              note="한도 미포함 · 7일 뒤 자동 삭제"
              bytes={quota.mailCacheBytes}
              testId="drive-usage-row-mailCache"
              muted
              className="mt-1.5 border-t border-dashed pt-1.5"
            />
          )}
        </ul>
      )}
    </div>
  )
}

/** 내역 한 줄 — 이름과 크기를 양 끝에, 설명은 이름 아래 작은 글씨로. muted 면 한도 밖 항목처럼 흐리게. */
function UsageLine({
  label,
  note,
  bytes,
  testId,
  muted = false,
  className,
}: {
  label: string
  note?: string
  bytes: number
  testId: string
  muted?: boolean
  className?: string
}) {
  return (
    <li data-testid={testId} className={className}>
      <div className={cn('flex items-center justify-between gap-2', muted ? 'text-muted-foreground' : 'text-foreground/80')}>
        <span className="min-w-0">{label}</span>
        <span className="shrink-0 tabular-nums">{formatStorageSize(bytes)}</span>
      </div>
      {note && <div className="text-[11px] text-muted-foreground">{note}</div>}
    </li>
  )
}

/** 지금 주소(폴더 쿼리까지) — 요청을 기다린 뒤에는 렌더 때의 주소가 낡아, 브라우저 주소를 바로 읽는다(WP-3485). */
const currentLocation = () => window.location.pathname + window.location.search

// WP-63: 공간 목록 미로드 시 빈 배열 — 매 렌더 새 배열을 만들지 않도록 모듈 상수로 둔다.
const EMPTY_SPACES: DriveSpace[] = []

/** 좌측 2차 사이드바 — 내 드라이브 + 팀 공간 목록, 팀 공간 생성. */
export function DriveSidebar() {
  // WP-63: 공간 목록 — useDriveSpaces(['drive','spaces']) 로 조회해 resource.changed 무효화 대상이 되게 한다.
  const spacesQuery = useDriveSpaces()
  const spaces = spacesQuery.data ?? EMPTY_SPACES
  // 첫 조회 실패·연결 끊김 안내(WP-865·WP-3565).
  const { errorProps: spacesErrorProps } = useListUnavailable(spacesQuery, 'drive-spaces', '공간 목록을 불러오지 못했습니다')
  // 「팀 공간 만들기」 단추 — 사이드바에 늘 있어, Microsoft 365 묶음이 통째로 사라질 때 초점을 받는다(WP-3421).
  const addSpaceButtonRef = useRef<HTMLButtonElement>(null)
  const queryClient = useQueryClient()
  const navigate = useNavigate()
  // 팀 공간 생성 다이얼로그 — window.prompt 대체 (#148).
  const [spaceDialogOpen, setSpaceDialogOpen] = useState(false)
  const [spaceName, setSpaceName] = useState('')
  // 생성 중 동기적 in-flight 가드 — ref 는 즉시(리렌더 없이) 반영되므로 같은 이벤트
  // 루프 틱 내에 "만들기" 버튼이 두 번 클릭돼도 두 번째 호출을 차단한다(#582).
  // creating state 는 버튼의 시각적 disabled 표시용 보조 값.
  const isCreatingRef = useRef(false)
  const [creating, setCreating] = useState(false)
  // 이름 중복(409) 인라인 에러 — 컨테이너류 이름 하드 차단 정책(#688/#696/#803).
  const [spaceNameError, setSpaceNameError] = useState<string | null>(null)
  // 라벨(htmlFor)·입력(id)·오류 문단(id)을 잇는 id — 사이드바가 두 번 그려져도 겹치지 않게 useId 로 만든다(WP-2749).
  const spaceFieldId = useId()
  const spaceErrorId = `${spaceFieldId}-error`
  // 이름 칸 Enter 처리(WP-1928) — 한글 조합 Enter·macOS Chrome 의 꼬리 Enter 는 글자 확정용이지 제출이 아니므로, 훅이 거른 뒤에만 제출을 부른다(SC 3.2.2).
  const enterKey = useSingleLineEnter()
  // 드라이브 쿼터 — 사이드바 하단 저장 공간 블록 (#81, WP-1391). TanStack Query 전환(#820) —
  // 업로드/삭제/롤백 mutation 성공 시 invalidateQueries(driveQuotaKeys.all) 로
  // 재조회되므로 이 컴포넌트가 리마운트되지 않아도 최신 값이 반영된다.
  const { data: quota } = useDriveQuota()
  // 공유받은 항목 개수(WP-1539) — 목록 화면과 같은 쿼리 길이. 못 받았으면 개수를 비운다(입구는 그대로 둔다).
  const { data: sharedWithMe } = useSharedWithMe()
  // TEAM 공간 이름 변경/삭제 대상 — kebab 메뉴에서 설정(제어형 다이얼로그).
  const [renameTarget, setRenameTarget] = useState<DriveSpace | null>(null)
  // 삭제는 대상과 열림을 나눈다 — 닫을 때 대상을 비우면 확인 창이 닫히는 동안 공간 이름이 사라진다(WP-3466).
  const [deleteTarget, setDeleteTarget] = useState<DriveSpace | null>(null)
  const [deleteOpen, setDeleteOpen] = useState(false)
  // 멤버 다이얼로그 대상(WP-582) — 공간 행 ⋯ 의 「멤버」에서 설정. id 만 들고 공간은 목록에서 찾는다 —
  // 내 역할이 바뀌거나(소유자 → 편집자) 내가 빠지면 재조회된 목록을 따라 관리 버튼이 사라지거나 창이 닫히게.
  const [membersTargetId, setMembersTargetId] = useState<number | null>(null)
  const membersTarget = spaces.find((s) => s.id === membersTargetId)

  // 생성·이름 변경·삭제 후 공간 목록 갱신 — 재조회가 끝날 때까지 기다린다.
  async function reload() {
    await queryClient.invalidateQueries({ queryKey: driveKeys.spaces() })
  }

  /**
   * 팀 공간 생성 — 다이얼로그 확인 시 호출. 이름 중복(409)이면 다이얼로그를 유지한 채
   * 인라인 에러로 표시한다(#696) — 성공했을 때만 닫는다.
   * 새 공간으로는 만들기를 시작한 화면에 그대로 있을 때만 간다(WP-3485).
   */
  async function submitCreate() {
    // 동기적 중복 제출 가드 — ref 는 즉시 반영되므로 같은 틱 내 두 번째 클릭을 차단.
    if (isCreatingRef.current) return
    const trimmed = spaceName.trim()
    if (!trimmed) return
    isCreatingRef.current = true
    setCreating(true)
    setSpaceNameError(null)
    const startedAt = currentLocation()
    try {
      const { data } = await driveApi.createSpace(trimmed)
      setSpaceDialogOpen(false)
      setSpaceName('')
      // 기다리는 동안 다른 화면으로 옮겼으면 끌어오지 않는다. 목록보다 먼저 옮겨, 재조회를 기다리는 사이의 이동과도 겨루지 않는다(WP-3485).
      if (currentLocation() === startedAt) navigate(`/drive/spaces/${data.id}`)
      await reload()
    } catch (err) {
      setSpaceNameError(extractApiError(err, '공간 생성에 실패했습니다.'))
    } finally {
      isCreatingRef.current = false
      setCreating(false)
    }
  }

  /**
   * 이름 변경 확정 — RenameDialog onConfirm. 실패(이름 중복 409 등)는 그대로 throw해
   * RenameDialog 가 다이얼로그를 유지한 채 인라인 에러로 표시하도록 한다(#696).
   * 성공 시에만 RenameDialog 가 onClose(→ setRenameTarget(null))를 호출한다.
   */
  async function submitRename(name: string) {
    if (!renameTarget) return
    await driveApi.renameSpace(renameTarget.id, name)
    await reload()
  }

  /** 삭제 확정 — 내용물 통째 영구삭제. 끝난 순간 그 공간을 보고 있을 때만 드라이브 홈으로 가고, 실패하면 알리고 목록을 다시 받는다. */
  async function submitDelete() {
    // 대상이 남아 있으므로 닫히는 창을 다시 눌러도 넘기지 않는다(WP-3466).
    if (!deleteOpen || !deleteTarget) return
    setDeleteOpen(false)
    try {
      await driveApi.deleteSpace(deleteTarget.id)
    } catch (e) {
      handleApiError(e, '공간을 삭제하지 못했습니다.')
      // 다른 소유자가 먼저 지웠을 수 있다 — 목록을 다시 받아 없는 공간이 사이드바에 남지 않게 한다(WP-3485).
      await reload()
      return
    }
    // 렌더 때 주소가 아니라 지금 주소를 본다 — 기다리는 동안 다른 공간·다른 앱으로 옮겼으면 끌어오지 않는다(WP-3485).
    // 목록보다 먼저 옮긴다 — 재조회를 기다리는 동안 없는 공간의 화면이 보이지 않게.
    const viewing = matchPath('/drive/spaces/:spaceId', window.location.pathname)?.params.spaceId
    if (viewing === String(deleteTarget.id)) navigate('/drive')
    await reload()
  }

  // 채널 연동 space(type==='CHANNEL')는 드라이브 사이드바에 노출하지 않는다.
  // 파일의 집은 대화 컨텍스트(채널) — 채널 "파일" 드로워가 진입점이고, 풀페이지는
  // 드로워의 "전체에서 열기" 딥링크로 도달한다. 전역 드라이브에 채널 수만큼 평면
  // 나열하면 "두 개의 집" 문제가 재발하므로 primary(개인·팀)만 렌더한다.
  const { primary } = partitionSpaces(spaces)

  return (
    // 랜드마크 이름(WP-1774) — 같은 화면의 aside·nav 를 스크린리더가 구분하도록 접근 이름을 붙인다.
    <aside
      data-testid="drive-sidebar"
      aria-label="드라이브 사이드바"
      className="flex w-56 shrink-0 flex-col border-r bg-sidebar/40"
    >
      {/* 앱 타이틀 헤더 — 레일과 동일한 아이콘 + 이름으로 "드라이브" 앱임을 명시 */}
      <SidebarTitle icon={<HardDrive className="h-[18px] w-[18px] shrink-0 text-muted-foreground" />}>드라이브</SidebarTitle>

      <div className="flex-1 overflow-y-auto p-3">
        {/* 최근(WP-1699) — 내가 열거나 올린 파일을 공간 가로질러 다시 찾는 입구. 드라이브 사이드바 맨 위(「별표」 위). */}
        <NavLink to="/drive/recent" data-testid="drive-nav-recent" className={sidebarLinkClass}>
          <Clock className="h-4 w-4 shrink-0" />
          <span className="min-w-0 truncate">최근</span>
        </NavLink>
        {/* 별표(WP-1698) — 내가 별표한 파일·폴더를 공간과 상관없이 모아 보는 입구. 「공유받은 항목」 위에 둔다. */}
        <NavLink to="/drive/starred" data-testid="drive-nav-starred" className={sidebarLinkClass}>
          <Star className="h-4 w-4 shrink-0" />
          <span className="min-w-0 truncate">별표</span>
        </NavLink>
        {/* 공유받은 항목(WP-1539) — 남이 사내 링크로 준 파일·폴더를 다시 찾는 입구. 「공유 문서함」처럼 공간 목록 맨 위에 둔다. */}
        <NavLink
          to="/drive/shared"
          data-testid="drive-nav-shared"
          className={({ isActive }) => cn(sidebarLinkClass({ isActive }), 'justify-between')}
        >
          <span className="flex min-w-0 items-center gap-2">
            <UserRoundPlus className="h-4 w-4 shrink-0" />
            <span className="min-w-0 truncate">공유받은 항목</span>
          </span>
          {sharedWithMe && sharedWithMe.length > 0 && (
            <span data-testid="drive-nav-shared-count" className="shrink-0 text-xs tabular-nums text-muted-foreground">
              {sharedWithMe.length}
            </span>
          )}
        </NavLink>
        <div className="my-3 border-t" />
        {/* 공간 섹션 헤더 — 팀 공간 생성 액션을 섹션 헤더에 배치(표준 사이드바 패턴) */}
        <div className="flex items-center justify-between px-3" data-testid="drive-spaces-header">
          <span className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">
            공간
          </span>
          <button
            ref={addSpaceButtonRef}
            type="button"
            aria-label="팀 공간 만들기"
            onClick={() => setSpaceDialogOpen(true)}
            // 16px 아이콘만 있는 버튼 — 터치에서는 눌림 영역만 넓힌다(WP-734).
            // WP-2767: WCAG 2.5.8 최소 타겟 24px — 박스를 size-6 으로 키우고 음수 여백(-my-1 -mr-1)으로 상쇄해 「공간」 머리 줄 높이는 그대로 둔다.
            // 박스가 이미 24px 라 터치 영역은 사방 5px(TIGHT)만 넓힌다 — 10px 면 아래 첫 공간 행 위쪽을 덮는다.
            className={`inline-flex size-6 -my-1 -mr-1 items-center justify-center rounded text-muted-foreground hover:text-foreground ${HIT_AREA_COARSE_TIGHT}`}
          >
            <Plus className="h-4 w-4" />
          </button>
        </div>
        {/* 첫 조회 실패·끊김은 공간 없는 새 사용자 화면과 구분해 안내 + 다시 시도(WP-865).
            silent 를 주지 않는다 — 드라이브 첫 화면·모바일 목록에는 같은 끊김을 읽는 다른 status 가 없다(WP-3565). */}
        {spacesErrorProps && <LoadErrorState variant="inline" testId="drive-spaces-error" {...spacesErrorProps} />}
        {/* WP-1774: nav 의 자식은 공간 목록뿐이라, 공간이 1건 이상일 때만 「드라이브 공간」 랜드마크를 낸다(빈 nav 방지). */}
        {primary.length > 0 && (
          <nav aria-label="드라이브 공간" className="mt-2 space-y-1" data-testid="drive-space-list">
            {primary.map((s) => {
              // TEAM 공간이면 ⋯ — 「멤버」는 모든 멤버, 이름 변경/삭제는 OWNER 만(개인·채널 공간은 ⋯ 없음, WP-582).
              const canManage = canManageDriveSpace(s)
              const hasMenu = hasDriveSpaceMembers(s)
              return (
                <div key={s.id} className="group/space relative flex items-center">
                  {/* 메뉴가 있는 행은 ⋯ 자리를 비운다 — 터치 기기(pointer: coarse)는 ⋯ 가 상시 44px 라 더 넓게(WP-237).
                      min-w-0 이 없으면 띄어쓰기 없는 긴 이름의 폭까지 링크가 넓어져 이름이 잘리고 ⋯ 와 겹친다(WP-3645). */}
                  <NavLink
                    to={`/drive/spaces/${s.id}`}
                    className={({ isActive }) =>
                      cn(sidebarLinkClass({ isActive }), 'min-w-0 flex-1 pr-7', hasMenu && 'pointer-coarse:pr-12')
                    }
                  >
                    {/* 공간 아이콘(WP-3313) — 종류와 무관하게 드라이브 모양(채팅 링크 카드·노트 링크 칩과 같음). 첨부 모아보기(Paperclip)와 함께 모든 행이 아이콘을 갖는다(WP-143). */}
                    <HardDrive className="h-4 w-4 shrink-0" data-testid="drive-space-icon" aria-hidden />
                    <span className="min-w-0 break-words">{spaceDisplayName(s)}</span>
                  </NavLink>
                  {hasMenu && (
                    <DropdownMenu>
                      <DropdownMenuTrigger asChild>
                        <button
                          type="button"
                          aria-label={`${s.name} 메뉴`}
                          data-testid={`drive-space-menu-${s.id}`}
                          // 터치 기기(pointer: coarse)는 hover 가 없으므로 상시 노출 + 44px 터치 영역(WP-237).
                          className="absolute right-1 rounded p-1 text-muted-foreground opacity-0 hover:bg-accent hover:text-foreground focus:opacity-100 group-hover/space:opacity-100 pointer-coarse:flex pointer-coarse:size-11 pointer-coarse:items-center pointer-coarse:justify-center pointer-coarse:p-0 pointer-coarse:opacity-100"
                        >
                          <MoreHorizontal className="h-4 w-4" />
                        </button>
                      </DropdownMenuTrigger>
                      <DropdownMenuContent align="end">
                        <DropdownMenuItem
                          data-testid={`drive-space-members-${s.id}`}
                          onSelect={() => setMembersTargetId(s.id)}
                        >
                          멤버
                        </DropdownMenuItem>
                        {canManage && (
                          <>
                            <DropdownMenuItem
                              data-testid={`drive-space-rename-${s.id}`}
                              onSelect={() => setRenameTarget(s)}
                            >
                              이름 변경
                            </DropdownMenuItem>
                            <DropdownMenuItem
                              variant="destructive"
                              data-testid={`drive-space-delete-${s.id}`}
                              onSelect={() => {
                                setDeleteTarget(s)
                                setDeleteOpen(true)
                              }}
                            >
                              삭제
                            </DropdownMenuItem>
                          </>
                        )}
                      </DropdownMenuContent>
                    </DropdownMenu>
                  )}
                </div>
              )
            })}
          </nav>
        )}
        {/* Microsoft 365(WP-2992) — SharePoint·Teams 문서 라이브러리 입구. 공간 목록 아래·첨부 모아보기 위. */}
        <DriveM365Group focusWhenHidden={() => addSpaceButtonRef.current} />
      </div>

      {/* 하단 그룹 — 첨부 모아보기 + 저장 공간을 한 영역에(사이 구분선 없음). 상단만 스크롤 영역과 구분선.
          첨부는 평소 잘 안 보는 보조 뷰라 공간 목록 아래·사용량 바로 위에 배치(#80 IA). */}
      <div className="border-t p-3">
        {/* 첨부 링크 — 사용량 텍스트와 동일한 text-xs 로 통일 */}
        <NavLink
          to="/drive/attachments"
          data-testid="drive-nav-attachments"
          className={({ isActive }) =>
            cn(
              'flex items-center gap-2 rounded-md px-2 py-1 text-xs transition-colors',
              isActive ? SELECTED_NAV_CLASS : 'text-muted-foreground hover:bg-accent/50',
            )
          }
        >
          <Paperclip className="h-4 w-4 shrink-0" />
          첨부 모아보기
        </NavLink>
        {/* 저장 공간 (#81, WP-1391) — 첨부와 같은 영역, 사이 구분선으로 분리. 종류별 내역은 머리 줄을 눌러 펼친다. */}
        {quota && <DriveUsageBlock quota={quota} />}
      </div>

      {/* 팀 공간 이름 입력 다이얼로그 — window.prompt 대체 (#148) */}
      <Dialog
        open={spaceDialogOpen}
        onOpenChange={(open) => {
          if (!open) {
            setSpaceDialogOpen(false)
            setSpaceName('')
            setSpaceNameError(null)
          }
        }}
      >
        <DialogContent data-testid="space-name-dialog">
          <DialogHeader>
            <DialogTitle>새 팀 공간</DialogTitle>
            <DialogDescription className="sr-only">새 팀 공간</DialogDescription>
          </DialogHeader>
          {/* WP-2749: placeholder 가 라벨을 대신하면 입력 중 안내가 사라지고 스크린 리더가 칸 이름을 못 읽는다 — 보이는 라벨을 붙인다.
              오류 문단은 칸 밖에 그리고 externalErrorId 로 칸의 aria-invalid·aria-describedby 에 잇는다. */}
          <FormField label="공간 이름" htmlFor={spaceFieldId} externalErrorId={spaceNameError ? spaceErrorId : undefined}>
            <Input
              id={spaceFieldId}
              value={spaceName}
              onChange={(e) => { setSpaceName(e.target.value); setSpaceNameError(null) }}
              onCompositionEnd={enterKey.onCompositionEnd}
              onKeyDown={(e) => enterKey.handleEnter(e, () => void submitCreate())}
              autoFocus
              data-testid="space-name-input"
            />
          </FormField>
          <FormError id={spaceErrorId} data-testid="space-name-error">{spaceNameError}</FormError>
          <DialogFooter>
            <Button
              variant="outline"
              onClick={() => { setSpaceDialogOpen(false); setSpaceName(''); setSpaceNameError(null) }}
            >
              취소
            </Button>
            <Button
              onClick={() => void submitCreate()}
              disabled={!spaceName.trim() || creating}
              data-testid="space-name-confirm"
            >
              만들기
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* 팀 공간 멤버(WP-582) — 닫으면 대상을 비워 다음에 다른 공간을 열 수 있게 한다. */}
      {membersTarget && (
        <DriveSpaceMemberDialog
          space={membersTarget}
          open
          onOpenChange={(o) => {
            if (!o) setMembersTargetId(null)
          }}
        />
      )}
      {/* TEAM 공간 이름 변경 — 제어형 RenameDialog. 이름 중복(409)은 인라인 에러로 노출(#696). */}
      <RenameDialog
        open={renameTarget != null}
        title="공간 이름 변경"
        inputLabel="공간 이름"
        description="공간의 새 이름을 입력하세요"
        initialValue={renameTarget?.name ?? ''}
        onConfirm={submitRename}
        onClose={() => setRenameTarget(null)}
        extractError={(err) => extractApiError(err, '이름 변경에 실패했습니다.')}
      />

      {/* TEAM 공간 삭제 — 내용물 통째 영구삭제 경고 */}
      <AlertDialog open={deleteOpen} onOpenChange={setDeleteOpen}>
        <AlertDialogContent data-testid="drive-space-delete-dialog">
          <AlertDialogHeader>
            <AlertDialogTitle>공간 삭제</AlertDialogTitle>
            <AlertDialogDescription>
              &quot;{deleteTarget?.name}&quot; 공간과 모든 파일·폴더가 영구 삭제됩니다. 이 작업은
              되돌릴 수 없습니다.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>취소</AlertDialogCancel>
            <AlertDialogAction
              variant="destructive"
              data-testid="drive-space-delete-confirm"
              onClick={() => void submitDelete()}
            >
              삭제
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </aside>
  )
}
