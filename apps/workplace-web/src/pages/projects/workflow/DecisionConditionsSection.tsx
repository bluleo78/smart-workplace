import { Trash2 } from 'lucide-react'
import { useMemo, useState } from 'react'

import { Button } from '@/components/ui/button'
import { DisabledReasonTooltip } from '@/components/ui/disabled-reason-tooltip'
import { Input } from '@/components/ui/input'
import { COMPARE_VALUE_KIND, resolveContextOutput } from '@/lib/branchConditionText'
import { subjectParticle } from '@/lib/utils'
import type { WorkflowProblem } from '@/lib/workflows'

import { type AncestorOutput, ancestorOutputs, compareOptions, conditionSentence } from './branchConditions'
import { CollapsibleRow } from './CollapsibleRow'
import { decisionNeedsYaml, type DrawerFocus, moveTargets, nodeLabel, shiftAfterRemove, swapOpen, worstLevel } from './drawerModel'
import { DrawerSection, YamlFixButton } from './DrawerShell'
import { FieldProblems } from './FieldProblems'
import {
  addDecisionCondition, type BranchCondition, type CompareKey, type ContextBranchCondition, moveDecisionCondition, readDecisionConditions, REFUSE_NO_ANCESTOR_OUTPUT, REFUSE_NO_TARGET, removeDecisionCondition,
  setDecisionDefaultTo, updateDecisionCondition, type WorkflowGraph,
} from './graphYaml'
import { MoveButtons } from './MoveButtons'
import { useRowFocus } from './rowFocus'
import { useAutoOpen } from './useAutoOpen'
import { workflowSelectClass } from './WorkflowVersions'

type ConditionValue = string | number | boolean

/** 조건 첫 칸이 가리키는 출력의 화면 정보 — 후보에 없는 옛 참조도 노드·출력 이름을 찾아 보인다(없으면 키). */
type OutputInfo = Pick<AncestorOutput, 'nodeName' | 'outputName' | 'type' | 'options'>

/**
 * 조건의 context(`<노드키>.<출력키>`)를 화면 정보로 — 후보(조상 출력)에 있으면 그것, 없으면 그래프에서 노드·출력을 찾는다.
 * 분기 앞이 아닌 노드를 가리키는 옛 YAML 도 지금 값으로 보이게 한다(유형을 모르면 빈 유형 — 「같으면」 한 가지).
 */
function outputInfo(graph: WorkflowGraph, candidates: AncestorOutput[], context: string): OutputInfo {
  const found = candidates.find((c) => c.context === context)
  if (found) return found
  // 출력 이름·유형은 간선 라벨과 같은 조회 규칙(resolveContextOutput)으로 — 찾은 출력의 선택 항목은 따로 든다
  const findOutput = (nodeKey: string, outputKey: string) => graph.nodes.find((n) => n.key === nodeKey)?.outputs?.find((o) => o.key === outputKey)
  const resolved = resolveContextOutput(context, findOutput)
  const node = graph.nodes.find((n) => n.key === resolved.nodeKey)
  const output = findOutput(resolved.nodeKey, resolved.outputKey)
  return {
    nodeName: node?.name || resolved.nodeKey,
    outputName: resolved.outputName,
    type: resolved.outputType,
    ...(output?.options ? { options: output.options } : {}),
  }
}

/**
 * 출력 유형의 첫 비교와 기본값 — 새 조건·출력을 바꿀 때 쓴다(설계 「새 조건 기본값」).
 * 선택은 첫 항목(없으면 빈 글), 체크박스·URL 은 비교가 정한 값, 숫자·텍스트는 빈 값.
 */
function firstCompare(type: string, options: string[] | undefined): { op: CompareKey; value: ConditionValue } {
  const first = compareOptions(type)[0]
  return { op: first.key, value: first.value ?? (type === 'choice' ? (options?.[0] ?? '') : '') }
}

/**
 * 비교를 바꿀 때 넘길 값 — 비교가 값을 정해 두면(체크박스·URL·비어 있으면) 그 값, 아니면 지금 값을 잇는다.
 * 비어 있으면(불리언)에서 다른 비교로 오면 빈 글로 시작한다 — 같은 유형 안의 값 비교끼리는 적은 값을 잃지 않게 한다.
 * 텍스트 출력이면 값을 늘 글로 잇는다 — YAML 에 `contains: 2026` 처럼 따옴표 없이 적힌 값은 수로 읽혀,
 * 그대로 같으면으로 옮기면 수 2026 이 되어 글 출력과 맞지 않았다(리뷰 후속, PR #1956).
 */
function valueForCompare(fixed: boolean | undefined, current: ContextBranchCondition, outputType: string): ConditionValue {
  if (fixed !== undefined) return fixed
  if (current.op === 'empty' || current.value === undefined || typeof current.value === 'boolean') return ''
  if (outputType === 'string') return String(current.value)
  // 숫자 출력이면 따옴표로 적힌 수(`equals: "5"`)를 수로 옮긴다 — 글 그대로 이상·미만으로 옮기면 수 비교가 맞지 않는다
  if (outputType === 'number' && typeof current.value === 'string') return numberInput(current.value)
  return current.value
}

/** 조건 값 입력 칸(숫자·글)의 크기 — 두 칸이 같은 자리에 번갈아 들어서 같게 둔다 */
const VALUE_INPUT_CLASS = 'h-8 w-28 min-w-0 pointer-coarse:h-10'

/** 숫자 칸의 입력을 YAML 값으로 — 수로 읽히면 수, 비었으면 빈 글, 그 밖은 글 그대로(검사기가 알린다 — 입력 중 상태를 막지 않는다). */
function numberInput(raw: string): ConditionValue {
  if (raw.trim() === '') return ''
  const n = Number(raw)
  return Number.isFinite(n) ? n : raw
}

/**
 * 숫자 조건 값 칸 — 입력 중인 글을 지역 상태로 든다. 입력마다 수로 써서 다시 글로 내리면 「0.0」이 「0」으로 되돌아가
 * 0.05 같은 소수를 칠 수 없었다(최종 리뷰). 수로 읽히는 글(또는 빈 칸)일 때만 YAML 에 쓰고, 바깥 값이 바뀌면
 * (다른 편집·되돌리기) 지금 글이 그 값을 뜻하지 않을 때만 바깥 값으로 맞춘다.
 */
function NumberValueInput({ label, value, disabled, onChange }: {
  label: string
  value: string
  disabled: boolean
  onChange: (value: ConditionValue) => void
}) {
  const [text, setText] = useState(value)
  // 마지막으로 본 바깥 값 — 렌더 중 비교해 바뀌었으면 맞춘다(effect 로 맞추면 한 번 옛 글이 보인다)
  const [seen, setSeen] = useState(value)
  if (seen !== value) {
    setSeen(value)
    if (String(numberInput(text)) !== value) setText(value)
  }
  return (
    <Input
      aria-label={label}
      type="number"
      className={VALUE_INPUT_CLASS}
      value={text}
      disabled={disabled}
      onChange={(event) => {
        const raw = event.target.value
        setText(raw)
        // 브라우저가 끝나지 않은 수(「1e」 등)를 빈 글로 넘기면 쓰지 않는다 — 적던 값을 지우지 않게
        if (event.target.validity?.badInput) return
        const next = numberInput(raw)
        if (typeof next === 'number' || next === '') onChange(next)
      }}
    />
  )
}

/**
 * 문장 속 select 하나 — 보이는 라벨 없이 접근 이름(aria-label)만 단다(「조건 1 값 고르기」).
 * 지금 값이 목록에 없으면 그 값을 한 항목으로 앞에 더해 지금 값으로 보이게 한다(LabeledSelect 와 같은 까닭).
 * 값이 비었으면 그 항목은 「고르세요」 자리표시라 다시 고를 수 없게 끈다.
 */
function InlineSelect({ label, value, options, fallbackLabel, disabled, onChange }: {
  label: string
  value: string
  options: { value: string; label: string }[]
  fallbackLabel: string
  disabled: boolean
  onChange: (value: string) => void
}) {
  const missing = !options.some((o) => o.value === value)
  return (
    <select
      aria-label={label}
      className={workflowSelectClass + ' min-w-0 pointer-coarse:h-10'}
      value={value}
      disabled={disabled}
      onChange={(event) => onChange(event.target.value)}
    >
      {missing && <option value={value} disabled={value === ''}>{fallbackLabel}</option>}
      {options.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
    </select>
  )
}

/**
 * 분기 조건 한 줄(WP-2181) — 접힌 머리는 문장 「「분류」의 규모가 「큼」이면 → **기획**」(context 가 아닌 옛 조건은 「조건 N → 노드」).
 * 펼치면 문장 그대로 [노드 · 출력 ▾] 조사 [값] [비교 ▾] 「이면」, 「→ [노드 ▾]」, 아래에 위로·아래로·휴지통.
 * 값 칸은 출력 유형을 따른다 — 선택: 항목 select, 숫자: 수 입력 + 비교, 텍스트: 입력(비어 있으면이면 없음) + 비교, 체크박스·URL: 비교만.
 */
function ConditionRow({ condition, count, graph, candidates, targetOptions, readOnly, open, onOpenChange, problems, onUpdate, onMove, onRemove, focusDir, focusHead, onFocused }: {
  condition: BranchCondition
  /** 전체 줄 수 — 끝 줄 「아래로」를 끈다 */
  count: number
  graph: WorkflowGraph
  candidates: AncestorOutput[]
  /** 도착 select 항목 — 절이 한 번 만들어 조건 줄·그 밖이면 줄이 함께 쓴다 */
  targetOptions: { value: string; label: string }[]
  readOnly: boolean
  open: boolean
  onOpenChange: (open: boolean) => void
  /** 이 줄 범위의 검사 문제 — 펼친 안에 보인다 */
  problems: WorkflowProblem[]
  onUpdate: (patch: { context?: string; op?: CompareKey; value?: ConditionValue; to?: string }) => void
  onMove: (dir: -1 | 1) => void
  onRemove: () => void
  /** 옮긴 뒤 이 줄의 단추가 받을 초점 방향·삭제 뒤 머리 초점(WP-2194) */
  focusDir?: -1 | 1
  focusHead?: boolean
  onFocused: () => void
}) {
  const n = condition.index + 1
  const target = graph.nodes.find((node) => node.key === condition.to)
  const context = condition.kind === 'context' ? condition : undefined
  const info = context ? outputInfo(graph, candidates, context.context) : undefined
  const op = context?.op ?? 'equals'
  const title = context && info
    ? conditionSentence({ nodeName: info.nodeName, outputName: info.outputName, outputType: info.type, op, value: context.value })
    : `조건 ${n}`
  return (
    <CollapsibleRow
      title={title}
      plainTitle
      titleSuffix={condition.to ? <>→ <strong className="font-semibold">{nodeLabel(target, condition.to)}</strong></> : undefined}
      problemLevel={worstLevel(problems)}
      open={open}
      onOpenChange={onOpenChange}
      removeLabel={`조건 ${n} 삭제`}
      focusHead={focusHead}
      onFocused={onFocused}
    >
      {context && info && (
        <ConditionSentenceFields
          n={n} condition={context} op={op} info={info} candidates={candidates} readOnly={readOnly} onUpdate={onUpdate}
        />
      )}
      <div className="flex flex-wrap items-center gap-1.5 text-sm">
        <span>→</span>
        <InlineSelect
          label={`조건 ${n} 도착 고르기`}
          value={condition.to}
          options={targetOptions}
          fallbackLabel={condition.to ? nodeLabel(target, condition.to) : '고르세요'}
          disabled={readOnly}
          onChange={(to) => onUpdate({ to })}
        />
      </div>
      {/* 평가 순서(위에서 아래로 첫 맞는 조건)를 바꾸는 단추 — 첫 줄 위로·끝 줄 아래로는 꺼지고 이유를 알린다 */}
      <div className="flex items-center gap-2">
        <MoveButtons
          index={condition.index} count={count} readOnly={readOnly} size="xs"
          edgeReasons={{ first: '맨 위 조건입니다', last: '맨 아래 조건입니다' }}
          onMove={onMove} focusDir={focusDir} onFocused={onFocused}
        />
        <Button
          type="button" variant="ghost" size="icon-xs"
          className="ml-auto text-destructive hover:text-destructive pointer-coarse:size-10"
          aria-label={`조건 ${n} 삭제`}
          disabled={readOnly}
          onClick={onRemove}
        >
          <Trash2 />
        </Button>
      </div>
      <FieldProblems problems={problems} />
    </CollapsibleRow>
  )
}

/**
 * 펼친 조건 줄의 문장 칸 — [노드 · 출력 ▾] 조사 [값] [비교 ▾] 「이면」. 좁은 폭에서는 줄바꿈된다(flex-wrap).
 * 조사: 들어 있으면은 「에」(「영역에 「결제」가 들어 있으면」), 그 밖은 출력 이름 끝소리에 맞춘 주격 조사.
 * 꼬리 「이면」: 비교 이름이 「…면」으로 끝나지 않을 때만(이상·체크됨 등 — 「같으면」「있으면」 뒤에는 붙이지 않는다).
 */
function ConditionSentenceFields({ n, condition, op, info, candidates, readOnly, onUpdate }: {
  n: number
  condition: ContextBranchCondition
  op: CompareKey
  info: OutputInfo
  candidates: AncestorOutput[]
  readOnly: boolean
  onUpdate: (patch: { context?: string; op?: CompareKey; value?: ConditionValue }) => void
}) {
  const compares = compareOptions(info.type)
  const isChoice = info.type === 'choice'
  const showCompare = !isChoice && compares.length > 1
  // 지금 비교 — 비교가 값을 정해 두는 것(체크됨·없으면 등)은 값까지 맞아야 같은 비교다
  const compareIndex = compares.findIndex((c) => c.key === op && (c.value === undefined || c.value === condition.value))
  const compareLabel = compareIndex >= 0 ? compares[compareIndex].label : undefined
  // 값 입력 칸 — 숫자·텍스트(비어 있으면 빼고)와 유형을 모르는 출력(같으면 한 가지)
  // 불리언 비교(비어 있으면)는 값 칸 없이 비교만 — 비교 키별 값 형 표(COMPARE_VALUE_KIND)로 가른다
  const showInput = !isChoice && COMPARE_VALUE_KIND[op] !== 'boolean' && (info.type === 'number' || info.type === 'string' || compares.length === 1)
  const trailing = isChoice || !compareLabel?.endsWith('면') ? '이면' : null
  const value = condition.value === undefined ? '' : String(condition.value)
  return (
    <div className="flex flex-wrap items-center gap-1.5 text-sm">
      <InlineSelect
        label={`조건 ${n} 출력 고르기`}
        value={condition.context ?? ''}
        options={candidates.map((c) => ({ value: c.context, label: `${c.nodeName} · ${c.outputName}` }))}
        fallbackLabel={`${info.nodeName} · ${info.outputName}`}
        disabled={readOnly}
        onChange={(context) => {
          // 출력을 바꾸면 그 유형의 첫 비교·기본값으로 — 옛 값은 새 유형에 맞지 않을 수 있다
          const next = candidates.find((c) => c.context === context)
          if (!next) return
          onUpdate({ context, ...firstCompare(next.type, next.options) })
        }}
      />
      <span>{op === 'contains' ? '에' : subjectParticle(info.outputName)}</span>
      {isChoice && (
        <InlineSelect
          label={`조건 ${n} 값 고르기`}
          value={value}
          options={(info.options ?? []).map((o) => ({ value: o, label: o }))}
          fallbackLabel={value || '고르세요'}
          disabled={readOnly}
          onChange={(v) => onUpdate({ value: v })}
        />
      )}
      {showInput && (info.type === 'number'
        ? <NumberValueInput label={`조건 ${n} 값`} value={value} disabled={readOnly} onChange={(v) => onUpdate({ value: v })} />
        : (
          <Input
            aria-label={`조건 ${n} 값`}
            type="text"
            className={VALUE_INPUT_CLASS}
            value={value}
            disabled={readOnly}
            onChange={(event) => onUpdate({ value: event.target.value })}
          />
        ))}
      {showCompare && (
        <InlineSelect
          label={`조건 ${n} 비교 고르기`}
          value={String(compareIndex)}
          options={compares.map((c, i) => ({ value: String(i), label: c.label }))}
          fallbackLabel="지금 비교 그대로"
          disabled={readOnly}
          onChange={(v) => {
            const picked = compares[Number(v)]
            if (picked) onUpdate({ op: picked.key, value: valueForCompare(picked.value, condition, info.type) })
          }}
        />
      )}
      {trailing && <span>{trailing}</span>}
    </div>
  )
}

/**
 * 분기 노드 서랍의 「조건」 절(WP-2181) — YAML `nodes.<키>.conditions` 를 문장 줄로 보이고 고친다. 끝 줄 「그 밖이면 → [노드 ▾]」는 default.
 * 서버는 위에서 아래로 보며 처음 맞는 조건으로 가므로 줄 순서가 뜻을 가진다(위로·아래로). 「+ 조건」은 그 밖이면 바로 위(목록 끝)에 붙는다.
 * 첫 칸 후보는 분기보다 앞에서 지나올 수 있는 노드의 출력(ancestorOutputs), 도착 후보는 결과 「다음」과 같다(가상·시작·자기 자신 제외, 끝 포함).
 * 펼침은 순번으로 든다 — 옮기기·지우기 때 펼침 순번을 함께 옮겨 펼친 줄이 내용을 따라가게 한다(StartStepsSection 과 같은 짜임).
 * 검사 문제: 조건 순번(conditionIndex)이 맞으면 그 줄 안(새로 생기면 펼친다), 아니면(default·노드 단위) 절 아래.
 * 서랍이 고칠 수 없는 문제(조건 아닌 줄·형태가 깨진 분기 등 — decisionNeedsYaml)가 있을 때만 절 끝에 「YAML 에서 고치기」를 둔다.
 */
export function DecisionConditionsSection({ nodeKey, yaml, graph, readOnly, onChange, onOpenYaml, problems, focus }: {
  nodeKey: string
  yaml: string
  graph: WorkflowGraph
  readOnly: boolean
  onChange: (yaml: string) => void
  /** YAML 보기로 간다 — 서랍이 고칠 수 없는 문제가 있을 때만 단추로 보인다 */
  onOpenYaml: () => void
  /** 이 분기 노드의 검사 문제 — placeNodeProblems 가 모두 「조건」 칸으로 보낸다 */
  problems: { problem: WorkflowProblem; conditionIndex?: number }[]
  focus?: DrawerFocus
}) {
  // 같은 YAML 의 재렌더(펼침·호버 등)에서는 다시 파싱하지 않는다
  const conditions = useMemo(() => readDecisionConditions(yaml, nodeKey), [yaml, nodeKey])
  // 조상 출력·도착 후보와 그 select 항목은 그래프가 바뀔 때만 만든다 — 조건 줄마다·그 밖이면 줄이 함께 쓴다
  const candidates = useMemo(() => ancestorOutputs(graph, nodeKey), [graph, nodeKey])
  const targets = useMemo(() => moveTargets(graph, nodeKey), [graph, nodeKey])
  const targetOptions = useMemo(() => targets.map((t) => ({ value: t.key, label: nodeLabel(t, t.key) })), [targets])
  const defaultTo = graph.edges.find((e) => e.from === nodeKey && e.kind === 'default')?.to
  const inRange = (i: number | undefined): i is number => i !== undefined && i >= 0 && i < conditions.length
  // 옮기기·지우기 직전에 받아 둔 검사 문제 — 순번이 옛 순서 기준이라 다음 검사 결과(새 객체)가 오기 전까지 순번 붙은 문제를 숨긴다(StartStepsSection 과 같다)
  const [staleProblems, setStaleProblems] = useState<ReadonlySet<WorkflowProblem> | null>(null)
  const shown = staleProblems === null ? problems : problems.filter((p) => p.conditionIndex === undefined || !staleProblems.has(p.problem))
  const problemIndexes = shown.map((p) => p.conditionIndex).filter(inRange)

  // 펼친 줄 순번 — 문제가 걸린 줄·검사 결과로 고른 줄은 펼친 채 시작하고, 열린 뒤 새로 문제가 생긴 줄·다시 고른 줄도 펼친다
  const { open: openSet, setOpen, setOpenSet } = useAutoOpen<number>({
    initial: () => [...problemIndexes, ...(inRange(focus?.conditionIndex) ? [focus.conditionIndex] : [])],
    problemKeys: problemIndexes,
    focusNonce: focus?.nonce,
    focusKey: focus?.conditionIndex,
    onFocusChange: (openKey) => {
      if (inRange(focus?.conditionIndex)) openKey(focus.conditionIndex)
    },
  })

  // 옮기기·지우기 뒤 키보드 초점 배선(WP-2194) — 초점을 언제 이행·버리는지는 useRowFocus(rowFocus.ts) 설명을 따른다
  const { addRef, rowFocus, afterMove, afterRemove } = useRowFocus(yaml)

  // 새 조건의 도착 — 그 밖이면과 같은 노드, 없으면(또는 후보 밖이면) 첫 후보
  const newTarget = targets.find((t) => t.key === defaultTo) ?? targets[0]
  const addRefused = candidates.length === 0 ? REFUSE_NO_ANCESTOR_OUTPUT : !newTarget ? REFUSE_NO_TARGET : null
  const loose = shown.filter((p) => !inRange(p.conditionIndex)).map((p) => p.problem)
  const otherwise = defaultTo ? graph.nodes.find((n) => n.key === defaultTo) : undefined

  return (
    <DrawerSection
      title="조건"
      action={
        <DisabledReasonTooltip reason={addRefused} label="+ 조건">
          <Button
            ref={addRef}
            type="button" variant="ghost" size="xs" className="pointer-coarse:h-10"
            disabled={readOnly || addRefused !== null}
            onClick={() => {
              const first = candidates[0]
              if (!first || !newTarget) return
              // 거절돼 YAML 이 그대로면(conditions 가 사람이 쓴 목록 아닌 값 등) 아무것도 하지 않는다 — 펼침 표시를 먼저 남기면
              // 뒤에 그 순번에 생긴 줄이 저절로 펼쳐진다(리뷰 후속, PR #1956)
              const next = addDecisionCondition(yaml, nodeKey, { context: first.context, ...firstCompare(first.type, first.options), to: newTarget.key })
              if (next === yaml) return
              // 새 줄은 펼친 채 시작한다 — 끝에 붙으므로 지금 줄 수가 새 줄의 순번
              setOpen(conditions.length, true)
              onChange(next)
            }}
          >+ 조건</Button>
        </DisabledReasonTooltip>
      }
    >
      {conditions.map((condition) => (
        <ConditionRow
          key={condition.index}
          condition={condition}
          count={conditions.length}
          graph={graph}
          candidates={candidates}
          targetOptions={targetOptions}
          readOnly={readOnly}
          open={openSet.has(condition.index)}
          onOpenChange={(open) => setOpen(condition.index, open)}
          problems={shown.filter((p) => p.conditionIndex === condition.index).map((p) => p.problem)}
          onUpdate={(patch) => onChange(updateDecisionCondition(yaml, nodeKey, condition.index, patch))}
          onMove={(dir) => {
            // 거절돼 YAML 이 그대로면 펼침·문제 표시를 건드리지 않는다
            const next = moveDecisionCondition(yaml, nodeKey, condition.index, dir)
            if (next === yaml) return
            setOpenSet((prev) => swapOpen(prev, condition.index, condition.index + dir))
            afterMove(condition.index, dir, next)
            setStaleProblems(new Set(problems.map((p) => p.problem)))
            onChange(next)
          }}
          {...rowFocus(condition.index)}
          onRemove={() => {
            const next = removeDecisionCondition(yaml, nodeKey, condition.index)
            if (next === yaml) return
            setOpenSet((prev) => shiftAfterRemove(prev, condition.index))
            afterRemove(condition.index, conditions.length, next)
            setStaleProblems(new Set(problems.map((p) => p.problem)))
            onChange(next)
          }}
        />
      ))}
      {/* 맞는 조건이 없을 때의 도착(default) — 지울 수도 옮길 수도 없는 고정 줄이라 점선 테두리로 구분하고 펼치지 않는다 */}
      <div className="flex min-h-10 flex-wrap items-center gap-1.5 rounded-md border border-dashed px-2 py-1 text-sm">
        <span>그 밖이면</span>
        <span>→</span>
        <InlineSelect
          label="그 밖이면 도착 고르기"
          value={defaultTo ?? ''}
          options={targetOptions}
          fallbackLabel={defaultTo ? nodeLabel(otherwise, defaultTo) : '고르세요'}
          disabled={readOnly}
          onChange={(to) => {
            if (to) onChange(setDecisionDefaultTo(yaml, nodeKey, to))
          }}
        />
      </div>
      <FieldProblems problems={loose} />
      {decisionNeedsYaml(shown, yaml, conditions) && <YamlFixButton onClick={onOpenYaml} />}
    </DrawerSection>
  )
}
