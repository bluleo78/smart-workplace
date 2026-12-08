// 이니셔티브 「에픽 추가」 창과 에픽 상세 「상위 이니셔티브」(WP-2511) — 화면 단위(renderScreen + MSW).
import { screen, waitFor } from '@testing-library/react'
import { http, HttpResponse } from 'msw'
import { describe, expect, test, vi } from 'vitest'

import { AddInitiativeEpicDialog } from '@/pages/projects/components/AddInitiativeEpicDialog'
import { IssueParentSlot } from '@/pages/projects/components/IssueParentSlot'
import { epicRow } from '@/test/kits/projects/initiative'
import { openIssueDetailScreen } from '@/test/kits/projects/issueDetailScreen'
import { recordRequests } from '@/test/kits/projects/issueDetailStubs'
import { renderScreen } from '@/test/renderScreen'

import { createIssue, createIssueDetail, createIssueSearchResponse } from '../../../e2e/factories/issue.factory'
import { makeEpicType, systemTypes } from '../../../e2e/factories/issueType.factory'

const API = '/api/v1'
const INITIATIVE_TYPE = { id: 9, name: 'INITIATIVE', colorToken: 'TEAL', icon: 'Layers' }

const summary = {
  epicCount: 1, hiddenEpicCount: 0, childTotal: 0, childDone: 0, openCount: 0, startDate: null, dueDate: null,
  epics: [epicRow({ key: 'CLA-2805', number: 2805, title: '결제 개편' })],
}
const lookupItem = (projectKey: string, number: number, title: string) => ({ projectKey, number, title, status: 'TODO', type: makeEpicType() })

describe('에픽 추가 창', () => {
  function renderDialog(patch: (req: Request) => Promise<Response> | Response, lookupUrls: URL[] = []) {
    const onOpenChange = vi.fn()
    const view = renderScreen(<AddInitiativeEpicDialog projectKey="PLN" issueNumber={1} containedEpics={summary.epics} open onOpenChange={onOpenChange} />, {
      path: '/projects/PLN/issues/1',
      handlers: [
        http.get(`${API}/projects/PLN/issues/1/initiative-summary`, () => HttpResponse.json(summary)),
        http.get(`${API}/issues/lookup`, ({ request }) => {
          lookupUrls.push(new URL(request.url))
          return HttpResponse.json([lookupItem('CLA', 2805, '결제 개편'), lookupItem('SYN', 3, '동기화')])
        }),
        http.patch(`${API}/projects/SYN/issues/3/parent`, ({ request }) => patch(request)),
      ],
    })
    return { ...view, onOpenChange }
  }

  test('열린 에픽만 찾고(excludeFrom 없음) 이미 담긴 에픽은 빼며, 고르면 PATCH /parent {parentKey} 후 닫는다', async () => {
    const lookups: URL[] = []
    const bodies: unknown[] = []
    const { user, onOpenChange } = renderDialog(async (req) => {
      bodies.push(await req.json())
      return HttpResponse.json(createIssueDetail({ summary: createIssue({ number: 3 }) }))
    }, lookups)
    await user.type(await screen.findByTestId('initiative-add-epic-input'), '동')
    await screen.findByTestId('initiative-add-epic-option-SYN-3')
    expect(screen.queryByTestId('initiative-add-epic-option-CLA-2805')).not.toBeInTheDocument()
    const p = lookups[lookups.length - 1].searchParams
    expect(p.get('type')).toBe('EPIC')
    expect(p.get('openOnly')).toBe('true')
    expect(p.has('excludeFrom')).toBe(false)
    await user.click(screen.getByTestId('initiative-add-epic-option-SYN-3'))
    await waitFor(() => expect(bodies).toEqual([{ parentKey: 'PLN-1' }]))
    await waitFor(() => expect(onOpenChange).toHaveBeenCalledWith(false))
  })

  test('서버가 400 이면 서버 문구를 토스트로 알리고 창은 닫지 않는다', async () => {
    const { user, onOpenChange } = renderDialog(() => HttpResponse.json({ message: '이미 다른 이니셔티브에 담긴 에픽입니다' }, { status: 400 }))
    await user.type(await screen.findByTestId('initiative-add-epic-input'), '동')
    await user.click(await screen.findByTestId('initiative-add-epic-option-SYN-3'))
    expect(await screen.findByText('이미 다른 이니셔티브에 담긴 에픽입니다')).toBeInTheDocument()
    expect(onOpenChange).not.toHaveBeenCalled()
  })
})

describe('에픽 상세 — 상위 이니셔티브', () => {
  test('상위 칸 라벨이 「상위 이니셔티브」이고 후보 요청이 type=INITIATIVE, 고르면 PATCH /parent {parentKey}', async () => {
    const lookups: URL[] = []
    const bodies: unknown[] = []
    const { user } = renderScreen(<IssueParentSlot projectKey="SYN" issueNumber={3} parent={null} isSubtask={false} isEpic />, {
      path: '/projects/SYN/issues/3',
      handlers: [
        http.get(`${API}/projects/SYN/types`, () => HttpResponse.json(systemTypes())),
        http.get(`${API}/projects/SYN/issues`, () => HttpResponse.json(createIssueSearchResponse([]))),
        http.get(`${API}/issues/lookup`, ({ request }) => {
          lookups.push(new URL(request.url))
          return HttpResponse.json([{ projectKey: 'PLN', number: 1, title: '분기 계획', status: 'TODO', type: INITIATIVE_TYPE }])
        }),
        http.patch(`${API}/projects/SYN/issues/3/parent`, async ({ request }) => {
          bodies.push(await request.json())
          return HttpResponse.json(createIssueDetail({ summary: createIssue({ number: 3 }) }))
        }),
      ],
    })
    expect(screen.getByText('상위 이니셔티브')).toBeInTheDocument()
    await user.click(screen.getByTestId('issue-parent-edit'))
    await user.type(await screen.findByTestId('parent-number-input'), '분기')
    await user.click(await screen.findByTestId('parent-other-epic-option-PLN-1'))
    expect(lookups.every((u) => u.searchParams.get('type') === 'INITIATIVE')).toBe(true)
    await waitFor(() => expect(bodies).toEqual([{ parentKey: 'PLN-1' }]))
  })

  test('후보가 없으면 「연결할 이니셔티브가 없어요」', async () => {
    const { user } = renderScreen(<IssueParentSlot projectKey="SYN" issueNumber={3} parent={null} isSubtask={false} isEpic />, {
      path: '/projects/SYN/issues/3',
      handlers: [
        http.get(`${API}/projects/SYN/types`, () => HttpResponse.json(systemTypes())),
        http.get(`${API}/projects/SYN/issues`, () => HttpResponse.json(createIssueSearchResponse([]))),
        http.get(`${API}/issues/lookup`, () => HttpResponse.json([])),
      ],
    })
    await user.click(screen.getByTestId('issue-parent-edit'))
    await user.type(await screen.findByTestId('parent-number-input'), '없는')
    expect(await screen.findByText('연결할 이니셔티브가 없어요')).toBeInTheDocument()
  })

  test('에픽 상세 레일에 「상위 이니셔티브」 칸이 있다', async () => {
    const requests = recordRequests()
    await openIssueDetailScreen({
      key: 'SYN',
      detail: createIssueDetail({ summary: createIssue({ projectKey: 'SYN', number: 3, type: makeEpicType() }) }),
    })
    expect(await screen.findByTestId('issue-parent-slot')).toHaveTextContent('상위 이니셔티브')
    expect(requests.count('GET', /initiative-summary/)).toBe(0)
  })

  test('일반 이슈 슬롯은 「상위 에픽」·EPIC 후보(회귀)', async () => {
    const lookups: URL[] = []
    const { user } = renderScreen(<IssueParentSlot projectKey="WP" issueNumber={50} parent={null} isSubtask={false} />, {
      path: '/projects/WP/issues/50',
      handlers: [
        http.get(`${API}/projects/WP/types`, () => HttpResponse.json(systemTypes())),
        http.get(`${API}/projects/WP/issues`, () => HttpResponse.json(createIssueSearchResponse([]))),
        http.get(`${API}/issues/lookup`, ({ request }) => {
          lookups.push(new URL(request.url))
          return HttpResponse.json([])
        }),
      ],
    })
    expect(screen.getByText('상위 에픽')).toBeInTheDocument()
    await user.click(screen.getByTestId('issue-parent-edit'))
    await user.type(await screen.findByTestId('parent-number-input'), '계획')
    await waitFor(() => expect(lookups.length).toBeGreaterThan(0))
    expect(lookups.every((u) => u.searchParams.get('type') === 'EPIC')).toBe(true)
  })
})
