// 결재 의견·이력(WP-3194) — 최신이 위. 처리자·동작·의견은 historyLine 이 한 줄로 만든다.
import { historyLine } from '@/lib/approval/display'
import { formatDateTimeMinute } from '@/lib/formatters'
import type { HistoryEntry } from '@/types/approval'

export function ApprovalHistory({ history }: { history: HistoryEntry[] }) {
  // 서버 순서에 기대지 않고 시각 내림차순으로 — 같은 시각이면 나중 항목이 위.
  // 행 key 는 서버 목록의 원래 자리(i) — 시각·동작·처리자가 모두 같은 두 줄도 겹치지 않는다.
  const ordered = history
    .map((h, i) => ({ h, i }))
    .sort((a, b) => Date.parse(b.h.at) - Date.parse(a.h.at) || b.i - a.i)
  return (
    <section aria-labelledby="approval-history-title" className="space-y-2">
      <h2 id="approval-history-title" className="text-sm font-semibold">
        의견·이력
      </h2>
      <ul className="space-y-1 text-sm">
        {ordered.map(({ h: entry, i }) => {
          const line = historyLine(entry)
          return (
            <li key={i} className="flex gap-3">
              <time dateTime={line.at} className="shrink-0 text-xs text-muted-foreground tabular-nums">
                {formatDateTimeMinute(line.at)}
              </time>
              <span className="break-words whitespace-pre-wrap">{line.text}</span>
            </li>
          )
        })}
      </ul>
    </section>
  )
}
