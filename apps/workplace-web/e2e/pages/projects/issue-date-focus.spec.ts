// 이슈 상세 날짜 칸의 포커스 유지(WP-3551) — 실제 브라우저 포커스(@input). 저장 중 날짜 단추가 잠기면 브라우저는 포커스를 <body> 로 빼지만
// vitest 의 DOM 은 그대로 둔다. 칸별(시작일)·저장 실패·옮긴 포커스는 issueDueDatePicker.test 가 지킨다.
import { createIssue, createIssueDetail } from '../../factories/issue.factory'
import { expect, test } from '../../fixtures/auth.fixture'
import { mockAgentWorkDetail } from '../../fixtures/issue-detail-mock'

const json = (b: unknown) => ({ status: 200, contentType: 'application/json', body: JSON.stringify(b) })

test('마감일을 키보드로 고르거나 지워도 저장 뒤 포커스가 날짜 단추에 남는다', { tag: '@input' }, async ({ authenticatedPage: page }) => {
  let dueDate: string | null = null
  // 붙잡아 둔 저장 — 단추가 잠긴 것을 본 뒤에 푼다.
  let held: (() => void) | null = null
  const releaseSave = async () => {
    await expect.poll(() => held !== null).toBe(true)
    held?.()
    held = null
  }
  const summary = () => createIssue({ number: 12, dueDate })
  await mockAgentWorkDetail(page, undefined)
  await page.route((u) => u.pathname === '/api/v1/projects/WP/issues/12', async (r) => {
    if (r.request().method() === 'GET') return r.fulfill(json(createIssueDetail({ summary: summary() })))
    if (r.request().method() !== 'PATCH') return r.fallback()
    const body = r.request().postDataJSON() as { dueDate?: string; clearDueDate?: boolean }
    await new Promise<void>((resolve) => {
      held = resolve
    })
    dueDate = body.clearDueDate ? null : (body.dueDate ?? dueDate)
    return r.fulfill(json(summary()))
  })
  await page.goto('/projects/WP/issues/12')
  const trigger = page.getByTestId('due-date-trigger')

  await trigger.focus()
  await page.keyboard.press('Enter')
  await page.getByTestId('due-date-popover').getByRole('button', { name: /월 15일/ }).focus()
  await page.keyboard.press('Enter')
  await expect(page.getByTestId('due-date-popover')).toBeHidden()
  await expect(trigger).toBeDisabled()
  await releaseSave()
  await expect(trigger).toBeEnabled()
  await expect(trigger).not.toHaveText('없음')
  await expect(trigger).toBeFocused()

  await page.getByTestId('due-date-clear').focus()
  await page.keyboard.press('Enter')
  await expect(trigger).toBeDisabled()
  await releaseSave()
  await expect(trigger).toBeEnabled()
  await expect(trigger).toHaveText('없음')
  await expect(trigger).toBeFocused()
})
