// 기안 작성 화면(WP-3193) — 양식 고르기(WP-3399)에서 상신까지의 연결, 1440·390 폭의 넘침과 상신 단추 위치, 파일 끌어 놓기.
import type { Page } from '@playwright/test'

import { expect, test } from '../../fixtures/auth.fixture'
import { mockApi } from '../../fixtures/api-mock'
import { expectBodyNoHorizontalOverflow, expectNoHorizontalOverflow } from '../../fixtures/mobile.fixture'
import { typeAndClickAtOnce } from '../../fixtures/slow-device'
import { COMPOSE_FORMS, LONG_APPROVER, stubCompose } from './approval-mocks'

/** 결재 대기에서 「새 기안」을 누르고 첫 양식의 카드를 골라 작성 화면을 연다. */
async function openFromPending(page: Page) {
  await page.goto('/approval/pending')
  await page.getByRole('link', { name: '새 기안' }).click()
  await page.getByRole('region', { name: '모든 양식' }).getByRole('link', { name: COMPOSE_FORMS[0].name, exact: true }).click()
  await expect(page).toHaveURL(/\/approval\/new\?form=1$/)
  await expect(page.getByRole('list', { name: '결재선 단계' })).toContainText(LONG_APPROVER)
}

/** 뒤로 가기 한 번이면 양식 고르기, 한 번 더면 들어온 함 — 쓰기 화면과 이탈 확인용 표식이 히스토리에 남지 않는다. */
async function expectBackToPickerThenBox(page: Page) {
  await page.goBack()
  await expect(page).toHaveURL(/\/approval\/new$/)
  await expect(page.getByRole('region', { name: '모든 양식' })).toBeVisible()
  await page.goBack()
  await expect(page).toHaveURL(/\/approval\/pending$/)
}

test(
  '새 기안에서 양식을 고르고 제목을 써 상신하면 문서 화면이 열리고, 뒤로 가면 양식 고르기를 거쳐 함으로 돌아간다',
  { tag: ['@wiring', '@smoke'] },
  async ({ authenticatedPage: page }) => {
    const { create } = await stubCompose(page)
    await openFromPending(page)
    await page.getByLabel('제목').fill('노트북 구매 요청')
    await page.getByRole('button', { name: '상신' }).click()
    await expect(page.getByRole('heading', { name: '노트북 구매 요청' })).toBeVisible()
    await expect(page).toHaveURL(/\/approval\/documents\/9\?box=my-in-progress$/)
    // 친 제목과 고른 양식이 만들기 요청에 실린다.
    expect(create.lastRequest()?.payload).toMatchObject({ formId: 1, title: '노트북 구매 요청' })
    await expectBackToPickerThenBox(page)
  },
)

// 첫 입력이 심은 뒤로 가기 확인용 표식을 라우터 위치가 따라오기 전에 저장이 끝나면 화면이 멈췄다(WP-3321).
test(
  '제목을 쓰자마자 상신해도 문서 화면이 열리고, 뒤로 가면 양식 고르기를 거쳐 함으로 돌아간다',
  { tag: '@input' },
  async ({ authenticatedPage: page }) => {
    const { create } = await stubCompose(page)
    await openFromPending(page)
    await typeAndClickAtOnce(page, { inputId: 'approval-title', value: '노트북 구매 요청', button: '상신', url: /\/approval\/documents\/9\?box=my-in-progress$/ })
    await expect(page.getByRole('heading', { name: '노트북 구매 요청' })).toBeVisible()
    expect(create.lastRequest()?.payload).toMatchObject({ title: '노트북 구매 요청' })
    await expectBackToPickerThenBox(page)
  },
)

for (const width of [1440, 390]) {
  test.describe(`${width} 폭`, () => {
    test.use({ viewport: { width, height: width === 390 ? 844 : 900 }, ...(width === 390 ? { hasTouch: true, isMobile: true } : {}) })

    test('긴 양식 이름·결재선이 있는 새 기안이 가로로 넘치지 않는다', { tag: '@layout' }, async ({ authenticatedPage: page }) => {
      await stubCompose(page)
      // 양식 고르기 — 긴 이름·긴 설명의 카드가 「최근 쓴 양식」과 「모든 양식」에 모두 있다.
      await page.goto('/approval/new')
      // 최근 쓴 양식 기록(기본 사용자 1, 워크스페이스 없음)을 심고 다시 연다.
      await page.evaluate(() => localStorage.setItem('approval-recent-forms:1:-', '[2,4,6]'))
      await page.goto('/approval/new')
      const all = page.getByRole('region', { name: '모든 양식' })
      await expect(page.getByRole('region', { name: '최근 쓴 양식' }).getByRole('link')).toHaveCount(3)
      await expect(all.getByRole('link')).toHaveCount(COMPOSE_FORMS.length)
      // 카드 안의 이름·설명이 카드 밖으로 밀려 나오지 않는다.
      // 설명은 말줄임(line-clamp)이 넘친 글을 가려 카드 폭으로는 안 잡히므로 설명 요소도 따로 잰다(긴 낱말의 중간 줄바꿈).
      const descriptions = page.getByRole('region', { name: /양식$/ }).locator('.line-clamp-2')
      await expect(descriptions.first()).toBeVisible()
      expect(await descriptions.evaluateAll((els) => els.filter((d) => d.scrollWidth > d.clientWidth).map((d) => `${d.scrollWidth}>${d.clientWidth}`))).toEqual([])
      const cards = page.getByRole('region', { name: /양식$/ }).getByRole('link')
      expect(await cards.evaluateAll((els) => els.filter((a) => a.scrollWidth > a.clientWidth).map((a) => `${a.textContent} ${a.scrollWidth}>${a.clientWidth}`))).toEqual([])
      await expectNoHorizontalOverflow(page)
      await expectBodyNoHorizontalOverflow(page)

      // 작성 — 이름이 가장 긴 축인 양식이라 제목이 좁아도 「양식 바꾸기」는 화면 안에 온전히 있다.
      await page.goto('/approval/new?form=2')
      await expect(page.getByRole('heading', { level: 1, name: COMPOSE_FORMS[1].name })).toBeVisible()
      const change = page.getByRole('button', { name: '양식 바꾸기' })
      await expect(change).toBeInViewport({ ratio: 1 })
      // 「양식 바꾸기」 목록도 다이얼로그 안에서 가로로 넘치지 않고, 닫으면 초점이 단추로 돌아온다.
      await change.click()
      const dialog = page.getByRole('dialog', { name: '양식 바꾸기' })
      await expect(dialog.getByRole('region', { name: '최근 쓴 양식' })).toBeVisible()
      await expect(dialog.getByRole('region', { name: '모든 양식' }).getByRole('button', { name: COMPOSE_FORMS[5].name })).toBeVisible()
      expect(await dialog.evaluate((el) => [el, ...el.children].every((n) => n.scrollWidth <= n.clientWidth))).toBe(true)
      await page.keyboard.press('Escape')
      await expect(change).toBeFocused()
      await expect(page.getByRole('list', { name: '결재선 단계' })).toContainText(LONG_APPROVER)
      await expectNoHorizontalOverflow(page)
      await expectBodyNoHorizontalOverflow(page)

      const title = (await page.getByLabel('제목').boundingBox())!
      const line = (await page.getByRole('region', { name: '결재선' }).boundingBox())!
      const submit = page.getByRole('button', { name: '상신' })
      if (width === 1440) {
        // 본문 폭이 768px 이상이면 결재선이 입력 칸 오른쪽에 선다.
        expect(line.x).toBeGreaterThan(title.x + title.width)
      } else {
        // 좁으면 한 열 — 결재선이 첨부 아래. 상신 단추는 스크롤하기 전에도, 끝까지 내려도 화면 안에 있다.
        const files = (await page.getByRole('region', { name: '첨부' }).boundingBox())!
        expect(line.y).toBeGreaterThan(files.y + files.height)
        await expect(submit).toBeInViewport({ ratio: 1 })
        await page.getByTestId('page-body').evaluate((el) => el.scrollTo(0, el.scrollHeight))
        await expect(submit).toBeInViewport({ ratio: 1 })
        // 끝까지 내렸을 때 마지막 내용(결재선)이 붙은 단추 줄에 가리지 않는다.
        const last = (await page.getByRole('region', { name: '결재선' }).boundingBox())!
        expect(last.y + last.height).toBeLessThanOrEqual((await submit.boundingBox())!.y)
      }
    })
  })
}

// 창이 아니라 작성 화면의 폭이 좁으면 헤더의 양식 단추를 본문으로 내려 긴 양식 이름이 눌리지 않게 한다(WP-3399).
test('1024 폭에서는 긴 양식 이름이 보이고 「양식 바꾸기」가 본문에 있으며, 열어 둔 목록은 폭이 바뀌어도 남는다', { tag: '@layout' }, async ({ authenticatedPage: page }) => {
  await stubCompose(page)
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.goto('/approval/new?form=4')
  const change = page.getByRole('button', { name: '양식 바꾸기' })
  const inHeader = page.getByTestId('page-header').getByRole('button', { name: '양식 바꾸기' })
  const inBody = page.getByTestId('page-body').getByRole('button', { name: '양식 바꾸기' })
  await expect(inHeader).toBeVisible()
  await page.getByLabel('제목').fill('장비 구매')

  // 목록을 연 채 창을 좁힌다 — 단추 자리가 옮겨져도 목록과 쓰던 값은 남고, 닫으면 초점이 옮겨진 단추로 간다.
  await change.click()
  const dialog = page.getByRole('dialog', { name: '양식 바꾸기' })
  await expect(dialog).toBeVisible()
  await page.setViewportSize({ width: 1024, height: 900 })
  await expect(page.getByTestId('page-body').locator('button[aria-haspopup="dialog"]', { hasText: '양식 바꾸기' })).toHaveCount(1)
  await expect(dialog).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(inBody).toBeFocused()
  await expect(change).toHaveCount(1)
  await expect(page.getByLabel('제목')).toHaveValue('장비 구매')
  const heading = page.getByRole('heading', { level: 1, name: COMPOSE_FORMS[3].name })
  await expect.poll(async () => (await heading.boundingBox())!.width).toBeGreaterThan(200)
  await expectNoHorizontalOverflow(page)
})

test('파일을 끌어 놓으면 첨부 줄이 생긴다', { tag: '@input' }, async ({ authenticatedPage: page }) => {
  await stubCompose(page)
  await mockApi(page, 'POST', '/api/v1/approval/attachments', { fileId: 700, name: '견적서.pdf', mimeType: 'application/pdf', sizeBytes: 2048 })
  await page.goto('/approval/new?form=1')
  const zone = page.getByRole('region', { name: '첨부' })
  const transfer = await page.evaluateHandle(() => {
    const data = new DataTransfer()
    data.items.add(new File([new Uint8Array(2048)], '견적서.pdf', { type: 'application/pdf' }))
    return data
  })
  await zone.dispatchEvent('dragenter', { dataTransfer: transfer })
  await zone.dispatchEvent('dragover', { dataTransfer: transfer })
  await zone.dispatchEvent('drop', { dataTransfer: transfer })
  await expect(zone.getByRole('list', { name: '첨부 파일' })).toContainText('견적서.pdf')
})
