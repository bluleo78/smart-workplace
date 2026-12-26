import { Bot, X } from 'lucide-react'
import { useId, useMemo, useState } from 'react'
import { toast } from 'sonner'

import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { useProjectMembers } from '@/hooks/queries/useProjectMembers'
import { cn } from '@/lib/utils'
import { type AssignmentEntry, type AssignmentKind, type AssignmentUser, useAssignmentTask, useIsAssignmentSaving, useRefreshAssignments, useUpdateAssignment, useWorkflowAssignments, type WorkflowAssignments, type WorkflowProblem } from '@/lib/workflows'

import { activeIds, canAssign, entryOf, inactiveNames, isAgentMember, leftNotice, type MemberInfo, mergeIds, notMovedLeftNotice, roleSummary, savedAssignableKeys, viewedIds } from './assignmentModel'
import { CollapsibleRow } from './CollapsibleRow'
import { applyOrRefuse, assignmentMissingRoleKeys, sameKeys } from './drawerModel'
import { DrawerSection } from './DrawerShell'
import { addRole, readRoles, removeRole, type RoleEntry, type RoleUsage, roleUsages, updateRole, type WorkflowGraph } from './graphYaml'
import { RoleMemberPicker } from './RoleMemberPicker'
import { WorkflowSelect } from './WorkflowSelect'

/** 쓰는 곳이 없는 역할의 사용처 */
const NO_USAGE: RoleUsage = { nodes: [], other: 0 }

/**
 * 꺼진 휴지통 안내 — 실제 쓰임을 말한다. 노드가 쓰면 노드, 그 밖의 쓰임이 모두 질문 역할(ask.role)이면 질문 역할,
 * 질문 역할과 다른 쓰임(시작 조건·분기 조건·담당 바꾸기)이 섞이면 둘 다, 질문 역할이 없으면 시작 조건·담당 바꾸기 문구.
 * 섞인 경우 질문 역할을 빼고 말하면 다른 쓰임을 지워도 왜 막히는지 모른다(리뷰 후속). 안 쓰이면 안내 없음.
 */
function removeHint(usage: RoleUsage): string | undefined {
  if (usage.nodes.length > 0) return '쓰는 노드가 있어 삭제할 수 없습니다'
  if (usage.other === 0) return undefined
  const ask = usage.ask ?? 0
  if (ask === usage.other) return '질문 역할로 쓰고 있어 삭제할 수 없습니다'
  if (ask > 0) return '질문 역할·시작 조건·담당 바꾸기에서 쓰고 있어 삭제할 수 없습니다'
  return '시작 조건·담당 바꾸기에서 쓰고 있어 삭제할 수 없습니다'
}

/** 편집 함수가 거절해 YAML 이 그대로일 때 알리는 말 */
const REFUSE_ROLE = '역할을 바꾸지 못했습니다.'

/** 옮기기 전에 옛 지정이 그사이 바뀐 것을 알았을 때 — 서버의 409(WORKFLOW_ASSIGNMENT_CONFLICT) 문구와 같다 */
const ASSIGNMENT_CHANGED = '그사이 담당 지정이 바뀌었습니다. 최신 담당을 확인한 뒤 다시 시도해 주세요.'

/** 지정 저장 함수 — 성공 여부를 돌려 준다(실패 메시지·지정표 다시 읽기는 useUpdateAssignment 가 한다). */
type SaveAssignment = (key: string, userIds: number[]) => Promise<boolean>

/**
 * 지정 한 사람의 칩 — 나간 사람은 취소선. AI(구성원 목록의 kind AGENT)는 Bot 아이콘. 빼기 단추는 onRemove 가 주어졌을 때만.
 * removeDisabled 는 저장 중처럼 잠깐 못 빼는 때 — 단추를 숨기지 않고 끈다(숨기면 칩 폭이 바뀌어 줄이 흔들린다, 리뷰 지적).
 */
export function AssigneeChip({ user, isAgent, onRemove, removeDisabled = false }: { user: AssignmentUser; isAgent: boolean; onRemove?: () => void; removeDisabled?: boolean }) {
  return (
    <span className="inline-flex items-center gap-0.5 rounded-full border bg-muted py-0.5 pl-2 pr-0.5 text-xs">
      {isAgent && <Bot className="size-3" aria-hidden="true" />}
      <span className={cn(!user.active && 'line-through text-muted-foreground')}>{user.name}</span>
      {onRemove
        ? (
          <Button
            type="button" variant="ghost" size="icon-sm" className="size-5 rounded-full pointer-coarse:size-10"
            aria-label={`${user.name} 빼기`}
            disabled={removeDisabled}
            onClick={onRemove}
          ><X className="size-3" /></Button>
        )
        : <span className="pr-1.5" />}
    </span>
  )
}

/**
 * 역할 한 줄(WP-2180·WP-2261) — 접힌 머리에 「이름 · 지정 요약」, 펼치면 이름·구성원 칩·쓰는 노드.
 * 이름 입력은 초안(draft)을 따로 들고 blur·Enter 에서만 YAML 에 올린다 — 입력 중 매 글자가 YAML 을 바꾸지 않게.
 * 공백뿐이면 이전 이름으로 되돌리고 YAML 은 건드리지 않는다(역할 이름은 비울 수 없다).
 * 구성원(담당)은 YAML 이 아니라 서버 지정표가 원본이다 — 더하기·빼기는 id 로 바로 저장하고 YAML(onChange)은 부르지 않는다.
 */
function RoleRow({ role, usage, missing, yaml, readOnly, projectKey, open, onOpenChange, onChange, entry, loadFailed, loading, busy, assignable, memberInfos, save }: {
  role: RoleEntry
  /** 이 역할을 쓰는 곳(RolesSection 이 YAML 을 한 번 훑어 모아 준다) */
  usage: RoleUsage
  /** 서버가 이 역할에 「지정 없음 — 게시를 막는다」(ASSIGNMENT_MISSING)를 냈다 */
  missing: boolean
  yaml: string
  readOnly: boolean
  projectKey: string
  open: boolean
  onOpenChange: (open: boolean) => void
  onChange: (yaml: string) => void
  /** 지정표의 이 역할 줄(없으면 undefined) */
  entry: AssignmentEntry | undefined
  /** 지정표 조회가 실패했다 */
  loadFailed: boolean
  /** 지정표를 아직 읽는 중이다 — 「초안 저장 뒤 지정」 을 띄우지 않는다 */
  loading: boolean
  /** 지정 저장 중 — 낡은 지정표로 두 번째 PUT 이 앞 변경을 덮지 않게 고르기·빼기를 끈다 */
  busy: boolean
  /** 지금 지정할 수 있는 키인가(저장된 초안에 있거나 지정표에 줄이 있다) */
  assignable: boolean
  memberInfos: MemberInfo[]
  save: SaveAssignment
}) {
  const id = useId()
  const [draft, setDraft] = useState(role.name)
  const [seenName, setSeenName] = useState(role.name)
  // 밖에서 이름이 바뀌면(저장·되돌리기) 초안을 그 이름으로 맞춘다
  if (seenName !== role.name) {
    setSeenName(role.name)
    setDraft(role.name)
  }
  const inUse = usage.nodes.length + usage.other > 0
  const users = entry?.users ?? []
  const left = inactiveNames(users)

  const commitName = () => {
    const next = draft.trim()
    if (next === '') { setDraft(role.name); return }
    if (next === role.name) { setDraft(next); return }
    applyOrRefuse(yaml, updateRole(yaml, role.key, { name: next }), REFUSE_ROLE, onChange)
  }
  // 저장 성공 뒤 나간 사람이 빠졌으면 알린다(PUT 에는 활성 id 만 보낸다)
  const commit = async (userIds: number[]) => {
    const notice = leftNotice(left)
    if ((await save(role.key, userIds)) && notice) toast.info(notice)
  }
  // 빼기 단추를 둘지(읽기 전용·조회 실패·저장 안 된 키면 없음)와, 둔 단추를 잠깐 끌지(저장 중)를 나눈다
  const canEdit = !readOnly && !loadFailed && assignable
  const pickDisabled = !canEdit || busy

  return (
    <CollapsibleRow
      title={role.name}
      summary={`· ${roleSummary(users)}`}
      open={open}
      onOpenChange={onOpenChange}
      onRemove={() => applyOrRefuse(yaml, removeRole(yaml, role.key), REFUSE_ROLE, onChange)}
      removeLabel={`${role.name} 역할 삭제`}
      removeDisabled={readOnly || inUse}
      removeDisabledHint={removeHint(usage)}
    >
      <div className="space-y-1">
        <label htmlFor={`${id}-name`} className="text-xs text-muted-foreground">이름</label>
        <Input
          id={`${id}-name`}
          value={draft}
          disabled={readOnly}
          onChange={(e) => setDraft(e.target.value)}
          onBlur={commitName}
          onKeyDown={(e) => { if (e.key === 'Enter') e.currentTarget.blur() }}
        />
      </div>
      <div className="space-y-1">
        <span className="text-xs text-muted-foreground">구성원</span>
        <div className="flex flex-wrap items-center gap-1.5">
          {users.map((u) => (
            <AssigneeChip
              key={u.id} user={u} isAgent={isAgentMember(memberInfos, u.id)}
              onRemove={canEdit ? () => void commit(activeIds(users.filter((x) => x.id !== u.id))) : undefined}
              removeDisabled={busy}
            />
          ))}
          <RoleMemberPicker
            projectKey={projectKey} excludeIds={users.map((u) => u.id)} disabled={pickDisabled}
            onPick={(m) => void commit([...activeIds(users), m.userId])}
          />
        </div>
        {loadFailed && <p className="text-xs text-destructive">지정을 불러오지 못했습니다</p>}
        {!loadFailed && !loading && !assignable && <p className="text-xs text-muted-foreground">초안 저장 뒤 지정</p>}
        {left.length > 0 && <p className="text-xs text-warning-text">프로젝트를 나간 사람이 있습니다 — 저장하면 빠집니다</p>}
        {/* 서버가 게시를 막는 오류(ASSIGNMENT_MISSING)를 낸 역할만 오류 색, 그 밖(안 쓰이거나 ask·조건에만 쓰이는 역할)은 경고 색(WP-2572) —
            어떤 쓰임이 게시를 막는지는 서버 판정을 따르고 화면이 다시 세지 않는다(리뷰 후속) */}
        {!loadFailed && assignable && users.length === 0 && <p className={cn('text-xs', missing ? 'text-destructive' : 'text-warning-text')}>지정된 사람이 없습니다</p>}
      </div>
      <div className="space-y-1">
        <span className="text-xs text-muted-foreground">쓰는 노드</span>
        {usage.nodes.length === 0
          ? <p className="text-sm">없음</p>
          : <ul className="list-disc pl-4 text-sm">{usage.nodes.map((n, i) => <li key={`${n}:${i}`}>{n}</li>)}</ul>}
      </div>
    </CollapsibleRow>
  )
}

/**
 * 「쓰이지 않는 지정」 역할 한 줄 — YAML 에서 사라진 역할 키에 남은 지정. 다른 역할로 옮기거나 지운다.
 * 옮기기 = 대상 역할 지정(기존 활성 ∪ 옛 키 활성)을 저장한 뒤 옛 키를 비운다. 나간 사람은 옮기지 않고 알린다.
 * 대상을 먼저 저장하므로, 옛 키가 그사이 바뀐 것을 비울 때에야 알면 남이 뺀 사람이 이미 대상 담당이 된 뒤다 — 옮기기 전에 지정표를 다시 읽어 견준다(WP-3639).
 * 다시 읽기부터 비우기까지 한 작업(runTask)으로 돌려, 그동안 지우기 같은 다른 지정 편집이 끼어들지 못하게 한다.
 */
function UnusedRow({ entry, targets, readOnly, busy, view, refresh, runTask, save }: {
  entry: AssignmentEntry
  /** 옮길 수 있는 역할(YAML 역할 중 지정 가능한 것) */
  targets: { key: string; name: string }[]
  readOnly: boolean
  /** 지정 저장 중이면 옮기기·지우기를 끈다 */
  busy: boolean
  view: WorkflowAssignments | undefined
  /** 지정표를 다시 읽는다 — 읽지 못하면 undefined */
  refresh: () => Promise<WorkflowAssignments | undefined>
  /** 끝날 때까지 지정 편집을 모두 끈 채 돌린다 */
  runTask: (task: () => Promise<void>) => void
  save: SaveAssignment
}) {
  const [target, setTarget] = useState('')
  const left = inactiveNames(entry.users)
  const move = async () => {
    const latest = await refresh()
    if (!latest) { toast.error('지정을 불러오지 못했습니다'); return }
    if (!sameKeys(new Set(viewedIds(latest, 'ROLE', entry.key)), new Set(entry.users.map((u) => u.id)))) { toast.error(ASSIGNMENT_CHANGED); return }
    const existing = activeIds(entryOf(view, 'ROLE', target)?.users ?? [])
    const merged = mergeIds(existing, activeIds(entry.users))
    // 대상 저장이 실패하면 옛 지정은 그대로 둔다
    if (!(await save(target, merged))) return
    // 대상은 이미 저장됐다 — 실패 메시지만 보면 아무것도 안 옮긴 것으로 읽힌다
    if (!(await save(entry.key, []))) {
      const moved = `${targets.find((t) => t.key === target)?.name ?? target} 역할에는 이미 옮겼습니다`
      // 그사이 다른 사람이 비웠거나 응답만 잃었을 수 있다 — 다시 읽어 남은 사람이 있을 때만 남아 있다고 한다
      const after = await refresh()
      const rest = !after
        ? ` — ${entry.key} 지정이 남았는지는 확인하지 못했습니다`
        : viewedIds(after, 'ROLE', entry.key).length > 0 ? ` — ${entry.key} 지정은 남아 있습니다` : ''
      toast.info(moved + rest)
      if (rest) return
    }
    const notice = notMovedLeftNotice(left)
    if (notice) toast.info(notice)
  }
  return (
    <li className="space-y-1 rounded-md border p-2 text-sm">
      <div className="flex flex-wrap items-center gap-x-2">
        <span className="font-semibold">{entry.key}</span>
        <span className="text-muted-foreground">{entry.users.map((u) => u.name).join(', ') || '지정 없음'}</span>
      </div>
      <div className="flex flex-wrap items-center gap-1.5">
        <WorkflowSelect
          aria-label={`${entry.key} 옮길 역할`} value={target} disabled={readOnly || busy} onChange={(e) => setTarget(e.target.value)}
          className="text-xs"
          // 줄바꿈 줄 안에서 줄어들어 역할 이름이 잘리지 않게 — 예전 기본 select 처럼 글자 너비를 지킨다(좁으면 다음 줄로 넘어간다)
          wrapperClassName="shrink-0"
        >
          <option value="">옮길 역할</option>
          {targets.map((t) => <option key={t.key} value={t.key}>{t.name}</option>)}
        </WorkflowSelect>
        <Button type="button" variant="outline" size="sm" className="pointer-coarse:h-10" aria-label={`${entry.key} 옮기기`} disabled={readOnly || busy || target === ''} onClick={() => runTask(move)}>옮기기</Button>
        <Button type="button" variant="ghost" size="sm" className="pointer-coarse:h-10" aria-label={`${entry.key} 지우기`} disabled={readOnly || busy} onClick={() => void save(entry.key, [])}>지우기</Button>
      </div>
    </li>
  )
}

/**
 * 「쓰이지 않는 지정」 노드 한 줄(리뷰 지적 WP-2231) — 직접 지정을 다른 방식으로 바꾸거나 지운 노드에 남은 지정.
 * 노드 지정을 역할로 옮기는 뜻은 없어 지우기(NODE 빈 목록 저장)만 둔다. 접근 이름은 역할 키와 겹치지 않게 「… 노드 지정 지우기」.
 */
function UnusedNodeRow({ entry, label, readOnly, busy, onClear }: {
  entry: AssignmentEntry
  /** 초안의 노드 이름(지운 노드면 키) */
  label: string
  readOnly: boolean
  busy: boolean
  onClear: () => void
}) {
  return (
    <li className="space-y-1 rounded-md border p-2 text-sm">
      <div className="flex flex-wrap items-center gap-x-2">
        <span className="font-semibold">{label}</span>
        <span className="text-xs text-muted-foreground">노드 · 직접 지정 아님</span>
        <span className="text-muted-foreground">{entry.users.map((u) => u.name).join(', ') || '지정 없음'}</span>
      </div>
      <Button type="button" variant="ghost" size="sm" className="pointer-coarse:h-10" aria-label={`${label} 노드 지정 지우기`} disabled={readOnly || busy} onClick={onClear}>지우기</Button>
    </li>
  )
}

/**
 * 워크플로우 서랍의 「역할」 절(WP-2180·WP-2261) — YAML `roles` 를 줄로 보이고 더하고 고치고 지운다.
 * 구성원(담당)은 서버 지정표(useWorkflowAssignments)에서 읽고 바로 저장한다 — 초안·게시와 무관. savedYaml(서버에 저장된 초안)에
 * 없는 새 역할은 서버가 아직 모르므로 「초안 저장 뒤 지정」. 쓰는 노드·시작 단계·assignTo 가 있는 역할은 삭제를 막는다.
 * 펼침 상태는 여기서 든다 — 「+ 역할」로 더한 줄을 펼친 채 보이려고.
 */
export function RolesSection({ yaml, graph, problems, savedYaml, workflowId, readOnly, projectKey, onChange }: {
  yaml: string
  /** 부모가 파싱해 둔 그래프 — 「쓰이지 않는 지정」 노드 줄의 이름·지금 방식을 여기서 읽는다(YAML 을 다시 파싱하지 않게) */
  graph: WorkflowGraph
  /** 서버 검사 문제 — 「지정된 사람이 없습니다」를 오류 색으로 칠할 역할(ASSIGNMENT_MISSING)을 여기서 고른다 */
  problems: readonly WorkflowProblem[]
  /** 서버에 저장된 초안 YAML — 지정 가능한 키 판정 */
  savedYaml: string | undefined
  workflowId: number
  readOnly: boolean
  projectKey: string
  onChange: (yaml: string) => void
}) {
  const roles = useMemo(() => readRoles(yaml), [yaml])
  // 사용처 계산은 YAML 전체를 훑으므로 yaml 이 바뀔 때만 한 번 다시 한다(모든 줄이 나눠 쓴다)
  const usages = useMemo(() => roleUsages(yaml), [yaml])
  const missingKeys = useMemo(() => assignmentMissingRoleKeys(problems, yaml), [problems, yaml])
  const saved = useMemo(() => savedAssignableKeys(savedYaml), [savedYaml])
  const members = useProjectMembers(projectKey)
  const assignments = useWorkflowAssignments(workflowId)
  const update = useUpdateAssignment(workflowId)
  // 이 절·문제 절·노드 직접 지정 어느 쪽이든 지정 저장이 도는 동안은 낡은 목록으로 또 저장하지 않게 끈다
  const saving = useIsAssignmentSaving(workflowId)
  const view = assignments.data
  const [openKeys, setOpenKeys] = useState<Set<string>>(new Set())
  const saveKind = (kind: AssignmentKind, key: string, userIds: number[]) => update.mutateAsync({ kind, key, userIds, expectedUserIds: viewedIds(view, kind, key) }).then(() => true, () => false)
  const save: SaveAssignment = (key, userIds) => saveKind('ROLE', key, userIds)
  const refresh = useRefreshAssignments(workflowId)
  const task = useAssignmentTask(workflowId)
  const setOpen = (key: string, open: boolean) => setOpenKeys((prev) => {
    const next = new Set(prev)
    if (open) next.add(key)
    else next.delete(key)
    return next
  })
  const add = () => {
    const { yaml: next, key } = addRole(yaml)
    if (applyOrRefuse(yaml, next, REFUSE_ROLE, onChange)) setOpen(key, true)
  }
  // 서버의 unused 는 저장된 초안 기준이라, 지운 역할 키를 편집 중 초안에서 「+ 역할」로 다시 만들면 그 키는 다시 쓰이는 역할이다 —
  // 역할 줄과 겹쳐 보이고 지우기가 방금 만든 역할의 지정을 비우지 않게 지금 초안 roles 에 있는 키는 뺀다(리뷰 후속).
  // 옮길 대상(targets)은 지금 초안 roles 에서만 고르므로, 이렇게 거르면 줄의 대상에 자기 키가 들 일도 없다
  const unusedRoles = (view?.roles ?? []).filter((e) => e.unused && !roles.some((r) => r.key === e.key))
  // 서버의 unused 는 저장된 초안 기준이라, 편집 중 초안에서 다시 직접 지정으로 돌린 노드는 곧 다시 쓰일 지정이다 — 줄에서 빼 지우지 못하게 한다(리뷰 지적)
  const unusedNodes = (view?.nodes ?? []).filter((e) => e.unused && graph.nodes.find((n) => n.key === e.key)?.assign !== 'direct')
  // 노드 줄의 이름 — 초안에 그 노드가 남아 있으면(직접 지정을 다른 방식으로 바꾼 노드) 이름, 지운 노드면 키
  const nodeLabel = (key: string) => graph.nodes.find((n) => n.key === key)?.name ?? key
  const targets = roles.filter((r) => canAssign('ROLE', r.key, saved, view)).map((r) => ({ key: r.key, name: r.name }))
  return (
    <DrawerSection
      title="역할"
      action={<Button type="button" variant="ghost" size="sm" className="h-6 px-1.5 text-xs pointer-coarse:h-10" disabled={readOnly} onClick={add}>+ 역할</Button>}
    >
      {/* 바꿀 수 없는 읽기 전용 사용자에게는 「바로 반영」 안내가 뜻이 없다(리뷰 후속) */}
      {!readOnly && <p className="text-xs text-muted-foreground">바로 반영 · 게시 불필요</p>}
      <div className="space-y-2">
        {roles.map((role) => (
          <RoleRow
            key={role.key} role={role} usage={usages.get(role.key) ?? NO_USAGE} missing={missingKeys.has(role.key)} yaml={yaml} readOnly={readOnly} projectKey={projectKey}
            open={openKeys.has(role.key)} onOpenChange={(o) => setOpen(role.key, o)} onChange={onChange}
            entry={entryOf(view, 'ROLE', role.key)} loadFailed={assignments.isError} loading={assignments.isPending} busy={saving}
            assignable={view !== undefined && canAssign('ROLE', role.key, saved, view)}
            memberInfos={members.data ?? []} save={save}
          />
        ))}
      </div>
      {unusedRoles.length + unusedNodes.length > 0 && (
        <div className="space-y-1 pt-1">
          <h5 className="text-xs font-medium text-muted-foreground">쓰이지 않는 지정</h5>
          <ul className="space-y-1.5">
            {unusedRoles.map((e) => <UnusedRow key={`ROLE:${e.key}`} entry={e} targets={targets} readOnly={readOnly} busy={saving} view={view} refresh={refresh} runTask={task.mutate} save={save} />)}
            {unusedNodes.map((e) => (
              <UnusedNodeRow key={`NODE:${e.key}`} entry={e} label={nodeLabel(e.key)} readOnly={readOnly} busy={saving} onClear={() => void saveKind('NODE', e.key, [])} />
            ))}
          </ul>
        </div>
      )}
    </DrawerSection>
  )
}
