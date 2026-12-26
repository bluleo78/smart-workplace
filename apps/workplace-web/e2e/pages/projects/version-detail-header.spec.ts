// 버전 상세 머리 줄(WP-3652) — 본문이 좁아지면(1024px 창 + 도움말·AI 패널) 버전 이름이 27px 로 눌려 읽히지 않았다.
// 실제 폭(컨테이너 쿼리)과 말줄임은 jsdom 이 잴 수 없어 브라우저에서 본다.
import type { Page } from '@playwright/test'

import type { VersionResponse } from '../../../src/types/version'
import { createIssueSearchResponse } from '../../factories/issue.factory'
import { systemTypes } from '../../factories/issueType.factory'
import { createProject } from '../../factories/project.factory'
import { createVersion } from '../../factories/version.factory'
import { mockApi } from '../../fixtures/api-mock'
import { expect, test } from '../../fixtures/auth.fixture'
import { mockHelpBundle, openHelpPanel } from '../../fixtures/help-bundle-mock'
import { settleTopCenter } from '../layout/settle-top-center'

const BASE = '/api/v1/projects/WP'

/** 버전 관리가 가능한 구성원으로 버전 상세를 지정한 창 폭에서 열고, 머리 줄 배치가 멈출 때까지 기다린다. */
async function openDetail(page: Page, version: Partial<VersionResponse>, width: number) {
  const target = createVersion({ id: 1, ...version })
  await page.setViewportSize({ width, height: 800 })
  await mockApi(page, 'GET', BASE, createProject({ key: 'WP', viewerCanManageVersions: true }))
  await mockApi(page, 'GET', `${BASE}/members`, [])
  await mockApi(page, 'GET', `${BASE}/types`, systemTypes())
  await mockApi(page, 'GET', `${BASE}/versions`, [target])
  await mockApi(page, 'GET', `${BASE}/issues`, createIssueSearchResponse([], null))
  await mockHelpBundle(page)
  await page.goto('/projects/WP/versions/1')
  await expect(page.getByTestId('version-period')).toBeVisible()
  await settleTopCenter(page)
}

/** 머리 줄의 버전 이름이 말줄임 없이 온전히 보인다. */
async function expectTitleFits(page: Page) {
  await expect
    .poll(() => page.getByTestId('page-header').locator('h1').evaluate((el) => el.scrollWidth - el.clientWidth))
    .toBeLessThanOrEqual(0)
}

test.describe('버전 상세 머리 줄 — 좁은 폭', { tag: '@layout' }, () => {
  test('도움말을 열면 버전 이름이 온전히 보이고 상태 배지는 본문으로 옮겨 간다', async ({ authenticatedPage: page }) => {
    await openDetail(page, { name: 'v1.0', status: 'UNRELEASED' }, 1024)
    const inHeader = page.getByTestId('version-status-header')
    const inBody = page.getByTestId('version-status-body')
    await expect(inHeader).toBeVisible()
    await expect(inBody).toBeHidden()

    await openHelpPanel(page)
    await settleTopCenter(page)
    await expectTitleFits(page)
    await expect(inHeader).toBeHidden()
    await expect(inBody).toBeVisible()
    await expect(inBody).toHaveText('미출시')

    // 「?」를 다시 눌러 패널을 닫으면 배지는 머리 줄로 돌아온다(늘 한 곳).
    await page.getByTestId('help-toggle').click()
    await expect(page.getByTestId('help-panel')).toBeHidden()
    await settleTopCenter(page)
    await expect(inHeader).toBeVisible()
    await expect(inBody).toBeHidden()
  })

  /** 1024px 창에서 도움말까지 연다(화면 384px) — 비서가 켜진 기본 fixture 라 AI 동그라미도 머리 줄에 들어온다. */
  async function openNarrow(page: Page, version: Partial<VersionResponse>) {
    await openDetail(page, version, 1024)
    await openHelpPanel(page)
    await settleTopCenter(page)
  }

  test('비서 단추까지 들어와도 v0.9.184 가 온전하고 편집·출시는 ⋯ 로 접힌다', async ({ authenticatedPage: page }) => {
    await openNarrow(page, { name: 'v0.9.184', status: 'UNRELEASED' })
    await expectTitleFits(page)
    await expect(page.getByTestId('version-release')).toBeHidden()
    await expect(page.getByTestId('version-edit')).toBeHidden()

    await page.getByTestId('mobile-header-more').click()
    await expect(page.getByTestId('mobile-header-more-menu').getByRole('menuitem')).toHaveText(['편집', '출시'])
    await page.getByTestId('version-edit').click()
    await expect(page.getByTestId('version-form-dialog')).toBeVisible()
  })

  // AI 패널(380px)은 도움말보다 넓어 화면이 364px 만 남는다 — 가장 좁은 배치다.
  test('AI 패널을 열어도 v0.9.184 가 온전하고 출시는 ⋯ 에서 누른다', async ({ authenticatedPage: page }) => {
    await mockApi(page, 'GET', `${BASE}/versions/1/issue-count`, { fix: 2, affects: 0, unresolvedFix: 0 })
    await openDetail(page, { name: 'v0.9.184', status: 'UNRELEASED' }, 1024)
    await page.getByTestId('chat-launcher').click()
    await expect(page.getByTestId('ai-side-panel')).toBeVisible()
    await settleTopCenter(page)
    await expectTitleFits(page)
    await expect(page.getByTestId('version-status-header')).toBeHidden()
    await expect(page.getByTestId('version-status-body')).toHaveText('미출시')

    await page.getByTestId('mobile-header-more').click()
    await page.getByTestId('version-release').click()
    await expect(page.getByTestId('version-release-dialog')).toBeVisible()
  })

  // 1280px 창 + AI 패널은 화면이 620px 라 단추는 접히지 않는다 — 배지가 머리 줄에 남으면 보통 길이의 이름이 잘린다.
  test('1280px 창에서 AI 패널을 열면 배지가 본문으로 가 보통 길이의 이름이 온전하다', async ({ authenticatedPage: page }) => {
    await openDetail(page, { name: '2026년 1월 정기 배포', status: 'UNRELEASED' }, 1280)
    await page.getByTestId('chat-launcher').click()
    await expect(page.getByTestId('ai-side-panel')).toBeVisible()
    await settleTopCenter(page)
    await expectTitleFits(page)
    await expect(page.getByTestId('version-status-header')).toBeHidden()
    await expect(page.getByTestId('version-status-body')).toBeVisible()
  })

  test('출시됨 버전은 편집·출시 취소가 함께 ⋯ 로 접힌다', async ({ authenticatedPage: page }) => {
    await openNarrow(page, { name: 'v0.9.184', status: 'RELEASED' })
    await expectTitleFits(page)
    await expect(page.getByTestId('version-unrelease')).toBeHidden()

    await page.getByTestId('mobile-header-more').click()
    await expect(page.getByTestId('mobile-header-more-menu').getByRole('menuitem')).toHaveText(['편집', '출시 취소'])
  })

  test('아주 긴 이름은 말줄임되고 title 로 전체가 보이며 단추와 겹치지 않는다', async ({ authenticatedPage: page }) => {
    const name = 'v0.9.184-hotfix-결제-모듈-긴급-수정-배포판'
    await openNarrow(page, { name, status: 'UNRELEASED' })
    const title = page.getByTestId('page-header').locator('h1')
    await expect(title).toHaveAttribute('title', name)

    // 제목 오른쪽에 놓인 단추(상단 가운데 단추·⋯) 중 가장 왼쪽 것보다 제목이 먼저 끝난다.
    // 단추를 하나도 못 찾으면 겹침을 잰 것이 아니므로 실패로 둔다(Infinity).
    await expect
      .poll(() =>
        title.evaluate((h1) => {
          const box = h1.getBoundingClientRect()
          const lefts = Array.from(h1.closest('header')!.querySelectorAll('button'))
            .map((button) => button.getBoundingClientRect())
            .filter((rect) => rect.width > 0 && rect.left >= box.left)
            .map((rect) => rect.left)
          return lefts.length > 0 ? box.right - Math.min(...lefts) : Number.POSITIVE_INFINITY
        }),
      )
      .toBeLessThanOrEqual(0)
    const size = await title.evaluate((h1) => ({ client: h1.clientWidth, scroll: h1.scrollWidth }))
    expect(size.client).toBeGreaterThanOrEqual(60)
    expect(size.scroll).toBeGreaterThan(size.client)
  })
})
