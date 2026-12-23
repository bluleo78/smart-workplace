// CodeMirror 편집기를 띄우는 테스트만 happy-dom 의 selectionchange 보정을 받는다(부수 효과 import)
import './codemirrorSelectionchange'

import { EditorView } from '@codemirror/view'
import { type QueryClient, useQueryClient } from '@tanstack/react-query'
import { act, screen } from '@testing-library/react'
import { http, HttpResponse, type RequestHandler } from 'msw'
import { type ReactNode, useEffect } from 'react'
import { Link, Navigate, Route, Routes, useLocation } from 'react-router-dom'
import { afterEach, beforeEach, vi } from 'vitest'

import { AIAssistantProvider, useAssistant } from '@/components/ai/AIAssistantContext'
import { projectKeys } from '@/hooks/queries/useProjects'
import { clearWorkflowDraftSessions } from '@/lib/workflowDraftSessions'
import { workflowKeys } from '@/lib/workflows'
import { ProjectTabsLayout } from '@/pages/projects/tabs/ProjectTabsLayout'
import WorkflowTab from '@/pages/projects/workflow/WorkflowTab'
import { server } from '@/test/msw/server'
import { renderWithProviders } from '@/test/renderWithProviders'

const base = '/api/v1'
export const draftTime = '2026-11-22T10:00:00Z'
export const nextDraftTime = '2026-11-22T10:00:01Z'
export const originalYaml = 'name: 정리\nnodes:\n  review: {}'
export const olderYaml = 'name: 초안\nnodes:\n  check: {}'
export const workflowProblem = {
  severity: 'ERROR', code: 'INVALID_NODE', message: '노드를 확인하세요.', line: 3, column: 3, nodeKey: 'review',
}

// 화면 회귀 테스트는 앱의 세션 초안 저장소를 공유하지 않도록 각 테스트 앞뒤로 비운다.
beforeEach(() => {
  clearWorkflowDraftSessions()
  window.sessionStorage.clear()
})
afterEach(() => {
  clearWorkflowDraftSessions()
  window.sessionStorage.clear()
})

/** 실행 전인 실제 서버처럼 활성 버전과 초안을 따로 유지하는 기본 응답. */
export const workflowDetail = {
  id: 42, projectId: 7, name: '작업 정리', enabled: false,
  activeVersion: { no: 2, createdAt: draftTime, createdBy: null },
  draftYaml: originalYaml, draftUpdatedAt: draftTime, draftProblems: [],
}

/** 편집기와 탭 레이아웃을 같은 네트워크 계약으로 띄운다. */
export function renderWorkflow({ manager = true, empty = false, enterTab = true, personal = false, multiple = false, search = '', handlers = [] }: {
  manager?: boolean; empty?: boolean; enterTab?: boolean; personal?: boolean; multiple?: boolean; search?: string
  /** 기본 목 위에 덧씌울 핸들러 — 그리기 전에 등록돼 첫 요청부터 이 응답을 받는다(WP-2473 리뷰 후속).
   * 앞에서 `server.use` 로 등록하면 기본 목에 덮이므로 기본 목과 같은 주소는 여기로 넘긴다(WP-3376) */
  handlers?: RequestHandler[]
} = {}) {
  const summary = { id: 42, name: '작업 정리', enabled: false, activeVersionNo: 2, draftChanged: false }
  const summaries = multiple ? [summary, { ...summary, id: 43, name: '다른 워크플로우', activeVersionNo: null }] : [summary]
  let currentSummaries = empty ? [] : summaries
  const getSummaries = vi.fn(() => HttpResponse.json(currentSummaries))
  let canManage = manager
  let viewerRole: 'OWNER' | 'MEMBER' | undefined = 'MEMBER'
  if (manager) viewerRole = 'OWNER'
  if (personal) viewerRole = undefined
  server.use(
    http.get(base + '/projects/WP', () => HttpResponse.json({
      id: 7, key: 'WP', name: '업무', type: personal ? 'PERSONAL' : 'TEAM', ownerId: canManage ? 1 : 2,
      viewerIsMember: true, viewerRole: canManage ? viewerRole : 'MEMBER',
    })),
    // 워크플로우 서랍 「역할」 절이 구성원 이름을 읽는다(WP-2180) — 기본은 빈 목록.
    http.get(base + '/projects/WP/members', () => HttpResponse.json([])),
    // 서랍 「역할」 절이 읽는 담당 지정표(WP-2261) — 기본은 빈 지정표.
    http.get(base + '/workflows/:id/assignments', () => HttpResponse.json({ roles: [], nodes: [], warnings: [] })),
    http.get(base + '/wiki/project-spaces/WP', () => new HttpResponse(null, { status: 404 })),
    http.get(base + '/projects/7/workflows', getSummaries),
    http.get(base + '/workflows/42', () => HttpResponse.json(workflowDetail)),
    http.get(base + '/workflows/43', () => HttpResponse.json({
      ...workflowDetail, id: 43, name: '다른 워크플로우', activeVersion: null, draftYaml: 'name: 다른 초안',
    })),
    // 실행 목록 머리의 글자 탭 숫자(WP-2157) — 기본은 모두 0.
    http.get(base + '/workflows/:id/run-counts', () => HttpResponse.json({ counts: {}, byStatus: { RUNNING: 0, WAITING: 0, SUSPENDED: 0, COMPLETED: 0, CANCELED: 0 } })),
    http.get(base + '/workflows/42/versions', () => HttpResponse.json([
      { versionNo: 2, createdAt: draftTime, createdBy: null, activeRuns: 3 },
      { versionNo: 1, createdAt: '2026-11-21T10:00:00Z', createdBy: null, activeRuns: 1 },
    ])),
    http.get(base + '/workflows/42/versions/2', () => HttpResponse.json({
      versionNo: 2, sourceYaml: originalYaml,
      model: { nodes: [{ key: 'review', type: 'human_task', name: '살펴보기' }] },
    })),
    http.get(base + '/workflows/42/versions/1', () => HttpResponse.json({
      versionNo: 1, sourceYaml: olderYaml,
      model: { nodes: [{ key: 'check', type: 'agent_task', name: '확인' }] },
    })),
  )
  server.use(...handlers)
  // 기본 보기는 그래프(WP-2090) — 대부분의 테스트가 YAML 편집기를 바로 쓰므로 주소를 지정하지 않으면 ?view=yaml 로 연다.
  const target = enterTab ? '/projects/WP/workflow' + (search || '?view=yaml') : '/projects/WP/overview'
  /** 어시스턴트가 실제로 받은 작성 대기 문구를 검증한다. */
  function PromptProbe() {
    const { promptSeed } = useAssistant()
    return <output hidden data-testid="assistant-prompt">{promptSeed?.text}</output>
  }

  /** 현재 주소의 검색 문자열 — 보기 전환이 `?view=` 를 쓰는지 본다. */
  function LocationProbe() {
    return <output hidden data-testid="location-search">{useLocation().search}</output>
  }

  let queryClient: QueryClient
  function TestShell({ children }: { children: ReactNode }) {
    const client = useQueryClient()
    useEffect(() => { queryClient = client }, [client])
    return <AIAssistantProvider hotkeysEnabled={false}>{children}<PromptProbe /><LocationProbe /></AIAssistantProvider>
  }

  renderWithProviders(
    <TestShell><Routes>
      <Route path="/" element={<Navigate to={target} replace />} />
      <Route path="/projects/:key" element={<ProjectTabsLayout />}>
        <Route path="overview" element={<p>개요 본문 <Link to="/projects/WP/workflow?view=yaml">워크플로우로 돌아가기</Link></p>} />
        <Route path="workflow" element={<WorkflowTab />} />
      </Route>
    </Routes></TestShell>,
  )
  return {
    getSummaries,
    /** 현재 주소의 검색 문자열 */
    search: () => document.querySelector('[data-testid="location-search"]')?.textContent ?? '',
    setSummaries: (next: typeof summaries) => { currentSummaries = next },
    setManager: (next: boolean) => { canManage = next },
    refreshWorkflow: () => queryClient.invalidateQueries({ queryKey: workflowKeys.detail(42), exact: true }),
    /** 게시 버전 목록(진행 중 실행 수)을 다시 읽게 한다 */
    refreshVersions: () => queryClient.invalidateQueries({ queryKey: workflowKeys.versions(42), exact: true }),
    refreshSummaries: () => queryClient.invalidateQueries({ queryKey: workflowKeys.list(7), exact: true }),
    refreshProject: () => queryClient.invalidateQueries({ queryKey: projectKeys.detail('WP'), exact: true }),
  }
}

/** 워크플로우 YAML 편집기의 편집 영역(CodeMirror contentDOM, role textbox) — 나타날 때까지 기다린다. */
export function workflowYamlBox(): Promise<HTMLElement> {
  return screen.findByRole('textbox', { name: '워크플로우 YAML' })
}

/** 편집 영역 요소에서 CodeMirror 뷰를 찾는다 — 없으면 테스트를 실패시킨다. */
function workflowYamlView(box: HTMLElement): EditorView {
  const view = EditorView.findFromDOM(box)
  if (!view) throw new Error('워크플로우 YAML 편집기 뷰를 찾지 못했다')
  return view
}

/**
 * 편집기 문서를 통째로 사용자 입력으로 바꾼다(WP-2548) — jsdom 에는 contenteditable 입력 처리가 없어 키 입력 대신
 * 사용자 입력 표시(userEvent 'input.type')를 단 트랜잭션을 보낸다. 읽기 전용이면 CM 이 트랜잭션을 거절하지 않으므로
 * 실제 화면의 입력 차단과 같게 아무것도 하지 않는다.
 */
export async function typeWorkflowYaml(text: string): Promise<void> {
  const view = workflowYamlView(await workflowYamlBox())
  if (view.state.readOnly) return
  act(() => {
    view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: text }, userEvent: 'input.type' })
  })
}

/** 마운트된 워크플로우 YAML 편집기의 커서 위치(옛 textarea 의 selectionStart 자리). */
export function readWorkflowYamlCursor(): number {
  return workflowYamlView(screen.getByRole('textbox', { name: '워크플로우 YAML' })).state.selection.main.head
}

/** 마운트된 워크플로우 YAML 편집기의 문서 글자(옛 textarea 의 value 자리). */
export function readWorkflowYaml(): string {
  return workflowYamlView(screen.getByRole('textbox', { name: '워크플로우 YAML' })).state.doc.toString()
}
