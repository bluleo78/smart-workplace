// 설정 › 앱 설정 › 결재(WP-3192) — 목록에서 양식을 열어 고치고 저장하는 배선만 브라우저로 본다.
// 칸 순서·key·409·접두 등 화면 로직은 src/pages/settings/apps/approvalAppSettings.test.tsx·approvalFormEdit.test.tsx 가 지킨다.
import type { ApprovalForm } from '../../../src/types/approval'
import { expect, test } from '../../fixtures/auth.fixture'
import { trackRequests } from '../../fixtures/requests'

const ADMIN = '/api/v1/admin/approval-forms'
const json = (body: unknown, status = 200) => ({ status, contentType: 'application/json', body: JSON.stringify(body) })

const FORM: ApprovalForm = {
  id: 7,
  builtInCode: null,
  name: '출장 신청',
  description: '출장 전에 올립니다',
  bodyTemplate: '',
  fields: [{ key: 'field_1', label: '목적지', type: 'TEXT', required: true, options: [], help: '' }],
  defaultLine: { orgApprovers: true, steps: [] },
  enabled: true,
  sortOrder: 1,
  version: 3,
  updatedAt: '2026-12-22T00:00:00Z',
}

test.describe('설정 › 앱 설정 › 결재', () => {
  test('목록의 양식을 열어 이름을 고치고 저장하면 PUT 이 나가고 목록으로 돌아온다', { tag: ['@wiring'] }, async ({ adminPage: page }) => {
    await page.route(
      (u) => u.pathname.startsWith(ADMIN),
      (r) => {
        const path = new URL(r.request().url()).pathname
        const method = r.request().method()
        if (path === ADMIN && method === 'GET') return r.fulfill(json([FORM]))
        if (path === `${ADMIN}/7` && method === 'GET') return r.fulfill(json(FORM))
        if (path === `${ADMIN}/7` && method === 'PUT') return r.fulfill(json({ ...FORM, version: 4 }))
        return r.fallback()
      },
    )
    await page.route(
      (u) => u.pathname === '/api/v1/admin/approval-settings',
      (r) => r.fulfill(json({ docPrefix: null, effectivePrefix: 'DOC' })),
    )
    const puts = trackRequests(page, 'PUT', `${ADMIN}/7`)

    await page.goto('/settings/apps/approval')
    await expect(page.getByTestId('approval-app-settings-page')).toBeVisible()
    await expect(page.getByTestId('approval-form-row-7')).toContainText('출장 신청')

    await page.getByTestId('approval-form-row-7').getByRole('link', { name: '출장 신청' }).click()
    await expect(page.getByTestId('approval-form-edit-page')).toBeVisible()
    const name = page.getByLabel('이름', { exact: true })
    await expect(name).toHaveValue('출장 신청')
    await name.fill('해외 출장 신청')
    await page.getByRole('button', { name: '저장' }).click()

    await expect.poll(() => puts.lastBody<{ name: string; version: number; fields: { key: string }[] }>()).toMatchObject({
      name: '해외 출장 신청',
      version: 3,
      fields: [{ key: 'field_1' }],
    })
    await expect(page).toHaveURL(/\/settings\/apps\/approval$/)
    await expect(page.getByTestId('approval-app-settings-page')).toBeVisible()
  })
})
