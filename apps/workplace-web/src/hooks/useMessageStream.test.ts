import { type InfiniteData, InfiniteQueryObserver, QueryClient, QueryObserver } from '@tanstack/react-query'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import type { MessagePage, MessageResponse } from '../types/messaging'
import { messagingKeys } from './queries/messagingKeys'
import { patchReactionEverywhere } from './queries/useToggleReaction'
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
    ['AI 「확인 필요」 판정 변경', 'messaging.attention.changed', { channelId: 3 }],
    ['스레드 읽음', 'messaging.thread.read', { channelId: 3, rootId: 50 }],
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

// WP-3678: 답글은 오래된 것부터 쪽으로 받는다 — 뒤가 남았으면 새 답글을 끝에 붙이지 않고,
// 받는 중이면 조회가 시작할 때의 캐시로 덮으므로 끝난 뒤 다시 넣는다.
describe('답글 실시간 추가 (WP-3678)', () => {
  const PARENT = 50
  const key = messagingKeys.thread(PARENT)
  const reply = (id: number, body = 'r') =>
    ({ id, channelId: 3, parentMessageId: PARENT, authorId: 2, body, createdAt: '2026-12-01T00:00:00Z' }) as unknown as MessageResponse
  const page = (items: MessageResponse[], nextCursor: string | null): MessagePage => ({ items, nextCursor, hasMore: nextCursor != null })
  const cache = (...pages: MessagePage[]): InfiniteData<MessagePage> => ({ pages, pageParams: pages.map((_, i) => (i ? `c${i}` : undefined)) })
  const items = (qc: QueryClient) => qc.getQueryData<InfiniteData<MessagePage>>(key)!.pages.flatMap((p) => p.items)
  const send = (qc: QueryClient, msg: MessageResponse) => handleMessagingEvent(qc, 'messaging.message.created', msg, 1)

  it('마지막 쪽 뒤가 남았으면 새 답글을 붙이지 않고 부모 replyCount 만 올린다', () => {
    const qc = new QueryClient()
    qc.setQueryData(key, cache(page([reply(10)], 'c1')))
    qc.setQueryData(messagingKeys.messages(3), cache(page([{ ...reply(PARENT), parentMessageId: null, replyCount: 1 }], null)))
    const before = qc.getQueryData(key)
    send(qc, reply(30))
    expect(qc.getQueryData(key)).toBe(before)
    expect(qc.getQueryData<InfiniteData<MessagePage>>(messagingKeys.messages(3))!.pages[0].items[0].replyCount).toBe(2)
  })

  it('끝까지 받았으면 끝에 붙인다', () => {
    const qc = new QueryClient()
    qc.setQueryData(key, cache(page([reply(10)], 'c1'), page([reply(20)], null)))
    send(qc, reply(30))
    expect(items(qc).map((m) => m.id)).toEqual([10, 20, 30])
  })

  it('뒤가 남았어도 이미 있는 id 는 새 값으로 바꾼다', () => {
    const qc = new QueryClient()
    qc.setQueryData(key, cache(page([reply(10, '옛')], 'c1')))
    send(qc, reply(10, '새'))
    expect(items(qc).map((m) => m.body)).toEqual(['새'])
  })

  /** 첫 쪽을 받아 둔 스레드에서 마지막 쪽을 받는 중인 상태 — respond 로 응답(또는 실패)을 정한다. */
  function fetchingLastPage(first = reply(10)) {
    const qc = new QueryClient()
    qc.setQueryData(key, cache(page([first], 'c1')))
    let resolve!: (p: MessagePage) => void
    let reject!: (e: Error) => void
    const observer = new InfiniteQueryObserver(qc, {
      queryKey: key,
      queryFn: () =>
        new Promise<MessagePage>((ok, fail) => {
          resolve = ok
          reject = fail
        }),
      initialPageParam: undefined as string | undefined,
      getNextPageParam: (last: MessagePage) => last.nextCursor ?? undefined,
      staleTime: Infinity,
      retry: false,
    })
    const unsubscribe = observer.subscribe(() => {})
    const fetched = observer.fetchNextPage()
    expect(qc.getQueryState(key)!.fetchStatus).toBe('fetching')
    /** 조회가 끝나고 그 뒤의 다시 넣기까지 돈 상태가 되게 기다린다. */
    const settle = async () => {
      await fetched
      await new Promise((r) => setTimeout(r, 0))
      unsubscribe()
    }
    return { qc, resolve: (p: MessagePage) => resolve(p), reject: (e: Error) => reject(e), settle }
  }

  it('마지막 쪽을 받는 중에 온 답글이 응답에 없어도 끝난 뒤 한 번 있다', async () => {
    const { qc, resolve, settle } = fetchingLastPage()
    send(qc, reply(30))
    resolve(page([reply(20)], null))
    await settle()
    expect(items(qc).map((m) => m.id)).toEqual([10, 20, 30])
  })

  it('응답에도 있으면 한 번만 있고, 응답의 더 새 값을 이벤트 값으로 덮지 않는다', async () => {
    const { qc, resolve, settle } = fetchingLastPage()
    send(qc, reply(30, '이벤트'))
    resolve(page([reply(20), reply(30, '응답')], null))
    await settle()
    expect(items(qc).map((m) => m.id)).toEqual([10, 20, 30])
    expect(items(qc)[2].body).toBe('응답')
  })

  it('다음 쪽 조회가 실패하면 붙이지 않고 실패 상태를 지우지 않는다', async () => {
    const { qc, reject, settle } = fetchingLastPage()
    send(qc, reply(30))
    reject(new Error('boom'))
    await settle()
    expect(items(qc).map((m) => m.id)).toEqual([10])
    expect(qc.getQueryState(key)!.status).toBe('error')
    send(qc, reply(31))
    expect(qc.getQueryState(key)!.status).toBe('error')
  })

  it('첫 조회 중에 온 답글도 응답 뒤에 한 번 있다', async () => {
    const qc = new QueryClient()
    let resolve!: (p: MessagePage) => void
    const fetched = qc.fetchInfiniteQuery({
      queryKey: key,
      queryFn: () => new Promise<MessagePage>((ok) => (resolve = ok)),
      initialPageParam: undefined as string | undefined,
    })
    send(qc, reply(30))
    resolve(page([reply(20)], null))
    await fetched
    await new Promise((r) => setTimeout(r, 0))
    expect(items(qc).map((m) => m.id)).toEqual([20, 30])
  })

  // 다음 쪽 결과는 조회가 시작할 때의 첫 쪽에 이어 붙는다 — 그 사이에 온 삭제·수정이 옛 글로 돌아가면 안 된다.
  it.each([
    ['messaging.message.deleted', { channelId: 3, id: 10 }, { deleted: true, body: '(삭제됨)' }],
    ['messaging.message.updated', { channelId: 3, id: 10, body: '고친 글', mentions: [], editedAt: null }, { body: '고친 글' }],
  ])('다음 쪽을 받는 중에 온 %s 는 응답 뒤에도 남는다', async (event, data, expected) => {
    const { qc, resolve, settle } = fetchingLastPage()
    handleMessagingEvent(qc, event, data, 1)
    expect(items(qc)[0]).toMatchObject(expected)
    resolve(page([reply(20)], null))
    await settle()
    expect(items(qc)[0]).toMatchObject(expected)
  })

  it('받는 중에 만들고 지운 답글은 응답에 없어도 지워진 채 보인다', async () => {
    const { qc, resolve, settle } = fetchingLastPage()
    send(qc, reply(30))
    handleMessagingEvent(qc, 'messaging.message.deleted', { channelId: 3, id: 30 }, 1)
    resolve(page([reply(20)], null))
    await settle()
    expect(items(qc).map((m) => m.id)).toEqual([10, 20, 30])
    expect(items(qc)[2]).toMatchObject({ deleted: true, body: '(삭제됨)' })
  })

  it('바꿀 답글이 없거나 이미 같은 값이면 다음 쪽 실패 상태를 지우지 않는다', async () => {
    const { qc, reject, settle } = fetchingLastPage()
    handleMessagingEvent(qc, 'messaging.message.deleted', { channelId: 3, id: 10 }, 1)
    reject(new Error('boom'))
    await settle()
    expect(qc.getQueryState(key)!.status).toBe('error')
    handleMessagingEvent(qc, 'messaging.message.deleted', { channelId: 3, id: 10 }, 1)
    handleMessagingEvent(qc, 'messaging.message.deleted', { channelId: 3, id: 999 }, 1)
    expect(qc.getQueryState(key)!.status).toBe('error')
  })

  // 리액션은 더하고 빼는 값이라, 받는 중에 온 것은 덮여 사라져도 안 되고 응답에 든 것을 두 번 세도 안 된다.
  describe('다음 쪽·목록을 받는 중의 리액션', () => {
    const withLike = (count: number, reacted = false): MessageResponse => ({ ...reply(10), reactions: count ? [{ emoji: '👍', count, reacted }] : [] })
    const like = (qc: QueryClient, event: 'added' | 'removed' = 'added') =>
      handleMessagingEvent(qc, `messaging.reaction.${event}`, { channelId: 3, messageId: 10, emoji: '👍', userId: 2 }, 1)
    const likes = (qc: QueryClient) => items(qc).find((m) => m.id === 10)!.reactions.find((r) => r.emoji === '👍')

    /** 답글 10(👍 1)을 받아 둔 스레드를 다시 받는 중 — respond 로 응답을 준다. */
    function refetching() {
      const qc = new QueryClient()
      qc.setQueryData(key, cache(page([withLike(1)], null)))
      let respond!: (p: MessagePage) => void
      const fetched = qc.fetchInfiniteQuery({
        queryKey: key,
        queryFn: () => new Promise<MessagePage>((ok) => (respond = ok)),
        initialPageParam: undefined as string | undefined,
      })
      const finish = async (p: MessagePage) => {
        respond(p)
        await fetched
        await new Promise((r) => setTimeout(r, 0))
      }
      return { qc, finish }
    }

    /** 화면이 스레드를 보고 있는 상태 — 요청마다 counts 의 수를 차례로 준다. */
    function observing(qc: QueryClient, counts: number[]) {
      let calls = 0
      const observer = new InfiniteQueryObserver(qc, {
        queryKey: key,
        queryFn: async () => page([withLike(counts[calls++])], null),
        initialPageParam: undefined as string | undefined,
        getNextPageParam: () => undefined,
      })
      return { calls: () => calls, unsubscribe: observer.subscribe(() => {}) }
    }

    it('다음 쪽을 받는 중에 온 리액션은 응답 뒤에도 한 번씩 남는다', async () => {
      const { qc, resolve, settle } = fetchingLastPage(withLike(0))
      like(qc)
      like(qc)
      resolve(page([reply(20)], null))
      await settle()
      expect(likes(qc)?.count).toBe(2)
    })

    it.each([
      ['하나도 안 들었으면 모두', 1],
      ['첫 번째까지 들었으면 두 번째만', 2],
      ['모두 들었으면 아무것도', 3],
    ])('다시 받은 응답에 리액션 둘이 %s 더한다', async (_name, inResponse) => {
      const { qc, finish } = refetching()
      like(qc)
      like(qc)
      await finish(page([withLike(inResponse)], null))
      expect(likes(qc)?.count).toBe(3)
    })

    it('받는 중에 달았다 뺀 리액션은 응답 뒤에 원래 수로 남는다', async () => {
      const { qc, finish } = refetching()
      like(qc)
      like(qc, 'removed')
      await finish(page([withLike(1)], null))
      expect(likes(qc)?.count).toBe(1)
    })

    it('내가 누른 리액션도 받던 응답에 덮이지 않는다', async () => {
      const { qc, finish } = refetching()
      patchReactionEverywhere(qc, 3, 10, { emoji: '👍', delta: 1, isMe: true })
      await finish(page([withLike(1)], null))
      expect(likes(qc)).toMatchObject({ count: 2, reacted: true })
    })

    it('내가 누른 리액션은 응답에 다른 사람 것만 더 들었어도 사라지지 않고, 이미 들었으면 두 번 세지 않는다', async () => {
      const mine = { emoji: '👍', delta: 1, isMe: true } as const
      const missing = refetching()
      patchReactionEverywhere(missing.qc, 3, 10, mine)
      await missing.finish(page([withLike(2)], null))
      expect(likes(missing.qc)).toMatchObject({ count: 3, reacted: true })
      const included = refetching()
      patchReactionEverywhere(included.qc, 3, 10, mine)
      await included.finish(page([withLike(3, true)], null))
      expect(likes(included.qc)).toMatchObject({ count: 3, reacted: true })
    })

    it('이미 되돌린 내 리액션을 또 되돌려도 남의 것을 빼지 않는다', () => {
      const qc = new QueryClient()
      qc.setQueryData(key, cache(page([withLike(1)], null)))
      patchReactionEverywhere(qc, 3, 10, { emoji: '👍', delta: -1, isMe: true })
      expect(likes(qc)?.count).toBe(1)
    })

    it('첫 조회 중에 온 리액션은 응답에 들었는지 알 수 없어 다시 받은 값을 보인다', async () => {
      const qc = new QueryClient()
      const { calls, unsubscribe } = observing(qc, [1, 2])
      like(qc)
      like(qc)
      await vi.waitFor(() => expect(likes(qc)?.count).toBe(2))
      expect(calls()).toBe(2)
      unsubscribe()
    })

    it('응답이 앞뒤 값과 다르면(그사이 다른 변화가 섞임) 서버 값을 다시 받는다', async () => {
      const qc = new QueryClient()
      qc.setQueryData(key, cache(page([withLike(1)], null)))
      const { unsubscribe } = observing(qc, [5, 6])
      expect(qc.getQueryState(key)!.fetchStatus).toBe('fetching')
      like(qc)
      await vi.waitFor(() => expect(likes(qc)?.count).toBe(6))
      unsubscribe()
    })
  })
})

// WP-3658: 서버가 저장만 하던 AI 「확인 필요」 판정과 스레드 읽음도 당사자에게 신호로 온다.
describe('handleMessagingEvent — AI 판정·스레드 읽음 신호(WP-3658)', () => {
  const summary = { queryKey: ['messaging-summary'], exact: true }
  const root = (id: number, unreadReplyCount: number) => ({ id, channelId: 3, unreadReplyCount }) as unknown as MessageResponse
  const read = (qc: QueryClient) => handleMessagingEvent(qc, 'messaging.thread.read', { channelId: 3, rootId: 50 }, 1)

  it('attention.changed 는 홈 요약만 다시 받는다', () => {
    const { qc, spy } = setup()
    handleMessagingEvent(qc, 'messaging.attention.changed', { channelId: 3 }, 1)
    expect(spy.mock.calls.map((c) => c[0])).toEqual([summary])
  })

  it('thread.read 는 그 루트의 미읽음 답글 수만 0 으로 하고 채널 목록·스레드 인박스를 다시 받는다', () => {
    const { qc, invalidated } = setup()
    qc.setQueryData(messagingKeys.messages(3), {
      pages: [{ items: [root(50, 3), root(51, 2)], nextCursor: null, hasMore: false }],
      pageParams: [undefined],
    })
    read(qc)
    const items = qc.getQueryData<InfiniteData<MessagePage>>(messagingKeys.messages(3))!.pages[0].items
    expect(items.map((m) => m.unreadReplyCount)).toEqual([0, 2])
    expect(invalidated()).toContain(JSON.stringify(messagingKeys.channels()))
    expect(invalidated()).toContain(JSON.stringify(messagingKeys.threadsInbox()))
    expect(invalidated()).toContain(JSON.stringify(messagingKeys.threadsInboxUnreadCount()))
  })

  it('메시지를 받아 둔 적 없는 채널의 thread.read 는 빈 캐시를 만들지 않고 목록·요약을 다시 받게 한다', () => {
    const { qc, spy } = setup()
    expect(() => read(qc)).not.toThrow()
    expect(qc.getQueryData(messagingKeys.messages(3))).toBeUndefined()
    expect(spy).toHaveBeenCalledWith(summary)
  })
})
