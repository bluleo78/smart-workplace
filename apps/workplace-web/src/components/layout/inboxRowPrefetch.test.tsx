// 알림 행 의도 시점 미리 받기(WP-2816) — 행에 손이 닿는 시점(호버·포커스·누름)에 이슈 상세·워크플로우를 먼저 받는다.
// 요청 수는 MSW 핸들러 카운터로 센다(훅·api 를 목으로 끊지 않는다).
import { act, fireEvent, screen, waitFor } from '@testing-library/react'
import { describe, expect, test } from 'vitest'

import { INTENT_PREFETCH_DELAY_MS } from '@/hooks/queries/useIssueIntentPrefetch'
import { notif, renderInbox } from '@/test/kits/notifications/inboxTestKit'
import { countIssueRequests as countAllIssueRequests, NO_ISSUE_REQUESTS } from '@/test/msw/issueRequestCounter'

import { createIssue, createIssueDetail } from '../../../e2e/factories/issue.factory'

// 호버 지연이 지나고도 한 틱 더 — 늦게 나가는 요청이 있었다면 잡히게 한다.
const PAST_DELAY_MS = INTENT_PREFETCH_DELAY_MS + 60

const detail = createIssueDetail({ summary: createIssue({ id: 7, projectKey: 'WP', number: 3 }) })

/** 이슈 상세·워크플로우 요청을 와일드카드로 센다 — 엉뚱한 주소(/projects/null/issues/null 등)로 나간 요청도 잡힌다. */
const countIssueRequests = () => countAllIssueRequests(detail)

describe('알림 행 의도 시점 미리 받기 (WP-2816)', () => {
  test('행에 포인터를 올리면 이슈 상세와 워크플로우를 받는다', async () => {
    const counts = countIssueRequests()
    const { user } = renderInbox({ inbox: [notif({ id: 1, read: true })] })
    const row = await screen.findByTestId('inbox-item')
    await user.hover(row)
    await waitFor(() => expect(counts).toMatchObject({ detail: 1, workflow: 1, paths: expect.arrayContaining(['/api/v1/projects/WP/issues/3', '/api/v1/issues/7/workflow']) }))
  })

  test('포인터를 올렸다가 지연 안에 벗어나면 요청하지 않는다(스치기만 한 행)', async () => {
    const counts = countIssueRequests()
    const { user } = renderInbox({ inbox: [notif({ id: 1, read: true })] })
    const row = await screen.findByTestId('inbox-item')
    await user.hover(row)
    await user.unhover(row)
    await new Promise((r) => setTimeout(r, PAST_DELAY_MS))
    expect(counts).toEqual(NO_ISSUE_REQUESTS)
  })

  test('행에 키보드 포커스가 가도 받는다', async () => {
    const counts = countIssueRequests()
    renderInbox({ inbox: [notif({ id: 1, read: true })] })
    const row = await screen.findByTestId('inbox-item')
    act(() => row.focus())
    await waitFor(() => expect(counts).toMatchObject({ detail: 1, workflow: 1 }))
  })

  test('이슈 식별자가 없는 알림은 요청을 보내지 않는다', async () => {
    const counts = countIssueRequests()
    const { user } = renderInbox({
      inbox: [notif({ id: 2, type: 'PERSONAL_ASSISTANT_REVOKED', issueId: null as unknown as number, projectKey: null as unknown as string, issueNumber: null as unknown as number, read: true })],
    })
    const row = await screen.findByTestId('inbox-item')
    await user.hover(row)
    await user.click(row)
    await new Promise((r) => setTimeout(r, PAST_DELAY_MS))
    expect(counts).toEqual(NO_ISSUE_REQUESTS)
  })

  test('일정 알림은 이슈 요청을 보내지 않는다(이슈 식별자가 남아 있어도 이동 대상이 이슈가 아니다)', async () => {
    const counts = countIssueRequests()
    const { user } = renderInbox({ inbox: [notif({ id: 3, type: 'REMINDER', eventId: 6, eventTitle: '회의', eventStartsAt: new Date().toISOString(), read: true })] })
    const row = await screen.findByTestId('inbox-item')
    await user.hover(row)
    await new Promise((r) => setTimeout(r, PAST_DELAY_MS))
    expect(counts).toEqual(NO_ISSUE_REQUESTS)
  })

  test('hover 없이 pointerdown 만으로도 상세와 워크플로우를 한 번씩 받는다(터치 시작)', async () => {
    const counts = countIssueRequests()
    renderInbox({ inbox: [notif({ id: 1, read: true })] })
    const row = await screen.findByTestId('inbox-item')
    fireEvent.pointerDown(row)
    await waitFor(() => expect(counts).toMatchObject({ detail: 1, workflow: 1 }))
    await new Promise((r) => setTimeout(r, 50))
    expect(counts).toMatchObject({ detail: 1, workflow: 1 })
  })

  test('미리 받아도 클릭은 그대로 이슈 상세로 이동한다', async () => {
    const { user, location } = renderInbox({ inbox: [notif({ id: 1, read: true })] })
    const row = await screen.findByTestId('inbox-item')
    await user.hover(row)
    await user.click(row)
    await waitFor(() => expect(location()).toBe('/projects/WP/issues/3'))
  })
})
