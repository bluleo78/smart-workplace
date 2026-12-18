// 「작업 단계」 절 보임·조치 창 유지 판정 훅 — 레일·시트 공용 AI 그룹(IssueAiGroup)이 쓴다(WP-2829).
import { useEffect, useState } from 'react'

import { type RecoverDialogHold, useRecoverDialogHold } from '@/lib/useRecoverDialogHold'
import { useIssueWorkflowCardVisible } from '@/lib/workflow'

/** 「워크플로우 시작」 창 열림 상태(WP-2912 리뷰 후속) — 그룹이 쥐어, 창이 열린 동안 시작 조건(canStart)이 바뀌어도 그룹·카드·창이 내려가지 않게 한다. */
export interface StartDialogState {
  open: boolean
  setOpen: (open: boolean) => void
}

/**
 * 「작업 단계」 절을 보일지(hidden)와 조치 창 유지 상태(hold) — 레일·시트 공용 AI 그룹(IssueAiGroup)의 작업 단계 절이 쓴다.
 * 왜: 두 곳이 같은 보임 규칙을 따라야 시트에서 창·오류가 사라지거나 옛 revision 창이 저절로 뜨는 일이 없다.
 */
export function useWorkflowGroupShown(
  issueId: number | undefined,
  projectId: number | undefined,
  /** 고칠 수 있는 열린 이슈인가 — 실행이 없을 때 단추를 그릴 수 있는지의 앞 조건. */
  canStart: boolean,
): { hidden: boolean; hold: RecoverDialogHold; startDialog: StartDialogState } {
  const visible = useIssueWorkflowCardVisible(issueId, projectId, canStart)
  // 조치 창 유지 상태를 그룹에서 쥔다(WP-2439 리뷰 후속) — 실행이 없어지고 켜진 워크플로우도 없어 작업 단계 절이 숨을 조건이 돼도,
  // 보낸 창(실패 오류가 남은 창)이 있으면 그룹·카드를 내리지 않아 창과 오류가 사라지지 않게.
  const hold = useRecoverDialogHold()
  // 시작 창도 같은 이유로 그룹에서 쥔다 — 열린 동안 편집 권한·수동 시작 정의가 바뀌어 작업 단계 절이 숨을 조건이 돼도 창과 오류를 남긴다.
  // 연 이슈 id 로 쥔다 — 레일·시트는 key 로 다시 마운트하지 않아, 이슈가 바뀌어도 옛 이슈에서 연 창이 새 이슈로 넘어가지 않게 파생한다.
  const [openFor, setOpenFor] = useState<number | null>(null)
  const startOpen = openFor != null && openFor === issueId
  const setStartOpen = (open: boolean) => setOpenFor(open ? (issueId ?? null) : null)
  const hidden = !visible && !hold.retained && !startOpen
  const { openRevision, close } = hold
  // WP-2442: 보내지 않은 창이 열린 채 그룹이 숨으면 카드가 내려가 카드의 닫기 효과가 돌지 않는다.
  // 그대로 두면 openRevision 이 남아, 그룹이 멈춘 실행으로 다시 보일 때 창이 옛 revision 으로 저절로 뜬다 — 숨을 때 여기서 닫는다.
  useEffect(() => {
    if (hidden && openRevision !== null) close()
  }, [hidden, openRevision, close])
  return { hidden, hold, startDialog: { open: startOpen, setOpen: setStartOpen } }
}
