// 메일 작성·발송 E2E — 도크 배선(@wiring)과 브라우저가 필요한 것만 남긴다(백엔드 없이 page.route 모킹).
// IME·Tab 포커스(@input), 읽기 창 크기·AI 패널 배치·스크롤·링크 창 겹침(@layout).
// region 랜드마크·열림 초점·400 토스트(상단 위치)·읽기 창 Esc·AI 전체 화면/좁은 폭 접기는 mailCompose.test.tsx·mailComposeFold.test.tsx 로 옮겼다(WP-2419).
// 서식 토글·답장 inReplyTo·인용문 지운 작성·모듈 이탈 뒤 유지·보낸편지함 쿼리·읽기 창 전환(왕복·닫기·✕ 저장·검토 탭)은
// src/pages/mail/mailCompose.test.tsx(vitest, WP-984·WP-1743)가 지킨다.
import { mailAccount } from '../../factories/mail.factory'
import { mockApi } from '../../fixtures/api-mock'
import { expect, test } from '../../fixtures/auth.fixture'
import { commitImeThenEnterInSameTask } from '../../fixtures/ime'
import { trackRequests } from '../../fixtures/requests'
import { expectOnTop } from '../../fixtures/mobile.fixture'

test.describe('메일 작성·발송', () => {
  test.beforeEach(async ({ authenticatedPage: page }) => {
    // 메일 계정 1건 + 빈 INBOX 기본 모킹.
    await mockApi(page, 'GET', '/api/v1/mail/accounts', [mailAccount()])
    await page.route(
      (url) => url.pathname === '/api/v1/mail/accounts/1/messages',
      (route) => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify([]) }),
    )
  })

  test('새 메일 작성 → 발송 payload 검증 + 도크 닫힘', { tag: ['@wiring', '@smoke'] }, async ({ authenticatedPage: page }) => {
    // send POST 인터셉트.
    const sends = trackRequests(page, 'ANY', '/api/v1/mail/accounts/1/send')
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

    await page.goto('/mail/1')
    await page.getByTestId('mail-compose-new').click()
    await expect(page.getByTestId('mail-compose-dock')).toBeVisible()

    await page.getByTestId('mail-compose-to').fill('rcpt@test.local')
    await page.getByTestId('mail-compose-subject').fill('안녕하세요')
    // Tiptap contenteditable — click 후 keyboard.type 으로 입력.
    await page.getByTestId('mail-composer-body').click()
    await page.keyboard.type('본문입니다')
    await page.getByTestId('mail-compose-send').click()

    // payload 검증: to·subject·본문·inReplyToMessageId.
    await sends.waitFor()
    const body = sends.lastBody<{
      to: string[]
      subject: string
      bodyHtml: string
      bodyText: string
      inReplyToMessageId: number | null
    }>()!
    expect(body.to).toEqual(['rcpt@test.local'])
    expect(body.subject).toBe('안녕하세요')
    expect(body.bodyText).toContain('본문입니다')
    expect(body.bodyHtml).toContain('본문입니다')
    expect(body.inReplyToMessageId).toBeNull()

    // 발송 성공 시 도크 닫힘.
    await expect(page.getByTestId('mail-compose-dock')).toBeHidden()
  })

  // WP-333 — macOS Chrome 에서 한글 마지막 글자 조합 중 Enter 를 쳐도 그 글자가 남고 다음 문단으로 넘어간다(수정 뒤 동작 회귀 방지 —
  // 실제 입력기의 글자 소실은 합성 이벤트로 재현되지 않는다. wiki-ime-enter.spec.ts 참고).
  test('본문에서 마지막 글자 조합 중 Enter — 글자가 남고 문단이 나뉘어 발송된다 (Mac Chrome 순서)', { tag: '@input' }, async ({
    authenticatedPage: page,
  }) => {
    const sends = trackRequests(page, 'ANY', '/api/v1/mail/accounts/1/send')
    await page.route(
      (url) => url.pathname === '/api/v1/mail/accounts/1/send',
      (route) =>
        route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ draftId: 901, sendAt: '2026-11-19T00:00:10Z' }) }),
    )

    await page.goto('/mail/1')
    await page.getByTestId('mail-compose-new').click()
    await page.getByTestId('mail-compose-to').fill('rcpt@test.local')
    await page.getByTestId('mail-compose-subject').fill('조합')
    const bodyEditor = page.getByTestId('mail-composer-body')
    await bodyEditor.click()
    await page.keyboard.insertText('가나')
    await commitImeThenEnterInSameTask(bodyEditor, { composing: '닥', committed: '다' })
    await page.keyboard.insertText('둘째')
    await expect(bodyEditor.locator('p')).toHaveText(['가나다', '둘째'])

    await page.getByTestId('mail-compose-send').click()
    await sends.waitFor()
    expect(sends.lastBody<{ bodyHtml: string }>()!.bodyHtml).toContain('<p>가나다</p><p>둘째</p>')
  })

  test('작성 도크 입력 필드 키보드 포커스 이동 (focus-visible ring)', { tag: '@input' }, async ({ authenticatedPage: page }) => {
    // Tab 키로 받는사람 → 제목 필드 이동 시 각 필드에 포커스가 잡혀야 한다 (#303).
    await page.goto('/mail/1')
    await page.getByTestId('mail-compose-new').click()
    await expect(page.getByTestId('mail-compose-dock')).toBeVisible()
    // 열리면 받는사람에 초점이 있다(#802) — region 이름·초점 판정은 mailCompose.test.tsx 가 보고, 여기선 실제 Tab 이동의 출발점으로만 둔다.
    await expect(page.getByTestId('mail-compose-to')).toBeFocused()

    // 받는사람 클릭 후 Tab × 2 → 제목 필드 이동 검증
    // (참조/숨은참조 버튼이 Tab 순서에 포함되므로 2번 이동).
    await page.getByTestId('mail-compose-to').click()
    await expect(page.getByTestId('mail-compose-to')).toBeFocused()
    await page.keyboard.press('Tab')
    await page.keyboard.press('Tab')
    await expect(page.getByTestId('mail-compose-subject')).toBeFocused()
  })

  // WP-2871 머지 후 리뷰 후속 2 — ✕ 로 닫으면 초점이 BODY 로 떨어지지 않고 연 트리거(「편지쓰기」)로 돌아온다.
  // 작성창 닫기 뒤 초점 복귀는 CLAUDE.md 「테스트 종류 판정」의 @input 이다(jsdom 은 inert 를 구현하지 않아 모달 경로를 잴 수 없음).
  test('작성창을 ✕ 로 닫으면 초점이 「편지쓰기」 단추로 돌아간다', { tag: '@input' }, async ({ authenticatedPage: page }) => {
    await page.goto('/mail/1')
    const composeNew = page.getByTestId('mail-compose-new')
    await composeNew.click()
    await expect(page.getByTestId('mail-compose-dock')).toBeVisible()

    await page.getByRole('button', { name: '닫기' }).click()
    await expect(page.getByTestId('mail-compose-dock')).toBeHidden()

    // 닫힌 뒤 초점이 본문(BODY)으로 떨어지지 않는다 — 다음 Tab 이 페이지 맨 처음(건너뛰기 링크)부터 다시 시작하지 않는다.
    await expect(composeNew).toBeFocused()
  })

})

// WP-1743 — 데스크톱 작성창을 메일 읽기 자리로 옮긴다. 옛 「크게 보기」 가운데 큰 모달은 없어지고 그 자리를 읽기 창이 잇는다.
// 읽기 창은 페이지 일부라 배경(backdrop)·대화상자·inert 가 없다 — 전환 왕복·읽기 자리 채움·뒤 화면과의 겹침·좁은 폭/AI 전체 화면 접기·스크롤·링크 창 겹침을 여기서 본다.
// 전환 자체(호스트 이동·본문 유지·닫기)는 src/pages/mail/mailComposePane.test.tsx 가, Esc·닫기·AI 전체 화면/좁은 폭 접기는 mailCompose.test.tsx·mailComposeFold.test.tsx(vitest) 가 지킨다.
test.describe('메일 작성창 읽기 창 (WP-1743)', () => {
  test.beforeEach(async ({ authenticatedPage: page }) => {
    await mockApi(page, 'GET', '/api/v1/mail/accounts', [mailAccount()])
    await page.route(
      (url) => url.pathname === '/api/v1/mail/accounts/1/messages',
      (route) => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify([]) }),
    )
    await page.goto('/mail/1')
    await page.getByTestId('mail-compose-new').click()
    await expect(page.getByTestId('mail-compose-dock')).toBeVisible()
  })

  /** 지금 작성창 호스트가 읽기 자리 슬롯 안에 있는가 — 전환·복귀 판정을 한곳에서(포털 없이 DOM 만 옮긴다). */
  async function hostInPane(page: import('@playwright/test').Page) {
    return page.evaluate(() => document.querySelector('[data-compose-host]')?.closest('[data-testid="mail-compose-pane-slot"]') != null)
  }

  /** 작성창 패널(mail-compose-dock) 박스 — 작은 창/읽기 창 어디에 있든 같은 locator 로 잡는다. */
  async function dockBox(page: import('@playwright/test').Page) {
    return (await page.getByTestId('mail-compose-dock').boundingBox())!
  }

  /** 읽기 자리(mail-detail-pane) 박스 — 읽기 창 패널이 이 박스를 그대로 채우는지 비교한다. */
  async function detailBox(page: import('@playwright/test').Page) {
    return (await page.getByTestId('mail-detail-pane').boundingBox())!
  }

  /** 두 박스가 같은 자리·같은 크기인가(레이 측정 오차 2px 허용). */
  function sameBox(a: { x: number; y: number; width: number; height: number }, b: { x: number; y: number; width: number; height: number }) {
    expect(Math.abs(a.x - b.x)).toBeLessThanOrEqual(2)
    expect(Math.abs(a.y - b.y)).toBeLessThanOrEqual(2)
    expect(Math.abs(a.width - b.width)).toBeLessThanOrEqual(2)
    expect(Math.abs(a.height - b.height)).toBeLessThanOrEqual(2)
  }

  test('「읽기 창으로」 → 읽기 자리 박스를 채우고, 「우측 하단으로」로 왕복한다', { tag: '@layout' }, async ({ authenticatedPage: page }) => {
    const small = await dockBox(page)
    expect(small.width).toBeLessThan(560)
    const smallEditor = (await page.getByTestId('mail-composer-body').boundingBox())!

    await page.getByTestId('mail-compose-to-pane').click()
    await expect.poll(() => hostInPane(page)).toBe(true)
    // 읽기 창 패널이 읽기 자리 박스를 그대로 채운다 — 호스트만 옮겨 슬롯이 레이아웃에 끼지 않는다(display: contents).
    sameBox(await dockBox(page), await detailBox(page))
    // 모달(가운데 큰 창)의 대화상자는 없다 — 읽기 창은 페이지 일부다(설계 결정 7).
    await expect(page.getByRole('dialog')).toHaveCount(0)
    // 에디터는 남은 높이를 채운다 — 작은 창의 상한(40vh)보다 확실히 크다(옛 크게 보기와 같은 높이 규칙).
    const editor = (await page.getByTestId('mail-composer-body').boundingBox())!
    expect(editor.height).toBeGreaterThan(smallEditor.height)
    expect(editor.height).toBeGreaterThan(page.viewportSize()!.height * 0.4)

    await page.getByTestId('mail-compose-to-dock').click()
    await expect.poll(() => hostInPane(page)).toBe(false)
    // 우측 하단 작은 창으로 돌아왔고(32rem), 접힌 상태라 본문 영역은 숨어 있다 — 쓰던 내용은 남아 있다(vitest 가 확인).
    expect((await dockBox(page)).width).toBeLessThan(560)
    await expect(page.getByTestId('mail-composer-body')).toBeHidden()
  })

  test('「읽기 창으로」 중에도 뒤 화면을 쓴다 — AI 옆 패널을 열어도 작성창은 읽기 창에 남는다', { tag: '@layout' }, async ({ authenticatedPage: page }) => {
    await page.route('**/api/v1/home/sessions**', (r) => r.fulfill({ json: { items: [], nextCursor: null } }))
    await page.getByTestId('mail-compose-subject').fill('AI 와 함께')
    await page.getByTestId('mail-compose-to-pane').click()
    await expect.poll(() => hostInPane(page)).toBe(true)
    // 뒤 화면이 잠기지 않는다 — 페이지 직접 자식에 inert 가 없고(상단 틀 [data-ai-chip] 은 헤더 넣기 동안 스스로 inert 라 뺀다, WP-2925), 상단 칩도 그대로 눌린다(모달 배경이 없어졌다).
    expect(await page.evaluate(() => document.querySelector('[data-ai-page-root] > [inert]:not([data-ai-chip])') == null)).toBe(true)
    const chip = page.getByTestId('chat-launcher')
    await expectOnTop(page, chip, '[data-testid="chat-launcher"]')
    expect(await chip.evaluate((el) => el.closest('[inert]') != null)).toBe(false)
    await chip.click()
    const panel = page.getByTestId('ai-side-panel')
    await expect(panel).toBeVisible()
    // 쓰던 제목은 그대로, 작성창은 읽기 자리에서 움직이지 않는다 — 옛 모달의 "패널 왼쪽 가운데 재배치"는 없다.
    await expect(page.getByTestId('mail-compose-subject')).toHaveValue('AI 와 함께')
    await expect(async () => {
      expect(await hostInPane(page)).toBe(true)
      const d = await dockBox(page)
      const p = (await panel.boundingBox())!
      expect(d.x + d.width).toBeLessThanOrEqual(p.x + 1)
    }).toPass()
    await expectOnTop(page, panel, '[data-testid="ai-side-panel"]')
  })

  test('읽기 창에서 본문이 길어 스크롤돼도 서식 버튼과 보내기가 보인다', { tag: '@layout' }, async ({ authenticatedPage: page }) => {
    await page.getByTestId('mail-compose-to-pane').click()
    await expect.poll(() => hostInPane(page)).toBe(true)
    await page.getByTestId('mail-composer-body').click()
    // 줄마다 글자를 하나씩 치면 4초가 넘는다 — 줄 글자는 한 번에 넣고(insertText) Enter 만 눌러 문단을 만든다.
    for (let i = 0; i < 60; i++) {
      await page.keyboard.insertText(`줄 ${i}`)
      await page.keyboard.press('Enter')
    }
    const pane = await dockBox(page)
    const within = async (testId: string) => {
      const box = (await page.getByTestId(testId).boundingBox())!
      return box.y >= pane.y - 1 && box.y + box.height <= pane.y + pane.height + 1
    }
    // 본문 끝(커서 위치)으로 스크롤된 상태 — 툴바는 위에 붙어 있고 보내기는 아래에 남는다.
    await expect.poll(() => within('mail-composer-toolbar')).toBe(true)
    await expect.poll(() => within('mail-compose-send')).toBe(true)
    await expectOnTop(page, page.getByRole('button', { name: '굵게' }), '[data-testid="mail-composer-toolbar"] button')
    await expectOnTop(page, page.getByTestId('mail-compose-send'), '[data-testid="mail-compose-send"]')
  })

  test('읽기 창에서 링크 삽입 창은 작성창 위에 뜨고, 그 Esc 는 링크 창만 닫는다', { tag: '@layout' }, async ({ authenticatedPage: page }) => {
    await page.getByTestId('mail-compose-to-pane').click()
    await expect.poll(() => hostInPane(page)).toBe(true)
    await page.getByTestId('mail-composer-body').click()
    await page.getByRole('button', { name: '링크' }).click()
    const dialog = page.getByTestId('link-url-dialog')
    await expect(dialog).toBeVisible()
    await expectOnTop(page, dialog, '[data-testid="link-url-dialog"]')
    // 링크 창의 Esc 는 링크 창만 닫고, 읽기 창은 그대로다(접히지 않는다).
    await page.getByTestId('link-url-input').press('Escape')
    await expect(dialog).toBeHidden()
    await expect.poll(() => hostInPane(page)).toBe(true)
    await expect(page.getByTestId('mail-compose-dock')).toBeVisible()
  })
})
