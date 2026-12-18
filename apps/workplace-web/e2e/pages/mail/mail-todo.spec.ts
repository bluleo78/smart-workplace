// 메일 할 일 제안(WP-2392) E2E — 사이드바 「할 일 제안」 → 목록 화면이 실제로 이어지는 @wiring 1건과,
// 모바일(390px)에서 긴 제목·근거 카드의 세 버튼이 한 줄·카드 안에 놓이는지(@layout)만 남긴다.
// 탭·그룹·담기/할 일 아님 동작·오류 상태는 src/pages/mail/mailTodo.test.tsx(화면 테스트)가 지킨다.
import type { Page } from '@playwright/test'

import { createProject } from '../../factories/project.factory'
import { mailAccount, summary } from '../../factories/mail.factory'
import { mockApi } from '../../fixtures/api-mock'
import { expect, test } from '../../fixtures/auth.fixture'
import type { MailTodoSuggestion } from '../../../src/types/mailTodo'

/** 제안 한 건 — 필요한 값만 덮어쓴다. */
function todo(overrides: Partial<MailTodoSuggestion> = {}): MailTodoSuggestion {
  return {
    id: 1,
    kind: 'MY_TASK',
    status: 'SUGGESTED',
    title: '견적서 검토',
    dueDate: null,
    evidence: '금요일까지 견적서 확인 부탁드립니다',
    messageId: 5,
    accountId: 1,
    subject: '견적서 요청',
    fromName: '앨리스',
    fromAddress: 'alice@example.com',
    receivedAt: '2026-12-01T01:00:00Z',
    mailUrl: '/mail/1?messageId=5',
    issueKey: null,
    createdAt: '2026-12-01T01:00:00Z',
    delayed: false,
    autoCompletedAt: null,
    replyExcerpt: null,
    replyMailUrl: null,
    undoable: false,
    likelyDoneKind: null,
    likelyDoneAt: null,
    likelyDoneExcerpt: null,
    likelyDoneMailUrl: null,
    decidedAt: null,
    ...overrides,
  }
}

/** 계정 1건 + 받은편지함 1건 + 프로젝트 1건 + 대기 제안 목록(ACCEPTED 조회는 빈 목록, 그 밖은 items) 모킹. */
async function mockMailTodos(page: Page, items: MailTodoSuggestion[]) {
  await mockApi(page, 'GET', '/api/v1/mail/accounts', [mailAccount()])
  await page.route(
    (u) => u.pathname === '/api/v1/mail/accounts/1/messages',
    (route) => route.fulfill({ json: [summary({ id: 5, subject: '견적서 요청' })] }),
  )
  await mockApi(page, 'GET', '/api/v1/projects', {
    content: [createProject()],
    page: 0,
    size: 100,
    totalElements: 1,
    totalPages: 1,
  })
  await page.route(
    (u) => u.pathname === '/api/v1/mail/todo-suggestions',
    (route) => {
      const status = new URL(route.request().url()).searchParams.get('status')
      const list = status === 'ACCEPTED' ? [] : items
      return route.fulfill({ json: { items: list, suggestedCount: items.length, acceptedCount: 0, doneCount: 0, defaultProjectKey: 'WP' } })
    },
  )
}

test.describe('메일 할 일 제안', () => {
  test('사이드바 「할 일 제안」을 누르면 folder=todos 로 가고 제안 카드가 보인다', { tag: ['@wiring', '@smoke'] }, async ({ authenticatedPage: page }) => {
    await mockMailTodos(page, [todo({ id: 1 }), todo({ id: 2, title: '회의록 정리', messageId: 6 })])
    await page.goto('/mail/1')
    await expect(page.getByTestId('mail-count-todos')).toHaveText('2')

    await page.getByTestId('mail-folder-todos').click()

    await expect(page).toHaveURL(/folder=todos/)
    await expect(page.getByTestId('mail-todo-card-1')).toBeVisible()
    await expect(page.getByTestId('mail-todo-card-2')).toBeVisible()
  })

  test('모바일에서 긴 제목·근거 카드의 세 버튼이 한 줄·카드 안에 있고 「담기」로 대화상자가 열린다', { tag: ['@layout'] }, async ({ authenticatedPage: page }) => {
    await page.setViewportSize({ width: 390, height: 844 })
    const longTitle = '아주 긴 제목의 할 일 제안입니다 '.repeat(6).trim()
    const longEvidence = '근거 문장이 매우 길게 이어지는 경우에도 카드 밖으로 넘치지 않아야 합니다 '.repeat(5).trim()
    await mockMailTodos(page, [todo({ id: 1, title: longTitle, evidence: longEvidence })])
    await page.goto('/mail/1?folder=todos')

    const card = page.getByTestId('mail-todo-card-1')
    await expect(card).toBeVisible()
    const cardBox = (await card.boundingBox())!
    const dismissBox = (await page.getByTestId('mail-todo-dismiss-1').boundingBox())!
    const completeBox = (await page.getByTestId('mail-todo-complete-1').boundingBox())!
    const acceptBox = (await page.getByTestId('mail-todo-accept-1').boundingBox())!

    // 세 단추(할 일 아님·이미 완료·담기)가 한 줄 — WP-2973
    expect(Math.abs(dismissBox.y - completeBox.y)).toBeLessThanOrEqual(2)
    expect(Math.abs(completeBox.y - acceptBox.y)).toBeLessThanOrEqual(2)
    expect(dismissBox.x + dismissBox.width).toBeLessThanOrEqual(completeBox.x + 1)
    expect(completeBox.x + completeBox.width).toBeLessThanOrEqual(acceptBox.x + 1)
    expect(acceptBox.x + acceptBox.width).toBeLessThanOrEqual(cardBox.x + cardBox.width)
    expect(dismissBox.x).toBeGreaterThanOrEqual(cardBox.x)

    await page.getByTestId('mail-todo-accept-1').click()
    await expect(page.getByTestId('mail-todo-accept-dialog')).toBeVisible()
  })
})
