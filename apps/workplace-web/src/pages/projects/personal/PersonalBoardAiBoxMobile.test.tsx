// WP-2636 모바일 보드 위 AI 위임 띠 — 접힌 한 줄로 시작하고 펼치면 행이 나온다(뷰포트 하나라 데스크톱 테스트와 파일을 나눴다).
import { screen } from '@testing-library/react'
import { http, HttpResponse } from 'msw'
import { describe, expect, it } from 'vitest'

import { parseFilters } from '@/lib/issueFilters'
import { renderScreen } from '@/test/renderScreen'
import { mockViewport } from '@/test/viewport'

import { agentWorker, createAgentWork } from '../../../../e2e/factories/agentWork.factory'
import { createIssue, createIssueSearchResponse } from '../../../../e2e/factories/issue.factory'
import { AI_BOX_OPEN_KEY } from './AiDelegationBox'
import { PersonalBoardAiBox } from './PersonalBoardAiBox'

mockViewport()

const KEY = 'PME'
const ai = createIssue({ projectKey: KEY, number: 7, id: 7, title: 'AI 작업', status: 'IN_PROGRESS', assignees: [agentWorker], agentWork: [createAgentWork({ state: 'REVIEW' })] })

describe('PersonalBoardAiBox 모바일', () => {
  it('체크리스트에서 펴 둔 저장값 1 이 있어도 모바일 보드 띠는 접혀 시작한다', async () => {
    window.localStorage.setItem(AI_BOX_OPEN_KEY, '1')
    renderScreen(
      <PersonalBoardAiBox projectKey={KEY} filters={parseFilters(new URLSearchParams())} cardTo={(i) => `/x?task=${i.number}`} />,
      { handlers: [http.get(`/api/v1/projects/${KEY}/issues`, () => HttpResponse.json(createIssueSearchResponse([ai])))] },
    )
    expect(await screen.findByTestId('ai-box-head')).toHaveAttribute('aria-expanded', 'false')
    window.localStorage.removeItem(AI_BOX_OPEN_KEY)
  })

  it('접힌 한 줄(내가 처리할 것 배지)로 시작하고, 머리를 누르면 행이 펼쳐진다', async () => {
    const { user } = renderScreen(
      <PersonalBoardAiBox projectKey={KEY} filters={parseFilters(new URLSearchParams())} cardTo={(i) => `/x?task=${i.number}&view=board`} />,
      { handlers: [http.get(`/api/v1/projects/${KEY}/issues`, () => HttpResponse.json(createIssueSearchResponse([ai])))] },
    )
    const head = await screen.findByTestId('ai-box-head')
    expect(head).toHaveAttribute('aria-expanded', 'false')
    expect(screen.queryByTestId('ai-box-row-7')).toBeNull()
    expect(screen.getByTestId('ai-box-counts')).toHaveTextContent('검토 필요 1')
    await user.click(head)
    expect(screen.getByTestId('ai-box-row-7')).toHaveAttribute('href', '/x?task=7&view=board')
  })
})
