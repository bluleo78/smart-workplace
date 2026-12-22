import type { Page } from '@playwright/test'

/**
 * 파일 선택창 가로채기를 미리 켠다 (WP-3216·WP-3223).
 *
 * Playwright 는 'filechooser' 리스너를 처음 붙일 때 가로채기를 응답 없이 비동기로 켜, 클릭 직전에
 * waitForEvent('filechooser') 만 걸면 부하 속에서 이벤트를 놓친다. 그래서 page.goto 전에 빈 리스너를 건다.
 * 'filechooser' 를 기다리는 새 spec 은 page.goto 전에 이 함수를 부를 것.
 *
 * 아무것도 판정하지 않는다 — 선택창을 못 여는 회귀는 각 테스트의 waitForEvent 가 잡는다.
 * 앱 이어 쓰기(REUSE_APP)가 테스트마다 리스너를 떼므로 페이지를 기억하지 않고 부를 때마다 붙인다.
 */
export function armFileChooser(page: Page): void {
  page.on('filechooser', () => {})
}
