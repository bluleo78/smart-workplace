// 결재 문서 화면(WP-3194) — 브레드크럼·처리 단추, 메타·제목, 결재란, 칸 값, 의견·이력, 결재 의견 입력.
// 처리 단추는 서버 myActions 로만 보인다(화면이 상태로 따로 판정하지 않는다).
import { Link, useParams, useSearchParams } from 'react-router-dom'

import { useApprovalActionParts } from '@/components/approval-app/ApprovalActionBar'
import { ApprovalAttachments } from '@/components/approval-app/ApprovalAttachments'
import { ApprovalDocumentError } from '@/components/approval-app/ApprovalDocumentError'
import { UrgentMark } from '@/components/approval-app/ApprovalDocumentTable'
import { ApprovalFieldTable } from '@/components/approval-app/ApprovalFieldTable'
import { ApprovalHistory } from '@/components/approval-app/ApprovalHistory'
import { ApprovalLineTable } from '@/components/approval-app/ApprovalLineTable'
import { Breadcrumb } from '@/components/layout/Breadcrumb'
import { Page } from '@/components/layout/Page'
import { useRegisterMobilePageHeading } from '@/components/mobile/MobilePageHeadingContext'
import { Skeleton } from '@/components/ui/skeleton'
import { useApprovalDocument } from '@/hooks/queries/useApproval'
import { useAllMembers } from '@/hooks/queries/useMembers'
import { useAuth } from '@/hooks/useAuth'
import { useDocumentTitle } from '@/hooks/useDocumentTitle'
import { useIsMobile } from '@/hooks/useIsMobile'
import { isNotFoundOrForbiddenError } from '@/lib/api-error'
import { boxBackPath, type BoxDef, boxFromSlug, parseDocumentId } from '@/lib/approval/boxes'
import { displayTitle } from '@/lib/approval/display'
import { formatDateTimeMinute } from '@/lib/formatters'
import type { ApprovalDocument } from '@/types/approval'

export function ApprovalDocumentPage() {
  const { id } = useParams()
  // 문서를 옮기면 새로 띄운다 — 의견·확인 상자가 앞 문서 것을 물려받지 않게.
  return <ApprovalDocumentView key={id} id={parseDocumentId(id)} />
}

function ApprovalDocumentView({ id }: { id: number | null }) {
  const query = useApprovalDocument(id)
  const [params] = useSearchParams()
  // 돌아갈 함 — 주소의 ?box= 가 모르는 값이면 결재 대기. 내용 화면도 이 값을 받아 쓴다.
  const box = boxFromSlug(params.get('box') ?? undefined)
  const backPath = boxBackPath(params.get('box'))

  // 다시 조회가 404·403 이면 TanStack Query 가 마지막 문서를 남기므로, 문서 유무보다 먼저 본다 — 볼 수 없게 된 문서의 내용이 남지 않게(WP-3195).
  const gone = query.isError && isNotFoundOrForbiddenError(query.error)
  if (id == null || gone || (query.isError && !query.data)) {
    return <ApprovalDocumentError id={id} query={query} backPath={backPath} />
  }
  if (!query.data) {
    return (
      <Page width="reading">
        <Page.Header />
        <Page.Body>
          <div role="status" aria-label="결재 문서를 불러오는 중" className="space-y-3">
            <Skeleton className="h-7 w-2/3" />
            <Skeleton className="h-32 w-full" />
          </div>
        </Page.Body>
      </Page>
    )
  }
  return <ApprovalDocumentContent doc={query.data} box={box} backPath={backPath} />
}

function ApprovalDocumentContent({ doc, box, backPath }: { doc: ApprovalDocument; box: BoxDef | null; backPath: string }) {
  const isMobile = useIsMobile()
  const { user } = useAuth()
  const members = useAllMembers()
  const parts = useApprovalActionParts(doc)
  useDocumentTitle([displayTitle(doc.title), '결재'])
  // 모바일 상세 바 제목 대신 문서 제목이 화면의 h1 이다.
  useRegisterMobilePageHeading(true)

  const userName = (uid: number) => members.data?.find((m) => m.userId === uid)?.name
  const heldStep = doc.line.find((s) => s.state === 'CURRENT' && s.held)
  const meta = [doc.formName, doc.docNumber, doc.submittedAt ? `기안 ${formatDateTimeMinute(doc.submittedAt)}` : null].filter(Boolean)

  return (
    <Page width="reading">
      <Page.Header
        leading={
          <Breadcrumb
            items={[
              { key: 'box', label: box?.label ?? '결재', to: backPath },
              { key: 'doc', label: doc.docNumber ?? '임시 저장' },
            ]}
          />
        }
        leadingGrow
        actions={isMobile ? undefined : parts.buttons}
        mobileActions={null}
      />
      <Page.Body className="space-y-6">
        <header className="space-y-1">
          {isMobile && (
            <Link to={backPath} className="text-xs text-muted-foreground">
              {box?.label ?? '결재'}
            </Link>
          )}
          <p className="text-sm text-muted-foreground">{meta.join(' · ')}</p>
          <h1 className="text-xl font-semibold break-words">
            {displayTitle(doc.title)}
            {doc.urgent && <UrgentMark className="ml-2 align-middle" />}
          </h1>
        </header>
        <ApprovalLineTable doc={doc} myId={user?.id ?? null} />
        {heldStep && (
          <p role="status" className="rounded-md border bg-muted px-3 py-2 text-sm">
            {heldStep.userName} 님이 보류했습니다{heldStep.comment ? ` — ${heldStep.comment}` : ''}
          </p>
        )}
        {doc.currentApproverUnavailable && (
          <p role="alert" className="rounded-md border border-destructive/40 px-3 py-2 text-sm text-destructive">
            결재자를 처리할 수 없습니다
            {/* 안내는 서버가 실제로 내준 동작(myActions)에 맞춘다 — 회수 단추가 없는데 회수하라고 하지 않게. */}
            {doc.drafterId === user?.id &&
              (doc.myActions.includes('WITHDRAW') ? ' — 회수한 뒤 다시 기안해 주세요' : ' — 관리자에게 문의해 주세요')}
          </p>
        )}
        <ApprovalFieldTable doc={doc} userName={userName} />
        {doc.body && <div className="text-sm break-words whitespace-pre-wrap">{doc.body}</div>}
        <ApprovalAttachments documentId={doc.id} files={doc.attachments ?? []} />
        <ApprovalHistory history={doc.history} />
        {parts.commentField}
        {/* 모바일은 단추 줄을 화면 아래에 붙여 둔다. */}
        {isMobile && parts.buttons && (
          <div className="sticky bottom-0 -mx-4 -mb-4 border-t bg-background px-4 py-2">{parts.buttons}</div>
        )}
      </Page.Body>
      {parts.dialog}
    </Page>
  )
}
