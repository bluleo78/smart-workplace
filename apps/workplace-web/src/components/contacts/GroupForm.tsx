// 그룹 생성/편집 다이얼로그(개인 그룹·조직도 공유) + 멤버 통합 검색 피커.
import { zodResolver } from '@hookform/resolvers/zod'
import axios from 'axios'
import { useCallback, useEffect, useRef, useState } from 'react'
import { useForm } from 'react-hook-form'
import { toast } from 'sonner'

import { contactsApi } from '@/api/contacts'
import { LoadErrorState } from '@/components/LoadErrorState'
import {
  Select, SelectContent, SelectItem, SelectTrigger, SelectValue,
} from '@/components/overlay/select'
import { ResultStatus } from '@/components/ResultStatus'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { FormField } from '@/components/ui/form-field'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import {
  useAddGroupMember,
  useCreateUserGroup,
  useRemoveGroupMember,
  useUpdateUserGroup,
} from '@/hooks/queries/useUserGroupMutations'
import { extractApiError } from '@/lib/api-error'
import { cn } from '@/lib/utils'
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

/** 이 창에서 서버에 이미 저장된 상태. 다시 저장하면 이것과의 차이만 보낸다. */
interface SavedGroup {
  id: number
  name: string
  parentId: number | null
  members: PickedMember[]
}

/** 같은 멤버인지 — 종류(멤버·외부)와 id 로 본다. 종류가 다르면 id 가 겹칠 수 있다. */
const sameMember = (a: PickedMember, b: PickedMember) =>
  a.targetType === b.targetType && a.targetId === b.targetId

/** 검색 결과 한 줄을 고른 멤버 모양으로 바꾼다. */
const toPicked = (c: ContactSummary): PickedMember => ({ targetType: c.type, targetId: c.id, name: c.name })

/**
 * 잠겼거나 바쁜 칸·단추의 모양(WP-3291). disabled 로 끄면 쓰던 칸·누른 단추의 초점이 body 로 빠지므로,
 * readOnly·aria-disabled 로 알리고 값 변경·제출은 처리 함수에서 무시하며 직접 흐리게 한다.
 * 요소에 opacity 를 걸면 초점 링까지 흐려져 초점 자리가 보이지 않으므로, 글자·테두리·바탕 색(또는 자식)만 옅게 하고 호버 색도 멈춘다.
 */
const LOCKED_FIELD_CLASS =
  'cursor-progress border-input/50 text-foreground/50 placeholder:text-muted-foreground/50 dark:hover:bg-input/30'
/** 잠긴 검색 결과 줄 — 안의 글자마다 색이 달라 자식을 흐린다. */
const LOCKED_ROW_CLASS = 'cursor-progress hover:bg-transparent *:opacity-50'
/** 잠긴 멤버 빼기(×) 단추. */
const LOCKED_REMOVE_CLASS = 'cursor-progress text-muted-foreground/50 hover:text-muted-foreground/50'
/** 바쁜 저장 단추. */
const BUSY_SUBMIT_CLASS = 'cursor-progress bg-primary/50 hover:bg-primary/50'

/** 멤버 검색에 맞는 사람이 없을 때의 문구 — 보이는 글과 낭독이 함께 쓴다(WP-3336). */
const NO_MATCH_TEXT = '검색 결과가 없습니다'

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
  // 지금 검색어의 검색 상태(WP-3336) — 응답 전이면 null. 실패를 「맞는 사람 없음」과 가른다.
  // retrying 은 실패 뒤 다시 시도하는 중 — 안내를 띄운 채 단추만 잠근다.
  const [outcome, setOutcome] = useState<'ok' | 'failed' | 'retrying' | null>(null)
  const noMatch = outcome === 'ok' && results.length === 0
  // 검색 요청 순번 — 순번이 지난 요청의 응답·실패는 버린다(WP-3275).
  const searchSeq = useRef(0)
  const searchInputRef = useRef<HTMLInputElement>(null)
  const resultListRef = useRef<HTMLDivElement>(null)
  // 실제로 보내는 검색어 — 끝에 공백만 더한 것은 같은 검색이다(WP-3336).
  const term = memberSearch.trim()
  // 저장 회차(WP-3275) — 창을 여닫을 때마다 새 객체로 바꾼다. 앞 저장은 자기 회차만 고치고 새 창은 건드리지 않는다.
  // saving 은 그 회차의 제출이 이미 시작됐다는 표시다 — 다시 그리기 전(같은 틱)의 두 번째 제출을 막는다(WP-3291).
  const sessionRef = useRef<{ saved: SavedGroup | null; saving: boolean }>({ saved: null, saving: false })
  // 이 창의 저장이 도는 중(WP-3291). 앞 회차의 저장은 새 창의 값을 건드리지 않고, 성공하면 닫히는 동안에도 켜 둔다.
  const [locked, setLocked] = useState(false)
  // 상위 그룹 목록의 열림 — 제어 상태로 두어 잠긴 동안 열리지 않게 한다(WP-3291).
  const [parentOpen, setParentOpen] = useState(false)
  // 이 창에서 만든 그룹 id — 멤버 추가가 실패해 창이 남으면 상위 그룹 후보에서 뺀다(자기 자신은 상위가 될 수 없다).
  const [createdId, setCreatedId] = useState<number | null>(null)

  // 다이얼로그 열릴 때마다 상태 초기화/프리필
  useEffect(() => {
    // 닫을 때도 회차를 끝낸다 — 앞 저장이 다시 여는 순간에 끝나도 새 창을 닫지 못하게(WP-3275).
    sessionRef.current = { saved: null, saving: false }
    if (!open) return
    setLocked(false)
    if (group) {
      const members = group.members.map((m) => ({ targetType: m.targetType, targetId: m.targetId, name: m.name }))
      sessionRef.current.saved = { id: group.id, name: group.name, parentId: group.parentId, members }
      form.reset({ name: group.name, parentId: group.parentId })
      setPicked(members)
    } else {
      // 생성 모드: defaultParentId 가 있으면 하위 추가용으로 미리 채움
      form.reset({ name: '', parentId: defaultParentId ?? null })
      setPicked([])
    }
    setCreatedId(null)
    setMemberSearch('')
    setResults([])
    setOutcome(null)
  }, [open, group, form, defaultParentId])

  // 멤버 검색 — contacts 통합 목록 재사용. 디바운스와 「다시 시도」가 함께 쓴다(WP-3336).
  const runSearch = useCallback((search: string) => {
    const seq = ++searchSeq.current
    const finish = (items: ContactSummary[], next: 'ok' | 'failed') => {
      // 그새 검색어가 바뀌었으면 늦게 온 응답·실패가 지금 목록을 덮지 않게 버린다(WP-3275).
      if (seq !== searchSeq.current) return
      setResults(items)
      setOutcome(next)
    }
    contactsApi
      .list({ search })
      .then((r) => finish(r.data.items, 'ok'))
      .catch(() => finish([], 'failed'))
  }, [])

  // 디바운스 300ms. 새 응답이 올 때까지 앞 목록은 그대로 둔다(글자마다 목록이 사라졌다 나타나지 않게).
  useEffect(() => {
    if (!term) {
      setResults([])
      return
    }
    const handle = setTimeout(() => runSearch(term), 300)
    return () => {
      // 검색어가 바뀌거나 지워지면 앞 요청은 무효(WP-3275).
      searchSeq.current += 1
      clearTimeout(handle)
    }
  }, [term, runSearch])

  const isPicked = (c: ContactSummary) => picked.some((p) => sameMember(p, toPicked(c)))

  const togglePick = (c: ContactSummary) => {
    // 저장하는 동안 고른 멤버는 그대로다 — 바꿔도 보내지 않고 창이 닫혀 사라진다(WP-3291).
    if (locked) return
    const member = toPicked(c)
    setPicked((prev) => (isPicked(c) ? prev.filter((p) => !sameMember(p, member)) : [...prev, member]))
  }

  // locked — 이 창의 저장이 네 요청 사이에 잠깐 비는 틈에도 풀리지 않게 한다(WP-3291).
  // isPending 넷 — 앞 창의 요청이 도는 동안 새 창의 저장도 막는다(요청 사이의 틈까지 막지는 않는다).
  const saving = locked || create.isPending || update.isPending || addMember.isPending || removeMember.isPending

  const onSubmit = form.handleSubmit(async (data) => {
    // 저장 도중 창을 닫고 다시 열 수 있으니, 시작할 때의 회차를 끝까지 쓴다(WP-3275).
    const session = sessionRef.current
    // 닫히는 동안(약 0.2초) 창이 아직 보여 「저장」이 눌릴 수 있다 — 회차는 이미 비어 새 그룹을 만들게 되므로 아무것도 하지 않는다.
    // 수정 창은 저장된 상태가 없으면 어떤 경우에도 만들기로 가지 않는다(WP-3275).
    // 저장 중의 제출(연달아 누름·Enter)은 무시한다 — 단추를 disabled 로 끄지 않으므로 여기서 막는다(WP-3291).
    if (!open || session.saving || saving || (isEdit && !session.saved)) return
    session.saving = true
    setLocked(true)
    try {
      let saved = session.saved
      // 생성·수정 요청은 성공하면 스스로 알린다. 그 알림이 떴는지 기억한다.
      let notified = false
      if (!saved) {
        // visibility prop 으로 동적화 — PERSONAL(기본) · SHARED 모두 지원
        const created = await create.mutateAsync({
          name: data.name,
          parentId: data.parentId,
          visibility,
          code: null,
          sortOrder: 0,
        })
        saved = { id: created.id, name: data.name, parentId: data.parentId, members: [] }
        session.saved = saved
        notified = true
        if (sessionRef.current === session) setCreatedId(created.id)
      } else {
        // 저장된 것과 다른 칸만 보낸다(WP-3275) — 저장 중 취소하고 다시 연 수정 창은 앞 저장 전의 값을 들고 있을 수 있어,
        // 고치지 않은 칸까지 보내면 방금 바꾼 값을 되돌린다. 폼이 다루지 않는 code·sortOrder 도 생략해 서버가 현재 값을 유지한다.
        // 상위 그룹 '최상위'(null) 선택은 parentId 가 아닌 moveToRoot 플래그로 보낸다.
        const nameChanged = saved.name !== data.name
        const parentChanged = saved.parentId !== data.parentId
        if (nameChanged || parentChanged) {
          await update.mutateAsync({
            id: saved.id,
            body: {
              ...(nameChanged && { name: data.name }),
              ...(parentChanged && (data.parentId == null ? { moveToRoot: true } : { parentId: data.parentId })),
            },
          })
          saved.name = data.name
          saved.parentId = data.parentId
          notified = true
        }
      }
      // 멤버 diff 적용 — 하나 성공할 때마다 저장 상태를 고쳐, 중간에 실패해도 다시 저장할 때 같은 요청을 되풀이하지 않는다.
      const removed = saved.members.filter((m) => !picked.some((p) => sameMember(p, m)))
      const added = picked.filter((p) => !saved.members.some((m) => sameMember(p, m)))
      for (const r of removed) {
        await removeMember.mutateAsync({ id: saved.id, targetType: r.targetType, targetId: r.targetId })
        saved.members = saved.members.filter((m) => !sameMember(m, r))
      }
      for (const p of added) {
        await addMember.mutateAsync({ id: saved.id, body: { targetType: p.targetType, targetId: p.targetId } })
        saved.members = [...saved.members, p]
      }
      // 멤버만 고친 저장은 알림이 없다 — 수정 창이든, 멤버 추가가 실패해 다시 저장한 새 그룹 창이든 저장됐다고 알린다.
      if (!notified) toast.success('그룹을 수정했습니다')
      // 그새 새 창이 열렸으면 닫지 않는다.
      if (sessionRef.current === session) onOpenChange(false)
    } catch (err) {
      // 실패하면 다시 저장할 수 있게 푼다. 성공 때는 풀지 않는다 — 닫히는 동안 또 눌려도 무시한다(WP-3291).
      session.saving = false
      if (sessionRef.current === session) setLocked(false)
      // 이름 중복(400, "이미 존재하는 그룹 이름입니다" 접두)은 토스트뿐 아니라 이름 필드에도
      // 인라인 에러로 노출한다(컨테이너류 이름 중복 하드 차단 정책 — #688/#696/#803 일괄 결정).
      // 그 외 400(부모 사이클 등)은 기존대로 토스트만 — 이름 필드와 무관한 에러이기 때문.
      const message = extractApiError(err, '')
      if (
        sessionRef.current === session &&
        axios.isAxiosError(err) &&
        err.response?.status === 400 &&
        message.startsWith('이미 존재하는 그룹 이름입니다')
      ) {
        form.setError('name', { message })
      }
      /* 나머지 에러 토스트는 mutation onError 가 처리 */
    }
  })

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
            {/* 저장하는 동안 고친 값은 보내지지 않고 사라지므로 잠근다(WP-3291). */}
            <Input
              id="g-name"
              data-testid="g-name"
              {...form.register('name')}
              readOnly={locked}
              className={cn(locked && LOCKED_FIELD_CLASS)}
            />
          </FormField>
          <FormField label="상위 그룹" htmlFor="g-parent">
            {/* shadcn Select — native <select> 대신 사용(다크모드 스타일 일관성 #270).
                Radix는 빈 문자열 value를 허용하지 않아 '__top__' 센티넬로 최상위(null)를 표현. */}
            <Select
              open={parentOpen && !locked}
              onOpenChange={(next) => setParentOpen(next && !locked)}
              value={form.watch('parentId') != null ? String(form.watch('parentId')) : '__top__'}
              onValueChange={(v) => {
                // 닫힌 칸에서 글자를 쳐도 Radix 가 값을 바꾼다 — 저장하는 동안은 무시한다(WP-3291).
                if (!locked) form.setValue('parentId', v === '__top__' ? null : Number(v))
              }}
            >
              <SelectTrigger
                id="g-parent"
                data-testid="g-parent"
                aria-disabled={locked || undefined}
                className={cn('w-full', locked && LOCKED_FIELD_CLASS)}
              >
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="__top__">최상위</SelectItem>
                {parentOptions
                  .filter((o) => o.id !== (group?.id ?? createdId))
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
            {/* 검색 칸의 이름이 되게 연결한다 — placeholder 만으로는 스크린리더의 이름으로 약하다(WP-3336). */}
            <Label htmlFor="g-member-search">멤버</Label>
            {/* 검색 칸은 폼 안이라 Enter 가 곧 저장이 된다 — 기본 동작을 막는다(WP-3323).
                한글 조합을 확정하는 Enter 뒤에 Enter 가 한 번 더 따라올 수 있어 조합 여부로 가르지 않는다. */}
            <Input
              id="g-member-search"
              data-testid="g-member-search"
              onKeyDown={(e) => {
                if (e.key === 'Enter') e.preventDefault()
              }}
              placeholder="멤버·외부 연락처 검색"
              value={memberSearch}
              ref={searchInputRef}
              onChange={(e) => {
                const next = e.target.value
                // 검색어가 달라지면 앞 검색어의 실패·결과 없음 안내를 바로 지운다(WP-3336).
                if (next.trim() !== term) setOutcome(null)
                setMemberSearch(next)
              }}
              readOnly={locked}
              className={cn(locked && LOCKED_FIELD_CLASS)}
            />
            {/* 실패를 「없는 사람」처럼 보이지 않게 안내와 다시 시도를 둔다(WP-3336). 읽기는 안내의 role="alert" 가 한다. */}
            {(outcome === 'failed' || outcome === 'retrying') && (
              <LoadErrorState
                variant="inline"
                title="검색에 실패했습니다"
                className="rounded-md border"
                testId="g-member-search-error"
                retrying={outcome === 'retrying'}
                onRetry={() => {
                  setOutcome('retrying')
                  runSearch(term)
                }}
                // 안내가 사라지면 초점은 첫 결과, 없으면 검색 칸 — 멤버 빼기 단추로 새지 않게.
                focusAfterRetry={() => resultListRef.current?.querySelector('button') ?? searchInputRef.current}
              />
            )}
            {noMatch && (
              <p data-testid="g-member-search-empty" className="px-3 py-2 text-sm text-muted-foreground">
                {NO_MATCH_TEXT}
              </p>
            )}
            {/* 결과 없음만 읽는다 — 실패까지 넣으면 두 번 읽힌다(WP-3336). */}
            <ResultStatus
              conditionKey={term}
              ready={noMatch}
              text={NO_MATCH_TEXT}
              testId="g-member-search-status"
            />
            {results.length > 0 && (
              <div ref={resultListRef} className="max-h-40 overflow-y-auto rounded-md border">
                {results.map((c) => (
                  <button
                    key={`${c.type}-${c.id}`}
                    type="button"
                    data-testid={`g-member-result-${c.type}-${c.id}`}
                    onClick={() => togglePick(c)}
                    aria-disabled={locked || undefined}
                    className={cn(
                      'flex w-full items-center justify-between gap-2 px-3 py-2 text-left text-sm hover:bg-accent/50',
                      locked && LOCKED_ROW_CLASS,
                    )}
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
                    // 「×」만으로는 누구를 빼는지 알 수 없어 이름을 담는다(WP-3336).
                    aria-label={`${p.name} 빼기`}
                    onClick={(e) => {
                      if (locked) return
                      // 누른 단추는 사라지므로 빼기 전에 초점을 다음 → 앞 멤버, 없으면 검색 칸으로 옮긴다(WP-3353).
                      const chip = e.currentTarget.parentElement
                      const neighbor = chip?.nextElementSibling ?? chip?.previousElementSibling
                      ;(neighbor?.querySelector('button') ?? searchInputRef.current)?.focus()
                      setPicked((prev) => prev.filter((x) => !sameMember(x, p)))
                    }}
                    // 초점이 다음 × 로 옮겨 가므로, 누르고 있는 Enter 가 멤버를 이어서 빼지 않게 막는다(WP-3353).
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' && e.repeat) e.preventDefault()
                    }}
                    aria-disabled={locked || undefined}
                    className={cn('shrink-0 text-muted-foreground hover:text-foreground', locked && LOCKED_REMOVE_CLASS)}
                  >
                    ×
                  </button>
                </span>
              ))}
            </div>
          </div>

          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>
              취소
            </Button>
            <Button
              type="submit"
              // 저장 중의 제출은 onSubmit 이 무시한다(WP-3291).
              aria-disabled={saving || undefined}
              aria-busy={saving || undefined}
              className={cn(saving && BUSY_SUBMIT_CLASS)}
              data-testid="g-save"
            >
              {saving ? '저장 중…' : '저장'}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}
