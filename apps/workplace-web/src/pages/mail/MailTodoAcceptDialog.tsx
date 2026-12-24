// 메일 할 일 제안 담기 대화상자(WP-2392) — 제목·프로젝트·마감을 확인하고 이슈로 담는다.
// 바뀐 필드만 요청에 싣는다(서버가 제안 값을 쓴다). 다른 제안으로 다시 열리면 item.id 로 key 를 바꿔 입력을 새로 채운다.
// 프로젝트 목록은 내가 실제 멤버인 프로젝트만 보인다(WP-2392 리뷰 후속 — ADMIN 은 목록에 비멤버 프로젝트도 받는데 서버가 그 담기를 400 으로 막는다).
import { useState } from 'react'
import { toast } from 'sonner'

import {
  Select, SelectContent, SelectGroup, SelectItem, SelectLabel, SelectTrigger, SelectValue,
} from '@/components/overlay/select'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import {
  Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle,
} from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { useAuth } from '@/hooks/useAuth'
import { useSaveSession } from '@/hooks/useSaveSession'
import { useSingleLineEnter } from '@/hooks/useSingleLineEnter'
import { ASSIGNEE_SECTION_HEADING_CLASS } from '@/lib/assigneeSections'
import { busyPrimaryProps, LOCKED_LABEL_CLASS, lockedCheckboxProps, lockedFieldProps } from '@/lib/busyControl'
import { groupMailTodoProjects } from '@/lib/mailTodoProjectGroups'
import { canHoldMailTodo } from '@/lib/projectPermissions'
import { cn } from '@/lib/utils'
import { ISSUE_TITLE_MAX_LENGTH } from '@/lib/validations/issue'
import type { MailTodoAcceptRequest, MailTodoSuggestion } from '@/types/mailTodo'

import { isStaleMailTodoAcceptError, useAcceptingMailTodoIds, useAcceptMailTodo } from '../../hooks/queries/useMailTodos'
import { useAllProjects } from '../../hooks/queries/useProjects'

/** 입력값 → 요청 본문. 바뀌지 않은 필드는 싣지 않는다(제목·마감은 제안 값과 비교, done 은 켠 때만). */
function buildAcceptBody(item: MailTodoSuggestion, projectKey: string, title: string, due: string, done: boolean): MailTodoAcceptRequest {
  const body: MailTodoAcceptRequest = { projectKey }
  const trimmed = title.trim()
  if (trimmed !== item.title) body.title = trimmed
  if (due && due !== item.dueDate) body.dueDate = due
  if (!due && item.dueDate) body.clearDueDate = true
  // 이미 끝낸 일 — 켠 때만 싣는다(끄면 기존 요청과 같다, WP-2973).
  if (done) body.done = true
  return body
}

export function MailTodoAcceptDialog({
  item, defaultProjectKey, open, onOpenChange, onSettled,
}: {
  item: MailTodoSuggestion | null
  defaultProjectKey: string | null
  open: boolean
  onOpenChange: (v: boolean) => void
  /** 담기 요청이 끝나 그 제안의 대화상자를 닫을 때 — 제안 id 를 넘겨, 그사이 다른 제안으로 다시 연 대화상자는 닫지 않게 한다. */
  onSettled: (itemId: number) => void
}) {
  // 닫힘 애니메이션 동안에도 마지막 제안을 그린다 — 부모가 대상을 비우면 item 이 null 이 되어 빈 대화상자가 사라지는 것이 보였다(WP-2392 리뷰 후속).
  const [lastItem, setLastItem] = useState(item)
  if (item && item !== lastItem) setLastItem(item)
  const shown = item ?? lastItem
  return (
    <Dialog open={open && !!item} onOpenChange={onOpenChange}>
      <DialogContent data-testid="mail-todo-accept-dialog">
        {shown && (
          <AcceptForm
            key={shown.id}
            item={shown}
            open={open && !!item}
            defaultProjectKey={defaultProjectKey}
            onCancel={() => onOpenChange(false)}
            onSettled={onSettled}
          />
        )}
      </DialogContent>
    </Dialog>
  )
}

/** 대화상자 안 폼 — 제안마다 새로 마운트되어 초기값이 그 제안 값이 된다. */
function AcceptForm({
  item, open, defaultProjectKey, onCancel, onSettled,
}: {
  item: MailTodoSuggestion
  /** 대화상자가 열려 있는지 — 닫히는 애니메이션 중에는 false 라 제출하지 않는다(WP-3427). */
  open: boolean
  defaultProjectKey: string | null
  onCancel: () => void
  onSettled: (itemId: number) => void
}) {
  const { user } = useAuth()
  const projectsQuery = useAllProjects()
  const accept = useAcceptMailTodo()
  // 이 제안의 담기가 어디서든(닫았다 다시 연 앞 폼 포함) 도는 중인지 — 다시 담지 못하게 막는다.
  const acceptingIds = useAcceptingMailTodoIds()
  const pending = accept.isPending || acceptingIds.has(item.id)
  // 저장 회차(WP-3427) — 담기를 한 번만 시작하고, 닫히는 애니메이션 중(open 이 false)의 제출을 거른다.
  const { saving, begin } = useSaveSession(open)
  // 담는 동안 입력을 잠근다 — 그동안 고친 값은 보내지지 않는다. 앞 폼의 담기가 도는 중이어도 끝나면 이 창이 닫히므로 같다.
  const locked = saving || pending
  const projects = (projectsQuery.data?.content ?? []).filter(canHoldMailTodo)
  // 개인 프로젝트를 맨 위 「개인」 묶음, 그 아래 「팀」·「접수함」 묶음으로 나눈다(WP-2972).
  const groups = groupMailTodoProjects(projects)
  const [title, setTitle] = useState(item.title)
  const [due, setDue] = useState(item.dueDate ?? '')
  const [pickedKey, setPickedKey] = useState<string | null>(null)
  // 「완료로 담기」 — 이미 끝낸 일을 완료 상태 이슈로 담는다(WP-2973).
  const [done, setDone] = useState(false)
  // 프로젝트 — 고른 값이 목록에 있으면 그것, 아니면 기본 프로젝트(목록에 있을 때), 아니면 보이는 맨 위 프로젝트(상태 대신 파생).
  const projectKey =
    projects.find((p) => p.key === pickedKey)?.key ??
    projects.find((p) => p.key === defaultProjectKey)?.key ??
    groups[0]?.projects[0]?.key ??
    ''
  const sender = item.fromName || item.fromAddress || ''
  const noProjects = projectsQuery.isSuccess && projects.length === 0

  // 제목 칸 Enter 제출 — 한글 조합·자동 반복 Enter 를 거른다(WP-3427).
  const enterKey = useSingleLineEnter()

  const onSubmit = async () => {
    if (!title.trim() || !projectKey || pending) return
    const attempt = begin()
    if (!attempt) return
    try {
      const { issueKey } = await accept.mutateAsync({ id: item.id, body: buildAcceptBody(item, projectKey, title, due, done) })
      toast.success(done ? `${issueKey} 를 완료로 담았습니다` : `${issueKey} 에 담았습니다`)
      // 닫기는 이 제안 id 로 — 요청 중에 취소하고 다른 제안을 열었으면 그 대화상자는 그대로 둔다(부모가 id 를 맞춰 본다).
      onSettled(item.id)
    } catch (e) {
      attempt.release()
      // 실패 토스트는 훅(handleApiError)이 띄운다 — 대화상자는 열어 두되, 이미 처리됐거나(409) 없는(404) 제안이면 닫는다(목록은 훅이 다시 받는다). 단 「완료로 담기」를 못 닫은 409(TODO_CONFIRM_NOT_ALLOWED)는 제안이 그대로라 열어 둔다.
      if (isStaleMailTodoAcceptError(e)) onSettled(item.id)
    }
  }

  return (
    <>
      <DialogHeader>
        <DialogTitle>할 일로 담기</DialogTitle>
        <DialogDescription>
          {item.subject || '(제목 없음)'}
          {sender && <> · {sender}</>}
        </DialogDescription>
      </DialogHeader>
      <div className="space-y-3">
        <div className="space-y-1.5">
          <Label htmlFor="mail-todo-accept-title" className="text-xs font-medium text-muted-foreground">제목</Label>
          <Input
            id="mail-todo-accept-title"
            data-testid="mail-todo-accept-title"
            value={title}
            {...lockedFieldProps(locked)}
            maxLength={ISSUE_TITLE_MAX_LENGTH}
            onChange={(e) => setTitle(e.target.value)}
            onCompositionEnd={enterKey.onCompositionEnd}
            onKeyDown={(e) => enterKey.handleEnter(e, () => void onSubmit())}
          />
        </div>
        <div className="space-y-1.5">
          <Label htmlFor="mail-todo-accept-project" className="text-xs font-medium text-muted-foreground">프로젝트</Label>
          <Select locked={locked} value={projectKey} onValueChange={setPickedKey} disabled={projects.length === 0}>
            <SelectTrigger id="mail-todo-accept-project" data-testid="mail-todo-accept-project">
              <SelectValue placeholder="프로젝트 선택" />
            </SelectTrigger>
            <SelectContent>
              {/* 묶음이 둘 이상일 때만 제목을 단다 — 하나뿐이면 제목 없이 목록만 보인다(WP-2972). */}
              {groups.map((g) => {
                const items = g.projects.map((p) => (
                  <SelectItem key={p.key} value={p.key}>{p.name} ({p.key})</SelectItem>
                ))
                if (groups.length === 1) return items
                return (
                  <SelectGroup key={g.kind}>
                    <SelectLabel className={ASSIGNEE_SECTION_HEADING_CLASS}>{g.label}</SelectLabel>
                    {items}
                  </SelectGroup>
                )
              })}
            </SelectContent>
          </Select>
          {projectsQuery.isError && (
            <div className="flex items-center gap-2 text-xs text-muted-foreground" data-testid="mail-todo-accept-projects-error">
              <span>프로젝트를 불러오지 못했습니다</span>
              <Button variant="outline" size="sm" onClick={() => projectsQuery.refetch()}>다시 시도</Button>
            </div>
          )}
          {noProjects && <p className="text-xs text-muted-foreground" data-testid="mail-todo-accept-no-project">담을 프로젝트가 없습니다</p>}
        </div>
        <div className="space-y-1.5">
          <Label htmlFor="mail-todo-accept-due" className="text-xs font-medium text-muted-foreground">마감</Label>
          <Input
            id="mail-todo-accept-due"
            type="date"
            data-testid="mail-todo-accept-due"
            value={due}
            {...lockedFieldProps(locked)}
            onChange={(e) => setDue(e.target.value)}
          />
        </div>
        <div className="space-y-1.5">
          <span className="text-xs font-medium text-muted-foreground">담당</span>
          <p className="text-sm" data-testid="mail-todo-accept-assignee">나 ({user?.name ?? ''})</p>
        </div>
        <div className="space-y-1">
          {/* 체크박스와 글자를 label 로 감싸 둘 다 누를 수 있게 — 보이는 버튼에 직접 이름을 단다(래핑 label 은 숨은 input 에만 붙는다) */}
          <label className={cn('flex cursor-pointer items-center gap-2 text-sm select-none', locked && LOCKED_LABEL_CLASS)}>
            <Checkbox
              aria-label="완료로 담기"
              aria-describedby="mail-todo-accept-done-help"
              data-testid="mail-todo-accept-done"
              checked={done}
              {...lockedCheckboxProps(locked, setDone)}
            />
            완료로 담기
          </label>
          <p id="mail-todo-accept-done-help" className="pl-6 text-xs text-muted-foreground">
            이미 끝낸 일 — 완료 상태 이슈로 만들고 「완료」 탭에 둡니다
          </p>
        </div>
        <div className="space-y-1 rounded-md border border-border bg-muted/40 p-2 text-xs text-muted-foreground" data-testid="mail-todo-accept-evidence">
          <p className="font-medium text-foreground">본문에 들어갈 근거</p>
          {item.evidence && <p className="break-words">「{item.evidence}」</p>}
          <p>원본 메일 링크 포함</p>
        </div>
      </div>
      <DialogFooter>
        <Button variant="outline" onClick={onCancel}>취소</Button>
        <Button
          data-testid="mail-todo-accept-submit"
          disabled={!title.trim() || !projectKey}
          {...busyPrimaryProps(locked)}
          onClick={() => void onSubmit()}
        >
          {locked ? '담는 중…' : done ? '완료로 담기' : '담기'}
        </Button>
      </DialogFooter>
    </>
  )
}
