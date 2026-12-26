// 드라이브 폴더 목록 창 렌더링(WP-3278) E2E — 파일 1,000건 폴더에서 실제 높이·스크롤·끌기를 브라우저로 지킨다.
// 휴지통 행의 기하(WP-3676)도 여기서 본다. 행 수·aria·초점 고정·거르기처럼 jsdom 으로 판정되는 것은 src/pages/drive/driveRowWindow.test.tsx 에 있다.
import type { Page } from '@playwright/test'

import { createFile, createFolder, createSpace, makeTrashList, personalSpace } from '../../factories/drive.factory'
import { mockApi } from '../../fixtures/api-mock'
import { expect, test } from '../../fixtures/auth.fixture'
import { trackRequests } from '../../fixtures/requests'
import { dropDnd, nextFrame, stableBox, startKeyboardDrag } from '../../fixtures/wait'

const SPACE_ID = 1
const FILE_COUNT = 1000
const folders = [1, 2, 3].map((id) => createFolder({ id, name: `폴더 ${id}` }))
// n 번째(1부터) 파일의 id 는 1000 + n.
const fileId = (n: number) => 1000 + n
const files = Array.from({ length: FILE_COUNT }, (_, i) =>
  createFile({ id: fileId(i + 1), name: `파일 ${String(i + 1).padStart(4, '0')}.txt` }),
)

/** 공간·목록·이동 API 를 모킹하고 루트 폴더를 연다. */
async function open(page: Page, query = '') {
  const space = `/api/v1/drive/spaces/${SPACE_ID}`
  await mockApi(page, 'GET', '/api/v1/drive/spaces', [personalSpace(), createSpace()])
  await mockApi(page, 'GET', space, createSpace())
  await mockApi(page, 'GET', `${space}/items`, { folders, files })
  await mockApi(page, 'PATCH', `${space}/items/move`, null, { status: 204 })
  const moves = trackRequests(page, 'PATCH', `${space}/items/move`)
  await page.goto(`/drive/spaces/${SPACE_ID}${query}`)
  // 스크롤 위치와 무관하게 목록이 그려졌는지만 본다 — 특정 행은 ?highlight 등으로 곧 창 밖에 나갈 수 있다.
  await expect(page.locator('li[data-index]').first()).toBeAttached()
  return { moves, scroller: page.getByTestId('drive-dropzone') }
}

/** 스크롤 영역에 걸친 행들의 기하 — 행 순번(data-index) 순. */
function geometry(page: Page) {
  return page.getByTestId('drive-dropzone').evaluate((el) => {
    const view = el.getBoundingClientRect()
    const rows = [...el.querySelectorAll<HTMLElement>('li[data-index]')]
      .map((li) => {
        const r = li.getBoundingClientRect()
        return { index: Number(li.dataset.index), testId: li.dataset.testid!, top: r.top, bottom: r.bottom, height: r.height }
      })
      .filter((r) => r.bottom > view.top && r.top < view.bottom)
      .sort((a, b) => a.index - b.index)
    const center = document.elementFromPoint(view.left + view.width / 2, view.top + view.height / 2)
    return { top: view.top, bottom: view.bottom, rows, centerTestId: center?.closest<HTMLElement>('li[data-index]')?.dataset.testid ?? null }
  })
}

/** 화면 안에 빈 곳이 없다 — 가운데가 행 위이고, 걸친 행이 위에서 아래까지 순번대로 행 높이 간격으로 이어진다. */
async function expectNoGap(page: Page, { toBottom = true, atTop = false } = {}) {
  await expect(async () => {
    const g = await geometry(page)
    expect(g.centerTestId, '화면 세로 중앙의 행').not.toBeNull()
    // 맨 위(atTop)에서는 목록 위의 여백·열 머리글이 화면 위 끝을 차지하므로, 대신 첫 행(순번 0)부터 보이는지 본다.
    if (atTop) expect(g.rows[0].index, '첫 행부터 보인다').toBe(0)
    else expect(g.rows[0].top, '맨 위 행이 화면 위 끝을 덮는다').toBeLessThanOrEqual(g.top + 1)
    if (toBottom) expect(g.rows[g.rows.length - 1].bottom, '맨 아래 행이 화면 아래 끝을 덮는다').toBeGreaterThanOrEqual(g.bottom - 1)
    for (let i = 1; i < g.rows.length; i++) {
      expect(g.rows[i].index).toBe(g.rows[i - 1].index + 1)
      expect(Math.abs(g.rows[i].top - g.rows[i - 1].top - g.rows[i - 1].height), '이웃 행 간격 = 행 높이').toBeLessThanOrEqual(1)
    }
  }).toPass()
}

/** 스크롤 길이의 ratio 지점으로 내리고, 화면 가운데에 온 행의 testid 를 돌려준다. */
async function scrollToRatio(page: Page, ratio: number) {
  await page.getByTestId('drive-dropzone').evaluate((el, r) => {
    el.scrollTop = (el.scrollHeight - el.clientHeight) * r
  }, ratio)
  await expectNoGap(page)
  // scroll 이벤트에 걸린 창 갱신·위치 기록이 끝난 뒤에 이어서 조작한다.
  await nextFrame(page)
  return (await geometry(page)).centerTestId!
}

const idOf = (testId: string) => Number(testId.split('-').pop())

test.describe('드라이브 목록 창 렌더링 — 기하', { tag: '@layout' }, () => {
  test('1,000건 폴더는 화면 근처 행만 그리고, 끝까지 내려도 빈 곳 없이 마지막 파일이 보인다', async ({ authenticatedPage: page }) => {
    await page.setViewportSize({ width: 1280, height: 800 })
    await open(page)
    await expect(page.getByTestId(`drive-row-file-${fileId(1)}`)).toBeVisible()
    expect(await page.locator('li[data-index]').count()).toBeLessThan(80)

    await scrollToRatio(page, 0.5)
    expect(await page.locator('li[data-index]').count()).toBeLessThan(80)

    await page.getByTestId('drive-dropzone').evaluate((el) => {
      el.scrollTop = el.scrollHeight
    })
    const last = page.getByTestId(`drive-row-file-${fileId(FILE_COUNT)}`)
    await expect(last).toBeInViewport({ ratio: 1 })
    // 끝에서는 마지막 행 아래에 여백이 올 수 있어 아래 끝은 보지 않는다.
    await expectNoGap(page, { toBottom: false })
    expect(await page.locator('li[data-index]').count()).toBeLessThan(80)
  })

  test('휴대폰 폭에서도 중간까지 내렸을 때 화면 안에 빈 곳이 없다', async ({ authenticatedPage: page }) => {
    await page.setViewportSize({ width: 390, height: 844 })
    await open(page)
    await expect(page.getByTestId(`drive-row-file-${fileId(1)}`)).toBeVisible()
    await scrollToRatio(page, 0.5)
    expect(await page.locator('li[data-index]').count()).toBeLessThan(80)
  })

  test('내린 채 행을 체크해 선택 막대가 생겨도 그 행이 제자리에 있다', async ({ authenticatedPage: page }) => {
    await page.setViewportSize({ width: 1280, height: 800 })
    const { scroller } = await open(page)
    const testId = await scrollToRatio(page, 0.5)
    const row = page.getByTestId(testId)
    const before = await stableBox(row, testId)
    const scrollBefore = await scroller.evaluate((el) => el.scrollTop)

    await page.getByTestId(`select-file-${idOf(testId)}`).check()
    await expect(page.getByTestId('bulk-toolbar')).toBeVisible()
    await nextFrame(page)

    const after = await stableBox(row, testId)
    expect(Math.abs(after.y - before.y), '체크 전후 행 위치 차이(px)').toBeLessThanOrEqual(2)
    // 막대가 목록 위에 끼어 든 만큼 스크롤을 옮겨 맞춘 것이다 — 막대가 스크롤 밖이면 이 테스트가 아무것도 지키지 못한다.
    expect(await scroller.evaluate((el) => el.scrollTop)).toBeGreaterThan(scrollBefore + 20)
  })

  test('?highlight 로 깊은 파일에 도착하면 그 행이 화면 안에 보인다', async ({ authenticatedPage: page }) => {
    await page.setViewportSize({ width: 1280, height: 800 })
    await open(page, `?highlight=${fileId(900)}`)
    const row = page.getByTestId(`drive-row-file-${fileId(900)}`)
    await expect(row).toHaveAttribute('data-highlighted', 'true')
    await expect(row).toBeInViewport({ ratio: 1 })
    await expectNoGap(page)
  })
})

test.describe('드라이브 목록 창 렌더링 — 이름 변경', { tag: '@input' }, () => {
  test('키보드로 이름을 바꿔 행이 맨 끝으로 옮겨 가도 목록은 제자리이고 초점은 그 행으로 돌아온다', async ({ authenticatedPage: page }) => {
    await page.setViewportSize({ width: 1280, height: 800 })
    const { scroller } = await open(page)
    const testId = await scrollToRatio(page, 0.5)
    const id = idOf(testId)
    const row = page.getByTestId(testId)
    // 이름이 바뀐 뒤의 목록 — 그 파일이 이름순 맨 끝이다.
    const renamed = { ...files.find((f) => f.id === id)!, name: '힣.txt' }
    await mockApi(page, 'PATCH', `/api/v1/drive/files/${id}`, renamed)
    const before = await geometry(page)

    await row.getByRole('button', { name: /더보기$/ }).focus()
    await page.keyboard.press('Enter')
    await page.getByRole('menuitem', { name: '이름 변경' }).press('Enter')
    // 메뉴가 닫히며 트리거에 초점을 주는 일이 끝난 뒤에 저장한다 — 사람의 입력 속도에서는 늘 그렇다.
    await expect(page.locator('[role="menu"]')).toHaveCount(0)
    await page.getByTestId('rename-dialog-input').fill('힣.txt')
    await mockApi(page, 'GET', `/api/v1/drive/spaces/${SPACE_ID}/items`, { folders, files: [...files.filter((f) => f.id !== id), renamed] })
    await page.keyboard.press('Enter')

    await expect(page.getByTestId('rename-dialog-input')).toHaveCount(0)
    await expect(row).toHaveAttribute('aria-posinset', String(folders.length + FILE_COUNT))
    await expect(row.getByRole('button', { name: '힣.txt 더보기' })).toBeFocused()
    await expect(row).not.toBeInViewport()
    // 앞쪽 행은 그대로라 맨 위 행도 같은 자리다.
    const after = await geometry(page)
    expect(after.rows[0].testId).toBe(before.rows[0].testId)
    expect(Math.abs(after.rows[0].top - before.rows[0].top), '이름 변경 전후 맨 위 행 위치 차이(px)').toBeLessThanOrEqual(2)
  })
})

test.describe('드라이브 목록 창 렌더링 — 끌어 옮기기', { tag: '@input' }, () => {
  test.beforeEach(async ({ authenticatedPage: page }) => {
    await page.setViewportSize({ width: 1280, height: 800 })
  })

  test('깊은 파일 행을 Space 로 집어 방향키로 첫 폴더에 놓으면 그 폴더로 옮긴다', async ({ authenticatedPage: page }) => {
    const { moves } = await open(page)
    const testId = await scrollToRatio(page, 0.5)
    const firstFolder = page.getByTestId('drive-row-folder-1')
    // 집기 전에는 폴더 행이 창 밖이라 DOM 에 없다.
    await expect(firstFolder).toHaveCount(0)

    await startKeyboardDrag(page.getByTestId(testId), async () => {
      await expect(page.getByTestId('drive-drag-overlay')).toBeVisible()
      await expect(firstFolder).toHaveAttribute('data-drop-state', 'allowed')
    })
    await page.keyboard.press('ArrowDown')
    await expect(firstFolder).toHaveAttribute('data-drop-state', 'over')
    await expect(firstFolder).toBeInViewport()
    await page.keyboard.press('Space')

    await moves.waitFor(1)
    expect(moves.lastBody()).toEqual({ fileIds: [idOf(testId)], folderIds: [], targetFolderId: 1, expectedSource: { folderId: null } })
  })

  test('깊은 파일 행을 마우스로 끌어 목록 위로 자동 스크롤해 폴더에 놓을 수 있다', async ({ authenticatedPage: page }) => {
    // 자동 스크롤이 맨 위까지 올라가기를 기다려 부하가 크면 기본 시간을 넘긴다.
    test.slow()
    const { moves, scroller } = await open(page)
    // 자동 스크롤이 올라갈 거리를 몇 초 안에 끝나게 150번째 파일 근처에서 시작한다.
    const testId = await scrollToRatio(page, 0.15)
    const source = page.getByTestId(testId)
    const box = await stableBox(source, testId)
    const view = await stableBox(scroller, 'drive-dropzone')
    const x = box.x + 40
    const y = box.y + box.height / 2
    await page.mouse.move(x, y)
    await page.mouse.down()
    await page.mouse.move(x + 8, y - 8, { steps: 4 })
    await expect(page.getByTestId('drive-drag-overlay')).toBeVisible()
    // 누를 때 생긴 초점을 뗀다 — 초점 행 고정이 끄는 행을 함께 붙들면 「끄는 행」 고정만으로 남는지 볼 수 없다.
    await source.evaluate((el: HTMLElement) => el.blur())

    // 위 끝 가까이에 두고 맨 위까지 저절로 올라가기를 기다린다.
    await page.mouse.move(x, view.y + 10, { steps: 10 })
    await expect.poll(() => scroller.evaluate((el) => el.scrollTop), { timeout: 20_000 }).toBe(0)
    const folder = await stableBox(page.getByTestId('drive-row-folder-2'), 'drive-row-folder-2')
    await page.mouse.move(folder.x + folder.width / 2, folder.y + folder.height / 2, { steps: 10 })
    await expect(page.getByTestId('drive-row-folder-2')).toHaveAttribute('data-drop-state', 'over')
    // 끄는 원본은 창 밖이어도 DOM 에 남는다.
    await expect(source).toBeAttached()
    await expect(source).not.toBeInViewport()
    await dropDnd(page)

    await moves.waitFor(1)
    expect(moves.lastBody()).toEqual({ fileIds: [idOf(testId)], folderIds: [], targetFolderId: 2, expectedSource: { folderId: null } })
  })
})

test.describe('드라이브 목록 창 렌더링 — 폴더 이동', { tag: '@layout' }, () => {
  // 폴더 1 — 루트와 행 수가 같고 id·이름만 다르다. 폴더 2 — 60행이라 창 렌더링이 꺼지지만 스크롤은 된다.
  const sub = {
    folders: folders.map((f) => createFolder({ id: 100 + f.id, name: `하위 ${f.name}` })),
    files: files.map((f) => createFile({ id: f.id + 4000, name: `하위 ${f.name}` })),
  }
  const small = {
    folders: [],
    files: Array.from({ length: 60 }, (_, i) => createFile({ id: 9001 + i, name: `작은 ${String(i + 1).padStart(2, '0')}.txt` })),
  }
  const listByParent: Record<string, object> = { '': { folders, files }, '1': sub, '2': small }
  const folderUrl = (id: number, query = '') => `/drive/spaces/${SPACE_ID}?folderId=${id}${query}`

  test.beforeEach(async ({ authenticatedPage: page }) => {
    await page.setViewportSize({ width: 1280, height: 800 })
    await mockApi(page, 'GET', '/api/v1/drive/spaces', [personalSpace(), createSpace()])
    await mockApi(page, 'GET', `/api/v1/drive/spaces/${SPACE_ID}`, createSpace())
    await page.route(
      (url) => url.pathname === `/api/v1/drive/spaces/${SPACE_ID}/items`,
      (route) => route.fulfill({ json: listByParent[new URL(route.request().url()).searchParams.get('parentId') ?? ''] }),
    )
    for (const id of [1, 2]) await mockApi(page, 'GET', `/api/v1/drive/folders/${id}/path`, [{ id, name: `폴더 ${id}` }])
  })

  const scrollTopOf = (page: Page) => page.getByTestId('drive-dropzone').evaluate((el) => el.scrollTop)

  /** 새로 고침 없이 앱 안에서 주소를 옮긴다 — 새로 고침이면 스크롤이 어차피 0 이라 아무것도 지키지 못한다. */
  const navigateInApp = (page: Page, url: string) =>
    page.evaluate((to) => {
      history.pushState(null, '', to)
      dispatchEvent(new PopStateEvent('popstate'))
    }, url)

  test('내린 채 다른 폴더를 열고, 다시 뒤로 가도 목록이 맨 위부터 빈 곳 없이 보인다', async ({ authenticatedPage: page }) => {
    await page.goto(folderUrl(1))
    const subFirst = page.getByTestId('drive-row-folder-101')
    await expect(subFirst).toBeVisible()
    await scrollToRatio(page, 0.5)

    await page.getByTestId('drive-root').click()
    await expect(page.getByTestId('drive-row-folder-1')).toBeInViewport()
    await expect.poll(() => scrollTopOf(page)).toBe(0)
    await expectNoGap(page, { atTop: true })

    // 뒤로 가기의 폴더 1 은 캐시돼 있어 새 목록을 기다리지 않는 경로다.
    await scrollToRatio(page, 0.5)
    await page.goBack()
    await expect(subFirst).toBeInViewport()
    await expect.poll(() => scrollTopOf(page)).toBe(0)
    await expectNoGap(page, { atTop: true })
  })

  test('행이 100개 이하인 폴더로 옮겨도 맨 위부터 보인다', async ({ authenticatedPage: page }) => {
    await page.goto(folderUrl(1))
    await expect(page.getByTestId('drive-row-folder-101')).toBeVisible()
    await scrollToRatio(page, 0.5)

    await navigateInApp(page, folderUrl(2))
    await expect(page.getByTestId('drive-row-file-9001')).toBeInViewport()
    await expect.poll(() => scrollTopOf(page)).toBe(0)
  })

  test('내린 채 ?highlight 가 붙은 다른 폴더로 가면 그 파일이 보인다', async ({ authenticatedPage: page }) => {
    await page.goto(`/drive/spaces/${SPACE_ID}`)
    await expect(page.getByTestId('drive-row-folder-1')).toBeVisible()
    await scrollToRatio(page, 0.5)

    const target = fileId(900) + 4000
    await navigateInApp(page, folderUrl(1, `&highlight=${target}`))
    const row = page.getByTestId(`drive-row-file-${target}`)
    await expect(row).toHaveAttribute('data-highlighted', 'true')
    await expect(row).toBeInViewport({ ratio: 1 })
    await expectNoGap(page)
  })
})

// WP-3676: 휴지통 행 — 이름이 길어도 말줄임되고 원래 경로·삭제 예정 날짜가 가려지지 않는다. 좁으면 이름 아래 줄로 내린다.
test.describe('드라이브 휴지통 행 — 기하', { tag: '@layout' }, () => {
  for (const { width, twoLines } of [{ width: 1280, twoLines: false }, { width: 390, twoLines: true }]) {
    test(`폭 ${width}px 에서 긴 이름은 말줄임되고 경로·날짜가 단추 앞에 다 보이며 행 높이가 같다`, async ({ authenticatedPage: page }) => {
      await page.setViewportSize({ width, height: 800 })
      const space = `/api/v1/drive/spaces/${SPACE_ID}`
      const base = makeTrashList().items[0]
      const longName = `${'아주 긴 보고서 이름 '.repeat(20)}.pdf`
      await mockApi(page, 'GET', '/api/v1/drive/spaces', [personalSpace(), createSpace()])
      await mockApi(page, 'GET', space, createSpace())
      await mockApi(page, 'GET', `${space}/items`, { folders, files: [] })
      await mockApi(page, 'GET', `${space}/trash`, {
        items: [
          { ...base, id: 1, name: longName, originalPath: '기획 산출물' },
          { ...base, id: 2, name: '짧은.txt', originalPath: '아주 긴 폴더 이름 '.repeat(20) },
          { ...base, id: 3, name: '정보 없음.txt', originalPath: '', autoPurgeAt: null },
        ],
      })
      await page.goto(`/drive/spaces/${SPACE_ID}?view=trash`)
      const rows = page.getByTestId('trash-view').getByRole('listitem')
      await expect(rows).toHaveCount(3)

      const clipped = (el: HTMLElement) => el.scrollWidth > el.clientWidth
      const name = rows.nth(0).getByTitle(longName)
      const path = rows.nth(0).getByTitle('기획 산출물')
      const date = rows.nth(0).getByText(/삭제 예정$/)
      expect(await name.evaluate(clipped), '긴 이름은 말줄임').toBe(true)
      expect(await path.evaluate(clipped), '경로는 다 보인다').toBe(false)
      // 이름이 짧으면 경로가 아무리 길어도 이름은 잘리지 않고, 경로만 말줄임된다.
      expect(await rows.nth(1).getByTitle('짧은.txt').evaluate(clipped)).toBe(false)
      expect(await rows.nth(1).getByTitle(/아주 긴 폴더 이름/).evaluate(clipped)).toBe(true)

      const [nameBox, dateBox, restoreBox, longPathDate, restore2] = await Promise.all([
        stableBox(name),
        stableBox(date),
        stableBox(rows.nth(0).getByRole('button', { name: /복원$/ })),
        stableBox(rows.nth(1).getByText(/삭제 예정$/)),
        stableBox(rows.nth(1).getByRole('button', { name: /복원$/ })),
      ])
      expect(dateBox.x + dateBox.width).toBeLessThanOrEqual(restoreBox.x)
      expect(longPathDate.x + longPathDate.width).toBeLessThanOrEqual(restore2.x)
      expect(dateBox.y >= nameBox.y + nameBox.height, '좁으면 이름 아래 줄').toBe(twoLines)

      // 창 렌더링은 모든 행의 높이가 같다고 본다 — 경로·날짜가 없는 행도 같아야 한다. 마지막 행은 divide-y 선(1px)이 없다.
      const heights = await rows.evaluateAll((els) => els.map((el) => el.getBoundingClientRect().height - parseFloat(getComputedStyle(el).borderBottomWidth)))
      expect(new Set(heights).size).toBe(1)
    })
  }
})
