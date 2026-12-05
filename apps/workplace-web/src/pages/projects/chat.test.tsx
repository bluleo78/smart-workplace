// 이슈 채팅 드로워(Phase 6d·#208·#289·#338·WP-213·WP-365) — 페이지 테스트(WP-980).
// AGENT 메시지 표식, 이전 메시지 더 보기(커서 요청), 변경 없는 저장의 PATCH 생략, 날짜 구분선(KST), canPost=false 안내는
// 브라우저 없이 판정되므로 e2e/pages/projects/chat.spec.ts 에서 옮겼다.
// WP-2431: 입력 중 typing 송신(3초 throttle)·전송 실패(500) 토스트·입력 보존·재시도도 여기로 옮겼다.
// WP-1492: 멘션 후보에 대화에 없는 프로젝트 AI 를 넣는 배선도 여기서 지킨다(남의 비서·비참여 사람은 빠진다).
// 그 spec 에는 작성 흐름 배선(@wiring)·에디터 입력·멘션·포커스·수정 저장(@input)·말풍선 배치·스크롤(@layout)이 남는다.
import { screen, waitFor, within } from '@testing-library/react'
import { http, HttpResponse, type RequestHandler } from 'msw'
import { describe, expect, test, vi } from 'vitest'

import { issueChatHandlers, recordRequests } from '@/test/kits/projects/issueDetailStubs'
import { openIssueDetail } from '@/test/kits/projects/openIssueDetail'
import { settleAbsence } from '@/test/nextFrames'
import { PAGE_LOAD_TIMEOUT } from '@/test/renderPage'
import type { ChatMessageResponse, ChatThreadResponse } from '@/types/chat'

import { createChatMember, createChatMessage, createChatThread } from '../../../e2e/factories/chat.factory'
import { createIssue, createIssueDetail } from '../../../e2e/factories/issue.factory'
import { createAgentMember, createMember } from '../../../e2e/factories/project.factory'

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
})

describe('입력 송신·전송 실패 (WP-2431, E2E 에서 이관)', () => {
  // #37 — 입력 중 typing 송신: 본문이 바뀌면 POST /typing, 3초 안에는 다시 보내지 않는다(throttle).
  // throttle 은 Date.now 차이로 판정하므로 Date.now 만 오프셋으로 앞당긴다(실시간 3초를 기다리지 않고 결정적으로).
  test('입력하면 typing 을 한 번 보내고, 3초 안에 더 입력해도 보내지 않으며, 3초가 지난 뒤 입력하면 다시 보낸다', async () => {
    const requests = recordRequests()
    const { user } = await openChat(thread())
    const input = screen.getByTestId('chat-composer-input')
    const typingPath = `/api/v1/chat/threads/${THREAD_ID}/typing`
    const realNow = Date.now.bind(Date)
    let offset = 0
    const spy = vi.spyOn(Date, 'now').mockImplementation(() => realNow() + offset)
    try {
      await user.type(input, '타이핑')
      await waitFor(() => expect(requests.count('POST', typingPath)).toBe(1))
      offset = 2900 // 아직 3초 안
      await user.type(input, ' 계속')
      // typing POST 는 MSW 로 비동기로 나가므로, 잘못 나간 두 번째 요청이 기록될 틈을 준 뒤 부재를 본다.
      await settleAbsence()
      expect(requests.count('POST', typingPath)).toBe(1)
      offset = 3100 // 3초 경과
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
