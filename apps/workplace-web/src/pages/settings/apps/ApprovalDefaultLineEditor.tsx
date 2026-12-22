// 결재 양식 편집 › 「기본 결재선」 편집기(WP-3192) — 조직 결재자 자동 포함 여부와 고정 단계(결재·합의·참조) 최대 10개.
// 사람 이름은 구성원 디렉터리(useAllMembers)로 id → 이름을 풀고, 방금 고른 사람은 목록이 오기 전에도 보이게 따로 기억한다.
// (/users/avatars 는 그림 주소만 있고 이름이 없어 쓰지 않는다.)
import { Plus } from 'lucide-react'
import { useMemo, useState } from 'react'

import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import { useAllMembers } from '@/hooks/queries/useMembers'
import { type ApprovalFormDraftStep, moveItem, replaceAt, STEP_KIND_LABELS } from '@/lib/approvalFormDraft'
import type { ApprovalStepKind } from '@/types/approval'

import { MemberSearchPopover } from '../../projects/components/MemberSearchPopover'
import { nativeSelectClass, RowActions } from './approvalEditorParts'

/** 서버 상한 — 고정 단계는 10개까지. */
const MAX_STEPS = 10
const KINDS = Object.keys(STEP_KIND_LABELS) as ApprovalStepKind[]

interface Props {
  orgApprovers: boolean
  steps: ApprovalFormDraftStep[]
  onOrgApproversChange: (v: boolean) => void
  onStepsChange: (steps: ApprovalFormDraftStep[]) => void
}

export function ApprovalDefaultLineEditor({ orgApprovers, steps, onOrgApproversChange, onStepsChange }: Props) {
  const members = useAllMembers('ALL')
  const [picked, setPicked] = useState<Record<number, string>>({})
  const [openIndex, setOpenIndex] = useState<number | null>(null)
  const names = useMemo(() => {
    const map = new Map<number, string>()
    for (const m of members.data ?? []) map.set(m.userId, m.name)
    for (const [id, name] of Object.entries(picked)) map.set(Number(id), name)
    return map
  }, [members.data, picked])

  const patch = (index: number, next: ApprovalFormDraftStep) => onStepsChange(replaceAt(steps, index, next))

  return (
    <div className="space-y-3" data-testid="approval-default-line-editor">
      <label className="flex items-center gap-2 text-sm">
        <Checkbox checked={orgApprovers} onCheckedChange={(v) => onOrgApproversChange(v === true)} />
        조직 결재자를 자동으로 넣기
      </label>
      {steps.length === 0 && <p className="text-sm text-muted-foreground">고정 단계가 없습니다. 기안자가 결재선을 직접 정합니다.</p>}
      {steps.map((s, i) => {
        const n = i + 1
        // 같은 사람을 두 번 넣을 수 없으므로 다른 단계의 사람은 고를 수 없게 한다.
        const others = new Set(steps.flatMap((o, j) => (j !== i && o.userId != null ? [o.userId] : [])))
        return (
          <div key={i} className="flex flex-wrap items-center gap-2 rounded-md border p-2" data-testid={`approval-step-${i}`}>
            <select
              aria-label={`${n}번째 단계 종류`}
              className={nativeSelectClass}
              value={s.kind}
              onChange={(e) => patch(i, { ...s, kind: e.target.value as ApprovalStepKind })}
            >
              {KINDS.map((k) => (
                <option key={k} value={k}>{STEP_KIND_LABELS[k]}</option>
              ))}
            </select>
            <MemberSearchPopover
              open={openIndex === i}
              onOpenChange={(o) => setOpenIndex(o ? i : null)}
              existingMemberIds={others}
              existingLabel="(다른 단계에 있음)"
              onSelect={(u) => {
                setPicked((prev) => ({ ...prev, [u.id]: u.name }))
                patch(i, { ...s, userId: u.id })
                setOpenIndex(null)
              }}
              trigger={
                <Button type="button" variant="outline" size="sm">
                  {s.userId == null ? '사람 고르기' : (names.get(s.userId) ?? `알 수 없는 사용자 #${s.userId}`)}
                </Button>
              }
            />
            <div className="ml-auto flex items-center">
              <RowActions
                label={`${n}번째 단계`}
                isFirst={i === 0}
                isLast={i === steps.length - 1}
                onMove={(d) => onStepsChange(moveItem(steps, i, d))}
                onRemove={() => onStepsChange(steps.filter((_, j) => j !== i))}
              />
            </div>
          </div>
        )
      })}
      <Button type="button" variant="outline" disabled={steps.length >= MAX_STEPS} onClick={() => onStepsChange([...steps, { kind: 'APPROVAL', userId: null }])}>
        <Plus className="h-4 w-4" />
        단계 추가
      </Button>
    </div>
  )
}
