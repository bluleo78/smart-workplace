// @vitest-environment jsdom
// 감사 로그 상세 다이얼로그를 열고 닫을 때 적재된 행이 다시 그려지지 않는다(WP-2888).
// 행마다 한 번 불리는 formatIpAddress 호출 수로 행 렌더 횟수를 센다.
import { screen, waitFor, within } from '@testing-library/react'
import { http, HttpResponse } from 'msw'
import { expect, test, vi } from 'vitest'

import { formatIpAddress } from '@/lib/formatters'
import { renderScreen } from '@/test/renderScreen'

import { createAuditLogs } from '../../../e2e/factories/admin.factory'
import { createPageResponse } from '../../../e2e/fixtures/api-mock'
import AuditLogListPage from './AuditLogListPage'

vi.mock('@/lib/formatters', async (orig) => {
  const m = await orig<typeof import('@/lib/formatters')>()
  return { ...m, formatIpAddress: vi.fn(m.formatIpAddress) }
})

/** 다이얼로그 자신의 몇 번 렌더는 허용하고, 적재 행(50개)이 다시 그려지면(50번 넘게 불림) 걸리는 경계. */
const ROW_RENDER_GUARD = 10

/** 감사 로그 50건을 돌려주는 화면을 띄우고 총 건수가 보일 때까지 기다린다. */
async function renderAudit() {
  const logs = createAuditLogs(50)
  const handlers = [
    http.get('/api/v1/admin/audit-logs', () => HttpResponse.json(createPageResponse(logs))),
  ]
  const view = renderScreen(<AuditLogListPage />, { path: '/settings/audit-logs', handlers })
  await screen.findByTestId('audit-log-total')
  await screen.findAllByRole('button', { name: /상세 보기/ })
  return { ...view, logs }
}

test('상세를 열고 닫아도 적재된 행은 다시 그려지지 않는다(WP-2888)', async () => {
  const { user } = await renderAudit()

  // 열기 — 다이얼로그 자신이 IP 를 한 번 그린다
  vi.mocked(formatIpAddress).mockClear()
  await user.click(screen.getAllByRole('button', { name: /상세 보기/ })[0])
  await screen.findByRole('dialog')
  expect(vi.mocked(formatIpAddress).mock.calls.length).toBeLessThan(ROW_RENDER_GUARD)

  // 닫기
  vi.mocked(formatIpAddress).mockClear()
  await user.keyboard('{Escape}')
  await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
  expect(vi.mocked(formatIpAddress).mock.calls.length).toBeLessThan(ROW_RENDER_GUARD)
})

test('행을 눌러도 상세가 열리고 고른 행의 설명이 보인다', async () => {
  const { user, logs } = await renderAudit()
  // 행마다 다른 설명 칸을 눌러 「고른 행」이 열렸는지 가른다(사용자 이름은 행마다 같을 수 있다)
  await user.click(screen.getByRole('cell', { name: logs[1].description ?? '' }))
  const dialog = await screen.findByRole('dialog')
  expect(within(dialog).getByText(logs[1].description ?? '')).toBeInTheDocument()
})

test('상세 다이얼로그가 떠 있는 동안만 표 감싸개가 pointer-events 를 스스로 정하고, 닫힘이 끝나면 푼다(WP-2888)', async () => {
  const { user } = await renderAudit()
  const wrap = screen.getByTestId('audit-log-table-wrap')
  // 닫혀 있을 때는 상속 — 오버레이 없는 모달 메뉴가 열리면 지금처럼 표 누름이 막힌다
  expect(wrap).not.toHaveClass('pointer-events-auto')
  await user.click(screen.getAllByRole('button', { name: /상세 보기/ })[0])
  await screen.findByRole('dialog')
  expect(wrap).toHaveClass('pointer-events-auto')
  await user.keyboard('{Escape}')
  await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
  await waitFor(() => expect(wrap).not.toHaveClass('pointer-events-auto'))
})
