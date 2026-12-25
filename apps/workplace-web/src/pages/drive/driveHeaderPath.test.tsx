// 드라이브 헤더 경로(§B-1, WP-979) — 데스크톱 풀페이지는 경로를 Page.Header 왼쪽 한 줄에 둔다.
// 시작점은 공간 이름(앱 이름 「드라이브」 없음), 휴지통은 「공간 › 휴지통」으로 모드를 보이고 공간을 누르면 모드를 나간다.
// 경로 항목에 끌어다 놓기·폭 접기는 브라우저가 필요해 drive-dnd-move.spec·drive.spec(E2E)이 지킨다.
import { act, screen, waitFor, within } from '@testing-library/react'
import { http, HttpResponse } from 'msw'
import { expect, test } from 'vitest'

import { shareTargetStore } from '@/lib/shareTarget'
import { gate } from '@/test/loadErrorRetry'
import { PAGE_LOAD_TIMEOUT, renderPage } from '@/test/renderPage'
import type { DriveSpace } from '@/types/drive'

import { createFolder } from '../../../e2e/factories/drive.factory'

const space: DriveSpace = {
  id: 1,
  type: 'TEAM',
  name: '디자인 공간',
  ownerId: 1,
  role: 'OWNER',
  archived: false,
  createdAt: '2026-06-01T00:00:00Z',
}

/** 공간·쿼터·항목·폴더 경로(문서 › 2026)·빈 휴지통. */
const handlers = [
  http.get('/api/v1/drive/quota', () => HttpResponse.json({ usedBytes: 0, quotaBytes: 1024 * 1024 * 1024 })),
  http.get('/api/v1/drive/spaces', () => HttpResponse.json([space])),
  http.get('/api/v1/drive/spaces/:id', () => HttpResponse.json(space)),
  http.get('/api/v1/drive/spaces/:id/items', () => HttpResponse.json({ folders: [], files: [] })),
  http.get('/api/v1/drive/folders/10/path', () => HttpResponse.json([{ id: 5, name: '문서' }, { id: 10, name: '2026' }])),
  http.get('/api/v1/drive/folders/5/path', () => HttpResponse.json([{ id: 5, name: '문서' }])),
  http.get('/api/v1/drive/spaces/:id/trash', () => HttpResponse.json({ items: [] })),
]

test('폴더 안 — 헤더 경로가 「공간 › 문서 › 2026」이고 상위 폴더를 누르면 그 폴더로 간다', async () => {
  const { user, location } = renderPage('/drive/spaces/1?folderId=10', { handlers })
  const path = await screen.findByTestId('drive-breadcrumb', {}, { timeout: PAGE_LOAD_TIMEOUT })
  // 헤더 안 한 줄 — 따로 있던 경로 줄은 없다.
  expect(within(screen.getByTestId('page-header')).getByTestId('drive-breadcrumb')).toBe(path)
  await within(path).findByTestId('drive-crumb-10')
  expect(within(path).getByTestId('drive-root')).toHaveTextContent('디자인 공간')
  expect(within(path).getByTestId('drive-crumb-5')).toHaveTextContent('문서')
  expect(within(path).getByTestId('drive-crumb-10')).toHaveAttribute('aria-current', 'page')
  expect(path).not.toHaveTextContent('드라이브')

  await user.click(within(path).getByTestId('drive-crumb-5'))
  expect(location()).toBe('/drive/spaces/1?folderId=5')
})

test('휴지통 — 「공간 › 휴지통」으로 보이고 공간을 누르면 휴지통을 나간다', async () => {
  const { user, location } = renderPage('/drive/spaces/1?view=trash', { handlers })
  const mode = await screen.findByTestId('drive-breadcrumb-mode', {}, { timeout: PAGE_LOAD_TIMEOUT })
  expect(mode).toHaveTextContent('휴지통')
  expect(mode).toHaveAttribute('aria-current', 'page')
  const path = screen.getByTestId('drive-breadcrumb')
  expect(within(path).getByTestId('drive-root')).toHaveTextContent('디자인 공간')

  await user.click(within(path).getByTestId('drive-root'))
  expect(location()).toBe('/drive/spaces/1')
  expect(screen.queryByTestId('drive-breadcrumb-mode')).toBeNull()
})

// WP-3513: 앞 경로를 두는 것은 폴더에서 폴더로 바로 옮길 때뿐이다 — 공간 처음을 거치면 그 전 폴더의 경로가 남지 않는다.
test('공간 처음을 거쳐 다른 폴더로 가면 경로를 받는 동안 그 전 폴더의 경로를 보이지 않는다', async () => {
  const path = gate()
  const { user } = renderPage('/drive/spaces/1?folderId=10', {
    handlers: [
      http.get('/api/v1/drive/folders/7/path', async () => {
        await path.promise
        return HttpResponse.json([{ id: 7, name: '사진' }])
      }),
      http.get('/api/v1/drive/spaces/:id/items', ({ request }) =>
        HttpResponse.json({ folders: new URL(request.url).searchParams.get('parentId') ? [] : [createFolder({ id: 7, name: '사진' })], files: [] })),
      ...handlers,
    ],
  })
  await screen.findByTestId('drive-crumb-10', {}, { timeout: PAGE_LOAD_TIMEOUT })
  await user.click(screen.getByTestId('drive-root'))
  await user.click(await screen.findByRole('button', { name: '사진' }))
  await screen.findByTestId('drive-empty-folder')
  expect(screen.queryByTestId('drive-crumb-10')).toBeNull()
  // 새 경로를 받기 전에는 공간 단계를 지금 위치로 보이지 않는다(WP-3589).
  expect(screen.getByTestId('drive-root')).not.toHaveAttribute('aria-current')
  path.release()
  expect(await screen.findByTestId('drive-crumb-7')).toHaveTextContent('사진')
})

// WP-3589 리뷰 후속: 링크는 새 폴더인데 이름은 앞 폴더·공간이면, 받는 사람이 다른 곳으로 안다.
test('폴더를 옮긴 직후 공유 대상의 이름은 앞 폴더가 아니고, 경로를 받으면 그 폴더 이름이다', async () => {
  const path = gate()
  const { user, location } = renderPage('/drive/spaces/1?folderId=10', {
    handlers: [
      http.get('/api/v1/drive/folders/7/path', async () => {
        await path.promise
        return HttpResponse.json([{ id: 5, name: '문서' }, { id: 10, name: '2026' }, { id: 7, name: '사진' }])
      }),
      http.get('/api/v1/drive/spaces/:id/items', () => HttpResponse.json({ folders: [createFolder({ id: 7, name: '사진' })], files: [] })),
      ...handlers,
    ],
  })
  await screen.findByTestId('drive-crumb-10', {}, { timeout: PAGE_LOAD_TIMEOUT })
  await waitFor(() => expect(shareTargetStore.get()).toMatchObject({ kind: 'folder', title: '2026' }))

  await user.click(await screen.findByRole('button', { name: '사진' }))
  await waitFor(() => expect(location()).toBe('/drive/spaces/1?folderId=7'))
  await waitFor(() => expect(shareTargetStore.get()?.url).toContain('folderId=7'))
  expect(shareTargetStore.get()?.title).toBe('폴더')

  await act(async () => { path.release() })
  await waitFor(() => expect(shareTargetStore.get()?.title).toBe('사진'))
})

test('경로를 불러오지 못한 폴더의 공유 대상에 공간 이름을 붙이지 않는다 — 공간 이름은 공간 처음에서만', async () => {
  const { user, location } = renderPage('/drive/spaces/1?folderId=9', {
    handlers: [http.get('/api/v1/drive/folders/9/path', () => HttpResponse.json({ message: 'x' }, { status: 500 })), ...handlers],
  })
  const root = await screen.findByTestId('drive-root', {}, { timeout: PAGE_LOAD_TIMEOUT })
  await waitFor(() => expect(root).toHaveTextContent('디자인 공간'))
  await waitFor(() => expect(shareTargetStore.get()).toMatchObject({ kind: 'folder', title: '폴더' }))
  expect(shareTargetStore.get()?.url).toContain('folderId=9')

  await user.click(root)
  await waitFor(() => expect(location()).toBe('/drive/spaces/1'))
  await waitFor(() => expect(shareTargetStore.get()?.title).toBe('디자인 공간'))
})

// WP-3589 리뷰 후속: 누른 상위 폴더가 지금 위치로 바뀌어도 같은 요소라 초점이 남는다.
test('상위 폴더를 키보드로 누르면 그 단계가 지금 위치가 되고 초점이 남는다', async () => {
  const path = gate()
  const { user, location } = renderPage('/drive/spaces/1?folderId=10', {
    handlers: [
      http.get('/api/v1/drive/folders/5/path', async () => {
        await path.promise
        return HttpResponse.json([{ id: 5, name: '새 문서' }])
      }),
      ...handlers,
    ],
  })
  await screen.findByTestId('drive-crumb-10', {}, { timeout: PAGE_LOAD_TIMEOUT })
  screen.getByTestId('drive-crumb-5').focus()
  await user.keyboard('{Enter}')
  await waitFor(() => expect(location()).toBe('/drive/spaces/1?folderId=5'))
  expect(screen.getByTestId('drive-crumb-5')).toHaveAttribute('aria-current', 'page')
  expect(screen.getByTestId('drive-crumb-5')).toHaveFocus()

  // 새 경로를 받은 뒤에도 그대로다.
  await act(async () => { path.release() })
  await waitFor(() => expect(screen.getByTestId('drive-crumb-5')).toHaveTextContent('새 문서'))
  expect(screen.getByTestId('drive-crumb-5')).toHaveFocus()

  // 지금 위치를 다시 눌러도 같은 주소를 이력에 쌓지 않는다.
  const before = window.history.length
  await user.keyboard('{Enter}')
  expect(window.history.length).toBe(before)
})

test('휴지통을 불러오지 못해 폴더 목록이 남아 있으면 공간을 눌러 휴지통 주소를 나간다', async () => {
  const { user, location } = renderPage('/drive/spaces/1?view=trash', {
    handlers: [http.get('/api/v1/drive/spaces/:id/trash', () => HttpResponse.json({ message: 'x' }, { status: 500 })), ...handlers],
  })
  await user.click(await screen.findByTestId('drive-root', {}, { timeout: PAGE_LOAD_TIMEOUT }))
  await waitFor(() => expect(location()).toBe('/drive/spaces/1'))
})

test('공간을 열 수 없으면 폴더 주소로 들어와도 공유 대상을 두지 않는다', async () => {
  renderPage('/drive/spaces/1?folderId=9', {
    handlers: [
      http.get('/api/v1/drive/locations', () => HttpResponse.json({ message: 'x' }, { status: 404 })),
      http.get('/api/v1/drive/spaces/:id', () => HttpResponse.json({ message: 'x' }, { status: 404 })),
      http.get('/api/v1/drive/spaces/:id/items', () => HttpResponse.json({ message: 'x' }, { status: 500 })),
      http.get('/api/v1/drive/folders/9/path', () => HttpResponse.json({ message: 'x' }, { status: 500 })),
      ...handlers,
    ],
  })
  await waitFor(() => expect(document.body).toHaveTextContent(/찾을 수 없|열 수 없/), { timeout: PAGE_LOAD_TIMEOUT })
  expect(shareTargetStore.get()).toBeNull()
})
