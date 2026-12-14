// 하위 태스크 페이지 테스트 공용(WP-980) — 데스크톱(subtasks.test.tsx)·모바일(subtasksMobile.test.tsx)이 같은 데이터·판정을 쓴다.
import { fireEvent, screen, within } from '@testing-library/react'
import { expect } from 'vitest'

import { agentWorker, createAgentWork } from '../../../../e2e/factories/agentWork.factory'
import { createIssue } from '../../../../e2e/factories/issue.factory'
import { makeSubtaskType } from '../../../../e2e/factories/issueType.factory'

export const TASK_SUMMARY = { id: 1, name: 'TASK', colorToken: 'BLUE' as const, icon: 'Circle' as const }

const subtask = (overrides: Parameters<typeof createIssue>[0]) => ({
  ...createIssue(overrides),
  type: makeSubtaskType(),
  parent: { number: 1, title: '부모 TASK', type: TASK_SUMMARY },
})

/** 상태 아이콘·AI 배지 판정용 하위 태스크 다섯 줄(WP-374·WP-377·WP-2825). */
export const subtaskBadgeChildren = () => [
  // 열린 행 + AI 작업(답변 필요)
  subtask({ id: 10, number: 10, title: '답변 기다리는 하위 태스크', status: 'IN_PROGRESS', agentWork: [createAgentWork({ worker: agentWorker, state: 'INPUT_REQUIRED' })] }),
  // 열린 행 + AI 관여 없음
  subtask({ id: 20, number: 20, title: 'AI 관여 없는 하위 태스크', status: 'TODO' }),
  // 열린 행 + AI 담당(아직 시작 전, TODO) — 「시작 전」 배지는 상태 아이콘(할 일)과 겹쳐 보이지 않는다
  subtask({ id: 40, number: 40, title: 'AI 담당인데 아직 시작 안 한 하위 태스크', status: 'TODO', assignees: [agentWorker] }),
  // 작업 기록 없이 AI 담당만 있는 진행 중 행 — 배지 없음(상태 아이콘이 진행 중을 말한다)
  subtask({ id: 50, number: 50, title: 'AI 담당, 작업 기록은 아직 없는 하위 태스크', status: 'IN_PROGRESS', assignees: [agentWorker] }),
  // 끝난 행 — 과거 agentWork 가 있어도 AI 배지는 없다
  subtask({ id: 30, number: 30, title: '완료된 하위 태스크', status: 'DONE', agentWork: [createAgentWork({ worker: agentWorker, state: 'WORKING' })] }),
]

const noAiBadge = (row: HTMLElement) => expect(row.querySelector('[data-testid^="ai-delegation-badge-"]')).toBeNull()
// 상태 아이콘의 모양(svg)을 돌려준다 — 툴팁을 단 줄(WP-2825)은 이름(role=img)을 감싸는 span 이 갖고 모양 svg 는 그 안의 장식이라, 모양 클래스는 svg 에서 본다.
const hasIcon = (row: HTMLElement, name: string) => {
  const icon = within(row).getByRole('img', { name })
  return icon instanceof SVGElement ? icon : (icon.querySelector('svg') ?? icon)
}

/** 행별 상태 아이콘·AI 배지 기대값 — 데스크톱·모바일이 같은 판정을 쓴다. 상태 배지([data-status])는 줄에 없다. */
export async function expectSubtaskBadges() {
  const waiting = await screen.findByTestId('child-row-10')
  expect(within(waiting).getByTestId('ai-delegation-badge-10')).toHaveTextContent('답변 필요')
  expect(hasIcon(waiting, '상태: 진행 중')).toHaveClass('lucide-circle-dashed')
  const plain = screen.getByTestId('child-row-20')
  noAiBadge(plain)
  const todoIcon = hasIcon(plain, '상태: 할 일')
  expect(todoIcon).toHaveClass('lucide-circle')
  // 할 일과 진행 중은 모양이 다르다.
  expect(todoIcon).not.toHaveClass('lucide-circle-dashed')
  // AI 담당이어도 기록이 없으면 「시작 전」·「AI 위임」 배지는 없다.
  const notStarted = screen.getByTestId('child-row-40')
  noAiBadge(notStarted)
  expect(hasIcon(notStarted, '상태: 할 일')).toBeInTheDocument()
  const delegated = screen.getByTestId('child-row-50')
  noAiBadge(delegated)
  expect(hasIcon(delegated, '상태: 진행 중')).toBeInTheDocument()
  // 끝난 행은 「완료 1건」 아래로 접혀 있다(WP-1684) — 펼쳐서 본다.
  const toggle = screen.getByRole('button', { name: /완료 1건/ })
  expect(toggle).toHaveAttribute('aria-expanded', 'false')
  expect(screen.queryByTestId('child-row-30')).not.toBeInTheDocument()
  fireEvent.click(toggle)
  const done = await screen.findByTestId('child-row-30')
  expect(hasIcon(done, '상태: 완료')).toHaveClass('lucide-circle-check-big')
  noAiBadge(done)
  // 상태 배지([data-status])는 어느 줄에도 없다.
  expect(document.querySelector('[data-status]')).toBeNull()
}
