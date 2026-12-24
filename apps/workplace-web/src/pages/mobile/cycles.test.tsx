// 모바일 사이클 목록(WP-197) — 페이지 테스트(WP-981).
// ⋯ → 액션 시트 → 삭제(취소는 유지·확인은 DELETE)와 행 탭 → 사이클 상세 화면 이동(WP-2504)은 요청·주소라
// e2e/pages/mobile/cycles.spec.ts 에서 옮겼다. 2줄 요약 말줄임·⋯ 44px 같은 기하는 그 E2E 가 지킨다.
// 앱 셸을 보지 않으므로 사이클 화면만 renderScreen 으로 띄운다 — 행 탭 뒤 상세 화면은 그리지 않고 이동 주소만 본다(WP-1002).
import { fireEvent, screen, waitFor, within } from '@testing-library/react'
import { http, HttpResponse } from 'msw'
import { expect, test } from 'vitest'

import { expectClosingWith, keepClosingDialogContent, settle } from '@/test/dialogSubmit'
import { renderMobileRoute } from '@/test/kits/mobile/mobileScreen'
import { InProjectTabs } from '@/test/kits/projects/projectTabs'
import { mockViewport } from '@/test/viewport'
import type { CycleProgress, CycleResponse } from '@/types/cycle'

import { createMember, createProject } from '../../../e2e/factories/project.factory'
import CyclesPage from '../projects/CyclesPage'

mockViewport()

const KEY = 'WP'
const now = '2026-10-01T00:00:00Z'
const cycle = (o: Partial<CycleResponse>): CycleResponse => ({
  id: 1, projectId: 1, name: '스프린트', goal: null, startDate: null, endDate: null, status: 'ACTIVE', capacityMinutes: null, createdAt: now, updatedAt: now, ...o,
})
const CYCLES = [
  cycle({ id: 1, name: '결제 모듈 재구축 1차', startDate: '2026-09-29', endDate: '2026-10-10', status: 'ACTIVE' }),
  cycle({ id: 2, name: '시작만', startDate: '2026-10-13', status: 'PLANNED' }),
]
const PROGRESS: CycleProgress[] = [{ cycleId: 1, total: 20, done: 9, byStatus: { DONE: 9, TODO: 11 }, estimateMinutes: 0, spentMinutes: 0, remainingMinutes: 0 }]

/** 사이클 화면 응답. DELETE 는 deletes 에 id 를 모은다. */
function handlers(deletes: number[]) {
  return [
    http.get(`/api/v1/projects/${KEY}`, () => HttpResponse.json(createProject({ key: KEY }))),
    http.get(`/api/v1/projects/${KEY}/cycles`, () => HttpResponse.json(CYCLES)),
    http.get(`/api/v1/projects/${KEY}/cycles/progress`, () => HttpResponse.json(PROGRESS)),
    // 수정·삭제(⋯)는 프로젝트 OWNER 만 보인다(WP-1008) — 로그인 사용자(id 1)를 OWNER 로 둔다.
    http.get(`/api/v1/projects/${KEY}/members`, () => HttpResponse.json([createMember({ userId: 1, role: 'OWNER' })])),
    http.delete(`/api/v1/projects/${KEY}/cycles/:id`, ({ params }) => {
      deletes.push(Number(params.id))
      return new HttpResponse(null, { status: 204 })
    }),
  ]
}

test('⋯ → 삭제 → 취소는 요청 없이 유지, 다시 ⋯ → 삭제 → 확인은 그 사이클 DELETE', async () => {
  const deletes: number[] = []
  const { user } = renderMobileRoute('/projects/:key/cycles', <InProjectTabs><CyclesPage /></InProjectTabs>, { path: `/projects/${KEY}/cycles`, handlers: handlers(deletes) })
  await user.click(await screen.findByTestId('cycle-more-2'))
  await user.click(within(await screen.findByTestId('cycle-sheet')).getByTestId('mobile-action-delete'))
  const dialog = await screen.findByRole('alertdialog')
  await user.click(within(dialog).getByRole('button', { name: '취소' }))
  await waitFor(() => expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument())
  expect(deletes).toEqual([])

  await user.click(screen.getByTestId('cycle-more-2'))
  await user.click(within(await screen.findByTestId('cycle-sheet')).getByTestId('mobile-action-delete'))
  await user.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: '삭제' }))
  await waitFor(() => expect(deletes).toEqual([2]))
})

// 확인 창이 닫히는 동안(WP-3487) — 대상 상태는 닫는 순간 비지만 창은 애니메이션 동안 남아 눌린다.
const CLOSING_TEXTS = ['"결제 모듈 재구축 1차"', '이슈 20개']

/** 진행 중 사이클의 삭제 확인 창을 연다. DELETE 뒤의 진행률은 빈 배열이고 목록은 그대로다(행이 남는다). */
async function openDeleteDialog() {
  const deletes: number[] = []
  const hs = [
    http.get(`/api/v1/projects/${KEY}/cycles/progress`, () => HttpResponse.json(deletes.length ? [] : PROGRESS)),
    ...handlers(deletes),
  ]
  const { user } = renderMobileRoute('/projects/:key/cycles', <InProjectTabs><CyclesPage /></InProjectTabs>, { path: `/projects/${KEY}/cycles`, handlers: hs })
  await user.click(await screen.findByTestId('cycle-more-1'))
  await user.click(within(await screen.findByTestId('cycle-sheet')).getByTestId('mobile-action-delete'))
  const dialog = await screen.findByRole('alertdialog')
  expect(await within(dialog).findByTestId('delete-impact')).toHaveTextContent('이슈 20개')
  // 시트 닫힘에는 영향이 없도록 확인 창이 열린 뒤에 건다.
  keepClosingDialogContent()
  return { deletes, dialog }
}

test('삭제 확인을 취소하면 닫히는 동안 이름·안내가 그대로이고, 다시 누른 「삭제」는 지우지 않는다 (WP-3487)', async () => {
  const { deletes, dialog } = await openDeleteDialog()
  fireEvent.click(within(dialog).getByText('취소'))
  expectClosingWith(dialog, CLOSING_TEXTS)
  fireEvent.click(within(dialog).getByText('삭제'))
  await settle()
  expect(deletes).toEqual([])
})

test('삭제를 확인하면 진행률이 갱신돼도 글이 그대로이고, 다시 눌러도 DELETE 는 한 번이다 (WP-3487)', async () => {
  const { deletes, dialog } = await openDeleteDialog()
  const meta = screen.getByTestId('cycle-row-meta-1')
  const before = meta.textContent
  fireEvent.click(within(dialog).getByText('삭제'))
  expectClosingWith(dialog, CLOSING_TEXTS)
  // 진행률 재조회가 화면에 반영된 뒤에도 안내가 남는다.
  await waitFor(() => expect(meta.textContent).not.toBe(before))
  expectClosingWith(dialog, CLOSING_TEXTS)
  fireEvent.click(within(dialog).getByText('삭제'))
  await settle()
  expect(deletes).toEqual([1])
})

test('메타 글 끝에 「담은 양 34/40시간」이 붙는다 (WP-2308)', async () => {
  const progress: CycleProgress[] = [{ ...PROGRESS[0], estimateMinutes: 2040 }]
  // 먼저 등록한 핸들러가 이기므로 덮어쓸 두 개를 앞에 둔다.
  const hs = [http.get(`/api/v1/projects/${KEY}/cycles`, () => HttpResponse.json([cycle({ id: 1, name: 'A', capacityMinutes: 2400 })])), http.get(`/api/v1/projects/${KEY}/cycles/progress`, () => HttpResponse.json(progress)), ...handlers([])]
  renderMobileRoute('/projects/:key/cycles', <InProjectTabs><CyclesPage /></InProjectTabs>, { path: `/projects/${KEY}/cycles`, handlers: hs })
  expect((await screen.findByTestId('cycle-row-meta-1')).textContent).toMatch(/ · 담은 양 34\/40시간$/)
})

test('행을 누르면 그 사이클의 상세 화면으로 간다 (WP-2504)', async () => {
  const { user, location } = renderMobileRoute('/projects/:key/cycles', <InProjectTabs><CyclesPage /></InProjectTabs>, { path: `/projects/${KEY}/cycles`, handlers: handlers([]) })
  const row = await screen.findByTestId('cycle-row-1')
  await user.click(within(row).getByRole('link'))
  await waitFor(() => expect(location()).toBe(`/projects/${KEY}/cycles/1`))
})

test('⋯ 시트의 「사이클 완료」는 진행 중 사이클에만 있고, 누르면 완료 창이 열린다 (WP-1578)', async () => {
  const { user } = renderMobileRoute('/projects/:key/cycles', <InProjectTabs><CyclesPage /></InProjectTabs>, { path: `/projects/${KEY}/cycles`, handlers: handlers([]) })
  // 예정 사이클(2)의 시트에는 없다.
  await user.click(await screen.findByTestId('cycle-more-2'))
  const planned = await screen.findByTestId('cycle-sheet')
  expect(within(planned).queryByTestId('mobile-action-complete')).not.toBeInTheDocument()
  await user.keyboard('{Escape}')
  await waitFor(() => expect(screen.queryByTestId('cycle-sheet')).not.toBeInTheDocument())

  await user.click(screen.getByTestId('cycle-more-1'))
  const active = await screen.findByTestId('cycle-sheet')
  await user.click(within(active).getByTestId('mobile-action-complete'))
  const dialog = await screen.findByTestId('cycle-complete-dialog')
  expect(within(dialog).getByRole('heading', { name: '결제 모듈 재구축 1차 완료' })).toBeInTheDocument()
  expect(within(dialog).getByTestId('cycle-complete-incomplete')).toHaveTextContent('11미완료')
})
