// 결재 양식 편집 › 「기본 결재선」 편집기(WP-3192) — 조직 결재자 자동 포함 여부와 고정 단계(결재·합의·참조) 최대 10개.
// 사람 이름은 구성원 디렉터리(useAllMembers)로 id → 이름을 풀고, 방금 고른 사람은 목록이 오기 전에도 보이게 따로 기억한다.
// (/users/avatars 는 그림 주소만 있고 이름이 없어 쓰지 않는다.)
import { useMemo, useState } from 'react'

import { ApprovalStepRows } from '@/components/approval-app/ApprovalStepRows'
import { Checkbox } from '@/components/ui/checkbox'
import { useAllMembers } from '@/hooks/queries/useMembers'
import type { ApprovalFormDraftStep } from '@/lib/approvalFormDraft'

/** 서버 상한 — 고정 단계는 10개까지. */
const MAX_STEPS = 10

interface Props {
  orgApprovers: boolean
  steps: ApprovalFormDraftStep[]
  onOrgApproversChange: (v: boolean) => void
  onStepsChange: (steps: ApprovalFormDraftStep[]) => void
}

export function ApprovalDefaultLineEditor({ orgApprovers, steps, onOrgApproversChange, onStepsChange }: Props) {
  const members = useAllMembers('ALL')
  const [picked, setPicked] = useState<Record<number, string>>({})
  const names = useMemo(() => {
    const map = new Map<number, string>()
    for (const m of members.data ?? []) map.set(m.userId, m.name)
    for (const [id, name] of Object.entries(picked)) map.set(Number(id), name)
    return map
  }, [members.data, picked])
  // 공용 단계 줄은 이름까지 든 모양을 쓴다 — 초안에는 id 만 남긴다.
  const rows = steps.map((s) => ({ ...s, userName: s.userId == null ? null : (names.get(s.userId) ?? null) }))

  return (
    <div className="space-y-3" data-testid="approval-default-line-editor">
      <label className="flex items-center gap-2 text-sm">
        <Checkbox checked={orgApprovers} onCheckedChange={(v) => onOrgApproversChange(v === true)} />
        조직 결재자를 자동으로 넣기
      </label>
      {steps.length === 0 && <p className="text-sm text-muted-foreground">고정 단계가 없습니다. 기안자가 결재선을 직접 정합니다.</p>}
      <ApprovalStepRows
        steps={rows}
        max={MAX_STEPS}
        onChange={(next) => {
          setPicked((prev) => {
            const merged = { ...prev }
            for (const s of next) if (s.userId != null && s.userName != null) merged[s.userId] = s.userName
            return merged
          })
          onStepsChange(next.map((s) => ({ kind: s.kind, userId: s.userId })))
        }}
      />
    </div>
  )
}
