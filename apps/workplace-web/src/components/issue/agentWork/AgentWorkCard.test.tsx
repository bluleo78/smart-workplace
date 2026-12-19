// 이슈 상세 AI 작업 카드의 작업자 아바타(WP-1160) — 서버가 작업자 요약에 싣는 active 로 정지된 작업자를 회색으로 보인다
// (AI 위임 작업 표·담당자 칸과 같은 표기). 카드 하나만 띄우는 컴포넌트 테스트.
// 끝에 「정리」 단추(WP-2690) — stale·overdue 행에만 보이는지, 확인 창 문구, 정리 요청과 409·404 처리까지 MSW 로 본다.
import { screen, waitFor, within } from '@testing-library/react'
import { http, HttpResponse } from 'msw'
import { describe, expect, test, vi } from 'vitest'

import { issueKeys } from '@/hooks/queries/useIssues'
import { renderScreen } from '@/test/renderScreen'
import { renderWithProviders } from '@/test/renderWithProviders'
import type { AgentWorkView } from '@/types/issue'

import { AgentWorkCard } from './AgentWorkCard'

function work(active?: boolean): AgentWorkView {
  return {
    worker: { id: 7, username: 'bot', name: '봇', kind: 'AGENT', active },
    tool: 'claude-code',
    state: 'WORKING',
    note: null,
    progress: null,
    stepsDone: null,
    stepsTotal: null,
    startedAt: '2026-10-28T00:00:00Z',
    updatedAt: '2026-10-28T00:00:00Z',
    stale: false,
  } as AgentWorkView
}

describe('AgentWorkCard 작업자', () => {
  test('정지된 작업자는 회색 아바타 + 접근 이름 「(비활성)」', () => {
    renderWithProviders(<AgentWorkCard list={[work(false)]} onOpenChat={vi.fn()} />)
    const avatar = screen.getByTestId('user-avatar-7')
    expect(avatar).toHaveAttribute('data-inactive', 'true')
    expect(avatar).toHaveAccessibleName('봇 (에이전트) (비활성)')
  })

  test('활성 작업자는 보통 아바타', () => {
    renderWithProviders(<AgentWorkCard list={[work(true)]} onOpenChat={vi.fn()} />)
    expect(screen.getByTestId('user-avatar-7')).not.toHaveAttribute('data-inactive')
  })
})

// WP-2690: 끊긴 작업 기록 「정리」 — 무소식 WORKING·지난 예정 SCHEDULED 행에만, 정리 권한자(또는 작업자 본인)에게만 보인다.
describe('AgentWorkCard 끊긴 기록 정리', () => {
  const KEY = 'WP'
  const CANCEL_URL = '/api/v1/projects/WP/issues/5/agent-work/7/cancel'
  const row = (id: number, name: string, extra: Partial<AgentWorkView> = {}): AgentWorkView =>
    ({
      worker: { id, username: `bot${id}`, name, kind: 'AGENT', active: true },
      tool: 'claude-code',
      state: 'WORKING',
      note: null,
      progress: null,
      stepsDone: null,
      stepsTotal: null,
      startedAt: '2026-10-28T00:00:00Z',
      updatedAt: '2026-10-28T00:00:00Z',
      stale: false,
      ...extra,
    }) as AgentWorkView
  const stale = row(7, '클로드', { stale: true })
  const overdue = row(8, '제미니', { state: 'SCHEDULED', overdue: true, nextRunAt: '2026-10-28T00:00:00Z' })
  const normalWorking = row(9, '정상작업')
  const normalScheduled = row(10, '정상예정', { state: 'SCHEDULED', nextRunAt: '2099-01-01T00:00:00Z' })

  function card(props: { canCancel?: boolean; meId?: number; stacked?: boolean; list?: AgentWorkView[] } = {}) {
    return (
      <AgentWorkCard
        list={props.list ?? [stale, overdue, normalWorking, normalScheduled]}
        onOpenChat={vi.fn()}
        projectKey={KEY}
        issueNumber={5}
        canCancel={props.canCancel ?? true}
        meId={props.meId}
        stacked={props.stacked}
      />
    )
  }

  test('정리 단추는 stale·overdue 행에만 보인다', () => {
    renderScreen(card())
    expect(screen.getByTestId('agent-work-7-cancel')).toHaveTextContent('정리')
    expect(screen.getByTestId('agent-work-8-cancel')).toBeInTheDocument()
    expect(screen.queryByTestId('agent-work-9-cancel')).not.toBeInTheDocument()
    expect(screen.queryByTestId('agent-work-10-cancel')).not.toBeInTheDocument()
  })

  test('canCancel 이 아니면 단추가 없다', () => {
    renderScreen(card({ canCancel: false }))
    expect(screen.queryByTestId('agent-work-7-cancel')).not.toBeInTheDocument()
    expect(screen.queryByTestId('agent-work-8-cancel')).not.toBeInTheDocument()
  })

  test('작업자 본인(meId)이면 canCancel 없이도 자기 행에만 보인다', () => {
    renderScreen(card({ canCancel: false, meId: 8 }))
    expect(screen.getByTestId('agent-work-8-cancel')).toBeInTheDocument()
    expect(screen.queryByTestId('agent-work-7-cancel')).not.toBeInTheDocument()
  })

  test('프로젝트·이슈 번호가 없으면(목록 밖 호출) 단추가 없다', () => {
    renderScreen(<AgentWorkCard list={[stale]} onOpenChat={vi.fn()} canCancel />)
    expect(screen.queryByTestId('agent-work-7-cancel')).not.toBeInTheDocument()
  })

  test('stacked(모바일)에서도 보인다', () => {
    renderScreen(card({ stacked: true }))
    expect(screen.getByTestId('agent-work-7-cancel')).toBeInTheDocument()
    expect(screen.getByTestId('agent-work-8-cancel')).toBeInTheDocument()
    expect(screen.queryByTestId('agent-work-9-cancel')).not.toBeInTheDocument()
  })

  test('단추를 누르면 확인 창이 문구와 함께 열린다', async () => {
    const { user } = renderScreen(card())
    await user.click(screen.getByTestId('agent-work-7-cancel'))
    const dialog = await screen.findByRole('alertdialog')
    expect(within(dialog).getByText('작업 기록을 정리할까요?')).toBeInTheDocument()
    expect(
      within(dialog).getByText(
        '클로드 의 「작업 중」 기록을 취소로 끝냅니다. 이슈 상태와 다른 작업 기록은 그대로입니다. 정리한 사실은 작업 이력에 남습니다.',
      ),
    ).toBeInTheDocument()
    expect(within(dialog).getByRole('button', { name: '닫기' })).toBeInTheDocument()
    expect(within(dialog).getByRole('button', { name: '정리' })).toBeInTheDocument()
  })

  test('지난 예정 행의 확인 창은 「다음 회차 대기」 상태 이름을 쓴다', async () => {
    const { user } = renderScreen(card())
    await user.click(screen.getByTestId('agent-work-8-cancel'))
    const dialog = await screen.findByRole('alertdialog')
    expect(within(dialog).getByText(/제미니 의 「다음 회차 대기」 기록을/)).toBeInTheDocument()
  })

  test('닫기를 누르면 요청 없이 창이 닫힌다', async () => {
    const calls: string[] = []
    const { user } = renderScreen(card(), { handlers: [http.post(CANCEL_URL, () => (calls.push('x'), HttpResponse.json({ canceled: true })))] })
    await user.click(screen.getByTestId('agent-work-7-cancel'))
    await user.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: '닫기' }))
    await waitFor(() => expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument())
    expect(calls).toEqual([])
  })

  test('정리를 누르면 POST 를 보내고 창이 닫히며 상세·AI 위임 작업 목록을 다시 받는다', async () => {
    const calls: string[] = []
    const { user, queryClient } = renderScreen(card(), {
      handlers: [http.post(CANCEL_URL, () => (calls.push('post'), HttpResponse.json({ canceled: true })))],
    })
    const invalidate = vi.spyOn(queryClient, 'invalidateQueries')
    await user.click(screen.getByTestId('agent-work-7-cancel'))
    await user.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: '정리' }))
    await waitFor(() => expect(calls).toEqual(['post']))
    await waitFor(() => expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument())
    const keys = invalidate.mock.calls.map((c) => c[0]?.queryKey)
    expect(keys).toContainEqual(issueKeys.detail(KEY, 5))
    expect(keys).toContainEqual(['ai-tasks'])
  })

  test('409 이면 토스트를 띄우고 상세를 새로 읽는다', async () => {
    const { user, queryClient } = renderScreen(card(), {
      handlers: [http.post(CANCEL_URL, () => HttpResponse.json({ message: 'x' }, { status: 409 }))],
    })
    const invalidate = vi.spyOn(queryClient, 'invalidateQueries')
    await user.click(screen.getByTestId('agent-work-7-cancel'))
    await user.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: '정리' }))
    expect(await screen.findByText('방금 새 보고가 와서 정리하지 않았습니다')).toBeInTheDocument()
    await waitFor(() => expect(invalidate.mock.calls.map((c) => c[0]?.queryKey)).toContainEqual(issueKeys.detail(KEY, 5)))
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument()
  })

  test('404 이면 일반 오류 토스트를 띄우고 상세를 새로 읽는다', async () => {
    const { user, queryClient } = renderScreen(card(), {
      handlers: [http.post(CANCEL_URL, () => HttpResponse.json({ message: 'gone' }, { status: 404 }))],
    })
    const invalidate = vi.spyOn(queryClient, 'invalidateQueries')
    await user.click(screen.getByTestId('agent-work-7-cancel'))
    await user.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: '정리' }))
    await waitFor(() => expect(invalidate.mock.calls.map((c) => c[0]?.queryKey)).toContainEqual(issueKeys.detail(KEY, 5)))
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument()
    await waitFor(() => expect(document.querySelector('[data-sonner-toast]')).not.toBeNull())
  })

  test('그 밖의 실패는 일반 오류 토스트를 띄운다', async () => {
    const { user } = renderScreen(card(), {
      handlers: [http.post(CANCEL_URL, () => HttpResponse.json({ message: 'boom' }, { status: 500 }))],
    })
    await user.click(screen.getByTestId('agent-work-7-cancel'))
    await user.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: '정리' }))
    await waitFor(() => expect(document.querySelector('[data-sonner-toast]')).not.toBeNull())
  })
})

// 마지막 보고 칸의 미시작·담당 AI 오프라인 경고(WP-3006) — AI 위임 작업 표·모바일 목록과 같은 글·툴팁.
describe('AgentWorkCard 미시작·오프라인(WP-3006)', () => {
  const rel = (min: number) => new Date(Date.now() - min * 60_000).toISOString()
  const base = (extra: Partial<AgentWorkView>): AgentWorkView =>
    ({
      worker: { id: 7, username: 'bot', name: '봇', kind: 'AGENT', active: true },
      tool: null,
      state: 'SUBMITTED',
      note: null,
      progress: null,
      stepsDone: null,
      stepsTotal: null,
      startedAt: rel(300),
      updatedAt: rel(121),
      stale: false,
      ...extra,
    }) as AgentWorkView

  test.each([false, true])('미시작 — 노란 ⚠ 와 시각, 넘겨받고 이후 시작 보고 없음 툴팁(stacked=%s)', (stacked) => {
    renderWithProviders(<AgentWorkCard list={[base({ unreported: true })]} onOpenChat={vi.fn()} stacked={stacked} />)
    const last = screen.getByTestId('agent-work-7-last')
    expect(last).toHaveTextContent(/^2시간 전$/)
    expect(last).toHaveAttribute('title', '넘겨받고 2시간 전 이후 시작 보고 없음')
    expect(last).toHaveClass('text-warning-text')
    expect(last.querySelector('svg')).not.toBeNull()
  })

  test('오프라인 — 빨간 「AI 오프라인」 + 끊긴 시각 툴팁, 시각을 모르면 하루 넘게 문구', () => {
    const { rerender } = renderWithProviders(
      <AgentWorkCard list={[base({ state: 'WORKING', workerOffline: true, workerOfflineSince: rel(185) })]} onOpenChat={vi.fn()} />,
    )
    const last = screen.getByTestId('agent-work-7-last')
    expect(last).toHaveTextContent(/^AI 오프라인$/)
    expect(last).toHaveAttribute('title', '담당 AI 오프라인 — 3시간 전부터 연결 끊김')
    expect(last).toHaveClass('text-destructive')
    rerender(<AgentWorkCard list={[base({ state: 'WORKING', workerOffline: true })]} onOpenChat={vi.fn()} />)
    expect(screen.getByTestId('agent-work-7-last')).toHaveAttribute('title', '담당 AI 오프라인 — 하루 넘게 연결 없음')
  })

  test('작업 예정(unreported 아님)은 마지막 보고 칸이 없다', () => {
    renderWithProviders(<AgentWorkCard list={[base({ unreported: false })]} onOpenChat={vi.fn()} />)
    expect(screen.queryByTestId('agent-work-7-last')).toBeNull()
  })
})
