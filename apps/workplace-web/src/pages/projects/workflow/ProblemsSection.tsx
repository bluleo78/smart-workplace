import { ChevronRight, CircleAlert, TriangleAlert } from 'lucide-react'
import { useEffect, useRef } from 'react'
import { toast } from 'sonner'

import { Button } from '@/components/ui/button'
import { useProjectMembers } from '@/hooks/queries/useProjectMembers'
import { sameUsername } from '@/lib/utils'
import { useIsAssignmentSaving, useUpdateAssignment, useWorkflowAssignments, type WorkflowProblem } from '@/lib/workflows'

import { activeIds, canAssign, entryOf, mergeIds, notMemberNotice, resolveMembers, savedAssignableKeys, viewedIds } from './assignmentModel'
import { type GraphProblems, nodeLabel, sameKeys } from './drawerModel'
import { DrawerSection } from './DrawerShell'
import { readRoles, removeRoleMembers, type RoleEntry, type WorkflowGraph } from './graphYaml'
import { WorkflowValidationFailure } from './WorkflowProblemsPanel'

/** 두 members 목록이 같은 사람들인가 — 순서·중복은 보지 않고 username 은 대소문자를 가리지 않는다(sameUsername 과 같은 기준). 한쪽이 없으면 다르다. */
function sameMembers(a: string[] | undefined, b: string[]): boolean {
  const lower = (xs: string[]) => new Set(xs.map((x) => x.toLowerCase()))
  return a !== undefined && sameKeys(lower(a), lower(b))
}

/**
 * 「지정으로 옮기기」 단추(WP-2261) — MEMBERS_DEPRECATED 줄이 있을 때만 그려져 구성원·지정표 조회와 저장 훅도 그때만 돈다.
 * 모든 역할의 members(username)를 지정표로 옮긴다 — 역할마다 「지정표 활성 구성원 ∪ 옮길 구성원」 을 순서대로 저장.
 * 하나라도 실패하면(오류는 훅이 보인다) YAML 을 건드리지 않고, 그 앞에서 옮긴 역할이 있으면 알린다. 이미 저장된 역할은 다시 눌러도 같은 값이라 멱등.
 * PUT 이 도는 사이 사용자가 YAML 보기에서 members 를 고칠 수 있다 — 끝난 뒤 최신 YAML 을 다시 읽어 보낸 것과 같은 members 인 역할만 지운다
 * (리뷰 지적 WP-2231: 그사이 더한 사람이 지정표에 안 들어가고 지워지던 것). 달라진 역할은 남겨 경고가 다시 떠 한 번 더 누르게 한다.
 */
function MoveMembersButton({ disabled, yaml, savedYaml, workflowId, projectKey, onChange }: {
  /** 읽기 전용·지난 결과라 끈다 */
  disabled: boolean
  yaml: string
  savedYaml?: string
  workflowId: number
  projectKey: string
  onChange: (yaml: string) => void
}) {
  const members = useProjectMembers(projectKey)
  const assignments = useWorkflowAssignments(workflowId)
  const update = useUpdateAssignment(workflowId)
  // 어느 지정 저장이든(역할 절·노드 직접 지정 포함) 도는 동안은 옮기기를 끈다
  const saving = useIsAssignmentSaving(workflowId)
  // PUT 이 도는 사이 사용자가 초안을 고칠 수 있어, await 뒤에는 클릭 때의 yaml 이 아니라 최신 yaml 로 members 를 지운다
  const yamlRef = useRef(yaml)
  useEffect(() => { yamlRef.current = yaml }, [yaml])
  // 구성원·지정표를 다 받아야 옮길 수 있다 — 모르는 채 PUT 하면 기존 담당을 덮어쓴다
  const ready = members.data !== undefined && assignments.data !== undefined

  const moveMembers = async () => {
    // 역할을 한 번 훑어 나눈다 — empty: 빈 members(PUT 안 함, 키만 지움), movable: 저장된 초안에 있어 옮길 역할,
    // blocked: 저장 안 된 역할(서버가 PUT 을 400 으로 거절하므로 PUT 에서 빼고 members 도 남긴다)
    const saved = savedAssignableKeys(savedYaml)
    const movable: RoleEntry[] = []
    const blocked: RoleEntry[] = []
    const clearKeys: string[] = []
    const roles = readRoles(yaml)
    for (const r of roles) {
      if (r.members.length === 0) clearKeys.push(r.key)
      else if (canAssign('ROLE', r.key, saved, assignments.data)) { movable.push(r); clearKeys.push(r.key) }
      else blocked.push(r)
    }
    const missing: string[] = []
    const moved: string[] = []
    try {
      for (const role of movable) {
        const { ids, missing: gone } = resolveMembers(role.members, members.data ?? [])
        for (const name of gone) if (!missing.some((m) => sameUsername(m, name))) missing.push(name)
        const current = activeIds(entryOf(assignments.data, 'ROLE', role.key)?.users ?? [])
        await update.mutateAsync({ kind: 'ROLE', key: role.key, userIds: mergeIds(current, ids), expectedUserIds: viewedIds(assignments.data, 'ROLE', role.key) })
        moved.push(role.key)
      }
    } catch {
      // 실패 메시지는 훅이 보인다 — 그 앞에서 이미 옮긴 역할을 알려 다시 누를 때 무엇이 남았는지 알게 한다
      if (moved.length > 0) toast.info(`${moved.length}개 역할(${moved.join(', ')})은 지정으로 옮겼습니다 — 남은 역할은 다시 눌러 옮기세요`)
      return
    }
    // 보낸 members(클릭 때 읽은 값)와 지금 YAML 의 members 가 같은 역할만 지운다 — 그사이 고친 역할의 members 는 남긴다
    const sent = new Map(roles.map((r) => [r.key, r.members] as const))
    const unchanged = readRoles(yamlRef.current)
      .filter((r) => clearKeys.includes(r.key) && sameMembers(sent.get(r.key), r.members))
      .map((r) => r.key)
    // 서버는 members 키가 있기만 해도(빈 배열 포함) 경고하므로 옮긴 역할과 빈 members 역할에서 지운다 — 저장 안 된 역할의 members 는 남긴다
    onChange(removeRoleMembers(yamlRef.current, unchanged))
    const notice = notMemberNotice(missing)
    if (notice) toast.info(notice)
    if (blocked.length > 0) toast.info(`${blocked.length}개 역할(${blocked.map((r) => r.key).join(', ')})은 초안 저장 뒤 옮길 수 있습니다`)
  }
  return (
    <Button
      type="button" variant="outline" size="sm" className="shrink-0 pointer-coarse:h-10"
      disabled={disabled || !ready || saving}
      onClick={(e) => { e.stopPropagation(); void moveMembers() }}
    >지정으로 옮기기</Button>
  )
}

/**
 * 워크플로우 서랍의 「문제」 절(WP-2180) — 검사 결과를 줄로 보이고, 줄을 누르면 그 노드로 간다.
 * 문제가 없고 검사 중·실패도 아니면 절 자체를 그리지 않는다(빈 절은 소음).
 * 줄 = 전체가 단추(노드 이름 굵게 + 문구 + 꺾쇠). 「질문 경로 추가」는 단추 안의 단추가 되지 않게 형제로 두어
 * 눌러도 줄 선택(onSelectProblem)이 일어나지 않는다. 검사 중·실패 안내는 옛 WorkflowProblemsList 의 동작을 그대로 옮겼다.
 * readOnly(초안을 못 고침)나 stale(지난 결과) 이면 편집하는 빠른 조치를 끈다.
 * MEMBERS_DEPRECATED 줄에는 「지정으로 옮기기」(WP-2261)를 형제 단추로 둔다 — 누르면 YAML 의 모든 역할 members 를
 * 담당 지정표로 옮기므로 줄이 여럿이어도 한 번에 끝난다.
 */
export function ProblemsSection({ problems: gp, graph, readOnly, yaml, savedYaml, workflowId, projectKey, onChange, onSelectProblem, onAddAskPath }: {
  problems: GraphProblems
  graph: WorkflowGraph
  readOnly: boolean
  yaml: string
  /** 서버에 저장된 초안 YAML — 저장 안 된 역할은 PUT 이 거절되므로 옮기지 않는다 */
  savedYaml?: string
  workflowId: number
  projectKey: string
  onChange: (yaml: string) => void
  onSelectProblem: (problem: WorkflowProblem) => void
  onAddAskPath: (nodeKey: string) => void
}) {
  const { problems, checking, failed, stale, onRetry } = gp
  if (problems.length === 0 && !checking && !failed) return null
  return (
    <DrawerSection title="문제">
      {failed && <p className="text-sm text-muted-foreground"><WorkflowValidationFailure onRetry={onRetry} /></p>}
      {!failed && problems.length === 0 && <p className="text-sm text-muted-foreground">검증 중…</p>}
      {!failed && problems.length > 0 && (
        <ul className="space-y-1">
          {problems.map((problem, index) => {
            const error = problem.severity === 'ERROR'
            const node = problem.nodeKey ? graph.nodes.find((n) => n.key === problem.nodeKey) : undefined
            const askFix = problem.code === 'ASK_PATH_MISSING' && problem.nodeKey
            const moveFix = problem.code === 'MEMBERS_DEPRECATED'
            return (
              <li key={`${problem.code}:${problem.line}:${problem.column}:${index}`} className="flex items-start gap-1">
                <button
                  type="button"
                  onClick={() => onSelectProblem(problem)}
                  className="flex min-h-10 min-w-0 flex-1 items-start gap-1.5 rounded-sm px-1 py-1.5 text-left text-sm hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring"
                >
                  {error
                    ? <CircleAlert className="mt-0.5 size-3.5 shrink-0 text-destructive" aria-hidden="true" />
                    : <TriangleAlert className="mt-0.5 size-3.5 shrink-0 text-warning-text" aria-hidden="true" />}
                  <span className="sr-only">{error ? '오류' : '경고'}</span>
                  <span className="min-w-0 flex-1 [overflow-wrap:anywhere]">
                    {problem.nodeKey && <><strong className="font-semibold">{nodeLabel(node, problem.nodeKey)}</strong>{' '}</>}
                    {problem.message}
                  </span>
                  <ChevronRight className="mt-0.5 size-3.5 shrink-0 text-muted-foreground" aria-hidden="true" />
                </button>
                {askFix && (
                  <Button
                    type="button" variant="outline" size="sm" className="shrink-0 pointer-coarse:h-10"
                    disabled={readOnly || stale}
                    onClick={(e) => { e.stopPropagation(); onAddAskPath(problem.nodeKey!) }}
                  >질문 경로 추가</Button>
                )}
                {moveFix && (
                  <MoveMembersButton
                    disabled={readOnly || stale} yaml={yaml} savedYaml={savedYaml} workflowId={workflowId} projectKey={projectKey} onChange={onChange}
                  />
                )}
              </li>
            )
          })}
        </ul>
      )}
    </DrawerSection>
  )
}
