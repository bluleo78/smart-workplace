// 결재 바로 처리 단추 묶음(WP-3196) — 홈 「결재 대기」 위젯·알림 행이 문서를 열지 않고 승인·반려(합의는 동의·반대)한다.
// 문서 화면의 처리 막대(ApprovalActionBar)와 같은 ref 잠금·409 처리 방식을 따르되, 단추는 내 차례 종류(kind)로만 고른다.
import { type MouseEvent, useRef, useState } from 'react'
import { toast } from 'sonner'

import { approvalApi } from '@/api/approval'
import { Button } from '@/components/ui/button'
import { Textarea } from '@/components/ui/textarea'
import { useApprovalAction, useRefreshApproval } from '@/hooks/queries/useApproval'
import { useRestoreFocusOnExit } from '@/hooks/useRestoreFocusOnExit'
import { apiErrorStatus, extractApiError, isConflictError } from '@/lib/api-error'
import { actionLabel } from '@/lib/approval/display'
import type { ApprovalAction, TurnKind } from '@/types/approval'

interface Props {
  documentId: number
  /** 문서 제목 — 단추 이름에 넣어, 행마다 같은 「승인」이 어느 문서의 것인지 보조기기로 알 수 있게 한다. */
  title?: string | null
  /** 내 차례 종류 — APPROVAL 은 승인·반려, AGREEMENT 는 동의·반대. */
  kind: TurnKind
  /** 목록 행이 아는 문서 version — 없으면 누를 때 최신 문서를 읽어 쓴다(알림 행). */
  version?: number
  /** 좁은 자리(위젯 행)용 작은 단추. */
  compact?: boolean
  /** 처리에 성공했을 때. */
  onDone?: () => void
  /** 다른 곳에서 이미 처리돼 이 단추가 곧 사라질 때. */
  onStale?: () => void
  /** 반려 의견 칸을 열고(true) 취소로 닫을(false) 때 — 부모가 쓰는 동안 이 행을 지우지 않게. 성공은 onDone 만 부른다. */
  onOpenChange?: (open: boolean) => void
}

/** 종류별 (긍정, 부정) 동작 쌍. */
const PAIR: Record<TurnKind, { yes: ApprovalAction; no: ApprovalAction }> = {
  APPROVAL: { yes: 'APPROVE', no: 'REJECT' },
  AGREEMENT: { yes: 'AGREE', no: 'DISAGREE' },
}

const ALREADY_HANDLED = '이미 처리된 문서입니다'

/** 승인은 확인 없이 바로 나가므로 손가락으로 누를 때는 문서 화면의 처리 단추와 같은 높이로 키운다. */
const TOUCH = 'pointer-coarse:h-11'

/** 행 클릭(문서 열기)으로 번지지 않게 막는다. */
const stop = (e: MouseEvent) => e.stopPropagation()

export function ApprovalQuickActions({ documentId, title, kind, version, compact, onDone, onStale, onOpenChange }: Props) {
  const act = useApprovalAction()
  // 단추(차례)가 낡았을 수 있을 때 결재 목록·상세와 알림(행 단추의 근거)을 다시 읽는다.
  const refresh = useRefreshApproval()
  const [opening, setOpening] = useState(false)
  // 의견 칸을 취소로 닫았는가 — 단추 묶음이 통째로 바뀌어 초점이 사라지므로 반려 단추로 돌려준다.
  const [canceled, setCanceled] = useState(false)
  const [comment, setComment] = useState('')
  // 같은 틱의 두 번째 누름은 state 가 아직 안 바뀌어 막지 못한다 — ref 로 먼저 잠근다.
  const locked = useRef(false)
  const [busy, setBusy] = useState(false)
  // 누른 단추는 요청 중 비활성이 되며 초점을 잃는다 — 실패해 단추가 남으면 그 단추로 돌려준다.
  const pressed = useRef<HTMLButtonElement | null>(null)
  useRestoreFocusOnExit(busy, pressed)
  const { yes, no } = PAIR[kind]
  const size = compact ? 'xs' : 'sm'
  const named = (label: string) => (title ? `${label}: ${title}` : undefined)

  /** 최신 문서에서 아직 이 동작을 할 수 있는가 — 읽지 못하면 모르는 것이라 그대로 둔다(참). */
  const stillMyTurn = (action: ApprovalAction) =>
    approvalApi.get(documentId).then(
      (r) => r.data.myActions.includes(action),
      () => true,
    )

  /** 승인 계열은 의견 없이, 반려 계열은 펼친 칸의 의견과 함께 보낸다. */
  const run = async (action: ApprovalAction, text?: string) => {
    if (locked.current) return
    locked.current = true
    setBusy(true)
    try {
      let target = version
      if (target == null) {
        // 알림 행은 version 을 모른다 — 최신을 읽어 그사이 다른 곳에서 처리됐으면 보내지 않는다.
        const doc = (await approvalApi.get(documentId)).data
        if (!doc.myActions.includes(action)) {
          toast.error(ALREADY_HANDLED)
          void refresh()
          onStale?.()
          return
        }
        target = doc.version
      }
      await act.mutateAsync({ doc: { id: documentId, version: target }, action, comment: text })
      toast.success(`${actionLabel(action)}했습니다`)
      setOpening(false)
      setComment('')
      onDone?.()
    } catch (e) {
      // 403 은 다른 곳에서 처리돼 더는 내 차례가 아닌 것이다 — 서버가 version 보다 차례를 먼저 본다.
      // 문서가 아예 끝났으면 409 로 오므로, 409 는 최신 문서를 읽어 내 차례가 끝난 것인지 내용만 바뀐 것인지 가른다.
      if (apiErrorStatus(e) === 403 || (isConflictError(e) && !(await stillMyTurn(action)))) {
        toast.error(ALREADY_HANDLED)
        onStale?.()
      } else toast.error(isConflictError(e) ? '문서가 방금 바뀌었습니다 — 새로 불러옵니다' : extractApiError(e, `${actionLabel(action)}하지 못했습니다`))
      void refresh()
    } finally {
      locked.current = false
      setBusy(false)
    }
  }

  if (opening) {
    return (
      <div className="space-y-2" onClick={stop} onKeyDown={(e) => e.stopPropagation()}>
        <Textarea autoFocus aria-label={named('의견') ?? '의견'} rows={2} value={comment} disabled={busy} onChange={(e) => setComment(e.target.value)} />
        <div className="flex items-center gap-2">
          <Button type="button" size={size} className={TOUCH} variant="destructive" disabled={busy || comment.trim() === ''} aria-label={named(`${actionLabel(no)} 보내기`)} onClick={(e) => { pressed.current = e.currentTarget; void run(no, comment) }}>
            {actionLabel(no)} 보내기
          </Button>
          <Button type="button" size={size} className={TOUCH} variant="outline" disabled={busy} aria-label={named('취소')} onClick={() => { setCanceled(true); setOpening(false); onOpenChange?.(false) }}>
            취소
          </Button>
        </div>
      </div>
    )
  }

  return (
    <div className="flex items-center gap-2" onClick={stop}>
      <Button type="button" size={size} className={TOUCH} disabled={busy} aria-label={named(actionLabel(yes))} onClick={(e) => { pressed.current = e.currentTarget; void run(yes) }}>
        {actionLabel(yes)}
      </Button>
      <Button type="button" size={size} className={TOUCH} variant="outline" disabled={busy} autoFocus={canceled} aria-label={named(actionLabel(no))} onClick={() => { setCanceled(false); setOpening(true); onOpenChange?.(true) }}>
        {actionLabel(no)}
      </Button>
    </div>
  )
}
