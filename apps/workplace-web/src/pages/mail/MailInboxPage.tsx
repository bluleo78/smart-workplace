import { useQueryClient } from '@tanstack/react-query'
import { Archive, ArchiveRestore, Check, FolderInput, Forward, Inbox, Loader2, Mail, MailOpen, MailX, Maximize2, Minimize2, Moon, MoreHorizontal, RefreshCw, Reply, ReplyAll, SearchX, Send, Star, Sun, Tag, Trash2, ZoomIn } from 'lucide-react'
import { Fragment, type ReactNode, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Link, Navigate, useLocation, useNavigate, useParams, useSearchParams } from 'react-router-dom'
import { toast } from 'sonner'

import { AiContent } from '@/components/ai/AiContent'
import { AiIcon } from '@/components/ai/AiIcon'
import { AiLabel } from '@/components/ai/AiLabel'
import { AiSummarySkeleton } from '@/components/ai/AiSummarySkeleton'
import { MessageActionSheet, type MessageSheetAction } from '@/components/chat/MessageActionSheet'
import { FilterLine } from '@/components/filter/FilterLine'
import { Breadcrumb } from '@/components/layout/Breadcrumb'
import { EmptyState } from '@/components/layout/EmptyState'
import { Page } from '@/components/layout/Page'
import { ResourceErrorState } from '@/components/layout/ResourceErrorState'
import { LoadErrorState } from '@/components/LoadErrorState'
import { GeniaWorksSenderMark } from '@/components/mail/GeniaWorksSenderMark'
import { MailConfidentialBadge } from '@/components/mail/MailConfidentialBadge'
import { MAIL_CONNECT_ACCOUNT_LABEL, MAIL_NO_ACCOUNT_TITLE, MAIL_PAUSED_DESCRIPTION } from '@/components/mail/mailEmptyCopy'
import { useMailLoadErrorProps } from '@/components/mail/mailLoadError'
import { MailPausedStatus } from '@/components/mail/MailPausedStatus'
import { interruptedBannerProps, useMailListUnavailable } from '@/components/mail/useMailListUnavailable'
import { useHideTabBar } from '@/components/mobile/MobileChromeContext'
import { MobileEmptyState } from '@/components/mobile/MobileEmptyState'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuSub, DropdownMenuSubContent, DropdownMenuSubTrigger, DropdownMenuTrigger } from '@/components/overlay/dropdown-menu'
import { ResultStatus } from '@/components/ResultStatus'
import { CopyLinkButton } from '@/components/share/CopyLinkButton'
import { rowLinkActions } from '@/components/share/shareSheetActions'
import { ShareSheetButton } from '@/components/share/ShareSheetButton'
import { useRegisterShareTarget } from '@/components/share/useRegisterShareTarget'
import { Button } from '@/components/ui/button'
import { FilterInput } from '@/components/ui/filter-input'
import { LoadMoreFooter } from '@/components/ui/load-more-footer'
import { useAiAvailable } from '@/hooks/useAiAvailable'
import { useCanScrollRight } from '@/hooks/useCanScrollRight'
import { FOCUSABLE } from '@/hooks/useDialogFocusRestore'
import { useDocumentTitle } from '@/hooks/useDocumentTitle'
import { useHistoryParam } from '@/hooks/useHistoryParam'
import { useIsMobile } from '@/hooks/useIsMobile'
import { useIsTouchShell } from '@/hooks/useIsTouchShell'
import { useLatest } from '@/hooks/useLatest'
import { useMailDarkHtml } from '@/hooks/useMailDarkHtml'
import { useMarkReadOnOpen } from '@/hooks/useMarkReadOnOpen'
import { useMessageListLongPress } from '@/hooks/useMessageListLongPress'
import { useMessageSheet } from '@/hooks/useMessageSheet'
import { LIST_PAUSED_LABEL } from '@/hooks/useNextPageRequest'
import { focusLostOrDetached } from '@/hooks/useRestoreFocusOnExit'
import { useSearchDraft } from '@/hooks/useSearchDraft'
import { handleApiError } from '@/lib/api-error'
import { appUrl, mailMessagePath } from '@/lib/appUrl'
import { backoffDelay } from '@/lib/backoff'
import { BODY_TEXT_CLASS } from '@/lib/bodyFontSize'
import { bulkSelectionAnnouncement } from '@/lib/bulkSelectionAnnouncement'
import { BUSY_BORDERED_CLASS, BUSY_ICON_CLASS, preventHeldEnter } from '@/lib/busyControl'
import { UNDO_DELETE_DELAY_MS } from '@/lib/deleteWithUndo'
import { isEscapeForInnerOverlay, isPlainEscape, isTextEntryTarget } from '@/lib/escapeOverlay'
import { formatDateTime, formatRelativeTime } from '@/lib/formatters'
import { currentHistoryIdx, currentHistoryState, hasOpenMark, liveSearchParams, parseId, withCloseInPlace } from '@/lib/historyParam'
import { closeFocusViewKey, pickCloseFocusRowId } from '@/lib/mailCloseFocus'
import { forwardAttachments } from '@/lib/mailComposeAttachments'
import { confidentialDisplaySubject, mailDisplaySubject } from '@/lib/mailConfidentialSubject'
import { conversationUnread, expandRow, expandRowIds, isConversationRow, pruneExpanded, shouldGroup } from '@/lib/mailConversation'
import { splitMailDetailActions } from '@/lib/mailDetailActions'
import { formatMailHeaderTime } from '@/lib/mailDetailTime'
import { mailDragEnabled, mailDragItemsFor } from '@/lib/mailDnd'
import { folderRangeDays } from '@/lib/mailFolders'
import { isMailFullView, withMailFullView } from '@/lib/mailFullView'
import { markSeenInKept, mergeKeptRows, withKeptRow, withOpenRow } from '@/lib/mailKeepRows'
import { type MailListCache, mapMailListCache, serverOlderFolder } from '@/lib/mailListPages'
import { pickMarkAllCloseFocus } from '@/lib/mailMarkAllFocus'
import { type MailMoveActions, mailMoveAvailability, mailMoveRowPatch, mailMoveTargets, mailMoveToastMessage, mailRowMoveScope, mailRowOutsideView, toggleReadLabel, withMovePatch } from '@/lib/mailMoveActions'
import { scheduleMailMove, useMailMoveHidden, useMailMovePatches } from '@/lib/mailMoveQueue'
import { buildQuote, plainTextToMailHtml } from '@/lib/mailQuote'
import { replyAllCc } from '@/lib/mailRecipients'
import { mailRowBadges } from '@/lib/mailRowBadges'
import { estimateMailRowHeight } from '@/lib/mailRowHeight'
import { bulkOverLimit, EMPTY_MAIL_SELECTION, MAIL_BULK_LIMIT_MESSAGE, type MailSelection, pruneSelection, rangeSelection, selectAllSelection, toggleSelection } from '@/lib/mailSelection'
import { mailSubjectText } from '@/lib/mailSubject'
import { firstSummaryLine } from '@/lib/mailSummary'
import { permanentDeleteState } from '@/lib/mailTrashActions'
import { isLinkOpenedMail, mailBreadcrumbItems, mailBreadcrumbText, mailClassificationActive, mailRootRedirect, resolveMailView, unreadCountForView } from '@/lib/mailView'
import { MAIL_ZOOM_DEFAULT, zoomFactor } from '@/lib/mailZoom'
import { failedWithoutData, pausedAfterFailure, pausedWithoutData, showsLoadError, useInterruptedAfterFailure, useInterruptedWithoutData } from '@/lib/queryFailure'
import { HIDE_SCROLLBAR, SCROLL_FADE_RIGHT } from '@/lib/scrollStyles'
import type { ShareTarget } from '@/lib/shareTarget'
import { cn } from '@/lib/utils'

import { getMessage, getViewUnreadCount, type MailViewScope } from '../../api/mailMessages'
import { ConversationRow } from '../../components/mail/ConversationRow'
import { MailCalendarInviteCard } from '../../components/mail/MailCalendarInviteCard'
import { MailCategoryItems, MailCategorySheet, type MailCategoryState } from '../../components/mail/MailCategoryMenu'
import { type ComposeDraft, useMailCompose, useMailComposeLayout } from '../../components/mail/MailComposeContext'
import { MailComposePaneSlot } from '../../components/mail/MailComposePaneSlot'
import { useMailActiveDragLead, useMailDragSource } from '../../components/mail/MailDnd'
import { MailMarkAllReadDialog } from '../../components/mail/MailMarkAllReadDialog'
import { MAIL_MOVE_MENU_CONTENT_CLASS, MailMoveTargetItems, MailMoveTargetSheet } from '../../components/mail/MailMoveMenu'
import { type MailRowMenuHandlers, PermanentDeleteItem } from '../../components/mail/MailRowContextMenu'
import { MailSelectionBar } from '../../components/mail/MailSelectionBar'
import {
  MailPermanentDeleteDialog,
  MailPermanentDeleteMenuItem,
  MailTrashEmptyRow,
} from '../../components/mail/MailTrashActions'
import { mailMessageKeys } from '../../hooks/queries/mailMessageKeys'
import { useChangeMailCategory } from '../../hooks/queries/useChangeMailCategory'
import { useMailAccounts } from '../../hooks/queries/useMailAccounts'
import { mailConversationQueryOptions } from '../../hooks/queries/useMailConversation'
import {
  useBulkMarkRead,
  useBulkMarkUnread,
  useFetchOlderMail,
  useGenerateMailSummary,
  useInlineMailHtml,
  useIssueDraft,
  useLinkedIssue,
  useMailboxSyncState,
  useMailDraftPending,
  useMailFolders,
  useMailMessage,
  useMailMessages,
  useMailMessageSeen,
  useMailSummary,
  useMarkAllRead,
  useReplyDraft,
  useSyncMailbox,
  useSyncMailFolder,
  useSyncStatus,
  useToggleFlag,
  useToggleRead,
  useUnreadCounts,
} from '../../hooks/queries/useMailMessages'
import { useMailListView } from '../../hooks/queries/useMailSettings'
import { usePermanentDeleteMail } from '../../hooks/queries/useMailTrash'
import type { MailMoveTarget, MailServerFolder } from '../../types/mailFolder'
import {
  type EmailAttachmentMeta,
  type EmailMessageDetail,
  type EmailMessageSummary,
  type MailFolder,
  type MailIssueDraft,
  toCategoryState,
} from '../../types/mailMessage'
import { MailAttachmentChip } from './MailAttachmentChip'
import { MailAttachmentStrip } from './MailAttachmentStrip'
import { MailZoomBar, type ZoomBarFocusHandle } from './MailBodyZoomControls'
import { MailDraftsPage } from './MailDraftsPage'
import { mailListEmptyCopy } from './mailEmptyCopy'
import { MAIL_DETAIL_PARAM } from './mailHistory'
import { MailHtmlFrame } from './MailHtmlFrame'
import { MailListActions, MailSyncControls } from './MailInboxFilterControls'
import { MailListFrame } from './MailListFrame'
import { MessageRow } from './MailMessageRow'
import { MailMobileDetail, MailMobileDetailBar, MailMobileSummaryButton } from './MailMobileDetail'
import { MailRecipientSummary } from './MailRecipientSummary'
import { MailRowList } from './MailRowList'
import { nextMenuRowId } from './mailRowPosition'
import { MailScheduledPage } from './MailScheduledPage'
import { MailTodoPage } from './MailTodoPage'
import { MailToIssueDialog } from './MailToIssueDialog'
import { useMailAttachmentViewer } from './useMailAttachmentViewer'
import { useMailScreenContext } from './useMailScreenContext'

// 목록 로딩 중 시트·길게 누르기에 넘길 빈 목록 — 렌더마다 새 배열을 만들지 않게 모듈에 하나만 둔다.
const EMPTY_MESSAGES: EmailMessageSummary[] = []

/** 메일 한 통의 링크 대상(WP-1236) — 목록 줄 길게 누르기·우클릭 메뉴가 쓴다. 상세의 대상(MailDetail)과 같은 주소·이름. */
function mailShareTarget(accountId: number, m: Pick<EmailMessageSummary, 'id' | 'subject'>): ShareTarget {
  return { kind: 'mail', url: appUrl(mailMessagePath(accountId, m.id)), title: mailSubjectText(m.subject) }
}

/** 서버 메일함 상태 줄과 빈 목록이 함께 쓰는 조회·동기화 결과(WP-1963). */
type MailFolderState = 'paused' | 'loading' | 'folders-failed' | 'missing' | 'syncing' | 'sync-failed' | 'list-failed' | 'not-synced' | 'ready'

const MAIL_FOLDER_PROGRESS = { title: '메일함을 가져오는 중…', description: '잠시만 기다려 주세요.' }
const MAIL_FOLDER_STATE_COPY: Record<MailFolderState, { title: string; description?: string }> = {
  paused: { title: LIST_PAUSED_LABEL, description: MAIL_PAUSED_DESCRIPTION },
  loading: MAIL_FOLDER_PROGRESS,
  'folders-failed': { title: '메일함 목록을 불러오지 못했습니다' },
  missing: { title: '메일함을 찾을 수 없습니다' },
  syncing: MAIL_FOLDER_PROGRESS,
  'sync-failed': { title: '메일함을 가져오지 못했습니다' },
  'list-failed': { title: '메일 목록을 불러오지 못했습니다' },
  'not-synced': { title: '아직 가져오지 않았습니다' },
  ready: { title: '이 메일함에 메일이 없습니다' },
}

/**
 * 서버 메일함 상태 줄(WP-961) — 조회를 마쳤으면 가져온 기간과 시각을 표시한다.
 * 휴지통(WP-1681)은 최근 30일만 가져오므로 「더 가져오기」를 숨긴다.
 */
function MailFolderStatusRow({
  folder,
  state,
  olderSyncing,
  onRefresh,
  onFetchOlder,
}: {
  folder: MailServerFolder | undefined
  state: MailFolderState
  olderSyncing: boolean
  onRefresh: () => void
  onFetchOlder: () => void
}) {
  const at = state === 'ready' ? folder?.folderSyncedAt : null
  const isTrash = folder?.role === 'TRASH'
  const days = folder ? folderRangeDays(folder) : null
  let text = MAIL_FOLDER_STATE_COPY[state].title
  if (at) text = `${days != null ? `최근 ${days}일 · ` : ''}${formatRelativeTime(at)}에 가져옴`
  else if (state === 'ready') text = '메일함을 가져왔습니다'
  const syncing = state === 'syncing'
  const disabled = state === 'paused' || !folder?.selectable
  // WP-3561 가져오는 중에는 끄지 않는다 — disabled 가 되면 키보드 초점이 본문으로 떨어진다. 알리기만 하고 누르기는 무시한다.
  const busy = syncing && !disabled
  const busyProps = (run: () => void) => ({
    'aria-disabled': busy || undefined,
    'aria-busy': busy || undefined,
    onClick: () => {
      if (!busy) run()
    },
    onKeyDown: preventHeldEnter,
  })
  return (
    <div data-testid="mail-box-status" className="flex items-center gap-2 border-b py-1.5 pl-4 pr-3 text-xs text-muted-foreground">
      <span data-testid="mail-box-status-text" title={at ? formatDateTime(at) : undefined} className="min-w-0 flex-1 truncate">
        {text}
      </span>
      <button
        type="button"
        data-testid="mail-box-refresh"
        aria-label="메일함 새로 고침"
        title="메일함 새로 고침"
        disabled={disabled}
        {...busyProps(onRefresh)}
        className={cn(
          'flex h-7 w-7 shrink-0 items-center justify-center rounded-md outline-none hover:bg-accent/50 hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50 max-lg:h-10 max-lg:w-10',
          busy && `cursor-progress ${BUSY_ICON_CLASS}`,
        )}
      >
        <RefreshCw className={cn('h-4 w-4', syncing && !olderSyncing && 'animate-spin')} />
      </button>
      {!isTrash && (
        <button
          type="button"
          data-testid="mail-box-older"
          disabled={disabled}
          {...busyProps(onFetchOlder)}
          className={cn(
            'relative inline-flex shrink-0 items-center gap-1.5 rounded-full border px-3 py-1 text-xs text-foreground outline-none transition-colors hover:bg-accent/50 focus-visible:ring-2 focus-visible:ring-ring disabled:pointer-events-none disabled:opacity-50 max-lg:h-9 max-lg:px-4 max-lg:text-sm',
            busy && `cursor-progress ${BUSY_BORDERED_CLASS}`,
          )}
        >
          {olderSyncing && <Loader2 aria-hidden className="h-3.5 w-3.5 animate-spin" />}
          더 가져오기
        </button>
      )}
    </div>
  )
}

function withPrefix(prefix: string, subject: string | null): string {
  const s = subject ?? ''
  return s.toLowerCase().startsWith(prefix.toLowerCase()) ? s : `${prefix} ${s}`
}

/**
 * 답장·전체답장 작성 초안. 전체답장 참조는 원본 받는사람·참조에서 나(selfAddress)와 보낸 사람을 뺀 나머지 —
 * 따옴표 안 쉼표를 지키며 사람 단위로 나눈다(WP-400).
 */
function buildReplyDraft(detail: EmailMessageDetail, all: boolean, accountId: number, selfAddress: string): ComposeDraft {
  return {
    mode: 'reply',
    accountId,
    to: detail.fromAddress ? [detail.fromAddress] : [],
    cc: all ? replyAllCc(detail.toAddresses, detail.ccAddresses, selfAddress, detail.fromAddress) : [],
    bcc: [],
    // WP-2030: 기밀 원문이면 「[기밀]」 머리말을 빼고 기밀 토글을 켠 채 연다(서버가 머리말을 다시 붙인다).
    subject: withPrefix('Re:', confidentialDisplaySubject(detail.subject ?? '', !!detail.confidential)),
    ...(detail.confidential ? { confidential: true } : {}),
    initialHtml: '',
    // 인용문은 에디터 밖 raw HTML/text 로 보관 — AI 개선본 교체(setContent)가 지우지 않는다.
    quote: buildQuote(detail, 'reply'),
    inReplyToMessageId: detail.id,
    // 임시저장을 다시 열 때 인용문을 원본으로 다시 만든다(WP-577).
    sourceMessageId: detail.id,
  }
}

// 모바일 상세 첨부 목록(WP-400) — 칩을 누르면 통합 첨부 뷰어로 연다(WP-280). 다운로드는 뷰어의 ⬇ 가 맡는다.
// 첨부가 첫 화면을 차지하지 않게 가로로 스크롤되는 한 줄 작은 칩. 화면 가장자리까지 스크롤되게 좌우 여백(px-4)만큼 바깥으로 넓힌다.
// 스크롤바를 숨겨 더 있는지 보이지 않으므로, 오른쪽에 남은 칩이 있을 때만 화면 끝에 흐림을 얹는다(WP-3154).
// 데스크톱은 MailAttachmentStrip(WP-3154)이 그린다.
function AttachmentList({
  attachments,
  onPreview,
}: {
  attachments: EmailAttachmentMeta[]
  onPreview: (a: EmailAttachmentMeta) => void
}) {
  const listRef = useRef<HTMLUListElement>(null)
  // 스크롤·크기·첨부 구성이 바뀔 때마다 다시 잰다. 메일이 바뀌면 상세가 key 로 새로 그려져 스크롤 위치도 처음부터다.
  const canScrollRight = useCanScrollRight(listRef)
  return (
    // 래퍼가 바깥 여백을 맡아 흐림의 right-0 이 화면 끝(스크롤 영역의 보이는 끝)에 놓인다.
    <div className="relative -mx-4 mt-2">
      <ul
        ref={listRef}
        data-testid="mail-attachments"
        aria-label={`첨부 파일 ${attachments.length}개`}
        className={cn('flex flex-nowrap gap-2 overflow-x-auto px-4 py-1.5', HIDE_SCROLLBAR)}
      >
        {attachments.map((a) => (
          <MailAttachmentChip key={a.id} attachment={a} onPreview={onPreview} variant="compact" />
        ))}
      </ul>
      {canScrollRight && (
        <div data-testid="mail-attachments-fade" aria-hidden className={cn(SCROLL_FADE_RIGHT, 'w-8 to-transparent')} />
      )}
    </div>
  )
}

/**
 * 데스크톱 더보기의 AI 항목(WP-2278) — AI 답장 초안·AI 이슈 생성이 같은 모양을 쓴다.
 * 평소엔 AiLabel(✨), 진행 중엔 꺼지고 크기 클래스 없는 Loader2 + 「…중」 글자(디자인 시스템 §7.2 AI 액션 트리거).
 */
function AiMoreMenuItem({
  testId,
  pending,
  label,
  pendingLabel,
  onSelect,
}: {
  testId: string
  pending: boolean
  label: string
  pendingLabel: string
  onSelect: () => void
}) {
  return (
    <DropdownMenuItem data-testid={testId} disabled={pending} onSelect={onSelect}>
      {pending ? (
        <>
          <Loader2 className="animate-spin" aria-hidden /> {pendingLabel}
        </>
      ) : (
        <AiLabel>{label}</AiLabel>
      )}
    </DropdownMenuItem>
  )
}

/**
 * 상세 칸의 숨은 구역 헤딩(WP-1889) — 스크린리더가 헤딩 탐색으로 상세 칸에 닿게 한다.
 * 내용이 열리면 본문 제목 h2 가 대신하므로 칸 바깥 한 곳이 아니라 빈·로딩·오류 분기마다 둔다.
 */
function MailDetailSrHeading() {
  return <h2 className="sr-only">메일 상세</h2>
}

/**
 * 다시 시도 성공 뒤 초점을 넘길 상세의 첫 조작 요소(WP-1911 리뷰 반려) — LoadErrorState 의 기본 순서는 안내 자리의
 * 첫 조작 요소를 골라 휴대폰에선 상단바 뒤로 단추로 떨어진다. 상세의 첫 조작 요소(답장 단추)를 먼저 고르고,
 * 아직 없으면 상단바 밖의 첫 조작 요소를 고른다. jsdom 은 getClientRects 를 못 재어 null — LoadErrorState 는
 * 기본 순서로 내려간다.
 * 휴대폰 경로에서만 넘긴다(호출 쪽에서 isMobile 일 때만) — 데스크톱은 상단바가 없고 기본 순서(숨은 h2 다음 첫 조작
 * 요소)가 상세 위쪽 조작 요소를 먼저 건드는 게 맞다(리뷰 반려 — 이 고르기가 데스크톱에도 걸려 답장 단추로 건너뛰었다).
 * 대체 경로는 뒤로 단추가 든 상단바(<header> — ‹ 뒤로·⋯ 메뉴·✦ 가 그 안에 있다) 안 요소를 통째로 건너뛴다.
 * testId 로 하나씩 고르던 건 `mail-back` 이 뒤로 단추가 아니라 바 자체의 표시라 맞지 않았고, 성공 화면도 같은 바를
 * 그리므로 끊어진다(리뷰 반려).
 */
function focusAfterDetailRetry(): HTMLElement | null {
  const pane = document.querySelector<HTMLElement>('[data-testid="mail-detail-pane"]')
  if (!pane) return null
  const visible = (el: HTMLElement) => el.getClientRects().length > 0
  const reply = Array.from(pane.querySelectorAll<HTMLElement>('[data-testid="mail-reply"]')).find(visible)
  if (reply) return reply
  return (
    Array.from(pane.querySelectorAll<HTMLElement>(FOCUSABLE)).find(
      (el) => visible(el) && !el.closest('header'),
    ) ?? null
  )
}

// 선택한 메시지의 본문 패널 — text 우선, HTML 만 있으면 스크립트 차단 iframe 으로 렌더.
function MessageDetailPanel({
  messageId,
  accountId,
  aiEnabled,
  onReply,
  onReplyAll,
  onForward,
  onAiReplyDraft,
  aiDraftPending,
  onAiIssue,
  issueDraftPending,
  onMarkUnread,
  onToggleFlag,
  onBack,
  moveActions,
  onOpenMoveSheet,
  onChangeCategory,
  onOpenCategorySheet,
  fullView = false,
  onToggleFullView,
}: {
  messageId: number | null
  /** 열린 메일의 계정(WP-1234) — 메일 링크(/mail/:accountId?messageId=)를 만든다. 상세 응답에는 계정이 없다. */
  accountId: number | undefined
  aiEnabled: boolean
  onReply: (detail: EmailMessageDetail) => void
  onReplyAll: (detail: EmailMessageDetail) => void
  onForward: (detail: EmailMessageDetail) => void
  onAiReplyDraft: (detail: EmailMessageDetail) => void
  aiDraftPending: boolean
  onAiIssue: (detail: EmailMessageDetail) => void
  issueDraftPending: boolean
  /** WP-187 열린 메일을 안읽음으로 표시하고 상세를 닫는다. */
  onMarkUnread: () => void
  /** WP-1741 열린 메일 별표 켜기/끄기 — 목록 행 별과 같은 처리(같은 캐시를 바꿔 둘이 늘 같다). */
  onToggleFlag: (id: number, flagged: boolean) => void
  /** 모바일 상단바 ‹ — 상세를 닫고 목록으로(WP-400 부터 상단바를 이 패널이 그린다: ⋯ 메뉴가 패널 상태를 쓴다). */
  onBack: () => void
  /** WP-962 열린 메일의 보관·옮기기·삭제 — 보낸편지함 등 옮길 수 없는 보기면 null. */
  moveActions: MailMoveActions | null
  /** WP-962 모바일 ⋯ 「옮기기」 — 바텀 시트로 메일함을 고른다(시트는 메일함 화면이 그린다). */
  onOpenMoveSheet: () => void
  /**
   * WP-1341 분류 바꾸기(나에게만 적용) — 보낸편지함·서버 메일함 보기(AI 배지를 끄는 보기)에서는 null 이라 메뉴가 없다.
   * category null 은 AI 분류로 되돌리기. before 는 바꾸기 전 상세의 분류 상태.
   */
  onChangeCategory: ((messageId: number, category: string | null, before: MailCategoryState) => void) | null
  /** WP-1341 모바일 ⋯ 「분류 바꾸기」 — 분류 시트를 연다(시트는 메일함 화면이 그린다). */
  onOpenCategorySheet: (messageId: number, current: MailCategoryState) => void
  /** WP-2277 크게 보기 켜짐 여부 — 단추의 눌림·라벨이 따른다(데스크톱만 쓴다). */
  fullView?: boolean
  /** WP-2277 크게 보기 켜고 끄기 — 없으면 단추를 그리지 않는다. */
  onToggleFullView?: () => void
}) {
  // WP-1908: 쿼리 결과를 통째로 받는다 — LoadErrorState 가 다시 시도·잠금을 꺼내고, 실패 판정은 다시 부르는 중에도 유지돼야 한다.
  const messageQuery = useMailMessage(messageId)
  const { data: detail, isLoading } = messageQuery
  // 실패 안내 판정 — 첨부 뷰어 판정과 오류 분기가 같은 값을 쓴다(WP-1908).
  const loadFailed = showsLoadError(messageQuery)
  // 받은 적 없는 실패·끊김 안내(errorProps)와 재조회 실패 배너(bannerProps) — 목록과 같은 판정(WP-3491). 다시 시도 중에도 서버 사유를 잇는다(WP-2578).
  const { errorProps, bannerProps } = useMailListUnavailable(messageQuery, messageId, '메일을 불러오지 못했습니다', '메일을 다시 불러오지 못했습니다')
  // 비서가 있을 때만 요약 조회 — aiAvailable false면 fetch 자체를 생략해 불필요한 API 호출을 막는다.
  const aiAvailable = useAiAvailable()
  // 휴대폰 폭 판정 — 모바일은 상단바·하단 액션 바 배치(WP-400)로 그린다. 조기 return 앞(훅 순서 고정).
  const isMobile = useIsMobile()
  const { data: summaryData, isFetching: summaryFetching } = useMailSummary(messageId, aiAvailable)
  // WP-1234 지금 보는 메일 — 데스크톱 동작 줄 끝 🔗·모바일 상단바 ⬆︎·⇧⌘, 가 쓴다. 상세를 받은 뒤에만 등록한다.
  const detailId = detail?.id
  const detailSubject = detail?.subject
  const shareTarget = useMemo<ShareTarget | null>(
    () =>
      detailId != null && accountId != null
        ? { kind: 'mail', url: appUrl(mailMessagePath(accountId, detailId)), title: mailSubjectText(detailSubject) }
        : null,
    [detailId, detailSubject, accountId],
  )
  useRegisterShareTarget(shareTarget)
  // WP-149 요약 생략 메일의 "AI 요약" 버튼 — 누를 때만 생성(결과는 요약 캐시에 바로 반영)
  const generateSummary = useGenerateMailSummary()
  // 생성 중 표시는 이 메일을 생성 중일 때만 — 다른 메일로 옮겨도 스켈레톤이 따라오지 않게
  const generatingThis = generateSummary.isPending && generateSummary.variables === messageId
  const summaryLoading = summaryFetching || generatingThis
  const showSummaryButton =
    aiAvailable && !summaryLoading && !summaryData?.summary && summaryData?.status === 'SKIPPED'
  // WP-400 모바일: 「AI 요약 보기」를 누른 메일 — 생성된 요약을 펼친 채 보여 준다. 열린 메일이 바뀌면 렌더 중에 비워
  // 다른 메일을 갔다 돌아오면 다른 요약처럼 접힌 채 나온다(mutation 의 variables 는 다음 요청 전까지 남아 판정에 쓰지 않는다).
  const [summaryRequestedId, setSummaryRequestedId] = useState<number | null>(null)
  if (summaryRequestedId != null && summaryRequestedId !== messageId) setSummaryRequestedId(null)
  // #520 연결된 이슈 키 조회 — issueKey 있으면 배지 표시.
  const linked = useLinkedIssue(messageId, aiEnabled)
  // HTML 본문이 있으면 그것을 iframe 으로 보이고, text 본문은 HTML 이 없을 때만 보인다(WP-1725) — 다크 변환·인라인 치환·첨부 숨김은
  // HTML 을 보일 때만 적용. 둘 다 가진 메일(이 앱이 보낸 메일의 보낸편지함 사본·IMAP multipart/alternative)을 text 로 보여
  // 서명·서식이 평문으로 보이던 문제를 고친다 — 메일 클라이언트들처럼 HTML 을 우선한다.
  // 아래 훅들은 조기 return 이전에 호출(훅 순서 고정).
  const rawHtml = detail?.bodyHtml ?? null
  const attachments = detail?.attachments
  const showsHtml = !!rawHtml
  // WP-103·WP-159 다크 테마면 HTML 메일을 색 단위로 어둡게 변환 — base64 치환 전 원문에 적용해 파싱 비용을 줄인다.
  // 변환된 메일(다크 테마의 HTML 본문)에는 "원본 보기" 토글을 둔다(Outlook 의 배경 전환과 같은 역할).
  // 원본 보기는 해당 메시지에만 유효 — id 로 기억해 다른 메일을 열면 effect 없이 다크 기본값으로 돌아간다.
  const darkHtml = useMailDarkHtml(showsHtml ? rawHtml : null)
  const [originalShownId, setOriginalShownId] = useState<number | null>(null)
  const darkened = showsHtml && darkHtml !== rawHtml
  const showOriginal = darkened && originalShownId === messageId
  // WP-2278 더보기 단추 — 「완전히 삭제」 확인 창이 닫힐 때 초점이 돌아갈 곳(메뉴 항목은 메뉴와 함께 사라진다). 조기 return 앞(훅 순서 고정).
  const moreTriggerRef = useRef<HTMLButtonElement>(null)
  // 더보기 「본문 확대」로 메뉴가 닫히는 중인가 — 닫힘 뒤 초점을 ⋯ 대신 막대의 확대 단추로 옮길 때 쓴다.
  const focusZoomBarRef = useRef(false)
  // 데스크톱 확대 막대에서 켜진 단추(+ → − → 비율) — 위 경우 초점을 받는다(200% 에서는 + 가 꺼져 −).
  const zoomFocusRef = useRef<ZoomBarFocusHandle>(null)
  // WP-2276 본문 확대 — 비율과 모바일 확대 막대 열림을 메일별 상태 하나로 둔다(저장·기억 없음).
  // 모바일 ⋯ 메뉴는 항목을 누르면 닫혀서 막대는 본문 위에 따로 연다.
  const [zoom, setZoom] = useState<{ id: number | null; pct: number; barOpen: boolean }>({ id: null, pct: MAIL_ZOOM_DEFAULT, barOpen: false })
  // 다른 메일을 열면 effect 없이 렌더 중에 초기화한다 — 남겨 두면 A(130) → B → A 때 id 가 다시 맞아 130 이 되살아난다.
  if (zoom.id !== messageId) setZoom({ id: messageId, pct: MAIL_ZOOM_DEFAULT, barOpen: false })
  const zoomPct = zoom.id === messageId ? zoom.pct : MAIL_ZOOM_DEFAULT
  const zoomBarOpen = zoom.id === messageId && zoom.barOpen
  const setZoomPct = (pct: number) => setZoom({ id: messageId, pct, barOpen: zoomBarOpen })
  const setZoomBarOpen = (barOpen: boolean) => setZoom({ id: messageId, pct: zoomPct, barOpen })
  // 텍스트 본문(pre)은 iframe 이 아니라 요소 style zoom 으로 키운다 — 모바일·데스크톱 pre 가 같이 쓴다. 100% 면 style 을 달지 않는다.
  const textZoomStyle = zoomPct === MAIL_ZOOM_DEFAULT ? undefined : { zoom: zoomFactor(zoomPct) }
  // WP-65 본문 인라인 이미지(cid:)를 data URI 로 치환 — 다크 변환 결과(또는 원본 보기 시 원문)에 적용
  const { html: bodyHtml, inlinedIds } = useInlineMailHtml(showOriginal ? rawHtml : darkHtml, attachments, showsHtml)
  // 보일 본문이 있는가 — 「본문 확대」 메뉴 항목(데스크톱 더보기·모바일 ⋯)을 이때만 둔다.
  const hasBody = Boolean((showsHtml && bodyHtml) || detail?.bodyText)
  // WP-70 본문 cid 로 표시되는 인라인 이미지(서명 로고 등)는 첨부 목록에서 뺀다. 매칭되지 않았거나 조회에 실패한 첨부는
  // 그대로 표시 — 본문에서도 목록에서도 사라지지 않게.
  const listedAttachments = useMemo(
    () => (attachments ?? []).filter((a) => !inlinedIds.has(a.id)),
    [attachments, inlinedIds],
  )
  // WP-280 첨부 뷰어 — 묶음은 목록에 보이는 첨부(인라인 이미지 제외). 상세 조회가 끝났거나(실패 포함) 열린 메일이 없으면
  // "찾을 수 없음"을 판정한다 — 메일 없이·조회 실패로 남은 ?preview 가 뷰어도 안내도 없이 URL 에 남지 않게(다른 호스트와 같은 규칙).
  // 실패 판정은 화면과 같은 showsLoadError — 실패 뒤 다시 부르는 중(isError 가 잠시 false)에도 판정이 미정으로 돌아가지 않게(WP-1908).
  const attachmentViewer = useMailAttachmentViewer(messageId, listedAttachments, messageId == null || detail != null || loadFailed)
  // 모든 분기(빈 상태·로딩·오류·상세)를 같은 Fragment 의 같은 자리에 뷰어 노드와 함께 그린다 — 분기가 바뀌어도 뷰어가 리마운트되지 않게.
  const withViewer = (body: ReactNode) => (
    <>
      {body}
      {attachmentViewer.viewerNode}
    </>
  )

  if (!messageId) {
    /** 빈 상태 — DS §2.5: 아이콘 + 제목 + 설명 (CTA는 단순 안내이므로 생략) */
    return withViewer(
      // WP-1947: 공용 EmptyState — sr-only 헤딩은 leading, 글 묶음 간격은 grouped(space-y-1).
      <EmptyState
        testId="mail-detail-empty"
        className="h-full justify-center gap-3"
        leading={<MailDetailSrHeading />}
        icon={Mail}
        grouped
        title="메일을 선택하세요"
        description="왼쪽 목록에서 메일을 클릭하면 내용이 표시됩니다"
      />,
    )
  }
  // 모바일은 로딩·오류 화면에도 상단바(‹·안 읽음)를 둔다 — 상세가 화면 전체라 바가 없으면 돌아갈 길이 없다.
  const withMobileBar = (body: ReactNode) =>
    isMobile ? (
      <>
        <MailMobileDetailBar onBack={onBack} onMarkUnread={onMarkUnread} />
        {body}
      </>
    ) : (
      body
    )
  // WP-2277 크게 보기 단추 — 성공 제목 줄·로딩·오류 분기가 같은 것을 쓴다(불러오기 실패로 열린 크게 보기에서도 빠져나갈 길이 화면에 있어야 한다).
  const fullViewButton = onToggleFullView ? (
    <Button
      variant="ghost"
      size="icon-sm"
      data-testid="mail-full-view-toggle"
      // 이름이 지금 누르면 할 일(크게 보기·원래 크기로)을 말하므로 aria-pressed 는 두지 않는다 — 함께 두면 「원래 크기로, 눌림」으로 읽힌다(WP-2277 리뷰 후속).
      aria-label={fullView ? '원래 크기로' : '크게 보기'}
      onClick={onToggleFullView}
    >
      {fullView ? <Minimize2 aria-hidden /> : <Maximize2 aria-hidden />}
    </Button>
  ) : null
  // 로딩·오류 분기용 줄 — 크게 보기일 때만 오른쪽 끝에 단추를 둔다(평소 크기에선 목록이 보여 빠져나갈 필요가 없다).
  const fullViewExitBar = fullView && fullViewButton ? <div className="flex justify-end px-4 pt-2">{fullViewButton}</div> : null
  // 첫 조회가 실패한 뒤 다시 부르는 중(pending)에도 로딩이 아니라 오류 안내를 유지한다(WP-1908) — 초점이 단추에 남는다.
  // 끊김 안내를 보였던 메일(WP-3491)도 다시 받는 동안 로딩으로 바꾸지 않는다.
  if (isLoading && !errorProps) {
    // 감싸는 div 대신 Fragment — 로딩·오류·성공 어느 분기에서든 안내의 부모가 슬롯 contents div 로 같아,
    // 로딩→성공 전환 때도 부모가 갈라지지 않는다(WP-1911). 스타일은 문구를 감싸는 p 에 그대로 둔다.
    return withViewer(
      withMobileBar(
        <>
          {fullViewExitBar}
          <MailDetailSrHeading />
          <p className="p-6 text-sm text-muted-foreground">불러오는 중…</p>
        </>,
      ),
    )
  }
  // WP-1911: 데이터 없이 실패한 경우에만 본문 자리 block 안내 — 데이터가 있는 재조회 실패는 아래 배너로만 알린다(본문 유지).
  if (errorProps || !detail) {
    // 숨은 h2 는 안내와 같은 부모 안에 둔다 — LoadErrorState 가 성공 뒤 초점을 부모 영역 안에서 옮기기 때문.
    // 감싸는 div 를 없애 그 부모가 슬롯 contents div(MailComposePaneSlot, 성공 화면까지 남는다)가 되게 한다(WP-1911).
    return withViewer(
      withMobileBar(
        <>
          {fullViewExitBar}
          <MailDetailSrHeading />
          {/* WP-3491 끊김과 실패는 같은 요소의 속성만 바꾼다 — 다시 시도 단추·초점이 이어진다. 끊김은 MailPausedStatus 가 읽는다. */}
          <LoadErrorState
            {...(errorProps ?? { title: '메일을 불러오지 못했습니다', queries: [messageQuery] })}
            testId="mail-detail-error"
            className="px-6"
            // 성공 뒤 초점이 상단바 뒤로 단추로 떨어지지 않게 상세 첫 조작 요소로 넘긴다(리뷰 반려 — E2E 로 고정).
            // 데스크톱엔 넘기지 않는다 — 기본 순서(숨은 h2 다음 첫 조작 요소)가 위쪽 조작 요소를 먼저 건드는 게 맞다(리뷰 반려).
            focusAfterRetry={isMobile ? focusAfterDetailRetry : undefined}
          />
        </>,
      ),
    )
  }
  // WP-1911 데이터 있는 재조회 실패 — 상세는 그대로 두고(본문을 오류로 덮지 않게) 상단 한 줄 배너로만 알린다.
  // 데스크톱은 #mail-detail 첫 자식, 모바일은 MailMobileDetail 상단바 아래 같은 값을 그린다.
  // border-b 는 banner 변형이 이미 준다(목록 배너와 같은 모양 — 리뷰 반려).
  const detailRetryBanner = bannerProps ? (
    <LoadErrorState {...bannerProps} testId="mail-detail-error" variant="banner" className="px-4 py-3" />
  ) : null

  // #520 이슈 승격 배지 — issueKey 있을 때만 표시. AI 표면이므로 ai-accent 시맨틱 토큰 사용. 데스크톱·모바일 공용.
  const linkedBadge = linked.data?.issueKey ? (
    <span
      data-testid="mail-linked-issue"
      className="inline-flex items-center gap-1 rounded bg-ai-accent-subtle px-1.5 py-0.5 text-xs text-ai-accent"
    >
      이슈로 만듦: {linked.data.issueKey}
    </span>
  ) : null
  // WP-3154 데스크톱 첨부 — 한 줄 칩으로 바로 보이고 넘치는 것만 「+n개」로 접는다. key 로 메일마다 폭을 새로 잰다.
  const attachmentList =
    listedAttachments.length > 0 ? (
      <MailAttachmentStrip
        key={detail.id}
        attachments={listedAttachments}
        onPreview={attachmentViewer.onPreview}
      />
    ) : null
  const aiActions = aiAvailable && aiEnabled
  // WP-1341 열린 메일의 분류 상태 — 메뉴의 현재 값(✓)·되돌리기 항목·[되돌리기] 값.
  const categoryState = toCategoryState(detail)
  // WP-986 일정 초대 카드 — 초대·취소 메일일 때만. 데스크톱(본문 위)·모바일(본문 슬롯 위) 공용.
  const inviteCard = detail.calendarInvite ? (
    <MailCalendarInviteCard messageId={detail.id} invite={detail.calendarInvite} />
  ) : null
  // 수신 일시는 목록 행에만 있고 상세 머리엔 없었다(WP-1723) — 받은편지함은 receivedAt, 보냄·보관함 등
  // 수신 일시 없는 메일은 sentAt 로 대체하고, 둘 다 없으면 시간 줄 자체를 그리지 않는다.
  const headerTime = formatMailHeaderTime(detail.receivedAt ?? detail.sentAt)
  // WP-1741 별표 켜기/끄기 — 모바일 ⋯ 메뉴·데스크톱 툴바 단추가 같은 전환을 쓴다.
  const toggleFlag = () => onToggleFlag(detail.id, !detail.flagged)

  // WP-2278 데스크톱 동작 줄 — 밖/더보기 나눔. 본문 확대 항목은 막대가 닫혀 있을 때만(열려 있으면 눌러도 바뀌는 것이 없다).
  const { outside: outsideActions, more: moreActions } = splitMailDetailActions({
    archive: !!moveActions?.avail.archive,
    move: !!moveActions?.avail.move,
    trash: !!moveActions?.avail.trash,
    restore: !!moveActions?.avail.restore,
    permanentDelete: !!moveActions?.permanentDelete,
    category: !!onChangeCategory,
    zoom: hasBody && !zoomBarOpen,
    ai: !!aiActions,
  })
  // 더보기 안 항목이 진행 중인가 — 메뉴가 닫혀도 ⋯ 자리에서 진행을 알린다(AI 초안·AI 이슈·완전히 삭제).
  const morePending = aiDraftPending || issueDraftPending || !!moveActions?.permanentDelete?.pending

  // WP-400 모바일 — 첫 화면에 본문이 보이게 메타를 접고, 액션은 하단 고정 바·⋯ 메뉴로 옮긴다(데스크톱은 아래 원래 마크업).
  if (isMobile) {
    const mobileSummary = !aiAvailable ? null : summaryData?.summary || summaryLoading ? (
      <AiContent
        label="AI 요약"
        collapsible
        defaultOpen={summaryRequestedId === messageId}
        preview={summaryData?.summary ? firstSummaryLine(summaryData.summary) : '요약을 만드는 중…'}
        data-testid="mail-ai-summary"
      >
        {summaryData?.summary ? (
          <span>{summaryData.summary}</span>
        ) : (
          <AiSummarySkeleton testId="mail-ai-summary-loading" />
        )}
      </AiContent>
    ) : showSummaryButton ? (
      <MailMobileSummaryButton
        onClick={() => {
          // 눌렀는데 접힌 카드만 남지 않게 — 이 메일을 펼침 대상으로 기억한다.
          setSummaryRequestedId(messageId)
          generateSummary.mutate(messageId)
        }}
      />
    ) : null
    // HTML 본문 iframe 은 스크롤 영역 높이(100cqh, 위아래 여백 1rem 제외)를 차지한다 — MailMobileDetail 주석 참조.
    // HTML 우선(showsHtml), 없으면 text(WP-1725).
    const mobileBodyContent = showsHtml && bodyHtml ? (
      <MailHtmlFrame
        data-testid="mail-body-html"
        title="메일 본문"
        html={bodyHtml}
        zoom={zoomPct}
        // 높이는 바깥 본문 슬롯(flex 세로, 100cqh)이 정한다 — 확대 막대가 열리면 막대가 제 높이를 갖고 iframe 이 남은 높이를 채운다.
        className="block min-h-0 w-full flex-1 border-0"
      />
    ) : detail.bodyText ? (
      <pre data-testid="mail-body-text" className={`whitespace-pre-wrap break-words font-sans ${BODY_TEXT_CLASS}`} style={textZoomStyle}>{detail.bodyText}</pre>
    ) : (
      <div className="text-sm text-muted-foreground">본문이 없습니다</div>
    )
    // 본문 확대 막대 — ⋯ 메뉴 「본문 확대」로 열고 ×로 닫는다(닫아도 비율은 유지). 본문 슬롯 맨 위.
    // sticky — 본문을 읽느라 아래로 스크롤한 뒤 열어도 막대가 화면 위에 붙어 보이게 한다(제자리면 위로 지나가 「아무 일 없음」처럼 보였다).
    // HTML 본문은 스크롤 영역 높이(100cqh, 위아래 여백 1rem 제외)의 세로 flex 슬롯에 막대 + iframe(flex-1)으로 둔다 —
    // 막대 높이를 숫자로 빼지 않아 단추 크기·글자 배율이 바뀌어도 본문 아래가 가려지지 않는다(리뷰 후속 #2994).
    const htmlBody = showsHtml && bodyHtml
    const mobileBody = (
      <div data-testid="mail-body-slot" className={cn(htmlBody && 'flex h-[calc(100cqh-1rem)] min-h-[300px] flex-col')}>
        {zoomBarOpen && <MailZoomBar pct={zoomPct} onChange={setZoomPct} onClose={() => setZoomBarOpen(false)} />}
        {mobileBodyContent}
      </div>
    )
    return withViewer(
      <MailMobileDetail
        key={detail.id}
        detail={detail}
        share={shareTarget && <ShareSheetButton target={shareTarget} />}
        banner={detailRetryBanner}
        invite={inviteCard}
        onBack={onBack}
        onMarkUnread={onMarkUnread}
        menuItems={
          <>
            {/* WP-1741 별표 — 메뉴 맨 위. 상태는 글자가 말한다(「별표」/「별표 해제」, aria-pressed 를 겹쳐 달지 않는다). */}
            <button type="button" data-testid="mail-flag" onClick={toggleFlag}>
              <Star aria-hidden className={cn('h-4 w-4', detail.flagged && 'fill-current text-warning')} />
              {detail.flagged ? '별표 해제' : '별표'}
            </button>
            {/* WP-962 보관·옮기기 — 하단 바(답장 계열)에 자리가 없어 ⋯ 메뉴로. 삭제는 메뉴 맨 아래(아래 참고). */}
            {moveActions?.avail.archive && (
              <button type="button" data-testid="mail-archive" onClick={moveActions.onArchive}>
                <Archive aria-hidden className="h-4 w-4" />
                보관
              </button>
            )}
            {moveActions?.avail.move && (
              <button type="button" data-testid="mail-move" onClick={onOpenMoveSheet}>
                <FolderInput aria-hidden className="h-4 w-4" />
                옮기기
              </button>
            )}
            {/* WP-1341 분류 바꾸기 — 같은 목록의 바텀 시트를 연다(나에게만 적용). */}
            {onChangeCategory && (
              <button type="button" data-testid="mail-category" onClick={() => onOpenCategorySheet(detail.id, categoryState)}>
                <Tag aria-hidden className="h-4 w-4" />
                분류 바꾸기
              </button>
            )}
            {/* WP-2276 본문 확대 — 메뉴가 닫히므로 본문 위에 확대 막대를 연다. */}
            {/* 막대가 이미 열려 있으면 항목을 숨긴다 — 눌러도 바뀌는 것이 없어 무반응처럼 보였다(리뷰 후속 #2994). */}
            {hasBody && !zoomBarOpen && (
              <button type="button" data-testid="mail-zoom-menu" onClick={() => setZoomBarOpen(true)}>
                <ZoomIn aria-hidden className="h-4 w-4" />
                본문 확대
              </button>
            )}
            {/* AI 이슈 생성 — 하단 바에 자리가 없어 메뉴로. AI 기능은 아이콘 색으로 구분(디자인 시스템 §7.2). */}
            {aiActions && (
              <button
                type="button"
                data-testid="mail-ai-issue"
                disabled={issueDraftPending}
                onClick={() => onAiIssue(detail)}
              >
                {issueDraftPending ? (
                  <Loader2 aria-hidden className="h-4 w-4 animate-spin text-ai-accent" />
                ) : (
                  <AiIcon aria-hidden className="h-4 w-4 text-ai-accent" />
                )}
                {issueDraftPending ? '이슈 작성 중…' : 'AI로 이슈 만들기'}
              </button>
            )}
            {/* 원본 배경 보기 — 체크 항목(aria-pressed → 메뉴가 menuitemcheckbox 로 알린다). 다크 변환된 HTML 본문에만. */}
            {darkened && (
              <button
                type="button"
                data-testid="mail-body-theme-toggle"
                aria-pressed={showOriginal}
                onClick={() => setOriginalShownId(showOriginal ? null : messageId)}
              >
                <Sun aria-hidden className="h-4 w-4" />
                원본 배경으로 보기
                {showOriginal && <Check aria-hidden className="ml-auto h-4 w-4" />}
              </button>
            )}
            {/* WP-962 삭제(서버 휴지통) — 파괴적 항목이라 메뉴 맨 아래, 빨간 글자. */}
            {moveActions?.avail.trash && (
              <button type="button" data-testid="mail-trash" className="text-destructive" onClick={moveActions.onTrash}>
                <Trash2 aria-hidden className="h-4 w-4" />
                삭제
              </button>
            )}
            {/* WP-1681 휴지통 보기 — 보관·옮기기·삭제 대신 되살리기(원래 메일함으로). */}
            {moveActions?.avail.restore && (
              <button type="button" data-testid="mail-restore" onClick={moveActions.onRestore}>
                <ArchiveRestore aria-hidden className="h-4 w-4" />
                되살리기
              </button>
            )}
            {/* WP-1682 완전히 삭제 — 되돌릴 수 없는 항목이라 되살리기 다음 맨 아래, 빨간 글자. 확인 창은 메일함 화면이 연다. */}
            {moveActions?.permanentDelete && (
              <MailPermanentDeleteMenuItem
                state={moveActions.permanentDelete.state}
                pending={moveActions.permanentDelete.pending}
                onClick={() => moveActions.permanentDelete?.onRequest(detail.subject)}
              />
            )}
          </>
        }
        summary={mobileSummary}
        linkedIssue={linkedBadge}
        attachments={
          listedAttachments.length > 0 ? (
            <AttachmentList attachments={listedAttachments} onPreview={attachmentViewer.onPreview} />
          ) : null
        }
        body={mobileBody}
        onReply={() => onReply(detail)}
        onReplyAll={() => onReplyAll(detail)}
        onForward={() => onForward(detail)}
        aiReply={aiActions ? { onClick: () => onAiReplyDraft(detail), pending: aiDraftPending } : undefined}
      />,
    )
  }

  return withViewer(
    <div data-testid="mail-detail" className="flex h-full flex-col overflow-y-auto">
      {/* WP-1911 데이터 있는 재조회 실패 — 본문을 덮지 않게 첫 자식 배너로만 실패를 알린다. */}
      {detailRetryBanner}
      <div className="border-b p-4">
        {/* AI 요약 카드 — 비서 있을 때만. 객관 요약은 동의 불필요. 조회·생성 중에는 스켈레톤. */}
        {aiAvailable && (summaryData?.summary || summaryLoading) && (
          <AiContent
            label="AI 요약"
            collapsible
            defaultOpen
            className="mb-3"
            data-testid="mail-ai-summary"
          >
            {summaryData?.summary ? (
              <span>{summaryData.summary}</span>
            ) : (
              <AiSummarySkeleton testId="mail-ai-summary-loading" />
            )}
          </AiContent>
        )}
        {/* WP-149 요약을 생략한 메일(자동 발송 등) — 카드 대신 버튼. 서버가 SKIPPED 일 때만 내려준다(새 본문 400자 이하는 EMPTY). */}
        {showSummaryButton && (
          <Button
            type="button"
            variant="outline"
            size="sm"
            data-testid="mail-ai-summary-generate"
            className="mb-3"
            onClick={() => messageId && generateSummary.mutate(messageId)}
          >
            <AiLabel>AI 요약</AiLabel>
          </Button>
        )}
        {/* 수신 일시는 목록에만 있고 상세엔 없었다 — WP-1723. 제목은 줄바꿈·찍어내기(긴 제목이 시간 칸을 못 밀게 min-w-0), 시간은 오른쪽 끝 고정. */}
        <div className="flex items-start justify-between gap-3">
          <h2 className="min-w-0 break-words text-lg font-semibold">
            {/* WP-2030: 받은 기밀 메일은 「[기밀]」 머리말을 빼고 배지를 제목 앞에 보인다. */}
            {detail.confidential && <MailConfidentialBadge className="mr-2 align-middle" />}
            {mailDisplaySubject(detail)}
          </h2>
          {(headerTime || onToggleFullView) && (
            <div className="mt-1 flex shrink-0 items-center gap-2">
              {fullViewButton}
              {headerTime && (
                <time
                  data-testid="mail-detail-time"
                  dateTime={detail.receivedAt ?? detail.sentAt ?? undefined}
                  className="shrink-0 whitespace-nowrap text-xs text-muted-foreground"
                >
                  {headerTime}
                </time>
              )}
            </div>
          )}
        </div>
        {linkedBadge}
        <div className="mt-1 flex min-w-0 items-center gap-1.5 text-sm text-muted-foreground">
          <span className="min-w-0 break-words">
            {detail.fromName ? `${detail.fromName} <${detail.fromAddress}>` : detail.fromAddress}
          </span>
          <GeniaWorksSenderMark sentByGeniaWorks={detail.sentByGeniaWorks} />
        </div>
        {/* WP-3537 받는 사람은 한 줄 요약으로 접는다. 이 패널은 메일을 바꿔도 다시 만들어지지 않으므로,
            key 를 줘 앞 메일에서 펼친 목록이 새 메일에 남지 않게 한다(형제인 첨부 줄의 key 와 겹치지 않게 접두어를 붙인다). */}
        <MailRecipientSummary key={`recipients-${detail.id}`} detail={detail} />
        {/* WP-2278 동작 줄 — 밖에는 답장·전체답장·전달·별표·삭제(휴지통 보기는 되살리기)만 두고 나머지는 ⋯ 더보기 메뉴로 접는다.
            무엇을 어디에 둘지는 splitMailDetailActions 가 정한다. 좁은 칸에서 잘리지 않게 flex-wrap 은 남긴다. */}
        <div className="mt-2 flex flex-wrap items-center gap-2">
          <Button variant="outline" size="sm" data-testid="mail-reply" onClick={() => onReply(detail)}>
            <Reply className="h-3.5 w-3.5" /> 답장
          </Button>
          <Button variant="outline" size="sm" data-testid="mail-reply-all" onClick={() => onReplyAll(detail)}>
            <ReplyAll className="h-3.5 w-3.5" /> 전체답장
          </Button>
          <Button variant="outline" size="sm" data-testid="mail-forward" onClick={() => onForward(detail)}>
            <Forward className="h-3.5 w-3.5" /> 전달
          </Button>
          {/* WP-1741 별표 — 글자가 상태를 말한다(「별표」/「별표 해제」). 상세는 닫지 않는다. */}
          <Button variant="outline" size="sm" data-testid="mail-flag" onClick={toggleFlag}>
            <Star className={cn('h-3.5 w-3.5', detail.flagged && 'fill-current text-warning')} />
            {detail.flagged ? '별표 해제' : '별표'}
          </Button>
          {/* WP-962 삭제 — 누르면 상세가 닫히고 목록에서 빠진다(실행 취소 토스트). 보낸편지함에선 삭제만 있다(WP-2625, 판정을 따름). */}
          {outsideActions.includes('trash') && (
            <Button
              variant="outline"
              size="sm"
              data-testid="mail-trash"
              className="text-destructive hover:text-destructive"
              onClick={moveActions?.onTrash}
            >
              <Trash2 className="h-3.5 w-3.5" /> 삭제
            </Button>
          )}
          {/* WP-1681 휴지통 보기 — 삭제 자리에 되살리기. 누르면 상세가 닫히고 목록에서 빠진다(실행 취소 토스트). */}
          {outsideActions.includes('restore') && (
            <Button variant="outline" size="sm" data-testid="mail-restore" onClick={moveActions?.onRestore}>
              <ArchiveRestore className="h-3.5 w-3.5" /> 되살리기
            </Button>
          )}
          {/* WP-2278 ⋯ 더보기 — 항목 순서는 splitMailDetailActions 의 more 를 따른다. 메뉴 항목을 누르면 메뉴가 닫히고 기존과 같은 동작이 간다.
              옮기기·분류 바꾸기는 하위 메뉴(Radix Sub)다. */}
          <DropdownMenu modal={false}>
            <DropdownMenuTrigger asChild>
              {/* 진행 중 표시(리뷰 반영) — AI 답장 초안·AI 이슈 생성·완전히 삭제는 메뉴가 닫힌 뒤에도 오래 걸린다. 항목은 닫힌 메뉴 안에 있어
                  보이지 않으므로 ⋯ 자리를 스피너로 바꾸고 aria-busy 로 알린다(눌러 열면 항목에 「…중」이 보인다). */}
              <Button
                ref={moreTriggerRef}
                variant="outline"
                size="icon-sm"
                data-testid="mail-more"
                aria-label="더보기"
                title="더보기"
                aria-busy={morePending || undefined}
              >
                {morePending ? <Loader2 className="animate-spin" aria-hidden /> : <MoreHorizontal aria-hidden />}
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent
              align="end"
              data-testid="mail-more-menu"
              onClick={(e) => e.stopPropagation()}
              // 「본문 확대」로 닫힐 때는 초점을 ⋯ 로 돌려주지 않고 새로 열린 막대의 켜진 확대 막대 단추로 옮긴다 — 키보드 사용자가 바로 +/− 를 쓰게(리뷰 반영).
              onCloseAutoFocus={(e) => {
                if (!focusZoomBarRef.current) return
                focusZoomBarRef.current = false
                // 받을 단추가 아직 없으면 Radix 기본(⋯ 로 복귀)에 맡긴다.
                if (!zoomFocusRef.current) return
                e.preventDefault()
                zoomFocusRef.current.focus()
              }}
            >
              {moreActions.map((id) => {
                switch (id) {
                  case 'markUnread':
                    // WP-187 안 읽음으로 표시 — 누르면 상세가 닫힌다(열린 상세가 재조회되면 다시 읽음 처리되므로).
                    return (
                      <DropdownMenuItem key={id} data-testid="mail-mark-unread" onSelect={onMarkUnread}>
                        <Mail aria-hidden /> 안 읽음으로 표시
                      </DropdownMenuItem>
                    )
                  case 'archive':
                    return (
                      <DropdownMenuItem key={id} data-testid="mail-archive" onSelect={moveActions?.onArchive}>
                        <Archive aria-hidden /> 보관
                      </DropdownMenuItem>
                    )
                  case 'move':
                    return moveActions ? (
                      <DropdownMenuSub key={id}>
                        <DropdownMenuSubTrigger data-testid="mail-move">
                          <FolderInput aria-hidden /> 옮기기
                        </DropdownMenuSubTrigger>
                        <DropdownMenuSubContent data-testid="mail-move-menu" className={MAIL_MOVE_MENU_CONTENT_CLASS}>
                          <MailMoveTargetItems targets={moveActions.targets} onPick={moveActions.onMove} />
                        </DropdownMenuSubContent>
                      </DropdownMenuSub>
                    ) : null
                  case 'category':
                    // WP-1341 분류 바꾸기 — 나에게만 적용된다.
                    return onChangeCategory ? (
                      <DropdownMenuSub key={id}>
                        <DropdownMenuSubTrigger data-testid="mail-category">
                          <Tag aria-hidden /> 분류 바꾸기
                          {/* 지금 분류를 항목 옆에 보인다 — 동작 줄의 「분류: ○○」 단추가 빠져 펼치지 않고도 분류를 알 수 있게(리뷰 반영). */}
                          {categoryState.aiCategory && (
                            <span data-testid="mail-category-current" className="ml-auto pl-3 text-xs text-muted-foreground">
                              {categoryState.aiCategory}
                            </span>
                          )}
                        </DropdownMenuSubTrigger>
                        <DropdownMenuSubContent data-testid="mail-category-menu" className="w-56">
                          <MailCategoryItems current={categoryState} onPick={(c) => onChangeCategory(detail.id, c, categoryState)} />
                        </DropdownMenuSubContent>
                      </DropdownMenuSub>
                    ) : null
                  case 'zoom':
                    // WP-2276 본문 확대 — 메뉴가 닫히므로 본문 위에 확대 막대를 연다(막대가 열려 있으면 항목이 빠진다).
                    return (
                      <DropdownMenuItem
                        key={id}
                        data-testid="mail-zoom-menu"
                        onSelect={() => {
                          focusZoomBarRef.current = true
                          setZoomBarOpen(true)
                        }}
                      >
                        <ZoomIn aria-hidden /> 본문 확대
                      </DropdownMenuItem>
                    )
                  case 'aiReplyDraft':
                    return (
                      <AiMoreMenuItem
                        key={id}
                        testId="mail-ai-reply-draft"
                        pending={aiDraftPending}
                        label="AI 답장 초안"
                        pendingLabel="초안 작성 중…"
                        onSelect={() => onAiReplyDraft(detail)}
                      />
                    )
                  case 'aiIssue':
                    return (
                      <AiMoreMenuItem
                        key={id}
                        testId="mail-ai-issue"
                        pending={issueDraftPending}
                        label="AI 이슈 생성"
                        pendingLabel="이슈 작성 중…"
                        onSelect={() => onAiIssue(detail)}
                      />
                    )
                  case 'permanentDelete':
                    // WP-1682 완전히 삭제 — 파괴적 항목이라 구분선 아래 맨 끝. 확인 창을 거쳐 메일 서버에서도 지운다.
                    return moveActions?.permanentDelete ? (
                      <Fragment key={id}>
                        <DropdownMenuSeparator />
                        <PermanentDeleteItem subject={detail.subject} permanentDelete={moveActions.permanentDelete} testId="mail-permanent-delete" returnFocusTo={moreTriggerRef} />
                      </Fragment>
                    ) : null
                  default:
                    return null
                }
              })}
            </DropdownMenuContent>
          </DropdownMenu>
          {/* WP-1234 🔗 — 동작 줄 끝. 이 메일 링크를 바로 복사한다. */}
          {shareTarget && <CopyLinkButton target={shareTarget} className="size-8" />}
        </div>
        {attachmentList}
      </div>
      <div className="flex flex-1 flex-col p-4">
        {/* WP-2278 본문 확대 막대 — 더보기 「본문 확대」로 열고 ×로 닫는다(닫아도 비율은 유지). 모바일과 같은 막대. */}
        {zoomBarOpen && (
          <MailZoomBar
            pct={zoomPct}
            onChange={setZoomPct}
            onClose={() => {
              setZoomBarOpen(false)
              // × 로 막대가 사라지면 초점이 body 로 떨어진다 — 막대를 열었던 ⋯ 더보기(막대와 무관하게 남는다)로 돌려준다.
              moreTriggerRef.current?.focus()
            }}
            focusRef={zoomFocusRef}
          />
        )}
        {/* WP-986 일정 초대 카드 — 헤더와 본문 사이(초대 메일일 때만). */}
        {inviteCard && <div className="mb-4">{inviteCard}</div>}
        {/* HTML 우선(showsHtml), 없으면 text(WP-1725). */}
        {showsHtml && bodyHtml ? (
          <div className="flex min-h-0 flex-1 flex-col gap-2">
            {darkened && (
              <Button
                type="button"
                variant="ghost"
                size="xs"
                data-testid="mail-body-theme-toggle"
                className="self-end text-muted-foreground"
                onClick={() => setOriginalShownId(showOriginal ? null : messageId)}
              >
                {showOriginal ? <Moon aria-hidden /> : <Sun aria-hidden />}
                {showOriginal ? '다크 배경으로 보기' : '원본 배경으로 보기'}
              </Button>
            )}
            <MailHtmlFrame
              data-testid="mail-body-html"
              title="메일 본문"
              html={bodyHtml}
              zoom={zoomPct}
              className="min-h-[300px] w-full flex-1 border-0"
            />
          </div>
        ) : detail.bodyText ? (
          <pre data-testid="mail-body-text" className={`whitespace-pre-wrap break-words font-sans ${BODY_TEXT_CLASS}`} style={textZoomStyle}>{detail.bodyText}</pre>
        ) : (
          <div className="text-sm text-muted-foreground">본문이 없습니다</div>
        )}
      </div>
    </div>,
  )
}

// 목록 영역(스크롤 칸) — 빈 상태가 아닐 때 초점을 받는 대체 자리(WP-3019 초점 대체·가드가 함께 쓴다).
const MAIL_LIST_SCROLL_SELECTOR = '[data-testid="mail-list-scroll"]'
// 목록이 빈 상태로 바뀔 때 초점을 받는 안내(일괄 작업으로 보이는 메일을 모두 옮긴 직후).
const MAIL_EMPTY_STATE_SELECTOR = '[data-testid="mail-box-empty"],[data-testid="mail-flagged-empty"],[data-testid="mail-needsreply-empty"],[data-testid="mail-view-empty"],[data-testid="mail-category-empty"],[data-testid="mail-list-empty"]'
// 목록도 빈 상태도 없을 때(첫 조회 실패·끊김) 초점을 받는 다시 시도 단추(WP-3473).
const MAIL_LIST_RETRY_SELECTOR = '[data-testid="mail-list-error"] [data-load-error-retry]'
/**
 * 목록 영역 → 빈 상태 안내 → 목록 안내의 다시 시도 순으로 초점을 준다(WP-3019 에서 clearSelectionKeepFocus 본문을 뽑음).
 * 호출 시점(프레임 뒤)의 DOM 에서 찾는다 — 보이는 메일을 모두 옮기면 목록 영역이 사라지고 빈 상태로 바뀌어, 캡처해 둔 요소는 떨어져 나간다.
 * 목록 영역은 ref 대신 data-testid 로 찾는다(ref 를 읽는 함수는 렌더 중 호출 경로에서 React Compiler 린트에 걸린다).
 */
function focusListOrEmpty() {
  const list = document.querySelector<HTMLElement>(MAIL_LIST_SCROLL_SELECTOR)
  if (list?.isConnected) {
    list.focus()
    return
  }
  // 목록 영역이 없으면 지금 그려진 빈 상태 안내로 초점을 옮긴다(스크린리더가 안내를 읽는다).
  const empty = document.querySelector<HTMLElement>(MAIL_EMPTY_STATE_SELECTOR)
  if (!empty) {
    // 안내 상자가 아니라 단추로 — 목록을 받아 안내가 사라지면 LoadErrorState 가 초점을 목록으로 이어 옮긴다.
    document.querySelector<HTMLElement>(MAIL_LIST_RETRY_SELECTOR)?.focus()
    return
  }
  if (!empty.hasAttribute('tabindex')) empty.tabIndex = -1
  empty.focus()
}

/**
 * 메일 라우트 — ?folder=drafts 면 임시보관함(WP-577, 앱 서버 임시저장 — 메시지 목록 API 를 쓰지 않는다)을, ?folder=scheduled 면 예약됨(WP-1787)을, 그 밖에는 메일함을 그린다.
 * 화면을 나눠 임시보관함에서는 메일함의 목록·동기화·읽음 훅이 돌지 않게 한다. 계정이 없으면 메일함이 첫 계정으로 보낸다.
 */
export function MailInboxPage() {
  const { accountId } = useParams()
  const [params] = useSearchParams()
  const accountsQuery = useMailAccounts()
  const { data: accounts, isLoading: accountsLoading } = accountsQuery
  // WP-1761: 실패 뒤 재조회 중 TanStack Query 는 data 없는 쿼리를 pending 으로 되돌린다. failedWithoutData(data 없는 실패)면
  // 로딩 자리표시를 쓰지 않는다 — 사이드바 다시 시도 중 이미 그려진 MailInbox 를 「불러오는 중…」으로 갈아 끼우면 안 된다.
  // 이미 받은 목록이 있으면(백그라운드 재조회 실패) 화면을 덮지 않으므로 이 판정은 거짓이다. 실패 분기는 로딩 분기보다 먼저 둔다.
  const accountsFailed = failedWithoutData(accountsQuery)
  // WP-3473 끊겨 멈췄다 다시 받는 동안도 실패와 같게 본다 — 그려진 MailInbox(끊김 안내·초점)를 「불러오는 중…」으로 갈아 끼우지 않는다.
  const accountsInterrupted = useInterruptedWithoutData(accountsQuery, 'mail-accounts')
  // WP-3417 임시보관함·예약됨·할 일 제안은 다른 화면이라 돌아오면 목록 화면(MailInbox)이 새로 뜬다. 새로 뜬 ResultStatus 는 첫 결과를
  // 읽지 않으므로, 그 화면들을 거쳤는지 기억해 돌아온 목록은 첫 결과부터 읽게 한다(렌더 중 상태 맞추기, 이른 return 앞).
  const folderQuery = params.get('folder')
  const otherScreen = !accountId ? null : folderQuery === 'drafts' ? (
    <MailDraftsPage accountId={Number(accountId)} />
  ) : folderQuery === 'scheduled' ? (
    <MailScheduledPage accountId={Number(accountId)} />
  ) : folderQuery === 'todos' ? (
    <MailTodoPage />
  ) : null
  const [visitedOtherScreen, setVisitedOtherScreen] = useState(otherScreen != null)
  if (otherScreen && !visitedOtherScreen) setVisitedOtherScreen(true)
  // 주소의 계정이 내 계정 목록에 없으면(없는 번호·남의 계정·/mail/abc) 메일함을 열지 않는다 — 열면 빈 목록의
  // 「새로고침 단추를 눌러보세요」나 소용없는 「다시 시도」만 보인다(WP-926). 계정 목록을 못 불러온 경우는 판단하지 않고 그대로 둔다.
  if (accountId) {
    if (accountsLoading && !accountsFailed && !accountsInterrupted) return <div className="p-6 text-sm text-muted-foreground">불러오는 중…</div>
    if (accounts && !accounts.some((a) => String(a.id) === accountId)) {
      // 연결된 계정이 하나도 없으면 /mail 의 「연결된 메일 계정이 없습니다」 안내로 보낸다.
      if (accounts.length === 0) return <Navigate to="/mail" replace />
      return <MailAccountNotFound />
    }
  }
  if (otherScreen) return otherScreen
  // 메일을 바로 연 채(알림) 목록이 새로 뜨면 건수 낭독이 메일 열기와 겹친다 — 그때는 첫 결과를 읽지 않는다.
  // ResultStatus 는 이 값을 마운트 때 한 번만 읽으므로, 뒤에 메일을 닫아도 달라지지 않는다.
  return <MailInbox announceFirst={visitedOtherScreen && !params.get('messageId')} />
}

/** 주소의 메일 계정이 내 계정이 아닐 때의 안내 — 다른 없는 리소스 화면(이슈·프로젝트)과 같은 모양(WP-926). */
function MailAccountNotFound() {
  const navigate = useNavigate()
  useDocumentTitle(['메일 계정을 찾을 수 없음', '메일'])
  return (
    <Page>
      <Page.Header title="메일" mobileHideSheetTrigger />
      <ResourceErrorState
        icon={MailX}
        title="메일 계정을 찾을 수 없습니다"
        description="연결이 해제되었거나 내 메일 계정이 아닙니다."
        actionLabel="메일함으로 돌아가기"
        onAction={() => navigate('/mail')}
      />
    </Page>
  )
}

/** WP-1878 리뷰 후속 — 이전 메일 기다림(running)의 느린 재시도 첫 간격·상한(ms). */
const OLDER_RETRY_BASE_MS = 30_000
const OLDER_RETRY_MAX_MS = 5 * 60_000

/**
 * 목록 결과 안내 문구(WP-2769) — 0건은 검색어가 있으면 「검색 결과가 없습니다.」, 없으면 빈 메일함이라 「메일이 없습니다.」.
 * 안 읽은 메일만 보기의 0건은 빈 메일함으로 들리지 않게 「읽지 않은 메일이 없습니다.」.
 * 다음 페이지·더 오래된 메일이 더 있으면 지금 건수가 전부가 아니므로 「N건 이상」으로 말한다.
 */
function mailListResultText(count: number | undefined, searching: boolean, unreadOnly: boolean, hasMore: boolean | undefined): string {
  if (count == null) return ''
  if (count === 0) return searching ? '검색 결과가 없습니다.' : unreadOnly ? '읽지 않은 메일이 없습니다.' : '메일이 없습니다.'
  return hasMore ? `메일 ${count}건 이상` : `메일 ${count}건`
}

/**
 * WP-3417 목록의 거르기(안 읽은 메일만)·검색어를 바꾸는 이동의 옵션. 메일이 열려 있으면
 * - 열림 마크를 이어 주고(잃으면 링크로 연 메일로 보여 보기가 받은편지함 전체로 바뀐다) 제자리 닫기 표식을 단다(닫을 때 방금 바꾼
 *   거르기까지 되돌아가지 않게).
 * - 새 칸을 쌓지 않고 바꿔 쓴다 — 쌓으면 닫은 뒤 브라우저 뒤로 가기가 닫은(지운) 메일을 다시 연다.
 */
function listFilterNavigation(params: URLSearchParams, state: unknown) {
  return params.has('messageId') ? { replace: true, state: withCloseInPlace(state, 'messageId') } : { state }
}

/**
 * WP-3417 사용자가 메일 보기를 옮긴 횟수 — 목록 결과 안내의 조건 키에 넣어, 옮긴 때만 새 건수를 읽게 한다.
 * urlViewKey 는 분류가 켜졌다고 보고 주소만으로 해석한 key, viewKey 는 실제 화면의 key 다. **둘 다** 달라졌을 때만 센다.
 * - viewKey 만 바뀜: 주소는 그대로인데 분류 사용 여부가 뒤늦게 정해졌다(업무→받은편지함). 사용자가 옮긴 것이 아니라 읽지 않는다.
 * - urlViewKey 만 바뀜: 분류가 꺼진 계정은 주소가 바뀌어도(알림으로 연 메일 닫기) 같은 목록이다. 읽지 않는다.
 * 링크·알림으로 메일을 열고 닫으며 바뀐 보기(업무 ↔ 받은편지함 전체)도 세지 않는다. 열린 칸 바로 앞이 연 곳, 바로 뒤가 연 채로
 * 옮겨 간 곳이므로 방문 기록에서 움직인 방향으로 가른다 — 앞으로(또는 제자리) 가며 열리면 열기, 뒤로(또는 제자리) 가며 닫히면 닫기다.
 * 연 채로 다른 메일함에 간 이동과 거기서 뒤로 가기로 돌아온 이동은 반대 방향이라 센다.
 * 렌더 중 상태 맞추기(이 파일의 kept·nextPage 와 같은 패턴).
 */
function useMailViewMoves(urlViewKey: string, viewKey: string, linkOpened: boolean, locationKey: string): number {
  const [last, setLast] = useState(() => ({ urlViewKey, viewKey, linkOpened, locationKey, idx: currentHistoryIdx() ?? 0, moves: 0 }))
  if (
    last.urlViewKey !== urlViewKey || last.viewKey !== viewKey || last.linkOpened !== linkOpened || last.locationKey !== locationKey
  ) {
    // 위치 번호는 그려진 위치가 바뀐 렌더에서만 읽는다 — 다음 이동이 화면에 닿기 전에 미리 읽으면 방향을 잃는다.
    const idx = last.locationKey === locationKey ? last.idx : (currentHistoryIdx() ?? 0)
    const openedOrClosed = linkOpened ? !last.linkOpened && idx >= last.idx : last.linkOpened && idx <= last.idx
    const moved = last.urlViewKey !== urlViewKey && last.viewKey !== viewKey && !openedOrClosed
    setLast({ urlViewKey, viewKey, linkOpened, locationKey, idx, moves: moved ? last.moves + 1 : last.moves })
  }
  return last.moves
}

/**
 * WP-2982 고른 행 id 를 처리할 메일 id 로 푼다 — 대화로 묶기일 때만 묶음 행을 대화 메일 전부로. 한 통씩이면 그대로(요청·순서가 지금과 같다).
 * 끌어 놓기 메모 안에서도 쓰도록 렌더 밖 함수로 둔다.
 */
function expandForAction(rowIds: number[], grouping: boolean, rows: EmailMessageSummary[] | undefined): { ids: number[]; truncated: boolean } {
  return grouping ? expandRowIds(rowIds, rows ?? []) : { ids: rowIds, truncated: false }
}

/**
 * 일괄·대화 작업의 100통 상한 확인 — 처리할 메일 id 로 판정해 넘으면 오류 토스트를 띄우고 null(부른 쪽은 요청·낙관 갱신 없이 그친다).
 * 넘지 않으면 받은 값을 그대로 돌려준다.
 */
function withinBulkLimit<T extends { ids: number[] }>(r: T): T | null {
  if (!bulkOverLimit(r.ids.length)) return r
  toast.error(MAIL_BULK_LIMIT_MESSAGE)
  return null
}

/** WP-2982 서버가 대화 메일 id 를 상한까지만 줬으면 실행 뒤 알린다. */
function notifyPartial(truncated: boolean) {
  if (truncated) toast('일부만 처리됩니다')
}

/** WP-3018 「열기」 토스트 표시 시간 — 읽고 누를 시간(기본 약 4초면 초안을 놓친다, useAiMemories 의 10초 선례). */
const DRAFT_READY_TOAST_MS = 10_000

/**
 * WP-3018: 지금 화면에 바로 보일 수 없는 때 온 AI 초안을 「「<제목>」 메일의 AI <종류> 초안이 준비됐습니다 · 열기」 토스트로 알린다.
 * 답장·이슈 초안이 같은 문구·표시 시간을 쓰게 한곳에 둔다. 제목은 목록·상세와 같은 표시 제목(기밀 머리말 정리·빈 제목 대체)이다.
 */
function notifyDraftReady(
  m: { subject?: string | null; confidential?: boolean | null },
  kind: '답장' | '이슈',
  onOpen: () => void,
  id?: string,
) {
  // id — 정해진 토스트 id(같은 id 면 바뀌어 하나만 남고, 그 id 로 닫을 수 있다).
  toast(`「${mailDisplaySubject(m)}」 메일의 AI ${kind} 초안이 준비됐습니다`, {
    id,
    duration: DRAFT_READY_TOAST_MS,
    action: { label: '열기', onClick: onOpen },
  })
}

/**
 * WP-3018 리뷰 후속: 메일별 AI 이슈 초안 토스트 id — 「준비됐습니다」(ready)와 「창을 닫은 뒤 다시」(guide) 안내. 새 요청·이슈 생성·화면 떠남 때 둘 다 닫는다.
 * 안내는 id 가 달라야 한다 — 토스트는 「열기」를 누른 뒤 그 id 를 닫으므로 같은 id 로 띄운 안내가 곧바로 사라진다.
 */
const issueDraftToastId = (messageId: number, kind: 'ready' | 'guide' = 'ready') => `mail-issue-draft:${kind}:${messageId}`
function dismissIssueDraftToasts(messageId: number) {
  toast.dismiss(issueDraftToastId(messageId))
  toast.dismiss(issueDraftToastId(messageId, 'guide'))
}

/** WP-3018: 메일 id 별 이슈 초안에 한 메일 것을 넣는다(withoutDraft 의 짝). */
function withDraft(m: ReadonlyMap<number, MailIssueDraft>, id: number, draft: MailIssueDraft): ReadonlyMap<number, MailIssueDraft> {
  return new Map(m).set(id, draft)
}

/** WP-3018: 메일 id 별 이슈 초안에서 한 메일 것만 뺀다 — 없으면 같은 Map 을 돌려줘 다시 그리지 않는다. */
function withoutDraft(m: ReadonlyMap<number, MailIssueDraft>, id: number): ReadonlyMap<number, MailIssueDraft> {
  if (!m.has(id)) return m
  const next = new Map(m)
  next.delete(id)
  return next
}

/**
 * WP-3417 서버 메일함 빈 상태(EmptyState role="status")가 지금 조건에서 이미 읽혔는지. 그 노드는 글이 바뀔 때만 읽히므로,
 * 조건 키가 같은 동안 보이는 글(shown, 빈 상태가 없으면 null)이 바뀌었는지를 기억한다. 거르기를 바꿔 키만 달라지면 읽히지 않은 것이다.
 * 빈 상태가 새로 나타난 것(null → 글)도 글이 바뀐 것이 아니라 세지 않는다 — 결과 안내가 읽는다. 렌더 중 상태 맞추기(kept·nextPage 와 같은 패턴).
 */
function useFolderEmptyRead(conditionKey: string, shown: string | null): boolean {
  const [last, setLast] = useState({ conditionKey, shown, read: false })
  if (last.conditionKey === conditionKey && last.shown === shown) return last.read
  const changed = last.shown != null && last.shown !== shown
  const read = shown != null && (changed || (last.conditionKey === conditionKey && last.read))
  setLast({ conditionKey, shown, read })
  return read
}

/**
 * 받은편지함/보낸편지함 — 좌측 메시지 목록(검색·동기화) + 우측 본문(마스터-디테일).
 * 계정은 /mail/:accountId 로 선택하며, accountId 가 없으면 첫 계정으로 리다이렉트한다.
 * 폴더 토글: ?folder=sent → SENT, 기본 INBOX.
 */
function MailInbox({ announceFirst }: { announceFirst: boolean }) {
  const { accountId } = useParams()
  const isMobile = useIsMobile()
  const [params, setParams] = useSearchParams()
  const search = params.get('q') ?? ''
  // 검색 입력 draft — 타이핑은 즉시 반영하되 URL(및 그 값을 쓰는 useMailMessages 쿼리)은
  // 300ms debounce 후에만 갱신해 키 입력마다 목록 API 가 재요청되지 않게 한다(#814).
  // 내가 쓴 q 가 되돌아올 때 더 친 글자를 덮지 않는 것까지 연락처·이슈 필터와 같은 공용 훅이 맡는다(WP-1003).
  const { draft: searchDraft, setDraft: setSearchDraft } = useSearchDraft(search, (value) => {
    // debounce 뒤에 쓰므로 렌더 때의 값이 아니라 지금 항목의 주소·state 를 함께 읽는다 — 한쪽만 읽으면 메일이 막 닫혔을 때 어긋난다.
    const sp = liveSearchParams()
    if (value) sp.set('q', value)
    else sp.delete('q')
    setParams(sp, { ...listFilterNavigation(sp, currentHistoryState()), replace: true })
  })
  // 열린 메일 = URL ?messageId(상태의 단일 원천, WP-206). 행 클릭은 push 라 시스템 뒤로가기가 상세만 닫는다.
  // 홈 위젯 딥링크(#447)·푸시 알림도 같은 키 — 마운트 1회 읽기가 아니라 URL 실시간 파생이라 forward 재열림도 자연스럽다.
  // MAIL_DETAIL_PARAM: 다른 메일로 바꿀 때 앞 메일의 첨부 뷰어 키(?preview, WP-280)도 함께 지운다.
  const mailParam = useHistoryParam('messageId', MAIL_DETAIL_PARAM)
  const selectedId = parseId(mailParam.value)
  // 모바일: 본문(상세)이 열려 있으면 하단 탭바를 숨긴다(WP-125).
  useHideTabBar(selectedId != null)

  // 폴더 파라미터: ?folder=sent → SENT, 기본 INBOX.
  const folderParam = (params.get('folder') === 'sent' ? 'SENT' : 'INBOX') as MailFolder

  // 계정·폴더 전환은 사이드바 navigate 가 search 를 새로 쓰며 messageId 를 함께 지운다 — 별도 리셋 이펙트 불요(WP-206).

  // WP-1761: 계정 목록 조회 실패를 첫 화면에서 「계정 없음」 빈 상태와 구분한다. 쿼리 결과를 통째로 둔다 —
  // LoadErrorState 가 다시 시도·잠금을 여기서 꺼낸다(판정 설명은 위 MailInboxPage 의 같은 훅 주석 참고).
  const qc = useQueryClient()
  const accountsQuery = useMailAccounts()
  const { data: accounts, isLoading: accountsLoading } = accountsQuery
  // WP-1761: 한 번만 계산해 아래 첫 화면 분기에 쓴다.
  const accountsFailed = failedWithoutData(accountsQuery)
  // WP-3473 받은 적 없는 계정 목록이 끊겨 멈춤 — 「계정 없음」이 아니다. interrupted 는 다시 연결돼 받는 동안에도 참, paused 는 실제 멈춤.
  const accountsInterrupted = useInterruptedWithoutData(accountsQuery, 'mail-accounts')
  const accountsPaused = pausedWithoutData(accountsQuery)
  const accountIdNum = accountId ? Number(accountId) : undefined

  // WP-186: URL → 보기 해석(사이드바와 같은 규칙). 계수 로딩·실패 중에는 계정 목록의 분류 상태로 본다(WP-1674, 사이드바와 동일).
  const { data: unreadCounts } = useUnreadCounts(accountIdNum)
  const classificationActive = mailClassificationActive(unreadCounts, accounts?.find((a) => a.id === accountIdNum))
  // 앱 안에서 연 메일(열림 마크)은 딥링크로 보지 않는다 — 사이드바도 같은 판정(WP-218).
  const location = useLocation()
  // WP-961 서버 메일함(보관·내 메일함) — ?box 보기의 제목·경로·안 읽은 수·가져온 시각.
  const foldersQuery = useMailFolders(accountIdNum)
  // 다시 시도 중에도 서버 사유·설정 단추를 잇는다(WP-2578) — 계정·메일함 목록 안내용.
  const accountsErrorProps = useMailLoadErrorProps(accountsQuery, 'mail-accounts')
  const foldersErrorProps = useMailLoadErrorProps(foldersQuery, accountIdNum)
  const { data: folders } = foldersQuery
  const inAppSelection = hasOpenMark(location.state, 'messageId')
  const viewOptions = { inAppSelection, folders }
  const view = resolveMailView(params, classificationActive, viewOptions)
  // WP-3417 결과 안내용 — 주소가 뜻하는 보기(분류 켜짐 기준)와 화면 보기가 함께 바뀐 횟수.
  const viewMoves = useMailViewMoves(
    resolveMailView(params, true, viewOptions).key,
    view.key,
    isLinkOpenedMail(params, inAppSelection),
    location.key,
  )
  const crumbItems = mailBreadcrumbItems(view, Number(accountId), params, search !== '')
  const folderView = view.kind === 'folder'
  // WP-1742 별표 모아 보기 — 모든 메일함(휴지통 제외)의 별표 메일. 행마다 원래 메일함이 달라 메일함 의존 판정은 행 단위로 한다.
  const flaggedView = view.kind === 'flagged'
  const currentFolder = folderView ? folders?.find((f) => f.id === view.folderId) : undefined
  // WP-1682 휴지통 「완전히 삭제」 단추 상태(미지원 서버면 꺼짐). 메일함 목록 값에서 만든 객체가 행·상세 작업 묶음에 실리므로
  // useMemo 로 둔다 — 그냥 부르면 React Compiler 가 메일함 목록(아래 useMemo 의 의존값)이 바뀔 수 있다고 보고 최적화를 건너뛴다.
  const permanentDeleteButton = useMemo(() => permanentDeleteState(currentFolder), [currentFolder])
  // 탭 제목 — 「{폴더} · 메일」(WP-814). 계정이 없으면(연결 안내 화면) 폴더가 없으니 「메일」만.
  useDocumentTitle([(accounts?.length ?? 0) > 0 && view.title, '메일'])

  // WP-2982 「목록 보기」가 「대화로 묶기」면 대화 묶음으로 받는다 — 별표 모아 보기·휴지통·검색은 한 통씩.
  // 서버 메일함 보기에서 메일함 목록을 아직 못 받았으면(휴지통인지 모름) 묶지 않는다 — 휴지통이 한 번이라도 묶어 요청되지 않게.
  const listView = useMailListView()
  const trashView = folderView && (currentFolder == null || currentFolder.role === 'TRASH')
  const groupOpts = { flaggedView, trashView, search }
  // 이 보기가 묶일 수 있는가 — 별표 모아 보기·휴지통·검색은 설정과 무관하게 한 통씩이다.
  const mayGroup = shouldGroup('CONVERSATION', groupOpts)
  const grouping = mayGroup && listView === 'CONVERSATION'
  const listViewParam = grouping ? ('conversation' as const) : undefined
  // 설정을 받는 중이고 이 보기가 묶일 수 있으면 목록 요청을 미룬다 — 「한 통씩」으로 먼저 받았다가 다시 받지 않게(요청 2번·화면 튐).
  // 미루는 동안은 목록 로딩으로 보인다(아래 listLoading).
  const waitingListView = mayGroup && listView === undefined
  // WP-1908: 목록 오류 안내(LoadErrorState)가 쿼리 결과를 통째로 받아 다시 시도·잠금을 처리한다.
  const messagesQuery = useMailMessages(
    accountIdNum, folderParam, search, view.unreadOnly, view.apiCategory, view.kind === 'needsReply',
    { folderId: view.folderId, flagged: flaggedView, view: listViewParam, enabled: !waitingListView },
  )
  // 동기화 완료를 기다릴 목록은 현재 화면의 전체 쿼리 키로 좁힌다 — 같은 계정의 다른 검색·폴더까지 기다리지 않는다.
  // WP-2982: 목록 훅과 같은 키여야 하므로 묶음 보기(view)도 넣는다.
  const mailListQueryKey = useMemo(
    () => mailMessageKeys.list(accountIdNum ?? 0, folderParam, search, view.unreadOnly, view.apiCategory, view.kind === 'needsReply', view.folderId, flaggedView, listViewParam),
    [accountIdNum, folderParam, search, view.unreadOnly, view.apiCategory, view.kind, view.folderId, flaggedView, listViewParam],
  )
  // 목록 안내용 — 목록 키가 바뀌면 이전 보기의 오류를 잇지 않는다(WP-2578).
  const listErrorProps = useMailLoadErrorProps(messagesQuery, mailListQueryKey)
  const {
    data: fetchedMessages, isLoading, isPending: listPending,
    fetchNextPage, hasNextPage, isFetchingNextPage, isFetchNextPageError, isFetching: listFetching, isPaused: listPaused,
    dataUpdatedAt: listUpdatedAt,
  } = messagesQuery
  // 꺼 둔 쿼리는 isLoading 이 false 라 설정을 기다리는 동안 빈 목록 안내가 비칠 수 있다 — 기다림도 목록 로딩으로 본다.
  const listLoading = isLoading || waitingListView
  // 같은 메일함의 다른 보기에서 목록을 받은 적 있으면 필터 쿼리도 폴더 첫 로딩으로 취급하지 않는다.
  const folderListAlreadyLoaded = fetchedMessages !== undefined || (folderView && qc.getQueryCache()
    .findAll({ queryKey: ['mail-messages', accountIdNum ?? 0] })
    .some((query) => query.queryKey[7] === view.folderId && query.state.data !== undefined))
  // WP-186: 안 읽은 메일만 보기에서 연 메일은 보기·토글을 바꾸기 전까지 유지 — 보기 key 가 바뀌면 초기화.
  // 키에 계정·검색어를 포함한다 — 같은 페이지 인스턴스가 계정/검색만 바뀌어도 유지 집합이 새어 나가지 않게.
  const keepKey = `${accountId ?? ''}|${search}|${view.key}`
  // 리뷰 반려: 목록 키가 바뀌면 앞 보기에 남은 다음 페이지 실패 기록을 이월하지 않는다 — 이월하면 새 보기의 재조회가
  // 끝나기 전까지 그 보기의 오류 배너가 가려진다(kept 와 같은 키 동기화 패턴으로 렌더 중에 바로 되돌린다).
  // WP-1911(리뷰 반려 2차): 다음 페이지만 실패한 뒤 배경 재조회(60초 폴링·창 포커스)가 돌면 TanStack 이 재조회를 시작하며
  // fetchMeta 를 비워 isFetchNextPageError 가 풀리는 동안 목록 배너가 되살아난다 — 배경 재조회 중은 확정된 실패가 아니고,
  // 그동안 푸터 오류도 꺼진다. 직전 실패가 다음 페이지 실패였으면 배너를 끈다. 재조회가 끝나 (다음 페이지 실패가 아닌) 오류로
  // 남으면 다시 켠다 — 재조회 성공 땐 오류가 없어지고, 전체 재조회 실패 시 배너가 서는 전체 장애 신호는 그대로다(리뷰 반려).
  const [nextPage, setNextPage] = useState({ key: keepKey, failed: isFetchNextPageError })
  if (nextPage.key !== keepKey) setNextPage({ key: keepKey, failed: false })
  else if (!nextPage.failed && isFetchNextPageError) setNextPage({ key: keepKey, failed: true })
  else if (nextPage.failed && !listFetching && !isFetchNextPageError) setNextPage({ key: keepKey, failed: false })
  const nextPageFailed = nextPage.key === keepKey && nextPage.failed
  const listFailed = showsLoadError(messagesQuery) && !isFetchNextPageError && !nextPageFailed
  // WP-3473 받은 적 없는 목록이 끊겨 멈춤 — 빈 화면(「없음」) 대신 끊김을 알린다. listInterrupted 는 다시 연결돼 받는 동안에도 참이라
  // 안내·단추·초점이 남는다. 기억의 키는 계정·검색어·주소의 보기뿐이다 — 다시 연결되면 목록보다 설정·분류 사용 여부가 먼저 와
  // 목록 키(mailListQueryKey, 묶음 보기)나 keepKey(분류를 끈 계정은 업무 → 받은편지함)가 바뀔 수 있어, 분류를 켠 것으로 보고 정한 보기를 쓴다.
  const addressViewKey = resolveMailView(params, true, { inAppSelection: hasOpenMark(location.state, 'messageId') }).key
  const listInterrupted = useInterruptedWithoutData(messagesQuery, `${accountId ?? ''}|${search}|${addressViewKey}`)
  const listFirstPaused = pausedWithoutData(messagesQuery)
  const listRetryPaused = pausedAfterFailure(messagesQuery)
  // 받아 둔 목록의 재조회 실패 배너에서 다시 시도가 끊겨 멈춤(WP-3517) — 배너가 끊김을 말한다. 다시 연결돼 받는 동안에도 참이다.
  const listBannerInterrupted = useInterruptedAfterFailure(messagesQuery, `${accountId ?? ''}|${search}|${addressViewKey}`)
  // 받은 적 없이 실패했거나 끊겼다 — 본문 자리에 로딩·빈 화면 대신 안내를 그린다.
  const listUnavailable = failedWithoutData(messagesQuery) || listInterrupted
  // 연 행의 스냅샷(읽음 처리본)을 읽음 처리 시점에 보관 — 서버가 읽음으로 빼도 mergeKeptRows 가 그대로 되살린다(applyToggle).
  const [kept, setKept] = useState<{ key: string; rows: ReadonlyMap<number, EmailMessageSummary> }>({ key: keepKey, rows: new Map() })
  // 키가 바뀌면 렌더 중에 실제로 비운다(숨기기만 하면 같은 키로 돌아올 때 되살아난다).
  if (kept.key !== keepKey) setKept({ key: keepKey, rows: new Map() })
  const keptRows = kept.key === keepKey ? kept.rows : undefined
  // WP-230: 고르는 순간의 목록 행을 잡아 두고 열려 있는 동안 목록에 끼운다 — 읽음 판정(상세 조회 완료 후) 전에 재조회가 행을 빼도
  // 남게. 판정 때 유지 집합으로 옮기고, 판정 전에 떠나면 자연히 빠진다. 선택이 바뀔 때만 잡는다(보기만 바뀌면 낡은 캐시 행을 잡지 않게).
  const [selection, setSelection] = useState<{ id: number | null; key: string; row?: EmailMessageSummary }>({ id: selectedId, key: keepKey })
  if (selection.id !== selectedId) {
    const row = view.unreadOnly && selectedId != null ? fetchedMessages?.find((r) => r.id === selectedId) : undefined
    setSelection({ id: selectedId, key: keepKey, row })
  } else if (selection.key !== keepKey) {
    // 메일을 연 채 보기만 바뀌면 스냅샷을 버린다 — 숨기기만 하면 같은 보기로 돌아올 때 읽은 행이 되살아난다(kept 와 같다, WP-3417).
    setSelection({ id: selectedId, key: keepKey })
  }
  const openRow = selection.id === selectedId && selection.key === keepKey ? selection.row : undefined
  // WP-962 보관·옮기기·삭제 대기 중인 메일은 숨긴다 — 유지 스냅샷·열린 행이 되살리지 않게 합친 뒤에 거른다.
  // (WP-1742 별표 보기의 보관·옮기기는 숨김 집합에 넣지 않는다 — startMove.)
  const movingIds = useMailMoveHidden()
  // WP-3560 완전히 지운 메일도 목록을 다시 받기 전에 숨긴다 — 남아 있으면 이어받은 초점이 재조회 때 행과 함께 사라진다.
  // 캐시에서 빼지 않는 까닭: 꽉 찬 페이지가 줄면 다음 페이지가 없는 것으로 판정된다(nextMailCursor).
  const [erasedIds, setErasedIds] = useState<ReadonlySet<number>>(() => new Set())
  // WP-1742 별표 보기의 보관·옮기기 대기 중(숨기지 않는) 행의 목적지 메일함 값 — 읽을 때 얹는다(아래 messages·rowMove).
  // 서버 목록·유지 스냅샷·열린 행 스냅샷을 각각 고치지 않고 합친 행에 덮어써 세 곳 모두에 닿게 하고, 실행 취소·실패면 대기열이 값을 떼어
  // 원래 메일함으로 돌아간다. 캐시를 고치면 대기 중 재조회가 옛 메일함 값으로 덮는다(lib/mailMoveQueue).
  const movePatches = useMailMovePatches()
  // WP-1742 별표 보기에서는 별을 끈 행(낙관 갱신으로 flagged=false)을 곧바로 뺀다 — 서버가 다시 준 목록을 기다리지 않는다.
  const messages = useMemo(() => {
    const merged = mergeKeptRows(fetchedMessages, withOpenRow(keptRows, openRow))
    const patched = movePatches.size === 0 ? merged : merged?.map((m) => withMovePatch(m, movePatches))
    if (movingIds.size === 0 && erasedIds.size === 0 && !flaggedView) return patched
    return patched?.filter((m) => !movingIds.has(m.id) && !erasedIds.has(m.id) && (!flaggedView || m.flagged))
  }, [fetchedMessages, keptRows, openRow, movingIds, erasedIds, flaggedView, movePatches])
  // 유지 집합의 한 행을 넣거나 바꾼다(키가 바뀐 뒤 늦게 와도 새 보기에 새지 않게 현재 키로 쓴다).
  // WP-2982 같은 대화의 옛 사본은 뺀다(withKeptRow) — 대화마다 지금 사본 하나만 남아 서버가 대화를 빼도 한 줄로 되살아난다.
  const putKept = (id: number, row: EmailMessageSummary) =>
    setKept((k) => ({ key: keepKey, rows: withKeptRow(k.key === keepKey ? k.rows : new Map(), id, row) }))
  // WP-2982 대화 단위 읽음 전환(묶음 행 ✉·일괄 읽음)의 유지 스냅샷 — 대화 메일 전부를 바꾸므로 대화 기준 안 읽음(conversation.unread)도 함께 맞춘다.
  // 유지 스냅샷은 서버가 목록에서 뺀 행을 되살리는 용도이고 서버 행이 있으면 서버 행이 이기므로, seen 만 바꾸면 되살린 묶음 행이 읽었는데도 굵게·막대로 남는다.
  // 한 통 읽음 전환(applyToggle)은 이것을 쓰지 않는다 — 한 통만 읽어서는 대화에 안 읽은 메일이 남았는지 모른다(끝난 뒤 대화를 받아 다시 센다).
  const keptCopy = (row: EmailMessageSummary, seen: boolean): EmailMessageSummary => ({
    ...row,
    seen,
    conversation: row.conversation && { ...row.conversation, unread: !seen },
  })
  // 유지 집합에서 행들을 뺀다(옮기기·완전 삭제 — 목록에서 사라진 행이 스냅샷으로 되살아나지 않게). 다른 보기의 집합이면 그대로 둔다.
  const dropKept = (ids: readonly number[]) =>
    setKept((k) => (k.key !== keepKey ? k : { key: keepKey, rows: new Map([...k.rows].filter(([id]) => !ids.includes(id))) }))
  // 유지 스냅샷 → 서버 목록(최신) → 열린 행 스냅샷(서버가 이미 뺀 경우) 순으로 행을 찾는다.
  const findRow = (id: number) =>
    keptRows?.get(id) ?? fetchedMessages?.find((r) => r.id === id) ?? (openRow?.id === id ? openRow : undefined)
  // 열린 메일의 마지막 목록 행(WP-54 화면 컨텍스트 · WP-1742 옮기기 판정).
  // 회신필요 필터(?needsReply=true)에서는 메일을 열면 읽음 처리돼 다음 목록 refetch 에서 목록을 빠져나간다 —
  // 상세 패널은 열려 있는데 AI 컨텍스트만 사라지지 않도록, 마지막으로 본 목록 행을 기억해 두었다가 쓴다.
  // 별표 보기에서 별을 꺼 목록에서 빠진 열린 메일도 이 행으로 원래 메일함(folderId·folderRole)을 안다.
  // ref 를 렌더 중에 읽지 않도록 state 로 두고, 행이 바뀐 경우에만 렌더 중 갱신한다(React 의 "이전 값 보관" 패턴).
  const found = messages?.find((m) => m.id === selectedId) ?? null
  const [remembered, setRemembered] = useState<EmailMessageSummary | null>(null)
  if (found && found !== remembered) setRemembered(found)
  // WP-2982 펼친 대화에서 연 메일(목록 행이 아닐 수 있다) — 다른 메일이 열려 있다가 누르면 URL 이 바뀌기 전 렌더에서 위 found 가
  // remembered 를 앞 메일로 덮어써 요약을 잃는다(읽기 창 작업 범위·AI 컨텍스트가 비게 된다). 그래서 따로 두고 열린 id 와 맞을 때만 쓴다.
  const [openedChild, setOpenedChild] = useState<EmailMessageSummary | null>(null)
  // 펼친 대화에서 연 하위 메일과 그 대화 대표 행 id — 하위 메일은 목록 행이 아니라 닫을 때 받을 행을 대표 행으로 정한다. WP-3019
  const [childOrigin, setChildOrigin] = useState<{ childId: number; convId: number } | null>(null)
  const selectedSummary = found ?? (remembered?.id === selectedId ? remembered : null) ?? (openedChild?.id === selectedId ? openedChild : null)
  // WP-187 읽음/안읽음 전환 — 새 훅은 모두 아래 !accountId 조기 return 보다 앞에 둔다(훅 순서).
  const toggleRead = useToggleRead()
  // WP-2541 일괄 읽음 — 낙관 갱신·무효화·실패 토스트를 한 번만 하는 묶음 처리.
  const bulkRead = useBulkMarkRead()
  // WP-2982 읽은 대화 묶음의 「안 읽음으로 표시」 — 대화 메일 전부를 한 묶음으로 안 읽음 처리한다.
  const bulkUnread = useBulkMarkUnread()
  // WP-1741 별표 켜기/끄기 — 목록 행 별·읽기 창 단추·휴대폰 ⋯ 메뉴 공용.
  const toggleFlag = useToggleFlag()
  // 터치 셸에는 hover 가 없어 행 전환 버튼을 렌더하지 않는다.
  const touchShell = useIsTouchShell()
  /**
   * WP-2982 낙관적으로 바꾼 유지 스냅샷을 실패한 id 만 이전 값으로 되돌린다(이전 값이 없던 행은 뺀다) — 실패한 통만 되돌리는 applyToggle 과 같은 규칙.
   * 함수형 갱신이라 그 사이 보기가 바뀌었으면(키 불일치) 건드리지 않는다.
   */
  const restoreKept = (prev: ReadonlyMap<number, EmailMessageSummary | undefined>, failedIds: readonly number[]) => {
    if (!failedIds.some((id) => prev.has(id))) return
    setKept((k) => {
      if (k.key !== keepKey) return k
      const rows = new Map(k.rows)
      for (const id of failedIds) {
        if (!prev.has(id)) continue
        const before = prev.get(id)
        if (before) rows.set(id, before)
        else rows.delete(id)
      }
      return { key: keepKey, rows }
    })
  }
  /**
   * 목록 캐시의 묶음 행 안 읽음(conversation.unread)을 바로 바꾼다 — 읽음 훅은 메일의 seen 만 고치는데 묶음 행의 굵게·막대는
   * 대화 기준이라, 고치지 않으면 다음 목록 갱신(최대 60초)까지 안 읽음으로 남는다. 끝나면 목록을 다시 받아 서버 값으로 맞춘다.
   */
  const patchConversationUnread = (repIds: ReadonlySet<number>, unread: boolean) =>
    qc.setQueriesData<MailListCache>({ queryKey: ['mail-messages'], exact: false }, (old) =>
      mapMailListCache(old, (m) => (repIds.has(m.id) && m.conversation ? { ...m, conversation: { ...m.conversation, unread } } : m)),
    )
  /**
   * WP-2982 유지 스냅샷 속 묶음 대표의 대화 기준 안 읽음을 대화를 받아 다시 센다 — 한 통 읽음 전환 뒤에는 대화에 안 읽은 메일이 남았는지
   * 목록 행만으로는 모른다. 대화 조회 범위(휴지통·스팸 제외 모든 메일함)가 conversation.unread 와 같아 그대로 센다.
   * 펼친 대화면 읽음 훅의 대화 무효화가 시작한 재조회와 겹쳐 요청이 한 번만 나간다. 그 사이 사본이 빠졌거나 보기가 바뀌었으면 건드리지 않는다.
   */
  const recountKeptConversation = (id: number) => {
    void qc
      .fetchQuery(mailConversationQueryOptions(id))
      .then((thread) => {
        const unread = thread.some((c) => !c.seen)
        setKept((k) => {
          const row = k.key === keepKey ? k.rows.get(id) : undefined
          if (!row?.conversation || row.conversation.unread === unread) return k
          return { key: k.key, rows: new Map(k.rows).set(id, { ...row, conversation: { ...row.conversation, unread } }) }
        })
      }, () => {})
  }
  /**
   * WP-2982 한 통 읽음 전환의 유지 사본 — seen 만 바꾼다. 대화 기준 안 읽음은 안 읽음으로 바꿀 때만 확실하고(대화에 안 읽은 메일이 생긴다),
   * 읽음은 대화에 다른 안 읽은 메일이 남았을 수 있어 그대로 두고 끝난 뒤 다시 센다(recountKeptConversation).
   */
  const keptSeenCopy = (r: EmailMessageSummary, seen: boolean): EmailMessageSummary =>
    !seen && r.conversation ? { ...r, seen, conversation: { ...r.conversation, unread: true } } : { ...r, seen }
  /**
   * WP-2982 이 메일이 든 대화의 유지 사본 대표들 — 펼친 메일(다른 메일함 회신 포함)의 읽음이 바뀌면 그 대표 사본의 대화 기준 안 읽음도 바뀐다.
   * 「안 읽은 메일만」에서 서버가 다 읽은 대화를 빼면 사본이 화면 값이라 다시 세지 않으면 굵게·막대가 남는다. 이 메일함 메일(folderMessageIds)이나
   * 받아 둔 펼침 결과로 대화를 알아본다(펼친 메일은 펼침 결과에서 열므로 늘 있다). 유지 사본이 없으면(보통 보기) 바로 빈 목록.
   */
  const keptConversationOwners = (id: number): number[] => {
    if (!keptRows || keptRows.size === 0) return []
    return [...keptRows.values()]
      .filter(
        (r) =>
          r.id !== id &&
          isConversationRow(r) &&
          (r.conversation?.folderMessageIds.includes(id) ||
            qc.getQueryData(mailConversationQueryOptions(r.id).queryKey)?.some((c) => c.id === id)),
      )
      .map((r) => r.id)
  }
  /**
   * 한 통 읽음 전환 + "안 읽은 메일만" 유지 스냅샷 동기화(F19).
   * - 유지 중인 행이면 스냅샷 seen 도 바꾼다 — 서버 목록에 없는 행은 낙관 갱신이 닿지 않아 스냅샷이 화면 값이다.
   * - 안 읽은 메일만 보기에서 읽음 처리한 행은 열람과 같이 유지 집합에 넣는다(재조회로 즉시 사라지지 않게).
   * 실패하면 훅이 목록 캐시를 되돌리고, 여기서는 스냅샷만 이전 값으로 되돌린다.
   * WP-2982 대화 묶음 대표(목록의 묶음 행 메일)는 묶음 행의 굵게·막대가 대화 기준(conversation.unread)이라 한 통 seen 으로는 바뀌지 않는다.
   * - 안 읽음으로 바꾸면 대화에 안 읽은 메일이 생긴 것이 확실해 바로 안 읽음으로 고친다. 읽음은 다른 안 읽은 메일이 남았을 수 있어 짐작하지 않는다.
   * - 끝나면(성공·실패) 목록을 한 번 다시 받아 서버 값으로 맞추고, 유지 스냅샷에 든 대표면 대화를 받아 안 읽음을 다시 센다.
   * refreshList — 대표가 아니어도 목록을 다시 받는다(펼친 메일의 읽음 전환이 묶음 행 안 읽음을 바꾼다). 한 곳에서 한 번만 무효화해 요청이 겹치지 않게 한다.
   */
  const applyToggle = (id: number, seen: boolean, opts?: { refreshList?: boolean }) => {
    const prevKept = keptRows?.get(id)
    const row = findRow(id)
    const isRep = row != null && isConversationRow(row)
    // 유지 사본에 넣는가(이미 유지 중이거나 「안 읽은 메일만」에서 읽음) — 사본이 있을 때만 대화를 받아 다시 센다(보통 보기는 대화 조회 없음).
    const kept = row != null && (prevKept != null || (view.unreadOnly && seen))
    if (kept) putKept(id, keptSeenCopy(row, seen))
    if (isRep && !seen) patchConversationUnread(new Set([id]), true)
    const keptOwners = keptConversationOwners(id)
    toggleRead.mutate(
      { id, seen },
      {
        onSettled: () => {
          if (opts?.refreshList || isRep) void qc.invalidateQueries({ queryKey: ['mail-messages', accountIdNum] })
          if (isRep && seen && kept) recountKeptConversation(id)
          // 요청이 끝난 뒤 센다 — 읽음 훅의 대화 무효화가 시작한 재조회와 겹쳐 요청은 한 번이다.
          for (const repId of keptOwners) recountKeptConversation(repId)
        },
        onError: () => restoreKept(new Map([[id, prevKept]]), [id]),
      },
    )
  }
  // WP-214 첫 열람 읽음 처리 — 상세 조회는 읽음 처리하지 않으므로 안 읽은 메일을 열 때 한 번만 읽음 요청을 보낸다(판정 규칙은 훅 주석).
  // applyToggle 이라 "안 읽은 메일만" 보기에서도 연 행이 유지 집합에 들어가 재조회로 사라지지 않는다. 이미 읽음으로 보이던 행도
  // 그 보기에서 열었다면 읽음으로 맞춰 보기·토글을 바꾸기 전까지 유지한다(WP-186).
  const openedDetail = useMailMessageSeen(selectedId)
  useMarkReadOnOpen(
    selectedId,
    openedDetail.isFetching ? undefined : openedDetail.data,
    (id, seen) => {
      if (!seen) {
        // WP-2982 펼친 대화에서 연 메일(목록 행이 아닐 수 있다)은 묶음 행의 대화 기준 안 읽음을 바꾼다 — 끝나면 목록을 다시 받는다.
        applyToggle(id, true, { refreshList: openedChild?.id === id })
        return
      }
      const row = findRow(id)
      // 이미 읽은 메일 — 사본은 seen 만(대화 기준 안 읽음은 대화에 다른 안 읽은 메일이 있을 수 있어 두고, 묶음 대표면 대화를 받아 다시 센다).
      if (view.unreadOnly && row) {
        putKept(id, keptSeenCopy(row, true))
        if (isConversationRow(row)) recountKeptConversation(id)
      }
    },
  )
  const visibleOrder = useMemo(() => (messages ?? []).map((m) => m.id), [messages])
  // WP-3019 상세가 닫힌 뒤 초점을 받을 행(null 이면 목록 영역 → 빈 상태). 상세가 실제로 닫힌 렌더 뒤에 한 번 쓰고 비운다.
  // WP-3560 openId 는 예약 때 읽기 창에 열려 있어도 되는 메일 — 행 작업은 다른 메일을 연 채로도 초점을 옮긴다(상세 닫기 예약은 null).
  // leaving 이면 closedId 행이 목록에서 빠진 뒤에 옮긴다 — 별 끄기의 낙관 갱신은 다음 프레임보다 늦을 수 있다.
  const [closeFocus, setCloseFocus] = useState<{ rowId: number | null; closedId: number; key: string; openId: number | null; leaving?: boolean } | null>(null)
  // 직전 렌더의 열린 메일 — 닫혔다가(null) 다시 열리는 순간을 렌더 중에 알아챈다.
  const [prevSelectedId, setPrevSelectedId] = useState(selectedId)
  /**
   * 상세를 닫는 동작이 초점 받을 행을 예약한다(WP-3019) — 닫으면 눌렀던 단추가 사라져 초점이 body 로 떨어진다.
   * 받을 행은 닫기 전 목록 순서로 정한다(order). 실제 이동은 아래 effect 가 상세가 닫힌 렌더 뒤에 한다.
   */
  // 예약이 속한 보기 — view.key 는 상세를 닫을 때 분류 탭이 붙으며 바뀌므로 계정·검색·메일함에 보기 키(분류 탭은 하나로, 폴더·별표 등은 구분)를 더한다. WP-3019
  const closeFocusKey = `${accountId ?? ''}|${search}|${folderParam}|${closeFocusViewKey(view)}`
  // 받을 행 판정 — closeDetail 경로와 popstate(렌더 중 예약)가 함께 쓴다(WP-3019).
  // 펼친 대화의 하위 메일은 order 에 없어 이웃을 못 찾는다 — 그 대화 대표 행(order 에 있을 때)으로 이어 준다.
  const pickCloseFocusRow = (order: readonly number[], closedId: number, removed: boolean, bundleStays = false): number | null => {
    const viaConv = !order.includes(closedId) && childOrigin?.childId === closedId && order.includes(childOrigin.convId)
    // WP-3019 리뷰 후속: 대화 대표 한 통만 옮겨 다른 메일이 남으면 묶음 행은 새 대표 id 로 다시 나타난다 — 아직 모르는 id 라
    // 다음 행으로 건너뛰지 않고 목록 영역(null)으로 보낸다(묶음 행 자리를 지나쳐 엉뚱한 메일로 가지 않게).
    if (bundleStays) return null
    if (viaConv) return pickCloseFocusRowId(order, childOrigin.convId, false)
    return pickCloseFocusRowId(order, closedId, removed)
  }
  const focusAfterDetailClose = (order: readonly number[], closedId: number, removed: boolean, bundleStays = false) => {
    setCloseFocus({ rowId: pickCloseFocusRow(order, closedId, removed, bundleStays), closedId, key: closeFocusKey, openId: null })
  }
  /**
   * WP-3560 목록 행의 단추·메뉴로 한 작업이 초점 받을 행을 예약한다 — 읽기 창에 다른 메일이 열려 있어도(openId) 옮긴다.
   * fromRow 는 작업한 행, leaving 은 그 행이 빠지기를 기다릴지. 실제 이동은 아래 effect 가 하고, 그 사이 사용자가 옮긴 초점은 건드리지 않는다.
   */
  const focusAfterRowAction = (rowId: number | null, fromRow: number, leaving = false) => {
    setCloseFocus({ rowId, closedId: fromRow, key: closeFocusKey, openId: selectedId, leaving })
  }
  // 상세 닫기 공통 — 실제로 닫혔을 때만 받을 행을 예약한다(뒤로·Esc·명시적 닫기 모두).
  const closeDetail = (id: number | null, removed = false) => {
    if (id == null) return
    if (mailParam.close()) focusAfterDetailClose(visibleOrder, id, removed)
  }
  // 렌더마다 새로 만들어지는 closeDetail 을 Esc 이펙트도 들지 않게 ref 로 쥔다 — 매 렌더 이펙트 재장착 방지.
  const closeDetailRef = useLatest(closeDetail)
  // 낡은 예약은 버린다(렌더 중 상태 맞추기 — 이 파일의 kept·selState 와 같은 패턴): 닫혔다가 어떤 메일이든 다시 열렸을 때,
  // 닫은 메일과 다른 메일로 바로 바뀌었을 때, 계정·검색·메일함이 바뀌었을 때. 남겨 두면 예약 없는 나중 닫기(뒤로·Esc)가 엉뚱한 행으로 초점을 옮긴다.
  if (prevSelectedId !== selectedId) {
    setPrevSelectedId(selectedId)
    if (closeFocus && prevSelectedId == null && selectedId != null) setCloseFocus(null)
    // 뒤로가기(popstate)로 닫히면 closeDetail 을 거치지 않으므로 렌더 중에 예약한다 — 열린 메일이 사라졌을 때만.
    // popstate(뒤로가기)·계정/메일함 전환으로 열린 메일이 사라지는 경로도 같은 판정을 쓴다 — 초점은 아래 effect 의
    // body/떨어진 요소 판정을 통과했을 때만 옮긴다(열린 화면에서 이미 초점이 다른 데 있으면 건드리지 않는다).
    if (prevSelectedId != null && selectedId == null && !closeFocus) {
      setCloseFocus({ rowId: pickCloseFocusRow(visibleOrder, prevSelectedId, false), closedId: prevSelectedId, key: closeFocusKey, openId: null })
    }
  }
  // WP-3560 행 작업 예약은 그때 열려 있던 메일(openId)이 그대로 열려 있어도 버리지 않는다.
  const openedOther = selectedId != null && selectedId !== closeFocus?.closedId && selectedId !== closeFocus?.openId
  if (closeFocus && (openedOther || closeFocus.key !== closeFocusKey)) setCloseFocus(null)
  useEffect(() => {
    // 상세가 닫히면 목록 보기(분류 탭 등)가 바뀌어 새 목록을 받는 동안 행이 없다 — 목록이 준비된 뒤에 한 번 준다.
    // 새 목록 조회가 실패하거나 끊겨 멈추면(WP-3473) 기다려도 행이 오지 않으니 바로 대체한다.
    // 서버 메일함은 끊긴 동안 초점을 이어 줄 단추 없이 빈 상태만 있으므로 목록을 받을 때까지 기다린다.
    // WP-3560 열린 메일이 남아 있으면 기다린다 — 행 작업 예약의 openId 만 예외다.
    if (!closeFocus || (selectedId != null && selectedId !== closeFocus.openId) || (!listFailed && !(listInterrupted && !folderView) && (listLoading || listPending))) return
    if (closeFocus.leaving && visibleOrder.includes(closeFocus.closedId)) return
    // 목록이 그려진 뒤(다음 프레임)의 DOM 에서 찾는다. 열기 단추는 outline-none 이라 마우스 사용자에게 링이 생기지 않는다.
    const frame = requestAnimationFrame(() => {
      setCloseFocus(null)
      // 기다리는 사이 사용자가 사이드바·검색칸 등으로 옮긴 초점은 건드리지 않는다 — body·없음·떨어진 요소일 때만 옮긴다.
      // 목록 영역 자체는 옮겨도 된다: 선택 막대 동작(clearSelectionKeepFocus)이 먼저 준 우리 쪽 대체 초점이라 행 초점이 이긴다.
      const active = document.activeElement
      // 닫힌 메일의 열기 단추가 아직 초점을 잡고 있으면 잃은 것으로 본다(뒤로가기 경로) — 그 행은 여전히 화면에 있다.
      const ownRowOpen = active?.getAttribute('data-testid') === `mail-row-open-${closeFocus.closedId}`
      if (!(focusLostOrDetached() || ownRowOpen) && !active?.matches(MAIL_LIST_SCROLL_SELECTOR)) return
      const open = closeFocus.rowId == null ? null : document.querySelector<HTMLElement>(`[data-testid="mail-row-open-${closeFocus.rowId}"]`)
      if (open?.isConnected) open.focus()
      else focusListOrEmpty()
    })
    return () => cancelAnimationFrame(frame)
  }, [closeFocus, selectedId, listLoading, listPending, listFailed, listInterrupted, folderView, visibleOrder])
  /**
   * 상세의 "안읽음으로 표시" — 안읽음 처리 후 상세를 닫고 목록으로 돌아간다(스펙 §C 상세 동작).
   * 목록 행·작업 시트의 전환은 열린 메일이어도 상세를 그대로 둔다(조회가 읽음 처리하지 않으므로 닫을 필요가 없다, WP-214).
   */
  const markUnreadAndClose = (id: number) => {
    // WP-3019 실제로 닫혔을 때만 받을 행을 예약한다(닫기가 무동작이면 남은 예약이 나중 닫기를 엉뚱한 행으로 보낸다).
    closeDetail(id)
    applyToggle(id, false)
  }
  // 행 버튼·작업 시트 공통 읽음 전환.
  const toggleRow = (m: EmailMessageSummary) => applyToggle(m.id, !m.seen)
  /**
   * WP-1741 별표 켜기/끄기 — 목록·상세 캐시는 훅이 낙관적으로 바꾼다. 서버 목록에 없어 스냅샷(유지 집합·열린 행)으로 보이는 행은
   * 캐시 갱신이 닿지 않으므로 스냅샷도 바꾸고, 실패하면 스냅샷만 이전 값으로 되돌린다(applyToggle 과 같은 규칙).
   * 요청 결과(성공 true·실패 false)를 돌려준다 — WP-1742 별표 해제 토스트가 실패하면 내려간다. 호출마다 제 결과를 받도록 mutateAsync 를 쓴다
   * (mutate 의 호출별 onError 는 마지막 호출에만 불려, 빠르게 둘을 끄면 앞 것의 실패를 놓친다). 오류 토스트는 훅(onError)이 띄운다.
   * WP-1742 스냅샷은 렌더 값(keepKey·keptRows·openRow)이 아니라 함수형 갱신으로 「지금」 상태를 고친다 — 별표 해제 토스트의 실행 취소는
   * 토스트를 띄운 렌더의 이 함수를 부르는데, 옛 보기 키로 유지 집합을 쓰면(putKept) 보기를 바꾼 뒤 지금 보기의 유지 행이 지워졌다.
   * 별표는 늘 지금 값의 반대로만 바꾸므로(행 별·단추·실행 취소) 실패하면 !flagged 로 되돌린다.
   */
  const applyFlag = (id: number, flagged: boolean): Promise<boolean> => {
    // 유지 중인 행은 유지 스냅샷을, 열린 행은 열린 행 스냅샷을 고친다(새로 넣지는 않는다 — 유지 집합에 넣으면 상세를 닫은 뒤에도 서버가 뺀 행이 남는다).
    // WP-1742 열린 행 스냅샷은 목록 데이터에 행이 있든 없든 함께 고친다 — 안 읽은 메일만 + 별표 보기에서 별을 끈 뒤 서버 목록이 그 행을 빼면
    // withOpenRow 가 별표 그대로인 옛 스냅샷을 되살려 별 꺼진 메일이 별표 목록에 다시 나타났다.
    const setSnapshots = (value: boolean) => {
      setKept((k) => {
        const row = k.rows.get(id)
        return row ? { key: k.key, rows: new Map(k.rows).set(id, { ...row, flagged: value }) } : k
      })
      setSelection((s) => (s.row?.id === id ? { ...s, row: { ...s.row, flagged: value } } : s))
    }
    setSnapshots(flagged)
    return toggleFlag.mutateAsync({ id, flagged }).then(
      () => true,
      () => {
        setSnapshots(!flagged)
        return false
      },
    )
  }
  /**
   * WP-1742 화면의 별표 전환 입구 — 목록 행 별·읽기 창 「별표 해제」·휴대폰 ⋯ 「별표 해제」가 모두 이 함수를 쓴다.
   * 별표 보기에서 별을 끄면 행이 목록에서 빠지므로(messages 거르기) 「별표를 해제했습니다 · 실행 취소」 토스트를 띄운다.
   * 실행 취소는 별을 다시 켠다(PUT flagged:true) — 옮기기처럼 요청을 미루지 않는 까닭은 별표가 메일 서버 플래그와 바로 맞아야 하고,
   * 다시 켜는 것으로 완전히 되돌릴 수 있어서다. 다시 켜면 낙관 갱신·별표 목록 재조회로 행이 돌아온다.
   * WP-3560 fromListRow 는 목록 행의 별을 눌렀는지 — 별표 보기에서 끄면 행과 별이 함께 사라져 초점이 body 로 떨어지므로 이웃 행을 예약한다.
   */
  const toggleFlagFromView = (id: number, flagged: boolean, fromListRow = false) => {
    const done = applyFlag(id, flagged)
    if (!flaggedView || flagged) return
    if (fromListRow) focusAfterRowAction(pickCloseFocusRowId(visibleOrder, id, true), id, true)
    const toastId = toast.success('별표를 해제했습니다', {
      testId: 'mail-unflag-toast',
      duration: UNDO_DELETE_DELAY_MS,
      action: { label: '실행 취소', onClick: () => void applyFlag(id, true) },
    })
    // 별표 해제가 실패하면(PUT 오류) 해제하지 않았으니 「해제했습니다 · 실행 취소」를 내린다 — 오류 토스트는 훅이 띄운다.
    // sonner 는 토스트 추가를 setTimeout 으로, 내리기를 requestAnimationFrame 으로 반영한다 — PUT 이 추가보다 먼저 실패해
    // 곧바로 내리면 아직 없는 토스트에 걸려 사라지고 토스트가 duration 동안 남는다. 추가 타이머가 이미 예약돼 있으니
    // 내리기를 setTimeout 한 번 뒤로 미뤄 추가 뒤에 처리되게 한다(WP-2884).
    void done.then((ok) => {
      if (ok) return
      setTimeout(() => toast.dismiss(toastId))
      // WP-3560 행이 빠지기를 기다리던 초점 예약이 남았으면, 돌아온 그 행이 받게 바꾼다 — 남겨 두면 나중에 엉뚱한 때 초점을 옮긴다.
      setCloseFocus((f) => (f?.leaving && f.closedId === id ? { ...f, rowId: id, leaving: false } : f))
    })
  }
  // WP-187 모두 읽음 — 버튼 → 건수 조회(+asOf) → 확인 다이얼로그 → 실행.
  // asOf 는 서버(DB 시계)가 준 문자열을 그대로 되돌려 보낸다 — 확인 뒤 새로 들어온 메일은 읽음 처리하지 않게.
  const markAll = useMarkAllRead(accountIdNum)
  const markAllScope: MailViewScope = { category: view.apiCategory, needsReply: view.kind === 'needsReply', query: search, folderId: view.folderId }
  // 누른 시점의 계정·범위 — 건수 조회 중 보기/계정을 바꾸면 이 키가 달라져 응답·다이얼로그를 버린다(다른 보기를 읽음 처리하지 않게).
  // 서버 메일함끼리는 분류가 모두 비어 있어 메일함 id 까지 넣어야 메일함을 옮길 때 다이얼로그가 비워진다(WP-961).
  const markAllKey = `${accountIdNum ?? ''}|${markAllScope.category}|${markAllScope.needsReply}|${markAllScope.query}|${view.folderId ?? ''}`
  // 다이얼로그 상태는 누른 시점의 범위·표시 이름과 건수·asOf 를 함께 묶어 둔다 — 확인 시 이 값만 쓴다.
  const [markAllPending, setMarkAllPending] = useState<{
    key: string
    scope: MailViewScope
    label: string
    count: number
    asOf: string
  } | null>(null)
  // 보기/계정이 바뀌면(뒤로 가기 등) 열린 다이얼로그를 렌더 중에 비운다.
  if (markAllPending && markAllPending.key !== markAllKey) setMarkAllPending(null)
  // WP-2872: 「읽음으로 표시」로 닫혔는지 — 닫힘 초점 복귀에서 곧 disabled 될 트리거를 건너뛰는 데 쓴다.
  const markAllConfirmedRef = useRef(false)
  // 비동기 응답 시점의 현재 키 — 늦게 도착한 옛 보기 응답이 새 보기 다이얼로그를 덮거나 토스트를 띄우지 않게 버린다.
  const markAllKeyRef = useRef(markAllKey)
  useEffect(() => {
    markAllKeyRef.current = markAllKey
  }, [markAllKey])
  // 검색 중이 아니면 사이드바와 같은 숫자로 0 을 미리 알 수 있어 버튼을 끈다(검색 중엔 눌러서 건수를 조회).
  // 서버 메일함은 그 메일함의 안 읽은 수 — 모르면(null) 끄지 않는다.
  const markAllKnownZero = !search && unreadCounts != null && unreadCountForView(view, unreadCounts, folders) === 0
  const startMarkAll = async () => {
    if (accountIdNum == null) return
    // 검색 중이면 건수는 검색 결과만 센다 — 표시 이름에도 검색어를 붙여 보기 전체로 오해하지 않게 한다.
    const label = mailBreadcrumbText(view) + (markAllScope.query ? ` · "${markAllScope.query}"` : '')
    const captured = { key: markAllKey, scope: markAllScope, label }
    try {
      const r = await getViewUnreadCount(accountIdNum, captured.scope)
      if (markAllKeyRef.current !== captured.key) return
      if (r.count === 0) {
        toast('안 읽은 메일이 없습니다')
        return
      }
      // 앞선 확인의 닫힘 복귀가 돌지 않아 남은 표지가 이번 취소·Esc 의 트리거 복귀를 막지 않게 열 때마다 지운다(WP-2872).
      markAllConfirmedRef.current = false
      setMarkAllPending({ ...captured, count: r.count, asOf: r.asOf })
    } catch (e) {
      if (markAllKeyRef.current !== captured.key) return
      handleApiError(e, '안 읽은 메일 수를 불러오지 못했습니다')
    }
  }
  const sync = useSyncMailbox()
  // WP-961 서버 메일함 가져오기 — 메일함을 열 때(또는 다른 메일함으로 옮길 때) 한 번, 새로 고침, 더 가져오기(older).
  const syncFolder = useSyncMailFolder(accountIdNum)
  const { mutate: runFolderSync } = syncFolder
  // 열 수 있는 메일함일 때만 자동으로 가져온다 — 묶음 메일함·없는 id 는 서버가 400/404 로 거절한다.
  const autoSyncFolderId = currentFolder?.selectable ? currentFolder.id : null
  const autoSyncTarget = accountIdNum != null && autoSyncFolderId != null ? `${accountIdNum}:${autoSyncFolderId}` : null
  const waitForTrashCount = currentFolder?.role === 'TRASH'
  // 재진입 첫 렌더에서 이전 가져오기 결과를 사용하지 않는다. 새 요청은 이펙트가 보낸 뒤 새 인자로 구분한다(WP-1963).
  const [folderEntry, setFolderEntry] = useState({ target: autoSyncTarget, previousSync: syncFolder.variables })
  // 주소가 메일함 보기인 동안에는 폴더 목록에서 잠시 사라져도 같은 진입을 유지한다.
  const entryTarget = folderView ? autoSyncTarget ?? folderEntry.target : null
  if (entryTarget !== folderEntry.target) setFolderEntry({ target: entryTarget, previousSync: syncFolder.variables })
  const autoSyncWaiting = autoSyncTarget != null && folderEntry.previousSync === syncFolder.variables

  // 마지막으로 자동 가져오기를 보낸 계정:메일함 — StrictMode 이중 실행·메일함 목록 재조회로 다시 보내지 않게.
  const autoSyncedRef = useRef<string | null>(null)
  useEffect(() => {
    // 메일함 보기를 떠나면 기억을 지운다 — 같은 메일함으로 다시 돌아오면(받은편지함 → 보관 → 받은편지함 → 보관) 다시 가져온다.
    if (!folderView) autoSyncedRef.current = null
    if (autoSyncTarget == null || autoSyncFolderId == null || autoSyncedRef.current === autoSyncTarget) return
    autoSyncedRef.current = autoSyncTarget
    runFolderSync({ folderId: autoSyncFolderId, older: false, mailListQueryKey, waitForTrashCount })
  }, [autoSyncTarget, autoSyncFolderId, folderView, mailListQueryKey, runFolderSync, waitForTrashCount])
  // 현재 메일함의 동기화와 이어지는 재조회가 끝날 때까지 이전 0건을 확정하지 않는다(WP-1963).
  // 다른 메일함의 mutation 은 섞지 않고, 다음 페이지만 실패한 경우에는 기존 목록 끝의 오류 안내를 쓴다.
  const syncForFolder = !autoSyncWaiting && syncFolder.variables?.folderId === view.folderId
  // 빈 메일함은 가져오기가 성공해도 마지막 시각이 없을 수 있다. 현재 요청의 완료 응답도 성공 근거로 쓴다.
  const syncCompleted = syncForFolder && syncFolder.isSuccess && !syncFolder.data.running
  // 메일함 목록을 받은 적 없이 끊겨 멈춤(WP-3473) — 실패한 뒤 끊긴 채 다시 시도한 것도 같다. interrupted 는 다시 받는 동안에도 참, paused 는 실제 멈춤.
  const foldersInterrupted = useInterruptedWithoutData(foldersQuery, accountIdNum) && folderView
  const foldersPaused = folderView && pausedWithoutData(foldersQuery)
  let folderState: MailFolderState | null = null
  if (folderView) {
    // WP-3473 못 받은 채 끊긴 목록이 가장 먼저다 — 「가져오는 중」·빈 메일함으로 보이지 않게. 다시 연결돼 받는 동안에도 남아(listInterrupted)
    // 안내가 실패나 다른 모양으로 바뀌지 않는다. 같은 메일함의 다른 필터를 받은 적 있어도 이 보기의 목록이 끊겼으면 끊김이다.
    // 재조회 실패 뒤 다시 시도가 끊긴 것(listBannerInterrupted)도 배너처럼 끊김으로 말한다(WP-3517).
    if ((listInterrupted && !messages?.length) || (listFailed && listBannerInterrupted) || foldersInterrupted) folderState = 'paused'
    else if (autoSyncWaiting || (currentFolder && syncForFolder && syncFolder.isPending)) folderState = 'syncing'
    else if (failedWithoutData(foldersQuery)) folderState = 'folders-failed'
    else if (!folders || foldersQuery.isLoading) folderState = 'loading'
    else if (!currentFolder) folderState = 'missing'
    else if (syncForFolder && syncFolder.isError) folderState = 'sync-failed'
    // 다시 시도하는 동안은 실패 안내와 버튼을 유지해 초점이 사라지지 않게 한다.
    else if (listFailed) folderState = 'list-failed'
    // 첫 목록 응답은 로딩으로 알리고, 이미 연 메일함의 필터 조회는 별도 목록 로딩으로 알린다.
    else if (listPending && !folderListAlreadyLoaded) folderState = 'loading'
    else folderState = currentFolder.folderSyncedAt || syncCompleted ? 'ready' : 'not-synced'
  }
  const olderSyncing = folderState === 'syncing' && syncForFolder && syncFolder.variables?.older === true
  // 필터 목록을 처음 받는 중에는 서버 메일함의 완료 안내를 숨겨 빈 결과로 오해하지 않게 한다.
  const folderEmpty = folderState && !messages?.length && (folderState !== 'ready' || (!listPending && !search && !view.unreadOnly))
    ? MAIL_FOLDER_STATE_COPY[folderState]
    : null
  // WP-1911 목록 위 재조회 실패 배너가 보이는지 — 끊김 알림(MailPausedStatus)도 이 배너가 있을 때만 읽는다(다음 페이지 실패는 푸터가 맡는다).
  const listBannerShown = listFailed && (!folderView || folderState === 'list-failed' || folderState === 'folders-failed' || folderState === 'paused')
  // 「더 가져오기」 — 직접 누른 것이라 결과를 토스트로 알린다(열 때 자동 가져오기는 조용히).
  const fetchOlder = () => {
    if (!currentFolder) return
    runFolderSync({ folderId: currentFolder.id, older: true, mailListQueryKey, waitForTrashCount: currentFolder.role === 'TRASH' })
  }
  // WP-965 목록 이어 보기 — 끝까지 내리면 로컬 다음 페이지, 로컬이 바닥나면 받은편지함(전체·업무)·보낸편지함은 서버에서 이전 90일을 더 가져온다.
  // 서버에 더 없음·실패는 계정·폴더 키별로 기억한다 — 다른 계정·폴더로 옮기면 그 키의 기록이 없어 처음부터 다시 본다.
  const olderFolder = serverOlderFolder(view, search)
  const olderKey = `${accountIdNum ?? ''}|${olderFolder ?? ''}`
  // WP-1878 waiting — 서버가 「아직 가져올 수 없음(running)」이라 답한 기록. at 은 그때 목록 query 의 dataUpdatedAt 이다.
  // 목록이 다시 받아져 dataUpdatedAt 이 달라질 때까지만 이전 메일 푸터를 끈다(받은편지함 행이 없는 계정이 3초 주기로 무한 재요청하던 문제).
  // done 으로 굳히지 않는다 — 첫 동기화가 끝나면 옛 메일을 다시 가져올 수 있어야 한다.
  // tries 는 연달아 running 을 받은 횟수다 — 목록 갱신이 없어도 늘려 가는 느린 재시도(backoffDelay)의 간격을 정한다(WP-1878 리뷰 후속).
  const [olderEnded, setOlderEnded] = useState<Record<string, 'done' | 'failed' | { waiting: true; at: number; tries: number }>>({})
  const olderRaw = olderEnded[olderKey]
  // 지금 목록에서 유효한 기다림 기록(없으면 null) — 아래 안내·재시도·로딩 판정이 이 하나를 본다.
  const olderWait = typeof olderRaw === 'object' && olderRaw.at === listUpdatedAt ? olderRaw : null
  const olderWaiting = olderWait != null
  // 기다림이 끝난(목록이 다시 받아진) 기록은 없는 것과 같다 — 상태를 따로 지우지 않아도 아래 판정이 알아서 다시 묻게 한다.
  const olderStatus = typeof olderRaw === 'string' ? olderRaw : undefined
  // 결과 공지(WP-2769)용 — 다음 페이지나 더 오래된 서버 메일함이 남아 있으면 지금 건수는 전부가 아니다.
  const listHasMore = !!hasNextPage || (olderFolder != null && olderStatus !== 'done')
  // WP-3417 아직 확정되지 않은 결과 — 그 조건의 첫 안내만 미뤄, 옛 건수를 먼저 읽고 뒤의 건수는 조용히 바뀌는 일을 막는다.
  // 이미 알린 뒤에는 미루지 않는다(메일을 모두 옮기면 문구가 0건으로 맞춰진다).
  // - 서버 메일함을 가져오는 중: 메일이 일부 있어도 끝난 뒤의 건수를 읽는다. 「더 가져오기」나, 그사이 검색·안 읽은 메일만으로
  //   거른 결과는 지금 목록이 결과라 기다리지 않는다. 연결이 끊겨 멈춘 가져오기도 언제 끝날지 몰라 기다리지 않는다.
  // - 서버 메일함 빈 상태(folderEmpty): 진행 중이면 기다린다. 글이 바뀐 때는 그 EmptyState 의 role="status" 가 읽으므로(folderEmptyRead)
  //   확정된 빈 메일함(ready)은 소리 없이 문구만 맞추고, 실패는 다시 시도해 가져온 건수를 읽게 계속 미룬다. 조건만 바뀌고 글이
  //   그대로면(실패한 채로 거르기를 켜거나 끔) 아무도 읽지 않으므로 결과 안내가 읽는다.
  // - 이전 메일을 가져올 보기의 로컬 0건: 응답 전(olderRaw 없음)까지만. 끝('done')·실패('failed')와, 저절로 다시 묻지 않고
  //   빈 상태를 보이는 기다림(객체 — running)은 지금 화면이 결과이므로 읽는다.
  const filtered = search !== '' || view.unreadOnly
  const folderSyncPaused = syncForFolder && syncFolder.isPaused
  const folderInProgress = folderState === 'loading' || (folderEmpty != null && folderState === 'paused') ||
    (folderState === 'syncing' && !folderSyncPaused && (folderEmpty != null || (!olderSyncing && !filtered)))
  const firstResultUnsettled = folderInProgress || (!messages?.length && olderFolder != null && olderRaw === undefined)
  const folderEmptyRead = useFolderEmptyRead(JSON.stringify({ accountId, search, viewMoves }), folderEmpty?.title ?? null)
  const firstResultFill = firstResultUnsettled ? 'hold' : !folderEmptyRead ? 'announce' : folderState === 'ready' ? 'quiet' : 'hold'
  // 거르지 않은 빈 메일함이 가져오지 못한 상태면 「메일이 없습니다」가 아니라 화면의 그 상태를 말한다.
  const folderFailure = folderEmpty && !folderInProgress && folderState !== 'ready' && !filtered ? folderEmpty.title : null
  const resultText = folderFailure ?? mailListResultText(messages?.length, search !== '', view.unreadOnly, listHasMore)
  // 그 상태도 조건에 넣는다 — 다시 가져오기에 성공하면 새 조건의 첫 결과라 건수를 읽는다.
  const resultKey = JSON.stringify({ accountId, search, viewMoves, folderFailure })
  // 응답 시점의 목록 dataUpdatedAt — 요청 중에 목록이 다시 받아졌으면 그 값으로 적어야 곧바로 한 번 더 묻지 않는다.
  const listUpdatedAtRef = useLatest(listUpdatedAt)
  const olderMail = useFetchOlderMail()
  // WP-3401 도는 중·멈춤은 지금 계정·폴더의 요청만 본다 — 다른 보기에서 보낸 요청이 이 목록의 안내·요청을 막지 않게.
  const olderPending = olderMail.isPending(accountIdNum, olderFolder)
  // 응답은 다른 보기를 보는 중에 올 수 있다 — 그때는 지금 목록 시각이 아니라 보낼 때 시각을 적는다.
  const olderKeyRef = useLatest(olderKey)
  // silent = 기다림 중 타이머가 부른 조용한 재시도 — 실패해도 'failed'(다시 시도 줄)로 바꾸지 않고 기다림을 이어 간다.
  // 보내지 못했으면(다른 요청이 도는 중) false — 타이머가 다시 걸게 한다.
  const fetchOlderMail = (key: string, silent = false): boolean => {
    if (accountIdNum == null || olderFolder == null || olderPending) return false
    const sentAt = listUpdatedAt
    // WP-3401 mutate 의 호출별 콜백은 다른 보기에서 새로 보내면 불리지 않는다 — promise 에 달아 보낸 키에 적는다.
    olderMail.send({ accountId: accountIdNum, folder: olderFolder }).then(
      // 성공하면 기록을 바꾼다 — running 이면 기다림(WP-1878), 끝이면 'done', 아니면 키를 지운다(다시 시도 성공 시 'failed' 해제).
      (r) => {
        const at = olderKeyRef.current === key ? listUpdatedAtRef.current : sentAt
        setOlderEnded((m) => {
          if (r.running) {
            // 같은 목록(dataUpdatedAt)에서 기다리던 중 다시 받은 running 만 연달아로 센다 — 목록 주기 재조회가 기다림을 끝낸 뒤의
            // running 까지 세면 주기 재조회가 꺼졌을 때 첫 재시도가 30초가 아니라 5분부터 시작한다.
            const prev = m[key]
            const tries = typeof prev === 'object' && prev.at === at ? prev.tries + 1 : 0
            return { ...m, [key]: { waiting: true, at, tries } }
          }
          if (!r.hasMore) return { ...m, [key]: 'done' }
          // 지울 기록이 없으면 그대로 — 새 객체를 만들어 큰 메일함 화면을 괜히 다시 그리지 않는다.
          if (!(key in m)) return m
          const next = { ...m }
          delete next[key]
          return next
        })
      },
      () => {
        // 조용한 재시도의 실패는 기다림 그대로 두고 간격만 늘린다 — 사용자가 누르지 않은 요청으로 다시 시도 줄을 띄우지 않는다.
        if (silent) {
          setOlderEnded((m) => {
            const prev = m[key]
            return typeof prev === 'object' ? { ...m, [key]: { ...prev, tries: prev.tries + 1 } } : m
          })
          return
        }
        setOlderEnded((m) => ({ ...m, [key]: 'failed' }))
      },
    )
    return true
  }
  // WP-1878 리뷰 후속 — 기다림 중 느린 재시도. 3페이지를 넘게 내린 목록은 주기 재조회가 꺼져 목록이 다시 받아지지 않을 수 있어,
  // 목록 갱신과 별개로 30초부터 늘려 가며(최대 5분) 조용히 다시 묻는다. 기다림이 끝나거나(목록 갱신) 계정·폴더가 바뀌면 타이머를 버린다.
  // 창이 숨어 있거나 다른 이전 메일 요청이 도는 중이면 보내지 않고 같은 간격으로 타이머만 다시 건다 — 끊기지도, 숨은 탭에서 쏘지도 않고,
  // 큰 메일함 화면을 다시 그리지도 않게 state 없이 효과 안에서 다시 건다.
  const olderTries = olderWait?.tries ?? null
  const fetchOlderMailRef = useLatest(fetchOlderMail)
  useEffect(() => {
    if (olderTries == null) return
    const delay = backoffDelay(OLDER_RETRY_BASE_MS, OLDER_RETRY_MAX_MS, olderTries + 1)
    let timer: ReturnType<typeof setTimeout>
    const arm = () => {
      timer = setTimeout(() => {
        const sent = document.visibilityState !== 'hidden' && fetchOlderMailRef.current(olderKey, true)
        if (!sent) arm()
      }, delay)
    }
    arm()
    return () => clearTimeout(timer)
  }, [olderTries, olderKey, fetchOlderMailRef])
  // 한 번 running 을 받은 계정·폴더는 그 뒤 요청(타이머 재시도·목록 갱신 뒤 다시 묻기)에도 「불러오는 중…」을 띄우지 않는다 —
  // 빈 목록에서 빈 상태와 로딩이 함께 보이던 모순(WP-1878)이 주기 재조회마다 깜박이며 돌아오지 않게.
  const olderLoading = olderPending && typeof olderRaw !== 'object'
  // 목록 스크롤 칸 — 공용 푸터 sentinel 의 root(미리 부르기 여유가 스크롤 칸 클리핑에 먹히지 않게, useLoadMoreSentinel).
  const [listScrollEl, setListScrollEl] = useState<HTMLDivElement | null>(null)
  // 공용 목록 끝 푸터(LoadMoreFooter) 어댑터 — 로컬 다음 페이지가 있으면 그것을, 없으면 서버 이전 메일을 「다음 페이지」로 본다(캘린더 목록과 같은 방식).
  const olderFailed = !hasNextPage && olderStatus === 'failed'
  // WP-3401 이전 메일 로딩은 로컬 다음 쪽이 없을 때만 푸터에 싣는다 — 「업무」·「전체」는 이전 메일 폴더가 같아, 한쪽의 멈춘
  // 요청이 다음 쪽 있는 다른 쪽을 「불러오는 중…」에 세워 두었다.
  const footerOlderLoading = !hasNextPage && olderLoading
  const footerQuery = {
    hasNextPage: !!hasNextPage || (olderFolder != null && olderStatus !== 'done' && !olderWaiting),
    isFetching: listFetching || footerOlderLoading,
    isFetchNextPageError: hasNextPage ? isFetchNextPageError : olderFailed,
    isFetchingNextPage: isFetchingNextPage || footerOlderLoading,
    isPaused: listPaused,
    // WP-3401 연결이 끊겨 멈춤 — 이전 메일은 요청 자체가 멈췄거나, 요청 뒤 목록 다시 받기가 멈춰 끝나지 않는 때다.
    // 정확히 아는 값이라 보기를 옮겼다 돌아와(푸터가 요청한 것을 잊은 뒤)도 알린다.
    // 로컬 다음 쪽은 실패 뒤 다시 시도가 멈춘 때만 정확히 안다(다음 쪽 요청 상태가 조회에 남는다) — 그 밖은 푸터의 기억에 맡긴다.
    isNextPagePaused: !hasNextPage
      ? olderMail.isPaused(accountIdNum, olderFolder) || (olderPending && listPaused)
      : isFetchNextPageError ? listPaused : undefined,
    fetchNextPage: () => {
      if (hasNextPage) return fetchNextPage({ cancelRefetch: false })
      // 실패 뒤 다시 시도 — 실패 기록은 지우지 않고 다시 부른다(지우면 다시 시도 버튼이 사라져 포커스가 빠진다, WP-1862).
      fetchOlderMail(olderKey)
    },
  }
  const listEnd = (
    <>
      {/* WP-3401 보기마다 새 푸터 — 앞 보기에서 요청한 기억으로 이 보기의 멈춘 재조회를 알리지 않게. */}
      <LoadMoreFooter
        key={JSON.stringify(mailListQueryKey)}
        query={footerQuery}
        root={listScrollEl}
        errorLabel={olderFailed ? '이전 메일을 가져오지 못했습니다 — 다시 시도' : undefined}
        data-testid="mail-list-end"
      />
      {/* WP-1878 리뷰 후속 — 메일이 있는 목록의 기다림은 푸터가 통째로 사라져 「더 없음」과 구별되지 않았다. 조용한 안내를 둔다
          (빈 목록은 빈 상태 문구가 이미 있어 두지 않는다). */}
      {olderWaiting && !hasNextPage && (messages?.length ?? 0) > 0 && (
        <div data-testid="mail-list-older-waiting" role="status" className="py-3 text-center text-xs text-muted-foreground">이전 메일을 준비하는 중입니다</div>
      )}
      {olderFolder != null && olderStatus === 'done' && !hasNextPage && (
        <div data-testid="mail-list-no-older" className="py-3 text-center text-xs text-muted-foreground">더 이전 메일 없음</div>
      )}
    </>
  )
  // draft — 지금 열린 작성(없으면 null). 컨텍스트 값이라 읽어도 다시 그리기가 늘지 않는다(WP-3018 리뷰 후속: 열린 작성창을 AI 답장 초안이 덮지 않게).
  const { openCompose, draft: openComposeDraft } = useMailCompose()
  // 작성 배치는 setter 만 쓴다 — size 를 읽지 않아야 크기 전환마다 이 큰 화면이 다시 그려지지 않는다(WP-1743).
  const { setSize: setComposeSize } = useMailComposeLayout()
  // 읽기 창 작성 중 다른 메일을 고르면 접는다 — 읽기 자리가 다른 메일로 바뀌어 쓰던 글과 어긋나지 않게(WP-1743, 접기 규칙 중 하나).
  // 새 선택이 있을 때만 접는다 — 폴더 바꾸기·뒤로 가기·동기화로 사라짐처럼 선택이 풀리기만(null) 한 것은 「다른 메일을 고른」 것이 아니다.
  // 읽기 창(pane)일 때만 접고 다른 배치는 그대로 둔다 — 함수형 갱신이라 지금 size 를 구독하지 않아도 된다.
  const prevSelectedRef = useRef(selectedId)
  useEffect(() => {
    if (prevSelectedRef.current === selectedId) return
    prevSelectedRef.current = selectedId
    if (selectedId != null) setComposeSize((s) => (s === 'pane' ? 'min' : s))
  }, [selectedId, setComposeSize])
  const replyDraft = useReplyDraft()
  // #520 AI 이슈 초안 — 버튼 클릭 시 모달 오픈 후 초안 로드.
  const issueDraft = useIssueDraft()
  // WP-3018: 진행 표시는 AI 작업을 시작한 메일의 상세에만 — 지금 상세 id 가 진행 중 목록에 있을 때만 켠다.
  const replyDraftPending = useMailDraftPending('replyDraft', selectedId)
  const issueDraftPending = useMailDraftPending('issueDraft', selectedId)
  // draftFailure 는 초안 요청이 실패한 창에만 둔다(WP-3453) — mail 은 다시 시도에 쓴다. 창과 함께 사라져 다음에 연 창에 남지 않는다.
  const [issueDialog, setIssueDialog] = useState<{
    messageId: number
    subject: string
    draftFailure?: { error: unknown; retrying: boolean; mail: EmailMessageDetail }
  } | null>(null)
  // WP-3018: 초안 응답을 메일 id 별로 둔다 — 다른 메일 대화상자를 연 사이 앞선 메일의 응답이 늦게 와도 그 대화상자를 채우거나
  // 이미 받은 다른 메일의 초안을 지우지 않게(한 칸이면 늦게 온 응답이 덮어써 대화상자가 로딩으로 되돌아갔다).
  const [draftsById, setDraftsById] = useState<ReadonlyMap<number, MailIssueDraft>>(() => new Map())

  // 지금 계정의 동기화 요청만 본다 — 다른 계정을 동기화하는 중에 옮겨 와도 이 계정의 단추는 바쁘지 않다(WP-3561).
  const syncRequest = useMailboxSyncState(accountIdNum)
  // 동기화 진행 상태 구독 — 동기화 트리거(성공/진행 중) 동안만 폴링.
  const syncStatus = useSyncStatus(accountIdNum, syncRequest.pending || syncRequest.succeeded)
  // 본문 보충 진행률 노출 여부 — 진행률 표시와 동기화 시각 숨김이 같은 판정을 쓴다.
  const bodiesProgress = syncStatus.data?.phase === 'BODIES' && syncStatus.data.total > 0
  const syncProgress = bodiesProgress && syncStatus.data ? { done: syncStatus.data.done, total: syncStatus.data.total } : null
  // 동기화 중 — 요청 중이거나 서버가 이미 동기화 중이면 새로고침 버튼은 돌고 눌러도 다시 요청하지 않는다(단추는 끄지 않는다, WP-3561).
  const syncBusy = syncRequest.pending || (syncStatus.data?.running ?? false)
  // 필터 줄(WP-1355) 슬롯 판정 — 보일 것이 없는 슬롯은 FilterLine 에 넘기지 않아 빈 둘째 줄이 생기지 않게 한다.
  // 동기화 버튼·상태(chips)는 계정 받은편지함만(서버 메일함 보기는 상태 줄이 맡는다), 안 읽은 메일만·모두 읽음(end)은 INBOX 계열만.
  // WP-1742 별표 보기도 숨긴다 — 동기화는 받은편지함만 하므로 모든 메일함을 모은 보기에 두면 그 보기를 새로 받는 단추로 오해한다.
  const showSyncControls = folderParam === 'INBOX' && !folderView && !flaggedView
  // 목록 빈 상태의 제목·설명 — 문구 갈래는 mailEmptyCopy 에 있어 단위 테스트로 지킨다(WP-1864 리뷰 후속).
  const listEmptyCopy = mailListEmptyCopy({ search, folderParam, showSyncControls, viewTitle: view.title })
  // 「모두 읽음」은 INBOX 이고 보낸편지함 보기가 아닐 때만. 「안 읽은 메일만」은 INBOX 에서만(showMarkAll 에 INBOX 가 이미 들어 있다).
  // WP-1742 별표 보기에도 두지 않는다 — 모두 읽음 API 가 별표 범위를 몰라 받은편지함 전체를 읽음 처리하게 된다.
  const showMarkAll = folderParam === 'INBOX' && view.kind !== 'sent' && !flaggedView
  const showListActions = showMarkAll || (folderParam === 'INBOX' && view.unreadToggleVisible)
  // WP-962 보관·옮기기·삭제 — 보기별 노출(보낸편지함 없음·보관 보기엔 보관 없음)과 「옮기기」 대상(지금 메일함 제외).
  const moveTargets = useMemo(() => mailMoveTargets(view, folders), [view, folders])
  const moveAvail = mailMoveAvailability(view, folders)
  /**
   * WP-1742 한 메일의 작업 판정 — 별표 보기는 메일마다 원래 메일함이 달라 그 메일함 보기로 판정한다(mailRowMoveScope, 행의 folderId·folderRole).
   * 그 밖의 보기는 보기 판정(moveAvail·moveTargets)을 그대로 쓴다.
   * 행은 서버 목록(옮긴 뒤 다시 받은 최신 메일함) → 유지 스냅샷 → 열린 행 스냅샷 → 열린 메일의 마지막 목록 행 순으로 찾는다 —
   * 별을 꺼 목록에서 빠진 열린 메일도 원래 메일함을 안다. 그래도 모르면(딥링크로 연 목록 밖 메일) 보관·옮기기·삭제를 모두 숨긴다(보수적으로 —
   * 보낸 메일일 수도 있어 삭제도 보이지 않는다).
   */
  const NO_MOVE: { avail: typeof moveAvail; targets: typeof moveTargets } = { avail: { archive: false, move: false, trash: false, restore: false }, targets: [] }
  // WP-2982 대화 묶음을 펼쳐 연 다른 메일함 메일(받은편지함 보기에서 연 보낸편지함 회신 등)인가 — 읽기 창이 지금 보기의 작업(보관·옮기기·삭제·분류)을
  // 그대로 보이면 안 되므로, 별표 보기처럼 그 메일 자신의 메일함(folderRole·folderId)으로 판정한다. 메일함 값을 모르는 행은 지금 메일함 메일과 같게 둔다.
  const openedRow = selectedSummary && withMovePatch(selectedSummary, movePatches)
  const openedOutside = !flaggedView && mailRowOutsideView(view, openedRow)
  const rowMove = (id: number) => {
    const outside = openedOutside && openedRow?.id === id
    if (!flaggedView && !outside) return { avail: moveAvail, targets: moveTargets }
    const found =
      fetchedMessages?.find((r) => r.id === id) ?? findRow(id) ?? (selectedSummary?.id === id ? selectedSummary : undefined)
    // 대기 중인 옮기기가 있으면 목적지 메일함으로 판정한다 — 옛 메일함 값이면 같은 「보관」이 다시 보이고 같은 이동이 또 쌓인다.
    const row = found && withMovePatch(found, movePatches)
    // 별표 보기가 아닌데 밖 메일이면 별표 보기와 같은 규칙(mailRowMoveScope 는 별표 보기에서만 메일 자신의 메일함으로 바꾼다)을 쓴다.
    const scope = mailRowMoveScope(flaggedView ? view : { kind: 'flagged', folderId: null }, folders, row)
    return scope ? { avail: mailMoveAvailability(scope, folders), targets: mailMoveTargets(scope, folders) } : NO_MOVE
  }
  // 모바일 「옮기기」 바텀 시트의 대상 메일(길게 누르기 시트·상세 ⋯ 메뉴에서 연다).
  // WP-2982 partial — 옮길 메일이 잘린 대화 묶음에서 왔는가(고른 뒤 「일부만 처리됩니다」를 알린다).
  const [moveSheet, setMoveSheet] = useState<{ ids: number[]; partial: boolean } | null>(null)
  /**
   * 옮기기 예약 — 열린 메일이면 상세를 닫고, 유지 스냅샷에서도 빼 행이 되살아나지 않게 한 뒤 대기열에 넣는다.
   * 서버 요청은 실행 취소 토스트가 닫힐 때 나간다(lib/mailMoveQueue).
   * WP-3560 fromRow 는 단추·우클릭 메뉴를 쓴 목록 행 — 눌렀던 단추가 사라져 초점이 body 로 떨어지므로 이어받을 행을 예약한다(묶음이면 ids 는 여러 통).
   */
  const startMove = (ids: number[], target: MailMoveTarget, fromRow: number | null = null) => {
    if (accountIdNum == null) return
    // 옮기려고 숨기는 메일은 선택에서도 뺀다 — 남겨 두면 실행 취소로 돌아올 때 체크된 채 나타난다(별표 보기는 행을 숨기지 않으니 둔다).
    if (!(flaggedView && target.kind !== 'TRASH')) {
      setSelState((s) => (s.sel.ids.some((id) => ids.includes(id)) ? { key: s.key, sel: pruneSelection(s.sel, new Set(s.sel.ids.filter((id) => !ids.includes(id)))) } : s))
    }
    // WP-1742 별표 보기에서 휴지통이 아닌 곳(보관·받은편지함·내 메일함)으로 옮기면 별표는 그대로라 메일이 목록에 남는다 — 행을 숨기지 않고
    // (사라졌다 다시 나타나는 깜박임 방지) 상세도 닫지 않으며, 옮긴 뒤 목록을 다시 받아 메일함 배지만 바뀐다. 토스트·실행 취소는 그대로.
    const keepsRows = flaggedView && target.kind !== 'TRASH'
    const moving = new Set(ids)
    // WP-3019 함께 옮겨 사라질 다른 메일(선택 막대로 고른 이웃)은 초점을 받을 행에서 뺀다.
    const orderFrom = (from: number) => visibleOrder.filter((id) => id === from || !moving.has(id))
    // 이 옮기기로 실제로 닫힌 상세의 메일.
    let closedId: number | null = null
    if (!keepsRows) {
      if (selectedId != null && ids.includes(selectedId)) {
        // WP-3019 리뷰 후속: 열린 메일이 묶음 행의 대표이고, 그 대화의 이 메일함 메일(folderMessageIds — 다른 메일함 회신은 빼고) 중
        // 옮기지 않는 메일이 남으면 묶음 행이 다른 대표로 다시 나타난다. 선택 막대로 함께 옮긴 다른 메일은 대화 밖이라 세지 않는다.
        const openedRow = findRow(selectedId)
        const bundleStays = !!openedRow && grouping && isConversationRow(openedRow) && expandRow(openedRow).ids.some((id) => !moving.has(id))
        if (mailParam.close()) {
          closedId = selectedId
          if (fromRow == null) focusAfterDetailClose(orderFrom(selectedId), selectedId, true, bundleStays)
        }
      }
      dropKept(ids)
    }
    if (fromRow != null) {
      // 별표 보기의 휴지통 아닌 이동은 행이 남고 단추만 사라진다 — 그 행 자신이 받는다.
      const rowId = keepsRows ? fromRow : pickCloseFocusRowId(orderFrom(fromRow), fromRow, true)
      // 상세가 닫히면 닫기 예약과 같은 모양(닫힌 뒤 옮긴다), 닫히지 않으면 연 채로(openId) 바로 옮긴다.
      setCloseFocus({ rowId, closedId: closedId ?? fromRow, key: closeFocusKey, openId: closedId == null ? selectedId : null })
    }
    // 숨기지 않는 행은 대기 중에 목적지 메일함으로 보이게 한다(배지·보관 단추 판정 — 대기열이 읽을 때 얹는다).
    const rowPatch = keepsRows ? mailMoveRowPatch(target, folders) : null
    scheduleMailMove({
      qc, accountId: accountIdNum, messageIds: ids, target, message: mailMoveToastMessage(target, folders, ids.length), hideRows: !keepsRows,
      rowPatch,
      // 옮긴 뒤에는 스냅샷(유지 집합·열린 행)에도 목적지를 적는다 — 서버 목록에 없는 행(안 읽은 메일만 보기에서 연 메일)은 재조회가
      // 고쳐 주지 않아, 얹은 값을 떼면 옛 메일함으로 돌아가 「보관」이 다시 보였다. 함수형 갱신이라 그 사이 보기를 바꾸거나 떠나도 안전하다.
      onMoved: rowPatch
        ? (okIds) => {
            setKept((k) =>
              okIds.some((id) => k.rows.has(id))
                ? { key: k.key, rows: new Map([...k.rows].map(([id, r]) => [id, okIds.includes(id) ? { ...r, ...rowPatch } : r])) }
                : k,
            )
            setSelection((s) => (s.row && okIds.includes(s.row.id) ? { ...s, row: { ...s.row, ...rowPatch } } : s))
          }
        : undefined,
    })
  }
  // ===== WP-2541 다중 선택 =====
  // 선택은 메일함·검색·보기가 바뀌면(keepKey) 렌더 중에 바로 비운다 — kept 와 같은 키 동기화 패턴.
  const selectable = !touchShell && !flaggedView
  const [selState, setSelState] = useState<{ key: string; sel: MailSelection }>({ key: keepKey, sel: EMPTY_MAIL_SELECTION })
  if (selState.key !== keepKey) setSelState({ key: keepKey, sel: EMPTY_MAIL_SELECTION })
  // 데스크톱에서 고른 뒤 터치 셸·별표 보기로 바뀌면 보이지 않는 선택이 남지 않게 렌더 중에 비운다.
  if (!selectable && selState.sel.ids.length > 0) setSelState({ key: keepKey, sel: EMPTY_MAIL_SELECTION })
  // 보이는 행 id 집합 — 펼침 줄이기·선택 줄이기가 함께 쓴다(렌더마다 새로 만들지 않게).
  const visibleSet = useMemo(() => new Set(visibleOrder), [visibleOrder])
  // WP-2982 펼친 대화 묶음(대표 id). 목록이 새로 고쳐져(60초 폴링 등) 대표가 바뀌거나 사라지면 남은 대표만 남긴다 —
  // 렌더 중 상태 맞추기(이 파일의 kept·nextPage 와 같은 패턴). pruneExpanded 는 빠진 것이 없으면 같은 집합이라 다시 돌지 않는다.
  // 목록을 아직 못 받은 동안(messages 없음)은 건드리지 않는다.
  const [expandedConv, setExpandedConv] = useState<Set<number>>(() => new Set())
  if (messages) {
    const pruned = pruneExpanded(expandedConv, visibleSet)
    if (pruned !== expandedConv) setExpandedConv(pruned)
  }
  const toggleConvExpanded = (id: number) =>
    setExpandedConv((s) => {
      const next = new Set(s)
      if (!next.delete(id)) next.add(id)
      return next
    })
  // 렌더에 쓰는 선택 — 목록에서 사라진 행(옮김·재조회)은 뺀다.
  const liveSel = useMemo(
    () => (selectable ? pruneSelection(selState.key === keepKey ? selState.sel : EMPTY_MAIL_SELECTION, visibleSet) : EMPTY_MAIL_SELECTION),
    [selState, keepKey, visibleSet, selectable],
  )
  const selectedSet = useMemo(() => new Set(liveSel.ids), [liveSel])
  // ===== WP-2542 끌어 옮기기 =====
  // 끌기 원천 등록 — 데스크톱·별표 아님(selectable)이고 이 보기에 보관·옮기기·삭제가 있을 때만(되살리기뿐인 휴지통 보기 등은 끔).
  // 끌 묶음 = 선택된 행을 잡았으면 선택 전체, 아니면 그 한 통(잡은 메일이 맨 앞). 놓기(onDrop)는 선택 막대와 같게 100통 상한을 확인한 뒤 startMove 로 예약한다.
  // startMove 는 렌더마다 새로 만들어지므로 ref 로 최신을 잡아 dragSource 메모가 매 렌더 깨지지 않게 한다(놓을 때만 읽는다).
  const startMoveRef = useLatest(startMove)
  const dragSource = useMemo(
    () =>
      selectable && mailDragEnabled(view, folders)
        ? {
            view,
            folders,
            resolveItems: (lead: { id: number; subject: string | null }) =>
              mailDragItemsFor(
                lead,
                (messages ?? []).filter((m) => selectedSet.has(m.id)).map((m) => ({ id: m.id, subject: mailDisplaySubject(m) })),
              ),
            onDrop: (rowIds: number[], target: MailMoveTarget) => {
              // WP-2982 끌어 놓은 묶음에 대화 묶음 행이 끼면 선택 막대처럼 그 대화 메일 전부로 풀고 상한도 푼 개수로 본다.
              // 선택 막대와 같은 상한 — 넘으면 오류 토스트만, 요청·숨김·선택 변화 없음.
              const r = withinBulkLimit(expandForAction(rowIds, grouping, messages))
              if (!r) return
              startMoveRef.current(r.ids, target)
              notifyPartial(r.truncated)
            },
          }
        : null,
    [selectable, view, folders, messages, selectedSet, startMoveRef, grouping],
  )
  useMailDragSource(dragSource)
  const dragLeadId = useMailActiveDragLead()
  // WP-3280 우클릭 메뉴를 연 행 — 메뉴는 행의 상태라 행이 창에서 빠지면 함께 사라진다(메뉴로 초점이 가면 초점 고정도 풀린다).
  const [menuRowId, setMenuRowId] = useState<number | null>(null)
  const setRowMenu = (id: number, open: boolean) => setMenuRowId((current) => nextMenuRowId(current, id, open))
  // WP-2982 대화 묶음 행으로 그리고 다루는 행인가 — 대화로 묶기이고 2통 이상 대화일 때.
  // 위 끌기 메모보다 뒤에 둔다 — grouping 을 잡은 함수가 앞에 있으면 React Compiler 가 메모 의존값(grouping)이 바뀔 수 있다고 보고 최적화를 건너뛴다.
  const isGroupRow = (m: EmailMessageSummary) => grouping && isConversationRow(m)
  const clearSelection = () => setSelState({ key: keepKey, sel: EMPTY_MAIL_SELECTION })
  // 막대 안 단추·메뉴로 막대가 사라지면 초점을 잃은 채 body 로 떨어진다 — 목록 영역으로 옮겨 키보드 사용자가 이어 쓰게 한다.
  // 막대가 지워진 뒤(다음 프레임)에 옮긴다. 마우스 사용자에게 링이 보이지 않게 목록 영역은 outline-none.
  const clearSelectionKeepFocus = () => {
    clearSelection()
    // 프레임 뒤에 지금 요소를 읽는다 — 보이는 메일을 모두 옮기면 목록 영역이 사라지고 빈 상태로 바뀌어, 캡처해 둔 요소는 떨어져 나간다.
    requestAnimationFrame(focusListOrEmpty)
  }
  /**
   * 행 선택 조작 — 선택이 비어 있고 열린 메일이 목록에 있으면 열린 메일을 먼저 선택에 넣고 그 위에 더한다
   * (열어 둔 메일 + Ctrl 클릭한 메일 = 2개). 열린 메일 자신을 누른 경우는 그 행만 선택한다.
   */
  const onRowSelectClick = (id: number, mode: 'toggle' | 'range') => {
    let base = liveSel
    if (base.ids.length === 0 && selectedId != null && selectedId !== id && visibleOrder.includes(selectedId)) {
      base = toggleSelection(EMPTY_MAIL_SELECTION, selectedId)
    }
    const next = mode === 'range' ? rangeSelection(base, visibleOrder, id) : toggleSelection(base, id)
    setSelState({ key: keepKey, sel: next })
  }
  // ===== WP-2982 대화 묶음 단위 작업 =====
  /** 대화 단위 읽음 전환 뒤 목록(대화 기준 안 읽음)·펼친 대화(메일별 읽음)를 다시 받는다. */
  const refreshConversations = () => {
    void qc.invalidateQueries({ queryKey: ['mail-messages', accountIdNum] })
    void qc.invalidateQueries({ queryKey: mailMessageKeys.conversationAll() })
  }
  /**
   * 묶음 행 읽음 전환(hover ✉·우클릭·길게 누르기 시트) — 방향은 대화 기준(안 읽은 메일이 있으면 읽음으로), 대상은 대화의 지금 메일함 메일 전부.
   * 대표 메일 한 통의 seen 으로 정하면 대표만 읽은 대화가 「안 읽음으로 표시」로 보여 뜻과 반대로 간다.
   */
  const toggleConversationRead = (m: EmailMessageSummary) => {
    const toSeen = conversationUnread(m)
    // 선택 막대·보관·옮기기와 같은 100통 상한(푼 개수) — 넘으면 알리고 요청·낙관 갱신 없이 그친다.
    const r = withinBulkLimit(expandRow(m))
    if (!r) return
    patchConversationUnread(new Set([m.id]), !toSeen)
    // WP-2982 스냅샷을 바꾸기 전 값을 쥐어 둔다 — 요청이 실패하면 낙관적으로 바꾼 스냅샷이 화면 값으로 남지 않게 되돌린다(applyToggle 과 같은 규칙).
    const prevKept = new Map([[m.id, keptRows?.get(m.id)]])
    if (view.unreadOnly || keptRows?.has(m.id)) putKept(m.id, keptCopy(m, toSeen))
    const bulk = toSeen ? bulkRead : bulkUnread
    bulk.mutate(r.ids, {
      // 한 통이라도 실패하면 사본을 되돌린다 — 사본은 대화 전부가 바뀐 값(대화 기준 안 읽음)이라 일부만 바뀐 대화와 맞지 않는다.
      // 요청 전체가 실패해도(onError) 되돌린다. 목록의 묶음 행은 끝난 뒤 다시 받아(refreshConversations) 서버 값으로 맞춘다.
      onSuccess: (failed) => {
        if (failed.length > 0) restoreKept(prevKept, [m.id])
      },
      onError: () => restoreKept(prevKept, [m.id]),
      onSettled: refreshConversations,
    })
    notifyPartial(r.truncated)
  }
  /**
   * 묶음 행의 보관·옮기기·삭제 — hover 단추와 우클릭 메뉴가 같은 묶음을 쓴다(MessageRow 가 하나로 넘긴다). 대상은 대화의 지금 메일함 메일 전부.
   * 「삭제」는 휴지통으로 옮기기다. 휴지통·별표 보기는 묶지 않으므로 되살리기·완전히 삭제는 없다.
   */
  const conversationMoveActions = (m: EmailMessageSummary, fromRow: number | null = null): MailMoveActions | null => {
    const { avail, targets } = rowMove(m.id)
    if (!(avail.archive || avail.move || avail.trash)) return null
    const run = (target: MailMoveTarget) => {
      const r = withinBulkLimit(expandRow(m))
      if (!r) return
      startMove(r.ids, target, fromRow)
      notifyPartial(r.truncated)
    }
    return {
      avail: { ...avail, restore: false },
      targets,
      onArchive: () => run({ kind: 'ARCHIVE' }),
      onTrash: () => run({ kind: 'TRASH' }),
      onMove: run,
      onRestore: () => {},
    }
  }
  /**
   * 일괄 작업 실행 — 100통 상한을 넘으면 알리고 아무것도 하지 않는다(선택 유지). 실행하면 선택을 푼다.
   * WP-2982 대화로 묶기면 실행 직전에 묶음 행 id 를 그 대화의 지금 메일함 메일 전부로 풀고(expandRowIds) 상한도 푼 개수로 판정한다 —
   * 선택 자체는 보이는 행 id 로 두어 Shift 범위·전체 선택이 그대로 돈다. fn 은 푼 id 와 고른 행 id 를 함께 받는다.
   * 서버가 id 를 잘라 준 묶음이 끼면 실행 뒤 「일부만 처리됩니다」.
   */
  const runBulk = (fn: (ids: number[], rowIds: number[]) => void) => {
    const rowIds = [...liveSel.ids]
    const r = withinBulkLimit(expandForAction(rowIds, grouping, messages))
    if (!r) return
    fn(r.ids, rowIds)
    clearSelectionKeepFocus()
    notifyPartial(r.truncated)
  }
  // 일괄 읽음 — 안 읽은 행만 한 묶음으로 보낸다(낙관 갱신·무효화·실패 토스트는 한 번).
  // WP-2982 묶음 행은 대화에 안 읽은 메일이 있으면(conversation.unread) 그 대화의 지금 메일함 메일 전부를 보낸다 —
  // 목록 행이 아닌 메일(대표 밖)의 읽음 값은 모르므로 대화 기준으로 정하고, 보통 행은 지금처럼 이 메일의 읽음으로 정한다.
  // 100통 상한은 runBulk 의 사전 판정(고른 묶음 전부를 푼 개수)을 쓰지 않고 실제로 보낼 id(sendIds)로 직접 확인한다 —
  // 이미 다 읽은 대화는 보내지 않는데도 푼 개수에 들어가 안 읽은 메일이 적은데 막히는 일을 없앤다.
  const markSelectedRead = () => {
    const rowIds = new Set(liveSel.ids)
    const picked = (messages ?? []).filter((m) => rowIds.has(m.id))
    const groups = picked.filter((m) => isGroupRow(m) && conversationUnread(m))
    const unread = picked.filter((m) => !isGroupRow(m) && !m.seen)
    const { ids: groupIds, truncated } = expandForAction(groups.map((m) => m.id), grouping, messages)
    const sendIds = [...new Set([...unread.map((m) => m.id), ...groupIds])]
    if (!withinBulkLimit({ ids: sendIds })) return
    if (sendIds.length > 0) {
      // 「안 읽은 메일만」 보기·유지 스냅샷 처리는 한 통 읽음(applyToggle)과 같게 — 실패한 통만 이전 값으로 되돌린다.
      // 묶음 행도 같다: 안 그러면 고른 대화가 재조회에서 사라지는데 보통 행은 남는다(keptCopy 가 대화 기준 안 읽음도 내린다).
      const keptTargets = [...unread, ...groups]
      const prevKept = new Map(keptTargets.map((m) => [m.id, keptRows?.get(m.id)]))
      for (const m of keptTargets) if (prevKept.get(m.id) || view.unreadOnly) putKept(m.id, keptCopy(m, true))
      // 묶음 행은 안 읽음 표시가 대화 기준이라 목록 캐시의 conversation.unread 도 바로 내린다.
      if (groups.length > 0) patchConversationUnread(new Set(groups.map((m) => m.id)), false)
      bulkRead.mutate(sendIds, {
        // 실패한 통이 든 행의 사본을 되돌린다 — 묶음 행은 대화 메일 중 하나라도 실패하면(대화 전부 읽음이 아니다), 보통 행은 그 메일이 실패하면.
        onSuccess: (failed) => {
          const bad = new Set(failed)
          restoreKept(prevKept, keptTargets.filter((m) => expandRow(m).ids.some((x) => bad.has(x))).map((m) => m.id))
        },
        onError: () => restoreKept(prevKept, keptTargets.map((m) => m.id)),
        // 묶음을 낙관적으로 고쳤으면 끝난 뒤 서버 값으로 맞춘다(일부 실패·펼친 메일의 읽음).
        onSettled: groups.length > 0 ? refreshConversations : undefined,
      })
    }
    clearSelectionKeepFocus()
    notifyPartial(truncated)
  }
  // Esc 로 선택 해제 — 열린 확인 창·메뉴·드롭다운(이 Esc 는 그것을 닫는 데 쓰인다)·한글 조합·글자 입력칸·select 의 Esc 는 건드리지 않는다.
  // 터치 셸(selectable 아님)에는 처리기를 달지 않는다. 선택도 없고 열린 상세·크게 보기도 없으면 달지 않는다.
  const hasSelection = selectable && liveSel.ids.length > 0
  // WP-2277 크게 보기 — 주소 view=full + 데스크톱 + 메일이 열려 있을 때만(주소가 단일 원천). 켜기·끄기는 replace 이동이고,
  // 지금 history state(열림 마크)를 그대로 넘겨 useHistoryParam 의 마크를 잃지 않는다.
  const fullView = isMailFullView(params, { isMobile, hasMessage: selectedId != null })
  const setFullView = (on: boolean) => setParams(withMailFullView(params, on), { replace: true, state: location.state })
  const setFullViewRef = useLatest(setFullView)
  // 처리기 하나가 가드를 한 번만 통과시키고, 한 Esc 에 하나만 한다 — 크게 보기면 그것만 끄고(WP-2277), 아니면 열린 상세를 닫고(초점 예약), 아니면 선택을 푼다. WP-3022 리뷰: 선택과 상세가 동시에 있을 때는 가장 최근에 연 레이어(상세)를 닫는 것이 맞다 — 선택을 먼저 풀면 고른 걸 다시 고르는 번거움이 생긴다.
  useEffect(() => {
    if (!hasSelection && !fullView && selectedId == null) return
    const onKey = (e: KeyboardEvent) => {
      if (!isPlainEscape(e) || isEscapeForInnerOverlay(e)) return
      // 비모달 답장 도크(mail-compose-dock) 안의 Esc — 도크 고유 동작에 맡긴다. 닫으면 글 쓰는 중에도 상세가 닫힌다(WP-3022 리뷰).
      if ((e.target as HTMLElement | null)?.closest?.('[data-testid="mail-compose-dock"]')) return
      if (isTextEntryTarget(e.target) || e.target instanceof HTMLSelectElement) return
      if (fullView) setFullViewRef.current(false)
      else if (selectedId != null) closeDetailRef.current(selectedId)
      else setSelState({ key: keepKey, sel: EMPTY_MAIL_SELECTION })
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [hasSelection, keepKey, fullView, setFullViewRef, selectedId, closeDetailRef])
  // WP-1341 분류 바꾸기 — 보낸편지함·서버 메일함 보기(AI 배지를 끄는 보기)와 AI 분류가 꺼진 계정에는 없다.
  const changeCategory = useChangeMailCategory(accountIdNum)
  // WP-1742 별표 보기도 없다 — 받은편지함 밖 메일이 섞여 있어 분류(받은편지함 AI 분류)가 뜻이 없는 메일이 있다.
  const categoryEditable = view.kind !== 'sent' && !folderView && !flaggedView && classificationActive
  // 모바일 분류 시트의 대상 메일과 그 메일의 바꾸기 전 분류(상세 ⋯ 메뉴·길게 누르기 시트에서 연다).
  const [categorySheet, setCategorySheet] = useState<{ id: number; current: MailCategoryState } | null>(null)
  // WP-1682 「완전히 삭제」 확인 창의 대상 메일(상세 단추·휴대폰 ⋯ 메뉴가 연다).
  const [permanentDeleteTarget, setPermanentDeleteTarget] = useState<{ id: number; subject: string | null } | null>(null)
  // 같은 틱의 확인 연타 막기 — mutation 의 isPending 은 다시 그린 뒤에야 바뀐다.
  const permanentDeleteBusy = useRef(false)
  // 지금 열린 메일과 그 닫기 — 완전 삭제 응답은 누른 때의 렌더 값을 쥔 콜백으로 오므로, 그 사이 다른 메일을 열었으면 엉뚱한 상세를 닫지 않게
  // 응답 시점의 값을 읽는다(ref 는 이펙트·콜백에서만 — React Compiler 린트).
  // order 는 닫힘 뒤 초점 예약(WP-3019)이 응답 시점의 목록 순서로 받을 행을 고르게 한다.
  // focusAfterDetailClose·focusAfterRowAction 은 렌더마다 새로 만들어지므로(최신 보기 키를 쥔다) 매 렌더 갱신하는 useLatest 로 쥔다.
  const liveDetailRef = useLatest({ selectedId, close: mailParam.close, order: visibleOrder, focusAfterDetailClose, focusAfterRowAction })
  // WP-3560 「삭제」를 누른 때의 목록 순서 — 메일 변경 알림의 재조회가 응답보다 먼저 행을 빼면 응답 시점 순서로는 이웃을 못 찾는다.
  const permanentDeleteOrder = useRef<readonly number[]>([])
  // WP-3560 목록 행 메뉴로 연 「완전히 삭제」의 초점 — fromRow 는 그 행, rowId 는 확인 창이 닫힐 때 받을 행(취소·실패면 그 행, 지워지면 이웃 행).
  // 메뉴가 닫히며 초점을 잃은 뒤 창이 열려 창의 기본 복원은 돌려줄 곳을 모른다. 상세 단추로 열었으면 null(기본 복원에 맡긴다).
  const rowDeleteFocus = useRef<{ fromRow: number; rowId: number | null } | null>(null)
  // 지워지면 옮기기처럼 열린 상세를 닫고(지금도 그 메일이 열려 있을 때만) 유지 스냅샷에서도 빼 행이 되살아나지 않게 한다.
  const permanentDelete = usePermanentDeleteMail(accountIdNum, {
    onDeleted: (id) => {
      const live = liveDetailRef.current
      // WP-3019 실제로 닫혔을 때만, 응답 시점의 보기 키로 예약한다(누른 때 키면 그 사이 검색 변경에 버려진다).
      const order = live.order.includes(id) ? live.order : permanentDeleteOrder.current
      const detailClosed = live.selectedId === id && live.close()
      if (detailClosed) live.focusAfterDetailClose(order, id, true)
      if (rowDeleteFocus.current?.fromRow === id) {
        const rowId = pickCloseFocusRowId(order, id, true)
        rowDeleteFocus.current = { fromRow: id, rowId }
        // 처리 중에 확인 창을 이미 닫았으면 창의 닫힘이 다시 오지 않으므로 여기서도 예약한다.
        if (!detailClosed) live.focusAfterRowAction(rowId, id)
      }
      setErasedIds((s) => new Set(s).add(id))
      dropKept([id])
    },
  })
  const confirmPermanentDelete = () => {
    const target = permanentDeleteTarget
    if (!target || accountIdNum == null || permanentDeleteBusy.current) return
    permanentDeleteBusy.current = true
    permanentDeleteOrder.current = visibleOrder
    permanentDelete.mutate(target.id, {
      // 결과(성공·실패 토스트)가 나올 때까지 확인 창을 열어 두고 끝나면 닫는다.
      onSettled: () => {
        permanentDeleteBusy.current = false
        setPermanentDeleteTarget(null)
      },
    })
  }
  // WP-3560 목록 행만 fromRow 를 넘겨 초점을 예약한다(읽기 창 단추는 넘기지 않는다).
  const moveActionsFor = (id: number, fromRow: number | null = null): MailMoveActions | null => {
    const { avail, targets } = rowMove(id)
    return avail.archive || avail.move || avail.trash || avail.restore
      ? {
          avail,
          targets,
          onArchive: () => startMove([id], { kind: 'ARCHIVE' }, fromRow),
          onTrash: () => startMove([id], { kind: 'TRASH' }, fromRow),
          onMove: (t) => startMove([id], t, fromRow),
          // WP-1681 되살리기도 같은 이동 대기열 — 실행 취소 토스트가 닫힐 때 RESTORE 로 나간다.
          onRestore: () => startMove([id], { kind: 'RESTORE' }, fromRow),
          // WP-1682 휴지통 보기에서만 — 미지원 서버면 꺼지고, 처리 중엔 연타를 막는다.
          permanentDelete: avail.restore
            ? {
                state: permanentDeleteButton,
                pending: permanentDelete.isPending,
                onRequest: (subject) => {
                  rowDeleteFocus.current = fromRow == null ? null : { fromRow, rowId: fromRow }
                  setPermanentDeleteTarget({ id, subject })
                },
              }
            : undefined,
        }
      : null
  }
  // 본문 보충(running)이 끝나는 순간 목록을 다시 불러와 snippet 등을 갱신.
  const prevRunning = useRef(false)
  useEffect(() => {
    const running = syncStatus.data?.running ?? false
    if (prevRunning.current && !running) {
      qc.invalidateQueries({ queryKey: ['mail-messages', accountIdNum] })
    }
    prevRunning.current = running
  }, [syncStatus.data?.running, accountIdNum, qc])

  // 현재 계정 객체 — 이메일 주소·AI 활성화 여부·마지막 동기화 시각에 사용.
  const currentAccount = accounts?.find((a) => a.id === accountIdNum)
  // 본인 이메일 주소 — 화면 컨텍스트와 전체답장(자신을 수신자에서 제외)이 같은 원시값을 쓴다.
  const accountEmail = currentAccount?.emailAddress ?? null
  // 현재 계정의 AI 사용 여부 — 요약 스트립 표시 여부에 사용.
  const aiEnabled = currentAccount?.aiEnabled ?? false

  // WP-187 모바일: hover 대신 길게 누르기 → 작업 시트(채팅과 같은 패턴). 행에는 data-message-id 가 있다.
  // 훅이므로 !accountId 조기 return 보다 앞에 둔다.
  const aiAvailable = useAiAvailable()
  const sheetMessages = messages ?? EMPTY_MESSAGES
  const sheet = useMessageSheet(sheetMessages)
  const longPress = useMessageListLongPress(touchShell, (id) => sheetMessages.some((m) => m.id === id), sheet.show)
  // WP-3280 창 렌더링이 아직 재지 않은 행의 어림 높이 — 배지 줄 조건은 MessageRow 와 같다(틀려도 그려지면 잰 값으로 바뀐다).
  const pendingVisible = view.kind !== 'sent' && !folderView && !flaggedView && classificationActive
  const activeCategory = view.activeCategory
  // WP-1742 별표 보기는 받은편지함 메일에만 AI 배지 — 보관·내 메일함 메일의 분류 배지를 누르면 그 메일이 없는 받은편지함 분류 보기로 간다(WP-961 과 같은 까닭).
  const aiSignalsFor = useCallback((m: EmailMessageSummary) => !folderView && (!flaggedView || m.folderRole === 'INBOX'), [folderView, flaggedView])
  const estimateRow = useCallback(
    (m: EmailMessageSummary) =>
      estimateMailRowHeight({
        hasSnippet: !!m.snippet,
        badges: mailRowBadges(m, { aiSignalsVisible: aiSignalsFor(m), viewCategory: activeCategory, pendingVisible }),
      }),
    [aiSignalsFor, activeCategory, pendingVisible],
  )
  // 답장·전달·AI 이슈 초안은 본문이 필요하다 — 상세를 받아 기존 핸들러로 넘긴다. 상세 조회는 읽음 처리하지 않으므로(WP-214)
  // 안 읽은 메일이면 여는 것과 같이 읽음 요청을 따로 보낸다(F21 — 목록·안 읽은 수·홈 요약 갱신은 applyToggle 이 맡는다).
  // 실패는 다른 메일 작업과 같이 토스트로 알린다(시트는 이미 닫혀 있다).
  const withDetail = async (m: EmailMessageSummary, fn: (d: EmailMessageDetail) => void) => {
    let d: EmailMessageDetail
    try {
      d = await qc.fetchQuery({ queryKey: mailMessageKeys.detail(m.id), queryFn: () => getMessage(m.id) })
    } catch (e) {
      handleApiError(e, '메일을 불러오지 못했습니다')
      return
    }
    if (!m.seen) applyToggle(m.id, true)
    fn(d)
  }
  /**
   * WP-1730 데스크톱 행 우클릭 메뉴의 메일 동작 — 답장류는 시트와 같은 withDetail 경로(상세 받기·안 읽은 메일 읽음 처리·실패 토스트),
   * 분류 바꾸기는 시트와 같은 조건(categoryEditable)에서 행의 분류를 바꾸기 전 값으로 넘긴다.
   * 행은 이 함수를 감싼 만드는 함수만 받아 메뉴가 열렸을 때만 부른다 — 그래서 링크 대상도 여기서 바로 값으로 만든다.
   */
  const rowMenuHandlers = (accountId: number, m: EmailMessageSummary): MailRowMenuHandlers => ({
    linkTarget: mailShareTarget(accountId, m),
    // 상태만 뒤집는다 — 행 hover ✉ 단추와 같은 동작(열린 상세는 그대로 둔다, WP-214).
    // WP-2982 묶음 행은 대화 메일 전부를 대화 기준 방향으로.
    onToggleRead: () => (isGroupRow(m) ? toggleConversationRead(m) : toggleRow(m)),
    // WP-2982 대화 묶음 메뉴에서만 보인다 — 대표 메일 한 통의 별표(행의 별과 같다).
    onToggleFlag: () => toggleFlagFromView(m.id, !m.flagged),
    onReply: () => void withDetail(m, onReply),
    onReplyAll: () => void withDetail(m, onReplyAll),
    onForward: () => void withDetail(m, onForward),
    onChangeCategory: categoryEditable ? (c) => void changeCategory(m.id, c, toCategoryState(m)) : null,
  })
  // 시트 작업 — 첫 항목(읽음 전환)이 primary.
  const sheetActions = (m: EmailMessageSummary): MessageSheetAction[] => {
    // WP-1742 별표 보기는 이 메일의 원래 메일함으로 판정한다(rowMove).
    const avail = rowMove(m.id).avail
    // WP-2982 대화 묶음 행 — 우클릭 메뉴와 같은 다섯 동작만(답장류·링크·AI·분류 없음). 대상은 대화의 지금 메일함 메일 전부, 별표는 대표 한 통.
    if (isGroupRow(m)) {
      const conv = conversationMoveActions(m)
      const seen = !conversationUnread(m)
      return [
        { key: 'toggle-read', label: toggleReadLabel(seen), icon: seen ? <Mail /> : <MailOpen />, primary: true, onSelect: () => toggleConversationRead(m) },
        { key: 'star', label: m.flagged ? '별표 해제' : '별표', icon: <Star />, onSelect: () => toggleFlagFromView(m.id, !m.flagged) },
        ...(conv?.avail.archive ? [{ key: 'archive', label: '보관', icon: <Archive />, onSelect: conv.onArchive }] : []),
        ...(conv?.avail.move
          ? [{
              key: 'move',
              label: '옮기기',
              icon: <FolderInput />,
              onSelect: () => {
                // 100통 상한(푼 개수) — 넘으면 메일함 고르기 시트를 열지 않고 알린다(보관·삭제와 같은 판정).
                const r = withinBulkLimit(expandRow(m))
                if (r) setMoveSheet({ ids: r.ids, partial: r.truncated })
              },
            }]
          : []),
        ...(conv?.avail.trash ? [{ key: 'trash', label: '삭제', icon: <Trash2 />, destructive: true, onSelect: conv.onTrash }] : []),
      ]
    }
    return [
    {
      key: 'toggle-read',
      label: toggleReadLabel(m.seen),
      icon: m.seen ? <Mail /> : <MailOpen />,
      primary: true,
      onSelect: () => toggleRow(m),
    },
    { key: 'reply', label: '답장', icon: <Reply />, onSelect: () => void withDetail(m, onReply) },
    { key: 'forward', label: '전달', icon: <Forward />, onSelect: () => void withDetail(m, onForward) },
    // 링크(WP-1236) — 이 메일의 앱 링크. 메일은 계정 주인만 열 수 있어 남에게 보내면 「볼 수 없는 메일」로 보인다(나중에 내가 다시 찾기용).
    ...(accountIdNum != null ? rowLinkActions(mailShareTarget(accountIdNum, m)) : []),
    ...(aiAvailable && aiEnabled
      ? [
          {
            key: 'ai-issue',
            label: 'AI 이슈 초안',
            icon: <AiIcon />,
            onSelect: () => void withDetail(m, onAiIssue),
          },
        ]
      : []),
    // WP-962 보관·옮기기·삭제 — 옮기기는 메일함 고르기 시트를 연다. 삭제는 파괴적 항목이라 맨 아래.
    ...(avail.archive ? [{ key: 'archive', label: '보관', icon: <Archive />, onSelect: () => startMove([m.id], { kind: 'ARCHIVE' }) }] : []),
    ...(avail.move ? [{ key: 'move', label: '옮기기', icon: <FolderInput />, onSelect: () => setMoveSheet({ ids: [m.id], partial: false }) }] : []),
    // WP-1341 분류 바꾸기 — 분류 시트를 연다(목록 행의 분류 상태가 바꾸기 전 값).
    ...(categoryEditable
      ? [{
          key: 'category',
          label: '분류 바꾸기',
          icon: <Tag />,
          onSelect: () => setCategorySheet({ id: m.id, current: toCategoryState(m) }),
        }]
      : []),
    ...(avail.trash
      ? [{ key: 'trash', label: '삭제', icon: <Trash2 />, destructive: true, onSelect: () => startMove([m.id], { kind: 'TRASH' }) }]
      : []),
    // WP-1681 휴지통 보기 — 보관·옮기기·삭제 대신 되살리기 하나.
    ...(avail.restore
      ? [{ key: 'restore', label: '되살리기', icon: <ArchiveRestore />, onSelect: () => startMove([m.id], { kind: 'RESTORE' }) }]
      : []),
    ]
  }

  // WP-54: 메일함 화면 컨텍스트 — 계정·폴더·필터 + 열린 메일(목록 행 요약으로 라벨 구성).
  // 훅이므로 아래 !accountId 조기 return 보다 앞에 둔다. 목록에 없는 메일(딥링크 등)은 focus 없이 scope 만 싣는다.
  // 모바일에서 본문이 열리면 목록 헤더(폴더명·🔍·☰·🔔)·동기화 줄 대신 상세 헤더 한 줄만 둔다(U1-1).
  const showListChrome = !(isMobile && selectedId != null)
  useMailScreenContext({
    accountId: accountIdNum ?? null,
    accountEmail,
    folder: folderParam,
    // WP-961 서버 메일함 보기 — 경로 이름(보관·프로젝트 › 견적 — 사이드바 구역 이름 「내 메일함」은 넣지 않는다, WP-979). 메일함 목록 전이면 이름 없이 「메일함」(받은편지함으로 싣지 않게).
    serverFolder: folderView ? (currentFolder ? mailBreadcrumbText(view) : '메일함') : null,
    // WP-1742 별표 모아 보기 — 받은편지함이 아니라 모든 메일함의 별표 메일(list_mail flagged)이라고 싣는다.
    flagged: flaggedView,
    q: search,
    category: view.apiCategory || null,
    needsReply: view.kind === 'needsReply',
    count: messages?.length,
    selected: selectedSummary,
  })

  // 답장 draft 생성(조립은 모듈 함수 buildReplyDraft).
  const buildReply = (detail: EmailMessageDetail, all: boolean) =>
    buildReplyDraft(detail, all, accountIdNum as number, accountEmail ?? '')
  // 답장·전체 답장·전달은 새 작성이라 작성 방식 기본값(읽기 창·우측 하단·새 창, WP-1744)대로 연다.
  function onReply(d: EmailMessageDetail) { openCompose(buildReply(d, false), { placement: 'default' }) }
  function onReplyAll(d: EmailMessageDetail) { openCompose(buildReply(d, true), { placement: 'default' }) }
  function onForward(d: EmailMessageDetail) {
    const quote = buildQuote(d, 'forward')
    // 원본 첨부를 칩으로 미리 넣는다(WP-574). 인용문이 cid 로 다시 붙이는 본문 이미지는 빼 같은 그림이 두 번 붙지 않게 한다.
    const inlined = new Set(quote.inlineImages.map((i) => i.attachment.id))
    openCompose({
      mode: 'forward',
      accountId: accountIdNum as number,
      to: [], cc: [], bcc: [],
      subject: withPrefix('Fwd:', confidentialDisplaySubject(d.subject ?? '', !!d.confidential)),
      ...(d.confidential ? { confidential: true } : {}),
      initialHtml: '',
      quote,
      attachments: forwardAttachments(d.attachments ?? [], inlined),
      inReplyToMessageId: null,
      // 전달은 답장 대상이 없어 원본 id 를 따로 둔다 — 임시저장을 다시 열 때 인용문을 다시 만든다(WP-577).
      sourceMessageId: d.id,
    }, { placement: 'default' })
  }
  // AI 답장 초안 — 인용문은 buildReply 가 이미 담은 것을 승계하고, 초안 본문만 얹는다.
  // WP-3018: 응답 시점에 지금 보는 메일을 읽으려 최신 값 ref 로 둔다(클로저는 요청 시작 때 값에 묶인다).
  const selectedIdRef = useLatest(selectedId)
  // WP-3018: 메일 화면을 떠난 뒤 온 응답이 다른 화면 위에 작성창을 열지 않게, 이 화면이 떠 있는지 쥔다(최신 값 ref 는 떠난 뒤에도 마지막 값을 쥔다).
  const mountedRef = useRef(false)
  // WP-3018 리뷰 후속: 이슈 초안 「열기」 토스트를 띄운 메일 — 그 토스트는 이 화면의 상태만 바꾸므로 화면을 떠나면 눌러도 아무 일이 없어 떠날 때 닫는다.
  const issueToastMailIdsRef = useRef(new Set<number>())
  useEffect(() => {
    mountedRef.current = true
    const issueToastMailIds = issueToastMailIdsRef.current
    return () => {
      mountedRef.current = false
      for (const id of issueToastMailIds) dismissIssueDraftToasts(id)
      issueToastMailIds.clear()
    }
  }, [])
  // WP-3018 리뷰 후속: 작성창이 열려 있는지 응답 시점에 읽는다.
  const composeOpenRef = useLatest(openComposeDraft != null)
  async function onAiReplyDraft(d: EmailMessageDetail) {
    const base = buildReply(d, false)
    try {
      const { draftBody } = await replyDraft.mutateAsync(d.id)
      // draftBody 는 plain text — 새 메일 AI 초안(WP-576)과 같은 변환으로 escape 후 문단 HTML 로 넣는다(HTML 주입 방지).
      // AI 응답을 기다린 뒤 열려 클릭의 사용자 활성화가 지났다 — 새 창 기본값이어도 팝업이 막히므로 우측 하단으로 연다(읽기 창은 그대로, WP-1744).
      const init = { ...base, initialHtml: plainTextToMailHtml(draftBody) }
      // WP-3018: 다른 메일(또는 상세 닫힘·메일 화면을 떠남)을 보는 동안 온 초안은 작성창을 불쑥 열지 않고 토스트의 「열기」로 알린다 — 결과를 잃지 않으면서 지금 화면을 건드리지 않게.
      // 리뷰 후속: 같은 메일이어도 이미 다른 작성창(직접 연 답장 등)이 열려 있으면 덮지 않고 토스트로 보낸다.
      if (mountedRef.current && selectedIdRef.current === d.id && !composeOpenRef.current) {
        openCompose(init, { placement: 'default-inline' })
      } else {
        notifyDraftReady(d, '답장', () => openCompose(init, { placement: 'default-inline' }))
      }
    } catch {
      /* 토스트는 훅 onError 가 처리 */
    }
  }
  // #520 AI 이슈 생성 — 모달을 열고 AI 초안을 로드해 사전채움.
  // WP-3018: 응답 시점에 열린 이슈 대화상자를 읽으려 최신 값 ref 로 둔다(클로저는 요청 시작 때 값에 묶인다).
  const issueDialogRef = useLatest(issueDialog)
  // WP-3018 리뷰 후속: 메일별 최신 이슈 초안 요청 순번 — 같은 메일에서 다시 시작했거나 이슈를 만든 뒤에는 옛 요청의 응답·「열기」가
  // 새 초안이나 만든 이슈를 덮지 않게(중복 이슈 방지) 최신 요청의 것만 쓴다. 이슈를 만들면 순번을 올려 남은 요청을 모두 낡게 한다.
  const issueReqSeqRef = useRef({ next: 0, latest: new Map<number, number>() })
  function bumpIssueRequest(messageId: number): number {
    const seq = ++issueReqSeqRef.current.next
    issueReqSeqRef.current.latest.set(messageId, seq)
    // 그 메일의 낡은 「열기」 토스트는 눌러도 열지 않으므로 함께 닫는다.
    dismissIssueDraftToasts(messageId)
    return seq
  }
  /** 이슈 만들기 창을 닫는다 — 닫은 창의 초안은 버린다. 다시 열면 새로 받으므로 메일 id 별 초안이 세션 내내 쌓이지 않게. */
  function closeIssueDialog(messageId: number) {
    setDraftsById((m) => withoutDraft(m, messageId))
    setIssueDialog(null)
  }
  function onAiIssue(d: EmailMessageDetail) {
    // 이 메일의 지난 초안은 지우고 새로 받는다(다른 메일의 초안은 그대로).
    setDraftsById((m) => withoutDraft(m, d.id))
    setIssueDialog({ messageId: d.id, subject: d.subject ?? '' })
    void requestIssueDraft(d)
  }
  /** 실패 안내의 「다시 시도」(WP-3453) — 창은 그대로 두고 안내를 「부르는 중」으로 바꿔 다시 받는다. */
  function retryIssueDraft() {
    if (!issueDialog?.draftFailure) return
    setIssueDialog({ ...issueDialog, draftFailure: { ...issueDialog.draftFailure, retrying: true } })
    void requestIssueDraft(issueDialog.draftFailure.mail)
  }
  /** 이슈 초안을 받아 열린 창을 채운다 — 처음 요청과 다시 시도가 함께 쓴다. */
  async function requestIssueDraft(d: EmailMessageDetail) {
    const seq = bumpIssueRequest(d.id)
    const isLatest = () => issueReqSeqRef.current.latest.get(d.id) === seq
    try {
      const draft = await issueDraft.mutateAsync(d.id)
      if (!isLatest()) return
      // WP-3018: 그 메일의 대화상자가 열려 있을 때만 채운다. 닫은 뒤(또는 다른 메일 대화상자를 연 동안) 온 초안은 쌓아 두지 않고,
      // 답장 초안과 같게 「열기」 토스트로 알린다 — 기다린 결과를 잃지 않게. 메일 화면을 떠났으면 열 대화상자가 없어 버린다.
      if (issueDialogRef.current?.messageId === d.id) {
        setDraftsById((m) => withDraft(m, d.id, draft))
      } else if (mountedRef.current) {
        // 지금 떠 있는 토스트 id 종류 — 안내를 다시 띄울 때 번갈아 쓴다(누른 토스트의 id 는 누른 뒤 닫히므로 같은 id 로 다시 띄우면 곧 사라진다).
        let shown: 'ready' | 'guide' = 'ready'
        const open = () => {
          if (!mountedRef.current || !isLatest()) return
          const other = issueDialogRef.current
          // 리뷰 후속: 다른 메일의 이슈 만들기 창이 열려 있으면 쓰던 편집을 지우지 않게 바꾸지 않고, 닫은 뒤 다시 열 수 있게 알린다.
          if (other && other.messageId !== d.id) {
            toast(`「${mailDisplaySubject(d)}」 메일의 AI 이슈 초안 — 열려 있는 이슈 만들기 창을 닫은 뒤 다시 「열기」를 눌러 주세요`, {
              id: issueDraftToastId(d.id, (shown = shown === 'ready' ? 'guide' : 'ready')),
              duration: DRAFT_READY_TOAST_MS,
              action: { label: '열기', onClick: open },
            })
            return
          }
          setDraftsById((m) => withDraft(m, d.id, draft))
          setIssueDialog({ messageId: d.id, subject: d.subject ?? '' })
        }
        notifyDraftReady(d, '이슈', open, issueDraftToastId(d.id))
        issueToastMailIdsRef.current.add(d.id)
      }
    } catch (error) {
      // 토스트는 훅 onError 가 처리. 창에는 실패를 남겨 「작성 중」에 멈추지 않게 한다(WP-3453) — 옛 요청·다른 메일의 창은 건드리지 않는다.
      if (!isLatest()) return
      setIssueDialog((cur) => (cur?.messageId === d.id ? { ...cur, draftFailure: { error, retrying: false, mail: d } } : cur))
    }
  }
  // accountId 미지정 → 첫 계정으로 이동. 계정이 없으면 안내.
  if (!accountId) {
    // WP-3473 끊김을 읽는 status — 로딩 → 끊김으로 바뀌어도 같은 노드가 남게 두 갈래를 같은 자리에서 감싼다.
    const withStatus = (content: ReactNode) => (
      <>
        <MailPausedStatus />
        {content}
      </>
    )
    // WP-1761: 목록을 못 받았을 땐 「연결된 계정 없음」으로 오해하지 않게 공용 실패 안내 + 다시 시도(실패 분기가 로딩보다 먼저인 이유는 위 주석).
    // 끊겨 받지 못한 것(WP-3473)도 같은 안내로 — 실패 ↔ 끊김이 같은 요소라 단추·초점이 이어진다.
    if (accountsFailed || accountsInterrupted) {
      // 숨은 h1(데스크톱)은 안내와 같은 부모 안에 둔다 — LoadErrorState 가 성공 뒤 초점을 부모 영역 안에서 옮기기 때문.
      const errorState = (
        <LoadErrorState
          title={accountsInterrupted ? LIST_PAUSED_LABEL : '메일 계정을 불러오지 못했습니다'}
          description={accountsInterrupted ? MAIL_PAUSED_DESCRIPTION : undefined}
          queries={[accountsQuery]}
          {...(accountsInterrupted ? undefined : accountsErrorProps)}
          paused={accountsPaused}
          muted={accountsInterrupted}
          testId="mail-accounts-error"
          className="flex-1"
        />
      )
      if (isMobile) {
        // 모바일: 탭 루트 헤더(「메일」)는 유지, ☰ 는 계정이 없어 시트에 볼 게 없으니 숨긴다.
        return withStatus(
          <Page>
            <Page.Header title="메일" mobileHideSheetTrigger />
            {errorState}
          </Page>,
        )
      }
      return withStatus(
        <div className="flex flex-1 flex-col">
          {/* 헤더가 없어 화면 이름을 숨은 h1 로 둔다(WP-816 과 동일). */}
          <h1 className="sr-only">메일</h1>
          {errorState}
        </div>,
      )
    }
    if (accountsLoading) {
      return withStatus(<div className="p-6 text-sm text-muted-foreground">불러오는 중…</div>)
    }
    if (accounts && accounts.length > 0) {
      // WP-2394: 할 일 화면 주소(?folder=todos, 회신 대기 지연 알림)는 탭까지 이어 붙여 옮긴다
      return <Navigate to={mailRootRedirect(accounts[0].id, params)} replace />
    }
    if (isMobile) {
      // 모바일(U1-4): 탭 루트 헤더("메일" + 🔔)는 유지하고, 알림 빈 상태와 같은 공용 빈 화면(U3-R11) + 44pt 주 버튼.
      // 헤더가 사라지면 탭 루트인데도 제목·알림 진입점이 없는 빈 화면이 된다.
      // ☰ 는 숨긴다(U3-R12) — 계정이 없으면 시트(폴더 목록)에 볼 것이 없다.
      return (
        <Page>
          <Page.Header title="메일" mobileHideSheetTrigger />
          <MobileEmptyState
            data-testid="mail-empty-accounts"
            className="flex-1"
            icon={Mail}
            title={MAIL_NO_ACCOUNT_TITLE}
            description="메일 계정을 연결하면 받은편지함을 여기서 볼 수 있습니다."
            action={
              <Button asChild className="h-11 px-5" data-testid="mail-connect-account">
                <Link to="/settings/mail">{MAIL_CONNECT_ACCOUNT_LABEL}</Link>
              </Button>
            }
          />
        </Page>
      )
    }
    // WP-2461: 데스크톱도 §B 규격 공용 EmptyState — 모바일과 같은 제목·설명·CTA 문구로 갈아 끼운다.
    // h-full 로 본문 영역 높이를 채워 안쪽을 가운데 정렬한다(래퍼를 두면 높이를 못 물려받아 위에 붙는다).
    return (
      <EmptyState
        testId="mail-empty-accounts"
        className="h-full justify-center gap-3 px-8 py-16"
        leading={<h1 className="sr-only">메일</h1>}
        icon={Mail}
        grouped
        title={MAIL_NO_ACCOUNT_TITLE}
        description="메일 계정을 연결하면 받은편지함을 여기서 볼 수 있습니다."
        action={
          <Button asChild data-testid="mail-connect-account">
            <Link to="/settings/mail">{MAIL_CONNECT_ACCOUNT_LABEL}</Link>
          </Button>
        }
      />
    )
  }

  return (
    <Page>
      {/* WP-2541 선택 개수 낭독 — 막대 밖에 늘 마운트한다(막대와 함께 생기는 영역은 낭독되지 않는다, WP-2065 와 같은 방식). */}
      <ResultStatus conditionKey={String(liveSel.ids.length)} ready text={bulkSelectionAnnouncement(liveSel.ids.length)} testId="mail-bulk-status" />
      {/* WP-3473 첫 목록·메일함 목록·계정 목록(사이드바)·연 메일(WP-3491)의 끊김을 읽기 도구에 한 번 알린다 — 실제로 멈춘 동안만. 처음부터 붙어 있는 이 노드가 읽고,
          그동안 서버 메일함의 빈 상태(mail-box-empty)·메일함 목록 안내와 사이드바는 따로 읽지 않는다(새로 붙는 status 는 안 읽힐 수 있고, 두 번 읽지 않게).
          목록 칸 밖에 둔다 — 좁은 창에서 메일을 열면 목록 칸이 숨어(display:none) 안의 status 는 읽히지 않는다. */}
      <MailPausedStatus paused={listFirstPaused || foldersPaused || pausedWithoutData(openedDetail) || pausedAfterFailure(openedDetail) || (listBannerShown && listRetryPaused)} />
      {/* 전폭 헤더 — 폴더명(경로). 검색·동기화 상태는 목록 위 FilterLine 이 맡는다(WP-1355). */}
      {showListChrome && (
        // 크게 보기에서도 헤더는 숨기지 않는다 — 이 h-14 줄이 화면 위 가운데 떠 있는 AI·검색 단추 자리를 받치고(숨기면 단추가 메일 제목을 덮는다)
        // 데스크톱 sr-only h1 도 여기 있어서다. 넓히는 것은 가로(트리·목록)만.
        <Page.Header
          // 모바일은 「현재 이름」 한 줄(§B-1 「모바일 헤더」), 데스크톱은 제목 자리에 경로(공용 Breadcrumb, WP-979).
          title={isMobile ? view.title : undefined}
          srTitle={isMobile ? undefined : view.title}
          leadingGrow={!isMobile}
          leading={
            <>
              {/* WP-1742 별표 보기는 경로가 「별표」 한 칸이라 접을 일이 없다 — 남는 폭을 차지하지 않게(flex-none) 해 「모든 메일함」이 제목 바로 옆에 붙는다. */}
              <Breadcrumb
                items={crumbItems}
                aria-label="메일함 경로"
                data-testid="mail-breadcrumb"
                className={flaggedView && !isMobile ? 'flex-none' : undefined}
              />
              {/* WP-1742 별표 보기는 한 메일함이 아니라 모든 메일함의 별표 메일이다 — 제목 옆에 범위를 적는다(데스크톱만, 모바일은 제목 한 줄). */}
              {flaggedView && !isMobile && (
                <span data-testid="mail-flagged-scope" className="shrink-0 text-xs text-muted-foreground">모든 메일함</span>
              )}
            </>
          }
        />
      )}
      {/* 본문 — 목록·상세 마스터-디테일이라 스크롤·여백은 각 칸이 소유(padded=false), 행은 px-4 페이지 여백. */}
      <Page.Body padded={false}>
        {/* 목록 (마스터) — 좁은 화면 + 선택 시 숨김 */}
        {/* 데스크톱은 목록 칸 오른쪽 경계를 끌어 폭을 바꾼다(WP-2268) — 폭·최대 폭은 MailListFrame 이 소유 */}
        <MailListFrame
          className={cn(fullView ? 'hidden' : selectedId != null && 'hidden lg:flex')}
          data-testid="mail-list"
        >
          {/* 스크린리더 헤딩 탐색용 숨은 구역 헤딩(WP-1889) — 목록 칸을 헤딩으로 건너뛸 수 있게 한다 */}
          <h2 className="sr-only">메일 목록</h2>
          {/* 목록 위 필터 줄(WP-1355) — [▽ 제목·보낸사람] [↻ 동기화 상태] ···· [안 읽은 메일만] [모두 읽음] (받은편지함만 컨트롤).
              서버 메일함 보기(WP-961)도 INBOX 로 해석되지만 계정 동기화 대신 상태 줄이 가져오기를 맡아 동기화 버튼·시각은 뺀다.
              보일 것이 없는 슬롯은 undefined 로 넘긴다(FilterLine 슬롯 계약). 줄 폭이 좁으면(목록 칸 448px) 키워드 줄 + 컨트롤 줄로 쌓인다. */}
          {showListChrome && (
            <FilterLine
              wrap
              data-testid="mail-filter-line"
              className="border-b px-4 py-2"
              keyword={
                <FilterInput
                  placeholder="제목·보낸사람"
                  aria-label="메일 필터: 제목·보낸사람"
                  value={searchDraft}
                  onChange={setSearchDraft}
                  inputTestId="mail-search"
                />
              }
              chips={
                showSyncControls ? (
                  <MailSyncControls
                    onSync={() => accountIdNum != null && sync.mutate(accountIdNum)}
                    busy={syncBusy}
                    lastSyncedAt={currentAccount?.lastSyncedAt}
                    progress={syncProgress}
                  />
                ) : undefined
              }
              end={
                showListActions ? (
                  <MailListActions
                    showUnreadToggle={view.unreadToggleVisible}
                    unreadOnly={view.unreadOnly}
                    onToggleUnread={() => {
                      const next = new URLSearchParams(params)
                      if (view.unreadOnly) next.delete('unread')
                      else next.set('unread', 'true')
                      setParams(next, listFilterNavigation(params, location.state))
                    }}
                    showMarkAll={showMarkAll}
                    markAllDisabled={markAllKnownZero || markAll.isPending}
                    onMarkAll={() => void startMarkAll()}
                  />
                ) : undefined
              }
            />
          )}
          {/* WP-2769 검색·보기 조건이 바뀌어 목록이 다시 그려지면 건수(0건이면 없음)를 스크린리더에 알린다 — 시각 사용자는 목록이
              바로 바뀌지만 보조기기 사용자는 결과가 바뀐 줄 모른다. 첫 진입·조회 중·조회 실패에는 알리지 않는다(ResultStatus 규칙).
              조건 키에 view.key 를 그대로 넣지 않는다 — 첫 진입에 분류 사용 여부가 정해지며 보기(업무→받은편지함)가 바뀌어 첫 진입이 안내돼 버린다.
              대신 사용자가 보기를 옮긴 횟수(viewMoves, WP-3417 — 메일함·분류·안 읽은 메일만 토글)를 넣는다. */}
          {/* 지금 건수가 전부가 아닌 경우 — 다음 페이지 또는 더 오래된 서버 메일함이 남음(「N건 이상」) */}
          <ResultStatus
            conditionKey={resultKey}
            announceInitial={announceFirst}
            ready={!listLoading && !listPending && !listFailed && !listFetching}
            firstFill={firstResultFill}
            text={resultText}
            testId="mail-list-result-status"
          />
          {/* WP-1682 휴지통 보기 — 메일함 상태 줄 위에 「휴지통 비우기」 줄(서버 휴지통 수·진행 + 단추). */}
          {folderView && currentFolder?.role === 'TRASH' && accountIdNum != null && (
            <MailTrashEmptyRow accountId={accountIdNum} folder={currentFolder} listEmpty={(messages?.length ?? 0) === 0} />
          )}
          {folderState && (
            // WP-961 서버 메일함 상태 줄 — 가져온 기간·시각 + 새로 고침 + 더 가져오기. 목록이 비어 있어도 보인다.
            <MailFolderStatusRow
              folder={currentFolder}
              state={folderState}
              olderSyncing={olderSyncing}
              onRefresh={() => currentFolder && runFolderSync({ folderId: currentFolder.id, older: false, mailListQueryKey, waitForTrashCount: currentFolder.role === 'TRASH' })}
              onFetchOlder={fetchOlder}
            />
          )}
          {folderView && failedWithoutData(foldersQuery) && (
            // 메일함 목록 첫 조회 실패는 상태 줄만으로 재시도할 수 없으므로 명시적 복구 동작을 함께 둔다.
            // 끊긴 채 다시 시도하면(WP-3473) 같은 요소가 끊김을 말해 단추·초점이 이어진다. 끊김은 위 MailPausedStatus 가 읽으므로 silent.
            <LoadErrorState
              title={foldersInterrupted ? LIST_PAUSED_LABEL : '메일함 목록을 불러오지 못했습니다'}
              queries={[foldersQuery]}
              {...(foldersInterrupted ? undefined : foldersErrorProps)}
              paused={foldersPaused}
              muted={foldersInterrupted}
              silent={foldersInterrupted}
              testId="mail-box-folders-error"
              variant="inline"
              className="px-4 py-3"
            />
          )}
          {!folderEmpty && !listUnavailable && (listLoading || (folderView && listPending)) ? (
            <div className="p-6 text-sm text-muted-foreground">불러오는 중…</div>
          ) : !folderEmpty && listUnavailable ? (
            // 데이터 없이 첫 조회에 실패했거나 끊겼을 때만 본문 자리 block 안내 — 다시 부르는 중에도 안내·초점을 유지한다(WP-1908).
            // 실패 ↔ 끊김(WP-3473)이 같은 요소로 남아야 단추·초점이 이어지므로 하나로 그린다. 목록 끝은 여기 없어 끊긴 동안 이전 메일을 묻지 않는다.
            <LoadErrorState
              title={listInterrupted ? LIST_PAUSED_LABEL : '목록을 불러오지 못했습니다'}
              description={listInterrupted ? MAIL_PAUSED_DESCRIPTION : undefined}
              queries={[messagesQuery]}
              {...(listInterrupted ? undefined : listErrorProps)}
              paused={listFirstPaused}
              muted={listInterrupted}
              testId="mail-list-error"
            />
          ) : (
            <>
              {/* WP-1911 데이터 있는 재조회 실패 — 행을 지우지 않고 목록 위 배너 한 줄로만 알린다.
                  다음 페이지 받기만 실패한 경우(isFetchNextPageError)는 목록 끝 푸터가 이미 실패를 알리므로 배너를 띄우지 않는다 —
                  두 안내가 함께 뜨고 배너의 다시 시도가 이미 받은 페이지까지 다시 받게 하던 것을 막는다(리뷰 반려).
                  다음 페이지 실패였다는 기록(nextPageFailed)도 함께 본다 — 배경 재조회 중에는 fetchMeta 가 비어
                  isFetchNextPageError 가 풀려 배너가 되살아나기 때문이다(리뷰 반려 2차). */}
              {/* 서버 메일함에서 실패 뒤 다시 시도가 끊겨 멈춰도('paused') 배너와 그 단추·초점은 남기고, 빈 화면과 같은 끊김으로 말한다(WP-3473).
                  문구는 이 목록의 상태로만 정한다 — 메일함 목록만 끊겼는데('paused') 실제로 실패한 목록의 서버 사유·설정 단추를 지우지 않게. */}
              {listBannerShown && (
                <LoadErrorState
                  queries={[messagesQuery]}
                  paused={listFirstPaused || listRetryPaused}
                  // 받은 적 없는 끊김은 서버 사유·단추 없이, 받아 둔 목록의 끊김은 해결 단추를 남기고 말한다.
                  {...(listInterrupted
                    ? { title: LIST_PAUSED_LABEL, muted: true }
                    : listBannerInterrupted
                      ? interruptedBannerProps(listErrorProps.action)
                      : { title: failedWithoutData(messagesQuery) ? '목록을 불러오지 못했습니다' : '목록을 다시 불러오지 못했습니다', ...listErrorProps })}
                  testId="mail-list-error"
                  variant="banner"
                  className="px-4 py-3"
                />
              )}
              {folderEmpty ? (
                // WP-1963 진행에서 실패·완료로 바뀌어도 같은 status 노드에서 안내한다.
                // 끊김은 위 MailPausedStatus 가 읽으므로 role 만 뺀다 — grouped 로 묶음은 남겨 다음 상태가 같은 요소에 그려진다(WP-3473).
                <EmptyState
                  testId="mail-box-empty"
                  className="gap-2 py-16"
                  icon={Inbox}
                  title={folderEmpty.title}
                  description={folderEmpty.description}
                  grouped
                  textRole={folderState === 'paused' ? undefined : 'status'}
                />
              ) : !messages || messages.length === 0 ? (
                // P2: 필터별 정직 빈 상태 — needsReply 긍정, category 중립, 그 외 일반.
                view.kind === 'needsReply' ? (
                  // WP-146: 처리완료가 없어졌으므로 "열면 빠진다"는 규칙을 빈 상태에서 알려 준다.
                  <EmptyState
                    testId="mail-needsreply-empty"
                    className="gap-2 py-16"
                    icon={Check}
                    tone="positive"
                    title="회신이 필요한 안 읽은 메일이 없습니다 🎉"
                    description="메일을 열면 회신필요에서 빠집니다."
                  />
                ) : view.unreadOnly ? (
                  // WP-186: 안 읽은 메일만 보기 0건 — 보기별 문구.
                  <EmptyState
                    testId="mail-view-empty"
                    className="gap-2 py-16"
                    icon={Check}
                    tone="positive"
                    title={view.kind === 'all' ? '안 읽은 메일이 없습니다.' : `${view.title} 메일 중 안 읽은 메일이 없습니다.`}
                    action={
                      <Button
                        variant="link"
                        size="sm"
                        data-testid="mail-view-empty-show-all"
                        onClick={() => {
                          const next = new URLSearchParams(params)
                          next.delete('unread')
                          setParams(next, listFilterNavigation(params, location.state))
                        }}
                      >
                        모든 메일 보기
                      </Button>
                    }
                  />
                ) : flaggedView && !search ? (
                  // WP-1742 별표 모아 보기 0건 — 별표를 다는 방법을 함께 알린다.
                  <EmptyState
                    testId="mail-flagged-empty"
                    className="gap-2 py-16"
                    icon={Star}
                    title="별표한 메일 없음"
                    description="메일 목록의 별을 누르면 여기에 모입니다."
                  />
                ) : view.kind === 'category' ? (
                  // 분류 필터 적용 중 0건 — "받은 메일 없음" 과 구분되는 중립 문구.
                  <EmptyState
                    testId="mail-category-empty"
                    className="gap-2 py-16"
                    icon={Inbox}
                    title="이 분류에 해당하는 메일이 없습니다."
                  />
                ) : (
                  <>
                    {/* WP-1947: 이웃 빈 상태와 같은 규격 레이아웃(아이콘+제목+설명). 검색 0건은 SearchX, 보낸편지함은 Send, 나머지는 Inbox. */}
                    <EmptyState
                      testId="mail-list-empty"
                      className="gap-2 py-16"
                      icon={search ? SearchX : folderParam === 'SENT' ? Send : Inbox}
                      // 문구 갈래는 mailListEmptyCopy 가 정한다 — 동기화 단추가 없는 보기는 단추를 가리키지 않고
                      // 제목도 그 보기에 맞춘다(WP-1864 재반려 1·리뷰 후속). 이 빈 상태에 오는 조합은 검색·보낸편지함·
                      // 받은편지함뿐이고(서버 메일함은 mail-box-empty, 별표 모아 보기는 검색하지 않을 때 mail-flagged-empty,
                      // 임시보관함은 mail-drafts-empty — 2026-11-23 실측) 단추 없는 네 번째 갈래는 렌더로 닿지 않아
                      // mailEmptyCopy.test.ts 가 단위로 지킨다.
                      title={listEmptyCopy.title}
                      description={listEmptyCopy.description}
                    />
                    {/* WP-965 최근 범위에 메일이 없어도 그 이전 메일은 서버에 있을 수 있다 — 빈 목록에서도 이어 받는다. */}
                    {olderFolder != null && listEnd}
                  </>
                )
              ) : (
                <>
                {/* WP-2541 선택 막대 — 1통 이상 고른 때만, 목록 스크롤 영역 바로 위. */}
                {selectable && liveSel.ids.length > 0 && (
                  <MailSelectionBar
                    count={liveSel.ids.length}
                    allSelected={liveSel.ids.length === messages.length}
                    onToggleAll={() => (liveSel.ids.length === messages.length ? clearSelectionKeepFocus() : setSelState({ key: keepKey, sel: selectAllSelection(visibleOrder) }))}
                    avail={moveAvail}
                    targets={moveTargets}
                    onMarkRead={markSelectedRead}
                    onArchive={() => runBulk((ids) => startMove(ids, { kind: 'ARCHIVE' }))}
                    onTrash={() => runBulk((ids) => startMove(ids, { kind: 'TRASH' }))}
                    onRestore={() => runBulk((ids) => startMove(ids, { kind: 'RESTORE' }))}
                    onMove={(t) => runBulk((ids) => startMove(ids, t))}
                    onClear={clearSelectionKeepFocus}
                  />
                )}
                {/* WP-2872 모두 읽음 확인 뒤 초점이 이 영역으로 오면(토글 없는 보기) 키보드 사용자에게 초점 링을 그린다. */}
                <div ref={setListScrollEl} data-testid="mail-list-scroll" tabIndex={-1} className="flex-1 overflow-y-auto outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring" {...longPress}>
                  <MailRowList
                    messages={messages}
                    scrollEl={listScrollEl}
                    resetKey={keepKey}
                    // WP-3280 범위 밖이어도 그릴 행 — 열린 메일, 상세를 닫고 초점을 돌려줄 행, 작업 시트·우클릭 메뉴의 대상, 끄는 메일, 펼친 대화.
                    pinnedIds={[selectedId, closeFocus?.rowId, sheet.open ? sheet.target?.id : null, menuRowId, dragLeadId, ...expandedConv].filter(
                      (id): id is number => id != null,
                    )}
                    expandedIds={expandedConv}
                    estimate={estimateRow}
                    renderRow={(m, position, setSize) => {
                      // WP-2982 대화 묶음 대표 행 — 보통 행과 같은 props 에 펼침·펼친 메일 열기를 더한다(props 객체로 묶으면 React Compiler 가 최적화를 건너뛰어 그대로 펼쳐 쓴다).
                      if (isGroupRow(m)) {
                        return (
                          <ConversationRow
                            m={m}
                            position={position}
                            setSize={setSize}
                            onMenuOpenChange={(open) => setRowMenu(m.id, open)}
                            open={selectedId === m.id}
                            sheetTarget={sheet.open && sheet.target?.id === m.id}
                            onSelect={() => mailParam.open(String(m.id))}
                            pendingVisible={pendingVisible}
                            aiSignalsVisible={aiSignalsFor(m)}
                            showFolder={flaggedView}
                            // 분류 보기 안 검색도 서버가 그 분류로 좁히므로 검색 중에도 넘긴다(WP-1348).
                            viewCategory={view.activeCategory}
                            showToggle={!touchShell}
                            // 상태만 뒤집는다 — 열린 메일이어도 상세는 그대로 둔다(조회가 읽음 처리하지 않는다, WP-214).
                            // WP-2982 읽음 전환·보관·옮기기·삭제는 대화 메일 전부에(대화 기준 방향), 별표는 대표 한 통.
                            onToggleRead={() => toggleConversationRead(m)}
                            onToggleFlag={() => toggleFlagFromView(m.id, !m.flagged)}
                            moveActions={touchShell ? null : conversationMoveActions(m, m.id)}
                            menu={!touchShell && accountIdNum != null ? () => rowMenuHandlers(accountIdNum, m) : undefined}
                            selectable={selectable}
                            checked={selectedSet.has(m.id)}
                            onSelectClick={(mode) => onRowSelectClick(m.id, mode)}
                            expanded={expandedConv.has(m.id)}
                            onToggleExpand={() => toggleConvExpanded(m.id)}
                            // 펼친 메일은 목록 행이 아닐 수 있다 — 열린 메일의 마지막 행(remembered)에 그 요약을 넣어 두어
                            // 목록 행을 열 때처럼 selectedSummary(AI 화면 컨텍스트·열린 메일 판정)가 채워지게 한다. 목록에 있는 메일이면 found 가 이긴다.
                            onOpenChild={(id, child) => {
                              setRemembered(child)
                              setOpenedChild(child)
                              setChildOrigin({ childId: id, convId: m.id })
                              mailParam.open(String(id))
                            }}
                            openId={selectedId}
                            // 펼친 메일 별표 — 목록 캐시에 없는 메일일 수 있어 끝나면 대화를 다시 받아 별 상태를 맞춘다.
                            onToggleChildFlag={(c) => void applyFlag(c.id, !c.flagged).then(() => qc.invalidateQueries({ queryKey: mailMessageKeys.conversationAll() }))}
                            // 펼친 메일 읽음 — 그 한 통만 바꾼다. 끝나면 묶음 행의 안 읽음(대화 기준)을 서버 값으로 다시 받는다(펼친 대화는 훅이 다시 받는다).
                            onToggleChildRead={(c) => applyToggle(c.id, !c.seen, { refreshList: true })}
                          />
                        )
                      }
                      return (
                        <MessageRow
                          m={m}
                          position={position}
                          setSize={setSize}
                          onMenuOpenChange={(open) => setRowMenu(m.id, open)}
                          open={selectedId === m.id}
                          sheetTarget={sheet.open && sheet.target?.id === m.id}
                          onSelect={() => mailParam.open(String(m.id))}
                          pendingVisible={pendingVisible}
                          aiSignalsVisible={aiSignalsFor(m)}
                          showFolder={flaggedView}
                          // 분류 보기 안 검색도 서버가 그 분류로 좁히므로 검색 중에도 넘긴다(WP-1348).
                          viewCategory={view.activeCategory}
                          showToggle={!touchShell}
                          // 상태만 뒤집는다 — 열린 메일이어도 상세는 그대로 둔다(조회가 읽음 처리하지 않는다, WP-214).
                          onToggleRead={() => toggleRow(m)}
                          onToggleFlag={() => toggleFlagFromView(m.id, !m.flagged, true)}
                          moveActions={touchShell ? null : moveActionsFor(m.id, m.id)}
                          menu={!touchShell && accountIdNum != null ? () => rowMenuHandlers(accountIdNum, m) : undefined}
                          selectable={selectable}
                          checked={selectedSet.has(m.id)}
                          onSelectClick={(mode) => onRowSelectClick(m.id, mode)}
                        />
                      )
                    }}
                  />
                  {listEnd}
                </div>
                </>
              )}
            </>
          )}
        </MailListFrame>

        {/* WP-187 모바일 길게 누르기 작업 시트 — 터치 셸에서만 렌더(데스크톱은 hover 토글) */}
        {touchShell && (
          <MessageActionSheet
            open={sheet.open}
            onClose={sheet.close}
            actions={sheet.target ? sheetActions(sheet.target) : []}
            previewVisible
            preview={sheet.target ? `${sheet.target.fromName || sheet.target.fromAddress || ''} · ${mailSubjectText(sheet.target.subject)}` : undefined}
          />
        )}

        {/* 본문 (디테일) — 좁은 화면은 선택 시 전체폭, 미선택 시 숨김 */}
        <div
          className={cn(
            'min-w-0 flex-1',
            selectedId == null ? 'hidden lg:block' : 'flex flex-col lg:block',
          )}
          data-testid="mail-detail-pane"
        >
          {/* 읽기 자리 슬롯(WP-1743) — 작성창을 「읽기 창으로」 옮길 자리. 읽기 창 작성 중에는 상세를 감춘다(MailComposePaneSlot). */}
          {/* 크게 보기 중 작성창이 읽기 자리를 차지하면 크게 보기를 끈다 — 상세와 함께 「원래 크기로」 단추가 감춰져 빠져나갈 길이 없어진다(WP-2277 리뷰 후속). */}
          <MailComposePaneSlot onPaneTaken={fullView ? () => setFullView(false) : undefined}>
            {/* 모바일 상세 헤더(‹·제목·⋯·✦)는 MessageDetailPanel 이 그린다 — ⋯ 메뉴(원본 배경·AI 이슈)가 패널 상태를 쓴다(WP-400). */}
            <MessageDetailPanel
              messageId={selectedId}
              accountId={accountIdNum}
              aiEnabled={aiEnabled}
              aiDraftPending={replyDraftPending}
              onReply={onReply}
              onReplyAll={onReplyAll}
              onForward={onForward}
              onAiReplyDraft={onAiReplyDraft}
              onAiIssue={onAiIssue}
              issueDraftPending={issueDraftPending}
              onMarkUnread={() => {
                if (selectedId != null) markUnreadAndClose(selectedId)
              }}
              onToggleFlag={toggleFlagFromView}
              onBack={() => closeDetail(selectedId)}
              moveActions={selectedId != null ? moveActionsFor(selectedId) : null}
              onOpenMoveSheet={() => selectedId != null && setMoveSheet({ ids: [selectedId], partial: false })}
              onChangeCategory={categoryEditable && !openedOutside ? (id, c, before) => void changeCategory(id, c, before) : null}
              onOpenCategorySheet={(id, current) => setCategorySheet({ id, current })}
              fullView={fullView}
              onToggleFullView={isMobile ? undefined : () => setFullView(!fullView)}
            />
          </MailComposePaneSlot>
        </div>
        {/* WP-962 모바일 「옮기기」 메일함 고르기 — 길게 누르기 시트·상세 ⋯ 메뉴에서 연다. */}
        <MailMoveTargetSheet
          open={moveSheet != null}
          onClose={() => setMoveSheet(null)}
          targets={moveSheet?.ids.length === 1 ? rowMove(moveSheet.ids[0]).targets : moveTargets}
          onPick={(t) => {
            if (!moveSheet) return
            startMove(moveSheet.ids, t)
            // WP-2982 잘린 대화 묶음에서 연 옮기기면 실행 뒤 알린다(한 번만 — 알린 뒤 표시를 내린다).
            notifyPartial(moveSheet.partial)
            setMoveSheet((s) => s && { ...s, partial: false })
          }}
        />
        {/* WP-1682 「완전히 삭제」 확인 — 상세 단추·휴대폰 ⋯ 메뉴가 연다. 처리 중엔 열린 채 「삭제」가 꺼진다. */}
        <MailPermanentDeleteDialog
          open={permanentDeleteTarget != null}
          onOpenChange={(open) => {
            if (!open) setPermanentDeleteTarget(null)
          }}
          subject={permanentDeleteTarget?.subject ?? null}
          pending={permanentDelete.isPending}
          onConfirm={confirmPermanentDelete}
          onCloseAutoFocus={(e) => {
            const row = rowDeleteFocus.current
            if (!row) return
            e.preventDefault()
            focusAfterRowAction(row.rowId, row.fromRow)
          }}
        />
        {/* WP-1341 모바일 「분류 바꾸기」 시트 — 길게 누르기 시트·상세 ⋯ 메뉴에서 연다. 닫을 때 대상을 지우므로 고른 순간의 대상을 잡아 둔다. */}
        <MailCategorySheet
          current={categorySheet?.current ?? null}
          onClose={() => setCategorySheet(null)}
          onPick={(c) => {
            if (categorySheet) void changeCategory(categorySheet.id, c, categorySheet.current)
          }}
        />
      </Page.Body>
      {/* WP-187 모두 읽음 확인 — 실행 취소 대신 확인을 거친다. */}
      <MailMarkAllReadDialog
        pending={markAllPending}
        scopeLabel={markAllPending?.label ?? ''}
        mobile={isMobile}
        onCancel={() => setMarkAllPending(null)}
        // WP-2872: 확인 직후엔 markAll.isPending·건수 0 으로 트리거가 disabled 라 Radix 복귀가 BODY 로 떨어진다.
        // 닫힐 때 한 번, 살아 있는 대상(트리거 → 안 읽은 메일만 → 목록 영역)으로 초점을 옮긴다. 대상이 없으면 기본에 맡긴다.
        onCloseAutoFocus={(e) => {
          // 확인으로 닫힌 경우 트리거는 닫히는 순간엔 켜져 있어도 곧 disabled 가 되므로 건너뛴다.
          const confirmed = markAllConfirmedRef.current
          markAllConfirmedRef.current = false
          const target = pickMarkAllCloseFocus(document, confirmed)
          if (!target) return
          e.preventDefault()
          target.focus()
        }}
        onConfirm={() => {
          // Radix 가 닫으며 onCancel 도 부르므로 pending 을 먼저 캡처한다.
          const p = markAllPending
          setMarkAllPending(null)
          // 누른 시점의 범위·asOf 만 쓴다(키가 같을 때만 열려 있으므로 계정도 같다).
          if (!p) return
          markAllConfirmedRef.current = true
          const keptKeyAtRun = keepKey
          markAll.mutate(
            { ...p.scope, asOf: p.asOf },
            {
              // 유지 스냅샷도 읽음으로 맞춘다 — 재조회 목록에서 빠진 행이 옛 스냅샷(안읽음)으로 되살아나 굵게 보이지 않게.
              onSuccess: () =>
                setKept((k) => (k.key !== keptKeyAtRun ? k : { key: k.key, rows: markSeenInKept(k.rows, 'all', true) })),
            },
          )
        }}
      />
      {/* #520 메일→이슈 승격 모달 */}
      {issueDialog && (
        <MailToIssueDialog
          open
          messageId={issueDialog.messageId}
          mailSubject={issueDialog.subject}
          draft={draftsById.get(issueDialog.messageId) ?? null}
          draftFailure={issueDialog.draftFailure && { ...issueDialog.draftFailure, onRetry: retryIssueDraft }}
          onOpenChange={(v) => {
            if (!v) closeIssueDialog(issueDialog.messageId)
          }}
          // linked-issue 무효화는 usePromoteToIssue 훅이 처리. WP-3018 리뷰 후속: 이슈를 만든 메일의 남은 초안 요청·「열기」는 낡게 한다(중복 이슈 방지).
          onCreated={(createdId) => {
            bumpIssueRequest(createdId)
            // 만드는 중에 닫고 다시 연 창도 같은 메일의 것이면 닫는다 — 초안 요청이 낡아 「작성 중」에 멈추지 않게. 다른 메일의 창은 둔다(WP-3427).
            if (issueDialogRef.current?.messageId === createdId) closeIssueDialog(createdId)
          }}
        />
      )}
    </Page>
  )
}
