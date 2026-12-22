// 결재란(WP-3194) — 기안자 칸과 결재·합의 칸을 가로로 늘어놓는다. 칸마다 위 「결재」·「합의」 머리(순번은 보이지 않는다 — 서버 seq 는 0부터라 참조 단계가 끼면 건너뛴다) / 가운데 처리·시각 / 아래 이름.
// 참조 단계는 결재란에 넣지 않고 표 밑 한 줄로 쓴다. 지금 차례 칸은 aria-current="step" 과 강조 배경으로 보인다.
import { stepCellText, stepHeader } from '@/lib/approval/display'
import { EMPTY_GLYPH, formatMonthDayClock } from '@/lib/formatters'
import { cn } from '@/lib/utils'
import type { ApprovalDocument } from '@/types/approval'

const cellClass = 'border px-3 py-2 text-center align-middle'

export function ApprovalLineTable({ doc, myId }: { doc: ApprovalDocument; myId: number | null }) {
  const steps = doc.line.filter((s) => s.kind !== 'REFERENCE').sort((a, b) => a.seq - b.seq)
  const references = doc.line.filter((s) => s.kind === 'REFERENCE').sort((a, b) => a.seq - b.seq)
  // 내 칸은 이름 대신 「나」 — 누구의 차례인지 한눈에.
  const nameOf = (userId: number, name: string) => (userId === myId ? '나' : name)

  return (
    <div className="space-y-2">
      <div className="overflow-x-auto">
        <table role="table" aria-label="결재란" className="border-collapse text-sm">
          <thead>
            <tr>
              <th scope="col" className={cn(cellClass, 'bg-muted text-xs font-medium text-muted-foreground')}>
                기안
              </th>
              {steps.map((s) => (
                <th
                  key={`${s.seq}-${s.userId}`}
                  scope="col"
                  className={cn(cellClass, 'text-xs font-medium', s.state === 'CURRENT' ? 'bg-accent text-foreground' : 'bg-muted text-muted-foreground')}
                >
                  {stepHeader(s.kind)}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            <tr>
              <td className={cn(cellClass, 'min-w-24')}>{doc.submittedAt ? formatMonthDayClock(doc.submittedAt) : EMPTY_GLYPH}</td>
              {steps.map((s) => (
                <td
                  key={`${s.seq}-${s.userId}`}
                  aria-current={s.state === 'CURRENT' ? 'step' : undefined}
                  className={cn(cellClass, 'min-w-24', s.state === 'CURRENT' && 'bg-accent font-medium')}
                >
                  <div>
                    {s.state === 'APPROVED' || s.state === 'AGREED' ? <span aria-hidden="true">✓ </span> : null}
                    {stepCellText(s)}
                  </div>
                  {s.actedAt && <div className="text-xs text-muted-foreground">{formatMonthDayClock(s.actedAt)}</div>}
                </td>
              ))}
            </tr>
            <tr>
              <td className={cn(cellClass, 'text-muted-foreground')}>{nameOf(doc.drafterId, doc.drafterName)}</td>
              {steps.map((s) => (
                <td key={`${s.seq}-${s.userId}`} className={cn(cellClass, 'text-muted-foreground', s.state === 'CURRENT' && 'bg-accent')}>
                  {nameOf(s.userId, s.userName)}
                </td>
              ))}
            </tr>
          </tbody>
        </table>
      </div>
      {references.length > 0 && (
        <p className="text-sm text-muted-foreground">참조 {references.map((r) => nameOf(r.userId, r.userName)).join(', ')}</p>
      )}
    </div>
  )
}
