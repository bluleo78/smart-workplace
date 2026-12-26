// WP-3383: 모바일 개인 보드의 「취소」 탭은 상태 필터에 취소가 있을 때만 보인다 — 화면 테스트(파일당 뷰포트 하나라 데스크톱 판정과 나눈다).
import { screen, within } from '@testing-library/react'
import { http, HttpResponse } from 'msw'
import { expect, test } from 'vitest'

import { PersonalProjectDetail } from '@/pages/projects/personal/PersonalProjectDetail'
import { renderMobileRoute } from '@/test/kits/mobile/mobileScreen'
import { mockViewport } from '@/test/viewport'

import { createIssue, createIssueSearchResponse } from '../../../../e2e/factories/issue.factory'
import { createProject } from '../../../../e2e/factories/project.factory'

mockViewport()

const KEY = 'PME'
const BASE = `/api/v1/projects/${KEY}`
const PROJECT = createProject({ id: 7, key: KEY, name: '개인 작업', type: 'PERSONAL', isDefault: true })

/** 할 일·취소 하나씩 있는 개인 보드를 query 로 연다. 목록은 status·statusId 를 백엔드처럼 거른다. */
function openBoard(query: string) {
  const issues = [
    createIssue({ id: 1, projectKey: KEY, number: 1, title: '할일카드', status: 'TODO', statusId: 1 }),
    createIssue({ id: 4, projectKey: KEY, number: 4, title: '취소카드', status: 'CANCELED', statusId: 4 }),
  ]
  return renderMobileRoute('/projects/:key', <PersonalProjectDetail project={PROJECT} onOpenCreate={() => {}} />, {
    path: `/projects/${KEY}?${query}`,
    handlers: [
      http.get(BASE, () => HttpResponse.json(PROJECT)),
      http.get(`${BASE}/issues`, ({ request }) => {
        const params = new URL(request.url).searchParams
        if (params.get('aiDelegation') === 'only') return HttpResponse.json(createIssueSearchResponse([]))
        const status = params.get('status')?.split(',')
        const statusIds = params.get('statusId')?.split(',').map(Number)
        return HttpResponse.json(
          createIssueSearchResponse(
            issues.filter((i) => (!status || status.includes(i.status)) && (!statusIds || statusIds.includes(i.statusId!))),
          ),
        )
      }),
      http.get(`${BASE}/types`, () => HttpResponse.json([])),
      http.get(`${BASE}/labels`, () => HttpResponse.json([])),
      http.get(`${BASE}/members`, () => HttpResponse.json([])),
      http.get(`${BASE}/saved-views`, () => HttpResponse.json([])),
    ],
  })
}

test('취소로 거른 보드에는 취소 탭과 카드가 보인다', async () => {
  openBoard('view=board&statusId=4')
  expect(await screen.findByTestId('issue-card-4')).toHaveTextContent('취소카드')
  expect(within(screen.getByTestId('board-tabs')).getByTestId('board-tab-4')).toBeInTheDocument()
})

test('필터가 없으면 취소 탭이 없다', async () => {
  openBoard('view=board')
  await screen.findByTestId('issue-card-1')
  expect(screen.getByTestId('board-tab-1')).toBeInTheDocument()
  expect(screen.queryByTestId('board-tab-4')).not.toBeInTheDocument()
  expect(screen.queryByTestId('issue-card-4')).not.toBeInTheDocument()
})
