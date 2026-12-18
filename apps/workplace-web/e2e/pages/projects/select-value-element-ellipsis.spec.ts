// 공용 Select 값 칸 말줄임 — 요소(아이콘·배지·inline-flex)가 든 값도 말줄임표로 잘린다(WP-2579).
// 무엇을: (1) 개인 작업 상세 「상태」 선택 상자(값 = 아이콘 + 이름)에 긴 이름, (2) 메일 → 이슈 대화상자 「담당」 선택 상자
//         (값 = 이름만 든 단독 inline-flex span — 에이전트 표시는 목록의 구역 머리가 맡아 값에는 아이콘이 없다, WP-2918)에 긴 이름을 두고, (1) 상태 값(.truncate 이름 span 이 직접 자식 → 값 칸 flex)은 이름 span 이 아이콘을 뺀 남은 폭에서 스스로 …로 잘리는지,
//         (2) 담당 값(단독 inline-flex → 값 칸 block)은 안쪽 이름 span 이 …로 잘리는지, 요소 사이 간격은 지켜지고 마지막 요소 뒤엔 여백이 없는지 잰다.
// 왜: 요소 자식이 든 값 칸을 늘 flex 로 두면 맨 글자 노드가 말줄임표로 잘리지 않아 긴 값이 …없이 잘렸다.
//     jsdom 은 폭·잘림을 못 재므로 브라우저 기하(@layout)로만 판정한다.
import type { Page } from '@playwright/test'

import type { ProjectStatus } from '../../../src/types/projectStatus'
import { createUser } from '../../factories/auth.factory'
import { createChatMessagePage, createChatThread } from '../../factories/chat.factory'
import { createIssue, createIssueDetail, createIssueSearchResponse } from '../../factories/issue.factory'
import { detail, mailAccount, summary } from '../../factories/mail.factory'
import { createMember, createProject } from '../../factories/project.factory'
import { withCustomStatuses } from '../../factories/projectStatus.factory'
import { mockApi } from '../../fixtures/api-mock'
import { expect, test } from '../../fixtures/auth.fixture'
import { measureBox } from '../../fixtures/wait'

test.use({ viewport: { width: 1440, height: 900 } })

const KEY = 'PME'
const LONG_NAME = '아주아주긴상태이름-' + '반복'.repeat(30)

/** 개인 작업 상세를 열고 상태 선택 상자를 돌려준다. statuses 에 11번(긴 이름)을 넣으면 값이 아이콘 + 이름, 빼면 응답 이름만 든 단독 래퍼다. */
async function openStatusSelect(page: Page, statuses: ProjectStatus[]) {
  const issue = createIssue({ projectKey: KEY, number: 1, title: '블로그 초안', status: 'IN_PROGRESS', statusId: 11, statusName: LONG_NAME })
  await mockApi(page, 'GET', `/api/v1/projects/${KEY}`, createProject({ id: 7, key: KEY, name: '개인 작업', type: 'PERSONAL', isDefault: true }))
  await mockApi(page, 'GET', `/api/v1/projects/${KEY}/statuses`, statuses)
  await mockApi(page, 'GET', `/api/v1/projects/${KEY}/issues`, createIssueSearchResponse([issue]))
  await mockApi(page, 'GET', `/api/v1/projects/${KEY}/labels`, [])
  await mockApi(page, 'GET', `/api/v1/projects/${KEY}/cycles`, [])
  await mockApi(page, 'GET', `/api/v1/projects/${KEY}/types`, [])
  await mockApi(page, 'GET', `/api/v1/projects/${KEY}/issues/1`, createIssueDetail({ summary: issue, body: '서론은 짧게' }))
  const thread = createChatThread()
  await mockApi(page, 'GET', `/api/v1/projects/${KEY}/issues/1/chat/thread`, thread)
  await mockApi(page, 'GET', `/api/v1/chat/threads/${thread.threadId}/messages`, createChatMessagePage([]))
  await page.goto(`/projects/${KEY}?task=1`)

  const trigger = page.getByTestId('personal-task-rail').getByTestId('issue-status-select')
  await expect(trigger).toBeVisible()
  return { trigger, value: trigger.locator('[data-slot=select-value]') }
}

/**
 * 메일 → 「이슈로 만들기」 대화상자의 담당 선택 상자를 열어 긴 이름의 에이전트를 고른 뒤 돌려준다.
 * 담당 값은 IssueDraftFields 가 그리는 단독 inline-flex span(이름만 — 에이전트 아이콘은 구역 머리로 대체돼 없다, WP-2918)이다.
 */
async function openAssigneeSelect(page: Page, assigneeName: string) {
  await mockApi(page, 'GET', '/api/v1/users/me', { ...createUser({ aiAvailable: true }), roles: [{ id: 2, name: 'USER', description: '일반 사용자', isSystem: true }] })
  await mockApi(page, 'GET', '/api/v1/mail/accounts', [mailAccount({ aiEnabled: true })])
  await page.route((u) => u.pathname === '/api/v1/mail/accounts/1/messages', (r) =>
    r.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify([summary({ id: 7, subject: '정산 자료 검토 요청' })]) }))
  await mockApi(page, 'GET', '/api/v1/mail/messages/7', detail({ id: 7, subject: '정산 자료 검토 요청', bodyText: '본문' }))
  await mockApi(page, 'GET', '/api/v1/mail/messages/7/summary', { summary: '요약' })
  await mockApi(page, 'GET', '/api/v1/mail/messages/7/linked-issue', { issueKey: null })
  await mockApi(page, 'POST', '/api/v1/mail/messages/7/issue-draft', {
    title: '정산 자료 검토', body: '- 5월 자료 확인', priority: 'HIGH', suggestedProjectKey: 'FIN',
    candidateProjects: [{ key: 'FIN', name: '재무' }],
  })
  await mockApi(page, 'GET', '/api/v1/projects/FIN/members', [createMember({ userId: 9, username: 'ai', name: assigneeName, kind: 'AGENT', role: 'MEMBER' })])

  await page.goto('/mail/1')
  await page.getByTestId('mail-row-7').click()
  // WP-2278 AI 이슈 생성은 ⋯ 더보기 메뉴 안에 있다.
  await page.getByTestId('mail-more').click()
  await page.getByTestId('mail-ai-issue').click()
  const trigger = page.getByTestId('issue-draft-assignee')
  await expect(trigger).toBeVisible()
  await trigger.click()
  await page.getByRole('option', { name: new RegExp(assigneeName.slice(0, 6)) }).click()
  return { trigger, value: trigger.locator('[data-slot=select-value]') }
}

test('아이콘 + 긴 이름 span 값은 이름 span 이 칸 안에서 자기 말줄임표로 잘린다', { tag: '@layout' }, async ({ authenticatedPage: page }) => {
  const { trigger, value } = await openStatusSelect(page, withCustomStatuses(LONG_NAME))
  await expect(value.locator('svg')).toBeVisible()
  // IssueStatusSelect 구조: svg 아이콘 + min-w-0 truncate 이름 span. 이름 span 이 남은 폭만 차지해야 칸 끝에서 통째로 숨겨지지 않는다.
  const name = value.locator(':scope > span.truncate')
  await expect(name).toBeVisible()

  await expect.poll(async () => value.evaluate((el) => getComputedStyle(el).textOverflow)).toBe('ellipsis')
  const m = await name.evaluate((el) => {
    const cell = el.parentElement!.getBoundingClientRect()
    const box = el.getBoundingClientRect()
    const cs = getComputedStyle(el)
    return { width: box.width, right: box.right, cellRight: cell.right, textOverflow: cs.textOverflow, scrollWidth: el.scrollWidth, clientWidth: el.clientWidth }
  })
  // 이름 span 이 보이고(폭 > 0) 칸 안에서 끝나며, 자기 글자가 실제로 …로 잘린다.
  expect(m.width).toBeGreaterThan(20)
  expect(m.right).toBeLessThanOrEqual(m.cellRight + 0.5)
  expect(m.textOverflow).toBe('ellipsis')
  expect(m.scrollWidth).toBeGreaterThan(m.clientWidth)
  // 값 칸이 오른쪽 화살표(svg) 앞에서 끝난다 — 트리거 오른쪽 끝과 비교하면 칸이 화살표를 덮어도 통과해 실패할 수 없다.
  const [v, arrow] = await Promise.all([measureBox(value), measureBox(trigger.locator(':scope > svg'))])
  expect(v.x + v.width).toBeLessThanOrEqual(arrow.x)
})

test('단독 inline-flex 값(이름만 든 래퍼)이 긴 이름이면 값 칸 안에서 말줄임표로 잘린다', { tag: '@layout' }, async ({ authenticatedPage: page }) => {
  const { trigger, value } = await openAssigneeSelect(page, '아주아주긴에이전트이름-' + '반복'.repeat(30))
  const holder = value.locator(':scope > span')
  await expect(holder).toBeVisible()

  await expect.poll(async () => value.evaluate((el) => getComputedStyle(el).display)).toBe('block')
  const [v, h, arrow] = await Promise.all([measureBox(value), measureBox(holder), measureBox(trigger.locator(':scope > svg').last())])
  // 요소가 값 칸을 넘지 않고, 값 칸은 오른쪽 화살표 앞에서 끝난다.
  expect(h.x + h.width).toBeLessThanOrEqual(v.x + v.width + 0.5)
  expect(v.x + v.width).toBeLessThanOrEqual(arrow.x)
  // 이름 글자가 실제로 …로 그려진다 — 홀더가 아니라 글자를 직접 가진 요소(안쪽 truncate span) 기준으로 잰다.
  const cut = await holder.evaluate((el) => {
    const target = Array.from(el.querySelectorAll('span')).find((e) => Array.from(e.childNodes).some((n) => n.nodeType === Node.TEXT_NODE && (n.textContent ?? '').includes('아주아주'))) ?? el
    const cs = getComputedStyle(target)
    const box = target.getBoundingClientRect()
    const cell = el.parentElement!.getBoundingClientRect()
    return { textOverflow: cs.textOverflow, overflow: cs.overflowX, scrollWidth: target.scrollWidth, clientWidth: target.clientWidth, right: box.right, cellRight: cell.right }
  })
  expect(cut.textOverflow).toBe('ellipsis')
  expect(cut.overflow).toBe('hidden')
  expect(cut.scrollWidth).toBeGreaterThan(cut.clientWidth)
  expect(cut.right).toBeLessThanOrEqual(cut.cellRight + 0.5)
})

test('요소 사이는 6px 이상 벌어지고 마지막 요소 뒤에는 여백이 없다', { tag: '@layout' }, async ({ authenticatedPage: page }) => {
  const { value } = await openStatusSelect(page, withCustomStatuses('짧은상태'))
  await expect(value.locator('svg')).toBeVisible()
  // 실제 값(svg + truncate span): svg 오른쪽 끝 ~ 글자 span 왼쪽 끝.
  const real = await value.evaluate((el) => {
    const svg = el.querySelector('svg')!.getBoundingClientRect()
    const text = el.querySelector('span')!.getBoundingClientRect()
    return text.left - svg.right
  })
  expect(real).toBeGreaterThanOrEqual(6)
  // 값 칸 DOM 을 바꿔 다른 모양을 만들어 잰다 — 배지 span + 배지 span(앞 요소만 간격), 마지막 요소 오른쪽 여백 0.
  const emulated = await value.evaluate((el) => {
    const mk = (t: string) => {
      const s = document.createElement('span')
      s.textContent = t
      return s
    }
    const a = mk('앞배지')
    const b = mk('뒤배지')
    el.replaceChildren(a, b)
    return {
      gap: b.getBoundingClientRect().left - a.getBoundingClientRect().right,
      firstMr: getComputedStyle(a).marginRight,
      lastMr: getComputedStyle(b).marginRight,
    }
  })
  expect(emulated.gap).toBeGreaterThanOrEqual(6)
  expect(parseFloat(emulated.firstMr)).toBeGreaterThanOrEqual(6)
  expect(emulated.lastMr).toBe('0px')
})
