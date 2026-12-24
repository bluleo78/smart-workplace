// AI 위임 작업 결과 안내 영역(WP-2877 리뷰 후속 #2830) — 관찰자 없이 캐시만 읽는 안내 영역이 낡은 캐시 값을 읽지 않는지.
// 보기(조회하는 쪽)를 띄우지 않고 영역만 띄워, 효과·타이머 순서와 상관없이 「낡은 항목은 확정으로 보지 않는다」를 지킨다.
import { useQuery } from '@tanstack/react-query'
import { act, screen } from '@testing-library/react'
import { useState } from 'react'
import { Link } from 'react-router-dom'
import { describe, expect, test, vi } from 'vitest'

import type { AiAgentsResponse } from '@/api/aiAgents'
import { aiAgentsKeys } from '@/hooks/queries/useAiAgents'
import { aiTasksKeys } from '@/hooks/queries/useAiTasks'
import { renderScreen } from '@/test/renderScreen'

import { aiTaskParams } from './aiTaskParams'
import { AiTasksResultStatus } from './AiTasksResultStatus'

/** 차단됨 칩을 켠 조건의 목록·건수 키. */
const blocked = aiTaskParams(new URLSearchParams('state=BLOCKED'))

function renderArea() {
  return renderScreen(
    <>
      <AiTasksResultStatus agents={false} scope="mine" />
      <Link to="/me/ai-tasks?state=BLOCKED">차단됨으로</Link>
    </>,
    { path: '/me/ai-tasks' },
  )
}

const counts = { all: 6, actionRequired: 0, inputRequired: 0, review: 0, blocked: 3, working: 0, waiting: 0, scheduled: 0, done: 0 }
const page = { pages: [{ items: [], nextCursor: null }], pageParams: [null] }

describe('AI 위임 작업 결과 안내 — 캐시 신선도 (WP-2877)', () => {
  test('바뀐 조건의 캐시가 staleTime 을 넘겼으면 다시 받기 전까지 읽지 않는다', async () => {
    const { user, queryClient } = renderArea()
    const old = Date.now() - 10 * 60_000
    act(() => {
      queryClient.setQueryData(aiTasksKeys.list(blocked.list), page, { updatedAt: old })
      queryClient.setQueryData(aiTasksKeys.counts(blocked.counts), counts, { updatedAt: old })
    })
    await user.click(screen.getByText('차단됨으로'))
    // 영역이 채우는 한 틱을 넘겨도 비어 있다 — 낡은 3건을 먼저 읽으면 같은 조건에선 소리 내어 고쳐 읽지 못한다.
    await act(() => new Promise((r) => setTimeout(r, 20)))
    expect(screen.getByTestId('ai-tasks-result-status')).toHaveTextContent(/^$/)

    // 보기가 다시 받아 새 값이 오면 그 값을 읽는다.
    act(() => {
      queryClient.setQueryData(aiTasksKeys.list(blocked.list), page)
      queryClient.setQueryData(aiTasksKeys.counts(blocked.counts), { ...counts, blocked: 4 })
    })
    expect(await screen.findByText('이슈별 · 차단됨 4건')).toBeInTheDocument()
  })

  test('바뀐 조건의 캐시가 신선하면(staleTime 안) 바로 읽는다', async () => {
    const { user, queryClient } = renderArea()
    act(() => {
      queryClient.setQueryData(aiTasksKeys.list(blocked.list), page)
      queryClient.setQueryData(aiTasksKeys.counts(blocked.counts), counts)
    })
    await user.click(screen.getByText('차단됨으로'))
    expect(await screen.findByText('이슈별 · 차단됨 3건')).toBeInTheDocument()
  })
})

/** AI별 보기(AiAgentsView)처럼 렌더 중 useQuery 가 캐시 항목을 만드는 프로브 — 같은 키를 쓴다. */
function AgentsProbe() {
  useQuery<AiAgentsResponse>({
    queryKey: aiAgentsKeys.scope('MINE'),
    queryFn: () => Promise.resolve({ agents: [] } as unknown as AiAgentsResponse),
  })
  return <p>AI별 보기</p>
}

/** 보기 전환처럼 버튼을 누르면 프로브를 뒤늦게 마운트한다. */
function Switcher() {
  const [on, setOn] = useState(false)
  return (
    <>
      <button onClick={() => setOn(true)}>AI별로</button>
      {on && <AgentsProbe />}
    </>
  )
}

describe('AI 위임 작업 결과 안내 — 캐시 알림 시점 (WP-3089)', () => {
  test('AI별 보기의 쿼리가 렌더 중 캐시 항목을 만들어도 렌더 중 setState 오류가 나지 않는다 (WP-3089)', async () => {
    // 원래 출력은 그대로 두고(다른 오류가 가려지지 않게) 호출만 엿본다
    const errorSpy = vi.spyOn(console, 'error')
    try {
      const { user } = renderScreen(
        <>
          <AiTasksResultStatus agents scope="mine" />
          <Switcher />
        </>,
        { path: '/me/ai-tasks' },
      )
      await user.click(screen.getByText('AI별로'))
      expect(await screen.findByText('AI별 보기')).toBeInTheDocument()
      const rendering = errorSpy.mock.calls.filter((c) => c.some((a) => String(a).includes('Cannot update a component')))
      expect(rendering).toHaveLength(0)
    } finally {
      errorSpy.mockRestore()
    }
  })
})
