// 드라이브 「첨부 모아보기」의 좁은 폭(WP-3656) E2E — 1024px 에서 도움말·AI 패널을 열면 본문이 좁아져 검색칸과 파일 이름이 눌리던 결함을 지킨다.
// 접을지는 창 폭이 아니라 본문 폭(CSS 컨테이너 쿼리)이 정하므로, 줄바꿈·이름 폭·가로 넘침은 jsdom 이 잴 수 없다.
import type { Page } from '@playwright/test'

import type { VirtualAttachment } from '../../../src/types/drive'
import { personalSpace } from '../../factories/drive.factory'
import { mockApi } from '../../fixtures/api-mock'
import { expect, test } from '../../fixtures/auth.fixture'
import { mockHelpBundle, openHelpPanel } from '../../fixtures/help-bundle-mock'
import { trackRequests } from '../../fixtures/requests'
import { stableBox } from '../../fixtures/wait'

/** 이름 칸에 남아야 하는 최소 폭(px) — drive-list-narrow 와 같은 값. */
const MIN_NAME_WIDTH = 40
const PDF_NAME = '2026년 하반기 전사 사업계획 및 예산 편성안 최종 검토본(경영지원팀 취합).pdf'
const PNG_NAME = '2026년 하반기 전사 조직 개편안 설명용 구성도 최종 검토본(경영지원팀 취합).png'
const MAIL_NAME = '2026년 하반기 협력사 견적 비교표 및 계약 조건 정리(구매팀 회신본).xlsx'
const AT = '2026-11-13T03:00:00Z'

/** 행 셋 — 메시지 PDF, 이슈 본문 그림(「· 본문」), 저장 대상이 없는 메일 첨부(빈 자리). */
const ATTACHMENTS: VirtualAttachment[] = [
  {
    fileId: 1,
    name: PDF_NAME,
    mimeType: 'application/pdf',
    sizeBytes: 4_404_019,
    hasThumbnail: false,
    sourceType: 'MESSAGE',
    sourceLabel: '#경영지원',
    deepLink: '/chat/channels/5',
    downloadUrl: '/api/v1/messaging/channels/5/messages/9/attachments/1/content',
    attachedAt: AT,
  },
  {
    fileId: 2,
    name: PNG_NAME,
    mimeType: 'image/png',
    sizeBytes: 4_404_019,
    hasThumbnail: false,
    kind: 'BODY_IMAGE',
    sourceType: 'ISSUE',
    sourceLabel: 'PROJ-123 조직 개편',
    deepLink: '/projects/PROJ/issues/123',
    downloadUrl: '/api/v1/projects/PROJ/issues/123/attachments/2/content',
    attachedAt: AT,
  },
  {
    fileId: null,
    mailAttachmentId: null,
    name: MAIL_NAME,
    mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    sizeBytes: 4_404_019,
    hasThumbnail: false,
    sourceType: 'MAIL',
    sourceLabel: '[견적] 11월 — 김담당',
    deepLink: '/mail/1?messageId=9',
    downloadUrl: '/api/v1/mail/attachments/0/content',
    attachedAt: AT,
  },
]

/** 행 testid 의 id · 파일 이름 · 저장 단추(저장 대상이 없는 메일 행은 빈 자리) testid — ATTACHMENTS 순서 그대로. */
const ROWS = ATTACHMENTS.map(({ fileId, mailAttachmentId, name }) =>
  fileId != null
    ? { id: String(fileId), name, save: `drive-attachment-save-${fileId}` }
    : { id: `mail-${mailAttachmentId}`, name, save: `drive-attachment-save-spacer-mail-${mailAttachmentId}` },
)

/** 여는 패널과 그 기대 폭(px). storage 는 기억된 패널 폭. roomy 는 검색칸·이름이 넉넉해야 하는 경우, iconHidden 은 파일 아이콘까지 숨는 가장 좁은 경우. */
const PANELS: {
  title: string
  toggle: string
  testId: string
  width: number
  storage?: Record<string, string>
  roomy?: boolean
  iconHidden?: boolean
}[] = [
  { title: '도움말', toggle: 'help-toggle', testId: 'help-panel', width: 360, roomy: true },
  { title: 'AI', toggle: 'chat-launcher', testId: 'ai-side-panel', width: 380, roomy: true },
  { title: '600px 도움말', toggle: 'help-toggle', testId: 'help-panel', width: 600, storage: { 'help-panel-width': '600' } },
  // 왼쪽 앱 메뉴까지 펼친 가장 좁은 목록.
  {
    title: '앱 메뉴를 펼친 600px 도움말',
    toggle: 'help-toggle',
    testId: 'help-panel',
    width: 600,
    storage: { 'help-panel-width': '600', 'app-rail-expanded': 'true' },
    iconHidden: true,
  },
  // 칩 줄이 넘치는 폭 — 끝 칩까지 닿아야 한다.
  { title: '앱 메뉴를 펼친 도움말', toggle: 'help-toggle', testId: 'help-panel', width: 360, storage: { 'app-rail-expanded': 'true' } },
]

/** 패널이 기대한 폭으로 열렸는지 — 기억 값이 무시되면 600px 경우가 기본 폭 경우와 같은 것을 재게 된다. */
async function expectWidth(page: Page, testId: string, width: number) {
  await expect
    .poll(async () => Math.round((await page.getByTestId(testId).boundingBox())?.width ?? 0), { message: `${testId} 폭` })
    .toBe(width)
}

/** API 를 모킹하고 1024px 창에서 첨부 모아보기를 연 뒤 검색칸(입력·상자)과 칩 줄, 필터 줄을 돌려준다. */
async function open(page: Page, storage: Record<string, string> = {}) {
  await mockApi(page, 'GET', '/api/v1/drive/spaces', [personalSpace()])
  await mockApi(page, 'GET', '/api/v1/drive/quota', { usedBytes: 0, quotaBytes: 1024 ** 3 })
  await mockApi(page, 'GET', '/api/v1/drive/shared-with-me', [])
  await mockApi(page, 'GET', '/api/v1/drive/attachments', { items: ATTACHMENTS, nextCursor: null })
  await mockHelpBundle(page)
  await page.addInitScript((entries) => {
    for (const [key, value] of Object.entries(entries)) window.localStorage.setItem(key, value)
  }, storage)
  await page.setViewportSize({ width: 1024, height: 768 })
  await page.goto('/drive/attachments')
  await expect(page.getByTestId('drive-attachment-row-1')).toBeVisible()
  const search = page.getByRole('textbox', { name: '파일 이름 검색' })
  const chips = page.getByTestId('drive-attachment-filters')
  return {
    search,
    // 입력 상자 — 돋보기·지우기 단추까지 담는 입력의 부모.
    box: search.locator('..'),
    chips,
    line: chips.locator('..'),
  }
}

/** 상자의 세로 중심 — 두 요소가 같은 줄에 섰는지 본다. */
const middle = (box: { y: number; height: number }) => box.y + box.height / 2

/** 행 하나의 이름 단추와 저장 단추(또는 빈 자리). */
function rowOf(page: Page, target: (typeof ROWS)[number]) {
  const row = page.getByTestId(`drive-attachment-row-${target.id}`)
  return { row, name: row.getByRole('button', { name: target.name, exact: true }), save: page.getByTestId(target.save) }
}

test.describe('좁은 첨부 모아보기', { tag: '@layout' }, () => {
  for (const panel of PANELS) {
    test(`${panel.title} 패널을 열면 검색칸이 아랫줄로 내려가고 파일 이름이 읽힌다`, async ({ authenticatedPage: page }) => {
      const lists = trackRequests(page, 'ANY', /^\/api\/v1\/drive\/attachments/)
      const view = await open(page, panel.storage)
      await page.getByTestId(panel.toggle).click()
      await expectWidth(page, panel.testId, panel.width)

      // 검색칸(입력 상자)은 칩 줄 아래에 있고 필터 줄 안쪽 폭을 다 쓴다.
      const input = await stableBox(view.box, '검색칸')
      const chips = await stableBox(view.chips, '칩 줄')
      const line = await stableBox(view.line, '필터 줄')
      expect(input.y).toBeGreaterThanOrEqual(chips.y + chips.height)
      expect(input.width).toBeGreaterThanOrEqual(line.width - 32 - 1)
      if (panel.roomy) expect(input.width).toBeGreaterThanOrEqual(192)

      for (const target of ROWS) {
        const { row, name, save } = rowOf(page, target)
        const nameBox = await stableBox(name, '이름')
        expect(nameBox.width).toBeGreaterThanOrEqual(MIN_NAME_WIDTH)
        if (panel.roomy) expect(nameBox.width).toBeGreaterThanOrEqual(160)
        expect(await row.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(0)
        const saveBox = await stableBox(save, '저장')
        expect(saveBox.y).toBeGreaterThanOrEqual(nameBox.y + nameBox.height - 1)
        // 넉넉한 경우 둘째 줄은 이름 시작선에서 시작하고 크기와 저장 단추가 한 줄에 선다(행 1 로 본다).
        if (panel.roomy && target.id === '1') {
          const size = await stableBox(row.getByText(/^4\.2\s?MB$/), '크기')
          expect(Math.abs(size.x - nameBox.x)).toBeLessThanOrEqual(2)
          expect(Math.abs(middle(size) - middle(saveBox))).toBeLessThanOrEqual(2)
        }
      }

      // 가장 좁은 목록에서만 파일 아이콘을 숨긴다.
      await expect(page.getByTestId('drive-attachment-type-icon')).toBeVisible({ visible: !panel.iconHidden })

      // 끝 칩을 force 없이 눌러 닿는다.
      await page.getByTestId('drive-attachment-filter-mail').click()
      await expect.poll(() => lists.lastUrl()?.searchParams.get('source')).toBe('MAIL')
    })
  }

  test('패널을 닫은 1024px 에서는 한 줄 모양 그대로다', async ({ authenticatedPage: page }) => {
    const view = await open(page)
    const input = await stableBox(view.box, '검색칸')
    const chips = await stableBox(view.chips, '칩 줄')
    expect(Math.abs(middle(input) - middle(chips))).toBeLessThanOrEqual(2)
    for (const target of ROWS) {
      const { name, save } = rowOf(page, target)
      expect(Math.abs(middle(await stableBox(name, '이름')) - middle(await stableBox(save, '저장')))).toBeLessThanOrEqual(2)
    }
  })

  test('검색하던 중 패널을 열어도 입력한 글이 남고 이어 칠 수 있다', async ({ authenticatedPage: page }) => {
    const { search } = await open(page)
    await search.fill('예산')
    await openHelpPanel(page)
    await expectWidth(page, 'help-panel', 360)

    await expect(search).toHaveValue('예산')
    await search.click()
    await search.press('End')
    await page.keyboard.type('안')
    await expect(search).toHaveValue('예산안')
  })
})
