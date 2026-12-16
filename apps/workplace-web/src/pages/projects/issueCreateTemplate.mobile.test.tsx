// 새 이슈 시트(모바일)의 이슈 템플릿 적용(WP-2311) — 유형 칩으로 유형을 바꾸면 기본 템플릿이 설명·라벨·우선순위를 채우고,
// 템플릿 고르기는 바텀시트로 하며, 쓴 설명은 덮지 않고 「바꾸기」 안내를 낸다. 모바일 우선순위 칩도 사람이 고른 값으로 친다.
// 데스크톱은 issueCreateTemplate.test.tsx(뷰포트가 파일당 하나).
import { act, screen, waitFor, within } from '@testing-library/react'
import { http, HttpResponse } from 'msw'
import { describe, expect, it } from 'vitest'

import { editorOf } from '@/test/kits/richEditor'
import { renderScreen } from '@/test/renderScreen'
import { mockViewport } from '@/test/viewport'
import type { IssueTemplateResponse } from '@/types/issueTemplate'

import { createIssue } from '../../../e2e/factories/issue.factory'
import { systemTypes } from '../../../e2e/factories/issueType.factory'
import { createLabel } from '../../../e2e/factories/label.factory'
import { createProject } from '../../../e2e/factories/project.factory'
import { seedStatuses } from '../../../e2e/factories/projectStatus.factory'
import { IssueCreateDialog } from './components/IssueCreateDialog'

mockViewport()

const KEY = 'WP'
const BASE = `/api/v1/projects/${KEY}`
const BUG_TYPE = 2 // systemTypes() 의 BUG
const BUG_LABEL = createLabel({ id: 501, name: '버그', colorToken: 'RED' })

const FUNC = {
  id: 11, projectId: 1, typeId: BUG_TYPE, name: '기능 결함', body: '기능 결함 본문', defaultPriority: 'HIGH' as const,
  isDefault: true, position: 0, labels: [{ id: 501, name: '버그', colorToken: 'RED' }], createdBy: { username: 'kim', name: '김개발', kind: 'HUMAN' as const }, viewerCanManage: true,
} satisfies IssueTemplateResponse
const PERF = {
  id: 12, projectId: 1, typeId: BUG_TYPE, name: '성능 결함', body: '성능 결함 본문', defaultPriority: null,
  isDefault: false, position: 1, labels: [], createdBy: null, viewerCanManage: true,
} satisfies IssueTemplateResponse

function createApi() {
  const posts: Record<string, unknown>[] = []
  const handlers = [
    http.get(`${BASE}`, () => HttpResponse.json(createProject({ key: KEY }))),
    http.get(`${BASE}/statuses`, () => HttpResponse.json(seedStatuses())),
    http.get(`${BASE}/types`, () => HttpResponse.json(systemTypes())),
    http.get(`${BASE}/members`, () => HttpResponse.json([])),
    http.get(`${BASE}/components`, () => HttpResponse.json([])),
    http.get(`${BASE}/labels`, () => HttpResponse.json([BUG_LABEL])),
    http.get(`${BASE}/issue-templates`, () => HttpResponse.json([FUNC, PERF])),
    http.post(`${BASE}/issues`, async ({ request }) => {
      posts.push((await request.json()) as Record<string, unknown>)
      return HttpResponse.json(createIssue({ id: 99, number: 99, projectKey: KEY, title: 'new' }), { status: 201 })
    }),
  ]
  return { handlers, posts }
}

async function openMobile() {
  const api = createApi()
  const view = renderScreen(<IssueCreateDialog projectKey={KEY} open onOpenChange={() => {}} />, {
    path: `/projects/${KEY}`,
    handlers: api.handlers,
  })
  const sheet = await screen.findByTestId('issue-create-sheet')
  const body = () => within(sheet).getByTestId('issue-create-body')
  return { ...view, api, sheet, body }
}

type User = Awaited<ReturnType<typeof openMobile>>['user']

/** 칩을 눌러 시트를 열고 값 하나를 고른다. */
async function chipPick(user: User, chip: string, optionValue: string) {
  await user.click(await screen.findByTestId(chip))
  await user.click(await screen.findByTestId(`picker-option-${optionValue}`))
}
const chooseBug = (user: User) => chipPick(user, 'create-chip-type', String(BUG_TYPE))
const chooseTemplate = async (user: User, id: number | 'none') => {
  await user.click(await screen.findByTestId('create-template-select'))
  await user.click(await screen.findByTestId(`picker-option-${id}`))
}

describe('모바일 새 이슈 시트 이슈 템플릿', () => {
  it('유형을 버그로 고르면 기본 템플릿의 설명·라벨·우선순위가 채워진다', async () => {
    const { user, body } = await openMobile()
    await chooseBug(user)
    await waitFor(() => expect(body().textContent).toBe('기능 결함 본문'))
    expect(screen.getByTestId('create-chip-label')).toHaveTextContent('버그')
    expect(screen.getByTestId('create-chip-priority')).toHaveTextContent('높음')
    expect(screen.getByTestId('create-template-select')).toHaveTextContent('기능 결함')
  })

  it('설명에 글을 더한 뒤 템플릿을 바꾸면 안내와 「바꾸기」가 보이고 확인하면 바뀐다', async () => {
    const { user, body } = await openMobile()
    await chooseBug(user)
    await waitFor(() => expect(body().textContent).toBe('기능 결함 본문'))
    await act(async () => {
      const ed = editorOf(body())
      ed.commands.focus('end')
      ed.commands.insertContent('!')
    })
    await chooseTemplate(user, PERF.id)
    expect(body().textContent).toBe('기능 결함 본문!')
    expect(await screen.findByText('본문을 이미 써서 템플릿을 넣지 않았습니다')).toBeInTheDocument()
    await user.click(screen.getByTestId('create-template-replace'))
    await user.click(await screen.findByTestId('create-template-replace-confirm'))
    await waitFor(() => expect(body().textContent).toBe('성능 결함 본문'))
    expect(screen.queryByTestId('create-template-replace')).not.toBeInTheDocument()
  })

  it('우선순위 칩으로 직접 바꾼 뒤 템플릿을 바꿔도 그대로다', async () => {
    const { user, body } = await openMobile()
    await chooseBug(user)
    await waitFor(() => expect(body().textContent).toBe('기능 결함 본문'))
    await chipPick(user, 'create-chip-priority', 'LOW')
    await chooseTemplate(user, 'none')
    await chooseTemplate(user, FUNC.id)
    expect(screen.getByTestId('create-chip-priority')).toHaveTextContent('낮음')
  })

  it('라벨 칩을 열었다 그냥 닫아도 손댄 것으로 치지 않아 템플릿 라벨이 채워진다', async () => {
    const { user, body } = await openMobile()
    await user.click(await screen.findByTestId('create-chip-label'))
    await user.click(await screen.findByTestId('create-label-sheet-done'))
    await waitFor(() => expect(screen.queryByTestId('create-label-sheet')).not.toBeInTheDocument())
    await chooseBug(user)
    await waitFor(() => expect(body().textContent).toBe('기능 결함 본문'))
    expect(screen.getByTestId('create-chip-label')).toHaveTextContent('버그')
  })

  it('템플릿만 들어간 시트는 취소가 확인 없이 닫힌다', async () => {
    const { user, body } = await openMobile()
    await chooseBug(user)
    await waitFor(() => expect(body().textContent).toBe('기능 결함 본문'))
    await user.click(screen.getByTestId('issue-create-cancel'))
    expect(screen.queryByTestId('issue-create-discard-dialog')).not.toBeInTheDocument()
  })

  it('지금 유형에 템플릿이 없고 다른 유형에만 있어도 고르기가 보이고 본문은 비어 있다', async () => {
    const { body } = await openMobile()
    await waitFor(() => expect(screen.getByTestId('create-chip-type')).toHaveTextContent('태스크'))
    expect(await screen.findByTestId('create-template-select')).toHaveTextContent('템플릿 없음')
    expect(body().textContent).toBe('')
  })

  it('시트에 지금 유형·「다른 유형」 머리와 만든 사람 부제와 「템플릿 없음」이 보인다', async () => {
    const { user } = await openMobile()
    await chooseBug(user)
    await user.click(await screen.findByTestId('create-template-select'))
    const sheet = await screen.findByTestId('create-template-sheet')
    // BUG 선택 상태 — 지금 유형 묶음만 있고 「다른 유형」 머리는 없다.
    expect(within(sheet).getByText('템플릿 없음')).toBeInTheDocument()
    expect(within(sheet).getAllByTestId('picker-group').map((e) => e.textContent)).toEqual(['버그'])
    expect(within(sheet).getByTestId('picker-option-11')).toHaveTextContent('김개발')
  })

  it('다른 유형 머리 아래에 항목이 나오고 고르면 유형 칩이 바뀌고 본문이 채워진다', async () => {
    const { user, body } = await openMobile()
    await user.click(await screen.findByTestId('create-template-select'))
    const sheet = await screen.findByTestId('create-template-sheet')
    expect(within(sheet).getAllByTestId('picker-group').map((e) => e.textContent)).toEqual(['다른 유형'])
    await user.click(within(sheet).getByTestId('picker-option-12'))
    await waitFor(() => expect(screen.getByTestId('create-chip-type')).toHaveTextContent('버그'))
    await waitFor(() => expect(body().textContent).toBe('성능 결함 본문'))
    expect(screen.getByTestId('create-template-select')).toHaveTextContent('성능 결함')
  })
})
