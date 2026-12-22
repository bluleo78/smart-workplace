// 첫 주소가 홈(/)일 때 레이아웃·알림 목록 첫 쪽을 users/me 와 나란히 미리 요청하는지(WP-3220).
import { screen, waitFor } from '@testing-library/react'
import { http, HttpResponse } from 'msw'
import { lazy, Suspense } from 'react'
import { Route, Routes } from 'react-router-dom'
import { beforeEach, describe, expect, it } from 'vitest'

import { DriveUploadProvider } from '@/components/drive/upload/DriveUploadProvider'
import { AppLayout } from '@/components/layout/AppLayout'
import { resetInitialHomePrefetchForTest } from '@/hooks/useInitialHomePrefetch'
import { writeActiveTenant } from '@/lib/activeTenant'
import { savePendingPushTarget } from '@/lib/push/openTarget'
import { layout, notification } from '@/test/kits/home/dashboardKit-b1'
import { shellHandlers } from '@/test/msw/baseHandlers'
import { PAGE_LOAD_TIMEOUT, renderPage } from '@/test/renderPage'
import { renderScreen } from '@/test/renderScreen'

// 끝나지 않는 lazy 페이지 — 페이지 청크가 걸린 상태.
const Never = lazy(() => new Promise<never>(() => {}))

function shell(Page: React.ComponentType) {
  return (
    <DriveUploadProvider>
      <Suspense fallback={<div>outer-fallback</div>}>
        <Routes>
          <Route element={<AppLayout />}>
            <Route path="*" element={<Page />} />
          </Route>
        </Routes>
      </Suspense>
    </DriveUploadProvider>
  )
}

/** 레이아웃·알림 목록(첫 쪽: limit=20, offset=0) 요청 수를 세는 핸들러 — 알림 위젯 하나짜리 레이아웃과 알림 한 건으로 답한다. */
function homeApi() {
  const counts = { layout: 0, list: 0 }
  const handlers = [
    http.get('/api/v1/me/dashboard', () => {
      counts.layout += 1
      return HttpResponse.json(layout(['notifications']))
    }),
    http.get('/api/v1/notifications', ({ request }) => {
      const q = new URL(request.url).searchParams
      if (q.get('limit') === '20' && q.get('offset') === '0') counts.list += 1
      return HttpResponse.json([notification({ issueTitle: '미리 받은 알림' })])
    }),
  ]
  return { counts, handlers }
}

/** users/me 를 풀어 줄 때까지 붙잡는 핸들러 — 셸이 뜨기 전(토큰 직후 경로만 돈 동안)의 요청을 본다. */
function holdMe() {
  let release: () => void = () => {}
  const gate = new Promise<void>(r => {
    release = r
  })
  let asked = false
  const handler = http.get('/api/v1/users/me', async () => {
    asked = true
    await gate
    return HttpResponse.json({ id: 1, username: 'u', name: '사용자', email: 'u@example.com', roles: [] })
  })
  return { handler, asked: () => asked, release: () => release() }
}

describe('홈 첫 진입 미리 요청 (WP-3220)', () => {
  beforeEach(() => {
    resetInitialHomePrefetchForTest()
    sessionStorage.clear()
    // 토큰 직후 경로(AuthContext)는 보관된 활성 테넌트가 있을 때만 미리 요청한다.
    writeActiveTenant({ tenantId: 1, name: 't', slug: 't' } as never)
  })

  it('홈 첫 진입은 users/me 응답 전에 레이아웃·알림 목록을 요청한다', async () => {
    const { counts, handlers } = homeApi()
    // users/me 는 풀어 줄 때까지 붙잡아 「그 동안」을 본다.
    const me = holdMe()
    renderPage('/', { handlers: [me.handler, ...handlers] })
    try {
      await waitFor(() => expect(me.asked()).toBe(true))
      await waitFor(() => expect(counts).toEqual({ layout: 1, list: 1 }))
    } finally {
      me.release()
    }
  })

  it('홈 첫 진입은 알림 목록을 한 번만 요청한다', async () => {
    const { counts, handlers } = homeApi()
    renderPage('/', { handlers })
    // 위젯 행 제목이 보이면 캐시로 그려진 것 — 위젯 type 은 components/home/widgets/registry 의 'notifications'.
    expect(await screen.findByText('미리 받은 알림', { exact: false }, { timeout: PAGE_LOAD_TIMEOUT })).toBeInTheDocument()
    await new Promise(r => setTimeout(r, 100))
    expect(counts).toEqual({ layout: 1, list: 1 })
  })

  it('appLayout_skipsHomePrefetchWithPendingPushTarget', async () => {
    // 알림 탭으로 로그인해 대기 푸시 목적지가 있으면 셸이 / 에서 떠도 곧 이동하므로 요청하지 않고 소비만 한다.
    const { counts, handlers } = homeApi()
    savePendingPushTarget({ tenantId: 1, url: '/chat/channels/5' })
    const { location } = renderScreen(shell(Never), { path: '/', handlers: [...handlers, ...shellHandlers] })
    await waitFor(() => expect(location()).toBe('/chat/channels/5'))
    expect(counts).toEqual({ layout: 0, list: 0 })
  })

  it('대기 푸시 목적지가 있으면 토큰 직후 경로도 미리 요청하지 않는다', async () => {
    // 실제 부팅(AuthContext 토큰 직후 경로)에서도 대기 목적지를 거르는지 — users/me 를 붙잡은 동안(셸이 뜨기 전) 요청 수를 본다.
    const { counts, handlers } = homeApi()
    savePendingPushTarget({ tenantId: 1, url: '/' })
    const me = holdMe()
    renderPage('/', { handlers: [me.handler, ...handlers] })
    try {
      await waitFor(() => expect(me.asked()).toBe(true))
      await new Promise(r => setTimeout(r, 100))
      expect(counts).toEqual({ layout: 0, list: 0 })
    } finally {
      me.release()
    }
  })

  it('이슈 상세 첫 진입은 홈 미리 요청을 하지 않는다', async () => {
    const { counts, handlers } = homeApi()
    renderPage('/projects/WP/issues/7', { handlers })
    expect((await screen.findAllByRole('navigation', {}, { timeout: PAGE_LOAD_TIMEOUT })).length).toBeGreaterThan(0)
    await new Promise(r => setTimeout(r, 100))
    expect(counts).toEqual({ layout: 0, list: 0 })
  })
})
