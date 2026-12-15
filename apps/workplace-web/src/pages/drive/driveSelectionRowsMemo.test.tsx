// WP-2880: 드라이브 목록에서 행 선택·전체 선택·해제가 바뀌어도 선택과 무관한 행 본문(썸네일·이름 단추·작업 묶음)을 다시 그리지 않는다.
// 파일 600건 폴더에서 체크 한 번이 행 전체 재렌더로 1.5초 가까이 막히던 것을 지킨다(실제 시간은 라이브에서 잰다).
// WP-2536 의 낡은 클로저 방지(rowLive)도 선택 뒤에 그대로인지 함께 본다.
// 따로 둔 파일인 까닭: DriveThumbnail 을 파일 전체에서 렌더 수 세기 목으로 바꾸므로(vi.mock 은 파일 단위) driveRows.test.tsx 의 다른 판정과 섞지 않는다.
// 행 메모는 DrivePage 가 만드는 rowEnv·rowLive 와 함께 움직여야 의미가 있어 행 컴포넌트만 띄우지 않고 화면을 띄운다(drivePreviewRowsMemo.test.tsx 와 같은 방식).
import { screen, waitFor } from '@testing-library/react'
import { http, HttpResponse } from 'msw'
import { describe, expect, test, vi } from 'vitest'

import { API, driveBaseHandlers, fileSideHandlers, renderDrivePage } from '@/test/kits/drive/testkit-b6'
import { PAGE_LOAD_TIMEOUT } from '@/test/renderPage'
import type { DriveFile } from '@/types/drive'

import { createFile, createFolder } from '../../../e2e/factories/drive.factory'

// 행 본문이 그려질 때마다 파일 id 별로 센다 — 본문이 다시 그려지면 썸네일도 다시 그려진다.
const thumbRenders = vi.hoisted(() => ({ counts: {} as Record<number, number> }))
vi.mock('@/components/drive/DriveThumbnail', () => ({
  DriveThumbnail: ({ fileId }: { fileId: number }) => {
    thumbRenders.counts[fileId] = (thumbRenders.counts[fileId] ?? 0) + 1
    return <span data-testid={`thumb-${fileId}`} />
  },
}))

const SPACE_ID = 1
const FILES: DriveFile[] = [
  createFile({ id: 21, fileId: 1021, name: 'a.txt' }),
  createFile({ id: 22, fileId: 1022, name: 'b.txt' }),
  createFile({ id: 23, fileId: 1023, name: 'c.txt' }),
]
const FOLDER = createFolder({ id: 77, name: '자료실' })

/** 폴더 1개 + 파일 3개 목록을 띄우고, 공간 조회·목록이 잠잠해진 뒤의 썸네일 렌더 수를 기준값으로 돌려준다. */
async function renderSettledList() {
  thumbRenders.counts = {}
  const view = renderDrivePage(SPACE_ID, {
    handlers: [
      ...FILES.flatMap((file) => [
        http.get(`${API}/files/${file.id}/content`, () => new HttpResponse('x', { headers: { 'Content-Type': 'text/plain' } })),
        ...fileSideHandlers(file.id, {}),
      ]),
      http.get(`${API}/folders/77/path`, () => HttpResponse.json([{ id: 77, name: '자료실' }])),
      ...driveBaseHandlers({ items: () => ({ folders: [FOLDER], files: FILES }) }),
    ],
  })
  // 공간 조회가 끝난 뒤에 기준값을 잡는다 — 늦은 공간 응답이 행 의존성(space)을 바꿔 거짓 실패하지 않게.
  await waitFor(() => expect(document.title).toContain('팀 공간'), { timeout: PAGE_LOAD_TIMEOUT })
  await screen.findByTestId('thumb-23', {}, { timeout: PAGE_LOAD_TIMEOUT })
  return { ...view, before: { ...thumbRenders.counts } }
}

describe('선택이 바뀌어도 행 본문을 다시 그리지 않는다', () => {
  test('행 하나를 선택해도 다른 행 본문을 다시 그리지 않는다', async () => {
    const { user, before, location } = await renderSettledList()
    await user.click(screen.getByTestId('select-file-22'))
    expect(screen.getByTestId('select-file-22')).toBeChecked()
    expect(screen.getByTestId('select-file-21')).not.toBeChecked()
    // 22 도 포함 — 본문은 선택과 무관해 껍데기만 다시 그려진다.
    expect(thumbRenders.counts).toEqual(before)
    // 선택 뒤에도 메모된 행의 폴더 열기가 최신 함수(rowLive, WP-2536)로 동작한다.
    await user.click(screen.getByRole('button', { name: '자료실' }))
    await waitFor(() => expect(location()).toContain('folderId=77'))
  })

  test('전체 선택·해제에 행 본문을 다시 그리지 않는다', async () => {
    const { user, before } = await renderSettledList()
    await user.click(screen.getByTestId('select-all'))
    for (const id of [21, 22, 23]) expect(screen.getByTestId(`select-file-${id}`)).toBeChecked()
    expect(thumbRenders.counts).toEqual(before)
    await user.click(screen.getByTestId('select-all'))
    for (const id of [21, 22, 23]) expect(screen.getByTestId(`select-file-${id}`)).not.toBeChecked()
    expect(thumbRenders.counts).toEqual(before)
  })
})
