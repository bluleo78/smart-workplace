// 그룹 생성/편집 다이얼로그(개인 그룹·조직도 공유) + 멤버 통합 검색 피커.
import { zodResolver } from '@hookform/resolvers/zod'
import axios from 'axios'
import { useEffect, useState } from 'react'
import { useForm } from 'react-hook-form'

import { contactsApi } from '@/api/contacts'
import {
  Select, SelectContent, SelectItem, SelectTrigger, SelectValue,
} from '@/components/overlay/select'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { FormField } from '@/components/ui/form-field'
import { Input } from '@/components/ui/input'
import {
  useAddGroupMember,
  useCreateUserGroup,
  useRemoveGroupMember,
  useUpdateUserGroup,
} from '@/hooks/queries/useUserGroupMutations'
import { extractApiError } from '@/lib/api-error'
import { type UserGroupFormData, userGroupSchema } from '@/lib/validations/userGroup'
import type { ContactSummary } from '@/types/contact'
import type { GroupMemberType, UserGroupDetail, UserGroupVisibility } from '@/types/userGroup'

interface Props {
  open: boolean
  onOpenChange: (open: boolean) => void
  /** 편집 대상(직속 멤버 포함). null 이면 생성 모드. */
  group: UserGroupDetail | null
  /** 부모 선택 후보(같은 visibility 그룹 평면 목록). */
  parentOptions: { id: number; name: string }[]
  /** 생성 시 그룹 종류. 기본 개인. */
  visibility?: UserGroupVisibility
  /** 생성 모드에서 미리 채울 상위 그룹 id(하위 추가용). */
  defaultParentId?: number | null
}

interface PickedMember {
  targetType: GroupMemberType
  targetId: number
  name: string
}

/** 개인/공유 그룹 생성·편집 + 멤버 통합 검색 피커. visibility prop 으로 그룹 종류를 구분. */
export function GroupForm({
  open, onOpenChange, group, parentOptions, visibility = 'PERSONAL', defaultParentId = null,
}: Props) {
  const isEdit = !!group
  const create = useCreateUserGroup()
  const update = useUpdateUserGroup()
  const addMember = useAddGroupMember()
  const removeMember = useRemoveGroupMember()
  const form = useForm<UserGroupFormData>({
    resolver: zodResolver(userGroupSchema),
    defaultValues: { name: '', parentId: null },
  })

  const [picked, setPicked] = useState<PickedMember[]>([])
  const [memberSearch, setMemberSearch] = useState('')
  const [results, setResults] = useState<ContactSummary[]>([])

  // 다이얼로그 열릴 때마다 상태 초기화/프리필
  useEffect(() => {
    if (!open) return
    if (group) {
      form.reset({ name: group.name, parentId: group.parentId })
      setPicked(
        group.members.map((m) => ({ targetType: m.targetType, targetId: m.targetId, name: m.name })),
      )
    } else {
      // 생성 모드: defaultParentId 가 있으면 하위 추가용으로 미리 채움
      form.reset({ name: '', parentId: defaultParentId ?? null })
      setPicked([])
    }
    setMemberSearch('')
    setResults([])
  }, [open, group, form, defaultParentId])

  // 멤버 검색 — contacts 통합 목록 재사용(디바운스 300ms)
  useEffect(() => {
    if (!memberSearch.trim()) {
      setResults([])
      return
    }
    const handle = setTimeout(() => {
      contactsApi
        .list({ search: memberSearch.trim() })
        .then((r) => setResults(r.data.items))
        .catch(() => setResults([]))
    }, 300)
    return () => clearTimeout(handle)
  }, [memberSearch])

  const isPicked = (c: ContactSummary) =>
    picked.some((p) => p.targetType === c.type && p.targetId === c.id)

  const togglePick = (c: ContactSummary) => {
    setPicked((prev) =>
      isPicked(c)
        ? prev.filter((p) => !(p.targetType === c.type && p.targetId === c.id))
        : [...prev, { targetType: c.type, targetId: c.id, name: c.name }],
    )
  }

  const onSubmit = form.handleSubmit(async (data) => {
    try {
      if (isEdit && group) {
        // 부분 수정 — 폼이 다루지 않는 code·sortOrder 는 생략해 서버가 현재 값을 유지한다.
        // 상위 그룹 '최상위'(null) 선택은 parentId 가 아닌 moveToRoot 플래그로 보낸다.
        await update.mutateAsync({
          id: group.id,
          body: {
            name: data.name,
            ...(data.parentId == null ? { moveToRoot: true } : { parentId: data.parentId }),
          },
        })
        // 멤버 diff 적용
        const before = group.members
        const removed = before.filter(
          (b) => !picked.some((p) => p.targetType === b.targetType && p.targetId === b.targetId),
        )
        const added = picked.filter(
          (p) => !before.some((b) => b.targetType === p.targetType && b.targetId === p.targetId),
        )
        for (const r of removed) {
          await removeMember.mutateAsync({ id: group.id, targetType: r.targetType, targetId: r.targetId })
        }
        for (const a of added) {
          await addMember.mutateAsync({ id: group.id, body: { targetType: a.targetType, targetId: a.targetId } })
        }
      } else {
        // visibility prop 으로 동적화 — PERSONAL(기본) · SHARED 모두 지원
        const created = await create.mutateAsync({
          name: data.name,
          parentId: data.parentId,
          visibility,
          code: null,
          sortOrder: 0,
        })
        for (const a of picked) {
          await addMember.mutateAsync({ id: created.id, body: { targetType: a.targetType, targetId: a.targetId } })
        }
      }
      onOpenChange(false)
    } catch (err) {
      // 이름 중복(400, "이미 존재하는 그룹 이름입니다" 접두)은 토스트뿐 아니라 이름 필드에도
      // 인라인 에러로 노출한다(컨테이너류 이름 중복 하드 차단 정책 — #688/#696/#803 일괄 결정).
      // 그 외 400(부모 사이클 등)은 기존대로 토스트만 — 이름 필드와 무관한 에러이기 때문.
      const message = extractApiError(err, '')
      if (axios.isAxiosError(err) && err.response?.status === 400 && message.startsWith('이미 존재하는 그룹 이름입니다')) {
        form.setError('name', { message })
      }
      /* 나머지 에러 토스트는 mutation onError 가 처리 */
    }
  })

  const saving = create.isPending || update.isPending || addMember.isPending || removeMember.isPending
  // 창 제목·sr-only 설명 — 조직 그룹(「하위 조직 추가」 포함)과 내 그룹 중 무엇을 만드는지 제목으로 구분한다(WP-3265).
  const title = isEdit ? '그룹 수정' : visibility === 'SHARED' ? '새 조직 그룹' : '새 그룹'

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      {/* grid-cols-[minmax(0,1fr)]: 기본 auto 열은 내용의 min-content(긴 이름 검색 결과·칩)만큼 넓어져 창 밖으로 넘쳤다 —
          열을 창 폭에 묶어 안쪽 말줄임이 먹게 한다(WP-548). */}
      <DialogContent
        data-testid="group-form-dialog"
        className="max-h-[85vh] grid-cols-[minmax(0,1fr)] overflow-y-auto"
      >
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
          <DialogDescription className="sr-only">{title}</DialogDescription>
        </DialogHeader>
        <form onSubmit={onSubmit} className="space-y-3">
          <FormField label="이름" htmlFor="g-name" error={form.formState.errors.name?.message}>
            <Input id="g-name" data-testid="g-name" {...form.register('name')} />
          </FormField>
          <FormField label="상위 그룹" htmlFor="g-parent">
            {/* shadcn Select — native <select> 대신 사용(다크모드 스타일 일관성 #270).
                Radix는 빈 문자열 value를 허용하지 않아 '__top__' 센티넬로 최상위(null)를 표현. */}
            <Select
              value={form.watch('parentId') != null ? String(form.watch('parentId')) : '__top__'}
              onValueChange={(v) =>
                form.setValue('parentId', v === '__top__' ? null : Number(v))
              }
            >
              <SelectTrigger id="g-parent" data-testid="g-parent" className="w-full">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="__top__">최상위</SelectItem>
                {parentOptions
                  .filter((o) => !group || o.id !== group.id)
                  .map((o) => (
                    <SelectItem key={o.id} value={String(o.id)}>
                      {o.name}
                    </SelectItem>
                  ))}
              </SelectContent>
            </Select>
          </FormField>

          {/* 멤버 통합 검색 피커 */}
          <div className="space-y-2">
            <span className="text-sm font-medium">멤버</span>
            <Input
              data-testid="g-member-search"
              placeholder="멤버·외부 연락처 검색"
              value={memberSearch}
              onChange={(e) => setMemberSearch(e.target.value)}
            />
            {results.length > 0 && (
              <div className="max-h-40 overflow-y-auto rounded-md border">
                {results.map((c) => (
                  <button
                    key={`${c.type}-${c.id}`}
                    type="button"
                    data-testid={`g-member-result-${c.type}-${c.id}`}
                    onClick={() => togglePick(c)}
                    className="flex w-full items-center justify-between gap-2 px-3 py-2 text-left text-sm hover:bg-accent/50"
                  >
                    {/* min-w-0: flex 자식은 기본 min-width:auto 라 truncate 가 안 먹어 긴 이름이 창을 옆으로 늘렸다(WP-548) */}
                    {/* WP-2746: 말줄임(truncate)으로 잘린 긴 이름을 호버 title 로 전체 읽게 한다(아래 선택 칩과 같은 방식). */}
                    <span className="min-w-0 truncate" title={c.name}>
                      {c.name}{' '}
                      <span className="text-xs text-muted-foreground">
                        {c.type === 'MEMBER' ? '멤버' : '외부'}
                      </span>
                    </span>
                    {isPicked(c) && <span className="shrink-0 text-xs text-primary">선택됨</span>}
                  </button>
                ))}
              </div>
            )}
            <div className="flex flex-wrap gap-1" data-testid="g-picked">
              {picked.map((p) => (
                <span
                  key={`${p.targetType}-${p.targetId}`}
                  className="flex max-w-full min-w-0 items-center gap-1 rounded bg-accent px-2 py-1 text-xs"
                >
                  {/* 선택 칩도 창 폭 안에서 말줄임 — 긴 이름 칩이 창을 넓히지 않게(WP-548) */}
                  <span className="min-w-0 truncate" title={p.name}>
                    {p.name}
                  </span>
                  <button
                    type="button"
                    data-testid={`g-picked-remove-${p.targetType}-${p.targetId}`}
                    onClick={() =>
                      setPicked((prev) =>
                        prev.filter(
                          (x) => !(x.targetType === p.targetType && x.targetId === p.targetId),
                        ),
                      )
                    }
                    className="shrink-0 text-muted-foreground hover:text-foreground"
                  >
                    ×
                  </button>
                </span>
              ))}
            </div>
          </div>

          <DialogFooter>
            <Button type="button" variant="ghost" onClick={() => onOpenChange(false)}>
              취소
            </Button>
            <Button type="submit" disabled={saving} data-testid="g-save">
              {saving ? '저장 중…' : '저장'}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}
