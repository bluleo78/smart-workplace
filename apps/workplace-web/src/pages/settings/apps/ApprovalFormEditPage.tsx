// 설정 › 앱 설정 › 결재 › 양식 만들기·고치기(WP-3192) — 기본 정보·입력 칸·기본 결재선을 한 화면에서 고친다.
// 새 양식은 /forms/new, 고치기는 /forms/:id. 초안(approvalFormDraft)을 들고 있다가 저장할 때만 서버 요청 모양으로 바꾼다.
// 낡은 version 으로 저장하면 서버가 409 — 안내 토스트 뒤 단건을 다시 읽고, reload 카운터로 편집기를 새로 시작해 서버 값으로 초안을 갈아끼운다.
// 편집기 key 는 id 만 쓴다(version 을 넣으면 저장 뒤 재조회로 다시 마운트돼 이동이 끊긴다).
import { useEffect, useRef, useState } from 'react'
import { Link, useNavigate, useParams } from 'react-router-dom'
import { toast } from 'sonner'

import { SettingsPage } from '@/components/layout/SettingsPage'
import { SettingsSection } from '@/components/layout/SettingsSection'
import { LoadErrorState } from '@/components/LoadErrorState'
import { Button } from '@/components/ui/button'
import { FormField } from '@/components/ui/form-field'
import { Input } from '@/components/ui/input'
import { Switch } from '@/components/ui/switch'
import { Textarea } from '@/components/ui/textarea'
import { handleApprovalConflict, useAdminApprovalForm, useCreateApprovalForm, useUpdateApprovalForm } from '@/hooks/queries/useApprovalAdmin'
import { extractApiError,isNotFoundError } from '@/lib/api-error'
import { unpickedError } from '@/lib/approval/compose'
import { type ApprovalFormDraft,draftFromForm, draftToRequest, validateFormDraft } from '@/lib/approvalFormDraft'
import type { ApprovalForm } from '@/types/approval'

import { ApprovalDefaultLineEditor } from './ApprovalDefaultLineEditor'
import { ApprovalFieldsEditor } from './ApprovalFieldsEditor'

const LIST_PATH = '/settings/apps/approval'
/** 409 뒤 다시 읽기가 실패했을 때의 안내 — 초안은 그대로 둔다. */
const RELOAD_FAILED_MESSAGE = '양식을 다시 불러오지 못했습니다 — 고친 내용은 그대로 두었습니다'

export default function ApprovalFormEditPage() {
  const { id: idParam } = useParams()
  const isNew = idParam == null
  // 숫자가 아닌 :id 는 요청하지 않고 「찾을 수 없음」으로 본다.
  const parsed = isNew ? NaN : Number(idParam)
  const invalidId = !isNew && !(Number.isInteger(parsed) && parsed > 0)
  const id = isNew || invalidId ? undefined : parsed
  const query = useAdminApprovalForm(id)
  // 409 뒤 다시 읽을 때마다 올려 편집기를 새로 시작하는 카운터.
  const [reload, setReload] = useState(0)
  const title = isNew ? '새 결재 양식' : '결재 양식 고치기'
  // 다시 읽기가 성공하고 version 이 바뀌었을 때만 편집기를 서버 값으로 새로 시작한다.
  // 실패하면(이전 캐시가 남아 있어도) 초안을 그대로 두고 알린다 — 고친 내용이 사라지지 않게(WP-3192 리뷰 후속).
  // draftVersion: 초안이 저장하려던 version — 캐시가 아니라 이것과 견줘야 409 뒤 「같은 version」에 멈추지 않는다.
  const onReload = async (draftVersion: number) => {
    const r = await query.refetch()
    if (r.isSuccess && r.data.version !== draftVersion) setReload((n) => n + 1)
    else if (r.isError) toast.error(RELOAD_FAILED_MESSAGE)
  }

  return (
    <SettingsPage title={title} width="form" help={{ id: 'approval-app.edit', name: '결재 양식' }} data-testid="approval-form-edit-page">
      {isNew && <FormEditor key="new" />}
      {invalidId && <NotFound />}
      {id != null && query.isPending && <p className="text-sm text-muted-foreground">불러오는 중…</p>}
      {id != null && query.isError && !query.data && (
        isNotFoundError(query.error) ? (
          <NotFound />
        ) : (
          <LoadErrorState variant="inline" title="결재 양식을 불러오지 못했습니다" queries={[query]} testId="approval-form-error" />
        )
      )}
      {/* 키는 id + reload — 저장 뒤 재조회로 version 이 바뀌어도 다시 마운트되지 않고, 409 뒤에만 서버 값으로 새로 시작한다. */}
      {query.data && <FormEditor key={`${query.data.id}-${reload}`} form={query.data} onReload={onReload} />}
    </SettingsPage>
  )
}

/** 없는 양식(404·잘못된 id) 안내. */
function NotFound() {
  return (
    <div className="space-y-2" data-testid="approval-form-not-found">
      <p className="text-sm">양식을 찾을 수 없습니다</p>
      <Link to={LIST_PATH} className="text-sm underline">목록으로</Link>
    </div>
  )
}

/** 초안을 들고 편집하는 본체 — form 이 없으면 새 양식. */
function FormEditor({ form, onReload }: { form?: ApprovalForm; onReload?: (draftVersion: number) => Promise<void> }) {
  const navigate = useNavigate()
  const create = useCreateApprovalForm()
  const update = useUpdateApprovalForm()
  const [draft, setDraft] = useState<ApprovalFormDraft>(() => draftFromForm(form))
  // toStep — 사람이 빠진 결재선 단계 때문에 막힌 것인지. 줄에 번호가 보이지 않아, 안내 문구가 아니라 그 줄로 데려간다(WP-3399).
  const [error, setError] = useState<{ message: string; toStep: boolean } | null>(null)
  // 오류 안내 요소 — 긴 화면에서 저장을 눌러도 오류가 화면 밖이라 안 보이는 일을 막는다.
  const errorRef = useRef<HTMLParagraphElement>(null)
  const formRef = useRef<HTMLFormElement>(null)
  const pending = create.isPending || update.isPending
  const set = (patch: Partial<ApprovalFormDraft>) => setDraft((d) => ({ ...d, ...patch }))

  /** 서버 오류 처리 — 409 는 토스트 + 다시 읽기, 그 외는 서버 메시지를 폼 위에. */
  const onError = (err: unknown) => {
    // 이 편집기가 시작한(=저장에 실은) version 을 넘겨, 다시 읽은 값이 그와 다를 때만 새로 시작하게 한다.
    if (handleApprovalConflict(err, () => (form ? onReload?.(form.version) : undefined))) return
    const message = extractApiError(err, '양식을 저장하지 못했습니다.')
    setError({ message, toStep: false })
    toast.error(message)
  }

  // 오류가 새로 정해지면 안내 요소(사람이 빠진 단계면 그 줄의 「사람 고르기」)로 스크롤하고 포커스를 준다(저장마다 새 객체라 같은 문구가 되풀이돼도 다시 알린다).
  useEffect(() => {
    if (!error) return
    const step = error.toStep ? formRef.current?.querySelector<HTMLElement>('[data-error-focus]') : null
    const target = step ?? errorRef.current
    target?.scrollIntoView({ block: 'center' })
    target?.focus()
  }, [error])

  const submit = async (e: React.FormEvent) => {
    e.preventDefault()
    const message = validateFormDraft(draft)
    setError(message ? { message, toStep: message === unpickedError(draft.steps) } : null)
    if (message) {
      toast.error(message)
      return
    }
    // mutateAsync 뒤에 이동한다 — 호출별 onSuccess 는 재조회로 컴포넌트가 바뀌면 실행되지 않을 수 있다.
    try {
      if (form) await update.mutateAsync({ id: form.id, req: draftToRequest(draft, form.version) })
      else await create.mutateAsync(draftToRequest(draft))
    } catch (err) {
      onError(err)
      return
    }
    navigate(LIST_PATH)
  }

  return (
    <form ref={formRef} onSubmit={submit} noValidate>
      {error && <p ref={errorRef} tabIndex={-1} role="alert" className="mb-3 text-sm text-destructive" data-testid="approval-form-error-message">{error.message}</p>}
      <SettingsSection data-help="approval-app.edit" title="기본 정보" description="기안할 때 보이는 양식 이름과 설명, 본문 서식입니다.">
        <div className="space-y-4">
          <FormField label="이름" htmlFor="approval-form-name">
            <Input id="approval-form-name" maxLength={100} value={draft.name} onChange={(e) => set({ name: e.target.value })} />
          </FormField>
          <FormField label="설명" htmlFor="approval-form-description">
            <Textarea id="approval-form-description" maxLength={500} rows={2} value={draft.description} onChange={(e) => set({ description: e.target.value })} />
          </FormField>
          <FormField label="본문 서식" htmlFor="approval-form-body">
            <Textarea id="approval-form-body" maxLength={20000} rows={6} value={draft.bodyTemplate} onChange={(e) => set({ bodyTemplate: e.target.value })} />
          </FormField>
          <label className="flex items-center gap-2 text-sm">
            <Switch aria-label="사용" checked={draft.enabled} onCheckedChange={(v) => set({ enabled: v })} />
            사용
          </label>
        </div>
      </SettingsSection>
      <SettingsSection data-help="approval-app.edit" title="입력 칸" description="기안자가 채우는 칸입니다. 위·아래 단추로 순서를 바꿉니다.">
        <ApprovalFieldsEditor fields={draft.fields} onChange={(fields) => set({ fields })} />
      </SettingsSection>
      <SettingsSection data-help="approval-app.edit" title="기본 결재선" description="기안할 때 미리 채워 두는 결재선입니다.">
        <ApprovalDefaultLineEditor
          orgApprovers={draft.orgApprovers}
          steps={draft.steps}
          onOrgApproversChange={(orgApprovers) => set({ orgApprovers })}
          onStepsChange={(steps) => set({ steps })}
        />
      </SettingsSection>
      <div className="flex justify-end gap-2 pt-4">
        <Button asChild variant="outline" type="button">
          <Link to={LIST_PATH}>취소</Link>
        </Button>
        <Button type="submit" disabled={pending}>저장</Button>
      </div>
    </form>
  )
}
