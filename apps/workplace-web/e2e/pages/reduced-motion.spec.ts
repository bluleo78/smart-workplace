import { expect, test } from '../fixtures/auth.fixture'

// reduced-motion.spec.ts — 동작 줄이기(prefers-reduced-motion) 전역 규칙의 브라우저 판정분(WP-2479).
// 왜 E2E 인가: jsdom 은 media query 와 cascade(레이어 안 utilities vs 레이어 밖 규칙)를 계산하지 못해
// index.css 규칙이 실제로 animate-in 을 이기는지 알 수 없다. 규칙 텍스트의 존재·위치는 vitest(src/lib/reducedMotionCss.test.ts)가 지킨다.
// 통합 검색 팔레트(role=dialog, Radix Dialog 의 animate-in)를 대표로 열어 계산된 animationName 을 읽는다.

test.describe('동작 줄이기 설정', { tag: '@platform' }, () => {
  test('동작 줄이기면 열림 애니메이션이 꺼지고, 아니면 enter 로 열린다', async ({ authenticatedPage: page }) => {
    await page.setViewportSize({ width: 1280, height: 800 })
    await page.emulateMedia({ reducedMotion: 'no-preference' })
    await page.goto('/')
    await page.getByTestId('global-search-toggle').click()
    await expect(page.getByTestId('global-search')).toBeVisible()

    // 계산된 animationName 은 선언값이라 모션이 끝난 뒤에도 남는다 — 타이밍에 기대지 않는다.
    // (animationDuration 은 fixture 가 전역으로 0s 로 눌러 둬 판정에 쓸 수 없다.)
    const dialog = page.getByRole('dialog')
    const animationName = () => dialog.evaluate((el) => getComputedStyle(el).animationName)

    // 기준: 동작 줄이기가 아니면 그대로 enter — 아래 none 이 원래부터 none 이었던 것이 아님을 보인다.
    expect(await animationName()).toBe('enter')

    // 같은 열린 팔레트에서 설정만 바꾼다(media query 는 계산 스타일에 바로 반영된다).
    await page.emulateMedia({ reducedMotion: 'reduce' })
    await expect.poll(animationName).toBe('none')
  })
})
