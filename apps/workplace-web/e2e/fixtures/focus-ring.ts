// 처리 중·잠긴 단추·스위치·칸의 초점 링 판정 — 여러 spec 이 함께 쓴다(WP-3291, WP-3328).
import type { Locator } from '@playwright/test'

import { expect } from './auth.fixture'
import { expectTheme } from './contrast'

/**
 * 초점 링이 온전히 보이는가 — 불투명한 링이 제 굵기(칸·outline 단추 3px, 틈이 있는 default 단추·스위치는 틈까지 5px)로 있고,
 * 흐리기(opacity)가 링까지 옅게 하지 않는다.
 */
export async function expectFullRing(el: Locator, width: '3px' | '5px'): Promise<void> {
  // 전환(transition-all) 중간 값으로 거짓 통과하지 않게 끝난 뒤에 잰다(돌아가는 아이콘은 자식이라 여기 안 잡힌다).
  await el.evaluate((node) => Promise.allSettled(node.getAnimations().map((a) => a.finished)))
  // 색에 알파(/)가 있으면 맞지 않는다
  await expect(el).toHaveCSS('box-shadow', new RegExp(`oklch\\([^/)]+\\) 0px 0px 0px ${width}`))
  await expect(el).toHaveCSS('opacity', '1')
}

/** 라이트에서 본 뒤 다크로 바꿔 한 번 더 본다. 부른 뒤 화면은 다크로 남는다. */
export async function expectFullRingInBothThemes(el: Locator, width: '3px' | '5px'): Promise<void> {
  const page = el.page()
  await expectTheme(page, 'light')
  await expectFullRing(el, width)
  await page.emulateMedia({ colorScheme: 'dark' })
  await expectTheme(page, 'dark')
  await expectFullRing(el, width)
}
