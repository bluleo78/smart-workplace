import { useId, useMemo } from 'react'

import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { outcomeDisplayName } from '@/lib/workflowNames'
import type { WorkflowProblem } from '@/lib/workflows'

import { CollapsibleRow } from './CollapsibleRow'
import {
  applyOrRefuse, askFixFor, askTarget, type DrawerFocus, isQuestionOutcome, moveTargets, nextOutcomeName, nodeLabel, type NodeTabProps, type PlacedProblem, worstLevel,
} from './drawerModel'
import { DrawerSection } from './DrawerShell'
import { FieldProblems } from './FieldProblems'
import { type GraphNode, nextOutcomeKey, type NodeDetail, REFUSE_ASK_PATH } from './graphYaml'
import { LabeledSelect } from './LabeledSelect'
import { NODE_FIELDS, type PanelField, WORKFLOW_NAME_MAX } from './nodeFields'
import { OnErrorField } from './OnErrorField'
import { useAutoOpen } from './useAutoOpen'
import { WorkflowSelect } from './WorkflowSelect'

/** 반복 알림 목록의 기본 횟수(1~10) — 그 밖의 값이 YAML 에 있으면 그 값을 한 항목으로 더한다 */
const VISIT_CHOICES = Array.from({ length: 10 }, (_, i) => i + 1)

type Outcome = NodeDetail['outcomes'][number]

/**
 * 결과 줄 머리 이름 — 사람이 쓴 이름, 없으면 예약 결과의 기본 이름(질문·답변·조치), 그것도 없으면 「이름 없음」.
 * outcomeDisplayName 의 마지막 기본값(영어 key)은 화면에 내지 않는다.
 */
function outcomeTitle(outcome: Outcome): string {
  const shown = outcomeDisplayName(outcome.key, outcome.name)
  return (outcome.name?.trim() || shown !== outcome.key) ? shown : '이름 없음'
}

/**
 * 결과 한 줄(WP-2179) — 접힌 머리 「<이름> → <도착 노드>」, 의견 필수면 오른쪽 「의견 필수」.
 * 펼치면 「이름」 | 「다음」(도착 노드), 「의견 필수」 체크박스. 휴지통은 「<이름> 결과 지우기」.
 * 질문 결과(question)는 서버가 늘 의견을 요구하므로(WP-3073) 체크된 채 비활성으로 두고 그 까닭을 한 줄 보인다.
 */
function OutcomeRow({ outcome, question, targets, graph, readOnly, open, onOpenChange, problems, onChange, onRemove }: {
  outcome: Outcome
  /** 질문 결과(도착 노드의 returnTo 가 이 노드) — 의견이 늘 필수다 */
  question: boolean
  /** 「다음」에 고를 수 있는 노드(moveTargets) */
  targets: GraphNode[]
  graph: NodeTabProps['graph']
  readOnly: boolean
  open: boolean
  onOpenChange: (open: boolean) => void
  /** 이 줄 범위의 검사 문제 — 펼친 안에 보인다 */
  problems: WorkflowProblem[]
  onChange: (next: Outcome) => void
  onRemove: () => void
}) {
  const id = useId()
  const title = outcomeTitle(outcome)
  const target = graph.nodes.find((n) => n.key === outcome.to)
  // 질문 결과는 정의의 requireComment 와 상관없이 의견이 필수다 — 접힌 머리 「의견 필수」와 체크박스를 서버 판정에 맞춘다
  const commentRequired = outcome.requireComment || question
  return (
    <CollapsibleRow
      title={title}
      // 도착이 비었으면 화살표 글을 그리지 않는다
      titleSuffix={outcome.to ? `→ ${nodeLabel(target, outcome.to)}` : undefined}
      summary={commentRequired ? '의견 필수' : undefined}
      problemLevel={worstLevel(problems)}
      open={open}
      onOpenChange={onOpenChange}
      onRemove={onRemove}
      removeLabel={`${title} 결과 지우기`}
      removeDisabled={readOnly}
    >
      <div className="grid grid-cols-2 gap-x-2 gap-y-2">
        <div className="min-w-0 space-y-1">
          <Label htmlFor={id + '-name'} className="text-xs">이름</Label>
          {/* 비우면 YAML 의 name 칸이 사라진다 — 입력은 공백까지 그대로 쓴다(띄어쓰기를 칠 수 있게) */}
          <Input
            id={id + '-name'}
            maxLength={WORKFLOW_NAME_MAX}
            className="h-8 pointer-coarse:h-10"
            value={outcome.name ?? ''}
            disabled={readOnly}
            onChange={(event) => onChange({ ...outcome, name: event.target.value })}
          />
        </div>
        {/* 목록에 없는 도착(사람이 YAML 에 쓴 낡은 키·가상 질문 노드)도 지금 값으로 보인다 */}
        <LabeledSelect
          id={id + '-to'}
          label="다음"
          value={outcome.to}
          options={targets.map((t) => ({ value: t.key, label: nodeLabel(t, t.key) }))}
          fallbackLabel={outcome.to ? nodeLabel(target, outcome.to) : '선택'}
          disabled={readOnly}
          onChange={(to) => onChange({ ...outcome, to })}
        />
      </div>
      <label className="flex items-center gap-2 text-sm pointer-coarse:min-h-10">
        <Checkbox
          checked={commentRequired}
          disabled={readOnly || question}
          onCheckedChange={(v) => onChange({ ...outcome, requireComment: v === true })}
        />
        의견 필수
      </label>
      {question && <p className="text-xs text-muted-foreground">질문은 늘 의견이 필요합니다</p>}
      <FieldProblems problems={problems} />
    </CollapsibleRow>
  )
}

/**
 * 노드 서랍의 「흐름」 탭(WP-2091, WP-2179) — 「결과」(펼침 줄), 「조치 필요 시」(옛 막혔을 때), 「반복 알림」(옛 되돌림 제한, maxVisits).
 * 칸마다 NODE_FIELDS 의 종류별 허용 칸만 그린다. 결과 키(영어)는 화면에 내지 않고 이름·도착 노드 이름만 보인다.
 * 결과 줄은 키로 펼침을 든다 — 이 탭은 키를 고치지 않아 키가 안정하다. 새로 더한 줄·검사 문제가 걸린 줄·focus 로 고른 줄은 펼친다.
 * 검사 문제는 placeNodeProblems 가 칸을 정해 준 것만 받는다 — 줄 키가 있으면 그 줄 안, 없으면 결과 절 머리 아래.
 */
export function NodeFlowTab({ yaml, graph, nodeKey, detail, readOnly, onChange, patch, problems, focus }: NodeTabProps & {
  /** 칸이 정해진 검사 문제(placeNodeProblems 의 placed) */
  problems: PlacedProblem[]
  /** 문제를 골라 열 때 펼칠 결과 줄(outcomeKey) */
  focus?: DrawerFocus
}) {
  const fields = NODE_FIELDS[detail.type] ?? new Set<PanelField>()
  const targets = moveTargets(graph, nodeKey)
  const keys = detail.outcomes.map((o) => o.key)
  const inField = (field: string) => problems.filter((p) => p.field === field)
  const outcomeProblems = inField('outcomes')
  const problemKeys = outcomeProblems.map((p) => p.outcomeKey).filter((k): k is string => k !== undefined)

  // 펼친 결과 줄 — 처음에는 focus 로 고른 줄과 문제가 걸린 줄. 열린 서랍에서 focus 가 바뀌면(검사 결과에서 다시 열기) 그 줄,
  // 서랍이 열린 뒤 새로 문제가 생긴 줄도 펼친다(useAutoOpen)
  const { open: openKeys, setOpen, openKey } = useAutoOpen<string>({
    initial: () => [...problemKeys, ...(focus?.outcomeKey ? [focus.outcomeKey] : [])],
    problemKeys,
    focusNonce: focus?.nonce,
    focusKey: focus?.outcomeKey,
    onFocusChange: (open) => {
      if (focus?.outcomeKey) open(focus.outcomeKey)
    },
  })

  // 질문 줄임 표기(ask: { role })가 그리는 가상 질문 노드 — YAML 결과가 아니라 고칠 수 없어 읽기 전용 줄로만 보인다.
  // 펼친 형태(outcomes.ask)는 보통 결과 줄이라 겹쳐 그리지 않는다
  const virtualAsk = keys.includes('ask') ? null : askTarget(graph, nodeKey)
  const askLine = virtualAsk?.virtual ? virtualAsk : null

  const setOutcomes = (outcomes: Outcome[]) => patch({ outcomes })
  const addOutcome = () => {
    // 새 결과: 키는 nextOutcomeKey, 이름 「결과 N」(N = 다른 결과가 쓰지 않은 가장 작은 수), 도착은 후보 첫 노드 — 결과 목록 패치 한 번(새 결과는 뒤에 붙는다)
    const key = nextOutcomeKey(yaml, nodeKey)
    const name = nextOutcomeName(detail.outcomes)
    setOutcomes([...detail.outcomes, { key, to: targets[0].key, requireComment: false, name }])
    openKey(key)
  }

  // 줄 키가 없는 절 단위 결과 문제(결과 없음·막다른 길·질문 경로 등) — 절 머리 아래에 보인다
  const sectionProblems = outcomeProblems.filter((p) => p.outcomeKey === undefined).map((p) => p.problem)
  // 질문 경로 경고 아래 고치기 단추 — 판단은 askFixFor 한 곳에서. 같은 문제·YAML 의 재렌더(펼침 등)에서는 YAML 을 다시 파싱하지 않는다
  // (sectionProblems 는 렌더마다 새 배열이라 부모가 준 problems 로 메모한다)
  const askFix = useMemo(
    () => askFixFor(problems.filter((p) => p.field === 'outcomes' && p.outcomeKey === undefined).map((p) => p.problem), graph, yaml, nodeKey),
    [problems, graph, yaml, nodeKey],
  )

  const visits = detail.maxVisits
  return (
    <>
      {fields.has('outcomes') && (
        <DrawerSection
          title="결과"
          action={
            <Button
              type="button" variant="ghost" size="sm" className="pointer-coarse:h-10" disabled={readOnly || targets.length === 0}
              onClick={addOutcome}
            >+ 추가</Button>
          }
        >
          {/* 줄 키가 없는 절 단위 문제(결과 없음·막다른 길·질문 경로 등)는 절 머리 바로 아래, 줄보다 먼저 */}
          <FieldProblems problems={sectionProblems} />
          {askFix && (
            <Button type="button" variant="outline" size="sm" className="h-auto min-h-8 max-w-full whitespace-normal py-1 text-left pointer-coarse:min-h-10" disabled={readOnly} onClick={() => applyOrRefuse(yaml, askFix.run(yaml), REFUSE_ASK_PATH, onChange)}>{askFix.label}</Button>
          )}
          {detail.outcomes.map((outcome, index) => (
            <OutcomeRow
              key={outcome.key}
              outcome={outcome}
              question={isQuestionOutcome(graph, nodeKey, outcome.to)}
              targets={targets}
              graph={graph}
              readOnly={readOnly}
              open={openKeys.has(outcome.key)}
              onOpenChange={(open) => setOpen(outcome.key, open)}
              problems={outcomeProblems.filter((p) => p.outcomeKey === outcome.key).map((p) => p.problem)}
              onChange={(next) => setOutcomes(detail.outcomes.map((o, i) => (i === index ? next : o)))}
              onRemove={() => setOutcomes(detail.outcomes.filter((_, i) => i !== index))}
            />
          ))}
          {askLine && (
            // 줄임 표기 질문 — 펼침·휴지통 없이 머리 모양만(질문 경로는 캔버스에서 다룬다)
            <div className="flex min-h-10 items-center rounded-md border px-2 pl-7">
              <span className="min-w-0 flex-1 truncate">
                <span className="font-semibold">{outcomeDisplayName('ask')}</span> <span>{`→ ${nodeLabel(askLine, askLine.key)}`}</span>
              </span>
            </div>
          )}
        </DrawerSection>
      )}
      {fields.has('onError') && (
        <DrawerSection title="조치 필요 시">
          <OnErrorField graph={graph} nodeKey={nodeKey} onError={detail.onError} readOnly={readOnly} patch={patch} />
          <FieldProblems problems={inField('onError').map((p) => p.problem)} />
        </DrawerSection>
      )}
      {fields.has('maxVisits') && (
        <DrawerSection title="반복 알림">
          <div className="flex items-center gap-2">
            <WorkflowSelect
              aria-label="반복 알림 횟수"
              value={visits === undefined ? '' : String(visits)}
              disabled={readOnly}
              // 「제한 없음」은 maxVisits 칸을 지운다
              onChange={(event) => patch({ maxVisits: event.target.value === '' ? null : Number(event.target.value) })}
            >
              <option value="">제한 없음</option>
              {VISIT_CHOICES.map((n) => <option key={n} value={String(n)}>{n}</option>)}
              {/* 1~10 밖의 값(사람이 YAML 에 쓴 12 등)도 바꾸지 않으면 그대로 남게 한 항목으로 둔다 */}
              {visits !== undefined && !VISIT_CHOICES.includes(visits) && <option value={String(visits)}>{visits}</option>}
            </WorkflowSelect>
            {visits !== undefined && <span className="text-sm">번째 들어오면 알림</span>}
          </div>
          <FieldProblems problems={inField('maxVisits').map((p) => p.problem)} />
        </DrawerSection>
      )}
    </>
  )
}
