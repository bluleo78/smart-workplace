// 결재선 단계 편집 줄(WP-3192·WP-3193) — 양식의 고정 단계와 기안의 결재선이 함께 쓴다.
// 줄마다 종류(결재·합의·참조)·사람·위/아래/삭제, 끝에 「단계 추가」. 사람은 활성 구성원(사람)만 고른다.
import { Plus } from 'lucide-react'
import { useState } from 'react'

import { Button } from '@/components/ui/button'
import { type ComposeStep, firstUnpicked, stepLabel } from '@/lib/approval/compose'
import { unknownUserLabel } from '@/lib/approval/display'
import { moveItem, replaceAt, STEP_KIND_LABELS } from '@/lib/approvalFormDraft'
import { MemberSearchPopover } from '@/pages/projects/components/MemberSearchPopover'
import { nativeSelectClass, RowActions } from '@/pages/settings/apps/approvalEditorParts'
import type { StepKind } from '@/types/approval'

const KINDS = Object.keys(STEP_KIND_LABELS) as StepKind[]

interface Props {
  steps: ComposeStep[]
  onChange: (steps: ComposeStep[]) => void
  /** 만들 수 있는 단계 수. */
  max: number
  /** 후보에서 아예 빼는 사람(기안자 본인). */
  excludeUserIds?: Set<number>
}

export function ApprovalStepRows({ steps, onChange, max, excludeUserIds }: Props) {
  const [openIndex, setOpenIndex] = useState<number | null>(null)
  const missing = firstUnpicked(steps)
  const patch = (index: number, next: ComposeStep) => onChange(replaceAt(steps, index, next))

  return (
    <div className="min-w-0 space-y-3">
      {steps.map((s, i) => {
        const label = stepLabel(steps, i)
        // 같은 사람을 두 번 넣을 수 없으므로 다른 단계의 사람은 고를 수 없게 한다.
        const others = new Set(steps.flatMap((o, j) => (j !== i && o.userId != null ? [o.userId] : [])))
        return (
          <div key={i} className="flex min-w-0 flex-wrap items-center gap-2 rounded-md border p-2" data-testid={`approval-step-${i}`}>
            <select
              aria-label={`${label} 종류`}
              className={nativeSelectClass}
              value={s.kind}
              onChange={(e) => patch(i, { ...s, kind: e.target.value as StepKind })}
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
              excludeUserIds={excludeUserIds}
              onSelect={(u) => {
                patch(i, { ...s, userId: u.id, userName: u.name })
                setOpenIndex(null)
              }}
              trigger={
                // data-error-focus — 사람이 빠져 상신이 막히면 작성 화면이 오류 문구가 가리키는 이 단추로 초점을 옮긴다.
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  className="max-w-full min-w-0"
                  data-step-person
                  data-error-focus={i === missing || undefined}
                >
                  <span className="truncate">{s.userId == null ? '사람 고르기' : (s.userName ?? unknownUserLabel(s.userId))}</span>
                </Button>
              }
            />
            <div className="ml-auto flex items-center">
              <RowActions
                label={label}
                isFirst={i === 0}
                isLast={i === steps.length - 1}
                onMove={(d) => onChange(moveItem(steps, i, d))}
                onRemove={() => onChange(steps.filter((_, j) => j !== i))}
              />
            </div>
          </div>
        )
      })}
      <Button
        type="button"
        variant="outline"
        disabled={steps.length >= max}
        onClick={() => onChange([...steps, { kind: 'APPROVAL', userId: null, userName: null }])}
      >
        <Plus className="h-4 w-4" />
        단계 추가
      </Button>
    </div>
  )
}
