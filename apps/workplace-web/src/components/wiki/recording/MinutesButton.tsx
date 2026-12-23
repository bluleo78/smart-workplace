// 녹음 칸 머리의 「회의록 작성」 단추(WP-3234) — 상태 문구·선택 창·실패 안내를 그리고, 내가 시킨 작업이 본문에 들어가면 결과 막대를 띄운다.
import { useQueryClient } from '@tanstack/react-query'
import { Loader2 } from 'lucide-react'
import { useRef, useState } from 'react'
import { createPortal } from 'react-dom'

import { AiLabel } from '@/components/ai/AiLabel'
import { Button } from '@/components/ui/button'
import { isMinutesActive, useStartMinutes, useUndoMinutes, useWikiMinutes } from '@/hooks/queries/useWikiMinutes'
import { wikiKeys } from '@/hooks/queries/wikiKeys'
import { useAuth } from '@/hooks/useAuth'
import { focusLost } from '@/hooks/useRestoreFocusOnExit'
import { apiErrorResponse, extractApiErrorCode, handleApiError } from '@/lib/api-error'
import { BUSY_DESTRUCTIVE_LINK_CLASS, BUSY_OUTLINE_CLASS } from '@/lib/busyControl'
import { cn } from '@/lib/utils'
import type { MinutesState, Recording } from '@/types/wikiRecording'

import { MinutesChoiceDialog } from './MinutesChoiceDialog'
import { MinutesResultBar } from './MinutesResultBar'
import { isRecordingInProgress } from './recordingStatus'

export interface MinutesButtonProps {
  pageId: number
  recordings: Recording[]
  /** 녹음·회의록 기능을 쓸 수 있는가. */
  usable: boolean
  canEdit: boolean
  /** 본문에 지금 넣을 수 없는가(동기화 안 됨·수정 잠금). */
  blocked: boolean
  /** 결과 막대를 그릴 편집 영역의 자리. */
  barSlot: HTMLElement | null
}

export function MinutesButton({ pageId, recordings, usable, canEdit, blocked, barSlot }: MinutesButtonProps) {
  const { user } = useAuth()
  const qc = useQueryClient()
  const minutes = useWikiMinutes(pageId, true)
  const start = useStartMinutes(pageId)
  const undo = useUndoMinutes(pageId)
  const buttonRef = useRef<HTMLButtonElement>(null)
  // 「이미 있음」 응답을 받아 열린 선택 창 — 닫혀 있으면 null.
  const [choice, setChoice] = useState<{ canAdd: boolean } | null>(null)
  // 이 화면에서 내가 시작했거나 도는 것을 본 내 작업 — 되돌리기 막대는 이 안의 작업에만 띄운다.
  const [mineJobs, setMineJobs] = useState<ReadonlySet<number>>(new Set())

  const state = minutes.data
  const mine = user != null && state?.requestedBy === user.id
  const active = isMinutesActive(state)

  /** 내가 누른 작업이면 기억한다 — 남이 시작해 이미 도는 작업이 돌아온 것은 뺀다. */
  const remember = (s: MinutesState) => {
    if (user == null || s.requestedBy !== user.id || s.jobId == null) return
    const jobId = s.jobId
    setMineJobs((set) => (set.has(jobId) ? set : new Set(set).add(jobId)))
  }
  // 조회로 본 도는 중인 내 작업도 기억한다(렌더 중 상태 맞춤 — 이미 있으면 다시 부르지 않는다).
  if (state && active && mine && state.jobId != null && !mineJobs.has(state.jobId)) remember(state)

  const hasUsable = recordings.some((r) => r.status === 'READY' && r.utteranceCount > 0)
  const busy = active || start.isPending
  const locked = busy || blocked || !hasUsable
  const undoJobId = state?.undoJobId ?? null
  const showBar = canEdit && undoJobId != null && mineJobs.has(undoJobId)
  // 마지막 녹음을 지운 노트에서는 단추만 숨긴다 — 결과 막대의 되돌리기는 남는다.
  const showButton = canEdit && usable && recordings.length > 0
  // 실패 문구·안내는 「다시 시도」 단추와 함께만 낸다 — 기능이 꺼졌거나 편집 권한을 잃으면 할 수 있는 일이 없다.
  const jobFailed = mine && state?.status === 'FAILED'
  const failed = showButton && jobFailed
  // 서버가 준 개수 대신 녹음 목록에서 센다 — 녹음 알림을 놓치고 목록만 새로 받아도 옛 개수가 남지 않게.
  const inProgress = recordings.filter(isRecordingInProgress).length
  const skipped = showButton && hasUsable ? inProgress : 0
  const skippedId = `wiki-minutes-skipped-${pageId}`

  /** 작성 요청 — 늘 방식 없이 먼저 보내고, 이미 있다는 409 면 창에서 물어 방식을 붙여 다시 보낸다. */
  const request = (mode?: 'ADD' | 'REPLACE') =>
    start.mutate(mode, {
      onSuccess: (s) => {
        remember(s)
        // 동료가 올린 녹음을 목록이 놓쳤으면 뺀 개수가 비어 보인다 — 서버가 센 것과 다르면 목록을 다시 받는다.
        if (s.skippedRecordings !== inProgress) void qc.invalidateQueries({ queryKey: wikiKeys.recordings(pageId), exact: true })
      },
      onError: (e) => {
        if (mode == null && extractApiErrorCode(e) === 'MINUTES_EXISTS') {
          setChoice({ canAdd: apiErrorResponse(e)?.errors?.canAdd === 'true' })
          return
        }
        handleApiError(e, '회의록을 작성하지 못했습니다')
      },
    })

  /** 되돌리기 — 성공하면 막대가 사라지므로 초점을 작성 단추로 옮긴다. 그사이 본문 등 다른 곳으로 간 초점은 그대로 둔다. */
  const runUndo = (jobId: number) =>
    undo.mutate(jobId, {
      onSuccess: () => {
        // 막대가 먼저 사라졌으면 초점은 body 에 있다.
        if (!focusLost() && !barSlot?.contains(document.activeElement)) return
        // 읽던 화면이 녹음 칸으로 끌려가지 않게 스크롤 없이 옮긴다.
        buttonRef.current?.focus({ preventScroll: true })
      },
      onError: (e) => {
        handleApiError(e, '회의록을 되돌리지 못했습니다')
        void minutes.refetch()
      },
    })

  const announcement = active ? '회의록 작성 중' : failed ? '회의록 작성 실패' : showBar && !jobFailed ? '회의록 작성됨' : ''
  // 실패 안내는 단추 자리에서 한다 — 같은 단추 요소를 써서 다시 시도해도 초점이 남는다.
  const retrying = failed && !busy
  const serverMessage = retrying ? state?.errorMessage : null
  // 서버 까닭이 따로 없는 실패 — 단추 자체가 「실패 · 다시 시도」 링크 모양이 된다.
  const retryAsLink = retrying && !serverMessage
  const messageId = `wiki-minutes-message-${pageId}`
  // 단추 설명 — 뺀 녹음 개수와 실패 까닭 중 보이는 것.
  const describedBy = [skipped > 0 && skippedId, serverMessage && messageId].filter(Boolean).join(' ') || undefined

  return (
    <div className="flex flex-wrap items-center justify-end gap-2">
      {skipped > 0 && (
        <span id={skippedId} className="text-xs text-muted-foreground">
          변환 중인 녹음 {skipped}개 제외
        </span>
      )}
      {serverMessage && (
        <span id={messageId} className="text-xs text-destructive">
          {serverMessage}
        </span>
      )}
      {showButton ? (
        <Button
          ref={buttonRef}
          type="button"
          variant={retryAsLink ? 'link' : 'outline'}
          size="sm"
          aria-disabled={locked || undefined}
          aria-describedby={describedBy}
          // 잠김의 옅은 색은 링크 모양의 빨간 글자 뒤에 와야 이긴다(WP-3328).
          className={cn(
            retryAsLink && 'text-destructive underline',
            locked && (retryAsLink ? BUSY_DESTRUCTIVE_LINK_CLASS : BUSY_OUTLINE_CLASS),
            busy && 'cursor-progress',
          )}
          onClick={() => !locked && request()}
        >
          {busy && <Loader2 className="animate-spin" aria-hidden="true" />}
          {retrying ? (
            serverMessage ? '다시 시도' : '회의록 작성 실패 · 다시 시도'
          ) : active ? (
            '회의록 작성 중'
          ) : busy ? (
            '회의록 작성'
          ) : (
            <AiLabel>회의록 작성</AiLabel>
          )}
        </Button>
      ) : (
        active && <span className="text-xs text-muted-foreground">회의록 작성 중</span>
      )}
      <span role="status" className="sr-only" data-testid="wiki-minutes-status">
        {announcement}
      </span>
      <MinutesChoiceDialog
        open={choice != null}
        canAdd={choice?.canAdd ?? false}
        onClose={() => setChoice(null)}
        onChoose={(mode) => {
          setChoice(null)
          // 창이 열린 사이 잠겼으면(동료의 작성·수정 잠금·끊김) 요청하지 않는다.
          if (!locked) request(mode)
        }}
      />
      {showBar && barSlot && createPortal(<MinutesResultBar pending={undo.isPending} blocked={blocked || !usable} onUndo={() => runUndo(undoJobId)} />, barSlot)}
    </div>
  )
}
