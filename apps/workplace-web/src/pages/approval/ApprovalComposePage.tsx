// 새 기안(/approval/new)·임시 저장 고치기(/approval/documents/:id/edit) 화면(WP-3193) — 양식·문서를 받아 작성 폼을 연다.
// 새 기안은 ?form=<양식 id> 가 있어야 폼이 열리고, 없거나 쓸 수 없는 양식이면 양식 고르기를 보인다(WP-3399).
// 폼은 열 때 받은 문서를 붙잡고 뒤의 재조회로 다시 채우지 않는다 — 쓰던 내용을 지키고, 연 때의 version 으로 저장해 그사이 바뀌었으면 409 로 안다.
import { FileText } from 'lucide-react'
import { useState } from 'react'
import { Navigate, useLocation, useParams } from 'react-router-dom'

import { ApprovalDocumentError } from '@/components/approval-app/ApprovalDocumentError'
import { ComposeForm } from '@/components/approval-app/ComposeForm'
import { FormPicker } from '@/components/approval-app/FormPicker'
import { EmptyState } from '@/components/layout/EmptyState'
import { Page } from '@/components/layout/Page'
import { LoadErrorState } from '@/components/LoadErrorState'
import { Skeleton } from '@/components/ui/skeleton'
import { useApprovalDocument } from '@/hooks/queries/useApproval'
import { useApprovalForms } from '@/hooks/queries/useApprovalCompose'
import { useDocumentTitle } from '@/hooks/useDocumentTitle'
import { useStorageOwner } from '@/hooks/useStorageOwner'
import { boxPath, composeFormId, composePath, documentPath, parseDocumentId } from '@/lib/approval/boxes'
import { readRecentForms } from '@/lib/approval/recentForms'
import type { ApprovalDocument, ApprovalForm } from '@/types/approval'

/**
 * 폼 하나의 수명 — startId 는 폼을 연 때의 주소(없으면 새 기안), created 는 그 폼이 만든 문서.
 * addressForm 은 새 기안 주소의 ?form=(고치기 주소면 null), forms 는 이 폼이 주소에 둔 적 있는 양식들이다 — 양식을 바꾼 뒤에도
 * 이력에는 옛 ?form= 이 남아 있어, 뒤로 가기로 그 주소를 지나도 폼을 다시 만들지 않으려고 쥔다.
 */
interface Session {
  seq: number
  startId: string | undefined
  addressId: string | undefined
  addressForm: number | null
  forms: number[]
  created: number | null
}

const newSession = (seq: number, id: string | undefined, form: number | null): Session => ({
  seq,
  startId: id,
  addressId: id,
  addressForm: form,
  forms: form == null ? [] : [form],
  created: null,
})

export function ApprovalComposePage() {
  const { id } = useParams()
  const { search } = useLocation()
  const form = id === undefined ? composeFormId(search) : null
  const [session, setSession] = useState<Session>(() => newSession(0, id, form))
  /** 새 기안 주소의 양식이 이것이면 같은 폼이 남는가 — 나가기 확인도 이 규칙으로 묻는다(ComposeForm). */
  const keepsForm = (next: number | null) => next != null && session.forms.includes(next)
  // 새 기안이 저장돼 그 문서의 고치기 주소가 된 것과, 새 기안 안에서 이 폼이 쓰던 양식으로 바뀐 것만 같은 폼으로 잇는다.
  // 그 밖의 주소 변화(다른 문서·다시 새 기안·양식 고르기)는 새 폼이다.
  if (session.addressId !== id || session.addressForm !== form) {
    const continues =
      session.addressId === id
        ? keepsForm(form)
        : session.addressId === undefined && session.created != null && parseDocumentId(id) === session.created
    setSession(continues ? { ...session, addressId: id, addressForm: form } : newSession(session.seq + 1, id, form))
  }
  /** 이 폼의 기록만 고친다 — 보내는 중에 떠난 폼이 뒤늦게 알려도 새 폼에 섞이지 않게. */
  const update = (change: (s: Session) => Partial<Session>) =>
    setSession((s) => (s.seq === session.seq ? { ...s, ...change(s) } : s))
  return session.startId === undefined ? (
    <ComposeLoader
      key={session.seq}
      formId={session.addressForm}
      keepsForm={keepsForm}
      onFormChange={(next) => update((s) => ({ forms: [...s.forms, next] }))}
      onCreated={(created) => update(() => ({ created }))}
    />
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

interface LoaderProps {
  doc?: ApprovalDocument
  /** 새 기안 주소의 양식 — 고칠 때는 없다. */
  formId?: number | null
  /** 새 기안 주소가 이 양식으로 바뀌어도 폼이 남는가. */
  keepsForm?: (form: number | null) => boolean
  onFormChange?: (id: number) => void
  onCreated?: (id: number) => void
}

/** 양식 목록을 받아 폼을 연다. 고칠 때는 쓸 수 있는 양식이 하나도 없어도 문서의 양식으로 연다. */
function ComposeLoader(props: LoaderProps) {
  const forms = useApprovalForms()
  if (!forms.data) {
    if (!forms.isError) return <ComposeLoading />
    return <LoadErrorState title="결재 양식을 불러오지 못했습니다" queries={[forms]} error={forms.error} testId="approval-forms-error" />
  }
  return <OpenedCompose {...props} forms={forms.data} />
}

/** 폼을 한 번 열면 그 뒤 양식이 꺼져도 닫지 않는다 — 양식 고르기와 빈 목록 안내는 폼이 처음 열리기 전에만 보인다. */
function OpenedCompose({ doc, formId, ...props }: LoaderProps & { forms: ApprovalForm[] }) {
  const [opened, setOpened] = useState<{ doc: ApprovalDocument } | { initialForm: ApprovalForm } | null>(null)
  const form = props.forms.find((f) => f.id === formId)
  if (!opened && doc) setOpened({ doc })
  else if (!opened && form) setOpened({ initialForm: form })
  return opened ? <ComposeForm {...props} {...opened} /> : <ChooseForm forms={props.forms} />
}

/** 양식 고르기 — 카드를 누르면 그 양식의 새 기안 주소로 간다. */
function ChooseForm({ forms }: { forms: ApprovalForm[] }) {
  const owner = useStorageOwner()
  useDocumentTitle(['새 기안', '결재'])
  return (
    <Page width="settings">
      <Page.Header title="새 기안" mobileActions={null} />
      <Page.Body>
        {forms.length > 0 ? (
          <FormPicker choices={forms} recentIds={readRecentForms(owner)} hrefOf={composePath} />
        ) : (
          <EmptyState
            icon={FileText}
            title="사용할 수 있는 양식이 없습니다"
            description="관리자에게 결재 양식을 켜 달라고 요청하세요."
            className="gap-2 py-16"
          />
        )}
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
