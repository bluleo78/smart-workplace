import { X } from 'lucide-react'
import { useId, useMemo, useState } from 'react'

import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { useProjectMembers } from '@/hooks/queries/useProjectMembers'
import { sameUsername } from '@/lib/utils'

import { CollapsibleRow } from './CollapsibleRow'
import { applyOrRefuse } from './drawerModel'
import { DrawerSection } from './DrawerShell'
import { addRole, readRoles, removeRole, type RoleEntry, type RoleUsage, roleUsages, updateRole } from './graphYaml'
import { RoleMemberPicker } from './RoleMemberPicker'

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

/**
 * 역할 한 줄(WP-2180) — 접힌 머리에 「이름 · 구성원 n명」, 펼치면 이름·구성원 칩·쓰는 노드.
 * 이름 입력은 초안(draft)을 따로 들고 blur·Enter 에서만 YAML 에 올린다 — 입력 중 매 글자가 YAML 을 바꾸지 않게.
 * 공백뿐이면 이전 이름으로 되돌리고 YAML 은 건드리지 않는다(역할 이름은 비울 수 없다).
 */
function RoleRow({ role, usage, yaml, readOnly, projectKey, open, onOpenChange, onChange, displayName }: {
  role: RoleEntry
  /** 이 역할을 쓰는 곳(RolesSection 이 YAML 을 한 번 훑어 모아 준다) */
  usage: RoleUsage
  yaml: string
  readOnly: boolean
  projectKey: string
  open: boolean
  onOpenChange: (open: boolean) => void
  onChange: (yaml: string) => void
  /** username → 표시 이름(없으면 username) */
  displayName: (username: string) => string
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

  const commitName = () => {
    const next = draft.trim()
    if (next === '') { setDraft(role.name); return }
    if (next === role.name) { setDraft(next); return }
    applyOrRefuse(yaml, updateRole(yaml, role.key, { name: next }), REFUSE_ROLE, onChange)
  }
  const setMembers = (members: string[]) => applyOrRefuse(yaml, updateRole(yaml, role.key, { members }), REFUSE_ROLE, onChange)

  const summary = role.members.length === 1 ? displayName(role.members[0]) : `구성원 ${role.members.length}명`
  return (
    <CollapsibleRow
      title={role.name}
      summary={`· ${summary}`}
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
          {role.members.map((username) => (
            <span key={username} className="inline-flex items-center gap-0.5 rounded-full border bg-muted py-0.5 pl-2 pr-0.5 text-xs">
              {displayName(username)}
              <Button
                type="button" variant="ghost" size="icon-sm" className="size-5 rounded-full pointer-coarse:size-10"
                aria-label={`${displayName(username)} 빼기`}
                disabled={readOnly}
                onClick={() => setMembers(role.members.filter((m) => m !== username))}
              ><X className="size-3" /></Button>
            </span>
          ))}
          <RoleMemberPicker projectKey={projectKey} exclude={role.members} disabled={readOnly} onPick={(u) => setMembers([...role.members, u])} />
        </div>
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
 * 워크플로우 서랍의 「역할」 절(WP-2180) — YAML `roles` 를 줄로 보이고 더하고 고치고 지운다.
 * 쓰는 노드·시작 단계·assignTo 가 있는 역할은 삭제를 막는다(지우면 검사 오류가 생김). 펼침 상태는 여기서 든다 —
 * 「+ 역할」로 더한 줄을 펼친 채 보이려고.
 */
export function RolesSection({ yaml, readOnly, projectKey, onChange }: {
  yaml: string
  readOnly: boolean
  projectKey: string
  onChange: (yaml: string) => void
}) {
  const roles = useMemo(() => readRoles(yaml), [yaml])
  // 사용처 계산은 YAML 전체를 훑으므로 yaml 이 바뀔 때만 한 번 다시 한다(모든 줄이 나눠 쓴다)
  const usages = useMemo(() => roleUsages(yaml), [yaml])
  const members = useProjectMembers(projectKey)
  const [openKeys, setOpenKeys] = useState<Set<string>>(new Set())
  // 서버와 같이 username 은 대소문자 구분 없이 맞춘다 — YAML 에 「Alice」로 적혀 있어도 구성원 이름을 보여 준다
  const displayName = (username: string) => members.data?.find((m) => sameUsername(m.username, username))?.name ?? username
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
  return (
    <DrawerSection
      title="역할"
      action={<Button type="button" variant="ghost" size="sm" className="h-6 px-1.5 text-xs pointer-coarse:h-10" disabled={readOnly} onClick={add}>+ 역할</Button>}
    >
      <div className="space-y-2">
        {roles.map((role) => (
          <RoleRow
            key={role.key} role={role} usage={usages.get(role.key) ?? NO_USAGE} yaml={yaml} readOnly={readOnly} projectKey={projectKey}
            open={openKeys.has(role.key)} onOpenChange={(o) => setOpen(role.key, o)} onChange={onChange} displayName={displayName}
          />
        ))}
      </div>
    </DrawerSection>
  )
}
