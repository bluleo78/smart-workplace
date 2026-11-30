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
  addStartStep, type GraphNode, moveStartStep, readStartSteps, REFUSE_NO_ROLE, REFUSE_NO_TARGET, removeStartStep, type StartStep, updateStartStep, type WorkflowGraph,
} from './graphYaml'
import { LabeledSelect } from './LabeledSelect'
import { MoveButtons } from './MoveButtons'
import { WORKING_TYPES } from './nodeFields'
import { useRowFocus } from './rowFocus'
import { canonicalName, issueTypeOptions, type NameOption } from './triggerOptions'
import { useAutoOpen } from './useAutoOpen'
import { useStaleProblems } from './useStaleProblems'

/**
 * 시작 단계 「다음」 후보 — 서버가 start 도착으로 허락하는 노드(시작·끝 제외)만. 가상(질문 경로 줄임) 노드는 YAML 에 없는 키라 뺀다.
 * 결과 「다음」 후보(moveTargets)와 달리 끝 노드도 뺀다 — 시작하자마자 끝나는 흐름은 서버가 거절한다.
 */
function startTargets(graph: WorkflowGraph): GraphNode[] {
  return graph.nodes.filter((n) => !n.virtual && n.type !== 'start' && n.type !== 'end')
}

/**
 * 「+ 조건」이 새 줄에 넣을 역할 — 이미 시작 단계 줄이 쓰는 역할을 빼고 선언 순서상 첫 역할을 고른다.
 * 위에서 첫 맞는 줄이 이기므로 이미 있는 역할로 새 줄을 만들면 고치기 전까지 효과 없는 중복 줄이 된다(WP-2179 라이브 검증).
 * 모든 역할이 이미 쓰였으면 첫 역할로 돌아간다(역할이 없으면 undefined — 단추는 꺼져 있다).
 */
function nextStartRole(roles: readonly { key: string }[], steps: readonly StartStep[]): string | undefined {
  const used = new Set(steps.map((s) => s.role).filter((r): r is string => r !== undefined))
  return (roles.find((r) => !used.has(r.key)) ?? roles[0])?.key
}

/**
 * 시작 단계 한 줄(WP-2179) — 접힌 머리 「담당이 <역할>이면 → <노드 굵게>」(역할 없는 조건은 「조건 N → <노드>」), 펼치면
 * 「담당」 역할(역할 조건만)·「다음」 노드·「위로」「아래로」. 목록에 없는 값(roles 에 없는 역할·없는 노드)도 지금 값으로 보이게
 * select 에 한 항목으로 더한다 — 그러지 않으면 다른 값이 보이고, 다른 칸을 고칠 때 엉뚱한 값이 써질 수 있다.
 */
function StartStepRow({ step, count, graph, targets, types, readOnly, open, onOpenChange, problems, onUpdate, onMove, onRemove, focusDir, focusHead, onFocused }: {
  step: StartStep
  /** 전체 줄 수 — 끝 줄 「아래로」를 끈다 */
  count: number
  graph: WorkflowGraph
  targets: GraphNode[]
  /** 프로젝트 이슈 유형 고르기 항목(유형 조건 값) */
  types: NameOption[]
  readOnly: boolean
  open: boolean
  onOpenChange: (open: boolean) => void
  /** 이 줄 범위의 검사 문제 — 펼친 안에 보인다 */
  problems: WorkflowProblem[]
  onUpdate: (patch: { role?: string; issueType?: string; to?: string }) => void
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
  // 유형 조건은 프로젝트 유형 화면 이름으로 보인다(코드·다른 대소문자로 적혀 있어도) — 목록에 없으면 적힌 그대로
  const typeName = step.issueType === undefined ? undefined : canonicalName(types, step.issueType)
  const title = roleName !== undefined ? `담당이 ${roleName}이면` : typeName !== undefined ? `유형이 ${typeName}이면` : `조건 ${step.index + 1}`
  return (
    <CollapsibleRow
      title={title}
      plainTitle
      titleSuffix={step.to ? <>→ <strong className="font-semibold">{nodeLabel(target, step.to)}</strong></> : undefined}
      problemLevel={worstLevel(problems)}
      open={open}
      onOpenChange={onOpenChange}
      onRemove={onRemove}
      removeLabel={roleName !== undefined ? `${roleName} 조건 지우기` : typeName !== undefined ? `${typeName} 유형 조건 지우기` : `${title} 지우기`}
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
            // 바꿀 값이 없는 쪽(유형 목록을 읽는 중이거나 비었음·역할 없음)은 고를 수 없게 끈다 — 골라도 조용히 되돌아가지 않게
            options={[
              { value: 'role', label: '담당', disabled: step.kind !== 'role' && graph.roles.length === 0 },
              { value: 'type', label: '유형', disabled: step.kind !== 'type' && types.length === 0 },
            ]}
            fallbackLabel={step.kind}
            disabled={readOnly}
            onChange={(kind) => {
              if (kind === step.kind) return
              // 담당 ↔ 유형 — 새 조건의 첫 값으로 바꾼다(값이 없는 쪽이면 조건을 바꾸지 않는다)
              if (kind === 'type') { if (types[0]) onUpdate({ issueType: types[0].value }) }
              else if (graph.roles[0]) onUpdate({ role: graph.roles[0].key })
            }}
          />
        )}
        {step.kind === 'type' && (
          <LabeledSelect
            id={id + '-type'}
            label="유형"
            value={typeName}
            options={types.map((t) => ({ value: t.value, label: t.label }))}
            fallbackLabel={typeName}
            disabled={readOnly}
            onChange={(issueType) => onUpdate({ issueType })}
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
 * 서버는 위에서 아래로 보며 처음 맞는 담당 역할의 줄로 시작하므로 줄 순서가 뜻을 가진다(위로·아래로).
 * 마지막 고정 줄 「그 밖이면 → 시작하지 않음」은 맞는 줄이 없을 때의 동작을 보여 줄 뿐 고칠 수 없다.
 * 줄은 순번(index)으로 그리고 펼침도 순번으로 든다 — 옮기기·지우기 때 펼침 순번을 함께 옮겨 펼친 줄이 내용을 따라가게 한다.
 * 검사 문제: 줄 순번(startIndex)이 맞으면 그 줄 안(새로 생기면 펼친다), 아니면(START_CONDITIONS_EMPTY 등) 절 머리 아래.
 */
export function StartStepsSection({ yaml, graph, projectKey, readOnly, onChange, problems, focus }: {
  yaml: string
  graph: WorkflowGraph
  /** 유형 조건 값 목록을 읽을 프로젝트(WP-2182) — 없으면 목록이 비어 현재 값만 보인다 */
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

  const noRole = graph.roles.length === 0
  // 새 조건의 기본 도착 — 첫 일하는 노드, 없으면 첫 후보
  const defaultTarget = targets.find((n) => WORKING_TYPES.has(n.type)) ?? targets[0]
  // 「+ 조건」이 막힌 이유 — 역할이 없을 때, 이어 갈 노드가 없을 때 늘 알린다
  const addRefused = noRole ? REFUSE_NO_ROLE : !defaultTarget ? REFUSE_NO_TARGET : null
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
            disabled={readOnly || noRole || !defaultTarget}
            onClick={() => {
              const role = nextStartRole(graph.roles, steps)
              if (role === undefined || !defaultTarget) return
              // 새 줄은 펼친 채 시작한다 — 끝에 붙으므로 지금 줄 수가 새 줄의 순번
              setOpen(steps.length, true)
              onChange(addStartStep(yaml, role, defaultTarget.key))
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
