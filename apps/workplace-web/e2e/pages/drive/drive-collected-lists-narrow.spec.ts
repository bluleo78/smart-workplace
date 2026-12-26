// 드라이브 「최근」·「별표」·「공유받은 항목」의 좁은 목록(WP-3655) E2E — 1024px 에서 도움말·AI 패널을 열면 고정 폭 열이 파일 이름을 0px 로 누르던 결함을 지킨다.
// 표로 둘지 접을지는 창 폭이 아니라 목록 폭(CSS 컨테이너 쿼리)이 정하므로, 이름 칸의 폭·가로 넘침·접힘 판정은 jsdom 이 잴 수 없다.
import type { Page } from '@playwright/test'

import type { DriveRecentFile, DriveStarredItem, SharedWithMeItem } from '../../../src/types/drive'
import { personalSpace } from '../../factories/drive.factory'
import { mockApi } from '../../fixtures/api-mock'
import { expect, test } from '../../fixtures/auth.fixture'
import { mockHelpBundle, openHelpPanel } from '../../fixtures/help-bundle-mock'
import { expectInside } from '../../fixtures/layout'
import { stableBox } from '../../fixtures/wait'

/** 이름 칸에 남아야 하는 최소 폭(px) — drive-list-narrow 와 같은 값. */
const MIN_NAME_WIDTH = 40
const NAME = '2026년 하반기 전사 사업계획 및 예산 편성안 최종 검토본(경영지원팀 취합).pdf'
const SPACE_NAME = '경영지원 공유 드라이브'
const AT = '2026-11-13T03:00:00Z'

const recent: DriveRecentFile = {
  driveFileId: 101,
  name: NAME,
  mimeType: 'application/pdf',
  sizeBytes: 4_404_019,
  spaceId: 3,
  spaceName: SPACE_NAME,
  folderId: 12,
  folderPath: [{ id: 12, name: '2026 사업계획' }],
  lastAction: 'OPEN',
  lastAt: AT,
  starred: true,
}

// 원본 유실(available=false) — 이름 옆 배지가 이름 자리를 더 가져가는 가장 빠듯한 경우.
const starred: DriveStarredItem = {
  kind: 'FILE',
  id: 70,
  name: NAME,
  mimeType: 'application/pdf',
  sizeBytes: 4_404_019,
  fileId: 970,
  category: 'DOCUMENT',
  versionCount: 1,
  available: false,
  folderCount: null,
  fileCount: null,
  parentFolderId: 12,
  path: '경영지원/2026 사업계획',
  spaceId: 3,
  spaceName: SPACE_NAME,
  updatedAt: AT,
  starredAt: AT,
}

const shared: SharedWithMeItem = {
  shareLinkId: 5,
  kind: 'FILE',
  name: NAME,
  mimeType: 'application/pdf',
  sizeBytes: 4_404_019,
  folderCount: null,
  fileCount: null,
  spaceName: SPACE_NAME,
  sharedBy: '김공유',
  lastOpenedAt: AT,
  openable: true,
  hasPassword: false,
  token: 'token-5',
}

interface ListCase {
  title: string
  url: string
  api: string
  body: unknown
  list: string
  row: string
  menu: string
  /** 이름 옆 배지와 그다음 칸의 단추 — 배지가 있는 화면만. */
  badge?: { testId: string; next: string }
  folded: RegExp[]
}

/** 화면 셋 — 주소·모킹·행, 그리고 접힌 모양에서 이름 아래에 보여야 하는 글(공간·사람·시각). */
const LISTS: ListCase[] = [
  {
    title: '최근',
    url: '/drive/recent',
    api: '/api/v1/drive/recent',
    body: { items: [recent], nextCursor: null },
    list: 'drive-recent-list',
    row: 'drive-recent-row-101',
    menu: 'drive-recent-menu-101',
    folded: [new RegExp(SPACE_NAME), /내가 열었음/],
  },
  {
    title: '별표',
    url: '/drive/starred',
    api: '/api/v1/drive/starred',
    body: { items: [starred], nextCursor: null },
    list: 'drive-starred-list',
    row: 'drive-starred-row-file-70',
    menu: 'drive-starred-menu-file-70',
    badge: { testId: 'drive-starred-missing-file-70', next: 'drive-starred-star-file-70' },
    folded: [new RegExp(`${SPACE_NAME} · `)],
  },
  {
    title: '공유받은 항목',
    url: '/drive/shared',
    api: '/api/v1/drive/shared-with-me',
    body: [shared],
    list: 'drive-shared-list',
    row: 'drive-shared-row-5',
    menu: 'drive-shared-menu-5',
    folded: [/김공유 · /],
  },
]

/** 여는 패널과 그 기대 폭(px). storage 는 기억된 패널 폭. */
const PANELS: { title: string; toggle: string; testId: string; width: number; storage?: Record<string, string> }[] = [
  { title: '도움말', toggle: 'help-toggle', testId: 'help-panel', width: 360 },
  { title: 'AI', toggle: 'chat-launcher', testId: 'ai-side-panel', width: 380 },
  { title: '600px 도움말', toggle: 'help-toggle', testId: 'help-panel', width: 600, storage: { 'help-panel-width': '600' } },
  // 왼쪽 앱 메뉴까지 펼친 가장 좁은 목록 — 파일 아이콘을 숨겨 이름 자리를 남긴다.
  {
    title: '앱 메뉴를 펼친 600px 도움말',
    toggle: 'help-toggle',
    testId: 'help-panel',
    width: 600,
    storage: { 'help-panel-width': '600', 'app-rail-expanded': 'true' },
  },
]

/** 패널이 기대한 폭으로 열렸는지 — 기억 값이 무시되면 600px 경우가 기본 폭 경우와 같은 것을 재게 된다. */
async function expectWidth(page: Page, testId: string, width: number) {
  await expect
    .poll(async () => Math.round((await page.getByTestId(testId).boundingBox())?.width ?? 0), { message: `${testId} 폭` })
    .toBe(width)
}

/** API 를 모킹하고 1024px 창에서 목록 화면을 연 뒤 행·이름·머리 줄·접힌 글을 돌려준다. */
async function open(page: Page, target: ListCase, storage: Record<string, string> = {}) {
  await mockApi(page, 'GET', '/api/v1/drive/spaces', [personalSpace()])
  await mockApi(page, 'GET', '/api/v1/drive/quota', { usedBytes: 0, quotaBytes: 1024 ** 3 })
  // 사이드바가 개수를 부른다 — 「공유받은 항목」 화면이면 아래 target 모킹이 덮어쓴다.
  await mockApi(page, 'GET', '/api/v1/drive/shared-with-me', [])
  await mockApi(page, 'GET', target.api, target.body)
  await mockHelpBundle(page)
  await page.addInitScript((entries) => {
    for (const [key, value] of Object.entries(entries)) window.localStorage.setItem(key, value)
  }, storage)
  await page.setViewportSize({ width: 1024, height: 768 })
  await page.goto(target.url)
  const list = page.getByTestId(target.list)
  const row = page.getByTestId(target.row)
  await expect(row).toBeVisible()
  return {
    list,
    row,
    name: row.getByRole('button', { name: NAME, exact: true }),
    // 숨은 머리 줄은 접근성 트리에서 빠져 getByRole 로 찾으면 첫 데이터 행이 잡힌다 — DOM 순서로 찾는다.
    header: list.locator('[role="row"]').first(),
    folded: target.folded.map((text) => row.locator('p').getByText(text)),
  }
}

test.describe('좁은 드라이브 모아 보기 목록', { tag: '@layout' }, () => {
  // 열 수 없는 행은 이름이 단추가 아니라 글자이고 옆에 줄지 않는 배지가 붙는다 — 가장 좁은 목록에서도 이름이 남아야 한다.
  test('공유받은 항목 — 600px 패널에서도 「열 수 없음」 배지가 이름을 밀어내지 않는다', async ({ authenticatedPage: page }) => {
    const target = { ...LISTS[2], body: [{ ...shared, openable: false, token: null }] }
    const { row } = await open(page, target, { 'help-panel-width': '600' })
    await openHelpPanel(page)
    await expectWidth(page, 'help-panel', 600)

    expect((await stableBox(row.getByText(NAME, { exact: true }), '이름')).width).toBeGreaterThanOrEqual(MIN_NAME_WIDTH)
    // 배지는 이름 아래 줄에 있고 ⋯ 단추 쪽으로 넘치지 않는다 — 칸 사이로 삐져나온 배지는 행의 가로 넘침으로는 잡히지 않는다.
    const badge = await stableBox(page.getByTestId('drive-shared-closed-5'), '배지')
    const nameBox = await stableBox(row.getByText(NAME, { exact: true }), '이름')
    const menu = await stableBox(page.getByTestId('drive-shared-menu-5'), '⋯')
    expect(badge.y).toBeGreaterThanOrEqual(nameBox.y + nameBox.height - 1)
    expect(badge.x + badge.width).toBeLessThanOrEqual(menu.x)
  })

  for (const target of LISTS) {
    for (const panel of PANELS) {
      test(`${target.title} — ${panel.title} 패널을 열면 목록이 접혀 이름이 읽힌다`, async ({ authenticatedPage: page }) => {
        const { list, row, name, header, folded } = await open(page, target, panel.storage)
        await page.getByTestId(panel.toggle).click()
        await expectWidth(page, panel.testId, panel.width)

        expect((await stableBox(name, '이름')).width).toBeGreaterThanOrEqual(MIN_NAME_WIDTH)
        expect(await row.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(0)
        await expect(header).toBeHidden()
        for (const line of folded) await expect(line).toBeVisible()
        await expectInside(page.getByTestId(target.menu), list)
        // 배지는 줄지 않아 칸 밖으로 삐져나올 수 있다 — 다음 칸의 단추를 덮지 않는다.
        if (target.badge) {
          const badge = await stableBox(page.getByTestId(target.badge.testId), '배지')
          const next = await stableBox(page.getByTestId(target.badge.next), '배지 다음 단추')
          expect(badge.x + badge.width).toBeLessThanOrEqual(next.x)
        }
      })
    }

    test(`${target.title} — 패널을 닫은 1024px 에서는 표 모양 그대로다`, async ({ authenticatedPage: page }) => {
      const { header, folded } = await open(page, target)

      await expect(header).toBeVisible()
      for (const line of folded) await expect(line).toBeHidden()
    })
  }
})
