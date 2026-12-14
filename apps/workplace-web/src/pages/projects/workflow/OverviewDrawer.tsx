import { useDeferredValue } from 'react'

import type { WorkflowProblem } from '@/lib/workflows'

import type { GraphProblems } from './drawerModel'
import { DrawerShell } from './DrawerShell'
import type { WorkflowGraph } from './graphYaml'
import { ProblemsSection } from './ProblemsSection'
import { RolesSection } from './RolesSection'
import { WorkflowDrawerHeader } from './WorkflowDrawerHeader'

/**
 * 워크플로우 서랍(WP-2180) — 빈 캔버스나 탭 머리 검사 배지(그래프 보기)를 누르면 연다.
 * 머리 = 워크플로우 이름(바꾸기)·⋯ 메뉴(삭제), 본문 = 「문제」 절(있을 때만) + 「역할」 절(편집).
 * 예전 탭(검사 결과·역할·공통 지시)은 없앴다 — 한 화면에서 문제와 역할을 함께 본다.
 * 접근 이름(label)은 「워크플로우 개요」 를 유지한다.
 */
export function OverviewDrawer({ yaml, graph, problems, readOnly, workflowName, projectKey, workflowId, savedYaml, onChange, onRename, onDelete, onSelectProblem, onAddAskPath, onClose, narrow, shellRef }: {
  yaml: string
  /** 부모가 이미 파싱한 그래프 — 문제 줄의 노드 이름을 읽는다 */
  graph: WorkflowGraph
  problems: GraphProblems
  readOnly: boolean
  workflowName: string
  projectKey: string
  /** 담당 지정표 조회·저장용 정의 id */
  workflowId: number
  /** 서버에 저장된 초안 YAML — 지정 가능한 역할 판정(WP-2261) */
  savedYaml: string | undefined
  /** 역할 편집이 만든 새 YAML — 초안 변경으로 잡힌다 */
  onChange: (yaml: string) => void
  onRename: (name: string) => Promise<void>
  onDelete: () => void
  onSelectProblem: (problem: WorkflowProblem) => void
  onAddAskPath: (nodeKey: string) => void
  onClose: () => void
  /** 좁은 폭이면 아래 시트로 그린다(WP-2178) */
  narrow: boolean
  /** 서랍 요소를 위로 알린다(DrawerShell shellRef) */
  shellRef?: (element: HTMLElement | null) => void
}) {
  // 편집기 readOnly(저장 중·로그아웃)에 더해 부모의 판정(충돌 포함)도 따른다 — 헤더 배지와 같게
  const sectionReadOnly = readOnly || problems.readOnly === true
  // 「역할」 절은 서랍 틀·문제 절이 그려진 다음 렌더에 마운트한다(WP-2812) — 열기 클릭 이벤트 안 렌더를 줄여 첫 열기 응답을 짧게 한다.
  // 초기값(false)으로 첫 렌더를 그린 뒤 React 가 true 로 한 번 더 그린다(RolesSection 은 첫 렌더가 무겁다).
  const rolesReady = useDeferredValue(true, false)
  return (
    <DrawerShell
      label="워크플로우 개요"
      narrow={narrow}
      shellRef={shellRef}
      heading={<WorkflowDrawerHeader name={workflowName} readOnly={readOnly} narrow={narrow} onRename={onRename} onDelete={onDelete} />}
      onClose={onClose}
    >
      <ProblemsSection problems={problems} graph={graph} readOnly={sectionReadOnly} yaml={yaml} savedYaml={savedYaml} workflowId={workflowId} projectKey={projectKey} onChange={onChange} onSelectProblem={onSelectProblem} onAddAskPath={onAddAskPath} />
      {rolesReady && <RolesSection yaml={yaml} graph={graph} problems={problems.problems} savedYaml={savedYaml} workflowId={workflowId} readOnly={readOnly} projectKey={projectKey} onChange={onChange} />}
    </DrawerShell>
  )
}
