// 메일 작성창 앱 링크 칩(WP-3173) E2E — 브라우저가 필요한 것만 남긴다(백엔드 없이 page.route 모킹).
// 실제 Ctrl/Cmd+V 붙여넣기 → 칩 → 실행 취소 한 번(@input), 390px 에서 긴 제목 칩이 한 줄·넘침 없음·자물쇠 보임(@layout).
// 어느 주소가 칩이 되는지·저장 HTML 모양·잠금 판정은 mailAppLinkChip.test.ts·MailAppLinkChipView.test.tsx·MailComposer.test.tsx(vitest)가 지킨다.
import type { Page, Request } from '@playwright/test'

import type { AppLinkCard } from '../../../src/api/appLinks'
import type { MailDraftSaveRequest } from '../../../src/types/mailDraft'
import { mailAccount } from '../../factories/mail.factory'
import { mockApi } from '../../fixtures/api-mock'
import { expect, test } from '../../fixtures/auth.fixture'
import { expectNoHorizontalOverflow } from '../../fixtures/mobile.fixture'
import { bodyOf, trackRequests } from '../../fixtures/requests'

const LOCK_TITLE = '받는 사람에게는 「이슈 열기」로만 보냅니다'

/** 메일 계정·빈 받은편지함·공개 웹 주소(지금 호스트)와 이슈 WP-12 의 앱 링크 카드를 모킹한다. 임시저장은 fixture 기본 스텁이 받는다. */
async function mockMailWithIssueCard(page: Page, title: string) {
  // fixture 기본값(appHost: null)은 「공개 웹 주소 없음」이라 칩이 생기지 않는다.
  await mockApi(page, 'GET', '/api/v1/app-links/config', { appHost: 'localhost' })
  await mockApi(page, 'GET', '/api/v1/mail/accounts', [mailAccount()])
  await mockApi(page, 'GET', '/api/v1/mail/accounts/1/messages', [])
  const card: AppLinkCard = {
    kind: 'ISSUE',
    title,
    issueKey: 'WP-12',
    statusName: '진행 중',
    statusCategory: 'IN_PROGRESS',
    assignees: [],
    priority: 'MID',
  }
  await mockApi(page, 'GET', '/api/v1/app-links/issues/WP/12', card)
}

/** 주소를 클립보드에 담아 본문 커서 자리에 실제 단축키로 붙여 넣는다. */
async function pasteUrl(page: Page, url: string) {
  await page.context().grantPermissions(['clipboard-read', 'clipboard-write'])
  await page.evaluate((text) => navigator.clipboard.writeText(text), url)
  await page.keyboard.press('ControlOrMeta+v')
}

test('주소를 붙여 넣으면 제목 칩이 되고, 임시저장에는 제목이 없으며, 실행 취소 한 번에 주소 글자로 돌아온다', { tag: '@input' }, async ({
  authenticatedPage: page,
  baseURL,
}) => {
  const title = '결제 모듈 비공개 점검'
  const url = `${baseURL}/projects/WP/issues/12`
  await mockMailWithIssueCard(page, title)
  const saves = trackRequests(page, 'ANY', /^\/api\/v1\/mail\/drafts(\/\d+)?$/)
  /** 칩이 든 본문을 실은 저장 요청 — 칩으로 바뀌기 전에 나간 저장은 거른다. */
  const chipSave = () =>
    saves
      .requests()
      .map((r: Request) => bodyOf(r) as MailDraftSaveRequest | null)
      .find((b) => b?.bodyHtml?.includes('data-app-link="ISSUE"'))

  await page.goto('/mail/1')
  await page.getByTestId('mail-compose-new').click()
  const body = page.getByTestId('mail-composer-body')
  await body.click()
  await page.keyboard.type('확인 부탁드립니다 ')
  await pasteUrl(page, url)

  const chip = page.getByTestId('mail-app-link-chip')
  await expect(chip).toHaveText(`이슈WP-12${title}`)
  await expect(body).not.toContainText(url)

  // 칩이 있는 상태로 자동 저장된 본문 — 주소만 싣고 보는 사람 권한으로 받은 제목은 싣지 않는다.
  await expect.poll(() => chipSave() !== undefined, { timeout: 15_000 }).toBe(true)
  const saved = chipSave()!
  expect(saved.bodyHtml).toContain(`href="${url}"`)
  expect(saved.bodyHtml).not.toContain(title)
  expect(saved.bodyText).toContain(url)
  expect(saved.bodyText).not.toContain(title)

  // 실행 취소 한 번 — 붙여넣기 자체가 아니라 칩 변환만 되돌아간다.
  await body.press('ControlOrMeta+z')
  await expect(chip).toHaveCount(0)
  await expect(body).toContainText(`확인 부탁드립니다 ${url}`)
})

test.describe('휴대폰 폭', () => {
  test.use({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true })

  test('제목이 긴 칩도 한 줄에 줄임표로 들어가고 본문이 가로로 넘치지 않으며 자물쇠가 보인다', { tag: '@layout' }, async ({
    authenticatedPage: page,
    baseURL,
  }) => {
    const title = '분기 결산 자료를 모아 검토하고 결재 올리기 전에 빠진 항목이 없는지 다시 확인하는 아주 긴 제목의 이슈'
    await mockMailWithIssueCard(page, title)
    await page.goto('/mail/1')
    await page.getByTestId('mobile-sidebar-trigger').click()
    const sheet = page.getByTestId('mobile-sidebar-sheet')
    await sheet.getByTestId('mail-compose-new').click()
    await expect(sheet).toBeHidden()
    const body = page.getByTestId('mail-composer-body')
    await body.click()
    await pasteUrl(page, `${baseURL}/projects/WP/issues/12`)

    const chip = page.getByTestId('mail-app-link-chip')
    await expect(chip).toBeVisible()
    // 제목이 실제로 잘릴 만큼 길다 — 줄임표가 걸린 상태에서 아래를 잰다.
    const label = chip.getByText(title)
    expect(await label.evaluate((el) => el.scrollWidth > el.clientWidth)).toBe(true)

    const lineHeight = await body.evaluate((el) => parseFloat(getComputedStyle(el.querySelector('p')!).lineHeight))
    const chipBox = (await chip.boundingBox())!
    expect(chipBox.height).toBeLessThan(lineHeight * 1.5)

    expect(await body.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(0)
    await expectNoHorizontalOverflow(page)

    // 자물쇠는 긴 제목에 밀려 잘리지 않는다 — 칩과 본문의 오른쪽 끝 안.
    const lock = chip.getByRole('img', { name: LOCK_TITLE })
    await expect(lock).toBeVisible()
    const lockBox = (await lock.boundingBox())!
    const bodyBox = (await body.boundingBox())!
    expect(lockBox.width).toBeGreaterThan(0)
    expect(lockBox.x + lockBox.width).toBeLessThanOrEqual(chipBox.x + chipBox.width + 0.5)
    expect(lockBox.x + lockBox.width).toBeLessThanOrEqual(bodyBox.x + bodyBox.width + 0.5)
  })
})
