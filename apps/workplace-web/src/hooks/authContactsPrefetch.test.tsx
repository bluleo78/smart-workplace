/**
 * initAuth 가 refresh 직후(users/me 응답 전)에 연락처 목록 미리 요청을 부르는 조건 (WP-3217).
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
import { startInitialContactsPrefetch } from './initialContactsPrefetch'

vi.mock('@/api/auth', () => ({
  authApi: { login: vi.fn(), logout: vi.fn(), refresh: vi.fn(), memberships: vi.fn(), selectTenant: vi.fn(), signup: vi.fn() },
}))
vi.mock('@/api/users', () => ({ usersApi: { getMe: vi.fn() } }))
vi.mock('./initialContactsPrefetch', () => ({ startInitialContactsPrefetch: vi.fn() }))
vi.mock('./useInitialIssuePrefetch', () => ({ startInitialIssuePrefetch: vi.fn() }))
vi.mock('@/lib/push/subscription', () => ({ clearPushOnLogout: vi.fn() }))

async function flush() {
  await act(async () => {
    for (let i = 0; i < 10; i++) await Promise.resolve()
  })
}

function mount(client = new QueryClient()) {
  render(
    <QueryClientProvider client={client}>
      <AuthProvider>
        <div />
      </AuthProvider>
    </QueryClientProvider>,
  )
  return client
}

/** tenant(와 선택적으로 sub) 클레임만 가진 JWT 모양 토큰(서명 검증은 하지 않는다). */
function jwtWithTenant(tenant: number, sub?: string) {
  return `h.${btoa(JSON.stringify({ tenant, sub }))}.s`
}

beforeEach(() => {
  localStorage.clear()
  resetAuthBootForTest()
  window.history.pushState({}, '', '/contacts')
  // users/me 는 끝나지 않게 붙잡아 「응답 전」을 본다.
  vi.mocked(usersApi.getMe).mockReturnValue(new Promise(() => {}) as never)
})
afterEach(() => {
  setAccessToken(null)
  vi.clearAllMocks()
})

describe('initAuth 연락처 미리 요청 (WP-3217)', () => {
  test('calledBeforeUsersMeWhenStoredTenantMatchesToken', async () => {
    localStorage.setItem(AUTH_FLAG_KEY, 'true')
    writeActiveTenant({ tenantId: 5, name: 't', slug: 't' } as never)
    vi.mocked(authApi.refresh).mockResolvedValue({ data: { accessToken: jwtWithTenant(5) } } as never)
    const client = mount()
    await flush()
    expect(usersApi.getMe).toHaveBeenCalled()
    expect(startInitialContactsPrefetch).toHaveBeenCalledTimes(1)
    expect(startInitialContactsPrefetch).toHaveBeenCalledWith(client, window.location, undefined)
  })

  // WP-3320: 외부 보기의 저장 정렬은 사용자별이라 토큰의 sub(사용자 id)를 함께 넘긴다.
  test('passesOwnerFromTokenSubject', async () => {
    localStorage.setItem(AUTH_FLAG_KEY, 'true')
    writeActiveTenant({ tenantId: 5, name: 't', slug: 't' } as never)
    vi.mocked(authApi.refresh).mockResolvedValue({ data: { accessToken: jwtWithTenant(5, '42') } } as never)
    const client = mount()
    await flush()
    expect(startInitialContactsPrefetch).toHaveBeenCalledWith(client, window.location, { userId: 42, tenantId: 5 })
  })

  test('notCalledWithoutSessionHint', async () => {
    mount()
    await flush()
    expect(startInitialContactsPrefetch).not.toHaveBeenCalled()
  })

  test('notCalledAfterRefreshRejection', async () => {
    localStorage.setItem(AUTH_FLAG_KEY, 'true')
    vi.mocked(authApi.refresh).mockRejectedValue(Object.assign(new Error('401'), { response: { status: 401 } }))
    mount()
    await flush()
    expect(startInitialContactsPrefetch).not.toHaveBeenCalled()
  })

  test('notCalledWhenTokenTenantDiffersFromStored', async () => {
    // 보관 테넌트(5)와 토큰 테넌트(6)가 다르면 멤버십을 받아 갈래를 정한다 — 그 갈래는 이슈 미리 요청처럼 건너뛴다
    localStorage.setItem(AUTH_FLAG_KEY, 'true')
    writeActiveTenant({ tenantId: 5, name: 't', slug: 't' } as never)
    vi.mocked(authApi.refresh).mockResolvedValue({ data: { accessToken: jwtWithTenant(6) } } as never)
    vi.mocked(authApi.memberships).mockResolvedValue({ data: [{ tenantId: 6, name: 'u', slug: 'u' }] } as never)
    mount()
    await flush()
    expect(usersApi.getMe).toHaveBeenCalled()
    expect(startInitialContactsPrefetch).not.toHaveBeenCalled()
  })

  test('notCalledWithoutStoredTenant', async () => {
    localStorage.setItem(AUTH_FLAG_KEY, 'true')
    vi.mocked(authApi.refresh).mockResolvedValue({ data: { accessToken: 'opaque' } } as never)
    mount()
    await flush()
    expect(startInitialContactsPrefetch).not.toHaveBeenCalled()
  })
})
