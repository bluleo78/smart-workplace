// 이니셔티브 「에픽 추가」 창과 에픽 상세 「상위 이니셔티브」(WP-2511) — 화면 단위(renderScreen + MSW).
import { screen, waitFor } from '@testing-library/react'
import { delay, http, HttpResponse } from 'msw'
import { describe, expect, test, vi } from 'vitest'

import { issueKeys } from '@/hooks/queries/useIssues'
import { AddInitiativeEpicDialog } from '@/pages/projects/components/AddInitiativeEpicDialog'
import { IssueParentSlot } from '@/pages/projects/components/IssueParentSlot'
import { epicRow } from '@/test/kits/projects/initiative'
import { openIssueDetailScreen } from '@/test/kits/projects/issueDetailScreen'
import { recordRequests } from '@/test/kits/projects/issueDetailStubs'
import { renderScreen } from '@/test/renderScreen'
import type { IssueTypeSummary } from '@/types/issueType'

import { createIssue, createIssueDetail, createIssueSearchResponse } from '../../../e2e/factories/issue.factory'
import { makeEpicType, systemTypes } from '../../../e2e/factories/issueType.factory'

const API = '/api/v1'
const INITIATIVE_TYPE: IssueTypeSummary = { id: 9, name: 'INITIATIVE', colorToken: 'TEAL', icon: 'Layers' }

const summary = {
  epicCount: 1, hiddenEpicCount: 0, childTotal: 0, childDone: 0, openCount: 0, startDate: null, dueDate: null,
  epics: [epicRow({ key: 'CLA-2805', number: 2805, title: '결제 개편' })],
}
const lookupItem = (projectKey: string, number: number, title: string) => ({ projectKey, number, title, status: 'TODO', type: makeEpicType() })

describe('에픽 추가 창', () => {
  function renderDialog(
    patch: (req: Request) => Promise<Response> | Response,
    lookupUrls: URL[] = [],
    lookup: () => Response = () => HttpResponse.json([lookupItem('CLA', 2805, '결제 개편'), lookupItem('SYN', 3, '동기화')]),
  ) {
    const onOpenChange = vi.fn()
    const view = renderScreen(<AddInitiativeEpicDialog projectKey="PLN" issueNumber={1} containedEpics={summary.epics} open onOpenChange={onOpenChange} />, {
      path: '/projects/PLN/issues/1',
      handlers: [
        http.get(`${API}/projects/PLN/issues/1/initiative-summary`, () => HttpResponse.json(summary)),
        http.get(`${API}/issues/lookup`, ({ request }) => {
          lookupUrls.push(new URL(request.url))
          return lookup()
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
  test('창을 열면 입력 전에 「에픽 키나 제목을 입력하세요」 안내가 보인다(WP-2511 리뷰 후속)', async () => {
    renderDialog(() => HttpResponse.json({}))
    expect(await screen.findByText('에픽 키나 제목을 입력하세요')).toBeInTheDocument()
  })

  test('찾은 에픽이 모두 이미 담긴 것이면 「없음」 대신 더 좁혀 찾으라고 한다(WP-2511 리뷰 후속)', async () => {
    const { user } = renderDialog(() => HttpResponse.json({}), [], () => HttpResponse.json([lookupItem('CLA', 2805, '결제 개편')]))
    await user.type(await screen.findByTestId('initiative-add-epic-input'), '결제')
    expect(await screen.findByText('찾은 에픽이 모두 이미 담겨 있습니다 — 키나 제목을 더 자세히 입력하세요')).toBeInTheDocument()
    expect(screen.queryByText('담을 수 있는 에픽이 없습니다')).not.toBeInTheDocument()
  })

  test('찾은 것이 없으면 「담을 수 있는 에픽이 없습니다」', async () => {
    const { user } = renderDialog(() => HttpResponse.json({}), [], () => HttpResponse.json([]))
    await user.type(await screen.findByTestId('initiative-add-epic-input'), '없는')
    expect(await screen.findByText('담을 수 있는 에픽이 없습니다')).toBeInTheDocument()
  })

  test('담으면 이 이니셔티브와 옛 이니셔티브의 상세도 다시 읽게 무효화한다(WP-2511 리뷰 후속)', async () => {
    const { user, queryClient } = renderDialog(() => HttpResponse.json(createIssueDetail({ summary: createIssue({ number: 3 }) })))
    // 에픽 SYN-3 은 옛 이니셔티브 OLD-5 에 담겨 있었다 — 다른 프로젝트 에픽이라 에픽 상세·목록 캐시가 없어도 옛 이니셔티브 상세를 다시 읽는다.
    const initiativeDetail = (projectKey: string, number: number) =>
      createIssueDetail({ summary: createIssue({ projectKey, number, type: INITIATIVE_TYPE }) })
    queryClient.setQueryData(issueKeys.detail('PLN', 1), initiativeDetail('PLN', 1))
    queryClient.setQueryData(issueKeys.detail('OLD', 5), initiativeDetail('OLD', 5))
    // 이니셔티브가 아닌 상세는 건드리지 않는다.
    queryClient.setQueryData(issueKeys.detail('OLD', 6), createIssueDetail({ summary: createIssue({ projectKey: 'OLD', number: 6 }) }))
    await user.type(await screen.findByTestId('initiative-add-epic-input'), '동')
    await user.click(await screen.findByTestId('initiative-add-epic-option-SYN-3'))
    await waitFor(() => expect(queryClient.getQueryState(issueKeys.detail('PLN', 1))?.isInvalidated).toBe(true))
    expect(queryClient.getQueryState(issueKeys.detail('OLD', 5))?.isInvalidated).toBe(true)
    expect(queryClient.getQueryState(issueKeys.detail('OLD', 6))?.isInvalidated).toBe(false)
  })

  test('찾기 요청이 실패하면 「없음」 대신 실패를 알린다(WP-2511 리뷰 후속)', async () => {
    const { user } = renderDialog(() => HttpResponse.json({}), [], () => HttpResponse.json({ message: '서버 오류' }, { status: 500 }))
    await user.type(await screen.findByTestId('initiative-add-epic-input'), '결제')
    expect(await screen.findByText('에픽을 찾지 못했습니다 — 잠시 뒤 다시 입력해 보세요', {}, { timeout: 8000 })).toBeInTheDocument()
    expect(screen.queryByText('담을 수 있는 에픽이 없습니다')).not.toBeInTheDocument()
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

  test('후보가 없으면 「연결할 이니셔티브가 없습니다」', async () => {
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
    expect(await screen.findByText('연결할 이니셔티브가 없습니다')).toBeInTheDocument()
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

  test('같은 프로젝트 이니셔티브 후보에는 에픽 색 점을 그리지 않는다(WP-2511 리뷰 후속)', async () => {
    const initiative = createIssue({ projectKey: 'SYN', number: 7, title: '분기 계획', type: INITIATIVE_TYPE })
    const { user } = renderScreen(<IssueParentSlot projectKey="SYN" issueNumber={3} parent={null} isSubtask={false} isEpic />, {
      path: '/projects/SYN/issues/3',
      handlers: [
        http.get(`${API}/projects/SYN/types`, () => HttpResponse.json([...systemTypes(), INITIATIVE_TYPE])),
        http.get(`${API}/projects/SYN/issues`, () => HttpResponse.json(createIssueSearchResponse([initiative]))),
        http.get(`${API}/issues/lookup`, () => HttpResponse.json([])),
      ],
    })
    await user.click(screen.getByTestId('issue-parent-edit'))
    expect(await screen.findByTestId('parent-epic-option-7')).toBeInTheDocument()
    expect(screen.queryByTestId('epic-color-dot-7')).not.toBeInTheDocument()
  })

  test('이니셔티브 후보를 불러오는 동안 「이니셔티브를 불러오는 중…」(WP-2511 리뷰 후속)', async () => {
    const { user } = renderScreen(<IssueParentSlot projectKey="SYN" issueNumber={3} parent={null} isSubtask={false} isEpic />, {
      path: '/projects/SYN/issues/3',
      handlers: [
        http.get(`${API}/projects/SYN/types`, () => HttpResponse.json([...systemTypes(), INITIATIVE_TYPE])),
        http.get(`${API}/projects/SYN/issues`, async () => {
          await delay('infinite')
          return HttpResponse.json(createIssueSearchResponse([]))
        }),
      ],
    })
    await user.click(screen.getByTestId('issue-parent-edit'))
    expect(await screen.findByText('이니셔티브를 불러오는 중…')).toBeInTheDocument()
  })
})
