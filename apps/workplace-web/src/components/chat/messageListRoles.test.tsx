// WP-3164 — 채널·DM·스레드 메시지 목록이 화면 읽기에 이름 있는 목록과 항목으로 읽히는지 확인한다.
// 브라우저 없이 DOM 역할로 판정되므로 vitest 다.
import { screen, within } from '@testing-library/react'
import { http, HttpResponse } from 'msw'
import { describe, expect, test } from 'vitest'

import { server } from '@/test/msw/server'
import { renderScreen } from '@/test/renderScreen'
import type { MessageResponse } from '@/types/messaging'

import { createMessage } from '../../../e2e/factories/messaging.factory'
import { MessageList } from './MessageList'

const CHANNEL_ID = 5
const members = [{ userId: 1, username: '나', name: '나', kind: 'HUMAN' as const }]

/** 서버처럼 최신이 앞(DESC) — 1일 2건(id 1·2), 2일 1건(id 3). */
function threeMessagesOverTwoDays(): MessageResponse[] {
  return [
    createMessage({ id: 3, channelId: CHANNEL_ID, authorId: 2, authorName: '동료', body: '본문3', createdAt: '2026-06-02T03:00:00' }),
    createMessage({ id: 2, channelId: CHANNEL_ID, authorId: 2, authorName: '동료', body: '본문2', createdAt: '2026-06-01T03:05:00' }),
    createMessage({ id: 1, channelId: CHANNEL_ID, authorId: 2, authorName: '동료', body: '본문1', createdAt: '2026-06-01T03:00:00' }),
  ]
}

function mount(props: Partial<React.ComponentProps<typeof MessageList>> & { messages: MessageResponse[] }) {
  server.use(http.get('/api/v1/app-links/hosts', () => HttpResponse.json([])), http.get('/api/v1/app-links', () => HttpResponse.json([])))
  renderScreen(<MessageList channelId={CHANNEL_ID} currentUserId={1} members={members} {...props} />)
}

/** 목록의 직계 자식이 하나 이상이고 모두 listitem 인지 — 목록 안에 항목이 아닌 자식이 끼면 화면 읽기 구조가 깨진다. */
function expectOnlyListItemChildren(list: HTMLElement) {
  expect(list.children.length).toBeGreaterThan(0)
  for (const child of Array.from(list.children)) expect(child.getAttribute('role')).toBe('listitem')
}

describe('MessageList 목록·항목 역할 (WP-3164)', () => {
  test('직계 자식이 모두 listitem 이고 행·날짜선·미읽음선이 항목으로 읽힌다', () => {
    mount({ messages: threeMessagesOverTwoDays(), unreadDividerBeforeId: 3, renderCatchup: () => <div>캐치업</div> })
    const list = screen.getByRole('list', { name: '메시지 목록' })
    expectOnlyListItemChildren(list)

    const items = within(list).getAllByRole('listitem')
    expect(items.filter((el) => el.hasAttribute('data-message-id'))).toHaveLength(3)
    expect(items.filter((el) => el.getAttribute('data-testid') === 'date-divider')).toHaveLength(2)
    expect(items.some((el) => el.textContent === '여기까지 읽음')).toBe(true)
    expect(items.some((el) => el.textContent === '캐치업')).toBe(true)
  })

  test('상단 캐치업 카드(구분선 없음)도 항목이다', () => {
    mount({ messages: threeMessagesOverTwoDays(), renderCatchup: () => <div>캐치업</div> })
    const list = screen.getByRole('list', { name: '메시지 목록' })
    expectOnlyListItemChildren(list)
    expect(within(list).getByText('캐치업').closest('[role="listitem"]')).not.toBeNull()
  })

  test('메시지 0건이면 목록 역할이 없고 빈 안내는 보인다', () => {
    mount({ messages: [], emptyState: <p>아직 메시지가 없습니다</p> })
    expect(screen.queryByRole('list')).toBeNull()
    expect(screen.getByText('아직 메시지가 없습니다')).toBeInTheDocument()
  })

  // WP-3164 리뷰: 메시지가 아직 없는데 캐치업 카드만 있으면 부모 목록 없는 listitem 이 생기면 안 된다.
  test('메시지 0건에 상단 캐치업 카드만 있으면 항목 역할도 없다', () => {
    mount({ messages: [], renderCatchup: () => <div>캐치업</div> })
    expect(screen.getByText('캐치업')).toBeInTheDocument()
    expect(screen.queryByRole('list')).toBeNull()
    expect(screen.queryByRole('listitem')).toBeNull()
  })

  test('listLabel 이 목록 이름이 된다', () => {
    mount({ messages: threeMessagesOverTwoDays(), listLabel: '답글 목록' })
    expect(screen.getByRole('list', { name: '답글 목록' })).toBeInTheDocument()
    expect(screen.queryByRole('list', { name: '메시지 목록' })).toBeNull()
  })
})
