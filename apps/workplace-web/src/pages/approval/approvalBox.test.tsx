// @vitest-environment jsdom
// 결재 함 목록(WP-3194) — 요청 params·열 내용·긴급·임시 저장·행 이동·쪽·빈 함·실패·모르는 함, 「내 기안」 상태 필터(WP-3399).
import { screen, within } from '@testing-library/react'
import { http, HttpResponse } from 'msw'
import { Route, Routes } from 'react-router-dom'
import { describe, expect, test } from 'vitest'

import { formatDateMonthDayPadded } from '@/lib/formatters'
import { ApprovalBoxPage } from '@/pages/approval/ApprovalBoxPage'
import { withAppProviders } from '@/test/kits/appProviders'
import { renderScreen } from '@/test/renderScreen'

import { createApprovalPage, createApprovalSummary } from '../../test/kits/approval/factories'

const ui = withAppProviders(
  <Routes>
    <Route path="/approval/:box" element={<ApprovalBoxPage />} />
    <Route path="*" element={<p>문서 화면</p>} />
  </Routes>,
)

describe('결재 함 목록', () => {
  test('요청 params 와 행의 셀 내용', async () => {
    const requests: string[] = []
    renderScreen(ui, {
      path: '/approval/pending',
      handlers: [
        http.get('/api/v1/approval/documents', ({ request }) => {
          requests.push(new URL(request.url).searchParams.toString())
          return HttpResponse.json(
            createApprovalPage([
              createApprovalSummary({ id: 7, docNumber: 'IAC-2026-1204', formName: '지출 결의', title: '장비 구매', drafterName: '김기안', doneSteps: 2, totalSteps: 3 }),
              createApprovalSummary({ id: 8, title: '급한 건', urgent: true }),
              createApprovalSummary({ id: 9, docNumber: null, status: 'DRAFT', title: '쓰던 글', submittedAt: null, updatedAt: '2026-12-20T03:00:00Z' }),
            ]),
          )
        }),
      ],
    })
    const table = await screen.findByRole('table', { name: '결재 문서 목록' })
    expect(requests).toEqual(['box=PENDING&page=0&size=20'])
    expect(within(table).getAllByRole('columnheader').map((h) => h.textContent)).toEqual(['문서 번호', '양식', '제목', '기안자', '기안일', '진행'])
    const rows = within(table).getAllByRole('row')
    const c1 = within(rows[1]).getAllByRole('cell')
    expect(c1[0]).toHaveTextContent('IAC-2026-1204')
    expect(c1[1]).toHaveTextContent('지출 결의')
    expect(c1[2]).toHaveTextContent('장비 구매')
    expect(c1[3]).toHaveTextContent('김기안')
    expect(c1[4]).toHaveTextContent(formatDateMonthDayPadded('2026-12-22T03:00:00Z'))
    expect(c1[5]).toHaveTextContent('진행 중 2/3')
    expect(within(c1[2]).queryByText('긴급')).not.toBeInTheDocument()
    expect(within(within(rows[2]).getAllByRole('cell')[2]).getByText('긴급')).toBeInTheDocument()
    // 임시 저장 — 번호 없음, 기안일은 고친 시각, 진행은 상태 이름.
    const c3 = within(rows[3]).getAllByRole('cell')
    expect(c3[0]).toHaveTextContent('—')
    expect(c3[4]).toHaveTextContent(formatDateMonthDayPadded('2026-12-20T03:00:00Z'))
    expect(c3[5]).toHaveTextContent('임시 저장')
    expect(screen.getByRole('heading', { level: 1, name: '결재 대기' })).toBeInTheDocument()
    expect(screen.getByText('내 차례 3건')).toBeInTheDocument()
  })

  test('제목 없이 임시 저장한 문서도 「제목 없음」 링크로 열 수 있다', async () => {
    renderScreen(ui, {
      path: '/approval/my-drafts',
      handlers: [
        http.get('/api/v1/approval/documents', () =>
          HttpResponse.json(createApprovalPage([createApprovalSummary({ id: 7, status: 'DRAFT', title: '' })])),
        ),
      ],
    })
    const table = await screen.findByRole('table', { name: '결재 문서 목록' })
    expect(within(table).getByRole('link', { name: '제목 없음' })).toHaveAttribute('href', '/approval/documents/7?box=my-drafts')
  })

  test('행을 누르면 함을 실어 문서로 간다', async () => {
    const { user, location } = renderScreen(ui, {
      path: '/approval/pending',
      handlers: [http.get('/api/v1/approval/documents', () => HttpResponse.json(createApprovalPage([createApprovalSummary({ id: 7 })])))],
    })
    const table = await screen.findByRole('table', { name: '결재 문서 목록' })
    await user.click(within(within(table).getAllByRole('row')[1]).getAllByRole('cell')[1])
    await screen.findByText('문서 화면')
    expect(location()).toBe('/approval/documents/7?box=pending')
  })

  test('25건이면 2쪽 단추가 page=1 을 요청하고 2쪽 내용을 그린다', async () => {
    const requests: string[] = []
    const { user } = renderScreen(ui, {
      path: '/approval/pending',
      handlers: [
        http.get('/api/v1/approval/documents', ({ request }) => {
          const p = Number(new URL(request.url).searchParams.get('page'))
          requests.push(String(p))
          return HttpResponse.json(createApprovalPage([createApprovalSummary({ id: 1 + p, title: `${p + 1}쪽 문서` })], { total: 25, page: p }))
        }),
      ],
    })
    await screen.findByRole('link', { name: '1쪽 문서' })
    await user.click(screen.getByRole('button', { name: '다음 쪽' }))
    await screen.findByRole('link', { name: '2쪽 문서' })
    expect(requests).toEqual(['0', '1'])
  })

  test('범위를 넘은 쪽(?page=9, 5건)은 마지막 쪽으로 고쳐 다시 읽는다', async () => {
    const requests: string[] = []
    const { location } = renderScreen(ui, {
      path: '/approval/pending?page=9',
      handlers: [
        http.get('/api/v1/approval/documents', ({ request }) => {
          const p = Number(new URL(request.url).searchParams.get('page'))
          requests.push(String(p))
          return HttpResponse.json(createApprovalPage(p === 0 ? [createApprovalSummary({ title: '마지막 쪽 문서' })] : [], { total: 5, page: p }))
        }),
      ],
    })
    await screen.findByRole('link', { name: '마지막 쪽 문서' })
    expect(requests).toEqual(['8', '0'])
    expect(location()).toBe('/approval/pending')
  })

  test('부서 문서함은 DEPARTMENT 로 읽고 행은 ?box=department 로 문서에 간다', async () => {
    const requests: string[] = []
    const { user, location } = renderScreen(ui, {
      path: '/approval/department',
      handlers: [
        http.get('/api/v1/approval/documents', ({ request }) => {
          requests.push(new URL(request.url).searchParams.toString())
          return HttpResponse.json(createApprovalPage([createApprovalSummary({ id: 21, title: '부서 문서 하나' }), createApprovalSummary({ id: 22, title: '부서 문서 둘' })]))
        }),
      ],
    })
    const table = await screen.findByRole('table', { name: '결재 문서 목록' })
    expect(requests).toEqual(['box=DEPARTMENT&page=0&size=20'])
    expect(screen.getByRole('heading', { level: 1, name: '부서 문서함' })).toBeInTheDocument()
    expect(screen.getByText('완료 2건')).toBeInTheDocument()
    await user.click(within(within(table).getAllByRole('row')[1]).getAllByRole('cell')[1])
    await screen.findByText('문서 화면')
    expect(location()).toBe('/approval/documents/21?box=department')
  })

  test('빈 부서 문서함은 부서 안내 문구', async () => {
    renderScreen(ui, {
      path: '/approval/department',
      handlers: [http.get('/api/v1/approval/documents', () => HttpResponse.json(createApprovalPage([])))],
    })
    expect(await screen.findByText('우리 부서의 완료된 문서가 없습니다')).toBeInTheDocument()
  })

  test('빈 함은 그 함의 안내 문구', async () => {
    renderScreen(ui, {
      path: '/approval/my-drafts',
      handlers: [http.get('/api/v1/approval/documents', () => HttpResponse.json(createApprovalPage([])))],
    })
    expect(await screen.findByText('임시 저장한 기안이 없습니다')).toBeInTheDocument()
  })

  test('500 이면 다시 시도로 불러온다', async () => {
    let fail = true
    const { user } = renderScreen(ui, {
      path: '/approval/pending',
      handlers: [
        http.get('/api/v1/approval/documents', () =>
          fail ? new HttpResponse(null, { status: 500 }) : HttpResponse.json(createApprovalPage([createApprovalSummary()])),
        ),
      ],
    })
    const retry = await screen.findByRole('button', { name: /다시 시도/ })
    fail = false
    await user.click(retry)
    expect(await screen.findByRole('table', { name: '결재 문서 목록' })).toBeInTheDocument()
  })

  test('내 기안 — 제목·부제·상태 필터', async () => {
    renderScreen(ui, {
      path: '/approval/my-in-progress',
      handlers: [http.get('/api/v1/approval/documents', () => HttpResponse.json(createApprovalPage([createApprovalSummary()], { total: 2 })))],
    })
    expect(await screen.findByText('진행 중 2건')).toBeInTheDocument()
    expect(screen.getByRole('heading', { level: 1, name: '내 기안' })).toBeInTheDocument()
    const links = within(screen.getByRole('navigation', { name: '기안 상태' })).getAllByRole('link')
    expect(links.map((a) => a.textContent)).toEqual(['진행 중', '완료', '반려', '회수'])
    expect(links.map((a) => a.getAttribute('aria-current'))).toEqual(['page', null, null, null])
  })

  test('상태를 누르면 주소와 요청 box 가 바뀌고 앞 목록이 비치지 않으며 초점이 누른 링크에 남는다', async () => {
    const requests: string[] = []
    let release = () => {}
    const gate = new Promise<void>((resolve) => (release = resolve))
    const { user, location } = renderScreen(ui, {
      path: '/approval/my-in-progress',
      handlers: [
        http.get('/api/v1/approval/documents', async ({ request }) => {
          const box = new URL(request.url).searchParams.get('box')!
          requests.push(box)
          if (box === 'MY_APPROVED') await gate
          return HttpResponse.json(createApprovalPage([createApprovalSummary({ title: `${box} 문서` })]))
        }),
      ],
    })
    await screen.findByRole('link', { name: 'MY_IN_PROGRESS 문서' })
    const approved = within(screen.getByRole('navigation', { name: '기안 상태' })).getByRole('link', { name: '완료' })
    await user.click(approved)
    expect(location()).toBe('/approval/my-approved')
    expect(screen.queryByRole('link', { name: 'MY_IN_PROGRESS 문서' })).not.toBeInTheDocument()
    release()
    await screen.findByRole('link', { name: 'MY_APPROVED 문서' })
    expect(requests).toEqual(['MY_IN_PROGRESS', 'MY_APPROVED'])
    expect(approved).toHaveFocus()
    expect(approved).toHaveAttribute('aria-current', 'page')
  })

  test('쪽이 있는 상태에서 다른 상태로 가면 첫 쪽이다', async () => {
    const requests: string[] = []
    const { user, location } = renderScreen(ui, {
      path: '/approval/my-in-progress?page=2',
      handlers: [
        http.get('/api/v1/approval/documents', ({ request }) => {
          const params = new URL(request.url).searchParams
          requests.push(`${params.get('box')}:${params.get('page')}`)
          return HttpResponse.json(createApprovalPage([createApprovalSummary()], { total: 25 }))
        }),
      ],
    })
    await screen.findByRole('table', { name: '결재 문서 목록' })
    await user.click(screen.getByRole('link', { name: '반려' }))
    await screen.findByText('반려 25건')
    expect(location()).toBe('/approval/my-rejected')
    expect(requests).toEqual(['MY_IN_PROGRESS:1', 'MY_REJECTED:0'])
  })

  test.each([
    ['비어도', () => HttpResponse.json(createApprovalPage([])), '회수한 기안이 없습니다'],
    ['실패해도', () => new HttpResponse(null, { status: 500 }), '결재 문서 목록을 불러오지 못했습니다'],
  ])('목록이 %s 상태 필터는 남는다', async (_, respond, message) => {
    renderScreen(ui, { path: '/approval/my-withdrawn', handlers: [http.get('/api/v1/approval/documents', respond)] })
    expect(await screen.findByText(message)).toBeInTheDocument()
    expect(screen.getByRole('navigation', { name: '기안 상태' })).toBeInTheDocument()
  })

  test('다른 함에는 상태 필터가 없다', async () => {
    renderScreen(ui, {
      path: '/approval/pending',
      handlers: [http.get('/api/v1/approval/documents', () => HttpResponse.json(createApprovalPage([])))],
    })
    expect(await screen.findByText('결재할 문서가 없습니다')).toBeInTheDocument()
    expect(screen.queryByRole('navigation', { name: '기안 상태' })).not.toBeInTheDocument()
  })

  test('모르는 함은 「없는 결재함입니다」', async () => {
    renderScreen(ui, { path: '/approval/nope' })
    expect(await screen.findByText('없는 결재함입니다')).toBeInTheDocument()
  })
})
