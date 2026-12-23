// 기안 작성 폼(WP-3193) — 새 기안과 임시 저장 고치기가 함께 쓴다. 왼쪽은 양식·제목·긴급·칸·본문·첨부, 오른쪽(좁으면 아래)은 결재선.
// 입력 규칙(검증·요청 값·양식을 바꿀 때의 본문)은 lib/approval/compose 의 순수 함수가 정하고, 여기서는 상태·요청·이동을 맡는다.
import { Loader2 } from 'lucide-react'
import { useRef, useState } from 'react'
import { toast } from 'sonner'

import { approvalApi } from '@/api/approval'
import { ConfirmDiscard, SaveFailureBanner } from '@/components/board-app/SaveConflict'
import { useLeaveGuard } from '@/components/board-app/useLeaveGuard'
import { Page, pageSettingsWidthClass } from '@/components/layout/Page'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import { FormError, FormField } from '@/components/ui/form-field'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { RadioGroup, RadioGroupItem } from '@/components/ui/radio-group'
import { Textarea } from '@/components/ui/textarea'
import { useDefaultLine, useSaveApproval } from '@/hooks/queries/useApprovalCompose'
import { useMemberNames } from '@/hooks/queries/useMemberNames'
import { useAttachmentDraft } from '@/hooks/useAttachmentDraft'
import { useAuth } from '@/hooks/useAuth'
import { useDocumentTitle } from '@/hooks/useDocumentTitle'
import { useIsMobile } from '@/hooks/useIsMobile'
import { useRestoreFocusOnExit } from '@/hooks/useRestoreFocusOnExit'
import { extractApiError, handleApiError, isConflictError } from '@/lib/api-error'
import { boxPath, documentEditPath, documentPath } from '@/lib/approval/boxes'
import {
  type ComposeDraft,
  type ComposeErrors,
  type ComposeFormChoice,
  draftOfDocument,
  isSameDraft,
  lineRequest,
  nameFieldUser,
  nameLineUser,
  newDraft,
  nextBody,
  orNull,
  refusedFieldUser,
  retiredFormOf,
  toFieldValues,
  toInputs,
  validateDraft,
  validateSubmit,
} from '@/lib/approval/compose'
import { toPending, uploadEach } from '@/lib/attachmentDraft'
import { INCOMPLETE_DATE_MESSAGE, isIncompleteDateInput } from '@/lib/dateInput'
import type { ApprovalDocument, ApprovalForm, DefaultLineSuggestion } from '@/types/approval'

import { ComposeAttachments } from './ApprovalAttachments'
import { ApprovalFieldInputs } from './ApprovalFieldInputs'
import { ComposeLinePanel } from './ComposeLinePanel'

const MAX_ATTACHMENTS = 20
const DISCARD_DESCRIPTION = '저장하지 않은 제목·칸·본문·첨부·결재선 변경이 사라집니다.'
const SENDING_DESCRIPTION = '나가도 취소되지 않습니다. 끝나면 결과를 알려 드립니다.'
/** 기본 결재선을 아직 모를 때 상신을 막는 문구 — 빈 결재선으로 보내지 않는다. */
const LINE_LOADING = '기본 결재선을 불러오는 중입니다. 잠시 뒤 다시 상신해 주세요'
const LINE_FAILED = '기본 결재선을 다시 불러오거나 결재자를 지정해 주세요'
/** 사람 칸에 고른 사람을 서버가 거절했을 때 그 칸에 붙이는 문구 — 이름은 칸에 보인다. */
const FIELD_USER_REFUSED = '선택할 수 없는 사용자입니다. 다른 사람을 골라 주세요'

interface Props {
  /** 사용 중인 양식 — 다시 받으면 바뀔 수 있다. 새 기안이면 열 때 하나 이상 있다. */
  forms: ApprovalForm[]
  /** 고칠 임시 저장 — 없으면 새 기안. 연 때의 값만 쓴다. */
  doc?: ApprovalDocument
  /** 새 기안이 처음 저장돼 문서가 생겼을 때 — 곧 그 문서의 고치기 주소로 바뀐다. */
  onCreated?: (id: number) => void
}

export function ComposeForm({ forms, doc, onCreated }: Props) {
  const isMobile = useIsMobile()
  const { user } = useAuth()
  const drafterId = user?.id ?? 0

  const [draft, setDraft] = useState<ComposeDraft>(() => (doc ? draftOfDocument(doc) : newDraft(forms[0])))
  // 서버에 있는 문서 — 새 기안은 만들기가 끝나면 생기고, 그 뒤 상신이 막혀도 남아 다시 눌러도 문서가 둘이 되지 않는다.
  const [saved, setSaved] = useState(doc ? { id: doc.id, version: doc.version } : null)
  // 마지막으로 저장한(또는 연) 내용 — 다르면 나갈 때 묻는다.
  const [base, setBase] = useState(() => ({ draft, fileIds: (doc?.attachments ?? []).map((a) => a.fileId) }))
  const [errors, setErrors] = useState<ComposeErrors>({ fields: {} })
  const [failure, setFailure] = useState<{ conflict: boolean; message: string } | null>(null)
  const [confirmingReload, setConfirmingReload] = useState(false)
  const [reloading, setReloading] = useState(false)
  // 「새로 불러오기」마다 올린다 — 칸 입력을 새로 만들어 덜 넣은 날짜처럼 화면에만 있는 상태까지 비운다.
  const [seed, setSeed] = useState(0)
  const attachments = useAttachmentDraft((files) => uploadEach(files, approvalApi.uploadAttachment), {
    drive: true,
    rejectOversize: true,
    maxFiles: MAX_ATTACHMENTS,
    limitMessage: `첨부는 ${MAX_ATTACHMENTS}개까지 할 수 있습니다`,
    initial: doc?.attachments?.map(toPending),
  })

  // 옛 서버(배포가 섞인 동안)의 응답이라 첨부를 모르는가 — 빈 목록으로 저장하면 서버가 있던 첨부를 모두 지운다.
  const [attachmentsUnknown, setAttachmentsUnknown] = useState(doc != null && doc.attachments == null)

  // 양식 — 켜진 양식은 목록의 것을 쓴다. 목록에 없으면 꺼진 양식이라 알던 것(고른 때의 양식·문서에 남은 양식)으로 보인다.
  const [picked, setPicked] = useState<ComposeFormChoice>(() => (doc ? retiredFormOf(doc) : forms[0]))
  const [savedForm, setSavedForm] = useState(() => (doc ? retiredFormOf(doc) : null))
  const listed = forms.find((f) => f.id === draft.formId)
  const form: ComposeFormChoice = listed ?? { ...picked, enabled: false }
  const choices: ComposeFormChoice[] = listed ? [...forms] : [...forms, form]
  // 다른 양식으로 옮겨도 저장된 양식이면 돌아올 수 있게 칩을 남긴다(서버는 저장된 양식이 꺼졌어도 고치기를 받는다).
  if (savedForm?.id === base.draft.formId && !choices.some((f) => f.id === savedForm.id)) choices.push(savedForm)
  const inputs = toInputs(form.fields, draft.inputs[form.id] ?? {})
  // 이름을 찾을 사람 — 사람 칸에 고른 사람과, 서버가 거절한 사람(칸을 비워도 배너의 이름이 번호로 돌아가지 않게).
  const refusedId = failure && refusedFieldUser(failure.message)
  const userIds = form.fields.flatMap((f) => {
    const input = inputs[f.key]
    return f.type === 'USER' && typeof input === 'number' ? [input] : []
  })
  const userName = useMemberNames(refusedId == null ? userIds : [...userIds, refusedId])

  // 기안 부서 — 저장된 부서를 떠났으면 서버가 400 을 주므로, 처음에는 부서 없이 불러 내 소속을 안 뒤 그 안에 있을 때만 쓴다.
  const [mine, setMine] = useState<DefaultLineSuggestion | null>(null)
  const belongs = mine?.departments.some((d) => d.id === draft.deptId) && draft.deptId !== mine.departmentId
  const deptId = belongs ? draft.deptId : null
  const suggestion = useDefaultLine(draft.formId, deptId)
  if (!mine && suggestion.data) setMine(suggestion.data)
  const sentDeptId = deptId ?? mine?.departmentId ?? undefined

  // 결재선 — 손대기 전에는 기본 결재선을 따른다. 아직 못 받았으면 빈 결재선이 아니라 「모름」이다.
  const steps = draft.steps ?? suggestion.data?.steps ?? []
  const lineKnown = draft.steps != null || suggestion.data != null
  const lineError = lineKnown && (errors.line === LINE_LOADING || errors.line === LINE_FAILED) ? undefined : errors.line

  const dirty =
    attachments.uploading ||
    !isSameDraft(draft, base.draft, form.fields) ||
    attachments.fileIds.join() !== base.fileIds.join()
  const save = useSaveApproval()
  // 보내는 중에도 묻는다 — 만들기가 끝난 새 기안·바꾼 것 없는 임시 저장은 dirty 가 아니어서, 상신이 거절될 줄 모르고 나갈 수 있다.
  const guard = useLeaveGuard(dirty || save.isPending, saved ? documentPath(saved.id, 'my-drafts') : boxPath('pending'))
  // 저장 중에는 입력을 막는다(inert) — 그사이 친 글자는 저장에 실리지 않는다. 막히며 빠진 초점은 끝나면 돌려놓는다.
  const locked = save.isPending || reloading || guard.leaving
  const busy = locked || attachments.uploading
  const focusBeforeSave = useRef<HTMLElement | null>(null)
  useRestoreFocusOnExit(locked, focusBeforeSave)
  // 같은 틱의 두 번 누름은 state 가 아직 안 바뀌어 막지 못한다 — ref 로 먼저 잠근다.
  const saving = useRef(false)
  const formRef = useRef<HTMLDivElement>(null)

  const heading = saved ? '기안 수정' : '새 기안'
  useDocumentTitle([heading, '결재'])

  /** 내용을 고치고, 고친 자리의 오류를 걷는다. */
  const patch = (next: Partial<ComposeDraft>, cleared: Partial<ComposeErrors>) => {
    setDraft((d) => ({ ...d, ...next }))
    setErrors((e) => ({ ...e, ...cleared }))
  }

  const changeForm = (next: ComposeFormChoice) => {
    setPicked(next)
    patch(
      { formId: next.id, body: nextBody(draft.body, form.bodyTemplate, next.bodyTemplate) },
      { form: undefined, body: undefined, line: undefined, fields: {} },
    )
  }

  /** 오류가 난 자리의 요소(data-error-area). */
  const areaOf = (name: string) =>
    Array.from(formRef.current?.querySelectorAll<HTMLElement>('[data-error-area]') ?? []).find((el) => el.dataset.errorArea === name)

  /** 보내기 전 검증 — 덜 넣은 날짜는 값이 비어 규칙 함수가 모르므로 입력 요소를 직접 읽는다. */
  const check = (submit: boolean): ComposeErrors | null => {
    const values = { form, title: draft.title, body: draft.body, fields: form.fields, inputs, steps, drafterId }
    const found: ComposeErrors = (submit ? validateSubmit(values) : validateDraft(values)) ?? { fields: {} }
    for (const { key } of form.fields) {
      const dates = areaOf(`field:${key}`)?.querySelectorAll('input[type="date"]') ?? []
      if (Array.from(dates).some(isIncompleteDateInput)) found.fields[key] = INCOMPLETE_DATE_MESSAGE
    }
    if (submit && !lineKnown) found.line = suggestion.isError ? LINE_FAILED : LINE_LOADING
    return orNull(found)
  }

  /** 화면 순서로 첫 오류 자리에 초점을 둔다. */
  const focusFirstError = (found: ComposeErrors) => {
    const area = [
      found.form && 'form',
      found.title && 'title',
      ...form.fields.map((f) => found.fields[f.key] && `field:${f.key}`),
      found.body && 'body',
      found.line && 'line',
    ].find(Boolean)
    const el = area ? areaOf(area) : undefined
    const target = el?.querySelector<HTMLElement>('[role="radio"][data-state="checked"]') ?? el?.querySelector<HTMLElement>('input, textarea, select, button')
    target?.focus()
  }

  /** 임시 저장(submit=false) 또는 상신. */
  const send = (submit: boolean) => {
    if (busy || saving.current) return
    const found = check(submit)
    setErrors(found ?? { fields: {} })
    if (found) {
      // 패널은 받는 중에 오류를 그리지 않으므로 따로 알린다.
      if (found.line === LINE_LOADING) toast.info(LINE_LOADING, { id: 'approval-line-loading' })
      return focusFirstError(found)
    }
    saving.current = true
    focusBeforeSave.current = document.activeElement as HTMLElement | null
    setFailure(null)
    // 입력은 끝날 때까지 막혀 있어, 서버에 닿은 내용은 지금 이 값이다.
    const sent = { draft, fileIds: attachments.fileIds }
    // 저장된 양식 — 나중에 꺼져 목록에서 빠져도 돌아올 칩을 남긴다. 칩은 목록에 없을 때만 쓰이므로 「사용 중지」다.
    const sentForm: ComposeFormChoice = { ...form, enabled: false }
    let createdId: number | null = null
    save.mutate(
      {
        saved,
        submit,
        req: {
          formId: form.id,
          title: draft.title.trim(),
          body: draft.body,
          fieldValues: toFieldValues(form.fields, inputs),
          urgent: draft.urgent,
          draftDeptId: sentDeptId,
          // 기본 결재선을 아직 모르면 빈 결재선을 보낸다 — 빼면 서버가 저장된 옛 결재선을 유지해 화면과 달라진다.
          // 빈 결재선은 다시 열 때 손대지 않은 것으로 읽어 기본 결재선을 보인다(draftOfDocument).
          line: lineRequest(steps),
          // 빼면 서버가 있던 첨부를 그대로 둔다.
          attachmentFileIds: attachmentsUnknown ? undefined : sent.fileIds,
        },
        onSaved: (created) => {
          createdId = created.id
          setSaved({ id: created.id, version: created.version })
          setBase(sent)
          setSavedForm(sentForm)
          onCreated?.(created.id)
        },
      },
      {
        onSuccess: (result) => {
          setSaved({ id: result.id, version: result.version })
          setBase(sent)
          setSavedForm(sentForm)
          toast.success(submit ? '상신했습니다' : '임시 저장했습니다')
          if (submit) guard.leaveTo(documentPath(result.id, 'my-in-progress'))
          else if (createdId != null) guard.leaveTo(documentEditPath(createdId))
          // 자리에 남는다 — 보내는 사이 뜬 나가기 확인은 물을 것이 없어졌으니 닫는다.
          else guard.stay()
        },
        onError: (error) => {
          const reason = extractApiError(error, submit ? '상신하지 못했습니다' : '임시 저장하지 못했습니다')
          // 사람 칸의 사람을 거절했으면 그 사람을 고른 칸마다 오류를 붙인다 — 번호로는 어느 칸인지 모른다.
          const refused = refusedFieldUser(reason)
          const refusedKeys = form.fields.filter((f) => f.type === 'USER' && refused != null && inputs[f.key] === refused).map((f) => f.key)
          if (refusedKeys.length > 0) setErrors({ fields: Object.fromEntries(refusedKeys.map((key) => [key, FIELD_USER_REFUSED])) })
          setFailure({ conflict: isConflictError(error), message: nameLineUser(reason, steps) })
          // 만들기는 됐고 상신만 막혔다 — 새로고침해도 같은 문서이게 주소를 바꾼다. 폼과 안내는 남는다.
          if (createdId != null) guard.leaveTo(documentEditPath(createdId))
        },
        onSettled: () => (saving.current = false),
      },
    )
  }

  /** 409 뒤 — 최신 문서로 폼을 바꾼다. 그사이 상신됐으면 문서 화면으로 가고, 받지 못하면 쓰던 내용을 그대로 둔다. */
  const reload = async () => {
    if (!saved) return
    setReloading(true)
    try {
      const latest = (await approvalApi.get(saved.id)).data
      if (!latest.myActions.includes('EDIT')) return guard.leaveTo(documentPath(latest.id))
      const next = draftOfDocument(latest)
      setDraft(next)
      const files = latest.attachments ?? []
      setBase({ draft: next, fileIds: files.map((a) => a.fileId) })
      setSaved({ id: latest.id, version: latest.version })
      setPicked(retiredFormOf(latest))
      setSavedForm(retiredFormOf(latest))
      setAttachmentsUnknown(latest.attachments == null)
      attachments.replace(files.map(toPending))
      setErrors({ fields: {} })
      setFailure(null)
      setSeed((n) => n + 1)
    } catch (error) {
      handleApiError(error, '결재 문서를 불러오지 못했습니다')
    } finally {
      setReloading(false)
    }
  }

  const sending = save.isPending ? save.variables.submit : null
  const buttons = (
    <div className="flex flex-wrap items-center justify-end gap-2">
      <Button type="button" size="sm" variant="outline" className="pointer-coarse:h-11" disabled={busy} onClick={() => send(false)}>
        {sending === false && <Loader2 aria-hidden="true" className="animate-spin" />}
        임시 저장
      </Button>
      <Button type="button" size="sm" className="pointer-coarse:h-11" disabled={busy} onClick={() => send(true)}>
        {sending === true && <Loader2 aria-hidden="true" className="animate-spin" />}
        상신
      </Button>
    </div>
  )

  return (
    <Page width="settings">
      <Page.Header title={`${heading} · ${form.name}`} actions={isMobile ? undefined : buttons} mobileActions={null} />
      {/* 스크롤 본문 밖 — 긴 기안의 끝에서 저장해도 실패 안내가 보이게. */}
      {failure && (
        <SaveFailureBanner
          // 이름은 늦게 올 수 있어 그릴 때 찾는다.
          message={nameFieldUser(failure.message, userName)}
          widthClass={pageSettingsWidthClass}
          onReload={failure.conflict && saved ? () => setConfirmingReload(true) : undefined}
          reloadDisabled={busy}
        />
      )}
      <Page.Body>
        <div
          ref={formRef}
          inert={locked}
          className="grid gap-6 @min-[768px]:grid-cols-[minmax(0,1fr)_20rem] @min-[768px]:items-start"
        >
          <div className="min-w-0 space-y-4">
            <div data-error-area="form" className="space-y-2">
              <FormChips choices={choices} value={form.id} invalid={errors.form != null} onChange={changeForm} />
              <FormError id="approval-form-error">{errors.form}</FormError>
            </div>
            <div data-error-area="title">
              <FormField label="제목" htmlFor="approval-title" error={errors.title}>
                <Input
                  id="approval-title"
                  autoComplete="off"
                  value={draft.title}
                  onChange={(e) => patch({ title: e.target.value }, { title: undefined })}
                />
              </FormField>
            </div>
            <Label className="w-fit">
              <Checkbox checked={draft.urgent} onCheckedChange={(checked) => patch({ urgent: checked === true }, {})} />
              긴급
            </Label>
            <ApprovalFieldInputs
              key={`${form.id}-${seed}`}
              fields={form.fields}
              inputs={inputs}
              errors={errors.fields}
              userName={userName}
              onChange={(key, value) => {
                setDraft((d) => ({ ...d, inputs: { ...d.inputs, [form.id]: { ...d.inputs[form.id], [key]: value } } }))
                setErrors((e) => ({ ...e, fields: Object.fromEntries(Object.entries(e.fields).filter(([k]) => k !== key)) }))
              }}
            />
            <div data-error-area="body">
              <FormField label="본문" htmlFor="approval-body" error={errors.body}>
                <Textarea
                  id="approval-body"
                  rows={10}
                  value={draft.body}
                  onChange={(e) => patch({ body: e.target.value }, { body: undefined })}
                />
              </FormField>
            </div>
            {attachmentsUnknown ? (
              <p role="status" className="text-sm text-muted-foreground">
                첨부를 불러오지 못했습니다. 지금 저장해도 있던 첨부는 그대로입니다. 첨부를 고치려면 잠시 뒤 새로고침해 주세요
              </p>
            ) : (
              <ComposeAttachments
                draft={attachments}
                onPickDrive={(driveFileId, name) =>
                  void attachments.addStaged(
                    () => approvalApi.copyFromDrive(driveFileId).then((r) => toPending(r.data)),
                    `「${name}」 파일을 첨부하지 못했습니다`,
                  )
                }
              />
            )}
          </div>
          <div data-error-area="line" className="min-w-0 rounded-md border p-4">
            <ComposeLinePanel
              suggestion={suggestion}
              steps={steps}
              customized={draft.steps != null}
              deptId={sentDeptId ?? null}
              onDeptChange={(id) => patch({ deptId: id }, { line: undefined })}
              onStepsChange={(next) => patch({ steps: next }, { line: undefined })}
              onReset={() => patch({ steps: null }, { line: undefined })}
              drafterId={drafterId}
              error={lineError}
            />
          </div>
        </div>
        {/* 모바일은 문서 화면처럼 단추 줄을 화면 아래에 붙여 둔다. */}
        {isMobile && <div className="sticky bottom-0 -mx-4 mt-6 -mb-4 border-t bg-background px-4 py-2">{buttons}</div>}
      </Page.Body>
      {/* 저장 중을 화면 낭독기에 알린다 — 막힌(inert) 영역 밖에 늘 두고 글자만 바꿔야 읽힌다. */}
      <p role="status" className="sr-only">
        {sending == null ? '' : sending ? '상신하는 중' : '임시 저장하는 중'}
      </p>

      <ConfirmDiscard
        open={guard.asking}
        // 보내는 중에는 나가도 요청이 취소되지 않는다 — 「버린다」고 하면 상신된 문서를 버린 줄 안다.
        title={sending == null ? '저장하지 않은 내용을 버릴까요?' : `${sending ? '상신' : '임시 저장'}하는 중입니다. 나갈까요?`}
        description={sending == null ? DISCARD_DESCRIPTION : SENDING_DESCRIPTION}
        action={sending == null ? '버리고 나가기' : '나가기'}
        cancel={sending == null ? '계속 쓰기' : '기다리기'}
        onCancel={guard.stay}
        onConfirm={guard.discard}
      />
      <ConfirmDiscard
        open={confirmingReload}
        title="쓰던 내용을 버리고 새로 불러올까요?"
        description={DISCARD_DESCRIPTION}
        action="버리고 불러오기"
        cancel="계속 쓰기"
        onCancel={() => setConfirmingReload(false)}
        onConfirm={() => {
          setConfirmingReload(false)
          void reload()
        }}
      />
    </Page>
  )
}

/** 양식 칩 — 하나를 고르는 단추 모양 라디오. 꺼진 양식은 「사용 중지」를 함께 보인다. */
function FormChips({
  choices,
  value,
  invalid,
  onChange,
}: {
  choices: ComposeFormChoice[]
  value: number
  invalid: boolean
  onChange: (form: ComposeFormChoice) => void
}) {
  return (
    <RadioGroup
      aria-label="양식"
      aria-describedby={invalid ? 'approval-form-error' : undefined}
      value={String(value)}
      onValueChange={(id) => {
        const next = choices.find((f) => String(f.id) === id)
        if (next) onChange(next)
      }}
      className="flex flex-wrap gap-2"
    >
      {choices.map((f) => (
        <label
          key={f.id}
          className="flex min-w-0 cursor-pointer items-center gap-2 rounded-md border px-3 py-1.5 text-sm has-[[data-state=checked]]:border-primary has-[[data-state=checked]]:bg-primary/10 has-[[data-state=checked]]:text-primary has-[:focus-visible]:ring-2 has-[:focus-visible]:ring-ring pointer-coarse:min-h-11"
        >
          <RadioGroupItem value={String(f.id)} className="sr-only" />
          <span className="truncate">{f.name}</span>
          {!f.enabled && <Badge variant="outline">사용 중지</Badge>}
        </label>
      ))}
    </RadioGroup>
  )
}
