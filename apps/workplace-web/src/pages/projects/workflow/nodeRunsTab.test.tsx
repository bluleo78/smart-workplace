// 노드 서랍 「실행」 탭 — 진행 중·최근 두 구역, 모두 보기 링크, 빈 상태, 탭 열기 전 무요청(WP-2179, 옛 nodeRecentRuns 이어받음).
import { act, screen, within } from '@testing-library/react'
import { http, HttpResponse } from 'msw'
import { expect, it, vi } from 'vitest'

import { renderScreen } from '@/test/renderScreen'

import { NodeRunsTab } from './NodeRunsTab'

const base = '/api/v1'
const item = (runId: number) => ({
  runId, issueId: runId * 10, issueNumber: runId * 10, issueKey: 'WP-' + runId, title: '제목 ' + runId, status: 'WAITING', currentNode: 'b',
  currentNodeName: '검토', assignees: [], enteredAt: new Date(Date.now() - 10 * 60_000 - 5000).toISOString(), startedAt: '2026-11-20T00:00:00Z', versionNo: 2,
})
const visit = (runId: number, outcomeName: string | null = '제출') => ({
  runId, issueId: runId * 10, issueKey: 'DFB-' + runId, title: '방문 ' + runId, outcome: 'submit', outcomeName,
  enteredAt: new Date(Date.now() - 24 * 3600_000 - 42 * 60_000).toISOString(), leftAt: new Date(Date.now() - 24 * 3600_000).toISOString(),
})

function setup(runs: object[], visits: object[], enabled = true, path = '/projects/WP/workflow?workflow=7&view=graph&run=99') {
  const runUrls: URL[] = []
  const visitUrls: URL[] = []
  const view = renderScreen(<NodeRunsTab workflowId={42} nodeKey="develop" enabled={enabled} />, {
    path,
    handlers: [
      http.get(base + '/workflows/42/runs', ({ request }) => {
        runUrls.push(new URL(request.url))
        return HttpResponse.json({ items: runs, nextCursor: null })
      }),
      http.get(base + '/workflows/42/node-visits', ({ request }) => {
        visitUrls.push(new URL(request.url))
        return HttpResponse.json(visits)
      }),
    ],
  })
  return { ...view, runUrls, visitUrls }
}

it('nodeRunsTab_showsActiveAndRecent', async () => {
  const { runUrls, visitUrls } = setup([item(1), item(2)], [visit(8), visit(7, '질문')])
  expect(await screen.findByText('WP-1')).toBeVisible()
  const active = screen.getByRole('region', { name: '진행 중' })
  expect(within(active).getAllByRole('listitem')).toHaveLength(2)
  expect(within(active).getAllByText('10분째')).toHaveLength(2)
  expect(within(active).getAllByText('사람 차례')).toHaveLength(2)
  const recent = await screen.findByRole('region', { name: '최근' })
  expect(await within(recent).findByText('DFB-8')).toBeVisible()
  expect(within(recent).getAllByRole('listitem')).toHaveLength(2)
  expect(within(recent).getByText('제출')).toBeVisible()
  expect(within(recent).getAllByText(/^42분 · /)).toHaveLength(2)
  expect(runUrls[0].searchParams.get('node')).toBe('develop')
  expect(runUrls[0].searchParams.get('status')).toBe('ACTIVE')
  expect(visitUrls[0].searchParams.get('node')).toBe('develop')
  expect(screen.queryByText('지금 이 노드에 있는 실행')).toBeNull()
  // 줄 링크는 지금 주소를 지키고 view=runs·run·node 를 건다
  const row = new URL(screen.getByText('WP-1').closest('a')!.getAttribute('href')!, 'http://x')
  expect(row.searchParams.get('workflow')).toBe('7')
  expect(row.searchParams.get('view')).toBe('runs')
  expect(row.searchParams.get('run')).toBe('1')
  expect(row.searchParams.get('node')).toBe('develop')
})

it('nodeRunsTab_seeAllLink_keepsWorkflowAndSetsNode', async () => {
  setup([item(1)], [visit(8)])
  const all = new URL((await screen.findByText('모두 보기')).getAttribute('href')!, 'http://x')
  expect(all.searchParams.get('workflow')).toBe('7')
  expect(all.searchParams.get('view')).toBe('runs')
  expect(all.searchParams.get('node')).toBe('develop')
  expect(all.searchParams.has('run')).toBe(false)
})

it('nodeRunsTab_empty_showsNone', async () => {
  setup([], [])
  expect(await within(await screen.findByRole('region', { name: '진행 중' })).findByText('없음')).toBeVisible()
  expect(await within(screen.getByRole('region', { name: '최근' })).findByText('없음')).toBeVisible()
})

it('nodeRunsTab_notFetchedUntilTabOpen', async () => {
  const { runUrls, visitUrls } = setup([item(1)], [visit(8)], false)
  expect(await screen.findAllByText('불러오는 중…')).toHaveLength(2)
  // 「요청이 없다」는 부재 확인이라 일이 일어날 틈이 필요하다 — 고정 대기 100ms 는 첫 조회가 나갔다면 충분히 잡히는 길이(조건이 없어 폴링 불가)
  await new Promise((r) => setTimeout(r, 100))
  expect(runUrls).toHaveLength(0)
  expect(visitUrls).toHaveLength(0)
})

it('nodeRunsTab_error_retry', async () => {
  let fail = true
  const { user } = renderScreen(<NodeRunsTab workflowId={42} nodeKey="develop" enabled />, {
    handlers: [
      http.get(base + '/workflows/42/runs', () => (fail ? new HttpResponse(null, { status: 500 }) : HttpResponse.json({ items: [item(1)], nextCursor: null }))),
      http.get(base + '/workflows/42/node-visits', () => HttpResponse.json([])),
    ],
  })
  const retry = await screen.findByRole('button', { name: '다시 시도' })
  fail = false
  await user.click(retry)
  expect(await screen.findByText('WP-1')).toBeVisible()
})

// 결과 이름이 없으면(null) 영어 키를 내지 않고 머문 시간·언제만 보인다
it('nodeRunsTab_nullOutcomeName_hidesKey', async () => {
  setup([], [visit(9, null)])
  const recent = await screen.findByRole('region', { name: '최근' })
  expect(await within(recent).findByText('DFB-9')).toBeVisible()
  expect(within(recent).queryByText('submit')).toBeNull()
  expect(within(recent).getByText(/^42분 · /)).toBeVisible()
})

// 리뷰 #6 — 탭을 열어 둔 채 시간이 흐르면 「N분째」가 1분마다 늘어난다(목록을 다시 읽지 않아도)
it('nodeRunsTab_stayMinutes_tickEveryMinute', async () => {
  // setTimeout 은 MSW·RTL 이 쓰므로 진짜로 두고 interval·Date 만 가짜로
  vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval', 'Date'] })
  try {
    setup([item(1)], [])
    const active = await screen.findByRole('region', { name: '진행 중' })
    expect(await within(active).findByText('10분째')).toBeVisible()
    act(() => { vi.advanceTimersByTime(60_000) })
    expect(within(active).getByText('11분째')).toBeVisible()
  } finally {
    vi.useRealTimers()
  }
})
