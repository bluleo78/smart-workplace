import { QueryClient, QueryObserver } from '@tanstack/react-query'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import type { MessageResponse } from '../types/messaging'
import { messagingKeys } from './queries/messagingKeys'
import { handleMessagingEvent, SUMMARY_REFRESH_INTERVAL_MS, SUMMARY_REFRESH_MAX_WAIT_MS } from './useMessageStream'

// WP-135: 목록 행이 마지막 메시지 미리보기를 보여 주므로, 수정·삭제도 목록을 다시 불러와야 한다.
// 여기서는 받아 둔 목록이 없어 어느 대화인지 모르는 경우 — 두 목록을 모두 다시 받는다(종류별로 고르는 것은 WP-1663 묶음).
describe('handleMessagingEvent — 목록 미리보기 갱신', () => {
  for (const ev of ['messaging.message.updated', 'messaging.message.deleted']) {
    it(`${ev} 는 받아 둔 목록이 없으면 채널·DM 목록을 모두 invalidate 한다`, () => {
      const qc = new QueryClient()
      const spy = vi.spyOn(qc, 'invalidateQueries')
      handleMessagingEvent(qc, ev, { channelId: 1, id: 5, body: 'x', mentions: [], editedAt: null }, 1)
      const keys = spy.mock.calls.map((c) => JSON.stringify(c[0]?.queryKey))
      expect(keys).toContain(JSON.stringify(messagingKeys.channels()))
      expect(keys).toContain(JSON.stringify(messagingKeys.dms()))
    })
  }
})

// WP-874: 서버가 비동기로 가져온(또는 작성자가 지운) 링크 미리보기를 채널·스레드 캐시의 그 메시지에 바꿔 넣는다.
describe('handleMessagingEvent — messaging.message.link-previews', () => {
  const page = (items: MessageResponse[]) => ({ pages: [{ items, nextCursor: null, hasMore: false }], pageParams: [null] })
  const msg = (id: number) => ({ id, channelId: 1, linkPreviews: [] }) as unknown as MessageResponse
  const preview = { position: 0, url: 'https://a.com', title: 'A', description: null, siteName: null, hasImage: false }

  it('채널 캐시와 스레드 캐시의 같은 id 메시지만 교체한다', () => {
    const qc = new QueryClient()
    qc.setQueryData(messagingKeys.messages(1), page([msg(5), msg(6)]))
    qc.setQueryData(messagingKeys.thread(9), page([msg(5)]))
    handleMessagingEvent(qc, 'messaging.message.link-previews', { channelId: 1, id: 5, linkPreviews: [preview] }, 1)
    const ch = qc.getQueryData<{ pages: { items: MessageResponse[] }[] }>(messagingKeys.messages(1))!
    expect(ch.pages[0].items[0].linkPreviews).toEqual([preview])
    expect(ch.pages[0].items[1].linkPreviews).toEqual([])
    const th = qc.getQueryData<{ pages: { items: MessageResponse[] }[] }>(messagingKeys.thread(9))!
    expect(th.pages[0].items[0].linkPreviews).toEqual([preview])
  })

  it('빈 배열(지우기)도 그대로 반영한다', () => {
    const qc = new QueryClient()
    qc.setQueryData(messagingKeys.messages(1), page([{ ...msg(5), linkPreviews: [preview] }]))
    handleMessagingEvent(qc, 'messaging.message.link-previews', { channelId: 1, id: 5, linkPreviews: [] }, 1)
    const ch = qc.getQueryData<{ pages: { items: MessageResponse[] }[] }>(messagingKeys.messages(1))!
    expect(ch.pages[0].items[0].linkPreviews).toEqual([])
  })
})

// WP-1679: 수정 이벤트는 수정 뒤 첨부 전체 목록을 싣는다 — 키가 있으면 통째로 바꾸고, 없으면(옛 서버 payload) 첨부를 건드리지 않는다.
// 링크 미리보기는 link-previews 이벤트가 진실원이라(WP-874) 수정 이벤트로 바뀌지 않는다.
describe('handleMessagingEvent — messaging.message.updated 의 attachments (WP-1679)', () => {
  const page = (items: MessageResponse[]) => ({ pages: [{ items, nextCursor: null, hasMore: false }], pageParams: [null] })
  const att = (fileId: number) => ({
    fileId, messageId: 5, originalName: `f${fileId}.pdf`, mimeType: 'application/pdf', sizeBytes: 1,
    attachedById: 1, attachedByName: 'me', attachedAt: '2026-11-17T00:00:00Z',
  })
  const preview = { position: 0, url: 'https://a.com', title: 'A', description: null, siteName: null, hasImage: false }
  const cached = () => ({ id: 5, channelId: 1, body: '옛', attachments: [att(1), att(2)], linkPreviews: [preview] }) as unknown as MessageResponse
  const itemOf = (qc: QueryClient, key: readonly unknown[]) =>
    qc.getQueryData<{ pages: { items: MessageResponse[] }[] }>(key)!.pages[0].items[0]

  it('messaging.message.updated 에 attachments 키가 있으면 첨부를 통째로 바꾼다(빈 배열 포함)', () => {
    const qc = new QueryClient()
    qc.setQueryData(messagingKeys.messages(1), page([cached()]))
    qc.setQueryData(messagingKeys.thread(9), page([cached()]))
    handleMessagingEvent(qc, 'messaging.message.updated', { channelId: 1, id: 5, body: '새', mentions: [], editedAt: 'x', attachments: [att(1)] }, 1)
    expect(itemOf(qc, messagingKeys.messages(1)).attachments.map((a) => a.fileId)).toEqual([1])
    expect(itemOf(qc, messagingKeys.thread(9)).attachments.map((a) => a.fileId)).toEqual([1])
    handleMessagingEvent(qc, 'messaging.message.updated', { channelId: 1, id: 5, body: '새', mentions: [], editedAt: 'x', attachments: [] }, 1)
    expect(itemOf(qc, messagingKeys.messages(1)).attachments).toEqual([])
    expect(itemOf(qc, messagingKeys.messages(1)).linkPreviews).toEqual([preview])
  })

  it('attachments 키가 없으면 첨부·linkPreviews 를 건드리지 않는다(옛 서버 payload)', () => {
    const qc = new QueryClient()
    qc.setQueryData(messagingKeys.messages(1), page([cached()]))
    handleMessagingEvent(qc, 'messaging.message.updated', { channelId: 1, id: 5, body: '새', mentions: [], editedAt: 'x' }, 1)
    const item = itemOf(qc, messagingKeys.messages(1))
    expect(item.body).toBe('새')
    expect(item.attachments.map((a) => a.fileId)).toEqual([1, 2])
    expect(item.linkPreviews).toEqual([preview])
  })
})

// WP-1176: 다른 사람의 읽음 이벤트는 받아 둔 DM 읽음 목록을 고치고, 본인 읽음은 배지(목록)만 다시 계산한다.
describe('handleMessagingEvent — messaging.message.read (DM 읽음 표시)', () => {
  const states = [{ userId: 2, name: '밥', lastReadMessageId: 10, readAt: null }]

  it('다른 사람의 읽음은 그 대화의 읽음 목록 위치·시각을 고친다', () => {
    const qc = new QueryClient()
    qc.setQueryData(messagingKeys.readStates(7), states)
    handleMessagingEvent(
      qc,
      'messaging.message.read',
      { channelId: 7, userId: 2, lastReadMessageId: 15, readAt: '2026-10-29T03:40:00Z' },
      1,
    )
    expect(qc.getQueryData(messagingKeys.readStates(7))).toEqual([
      { userId: 2, name: '밥', lastReadMessageId: 15, readAt: '2026-10-29T03:40:00Z' },
    ])
  })

  it('목록에 없던 사람이면 목록을 다시 받고, 받아 둔 목록이 없으면 건드리지 않는다', () => {
    const qc = new QueryClient()
    qc.setQueryData(messagingKeys.readStates(7), states)
    const spy = vi.spyOn(qc, 'invalidateQueries')
    handleMessagingEvent(qc, 'messaging.message.read', { channelId: 7, userId: 3, lastReadMessageId: 15 }, 1)
    expect(spy).toHaveBeenCalledWith({ queryKey: messagingKeys.readStates(7), exact: true })
    spy.mockClear()
    handleMessagingEvent(qc, 'messaging.message.read', { channelId: 8, userId: 3, lastReadMessageId: 15 }, 1)
    expect(spy).not.toHaveBeenCalled()
    expect(qc.getQueryData(messagingKeys.readStates(8))).toBeUndefined()
  })

  it('DM 의 AI 참여자 읽음은 목록에 없어도 다시 받지 않는다(서버가 AI 를 빼므로 늘 없다)', () => {
    const qc = new QueryClient()
    qc.setQueryData(messagingKeys.readStates(7), states)
    qc.setQueryData(messagingKeys.dms(), [
      { id: 7, participants: [{ userId: 1, name: '나', kind: 'HUMAN' }, { userId: 2, name: '밥', kind: 'HUMAN' }, { userId: 50, name: 'AI', kind: 'AGENT' }] },
    ])
    const spy = vi.spyOn(qc, 'invalidateQueries')
    handleMessagingEvent(qc, 'messaging.message.read', { channelId: 7, userId: 50, lastReadMessageId: 15 }, 1)
    expect(spy).not.toHaveBeenCalled()
  })

  it('본인 읽음은 읽음 목록을 건드리지 않고 채널·DM 목록만 다시 받는다', () => {
    const qc = new QueryClient()
    qc.setQueryData(messagingKeys.readStates(7), states)
    const spy = vi.spyOn(qc, 'invalidateQueries')
    handleMessagingEvent(qc, 'messaging.message.read', { channelId: 7, userId: 1, lastReadMessageId: 15 }, 1)
    expect(qc.getQueryData(messagingKeys.readStates(7))).toBe(states)
    const keys = spy.mock.calls.map((c) => JSON.stringify(c[0]?.queryKey))
    expect(keys).toContain(JSON.stringify(messagingKeys.dms()))
  })
})

/** 채널 3·DM 9 가 든 목록을 받아 둔 캐시와, 무효화 호출을 보는 spy — 아래 두 묶음이 함께 쓴다. */
const setup = () => {
  const qc = new QueryClient()
  qc.setQueryData(messagingKeys.channels(), [{ id: 3, kind: 'CHANNEL', name: 'general' }])
  qc.setQueryData(messagingKeys.dms(), [{ id: 9, participants: [], lastMessageAt: null, unreadCount: 0 }])
  const spy = vi.spyOn(qc, 'invalidateQueries')
  const invalidated = () => spy.mock.calls.map((c) => JSON.stringify(c[0]?.queryKey))
  return { qc, spy, invalidated }
}
const created = (channelId: number, parentMessageId: number | null = null) =>
  ({ id: 100, channelId, parentMessageId, authorId: 2, body: 'hi' }) as unknown as MessageResponse

// WP-1663: 메시지 이벤트마다 채널·DM 목록을 모두 다시 받지 않는다 — 메시지가 속한 대화가 받아 둔 목록 중 어디에 있는지로
// 그 목록만 다시 받는다. 어느 목록에도 없으면(새 DM·막 들어간 채널·목록을 아직 안 받음) 둘 다 다시 받는다.
describe('handleMessagingEvent — 대화 종류에 맞는 목록만 다시 받기', () => {
  it('채널 메시지 생성은 채널 목록만 다시 받는다', () => {
    const { qc, invalidated } = setup()
    handleMessagingEvent(qc, 'messaging.message.created', created(3), 1)
    expect(invalidated()).toContain(JSON.stringify(messagingKeys.channels()))
    expect(invalidated()).not.toContain(JSON.stringify(messagingKeys.dms()))
  })

  it('DM 메시지 생성은 DM 목록만 다시 받는다', () => {
    const { qc, invalidated } = setup()
    handleMessagingEvent(qc, 'messaging.message.created', created(9), 1)
    expect(invalidated()).toContain(JSON.stringify(messagingKeys.dms()))
    expect(invalidated()).not.toContain(JSON.stringify(messagingKeys.channels()))
  })

  it('어느 목록에도 없는 대화(새 DM 등)의 메시지는 두 목록을 모두 다시 받는다', () => {
    const { qc, invalidated } = setup()
    handleMessagingEvent(qc, 'messaging.message.created', created(42), 1)
    expect(invalidated()).toContain(JSON.stringify(messagingKeys.channels()))
    expect(invalidated()).toContain(JSON.stringify(messagingKeys.dms()))
  })

  it('수정·삭제·본인 읽음도 그 대화의 목록만 다시 받는다', () => {
    for (const [ev, payload] of [
      ['messaging.message.updated', { channelId: 3, id: 5, body: 'x', mentions: [], editedAt: null }],
      ['messaging.message.deleted', { channelId: 3, id: 5 }],
      ['messaging.message.read', { channelId: 3, userId: 1, lastReadMessageId: 5 }],
    ] as const) {
      const { qc, invalidated } = setup()
      handleMessagingEvent(qc, ev, payload, 1)
      expect(invalidated(), ev).toContain(JSON.stringify(messagingKeys.channels()))
      expect(invalidated(), ev).not.toContain(JSON.stringify(messagingKeys.dms()))
    }
  })
})

// WP-3632: 홈 「대화」 위젯의 요약(['messaging-summary'])은 마지막 메시지·안 읽음을 담으므로 목록을 다시 받는 이벤트마다 함께 무효화한다.
// 요약은 채널·DM 을 함께 담아 대화 종류를 가리지 않는다.
describe('handleMessagingEvent — 홈 대화 요약(WP-3632)', () => {
  const summary = { queryKey: ['messaging-summary'], exact: true }
  const run = (eventName: string, data: unknown) => {
    const { qc, spy } = setup()
    handleMessagingEvent(qc, eventName, data, 1)
    return spy
  }

  const invalidates: [string, string, unknown][] = [
    ['최상위 메시지 생성', 'messaging.message.created', created(3)],
    ['답글 생성', 'messaging.message.created', created(3, 50)],
    ['수정', 'messaging.message.updated', { channelId: 3, id: 5, body: 'x', mentions: [], editedAt: null }],
    ['삭제', 'messaging.message.deleted', { channelId: 3, id: 5 }],
    ['본인 읽음', 'messaging.message.read', { channelId: 3, userId: 1, lastReadMessageId: 5 }],
    ['DM 목록에 있는 대화의 생성', 'messaging.message.created', created(9)],
    ['어느 목록에도 없는 대화의 생성', 'messaging.message.created', created(42)],
  ]
  for (const [name, eventName, data] of invalidates) {
    it(`${name} — 요약을 무효화한다`, () => {
      expect(run(eventName, data)).toHaveBeenCalledWith(summary)
    })
  }

  const ignores: [string, string, unknown][] = [
    ['다른 사람 읽음', 'messaging.message.read', { channelId: 3, userId: 2, lastReadMessageId: 5 }],
    ['반응 추가', 'messaging.reaction.added', { channelId: 3, messageId: 5, emoji: '👍', userId: 2 }],
    ['링크 미리보기', 'messaging.message.link-previews', { channelId: 3, id: 5, linkPreviews: [] }],
    ['AI 진행', 'messaging.message.progress', { channelId: 3, streamId: 's', agentName: 'AI', phase: 'tool', steps: [] }],
  ]
  for (const [name, eventName, data] of ignores) {
    it(`${name} — 요약을 무효화하지 않는다`, () => {
      expect(run(eventName, data)).not.toHaveBeenCalledWith(summary)
    })
  }
})

// WP-3632 리뷰 후속: 메시지가 몰려도 요약 요청은 모으고, 받던 요청을 취소하지 않아 위젯이 멈추지 않는다.
// 홈 위젯처럼 요약을 보고 있는 구독자를 두고, 응답에 걸리는 시간을 정해 요청 수와 화면이 받는 값을 센다.
describe('handleMessagingEvent — 몰려 오는 이벤트의 홈 요약 다시 받기(WP-3632)', () => {
  beforeEach(() => void vi.useFakeTimers())
  afterEach(() => void vi.useRealTimers())

  /** 요약을 구독한 화면. 응답은 요청을 받은 때의 서버 메시지 수를 responseMs 뒤에 준다. */
  function subscribe(responseMs: number) {
    const { qc } = setup()
    const server = { messages: 0, requests: 0, responseMs }
    const observer = new QueryObserver(qc, {
      queryKey: ['messaging-summary'],
      queryFn: async () => {
        server.requests += 1
        const seen = server.messages
        await new Promise((resolve) => setTimeout(resolve, server.responseMs))
        return seen
      },
    })
    const unsubscribe = observer.subscribe(() => {})
    const receive = () => {
      server.messages += 1
      handleMessagingEvent(qc, 'messaging.message.created', created(3), 1)
    }
    return { server, receive, shown: () => observer.getCurrentResult().data, unsubscribe }
  }
  /** 첫 조회까지 마친 화면 — 이벤트가 만든 요청만 센다. */
  async function openHome(responseMs: number) {
    const home = subscribe(responseMs)
    await vi.advanceTimersByTimeAsync(responseMs)
    home.server.requests = 0
    return home
  }

  it('메시지가 하나만 오면 바로 한 번만 다시 받는다', async () => {
    const { server, receive, shown, unsubscribe } = await openHome(100)
    receive()
    await vi.advanceTimersByTimeAsync(100)
    expect(shown()).toBe(1)
    await vi.advanceTimersByTimeAsync(SUMMARY_REFRESH_INTERVAL_MS * 5)
    expect(server.requests).toBe(1)
    unsubscribe()
  })

  it('잇달아 온 메시지는 첫 요청과 마지막 뒤 한 번으로 모으고 마지막 메시지까지 보인다', async () => {
    const { server, receive, shown, unsubscribe } = await openHome(100)
    for (let i = 0; i < 10; i++) {
      receive()
      await vi.advanceTimersByTimeAsync(50)
    }
    await vi.advanceTimersByTimeAsync(SUMMARY_REFRESH_INTERVAL_MS * 5)
    expect(server.requests).toBe(2)
    expect(shown()).toBe(10)
    unsubscribe()
  })

  it('응답이 최소 간격보다 느려도 메시지가 이어지는 동안 위젯이 바뀐다', async () => {
    const responseMs = SUMMARY_REFRESH_INTERVAL_MS * 2
    const { server, receive, shown, unsubscribe } = await openHome(responseMs)
    for (let i = 0; i < 30; i++) {
      receive()
      await vi.advanceTimersByTimeAsync(200)
    }
    expect(shown()).toBeGreaterThan(1) // 아직 메시지가 이어지는 중이다.
    await vi.advanceTimersByTimeAsync(responseMs * 3)
    expect(shown()).toBe(30)
    expect(server.requests).toBeLessThanOrEqual(4)
    unsubscribe()
  })

  it('모으기가 끝난 뒤 온 메시지는 다시 바로 받는다', async () => {
    const { receive, shown, unsubscribe } = await openHome(100)
    receive()
    await vi.advanceTimersByTimeAsync(SUMMARY_REFRESH_INTERVAL_MS * 2)
    receive()
    await vi.advanceTimersByTimeAsync(100)
    expect(shown()).toBe(2)
    unsubscribe()
  })

  it('첫 조회가 끝나기 전에 온 메시지도 빠지지 않는다', async () => {
    const { receive, shown, unsubscribe } = subscribe(500)
    await vi.advanceTimersByTimeAsync(100)
    receive()
    await vi.advanceTimersByTimeAsync(SUMMARY_REFRESH_INTERVAL_MS * 3)
    expect(shown()).toBe(1)
    unsubscribe()
  })

  it('응답 없이 멈춘 요청이 있어도 한도가 지나면 뒤에 온 메시지를 받는다', async () => {
    const { server, receive, shown, unsubscribe } = await openHome(100)
    server.responseMs = SUMMARY_REFRESH_MAX_WAIT_MS * 100
    receive()
    await vi.advanceTimersByTimeAsync(500)
    server.responseMs = 100
    receive()
    await vi.advanceTimersByTimeAsync(SUMMARY_REFRESH_MAX_WAIT_MS)
    expect(shown()).toBe(2)
    unsubscribe()
  })
})
