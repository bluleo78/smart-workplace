// 설정 › 에이전트 › 설정 탭의 「AI 비서 웹 검색」 절(WorkspaceAiSettingsSection) — 화면 컴포넌트 테스트(WP-3175, 화면 이동 WP-3368·WP-3397).
// 관리자만 보이고(관리자 API 는 관리자 전용), 스위치를 끄면 { webSearchAllowed: false } 를 저장한다. 행이 없으면 허용(켜짐)이다.
import { screen, waitFor } from '@testing-library/react'
import { http, HttpResponse } from 'msw'
import { describe, expect, test } from 'vitest'

import { expectHelpTarget } from '@/test/kits/help/expectHelpTarget'
import { gate } from '@/test/loadErrorRetry'
import { shellHandlers } from '@/test/msw/baseHandlers'
import { renderScreen } from '@/test/renderScreen'

import { WorkspaceAiSettingsSection } from './components/WorkspaceAiSettingsSection'

const ADMIN = { isAdmin: true, hasRole: (r: string) => r === 'ADMIN' }

const serverError = () => HttpResponse.json({ message: 'Internal error' }, { status: 500 })

/** onGet(n): n 번째 GET 직전에 불리는 훅 — 500 응답을 돌려주거나(Response) 응답을 붙잡아 둔다(Promise). */
function api(opts: { allowed?: boolean; fail?: boolean; onGet?: (n: number) => Response | Promise<void> | void } = {}) {
  let allowed = opts.allowed ?? true
  const puts: unknown[] = []
  let gets = 0
  const handlers = [
    http.get('/api/v1/admin/workspace-ai-settings', async () => {
      gets += 1
      const held = opts.onGet?.(gets)
      if (held instanceof Response) return held
      if (held) await held
      return HttpResponse.json({ webSearchAllowed: allowed })
    }),
    http.put('/api/v1/admin/workspace-ai-settings', async ({ request }) => {
      puts.push(await request.json())
      if (opts.fail) return serverError()
      allowed = (puts[puts.length - 1] as { webSearchAllowed: boolean }).webSearchAllowed
      return HttpResponse.json({ webSearchAllowed: allowed })
    }),
    ...shellHandlers,
  ]
  return { handlers, puts, gets: () => gets }
}

describe('AI 비서 웹 검색 절 (WP-3175)', () => {
  test('관리자는 웹 검색 허용을 끌 수 있고 { webSearchAllowed: false } 를 저장한다', async () => {
    const a = api()
    const { user } = renderScreen(<WorkspaceAiSettingsSection />, { path: '/settings/agents/settings', handlers: a.handlers, auth: ADMIN })
    const section = await screen.findByTestId('workspace-ai-settings')
    expectHelpTarget(section, 'agents.settings.web-search')
    expect(section).toHaveTextContent('AI 비서 웹 검색')
    expect(section).toHaveTextContent('끄면 구성원이 AI 비서의 웹 검색을 켤 수 없습니다.')
    const toggle = await screen.findByRole('switch', { name: '웹 검색 허용' })
    expect(toggle).toHaveAttribute('aria-checked', 'true')
    await user.click(toggle)
    await waitFor(() => expect(a.puts).toEqual([{ webSearchAllowed: false }]))
    await waitFor(() => expect(toggle).toHaveAttribute('aria-checked', 'false'))
  })

  test('허용이 꺼져 있으면 스위치가 꺼진 채 보이고 켜면 true 를 저장한다', async () => {
    const a = api({ allowed: false })
    const { user } = renderScreen(<WorkspaceAiSettingsSection />, { path: '/settings/agents/settings', handlers: a.handlers, auth: ADMIN })
    const toggle = await screen.findByRole('switch', { name: '웹 검색 허용' })
    await waitFor(() => expect(toggle).toBeEnabled())
    expect(toggle).toHaveAttribute('aria-checked', 'false')
    await user.click(toggle)
    await waitFor(() => expect(a.puts).toEqual([{ webSearchAllowed: true }]))
  })

  test('관리자가 아니면 절이 보이지 않고 관리자 API 도 부르지 않는다', async () => {
    const a = api()
    const { queryClient } = renderScreen(<WorkspaceAiSettingsSection />, { path: '/settings/agents/settings', handlers: a.handlers })
    // 쿼리가 꺼져 있어(enabled=false) 아무것도 부르지 않는다 — 조회 상태가 idle 인지로 확인한다.
    await waitFor(() => expect(queryClient.isFetching()).toBe(0))
    expect(screen.queryByTestId('workspace-ai-settings')).not.toBeInTheDocument()
    expect(a.gets()).toBe(0)
  })

  test('조회가 실패하면 오류 안내와 다시 시도를 보이고 스위치는 그리지 않으며, 다시 시도 성공 시 실제 값으로 그린다', async () => {
    const a = api({ allowed: false, onGet: (n) => (n === 1 ? serverError() : undefined) })
    const { user } = renderScreen(<WorkspaceAiSettingsSection />, { path: '/settings/agents/settings', handlers: a.handlers, auth: ADMIN })
    const retry = await screen.findByTestId('workspace-ai-settings-error-retry')
    expect(screen.getByTestId('workspace-ai-settings-error')).toHaveTextContent('불러오지 못했습니다')
    expect(screen.queryByRole('switch', { name: '웹 검색 허용' })).not.toBeInTheDocument()
    // 최초 실패 뒤 다시 부르는 동안에는 TanStack 이 쿼리를 pending 으로 돌려 안내가 사라지므로 공용 clickRetryAndExpectErrorKept 는 맞지 않는다.
    await user.click(retry)
    const toggle = await screen.findByRole('switch', { name: '웹 검색 허용' })
    expect(toggle).toHaveAttribute('aria-checked', 'false')
  })

  test('이미 값을 받은 뒤 재조회가 실패해도 스위치는 알던 값으로 계속 보인다', async () => {
    const a = api({ allowed: false, onGet: (n) => (n >= 2 ? serverError() : undefined) })
    const { queryClient } = renderScreen(<WorkspaceAiSettingsSection />, { path: '/settings/agents/settings', handlers: a.handlers, auth: ADMIN })
    const toggle = await screen.findByRole('switch', { name: '웹 검색 허용' })
    expect(toggle).toHaveAttribute('aria-checked', 'false')
    // 캐시를 무효화해 재조회를 일으키면 두 번째 GET 이 500 이다.
    await queryClient.invalidateQueries({ queryKey: ['workspaceAiSettings'] })
    expect(a.gets()).toBe(2)
    expect(screen.getByRole('switch', { name: '웹 검색 허용' })).toHaveAttribute('aria-checked', 'false')
    expect(screen.queryByTestId('workspace-ai-settings-error')).not.toBeInTheDocument()
  })

  test('조회 응답을 기다리는 동안에는 스위치를 켜짐으로 그리지 않는다', async () => {
    const g = gate()
    const a = api({ allowed: false, onGet: () => g.promise })
    renderScreen(<WorkspaceAiSettingsSection />, { path: '/settings/agents/settings', handlers: a.handlers, auth: ADMIN })
    await screen.findByTestId('workspace-ai-settings')
    await waitFor(() => expect(a.gets()).toBe(1))
    expect(screen.queryByRole('switch', { name: '웹 검색 허용' })).not.toBeInTheDocument()
    g.release()
    const toggle = await screen.findByRole('switch', { name: '웹 검색 허용' })
    expect(toggle).toHaveAttribute('aria-checked', 'false')
  })

  test('저장이 실패하면 오류 토스트를 보이고 스위치는 그대로다', async () => {
    const a = api({ fail: true })
    const { user } = renderScreen(<WorkspaceAiSettingsSection />, { path: '/settings/agents/settings', handlers: a.handlers, auth: ADMIN })
    const toggle = await screen.findByRole('switch', { name: '웹 검색 허용' })
    await waitFor(() => expect(toggle).toBeEnabled())
    await user.click(toggle)
    expect(await screen.findByText('AI 비서 웹 검색 설정 저장에 실패했습니다')).toBeInTheDocument()
    expect(toggle).toHaveAttribute('aria-checked', 'true')
  })
})
