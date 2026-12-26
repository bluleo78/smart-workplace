// 「HTML 문서」 편집 잠금·편집 세션(WP-1308) — 「편집」을 누른 한 편집 세션(창 하나)만 원본을 고치고, 다른 사람·창은 저장될 때까지 보기만 한다.
// 잠금 상태 조회, 편집 시작(잠금 얻기 + 이어 고치기 묻기), 편집 중 신호(고치던 소스를 임시 저장본으로), 10분 무입력 종료,
// 잠금을 잃었을 때 종료(저장되지 않은 입력이 있으면 닫지 않는다, WP-3476), 떠날 때 마지막 입력 남기기(WP-3523), 취소·저장 뒤 정리, 「잠금 풀기」를 한곳에 둔다. 화면(WikiHtmlDocumentView)은 결과 상태와 동작만 쓴다.
// 서버는 편집 세션 표지(token)로 잠금을 가른다 — 신호·취소·저장이 「편집」 때 받은 token 을 돌려줘야 이 세션의 것으로 본다.
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { type RefObject, useCallback, useEffect, useRef, useState } from 'react'
import { toast } from 'sonner'

import { useHoldScreenWhileUnsaved } from '@/hooks/unsavedHold'
import type { HtmlFlushedSource } from '@/hooks/useHtmlTextEdit'
import { useLatest } from '@/hooks/useLatest'
import { useUnsavedChangesWarning } from '@/hooks/useUnsavedChangesWarning'
import { sleep } from '@/lib/abortableWait'
import { extractApiErrorCode, handleApiError, isNotFoundOrForbiddenError, isTransientRequestError } from '@/lib/api-error'
import { onIdentityChange } from '@/lib/auth/identityChange'
import { hasSessionFlag } from '@/lib/auth/sessionFlag'
import { holdUnsavedInput } from '@/lib/unsavedInput'
import { withTimeout } from '@/lib/withTimeout'

import { wikiApi } from '../../../api/wiki'
import { wikiKeys } from '../../../hooks/queries/wikiKeys'
import { EDIT_LOCKED_REASON, PAGE_EDIT_LOCKED_CODE } from '../../../lib/wiki/editLock'
import type { WikiHtmlDraftInfo, WikiHtmlLockStatus, WikiPageDetail, WikiRole } from '../../../types/wiki'
import { notifyHtmlLeftUnsent } from './htmlLeftUnsent'
import { deriveHtmlLock, HTML_DRAFT_KEPT_TAIL, isSameHtmlLock, lockLossCause, sameInstant, UNLOCKED_HTML_LOCK } from './wikiHtmlLock'

/** 편집 중 신호 간격(ms) — 이 사이에 입력이 있었을 때만 보낸다(입력이 없으면 서버의 10분 규칙이 흐른다). 창이 갑자기 닫히면 이만큼까지 잃을 수 있다. */
export const HTML_EDIT_HEARTBEAT_MS = 30_000
/** 입력이 이만큼 없으면 편집을 끝낸다(서버 잠금 만료와 같은 10분). 고치던 내용은 임시 저장본으로 남는다(남지 않았으면 끝내지 않는다 — HtmlEditing.lost). */
export const HTML_EDIT_IDLE_MS = 10 * 60_000
/**
 * 편집을 끝내기 전 마지막 신호의 응답을 기다리는 최대 시간(ms, WP-3469) — 그동안 입력을 막으므로(inputBlocked) 응답이 늦어도 편집이 오래 묶이지 않게 한다.
 * 넘으면 연결 끊김과 같게 본다 — 닫지 않고 다음 간격에 다시 보낸다.
 */
export const HTML_EDIT_END_WAIT_MS = 10_000
/** 떠날 때 마지막 임시 저장이 일시 실패하면 이만큼 뒤 다시 보낸다(ms, WP-3523) — 모두 합쳐 {@link HTML_EDIT_END_WAIT_MS} 까지. */
export const HTML_LEAVE_RETRY_MS = 2_000
/** 끝내기 전 마지막 신호가 실패했을 때의 안내(WP-3469) — 닫지 않은 까닭과, 다시 보내는 동안 내용을 챙길 길을 알린다. */
const END_FAILED_MESSAGE = '고치던 내용을 서버에 남기지 못해 편집을 끝내지 않았습니다. 잠시 뒤 다시 시도합니다 — 필요하면 「소스」에서 내용을 복사해 두세요'
/** 남이 잠근 동안 잠금 상태를 다시 받는 간격(ms) — 입력이 없어 저절로 풀린 잠금은 알림(SSE)이 없어서 가볍게 다시 본다. */
export const HTML_LOCK_POLL_MS = 60_000

/** 입력이 없어 편집을 끝냈을 때 안내. */
const IDLE_END_MESSAGE = `입력이 10분 동안 없어 편집을 마쳤습니다 — ${HTML_DRAFT_KEPT_TAIL}`

/** signal 이 끊기면 'stopped' 로 끝나는 약속 — 끊기지 않으면 끝나지 않는다. */
const whenStopped = (signal: AbortSignal) =>
  new Promise<'stopped'>((resolve) => signal.addEventListener('abort', () => resolve('stopped'), { once: true }))

/** 잠금을 잃어 편집을 끝냈을 때 안내 — 누가 가져갔는지(다른 사람·내 다른 창) 또는 풀렸는지. */
function lostLockMessage(lock: WikiHtmlLockStatus): string {
  return `${lockLossCause(lock)} 내 편집이 끝났습니다 — ${HTML_DRAFT_KEPT_TAIL}`
}

/**
 * 「HTML 문서」 편집 잠금 상태. 남이 잠근 동안만 {@link HTML_LOCK_POLL_MS} 마다 다시 받는다(바뀌면 SSE wiki.page.lock 이 캐시를 바로 바꾼다).
 * mine·canForceRelease 는 내 id·스페이스 역할로 가린다(SSE 가 넣은 캐시에는 쥔 사람만 있다 — deriveHtmlLock).
 */
export function useWikiHtmlLock(pageId: number, enabled: boolean, viewer: { userId?: number; role?: WikiRole }) {
  const { userId, role } = viewer
  const select = useCallback((s: WikiHtmlLockStatus) => deriveHtmlLock(s, userId, role), [userId, role])
  return useQuery<WikiHtmlLockStatus, Error, WikiHtmlLockStatus>({
    queryKey: wikiKeys.htmlLock(pageId),
    queryFn: () => wikiApi.getHtmlLock(pageId).then((r) => r.data),
    enabled,
    staleTime: 0,
    select,
    refetchInterval: (q) => (q.state.data?.locked && q.state.data.holderId !== userId ? HTML_LOCK_POLL_MS : false),
  })
}

/**
 * 고치는 중인 소스 — 고치기 시작한 version 을 기준으로 저장한다(그사이 남이 저장했으면 409 로 알린다). edited: 저장된 원본과 달라졌는지(이어 고치기면 처음부터 true).
 * draftBase: 이 내용이 처음 나온 version — 임시 저장본에 싣는다. 이어 고치거나 충돌 뒤 저장 기준(baseVersion)을 옮겨도 그대로라, 저장하지 않고 끝나면 다음 「편집」이 그사이 남의 저장을 다시 알린다(WP-3501).
 * lost: 고치던 내용을 서버에 남길 수 없게 됐다. 이 화면이 마지막 자리일 수 있어 신호를 멈추고, 「취소」·화면 떠나기 전에는 편집을 저절로 끝내지 않는다.
 * - 'access': 서버가 403·404 로 거절했다(권한 상실·문서 없음, WP-3469) — 다시 보내도 같다.
 * - 'lock': 잠금을 잃었는데 마지막 입력이 서버에 남지 않았다(WP-3476) — 남겼던 임시 저장본이 그사이 지워지거나 바뀐 경우도(WP-3501). 'access' 로는 바뀌지만 거꾸로는 아니다.
 */
export type HtmlEditing = { html: string; baseVersion: number; draftBase: number; edited: boolean; lost?: 'access' | 'lock' }

/** 이어 고칠지 묻는 중 — 남아 있던 내 임시 저장본과 편집을 시작하며 다시 받은 페이지. */
export type HtmlResumePrompt = { draft: WikiHtmlDraftInfo; fresh: WikiPageDetail }

/** 보내고 있는 「저장」 — 그 소스와, 성공하면 true·실패하면 false 로 끝나는 결과(거절되지 않는다). */
export type HtmlSaveRequest = { html: string; succeeded: Promise<boolean> }

/** 쥐고 있는 편집 세션 — 서버가 준 표지와 쥔 사람·잠금 시작 시각(캐시의 잠금이 아직 이 세션인지 가린다 — 같은 사람의 다른 창이 가져가면 시각이 바뀐다). */
type LockSession = { token: string; holderId: number | null; acquiredAt: string | null }

/**
 * 편집 세션. editing 이 있으면 이 창이 잠금을 쥐고 고치는 중이다.
 * - start: 잠금을 얻고 페이지를 다시 받아(최신 원본·version 으로 시작) 남은 임시 저장본이 지금 원본과 다르면 resume 으로 묻는다.
 * - change: 입력 — 다음 신호 때 임시 저장본으로 보낸다.
 * - cancel: 잠금을 풀고 임시 저장본도 지운다(잠금을 잃은 뒤에는 서버가 이 세션이 남긴 저장본만 지우고 남의 잠금·다른 창의 저장본은 둔다, WP-3501). lockToken: 편집 「저장」에 실을 표지. finishSaved: 저장 성공 뒤(서버가 이미 풀었다) 화면만 정리한다.
 * - 입력이 10분 없거나, 잠금이 이 세션 것이 아니게 됐거나(강제 풀기·남·내 다른 창), 화면을 떠나면 편집을 끝내고 내용은 임시 저장본으로 남긴다.
 *   화면을 떠날 때 마지막 입력이 남은 것을 확인하지 못하면 잠금을 풀고 알림으로 넘긴다(WP-3523, notifyHtmlLeftUnsent).
 *   다만 서버가 mine=false 라 답했고 화면의 소스가 서버에 남은 것으로 알 수 없으면 끝내지 않고 lost='lock' 으로 둔다(WP-3476).
 * - answerResume: 이어 고치기든 새로 시작이든 첫 신호를 간격까지 기다리지 않고 바로 보낸다 — 앞 저장본이 곧바로 이 세션의 것이 된다(WP-3501).
 * - markAccessLost: 신호·저장이 403·404 로 거절됐다(WP-3469). 감싼 화면이 접근을 잃은 때(WP-3477)·편집 중인 문서가 지워진 것을 안 때(WP-3636)도 같다. 그 뒤로는 신호를 보내지 않고, 10분 무입력·잠금 잃음으로도 끝내지 않는다 —
 *   서버에 더 남길 수 없어 화면의 내용을 복사해 둘 수 있게. 화면은 editing.lost 로 알린다.
 * - inputBlocked: 끝내기 전 마지막 신호의 결과를 기다리는 중 — 화면은 그동안 입력을 막는다(잠금을 이미 잃었으면 그사이 입력은 남길 곳이 없다).
 *   신호가 연결 끊김·5xx 로 실패하면 끝내지 않고 이어 고치게 두며 다음 간격에 다시 보낸다(잠금을 이미 잃었으면 그때까지 입력은 계속 막는다).
 * - forceRelease: 「잠금 풀기」(스페이스 소유자) — 넘긴 사람의 잠금만 푼다(WP-3506). 편집하던 사람의 내용은 마지막으로 자동 임시 저장된 내용까지 그 사람의 임시 저장본으로 남는다.
 *
 * flushInput 은 화면이 아직 넘기지 않은 입력(보이는 화면에서 아직 닿지 않았거나 모으는 중인 입력)까지 담은 지금 소스를 받는다. 받을 것이 없는 화면(소스)이면 undefined —
 * 저절로 끝내기 전에 먼저 불러, 마지막 입력을 빼고 「남았다」고 정하지 않게 한다(WP-3476). {@link HTML_EDIT_END_WAIT_MS} 까지 기다리고, 그 안에 화면이 답을 못 받으면
 * (complete=false) 편집을 끝내지 않는다 — 잠금이 이 세션 것이면 다음 간격에 다시 판정하고, 잃었으면 lost='lock' 으로 둔다(WP-3505).
 * savingRequestRef 는 지금 「저장」이 보내고 있는 요청이다(없으면 null) — 저장 응답 전에 떠나면 그 결과로 남았는지 정한다(WP-3523).
 * lock 은 useWikiHtmlLock 의 결과, userId 는 나다. onBegin 은 편집을 시작할 때(새로·이어 고치기) 시작 소스로 불린다 — 화면이 편집 화면을 그 소스로 띄운다(WP-1309). saving 인 동안은 잠금을 잃은 것으로 보지 않는다 — 내 저장이 푼 잠금의 알림이 저장 응답보다 먼저 와도 「잠금이 풀려
 * 편집이 끝났다」고 잘못 알리지 않게(저장이 끝나면 finishSaved 가 정리한다).
 */
export function useHtmlEditSession(
  pageId: number,
  {
    lock,
    saving,
    savingRequestRef,
    userId,
    onBegin,
    flushInput,
  }: {
    lock: WikiHtmlLockStatus | undefined
    saving: boolean
    savingRequestRef: RefObject<HtmlSaveRequest | null>
    userId: number | undefined
    onBegin?: (html: string) => void
    flushInput?: (waitMs: number) => Promise<HtmlFlushedSource> | undefined
  },
) {
  const qc = useQueryClient()
  // 상태와 ref 를 함께 바꾼다 — 타이머·정리 콜백은 렌더를 기다리지 않고 ref 로 지금 값을 본다(끝낸 직후 도착한 잠금 상태를 「잃음」으로 오해하지 않게).
  const [editing, setEditingState] = useState<HtmlEditing | null>(null)
  const editingRef = useRef<HtmlEditing | null>(null)
  const setEditing = useCallback((next: HtmlEditing | null) => {
    editingRef.current = next
    setEditingState(next)
  }, [])
  const [resume, setResume] = useState<HtmlResumePrompt | null>(null)
  // 쥔 편집 세션 — 「편집」 성공부터 저장·취소·끝내기까지(이어 고칠지 묻는 동안도 쥐고 있다).
  const sessionRef = useRef<LockSession | null>(null)
  // 화면 방문 표지(WP-3523) — 떠나면 left 가 된다. 「편집」 요청은 시작할 때 표지를 잡아, 응답을 기다리는 사이 떠났는지 본다.
  const visitRef = useRef<{ left: boolean }>({ left: false })
  // 마지막 입력 시각·보낼 신호가 있는지(마지막 신호 뒤 입력, 또는 넘겨받을 앞 저장본)·마지막으로 서버에 남긴 소스(모르면 null) — 렌더와 무관한 타이머 판정용이라 ref 에 둔다.
  const lastInputAt = useRef(0)
  const unsent = useRef(false)
  const lastSentHtml = useRef<string | null>(null)
  // 서버에 남아 있는 것으로 아는 소스(WP-3476) — 편집 시작 소스, 또는 mine=true 를 받은 신호의 소스. lastSentHtml 은 「보낼지」만 가려서
  // 이어 고치기 직후 비어 있으므로 따로 둔다. 둘 다 소스를 보내면 비우고(keptHtml 은 다른 소스일 때만),
  // 가장 나중에 보낸 소스가 남았다는 응답으로만 다시 채운다(WP-3482). mine=false 응답의 저장본 시각이 keptAt 과 다르면 비운다(WP-3501).
  const keptHtml = useRef<string | null>(null)
  // keptHtml 이 남은 임시 저장본의 시각(WP-3501) — 그사이 지워지거나 다른 창이 덮었는지 견준다. null 이면 견줄 저장본이 없다
  // (원본으로 새로 시작 — 페이지에 있는 내용, 또는 시각을 주지 않는 옛 서버).
  const keptAt = useRef<string | null>(null)
  // 소스를 실은 신호의 순번(WP-3482) — 겹친 요청이 늦게 닿아도 서버가 옛 소스를 버리게 한다. 이 화면이 사는 동안 되돌리지 않는다.
  const htmlSeq = useRef(0)
  // 마지막 신호의 결과를 기다리며 끝내는 중인 세션 — 그사이 또 끝내라는 판정이 와도 한 번만 끝낸다.
  const endingRef = useRef<LockSession | null>(null)
  const [ending, setEndingState] = useState(false)
  // 마지막 신호가 실패해 끝내지 못한 세션 — 잠금까지 잃었으면 다시 보내 끝낼 때까지 입력을 계속 막는다(서버가 그사이 입력을 받아 주지 않는다).
  const [endFailed, setEndFailed] = useState<LockSession | null>(null)
  const setEnding = useCallback((s: LockSession | null) => {
    endingRef.current = s
    setEndingState(s != null)
  }, [])
  // 응답을 기다리는 신호 — 편집을 끝내거나 떠날 때 이 결과를 받은 뒤 잠금을 푼다(풀기가 먼저 닿으면 서버가 소스를 남기지 않는다).
  const inFlight = useRef<Promise<WikiHtmlLockStatus> | null>(null)
  // 저장 중인지 — 마지막 신호를 기다리는 사이 「저장」을 눌렀으면 저장 결과가 편집을 끝낼지 정한다.
  const savingRef = useLatest(saving)
  // 입력 받기는 최신 콜백을 부른다 — 의존성에 넣으면 렌더마다 신호 타이머가 처음부터 다시 돈다.
  const flushInputRef = useLatest(flushInput)
  // 시작 알림은 최신 콜백을 부른다(begin 을 콜백마다 다시 만들지 않게).
  const onBeginRef = useRef(onBegin)
  useEffect(() => {
    onBeginRef.current = onBegin
  })

  // 서버가 권한 없음·문서 없음으로 거절했다 — 편집 중일 때만 표시한다(까닭은 HtmlEditing.lost).
  // 상세도 다시 받는다(WP-3636) — 삭제 알림이 없었어도 「취소」한 뒤 옛 문서 대신 안내가 보이게.
  const markAccessLost = useCallback(() => {
    const cur = editingRef.current
    if (!cur) return
    setEditing({ ...cur, lost: 'access' })
    void qc.invalidateQueries({ queryKey: wikiKeys.page(pageId) })
  }, [pageId, qc, setEditing])

  // 화면의 소스가 서버에 남은 것으로 알 수 없는지(WP-3476) — 응답 전에 지워지는 unsent 로는 가릴 수 없다.
  const hasUnkeptInput = useCallback(() => {
    const cur = editingRef.current
    return cur != null && cur.edited && cur.html !== keptHtml.current
  }, [])

  // 잠금을 잃었는데 남지 않은 입력이 있다 — 닫지 않고 표시만 한다. 권한 상실 표시는 덮지 않는다.
  const markLockLost = useCallback(() => {
    const cur = editingRef.current
    if (cur && !cur.lost) setEditing({ ...cur, lost: 'lock' })
  }, [setEditing])

  // 잠금 캐시가 아직 그 잠금(이 세션, 또는 「잠금 풀기」로 확인한 남의 편집)이면 「풀림」으로 바꾼다 — 그사이 누가 새로 가져갔으면 그 상태를 그대로 둔다.
  const clearLock = useCallback(
    (s: Pick<WikiHtmlLockStatus, 'holderId' | 'acquiredAt'>) =>
      qc.setQueryData<WikiHtmlLockStatus>(wikiKeys.htmlLock(pageId), (old) =>
        isSameHtmlLock(old, s) ? UNLOCKED_HTML_LOCK : old,
      ),
    [pageId, qc],
  )

  // 신호 응답의 잠금 상태를 캐시에 넣는다. 응답은 늦게 올 수 있다 — 그사이 알림(SSE)이 이 세션의 잠금을 이미 바꿔 놓았으면 덮지 않고,
  // 잠금을 잃었거나 캐시와 어긋나면 지금 상태를 다시 받는다(남이 쥐었는데 「풀려서 저장할 수 있다」고 안내하지 않게, WP-3476).
  const applyBeatLock = useCallback(
    (s: LockSession, status: WikiHtmlLockStatus) => {
      const queryKey = wikiKeys.htmlLock(pageId)
      const own = isSameHtmlLock(qc.getQueryData<WikiHtmlLockStatus>(queryKey), s)
      if (own) qc.setQueryData(queryKey, status)
      if (!own || !status.mine) void qc.invalidateQueries({ queryKey })
    },
    [pageId, qc],
  )

  // 입력 — 다음 신호 때 임시 저장본으로 보낸다.
  const change = useCallback(
    (html: string) => {
      const cur = editingRef.current
      if (!cur) return
      lastInputAt.current = Date.now()
      unsent.current = true
      setEditing({ ...cur, html, edited: true })
    },
    [setEditing],
  )

  // 편집 중 신호 — 마지막으로 남긴 소스와 같으면 소스 없이(시각만 미룬다) 보낸다. 소스를 실으면 순번을 함께 싣고, 그 뒤로 더 보낸 소스가 없을 때
  // 남았다는 응답을 받으면 lastSentHtml·keptHtml 을 바꾼다(WP-3482).
  // 403·404 는 다시 보내도 같다 — 아직 이 세션을 편집 중이면 여기서 권한 상실로 표시한다(WP-3469). 부르는 쪽은 그 밖의 실패만 정한다.
  // probe 면 늘 소스 없이 보낸다 — 권한이 남아 있는지만 본다. 고치지 않은 원본도 싣지 않는다 — 임시 저장본으로 남길 것이 아니다.
  // mine=false 면 소스 없는 신호라도 저장본 시각(draftSavedAt)을 keptAt 과 견준다 — 지워졌거나 바뀌었으면 남은 것으로 보지 않는다.
  // 필드가 없으면(옛 서버) 견주지 않는다(WP-3501).
  const sendHeartbeat = useCallback(
    (s: LockSession, cur: HtmlEditing, probe = false) => {
      const html = probe || !cur.edited || cur.html === lastSentHtml.current ? undefined : cur.html
      const seq = html != null ? ++htmlSeq.current : undefined
      if (html != null) {
        // 응답을 받기 전에는 서버에 무엇이 남았는지 모른다 — 앞 내용으로 되돌려도 「이미 남았다」로 보아 소스를 빼지 않게(WP-3482).
        lastSentHtml.current = null
        if (html !== keptHtml.current) keptHtml.current = null
      }
      const sent = wikiApi
        .heartbeatHtmlLock(pageId, { token: s.token, ...(html != null ? { html, baseVersion: cur.draftBase, seq } : {}) })
        .then((r) => {
          const { mine, draftSavedAt } = r.data
          // 끝난 세션의 늦은 응답은 기록을 바꾸지 않는다.
          if (sessionRef.current !== s) return r.data
          if (mine) {
            // 그 뒤에 더 보낸 소스가 있으면 이 응답으로는 무엇이 남았는지 모른다.
            if (html != null && seq === htmlSeq.current) {
              lastSentHtml.current = html
              keptHtml.current = html
              keptAt.current = draftSavedAt ?? null
            }
          } else if (draftSavedAt !== undefined && keptAt.current != null && !sameInstant(draftSavedAt, keptAt.current)) {
            keptHtml.current = null
          }
          return r.data
        })
        .catch((e) => {
          if (sessionRef.current === s && isNotFoundOrForbiddenError(e)) markAccessLost()
          throw e
        })
        .finally(() => {
          if (inFlight.current === sent) inFlight.current = null
        })
      inFlight.current = sent
      return sent
    },
    [pageId, markAccessLost],
  )

  // 끝내기 전에 기다릴 신호 — 보내지 않은 입력이 있으면 지금 보내고, 없으면 응답을 기다리는 신호. 기다릴 것이 없으면 null.
  // 권한·잠금을 잃은 뒤의 신호는 남길 수 없어 보내지 않는다.
  const flushPending = useCallback(
    (s: LockSession, cur: HtmlEditing | null) => {
      const pending = cur && !cur.lost && unsent.current ? sendHeartbeat(s, cur) : inFlight.current
      unsent.current = false
      return pending
    },
    [sendHeartbeat],
  )

  // 남길 것 — 고쳤는데 서버에 남은 것으로 알 수 없는 소스. 권한·잠금을 잃은 편집은 이미 띠로 알려 빼며, 없으면 null.
  const unkeptOf = useCallback(
    (cur: HtmlEditing | null) => (cur != null && cur.edited && !cur.lost && cur.html !== keptHtml.current ? cur : null),
    [],
  )

  // 놓는 세션의 마지막 입력을 남긴다(WP-3523) — 남았으면(또는 남길 것이 없으면) true, 확인하지 못했으면 false. HTML_EDIT_END_WAIT_MS 안에 끝난다.
  // 일시 실패만 다시 보낸다. 첫 신호는 부른 자리에서 동기로 나간다(화면 떠나기 정리).
  // 같은 소스를 저장 중이었으면 그 결과까지 받는다 — 성공하면 남은 것이다. stop 이 끊기면(계정 바뀜) 더 기다리지 않는다 — 토큰이 비기 전에 잠금을 풀게.
  const flushLast = useCallback(
    async (s: LockSession, cur: HtmlEditing | null, unkept: HtmlEditing | null, stop: AbortSignal): Promise<boolean> => {
      // 떠나는 순간 보내던 저장 — 첫 await 전에 읽는다. 그 뒤에 더 친 입력은 이 저장에 없다.
      const saving = savingRequestRef.current
      const saved = unkept && saving?.html === unkept.html ? saving.succeeded : undefined
      let sent = flushPending(s, cur) ?? (unkept ? sendHeartbeat(s, unkept) : null)
      if (!sent) return true
      const until = Date.now() + HTML_EDIT_END_WAIT_MS
      // 신호의 응답·다시 보내기를 기다리다 먼저 끝낼 일 — 저장이 성공했거나 계정이 바뀌었다.
      const stopped = whenStopped(stop)
      const early: Promise<'saved' | 'stopped'>[] = [stopped]
      if (saved) early.push(saved.then((ok) => (ok ? 'saved' : stopped)))
      for (;;) {
        const result = await withTimeout(Promise.race([sent.catch((e: unknown) => ({ failed: e })), ...early]), until - Date.now())
        if (result === 'saved' || !unkept) return true
        if (result === 'stopped') return false
        const failed = result && 'failed' in result ? result.failed : undefined
        if (!isTransientRequestError(failed) || Date.now() + HTML_LEAVE_RETRY_MS >= until) {
          const kept = result != null && 'mine' in result && result.mine
          // 임시 저장본으로 남았어도 저장이 끝난 뒤에 잠금을 푼다 — 먼저 풀면 서버가 저장하며 임시 저장본을 지우지 못해 옛 내용을 이어 고칠지 묻는다.
          const ended = saved && (await withTimeout(Promise.race([saved, stopped]), until - Date.now()))
          return kept || ended === true
        }
        const woken = await Promise.race([sleep(HTML_LEAVE_RETRY_MS), ...early])
        if (woken) return woken === 'saved'
        sent = sendHeartbeat(s, unkept)
      }
    },
    [flushPending, savingRequestRef, sendHeartbeat],
  )

  // 세션을 놓는다 — 마지막 신호 뒤 입력이 있었으면 먼저 신호로 남기고(「이어서 고칠 수 있어요」가 최대 한 간격 분량을 잃지 않게) 잠금만 푼다(임시 저장본은 남긴다).
  // 편집 끝내기(무입력·잠금 잃음·묻는 창 닫기)와 화면 떠나기가 함께 쓴다. 세션이 이미 넘어갔으면 서버가 둘 다 거절한다(다른 창의 잠금·저장본을 건드리지 않는다).
  const flushAndRelease = useCallback(
    (cur: HtmlEditing | null) => {
      const s = sessionRef.current
      sessionRef.current = null
      if (!s) return
      const unkept = unkeptOf(cur)
      // 화면이 내려가면 「저장 안 한 입력」 등록이 풀린다 — 남은 것을 확인하거나 알림이 닫힐 때까지 여기서 붙잡는다.
      // 알림이 뜨기 전에 로그인이 만료되면 붙잡지 않는다 — 로그인 화면으로 보내며 까닭 모를 나가기 확인이 뜬다(흔적은 보내기 직전에 지워진다, api/client).
      let notified = false
      const releaseHold = unkept ? holdUnsavedInput(() => notified || hasSessionFlag()) : undefined
      // 남기는 사이 계정이 바뀌면(로그아웃 등) 다시 보내지도 알리지도 붙잡지도 않고 바로 잠금을 푼다.
      const stop = new AbortController()
      const stopWatching = onIdentityChange(() => {
        stop.abort()
        releaseHold?.()
      })
      void flushLast(s, cur, unkept, stop.signal)
        .then((kept) => {
          const released = wikiApi.releaseHtmlLock(pageId, { keepDraft: true, token: s.token }).then(() => clearLock(s))
          if (!kept && !stop.signal.aborted && unkept && releaseHold) {
            notified = true
            const title = qc.getQueryData<WikiPageDetail>(wikiKeys.page(pageId))?.title
            notifyHtmlLeftUnsent({ token: s.token, title, html: unkept.html, onClosed: releaseHold })
          } else {
            releaseHold?.()
          }
          return released
        })
        .catch(() => undefined)
        .finally(stopWatching)
    },
    [pageId, qc, unkeptOf, flushLast, clearLock],
  )

  // 끝낼지 정한다(endKeepingDraft 가 화면에 남은 입력을 받은 뒤 부른다) — 편집을 끝내고 내용은 임시 저장본으로 남긴다(잠금만 푼다). 입력이 없을 때·잠금을 잃었을 때·묻는 창을 답 없이 닫을 때.
  // 고친 것이 있으면 마지막 신호의 결과를 받은 뒤 닫는다 — 403·404 면 남길 곳이 없으니 닫지 않고 권한 상실로 알린다(WP-3469).
  // mine=false 인데 남지 않은 입력이 있어도 닫지 않는다(WP-3476) — 남겼던 임시 저장본이 지워지거나 바뀌었어도 남지 않은 것이다(WP-3501). 보낼 입력이 없으면
  // 소스 없는 신호로 권한만 확인한다. answered: 방금 신호의 응답을 받고 끝내는 것이라 확인이 필요 없다.
  const settleEnd = useCallback(
    (message: string | undefined, answered: boolean) => {
      const s = sessionRef.current
      // 방금 신호가 mine=false 였고 남지 않은 입력이 있다.
      if (answered && hasUnkeptInput()) {
        markLockLost()
        return
      }
      const finish = (text = message) => {
        const cur = editingRef.current
        setEditing(null)
        setResume(null)
        flushAndRelease(cur)
        if (text) toast.info(text)
      }
      const cur = editingRef.current
      // 고치지 않은 편집은 신호의 결과와 상관없이 닫는다 — 남기지 못할 내용이 없다(WP-3501).
      let last = s && cur?.edited ? flushPending(s, cur) : null
      if (s && cur?.edited && !answered) last ??= sendHeartbeat(s, cur, true)
      if (!s || !last) {
        finish()
        return
      }
      setEnding(s)
      // 기다리는 사이 저장·취소·화면 떠나기로 끝났거나 「저장」이 먼저 권한 상실을 알렸으면 아무것도 하지 않는다.
      // 저장 중이면 닫지 않는다 — 저장이 실패하면 잠금 잃음 effect·10분 판정이 다시 끝낸다.
      // 그사이 다시 입력했고 잠금도 이 세션 것이면(mine) 이어서 고친다.
      // 신호가 연결 끊김·5xx 로 실패하거나 응답이 너무 늦으면(status 없음) 닫지 않는다 — 남았는지 모르는 입력을 다음 간격에 다시 보내고, 그 응답이나 10분 판정이 다시 끝낸다.
      void withTimeout(last.catch(() => null), HTML_EDIT_END_WAIT_MS).then((status) => {
        if (endingRef.current === s) setEnding(null)
        if (sessionRef.current !== s || editingRef.current?.lost) return
        if (status == null) {
          unsent.current = true
          setEndFailed(s)
          // 간격마다 되풀이될 수 있어 같은 id 로 하나만 띄운다.
          toast.warning(END_FAILED_MESSAGE, { id: `html-edit-end-failed-${pageId}` })
          return
        }
        if (savingRef.current || (status.mine && unsent.current)) return
        if (!status.mine) {
          // 띠 문구(풀림·누가 편집을 시작함)가 이 캐시로 갈린다.
          applyBeatLock(s, status)
          if (hasUnkeptInput()) {
            markLockLost()
            return
          }
        }
        // 무입력으로 끝내려던 사이 잠금을 잃었으면 그 까닭을 알린다.
        finish(status.mine ? message : lostLockMessage(deriveHtmlLock(status, userId, undefined)))
      })
    },
    [applyBeatLock, flushAndRelease, flushPending, hasUnkeptInput, markLockLost, pageId, savingRef, sendHeartbeat, setEditing, setEnding, userId],
  )

  // 저절로 편집을 끝낸다(무입력·잠금 잃음·묻는 창 닫기) — 화면이 아직 넘기지 않은 입력부터 받고 정한다(WP-3476). 받는 동안 입력을 막는다.
  const endKeepingDraft = useCallback(
    (message?: string, answered = false) => {
      const s = sessionRef.current
      // 권한·잠금을 잃은 뒤에는 화면이 고치던 내용의 마지막 자리라 저절로 닫지 않는다.
      if (editingRef.current?.lost || (s && endingRef.current === s)) return
      // 저장 중에 온 mine=false 는 그 저장이 푼 잠금일 수 있다 — 저장 결과가 정한다(실패하면 잠금 잃음 effect 가 다시 온다).
      if (answered && savingRef.current) return
      const before = editingRef.current?.html
      const flushing = before != null ? flushInputRef.current?.(HTML_EDIT_END_WAIT_MS) : undefined
      if (!s || !flushing) {
        settleEnd(message, answered)
        return
      }
      setEnding(s)
      void flushing
        .catch(() => null)
        .then((received) => {
          if (endingRef.current === s) setEnding(null)
          // 받는 사이 저장·취소·화면 떠나기로 끝났거나 권한 상실을 알렸으면 아무것도 하지 않는다. 저장 중이면 저장 결과가 정한다.
          if (sessionRef.current !== s || editingRef.current?.lost) return
          const html = received?.html
          if (html != null && html !== editingRef.current?.html) change(html)
          const own = isSameHtmlLock(qc.getQueryData<WikiHtmlLockStatus>(wikiKeys.htmlLock(pageId)), s)
          // 남은 입력을 못 받았으면 닫지 않는다(WP-3505). 저장 중이면 저장 결과가 정하고, 무입력 판정이고 잠금이 이 세션 것이면 다음 간격에 다시 본다.
          if (!received?.complete) {
            if (!savingRef.current && (answered || !own)) markLockLost()
            return
          }
          // 방금까지 치고 있었고 잠금도 이 세션 것이면(10분 무입력 판정) 끝내지 않고 이어 고친다. 받은 입력은 화면이 이미 넣었을 수 있어 받기 전 소스와 견준다.
          if (editingRef.current?.html !== before && own) return
          if (!savingRef.current) settleEnd(message, answered)
        })
    },
    [change, flushInputRef, markLockLost, pageId, qc, savingRef, setEnding, settleEnd],
  )

  // 편집 중 신호를 보내고 응답·실패를 처리한다 — 간격 신호와 편집을 시작한 직후 신호가 함께 쓴다(WP-3501).
  const beat = useCallback(
    (s: LockSession, cur: HtmlEditing) => {
      unsent.current = false
      sendHeartbeat(s, cur)
        .then((status) => {
          // 이 신호를 보낸 뒤 「저장」이 먼저 거절됐으면 잠금 상태로 편집을 끝내지 않는다.
          if (sessionRef.current !== s || editingRef.current?.lost) return
          applyBeatLock(s, status)
          // 신호 응답의 mine 은 세션으로 가린다 — 안내 문구(내 다른 창인지)는 쥔 사람으로 다시 가린다.
          if (!status.mine) endKeepingDraft(lostLockMessage(deriveHtmlLock(status, userId, undefined)), true)
        })
        .catch(() => {
          // 신호가 실패하면(연결 끊김·5xx) 다음 간격에 다시 보낸다. 권한을 잃었으면(sendHeartbeat 가 표시) 간격 판정이 돌아가 보내지 않는다.
          // 이미 끝난 편집의 늦은 실패면 그대로 둔다 — 그사이 시작한 새 편집이 까닭 없이 신호를 보내지 않게(WP-3482).
          if (sessionRef.current === s) unsent.current = true
        })
    },
    [userId, applyBeatLock, endKeepingDraft, sendHeartbeat],
  )

  // draft: 남아 있던 임시 저장본(없으면 null). continueDraft 면 그 내용으로 이어 고치고, 아니면 원본(page)으로 시작한다.
  const begin = useCallback(
    (page: WikiPageDetail, draft: WikiHtmlDraftInfo | null, continueDraft = false) => {
      const resumed = continueDraft ? draft : null
      const html = resumed ? resumed.html : (page.html ?? '')
      lastInputAt.current = Date.now()
      // 남아 있던 저장본은 이 세션의 신호가 닿으면 이 세션의 것이 된다 — 실패하면 다음 간격에 다시 보낸다.
      unsent.current = draft != null
      // 이어 고치는 소스는 이미 서버에 있다 — 고치기 전에는 싣지 않는다.
      lastSentHtml.current = resumed?.html ?? null
      keptHtml.current = html
      keptAt.current = resumed?.updatedAt ?? null
      // 앞 편집을 끝내기를 기다리던 중에 취소하고 다시 시작했어도 새 편집은 막히지 않는다.
      setEnding(null)
      setEndFailed(null)
      setResume(null)
      // 저장 기준은 다시 받은 지금 version 이다.
      const next = { html, baseVersion: page.version, draftBase: resumed?.baseVersion ?? page.version, edited: resumed != null }
      setEditing(next)
      onBeginRef.current?.(html)
      // 저장본이 있었으면 간격을 기다리지 않고 바로 보낸다 — 그 직후 잠금을 잃고 저장·취소해도 저장본이 이 세션의 것이라 다시 묻지 않는다.
      // 저장·취소 없이 끝나면 그 내용·기준 version 은 그대로 남는다(WP-3501).
      if (draft && sessionRef.current) beat(sessionRef.current, next)
    },
    [beat, setEditing, setEnding],
  )

  const start = useMutation({
    onMutate: () => visitRef.current,
    mutationFn: async () => {
      const visit = visitRef.current
      const acquired = (await wikiApi.acquireHtmlLock(pageId)).data
      // 원본을 못 받거나 떠났으면 편집을 시작하지 않으니 얻은 잠금을 바로 돌려준다(남이 10분 동안 막히지 않게).
      // 떠나기 정리는 이 응답 전에 끝나 잠금을 풀지 못했다 — 그래서 여기서 돌려준다(WP-3523).
      const giveBack = () => wikiApi.releaseHtmlLock(pageId, { keepDraft: true, token: acquired.token }).catch(() => undefined)
      if (visit.left) {
        await giveBack()
        return null
      }
      // 잠금을 얻은 뒤의 원본·version 으로 시작한다 — 캐시가 낡았으면 남의 저장을 덮지 않게.
      let fresh: WikiPageDetail
      try {
        fresh = (await wikiApi.getPage(pageId)).data
      } catch (e) {
        await giveBack()
        throw e
      }
      if (visit.left) {
        await giveBack()
        return null
      }
      return { acquired, fresh }
    },
    onSuccess: (result) => {
      // 떠난 방문이면 편집을 시작하지 않는다(잠금은 이미 돌려줬다).
      if (!result) return
      const { acquired, fresh } = result
      sessionRef.current = { token: acquired.token, holderId: acquired.lock.holderId, acquiredAt: acquired.lock.acquiredAt }
      // 앞 편집의 응답 없는 신호를 새 편집이 이어받지 않게 한다 — 떠날 때 잠금을 늦게 풀거나, 그 실패로 새 편집이 신호를 보낸다(WP-3482).
      inFlight.current = null
      qc.setQueryData(wikiKeys.page(pageId), fresh)
      // 앞 편집이 끝나며 다시 받던 잠금 상태가 늦게 와 새 잠금을 덮지 않게 멈춘다.
      void qc.cancelQueries({ queryKey: wikiKeys.htmlLock(pageId) })
      qc.setQueryData(wikiKeys.htmlLock(pageId), acquired.lock)
      const draft = acquired.draft
      if (draft && draft.html !== (fresh.html ?? '')) setResume({ draft, fresh })
      else begin(fresh, draft)
    },
    onError: (e, _, visit) => {
      void qc.invalidateQueries({ queryKey: wikiKeys.htmlLock(pageId) })
      // 지워졌거나 볼 수 없게 된 문서(WP-3636) — 삭제 알림을 놓쳤어도 상세를 다시 받아 화면이 안내로 바뀌게 한다.
      if (isNotFoundOrForbiddenError(e)) void qc.invalidateQueries({ queryKey: wikiKeys.page(pageId) })
      // 떠난 뒤의 실패는 다른 화면에 알리지 않는다(WP-3523). 다시 받기는 돌아왔을 때를 위해 그대로 한다.
      const left = visit?.left === true
      // 화면이 낡아 잠금을 못 본 사이 누가 잠갔다(WP-3210) — 「잠긴 페이지」로 알리고 상세를 다시 받아 띠·막힘을 맞춘다.
      if (extractApiErrorCode(e) === PAGE_EDIT_LOCKED_CODE) {
        if (!left) toast.error(EDIT_LOCKED_REASON)
        void qc.invalidateQueries({ queryKey: wikiKeys.page(pageId) })
        return
      }
      if (!left) handleApiError(e, '편집을 시작하지 못했습니다')
    },
  })

  /** 이어 고칠지 답한다 — true 면 임시 저장본, false 면 지금 원본으로 시작. 기준은 다시 받은 지금 version(알린 뒤라 그사이 저장을 덮어도 된다 — 먼저 저장된 내용은 버전 기록에 남는다). */
  const answerResume = (continueDraft: boolean) => {
    if (!resume) return
    begin(resume.fresh, resume.draft, continueDraft)
  }

  /** 묻는 창을 답 없이 닫으면 편집을 시작하지 않는다 — 잠금만 풀고 임시 저장본은 그대로 둔다. */
  const dismissResume = () => endKeepingDraft()

  const cancel = () => {
    const accessLost = editingRef.current?.lost === 'access'
    const s = sessionRef.current
    sessionRef.current = null
    setEditing(null)
    if (!s) return
    void wikiApi
      .releaseHtmlLock(pageId, { token: s.token })
      .then(() => clearLock(s))
      .catch((e) => {
        // 권한을 잃은 뒤의 풀기 거절(403·404)은 이미 알린 일이다 — 다시 알리지도, 잠금 상태를 다시 받지도 않는다. 연결 끊김·5xx 는 알린다.
        if (accessLost && isNotFoundOrForbiddenError(e)) return
        handleApiError(e, '편집을 취소하지 못했습니다')
        void qc.invalidateQueries({ queryKey: wikiKeys.htmlLock(pageId) })
      })
  }

  /**
   * 저장이 version 충돌(409)로 막힌 뒤 다시 받은 version 으로 기준을 옮긴다 — 다음 「저장」이 같은 409 에 갇히지 않게.
   * 잠금을 쥔 동안엔 서버가 다른 쓰기를 모두 막으므로, 이 409 는 「편집」으로 잠금을 얻기 직전에 끼어든 저장(얻기와 원본 다시 받기 사이)이나
   * 잠금을 잃은 사이의 저장(WP-3476)에서 생긴다.
   * 그 저장은 버전 기록에 남으니 알린 뒤 다시 저장하면 덮어도 된다.
   */
  const rebase = (baseVersion: number) => {
    const cur = editingRef.current
    if (cur) setEditing({ ...cur, baseVersion })
  }

  /** 편집 「저장」에 실을 이 세션의 표지 — 맞으면 서버가 저장과 함께 잠금을 풀고 임시 저장본을 지운다. */
  const lockToken = () => sessionRef.current?.token

  const finishSaved = () => {
    const s = sessionRef.current
    sessionRef.current = null
    setEditing(null)
    if (s) clearLock(s)
  }

  // 「잠금 풀기」(스페이스 소유자) — 확인 창에 보인 사람(holderId)의 잠금만 푼다(WP-3506). 끝나면 지금 상태를 다시 받는다 — 응답이 오는 사이
  // 남이(또는 같은 사람이 다시) 편집을 시작했을 수 있어, 캐시가 보낼 때의 그 잠금일 때만 「풀림」으로 바꾼다. 받는 중이던 조회는 버려져 풀기 전 상태가 늦게 덮지도 않는다.
  const forceRelease = useMutation({
    mutationFn: (holderId: number) => wikiApi.releaseHtmlLock(pageId, { force: true, holderId }),
    // 보낼 때의 잠금 — 창을 열어 둔 사이 같은 사람이 다시 시작했으면 서버는 그 편집을 푼다(창을 연 때의 잠금과 시각이 다르다).
    onMutate: () => qc.getQueryData<WikiHtmlLockStatus>(wikiKeys.htmlLock(pageId)),
    // 아래 다시 받기가 늦거나 실패해도 풀린 편집의 띠가 남아 「편집」을 막지 않게 한다.
    onSuccess: (_, holderId, sent) => {
      if (sent?.holderId === holderId) clearLock(sent)
    },
    onError: (e) => handleApiError(e, '잠금을 풀지 못했습니다'),
    onSettled: () => {
      void qc.invalidateQueries({ queryKey: wikiKeys.htmlLock(pageId) })
    },
  })

  const isEditing = editing != null
  // 고친 내용이 있으면 탭 닫기·새로고침을 경고하고, 다른 창의 새 버전 자동 새로고침이 편집을 날리지 않게 「저장 안 한 입력」으로 등록한다.
  useUnsavedChangesWarning(editing?.edited === true)
  // 감싼 화면(프로젝트)이 접근을 잃었으면 신호가 거절된 것과 같이 다룬다(WP-3477) — 보낼 입력이 없으면 거절될 신호도 없어,
  // 10분 뒤 편집이 끝나며 붙잡기가 풀려 고치던 글이 사라진다.
  const screenAccessLost = useHoldScreenWhileUnsaved(editing?.edited === true)
  const losesDraft = screenAccessLost && editing?.edited === true && editing.lost !== 'access'
  // 접근을 되찾아도 표시는 거두지 않는다 — 그사이 잠금이 만료되거나 넘어갔을 수 있어 다시 저장된다고 보장할 수 없다.
  // 「저장」은 그대로 할 수 있다.
  useEffect(() => {
    if (losesDraft) markAccessLost()
  }, [losesDraft, markAccessLost])

  // 편집 중 신호·10분 무입력 판정 — 편집하는 동안만 돈다. 신호 응답이 mine=false 면(잠금을 잃음 — 내 다른 창이 가져간 경우는 이것으로만 안다) 편집을 끝낸다.
  useEffect(() => {
    if (!isEditing) return
    const timer = setInterval(() => {
      const cur = editingRef.current
      const s = sessionRef.current
      // 권한·잠금을 잃은 뒤에는 보낼 곳이 없고, 10분이 지나도 끝내지 않는다 — 10분 판정보다 먼저 본다.
      if (!cur || !s || cur.lost) return
      if (Date.now() - lastInputAt.current >= HTML_EDIT_IDLE_MS) {
        endKeepingDraft(IDLE_END_MESSAGE)
        return
      }
      if (unsent.current) beat(s, cur)
    }, HTML_EDIT_HEARTBEAT_MS)
    return () => clearInterval(timer)
  }, [isEditing, beat, endKeepingDraft])

  // 편집 중인데 잠금 캐시가 이 세션 것이 아니게 됐다(SSE·다시 받은 상태 — 소유자가 풀었거나 남·내 다른 창이 시작함) — 편집을 끝내고 내용은 임시 저장본으로 남긴다
  // (남지 않은 입력이 있으면 endKeepingDraft 가 끝내지 않는다).
  // 이 세션인지는 쥔 사람과 시작 시각으로 가린다 — 내 다른 창이 가져가면 쥔 사람은 같지만 시작 시각이 바뀐다.
  useEffect(() => {
    const s = sessionRef.current
    if (!isEditing || saving || !lock || !s) return
    if (isSameHtmlLock(lock, s)) return
    endKeepingDraft(lostLockMessage(lock))
  }, [lock, isEditing, saving, endKeepingDraft])

  // 화면을 떠나면(다른 페이지로 이동) 고치던 내용을 남기고 잠금을 푼다 — 다른 사람이 10분을 기다리지 않게. 이어 고칠지 묻는 중이었어도 쥔 잠금을 푼다.
  // 방문마다 새 표지 — StrictMode 의 되풀이나 pageId 가 바뀐 뒤에도 옛 요청이 새 방문을 편집 중으로 만들지 않게 한다(WP-3523).
  useEffect(() => {
    const visit = { left: false }
    visitRef.current = visit
    return () => {
      visit.left = true
      flushAndRelease(editingRef.current)
    }
  }, [flushAndRelease])

  // 권한·잠금을 잃은 뒤에는 화면이 마지막 자리라 막지 않는다(기다리는 사이 「저장」이 먼저 거절된 경우도).
  const inputBlocked = !editing?.lost && (ending || (endFailed != null && !isSameHtmlLock(lock, endFailed)))

  return { editing, inputBlocked, resume, start, answerResume, dismissResume, change, cancel, rebase, lockToken, finishSaved, markAccessLost, forceRelease }
}
