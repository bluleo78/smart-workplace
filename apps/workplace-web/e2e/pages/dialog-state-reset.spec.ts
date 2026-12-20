// 공용 대화상자 닫기(X) 버튼 클릭 영역 E2E(#706) — 실제 크기라 브라우저에서 잰다(@layout).
// 닫았다 다시 열면 입력·오류가 남지 않음(#178)은 화면 테스트가 지킨다(WP-971) — 이슈 만들기는
// src/pages/projects/issueCreateValidation.test.tsx, 프로젝트 만들기는 src/pages/projects/projectCreateValidation.test.tsx,
// 역할 추가는 src/components/dialogForms.test.tsx.

import { expect, test } from '../fixtures/auth.fixture'
import { mockApi } from '../fixtures/api-mock'
import { createIssueSearchResponse, createIssue } from '../factories/issue.factory'
import { createProject } from '../factories/project.factory'
import { systemTypes } from '../factories/issueType.factory'
import { stubChat } from '../fixtures/mobile.fixture'

const PROJECT_KEY = 'WP'

// IssueCreateDialog — 프로젝트 상세 + 이슈 목록 + 이슈 유형 공통 스텁.
async function stubProjectPage(page: import('@playwright/test').Page) {
  await mockApi(page, 'GET', `/api/v1/projects/${PROJECT_KEY}`, createProject())
  await mockApi(
    page,
    'GET',
    `/api/v1/projects/${PROJECT_KEY}/issues`,
    createIssueSearchResponse([createIssue({ title: '기존 이슈' })]),
  )
  await page.route(
    (url) => url.pathname === `/api/v1/projects/${PROJECT_KEY}/types`,
    (route) =>
      route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify(systemTypes()),
      }),
  )
  // 라벨 / 스프린트 등 기타 GET 은 빈 목록으로 처리.
  await page.route(`**/api/v1/projects/${PROJECT_KEY}/**`, (route) => {
    if (route.request().method() === 'GET' && !route.request().url().includes('/issues')) {
      return route.fulfill({ status: 200, contentType: 'application/json', body: '[]' })
    }
    return route.fallback()
  })
}

// 공용 DialogContent 닫기(X) 버튼 클릭 영역 — WCAG 2.5.8 최소 24x24px (#706).
test('Dialog 닫기 버튼 클릭 영역이 24x24px 이상이다 (#706)', { tag: '@layout' }, async ({ authenticatedPage: page }) => {
  await stubProjectPage(page)
  await page.goto(`/projects/${PROJECT_KEY}`)

  await page.getByRole('button', { name: '+ 새 이슈' }).click()
  const dialog = page.getByRole('dialog', { name: '새 이슈' })
  await expect(dialog).toBeVisible()

  const closeBtn = dialog.locator('[data-slot="dialog-close"]')
  const box = await closeBtn.boundingBox()
  expect(box).not.toBeNull()
  expect(box!.width).toBeGreaterThanOrEqual(24)
  expect(box!.height).toBeGreaterThanOrEqual(24)
})

// WP-1443 — Radix 닫기 이벤트·오버레이 입력은 실제 브라우저에서 네 경로를 함께 확인한다.
test('이슈 초안을 닫는 모든 경로에서 계속 작성하거나 버릴 수 있다', { tag: '@input' }, async ({ authenticatedPage: page }) => {
  await stubProjectPage(page)
  await page.goto(`/projects/${PROJECT_KEY}`)
  const openButton = page.getByRole('button', { name: '+ 새 이슈' })
  const dialog = page.getByRole('dialog', { name: '새 이슈' })
  const confirmation = page.getByRole('alertdialog', { name: '작성 중인 내용을 버릴까요?' })
  await openButton.click()

  const closeRequests = [
    { name: 'Escape', close: () => page.keyboard.press('Escape') },
    // 화면 모서리는 가운데 대화상자 바깥의 오버레이에 해당한다.
    { name: '바깥 클릭', close: () => page.mouse.click(5, 5) },
    { name: '닫기(X)', close: () => dialog.locator('[data-slot="dialog-close"]').click() },
    { name: '취소', close: () => dialog.getByRole('button', { name: '취소', exact: true }).click() },
  ]
  for (const request of closeRequests) {
    await test.step(request.name, async () => {
      await dialog.getByLabel(/^제목/).fill('작성 중인 제목')
      await dialog.getByLabel('본문', { exact: true }).fill('작성 중인 본문')
      await request.close()
      await expect(confirmation).toBeVisible()
      await confirmation.getByRole('button', { name: '계속 작성' }).click()
      await expect(confirmation).toBeHidden()
      await expect(dialog).toBeVisible()
      await expect(dialog.getByLabel(/^제목/)).toHaveValue('작성 중인 제목')
      // 본문 칸은 본문 모드 편집칸(contenteditable, WP-1657)이라 값 대신 글자를 본다.
      await expect(dialog.getByLabel('본문', { exact: true })).toHaveText('작성 중인 본문')
      await request.close()
      await expect(confirmation).toBeVisible()
      await confirmation.getByRole('button', { name: '버리기' }).click()
      await expect(confirmation).toBeHidden()
      await expect(dialog).toBeHidden()
      await openButton.click()
      await expect(dialog.getByLabel(/^제목/)).toHaveValue('')
      await expect(dialog.getByLabel('본문', { exact: true })).toHaveText('')
    })
  }
})

// WP-3115 — 닫기(X) 단추를 32x32 로 키우되 아이콘 중심은 예전 자리(대화상자 바깥 가장자리 기준 오른쪽 위에서 29px — 테두리 1px + 닫기 단추 중심 28px)에
// 그대로 둔다. 실제 박스라 jsdom 이 못 재므로 데스크톱·모바일 폭 둘 다 브라우저에서 잰다(@layout).
// 모바일(390)의 새 이슈 창은 닫기 단추가 없는 시트라 공용 DialogContent 인 새 소식 창(tabbar-overlap.spec 과 같은 방식)으로 연다.
for (const { viewport, label } of [
  { viewport: { width: 1440, height: 900 }, label: '1440x900' },
  { viewport: { width: 390, height: 844 }, label: '390x844' },
]) {
  test(`dialogClose_hasMin32pxTarget_keepsIconCenter (${label})`, { tag: '@layout' }, async ({ authenticatedPage: page }) => {
    await page.setViewportSize(viewport)
    let dialog
    if (viewport.width < 768) {
      await stubChat(page)
      await page.goto('/apps')
      await page.getByTestId('apps-account').click()
      await page.getByTestId('apps-whats-new').click()
      dialog = page.getByTestId('whats-new-dialog')
    } else {
      await stubProjectPage(page)
      await page.goto(`/projects/${PROJECT_KEY}`)
      await page.getByRole('button', { name: '+ 새 이슈' }).click()
      dialog = page.getByRole('dialog', { name: '새 이슈' })
    }
    await expect(dialog).toBeVisible()

    const dialogBox = await dialog.boundingBox()
    const closeBox = await dialog.locator('[data-slot="dialog-close"]').boundingBox()
    expect(dialogBox).not.toBeNull()
    expect(closeBox).not.toBeNull()
    if (!dialogBox || !closeBox) return

    // 누르기 쉬운 최소 크기 32x32.
    expect(closeBox.width).toBeGreaterThanOrEqual(32)
    expect(closeBox.height).toBeGreaterThanOrEqual(32)

    // 단추가 대화상자 상자 밖으로 삐져나가지 않는다(오른쪽·위 가장자리 안쪽).
    expect(closeBox.x + closeBox.width).toBeLessThanOrEqual(dialogBox.x + dialogBox.width + 0.5)
    expect(closeBox.y).toBeGreaterThanOrEqual(dialogBox.y - 0.5)

    // 중심이 오른쪽 위 모서리에서 안쪽·아래로 29px(= 대화상자 테두리 1px + right-3/top-3 12px + 단추 절반 16px)
    // — 예전 size-6 + top-4/right-4(1+16+12)와 같은 자리라 아이콘이 제자리에 남는다. 절대 위치는 테두리 안쪽 기준이라 1px 이 더해진다.
    const centerX = closeBox.x + closeBox.width / 2
    const centerY = closeBox.y + closeBox.height / 2
    expect(dialogBox.x + dialogBox.width - centerX).toBeCloseTo(29, 0)
    expect(centerY - dialogBox.y).toBeCloseTo(29, 0)
  })
}
