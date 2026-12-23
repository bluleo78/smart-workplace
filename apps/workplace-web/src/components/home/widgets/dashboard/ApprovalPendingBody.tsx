// 홈 위젯 「결재 대기」(WP-3196) — 내 차례인 결재 문서를 count 건 보이고, 행에서 바로 승인·반려한다.
// 머리의 건수 배지(ApprovalPendingCount)는 카드가 제목 옆에 그린다. 바로 처리 단추는 알림 행과 같은 ApprovalQuickActions.
import { ClipboardCheck } from 'lucide-react'
import { Link } from 'react-router-dom'

import { UrgentMark } from '@/components/approval-app/ApprovalDocumentTable'
import { ApprovalQuickActions } from '@/components/approval-app/ApprovalQuickActions'
import { HOME_FOCUS_RING } from '@/components/home/focusRing'
import { Skeleton } from '@/components/ui/skeleton'
import { useApprovalBoxCount, useApprovalBoxTop } from '@/hooks/queries/useApproval'
import { boxPath, documentPath } from '@/lib/approval/boxes'
import { HIT_AREA_Y_COARSE } from '@/lib/hitArea'
import { showsLoadError } from '@/lib/queryFailure'
import type { ApprovalDocumentSummary } from '@/types/approval'

import { WidgetError } from '../WidgetError'
import { WidgetEmptyState } from './WidgetEmptyState'
import { WidgetHeaderCount } from './WidgetHeaderCount'

const ALL_LINK = { label: '결재 대기 전체 보기', to: boxPath('pending') }

/** 제목 옆 빨간 건수 배지 — 보이는 행 수가 아니라 결재 대기 전체 수. 0 이면 없다. 낭독은 맨 숫자 대신 「N건」. */
export function ApprovalPendingCount() {
  const { data: total = 0 } = useApprovalBoxCount('PENDING')
  return <WidgetHeaderCount total={total} testId="dash-approval-count" />
}

export default function ApprovalPendingBody({
  count = 5,
  previewData,
}: {
  count?: number
  previewData?: ApprovalDocumentSummary[]
}) {
  const query = useApprovalBoxTop('PENDING', count, { enabled: !previewData })
  const { data, isLoading, refetch } = query
  // 실패 안내는 로딩보다 먼저 본다 — 다시 부르는 동안에도 안내를 둬야 다시 시도의 초점이 남는다.
  if (!previewData && showsLoadError(query))
    return <WidgetError onRetry={() => refetch()} retrying={query.isFetching} testId="dash-approval-error" />
  if (!previewData && isLoading)
    return (
      <div aria-busy="true" aria-label="불러오는 중">
        <Skeleton className="h-20 w-full" />
      </div>
    )

  const docs = previewData ?? data?.items ?? []
  if (docs.length === 0)
    return (
      <WidgetEmptyState
        icon={ClipboardCheck}
        tone="positive"
        title="결재할 문서가 없습니다"
        description="내 차례가 된 결재 문서가 여기에 모입니다"
        cta={ALL_LINK}
        testId="dash-approval-empty"
      />
    )

  return (
    <div data-testid="dash-approval">
      <ul className="space-y-0.5">
        {docs.map((doc) => (
          <li key={doc.id} data-testid="dash-approval-row" className="rounded px-1 py-1.5 hover:bg-muted/50">
            <Link
              to={documentPath(doc.id, 'pending')}
              aria-label={`문서 열기: ${doc.title}`}
              className={`block rounded ${HOME_FOCUS_RING}`}
            >
              <span className="flex items-center gap-1.5">
                {doc.urgent && <UrgentMark />}
                <span className="truncate text-sm font-medium" title={doc.title}>
                  {doc.title}
                </span>
              </span>
              <span className="block truncate text-xs text-muted-foreground">
                {[doc.docNumber, doc.drafterName].filter(Boolean).join(' · ')}
              </span>
            </Link>
            {/* 내 차례 종류를 모르는(null) 행은 단추 없이 링크만 둔다. 위젯 추가 미리보기(previewData)는 고정 목데이터라 실제 결재 요청이 나가지 않게 단추를 그리지 않는다. */}
            {!previewData && doc.myTurnKind && (
              <div className="mt-1">
                <ApprovalQuickActions documentId={doc.id} kind={doc.myTurnKind} version={doc.version} compact />
              </div>
            )}
          </li>
        ))}
      </ul>
      <Link
        to={ALL_LINK.to}
        className={`mt-2 inline-block rounded px-1 py-1 text-xs text-ai-accent hover:underline ${HOME_FOCUS_RING} ${HIT_AREA_Y_COARSE}`}
      >
        {ALL_LINK.label}
      </Link>
    </div>
  )
}
