// 프로젝트 설정 「상태」 섹션 — 모바일(WP-809) 페이지 테스트(WP-981).
// 손잡이 대신 ⋯ 시트의 위로/아래로 이동이 보내는 순서 payload·화면 순서 반영, 범주 경계의 비활성 항목과 삭제 불가 이유는
// 브라우저 없이 판정되므로 e2e/pages/mobile/settings-statuses.spec.ts 에서 옮겼다. 삭제 창·긴 이름 행의 기하(@layout)는 E2E 에 남는다.
// 동작은 설정 화면의 상태 관리 섹션(StatusManagement)이 모두 가지므로 그 섹션만 renderScreen 으로 띄운다 —
// 편집 권한(canEdit)은 설정 화면이 팀 프로젝트 OWNER 에게 주는 값(true)을 그대로 준다(WP-1002).
import { screen, waitFor, within } from '@testing-library/react'
import { http, HttpResponse } from 'msw'
import { describe, expect, test } from 'vitest'

import { expectHelpTarget } from '@/test/kits/help/expectHelpTarget'
import { renderScreen, type ScreenUser } from '@/test/renderScreen'
import { mockViewport } from '@/test/viewport'
import type { ProjectStatus } from '@/types/projectStatus'

import { inServerOrder } from '../../../e2e/factories/projectStatus.factory'
import { StatusManagement } from '../projects/components/status/StatusManagement'

mockViewport()

const BASE = '/api/v1/projects/WP'

function statuses(): ProjectStatus[] {
  return [
    { id: 1, name: '할 일', category: 'TODO', position: 0, color: 'GRAY' },
    { id: 2, name: '진행 중', category: 'IN_PROGRESS', position: 1, color: 'BLUE' },
    { id: 12, name: '고객사 보안 검토 회신 대기 중(법무팀 확인 필요 건)', category: 'IN_PROGRESS', position: 2, color: 'PURPLE' },
    { id: 13, name: '가'.repeat(30), category: 'IN_PROGRESS', position: 3, color: 'TEAL' },
    { id: 3, name: '완료', category: 'DONE', position: 4, color: 'GREEN' },
    { id: 4, name: '취소', category: 'CANCELED', position: 5, color: 'GRAY' },
  ]
}

/** 상태 관리 섹션 — 상태 목록은 서버처럼 순서 변경을 반영해 재조회에 돌려준다. 순서 변경 본문은 orders 에 쌓는다. */
async function open() {
  let list = inServerOrder(statuses())
  const orders: unknown[] = []
  const page = renderScreen(<StatusManagement projectKey="WP" canEdit />, {
    path: '/projects/WP/settings',
    handlers: [
      http.get(`${BASE}/issues/group-counts`, () =>
        HttpResponse.json({ groupBy: 'statusId', groups: Object.entries({ 1: 4, 2: 1204, 12: 3, 13: 0, 3: 9, 4: 1 }).map(([key, count]) => ({ key, count })) })),
      http.get(`${BASE}/statuses`, () => HttpResponse.json(list)),
      http.get(`${BASE}/statuses/:id/deletion-impact`, () =>
        HttpResponse.json({ issueCount: 0, savedViewCount: 0, emptiedFilterViewCount: 0, blockedEpicCount: 0 })),
      http.delete(`${BASE}/statuses/:id`, ({ params }) => {
        list = list.filter((s) => s.id !== Number(params.id))
        return new HttpResponse(null, { status: 204 })
      }),
      http.put(`${BASE}/statuses/order`, async ({ request }) => {
        const { category, statusIds } = (await request.json()) as { category: string; statusIds: number[] }
        orders.push({ category, statusIds })
        const positions = list.filter((s) => s.category === category).map((s) => s.position).sort((a, b) => a - b)
        list = inServerOrder(list.map((s) => (s.category === category ? { ...s, position: positions[statusIds.indexOf(s.id)] } : s)))
        return HttpResponse.json(list)
      }),
    ],
  })
  await screen.findByTestId('status-row-1')
  return { ...page, orders }
}

/** 범주 안 행 순서(상태 id). */
const rowIds = (category: string) =>
  Array.from(screen.getByTestId(`status-category-${category}`).querySelectorAll('[data-testid^="status-row-"]')).map((el) =>
    Number(el.getAttribute('data-testid')!.replace('status-row-', '')),
  )

/** 그 상태의 ⋯ 시트에서 「삭제」를 골라 삭제 시트를 연다. */
async function openDeleteSheet(user: ScreenUser, id: number) {
  await user.click(screen.getByTestId(`status-menu-${id}`))
  await user.click(within(await screen.findByTestId('status-row-sheet')).getByTestId('mobile-action-status-delete'))
  await screen.findByTestId('status-delete-dialog')
}

describe('모바일 상태 섹션', () => {
  test('⋯ 시트는 포털이어도 상태 도움말 절로 이어진다(WP-1508)', async () => {
    const { user } = await open()
    await user.click(screen.getByTestId('status-menu-13'))
    expectHelpTarget(await screen.findByTestId('status-row-sheet'), 'project-settings.statuses')
  })

  test('손잡이 없이 ⋯ 시트의 위로/아래로 이동으로 순서를 바꾼다', async () => {
    const { user, orders } = await open()
    // 터치 끌기는 스크롤과 충돌해 손잡이를 그리지 않는다.
    expect(document.querySelector('[data-testid^="status-drag-"]')).toBeNull()
    await user.click(screen.getByTestId('status-menu-13'))
    await user.click(within(await screen.findByTestId('status-row-sheet')).getByTestId('mobile-action-status-move-up'))
    await waitFor(() => expect(orders).toEqual([{ category: 'IN_PROGRESS', statusIds: [2, 13, 12] }]))
    await waitFor(() => expect(rowIds('IN_PROGRESS')).toEqual([2, 13, 12]))

    await waitFor(() => expect(screen.queryByTestId('status-row-sheet')).not.toBeInTheDocument())
    await user.click(screen.getByTestId('status-menu-2'))
    await user.click(within(await screen.findByTestId('status-row-sheet')).getByTestId('mobile-action-status-move-down'))
    await waitFor(() => expect(orders[1]).toEqual({ category: 'IN_PROGRESS', statusIds: [13, 2, 12] }))
  })

  test('범주 경계에서는 이동 항목이 비활성 — 범주 하나뿐인 상태는 삭제도 막고 이유를 보인다', async () => {
    const { user } = await open()
    // 범주 첫 상태 — 위로 비활성, 아래로 가능.
    await user.click(screen.getByTestId('status-menu-2'))
    let sheet = await screen.findByTestId('status-row-sheet')
    expect(within(sheet).getByTestId('mobile-action-status-move-up')).toBeDisabled()
    expect(within(sheet).getByTestId('mobile-action-status-move-down')).toBeEnabled()
    await user.keyboard('{Escape}')
    await waitFor(() => expect(screen.queryByTestId('status-row-sheet')).not.toBeInTheDocument())
    // 범주 하나뿐인 상태 — 위·아래·삭제 모두 비활성, 삭제 이유가 보인다.
    await user.click(screen.getByTestId('status-menu-3'))
    sheet = await screen.findByTestId('status-row-sheet')
    expect(within(sheet).getByTestId('mobile-action-status-move-up')).toBeDisabled()
    expect(within(sheet).getByTestId('mobile-action-status-move-down')).toBeDisabled()
    expect(within(sheet).getByTestId('mobile-action-status-delete')).toBeDisabled()
    expect(sheet).toHaveTextContent('범주의 마지막 상태는 지울 수 없습니다')
  })

  // WP-3664: 삭제 시트를 연 「삭제」는 먼저 닫힌 행 시트 안에 있어, 닫힐 때 돌아갈 곳을 따로 정하지 않으면 초점이 body 로 빠진다.
  test.each(['취소', 'Esc'])('삭제 시트를 %s 로 닫으면 초점이 그 상태의 ⋯ 로 돌아온다(WP-3664)', async (close) => {
    const { user } = await open()
    await openDeleteSheet(user, 13)
    if (close === 'Esc') await user.keyboard('{Escape}')
    else await user.click(screen.getByRole('button', { name: '취소' }))
    await waitFor(() => expect(screen.queryByTestId('status-delete-dialog')).not.toBeInTheDocument())
    await waitFor(() => expect(screen.getByTestId('status-menu-13')).toHaveFocus())
  })

  test('삭제 시트에서 지우면 초점이 그 자리에 온 이웃의 ⋯ 로 간다(WP-3664)', async () => {
    const { user } = await open()
    await openDeleteSheet(user, 13)
    await waitFor(() => expect(screen.getByTestId('status-delete-confirm')).toBeEnabled())
    await user.click(screen.getByTestId('status-delete-confirm'))
    await waitFor(() => expect(screen.queryByTestId('status-row-13')).not.toBeInTheDocument())
    await waitFor(() => expect(screen.getByTestId('status-menu-3')).toHaveFocus())
  })
})
