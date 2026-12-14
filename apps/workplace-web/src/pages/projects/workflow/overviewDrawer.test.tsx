// 개요 서랍 첫 열기 응답(WP-2812) — 「역할」 절은 서랍 틀·문제 절이 커밋된 다음 렌더에 마운트한다(클릭 이벤트 안 렌더를 줄인다).
import { screen } from '@testing-library/react'
import { useLayoutEffect } from 'react'
import { expect, it, vi } from 'vitest'

import { renderScreen } from '@/test/renderScreen'

import { OverviewDrawer } from './OverviewDrawer'

// 렌더·커밋 순서를 모듈 밖에 기록한다 — 두 절은 순서만 보이면 되므로 가벼운 모의로 바꾼다
const order = vi.hoisted(() => [] as string[])

vi.mock('./ProblemsSection', () => ({
  ProblemsSection: () => {
    // 레이아웃 효과 = 이 절이 DOM 에 커밋된 시점
    useLayoutEffect(() => {
      order.push('problems-committed')
    }, [])
    return <div data-testid="problems" />
  },
}))

vi.mock('./RolesSection', () => ({
  RolesSection: () => {
    // 렌더 본문 = 이 절이 그려지기 시작한 시점
    order.push('roles-render')
    return <div data-testid="roles" />
  },
}))

it('역할 절은 문제 절이 커밋된 뒤에 그린다', async () => {
  order.length = 0
  renderScreen(
    <OverviewDrawer
      yaml="schema: genia/workflow@1"
      graph={{ nodes: [], edges: [] } as never}
      problems={{ problems: [], checking: false, failed: false, stale: false, onRetry: () => {} }}
      readOnly={false}
      workflowName="흐름"
      projectKey="WP"
      workflowId={1}
      savedYaml={undefined}
      onChange={() => {}}
      onRename={async () => {}}
      onDelete={() => {}}
      onSelectProblem={() => {}}
      onAddAskPath={() => {}}
      onClose={() => {}}
      narrow={false}
    />,
  )
  // 결국 역할 절이 뜬다
  expect(await screen.findByTestId('roles')).toBeInTheDocument()
  // 문제 절 커밋이 역할 절 렌더보다 앞선다 — 같은 렌더에서 그리면 렌더 단계의 roles-render 가 먼저라 실패한다
  expect(order.indexOf('problems-committed')).toBeGreaterThanOrEqual(0)
  expect(order.indexOf('problems-committed')).toBeLessThan(order.indexOf('roles-render'))
})
