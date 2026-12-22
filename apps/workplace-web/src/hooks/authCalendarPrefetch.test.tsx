/**
 * AuthProvider 가 users/me 직후 캘린더 첫 진입 조회를 미리 요청하는 때 (WP-3215).
 *
 * 미리 요청 모듈은 mock 으로 끊고, 불린 횟수와 owner(사용자·활성 테넌트) 인자만 본다.
 * 쿼리 키·범위는 initialCalendarPrefetch.test 가 지킨다.
 */
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, render } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'

import { authApi } from '@/api/auth'
import { setAccessToken } from '@/api/client'
import { usersApi } from '@/api/users'
import { writeActiveTenant } from '@/lib/activeTenant'
import { AUTH_FLAG_KEY } from '@/lib/auth/sessionFlag'
import { resetAuthBootForTest } from '@/lib/authBoot'

import { AuthProvider } from './AuthContext'
import { startInitialCalendarPrefetch } from './initialCalendarPrefetch'

vi.mock('@/api/auth', () => ({
  authApi: { login: vi.fn(), logout: vi.fn(), refresh: vi.fn(), memberships: vi.fn(), selectTenant: vi.fn(), signup: vi.fn() },
}))
vi.mock('@/api/users', () => ({ usersApi: { getMe: vi.fn() } }))
vi.mock('@/lib/push/subscription', () => ({ clearPushOnLogout: vi.fn() }))
vi.mock('./initialCalendarPrefetch', () => ({
  startInitialCalendarPrefetch: vi.fn(),
  resetInitialCalendarPrefetchForTest: vi.fn(),
}))

async function flush() {
  await act(async () => {
    for (let i = 0; i < 10; i++) await Promise.resolve()
  })
}

function jwtWithTenant(tenant: number) {
  return `h.${btoa(JSON.stringify({ tenant }))}.s`
}

function mount() {
  render(
    <QueryClientProvider client={new QueryClient()}>
      <AuthProvider>
        <div />
      </AuthProvider>
    </QueryClientProvider>,
  )
}

/** 세션 흔적이 있는 /calendar 첫 로드 — stored 가 있으면 활성 테넌트로 보관한다. */
function setup({ token, stored }: { token: string; stored?: number }) {
  localStorage.setItem(AUTH_FLAG_KEY, 'true')
  if (stored !== undefined) writeActiveTenant({ tenantId: stored, name: 't', slug: 't' } as never)
  window.history.pushState({}, '', '/calendar')
  vi.mocked(authApi.refresh).mockResolvedValue({ data: { accessToken: token } } as never)
  vi.mocked(usersApi.getMe).mockResolvedValue({ data: { id: 42, username: 'u', email: 'e', name: 'n', isActive: true, createdAt: '', roles: [] } } as never)
}

beforeEach(() => {
  localStorage.clear()
  resetAuthBootForTest()
  window.history.pushState({}, '', '/')
})
afterEach(() => {
  setAccessToken(null)
  vi.clearAllMocks()
})

describe('initAuth 캘린더 미리 요청 (WP-3215)', () => {
  test('보관 테넌트 같음: users/me 뒤 보관 테넌트로 1회 부른다', async () => {
    setup({ token: jwtWithTenant(5), stored: 5 })
    mount()
    await flush()
    expect(startInitialCalendarPrefetch).toHaveBeenCalledTimes(1)
    expect(vi.mocked(startInitialCalendarPrefetch).mock.calls[0][1]).toEqual({ userId: 42, tenantId: 5 })
  })

  test('보관 테넌트 없음: 부르지 않는다', async () => {
    setup({ token: 'opaque-token' })
    mount()
    await flush()
    expect(usersApi.getMe).toHaveBeenCalled()
    expect(startInitialCalendarPrefetch).not.toHaveBeenCalled()
  })

  test('refresh 실패: 부르지 않는다', async () => {
    setup({ token: 'x', stored: 5 })
    vi.mocked(authApi.refresh).mockRejectedValue(Object.assign(new Error('401'), { response: { status: 401 } }))
    mount()
    await flush()
    expect(startInitialCalendarPrefetch).not.toHaveBeenCalled()
  })

  test('users/me 실패: 부르지 않는다', async () => {
    setup({ token: jwtWithTenant(5), stored: 5 })
    vi.mocked(usersApi.getMe).mockRejectedValue(new Error('500'))
    mount()
    await flush()
    expect(startInitialCalendarPrefetch).not.toHaveBeenCalled()
  })

  test('토큰 테넌트가 다르고 목록에 있음: 이어 갈 테넌트 id 로 부른다', async () => {
    setup({ token: jwtWithTenant(9), stored: 5 })
    vi.mocked(authApi.memberships).mockResolvedValue({ data: [{ tenantId: 9, name: 'n', slug: 'n' }] } as never)
    mount()
    await flush()
    expect(startInitialCalendarPrefetch).toHaveBeenCalledTimes(1)
    expect(vi.mocked(startInitialCalendarPrefetch).mock.calls[0][1]).toEqual({ userId: 42, tenantId: 9 })
  })

  test('목록에 없음(워크스페이스 선택 경로): 부르지 않는다', async () => {
    setup({ token: jwtWithTenant(9), stored: 5 })
    vi.mocked(authApi.memberships).mockResolvedValue({
      data: [{ tenantId: 1, name: 'a', slug: 'a' }, { tenantId: 2, name: 'b', slug: 'b' }],
    } as never)
    mount()
    await flush()
    expect(startInitialCalendarPrefetch).not.toHaveBeenCalled()
  })
})
