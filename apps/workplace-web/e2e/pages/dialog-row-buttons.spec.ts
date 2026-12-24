// 창 안 목록 행의 작은 단추 E2E (WP-3312, 백엔드 없이 page.route 모킹).
// 버전 이력의 「다운로드」「이 버전으로 롤백」과 작업 기록의 「고치기」「지우기」가 휴대폰 폭에서 32px 이상이고
// 긴 이름·메모에도 창 밖으로 밀리지 않는지 본다 — 높이·넘침은 jsdom 이 잴 수 없다(@layout).
import type { Locator } from '@playwright/test'

import type { IssueWorklog } from '../../src/types/issueWorklog'
import { createVersion } from '../factories/drive.factory'
import { expect, test } from '../fixtures/auth.fixture'
import { openDriveFileDialog } from '../fixtures/drive-mock'
import { mockAgentWorkDetail } from '../fixtures/issue-detail-mock'
import { boxOf, expectInside } from '../fixtures/layout'

/** 창 안 단추의 최소 높이(size="sm"). */
const MIN_BUTTON_HEIGHT = 32
/** 버전 정보 글이 단추에 밀려 사라지지 않는 최소 폭. */
const MIN_INFO_WIDTH = 120

const LONG_NAME = '아주긴이름을가진업로더홍길동선생님'
const LONG_COMMENT = '2026 협력사 단가표를 검토하고 반영한 최종 수정본_Without_Any_Spaces_ABCDEFGHIJKLMNOPQRSTUVWXYZ_0123456789'

const version = (versionNo: number, current: boolean) =>
  createVersion({ versionNo, current, fileId: 1020, uploadedByName: LONG_NAME, comment: LONG_COMMENT })

const worklog = (id: number): IssueWorklog => ({
  id,
  author: { username: 'long', name: LONG_NAME },
  workDate: '2026-12-24',
  minutes: 90 + id,
  note: LONG_COMMENT,
  createdAt: '2026-12-24T01:00:00Z',
  canEdit: true,
  canDelete: true,
})

// 창의 확대 애니메이션 중에는 크기가 작게 재지므로 끝난 뒤에 잰다.
async function settle(dialog: Locator) {
  await dialog.evaluate((el) => Promise.all(el.getAnimations().map((a) => a.finished)))
}

// 단추가 32px 이상이고 창 안에 있다.
async function expectRowButton(button: Locator, dialog: Locator) {
  const box = await boxOf(button)
  expect(box.height, `${await button.textContent()} 높이`).toBeGreaterThanOrEqual(MIN_BUTTON_HEIGHT)
  await expectInside(button, dialog)
}

// 가로로 넘친 내용이 없다 — 세로 스크롤 목록은 가로 넘침을 안에 가두므로 창과 따로 잰다.
async function expectNoXOverflow(target: Locator, name: string) {
  const over = await target.evaluate((el) => el.scrollWidth - el.clientWidth)
  expect(over, `${name} 가로 넘침`).toBeLessThanOrEqual(0)
}

test.describe('창 안 목록 행의 작은 단추 (390px)', () => {
  test.use({ viewport: { width: 390, height: 844 } })

  test('버전 이력의 다운로드·롤백 단추는 32px 이고 긴 정보에도 창 안에 있다', { tag: '@layout' }, async ({ authenticatedPage: page }) => {
    await page.route('**/api/v1/drive/files/20/versions', (route) =>
      route.fulfill({ json: [version(12, true), version(11, false)] }),
    )
    const dialog = await openDriveFileDialog(page, '2026 협력사 단가표 최종 검토본.md', '버전 이력')
    await expect(dialog.getByTestId('version-row-11')).toBeVisible()
    await settle(dialog)

    for (const no of [12, 11]) {
      const row = dialog.getByTestId(`version-row-${no}`)
      await expectRowButton(row.getByRole('button', { name: '다운로드' }), dialog)
      const infoText = row.getByText(LONG_NAME)
      const info = await boxOf(infoText)
      expect(info.width, `v${no} 정보 글 폭`).toBeGreaterThanOrEqual(MIN_INFO_WIDTH)
      // 휴대폰에서는 툴팁이 없다 — 긴 메모도 잘리지 않고 줄이 바뀌어 다 보인다.
      await expectNoXOverflow(infoText, `v${no} 정보 글`)
    }
    await expectRowButton(dialog.getByRole('button', { name: '이 버전으로 롤백' }), dialog)
    await expectNoXOverflow(dialog, '버전 이력 창')
  })

  test('작업 기록 전체의 고치기·지우기 단추는 32px 이고 긴 메모에도 창 안에 있다', { tag: '@layout' }, async ({ authenticatedPage: page }) => {
    await mockAgentWorkDetail(page, undefined, { estimateMinutes: 480, spentMinutes: 276, remainingMinutes: 204 })
    await page.route(
      (u) => u.pathname === '/api/v1/projects/WP/issues/12/worklogs',
      (route) => route.fulfill({ json: [worklog(1), worklog(2), worklog(3)] }),
    )
    await page.goto('/projects/WP/issues/12')
    await page.getByTestId('mobile-prop-time').click()
    await page.getByTestId('issue-time-sheet').getByRole('button', { name: '전체 보기' }).click()
    const dialog = page.getByTestId('worklog-list-dialog')
    const row = dialog.getByTestId('worklog-row-1')
    await expect(row).toBeVisible()
    await settle(dialog)

    await expectRowButton(row.getByRole('button', { name: /고치기$/ }), dialog)
    await expectRowButton(row.getByRole('button', { name: /지우기$/ }), dialog)
    await expectNoXOverflow(dialog, '작업 기록 창')
    await expectNoXOverflow(dialog.getByRole('list'), '작업 기록 목록')
  })
})
