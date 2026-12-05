// 진행 중 워크플로우 실행의 「실행 취소」 확인 창(WP-2408) — 실행 상세와 이슈 카드가 함께 쓴다.
// 왜: 멈추지 않은(RUNNING·WAITING) 실행을 관리자가 중도에 끝낼 수 있다. 이슈 상태는 그대로 두고 실행만 끝내며
// 지금 단계 담당 AI 의 작업도 취소되므로, 되돌릴 수 없는 동작이라 한 번 더 확인한다. 창을 열 때의 revision 을 호출자가 고정해 넘긴다.
import { useState } from 'react'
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
import { Textarea } from '@/components/ui/textarea'
import { extractApiErrorCode, handleApiError } from '@/lib/api-error'
import { useRecoverIssueWorkflow, workflowErrorMessage } from '@/lib/workflow'

interface Props {
  open: boolean
  onOpenChange: (open: boolean) => void
  issueId: number
  projectKey: string
  /** 창을 열 때의 run.revision — 열린 동안 쿼리가 새로 고쳐져도 이 값으로 보낸다. */
  revision: number
  /** 취소 성공 또는 낡은 화면(STALE) — 호출자가 상세·목록을 새로 읽는다. */
  onDone?: () => void
}

/** 확인 창 — 닫히면 입력한 사유가 함께 사라지도록 본문은 열림 여부로 마운트하고, 요청 훅은 바깥에 둔다. */
export function CancelRunDialog({ open, onOpenChange, issueId, projectKey, ...rest }: Props) {
  // WP-2408: 훅을 바깥에 두어 본문이 사라져도 요청 상태를 읽는다 — 진행 중이면 바깥 클릭·Escape·닫기로 닫지 않는다(알림·오류·onDone 이 건너뛰어지지 않게).
  const recover = useRecoverIssueWorkflow(issueId, projectKey, 'cancel')
  return (
    <AlertDialog open={open} onOpenChange={(o) => { if (!o && recover.isPending) return; onOpenChange(o) }}>
      <AlertDialogContent>
        <CancelRunBody {...rest} recover={recover} onClose={() => onOpenChange(false)} />
      </AlertDialogContent>
    </AlertDialog>
  )
}

function CancelRunBody({ revision, onDone, onClose, recover }: Pick<Props, 'revision' | 'onDone'> & { onClose: () => void; recover: ReturnType<typeof useRecoverIssueWorkflow> }) {
  const [comment, setComment] = useState('')

  async function submit() {
    const text = comment.trim()
    // WP-2408: 콜백 대신 mutateAsync 를 기다린다 — 성공하면 훅의 새로 읽기가 실행을 CANCELED 로 바꿔 부모가 이 창을 내릴 수 있는데,
    // mutate 의 콜백은 내려간 컴포넌트에서 건너뛰지만 기다린 결과는 그대로 이어져 알림·onDone(목록 무효화)이 늘 돈다.
    try {
      await recover.mutateAsync({ action: 'CANCEL', expectedRevision: revision, comment: text === '' ? undefined : text })
    } catch (e) {
      if (extractApiErrorCode(e) === 'WORKFLOW_STALE') {
        // 낡은 화면 — 고정한 revision 은 계속 STALE 이라 안내 후 새로 읽고 닫는다(다시 열면 새 revision 으로 고정).
        toast.error(workflowErrorMessage(e, '실행을 취소하지 못했습니다'))
        onDone?.()
        onClose()
        return
      }
      // 그 밖의 실패(403 관리자 아님 등)는 창을 열어 둔 채 이유를 알린다.
      handleApiError(e, '실행을 취소하지 못했습니다')
      return
    }
    toast.success('실행을 취소했습니다')
    onDone?.()
    onClose()
  }

  return (
    <>
      <AlertDialogHeader>
        <AlertDialogTitle>실행을 취소할까요?</AlertDialogTitle>
        <AlertDialogDescription>
          이슈 상태는 그대로 두고 이 워크플로우 실행만 끝냅니다. 지금 단계 담당 AI 의 작업도 취소됩니다.
        </AlertDialogDescription>
      </AlertDialogHeader>
      <Textarea aria-label="취소 사유(선택)" placeholder="취소 사유(선택)" rows={3} value={comment} onChange={(e) => setComment(e.target.value)} />
      <AlertDialogFooter>
        <AlertDialogCancel disabled={recover.isPending}>닫기</AlertDialogCancel>
        <AlertDialogAction
          variant="destructive"
          disabled={recover.isPending}
          // 기본 동작(클릭 즉시 닫힘)을 막는다 — 실패하면 창을 열어 둬 사유를 지키고, 성공 때만 직접 닫는다.
          onClick={(e) => { e.preventDefault(); void submit() }}
        >
          실행 취소
        </AlertDialogAction>
      </AlertDialogFooter>
    </>
  )
}
