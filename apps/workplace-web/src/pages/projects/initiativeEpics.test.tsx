// 이니셔티브 담긴 에픽 영역(WP-2511) — 요약·에픽 행·볼 수 없는 에픽·빼기·미완료 이슈(더 보기·접기)와 이슈 상세 연결.
// 모바일 형식은 뷰포트가 파일 하나에 하나라 initiativeEpicsMobile.test.tsx 로 나눴다.
import { screen, waitFor, within } from '@testing-library/react'
import { http, HttpResponse } from 'msw'
import { describe, expect, test } from 'vitest'

import { InitiativeEpicsSection } from '@/pages/projects/components/InitiativeEpicsSection'
import { epicRow } from '@/test/kits/projects/initiative'
import { openIssueDetailScreen } from '@/test/kits/projects/issueDetailScreen'
import { recordRequests } from '@/test/kits/projects/issueDetailStubs'
import { renderScreen } from '@/test/renderScreen'
import type { InitiativeSummaryResponse } from '@/types/issue'

import { createIssue, createIssueDetail } from '../../../e2e/factories/issue.factory'
import { makeEpicType } from '../../../e2e/factories/issueType.factory'

const API = '/api/v1'
const BASE = `${API}/projects/PLN/issues/1`

const summary = (over: Partial<InitiativeSummaryResponse> = {}): InitiativeSummaryResponse => ({
  epicCount: 3, hiddenEpicCount: 1, childTotal: 10, childDone: 4, openCount: 6, startDate: '2026-11-03', dueDate: '2027-01-29',
  epics: [
    epicRow({ key: 'CLA-2805', number: 2805, title: '결제 개편', childTotal: 5, childDone: 2, openCount: 3, startDate: '2026-11-03', dueDate: '2027-01-29' }),
    epicRow({ key: 'SYN-3', projectKey: 'SYN', number: 3, title: '동기화' }),
  ],
  ...over,
})

const openIssue = (n: number) => ({
  key: `CLA-${n}`, projectKey: 'CLA', number: n, title: `미완료 ${n}`, status: 'TODO', statusName: '할 일', statusColor: 'gray', epicKey: 'CLA-2805',
})

function renderSection(handlers: ReturnType<typeof http.get>[]) {
  return renderScreen(<InitiativeEpicsSection projectKey="PLN" issueNumber={1} disabled={false} />, {
    path: '/projects/PLN/issues/1',
    handlers,
  })
}

describe('InitiativeEpicsSection', () => {
  test('요약·에픽 행·볼 수 없는 에픽을 보인다', async () => {
    renderSection([
      http.get(`${BASE}/initiative-summary`, () => HttpResponse.json(summary())),
      http.get(`${BASE}/initiative-open-issues`, () => HttpResponse.json({ items: [], nextCursor: null })),
    ])
    expect(await screen.findByText('담긴 에픽 3')).toBeInTheDocument()
    await screen.findByTestId('initiative-epic-row-CLA-2805')
    const progress = screen.getByTestId('initiative-summary-progress')
    expect(progress).toHaveTextContent('4/10')
    expect(progress).toHaveTextContent('40%')
    expect(screen.getByTestId('initiative-summary-period')).toHaveTextContent('11월 3일')
    expect(screen.getByTestId('initiative-summary-period')).toHaveTextContent('1월 29일')
    expect(screen.getByTestId('initiative-summary-open')).toHaveTextContent('6')
    expect(screen.getByTestId('initiative-hidden-epics')).toHaveTextContent('볼 수 없는 에픽 1건')
    const row = screen.getByTestId('initiative-epic-row-CLA-2805')
    expect(within(row).getByRole('link', { name: '결제 개편' })).toHaveAttribute('href', '/projects/CLA/issues/2805')
    expect(row).toHaveTextContent('2/5')
    expect(row).toHaveTextContent('40%')
    expect(screen.getByTestId('initiative-epic-open-CLA-2805')).toHaveTextContent('미완료 3')
    expect(screen.getByTestId('initiative-epic-open-SYN-3')).toHaveTextContent('미완료 0')
    expect(screen.getByTestId('initiative-epic-period-SYN-3')).toHaveTextContent('—')
  })

  test('한쪽 날짜만 있으면 단일 날짜가 아니라 「시작 ~」로 열린 기간을 보인다', async () => {
    renderSection([
      http.get(`${BASE}/initiative-summary`, () =>
        HttpResponse.json(
          summary({
            dueDate: null,
            epics: [epicRow({ key: 'CLA-2805', number: 2805, startDate: '2026-11-03', dueDate: null })],
          }),
        ),
      ),
      http.get(`${BASE}/initiative-open-issues`, () => HttpResponse.json({ items: [], nextCursor: null })),
    ])
    await screen.findByTestId('initiative-epic-row-CLA-2805')
    expect(screen.getByTestId('initiative-summary-period')).toHaveTextContent('11월 3일 ~')
    expect(screen.getByTestId('initiative-epic-period-CLA-2805')).toHaveTextContent('11월 3일 ~')
  })

  test('미완료 이슈를 받지 못하면 오류 상태를 보인다', async () => {
    renderSection([
      http.get(`${BASE}/initiative-summary`, () => HttpResponse.json(summary())),
      http.get(`${BASE}/initiative-open-issues`, () => HttpResponse.json({ message: 'boom' }, { status: 500 })),
    ])
    expect(await screen.findByTestId('initiative-open-load-error', {}, { timeout: 5000 })).toBeInTheDocument()
  })

  test('빈 이니셔티브 — 요약은 —, 행·미완료 토글 없음, 에픽 추가는 있다', async () => {
    renderSection([
      http.get(`${BASE}/initiative-summary`, () =>
        HttpResponse.json(summary({ epicCount: 0, hiddenEpicCount: 0, childTotal: 0, childDone: 0, openCount: 0, startDate: null, dueDate: null, epics: [] })),
      ),
    ])
    expect(await screen.findByText('담긴 에픽 0')).toBeInTheDocument()
    for (const id of ['progress', 'period', 'open']) {
      expect(screen.getByTestId(`initiative-summary-${id}`)).toHaveTextContent('—')
    }
    expect(screen.queryByTestId('initiative-open-toggle')).not.toBeInTheDocument()
    expect(screen.queryByTestId('initiative-hidden-epics')).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: '에픽 추가' })).toBeInTheDocument()
  })

  test('미완료 이슈 — 더 보기는 cursor 로 이어 받아 누적하고, 토글로 접는다', async () => {
    const requests = recordRequests()
    const { user } = renderSection([
      http.get(`${BASE}/initiative-summary`, () => HttpResponse.json(summary())),
      http.get(`${BASE}/initiative-open-issues`, ({ request }) => {
        const cursor = new URL(request.url).searchParams.get('cursor')
        return HttpResponse.json(cursor === 'c1' ? { items: [openIssue(11)], nextCursor: null } : { items: [openIssue(10)], nextCursor: 'c1' })
      }),
    ])
    await screen.findByTestId('initiative-open-row-CLA-10')
    await user.click(screen.getByRole('button', { name: '더 보기' }))
    await screen.findByTestId('initiative-open-row-CLA-11')
    expect(screen.getByTestId('initiative-open-row-CLA-10')).toBeInTheDocument()
    expect(requests.last('GET', `${BASE}/initiative-open-issues`)?.search.get('cursor')).toBe('c1')
    expect(screen.queryByRole('button', { name: '더 보기' })).not.toBeInTheDocument()

    const toggle = screen.getByTestId('initiative-open-toggle')
    expect(toggle).toHaveAttribute('aria-expanded', 'true')
    await user.click(toggle)
    expect(toggle).toHaveAttribute('aria-expanded', 'false')
    expect(screen.queryByTestId('initiative-open-row-CLA-10')).not.toBeInTheDocument()
  })

  test('빼기 — PATCH /parent {parentNumber:null}', async () => {
    const patches: unknown[] = []
    const { user } = renderSection([
      http.get(`${BASE}/initiative-summary`, () => HttpResponse.json(summary())),
      http.get(`${BASE}/initiative-open-issues`, () => HttpResponse.json({ items: [], nextCursor: null })),
      http.patch(`${API}/projects/CLA/issues/2805/parent`, async ({ request }) => {
        patches.push(await request.json())
        return HttpResponse.json(createIssueDetail({ summary: createIssue({ number: 2805 }) }))
      }) as never,
    ])
    await user.click(await screen.findByRole('button', { name: 'CLA-2805 빼기' }))
    await waitFor(() => expect(patches).toEqual([{ parentNumber: null }]))
  })
})

describe('이슈 상세 연결', () => {
  test('INITIATIVE 상세는 담긴 에픽 영역을 보이고 하위 이슈 영역은 없다', async () => {
    await openIssueDetailScreen({
      key: 'PLN',
      detail: createIssueDetail({
        summary: createIssue({ projectKey: 'PLN', number: 1, type: { id: 9, name: 'INITIATIVE', colorToken: 'TEAL', icon: 'Layers' } }),
      }),
      extra: [
        http.get(`${BASE}/initiative-summary`, () => HttpResponse.json(summary())),
        http.get(`${BASE}/initiative-open-issues`, () => HttpResponse.json({ items: [], nextCursor: null })),
      ],
    })
    expect(await screen.findByTestId('initiative-epics-section')).toBeInTheDocument()
    expect(screen.queryByTestId('issue-children-section')).not.toBeInTheDocument()
    expect(screen.queryByTestId('issue-parent-edit')).not.toBeInTheDocument()
  })

  test('에픽 추가·빼기는 워크플로 편집 권한(상위 칸과 같은 권한)에 따른다', async () => {
    await openIssueDetailScreen({
      key: 'PLN',
      detail: createIssueDetail({
        summary: createIssue({ projectKey: 'PLN', number: 1, type: { id: 9, name: 'INITIATIVE', colorToken: 'TEAL', icon: 'Layers' } }),
        viewerCanEditContent: true,
        viewerCanEditWorkflow: false,
      }),
      extra: [
        http.get(`${BASE}/initiative-summary`, () => HttpResponse.json(summary())),
        http.get(`${BASE}/initiative-open-issues`, () => HttpResponse.json({ items: [], nextCursor: null })),
      ],
    })
    expect(await screen.findByTestId('initiative-add-epic')).toBeDisabled()
  })

  test('EPIC 상세는 initiative-summary 를 부르지 않는다', async () => {
    const requests = recordRequests()
    await openIssueDetailScreen({
      key: 'PLN',
      detail: createIssueDetail({ summary: createIssue({ projectKey: 'PLN', number: 1, type: makeEpicType() }) }),
    })
    expect(screen.queryByTestId('initiative-epics-section')).not.toBeInTheDocument()
    expect(requests.count('GET', /initiative-summary/)).toBe(0)
  })
})

// WP-2776 — 말줄임(truncate)으로 잘리는 에픽·미완료 이슈 제목은 호버로 전체를 읽을 수 있게 title 을 단다.
describe('InitiativeEpicsSection — 잘린 제목 툴팁(WP-2776)', () => {
  test('에픽 행·미완료 이슈 행 제목 링크에 전체 제목을 title 로 단다', async () => {
    renderSection([
      http.get(`${BASE}/initiative-summary`, () => HttpResponse.json(summary())),
      http.get(`${BASE}/initiative-open-issues`, () => HttpResponse.json({ items: [openIssue(10)], nextCursor: null })),
    ])
    const epicRowEl = await screen.findByTestId('initiative-epic-row-CLA-2805')
    expect(within(epicRowEl).getByRole('link', { name: '결제 개편' })).toHaveAttribute('title', '결제 개편')
    const openRow = await screen.findByTestId('initiative-open-row-CLA-10')
    expect(within(openRow).getByRole('link', { name: '미완료 10' })).toHaveAttribute('title', '미완료 10')
  })
})
