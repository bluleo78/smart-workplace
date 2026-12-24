// 드라이브 끌어 옮기기(WP-364) E2E — 목록 행을 폴더 행·경로(상위 폴더/루트)로 끌어 bulkMove 로 옮긴다.
// 이슈 → 에픽 DnD(epic-dnd.spec)와 같은 마우스 다운→이동(PointerSensor distance:5) 방식으로 끈다.
// 실제 포인터·키보드 끌기(@input)만 남긴다 — 보관된 공간·짧은 클릭·끌기 표식은 src/pages/drive/driveRows.test.tsx(WP-984, WP-2433),
// 휴대폰 폭에서 끌기를 켜지 않음은 src/pages/mobile/driveRowActions.test.tsx, 놓을 수 없는 대상·묶음 판정은 src/lib/driveDnd.test.ts 가 지킨다.
// 서버 거부(409)의 오류 토스트는 실제 끌어 놓기(handleDragEnd → onDragMove)에 묶여 있어 jsdom 에서 분리할 수 없다 — E2E 에 남긴다.
import type { Page } from '@playwright/test'

import type { DriveFile, DriveFolder } from '../../../src/types/drive'
import { createFile, createFolder, createSpace, personalSpace } from '../../factories/drive.factory'
import { expect, test } from '../../fixtures/auth.fixture'
import { trackRequests } from '../../fixtures/requests'
import { dropDnd, stableBox, startKeyboardDrag } from '../../fixtures/wait'

const SPACE_ID = 1
// 화면: 드라이브 / 문서(7) / 기획(8) — 기획 폴더 안에서 끈다.
const DOCS = 7
const PLAN = 8
const MEETING = 11
const REFS = 12
const SPEC = 21
const DESIGN = 22

type MoveBody = { fileIds: number[]; folderIds: number[]; targetFolderId: number | null; expectedSource?: { folderId: number | null } }

// 공간·경로·목록·이동 API 를 모킹한다. 목록은 이동 요청을 반영하는 가변 상태(옮겨진 항목은 기획 폴더에서 빠진다).
async function setup(page: Page, opts: { moveStatus?: number; moveMessage?: string; undoStatus?: number } = {}) {
  const state: { folders: DriveFolder[]; files: DriveFile[] } = {
    folders: [
      createFolder({ id: MEETING, parentId: PLAN, name: '회의록' }),
      createFolder({ id: REFS, parentId: PLAN, name: '참고 자료' }),
    ],
    files: [
      createFile({ id: SPEC, folderId: PLAN, name: '요구사항 정의서.docx' }),
      createFile({ id: DESIGN, folderId: PLAN, name: '화면 설계 v3.pdf' }),
    ],
  }
  // 이동으로 빠졌다가 되돌리기로 돌아오는 항목 보관소.
  const moved: { folders: DriveFolder[]; files: DriveFile[] } = { folders: [], files: [] }
  const json = (body: unknown, status = 200) => ({ status, contentType: 'application/json', body: JSON.stringify(body) })

  await page.route(
    (url) => url.pathname === '/api/v1/drive/spaces',
    (route) => route.fulfill(json([personalSpace(), createSpace()])),
  )
  await page.route(
    (url) => url.pathname === `/api/v1/drive/spaces/${SPACE_ID}`,
    (route) => route.fulfill(json(createSpace())),
  )
  await page.route(
    (url) => url.pathname === `/api/v1/drive/folders/${PLAN}/path`,
    (route) => route.fulfill(json([{ id: DOCS, name: '문서' }, { id: PLAN, name: '기획' }])),
  )
  await page.route(
    (url) => url.pathname === `/api/v1/drive/spaces/${SPACE_ID}/items`,
    (route) => route.fulfill(json(state)),
  )
  await page.route(
    (url) => url.pathname === `/api/v1/drive/spaces/${SPACE_ID}/items/move`,
    (route) => {
      if (opts.moveStatus && opts.moveStatus >= 400) {
        return route.fulfill(json({ message: opts.moveMessage ?? '같은 이름의 항목이 이미 있습니다.' }, opts.moveStatus))
      }
      const body = route.request().postDataJSON() as MoveBody
      if (body.targetFolderId === PLAN) {
        // WP-2522: 그사이 다른 곳으로 옮겨진 항목이 있어 서버가 되돌리기를 거절하는 경우.
        if (opts.undoStatus) {
          return route.fulfill(json({ message: '그사이 다른 곳으로 옮겨진 항목이 있어 옮기지 않았습니다.', errors: { code: 'DRIVE_MOVE_SOURCE_CHANGED' } }, opts.undoStatus))
        }
        // 되돌리기 — 보관소에서 기획 폴더로 복귀.
        state.folders.push(...moved.folders.filter((f) => body.folderIds.includes(f.id)))
        state.files.push(...moved.files.filter((f) => body.fileIds.includes(f.id)))
      } else {
        moved.folders.push(...state.folders.filter((f) => body.folderIds.includes(f.id)))
        moved.files.push(...state.files.filter((f) => body.fileIds.includes(f.id)))
        state.folders = state.folders.filter((f) => !body.folderIds.includes(f.id))
        state.files = state.files.filter((f) => !body.fileIds.includes(f.id))
      }
      return route.fulfill({ status: 204, body: '' })
    },
  )
  const moves = trackRequests(page, 'PATCH', `/api/v1/drive/spaces/${SPACE_ID}/items/move`)
  await page.goto(`/drive/spaces/${SPACE_ID}?folderId=${PLAN}`)
  await expect(page.getByTestId(`drive-row-file-${SPEC}`)).toBeVisible()
  await expect(page.getByTestId(`drive-crumb-${DOCS}`)).toBeVisible()
  return { moves }
}

// 드래그 시작 — 행 아이콘 부근을 잡고 PointerSensor distance:5 를 넘기도록 조금 움직인다.
async function startDrag(page: Page, sourceTestId: string) {
  const box = await stableBox(page.getByTestId(sourceTestId), sourceTestId)
  const x = box.x + 40
  const y = box.y + box.height / 2
  await page.mouse.move(x, y)
  await page.mouse.down()
  await page.mouse.move(x + 8, y + 8, { steps: 4 })
  await expect(page.getByTestId('drive-drag-overlay')).toBeVisible()
}
async function moveOver(page: Page, targetTestId: string) {
  const box = await stableBox(page.getByTestId(targetTestId), targetTestId)
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2, { steps: 10 })
}
async function dragTo(page: Page, sourceTestId: string, targetTestId: string) {
  await startDrag(page, sourceTestId)
  await moveOver(page, targetTestId)
  await dropDnd(page)
}

test.describe('드라이브 끌어 옮기기', () => {
  // dnd-kit 은 놓은 뒤 50ms 타이머로 click 막음을 푼다 — 부하로 그 타이머가 늦어도 놓은 직후의 「되돌리기」가 삼켜지지 않아야 한다.
  // 그 해제 타이머(document 리스너를 모두 떼는 50ms 타이머)만 800ms 로 늦춰 순서를 고정한다(dropDnd 가 해제를 기다리는지 확인).
  test('놓은 뒤 클릭 막음이 늦게 풀려도 되돌리기가 원래 폴더로 옮기고 「되돌렸습니다」와 함께 행이 돌아온다', { tag: '@input' }, async ({ authenticatedPage: page }) => {
    await page.addInitScript(() => {
      const orig = window.setTimeout
      const isDndRelease = (fn: TimerHandler, ms?: number) => ms === 50 && typeof fn === 'function' && String(fn).includes('removeEventListener')
      window.setTimeout = ((fn: TimerHandler, ms?: number, ...a: unknown[]) => orig(fn, isDndRelease(fn, ms) ? 800 : ms, ...a)) as typeof setTimeout
    })
    const { moves } = await setup(page)
    await dragTo(page, `drive-row-file-${SPEC}`, `drive-row-folder-${MEETING}`)
    await expect(page.getByTestId(`drive-row-file-${SPEC}`)).toHaveCount(0)
    await page.getByRole('button', { name: '되돌리기' }).click()
    await moves.waitFor(2)
    expect(moves.lastBody<MoveBody>()).toEqual({ fileIds: [SPEC], folderIds: [], targetFolderId: PLAN, expectedSource: { folderId: MEETING } })
    await expect(page.getByText('되돌렸습니다')).toBeVisible()
    await expect(page.getByTestId(`drive-row-file-${SPEC}`)).toBeVisible()
  })

  test('파일을 폴더 행에 놓으면 그 폴더로 옮기고 되돌리기 토스트를 보인다', { tag: ['@input', '@smoke'] }, async ({ authenticatedPage: page }) => {
    const { moves } = await setup(page)
    await dragTo(page, `drive-row-file-${SPEC}`, `drive-row-folder-${MEETING}`)

    await moves.waitFor(1)
    expect(moves.lastBody<MoveBody>()).toEqual({ fileIds: [SPEC], folderIds: [], targetFolderId: MEETING, expectedSource: { folderId: PLAN } })
    await expect(page.getByText('1개 항목을 「회의록」으로 옮겼습니다')).toBeVisible()
    // 재조회로 옮겨진 파일이 목록에서 빠진다.
    await expect(page.getByTestId(`drive-row-file-${SPEC}`)).toHaveCount(0)
  })

  test('드래그 중 폴더 행·상위 경로는 놓을 수 있음, 현재 폴더는 흐림, 포인터 아래는 강조', { tag: '@input' }, async ({ authenticatedPage: page }) => {
    await setup(page)
    await startDrag(page, `drive-row-file-${SPEC}`)
    // 끄는 원본은 흐려지고, 칩은 잡은 항목 이름.
    await expect(page.getByTestId(`drive-row-file-${SPEC}`)).toHaveClass(/opacity-40/)
    await expect(page.getByTestId('drive-drag-overlay')).toHaveText('요구사항 정의서.docx')
    await expect(page.getByTestId(`drive-row-folder-${MEETING}`)).toHaveAttribute('data-drop-state', 'allowed')
    await expect(page.getByTestId('drive-root')).toHaveAttribute('data-drop-state', 'allowed')
    await expect(page.getByTestId(`drive-crumb-${DOCS}`)).toHaveAttribute('data-drop-state', 'allowed')
    await expect(page.getByTestId(`drive-crumb-${PLAN}`)).toHaveClass(/opacity-50/)
    // 파일 행은 대상이 아니다.
    await expect(page.getByTestId(`drive-row-file-${DESIGN}`)).not.toHaveAttribute('data-drop-state')

    await moveOver(page, `drive-row-folder-${REFS}`)
    await expect(page.getByTestId(`drive-row-folder-${REFS}`)).toHaveAttribute('data-drop-state', 'over')
    await page.keyboard.press('Escape')
    await expect(page.getByTestId('drive-drag-overlay')).toHaveCount(0)
    await dropDnd(page)
    // 드래그가 끝나면 표시가 사라진다.
    await expect(page.getByTestId(`drive-row-folder-${REFS}`)).not.toHaveAttribute('data-drop-state')
  })

  test('선택한 묶음을 끌어 경로 루트에 놓으면 선택 전체를 루트로 옮긴다', { tag: '@input' }, async ({ authenticatedPage: page }) => {
    const { moves } = await setup(page)
    await page.getByTestId(`select-file-${DESIGN}`).check()
    await page.getByTestId(`select-folder-${REFS}`).check()

    await startDrag(page, `drive-row-file-${DESIGN}`)
    await expect(page.getByTestId('drive-drag-overlay')).toContainText('화면 설계 v3.pdf')
    await expect(page.getByTestId('drive-drag-overlay')).toContainText('외 1개')
    // 함께 끌리는 폴더는 대상이 될 수 없다.
    await expect(page.getByTestId(`drive-row-folder-${REFS}`)).not.toHaveAttribute('data-drop-state', 'allowed')
    await moveOver(page, 'drive-root')
    await dropDnd(page)

    await moves.waitFor(1)
    expect(moves.lastBody<MoveBody>()).toEqual({ fileIds: [DESIGN], folderIds: [REFS], targetFolderId: null, expectedSource: { folderId: PLAN } })
    // 루트 단계는 공간 이름으로 보이므로 토스트도 공간 이름으로 알린다(WP-979).
    await expect(page.getByText('2개 항목을 「팀 공간」으로 옮겼습니다')).toBeVisible()
  })

  // 놓을 수 없는 대상의 판정(현재 폴더·끄는 폴더 자신·선택 묶음 안 폴더)은 src/lib/driveDnd.test.ts driveDropState 가 지킨다 — 여기서는 대상이 아닌 곳(파일 행)에
  // 놓으면 요청이 없고, 이어서 허용 대상에 놓으면 그 요청 하나만 가는 실제 배선을 본다(앞 놓기가 요청을 보냈다면 첫 요청이 이것이 아니다).
  // 다른 행(DESIGN)을 선택해 둔 채 선택 밖 행을 끌어, handleDragEnd 가 선택 묶음이 아니라 끈 항목만 넘기는지도 함께 본다(WP-2433 리뷰 후속).
  test('놓을 수 없는 곳(파일 행·현재 폴더·폴더 자신)에 놓으면 요청하지 않고, 이어 선택 밖 행을 허용 대상에 놓으면 그 항목만 옮긴다', { tag: '@input' }, async ({ authenticatedPage: page }) => {
    const { moves } = await setup(page)
    await page.getByTestId(`select-file-${DESIGN}`).check()
    await dragTo(page, `drive-row-file-${SPEC}`, `drive-row-file-${DESIGN}`)
    // 현재 폴더(경로의 마지막 단계)·끄는 폴더 자신에 놓아도 요청이 없다 — handleDragEnd 가 driveDropState 를 실제로 쓰는 배선.
    await dragTo(page, `drive-row-file-${SPEC}`, `drive-crumb-${PLAN}`)
    await dragTo(page, `drive-row-folder-${MEETING}`, `drive-row-folder-${MEETING}`)
    await dragTo(page, `drive-row-folder-${MEETING}`, `drive-row-folder-${REFS}`)
    await moves.waitFor(1)
    expect(moves.count()).toBe(1)
    // 선택한 DESIGN 은 함께 가지 않는다 — 선택 밖 행(회의록)만 옮긴다.
    expect(moves.lastBody<MoveBody>()).toEqual({ fileIds: [], folderIds: [MEETING], targetFolderId: REFS, expectedSource: { folderId: PLAN } })
  })

  test('연달아 옮기면 되돌리기는 마지막 이동만 가리킨다 — 이전 이동의 되돌리기가 남지 않는다', { tag: '@input' }, async ({ authenticatedPage: page }) => {
    const { moves } = await setup(page)
    await dragTo(page, `drive-row-file-${SPEC}`, `drive-row-folder-${MEETING}`)
    await expect(page.getByText('1개 항목을 「회의록」으로 옮겼습니다')).toBeVisible()
    await expect(page.getByTestId(`drive-row-file-${SPEC}`)).toHaveCount(0)
    await dragTo(page, `drive-row-file-${DESIGN}`, `drive-row-folder-${REFS}`)
    await moves.waitFor(2)
    // 새 토스트가 이전 토스트 자리를 대체 — 되돌리기 버튼은 하나뿐이고 두 번째 이동을 되돌린다.
    await expect(page.getByText('1개 항목을 「참고 자료」로 옮겼습니다')).toBeVisible()
    await expect(page.getByText('1개 항목을 「회의록」으로 옮겼습니다')).toHaveCount(0)
    await expect(page.getByRole('button', { name: '되돌리기' })).toHaveCount(1)
    await page.getByRole('button', { name: '되돌리기' }).click()
    await moves.waitFor(3)
    expect(moves.lastBody<MoveBody>()).toEqual({ fileIds: [DESIGN], folderIds: [], targetFolderId: PLAN, expectedSource: { folderId: REFS } })
  })

  test('그사이 다른 곳으로 옮겨진 항목은 되돌리지 않고 그 사실을 알린다', { tag: '@input' }, async ({ authenticatedPage: page }) => {
    const { moves } = await setup(page, { undoStatus: 409 })
    await dragTo(page, `drive-row-file-${SPEC}`, `drive-row-folder-${MEETING}`)
    await expect(page.getByTestId(`drive-row-file-${SPEC}`)).toHaveCount(0)
    await page.getByRole('button', { name: '되돌리기' }).click()
    await moves.waitFor(2)
    await expect(page.getByText('그사이 다른 곳으로 옮겨져 되돌리지 않았습니다')).toBeVisible()
    await expect(page.getByText('되돌렸습니다')).toHaveCount(0)
    await expect(page.getByTestId(`drive-row-file-${SPEC}`)).toHaveCount(0)
  })

  test('서버가 거부하면 사유를 오류 토스트로 보이고 목록은 그대로다', { tag: '@input' }, async ({ authenticatedPage: page }) => {
    const { moves } = await setup(page, { moveStatus: 409 })
    await dragTo(page, `drive-row-file-${SPEC}`, `drive-row-folder-${MEETING}`)
    await moves.waitFor(1)
    await expect(page.getByText('같은 이름의 항목이 이미 있습니다.')).toBeVisible()
    await expect(page.getByText(/옮겼습니다/)).toHaveCount(0)
    await expect(page.getByTestId(`drive-row-file-${SPEC}`)).toBeVisible()
  })

  // WP-3318: 다른 공간으로 가 버렸거나 지워진 항목·대상은 404 — 서버 문구를 보이고 목록을 다시 읽는다.
  test('끌어 놓은 이동이 404 면 사유를 보이고 목록을 다시 읽는다', { tag: '@input' }, async ({ authenticatedPage: page }) => {
    const { moves } = await setup(page, { moveStatus: 404, moveMessage: '드라이브 파일을 찾을 수 없습니다' })
    const lists = trackRequests(page, 'GET', `/api/v1/drive/spaces/${SPACE_ID}/items`)
    await dragTo(page, `drive-row-file-${SPEC}`, `drive-row-folder-${MEETING}`)
    await moves.waitFor(1)
    await expect(page.getByText('드라이브 파일을 찾을 수 없습니다')).toBeVisible()
    await lists.waitFor(1)
    await expect(page.getByText(/옮겼습니다/)).toHaveCount(0)
    await expect(page.getByRole('button', { name: '되돌리기' })).toHaveCount(0)
  })

  test('키보드로도 옮길 수 있다 — Space 로 집고 방향키로 폴더를 고른 뒤 Space', { tag: '@input' }, async ({ authenticatedPage: page }) => {
    const { moves } = await setup(page)
    const row = page.getByTestId(`drive-row-file-${SPEC}`)
    await expect(row).toHaveAttribute('aria-roledescription', '드래그 가능한 항목')
    // 집은 뒤 폴더 행이 놓을 수 있는 대상이 되고 센서가 방향키를 받을 준비가 될 때까지 기다린다.
    await startKeyboardDrag(row, async () => {
      await expect(page.getByTestId('drive-drag-overlay')).toBeVisible()
      await expect(page.getByTestId(`drive-row-folder-${MEETING}`)).toHaveAttribute('data-drop-state', 'allowed')
    })
    // 처음 ↓ 는 첫 폴더 행(회의록), 한 번 더 ↓ 는 참고 자료.
    await page.keyboard.press('ArrowDown')
    await expect(page.getByTestId(`drive-row-folder-${MEETING}`)).toHaveAttribute('data-drop-state', 'over')
    await page.keyboard.press('ArrowDown')
    await expect(page.getByTestId(`drive-row-folder-${REFS}`)).toHaveAttribute('data-drop-state', 'over')
    await page.keyboard.press('Space')
    await moves.waitFor(1)
    expect(moves.lastBody<MoveBody>()).toEqual({ fileIds: [SPEC], folderIds: [], targetFolderId: REFS, expectedSource: { folderId: PLAN } })
    // 옮긴 행이 목록에서 빠져도 포커스는 body 로 빠지지 않고 놓은 폴더 행에 남는다(WP-840).
    await expect(row).toHaveCount(0)
    await expect(page.getByTestId(`drive-row-folder-${REFS}`)).toBeFocused()
  })

  test('키보드로 위 경로로 꺼낼 수 있다', { tag: '@input' }, async ({ authenticatedPage: page }) => {
    const { moves } = await setup(page)
    // 집은 뒤 상위 경로가 놓을 수 있는 대상이 되고 센서가 방향키를 받을 준비가 될 때까지 기다린다.
    await startKeyboardDrag(page.getByTestId(`drive-row-file-${DESIGN}`), async () => {
      await expect(page.getByTestId(`drive-crumb-${DOCS}`)).toHaveAttribute('data-drop-state', 'allowed')
    })
    // 처음 ↑ 는 가장 가까운 상위 경로(문서), 한 번 더 ↑ 는 루트.
    await page.keyboard.press('ArrowUp')
    await expect(page.getByTestId(`drive-crumb-${DOCS}`)).toHaveAttribute('data-drop-state', 'over')
    await page.keyboard.press('ArrowUp')
    await expect(page.getByTestId('drive-root')).toHaveAttribute('data-drop-state', 'over')
    await page.keyboard.press('Enter')
    await moves.waitFor(1)
    expect(moves.lastBody<MoveBody>()).toEqual({ fileIds: [DESIGN], folderIds: [], targetFolderId: null, expectedSource: { folderId: PLAN } })
    // 경로에 놓으면 그 경로 버튼에 포커스가 남는다(WP-840).
    await expect(page.getByTestId(`drive-row-file-${DESIGN}`)).toHaveCount(0)
    await expect(page.getByTestId('drive-root')).toBeFocused()
  })
})
