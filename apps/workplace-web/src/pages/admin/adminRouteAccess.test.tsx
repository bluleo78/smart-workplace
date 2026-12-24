// 관리 화면 라우트 가드(AdminRoute) — 화면별 권한 판정 페이지 테스트(WP-3108).
// ADMIN 역할이 아니어도 화면 API 가 요구하는 권한(audit:read 등)이 있으면 열고, 없으면 홈으로 돌려보내지 않고 「권한 없음」을 안내한다.
// 권한 조회 중에는 「권한 없음」을 깜빡이지 않고, 조회가 실패하면 「권한 없음」과 구분되는 「권한을 확인하지 못했습니다」+「다시 시도」를 보인다.
// renderPage 를 쓰는 이유: 라우트 매칭(AdminRoute)·인증·설정 레이아웃을 실제 앱 그대로 지나야 판정 순서를 볼 수 있다.
import { screen, waitFor } from '@testing-library/react'
import { http, HttpResponse } from 'msw'
import { describe, expect, test } from 'vitest'

import { myPermissionsKey } from '@/hooks/queries/useMyPermissions'
import { gate } from '@/test/loadErrorRetry'
import { MOCK_ADMIN_ROLE, MOCK_USER_ROLE } from '@/test/msw/baseHandlers'
import { myPermissionsHandler } from '@/test/msw/myPermissionsHandler'
import { PAGE_LOAD_TIMEOUT, renderPage } from '@/test/renderPage'

import { createAuditLogs } from '../../../e2e/factories/admin.factory'
import { createUser } from '../../../e2e/factories/auth.factory'
import { createPageResponse } from '../../../e2e/fixtures/api-mock'

const ADMIN = { user: createUser({ aiAvailable: false }), roles: [MOCK_ADMIN_ROLE, MOCK_USER_ROLE] }

/** 감사 로그 화면이 부르는 목록·구성원 조회 — 화면이 그려질 만큼만 준다. */
const auditHandlers = [
  http.get('/api/v1/admin/audit-logs', () => HttpResponse.json(createPageResponse(createAuditLogs(3)))),
  http.get('/api/v1/members', () => HttpResponse.json(createPageResponse([]))),
]

/** 구성원 화면(ADMIN)이 부르는 조회. */
const userHandlers = [
  http.get('/api/v1/users', () => HttpResponse.json(createPageResponse([]))),
  http.get('/api/v1/roles', () => HttpResponse.json([])),
]

const auditTotal = () => screen.findByTestId('audit-log-total', {}, { timeout: PAGE_LOAD_TIMEOUT })

describe('권한으로 여는 화면', () => {
  test('audit:read 구성원은 감사 로그 화면을 연다', async () => {
    renderPage('/settings/audit-logs', { handlers: [myPermissionsHandler(['audit:read']), ...auditHandlers] })
    expect(await auditTotal()).toBeInTheDocument()
    expect(screen.queryByText('권한 없음')).not.toBeInTheDocument()
  })

  test('관리 권한이 없는 구성원(빈 목록)은 감사 로그에서 「권한 없음」을 본다', async () => {
    const { location } = renderPage('/settings/audit-logs', { handlers: [myPermissionsHandler([]), ...auditHandlers] })
    expect(await screen.findByText('권한 없음', {}, { timeout: PAGE_LOAD_TIMEOUT })).toBeInTheDocument()
    expect(screen.getByText('필요한 권한: 감사 로그 조회(audit:read)')).toBeInTheDocument()
    expect(location()).toBe('/settings/audit-logs')
    expect(screen.queryByTestId('audit-log-total')).not.toBeInTheDocument()
  })

  // 에이전트(설정 탭 포함, WP-3397)는 ADMIN 전용이고 휴무일은 holiday:manage 가 있어도 아직 권한으로 열지 않아(opened:false) — 모두 필요한 권한 대신 「ADMIN 역할 필요」.
  test.each(['/settings/agents', '/settings/holidays', '/settings/agents/settings'])(
    'audit:read 구성원이 %s 를 열면 홈으로 가지 않고 「권한 없음」·「ADMIN 역할 필요」와 「설정으로」가 보인다',
    async (path) => {
      const { location } = renderPage(path, { handlers: [myPermissionsHandler(['audit:read'])] })
      expect(await screen.findByText('권한 없음', {}, { timeout: PAGE_LOAD_TIMEOUT })).toBeInTheDocument()
      expect(screen.getByText('ADMIN 역할 필요')).toBeInTheDocument()
      expect(screen.queryByText(/필요한 권한:/)).not.toBeInTheDocument()
      expect(screen.getByRole('link', { name: '설정으로' })).toHaveAttribute('href', '/settings')
      expect(location()).toBe(path)
    },
  )
})

// WP-3109 — 구성원·역할 화면도 화면 권한으로 직접 주소 접근이 열린다. 요구 권한 밖 API(여기서는 /roles)는 핸들러를 두지 않아 부르면 실패한다.
describe('구성원·역할 직접 주소 접근 (WP-3109)', () => {
  test('user:read 구성원은 /settings/users 를 열고 구성원 추가 단추는 보이지 않는다', async () => {
    const { location } = renderPage('/settings/users', {
      handlers: [myPermissionsHandler(['user:read']), http.get('/api/v1/users', () => HttpResponse.json(createPageResponse([])))],
    })
    expect(await screen.findByText('구성원', { selector: 'h1, h2' }, { timeout: PAGE_LOAD_TIMEOUT })).toBeInTheDocument()
    await waitFor(() => expect(screen.queryByText('권한 없음')).not.toBeInTheDocument())
    expect(screen.queryByTestId('add-member-button')).not.toBeInTheDocument()
    expect(location()).toBe('/settings/users')
  })

  test('user:read 만 있는 구성원이 /settings/roles 를 열면 「권한 없음」과 필요한 권한이 보인다', async () => {
    renderPage('/settings/roles', { handlers: [myPermissionsHandler(['user:read'])] })
    expect(await screen.findByText('권한 없음', {}, { timeout: PAGE_LOAD_TIMEOUT })).toBeInTheDocument()
    expect(screen.getByText('필요한 권한: 역할 조회(role:read)')).toBeInTheDocument()
  })
})

describe('권한 조회 상태', () => {
  test('조회가 500 이면 「권한 없음」이 아니라 「권한을 확인하지 못했습니다」+「다시 시도」를 보이고, 다시 시도가 성공하면 화면이 열린다', async () => {
    let fail = true
    const handler = http.get('/api/v1/auth/me/permissions', () =>
      fail ? HttpResponse.json({ message: 'boom' }, { status: 500 }) : HttpResponse.json(['audit:read']),
    )
    const { user } = renderPage('/settings/audit-logs', { handlers: [handler, ...auditHandlers] })
    expect(await screen.findByText('권한을 확인하지 못했습니다', {}, { timeout: PAGE_LOAD_TIMEOUT })).toBeInTheDocument()
    expect(screen.queryByText('권한 없음')).not.toBeInTheDocument()
    fail = false
    await user.click(screen.getByRole('button', { name: '다시 시도' }))
    expect(await auditTotal()).toBeInTheDocument()
    expect(screen.queryByText('권한을 확인하지 못했습니다')).not.toBeInTheDocument()
  })

  // 데이터 없이 실패한 쿼리를 다시 부르면 TanStack 이 pending 으로 되돌려 오류 안내가 글자 없는 대기 화면(auth-pending)으로 바뀐다 —
  // 그래서 다시 시도 단추가 남지 않아 연타할 수 없다(LoadErrorState 의 retrying 잠금을 따로 연결할 필요가 없다). 응답을 붙잡아 둔 채 본다.
  test('다시 시도하면 응답이 올 때까지 「권한 없음」이나 오류 안내 없이 대기 화면만 보이고, 응답이 오면 화면이 열린다', async () => {
    const door = gate()
    const calls = { count: 0 }
    const handler = http.get('/api/v1/auth/me/permissions', async () => {
      calls.count += 1
      if (calls.count === 1) return HttpResponse.json({ message: 'boom' }, { status: 500 })
      await door.promise
      return HttpResponse.json(['audit:read'])
    })
    const { user } = renderPage('/settings/audit-logs', { handlers: [handler, ...auditHandlers] })
    await user.click(await screen.findByRole('button', { name: '다시 시도' }, { timeout: PAGE_LOAD_TIMEOUT }))
    await waitFor(() => expect(calls.count).toBe(2))
    await waitFor(() => expect(screen.getByTestId('auth-pending')).toBeInTheDocument())
    expect(screen.queryByRole('button', { name: '다시 시도' })).not.toBeInTheDocument()
    expect(screen.queryByText('권한 없음')).not.toBeInTheDocument()
    expect(screen.queryByText('권한을 확인하지 못했습니다')).not.toBeInTheDocument()
    door.release()
    expect(await auditTotal()).toBeInTheDocument()
  })

  // 이미 받아 둔 권한이 있으면 백그라운드 재조회만 실패해도 열려 있던 화면을 오류 화면으로 바꾸지 않는다.
  test('권한 조회가 한 번 성공한 뒤 재조회가 500 이어도 열려 있던 화면이 그대로다', async () => {
    let fail = false
    const calls = { count: 0 }
    const handler = http.get('/api/v1/auth/me/permissions', () => {
      calls.count += 1
      return fail ? HttpResponse.json({ message: 'boom' }, { status: 500 }) : HttpResponse.json(['audit:read'])
    })
    const { queryClient } = renderPage('/settings/audit-logs', { handlers: [handler, ...auditHandlers] })
    expect(await auditTotal()).toBeInTheDocument()
    fail = true
    await queryClient.invalidateQueries({ queryKey: myPermissionsKey })
    // 재조회가 실제로 나가 실패한 것을 확인한 뒤에도 화면이 열려 있다.
    await waitFor(() => expect(calls.count).toBeGreaterThanOrEqual(2))
    await waitFor(() => expect(queryClient.getQueryState(myPermissionsKey)?.fetchStatus).toBe('idle'))
    expect(queryClient.getQueryState(myPermissionsKey)?.status).toBe('error')
    expect(screen.getByTestId('audit-log-total')).toBeInTheDocument()
    expect(screen.queryByText('권한을 확인하지 못했습니다')).not.toBeInTheDocument()
  })

  test('조회 응답을 기다리는 동안에는 「권한 없음」을 보이지 않는다', async () => {
    const door = gate()
    const calls = { count: 0 }
    const handler = http.get('/api/v1/auth/me/permissions', async () => {
      calls.count += 1
      await door.promise
      return HttpResponse.json(['audit:read'])
    })
    renderPage('/settings/audit-logs', { handlers: [handler, ...auditHandlers] })
    // 요청이 나가 응답을 붙잡고 있는 동안의 화면을 본다(findBy 는 로딩 문구가 바뀌는 순간 떼어진 요소를 돌려줄 수 있어 쓰지 않는다).
    await waitFor(() => expect(calls.count).toBe(1), { timeout: PAGE_LOAD_TIMEOUT })
    expect(screen.getByTestId('auth-pending')).toHaveTextContent('불러오는 중')
    expect(screen.queryByText('권한 없음')).not.toBeInTheDocument()
    expect(screen.queryByText('권한을 확인하지 못했습니다')).not.toBeInTheDocument()
    door.release()
    expect(await auditTotal()).toBeInTheDocument()
    expect(screen.queryByText('권한 없음')).not.toBeInTheDocument()
  })
})

describe('ADMIN', () => {
  test.each([
    ['/settings/audit-logs', 'audit-log-total', auditHandlers],
    ['/settings/users', 'add-member-button', userHandlers],
  ])('내 권한을 조회하지 않고 %s 를 연다', async (path, testId, handlers) => {
    const calls = { count: 0 }
    const handler = http.get('/api/v1/auth/me/permissions', () => {
      calls.count += 1
      return HttpResponse.json([])
    })
    renderPage(path, { ...ADMIN, handlers: [handler, ...handlers] })
    expect(await screen.findByTestId(testId, {}, { timeout: PAGE_LOAD_TIMEOUT })).toBeInTheDocument()
    await waitFor(() => expect(screen.queryByText('권한 없음')).not.toBeInTheDocument())
    expect(calls.count).toBe(0)
  })
})
