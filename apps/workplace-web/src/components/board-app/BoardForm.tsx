// 게시판 만들기·설정 폼(WP-3158) — 이름·설명·범위(부서/지정 대상)·글쓰기·목록 모양·관리자·글 기능(필독·읽음 현황·상단 고정·댓글, WP-3167). 저장 단추는 화면 머리말이 form 속성으로 잇는다.
import { zodResolver } from '@hookform/resolvers/zod'
import { Plus, X } from 'lucide-react'
import { type ReactNode, useState } from 'react'
import { Controller, useForm, useWatch } from 'react-hook-form'
import { toast } from 'sonner'
import { z } from 'zod'

import { LoadErrorState } from '@/components/LoadErrorState'
import { flattenGroupTree, type GroupOption } from '@/components/members/groupOptions'
import { PeopleAndDepartmentPicker } from '@/components/members/PeopleAndDepartmentPicker'
import { addGroupMembers, fetchPersonalGroupMembers, groupExpansionMessage } from '@/components/members/personalGroups'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/overlay/select'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import { FormError } from '@/components/ui/form-field'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { RadioGroup, RadioGroupItem } from '@/components/ui/radio-group'
import { useUserGroups } from '@/hooks/queries/useUserGroups'
import { useUnsavedChangesWarning } from '@/hooks/useUnsavedChangesWarning'
import { handleApiError } from '@/lib/api-error'
import type { BoardDetail, PersonRef, SaveBoardRequest } from '@/types/board'

const namedSchema = z.object({ id: z.number(), name: z.string() })
type Named = z.infer<typeof namedSchema>

/** 서버(SaveBoardRequest·BoardService)와 같은 규칙. 관리자는 만들 때 비우면 만든 사람이라 설정에서만 필수. */
const schemaFor = (editing: boolean) =>
  z
    .object({
      name: z.string().trim().min(1, '게시판 이름을 입력해 주세요').max(50, '게시판 이름은 50자까지 입력할 수 있습니다'),
      description: z.string().trim().max(200, '게시판 설명은 200자까지 입력할 수 있습니다'),
      scope: z.enum(['COMPANY', 'DEPARTMENT', 'MEMBERS']),
      departmentId: z.number().nullable(),
      members: z.array(namedSchema),
      groups: z.array(namedSchema),
      writePolicy: z.enum(['ALL', 'ADMINS']),
      mustReadEnabled: z.boolean(),
      readStatusEnabled: z.boolean(),
      pinEnabled: z.boolean(),
      commentsEnabled: z.boolean(),
      listLayout: z.enum(['TABLE', 'CARD']),
      admins: z.array(namedSchema),
    })
    .superRefine((v, ctx) => {
      const issue = (path: string, message: string) => ctx.addIssue({ code: 'custom', path: [path], message })
      if (v.scope === 'DEPARTMENT' && v.departmentId == null) issue('departmentId', '부서를 골라 주세요')
      if (v.scope === 'MEMBERS' && v.members.length + v.groups.length === 0) {
        issue('members', '사람이나 부서를 한 명(곳) 이상 지정해 주세요')
      }
      if (editing && v.admins.length === 0) issue('admins', '게시판 관리자를 한 명 이상 지정해 주세요')
    })

type FormValues = z.infer<ReturnType<typeof schemaFor>>

/** 지워진 사용자(userId 없음)는 저장 요청에 담을 수 없어 뺀다. */
const namedPeople = (people: PersonRef[]): Named[] =>
  people.flatMap((p) => (p.userId == null ? [] : [{ id: p.userId, name: p.name }]))

const SCOPES = [
  { value: 'COMPANY', label: '전사' },
  { value: 'DEPARTMENT', label: '부서' },
  { value: 'MEMBERS', label: '지정한 사람·그룹' },
] as const

const WRITE_POLICIES = [
  { value: 'ALL', label: '범위 안 모두' },
  { value: 'ADMINS', label: '관리자만' },
] as const

const LIST_LAYOUTS = [
  { value: 'TABLE', label: '표' },
  { value: 'CARD', label: '카드' },
] as const

/** 「글 기능」 칸(WP-3167) — 보이는 순서대로. */
const FEATURES = [
  { name: 'mustReadEnabled', id: 'board-must-read', label: '필독 지정' },
  { name: 'readStatusEnabled', id: 'board-read-status', label: '읽음 현황' },
  { name: 'pinEnabled', id: 'board-pin', label: '상단 고정' },
  { name: 'commentsEnabled', id: 'board-comments', label: '댓글' },
] as const

/** 폼 한 줄 — 넓으면 왼쪽 이름·오른쪽 입력, 좁으면 위아래. */
function Row({ label, labelFor, labelId, children }: { label: string; labelFor?: string; labelId?: string; children: ReactNode }) {
  return (
    <div className="grid gap-2 py-4 first:pt-0 last:pb-0 sm:grid-cols-[9rem_1fr]">
      {labelFor ? (
        <Label htmlFor={labelFor} className="self-start sm:pt-2">
          {label}
        </Label>
      ) : (
        <span id={labelId} className="self-start text-sm font-medium sm:pt-2">
          {label}
        </span>
      )}
      <div className="min-w-0 space-y-2">{children}</div>
    </div>
  )
}

/** 단추 모양의 라디오 — 선택 상태는 라디오가, 모양은 감싼 label 이 맡는다. */
function Segmented<T extends string>({
  options,
  value,
  onChange,
  labelledBy,
}: {
  options: readonly { value: T; label: string }[]
  value: T
  onChange: (value: T) => void
  labelledBy: string
}) {
  return (
    <RadioGroup value={value} onValueChange={(v) => onChange(v as T)} aria-labelledby={labelledBy} className="flex flex-wrap gap-2">
      {options.map((o) => (
        <label
          key={o.value}
          className="cursor-pointer rounded-md border px-3 py-1.5 text-sm has-[[data-state=checked]]:border-primary has-[[data-state=checked]]:bg-primary/10 has-[[data-state=checked]]:text-primary has-[:focus-visible]:ring-2 has-[:focus-visible]:ring-ring"
        >
          <RadioGroupItem value={o.value} className="sr-only" />
          {o.label}
        </label>
      ))}
    </RadioGroup>
  )
}

/** 고른 사람·부서 칩 — × 로 뺀다. */
function Chips({ items, onRemove }: { items: Named[]; onRemove: (id: number) => void }) {
  return items.map((item) => (
    <Badge key={item.id} variant="secondary" className="gap-1">
      {item.name}
      <button
        type="button"
        aria-label={`${item.name} 빼기`}
        className="rounded-sm text-muted-foreground hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        onClick={() => onRemove(item.id)}
      >
        <X className="h-3 w-3" aria-hidden="true" />
      </button>
    </Badge>
  ))
}

/** 조직도 부서 하나 고르기 — 개인 그룹은 부서 범위가 될 수 없어 공유 트리만 보인다. */
function DepartmentSelect({ value, onChange, errorId }: { value: number | null; onChange: (id: number) => void; errorId?: string }) {
  const groups = useUserGroups()
  if (groups.isError && !groups.data) {
    return <LoadErrorState variant="inline" title="부서 목록을 불러오지 못했습니다" queries={[groups]} testId="board-departments-error" />
  }
  if (groups.isPending) {
    return (
      <p role="status" className="text-sm text-muted-foreground">
        부서를 불러오는 중…
      </p>
    )
  }
  const options = flattenGroupTree(groups.data?.shared ?? [])
  if (options.length === 0) {
    return <p className="text-sm text-muted-foreground">조직도에 등록된 부서가 없습니다</p>
  }
  return (
    <Select value={value == null ? '' : String(value)} onValueChange={(v) => v && onChange(Number(v))}>
      <SelectTrigger aria-label="부서" aria-invalid={errorId ? true : undefined} aria-describedby={errorId} className="w-full max-w-sm">
        <SelectValue placeholder="부서를 고르세요" />
      </SelectTrigger>
      <SelectContent>
        {options.map((o) => (
          <SelectItem key={o.id} value={String(o.id)}>
            {o.path ? `${o.path} › ${o.name}` : o.name}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  )
}

/** 「추가」 단추 + 사람(·부서) 고르기 창. */
function AddTargetPicker({
  label,
  testIdPrefix,
  selectedUserIds,
  onSelectPerson,
  targets,
}: {
  label: string
  testIdPrefix: string
  selectedUserIds: number[]
  onSelectPerson: (person: Named) => void
  /** 지정 대상 고르기 — AI 를 넣고 조직도 부서·내 그룹도 고른다. 없으면(관리자) 사람만. */
  targets?: {
    groupIds: number[]
    onSelectDepartment: (group: GroupOption) => void
    onSelectPersonalGroup: (group: GroupOption) => void
  }
}) {
  const [open, setOpen] = useState(false)
  return (
    <PeopleAndDepartmentPicker
      open={open}
      onOpenChange={setOpen}
      existingUserIds={new Set(selectedUserIds)}
      existingGroupIds={new Set(targets?.groupIds)}
      onSelectPerson={(id, { name }) => onSelectPerson({ id, name })}
      onSelectDepartment={targets?.onSelectDepartment}
      onSelectPersonalGroup={targets?.onSelectPersonalGroup}
      showPersonalGroups={targets != null}
      includeAgents={targets != null}
      testIdPrefix={testIdPrefix}
      trigger={
        <Button type="button" variant="ghost" size="sm" aria-label={label}>
          <Plus aria-hidden="true" />
          추가
        </Button>
      }
    />
  )
}

export function BoardForm({
  id,
  initial,
  creator,
  serverError,
  saved = false,
  onSubmit,
}: {
  /** 머리말의 저장 단추가 잇는 form id. */
  id: string
  /** 설정 화면이 폼을 연 때의 게시판(입력의 기준값). 없으면 만들기. */
  initial?: BoardDetail
  /** 만들 때 관리자로 미리 넣을 나. */
  creator?: Named
  /** 서버가 거절한 사유. */
  serverError?: string | null
  /** 저장에 성공했다 — 이탈 확인을 끈다. */
  saved?: boolean
  onSubmit: (body: SaveBoardRequest) => void
}) {
  const {
    register,
    control,
    handleSubmit,
    setValue,
    getValues,
    formState: { errors, isSubmitted, isDirty },
  } = useForm<FormValues>({
    resolver: zodResolver(schemaFor(initial != null)),
    defaultValues: {
      name: initial?.name ?? '',
      description: initial?.description ?? '',
      scope: initial?.scope ?? 'COMPANY',
      departmentId: initial?.departmentId ?? null,
      members: namedPeople(initial?.members ?? []),
      groups: initial?.memberGroups ?? [],
      writePolicy: initial?.writePolicy ?? 'ALL',
      // 글 기능(WP-3167) — 만들기는 켠 채, 설정은 저장한 값. 옛 응답에 없는 칸은 끈 것이다(롤링 배포 중 저장이 몰래 켜지 않게).
      mustReadEnabled: initial ? (initial.mustReadEnabled ?? false) : true,
      readStatusEnabled: initial ? (initial.readStatusEnabled ?? false) : true,
      pinEnabled: initial ? (initial.pinEnabled ?? false) : true,
      commentsEnabled: initial?.commentsEnabled ?? true,
      listLayout: initial?.listLayout ?? 'TABLE',
      admins: initial ? namedPeople(initial.admins) : creator ? [creator] : [],
    },
  })
  // 바꾼 입력이 있는 동안 새로고침·탭 닫기를 확인받는다.
  useUnsavedChangesWarning(isDirty && !saved)
  const [scope, departmentId, members, groups, admins, mustReadEnabled] = useWatch({
    control,
    name: ['scope', 'departmentId', 'members', 'groups', 'admins', 'mustReadEnabled'],
  })
  /** 필독 지정이 꺼진 동안의 읽음 현황 칸 — 고를 수 없고 꺼짐으로 보인다. */
  const locked = (name: (typeof FEATURES)[number]['name']) => name === 'readStatusEnabled' && !mustReadEnabled

  // 설정에서 범위가 달라졌는가 — 종류·부서가 바뀌었거나 지정 대상이 빠졌다.
  const narrowed =
    initial != null &&
    (scope !== initial.scope ||
      (scope === 'DEPARTMENT' && departmentId !== initial.departmentId) ||
      (scope === 'MEMBERS' &&
        (namedPeople(initial.members).some((p) => !members.some((m) => m.id === p.id)) ||
          initial.memberGroups.some((g) => !groups.some((m) => m.id === g.id)))))
  // 지정 대상을 더하거나 빼는 중이면 저장된 인원 수는 옛 값이다.
  const targetsChanged =
    narrowed ||
    (initial?.scope === 'MEMBERS' &&
      (members.length !== namedPeople(initial.members).length || groups.length !== initial.memberGroups.length))
  const departmentDeleted = initial?.scope === 'DEPARTMENT' && initial.departmentId == null && departmentId == null

  /** 배열 칸 바꾸기 — 제출한 뒤에는 바로 다시 검증한다. */
  const setList = (field: 'members' | 'groups' | 'admins', next: Named[]) =>
    setValue(field, next, { shouldValidate: isSubmitted, shouldDirty: true })
  const add = (field: 'members' | 'groups' | 'admins', item: Named) => {
    const current = getValues(field)
    if (!current.some((c) => c.id === item.id)) setList(field, [...current, item])
  }
  const remove = (field: 'members' | 'groups' | 'admins', itemId: number) =>
    setList(field, getValues(field).filter((c) => c.id !== itemId))

  /** 내 그룹은 그룹을 남기지 않고 지금 구성원(하위 그룹 포함)을 한 명씩 더한다. */
  const addPersonalGroup = async (group: GroupOption) => {
    try {
      const found = await fetchPersonalGroupMembers(group)
      const names = new Map(found.map((m) => [m.id, m.name]))
      const current = getValues('members')
      const { userIds, added, skipped } = addGroupMembers(current.map((m) => m.id), [...names.keys()])
      setList('members', [...current, ...userIds.slice(current.length).map((id) => ({ id, name: names.get(id) ?? '' }))])
      const message = groupExpansionMessage(group.name, added, skipped)
      if (added === 0) toast.info(message)
      else toast.success(message)
    } catch (error) {
      handleApiError(error, '그룹 구성원을 추가하지 못했습니다')
    }
  }

  const submit = handleSubmit((v) =>
    onSubmit({
      name: v.name,
      description: v.description || null,
      scope: v.scope,
      departmentId: v.scope === 'DEPARTMENT' ? v.departmentId : null,
      memberUserIds: v.scope === 'MEMBERS' ? v.members.map((m) => m.id) : [],
      memberGroupIds: v.scope === 'MEMBERS' ? v.groups.map((g) => g.id) : [],
      writePolicy: v.writePolicy,
      commentsEnabled: v.commentsEnabled,
      mustReadEnabled: v.mustReadEnabled,
      // 필독을 끄면 읽음 현황도 끈다(WP-3167).
      readStatusEnabled: v.mustReadEnabled && v.readStatusEnabled,
      pinEnabled: v.pinEnabled,
      adminUserIds: v.admins.map((a) => a.id),
      listLayout: v.listLayout,
    }),
  )
  const errorProps = (field: 'name' | 'description') =>
    errors[field] ? { 'aria-invalid': true, 'aria-describedby': `board-${field}-error` } : {}

  return (
    <form id={id} onSubmit={submit} noValidate className="space-y-3">
      <div className="divide-y rounded-lg border p-4">
        <Row label="이름" labelFor="board-name">
          <Input id="board-name" className="max-w-sm" {...register('name')} {...errorProps('name')} />
          <FormError id="board-name-error">{errors.name?.message}</FormError>
        </Row>
        <Row label="설명" labelFor="board-description">
          <Input id="board-description" className="max-w-lg" {...register('description')} {...errorProps('description')} />
          <FormError id="board-description-error">{errors.description?.message}</FormError>
        </Row>
        <Row label="범위" labelId="board-scope-label">
          <Controller
            control={control}
            name="scope"
            render={({ field }) => (
              <Segmented options={SCOPES} value={field.value} onChange={field.onChange} labelledBy="board-scope-label" />
            )}
          />
          {scope === 'DEPARTMENT' && (
            <>
              <DepartmentSelect
                value={departmentId}
                onChange={(next) => setValue('departmentId', next, { shouldValidate: isSubmitted, shouldDirty: true })}
                errorId={errors.departmentId ? 'board-department-error' : undefined}
              />
              <p className="text-xs text-muted-foreground">하위 부서를 포함합니다.</p>
              {departmentDeleted && (
                <p role="status" className="text-sm text-destructive">
                  연결된 부서가 삭제되었습니다. 부서를 다시 골라 주세요.
                </p>
              )}
              <FormError id="board-department-error">{errors.departmentId?.message}</FormError>
            </>
          )}
          {scope === 'MEMBERS' && (
            <>
              <div
                role="group"
                aria-label="지정 대상"
                aria-describedby={errors.members ? 'board-members-error' : undefined}
                className="flex flex-wrap items-center gap-1.5"
              >
                <Chips items={groups} onRemove={(itemId) => remove('groups', itemId)} />
                <Chips items={members} onRemove={(itemId) => remove('members', itemId)} />
                <AddTargetPicker
                  label="지정 대상 추가"
                  testIdPrefix="board-member"
                  selectedUserIds={members.map((m) => m.id)}
                  onSelectPerson={(p) => add('members', p)}
                  targets={{
                    groupIds: groups.map((g) => g.id),
                    onSelectDepartment: (g) => add('groups', { id: g.id, name: g.name }),
                    onSelectPersonalGroup: (g) => void addPersonalGroup(g),
                  }}
                />
              </div>
              <FormError id="board-members-error">{errors.members?.message}</FormError>
            </>
          )}
          {initial && !targetsChanged && <p className="text-xs text-muted-foreground">지금 범위 안 {initial.memberCount}명</p>}
          {narrowed && (
            <p role="status" className="text-sm text-destructive">
              범위 밖이 된 사람은 더는 볼 수 없습니다
            </p>
          )}
        </Row>
        <Row label="글쓰기" labelId="board-write-label">
          <Controller
            control={control}
            name="writePolicy"
            render={({ field }) => (
              <Segmented options={WRITE_POLICIES} value={field.value} onChange={field.onChange} labelledBy="board-write-label" />
            )}
          />
        </Row>
        <Row label="목록 모양" labelId="board-layout-label">
          <Controller
            control={control}
            name="listLayout"
            render={({ field }) => (
              <Segmented options={LIST_LAYOUTS} value={field.value} onChange={field.onChange} labelledBy="board-layout-label" />
            )}
          />
        </Row>
        <Row label="관리자" labelId="board-admins-label">
          <div
            role="group"
            aria-labelledby="board-admins-label"
            aria-describedby={errors.admins ? 'board-admins-error' : undefined}
            className="flex flex-wrap items-center gap-1.5"
          >
            <Chips items={admins} onRemove={(itemId) => remove('admins', itemId)} />
            <AddTargetPicker
              label="관리자 추가"
              testIdPrefix="board-admin"
              selectedUserIds={admins.map((a) => a.id)}
              onSelectPerson={(p) => add('admins', p)}
            />
          </div>
          {!initial && <p className="text-xs text-muted-foreground">비워 두면 만든 사람이 관리자가 됩니다.</p>}
          <FormError id="board-admins-error">{errors.admins?.message}</FormError>
        </Row>
        <Row label="글 기능" labelId="board-features-label">
          <div role="group" aria-labelledby="board-features-label" className="space-y-2 sm:pt-2">
            {FEATURES.map((feature) => (
              <Controller
                key={feature.name}
                control={control}
                name={feature.name}
                render={({ field }) => (
                  <div className="flex items-center gap-2 pointer-coarse:min-h-11">
                    {/* 읽음 현황은 필독 지정을 켜야 고를 수 있다(WP-3167) — 꺼진 동안은 꺼짐으로 보이고, 다시 켜면 고른 값이 돌아온다. */}
                    <Checkbox
                      id={feature.id}
                      checked={field.value && !locked(feature.name)}
                      disabled={locked(feature.name)}
                      onCheckedChange={(v) => field.onChange(v === true)}
                    />
                    <Label htmlFor={feature.id}>{feature.label}</Label>
                  </div>
                )}
              />
            ))}
          </div>
        </Row>
      </div>
      <FormError>{serverError}</FormError>
    </form>
  )
}
