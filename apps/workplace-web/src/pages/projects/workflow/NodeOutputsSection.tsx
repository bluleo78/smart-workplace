import { X } from 'lucide-react'
import { useEffect, useId, useState } from 'react'
import { toast } from 'sonner'

import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { objectParticle } from '@/lib/utils'
import type { WorkflowProblem } from '@/lib/workflows'

import { CollapsibleRow } from './CollapsibleRow'
import { applyOrRefuse, type DrawerFocus, worstLevel } from './drawerModel'
import { DrawerSection } from './DrawerShell'
import { FieldProblems } from './FieldProblems'
import { addOutput, countContextRefs, type NodeDetail, REFUSE_ADD_OUTPUT } from './graphYaml'
import { LabeledSelect } from './LabeledSelect'
import { OUTPUT_TYPE_LABEL, WORKFLOW_NAME_MAX } from './nodeFields'
import { useAutoOpen } from './useAutoOpen'

/** 유형 select 의 기본 항목 순서 — 목록 밖의 값이 YAML 에 있으면 그 값을 한 항목으로 더한다(OutputRow). choice 「선택」은 WP-2181 */
const OUTPUT_TYPES = ['string', 'number', 'boolean', 'url', 'choice']

type Output = NodeDetail['outputs'][number]

/** 출력 줄의 안정 id 목록 — 키 목록이 바뀔 때 이어 쓴다. */
interface RowIds { keys: string[]; ids: number[]; next: number }

/**
 * 새 키 목록에 줄 id 를 다시 맞춘다. 같은 키는 같은 id, 같은 자리의 키가 새 목록에 없으면 이름이 바뀐 것으로 보고
 * 그 자리 id 를 잇는다(입력 중 포커스·펼침이 유지된다). 그 밖의 새 키는 새 id. 지운 줄의 id 는 버려져 그 줄이 사라진다.
 */
function reconcileRowIds(prev: RowIds, keys: string[]): RowIds {
  let next = prev.next
  const taken = new Set<number>()
  const ids: number[] = []
  keys.forEach((k, i) => {
    const same = prev.keys.indexOf(k)
    const renamed = prev.keys[i]
    let id: number
    if (same >= 0 && !taken.has(prev.ids[same])) id = prev.ids[same]
    else if (renamed !== undefined && !keys.includes(renamed) && !taken.has(prev.ids[i])) id = prev.ids[i]
    else id = next++
    taken.add(id)
    ids.push(id)
  })
  return { keys, ids, next }
}

/** 접힌 줄 머리 오른쪽 요약 — 「URL · 필수」「선택 · 필수」, 필수가 아니면 유형만. 목록 밖의 유형은 YAML 값 그대로 보인다. */
function outputSummary(output: Output): string {
  const type = OUTPUT_TYPE_LABEL[output.type] ?? output.type
  return output.required ? `${type} · 필수` : type
}

/**
 * 「선택」 출력의 선택 항목 칩 목록(WP-2181) — 칩마다 ✕ 로 지우고, 아래 입력에 적어 Enter 또는 「추가」로 끝에 더한다.
 * 앞뒤 공백은 떼고, 빈 값·이미 있는 항목은 더하지 않는다(중복은 서버 검사기 오류라 미리 막는다). 이름 바꾸기는 없다(지우고 다시 더한다).
 * 한글 조합 중 Enter 는 조합을 끝내는 키라 더하지 않는다.
 */
function ChoiceOptionsField({ options, readOnly, onChange }: {
  options: string[]
  readOnly: boolean
  onChange: (options: string[]) => void
}) {
  const [draft, setDraft] = useState('')
  const add = () => {
    const value = draft.trim()
    setDraft('')
    if (!value || options.includes(value)) return
    onChange([...options, value])
  }
  return (
    <div className="space-y-1">
      <p className="text-xs font-medium">선택 항목</p>
      {options.length > 0 && (
        <ul aria-label="선택 항목" className="flex flex-wrap gap-1">
          {options.map((option, i) => (
            // YAML 에 같은 항목이 두 번 적혀 있을 수 있어 자리로 구분한다
            <li key={i} className="inline-flex items-center gap-0.5 rounded-md border bg-muted pl-2 text-xs">
              {option}
              <Button
                type="button" variant="ghost" size="icon-xs" className="pointer-coarse:size-10"
                aria-label={`${option} 항목 지우기`}
                disabled={readOnly}
                onClick={() => onChange(options.filter((_, j) => j !== i))}
              >
                <X />
              </Button>
            </li>
          ))}
        </ul>
      )}
      <div className="flex gap-2">
        <Input
          aria-label="선택 항목 추가"
          placeholder="항목 이름"
          maxLength={WORKFLOW_NAME_MAX}
          className="h-8 min-w-0 flex-1 pointer-coarse:h-10"
          value={draft}
          disabled={readOnly}
          onChange={(event) => setDraft(event.target.value)}
          onKeyDown={(event) => {
            if (event.key !== 'Enter' || event.nativeEvent.isComposing) return
            event.preventDefault()
            add()
          }}
        />
        <Button type="button" variant="outline" size="sm" className="pointer-coarse:h-10" disabled={readOnly || !draft.trim()} onClick={add}>추가</Button>
      </div>
    </div>
  )
}

/**
 * 출력 한 줄(WP-2179) — 접힌 머리 `[이름][유형 · 필수][휴지통]`, 펼치면 2열 「이름」|「키」, 「유형」|「필수」.
 * 키는 입력 도중 비거나 겹칠 수 있어 지역 상태(초안)로 들고, 유효할 때만 YAML 에 쓴다(옛 「내놓을 값」 줄과 같은 규칙).
 */
function OutputRow({ output, others, readOnly, open, onOpenChange, problems, onChange, onRemove }: {
  output: Output
  /** 다른 줄의 키 — 겹침 검사 */
  others: string[]
  readOnly: boolean
  open: boolean
  onOpenChange: (open: boolean) => void
  /** 이 줄 범위의 검사 문제 — 펼친 안에 보인다 */
  problems: WorkflowProblem[]
  onChange: (next: Output) => void
  onRemove: () => void
}) {
  const id = useId()
  const [keyDraft, setKeyDraft] = useState(output.key)
  // YAML 쪽 키가 바뀌면(다른 줄이 지워져 이 줄이 다른 값을 받는 등) 입력 중인 키도 그 값으로 다시 맞춘다.
  // 렌더 중 이전 값과 비교해 맞추는 React 권장 방식(effect 없이 한 번에 반영).
  const [syncedKey, setSyncedKey] = useState(output.key)
  if (syncedKey !== output.key) {
    setSyncedKey(output.key)
    setKeyDraft(output.key)
  }
  // 키를 쓸 수 없는 까닭(비었음·다른 줄과 겹침) — 없으면 null
  const keyProblem = (k: string) => (!k.trim() ? '키를 비울 수 없어 저장하지 않았습니다' : others.includes(k) ? '같은 키가 있어 저장하지 않았습니다' : null)
  // 입력 중인 키가 쓸 수 있으면 그 키, 아니면 YAML 의 키
  const validKey = (k: string) => (keyProblem(k) ? null : k)
  // 입력이 YAML 과 다를 때만 까닭을 알린다 — 알림이 없으면 입력이 저장된 줄로 오해한다.
  // 읽기 전용이거나 문서에 원래 그렇게 적힌 키는 사람이 고친 것이 아니라 알리지 않는다
  const pending = !readOnly && keyDraft !== output.key
  const keyError = pending ? keyProblem(keyDraft) : null
  // 겹쳐서 못 쓴 키가 다른 줄이 바뀌어(이름 바꿈·지움) 쓸 수 있게 되면 그때 YAML 에 옮긴다 — 알림만 사라지고 입력이 저장되지 않은 채 남지 않게.
  // 옮기면 output.key 가 따라와 pending 이 풀리므로 한 번만 쓴다
  const commitKey = pending && !keyError ? keyDraft : null
  useEffect(() => {
    if (commitKey !== null) onChange({ ...output, key: commitKey })
  }, [commitKey, output, onChange])
  // 다른 칸을 고칠 때도 쓸 수 있는 키 초안이면 함께 옮긴다
  const withKey = (next: Partial<Output>) => onChange({ ...output, key: validKey(keyDraft) ?? output.key, ...next })
  const title = output.name || '이름 없음'
  return (
    <CollapsibleRow
      title={title}
      summary={outputSummary(output)}
      problemLevel={worstLevel(problems)}
      open={open}
      onOpenChange={onOpenChange}
      onRemove={onRemove}
      removeLabel={`${title} 출력 지우기`}
      removeDisabled={readOnly}
    >
      <div className="grid grid-cols-2 gap-x-2 gap-y-2">
        <div className="min-w-0 space-y-1">
          <Label htmlFor={id + '-name'} className="text-xs">이름</Label>
          <Input
            id={id + '-name'}
            maxLength={WORKFLOW_NAME_MAX}
            className="h-8 pointer-coarse:h-10"
            value={output.name ?? ''}
            disabled={readOnly}
            onChange={(event) => withKey({ name: event.target.value })}
          />
        </div>
        <div className="min-w-0 space-y-1">
          <Label htmlFor={id + '-key'} className="text-xs">키</Label>
          <Input
            id={id + '-key'}
            aria-invalid={keyError ? true : undefined}
            aria-describedby={keyError ? id + '-error' : undefined}
            className="h-8 font-mono pointer-coarse:h-10"
            value={keyDraft}
            disabled={readOnly}
            onChange={(event) => {
              const next = event.target.value
              setKeyDraft(next)
              if (validKey(next)) onChange({ ...output, key: next })
            }}
          />
        </div>
        {/* 넷 밖의 값(사람이 YAML 에 쓴 date 등)은 바꾸지 않으면 그대로 남게 목록 끝에 한 항목으로 둔다 */}
        <LabeledSelect
          id={id + '-type'}
          label="유형"
          value={output.type}
          options={OUTPUT_TYPES.map((type) => ({ value: type, label: OUTPUT_TYPE_LABEL[type] }))}
          fallbackLabel={output.type}
          fallbackLast
          disabled={readOnly}
          // 선택으로 바꾸면 항목 목록(처음엔 빈 목록)을, 다른 유형으로 바꾸면 항목 칸을 뺀다 — 선택이 아닌 출력에 options 가 남으면 검사기 오류다
          onChange={(type) => withKey(type === 'choice' ? { type, options: output.options ?? [] } : { type, options: undefined })}
        />
        <label className="flex items-center gap-2 self-end pb-1.5 text-sm pointer-coarse:min-h-10">
          <Checkbox
            checked={output.required}
            disabled={readOnly}
            onCheckedChange={(v) => withKey({ required: v === true })}
          />
          필수
        </label>
      </div>
      {keyError && <p id={id + '-error'} role="alert" className="text-xs text-destructive">{keyError}</p>}
      {output.type === 'choice' && (
        <ChoiceOptionsField options={output.options ?? []} readOnly={readOnly} onChange={(options) => withKey({ options })} />
      )}
      <FieldProblems problems={problems} />
    </CollapsibleRow>
  )
}

/**
 * 설정 탭의 「출력」 절(WP-2179) — 출력이 하나 이상일 때만 부모가 그린다(없으면 서랍 머리 ⋯ 「출력 추가」).
 * 줄은 자리(index)가 아닌 안정 id 로 그린다 — 줄을 지워도 다른 줄이 지운 줄의 입력·펼침 상태를 물려받지 않게.
 * 펼침도 id 로 든다 — 키로 들면 키 칸을 칠 때마다 키가 바뀌어 줄이 접힌다.
 * 새로 더한 줄(「+ 추가」·⋯ 「출력 추가」)과 검사 문제로 연 줄(focus.outputKey)은 펼친 채 시작한다.
 */
export function NodeOutputsSection({ yaml, nodeKey, outputs, readOnly, onChange, setOutputs, problems, focus }: {
  yaml: string
  nodeKey: string
  outputs: NodeDetail['outputs']
  readOnly: boolean
  onChange: (yaml: string) => void
  setOutputs: (outputs: NodeDetail['outputs']) => void
  /** 출력 칸(field 'outputs')의 검사 문제 — 줄 키가 맞으면 그 줄 안, 아니면 절 아래 */
  problems: { problem: WorkflowProblem; outputKey?: string }[]
  focus?: DrawerFocus
}) {
  const keys = outputs.map((o) => o.key)
  const [rowIds, setRowIds] = useState<RowIds>(() => ({ keys, ids: keys.map((_, i) => i), next: keys.length }))
  const sameKeys = rowIds.keys.length === keys.length && rowIds.keys.every((k, i) => k === keys[i])
  const rows = sameKeys ? rowIds : reconcileRowIds(rowIds, keys)
  if (rows !== rowIds) setRowIds(rows)

  // 문제가 걸린 줄은 접혀 있으면 문제가 안 보이므로 처음부터 펼친다
  const problemKeys = new Set(problems.map((p) => p.outputKey).filter((k): k is string => k !== undefined))
  // 펼쳐야 할 키 — 새 줄은 YAML 이 돌아온 뒤에야 id 가 생기므로 키로 들고 있다가 줄이 나타나면 id 로 바꾼다
  const [wantOpen, setWantOpen] = useState<string | undefined>(undefined)
  // 펼친 줄 id. 서랍이 열린 뒤 새로 문제가 생긴 줄(검사가 다시 돈 결과)도 펼친다 — 문제는 출력 키로 비교하고 지금 그 키의 줄 id 를 펼친다.
  // 열린 서랍에서 focus 가 바뀌면(⋯ 「출력 추가」·검사 결과에서 다시 열기) 그 키를 wantOpen 에 들어 줄이 나타나면 펼친다(useAutoOpen)
  const { open: openIds, setOpen, openKey } = useAutoOpen<number, string>({
    initial: () => rows.ids.filter((_, i) => keys[i] === focus?.outputKey || problemKeys.has(keys[i])),
    problemKeys,
    toOpen: (added) => rows.ids.filter((_, i) => added.includes(keys[i])),
    focusNonce: focus?.nonce,
    focusKey: focus?.outputKey,
    onFocusChange: () => {
      if (focus?.outputKey) setWantOpen(focus.outputKey)
    },
  })
  if (wantOpen !== undefined) {
    const index = keys.indexOf(wantOpen)
    if (index >= 0) {
      setWantOpen(undefined)
      openKey(rows.ids[index])
    }
  }
  // 어느 줄에도 붙지 않는 출력 문제(줄 키를 모르거나 지금 없는 키)는 절 아래에
  const loose = problems.filter((p) => p.outputKey === undefined || !keys.includes(p.outputKey)).map((p) => p.problem)

  return (
    <DrawerSection
      title="출력"
      action={
        <Button
          type="button" variant="ghost" size="sm" className="pointer-coarse:h-10" disabled={readOnly}
          onClick={() => {
            const added = addOutput(yaml, nodeKey)
            // 고치지 못했으면(YAML 이 그대로) 이유를 알리고 끝낸다 — 서랍 ⋯ 「출력 추가」와 같은 안내(WP-2179 리뷰).
            // 펼칠 키(wantOpen)도 들지 않는다 — 나타나지 않을 키를 들고 있으면 계속 기다린다
            if (applyOrRefuse(yaml, added.yaml, REFUSE_ADD_OUTPUT, onChange)) setWantOpen(added.key)
          }}
        >+ 추가</Button>
      }
    >
      {outputs.map((output, index) => (
        <OutputRow
          key={rows.ids[index]}
          output={output}
          others={keys.filter((_, i) => i !== index)}
          readOnly={readOnly}
          open={openIds.has(rows.ids[index])}
          onOpenChange={(open) => setOpen(rows.ids[index], open)}
          problems={problems.filter((p) => p.outputKey === output.key).map((p) => p.problem)}
          onChange={(next) => setOutputs(outputs.map((o, i) => (i === index ? next : o)))}
          onRemove={() => {
            // 이 값을 보던 분기 조건은 함께 지워진다(graphYaml.syncContextRefs) — 조용히 사라지지 않게 몇 개인지 알린다.
            // 화면에 영어 키를 내지 않으려고 이름을 쓰고, 이름이 없을 때만 키를 쓴다
            const refs = countContextRefs(yaml, nodeKey, output.key)
            setOutputs(outputs.filter((_, i) => i !== index))
            if (refs > 0) toast.info(`「${output.name || output.key}」${objectParticle(output.name || output.key)} 보던 분기 조건 ${refs}개도 함께 지웠습니다`)
          }}
        />
      ))}
      <FieldProblems problems={loose} />
    </DrawerSection>
  )
}
