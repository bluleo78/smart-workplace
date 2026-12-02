// 진행 중 노드의 「담당 바꾸기」 창(WP-2242) — 실행 상세와 이슈 카드가 함께 쓴다. RecoverDialog 와 같은 모양.
// 왜: 노드 담당이 자리를 비우거나 막혔을 때 관리자가 같은 역할의 다른 구성원으로 사람 손으로 바꾼다. 후보는 그 노드가 맡은 역할의 구성원뿐.
import { Bot, User } from 'lucide-react'
import { useState } from 'react'
import { Link } from 'react-router-dom'
import { toast } from 'sonner'

import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Textarea } from '@/components/ui/textarea'
import { useProjectMembers } from '@/hooks/queries/useProjectMembers'
import { extractApiErrorCode } from '@/lib/api-error'
import { cn, sameUsername } from '@/lib/utils'
import { useReassignIssueWorkflow, workflowErrorMessage,type WorkflowUser } from '@/lib/workflow'
import type { WorkflowModel } from '@/lib/workflows'

interface Props {
  open: boolean
  onOpenChange: (open: boolean) => void
  issueId: number
  projectKey: string
  /** 창을 열 때의 run.revision — 호출자가 고정해 넘긴다(창이 열린 동안 쿼리가 새로 고쳐져도 이 값으로 보낸다). */
  revision: number
  /** 담당을 바꿀 노드의 키·이름·맡은 역할 키 */
  node: { key: string; name?: string | null; roleKey?: string | null }
  /** 실행이 고정한 버전의 모델 — 역할 구성원(memberUsernames)을 여기서 읽는다. 못 읽었으면 undefined(후보가 없어 안내만 보인다). */
  model: WorkflowModel | undefined
  /** 지금 담당(그 노드 방문의 담당) */
  currentAssignees: WorkflowUser[]
  /** 바꾸기 성공 또는 낡은 화면(STALE) — 호출자가 상세·목록을 새로 읽는다. */
  onDone: () => void
}

/** 담당 바꾸기 창 — 닫히면 안의 입력(고른 사람·남길 말)이 함께 사라지도록 본문을 따로 둔다. */
export function ReassignDialog({ open, onOpenChange, ...rest }: Props) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <ReassignContent {...rest} onClose={() => onOpenChange(false)} />
    </Dialog>
  )
}

function ReassignContent({ node, model, ...rest }: Omit<Props, 'open' | 'onOpenChange'> & { onClose: () => void }) {
  const role = model?.roles.find((r) => r.key === node.roleKey)
  const roleName = role?.name ?? node.roleKey ?? '담당'
  return (
    <DialogContent>
      <DialogHeader>
        <DialogTitle>담당 바꾸기</DialogTitle>
        <DialogDescription>{`${node.name ?? node.key} · ${roleName} 역할`}</DialogDescription>
      </DialogHeader>
      <ReassignBody node={node} memberUsernames={role?.memberUsernames ?? []} {...rest} />
    </DialogContent>
  )
}

function ReassignBody({
  issueId, projectKey, revision, node, memberUsernames, currentAssignees, onDone, onClose,
}: Omit<Props, 'open' | 'onOpenChange' | 'model'> & { memberUsernames: string[]; onClose: () => void }) {
  const reassign = useReassignIssueWorkflow(issueId, projectKey)
  const members = useProjectMembers(projectKey)
  // 후보 — 역할 구성원 중 프로젝트 구성원으로 풀리는 사람(id·이름·종류가 거기 있다). 대소문자 구분 없이 맞춘다(서버와 같게).
  const candidates = (members.data ?? []).filter((m) => memberUsernames.some((u) => sameUsername(u, m.username)))
  const currentIds = currentAssignees.map((u) => u.id)
  // 처음 체크 — 지금 담당(후보 안에 있는 사람).
  // 고른 사람 — 건드리기 전(null)에는 지금 담당 중 후보 안에 있는 사람만(역할에서 빠진 사람이 말없이 같이 전송되지 않게). 후보는 늦게 도착해도 따라간다.
  const [touched, setTouched] = useState<number[] | null>(null)
  const picked = touched ?? currentIds.filter((id) => candidates.some((m) => m.userId === id))
  const [comment, setComment] = useState('')
  const [error, setError] = useState<string | null>(null)

  // 후보가 지금 담당뿐(또는 없음)이면 바꿀 수 없다 — 안내와 워크플로우 열기 링크.
  const noOther = members.isSuccess && !candidates.some((m) => !currentIds.includes(m.userId))
  const sameAsNow = picked.length === currentIds.length && picked.every((id) => currentIds.includes(id))
  const canSubmit = picked.length > 0 && !sameAsNow && !reassign.isPending

  const toggle = (id: number, on: boolean) => setTouched((on ? [...picked, id] : picked.filter((x) => x !== id)))

  async function submit() {
    setError(null)
    try {
      await reassign.mutateAsync({
        nodeKey: node.key,
        expectedRevision: revision,
        assigneeIds: picked,
        ...(comment.trim() !== '' ? { comment: comment.trim() } : {}),
      })
      toast.success('담당을 바꿨어요.')
      onDone()
      onClose()
    } catch (e) {
      const message = workflowErrorMessage(e, '담당을 바꾸지 못했습니다.')
      if (extractApiErrorCode(e) === 'WORKFLOW_STALE') {
        // 낡은 화면(STALE) — 창을 연 순간의 revision 이 고정돼 열어 둬도 계속 STALE 이다. 토스트로 알리고 새로 읽게 한 뒤 닫는다.
        toast.error(message)
        onDone()
        onClose()
        return
      }
      // 그 밖의 실패는 창을 연 채 안에 이유를 보인다(남길 말을 지키고 다시 누를 수 있게).
      setError(message)
    }
  }

  return (
    <>
      <div className="space-y-3 text-sm">
        {noOther ? (
          <div className="space-y-1">
            <p className="text-muted-foreground">바꿀 수 있는 다른 구성원이 없어요. 워크플로우 담당 지정에서 역할에 사람을 더해 주세요.</p>
            <Link className="text-primary hover:underline" to={`/projects/${projectKey}/workflow`}>워크플로우 열기</Link>
          </div>
        ) : (
          <ul aria-label="역할 구성원" className="space-y-1">
            {candidates.map((m) => {
              const isCurrent = currentIds.includes(m.userId)
              return (
                <li key={m.userId}>
                  <label className="flex cursor-pointer items-center gap-2">
                    <Checkbox checked={picked.includes(m.userId)} aria-label={m.name} onCheckedChange={(c) => toggle(m.userId, c === true)} />
                    {m.kind === 'AGENT' ? <Bot className="size-4 text-ai-accent" aria-hidden="true" /> : <User className="size-4 text-muted-foreground" aria-hidden="true" />}
                    <span className="min-w-0 truncate">{m.name}</span>
                    {isCurrent && <span className={cn('ml-auto shrink-0 text-xs text-muted-foreground')}>지금 담당</span>}
                  </label>
                </li>
              )
            })}
          </ul>
        )}
        <Textarea aria-label="남길 말" placeholder="남길 말(선택)" rows={3} value={comment} onChange={(e) => setComment(e.target.value)} />
        {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
      </div>
      <DialogFooter>
        <Button type="button" variant="outline" onClick={onClose}>취소</Button>
        <Button type="button" disabled={!canSubmit} onClick={() => void submit()}>바꾸기</Button>
      </DialogFooter>
    </>
  )
}
