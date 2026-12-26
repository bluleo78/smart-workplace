import { Ban, Download, History, Link2, Loader2, Lock, Pencil, Save, Share2, Unlock, Upload, X } from 'lucide-react'
import { type ReactNode, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { flushSync } from 'react-dom'
import { useNavigate } from 'react-router-dom'
import { toast } from 'sonner'

import { Breadcrumb, type BreadcrumbItem } from '@/components/layout/Breadcrumb'
import { Page } from '@/components/layout/Page'
import { useHeaderTier } from '@/components/layout/useHeaderTier'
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
import { FormError } from '@/components/ui/form-field'
import { useAuth } from '@/hooks/useAuth'
import { useDebounceValue } from '@/hooks/useDebounceValue'
import type { HtmlFlushedSource } from '@/hooks/useHtmlTextEdit'
import { useIsMobile } from '@/hooks/useIsMobile'
import { useLastPresent } from '@/hooks/useLastPresent'
import { focusLost } from '@/hooks/useRestoreFocusOnExit'
import { useSingleLineEnter } from '@/hooks/useSingleLineEnter'
import { extractApiErrorCode, isNotFoundOrForbiddenError, isVersionConflictError } from '@/lib/api-error'
import { BUSY_OUTLINE_CLASS, busyPrimaryProps, LOCKED_FIELD_CLASS, preventHeldEnter } from '@/lib/busyControl'
import { copyToClipboard } from '@/lib/copyToClipboard'
import { HTML_DOCUMENT_CANVAS_CLASS } from '@/lib/sandboxedHtml'
import { ghostToggleClass } from '@/lib/selectionStyles'
import { cn } from '@/lib/utils'

import { HTML_LOCKED_CODE, useSaveHtml, useSaveTitle, useSetPageEditLock } from '../../../hooks/queries/useWikiMutations'
import { useWikiSpaces } from '../../../hooks/queries/useWikiSpaces'
import { useWikiTree } from '../../../hooks/queries/useWikiTree'
import { isEditRole } from '../../../lib/collab/collabStatus'
import { EDIT_LOCKED_REASON, isEditLocked } from '../../../lib/wiki/editLock'
import type { WikiHtmlLockStatus, WikiPageDetail, WikiPageSummary } from '../../../types/wiki'
import { CompactTooltip } from '../CompactTooltip'
import { breadcrumbOrSelf, buildBreadcrumb } from '../wikiBreadcrumb'
import { WikiEditLockBadge } from '../WikiEditLockBadge'
import { WikiEditLockBanner } from '../WikiEditLockBanner'
import { NoteScriptFrame, WikiHtmlBlockScopeProvider, WikiHtmlScriptBar } from '../wikiHtmlBlockSecurity'
import { WikiHtmlFileInput } from '../WikiHtmlFileInput'
import { readHtmlFile } from '../wikiHtmlImportInsert'
import { useWikiRoutes } from '../WikiRoutesContext'
import { canManageShare, countDescendants } from '../wikiShare'
import { WikiShareDialog } from '../WikiShareDialog'
import { WikiShareStateBadge } from '../WikiShareStateBadge'
import { type HtmlSaveRequest, useHtmlEditSession, useWikiHtmlLock } from './useHtmlEditSession'
import { useHtmlTitleEdit } from './useHtmlTitleEdit'
import { downloadHtmlSource, rejectOversizedHtmlSource } from './wikiHtmlDocument'
import { type HtmlHeaderMenuItem, WikiHtmlHeaderMenu } from './WikiHtmlHeaderMenu'
import { holderLabel, htmlLockBannerText, isSameHtmlLock, lockLossCause } from './wikiHtmlLock'
import { WikiHtmlRevisionDialog } from './WikiHtmlRevisionDialog'
import { WikiHtmlVisualEditor, type WikiHtmlVisualEditorHandle } from './WikiHtmlVisualEditor'

/** 머리 줄 단계 한계값(WP-3644) — 머리 줄 폭이 이보다 좁으면 compact·narrow. */
const HEADER_TIER_LIMITS = { compact: 720, narrow: 608 }

/** 소스 칸을 고치는 동안 미리보기를 다시 그리기까지 기다리는 시간(ms) — 글자마다 스크립트를 다시 돌리지 않게(HTML 블록과 같은 값). */
export const HTML_DOCUMENT_PREVIEW_DEBOUNCE_MS = 500

/**
 * 머리줄 보조 단추(다시 올리기·원본 내려받기·버전 기록)의 글자 — 아주 넓은 화면(2xl)에서만 보이고 그보다 좁으면 아이콘만 둔다(글자는 화면 낭독기·title 로 남는다).
 * 「보기 | 편집 | 소스」·저장·취소까지 한 줄에 서면 1280px 화면에서 머리줄 가운데의 AI 칩 아래로 단추가 들어가 눌리지 않았다(WP-1308).
 */
const COMPACT_LABEL = 'max-2xl:sr-only'

/**
 * 더는 저장되지 않는 편집의 위 띠(권한 상실 WP-3469 · 잠금 상실 WP-3476) — 까닭을 알리고 「소스 복사」를 둔다. children 은 그 앞에 둘 단추(「잠금 풀기」).
 */
function UnsavedEditBanner({ testId, text, onCopy, children }: { testId: string; text: string; onCopy: () => void; children?: ReactNode }) {
  return (
    <div
      data-testid={testId}
      className="flex shrink-0 flex-wrap items-center gap-2 border-b border-destructive/40 bg-destructive/10 px-4 py-2 text-sm text-foreground"
    >
      <Ban className="size-4 shrink-0 text-destructive" aria-hidden="true" />
      <span role="alert" className="min-w-0 flex-1">
        {text}
      </span>
      {children}
      <Button type="button" size="sm" variant="outline" onClick={onCopy} data-testid={`${testId}-copy`}>
        소스 복사
      </Button>
    </div>
  )
}

/** 보는 방식 — 보기(격리 iframe)·소스(읽기 전용)·편집(잠금을 쥐고 고친다 — 아래 EditScreen 둘 중 하나). */
type HtmlViewMode = 'view' | 'source' | 'edit'

/**
 * 편집 중 화면(WP-1309) — 보이는 화면에서 글자 고치기(visual, 기본) 또는 소스 + 미리보기(source). 둘 다 같은 편집 세션 소스를 고친다.
 * visual 은 그 화면을 띄운 기준 원본(base)과 세대(key — 바뀌면 화면을 새로 띄워 고친 목록·토큰을 비운다).
 */
type EditScreen = { kind: 'visual'; base: string; scripts: string; key: number } | { kind: 'source' }

/** 다른 창에서 내가 편집 중일 때 다시 올리기·되돌리기를 막는 이유 — 서버가 편집 세션 없는 쓰기를 막는다. */
const LOCKED_ELSEWHERE_BY_ME = '다른 창에서 편집 중입니다 — 그 창에서 저장하거나 취소한 뒤 할 수 있습니다'
/** 문서가 flush 에 답하지 않았을 때의 안내(WP-3505) — 「저장」(보내지 않음)·「소스」 전환(옮김)·「소스 복사」(복사함). */
const SAVE_UNANSWERED = '문서가 응답하지 않아 마지막으로 고친 내용을 받지 못해 저장하지 않았습니다. 잠시 뒤 다시 저장하거나 「소스」에서 확인하고 저장해 주세요'
const SOURCE_UNANSWERED = '문서가 응답하지 않아 마지막으로 고친 내용이 빠졌을 수 있습니다. 소스를 확인해 주세요'
/** 문서가 답하지 않는 동안 스크립트 스위치를 바꿨을 때의 안내(WP-3505) — 받은 것까지로 다시 띄웠다. */
const SWITCH_UNANSWERED = '스크립트 설정은 바꿨지만, 문서가 응답하지 않아 마지막으로 고친 내용이 빠졌을 수 있습니다. 내용을 확인해 주세요'
/** 문서의 답을 기다리는 사이 AI 「적용」 등으로 편집 화면이 바뀌어 누른 일(「저장」·「소스」·「소스 복사」)을 멈췄을 때의 안내(WP-3505). */
const SCREEN_CHANGED = '문서의 응답을 기다리는 사이 편집 화면이 바뀌어 멈췄습니다. 바뀐 내용을 확인하고 다시 눌러 주세요'
const COPIED = '고치던 소스를 복사했습니다'
const COPIED_UNANSWERED = '고치던 소스를 복사했습니다. 문서가 응답하지 않아 마지막으로 고친 내용은 빠졌을 수 있습니다'
/** 편집 세션이 열린 동안 「수정 잠금」을 막는 이유(WP-3210) — 잠그면 저장이 409 로 거절돼 헷갈린다. */
const LOCK_WHILE_EDITING = '편집 중에는 잠글 수 없습니다 — 저장하거나 취소한 뒤 잠그세요'
/** 이 창에서 편집하는 동안 되돌리기를 막는 이유. */
const RESTORE_WHILE_EDITING = '편집 중에는 되돌릴 수 없습니다 — 저장하거나 취소한 뒤 되돌리세요'

/** 공유 링크로 연 화면(WP-579) — 보기만 한다(원본 내려받기는 된다). 트리·경로는 링크로 볼 수 있는 페이지로 그린다. */
export interface WikiHtmlDocumentShare {
  token: string
  pages: WikiPageSummary[]
  sharedByName: string
}

/**
 * 「HTML 문서」 페이지 화면(WP-1307) — 원본 HTML 을 그대로 보관·표시하는 페이지. 블록 편집기(동기화 서버)를 쓰지 않는다
 * (서버가 HTML 페이지의 동기화 접근을 409 로 막는다).
 *
 * - 보기: 격리 iframe — allow-same-origin 이 없어 스크립트·차트는 돌아도 앱 로그인 정보·화면에는 닿지 못한다. 스크립트는 노트 블록과 같이 기본 멈춤이고
 *   제목 줄 아래 스크립트 줄의 스위치로 켠다(WP-1290 — 노트 단위 AI 보안 점검).
 * - 소스: 원본 HTML 을 읽기 전용으로 본다.
 * - 편집(편집자만, WP-1308): 잠금을 얻고 고친다. 처음엔 보이는 화면 편집(WP-1309 — 원본 화면에서 글자를 눌러 고치고, 차트 등은 고르기 + AI로 고치기),
 *   편집 중 「소스」를 누르면 왼쪽 소스 칸 + 오른쪽 늦춘 미리보기, 「편집」으로 돌아오면 고친 소스로 화면을 다시 띄운다. 「저장」은 고치기 시작한 version 으로
 *   PUT(version 충돌 409 면 알리고 다시 받은 version 으로 기준을 옮긴다 — 소스는 남기고, 다시 저장하면 바꾼다), 「취소」는 잠금을 풀고 고친 내용을 버린다.
 *   신호·저장이 403·404 로 거절되면(권한 상실·문서 없음, WP-3469) 위 띠로 저장되지 않는다고 알리고 고치던 내용을 화면에 남긴다.
 *   잠금을 잃었는데 마지막 입력이 남지 않았을 때도 같다(WP-3476).
 *   「저장」이 끝날 때까지는 보이는 화면(AI 칸 포함)·소스 칸의 입력을 막는다 — 성공하면 편집이 닫혀 그사이 고친 것이 사라진다(WP-3593).
 *   보이는 화면의 문서가 답하지 않아 iframe 에 남은 입력을 못 받았으면 「저장」은 보내지 않고, 「소스」·「소스 복사」·스크립트 스위치는 빠졌을 수 있다고 알린다(WP-3505).
 *   다른 사람에겐 위 띠 「○○ 님이 편집 중입니다」를 띄우고 편집·다시 올리기를 막는다(서버도 막는다). 스페이스 소유자는 「잠금 풀기」로 강제로 푼다.
 * - 다시 올리기: 고른 파일 원본으로 바꾼다(지금 version 기준). 원본 내려받기: octet-stream Blob 저장(앱 창은 이동하지 않는다).
 * - 공유: 노트와 같은 공유 창(스페이스 편집자만). 버전 기록: 판 목록 + 원본 미리보기 + 되돌리기(편집자만).
 * - 삭제·권한 상실(WP-3636): goneNotice 를 받으면 문서·단추 대신 그것을 그린다. 편집 중이거나 이어 고칠지 묻는 중이면 고치던 글을 잃지 않게 그대로 두고,
 *   편집 중이면 권한 상실 띠로 알린다. 저장하지 못한 제목은 지킬 곳이 없어 함께 사라진다.
 * - 제목: 편집자는 제목 칸에서 고친다(제목만 저장 — 노트와 같은 REST). 저장하지 못하면 친 제목을 칸에 남기고 제목 아래에 알린다(WP-3575).
 */
export function WikiHtmlDocumentView({
  page,
  spaceId,
  share,
  goneNotice,
  holdGoneNotice = false,
}: {
  page: WikiPageDetail
  spaceId: number
  share?: WikiHtmlDocumentShare
  /** 문서가 지워졌거나 볼 수 없게 됐을 때 대신 그릴 안내(WP-3636). */
  goneNotice?: ReactNode
  /** 내가 지우는 중이라 곧 다른 화면으로 옮긴다 — 안내를 그리지 않고 문서를 둔다. 편집 세션은 그대로 끝나, 떠날 때 지운 문서에 임시 저장을 보내지 않는다(WP-3636). */
  holdGoneNotice?: boolean
}) {
  const navigate = useNavigate()
  const isMobile = useIsMobile()
  const routes = useWikiRoutes()
  const { data: spaces } = useWikiSpaces()
  const role = share ? undefined : spaces?.find((s) => s.id === spaceId)?.role
  // 공유 링크 화면은 보기만 — 편집 공유여도 원본 저장은 스페이스 멤버 화면에서 한다(WP-1307 결정).
  const canEdit = !share && role != null && isEditRole(role)
  const canShare = canManageShare(role, share != null)
  const { data: spaceTree } = useWikiTree(share ? null : spaceId)
  const tree = share ? share.pages : spaceTree
  const html = page.html ?? ''
  // 스크립트 점검 범위(WP-1290) — 공유 링크로 연 화면은 그 토큰으로 조회한다.
  const blockScope = useMemo(() => ({ pageId: page.id, shareToken: share?.token }), [page.id, share?.token])

  // 편집 잠금(WP-1308) — 공유 링크 화면은 보기만 해서 잠금을 보지 않는다. mine·강제 풀기는 내 id·스페이스 역할로 가린다.
  const { user } = useAuth()
  const { data: lock } = useWikiHtmlLock(page.id, !share, { userId: user?.id, role })
  const saveHtml = useSaveHtml(spaceId)
  // 수정 잠금(WP-3210) — 잠긴 동안 편집·다시 올리기·제목·버전 복원을 막는다(서버도 409 PAGE_EDIT_LOCKED). 토글은 편집 권한자만.
  const editLocked = isEditLocked(page)
  const setEditLock = useSetPageEditLock(page.id)
  // 편집 중 화면 — 편집을 시작할 때(새로·이어 고치기) 시작 소스로 보이는 화면을 띄운다. 편집이 끝나면 그대로 두고 다음 시작이 덮는다(편집 중에만 읽는다).
  const [screen, setScreen] = useState<EditScreen>({ kind: 'source' })
  // 마지막 화면 세대 — 화면을 바꿀 때마다 바로 올린다. 문서의 답을 기다리던 쪽이 다시 그리기 전에도 그사이 화면이 바뀐 것을 알게(WP-3505).
  const screenKeyRef = useRef(0)
  const changeScreen = (next: (key: number) => EditScreen) => {
    screenKeyRef.current += 1
    setScreen(next(screenKeyRef.current))
  }
  /**
   * 기준 원본으로 보이는 화면을 (다시) 띄운다 — 세대를 올려 화면을 새로 만든다. scripts 는 노트 스크립트 허용을 따질 소스(WP-1290) —
   * 편집을 열 때·소스에서 돌아올 때·AI 적용 때는 base 와 같고, 스위치가 바뀌어 다시 띄울 때(rebaseVisual)는 앞 것을 그대로 둔다.
   */
  const showVisual = (base: string, scripts: string = base) =>
    changeScreen((key) => ({ kind: 'visual', base, scripts, key }))
  // 저장이 version 충돌(코드 없는 409)로 막혔는지 — 다시 받은 페이지의 version 으로 기준을 옮겨, 다음 「저장」이 같은 409 에 갇히지 않게 한다.
  // 잠금 409(HTML_LOCKED·PAGE_EDIT_LOCKED)에는 옮기지 않는다 — 그 사람이 저장한 뒤의 다음 「저장」이 알림 없이 덮게 된다(WP-3476).
  // 먼저 저장된 남의 내용은 서버가 버전 기록에 남기므로, 알림을 본 뒤 다시 저장하면 지금 소스로 바꾸고 되돌릴 수도 있다.
  // 잠금을 쥔 동안엔 서버가 다른 쓰기를 막으니 이 409 는 「편집」으로 잠금을 얻기 직전에 끼어들었거나 잠금을 잃은 사이의 저장에서 생긴다(useHtmlEditSession.rebase).
  const [conflicted, setConflicted] = useState(false)
  // 저장하는 동안 입력을 막는다(WP-3593) — 저장에 성공하면 편집이 닫히므로 보낸 뒤 고친 것은 말없이 사라진다.
  // saveHtml.isPending 은 다시 올리기와 함께 쓰고 flush 동안엔 false 라 따로 둔다.
  const [savingInput, setSavingInput] = useState(false)
  // 편집을 새로 시작하면 앞 편집의 충돌 표시를 버린다 — 남으면 나중에 받은 version 으로 기준이 알림 없이 옮겨져 남의 저장을 덮는다(WP-3476).
  const onBegin = (start: string) => {
    setConflicted(false)
    // 저장 중 「취소」하고 다시 「편집」하면 앞 저장의 막힘을 물려받지 않는다(WP-3593).
    setSavingInput(false)
    showVisual(start)
  }
  const visualRef = useRef<WikiHtmlVisualEditorHandle>(null)
  // 보내고 있는 「저장」 — 응답 전에 화면을 떠나면 편집 세션이 그 결과를 기다린다(WP-3523).
  const savingRequestRef = useRef<HtmlSaveRequest | null>(null)
  const session = useHtmlEditSession(page.id, {
    lock,
    saving: saveHtml.isPending,
    savingRequestRef,
    userId: user?.id,
    onBegin,
    // 보이는 화면일 때만 남은 입력이 있다 — 소스 화면은 입력이 바로 세션에 들어간다.
    flushInput: (waitMs) => visualRef.current?.flush(waitMs),
  })
  const draft = session.editing
  // 편집 중에 문서가 지워졌거나 볼 수 없게 됐다(WP-3636) — 신호·저장이 거절되기를 기다리지 않고 바로 저장되지 않는다고 알린다.
  // 「취소」의 잠금 풀기가 거절돼도 실패로 알리지 않는다.
  const { markAccessLost } = session
  const goneWhileEditing = goneNotice != null && draft != null && draft.lost !== 'access'
  useEffect(() => {
    if (goneWhileEditing) markAccessLost()
  }, [goneWhileEditing, markAccessLost])
  const lockedByOther = lock?.locked === true && !lock.mine
  // 띠·막힌 단추가 함께 쓰는 이유 문구 — 한 번만 만든다.
  const lockText = lockedByOther ? htmlLockBannerText(lock) : undefined
  // 이 창 밖에서 누가(남·내 다른 창) 편집 중 — 편집 세션 없는 쓰기(다시 올리기·되돌리기)를 서버가 막으므로 화면도 막는다.
  const lockedElsewhere = lock?.locked === true && !draft
  // 소스(읽기 전용) 보기 — 편집 중이 아닐 때만 의미가 있다.
  const [showSource, setShowSource] = useState(false)
  const mode: HtmlViewMode = draft ? 'edit' : showSource && !share ? 'source' : 'view'
  if (conflicted && draft && page.version !== draft.baseVersion) {
    session.rebase(page.version)
    setConflicted(false)
  }
  // 「잠금 풀기」(스페이스 소유자) 확인 창 — 편집하던 사람의 내용은 마지막으로 자동 임시 저장된 내용까지 그 사람의 임시 저장본으로 남는다.
  // 창을 연 때의 잠금을 붙들어 그 사람을 보이고 그 사람만 푼다(WP-3506) — 열어 둔 사이 쥔 사람이 바뀌어도 확인한 적 없는 편집을 끝내지 않게.
  const [forceTarget, setForceTarget] = useState<WikiHtmlLockStatus | null>(null)
  // 닫히는 동안에도 연 때의 이름을 보인다(그리기에만 쓴다).
  const shownForceTarget = useLastPresent(forceTarget)
  const [shareOpen, setShareOpen] = useState(false)
  const [historyOpen, setHistoryOpen] = useState(false)
  const uploadRef = useRef<HTMLInputElement>(null)
  const previewSource = useDebounceValue(draft?.html ?? '', HTML_DOCUMENT_PREVIEW_DEBOUNCE_MS)

  // flush 를 기다리는 사이 바뀐 편집 세션(version 옮김 등)을 보려고 ref 로도 쥔다.
  const draftRef = useRef(draft)
  useEffect(() => {
    draftRef.current = draft
  })
  /** 보이는 화면에서 고친 결과(원본에 되돌린 소스) — 달라졌을 때만 편집 세션에 넣는다(임시 저장·10분 규칙의 입력). */
  const onVisualChange = (next: string) => {
    if (draftRef.current && next !== draftRef.current.html) session.change(next)
  }
  /**
   * 지금 고친 소스 — 보이는 화면이면 iframe 에 남은 입력까지 받아 되돌린다. 문서가 답하지 않았으면 complete=false(받은 것까지의 소스, WP-3505).
   * 받는 사이 그 편집이 끝났으면(취소 뒤 새 편집 포함) null — 옛 소스를 새 편집에 넣지 않는다. 편집은 그대로인데 화면의 기준이 바뀌었어도(AI 「적용」 등)
   * 받은 소스는 옛 것이라 버리고, 누른 일이 멈췄다고 알린 뒤 null 이다(WP-3505).
   */
  const latestSource = async (): Promise<HtmlFlushedSource | null> => {
    const token = session.lockToken()
    const key = screenKeyRef.current
    let next: HtmlFlushedSource | null = null
    if (screen.kind === 'visual' && visualRef.current) next = await visualRef.current.flush()
    else if (draftRef.current) next = { html: draftRef.current.html, complete: true }
    if (session.lockToken() !== token) return null
    if (screenKeyRef.current !== key) {
      toast.warning(SCREEN_CHANGED, { id: `html-edit-screen-changed-${page.id}` })
      return null
    }
    if (next) onVisualChange(next.html)
    return next
  }
  /** 권한·잠금 상실 띠의 「소스 복사」(WP-3469·WP-3476) — 저장하지 못할 수 있으니 iframe 에 남은 입력까지 담아 클립보드로 내보낸다. */
  const copySource = async () => {
    const source = await latestSource()
    if (source) await copyToClipboard(source.html, { success: source.complete ? COPIED : COPIED_UNANSWERED })
  }
  const toSourceRef = useRef(false)
  /** 편집 중 「소스」 — 보이는 화면에서 고친 것을 소스에 넣고 소스 + 미리보기로. */
  const toSourceView = async () => {
    // 답을 기다리는 사이 또 누르면 넘긴다 — 뒤 것이 앞 것이 바꾼 화면을 보고 멈췄다고 알리지 않게.
    if (toSourceRef.current) return
    toSourceRef.current = true
    const source = await latestSource().finally(() => {
      toSourceRef.current = false
    })
    if (!source) return
    changeScreen(() => ({ kind: 'source' }))
    if (!source.complete) toast.warning(SOURCE_UNANSWERED, { id: `html-edit-source-unanswered-${page.id}` })
  }
  /** 편집 중 「편집」 — 소스에서 고친 것으로 보이는 화면을 다시 띄운다. */
  const toVisualView = () => {
    const cur = draftRef.current
    if (cur) showVisual(cur.html)
  }
  /** 노트 스크립트 스위치가 바뀜(보이는 화면) — 고친 것까지 소스에 넣고 그 소스로 다시 띄운다. 허용을 따질 소스는 그대로(고친 글자는 스크립트를 더하지 못한다). */
  const rebaseVisual = ({ html, complete }: HtmlFlushedSource) => {
    // 남은 입력을 받는 사이 화면이 바뀌었으면(AI 「적용」·「소스」) 옛 소스로 덮지 않는다 — 다음 화면은 바뀐 스위치로 뜬다(WP-3505).
    if (screen.kind !== 'visual' || screen.key !== screenKeyRef.current) return
    onVisualChange(html)
    showVisual(html, screen.scripts)
    if (!complete) toast.warning(SWITCH_UNANSWERED, { id: `html-edit-switch-unanswered-${page.id}` })
  }
  /** AI 「적용」(보이는 화면) — 결과로 소스를 통째로 바꾸고 화면을 그 소스로 다시 띄운다(저장은 「저장」). */
  const replaceFromAi = (next: string) => {
    session.change(next)
    showVisual(next)
  }

  // 제목 — 저장이 성공할 때까지 내 입력을 쥐고, 실패하면 까닭을 제목 아래에 알린다(WP-3575).
  const saveTitle = useSaveTitle(spaceId, page.id, share?.token)
  const titleEdit = useHtmlTitleEdit({
    serverTitle: page.title,
    readOnly: editLocked,
    save: (next) => saveTitle.mutateAsync({ title: next }),
  })
  const titleEnter = useSingleLineEnter()
  // 수정 잠금 띠의 「잠금 해제」를 키보드로 누른 뒤 초점이 돌아올 자리(WP-3554).
  const titleFieldRef = useRef<HTMLInputElement>(null)

  const pagePath = (id: number) => (share ? `/wiki/share/${share.token}/pages/${id}` : routes.pagePath(spaceId, id))
  const crumbs = useMemo(
    () => breadcrumbOrSelf(buildBreadcrumb(tree ?? [], page.id), { id: page.id, title: page.title }, tree != null),
    [tree, page.id, page.title],
  )
  const spaceName = share ? undefined : spaces?.find((s) => s.id === spaceId)?.name
  const breadcrumbItems: BreadcrumbItem[] = [
    ...(spaceName != null ? [{ key: 'space', label: spaceName, title: spaceName, to: routes.spacePath(spaceId), testId: 'wiki-breadcrumb-space' }] : []),
    ...crumbs.map((c, i) =>
      i === crumbs.length - 1
        ? { key: c.id, label: c.title || '제목 없음', title: c.title, testId: 'wiki-breadcrumb-current' }
        : { key: c.id, label: c.title || '제목 없음', title: c.title, to: pagePath(c.id), testId: 'wiki-breadcrumb-ancestor' },
    ),
  ]

  // 「저장」을 받는 중(flush 를 기다리는 사이 ~ 저장 요청이 끝날 때까지) 다시 누른 것은 무시한다(단추는 꺼지지 않는다) — 같은 잠금 표지로 PUT 이 두 번 가면
  // 뒤 것이 (앞 저장이 잠금을 풀어) 실패·충돌로 잘못 알려진다.
  const savingRef = useRef(false)
  const inputBlocked = session.inputBlocked || savingInput
  const visualGuardRef = useRef<HTMLDivElement>(null)
  // inert 는 새 클릭·Tab 만 막고 이미 초점을 쥔 iframe 의 타자는 받는다 — 막히는 순간 편집 화면에 초점이 남았으면 빼낸다(단추를 눌러도 초점이 안 옮는 Safari,
  // 편집을 저절로 끝내기 전 마지막 신호를 기다릴 때). layout effect 라 「저장」의 flushSync 안에서 flush 를 묻기 전에 돈다.
  // 빼낸 요소는 기억했다가 막힘이 풀려 편집을 이어 갈 때 돌려준다 — 그사이 사라졌거나 초점이 다른 곳으로 갔으면 그대로 둔다(WP-3593).
  const blurredRef = useRef<HTMLElement | null>(null)
  useLayoutEffect(() => {
    const focused = document.activeElement
    if (inputBlocked) {
      if (focused instanceof HTMLElement && visualGuardRef.current?.contains(focused)) {
        blurredRef.current = focused
        focused.blur()
      }
      return
    }
    const blurred = blurredRef.current
    blurredRef.current = null
    if (!blurred?.isConnected || !focusLost()) return
    blurred.focus()
    if (blurred instanceof HTMLIFrameElement) visualRef.current?.refocus()
  }, [inputBlocked])
  const saveSource = async () => {
    // 「다시 올리기」가 도는 중(isPending)에도 보내지 않는다 — 저장 요청 둘이 함께 나간다(단추는 aria-disabled 라 눌린다).
    if (savingRef.current || saveHtml.isPending) return
    savingRef.current = true
    // flush 를 묻기 전에 화면에 먼저 반영한다 — 답을 기다리는 사이 친 글자도 저장에 담기지 않는다.
    flushSync(() => setSavingInput(true))
    // 이 저장을 보낸 편집 — 응답을 기다리는 사이 「취소」하고 다시 「편집」했으면 늦은 응답이 새 편집을 닫거나 충돌·권한 상실로 표시하지 않게 견준다(WP-3476).
    const lockToken = session.lockToken()
    try {
      // 보이는 화면이면 iframe·부모 훅에 남은 입력까지 받아 원본에 되돌린 뒤 저장한다.
      const source = await latestSource()
      const cur = draftRef.current
      if (!cur || !source) return
      // 마지막 입력을 못 받았으면 빠진 채로 저장하지 않는다 — 받은 것은 편집 세션에 남아 있다(WP-3505).
      if (!source.complete) {
        // 다시 눌러도 같은 경고가 쌓이지 않게 id 를 준다.
        toast.warning(SAVE_UNANSWERED, { id: `html-edit-save-unanswered-${page.id}` })
        return
      }
      const { html } = source
      if (rejectOversizedHtmlSource(html)) return
      // 실패(409·413)는 useSaveHtml 이 알린다 — 고치던 소스는 그대로 둔다. 성공하면 서버가 잠금을 풀었다.
      try {
        const saved = saveHtml.mutateAsync({ pageId: page.id, html, version: cur.baseVersion, lockToken })
        savingRequestRef.current = { html, succeeded: saved.then(() => true, () => false) }
        await saved
        if (session.lockToken() === lockToken) session.finishSaved()
      } catch (e) {
        if (session.lockToken() !== lockToken) return
        // 신호보다 「저장」이 먼저 권한 상실을 알 수 있다(WP-3469) — 같은 띠를 띄운다.
        if (isNotFoundOrForbiddenError(e)) session.markAccessLost()
        setConflicted(isVersionConflictError(e))
      }
    } finally {
      savingRef.current = false
      savingRequestRef.current = null
      // 실패·응답 없음이면 막힘을 풀고 편집을 이어 간다.
      setSavingInput(false)
    }
  }
  const onUpload = async (file: File) => {
    const next = await readHtmlFile(file)
    if (next == null || rejectOversizedHtmlSource(next)) return
    saveHtml.mutate({ pageId: page.id, html: next, version: page.version })
  }
  // 「잠금 풀기」(스페이스 소유자) — 남의 편집 중 띠와 잠금 상실 띠가 같이 쓴다(둘은 함께 뜨지 않는다).
  // 쥔 사람의 id 가 있을 때만 — id 없이 보내면 서버가 누구의 잠금이든 푼다(WP-3506).
  const forceUnlockButton = lock?.canForceRelease && lock.holderId != null && (
    <Button type="button" size="sm" variant="outline" onClick={() => setForceTarget(lock)} data-testid="wiki-html-force-unlock">
      <Unlock aria-hidden="true" />
      잠금 풀기
    </Button>
  )
  const shareLabel = page.shared ? '공유 중' : page.shareExpired ? '공유 만료' : '공유'

  // 보기 방식 단추 — 지금 mode·편집 화면에서 눌림·막힘을 가린다. 편집 중엔 보기가 막히고 「편집」·「소스」가 보이는 화면·소스 + 미리보기를 오간다.
  // 편집은 남이 편집 중이거나 시작하는 중이면 막힌다.
  const editing = mode === 'edit'
  const modeButtons: {
    mode: HtmlViewMode
    label: string
    icon?: ReactNode
    pressed: boolean
    disabled: boolean
    title?: string
  }[] = [
    { mode: 'view', label: '보기', pressed: mode === 'view', disabled: editing },
    ...(canEdit
      ? [
          {
            mode: 'edit' as const,
            label: '편집',
            icon: <Pencil aria-hidden="true" />,
            pressed: editing && screen.kind === 'visual',
            disabled: !editing && (editLocked || lockedByOther || session.start.isPending),
            title: editLocked && !editing ? EDIT_LOCKED_REASON : lockText,
          },
        ]
      : []),
    {
      mode: 'source',
      label: '소스',
      pressed: mode === 'source' || (editing && screen.kind === 'source'),
      disabled: false,
    },
  ]
  /** 보기 방식 단추를 눌렀을 때 — 편집 중엔 보이는 화면·소스를 오가고, 아니면 보기·소스(읽기 전용)를 고르거나 편집을 시작한다. */
  const onModeClick = (target: HtmlViewMode) => {
    if (target === 'view') setShowSource(false)
    else if (target === 'edit') {
      if (!editing) session.start.mutate()
      else if (screen.kind === 'source') toVisualView()
    } else if (!editing) setShowSource(true)
    else if (screen.kind === 'visual') void toSourceView()
  }
  // 다시 올리기·되돌리기를 막는 이유(편집 세션이 없는 쓰기) — 남이면 띠 문구, 내 다른 창이면 그 안내.
  const blockedWriteReason = editLocked ? EDIT_LOCKED_REASON : lockedElsewhere ? (lockText ?? LOCKED_ELSEWHERE_BY_ME) : undefined

  // 머리 줄 단계(WP-3644) — 사이드 패널이 머리 줄을 좁히면 compact 는 단추를 「페이지 메뉴」로, narrow 는 보기 방식까지 옮긴다.
  // 모바일 헤더는 actions 를 따로 담고, 공유 링크 화면은 단추가 원본 내려받기 하나뿐이라 단계를 쓰지 않는다.
  const tier = useHeaderTier(HEADER_TIER_LIMITS)
  const compact = !isMobile && !share && tier !== 'full'
  const narrow = compact && tier === 'narrow'
  // 머리 줄 단추와 메뉴 항목이 함께 쓰는 값 — 보이는 조건·막힘·까닭·동작을 여기서 한 번만 정한다. 없으면(null) 둘 다 두지 않는다.
  const lockSwitch = canEdit
    ? {
        disabled: !editLocked && !!draft,
        reason: !editLocked && draft ? LOCK_WHILE_EDITING : undefined,
        run: () => {
          if (!setEditLock.isPending) setEditLock.mutate(!editLocked)
        },
      }
    : null
  const reupload = canEdit && !draft ? { disabled: saveHtml.isPending || lockedElsewhere || editLocked, reason: blockedWriteReason } : null
  // ref 를 읽는 동작은 위 값 묶음과 따로 둔다 — 함께 담으면 렌더 중 묶음을 읽는 것이 ref 접근으로 잡힌다(react-hooks/refs).
  const pickUpload = () => uploadRef.current?.click()
  const download = () => downloadHtmlSource(page.title, html)
  const openShare = canShare ? () => setShareOpen(true) : null
  const openHistory = share ? null : () => setHistoryOpen(true)
  const menuItems: HtmlHeaderMenuItem[] = [
    ...(narrow
      ? modeButtons.map(
          (b): HtmlHeaderMenuItem => ({
            key: b.mode,
            kind: 'radio',
            label: b.label,
            icon: b.icon,
            checked: b.pressed,
            disabled: b.disabled,
            reason: b.disabled ? b.title : undefined,
            // eslint-disable-next-line react-hooks/refs -- 고를 때(이벤트)만 부른다. 렌더 중에는 ref 를 읽지 않는다.
            onSelect: () => onModeClick(b.mode),
            testId: `wiki-html-mode-${b.mode}`,
          }),
        )
      : []),
    ...(lockSwitch
      ? [
          {
            key: 'edit-lock',
            kind: 'switch' as const,
            label: '수정 잠금',
            icon: <Lock />,
            checked: editLocked,
            disabled: lockSwitch.disabled || setEditLock.isPending,
            reason: lockSwitch.reason,
            onSelect: lockSwitch.run,
            testId: 'wiki-html-edit-lock-toggle',
          },
        ]
      : []),
    ...(reupload
      ? [
          {
            key: 'reupload',
            label: '다시 올리기',
            icon: <Upload />,
            disabled: reupload.disabled,
            reason: reupload.reason,
            onSelect: pickUpload,
            testId: 'wiki-html-reupload',
          },
        ]
      : []),
    { key: 'download', label: '원본 내려받기', icon: <Download />, onSelect: download, testId: 'wiki-html-download' },
    ...(openShare ? [{ key: 'share', label: shareLabel, icon: <Share2 />, onSelect: openShare, testId: 'wiki-share-button' }] : []),
    ...(openHistory ? [{ key: 'history', label: '버전 기록', icon: <History />, onSelect: openHistory, testId: 'wiki-html-history' }] : []),
  ]

  const actions = (
    <>
      {share && (
        <span
          data-testid="wiki-page-shared-by"
          className="inline-flex min-w-0 items-center gap-1 rounded-full bg-primary/10 px-2 py-0.5 text-xs text-primary"
        >
          <Link2 className="size-3.5 shrink-0" aria-hidden="true" />
          <span className="truncate">{share.sharedByName}님이 공유</span>
        </span>
      )}
      {/* 보기 | 편집 | 소스 — 공유 링크 화면엔 없다. 편집은 편집자만, 편집하는 동안 보기·소스는 잠긴다(저장·취소로 끝낸다). */}
      {/* 「잠김」 칩·「수정 잠금」 스위치(WP-3210) — 노트 머리 메뉴와 같은 문구. 스위치는 편집 권한자만. */}
      {/* 「공유」가 ⋯ 안으로 들어가면 공유 중·만료만 작은 표식으로 남긴다(WP-3644). */}
      {openShare && compact && (page.shared || page.shareExpired) && <WikiShareStateBadge expired={!page.shared} />}
      {editLocked && <WikiEditLockBadge compact={narrow} />}
      {lockSwitch && !compact && (
        <Button
          type="button"
          size="sm"
          variant="outline"
          role="switch"
          aria-checked={editLocked}
          // 저장 중에 disabled 로 끄면 방금 누른 스위치의 초점이 body 로 떨어진다(WP-3554) — aria-disabled 로 알리고 누름만 무시한다.
          disabled={lockSwitch.disabled}
          aria-disabled={setEditLock.isPending || undefined}
          aria-busy={setEditLock.isPending || undefined}
          className={setEditLock.isPending ? `cursor-progress ${BUSY_OUTLINE_CLASS}` : undefined}
          onKeyDown={preventHeldEnter}
          title={lockSwitch.reason}
          aria-description={lockSwitch.reason}
          onClick={lockSwitch.run}
          data-testid="wiki-html-edit-lock-toggle"
        >
          <Lock aria-hidden="true" />
          <span className={COMPACT_LABEL}>수정 잠금</span>
        </Button>
      )}
      {!share && !narrow && (
        <div role="group" aria-label="보기 방식" className="inline-flex rounded-md border p-0.5" data-testid="wiki-html-mode">
          {modeButtons.map((b) => (
            <Button
              key={b.mode}
              type="button"
              size="sm"
              variant="ghost"
              aria-pressed={b.pressed}
              className={cn('h-7', ghostToggleClass(b.pressed))}
              disabled={b.disabled}
              title={b.title}
              // 막힌 이유를 보조기술에도 전한다(title 만으로는 읽히지 않는 경우가 있다).
              aria-description={b.disabled ? b.title : undefined}
              onClick={() => onModeClick(b.mode)}
              data-testid={`wiki-html-mode-${b.mode}`}
            >
              {b.icon}
              {b.label}
            </Button>
          ))}
        </div>
      )}
      {draft && (
        <>
          {/* narrow 에선 저장·취소를 아이콘만 둔다(WP-3644) — 글자째 두면 도움말 옆 1024px 에서 제목이 남는 폭이 없다. 이름은 sr-only 글자·툴팁으로 남는다. */}
          <CompactTooltip label="취소" enabled={narrow}>
            <Button type="button" size={narrow ? 'icon-sm' : 'sm'} variant="outline" onClick={session.cancel} data-testid="wiki-html-source-cancel">
              {narrow && <X aria-hidden="true" />}
              <span className={narrow ? 'sr-only' : undefined}>취소</span>
            </Button>
          </CompactTooltip>
          {/* 저장하는 동안에도 끄지 않는다(aria-disabled) — 누른 단추의 초점이 body 로 빠지지 않게. 다시 누른 것은 saveSource 가 무시한다. */}
          <CompactTooltip label={savingInput ? '저장 중…' : '저장'} enabled={narrow}>
            <Button type="button" size={narrow ? 'icon-sm' : 'sm'} onClick={() => void saveSource()} {...busyPrimaryProps(saveHtml.isPending || savingInput)} data-testid="wiki-html-source-save">
              {/* narrow 에선 「저장 중…」 글자가 보이지 않아 아이콘을 도는 표시로 바꾼다. */}
              {narrow && savingInput ? <Loader2 className="animate-spin motion-reduce:animate-none" aria-hidden="true" /> : <Save aria-hidden="true" />}
              <span className={narrow ? 'sr-only' : undefined}>{savingInput ? '저장 중…' : '저장'}</span>
            </Button>
          </CompactTooltip>
        </>
      )}
      {reupload && !compact && (
        <Button
          type="button"
          size="sm"
          variant="outline"
          onClick={pickUpload}
          disabled={reupload.disabled}
          title={reupload.reason ?? '다시 올리기'}
          aria-description={reupload.reason}
          data-testid="wiki-html-reupload"
        >
          <Upload aria-hidden="true" />
          <span className={COMPACT_LABEL}>다시 올리기</span>
        </Button>
      )}
      {!compact && (
        <Button type="button" size="sm" variant="outline" onClick={download} title="원본 내려받기" data-testid="wiki-html-download">
          <Download aria-hidden="true" />
          <span className={COMPACT_LABEL}>원본 내려받기</span>
        </Button>
      )}
      {openShare && !compact && (
        <Button
          type="button"
          size="sm"
          variant="outline"
          onClick={openShare}
          data-testid="wiki-share-button"
          className={cn(page.shared && 'border-primary/40 text-primary hover:text-primary')}
        >
          <Share2 aria-hidden="true" />
          {shareLabel}
        </Button>
      )}
      {openHistory && !compact && (
        <Button type="button" size="sm" variant="outline" onClick={openHistory} title="버전 기록" data-testid="wiki-html-history">
          <History aria-hidden="true" />
          <span className={COMPACT_LABEL}>버전 기록</span>
        </Button>
      )}
      {compact && <WikiHtmlHeaderMenu items={menuItems} />}
    </>
  )

  // 지워졌거나 볼 수 없게 된 문서(WP-3636) — 고치던 글이 있거나 이어 고칠지 묻는 중이면 화면을 바꾸지 않는다. 모든 훅 뒤에 둔다.
  if (goneNotice && !holdGoneNotice && !draft && !session.resume) return goneNotice

  return (
    <WikiHtmlBlockScopeProvider scope={blockScope}>
    <Page data-testid="wiki-html-document">
      <Page.Header
        data-testid="wiki-page-header"
        leadingGrow
        srTitle={page.title || '제목 없음'}
        leading={<Breadcrumb items={breadcrumbItems} aria-label="페이지 경로" data-testid="wiki-breadcrumb" currentOnlyWhenTight={!share} />}
        actions={actions}
      />
      <Page.Body padded={false} className="flex-col">
        {/* 권한 상실(WP-3469) — 더는 저장되지 않는다. 고치던 내용은 화면에 남겨 복사하게 한다. */}
        {draft?.lost === 'access' && (
          <UnsavedEditBanner
            testId="wiki-html-access-lost"
            text="편집 권한이 없어졌거나 문서를 찾을 수 없어 더 이상 저장되지 않습니다. 고치던 내용은 이 화면에 남아 있으니 떠나기 전에 복사해 두세요."
            onCopy={() => void copySource()}
          />
        )}
        {/* 잠금 상실(WP-3476) — 마지막 입력이 남지 않았다. 누가(남·내 다른 창) 쥐고 있으면 「저장」은 서버가 막으므로 누구인지 알리고, 소유자에겐 「잠금 풀기」를 둔다. */}
        {draft?.lost === 'lock' && (
          <UnsavedEditBanner
            testId="wiki-html-lock-lost"
            text={`${lockLossCause(lock)} 마지막으로 고친 내용이 저장되지 않았습니다. 고치던 내용은 이 화면에 남아 있으니 ${lock?.locked ? '' : '저장하거나 '}떠나기 전에 복사해 두세요.`}
            onCopy={() => void copySource()}
          >
            {forceUnlockButton}
          </UnsavedEditBanner>
        )}
        {/* 남이 편집 중(WP-1308) — 저장될 때까지 보기만 한다. 스페이스 소유자에겐 「잠금 풀기」가 붙는다. */}
        {/* 잠금 상실 띠가 떠 있으면 띄우지 않는다 — 「보기만 할 수 있습니다」가 열려 있는 편집과 어긋난다. */}
        {lockedByOther && draft?.lost !== 'lock' && (
          <div
            role="status"
            data-testid="wiki-html-lock-banner"
            className="flex shrink-0 flex-wrap items-center gap-2 border-b border-warning/40 bg-warning/10 px-4 py-2 text-sm text-warning-text"
          >
            <Pencil className="size-4 shrink-0" aria-hidden="true" />
            <span className="min-w-0 flex-1">{lockText}</span>
            {forceUnlockButton}
          </div>
        )}
        {/* 제목 줄 — 편집자는 바로 고친다(Enter·포커스 아웃에 저장). */}
        <div className="flex shrink-0 items-center gap-2 border-b px-4 py-2">
          {canEdit ? (
            // 칸과 저장 실패 안내를 위아래로 둔다(WP-3575) — 안내가 없으면 제목 줄의 높이는 칸 하나 그대로다.
            <div className="flex min-w-0 flex-1 flex-col gap-1">
              {/* 포커스 표시(WP-3155, SC 2.4.7) — 마우스로 눌러도 보인다. */}
              <input
                ref={titleFieldRef}
                value={titleEdit.title}
                readOnly={editLocked}
                onChange={(e) => titleEdit.change(e.target.value)}
                onBlur={titleEdit.commit}
                onCompositionEnd={titleEnter.onCompositionEnd}
                onKeyDown={(e) =>
                  titleEnter.handleEnter(e, () => {
                    // 실패한 제목은 Enter 로만 다시 보낸다 — 칸을 벗어나는 것만으로는 보내지 않는다(WP-3575).
                    titleEdit.submit()
                    e.currentTarget.blur()
                  })
                }
                placeholder="제목 없음"
                aria-label="페이지 제목"
                aria-invalid={titleEdit.error ? true : undefined}
                aria-describedby={titleEdit.error ? 'wiki-html-title-error' : undefined}
                maxLength={255}
                data-testid="wiki-html-title"
                className="w-full min-w-0 rounded-sm border-0 bg-transparent p-0 text-lg font-semibold outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-4 focus-visible:ring-offset-background placeholder:text-muted-foreground"
              />
              <FormError id="wiki-html-title-error" data-testid="wiki-html-title-error">
                {titleEdit.error && (
                  <>
                    <span className="block">{`이 제목은 저장되지 않았습니다 — ${titleEdit.error}`}</span>
                    {/* 잠겨 읽기 전용이면 다시 저장할 수 없으니 그 안내는 두지 않는다. */}
                    {!editLocked && <span className="block">제목 칸에서 Enter 를 누르면 다시 저장합니다</span>}
                  </>
                )}
              </FormError>
            </div>
          ) : (
            <p className="min-w-0 flex-1 truncate text-lg font-semibold" data-testid="wiki-html-title">
              {page.title || '제목 없음'}
            </p>
          )}
        </div>
        <WikiEditLockBanner page={page} canToggle={canEdit} onUnlock={() => setEditLock.mutate(false)} pending={setEditLock.isPending} focusAfterUnlock={titleFieldRef} />
        <WikiHtmlScriptBar className="mx-4 mt-2 mb-2" />
        {mode === 'edit' && draft && screen.kind === 'visual' ? (
          // 보이는 화면 편집(WP-1309) — 기준 원본이 바뀌면 key 로 새로 띄운다.
          // 편집을 끝내기 전 마지막 신호를 기다리는 동안(WP-3469)과 저장하는 동안(WP-3593)은 입력을 막는다 — 감싸는 칸은 contents 라 배치에 끼지 않는다.
          // 저장하는 동안은 옅게 해 반응하지 않는 것이 보이게 한다(contents 칸에는 모양이 없어 자식에 준다).
          <div ref={visualGuardRef} className={cn('contents', savingInput && '*:opacity-50')} inert={inputBlocked} data-testid="wiki-html-visual-guard">
            <WikiHtmlVisualEditor
              key={screen.key}
              handleRef={visualRef}
              base={screen.base}
              scriptSource={screen.scripts}
              current={draft.html}
              pageId={page.id}
              title={page.title}
              onChange={onVisualChange}
              onReplace={replaceFromAi}
              onRebase={rebaseVisual}
            />
          </div>
        ) : mode === 'edit' && draft ? (
          // 소스 — 넓으면 [소스 | 미리보기] 나란히, 좁으면 위아래로 쌓는다.
          <div className="grid min-h-0 flex-1 grid-rows-2 md:grid-cols-2 md:grid-rows-1">
            <textarea
              value={draft.html}
              onChange={(e) => session.change(e.target.value)}
              readOnly={inputBlocked}
              spellCheck={false}
              aria-label="HTML 소스"
              data-testid="wiki-html-source"
              className={cn(
                'min-h-0 resize-none border-b bg-muted/30 p-3 font-mono text-xs leading-5 outline-none md:border-b-0 md:border-r',
                savingInput && LOCKED_FIELD_CLASS,
              )}
            />
            <NoteScriptFrame
              html={previewSource}
              // 고정 높이로 스스로 스크롤 — 스크롤바 칸이 문서 배경 위에 그려지게 body 가 스크롤을 맡는다(WP-1749).
              scrollingDocument
              title={`${page.title || '제목 없음'} 미리보기`}
              data-testid="wiki-html-preview"
              className={cn('h-full min-h-0 w-full border-0', HTML_DOCUMENT_CANVAS_CLASS)}
            />
          </div>
        ) : mode === 'source' ? (
          // 소스(읽기 전용) — 고치려면 「편집」을 누른다.
          <textarea
            value={html}
            readOnly
            spellCheck={false}
            aria-label="HTML 소스(읽기 전용)"
            data-testid="wiki-html-source-readonly"
            className="min-h-0 flex-1 resize-none bg-muted/30 p-3 font-mono text-xs leading-5 outline-none"
          />
        ) : (
          <NoteScriptFrame
            html={html}
            // 고정 높이로 스스로 스크롤 — 스크롤바 칸이 문서 배경 위에 그려지게 body 가 스크롤을 맡는다(WP-1749).
            scrollingDocument
            title={page.title || '제목 없음'}
            data-testid="wiki-html-frame"
            className={cn('min-h-0 w-full flex-1 border-0', HTML_DOCUMENT_CANVAS_CLASS)}
          />
        )}
      </Page.Body>
      {canEdit && <WikiHtmlFileInput inputRef={uploadRef} testId="wiki-html-reupload-input" onFile={(f) => void onUpload(f)} />}
      {canShare && (
        <WikiShareDialog
          open={shareOpen}
          onOpenChange={setShareOpen}
          pageId={page.id}
          spaceId={spaceId}
          pageTitle={page.title}
          childCount={countDescendants(tree ?? [], page.id)}
          onOpenPage={(id) => navigate(pagePath(id))}
        />
      )}
      {!share && (
        <WikiHtmlRevisionDialog
          open={historyOpen}
          onOpenChange={setHistoryOpen}
          page={page}
          canRestore={canEdit}
          restoreBlockedReason={draft ? RESTORE_WHILE_EDITING : blockedWriteReason}
          spaceId={spaceId}
        />
      )}
      {/* 이어 고칠지 묻기(WP-1308) — 저장·취소 없이 끝난 편집의 임시 저장본이 남아 있다. 답 없이 닫으면 편집을 시작하지 않는다. */}
      {/* 단추로 닫히는 것은 각 단추가 답한다 — onOpenChange 로 「답 없이 닫힘」을 판정하면 단추 클릭 뒤에도 불려 잠금을 풀어 버린다. Esc 만 따로 본다. */}
      <AlertDialog open={session.resume != null}>
        <AlertDialogContent data-testid="wiki-html-resume-dialog" onEscapeKeyDown={() => session.dismissResume()}>
          <AlertDialogHeader>
            <AlertDialogTitle>고치던 내용이 남아 있습니다</AlertDialogTitle>
            <AlertDialogDescription>
              지난번에 저장하지 않고 끝난 편집 내용이 임시 저장본으로 남아 있습니다. 이어서 고칠까요?
              {session.resume?.draft.pageChangedSince && (
                <span className="mt-2 block text-warning-text" data-testid="wiki-html-resume-changed">
                  그사이 다른 사람이 이 문서를 저장했습니다 — 이어서 고쳐 저장하면 그 내용을 덮어씁니다(덮어쓴 내용은 버전 기록에 남습니다).
                </span>
              )}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel onClick={() => session.answerResume(false)} data-testid="wiki-html-resume-fresh">
              새로 시작
            </AlertDialogCancel>
            <AlertDialogAction onClick={() => session.answerResume(true)} data-testid="wiki-html-resume-continue">
              이어 고치기
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
      {/* 「잠금 풀기」 확인(스페이스 소유자) */}
      <AlertDialog open={forceTarget != null} onOpenChange={(open) => !open && setForceTarget(null)}>
        <AlertDialogContent data-testid="wiki-html-force-unlock-dialog">
          <AlertDialogHeader>
            <AlertDialogTitle>잠금을 풀까요?</AlertDialogTitle>
            <AlertDialogDescription>
              {`${holderLabel(shownForceTarget)} 님의 편집이 끝나고 다른 사람이 편집할 수 있게 됩니다. 고치던 내용은 마지막으로 자동 임시 저장된 내용까지 그 사람의 임시 저장본으로 남습니다.`}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>닫기</AlertDialogCancel>
            <AlertDialogAction
              disabled={session.forceRelease.isPending}
              onClick={(e) => {
                e.preventDefault()
                if (forceTarget?.holderId == null) return
                // 응답을 기다리는 사이 닫고 새 편집으로 창을 다시 열었으면 그 창은 두고, 이 요청의 창만 닫는다.
                const close = () => setForceTarget((cur) => (cur && isSameHtmlLock(cur, forceTarget) ? null : cur))
                // 풀었거나 그사이 다른 사람이 쥐었으면 닫는다(다시 풀려면 새 이름으로 확인). 연결 오류 등은 열어 두어 다시 누를 수 있게 한다.
                session.forceRelease.mutate(forceTarget.holderId, {
                  onSuccess: close,
                  onError: (error) => {
                    if (extractApiErrorCode(error) === HTML_LOCKED_CODE) close()
                  },
                })
              }}
              data-testid="wiki-html-force-unlock-confirm"
            >
              잠금 풀기
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </Page>
    </WikiHtmlBlockScopeProvider>
  )
}
