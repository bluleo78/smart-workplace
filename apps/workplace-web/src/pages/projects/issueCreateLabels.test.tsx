// 새 이슈 폼의 「라벨」 칸(WP-2311) — 데스크톱 다이얼로그: 라벨을 고르면 POST 본문 labelIds 에 실리고, 안 고르면 키가 없다.
// 칩 × 로 빼기·이미 고른 라벨은 선택지에서 빠짐·모바일 칩+시트가 같은 상태를 편집하는지도 본다.
import { fireEvent, screen, waitFor, within } from '@testing-library/react'
import { http, HttpResponse } from 'msw'
import { describe, expect, it, vi } from 'vitest'

import { IssueCreateDialog } from '@/pages/projects/components/IssueCreateDialog'
import { MobileIssueCreateSheet } from '@/pages/projects/components/mobile/MobileIssueCreateSheet'
import { renderMobileScreen } from '@/test/kits/mobile/mobileScreen'
import { renderScreen } from '@/test/renderScreen'

import { createIssue } from '../../../e2e/factories/issue.factory'
import { systemTypes } from '../../../e2e/factories/issueType.factory'
import { createLabel } from '../../../e2e/factories/label.factory'
import { createProject } from '../../../e2e/factories/project.factory'
import { seedStatuses } from '../../../e2e/factories/projectStatus.factory'

const KEY = 'WP'
const BUG = createLabel({ id: 501, name: '버그', colorToken: 'RED' })
const DOCS = createLabel({ id: 502, name: '문서', colorToken: 'BLUE' })

/** 만들기 창이 부르는 API — POST 본문은 posts 에 쌓는다. */
function createApi() {
  const posts: Record<string, unknown>[] = []
  const handlers = [
    http.get(`/api/v1/projects/${KEY}`, () => HttpResponse.json(createProject({ key: KEY }))),
    http.get(`/api/v1/projects/${KEY}/statuses`, () => HttpResponse.json(seedStatuses())),
    http.get(`/api/v1/projects/${KEY}/types`, () => HttpResponse.json(systemTypes())),
    http.get(`/api/v1/projects/${KEY}/members`, () => HttpResponse.json([])),
    http.get(`/api/v1/projects/${KEY}/components`, () => HttpResponse.json([])),
    http.get(`/api/v1/projects/${KEY}/labels`, () => HttpResponse.json([BUG, DOCS])),
    http.get(`/api/v1/projects/${KEY}/issue-templates`, () => HttpResponse.json([])),
    http.post(`/api/v1/projects/${KEY}/issues`, async ({ request }) => {
      posts.push((await request.json()) as Record<string, unknown>)
      return HttpResponse.json(createIssue({ id: 99, number: 99, projectKey: KEY, title: 'new' }), { status: 201 })
    }),
  ]
  return { handlers, posts }
}

async function openDesktop() {
  const api = createApi()
  const view = renderScreen(<IssueCreateDialog projectKey={KEY} open onOpenChange={() => {}} />, {
    path: `/projects/${KEY}`,
    handlers: api.handlers,
  })
  await screen.findByRole('dialog')
  return { ...view, api, title: document.getElementById('issue-title') as HTMLInputElement }
}

/** 「라벨 추가」 팝오버를 열고 이름의 라벨을 고른다. */
async function pickLabel(user: ReturnType<typeof renderScreen>['user'], name: string) {
  await user.click(await screen.findByRole('button', { name: '라벨 추가' }))
  const popover = await screen.findByTestId('label-add-popover')
  await user.click(await within(popover).findByRole('button', { name }))
}

describe('데스크톱 만들기 창 라벨 칸', () => {
  it('라벨을 고르고 만들면 POST labelIds 에 그 id 가 실린다', async () => {
    const { user, api, title } = await openDesktop()
    fireEvent.change(title, { target: { value: '라벨 있는 이슈' } })
    await pickLabel(user, '버그')
    expect(within(screen.getByTestId('create-labels')).getByText('버그')).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: '생성' }))
    await waitFor(() => expect(api.posts).toHaveLength(1))
    expect(api.posts[0].labelIds).toEqual([501])
  })

  it('라벨을 고르지 않으면 labelIds 키가 없다', async () => {
    const { user, api, title } = await openDesktop()
    fireEvent.change(title, { target: { value: '라벨 없음' } })
    await user.click(screen.getByRole('button', { name: '생성' }))
    await waitFor(() => expect(api.posts).toHaveLength(1))
    expect('labelIds' in api.posts[0]).toBe(false)
  })

  it('고른 라벨은 선택지에서 빠지고, 칩 ×로 빼면 송신에서도 빠진다', async () => {
    const { user, api, title } = await openDesktop()
    fireEvent.change(title, { target: { value: '빼기' } })
    await pickLabel(user, '버그')
    await user.click(await screen.findByRole('button', { name: '라벨 추가' }))
    const popover = await screen.findByTestId('label-add-popover')
    expect(within(popover).queryByRole('button', { name: '버그' })).not.toBeInTheDocument()
    expect(within(popover).getByRole('button', { name: '문서' })).toBeInTheDocument()
    await user.keyboard('{Escape}')
    await user.click(await screen.findByRole('button', { name: '버그 라벨 빼기' }))
    expect(within(screen.getByTestId('create-labels')).queryByText('버그')).not.toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: '생성' }))
    await waitFor(() => expect(api.posts).toHaveLength(1))
    expect('labelIds' in api.posts[0]).toBe(false)
  })
})

describe('모바일 만들기 시트 라벨 칩', () => {
  it('라벨 칩 → 시트에서 고르면 칩 글자가 바뀌고 POST labelIds 에 실린다', async () => {
    const api = createApi()
    renderMobileScreen(<MobileIssueCreateSheet projectKey={KEY} open onOpenChange={vi.fn()} />, {
      path: `/projects/${KEY}`,
      handlers: api.handlers,
    })
    await screen.findByTestId('issue-create-sheet')
    fireEvent.change(screen.getByTestId('issue-create-title'), { target: { value: '모바일 라벨' } })
    const chip = await screen.findByTestId('create-chip-label')
    // 라벨 목록이 와야 시트에 행이 있다 — 칩을 누르는 시점엔 이미 조회가 끝났을 수 있으나 행을 기다린다.
    fireEvent.click(chip)
    const sheet = await screen.findByTestId('create-label-sheet')
    fireEvent.click(await within(sheet).findByText('문서'))
    fireEvent.click(within(sheet).getByRole('button', { name: /완료/ }))
    await waitFor(() => expect(screen.getByTestId('create-chip-label')).toHaveTextContent('문서'))
    fireEvent.click(screen.getByTestId('issue-create-submit'))
    await waitFor(() => expect(api.posts).toHaveLength(1))
    expect(api.posts[0].labelIds).toEqual([502])
  })
})
