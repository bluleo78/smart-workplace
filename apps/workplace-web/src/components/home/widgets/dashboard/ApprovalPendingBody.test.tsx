// @vitest-environment jsdom
// 홈 위젯 「결재 대기」(WP-3196) — 상위 5건·빈 상태·긴급 배지·행 링크·바로 승인 뒤 목록 갱신·머리 배지·모바일 요약.
import { screen, waitFor, within } from '@testing-library/react'
import { http, HttpResponse } from 'msw'
import { describe, expect, test } from 'vitest'

import { createApprovalPage, createApprovalSummary } from '@/test/kits/approval/factories'
import { card, layout, renderDashboard } from '@/test/kits/home/dashboardKit-b1'
import { renderScreen } from '@/test/renderScreen'
import type { ApprovalDocumentSummary } from '@/types/approval'

import { ApprovalPendingSummary } from '../mobile/summaries/systemSummaries'
import ApprovalPendingBody from './ApprovalPendingBody'

const doc = (n: number, over: Partial<ApprovalDocumentSummary> = {}) =>
  createApprovalSummary({ id: 300 + n, docNumber: `품의-${n}`, title: `결재 문서 ${n}`, drafterName: '박기안', version: 4, myTurnKind: 'APPROVAL', ...over })
const seven = [1, 2, 3, 4, 5, 6, 7].map((n) => doc(n))

/** 목록 API — size 만큼만 자르고 total 은 전체 수. 요청 size 를 sizes 에 모은다. */
const pending = (items: ApprovalDocumentSummary[], sizes: string[] = []) =>
  http.get('/api/v1/approval/documents', ({ request }) => {
    const size = Number(new URL(request.url).searchParams.get('size') ?? 20)
    sizes.push(String(size))
    return HttpResponse.json(createApprovalPage(items.slice(0, size), { total: items.length, size }))
  })

describe('위젯 본문', () => {
  test('shows top 5 pending', async () => {
    const sizes: string[] = []
    renderScreen(<ApprovalPendingBody />, { handlers: [pending(seven, sizes)] })
    await screen.findByRole('link', { name: '문서 열기: 결재 문서 1' })
    expect(screen.getAllByTestId('dash-approval-row')).toHaveLength(5)
    expect(sizes).toContain('5')
    expect(screen.getByRole('link', { name: '결재 대기 전체 보기' })).toHaveAttribute('href', '/approval/pending')
  })

  test('empty state', async () => {
    renderScreen(<ApprovalPendingBody />, { handlers: [pending([])] })
    expect(await screen.findByTestId('dash-approval-empty')).toHaveTextContent('결재할 문서가 없습니다')
  })

  test('urgent badge', async () => {
    renderScreen(<ApprovalPendingBody />, { handlers: [pending([doc(1, { urgent: true }), doc(2)])] })
    const rows = await screen.findAllByTestId('dash-approval-row')
    expect(within(rows[0]).getByText('긴급')).toBeInTheDocument()
    expect(within(rows[1]).queryByText('긴급')).not.toBeInTheDocument()
  })

  test('row link has box pending', async () => {
    renderScreen(<ApprovalPendingBody />, { handlers: [pending([doc(1)])] })
    expect(await screen.findByRole('link', { name: '문서 열기: 결재 문서 1' })).toHaveAttribute(
      'href',
      '/approval/documents/301?box=pending',
    )
  })

  test('내 차례 종류가 없는 행은 단추가 없다', async () => {
    renderScreen(<ApprovalPendingBody />, { handlers: [pending([doc(1, { myTurnKind: null })])] })
    await screen.findByTestId('dash-approval-row')
    expect(screen.queryByRole('button', { name: /승인|반려/ })).not.toBeInTheDocument()
  })

  test('quick action approves and list refetches', async () => {
    let items = [doc(1), doc(2)]
    const posts: { url: string; body: unknown }[] = []
    const { user } = renderScreen(<ApprovalPendingBody />, {
      handlers: [
        http.get('/api/v1/approval/documents', () => HttpResponse.json({ items, total: items.length, page: 0, size: 5 })),
        http.post('/api/v1/approval/documents/301/approve', async ({ request }) => {
          posts.push({ url: request.url, body: await request.json() })
          items = [doc(2)]
          return HttpResponse.json({ id: 301 })
        }),
      ],
    })
    const row = (await screen.findAllByTestId('dash-approval-row'))[0]
    await user.click(within(row).getByRole('button', { name: '승인: 결재 문서 1' }))
    await waitFor(() => expect(screen.getAllByTestId('dash-approval-row')).toHaveLength(1))
    expect(posts).toHaveLength(1)
    expect(posts[0].body).toEqual({ version: 4 })
    expect(screen.queryByRole('link', { name: '문서 열기: 결재 문서 1' })).not.toBeInTheDocument()
    // 처리한 행이 빠지면 초점은 같은 자리로 온 행으로 이어진다(본문으로 떨어지지 않는다).
    await waitFor(() => expect(screen.getByRole('link', { name: '문서 열기: 결재 문서 2' })).toHaveFocus())
  })

  /** 승인하면 after 로 목록이 바뀌는 서버. */
  const shrinking = (before: ApprovalDocumentSummary[], after: ApprovalDocumentSummary[]) => {
    let items = before
    return [
      http.get('/api/v1/approval/documents', () => HttpResponse.json({ items, total: items.length, page: 0, size: 5 })),
      http.post('/api/v1/approval/documents/:id/:action', () => {
        items = after
        return HttpResponse.json({ id: 1 })
      }),
    ]
  }

  test('마지막 문서를 처리하면 초점이 빈 상태의 링크로 간다', async () => {
    const { user } = renderScreen(<ApprovalPendingBody />, { handlers: shrinking([doc(1)], []) })
    await user.click(await screen.findByRole('button', { name: '승인: 결재 문서 1' }))
    const empty = await screen.findByTestId('dash-approval-empty')
    await waitFor(() => expect(within(empty).getByRole('link')).toHaveFocus())
  })

  test('의견을 쓰는 중에 문서가 목록에서 빠져도 쓰던 글이 남고, 취소하면 행이 사라진다', async () => {
    // 문서 2를 승인하는 사이 문서 1도 다른 곳에서 처리돼 목록에서 함께 빠진다.
    const { user } = renderScreen(<ApprovalPendingBody />, { handlers: shrinking([doc(1), doc(2), doc(3)], [doc(3)]) })
    await user.click(await screen.findByRole('button', { name: '반려: 결재 문서 1' }))
    await user.type(screen.getByRole('textbox', { name: '의견: 결재 문서 1' }), '금액 확인')
    await user.click(screen.getByRole('button', { name: '승인: 결재 문서 2' }))
    await waitFor(() => expect(screen.queryByRole('link', { name: '문서 열기: 결재 문서 2' })).not.toBeInTheDocument())
    expect(screen.getByRole('textbox', { name: '의견: 결재 문서 1' })).toHaveValue('금액 확인')
    // 제자리(첫 행)에 남는다.
    expect(within(screen.getAllByTestId('dash-approval-row')[0]).getByRole('textbox', { name: '의견: 결재 문서 1' })).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: '취소: 결재 문서 1' }))
    expect(screen.queryByRole('link', { name: '문서 열기: 결재 문서 1' })).not.toBeInTheDocument()
    await waitFor(() => expect(screen.getByRole('link', { name: '문서 열기: 결재 문서 3' })).toHaveFocus())
  })

  test('의견을 보냈는데 이미 처리된 문서면 알리고 행이 빠진다', async () => {
    let items = [doc(1), doc(2)]
    const { user } = renderScreen(<ApprovalPendingBody />, {
      handlers: [
        http.get('/api/v1/approval/documents', () => HttpResponse.json({ items, total: items.length, page: 0, size: 5 })),
        http.post('/api/v1/approval/documents/301/reject', () => {
          items = [doc(2)]
          return HttpResponse.json({ status: 403, message: '권한이 없습니다' }, { status: 403 })
        }),
      ],
    })
    await user.click(await screen.findByRole('button', { name: '반려: 결재 문서 1' }))
    await user.type(screen.getByRole('textbox', { name: '의견: 결재 문서 1' }), '금액 확인')
    await user.click(screen.getByRole('button', { name: '반려 보내기: 결재 문서 1' }))
    expect(await screen.findByText('이미 처리된 문서입니다')).toBeInTheDocument()
    await waitFor(() => expect(screen.queryByRole('link', { name: '문서 열기: 결재 문서 1' })).not.toBeInTheDocument())
    await waitFor(() => expect(screen.getByRole('link', { name: '문서 열기: 결재 문서 2' })).toHaveFocus())
  })
})

describe('홈 카드', () => {
  test('제목이 결재 대기 목록으로 가고 머리에 전체 건수 배지를 단다', async () => {
    await renderDashboard(layout(['approval_pending']), { handlers: [pending(seven)] })
    const header = card('approval_pending')
    expect(await within(header).findByTestId('dash-approval-count')).toHaveTextContent('7')
    expect(within(header).getByRole('link', { name: '결재 대기 7건' })).toHaveAttribute('href', '/approval/pending')
  })
})

describe('위젯 추가 미리보기', () => {
  test('previewData 로 그리면 바로 처리 단추가 없고 요청도 나가지 않는다', async () => {
    const calls: string[] = []
    renderScreen(<ApprovalPendingBody previewData={[doc(1), doc(2)]} />, {
      handlers: [http.all('/api/v1/approval/*', ({ request }) => { calls.push(request.url); return HttpResponse.json({}) })],
    })
    expect(await screen.findAllByTestId('dash-approval-row')).toHaveLength(2)
    expect(screen.queryByRole('button', { name: /승인|반려/ })).toBeNull()
    expect(calls).toHaveLength(0)
  })
})

describe('모바일 요약', () => {
  test('결재 대기 n건', async () => {
    renderScreen(
      <ApprovalPendingSummary
        render={(d) => (
          <p data-testid="summary">
            {d.status}|{d.count}|{d.text}
          </p>
        )}
      />,
      { handlers: [pending([doc(1), doc(2), doc(3)])] },
    )
    await waitFor(() => expect(screen.getByTestId('summary')).toHaveTextContent('ready|3|결재 대기 3건'))
  })
})
