// 새 노트 스페이스 다이얼로그 열림 포커스 — 사이드바 「노트 스페이스」 Select 의 「＋ 새 스페이스」로 판정한다(WP-2602).
// 무엇을: 다이얼로그가 열리면 포커스가 이름 입력으로 들어가고, Tab 은 다이얼로그 안에서만 돌며, 닫으면 Select 트리거로 돌아온다.
//         일반 스페이스를 고른 뒤에는 기존처럼 트리거로 포커스가 돌아온다.
// 왜: Select 가 닫히며 트리거로 포커스를 되돌리는 시점이 다이얼로그 자동 포커스를 덮어써 Tab 이 모달 뒤 화면으로 나갔다.
//     jsdom 은 Radix 의 포커스 이동 순서를 못 재므로 실제 브라우저 입력(@input)으로만 판정한다.
import { expect, test } from '../../fixtures/auth.fixture'
import { mockNoteInTeamSpace, mockWikiNoSpaces } from '../../fixtures/wiki-mock'

test.use({ viewport: { width: 1440, height: 900 } })

const TEAM_SPACE_ID = 7

test('공간이 없는 빈 상태의 「공간 만들기」로 열어도 포커스가 입력으로 들어간다', { tag: '@input' }, async ({ authenticatedPage: page }) => {
  await mockWikiNoSpaces(page, 5)
  await page.goto('/wiki')
  await page.getByTestId('wiki-no-spaces-create').click()
  await expect(page.getByTestId('wiki-space-create-dialog')).toBeVisible()
  await expect(page.getByTestId('wiki-space-create-input')).toBeFocused()

  // Esc 로 닫으면 포커스가 열게 한 [공간 만들기] 단추로 돌아온다(body 로 사라지지 않는다).
  await page.keyboard.press('Escape')
  await expect(page.getByTestId('wiki-space-create-dialog')).toBeHidden()
  await expect(page.getByTestId('wiki-no-spaces-create')).toBeFocused()
})

test.describe('새 노트 스페이스 다이얼로그 포커스 (WP-2602)', () => {
  test.beforeEach(async ({ authenticatedPage: page }) => {
    await mockNoteInTeamSpace(page, { spaceId: TEAM_SPACE_ID, name: '개발' })
    const stubbed = [`/api/v1/wiki/spaces/${TEAM_SPACE_ID}/pages`, `/api/v1/wiki/spaces/${TEAM_SPACE_ID}/members`]
    await page.route(
      (u) => stubbed.includes(u.pathname),
      (r) => (r.request().method() === 'GET' ? r.fulfill({ status: 200, contentType: 'application/json', body: '[]' }) : r.fallback()),
    )
    await page.goto(`/wiki/spaces/${TEAM_SPACE_ID}`)
    await expect(page.getByRole('combobox', { name: '노트 스페이스' })).toBeVisible()
  })

  test('「＋ 새 스페이스」로 열면 포커스가 입력으로 들어가 Tab 이 다이얼로그 안에서 돌고 닫으면 트리거로 돌아온다', { tag: '@input' }, async ({ authenticatedPage: page }) => {
    const trigger = page.getByRole('combobox', { name: '노트 스페이스' })
    await trigger.click()
    await page.getByTestId('wiki-space-create-item').click()

    const dialog = page.getByTestId('wiki-space-create-dialog')
    await expect(dialog).toBeVisible()
    await expect(page.getByTestId('wiki-space-create-input')).toBeFocused()

    // Tab 을 여러 번 눌러도 포커스가 다이얼로그 밖으로 나가지 않는다(앞뒤 모두).
    for (let i = 0; i < 5; i++) {
      await page.keyboard.press('Tab')
      expect(await dialog.evaluate((el) => el.contains(document.activeElement))).toBe(true)
    }
    await page.keyboard.press('Shift+Tab')
    expect(await dialog.evaluate((el) => el.contains(document.activeElement))).toBe(true)

    await page.keyboard.press('Escape')
    await expect(dialog).toBeHidden()
    await expect(trigger).toBeFocused()

    // 새 스페이스 흐름 뒤에도 일반 스페이스 선택의 포커스 복귀가 막히지 않는다(ref 플래그가 남지 않음).
    await trigger.click()
    await page.getByRole('option').filter({ hasNotText: '새 스페이스' }).filter({ hasNotText: '개발' }).first().click()
    await expect(trigger).toBeFocused()
  })

  test('일반 스페이스를 고르면 포커스가 트리거로 돌아온다', { tag: '@input' }, async ({ authenticatedPage: page }) => {
    const trigger = page.getByRole('combobox', { name: '노트 스페이스' })
    await trigger.click()
    // 현재 선택(개발)이 아닌 다른 스페이스 — 개인 스페이스 항목.
    await page.getByRole('option').filter({ hasNotText: '새 스페이스' }).filter({ hasNotText: '개발' }).first().click()
    await expect(trigger).toBeFocused()
  })
})
