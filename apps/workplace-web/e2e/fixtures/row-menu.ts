// 이슈 행·카드 ⋯ 메뉴를 키보드로 다루는 절차 — 목록·보드 spec 공용.
import type { Page } from '@playwright/test';

/**
 * ⋯ 메뉴에서 키보드로 삭제를 고르고 확인 창에서 확정한다.
 * ⋯ 에는 스크롤 없이 초점을 준다 — 행이 걸린 자리를 재는 테스트가 맞춰 둔 스크롤을 흩뜨리지 않게.
 */
export async function deleteViaRowMenu(page: Page, menuTestId: string) {
  await page.getByTestId(menuTestId).evaluate((el: HTMLElement) => el.focus({ preventScroll: true }));
  await page.keyboard.press('Enter');
  await page.getByTestId('row-menu-delete').focus();
  await page.keyboard.press('Enter');
  await page.getByRole('alertdialog').getByRole('button', { name: '삭제' }).click();
}
