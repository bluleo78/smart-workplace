// 결재 함 목록 페이지(WP-3194) — 슬러그의 함을 20건씩 쪽으로 보인다. 쪽은 주소(?page=)에 둔다. 「내 기안」 함에는 상태 필터를 얹는다(WP-3399).
import { FileText } from 'lucide-react'
import { useEffect, useEffectEvent } from 'react'
import { useParams } from 'react-router-dom'

import { ApprovalDocumentTable } from '@/components/approval-app/ApprovalDocumentTable'
import { MyStatusFilter } from '@/components/approval-app/MyStatusFilter'
import { usePageParam } from '@/components/board-app/usePageParam'
import { EmptyState } from '@/components/layout/EmptyState'
import { Page } from '@/components/layout/Page'
import { LoadErrorState } from '@/components/LoadErrorState'
import { SimplePagination } from '@/components/ui/simple-pagination'
import { Skeleton } from '@/components/ui/skeleton'
import { useApprovalBox } from '@/hooks/queries/useApproval'
import { type BoxDef, boxFromSlug, menuItemOf, MY_STATUS_SLUGS } from '@/lib/approval/boxes'

const PAGE_SIZE = 20

/** 메뉴마다 새로 그린다 — 앞 함의 화면 상태가 옮겨 가지 않게. */
export function ApprovalBoxPage() {
  const slug = useParams().box
  const def = boxFromSlug(slug)
  if (!def) {
    return (
      <Page>
        <Page.Header title="결재" />
        <Page.Body>
          <EmptyState icon={FileText} title="없는 결재함입니다" className="gap-3 py-16" />
        </Page.Body>
      </Page>
    )
  }
  // key 는 메뉴 단위 — 「내 기안」에서 상태를 바꿔도 필터가 남아 초점을 잃지 않는다. 목록·쪽은 쿼리 키와 주소를 따라 바뀐다.
  return <ApprovalBoxView key={menuItemOf(def.slug)?.slug} def={def} />
}

function ApprovalBoxView({ def }: { def: BoxDef }) {
  const [page, setPage] = usePageParam()
  const query = useApprovalBox(def.box, page)
  const data = query.data

  // 범위를 넘은 쪽 번호(그사이 건수가 줄었거나 주소를 고침)는 마지막 쪽으로 — 이력에는 쌓지 않는다.
  const totalPages = data ? Math.ceil(data.total / PAGE_SIZE) : 0
  const lastPage = Math.max(totalPages - 1, 0)
  const outOfRange = data != null && page > lastPage
  const clamp = useEffectEvent((to: number) => setPage(to, { replace: true }))
  useEffect(() => {
    if (outOfRange) clamp(lastPage)
  }, [outOfRange, lastPage])

  let body
  if (query.isError && !data) {
    body = <LoadErrorState title="결재 문서 목록을 불러오지 못했습니다" queries={[query]} error={query.error} testId="approval-box-error" />
  } else if (!data || outOfRange) {
    body = (
      <div role="status" aria-label="결재 문서 목록을 불러오는 중" className="space-y-2">
        {Array.from({ length: 5 }, (_, i) => (
          <Skeleton key={i} className="h-10 w-full" />
        ))}
      </div>
    )
  } else if (data.total === 0) {
    body = <EmptyState icon={FileText} title={def.emptyText} className="gap-3 py-16" />
  } else {
    body = (
      <div className="space-y-4">
        <ApprovalDocumentTable documents={data.items} slug={def.slug} />
        <SimplePagination page={page} totalPages={totalPages} onPageChange={setPage} totalElements={data.total} />
      </div>
    )
  }

  return (
    <Page>
      <Page.Header
        title={def.title}
        meta={data && <span className="shrink-0 text-xs text-muted-foreground">{def.subtitle(data.total)}</span>}
      />
      <Page.Body>
        {MY_STATUS_SLUGS.includes(def.slug) && (
          <div className="mb-4">
            <MyStatusFilter slug={def.slug} />
          </div>
        )}
        {body}
      </Page.Body>
    </Page>
  )
}
