// 새 이슈 시트(모바일)의 INITIATIVE 유형(WP-2511) — 이니셔티브는 상위를 둘 수 없어(서버 400) 에픽 칩을 숨기고 에픽 선택을 비운다.
import { screen, waitFor, within } from '@testing-library/react'
import { http, HttpResponse } from 'msw'
import { describe, expect, it } from 'vitest'

import { renderScreen } from '@/test/renderScreen'
import { mockViewport } from '@/test/viewport'

import { createIssue } from '../../../e2e/factories/issue.factory'
import { makeIssueType, systemTypes } from '../../../e2e/factories/issueType.factory'
import { createProject } from '../../../e2e/factories/project.factory'
import { seedStatuses } from '../../../e2e/factories/projectStatus.factory'
import { IssueCreateDialog } from './components/IssueCreateDialog'

mockViewport()

const KEY = 'WP'
const BASE = `/api/v1/projects/${KEY}`
const INITIATIVE_TYPE_ID = 9

async function openMobile() {
  const posts: Record<string, unknown>[] = []
  const view = renderScreen(<IssueCreateDialog projectKey={KEY} open onOpenChange={() => {}} />, {
    path: `/projects/${KEY}`,
    handlers: [
      http.get(`${BASE}`, () => HttpResponse.json(createProject({ key: KEY }))),
      http.get(`${BASE}/statuses`, () => HttpResponse.json(seedStatuses())),
      http.get(`${BASE}/types`, () =>
        HttpResponse.json([
          ...systemTypes(),
          makeIssueType({ id: INITIATIVE_TYPE_ID, name: 'INITIATIVE', colorToken: 'TEAL', icon: 'Layers', isSystem: true, position: 6 }),
        ]),
      ),
      http.get(`${BASE}/members`, () => HttpResponse.json([])),
      http.get(`${BASE}/components`, () => HttpResponse.json([])),
      http.get(`${BASE}/labels`, () => HttpResponse.json([])),
      http.get(`${BASE}/issue-templates`, () => HttpResponse.json([])),
      http.post(`${BASE}/issues`, async ({ request }) => {
        posts.push((await request.json()) as Record<string, unknown>)
        return HttpResponse.json(createIssue({ id: 99, number: 99, projectKey: KEY, title: 'new' }), { status: 201 })
      }),
    ],
  })
  const sheet = await screen.findByTestId('issue-create-sheet')
  return { ...view, posts, sheet }
}

describe('모바일 새 이슈 시트 — 이니셔티브', () => {
  it('유형을 이니셔티브로 고르면 에픽 칩이 사라지고, 생성 요청에 상위가 실리지 않는다', async () => {
    const { user, posts, sheet } = await openMobile()
    expect(await screen.findByTestId('create-chip-epic')).toBeInTheDocument()
    await user.click(await screen.findByTestId('create-chip-type'))
    await user.click(await screen.findByTestId(`picker-option-${INITIATIVE_TYPE_ID}`))
    await waitFor(() => expect(screen.queryByTestId('create-chip-epic')).not.toBeInTheDocument())

    await user.click(within(sheet).getByLabelText(/^제목/))
    await user.paste('2027 로드맵')
    await user.click(within(sheet).getByRole('button', { name: /생성/ }))
    await waitFor(() => expect(posts).toHaveLength(1))
    expect(posts[0].typeId).toBe(INITIATIVE_TYPE_ID)
    expect(posts[0].parentNumber).toBeUndefined()
    expect(posts[0].parentKey).toBeUndefined()
  })
})
