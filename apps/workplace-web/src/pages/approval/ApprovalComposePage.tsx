// 새 기안(/approval/new)·임시 저장 고치기(/approval/documents/:id/edit) 화면(WP-3193) — 양식·문서를 받아 작성 폼을 연다.
// 폼은 열 때 받은 문서를 붙잡고 뒤의 재조회로 다시 채우지 않는다 — 쓰던 내용을 지키고, 연 때의 version 으로 저장해 그사이 바뀌었으면 409 로 안다.
import { FileText } from 'lucide-react'
import { useState } from 'react'
import { Navigate, useParams } from 'react-router-dom'

import { ApprovalDocumentError } from '@/components/approval-app/ApprovalDocumentError'
import { ComposeForm } from '@/components/approval-app/ComposeForm'
import { EmptyState } from '@/components/layout/EmptyState'
import { Page } from '@/components/layout/Page'
import { LoadErrorState } from '@/components/LoadErrorState'
import { Skeleton } from '@/components/ui/skeleton'
import { useApprovalDocument } from '@/hooks/queries/useApproval'
import { useApprovalForms } from '@/hooks/queries/useApprovalCompose'
import { boxPath, documentPath, parseDocumentId } from '@/lib/approval/boxes'
import type { ApprovalDocument } from '@/types/approval'

/** 폼 하나의 수명 — startId 는 폼을 연 때의 주소(없으면 새 기안), created 는 그 폼이 만든 문서. */
interface Session {
  seq: number
  startId: string | undefined
  addressId: string | undefined
  created: number | null
}

export function ApprovalComposePage() {
  const { id } = useParams()
  const [session, setSession] = useState<Session>({ seq: 0, startId: id, addressId: id, created: null })
  // 새 기안이 저장돼 그 문서의 고치기 주소가 된 것만 같은 폼으로 잇는다. 그 밖의 주소 변화(다른 문서·다시 새 기안)는 새 폼이다.
  if (session.addressId !== id) {
    const continues = session.addressId === undefined && session.created != null && parseDocumentId(id) === session.created
    setSession(
      continues ? { ...session, addressId: id } : { seq: session.seq + 1, startId: id, addressId: id, created: null },
    )
  }
  return session.startId === undefined ? (
    <ComposeLoader key={session.seq} onCreated={(created) => setSession((s) => ({ ...s, created }))} />
  ) : (
    <EditLoader key={session.seq} id={parseDocumentId(session.startId)} />
  )
}

/** 고칠 문서를 받는다 — 내가 고칠 수 없으면(상신됨·남의 문서) 문서 화면으로 보낸다. */
function EditLoader({ id }: { id: number | null }) {
  const query = useApprovalDocument(id, { fresh: true })
  // 화면을 열 때 이미 있던 캐시의 시각 — 이보다 새 응답으로만 폼을 연다(옛 값·옛 version 으로 열지 않게).
  const [cachedAt] = useState(query.dataUpdatedAt)
  const [opened, setOpened] = useState<ApprovalDocument | null>(null)
  const latest = query.dataUpdatedAt > cachedAt ? query.data : undefined
  if (!opened && latest?.myActions.includes('EDIT')) setOpened(latest)
  if (opened) return <ComposeLoader doc={opened} />
  if (id == null || query.isError) return <ApprovalDocumentError id={id} query={query} backPath={boxPath('my-drafts')} />
  if (!latest) return <ComposeLoading />
  return <Navigate to={documentPath(id)} replace />
}

/** 양식 목록을 받아 폼을 연다. 고칠 때는 쓸 수 있는 양식이 하나도 없어도 문서의 양식으로 연다. */
function ComposeLoader({ doc, onCreated }: { doc?: ApprovalDocument; onCreated?: (id: number) => void }) {
  const forms = useApprovalForms()
  if (!forms.data) {
    if (!forms.isError) return <ComposeLoading />
    return <LoadErrorState title="결재 양식을 불러오지 못했습니다" queries={[forms]} error={forms.error} testId="approval-forms-error" />
  }
  // 이미 연 새 기안은 양식이 모두 꺼져도 닫지 않아야 하므로, 빈 목록 안내는 폼이 처음 열리기 전에만 보인다(OpenedCompose).
  return <OpenedCompose forms={forms.data} doc={doc} onCreated={onCreated} />
}

function OpenedCompose(props: Parameters<typeof ComposeForm>[0]) {
  const [opened, setOpened] = useState(false)
  if (!opened && (props.doc || props.forms.length > 0)) setOpened(true)
  if (opened) return <ComposeForm {...props} />
  return (
    <Page width="settings">
      <Page.Header title="새 기안" mobileActions={null} />
      <Page.Body>
        <EmptyState
          icon={FileText}
          title="사용할 수 있는 양식이 없습니다"
          description="관리자에게 결재 양식을 켜 달라고 요청하세요."
          className="gap-2 py-16"
        />
      </Page.Body>
    </Page>
  )
}

/** 폼을 열기 전 — 불러오는 중. */
function ComposeLoading() {
  return (
    <Page width="settings">
      <Page.Header mobileActions={null} />
      <Page.Body>
        <div role="status" aria-label="불러오는 중" className="space-y-3">
          <Skeleton className="h-9 w-2/3" />
          <Skeleton className="h-64 w-full" />
        </div>
      </Page.Body>
    </Page>
  )
}
