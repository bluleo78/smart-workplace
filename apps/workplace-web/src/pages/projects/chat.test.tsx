// 이슈 채팅 드로워(Phase 6d·#208·#289·#338·WP-213·WP-365) — 페이지 테스트(WP-980).
// AGENT 메시지 표식, 이전 메시지 더 보기(커서 요청), 변경 없는 저장의 PATCH 생략, 날짜 구분선(KST), canPost=false 안내는
// 브라우저 없이 판정되므로 e2e/pages/projects/chat.spec.ts 에서 옮겼다.
// WP-2431: 입력 중 typing 송신(3초 throttle)·전송 실패(500) 토스트·입력 보존·재시도도 여기로 옮겼다.
// WP-1492: 멘션 후보에 대화에 없는 프로젝트 AI 를 넣는 배선도 여기서 지킨다(남의 비서·비참여 사람은 빠진다).
// 그 spec 에는 작성 흐름 배선(@wiring)·에디터 입력·멘션·포커스·수정 저장(@input)·말풍선 배치·스크롤(@layout)이 남는다.
import { screen, waitFor, within } from '@testing-library/react'
import { http, HttpResponse, type RequestHandler } from 'msw'
import { describe, expect, test, vi } from 'vitest'

import { controllableEvents } from '@/test/kits/projects/issueDetailEvents'
import { issueChatHandlers, recordRequests } from '@/test/kits/projects/issueDetailStubs'
import { openIssueDetail } from '@/test/kits/projects/openIssueDetail'
import { clickRetryAndExpectErrorKept, gate } from '@/test/loadErrorRetry'
import { settleAbsence } from '@/test/nextFrames'
import { PAGE_LOAD_TIMEOUT } from '@/test/renderPage'
import type { ChatMessageResponse, ChatThreadResponse } from '@/types/chat'

import { createChatMember, createChatMessage, createChatThread } from '../../../e2e/factories/chat.factory'
import { createIssue, createIssueDetail } from '../../../e2e/factories/issue.factory'
import { createAgentMember, createMember, createProject } from '../../../e2e/factories/project.factory'

const THREAD_ID = 100
const ME_ID = 1

/** 나와 AI 에이전트가 멤버인 스레드 — 덮어쓸 필드만 준다. */
function thread(over: Partial<ChatThreadResponse> = {}): ChatThreadResponse {
  return createChatThread({
    threadId: THREAD_ID,
    issueId: 1,
    members: [
      createChatMember({ userId: ME_ID, username: 'testuser', name: '테스트 사용자' }),
      createChatMember({ userId: 99, username: 'ai-agent', name: 'AI Agent', kind: 'AGENT' }),
    ],
    recentMessages: [],
    ...over,
  })
}

/** 이슈 상세를 열고 헤더 버튼으로 채팅 드로워를 연다(#558). */
async function openChat(
  t: ChatThreadResponse,
  { handlers = [], ...extra }: Omit<Parameters<typeof issueChatHandlers>[0], 'thread'> & { handlers?: RequestHandler[] } = {},
) {
  const view = await openIssueDetail({
    detail: createIssueDetail({ summary: createIssue({ id: 1, number: 1, title: 'chat 테스트' }) }),
    handlers: [...handlers, ...issueChatHandlers({ thread: t, ...extra })],
  })
  await view.user.click(screen.getByTestId('issue-chat-open'))
  await screen.findByTestId('chat-section', {}, { timeout: PAGE_LOAD_TIMEOUT })
  return view
}

describe('메시지 표시', () => {
  // #208: AGENT 표식은 ai-accent 토큰(raw purple 팔레트 회귀 방지), #289: 아바타 우하단 AGENT 배지.
  test('AGENT 메시지는 data-agent·배지·ai-accent 테두리와 아바타 AGENT 표식을 단다', async () => {
    const msg = createChatMessage({ id: 500, threadId: THREAD_ID, authorId: 99, authorName: 'AI Agent', authorKind: 'AGENT', body: 'AI 응답입니다' })
    await openChat(thread({ recentMessages: [msg] }))
    const row = await screen.findByTestId('chat-message-500')
    expect(row).toHaveAttribute('data-agent', 'true')
    expect(row.className).toMatch(/border-ai-accent/)
    expect(row.className).not.toMatch(/border-purple/)
    expect(within(row).getByTestId('chat-avatar-99')).toBeInTheDocument()
    expect(within(row).getByTestId('chat-avatar-agent-99')).toBeInTheDocument()
    const badge = within(row).getByTestId('agent-badge')
    expect(badge.className).toMatch(/bg-ai-accent-subtle/)
    expect(badge.className).toMatch(/text-ai-accent/)
  })

  // #338: 날짜가 바뀔 때마다(첫 메시지 앞 포함) 구분선 — 같은 날 메시지 사이엔 없다. vitest TZ 는 Asia/Seoul.
  test('3일에 걸친 메시지 4건이면 날짜 구분선이 3개 — KST 날짜로 나뉜다', async () => {
    const msgs = [
      createChatMessage({ id: 10, body: 'day1-msg1', createdAt: '2026-06-01T01:00:00Z' }),
      createChatMessage({ id: 11, body: 'day1-msg2', createdAt: '2026-06-01T10:00:00Z' }),
      // UTC 로는 6월 1일이지만 KST 로는 6월 2일 01시 — UTC 날짜로 자르면 전날에 묶이는 회귀를 잡는다.
      createChatMessage({ id: 12, body: 'day2-msg1', createdAt: '2026-06-01T16:00:00Z' }),
      createChatMessage({ id: 13, body: 'day3-msg1', createdAt: '2026-06-03T06:00:00Z' }),
    ]
    await openChat(thread({ recentMessages: msgs }))
    await screen.findByTestId('chat-message-13')
    const dividers = screen.getAllByTestId('date-divider')
    expect(dividers).toHaveLength(3)
    expect(dividers[0]).toHaveTextContent(/2026년 6월 1일/)
    expect(dividers[1]).toHaveTextContent(/2026년 6월 2일/)
    expect(dividers[2]).toHaveTextContent(/2026년 6월 3일/)
  })

  // WP-365: 시드 페이지 뒤에 커서가 있으면 「이전 메시지 더 보기」로 그 커서 페이지를 불러오고, 마지막 페이지면 버튼이 사라진다.
  test('이전 메시지 더 보기는 커서로 오래된 페이지를 불러오고, 마지막 페이지면 버튼을 숨긴다', async () => {
    const at = (i: number) => new Date(Date.now() - (30 - i) * 60_000).toISOString()
    const recent = Array.from({ length: 20 }, (_, i) =>
      createChatMessage({ id: i + 2, threadId: THREAD_ID, body: `최근 ${i + 2}`, createdAt: at(i + 2) }),
    )
    const oldest = createChatMessage({ id: 1, threadId: THREAD_ID, body: '가장 오래된 메시지', createdAt: at(1) })
    const requests = recordRequests()
    const { user } = await openChat(
      thread({ recentMessages: recent, recentNextCursor: 'cursor-1', recentHasMore: true }),
      { messages: recent, nextCursor: 'cursor-1', olderPages: { 'cursor-1': [oldest] } },
    )
    expect(await screen.findByTestId('chat-message-21')).toBeInTheDocument()
    expect(screen.queryByTestId('chat-message-1')).not.toBeInTheDocument()

    await user.click(screen.getByTestId('chat-load-more'))
    expect(await screen.findByTestId('chat-message-1')).toHaveTextContent('가장 오래된 메시지')
    const cursors = requests
      .of('GET', `/api/v1/chat/threads/${THREAD_ID}/messages`)
      .map((r) => r.search.get('cursor'))
    expect(cursors).toContain('cursor-1')
    await waitFor(() => expect(screen.queryByTestId('chat-load-more')).not.toBeInTheDocument())
  })
})

describe('수정·권한', () => {
  test('본인 메시지를 변경 없이 저장하면 편집기만 닫히고 PATCH 를 보내지 않는다', async () => {
    const msg: ChatMessageResponse = createChatMessage({
      id: 800, threadId: THREAD_ID, authorId: ME_ID, authorName: '테스트 사용자', authorKind: 'HUMAN', body: '원본',
    })
    const requests = recordRequests()
    const { user } = await openChat(thread({ recentMessages: [msg] }), {
      // PATCH 가 오면 응답은 주되 기록으로 잡는다 — 미처리 요청 실패와 구분해 「보내지 않음」을 직접 단언한다.
      handlers: [http.patch(/\/api\/v1\/chat\/messages\/\d+$/, () => HttpResponse.json(msg))],
    })

    await user.hover(await screen.findByTestId('chat-message-800'))
    await user.click(screen.getByTestId('chat-message-edit-800'))
    expect(await screen.findByTestId('chat-message-editor-input')).toBeInTheDocument()
    await user.click(screen.getByTestId('chat-message-editor-save'))

    await waitFor(() => expect(screen.queryByTestId('chat-message-editor')).not.toBeInTheDocument())
    expect(screen.getByTestId('chat-message-body-800')).toHaveTextContent('원본')
    // 늦게 나가는 PATCH 가 없는지 잠시 더 본다(부재 확인).
    await settleAbsence(300)
    expect(requests.count('PATCH', /\/api\/v1\/chat\/messages\/\d+$/)).toBe(0)
  })

  // WP-213: 쓸 권한이 없으면 대화는 읽되 입력창 대신 안내를 보인다.
  test('canPost=false 면 기존 대화는 보이고 입력창 대신 작성 불가 안내를 보인다', async () => {
    const existing = createChatMessage({ id: 1, threadId: THREAD_ID, authorId: 2, body: '기존 대화' })
    await openChat(thread({ canPost: false, recentMessages: [existing] }))
    expect(await screen.findByText('기존 대화')).toBeInTheDocument()
    expect(screen.getByTestId('chat-composer-readonly')).toHaveTextContent(
      '이 대화는 프로젝트 멤버와 이슈를 등록한 사람만 쓸 수 있습니다.',
    )
    expect(screen.queryByTestId('chat-composer')).not.toBeInTheDocument()
  })

  // WP-3066: 보기 전용 멤버(접수함이 아닌 프로젝트의 VIEWER)는 전용 안내를, OPEN 의 VIEWER 는 기존 안내를 본다.
  test('canPost=false + TEAM VIEWER 면 보기 전용 안내를 보인다', async () => {
    await openChat(thread({ canPost: false }), {
      handlers: [http.get('/api/v1/projects/WP', () => HttpResponse.json(createProject({ type: 'TEAM', viewerRole: 'VIEWER', viewerIsMember: false })))],
    })
    expect(await screen.findByTestId('chat-composer-readonly')).toHaveTextContent('보기 전용 멤버는 이 대화에 글을 쓸 수 없습니다.')
  })

  test('canPost=false + OPEN VIEWER 면 기존 안내를 유지한다', async () => {
    await openChat(thread({ canPost: false }), {
      handlers: [http.get('/api/v1/projects/WP', () => HttpResponse.json(createProject({ type: 'OPEN', viewerRole: 'VIEWER', viewerIsMember: false })))],
    })
    expect(await screen.findByTestId('chat-composer-readonly')).toHaveTextContent('이 대화는 프로젝트 멤버와 이슈를 등록한 사람만 쓸 수 있습니다.')
  })
})

describe('입력 송신·전송 실패 (WP-2431, E2E 에서 이관)', () => {
  // #37 — 입력 중 typing 송신: 본문이 바뀌면 POST /typing, 3초 안에는 다시 보내지 않는다(throttle).
  // throttle 은 Date.now 차이로 판정하므로 Date.now 를 고정해 두고 옮긴다(실시간 3초를 기다리지 않고 결정적으로).
  test('입력하면 typing 을 한 번 보내고, 3초 안에 더 입력해도 보내지 않으며, 3초가 지난 뒤 입력하면 다시 보낸다', async () => {
    const requests = recordRequests()
    const { user } = await openChat(thread())
    const input = screen.getByTestId('chat-composer-input')
    const typingPath = `/api/v1/chat/threads/${THREAD_ID}/typing`
    // 실제 시각을 더하면 입력이 느린 기계에서 3초를 넘겨 버린다(WP-3597) — 시각을 멈춰 두고 테스트가 직접 옮긴다.
    const start = Date.now()
    let now = start
    const spy = vi.spyOn(Date, 'now').mockImplementation(() => now)
    try {
      await user.type(input, '타이핑')
      await waitFor(() => expect(requests.count('POST', typingPath)).toBe(1))
      now = start + 2900 // 아직 3초 안
      await user.type(input, ' 계속')
      // typing POST 는 MSW 로 비동기로 나가므로, 잘못 나간 두 번째 요청이 기록될 틈을 준 뒤 부재를 본다.
      await settleAbsence()
      expect(requests.count('POST', typingPath)).toBe(1)
      now = start + 3100 // 3초 경과
      await user.type(input, '!')
      await waitFor(() => expect(requests.count('POST', typingPath)).toBe(2))
    } finally {
      spy.mockRestore()
    }
  })

  // #123 — 전송 실패(POST 500)면 서버 문구 토스트가 뜨고 컴포저 입력은 보존되어 그대로 재시도할 수 있다.
  test('전송이 500 이면 토스트를 띄우고 입력을 보존하며, 재시도하면 같은 본문이 다시 나가 성공한다', async () => {
    const sent: unknown[] = []
    let failNext = true
    const { user } = await openChat(thread(), {
      handlers: [
        http.post(`/api/v1/chat/threads/${THREAD_ID}/messages`, async ({ request }) => {
          const payload = (await request.json()) as { body: string }
          sent.push(payload.body)
          if (failNext) {
            failNext = false
            return HttpResponse.json({ message: '서버 오류' }, { status: 500 })
          }
          return HttpResponse.json(
            createChatMessage({ id: 1001, threadId: THREAD_ID, authorId: ME_ID, authorName: '테스트 사용자', body: payload.body }),
            { status: 201 },
          )
        }),
      ],
    })
    const input = screen.getByTestId('chat-composer-input')
    await user.type(input, '전송실패될메시지XYZ')
    await user.click(screen.getByTestId('chat-composer-submit'))

    expect(await screen.findByText('서버 오류')).toBeInTheDocument()
    expect(input).toHaveTextContent('전송실패될메시지XYZ')
    expect(sent).toEqual(['전송실패될메시지XYZ'])

    await user.click(screen.getByTestId('chat-composer-submit'))
    await waitFor(() => expect(sent).toEqual(['전송실패될메시지XYZ', '전송실패될메시지XYZ']))
    expect(await screen.findByTestId('chat-message-1001')).toBeInTheDocument()
    await waitFor(() => expect(input).toHaveTextContent(''))
  })
})

describe('멘션 후보 배선 (WP-1492)', () => {
  // IssueChatSection 이 프로젝트 멤버를 후보 합치기에 넘기는지 — 대화에 없는 프로젝트 AI 는 고를 수 있고, 남의 개인 비서·비참여 사람은 없다.
  // (후보 합치기 규칙 자체는 순수 함수 테스트가 지킨다. 여기는 화면이 그 입력을 실제로 넘기는 배선만 본다.)
  test('@ 를 치면 대화에 없는 프로젝트 AI 는 후보에 있고(고르면 <@50> 으로 나간다), 남의 개인 비서·비참여 사람은 없다', async () => {
    const projectMembers = [
      createAgentMember({ userId: 50, username: 'project-bot', name: '프로젝트 AI' }),
      createAgentMember({ userId: 51, username: '__assistant_u7', name: '남의 비서' }),
      createMember({ userId: 2, username: 'outsider', name: '비참여 사람' }),
    ]
    const sent: string[] = []
    const { user } = await openChat(thread(), {
      handlers: [
        http.get('/api/v1/projects/WP/members', () => HttpResponse.json(projectMembers)),
        // 고른 프로젝트 AI 가 대화 멤버가 아니어도 <@id> 로 나가는지 본다(후보만 보이고 엉뚱한 값이 나가는 회귀 방지).
        http.post(`/api/v1/chat/threads/${THREAD_ID}/messages`, async ({ request }) => {
          const payload = (await request.json()) as { body: string }
          sent.push(payload.body)
          return HttpResponse.json(
            createChatMessage({ id: 1002, threadId: THREAD_ID, authorId: ME_ID, authorName: '테스트 사용자', body: payload.body }),
            { status: 201 },
          )
        }),
      ],
    })
    await user.type(screen.getByTestId('chat-composer-input'), '@')

    expect(await screen.findByTestId('chat-mention-option-50')).toBeInTheDocument()
    // 스레드 참여 AI 는 그대로 후보다.
    expect(screen.getByTestId('chat-mention-option-99')).toBeInTheDocument()
    expect(screen.queryByTestId('chat-mention-option-51')).not.toBeInTheDocument()
    expect(screen.queryByTestId('chat-mention-option-2')).not.toBeInTheDocument()

    await user.click(screen.getByTestId('chat-mention-option-50'))
    await user.click(screen.getByTestId('chat-composer-submit'))
    await waitFor(() => expect(sent).toHaveLength(1))
    expect(sent[0]).toContain('<@50>')
  })
})

describe('메시지 목록 조회 실패 (WP-3064)', () => {
  // 목록이 데이터 없이 실패하면 빈 대화가 아니라 실패 안내 + 다시 시도다.
  test.each([['500', () => HttpResponse.json({}, { status: 500 })], ['연결 끊김', () => HttpResponse.error()]])(
    '메시지 목록이 %s 이면 「메시지를 불러오지 못했습니다」와 다시 시도를 보인다',
    async (_n, reply) => {
      await openChat(thread(), { handlers: [http.get(`/api/v1/chat/threads/${THREAD_ID}/messages`, reply)] })
      const error = await screen.findByTestId('issue-chat-messages-error')
      expect(error).toHaveTextContent('메시지를 불러오지 못했습니다')
      expect(screen.getByTestId('issue-chat-messages-error-retry')).toBeInTheDocument()
      expect(screen.queryByTestId('chat-empty')).not.toBeInTheDocument()
      expect(screen.queryByTestId('chat-message-100')).not.toBeInTheDocument()
    },
  )

  // 정상 빈 목록은 기존 빈 안내를 그대로 쓴다(실패 안내로 바뀌지 않는다).
  test('목록이 정상적으로 비면 실패 안내 없이 빈 대화 안내가 나온다', async () => {
    await openChat(thread({ recentMessages: [] }))
    expect(await screen.findByTestId('chat-empty')).toHaveTextContent('아직 대화가 없습니다. 첫 메시지를 남겨보세요.')
    expect(screen.queryByTestId('issue-chat-messages-error')).not.toBeInTheDocument()
  })

  // 다시 시도로 부르는 중(pending)에도 안내가 남아야 한다 — isError 로만 그리면 누르는 순간 안내가 번쩍 사라졌다(WP-881).
  test('다시 시도가 성공하기 전까지 실패 안내가 남고, 성공하면 빈 대화 안내로 바뀐다', async () => {
    let calls = 0
    const second = gate()
    const handler = http.get(`/api/v1/chat/threads/${THREAD_ID}/messages`, async () => {
      calls += 1
      if (calls === 1) return HttpResponse.json({}, { status: 500 })
      // 둘째 응답을 붙잡아 다시 부르는 중의 안내 유지를 본 뒤 풀면 정상 빈 목록이다.
      await second.promise
      return HttpResponse.json({ items: [], nextCursor: null, hasMore: false })
    })
    const { user } = await openChat(thread(), { handlers: [handler] })
    try {
      await clickRetryAndExpectErrorKept(user, 'issue-chat-messages-error', () => calls)
    } finally {
      second.release()
    }
    expect(await screen.findByTestId('chat-empty')).toBeInTheDocument()
    expect(screen.queryByTestId('issue-chat-messages-error')).not.toBeInTheDocument()
  })

  // 실패한 채로 글을 보내도 onMutate 가 합성 1페이지 캐시를 만들지 않아(WP-3064) 안내가 남고, 보낸 글 하나짜리 목록이 되지 않는다.
  test('실패한 채로 글을 보내도 실패 안내가 남고 보낸 글 하나짜리 목록이 되지 않는다', async () => {
    const saved = createChatMessage({ id: 1001, threadId: THREAD_ID, authorId: ME_ID, body: '보냄' })
    let gets = 0
    const { user } = await openChat(thread(), {
      handlers: [
        http.get(`/api/v1/chat/threads/${THREAD_ID}/messages`, () => {
          gets += 1
          return HttpResponse.json({}, { status: 500 })
        }),
        http.post(`/api/v1/chat/threads/${THREAD_ID}/messages`, () => HttpResponse.json(saved, { status: 201 })),
      ],
    })
    await screen.findByTestId('issue-chat-messages-error')
    const getsBeforeSend = gets
    await user.type(screen.getByTestId('chat-composer-input'), '보냄')
    await user.click(screen.getByTestId('chat-composer-submit'))
    // 안내 존재만 기다리면 이미 떠 있는 안내로 곧바로 통과한다 — 전송 완료 뒤 무효화 재조회(GET 이 한 번 더)가
    // 실제로 일어날 때까지 기다린 뒤, 실패 안내가 그대로이고 보낸 행이 합성 캐시에도 없는지를 단언한다.
    await waitFor(() => expect(gets).toBeGreaterThan(getsBeforeSend))
    expect(screen.getByTestId('issue-chat-messages-error')).toBeInTheDocument()
    expect(screen.queryByTestId('chat-message-1001')).not.toBeInTheDocument()
  })

  // 라이브 검증에서 찾은 갈래(WP-3064) — 목록이 실패한 뒤 보낸 글이 성공하면 서버가 같은 글을 SSE 로 되돌려 주고,
  // 그 프레임이 스레드 캐시의 recentMessages 를 갱신한다. 갱신된 시드가 messages 쿼리의 placeholder 로 다시
  // 제공되는데, 실패한 쿼리에는 useChatMessages 가 시드를 막아야(오류 뒤 시드 막기) 실패 안내가 남는다.
  test('실패 뒤 SSE 가 스레드 시드를 갱신해도 실패 안내가 남고 보낸 글 하나짜리 목록이 되지 않는다', async () => {
    const events = controllableEvents()
    const saved = createChatMessage({ id: 1001, threadId: THREAD_ID, authorId: ME_ID, body: '보냄' })
    let gets = 0
    const { user } = await openChat(thread(), {
      handlers: [
        events.handler,
        http.get(`/api/v1/chat/threads/${THREAD_ID}/messages`, () => {
          gets += 1
          return HttpResponse.json({}, { status: 500 })
        }),
        http.post(`/api/v1/chat/threads/${THREAD_ID}/messages`, () => HttpResponse.json(saved, { status: 201 })),
        http.post(`/api/v1/chat/threads/${THREAD_ID}/read`, () => new HttpResponse(null, { status: 204 })),
      ],
    })
    await screen.findByTestId('issue-chat-messages-error')
    const getsBeforeSend = gets
    await user.type(screen.getByTestId('chat-composer-input'), '보냄')
    await user.click(screen.getByTestId('chat-composer-submit'))
    await waitFor(() => expect(gets).toBeGreaterThan(getsBeforeSend))
    // 보낸 글을 서버가 SSE 로 되돌려 준다 — 스레드 캐시의 recentMessages 가 이 메시지로 갱신된다.
    await events.push(`event: chat.message.created\ndata: ${JSON.stringify(saved)}\n\n`)
    // 같은 스트림 뒤의 typing 프레임이 화면에 붙으면 앞 created 프레임도 처리됐다(프레임은 순서대로 처리된다).
    await events.push(
      `event: chat.thread.typing\ndata: ${JSON.stringify({ threadId: THREAD_ID, userId: 99, name: 'AI Agent' })}\n\n`,
    )
    await screen.findByTestId('chat-typing')
    expect(screen.getByTestId('issue-chat-messages-error')).toBeInTheDocument()
    expect(screen.queryByTestId('chat-message-1001')).not.toBeInTheDocument()
  })

  // WP-3064 리뷰: 시드는 placeholder 로 보여야 목록 응답 전에도 메시지가 보이고, 목록 GET 은 그대로 나가
  // 실패하면 시드를 걷고 실패 안내가 선다(initialData 로 넣으면 쿼리가 「데이터 있음」이 되어 GET 이 나가지 않는다).
  test('목록 응답을 붙잡아도 스레드 시드가 먼저 보이고, 실패하면 시드를 걷고 실패 안내가 선다', async () => {
    const seeded = createChatMessage({ id: 300, threadId: THREAD_ID, body: '시드 메시지' })
    const held = gate()
    await openChat(thread({ recentMessages: [seeded] }), {
      handlers: [
        http.get(`/api/v1/chat/threads/${THREAD_ID}/messages`, async () => {
          await held.promise
          return HttpResponse.json({}, { status: 500 })
        }),
      ],
    })
    // 목록 응답을 붙잡아 둔 사이에도 스레드 시드 메시지가 화면에 있다(빈 페이지 시드도 같은 방식).
    expect(await screen.findByTestId('chat-message-300')).toBeInTheDocument()
    held.release()
    // 목록이 실패하면 시드를 걷고 실패 안내 + 다시 시도가 선다 — 시드가 실패 판정을 덮지 않는다.
    expect(await screen.findByTestId('issue-chat-messages-error')).toBeInTheDocument()
    expect(screen.queryByTestId('chat-message-300')).not.toBeInTheDocument()
    expect(screen.queryByTestId('chat-empty')).not.toBeInTheDocument()
  })

  // WP-3064 리뷰: 실패한 채로 보낸 글은 합성 행이 막혀 목록에 남지 않고 성공 토스트도 없다 —
  // 보낸 사실만 안내로 남기고, 목록을 다시 받으면 안내가 없어진다.
  test('실패 중 보낸 글은 「보냈지만 목록을 새로 받지 못했습니다」 안내로 남고, 목록이 살아나면 없어진다', async () => {
    const saved = createChatMessage({ id: 1001, threadId: THREAD_ID, authorId: ME_ID, body: '보냄' })
    let listOk = false
    const { user } = await openChat(thread(), {
      handlers: [
        http.get(`/api/v1/chat/threads/${THREAD_ID}/messages`, () =>
          listOk
            ? HttpResponse.json({ items: [saved], nextCursor: null, hasMore: false })
            : HttpResponse.json({}, { status: 500 }),
        ),
        http.post(`/api/v1/chat/threads/${THREAD_ID}/messages`, () => HttpResponse.json(saved, { status: 201 })),
      ],
    })
    await screen.findByTestId('issue-chat-messages-error')
    await user.type(screen.getByTestId('chat-composer-input'), '보냄')
    await user.click(screen.getByTestId('chat-composer-submit'))
    // 전송은 성공했지만 목록은 실패한 채라 보낸 행 대신 안내가 남는다.
    expect(await screen.findByTestId('chat-send-unconfirmed')).toBeInTheDocument()
    expect(screen.getByTestId('chat-send-unconfirmed')).toHaveTextContent(
      '보냈지만 목록을 새로 받지 못했습니다',
    )
    expect(screen.getByTestId('issue-chat-messages-error')).toBeInTheDocument()
    expect(screen.queryByTestId('chat-message-1001')).not.toBeInTheDocument()

    // 목록을 다시 받으면 안내는 없어지고 보낸 글이 목록에서 보인다.
    listOk = true
    await user.click(screen.getByTestId('issue-chat-messages-error-retry'))
    expect(await screen.findByTestId('chat-message-1001')).toBeInTheDocument()
    await waitFor(() => expect(screen.queryByTestId('chat-send-unconfirmed')).not.toBeInTheDocument())
  })
})
