import { useIsMutating, useMutation, useQuery, useQueryClient } from '@tanstack/react-query'

import { client } from '@/api/client'
import { handleApiError } from '@/lib/api-error'
import type { ReassignScope } from '@/lib/workflow'

/** 프로젝트 탭과 목록에서 공유하는 워크플로우 요약. */
export interface WorkflowSummary {
  id: number
  name: string
  enabled: boolean
  activeVersionNo: number | null
  draftChanged: boolean
  /** 활성 게시본에 수동 시작 트리거가 있는지(WP-2182) — 이슈의 「워크플로우 시작」·담당 지정 시작 고르기는 true 인 정의만 보인다 */
  manualStart: boolean
  /** 활성 게시본에 담당 지정 트리거가 있는지(WP-2182) — 「담당을 지정하면 워크플로우가 시작돼요」 안내는 true 인 정의가 있을 때만 한다 */
  assignedStart: boolean
}

/** 편집기가 서버 진단을 가리킬 수 있도록 행·열은 1부터 센다. */
export interface WorkflowProblem {
  severity: 'ERROR' | 'WARNING'
  code: string
  message: string
  line: number
  column: number
  nodeKey: string | null
}

interface WorkflowActor {
  id: number
  username: string
  name: string
}

/** 초안과 지금 실행에 쓰는 게시 버전을 별도로 받는다. */
export interface WorkflowDetail {
  id: number
  projectId: number
  name: string
  enabled: boolean
  activeVersion: { no: number; createdAt: string; createdBy: WorkflowActor | null } | null
  draftYaml: string
  draftUpdatedAt: string
  draftProblems: WorkflowProblem[]
}

export interface WorkflowVersionSummary {
  versionNo: number
  createdAt: string
  createdBy: WorkflowActor | null
  activeRuns: number
}

/** 저장 모델에서 순서가 필요한 역할·노드·결과는 키를 가진 배열로 온다. */
export interface WorkflowModel {
  schema: string
  name?: string
  roles: { key: string; name?: string; memberUsernames: string[] }[]
  shared: { key: string; text: string }[]
  nodes: WorkflowModelNode[]
  start: WorkflowCondition[]
  layout: { key: string; x: number; y: number }[]
}

/**
 * decision·start 조건(서버 WorkflowModel.Condition). 역할 조건이면 assigneeRole, context 조건이면 contextKey·op·equalsValue.
 * op 는 비교 종류(WP-2181) — 서버 enum 이름 그대로 오고 역할 조건이면 null. equalsValue 는 비교 값(EMPTY 면 불리언).
 */
interface WorkflowCondition {
  assigneeRole?: string | null
  contextKey?: string | null
  op?: 'EQUALS' | 'CONTAINS' | 'GTE' | 'LTE' | 'GT' | 'LT' | 'EMPTY' | null
  equalsValue?: string | number | boolean | null
  to: string
}

export interface WorkflowModelNode {
  key: string
  type: string
  name?: string
  roleKey?: string
  instructions?: string
  use: string[]
  requires: string[]
  /** options 는 유형 「선택」(choice)의 항목(WP-2181) — 적지 않았으면 null */
  outputs: { key: string; type: string; required: boolean; name?: string; options?: string[] | null }[]
  outcomes: { key: string; name?: string; to: string; assignTo?: string; requireComment: boolean; review?: string }[]
  conditions: WorkflowCondition[]
  defaultTo?: string
  maxVisits?: number
  timeout?: { after: string; then?: string }
  onError?: { to: string; assignTo?: string }
  returnTo?: string
  /** 되돌릴 수 없는 단계(WP-2246) — 이미 지난 뒤 앞으로 옮기면 확인을 받는다. */
  irreversible?: boolean
  /** 역할 없이 노드에 사람을 직접 지정(assign: direct)한 노드 — 서버 모델 JSON 은 참일 때만 싣는다(WP-2697) */
  assignDirect?: boolean
}

/**
 * 「담당 바꾸기」를 보일 노드인지 — 옛 규칙(WP-2697): 역할이 있거나 노드에 직접 지정한 노드.
 * 왜: 이제는 서버 view 의 reassignScope 가 기준이고(WP-2698 — 역할·직접 지정 없는 노드도 ANY 로 열림), 이 함수는 그 칸이 없는 옛 서버 응답의 되돌아갈 규칙으로만 쓴다(reassignScopeOf).
 */
export function isReassignableNode(node: { roleKey?: string | null; assignDirect?: boolean } | null | undefined): boolean {
  return node != null && (node.roleKey != null || node.assignDirect === true)
}

/**
 * 담당 바꾸기 범위 판정(WP-2698) — 서버 view 의 reassignScope 가 있으면(null 포함) 그대로 따르고, 칸이 없는 옛 서버 응답일 때만 옛 규칙(isReassignableNode)으로 되돌아간다.
 * 왜: 서버 null 은 「바꿀 수 없다」는 판정이라 옛 규칙으로 되살리면 안 된다. 옛 규칙은 역할이 있으면 ROLE, 직접 지정이면 DIRECT.
 */
export function reassignScopeOf(
  viewScope: ReassignScope | null | undefined,
  node: { roleKey?: string | null; assignDirect?: boolean } | null | undefined,
): ReassignScope | null {
  if (viewScope !== undefined) return viewScope
  if (!isReassignableNode(node)) return null
  return node?.roleKey != null ? 'ROLE' : 'DIRECT'
}

export interface WorkflowVersionDetail {
  versionNo: number
  sourceYaml: string
  model: WorkflowModel
}

interface WorkflowValidationResult {
  problems: WorkflowProblem[]
}

interface SaveDraftResult extends WorkflowValidationResult {
  draftUpdatedAt: string
}

interface PublishResult {
  versionNo: number
  runningRunsOnOlderVersions: number
}

/** 지정표의 사람 한 명 — active=false 는 프로젝트를 나간 사람(WP-2231). */
export interface AssignmentUser {
  id: number
  username: string
  name: string
  active: boolean
}

/** 지정표 한 줄 — 역할 또는 직접 지정 노드. unused 는 쓰이지 않는 항목. */
export interface AssignmentEntry {
  key: string
  name: string | null
  users: AssignmentUser[]
  unused: boolean
}

/** 지정표 조회 응답 — warnings 는 서버가 낸 경고. */
export interface WorkflowAssignments {
  roles: AssignmentEntry[]
  nodes: AssignmentEntry[]
  warnings: { kind: string; key: string; message: string }[]
}

export type AssignmentKind = 'ROLE' | 'NODE'

/** 조회·저장·복원에서 같은 캐시를 쓰기 위한 키. */
export const workflowKeys = {
  list: (projectId: number | undefined) => ['workflows', 'project', projectId] as const,
  detail: (id: number | undefined) => ['workflows', 'detail', id] as const,
  versions: (id: number) => [...workflowKeys.detail(id), 'versions'] as const,
  version: (id: number, no: number | null) => [...workflowKeys.versions(id), no] as const,
  assignments: (id: number) => [...workflowKeys.detail(id), 'assignments'] as const,
  /** 지정 저장 변이 키 — 어느 화면의 저장이든 useIsMutating 으로 함께 센다 */
  assignmentUpdate: (id: number) => [...workflowKeys.detail(id), 'assignments', 'update'] as const,
}

/** 목록은 레이아웃에서 한 번 읽어 탭 가시성과 본문에 함께 쓴다. */
export function useProjectWorkflows(projectId: number | undefined) {
  return useQuery({
    queryKey: workflowKeys.list(projectId),
    queryFn: ({ signal }) =>
      client.get<WorkflowSummary[]>(`/projects/${projectId}/workflows`, { signal }).then((r) => r.data),
    enabled: projectId != null,
  })
}

/** 선택한 정의의 현재 게시 버전과 초안. */
export function useWorkflow(id: number | undefined) {
  return useQuery({
    queryKey: workflowKeys.detail(id),
    queryFn: ({ signal }) => client.get<WorkflowDetail>(`/workflows/${id}`, { signal }).then((r) => r.data),
    enabled: id != null,
  })
}

/** 워크플로우 담당 지정표(WP-2231) — 초안·게시와 무관하게 바로 반영되는 서버 상태. */
export function useWorkflowAssignments(id: number | undefined) {
  return useQuery({
    queryKey: workflowKeys.assignments(id ?? 0),
    queryFn: ({ signal }) => client.get<WorkflowAssignments>(`/workflows/${id}/assignments`, { signal }).then((r) => r.data),
    enabled: id != null,
  })
}

/** 지정 한 줄 저장 요청 — expectedUserIds 는 화면이 본 담당(나간 사람 포함). 그사이 바뀌었으면 서버가 409 로 거절한다(WP-3639). */
export interface UpdateAssignmentBody {
  kind: AssignmentKind
  key: string
  userIds: number[]
  expectedUserIds: number[]
}

/**
 * 지정 한 줄 저장 — 성공하면 응답(전체 지정표)을 캐시에 넣고, 서버가 거절(4xx 등)하면 메시지를 보인 뒤
 * 지정표를 다시 받아 서버 상태로 되돌린다. 409(그사이 담당이 바뀜, WP-3639)도 이 길로 알리고 되돌린다. 호출부는 mutateAsync 로 성공 여부를 안다(오류는 다시 던져진다).
 */
export function useUpdateAssignment(id: number) {
  const qc = useQueryClient()
  return useMutation({
    mutationKey: workflowKeys.assignmentUpdate(id),
    mutationFn: (body: UpdateAssignmentBody) => workflowApi.updateAssignments(id, body),
    onSuccess: async (data) => {
      // 저장 전·저장 중에 시작한 조회를 거둔다 — 저장 전 값이 늦게 와 저장 결과를 덮으면, 다음 저장이 낡은 담당을 기준으로 보내 409 가 난다(WP-3639)
      await qc.cancelQueries({ queryKey: workflowKeys.assignments(id) })
      qc.setQueryData(workflowKeys.assignments(id), data)
      // 담당 지정 변화는 서버의 「담당 지정 없음」 검사 결과(상세의 draftProblems)를 바꾼다(WP-2473) — 상세를 다시 받아 문제 목록·배지를 갱신.
      // exact: 같은 접두의 지정표·버전 쿼리까지 건드리지 않는다. 반환하지 않아 저장 성공 판정이 상세 재조회를 기다리지 않는다.
      void qc.invalidateQueries({ queryKey: workflowKeys.detail(id), exact: true })
    },
    onError: (error) => {
      handleApiError(error, '지정을 저장하지 못했습니다')
      return qc.invalidateQueries({ queryKey: workflowKeys.assignments(id) })
    },
  })
}

/**
 * 지정표를 다시 읽는다 — 새로 받은 지정표만 돌려주고, 실패했거나 도중에 거둬졌으면 undefined.
 * 거둔 조회는 오류 없이 옛 값으로 되돌아가므로, 값이 새로 들어왔는지를 받은 횟수로 가린다(WP-3639).
 */
export function useRefreshAssignments(id: number): () => Promise<WorkflowAssignments | undefined> {
  const qc = useQueryClient()
  return async () => {
    const queryKey = workflowKeys.assignments(id)
    const received = () => qc.getQueryState<WorkflowAssignments>(queryKey)?.dataUpdateCount ?? 0
    const before = received()
    await qc.refetchQueries({ queryKey, exact: true })
    const state = qc.getQueryState<WorkflowAssignments>(queryKey)
    return state?.status === 'success' && received() > before ? state.data : undefined
  }
}

/**
 * 지정표 읽기와 저장 여러 번을 한 작업으로 돌린다 — 지정 저장과 같은 키(접두)라, 시작부터 끝까지 useIsAssignmentSaving 이 참이 되어
 * 다른 줄·다른 화면의 지정 편집도 꺼진다(WP-3639).
 */
export function useAssignmentTask(id: number) {
  return useMutation({
    mutationKey: [...workflowKeys.assignmentUpdate(id), 'task'],
    mutationFn: (task: () => Promise<void>) => task(),
  })
}

/** 어느 화면의 지정 저장·옮기기든 도는 중인가 — 낡은 지정표로 겹쳐 저장하지 않게 고르기·옮기기를 끌 때 쓴다. */
export function useIsAssignmentSaving(id: number): boolean {
  return useIsMutating({ mutationKey: workflowKeys.assignmentUpdate(id) }) > 0
}

/**
 * 비교와 실행 수를 읽는 게시 버전 목록.
 * `pollMs` 를 주면 그 간격으로, 그리고 창으로 돌아올 때도 다시 읽는다 — 실행이 끝나기를 기다리는 화면이 켠다(WP-3326).
 */
export function useWorkflowVersions(id: number, enabled = true, pollMs?: number) {
  return useQuery({
    queryKey: workflowKeys.versions(id),
    queryFn: ({ signal }) => client.get<WorkflowVersionSummary[]>(`/workflows/${id}/versions`, { signal }).then((r) => r.data),
    enabled,
    ...(pollMs ? { refetchInterval: pollMs, refetchOnWindowFocus: 'always' as const } : {}),
  })
}

/** 게시 버전의 원문과 모델은 불변이므로 재조회 없이 쓴다. */
export function useWorkflowVersion(id: number, no: number | null) {
  return useQuery({
    queryKey: workflowKeys.version(id, no),
    queryFn: ({ signal }) => client.get<WorkflowVersionDetail>(`/workflows/${id}/versions/${no}`, { signal }).then((r) => r.data),
    enabled: no != null,
    staleTime: Infinity,
  })
}

/** 옮길 수 없는 까닭 한 줄(WP-2490) — nodeKey·label 은 노드와 무관한 까닭이면 null. */
export interface MigrationReason {
  code: string
  nodeKey: string | null
  label: string | null
  message: string
}

/** 실행 옮기기 결과의 실행 한 건 — 옮긴(또는 옮길 수 있는) 실행과 거절된 실행이 같은 모양이다. */
export interface MigrateRunsItem {
  runId: number
  issueKey: string
  title: string
  currentNode: string
  currentNodeName: string
  fromVersionNo: number
  toVersionNo: number
  reasons: MigrationReason[]
}

/** 진행 중 실행 일괄 옮기기 결과 — dryRun 이면 실제로는 옮기지 않고 결과만 미리 본다. remaining 은 이번에 처리하지 못한 남은 수. */
export interface MigrateRunsResult {
  toVersionNo: number
  dryRun: boolean
  migrated: MigrateRunsItem[]
  rejected: MigrateRunsItem[]
  remaining: number
}

/** 정의 API 쓰기와 저장 없는 검증. 초안을 기준으로 쓰는 세 요청은 모두 편집 기준 시각을 함께 보낸다. */
export const workflowApi = {
  get: (id: number) => client.get<WorkflowDetail>(`/workflows/${id}`).then((r) => r.data),
  create: (projectId: number, name: string, yaml: string) =>
    client.post<WorkflowDetail>(`/projects/${projectId}/workflows`, { name, yaml }).then((r) => r.data),
  validate: (projectId: number, workflowId: number, yaml: string, signal: AbortSignal) =>
    client.post<WorkflowValidationResult>('/workflows/validate', { projectId, workflowId, yaml }, { signal }).then((r) => r.data),
  saveDraft: (id: number, yaml: string, expectedDraftUpdatedAt: string) =>
    client.put<SaveDraftResult>(`/workflows/${id}/draft`, { yaml, expectedDraftUpdatedAt }).then((r) => r.data),
  /**
   * 게시 — enable 은 첫 게시에서만 보낸다(undefined 면 JSON 에서 빠져 서버가 켜기를 건드리지 않는다).
   * expectedActiveVersionNo 는 게시 확인 창을 열 때 본 활성 버전 번호(0 = 활성 버전 없음)로, 서버가 다르면 409 WORKFLOW_PUBLISH_CONFLICT 로 거절해 중복 게시를 막는다(WP-3071).
   */
  publish: (id: number, expectedDraftUpdatedAt: string, enable?: boolean, expectedActiveVersionNo?: number) =>
    client.post<PublishResult>(`/workflows/${id}/publish`, { expectedDraftUpdatedAt, enable, expectedActiveVersionNo }).then((r) => r.data),
  /** 사용 켜기·끄기(과 이름 바꾸기) — 켤 때 다른 워크플로우와 시작 조건이 겹치면 409 WORKFLOW_START_CONDITION_OVERLAP. */
  update: (id: number, body: { enabled?: boolean; name?: string }) =>
    client.patch<WorkflowDetail>(`/workflows/${id}`, body).then((r) => r.data),
  /** 워크플로우 삭제(숨김) — 진행 중 실행이 있으면 409 WORKFLOW_HAS_ACTIVE_RUNS(본문 code 로 구분). */
  delete: (id: number) => client.delete(`/workflows/${id}`).then(() => undefined),
  /** 지정 한 줄을 통째로 바꾼다 — userIds 는 활성 구성원만(아니면 400 WORKFLOW_ASSIGNMENT_INVALID). */
  updateAssignments: (id: number, body: UpdateAssignmentBody) =>
    client.put<WorkflowAssignments>(`/workflows/${id}/assignments`, body).then((r) => r.data),
  restoreDraft: (id: number, no: number, expectedDraftUpdatedAt: string) =>
    client.post<WorkflowDetail>(`/workflows/${id}/versions/${no}/restore-draft`, { expectedDraftUpdatedAt }).then((r) => r.data),
  /** 진행 중 실행을 최신 게시 버전으로 옮긴다 — fromVersionNo 를 비우면 모든 옛 버전 실행, dryRun 이면 미리 보기만. */
  migrateRuns: (id: number, body: { fromVersionNo?: number | null; dryRun: boolean }) =>
    client.post<MigrateRunsResult>(`/workflows/${id}/runs/migrate`, body).then((r) => r.data),
}
