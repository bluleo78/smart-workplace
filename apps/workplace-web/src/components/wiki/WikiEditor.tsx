import './wiki-editor.css'

import { useQueryClient } from '@tanstack/react-query'
import { type Editor, EditorContent, useEditor } from '@tiptap/react'
import axios from 'axios'
import { useCallback, useEffect, useMemo, useReducer, useRef, useState } from 'react'
import { useLocation, useNavigate, useNavigationType } from 'react-router-dom'
import { toast } from 'sonner'
import * as Y from 'yjs'

import { AiLabel } from '@/components/ai/AiLabel'
import { Page, pageBodyInsetClass } from '@/components/layout/Page'
import { pageTitleClass } from '@/components/layout/sidebar-link'
import { MobileSheetShell } from '@/components/mobile/MobileSheetShell'
import { useRegisterShareTarget } from '@/components/share/useRegisterShareTarget'
import { Button } from '@/components/ui/button'
import { FormError } from '@/components/ui/form-field'
import { useAutoGrowTextarea } from '@/hooks/useAutoGrowTextarea'
import { useIsMobile } from '@/hooks/useIsMobile'
import { useIsTouchShell } from '@/hooks/useIsTouchShell'
import { usePersistentToggle } from '@/hooks/usePersistentToggle'
import { focusLostOrDetached, useRestoreFocusOnExit } from '@/hooks/useRestoreFocusOnExit'
import { useSingleLineEnter } from '@/hooks/useSingleLineEnter'
import { appUrl, wikiPagePath } from '@/lib/appUrl'
import { parseId } from '@/lib/historyParam'
import { isKKey } from '@/lib/platform'
import type { ShareTarget } from '@/lib/shareTarget'
import { normalizeSingleLineInput } from '@/lib/singleLine'
import { cn } from '@/lib/utils'
import { recordingAtMs } from '@/lib/wikiRecordingLinks'

import { useWikiEntitySearch } from '../../hooks/queries/useWikiEntitySearch'
import { useWikiMentions } from '../../hooks/queries/useWikiMentions'
import { useDeletePage, useSavePageFullWidth, useSaveTitle, useSetPageEditLock } from '../../hooks/queries/useWikiMutations'
import { useWikiRecordings } from '../../hooks/queries/useWikiRecordings'
import { useWikiSpaces } from '../../hooks/queries/useWikiSpaces'
import { syncWikiSummaryVersion } from '../../hooks/queries/useWikiSummary'
import { useWikiTree } from '../../hooks/queries/useWikiTree'
import { wikiKeys } from '../../hooks/queries/wikiKeys'
import { useHoldScreenWhileUnsaved } from '../../hooks/unsavedHold'
import { useAuth } from '../../hooks/useAuth'
import { useCollabSession } from '../../hooks/useCollabSession'
import { usePresence } from '../../hooks/usePresence'
import { useUnsavedChangesWarning } from '../../hooks/useUnsavedChangesWarning'
import { startWikiAiStream } from '../../hooks/useWikiAiStream'
import { extractApiError, handleApiError } from '../../lib/api-error'
import { NOTE_BODY_CLASS } from '../../lib/bodyFontSize'
import { requestAiApply } from '../../lib/collab/aiApplyHandshake'
import { acceptResume, type ResumeGate, shouldShowAwayToast } from '../../lib/collab/collabResume'
import { hasRejectedCollabInput } from '../../lib/collab/collabSession'
import { isAccessLost, isEditRole, isTerminalStatus } from '../../lib/collab/collabStatus'
import { type AwarenessStates, jumpAnchor, type PresencePerson } from '../../lib/collab/presence'
import { presenceAwarenessOf } from '../../lib/collab/presenceAwareness'
import { isEditLocked } from '../../lib/wiki/editLock'
import { RECORDING_ACCEPT, RECORDING_MAX_BYTES, startRecordingUpload } from '../../lib/wikiRecordingUpload'
import type {
  WikiMentionRef,
  WikiMentionType,
  WikiPageDetail,
  WikiPageSummary,
  WikiSharePermission,
} from '../../types/wiki'
import { type RecordingSectionHandle, WikiRecordingSection } from './recording/WikiRecordingSection'
import { useTocLayout } from './toc/useTocLayout'
import { useWikiToc } from './toc/useWikiToc'
import { WikiTocList } from './toc/WikiTocList'
import { WikiTocPanel, WikiTocPopover } from './toc/WikiTocPanel'
import type { NewWikiPageStart, NewWikiPageState } from './useCreateWikiPageAndOpen'
import { useWikiAppLinkChips } from './useWikiAppLinkChips'
import { useWikiAttachmentViewer } from './useWikiAttachmentViewer'
import { registerWikiEditorView, useWikiImageUpload } from './useWikiImageUpload'
import { useWikiLinkUi } from './useWikiLinkUi'
import { useWikiRecordingChips } from './useWikiRecordingChips'
import { useWikiRevisionHistory } from './useWikiRevisionHistory'
import { type GenerateActionKey, type TransformActionKey } from './wikiAiActions'
import { aiAttributionLabel } from './wikiAiAttribution'
import { WikiAiBubbleToolbar } from './WikiAiBubbleToolbar'
import { WikiAiDraftDialog } from './WikiAiDraftDialog'
import { insertAiMarkdown } from './wikiAiInsert'
import { announceAiWriting } from './wikiAiPresence'
import { stripLeadingTitleHeading } from './wikiAiTitleHeading'
import { chipSource } from './wikiAppLinkChips'
import { showAwayToast } from './wikiAwayToast'
import { WikiBacklinksPanel } from './WikiBacklinksPanel'
import { WIKI_BODY_LABEL, WIKI_READONLY_BODY_ATTRS } from './wikiBodyA11y'
import { wikiBodyColumnClass } from './wikiBodyWidth'
import { WikiBoxToolbar } from './WikiBoxToolbar'
import { breadcrumbOrSelf, buildBreadcrumb } from './wikiBreadcrumb'
import { highlightCatchUp, watchHiddenDoc } from './wikiCatchUpHighlight'
import { anchorPosition, toRelative } from './wikiCollabPosition'
import { type CreatedIssue,WikiCreateIssueDialog } from './WikiCreateIssueDialog'
import { WikiDeletePageDialog } from './WikiDeletePageDialog'
import { WikiEditLockBanner } from './WikiEditLockBanner'
import { wikiEditorExtensions } from './wikiEditorExtensions'
import { markEditorWarm } from './wikiEditorWarmState'
import { WikiHtmlBlockScopeProvider, WikiHtmlScriptBar } from './wikiHtmlBlockSecurity'
import { type WikiHtmlEmbedAi, WikiHtmlEmbedAiProvider } from './WikiHtmlEmbedAiContext'
import { WikiHtmlFileInput } from './WikiHtmlFileInput'
import { importHtmlIntoEditor, readHtmlFile } from './wikiHtmlImportInsert'
import { WikiImageToolbar } from './WikiImageToolbar'
import { WikiInputRejectedProvider } from './WikiInputRejectedContext'
import { WikiLinkActionSheet } from './WikiLinkActionSheet'
import { focusLinkBubble, WikiLinkBubble } from './WikiLinkBubble'
import { wikiLinkHrefToOpen } from './wikiLinkClick'
import { WikiLinkedEventsPanel } from './WikiLinkedEventsPanel'
import { WikiLinkInput } from './WikiLinkInput'
import { wikiListPath } from './wikiListPath'
import { WikiMarkdownSourceDialog } from './WikiMarkdownSourceDialog'
import { rememberMentionLabel, WikiMentionLabelsProvider } from './wikiMentionLabels'
import { createWikiMentionExtension, toMentionResult, type WikiMentionResult } from './wikiMentionSuggestion'
import { type WikiAiState, WikiPageHeader } from './WikiPageHeader'
import { WikiPageSkeleton } from './WikiPageSkeleton'
import { WikiPageStyleDialog } from './WikiPageStyleDialog'
import { WikiPasteChip } from './WikiPasteChip'
import { WikiPresence } from './WikiPresence'
import { announcePresence } from './wikiPresenceAnnounce'
import { revealPresence, scrollToRelative, wikiPresenceCursorsKey } from './wikiPresenceCursors'
import { WikiRevisionLayer } from './WikiRevisionLayer'
import { useWikiRoutes } from './WikiRoutesContext'
import { canManageShare, countDescendants } from './wikiShare'
import { WikiShareDialog } from './WikiShareDialog'
import { WikiShareTokenProvider } from './WikiShareTokenContext'
import type { WikiAiAction } from './WikiSlashMenu'
import { createWikiSlashExtension } from './wikiSlashSuggestion'
import { WikiSummaryCard } from './WikiSummaryCard'
import { WikiSyncNotice, WikiSyncUnreachable } from './WikiSyncNotice'
import { WikiTableContextMenu } from './WikiTableContextMenu'
import { createWikiTableShortcuts } from './wikiTableShortcuts'
import { WikiTableToolbar } from './WikiTableToolbar'
import { createTitleSaver, initTitleSync, needsTitleSave, type TitleSaver, titleSyncReducer } from './wikiTitleSync'

/** 공유 링크로 연 화면의 정보(WP-579) — 토큰·공유 권한·링크로 볼 수 있는 페이지. */
export interface WikiEditorShare {
  token: string
  permission: WikiSharePermission
  pages: WikiPageSummary[]
  /** 공유한 사람 이름 — 머리에 「○○님이 공유」. */
  sharedByName: string
  /**
   * 공유가 해제·재발급·만료돼 동기화 서버가 연결을 닫았다(4403) — 공유 화면이 에디터를 닫고 안내로 바꾼다.
   * 열린 화면에서 계속 보이면 안 된다(설계 안티 목표).
   */
  onClosed?: () => void
}

/** 알림의 「공유 창을 연 채로」 표시(WP-579) — 접근 요청 알림이 /wiki/open/:id?share=1 로 열면 노트 주소까지 이어 온다. */
const SHARE_DIALOG_PARAM = 'share'

/** 화면 종류에 따라 켜는 에디터 기능(WP-579). */
interface EditorFeatures {
  /** AI 작성·변형·슬래시 AI·빈 페이지 AI 안내 */
  ai: boolean
  /** 버전 기록 */
  history: boolean
  /** 백링크 패널 */
  backlinks: boolean
  /** AI 요약 카드 */
  summary: boolean
  /** 페이지 삭제 메뉴 */
  delete: boolean
  /** 선택 영역 「이슈로 만들기」 */
  issueCreate: boolean
  /** 노트 목차(WP-3209) — 단추·패널·시트 */
  toc: boolean
  /** 회의 녹음 칸·올리기(WP-3232) — 공유 화면은 녹음을 보이지 않고 요청도 하지 않는다 */
  recording: boolean
}

/** 스페이스 멤버 화면 — 모든 기능(실제 사용은 역할·동기화 상태가 다시 거른다). */
const MEMBER_FEATURES: EditorFeatures = {
  ai: true,
  history: true,
  backlinks: true,
  summary: true,
  delete: true,
  issueCreate: true,
  toc: true,
  recording: true,
}

/** 공유 링크 화면 — 스페이스 멤버 전용 기능(AI·버전 기록·백링크·요약·삭제·이슈 만들기)은 두지 않는다(설계 「하지 않는 것」). */
const SHARE_FEATURES: EditorFeatures = {
  ai: false,
  history: false,
  backlinks: false,
  summary: false,
  delete: false,
  issueCreate: false,
  // 공유 화면 목차는 다음 판으로 미뤘다(WP-3209 기획안).
  toc: false,
  recording: false,
}

/** 제목 저장 디바운스 — 제목은 짧은 REST 저장(나중 값 우선)이라 타이핑마다 보내지 않고 잠깐 모아 보낸다. */
const TITLE_SAVE_DEBOUNCE_MS = 400

/** 접속자 없음(종단) — 렌더마다 새 배열을 만들지 않게 고정. */
const NO_PEOPLE: PresencePerson[] = []

interface WikiEditorProps {
  page: WikiPageDetail
  spaceId: number
  /**
   * 공유 링크로 연 화면(WP-579) — 스페이스 멤버가 아닌 사람이 링크로 들어왔다. 트리·경로는 링크로 볼 수 있는 페이지만,
   * 권한은 공유 설정(보기/편집)을 따르고, 스페이스 멤버 전용 기능(삭제·공유·버전 기록·AI·요약·백링크)은 두지 않는다.
   */
  share?: WikiEditorShare
}

/**
 * 위키 에디터 — 본문은 동기화 서버와 실시간으로 주고받고(Yjs, WP-287), 제목은 짧은 REST 저장 + 인에디터 /ai 스트리밍.
 * 예전의 0.8초 자동저장·버전 충돌 배너·"최신 내용 불러오기"는 실시간 동기화로 대체돼 없다.
 *
 * 공유 화면이면 공유 토큰을 컨텍스트로 내려 준다(WP-579) — 에디터 안의 멘션 해소·이미지 NodeView 가 같은 토큰으로 묻는다.
 * 에디터 본문(훅 포함)이 컨텍스트 아래에 있어야 하므로 감싸는 껍데기를 따로 둔다.
 */
export function WikiEditor(props: WikiEditorProps) {
  return (
    <WikiShareTokenProvider token={props.share?.token}>
      <WikiEditorBody {...props} />
    </WikiShareTokenProvider>
  )
}

function WikiEditorBody({ page, spaceId, share }: WikiEditorProps) {
  // 실제 에디터가 떴으면 같은 코드가 이미 한 번 돈 것 — 유휴 덥히기를 건너뛰게 표시한다(WP-2790).
  useEffect(() => { markEditorWarm() }, [])
  const navigate = useNavigate()
  const routes = useWikiRoutes()
  const location = useLocation()
  // 공유 화면(WP-579)의 토큰·링크로 볼 수 있는 페이지 — 콜백 의존성으로 쓰려고 원시값·배열로 꺼내 둔다.
  const shareToken = share?.token
  const sharePages = share?.pages
  // 이 화면에서 켜는 기능 — 한 번 정해 아래에서 같은 값을 쓴다(공유 여부는 화면이 떠 있는 동안 바뀌지 않는다).
  const features = share ? SHARE_FEATURES : MEMBER_FEATURES
  const saveTitle = useSaveTitle(spaceId, page.id, shareToken)
  const saveFullWidth = useSavePageFullWidth(shareToken)
  // 수정 잠금(WP-3210) — 토글은 편집 권한자만(아래 roleCanEdit), 잠긴 동안 본문·제목·전체 폭·복원은 막는다.
  const setEditLock = useSetPageEditLock(page.id, shareToken)
  const editLocked = isEditLocked(page)
  const del = useDeletePage(spaceId)
  // 공유 화면은 스페이스 트리를 받을 수 없다(멤버 아님) — 링크로 볼 수 있는 페이지 묶음을 트리로 쓴다.
  const { data: spaceTree } = useWikiTree(share ? null : spaceId)
  const tree = share ? share.pages : spaceTree
  // 같은 노트 안 다른 페이지 주소 — 공유 화면이면 링크 안에서 옮겨 다닌다(경로·트리·멘션 이동이 같은 규칙).
  const pagePath = useCallback(
    (id: number) => (shareToken != null ? `/wiki/share/${shareToken}/pages/${id}` : routes.pagePath(spaceId, id)),
    [shareToken, spaceId, routes],
  )
  // 현재 페이지의 하위 페이지 존재 여부 — 트리에서 parentId 가 일치하는 항목 유무로 판단.
  const pageHasChildren = useMemo(
    () => (tree ?? []).some((p) => p.parentId === page.id),
    [tree, page.id],
  )
  // 지금 이 페이지 아래 페이지 수(손자까지) — 공유 창 「하위 페이지도 함께 공유」 옆에 보인다(WP-579).
  const descendantCount = useMemo(() => countDescendants(tree ?? [], page.id), [tree, page.id])
  // 현재 페이지 삭제 확인 다이얼로그 상태.
  const [confirmDelete, setConfirmDelete] = useState(false)
  // 공유 창(WP-579). 접근 요청 알림(?share=1)으로 열었으면 처음부터 연다 — 단 공유를 바꿀 수 있는 사람만(canShare 일 때만 창을 그린다).
  const [shareOpen, setShareOpen] = useState(false)
  const shareParamOpen = !share && new URLSearchParams(location.search).get(SHARE_DIALOG_PARAM) === '1'
  // 마크다운 소스 모달(#753). 마크다운은 모달을 열 때 1회 스냅샷으로 만든다.
  const [sourceOpen, setSourceOpen] = useState(false)
  const [sourceMarkdown, setSourceMarkdown] = useState('')
  // 제목 — 입력 중엔 내 입력을, 아니면 원격(캐시) 제목을 보인다. 판정 규칙은 wikiTitleSync 참조.
  const [titleSync, dispatchTitle] = useReducer(titleSyncReducer, page.title, initTitleSync)
  const title = titleSync.local
  // 브레드크럼 — 이미 로드된 전체 트리에서 파생(추가 API 없음). 트리에서 빠진 노트(삭제 직후 등)는 자기 제목으로 채운다(WP-296).
  const crumbs = useMemo(
    () => breadcrumbOrSelf(buildBreadcrumb(tree ?? [], page.id), { id: page.id, title }, tree != null),
    [tree, page.id, title],
  )
  // 원격 제목(SSE·저장 응답이 캐시에 쓴 값) 변화를 판정기에 알린다.
  useEffect(() => {
    dispatchTitle({ type: 'remote', title: page.title, now: Date.now() })
  }, [page.title])
  // AI 결과의 제목 H1 제거 판정용 최신 제목(편집 중 미저장분 포함) — 스트림 완료 콜백이 렌더 밖에서 읽는다.
  const titleRef = useRef(title)
  useEffect(() => {
    titleRef.current = title
  })
  // 제목 입력란 — 긴 제목이 글자 중간에서 잘리지 않게 여러 줄로 감싸고, 값·폭이 바뀌면 높이를 다시 맞춘다(WP-315·317).
  const titleFieldRef = useRef<HTMLTextAreaElement>(null)
  useAutoGrowTextarea(titleFieldRef, title)
  // 제목 Enter → 본문 이동. 한글 IME 조합 Enter·확정 직후 꼬리 Enter 는 이동으로 보지 않는다(WP-331 공용 훅).
  const titleEnter = useSingleLineEnter()

  // 역할 게이트 — OWNER|EDITOR 만 /ai 슬래시 사용. VIEWER 면 메뉴 미노출.
  const { data: spaces, isPending: spacesPending } = useWikiSpaces()
  const role = share ? (share.permission === 'EDIT' ? 'EDITOR' : 'VIEWER') : spaces?.find((s) => s.id === spaceId)?.role
  // 화면이 아는 역할로 정한 편집 가능 여부(= /ai 사용 가능) — 실제 편집 가능 여부는 아래 동기화 세션이 최종 판정한다.
  const roleCanEdit = role != null && isEditRole(role)
  // 공유 창을 둘 수 있는 사람(WP-579) — 스페이스 EDITOR 이상만. VIEWER 는 서버가 공유 설정·기록을 403 으로 막으므로 버튼도 조회도 없다.
  const spaceName = share ? undefined : spaces?.find((s) => s.id === spaceId)?.name
  const spaceCrumb = spaceName != null ? { name: spaceName, to: routes.spacePath(spaceId) } : undefined
  const canShare = canManageShare(spaces?.find((s) => s.id === spaceId)?.role, share != null)
  // 주소의 ?share=1 표시를 지운다(기록을 남기지 않게 replace) — 창을 못 여는 사람이 들어왔거나 창을 닫을 때.
  const clearShareParam = useCallback(() => {
    const params = new URLSearchParams(location.search)
    params.delete(SHARE_DIALOG_PARAM)
    navigate({ search: params.toString() }, { replace: true, state: location.state })
  }, [location.search, location.state, navigate])
  // 공유 창을 못 여는 사람(읽기 전용 등)이 ?share=1 로 들어오면 남은 표시를 지운다 — 역할을 안 뒤(스페이스 목록이 온 뒤)에만.
  useEffect(() => {
    if (!shareParamOpen || spacesPending || canShare) return
    clearShareParam()
  }, [shareParamOpen, spacesPending, canShare, clearShareParam])

  // 실시간 동기화 세션(WP-287) — 페이지별 캐시라 셸 전환 재마운트에도 연결·미전송분이 유지된다.
  // readOnly 는 서버가 알려 온 역할 변경(VIEWER 강등·EDITOR 승격)과 종료 상태(forbidden)까지 반영한 값이라
  // 편집 게이트는 모두 이것을 따른다(화면 역할 roleCanEdit 만 보면 강등돼도 입력이 되고, 서버가 버린다).
  // ready=false 는 새 세션의 첫 동기화 전 — 문서가 아직 비어 있어 본문 대신 skeleton 을 보이고 본문 편집을 막는다
  // (빈 에디터의 "내용을 입력하거나…" 안내가 동기화 전 입력을 유도하지 않게). 이미 동기화된 캐시 세션은 처음부터 ready.
  // body='unreachable' 은 첫 연결이 끝내 안 된 경우 — skeleton 대신 안내를 보이고(재시도는 계속), 여전히 본문 편집은 막는다.
  const { user } = useAuth()
  // 권한은 있는데 잠금 때문에만 읽기 전용인 상태 — 삭제·이동 같은 권한 동작은 그대로 두고(잠금은 권한이 아니다),
  // 「읽기 전용」 칩 대신 실제 연결 상태를 보이고 이유는 잠금 띠가 알린다.
  const lockOnlyReadOnly = editLocked && roleCanEdit
  const { session, status: syncStatus, readOnly, body, stale, unsynced, resume } = useCollabSession(page.id, {
    // 잠긴 페이지는 서버가 VIEWER 로 낮춰 주므로 처음부터 읽기 전용으로 붙는다(WP-3210).
    readOnly: !roleCanEdit || editLocked,
    chipIgnoresReadOnly: lockOnlyReadOnly,
    userId: user?.id ?? null,
    // 공유 화면은 공유 토큰으로 붙는다(쿼리 share) — 같은 페이지의 멤버 세션과 따로 캐시된다.
    shareToken,
  })
  // 못 보낸 글이 있는 동안에는 프로젝트 화면이 본문을 「볼 수 없음」으로 바꾸지 않게 알린다(WP-3477). 노트 앱에서는 아무 일도 없다.
  const screenAccessLost = useHoldScreenWhileUnsaved(unsynced)
  // 권한을 잃으면 이 화면이 못 보낸 글의 마지막 자리다 — 「권한 없음」으로 닫힌 세션은 collabSession 이 탭 닫기 경고에서 빼므로, 여기서
  // 탭 닫기와 새 버전 자동 새로고침(PwaUpdatePrompt)을 막는다(WP-3477). 닫힌 세션은 다시 멤버가 돼도 이어지지 않아 그 상태도 따로 본다.
  useUnsavedChangesWarning(unsynced && (screenAccessLost || syncStatus === 'forbidden'))
  // HTML 블록이 글자 고치기를 끝낼 때 마지막 글자가 서버에 버려졌는지 묻는다(WP-3588).
  const isInputRejected = useCallback(() => hasRejectedCollabInput(session), [session])
  const ready = body === 'ready'
  const readOnlyByPermission = readOnly && !lockOnlyReadOnly
  // 본문 편집 가능 — 권한(readOnly)과 첫 동기화(ready) 둘 다. 제목은 REST 라 readOnly 만 본다.
  const canEdit = !readOnly && ready
  // WP-1234 지금 보는 노트 — 🔗·⬆︎·⇧⌘, 가 쓴다. 스페이스 멤버는 스페이스를 몰라도 열리는 /wiki/open/:id,
  // 공유 링크로 들어온 사람은 그 공유 링크 안 주소(스페이스 주소는 열 수 없다)를 링크로 쓴다.
  // 공유를 바꿀 수 있고(canShare) 접근을 잃지 않았을 때만 모바일 ⬆︎ 시트에 「외부 공유 링크…」(기존 공유 창)를 둔다 — 예전 ⋯ 「공유」 항목을 옮겼다.
  const sharePageId = page.id
  const canOpenShare = canShare && !isAccessLost(syncStatus)
  const shareTarget = useMemo<ShareTarget>(
    () => ({
      kind: 'page',
      url: appUrl(shareToken != null ? pagePath(sharePageId) : wikiPagePath(sharePageId)),
      title: title || '제목 없음',
      onExternalShare: canOpenShare ? () => setShareOpen(true) : undefined,
    }),
    [shareToken, pagePath, sharePageId, title, canOpenShare],
  )
  useRegisterShareTarget(shareTarget)
  // 헤더 AI 버튼용 3분기 — 로딩(권한 확인 중)과 거부(읽기 전용)를 구분해 사유를 노출한다.
  // 서버가 VIEWER 로 강등했으면(readOnly) 화면 역할과 무관하게 거부.
  // 예전엔 canUseAi=false 하나로 뭉쳐 메뉴를 숨겨서, 스페이스 목록이 아직 안 온 순간에도
  // AI 가 "없는 기능"처럼 보였다(#733).
  // 첫 동기화 전엔 거부가 아니라 아직 준비 중(loading) — 본문이 없어 AI 삽입 위치도 없다.
  // 주의: 잠긴 페이지도 헤더가 사유(「잠긴 페이지」)를 그리려고 'ready' 로 둔다. 그래서 aiState 를 읽는 곳(헤더·빈 페이지 안내)은
  // 'ready' 만 믿지 말고 editLocked 를 직접 봐야 한다 — 잠긴 동안 AI 작성은 서버가 409(PAGE_EDIT_LOCKED)로 거절한다.
  const aiState: WikiAiState = spacesPending || !ready ? 'loading' : roleCanEdit && (canEdit || (editLocked && ready)) ? 'ready' : 'denied'

  // @ 통합 멘션 — suggestion 쿼리(현재 '@' 뒤 텍스트) state. 빈 문자열이면 검색 비활성.
  const [mentionQuery, setMentionQuery] = useState('')
  // useWikiEntitySearch 결과를 검색어와 묶어 확장이 읽을 resultRef 에 동기화 + 열린 팝업 refresh.
  const {
    data: mentionCandidates,
    isFetching: mentionFetching,
    isError: mentionError,
    isPaused: mentionPaused,
  } = useWikiEntitySearch(mentionQuery, spaceId)
  const mentionResultRef = useRef<WikiMentionResult>({ query: '', items: [] })
  const mentionRefreshRef = useRef<() => void>(() => {})
  const canEditRef = useRef(canEdit)
  useEffect(() => {
    canEditRef.current = canEdit
  })
  // 검색 상태가 바뀌면 resultRef 갱신 후 열린 팝업을 강제 리렌더(비동기 브리지). 불러오는 동안은 앞 결과를 남겨
  // 팝업이 「검색 중」으로 그리게 한다(WP-3314). 실패·오프라인(요청 멈춤)은 결과 없음과 구분해 싣고, 다시 찾는 동안에는
  // 앞 실패를 지운다(WP-3412).
  useEffect(() => {
    mentionResultRef.current = toMentionResult(
      mentionQuery,
      { data: mentionCandidates, isFetching: mentionFetching, isError: mentionError, isPaused: mentionPaused },
      mentionResultRef.current,
    )
    mentionRefreshRef.current()
  }, [mentionQuery, mentionCandidates, mentionFetching, mentionError, mentionPaused])

  // 멘션 확장 — 마운트 시 1회 생성. ctx ref 는 suggestion 콜백에서만 역참조되며 사용자가 '@' 를
  // 입력할 때 ProseMirror 가 호출하므로 렌더 시점에 동기 실행되지 않아 안전하다(슬래시 확장과 동일 —
  // react-hooks/refs 의 보수적 false positive). onQueryChange 는 '@' 타이핑 시 검색 쿼리 state 갱신.
  const mentionExtension = useMemo(
    () =>
      // eslint-disable-next-line react-hooks/refs
      createWikiMentionExtension({
        canEditRef,
        resultRef: mentionResultRef,
        onQueryChange: (q) => setMentionQuery(q),
        refresh: mentionRefreshRef,
      }),
    [],
  )

  // AI 생성 진행 상태 + 진행 중 스트림 abort 핸들.
  const [aiBusy, setAiBusy] = useState(false)
  const abortRef = useRef<(() => void) | null>(null)
  // draft 토픽 입력 다이얼로그 상태.
  const [draftOpen, setDraftOpen] = useState(false)
  // 빈 화면의 단추로 만들어 연 페이지면 라우터 state 표식대로 시작한다 — 「AI 초안으로 시작」은 토픽 입력을 띄우고(#733),
  // 「새 페이지 만들기」는 누른 단추가 사라졌으므로 제목에 초점을 준다(WP-3607).
  // 표식은 새로 이동해 온 때(PUSH) 한 번만 쓴다 — 방문 기록에 남고 버전 기록 창처럼 주소로 여는 창이 그대로 복사해 가서,
  // 새로고침·뒤로 가기나 창을 여닫을 때 닫은 토픽 입력이 다시 열리거나 초점이 제목으로 튄다('stale' = 지난 표식).
  // 처음 값으로만 읽지 않는 이유: 빈 프로젝트 「노트」 탭은 첫 페이지로 먼저 옮긴 뒤 만들기가 표식을 실어 다시 옮길 수 있다.
  // 권한 게이트를 두지 않는 이유: 방금 그 스페이스에 페이지를 만든 사용자이므로 쓰기 권한이 자명하다.
  const startMark = (location.state as NewWikiPageState | null)?.wikiStart
  const pushed = useNavigationType() === 'PUSH'
  const [start, setStart] = useState<NewWikiPageStart | 'stale' | null>(null)
  if (start === null && startMark) {
    setStart(pushed ? startMark : 'stale')
    if (pushed && startMark === 'aiDraft') setDraftOpen(true)
  }
  useEffect(() => {
    // 그사이 사용자가 옮긴 초점은 빼앗지 않는다.
    if (start === 'title' && focusLostOrDetached()) titleFieldRef.current?.focus({ preventScroll: true })
  }, [start])
  // 빈 화면의 「AI 초안으로 시작」으로 연 토픽 입력은 누른 단추가 사라져 닫으면 초점이 본문으로 떨어진다 — 제목으로 보낸다(WP-3607).
  // 연 단추로 되돌리는 기본 복원이 끝난 뒤(마이크로태스크)에 보므로, 단추·메뉴로 연 창은 그 자리로 돌아간 채 건드리지 않는다.
  // 주제를 확인해 닫은 때는 보내지 않는다 — 초안이 들어가며 초점이 본문으로 가므로, 제목에 치던 글자가 본문에 섞인다.
  const draftConfirmedRef = useRef(false)
  const focusTitleIfLost = useCallback(() => {
    const confirmed = draftConfirmedRef.current
    draftConfirmedRef.current = false
    if (confirmed) return
    queueMicrotask(() => {
      if (focusLostOrDetached()) titleFieldRef.current?.focus({ preventScroll: true })
    })
  }, [])
  // 노트→이슈 다이얼로그 상태 + 캡처한 선택(제목/본문/삽입 위치).
  // insertAt 은 다이얼로그를 여는 동안 원격 편집에 밀리지 않게 상대 위치로 붙잡아 둔 값(anchorPosition).
  const [issueDialog, setIssueDialog] = useState<{
    open: boolean
    title: string
    body: string
    insertAt: ((current: Editor) => number) | null
  }>({ open: false, title: '', body: '', insertAt: null })

  // 슬래시 확장은 게이트로 위의 canEditRef 를 그대로 재사용한다 — 메뉴에 AI 가 아닌 표 삽입이
  // 들어오며(#748) 게이트 의미가 "편집 가능"이 됐고, AI 게이트(roleCanEdit)와 canEdit 는 원래부터 같은 역할 규칙이라
  // 별도 ref 를 두면 이름만 다른 중복이 된다.

  // AI 사용 이력(aiLastUsedAt)은 서버가 스트림 완료 직전에 기록하고 SSE 를 보내지 않는다 — 예전엔 뒤따르는 자동저장 응답이
  // 페이지 캐시를 갱신했지만 이제 본문 저장이 없으므로, 완료 시 페이지를 다시 불러와 헤더 "AI 생성 포함" 배지를 맞춘다(WP-287).
  // 본문은 에디터가 동기화 문서에서만 읽으므로(useEditor deps 에 page.body 없음) 재조회가 에디터를 건드리지 않는다.
  const queryClient = useQueryClient()
  // 회의 녹음(WP-3232) — 목록은 녹음 칸이 같은 키로 쓰고, 여기선 usable(올릴 수 있는가)만 읽는다. 공유 화면은 요청하지 않는다.
  const recordingList = useWikiRecordings(page.id, features.recording)
  const recordingInputRef = useRef<HTMLInputElement>(null)
  // 녹음 칸 — 본문 근거 칩과 근거 주소가 그 녹음의 그 자리를 연다(WP-3234). 공유 화면은 칸이 없어 null 이다.
  const recordingSectionRef = useRef<RecordingSectionHandle>(null)
  // 근거 주소로 들어온 ?recording=&t= — 한 번 열고 두 표시만 지운다(새로고침·뒤로 가기에 다시 재생하지 않게, 다른 쿼리·state 는 둔다).
  useEffect(() => {
    const params = new URLSearchParams(location.search)
    const recording = params.get('recording')
    if (recording == null) return
    const recordingId = parseId(recording)
    if (recordingId != null) recordingSectionRef.current?.openAt(recordingId, recordingAtMs(params.get('t')))
    params.delete('recording')
    params.delete('t')
    navigate({ search: params.toString() }, { replace: true, state: location.state })
  }, [location.search, location.state, navigate])
  // 고른 파일 올리기 시작 — 1GB 를 넘으면 요청 없이 알린다(서버 거절까지 수 분 올리지 않게). 실패는 공용 오류 처리.
  const onRecordingFile = useCallback(
    (file: File) => {
      if (file.size > RECORDING_MAX_BYTES) {
        toast.error('녹음 파일은 1GB 까지 올릴 수 있습니다')
        return
      }
      startRecordingUpload(page.id, file).catch((e: unknown) => {
        // 취소(신원 바뀜·사용자 취소)는 오류가 아니다.
        if (!axios.isCancel(e)) handleApiError(e, '녹음을 올리지 못했습니다')
      })
      // 목록 갱신은 녹음 칸이 올리기 진행 항목이 바뀔 때 스스로 한다.
    },
    [page.id],
  )
  const refreshAiAttribution = useCallback(() => {
    void queryClient.invalidateQueries({ queryKey: wikiKeys.page(page.id) })
  }, [queryClient, page.id])

  // 이 노트를 보고 있다고 알린다(WP-173) — 세션은 페이지별 캐시라 화면을 떠날 때 내려야 상대 헤더에서 내가 사라진다.
  // 재동기화마다 다시 올리는 규칙은 announcePresence 가 맡는다.
  const userId = user?.id
  const userName = user?.name
  useEffect(() => {
    if (userId == null || userName == null) return
    return announcePresence(session.provider, { id: userId, name: userName })
  }, [session.provider, userId, userName])
  // 접속자 화면(헤더·원격 커서·✦)은 끊긴 동안 마지막 접속자를 붙잡는 덮개를 읽는다(판정 11). provider 별 하나라 렌더마다 불러도 같다.
  const presence = presenceAwarenessOf(session.provider)
  // 헤더 접속자(WP-292) — 종단(삭제·권한 없음·로그인 상실·새 버전)에선 즉시 숨긴다(awareness 만료를 기다리지 않음).
  const isMobile = useIsMobile()
  const people = usePresence(presence, userId ?? null)
  const visiblePeople: PresencePerson[] = isTerminalStatus(syncStatus) ? NO_PEOPLE : people
  // 종단이면 붙잡아 둔 접속자도 버린다 — stopTerminal 의 disconnect 가 만든 일괄 제거도 붙잡히고, 종단은 다시 동기화되지 않아 놓일 때가 없다.
  useEffect(() => {
    if (isTerminalStatus(syncStatus)) presence?.drop()
  }, [presence, syncStatus])
  // /ai 생성 중 ✦ 표식(WP-291) — 다른 접속자 화면의 삽입 위치에 "✦ 내 이름" 을 고정한다. 한 번에 하나(latest action wins).
  // 각 실행은 startAiPresence 가 돌려준 자기 stop 으로만 내린다 — 공유 ref 로 내리면 이미 대체된 이전 스트림의 늦은 onDone/onError 가
  // 새 스트림의 표식을 지워 버린다(abortRef 와 같은 함정). 취소·다음 액션·언마운트는 track 이 abortRef 에 묶은 stop 으로 내린다
  // (동기화 세션은 페이지별 캐시라 연결이 남아, 화면을 떠날 때 내리지 않으면 상대 화면에 계속 고정된다).
  const startAiPresence = useCallback(
    (ed: Editor, pos: number): (() => void) => {
      // 상대 위치로 올려야 생성 중 누가 위쪽을 고쳐도 받는 쪽이 삽입 위치를 따라 그린다(결과는 done 때 한 번에 넣으므로 그 사이 움직일 일은 원격·로컬 편집뿐).
      const rel = toRelative(ed.state, pos)
      if (!user || !rel) return () => {}
      return announceAiWriting(session.provider, { userId: user.id, name: user.name }, Y.relativePositionToJSON(rel))
    },
    [session.provider, user],
  )
  // 지금 세션의 provider — AI 적용 알림의 기다림(≤3초)이 끝난 뒤 취소를 보낼 때 그사이 바뀐 세션도 따라가게 한다.
  const providerRef = useRef(session.provider)
  useEffect(() => {
    providerRef.current = session.provider
  }, [session.provider])
  /** 진행 중 스트림을 abortRef 에 건다 — 취소(ESC·버튼)·다음 액션·언마운트는 모두 이 abort 를 거치며 표식도 함께 내린다. */
  const track = useCallback((handle: { abort: () => void }, stopPresence: () => void) => {
    abortRef.current = () => {
      handle.abort()
      stopPresence()
    }
  }, [])

  /**
   * AI 실행 하나를 끝낸다 — ✦ 표식을 내리고, owner 가 아직 현재 작업이면(없으면 무조건) '생성 중' 상태를 내린다.
   * 이미 취소·대체된 실행의 늦은 정리가 새 실행의 상태를 지우지 않게 owner 로 확인한다.
   */
  const endAiRun = useCallback((stopPresence: () => void, owner?: () => void) => {
    stopPresence()
    if (owner && abortRef.current !== owner) return
    abortRef.current = null
    setAiBusy(false)
  }, [])

  /**
   * AI 결과를 문서에 넣는다(WP-323) — 넣기 직전에 동기화 서버에 ai-apply 를 보내 AI 직전 판을 ✦ 버전으로 남기게 하고,
   * ack(최대 3초)를 기다린 뒤 넣는다. 넣을지·취소를 보낼지는 핸드셰이크(commit)가 정한다 — 여기는 UI 상태만 다룬다.
   * 기다리는 동안에도 '생성 중'(aiBusy·✦ 표식)을 유지하고 abortRef 에 이 대기의 중단을 걸어 둔다 — ESC·다음 액션·언마운트가
   * 끝난 스트림 대신 이 대기를 끊는다(끝난 스트림의 handle.abort 를 부르면 이미 끝난 생성에 취소 요청이 나간다).
   * text 가 비었거나 에디터가 없거나 읽기 전용이면(생성 중 VIEWER 강등 — 서버가 받지 않는 편집이라 내 화면만 어긋남) 보내지도 넣지도 않는다.
   * 미연결이면 핸드셰이크가 즉시 끝나 기존처럼 바로 넣는다(✦ 없음).
   */
  /** AI 결과를 넣어도 되는지(넣기 직전 다시 본다) — 편집기가 살아 있고 편집할 수 있을 때만. 노트 AI 넣기와 HTML 블록 「적용」(WP-1302)이 함께 쓴다. */
  const canInsertAi = useCallback(() => {
    const ed = editorRef.current
    return !!ed && !ed.isDestroyed && canEditRef.current
  }, [])

  const commitAiResult = useCallback(
    (stopPresence: () => void, fromAt: (ed: Editor) => number, toAt: (ed: Editor) => number, text: string) => {
      const waiting = new AbortController()
      const abortWait = () => {
        waiting.abort()
        stopPresence()
      }
      abortRef.current = abortWait
      const canInsert = () => text !== '' && canInsertAi()
      void requestAiApply(() => providerRef.current, { canInsert, signal: waiting.signal }).then((apply) => {
        endAiRun(stopPresence, abortWait)
        // 단일 트랜잭션 → 단일 undo. 로컬 편집이라 동기화로 모두에게 전파된다.
        apply.commit(() => {
          const ed = editorRef.current!
          insertAiMarkdown(ed, fromAt(ed), toAt(ed), text)
        })
      })
    },
    [endAiRun, canInsertAi],
  )

  // WP-301 요약 캐시를 노트의 새 버전에 맞춘다(낡음 표시·짧던 노트가 길어지면 재조회). 예전엔 자동저장 응답·원격 반영에서 맞췄지만
  // 이제 본문은 동기화 서버가 파생 저장(version+1)하고 에디터는 wiki.page.updated → 페이지 재조회로만 새 version 을 안다(WP-287).
  // 제목만 저장·상태만 저장은 version 을 올리지 않아 요약을 낡게 만들지 않는다. 같은/옛 version 은 sync 가 무시하므로 마운트·self-echo 는 무해하다.
  useEffect(() => {
    syncWikiSummaryVersion(queryClient, page.id, page.version)
  }, [queryClient, page.id, page.version])

  // action → startWikiAiStream 트리거. continue 는 즉시, draft 는 토픽 입력 후.
  // 스트림을 버퍼링했다가 done 시 1회 삽입한다(WP-255, runTransform 과 같은 방식). 토큰마다 insertContent 하면
  // tiptap-markdown 이 조각마다 따로 파싱해 `**목`/`적**` 처럼 쪼개진 서식·표가 기호로 남고, `- ` 가 목록 안
  // 커서에서 다시 파싱돼 목록이 계단식으로 중첩됐다. 생성 중에는 하단 "생성 중…" 표시·헤더 스피너가 진행을 알린다.
  const runAction = useCallback(
    (action: WikiAiAction, prompt?: string) => {
      const ed = editorRef.current
      if (!ed) return
      // 진행 중 스트림이 있으면 먼저 중단(latest action wins). 이렇게 하지 않으면 두 스트림의
      // 결과가 함께 삽입되고, abortRef 가 덮어써져 이전 스트림이 취소 불가가 되며,
      // 먼저 끝난 스트림의 onDone 이 아직 진행 중인 스트림의 aiBusy/abortRef 를 지워버린다.
      abortRef.current?.()
      abortRef.current = null
      // 삽입 위치는 시작 시점의 커서(슬래시 메뉴를 연 자리·헤더 액션의 본문 끝)로 고정한다.
      // 생성 중 다른 사람이 위쪽을 고칠 수 있어 숫자 위치 대신 동기화 문서의 상대 위치로 붙잡아 둔다.
      const { from, to } = ed.state.selection
      const fromAt = anchorPosition(ed, from)
      const toAt = anchorPosition(ed, to)
      const stopPresence = startAiPresence(ed, from)
      setAiBusy(true)
      let buffer = ''
      const handle = startWikiAiStream({
        pageId: page.id,
        action,
        prompt,
        onDelta: (text) => {
          buffer += text
        },
        onDone: () => {
          refreshAiAttribution()
          // 모델이 페이지 제목을 H1 으로 반복하면 본문 밖 제목 입력란과 이중으로 보인다 — 삽입 전에 걷어낸다. 공백뿐이면 넣지 않는다.
          const content = stripLeadingTitleHeading(buffer, titleRef.current)
          // 전체 결과를 한 번에 마크다운 파싱·삽입한다.
          commitAiResult(stopPresence, fromAt, toAt, content.trim() ? content : '')
        },
        onError: (message) => {
          endAiRun(stopPresence)
          toast.error(message)
        },
      })
      track(handle, stopPresence)
    },
    [commitAiResult, endAiRun, page.id, refreshAiAttribution, startAiPresence, track],
  )

  // 변형 액션(선택영역 제자리 교체) — 스트림을 버퍼링했다가 done 시 1회 교체(단일 undo).
  // 생성 계열(runAction)과 달리 선택 텍스트를 입력으로 보내고 결과로 그 범위를 대체한다.
  const runTransform = useCallback(
    (action: TransformActionKey, param?: string) => {
      const ed = editorRef.current
      if (!ed) return
      const { from, to } = ed.state.selection
      if (from === to) return // 선택 없음 — 방어(툴바는 선택 시에만 노출)
      const selection = ed.state.doc.textBetween(from, to, '\n')
      // 생성 중 원격 편집에 밀리지 않게 상대 위치로 붙잡아 둔다(runAction 과 같은 이유).
      const fromAt = anchorPosition(ed, from)
      const toAt = anchorPosition(ed, to)
      abortRef.current?.()
      abortRef.current = null
      const stopPresence = startAiPresence(ed, from)
      setAiBusy(true)
      let buffer = ''
      const handle = startWikiAiStream({
        pageId: page.id,
        action,
        prompt: param,
        selection,
        onDelta: (text) => {
          buffer += text
        },
        onDone: () => {
          refreshAiAttribution()
          // 캡처한 범위를 결과로 1회 교체(삭제+삽입).
          commitAiResult(stopPresence, fromAt, toAt, buffer)
        },
        onError: (message) => {
          endAiRun(stopPresence)
          toast.error(message)
        },
      })
      track(handle, stopPresence)
    },
    [commitAiResult, endAiRun, page.id, refreshAiAttribution, startAiPresence, track],
  )

  // "이슈로 만들기" — 선택 텍스트를 제목(첫 줄)/본문으로, 삽입 위치(선택 끝)를 캡처해 다이얼로그를 연다.
  const onCreateIssue = useCallback(() => {
    const ed = editorRef.current
    if (!ed) return
    const { from, to } = ed.state.selection
    if (from === to) return
    const selected = ed.state.doc.textBetween(from, to, '\n')
    const firstLine = selected.split('\n').find((l) => l.trim()) ?? selected
    setIssueDialog({ open: true, title: firstLine.trim(), body: selected, insertAt: anchorPosition(ed, to) })
  }, [])

  // 이슈 생성 성공 → 삽입 위치에 ISSUE 멘션 칩 + 공백 삽입.
  // 저장 시 <#issue:id> 토큰으로 직렬화돼 WikiReferenceParser 가 wiki_reference 에 링크를 기록한다.
  const onIssueCreated = useCallback(
    (issue: CreatedIssue) => {
      const ed = editorRef.current
      if (!ed || !issueDialog.insertAt) return
      // 노드엔 라벨이 없으므로(WP-294) 삽입 전에 기억해 둬야 멘션 재조회 전에도 칩 라벨이 보인다.
      rememberMentionLabel('ISSUE', issue.id, `${issue.projectKey}-${issue.number} ${issue.title}`)
      toast.success(`${issue.projectKey}-${issue.number} 이슈를 만들었어요.`)
      // 이슈는 만들어졌지만 그새 읽기 전용이 됐으면 본문엔 넣지 않는다.
      if (!canEditRef.current) return
      ed
        .chain()
        .focus()
        .insertContentAt(issueDialog.insertAt(ed), [
          { type: 'wikiMention', attrs: { mtype: 'ISSUE', id: issue.id } },
          { type: 'text', text: ' ' },
        ])
        .run()
    },
    [issueDialog],
  )

  // 슬래시 메뉴 선택 콜백 — draft 면 토픽 입력 다이얼로그를 먼저 연다.
  const onSlashAction = useCallback((action: WikiAiAction) => {
    if (action === 'draft') {
      setDraftOpen(true)
      return
    }
    runActionRef.current(action)
  }, [])

  // 헤더 AI 버튼 → 생성 액션. 슬래시 메뉴와 달리 에디터에 포커스가 없을 수 있어,
  // 삽입 위치가 불확정이 되지 않도록 본문 끝으로 커서를 먼저 옮긴다.
  const onHeaderAiAction = useCallback(
    (action: GenerateActionKey) => {
      if (action === 'draft') {
        setDraftOpen(true)
        return
      }
      editorRef.current?.commands.focus('end')
      runAction(action)
    },
    [runAction],
  )

  // 소스 모달 열기 — 편집 내용에 실시간 구독하지 않고 여는 순간의 마크다운만 담는다.
  // 매 타이핑마다 전체 문서를 직렬화하는 비용을 피한다. 서버에 저장된 page.body(최대 수 초 늦음)가 아니라
  // 동시 편집자의 입력까지 반영된 현재 에디터 상태가 보인다.
  const onViewSource = useCallback(() => {
    const ed = editorRef.current
    if (!ed) return
    setSourceMarkdown(ed.storage.markdown.getMarkdown())
    setSourceOpen(true)
  }, [])

  // runAction·onSlashAction 의 최신값을 확장(1회 생성)이 참조하기 위한 ref.
  // 확장 콜백은 사용자 '/' 입력 시점에만 역참조하므로 렌더 중 읽히지 않는다(스테일 회피 목적).
  const runActionRef = useRef(runAction)
  useEffect(() => {
    // eslint-disable-next-line react-hooks/immutability
    runActionRef.current = runAction
  })
  const onActionRef = useRef(onSlashAction)
  useEffect(() => {
    onActionRef.current = onSlashAction
  })

  // 슬래시 메뉴 '이미지' 항목(#751) — 숨은 file input 을 여는 진입점. imageInputRef 는 안정된
  // ref 객체라 이 함수 자체가 스테일해지지 않으므로(참조하는 게 ref.current 뿐) 다른 액션
  // ref 들과 달리 렌더마다 갱신하는 useEffect 가 불필요하다.
  const imageInputRef = useRef<HTMLInputElement>(null)
  const onImageInsertRef = useRef<() => void>(() => imageInputRef.current?.click())
  // 슬래시 메뉴 '파일' 항목(WP-1545) — 이미지와 같은 이유로 형식 제한 없는 숨은 file input 을 여는 안정된 함수.
  const fileInputRef = useRef<HTMLInputElement>(null)
  const onFileInsertRef = useRef<() => void>(() => fileInputRef.current?.click())
  // 슬래시 메뉴 'HTML 파일 넣기'(WP-1241) — 이미지와 같은 이유로 숨은 HTML 파일 input 을 여는 안정된 함수.
  // 메뉴를 고른 자리는 Yjs 상대 위치로 붙잡아 둔다 — 파일 대화상자가 떠 있는 동안 선택이 바뀌거나 원격 편집이 들어와도 그 자리에 넣게.
  const htmlImportInputRef = useRef<HTMLInputElement>(null)
  const htmlImportAtRef = useRef<((current: Editor) => number) | null>(null)
  const onHtmlImportRef = useRef<() => void>(() => {
    const ed = editorRef.current
    htmlImportAtRef.current = ed ? anchorPosition(ed, ed.state.selection.from) : null
    htmlImportInputRef.current?.click()
  })
  // 공유 링크로 연 화면은 AI 를 쓰지 않는다(WP-579 「하지 않는 것」) — 슬래시 메뉴의 AI 항목을 뺀다. 공유 여부는 화면이 떠 있는 동안 바뀌지 않는다.
  const aiEnabledRef = useRef(features.ai)

  // 슬래시 확장 — 마운트 시 1회 생성. ctx ref 는 suggestion 콜백(allow/command)에서만 역참조되며
  // 사용자가 '/' 를 입력할 때 ProseMirror 가 호출하므로 렌더 시점에 동기 실행되지 않아 안전하다
  // (RichInput 의 membersRef 패턴 동일 — react-hooks/refs 의 보수적 false positive).
  const slashExtension = useMemo(
    // eslint-disable-next-line react-hooks/refs
    () => createWikiSlashExtension({ canEditRef, onActionRef, onImageInsertRef, onFileInsertRef, onHtmlImportRef, aiEnabledRef }),
    [],
  )
  // 표 단축키 확장 — canEditRef 를 슬래시 확장과 같은 패턴으로 주입(마운트 시 1회 생성).
  // eslint-disable-next-line react-hooks/refs
  const tableShortcutsExtension = useMemo(() => createWikiTableShortcuts({ canEditRef }), [])

  // 본문 이미지 붙여넣기/드래그드롭 업로드(#751). 핸들러는 useCallback 으로 안정화돼 있어
  // useEditor 의 의존성 배열([page.id])에 넣지 않아도 stale closure 가 생기지 않는다.
  // canEditRef 를 넘겨 VIEWER 는 서버 403 전에 클라이언트에서 조용히 막는다(UX 전용, 서버가 최종 판정).
  const { handlePaste, handleDrop, uploadFilesAtCursor } = useWikiImageUpload(page.id, canEditRef, shareToken)

  // 종단 상태면 원격 커서를 숨긴다(WP-292) — 확장은 마운트 시 1회 만들어지므로 ref 로 넘기고, 바뀔 때 메타로 다시 그린다.
  const presenceHiddenRef = useRef(isTerminalStatus(syncStatus))
  // 로그인 사용자 id — 원격 커서에서 내 다른 탭을 빼는 기준(헤더 usePresence 와 같은 값). 확장은 1회 만들어지므로 ref 로 넘긴다.
  const selfUserIdRef = useRef(userId ?? null)
  // ⌘K 링크 넣기(WP-312) — 에디터는 마운트 때 한 번 만들어지므로 최신 열기 함수를 ref 로 읽는다.
  const openLinkInputRef = useRef<() => boolean>(() => false)
  // 본문이 지금 편집 가능한지 — 본문 편집 영역의 역할(편집 가능 textbox · 읽기 전용 document)이 ProseMirror 의 속성 재계산 시점에 최신 값을 읽도록 ref 로 둔다(WP-3255).
  const editableRef = useRef(canEdit)

  const editor = useEditor(
    {
      // '@'(멘션) 과 '/'(AI) 는 char 가 달라 충돌하지 않는다. WikiMention 노드 + 두 suggestion 확장.
      // Placeholder — 빈 본문에서 '/' AI 진입점을 알리는 상시 힌트(미등록이면 빈 페이지에 아무
      // 안내도 없어 AI 기능이 발견 불가였다, #733). showOnlyCurrent=false 여야 포커스 없는
      // 상태에서도 보인다(기본 true 는 커서가 있는 노드에만 표시).
      // presenceHiddenRef 는 커서 플러그인이 트랜잭션 때 읽는다(렌더 중 역참조 아님 — 멘션·슬래시 확장과 같은 react-hooks/refs false positive).
      // eslint-disable-next-line react-hooks/refs
      extensions: wikiEditorExtensions({
        doc: session.doc,
        awareness: presence,
        presenceHiddenRef,
        selfUserIdRef,
        mention: mentionExtension,
        slash: slashExtension,
        tableShortcuts: tableShortcutsExtension,
        // AI 가 꺼진 화면(공유 화면) — 슬래시 메뉴엔 서식·삽입 항목만 남으므로 AI 를 안내하지 않는다.
        placeholder: features.ai ? undefined : "내용을 입력하거나 '/' 를 눌러 블록 추가",
      }),
      // 이미지 붙여넣기·드래그드롭 업로드. 업로드 완료 시 image 노드로 교체된다.
      // ⌘K — 링크 주소 입력. 열었을 때만 true(preventDefault)라 전역 AI 토글은 건너뛰고, 못 열면(노드 선택) AI 가 받는다.
      // Alt+F10 — 떠 있는 링크 버블로 포커스(툴바 진입 관례 키).
      editorProps: {
        // 본문 편집 영역(ProseMirror 루트)의 접근 이름·역할(WP-3255, WCAG 4.1.2) — 이름 없는 입력란으로 읽히던 것을 고친다.
        // 읽기 전용은 textbox 로 두면 스크린리더 브라우즈 모드에서 제목·링크·표 탐색을 잃으므로, 이름을 가질 수 있는 document 역할을 준다.
        // 함수형이라 setEditable 로 속성이 다시 계산될 때 editableRef 의 최신 값을 읽는다.
        attributes: (): Record<string, string> =>
          editableRef.current
            ? { role: 'textbox', 'aria-multiline': 'true', 'aria-label': WIKI_BODY_LABEL }
            : WIKI_READONLY_BODY_ATTRS,
        handlePaste,
        handleDrop,
        handleKeyDown: (view, e) => {
          if (e.altKey && e.key === 'F10') return focusLinkBubble()
          if (!view.editable || !(e.metaKey || e.ctrlKey) || e.shiftKey || e.altKey || !isKKey(e)) return false
          return openLinkInputRef.current()
        },
      },
      // 권한 게이트 — VIEWER 는 본문을 입력할 수 없다(#756). 미설정 시 tiptap 기본값이 true 라
      // 뷰어도 자유롭게 타이핑할 수 있었고, 서버가 편집을 버리므로 입력이 조용히 사라졌다.
      // 스페이스 목록 로딩 중(role undefined)에는 fail-closed 로 false 였다가 아래 effect 가 뒤집는다.
      editable: canEdit,
    },
    [page.id, session.doc],
  )

  // 본문 앱 링크 칩의 카드를 보는 사람 권한으로 받는다(WP-1147).
  useWikiAppLinkChips(editor)
  // 본문 근거 칩(WP-3234) — 이 화면의 녹음 목록에 있는 것만 누를 수 있다. 공유 화면은 전부 글자.
  useWikiRecordingChips(editor, features.recording, recordingList.data)

  // 업로드 중 에디터가 재마운트돼도(셸 전환) 새 뷰에서 업로드를 마무리하도록 살아 있는 뷰를 등록한다.
  useEffect(() => {
    if (!editor) return
    return registerWikiEditorView(page.id, editor.view)
  }, [editor, page.id])

  // insertContent·취소 시 editor 참조를 ref 로도 보관(콜백 스테일 회피).
  const editorRef = useRef(editor)
  useEffect(() => {
    // eslint-disable-next-line react-hooks/immutability
    editorRef.current = editor
  })

  // HTML 블록 「AI로 고치기」(WP-1302) — AI 를 쓰는 화면(공유 화면 아님)·편집 역할일 때만 블록에 내려 준다(없으면 단추가 없다).
  // 「적용」은 다른 AI 넣기와 같은 길(ai-apply 핸드셰이크 → 한 거래)이라 판 기록에 ✦ 로 남는다. 그사이 편집할 수 없게 됐으면 넣지 않는다.
  const htmlEmbedAi = useMemo<WikiHtmlEmbedAi | null>(
    () =>
      features.ai && roleCanEdit
        ? {
            pageId: page.id,
            commit: async (insert, signal) => {
              const apply = await requestAiApply(() => providerRef.current, { canInsert: canInsertAi, signal })
              return apply.commit(insert)
            },
            onResult: refreshAiAttribution,
          }
        : null,
    [features.ai, roleCanEdit, page.id, refreshAiAttribution, canInsertAi],
  )

  // 슬래시 'HTML 파일 넣기'로 고른 파일 — 읽어 변환한 뒤 커서 자리에 모양째 넣는다(붙여넣기 모양 거르기를 지나지 않는 믿는 들여오기).
  const onHtmlFile = useCallback(async (file: File) => {
    const ed = editorRef.current
    if (!ed || !canEditRef.current) return
    const html = await readHtmlFile(file)
    if (html == null || ed.isDestroyed) return
    const at = htmlImportAtRef.current?.(ed)
    htmlImportAtRef.current = null
    importHtmlIntoEditor(ed, html, at)
  }, [])

  // 링크 넣기·고치기·해제·열기(WP-312) — 데스크톱은 버블+팝오버, 터치 셸은 바텀시트.
  const isTouchShell = useIsTouchShell()
  const linkUi = useWikiLinkUi(editorRef)
  const { openInput: openLinkInput, closeInput: closeLinkInput } = linkUi
  useEffect(() => {
    openLinkInputRef.current = () => openLinkInput()
  }, [openLinkInput])

  useEffect(() => {
    // 숨김 여부가 그대로면 다시 그릴 것이 없다 — 새 에디터는 만들 때 이 ref 를 읽는다.
    const hidden = isTerminalStatus(syncStatus)
    if (presenceHiddenRef.current === hidden) return
    presenceHiddenRef.current = hidden
    const view = editor?.view
    if (view && !view.isDestroyed) view.dispatch(view.state.tr.setMeta(wikiPresenceCursorsKey, true))
  }, [editor, syncStatus])

  // 로그인 사용자가 바뀌면(인증 복원 등) 커서를 다시 걸러 그린다.
  useEffect(() => {
    if (selfUserIdRef.current === (userId ?? null)) return
    selfUserIdRef.current = userId ?? null
    const view = editor?.view
    if (view && !view.isDestroyed) view.dispatch(view.state.tr.setMeta(wikiPresenceCursorsKey, true))
  }, [editor, userId])

  // 목록에서 이름을 누르면 그 사람 커서(없으면 그 사람 AI 표식) 위치로 스크롤하고 이름표를 보인다(스펙 §7.1).
  const jumpToPerson = useCallback(
    (p: PresencePerson) => {
      const view = editorRef.current?.view
      // 헤더 목록과 같은 덮개에서 찾는다 — 끊긴 동안 붙잡힌 사람도 마지막 커서 위치로 갈 수 있다.
      if (!view || view.isDestroyed || !presence) return
      const anchor = jumpAnchor(presence.getStates() as AwarenessStates, p)
      if (anchor == null || !scrollToRelative(view, anchor)) return
      revealPresence(view, p.clientIds)
    },
    [presence],
  )

  // 숨길 때의 본문 — 돌아와 따라잡은 변경을 잠깐 표시할 비교 기준(WP-293). 세션 쪽 숨김 처리와 같은 이벤트를 듣는다.
  // 세션이 기준을 잡을 때(첫 동기화를 마쳤을 때)만 잡는다 — 그러지 않으면 resume 이 오지 않는 자리 비움의 스냅샷이 남아 다음 복귀에 쓰인다.
  // ready 게이트가 곧 세션 armAwayBaseline 의 조건(everSynced)이다. 예외는 첫 동기화 전 종단(본문은 ready)뿐인데, 종단은 다시 붙지 않아
  // resume 이 오지 않으므로 스냅샷이 쓰일 일이 없고, 세션이 바뀌면 이 effect 가 감시를 새로 만든다.
  const hiddenDocRef = useRef<ReturnType<typeof watchHiddenDoc> | null>(null)
  useEffect(() => {
    if (!editor || !ready) return
    const watcher = watchHiddenDoc(() => editor.state.doc)
    hiddenDocRef.current = watcher
    return () => {
      watcher.dispose()
      if (hiddenDocRef.current === watcher) hiddenDocRef.current = null
    }
  }, [editor, ready, session])
  // 버전 기록(WP-282) — 열림·선택은 URL 쿼리(?history·?rev). 맨 위 판의 비교 대상은 고른 순간의 라이브 문서 스냅샷이다.
  const getLiveDoc = useCallback(() => editorRef.current?.state.doc ?? null, [])
  // 노트가 지워지거나 접근을 잃으면(accessLost) 열린 버전 기록을 닫는다 — 기록도 더는 받을 수 없다.
  const revisions = useWikiRevisionHistory(page.id, getLiveDoc, {
    liveReady: ready,
    selectionBlocked: aiBusy,
    accessLost: isAccessLost(syncStatus),
  })
  // 버전 기록을 닫으면 누른 ✕·‹ 가 패널과 함께 사라져 초점이 body 로 빠진다(WP-3555) — 여는 자리인 ⋯ 「페이지 메뉴」로 돌린다.
  const pageMenuRef = useRef<HTMLButtonElement>(null)
  useRestoreFocusOnExit(revisions.isOpen, pageMenuRef)
  // 미리보기 중인지(데스크톱 덮개·모바일 전체화면 공통) — 헤더 AI 작성을 막는 기준.
  const previewing = revisions.selectedVersion != null
  // 에디터가 가려졌는지 — 미리보기 중, 또는 모바일에서 버전 기록 전체화면(목록)이 노트를 덮은 동안.
  // 이때 에디터는 마운트된 채 가린다(동기화 연결·미전송 입력·스크롤 위치 유지).
  const editorCovered = previewing || (isMobile && revisions.isOpen)
  // 본문을 지금 편집할 수 있는지 — 편집 권한(canEdit)이 있고 가려지지 않았을 때. 툴바·표 메뉴도 이 값으로 끈다
  // (#root 에 붙어 inert 밖이라, 원격 입력이 shouldShow 를 다시 돌리면 덮개 위로 뜬다).
  const editable = canEdit && !editorCovered
  // 권한이 나중에 확정되거나 바뀌어도 반영 — useEditor 는 [page.id, session.doc] 로만 재생성되므로
  // 위 options 의 editable 은 최초 1회 값이다. 서버가 알린 VIEWER 강등이면 즉시 잠그고, 승격이면 다시 연다. 가려진 동안도 잠근다.
  useEffect(() => {
    // setEditable 이 속성을 다시 계산하기 전에 ref 를 먼저 갱신한다(본문 역할 textbox·document 동기화, WP-3255).
    editableRef.current = editable
    editor?.setEditable(editable)
  }, [editor, editable])
  // 편집할 수 없게 되면(보기 권한 강등·버전 미리보기로 가려짐) 열린 링크 주소 입력을 닫는다 — 문서는 바꾸지 않는다.
  const linkInputOpen = linkUi.input != null
  useEffect(() => {
    if (!editable && linkInputOpen) closeLinkInput(false)
  }, [editable, linkInputOpen, closeLinkInput])
  // 가려지면 에디터 영역에서 포커스를 뺀다 — 숨은 contenteditable·제목 입력으로 타이핑·버블 메뉴가 가지 않게(모바일은 키보드도 내려간다).
  // 본문(ProseMirror)은 tiptap blur, 그 밖의 가려진 영역 안 포커스(제목 input 등)는 그 요소를 직접 blur 한다.
  useEffect(() => {
    if (!editorCovered) return
    editorRef.current?.commands.blur()
    const active = document.activeElement
    if (active instanceof HTMLElement && scrollRef.current?.contains(active)) active.blur()
  }, [editorCovered])
  // 복귀 토스트 "변경 보기" — 버전 기록(데스크톱 패널·모바일 전체화면)을 열고 최신 판을 변경 표시로 고른다.
  // 동작은 최신 값을 ref 로 읽는다 — 값이 바뀌었다고 같은 복귀 결과로 토스트를 다시 띄우지 않게.
  const openLatestRef = useRef(revisions.openLatest)
  useEffect(() => {
    openLatestRef.current = revisions.openLatest
  })
  // 이미 처리한 복귀(세션·순번) — 세션은 페이지별 캐시라 셸 전환·재방문으로 다시 마운트돼도 마지막 resume 이 남아 있다.
  // 마운트 때(또는 세션이 바뀐 순간) 있던 것은 이미 지난 복귀이므로 다시 알리지 않는다. 순번은 세션마다 1부터라 세션별로 비교한다(acceptResume).
  const resumeGateRef = useRef<ResumeGate>({ owner: session, seq: resume?.seq ?? 0 })
  // 돌아와 동기화를 마칠 때마다(resume 이 새 순번) — 2분 넘게 비웠고 남이 고쳤으면 토스트, 바뀐 블록은 잠깐 하이라이트.
  useEffect(() => {
    const { gate, fire } = acceptResume(resumeGateRef.current, session, resume, editor != null)
    resumeGateRef.current = gate
    if (!fire || !resume || !editor) return
    const before = hiddenDocRef.current?.take() ?? null
    // 액션은 누를 때의 최신 함수를 읽는다 — 토스트가 뜬 뒤 URL 이 바뀌면(패널을 손으로 연 경우 등) 그때 함수의 history.open 은 버려진다.
    if (shouldShowAwayToast(resume))
      showAwayToast(resume.editors, () => openLatestRef.current())
    return before ? highlightCatchUp(editor.view, before) : undefined
  }, [resume, editor, session])

  // 슬래시 메뉴 '이미지' 항목이 연 file input 의 onChange 에서 호출된다. useWikiImageUpload 의
  // uploadFilesAtCursor 는 현재 커서 위치에 바로 올리는 전용 진입점이라(#751 C4), 좌표를 역산해
  // handleDrop 용 합성 DragEvent 를 만드는 우회가 필요 없다 — handleDrop 의 내부 가드가 바뀌어도
  // 이 경로가 그 변화를 의도치 않게 상속하지 않는다.
  const insertImagesAtCursor = useCallback(
    (files: FileList | null) => {
      const view = editorRef.current?.view
      if (!view || !files || files.length === 0) return
      uploadFilesAtCursor(view, Array.from(files))
    },
    [uploadFilesAtCursor],
  )

  // 본문 공백 여부 — 빈 페이지 AI CTA 노출 조건. editor.isEmpty 는 리렌더를 유발하지 않으므로
  // 'update' 이벤트에 맞춰 state 로 미러한다(스트리밍 삽입 즉시 CTA 가 사라짐).
  const [bodyEmpty, setBodyEmpty] = useState(true)
  useEffect(() => {
    if (!editor) return
    const sync = () => setBodyEmpty(editor.isEmpty)
    sync()
    editor.on('update', sync)
    return () => {
      editor.off('update', sync)
    }
  }, [editor])

  // 표 툴바의 버튼 활성 상태는 커서 위치에 따라 바뀌는데, 선택 변경은 React 리렌더를
  // 유발하지 않는다(bodyEmpty 와 같은 문제). selectionUpdate 를 state 로 미러해 갱신한다.
  const [, setSelectionTick] = useState(0)
  useEffect(() => {
    if (!editor) return
    const bump = () => setSelectionTick((n) => n + 1)
    editor.on('selectionUpdate', bump)
    return () => {
      editor.off('selectionUpdate', bump)
    }
  }, [editor])

  // 멘션 해소 결과 — 칩 클릭 내비가 spaceId/projectKey/number 를 얻는 데 쓴다. 토큰→칩 변환은 마크다운 파서가,
  // 칩 라벨은 WikiMentionLabelsProvider 가 맡는다(WP-294).
  const { data: pageMentions } = useWikiMentions(page.id)

  // 멘션 칩 클릭 내비게이션 — 칩 노드 attrs 는 {mtype,id} 뿐이라(spaceId/projectKey 없음)
  // useWikiMentions 해소 결과(WikiMentionRef)를 type+id 로 룩업해 라우트를 계산한다.
  // EditorContent 래퍼 div 의 onClick 에 다는 이유: 이 핸들러는 매 렌더 재생성되어 pageMentions
  // 최신값을 닫아 캡처한다(useEditor 옵션에 넣으면 생성 시점 빈 배열을 캡처해 영구 미스). 칩은
  // data-mtype/data-id 를 렌더하므로 closest 로 클릭된 칩을 찾는다.
  const onChipClick = useCallback(
    (e: React.MouseEvent<HTMLDivElement>) => {
      const target = e.target as HTMLElement
      const chip = target.closest('[data-mtype]') as HTMLElement | null
      // 볼 수 없는 대상 칩(공유 화면, WP-579)은 링크가 아니다.
      if (!chip || chip.hasAttribute('data-inaccessible')) return
      const mtype = chip.getAttribute('data-mtype') as WikiMentionType | null
      const id = Number(chip.getAttribute('data-id'))
      if (!mtype || !Number.isFinite(id)) return
      // type+id 로 해소 참조를 찾아 라우트의 spaceId/projectKey/number 를 얻는다.
      const ref: WikiMentionRef | undefined = pageMentions?.find(
        (m) => m.type === mtype && m.id === id,
      )
      if (mtype === 'PAGE') {
        // 공유 화면에서 같은 공유 범위 안 페이지면 링크 안에서 연다(스페이스 주소는 멤버가 아니라 막힌다).
        if (shareToken && sharePages?.some((p) => p.id === id)) {
          e.preventDefault()
          navigate(pagePath(id))
          return
        }
        // PAGE → 해소된 spaceId 가 있어야 위키 페이지 경로를 만들 수 있다.
        if (ref?.spaceId == null) return
        e.preventDefault()
        navigate(routes.pagePath(ref.spaceId, id))
      } else if (mtype === 'ISSUE') {
        // ISSUE → 해소된 projectKey+number 로 이슈 상세 경로.
        if (ref?.projectKey == null || ref.number == null) return
        e.preventDefault()
        navigate(`/projects/${ref.projectKey}/issues/${ref.number}`)
      }
      // USER → 일반 사용자 프로필 라우트가 없어(관리자 전용 settings/users/:id 뿐) 무동작.
    },
    [navigate, pageMentions, shareToken, sharePages, pagePath, routes],
  )

  // 본문 클릭 위임 — 편집 모드의 Ctrl/⌘+클릭 링크 열기(WP-300)를 먼저 보고, 아니면 멘션 칩 내비게이션.
  // 새 탭은 noopener·noreferrer 로 연다(열린 페이지가 window.opener 로 이 탭을 조작하지 못하게).
  const { openSheetFromAnchor } = linkUi
  // 본문 첨부 칩(WP-1545) — 누르면 첨부 뷰어(미리보기·다운로드). 공유 화면이면 공유 토큰 헤더로 받는다.
  const { onClick: openAttachmentChip, openLink: openAttachmentLink, viewer: attachmentViewer } = useWikiAttachmentViewer(shareToken)
  // 터치 편집에서 첨부 칩을 누르면 링크 시트가 뜬다 — 시트의 「미리 보기」가 그 링크 글자(파일 이름)로 뷰어를 연다.
  const previewFromSheet = () => {
    const target = linkUi.sheet
    if (!target) return
    const ed = editorRef.current
    const r = ed && !ed.isDestroyed ? target.resolve(ed) : null
    openAttachmentLink(target.href, r && ed ? ed.state.doc.textBetween(r.from, r.to) : '')
  }
  // 터치 셸 편집 중 칩이 가린 링크 — 링크 시트를 열고, 맨 주소면 커서를 그 자리에 둬 원래 글자를 드러낸다(화살표 키가 없어 달리 고칠 길이 없다).
  const editChipSource = useCallback(
    (ed: Editor, chip: Element) => {
      const { pos, anchor } = chipSource(ed.view, chip)
      if (anchor) openSheetFromAnchor(anchor)
      else ed.chain().focus().setTextSelection(pos + 1).run()
    },
    [openSheetFromAnchor],
  )
  // 터치 셸 편집 중 칩을 눌렀으면 이동·재생 대신 원래 링크를 고치게 하고 true — 그 밖에는 아무것도 하지 않고 false.
  const editIfTouch = useCallback(
    (e: React.MouseEvent, chip: Element): boolean => {
      const ed = editorRef.current
      if (!isTouchShell || !ed?.isEditable) return false
      e.preventDefault()
      editChipSource(ed, chip)
      return true
    },
    [isTouchShell, editChipSource],
  )
  // 지워진 녹음의 흐린 근거 글자(WP-3234) — 터치 편집에서는 탭이 커서를 옮기면 누름 전에 원래 글자로 바뀌므로 기본 동작을 막는다.
  const onBodyMouseDown = useCallback(
    (e: React.MouseEvent<HTMLDivElement>) => {
      if (isTouchShell && editorRef.current?.isEditable && (e.target as Element).closest('[data-wiki-recording-text]')) e.preventDefault()
    },
    [isTouchShell],
  )
  const onBodyClick = useCallback(
    (e: React.MouseEvent<HTMLDivElement>) => {
      // 근거 시각 칩(WP-3234) — 녹음 칸에서 그 자리를 연다. 터치 편집에서도 링크 시트 없이 바로 재생하므로 아래 링크 처리보다 먼저 본다.
      const recordingChip = (e.target as Element).closest<HTMLElement>('[data-wiki-recording]')
      if (recordingChip) {
        e.preventDefault()
        recordingSectionRef.current?.openAt(Number(recordingChip.dataset.recordingId), Number(recordingChip.dataset.atMs))
        return
      }
      // 지워진 녹음의 근거 글자(WP-3234) — 터치 편집에서만 다른 칩처럼 원래 링크를 고치게 하고, 그 밖에는 아무 일도 하지 않는다.
      const goneRecording = (e.target as Element).closest('[data-wiki-recording-text]')
      if (goneRecording) {
        editIfTouch(e, goneRecording)
        return
      }
      // 첨부 칩 — 터치 셸 편집 중엔 앱 링크 칩과 같이 링크 시트로 이름·링크를 고치게 하고(시트의 「미리 보기」로 뷰어), 그 밖엔 뷰어를 연다.
      // 링크 열기(wikiLinkHrefToOpen)보다 먼저 본다 — 칩 주소는 로그인 경로라 새 탭으로 열면 401 이다.
      const attachmentChip = (e.target as Element).closest('[data-wiki-attachment]')
      if (attachmentChip) {
        if (editIfTouch(e, attachmentChip)) return
        openAttachmentChip(e)
        return
      }
      // 앱 링크 칩(WP-1147) — 앱 안에서 이동한다(숨겨 둔 원래 링크의 새 탭 열기 대신). ⌘/Ctrl+클릭은 다른 링크처럼 새 탭.
      const chip = (e.target as Element).closest('[data-app-link-to]')
      if (chip) {
        e.preventDefault()
        // 터치 셸 편집 중엔 떠나지 않는다 — 화살표 키가 없어 칩이 가린 링크를 고치거나 지울 길이 없어진다. 주소에 건 링크면 다른 링크처럼
        // 링크 시트(열기·고치기·해제)를, 맨 주소면 커서를 그 자리에 둬 원래 글자를 드러낸다.
        if (editIfTouch(e, chip)) return
        const to = chip.getAttribute('data-app-link-to')!
        // 앱 밖 화면으로 가는 칩(구성원이 아닌 공유 링크 /s/<token> 등, WP-1474 — chipElement 가 data-app-link-new-tab 을 단다)은 늘 새 탭으로 연다.
        if (e.metaKey || e.ctrlKey || chip.hasAttribute('data-app-link-new-tab')) window.open(to, '_blank', 'noopener,noreferrer')
        else navigate(to)
        return
      }
      // 터치 셸 편집 중 링크 탭 → 링크 시트(WP-312). 보기 전용이면 렌더된 <a target=_blank> 가 그대로 열린다.
      if (isTouchShell && editorRef.current?.isEditable) {
        const anchor = (e.target as Element).closest('.ProseMirror a[href]')
        if (anchor) {
          e.preventDefault()
          openSheetFromAnchor(anchor)
          return
        }
      }
      const href = wikiLinkHrefToOpen(e.target as Element, {
        editable: canEdit,
        modKey: e.metaKey || e.ctrlKey,
      })
      if (href) {
        e.preventDefault()
        window.open(href, '_blank', 'noopener,noreferrer')
        return
      }
      onChipClick(e)
    },
    [canEdit, onChipClick, isTouchShell, openSheetFromAnchor, editIfTouch, navigate, openAttachmentChip],
  )

  // 생성 취소 — ESC 또는 버튼. abort 후 상태 복귀. 결과는 완료 시에만 삽입하므로 받은 부분 결과는 버려진다(WP-255).
  const cancelAi = useCallback(() => {
    abortRef.current?.()
    abortRef.current = null
    setAiBusy(false)
  }, [])


  // 제목 저장 — 디바운스·blur/언마운트 즉시 보냄·일시 실패 재시도는 createTitleSaver 가 맡는다(규칙은 wikiTitleSync).
  // 페이지 전환은 key 로 리마운트되므로 사실상 마운트당 한 번 만든다. mutateAsync 는 최신 함수를 ref 로 읽는다.
  const pageId = page.id
  // 노트 HTML 블록 스크립트 점검 범위(WP-1290) — 공유 링크로 연 화면은 그 토큰으로 조회한다.
  const blockScope = useMemo(() => ({ pageId, shareToken }), [pageId, shareToken])
  const saveTitleRef = useRef(saveTitle.mutateAsync)
  useEffect(() => {
    saveTitleRef.current = saveTitle.mutateAsync
  })
  const titleSaverRef = useRef<TitleSaver | null>(null)
  useEffect(() => {
    const saver = createTitleSaver({
      debounceMs: TITLE_SAVE_DEBOUNCE_MS,
      // mutate 의 호출별 콜백은 마지막 호출에만 불려 겹친 저장의 완료를 놓친다 — 요청마다 끝을 알리도록 promise 로 받는다.
      send: (title) => saveTitleRef.current({ title }),
      onSent: (title) => dispatchTitle({ type: 'sent', title, now: Date.now() }),
      // stale 는 새 입력에 밀린 오래된 요청의 완료 — 최신 실패의 표시를 지우지 않도록 리듀서에 그대로 넘긴다(WP-2951).
      onSettled: (stale) => dispatchTitle({ type: 'settled', stale }),
      onFailed: () => dispatchTitle({ type: 'failed' }),
      onAbandoned: () => dispatchTitle({ type: 'abandoned' }),
      // 재시도마다 쌓이지 않게 연속 실패의 첫 번째에만 알린다 — 새 입력이 들어오면 게이트가 리셋돼 다시 알린다(WP-2951).
      onError: (e, stale) => {
        // 실패 문구를 상태에도 남긴다 — 토스트가 사라진 뒤 제목 아래 안내가 같은 말을 계속 하게(WP-2951).
        // 오래된(밀린) 요청의 실패는 지금 입력란에 있는 제목의 실패가 아니므로 표시는 세우지 않고 알림만 준다.
        if (!stale) dispatchTitle({ type: 'saveError', message: extractApiError(e, '제목을 저장하지 못했습니다') })
        handleApiError(e, '제목을 저장하지 못했습니다')
      },
    })
    titleSaverRef.current = saver
    // 언마운트 — 대기 중인 제목을 보내고(이동해도 마지막 입력을 잃지 않게) 이후 재시도는 멈춘다.
    return () => {
      saver.dispose()
      if (titleSaverRef.current === saver) titleSaverRef.current = null
    }
  }, [pageId])

  // 언마운트 시 진행 중 스트림 정리.
  useEffect(() => {
    return () => {
      abortRef.current?.()
    }
  }, [])

  // 헤더 ⋯ → 삭제 확정. 삭제 후 스페이스 루트로 이동.
  const handleDeleteCurrent = useCallback(() => {
    setConfirmDelete(false)
    del.mutate(page.id, {
      onSuccess: () => navigate(routes.spacePath(spaceId)),
      // 실패하면 알린다 — 예전엔 아무 안내 없이 페이지가 그대로 남았다(WP-602).
      onError: (e) => handleApiError(e, '페이지를 삭제하지 못했습니다'),
    })
  }, [del, page.id, navigate, spaceId, routes])

  // 생성 중 ESC 로 취소.
  useEffect(() => {
    if (!aiBusy) return
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') cancelAi()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [aiBusy, cancelAi])

  // 접근 불가가 되면 스페이스 목록을 다시 받는다 — 멤버에서 빠졌다면 그 스페이스가 목록에서 사라져 아래 목적지가 /wiki 로 바뀐다.
  // 공유 화면이면 공유가 해제·재발급된 것이다 — 화면을 닫는다(WP-579). 콜백은 ref 로 읽어 effect 를 다시 걸지 않는다.
  const onShareClosedRef = useRef(share?.onClosed)
  useEffect(() => {
    onShareClosedRef.current = share?.onClosed
  })
  useEffect(() => {
    if (syncStatus !== 'forbidden') return
    if (shareToken) onShareClosedRef.current?.()
    else void queryClient.invalidateQueries({ queryKey: wikiKeys.spaces() })
  }, [syncStatus, queryClient, shareToken])
  // 종료 안내의 "노트 목록으로" 목적지 — 아직 열 수 있는 스페이스면 그 목록, 아니면 /wiki.
  const listPath = wikiListPath(spaceId, spaces, routes)

  // 본문 스크롤 영역 — 동기화 안내 띠가 sticky 로 붙고, 띠 높이만큼 scrollTop 을 보정하는 기준(WikiSyncNotice).
  const scrollRef = useRef<HTMLDivElement>(null)

  // 본문 칼럼 폭(WP-793) — 기본은 읽기 폭을 가운데에, 「전체 폭」 페이지는 제한 없이 스크롤 영역 끝까지 쓴다.
  const fullWidth = page.fullWidth === true

  // 노트 목차(WP-3209) — 스크롤 영역(scrollRef)과 같은 렌더에 마운트되므로 훅의 스크롤 리스너가 effect 시점에 ref 를 읽을 수 있다.
  // 켠 상태는 기기에 기억(기본 꺼짐). 보기 권한도 같다(editable 과 무관).
  const [tocOn, toggleToc] = usePersistentToggle('wiki.toc.open', false)
  const [tocSheetOpen, setTocSheetOpen] = useState(false)
  const [tocPopoverOpen, setTocPopoverOpen] = useState(false)
  const tocBoxRef = useRef<HTMLDivElement>(null)
  // 회의록 결과 막대 자리(WP-3234) — 스크롤 영역의 형제라 본문을 스크롤해도 오른쪽 아래에 남는다. 녹음 칸이 포털로 그린다.
  const [minutesBarSlot, setMinutesBarSlot] = useState<HTMLDivElement | null>(null)
  // 목차를 둘 수 있는 화면인가 — 공유 화면(features.toc)과 버전 미리보기(editorCovered)에는 두지 않는다.
  const tocAvailable = features.toc && !editorCovered
  const tocLayout = useTocLayout(tocBoxRef, { isMobile, fullWidth }, tocAvailable)
  // 시트·펼침 목록이 닫히지 않고 사라지면(레이아웃 바뀜·목차 못 씀) 열림 상태가 참으로 남아 되돌아왔을 때 저절로 열리므로 되돌린다.
  useEffect(() => {
    /* eslint-disable react-hooks/set-state-in-effect -- 레이아웃·가용성 변화에 맞춘 열림 상태 정리 */
    if (!tocAvailable || tocLayout !== 'sheet') setTocSheetOpen(false)
    if (!tocAvailable || tocLayout !== 'popover') setTocPopoverOpen(false)
    /* eslint-enable react-hooks/set-state-in-effect */
  }, [tocAvailable, tocLayout])
  // 목차가 실제로 보일 때만 계산한다(패널이 켜졌거나 펼침 목록·시트가 열렸을 때) — 안 보이는 목차가 입력·스크롤을 느리게 하지 않게.
  const tocVisible =
    tocAvailable && ((tocLayout === 'panel' && tocOn) || (tocLayout === 'popover' && tocPopoverOpen) || (tocLayout === 'sheet' && tocSheetOpen))
  const toc = useWikiToc(editor, scrollRef, tocVisible)

  // 페이지 틀(Page) — 헤더 여백·높이만 쓰고 본문 칼럼은 wikiBodyColumnClass 가 정한다(노트만 가운데 읽기 폭 / 전체 폭, WP-793).
  // 스크롤 영역은 Page.Body 대신 직접 둔다 — 동기화 안내 띠가 칼럼 밖(스크롤 영역 맨 위)에 붙어야 해서.
  return (
    <Page>
      <WikiPageHeader
        pageMenuRef={pageMenuRef}
        crumbs={crumbs}
        syncStatus={syncStatus}
        // 미리보기 중엔 AI 작성을 막는다 — 결과가 가려진 라이브 노트에 보이지 않게 들어간다.
        aiState={previewing ? 'previewing' : aiState}
        aiBusy={aiBusy}
        aiAttributed={page.aiLastUsedAt != null}
        // 리포트(WP-1483)면 「AI 작성」 / 「AI 작성 · {이름} 수정 {시각}」, 그 밖은 null(「AI 생성」 그대로).
        aiLabel={aiAttributionLabel(page, new Date())}
        pagePath={pagePath}
        // 경로 시작점 = 공간(§B-1, WP-979). 공유 링크 화면은 공간을 모르므로 공유한 맨 위 페이지부터 보인다.
        spaceCrumb={spaceCrumb}
        onAiAction={onHeaderAiAction}
        onDelete={() => setConfirmDelete(true)}
        // 읽기 전용(VIEWER·서버가 강등)이면 삭제 항목을 감춘다(WP-602) — 편집 게이트와 같은 readOnly 를 따른다.
        canDelete={!readOnlyByPermission && features.delete}
        onViewSource={onViewSource}
        onViewHistory={features.history ? revisions.open : undefined}
        // 녹음 올리기 — 켜짐·엔진 있음(usable)·편집 권한·일반 노트일 때만. 수정 잠금은 본문 보호라 녹음을 막지 않는다.
        onUploadRecording={
          recordingList.data?.usable && roleCanEdit && features.recording && page.kind !== 'HTML' ? () => recordingInputRef.current?.click() : undefined
        }
        sharedBy={share && { name: share.sharedByName, canEdit: share.permission === 'EDIT' }}
        presence={(opts) => <WikiPresence {...opts} people={visiblePeople} compact={isMobile} stale={stale} onJump={jumpToPerson} />}
        shared={page.shared === true}
        shareExpired={page.shareExpired === true}
        // 공유는 이 스페이스에 쓸 수 있는 사람(EDITOR 이상)만 바꾼다 — 보기만 하는 사람이 범위를 넓히지 못하게.
        onShare={canShare ? () => setShareOpen(true) : undefined}
        shareTarget={shareTarget}
        fullWidth={fullWidth}
        // 「전체 폭」은 제목처럼 편집할 수 있는 사람(EDITOR 이상·편집 공유 링크)만 바꾼다 — 읽기 전용이면 항목을 두지 않는다.
        onFullWidthChange={readOnlyByPermission ? undefined : (next) => saveFullWidth.mutate({ pageId: page.id, fullWidth: next })}
        editLocked={editLocked}
        // 잠금 토글은 편집 권한(잠금과 무관한 원래 역할)이 있는 사람만 — 서버도 같은 판정이다.
        onEditLockChange={roleCanEdit ? (next) => setEditLock.mutate(next) : undefined}
        editLockSaving={setEditLock.isPending}
        // 저장 중엔 잠근다 — 메뉴가 열린 채라 연타하면 응답 순서가 엇갈려 마지막 누름과 다른 폭이 남을 수 있다.
        fullWidthSaving={saveFullWidth.isPending}
        tocOn={tocOn}
        onToggleToc={tocAvailable && tocLayout === 'panel' ? toggleToc : undefined}
        tocPopover={
          tocAvailable && tocLayout === 'popover'
            ? (opts) => (
                <WikiTocPopover {...opts} items={toc.items} activeIndex={toc.activeIndex} onSelect={toc.scrollToItem} open={tocPopoverOpen} onOpenChange={setTocPopoverOpen} />
              )
            : undefined
        }
        // 좁은 머리 줄(WP-3644)의 ⋯ 「목차」가 같은 목록을 연다.
        onOpenTocPopover={tocAvailable && tocLayout === 'popover' ? () => setTocPopoverOpen(true) : undefined}
        onOpenTocSheet={tocAvailable && tocLayout === 'sheet' ? () => setTocSheetOpen(true) : undefined}
      />
      {/* 본문 줄 + 버전 기록(WP-282) — 에디터 스크롤 영역은 레이어 안 고정 자리에 늘 마운트된다(WikiRevisionLayer).
          미리보기 중엔 버블 툴바·표 메뉴도 끈다 — #root 에 붙어 inert 밖이라, 원격 입력이 shouldShow 를 다시 돌리면 덮개 위로 뜬다. */}
      <WikiRevisionLayer revisions={revisions} pageId={page.id} isMobile={isMobile} canRestore={canEdit} fullWidth={fullWidth}>
        {/* 본문 스크롤 영역 — 원격 삽입 화면 고정은 WikiRemoteScrollAnchor 가 직접 보정하므로 브라우저 스크롤 앵커링은 끈다(이중 보정 방지, WP-293).
            미리보기 중엔 inert 로 가린다(덮개 아래에 그대로 두어 스크롤 위치·동기화·미전송 입력이 남는다). */}
        {/* 목차 줄(WP-3209) — 스크롤 영역과 오른쪽 고정 패널을 나란히 둔다. 본문 칼럼 폭은 그대로. 이 줄의 폭이 패널 가능 여부를 정한다. */}
        <div ref={tocBoxRef} className="flex min-h-0 flex-1">
        {/* 결과 막대를 겹쳐 놓을 상대 위치 래퍼(WP-3234) — 스크롤 영역의 폭·높이는 그대로다. */}
        <div className="relative flex min-h-0 min-w-0 flex-1">
          <div
            ref={scrollRef}
            data-testid="wiki-editor-scroll"
            inert={editorCovered}
            aria-hidden={editorCovered || undefined}
            className="min-h-0 min-w-0 flex-1 overflow-y-auto [overflow-anchor:none]"
          >
            {/* 미전송·접근 불가·삭제됨 등 동기화 안내 — 스크롤 영역 맨 위 sticky 띠(칼럼 밖·BubbleMenu 형제 목록 밖에 둔다). */}
            <WikiSyncNotice status={syncStatus} listPath={listPath} scrollRef={scrollRef} fullWidth={fullWidth} />
            <div data-testid="page-body-content" className={cn('flex flex-col', pageBodyInsetClass, wikiBodyColumnClass(fullWidth))}>
              {/* 선택 텍스트 변형 툴바(톤/번역/확장/축약/다듬기) — 뷰어·생성 중엔 비노출.
                  roleCanEdit(EDITOR/OWNER)일 때만 onCreateIssue 를 전달해 "이슈로 만들기" 버튼을 노출한다.

                  형제 목록의 **맨 앞**에 둔다(시각 위치와 무관): BubbleMenu 는 마운트 시 자기 DOM 노드를
                  트리에서 떼어내(element.remove()) tippy 에 넘기므로, 그 앞에 조건부 형제가 있으면 해당
                  형제가 언마운트될 때 React 가 사라진 앵커에 insertBefore 를 시도해 NotFoundError 로
                  페이지 전체가 죽는다. 맨 앞에 두면 뒤따르는 조건부 노드(충돌 배너·빈 CTA 등)가 안전하다. */}
              <WikiAiBubbleToolbar
                editor={editor}
                disabled={!roleCanEdit || !editable || aiBusy}
                // 링크 주소 입력이 열린 동안은 감춘다.
                suppressed={linkInputOpen}
                onAction={runTransform}
                // 공유 화면(WP-579)은 AI 변형·「이슈로 만들기」 없이 서식·링크만.
                aiHidden={!features.ai}
                onCreateIssue={roleCanEdit && canEdit && features.issueCreate ? onCreateIssue : undefined}
                onLink={() => openLinkInput()}
              />
              <WikiTableToolbar editor={editor} disabled={!editable} />
              {/* 상자 막대(WP-1303) — 상자 통째 선택 때 상자 위에. BubbleMenu 라 조건부 형제보다 앞에 둔다(insertBefore 함정). */}
              <WikiBoxToolbar editor={editor} disabled={!editable} />
              {/* 사진 막대(WP-2524) — 사진 통째 선택 때 사진 위에 폭 단계. BubbleMenu 라 조건부 형제보다 앞에 둔다(insertBefore 함정). */}
              <WikiImageToolbar editor={editor} disabled={!editable} />
              {/* 붙여넣기 칩(WP-1306) — 노트 밖 HTML 을 붙인 자리 아래 「모양 유지 | 글만」. BubbleMenu 라 조건부 형제보다 앞에 둔다(insertBefore 함정). */}
              <WikiPasteChip editor={editor} disabled={!editable} />
              {/* 링크 버블(WP-312). BubbleMenu 라 조건부 형제(표 우클릭 메뉴의 인라인 트리거)보다 앞에 둔다(insertBefore 함정). */}
              <WikiLinkBubble
                editor={editor}
                disabled={!editable || isTouchShell}
                suppressed={linkInputOpen}
                canModify={editable}
                onEdit={() => openLinkInput()}
                onUnlink={linkUi.unlink}
              />
              <WikiTableContextMenu editor={editor} disabled={!editable} />
              {/* 페이지 스타일 고치기 창(WP-1304) — 칩 「페이지 스타일」을 누르면 열린다. 닫혀 있으면 DOM 이 없고 열리면 포털이라 형제 순서와 무관하다. */}
              <WikiPageStyleDialog editor={editor} disabled={!editable} />
              {/* 제목 — 한 줄 값이지만 화면에선 줄바꿈해 보이도록 rows=1 자동 높이 textarea(WP-315·317).
                  개행은 넣지 않는다: Enter 는 아래 핸들러가 본문 이동으로 쓰고, 붙여넣기 등으로 들어온 개행은 공백으로 바꾼다
                  (제목에 개행이 남으면 트리·탭·검색 표시가 깨진다). */}
              <textarea
                ref={titleFieldRef}
                rows={1}
                // 가상 키보드 Enter 는 본문으로 넘어가는 "다음" — 줄바꿈이 아니다.
                enterKeyHint="next"
                value={title}
                readOnly={readOnly}
                onChange={(e) => {
                  // 개행 → 공백(커서 유지).
                  const next = normalizeSingleLineInput(e.target)
                  // 원격(서버) 제목으로 되돌렸고 응답 대기도 없으면 보낼 것이 없다 — 실패 재시도도 버리고 원격 제목을 다시 따른다.
                  if (needsTitleSave(titleSync, next)) titleSaverRef.current?.schedule(next)
                  else titleSaverRef.current?.cancel()
                  dispatchTitle({ type: 'change', title: next })
                }}
                onFocus={() => dispatchTitle({ type: 'focus' })}
                // 떠날 때 대기 중인 제목을 바로 보낸다 — 그 뒤 원격 제목 반영은 저장이 끝난 다음(wikiTitleSync).
                onBlur={() => {
                  titleSaverRef.current?.flush()
                  dispatchTitle({ type: 'blur' })
                }}
                onCompositionEnd={titleEnter.onCompositionEnd}
                onKeyDown={(e) => {
                  // Enter 는 제목에 줄바꿈을 넣지 않고(이후 타이핑이 제목에 이어붙는 것도 막고)
                  // 본문 에디터로 포커스를 넘긴다(#786).
                  titleEnter.handleEnter(e, () => {
                    // commands.focus 는 다음 animation frame 에 포커스를 옮겨, Enter 직후 빠른 타이핑의 앞 글자가
                    // 제목에 붙는다 → view.focus() 로 동기 이동 후 커서만 시작으로 둔다.
                    editor?.view.focus()
                    editor?.commands.focus('start')
                  })
                }}
                placeholder="제목 없음"
                aria-label="페이지 제목"
                // 제목 저장 실패 표시(WP-2951) — 안내가 있는 동안만 칸을 오류로 보고 안내에 잇는다.
                aria-invalid={titleSync.saveError ? true : undefined}
                aria-describedby={titleSync.saveError ? 'wiki-title-save-error' : undefined}
                // 포커스 표시(WP-3155, SC 2.4.7) — 마우스로 눌러도, 읽기 전용이어도 보인다.
                className={`mb-4 block w-full resize-none overflow-hidden rounded-sm border-0 bg-transparent p-0 break-words break-keep outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-4 focus-visible:ring-offset-background placeholder:text-muted-foreground ${pageTitleClass}`}
              />
              {/* 제목 저장 실패 표시(WP-2951) — 알림이 사라져도 실패한 제목이 입력란에 남는 동안은 계속 보인다. 제출 실패 안내라 role=alert(WP-1901). */}
              {titleSync.saveError !== null && (
                <FormError id="wiki-title-save-error" data-testid="wiki-title-save-error">{`이 제목은 저장되지 않았습니다 — ${titleSync.saveError}`}</FormError>
              )}
              {/* 수정 잠금 띠(WP-3210) — 제목 아래·본문 위. 잠기지 않았으면 아무것도 그리지 않는다. */}
              <WikiEditLockBanner page={page} canToggle={roleCanEdit} onUnlock={() => setEditLock.mutate(false)} pending={setEditLock.isPending} focusAfterUnlock={titleFieldRef} />
              {/* WP-301 노트 상단 AI 요약 — 제목 아래·본문 위(시안 A). 본문을 바꾸지 않는 읽기 보조라 뷰어에게도 보인다. */}
              {features.summary && <WikiSummaryCard pageId={page.id} accessLost={isAccessLost(syncStatus)} />}
              {/* 회의 녹음 칸(WP-3232) — 요약 카드 바로 아래. 녹음도 올리는 중도 없으면 아무것도 그리지 않는다. 수정 잠금과 무관하게 보인다. */}
              {features.recording && (
                <WikiRecordingSection
                  ref={recordingSectionRef}
                  pageId={page.id}
                  canEdit={roleCanEdit}
                  minutesBlocked={syncStatus !== 'live' || editLocked}
                  barSlot={minutesBarSlot}
                />
              )}
              {/* 빈 페이지 AI CTA — 초안 작성이 가장 유효한 순간(#733). 본문이 채워지면 사라진다.
                  동기화 연결(live) 뒤에만 보인다 — 처음 열 때 서버 본문이 오기 전 빈 에디터에 잠깐 깜빡이지 않게(WP-287).
                  에디터 아래가 아니라 제목 바로 밑에 둔다: 본문 클릭영역(min-h 300px) 뒤에 두면
                  placeholder 와 300px 떨어져 시각적 연결이 끊긴다.
                  점선 테두리는 디자인시스템에 규정이 없어 일반 border + bg-muted 표면을 쓴다. */}
              {/* 공유 화면(WP-579)은 AI 를 쓰지 않는다 — 편집 공유의 빈 페이지에도 AI 초안 안내를 두지 않는다. */}
              {/* 잠긴 페이지는 AI 작성이 막혀(409) 안내를 두지 않는다 — aiState 는 잠금에도 'ready' 라 editLocked 를 직접 본다. */}
              {features.ai && bodyEmpty && aiState === 'ready' && !editLocked && !aiBusy && syncStatus === 'live' && (
                <div
                  data-testid="wiki-ai-empty-cta"
                  className="mb-4 flex w-fit max-w-full flex-wrap items-center gap-2 rounded-lg border bg-muted px-3 py-2"
                >
                  <AiLabel>AI</AiLabel>
                  {/* bg-muted 표면 위라 text-muted-foreground 는 대비 마진이 좁다(다크에서 muted 는
                      흰색 5% 알파로 표면 명도가 거의 오르지 않음) → 본문색을 쓴다. AI 강조는 AiLabel 담당. */}
                  <span className="text-sm leading-5 text-foreground">
                    빈 페이지입니다. 주제만 알려주면 AI가 초안을 작성합니다.
                  </span>
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    onClick={() => setDraftOpen(true)}
                    data-testid="wiki-ai-empty-draft"
                  >
                    AI 초안 작성
                  </Button>
                </div>
              )}
              {/* 멘션 칩 클릭 내비게이션·링크 Ctrl/⌘+클릭은 래퍼 onClick 에서 위임 처리(closest[data-mtype] / closest a).
                  wiki-editor 클래스는 placeholder CSS 의 스코프(wiki-editor.css).
                  칩 NodeView 는 EditorContent 가 렌더하는 포털이라 라벨 Provider 로 여기만 감싸면 된다(WP-294).
                  클릭 위임은 EditorContent 가 아니라 바깥 div 에 둔다 — 포털은 EditorContent 의 div 형제로 렌더돼
                  React 합성 이벤트가 그 div 의 onClick 까지 버블되지 않는다(바깥 div 는 DOM·React 트리 모두 조상). */}
              {/* 첫 동기화 전엔 본문 대신 skeleton(WP-287) — 빈 문서와 입력 안내가 잠깐 보였다가 서버 본문으로 바뀌지 않게.
                  첫 연결이 끝내 안 되면 skeleton 대신 연결 못 함 안내(붙으면 본문으로). */}
              {ready ? (
                <WikiMentionLabelsProvider pageId={page.id}>
                  <WikiHtmlEmbedAiProvider value={htmlEmbedAi}>
                  <WikiInputRejectedProvider isRejected={isInputRejected}>
                  {/* 노트 HTML 블록 스크립트 차단·점검(WP-1290) — 블록들이 소스를 알리고, 본문 위 줄 하나로 노트 전체를 켜고 끈다. */}
                  <WikiHtmlBlockScopeProvider scope={blockScope}>
                    <WikiHtmlScriptBar />
                    <div onClick={onBodyClick} onMouseDown={onBodyMouseDown} data-presence-stale={stale ? '' : undefined}>
                      <EditorContent
                        editor={editor}
                        // wiki-note-body body-text-scaled: 본문 글자 크기(WP-2269) — 기준 16px × 개인 설정 배율. 제목·코드 비율은 wiki-editor.css.
                        className={`${NOTE_BODY_CLASS} [&_.ProseMirror]:min-h-[300px] [&_.ProseMirror]:outline-none`}
                      />
                    </div>
                  </WikiHtmlBlockScopeProvider>
                  </WikiInputRejectedProvider>
                  </WikiHtmlEmbedAiProvider>
                </WikiMentionLabelsProvider>
              ) : body === 'unreachable' ? (
                <WikiSyncUnreachable />
              ) : (
                <WikiPageSkeleton withTitle={false} testId="wiki-body-skeleton" />
              )}
              {/* 슬래시 메뉴 '이미지' 항목(#751) 전용 숨은 file input. accept 는 서버 매직바이트
                  판정과 동일 집합(SVG 제외 — 서버가 거부한다). 같은 파일을 연속 선택해도 onChange
                  가 다시 발화하도록 선택 직후 value 를 비운다. */}
              <input
                ref={imageInputRef}
                type="file"
                accept="image/png,image/jpeg,image/gif,image/webp"
                className="hidden"
                data-testid="wiki-image-slash-input"
                onChange={(e) => {
                  insertImagesAtCursor(e.target.files)
                  e.target.value = ''
                }}
              />
              {/* 슬래시 메뉴 '파일' 항목(WP-1545) 전용 숨은 file input — 형식 제한 없음(이미지를 고르면 이미지로, 그 밖은 파일 칩으로 들어간다). */}
              <input
                ref={fileInputRef}
                type="file"
                className="hidden"
                data-testid="wiki-file-slash-input"
                onChange={(e) => {
                  insertImagesAtCursor(e.target.files)
                  e.target.value = ''
                }}
              />
              {attachmentViewer}
              {/* 헤더 「녹음 › 파일 올리기」(WP-3232) 전용 숨은 파일 input — 같은 파일을 다시 골라도 change 가 나도록 값을 비운다. */}
              {features.recording && (
                <input
                  ref={recordingInputRef}
                  type="file"
                  accept={RECORDING_ACCEPT}
                  className="hidden"
                  data-testid="wiki-recording-input"
                  tabIndex={-1}
                  aria-hidden="true"
                  onChange={(e) => {
                    const file = e.target.files?.[0]
                    e.target.value = ''
                    if (file) onRecordingFile(file)
                  }}
                />
              )}
              {/* 슬래시 메뉴 'HTML 파일 넣기'(WP-1241) 전용 숨은 파일 input. */}
              <WikiHtmlFileInput inputRef={htmlImportInputRef} testId="wiki-html-import-input" onFile={(f) => void onHtmlFile(f)} />
              {/* 노트→이슈 생성 다이얼로그 — AI 역할 게이트는 onCreateIssue 전달 여부로 이미 처리됨. */}
              <WikiCreateIssueDialog
                open={issueDialog.open}
                initialTitle={issueDialog.title}
                initialBody={issueDialog.body}
                onCreated={onIssueCreated}
                onClose={() => setIssueDialog((s) => ({ ...s, open: false }))}
              />
              {/* 연결된 일정 패널(WP-1703) — 백링크 위. 둘이 이어 나오면 구분선·큰 여백은 위 패널만 갖는다(sibling 선택자).
                  공유 페이지는 features.backlinks 가 꺼져 둘 다 숨는다. */}
              {features.backlinks && (
                <div className="[&>section+section]:mt-4 [&>section+section]:border-t-0 [&>section+section]:pt-0">
                  <WikiLinkedEventsPanel pageId={page.id} />
                  <WikiBacklinksPanel pageId={page.id} />
                </div>
              )}
              {/* 스크린리더용 라이브 리전 — 상시 렌더하고 내부 텍스트만 토글한다.
                  조건부로 노드째 삽입하면 라이브 리전이 등록되기 전에 내용이 들어가 공지가 누락된다. */}
              <div aria-live="polite" aria-atomic="true" className="sr-only">
                {aiBusy ? 'AI 생성 중' : ''}
              </div>
              {/* AI 생성 중 시각 표시 + 취소 — 결과는 완료 시 한 번에 삽입되므로 그동안 헤더 스피너와 함께 진행을 알린다(WP-255). */}
              {aiBusy && (
                <div className="flex items-center gap-2 pt-2 text-xs leading-4 text-muted-foreground">
                  <span className="flex items-center gap-2" data-testid="wiki-ai-busy">
                    <AiLabel>생성 중…</AiLabel>
                    <Button
                      type="button"
                      size="sm"
                      variant="ghost"
                      onClick={cancelAi}
                      data-testid="wiki-ai-cancel"
                    >
                      취소
                    </Button>
                  </span>
                </div>
              )}
            </div>
          </div>
          {/* 미리보기 덮개가 있는 동안은 감춘다(WP-3234). */}
          <div ref={setMinutesBarSlot} className={cn('absolute right-4 bottom-4 z-10', editorCovered && 'hidden')} />
        </div>
        {tocAvailable && tocLayout === 'panel' && tocOn && (
          <WikiTocPanel items={toc.items} activeIndex={toc.activeIndex} onSelect={toc.scrollToItem} />
        )}
        </div>
      </WikiRevisionLayer>
      {/* 모바일 목차 시트(WP-3209) — 항목을 누르면 그 제목으로 이동하고 닫힌다. */}
      {tocAvailable && tocLayout === 'sheet' && (
        <MobileSheetShell
          open={tocSheetOpen}
          onClose={() => setTocSheetOpen(false)}
          title="목차"
          description="노트의 제목 목록입니다. 항목을 누르면 그 제목으로 이동합니다."
          testId="wiki-toc-sheet"
        >
          <div className="flex min-h-0 flex-col px-2 pb-4">
            <WikiTocList
              items={toc.items}
              activeIndex={toc.activeIndex}
              onSelect={(item) => {
                setTocSheetOpen(false)
                toc.scrollToItem(item)
              }}
            />
          </div>
        </MobileSheetShell>
      )}
      {/* draft 토픽 입력 — 확인 시 prompt 로 draft 액션 실행. 상한·안내(서버 WikiAiRequest.prompt 상한 4000자)는 WikiAiDraftDialog 가 정한다(WP-2675). */}
      <WikiAiDraftDialog
        open={draftOpen}
        onConfirm={(topic) => {
          draftConfirmedRef.current = true
          runAction('draft', topic)
        }}
        onClose={() => setDraftOpen(false)}
        onCloseAutoFocus={focusTitleIfLost}
      />
      <WikiDeletePageDialog
        open={confirmDelete}
        onOpenChange={setConfirmDelete}
        pageTitle={title}
        hasChildren={pageHasChildren}
        onConfirm={handleDeleteCurrent}
      />
      {/* 링크 주소 입력(데스크톱 팝오버·터치 시트)과 터치 링크 시트(WP-312). */}
      <WikiLinkInput ui={linkUi} touch={isTouchShell} />
      {linkUi.sheet && (
        <WikiLinkActionSheet
          open
          href={linkUi.sheet.href}
          canModify={editable}
          onClose={linkUi.closeSheet}
          onEdit={linkUi.editFromSheet}
          onUnlink={linkUi.unlinkFromSheet}
          onPreview={previewFromSheet}
        />
      )}
      {/* 공유 창은 이 스페이스 편집자 이상만 — 읽기 전용(VIEWER)·공유 화면(멤버 아님)엔 두지 않아 공유 상태도 조회하지 않는다. */}
      {canShare && (
        <WikiShareDialog
          open={shareOpen || shareParamOpen}
          onOpenChange={(open) => {
            setShareOpen(open)
            // 알림으로 연 표시(?share=1)는 닫을 때 지운다 — 남아 있으면 계속 열린 채로 그려진다.
            if (!open && shareParamOpen) clearShareParam()
          }}
          pageId={page.id}
          spaceId={spaceId}
          pageTitle={title}
          childCount={descendantCount}
          onOpenPage={(id) => navigate(pagePath(id))}
        />
      )}
      <WikiMarkdownSourceDialog
        open={sourceOpen}
        onOpenChange={setSourceOpen}
        title={title}
        markdown={sourceMarkdown}
      />
    </Page>
  )
}
