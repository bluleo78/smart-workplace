// 설정 › 워크스페이스 관리 › 에이전트 › 설정 탭(/settings/agents/settings) — 「AI 비서 웹 검색」 절이 「AI 정책」 화면에서 옮겨 온 자리의 페이지 테스트(WP-3397).
// renderPage 를 쓰는 이유: 라우트 가드(AdminRoute)·옛 주소 리다이렉트·탭 주소까지 실제 앱 그대로 지나야 「어디에 보이고 어디서 API 를 부르지 않는지」가 판정된다.
// 절 자체의 로딩·실패·저장 동작은 workspaceAiSettings.test.tsx 가 본다 — renderPage 를 쓰는 파일은 커밋 훅이 건너뛰므로, 합치면 절 테스트까지 커밋 때 돌지 않는다.
import { screen, waitFor } from '@testing-library/react'
import { http, HttpResponse } from 'msw'
import { beforeEach, expect, test } from 'vitest'

import { agentRuntimeApi } from '@/test/kits/admin/agentRuntime'
import { helpBundleHandlers } from '@/test/kits/help/helpBundleKit'
import { MOCK_ADMIN_ROLE, MOCK_USER_ROLE } from '@/test/msw/baseHandlers'
import { myPermissionsHandler } from '@/test/msw/myPermissionsHandler'
import { server } from '@/test/msw/server'
import { PAGE_LOAD_TIMEOUT, renderPage } from '@/test/renderPage'

import { createUser } from '../../../e2e/factories/auth.factory'

const ADMIN = { user: createUser({ aiAvailable: false }), roles: [MOCK_ADMIN_ROLE, MOCK_USER_ROLE] }

/** 웹 검색 설정 조회 — 저장된 값 allowed 를 돌려주고 GET 횟수를 센다. */
function settingsApi(allowed: boolean) {
  let gets = 0
  const handler = http.get('/api/v1/admin/workspace-ai-settings', () => {
    gets += 1
    return HttpResponse.json({ webSearchAllowed: allowed })
  })
  return { handler, gets: () => gets }
}

/** 에이전트 화면이 함께 부르는 API — 설정 조회 핸들러에 덧붙여 쓴다. */
function screenHandlers() {
  return [
    http.get('/api/v1/admin/agents', () => HttpResponse.json([])),
    http.get('/api/v1/admin/workspace-assistant', () => HttpResponse.json({ assigned: false })),
    ...agentRuntimeApi().handlers,
  ]
}

beforeEach(() => {
  // 에이전트 화면은 AI 화면 참고를 만들려고 도움말 묶음을 받는다(WP-1507).
  server.use(...helpBundleHandlers())
})

test.each(['/settings/ai-policy', '/settings/ai-policy/'])('관리자가 옛 주소 %s 를 열면 설정 탭으로 옮겨 간다', async (path) => {
  const api = settingsApi(false)
  const { location } = renderPage(path, { ...ADMIN, handlers: [api.handler, ...screenHandlers()] })
  expect(await screen.findByRole('switch', { name: '웹 검색 허용' }, { timeout: PAGE_LOAD_TIMEOUT })).toBeInTheDocument()
  expect(screen.getByRole('heading', { name: '에이전트' })).toBeInTheDocument()
  expect(location()).toBe('/settings/agents/settings')
})

test.each(['/settings/agents/settings', '/settings/ai-policy'])('구성원이 %s 를 열면 설정 API 를 부르지 않는다', async (path) => {
  const api = settingsApi(true)
  renderPage(path, { handlers: [myPermissionsHandler(['user:read', 'audit:read']), api.handler] })
  expect(await screen.findByText('권한 없음', {}, { timeout: PAGE_LOAD_TIMEOUT })).toBeInTheDocument()
  expect(screen.getByText('ADMIN 역할 필요')).toBeInTheDocument()
  expect(screen.queryByTestId('workspace-ai-settings')).not.toBeInTheDocument()
  expect(api.gets()).toBe(0)
})

test.each(['/settings/agents', '/settings/agents/locations', '/settings/agents/accounts'])(
  '%s 에는 AI 비서 웹 검색 절이 없고 설정 API 도 부르지 않는다',
  async (path) => {
    const api = settingsApi(true)
    const { queryClient } = renderPage(path, { ...ADMIN, handlers: [api.handler, ...screenHandlers()] })
    expect(await screen.findByRole('tablist', { name: '에이전트 화면' }, { timeout: PAGE_LOAD_TIMEOUT })).toBeInTheDocument()
    await waitFor(() => expect(queryClient.isFetching()).toBe(0))
    expect(screen.queryByTestId('workspace-ai-settings')).not.toBeInTheDocument()
    expect(api.gets()).toBe(0)
  },
)
