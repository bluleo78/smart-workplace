// 보드 보기의 「내보내기」(WP-2314) — 필터 막대만 띄워 ?view=board 에서 단추가 보이고, 열 설정을 저장해 둬도 cols 없이 요청하는지 본다.
import { screen, waitFor } from '@testing-library/react'
import { http, HttpResponse } from 'msw'
import { describe, expect, test } from 'vitest'

import { renderScreen } from '@/test/renderScreen'

import { createMember } from '../../../../e2e/factories/project.factory'
import { seedStatuses } from '../../../../e2e/factories/projectStatus.factory'
import { IssueFilterBar } from './IssueFilterBar'

const API = '/api/v1/projects/WP'

/** 필터 막대가 부르는 조회 목(상태·멤버·분류 목록·그룹 총계). */
function handlers(groups: { key: string; count: number }[]) {
  return [
    http.get(`${API}/statuses`, () => HttpResponse.json(seedStatuses())),
    http.get(`${API}/members`, () => HttpResponse.json([createMember({ userId: 1, username: 'testuser', name: '테스트 사용자' })])),
    ...['labels', 'types', 'cycles', 'components', 'versions', 'issues/reporters'].map((sub) => http.get(`${API}/${sub}`, () => HttpResponse.json([]))),
    http.get(`${API}/issues/group-counts`, () => HttpResponse.json({ groupBy: 'status', groups })),
  ]
}

describe('보드 내보내기', () => {
  test('보드에서 단추가 보이고, 저장된 열 설정이 있어도 cols 없이 fields=visible 로 요청한다', async () => {
    // 목록에서 열을 따로 골라 둔 상태(개인 저장값)여도 보드는 쓰지 않는다.
    localStorage.setItem('issue-list-columns:WP', 'priority,due')
    const queries: URLSearchParams[] = []
    const { user } = renderScreen(<IssueFilterBar projectKey="WP" />, {
      path: '/projects/WP?view=board',
      handlers: [
        ...handlers([{ key: 'TODO', count: 2 }]),
        http.get(`${API}/issues/export`, ({ request }) => {
          queries.push(new URL(request.url).searchParams)
          return new HttpResponse(new Blob(['x']), { headers: { 'content-disposition': 'attachment; filename="a.xlsx"' } })
        }),
      ],
    })
    await user.click(await screen.findByTestId('issue-export-trigger'))
    await user.click(await screen.findByTestId('issue-export-submit'))
    await waitFor(() => expect(queries).toHaveLength(1))
    expect(queries[0].has('cols')).toBe(false)
    expect(queries[0].get('fields')).toBe('visible')
  })

  test('개인 프로젝트 보드처럼 showExport=false 이면 보드에서도 단추를 숨긴다', async () => {
    renderScreen(<IssueFilterBar projectKey="WP" options={{ showExport: false }} />, {
      path: '/projects/WP?view=board',
      handlers: [
        ...handlers([]),
      ],
    })
    // 필터 막대가 그려진 뒤(뷰 전환 그룹)에도 내보내기 단추가 없어야 한다.
    await screen.findByRole('group', { name: '뷰 전환' })
    expect(screen.queryByTestId('issue-export-trigger')).not.toBeInTheDocument()
  })
})
