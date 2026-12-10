// WP-2636 AI 위임 상자 모바일 화면 테스트 — 한 파일 = 뷰포트 하나라 모바일은 별도 파일이다.
import { screen } from '@testing-library/react'
import { describe, expect, it } from 'vitest'

import { renderScreen } from '@/test/renderScreen'
import { mockViewport } from '@/test/viewport'
import type { IssueResponse } from '@/types/issue'

import { agentWorker,createAgentWork } from '../../../../e2e/factories/agentWork.factory'
import { createIssue } from '../../../../e2e/factories/issue.factory'
import { AiDelegationBox } from './AiDelegationBox'

mockViewport()

const KEY = 'PME'
const delegated = (n: number, state: Parameters<typeof createAgentWork>[0] = {}): IssueResponse =>
  createIssue({ projectKey: KEY, number: n, id: n, title: `위임 작업 ${n}`, status: 'IN_PROGRESS', assignees: [agentWorker], agentWork: [createAgentWork(state)] })

describe('AiDelegationBox 모바일', () => {
  const items = [delegated(1, { state: 'WORKING' }), delegated(2, { state: 'REVIEW' })]

  it('접힘 한 줄에는 내가 처리할 것만 배지로', async () => {
    const { user } = renderScreen(<AiDelegationBox projectKey={KEY} items={items} />)
    await user.click(screen.getByTestId('ai-box-head'))
    const counts = screen.getByTestId('ai-box-counts')
    expect(counts).toHaveTextContent('검토 필요 1')
    expect(counts).not.toHaveTextContent('작업 중')
  })

  it('펼침 행은 보고 시각을 숨긴다', () => {
    renderScreen(<AiDelegationBox projectKey={KEY} items={items} />)
    expect(screen.queryByTestId('ai-box-last-1')).toBeNull()
    expect(screen.getByTestId('ai-box-row-1')).toBeInTheDocument()
  })
})
