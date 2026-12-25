// 홈 위젯 「결재 대기」(WP-3196) — 내 차례인 결재 문서를 count 건 보이고, 행에서 바로 승인·반려한다.
// 머리의 건수 배지(ApprovalPendingCount)는 카드가 제목 옆에 그린다. 바로 처리 단추는 알림 행과 같은 ApprovalQuickActions.
import { ClipboardCheck } from 'lucide-react'
import { useCallback, useRef, useState } from 'react'
import { Link } from 'react-router-dom'

import { UrgentMark } from '@/components/approval-app/ApprovalDocumentTable'
import { ApprovalQuickActions } from '@/components/approval-app/ApprovalQuickActions'
import { HOME_FOCUS_RING } from '@/components/home/focusRing'
import { Skeleton } from '@/components/ui/skeleton'
import { useApprovalBoxCount, useApprovalBoxTop } from '@/hooks/queries/useApproval'
import { useListFocusRescue } from '@/hooks/useListFocusRescue'
import { boxPath, documentPath } from '@/lib/approval/boxes'
import { HIT_AREA_Y_COARSE } from '@/lib/hitArea'
import type { ApprovalDocumentSummary } from '@/types/approval'

import { useWidgetLoadError } from '../useWidgetLoadError'
import { WidgetError } from '../WidgetError'
import { WidgetEmptyState } from './WidgetEmptyState'
import { WidgetHeaderCount } from './WidgetHeaderCount'

const ALL_LINK = { label: '결재 대기 전체 보기', to: boxPath('pending') }

/** 제목 옆 빨간 건수 배지 — 보이는 행 수가 아니라 결재 대기 전체 수. 0 이면 없다. 낭독은 맨 숫자 대신 「N건」. */
export function ApprovalPendingCount() {
  const { data: total = 0 } = useApprovalBoxCount('PENDING')
  return <WidgetHeaderCount total={total} testId="dash-approval-count" />
}

/** 초점 복구 훅의 행 표식과, 행 안에서 초점을 받을 문서 링크. */
const ROW_SELECTOR = '[data-dash-approval-row]'
const rowLink = (row: HTMLElement) => row.querySelector<HTMLElement>('a')

/** 목록에서의 자리를 함께 기억한 문서. */
interface Placed {
  doc: ApprovalDocumentSummary
  index: number
}

export default function ApprovalPendingBody({
  count = 5,
  previewData,
}: {
  count?: number
  previewData?: ApprovalDocumentSummary[]
}) {
  const query = useApprovalBoxTop('PENDING', count, { enabled: !previewData })
  const { data, isLoading } = query
  // 첫 조회 실패·연결 끊김(WP-3604) — 미리보기는 조회를 쓰지 않는다.
  const loadError = useWidgetLoadError(previewData ? [] : [query])
  // 반려 의견을 쓰는 중인 행 — 그사이 목록이 갱신돼 이 문서가 빠져도(다른 곳에서 처리·앞에 새 문서) 쓰던 글이 사라지지 않게 제자리에 둔다.
  // 여러 행에서 함께 쓸 수 있어 목록으로 둔다 — 한 행을 처리해도 다른 행의 글은 지켜진다.
  const [writing, setWriting] = useState<Placed[]>([])
  const stopWriting = (id: number) => setWriting((prev) => prev.filter((w) => w.doc.id !== id))
  const wrapper = useRef<HTMLDivElement>(null)

  const listed = previewData ?? data?.items ?? []
  const inList = (id: number) => listed.some((d) => d.id === id)
  const docs = writing
    .filter((w) => !inList(w.doc.id))
    .sort((a, b) => a.index - b.index)
    .reduce((rows, w) => [...rows.slice(0, w.index), w.doc, ...rows.slice(w.index)], listed)

  // 처리·취소로 행이 빠져 초점이 갈 곳을 잃으면 같은 자리 행의 링크로, 남은 행이 없으면 빈 상태의 링크로 잇는다.
  const emptyLink = useCallback(() => wrapper.current?.querySelector<HTMLElement>('a') ?? null, [])
  const setRescueList = useListFocusRescue(docs.map((d) => d.id).join('|'), emptyLink, ROW_SELECTOR, rowLink)
  const wrapperRef = useCallback(
    (el: HTMLDivElement | null) => {
      wrapper.current = el
      setRescueList(el)
    },
    [setRescueList],
  )

  // 실패·끊김 안내는 로딩보다 먼저 본다 — 다시 부르는 동안에도 안내를 둬야 다시 시도의 초점이 남는다.
  // 의견을 쓰는 중이면 재조회가 실패·끊기거나 건수 설정이 바뀌어 새로 불러와도 그 행을 그대로 둔다.
  if (writing.length === 0 && loadError) return <WidgetError {...loadError} testId="dash-approval-error" />
  if (!previewData && writing.length === 0 && isLoading)
    return (
      <div aria-busy="true" aria-label="불러오는 중">
        <Skeleton className="h-20 w-full" />
      </div>
    )

  if (docs.length === 0)
    return (
      <div ref={wrapperRef}>
        <WidgetEmptyState
          icon={ClipboardCheck}
          tone="positive"
          title="결재할 문서가 없습니다"
          description="내 차례인 결재 문서가 여기에 표시됩니다"
          cta={ALL_LINK}
          testId="dash-approval-empty"
        />
      </div>
    )

  return (
    <div ref={wrapperRef} data-testid="dash-approval">
      <ul className="space-y-0.5">
        {docs.map((doc, index) => (
          <li key={doc.id} data-dash-approval-row data-testid="dash-approval-row" className="rounded px-1 py-1.5 hover:bg-muted/50">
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
                <ApprovalQuickActions
                  documentId={doc.id}
                  title={doc.title}
                  kind={doc.myTurnKind}
                  version={doc.version}
                  compact
                  onDone={() => stopWriting(doc.id)}
                  // 이미 처리된 문서면 보낼 수 없는 의견이라 더 붙잡지 않는다 — 다시 읽은 목록대로 행이 빠진다.
                  onStale={() => stopWriting(doc.id)}
                  onOpenChange={(open) => (open ? setWriting((prev) => [...prev, { doc, index }]) : stopWriting(doc.id))}
                />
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
