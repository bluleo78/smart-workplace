// @vitest-environment jsdom
// 결재 앱 틀(WP-3194) — 레일 링크, /approval 첫 진입, 사이드바의 메뉴 링크·아이콘·건수 배지, 「내 기안」·문서 화면의 `?box=` 강조, 양식 관리 노출(WP-3399), 탭 제목.
import '@/components/approval-app/ApprovalModuleLayout'
import '@/pages/approval/ApprovalBoxPage'
import '@/pages/approval/ApprovalDocumentPage'

import { screen, waitFor, within } from '@testing-library/react'
import { http, HttpResponse } from 'msw'
import { describe, expect, test } from 'vitest'

import { ApprovalSidebar } from '@/components/approval-app/ApprovalSidebar'
import { myPermissionsKey } from '@/hooks/queries/useMyPermissions'
import { myPermissionsHandler } from '@/test/msw/myPermissionsHandler'
import { PAGE_LOAD_TIMEOUT, renderPage } from '@/test/renderPage'
import { renderScreen } from '@/test/renderScreen'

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

const LINKS = ['결재 대기', '결재 예정', '처리한 문서', '참조', '내 기안', '임시 저장', '부서 문서함']

describe('결재 라우트', () => {
  test('/approval 은 결재 대기로 가고 사이드바에 아이콘 있는 메뉴 7개가 한 덩어리로 있다', async () => {
    const { location } = renderPage('/approval', { handlers: handlers() })
    const aside = await sidebar()
    await waitFor(() => expect(location()).toBe('/approval/pending'))
    // WP-3303 — 사이드바 제목은 레일과 같은 아이콘이다.
    expect(aside.querySelector('svg')).toHaveClass('lucide-badge-check')
    const nav = within(aside).getByRole('navigation', { name: '결재 목록' })
    const links = within(nav).getAllByRole('link')
    expect(links.map((a) => a.querySelector('[data-label]')?.textContent)).toEqual(LINKS)
    for (const link of links) expect(link.querySelector('svg')).toHaveAttribute('aria-hidden', 'true')
    expect(within(nav).queryByRole('group')).not.toBeInTheDocument()
    expect(within(nav).getByRole('link', { name: '부서 문서함' })).toHaveAttribute('href', '/approval/department')
    expect(within(nav).getByRole('link', { name: /^결재 대기/ })).toHaveAttribute('href', '/approval/pending')
    expect(within(nav).getByRole('link', { name: /^내 기안/ })).toHaveAttribute('href', '/approval/my-in-progress')
    expect(within(nav).getByRole('link', { name: /^임시 저장/ })).toHaveAttribute('href', '/approval/my-drafts')
  })

  test('건수 배지는 처리할 일이 있을 때만 — 결재 대기 5, 참조 0 은 없음', async () => {
    renderPage('/approval/pending', { handlers: handlers() })
    const aside = await sidebar()
    expect(await within(aside).findByTestId('approval-count-pending')).toHaveTextContent('5')
    await waitFor(() => expect(within(aside).queryByTestId('approval-count-reference')).not.toBeInTheDocument())
    // 건수를 보이지 않는 함(처리한 문서·부서 문서함)은 배지가 없다.
    expect(within(aside).queryByTestId('approval-count-done')).not.toBeInTheDocument()
    expect(within(aside).queryByTestId('approval-count-department')).not.toBeInTheDocument()
  })

  test('「내 기안」은 진행 중 건수를, 임시 저장은 임시 저장 건수를 보인다', async () => {
    renderPage('/approval/pending', {
      handlers: [
        http.get('/api/v1/approval/documents', ({ request }) => {
          const box = new URL(request.url).searchParams.get('box')
          const total = box === 'MY_IN_PROGRESS' ? 2 : box === 'MY_DRAFTS' ? 4 : 0
          return HttpResponse.json(createApprovalPage([], { total }))
        }),
      ],
    })
    const aside = await sidebar()
    expect(await within(aside).findByTestId('approval-count-my-in-progress')).toHaveTextContent('2')
    expect(await within(aside).findByTestId('approval-count-my-drafts')).toHaveTextContent('4')
  })

  test.each(['my-in-progress', 'my-approved', 'my-rejected', 'my-withdrawn'])('%s 에서 「내 기안」이 활성이다', async (slug) => {
    renderPage(`/approval/${slug}`, { handlers: handlers() })
    const aside = await sidebar()
    expect(within(aside).getByRole('link', { name: /^내 기안/ })).toHaveAttribute('aria-current', 'page')
    expect(within(aside).getByRole('link', { name: /^결재 대기/ })).not.toHaveAttribute('aria-current')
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

  test('부서 문서함에서 연 문서 화면은 부서 문서함 링크가 활성이다', async () => {
    renderPage('/approval/documents/9?box=department', { handlers: handlers() })
    const aside = await sidebar()
    expect(within(aside).getByRole('link', { name: '부서 문서함' })).toHaveAttribute('aria-current', 'page')
  })

  test('문서 화면은 ?box= 의 함 링크가 활성이다', async () => {
    renderPage('/approval/documents/9?box=my-in-progress', { handlers: handlers() })
    const aside = await sidebar()
    expect(within(aside).getByRole('link', { name: /^내 기안/ })).toHaveAttribute('aria-current', 'page')
    expect(within(aside).getByRole('link', { name: /^결재 대기/ })).not.toHaveAttribute('aria-current')
  })

  test('문서 화면 ?box=my-rejected 도 「내 기안」이 활성이다', async () => {
    renderPage('/approval/documents/9?box=my-rejected', { handlers: handlers() })
    const aside = await sidebar()
    expect(within(aside).getByRole('link', { name: /^내 기안/ })).toHaveAttribute('aria-current', 'page')
  })
})

// 「양식 관리」 노출은 사이드바만의 판정이라 앱 전체를 띄우지 않는다.
describe('결재 사이드바 「양식 관리」', () => {
  const open = (permissions: Parameters<typeof myPermissionsHandler>[0], isAdmin = false) =>
    renderScreen(<ApprovalSidebar />, {
      path: '/approval/pending',
      handlers: [...handlers(), myPermissionsHandler(permissions)],
      auth: { isAdmin },
    })
  const adminLink = () => screen.findByRole('link', { name: '양식 관리' })

  test('양식 관리 — ADMIN 에게 보이고 설정의 결재 화면으로 간다', async () => {
    open([], true)
    expect(await adminLink()).toHaveAttribute('href', '/settings/apps/approval')
  })

  test('양식 관리 — approval_form:manage 권한자에게 보인다', async () => {
    open(['approval_form:manage'])
    expect(await adminLink()).toHaveAttribute('href', '/settings/apps/approval')
  })

  test.each([
    ['권한이 없으면', ['other:manage']],
    ['권한 조회에 실패하면', { status: 500 }],
  ])('양식 관리 — %s 없다', async (_, permissions) => {
    const { queryClient } = open(permissions)
    // 조회가 끝난 뒤에도 없어야 한다 — 조회 중이라 없는 것과 구분한다.
    const settled = Array.isArray(permissions) ? 'success' : 'error'
    await waitFor(() => expect(queryClient.getQueryState(myPermissionsKey)?.status).toBe(settled))
    expect(screen.queryByRole('link', { name: '양식 관리' })).not.toBeInTheDocument()
  })
})
