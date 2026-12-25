import { useIsMutating, useMutation, useQueryClient } from '@tanstack/react-query'
import { History, Plus, Workflow } from 'lucide-react'
import { type ReactNode, type RefCallback, useCallback, useEffect, useId, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import { useOutletContext, useSearchParams } from 'react-router-dom'
import { toast } from 'sonner'

import { useAssistant } from '@/components/ai/AIAssistantContext'
import { EmptyState } from '@/components/layout/EmptyState'
import { Page } from '@/components/layout/Page'
import { Button } from '@/components/ui/button'
import { DeleteConfirmDialog } from '@/components/ui/delete-confirm-dialog'
import {
  Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle,
} from '@/components/ui/dialog'
import { DisabledReasonTooltip } from '@/components/ui/disabled-reason-tooltip'
import { Input } from '@/components/ui/input'
import { Skeleton } from '@/components/ui/skeleton'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from '@/components/ui/tooltip'
import { useWorkflowRunCounts } from '@/hooks/queries/useWorkflowRuns'
import { useAuth } from '@/hooks/useAuth'
import { currentRestoreTarget, DISABLED_REASON_WRAPPER_ATTR, noOtherDialogCovers } from '@/hooks/useDialogFocusRestore'
import { useDocumentTitle } from '@/hooks/useDocumentTitle'
import { useMountAfterPaint } from '@/hooks/useMountAfterPaint'
import { HEADER_NARROW_WIDTH, useNarrowWidth } from '@/hooks/useNarrowWidth'
import { useRestoreFocusAfterAction } from '@/hooks/useRestoreFocusAfterAction'
import { focusLostOrDetached } from '@/hooks/useRestoreFocusOnExit'
import { useUnsavedChangesWarning } from '@/hooks/useUnsavedChangesWarning'
import { apiErrorResponse, apiErrorStatus, extractApiError, extractApiErrorCode, isConflictError } from '@/lib/api-error'
import { cn, withEul } from '@/lib/utils'
import { normalizeSingleLine } from '@/lib/visibleText'
import { withTimeout } from '@/lib/withTimeout'
import { ACTIVE_RUN_STATUSES } from '@/lib/workflow'
import type { WorkflowDraftSession } from '@/lib/workflowDraftSessions'
import {
  getWorkflowDraftGeneration, getWorkflowDraftSessions, subscribeWorkflowDraftSessions,
  updateWorkflowDraftSession, workflowDraftStorageKey,
} from '@/lib/workflowDraftSessions'
import { WORKFLOW_RUN_REFETCH_MS } from '@/lib/workflowRuns'
import {
  useWorkflow, useWorkflowAssignments, useWorkflowVersion, useWorkflowVersions, workflowApi, type WorkflowAssignments, type WorkflowDetail, workflowKeys, type WorkflowProblem, type WorkflowVersionSummary,
} from '@/lib/workflows'

import { useRequiredName } from '../hooks/useRequiredName'
import { useProjectTabs } from '../tabs/ProjectTabsContext'
import type { ProjectWorkflowContext } from '../tabs/ProjectTabsLayout'
import type { DrawerState, GraphProblems } from './drawerModel'
import { addAskPath, parseEditorGraph, type parseWorkflowGraph } from './graphYaml'
import { MigrateRunsDialog } from './MigrateRunsDialog'
import { publishBlockReasonText } from './publishBlockReason'
import { PublishDialog } from './PublishDialog'
import { RenameWorkflowDialog } from './RenameWorkflowDialog'
import { StagedGraphMount } from './StagedGraphMount'
import { WORKFLOW_NAME_MAX } from './useWorkflowRename'
import { WorkflowCanvas } from './WorkflowCanvas'
import { WorkflowDeleteBlockedDialog } from './WorkflowDeleteBlockedDialog'
import { WorkflowEnableSwitch } from './WorkflowEnableSwitch'
import { WorkflowGraphEditor } from './WorkflowGraphEditor'
import { WorkflowMenu } from './WorkflowMenu'
import { WorkflowProblemsBadge } from './WorkflowProblemsBadge'
import { WorkflowProblemsPanel } from './WorkflowProblemsPanel'
import { WorkflowRuns } from './WorkflowRuns'
import { WorkflowSelect } from './WorkflowSelect'
import { WorkflowVersions } from './WorkflowVersions'
import { workflowTabSearch, workflowViewFromParam } from './workflowView'
import { countWorkflowYamlChanges } from './workflowYamlDiff'
import { WorkflowYamlEditor, type WorkflowYamlEditorHandle } from './WorkflowYamlEditor'

const VALIDATION_DELAY = 350
/**
 * 그래프 보기가 아닐 때 파싱을 건너뛰었다는 표지(WP-2621) — 이 값은 그래프 보기에서 쓰이지 않는다.
 * YAML 보기에서 키를 칠 때마다 문서 전체를 다시 파싱하던 것(1000줄에서 키당 수십 ms)을 막는다.
 */
const NOT_PARSED: ReturnType<typeof parseWorkflowGraph> = { error: '그래프 보기가 아니어서 YAML 을 읽지 않았습니다 (WP-2621)' }
/** 탭 패널 공통 모양 — 남는 높이를 채우고 안에서 스크롤한다. 쌓는 간격(space-y-3)은 패널마다 따로 붙인다(그래프는 캔버스 하나라 불필요). */
const PANE = 'min-h-0 flex-1 overflow-y-auto p-4'
const NO_PROBLEMS: WorkflowProblem[] = []
/** 삭제를 눌렀을 때 진행 중 실행 수를 다시 읽기를 기다리는 한도 — 넘으면(오프라인·느린 응답) 확인 창의 잠금을 풀고 판정은 서버에 맡긴다(WP-3326) */
const DELETE_RECOUNT_WAIT_MS = 3_000

/** 게시 버전들의 진행 중 실행 수 합 — 목록을 못 읽었으면 null(모름) */
function sumActiveRuns(versions: WorkflowVersionSummary[] | undefined): number | null {
  return versions?.reduce((total, version) => total + version.activeRuns, 0) ?? null
}
// 게시 안 한 변경이 0 이라 게시를 끈 이유 — 단추 옆에 보이는 글자(WP-2043).
const NO_CHANGES_REASON = '바꾼 내용이 없어 게시할 것이 없습니다.'

/** 워크플로우 탭 머리 한 줄 — 상세를 불러오는 중·실패한 동안의 선택기 머리와 전체 머리가 같은 모양을 쓰게 한다. 좁으면 줄바꿈. */
function WorkflowHeader({ children }: { children: ReactNode }) {
  return <div data-workflow-chrome="" className="flex flex-wrap items-center gap-2 border-b px-4 py-2">{children}</div>
}

/** 선택 상자와 같은 머리 줄에 있는 「＋」(워크플로우 만들기) — 관리 권한이 없으면 없다. */
function headerCreateButton(picker: HTMLElement | null): HTMLElement | null {
  return picker?.closest('[data-workflow-chrome]')?.querySelector<HTMLElement>('[data-workflow-create]') ?? null
}

/** 초안 충돌이 아닌 409 코드 — 켜기·게시의 시작 조건 겹침, 본 활성 버전과 다른 게시(WP-3071). 서버 안내를 그대로 보인다. */
const NON_DRAFT_CONFLICT_CODES = new Set(['WORKFLOW_START_CONDITION_OVERLAP', 'WORKFLOW_PUBLISH_CONFLICT'])

/** 초안 충돌 409 인지 — 같은 409 라도 위 코드들은 초안 충돌 배너로 보내지 않는다. */
function isDraftConflictError(error: unknown): boolean {
  return isConflictError(error) && !NON_DRAFT_CONFLICT_CODES.has(extractApiErrorCode(error) ?? '')
}

/** 게시가 본 활성 버전과 달라 거절됐는지(409, errors.code) — 초안 충돌(같은 409)과 구분한다(WP-3071). */
function isPublishConflictError(error: unknown): boolean {
  return extractApiErrorCode(error) === 'WORKFLOW_PUBLISH_CONFLICT'
}

/** 신원이 바뀐 뒤 도착한 초안 응답은 새 사용자·테넌트 화면에 이어 쓰지 않는다. */
function assertWorkflowDraftGeneration(generation: number): void {
  if (generation !== getWorkflowDraftGeneration()) throw new Error('워크플로우 세션이 변경되었습니다.')
}

/** 목록은 레이아웃에서 받아 탭을 선택해도 같은 프로젝트 조회를 되풀이하지 않는다. */
export default function WorkflowTab() {
  const { project } = useProjectTabs()
  const { canManage, workflows } = useOutletContext<ProjectWorkflowContext>()
  useDocumentTitle(['워크플로우', project.name])

  return <WorkflowWorkspace key={project.id} projectId={project.id} canManage={canManage} workflows={workflows} />
}

/** 프로젝트가 바뀌면 선택을 초기화하고, 워크플로우를 만들면 받은 상세를 바로 연다. */
function WorkflowWorkspace({ projectId, canManage, workflows }: ProjectWorkflowContext & { projectId: number }) {
  const { user, activeTenant, isLoggingOut } = useAuth()
  const draftStorageKey = workflowDraftStorageKey(user?.id, activeTenant?.tenantId, projectId)
  // 고른 정의는 주소 `?workflow=` 에 둔다(이슈 카드 「자세히 ›」가 그 실행의 정의를 바로 열게). 없거나 모르는 값이면 첫 정의.
  const [workspaceParams, setWorkspaceParams] = useSearchParams()
  const selectedId = Number(workspaceParams.get('workflow')) || undefined
  /** 정의를 바꾼다 — 이전 정의의 실행(run)과 하위 보기(view)는 지운다 — 만들기·바꾸기 모두 편집기로 연다. */
  // 고르면 머리(선택 상자 포함)가 새 정의로 다시 그려지므로, 키보드 사용자의 초점이 사라지지 않게 새 선택 상자에 초점을 되돌린다.
  // 'create' 는 「＋」에 있던 초점 — 새로 그려진 머리의 「＋」로 넘긴다.
  const headerRefocus = useRef<'picker' | 'create' | null>(null)
  const selectWorkflow = useCallback((workflowId: number) => {
    // 고르기·지우기(WP-2593)·만들기(WP-3568) 모두 새 선택 상자로 초점을 되돌린다
    headerRefocus.current = 'picker'
    setWorkspaceParams((prev) => {
      const params = new URLSearchParams(prev)
      params.set('workflow', String(workflowId))
      params.delete('run')
      params.delete('view')
      return params
    }, { replace: true })
  }, [setWorkspaceParams])
  // WP-2593 — 마지막 워크플로우를 지우면 확인 창·서랍·머리 줄이 함께 내려가 초점이 body 로 떨어진다.
  // 그때 새로 그려지는 빈 상태의 「워크플로우 만들기」 단추가 콜백 ref 로 이 플래그를 보고 초점을 받는다(headerRefocus 와 같은 방식).
  const refocusCreate = useRef(false)
  const createButtonRef = useCallback((element: HTMLButtonElement | null) => {
    if (element && refocusCreate.current) { refocusCreate.current = false; element.focus() }
  }, [])
  const [creating, setCreating] = useState(false)
  const subscribe = useCallback((listener: () => void) => subscribeWorkflowDraftSessions(draftStorageKey, listener), [draftStorageKey])
  const getSnapshot = useCallback(() => getWorkflowDraftSessions(draftStorageKey), [draftStorageKey])
  const drafts = useSyncExternalStore(subscribe, getSnapshot, () => getWorkflowDraftSessions(null))
  const queryClient = useQueryClient()
  const summaries = workflows.data ?? []
  useUnsavedChangesWarning([...drafts.values()].some(({ edit }) => edit !== null))

  const selected = summaries.find((item) => item.id === selectedId) ?? summaries[0]
  const id = selected?.id
  const detail = useWorkflow(id)
  const pickerElement = useRef<HTMLSelectElement | null>(null)
  /** 초점 복귀 요청을 한 번 쓰고 거둔다 — 사용자가 그사이 다른 곳으로 초점을 옮겼으면 빼앗지 않는다. */
  const takeRefocusRequest = useCallback(() => {
    const target = headerRefocus.current
    headerRefocus.current = null
    if (!target || !focusLostOrDetached()) return
    const picker = pickerElement.current
    const next = target === 'create' ? headerCreateButton(picker) ?? picker : picker
    next?.focus()
  }, [])
  // 새로 그려진 선택 상자가 초점을 이어받는다 — 상세를 불러오는 동안의 임시 머리도 받아, 그사이 Tab 이 화면 처음부터 시작하지 않게 한다(WP-3568).
  // 임시 머리가 실제 머리로 갈릴 때는 정리 함수가 요청을 다시 세워 넘기고, 상세가 실패하면 임시 머리가 그대로 남아 초점을 지킨다(WP-2593).
  const pickerRef = useCallback((element: HTMLSelectElement | null) => {
    if (!element) return
    pickerElement.current = element
    takeRefocusRequest()
    return () => {
      // 초점을 가진 채 사라지면(폭을 잰 뒤 머리 배치 교체·상세 도착 등) 같은 커밋에 그려지는 새 머리의 같은 자리가 이어받는다(WP-3568).
      // 정리 함수는 DOM 에서 지워지기 전에 불려 activeElement 가 아직 그 요소다. 옆의 「＋」는 툴팁이 ref 를 그릴 때마다 다시 붙여 여기서 함께 본다.
      const focused = document.activeElement
      if (focused === element) headerRefocus.current = 'picker'
      else if (focused && focused === headerCreateButton(element)) headerRefocus.current = 'create'
      pickerElement.current = null
    }
  }, [takeRefocusRequest])
  // 임시 머리에서 또 고르면 선택 상자가 그대로 남아 위 ref 가 다시 불리지 않는다 — 고른 정의가 바뀔 때마다 여기서 요청을 쓴다.
  // 고를 워크플로우가 없어진 때(id 없음)도 거둔다 — 남은 요청이 훗날의 선택 상자로 초점을 끌지 않게.
  useEffect(takeRefocusRequest, [id, takeRefocusRequest])
  // 만들기 성공으로 닫히는 창인지 — 창이 떠 있는 동안 선택 상자에 준 초점은 창이 되가져가므로, 다 닫힌 뒤 다시 옮긴다(WP-3568).
  const closingAfterCreate = useRef(false)
  const focusPickerAfterCreate = (event: Event) => {
    // Esc·취소로 닫은 때는 가로채지 않는다 — 창이 연 단추로 돌려준다
    if (!closingAfterCreate.current) return
    closingAfterCreate.current = false
    event.preventDefault()
    headerRefocus.current = 'picker'
    takeRefocusRequest()
  }

  // 고른 워크플로우만 화면에 마운트하되 입력과 충돌 상태는 각 정의 id 로 보관한다.
  function updateDraft(workflowId: number, draft: WorkflowDraftSession | null, generation?: number) {
    if (isLoggingOut) return
    updateWorkflowDraftSession(draftStorageKey, workflowId, draft, generation)
  }

  // 워크플로우를 지운 뒤 정리(WP-2180) — 초안 세션을 버리고, 목록에서 빼고, 남은 다른 정의를 고른다(없으면 ?workflow 를 지워 빈 화면).
  // 목록을 먼저 고쳐 선택이 다른 정의로 옮겨간 다음에 지운 정의의 상세 캐시를 버린다 — 지운 id 를 다시 조회하지 않게.
  async function handleDeleted(deletedId: number) {
    updateDraft(deletedId, null)
    await queryClient.cancelQueries({ queryKey: workflowKeys.list(projectId) })
    const remaining = summaries.filter((item) => item.id !== deletedId)
    queryClient.setQueryData<typeof summaries>(workflowKeys.list(projectId), remaining)
    const next = remaining[0]
    if (next) {
      // WP-2593 — 남은 워크플로우를 고르면 머리가 다시 그려지므로 새 선택 상자로 초점을 옮긴다
      selectWorkflow(next.id)
    } else {
      // WP-2593 — 남은 것이 없으면 빈 상태의 만들기 단추가 그려질 때 초점을 받게 한다
      refocusCreate.current = true
      setWorkspaceParams((prev) => {
        const params = new URLSearchParams(prev)
        params.delete('workflow')
        params.delete('run')
        params.delete('view')
        return params
      }, { replace: true })
    }
    queryClient.removeQueries({ queryKey: workflowKeys.detail(deletedId) })
    void queryClient.invalidateQueries({ queryKey: workflowKeys.list(projectId) })
  }

  const create = useMutation({
    mutationFn: async (name: string) => {
      if (isLoggingOut) throw new Error('로그아웃 중에는 워크플로우를 변경할 수 없습니다.')
      const generation = getWorkflowDraftGeneration()
      const item = await workflowApi.create(projectId, name, `schema: genia/workflow@1\nroles: {}\nnodes: {}\nstart: []\n`)
      assertWorkflowDraftGeneration(generation)
      return { item, generation }
    },
    onSuccess: async ({ item, generation }) => {
      if (generation !== getWorkflowDraftGeneration() || isLoggingOut) return
      await queryClient.cancelQueries({ queryKey: workflowKeys.list(projectId) })
      if (generation !== getWorkflowDraftGeneration() || isLoggingOut) return
      queryClient.setQueryData(workflowKeys.detail(item.id), item)
      queryClient.setQueryData<typeof summaries>(workflowKeys.list(projectId), (previous) => [
        ...(previous ?? []).filter((summary) => summary.id !== item.id),
        { id: item.id, name: item.name, enabled: item.enabled, activeVersionNo: null, draftChanged: true, manualStart: false, assignedStart: false },
      ])
      // 창을 연 단추가 다시 그려지며 사라져 창이 초점을 돌려줄 곳이 없으므로 새 선택 상자가 받는다(WP-3568)
      selectWorkflow(item.id)
      closingAfterCreate.current = true
      setCreating(false)
      void queryClient.invalidateQueries({ queryKey: workflowKeys.list(projectId) })
      toast.success('워크플로우 초안을 만들었습니다.')
    },
  })

  // 만들기 대화상자 열기 — 머리의 「+」와 빈 상태의 라벨 단추가 함께 쓴다(WP-2589)
  const openCreate = () => { closingAfterCreate.current = false; create.reset(); setCreating(true) }

  // 워크플로우 고르기 + 만들기 — 상세가 있으면 SelectedWorkflow 머리 줄 안에, 상세를 불러오는 중·실패면 이 줄만 머리로 그린다(WorkflowPicker).
  // 워크플로우가 하나도 없으면 머리 줄 없이 본문 빈 상태를 그린다(WP-2589).
  // 목록이 비어 고를 것이 없으면(id 없음) 선택기를 그리지 않는다 — 그때는 본문 빈 상태가 만들기 단추를 맡는다(WP-2589).
  const renderPicker = (narrow = false): ReactNode => !workflows.data || id === undefined ? null : (
    <WorkflowPicker
      summaries={summaries}
      selectedId={id}
      selectedName={selected?.name}
      selectRef={pickerRef}
      canManage={canManage}
      isLoggingOut={isLoggingOut}
      narrow={narrow}
      onSelect={selectWorkflow}
      onCreate={openCreate}
    />
  )

  return (
    <Page.Body padded={false} data-testid="workflow-page-body">
      <div className="flex min-h-0 min-w-0 flex-1 flex-col">
        {!workflows.data && workflows.isPending && <p className="p-4 text-sm text-muted-foreground">워크플로우를 불러오는 중…</p>}
        {!workflows.data && workflows.isError && (
          <p role="alert" className="p-4 text-sm">
            워크플로우를 불러오지 못했습니다. <Button variant="link" size="sm" onClick={() => void workflows.refetch()}>다시 불러오기</Button>
          </p>
        )}
        {workflows.data && detail.data && (
          <SelectedWorkflow
            key={detail.data.id}
            renderPicker={renderPicker}
            detail={detail.data}
            draft={drafts.get(detail.data.id)}
            updateDraft={updateDraft}
            onDeleted={handleDeleted}
            reload={() => workflowApi.get(detail.data.id)}
            canManage={canManage}
            isLoggingOut={isLoggingOut}
          />
        )}
        {workflows.data && !detail.data && (summaries.length === 0 ? (
          // 워크플로우가 하나도 없으면 머리 줄 대신 본문 빈 상태를 보인다(WP-2589)
          <WorkflowEmptyState canManage={canManage} isLoggingOut={isLoggingOut} onCreate={openCreate} createButtonRef={createButtonRef} />
        ) : (
          <>
            <WorkflowHeader>{renderPicker()}</WorkflowHeader>
            {id !== undefined && detail.isPending && <p className="p-4 text-sm text-muted-foreground">워크플로우를 불러오는 중…</p>}
            {id !== undefined && detail.isError && (
              <p role="alert" className="p-4 text-sm">
                워크플로우를 불러오지 못했습니다. <Button variant="link" size="sm" onClick={() => void detail.refetch()}>다시 불러오기</Button>
              </p>
            )}
          </>
        ))}
      </div>
      {canManage && (
        <CreateWorkflowDialog
          open={creating && !isLoggingOut}
          onOpenChange={(open) => { if (!create.isPending && !isLoggingOut) setCreating(open) }}
          busy={create.isPending || isLoggingOut}
          error={create.isError ? extractApiError(create.error, '워크플로우를 만들지 못했습니다.') : null}
          onCreate={(name) => create.mutate(name)}
          onCloseAutoFocus={focusPickerAfterCreate}
          onEdit={() => { if (create.isError) create.reset() }}
        />
      )}
    </Page.Body>
  )
}

/**
 * 워크플로우 만들기 대화상자 껍데기. 제목·설명과 열림 상태만 맡고,
 * 이름 입력·빈 이름 검증·서버 오류 표시는 안쪽 CreateWorkflowForm 이 맡는다(닫으면 폼이 사라져 검증 안내도 초기화된다).
 */
function CreateWorkflowDialog({ open, onOpenChange, onCreate, onCloseAutoFocus, onEdit, busy, error }: {
  open: boolean
  onOpenChange: (open: boolean) => void
  onCreate: (name: string) => void
  /** 창이 다 닫혀 초점을 돌려줄 때 — preventDefault 하면 연 단추로 돌아가지 않는다 */
  onCloseAutoFocus: (event: Event) => void
  /** 이름 입력칸을 고치기 시작했을 때 — 부모가 들고 있는 서버 오류를 걷는다(안 걷으면 고치는 중에도 실패한 것처럼 남는다, WP-2723) */
  onEdit: () => void
  busy: boolean
  error: string | null
}) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent onCloseAutoFocus={onCloseAutoFocus}>
        <DialogHeader>
          <DialogTitle>워크플로우 만들기</DialogTitle>
          <DialogDescription>워크플로우의 이름을 입력합니다.</DialogDescription>
        </DialogHeader>
        <CreateWorkflowForm onCancel={() => onOpenChange(false)} onCreate={onCreate} onEdit={onEdit} busy={busy} error={error} />
      </DialogContent>
    </Dialog>
  )
}

/**
 * 이름 입력 폼. 공백·제로폭 문자뿐인 이름은 요청 없이 이유를 알린다(WP-2721) — 예전에는 조용히 끝나 단추 고장으로 보였다.
 * 대화상자 내용 안에 두어 닫으면 함께 사라지므로, 다시 열 때 검증 안내가 남지 않는다.
 */
function CreateWorkflowForm({ onCancel, onCreate, onEdit, busy, error }: {
  onCancel: () => void
  onCreate: (name: string) => void
  onEdit: () => void
  busy: boolean
  error: string | null
}) {
  // 빈 이름 검사·오류 문구·입력칸 포커스는 프로젝트 설정 추가 폼과 같은 공용 훅을 쓴다(WP-1561)
  const { error: nameError, inputRef, check, clear } = useRequiredName()
  const message = nameError ?? error
  const messageId = useId()
  return (
    // WP-2857: 브라우저 기본 검증(required 말풍선)이 먼저 뜨면 check() 의 앱 안내가 돌지 않는다 — noValidate 로 끄고 필수 표시는 aria-required 로 둔다
    <form noValidate className="space-y-4" onSubmit={(event) => {
      event.preventDefault()
      const name = normalizeSingleLine(String(new FormData(event.currentTarget).get('name') ?? ''))
      // 제로폭·한글 채움 문자는 trim 으로 안 걸러지므로 눈에 보이는 글자만 남긴 값을 검사한다
      if (!check(name)) return
      onCreate(name)
    }}>
      <label className="grid gap-1 text-sm font-medium">
        이름
        <Input
          name="name"
          maxLength={WORKFLOW_NAME_MAX}
          aria-required="true"
          disabled={busy}
          // 글자를 고치기 시작하면 검증 안내와 서버 오류를 함께 걷는다
          ref={inputRef}
          onChange={() => { clear(); onEdit() }}
          // 검증 안내뿐 아니라 서버 오류가 떠 있을 때도 입력칸을 잘못됨으로 표시한다(WP-2723)
          aria-invalid={message ? true : undefined}
          aria-describedby={message ? messageId : undefined}
        />
      </label>
      {/* 검증 안내가 서버 오류보다 먼저 보인다 */}
      {message && (
        <p id={messageId} role="alert" className="text-sm text-destructive">{message}</p>
      )}
      <DialogFooter>
        <Button type="button" variant="outline" disabled={busy} onClick={onCancel}>취소</Button>
        <Button type="submit" disabled={busy}>{busy ? '만드는 중…' : '만들기'}</Button>
      </DialogFooter>
    </form>
  )
}

interface DraftEdit {
  yaml: string
  expectedDraftUpdatedAt: string
  baseYaml: string
}

interface PublishConfirmation {
  yaml: string
  edit: DraftEdit | null
  expectedDraftUpdatedAt: string
  // 창을 열 때 본 활성 버전 번호(0 = 없음) — 그 사이 다른 게시가 있었으면 서버가 409 로 거절한다(WP-3071)
  expectedActiveVersionNo: number
}

type WorkflowAction =
  | { type: 'save' }
  | { type: 'reload' }
  | { type: 'publish'; confirmation: PublishConfirmation; enable?: boolean }
  | { type: 'restore'; versionNo: number; expectedDraftUpdatedAt: string }

/**
 * 워크플로우가 하나도 없을 때의 본문 빈 상태(WP-2589). 머리 줄에 글자 한 줄만 두면 화면이 비어 보이고 만들기 단추가 아이콘뿐이라
 * 공용 EmptyState 로 가운데에 안내와 라벨 있는 단추를 둔다. 만들 수 없는 사람에게는 단추 없이 안내만 보인다
 * (권한이 없으면 탭 레이아웃이 프로젝트로 돌려보내므로 잠깐만 그려질 수 있다).
 */
function WorkflowEmptyState({ canManage, isLoggingOut, onCreate, createButtonRef }: { canManage: boolean; isLoggingOut: boolean; onCreate: () => void; createButtonRef: (element: HTMLButtonElement | null) => void }) {
  return (
    <EmptyState
      icon={Workflow}
      title="아직 등록된 워크플로우가 없습니다"
      description={canManage ? '워크플로우를 만들면 이슈가 정한 단계를 따라 진행됩니다.' : '프로젝트 관리자가 워크플로우를 만들면 여기에 보입니다.'}
      action={canManage ? (
        // 좁은 폭 머리의 「+」(size-10)처럼 손가락으로 누르기 좋게 40px 높이로 둔다
        <Button ref={createButtonRef} className="h-10" disabled={isLoggingOut} onClick={onCreate}>
          <Plus aria-hidden /> 워크플로우 만들기
        </Button>
      ) : undefined}
      testId="workflow-empty"
      grouped
      className="flex-1 justify-center gap-3 px-4 py-16"
    />
  )
}

/** 워크플로우 고르기 + 만들기 단추에 필요한 값 */
interface WorkflowPickerProps {
  summaries: { id: number; name: string }[]
  selectedId: number
  selectedName: string | undefined
  selectRef: RefCallback<HTMLSelectElement>
  canManage: boolean
  isLoggingOut: boolean
  onSelect: (workflowId: number) => void
  onCreate: () => void
}

/**
 * 워크플로우 선택기 + 「+」(WP-2178). narrow(좁은 폭 세 줄 머리의 첫 줄)이면 선택기가 남는 폭을 모두 쓰고(flex-1 min-w-0, 최대 폭 없음)
 * 「+」는 터치 크기(size-10)가 된다. 머리에는 게시 버전·변경 수 같은 상태 글자를 보이지 않는다(v3) — 긴 이름은 말줄임하고 title 로 전체를 보인다.
 */
function WorkflowPicker({ summaries, selectedId, selectedName, selectRef, canManage, isLoggingOut, onSelect, onCreate, narrow = false }: WorkflowPickerProps & { narrow?: boolean }) {
  return (
    <>
      {/* WP-2978·WP-2987: 공용 WorkflowSelect(기본 모양을 끄고 앱 화살표로 그림) — Safari 에서도 높이·모양이 같다.
          폭은 감싸개가 정한다. 좁으면 남는 폭 전부. 넓으면 줄바꿈 판정에는 160px(basis)만 차지하고, 남는 폭이 있을 때만 내용 폭까지
          커진다(grow + max-w-max, 내용 폭의 상한 320px 은 select 의 max-w 가 정한다) — 이름이 길어도 머리가 그 때문에 접히지 않는다.
          넓은 폭의 최소는 「⋯」(32px+간격 8px)가 늘며 200 에서 160 으로 줄였다(WP-3326) — 게시 전 초안을 고치는 중(가장 긴 머리)에
          1160px 에서 머리가 두 줄로 접혀, 끌던 그래프가 40px 밀렸다. 좁은 첫 줄은 「+」·「⋯」를 뺀 남는 폭을 모두 쓰고,
          select 의 최소 폭(패딩 8+32px + 테두리 2px = 42px)보다 줄면 「+」와 겹치므로 그만큼은 남긴다.
          높이는 옆 「+」·보기 탭과 같게 — 좁으면 40px, 넓으면 터치 기기여도 32px(공용 기본의 터치 40px 를 덮는다). */}
      <WorkflowSelect
        ref={selectRef}
        aria-label="워크플로우 선택"
        title={selectedName}
        wrapperClassName={narrow ? 'min-w-[42px] flex-1' : 'min-w-[160px] max-w-max grow basis-40'}
        className={narrow ? 'h-10' : 'max-w-[320px] pointer-coarse:h-8'}
        value={selectedId}
        onChange={(event) => onSelect(Number(event.target.value))}
      >
        {summaries.map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}
      </WorkflowSelect>
      {canManage && (
        // 앱 전역 TooltipProvider 가 없어 여기서 직접 감싼다 — 없으면 화면이 오류 경계로 떨어진다(WP-2178 E2E 에서 확인).
        // IconHint 는 아이콘을 포커스 span/버튼으로 한 겹 더 감싸 진짜 버튼(+)에는 맞지 않아 쓰지 않는다.
        <TooltipProvider>
          <Tooltip>
            <TooltipTrigger asChild>
              <Button data-workflow-create="" variant="outline" size="icon-sm" className={narrow ? 'size-10' : undefined} aria-label="워크플로우 만들기" disabled={isLoggingOut} onClick={onCreate}>
                <Plus aria-hidden />
              </Button>
            </TooltipTrigger>
            <TooltipContent>워크플로우 만들기</TooltipContent>
          </Tooltip>
        </TooltipProvider>
      )}
    </>
  )
}

/** 입력을 시작할 때 본 초안 시각을 고정해, 백그라운드 조회가 다른 사람의 변경을 덮게 하지 않는다. */
function SelectedWorkflow({ renderPicker, detail, canManage, isLoggingOut, draft, updateDraft, onDeleted, reload }: {
  renderPicker: (narrow?: boolean) => ReactNode
  detail: WorkflowDetail
  canManage: boolean
  isLoggingOut: boolean
  draft: WorkflowDraftSession | undefined
  updateDraft: (workflowId: number, draft: WorkflowDraftSession | null, generation?: number) => void
  /** 삭제가 성공한 뒤 부모가 선택·캐시·초안을 정리한다 */
  onDeleted: (workflowId: number) => Promise<void>
  reload: () => Promise<WorkflowDetail>
}) {
  const { id, projectId, activeVersion } = detail
  // 보기는 주소 `?view=` 에 묶는다(이슈 카드 「자세히 ›」가 바로 열 수 있게). 기본·모르는 값은 그래프. 바꿀 때는 replace 로 쓰고, 실행을 떠나면 run 을 지운다.
  const [searchParams, setSearchParams] = useSearchParams()
  const view = workflowViewFromParam(searchParams.get('view'))
  const setView = useCallback((next: string) => {
    setSearchParams((prev) => {
      return workflowTabSearch(prev, { view: next })
    }, { replace: true })
  }, [setSearchParams])
  // WP-2565: YAML 편집기(CodeMirror) 생성은 첫 회 CPU 4배 기준 175ms 가 든다 — 탭 전환 렌더와 한 작업에 묶이지 않게 첫 페인트 뒤에 붙여 가장 긴 작업을 200ms 아래로 나눈다.
  // 관리자의 YAML 편집 보기일 때만 — 읽기 전용 보기는 PublishedWorkflow 가 자기 훅으로 늦게 붙인다.
  const yamlEditing = canManage && view === 'yaml'
  const yamlEditorReady = useMountAfterPaint(yamlEditing)
  const [publishConfirmation, setPublishConfirmation] = useState<PublishConfirmation | null>(null)
  // 그래프 편집기의 서랍(노드 설정·워크플로우 개요, WP-2091) — 탭 머리 검사 배지도 열므로 여기서 든다.
  // 그래프 보기를 떠나도 지우지 않는다 — 돌아오면 보던 서랍이 그대로 있다(정의를 바꾸면 이 컴포넌트가 key 로 새로 그려져 비워진다).
  const [drawer, setDrawer] = useState<DrawerState>(null)
  const [workError, setWorkError] = useState<string | null>(null)
  // 첫 게시 대화상자의 「게시하고 바로 사용」 — 열 때마다 기본 켜짐으로 시작한다.
  const [enableOnPublish, setEnableOnPublish] = useState(true)
  const [publishedHere, setPublishedHere] = useState<{ versionNo: number; yaml: string } | null>(null)
  const editor = useRef<WorkflowYamlEditorHandle | null>(null)
  // 검사 배지의 「YAML 오류 확인」으로 YAML 보기를 열면, 편집기가 그려지는 순간(콜백 ref) 초점을 옮긴다 — 보기 전환은 주소 갱신이라 바로 그려지지 않는다.
  // WP-2565: 편집기는 첫 페인트 뒤에 붙으므로(문제 패널은 바로 그려진다) 그사이 요청된 초점 이동(「YAML 오류 확인」·문제 줄 누름)도 여기 맡겨 두었다가 붙는 순간 한 번 한다.
  const onEditorMount = useRef<((handle: WorkflowYamlEditorHandle) => void) | null>(null)
  const editorRef = useCallback((handle: WorkflowYamlEditorHandle | null) => {
    editor.current = handle
    const action = onEditorMount.current
    if (!handle || !action) return
    onEditorMount.current = null
    action(handle)
  }, [])
  // 편집기가 있으면 바로, 아직 없으면(보기 전환 중·늦은 마운트) 붙는 순간 한다 — 나중 요청이 앞 요청을 덮는다.
  const withEditor = (action: (handle: WorkflowYamlEditorHandle) => void) => {
    if (editor.current) action(editor.current)
    else onEditorMount.current = action
  }
  // 편집기가 붙기 전에 맡긴 초점 이동은 YAML 보기를 떠나면 버린다 — 남겨 두면 나중에 YAML 탭을 다시 열 때 편집기가 초점을 빼앗고 옛 문제 줄로 커서를 옮긴다.
  // 관리 권한을 잃어 읽기 전용 게시본으로 바뀔 때도 같다 — 초안의 문제 줄이 게시본 줄과 다를 수 있다.
  useEffect(() => {
    if (!yamlEditing) onEditorMount.current = null
  }, [yamlEditing])
  const queryClient = useQueryClient()
  const { project } = useProjectTabs()
  const { user } = useAuth()
  const { askWithPrompt } = useAssistant()
  // 게시 응답의 번호와 확인한 원문을 먼저 쓰고, 게시본 상세는 서버에서 다시 받는다.
  const activeVersionNo = Math.max(publishedHere?.versionNo ?? 0, activeVersion?.no ?? 0) || null
  // 열린 삭제 창 — checking(확인 창을 띄운 채 건수 확인 중)·confirm(확인)·blocked(거절)·null(닫힘). 거절 창이 열린 동안에는 실행이 끝났는지 버전 목록을 주기적으로 다시 읽는다(WP-3326)
  const [deleteDialog, setDeleteDialog] = useState<'checking' | 'confirm' | 'blocked' | null>(null)
  const versions = useWorkflowVersions(id, activeVersionNo !== null || view === 'versions', deleteDialog === 'blocked' ? WORKFLOW_RUN_REFETCH_MS : undefined)
  // 실행 옮기기 창(WP-2491) — undefined 는 닫힘, null 은 이전 버전 전체, 숫자는 그 버전만.
  const [migrateFrom, setMigrateFrom] = useState<number | null | undefined>(undefined)
  const publishedByThisEditor = publishedHere?.versionNo === activeVersionNo
  const needsPublishedVersion = !canManage || view === 'graph' || !publishedByThisEditor
  const published = useWorkflowVersion(id, needsPublishedVersion ? activeVersionNo : null)
  const edit = canManage ? draft?.edit ?? null : null
  const conflict = canManage && draft?.conflict === true
  // 지정표 — 구성원 지정·해제 저장 뒤 편집 중 검증을 다시 부르는 신호(WP-2473). 편집 중일 때만 구독해 보기만 하는 사람에게 요청을 더하지 않는다.
  // 갱신 시각(dataUpdatedAt)은 같은 내용을 다시 받아도 바뀌므로, 내용이 같으면 참조를 유지하는(구조 공유) data 자체로 비교한다.
  // 첫 요청이 실제로 나가 있는 동안만 검증을 미룬다 — 캐시가 빈 채 검증하면 지정표가 도착할 때 같은 YAML 을 한 번 더 검증하며 배지가 깜빡인다(WP-2473 리뷰 후속).
  // 오프라인으로 멈췄거나(paused) 한 번 실패해 재시도 대기 중이면 기다리지 않고 바로 검증한다 — 검증이 끝없이 밀리거나 재시도 지연만큼 늦지 않게.
  // 캐시는 있지만 오래된(stale) 지정표가 백그라운드로 바뀌어 오는 경우의 한 번 더 검증은 드물어 받아들인다.
  const assignments = useWorkflowAssignments(edit ? id : undefined)
  const assignmentsStamp = assignments.data
  const assignmentsLoading = assignments.isLoading && assignments.failureCount === 0
  const validation = useDraftValidation(projectId, id, edit, assignmentsStamp, assignmentsLoading)
  const problems = edit ? validation.problems : detail.draftProblems
  // 배지는 검사 중에 이 세션의 마지막 성공 결과를 보인다(없으면 서버 초안 진단 — 첫 검사 전에 오류가 사라졌다 돌아오지 않게, 지난 결과로 표시).
  // 이때 목록은 지난 결과라 배지의 고치기 단추는 끈다(stale). 편집 중이 아니면 서버 초안 진단 그대로.
  // pending 은 이미 edit !== null 을 포함한다
  const badgeStale = validation.pending
  const badgeProblems = badgeStale ? (validation.lastProblems ?? detail.draftProblems) : problems
  const yaml = edit?.yaml ?? detail.draftYaml
  const expected = edit?.expectedDraftUpdatedAt ?? detail.draftUpdatedAt
  const running = activeVersionNo === null ? 0 : sumActiveRuns(versions.data)
  // WP-2238: 보기 탭 「실행 N」은 실행 보기 머리의 「진행 중 N」과 같은 출처(run-counts 활성 상태 합)를 쓴다 — 버전 요약과 어긋나던 것을 막는다.
  // 같은 쿼리 키라 요청이 늘지 않고 주기 재조회도 함께 받는다. 아직 못 읽었거나 실패했으면 「진행 중 없음」과 구별되도록 버전 요약 합계로 대신 보인다.
  const runCounts = useWorkflowRunCounts(id, activeVersionNo !== null)
  const runCountByStatus = runCounts.data?.byStatus
  const tabRunCount = runCountByStatus ? ACTIVE_RUN_STATUSES.reduce((sum, st) => sum + runCountByStatus[st], 0) : running ?? 0
  const checkingRunCount = activeVersionNo !== null && (versions.isFetching || versions.isError)
  const publishedYaml = activeVersionNo === null ? '' : published.data?.sourceYaml
    ?? (publishedByThisEditor ? publishedHere?.yaml : undefined)
  // 그래프로 파싱되는 초안인지 — 파싱 오류면 그래프 보기에 서랍이 없어 배지가 열 곳이 없다(WP-2091)
  // YAML 은 한 번만 읽어 편집기에 내려 준다(편집기가 다시 파싱하지 않게)
  // WP-2621: 결과는 그래프 보기(편집기·배지)에서만 쓰므로 그래프 보기일 때만 읽는다 — YAML 보기의 키 입력마다 전문 파싱을 하지 않는다
  const parsedGraph = useMemo(() => (view === 'graph' ? parseEditorGraph(yaml) : NOT_PARSED), [view, yaml])
  // 그래프 보기 밖에서는 NOT_PARSED(오류 모양)라 false — 쓰는 곳은 모두 view === 'graph' 로 거른다
  const graphParsable = 'graph' in parsedGraph
  const unpostedChanges = useMemo(
    () => canManage && publishedYaml !== undefined ? countWorkflowYamlChanges(publishedYaml, yaml) : null,
    [canManage, publishedYaml, yaml],
  )
  // 응답으로 받은 초안을 먼저 반영하고 목록의 배지는 백그라운드에서 맞춘다.
  async function acceptDraft(updated: Pick<WorkflowDetail, 'draftYaml' | 'draftUpdatedAt' | 'draftProblems'>, generation: number) {
    await queryClient.cancelQueries({ queryKey: workflowKeys.detail(id), exact: true })
    assertWorkflowDraftGeneration(generation)
    queryClient.setQueryData<WorkflowDetail>(workflowKeys.detail(id), (current) => ({ ...(current ?? detail), ...updated }))
    updateDraft(id, null, generation)
    void queryClient.invalidateQueries({ queryKey: workflowKeys.list(projectId) })
    // 지정표의 「쓰이지 않는 지정」·캔버스 「!」 가 새 초안 기준으로 바로 갱신되게 한다
    void queryClient.invalidateQueries({ queryKey: workflowKeys.assignments(id) })
  }

  /** 초안 저장이 성공한 응답만 받아 편집과 충돌 상태를 지운다. */
  async function saveDraft(input: DraftEdit, generation: number) {
    const saved = await workflowApi.saveDraft(id, input.yaml, input.expectedDraftUpdatedAt)
    assertWorkflowDraftGeneration(generation)
    await acceptDraft({ draftYaml: input.yaml, draftUpdatedAt: saved.draftUpdatedAt, draftProblems: saved.problems }, generation)
    return saved
  }

  // 게시가 성공해 확인 창을 닫는 중인지 — 창의 onCloseAutoFocus 가 한 번 읽고 비운다(WP-2178 리뷰)
  const publishSucceededRef = useRef(false)
  // 게시 요청이 진행 중인지 — 리렌더 전에 들어오는 연타(더블 클릭)를 동기적으로 막는다. 쓰기 뮤테이션이 끝나면(onSettled) 푼다(WP-3071)
  const publishInFlightRef = useRef(false)
  // 「옮기기」 단추가 달린 게시 토스트의 id — 단추는 이 컴포넌트의 상태(migrateFrom)를 바꾸므로,
  // 워크플로우를 바꾸거나 탭을 떠나 언마운트되면 아무것도 열지 못하는 죽은 단추가 되기 전에 닫는다.
  // 게시를 여러 번 하면 토스트도 여럿이라 id 를 모두 모은다. 게시 응답이 언마운트 뒤에 오면 단추 없이 띄우도록 마운트 여부도 둔다.
  const migrateToastIds = useRef(new Set<string | number>())
  const mountedRef = useRef(false)
  useEffect(() => {
    mountedRef.current = true
    const ids = migrateToastIds.current
    return () => {
      mountedRef.current = false
      for (const toastId of ids) toast.dismiss(toastId)
      ids.clear()
    }
  }, [])
  const write = useMutation({
    mutationKey: workflowKeys.detail(id),
    // 게시 연타 막기 표지는 뮤테이션 자체의 onSettled 에서 푼다 — 호출마다 단 onSettled 는 다음 mutate 가 덮거나 언마운트되면 불리지 않아 표지가 남는다. 게시 아닌 쓰기가 끝날 때는 풀지 않는다(WP-3071)
    onSettled: (_data, _error, action) => { if (action.type === 'publish') publishInFlightRef.current = false },
    mutationFn: async (action: WorkflowAction) => {
      if (isLoggingOut) throw new Error('로그아웃 중에는 워크플로우를 변경할 수 없습니다.')
      const generation = getWorkflowDraftGeneration()
      setWorkError(null)
      let unsavedEdit = edit
      try {
        if (action.type === 'reload') {
          await acceptDraft(await reload(), generation)
          return
        }
        if (action.type === 'restore') {
          const restored = await workflowApi.restoreDraft(id, action.versionNo, action.expectedDraftUpdatedAt)
          assertWorkflowDraftGeneration(generation)
          await acceptDraft(restored, generation)
          setView('yaml')
          toast.success('버전을 초안으로 복원했습니다.')
          return
        }
        if (action.type === 'save') {
          if (edit) {
            await saveDraft(edit, generation)
            toast.success('초안을 저장했습니다.')
          }
          return
        }

        // 확인 창에서 본 초안을 사용한다. 먼저 저장했다면 그 쓰기의 시각으로만 게시할 수 있다.
        const { confirmation } = action
        let publishTime = confirmation.expectedDraftUpdatedAt
        unsavedEdit = confirmation.edit
        if (confirmation.edit) {
          const saved = await saveDraft(confirmation.edit, generation)
          unsavedEdit = null
          publishTime = saved.draftUpdatedAt
          if (saved.problems.some((problem) => problem.severity === 'ERROR')) {
            // 초안은 저장됐으므로 게시가 멈춘 이유를 편집기의 진단과 함께 보여 준다.
            setWorkError('초안을 저장했습니다. 문제 목록의 오류를 고친 뒤 다시 게시해 주세요.')
            setPublishConfirmation(null)
            setView('yaml')
            return
          }
        }
        // 로그아웃·로그인·테넌트 전환이 저장 도중 끝났다면 이전 화면의 게시 요청을 새 토큰으로 보내지 않는다.
        assertWorkflowDraftGeneration(generation)
        const result = await workflowApi.publish(id, publishTime, action.enable, confirmation.expectedActiveVersionNo)
        assertWorkflowDraftGeneration(generation)
        // 게시가 성공해 창이 닫힐 때만 포커스 복원을 요청한다(onCloseAutoFocus) — Esc·실패로 닫힌 창은 게시 단추가 남아 창이 그대로 돌려준다
        publishSucceededRef.current = true
        setPublishConfirmation(null)
        setPublishedHere({ versionNo: result.versionNo, yaml: confirmation.yaml })
        void queryClient.invalidateQueries({ queryKey: workflowKeys.detail(id) })
        void queryClient.invalidateQueries({ queryKey: workflowKeys.list(projectId) })
        const count = result.runningRunsOnOlderVersions
        if (count > 0) {
          // 이전 버전에서 진행 중인 실행을 바로 최신으로 옮길 수 있게 토스트에 단추를 단다(WP-2491).
          const message = '버전 ' + result.versionNo + ' 게시 완료 · 실행 ' + count + '건이 이전 버전에서 진행 중'
          // 단추는 관리자이고 이 화면이 아직 떠 있을 때만 단다 — 닫을 대상도 단추 단 토스트뿐(안내만 하는 토스트는 끝까지 둔다).
          if (canManage && mountedRef.current) {
            migrateToastIds.current.add(toast.success(message, { action: { label: '옮기기', onClick: () => setMigrateFrom(null) } }))
          } else {
            toast.success(message)
          }
        } else {
          toast.success(`버전 ${withEul(result.versionNo)} 게시했습니다.`)
        }
      } catch (error) {
        if (generation !== getWorkflowDraftGeneration()) throw error
        setPublishConfirmation(null)
        // 게시 충돌 409 도 초안 충돌이 아니다 — 다른 게시가 먼저 끝난 것이라, 서버 안내를 보이고 활성 버전(상세·버전 목록)을 다시 불러온다.
        if (isPublishConflictError(error)) {
          void queryClient.invalidateQueries({ queryKey: workflowKeys.detail(id) })
        }
        // 켜기 겹침·게시 충돌 409 는 초안 충돌이 아니다 — 서버 메시지(겹친 다른 워크플로우 이름 등)를 그대로 보인다.
        if (action.type !== 'reload' && isDraftConflictError(error)) {
          updateDraft(id, { edit: unsavedEdit, conflict: true }, generation)
          throw error
        }
        if (action.type === 'publish' && apiErrorStatus(error) === 422) {
          const response = apiErrorResponse(error) as { problems?: WorkflowProblem[] } | null
          if (response?.problems) {
            queryClient.setQueryData<WorkflowDetail>(workflowKeys.detail(id), (current) => current && ({
              ...current, draftProblems: response.problems ?? [],
            }))
            setView('yaml')
          }
        }
        setWorkError(extractApiError(error, '워크플로우 작업을 완료하지 못했습니다.'))
        throw error
      }
    },
  })

  // 사용 켜기·끄기 — 쓰기와 같은 키라 진행 중에는 다른 쓰기·스위치가 잠긴다. 실패하면 스위치는 서버 값(detail.enabled)에 그대로 둔다.
  const toggleEnabled = useMutation({
    mutationKey: workflowKeys.detail(id),
    mutationFn: async (next: boolean) => {
      if (isLoggingOut) throw new Error('로그아웃 중에는 워크플로우를 변경할 수 없습니다.')
      const generation = getWorkflowDraftGeneration()
      setWorkError(null)
      try {
        const updated = await workflowApi.update(id, { enabled: next })
        assertWorkflowDraftGeneration(generation)
        queryClient.setQueryData<WorkflowDetail>(workflowKeys.detail(id), (current) => current && { ...current, enabled: updated.enabled })
        void queryClient.invalidateQueries({ queryKey: workflowKeys.detail(id) })
        void queryClient.invalidateQueries({ queryKey: workflowKeys.list(projectId) })
      } catch (error) {
        if (generation !== getWorkflowDraftGeneration()) throw error
        setWorkError(extractApiError(error, '사용 여부를 바꾸지 못했습니다.'))
        throw error
      }
    },
  })

  // 이름 바꾸기(WP-2180) — 서랍 머리와 「⋯」의 이름 바꾸기 창(WP-3326)이 부른다. YAML·초안 세션·게시 안 한 변경 수는 건드리지 않고 이름만 PATCH 한다.
  // 서버 거절(겹치는 이름 등)은 서버 문구를 담은 Error 로 reject — 부른 쪽이 입력 아래에 보이고 편집 상태를 유지한다.
  // 쓰기 키(mutationKey)를 쓰지 않는다 — 쓰는 동안 편집기 전체가 잠겨 입력 칸까지 꺼지지 않게.
  const renameWorkflow = async (name: string) => {
    if (isLoggingOut) throw new Error('로그아웃 중에는 워크플로우를 변경할 수 없습니다.')
    try {
      const updated = await workflowApi.update(id, { name })
      // 선택 상자는 목록 캐시의 이름을 보인다 — 재조회를 기다리지 않고 바로 고친다. 진행 중이던 조회가 옛 이름으로 덮지 않게 먼저 거둔다(WP-3326)
      await queryClient.cancelQueries({ queryKey: workflowKeys.list(projectId) })
      queryClient.setQueryData<{ id: number; name: string }[]>(workflowKeys.list(projectId), (previous) =>
        previous?.map((item) => (item.id === id ? { ...item, name: updated.name } : item)))
      queryClient.setQueryData<WorkflowDetail>(workflowKeys.detail(id), (current) => current && { ...current, name: updated.name })
      void queryClient.invalidateQueries({ queryKey: workflowKeys.detail(id) })
      void queryClient.invalidateQueries({ queryKey: workflowKeys.list(projectId) })
    } catch (error) {
      throw new Error(extractApiError(error, '이름을 바꾸지 못했습니다.'))
    }
  }

  // 삭제(WP-2180) — 「⋯」·서랍 메뉴의 「워크플로우 삭제」가 연다. 다시 읽은 진행 중 실행이 있으면 거절 창, 없거나 모르면 확인 창(WP-3326).
  // 마지막 판정은 서버라, 확인 창에서 지운 요청이 409 면 토스트로 알리고 「실행 보기」로 안내한다.
  const [renameOpen, setRenameOpen] = useState(false)
  // 이름 바꾸기·삭제 창을 연 「⋯」 — 창이 열린 사이 폭이 바뀌면 「⋯」가 새로 그려져 창이 기억한 연 요소가 사라지므로 여기서 든다(WP-3326)
  const menuOpenerRef = useRef<HTMLElement | null>(null)
  // 마지막으로 삭제를 누른 차례 — 닫고 다시 눌렀을 때 먼저 누른 쪽의 답이 새 창을 정하지 않게 한다
  const recountRef = useRef(0)
  const openRename = () => {
    menuOpenerRef.current = currentRestoreTarget()
    setRenameOpen(true)
  }
  const openDelete = async () => {
    menuOpenerRef.current = currentRestoreTarget()
    const turn = recountRef.current += 1
    if (activeVersionNo === null) {
      setDeleteDialog('confirm')
      return
    }
    // 이미 끝난 실행의 낡은 건수로 막지 않게 다시 읽은 건수로 창을 정한다. 읽는 동안에는 「삭제」를 잠근 확인 창을 띄워
    // 누른 반응이 바로 보이고 다른 조작과 겹치지 않게 한다. 읽지 못했거나 늦으면 「모름」으로 보고 확인 창 그대로 잠금만 푼다.
    setDeleteDialog('checking')
    const recount = await withTimeout(versions.refetch(), DELETE_RECOUNT_WAIT_MS)
    if (recountRef.current !== turn) return
    const blocked = recount !== undefined && !recount.isError && (sumActiveRuns(recount.data) ?? 0) > 0
    // 정해진 뒤에는 저절로 다른 창으로 바뀌지 않는다 — 「실행 보기」를 누르려던 클릭이 되돌릴 수 없는 「삭제」가 되지 않게.
    // 확인하는 사이 닫았으면 다시 열지 않는다.
    setDeleteDialog((current) => (current === 'checking' ? (blocked ? 'blocked' : 'confirm') : current))
  }
  const deleteWorkflow = useMutation({
    mutationFn: async () => {
      if (isLoggingOut) throw new Error('로그아웃 중에는 워크플로우를 변경할 수 없습니다.')
      await workflowApi.delete(id)
    },
    onSuccess: async () => {
      setDeleteDialog(null)
      setDrawer(null)
      await onDeleted(id)
    },
    onError: async (error) => {
      setDeleteDialog(null)
      if (extractApiErrorCode(error) === 'WORKFLOW_HAS_ACTIVE_RUNS') {
        toast.error('진행 중인 실행이 있어 삭제할 수 없습니다', { action: { label: '실행 보기', onClick: () => setView('runs') } })
      } else if (apiErrorStatus(error) === 404 && extractApiErrorCode(error) === 'WORKFLOW_NOT_FOUND') {
        // 이미 지워졌거나 없는 워크플로우(WP-2180 리뷰 후속) — 이번 삭제는 실패로 알리되, 없는 워크플로우에 머물지 않게
        // 서랍을 닫고 삭제 뒤와 같이 목록·선택을 정리한다. 다른 404(경로·프록시 등)는 정의가 남아 있을 수 있어 초안을 지우지 않는다.
        toast.error(extractApiError(error, '이미 삭제된 워크플로우입니다.'))
        setDrawer(null)
        await onDeleted(id)
      } else {
        toast.error(extractApiError(error, '워크플로우를 삭제하지 못했습니다.'))
      }
    },
  })

  // 전환 중에도 같은 정의로 돌아오면 쓰기 응답이 올 때까지 입력을 막는다.
  const busy = useIsMutating({ mutationKey: workflowKeys.detail(id), exact: true }) > 0
  // 편집 잠금 — 저장 중·로그아웃 중·초안 충돌 배너 중에는 입력을 막는다. 편집기·그래프·검사 배지가 한 값을 써서 컨트롤마다 잠금이 갈리지 않게 한다(WP-2813).
  const editLocked = busy || isLoggingOut || conflict
  // 그래프 편집기(개요 서랍·노드 배지)에 내리는 검사 결과 — 배지와 같은 값이라 두 곳이 어긋나지 않는다(WP-2091)
  // 노드 배지 계산은 편집기가 problems 배열로 메모하므로 묶음 객체 자체는 매 렌더 새로 만들어도 된다
  const graphProblems: GraphProblems = {
    problems: badgeProblems, checking: validation.pending, failed: validation.failed, stale: badgeStale, onRetry: validation.retry,
    // 헤더 배지와 같은 판정 — 충돌 중에는 개요 목록의 「질문 경로 추가」도 끈다
    readOnly: editLocked,
  }
  // 배지에 보이는 진단으로 판정한다 — 검사 중에는 problems 가 비어도 배지는 지난 결과의 ERROR 를 보이므로,
  // 그 동안도 게시를 오래가는 막힘으로 쳐 오류 배지 옆에 변경 없음 사유가 함께 뜨지 않게 한다(검사가 끝나면 새 결과로 다시 판정)
  // ERROR 개수는 한 번만 센다(배지·사유가 같은 값) — .some 과 .filter 를 따로 부르면 두 판정이 갈릴 수 있다.
  const errorCount = badgeProblems.reduce((count, problem) => count + (problem.severity === 'ERROR' ? 1 : 0), 0)
  // 검증 요청에 실패하면 진단 목록이 비어 있어도 검증이 끝날 때까지 게시를 막는다.
  // 게시 안 한 변경이 0 이면 같은 원문으로 게시본 버전만 하나 더 쌓인다(WP-2043). 서버는 같은 내용 재게시를 허용하므로 화면이 막는다.
  // - 게시본이 있고 변경이 0 이면 aria-disabled + 툴팁 사유로 막는다. 첫 게시(게시본 없음)는 비교할 게시본이 없어 0 이어도 막지 않는다.
  // - 게시본 원문을 불러오는 중(null)에는 변경 수를 모르므로 사유 글자 없이 잠시 막는다(변경 확인 중 글자가 알린다).
  // - 불러오기에 실패하면(isError) 개수를 영영 알 수 없으므로 막지 않는다.
  const noChanges = activeVersionNo !== null && unpostedChanges === 0
  // 게시본은 있는데 변경 수를 아직 모름 — 불러오는 중이면 확인 중, 실패면 실패
  const unknownChanges = activeVersionNo !== null && unpostedChanges === null
  const checkingChanges = unknownChanges && !published.isError
  // 변경 수 표시는 하나만 — 개수를 알면 배지(다시 불러오다 실패해도 지난 개수가 유효), 모르면 확인 중/실패
  // 오래가는 막힘의 사유(WP-3150) — 게시가 왜 꺼졌는지 사유 툴팁·접근 이름으로 함께 알린다(WP-2133 부품 재사용).
  // 잠깐의 막힘(busy·검사 중·변경 확인 중)은 넣지 않는다 — 아래 transientPublishBlocked 와 같은 까닭.
  const publishBlockReason = publishBlockReasonText({
    canManage, isLoggingOut, conflict, validationFailed: validation.failed, errorCount,
  })
  // noChanges 를 뺀 오래가는 꺼짐 사유 — 이쪽만 진짜 disabled 로 막는다(noChanges 는 aria-disabled + 툴팁).
  // 사유가 있는 곧바로 그대로 막는다 — 위 함수 하나가 두 판정을 함께 맡는다.
  const otherPublishBlocked = publishBlockReason !== null
  // 잠깐의 막힘(쓰기 진행 중·검사 중·변경 확인 중) — disabled 에만 더하고 사유 숨김 판정에는 넣지 않는다.
  // 넣으면 변경 없음 상태에서 사용 스위치를 켜고 끄는(busy) 동안 사유 툴팁·감싸개의 역할·Tab 정지가 잠깐 사라졌다 돌아온다.
  const transientPublishBlocked = busy || validation.pending || checkingChanges
  // 변경 없음 사유는 오래가는 다른 사유가 없을 때만(지금 규칙 그대로 — 실제 막힌 사유와 어긋나지 않게)
  const showNoChangesReason = noChanges && publishBlockReason === null
  const publishReason = publishBlockReason ?? (showNoChangesReason ? NO_CHANGES_REASON : null)

  // YAML 편집기와 그래프 편집기가 같은 초안 갱신 규칙을 쓴다 — 기준 YAML 과 같아지면 편집을 지운다.
  function editDraft(updated: string) {
    const baseYaml = edit?.baseYaml ?? detail.draftYaml
    updateDraft(id, updated === baseYaml && !conflict ? null : {
      edit: { yaml: updated, expectedDraftUpdatedAt: expected, baseYaml },
      conflict,
    })
  }

  // 검사 배지의 「YAML 오류 확인」 — 배지가 사라지면 새로 열린 YAML 편집기로 포커스를 옮긴다.
  function openYamlDiagnostics() {
    // 그래프 보기에서는 편집기가 아직 없으니 YAML 보기로 바꾸고 붙는 순간 초점을 옮긴다.
    withEditor((handle) => handle.focus())
    if (view !== 'yaml') setView('yaml')
  }

  // 게시 단추. 막힌 사유는 공용 DisabledReasonTooltip 으로 알린다(WP-2133) — 막힌 단추의 사유 툴팁·접근 이름·초점 이동을
  // 이미 맞춰 둔 부품이라 손으로 aria-disabled·sr-only 설명·클릭 가드를 다시 만들지 않는다. 변경이 없으면 채운 primary 대신 outline 으로 그린다.
  // 되돌리기·초안 저장·충돌 배너의 「최신 초안 불러오기」는 누르면 사라져 포커스가 body 로 떨어진다 — 공용 훅이 그 단추를 키보드로 눌렀을 때만
  // 편집·쓰기가 끝나고 잠깐의 막힘(busy·검사 중·변경 확인 중)이 풀린 뒤 옮긴다(막힘 중엔 게시가 disabled 라 스위치로 잘못 가지 않게).
  // 대상: 사유로 막혔으면(변경 없음·검사 오류·충돌 등) 감싸개, 열려 있으면 게시 단추,
  // 사유 없는 잠깐의 막힘·권한 없음은 사용 스위치(잠겨도 aria-disabled 라 초점을 받는다) → 선택된 보기 탭.
  const publishRef = useRef<HTMLButtonElement | null>(null)
  const switchRef = useRef<HTMLButtonElement | null>(null)
  const tabsListRef = useRef<HTMLDivElement | null>(null)
  // 포커스를 둘 곳 — 게시 단추(또는 막힌 사유 감싸개) → 사용 스위치 → 선택된 보기 탭. 되돌리기·게시 뒤 복원이 함께 쓴다.
  const focusFallbackTarget = (): HTMLElement | null | undefined => {
    const button = publishRef.current
    const toggle = switchRef.current
    // 좁은 폭에서는 게시본과 같아지면 바닥 줄(=게시 단추)이 언마운트된다 — 단추가 없으면 다음 대상(스위치·탭)으로 넘긴다(WP-2178)
    if (publishReason !== null && button) return button.closest<HTMLElement>(`[${DISABLED_REASON_WRAPPER_ATTR}]`)
    if (button && !button.disabled) return button
    // 스위치는 저장 중(busy)·켤 수 없음(locked) 모두 네이티브 disabled 없이 aria-disabled 라 늘 초점을 받는다 — 잠긴 이유를 읽어 주는 스위치도 대상이다(WP-3044).
    if (toggle) return toggle
    return tabsListRef.current?.querySelector<HTMLElement>('[role="tab"][data-state="active"]')
  }
  const draftActionFocus = useRestoreFocusAfterAction({
    active: edit !== null || write.isPending,
    // 게시 확인 창이 열려 있는 동안도 기다린다 — 닫힌 뒤(WP-2178)에야 복원한다
    settling: busy || validation.pending || checkingChanges || publishConfirmation !== null,
    getTarget: focusFallbackTarget,
  })
  // 사라지는 단추의 쓰기 — 실패하면 편집·배너가 남으므로 복원 표지를 거둔다
  const writeFromDraftAction = (action: WorkflowAction) => write.mutate(action, { onError: draftActionFocus.clear })
  const publishControl = (
    <DisabledReasonTooltip reason={publishReason} label="게시">
      <Button
        size="sm"
        variant={noChanges ? 'outline' : 'default'}
        disabled={otherPublishBlocked || transientPublishBlocked || noChanges}
        ref={publishRef}
        onClick={() => {
          // 지난 게시의 표지가 (창이 onCloseAutoFocus 없이 사라져) 남았어도 이번 창에 이어지지 않게 연 때 비운다
          publishSucceededRef.current = false
          setEnableOnPublish(true)
          setPublishConfirmation({ yaml, edit, expectedDraftUpdatedAt: expected, expectedActiveVersionNo: activeVersionNo ?? 0 })
        }}
      >게시</Button>
    </DisabledReasonTooltip>
  )

  // 사용 스위치(WP-2119) — 시안대로 머리 오른쪽 묶음의 게시 단추 옆에 둔다(권한이 없으면 같은 자리에 읽기 전용 배지).
  // 끄기 확인의 실행 수는 수를 아직 모를 때(버전 목록을 받은 적 없음)와 버전 목록 불러오기가 실패했을 때 null —
  // 창을 연 채 다시 불러오는 중에는 지난 수를 그대로 둬 「끄기」가 잠기지 않게 하고, 다시 불러오기가 실패하면
  // 지난(낡은) 수 대신 「불러오지 못했습니다」와 다시 불러오기를 보인다(WP-2119 리뷰 후속).
  // 켜고 끄기는 초안과 따로라 초안 충돌 배너 중에도 잠그지 않는다(쓰기 진행 중 busy 만).
  const enableSwitch = (
    <WorkflowEnableSwitch
      enabled={detail.enabled}
      canManage={canManage && !isLoggingOut}
      hasPublishedVersion={activeVersionNo !== null}
      activeRuns={versions.isError ? null : running}
      runsLoadError={versions.isError && !versions.isFetching}
      onRetryRuns={() => void versions.refetch()}
      busy={busy}
      switchRef={switchRef}
      onChange={(next) => toggleEnabled.mutate(next)}
    />
  )

  // 좁은 폭 — 탭 루트 폭이 HEADER_NARROW_WIDTH(1000) 미만이면 머리를 세 줄로, 저장 줄을 바닥으로 옮긴다(WP-2178). 폭을 알기 전에는 넓은 배치.
  const [root, setRoot] = useState<HTMLDivElement | null>(null)
  const measuredNarrow = useNarrowWidth(root, HEADER_NARROW_WIDTH)
  const narrow = measuredNarrow === true
  // 그 폭을 넘나들면 머리 줄·바닥 줄이 다른 트리로 바뀌어 그 안에 있던 포커스가 body 로 떨어진다 — 그때만 선택된 보기 탭으로 옮긴다(WP-2178 리뷰).
  // 선택 상자·「＋」에 있던 포커스는 예외 — 새 머리의 같은 자리가 먼저 이어받아(pickerRef, WP-3568) body 로 떨어지지 않는다.
  // 「그 안에 있었는지」는 직전 포커스 위치로 판단한다: 바뀌는 줄([data-workflow-chrome])에 포커스가 들어가면 참, 다른 곳에 들어가거나
  // 포인터로 누르면 거짓(누른 곳이 그 줄의 단추면 뒤이은 focusin 이 다시 참으로 세운다). 아무것도 안 눌렀거나 캔버스 빈 곳을 눌러
  // 원래 body 에 있던 포커스는 창 폭만 바꿔도 탭이 가져가지 않는다. 줄이 사라질 때는 focusin 이 오지 않아 직전 값(참)이 남는다.
  const chromeFocused = useRef(false)
  useEffect(() => {
    const inChrome = (target: EventTarget | null) => target instanceof Element && target.closest('[data-workflow-chrome]') !== null
    const onFocusIn = (e: FocusEvent) => {
      chromeFocused.current = inChrome(e.target)
    }
    const onPointerDown = () => {
      chromeFocused.current = false
    }
    document.addEventListener('focusin', onFocusIn, true)
    document.addEventListener('pointerdown', onPointerDown, true)
    return () => {
      document.removeEventListener('focusin', onFocusIn, true)
      document.removeEventListener('pointerdown', onPointerDown, true)
    }
  }, [])
  // 첫 측정(모름 null → 값)은 넘나든 것이 아니다 — 처음 열 때 사용자가 아무것도 안 했는데 탭으로 포커스를 가져가지 않게 건너뛴다
  const prevNarrow = useRef(measuredNarrow)
  useEffect(() => {
    const was = prevNarrow.current
    prevNarrow.current = measuredNarrow
    if (was === null || measuredNarrow === null || was === measuredNarrow) return
    if (!chromeFocused.current || !focusLostOrDetached()) return
    tabsListRef.current?.querySelector<HTMLElement>('[role="tab"][data-state="active"]')?.focus({ preventScroll: true })
  }, [measuredNarrow])
  const picker = renderPicker(narrow)
  // 선택 상자·「+」 옆 「⋯」(WP-3326) — 넓음·좁음 모두 같은 자리
  const workflowMenu = canManage && (
    <WorkflowMenu narrow={narrow} disabled={editLocked} onRename={openRename} onDelete={() => void openDelete()} />
  )

  // 이름 바꾸기·삭제 창이 닫힐 때 초점 — 연 「⋯」로 돌린다. 확인 창이 거절 창으로 바뀌는 중(다른 창이 열려 있음)에는 옮기지 않는다(WP-3326)
  const restoreMenuFocus = (event: Event) => {
    event.preventDefault()
    const opener = menuOpenerRef.current
    // 연 단추가 사라졌으면(폭이 바뀌어 머리가 다시 그려짐, 서랍에서 열고 「실행 보기」로 옮김 등) 선택된 보기 탭이 받는다.
    // 삭제에 성공해 다른 워크플로우로 옮긴 때는 이 화면이 내려가 둘 다 없고, 새 선택 상자가 초점을 받는다(WP-2593)
    const target = opener?.isConnected ? opener : tabsListRef.current?.querySelector<HTMLElement>('[role="tab"][data-state="active"]')
    if (target && noOtherDialogCovers(target)) target.focus()
  }

  // 보기 전환 — 세그먼트(default variant) 탭. 실행 수는 진행 중일 때만 붙인다(없으면 「실행」, WP-2178).
  // 좁으면 셋째 줄 전체 폭에 네 트리거가 같은 폭으로 나뉜다. ui/tabs 의 트리거 높이는 목록 안쪽(패딩 2px·테두리 1px 제외)의
  // 백분율(h-full, WP-3124)이라 목록을 h-10 으로 두면 트리거가 34px 가 된다 — 트리거에 h-10 을 직접 주고 목록은 46px(= 트리거 40 + 패딩 2px*2 + 테두리 1px*2)로 둔다.
  // WP-2978: 테두리 1px 를 더해도 칩 높이(넓음 약 25px·좁음 터치 영역 40px)가 줄지 않게 목록 패딩을 3px 에서 2px 로 줄인다.
  // ui/tabs 의 목록 기본 높이(group-data-[orientation=horizontal]/tabs:h-9)가 h-8·h-[46px] 보다 우선하므로 같은 변형 접두 클래스로 덮는다(E2E 로 높이 확인).
  const triggerClass = narrow ? 'h-10 flex-1 py-0.5' : 'py-0.5'
  // WP-2978: 선택기·「+」와 같은 상자 모양으로 보이도록 테두리(border-input)·모서리(rounded-md)를 준다 — 목록만 테두리가 없어 따로 놀았다.
  const viewTabs = (
    <TabsList ref={tabsListRef} variant="default" className={cn('rounded-md border border-input p-[2px]', narrow ? 'h-[46px] w-full group-data-[orientation=horizontal]/tabs:h-[46px]' : 'h-8 group-data-[orientation=horizontal]/tabs:h-8')} aria-label="워크플로우 보기">
      <TabsTrigger value="graph" className={triggerClass}>그래프</TabsTrigger>
      <TabsTrigger value="yaml" className={triggerClass}>YAML</TabsTrigger>
      <TabsTrigger value="runs" className={triggerClass}>{tabRunCount ? `실행 ${tabRunCount}` : '실행'}</TabsTrigger>
      <TabsTrigger value="versions" className={triggerClass}>게시 이력</TabsTrigger>
    </TabsList>
  )

  // 되돌리기·초안 저장은 로컬 편집이 있을 때만 쓸 수 있으므로 그때만 그린다 — 꺼진 단추가 글자처럼 남지 않게(WP-2133)
  const draftActions = edit && (
    <>
      <Button size="sm" variant="ghost" disabled={editLocked} {...draftActionFocus.triggerProps(() => updateDraft(id, null))}>되돌리기</Button>
      <Button size="sm" variant="outline" disabled={editLocked} {...draftActionFocus.triggerProps(() => writeFromDraftAction({ type: 'save' }))}>초안 저장</Button>
    </>
  )

  // 검사 배지 — 관리자에게만. 좁으면 둘째 줄 왼쪽에 둔다.
  const problemsBadge = canManage && (
    <WorkflowProblemsBadge
      problems={badgeProblems}
      checking={validation.pending}
      stale={badgeStale}
      announce={view !== 'yaml'}
      failed={validation.failed}
      readOnly={editLocked}
      onRetry={validation.retry}
      onAddAskPath={(nodeKey) => editDraft(addAskPath(yaml, nodeKey))}
      onOpenYaml={openYamlDiagnostics}
      // 그래프 보기에서는 팝오버 대신 워크플로우 서랍(「문제」 절)을 연다(WP-2091·WP-2180) — 문제 행에서 바로 그 노드로 갈 수 있게.
      // YAML 이 파싱되지 않으면 서랍이 없으니 예전 팝오버(「YAML 오류 확인」)를 그대로 쓴다
      onOpen={view === 'graph' && graphParsable ? () => setDrawer({ kind: 'overview' }) : undefined}
    />
  )

  // 변경 상태 — 보이는 글자 없이 스크린리더용 라이브 영역 하나만 둔다(WP-2178 v3, WP-2133 낭독 유지).
  // 내용과 함께 마운트되는 라이브 영역은 0→N 변경을 놓칠 수 있어 머리에 늘 마운트해 두고(넓음·좁음 같은 요소), 글자만 바꾼다.
  // 변경 수 표시는 하나만 — 개수를 알면 개수(다시 불러오다 실패해도 지난 개수가 유효), 모르면 확인 중/실패
  const changeText = unpostedChanges !== null && unpostedChanges > 0 ? `게시 안 한 변경 ${unpostedChanges}`
    : checkingChanges ? '변경 확인 중'
      : unknownChanges && published.isError ? '변경 수 불러오기 실패'
        : noChanges ? '변경 없음'
          : ''
  const changeLive = canManage && (
    <span role="status" data-testid="workflow-change-live" className="sr-only">{changeText}</span>
  )

  // 바닥 저장 줄 — 좁고 게시할 것이 있을 때만: 편집이 있거나 게시 단추가 변경 없음으로 막히지 않은 상태(게시본 없음·변경 확인 중 포함). 읽기 전용은 없다.
  const showBottomBar = narrow && canManage && (edit !== null || !noChanges)

  // 복원 뒤 다이얼로그가 이전 위치에 포커스를 돌려줘도 선택한 보기를 유지한다.
  return (
    <Tabs ref={setRoot} value={view} onValueChange={setView} activationMode="manual" className="min-h-0 flex-1 gap-0">
      {/* 머리 — 넓으면 한 줄: 선택·「+」·「⋯」·보기 전환(왼쪽), 검사·저장·게시·사용(오른쪽). 좁으면 세 줄(WP-3326):
          첫 줄 [선택기][+][⋯], 둘째 줄 [검사]…[사용 스위치], 셋째 줄 전체 폭 보기 탭. 한 줄에 다 넣으면 선택기의 이름이 안 보인다.
          저장·게시는 바닥 줄로 간다(WP-2178). */}
      {narrow ? (
        <div data-workflow-chrome="" className="space-y-2 border-b px-3 py-2">
          <div data-testid="workflow-header-main" className="flex items-center gap-2">
            {picker}
            {workflowMenu}
          </div>
          <div data-testid="workflow-header-status" className="flex items-center gap-2">
            {problemsBadge}
            <div className="ml-auto flex min-w-0 items-center">{enableSwitch}</div>
            {changeLive}
          </div>
          <div data-testid="workflow-header-views">{viewTabs}</div>
        </div>
      ) : (
        <WorkflowHeader>
          {picker}
          {workflowMenu}
          {viewTabs}
          {canManage && (
            <div className="ml-auto flex flex-wrap items-center gap-2">
              {problemsBadge}
              {changeLive}
              {draftActions}
              {publishControl}
              {enableSwitch}
            </div>
          )}
          {/* 읽기 전용 배지도 관리자 스위치와 같은 자리(머리 오른쪽 끝)에 둔다 */}
          {!canManage && <div className="ml-auto flex items-center">{enableSwitch}</div>}
        </WorkflowHeader>
      )}
      {(conflict || workError) && (
        <div className="space-y-2 px-4 pt-3">
          {conflict && (
            <div role="alert" className="flex flex-wrap items-center gap-2 rounded-md border border-warning/40 bg-warning-subtle p-3 text-sm">
              <p>다른 곳에서 초안이 바뀌었습니다. 최신 초안을 불러오면 현재 편집 내용이 바뀝니다.</p>
              <Button variant="outline" size="sm" disabled={busy} {...draftActionFocus.triggerProps(() => writeFromDraftAction({ type: 'reload' }))}>최신 초안 불러오기</Button>
            </div>
          )}
          {workError && <p role="alert" className="text-sm text-destructive">{workError}</p>}
        </div>
      )}
      {/* WP-2565: 네 보기 패널을 늘 마운트(forceMount)하고 고른 보기의 내용만 그린다. Radix Presence 는 보임이 바뀔 때마다
          getComputedStyle(...).animationName 을 읽어 문서 전체 스타일을 강제 계산(CPU 4배에서 30~40ms)하는데, 늘 마운트하면 그 호출이 없다.
          Radix 는 우리 props 를 자기 hidden 뒤에 펼치므로 hidden 을 직접 줘도 숨은 패널은 접근성 트리에서 빠진다. */}
      {/* 탭 패널 제목 — 페이지 h1 다음 h3(문제 패널 등)로 건너뛰지 않게 패널마다 스크린리더용 h2 를 둔다(WP-2054, WCAG 1.3.1) */}
      <TabsContent value="graph" forceMount hidden={view !== 'graph'} className={PANE}>
        {view === 'graph' && (<>
        <h2 className="sr-only">그래프</h2>
        {canManage ? (
          // WP-2815: 큰 그래프(노드 40개 이상)는 배치 예열 task 를 사이에 끼워 파싱·배치·편집기 마운트를 서로 다른 task 로 나눈다(작은 그래프·오류는 바로 편집기).
          // 스켈레톤은 편집기 최소 높이와 같게 두어 마운트 때 레이아웃이 튀지 않게 한다.
          <StagedGraphMount
            parsed={parsedGraph}
            skeleton={<Skeleton role="status" aria-busy="true" aria-label="그래프 불러오는 중" data-testid="workflow-graph-staging" className="h-full min-h-[24rem] w-full rounded-md motion-reduce:animate-none" />}
          >
          <WorkflowGraphEditor
            yaml={yaml}
            parsed={parsedGraph}
            readOnly={editLocked}
            // 게시 확인 창·저장 요청은 그때의 초안을 보낸다 — 그사이 기다리던 「자동 정렬」이 초안을 바꾸면 끝난 뒤 지워진다(WP-3290).
            // busy(readOnly)는 다음 렌더에야 바뀌므로 진행 중인 쓰기는 여기서 바로 읽는다
            isLayoutHeld={() => publishConfirmation !== null || queryClient.isMutating({ mutationKey: workflowKeys.detail(id), exact: true }) > 0}
            onChange={editDraft}
            onOpenYaml={openYamlDiagnostics}
            drawer={drawer}
            onDrawerChange={setDrawer}
            problems={graphProblems}
            workflowId={id}
            savedYaml={detail.draftYaml}
            workflowName={detail.name}
            projectKey={project.key}
            onRenameWorkflow={renameWorkflow}
            onDeleteWorkflow={() => void openDelete()}
          />
          </StagedGraphMount>
        ) : (
          <PublishedWorkflow mode="graph" published={published} hasVersion={activeVersionNo !== null} editor={editorRef} />
        )}
        </>)}
      </TabsContent>
      {/* WP-2202: 그래프처럼 남는 높이를 채우도록 PANE 을 flex 열로 둔다(space-y-3 대신 gap-3).
          PANE 자체를 폭 컨테이너로 두어 안쪽 grid 가 폭에 따라 남는 높이로 줄어들지(넓은 폭) 내용만큼 크는지(좁은 폭) 고를 수 있게 한다. */}
      <TabsContent value="yaml" forceMount hidden={view !== 'yaml'} className={`${PANE} @container flex flex-col gap-3`}>
        {view === 'yaml' && (<>
        <h2 className="sr-only">YAML</h2>
        {canManage ? (
          // 넓은 폭: 한 행이 남는 높이를 채워 편집기는 늘어나고(stretch), 문제 패널은 위에 붙어 길면 자기 안에서 스크롤한다.
          // 좁은 폭: 위아래로 쌓여 내용만큼만 크고(flex-1 없음 — 남는 높이로 늘면 문제 패널 아래에 빈 띠가 생긴다) 편집기는 기본 최소 높이를 지켜 PANE 이 스크롤한다.
          // 넓은 폭: 남는 높이로 늘고 줄되 12rem(편집기 최소) 밑으로는 줄지 않는다 — 더 줄면 grid 가 넘쳐 PANE 아래 여백(p-4)이 스크롤 범위에서 빠진다.
          <div className="grid min-w-0 gap-3 @3xl:min-h-48 @3xl:flex-1 @3xl:grid-cols-[minmax(0,1fr)_minmax(14rem,30%)] @3xl:grid-rows-[minmax(0,1fr)]">
            {yamlEditorReady ? (<WorkflowYamlEditor
              // 넓은 폭은 남는 높이를 쓰되, 낮은 창·알림 줄로 남는 높이가 적어도 12rem 밑으로는 줄지 않게(그때는 PANE 이 스크롤)
              className="@3xl:min-h-48"
              yaml={yaml}
              editorRef={editorRef}
              problems={problems}
              onChange={editDraft}
              readOnly={editLocked}
            />) : <YamlEditorPlaceholder />}
            <WorkflowProblemsPanel
              problems={problems}
              checking={validation.pending}
              failed={validation.failed}
              onSelect={(problem) => withEditor((handle) => handle.goToProblem(problem))}
              onRetry={validation.retry}
              onAskFix={() => askWithPrompt([
                '다음 워크플로우 YAML의 검증 문제를 검토하고 고친 YAML을 제안해 주세요.',
                '워크플로우 YAML:',
                yaml,
                '서버 검증 결과:',
                JSON.stringify(problems, null, 2),
              ].join('\n'))}
            />
          </div>
        ) : (
          <PublishedWorkflow mode="yaml" published={published} hasVersion={activeVersionNo !== null} editor={editorRef} />
        )}
        </>)}
      </TabsContent>
      {/* 실행 보기는 세 칸이 칸마다 스크롤하므로(WP-2237) 패널 자체는 세로로 스크롤하지 않는다 — 감싸개가 남은 높이를 그대로 넘긴다. */}
      <TabsContent value="runs" forceMount hidden={view !== 'runs'} className="min-h-0 flex-1 overflow-hidden p-4">
        {view === 'runs' && (<>
        <h2 className="sr-only">실행</h2>
        {/* 진행 중 수는 목록 글자 탭(WorkflowRuns, byStatus)이 보인다. runningCount·runningFailed 는 versions 기반 폴백·실패 알림용. */}
        <div className="@container/runs h-full min-h-0">
          <WorkflowRuns workflowId={id} projectKey={project.key} activeVersionNo={activeVersionNo} canManage={canManage} canRecover={project.viewerIsMember} meId={user?.id ?? 0}
            runningCount={running} runningFailed={running === null && versions.isError} onRetryRunning={() => void versions.refetch()} />
        </div>
        </>)}
      </TabsContent>
      <TabsContent value="versions" forceMount hidden={view !== 'versions'} className={`${PANE} space-y-3`}>
        {view === 'versions' && (<>
        <h2 className="sr-only">게시 이력</h2>
        <WorkflowVersions
          id={id}
          versions={versions}
          canManage={canManage}
          busy={busy || conflict}
          expectedDraftUpdatedAt={expected}
          activeVersionNo={activeVersionNo}
          onMigrate={(fromVersionNo) => setMigrateFrom(fromVersionNo)}
          onRestore={(versionNo, expectedDraftUpdatedAt) => write.mutate({ type: 'restore', versionNo, expectedDraftUpdatedAt })}
        />
        </>)}
      </TabsContent>
      {/* 열 때마다 새로 마운트해 지난 검사 결과가 남지 않게 한다. */}
      {canManage && migrateFrom !== undefined && (
        <MigrateRunsDialog open onOpenChange={(open) => { if (!open) setMigrateFrom(undefined) }}
          workflowId={id} fromVersionNo={migrateFrom ?? null} toVersionNo={activeVersionNo ?? 0} />
      )}
      {/* 바닥 저장 줄(좁은 폭) — 되돌리기·초안 저장·게시 */}
      {showBottomBar && (
        <div data-testid="workflow-bottom-bar" data-workflow-chrome="" className="flex shrink-0 flex-wrap items-center gap-2 border-t bg-background p-2">
          <div className="ml-auto flex min-w-0 flex-wrap items-center justify-end gap-2">
            {draftActions}
            {publishControl}
          </div>
        </div>
      )}
      {canManage && (
        <PublishDialog
          open={publishConfirmation !== null}
          onOpenChange={(open) => { if (!open && !busy) setPublishConfirmation(null) }}
          // 게시 확인 창이 닫힌 뒤 포커스 복원(WP-2178) — 창은 연 게시 단추로 포커스를 돌려주지만, 좁은 폭에서는 게시가 끝나 변경이 없어지면
          // 바닥 줄(게시 단추)이 사라져 돌려줄 곳이 없다. 되돌리기와 같은 공용 훅이 갈 곳을 잃었을 때만 옮긴다.
          // 게시가 성공해 닫힌 때만 표지를 세운다 — 편집 중 Esc 로 닫은 뒤 표지가 남으면 나중에 편집이 다른 길로 끝날 때 초점이 끌려간다
          onCloseAutoFocus={() => {
            if (!publishSucceededRef.current) return
            publishSucceededRef.current = false
            draftActionFocus.markPending()
          }}
          canPublish={!conflict && !busy}
          publishing={busy}
          running={checkingRunCount ? null : running}
          runningLoadError={versions.isError && !versions.isFetching}
          onRetryRunning={() => void versions.refetch()}
          onPublish={() => {
            // 응답을 기다리는 동안 다시 눌러도 게시 요청은 하나만 간다 — 같은 내용의 버전이 둘 생기지 않게
            if (!publishConfirmation || publishInFlightRef.current) return
            publishInFlightRef.current = true
            write.mutate({ type: 'publish', confirmation: publishConfirmation, enable: activeVersionNo === null ? enableOnPublish : undefined })
          }}
          firstPublish={activeVersionNo === null}
          enableOnPublish={enableOnPublish}
          onEnableOnPublishChange={setEnableOnPublish}
        />
      )}
      {/* 이름 바꾸기·삭제 창은 머리 밖에 둔다 — 폭이 바뀌어 머리가 다시 그려져도 입력이 남는다(WP-3326) */}
      {canManage && (
        <RenameWorkflowDialog
          open={renameOpen}
          onOpenChange={setRenameOpen}
          name={detail.name}
          onRename={renameWorkflow}
          onCloseAutoFocus={restoreMenuFocus}
        />
      )}
      {canManage && (
        <WorkflowDeleteBlockedDialog
          open={deleteDialog === 'blocked'}
          onOpenChange={(open) => { if (!open) setDeleteDialog(null) }}
          name={detail.name}
          running={running ?? 0}
          onShowRuns={() => setView('runs')}
          onCloseAutoFocus={restoreMenuFocus}
        />
      )}
      {canManage && (
        <DeleteConfirmDialog
          entityName="워크플로우"
          itemName={detail.name}
          open={deleteDialog === 'checking' || deleteDialog === 'confirm'}
          onCloseAutoFocus={restoreMenuFocus}
          onOpenChange={(open) => { if (!open && !deleteWorkflow.isPending) setDeleteDialog(null) }}
          confirmDisabled={deleteDialog === 'checking'}
          pending={deleteWorkflow.isPending}
          onConfirm={() => deleteWorkflow.mutate()}
        />
      )}
    </Tabs>
  )
}

/** 그래프와 읽기 전용 YAML은 저장된 게시 버전에서 읽는다. */
function PublishedWorkflow({ published, hasVersion, mode, editor }: {
  published: ReturnType<typeof useWorkflowVersion>
  hasVersion: boolean
  mode: 'yaml' | 'graph'
  editor: React.Ref<WorkflowYamlEditorHandle>
}) {
  // WP-2565: 읽기 전용 YAML 편집기도 첫 페인트 뒤에 붙인다(이 컴포넌트는 해당 보기일 때만 마운트된다).
  // 그래프 보기에서는 편집기가 없으니 켜지 않는다 — 쓸모없는 프레임 대기와 다시 그리기를 막는다.
  const editorReady = useMountAfterPaint(mode === 'yaml')
  // 게시 버전 없는 자리는 로딩·오류가 아니라 빈 상태라 공용 4요소로 통일한다(WP-3114).
  if (!hasVersion) return (
    <EmptyState
      icon={History}
      title="아직 게시한 버전이 없습니다"
      description="게시 버전이 생기면 그래프와 YAML 이 여기에 보입니다."
      grouped
      testId="published-empty"
      className="gap-3 px-4 py-8"
    />
  )
  if (published.isPending) return <p className="text-sm text-muted-foreground">게시 버전을 불러오는 중…</p>
  if (!published.data) return (
    <p role="alert" className="text-sm">
      게시 버전을 불러오지 못했습니다. <Button variant="link" size="sm" onClick={() => void published.refetch()}>다시 불러오기</Button>
    </p>
  )
  // 그래프는 편집기와 같은 읽기 전용 캔버스(WP-2237) — 캔버스는 부모 높이를 채우므로 최소 높이를 준다.
  if (mode === 'graph') return <div className="h-full min-h-[24rem] rounded-md border"><WorkflowCanvas yaml={published.data.sourceYaml} ariaLabel="게시된 워크플로우 그래프" /></div>
  // 넓은 폭은 관리 화면 편집기와 같이 12rem 까지 줄 수 있게 한다(좁은 폭은 편집기 기본 최소 높이) — 두 보기의 최소 높이를 맞춘다.
  if (!editorReady) return <YamlEditorPlaceholder />
  return <WorkflowYamlEditor className="@3xl:min-h-48" yaml={published.data.sourceYaml} editorRef={editor} problems={NO_PROBLEMS} readOnly onChange={() => {}} />
}

/** YAML 편집기가 붙기 전 자리 — 편집기 틀과 같은 크기라 붙을 때 레이아웃이 움직이지 않는다(WP-2565). WorkflowYamlEditor.tsx 바깥 틀 클래스를 바꾸면 함께 바꾼다. */
function YamlEditorPlaceholder() {
  return <div data-testid="workflow-yaml-editor-placeholder" aria-hidden className="h-full min-h-[max(24rem,60svh)] min-w-0 rounded-md border border-input bg-background @3xl:min-h-48" />
}

/** 검증 결과 상태 — result 는 현재 편집의 결과, last 는 직전 성공 검증의 문제 */
type ValidationState = {
  /** stamp: 이 결과를 만든 때의 지정표 내용 — 지정이 바뀌면 같은 편집이어도 지난 결과로 본다(WP-2473) */
  result: { edit: DraftEdit; stamp: WorkflowAssignments | undefined; problems: WorkflowProblem[]; failed: boolean } | null
  last: WorkflowProblem[] | null
}
const NO_VALIDATION: ValidationState = { result: null, last: null }

/** 최근 입력만 지연 검증한다. 이전 요청은 취소하고 지난 진단은 입력 위에 남겨 두지 않는다. */
function useDraftValidation(
  projectId: number,
  workflowId: number,
  edit: DraftEdit | null,
  assignmentsStamp: WorkflowAssignments | undefined,
  /** 지정표 첫 응답을 기다리는 중 — 그동안은 검증하지 않고 pending 으로 둔다(지정표가 도착한 뒤 한 번만 검증) */
  assignmentsLoading: boolean,
) {
  // assignmentsStamp: 담당 지정이 바뀌면 YAML 이 같아도 서버 검사 결과가 달라지므로(WP-2473) 의존에 넣어 다시 검증한다.
  // result 는 비우지 않아 새 응답이 올 때까지 지난 결과를 목록에 유지하되(깜빡임 방지), 만든 때의 stamp 가 다르면
  // pending 으로 알려 배지·문제 목록을 「지난 결과」로 표시하고 고치기 단추를 끈다 — 이미 고친 문제를 다시 누르지 않게.
  // 검증 결과(result)와 이 세션에서 마지막으로 성공한 결과(last — 실패·다시 확인으로 result 가 바뀌어도 지우지 않는다, 검사 중 배지용)를 한 상태로 둔다
  const [state, setState] = useState<ValidationState>(NO_VALIDATION)
  const [attempt, setAttempt] = useState(0)
  // 되돌리기로 편집이 없어지면 버린 편집의 결과도 함께 지운다 — 다시 편집할 때 검사 중 배지가 옛 결과를 보이지 않게(렌더 중 상태 보정, 갱신 한 번)
  if (!edit && state !== NO_VALIDATION) setState(NO_VALIDATION)
  const { result, last: lastProblems } = state
  useEffect(() => {
    if (!edit || assignmentsLoading) return
    const controller = new AbortController()
    const timer = setTimeout(() => {
      void workflowApi.validate(projectId, workflowId, edit.yaml, controller.signal).then(
        ({ problems }) => { if (!controller.signal.aborted) { setState({ result: { edit, stamp: assignmentsStamp, problems, failed: false }, last: problems }) } },
        () => { if (!controller.signal.aborted) setState((prev) => ({ ...prev, result: { edit, stamp: assignmentsStamp, problems: NO_PROBLEMS, failed: true } })) },
      )
    }, VALIDATION_DELAY)

    return () => {
      clearTimeout(timer)
      controller.abort()
    }
  }, [projectId, workflowId, edit, attempt, assignmentsStamp, assignmentsLoading])

  const current = edit && result?.edit === edit ? result : null
  // 지금 지정표로 만든 결과인지 — 지정이 바뀐 뒤의 옛 결과는 실패든 성공이든 지난 결과로 본다(검사 중과 실패 안내가 함께 보이지 않게)
  const fresh = current !== null && current.stamp === assignmentsStamp
  return {
    problems: current?.problems ?? NO_PROBLEMS,
    /** 직전 성공 검증의 문제(검증 중 배지용) — 없으면 null */
    lastProblems,
    pending: edit !== null && (assignmentsLoading || !fresh),
    failed: fresh && current.failed,
    retry: () => {
      setState((prev) => ({ ...prev, result: null }))
      setAttempt((previous) => previous + 1)
    },
  }
}
