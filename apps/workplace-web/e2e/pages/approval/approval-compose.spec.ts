// 기안 작성 화면(WP-3193) — 새 기안에서 상신까지의 연결, 1440·390 폭의 넘침과 상신 단추 위치, 파일 끌어 놓기.
import { expect, test } from '../../fixtures/auth.fixture'
import { mockApi } from '../../fixtures/api-mock'
import { expectBodyNoHorizontalOverflow, expectNoHorizontalOverflow } from '../../fixtures/mobile.fixture'
import { typeAndClickAtOnce } from '../../fixtures/slow-device'
import { COMPOSE_FORMS, LONG_APPROVER, stubCompose } from './approval-mocks'

test(
  '새 기안에서 제목을 쓰고 상신하면 문서 화면이 열리고, 뒤로 가기 한 번에 함으로 돌아간다',
  { tag: ['@wiring', '@smoke'] },
  async ({ authenticatedPage: page }) => {
    const { create } = await stubCompose(page)
    await page.goto('/approval/pending')
    await page.getByRole('link', { name: '새 기안' }).click()
    await expect(page.getByRole('list', { name: '결재선 단계' })).toContainText(LONG_APPROVER)
    await page.getByLabel('제목').fill('노트북 구매 요청')
    await page.getByRole('button', { name: '상신' }).click()
    await expect(page.getByRole('heading', { name: '노트북 구매 요청' })).toBeVisible()
    await expect(page).toHaveURL(/\/approval\/documents\/9\?box=my-in-progress$/)
    // 친 제목과 고른 양식이 만들기 요청에 실린다.
    expect(create.lastRequest()?.payload).toMatchObject({ formId: 1, title: '노트북 구매 요청' })
    // 쓰기 화면과 이탈 확인용 표식이 히스토리에 남지 않는다.
    await page.goBack()
    await expect(page).toHaveURL(/\/approval\/pending$/)
  },
)

// 첫 입력이 심은 뒤로 가기 확인용 표식을 라우터 위치가 따라오기 전에 저장이 끝나면 화면이 멈췄다(WP-3321).
test(
  '제목을 쓰자마자 상신해도 문서 화면이 열리고, 뒤로 가기 한 번에 함으로 돌아간다',
  { tag: '@input' },
  async ({ authenticatedPage: page }) => {
    const { create } = await stubCompose(page)
    await page.goto('/approval/pending')
    await page.getByRole('link', { name: '새 기안' }).click()
    await expect(page.getByRole('list', { name: '결재선 단계' })).toContainText(LONG_APPROVER)
    await typeAndClickAtOnce(page, { inputId: 'approval-title', value: '노트북 구매 요청', button: '상신', url: /\/approval\/documents\/9\?box=my-in-progress$/ })
    await expect(page.getByRole('heading', { name: '노트북 구매 요청' })).toBeVisible()
    expect(create.lastRequest()?.payload).toMatchObject({ title: '노트북 구매 요청' })
    await page.goBack()
    await expect(page).toHaveURL(/\/approval\/pending$/)
  },
)

for (const width of [1440, 390]) {
  test.describe(`${width} 폭`, () => {
    test.use({ viewport: { width, height: width === 390 ? 844 : 900 }, ...(width === 390 ? { hasTouch: true, isMobile: true } : {}) })

    test('긴 양식 이름·결재선이 있는 새 기안이 가로로 넘치지 않는다', { tag: '@layout' }, async ({ authenticatedPage: page }) => {
      await stubCompose(page)
      await page.goto('/approval/new')
      await expect(page.getByRole('radio', { name: COMPOSE_FORMS[5].name })).toBeAttached()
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
        // 좁으면 한 열 — 결재선이 입력 칸 아래. 상신 단추는 스크롤하기 전에도, 끝까지 내려도 화면 안에 있다.
        expect(line.y).toBeGreaterThan(title.y + title.height)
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

test('파일을 끌어 놓으면 첨부 줄이 생긴다', { tag: '@input' }, async ({ authenticatedPage: page }) => {
  await stubCompose(page)
  await mockApi(page, 'POST', '/api/v1/approval/attachments', { fileId: 700, name: '견적서.pdf', mimeType: 'application/pdf', sizeBytes: 2048 })
  await page.goto('/approval/new')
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
