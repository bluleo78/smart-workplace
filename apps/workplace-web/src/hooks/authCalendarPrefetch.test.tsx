/**
 * AuthProvider 가 users/me 직후 캘린더 첫 진입 조회를 미리 요청하는 때 (WP-3215).
 *
 * 미리 요청 모듈은 mock 으로 끊고, 불린 횟수와 owner(사용자·활성 테넌트) 인자만 본다.
 * 쿼리 키·범위는 initialCalendarPrefetch.test 가 지킨다.
 */
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, type Mock,test, vi } from 'vitest'

import { authApi } from '@/api/auth'
import { setAccessToken } from '@/api/client'
import { usersApi } from '@/api/users'
import { writeActiveTenant } from '@/lib/activeTenant'
import { AUTH_FLAG_KEY } from '@/lib/auth/sessionFlag'
import { resetAuthBootForTest } from '@/lib/authBoot'

import { AuthProvider } from './AuthContext'
import { useAuth } from './useAuth'

vi.mock('@/api/auth', () => ({
  authApi: { login: vi.fn(), logout: vi.fn(), refresh: vi.fn(), memberships: vi.fn(), selectTenant: vi.fn(), signup: vi.fn() },
}))
vi.mock('@/api/users', () => ({ usersApi: { getMe: vi.fn() } }))
vi.mock('@/lib/push/subscription', () => ({ clearPushOnLogout: vi.fn() }))
// 미리 요청 목은 평범한 함수로 감싼다 — vi.fn 은 돌려준 promise 에 자기 처리기를 붙여 처리 안 된 reject 판정을 가린다.
// 호출 기록·기본 반환값은 spy(vi.fn)가 맡고, plainImpl 이 있으면 그 반환값을 vitest 가 건드리지 않고 그대로 돌려준다.
const prefetchMock = vi.hoisted(() => ({
  spy: undefined as unknown as Mock<(...args: unknown[]) => unknown>,
  plainImpl: undefined as undefined | (() => unknown),
}))
vi.mock('./initialCalendarPrefetch', async () => {
  const { vi: viInner } = await import('vitest')
  prefetchMock.spy = viInner.fn()
  return {
    startInitialCalendarPrefetch: (...args: unknown[]) => {
      const result = prefetchMock.spy(...args)
      return prefetchMock.plainImpl ? prefetchMock.plainImpl() : result
    },
  resetInitialCalendarPrefetchForTest: vi.fn(),
  }
})
const prefetchSpy = () => prefetchMock.spy

async function flush() {
  await act(async () => {
    for (let i = 0; i < 10; i++) await Promise.resolve()
  })
}

function jwtWithTenant(tenant: number) {
  return `h.${btoa(JSON.stringify({ tenant }))}.s`
}

/** 사용자 상태가 들어갔는지 보는 자식 — 사용자 id 를 그린다(없으면 빈 글자). */
function UserProbe() {
  const { user } = useAuth()
  return <div data-testid="uid">{user?.id ?? ''}</div>
}

function mount() {
  render(
    <QueryClientProvider client={new QueryClient()}>
      <AuthProvider>
        <UserProbe />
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
    expect(prefetchSpy()).toHaveBeenCalledTimes(1)
    expect(prefetchSpy().mock.calls[0][1]).toEqual({ userId: 42, tenantId: 5 })
  })

  test('보관 테넌트 없음: 부르지 않는다', async () => {
    setup({ token: 'opaque-token' })
    mount()
    await flush()
    expect(usersApi.getMe).toHaveBeenCalled()
    expect(prefetchSpy()).not.toHaveBeenCalled()
  })

  test('refresh 실패: 부르지 않는다', async () => {
    setup({ token: 'x', stored: 5 })
    vi.mocked(authApi.refresh).mockRejectedValue(Object.assign(new Error('401'), { response: { status: 401 } }))
    mount()
    await flush()
    expect(prefetchSpy()).not.toHaveBeenCalled()
  })

  test('users/me 실패: 부르지 않는다', async () => {
    setup({ token: jwtWithTenant(5), stored: 5 })
    vi.mocked(usersApi.getMe).mockRejectedValue(new Error('500'))
    mount()
    await flush()
    expect(prefetchSpy()).not.toHaveBeenCalled()
  })

  test('토큰 테넌트가 다르고 목록에 있음: 이어 갈 테넌트 id 로 부른다', async () => {
    setup({ token: jwtWithTenant(9), stored: 5 })
    vi.mocked(authApi.memberships).mockResolvedValue({ data: [{ tenantId: 9, name: 'n', slug: 'n' }] } as never)
    mount()
    await flush()
    expect(prefetchSpy()).toHaveBeenCalledTimes(1)
    expect(prefetchSpy().mock.calls[0][1]).toEqual({ userId: 42, tenantId: 9 })
  })

  test('목록에 없음(워크스페이스 선택 경로): 부르지 않는다', async () => {
    setup({ token: jwtWithTenant(9), stored: 5 })
    vi.mocked(authApi.memberships).mockResolvedValue({
      data: [{ tenantId: 1, name: 'a', slug: 'a' }, { tenantId: 2, name: 'b', slug: 'b' }],
    } as never)
    mount()
    await flush()
    expect(prefetchSpy()).not.toHaveBeenCalled()
  })
})

describe('첫 마운트 전 미리 요청 기다림 (WP-3236)', () => {
  /** 가짜 타이머를 ms 만큼 흘리고 그 사이 마이크로태스크·상태 갱신을 모두 처리한다. */
  async function advance(ms: number) {
    await act(async () => {
      await vi.advanceTimersByTimeAsync(ms)
    })
  }

  beforeEach(() => {
    vi.useFakeTimers({ shouldAdvanceTime: false })
  })
  afterEach(() => {
    vi.useRealTimers()
    // mockReturnValue 는 clearAllMocks 로 안 지워진다 — 다음 테스트로 반환값이 새지 않게 비운다.
    prefetchSpy().mockReset()
  })

  test('미리 요청이 끝나기 전에는 사용자 상태를 넣지 않고 끝나면 넣는다', async () => {
    let finish!: () => void
    prefetchSpy().mockReturnValue(new Promise<void>((resolve) => { finish = resolve }))
    setup({ token: jwtWithTenant(5), stored: 5 })
    mount()
    await advance(100)
    expect(prefetchSpy()).toHaveBeenCalledTimes(1)
    expect(screen.getByTestId('uid').textContent).toBe('')
    finish()
    await advance(0)
    expect(screen.getByTestId('uid').textContent).toBe('42')
  })

  test('상한(600ms)이 지나면 미리 요청이 끝나지 않아도 넣는다', async () => {
    prefetchSpy().mockReturnValue(new Promise<void>(() => {}))
    setup({ token: jwtWithTenant(5), stored: 5 })
    mount()
    await advance(599)
    expect(screen.getByTestId('uid').textContent).toBe('')
    await advance(1)
    expect(screen.getByTestId('uid').textContent).toBe('42')
  })

  test('미리 요청을 보내지 않으면(undefined) 기다리지 않는다', async () => {
    prefetchSpy().mockReturnValue(undefined)
    setup({ token: jwtWithTenant(5), stored: 5 })
    mount()
    // 타이머는 흘리지 않고 마이크로태스크만 비운다 — 0ms 양보(setTimeout)가 끼어 있으면 여기서 아직 비어 있다.
    await act(async () => {
      for (let i = 0; i < 50; i++) await Promise.resolve()
    })
    expect(screen.getByTestId('uid').textContent).toBe('42')
  })
  test('미리 요청이 이미 reject 돼도 처리 안 된 reject 가 생기지 않고 사용자 상태를 넣는다 (WP-3236 리뷰 후속)', async () => {
    const unhandled: unknown[] = []
    const onUnhandled = (reason: unknown) => { unhandled.push(reason) }
    process.on('unhandledRejection', onUnhandled)
    try {
      prefetchMock.plainImpl = () => Promise.reject(new Error('미리 요청 실패'))
      // 가짜 타이머는 0ms 양보가 같은 작업 안에서 끝나 처리 안 된 reject 판정이 가려진다 — 실제 타이머로 돌린다.
      vi.useRealTimers()
      setup({ token: jwtWithTenant(5), stored: 5 })
      mount()
      await vi.waitFor(() => expect(screen.getByTestId('uid').textContent).toBe('42'))
      await new Promise((resolve) => setTimeout(resolve, 20))
      expect(unhandled).toEqual([])
    } finally {
      prefetchMock.plainImpl = undefined
      process.off('unhandledRejection', onUnhandled)
    }
  })

  test('미리 요청이 동기로 던져도 세션을 지우지 않고 사용자 상태를 넣는다', async () => {
    prefetchSpy().mockImplementation(() => {
      throw new Error('저장된 보기 깨짐')
    })
    setup({ token: jwtWithTenant(5), stored: 5 })
    mount()
    await advance(0)
    expect(screen.getByTestId('uid').textContent).toBe('42')
    expect(localStorage.getItem(AUTH_FLAG_KEY)).toBe('true')
  })

  test('미리 요청 promise 가 reject 해도 사용자 상태를 넣는다', async () => {
    prefetchSpy().mockReturnValue(Promise.reject(new Error('정리 실패')))
    setup({ token: jwtWithTenant(5), stored: 5 })
    mount()
    await advance(0)
    expect(screen.getByTestId('uid').textContent).toBe('42')
    expect(localStorage.getItem(AUTH_FLAG_KEY)).toBe('true')
  })
})
