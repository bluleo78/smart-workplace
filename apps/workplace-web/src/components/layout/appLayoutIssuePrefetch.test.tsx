// 첫 주소가 이슈 상세일 때 셸이 상세 데이터를 미리 요청하는지(WP-2074).
import { screen, waitFor } from '@testing-library/react'
import { delay, http, HttpResponse } from 'msw'
import { act, lazy, Suspense, useEffect, useState } from 'react'
import { Link, Route, Routes } from 'react-router-dom'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import { DriveUploadProvider } from '@/components/drive/upload/DriveUploadProvider'
import { AppLayout } from '@/components/layout/AppLayout'
import { aiTasksKeys } from '@/hooks/queries/useAiTasks'
import { useIssue } from '@/hooks/queries/useIssue'
import { issueKeys } from '@/hooks/queries/useIssues'
import { resetInitialIssuePrefetchForTest, startInitialIssuePrefetch } from '@/hooks/useInitialIssuePrefetch'
import { savePendingPushTarget } from '@/lib/push/openTarget'
import { aiTaskParams } from '@/pages/me/aiTasks/aiTaskParams'
import { shellHandlers } from '@/test/msw/baseHandlers'
import { server } from '@/test/msw/server'
import { renderScreen } from '@/test/renderScreen'

import { createIssue, createIssueDetail } from '../../../e2e/factories/issue.factory'

// 앱 진입 푸시 재등록(syncPushOnLogin)만 호출 횟수를 셀 수 있게 바꾼다 — 나머지 푸시 도우미는 실제 그대로.
const syncPushOnLogin = vi.hoisted(() => vi.fn(() => Promise.resolve()))
vi.mock('@/lib/push/subscription', async importOriginal => ({
  ...(await importOriginal<typeof import('@/lib/push/subscription')>()),
  syncPushOnLogin,
}))

// 끝나지 않는 lazy 페이지 — 페이지 청크가 걸린 상태.
const Never = lazy(() => new Promise<never>(() => {}))

// 오류 화면을 한 번이라도 화면에 올렸는지 — 잠깐 비쳤다 사라지는 오류도 잡는다(커밋되면 effect 가 돈다).
let sawError = false

function ErrorView() {
  // 렌더 중에 바깥 변수를 바꾸지 않도록 커밋 뒤에 적는다.
  useEffect(() => {
    sawError = true
  }, [])
  return <div>load-error</div>
}

// 실제 상세 페이지 대신 useIssue 로 제목만 보여 주는 작은 페이지.
function TitlePage() {
  const { data, isError } = useIssue('WP', 7)
  if (isError) return <ErrorView />
  return <div>{data?.summary.title ?? 'loading'}</div>
}

// 페이지가 미리 요청이 끝난 뒤에 그려지는 실제 순서를 흉내 낸다 — showPage() 를 부르기 전까지는 청크가 걸린 것처럼 아무것도 그리지 않는다.
let showPage: () => void = () => {}
function LatePage() {
  const [ready, setReady] = useState(false)
  // 렌더 중에 바깥 변수를 바꾸지 않도록 마운트 뒤에 연결한다.
  useEffect(() => {
    showPage = () => setReady(true)
  }, [])
  return ready ? <TitlePage /> : null
}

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

const detail = createIssueDetail({ summary: createIssue({ projectKey: 'WP', number: 7, title: '미리 받은 이슈' }) })

// 상세 조회 핸들러와 요청 수 — statuses 의 n 번째 값이 n 번째 요청의 실패 상태다(없거나 다 쓰면 성공). waitMs 만큼 늦게 답한다.
function detailApi(statuses: number[] = [], waitMs = 0) {
  const counter = { calls: 0 }
  const handlers = [
    http.get('/api/v1/projects/WP/issues/7', async () => {
      const status = statuses[counter.calls]
      counter.calls += 1
      if (waitMs) await delay(waitMs)
      return status ? new HttpResponse(null, { status }) : HttpResponse.json(detail)
    }),
    ...shellHandlers,
  ]
  return { counter, handlers }
}

// 미리 요청이 끝나 응답(또는 오류)이 캐시에 들어갈 틈을 준 뒤 페이지를 그린다.
async function showPageAfterPrefetch() {
  await new Promise(r => setTimeout(r, 50))
  act(() => showPage())
}

describe('AppLayout 이슈 상세 미리 요청 (WP-2074)', () => {
  beforeEach(() => {
    resetInitialIssuePrefetchForTest()
    sawError = false
  })

  it('첫 주소가 이슈 상세면 페이지 청크를 기다리지 않고 상세를 한 번 요청한다', async () => {
    const { counter, handlers } = detailApi()
    renderScreen(shell(Never), { path: '/projects/WP/issues/7', handlers })
    await waitFor(() => expect(counter.calls).toBe(1))
  })

  it('appLayout_skipsPrefetchWhenAlreadyStarted', async () => {
    // 토큰 직후 경로(AuthContext)가 이미 요청했다면 셸 훅은 다시 요청하지 않는다.
    // 핸들러를 먼저 등록하고, 렌더에 쓴 QueryClient 로 먼저 한 번 부른 뒤 셸을 띄운다.
    const { counter, handlers } = detailApi()
    server.use(...handlers)
    const early = renderScreen(<div />, { path: '/projects/WP/issues/7' })
    startInitialIssuePrefetch(early.queryClient)
    await waitFor(() => expect(counter.calls).toBe(1))
    early.unmount()
    renderScreen(shell(Never), { path: '/projects/WP/issues/7', handlers })
    expect((await screen.findAllByRole('navigation')).length).toBeGreaterThan(0)
    await new Promise(r => setTimeout(r, 50))
    expect(counter.calls).toBe(1)
  })

  it('appLayout_firstCallOffDetailConsumesPrefetch', async () => {
    // 처음 열린 주소가 이슈 상세가 아니면 그 첫 호출이 「첫 진입」을 소비한다 — 나중에 상세로 옮겨 가도 미리 요청하지 않는다.
    const { counter, handlers } = detailApi()
    function ToDetail() {
      return <Link to="/projects/WP/issues/7">go-detail</Link>
    }
    const { user } = renderScreen(shell(ToDetail), { path: '/projects/WP', handlers })
    await user.click(await screen.findByText('go-detail'))
    await new Promise(r => setTimeout(r, 50))
    expect(window.location.pathname).toBe('/projects/WP/issues/7')
    expect(counter.calls).toBe(0)
  })

  it('셸이 다시 마운트돼도 다시 요청하지 않는다', async () => {
    const { counter, handlers } = detailApi()
    const opts = { path: '/projects/WP/issues/7', handlers }
    const first = renderScreen(shell(Never), opts)
    await waitFor(() => expect(counter.calls).toBe(1))
    first.unmount()
    renderScreen(shell(Never), opts)
    await new Promise(r => setTimeout(r, 50))
    expect(counter.calls).toBe(1)
  })

  it('이슈 상세가 아닌 주소는 요청하지 않는다', async () => {
    const { counter, handlers } = detailApi()
    renderScreen(shell(Never), { path: '/projects/WP', handlers })
    expect((await screen.findAllByRole('navigation')).length).toBeGreaterThan(0)
    await new Promise(r => setTimeout(r, 50))
    expect(counter.calls).toBe(0)
  })

  it('미리 요청이 끝난 뒤 페이지가 useIssue 로 그려져도 다시 요청하지 않는다', async () => {
    const { counter, handlers } = detailApi()
    renderScreen(shell(LatePage), { path: '/projects/WP/issues/7', handlers })
    await waitFor(() => expect(counter.calls).toBe(1))
    // staleTime 안이라 페이지는 다시 요청하지 않고 캐시를 쓴다.
    await showPageAfterPrefetch()
    expect(await screen.findByText('미리 받은 이슈')).toBeTruthy()
    expect(counter.calls).toBe(1)
  })

  it('미리 요청이 실패로 끝난 뒤 페이지가 그려지면 오류 화면을 먼저 비추지 않고 새로 요청한다', async () => {
    const { counter, handlers } = detailApi([500])
    const { queryClient } = renderScreen(shell(LatePage), { path: '/projects/WP/issues/7', handlers })
    await waitFor(() => expect(counter.calls).toBe(1))
    // 미리 요청이 실패로 끝나면(테스트 QueryClient 는 재시도 끔) 아무도 보기 전이라 실패 캐시가 지워진다.
    await waitFor(() => expect(queryClient.getQueryState(issueKeys.detail('WP', 7))).toBeUndefined())
    await showPageAfterPrefetch()
    expect(await screen.findByText('미리 받은 이슈')).toBeTruthy()
    expect(counter.calls).toBe(2)
    expect(sawError).toBe(false)
  })

  it('페이지가 진행 중인 미리 요청에 붙어도 일시 5xx 는 전역 정책대로 재시도한다', async () => {
    // 첫 요청은 늦게 500 — 그 사이 페이지(청크)가 먼저 와서 진행 중인 미리 요청에 붙는다.
    const { counter, handlers } = detailApi([500], 150)
    renderScreen(shell(LatePage), { path: '/projects/WP/issues/7', handlers, queryRetry: 1 })
    await waitFor(() => expect(counter.calls).toBe(1))
    act(() => showPage())
    expect(await screen.findByText('미리 받은 이슈')).toBeTruthy()
    expect(counter.calls).toBe(2)
    expect(sawError).toBe(false)
  })

  it('없는 이슈(404)는 페이지가 오류 화면을 낸다', async () => {
    const { handlers } = detailApi([404, 404])
    renderScreen(shell(LatePage), { path: '/projects/WP/issues/7', handlers })
    await showPageAfterPrefetch()
    expect(await screen.findByText('load-error')).toBeTruthy()
  })
})

// 목록(/me/ai-tasks)·건수(/me/ai-tasks/counts) 조회 핸들러와 요청 수(WP-3218).
function aiTasksApi() {
  const calls = { list: 0, counts: 0 }
  const handlers = [
    http.get('/api/v1/me/ai-tasks', () => {
      calls.list += 1
      return HttpResponse.json({ items: [], nextCursor: null })
    }),
    http.get('/api/v1/me/ai-tasks/counts', () => {
      calls.counts += 1
      return HttpResponse.json({})
    }),
    ...shellHandlers,
  ]
  return { calls, handlers }
}

describe('AppLayout AI 위임 작업 목록·건수 미리 요청 (WP-3218)', () => {
  beforeEach(() => {
    resetInitialIssuePrefetchForTest()
  })

  it('인증 직후 경로가 돌지 않은 채 셸이 /me/ai-tasks 에서 뜨면 목록·건수를 각각 한 번 요청한다', async () => {
    // 목록(/me/ai-tasks)과 건수(/me/ai-tasks/counts)를 따로 센다 — 페이지 청크(Never)가 걸려 있어도 셸 폴백이 요청해야 한다.
    const { calls, handlers } = aiTasksApi()
    const { queryClient } = renderScreen(shell(Never), { path: '/me/ai-tasks', handlers })
    // 두 쿼리가 success 가 될 때까지 결정적으로 기다린 뒤 요청 수를 본다(고정 대기 없이).
    await vi.waitFor(() => {
      expect(queryClient.getQueryCache().findAll({ queryKey: ['ai-tasks', 'list'] })[0]?.state.status).toBe('success')
      expect(queryClient.getQueryCache().findAll({ queryKey: ['ai-tasks', 'counts'] })[0]?.state.status).toBe('success')
    })
    expect(calls).toEqual({ list: 1, counts: 1 })
  })

  it('대기 푸시 목적지가 있으면 목록·건수를 미리 요청하지 않는다', async () => {
    // 셸이 곧 푸시 목적지로 가므로 /me/ai-tasks 요청은 낭비다. 다른 테넌트 목적지는 이동 대신 전환(소속 확인)이라 주소가 /me/ai-tasks 로 남는다 —
    // 대기 목적지 검사를 지우면 현재 주소만 보고 요청해 이 시험이 실패한다(채팅으로 이동하는 경우는 주소가 바뀌어도 검사 삭제를 못 잡는다).
    const { calls, handlers } = aiTasksApi()
    let membershipsAsked = false
    handlers.push(
      http.get('/api/v1/auth/memberships', () => {
        membershipsAsked = true
        return HttpResponse.json([])
      }),
    )
    sessionStorage.clear()
    savePendingPushTarget({ tenantId: 2, url: '/chat/channels/5' })
    renderScreen(shell(Never), { path: '/me/ai-tasks', handlers })
    await waitFor(() => expect(membershipsAsked).toBe(true))
    expect(calls).toEqual({ list: 0, counts: 0 })
  })

  it('셸 주소가 / 이고 같은 테넌트 대기 목적지가 /me/ai-tasks?state=BLOCKED 면 그 필터로 목록·건수를 각각 한 번 요청한다', async () => {
    const { calls, handlers } = aiTasksApi()
    sessionStorage.clear()
    savePendingPushTarget({ tenantId: 1, url: '/me/ai-tasks?state=BLOCKED' })
    const { queryClient } = renderScreen(shell(Never), { path: '/', handlers })
    const p = aiTaskParams(new URLSearchParams('state=BLOCKED'))
    await vi.waitFor(() => {
      expect(queryClient.getQueryState(aiTasksKeys.list(p.list))?.status).toBe('success')
      expect(queryClient.getQueryState(aiTasksKeys.counts(p.counts))?.status).toBe('success')
    })
    expect(calls).toEqual({ list: 1, counts: 1 })
  })
})

describe('AppLayout 앱 진입 푸시 재등록', () => {
  beforeEach(() => {
    resetInitialIssuePrefetchForTest()
    syncPushOnLogin.mockClear()
  })

  it('셸이 뜨면 이 기기 푸시 구독을 서버에 한 번 재등록한다', async () => {
    renderScreen(shell(Never), { path: '/projects/WP', handlers: shellHandlers })
    expect((await screen.findAllByRole('navigation')).length).toBeGreaterThan(0)
    await waitFor(() => expect(syncPushOnLogin).toHaveBeenCalledTimes(1))
  })
})

describe('AppLayout 대기 푸시 목적지 미리 요청 (WP-2116)', () => {
  beforeEach(() => {
    resetInitialIssuePrefetchForTest()
    sessionStorage.clear()
  })

  it('/ 에서 셸이 뜨고 같은 테넌트 대기 목적지가 상세면 그 상세를 미리 요청한다', async () => {
    const { counter, handlers } = detailApi()
    savePendingPushTarget({ tenantId: 1, url: '/projects/WP/issues/7?tab=x' })
    renderScreen(shell(Never), { path: '/', handlers })
    await waitFor(() => expect(counter.calls).toBe(1))
  })

  it('다른 테넌트 대기 목적지면 미리 요청하지 않는다', async () => {
    const { counter, handlers } = detailApi()
    // 다른 테넌트 목적지는 AppLayout 이 소속 확인(memberships)을 부른다 — 소속 없음으로 답해 홈으로 돌려보낸다.
    let membershipsAsked = false
    handlers.push(
      http.get('/api/v1/auth/memberships', () => {
        membershipsAsked = true
        return HttpResponse.json([])
      }),
    )
    savePendingPushTarget({ tenantId: 2, url: '/projects/WP/issues/7' })
    renderScreen(shell(Never), { path: '/', handlers })
    // 고정 시간 대신 대기 목적지 처리(소속 확인)가 끝난 것을 기다린 뒤 상세 요청이 없음을 본다.
    await waitFor(() => expect(membershipsAsked).toBe(true))
    expect(counter.calls).toBe(0)
  })

  it('상세가 아닌 대기 목적지면 미리 요청하지 않는다', async () => {
    const { counter, handlers } = detailApi()
    savePendingPushTarget({ tenantId: 1, url: '/chat/channels/5' })
    const { location } = renderScreen(shell(Never), { path: '/', handlers })
    // 고정 시간 대신 대기 목적지로 이동한 것(셸 첫 미리 요청 기회가 지나간 뒤)을 기다린 뒤 상세 요청이 없음을 본다.
    await waitFor(() => expect(location()).toBe('/chat/channels/5'))
    expect(counter.calls).toBe(0)
  })
})
