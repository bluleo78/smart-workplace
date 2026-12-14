// 홈 알림 카드 행 의도 시점 미리 받기(WP-2816) — 행 링크에 손이 닿는 시점에 이슈 상세·워크플로우를 먼저 받는다.
import { fireEvent, screen, waitFor } from '@testing-library/react'
import { describe, expect, test } from 'vitest'

import { INTENT_PREFETCH_DELAY_MS } from '@/hooks/queries/useIssueIntentPrefetch'
import { groupNotifications } from '@/lib/notifGrouping'
import { countIssueRequests as countAllIssueRequests, NO_ISSUE_REQUESTS } from '@/test/msw/issueRequestCounter'
import { renderScreen } from '@/test/renderScreen'
import type { NotificationResponse } from '@/types/notification'

import { createIssue, createIssueDetail } from '../../../../../e2e/factories/issue.factory'
import { NotificationGroupRow } from './NotificationGroupRow'

// 호버 지연이 지나고도 한 틱 더 — 늦게 나가는 요청이 있었다면 잡히게 한다.
const PAST_DELAY_MS = INTENT_PREFETCH_DELAY_MS + 60

const detail = createIssueDetail({ summary: createIssue({ id: 7, projectKey: 'WP', number: 3 }) })

function notif(over: Partial<NotificationResponse> = {}): NotificationResponse {
  return {
    id: 1,
    type: 'COMMENTED',
    actorId: 9,
    actorName: '김개발',
    actorKind: 'HUMAN',
    issueId: 7,
    projectKey: 'WP',
    issueNumber: 3,
    issueTitle: '리팩터링',
    commentId: 55,
    eventId: null,
    eventTitle: null,
    eventStartsAt: null,
    read: false,
    createdAt: new Date().toISOString(),
    ...over,
  }
}

/** 실제 그룹핑 결과의 첫 그룹으로 행을 띄운다 — 그룹이 이슈 식별자를 어떻게 싣는지까지 함께 본다. */
function renderRow(n: NotificationResponse) {
  const g = groupNotifications([n])
  const group = [...g.mine, ...g.updates][0]
  return renderScreen(
    <ul>
      <NotificationGroupRow group={group} onAck={() => {}} />
    </ul>,
    { path: '/' },
  )
}

/** 이슈 상세·워크플로우 요청을 와일드카드로 센다 — 엉뚱한 주소(/projects/null/issues/null 등)로 나간 요청도 잡힌다. */
const countIssueRequests = () => countAllIssueRequests(detail)

describe('홈 알림 행 의도 시점 미리 받기 (WP-2816)', () => {
  test('링크에 포인터를 올리면 이슈 상세와 워크플로우를 받는다', async () => {
    const counts = countIssueRequests()
    const { user } = renderRow(notif())
    await user.hover(screen.getByRole('link'))
    await waitFor(() => expect(counts).toMatchObject({ detail: 1, workflow: 1, paths: expect.arrayContaining(['/api/v1/projects/WP/issues/3', '/api/v1/issues/7/workflow']) }))
  })

  test('포인터를 올렸다가 지연 안에 벗어나면 요청하지 않는다(스치기만 한 행)', async () => {
    const counts = countIssueRequests()
    const { user } = renderRow(notif())
    await user.hover(screen.getByRole('link'))
    await user.unhover(screen.getByRole('link'))
    await new Promise((r) => setTimeout(r, PAST_DELAY_MS))
    expect(counts).toEqual(NO_ISSUE_REQUESTS)
  })

  test('링크에 키보드 포커스가 가도 받는다', async () => {
    const counts = countIssueRequests()
    const { user } = renderRow(notif())
    await user.tab()
    await waitFor(() => expect(counts).toMatchObject({ detail: 1, workflow: 1 }))
  })

  test('이슈 식별자가 없는 알림은 요청을 보내지 않는다', async () => {
    const counts = countIssueRequests()
    const { user } = renderRow(
      notif({ type: 'PERSONAL_ASSISTANT_REVOKED', issueId: null as unknown as number, projectKey: null as unknown as string, issueNumber: null as unknown as number }),
    )
    await user.hover(screen.getByRole('link'))
    await new Promise((r) => setTimeout(r, PAST_DELAY_MS))
    expect(counts).toEqual(NO_ISSUE_REQUESTS)
  })

  test('일정 알림은 이슈 요청을 보내지 않는다(이슈 식별자가 남아 있어도 이동 대상이 이슈가 아니다)', async () => {
    const counts = countIssueRequests()
    const { user } = renderRow(notif({ type: 'REMINDER', eventId: 6, eventTitle: '회의', eventStartsAt: new Date().toISOString() }))
    await user.hover(screen.getByRole('link'))
    await new Promise((r) => setTimeout(r, PAST_DELAY_MS))
    expect(counts).toEqual(NO_ISSUE_REQUESTS)
  })

  test('hover 없이 pointerdown 만으로도 상세와 워크플로우를 한 번씩 받는다(터치 시작)', async () => {
    const counts = countIssueRequests()
    renderRow(notif())
    fireEvent.pointerDown(screen.getByRole('link'))
    await waitFor(() => expect(counts).toMatchObject({ detail: 1, workflow: 1 }))
    await new Promise((r) => setTimeout(r, 50))
    expect(counts).toMatchObject({ detail: 1, workflow: 1 })
  })

  test('미리 받아도 클릭은 그대로 이슈 상세로 이동한다', async () => {
    countIssueRequests()
    const { user, location } = renderRow(notif())
    await user.hover(screen.getByRole('link'))
    await user.click(screen.getByRole('link'))
    await waitFor(() => expect(location()).toBe('/projects/WP/issues/3'))
  })
})
