import { useId, useMemo } from 'react'

import { Button } from '@/components/ui/button'
import { DisabledReasonTooltip } from '@/components/ui/disabled-reason-tooltip'
import { useIssueTypes } from '@/hooks/queries/useIssueTypes'
import type { WorkflowProblem } from '@/lib/workflows'

import { CollapsibleRow } from './CollapsibleRow'
import { type DrawerFocus, nodeLabel, shiftAfterRemove, swapOpen, worstLevel } from './drawerModel'
import { DrawerSection } from './DrawerShell'
import { FieldProblems } from './FieldProblems'
import {
  addStartStep, type GraphNode, moveStartStep, readStartSteps, REFUSE_LABELS_LOADING, REFUSE_NO_ROLE_OR_LABEL, REFUSE_NO_TARGET, removeStartStep, type StartStep, type StartStepPatch, updateStartStep, type WorkflowGraph,
} from './graphYaml'
import { LabeledSelect } from './LabeledSelect'
import { MoveButtons } from './MoveButtons'
import { WORKING_TYPES } from './nodeFields'
import { useRowFocus } from './rowFocus'
import { canonicalName, issueTypeOptions, type NameOption, normName } from './triggerOptions'
import { useAutoOpen } from './useAutoOpen'
import { useProjectLabelOptions } from './useProjectLabelOptions'
import { useStaleProblems } from './useStaleProblems'

/**
 * 시작 단계 「다음」 후보 — 서버가 start 도착으로 허락하는 노드(시작·끝 제외)만. 가상(질문 경로 줄임) 노드는 YAML 에 없는 키라 뺀다.
 * 결과 「다음」 후보(moveTargets)와 달리 끝 노드도 뺀다 — 시작하자마자 끝나는 흐름은 서버가 거절한다.
 */
function startTargets(graph: WorkflowGraph): GraphNode[] {
  return graph.nodes.filter((n) => !n.virtual && n.type !== 'start' && n.type !== 'end')
}

/** 아직 쓰지 않은 첫 항목, 모두 쓰였으면 첫 항목(없으면 undefined) — 새 줄의 역할·라벨 고르기가 함께 쓴다. */
function firstUnused<T>(items: readonly T[], isUsed: (item: T) => boolean): T | undefined {
  return items.find((item) => !isUsed(item)) ?? items[0]
}

/**
 * 「+ 조건」이 새 줄에 넣을 역할 — 이미 시작 단계 줄이 쓰는 역할을 빼고 선언 순서상 첫 역할을 고른다.
 * 위에서 첫 맞는 줄이 이기므로 이미 있는 역할로 새 줄을 만들면 고치기 전까지 효과 없는 중복 줄이 된다(WP-2179 라이브 검증).
 * 모든 역할이 이미 쓰였으면 첫 역할로 돌아간다. 역할이 없으면 라벨을 고를 수 있도록 undefined 를 돌려준다.
 */
function nextStartRole(roles: readonly { key: string }[], steps: readonly StartStep[]): string | undefined {
  const used = new Set(steps.map((s) => s.role).filter((r): r is string => r !== undefined))
  return firstUnused(roles, (r) => used.has(r.key))?.key
}

/** 역할이 없을 때 쓸 라벨 — 대소문자와 공백을 무시해 아직 없는 것을 고르고, 모두 쓰였으면 첫 라벨을 고른다. */
function nextStartLabel(labels: readonly NameOption[], steps: readonly StartStep[]): string | undefined {
  const used = new Set(steps.flatMap((s) => s.issueLabel === undefined ? [] : [normName(s.issueLabel)]))
  return firstUnused(labels, (label) => used.has(normName(label.value)))?.value
}

/** 조건 종류별 줄 제목·지우기 단추 이름 — 이름은 목록 이름으로 맞춘 현재 값(역할은 표시 이름). */
const KIND_TEXT: Record<Exclude<StartStep['kind'], 'other'>, { title: (name: string) => string; remove: (name: string) => string }> = {
  role: { title: (n) => `담당이 ${n}이면`, remove: (n) => `${n} 조건 지우기` },
  type: { title: (n) => `유형이 ${n}이면`, remove: (n) => `${n} 유형 조건 지우기` },
  label: { title: (n) => `라벨이 ${n}이면`, remove: (n) => `${n} 라벨 조건 지우기` },
}

/** 조건 종류 → 그 값을 고치는 패치 칸(종류를 바꿀 때 새 종류의 첫 값을 넣는 곳). */
const KIND_FIELD = { role: 'role', type: 'issueType', label: 'issueLabel' } as const satisfies Record<keyof typeof KIND_TEXT, keyof StartStepPatch>

/** 고르기 칸이 준 글이 고칠 수 있는 조건 종류인지(그 밖의 글은 무시한다). */
function isEditableKind(kind: string): kind is keyof typeof KIND_FIELD {
  return Object.hasOwn(KIND_FIELD, kind)
}

/**
 * 시작 단계 한 줄 — 담당·유형·라벨과 도착 노드를 보여 주고, 펼치면 조건과 도착 노드를 고른다.
 * 목록 밖의 이름도 현재 값으로 보여 줘서 다른 칸을 고칠 때 기존 참조가 바뀌지 않게 한다.
 */
function StartStepRow({ step, count, graph, targets, types, labels, readOnly, open, onOpenChange, problems, onUpdate, onMove, onRemove, focusDir, focusHead, onFocused }: {
  step: StartStep
  /** 전체 줄 수 — 끝 줄 「아래로」를 끈다 */
  count: number
  graph: WorkflowGraph
  targets: GraphNode[]
  /** 프로젝트 이슈 유형 고르기 항목(유형 조건 값) */
  types: NameOption[]
  /** 프로젝트 라벨 고르기 항목(라벨 조건 값) */
  labels: NameOption[]
  readOnly: boolean
  open: boolean
  onOpenChange: (open: boolean) => void
  /** 이 줄 범위의 검사 문제 — 펼친 안에 보인다 */
  problems: WorkflowProblem[]
  onUpdate: (patch: StartStepPatch) => void
  onMove: (dir: -1 | 1) => void
  onRemove: () => void
  /** 옮긴 뒤 이 줄의 단추가 받을 초점 방향·삭제 뒤 머리 초점(WP-2194) */
  focusDir?: -1 | 1
  focusHead?: boolean
  onFocused: () => void
}) {
  const id = useId()
  const role = step.role === undefined ? undefined : graph.roles.find((r) => r.key === step.role)
  const roleName = step.role === undefined ? undefined : (role?.name ?? step.role)
  const target = graph.nodes.find((n) => n.key === step.to)
  // 대소문자·공백이 다른 프로젝트 라벨은 목록 이름으로 보여 주고, YAML 값은 사용자가 고치기 전까지 유지한다.
  const typeName = canonicalName(types, step.issueType)
  const labelName = canonicalName(labels, step.issueLabel)
  // 종류별 이름(종류는 role → type → label 우선으로 정해져, 그 종류의 이름은 늘 있다). 모르는 조건은 순번으로 부른다.
  const kindName = { role: roleName, type: typeName, label: labelName }
  const known = step.kind === 'other' ? undefined : step.kind
  const name = known === undefined ? undefined : kindName[known]
  const fallbackTitle = `조건 ${step.index + 1}`
  const title = known !== undefined && name !== undefined ? KIND_TEXT[known].title(name) : fallbackTitle
  const removeLabel = known !== undefined && name !== undefined ? KIND_TEXT[known].remove(name) : `${fallbackTitle} 지우기`
  return (
    <CollapsibleRow
      title={title}
      plainTitle
      titleSuffix={step.to ? <>→ <strong className="font-semibold">{nodeLabel(target, step.to)}</strong></> : undefined}
      problemLevel={worstLevel(problems)}
      open={open}
      onOpenChange={onOpenChange}
      onRemove={onRemove}
      removeLabel={removeLabel}
      removeDisabled={readOnly}
      focusHead={focusHead}
      onFocused={onFocused}
    >
      <div className="grid grid-cols-2 gap-x-2 gap-y-2">
        {step.kind !== 'other' && (
          <LabeledSelect
            id={id + '-kind'}
            label="조건"
            value={step.kind}
            // 바꿀 값이 없는 조건은 선택을 막는다. 현재 조건은 목록이 비어도 그대로 보인다.
            options={[
              { value: 'role', label: '담당', disabled: step.kind !== 'role' && graph.roles.length === 0 },
              { value: 'type', label: '유형', disabled: step.kind !== 'type' && types.length === 0 },
              { value: 'label', label: '라벨', disabled: step.kind !== 'label' && labels.length === 0 },
            ]}
            fallbackLabel={step.kind}
            disabled={readOnly}
            onChange={(kind) => {
              if (kind === step.kind || !isEditableKind(kind)) return
              // 종류를 바꾸면 새 종류의 첫 값을 써서 빈 조건이 생기지 않게 한다(첫 값이 없으면 그대로 둔다).
              const first = { role: graph.roles[0]?.key, type: types[0]?.value, label: labels[0]?.value }[kind]
              if (first !== undefined) onUpdate({ [KIND_FIELD[kind]]: first })
            }}
          />
        )}
        {step.kind === 'type' && (
          <LabeledSelect
            id={id + '-type'}
            label="유형"
            value={typeName}
            options={types}
            fallbackLabel={typeName}
            disabled={readOnly}
            onChange={(issueType) => onUpdate({ issueType })}
          />
        )}
        {step.kind === 'label' && (
          <LabeledSelect
            id={id + '-label'}
            label="라벨"
            value={labelName}
            options={labels}
            fallbackLabel={labelName}
            disabled={readOnly}
            onChange={(issueLabel) => onUpdate({ issueLabel })}
          />
        )}
        {step.kind === 'role' && (
          <LabeledSelect
            id={id + '-role'}
            label="담당"
            value={step.role}
            options={graph.roles.map((r) => ({ value: r.key, label: r.name ?? r.key }))}
            fallbackLabel={roleName}
            disabled={readOnly}
            onChange={(role) => onUpdate({ role })}
          />
        )}
        <LabeledSelect
          id={id + '-to'}
          label="다음"
          value={step.to}
          options={targets.map((t) => ({ value: t.key, label: nodeLabel(t, t.key) }))}
          fallbackLabel={step.to ? nodeLabel(target, step.to) : '선택'}
          disabled={readOnly}
          onChange={(to) => onUpdate({ to })}
        />
      </div>
      {/* 평가 순서(위에서 아래로 첫 맞는 조건)를 바꾸는 단추 — 첫 줄 위로·끝 줄 아래로는 꺼진다 */}
      <div className="flex gap-2">
        <MoveButtons index={step.index} count={count} readOnly={readOnly} size="sm" onMove={onMove} focusDir={focusDir} onFocused={onFocused} />
      </div>
      <FieldProblems problems={problems} />
    </CollapsibleRow>
  )
}

/**
 * 시작 노드 서랍의 「시작 단계」 절(WP-2179) — YAML 최상위 `start` 를 줄로 보이고 고친다.
 * 서버는 위에서 아래로 보며 처음 맞는 담당 역할·유형·라벨의 줄로 시작하므로 줄 순서가 뜻을 가진다(위로·아래로).
 * 마지막 고정 줄 「그 밖이면 → 시작하지 않음」은 맞는 줄이 없을 때의 동작을 보여 줄 뿐 고칠 수 없다.
 * 줄은 순번(index)으로 그리고 펼침도 순번으로 든다 — 옮기기·지우기 때 펼침 순번을 함께 옮겨 펼친 줄이 내용을 따라가게 한다.
 * 검사 문제: 줄 순번(startIndex)이 맞으면 그 줄 안(새로 생기면 펼친다), 아니면(START_CONDITIONS_EMPTY 등) 절 머리 아래.
 */
export function StartStepsSection({ yaml, graph, projectKey, readOnly, onChange, problems, focus }: {
  yaml: string
  graph: WorkflowGraph
  /** 유형·라벨 조건의 후보를 읽을 프로젝트. 목록을 읽기 전에도 현재 값은 보인다. */
  projectKey: string
  readOnly: boolean
  onChange: (yaml: string) => void
  /** 시작 단계 칸(field 'startSteps')의 검사 문제 */
  problems: { problem: WorkflowProblem; startIndex?: number }[]
  focus?: DrawerFocus
}) {
  // 같은 YAML 의 재렌더(펼침·호버 등)에서는 다시 파싱하지 않는다
  const steps = useMemo(() => readStartSteps(yaml), [yaml])
  const targets = startTargets(graph)
  const issueTypes = useIssueTypes(projectKey).data
  const types = useMemo(() => issueTypeOptions(issueTypes), [issueTypes])
  const { labels, isLoading: labelsLoading } = useProjectLabelOptions(projectKey)
  const inRange = (i: number | undefined): i is number => i !== undefined && i >= 0 && i < steps.length
  // 옮기기·지우기 직후 옛 순번 문제를 숨긴다(트리거 절과 공용)
  const { shown, hideCurrentProblems } = useStaleProblems(yaml, problems, (p) => p.startIndex !== undefined)
  const stepCount = steps.length
  const problemIndexes = useMemo(
    () => shown.map((p) => p.startIndex).filter((i): i is number => i !== undefined && i >= 0 && i < stepCount),
    [shown, stepCount],
  )

  // 펼친 줄 순번 — 검사 문제로 연 줄·문제가 걸린 줄은 접혀 있으면 문제가 안 보이므로 처음부터 펼치고,
  // 서랍이 열린 뒤 새로 문제가 생긴 줄과 열린 서랍에서 다시 고른 focus 줄(범위 안일 때)도 펼친다(useAutoOpen)
  const { open: openSet, setOpen, setOpenSet } = useAutoOpen<number>({
    initial: () => [...problemIndexes, ...(inRange(focus?.startIndex) ? [focus.startIndex] : [])],
    problemKeys: problemIndexes,
    focusNonce: focus?.nonce,
    focusKey: focus?.startIndex,
    onFocusChange: (openKey) => {
      if (inRange(focus?.startIndex)) openKey(focus.startIndex)
    },
  })

  // 옮기기·지우기 뒤 키보드 초점 배선(WP-2194) — 초점을 언제 이행·버리는지는 useRowFocus(rowFocus.ts) 설명을 따른다
  const { addRef, rowFocus, afterMove, afterRemove } = useRowFocus(yaml)

  // 담당 역할이 없어도 프로젝트 라벨이 있으면 라벨 조건으로 새 줄을 만들 수 있다.
  const label = graph.roles.length === 0 ? nextStartLabel(labels, steps) : undefined
  const defaultCondition = nextStartRole(graph.roles, steps) ?? (label === undefined ? undefined : { issueLabel: label })
  // 새 조건의 기본 도착 — 첫 일하는 노드, 없으면 첫 후보
  const defaultTarget = targets.find((n) => WORKING_TYPES.has(n.type)) ?? targets[0]
  // 「+ 조건」이 막혔다면 쓸 조건 값이나 이어 갈 노드가 필요한 이유를 알린다. 역할이 없을 때 라벨 목록을 아직 읽는 중이면
  // 라벨이 없다고 단정하지 않고 읽는 중이라고 알린다(WP-2186 리뷰).
  const noCondition = labelsLoading ? REFUSE_LABELS_LOADING : REFUSE_NO_ROLE_OR_LABEL
  const addRefused = defaultCondition === undefined ? noCondition : !defaultTarget ? REFUSE_NO_TARGET : null
  // 줄 범위 밖(START_CONDITIONS_EMPTY·START_COUNT 등 목록 전체 문제)은 절 머리 아래에
  const loose = shown.filter((p) => !inRange(p.startIndex)).map((p) => p.problem)

  return (
    <DrawerSection
      title="시작 단계"
      action={
        <DisabledReasonTooltip reason={addRefused} label="+ 조건">
          <Button
            ref={addRef}
            type="button" variant="ghost" size="sm" className="pointer-coarse:h-10"
            disabled={readOnly || addRefused !== null}
            onClick={() => {
              if (defaultCondition === undefined || !defaultTarget) return
              // 새 줄은 펼친 채 시작한다 — 끝에 붙으므로 지금 줄 수가 새 줄의 순번
              setOpen(steps.length, true)
              onChange(addStartStep(yaml, defaultCondition, defaultTarget.key))
            }}
          >+ 조건</Button>
        </DisabledReasonTooltip>
      }
    >
      <FieldProblems problems={loose} />
      {steps.map((step) => (
        <StartStepRow
          key={step.index}
          step={step}
          count={steps.length}
          graph={graph}
          targets={targets}
          types={types}
          labels={labels}
          readOnly={readOnly}
          open={openSet.has(step.index)}
          onOpenChange={(open) => setOpen(step.index, open)}
          problems={shown.filter((p) => p.startIndex === step.index).map((p) => p.problem)}
          onUpdate={(patch) => onChange(updateStartStep(yaml, step.index, patch))}
          onMove={(dir) => {
            // 거절돼 YAML 이 그대로면 펼침·문제 표시를 건드리지 않는다
            const next = moveStartStep(yaml, step.index, dir)
            if (next === yaml) return
            setOpenSet((prev) => swapOpen(prev, step.index, step.index + dir))
            afterMove(step.index, dir, next)
            hideCurrentProblems()
            onChange(next)
          }}
          {...rowFocus(step.index)}
          onRemove={() => {
            const next = removeStartStep(yaml, step.index)
            if (next === yaml) return
            setOpenSet((prev) => shiftAfterRemove(prev, step.index))
            afterRemove(step.index, steps.length, next)
            hideCurrentProblems()
            onChange(next)
          }}
        />
      ))}
      {/* 맞는 조건이 없을 때의 동작 — 고칠 수 없는 고정 줄이라 점선 테두리로 구분하고 펼치지 않는다 */}
      <div className="flex min-h-10 items-center gap-1.5 rounded-md border border-dashed px-2">
        <span className="min-w-0 flex-1 truncate">그 밖이면</span>
        <span className="shrink-0 text-muted-foreground">→ 시작하지 않음</span>
      </div>
    </DrawerSection>
  )
}
