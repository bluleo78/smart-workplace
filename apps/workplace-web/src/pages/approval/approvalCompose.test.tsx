// @vitest-environment jsdom
// 새 기안·임시 저장 고치기 화면(WP-3193) — 폼 입력 → 만들기·고치기·상신 요청 본문, 결재선, 실패·409, 나가기 확인, 주소 이동.
// 실제 라우트 트리(App)로 띄운다 — 새 기안이 고치기 주소로 바뀔 때 같은 폼이 남는지는 라우트를 거쳐야 보인다.
import '@/components/approval-app/ApprovalModuleLayout'
import '@/pages/approval/ApprovalBoxPage'
import '@/pages/approval/ApprovalComposePage'
import '@/pages/approval/ApprovalDocumentPage'

import { act, fireEvent, screen, waitFor, within } from '@testing-library/react'
import { http, HttpResponse, type RequestHandler } from 'msw'
import { describe, expect, test } from 'vitest'

import { approvalKeys } from '@/hooks/queries/approvalKeys'
import { INCOMPLETE_DATE_MESSAGE } from '@/lib/dateInput'
import { expectNoRequest, setBadInput } from '@/test/dateInput'
import { PAGE_LOAD_TIMEOUT, renderPage, settleHistory } from '@/test/renderPage'
import type { ApprovalDocument, ApprovalForm, DefaultLineSuggestion, FormField } from '@/types/approval'

import {
  createApprovalDocument,
  createApprovalForm,
  createApprovalPage,
  createDefaultLine,
} from '../../test/kits/approval/factories'

const field = (key: string, over: Partial<FormField>): FormField => ({
  key, label: key, type: 'TEXT', required: false, options: [], help: '', ...over,
})
const amount = field('amount', { label: '금액', type: 'MONEY' })
const reason = field('reason', { label: '사유', required: true })
const work = createApprovalForm({ id: 1, name: '업무 기안', fields: [amount, reason] })
const leave = createApprovalForm({
  id: 2, name: '휴가 신청', bodyTemplate: '휴가 내용을 적어 주세요', fields: [field('day', { label: '휴가일', type: 'DATE' })],
})

/** 양식별 기본 결재선 — 업무 기안은 박결재, 휴가 신청은 이팀장. */
const lineOf = (formId: number): DefaultLineSuggestion =>
  createDefaultLine(formId === 2 ? { steps: [{ kind: 'APPROVAL', userId: 5, userName: '이팀장' }] } : {})

/** 내(id 1) 임시 저장 문서. */
const draftDoc = (over: Partial<ApprovalDocument> = {}) =>
  createApprovalDocument({
    id: 7, status: 'DRAFT', docNumber: null, submittedAt: null, history: [], version: 3, drafterId: 1, drafterName: '나',
    fields: work.fields, fieldValues: { amount: 12000, reason: '노후' }, title: '모니터 구매', body: '두 대',
    line: [{ seq: 0, kind: 'APPROVAL', userId: 6, userName: '최부장', state: 'WAITING', held: false, comment: null, actedAt: null }],
    myActions: ['EDIT', 'DELETE', 'SUBMIT'],
    ...over,
  })

const people = [[12, '김재무'], [13, '한인사']].map(([userId, name]) => ({
  userId, username: 'u' + userId, name, email: null, title: null, kind: 'HUMAN', active: true,
  membershipRole: 'MEMBER', membershipStatus: 'ACTIVE', department: null,
}))

interface Options {
  forms?: ApprovalForm[]
  docs?: ApprovalDocument[]
  extra?: RequestHandler[]
}

/** 문서를 들고 있는 가짜 결재 서버로 화면을 연다 — 쓰기 요청은 calls, 기본 결재선 요청은 lineCalls 에 모인다. */
function open(path: string, { forms = [work, leave], docs = [], extra = [] }: Options = {}) {
  const calls: { method: string; path: string; body: unknown }[] = []
  const lineCalls: string[] = []
  const stored = new Map(docs.map((d) => [d.id, d]))
  const record = async (request: Request) => {
    const body = await request.clone().json()
    calls.push({ method: request.method, path: new URL(request.url).pathname.replace('/api/v1/approval', ''), body })
  }
  const keep = (doc: ApprovalDocument) => {
    stored.set(doc.id, doc)
    return HttpResponse.json(doc)
  }
  const view = renderPage(path, {
    handlers: [
      // 기록만 하고 넘긴다(응답 없음) — extra 가 응답을 바꿔도 요청은 모두 모인다.
      http.post('/api/v1/approval/documents', ({ request }) => void record(request)),
      http.put('/api/v1/approval/documents/:id', ({ request }) => void record(request)),
      http.post('/api/v1/approval/documents/:id/submit', ({ request }) => void record(request)),
      http.get('/api/v1/approval/forms/:id/default-line', ({ request, params }) => {
        lineCalls.push(String(params.id) + new URL(request.url).search)
      }),
      ...extra,
      http.get('/api/v1/approval/forms', () => HttpResponse.json(forms)),
      http.get('/api/v1/approval/forms/:id/default-line', ({ params }) => HttpResponse.json(lineOf(Number(params.id)))),
      http.get('/api/v1/approval/documents', () => HttpResponse.json(createApprovalPage([]))),
      http.get('/api/v1/approval/documents/:id', ({ params }) => {
        const doc = stored.get(Number(params.id))
        return doc ? HttpResponse.json(doc) : new HttpResponse(null, { status: 404 })
      }),
      http.post('/api/v1/approval/documents', () => keep(draftDoc({ id: 50, version: 0 }))),
      http.put('/api/v1/approval/documents/:id', ({ params }) => {
        const doc = stored.get(Number(params.id))!
        return keep({ ...doc, version: doc.version + 1 })
      }),
      http.post('/api/v1/approval/documents/:id/submit', ({ params }) =>
        keep({ ...stored.get(Number(params.id))!, status: 'IN_PROGRESS', docNumber: 'IAC-2026-0001', myActions: [] }),
      ),
      http.get('/api/v1/members', () =>
        HttpResponse.json({ content: people, page: 0, size: 100, totalElements: people.length, totalPages: 1 }),
      ),
    ],
  })
  return { ...view, calls, lineCalls, stored }
}

const titleInput = () => screen.getByRole('textbox', { name: '제목' })
const bodyInput = () => screen.getByRole('textbox', { name: '본문' })
const change = (el: HTMLElement, value: string) => fireEvent.change(el, { target: { value } })
const button = (name: string) => screen.getByRole('button', { name })
const chip = (name: string | RegExp) => within(screen.getByRole('radiogroup', { name: '양식' })).getByRole('radio', { name })
const lineItems = () =>
  within(screen.getByRole('list', { name: '결재선 단계' })).getAllByRole('listitem').map((li) => li.textContent)
const lineShown = (...items: string[]) => waitFor(() => expect(lineItems()).toEqual(items))
const ready = () => screen.findByRole('textbox', { name: '제목' }, { timeout: PAGE_LOAD_TIMEOUT })

/** 새 기안을 열고 기본 결재선까지 기다린다. */
async function openNew(options?: Options) {
  const view = open('/approval/new', options)
  await ready()
  await lineShown('결재박결재')
  return view
}
async function openEdit(doc = draftDoc(), options: Options = {}) {
  const view = open('/approval/documents/7/edit', { docs: [doc], ...options })
  await ready()
  return view
}
/** 상신할 수 있는 최소 내용. */
function fill() {
  change(titleInput(), '장비 구매')
  change(screen.getByLabelText(/^사유/), '교체')
}

const refuse = (status: number, message: string) => HttpResponse.json({ status, message }, { status })

describe('새 기안', () => {
  test('사이드바 「새 기안」으로 열고 첫 양식의 칸이 보인다', async () => {
    const { user, location } = open('/approval/pending')
    await user.click(await screen.findByRole('link', { name: '새 기안' }, { timeout: PAGE_LOAD_TIMEOUT }))
    await ready()
    expect(location()).toBe('/approval/new')
    expect(chip('업무 기안')).toBeChecked()
    expect(chip('휴가 신청')).not.toBeChecked()
    expect(screen.getByLabelText('금액')).toBeInTheDocument()
    expect(screen.getByLabelText(/^사유/)).toBeInTheDocument()
    expect(screen.getByRole('heading', { level: 1, name: '새 기안 · 업무 기안' })).toBeInTheDocument()
    expect(document.title).toBe('새 기안 · 결재 · Gen:iA Works')
  })

  test('채워서 상신하면 만들고 이어 상신한 뒤 진행 중 문서로 간다', async () => {
    const { user, calls, location } = await openNew()
    change(titleInput(), ' 장비 구매 ')
    await user.click(screen.getByRole('checkbox', { name: '긴급' }))
    change(screen.getByLabelText('금액'), '3420000')
    change(screen.getByLabelText(/^사유/), '교체')
    change(bodyInput(), '노트북')
    await user.click(button('상신'))
    await screen.findByText('상신했습니다')
    await waitFor(() => expect(location()).toBe('/approval/documents/50?box=my-in-progress'))
    const content = {
      formId: 1, title: '장비 구매', body: '노트북', fieldValues: { amount: 3420000, reason: '교체' }, urgent: true,
      draftDeptId: 10, line: [{ kind: 'APPROVAL', userId: 4 }], attachmentFileIds: [],
    }
    expect(calls).toEqual([
      { method: 'POST', path: '/documents', body: content },
      { method: 'POST', path: '/documents/50/submit', body: { ...content, version: 0 } },
    ])
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument()
  })

  test('결재선에 단계를 더하고 순서를 바꾸면 그 순서로 보낸다', async () => {
    const { user, calls } = await openNew()
    fill()
    await user.click(button('바꾸기'))
    await user.click(button('단계 추가'))
    await user.click(button('사람 고르기'))
    await user.click(await screen.findByTestId('member-search-row-12'))
    await user.selectOptions(screen.getByLabelText('2번째 단계 종류'), 'AGREEMENT')
    await user.click(button('2번째 단계 위로'))
    await user.click(button('상신'))
    await screen.findByText('상신했습니다')
    const line = [{ kind: 'AGREEMENT', userId: 12 }, { kind: 'APPROVAL', userId: 4 }]
    expect(calls.map((c) => c.body)).toEqual([expect.objectContaining({ line }), expect.objectContaining({ line })])
  })

  test('기본 결재선이 비면 상신을 막는다', async () => {
    const { user, calls } = open('/approval/new', {
      extra: [http.get('/api/v1/approval/forms/:id/default-line', () => HttpResponse.json(createDefaultLine({ steps: [] })))],
    })
    await ready()
    await screen.findByText('결재자를 지정해 주세요')
    fill()
    await user.click(button('상신'))
    expect(await screen.findByRole('alert')).toHaveTextContent('결재자를 지정해 주세요')
    await expectNoRequest(calls)
  })

  test('기본 결재선을 받는 중이면 상신을 막고, 임시 저장은 빈 결재선으로 보낸다', async () => {
    const { user, calls } = open('/approval/new', {
      extra: [http.get('/api/v1/approval/forms/:id/default-line', () => new Promise<never>(() => {}))],
    })
    await ready()
    fill()
    await user.click(button('상신'))
    expect(await screen.findByText('기본 결재선을 불러오는 중입니다. 잠시 뒤 다시 상신해 주세요')).toBeInTheDocument()
    await expectNoRequest(calls)
    await user.click(button('임시 저장'))
    await waitFor(() => expect(calls).toHaveLength(1))
    expect(calls[0].body).toEqual({
      formId: 1, title: '장비 구매', body: '', fieldValues: { reason: '교체' }, urgent: false, line: [], attachmentFileIds: [],
    })
  })

  test('기본 결재선을 못 받으면 막고, 다시 시도해 받으면 상신된다', async () => {
    let fail = true
    const { user, calls } = open('/approval/new', {
      extra: [
        http.get('/api/v1/approval/forms/:id/default-line', () =>
          fail ? new HttpResponse(null, { status: 500 }) : HttpResponse.json(createDefaultLine()),
        ),
      ],
    })
    await ready()
    await screen.findByText('기본 결재선을 불러오지 못했습니다')
    fill()
    await user.click(button('상신'))
    expect(await screen.findByRole('alert')).toHaveTextContent('기본 결재선을 다시 불러오거나 결재자를 지정해 주세요')
    await expectNoRequest(calls)
    fail = false
    await user.click(button('다시 시도'))
    await lineShown('결재박결재')
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
    await user.click(button('상신'))
    await screen.findByText('상신했습니다')
  })

  test('제목·필수 칸이 비면 칸마다 알리고 첫 칸으로 초점을 옮긴다', async () => {
    const { user, calls } = await openNew()
    await user.click(button('상신'))
    expect(titleInput()).toHaveAccessibleDescription('제목을 입력해 주세요')
    expect(titleInput()).toHaveFocus()
    expect(screen.getByLabelText(/^사유/)).toHaveAccessibleDescription('필수 칸을 입력해 주세요: 사유')
    await expectNoRequest(calls)
    // 고치면 그 칸의 오류만 사라진다.
    change(titleInput(), '제목')
    expect(screen.queryByText('제목을 입력해 주세요')).not.toBeInTheDocument()
    expect(screen.getByText('필수 칸을 입력해 주세요: 사유')).toBeInTheDocument()
  })

  test('덜 넣은 날짜는 임시 저장도 막는다', async () => {
    const { user, calls } = await openNew()
    await user.click(chip('휴가 신청'))
    const day = screen.getByLabelText('휴가일')
    setBadInput(day, true)
    await user.click(button('임시 저장'))
    expect(await screen.findByText(INCOMPLETE_DATE_MESSAGE)).toBeInTheDocument()
    expect(day).toHaveFocus()
    await expectNoRequest(calls)
  })

  test('상신이 막히면 남아서 알리고, 고쳐 다시 상신해도 문서는 하나다', async () => {
    let refused = false
    const { user, calls, location } = await openNew({
      extra: [
        http.post('/api/v1/approval/documents/:id/submit', () => {
          if (refused) return undefined
          refused = true
          return refuse(400, '결재선에 넣을 수 없는 사용자입니다: 4')
        }),
      ],
    })
    fill()
    await user.click(button('상신'))
    expect(await screen.findByRole('alert')).toHaveTextContent('결재선에 넣을 수 없는 사용자입니다: 박결재')
    // 새로고침해도 같은 문서이게 주소만 바뀌고, 배너와 입력은 남는다.
    await waitFor(() => expect(location()).toBe('/approval/documents/50/edit'))
    expect(screen.getByRole('alert')).toHaveTextContent('결재선에 넣을 수 없는 사용자입니다: 박결재')
    expect(titleInput()).toHaveValue('장비 구매')
    change(titleInput(), '장비 구매(수정)')
    await waitFor(() => expect(button('상신')).toBeEnabled())
    await user.click(button('상신'))
    await screen.findByText('상신했습니다')
    expect(calls.map((c) => c.method + ' ' + c.path)).toEqual([
      'POST /documents', 'POST /documents/50/submit', 'POST /documents/50/submit',
    ])
    expect(calls[2].body).toMatchObject({ title: '장비 구매(수정)', version: 0 })
    await waitFor(() => expect(location()).toBe('/approval/documents/50?box=my-in-progress'))
  })

  test('임시 저장하면 고치기 주소로 바뀌고 입력이 남는다 — 이어 고치면 그 문서를 고치고, 나갈 때 다시 묻는다', async () => {
    const { user, calls, location } = await openNew()
    fill()
    const input = titleInput()
    await user.click(button('임시 저장'))
    await screen.findByText('임시 저장했습니다')
    await waitFor(() => expect(location()).toBe('/approval/documents/50/edit'))
    // 서버 응답(다른 제목)으로 다시 채우지 않고 같은 폼이 남는다.
    expect(titleInput()).toBe(input)
    expect(input).toHaveValue('장비 구매')
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument()

    change(input, '장비 구매 2')
    await user.click(button('임시 저장'))
    await waitFor(() => expect(calls).toHaveLength(2))
    expect(calls[1]).toMatchObject({ method: 'PUT', path: '/documents/50', body: { title: '장비 구매 2', version: 0 } })
    await waitFor(() => expect(button('임시 저장')).toBeEnabled())
    // 새 version 을 이어 쓴다.
    change(input, '장비 구매 3')
    await user.click(button('임시 저장'))
    await waitFor(() => expect(calls).toHaveLength(3))
    expect(calls[2].body).toMatchObject({ version: 1 })
    await waitFor(() => expect(button('임시 저장')).toBeEnabled())

    // 주소가 바뀐 뒤에도 나가기 확인이 살아 있다.
    change(input, '저장 안 한 제목')
    await user.click(screen.getByRole('link', { name: /^결재 완료/ }))
    await user.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: '버리고 나가기' }))
    await waitFor(() => expect(location()).toBe('/approval/done'))
  })

  test('임시 저장한 뒤 「새 기안」을 누르면 빈 새 폼이다', async () => {
    const { user, calls, location } = await openNew()
    fill()
    await user.click(button('임시 저장'))
    await waitFor(() => expect(location()).toBe('/approval/documents/50/edit'))
    await user.click(screen.getByRole('link', { name: '새 기안' }))
    await waitFor(() => expect(location()).toBe('/approval/new'))
    await waitFor(() => expect(titleInput()).toHaveValue(''))
    await lineShown('결재박결재')
    fill()
    await user.click(button('임시 저장'))
    await waitFor(() => expect(calls).toHaveLength(2))
    expect(calls[1]).toMatchObject({ method: 'POST', path: '/documents' })
  })

  test('같은 틱에 두 번 눌러도 한 번만 만든다', async () => {
    const { calls } = await openNew()
    fill()
    const save = button('임시 저장')
    act(() => {
      save.dispatchEvent(new MouseEvent('click', { bubbles: true }))
      save.dispatchEvent(new MouseEvent('click', { bubbles: true }))
    })
    await screen.findByText('임시 저장했습니다')
    expect(calls).toHaveLength(1)
  })

  test('저장 안 한 채 사이드바 링크를 누르면 묻고 「계속 쓰기」면 남는다', async () => {
    const { user, location } = await openNew()
    change(titleInput(), '쓰는 중')
    await user.click(screen.getByRole('link', { name: /^결재 완료/ }))
    await user.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: '계속 쓰기' }))
    expect(location()).toBe('/approval/new')
    expect(titleInput()).toHaveValue('쓰는 중')
  })

  test('쓸 수 있는 양식이 없으면 안내한다', async () => {
    open('/approval/new', { forms: [] })
    expect(await screen.findByText('사용할 수 있는 양식이 없습니다', {}, { timeout: PAGE_LOAD_TIMEOUT })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: '상신' })).not.toBeInTheDocument()
  })
})

describe('양식 바꾸기', () => {
  test('결재선·기본 글이 새 양식을 따르고, 돌아오면 앞 양식의 칸 값이 그대로다', async () => {
    const { user } = await openNew()
    change(titleInput(), '남는 제목')
    change(screen.getByLabelText('금액'), '5000')
    await user.click(chip('휴가 신청'))
    await lineShown('결재이팀장')
    expect(bodyInput()).toHaveValue('휴가 내용을 적어 주세요')
    expect(screen.queryByLabelText('금액')).not.toBeInTheDocument()
    expect(titleInput()).toHaveValue('남는 제목')
    change(screen.getByLabelText('휴가일'), '2026-12-24')
    await user.click(chip('업무 기안'))
    expect(screen.getByLabelText('금액')).toHaveValue('5,000')
    expect(bodyInput()).toHaveValue('')
    await user.click(chip('휴가 신청'))
    expect(screen.getByLabelText('휴가일')).toHaveValue('2026-12-24')
    // 손댄 본문은 바꾸지 않는다.
    change(bodyInput(), '제주도')
    await user.click(chip('업무 기안'))
    expect(bodyInput()).toHaveValue('제주도')
  })

  test('손댄 결재선은 양식을 바꿔도 남고 「기본 결재선으로」 누르면 새 기본값이다', async () => {
    const { user } = await openNew()
    await user.click(button('바꾸기'))
    await user.selectOptions(screen.getByLabelText('1번째 단계 종류'), 'AGREEMENT')
    await user.click(button('완료'))
    await user.click(chip('휴가 신청'))
    await lineShown('합의박결재')
    await user.click(button('기본 결재선으로'))
    await lineShown('결재이팀장')
  })
})

describe('기본 결재선을 모른 채 임시 저장', () => {
  // 고치기 요청에서 line 이 빠지면 서버는 저장된 결재선을 유지한다 — 화면에 없는 옛 결재선이 남지 않게 빈 결재선을 보낸다.
  test('다른 양식으로 바꿔 저장하면 앞 양식의 결재선을 남기지 않는다', async () => {
    const { user, calls, location } = await openNew({
      extra: [http.get('/api/v1/approval/forms/2/default-line', () => new HttpResponse(null, { status: 500 }))],
    })
    fill()
    await user.click(button('임시 저장'))
    await waitFor(() => expect(location()).toBe('/approval/documents/50/edit'))
    expect(calls[0].body).toMatchObject({ formId: 1, line: [{ kind: 'APPROVAL', userId: 4 }] })
    await user.click(chip('휴가 신청'))
    await screen.findByText('기본 결재선을 불러오지 못했습니다')
    await waitFor(() => expect(button('임시 저장')).toBeEnabled())
    await user.click(button('임시 저장'))
    await waitFor(() => expect(calls).toHaveLength(2))
    expect(calls[1]).toMatchObject({ method: 'PUT', path: '/documents/50', body: { formId: 2, line: [] } })
  })

  test('「기본 결재선으로」 뒤 저장해도 옛 결재선이 남지 않고, 다시 열면 손대지 않은 것이라 받을 때까지 상신을 막는다', async () => {
    let fail = true
    const extra = [
      http.get('/api/v1/approval/forms/:id/default-line', () =>
        fail ? new HttpResponse(null, { status: 500 }) : HttpResponse.json(createDefaultLine()),
      ),
    ]
    const first = await openEdit(draftDoc(), { extra })
    await first.user.click(button('기본 결재선으로'))
    await screen.findByText('기본 결재선을 불러오지 못했습니다')
    await first.user.click(button('임시 저장'))
    await waitFor(() => expect(first.calls).toHaveLength(1))
    expect(first.calls[0]).toMatchObject({ method: 'PUT', body: { line: [] } })
    await screen.findByText('임시 저장했습니다')
    first.unmount()

    const { user, calls } = await openEdit(draftDoc({ line: [], version: 4 }), { extra })
    await screen.findByText('기본 결재선을 불러오지 못했습니다')
    expect(screen.queryByRole('button', { name: '기본 결재선으로' })).not.toBeInTheDocument()
    await user.click(button('상신'))
    expect(await screen.findByRole('alert')).toHaveTextContent('기본 결재선을 다시 불러오거나 결재자를 지정해 주세요')
    await expectNoRequest(calls)
    fail = false
    await user.click(button('다시 시도'))
    await lineShown('결재박결재')
    await user.click(button('상신'))
    await waitFor(() => expect(calls).toHaveLength(1))
    expect(calls[0]).toMatchObject({ path: '/documents/7/submit', body: { line: [{ kind: 'APPROVAL', userId: 4 }] } })
  })
})

describe('기안 부서', () => {
  const departments = [{ id: 10, name: '경영지원팀' }, { id: 20, name: '개발팀' }]
  const byDept = http.get('/api/v1/approval/forms/:id/default-line', ({ request }) => {
    const dept = Number(new URL(request.url).searchParams.get('deptId') ?? 10)
    const steps = [{ kind: 'APPROVAL' as const, userId: dept, userName: dept === 20 ? '개발장' : '경영장' }]
    return HttpResponse.json(createDefaultLine({ departments, departmentId: dept, steps }))
  })

  test('부서를 바꾸면 그 부서의 결재선으로 바뀌고 보낸다', async () => {
    const { user, calls } = open('/approval/new', { extra: [byDept] })
    await ready()
    await lineShown('결재경영장')
    fill()
    await user.selectOptions(screen.getByRole('combobox', { name: '기안 부서' }), '20')
    await lineShown('결재개발장')
    await user.click(button('임시 저장'))
    await waitFor(() => expect(calls).toHaveLength(1))
    expect(calls[0].body).toMatchObject({ draftDeptId: 20, line: [{ kind: 'APPROVAL', userId: 20 }] })
  })

  test('저장된 부서가 내 소속이면 그 부서로 부른다', async () => {
    const { lineCalls } = await openEdit(draftDoc({ draftDeptId: 20, line: [] }), { extra: [byDept] })
    await lineShown('결재개발장')
    expect(lineCalls).toEqual(['1', '1?deptId=20'])
    expect(screen.getByRole('combobox', { name: '기안 부서' })).toHaveValue('20')
  })

  test('저장된 부서를 떠났으면 deptId 없이 첫 소속으로 채운다', async () => {
    const { user, calls, lineCalls } = await openEdit(draftDoc({ draftDeptId: 99, line: [] }))
    await lineShown('결재박결재')
    expect(lineCalls).toEqual(['1'])
    await user.click(button('임시 저장'))
    await waitFor(() => expect(calls).toHaveLength(1))
    expect(calls[0].body).toMatchObject({ draftDeptId: 10, line: [{ kind: 'APPROVAL', userId: 4 }] })
  })
})

describe('임시 저장 고치기', () => {
  test('저장된 값을 채우고 PUT 에 version 을 싣는다', async () => {
    const doc = draftDoc({ urgent: true, attachments: [{ fileId: 31, name: '견적.pdf', mimeType: 'application/pdf', sizeBytes: 10 }] })
    const { user, calls, location } = await openEdit(doc)
    expect(titleInput()).toHaveValue('모니터 구매')
    expect(bodyInput()).toHaveValue('두 대')
    expect(screen.getByLabelText('금액')).toHaveValue('12,000')
    expect(screen.getByRole('checkbox', { name: '긴급' })).toBeChecked()
    expect(screen.getByText('견적.pdf')).toBeInTheDocument()
    expect(lineItems()).toEqual(['결재최부장'])
    expect(button('기본 결재선으로')).toBeInTheDocument()
    await waitFor(() => expect(screen.getByText('경영지원팀')).toBeInTheDocument())
    change(titleInput(), '모니터 세 대')
    await user.click(button('임시 저장'))
    await screen.findByText('임시 저장했습니다')
    expect(calls).toEqual([
      {
        method: 'PUT', path: '/documents/7',
        body: {
          formId: 1, title: '모니터 세 대', body: '두 대', fieldValues: { amount: 12000, reason: '노후' }, urgent: true,
          draftDeptId: 10, line: [{ kind: 'APPROVAL', userId: 6 }], attachmentFileIds: [31], version: 3,
        },
      },
    ])
    expect(location()).toBe('/approval/documents/7/edit')
  })

  test('상신은 한 요청이고 내용과 version 을 함께 보낸다', async () => {
    const { user, calls, location } = await openEdit()
    await user.click(button('상신'))
    await waitFor(() => expect(location()).toBe('/approval/documents/7?box=my-in-progress'))
    expect(calls).toHaveLength(1)
    expect(calls[0]).toMatchObject({ path: '/documents/7/submit', body: { title: '모니터 구매', version: 3 } })
  })

  test('문서를 다시 받아도 쓰던 내용을 덮지 않는다', async () => {
    const { queryClient, stored } = await openEdit()
    change(titleInput(), '쓰는 중')
    stored.set(7, draftDoc({ title: '다른 탭의 제목', version: 4 }))
    await act(() => queryClient.invalidateQueries({ queryKey: approvalKeys.all }))
    expect(titleInput()).toHaveValue('쓰는 중')
  })

  test('409 면 새로 불러오기로 최신 값을 받아 그 version 으로 이어 간다', async () => {
    const { user, calls, stored } = await openEdit(draftDoc(), {
      extra: [
        http.put('/api/v1/approval/documents/7', async ({ request }) => {
          const { version } = (await request.clone().json()) as { version: number }
          return version === 3 ? refuse(409, '다른 곳에서 먼저 고쳤습니다') : undefined
        }),
      ],
    })
    change(titleInput(), '내 제목')
    stored.set(7, draftDoc({ title: '최신 제목', version: 4, fieldValues: { amount: 700, reason: '최신' }, line: [] }))
    await user.click(button('임시 저장'))
    expect(await screen.findByRole('alert')).toHaveTextContent('다른 곳에서 먼저 고쳤습니다')
    expect(titleInput()).toHaveValue('내 제목')
    await user.click(button('새로 불러오기'))
    await user.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: '버리고 불러오기' }))
    await waitFor(() => expect(titleInput()).toHaveValue('최신 제목'))
    expect(screen.getByLabelText('금액')).toHaveValue('700')
    await lineShown('결재박결재')
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
    await user.click(button('임시 저장'))
    await screen.findByText('임시 저장했습니다')
    expect(calls[1].body).toMatchObject({ title: '최신 제목', version: 4 })
  })

  test('409 뒤 그사이 상신된 문서면 문서 화면으로 간다', async () => {
    const { user, stored, location } = await openEdit(draftDoc(), {
      extra: [http.put('/api/v1/approval/documents/7', () => refuse(409, '지금 상태에서는 할 수 없습니다'))],
    })
    change(titleInput(), '내 제목')
    stored.set(7, draftDoc({ status: 'IN_PROGRESS', myActions: ['WITHDRAW'] }))
    await user.click(button('임시 저장'))
    await user.click(await screen.findByRole('button', { name: '새로 불러오기' }))
    await user.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: '버리고 불러오기' }))
    await waitFor(() => expect(location()).toBe('/approval/documents/7'))
  })

  test('꺼진 양식은 「사용 중지」로 보이고 고칠 수 있지만 상신은 막는다', async () => {
    const { user, calls } = await openEdit(
      draftDoc({ formId: 9, formName: '옛 지출', fields: [field('memo', { label: '메모' })], fieldValues: { memo: '적요' } }),
    )
    expect(chip(/옛 지출/)).toBeChecked()
    expect(screen.getByText('사용 중지')).toBeInTheDocument()
    expect(screen.getByLabelText('메모')).toHaveValue('적요')
    await user.click(button('상신'))
    expect(await screen.findByText('사용이 중지된 양식입니다. 다른 양식을 골라 주세요')).toBeInTheDocument()
    await expectNoRequest(calls)
    await user.click(button('임시 저장'))
    await screen.findByText('임시 저장했습니다')
    expect(calls[0].body).toMatchObject({ formId: 9, fieldValues: { memo: '적요' } })
    await user.click(chip('휴가 신청'))
    expect(bodyInput()).toHaveValue('두 대')
  })

  test('새 기안을 저장한 뒤 그 양식이 꺼져도 다른 양식을 골랐다가 저장한 양식으로 돌아온다', async () => {
    const forms = [work, leave]
    const { user, queryClient } = await openNew({ extra: [http.get('/api/v1/approval/forms', () => HttpResponse.json(forms))] })
    fill()
    await user.click(button('임시 저장'))
    await screen.findByText('임시 저장했습니다')
    forms.shift()
    await act(() => queryClient.invalidateQueries({ queryKey: approvalKeys.forms() }))
    expect(await screen.findByText('사용 중지')).toBeInTheDocument()
    await user.click(chip('휴가 신청'))
    expect(screen.queryByLabelText(/^사유/)).not.toBeInTheDocument()
    await user.click(chip(/업무 기안/))
    expect(screen.getByLabelText(/^사유/)).toHaveValue('교체')
  })

  test('사람 칸에 고른 사람이 정지됐으면 이름을 보이고, 거절되면 그 칸에 오류를 붙인다', async () => {
    const fields = [field('owner', { label: '담당', type: 'USER' }), field('helper', { label: '보조', type: 'USER' })]
    const { user } = await openEdit(draftDoc({ fields, fieldValues: { owner: 99, helper: 12 } }), {
      forms: [createApprovalForm({ id: 1, name: '업무 기안', fields }), leave],
      extra: [
        http.get('/api/v1/members/99', () => HttpResponse.json({ ...people[0], userId: 99, name: '정지된', active: false })),
        http.put('/api/v1/approval/documents/7', () => refuse(400, '선택할 수 없는 사용자입니다: 99')),
      ],
    })
    expect(await screen.findByRole('button', { name: '담당: 정지된' })).toBeInTheDocument()
    await user.click(button('임시 저장'))
    expect(await screen.findByText('선택할 수 없는 사용자입니다: 정지된')).toBeInTheDocument()
    expect(button('담당: 정지된')).toHaveAccessibleDescription('선택할 수 없는 사용자입니다. 다른 사람을 골라 주세요')
    expect(button('보조: 김재무')).not.toHaveAttribute('aria-invalid')
    await user.click(button('담당 지우기'))
    expect(screen.queryByText('선택할 수 없는 사용자입니다. 다른 사람을 골라 주세요')).not.toBeInTheDocument()
    // 칸을 비워도 배너는 번호로 돌아가지 않는다.
    expect(screen.getByText('선택할 수 없는 사용자입니다: 정지된')).toBeInTheDocument()
  })

  test('옛 서버 응답에 첨부가 없어도 고치기·문서 화면이 열리고, 저장이 있던 첨부를 지우지 않는다', async () => {
    const { user, calls, location } = await openEdit(draftDoc({ attachments: undefined }))
    expect(screen.getByText(/^첨부를 불러오지 못했습니다/)).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: '파일 고르기' })).not.toBeInTheDocument()
    await user.click(button('상신'))
    await waitFor(() => expect(calls).toHaveLength(1))
    expect(calls[0].body).not.toHaveProperty('attachmentFileIds')
    await waitFor(() => expect(location()).toBe('/approval/documents/7?box=my-in-progress'))
    expect(await screen.findByRole('heading', { name: '모니터 구매' })).toBeInTheDocument()
  })

  test('고칠 수 없는 문서는 문서 화면으로 보낸다', async () => {
    const { location } = open('/approval/documents/7/edit', { docs: [draftDoc({ status: 'IN_PROGRESS', myActions: [] })] })
    await waitFor(() => expect(location()).toBe('/approval/documents/7'), { timeout: PAGE_LOAD_TIMEOUT })
  })

  test('없는 문서면 안내한다', async () => {
    open('/approval/documents/8/edit')
    expect(await screen.findByText('결재 문서를 찾을 수 없습니다', {}, { timeout: PAGE_LOAD_TIMEOUT })).toBeInTheDocument()
  })

  test('문서 화면의 「수정」이 고치기 주소로 간다', async () => {
    const { user, location } = open('/approval/documents/7?box=my-drafts', { docs: [draftDoc()] })
    await user.click(await screen.findByRole('button', { name: '수정' }, { timeout: PAGE_LOAD_TIMEOUT }))
    await ready()
    expect(location()).toBe('/approval/documents/7/edit')
    expect(titleInput()).toHaveValue('모니터 구매')
    // 고치는 문서는 늘 임시 저장이라 사이드바는 그 함을 켠다.
    expect(screen.getByRole('link', { name: /^임시 저장/ })).toHaveAttribute('aria-current', 'page')
  })
})

describe('첨부', () => {
  const upload = (gate?: Promise<void>) => {
    let next = 100
    return http.post('/api/v1/approval/attachments', async () => {
      await gate
      next += 1
      return HttpResponse.json({ fileId: next, name: '새' + next + '.pdf', mimeType: 'application/pdf', sizeBytes: 3 }, { status: 201 })
    })
  }
  const pdf = (n: number) => new File(['abc'], n + '.pdf', { type: 'application/pdf' })

  test('드라이브에서 고르면 사본을 만들어 그 fileId 를 저장한다', async () => {
    const copies: unknown[] = []
    const { user, calls } = await openNew({
      extra: [
        http.get('/api/v1/drive/spaces', () => HttpResponse.json([{ id: 5, type: 'PERSONAL', name: '내 드라이브' }])),
        http.get('/api/v1/drive/spaces/5/items', () =>
          HttpResponse.json({ folders: [], files: [{ id: 77, fileId: 9, name: '계약서.pdf', category: 'DOCUMENT', mimeType: 'application/pdf' }] }),
        ),
        http.post('/api/v1/staged-files/copy', async ({ request }) => {
          copies.push(await request.json())
          return HttpResponse.json({ fileId: 88, name: '계약서.pdf', mimeType: 'application/pdf', sizeBytes: 5 }, { status: 201 })
        }),
      ],
    })
    await waitFor(() => expect(button('드라이브에서 고르기')).toBeEnabled())
    await user.click(button('드라이브에서 고르기'))
    await user.click(await screen.findByTestId('file-picker-file-77'))
    expect(await screen.findByRole('list', { name: '첨부 파일' })).toHaveTextContent('계약서.pdf')
    expect(copies).toEqual([{ source: 'drive', driveFileId: 77 }])
    await user.click(button('임시 저장'))
    await waitFor(() => expect(calls).toHaveLength(1))
    expect(calls[0].body).toMatchObject({ attachmentFileIds: [88] })
  })

  test('올리는 중에는 두 단추가 꺼진다', async () => {
    let finish!: () => void
    const { user } = await openNew({ extra: [upload(new Promise((resolve) => (finish = resolve)))] })
    await user.upload(screen.getByTestId('approval-attachment-input'), pdf(1))
    expect(button('임시 저장')).toBeDisabled()
    expect(button('상신')).toBeDisabled()
    finish()
    await screen.findByText('새101.pdf')
    expect(button('상신')).toBeEnabled()
  })

  test('20개를 넘기면 올리지 않고 알린다', async () => {
    const { user } = await openNew({ extra: [upload()] })
    await user.upload(screen.getByTestId('approval-attachment-input'), Array.from({ length: 21 }, (_, i) => pdf(i)))
    expect(await screen.findByText('첨부는 20개까지 할 수 있습니다')).toBeInTheDocument()
    expect(screen.queryByRole('list', { name: '첨부 파일' })).not.toBeInTheDocument()
  })
})

describe('보내는 중에 나가기', () => {
  /** 상신 응답을 붙들어 둔다 — release 를 부른 때에 거절하거나(refusal) 그대로 처리한다. */
  function holdSubmit() {
    let release!: (refusal?: string) => void
    const gate = new Promise<string | undefined>((resolve) => (release = resolve))
    const handler = http.post('/api/v1/approval/documents/:id/submit', async () => {
      const refusal = await gate
      return refusal ? refuse(400, refusal) : undefined
    })
    return { handler, release }
  }
  const REFUSAL = '결재선에 넣을 수 없는 사용자입니다: 4'

  test.each([
    ['새 기안(만들기가 끝난 뒤)', async (extra: RequestHandler[]) => {
      const view = await openNew({ extra })
      fill()
      return view
    }, 2],
    ['바꾼 것 없는 임시 저장', (extra: RequestHandler[]) => openEdit(draftDoc(), { extra }), 1],
  ])('%s의 상신 중에 사이드바로 나가면 묻고, 나간 뒤 거절되면 토스트로 알린다', async (_, start, sentCount) => {
    const held = holdSubmit()
    const { user, calls, location } = await start([held.handler])
    await user.click(button('상신'))
    await waitFor(() => expect(calls).toHaveLength(sentCount))
    // 보내는 동안 입력은 막혀 있다.
    expect(titleInput().closest('[inert]')).not.toBeNull()

    await user.click(screen.getByRole('link', { name: /^결재 완료/ }))
    await user.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: '나가기' }))
    await waitFor(() => expect(location()).toBe('/approval/done'))

    held.release(REFUSAL)
    expect(await screen.findByText('상신하지 못했습니다')).toBeInTheDocument()
    expect(screen.getByText(REFUSAL)).toBeInTheDocument()
    expect(location()).toBe('/approval/done')
  })

  test('보내는 중의 확인 창은 버린다고 하지 않고, 나간 뒤 상신되면 토스트로 알린다', async () => {
    const held = holdSubmit()
    const { user, calls, location } = await openEdit(draftDoc(), { extra: [held.handler] })
    await user.click(button('상신'))
    await waitFor(() => expect(calls).toHaveLength(1))
    await user.click(screen.getByRole('link', { name: /^결재 완료/ }))
    const dialog = await screen.findByRole('alertdialog', { name: '상신하는 중입니다. 나갈까요?' })
    expect(dialog).toHaveTextContent('나가도 취소되지 않습니다')
    await user.click(within(dialog).getByRole('button', { name: '나가기' }))
    await waitFor(() => expect(location()).toBe('/approval/done'))
    held.release()
    expect(await screen.findByText('상신했습니다')).toBeInTheDocument()
    expect(location()).toBe('/approval/done')
  })

  test('거절은 결재 목록을 다시 받는 동안에도 바로 배너로 알린다', async () => {
    const held = holdSubmit()
    let slow = false
    let finish!: () => void
    const refetch = new Promise<void>((resolve) => (finish = resolve))
    // 상신 뒤의 목록 다시 받기를 붙들어 둔다.
    const boxes = http.get('/api/v1/approval/documents', async () => void (slow && (await refetch)))
    const { user, calls } = await openEdit(draftDoc(), { extra: [held.handler, boxes] })
    await user.click(button('상신'))
    await waitFor(() => expect(calls).toHaveLength(1))
    slow = true
    held.release(REFUSAL)
    expect(await screen.findByRole('alert')).toHaveTextContent(REFUSAL)
    finish()
  })

  test('확인 창이 뜬 사이 임시 저장이 끝나면 자리에 남고 창을 닫는다', async () => {
    let release!: () => void
    const gate = new Promise<void>((resolve) => (release = resolve))
    const slowPut = http.put('/api/v1/approval/documents/:id', async () => void (await gate))
    const { user, calls, location } = await openEdit(draftDoc(), { extra: [slowPut] })
    change(titleInput(), '고친 제목')
    await user.click(button('임시 저장'))
    await waitFor(() => expect(calls).toHaveLength(1))
    await user.click(screen.getByRole('link', { name: /^결재 완료/ }))
    await screen.findByRole('alertdialog', { name: '임시 저장하는 중입니다. 나갈까요?' })
    release()
    await screen.findByText('임시 저장했습니다')
    await waitFor(() => expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument())
    expect(location()).toBe('/approval/documents/7/edit')
  })

  test('화면에 남아 있으면 거절은 배너로만 알린다', async () => {
    const held = holdSubmit()
    const { user, calls } = await openEdit(draftDoc(), { extra: [held.handler] })
    await user.click(button('상신'))
    await waitFor(() => expect(calls).toHaveLength(1))
    held.release(REFUSAL)
    expect(await screen.findByRole('alert')).toHaveTextContent(REFUSAL)
    expect(screen.getAllByText(REFUSAL)).toHaveLength(1)
    expect(screen.queryByText('상신하지 못했습니다')).not.toBeInTheDocument()
    expect(titleInput().closest('[inert]')).toBeNull()
  })

  test('확인 창이 뜬 사이 상신이 끝나면 창을 닫고 문서로 간다', async () => {
    const held = holdSubmit()
    const { user, calls, location } = await openEdit(draftDoc(), { extra: [held.handler] })
    await user.click(button('상신'))
    await waitFor(() => expect(calls).toHaveLength(1))
    await user.click(screen.getByRole('link', { name: /^결재 완료/ }))
    await screen.findByRole('alertdialog')
    held.release()
    await waitFor(() => expect(location()).toBe('/approval/documents/7?box=my-in-progress'))
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument()
  })
})

test('저장한 뒤에는 나갈 때 묻지 않는다', async () => {
  const { user, location } = await openEdit()
  change(titleInput(), '고친 제목')
  await user.click(button('임시 저장'))
  await screen.findByText('임시 저장했습니다')
  await waitFor(() => expect(button('임시 저장')).toBeEnabled())
  await act(settleHistory)
  await user.click(screen.getByRole('link', { name: /^결재 완료/ }))
  await waitFor(() => expect(location()).toBe('/approval/done'))
  expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument()
})
