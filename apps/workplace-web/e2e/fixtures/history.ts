import type { Page } from '@playwright/test';

/** 지금 서 있는 앱 기록 항목의 라우터 key — 같은 주소의 다른 항목(남은 문서 안 칸·한 칸 더 되돌아감)과 구별한다(WP-3430). */
export const historyKey = (page: Page) => page.evaluate(() => (history.state as { key?: string } | null)?.key);
