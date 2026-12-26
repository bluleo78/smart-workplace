import { useMemo } from 'react'

import { useProjectMembers } from '@/hooks/queries/useProjectMembers'
import { cn } from '@/lib/utils'
import { useIsAssignmentSaving, useUpdateAssignment, useWorkflowAssignments } from '@/lib/workflows'

import { activeIds, canAssign, entryOf, isAgentMember, roleSummary, savedAssignableKeys, viewedIds } from './assignmentModel'
import { RoleMemberPicker } from './RoleMemberPicker'
import { AssigneeChip } from './RolesSection'

/**
 * 「역할」 방식의 구성원 요약(WP-2262) — 그 역할에 지정된 사람을 한 줄로 보이고, 바꾸는 곳은 워크플로우 서랍 「역할」 이라고 안내한다.
 * 지정표는 서버가 원본이라 여기서 읽기만 한다(역할 방식일 때만 이 컴포넌트가 그려져 조회도 그때만 한다).
 */
export function NodeRoleSummary({ workflowId, role }: { workflowId: number; role: string }) {
  const assignments = useWorkflowAssignments(workflowId)
  const users = entryOf(assignments.data, 'ROLE', role)?.users ?? []
  return (
    <div className="space-y-0.5">
      {assignments.isError && <p className="text-xs text-destructive">지정을 불러오지 못했습니다</p>}
      {assignments.data && <p className="text-sm">{roleSummary(users)}</p>}
      <p className="text-xs text-muted-foreground">구성원은 워크플로우 서랍 「역할」에서 바꿉니다</p>
    </div>
  )
}

/**
 * 「직접 지정」 방식의 담당자 한 명 고르기(WP-2262) — 지정표(NODE 줄)가 원본이라 고르면 바로 PUT 한다(초안·게시와 무관).
 * 저장된 초안에 `assign: direct` 가 아직 없는 노드는 서버가 모르므로 「초안 저장 뒤 지정」. 저장 중에는 고르기를 꺼 이중 저장을 막는다.
 * 나간 사람이면 취소선 칩 + 「다시 고르기」, 아무도 없으면 경고.
 */
export function NodeDirectAssignee({ workflowId, projectKey, nodeKey, savedYaml, readOnly }: {
  workflowId: number
  projectKey: string
  nodeKey: string
  savedYaml: string | undefined
  readOnly: boolean
}) {
  const assignments = useWorkflowAssignments(workflowId)
  const update = useUpdateAssignment(workflowId)
  // 역할 절·문제 절의 저장이 도는 동안에도 고르기를 꺼 낡은 목록으로 겹쳐 저장하지 않는다
  const saving = useIsAssignmentSaving(workflowId)
  const members = useProjectMembers(projectKey)
  const saved = useMemo(() => savedAssignableKeys(savedYaml), [savedYaml])
  const view = assignments.data
  const loadFailed = assignments.isError
  const assignable = view !== undefined && canAssign('NODE', nodeKey, saved, view)
  const user = entryOf(view, 'NODE', nodeKey)?.users[0]
  const left = user !== undefined && !user.active
  const empty = assignable && user === undefined
  const pick = (userId: number) => {
    // 실패 알림·지정표 다시 읽기는 훅이 한다 — 여기서는 reject 만 삼킨다
    update.mutateAsync({ kind: 'NODE', key: nodeKey, userIds: [userId], expectedUserIds: viewedIds(view, 'NODE', nodeKey) }).catch(() => {})
  }
  return (
    <div className="space-y-1">
      <div className={cn('flex flex-wrap items-center gap-1.5 rounded-md border px-2 py-1.5', left && 'border-warning', empty && 'border-destructive')}>
        {user && <AssigneeChip user={user} isAgent={isAgentMember(members.data, user.id)} />}
        <RoleMemberPicker
          projectKey={projectKey}
          excludeIds={user?.active ? activeIds([user]) : []}
          disabled={readOnly || loadFailed || !assignable || saving}
          label={left ? '다시 고르기' : user ? '바꾸기' : '사람 고르기'}
          onPick={(m) => pick(m.userId)}
        />
      </div>
      {loadFailed && <p className="text-xs text-destructive">지정을 불러오지 못했습니다</p>}
      {!loadFailed && assignments.isSuccess && !assignable && <p className="text-xs text-muted-foreground">초안 저장 뒤 지정</p>}
      {left && <p className="text-xs text-warning-text">프로젝트를 나간 사람입니다 — 다시 고르세요</p>}
      {/* 지정 없음은 서버가 게시를 막는 오류(ASSIGNMENT_MISSING)라 오류 색으로 보인다(WP-2572) */}
      {empty && <p className="text-xs text-destructive">직접 지정할 사람을 고르세요</p>}
      {/* 읽기 전용이면 바꿀 수 없어 「바로 반영」 안내를 내지 않는다(리뷰 후속) */}
      {assignable && !readOnly && <p className="text-xs text-muted-foreground">바로 반영 · 게시 불필요</p>}
    </div>
  )
}
