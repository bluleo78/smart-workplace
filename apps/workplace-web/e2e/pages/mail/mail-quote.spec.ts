// 메일 답장·전달 인용문 인라인 이미지 E2E(WP-69) — 인용 미리보기의 cid 이미지가 실제로 디코딩돼 그려지는지(@platform)와
// 평문 원문의 긴 문단이 폭에 맞춰 줄바꿈되는지(@layout, WP-3519)만 남긴다.
// 인용문 접힘/펼침·높이 토글·발송 payload(본문+인용문 순서·무손실·누출 차단·inlineImages)·제거·key 중복 경고·
// 용량 초과 400 안내는 src/pages/mail/mailCompose.test.tsx(vitest, WP-984)가 지킨다.
import { detail, mailAccount, summary } from '../../factories/mail.factory'
import { mockApi } from '../../fixtures/api-mock'
import { expect, test } from '../../fixtures/auth.fixture'
import { trackRequests } from '../../fixtures/requests'
import { retryOnNavigation } from '../../fixtures/wait'

// WP-69 — 답장·전달 인용문 인라인 이미지(cid). 인용문 미리보기는 원본 첨부로 cid 를 치환해 보여주고,
// 발송 payload 는 cid: 를 유지한 채 inlineImages 로 원본 첨부를 넘겨 서버가 같은 Content-ID 로 재첨부한다.
// 매칭되지 않는 cid 이미지는 인용문에서 빠져 수신자에게 깨진 이미지가 가지 않는다.
test.describe('메일 인용문 인라인 이미지', () => {
  // 1x1 투명 PNG
  const PNG = Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==',
    'base64',
  )

  async function mockInlineInbox(page: import('@playwright/test').Page) {
    await mockApi(page, 'GET', '/api/v1/mail/accounts', [mailAccount()])
    await page.route(
      (url) => url.pathname === '/api/v1/mail/accounts/1/messages',
      (route) =>
        route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify([summary({ id: 5, subject: '킥오프 참석자 조사' })]),
        }),
    )
    await page.route(
      (url) => url.pathname === '/api/v1/mail/messages/5',
      (route) =>
        route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify(
            detail({
              id: 5,
              subject: '킥오프 참석자 조사',
              fromName: '남태현',
              fromAddress: 'thnam@test.local',
              bodyText: null,
              bodyHtml:
                '<p>회신 부탁드립니다.</p><img id="q-inline" src="cid:7dc8b642.png"><img id="q-gone" src="cid:none.png">',
              attachments: [
                { id: 21, filename: '7dc8b642.png', contentType: 'image/png', sizeBytes: PNG.length, contentId: null },
                { id: 22, filename: '참석자조사.xlsx', contentType: 'application/vnd.ms-excel', sizeBytes: 100, contentId: null },
              ],
            }),
          ),
        }),
    )
    await page.route(
      (url) => url.pathname === '/api/v1/mail/attachments/21/content',
      (route) => route.fulfill({ status: 200, headers: { 'content-type': 'image/png' }, body: PNG }),
    )
    await page.goto('/mail/1')
    await page.getByText('킥오프 참석자 조사').first().click()
  }

  test('답장 인용문 미리보기에 원본 인라인 이미지가 보이고, 발송 payload 에 재첨부 대상이 실린다', { tag: '@platform' }, async ({
    authenticatedPage: page,
  }) => {
    const sends = trackRequests(page, 'ANY', '/api/v1/mail/accounts/1/send')
    await mockInlineInbox(page)
    await page.route(
      (url) => url.pathname === '/api/v1/mail/accounts/1/send',
      async (route) => {
        await route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({ draftId: 900, sendAt: '2026-11-19T00:00:10Z' }),
        })
      },
    )

    await page.getByTestId('mail-reply').click()
    // 답장 인용문도 기본 펼침이다(WP-1746) — 토글을 누르면 도리어 접힌다.
    await expect(page.getByTestId('mail-compose-quote')).toHaveAttribute('open', '')

    // 미리보기: cid → data URI 치환, 실제 디코딩(naturalWidth=1), 매칭 안 된 cid 이미지는 제거됨
    const frame = page.frameLocator('[data-testid="mail-compose-quote-frame"]')
    await expect(frame.locator('#q-inline')).toHaveAttribute('src', /^data:image\/png;base64,/)
    // 인용 미리보기 srcdoc 재작성 순간의 evaluate 예외(문서 교체)는 poll 이 재시도하지 않으므로 넘겨 다시 잰다(WP-225).
    await expect
      .poll(() => retryOnNavigation(() => frame.locator('#q-inline').evaluate((el) => (el as HTMLImageElement).naturalWidth)))
      .toBe(1)
    await expect(frame.locator('#q-gone')).toHaveCount(0)

    await page.getByTestId('mail-compose-send').click()
    await sends.waitFor()
    const sent = sends.lastBody<{ bodyHtml: string; inlineImages?: { attachmentId: number; contentId: string }[] }>()
    // 발송 본문은 cid: 를 유지(서버가 같은 Content-ID 파트를 붙임) — data URI 가 섞이면 안 된다
    expect(sent!.bodyHtml).toContain('src="cid:7dc8b642.png"')
    expect(sent!.bodyHtml).not.toContain('data:image')
    expect(sent!.bodyHtml).not.toContain('cid:none.png')
    expect(sent!.inlineImages).toEqual([{ attachmentId: 21, contentId: '7dc8b642.png' }])
  })

})

// WP-3519 — 평문 메일의 인용은 pre 로 실린다. 줄바꿈 스타일이 듣지 않으면 긴 문단이 한 줄로 늘어나 오른쪽이 잘린다.
// 넘침은 jsdom 이 재지 못해 실제 브라우저에서 본다(스타일 값 자체는 lib/mailQuote.test.ts 가 지킨다).
test('평문 원문의 긴 문단·긴 주소가 답장 인용 미리보기에서 가로로 넘치지 않는다', { tag: '@layout' }, async ({
  authenticatedPage: page,
}) => {
  const bodyText = `${'간담회 준비 상황을 정리해 공유드립니다. '.repeat(12)}\n자료: https://example.com/${'a1b2c3d4e5'.repeat(18)}`
  await mockApi(page, 'GET', '/api/v1/mail/accounts', [mailAccount()])
  await mockApi(page, 'GET', '/api/v1/mail/accounts/1/messages', [summary({ id: 6, subject: '간담회 준비' })])
  await mockApi(page, 'GET', '/api/v1/mail/messages/6', detail({ id: 6, subject: '간담회 준비', bodyText, bodyHtml: null }))
  await page.goto('/mail/1')
  await page.getByText('간담회 준비').first().click()
  await page.getByTestId('mail-reply').click()

  const pre = page.frameLocator('[data-testid="mail-compose-quote-frame"]').locator('pre')
  await expect(pre).toContainText('간담회 준비 상황을')
  // 인용 미리보기 srcdoc 재작성 순간의 evaluate 예외(문서 교체)는 넘겨 다시 잰다(WP-225).
  await expect
    .poll(() => retryOnNavigation(() => pre.evaluate((el) => el.scrollWidth - el.clientWidth)))
    .toBeLessThanOrEqual(0)
})
