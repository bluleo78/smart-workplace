// WP-2536: 드라이브 목록에서 미리보기(?preview)를 열고 닫아도 목록 행을 다시 그리지 않는다(행 묶음 useMemo) — 그리고 메모된 행이
// 낡은 클로저를 부르지 않는다(선택 체크 반영·폴더 열기). 파일이 수백 개일 때 클릭 한 번이 행 전체 재렌더로 느려지던 것을 지킨다.
// WP-2880: 행 선택·전체 선택·해제가 바뀌어도 선택과 무관한 행 본문(썸네일·이름 단추·작업 묶음)을 다시 그리지 않는다 — 같은 렌더 수 세기 목을 쓰므로 이 파일에 모은다.
// 행 메모는 DrivePage 가 만드는 rowEnv·rowLive 와 함께 움직여야 의미가 있어 행 컴포넌트만 띄우지 않고 DrivePage 를 renderScreen(renderDrivePage)으로 띄운다.
import { screen, waitFor } from '@testing-library/react'
import { http, HttpResponse, type RequestHandler } from 'msw'
import { describe, expect, test, vi } from 'vitest'

import { API, driveBaseHandlers, fileSideHandlers, renderDrivePage } from '@/test/kits/drive/testkit-b6'
import { PAGE_LOAD_TIMEOUT } from '@/test/renderPage'
import type { DriveFile } from '@/types/drive'

import { createFile, createFolder } from '../../../e2e/factories/drive.factory'

// 행이 그려질 때마다 파일 id 별로 센다 — 행(DrivePage 의 행 묶음)이 다시 그려지면 이 썸네일도 다시 그려진다.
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

/** 폴더 1개 + 파일 3개 목록 — 파일마다 본문·부속 조회를 준다. extraHandlers 는 테스트별 쓰기 요청 핸들러(앞에 두어 먼저 맞는다). */
function renderList(starredIds: Set<number> = new Set(), extraHandlers: RequestHandler[] = []) {
  thumbRenders.counts = {}
  return renderDrivePage(SPACE_ID, {
    handlers: [
      ...extraHandlers,
      ...FILES.flatMap((file) => [
        http.get(`${API}/files/${file.id}/content`, () => new HttpResponse('x', { headers: { 'Content-Type': 'text/plain' } })),
        ...fileSideHandlers(file.id, {}),
      ]),
      http.get(`${API}/folders/77/path`, () => HttpResponse.json([{ id: 77, name: '자료실' }])),
      // 별표를 건 파일은 목록을 다시 받아도 starred 로 내려준다(서버가 별표를 기억하는 것처럼).
      ...driveBaseHandlers({ items: () => ({ folders: [FOLDER], files: FILES.map((file) => ({ ...file, starred: starredIds.has(file.id) })) }) }),
    ],
  })
}

/** 목록을 띄우고, 공간 조회·목록이 잠잠해진 뒤의 썸네일 렌더 수를 기준값으로 돌려준다(이후 단언은 이 값과 같아야 한다). */
async function renderSettledList() {
  const view = renderList()
  // 공간 조회가 끝난 뒤에 기준값을 잡는다 — 늦은 공간 응답이 행 의존성(space)을 바꿔 거짓 실패하지 않게.
  await waitFor(() => expect(document.title).toContain('팀 공간'), { timeout: PAGE_LOAD_TIMEOUT })
  await screen.findByTestId('thumb-23', {}, { timeout: PAGE_LOAD_TIMEOUT })
  return { ...view, before: { ...thumbRenders.counts } }
}

/** 파일 a.txt 의 미리보기를 열었다가 Esc 로 닫는다 — 이후 단언은 「미리보기를 거친 뒤」의 메모된 행을 본다. */
async function openThenClosePreview(user: ReturnType<typeof renderList>['user']) {
  await user.click(await screen.findByRole('button', { name: 'a.txt' }, { timeout: PAGE_LOAD_TIMEOUT }))
  await screen.findByTestId('preview-body')
  await user.keyboard('{Escape}')
  await waitFor(() => expect(screen.queryByTestId('preview-body')).not.toBeInTheDocument())
}

describe('미리보기를 여닫아도 목록 행이 안정적이다', () => {
  // 미리보기를 열면 ?preview URL 이 바뀌어 DrivePage 가 다시 그려지지만, 행 묶음은 그대로 둔다.
  test('미리보기를 열어도 파일 행을 다시 그리지 않는다', async () => {
    const { user, before } = await renderSettledList()
    await user.click(screen.getByRole('button', { name: 'a.txt' }))
    await screen.findByTestId('preview-body')
    expect(thumbRenders.counts).toEqual(before)
  })

  // 메모된 행의 체크박스가 낡은 선택 집합을 보여 주지 않는다.
  test('미리보기를 열고 닫은 뒤에도 선택 체크가 행에 반영된다', async () => {
    const { user } = renderList()
    await openThenClosePreview(user)
    await user.click(screen.getByTestId('select-file-22'))
    expect(screen.getByTestId('select-file-22')).toBeChecked()
    expect(screen.getByTestId('select-file-21')).not.toBeChecked()
  })

  // 메모된 행의 ⋯ 메뉴 「별표」가 최신 setStar 로 별표 API 를 부른다(낡은 validSid·클로저면 요청이 안 나간다).
  test('미리보기를 열고 닫은 뒤 행 메뉴의 별표가 최신 함수로 동작한다', async () => {
    const starred = new Set<number>()
    const puts: unknown[] = []
    const { user } = renderList(starred, [
      http.put(`${API}/stars`, async ({ request }) => {
        puts.push(await request.json())
        starred.add(22)
        return new HttpResponse(null, { status: 204 })
      }),
    ])
    await openThenClosePreview(user)
    await user.click(screen.getByRole('button', { name: 'b.txt 더보기' }))
    await user.click(await screen.findByRole('menuitem', { name: '별표' }))
    await waitFor(() => expect(puts).toEqual([{ kind: 'FILE', id: 22 }]))
    expect(await screen.findByTestId('drive-row-starred-file-22')).toBeInTheDocument()
  })

  // 메모된 행의 폴더 단추가 최신 openFolder 를 불러 폴더로 들어간다.
  test('미리보기를 열고 닫은 뒤 폴더를 누르면 그 폴더로 들어간다', async () => {
    const { user, location } = renderList()
    await openThenClosePreview(user)
    await user.click(screen.getByRole('button', { name: '자료실' }))
    await waitFor(() => expect(location()).toContain('folderId=77'))
  })
})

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
