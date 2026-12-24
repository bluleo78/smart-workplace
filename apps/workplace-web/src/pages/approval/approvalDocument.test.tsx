// @vitest-environment jsdom
// 결재 문서 화면(WP-3194) — 결재란 칸·칸 값·이력·처리 단추와 요청 본문·이동·실패.
import { act, screen, waitFor, within } from '@testing-library/react'
import { http, HttpResponse } from 'msw'
import { Route, Routes } from 'react-router-dom'
import { describe, expect, test, vi } from 'vitest'

import { formatMonthDayClock } from '@/lib/formatters'
import { ApprovalDocumentPage } from '@/pages/approval/ApprovalDocumentPage'
import { withAppProviders } from '@/test/kits/appProviders'
import { renderScreen } from '@/test/renderScreen'
import type { ApprovalDocument } from '@/types/approval'

import { createApprovalDocument } from '../../test/kits/approval/factories'

const ui = withAppProviders(
  <Routes>
    <Route path="/approval/documents/:id" element={<ApprovalDocumentPage />} />
    <Route path="*" element={<p>다른 화면</p>} />
  </Routes>,
)

const members = http.get('/api/v1/members', () =>
  HttpResponse.json({ content: [{ userId: 9, username: 'u9', name: '구성원아홉', email: null, title: null, kind: 'HUMAN', active: true, membershipRole: null, membershipStatus: null }], page: 0, size: 100, totalElements: 1, totalPages: 1 }),
)
const getDoc = (doc: ApprovalDocument, hits?: { n: number }) =>
  http.get('/api/v1/approval/documents/:id', () => {
    if (hits) hits.n += 1
    return HttpResponse.json(doc)
  })

/** 내(id 1)가 결재 차례인 문서. */
const myTurn = (over: Partial<ApprovalDocument> = {}) =>
  createApprovalDocument({
    id: 3,
    version: 3,
    drafterId: 2,
    drafterName: '박개발',
    line: [
      { seq: 0, kind: 'APPROVAL', userId: 4, userName: '이결재', state: 'APPROVED', held: false, comment: null, actedAt: '2026-12-22T05:00:00Z' },
      { seq: 1, kind: 'APPROVAL', userId: 1, userName: 'Tester', state: 'CURRENT', held: false, comment: null, actedAt: null },
      { seq: 2, kind: 'REFERENCE', userId: 7, userName: '정참조', state: 'REFERENCE', held: false, comment: null, actedAt: null },
      { seq: 3, kind: 'AGREEMENT', userId: 6, userName: '최합의', state: 'WAITING', held: false, comment: null, actedAt: null },
    ],
    myActions: ['APPROVE', 'REJECT', 'HOLD'],
    ...over,
  })

const bodies = () => {
  const list: { url: string; method: string; body: unknown }[] = []
  const rec = (method: string) => async ({ request }: { request: Request }) => {
    const text = await request.text()
    list.push({ url: new URL(request.url).pathname + new URL(request.url).search, method, body: text ? JSON.parse(text) : null })
  }
  return { list, rec }
}

describe('결재 문서 화면', () => {
  test('부서 문서함에서 연 문서는 경로가 부서 문서함으로 돌아간다', async () => {
    renderScreen(ui, { path: '/approval/documents/3?box=department', handlers: [getDoc(myTurn()), members] })
    await screen.findByRole('heading', { level: 1, name: /./ })
    const nav = screen.getByRole('navigation', { name: '경로' })
    expect(within(nav).getByRole('link', { name: '부서 문서함' })).toHaveAttribute('href', '/approval/department')
  })

  test('제목 없이 임시 저장한 문서는 제목 자리에 「제목 없음」', async () => {
    renderScreen(ui, { path: '/approval/documents/3', handlers: [getDoc(myTurn({ status: 'DRAFT', title: '' })), members] })
    expect(await screen.findByRole('heading', { level: 1, name: '제목 없음' })).toBeInTheDocument()
  })

  test('머리·결재란 칸 글·참조 줄·칸 값·이력 순서', async () => {
    const doc = myTurn({
      fields: [
        { key: 'amount', label: '금액', type: 'MONEY', required: false, options: [], help: '' },
        { key: 'period', label: '기간', type: 'DATE_RANGE', required: false, options: [], help: '' },
        { key: 'who', label: '담당', type: 'USER', required: false, options: [], help: '' },
        { key: 'gone', label: '없는 사람', type: 'USER', required: false, options: [], help: '' },
      ],
      fieldValues: { amount: 12000, period: { start: '2026-12-01', end: '2026-12-03' }, who: 9, gone: 77 },
      history: [
        { action: 'SUBMIT', actorId: 2, actorName: '박개발', stepSeq: null, comment: null, at: '2026-12-22T03:00:00Z' },
        { action: 'APPROVE', actorId: null, actorName: null, stepSeq: 0, comment: '좋습니다', at: '2026-12-22T05:00:00Z' },
      ],
    })
    renderScreen(ui, { path: '/approval/documents/3?box=pending', handlers: [getDoc(doc), members] })
    expect(await screen.findByRole('heading', { level: 1, name: '장비 구매 기안' })).toBeInTheDocument()
    expect(screen.getByText(/업무 기안 · 2026-0001 · 기안 /)).toBeInTheDocument()
    const nav = screen.getByRole('navigation', { name: '경로' })
    expect(within(nav).getByRole('link', { name: '결재 대기' })).toHaveAttribute('href', '/approval/pending')
    const line = screen.getByRole('table', { name: '결재란' })
    expect(within(line).getAllByRole('columnheader').map((h) => h.textContent)).toEqual(['기안', '결재', '결재', '합의'])
    const cells = within(line).getAllByRole('cell')
    // 가운데 줄: 기안 시각, 승인(✓+시각), 결재할 차례(강조), 대기.
    expect(cells[0]).toHaveTextContent(formatMonthDayClock('2026-12-22T03:00:00Z'))
    expect(cells[1]).toHaveTextContent('✓ 승인')
    expect(cells[1]).toHaveTextContent(formatMonthDayClock('2026-12-22T05:00:00Z'))
    expect(cells[2]).toHaveTextContent('결재할 차례')
    expect(cells[2]).toHaveAttribute('aria-current', 'step')
    expect(cells[3]).toHaveTextContent('대기')
    expect(cells[3]).not.toHaveAttribute('aria-current')
    // 아래 줄: 이름, 내 칸은 「나」.
    expect(cells.slice(4).map((c) => c.textContent)).toEqual(['박개발', '이결재', '나', '최합의'])
    expect(screen.getByText('참조 정참조')).toBeInTheDocument()
    const fields = screen.getByRole('table', { name: '입력 칸' })
    const row = (label: string) => within(fields).getByRole('rowheader', { name: label }).closest('tr') as HTMLElement
    expect(row('금액')).toHaveTextContent('12,000원')
    expect(row('기간')).toHaveTextContent('2026-12-01 ~ 2026-12-03')
    await within(fields).findByText('구성원아홉')
    expect(row('없는 사람')).toHaveTextContent('#77')
    expect(screen.getByText('노트북 구매를 요청합니다.')).toHaveClass('whitespace-pre-wrap')
    const items = within(screen.getByRole('heading', { name: '의견·이력' }).closest('section') as HTMLElement).getAllByRole('listitem')
    expect(items[0]).toHaveTextContent('(알 수 없음) 승인 — 좋습니다')
    expect(items[1]).toHaveTextContent('박개발 기안')
  })

  test('임시 저장 문서는 번호·기안 시각 조각이 빠지고 「임시 저장」 경로', async () => {
    const doc = createApprovalDocument({ id: 3, docNumber: null, submittedAt: null, status: 'DRAFT', line: [], history: [] })
    renderScreen(ui, { path: '/approval/documents/3', handlers: [getDoc(doc), members] })
    await screen.findByRole('heading', { level: 1, name: '장비 구매 기안' })
    expect(screen.getByText('업무 기안')).toBeInTheDocument()
    expect(screen.getByRole('navigation', { name: '경로' })).toHaveTextContent('임시 저장')
    expect(within(screen.getByRole('table', { name: '결재란' })).getAllByRole('cell')[0]).toHaveTextContent('—')
  })

  test('보류·결재자 처리 불가 알림', async () => {
    const held = myTurn({
      myActions: [],
      line: [{ seq: 0, kind: 'APPROVAL', userId: 4, userName: '이결재', state: 'CURRENT', held: true, comment: '확인 중', actedAt: null }],
    })
    const { unmount } = renderScreen(ui, { path: '/approval/documents/3', handlers: [getDoc(held), members] })
    expect(await screen.findByText('이결재 님이 보류했습니다 — 확인 중')).toBeInTheDocument()
    unmount()
    const unavailable = myTurn({ myActions: ['WITHDRAW'], drafterId: 1, currentApproverUnavailable: true })
    renderScreen(ui, { path: '/approval/documents/3', handlers: [getDoc(unavailable), members] })
    expect(await screen.findByText(/결재자를 처리할 수 없습니다 — 회수한 뒤 다시 기안해 주세요/)).toBeInTheDocument()
  })

  test('결재자 처리 불가인데 회수할 수 없으면 관리자 문의 안내', async () => {
    const stuck = myTurn({ myActions: [], drafterId: 1, currentApproverUnavailable: true })
    renderScreen(ui, { path: '/approval/documents/3', handlers: [getDoc(stuck), members] })
    expect(await screen.findByText(/결재자를 처리할 수 없습니다 — 관리자에게 문의해 주세요/)).toBeInTheDocument()
    expect(screen.queryByText(/회수한 뒤/)).not.toBeInTheDocument()
  })

  test('결재란 머리글은 결재·합의만 보이고 seq(0부터) 숫자는 보이지 않는다', async () => {
    const doc = myTurn({
      line: [
        { seq: 0, kind: 'APPROVAL', userId: 4, userName: '이결재', state: 'CURRENT', held: false, comment: null, actedAt: null },
        { seq: 1, kind: 'REFERENCE', userId: 7, userName: '정참조', state: 'REFERENCE', held: false, comment: null, actedAt: null },
        { seq: 2, kind: 'APPROVAL', userId: 6, userName: '최결재', state: 'WAITING', held: false, comment: null, actedAt: null },
      ],
    })
    renderScreen(ui, { path: '/approval/documents/3', handlers: [getDoc(doc), members] })
    const line = await screen.findByRole('table', { name: '결재란' })
    expect(within(line).getAllByRole('columnheader').map((h) => h.textContent)).toEqual(['기안', '결재', '결재'])
  })

  test('myActions 가 비면 단추·의견 칸이 없다', async () => {
    renderScreen(ui, { path: '/approval/documents/3', handlers: [getDoc(myTurn({ myActions: [] })), members] })
    await screen.findByRole('heading', { level: 1 })
    expect(screen.queryByRole('button', { name: '승인' })).not.toBeInTheDocument()
    expect(screen.queryByLabelText('결재 의견')).not.toBeInTheDocument()
  })

  test('결재자: 단추 셋, 승인은 본문 {version} + 토스트, 의견은 comment 로', async () => {
    const { list, rec } = bodies()
    const { user } = renderScreen(ui, {
      path: '/approval/documents/3',
      handlers: [getDoc(myTurn()), members, http.post('/api/v1/approval/documents/3/approve', async (c) => { await rec('POST')(c); return HttpResponse.json(myTurn()) })],
    })
    await screen.findByRole('heading', { level: 1 })
    expect(screen.getAllByRole('button').map((b) => b.textContent).filter((t) => ['반려', '보류', '승인'].includes(t ?? ''))).toEqual(['반려', '보류', '승인'])
    expect(screen.getByPlaceholderText('결재 의견(선택)')).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: '승인' }))
    expect(await screen.findByText('승인했습니다')).toBeInTheDocument()
    await user.type(screen.getByLabelText('결재 의견'), '확인했습니다')
    await user.click(screen.getByRole('button', { name: '승인' }))
    await screen.findAllByText('승인했습니다')
    expect(list.map((r) => r.body)).toEqual([{ version: 3 }, { version: 3, comment: '확인했습니다' }])
    expect(screen.getByLabelText('결재 의견')).toHaveValue('')
  })

  test('반려는 빈 의견이면 요청 없이 안내하고, 의견을 넣으면 comment 를 보낸다', async () => {
    const { list, rec } = bodies()
    const { user } = renderScreen(ui, {
      path: '/approval/documents/3',
      handlers: [getDoc(myTurn()), members, http.post('/api/v1/approval/documents/3/reject', async (c) => { await rec('POST')(c); return HttpResponse.json(myTurn()) })],
    })
    await screen.findByRole('heading', { level: 1 })
    await user.click(screen.getByRole('button', { name: '반려' }))
    expect(await screen.findByRole('alert')).toHaveTextContent('의견을 입력해 주세요')
    expect(screen.getByLabelText('결재 의견')).toHaveFocus()
    expect(list).toHaveLength(0)
    await user.type(screen.getByLabelText('결재 의견'), '사유')
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: '반려' }))
    await screen.findByText('반려했습니다')
    expect(list[0].body).toEqual({ version: 3, comment: '사유' })
  })

  test('합의자는 동의·반대·보류', async () => {
    renderScreen(ui, { path: '/approval/documents/3', handlers: [getDoc(myTurn({ myActions: ['AGREE', 'DISAGREE', 'HOLD'] })), members] })
    await screen.findByRole('heading', { level: 1 })
    for (const n of ['동의', '반대', '보류']) expect(screen.getByRole('button', { name: n })).toBeInTheDocument()
  })

  test('기안자이면서 차례면 승인·반려·보류·회수 넷 다 보인다, 회수는 확인 뒤 요청', async () => {
    const { list, rec } = bodies()
    const { user } = renderScreen(ui, {
      path: '/approval/documents/3',
      handlers: [
        getDoc(myTurn({ myActions: ['APPROVE', 'REJECT', 'HOLD', 'WITHDRAW'] })),
        members,
        http.post('/api/v1/approval/documents/3/withdraw', async (c) => { await rec('POST')(c); return HttpResponse.json(myTurn()) }),
      ],
    })
    await screen.findByRole('heading', { level: 1 })
    for (const n of ['승인', '반려', '보류', '회수']) expect(screen.getByRole('button', { name: n })).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: '회수' }))
    const dialog = await screen.findByRole('alertdialog')
    expect(within(dialog).getByText('문서를 회수할까요?')).toBeInTheDocument()
    expect(within(dialog).getByText('결재가 멈추고 「내 기안」의 「회수」로 옮겨집니다. 다시 기안할 수 있습니다.')).toBeInTheDocument()
    expect(list).toHaveLength(0)
    await user.click(within(dialog).getByRole('button', { name: '회수' }))
    await screen.findByText('회수했습니다')
    expect(list[0].body).toEqual({ version: 3 })
  })

  // 리뷰 후속(WP-3194) — 확인 창의 열림을 따로 둔 뒤에도 취소는 요청 없이 닫고, 다시 누르면 같은 글로 다시 연다.
  test('회수 확인 창은 취소하면 요청 없이 닫히고 다시 누르면 다시 열린다', async () => {
    const { list, rec } = bodies()
    const { user } = renderScreen(ui, {
      path: '/approval/documents/3',
      handlers: [
        getDoc(myTurn({ myActions: ['APPROVE', 'WITHDRAW'] })),
        members,
        http.post('/api/v1/approval/documents/3/withdraw', async (c) => { await rec('POST')(c); return HttpResponse.json(myTurn()) }),
      ],
    })
    await screen.findByRole('heading', { level: 1 })
    await user.click(screen.getByRole('button', { name: '회수' }))
    await user.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: '취소' }))
    await waitFor(() => expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument())
    expect(list).toHaveLength(0)
    await user.click(screen.getByRole('button', { name: '회수' }))
    expect(within(await screen.findByRole('alertdialog')).getByText('문서를 회수할까요?')).toBeInTheDocument()
  })

  test('재기안은 새 문서의 임시 저장함 주소로 간다', async () => {
    const { user, location } = renderScreen(ui, {
      path: '/approval/documents/3?box=my-rejected',
      handlers: [
        getDoc(myTurn({ status: 'REJECTED', myActions: ['REDRAFT'] })),
        members,
        http.post('/api/v1/approval/documents/3/redraft', () => HttpResponse.json(myTurn({ id: 12 }), { status: 201 })),
      ],
    })
    await screen.findByRole('heading', { level: 1 })
    expect(screen.queryByLabelText('결재 의견')).not.toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: '재기안' }))
    await vi.waitFor(() => expect(location()).toBe('/approval/documents/12?box=my-drafts'))
  })

  test('임시 저장: 삭제·수정·상신, 상신 본문, 삭제는 확인 뒤 ?version= 로 함으로 간다', async () => {
    const { list, rec } = bodies()
    const draft = myTurn({ status: 'DRAFT', myActions: ['EDIT', 'DELETE', 'SUBMIT'], version: 5 })
    const { user, location } = renderScreen(ui, {
      path: '/approval/documents/3?box=my-drafts',
      handlers: [
        getDoc(draft),
        members,
        http.post('/api/v1/approval/documents/3/submit', async (c) => { await rec('POST')(c); return HttpResponse.json(draft) }),
        http.delete('/api/v1/approval/documents/3', async (c) => { await rec('DELETE')(c); return new HttpResponse(null, { status: 204 }) }),
      ],
    })
    await screen.findByRole('heading', { level: 1 })
    expect(screen.getByRole('button', { name: '수정' })).toBeInTheDocument()
    expect(screen.queryByLabelText('결재 의견')).not.toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: '상신' }))
    await screen.findByText('상신했습니다')
    // 상신한 문서는 이제 진행 중 — 임시 저장 함 맥락에 남지 않고 진행 중 함으로 바꾼다(replace).
    await vi.waitFor(() => expect(location()).toBe('/approval/documents/3?box=my-in-progress'))
    expect(list[0]).toMatchObject({ method: 'POST', body: { version: 5 } })
    await user.click(screen.getByRole('button', { name: '삭제' }))
    const dialog = await screen.findByRole('alertdialog')
    expect(within(dialog).getByText('임시 저장 문서를 삭제할까요?')).toBeInTheDocument()
    await user.click(within(dialog).getByRole('button', { name: '삭제' }))
    await screen.findByText('다른 화면')
    expect(list[1]).toMatchObject({ method: 'DELETE', url: '/api/v1/approval/documents/3?version=5' })
    expect(location()).toBe('/approval/my-drafts')
  })

  // 409(먼저 처리됨)뿐 아니라 상태가 바뀌어 거절된 400 도 — 낡은 단추가 남지 않게 문서를 다시 읽는다.
  test.each([409, 400])('%i 는 서버 문구 토스트 후 문서를 다시 읽는다', async (status) => {
    const hits = { n: 0 }
    const { user } = renderScreen(ui, {
      path: '/approval/documents/3',
      handlers: [
        getDoc(myTurn(), hits),
        members,
        http.post('/api/v1/approval/documents/3/approve', () => HttpResponse.json({ message: '이미 처리된 문서입니다' }, { status })),
      ],
    })
    await screen.findByRole('heading', { level: 1 })
    expect(hits.n).toBe(1)
    await user.click(screen.getByRole('button', { name: '승인' }))
    expect(await screen.findByText('이미 처리된 문서입니다')).toBeInTheDocument()
    await vi.waitFor(() => expect(hits.n).toBe(2))
  })

  test('삭제한 문서는 다시 읽지 않는다(404 요청 없음)', async () => {
    const hits = { n: 0 }
    const draft = myTurn({ status: 'DRAFT', myActions: ['DELETE', 'SUBMIT'], version: 5 })
    const { user } = renderScreen(ui, {
      path: '/approval/documents/3?box=my-drafts',
      handlers: [getDoc(draft, hits), members, http.delete('/api/v1/approval/documents/3', () => new HttpResponse(null, { status: 204 }))],
    })
    await screen.findByRole('heading', { level: 1 })
    await user.click(screen.getByRole('button', { name: '삭제' }))
    await user.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: '삭제' }))
    await screen.findByText('다른 화면')
    // 이동 뒤 남은 무효화·다시 그리기가 끝날 틈을 준다 — 그동안 상세 GET 이 더 나가면 안 된다.
    await new Promise((r) => setTimeout(r, 50))
    expect(hits.n).toBe(1)
  })

  test('승인을 같은 틱에 두 번 눌러도 요청은 한 번', async () => {
    const { list, rec } = bodies()
    renderScreen(ui, {
      path: '/approval/documents/3',
      handlers: [getDoc(myTurn()), members, http.post('/api/v1/approval/documents/3/approve', async (c) => { await rec('POST')(c); return HttpResponse.json(myTurn()) })],
    })
    const approve = await screen.findByRole('button', { name: '승인' })
    act(() => {
      approve.dispatchEvent(new MouseEvent('click', { bubbles: true }))
      approve.dispatchEvent(new MouseEvent('click', { bubbles: true }))
    })
    await screen.findByText('승인했습니다')
    expect(list).toHaveLength(1)
  })

  // 서버는 볼 수 없는 문서도 404 로 답하므로 404 글은 「지워짐」과 「볼 권한 없음」을 함께 말하고, 403 은 결재를 쓸 수 없는 역할일 때만 온다(WP-3195).
  test.each([
    [403, '결재를 쓸 권한이 없습니다', '결재를 쓰려면 관리자에게 문의해 주세요.', '홈으로', '/'],
    [404, '결재 문서를 찾을 수 없습니다', '삭제되었거나 볼 권한이 없는 문서입니다.', '결재함으로', '/approval/pending'],
  ])('조회가 %i 이면 「%s」', async (status, title, description, action, to) => {
    const { user, location } = renderScreen(ui, {
      path: '/approval/documents/3',
      handlers: [http.get('/api/v1/approval/documents/3', () => new HttpResponse(null, { status })), members],
    })
    const alert = await screen.findByRole('alert')
    expect(alert).toHaveTextContent(title)
    expect(alert).toHaveTextContent(description)
    await user.click(screen.getByRole('button', { name: action }))
    expect(location()).toBe(to)
  })

  test('보던 문서를 다시 조회했을 때 404 면 남은 내용 대신 「찾을 수 없습니다」', async () => {
    let gone = false
    const { queryClient } = renderScreen(ui, {
      path: '/approval/documents/3',
      handlers: [http.get('/api/v1/approval/documents/3', () => (gone ? new HttpResponse(null, { status: 404 }) : HttpResponse.json(myTurn()))), members],
    })
    await screen.findByRole('button', { name: '승인' })
    gone = true
    await act(() => queryClient.invalidateQueries())
    expect(await screen.findByText('결재 문서를 찾을 수 없습니다')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: '승인' })).not.toBeInTheDocument()
  })

  test('숫자가 아닌 주소는 요청 없이 「결재 문서를 찾을 수 없습니다」', async () => {
    renderScreen(ui, { path: '/approval/documents/abc' })
    expect(await screen.findByText('결재 문서를 찾을 수 없습니다')).toBeInTheDocument()
    expect(screen.getByText('주소가 잘못되었습니다. 주소를 다시 확인해 주세요.')).toBeInTheDocument()
  })
})
