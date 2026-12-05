// 메일 할 일 제안 담기 대화상자(WP-2392) — 제목·프로젝트·마감을 확인하고 이슈로 담는다.
// 바뀐 필드만 요청에 싣는다(서버가 제안 값을 쓴다). 다른 제안으로 다시 열리면 item.id 로 key 를 바꿔 입력을 새로 채운다.
import { useState } from 'react'
import { toast } from 'sonner'

import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/overlay/select'
import { Button } from '@/components/ui/button'
import {
  Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle,
} from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { useAuth } from '@/hooks/useAuth'
import type { MailTodoAcceptRequest, MailTodoSuggestion } from '@/types/mailTodo'

import { isStaleMailTodoError, useAcceptMailTodo } from '../../hooks/queries/useMailTodos'
import { useAllProjects } from '../../hooks/queries/useProjects'

/** 입력값 → 요청 본문. 바뀌지 않은 필드는 싣지 않는다(제목·마감은 제안 값과 비교). */
function buildAcceptBody(item: MailTodoSuggestion, projectKey: string, title: string, due: string): MailTodoAcceptRequest {
  const body: MailTodoAcceptRequest = { projectKey }
  const trimmed = title.trim()
  if (trimmed !== item.title) body.title = trimmed
  if (due && due !== item.dueDate) body.dueDate = due
  if (!due && item.dueDate) body.clearDueDate = true
  return body
}

export function MailTodoAcceptDialog({
  item, defaultProjectKey, open, onOpenChange,
}: {
  item: MailTodoSuggestion | null
  defaultProjectKey: string | null
  open: boolean
  onOpenChange: (v: boolean) => void
}) {
  return (
    <Dialog open={open && !!item} onOpenChange={onOpenChange}>
      <DialogContent data-testid="mail-todo-accept-dialog">
        {item && <AcceptForm key={item.id} item={item} defaultProjectKey={defaultProjectKey} onOpenChange={onOpenChange} />}
      </DialogContent>
    </Dialog>
  )
}

/** 대화상자 안 폼 — 제안마다 새로 마운트되어 초기값이 그 제안 값이 된다. */
function AcceptForm({
  item, defaultProjectKey, onOpenChange,
}: {
  item: MailTodoSuggestion
  defaultProjectKey: string | null
  onOpenChange: (v: boolean) => void
}) {
  const { user } = useAuth()
  const projectsQuery = useAllProjects()
  const accept = useAcceptMailTodo()
  const projects = projectsQuery.data?.content ?? []
  const [title, setTitle] = useState(item.title)
  const [due, setDue] = useState(item.dueDate ?? '')
  const [pickedKey, setPickedKey] = useState<string | null>(null)
  // 프로젝트 — 고른 값이 목록에 있으면 그것, 아니면 기본 프로젝트(목록에 있을 때), 아니면 첫 프로젝트(상태 대신 파생).
  const projectKey =
    projects.find((p) => p.key === pickedKey)?.key ??
    projects.find((p) => p.key === defaultProjectKey)?.key ??
    projects[0]?.key ??
    ''
  const sender = item.fromName || item.fromAddress || ''
  const noProjects = projectsQuery.isSuccess && projects.length === 0

  const onSubmit = async () => {
    try {
      const { issueKey } = await accept.mutateAsync({ id: item.id, body: buildAcceptBody(item, projectKey, title, due) })
      toast.success(`${issueKey} 에 담았어요`)
      onOpenChange(false)
    } catch (e) {
      // 실패 토스트는 훅(handleApiError)이 띄운다 — 대화상자는 열어 두되, 이미 처리됐거나(409) 없는(404) 제안이면 닫는다(목록은 훅이 다시 받는다).
      if (isStaleMailTodoError(e)) onOpenChange(false)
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
            maxLength={200}
            onChange={(e) => setTitle(e.target.value)}
          />
        </div>
        <div className="space-y-1.5">
          <Label htmlFor="mail-todo-accept-project" className="text-xs font-medium text-muted-foreground">프로젝트</Label>
          <Select value={projectKey} onValueChange={setPickedKey} disabled={projects.length === 0}>
            <SelectTrigger id="mail-todo-accept-project" data-testid="mail-todo-accept-project">
              <SelectValue placeholder="프로젝트 선택" />
            </SelectTrigger>
            <SelectContent>
              {projects.map((p) => (
                <SelectItem key={p.key} value={p.key}>{p.name} ({p.key})</SelectItem>
              ))}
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
            onChange={(e) => setDue(e.target.value)}
          />
        </div>
        <div className="space-y-1.5">
          <span className="text-xs font-medium text-muted-foreground">담당</span>
          <p className="text-sm" data-testid="mail-todo-accept-assignee">나 ({user?.name ?? ''})</p>
        </div>
        <div className="space-y-1 rounded-md border border-border bg-muted/40 p-2 text-xs text-muted-foreground" data-testid="mail-todo-accept-evidence">
          <p className="font-medium text-foreground">본문에 들어갈 근거</p>
          {item.evidence && <p className="break-words">「{item.evidence}」</p>}
          <p>원본 메일 링크 포함</p>
        </div>
      </div>
      <DialogFooter>
        <Button variant="outline" onClick={() => onOpenChange(false)}>취소</Button>
        <Button
          data-testid="mail-todo-accept-submit"
          disabled={!title.trim() || !projectKey || accept.isPending}
          onClick={onSubmit}
        >
          {accept.isPending ? '담는 중…' : '담기'}
        </Button>
      </DialogFooter>
    </>
  )
}
