// 모바일 타일 요약 — 「이슈 목록」의 저장한 뷰 모드(WP-2319)가 데스크톱 본문과 같은 데이터·문구를 쓰는지, 「드라이브」가 끊김을 알리는지(WP-3565) 본다.
import { screen } from '@testing-library/react'
import { http, HttpResponse } from 'msw'
import { describe, expect, test } from 'vitest'

import { LIST_PAUSED_LABEL } from '@/hooks/useNextPageRequest'
import { controlOnline } from '@/test/offline'
import { renderScreen } from '@/test/renderScreen'
import type { AccessibleSavedView } from '@/types/savedView'

import { DriveSummary, IssueListSummary } from './catalogSummaries'

const API = '/api/v1'
const view = (over: Partial<AccessibleSavedView> & { id: number }): AccessibleSavedView => ({
  name: '뷰', query: '', visibility: 'PRIVATE', mine: true, projectId: 1, projectKey: 'CLA', projectName: 'CLA', ...over,
})
const page = { items: [{ id: 1, projectKey: 'CLA', number: 5, title: '뷰 결과 이슈', status: 'TODO', statusName: '할 일' }], nextCursor: null, hasMore: false }
const ui = (params: Record<string, unknown>) => (
  <IssueListSummary params={params} render={(d) => <div data-testid="s">{d.status}|{d.count ?? ''}|{d.prefix}{d.text}</div>} />
)

test('뷰 모드는 뷰 결과로 요약하고 내 이슈(/me/issues assignee)를 부르지 않는다', async () => {
  const mine: URL[] = []
  const proj: URL[] = []
  renderScreen(ui({ savedViewId: 3 }), {
    handlers: [
      http.get(`${API}/me/saved-views/accessible`, () => HttpResponse.json([view({ id: 3, query: 'priority=HIGH' })])),
      http.get(`${API}/me/issues`, ({ request }) => { mine.push(new URL(request.url)); return HttpResponse.json(page) }),
      http.get(`${API}/projects/CLA/issues`, ({ request }) => { proj.push(new URL(request.url)); return HttpResponse.json(page) }),
    ],
  })
  expect(await screen.findByText(/뷰 결과 이슈/)).toHaveTextContent('ready|1|CLA-5뷰 결과 이슈')
  expect(proj[0].searchParams.get('priority')).toBe('HIGH')
  expect(mine).toHaveLength(0)
})

test('뷰가 목록에 없으면 데스크톱과 같은 문구', async () => {
  renderScreen(ui({ savedViewId: 99 }), { handlers: [http.get(`${API}/me/saved-views/accessible`, () => HttpResponse.json([]))] })
  const el = await screen.findByTestId('s')
  await screen.findByText(/뷰를 찾을 수 없음/)
  expect(el).toHaveTextContent('설정에서 다른 뷰를 고르세요')
})

test('뷰 목록 조회가 실패하면 오류 상태', async () => {
  renderScreen(ui({ savedViewId: 3 }), { handlers: [http.get(`${API}/me/saved-views/accessible`, () => new HttpResponse(null, { status: 500 }))] })
  expect(await screen.findByText(/^error/)).toBeInTheDocument()
})

test('뷰 목록을 받는 동안은 로딩', () => {
  renderScreen(ui({ savedViewId: 3 }), { handlers: [http.get(`${API}/me/saved-views/accessible`, () => new Promise<never>(() => {}))] })
  expect(screen.getByTestId('s')).toHaveTextContent(/^loading/)
})

test('savedViewId 없으면 기존처럼 /me/issues', async () => {
  renderScreen(ui({ assignee: 'me' }), { handlers: [http.get(`${API}/me/issues`, () => HttpResponse.json(page))] })
  expect(await screen.findByText(/뷰 결과 이슈/)).toBeInTheDocument()
})

describe('드라이브 요약 — 연결이 끊긴 채 열기(WP-3565)', () => {
  const { goOffline, goOnline } = controlOnline()

  test('「드라이브 공간 없음」이 아니라 끊김을 알리고, 다시 연결되면 공간 이름을 보인다', async () => {
    goOffline()
    renderScreen(<DriveSummary render={(d) => <div data-testid="s">{d.status}|{d.text}</div>} />, {
      handlers: [
        http.get(`${API}/drive/spaces`, () =>
          HttpResponse.json([{ id: 1, name: '디자인팀', type: 'TEAM', ownerId: 1, role: 'VIEWER', archived: false, createdAt: '2024-01-01T00:00:00Z' }]),
        ),
      ],
    })
    expect(await screen.findByText(LIST_PAUSED_LABEL)).toBeInTheDocument()
    expect(screen.queryByText('드라이브 공간 없음')).toBeNull()

    goOnline()
    expect(await screen.findByText(/디자인팀/)).toBeInTheDocument()
    expect(screen.queryByText(LIST_PAUSED_LABEL)).toBeNull()
  })
})
