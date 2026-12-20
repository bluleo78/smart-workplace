// 보기 전용 멤버가 있는 멤버 설정 화면의 390px 폰 폭 배치(WP-3066) — 가장 긴 역할 글자 「보기 전용」 행·추가 줄이 가로로 넘치지 않는다.
// @layout: scrollWidth·boundingBox 는 실제 레이아웃이 있어야 잴 수 있다 — jsdom 은 크기를 모른다.
// 역할 전환 확인창·AI 숨김 같은 동작은 페이지 테스트(MemberManagement)가 본다.
import { createMember } from '../../factories/project.factory'
import { expect, test } from '../../fixtures/auth.fixture'
import { mockProjectSettings } from '../../fixtures/project-settings-mocks'

test.describe('멤버 설정 보기 전용 배치', () => {
  test.use({ viewport: { width: 390, height: 844 } })

  test('보기 전용 사람 행과 보기 전용으로 둔 추가 줄이 390px 안에 들어 가로로 넘치지 않는다 (WP-3066)', { tag: '@layout' }, async ({ authenticatedPage: page }) => {
    await mockProjectSettings(page, [
      createMember({ userId: 1, username: 'testuser', name: '테스트 사용자', role: 'OWNER' }),
      createMember({ userId: 2, username: 'hana.kim.with.a.very.long.address@example.com', name: '김하나', role: 'VIEWER' }),
    ])
    await page.goto('/projects/WP/settings')

    const trigger = page.getByRole('combobox', { name: '김하나 역할' })
    await expect(trigger).toBeVisible()
    await expect(trigger).toHaveText('보기 전용')
    await trigger.scrollIntoViewIfNeeded()

    // 추가 줄의 역할도 가장 긴 글자 「보기 전용」 으로 둔다.
    await page.locator('#new-member-role').click()
    await page.getByRole('option', { name: '보기 전용' }).click()
    await expect(page.locator('#new-member-role')).toHaveText('보기 전용')

    const addButton = page.getByTestId('member-add-trigger')
    const table = page.getByRole('table')
    const rects = await Promise.all([trigger.boundingBox(), addButton.boundingBox(), table.boundingBox()])
    for (const box of rects) {
      expect(box).not.toBeNull()
      expect(box!.x).toBeGreaterThanOrEqual(0)
      expect(box!.x + box!.width).toBeLessThanOrEqual(390)
    }
    // 본문이 가로로 넘치지 않는다 — 문서와 표 모두.
    const docOverflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)
    expect(docOverflow).toBeLessThanOrEqual(0)
    const tableOverflow = await table.evaluate((el) => el.scrollWidth - el.clientWidth)
    expect(tableOverflow).toBeLessThanOrEqual(0)
  })
})
