// 메일 상세 동작 줄(WP-2278) E2E — 데스크톱 1280px 에서 단추가 한 줄에 놓이고 첨부는 한 줄 칩으로 바로 보이며, 더보기 메뉴·본문 확대 막대가 화면·상세 칸을 넘치지 않는지(@layout).
// 더보기 항목·휴지통·보낸편지함 분기·메뉴 동작은 vitest(lib/mailDetailActions.test.ts·pages/mail)가 지킨다.
import { detail, mailAccount, summary } from '../../factories/mail.factory'
import { mockApi } from '../../fixtures/api-mock'
import { expect, test } from '../../fixtures/auth.fixture'

test.describe('메일 상세 동작 줄', () => {
  test(
    '밖 단추·더보기·링크가 한 줄에 놓이고, 첨부는 누르지 않아도 한 줄 칩으로 보이며, 더보기 메뉴는 화면 안에 뜬다',
    { tag: '@layout' },
    async ({ authenticatedPage: page }) => {
      await page.setViewportSize({ width: 1280, height: 800 })
      await mockApi(page, 'GET', '/api/v1/mail/accounts', [mailAccount({ aiEnabled: true })])
      await mockApi(page, 'GET', '/api/v1/mail/accounts/1/messages', [summary()])
      await mockApi(
        page,
        'GET',
        '/api/v1/mail/messages/10',
        detail({
          attachments: [
            { id: 1, filename: '안건.pdf', contentType: 'application/pdf', sizeBytes: 1024, contentId: null },
            { id: 2, filename: '자료.pdf', contentType: 'application/pdf', sizeBytes: 2048, contentId: null },
          ],
        }),
      )
      await page.goto('/mail/1')
      await page.getByTestId('mail-row-10').click()
      const panel = page.getByTestId('mail-detail')
      await expect(panel).toBeVisible()

      // 전제: 폴더 트리가 펼쳐진 기본 상태(상세 칸이 가장 좁은 경우)에서 잰다.
      await expect(page.getByTestId('mail-folder-inbox')).toBeVisible()

      // 밖 단추 다섯 + 더보기 + 링크는 같은 줄(top 이 ±1px)이고 마지막(링크) 단추가 상세 오른쪽 끝에서 16px 안쪽에 있다.
      const ids = ['mail-reply', 'mail-reply-all', 'mail-forward', 'mail-flag', 'mail-trash', 'mail-more', 'copy-link-button']
      const boxes = []
      for (const id of ids) {
        const b = await page.getByTestId(id).boundingBox()
        if (!b) throw new Error(id + ' boundingBox 없음')
        boxes.push(b)
      }
      for (const b of boxes) expect(Math.abs(b.y - boxes[0].y)).toBeLessThanOrEqual(1)
      const panelBox = await panel.boundingBox()
      if (!panelBox) throw new Error('mail-detail boundingBox 없음')
      const last = boxes[boxes.length - 1]
      expect(last.x + last.width).toBeLessThanOrEqual(panelBox.x + panelBox.width - 16)

      // 첨부 칩 두 개가 누르지 않아도 같은 줄에 보이고, 다 들어가므로 「+n개」는 없다.
      const first = await page.getByTestId('mail-attachment-open-1').boundingBox()
      const second = await page.getByTestId('mail-attachment-open-2').boundingBox()
      if (!first || !second) throw new Error('첨부 칩 boundingBox 없음')
      expect(Math.abs(second.y - first.y)).toBeLessThanOrEqual(1)
      await expect(page.getByTestId('mail-attachments-toggle')).toHaveCount(0)

      // 더보기 메뉴는 뷰포트 안에 뜬다.
      await page.getByTestId('mail-more').click()
      const menu = page.getByTestId('mail-more-menu')
      await expect(menu).toBeVisible()
      const m = await menu.boundingBox()
      if (!m) throw new Error('메뉴 boundingBox 없음')
      expect(m.x).toBeGreaterThanOrEqual(0)
      expect(m.y).toBeGreaterThanOrEqual(0)
      expect(m.x + m.width).toBeLessThanOrEqual(1280)
      expect(m.y + m.height).toBeLessThanOrEqual(800)
    },
  )

  test(
    '긴 평문 본문을 끝까지 스크롤하면 마지막 줄 아래에 16px 이상 여백이 남는다',
    { tag: '@layout' },
    async ({ authenticatedPage: page }) => {
      await page.setViewportSize({ width: 1280, height: 800 })
      await mockApi(page, 'GET', '/api/v1/mail/accounts', [mailAccount()])
      await mockApi(page, 'GET', '/api/v1/mail/accounts/1/messages', [summary()])
      const longText = Array.from({ length: 200 }, (_, i) => '긴 본문 ' + (i + 1) + '번째 줄').join('\n')
      await mockApi(page, 'GET', '/api/v1/mail/messages/10', detail({ bodyText: longText, bodyHtml: null }))
      await page.goto('/mail/1')
      await page.getByTestId('mail-row-10').click()
      const body = page.getByTestId('mail-body-text')
      await expect(body).toBeVisible()

      // 상세 칸을 맨 아래까지 스크롤한 뒤 본문 아래 끝과 상세 아래 끝의 거리를 잰다(바깥 본문 칸 p-4 가 살아 있어야 16px).
      await page.getByTestId('mail-detail').evaluate((el) => el.scrollTo(0, el.scrollHeight))
      const [d, b] = await Promise.all([page.getByTestId('mail-detail').boundingBox(), body.boundingBox()])
      if (!d || !b) throw new Error('boundingBox 없음')
      expect(d.y + d.height - (b.y + b.height)).toBeGreaterThanOrEqual(16)
    },
  )

  test(
    '짧은 HTML 메일에서 본문 확대 막대를 열어도 상세 칸이 넘치지 않는다',
    { tag: '@layout' },
    async ({ authenticatedPage: page }) => {
      await page.setViewportSize({ width: 1280, height: 800 })
      await mockApi(page, 'GET', '/api/v1/mail/accounts', [mailAccount()])
      await mockApi(page, 'GET', '/api/v1/mail/accounts/1/messages', [summary()])
      await mockApi(page, 'GET', '/api/v1/mail/messages/10', detail({ bodyText: null, bodyHtml: '<p>짧은 본문</p>' }))
      await page.goto('/mail/1')
      await page.getByTestId('mail-row-10').click()
      await expect(page.getByTestId('mail-body-html')).toBeVisible()

      await page.getByTestId('mail-more').click()
      await page.getByTestId('mail-zoom-menu').click()
      await expect(page.getByTestId('mail-zoom-bar')).toBeVisible()

      const fits = await page
        .getByTestId('mail-detail')
        .evaluate((el) => el.scrollHeight <= el.clientHeight + 1)
      expect(fits).toBe(true)
    },
  )
})
