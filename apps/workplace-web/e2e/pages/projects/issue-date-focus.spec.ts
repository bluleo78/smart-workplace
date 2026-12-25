// 이슈 상세 날짜·마일스톤 칸의 포커스 유지(WP-3551) — 실제 브라우저 포커스(@input). 저장 중 단추가 잠기면 브라우저는 포커스를 <body> 로 빼지만
// vitest 의 DOM 은 그대로 둔다. 칸별(시작일)·저장 실패·옮긴 포커스는 issueDueDatePicker.test, 마일스톤 「없음」은 issueDetailFields.test 가 지킨다.
import type { Page } from '@playwright/test'

import type { MilestoneResponse } from '../../../src/types/milestone'
import { createIssue, createIssueDetail } from '../../factories/issue.factory'
import { expect, test } from '../../fixtures/auth.fixture'
import { mockAgentWorkDetail } from '../../fixtures/issue-detail-mock'

const json = (b: unknown) => ({ status: 200, contentType: 'application/json', body: JSON.stringify(b) })

/** 마감일·마일스톤을 서버 상태로 들고 PATCH 를 붙잡아 두는 이슈 상세를 연다 — releaseSave() 가 저장을 하나 푼다. */
async function openIssue(page: Page) {
  let dueDate: string | null = null
  let milestoneId: number | null = null
  // 붙잡아 둔 저장 — 단추가 잠긴 것을 본 뒤에 푼다.
  let held: (() => void) | null = null
  const releaseSave = async () => {
    await expect.poll(() => held !== null).toBe(true)
    held?.()
    held = null
  }
  const summary = () => createIssue({ number: 12, dueDate, milestoneId })
  await mockAgentWorkDetail(page, undefined)
  const milestone: MilestoneResponse = {
    id: 2,
    projectId: 1,
    name: '2차 출시',
    dueDate: '2026-08-01',
    description: null,
    createdAt: '2026-01-01T00:00:00Z',
    updatedAt: '2026-01-01T00:00:00Z',
  }
  await page.route((u) => u.pathname === '/api/v1/projects/WP/milestones', (r) => r.fulfill(json([milestone])))
  await page.route((u) => u.pathname === '/api/v1/projects/WP/issues/12', async (r) => {
    if (r.request().method() === 'GET') return r.fulfill(json(createIssueDetail({ summary: summary() })))
    if (r.request().method() !== 'PATCH') return r.fallback()
    const body = r.request().postDataJSON() as { dueDate?: string; clearDueDate?: boolean; milestoneId?: number }
    await new Promise<void>((resolve) => {
      held = resolve
    })
    dueDate = body.clearDueDate ? null : (body.dueDate ?? dueDate)
    milestoneId = body.milestoneId ?? milestoneId
    return r.fulfill(json(summary()))
  })
  await page.goto('/projects/WP/issues/12')
  return { releaseSave }
}

test('마감일을 키보드로 고르거나 지워도 저장 뒤 포커스가 날짜 단추에 남는다', { tag: '@input' }, async ({ authenticatedPage: page }) => {
  const { releaseSave } = await openIssue(page)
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

test('마일스톤을 키보드로 골라도 저장 뒤 포커스가 마일스톤 단추에 남는다', { tag: '@input' }, async ({ authenticatedPage: page }) => {
  const { releaseSave } = await openIssue(page)
  const trigger = page.getByTestId('milestone-picker-trigger')

  await trigger.focus()
  await page.keyboard.press('Enter')
  await page.getByTestId('milestone-option-2').focus()
  await page.keyboard.press('Enter')
  await expect(page.getByTestId('milestone-picker-popover')).toBeHidden()
  await expect(trigger).toBeDisabled()
  await releaseSave()
  await expect(trigger).toBeEnabled()
  await expect(trigger).toHaveText('2차 출시')
  await expect(trigger).toBeFocused()
})
