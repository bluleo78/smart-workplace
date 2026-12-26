/**
 * 로그아웃·로그인 때 업로드 큐를 토큰보다 먼저 끊는지 (WP-1534).
 *
 * 로그아웃은 푸시 정리(최대 3초)·서버 로그아웃을 기다린 뒤 토큰을 비우고, 로그인은 새 토큰을 깐 뒤에야 user 가 다시 그려진다.
 * user id effect 만으로 큐를 끊으면 그 틈에 남은 파일이 빈 토큰이나 다음 사용자의 토큰으로 나간다. 그래서 AuthProvider 가
 * 토큰을 건드리기 전에 신원 바뀜을 알리고, DriveUploadProvider 가 그 자리에서 끊는지를 본다.
 * 네트워크는 vi.mock 으로 끊어 기다리는 시점을 테스트가 쥔다(푸시 정리를 붙잡아 「아직 토큰이 있을 때」를 만든다).
 */
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, render } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'

import { authApi } from '@/api/auth'
import { getAccessToken, setAccessToken } from '@/api/client'
import { usersApi } from '@/api/users'
import { type DriveUploadContextValue, useDriveUpload } from '@/components/drive/upload/driveUploadContext'
import { DriveUploadProvider } from '@/components/drive/upload/DriveUploadProvider'
import type { AuthContextValue } from '@/hooks/auth-context-value'
import { useAuth } from '@/hooks/useAuth'
import { onIdentityChange } from '@/lib/auth/identityChange'
import { issueBodyDraftKey, readIssueBodyDraft, writeIssueBodyDraftEntries } from '@/lib/issueBodyDraft'
import { channelMessageDraftKey, newCommentDraftKey, readCommentDrafts, writeCommentDrafts } from '@/lib/issueCommentDraft'
import { beginPushLogout } from '@/lib/push/subscription'
import { files } from '@/pages/drive/uploadTestUtils'
import { gate } from '@/test/loadErrorRetry'

import { AuthProvider } from './AuthContext'

vi.mock('@/api/auth', () => ({
  authApi: { login: vi.fn(), logout: vi.fn(), refresh: vi.fn(), memberships: vi.fn(), selectTenant: vi.fn(), signup: vi.fn() },
}))
vi.mock('@/api/users', () => ({ usersApi: { getMe: vi.fn() } }))
vi.mock('@/lib/push/subscription', () => ({ beginPushLogout: vi.fn() }))

const ROOT = { kind: 'space' as const, sid: 1, folderId: 1 }

async function flush() {
  await act(async () => {
    for (let i = 0; i < 10; i++) await Promise.resolve()
  })
}

function setup() {
  const signals: AbortSignal[] = []
  // 업로드는 끝나지 않는다 — 끊겼는지(signal)만 본다.
  const upload = vi.fn((_r: unknown, _f: unknown, _file: File, signal: AbortSignal) => {
    signals.push(signal)
    return new Promise(() => {})
  })
  const queue: { current: DriveUploadContextValue | null } = { current: null }
  const auth: { current: AuthContextValue | null } = { current: null }
  function Probe() {
    queue.current = useDriveUpload()
    auth.current = useAuth()
    return null
  }
  render(
    <QueryClientProvider client={new QueryClient()}>
      <AuthProvider>
        <DriveUploadProvider upload={upload as never} resolveFolder={async () => 1}>
          <Probe />
        </DriveUploadProvider>
      </AuthProvider>
    </QueryClientProvider>,
  )
  return { signals, queue, auth }
}

/** 푸시 정리를 가짜로 둔다 — cleared 가 끝나는 때와 end() 가 돌려줄 endpoint 를 테스트가 정한다 (WP-3461). */
function fakePushLogout(cleared: Promise<void> = Promise.resolve(), endpoint?: string) {
  const end = vi.fn(() => endpoint)
  vi.mocked(beginPushLogout).mockReturnValue({ cleared, end, finish: vi.fn() })
  return end
}

beforeEach(() => {
  localStorage.clear()
})
afterEach(() => {
  setAccessToken(null)
  vi.clearAllMocks()
})

describe('신원 바뀜에 업로드 큐 끊기 (WP-1534)', () => {
  test('로그아웃을 시작하면 토큰을 비우기 전에 업로드를 끊는다', async () => {
    const t = setup()
    await flush()
    setAccessToken('old-token')
    // 푸시 정리를 붙잡아 둔다 — 그동안 토큰은 아직 남아 있다.
    let releasePush!: () => void
    fakePushLogout(new Promise<void>((r) => (releasePush = r)))
    vi.mocked(authApi.logout).mockResolvedValue(undefined as never)
    act(() => {
      t.queue.current!.start(files(2), ROOT)
    })
    await flush()
    expect(t.signals).toHaveLength(1)

    let done!: Promise<void>
    act(() => {
      done = t.auth.current!.logout()
    })
    // 로그아웃이 아직 기다리는 중(토큰 그대로)인데 업로드는 이미 끊겼다.
    expect(getAccessToken()).toBe('old-token')
    expect(t.signals[0].aborted).toBe(true)
    await flush()
    expect(t.queue.current!.batch).toBeNull()
    // 대기 중이던 두 번째 파일이 나가지 않는다.
    expect(t.signals).toHaveLength(1)

    releasePush()
    await act(async () => {
      await done
    })
    expect(getAccessToken()).toBeNull()
    expect(t.signals).toHaveLength(1)
  })

  test('로그인은 새 토큰을 깔기 전에 이전 큐를 끊는다', async () => {
    const t = setup()
    await flush()
    setAccessToken('old-token')
    act(() => {
      t.queue.current!.start(files(1), ROOT)
    })
    await flush()
    // 알림 순간의 토큰을 적어 둔다 — 아직 이전 토큰이어야 한다.
    const seen: Array<string | null> = []
    const off = onIdentityChange(() => seen.push(getAccessToken()))
    vi.mocked(authApi.login).mockResolvedValue({
      data: { accessToken: 'new-token', memberships: [{ tenantId: 1, tenantName: '회사', tenantSlug: 'co' }] },
    } as never)
    vi.mocked(usersApi.getMe).mockResolvedValue({
      data: { id: 2, username: 'bob', email: null, name: '밥', isActive: true, createdAt: '2026-01-01T00:00:00Z', kind: 'HUMAN', aiAvailable: true, hasPassword: true, roles: [] },
    } as never)
    try {
      await act(async () => {
        await t.auth.current!.login({ username: 'bob', password: 'pw' })
      })
      expect(seen).toEqual(['old-token'])
      expect(t.signals[0].aborted).toBe(true)
      expect(getAccessToken()).toBe('new-token')
      expect(t.queue.current!.batch).toBeNull()
    } finally {
      off()
    }
  })
})

// WP-410 — 로그아웃 순서·3초 대기 상한(e2e notification-settings 에서 옮김). 경계값 자체는 lib/withTimeout.test.ts 가 본다.
describe('로그아웃 때 푸시 정리 (WP-410)', () => {
  test('이 기기 푸시 정리가 서버 로그아웃보다 먼저 끝난다', async () => {
    const t = setup()
    await flush()
    const order: string[] = []
    vi.mocked(beginPushLogout).mockImplementation(() => ({
      cleared: Promise.resolve().then(() => void order.push('unsubscribe')),
      end: () => {
        order.push('end')
        return undefined
      },
      // 그 사이 시작된 요청이 다음 사용자의 토큰으로 나가지 않게, 토큰을 비우기 전에 부른다 (WP-3461).
      finish: () => void order.push(`finish:${getAccessToken()}`),
    }))
    vi.mocked(authApi.logout).mockImplementation(async () => {
      order.push('logout')
      return undefined as never
    })
    const token = `h.${btoa(JSON.stringify({ sub: '7' }))}.s`
    setAccessToken(token)
    await act(async () => {
      await t.auth.current!.logout()
    })
    expect(order).toEqual(['unsubscribe', 'end', 'logout', `finish:${token}`])
    // user 를 아직 모르면 토큰의 사용자로 알린다 (WP-3461).
    expect(beginPushLogout).toHaveBeenCalledWith(7)
  })

  test('서버 로그아웃이 끝나지 않아도 저장 안 한 이슈 초안은 이미 지워져 있다 (WP-3461)', async () => {
    const t = setup()
    await flush()
    fakePushLogout()
    const key = issueBodyDraftKey({ userId: 7, tenantId: 1 }, 'WP', 1)
    writeIssueBodyDraftEntries(key, [{ text: '쓰던 본문' }])
    expect(readIssueBodyDraft(key)).toBe('쓰던 본문')
    const { promise, release } = gate()
    vi.mocked(authApi.logout).mockReturnValue(promise as never)
    let done!: Promise<void>
    act(() => {
      done = t.auth.current!.logout()
    })
    expect(readIssueBodyDraft(key)).toBeNull()
    release()
    await act(async () => {
      await done
    })
  })

  test('서버 로그아웃이 끝나지 않아도 쓰던 채널 글·코멘트 초안은 이미 지워져 있고, 기다리는 동안 쓴 것도 끝나면 지운다 (WP-3687)', async () => {
    const t = setup()
    await flush()
    fakePushLogout()
    const owner = { userId: 7, tenantId: 1 }
    const keys = [channelMessageDraftKey(owner, 3), newCommentDraftKey(owner, 'WP', 1)]
    for (const key of keys) writeCommentDrafts(key, [{ text: '쓰던 글', mentions: [] }])
    const stored = () => keys.map((key) => readCommentDrafts(key).length)
    expect(stored()).toEqual([1, 1])
    const { promise, release } = gate()
    vi.mocked(authApi.logout).mockReturnValue(promise as never)
    let done!: Promise<void>
    act(() => {
      done = t.auth.current!.logout()
    })
    expect(stored()).toEqual([0, 0])
    // 기다리는 동안 새로 뜬 칸이 쓴 초안 — 로그아웃이 끝날 때 한 번 더 지운다.
    writeCommentDrafts(keys[0], [{ text: '늦게 쓴 글', mentions: [] }])
    release()
    await act(async () => {
      await done
    })
    expect(stored()).toEqual([0, 0])
  })

  test('푸시 정리 요청이 멈춰도 3초 뒤 서버 로그아웃이 진행된다', async () => {
    const t = setup()
    await flush()
    setAccessToken('old-token')
    const end = fakePushLogout(new Promise<void>(() => {}), 'https://push.example.test/sub/1')
    const { promise: logoutHeld, release: releaseLogout } = gate()
    // 서버 로그아웃이 불린 그 순간까지 end() 가 몇 번 불렸는지 적어 둔다 (WP-3461).
    let endedAtLogout = -1
    vi.mocked(authApi.logout).mockImplementation(() => {
      endedAtLogout = end.mock.calls.length
      return logoutHeld as never
    })
    vi.useFakeTimers()
    try {
      let done!: Promise<void>
      act(() => {
        done = t.auth.current!.logout()
      })
      // 2999ms 까지는 멈춘 정리를 기다린다 — 서버 로그아웃은 아직 나가지 않는다.
      await act(async () => {
        await vi.advanceTimersByTimeAsync(2999)
      })
      expect(authApi.logout).not.toHaveBeenCalled()
      await act(async () => {
        await vi.advanceTimersByTimeAsync(1)
      })
      expect(authApi.logout).toHaveBeenCalledTimes(1)
      // 기다리기를 그만두면 서버 로그아웃 전에 나가 있는 요청을 끊고, 찾아 둔 endpoint 를 함께 보낸다 (WP-3461).
      expect(endedAtLogout).toBe(1)
      expect(authApi.logout).toHaveBeenCalledWith('https://push.example.test/sub/1')
      releaseLogout()
      await act(async () => {
        await done
      })
      expect(getAccessToken()).toBeNull()
      expect(end).toHaveBeenCalledTimes(1)
    } finally {
      vi.useRealTimers()
    }
  })
})
