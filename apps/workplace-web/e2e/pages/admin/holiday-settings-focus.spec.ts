// /settings/holidays — 추가·삭제 뒤 포커스 E2E(WP-3570).
// @input: 크롬은 잠긴 단추·사라진 단추에서 포커스를 body 로 빼는데 jsdom 은 그러지 않아 vitest 로는 판정할 수 없다.

import { expect, test } from '../../fixtures/auth.fixture';
import type { AddCompanyHolidayRequest, CompanyHoliday, HolidaySettings } from '../../../src/api/companyHolidays';

test.describe('/settings/holidays — 포커스 유지', () => {
  test('키보드로 추가·삭제해도 포커스가 이어 쓸 곳에 남는다 (WP-3570)', { tag: '@input' }, async ({ adminPage: page }) => {
    // POST·DELETE 가 목록에 반영되는 상태형 모킹 — 행이 실제로 생기고 사라져야 포커스 이동을 볼 수 있다.
    let holidays: CompanyHoliday[] = [
      { id: 7, date: '2027-02-04', name: '창립기념일', yearly: true },
      { id: 9, date: '2027-05-03', name: '임시 휴무', yearly: false },
    ];
    await page.route(
      (url) => url.pathname.startsWith('/api/v1/admin/holidays'),
      (route) => {
        const request = route.request();
        if (request.method() === 'POST') {
          const row: CompanyHoliday = { id: 11, ...(request.postDataJSON() as AddCompanyHolidayRequest) };
          holidays = [...holidays, row];
          return route.fulfill({ status: 201, json: row });
        }
        if (request.method() === 'DELETE') {
          const id = Number(new URL(request.url()).pathname.split('/').pop());
          holidays = holidays.filter((h) => h.id !== id);
          return route.fulfill({ status: 204 });
        }
        const settings: HolidaySettings = { publicHolidayCount: 15, publicHolidayRefreshedAt: null, companyHolidays: holidays };
        return route.fulfill({ json: settings });
      },
    );

    await page.goto('/settings/holidays');
    const dateInput = page.getByLabel('날짜');
    const deleteButton = (name: string) => page.getByRole('button', { name: `${name} 삭제` });
    // 포커스가 온 직후에는 앞 삭제가 아직 끝나는 중이라 Enter 가 무시될 수 있다 — 풀린 뒤 누른다.
    const pressDelete = async (name: string) => {
      await expect(deleteButton(name)).not.toHaveAttribute('aria-disabled', 'true');
      await page.keyboard.press('Enter');
      await expect(deleteButton(name)).toHaveCount(0);
    };

    // 추가 — 폼이 비워지면 날짜 칸으로
    await dateInput.fill('2027-07-01');
    await page.getByLabel('이름').fill('워크숍');
    await page.getByRole('button', { name: '추가' }).focus();
    await page.keyboard.press('Enter');
    await expect(deleteButton('워크숍')).toBeVisible();
    await expect(dateInput).toBeFocused();

    // 삭제 — 다음 행의 삭제 단추로
    await deleteButton('창립기념일').focus();
    await pressDelete('창립기념일');
    await expect(deleteButton('임시 휴무')).toBeFocused();

    // 남은 행을 모두 지우면 날짜 칸으로
    await pressDelete('임시 휴무');
    await expect(deleteButton('워크숍')).toBeFocused();
    await pressDelete('워크숍');
    await expect(dateInput).toBeFocused();
  });
});
