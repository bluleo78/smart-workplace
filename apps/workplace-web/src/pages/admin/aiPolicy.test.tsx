// 설정 › 워크스페이스 관리 › AI 정책(/settings/ai-policy) — 「AI 비서 웹 검색」 절이 에이전트 화면에서 옮겨 온 화면의 페이지 테스트(WP-3368).
// renderPage 를 쓰는 이유: 라우트 가드(AdminRoute)와 에이전트 화면의 탭 주소까지 실제 앱 그대로 지나야 「어디에 보이고 어디서 API 를 부르지 않는지」가 판정된다.
// 절 자체의 로딩·실패·저장 동작은 workspaceAiSettings.test.tsx 가 본다 — renderPage 를 쓰는 파일은 커밋 훅이 건너뛰므로, 합치면 절 테스트까지 커밋 때 돌지 않는다.
import { screen, waitFor } from '@testing-library/react'
import { http, HttpResponse } from 'msw'
import { beforeEach, describe, expect, test } from 'vitest'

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

test('관리자가 AI 정책을 열면 저장된 값(허용 안 함)으로 스위치가 꺼진 채 보인다', async () => {
  const api = settingsApi(false)
  renderPage('/settings/ai-policy', { ...ADMIN, handlers: [api.handler] })
  const toggle = await screen.findByRole('switch', { name: '웹 검색 허용' }, { timeout: PAGE_LOAD_TIMEOUT })
  expect(screen.getByRole('heading', { name: 'AI 정책' })).toBeInTheDocument()
  expect(toggle).toHaveAttribute('aria-checked', 'false')
})

test('구성원이 주소로 열면 설정 API 를 부르지 않는다', async () => {
  const api = settingsApi(true)
  renderPage('/settings/ai-policy', { handlers: [myPermissionsHandler(['user:read', 'audit:read']), api.handler] })
  expect(await screen.findByText('권한 없음', {}, { timeout: PAGE_LOAD_TIMEOUT })).toBeInTheDocument()
  expect(screen.getByText('ADMIN 역할 필요')).toBeInTheDocument()
  expect(screen.queryByTestId('workspace-ai-settings')).not.toBeInTheDocument()
  expect(api.gets()).toBe(0)
})

describe('에이전트 화면', () => {
  beforeEach(() => {
    // 에이전트 화면은 AI 화면 참고를 만들려고 도움말 묶음을 받는다(WP-1507).
    server.use(...helpBundleHandlers())
  })

  test.each(['/settings/agents', '/settings/agents/locations', '/settings/agents/accounts'])(
    '%s 에는 AI 비서 웹 검색 절이 없고 설정 API 도 부르지 않는다',
    async (path) => {
      const api = settingsApi(true)
      const { queryClient } = renderPage(path, {
        ...ADMIN,
        handlers: [
          api.handler,
          http.get('/api/v1/admin/agents', () => HttpResponse.json([])),
          http.get('/api/v1/admin/workspace-assistant', () => HttpResponse.json({ assigned: false })),
          ...agentRuntimeApi().handlers,
        ],
      })
      expect(await screen.findByRole('tablist', { name: '에이전트 화면' }, { timeout: PAGE_LOAD_TIMEOUT })).toBeInTheDocument()
      await waitFor(() => expect(queryClient.isFetching()).toBe(0))
      expect(screen.queryByTestId('workspace-ai-settings')).not.toBeInTheDocument()
      expect(api.gets()).toBe(0)
    },
  )
})
