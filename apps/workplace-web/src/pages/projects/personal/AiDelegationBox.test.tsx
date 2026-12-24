// WP-2636 AI 위임 상자 데스크톱 화면 테스트 — 한 파일 = 뷰포트 하나라 모바일은 별도 파일이다.
import { screen, waitFor, within } from '@testing-library/react'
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
    const item = delegated(1)
    item.agentWork = [createAgentWork({ state: 'WORKING', stale: true }), createAgentWork({ state: 'SCHEDULED' })]
    renderScreen(<AiDelegationBox projectKey={KEY} items={[item]} />)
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
    const rows = screen.getAllByTestId(/^ai-box-row-\d+$/)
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
    <PersonalChecklistView projectKey={KEY} filters={parseFilters(new URLSearchParams())} groupBy={null} scrollRoot={null} onCreate={() => {}} canceledFiltered={false} />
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

// 행 ⋯ 메뉴(WP-2834) — 행 전체가 button(?task) 또는 Link(cardTo)라 ⋯ 는 형제로 놓이고, 누른다고 행이 열리거나 이동하면 안 된다.
describe('AiDelegationBox 행 ⋯ 메뉴(WP-2834)', () => {
  const BASE = `/api/v1/projects/${KEY}/issues`
  const stuck = (n: number): IssueResponse =>
    createIssue({
      projectKey: KEY, number: n, id: n, title: `위임 작업 ${n}`, status: 'IN_PROGRESS', assignees: [agentWorker],
      agentWork: [createAgentWork({ state: 'WORKING', stale: true, viewerCanCancel: true })],
    })
  const cancelUrl = (n: number) => `/api/v1/projects/${KEY}/issues/${n}/agent-work/9/cancel`

  it('행마다 ⋯ 가 있고, 정리 불가 행에는 「작업 기록 정리…」가 없다', async () => {
    const { user } = renderScreen(<AiDelegationBox projectKey={KEY} items={[stuck(1), delegated(2)]} />)
    expect(screen.getByTestId('ai-box-row-1-more')).toBeInTheDocument()
    expect(screen.getByTestId('ai-box-row-2-more')).toBeInTheDocument()
    await user.click(screen.getByTestId('ai-box-row-2-more'))
    await screen.findByTestId('ai-box-row-2-menu')
    expect(screen.queryByTestId('ai-box-row-2-cancel-9')).not.toBeInTheDocument()
  })

  it('⋯ 는 행 button 의 자식이 아닌 형제다(button 안에 button 을 넣지 않는다)', () => {
    renderScreen(<AiDelegationBox projectKey={KEY} items={[stuck(1)]} />)
    const row = screen.getByTestId('ai-box-row-1')
    expect(row.contains(screen.getByTestId('ai-box-row-1-more'))).toBe(false)
  })

  it('⋯·「작업 기록 정리…」·확인 창 「닫기」를 눌러도 ?task 가 바뀌지 않는다(상세가 열리지 않는다)', async () => {
    const { user, location } = renderScreen(<AiDelegationBox projectKey={KEY} items={[stuck(1)]} />, { path: `/projects/${KEY}` })
    await user.click(screen.getByTestId('ai-box-row-1-more'))
    expect(location()).not.toContain('task=')
    await user.click(await screen.findByTestId('ai-box-row-1-cancel-9'))
    expect(location()).not.toContain('task=')
    await user.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: '닫기' }))
    await waitFor(() => expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument())
    expect(location()).not.toContain('task=')
    expect(screen.getByTestId('ai-box-row-1')).toHaveAttribute('aria-expanded', 'false')
  })

  it('cardTo 가 있는(링크 행) 상자에서도 ⋯ 클릭이 이동하지 않는다', async () => {
    const { user, location } = renderScreen(
      <AiDelegationBox projectKey={KEY} items={[stuck(1)]} cardTo={(i) => `/projects/${KEY}/issues/${i.number}`} />,
      { path: `/projects/${KEY}` },
    )
    await user.click(screen.getByTestId('ai-box-row-1-more'))
    await user.click(await screen.findByTestId('ai-box-row-1-cancel-9'))
    await user.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: '닫기' }))
    await waitFor(() => expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument())
    expect(location()).toBe(`/projects/${KEY}`)
  })

  it('정리하면 상자를 다시 읽어 행이 빠진다', async () => {
    let calls = 0
    const posted: string[] = []
    const { user } = renderScreen(
      <PersonalChecklistView projectKey={KEY} filters={parseFilters(new URLSearchParams())} groupBy={null} scrollRoot={null} onCreate={() => {}} canceledFiltered={false} />,
      {
        handlers: [
          http.get(BASE, ({ request }) => {
            if (new URL(request.url).searchParams.get('aiDelegation') !== 'only') return HttpResponse.json(createIssueSearchResponse([]))
            calls += 1
            return HttpResponse.json(createIssueSearchResponse(calls === 1 ? [stuck(1), delegated(2)] : [delegated(2)]))
          }),
          http.post(cancelUrl(1), () => (posted.push('post'), HttpResponse.json({ canceled: true }))),
        ],
      },
    )
    await screen.findByTestId('ai-box-row-1')
    await user.click(screen.getByTestId('ai-box-row-1-more'))
    await user.click(await screen.findByTestId('ai-box-row-1-cancel-9'))
    await user.click(within(await screen.findByRole('alertdialog')).getByTestId('agent-work-9-cancel-confirm'))
    await waitFor(() => expect(posted).toEqual(['post']))
    await waitFor(() => expect(screen.queryByTestId('ai-box-row-1')).not.toBeInTheDocument())
    expect(screen.getByTestId('ai-box-row-2')).toBeInTheDocument()
  })

  it('strip 변형(보드 띠 카드)에서도 ⋯ 가 있고 Link 행의 형제이며 이동하지 않는다', async () => {
    const { user, location } = renderScreen(
      <AiDelegationBox projectKey={KEY} items={[stuck(1)]} variant="strip" cardTo={(i) => `/projects/${KEY}/issues/${i.number}`} />,
      { path: `/projects/${KEY}` },
    )
    const row = screen.getByTestId('ai-box-row-1')
    const more = screen.getByTestId('ai-box-row-1-more')
    expect(row.tagName).toBe('A')
    expect(row.contains(more)).toBe(false)
    // 카드 래퍼가 행과 ⋯ 를 함께 감싼다.
    expect(row.parentElement).toContainElement(more)
    await user.click(more)
    await user.click(await screen.findByTestId('ai-box-row-1-cancel-9'))
    await user.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: '닫기' }))
    await waitFor(() => expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument())
    expect(location()).toBe(`/projects/${KEY}`)
  })
})

// WP-3025 — strip 카드: 제목을 두 줄까지 보이고, 경과 시간·상태 배지는 둘째(메타) 줄로 내려 제목과 겹치지 않게 한다.
describe('AiDelegationBox 띠 카드 배치 (WP-3025)', () => {
  const LONG = '아주 긴 제목의 위임 작업 — 카드 폭이 좁아도 제목이 한 줄은 온전히 보여야 한다'
  const long = (n: number, state: Parameters<typeof createAgentWork>[0] = {}) => ({ ...delegated(n, { updatedAt: minutesAgo(30), ...state }), title: LONG })

  it('strip 제목은 line-clamp-2 + title 속성이고 truncate 가 아니다', () => {
    renderScreen(<AiDelegationBox projectKey={KEY} items={[long(1, { state: 'WORKING' })]} variant="strip" />)
    const title = screen.getByTestId('ai-box-title-1')
    expect(title).toHaveClass('line-clamp-2')
    expect(title).not.toHaveClass('truncate')
    expect(title).toHaveAttribute('title', LONG)
  })

  it('strip 은 경과 시간과 상태 배지가 메타 줄 안에 있다', () => {
    renderScreen(<AiDelegationBox projectKey={KEY} items={[long(1, { state: 'WORKING' })]} variant="strip" />)
    const meta = screen.getByTestId('ai-box-meta-1')
    expect(within(meta).getByTestId('ai-box-last-1')).toBeInTheDocument()
    expect(within(meta).getByText('작업 중')).toBeInTheDocument()
  })

  it('strip 래퍼는 w-96 max-w-full 이고 w-64 가 아니다', () => {
    renderScreen(<AiDelegationBox projectKey={KEY} items={[long(1, { state: 'WORKING' })]} variant="strip" />)
    const wrapper = screen.getByTestId('ai-box-row-1').parentElement
    expect(wrapper).toHaveClass('w-96', 'max-w-full', 'shrink-0')
    expect(wrapper).not.toHaveClass('w-64')
  })

  it('list 는 제목 truncate, 경과 시간은 메타 줄 밖(오른쪽)에 둔다', () => {
    renderScreen(<AiDelegationBox projectKey={KEY} items={[long(1, { state: 'WORKING' })]} />)
    const title = screen.getByTestId('ai-box-title-1')
    expect(title).toHaveClass('truncate')
    expect(title).not.toHaveClass('line-clamp-2')
    expect(within(screen.getByTestId('ai-box-meta-1')).queryByTestId('ai-box-last-1')).toBeNull()
    expect(screen.getByTestId('ai-box-last-1')).toBeInTheDocument()
  })

  it('상태가 없는 strip 카드도 제목과 메타 줄이 그려진다', () => {
    const item = long(1)
    item.agentWork = []
    renderScreen(<AiDelegationBox projectKey={KEY} items={[item]} variant="strip" />)
    expect(screen.getByTestId('ai-box-title-1')).toHaveTextContent(LONG)
    expect(screen.getByTestId('ai-box-meta-1')).toBeInTheDocument()
  })
})
