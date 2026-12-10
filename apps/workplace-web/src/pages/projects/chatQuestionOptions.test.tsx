// 이슈 챗 AI 질문 「빠른 답변」 선택지(WP-1569) — 페이지 테스트.
// 열린 질문(질문한 AI 가 INPUT_REQUIRED, 그 AI 의 마지막 질문)에만 선택지가 보이고, 누르면 그 문구가 답으로 바로 전송된다.
// 서버가 뒤늦게 뽑은 선택지는 chat.message.options SSE 프레임으로 오면 그 질문 아래에 나타난다.
// 이슈 상세 화면을 renderIssueDetailScreen 으로 띄우고 채팅 드로워를 연다(chatRealtime.test.tsx 와 같은 방식).
// E2E 에서 옮김 — e2e/pages/projects/chat-question.spec.ts (질문 표시 상태·작성창 안내, 맨 아래 describe). E2E 에 남는 것은 좌표(@layout) 뿐이다.
import { screen, waitFor, within } from '@testing-library/react'
import { http, HttpResponse } from 'msw'
import { describe, expect, test } from 'vitest'

import { controllableEvents, resourceChangedFrame } from '@/test/kits/projects/issueDetailEvents'
import { renderIssueDetailScreen } from '@/test/kits/projects/issueDetailScreen'
import { issueDetailHandlers } from '@/test/kits/projects/issueDetailStubs'
import { appEventStream, SCREEN_LOAD_TIMEOUT } from '@/test/kits/projects/routeScreen'
import type { ChatMessageResponse, ChatThreadResponse } from '@/types/chat'

import { createAgentWork } from '../../../e2e/factories/agentWork.factory'
import { createChatMember, createChatMessage, createChatThread } from '../../../e2e/factories/chat.factory'
import { createIssue, createIssueDetail } from '../../../e2e/factories/issue.factory'
import { createMember } from '../../../e2e/factories/project.factory'

const KEY = 'WP'
const THREAD_ID = 100
const ME_ID = 1
const AI_ID = 50
const OPTIONS = ['A안으로 진행', 'B안으로 진행', '보류']

/** 질문한 AI(50)의 글 — question 이면 질문 글, options 는 답 선택지. */
const ai = (id: number, createdAt: string, body: string, extra: Partial<ChatMessageResponse> = {}) =>
  createChatMessage({ id, threadId: THREAD_ID, authorId: AI_ID, authorName: '코드 봇', authorKind: 'AGENT', body, createdAt, ...extra })

/**
 * 이슈 상세(질문한 AI 가 답변 대기) + 채팅 스레드 + 열린 SSE. 보낸 글은 posted 에 모은다.
 * @param seed 시드 메시지 @param canPost false 면 쓸 수 없는 사용자
 */
function setup(seed: ChatMessageResponse[], canPost = true) {
  const events = controllableEvents()
  const posted: unknown[] = []
  const thread = createChatThread({
    threadId: THREAD_ID,
    issueId: 1,
    members: [createChatMember({ userId: ME_ID, username: 'testuser', name: '테스트 사용자' })],
    recentMessages: seed,
    canPost,
  })
  const detail = createIssueDetail({
    summary: createIssue({
      id: 1,
      number: 1,
      title: '빠른 답변 테스트',
      agentWork: [createAgentWork({ worker: { id: AI_ID, username: 'codebot', name: '코드 봇', kind: 'AGENT' }, state: 'INPUT_REQUIRED' })],
    }),
  })
  const handlers = issueDetailHandlers({
    key: KEY,
    detail,
    extra: [
      events.handler,
      http.get(`/api/v1/projects/${KEY}/issues/1/chat/thread`, () => HttpResponse.json(thread)),
      http.get(`/api/v1/chat/threads/${THREAD_ID}/messages`, () => HttpResponse.json({ items: seed, nextCursor: null, hasMore: false })),
      http.post(`/api/v1/chat/threads/${THREAD_ID}/messages`, async ({ request }) => {
        const body = (await request.json()) as { body: string }
        posted.push(body)
        return HttpResponse.json(
          createChatMessage({ id: 900 + posted.length, threadId: THREAD_ID, authorId: ME_ID, authorName: '테스트 사용자', body: body.body }),
        )
      }),
      http.post(`/api/v1/chat/threads/${THREAD_ID}/read`, () => new HttpResponse(null, { status: 204 })),
    ],
  })
  return { handlers, events, posted }
}

/** 이슈 상세를 띄우고 채팅 드로워를 연 뒤 시드 본문이 보일 때까지 기다린다. */
async function openChat(handlers: ReturnType<typeof setup>['handlers'], waitText: string) {
  const view = renderIssueDetailScreen(`/projects/${KEY}/issues/1`, { handlers, extra: appEventStream(ME_ID) })
  await view.user.click(await screen.findByTestId('issue-chat-open', {}, { timeout: SCREEN_LOAD_TIMEOUT }))
  expect(await screen.findByText(waitText)).toBeInTheDocument()
  return view
}

describe('이슈 챗 질문 빠른 답변 (WP-1569)', () => {
  test('열린 질문에만 선택지가 보이고, 같은 AI 의 이전(답변된) 질문엔 없다 — 누르면 그 문구로 한 번만 전송된다', async () => {
    const { handlers, posted } = setup([
      ai(101, '2026-10-14T01:00:00Z', '이전 질문이에요', { question: true, options: ['예전 1', '예전 2'] }),
      ai(102, '2026-10-14T01:04:00Z', '어느 쪽으로 갈까요?', { question: true, options: OPTIONS }),
    ])
    const { user } = await openChat(handlers, '어느 쪽으로 갈까요?')

    // 이전 질문(답변됨)엔 선택지가 없다.
    expect(within(screen.getByTestId('chat-message-101')).queryByTestId('chat-question-options')).not.toBeInTheDocument()
    const list = within(screen.getByTestId('chat-message-102')).getByTestId('chat-question-options')
    expect(list).toHaveAccessibleName('빠른 답변')
    const items = within(list).getAllByTestId('chat-question-option')
    expect(items.map((b) => b.textContent)).toEqual(OPTIONS)

    await user.click(items[1])
    await waitFor(() => expect(posted).toEqual([{ body: 'B안으로 진행' }]))
    // 보낸 뒤 이슈(작업 상태)를 다시 받기 전까지 질문이 열려 있어도 같은 질문엔 다시 보낼 수 없다.
    for (const b of within(screen.getByTestId('chat-message-102')).getAllByTestId('chat-question-option')) expect(b).toBeDisabled()
    // 보낸 답이 내 글로 목록에 들어온다(서버 응답 id 901).
    expect(await screen.findByTestId('chat-message-body-901')).toHaveTextContent('B안으로 진행')
    expect(posted).toHaveLength(1)
  })

  // 개수(2~4개)는 서버가 보장하므로 화면은 비었는지만 본다 — 빈 배열이면 칩이 없다.
  test('선택지가 빈 배열이면 칩이 없다', async () => {
    const { handlers } = setup([ai(102, '2026-10-14T01:04:00Z', '이대로 할까요?', { question: true, options: [] })])
    await openChat(handlers, '이대로 할까요?')
    expect(screen.queryByTestId('chat-question-options')).not.toBeInTheDocument()
  })

  test('쓸 수 없는 사용자(canPost false)에게는 선택지가 비활성이다', async () => {
    const { handlers, posted } = setup([ai(102, '2026-10-14T01:04:00Z', '어느 쪽으로 갈까요?', { question: true, options: OPTIONS })], false)
    await openChat(handlers, '어느 쪽으로 갈까요?')
    const items = screen.getAllByTestId('chat-question-option')
    expect(items).toHaveLength(3)
    for (const b of items) expect(b).toBeDisabled()
    expect(posted).toHaveLength(0)
  })

  test('chat.message.options 프레임이 오면 선택지 없던 열린 질문 아래에 칩이 나타난다', async () => {
    const { handlers, events } = setup([ai(102, '2026-10-14T01:04:00Z', '어느 쪽으로 갈까요?', { question: true, options: null })])
    await openChat(handlers, '어느 쪽으로 갈까요?')
    expect(screen.queryByTestId('chat-question-options')).not.toBeInTheDocument()

    await events.push(`event: chat.message.options\ndata: ${JSON.stringify({ threadId: THREAD_ID, messageId: 102, options: ['A안', 'B안'] })}\n\n`)
    const list = await screen.findByTestId('chat-question-options')
    expect(within(list).getAllByTestId('chat-question-option').map((b) => b.textContent)).toEqual(['A안', 'B안'])
    // 본문은 그대로다(chat.message.updated 처럼 덮어쓰지 않는다).
    expect(screen.getByTestId('chat-message-body-102')).toHaveTextContent('어느 쪽으로 갈까요?')
  })
})

// ── 질문 표시 상태·작성창 안내 — E2E chat-question.spec.ts 에서 옮김 ──────────────────────────────

/** E2E 시드와 같은 5개 메시지 — 102(번호 목록 3줄 질문, 답변됨), 105(열린 질문). */
const DISPLAY_SEED = [
  ai(101, '2026-10-14T01:00:00Z', '작업을 시작합니다.'),
  ai(102, '2026-10-14T01:01:00Z', '확인이 필요합니다.\n\n1. 첫째 항목\n2. 둘째 항목\n3. 셋째 항목', { question: true }),
  createChatMessage({ id: 103, threadId: THREAD_ID, authorId: ME_ID, authorName: '테스트 사용자', body: '2번으로 가주세요', createdAt: '2026-10-14T01:02:00Z' }),
  ai(104, '2026-10-14T01:03:00Z', '알겠습니다. 진행합니다.'),
  ai(105, '2026-10-14T01:04:00Z', '배포 전에 확인할 게 있어요. 계속할까요?', { question: true }),
]

const KODI = { id: 77, username: 'kodi', name: '코디', kind: 'AGENT' as const }
const HINT = '코디에게 메시지 (Shift+Enter 로 줄바꿈)'
const HINT_NOTE = '담당 AI 코디 · 멘션 없이도 답합니다'

/**
 * 질문 표시 시나리오 공용 — 질문한 AI(50)의 작업 상태·스레드의 외부 실행 AI 를 테스트가 바꾸고 이슈·스레드 재조회로 반영한다.
 * workRef.fail 이면 이슈 상세가 500 이다(다시 받기 실패).
 */
function setupDisplay(opts: { externalAgent?: ChatThreadResponse['externalAgent']; state?: 'INPUT_REQUIRED' | 'WORKING'; updatedAt?: string } = {}) {
  const events = controllableEvents()
  const messages = DISPLAY_SEED
  const workRef = { state: opts.state ?? ('INPUT_REQUIRED' as 'INPUT_REQUIRED' | 'WORKING'), updatedAt: opts.updatedAt, fail: false }
  const agentRef = { current: opts.externalAgent ?? null }
  const detailNow = () =>
    createIssueDetail({
      summary: createIssue({
        id: 1,
        number: 1,
        title: '질문 표시 테스트',
        agentWork: [
          createAgentWork({
            worker: { id: AI_ID, username: 'codebot', name: '코드 봇', kind: 'AGENT' },
            state: workRef.state,
            ...(workRef.updatedAt && { updatedAt: workRef.updatedAt }),
          }),
        ],
      }),
    })
  const thread = createChatThread({
    threadId: THREAD_ID,
    issueId: 1,
    members: [createChatMember({ userId: ME_ID, username: 'testuser', name: '테스트 사용자' })],
    recentMessages: messages,
  })
  const handlers = issueDetailHandlers({
    key: KEY,
    members: [
      createMember({ userId: ME_ID, username: 'testuser', name: '테스트 사용자', role: 'OWNER' }),
      createMember({ userId: KODI.id, username: KODI.username, name: KODI.name, role: 'MEMBER' }),
    ],
    extra: [
      events.handler,
      // 이슈 상세는 상태를 가진 응답 — 실패 모드면 500(extra 가 기본보다 먼저다).
      http.get('/api/v1/projects/WP/issues/1', () => (workRef.fail ? HttpResponse.json({}, { status: 500 }) : HttpResponse.json(detailNow()))),
      http.get('/api/v1/projects/WP/issues/1/chat/thread', () => HttpResponse.json({ ...thread, externalAgent: agentRef.current })),
      http.get(`/api/v1/chat/threads/${THREAD_ID}/messages`, () => HttpResponse.json({ items: messages, nextCursor: null, hasMore: false })),
      http.post(`/api/v1/chat/threads/${THREAD_ID}/read`, () => new HttpResponse(null, { status: 204 })),
      // 담당자 증분 PATCH — 성공하면 서버가 다음 스레드 응답에서 externalAgent 를 null 로 돌려준다.
      http.patch('/api/v1/projects/WP/issues/1/assignees', () => {
        agentRef.current = null
        return HttpResponse.json({})
      }),
    ],
  })
  return { handlers, events, workRef, agentRef }
}

const chatFrame = (msg: unknown) => `event: chat.message.created\ndata: ${JSON.stringify(msg)}\n\n`
const questionTag = (id: number) => screen.getByTestId(`chat-message-question-${id}`)
const messageRow = (id: number) => document.querySelector(`[data-message-id="${id}"]`)!
const composerLine = () => screen.getByTestId('chat-composer').querySelector('.ProseMirror p.is-editor-empty')

describe('이슈 챗 질문 표시 상태 (E2E 에서 옮김)', () => {
  test('열린 질문은 「질문」 태그(open), 답이 달린 질문은 「질문 ✓ 답변됨」(answered), 질문 아닌 글에는 태그가 없다', async () => {
    const { handlers } = setupDisplay()
    await openChat(handlers, '배포 전에 확인할 게 있어요. 계속할까요?')
    expect(questionTag(105)).toHaveTextContent(/^질문$/)
    expect(messageRow(105)).toHaveAttribute('data-question', 'open')
    expect(questionTag(102)).toHaveTextContent('질문 ✓ 답변됨')
    expect(messageRow(102)).toHaveAttribute('data-question', 'answered')
    expect(screen.queryByTestId('chat-message-question-101')).not.toBeInTheDocument()
    expect(messageRow(101)).not.toHaveAttribute('data-question')
  })

  test('사람 답으로 AI 가 작업 중으로 돌아오면(이슈 변경 알림 → 재조회) 열린 질문이 답변됨으로 바뀐다', async () => {
    const { handlers, events, workRef } = setupDisplay()
    await openChat(handlers, '배포 전에 확인할 게 있어요. 계속할까요?')
    expect(questionTag(105)).toHaveTextContent(/^질문$/)

    workRef.state = 'WORKING'
    await events.push(
      chatFrame(createChatMessage({ id: 106, threadId: THREAD_ID, authorId: 7, authorName: '다른 사용자', authorKind: 'HUMAN', body: '네, 계속하세요', question: false, createdAt: '2026-10-14T01:05:00Z' })) +
        resourceChangedFrame({ resource: 'issue', op: 'updated', projectKey: KEY, issueNumber: 1 }),
    )
    await waitFor(() => expect(questionTag(105)).toHaveTextContent('질문 ✓ 답변됨'))
    expect(messageRow(105)).toHaveAttribute('data-question', 'answered')
  })

  test('SSE 로 온 새 질문은 오자마자 열린 질문으로 강조된다', async () => {
    const { handlers, events } = setupDisplay()
    await openChat(handlers, '배포 전에 확인할 게 있어요. 계속할까요?')
    await events.push(chatFrame(ai(107, '2026-10-14T01:06:00Z', '하나 더 여쭙니다.', { question: true })))
    expect(await screen.findByTestId('chat-message-question-107')).toHaveTextContent(/^질문$/)
    expect(messageRow(107)).toHaveAttribute('data-question', 'open')
  })

  // WP-391: 질문 글이 먼저 오고 이슈(작업 상태)는 그 뒤 다시 받는다 — 그 사이 작업 상태가 질문 전(WORKING)이어도 답변됨으로 깜빡이지 않는다.
  test('작업 상태가 아직 질문 전 값이면 새 질문은 답변됨으로 깜빡이지 않고 열린 질문이다', async () => {
    const { handlers, events } = setupDisplay({ state: 'WORKING', updatedAt: '2026-10-14T01:05:30Z' })
    await openChat(handlers, '배포 전에 확인할 게 있어요. 계속할까요?')
    expect(messageRow(105)).toHaveAttribute('data-question', 'answered')
    await events.push(chatFrame(ai(107, '2026-10-14T01:06:00Z', '하나 더 여쭙니다.', { question: true })))
    expect(await screen.findByTestId('chat-message-107')).toBeInTheDocument()
    expect(messageRow(107)).toHaveAttribute('data-question', 'open')
    expect(questionTag(107)).toHaveTextContent(/^질문$/)
  })

  // WP-391: 이슈 리페치가 실패하면 옛 데이터(답변 대기)를 들고 있다 — 열림·답변됨 어느 쪽도 단정하지 않는다.
  test('이슈를 다시 받지 못하면 질문을 무채색 「질문」(unknown)으로 두고 주황 강조를 하지 않는다', async () => {
    const { handlers, events, workRef } = setupDisplay()
    await openChat(handlers, '배포 전에 확인할 게 있어요. 계속할까요?')
    expect(messageRow(105)).toHaveAttribute('data-question', 'open')

    workRef.fail = true
    await events.push(resourceChangedFrame({ resource: 'issue', op: 'updated', projectKey: KEY, issueNumber: 1 }))
    await waitFor(() => expect(messageRow(105)).toHaveAttribute('data-question', 'unknown'))
    expect(questionTag(105)).toHaveTextContent(/^질문$/)
    expect(messageRow(105)).not.toHaveClass('bg-caution-subtle')
    // 앞선 질문(102)은 같은 AI 의 뒤 질문이 있어 이슈 정보와 상관없이 답변됨이다.
    expect(questionTag(102)).toHaveTextContent('질문 ✓ 답변됨')
  })
})

describe('이슈 챗 작성창 안내 (E2E 에서 옮김)', () => {
  test('담당자를 바꿔 스레드가 다시 오면 열린 작성창 안내도 바뀐다', async () => {
    const { handlers } = setupDisplay({ externalAgent: KODI })
    const { user } = await openChat(handlers, '배포 전에 확인할 게 있어요. 계속할까요?')
    expect(composerLine()).toHaveAttribute('data-placeholder', HINT)
    expect(screen.getByTestId('chat-implicit-agent-hint')).toHaveTextContent(HINT_NOTE)

    // 드로워는 모달이라 닫고 상세의 담당자 선택기에서 사람 한 명으로 바꾼 뒤 다시 연다 — 변경 성공이 스레드 캐시를 무효화해 새 응답(externalAgent=null)을 받아야 한다.
    await user.keyboard('{Escape}')
    await waitFor(() => expect(screen.queryByTestId('issue-chat-drawer')).not.toBeInTheDocument())
    await user.click(screen.getByTestId('assignee-picker-trigger'))
    await user.click(await screen.findByTestId(`assignee-option-${ME_ID}`))
    await user.keyboard('{Escape}')
    expect(await screen.findByText('담당자를 저장했습니다')).toBeInTheDocument()

    await user.click(screen.getByTestId('issue-chat-open'))
    await waitFor(() => expect(composerLine()).not.toHaveAttribute('data-placeholder', expect.stringMatching(/에게 메시지/)))
    expect(screen.queryByTestId('chat-implicit-agent-hint')).not.toBeInTheDocument()
  })

  test('열려 있는 작성창은 다시 만들어지지 않고도 스레드 응답이 바뀌면 안내가 바뀐다', async () => {
    const { handlers, events, agentRef } = setupDisplay({ externalAgent: KODI })
    await openChat(handlers, '배포 전에 확인할 게 있어요. 계속할까요?')
    expect(composerLine()).toHaveAttribute('data-placeholder', HINT)
    expect(screen.getByTestId('chat-implicit-agent-hint')).toHaveTextContent(HINT_NOTE)

    // 에디터가 다시 만들어지지 않았음을 증명할 표식 — DOM 요소가 바뀌면 사라진다.
    const editor = screen.getByTestId('chat-composer').querySelector('.ProseMirror')!
    editor.setAttribute('data-mounted', 'same')

    // 서버가 이슈 챗 스레드 변경을 알리는 경로(resource.changed 'chat-thread' → 스레드 쿼리 무효화) — 이번엔 externalAgent=null. 드로워는 닫지 않는다.
    agentRef.current = null
    await events.push(resourceChangedFrame({ resource: 'chat-thread', op: 'updated', projectKey: KEY, issueNumber: 1 }))
    await waitFor(() => expect(composerLine()).toHaveAttribute('data-placeholder', '메시지 입력 (Shift+Enter 로 줄바꿈)'))
    expect(screen.queryByTestId('chat-implicit-agent-hint')).not.toBeInTheDocument()
    expect(screen.getByTestId('chat-composer').querySelector('.ProseMirror')).toHaveAttribute('data-mounted', 'same')
  })
})
