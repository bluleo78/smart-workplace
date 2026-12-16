import { useId, useMemo } from 'react'

import { Button } from '@/components/ui/button'
import { useIssueTypes } from '@/hooks/queries/useIssueTypes'
import { useProjectMembers } from '@/hooks/queries/useProjectMembers'
import { useProjectStatusList } from '@/hooks/queries/useProjectStatuses'
import { splitAssigneeSections } from '@/lib/assigneeSections'
import type { WorkflowProblem } from '@/lib/workflows'

import { CollapsibleRow } from './CollapsibleRow'
import { type DrawerFocus, shiftAfterRemove, worstLevel } from './drawerModel'
import { DrawerSection } from './DrawerShell'
import { FieldProblems } from './FieldProblems'
import {
  addTrigger, nextTriggerKind, readTriggers, removeTrigger, type SchedulePatch, type TriggerKind, triggerSummary, updateTrigger, updateTriggerSchedule,
  type WorkflowGraph, type WorkflowTrigger,
} from './graphYaml'
import { LabeledSelect } from './LabeledSelect'
import { ScheduleTriggerFields } from './ScheduleTriggerFields'
import { canonicalName, issueTypeOptions, type NameOption, plainOptions } from './triggerOptions'
import { useAutoOpen } from './useAutoOpen'
import { useProjectLabelOptions } from './useProjectLabelOptions'
import { useStaleProblems } from './useStaleProblems'

/** 종류 고르기 항목 — 문구는 접힌 줄 요약(triggerSummary)과 같다 */
const KIND_OPTIONS: { value: TriggerKind; label: string }[] = [
  { value: 'manual', label: '수동 시작' },
  { value: 'assigned', label: '담당 지정' },
  { value: 'issueCreated', label: '이슈 생성' },
  { value: 'labelAdded', label: '라벨 추가' },
  { value: 'statusChanged', label: '상태 변경' },
  { value: 'schedule', label: '일정' },
]

/** 「전체」 = 거르기 키 없음(값 ''). 필수 칸(라벨 추가·상태 변경)에는 넣지 않는다. */
const ALL_OPTION = { value: '', label: '전체' }

/**
 * 트리거 한 줄 — 접힌 머리 「종류 · 값」, 펼치면 「트리거」 고르기(여섯 종류, 스펙 문구)와 종류별 거르기 칸.
 * 거르기 칸은 프로젝트의 이름 목록에서 고르고, 목록에 없는 값(지워진 라벨·사람이 쓴 이름)도 지금 값으로 보이게 LabeledSelect 가 한 항목을 더한다.
 * 일정(WP-2185)은 거르기 대신 주기·시각·요일과 만들 이슈 양식 칸(ScheduleTriggerFields)을 보인다.
 */
function TriggerRow({ trigger, graph, types, labels, statuses, members, projectKey, readOnly, open, onOpenChange, problems, onChange, onScheduleChange, onRemove }: {
  trigger: WorkflowTrigger
  graph: WorkflowGraph
  types: NameOption[]
  labels: NameOption[]
  statuses: NameOption[]
  /** 일정 트리거 담당자 후보(WP-2185) */
  members: NameOption[]
  /** 일정 트리거 부모 칸 예시에 쓰는 프로젝트 키 */
  projectKey: string
  readOnly: boolean
  open: boolean
  onOpenChange: (open: boolean) => void
  problems: WorkflowProblem[]
  /** 거르기 값은 '' 이면 「전체」(키 삭제) */
  onChange: (patch: { kind?: TriggerKind; role?: string | null; type?: string | null; label?: string | null; status?: string | null }) => void
  /** 일정 칸 고치기(WP-2185) */
  onScheduleChange: (patch: SchedulePatch) => void
  onRemove: () => void
}) {
  const id = useId()
  // 요약은 프로젝트 이름으로 맞춘 값으로 — 코드·다른 대소문자로 적혀 있어도 화면 이름으로 보인다
  const shown: WorkflowTrigger = {
    ...trigger,
    type: canonicalName(types, trigger.type),
    label: canonicalName(labels, trigger.label),
    status: canonicalName(statuses, trigger.status),
  }
  const roleName = (key: string) => graph.roles.find((r) => r.key === key)?.name ?? key
  const summary = triggerSummary(shown, roleName)
  // 일정은 만들 이슈의 유형이 필수라 바꿀 때 프로젝트 첫 유형으로 채운다 — 유형 목록이 아직 오지 않았으면 유형 없이 바뀌어 저장되므로
  // 목록이 올 때까지 「일정」을 고를 수 없게 둔다(WP-2185 리뷰 후속). 이미 일정인 줄은 그대로 보인다.
  const kindOptions = KIND_OPTIONS.map((o) => (o.value === 'schedule' && types.length === 0 && trigger.kind !== 'schedule' ? { ...o, disabled: true } : o))
  const patchFilter = (key: 'role' | 'type' | 'label' | 'status') => (value: string) => onChange({ [key]: value === '' ? null : value })
  const filterSelect = (key: 'role' | 'type' | 'label' | 'status', label: string, options: NameOption[], value: string | undefined, all: boolean) => (
    <LabeledSelect
      id={`${id}-${key}`}
      label={label}
      value={value ?? ''}
      options={[...(all ? [ALL_OPTION] : []), ...options.map((o) => ({ value: o.value, label: o.label }))]}
      fallbackLabel={value ? (key === 'role' ? roleName(value) : value) : '선택'}
      disabled={readOnly}
      onChange={patchFilter(key)}
    />
  )
  return (
    <CollapsibleRow
      title={summary}
      plainTitle
      problemLevel={worstLevel(problems)}
      open={open}
      onOpenChange={onOpenChange}
      onRemove={onRemove}
      removeLabel={`${summary} 트리거 지우기`}
      removeDisabled={readOnly}
    >
      <div className="grid grid-cols-2 gap-x-2 gap-y-2">
        <LabeledSelect
          id={id + '-kind'}
          label="트리거"
          value={trigger.kind}
          options={kindOptions}
          fallbackLabel={trigger.kind}
          disabled={readOnly}
          onChange={(kind) => onChange({ kind: kind as TriggerKind })}
        />
        {trigger.kind === 'assigned' && filterSelect('role', '담당 역할', graph.roles.map((r) => ({ value: r.key, label: r.name ?? r.key })), trigger.role, true)}
        {trigger.kind === 'issueCreated' && filterSelect('type', '유형', types, shown.type, true)}
        {trigger.kind === 'issueCreated' && filterSelect('label', '라벨', labels, shown.label, true)}
        {trigger.kind === 'labelAdded' && filterSelect('label', '라벨', labels, shown.label, false)}
        {trigger.kind === 'statusChanged' && filterSelect('status', '상태', statuses, shown.status, false)}
        {trigger.kind === 'schedule' && (
          <ScheduleTriggerFields
            schedule={trigger.schedule ?? { daysOfWeek: [], issueTemplate: {} }}
            projectKey={projectKey}
            types={types}
            members={members}
            readOnly={readOnly}
            onChange={onScheduleChange}
          />
        )}
      </div>
      <FieldProblems problems={problems} />
    </CollapsibleRow>
  )
}

/**
 * 시작 노드 서랍의 「트리거」 절(WP-2182) — YAML 최상위 `triggers` 를 줄로 보이고 고친다.
 * 트리거는 워크플로우를 시작하는 사건이다(수동 시작·담당 지정·이슈 생성·라벨 추가·상태 변경). 줄 순서는 뜻이 없어 옮기기 단추는 없다.
 * 키가 없는 정의는 기본 둘(수동 시작·담당 지정)로 읽혀 보이고, 처음 고치는 순간 기본 둘이 YAML 에 적힌 뒤 고쳐진다(graphYaml).
 * 줄은 순번(index)으로 그리고 펼침도 순번으로 든다 — 지우면 펼침 순번을 당겨 펼친 줄이 내용을 따라가게 한다.
 * 검사 문제: 줄 순번(triggerIndex)이 맞으면 그 줄 안(새로 생기면 펼친다), 아니면(START_TRIGGERS_EMPTY 등) 절 머리 아래.
 */
export function StartTriggersSection({ yaml, graph, projectKey, readOnly, onChange, problems, focus }: {
  yaml: string
  graph: WorkflowGraph
  /** 유형·라벨·상태 이름을 읽을 프로젝트 — 없으면 목록이 비어 현재 값만 보인다 */
  projectKey: string
  readOnly: boolean
  onChange: (yaml: string) => void
  /** 트리거 칸(field 'triggers')의 검사 문제 */
  problems: { problem: WorkflowProblem; triggerIndex?: number }[]
  focus?: DrawerFocus
}) {
  const { triggers } = useMemo(() => readTriggers(yaml), [yaml])
  const issueTypes = useIssueTypes(projectKey).data
  const statusList = useProjectStatusList(projectKey)
  const memberList = useProjectMembers(projectKey).data
  const types = useMemo(() => issueTypeOptions(issueTypes), [issueTypes])
  const { labels } = useProjectLabelOptions(projectKey)
  const statuses = useMemo(() => plainOptions(statusList.map((s) => s.name)), [statusList])
  // 일정 이슈 담당자 후보 — YAML 에는 username 을, 고르기에는 이름을 보인다. 사람 → AI · 그룹 → AI · 그룹 없음 구역 순으로 펴고
  // 구역 머리를 optgroup 으로 보인다(WP-2918) — 그래서 이름에 「(AI)」를 붙이지 않는다(머리가 AI 임을 알려 준다).
  const members = useMemo<NameOption[]>(
    () => splitAssigneeSections(memberList ?? []).flatMap((section) =>
      section.members.map((m) => ({ value: m.username, label: m.name, group: section.heading, groupKey: section.key })),
    ),
    [memberList],
  )

  // 지우기 직후 옛 순번 문제를 숨긴다(시작 단계 절과 공용). 줄 위치도 옛 YAML 기준이라 지운 뒤에는 순번을 못 구할 수 있어,
  // 절 단위 문제(START_TRIGGERS_EMPTY)를 뺀 트리거 문제는 모두 줄에 묶인 것으로 본다 — 다음 검사 결과가 오기 전까지 밀린 줄에 잘못 붙지 않게
  const { shown: shownProblems, hideCurrentProblems } = useStaleProblems(yaml, problems, (p) => p.triggerIndex !== undefined || p.problem.code !== 'START_TRIGGERS_EMPTY')
  const indexes = useMemo(() => new Set(triggers.map((t) => t.index)), [triggers])
  const inRange = (i: number | undefined): i is number => i !== undefined && indexes.has(i)
  const problemIndexes = useMemo(() => shownProblems.map((p) => p.triggerIndex).filter((i): i is number => i !== undefined && indexes.has(i)), [shownProblems, indexes])
  // 펼친 줄 — 문제가 걸린 줄·focus 로 고른 줄은 처음부터 펼치고, 새로 문제가 생긴 줄·다시 고른 focus 줄도 펼친다(useAutoOpen)
  const { open: openSet, setOpen, setOpenSet } = useAutoOpen<number>({
    initial: () => [...problemIndexes, ...(inRange(focus?.triggerIndex) ? [focus.triggerIndex] : [])],
    problemKeys: problemIndexes,
    focusNonce: focus?.nonce,
    focusKey: focus?.triggerIndex,
    onFocusChange: (openKey) => {
      if (inRange(focus?.triggerIndex)) openKey(focus.triggerIndex)
    },
  })
  const loose = shownProblems.filter((p) => !inRange(p.triggerIndex)).map((p) => p.problem)

  return (
    <DrawerSection
      title="트리거"
      action={
        <Button
          type="button" variant="ghost" size="sm" className="pointer-coarse:h-10"
          disabled={readOnly}
          onClick={() => {
            // 새 줄은 펼친 채 시작한다 — 끝에 붙으므로 마지막 줄 다음 순번
            setOpen((triggers.at(-1)?.index ?? -1) + 1, true)
            onChange(addTrigger(yaml, nextTriggerKind(triggers)))
          }}
        >+ 트리거</Button>
      }
    >
      <FieldProblems problems={loose} />
      {triggers.map((t) => (
        <TriggerRow
          key={t.index}
          trigger={t}
          graph={graph}
          types={types}
          labels={labels}
          statuses={statuses}
          members={members}
          projectKey={projectKey}
          readOnly={readOnly}
          open={openSet.has(t.index)}
          onOpenChange={(open) => setOpen(t.index, open)}
          problems={shownProblems.filter((p) => p.triggerIndex === t.index).map((p) => p.problem)}
          onChange={(patch) => {
            let next = updateTrigger(yaml, t.index, patch)
            // 일정으로 바꾸면 만들 이슈의 유형을 프로젝트 첫 유형으로 채운다(유형은 필수 — 프로젝트마다 달라 YAML 편집 함수가 모른다)
            if (patch.kind === 'schedule' && t.kind !== 'schedule' && types.length > 0) next = updateTriggerSchedule(next, t.index, { type: types[0].value })
            onChange(next)
          }}
          onScheduleChange={(patch) => onChange(updateTriggerSchedule(yaml, t.index, patch))}
          onRemove={() => {
            const next = removeTrigger(yaml, t.index)
            if (next === yaml) return
            setOpenSet((prev) => shiftAfterRemove(prev, t.index))
            hideCurrentProblems()
            onChange(next)
          }}
        />
      ))}
    </DrawerSection>
  )
}
