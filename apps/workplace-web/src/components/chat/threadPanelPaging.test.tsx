// WP-3678: 스레드 패널이 답글을 끝까지 이어 받는다 — 훅을 끊지 않고 MSW 로 쪽 요청·전송·링크 대상을 본다.
// 목록 끝이 화면에 들어오는 것은 controlIntersection 으로 흉내 낸다(실제 스크롤은 E2E @layout).
import { act, fireEvent, screen, waitFor } from '@testing-library/react'
import { http, HttpResponse } from 'msw'
import { useState } from 'react'
import { describe, expect, it } from 'vitest'

import { controlIntersection, spyScrollTo } from '@/test/kits/layout'
import { controlOnline } from '@/test/offline'
import { renderScreen, type ScreenUser } from '@/test/renderScreen'

import { createMessage } from '../../../e2e/factories/messaging.factory'
import { ThreadPanel } from './ThreadPanel'

const API = '/api/v1'
const CHANNEL_ID = 7
const ROOT = 1000
const OTHER_ROOT = 5000
const DELETED_ROOT = 9000
const ERROR_LABEL = '답글을 더 불러오지 못했습니다 — 다시 시도'
const ME = { id: 1, name: '나', kind: 'HUMAN' as const }

/** 스레드 답글 하나 — 번호(n)가 클수록 새 답글이다. id = 루트 + n. */
const reply = (root: number, n: number, body = `답글 ${n}`) =>
  createMessage({
    id: root + n,
    channelId: CHANNEL_ID,
    parentMessageId: root,
    authorId: 2,
    body,
    createdAt: new Date(Date.UTC(2026, 5, 1, 0, 0, n)).toISOString(),
  })

/** 밖에서 열어 주는 대기 — 응답을 붙잡아 둔다. */
function gate() {
  let release!: () => void
  const wait = new Promise<void>((resolve) => {
    release = resolve
  })
  return { wait, release }
}

/** 50개씩 쪽으로 주는 답글 서버. gets 에 'root:cursor' 를 요청 순서대로 모은다. */
function replyServer({ count = 120 } = {}) {
  const grow = (root: number, more: number) => {
    const all = threads.get(root)!
    for (let i = 0; i < more; i++) all.push(reply(root, all.length + 1))
  }
  const threads = new Map(
    [ROOT, OTHER_ROOT, DELETED_ROOT].map((root) => [root, Array.from({ length: count }, (_, i) => reply(root, i + 1))]),
  )
  const gets: string[] = []
  const posts: string[] = []
  const reads: number[] = []
  const state = {
    failCursor: null as string | null,
    failPost: false,
    holdPost: null as Promise<void> | null,
    holdCursor: null as { cursor: string; wait: Promise<void> } | null,
  }
  const handlers = [
    // 답글 입력칸의 드라이브 첨부가 공간 목록을 부른다 — 이 테스트의 관심사가 아니다.
    http.get(`${API}/drive/spaces`, () => HttpResponse.json([])),
    http.get(`${API}/messaging/messages/:root/replies`, async ({ params, request }) => {
      const root = Number(params.root)
      const cursor = new URL(request.url).searchParams.get('cursor')
      gets.push(`${root}:${cursor ?? ''}`)
      if (state.holdCursor && state.holdCursor.cursor === (cursor ?? '')) await state.holdCursor.wait
      if ((cursor ?? '') === state.failCursor) return HttpResponse.json({ message: '실패' }, { status: 500 })
      const all = threads.get(root)!
      const page = cursor ? Number(cursor.slice(1)) : 0
      const hasMore = all.length > (page + 1) * 50
      return HttpResponse.json({ items: all.slice(page * 50, (page + 1) * 50), nextCursor: hasMore ? `c${page + 1}` : null, hasMore })
    }),
    http.post(`${API}/messaging/messages/:root/thread/read`, ({ params }) => {
      reads.push(Number(params.root))
      return new HttpResponse(null, { status: 204 })
    }),
    http.post(`${API}/messaging/channels/${CHANNEL_ID}/messages`, async ({ request }) => {
      const { body, parentMessageId } = (await request.json()) as { body: string; parentMessageId: number }
      posts.push(body)
      // 붙잡는 것은 처음 열린 스레드(ROOT)의 전송뿐이다 — 다른 스레드의 전송은 바로 끝난다.
      if (state.holdPost && parentMessageId === ROOT) await state.holdPost
      if (state.failPost) return HttpResponse.json({ message: '전송 실패' }, { status: 500 })
      const all = threads.get(parentMessageId)!
      const saved = { ...reply(parentMessageId, all.length + 1, body), authorId: ME.id }
      all.push(saved)
      return HttpResponse.json(saved, { status: 201 })
    }),
  ]
  return { handlers, gets, posts, reads, state, grow }
}

/** 열린 스레드를 바꿀 수 있는 틀 — 화면에서처럼 패널은 key 없이 재사용된다. */
function Host() {
  const [root, setRoot] = useState(ROOT)
  // 채널 목록의 미읽음 수를 대신한다 — 남의 새 답글이 오면 오른다.
  const [unread, setUnread] = useState(0)
  return (
    <>
      <button type="button" onClick={() => setUnread((n) => n + 1)}>
        남의 새 답글
      </button>
      <button type="button" onClick={() => setRoot(OTHER_ROOT)}>
        다른 스레드 열기
      </button>
      {/* 삭제된 루트는 입력칸 대신 안내만 둔다 — 거쳐 가면 입력칸이 새로 만들어진다. */}
      <button type="button" onClick={() => setRoot(DELETED_ROOT)}>
        삭제된 스레드 열기
      </button>
      <ThreadPanel
        channelId={CHANNEL_ID}
        channelName="일반"
        parent={createMessage({ id: root, channelId: CHANNEL_ID, body: '부모글', unreadReplyCount: unread, deleted: root === DELETED_ROOT })}
        members={[]}
        me={ME}
        archived={false}
        onClose={() => {}}
      />
    </>
  )
}

/** 답글 목록에 그려진 답글 id — 화면 순서대로. */
const shownIds = () =>
  Array.from(screen.getByRole('list', { name: '답글 목록' }).querySelectorAll('[data-message-id]'), (el) =>
    Number(el.getAttribute('data-message-id')),
  )
const range = (from: number, to: number) => Array.from({ length: to - from + 1 }, (_, i) => ROOT + from + i)
const isSentinel = (el: Element) => el.getAttribute('data-testid') === 'thread-replies-more'
const firstPageShown = () => screen.findByTestId(`message-${ROOT + 50}`)

async function send(user: ScreenUser, text: string) {
  await user.type(screen.getByRole('textbox', { name: '스레드 답글 작성' }), text)
  await user.click(screen.getByTestId('message-composer-submit'))
}

/** 응답·다시 그리기가 더 일어날 틈을 준다 — 「요청이 없다」를 보기 전에. */
const settle = () => act(() => new Promise<void>((resolve) => setTimeout(resolve, 100)))

/**
 * 목록 끝까지 내린다. 쪽이 붙으면 진짜 화면에서는 끝 표식이 밖으로 밀려나므로 먼저 「안 보임」을 알린다 —
 * 응답이 다시 그리기보다 빠르면 감시자가 새로 만들어지지 않아, 보임만 거듭 알려서는 신호가 가지 않는다.
 */
function scrollToEnd<T>(io: ReturnType<typeof controlIntersection>, done: () => T) {
  io.set(() => false)
  return io.setUntil(done, isSentinel)
}

function open(server: ReturnType<typeof replyServer>, path = '/') {
  const io = controlIntersection()
  return { io, ...renderScreen(<Host />, { path, handlers: server.handlers }) }
}

describe('ThreadPanel 답글 이어 받기 (WP-3678)', () => {
  it('목록 끝이 보일 때마다 다음 쪽을 한 번씩 받아 끝까지 순서대로 보인다', async () => {
    const server = replyServer()
    const { io } = open(server)
    await firstPageShown()
    expect(server.gets).toEqual([`${ROOT}:`])

    await scrollToEnd(io, () => screen.getByTestId(`message-${ROOT + 100}`))
    expect(server.gets).toEqual([`${ROOT}:`, `${ROOT}:c1`])
    await scrollToEnd(io, () => screen.getByTestId(`message-${ROOT + 120}`))
    expect(server.gets).toEqual([`${ROOT}:`, `${ROOT}:c1`, `${ROOT}:c2`])
    expect(shownIds()).toEqual(range(1, 120))
    expect(screen.queryByTestId('thread-replies-more')).not.toBeInTheDocument()
  })

  it('다음 쪽이 실패하면 받은 답글은 남고, 다시 시도를 눌러야 이어 받는다', async () => {
    const server = replyServer()
    server.state.failCursor = 'c1'
    const { io, user } = open(server)
    await firstPageShown()
    const retry = await io.setUntil(() => screen.getByRole('button', { name: ERROR_LABEL }), isSentinel)
    io.set(isSentinel)
    await settle()
    expect(server.gets).toEqual([`${ROOT}:`, `${ROOT}:c1`])
    expect(shownIds()).toEqual(range(1, 50))

    server.state.failCursor = null
    await user.click(retry)
    await screen.findByTestId(`message-${ROOT + 100}`)
    await scrollToEnd(io, () => screen.getByTestId(`message-${ROOT + 120}`))
    expect(shownIds()).toEqual(range(1, 120))
  })

  it('뒤가 남은 채 보내면 전송이 끝난 뒤 나머지를 받아 보낸 답글을 맨 끝에 한 번만 보이고 아래로 내린다', async () => {
    const server = replyServer()
    const post = gate()
    server.state.holdPost = post.wait
    const scrolled = spyScrollTo()
    const { io, user } = open(server)
    await firstPageShown()

    await send(user, '내가 보낸 답글')
    await waitFor(() => expect(server.posts).toHaveLength(1))
    // 보내는 중에는 목록 끝이 보여도 다음 쪽을 받지 않는다 — 받으면 「보내는 중」 행이 옛 쪽에 실려 되살아난다.
    io.set(isSentinel)
    await settle()
    expect(server.gets).toEqual([`${ROOT}:`])
    expect(scrolled).toHaveLength(0)

    post.release()
    await screen.findByTestId(`message-${ROOT + 120}`)
    await waitFor(() => expect(shownIds()).toEqual(range(1, 121)))
    expect(server.gets).toEqual([`${ROOT}:`, `${ROOT}:c1`, `${ROOT}:c2`])
    expect(screen.getByTestId(`message-${ROOT + 121}`)).toHaveTextContent('내가 보낸 답글')
    await waitFor(() => expect(scrolled).toHaveLength(1))
    expect(scrolled[0]).toContainElement(screen.getByRole('list', { name: '답글 목록' }))
  })

  it('다음 쪽이 실패한 채로 보내면 전송이 끝날 때까지 다음 쪽을 받지 않고, 끝난 뒤 「보내는 중」 행 없이 이어 받는다', async () => {
    const server = replyServer()
    server.state.failCursor = 'c1'
    const post = gate()
    const { io, user } = open(server)
    await firstPageShown()
    await io.setUntil(() => screen.getByRole('button', { name: ERROR_LABEL }), isSentinel)

    server.state.holdPost = post.wait
    await send(user, '보내는 중 답글')
    await waitFor(() => expect(server.posts).toHaveLength(1))
    // 낙관 행을 넣으며 실패 표시가 지워진다 — 그 틈에 목록 끝이 보여도 요청이 나가지 않는다.
    expect(screen.queryByRole('button', { name: ERROR_LABEL })).not.toBeInTheDocument()
    io.set(isSentinel)
    await settle()
    expect(server.gets).toEqual([`${ROOT}:`, `${ROOT}:c1`])

    server.state.failCursor = null
    post.release()
    await screen.findByTestId(`message-${ROOT + 120}`)
    await waitFor(() => expect(shownIds()).toEqual(range(1, 121)))
  })

  it('보내기가 실패하면 나머지를 받지 않고, 받던 다음 쪽도 「보내는 중」 행을 되살리지 않는다', async () => {
    const server = replyServer()
    const page = gate()
    const post = gate()
    server.state.holdCursor = { cursor: 'c1', wait: page.wait }
    server.state.holdPost = post.wait
    server.state.failPost = true
    const scrolled = spyScrollTo()
    const { io, user } = open(server)
    await firstPageShown()
    await io.setUntil(() => expect(server.gets).toContain(`${ROOT}:c1`), isSentinel)

    await send(user, '실패할 답글')
    await waitFor(() => expect(server.posts).toHaveLength(1))
    // 받던 다음 쪽 응답이 보내는 중에 도착해도 버려진다.
    page.release()
    await settle()
    expect(server.gets).toEqual([`${ROOT}:`, `${ROOT}:c1`])

    post.release()
    await waitFor(() => expect(shownIds()).toEqual(range(1, 50)))
    await settle()
    expect(server.gets).toEqual([`${ROOT}:`, `${ROOT}:c1`])
    expect(shownIds()).toEqual(range(1, 50))
    expect(scrolled).toHaveLength(0)
  })

  it('보낸 뒤 받는 도중 다른 스레드로 바꾸면 새 스레드는 첫 쪽만 받는다', async () => {
    const server = replyServer()
    const page = gate()
    server.state.holdCursor = { cursor: 'c1', wait: page.wait }
    const { user } = open(server)
    await firstPageShown()
    await send(user, '보낸 답글')
    await waitFor(() => expect(server.gets).toContain(`${ROOT}:c1`))

    fireEvent.click(screen.getByRole('button', { name: '다른 스레드 열기' }))
    await screen.findByTestId(`message-${OTHER_ROOT + 50}`)
    page.release()
    await settle()
    expect(server.gets.filter((g) => g.startsWith(`${OTHER_ROOT}:`))).toEqual([`${OTHER_ROOT}:`])
  })

  it('답글 링크로 열면 그 답글이 보일 때까지만 받는다', async () => {
    const server = replyServer({ count: 170 })
    open(server, `/?thread=${ROOT}&message=${ROOT + 110}`)
    await screen.findByTestId(`message-${ROOT + 110}`)
    await settle()
    expect(server.gets).toEqual([`${ROOT}:`, `${ROOT}:c1`, `${ROOT}:c2`])
  })

  it('첫 조회가 끝나기 전에 보내도 나머지를 모두 받아 보낸 답글을 맨 끝에 보인다', async () => {
    const server = replyServer()
    const first = gate()
    server.state.holdCursor = { cursor: '', wait: first.wait }
    const scrolled = spyScrollTo()
    const { user } = open(server)
    await waitFor(() => expect(server.gets).toEqual([`${ROOT}:`]))

    await send(user, '첫 조회 전 답글')
    // 전송이 끝난 뒤의 복구 재조회가 도는 동안에는 아직 아래로 내리지 않는다.
    await waitFor(() => expect(server.gets).toEqual([`${ROOT}:`, `${ROOT}:`]))
    await settle()
    expect(scrolled).toHaveLength(0)

    first.release()
    await waitFor(() => expect(shownIds()).toEqual(range(1, 121)))
    await waitFor(() => expect(scrolled).toHaveLength(1))
    expect(screen.getByTestId(`message-${ROOT + 121}`)).toHaveTextContent('첫 조회 전 답글')
  })

  it('첫 조회 전에 보낸 뒤 목록을 다시 받지 못하면, 목록이 살아난 때 보낸 답글까지 받는다', async () => {
    const server = replyServer()
    const first = gate()
    server.state.holdCursor = { cursor: '', wait: first.wait }
    const scrolled = spyScrollTo()
    const { user, queryClient } = open(server)
    await waitFor(() => expect(server.gets).toEqual([`${ROOT}:`]))
    await send(user, '첫 조회 전 답글')
    await waitFor(() => expect(server.gets).toHaveLength(2))

    server.state.failCursor = ''
    first.release()
    await settle()
    expect(scrolled).toHaveLength(0)

    server.state.failCursor = null
    await act(() => queryClient.invalidateQueries())
    await waitFor(() => expect(shownIds()).toEqual(range(1, 121)))
    await waitFor(() => expect(scrolled).toHaveLength(1))
  })

  it('첫 조회가 실패한 채 보내도 나머지를 모두 받아 보낸 답글을 맨 끝에 보인다', async () => {
    const server = replyServer()
    server.state.failCursor = ''
    const post = gate()
    server.state.holdPost = post.wait
    const scrolled = spyScrollTo()
    const { user } = open(server)
    await screen.findByTestId('thread-replies-error')

    await send(user, '실패 중 답글')
    await waitFor(() => expect(server.posts).toHaveLength(1))
    server.state.failCursor = null
    post.release()
    await screen.findByTestId(`message-${ROOT + 121}`)
    await waitFor(() => expect(shownIds()).toEqual(range(1, 121)))
    await waitFor(() => expect(scrolled).toHaveLength(1))
  })

  it('끝까지 받은 상태에서는 보낼 때마다 맨 아래로 내리고, 뒤가 새로 생겨도 저절로 받지 않는다', async () => {
    const server = replyServer({ count: 3 })
    const scrolled = spyScrollTo()
    const { user, queryClient } = open(server)
    await screen.findByTestId(`message-${ROOT + 3}`)

    await send(user, '첫 번째')
    await waitFor(() => expect(scrolled).toHaveLength(1))
    await send(user, '두 번째')
    await waitFor(() => expect(scrolled).toHaveLength(2))
    expect(scrolled[1]).toContainElement(screen.getByRole('list', { name: '답글 목록' }))
    expect(shownIds()).toEqual(range(1, 5))

    server.grow(ROOT, 100)
    await act(() => queryClient.invalidateQueries())
    await screen.findByTestId(`message-${ROOT + 50}`)
    await settle()
    expect(server.gets).not.toContain(`${ROOT}:c1`)
  })

  it('다른 스레드에서 보낸 뒤 앞 스레드의 전송이 늦게 끝나도 지금 스레드의 이어 받기는 계속된다', async () => {
    const server = replyServer()
    const post = gate()
    const page = gate()
    server.state.holdPost = post.wait
    const { user } = open(server)
    await firstPageShown()
    await send(user, '앞 스레드 답글')
    await waitFor(() => expect(server.posts).toHaveLength(1))

    // 입력칸은 보내는 동안 다시 보내기를 막는다 — 입력칸이 없는 스레드를 거치면 새로 만들어져 다음 스레드에서 바로 보낼 수 있다.
    fireEvent.click(screen.getByRole('button', { name: '삭제된 스레드 열기' }))
    await screen.findByTestId(`message-${DELETED_ROOT + 50}`)
    fireEvent.click(screen.getByRole('button', { name: '다른 스레드 열기' }))
    await screen.findByTestId(`message-${OTHER_ROOT + 50}`)
    await screen.findByRole('textbox', { name: '스레드 답글 작성' })
    server.state.holdCursor = { cursor: 'c1', wait: page.wait }
    await send(user, '지금 스레드 답글')
    await waitFor(() => expect(server.gets).toContain(`${OTHER_ROOT}:c1`))

    post.release()
    await settle()
    page.release()
    await waitFor(() => expect(shownIds()).toEqual(Array.from({ length: 121 }, (_, i) => OTHER_ROOT + i + 1)))
  })

  it('앞 답글을 보낸 뒤 나머지를 받는 중에 다음 답글이 실패해도 앞 답글까지 이어 받는다', async () => {
    const server = replyServer()
    const page = gate()
    const scrolled = spyScrollTo()
    const { user } = open(server)
    await firstPageShown()
    server.state.holdCursor = { cursor: 'c1', wait: page.wait }
    await send(user, '앞 답글')
    await waitFor(() => expect(server.gets).toContain(`${ROOT}:c1`))

    server.state.failPost = true
    await send(user, '실패할 답글')
    await waitFor(() => expect(server.posts).toHaveLength(2))
    page.release()
    await waitFor(() => expect(shownIds()).toEqual(range(1, 121)))
    await waitFor(() => expect(scrolled).toHaveLength(1))
  })

  it('다른 스레드로 바꾸면 스크롤을 맨 위로 되돌린다', async () => {
    const server = replyServer()
    const scrolled = spyScrollTo()
    open(server)
    await firstPageShown()
    expect(scrolled).toHaveLength(0)
    fireEvent.click(screen.getByRole('button', { name: '다른 스레드 열기' }))
    await screen.findByTestId(`message-${OTHER_ROOT + 50}`)
    expect(scrolled).toHaveLength(1)
    expect(scrolled[0]).toContainElement(screen.getByRole('list', { name: '답글 목록' }))
  })

  it('뒤가 남은 동안 온 남의 답글은 읽음으로 보내지 않고, 끝까지 받으면 보낸다', async () => {
    const server = replyServer()
    const { io } = open(server)
    await firstPageShown()
    fireEvent.click(screen.getByRole('button', { name: '남의 새 답글' }))
    await settle()
    expect(server.reads).toEqual([])

    await scrollToEnd(io, () => screen.getByTestId(`message-${ROOT + 100}`))
    expect(server.reads).toEqual([])
    await scrollToEnd(io, () => screen.getByTestId(`message-${ROOT + 120}`))
    await waitFor(() => expect(server.reads).toEqual([ROOT]))
  })

  describe('연결이 끊긴 때', () => {
    const { goOffline, goOnline } = controlOnline()

    it('첫 조회 전에 보내고 바로 끊겨도, 다시 연결되면 보낸 답글까지 받는다', async () => {
      const server = replyServer()
      const first = gate()
      const post = gate()
      server.state.holdCursor = { cursor: '', wait: first.wait }
      server.state.holdPost = post.wait
      const scrolled = spyScrollTo()
      const { user } = open(server)
      await waitFor(() => expect(server.gets).toEqual([`${ROOT}:`]))
      await send(user, '끊기기 전 답글')
      await waitFor(() => expect(server.posts).toHaveLength(1))

      goOffline()
      post.release()
      await settle()
      expect(scrolled).toHaveLength(0)

      first.release()
      goOnline()
      await waitFor(() => expect(shownIds()).toEqual(range(1, 121)))
      await waitFor(() => expect(scrolled).toHaveLength(1))
    })
  })
})
