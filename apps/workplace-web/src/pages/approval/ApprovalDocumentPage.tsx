// 결재 문서 화면(WP-3194) — 브레드크럼·처리 단추, 메타·제목, 결재란, 칸 값, 의견·이력, 결재 의견 입력.
// 처리 단추는 서버 myActions 로만 보인다(화면이 상태로 따로 판정하지 않는다).
import { FileQuestion, Lock } from 'lucide-react'
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom'

import { useApprovalActionParts } from '@/components/approval-app/ApprovalActionBar'
import { UrgentMark } from '@/components/approval-app/ApprovalDocumentTable'
import { ApprovalFieldTable } from '@/components/approval-app/ApprovalFieldTable'
import { ApprovalHistory } from '@/components/approval-app/ApprovalHistory'
import { ApprovalLineTable } from '@/components/approval-app/ApprovalLineTable'
import { Breadcrumb } from '@/components/layout/Breadcrumb'
import { Page } from '@/components/layout/Page'
import { ResourceErrorState } from '@/components/layout/ResourceErrorState'
import { LoadErrorState } from '@/components/LoadErrorState'
import { useRegisterMobilePageHeading } from '@/components/mobile/MobilePageHeadingContext'
import { Skeleton } from '@/components/ui/skeleton'
import { useApprovalDocument } from '@/hooks/queries/useApproval'
import { useAllMembers } from '@/hooks/queries/useMembers'
import { useAuth } from '@/hooks/useAuth'
import { useDocumentTitle } from '@/hooks/useDocumentTitle'
import { useIsMobile } from '@/hooks/useIsMobile'
import { apiErrorStatus, isNotFoundOrForbiddenError } from '@/lib/api-error'
import { boxBackPath, type BoxDef, boxFromSlug } from '@/lib/approval/boxes'
import { formatDateTimeMinute } from '@/lib/formatters'
import { failedWithoutData } from '@/lib/queryFailure'
import type { ApprovalDocument } from '@/types/approval'

/** 주소의 문서 번호 — 숫자만 받고 그 밖(abc·1a)은 null 로 요청 없이 「찾을 수 없습니다」. */
const parseId = (raw: string | undefined) => (raw && /^\d+$/.test(raw) ? Number(raw) : null)

export function ApprovalDocumentPage() {
  const { id } = useParams()
  // 문서를 옮기면 새로 띄운다 — 의견·확인 상자가 앞 문서 것을 물려받지 않게.
  return <ApprovalDocumentView key={id} id={parseId(id)} />
}

function ApprovalDocumentView({ id }: { id: number | null }) {
  const query = useApprovalDocument(id)
  const navigate = useNavigate()
  const [params] = useSearchParams()
  // 돌아갈 함 — 주소의 ?box= 가 모르는 값이면 결재 대기. 내용 화면도 이 값을 받아 쓴다.
  const box = boxFromSlug(params.get('box') ?? undefined)
  const backPath = boxBackPath(params.get('box'))

  // 다시 조회가 404·403 이면 TanStack Query 가 마지막 문서를 남기므로, 문서 유무보다 먼저 본다 — 볼 수 없게 된 문서의 내용이 남지 않게(WP-3195).
  const gone = query.isError && isNotFoundOrForbiddenError(query.error)
  if (id == null || gone) {
    // 서버는 볼 수 없는 문서도 404 로 답한다 — 문서가 있는지 밝히지 않게 두 경우를 함께 말한다.
    // 403 은 결재 자체를 쓸 권한(approval:use)이 없는 역할일 때만 온다.
    // 결재를 쓸 수 없으면 결재함도 열리지 않으니 열 수 있는 홈으로 보낸다.
    if (apiErrorStatus(query.error) === 403)
      return (
        <ResourceErrorState
          icon={Lock}
          title="결재를 쓸 권한이 없습니다"
          description="결재를 쓰려면 관리자에게 문의해 주세요."
          actionLabel="홈으로"
          onAction={() => navigate('/')}
          titleAs="h1"
        />
      )
    return (
      <ResourceErrorState
        icon={FileQuestion}
        title="결재 문서를 찾을 수 없습니다"
        description={id == null ? '주소가 잘못되었습니다. 주소를 다시 확인해 주세요.' : '삭제되었거나 볼 권한이 없는 문서입니다.'}
        actionLabel="결재함으로"
        onAction={() => navigate(backPath)}
        titleAs="h1"
      />
    )
  }
  if (failedWithoutData(query)) {
    return <LoadErrorState title="결재 문서를 불러오지 못했습니다" queries={[query]} error={query.error} testId="approval-document-error" />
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
  useDocumentTitle([doc.title, '결재'])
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
            {doc.title}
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
