// 외부 연락처 생성/편집 모달. contact 가 있으면 편집 모드(프리필).
import { zodResolver } from '@hookform/resolvers/zod'
import { useEffect, useMemo, useRef, useState } from 'react'
import { type SubmitHandler,useForm } from 'react-hook-form'

import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/overlay/select'
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { FormField } from '@/components/ui/form-field'
import { Input } from '@/components/ui/input'
import { Textarea } from '@/components/ui/textarea'
import { useContactFacets } from '@/hooks/queries/useContactFacets'
import {
  isDuplicateWarning,
  useCreateExternalContact,
  useUpdateExternalContact,
} from '@/hooks/queries/useExternalContactMutations'
import { BUSY_PRIMARY_CLASS } from '@/lib/busyControl'
import { cn } from '@/lib/utils'
import {
  buildExternalContactSchema,
  type ExternalContactFormData,
  isSameFieldValue,
  toUpdateContactBody,
} from '@/lib/validations/contact'
import type { ContactVisibility, ExternalContactDetail, UpdateExternalContactRequest } from '@/types/contact'

interface Props {
  open: boolean
  onOpenChange: (open: boolean) => void
  contact?: ExternalContactDetail | null
}

const EMPTY: ExternalContactFormData = {
  name: '',
  email: '',
  phone: '',
  organization: '',
  title: '',
  notes: '',
  visibility: 'PERSONAL',
}

/** 칸 이름(화면 라벨) — 「다른 곳에서 고쳤다」 안내가 쓴다. 순서는 폼의 칸 순서다. */
const FIELD_LABELS: Record<keyof ExternalContactFormData, string> = {
  name: '이름',
  email: '이메일',
  phone: '전화',
  organization: '소속',
  title: '직책',
  notes: '메모',
  visibility: '공개 범위',
}
const FIELD_NAMES = Object.keys(FIELD_LABELS) as (keyof ExternalContactFormData)[]

/** 창이 열린 동안 다른 곳에서 바뀐 칸 — 'changed' 는 새 값으로 바꾼 칸, 'kept' 는 내 입력을 남긴 칸. */
type RemoteChange = Partial<Record<keyof ExternalContactFormData, 'changed' | 'kept'>>

/** 저장된 연락처를 폼 값으로 바꾼다(null 은 빈 칸). */
function toFormValues(contact: ExternalContactDetail): ExternalContactFormData {
  return {
    name: contact.name,
    email: contact.email ?? '',
    phone: contact.phone ?? '',
    organization: contact.organization ?? '',
    title: contact.title ?? '',
    notes: contact.notes ?? '',
    visibility: contact.visibility,
  }
}

/** 안내에 적을 칸 이름 나열. */
const fieldList = (names: (keyof ExternalContactFormData)[]) => names.map((name) => FIELD_LABELS[name]).join(', ')

export function ExternalContactFormDialog({ open, onOpenChange, contact }: Props) {
  const isEdit = !!contact
  const create = useCreateExternalContact()
  const update = useUpdateExternalContact()
  // 「소속」 입력 추천(WP-3320) — 대화상자가 열렸을 때만 받는다. 받기 전·실패면 추천 없는 일반 입력 칸이다.
  const organizations = useContactFacets(open).data?.organizations ?? []
  // 동일 이름+이메일이 이미 존재(409, #790) — 소프트 경고. null 이 아니면 확인 다이얼로그 표시.
  // 강행은 제출 때 만든 수정 바디를 그대로 보낸다 — 확인창이 뜬 사이 재조회돼도 고친 칸이 늘지 않는다(WP-3637).
  // contactId 는 제출한 연락처다 — 저장 중에 다른 연락처로 바뀐 뒤 늦게 온 409 는 확인창을 열지 않는다.
  const [pendingDuplicate, setPendingDuplicate] = useState<{
    contactId: number | undefined
    data: ExternalContactFormData
    body: UpdateExternalContactRequest | null
  } | null>(null)
  const [remoteChange, setRemoteChange] = useState<RemoteChange>({})

  // 수정이면 저장된 이메일을 넘겨, 그대로 둔 옛 형식 이메일(`"a"@x.com`)이 칸 오류로 저장을 막지 않게 한다(WP-2837 리뷰 후속).
  // 저장된 메모도 넘긴다 — 고치지 않은 2,000자 초과 옛 메모가 다른 칸의 저장을 막지 않게(WP-3660).
  const schema = useMemo(
    () => buildExternalContactSchema(contact?.email, contact?.notes),
    [contact?.email, contact?.notes],
  )
  const form = useForm<ExternalContactFormData>({
    resolver: zodResolver(schema),
    defaultValues: EMPTY,
  })

  // 폼에 마지막으로 채운 연락처와 값(WP-3637) — 사용자가 고친 칸을 이것과 견줘 가리고, 저장도 이것과 다른 칸만 보낸다. 닫혀 있으면 null.
  // reset 의 keepDirtyValues 는 쓰지 않는다 — 공개 범위의 setValue 는 shouldDirty 를 안 줘 고른 값이 덮인다.
  const baseRef = useRef<{ id: number | undefined; values: ExternalContactFormData } | null>(null)
  // 한 번이라도 고친 것으로 확인된 칸 — 상대가 내 값과 같은 값을 저장해 baseline 과 같아져도 다음 변경이 내 입력을 덮지 않게 한다.
  const editedRef = useRef(new Set<keyof ExternalContactFormData>())

  // 전체 초기화는 창을 열 때와 다른 연락처로 바뀔 때만. 연 채로 같은 연락처가 새로 오면(재조회) 칸마다 병합한다(WP-3637).
  useEffect(() => {
    if (!open) {
      baseRef.current = null
      return
    }
    const values = contact ? toFormValues(contact) : EMPTY
    const base = baseRef.current
    baseRef.current = { id: contact?.id, values }
    if (!base || base.id !== contact?.id) {
      form.reset(values)
      editedRef.current.clear()
      setRemoteChange({})
      // 409 강행 대기는 이전 연락처의 것이다 — 남겨 두면 지금 연락처로 강행된다.
      setPendingDuplicate(null)
      return
    }
    const updates: RemoteChange = {}
    for (const name of FIELD_NAMES) {
      const next = values[name]
      if (next === base.values[name]) continue
      const mine = form.getValues(name)
      if (!isSameFieldValue(mine, base.values[name])) editedRef.current.add(name)
      const untouched = !editedRef.current.has(name)
      if (untouched) form.setValue(name, next)
      // 폼은 저장 전 글자를 들고 있다 — 내 저장이 만든 재조회(다듬어 저장된 값)를 남의 수정으로 알리지 않는다.
      if (!isSameFieldValue(mine, next)) updates[name] = untouched ? 'changed' : 'kept'
    }
    if (Object.keys(updates).length === 0) return
    // 창이 열린 동안 쌓는다.
    setRemoteChange((prev) => ({ ...prev, ...updates }))
  }, [open, contact, form])

  const onSubmit: SubmitHandler<ExternalContactFormData> = async (data) => {
    // 저장 중엔 「저장」을 끄지 않으므로(아래) 두 번째 제출은 여기서 무시한다.
    if (create.isPending || update.isPending) return
    // 바뀐 칸만 보낸다 — 서버는 생략한 필드를 현재 값으로 둔다(WP-3637)
    const body = contact
      ? toUpdateContactBody(data, baseRef.current?.values ?? toFormValues(contact), form.getValues())
      : null
    try {
      if (contact && body) {
        await update.mutateAsync({ id: contact.id, body })
      } else {
        await create.mutateAsync({ body: data })
      }
      onOpenChange(false)
    } catch (e) {
      if (isDuplicateWarning(e)) {
        setPendingDuplicate({ contactId: contact?.id, data, body }) // 확인 다이얼로그로 강행 여부를 묻는다(하드 차단 아님)
        return
      }
      /* 그 외 토스트는 mutation onError 가 처리 */
    }
  }

  // 확인 다이얼로그에서 "그래도 추가/수정" 선택 시 force=true 로 재요청.
  const confirmForce = async () => {
    if (!pendingDuplicate) return
    const { data, body } = pendingDuplicate
    try {
      if (contact && body) {
        await update.mutateAsync({ id: contact.id, body, force: true })
      } else {
        await create.mutateAsync({ body: data, force: true })
      }
      setPendingDuplicate(null)
      onOpenChange(false)
    } catch {
      setPendingDuplicate(null)
      /* 그 외 토스트는 mutation onError 가 처리 */
    }
  }

  const saving = create.isPending || update.isPending
  const changedFields = FIELD_NAMES.filter((name) => remoteChange[name] === 'changed')
  // 상대 값에 맞춰 고친 칸은 덮어쓸 것이 없어 뺀다 — contact 가 마지막으로 받은 값이다.
  const latest = contact ? toFormValues(contact) : EMPTY
  const keptFields = FIELD_NAMES.filter(
    (name) => remoteChange[name] === 'kept' && !isSameFieldValue(form.watch(name), latest[name]),
  )

  return (
    <>
      <Dialog open={open} onOpenChange={onOpenChange}>
        <DialogContent data-testid="external-contact-dialog" className="max-h-[85vh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle>{isEdit ? '외부 연락처 수정' : '새 외부 연락처'}</DialogTitle>
            <DialogDescription className="sr-only">{isEdit ? '외부 연락처 수정' : '새 외부 연락처'}</DialogDescription>
          </DialogHeader>

          {/* 안내와 폼을 한 덩어리로 둔다 — 빈 안내 영역이 대화상자 grid 간격을 하나 더 만들지 않게. */}
          <div>
            {/* 다른 곳의 저장 안내(WP-3637) — 읽어 주려면 영역이 먼저 있어야 해서 늘 그려 두고 내용만 넣는다. */}
            <div role="status" data-testid="c-remote-change">
              {changedFields.length + keptFields.length > 0 && (
                <div className="mb-3 rounded-md border border-border bg-muted px-3 py-2 text-sm text-muted-foreground">
                  <p className="text-foreground">창을 연 뒤 다른 곳에서 이 연락처를 고쳤습니다.</p>
                  {changedFields.length > 0 && <p>새 값으로 바꾼 칸: {fieldList(changedFields)}</p>}
                  {keptFields.length > 0 && (
                    <p>입력하신 값을 남긴 칸: {fieldList(keptFields)} (저장하면 상대가 고친 값을 덮어씁니다)</p>
                  )}
                </div>
              )}
            </div>

            {/* noValidate — 이메일 칸(type=email)의 브라우저 기본 검증이 제출을 먼저 막아 zod 의 한국어 안내 대신 말풍선만 뜨고 화면엔 문구가 남지 않았다(WP-912). 검증은 zod 스키마가 한다. */}
            <form noValidate onSubmit={form.handleSubmit(onSubmit)} className="space-y-3">
              {/* 이름 — 필수 필드: required prop 으로 붉은 별표 표시 */}
              <FormField label="이름" htmlFor="c-name" required error={form.formState.errors.name?.message}>
                <Input id="c-name" data-testid="c-name" {...form.register('name')} />
              </FormField>
              <FormField label="이메일" htmlFor="c-email" error={form.formState.errors.email?.message}>
                <Input id="c-email" type="email" data-testid="c-email" {...form.register('email')} />
              </FormField>
              <div className="grid grid-cols-2 gap-2">
                <FormField label="전화" htmlFor="c-phone" error={form.formState.errors.phone?.message}>
                  {/* type=tel — 휴대폰에서 일반 자판 대신 전화 키패드가 뜬다(WP-636). 남의 번호를 적는 칸이라
                      autoComplete="tel"(내 번호 자동 채우기)은 붙이지 않는다. 형식 검사는 하지 않는다(내선·국제번호 그대로). */}
                  <Input id="c-phone" type="tel" data-testid="c-phone" {...form.register('phone')} />
                </FormField>
                <FormField
                  label="소속"
                  htmlFor="c-org"
                  error={form.formState.errors.organization?.message}
                >
                  <Input id="c-org" data-testid="c-org" list="c-org-options" {...form.register('organization')} />
                </FormField>
                {/* 기존 소속 추천(WP-3320) — 같은 회사가 다른 표기로 갈리지 않게. 목록에 없는 새 값도 입력한 그대로 저장된다.
                    FormField 는 자식 모두에 aria 를 덧붙이므로 밖에 둔다(datalist 는 화면에 자리를 차지하지 않는다). */}
                <datalist id="c-org-options">
                  {organizations.map((organization) => (
                    <option key={organization} value={organization} />
                  ))}
                </datalist>
              </div>
              <FormField label="직책" htmlFor="c-title" error={form.formState.errors.title?.message}>
                <Input id="c-title" data-testid="c-title" {...form.register('title')} />
              </FormField>
              <FormField label="메모" htmlFor="c-notes" error={form.formState.errors.notes?.message}>
                <Textarea id="c-notes" data-testid="c-notes" rows={3} {...form.register('notes')} />
              </FormField>
              <FormField label="공개 범위" htmlFor="c-visibility">
                <Select
                  value={form.watch('visibility')}
                  onValueChange={(v) => form.setValue('visibility', v as ContactVisibility)}
                >
                  <SelectTrigger id="c-visibility" data-testid="c-visibility" className="w-full">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="PERSONAL">개인</SelectItem>
                    <SelectItem value="SHARED">공유</SelectItem>
                  </SelectContent>
                </Select>
              </FormField>

              <DialogFooter>
                <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>
                  취소
                </Button>
                <Button
                  type="submit"
                  // 저장 중엔 disabled 대신 aria-disabled + 제출 무시(onSubmit) — disabled 로 꺼지면 키보드 초점이 body 로 빠져, 이어 뜨는
                  // 중복 경고(409)를 닫거나 저장이 실패한 뒤 초점이 돌아올 곳이 없다(WP-1085, 같은 방식 WP-847).
                  aria-disabled={saving || undefined}
                  aria-busy={saving || undefined}
                  className={cn(saving && ['cursor-progress', BUSY_PRIMARY_CLASS])}
                  data-testid="c-save"
                >
                  {saving ? '저장 중…' : '저장'}
                </Button>
              </DialogFooter>
            </form>
          </div>
        </DialogContent>
      </Dialog>

      {/* 동일 이름+이메일 소프트 경고(#790) — 하드 차단이 아니므로 강행 저장 옵션 제공 */}
      <AlertDialog
        open={!!pendingDuplicate && pendingDuplicate.contactId === contact?.id}
        onOpenChange={(o) => {
          if (!o) setPendingDuplicate(null)
        }}
      >
        <AlertDialogContent data-testid="contact-duplicate-dialog">
          <AlertDialogHeader>
            <AlertDialogTitle>이미 존재하는 연락처입니다</AlertDialogTitle>
            {/* WP-1936: 단추는 이미 isEdit 로 갈라 쓰는데 본문은 편집에서도 「추가」 라고 말해 서로 모순됐다 — 본문도 같은 값으로 갈라 같은 행동을 말하게 한다. */}
            <AlertDialogDescription>
              {`동일한 이름과 이메일을 가진 연락처가 이미 있습니다. ${isEdit ? '그래도 수정하시겠습니까?' : '그래도 추가하시겠습니까?'}`}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>취소</AlertDialogCancel>
            <AlertDialogAction data-testid="contact-duplicate-confirm" onClick={confirmForce}>
              그래도 {isEdit ? '수정' : '추가'}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  )
}
