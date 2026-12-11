// WP-2636 AI 위임 상자 데스크톱 화면 테스트 — 한 파일 = 뷰포트 하나라 모바일은 별도 파일이다.
import { screen, within } from '@testing-library/react'
import { http, HttpResponse } from 'msw'
import { describe, expect, it } from 'vitest'

import { STALE_TOOLTIP } from '@/lib/agentWork'
import { parseFilters } from '@/lib/issueFilters'
import { renderScreen } from '@/test/renderScreen'
import type { IssueResponse } from '@/types/issue'

import { agentWorker, createAgentWork, minutesAgo } from '../../../../e2e/factories/agentWork.factory'
import { createIssue, createIssueSearchResponse } from '../../../../e2e/factories/issue.factory'
import { AI_BOX_OPEN_KEY, AiDelegationBox } from './AiDelegationBox'
import { PersonalChecklistView } from './PersonalChecklistView'

const KEY = 'PME'
const delegated = (n: number, state: Parameters<typeof createAgentWork>[0] = {}): IssueResponse =>
  createIssue({ projectKey: KEY, number: n, id: n, title: `위임 작업 ${n}`, status: 'IN_PROGRESS', assignees: [agentWorker], agentWork: [createAgentWork(state)] })

describe('AiDelegationBox 무소식(WP-2689)', () => {
  it('stale 기록뿐인 행은 배지 옆에 무소식 표시', () => {
    renderScreen(<AiDelegationBox projectKey={KEY} items={[delegated(1, { state: 'WORKING', stale: true })]} />)
    const row = screen.getByTestId('ai-box-row-1')
    expect(within(row).getByText('작업 중')).toBeInTheDocument()
    expect(within(row).getByTitle(STALE_TOOLTIP)).toBeInTheDocument()
    expect(within(row).getByLabelText(STALE_TOOLTIP)).toBeInTheDocument()
  })
  it('[stale, SCHEDULED] 행은 다음 회차 대기 배지, 무소식 없음', () => {
    const it = delegated(1)
    it.agentWork = [createAgentWork({ state: 'WORKING', stale: true }), createAgentWork({ state: 'SCHEDULED' })]
    renderScreen(<AiDelegationBox projectKey={KEY} items={[it]} />)
    const row = screen.getByTestId('ai-box-row-1')
    expect(within(row).getByText('다음 회차 대기')).toBeInTheDocument()
    expect(within(row).queryByTitle(STALE_TOOLTIP)).toBeNull()
  })
})

describe('AiDelegationBox', () => {
  const items = [
    delegated(1, { state: 'WORKING' }),
    delegated(2, { state: 'REVIEW', note: '초안을 올렸어요' }),
  ]

  it('기본은 펼침 — 머리 button 은 aria-expanded, 정렬은 사람이 할 일 먼저', () => {
    renderScreen(<AiDelegationBox projectKey={KEY} items={items} />)
    expect(screen.getByTestId('ai-box-head')).toHaveAttribute('aria-expanded', 'true')
    const rows = screen.getAllByTestId(/^ai-box-row-/)
    expect(rows.map((r) => r.getAttribute('data-testid'))).toEqual(['ai-box-row-2', 'ai-box-row-1'])
    expect(screen.getByTestId('ai-box-count')).toHaveTextContent('2')
  })

  it('상자 안 상태 배지에는 ✦ 아이콘이 없고 상태는 글자로 읽힌다', () => {
    renderScreen(<AiDelegationBox projectKey={KEY} items={items} />)
    const row = screen.getByTestId('ai-box-row-2')
    expect(within(row).getByText('검토 필요')).toBeInTheDocument()
    // ✦(Sparkles) 없음 — 담당 AI 아바타의 Bot 표식은 별개
    expect(row.querySelector('svg.lucide-sparkles')).toBeNull()
    expect(row).toHaveTextContent('초안을 올렸어요')
  })

  it('접으면 상태별 건수 한 줄, 저장되고 다시 그릴 때 복원된다', async () => {
    const { user, unmount } = renderScreen(<AiDelegationBox projectKey={KEY} items={items} />)
    await user.click(screen.getByTestId('ai-box-head'))
    expect(screen.getByTestId('ai-box-head')).toHaveAttribute('aria-expanded', 'false')
    expect(screen.queryByTestId('ai-box-body')).toBeNull()
    expect(screen.getByTestId('ai-box-counts')).toHaveTextContent('검토 필요 1')
    expect(screen.getByTestId('ai-box-counts')).toHaveTextContent('작업 중 1')
    expect(window.localStorage.getItem(AI_BOX_OPEN_KEY)).toBe('0')
    unmount()
    renderScreen(<AiDelegationBox projectKey={KEY} items={items} />)
    expect(screen.getByTestId('ai-box-head')).toHaveAttribute('aria-expanded', 'false')
  })

  it('「전체 보기」는 /me/ai-tasks, 행 클릭은 ?task=N', async () => {
    const { user, location } = renderScreen(<AiDelegationBox projectKey={KEY} items={items} />, { path: `/projects/${KEY}` })
    expect(screen.getByRole('link', { name: /전체 보기/ })).toHaveAttribute('href', '/me/ai-tasks')
    await user.click(screen.getByTestId('ai-box-row-1'))
    expect(location()).toContain('task=1')
  })

  it('보고 시각이 보인다(데스크톱)', () => {
    renderScreen(<AiDelegationBox projectKey={KEY} items={[delegated(3, { updatedAt: minutesAgo(30) })]} />)
    expect(screen.getByTestId('ai-box-last-3')).toBeInTheDocument()
  })

  it('0건이면 아무것도 그리지 않는다', () => {
    const { container } = renderScreen(<AiDelegationBox projectKey={KEY} items={[]} />)
    expect(container.querySelector('[data-testid="ai-delegation-box"]')).toBeNull()
  })
})

describe('PersonalChecklistView 상자 쿼리', () => {
  const BASE = `/api/v1/projects/${KEY}/issues`
  const view = () => (
    <PersonalChecklistView projectKey={KEY} filters={parseFilters(new URLSearchParams())} groupBy={null} scrollRoot={null} onCreate={() => {}} />
  )

  it('상자(only)와 본 목록(exclude)을 따로 부르고 각각 제 자리에 그린다', async () => {
    const seen: (string | null)[] = []
    renderScreen(view(), {
      handlers: [
        http.get(BASE, ({ request }) => {
          const mode = new URL(request.url).searchParams.get('aiDelegation')
          seen.push(mode)
          return HttpResponse.json(
            createIssueSearchResponse(mode === 'only' ? [delegated(1)] : [createIssue({ projectKey: KEY, number: 9, id: 9, title: '내 할 일' })]),
          )
        }),
      ],
    })
    expect(await screen.findByTestId('ai-box-row-1')).toBeInTheDocument()
    expect(await screen.findByTestId('personal-task-row-9')).toBeInTheDocument()
    expect(seen).toContain('only')
    expect(seen).toContain('exclude')
  })

  it('상자 대상이 0건이면 상자 없이 본 목록만', async () => {
    renderScreen(view(), {
      handlers: [
        http.get(BASE, ({ request }) =>
          HttpResponse.json(
            createIssueSearchResponse(
              new URL(request.url).searchParams.get('aiDelegation') === 'only' ? [] : [createIssue({ projectKey: KEY, number: 9, id: 9, title: '내 할 일' })],
            ),
          ),
        ),
      ],
    })
    expect(await screen.findByTestId('personal-task-row-9')).toBeInTheDocument()
    expect(screen.queryByTestId('ai-delegation-box')).toBeNull()
  })

  it('상자가 있고 본 목록이 0건이면 빈 상태 없이 상자만 보인다', async () => {
    renderScreen(view(), {
      handlers: [
        http.get(BASE, ({ request }) =>
          HttpResponse.json(createIssueSearchResponse(new URL(request.url).searchParams.get('aiDelegation') === 'only' ? [delegated(1)] : [])),
        ),
      ],
    })
    expect(await screen.findByTestId('ai-box-row-1')).toBeInTheDocument()
    expect(screen.queryByTestId('personal-empty')).toBeNull()
    expect(screen.queryByTestId('personal-empty-filter')).toBeNull()
  })

  it('상자도 본 목록도 없으면 기존 빈 상태', async () => {
    renderScreen(view(), { handlers: [http.get(BASE, () => HttpResponse.json(createIssueSearchResponse([])))] })
    expect(await screen.findByTestId('personal-empty')).toBeInTheDocument()
    expect(screen.queryByTestId('ai-delegation-box')).toBeNull()
  })

  it('상자 쿼리만 실패하면 상자 자리에만 오류 안내, 본 목록은 그대로', async () => {
    renderScreen(view(), {
      handlers: [
        http.get(BASE, ({ request }) =>
          new URL(request.url).searchParams.get('aiDelegation') === 'only'
            ? HttpResponse.json({ message: 'x' }, { status: 500 })
            : HttpResponse.json(createIssueSearchResponse([createIssue({ projectKey: KEY, number: 9, id: 9, title: '내 할 일' })])),
        ),
      ],
    })
    expect(await screen.findByTestId('ai-box-error')).toBeInTheDocument()
    expect(await screen.findByTestId('personal-task-row-9')).toBeInTheDocument()
  })
})
