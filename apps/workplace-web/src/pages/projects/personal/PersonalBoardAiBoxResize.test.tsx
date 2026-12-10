// WP-2636 보드 AI 위임 띠 — 브레이크포인트를 넘나들 때 저장 키가 바뀌어도 옛 키 상태가 새 키에 써지지 않는다(폭을 바꾸는 뷰포트라 파일을 따로 뒀다).
import { act, screen } from '@testing-library/react'
import { http, HttpResponse } from 'msw'
import { afterEach, expect, it } from 'vitest'

import { parseFilters } from '@/lib/issueFilters'
import { renderScreen } from '@/test/renderScreen'
import { mockResizableViewport } from '@/test/viewport'

import { agentWorker, createAgentWork } from '../../../../e2e/factories/agentWork.factory'
import { createIssue, createIssueSearchResponse } from '../../../../e2e/factories/issue.factory'
import { AI_BOX_OPEN_KEY } from './AiDelegationBox'
import { PersonalBoardAiBox } from './PersonalBoardAiBox'

const vp = mockResizableViewport({ width: 1280, height: 800, pointer: 'fine' })

const KEY = 'PME'
const ai = createIssue({ projectKey: KEY, number: 7, id: 7, title: 'AI 작업', status: 'IN_PROGRESS', assignees: [agentWorker], agentWork: [createAgentWork({ state: 'REVIEW' })] })

afterEach(() => window.localStorage.clear())

it('데스크톱(펼침)에서 모바일로 넘어가면 모바일 키의 값을 다시 읽어 접히고, 데스크톱 키는 건드리지 않는다', async () => {
  const { user } = renderScreen(
    <PersonalBoardAiBox projectKey={KEY} filters={parseFilters(new URLSearchParams())} cardTo={(i) => `/x?task=${i.number}`} />,
    { handlers: [http.get(`/api/v1/projects/${KEY}/issues`, () => HttpResponse.json(createIssueSearchResponse([ai])))] },
  )
  expect(await screen.findByTestId('ai-box-head')).toHaveAttribute('aria-expanded', 'true')
  act(() => vp.setWidth(390))
  // 키 변경으로 다시 마운트 — 옛 키(펼침) 상태가 아니라 모바일 키의 기본(접힘)으로 시작한다.
  expect(await screen.findByTestId('ai-box-head')).toHaveAttribute('aria-expanded', 'false')
  await user.click(screen.getByTestId('ai-box-head'))
  expect(window.localStorage.getItem(`${AI_BOX_OPEN_KEY}.mobileBoard`)).toBe('1')
  expect(window.localStorage.getItem(AI_BOX_OPEN_KEY)).toBeNull()
})
