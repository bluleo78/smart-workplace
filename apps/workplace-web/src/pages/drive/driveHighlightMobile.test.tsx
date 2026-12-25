// 휴대폰 폭 드라이브 목록의 「드라이브에서 열기」 도착 강조(WP-1732) — 데스크톱 판정은 drivePage.test.tsx 「드라이브에서 열기 도착 강조」.
// 모바일 본문 경로 줄의 접기(WP-3536)도 같은 뷰포트라 여기서 본다(폭에 따른 기하는 e2e/pages/mobile/back-channel-files.spec.ts).
// matchMedia 결과가 파일 안에서 캐시되므로(뷰포트는 파일당 하나) 모바일 판정만 이 파일에 둔다.
import { screen, waitFor, within } from '@testing-library/react'
import { http, HttpResponse } from 'msw'
import { afterEach, expect, test, vi } from 'vitest'

import { API, driveBaseHandlers, manyMeetingNotes, renderDrivePage, spyScrollIntoView } from '@/test/kits/drive/testkit-b6'
import { PAGE_LOAD_TIMEOUT } from '@/test/renderPage'
import { mockViewport } from '@/test/viewport'

mockViewport()

afterEach(() => {
  vi.restoreAllMocks()
})

test('휴대폰 목록에서도 행을 강조하고 그 행으로 스크롤하며, 뷰어 없이 주소에서 highlight 만 지운다', async () => {
  const scrolled = spyScrollIntoView()
  const { location } = renderDrivePage(1, {
    search: '?highlight=129',
    handlers: driveBaseHandlers({ items: { folders: [], files: manyMeetingNotes() } }),
  })
  const row = await screen.findByTestId('drive-row-file-129', {}, { timeout: PAGE_LOAD_TIMEOUT })
  await waitFor(() => expect(row).toHaveAttribute('data-highlighted', 'true'))
  // 모바일 행(⋮ 시트 단추)인지 — 휴대폰 목록 그대로에서 강조한다.
  expect(screen.getByTestId('drive-row-more-file-129')).toBeInTheDocument()
  await waitFor(() => expect(scrolled).toContain(row))
  expect(screen.queryByTestId('preview-body')).not.toBeInTheDocument()
  await waitFor(() => expect(location()).toBe('/drive/spaces/1'))
})

test('깊은 폴더의 본문 경로 줄은 「드라이브 › … › 현재」로 접고, 「…」 메뉴에서 중간 폴더로 간다', async () => {
  const folders = [1, 2, 3, 4, 5, 6].map((id) => ({ id, name: `L${id}` }))
  const { user, location } = renderDrivePage(1, {
    search: '?folderId=6',
    handlers: [
      ...driveBaseHandlers(),
      http.get(`${API}/folders/:id/path`, ({ params }) => HttpResponse.json(folders.slice(0, Number(params.id)))),
    ],
  })
  // 경로 조회가 끝나 현재 폴더가 보일 때까지 기다린다.
  await screen.findByTestId('drive-crumb-6', {}, { timeout: PAGE_LOAD_TIMEOUT })
  const path = screen.getByTestId('drive-breadcrumb')
  // 시작점과 현재만 보이고 나머지는 「…」 메뉴에 위에서 아래 순서로 있다.
  expect(within(path).getByTestId('drive-root')).toHaveTextContent('드라이브')
  expect(within(path).getByTestId('drive-crumb-6')).toHaveAttribute('aria-current', 'page')
  expect(within(path).queryByTestId('drive-crumb-3')).toBeNull()
  await user.click(within(path).getByRole('button', { name: '숨은 경로 5단계 보기' }))
  expect(screen.getAllByRole('menuitem').map((el) => el.textContent)).toEqual(['L1', 'L2', 'L3', 'L4', 'L5'])
  await user.click(screen.getByRole('menuitem', { name: 'L3' }))
  await waitFor(() => expect(location()).toBe('/drive/spaces/1?folderId=3'))
})

test('폴더 경로를 불러오지 못하면 「드라이브」를 지금 위치로 보이지 않고, 눌러 맨 위로 간다', async () => {
  const { user, location } = renderDrivePage(1, {
    search: '?folderId=6',
    handlers: [...driveBaseHandlers(), http.get(`${API}/folders/:id/path`, () => new HttpResponse(null, { status: 500 }))],
  })
  const root = within(await screen.findByTestId('drive-breadcrumb', {}, { timeout: PAGE_LOAD_TIMEOUT })).getByTestId('drive-root')
  // 실제로는 하위 폴더 안이다 — 굵은 글자·aria-current 로 맨 위에 있는 것처럼 보이면 안 된다.
  expect(root).not.toHaveAttribute('aria-current')
  expect(root).not.toHaveClass('font-semibold')
  expect(root).toHaveClass('self-stretch')
  await user.click(root)
  await waitFor(() => expect(location()).toBe('/drive/spaces/1'))
  // 맨 위에서는 지금 위치다.
  expect(screen.getByTestId('drive-root')).toHaveAttribute('aria-current', 'page')
})
