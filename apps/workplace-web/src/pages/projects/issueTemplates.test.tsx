// 이슈 템플릿 설정 절(WP-2310) — OWNER 의 추가·고치기·순서·삭제, 구성원에게는 쓰기 단추가 없음, 유형 삭제 확인의 템플릿 수.
import { fireEvent, screen, waitFor, within } from '@testing-library/react'
import { http, HttpResponse, type RequestHandler } from 'msw'
import { describe, expect, test } from 'vitest'

import { IssueTemplateManagement } from '@/pages/projects/components/IssueTemplateManagement'
import { IssueTypeManagement } from '@/pages/projects/components/IssueTypeManagement'
import { renderScreen } from '@/test/renderScreen'
import type { IssueTemplateResponse } from '@/types/issueTemplate'

import { makeIssueType, systemTypes } from '../../../e2e/factories/issueType.factory'

const KEY = 'WP'
const BASE = `/api/v1/projects/${KEY}`
const BUG = 2 // systemTypes() 의 BUG 유형 id

function template(over: Partial<IssueTemplateResponse> & { id: number; name: string }): IssueTemplateResponse {
  return { projectId: 1, typeId: BUG, body: '', defaultPriority: null, isDefault: false, position: 0, labels: [], ...over }
}

const labels = [
  { id: 7, projectId: 1, name: '버그', colorToken: 'RED', createdBy: null, createdAt: '', updatedAt: '' },
  { id: 8, projectId: 1, name: '성능', colorToken: 'BLUE', createdBy: null, createdAt: '', updatedAt: '' },
]

/** 설정 절만 띄운다 — types·labels·templates 조회를 준다. */
function renderSection(isOwner: boolean, templates: IssueTemplateResponse[], extra: RequestHandler[] = []) {
  return renderScreen(<IssueTemplateManagement projectKey={KEY} isOwner={isOwner} />, {
    path: `${BASE}/settings`,
    handlers: [
      ...extra,
      http.get(`${BASE}/types`, () => HttpResponse.json(systemTypes())),
      http.get(`${BASE}/labels`, () => HttpResponse.json(labels)),
      http.get(`${BASE}/issue-templates`, () => HttpResponse.json(templates)),
    ],
  })
}

describe('설정 — 이슈 템플릿', () => {
  test('유형 목록 조회가 실패하면 「템플릿 없음」이 아니라 불러오기 실패를 보인다', async () => {
    renderSection(true, [template({ id: 1, name: '기능 결함' })], [
      http.get(`${BASE}/types`, () => HttpResponse.json({ message: 'x' }, { status: 500 })),
    ])
    expect(await screen.findByTestId('issue-template-error')).toBeInTheDocument()
    expect(screen.queryByTestId('issue-template-empty')).not.toBeInTheDocument()
  })

  test('구성원에게는 추가·고치기·삭제·순서 단추가 없고 목록은 보인다', async () => {
    renderSection(false, [template({ id: 1, name: '기능 결함', isDefault: true, defaultPriority: 'HIGH', labels: [{ id: 7, name: '버그', colorToken: 'RED' }] })])
    const row = await screen.findByTestId('issue-template-row-1')
    expect(row).toHaveTextContent('기능 결함')
    expect(row).toHaveTextContent('기본')
    expect(row).toHaveTextContent('우선순위 높음')
    expect(row).toHaveTextContent('버그')
    expect(screen.queryByRole('button', { name: '템플릿 추가' })).not.toBeInTheDocument()
    expect(within(row).queryByRole('button')).not.toBeInTheDocument()
  })

  test('OWNER 가 버그 유형에 템플릿을 추가하면 이름·유형·본문·우선순위·라벨·기본 값이 POST 된다', async () => {
    const posts: unknown[] = []
    const { user } = renderSection(true, [], [
      http.post(`${BASE}/issue-templates`, async ({ request }) => {
        posts.push(await request.json())
        return HttpResponse.json(template({ id: 1, name: '기능 결함' }))
      }),
    ])
    await user.click(await screen.findByRole('button', { name: '템플릿 추가' }))
    const dialog = await screen.findByRole('dialog')
    // 처음 고른 유형은 버그
    expect(within(dialog).getByLabelText('유형')).toHaveTextContent('버그')
    fireEvent.change(within(dialog).getByLabelText('이름'), { target: { value: '기능 결함' } })
    await user.click(within(dialog).getByLabelText('기본 우선순위'))
    await user.click(await screen.findByRole('option', { name: '높음' }))
    await user.click(within(dialog).getByRole('button', { name: '버그' }))
    await user.click(within(dialog).getByLabelText('이 유형의 기본 템플릿'))
    fireEvent.change(within(dialog).getByLabelText('본문 (마크다운)'), { target: { value: '## 재현 절차' } })
    await user.click(within(dialog).getByRole('button', { name: '저장' }))
    await waitFor(() => expect(posts).toHaveLength(1))
    expect(posts[0]).toEqual({ typeId: BUG, name: '기능 결함', body: '## 재현 절차', defaultPriority: 'HIGH', isDefault: true, labelIds: [7] })
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
  })

  test('이름이 겹치면(409) 창을 연 채 서버 문구가 보인다', async () => {
    const { user } = renderSection(true, [], [
      http.post(`${BASE}/issue-templates`, () =>
        HttpResponse.json({ status: 409, message: '이 유형에 이미 있는 템플릿 이름입니다: 기능 결함' }, { status: 409 })),
    ])
    await user.click(await screen.findByRole('button', { name: '템플릿 추가' }))
    const dialog = await screen.findByRole('dialog')
    fireEvent.change(within(dialog).getByLabelText('이름'), { target: { value: '기능 결함' } })
    await user.click(within(dialog).getByRole('button', { name: '저장' }))
    expect(await within(dialog).findByRole('alert')).toHaveTextContent('이미 있는 템플릿 이름')
    expect(screen.getByRole('dialog')).toBeInTheDocument()
  })

  test('고치기 — 기존 값이 채워지고 유형은 바꿀 수 없으며, 기본 템플릿의 기본 표시는 끌 수 없다. PATCH 로 저장', async () => {
    const patches: unknown[] = []
    const { user } = renderSection(true, [template({ id: 5, name: '기능 결함', isDefault: true, body: '본문', defaultPriority: 'HIGH', labels: [{ id: 7, name: '버그', colorToken: 'RED' }] })], [
      http.patch(`${BASE}/issue-templates/5`, async ({ request }) => {
        patches.push(await request.json())
        return HttpResponse.json(template({ id: 5, name: '고침' }))
      }),
    ])
    await user.click(await screen.findByRole('button', { name: '기능 결함 고치기' }))
    const dialog = await screen.findByRole('dialog')
    expect(within(dialog).getByLabelText('이름')).toHaveValue('기능 결함')
    expect(within(dialog).getByLabelText('유형')).toBeDisabled()
    expect(within(dialog).getByLabelText('이 유형의 기본 템플릿')).toBeDisabled()
    expect(within(dialog).getByRole('button', { name: '버그' })).toHaveAttribute('aria-pressed', 'true')
    fireEvent.change(within(dialog).getByLabelText('이름'), { target: { value: '고침' } })
    await user.click(within(dialog).getByRole('button', { name: '저장' }))
    await waitFor(() => expect(patches).toHaveLength(1))
    expect(patches[0]).toEqual({ name: '고침', body: '본문', defaultPriority: 'HIGH', isDefault: true, labelIds: [7] })
  })

  test('본문 미리보기는 마크다운을 그린다', async () => {
    const { user } = renderSection(true, [], [])
    await user.click(await screen.findByRole('button', { name: '템플릿 추가' }))
    const dialog = await screen.findByRole('dialog')
    fireEvent.change(within(dialog).getByLabelText('본문 (마크다운)'), { target: { value: '## 재현 절차\n- 하나' } })
    await user.click(within(dialog).getByRole('button', { name: '미리보기' }))
    const preview = within(dialog).getByTestId('issue-template-preview')
    expect(within(preview).getByRole('heading', { name: '재현 절차' })).toBeInTheDocument()
    expect(within(preview).getByRole('listitem')).toHaveTextContent('하나')
  })

  test('위·아래 단추는 그 유형 템플릿 전부의 새 순서를 PUT 한다(첫 행의 위·끝 행의 아래는 비활성)', async () => {
    const puts: unknown[] = []
    const { user } = renderSection(true, [template({ id: 1, name: 'A', position: 0 }), template({ id: 2, name: 'B', position: 1 })], [
      http.put(`${BASE}/issue-templates/order`, async ({ request }) => {
        puts.push(await request.json())
        return HttpResponse.json([])
      }),
    ])
    await screen.findByTestId('issue-template-row-1')
    expect(screen.getByRole('button', { name: 'A 위로' })).toBeDisabled()
    expect(screen.getByRole('button', { name: 'B 아래로' })).toBeDisabled()
    await user.click(screen.getByRole('button', { name: 'A 아래로' }))
    await waitFor(() => expect(puts).toEqual([{ typeId: BUG, ids: [2, 1] }]))
  })

  test('삭제는 확인 뒤 DELETE', async () => {
    let deleted = 0
    const { user } = renderSection(true, [template({ id: 3, name: '지울것' })], [
      http.delete(`${BASE}/issue-templates/3`, () => { deleted++; return new HttpResponse(null, { status: 204 }) }),
    ])
    await user.click(await screen.findByRole('button', { name: '지울것 삭제' }))
    await user.click(await screen.findByRole('button', { name: '삭제', hidden: false }))
    await waitFor(() => expect(deleted).toBe(1))
  })

  test('유형 삭제 확인 창이 함께 지워질 템플릿 수를 알린다(0개면 알리지 않는다)', async () => {
    const withTpl = makeIssueType({ id: 90, name: '조사', templateCount: 2 })
    const without = makeIssueType({ id: 91, name: '메모', templateCount: 0 })
    const { user } = renderScreen(<IssueTypeManagement projectKey={KEY} isOwner />, {
      path: `${BASE}/settings`,
      handlers: [http.get(`${BASE}/types`, () => HttpResponse.json([withTpl, without]))],
    })
    await user.click(await screen.findByRole('button', { name: '조사 삭제' }))
    expect(await screen.findByTestId('delete-impact')).toHaveTextContent('이슈 템플릿 2개도 함께 삭제됩니다')
    await user.click(screen.getByRole('button', { name: '취소' }))
    await user.click(await screen.findByRole('button', { name: '메모 삭제' }))
    await screen.findByRole('alertdialog')
    expect(screen.queryByTestId('delete-impact')).not.toBeInTheDocument()
  })
})
