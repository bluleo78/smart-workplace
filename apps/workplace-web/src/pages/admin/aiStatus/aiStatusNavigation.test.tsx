// 「AI 현황」 사이드바 항목(WP-1824) — 관리자에게만 보이고 /settings/ai-status 로 이어지는지 본다.
import { screen, within } from '@testing-library/react'
import { expect, test } from 'vitest'

import { SettingsSidebar } from '@/components/layout/SettingsSidebar'
import { myPermissionsHandler } from '@/test/msw/myPermissionsHandler'
import { renderScreen } from '@/test/renderScreen'

test('관리자는 사이드바에서 「AI 현황」 을 에이전트 바로 아래에서 보고 /settings/ai-status 로 간다', async () => {
  renderScreen(<SettingsSidebar />, { path: '/settings/users', auth: { isAdmin: true } })
  const group = await screen.findByTestId('settings-admin-group')
  const labels = within(group).getAllByRole('link').map((link) => link.textContent?.trim())
  expect(labels.indexOf('AI 현황')).toBe(labels.indexOf('에이전트') + 1)
  expect(within(group).getByRole('link', { name: 'AI 현황' })).toHaveAttribute('href', '/settings/ai-status')
})

// WP-3108 — 관리 항목은 화면별 권한으로 거른다. audit:read 구성원에게 「감사 로그」 는 보여도 ADMIN 전용인 「AI 현황」 은 보이지 않는다.
// 권한 조회가 끝나 「감사 로그」 가 나타난 뒤에 확인해야 조회 중이라 안 보이는 것과 구분된다.
test('일반 구성원에게는 「AI 현황」 이 보이지 않는다', async () => {
  renderScreen(<SettingsSidebar />, {
    path: '/settings/profile',
    auth: { isAdmin: false },
    handlers: [myPermissionsHandler(['audit:read'])],
  })
  expect(await screen.findByRole('link', { name: '감사 로그' })).toBeInTheDocument()
  expect(screen.queryByRole('link', { name: 'AI 현황' })).not.toBeInTheDocument()
})
