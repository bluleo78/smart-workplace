// 폴더 이름 입력 다이얼로그 분리(WP-2537) — 다이얼로그를 열고 글자를 넣는 동안 목록 행(DrivePressRow)이 다시 그려지지 않아야 한다.
// 다이얼로그 상태가 DrivePage 에 있으면 열기·키 입력마다 페이지 전체(행 수십 개)가 다시 그려져 열림이 느려진다.
// 동작(생성 POST·이름 변경 초기값·목록 재조회)이 그대로인지도 함께 지킨다.
import { screen, within } from '@testing-library/react'
import { http, HttpResponse } from 'msw'
import { afterEach, describe, expect, test, vi } from 'vitest'

import { API, driveBaseHandlers, renderDrivePage } from '@/test/kits/drive/testkit-b6'
import { PAGE_LOAD_TIMEOUT } from '@/test/renderPage'
import type { DriveFile, DriveFolder } from '@/types/drive'

import { createFile, createFolder } from '../../../e2e/factories/drive.factory'

// 행 렌더 횟수 — DrivePressRow 를 얇게 감싸 호출될 때마다 센다(행이 다시 그려지면 이 함수가 다시 불린다).
const rowRenders = vi.hoisted(() => ({ count: 0 }))
vi.mock('@/components/drive/DrivePressRow', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/components/drive/DrivePressRow')>()
  return {
    ...actual,
    DrivePressRow: (props: Parameters<typeof actual.DrivePressRow>[0]) => {
      rowRenders.count++
      return actual.DrivePressRow(props)
    },
  }
})

afterEach(() => {
  rowRenders.count = 0
})

const SPACE_ID = 1

/** 폴더 1·파일 30개를 띄우고 첫 목록이 그려질 때까지 기다린다. */
async function openDrive(handlers: ReturnType<typeof http.post>[] = []) {
  const folders: DriveFolder[] = [createFolder({ id: 50, name: '기획' })]
  const files: DriveFile[] = Array.from({ length: 30 }, (_, i) => createFile({ id: 100 + i, name: `파일 ${i + 1}.md` }))
  let itemsCalls = 0
  const view = renderDrivePage(SPACE_ID, {
    handlers: [
      ...handlers,
      http.get(`${API}/spaces/:id/items`, () => {
        itemsCalls++
        return HttpResponse.json({ folders, files })
      }),
      ...driveBaseHandlers({ items: { folders, files } }),
    ],
  })
  await screen.findByText('파일 30.md', {}, { timeout: PAGE_LOAD_TIMEOUT })
  return { ...view, itemsCalls: () => itemsCalls }
}

describe('폴더 이름 다이얼로그 — 목록 재렌더 없음', () => {
  test('새 폴더를 열고 글자를 넣어도 행이 다시 그려지지 않고, 만들기는 POST 뒤 목록을 다시 불러온다', async () => {
    const posts: unknown[] = []
    const { user, itemsCalls } = await openDrive([
      http.post(`${API}/spaces/${SPACE_ID}/folders`, async ({ request }) => {
        posts.push(await request.json())
        return HttpResponse.json(createFolder({ id: 51, name: '문서' }), { status: 201 })
      }),
    ])
    const base = rowRenders.count
    await user.click(screen.getByRole('button', { name: '새 폴더' }))
    expect(await screen.findByTestId('folder-name-input')).toBeInTheDocument()
    expect(rowRenders.count - base).toBe(0)

    await user.click(screen.getByTestId('folder-name-input'))
    await user.paste('문서')
    expect(screen.getByTestId('folder-name-input')).toHaveValue('문서')
    expect(rowRenders.count - base).toBe(0)

    const before = itemsCalls()
    await user.click(screen.getByTestId('folder-name-confirm'))
    await vi.waitFor(() => expect(posts).toEqual([{ parentId: null, name: '문서' }]))
    await vi.waitFor(() => expect(itemsCalls()).toBeGreaterThan(before))
    await vi.waitFor(() => expect(screen.queryByTestId('folder-name-input')).not.toBeInTheDocument())
  })

  test('이름 변경 — 입력칸 초기값이 현재 폴더 이름이고 PATCH 로 새 이름이 간다', async () => {
    const bodies: unknown[] = []
    const { user } = await openDrive([
      http.patch(`${API}/folders/50`, async ({ request }) => {
        bodies.push(await request.json())
        return HttpResponse.json(createFolder({ id: 50, name: '기획2' }))
      }),
    ])
    const row = (await screen.findByText('기획')).closest('li') as HTMLElement
    await user.click(within(row).getByRole('button', { name: /더보기/ }))
    await user.click(await screen.findByRole('menuitem', { name: '이름 변경' }))
    const input = await screen.findByTestId('folder-name-input')
    expect(input).toHaveValue('기획')
    await user.clear(input)
    await user.paste('기획2')
    await user.click(screen.getByTestId('folder-name-confirm'))
    await vi.waitFor(() => expect(bodies).toHaveLength(1))
    expect(JSON.stringify(bodies[0])).toContain('기획2')
  })
})
