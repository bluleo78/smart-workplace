// 새 이슈 창(데스크톱)의 이슈 템플릿 적용(WP-2311) — 유형을 바꾸면 기본 템플릿이 본문·라벨·우선순위를 채우고,
// 사람이 쓴 본문·고른 우선순위는 덮지 않으며, 본문을 못 덮으면 「바꾸기」 안내가 뜬다. 보내는 payload 가 화면 값과 같은지도 본다.
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react'
import { http, HttpResponse, type RequestHandler } from 'msw'
import { useState } from 'react'
import { describe, expect, it, vi } from 'vitest'

import { IssueCreateDialog } from '@/pages/projects/components/IssueCreateDialog'
import { pasteInto, projectSwitchApi } from '@/test/kits/projects/issueCreateProjectSwitch'
import { SCREEN_LOAD_TIMEOUT } from '@/test/kits/projects/routeScreen'
import { editorOf } from '@/test/kits/richEditor'
import { renderScreen } from '@/test/renderScreen'
import type { IssueTemplateResponse } from '@/types/issueTemplate'

import { createIssue } from '../../../e2e/factories/issue.factory'
import { systemTypes } from '../../../e2e/factories/issueType.factory'
import { createLabel } from '../../../e2e/factories/label.factory'
import { createProject } from '../../../e2e/factories/project.factory'
import { seedStatuses } from '../../../e2e/factories/projectStatus.factory'

const KEY = 'WP'
const BASE = `/api/v1/projects/${KEY}`
const BUG_TYPE = 2 // systemTypes() 의 BUG
const BUG_LABEL = createLabel({ id: 501, name: '버그', colorToken: 'RED' })

const FUNC = {
  id: 11, projectId: 1, typeId: BUG_TYPE, name: '기능 결함', body: '기능 결함 본문', defaultPriority: 'HIGH' as const,
  isDefault: true, position: 0, labels: [{ id: 501, name: '버그', colorToken: 'RED' }],
  createdBy: { username: 'kim', name: '김개발', kind: 'HUMAN' as const }, viewerCanManage: true,
} satisfies IssueTemplateResponse
const PERF = {
  id: 12, projectId: 1, typeId: BUG_TYPE, name: '성능 결함', body: '성능 결함 본문', defaultPriority: null,
  isDefault: false, position: 1, labels: [], createdBy: { username: 'lee', name: '이성능', kind: 'HUMAN' as const }, viewerCanManage: true,
} satisfies IssueTemplateResponse
// 태스크(1) 유형의 기본이 아닌 템플릿 — 만든 사람이 없는(null) 항목과, 지금 유형 묶음을 보는 테스트에 쓴다.
const TASKT = {
  id: 13, projectId: 1, typeId: 1, name: '일반 업무', body: '일반 업무 본문', defaultPriority: null,
  isDefault: false, position: 0, labels: [], createdBy: null, viewerCanManage: true,
} satisfies IssueTemplateResponse

// 스토리(3) 유형의 기본 템플릿 — 유형을 바꿀 때 그 유형 기본 템플릿이 선택으로 남는지 본다(WP-2357 반려).
const STORYT = {
  id: 14, projectId: 1, typeId: 3, name: '사용자 스토리', body: '사용자 스토리 본문', defaultPriority: null,
  isDefault: true, position: 0, labels: [], createdBy: null, viewerCanManage: true,
} satisfies IssueTemplateResponse
/** 템플릿 목록 응답만 바꾸는 핸들러 — openDesktop 의 extra 로 넘긴다. */
const templatesOf = (list: IssueTemplateResponse[]) =>
  http.get(`${BASE}/issue-templates`, () => HttpResponse.json(list))
/** 만들기 창이 부르는 API — 템플릿 조회는 templatesStatus 로 실패도 만든다. */
function createApi(templatesStatus = 200) {
  const posts: Record<string, unknown>[] = []
  const handlers = [
    http.get(`${BASE}`, () => HttpResponse.json(createProject({ key: KEY }))),
    http.get(`${BASE}/statuses`, () => HttpResponse.json(seedStatuses())),
    http.get(`${BASE}/types`, () => HttpResponse.json(systemTypes())),
    http.get(`${BASE}/members`, () => HttpResponse.json([])),
    http.get(`${BASE}/components`, () => HttpResponse.json([])),
    http.get(`${BASE}/labels`, () => HttpResponse.json([BUG_LABEL])),
    http.get(`${BASE}/issue-templates`, () =>
      templatesStatus === 200 ? HttpResponse.json([FUNC, PERF]) : new HttpResponse(null, { status: templatesStatus })),
    http.post(`${BASE}/issues`, async ({ request }) => {
      posts.push((await request.json()) as Record<string, unknown>)
      return HttpResponse.json(createIssue({ id: 99, number: 99, projectKey: KEY, title: 'new' }), { status: 201 })
    }),
  ]
  return { handlers, posts }
}

async function openDesktop(templatesStatus = 200, extra: RequestHandler[] = [], onOpenChange: (v: boolean) => void = () => {}) {
  const api = createApi(templatesStatus)
  // extra 는 기본 핸들러보다 먼저 맞게 앞에 둔다(라벨 목록 바꾸기·응답 지연·AI 분류 등).
  const view = renderScreen(<IssueCreateDialog projectKey={KEY} open onOpenChange={onOpenChange} />, {
    path: `/projects/${KEY}`,
    handlers: [...extra, ...api.handlers],
  })
  await screen.findByRole('dialog')
  // 제목 아래 칸은 첫 페인트 뒤에 그려진다(WP-2531) — 본문 칸이 나타날 때까지 기다린다.
  await screen.findByTestId('issue-body')
  const body = () => screen.getByTestId('issue-body')
  return { ...view, api, body, title: document.getElementById('issue-title') as HTMLInputElement }
}

type User = Awaited<ReturnType<typeof openDesktop>>['user']

/** Select 를 열어 이름의 항목을 고른다. */
async function pick(user: User, trigger: HTMLElement, name: string | RegExp) {
  await user.click(trigger)
  await user.click(await screen.findByRole('option', { name }))
}
const chooseType = async (user: User, name: string) => pick(user, await screen.findByTestId('create-type-select'), name)
// 항목 이름 앞뒤로 유형 배지·만든 사람 이름이 붙을 수 있어 이름이 들어 있는지만 맞춘다.
const chooseTemplate = async (user: User, name: string) =>
  pick(user, await screen.findByTestId('create-template-select'), new RegExp(name))
const bodyText = (body: () => HTMLElement) => body().textContent

describe('데스크톱 만들기 창 이슈 템플릿', () => {
  it('유형을 버그로 바꾸면 기본 템플릿의 본문·라벨·우선순위가 채워진다', async () => {
    const { user, body } = await openDesktop()
    await chooseType(user, '버그')
    await waitFor(() => expect(bodyText(body)).toBe('기능 결함 본문'))
    expect(within(screen.getByTestId('create-labels')).getByText('버그')).toBeInTheDocument()
    expect(document.getElementById('issue-priority')).toHaveTextContent('높음')
  })

  it('손대지 않았으면 템플릿을 바꿀 때 본문이 바뀐다', async () => {
    const { user, body } = await openDesktop()
    await chooseType(user, '버그')
    await waitFor(() => expect(bodyText(body)).toBe('기능 결함 본문'))
    await chooseTemplate(user, '성능 결함')
    await waitFor(() => expect(bodyText(body)).toBe('성능 결함 본문'))
  })

  it('본문에 글을 더한 뒤 템플릿을 바꾸면 본문은 그대로, 안내와 「바꾸기」가 보이고 확인하면 바뀐다', async () => {
    const { user, body } = await openDesktop()
    await chooseType(user, '버그')
    await waitFor(() => expect(bodyText(body)).toBe('기능 결함 본문'))
    await act(async () => {
      const ed = editorOf(body())
      ed.commands.focus('end')
      ed.commands.insertContent('!')
    })
    await chooseTemplate(user, '성능 결함')
    expect(bodyText(body)).toBe('기능 결함 본문!')
    expect(await screen.findByText('본문을 이미 써서 템플릿을 넣지 않았습니다')).toBeInTheDocument()
    await user.click(screen.getByTestId('create-template-replace'))
    expect(await screen.findByText('본문을 템플릿으로 바꿀까요?')).toBeInTheDocument()
    await user.click(screen.getByTestId('create-template-replace-confirm'))
    await waitFor(() => expect(bodyText(body)).toBe('성능 결함 본문'))
    expect(screen.queryByTestId('create-template-replace')).not.toBeInTheDocument()
  })

  it('우선순위를 직접 바꾼 뒤 템플릿을 바꿔도 그대로다', async () => {
    const { user, body } = await openDesktop()
    await chooseType(user, '버그')
    await waitFor(() => expect(bodyText(body)).toBe('기능 결함 본문'))
    await pick(user, document.getElementById('issue-priority')!, '낮음')
    await chooseTemplate(user, '템플릿 없음')
    await chooseTemplate(user, '기능 결함')
    expect(document.getElementById('issue-priority')).toHaveTextContent('낮음')
  })

  it('지금 유형에 템플릿이 없고 다른 유형에만 있어도 고르기가 보이고 본문은 그대로다', async () => {
    const { body } = await openDesktop()
    await waitFor(() => expect(screen.getByTestId('create-type-select')).toHaveTextContent('태스크'))
    expect(await screen.findByTestId('create-template-select')).toHaveTextContent('템플릿 없음')
    expect(bodyText(body)).toBe('')
  })

  it('프로젝트에 템플릿이 하나도 없으면 고르기가 없다', async () => {
    await openDesktop(200, [templatesOf([])])
    await waitFor(() => expect(screen.getByTestId('create-type-select')).toHaveTextContent('태스크'))
    expect(screen.queryByTestId('create-template-select')).not.toBeInTheDocument()
  })

  it('목록에 지금 유형 묶음(머리=유형 이름)과 「다른 유형」 묶음이 함께 보이고 항목에 만든 사람이 붙는다', async () => {
    const { user } = await openDesktop(200, [templatesOf([TASKT, FUNC, PERF])])
    await user.click(await screen.findByTestId('create-template-select'))
    const list = await screen.findByRole('listbox')
    expect(within(list).getByText('태스크')).toBeInTheDocument()
    expect(within(list).getByText('다른 유형')).toBeInTheDocument()
    // 만든 사람이 없으면(null) 이름만, 있으면 이름 뒤에 사람 이름.
    expect(within(list).getByRole('option', { name: '일반 업무' })).toBeInTheDocument()
    const func = within(list).getByRole('option', { name: /기능 결함/ })
    expect(func).toHaveTextContent('김개발')
    expect(within(func).getByTestId(`issue-type-badge-${BUG_TYPE}`)).toBeInTheDocument()
    expect(within(list).getByRole('option', { name: /성능 결함/ })).toHaveTextContent('이성능')
  })

  it('지금 유형에만 템플릿이 있으면 「다른 유형」 머리는 그리지 않는다', async () => {
    const { user } = await openDesktop(200, [templatesOf([TASKT])])
    await user.click(await screen.findByTestId('create-template-select'))
    const list = await screen.findByRole('listbox')
    expect(within(list).getByRole('option', { name: '일반 업무' })).toBeInTheDocument()
    expect(within(list).queryByText('다른 유형')).not.toBeInTheDocument()
  })

  it('다른 유형 템플릿을 고르면 유형이 바뀌고 본문·라벨·우선순위가 채워지며 선택이 유지된다', async () => {
    const { user, body } = await openDesktop()
    await waitFor(() => expect(screen.getByTestId('create-type-select')).toHaveTextContent('태스크'))
    await chooseTemplate(user, '기능 결함')
    await waitFor(() => expect(screen.getByTestId('create-type-select')).toHaveTextContent('버그'))
    await waitFor(() => expect(bodyText(body)).toBe('기능 결함 본문'))
    expect(within(screen.getByTestId('create-labels')).getByText('버그')).toBeInTheDocument()
    expect(document.getElementById('issue-priority')).toHaveTextContent('높음')
    // 자동 기본 채우기가 선택을 지우지 않는다 — 기본이 아닌 템플릿을 골라도 그대로.
    await chooseTemplate(user, '성능 결함')
    await waitFor(() => expect(bodyText(body)).toBe('성능 결함 본문'))
    expect(screen.getByTestId('create-template-select')).toHaveTextContent('성능 결함')
    expect(screen.getByTestId('create-type-select')).toHaveTextContent('버그')
  })

  it('다른 유형에서 기본이 아닌 템플릿을 바로 고르면 유형이 바뀐 뒤에도 그 선택·본문이 유지된다(기본 템플릿으로 덮이지 않는다)', async () => {
    const { user, body } = await openDesktop()
    await waitFor(() => expect(screen.getByTestId('create-type-select')).toHaveTextContent('태스크'))
    await chooseTemplate(user, '성능 결함') // BUG 의 기본(기능 결함)이 아닌 템플릿
    await waitFor(() => expect(screen.getByTestId('create-type-select')).toHaveTextContent('버그'))
    await waitFor(() => expect(bodyText(body)).toBe('성능 결함 본문'))
    // 유형이 바뀐 뒤 자동 기본 채우기 effect 가 돌 시간을 준 다음에도 선택이 그대로다.
    await act(async () => { await new Promise((r) => setTimeout(r, 50)) })
    expect(screen.getByTestId('create-template-select')).toHaveTextContent('성능 결함')
    expect(bodyText(body)).toBe('성능 결함 본문')
  })

  it('다른 유형 템플릿을 골라 두고 본문을 모두 지워 안내가 사라지면 선택도 「템플릿 없음」으로 돌아온다', async () => {
    const { user, body } = await openDesktop()
    await waitFor(() => expect(screen.getByTestId('create-type-select')).toHaveTextContent('태스크'))
    await act(async () => {
      const ed = editorOf(body())
      ed.commands.focus('end')
      ed.commands.insertContent('메모')
    })
    await chooseTemplate(user, '기능 결함')
    expect(await screen.findByTestId('create-template-blocked')).toBeInTheDocument()
    await act(async () => { editorOf(body()).chain().focus().selectAll().deleteSelection().run() })
    await waitFor(() => expect(screen.queryByTestId('create-template-blocked')).not.toBeInTheDocument())
    expect(screen.getByTestId('create-type-select')).toHaveTextContent('태스크')
    expect(screen.getByTestId('create-template-select')).toHaveTextContent('템플릿 없음')
  })

  it('고른 뒤 버튼에는 템플릿 이름만 보이고 유형 배지·만든 사람 이름은 목록에만 있다', async () => {
    const { user } = await openDesktop()
    await waitFor(() => expect(screen.getByTestId('create-type-select')).toHaveTextContent('태스크'))
    await chooseTemplate(user, '기능 결함')
    await waitFor(() => expect(screen.getByTestId('create-type-select')).toHaveTextContent('버그'))
    const trigger = screen.getByTestId('create-template-select')
    expect(trigger).toHaveTextContent(/^기능 결함$/)
    expect(within(trigger).queryByTestId(`issue-type-badge-${BUG_TYPE}`)).not.toBeInTheDocument()
  })

  it('다른 유형 묶음은 프로젝트 유형 목록의 순서를 따른다', async () => {
    const story = { ...TASKT, id: 14, typeId: 3, name: '스토리 양식' }
    // 유형 id 순(1 태스크 → 2 버그 → 3 스토리)과 다르게, 현재 유형이 버그일 때 태스크·스토리 순.
    const { user } = await openDesktop(200, [templatesOf([story, TASKT, FUNC])])
    await chooseType(user, '버그')
    await user.click(await screen.findByTestId('create-template-select'))
    const names = within(await screen.findByRole('listbox')).getAllByRole('option').map((o) => o.textContent ?? '')
    expect(names.findIndex((n) => n.includes('일반 업무'))).toBeLessThan(names.findIndex((n) => n.includes('스토리 양식')))
  })

  it('본문을 쓴 뒤 다른 유형 템플릿을 고르면 「바꾸기」 안내가 뜨고 확인 전엔 유형·본문이 그대로, 확인하면 둘 다 바뀐다', async () => {
    const { user, body } = await openDesktop()
    await waitFor(() => expect(screen.getByTestId('create-type-select')).toHaveTextContent('태스크'))
    await act(async () => {
      const ed = editorOf(body())
      ed.commands.focus('end')
      ed.commands.insertContent('메모')
    })
    await chooseTemplate(user, '기능 결함')
    expect(await screen.findByTestId('create-template-blocked')).toBeInTheDocument()
    expect(screen.getByTestId('create-type-select')).toHaveTextContent('태스크')
    expect(bodyText(body)).toBe('메모')
    await user.click(screen.getByTestId('create-template-replace'))
    // 확인 문구는 고른(다른 유형) 템플릿의 우선순위 유무로 가른다.
    expect(await screen.findByTestId('create-template-replace-dialog')).toHaveTextContent('라벨·우선순위도')
    await user.click(screen.getByTestId('create-template-replace-confirm'))
    await waitFor(() => expect(bodyText(body)).toBe('기능 결함 본문'))
    expect(screen.getByTestId('create-type-select')).toHaveTextContent('버그')
    expect(screen.getByTestId('create-template-select')).toHaveTextContent('기능 결함')
    expect(screen.queryByTestId('create-template-blocked')).not.toBeInTheDocument()
  })

  it('「템플릿 없음」을 고르면 템플릿 원문은 비워지고, 손댄 본문은 그대로다', async () => {
    const { user, body } = await openDesktop()
    await chooseType(user, '버그')
    await waitFor(() => expect(bodyText(body)).toBe('기능 결함 본문'))
    await chooseTemplate(user, '템플릿 없음')
    await waitFor(() => expect(bodyText(body)).toBe(''))
    await chooseTemplate(user, '성능 결함')
    await waitFor(() => expect(bodyText(body)).toBe('성능 결함 본문'))
    await act(async () => {
      const ed = editorOf(body())
      ed.commands.focus('end')
      ed.commands.insertContent('!')
    })
    await chooseTemplate(user, '템플릿 없음')
    expect(bodyText(body)).toBe('성능 결함 본문!')
  })

  it('손대지 않았으면 「템플릿 없음」·템플릿 없는 유형으로 바꿀 때 앞 템플릿의 라벨·우선순위가 기본값으로 돌아온다', async () => {
    const { user, body } = await openDesktop()
    await chooseType(user, '버그')
    await waitFor(() => expect(bodyText(body)).toBe('기능 결함 본문'))
    expect(document.getElementById('issue-priority')).toHaveTextContent('높음')
    await chooseTemplate(user, '성능 결함') // 우선순위·라벨 없는 템플릿
    await waitFor(() => expect(bodyText(body)).toBe('성능 결함 본문'))
    expect(document.getElementById('issue-priority')).toHaveTextContent('보통')
    expect(within(screen.getByTestId('create-labels')).queryByText('버그')).not.toBeInTheDocument()
  })

  it('「바꾸기」 확인 때 우선순위 없는 템플릿이면 사람이 고른 우선순위는 그대로다', async () => {
    const { user, body } = await openDesktop()
    await chooseType(user, '버그')
    await waitFor(() => expect(bodyText(body)).toBe('기능 결함 본문'))
    await pick(user, document.getElementById('issue-priority')!, '낮음')
    await act(async () => {
      const ed = editorOf(body())
      ed.commands.focus('end')
      ed.commands.insertContent('!')
    })
    await chooseTemplate(user, '성능 결함')
    await user.click(await screen.findByTestId('create-template-replace'))
    await user.click(await screen.findByTestId('create-template-replace-confirm'))
    await waitFor(() => expect(bodyText(body)).toBe('성능 결함 본문'))
    expect(document.getElementById('issue-priority')).toHaveTextContent('낮음')
  })

  it('만들면 POST 의 body·priority·labelIds 가 화면 값과 같다', async () => {
    const { user, api, body, title } = await openDesktop()
    fireEvent.change(title, { target: { value: '결함' } })
    await chooseType(user, '버그')
    await waitFor(() => expect(bodyText(body)).toBe('기능 결함 본문'))
    await user.click(screen.getByRole('button', { name: '생성' }))
    await waitFor(() => expect(api.posts).toHaveLength(1))
    expect(api.posts[0]).toMatchObject({ body: '기능 결함 본문', priority: 'HIGH', labelIds: [501] })
  })

  it('템플릿 조회가 500 이어도 창이 열리고 고르기는 없고 만들 수 있다', async () => {
    const { user, api, title } = await openDesktop(500)
    await chooseType(user, '버그')
    expect(screen.queryByTestId('create-template-select')).not.toBeInTheDocument()
    fireEvent.change(title, { target: { value: '실패해도' } })
    await user.click(screen.getByRole('button', { name: '생성' }))
    await waitFor(() => expect(api.posts).toHaveLength(1))
  })

  it('템플릿만 들어간 창은 취소가 확인 없이 닫히고, 한 글자 더 쓰면 확인 창이 뜬다', async () => {
    const onOpenChange = vi.fn()
    const { user, body } = await openDesktop(200, [], onOpenChange)
    await chooseType(user, '버그')
    await waitFor(() => expect(bodyText(body)).toBe('기능 결함 본문'))
    await user.click(screen.getByRole('button', { name: '취소' }))
    expect(screen.queryByTestId('issue-create-discard-dialog')).not.toBeInTheDocument()
    expect(onOpenChange).toHaveBeenCalledWith(false)
    onOpenChange.mockClear()
    await act(async () => {
      const ed = editorOf(body())
      ed.commands.focus('end')
      ed.commands.insertContent('!')
    })
    await user.click(screen.getByRole('button', { name: '취소' }))
    expect(await screen.findByTestId('issue-create-discard-dialog')).toBeInTheDocument()
    expect(onOpenChange).not.toHaveBeenCalled()
  })

  it('AI 분류가 우선순위를 돌려주면 템플릿 기본값이 아니라 AI 제안으로 남는다', async () => {
    const classify = http.post(`${BASE}/issues/ai-classify`, () =>
      HttpResponse.json({ type: 'BUG', priority: 'HIGHEST', labels: [], reason: '긴급' }))
    const { user, body, title } = await openDesktop(200, [classify])
    fireEvent.change(title, { target: { value: '결함' } })
    await user.click(await screen.findByTestId('ai-classify-btn'))
    expect(await screen.findByTestId('ai-classify-reason')).toBeInTheDocument()
    await waitFor(() => expect(bodyText(body)).toBe('기능 결함 본문'))
    expect(document.getElementById('issue-priority')).toHaveTextContent('매우 높음')
  })

  it('템플릿의 기본 라벨이 프로젝트 라벨 목록에 없으면(삭제됨) 만들기 payload 에 싣지 않는다', async () => {
    const noLabels = http.get(`${BASE}/labels`, () => HttpResponse.json([]))
    const { user, api, body, title } = await openDesktop(200, [noLabels])
    fireEvent.change(title, { target: { value: '결함' } })
    await chooseType(user, '버그')
    await waitFor(() => expect(bodyText(body)).toBe('기능 결함 본문'))
    await user.click(screen.getByRole('button', { name: '생성' }))
    await waitFor(() => expect(api.posts).toHaveLength(1))
    expect(api.posts[0]).not.toHaveProperty('labelIds')
  })

  it('템플릿 목록을 아직 받는 중이면 고르기가 없고 만들 수 있다', async () => {
    let release: () => void = () => {}
    const gate = new Promise<void>((r) => { release = r })
    const slow = http.get(`${BASE}/issue-templates`, async () => {
      await gate
      return HttpResponse.json([FUNC, PERF])
    })
    try {
      const { user, api, title } = await openDesktop(200, [slow])
      await chooseType(user, '버그')
      expect(screen.queryByTestId('create-template-select')).not.toBeInTheDocument()
      fireEvent.change(title, { target: { value: '지연' } })
      await user.click(screen.getByRole('button', { name: '생성' }))
      await waitFor(() => expect(api.posts).toHaveLength(1))
    } finally {
      release() // 단언이 실패해도 막아 둔 응답을 풀어 다음 테스트에 남지 않게 한다
    }
  })

  it('템플릿 없는 유형으로 바꿔도 사람이 쓴 본문은 그대로다', async () => {
    const { user, body } = await openDesktop()
    await chooseType(user, '버그')
    await waitFor(() => expect(bodyText(body)).toBe('기능 결함 본문'))
    await act(async () => {
      const ed = editorOf(body())
      ed.commands.focus('end')
      ed.commands.insertContent('!')
    })
    await chooseType(user, '태스크')
    // 사람이 유형을 바꾸면 선택은 그 유형의 기본(없으면 「템플릿 없음」)으로 돌아간다.
    await waitFor(() => expect(screen.getByTestId('create-template-select')).toHaveTextContent('템플릿 없음'))
    expect(bodyText(body)).toBe('기능 결함 본문!')
  })

  it('다른 유형 템플릿을 고른 뒤 사람이 유형을 바꾸면 선택이 그 유형 기본(없으면 없음)으로 돌아간다', async () => {
    const { user } = await openDesktop()
    await waitFor(() => expect(screen.getByTestId('create-type-select')).toHaveTextContent('태스크'))
    await chooseTemplate(user, '성능 결함')
    await waitFor(() => expect(screen.getByTestId('create-type-select')).toHaveTextContent('버그'))
    await chooseType(user, '스토리')
    await waitFor(() => expect(screen.getByTestId('create-template-select')).toHaveTextContent('템플릿 없음'))
  })

  it('창을 닫았다 다시 열면 우선순위 손댐이 초기화돼 템플릿이 다시 채워진다', async () => {
    const api = createApi()
    function Harness() {
      const [open, setOpen] = useState(true)
      return (
        <>
          <button onClick={() => setOpen(true)}>다시 열기</button>
          <IssueCreateDialog projectKey={KEY} open={open} onOpenChange={setOpen} />
        </>
      )
    }
    const { user } = renderScreen(<Harness />, { path: `/projects/${KEY}`, handlers: api.handlers })
    await screen.findByRole('dialog')
    await chooseType(user, '버그')
    await waitFor(() => expect(document.getElementById('issue-priority')).toHaveTextContent('높음'))
    await pick(user, document.getElementById('issue-priority')!, '낮음')
    await user.click(screen.getByRole('button', { name: '취소' }))
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
    await user.click(screen.getByRole('button', { name: '다시 열기' }))
    await screen.findByRole('dialog')
    await chooseType(user, '버그')
    await waitFor(() => expect(document.getElementById('issue-priority')).toHaveTextContent('높음'))
  })

  it('프로젝트를 바꾸면 손대지 않은 템플릿 본문이 새 프로젝트 템플릿으로 바뀌고 「바꾸기」 안내는 뜨지 않는다', async () => {
    const tpl = (id: number, projectId: number, body: string): IssueTemplateResponse => ({
      id, projectId, typeId: 1, name: body, body, defaultPriority: null, isDefault: true, position: 0, labels: [], createdBy: null, viewerCanManage: true,
    })
    const api = projectSwitchApi()
    const handlers = [
      // 알파(3)·베타(4) 각각의 TASK 기본 템플릿 — 프로젝트 공통 핸들러보다 먼저 맞게 앞에 둔다.
      http.get('/api/v1/projects/ALPHA/issue-templates', () => HttpResponse.json([tpl(21, 3, '알파 본문')])),
      http.get('/api/v1/projects/BETA/issue-templates', () => HttpResponse.json([tpl(22, 4, '베타 본문')])),
      ...api.handlers,
    ]
    const { user } = renderScreen(<IssueCreateDialog projectKey="" selectProject open onOpenChange={() => {}} />, { handlers })
    // 프로젝트 목록을 받기 전엔 대기용 창이 먼저 뜬다 — 제목 칸이 생긴 뒤의 창을 쓴다.
    const titleInput = await screen.findByLabelText(/제목/, {}, { timeout: SCREEN_LOAD_TIMEOUT })
    const dialog = titleInput.closest<HTMLElement>('[role="dialog"]')!
    const body = () => within(dialog).getByTestId('issue-body')
    await waitFor(() => expect(body().textContent).toBe('알파 본문'))
    await user.click(within(dialog).getByRole('combobox', { name: '프로젝트' }))
    await user.click(await screen.findByRole('option', { name: '베타 팀' }))
    await waitFor(() => expect(body().textContent).toBe('베타 본문'))
    expect(screen.queryByTestId('create-template-blocked')).not.toBeInTheDocument()
  })

  it('템플릿 목록이 라벨 목록보다 먼저 와도 기본 라벨이 빠지지 않고 만들기 payload 에 실린다', async () => {
    let release: () => void = () => {}
    const gate = new Promise<void>((r) => { release = r })
    const slowLabels = http.get(`${BASE}/labels`, async () => {
      await gate
      return HttpResponse.json([BUG_LABEL])
    })
    try {
      const { user, api, body, title } = await openDesktop(200, [slowLabels])
      fireEvent.change(title, { target: { value: '결함' } })
      await chooseType(user, '버그')
      await waitFor(() => expect(bodyText(body)).toBe('기능 결함 본문'))
      release()
      await waitFor(() => expect(screen.getByTestId('create-labels')).toHaveTextContent('버그'))
      await user.click(screen.getByRole('button', { name: '생성' }))
      await waitFor(() => expect(api.posts).toHaveLength(1))
      expect(api.posts[0].labelIds).toEqual([501])
    } finally {
      release()
    }
  })

  it('「바꾸기」 확인 문구는 템플릿에 우선순위가 없으면 라벨만 말한다', async () => {
    const { user, body } = await openDesktop()
    await chooseType(user, '버그')
    await waitFor(() => expect(bodyText(body)).toBe('기능 결함 본문'))
    await act(async () => {
      const ed = editorOf(body())
      ed.commands.focus('end')
      ed.commands.insertContent('!')
    })
    await chooseTemplate(user, '성능 결함')
    await user.click(await screen.findByTestId('create-template-replace'))
    const dlg = await screen.findByTestId('create-template-replace-dialog')
    expect(dlg).toHaveTextContent('라벨도 템플릿 값으로')
    expect(dlg).not.toHaveTextContent('우선순위')
  })

  it('이미지를 올리는 중에 유형을 바꿔도 본문 칸을 다시 만들지 않아 올리던 이미지가 남고 업로드가 끝나면 만들 수 있다', async () => {
    let release: () => void = () => {}
    const gate = new Promise<void>((r) => { release = r })
    const slowUpload = http.post(`${BASE}/issue-images`, async () => {
      await gate
      return HttpResponse.json({ fileId: 8, url: `/api/v1/projects/${KEY}/issue-images/8`, name: 'shot.png', mimeType: 'image/png', size: 1 })
    })
    // 업로드가 끝나면 본문 칸이 그림을 불러온다 — 빈 성공으로 받는다.
    const image = http.get(`${BASE}/issue-images/8`, () => new HttpResponse(new Uint8Array([1]), { headers: { 'Content-Type': 'image/png' } }))
    try {
      const { user, body, title } = await openDesktop(200, [slowUpload, image])
      fireEvent.change(title, { target: { value: '결함' } })
      pasteInto(body(), { file: new File(['x'], 'shot.png', { type: 'image/png' }) })
      await waitFor(() => expect(screen.getByRole('button', { name: '생성' })).toBeDisabled())
      await chooseType(user, '버그')
      expect(bodyText(body)).not.toContain('기능 결함 본문')
      release()
      await waitFor(() => expect(screen.getByRole('button', { name: '생성' })).toBeEnabled())
    } finally {
      release()
    }
  })

  it('템플릿을 못 쓰는 프로젝트(개인)로 바뀌면 앞 프로젝트 템플릿 본문이 비워지고 만들기에 실리지 않는다', async () => {
    const api = createApi()
    const personal = [
      http.get('/api/v1/projects/ME', () => HttpResponse.json(createProject({ id: 1, key: 'ME', type: 'PERSONAL', isDefault: true }))),
      http.get('/api/v1/projects/ME/types', () => HttpResponse.json(systemTypes())),
      http.get('/api/v1/projects/ME/:sub', () => HttpResponse.json([])),
    ]
    function Harness() {
      const [key, setKey] = useState(KEY)
      return (
        <>
          <button onClick={() => setKey('ME')}>개인으로</button>
          <IssueCreateDialog projectKey={key} open onOpenChange={() => {}} />
        </>
      )
    }
    const { user } = renderScreen(<Harness />, { path: `/projects/${KEY}`, handlers: [...personal, ...api.handlers] })
    await screen.findByRole('dialog')
    await chooseType(user, '버그')
    await waitFor(() => expect(screen.getByTestId('issue-body').textContent).toBe('기능 결함 본문'))
    fireEvent.click(screen.getByText('개인으로')) // 모달이 바깥을 aria-hidden 으로 가려 hidden 포함
    await waitFor(() => expect(screen.getByTestId('issue-body').textContent).toBe(''))
  })
})

describe('유형 전환 시 기본 템플릿 선택 유지(WP-2357 반려)', () => {
  it('버그 기본 템플릿이 선택된 채 스토리로 바꾸면 스토리 기본 템플릿이 채워지고 선택으로 남는다', async () => {
    const { user, body } = await openDesktop(200, [templatesOf([FUNC, PERF, STORYT])])
    await chooseType(user, '버그')
    await waitFor(() => expect(bodyText(body)).toBe('기능 결함 본문'))
    await chooseType(user, '스토리')
    await waitFor(() => expect(bodyText(body)).toBe('사용자 스토리 본문'))
    // 선택이 해제(「템플릿 없음」)로 풀리면 안 된다.
    await waitFor(() => expect(screen.getByTestId('create-template-select')).toHaveTextContent('사용자 스토리'))
    expect(screen.getByTestId('create-template-select')).not.toHaveTextContent('템플릿 없음')
  })

  it('본문을 직접 쓴 뒤 유형을 바꾸면 「바꾸기」 안내가 계속 보인다', async () => {
    const { user, body } = await openDesktop(200, [templatesOf([FUNC, PERF, STORYT])])
    await chooseType(user, '버그')
    await waitFor(() => expect(bodyText(body)).toBe('기능 결함 본문'))
    await act(async () => {
      const ed = editorOf(body())
      ed.commands.focus('end')
      ed.commands.insertContent('!')
    })
    await chooseType(user, '스토리')
    expect(await screen.findByText('본문을 이미 써서 템플릿을 넣지 않았습니다')).toBeInTheDocument()
    expect(bodyText(body)).toBe('기능 결함 본문!')
    // 한 박자 뒤에도 안내가 남는다.
    await act(async () => { await new Promise((r) => setTimeout(r, 50)) })
    expect(screen.getByTestId('create-template-replace')).toBeInTheDocument()
  })

  it('「바꾸기」 대기 중 사람이 유형을 그 템플릿의 유형으로 직접 바꿔도 고른 템플릿이 유지되고 안내도 남는다', async () => {
    // 기본이 아닌 다른 유형 템플릿(성능 결함)을 본문을 쓴 채 고르면 대기 — 유형을 직접 버그로 바꿔도 기본(기능 결함)으로 바뀌면 안 된다.
    const { user, body } = await openDesktop()
    await waitFor(() => expect(screen.getByTestId('create-type-select')).toHaveTextContent('태스크'))
    await act(async () => {
      const ed = editorOf(body())
      ed.commands.focus('end')
      ed.commands.insertContent('메모')
    })
    await chooseTemplate(user, '성능 결함')
    expect(await screen.findByTestId('create-template-blocked')).toBeInTheDocument()
    await chooseType(user, '버그')
    await waitFor(() => expect(screen.getByTestId('create-type-select')).toHaveTextContent('버그'))
    expect(screen.getByTestId('create-template-select')).toHaveTextContent('성능 결함')
    expect(screen.getByTestId('create-template-blocked')).toBeInTheDocument()
    expect(bodyText(body)).toBe('메모')
    // 확인하면 고른 템플릿(기본이 아닌 성능 결함)으로 바뀐다.
    await user.click(screen.getByTestId('create-template-replace'))
    await user.click(await screen.findByTestId('create-template-replace-confirm'))
    await waitFor(() => expect(bodyText(body)).toBe('성능 결함 본문'))
  })

  it('「바꾸기」 대기 중 유형을 직접 바꿔 선택을 유지한 뒤 본문을 비우면 고른 템플릿이 들어가고 안내는 다시 뜨지 않는다', async () => {
    const { user, body } = await openDesktop()
    await waitFor(() => expect(screen.getByTestId('create-type-select')).toHaveTextContent('태스크'))
    await act(async () => {
      const ed = editorOf(body())
      ed.commands.focus('end')
      ed.commands.insertContent('메모')
    })
    await chooseTemplate(user, '성능 결함')
    await screen.findByTestId('create-template-blocked')
    await chooseType(user, '버그')
    await waitFor(() => expect(screen.getByTestId('create-type-select')).toHaveTextContent('버그'))
    await act(async () => { editorOf(body()).commands.clearContent(true) })
    await waitFor(() => expect(screen.queryByTestId('create-template-blocked')).not.toBeInTheDocument())
    await waitFor(() => expect(bodyText(body)).toBe('성능 결함 본문'))
    expect(screen.getByTestId('create-template-select')).toHaveTextContent('성능 결함')
    expect(screen.queryByTestId('create-template-blocked')).not.toBeInTheDocument()
    // 이어서 글을 더해도 이미 적용한 뒤라 안내가 다시 뜨지 않는다.
    await act(async () => {
      const ed = editorOf(body())
      ed.commands.focus('end')
      ed.commands.insertContent('!')
    })
    expect(screen.queryByTestId('create-template-blocked')).not.toBeInTheDocument()
  })

  it('유지한 상태에서 셋째 유형으로 옮기면 유지는 끝나 본문을 비워도 기본 템플릿이 들어가지 않는다(WP-2357 반려)', async () => {
    const { user, body } = await openDesktop(200, [templatesOf([FUNC, PERF, STORYT])])
    await waitFor(() => expect(screen.getByTestId('create-type-select')).toHaveTextContent('태스크'))
    await act(async () => {
      const ed = editorOf(body())
      ed.commands.focus('end')
      ed.commands.insertContent('메모')
    })
    await chooseTemplate(user, '성능 결함')
    await screen.findByTestId('create-template-blocked')
    await chooseType(user, '버그') // 유지 상태 진입
    await waitFor(() => expect(screen.getByTestId('create-type-select')).toHaveTextContent('버그'))
    await chooseType(user, '스토리') // 셋째 유형 — 기본 템플릿 경로로 유지 해제
    await waitFor(() => expect(screen.getByTestId('create-type-select')).toHaveTextContent('스토리'))
    await act(async () => { editorOf(body()).commands.clearContent(true) })
    await waitFor(() => expect(bodyText(body)).toBe(''))
  })

  it('프로젝트 유형 목록에 없는 유형의 템플릿은 고르기 목록에 나오지 않는다', async () => {
    const GHOST = { ...TASKT, id: 15, typeId: 999, name: '유령 유형 템플릿' } satisfies IssueTemplateResponse
    const { user } = await openDesktop(200, [templatesOf([FUNC, PERF, GHOST])])
    await chooseType(user, '버그')
    await user.click(await screen.findByTestId('create-template-select'))
    await screen.findByRole('option', { name: /기능 결함/ })
    expect(screen.queryByRole('option', { name: /유령 유형 템플릿/ })).not.toBeInTheDocument()
  })
})

describe('같은 유형 템플릿 「바꾸기」 대기 중 본문 비우기(WP-2366)', () => {
  // 우선순위·라벨이 있는 같은 유형(버그) 템플릿 — 기본(기능 결함)과 값이 달라 적용 여부가 드러난다.
  const SEC = {
    ...PERF, id: 16, name: '보안 결함', body: '보안 결함 본문', defaultPriority: 'LOW' as const, position: 2,
  } satisfies IssueTemplateResponse
  const typeBugAndWrite = async () => {
    const view = await openDesktop(200, [templatesOf([FUNC, PERF, SEC])])
    await chooseType(view.user, '버그')
    await waitFor(() => expect(bodyText(view.body)).toBe('기능 결함 본문'))
    await act(async () => {
      const ed = editorOf(view.body())
      ed.commands.focus('end')
      ed.commands.insertContent('메모')
    })
    return view
  }
  const clearBody = async (body: () => HTMLElement) => act(async () => { editorOf(body()).commands.clearContent(true) })

  it('같은 유형 템플릿을 고른 뒤 본문을 비우면 그 템플릿의 본문·라벨·우선순위가 채워지고 안내는 없다', async () => {
    const { user, body } = await typeBugAndWrite()
    await chooseTemplate(user, '보안 결함')
    await screen.findByTestId('create-template-blocked')
    await clearBody(body)
    await waitFor(() => expect(bodyText(body)).toBe('보안 결함 본문'))
    expect(screen.queryByTestId('create-template-blocked')).not.toBeInTheDocument()
    // 라벨·우선순위는 고르는 순간(본문이 막혀도) 이미 템플릿 값으로 바뀌어 비운 뒤 단언해도 고침을 가르지 못해 두지 않는다 —
    // 고침을 가르는 것은 본문 채움과 안내 사라짐이다(우선순위 유지는 아래 시험).
  })

  it('대기 중 다른 템플릿을 고르면 비웠을 때 마지막에 고른 템플릿이 들어간다', async () => {
    const { user, body } = await typeBugAndWrite()
    await chooseTemplate(user, '성능 결함')
    await screen.findByTestId('create-template-blocked')
    await chooseTemplate(user, '보안 결함')
    await clearBody(body)
    await waitFor(() => expect(bodyText(body)).toBe('보안 결함 본문'))
    expect(bodyText(body)).not.toContain('성능')
  })

  it('우선순위를 직접 바꾼 뒤 비워도 우선순위는 유지된다', async () => {
    const { user, body } = await typeBugAndWrite()
    await pick(user, document.getElementById('issue-priority')!, '보통')
    await chooseTemplate(user, '보안 결함')
    await screen.findByTestId('create-template-blocked')
    await clearBody(body)
    await waitFor(() => expect(bodyText(body)).toBe('보안 결함 본문'))
    expect(document.getElementById('issue-priority')).toHaveTextContent('보통')
  })
})

describe('본문이 직전 템플릿 원문으로 돌아가면 「바꾸기」 안내가 사라진다(WP-2379)', () => {
  const SEC = {
    ...PERF, id: 16, name: '보안 결함', body: '보안 결함 본문', defaultPriority: 'LOW' as const, position: 2,
  } satisfies IssueTemplateResponse
  // 본문 끝에 「메모」를 덧붙인다.
  const appendMemo = async (body: () => HTMLElement) => {
    await act(async () => {
      const ed = editorOf(body())
      ed.commands.focus('end')
      ed.commands.insertContent('메모')
    })
  }
  // 기본 템플릿(기능 결함 본문)이 들어간 본문 뒤에 「메모」를 덧붙인 상태에서 같은 유형의 다른 템플릿을 골라 안내를 띄운다.
  const setup = async (list: IssueTemplateResponse[] = [FUNC, PERF, SEC]) => {
    const view = await openDesktop(200, [templatesOf(list)])
    await chooseType(view.user, '버그')
    await waitFor(() => expect(bodyText(view.body)).toBe('기능 결함 본문'))
    await appendMemo(view.body)
    await chooseTemplate(view.user, '보안 결함')
    await screen.findByTestId('create-template-blocked')
    return view
  }

  it('덧붙인 글만 지워 본문이 직전 템플릿 원문이 되면 안내가 사라지고 고른 템플릿이 채워진다', async () => {
    const { body } = await setup()
    await act(async () => { editorOf(body()).commands.setContent('기능 결함 본문', true) })
    await waitFor(() => expect(bodyText(body)).toBe('보안 결함 본문'))
    expect(screen.queryByTestId('create-template-blocked')).not.toBeInTheDocument()
    expect(document.getElementById('issue-priority')).toHaveTextContent('낮음')
  })

  it('다른 글이 남아 있으면 안내가 그대로 남는다', async () => {
    const { body } = await setup()
    await act(async () => { editorOf(body()).commands.setContent('기능 결함 본문 다른 글', true) })
    // 안내가 사라지는 쪽의 시험처럼 반영 시간을 두고 단언한다 — 바로 단언하면 사라지는 갱신이 늦게 와도 통과한다.
    await act(async () => { await new Promise((r) => setTimeout(r, 50)) })
    expect(screen.getByTestId('create-template-blocked')).toBeInTheDocument()
    expect(bodyText(body)).toBe('기능 결함 본문 다른 글')
  })

  it('기본 템플릿 자동 적용이 막힌 채 본문이 직전 원문으로 돌아와도 안내가 그대로 남는다(회귀 방지)', async () => {
    const view = await openDesktop(200, [templatesOf([FUNC, PERF, SEC, STORYT])])
    await chooseType(view.user, '버그')
    await waitFor(() => expect(bodyText(view.body)).toBe('기능 결함 본문'))
    await appendMemo(view.body)
    // 본문이 차 있어 스토리 기본 템플릿이 막힌다 — 안내가 뜬다.
    await chooseType(view.user, '스토리')
    await screen.findByTestId('create-template-blocked')
    await act(async () => { editorOf(view.body()).commands.setContent('기능 결함 본문', true) })
    await act(async () => { await new Promise((r) => setTimeout(r, 50)) })
    expect(screen.getByTestId('create-template-blocked')).toBeInTheDocument()
    expect(bodyText(view.body)).toBe('기능 결함 본문')
  })

  it('다른 유형 템플릿 「바꾸기」 대기 중 본문이 직전 원문으로 돌아와도 선택과 안내가 그대로다', async () => {
    const { user, body } = await setup([FUNC, PERF, SEC, TASKT])
    await chooseTemplate(user, '일반 업무')
    await screen.findByTestId('create-template-blocked')
    await act(async () => { editorOf(body()).commands.setContent('기능 결함 본문', true) })
    await act(async () => { await new Promise((r) => setTimeout(r, 50)) })
    expect(screen.getByTestId('create-template-blocked')).toBeInTheDocument()
    expect(screen.getByTestId('create-template-select')).toHaveTextContent('일반 업무')
  })
})
