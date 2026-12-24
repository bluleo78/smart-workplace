// 기안 화면 결재선의 읽기 보기(WP-3399) — 결재·합의는 번호 붙은 순서로, 참조는 번호 없이 따로 보인다.
// 보이는 모양만 나눌 뿐 보내는 단계 순서는 바꾸지 않는다.
import { Badge } from '@/components/ui/badge'
import { UserAvatar } from '@/components/users/UserAvatar'
import { type ComposeStep, orderedSteps } from '@/lib/approval/compose'
import { unknownUserLabel } from '@/lib/approval/display'
import { STEP_KIND_LABELS } from '@/lib/approvalFormDraft'

const nameOf = (s: ComposeStep) => (s.userId == null ? '사람 미지정' : (s.userName ?? unknownUserLabel(s.userId)))

export function ComposeLineSteps({ steps }: { steps: ComposeStep[] }) {
  const ordered = orderedSteps(steps)
  const references = steps.filter((s) => s.kind === 'REFERENCE')
  return (
    <div className="min-w-0 space-y-3">
      {ordered.length > 0 && (
        <ol aria-label="결재선 단계" className="space-y-3">
          {ordered.map((s, i) => {
            const name = nameOf(s)
            return (
              <li key={i} className="relative flex min-w-0 items-center gap-2 text-sm">
                {/* 순서는 목록이 읽어 주므로 원 안의 번호는 눈으로만 본다. */}
                <span
                  aria-hidden="true"
                  data-part="number"
                  className="flex size-6 shrink-0 items-center justify-center rounded-full border text-xs font-medium text-muted-foreground"
                >
                  {i + 1}
                </span>
                {/* 다음 번호 원까지 잇는 세로선 — 줄 간격(space-y-3)만큼. */}
                {i < ordered.length - 1 && <span aria-hidden="true" className="absolute top-full left-3 h-3 w-px bg-border" />}
                {s.userId == null ? (
                  <span aria-hidden="true" className="size-6 shrink-0 rounded-full border border-dashed" />
                ) : (
                  <UserAvatar user={{ id: s.userId, username: name, name }} decorative />
                )}
                <span data-part="name" className="min-w-0 flex-1 truncate" title={name}>
                  {name}
                </span>
                <Badge variant="outline">{STEP_KIND_LABELS[s.kind]}</Badge>
              </li>
            )
          })}
        </ol>
      )}
      {references.length > 0 && (
        <div className="min-w-0 space-y-1">
          <p className="text-xs text-muted-foreground">{STEP_KIND_LABELS.REFERENCE}</p>
          <ul aria-label={STEP_KIND_LABELS.REFERENCE} className="flex min-w-0 flex-wrap gap-1">
            {references.map((s, i) => (
              <li key={i} className="max-w-full truncate rounded-full bg-muted px-2 py-0.5 text-xs" title={nameOf(s)}>
                {nameOf(s)}
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  )
}
