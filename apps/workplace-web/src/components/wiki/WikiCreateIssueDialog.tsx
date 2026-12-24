// 위키 노트→이슈 생성 다이얼로그. 공용 IssueDraftFields(editable) + POST /api/v1/actions/confirm.
import { type ReactNode, useMemo, useState } from 'react'
import { toast } from 'sonner'

import { confirmAction } from '@/api/actions'
import { IssueDraftFields, type IssueDraftValue } from '@/components/issue/IssueDraftFields'
import { NoProjectNotice } from '@/components/issue/NoProjectNotice'
import { LoadErrorState } from '@/components/LoadErrorState'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { useAllProjects } from '@/hooks/queries/useProjects'
import { LIST_PAUSED_LABEL } from '@/hooks/useNextPageRequest'
import { useSaveSession } from '@/hooks/useSaveSession'
import { busyPrimaryProps } from '@/lib/busyControl'
import { clampUtf16 } from '@/lib/clampUtf16'
import { ISSUE_TITLE_MAX_LENGTH } from '@/lib/validations/issue'

export interface CreatedIssue {
  id: number
  projectKey: string
  number: number
  title: string
}

// 내부 폼 — open=true 일 때만 마운트되므로 제목·본문의 useState 초기값이 매번 fresh 하게 적용된다.
// 프로젝트 목록은 창을 연 뒤에 올 수 있어, 프로젝트만은 비어 있을 때 렌더 중에 기본값을 채운다(effect 없이, WP-3438).
function WikiCreateIssueForm({
  initialTitle,
  initialBody,
  defaultProjectKey,
  candidateProjects,
  projectNotice,
  onCreated,
  onClose,
}: {
  initialTitle: string
  initialBody: string
  defaultProjectKey: string
  candidateProjects: { key: string; name: string }[]
  /** 프로젝트를 고를 수 없는 이유 — 단추가 꺼진 까닭을 칸 아래에 보인다(WP-3438). */
  projectNotice: ReactNode
  onCreated: (issue: CreatedIssue) => void
  onClose: () => void
}) {
  const [draft, setDraft] = useState<IssueDraftValue>({
    // 고른 글의 첫 줄이 서버 상한보다 길 수 있다(WP-3438).
    title: clampUtf16(initialTitle, ISSUE_TITLE_MAX_LENGTH),
    body: initialBody,
    priority: 'MID',
    projectKey: defaultProjectKey,
    assigneeIds: [],
  })
  // 목록이 늦게 온 경우(WP-3438) — 빈 값일 때만 채워, 고른 프로젝트와 그사이 고친 제목·본문은 건드리지 않는다.
  if (!draft.projectKey && defaultProjectKey) setDraft((s) => ({ ...s, projectKey: defaultProjectKey }))
  // 저장 회차(WP-3427) — 저장을 한 번만 시작하고, 저장 중 취소하고 다시 연 창을 앞 저장이 닫지 않게 한다.
  const { saving, begin } = useSaveSession()

  const onChange = (patch: Partial<IssueDraftValue>) => {
    setDraft((s) => ({ ...s, ...patch }))
  }

  // 보낼 수 있나 — 단추의 disabled 와 Enter 제출이 함께 쓴다(WP-3438).
  const canSubmit = !!draft.projectKey && !!draft.title.trim()

  const onConfirm = async () => {
    if (!canSubmit) return
    const attempt = begin()
    if (!attempt) return
    try {
      const issue = await confirmAction<CreatedIssue>({
        actionType: 'issue.create',
        params: {
          projectKey: draft.projectKey,
          title: draft.title.trim(),
          body: draft.body,
          priority: draft.priority,
        },
      })
      onCreated(issue)
      if (attempt.isCurrent()) onClose()
    } catch {
      attempt.release()
      toast.error('이슈 생성에 실패했습니다.')
    }
  }

  return (
    <>
      <IssueDraftFields
        editable
        value={draft}
        onChange={onChange}
        candidateProjects={candidateProjects}
        members={[]}
        showAssignee={false}
        onTitleEnter={() => void onConfirm()}
        locked={saving}
      />
      {projectNotice}
      <DialogFooter>
        <Button variant="outline" onClick={onClose}>
          취소
        </Button>
        <Button data-testid="wiki-create-issue-confirm" onClick={() => void onConfirm()} disabled={!canSubmit} {...busyPrimaryProps(saving)}>
          이슈 생성
        </Button>
      </DialogFooter>
    </>
  )
}

/** 노트 선택 블록 → 이슈 생성 확인 다이얼로그.
 *  확인 시 POST /api/v1/actions/confirm(issue.create) → 생성된 이슈를 onCreated 로 넘긴다. */
export function WikiCreateIssueDialog({
  open,
  initialTitle,
  initialBody,
  onCreated,
  onClose,
}: {
  open: boolean
  initialTitle: string
  initialBody: string
  onCreated: (issue: CreatedIssue) => void
  onClose: () => void
}) {
  const projectsQuery = useAllProjects()
  const projectsPage = projectsQuery.data
  // projectsPage?.content ?? [] 를 useMemo 로 안정화해 아래 useMemo 의 deps 에 안전하게 쓴다.
  const projects = useMemo(() => projectsPage?.content ?? [], [projectsPage])

  // candidateProjects: IssueDraftFields 가 요구하는 형태로 변환.
  const candidateProjects = useMemo(
    () => projects.map((p) => ({ key: p.key, name: p.name })),
    [projects],
  )

  // 기본 프로젝트 = 서버 자동 생성 개인(PERSONAL+isDefault), 없으면 첫 항목.
  const defaultProjectKey = useMemo(() => {
    const personal = projects.find((p) => p.type === 'PERSONAL' && p.isDefault)
    return personal?.key ?? projects[0]?.key ?? ''
  }, [projects])

  // 단추가 꺼진 까닭(WP-3438) — 목록을 받지 못했거나(연결이 끊겨 멈춘 것 포함) 프로젝트가 없다. 받아 둔 프로젝트가 있으면 다시 받기가 실패해도 만들 수 있어 알리지 않는다.
  const projectsPaused = projectsQuery.isPending && projectsQuery.isPaused
  const projectNotice = projectsQuery.isLoadingError || projectsPaused ? (
    <LoadErrorState
      variant="inline"
      title={projectsPaused ? LIST_PAUSED_LABEL : '프로젝트를 불러오지 못했습니다'}
      error={projectsQuery.error}
      queries={[projectsQuery]}
      paused={projectsPaused}
      // 기본 순서는 안내 뒤 첫 단추인 「취소」라, 이어 누른 Enter 가 창을 닫는다 — 쓰던 제목 칸으로 돌린다.
      focusAfterRetry={() => document.getElementById('issue-draft-title')}
      testId="wiki-create-issue-projects-error"
    />
  ) : projectsPage && projects.length === 0 ? (
    <NoProjectNotice />
  ) : null

  return (
    <Dialog open={open} onOpenChange={(o) => !o && onClose()}>
      <DialogContent data-testid="wiki-create-issue-dialog">
        <DialogHeader>
          <DialogTitle>이슈로 만들기</DialogTitle>
        </DialogHeader>
        {/* open 시에만 마운트 → 제목·본문 초기값이 매번 선택 텍스트로 fresh 하게 적용됨. 늦게 온 기본 프로젝트는 폼이 채운다. */}
        {open && (
          <WikiCreateIssueForm
            initialTitle={initialTitle}
            initialBody={initialBody}
            defaultProjectKey={defaultProjectKey}
            candidateProjects={candidateProjects}
            projectNotice={projectNotice}
            onCreated={onCreated}
            onClose={onClose}
          />
        )}
      </DialogContent>
    </Dialog>
  )
}
