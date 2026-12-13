// 워크플로우 그래프 재렌더 횟수(WP-2805) — 노드가 많은 그래프를 처음 열 때 모든 노드·선이 4번씩 다시 그려져 메인 스레드가 길게 멈췄다.
// 같은 값이 새 배열·새 함수로 다시 내려오거나(부모 재렌더) 비동기 응답이 같은 값으로 도착해도 노드·선이 다시 그려지지 않고,
// 값이 바뀐 노드만 갱신되는지 센다. 노드 카드가 그려질 때마다 부르는 nodeActorLabel 을 노드 키별로 세어 「카드 렌더 횟수」로 쓴다.
import { act, screen } from '@testing-library/react'
import { http, HttpResponse } from 'msw'
import { useMemo } from 'react'
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

import type { WorkflowProblem } from '@/lib/workflows'
import { server } from '@/test/msw/server'
import { renderWithProviders } from '@/test/renderWithProviders'

import type { DrawerState, GraphProblems } from './drawerModel'
import { parseWorkflowGraph } from './graphYaml'
import { WorkflowGraphEditor } from './WorkflowGraphEditor'

// 서랍의 「역할」 절이 읽는 데이터 — 이 파일의 관심 밖이라 편집기 테스트와 같이 비운다
vi.mock('@/hooks/queries/useProjectMembers', () => ({ useProjectMembers: () => ({ data: [] }) }))
vi.mock('@/hooks/queries/useIssueTypes', () => ({ useIssueTypes: () => ({ data: [] }) }))
vi.mock('@/hooks/queries/useLabels', () => ({ useLabels: () => ({ data: [] }) }))
vi.mock('@/hooks/queries/useProjectStatuses', () => ({ useProjectStatusList: () => [] }))

// 카드 렌더 횟수 — NodeCard 가 그려질 때마다 nodeActorLabel(node, ...) 을 한 번 부른다. 노드 키별로 센다.
const renders = vi.hoisted(() => ({ cards: new Map<string, number>(), edges: 0 }))
vi.mock('./graphA11y', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./graphA11y')>()
  return {
    ...actual,
    nodeActorLabel: (...args: Parameters<typeof actual.nodeActorLabel>) => {
      const key = args[0].key
      renders.cards.set(key, (renders.cards.get(key) ?? 0) + 1)
      return actual.nodeActorLabel(...args)
    },
  }
})
// 선 렌더 횟수 — RoutedEdge 가 그려질 때마다 BaseEdge 를 한 번 그린다
vi.mock('@xyflow/react', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@xyflow/react')>()
  return {
    ...actual,
    BaseEdge: (props: React.ComponentProps<typeof actual.BaseEdge>) => {
      renders.edges += 1
      return <actual.BaseEdge {...props} />
    },
  }
})

beforeAll(() => {
  // jsdom 에는 ReactFlow 가 쓰는 DOMMatrixReadOnly 가 없다(ResizeObserver 는 setup.ts 가 깐다)
  vi.stubGlobal('DOMMatrixReadOnly', class { m22 = 1 })
})
beforeEach(() => {
  renders.cards.clear()
  renders.edges = 0
  server.use(http.get('/api/v1/workflows/42/assignments', () => HttpResponse.json({ roles: [], nodes: [], warnings: [] })))
})

const COUNT = 30
const KEYS = Array.from({ length: COUNT }, (_, i) => `n${i + 1}`)

/** 시작 → n1 → … → n30 → 끝 으로 이어지는 30노드 체인 */
const CHAIN_YAML = [
  'schema: genia/workflow@1',
  'name: 긴 흐름',
  'roles:',
  '  lead: { name: 팀장 }',
  'nodes:',
  '  start: { type: start }',
  ...KEYS.flatMap((key, i) => [
    `  ${key}:`,
    '    type: agent_task',
    `    name: 단계 ${i + 1}`,
    '    role: lead',
    '    outcomes:',
    `      done: { to: ${i + 1 < COUNT ? KEYS[i + 1] : 'finish'} }`,
  ]),
  '  finish: { type: end }',
  'start:',
  `  - { when: { assigneeRole: lead }, to: ${KEYS[0]} }`,
  '',
].join('\n')

function problemOf(nodeKey: string, severity: 'ERROR' | 'WARNING' = 'ERROR'): WorkflowProblem {
  return { severity, code: 'NODE_PROBLEM', message: `${nodeKey} 문제`, line: 1, column: 1, nodeKey }
}

/** 부모가 렌더할 때마다 새 problems 배열·새 onChange·새 묶음 객체를 내려 주는 상황(WorkflowTab)을 흉내 낸다 */
function Editor({ problems, drawer }: { problems: WorkflowProblem[]; drawer: DrawerState }) {
  const parsed = useMemo(() => parseWorkflowGraph(CHAIN_YAML), [])
  // 일부러 매 렌더 새로 만든다 — 내용이 같으면 노드·선이 다시 그려지지 않아야 한다
  const graphProblems: GraphProblems = { problems: [...problems], checking: false, failed: false, stale: false, onRetry: () => {} }
  return (
    <div style={{ width: 1000, height: 600 }}>
      <WorkflowGraphEditor
        yaml={CHAIN_YAML}
        parsed={parsed}
        readOnly={false}
        onChange={() => {}}
        onOpenYaml={() => {}}
        drawer={drawer}
        onDrawerChange={() => {}}
        problems={graphProblems}
        workflowId={42}
        savedYaml={CHAIN_YAML}
        workflowName="긴 흐름"
        projectKey="WP"
        onRenameWorkflow={async () => {}}
        onDeleteWorkflow={() => {}}
      />
    </div>
  )
}

/** ms 만큼 기다리며 대기 중인 렌더·응답이 반영되게 한다 */
const flush = (ms: number) => act(async () => { await new Promise((resolve) => setTimeout(resolve, ms)) })

/** 처음 그린 뒤 비동기 응답(지정표)까지 가라앉힌 다음 지금까지의 횟수를 비운다 — 이후 늘어난 횟수만 본다 */
async function settle() {
  await screen.findByText('단계 30')
  // 지정표 응답이 도착해 반영될 시간을 준다
  await flush(100)
}
const cardCount = (key: string) => renders.cards.get(key) ?? 0
function snapshot() {
  return { cards: new Map(renders.cards), edges: renders.edges }
}
function rerenderedCards(before: Map<string, number>) {
  return KEYS.filter((key) => cardCount(key) > (before.get(key) ?? 0))
}

describe('워크플로우 그래프 재렌더', () => {
  it('sameProblemsNewIdentity_doesNotRerenderNodes', async () => {
    const { rerender } = renderWithProviders(<Editor problems={[problemOf('n5')]} drawer={null} />)
    await settle()
    // 처음 그린 뒤 모든 카드가 한 번 이상 그려졌다(기준)
    expect(KEYS.every((key) => cardCount(key) >= 1)).toBe(true)
    const before = snapshot()
    // 내용이 같은 새 problems 배열·새 onChange·새 묶음 객체로 다시 렌더한다
    rerender(<Editor problems={[problemOf('n5')]} drawer={null} />)
    await flush(50)
    expect(rerenderedCards(before.cards)).toEqual([])
    expect(renders.edges).toBe(before.edges)
  })

  it('oneNodeProblemChange_rerendersOnlyThatNode', async () => {
    const { rerender } = renderWithProviders(<Editor problems={[]} drawer={null} />)
    await settle()
    const before = snapshot()
    // n7 하나만 오류가 생긴다
    rerender(<Editor problems={[problemOf('n7')]} drawer={null} />)
    await flush(50)
    expect(rerenderedCards(before.cards)).toEqual(['n7'])
    // 이 노드에 붙은 선(들어옴·나감 각 1개)만 다시 그려질 수 있다 — 나머지 선은 그대로
    expect(renders.edges - before.edges).toBeLessThanOrEqual(2)
    // 화면에도 바로 반영된다(오래된 화면이 아니다)
    expect(document.querySelector('[data-id="n7"] [data-problem-badge]')).not.toBeNull()
    expect(document.querySelector('[data-id="n8"] [data-problem-badge]')).toBeNull()
  })

  it('selectionChange_rerendersOnlyAffectedNodes', async () => {
    const { rerender } = renderWithProviders(<Editor problems={[]} drawer={{ kind: 'node', key: 'n3', tab: 'settings' }} />)
    await settle()
    const before = snapshot()
    // 선택이 n3 → n9 로 옮겨 간다
    rerender(<Editor problems={[]} drawer={{ kind: 'node', key: 'n9', tab: 'settings' }} />)
    await flush(50)
    expect(rerenderedCards(before.cards).sort()).toEqual(['n3', 'n9'])
    expect(document.querySelector('[data-id="n9"] [data-shape="card"]')).toHaveClass('ring-2')
    expect(document.querySelector('[data-id="n3"] [data-shape="card"]')).not.toHaveClass('ring-2')
  })
})
