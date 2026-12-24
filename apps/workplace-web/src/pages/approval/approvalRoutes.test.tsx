// @vitest-environment jsdom
// 결재 앱 틀(WP-3194) — 레일 링크, /approval 첫 진입, 사이드바의 함 링크·묶음 제목·건수 배지, 문서 화면에서 `?box=` 함 강조, 탭 제목.
import '@/components/approval-app/ApprovalModuleLayout'
import '@/pages/approval/ApprovalBoxPage'
import '@/pages/approval/ApprovalDocumentPage'

import { screen, waitFor, within } from '@testing-library/react'
import { http, HttpResponse } from 'msw'
import { describe, expect, test } from 'vitest'

import { PAGE_LOAD_TIMEOUT, renderPage } from '@/test/renderPage'

import { createApprovalDocument, createApprovalPage } from '../../test/kits/approval/factories'

/** 함마다 total 을 달리 돌려주는 목록 응답 — PENDING 5건, 그 밖은 0건. */
const handlers = () => [
  http.get('/api/v1/approval/documents', ({ request }) => {
    const box = new URL(request.url).searchParams.get('box')
    return HttpResponse.json(createApprovalPage([], { total: box === 'PENDING' ? 5 : 0 }))
  }),
  http.get('/api/v1/approval/documents/9', () => HttpResponse.json(createApprovalDocument({ id: 9 }))),
]

const sidebar = () => screen.findByRole('complementary', { name: '결재 사이드바' }, { timeout: PAGE_LOAD_TIMEOUT })

const LINKS = ['결재 대기', '결재 예정', '참조', '결재 완료', '진행 중', '완료', '반려', '회수', '임시 저장', '완료 문서']

describe('결재 라우트', () => {
  test('/approval 은 결재 대기로 가고 사이드바에 함 10개와 묶음 제목이 있다', async () => {
    const { location } = renderPage('/approval', { handlers: handlers() })
    const aside = await sidebar()
    await waitFor(() => expect(location()).toBe('/approval/pending'))
    // WP-3303 — 사이드바 제목은 레일과 같은 아이콘이다.
    expect(aside.querySelector('svg')).toHaveClass('lucide-badge-check')
    const nav = within(aside).getByRole('navigation', { name: '결재 목록' })
    expect(within(nav).getAllByRole('link').map((a) => a.querySelector('[data-label]')?.textContent)).toEqual(LINKS)
    expect(within(nav).getByRole('group', { name: '결재함' })).toBeInTheDocument()
    expect(within(nav).getByRole('group', { name: '기안함' })).toBeInTheDocument()
    const dept = within(nav).getByRole('group', { name: '부서 문서함' })
    expect(within(dept).getByRole('link', { name: '완료 문서' })).toHaveAttribute('href', '/approval/department')
    expect(within(nav).getByRole('link', { name: /^결재 대기/ })).toHaveAttribute('href', '/approval/pending')
    expect(within(nav).getByRole('link', { name: /^임시 저장/ })).toHaveAttribute('href', '/approval/my-drafts')
  })

  test('건수 배지는 처리할 일이 있을 때만 — 결재 대기 5, 참조 0 은 없음', async () => {
    renderPage('/approval/pending', { handlers: handlers() })
    const aside = await sidebar()
    expect(await within(aside).findByTestId('approval-count-pending')).toHaveTextContent('5')
    await waitFor(() => expect(within(aside).queryByTestId('approval-count-reference')).not.toBeInTheDocument())
    // 건수를 보이지 않는 함(결재 완료)은 배지가 없다.
    expect(within(aside).queryByTestId('approval-count-done')).not.toBeInTheDocument()
    expect(within(aside).queryByTestId('approval-count-department')).not.toBeInTheDocument()
  })

  test('레일에 결재 링크가 /approval 로 있다', async () => {
    renderPage('/approval/pending', { handlers: handlers() })
    const rail = await screen.findByTestId('rail-link-/approval', {}, { timeout: PAGE_LOAD_TIMEOUT })
    expect(rail).toHaveAttribute('href', '/approval')
    expect(rail).toHaveAttribute('aria-label', '결재')
  })

  test('함 화면의 탭 제목은 「함 이름 · 결재」, 현재 함이 활성이다', async () => {
    renderPage('/approval/my-drafts', { handlers: handlers() })
    const aside = await sidebar()
    expect(within(aside).getByRole('link', { name: /^임시 저장/ })).toHaveAttribute('aria-current', 'page')
    await waitFor(() => expect(document.title).toBe('임시 저장 · 결재 · Gen:iA Works'))
  })

  test('부서 문서함에서 연 문서 화면은 완료 문서 링크가 활성이다', async () => {
    renderPage('/approval/documents/9?box=department', { handlers: handlers() })
    const aside = await sidebar()
    expect(within(aside).getByRole('link', { name: '완료 문서' })).toHaveAttribute('aria-current', 'page')
  })

  test('문서 화면은 ?box= 의 함 링크가 활성이다', async () => {
    renderPage('/approval/documents/9?box=my-in-progress', { handlers: handlers() })
    const aside = await sidebar()
    expect(within(aside).getByRole('link', { name: /^진행 중/ })).toHaveAttribute('aria-current', 'page')
    expect(within(aside).getByRole('link', { name: /^결재 대기/ })).not.toHaveAttribute('aria-current')
  })
})
