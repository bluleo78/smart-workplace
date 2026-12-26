// 휴대폰 폭 채널 화면 — 스레드를 연 채 내보내졌을 때(WP-3635). 데스크톱 판정은 channelPage.test.tsx.
// matchMedia 결과가 파일 안에서 캐시되므로 휴대폰 뷰포트는 이 파일에서만 쓴다.
import { act, screen } from '@testing-library/react'
import { http, HttpResponse } from 'msw'
import { expect, test } from 'vitest'

import { API, chatEvents, renderChat } from '@/test/kits/chat/testkit-b5'
import { mockViewport } from '@/test/viewport'

import { createChannel, createMessage } from '../../../e2e/factories/messaging.factory'

mockViewport()

// 스레드 인박스에서 들어오면 루트가 navigate state 로 온다 — 메시지 캐시를 비워도 남아, 채널 컬럼이 숨은 채 빈 화면이 될 수 있다.
test('스레드 인박스로 연 스레드를 보던 중 내보내지면 스레드 칸 대신 참여 안내가 보인다', async () => {
  const id = 830
  const root = createMessage({ id: 5, channelId: id, authorId: 2, body: '오래된 루트' })
  const events = chatEvents()
  let member = true
  const channel = () => createChannel({ id, name: '공개방', member, role: member ? 'MEMBER' : null })
  renderChat(`/chat/channels/${id}`, {
    channels: [channel()],
    events: events.handler,
    handlers: [
      http.get(`${API}/notifications/unread-count`, () => HttpResponse.json({ count: 0 })),
      http.get(`${API}/messaging/channels/${id}`, () => HttpResponse.json(channel())),
      http.get(`${API}/messaging/messages/${root.id}/replies`, () =>
        HttpResponse.json({ items: [], nextCursor: null, hasMore: false }),
      ),
    ],
  })
  const column = await screen.findByTestId('channel-column')
  act(() => {
    window.history.pushState({ usr: { threadParent: root }, key: 'thread', idx: 1 }, '', `/chat/channels/${id}?thread=${root.id}`)
    window.dispatchEvent(new PopStateEvent('popstate', { state: window.history.state }))
  })
  expect(await screen.findByTestId('thread-panel')).toBeInTheDocument()
  expect(column).toHaveClass('hidden')

  member = false
  await events.push('resource.changed', { resource: 'channel', op: 'updated', scopeType: 'CHANNEL', scopeId: id, channelId: id, actorId: 99 })
  expect(await screen.findByTestId('channel-join-notice')).toBeInTheDocument()
  expect(screen.queryByTestId('thread-panel')).not.toBeInTheDocument()
  expect(column).not.toHaveClass('hidden')
})
