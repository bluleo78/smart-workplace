// 도움말 문맥 따라가기(WP-1506) — API 토큰 화면(/settings/tokens)에서 도움말 패널이 화면 문맥을 따라 절을 고르는지 실제 브라우저로 본다.
// 신호 우선순위·층 올라가기·스크롤 칸 고르기·기록 규칙은 순수 함수(helpContext·helpNav)와 HelpPanel/훅 vitest 가 지킨다.
// 여기엔 jsdom 이 거짓으로 통과하거나 잴 수 없는 것만 둔다:
// - @input: 실제 포커스 이동(focusin)·Tab 이동으로 칸의 절이 바뀌는지, 대화상자를 열고 Esc 로 닫으면
//   포커스가 돌아온 단추의 절로 되돌아오는지(포인터가 패널 위일 때 얼림·풀림은 HelpPanel.test.tsx 가 지킨다 — WP-2419)
// - @layout: 실제 스크롤 위치에서 기준선(보이는 높이 30%)에 걸친 칸을 고르고, 스크롤이 멈춘 뒤 200ms 에야 바뀌는지,
//   도움말을 연 뒤 목록 데이터가 늦게 와 칸 위치가 밀려도 스크롤 전이면 다시 재는지
// 도움말 묶음은 작은 목(help-bundle-mock 의 「내 설정」 장), 토큰 API 는 목록만 주는 목이다.
import type { Page } from '@playwright/test'

import { mockApi } from '../../fixtures/api-mock'
import { expect, test } from '../../fixtures/auth.fixture'
import { mockHelpBundle } from '../../fixtures/help-bundle-mock'
import { gate } from '../../fixtures/wait'

/** 토큰 목록 행 — UserApiToken 응답 꼴(api-tokens.spec 의 목과 같은 필드). */
function token(id: number) {
  return {
    id,
    name: `토큰 ${id}`,
    tokenPrefix: `swp_test${id}`,
    tenantId: 1,
    expiresAt: null,
    createdAt: '2026-11-01T00:00:00Z',
    lastUsedAt: null,
    revokedAt: null,
  }
}

/** 토큰 목록 GET 을 count 개로 답한다 — 스크롤 테스트는 목록을 길게 해 본문이 스크롤되게 한다. */
async function mockTokens(page: Page, count: number) {
  // 「연결된 앱」 절(WP-1687)이 읽는 연결 목록 — 빈 목록이라 절이 숨고 스크롤 측정에 끼지 않는다(목이 없으면 503 → 오류 줄이 섞인다).
  await mockApi(page, 'GET', '/api/v1/users/me/oauth-connections', [])
  await page.route(/\/api\/v1\/users\/me\/api-tokens$/, (route) =>
    route.request().method() === 'GET'
      ? route.fulfill({ json: Array.from({ length: count }, (_, i) => token(i + 1)) })
      : route.fallback(),
  )
}

/** API 토큰 화면을 열고 도움말 패널을 연다 — 목록 행이 그려진 뒤 연다(첫 측정이 다 그려진 화면을 재게). */
async function openTokensWithHelp(page: Page, count = 1) {
  await mockHelpBundle(page)
  await mockTokens(page, count)
  await page.goto('/settings/tokens')
  await expect(page.getByTestId(/^token-row-\d+$/)).toHaveCount(count)
  await page.getByTestId('help-toggle').click()
  await expect(page.getByTestId('help-panel')).toBeVisible()
}

/** 패널 루트 — data-help-source 가 지금 보이는 절의 출처(selected|dialog|focus|scroll|address). */
function panelBody(page: Page) {
  return page.getByTestId('help-panel-body')
}

/**
 * 브레드크럼의 마지막 항목 — 지금 보이는 절의 화면 칸 이름(label).
 * 역할(listitem)이 아니라 li 로 찾는다 — 모달이 열리면 Radix 가 바깥(패널 포함)을 aria-hidden 으로 가려 역할 조회에서 빠진다.
 */
function currentCrumb(page: Page) {
  return page.getByTestId('help-breadcrumb').locator('li').last()
}

/** 보이는 절이 label 이고 출처가 source 인지 함께 본다. */
async function expectShown(page: Page, label: string, source: string) {
  await expect(currentCrumb(page)).toContainText(label)
  await expect(panelBody(page)).toHaveAttribute('data-help-source', source)
}

/** 「도구에 연결하기」 칸의 설치 명령 복사 단추 — 그 칸의 대표 조작 요소. */
function connectCopy(page: Page) {
  return page.getByTestId('connect-guide-plugin-install-command-copy')
}

test.describe('도움말 문맥 따라가기 — API 토큰 화면', () => {
  test('포커스를 옮기면 도움말이 그 칸의 절로 바뀌고(누른 단추 이름 강조), 대화상자를 열면 대화상자 절·Esc 로 닫으면 돌아온 단추의 절이다', { tag: '@input' }, async ({ authenticatedPage: page }) => {
    await openTokensWithHelp(page)

    await test.step('포커스·Tab 이동 → 칸의 절·단추 이름 강조', async () => {
      await connectCopy(page).focus()
      await expectShown(page, '도구에 연결하기', 'focus')
      await expect(panelBody(page)).toContainText('연결 절 본문')

      // 헤더 「토큰 발급」 단추로 포커스를 옮기면 발급 절 — 본문의 **토큰 발급** 이 단추 이름과 같아 강조된다.
      await page.getByTestId('token-issue-open').focus()
      await expectShown(page, 'API 토큰 발급', 'focus')
      await expect(panelBody(page).locator('strong[data-help-active]')).toHaveText('토큰 발급')

      // 실제 키보드 이동(Tab)도 같은 신호 — 발급 단추 다음 탭 정지점은 목록 행의 「폐기」 단추라 목록 절, 강조도 **폐기** 로 옮긴다.
      await page.keyboard.press('Tab')
      await expect(page.getByTestId('token-revoke-1')).toBeFocused()
      await expectShown(page, 'API 토큰 목록', 'focus')
      await expect(panelBody(page).locator('strong[data-help-active]')).toHaveText('폐기')
    })

    await test.step('대화상자 열기 → 대화상자 절, Esc → 돌아온 단추의 절', async () => {
      // 같은 화면 설정(도움말 번들·토큰 목록·goto)을 다시 하지 않고 이어서 — 대화상자 열기·Esc 복원(WP-2419 합침).
      await connectCopy(page).focus()
      await expectShown(page, '도구에 연결하기', 'focus')

      // 발급 대화상자를 열면 출처가 대화상자 — 단추 포커스(같은 절)보다 대화상자 신호가 이긴다.
      // 모달의 흐린 막이 패널도 덮으므로(설계 결정 12) 패널은 만지지 않고 내용만 본다.
      await page.getByTestId('token-issue-open').click()
      await expect(page.getByTestId('token-issue-form-dialog')).toBeVisible()
      await expectShown(page, 'API 토큰 발급', 'dialog')

      // Esc 로 닫으면 포커스가 「토큰 발급」 단추로 돌아온다 — 닫힌 뒤 보이는 절은 대화상자 전 신호가 아니라 돌아온 포커스의 칸.
      await page.keyboard.press('Escape')
      await expect(page.getByTestId('token-issue-form-dialog')).toBeHidden()
      await expect(page.getByTestId('token-issue-open')).toBeFocused()
      await expectShown(page, 'API 토큰 발급', 'focus')

      await connectCopy(page).focus()
      await expectShown(page, '도구에 연결하기', 'focus')
    })
  })

  test('스크롤이 멈추고 200ms 뒤에 기준선 아래 칸의 절을 따라간다', { tag: '@layout' }, async ({ authenticatedPage: page }) => {
    // 낮은 창 + 토큰 10개 — 본문(page-body)이 스크롤되고, 처음엔 기준선(보이는 높이 30%)이 목록 칸에 걸린다.
    await page.setViewportSize({ width: 1280, height: 500 })
    await page.clock.install()
    await openTokensWithHelp(page, 10)
    await expectShown(page, 'API 토큰 목록', 'scroll')

    // 앱 타이머(스크롤 멈춤 200ms)를 테스트가 흘리도록 시계를 세운다.
    await page.clock.pauseAt(new Date(Date.now() + 60_000))

    // 「도구에 연결하기」 칸 위끝이 기준선보다 조금 위에 오게 본문을 스크롤한다 — 스크롤 이벤트가 실제로 난 뒤에 돌아온다.
    await page.evaluate(async () => {
      const scroller = document.querySelector<HTMLElement>('[data-ai-page-root] main [data-testid="page-body"]')!
      const section = document.querySelector<HTMLElement>('[data-testid="token-connect-guide"]')!
      const offset = section.getBoundingClientRect().top - scroller.getBoundingClientRect().top
      const scrolled = new Promise<void>((resolve) => scroller.addEventListener('scroll', () => resolve(), { once: true }))
      scroller.scrollTo({ top: scroller.scrollTop + offset - scroller.clientHeight * 0.2, behavior: 'instant' })
      await scrolled
    })
    // 스크롤이 실제로 됐고 맨 아래가 아닌지(맨 아래면 기준선이 60% 로 바뀐다) — 낮은 창·긴 목록이 의도대로인지 확인.
    const geometry = await page.evaluate(() => {
      const scroller = document.querySelector<HTMLElement>('[data-ai-page-root] main [data-testid="page-body"]')!
      return { top: scroller.scrollTop, room: scroller.scrollHeight - scroller.clientHeight }
    })
    expect(geometry.top, '본문이 스크롤됨').toBeGreaterThan(0)
    expect(geometry.top, '맨 아래가 아님').toBeLessThan(geometry.room - 1)

    // 멈춘 지 150ms — 아직 재지 않아 목록 절 그대로.
    await page.clock.runFor(150)
    await expectShown(page, 'API 토큰 목록', 'scroll')
    // 200ms 를 넘기면 기준선 아래 칸(도구에 연결하기)으로 바뀐다.
    await page.clock.runFor(100)
    await expectShown(page, '도구에 연결하기', 'scroll')
  })

  test('도움말을 연 뒤 토큰 목록이 늦게 와 칸이 아래로 밀려도 스크롤 전이면 다시 재 목록 절을 보인다', { tag: '@layout' }, async ({ authenticatedPage: page }) => {
    // 라이브 검증에서 찾은 결함 — 목록이 비어 있을 때 잰 「도구에 연결하기」가 행이 그려진 뒤에도 남았다.
    await page.setViewportSize({ width: 1440, height: 900 })
    await mockHelpBundle(page)
    // 토큰 목록 응답을 붙잡아 둔다 — 도움말이 먼저 열려 빈 화면을 재게.
    const rows = gate()
    await mockApi(page, 'GET', '/api/v1/users/me/oauth-connections', [])
    await page.route(/\/api\/v1\/users\/me\/api-tokens$/, async (route) => {
      if (route.request().method() !== 'GET') return route.fallback()
      await rows.p
      await route.fulfill({ json: Array.from({ length: 8 }, (_, i) => token(i + 1)) })
    })
    await page.goto('/settings/tokens')
    await expect(connectCopy(page)).toBeVisible()
    await page.getByTestId('help-toggle').click()
    await expect(page.getByTestId('help-panel')).toBeVisible()
    // 행이 없을 때는 「도구에 연결하기」 칸이 기준선에 걸린다 — 이 테스트가 결함 상황을 재현하는지 확인.
    await expectShown(page, '도구에 연결하기', 'scroll')

    rows.release()
    await expect(page.getByTestId(/^token-row-\d+$/)).toHaveCount(8)
    await expectShown(page, 'API 토큰 목록', 'scroll')
  })
})
