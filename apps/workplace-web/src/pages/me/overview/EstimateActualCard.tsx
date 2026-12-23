// 개요 「추정 대비 실제」 카드(WP-2309) — 최근 28일에 완료한, 지금 내가 맡은 이슈 중 예상 시간을 적은 이슈의 예상·쓴 합계와 어긋남 큰 상위 3건.
// 숫자는 서버가 계산한 값을 그대로 그린다. 넘침(쓴 > 예상)도 색이 아니라 「(150%)」 문구로 말한다.
import { Link } from 'react-router-dom'

import { MENU_ORIGIN_ATTR } from '@/components/overlay/useMenuFocusReturn'
import { issuePath } from '@/lib/appUrl'
import { formatIssueKey } from '@/lib/issueKey'
import { formatMinutes, overflowAwarePercent } from '@/lib/timeTracking'
import type { EstimateActual } from '@/types/meOverview'

import { OverviewCard } from './OverviewCard'

/** 「예상 6시간 · 쓴 7시간 30분 (125%)」 — 합계 줄과 이슈 행이 같은 꼴을 쓴다. 예상이 0 이하면 비율을 뺀다. */
function estimateActualText(estimate: number, spent: number): string {
  // 넘치지 않으면 내림·넘치면 올림 — 반올림이면 1004/1000 이 「(100%)」라 넘침이 경계에서 숨는다(리뷰 후속 #2094).
  const pct = overflowAwarePercent(spent, estimate)
  return `예상 ${formatMinutes(estimate)} · 쓴 ${formatMinutes(spent)}${pct == null ? '' : ` (${pct}%)`}`
}

export function EstimateActualCard({ data }: { data: EstimateActual }) {
  return (
    <OverviewCard testId="overview-estimate-actual" className="space-y-3">
      <h2 className="flex items-baseline gap-2 text-sm font-semibold">
        추정 대비 실제 <span className="text-xs font-normal text-muted-foreground">최근 28일 · 지금 맡은 이슈</span>
      </h2>
      {data.count === 0 ? (
        <p className="py-3 text-center text-sm text-muted-foreground" data-testid="overview-estimate-actual-empty">
          예상을 적은 이슈를 끝내면 여기에 보입니다
        </p>
      ) : (
        <>
          <p className="text-sm tabular-nums" data-testid="overview-estimate-actual-summary">
            {estimateActualText(data.estimateMinutes, data.spentMinutes)}
          </p>
          {/* 목록이 어떤 기준의 상위 3건인지 밝히는 머리말 */}
          <p className="text-xs text-muted-foreground" data-testid="overview-estimate-actual-list-heading">
            많이 어긋난 이슈
          </p>
          <ul className="divide-y divide-border" data-testid="overview-estimate-actual-list" data-row-group="estimate">
            {data.top.map((i) => (
              <li key={i.issueId} {...{ [MENU_ORIGIN_ATTR]: formatIssueKey(i.projectKey, i.number) }}>
                <Link to={issuePath(i.projectKey, i.number)} data-row-title="" className="flex items-center gap-3 rounded px-1 py-2 text-sm hover:bg-muted/50">
                  <span className="min-w-14 shrink-0 whitespace-nowrap text-xs text-muted-foreground sm:w-20">
                    {i.projectKey}-{i.number}
                  </span>
                  <span className="min-w-0 flex-1 truncate">{i.title}</span>
                  <span className="shrink-0 text-xs tabular-nums text-muted-foreground">{estimateActualText(i.estimateMinutes, i.spentMinutes)}</span>
                </Link>
              </li>
            ))}
          </ul>
        </>
      )}
    </OverviewCard>
  )
}
