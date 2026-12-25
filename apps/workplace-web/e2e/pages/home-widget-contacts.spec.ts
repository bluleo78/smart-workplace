// 홈 「연락처」 위젯 칸 폭(WP-3528) — 좁은 위젯에서도 이메일 자리가 남고, 조직·직책이 없는 행은 그 폭을 이름·이메일이 쓴다.
import type { Page } from '@playwright/test'

import type { DashboardLayout } from '../../src/types/dashboard'
import { mockApi } from '../fixtures/api-mock'
import { expect, test } from '../fixtures/auth.fixture'
import { expectEndAligned } from '../fixtures/layout'
import { measureBox } from '../fixtures/wait'
import { external, member, page as contactPage } from '../factories/contacts.factory'

/** 세 행: ① 세 값이 모두 긴 것 ② 조직·직책 없음 ③ 이름만. 팩토리 기본값이 섞이지 않게 세 값을 모두 적는다. */
const CONTACTS = [
  external({
    id: 1,
    name: 'Work Loop Admin',
    organization: '한빛소프트웨어',
    title: '영업본부장',
    email: 'partner.kim@longcompany.example.com',
  }),
  member({ id: 2, name: 'Work Loop Admin', organization: null, title: null, email: 'admin@work-loop.local' }),
  member({ id: 3, name: '김멤버', organization: null, title: null, email: null }),
]

/** 연락처 위젯 하나만 둔 홈을 주어진 폭으로 연다. 칸 수까지 확인해 아래 반복 단언이 빈 채로 통과하지 않게 한다. */
async function openContacts(page: Page, width: number) {
  const layout: DashboardLayout = {
    widgets: [{ id: 'contacts', type: 'contacts', count: 5, hidden: false }],
    version: 0,
  }
  await page.setViewportSize({ width, height: 800 })
  await mockApi(page, 'GET', '/api/v1/me/dashboard', layout)
  await mockApi(page, 'GET', '/api/v1/contacts', contactPage(CONTACTS))
  await page.goto('/')
  const list = page.getByTestId('contacts-items')
  await expect(list.getByRole('listitem')).toHaveCount(3)
  await expect(list.getByTestId('contacts-item-name')).toHaveCount(3)
  await expect(list.getByTestId('contacts-item-org')).toHaveCount(1)
  await expect(list.getByTestId('contacts-item-email')).toHaveCount(2)
  return list
}

/** 글자가 칸 밖으로 잘린 폭(px). */
const overflow = (el: Element) => el.scrollWidth - el.clientWidth

/** fixedEmail — 이름 96px·조직 112px 고정 폭이던 때 세 값 행의 이메일 폭(px). 넓은 창에서 이보다 좁아지지 않아야 한다. */
const CASES: { width: number; fixedEmail?: number }[] = [
  { width: 1024 },
  { width: 1440, fixedEmail: 124 },
  { width: 1920, fixedEmail: 153 },
]

for (const { width, fixedEmail } of CASES) {
  test(`${width}px — 이메일 자리가 남고 조직·직책이 없는 행은 남은 폭을 다 쓴다 (WP-3528)`, { tag: '@layout' }, async ({
    authenticatedPage: page,
  }) => {
    const list = await openContacts(page, width)
    const rows = list.getByRole('listitem')
    await expect(async () => {
      for (const email of await list.getByTestId('contacts-item-email').all()) {
        expect(await email.evaluate((el) => el.clientWidth), '이메일 칸 폭').toBeGreaterThanOrEqual(60)
      }
      const org = rows.nth(0).getByTestId('contacts-item-org')
      expect(await org.evaluate((el) => el.clientWidth), '조직 칸 폭').toBeGreaterThanOrEqual(40)

      // ② 조직·직책이 없는 행 — 이메일이 이름 바로 뒤에서 시작해 링크 오른쪽 끝까지 간다.
      const row = rows.nth(1)
      const name = await measureBox(row.getByTestId('contacts-item-name'), '이름')
      const email = await measureBox(row.getByTestId('contacts-item-email'), '이메일')
      await expectEndAligned(row.getByTestId('contacts-item-email'), row.getByRole('link'))
      expect(email.x - (name.x + name.width), '이름과 이메일 사이').toBeLessThanOrEqual(9)

      // 넓은 폭에서는 ② 의 이름·이메일이 온전히 보인다.
      if (fixedEmail !== undefined) {
        // 세 값이 모두 있는 행의 이메일도 고정 폭이던 때보다 좁아지지 않는다.
        const fullName = rows.nth(0).getByTestId('contacts-item-name')
        expect(await fullName.evaluate((el) => el.clientWidth), '세 값 행의 이름 폭').toBeGreaterThanOrEqual(96)
        const fullEmail = rows.nth(0).getByTestId('contacts-item-email')
        expect(await fullEmail.evaluate((el) => el.clientWidth), '세 값 행의 이메일 폭').toBeGreaterThanOrEqual(
          fixedEmail,
        )
        expect(await row.getByTestId('contacts-item-name').evaluate(overflow), '이름 잘림').toBeLessThanOrEqual(1)
        expect(await row.getByTestId('contacts-item-email').evaluate(overflow), '이메일 잘림').toBeLessThanOrEqual(1)
      }
      expect(await list.evaluate(overflow), '목록 가로 넘침').toBeLessThanOrEqual(0)
    }).toPass()
  })
}
