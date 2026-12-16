// 워크플로우 시작 창(WP-2912) — 이슈 카드의 「워크플로우 시작」 단추가 연다. 워크플로우·시작 단계·담당을 골라 새 실행을 만든다.
// 기본 단계·담당과 단계별 후보는 서버 start-options 계산을 그대로 따르고, 여기는 사용자가 바꾼 값만 겹쳐 보관한다(파생 값은 렌더에서 계산).
import { useState } from 'react'

import { Select, SelectContent, SelectGroup, SelectItem, SelectLabel, SelectTrigger, SelectValue } from '@/components/overlay/select'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Label } from '@/components/ui/label'
import { useProjectMembers } from '@/hooks/queries/useProjectMembers'
import { extractApiErrorCode } from '@/lib/api-error'
import { agentGroupLookup, ASSIGNEE_SECTION_HEADING_CLASS, assigneeSectionTestId, splitAssigneeSections } from '@/lib/assigneeSections'
import {
  manualStartWorkflows,
  resolveStartSelection,
  resolveStartWorkflowId,
  startDefaultsEqual,
  useStartIssueWorkflow,
  useStartOptions,
  workflowErrorMessage,
} from '@/lib/workflow'
import { useProjectWorkflows } from '@/lib/workflows'

interface Props {
  onOpenChange: (open: boolean) => void
  issueId: number
  projectKey: string
  projectId: number
}

export function StartWorkflowDialog({ onOpenChange, issueId, projectKey, projectId }: Props) {
  const list = useProjectWorkflows(projectId)
  // 수동 시작 트리거가 있는 정의만 — 담당 지정·생성 트리거만 있는 정의는 이 창으로 시작하지 않는다.
  const workflows = manualStartWorkflows(list.data)
  // 사용자가 직접 바꾼 값만 담는다. 창은 열린 동안만 마운트되므로 닫으면 언마운트로 모두 초기화된다.
  // undefined 면 서버 기본값, 담당의 null 은 「고르지 않음」.
  const [pickedWorkflow, setPickedWorkflow] = useState<number | null>(null)
  const [pickedNode, setPickedNode] = useState<string | null>(null)
  const [pickedAssignee, setPickedAssignee] = useState<number | undefined>(undefined)
  const [startError, setStartError] = useState<string | null>(null)
  // 이미 진행 중(409)이면 카드가 낡은 것 — 훅이 실행 조회를 새로 읽고, 창은 닫는다.
  const start = useStartIssueWorkflow(issueId, projectKey, { onAlreadyActive: () => onOpenChange(false) })

  const workflowId = resolveStartWorkflowId(workflows, pickedWorkflow)
  const options = useStartOptions(issueId, workflowId)
  // 단계·담당 계산(낡은 선택 버림·기본값 폴백·기본 담당 여럿)은 순수 함수에서.
  const { nodes, nodeKey, node, candidates, assigneeIds, assigneeId, assigneePicked, extraAssignees, ruleDefault } = resolveStartSelection(
    options.data,
    pickedNode,
    pickedAssignee,
  )

  // 담당 후보를 사람 → AI · 그룹 → AI · 그룹 없음 구역으로 나눈다(WP-2918). start-options 후보(WorkflowUser)에는 에이전트 그룹이 없어
  // 프로젝트 구성원(같은 쿼리 키라 담당자 선택 등이 받아 둔 캐시를 쓴다)에서 그룹만 덧붙인다 — 못 읽으면 그룹 없는 AI 로 보일 뿐 후보·전송은 그대로다.
  const members = useProjectMembers(projectKey)
  const groupOf = agentGroupLookup(members.data)
  const candidateSections = splitAssigneeSections(
    candidates.map((u) => ({ ...u, userId: u.id, agentGroup: groupOf(u.id) })),
  )

  function changeWorkflow(id: string) {
    setPickedWorkflow(Number(id))
    setPickedNode(null)
    setPickedAssignee(undefined)
  }

  function changeNode(key: string) {
    setPickedNode(key)
    setPickedAssignee(undefined)
  }

  async function submit() {
    if (workflowId == null || nodeKey == null) return
    setStartError(null)
    if (ruleDefault) {
      // 인자 없이 보내면 서버가 지금의 이슈 담당·유형·라벨로 시작 규칙을 다시 계산한다 — 창을 연 사이 바뀌었으면 본 것과 다른 단계·담당으로
      // 시작하므로, 바로 앞에서 선택지를 다시 읽어 기본값이 그대로일 때만 보낸다. 바뀌었으면 시작하지 않고 새 기본값을 보인다(WP-2912 리뷰 후속).
      const fresh = await options.refetch()
      const same = startDefaultsEqual(options.data, fresh.data)
      if (!same) {
        setStartError('창을 연 사이 시작 기본값이 바뀌었어요. 확인한 뒤 다시 시작해 주세요.')
        return
      }
    }
    try {
      // 기본값 그대로이고 규칙 시작이 같은 결과면 단계·담당을 빼고 보낸다 — 「직접 고른 시작」 경로(담당 가용성 검사 등)를 타지 않게(WP-2912 리뷰 후속).
      await start.mutateAsync(
        ruleDefault ? { workflowId } : { workflowId, startNode: nodeKey, ...(assigneeIds.length > 0 ? { assigneeIds } : {}) },
      )
      onOpenChange(false)
    } catch (e) {
      // 409(이미 진행 중)는 훅의 onAlreadyActive 가 창을 닫는다 — 여기서는 문구를 내지 않는다.
      if (extractApiErrorCode(e) !== 'WORKFLOW_ALREADY_ACTIVE') setStartError(workflowErrorMessage(e, '워크플로우를 시작하지 못했어요.'))
    }
  }

  // 후보가 없는 단계는 담당을 정할 수 없어 시작을 막는다(서버가 담당 필수로 거절한다). 빈 기본 담당(대기열)과는 다르다.
  const canStart = options.isSuccess && !options.isFetching && node != null && candidates.length > 0 && !start.isPending

  return (
    // 시작 요청 중에는 Esc·바깥 클릭·X 로 닫지 못하게 한다 — 요청 결과를 놓치지 않도록.
    <Dialog open onOpenChange={(next) => { if (!next && start.isPending) return; onOpenChange(next) }}>
      <DialogContent aria-describedby={undefined}>
        <DialogHeader>
          <DialogTitle>워크플로우 시작</DialogTitle>
        </DialogHeader>
        <div className="space-y-3 text-sm">
          {list.isError && <p role="alert" className="text-destructive">워크플로우 목록을 불러오지 못했습니다.</p>}
          <div className="space-y-1">
            <Label>워크플로우</Label>
            <Select value={workflowId != null ? String(workflowId) : ''} onValueChange={changeWorkflow}>
              <SelectTrigger data-testid="start-workflow-select" className="w-full">
                <SelectValue placeholder="워크플로우 선택" />
              </SelectTrigger>
              <SelectContent>
                {workflows.map((w) => (
                  <SelectItem key={w.id} value={String(w.id)}>{w.name}</SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          <div className="space-y-1">
            <Label>시작 단계</Label>
            <Select value={nodeKey ?? ''} onValueChange={changeNode} disabled={nodes.length === 0}>
              <SelectTrigger data-testid="start-node-select" className="w-full">
                <SelectValue placeholder="시작 단계 선택" />
              </SelectTrigger>
              <SelectContent>
                {nodes.map((n) => (
                  <SelectItem key={n.key} value={n.key}>{n.name ?? n.key}</SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          <div className="space-y-1">
            <Label>담당</Label>
            <Select
              value={assigneeId != null ? String(assigneeId) : ''}
              onValueChange={(v) => setPickedAssignee(Number(v))}
              disabled={candidates.length === 0}
            >
              <SelectTrigger data-testid="start-assignee-select" className="w-full">
                {/* 후보가 없으면 「담당 없음」, 후보는 있는데 기본이 대기열(빈 값)이면 비워 두고 그대로 시작할 수 있다. */}
                <SelectValue placeholder={node != null && candidates.length === 0 ? '담당 없음' : ''} />
              </SelectTrigger>
              <SelectContent>
                {candidateSections.map((section) => (
                  <SelectGroup key={section.key}>
                    <SelectLabel
                      data-testid={assigneeSectionTestId(section.key)}
                      className={ASSIGNEE_SECTION_HEADING_CLASS}
                    >
                      {section.heading}
                    </SelectLabel>
                    {section.members.map((u) => (
                      <SelectItem key={u.id} value={String(u.id)}>{u.name}</SelectItem>
                    ))}
                  </SelectGroup>
                ))}
              </SelectContent>
            </Select>
            {extraAssignees > 0 && !assigneePicked && <p className="text-xs text-muted-foreground">외 {extraAssignees}명</p>}
          </div>
          {options.isPending && workflowId != null && <p className="text-xs text-muted-foreground">시작 단계를 불러오는 중…</p>}
          {options.isError && (
            <p role="alert" className="text-destructive">{workflowErrorMessage(options.error, '시작 단계를 불러오지 못했습니다.')}</p>
          )}
          {startError && <p role="alert" className="text-destructive">{startError}</p>}
        </div>
        <DialogFooter>
          <Button type="button" variant="outline" disabled={start.isPending} onClick={() => onOpenChange(false)}>취소</Button>
          <Button type="button" data-testid="start-workflow-submit" disabled={!canStart} onClick={submit}>시작</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
