// 드라이브 「Microsoft 365」(WP-2992) — 사이드바 라이브러리 줄 → /drive/m365/drives/:id?account= → children API → 행 배선 한 건(@wiring).
// 배지·오류 안내·잘림·보기 창·행 메뉴는 src/pages/drive/driveM365.test.tsx, 올리기는 src/pages/drive/m365/m365LibraryUpload.test.tsx 가 지킨다.
// 실제 파일 끌어다 놓기(@input, WP-3310)는 여기서 본다.
// 사이드바 묶음이 「공간」 목록과 같은 모양인지(정렬·간격, @layout)도 여기서 본다. 접기·줄 설명은 vitest.
// 휴대폰 폭의 행 접힘은 e2e/pages/mobile/drive-m365-layout.spec.ts(@layout).
import type { Locator, Page, Route } from '@playwright/test'

import { createSpace, personalSpace } from '../../factories/drive.factory'
import { m365Libraries, sharePointFolder, sharePointItem } from '../../factories/m365Drive.factory'
import { expect, test } from '../../fixtures/auth.fixture'
import { boxOf, expectEndAligned, expectInside, expectStartAligned } from '../../fixtures/layout'

const SPACE_ID = personalSpace().id

/** GET 만 이 본문으로 답하고 그 밖은 다음 route 로 넘긴다. */
const getJson = (body: unknown) => (route: Route) =>
  route.request().method() === 'GET'
    ? route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(body) })
    : route.fallback()

/** 상단 AI 칩으로 옆 패널을 연다. */
async function openAiPanel(page: Page) {
  await page.getByTestId('chat-launcher').click()
  await expect(page.getByTestId('ai-side-panel')).toBeVisible()
}

test('사이드바 Microsoft 365 줄을 누르면 라이브러리 화면이 열리고 children API 결과가 행으로 보인다', { tag: '@wiring' }, async ({ authenticatedPage: page }) => {
  await page.route((u) => u.pathname === '/api/v1/drive/spaces', getJson([personalSpace()]))
  await page.route((u) => u.pathname === '/api/v1/drive/quota', getJson({ usedBytes: 0, quotaBytes: 1024 }))
  await page.route((u) => u.pathname === '/api/v1/drive/shared-with-me', getJson([]))
  await page.route((u) => u.pathname === '/api/v1/drive/m365/libraries', getJson(m365Libraries()))
  const folder = sharePointFolder({
    items: [
      sharePointItem({ id: 'X1', name: '분기 보고서.docx', lastModifiedBy: '김민준' }),
      sharePointItem({ id: 'X2', name: '예산안.xlsx', lastModifiedBy: '박서연' }),
    ],
  })
  await page.route((u) => u.pathname === '/api/v1/drive/m365/drives/b!t1/children', getJson(folder))

  await page.goto('/drive/recent')
  const childrenRequest = page.waitForRequest(
    (req) => req.method() === 'GET' && new URL(req.url()).pathname === '/api/v1/drive/m365/drives/b!t1/children',
  )
  await page.getByTestId('drive-m365-library-b!t1').click()

  await expect(page).toHaveURL(/\/drive\/m365\/drives\/b!t1\?account=7$/)
  expect(new URL((await childrenRequest).url()).searchParams.get('accountId')).toBe('7')
  const row = page.getByTestId('drive-m365-row-X1')
  await expect(row.getByText('분기 보고서.docx')).toBeVisible()
  await expect(row.getByRole('cell', { name: '김민준' })).toBeVisible()
  await expect(page.getByTestId('drive-m365-row-X2')).toBeVisible()
})

test('파일을 목록에 끌어다 놓으면 이름을 확인하고 업로드가 시작된다', { tag: '@input' }, async ({ authenticatedPage: page }) => {
  await page.route((u) => u.pathname === '/api/v1/drive/m365/libraries', getJson(m365Libraries()))
  await page.route((u) => u.pathname === '/api/v1/drive/m365/drives/b!t1/children', getJson(sharePointFolder()))
  const json = (body: unknown, status = 200) => ({ status, contentType: 'application/json', body: JSON.stringify(body) })
  await page.route((u) => u.pathname === '/api/v1/drive/m365/drives/b!t1/upload-checks', (r) => r.fulfill(json({ conflicts: [] })))
  await page.route(
    (u) => u.pathname === '/api/v1/drive/m365/drives/b!t1/upload-sessions',
    (r) => r.fulfill(json({ token: 't1', chunkSize: 10485760, receivedBytes: 0, size: 5 }, 201)),
  )
  await page.route(
    (u) => u.pathname === '/api/v1/drive/m365/upload-sessions/current/chunks',
    (r) => r.fulfill(json({ receivedBytes: 5, item: sharePointItem({ name: '놓은 파일.txt' }) })),
  )
  await page.goto('/drive/m365/drives/b!t1')
  await expect(page.getByTestId('drive-m365-empty')).toBeVisible()

  const started = page.waitForRequest((r) => new URL(r.url()).pathname === '/api/v1/drive/m365/drives/b!t1/upload-sessions')
  const transfer = await page.evaluateHandle(() => {
    const dt = new DataTransfer()
    dt.items.add(new File(['hello'], '놓은 파일.txt', { type: 'text/plain' }))
    return dt
  })
  const zone = page.getByTestId('drive-m365-dropzone')
  await zone.dispatchEvent('dragover', { dataTransfer: transfer })
  await zone.dispatchEvent('drop', { dataTransfer: transfer })

  expect((await started).postDataJSON()).toEqual({ accountId: 7, fileName: '놓은 파일.txt', size: 5, conflict: 'FAIL' })
  await expect(page.getByTestId('drive-upload-panel')).toContainText('1개 업로드 완료')
})

test('Microsoft 365 목록은 「공간」 목록과 아이콘·글자 시작 x, 줄 간격, 머리 단추 오른쪽 끝이 같다', { tag: '@layout' }, async ({ authenticatedPage: page }) => {
  await page.setViewportSize({ width: 1440, height: 900 })
  const lib = (driveId: string) => [{ driveId, name: 'Documents', webUrl: `https://contoso.sharepoint.com/${driveId}` }]
  const [account] = m365Libraries().accounts
  const libraries = m365Libraries({
    accounts: [
      {
        ...account,
        // 맨 위 「내 OneDrive」 줄(WP-3354)도 같은 모양인지 함께 잰다.
        oneDrive: { driveId: 'b!od', name: 'OneDrive', webUrl: 'https://contoso-my.sharepoint.com/personal/kim' },
        teams: [
          { id: 'team-1', name: '마케팅팀', libraries: lib('b!t1') },
          { id: 'team-2', name: '영업팀', libraries: lib('b!t2') },
        ],
        sites: [{ id: 'site-1', name: '인사 사이트', webUrl: 'https://contoso.sharepoint.com/sites/hr', libraries: lib('b!s1') }],
      },
    ],
  })
  await page.route((u) => u.pathname === '/api/v1/drive/spaces', getJson([personalSpace(), createSpace({ id: 2, name: '디자인팀' })]))
  await page.route((u) => u.pathname === '/api/v1/drive/quota', getJson({ usedBytes: 0, quotaBytes: 1024 }))
  await page.route((u) => u.pathname === '/api/v1/drive/shared-with-me', getJson([]))
  await page.route((u) => u.pathname === '/api/v1/drive/m365/libraries', getJson(libraries))
  await page.goto('/drive/recent')

  const spaceRows = page.getByTestId('drive-space-list').getByRole('link')
  const libraryRows = page.getByTestId('drive-m365-libraries').getByRole('link')
  await expect(spaceRows).toHaveCount(2)
  await expect(libraryRows).toHaveCount(4)

  // 아이콘·글자 시작 x
  for (let i = 0; i < 4; i++) {
    await expectStartAligned(libraryRows.nth(i).locator('svg'), spaceRows.first().locator('svg'))
    await expectStartAligned(libraryRows.nth(i).locator('span'), spaceRows.first().locator('span'))
  }

  // 머리 줄 아래 끝 → 첫 줄, 이웃한 줄 사이 간격
  const gap = async (upper: Locator, lower: Locator) => {
    const [a, b] = await Promise.all([boxOf(upper), boxOf(lower)])
    return b.y - (a.y + a.height)
  }
  const spaceHeadGap = await gap(page.getByTestId('drive-spaces-header'), spaceRows.first())
  const libraryHeadGap = await gap(page.getByTestId('drive-m365-header'), libraryRows.first())
  expect(Math.abs(libraryHeadGap - spaceHeadGap), `머리 간격: ${libraryHeadGap} vs ${spaceHeadGap}`).toBeLessThanOrEqual(1)
  const spaceRowGap = await gap(spaceRows.nth(0), spaceRows.nth(1))
  for (let i = 0; i < 3; i++) {
    const rowGap = await gap(libraryRows.nth(i), libraryRows.nth(i + 1))
    expect(Math.abs(rowGap - spaceRowGap), `줄 간격: ${rowGap} vs ${spaceRowGap}`).toBeLessThanOrEqual(1)
  }

  // 셰브론은 「공간」의 + 아이콘과 같은 오른쪽 끝
  await expectEndAligned(
    page.getByTestId('drive-m365-toggle').locator('svg'),
    page.getByRole('button', { name: '팀 공간 만들기' }).locator('svg'),
  )
})

test('「편집」이 들어간 행도 머리 줄과 열이 맞고, 「편집」·⋯ 가 행 안에서 겹치지 않는다(WP-3355)', { tag: '@layout' }, async ({ authenticatedPage: page }) => {
  await page.setViewportSize({ width: 1280, height: 800 })
  await page.route((u) => u.pathname === '/api/v1/drive/m365/libraries', getJson(m365Libraries()))
  const folder = sharePointFolder({ items: [sharePointItem({ id: 'X1', lastModifiedBy: '김민준' })] })
  await page.route((u) => u.pathname === '/api/v1/drive/m365/drives/b!t1/children', getJson(folder))
  await page.goto('/drive/m365/drives/b!t1')

  const row = page.getByTestId('drive-m365-row-X1')
  // 칸 순서 — 이름 · 수정한 사람 · 수정한 날 · 크기 · 메뉴
  const sizeCell = row.getByRole('cell').nth(3)
  await expectStartAligned(page.getByRole('columnheader', { name: '크기' }), sizeCell)
  const edit = page.getByTestId('drive-m365-edit-X1')
  const menu = page.getByTestId('drive-m365-menu-X1')
  await expectInside(edit, row)
  await expectInside(menu, row)
  const [size, e, m] = await Promise.all([boxOf(sizeCell), boxOf(edit), boxOf(menu)])
  // 마지막 칸이 좁으면 오른쪽 정렬이라 「편집」이 크기 칸 쪽으로 밀려난다.
  expect(e.x).toBeGreaterThanOrEqual(size.x + size.width)
  expect(e.x + e.width).toBeLessThanOrEqual(m.x)
})

for (const width of [1280, 1024]) {
  test(`AI 옆 패널을 연 ${width}px 에서도 파일 이름이 넉넉히 보이고 「편집」·⋯ 가 행 안에 있다(WP-3355)`, { tag: '@layout' }, async ({ authenticatedPage: page }) => {
    await page.setViewportSize({ width, height: 800 })
    await page.route((u) => u.pathname === '/api/v1/drive/m365/libraries', getJson(m365Libraries()))
    const name = '2026년 하반기 전사 사업계획 및 예산 편성안 최종 검토본.docx'
    const folder = sharePointFolder({ items: [sharePointItem({ id: 'X1', name, lastModifiedBy: '김민준' })] })
    await page.route((u) => u.pathname === '/api/v1/drive/m365/drives/b!t1/children', getJson(folder))
    await page.goto('/drive/m365/drives/b!t1')

    const row = page.getByTestId('drive-m365-row-X1')
    const list = page.getByTestId('drive-m365-list')
    await expect(row).toBeVisible()
    const before = (await boxOf(list)).width
    await openAiPanel(page)
    // 패널이 목록을 실제로 좁힌 뒤에 잰다.
    await expect.poll(async () => (await boxOf(list)).width).toBeLessThan(before - 200)

    // 고정 폭 열이 이름을 밀어내지 않는다 — 좁은 목록에서는 정보가 이름 아래 한 줄로 내려간다.
    await expect(page.getByTestId('drive-m365-meta-X1')).toBeVisible()
    await expect(page.getByRole('columnheader', { name: '크기' })).toBeHidden()
    const nameButton = row.getByRole('button', { name, exact: true })
    expect((await boxOf(nameButton)).width).toBeGreaterThanOrEqual(150)
    const edit = page.getByTestId('drive-m365-edit-X1')
    const menu = page.getByTestId('drive-m365-menu-X1')
    await expectInside(edit, row)
    await expectInside(menu, row)
    const [n, e, m] = await Promise.all([boxOf(nameButton), boxOf(edit), boxOf(menu)])
    expect(n.x + n.width).toBeLessThanOrEqual(e.x)
    expect(e.x + e.width).toBeLessThanOrEqual(m.x)
    const [scrollWidth, clientWidth] = await list.evaluate((el) => [el.scrollWidth, el.clientWidth])
    expect(scrollWidth).toBeLessThanOrEqual(clientWidth)
  })
}

/** 원본 서비스별로 라이브러리 화면이 그렇게 판정하는 응답 — OneDrive 는 children 응답의 oneDrive 로 가른다(WP-3354). */
const HEADER_SOURCES = [
  { source: 'SharePoint', driveId: 'b!t1', oneDrive: false, webUrl: 'https://contoso.sharepoint.com/sites/mkt/Shared Documents' },
  { source: 'OneDrive', driveId: 'b!od', oneDrive: true, webUrl: 'https://contoso-my.sharepoint.com/personal/kim/Documents' },
]

for (const width of [1280, 1024]) {
  for (const { source, driveId, oneDrive, webUrl } of HEADER_SOURCES) {
    test(`AI 옆 패널을 연 ${width}px 에서도 ${source} 머리 줄 단추가 잘리지 않고 모두 누를 수 있다(WP-3429)`, { tag: '@layout' }, async ({ authenticatedPage: page }) => {
      await page.setViewportSize({ width, height: 800 })
      await page.route((u) => u.pathname === '/api/v1/drive/m365/libraries', getJson(m365Libraries()))
      const folder = sharePointFolder({
        driveId,
        oneDrive,
        folder: sharePointItem({ id: 'ROOT', name: 'Documents', folder: true, childCount: 0, size: null, mimeType: null, webUrl }),
      })
      await page.route((u) => u.pathname === `/api/v1/drive/m365/drives/${driveId}/children`, getJson(folder))
      await page.goto(`/drive/m365/drives/${driveId}`)

      const header = page.getByTestId('page-header')
      const newFolder = page.getByTestId('drive-m365-new-folder')
      const upload = page.getByTestId('drive-m365-upload')
      const open = page.getByTestId('drive-m365-open-sharepoint')
      const more = header.getByTestId('mobile-header-more')
      const expectUnfolded = async () => {
        // 단추(목록 응답)를 먼저 기다린다 — 목록이 오기 전에는 ⋯ 가 없는 것이 당연하다.
        for (const button of [newFolder, upload, open]) await expect(button).toBeVisible()
        await expect(more).toHaveCount(0)
      }
      // 패널을 열기 전 — 자리가 넉넉하면 접지 않는다. 1024px 은 제목 자리가 접는 기준(160px)에 걸쳐 있어 목록이 온 것만 기다린다.
      if (width === 1280) await expectUnfolded()
      else await expect(upload).toBeVisible()

      await openAiPanel(page)
      await expect(more).toBeVisible()
      await expectInside(upload, header)
      await expectInside(more, header)
      // 접은 만큼 폴더 이름이 읽힐 자리가 남고 ⋯ 를 덮지 않는다. 헤더는 한 번에 한 단계씩 줄어 끝날 때까지 기다린다.
      const crumbRoot = page.getByTestId('drive-m365-crumb-root')
      await expect.poll(async () => (await crumbRoot.boundingBox())?.width ?? 0).toBeGreaterThanOrEqual(40)
      const [actions, head, moreBox, crumb] = await Promise.all([
        boxOf(header.locator('[data-ai-actions]')),
        boxOf(header),
        boxOf(more),
        boxOf(crumbRoot),
      ])
      expect(actions.x + actions.width).toBeLessThanOrEqual(head.x + head.width)
      expect(crumb.x + crumb.width).toBeLessThanOrEqual(moreBox.x)

      await more.click()
      const menu = header.getByTestId('mobile-header-more-menu')
      const newFolderItem = menu.getByRole('menuitem', { name: '새 폴더' })
      const openItem = menu.getByRole('menuitem', { name: `${source}에서 열기` })
      for (const item of [newFolderItem, openItem]) {
        await expect(item).toBeInViewport({ ratio: 1 })
        // trial — 누르지 않고 다른 것(AI 옆 패널 등)에 가려지지 않았는지만 본다.
        await item.click({ trial: true })
      }
      await expect(openItem).toHaveAttribute('href', webUrl)

      await newFolderItem.click()
      const dialog = page.getByRole('dialog', { name: '새 폴더' })
      await expect(dialog).toBeVisible()
      await page.keyboard.press('Escape')
      await expect(dialog).toHaveCount(0)
      // 연 단추가 닫힌 ⋯ 안에 있어 초점을 받지 못하면 목록 영역이 받는다.
      await expect(page.getByTestId('drive-m365-dropzone')).toBeFocused()

      await page.getByTestId('ai-panel-close').click()
      await expect(page.getByTestId('ai-side-panel')).toBeHidden()
      // 1280px 은 다시 펼쳐진다. 1024px 은 패널을 닫아도 제목 자리(212px)가 공용 헤더의 복귀 여유(268px, headerDensity.ts)에
      // 못 미쳐 접힌 채 남는다 — 그때는 단추 묶음이 머리 줄 안에 남는지만 본다.
      if (width === 1280) await expectUnfolded()
      else await expectInside(header.locator('[data-ai-actions]'), header)
    })
  }
}

// 패널을 가장 넓게(600px) 끈 1024px 창은 본문이 221px 라 메뉴(224px)도 「업로드」도 그대로는 들어가지 않는다(WP-3429 리뷰 후속).
// 500px(본문 281px)은 「업로드」를 옮겨 폴더 이름 자리를 남기는 폭, 400px(344px)은 「업로드」가 아이콘으로 머리 줄에 남는 폭이다.
for (const { panelWidth, uploadInMenu } of [
  { panelWidth: 600, uploadInMenu: true },
  { panelWidth: 500, uploadInMenu: true },
  { panelWidth: 400, uploadInMenu: false },
]) {
  test(`1024px 창에서 AI 옆 패널을 ${panelWidth}px 로 넓혀도 ⋯ 메뉴와 「업로드」가 잘리지 않는다(WP-3429)`, { tag: '@layout' }, async ({ authenticatedPage: page }) => {
    await page.setViewportSize({ width: 1024, height: 800 })
    await page.route((u) => u.pathname === '/api/v1/drive/m365/libraries', getJson(m365Libraries()))
    const folder = sharePointFolder({
      folder: sharePointItem({ id: 'ROOT', name: 'Documents', folder: true, childCount: 0, size: null, mimeType: null, webUrl: HEADER_SOURCES[0].webUrl }),
    })
    await page.route((u) => u.pathname === '/api/v1/drive/m365/drives/b!t1/children', getJson(folder))
    await page.goto('/drive/m365/drives/b!t1')
    const upload = page.getByTestId('drive-m365-upload')
    await expect(upload).toBeVisible()
    await openAiPanel(page)
    const panel = page.getByTestId('ai-side-panel')
    const [handle, before] = await Promise.all([boxOf(page.getByTestId('ai-resize-handle')), boxOf(panel)])
    const x = handle.x + handle.width / 2
    await page.mouse.move(x, 400)
    await page.mouse.down()
    await page.mouse.move(x - (panelWidth - before.width), 400, { steps: 8 })
    await page.mouse.up()
    await expect.poll(async () => Math.abs((await boxOf(panel)).width - panelWidth)).toBeLessThanOrEqual(2)

    const header = page.getByTestId('page-header')
    const more = header.getByTestId('mobile-header-more')
    const menu = header.getByTestId('mobile-header-more-menu')
    await expect(more).toBeVisible()
    await expect(menu.getByTestId('drive-m365-upload')).toHaveCount(uploadInMenu ? 1 : 0)
    if (!uploadInMenu) {
      await expect(async () => expectInside(upload, header, 0.5)).toPass()
      await upload.click({ trial: true })
    }
    await expect(async () => expectInside(more, header, 0.5)).toPass()
    // 가장 넓힌 600px 에서는 이름 자리까지는 나오지 않는다 — 지금 라이브러리는 사이드바가 알린다.
    if (panelWidth < 600) await expect.poll(async () => (await page.getByTestId('drive-m365-crumb-root').boundingBox())?.width ?? 0).toBeGreaterThanOrEqual(40)

    await more.click()
    const [head, box] = await Promise.all([boxOf(header), boxOf(menu)])
    expect(box.x, '메뉴 왼쪽').toBeGreaterThanOrEqual(head.x)
    expect(box.x + box.width, '메뉴 오른쪽').toBeLessThanOrEqual(head.x + head.width)
    for (const name of ['새 폴더', 'SharePoint에서 열기', ...(uploadInMenu ? ['업로드'] : [])]) {
      const item = menu.getByRole('menuitem', { name })
      await expect(item).toBeInViewport({ ratio: 1 })
      await item.click({ trial: true })
    }
    if (uploadInMenu) {
      // 단추가 ⋯ 안으로 옮겨 가도 파일 고르기가 열린다(입력은 머리 줄에 그대로 있다).
      const chooser = page.waitForEvent('filechooser')
      await menu.getByRole('menuitem', { name: '업로드' }).click()
      await chooser
    }
  })
}

test('원본 주소가 없는 폴더도 AI 옆 패널을 연 1024px 에서 「새 폴더」가 ⋯ 안에 접힌다(WP-3429)', { tag: '@layout' }, async ({ authenticatedPage: page }) => {
  await page.setViewportSize({ width: 1024, height: 800 })
  await page.route((u) => u.pathname === '/api/v1/drive/m365/libraries', getJson(m365Libraries()))
  const folder = sharePointFolder({
    folder: sharePointItem({ id: 'ROOT', name: 'Documents', folder: true, childCount: 0, size: null, mimeType: null, webUrl: null }),
  })
  await page.route((u) => u.pathname === '/api/v1/drive/m365/drives/b!t1/children', getJson(folder))
  await page.goto('/drive/m365/drives/b!t1')
  await expect(page.getByTestId('drive-m365-new-folder')).toBeVisible()
  await openAiPanel(page)

  const header = page.getByTestId('page-header')
  const more = header.getByTestId('mobile-header-more')
  // 보조 단추가 하나뿐이어도 헤더 글자 단추로 나오지 않고 ⋯ 안에 든다(data-keep-menu).
  await expect(more).toBeVisible()
  for (const button of [page.getByTestId('drive-m365-upload'), more]) await expectInside(button, header)
  await more.click()
  await expect(header.getByTestId('mobile-header-more-menu').getByRole('menuitem', { name: '새 폴더' })).toBeInViewport({ ratio: 1 })
})
