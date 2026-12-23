// 결재 처리(WP-3194) — 서버 myActions 로만 단추를 보이고, 의견 입력·확인 대화 상자·요청·이동을 한곳에서 맡는다.
// 단추(머리말 오른쪽 위/모바일 아래 고정)와 의견 칸(본문 아래)이 떨어져 있어 상태를 훅 하나가 쥐고 조각을 내준다.
import { useQueryClient } from '@tanstack/react-query'
import { type ReactNode, useRef, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { toast } from 'sonner'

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
import { Textarea } from '@/components/ui/textarea'
import { approvalKeys } from '@/hooks/queries/approvalKeys'
import { useApprovalAction } from '@/hooks/queries/useApproval'
import { extractApiError } from '@/lib/api-error'
import { boxPath, documentEditPath, documentPath } from '@/lib/approval/boxes'
import { actionLabel, COMMENT_REQUIRED } from '@/lib/approval/display'
import { cn } from '@/lib/utils'
import type { ApprovalAction, ApprovalDocument } from '@/types/approval'

/** 단추 순서 — 보조 단추들 다음 주 단추(오른쪽 끝). */
const ORDER: ApprovalAction[] = ['REDRAFT', 'WITHDRAW', 'DELETE', 'EDIT', 'REJECT', 'DISAGREE', 'HOLD', 'APPROVE', 'AGREE', 'SUBMIT']
const PRIMARY: ApprovalAction[] = ['APPROVE', 'AGREE', 'SUBMIT']
/** 의견을 받지 않는 동작 — 이것만 있으면 의견 칸을 두지 않는다. */
const NO_COMMENT: ApprovalAction[] = ['SUBMIT', 'DELETE', 'EDIT', 'REDRAFT']
/** 한 번 더 묻는 동작 — 문구는 동작마다 따로 둔다. */
const CONFIRM: Partial<Record<ApprovalAction, { title: string; verb: string; description: string }>> = {
  // 회수는 다시 기안할 수 있어 「되돌릴 수 없다」고 하지 않는다 — 삭제만 되돌릴 수 없다.
  WITHDRAW: { title: '문서를 회수할까요?', verb: '회수', description: '결재가 멈추고 기안함 「회수」로 옮겨집니다. 다시 기안할 수 있습니다.' },
  DELETE: { title: '임시 저장 문서를 삭제할까요?', verb: '삭제', description: '삭제한 문서는 되돌릴 수 없습니다.' },
}

/** 단추 줄·의견 칸·확인 상자 — 페이지가 자리를 정해 놓는다. 처리할 것이 없으면 모두 null. */
export interface ApprovalActionParts {
  buttons: ReactNode
  commentField: ReactNode
  dialog: ReactNode
}

export function useApprovalActionParts(doc: ApprovalDocument): ApprovalActionParts {
  const navigate = useNavigate()
  const queryClient = useQueryClient()
  const act = useApprovalAction()
  const [comment, setComment] = useState('')
  const [missing, setMissing] = useState(false)
  // 확인할 동작과 창 열림을 따로 둔다 — 닫히는 애니메이션 동안 제목·설명·단추 글이 비지 않게 마지막 동작을 남긴다.
  const [confirming, setConfirming] = useState<ApprovalAction | null>(null)
  const [confirmOpen, setConfirmOpen] = useState(false)
  // 처리 중에는 단추·의견 칸을 막는다 — 뮤테이션 진행 상태에서 바로 읽는다.
  const busy = act.isPending
  // 같은 틱의 두 번째 누름은 state 가 아직 안 바뀌어 막지 못한다 — ref 로 먼저 잠근다.
  const locked = useRef(false)
  const commentRef = useRef<HTMLTextAreaElement>(null)

  const actions = ORDER.filter((a) => doc.myActions.includes(a))
  if (actions.length === 0) return { buttons: null, commentField: null, dialog: null }

  const run = async (action: ApprovalAction) => {
    if (locked.current) return
    if (COMMENT_REQUIRED.includes(action) && comment.trim() === '') {
      setMissing(true)
      commentRef.current?.focus()
      return
    }
    locked.current = true
    try {
      const next = await act.mutateAsync({ doc, action, comment })
      if (action === 'REDRAFT' && next) {
        toast.success('재기안했습니다 — 임시 저장함에 있습니다')
        navigate(documentPath(next.id, 'my-drafts'))
      } else if (action === 'DELETE') {
        toast.success('삭제했습니다')
        navigate(boxPath('my-drafts'))
      } else if (action === 'SUBMIT' && next) {
        // 상신하면 임시 저장이 아니라 진행 중 문서다 — 경로·사이드바 맥락을 진행 중 함으로 바꾼다(replace 로 뒤로 가기 이력은 더하지 않는다).
        toast.success('상신했습니다')
        navigate(documentPath(next.id, 'my-in-progress'), { replace: true })
      } else {
        toast.success(`${actionLabel(action)}했습니다`)
        setComment('')
        setMissing(false)
      }
    } catch (e) {
      toast.error(extractApiError(e, `${actionLabel(action)}하지 못했습니다`))
      // 다른 사람이 먼저 처리했거나(409) 그사이 문서 상태가 바뀌어 거절됐다(400·403·404) — 어느 쪽이든
      // 화면의 단추(myActions)가 낡았을 수 있으니 최신 문서·목록을 다시 읽는다.
      void queryClient.invalidateQueries({ queryKey: approvalKeys.all })
    } finally {
      locked.current = false
    }
  }

  // 확인이 필요한 동작은 대화 상자를 먼저 연다. 수정은 요청이 아니라 고치기 화면으로 간다(WP-3193).
  const press = (action: ApprovalAction) => {
    if (action === 'EDIT') return void navigate(documentEditPath(doc.id))
    if (!CONFIRM[action]) return void run(action)
    setConfirming(action)
    setConfirmOpen(true)
  }

  const buttons = (
    <div className="flex flex-wrap items-center justify-end gap-2">
      {actions.map((a) => (
        <Button
          key={a}
          type="button"
          size="sm"
          variant={PRIMARY.includes(a) ? 'default' : 'outline'}
          className="pointer-coarse:h-11"
          disabled={busy}
          onClick={() => press(a)}
        >
          {actionLabel(a)}
        </Button>
      ))}
    </div>
  )

  const commentField = actions.some((a) => !NO_COMMENT.includes(a)) ? (
    <div className="space-y-1">
      <Textarea
        ref={commentRef}
        aria-label="결재 의견"
        placeholder="결재 의견(선택)"
        rows={3}
        value={comment}
        disabled={busy}
        aria-invalid={missing || undefined}
        className={cn(missing && 'border-destructive')}
        onChange={(e) => {
          setComment(e.target.value)
          setMissing(false)
        }}
      />
      {missing && (
        <p role="alert" className="text-sm text-destructive">
          의견을 입력해 주세요
        </p>
      )}
    </div>
  ) : null

  const confirm = confirming ? CONFIRM[confirming] : undefined
  const dialog = (
    <AlertDialog open={confirmOpen} onOpenChange={setConfirmOpen}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>{confirm?.title}</AlertDialogTitle>
          <AlertDialogDescription>{confirm?.description}</AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel>취소</AlertDialogCancel>
          <AlertDialogAction
            onClick={() => {
              const a = confirming
              setConfirmOpen(false)
              if (a) void run(a)
            }}
          >
            {confirm?.verb}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  )
  return { buttons, commentField, dialog }
}
