// 채널 메시지 목록(메시지 행·반응·반응자·스레드·링크 미리보기·삭제 되돌리기·첨부 뷰어) — 화면 테스트(WP-966, WP-995).
// 서식/마크다운/멘션 칩 렌더·그룹 시작·미읽음 구분선 순서·반응 추가/취소/연타·반응자 다이얼로그 닫힘·스레드 미읽음 점과 읽음 처리·
// 빈 스레드 문구·링크 자동 변환/미리보기 지우기 실패 복원/SSE 미리보기·삭제 실행 취소·첨부 뷰어의 ✨ 숨김/삭제된 링크/낡은 열림 표식은
// 브라우저 없이 판정되므로 e2e/pages/chat/{chat,chat-formatting,messaging-message-body,messaging-link-preview,messaging-phase4,
// messaging-phase5,messaging-reactors,messaging-thread-unread,chat-attachment-viewer}.spec.ts 에서 옮겼다.
// 그 spec 들에는 호버로만 보이는 툴바·카드(@input), 말풍선 배치·넘침(@layout), 에디터에 글자를 치는 흐름(@input),
// PDF 렌더·다운로드·새로고침(@platform)이 남는다.
// 채팅 라우트만 renderScreen 으로 띄운다(testkit-b5).
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react'
import { http, type HttpHandler, HttpResponse } from 'msw'
import { afterEach, beforeEach, describe, expect, onTestFinished, test, vi } from 'vitest'

import { SendToChatHost } from '@/components/share/SendToChatHost'
import { messagingKeys } from '@/hooks/queries/messagingKeys'
import { UNDO_DELETE_DELAY_MS } from '@/lib/deleteWithUndo'
import { closeSendToChat } from '@/lib/sendToChat'
import { API, chatEvents, ME_ID, renderChat } from '@/test/kits/chat/testkit-b5'
import { setRichText } from '@/test/kits/projects/issueDetailRef'
import { editorOf } from '@/test/kits/richEditor'
import { clickRetryAndExpectErrorKept, gate } from '@/test/loadErrorRetry'
import { renderWithProviders } from '@/test/renderWithProviders'
import type { DriveLink, LinkAvailability } from '@/types/drive'
import type { ChannelResponse, MessageAttachment, MessageResponse } from '@/types/messaging'

import { createChannel, createChannelMember, createDm, createLinkPreview, createMessage, createReaction } from '../../../e2e/factories/messaging.factory'

/** 채널 하나를 연다 — 메시지는 서버처럼 최신이 앞(DESC)으로 준다. */
function openChannel(channel: ChannelResponse, messages: MessageResponse[], opts: Omit<NonNullable<Parameters<typeof renderChat>[1]>, 'channels' | 'messages'> = {}) {
  return renderChat(`/chat/channels/${channel.id}`, { ...opts, channels: [channel], messages: { [channel.id]: messages } })
}

/** 요청 수·본문 기록 핸들러. */
function record(method: 'post' | 'delete' | 'patch', path: string, reply: () => Response = () => new HttpResponse(null, { status: 204 })) {
  const calls: unknown[] = []
  return {
    calls,
    handler: http[method](`${API}${path}`, async ({ request }) => {
      const text = await request.text()
      calls.push(text ? JSON.parse(text) : null)
      return reply()
    }),
  }
}

describe('메시지 본문', () => {
  const CHANNEL_ID = 700
  const channel = createChannel({ id: CHANNEL_ID, name: '테스트', memberCount: 2 })
  const members = { [CHANNEL_ID]: [createChannelMember({ userId: 10, name: 'bluleo78' }), createChannelMember({ userId: 99, name: 'My AI', kind: 'AGENT' })] }

  // 작성자가 바뀌면 새 그룹, AGENT 아바타엔 봇 배지 — ai-accent 토큰(#301, raw 보라 팔레트 금지).
  test('AGENT 메시지는 새 그룹을 시작하고 ai-accent 봇 배지를 단다', async () => {
    openChannel(channel, [
      createMessage({ id: 3, channelId: CHANNEL_ID, authorId: 99, authorName: 'My AI', authorKind: 'AGENT', body: '에이전트 응답', createdAt: '2026-06-06T03:03:00' }),
      createMessage({ id: 2, channelId: CHANNEL_ID, authorId: 10, authorName: 'bluleo78', body: '둘째(연속)', createdAt: '2026-06-06T03:02:00' }),
      createMessage({ id: 1, channelId: CHANNEL_ID, authorId: 10, authorName: 'bluleo78', body: '첫째', createdAt: '2026-06-06T03:00:00' }),
    ], { members })
    expect(await screen.findByTestId('message-3')).toHaveAttribute('data-group-start', 'true')
    expect(screen.getByTestId('message-2')).not.toHaveAttribute('data-group-start', 'true')
    const badge = screen.getByTestId('chat-avatar-agent-99')
    expect(badge.className).toMatch(/bg-ai-accent/)
    expect(badge.className).not.toMatch(/bg-purple-600/)
  })

  // #356: AI 메시지만 마크다운으로(제목·목록·굵게), 사람 메시지의 ##·** 는 글자 그대로.
  test('AGENT 메시지는 마크다운으로, 사람 메시지는 원문 그대로 그린다', async () => {
    openChannel(channel, [
      createMessage({ id: 51, channelId: CHANNEL_ID, authorId: 10, authorName: 'bluleo78', body: '## 사람 메시지는 ** 그대로', createdAt: '2026-06-06T03:05:00' }),
      createMessage({ id: 50, channelId: CHANNEL_ID, authorId: 99, authorName: 'My AI', authorKind: 'AGENT', body: '## 보고서 제목\n\n- 항목 하나\n- 항목 둘\n\n**중요** 강조', createdAt: '2026-06-06T03:00:00' }),
    ], { members })
    const ai = await screen.findByTestId('message-body-50')
    expect(within(ai).getByTestId('markdown-content')).toBeInTheDocument()
    expect(within(ai).getByRole('heading', { name: '보고서 제목' })).toBeInTheDocument()
    expect(within(ai).getByText('항목 하나').closest('li')).not.toBeNull()
    expect(within(ai).getByText('중요').tagName).toBe('STRONG')
    expect(ai.textContent).not.toContain('##')
    expect(ai.textContent).not.toContain('**')
    const human = screen.getByTestId('message-body-51')
    expect(within(human).queryByTestId('markdown-content')).not.toBeInTheDocument()
    expect(human).toHaveTextContent('## 사람 메시지는 ** 그대로')
  })

  // #258·#884: 멘션 칩 토큰 — 타인 메시지의 사람 칩은 bg-accent, AGENT 칩은 text-primary(raw 팔레트 금지).
  // 본인 말풍선 안 칩은 배경과 구분되는 bg-background + 끊기지 않게 whitespace-nowrap.
  test('멘션 칩은 시맨틱 토큰을 쓰고, 본인 말풍선 안 칩은 bg-background·whitespace-nowrap', async () => {
    const mentions = [
      { id: 20, username: 'peer', name: '동료', kind: 'HUMAN' as const },
      { id: 99, username: 'myai', name: 'My AI', kind: 'AGENT' as const },
    ]
    openChannel(channel, [
      createMessage({ id: 37, channelId: CHANNEL_ID, authorId: 20, authorName: '동료', body: '<@99> 확인 부탁', mentions, createdAt: '2026-06-06T03:04:00' }),
      createMessage({ id: 36, channelId: CHANNEL_ID, authorId: 1, authorName: 'me', body: '<@99> 요약해줘 <@20>', mentions, createdAt: '2026-06-06T03:03:00' }),
      createMessage({ id: 10, channelId: CHANNEL_ID, authorId: 5, authorName: '다른사람', body: '안녕 <@20> <@99>', mentions, createdAt: '2026-06-06T03:00:00' }),
    ])
    const peer = await screen.findByTestId('message-body-10')
    const human = within(peer).getByTestId('mention-chip-20')
    expect(human.className).toMatch(/bg-accent/)
    expect(human.className).toMatch(/text-accent-foreground/)
    expect(human.className).not.toMatch(/(bg|text)-blue-/)
    const agent = within(peer).getByTestId('mention-chip-99')
    expect(agent.className).toMatch(/text-primary/)
    expect(agent.className).not.toMatch(/(bg|text)-purple-/)
    const own = screen.getByTestId('message-body-36')
    for (const id of [99, 20]) {
      const chip = within(own).getByTestId(`mention-chip-${id}`)
      expect(chip.className).toMatch(/bg-background/)
      expect(chip.className).toMatch(/whitespace-nowrap/)
    }
    const peerChip = within(screen.getByTestId('message-body-37')).getByTestId('mention-chip-99')
    expect(peerChip.className).toMatch(/bg-primary\/15/)
    expect(peerChip.className).not.toMatch(/bg-background/)
  })

  // WP-101: 서식 메시지는 strong·u·del·code·목록·코드 블록으로, 예전 평문은 들여쓰기·밑줄 문자·# 를 글자 그대로(제목·기울임 아님).
  test('서식 메시지는 서식으로, 예전 평문 메시지는 예전처럼 그린다', async () => {
    openChannel(createChannel({ id: 1 }), [
      createMessage({ id: 31, channelId: 1, authorId: 1, authorName: 'me', createdAt: '2026-09-30T03:10:00Z', body: '**배포** 일정은 <u>금요일</u> ~~목요일~~ `v1.2`\n\n- 빌드\n- 검증\n\n```\nkubectl rollout status\n```' }),
      createMessage({ id: 30, channelId: 1, authorId: 20, authorName: '동료', createdAt: '2026-09-30T03:00:00Z', body: '예전 메시지\n    들여쓴 줄 a_b 2*3 #해시\n\n- 이건 목록으로 보인다\nhttps://a.com/x_(y)' }),
    ])
    const fmt = await screen.findByTestId('message-body-31')
    expect(fmt.querySelector('strong')).toHaveTextContent('배포')
    expect(fmt.querySelector('u')).toHaveTextContent('금요일')
    expect(fmt.querySelector('del')).toHaveTextContent('목요일')
    expect(fmt.querySelector('code')).toHaveTextContent('v1.2')
    expect([...fmt.querySelectorAll('ul > li')].map((li) => li.textContent)).toEqual(['빌드', '검증'])
    expect(fmt.querySelector('pre')).toHaveTextContent('kubectl rollout status')
    const legacy = screen.getByTestId('message-body-30')
    expect(legacy.textContent).toContain('예전 메시지\n    들여쓴 줄 a_b 2*3 #해시')
    expect(legacy.querySelectorAll('pre, h1, em, strong')).toHaveLength(0)
    const items = legacy.querySelectorAll('ul > li')
    expect(items).toHaveLength(1)
    expect(items[0].textContent).toMatch(/^이건 목록으로 보인다\s+https:\/\/a\.com\/x_\(y\)$/)
    expect(within(legacy).getByTestId('chat-link')).toHaveAttribute('href', 'https://a.com/x_(y)')
  })

  // 미읽음 구분선은 첫 미읽음(남이 보낸, 기준점 뒤) 메시지 바로 앞에 그린다 — 문서 순서로 2 와 3 사이.
  test('미읽음 구분선은 첫 미읽음 메시지 바로 앞에 있다', async () => {
    openChannel(createChannel({ id: 77, lastReadMessageId: 2 }), [
      createMessage({ id: 4, channelId: 77, authorId: 2, createdAt: '2026-06-01T04:00:00Z' }),
      createMessage({ id: 3, channelId: 77, authorId: 2, createdAt: '2026-06-01T03:00:00Z' }),
      createMessage({ id: 2, channelId: 77, createdAt: '2026-06-01T02:00:00Z' }),
      createMessage({ id: 1, channelId: 77, createdAt: '2026-06-01T01:00:00Z' }),
    ])
    const divider = await screen.findByTestId('unread-divider')
    const follows = (a: Element, b: Element) => Boolean(a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING)
    expect(follows(screen.getByTestId('message-2'), divider)).toBe(true)
    expect(follows(divider, screen.getByTestId('message-3'))).toBe(true)
  })
})

// WP-2550 — 긴 대화는 끝 행부터 나눠 그리되, 미읽음 경계가 있으면 그 행을 바로 찾아가야 하므로 한꺼번에 그린다.
describe('긴 대화 나눠 그리기 (WP-2550)', () => {
  /** 최신이 앞(DESC)인 n건 — 남이 보낸 메시지, id n..1. */
  const many = (channelId: number, n: number) =>
    Array.from({ length: n }, (_, i) => createMessage({ id: n - i, channelId, authorId: 2, createdAt: `2026-06-01T03:${String((n - i) % 60).padStart(2, '0')}:00Z` }))

  /** 실제 메시지 행이 읽음 감시 대상으로 등록된 순간의 행 수를 기록한다. */
  function trackReadTargets() {
    const registrations: { target: Element; rowCount: number }[] = []
    const observe = vi.spyOn(IntersectionObserver.prototype, 'observe').mockImplementation((target) => {
      if (target.hasAttribute('data-message-id')) {
        registrations.push({ target, rowCount: screen.getAllByTestId(/^message-\d+$/).length })
      }
    })
    onTestFinished(() => observe.mockRestore())
    return registrations
  }

  test('미읽음 경계가 있는 진입은 타이머 진행 없이 50행과 경계를 바로 그린다', async () => {
    openChannel(createChannel({ id: 78, lastReadMessageId: 10 }), many(78, 50))
    await screen.findByTestId('unread-divider')
    expect(screen.getAllByTestId(/^message-\d+$/)).toHaveLength(50)
  })

  test('메시지 응답 전과 최신 15행만 보이는 동안에는 읽음 감시를 등록하지 않는다', async () => {
    const id = 79
    const messages = many(id, 50)
    const response = gate()
    onTestFinished(response.release)
    const registrations = trackReadTargets()
    openChannel(createChannel({ id, lastReadMessageId: 50 }), messages, {
      handlers: [http.get(`${API}/messaging/channels/${id}/messages`, async () => {
        await response.promise
        return HttpResponse.json({ items: messages, nextCursor: null, hasMore: false })
      })],
    })

    await screen.findByTestId('message-scroll-area')
    expect(screen.queryAllByTestId(/^message-\d+$/)).toHaveLength(0)
    expect(registrations).toEqual([])

    response.release()
    const latest = await screen.findByTestId('message-50')
    expect(screen.getAllByTestId(/^message-\d+$/)).toHaveLength(15)
    expect(registrations).toEqual([])
    await waitFor(() => expect(registrations[0]).toEqual({ target: latest, rowCount: 50 }))
  })

  test('DM 상세가 늦어도 상단 캐치업은 오래된 15행부터 그리고 전체 렌더 뒤 최신 행을 감시한다', async () => {
    const id = 81
    const response = gate()
    onTestFinished(response.release)
    const registrations = trackReadTargets()
    const { queryClient } = renderChat(`/chat/dms/${id}`, {
      dms: [createDm({ id })],
      messages: { [id]: many(id, 50) },
      handlers: [http.get(`${API}/messaging/channels/${id}`, async () => {
        await response.promise
        return HttpResponse.json(createChannel({ id, kind: 'DM', lastReadMessageId: null }))
      })],
    })

    await screen.findByTestId('dm-column')
    await waitFor(() => expect(queryClient.getQueryState(messagingKeys.messages(id))?.status).toBe('success'))
    expect(screen.queryByTestId('message-50')).not.toBeInTheDocument()
    expect(registrations).toEqual([])

    response.release()
    await screen.findByTestId('catchup-card')
    expect(screen.getAllByTestId(/^message-\d+$/)).toHaveLength(15)
    expect(screen.getByTestId('message-1')).toBeInTheDocument()
    expect(screen.queryByTestId('message-50')).not.toBeInTheDocument()
    expect(registrations).toEqual([])
    const latest = await screen.findByTestId('message-50')
    await waitFor(() => expect(registrations[0]).toEqual({ target: latest, rowCount: 50 }))
  })

  test('DM 상세 첫 응답이 실패하면 메시지는 보여도 최신 행을 감시하지 않는다', async () => {
    const id = 82
    const registrations = trackReadTargets()
    const { queryClient } = renderChat(`/chat/dms/${id}`, {
      dms: [createDm({ id })],
      messages: { [id]: many(id, 1) },
      handlers: [http.get(`${API}/messaging/channels/${id}`, () => new HttpResponse(null, { status: 500 }))],
    })

    await waitFor(() => expect(queryClient.getQueryState(messagingKeys.detail(id))?.status).toBe('error'))
    expect(await screen.findByTestId('message-1')).toBeInTheDocument()
    expect(registrations).toEqual([])
  })

  // 캐치업 카드는 상단 앵커로 남기고 오래된 행부터 나눠 그린다 — 최신 행을 먼저 노출해 자동 읽음 처리되는 것도 막는다(WP-2795).
  test('캐치업 카드 진입(구분선 없음)은 오래된 15행부터 나눠 그리고 카드를 유지한다', async () => {
    openChannel(createChannel({ id: 80, lastReadMessageId: null }), many(80, 50))
    await screen.findByTestId('catchup-card')
    const firstCount = screen.getAllByTestId(/^message-\d+$/).length
    expect(firstCount).toBe(15)
    expect(screen.getByTestId('message-1')).toBeInTheDocument()
    expect(screen.getByTestId('message-15')).toBeInTheDocument()
    expect(screen.queryByTestId('message-16')).not.toBeInTheDocument()
    await waitFor(() => expect(screen.getAllByTestId(/^message-\d+$/)).toHaveLength(50))
    expect(screen.getByTestId('catchup-card')).toBeInTheDocument()
  })
})

describe('반응', () => {
  const CHANNEL_ID = 501
  const MSG_ID = 9200
  const channel = createChannel({ id: CHANNEL_ID, name: '리액션채널' })

  // 퀵셋 이모지 → POST {emoji} + 낙관적 칩(카운트 1).
  // WP-1551: 팝오버는 「이모지 선택」 대화상자, 두 줄은 이름 붙은 group, 이모지 버튼은 한국어 이름(「좋아요 반응」)으로 찾아 누른다.
  test('퀵셋 이모지를 누르면 {emoji} 를 보내고 칩이 생긴다 — 팝오버·이모지 버튼에 한국어 이름', async () => {
    const post = record('post', `/messaging/messages/${MSG_ID}/reactions`)
    const { user } = openChannel(channel, [createMessage({ id: MSG_ID, channelId: CHANNEL_ID, body: '반응해줘' })], { handlers: [post.handler] })
    await user.click(await screen.findByTestId(`message-${MSG_ID}-react`))
    const dialog = await screen.findByRole('dialog', { name: '이모지 선택' })
    const quick = within(dialog).getByRole('group', { name: '자주 쓰는 반응' })
    expect(within(dialog).getByRole('group', { name: '모든 이모지' })).toBeInTheDocument()
    // 이름 없는·글리프만 읽히는 버튼이 없다 — 46개(빠른 6 + 전체 40) 모두 한글(·숫자) 이름 + 「반응」.
    const buttons = within(dialog).getAllByRole('button')
    expect(buttons).toHaveLength(46)
    for (const b of buttons) expect(b).toHaveAccessibleName(/^[가-힣0-9 ]+ 반응$/)
    await user.click(within(quick).getByRole('button', { name: '좋아요 반응' }))
    await waitFor(() => expect(post.calls).toEqual([{ emoji: '👍' }]))
    expect(screen.getByTestId(`reaction-count-${MSG_ID}-👍`)).toHaveTextContent('1')
  })

  // WP-665: 삭제된 메시지엔 반응 추가가 없고 남은 칩도 눌리지 않는다(살아 있는 메시지엔 있다).
  test('삭제된 메시지엔 이모지 피커가 없고 남은 칩은 비활성', async () => {
    openChannel(createChannel({ id: 509 }), [
      createMessage({ id: 9251, channelId: 509, authorId: 2, body: '살아있는 메시지', createdAt: '2026-10-21T01:05:00Z' }),
      createMessage({ id: 9250, channelId: 509, authorId: 2, body: '(삭제됨)', deleted: true, reactions: [createReaction({ emoji: '👍', count: 1, reacted: false })], createdAt: '2026-10-21T01:00:00Z' }),
    ])
    expect(await screen.findByTestId('message-9251-react')).toBeInTheDocument()
    expect(screen.getByTestId('message-toolbar-9250')).toBeInTheDocument()
    expect(screen.queryByTestId('message-9250-react')).not.toBeInTheDocument()
    expect(screen.getByTestId('reaction-pill-9250-👍')).toBeDisabled()
  })

  // 내가 누른 반응을 다시 누르면 DELETE 후 칩이 사라진다. 눌린 칩은 aria-pressed + 시맨틱 토큰(#281, raw 파랑 금지).
  test('누른 반응 칩은 aria-pressed·토큰 클래스, 다시 누르면 DELETE 후 사라진다', async () => {
    const del = record('delete', `/messaging/messages/9300/reactions`)
    const { user } = openChannel(createChannel({ id: 502 }), [
      createMessage({ id: 9300, channelId: 502, body: '눌림', reactions: [createReaction({ emoji: '🎉', count: 1, reacted: true })] }),
    ], { handlers: [del.handler] })
    const pill = await screen.findByTestId('reaction-pill-9300-🎉')
    expect(pill).toHaveAttribute('aria-pressed', 'true')
    expect(pill.className).toMatch(/bg-primary\/10/)
    expect(pill.className).toMatch(/text-primary/)
    expect(pill.className).toMatch(/border-primary/)
    expect(pill.className).not.toMatch(/bg-blue-100|text-blue-700|border-blue-400/)
    await user.click(pill)
    await waitFor(() => expect(screen.queryByTestId('reaction-pill-9300-🎉')).not.toBeInTheDocument())
    expect(del.calls).toHaveLength(1)
  })

  // #702: 같은 틱에 세 번 눌러도 매번 최신 상태로 판정 — add → remove → add, 최종 카운트 1(누적 3 아님).
  test('같은 틱에 세 번 눌러도 카운트가 누적되지 않는다 — POST 2·DELETE 1', async () => {
    const post = record('post', `/messaging/messages/9500/reactions`)
    const del = record('delete', `/messaging/messages/9500/reactions`)
    const { user } = openChannel(createChannel({ id: 505 }), [createMessage({ id: 9500, channelId: 505, body: '연속클릭 테스트' })], {
      handlers: [post.handler, del.handler],
    })
    await user.click(await screen.findByTestId('message-9500-react'))
    const quick = await screen.findByTestId('message-9500-quick-🎉')
    act(() => {
      quick.dispatchEvent(new MouseEvent('click', { bubbles: true }))
      quick.dispatchEvent(new MouseEvent('click', { bubbles: true }))
      quick.dispatchEvent(new MouseEvent('click', { bubbles: true }))
    })
    expect(await screen.findByTestId('reaction-count-9500-🎉')).toHaveTextContent('1')
    await waitFor(() => expect(post.calls).toHaveLength(2))
    expect(del.calls).toHaveLength(1)
  })
})

describe('반응자 (WP-106)', () => {
  const CHANNEL_ID = 610
  const MSG_ID = 9610
  const channel = createChannel({ id: CHANNEL_ID, name: '반응자채널' })
  const msg = (reactions: ReturnType<typeof createReaction>[]) =>
    createMessage({ id: MSG_ID, channelId: CHANNEL_ID, authorId: 2, authorName: '김민수', body: '배포 끝났습니다', reactions })
  const reactors = (byEmoji: Record<string, { userId: number; name: string }[]>) =>
    http.get(`${API}/messaging/messages/${MSG_ID}/reactions/users`, ({ request }) => {
      const emoji = new URL(request.url).searchParams.get('emoji') ?? ''
      return HttpResponse.json({ items: (byEmoji[emoji] ?? []).map((r) => ({ kind: 'HUMAN', ...r })), nextCursor: null, hasMore: false })
    })

  // 반응이 없으면 「반응한 사람 보기」 버튼도 없다.
  test('반응이 없는 메시지의 툴바엔 반응한 사람 보기 버튼이 없다', async () => {
    openChannel(channel, [msg([])])
    expect(await screen.findByTestId(`message-toolbar-${MSG_ID}`)).toBeInTheDocument()
    expect(screen.queryByTestId(`message-reactors-${MSG_ID}`)).not.toBeInTheDocument()
  })

  // 호버 카드가 있어도 칩 클릭은 토글 — 내 반응(👍 5) 취소 → DELETE, 카운트 4.
  test('칩 클릭은 여전히 토글이다', async () => {
    const del = record('delete', `/messaging/messages/${MSG_ID}/reactions`)
    const { user } = openChannel(channel, [msg([createReaction({ emoji: '👍', count: 5, reacted: true }), createReaction({ emoji: '🎉', count: 2 })])], {
      handlers: [del.handler, reactors({})],
    })
    await user.click(await screen.findByTestId(`reaction-pill-${MSG_ID}-👍`))
    await waitFor(() => expect(screen.getByTestId(`reaction-count-${MSG_ID}-👍`)).toHaveTextContent('4'))
    expect(del.calls).toHaveLength(1)
  })

  // 열린 다이얼로그는 마지막 반응이 사라지면 닫히고, 나중에 반응이 다시 달려도 저절로 다시 열리지 않는다.
  test('마지막 반응이 사라져 닫힌 다이얼로그는 반응이 다시 달려도 저절로 열리지 않는다', async () => {
    const events = chatEvents()
    const post = record('post', `/messaging/messages/${MSG_ID}/reactions`)
    const { user } = openChannel(channel, [msg([createReaction({ emoji: '🎉', count: 1, reacted: false })])], {
      events: events.handler,
      handlers: [post.handler, reactors({ '🎉': [{ userId: 3, name: '이영희' }] })],
    })
    await user.click(await screen.findByTestId(`message-reactors-${MSG_ID}`))
    expect(await screen.findByTestId('reactors-dialog')).toBeInTheDocument()
    await events.push('messaging.reaction.removed', { channelId: CHANNEL_ID, messageId: MSG_ID, emoji: '🎉', userId: 3 })
    await waitFor(() => expect(screen.queryByTestId(`reaction-pill-${MSG_ID}-🎉`)).not.toBeInTheDocument())
    await waitFor(() => expect(screen.queryByTestId('reactors-dialog')).not.toBeInTheDocument())
    await user.click(screen.getByTestId(`message-${MSG_ID}-react`))
    await user.click(await screen.findByTestId(`message-${MSG_ID}-quick-👍`))
    await waitFor(() => expect(post.calls).toHaveLength(1))
    expect(await screen.findByTestId(`reaction-pill-${MSG_ID}-👍`)).toBeInTheDocument()
    await new Promise((r) => setTimeout(r, 300))
    expect(screen.queryByTestId('reactors-dialog')).not.toBeInTheDocument()
  })

  // WP-1820: 첫 조회가 실패한 뒤 다시 시도하면 status 가 pending 으로 돌아간다 — 응답 전에도 안내·초점이 남아야 한다.
  test('WP-1820 반응자 목록 다시 시도 — 응답 전 안내·초점 유지, 응답 뒤 행', async () => {
    let calls = 0
    const { promise, release } = gate()
    const flaky = http.get(`${API}/messaging/messages/${MSG_ID}/reactions/users`, async () => {
      calls += 1
      if (calls === 1) return new HttpResponse(null, { status: 500 })
      await promise
      return HttpResponse.json({ items: [{ kind: 'HUMAN', userId: 3, name: '이영희' }], nextCursor: null, hasMore: false })
    })
    const { user } = openChannel(channel, [msg([createReaction({ emoji: '🎉', count: 1, reacted: false })])], { handlers: [flaky] })
    await user.click(await screen.findByTestId(`message-reactors-${MSG_ID}`))
    await clickRetryAndExpectErrorKept(user, 'reactors-error', () => calls)
    await act(async () => { release() })
    expect(await screen.findByTestId('reactor-row-3')).toHaveTextContent('이영희')
    expect(screen.queryByTestId('reactors-error')).toBeNull()
  })
})

describe('스레드', () => {
  const replies = (parentId: number, items: MessageResponse[]) =>
    http.get(`${API}/messaging/messages/${parentId}/replies`, () => HttpResponse.json({ items, nextCursor: null, hasMore: false }))

  // #65: 팔로우 중인 스레드에 미읽음이 있으면 답글 링크에 점, 패널을 열면 thread/read.
  test('미읽음 스레드는 점이 뜨고, 패널을 열면 읽음 처리된다', async () => {
    const read = record('post', '/messaging/messages/8001/thread/read')
    const { user } = openChannel(createChannel({ id: 700 }), [
      createMessage({ id: 8001, channelId: 700, body: '부모글', replyCount: 1, unreadReplyCount: 1, followed: true }),
    ], { handlers: [read.handler, replies(8001, [createMessage({ id: 8100, channelId: 700, parentMessageId: 8001, body: '새 답글' })])] })
    expect(await screen.findByTestId('message-unread-thread-8001')).toBeInTheDocument()
    await user.click(screen.getByTestId('message-thread-link-8001'))
    expect(await screen.findByTestId('thread-panel')).toBeInTheDocument()
    await waitFor(() => expect(read.calls).toHaveLength(1))
  })

  test('미읽음이 0 이면 점이 없다', async () => {
    openChannel(createChannel({ id: 701 }), [createMessage({ id: 8201, channelId: 701, body: '부모글', replyCount: 2, unreadReplyCount: 0, followed: true })])
    expect(await screen.findByTestId('message-thread-link-8201')).toBeInTheDocument()
    expect(screen.queryByTestId('message-unread-thread-8201')).not.toBeInTheDocument()
  })

  // #291: 답글이 없으면 빈 상태 안내. WP-843: 보관 채널은 답글을 쓸 수 없으니 권하지 않는다.
  test('빈 스레드는 「아직 답글이 없습니다」와 첫 답글 권유', async () => {
    const { user } = openChannel(createChannel({ id: 511 }), [createMessage({ id: 9800, channelId: 511, body: '부모글' })], {
      handlers: [replies(9800, []), record('post', '/messaging/messages/9800/thread/read').handler],
    })
    await user.click(await screen.findByTestId('message-reply-9800'))
    const panel = await screen.findByTestId('thread-panel')
    expect(await within(panel).findByText('아직 답글이 없습니다.')).toBeInTheDocument()
    expect(within(panel).getByText('첫 번째 답글을 남겨보세요.')).toBeInTheDocument()
  })

  test('보관 채널의 빈 스레드는 「답글이 없습니다」만, 답글을 권하지 않는다', async () => {
    const { user } = openChannel(createChannel({ id: 512, archived: true }), [createMessage({ id: 9801, channelId: 512, body: '보관 전 부모글' })], {
      handlers: [replies(9801, []), record('post', '/messaging/messages/9801/thread/read').handler],
    })
    await user.click(await screen.findByTestId('message-reply-9801'))
    const panel = await screen.findByTestId('thread-panel')
    expect(await within(panel).findByText('답글이 없습니다.')).toBeInTheDocument()
    expect(within(panel).getByText('이 채널은 보관되었습니다')).toBeInTheDocument()
    expect(within(panel).queryByText('첫 번째 답글을 남겨보세요.')).not.toBeInTheDocument()
  })
})

describe('메시지 삭제 실행 취소', () => {
  // 삭제는 지연(토스트) 뒤에 나간다 — 그 안에 「실행 취소」를 누르면 DELETE 가 없고 메시지가 남는다.
  test('삭제 후 실행 취소를 누르면 DELETE 가 나가지 않는다', async () => {
    const del = record('delete', '/messaging/messages/851')
    const { user } = openChannel(createChannel({ id: 210, name: 'Undo채널', member: true }), [
      createMessage({ id: 851, channelId: 210, authorId: 1, authorName: '나', body: '살아남을 메시지' }),
    ], { handlers: [del.handler] })
    await user.click(await screen.findByTestId('message-delete-851'))
    expect(await screen.findByText('메시지를 삭제했습니다')).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: '실행 취소' }))
    await waitFor(() => expect(screen.queryByText('메시지를 삭제했습니다')).not.toBeInTheDocument())
    await new Promise((r) => setTimeout(r, 200))
    expect(del.calls).toHaveLength(0)
    expect(screen.getByTestId('message-body-851')).toHaveTextContent('살아남을 메시지')
  })
})

describe('링크·미리보기 (WP-874)', () => {
  const LONG_URL = 'https://github.com/CopilotKit/OpenIntelligentUI/blob/main/packages/react-core/src/components/chat/IntelligentMessageRenderer.tsx?plain=1#L120-L188'
  /** 10: 동료 — 긴 URL + 썸네일 카드, 11: 본인 — www. 링크 + 글만 카드, 12: 동료 — 미리보기 아직 없음(e2e/fixtures/link-preview-mock 과 같은 구성). */
  const linkMessages = () => [
    createMessage({ id: 12, channelId: 1, authorId: 20, authorName: '이진우', createdAt: '2026-10-23T04:50:00Z', body: '문서 공유 https://docs.example.com/a' }),
    createMessage({
      id: 11, channelId: 1, authorId: 1, authorName: 'me', createdAt: '2026-10-23T04:45:00Z', body: '회의록은 www.example.com/notes 에 있어요.',
      linkPreviews: [createLinkPreview({ url: 'https://www.example.com/notes', title: 'Example Notes', siteName: null, description: 'og:image 가 없는 페이지' })],
    }),
    createMessage({
      id: 10, channelId: 1, authorId: 20, authorName: '이진우', createdAt: '2026-10-23T04:42:00Z', body: `이거 참고해 보세요 ${LONG_URL} UI 구성 괜찮네요`,
      linkPreviews: [createLinkPreview({ url: LONG_URL, hasImage: true })],
    }),
  ]
  /** 썸네일 프록시(못 받으면 이미지 자리 없이 글만)·미리보기 지우기. */
  const previewHandlers = ({ dismissStatus = 204, imageStatus = 404 } = {}) => [
    http.get(`${API}/messaging/messages/:id/link-previews/:pos/image`, () => new HttpResponse(null, { status: imageStatus })),
    http.delete(`${API}/messaging/messages/:id/link-previews`, () =>
      dismissStatus === 204 ? new HttpResponse(null, { status: 204 }) : HttpResponse.json({ message: '미리보기를 지우지 못했습니다' }, { status: dismissStatus }),
    ),
  ]
  const open = (opts: Parameters<typeof previewHandlers>[0] = {}, events?: ReturnType<typeof chatEvents>) =>
    openChannel(createChannel({ id: 1, member: true }), linkMessages(), { handlers: previewHandlers(opts), events: events?.handler })

  // 사람 메시지의 URL·www. 는 새 탭 링크(rel noopener), 앞뒤 글은 링크 밖에 남는다.
  test('사람 메시지의 URL·www. 는 새 탭 링크가 된다', async () => {
    open()
    const body = await screen.findByTestId('message-body-10')
    const link = within(body).getByTestId('chat-link')
    expect(link).toHaveTextContent(LONG_URL)
    expect(link).toHaveAttribute('href', LONG_URL)
    expect(link).toHaveAttribute('target', '_blank')
    expect(link).toHaveAttribute('rel', 'noopener noreferrer')
    expect(body).toHaveTextContent('이거 참고해 보세요')
    expect(body).toHaveTextContent('UI 구성 괜찮네요')
    const www = within(screen.getByTestId('message-body-11')).getByTestId('chat-link')
    expect(www).toHaveTextContent('www.example.com/notes')
    expect(www).toHaveAttribute('href', 'https://www.example.com/notes')
  })

  // 수정 중엔 미리보기 카드·✕ 를 숨기고 취소하면 다시 보인다.
  test('수정 중엔 미리보기를 숨기고, 취소하면 다시 보인다', async () => {
    const { user } = open()
    expect(await screen.findByTestId('link-preview-11-0')).toBeInTheDocument()
    await user.click(screen.getByTestId('message-edit-11'))
    expect(await screen.findByTestId('message-editor-11')).toBeInTheDocument()
    expect(screen.queryByTestId('link-previews-11')).not.toBeInTheDocument()
    expect(screen.queryByTestId('link-preview-dismiss-11')).not.toBeInTheDocument()
    await user.click(screen.getByTestId('message-editor-cancel-11'))
    expect(await screen.findByTestId('link-preview-11-0')).toBeInTheDocument()
  })

  // 작성자만 ✕ 가 있고(타인 메시지엔 없다), 지우기가 실패하면 카드를 되돌리고 오류 토스트.
  test('지우기에 실패하면 카드를 되돌리고 오류를 알린다 — 타인 메시지엔 ✕ 가 없다', async () => {
    const { user } = open({ dismissStatus: 500 })
    expect(await screen.findByTestId('link-preview-11-0')).toBeInTheDocument()
    expect(screen.queryByTestId('link-preview-dismiss-10')).not.toBeInTheDocument()
    expect(screen.getByTestId('link-preview-dismiss-11')).toHaveAccessibleName('미리보기 지우기')
    await user.click(screen.getByTestId('link-preview-dismiss-11'))
    expect(await screen.findByText(/미리보기를 지우지 못했습니다|실패/)).toBeInTheDocument()
    expect(await screen.findByTestId('link-preview-11-0')).toBeInTheDocument()
  })

  // 서버가 비동기로 가져온 미리보기가 SSE 로 오면 카드가 붙고(썸네일 실패면 글만), 빈 배열이 오면 걷힌다.
  test('SSE 로 미리보기가 오면 카드가 붙고, 빈 배열이면 걷힌다', async () => {
    const events = chatEvents()
    open({ imageStatus: 404 }, events)
    expect(await screen.findByTestId('message-body-12')).toBeInTheDocument()
    expect(screen.queryByTestId('link-previews-12')).not.toBeInTheDocument()
    await events.push('messaging.message.link-previews', {
      channelId: 1,
      id: 12,
      linkPreviews: [createLinkPreview({ url: 'https://docs.example.com/a', title: '설계 문서', siteName: 'docs.example.com', description: null, hasImage: true })],
    })
    expect(await screen.findByTestId('link-preview-title-12-0')).toHaveTextContent('설계 문서')
    await waitFor(() => expect(screen.queryByTestId('link-preview-image-12-0')).not.toBeInTheDocument())
    await events.push('messaging.message.link-previews', { channelId: 1, id: 12, linkPreviews: [] })
    await waitFor(() => expect(screen.queryByTestId('link-previews-12')).not.toBeInTheDocument())
  })
})

describe('첨부 뷰어 (WP-279)', () => {
  const LINK_TEXT = '링크로 공유한 회의록입니다'
  const att = (fileId: number, messageId: number, originalName: string, mimeType: string): MessageAttachment => ({
    fileId, messageId, originalName, mimeType, sizeBytes: 10, attachedById: 20, attachedByName: '동료', attachedAt: '2026-10-08T00:00:00Z',
  })
  const link = (driveFileId: number, name: string, availability: LinkAvailability): DriveLink => ({
    locked: false, linkId: driveFileId + 500, driveFileId, fileId: 900 + driveFileId, name, mimeType: 'text/plain', sizeBytes: 64, hasThumbnail: false,
    spaceId: 1, spaceName: '팀 공간', availability, createdById: 20, createdAt: '2026-10-08T00:00:00Z',
  })
  /** 메시지 10 의 묶음 4개(이미지·PDF·활성 링크 70·삭제된 링크 71) — e2e/fixtures/chat-viewer-mock 과 같은 구성. */
  const bundleMessage = createMessage({
    id: 10, channelId: 1, authorId: 20, authorName: '동료', body: '자료 공유합니다', createdAt: '2026-10-08T03:00:00Z',
    attachments: [att(801, 10, 'shot.png', 'image/png'), att(802, 10, '보고서.pdf', 'application/octet-stream')],
    driveLinks: [link(70, '회의록.txt', 'ACTIVE'), link(71, '지난자료.pdf', 'DELETED')],
  })
  const viewerHandlers = (summary: 'ok' | 'forbidden') => [
    http.get(`${API}/messaging/channels/1/messages/:mid/attachments/:fid/content`, () => new HttpResponse(new Uint8Array([137, 80, 78, 71]), { headers: { 'Content-Type': 'image/png' } })),
    http.get(`${API}/messaging/channels/1/messages/:mid/drive-links/:id/content`, () => new HttpResponse(LINK_TEXT, { headers: { 'Content-Type': 'text/plain; charset=utf-8' } })),
    http.get(`${API}/drive/files/70/summary`, () =>
      summary === 'ok' ? HttpResponse.json({ summary: '링크 파일 요약', status: 'DONE' }) : HttpResponse.json({ message: 'forbidden' }, { status: 403 }),
    ),
    http.get(`${API}/drive/files/70/backlinks`, () => HttpResponse.json([])),
  ]
  const open = (summary: 'ok' | 'forbidden' = 'ok') =>
    openChannel(createChannel({ id: 1, member: true }), [bundleMessage], { handlers: viewerHandlers(summary) })

  // 원본이 삭제된 링크는 data-availability=DELETED·「원본 삭제됨」, 열면 받지 않고 안내만.
  test('원본이 삭제된 드라이브 링크는 「원본 삭제됨」으로 보이고 열면 안내만 나온다', async () => {
    const { user } = open()
    const gone = await screen.findByTestId('message-drive-link-71')
    expect(gone).toHaveAttribute('data-availability', 'DELETED')
    expect(within(gone).getByTestId('message-drive-link-gone-71')).toHaveTextContent('원본 삭제됨')
    expect(screen.getByTestId('message-drive-link-70')).not.toHaveTextContent('원본 삭제됨')
    await user.click(gone)
    expect(await screen.findByTestId('preview-unavailable')).toBeInTheDocument()
  })

  // ✨(AI 요약)는 활성 드라이브 링크만 — 링크 열람자에게 드라이브 권한이 없어 요약이 403 이면 숨긴다.
  test('드라이브 링크 요약이 403 이면 AI 요약 버튼을 숨긴다', async () => {
    const { user } = open('forbidden')
    await user.click(await screen.findByTestId('message-drive-link-70'))
    // 본문 칸은 뷰어와 함께 바로 생기고 텍스트는 콘텐츠 응답으로 채워진다 — 요소가 아니라 내용을 기다린다(WP-1032).
    await waitFor(() => expect(screen.getByTestId('preview-body')).toHaveTextContent(LINK_TEXT))
    expect(screen.getByTestId('preview-meta')).toHaveTextContent('3 / 4')
    await new Promise((r) => setTimeout(r, 200))
    expect(within(screen.getByTestId('attachment-viewer')).queryByRole('button', { name: 'AI 요약' })).not.toBeInTheDocument()
  })

  // 대조군 — 요약이 있으면 ✨ 가 보인다(위 숨김이 늘 숨김이 아님을 확인).
  test('요약이 있으면 AI 요약 버튼이 보인다', async () => {
    const { user } = open('ok')
    await user.click(await screen.findByTestId('message-drive-link-70'))
    expect(await within(await screen.findByTestId('attachment-viewer')).findByRole('button', { name: 'AI 요약' })).toBeInTheDocument()
  })

  // 그릴 메시지가 없는 낡은 열림 표식(history.state)은 지운다 — 보이지 않는 열림 항목이 뒤로가기를 헛돌게 하지 않게.
  test('목록에 없는 메시지의 열림 표식이 오면 지우고 뷰어를 열지 않는다', async () => {
    open()
    expect(await screen.findByTestId('message-drive-link-70')).toBeInTheDocument()
    act(() => {
      const st = window.history.state
      window.history.pushState({ ...st, usr: { ...(st?.usr ?? {}), teamChatPreview: 'msg:999:file:1' } }, '')
      window.dispatchEvent(new PopStateEvent('popstate', { state: window.history.state }))
    })
    await waitFor(() => expect(window.history.state?.usr?.teamChatPreview ?? null).toBeNull())
    expect(screen.queryByTestId('attachment-viewer')).not.toBeInTheDocument()
  })

  // WP-3317: 잠긴 링크(볼 수 없는 공간으로 옮겨진 파일)는 열기 없는 행이고 묶음에서 빠진다 — 뒤의 링크 인덱스가 밀리지 않는다.
  const locked = (linkId: number): DriveLink => ({ locked: true, linkId, createdById: 20, createdAt: '2026-10-08T00:00:00Z' })

  test('잠긴 링크가 앞에 섞여도 누른 파일이 그대로 열리고, 잠긴 행은 열 수 없다', async () => {
    // 잠긴 링크의 linkId 를 열린 링크의 driveFileId(70)와 같게 둔다 — key·testid 가 겹치지 않아야 한다.
    const mixed = createMessage({
      id: 10, channelId: 1, authorId: 20, authorName: '동료', body: '자료', createdAt: '2026-10-08T03:00:00Z',
      attachments: [att(801, 10, 'shot.png', 'image/png')],
      driveLinks: [locked(70), link(70, 'A.txt', 'ACTIVE'), link(72, 'B.txt', 'ACTIVE')],
    })
    const content = http.get(`${API}/messaging/channels/1/messages/10/drive-links/:id/content`, ({ params }) =>
      new HttpResponse(`내용-${String(params.id)}`, { headers: { 'Content-Type': 'text/plain; charset=utf-8' } }))
    const { user } = openChannel(createChannel({ id: 1, member: true }), [mixed], {
      handlers: [content, ...viewerHandlers('ok'), http.get(`${API}/drive/files/72/summary`, () => HttpResponse.json({ summary: null, status: 'PENDING' }))],
    })
    const row = await screen.findByTestId('message-drive-link-locked-70')
    expect(row).toHaveTextContent('볼 권한이 없는 파일')
    expect(within(row).queryByRole('button')).not.toBeInTheDocument()
    expect(row.tagName).not.toBe('BUTTON')
    await user.click(screen.getByTestId('message-drive-link-72'))
    await waitFor(() => expect(screen.getByTestId('preview-body')).toHaveTextContent('내용-72'))
    // 묶음 = 업로드 1 + 열 수 있는 링크 2.
    expect(screen.getByTestId('preview-meta')).toHaveTextContent('3 / 3')
  })

  test('잠긴 링크만 붙은 메시지도 행을 그린다', async () => {
    openChannel(createChannel({ id: 1, member: true }), [
      createMessage({ id: 10, channelId: 1, authorId: 20, authorName: '동료', body: '', createdAt: '2026-10-08T03:00:00Z', driveLinks: [locked(5)] }),
    ])
    expect(await screen.findByTestId('message-drive-link-locked-5')).toHaveTextContent('볼 권한이 없는 파일')
  })

  // WP-2433 — chat-attachment-viewer.spec.ts 에서 옮김. 다른 메시지(본인 memo)는 그 메시지만 묶음(순번·넘김 없음)이고,
  // 뒤로가기는 뷰어만 닫아 주소·목록은 그대로 두며 연 카드로 포커스가 돌아간다.
  const MEMO_TEXT = '다른 메시지의 메모'
  const memoMessage = createMessage({
    id: 11, channelId: 1, authorId: ME_ID, authorName: 'me', body: '메모 첨부', createdAt: '2026-10-08T03:10:00Z',
    attachments: [att(803, 11, 'memo.txt', 'text/plain')],
  })
  const memoContent = http.get(`${API}/messaging/channels/1/messages/11/attachments/803/content`, () =>
    new HttpResponse(MEMO_TEXT, { headers: { 'Content-Type': 'text/plain; charset=utf-8' } }))

  test('묶음은 메시지 한 건 — 다른 메시지 첨부는 한 건 묶음, 뒤로가기도 뷰어만 닫고 카드로 포커스', async () => {
    const { user } = openChannel(createChannel({ id: 1, member: true }), [memoMessage, bundleMessage], { handlers: [memoContent, ...viewerHandlers('ok')] })
    await user.click(await screen.findByTestId('attachment-card-803'))
    await waitFor(() => expect(screen.getByTestId('preview-body')).toHaveTextContent(MEMO_TEXT))
    // 한 건 묶음 — 순번(n / m)도 넘김 화살표도 없다.
    expect(screen.getByTestId('preview-meta')).not.toHaveTextContent('/')
    expect(screen.queryByRole('button', { name: '다음 파일' })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: '이전 파일' })).not.toBeInTheDocument()

    act(() => window.history.back())
    await waitFor(() => expect(screen.queryByTestId('attachment-viewer')).not.toBeInTheDocument())
    expect(window.location.pathname).toBe('/chat/channels/1')
    expect(screen.getByTestId('message-list')).toBeInTheDocument()
    // 히스토리로 닫혀도(onOpenChange 없이 언마운트) 연 카드로 포커스가 돌아간다.
    await waitFor(() => expect(screen.getByTestId('attachment-card-803')).toHaveFocus())
  })

  test('스레드 패널에서 열어도 뷰어는 하나 — 뒤로가기는 뷰어만 닫고 ?thread 는 남는다', async () => {
    const parent = createMessage({ ...bundleMessage, replyCount: 1 })
    const reply = createMessage({ id: 30, channelId: 1, parentMessageId: 10, authorId: ME_ID, authorName: 'me', body: '확인했어요' })
    const { user } = openChannel(createChannel({ id: 1, member: true }), [parent], {
      handlers: [
        http.get(`${API}/messaging/messages/10/replies`, () => HttpResponse.json({ items: [reply], nextCursor: null, hasMore: false })),
        http.post(`${API}/messaging/messages/10/thread/read`, () => new HttpResponse(null, { status: 204 })),
        ...viewerHandlers('ok'),
      ],
    })
    await user.click(await screen.findByTestId('message-thread-link-10'))
    const panel = await screen.findByTestId('thread-panel')
    // 같은 메시지(10)가 채널 목록과 스레드 패널에 함께 그려져 있다 — 활성 링크 70 도 두 곳에.
    const inPanel = await within(panel).findByTestId('message-drive-link-70')
    expect(screen.getAllByTestId('message-drive-link-70')).toHaveLength(2)

    await user.click(inPanel)
    await waitFor(() => expect(screen.getByTestId('preview-body')).toHaveTextContent(LINK_TEXT))
    expect(screen.getAllByTestId('attachment-viewer')).toHaveLength(1)
    expect(screen.getByTestId('preview-meta')).toHaveTextContent('3 / 4')

    act(() => window.history.back())
    await waitFor(() => expect(screen.queryByTestId('attachment-viewer')).not.toBeInTheDocument())
    expect(window.location.pathname + window.location.search).toBe('/chat/channels/1?thread=10')
    expect(screen.getByTestId('thread-panel')).toBeInTheDocument()
    await waitFor(() => expect(within(screen.getByTestId('thread-panel')).getByTestId('message-drive-link-70')).toHaveFocus())
  })
})

describe('앱 링크 카드 (WP-896)', () => {
  // 테스트 화면의 호스트는 localhost — 같은 호스트의 이슈·노트·파일 주소가 앱 링크다.
  const ISSUE_URL = 'http://localhost/projects/WP/issues/1090'
  const PAGE_URL = 'http://localhost/wiki/spaces/3/pages/41'
  const FILE_URL = 'http://localhost/drive/spaces/5/?file=77'
  const cardHandlers = (calls: string[] = []) => [
    http.get(`${API}/app-links/issues/:key/:number`, ({ params }) => {
      calls.push(`issue ${params.key}-${params.number}`)
      return HttpResponse.json({
        kind: 'ISSUE', title: '종일 일정 종료일 오류', issueKey: 'WP-1090', statusName: '진행 중', statusCategory: 'IN_PROGRESS',
        assignees: [{ id: 3, username: 'dev3', name: 'AI 개발자3', kind: 'AGENT' }], priority: 'LOW',
      })
    }),
    http.get(`${API}/app-links/pages/:id`, () => HttpResponse.json({ kind: 'PAGE', title: '릴리스 체크리스트', spaceName: '개발팀 공간' })),
    // 볼 수 없는 파일 — 서버는 정보 없이 404 를 준다.
    http.get(`${API}/app-links/files/:id`, () => HttpResponse.json({ message: '파일을 찾을 수 없습니다' }, { status: 404 })),
    http.delete(`${API}/messaging/messages/:id/link-previews`, () => new HttpResponse(null, { status: 204 })),
  ]

  /** 받는 동안의 자리는 받은 뒤 다른 요소(링크)로 바뀌므로, 상태가 될 때까지 다시 찾아 그 요소를 돌려준다. */
  const settled = async (testId: string, state: 'ready' | 'denied') => {
    await waitFor(() => expect(screen.getByTestId(testId)).toHaveAttribute('data-state', state))
    return screen.getByTestId(testId)
  }

  test('이슈·노트 링크는 보는 사람 기준 정보 카드, 볼 수 없는 대상은 정보 없이 「볼 수 없는 …」', async () => {
    openChannel(createChannel({ id: 1, member: true }), [
      createMessage({ id: 30, channelId: 1, authorId: 20, authorName: '이진우', body: `먼저 봐 주세요 ${ISSUE_URL} 노트도 ${PAGE_URL} 파일 ${FILE_URL}` }),
    ], { handlers: cardHandlers() })

    const issue = await settled('app-link-30-0', 'ready')
    expect(screen.getByTestId('app-link-30-0-key')).toHaveTextContent('WP-1090')
    expect(issue).toHaveTextContent('진행 중')
    expect(screen.getByTestId('app-link-30-0-title')).toHaveTextContent('종일 일정 종료일 오류')
    expect(issue).toHaveTextContent('AI 개발자3 · 우선순위 낮음')
    // 카드는 앱 안 이동 링크(새 탭 아님) — 본문 URL 은 지금처럼 새 탭.
    expect(issue).toHaveAttribute('href', '/projects/WP/issues/1090')
    expect(issue).not.toHaveAttribute('target')

    const page = await settled('app-link-30-1', 'ready')
    expect(page).toHaveTextContent('노트 · 개발팀 공간')
    expect(page).toHaveTextContent('릴리스 체크리스트')
    expect(page).toHaveAttribute('href', '/wiki/spaces/3/pages/41')

    const file = await settled('app-link-30-2', 'denied')
    expect(file).toHaveTextContent('볼 수 없는 파일입니다')
  })

  test('일시 오류(5xx)는 「볼 수 없음」이 아니다 — 다시 물어도 못 받으면 카드 없이 둔다', async () => {
    let calls = 0
    openChannel(createChannel({ id: 1, member: true }), [
      createMessage({ id: 35, channelId: 1, authorId: 20, authorName: '이진우', body: `잠깐 ${ISSUE_URL}` }),
    ], {
      handlers: [
        http.get(`${API}/app-links/issues/:key/:number`, () => {
          calls += 1
          return HttpResponse.json({ message: '서버 오류' }, { status: 503 })
        }),
      ],
    })
    expect(await screen.findByTestId('app-link-35-0')).toHaveAttribute('data-state', 'loading')
    await waitFor(() => expect(screen.queryByTestId('app-link-35-0')).not.toBeInTheDocument(), { timeout: 8000 })
    expect(calls).toBe(3)
    expect(screen.queryByText(/볼 수 없는/)).not.toBeInTheDocument()
  }, 15_000)

  test('앱 카드 주소의 외부 미리보기는 겹쳐 보이지 않는다', async () => {
    openChannel(createChannel({ id: 1, member: true }), [
      createMessage({
        id: 36, channelId: 1, authorId: 20, authorName: '이진우', body: `봐요 ${ISSUE_URL}`,
        linkPreviews: [createLinkPreview({ position: 0, url: ISSUE_URL, title: 'Gen:iA Works' })],
      }),
    ], { handlers: cardHandlers() })
    expect(await screen.findByTestId('app-link-36-0')).toBeInTheDocument()
    expect(screen.queryByTestId('link-preview-36-0')).not.toBeInTheDocument()
  })

  test('드라이브 공유 링크는 공유 카드 — 예전에 저장된 OG 미리보기(공유 링크 화면 껍데기)는 겹쳐 보이지 않는다(WP-1474)', async () => {
    const SHARE_URL = 'http://localhost/s/sl_Ab3xYz'
    openChannel(createChannel({ id: 1, member: true }), [
      createMessage({
        id: 37, channelId: 1, authorId: 20, authorName: '이진우', body: `자료 ${SHARE_URL}`,
        linkPreviews: [createLinkPreview({ position: 0, url: SHARE_URL, title: '공유 파일 — Gen:iA Works' })],
      }),
    ], {
      handlers: [
        http.get(`${API}/app-links/shares/:token`, () =>
          HttpResponse.json({ kind: 'SHARE', shareState: 'OPEN', title: 'a.pdf', mimeType: 'application/pdf', typeLabel: 'PDF', sizeBytes: 2048 }),
        ),
      ],
    })
    const card = await settled('app-link-37-0', 'ready')
    expect(card).toHaveTextContent('a.pdf')
    expect(card).toHaveAttribute('href', '/s/sl_Ab3xYz')
    expect(screen.queryByTestId('link-preview-37-0')).not.toBeInTheDocument()
  })

  test('드라이브 폴더 링크는 폴더 이름·공간 이름 카드, 누르면 그 폴더 — 공간 첫 화면 링크는 공간 카드, 볼 수 없는 폴더는 「볼 수 없는 폴더」(WP-1536)', async () => {
    const calls: string[] = []
    openChannel(createChannel({ id: 1, member: true }), [
      createMessage({
        id: 38, channelId: 1, authorId: 20, authorName: '이진우',
        body: '자료 폴더 http://localhost/drive/spaces/47?folderId=53 공간 http://localhost/drive/spaces/47 남의 폴더 http://localhost/drive/spaces/9?folderId=99',
      }),
    ], {
      handlers: [
        http.get(`${API}/app-links/folders/:id`, ({ params, request }) => {
          // 링크의 공간은 보내지 않는다 — 서버가 폴더의 지금 공간으로 판정한다(WP-3317).
          calls.push(`folder ${params.id}${new URL(request.url).search}`)
          return params.id === '53'
            ? HttpResponse.json({ kind: 'FOLDER', title: '회의록', spaceName: '개발팀 드라이브' })
            : HttpResponse.json({ message: '드라이브 폴더를 찾을 수 없습니다' }, { status: 404 })
        }),
        http.get(`${API}/app-links/drive-spaces/:id`, ({ params }) => {
          calls.push(`space ${params.id}`)
          return HttpResponse.json({ kind: 'DRIVE_SPACE', title: '개발팀 드라이브' })
        }),
      ],
    })

    const folder = await settled('app-link-38-0', 'ready')
    expect(screen.getByTestId('app-link-38-0-title')).toHaveTextContent('회의록')
    expect(screen.getByTestId('app-link-38-0-meta')).toHaveTextContent('개발팀 드라이브')
    expect(folder).toHaveTextContent('폴더')
    // 카드는 앱 안 이동 링크 — 그 폴더(driveFolderPath)로 간다.
    expect(folder).toHaveAttribute('href', '/drive/spaces/47?folderId=53')
    expect(folder).not.toHaveAttribute('target')

    const space = await settled('app-link-38-1', 'ready')
    expect(screen.getByTestId('app-link-38-1-title')).toHaveTextContent('개발팀 드라이브')
    expect(space).toHaveAttribute('href', '/drive/spaces/47')

    const denied = await settled('app-link-38-2', 'denied')
    expect(denied).toHaveTextContent('볼 수 없는 폴더입니다')
    expect(calls.sort()).toEqual(['folder 53', 'folder 99', 'space 47'])
  })

  test('다른 호스트·앱 화면이 아닌 주소에는 앱 카드가 없다', async () => {
    const calls: string[] = []
    openChannel(createChannel({ id: 1, member: true }), [
      createMessage({ id: 31, channelId: 1, authorId: 20, authorName: '이진우', body: 'https://other.example.com/projects/WP/issues/1 와 http://localhost/settings/profile' }),
    ], { handlers: cardHandlers(calls) })
    expect(await screen.findByTestId('message-body-31')).toBeInTheDocument()
    expect(screen.queryByTestId('link-previews-31')).not.toBeInTheDocument()
    expect(calls).toEqual([])
  })

  test('보낸 사람이 지우면 앱 카드도 사라지고, 지운 메시지·SSE 로 지움을 받은 메시지엔 카드가 없다', async () => {
    const events = chatEvents()
    const { user } = openChannel(createChannel({ id: 1, member: true }), [
      createMessage({ id: 34, channelId: 1, authorId: 20, authorName: '이진우', body: `동료 ${ISSUE_URL}` }),
      createMessage({ id: 33, channelId: 1, authorId: 20, authorName: '이진우', body: `지운 것 ${ISSUE_URL}`, linkPreviewsDismissed: true }),
      createMessage({ id: 32, channelId: 1, authorId: 1, authorName: 'me', body: `내 것 ${ISSUE_URL}` }),
    ], { handlers: cardHandlers(), events: events.handler })

    expect(await screen.findByTestId('app-link-32-0')).toBeInTheDocument()
    expect(screen.queryByTestId('link-previews-33')).not.toBeInTheDocument()
    // 앱 카드만 있어도 작성자에게 ✕ 가 있다(외부 링크 카드가 없어도).
    await user.click(screen.getByTestId('link-preview-dismiss-32'))
    await waitFor(() => expect(screen.queryByTestId('link-previews-32')).not.toBeInTheDocument())

    expect(screen.getByTestId('app-link-34-0')).toBeInTheDocument()
    await events.push('messaging.message.link-previews', { channelId: 1, id: 34, linkPreviews: [], linkPreviewsDismissed: true })
    await waitFor(() => expect(screen.queryByTestId('link-previews-34')).not.toBeInTheDocument())
  })
})

describe('메시지·일정·메일 링크 카드 (WP-1236)', () => {
  const MSG_URL = 'http://localhost/chat/channels/2?message=88'
  const EVENT_URL = 'http://localhost/calendar?eventId=42'
  const MAIL_URL = 'http://localhost/mail/3?messageId=99'
  const handlers = [
    http.get(`${API}/app-links/messages/:id`, () =>
      HttpResponse.json({ kind: 'MESSAGE', title: '배포 끝났어요', channelName: '개발', channelKind: 'CHANNEL', authorName: '이진우', sentAt: '2026-10-30T01:00:00Z' }),
    ),
    http.get(`${API}/app-links/events/:id`, () =>
      HttpResponse.json({ kind: 'EVENT', title: '주간 회의', startAt: '2026-11-03T01:00:00Z', endAt: '2026-11-03T02:00:00Z', allDay: false }),
    ),
    // 남의 메일 — 서버는 계정 주인에게만 카드를 준다.
    http.get(`${API}/app-links/mails/:id`, () => HttpResponse.json({ message: '메일을 찾을 수 없습니다' }, { status: 404 })),
  ]

  test('메시지·일정 카드는 보는 사람 기준 정보, 볼 수 없는 메일은 「볼 수 없는 메일입니다」', async () => {
    openChannel(createChannel({ id: 1, member: true }), [
      createMessage({ id: 40, channelId: 1, authorId: 20, authorName: '이진우', body: `이거 ${MSG_URL} 회의 ${EVENT_URL} 메일 ${MAIL_URL}` }),
    ], { handlers })

    await waitFor(() => expect(screen.getByTestId('app-link-40-0')).toHaveAttribute('data-state', 'ready'))
    const message = screen.getByTestId('app-link-40-0')
    expect(message).toHaveTextContent('메시지 · #개발')
    expect(screen.getByTestId('app-link-40-0-title')).toHaveTextContent('배포 끝났어요')
    expect(screen.getByTestId('app-link-40-0-meta')).toHaveTextContent('이진우')
    // 카드를 누르면 그 메시지 위치로 가는 앱 안 이동.
    expect(message).toHaveAttribute('href', '/chat/channels/2?message=88')

    await waitFor(() => expect(screen.getByTestId('app-link-40-1')).toHaveAttribute('data-state', 'ready'))
    expect(screen.getByTestId('app-link-40-1')).toHaveTextContent('일정')
    expect(screen.getByTestId('app-link-40-1-title')).toHaveTextContent('주간 회의')
    expect(screen.getByTestId('app-link-40-1-meta')).toHaveTextContent('2026-11-03')
    expect(screen.getByTestId('app-link-40-1')).toHaveAttribute('href', '/calendar?eventId=42')

    await waitFor(() => expect(screen.getByTestId('app-link-40-2')).toHaveAttribute('data-state', 'denied'))
    expect(screen.getByTestId('app-link-40-2')).toHaveTextContent('볼 수 없는 메일입니다')
  })
})

test('코멘트 링크 카드는 이슈 카드이고, 누르면 그 코멘트로 간다(WP-1236)', async () => {
  openChannel(createChannel({ id: 1, member: true }), [
    createMessage({ id: 45, channelId: 1, authorId: 20, body: '여기 http://localhost/projects/WP/issues/7#comment-12' }),
  ], {
    handlers: [
      http.get(`${API}/app-links/issues/:key/:number`, () =>
        HttpResponse.json({ kind: 'ISSUE', title: '결제 버그', issueKey: 'WP-7', statusName: '할 일', statusCategory: 'TODO', assignees: [], priority: 'MID' }),
      ),
    ],
  })
  await waitFor(() => expect(screen.getByTestId('app-link-45-0')).toHaveAttribute('data-state', 'ready'))
  expect(screen.getByTestId('app-link-45-0')).toHaveAttribute('href', '/projects/WP/issues/7#comment-12')
})

describe('메시지 링크 메뉴 (WP-1236)', () => {
  const channel = createChannel({ id: 1, member: true })
  const msg = createMessage({ id: 61, channelId: 1, authorId: 20, authorName: '이진우', body: '배포 끝났어요 https://example.com/x' })

  test('툴바 ⋯ 는 「링크 복사·채팅·이슈로 보내기…」 메뉴를 열고, 보내기는 그 메시지 링크로 대화상자를 연다', async () => {
    const { closeSendToChat, sendToChatTarget } = await import('@/lib/sendToChat')
    const { user } = openChannel(channel, [msg])
    await user.click(await screen.findByTestId('message-more-61'))
    const menu = await screen.findByTestId('message-link-menu-61')
    expect(within(menu).getAllByRole('menuitem').map((m) => m.textContent?.trim())).toEqual(['링크 복사', '채팅·이슈로 보내기…'])
    await user.click(within(menu).getByTestId('menu-send-to-chat'))
    await waitFor(() =>
      expect(sendToChatTarget()).toEqual({ kind: 'message', url: `${window.location.origin}/chat/channels/1?message=61`, title: '배포 끝났어요 https://example.com/x' }),
    )
    act(() => closeSendToChat())
  })

  // WP-1778 — Esc 로 닫으면 초점이 body 로 사라지던 결함(0 크기 앵커라 Radix 기본 복귀 불가).
  test('⋯ 메뉴를 Esc 로 닫으면 초점이 ⋯ 로 돌아온다', async () => {
    const { user } = openChannel(channel, [msg])
    const more = await screen.findByTestId('message-more-61')
    more.focus()
    await user.keyboard('{Enter}')
    await screen.findByTestId('message-link-menu-61')
    await user.keyboard('{Escape}')
    await waitFor(() => expect(screen.queryByTestId('message-link-menu-61')).not.toBeInTheDocument())
    await waitFor(() => expect(screen.getByTestId('message-more-61')).toHaveFocus())
  })

  test('메시지 줄 메뉴로 연 보내기 창을 닫으면 그 메시지로 초점이 돌아온다(WP-3378)', async () => {
    const { user } = openChannel(channel, [msg])
    onTestFinished(() => act(() => closeSendToChat()))
    const more = await screen.findByTestId('message-more-61')
    // 앱 셸(AppLayout)이 까는 대화상자 호스트 — 화면 테스트에는 셸이 없어 옆에 띄운다.
    renderWithProviders(<SendToChatHost />)
    more.focus()
    await user.keyboard('{Enter}')
    await user.click(within(await screen.findByTestId('message-link-menu-61')).getByTestId('menu-send-to-chat'))
    await screen.findByTestId('send-to-chat-dialog')
    await user.keyboard('{Escape}')
    await waitFor(() => expect(screen.queryByTestId('send-to-chat-dialog')).not.toBeInTheDocument())
    await waitFor(() => expect(screen.getByTestId('message-more-61')).toHaveFocus())
  })

  test('행 우클릭은 같은 메뉴를 열고, 본문 링크 위 우클릭은 브라우저 메뉴에 맡긴다', async () => {
    const { fireEvent } = await import('@testing-library/react')
    openChannel(channel, [msg])
    const row = await screen.findByTestId('message-61')
    const link = within(screen.getByTestId('message-body-61')).getByRole('link')
    expect(fireEvent.contextMenu(link)).toBe(true) // 막지 않았다(기본 동작 유지)
    expect(screen.queryByTestId('message-link-menu-61')).not.toBeInTheDocument()
    expect(fireEvent.contextMenu(row, { clientX: 0, clientY: 0 })).toBe(false)
    expect(await screen.findByTestId('message-link-menu-61')).toBeInTheDocument()
  })

  test('지운 메시지에는 ⋯ 가 없다', async () => {
    openChannel(channel, [createMessage({ id: 62, channelId: 1, authorId: 20, body: '(삭제됨)', deleted: true })])
    await screen.findByTestId('message-62')
    expect(screen.queryByTestId('message-more-62')).not.toBeInTheDocument()
  })
})

describe('메시지 링크로 열기 (WP-1236)', () => {
  const channel = createChannel({ id: 1, member: true })
  /** 첫 페이지(최신)에 없는 메시지를 둘째 페이지에 둔다 — cursor 로 받은 요청을 적는다. */
  const pagedMessages = (cursors: (string | null)[]) =>
    http.get(`${API}/messaging/channels/1/messages`, ({ request }) => {
      const cursor = new URL(request.url).searchParams.get('cursor')
      cursors.push(cursor)
      if (!cursor) {
        return HttpResponse.json({ items: [createMessage({ id: 20, channelId: 1, body: '최신' })], nextCursor: 'c1' })
      }
      return HttpResponse.json({ items: [createMessage({ id: 5, channelId: 1, body: '오래된 메시지' })], nextCursor: null })
    })

  test('목록에 없는 메시지는 앞 페이지를 받아 찾고 강조한 뒤 ?message 를 지운다', async () => {
    const cursors: (string | null)[] = []
    const { location } = renderChat('/chat/channels/1?message=5', { channels: [channel], handlers: [pagedMessages(cursors)] })
    const row = await screen.findByTestId('message-5')
    await waitFor(() => expect(row).toHaveAttribute('data-link-highlight', 'true'))
    expect(cursors).toEqual([null, 'c1'])
    await waitFor(() => expect(location()).toBe('/chat/channels/1'))
  })

  test('끝까지 받아도 없으면 「메시지를 찾을 수 없어요」', async () => {
    const { location } = renderChat('/chat/channels/1?message=4', { channels: [channel], handlers: [pagedMessages([])] })
    expect(await screen.findByText(/메시지를 찾을 수 없어요/)).toBeInTheDocument()
    await waitFor(() => expect(location()).toBe('/chat/channels/1'))
  })
})

describe('메시지 수정 — 첨부 빼기 (WP-1679)', () => {
  const CH = 1
  const att = (fileId: number, originalName: string): MessageAttachment => ({
    fileId, messageId: 11, originalName, mimeType: originalName.endsWith('.pdf') ? 'application/pdf' : 'text/plain', sizeBytes: 10,
    attachedById: ME_ID, attachedByName: 'me', attachedAt: '2026-11-17T00:00:00Z',
  })
  const driveLink = (driveFileId: number, name: string): DriveLink => ({
    locked: false, linkId: driveFileId + 500, driveFileId, fileId: 900 + driveFileId, name, mimeType: 'text/plain', sizeBytes: 64, hasThumbnail: false,
    spaceId: 1, spaceName: '팀 공간', availability: 'ACTIVE', createdById: ME_ID, createdAt: '2026-11-17T00:00:00Z',
  })
  /** 본인 메시지 11 — 기본은 본문 「보고서」 + 첨부 a.pdf(1)·b.txt(2). */
  const own = (overrides: Partial<MessageResponse> = {}) =>
    createMessage({ id: 11, channelId: CH, authorId: ME_ID, authorName: 'me', body: '보고서', attachments: [att(1, 'a.pdf'), att(2, 'b.txt')], ...overrides })
  /** PATCH 기록 — 응답은 서버처럼 남긴 첨부·수정 시각을 싣는다. */
  const patch = (reply: () => Response) => record('patch', '/messaging/messages/11', reply)
  const open = (message: MessageResponse, handlers: HttpHandler[] = [], events?: ReturnType<typeof chatEvents>) =>
    openChannel(createChannel({ id: CH, member: true }), [message], { handlers, events: events?.handler })
  /** 수정 중 입력창 위 칩 목록. */
  const chips = () => screen.getByTestId('message-editor-attachments')
  /** 칩 목록에서 이름이 name 인 칩의 × 버튼 — 접근 이름에 파일명이 든다(WP-1865). */
  const removeChip = (name: string) => within(chips()).getByRole('button', { name: `${name} 첨부 제거` })

  test('수정을 열면 입력창 위에 첨부 칩 두 개(×)가 보이고 아래 첨부 목록의 파일은 숨는다', async () => {
    const { user } = open(own())
    expect(await screen.findByTestId('attachment-card-1')).toBeInTheDocument()
    await user.click(screen.getByTestId('message-edit-11'))
    expect(await screen.findByTestId('message-editor-11')).toBeInTheDocument()
    expect(within(chips()).getByTitle('a.pdf')).toBeInTheDocument()
    expect(within(chips()).getByTitle('b.txt')).toBeInTheDocument()
    expect(within(chips()).getAllByRole('button', { name: /첨부 제거$/ })).toHaveLength(2)
    // 칩 목록은 에디터 안(입력창 위)에 있다.
    expect(within(screen.getByTestId('message-editor-11')).getByTestId('message-editor-attachments')).toBeInTheDocument()
    expect(screen.queryByTestId('attachment-card-1')).not.toBeInTheDocument()
    expect(screen.queryByTestId('attachment-card-2')).not.toBeInTheDocument()
  })

  test('× 후 저장하면 {body, keepFileIds:[1]} 을 보내고 파일 하나와 (수정됨)이 보인다', async () => {
    const p = patch(() => HttpResponse.json(own({ attachments: [att(1, 'a.pdf')], editedAt: '2026-11-17T01:00:00Z' })))
    const { user } = open(own(), [p.handler])
    await user.click(await screen.findByTestId('message-edit-11'))
    await user.click(removeChip('b.txt'))
    expect(within(chips()).queryByTitle('b.txt')).not.toBeInTheDocument()
    // 본문은 그대로여도 파일을 뺐으면 「변경 없음」으로 닫지 않고 저장한다.
    await user.click(screen.getByTestId('message-editor-save-11'))
    await waitFor(() => expect(p.calls).toHaveLength(1))
    expect(p.calls[0]).toEqual({ body: '보고서', keepFileIds: [1] })
    await waitFor(() => expect(screen.queryByTestId('message-editor-11')).not.toBeInTheDocument())
    expect(screen.getByTestId('attachment-card-1')).toBeInTheDocument()
    expect(screen.queryByTestId('attachment-card-2')).not.toBeInTheDocument()
    expect(screen.getByTestId('message-edited-11')).toBeInTheDocument()
  })

  test('× 후 취소하면 PATCH 없이 두 파일이 그대로다', async () => {
    const p = patch(() => HttpResponse.json(own()))
    const { user } = open(own(), [p.handler])
    await user.click(await screen.findByTestId('message-edit-11'))
    await user.click(removeChip('a.pdf'))
    await user.click(screen.getByTestId('message-editor-cancel-11'))
    await waitFor(() => expect(screen.queryByTestId('message-editor-11')).not.toBeInTheDocument())
    expect(screen.getByTestId('attachment-card-1')).toBeInTheDocument()
    expect(screen.getByTestId('attachment-card-2')).toBeInTheDocument()
    expect(p.calls).toHaveLength(0)
    // 다시 열면 칩 두 개로 처음부터 시작한다(취소한 × 가 남지 않는다).
    await user.click(screen.getByTestId('message-edit-11'))
    expect(within(chips()).getAllByRole('button', { name: /첨부 제거$/ })).toHaveLength(2)
  })

  test('첨부만 있는 메시지에서 파일을 모두 빼면 저장이 비활성이다', async () => {
    const { user } = open(own({ body: '', attachments: [att(1, 'a.pdf')] }))
    await user.click(await screen.findByTestId('message-edit-11'))
    expect(screen.getByTestId('message-editor-save-11')).toBeEnabled()
    await user.click(removeChip('a.pdf'))
    expect(screen.queryByTestId('message-editor-attachments')).not.toBeInTheDocument()
    expect(screen.getByTestId('message-editor-save-11')).toBeDisabled()
  })

  test('첨부 없는 메시지 수정은 지금처럼 {body} 만 보낸다', async () => {
    const p = patch(() => HttpResponse.json(own({ body: '새 본문', attachments: [], editedAt: '2026-11-17T01:00:00Z' })))
    const { user } = open(own({ attachments: [] }), [p.handler])
    await user.click(await screen.findByTestId('message-edit-11'))
    expect(screen.queryByTestId('message-editor-attachments')).not.toBeInTheDocument()
    setRichText(screen.getByTestId('message-editor-input-11'), '새 본문')
    await user.click(screen.getByTestId('message-editor-save-11'))
    await waitFor(() => expect(p.calls).toHaveLength(1))
    expect(p.calls[0]).toEqual({ body: '새 본문' })
    expect(p.calls[0]).not.toHaveProperty('keepFileIds')
  })

  test('드라이브 링크만 남으면 본문이 비어도 저장할 수 있다', async () => {
    const p = patch(() => HttpResponse.json(own({ body: '', attachments: [], driveLinks: [driveLink(70, '회의록.txt')], editedAt: '2026-11-17T01:00:00Z' })))
    const { user } = open(own({ body: '', attachments: [att(1, 'a.pdf')], driveLinks: [driveLink(70, '회의록.txt')] }), [p.handler])
    await user.click(await screen.findByTestId('message-edit-11'))
    // 드라이브 링크는 칩으로 편집하지 않는다 — 수정 중에도 아래 목록에 그대로 보인다.
    expect(screen.getByTestId('message-drive-link-70')).toBeInTheDocument()
    await user.click(removeChip('a.pdf'))
    expect(screen.getByTestId('message-editor-save-11')).toBeEnabled()
    await user.click(screen.getByTestId('message-editor-save-11'))
    await waitFor(() => expect(p.calls).toHaveLength(1))
    expect(p.calls[0]).toEqual({ body: '', keepFileIds: [] })
  })

  test('첨부가 있어도 본문만 고치면 keepFileIds 없이 {body} 만 보낸다', async () => {
    // 다른 기기가 막 뺀 파일이 캐시에 남아 있어도 순수 글 수정은 첨부 목록과 무관하게 통과해야 한다.
    const p = patch(() => HttpResponse.json(own({ body: '보고서 v2', editedAt: '2026-11-17T01:00:00Z' })))
    const { user } = open(own(), [p.handler])
    await user.click(await screen.findByTestId('message-edit-11'))
    setRichText(screen.getByTestId('message-editor-input-11'), '보고서 v2')
    await user.click(screen.getByTestId('message-editor-save-11'))
    await waitFor(() => expect(p.calls).toHaveLength(1))
    expect(p.calls[0]).toEqual({ body: '보고서 v2' })
    expect(p.calls[0]).not.toHaveProperty('keepFileIds')
  })

  test('파일 없이 드라이브 링크만 있는 메시지에서 본문을 비우면 keepFileIds:[] 를 함께 보낸다', async () => {
    // 본문만 비운 {body:''} 는 서버가 빈 메시지로 400 — 링크로 남는 메시지라는 뜻으로 빈 keep 을 싣는다.
    const p = patch(() => HttpResponse.json(own({ body: '', attachments: [], driveLinks: [driveLink(70, '회의록.txt')], editedAt: '2026-11-17T01:00:00Z' })))
    const { user } = open(own({ body: '메모', attachments: [], driveLinks: [driveLink(70, '회의록.txt')] }), [p.handler])
    await user.click(await screen.findByTestId('message-edit-11'))
    setRichText(screen.getByTestId('message-editor-input-11'), '')
    expect(screen.getByTestId('message-editor-save-11')).toBeEnabled()
    await user.click(screen.getByTestId('message-editor-save-11'))
    await waitFor(() => expect(p.calls).toHaveLength(1))
    expect(p.calls[0]).toEqual({ body: '', keepFileIds: [] })
  })

  test('SSE 로 첨부가 줄면 편집 중 칩에서도 사라지고 저장 payload 에도 없다', async () => {
    const events = chatEvents()
    const p = patch(() => HttpResponse.json(own({ body: '보고서 수정', attachments: [att(1, 'a.pdf')], editedAt: '2026-11-17T01:00:00Z' })))
    const { user } = open(own(), [p.handler], events)
    await user.click(await screen.findByTestId('message-edit-11'))
    expect(within(chips()).getAllByRole('button', { name: /첨부 제거$/ })).toHaveLength(2)
    // 다른 기기에서 b.txt 를 뺀 수정이 SSE 로 온다.
    await events.push('messaging.message.updated', {
      channelId: CH, id: 11, body: '보고서', mentions: [], editedAt: '2026-11-17T00:30:00Z', attachments: [att(1, 'a.pdf')],
    })
    await waitFor(() => expect(within(chips()).queryByTitle('b.txt')).not.toBeInTheDocument())
    expect(within(chips()).getByTitle('a.pdf')).toBeInTheDocument()
    setRichText(screen.getByTestId('message-editor-input-11'), '보고서 수정')
    await user.click(screen.getByTestId('message-editor-save-11'))
    await waitFor(() => expect(p.calls).toHaveLength(1))
    // 내가 뺀 파일이 없고 본문에 글자가 있으니 본문만 보낸다 — keepFileIds 를 싣지 않아 캐시가 늦어도 400 이 나지 않는다.
    expect(p.calls[0]).toEqual({ body: '보고서 수정' })
  })

  test('저장이 400 이면 오류를 알리고 에디터와 칩 상태를 유지한다', async () => {
    const p = patch(() => HttpResponse.json({ message: '이 메시지에 붙은 첨부가 아닙니다' }, { status: 400 }))
    const { user } = open(own(), [p.handler])
    await user.click(await screen.findByTestId('message-edit-11'))
    await user.click(removeChip('b.txt'))
    await user.click(screen.getByTestId('message-editor-save-11'))
    expect(await screen.findByText('이 메시지에 붙은 첨부가 아닙니다')).toBeInTheDocument()
    expect(screen.getByTestId('message-editor-11')).toBeInTheDocument()
    expect(within(chips()).getByTitle('a.pdf')).toBeInTheDocument()
    expect(within(chips()).queryByTitle('b.txt')).not.toBeInTheDocument()
  })
})

// WP-2433 — messaging-phase4.spec.ts 에서 옮긴 판정: 수정됨·삭제됨 흐름, 삭제 뒤 행 포커스(WP-832), 멘션 전송 payload,
// 수정 실패 뒤 재시도·입력 보존(#124), 모두 지우면 저장 비활성(#151), 4000자 카운터(WP-513).
// E2E 에는 호버·스와이프·알림 스택 같은 실제 입력만 남는다.
describe('메시지 수정·삭제·멘션 (messaging-phase4 에서 옮김)', () => {
  // 삭제 지연(5s) 은 가짜 시계로 넘긴다 — 시간만 흐르게(shouldAdvanceTime) 해 user-event·MSW 가 멈추지 않게 한다.
  beforeEach(() => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
  })
  afterEach(() => {
    vi.useRealTimers()
  })

  /** 지연 삭제 대기(실행 취소 시간)를 지나게 한다. */
  const advanceUndoDelay = () =>
    act(async () => {
      await vi.advanceTimersByTimeAsync(UNDO_DELETE_DELAY_MS)
    })

  /** 본인 메시지 하나가 있는 채널 — 수정 판정용. */
  const editable = (body: string, id = 800, handlers: HttpHandler[] = []) =>
    openChannel(createChannel({ id: 201, name: '편집채널', member: true }), [
      createMessage({ id, channelId: 201, authorId: ME_ID, authorName: '나', body }),
    ], { handlers })

  test('본인 메시지를 수정하면 수정됨, 삭제하면 지연이 지난 뒤 (삭제됨) 으로 바뀐다', async () => {
    const patch = record('patch', '/messaging/messages/800', () => HttpResponse.json(createMessage({
      id: 800, channelId: 201, authorId: ME_ID, authorName: '나', body: '원본 수정됨', editedAt: '2026-06-02T01:00:00Z',
    })))
    const del = record('delete', '/messaging/messages/800')
    const { user } = editable('원본', 800, [patch.handler, del.handler])
    await user.click(await screen.findByTestId('message-edit-800'))
    setRichText(screen.getByTestId('message-editor-input-800'), '원본 수정됨')
    await user.click(screen.getByTestId('message-editor-save-800'))
    await waitFor(() => expect(patch.calls).toEqual([{ body: '원본 수정됨' }]))
    expect(await screen.findByTestId('message-edited-800')).toBeInTheDocument()
    expect(screen.getByTestId('message-body-800')).toHaveTextContent('원본 수정됨')

    await user.click(screen.getByTestId('message-delete-800'))
    expect(await screen.findByText('메시지를 삭제했습니다')).toBeInTheDocument()
    // 실행 취소 전에는 DELETE 가 나가지 않는다.
    expect(del.calls).toHaveLength(0)
    await advanceUndoDelay()
    await waitFor(() => expect(del.calls).toHaveLength(1))
    // 서버처럼 삭제 뒤 목록 재조회가 삭제됨을 돌려주는 대신, 캐시가 바로 (삭제됨) 마스킹한다.
    await waitFor(() => expect(screen.getByTestId('message-body-800')).toHaveTextContent('(삭제됨)'))
  })

  // WP-832: 키보드로 지운 메시지가 「(삭제됨)」으로 다시 그려지며 삭제 버튼이 사라져 포커스가 body 로 빠졌다 — 그 메시지 행으로 잇는다.
  test('키보드로 메시지를 지우면 (삭제됨) 이 된 그 메시지 행이 포커스를 받는다', async () => {
    const { user } = editable('살아남을 메시지', 830, [record('delete', '/messaging/messages/830').handler])
    const del = await screen.findByTestId('message-delete-830')
    act(() => del.focus())
    await user.keyboard('{Enter}')
    expect(await screen.findByText('메시지를 삭제했습니다')).toBeInTheDocument()
    await advanceUndoDelay()
    await waitFor(() => expect(screen.getByTestId('message-body-830')).toHaveTextContent('(삭제됨)'))
    expect(screen.getByTestId('message-830')).toHaveFocus()
  })

  test('멘션을 골라 전송하면 payload 에 <@2> 가 실리고 서버 응답의 멘션 칩이 그려진다', async () => {
    const post = record('post', '/messaging/channels/200/messages', () => HttpResponse.json(createMessage({
      id: 700, channelId: 200, authorId: ME_ID, authorName: '나', body: '<@2> ',
      mentions: [{ id: 2, username: 'bob', name: '밥', kind: 'HUMAN' }],
    }), { status: 201 }))
    const { user } = openChannel(createChannel({ id: 200, name: '멘션채널', member: true }), [], {
      handlers: [post.handler],
      members: { 200: [createChannelMember({ userId: ME_ID, name: '나' }), createChannelMember({ userId: 2, name: '밥' })] },
    })
    const composer = await screen.findByTestId('message-composer-input')
    // @ 뒤 이름 일부를 넣으면 후보가 뜬다 — 멘션 자동완성은 비동기로 시작하니 자리 잡을 때까지 기다린다.
    await act(async () => {
      const editor = editorOf(composer)
      editor.commands.focus('end')
      editor.commands.insertContent('@밥')
    })
    expect(await screen.findByTestId('chat-mention-option-2')).toBeInTheDocument()
    await act(async () => {
      fireEvent.keyDown(composer, { key: 'Enter' })
    })
    await waitFor(() => expect(screen.queryByTestId('chat-mention-option-2')).not.toBeInTheDocument())
    await user.click(screen.getByTestId('message-composer-submit'))
    await waitFor(() => expect(post.calls).toHaveLength(1))
    expect((post.calls[0] as { body: string }).body).toContain('<@2>')
    expect(await screen.findByTestId('message-body-700')).toBeInTheDocument()
    expect(screen.getByTestId('mention-chip-2')).toHaveTextContent('@밥')
  })

  // #124: 수정 실패(500) 때 에디터가 강제로 닫히지 않고 입력을 보존하며, 보존된 내용으로 재시도하면 성공한다.
  test('수정 실패(500) 시 에디터 유지 + 수정 내용 보존 + 재시도 성공 — 수정칸·작성칸 접근 이름이 다르다(WP-831)', async () => {
    let failNext = true
    const payloads: unknown[] = []
    const { user } = editable('원본메시지', 900, [
      http.patch(`${API}/messaging/messages/900`, async ({ request }) => {
        const payload = (await request.json()) as { body: string }
        if (failNext) {
          failNext = false
          return HttpResponse.json({ message: '수정 서버 오류' }, { status: 500 })
        }
        payloads.push(payload)
        return HttpResponse.json(createMessage({
          id: 900, channelId: 201, authorId: ME_ID, authorName: '나', body: payload.body, editedAt: '2026-06-07T01:00:00Z',
        }))
      }),
    ])
    await user.click(await screen.findByTestId('message-edit-900'))
    const editor = await screen.findByTestId('message-editor-input-900')
    expect(editor).toHaveAccessibleName('메시지 수정')
    expect(screen.getByTestId('message-composer-input')).toHaveAccessibleName('채팅 메시지 작성')
    setRichText(editor, '원본메시지_수정중인내용')
    await user.click(screen.getByTestId('message-editor-save-900'))
    expect(await screen.findByText('수정 서버 오류')).toBeInTheDocument()
    expect(screen.getByTestId('message-editor-900')).toBeInTheDocument()
    expect(editor).toHaveTextContent('원본메시지_수정중인내용')

    await user.click(screen.getByTestId('message-editor-save-900'))
    await waitFor(() => expect(payloads).toEqual([{ body: '원본메시지_수정중인내용' }]))
    await waitFor(() => expect(screen.queryByTestId('message-editor-900')).not.toBeInTheDocument())
    expect(screen.getByTestId('message-body-900')).toHaveTextContent('원본메시지_수정중인내용')
  })

  // #151: 내용을 모두 지우면 저장이 비활성이고, 다시 쓰면 활성으로 돌아온다(양성 대조).
  test('인라인 편집 — 내용을 모두 지우면 저장 버튼이 비활성화된다', async () => {
    const { user } = editable('원본메시지', 901)
    await user.click(await screen.findByTestId('message-edit-901'))
    const save = screen.getByTestId('message-editor-save-901')
    expect(save).toBeEnabled()
    setRichText(screen.getByTestId('message-editor-input-901'), '')
    await waitFor(() => expect(save).toBeDisabled())
    setRichText(screen.getByTestId('message-editor-input-901'), '다시 씀')
    await waitFor(() => expect(save).toBeEnabled())
  })

  // WP-513: 수정 편집기도 작성창처럼 4000자를 넘으면 카운터가 보이고 저장이 막힌다(서버 400 대신) — Enter 경로도 막힌다.
  test('인라인 편집 — 4000자를 넘기면 카운터가 뜨고 저장·Enter 가 막힌다', async () => {
    const patch = record('patch', '/messaging/messages/902', () => HttpResponse.json(createMessage({ id: 902, channelId: 201 })))
    const { user } = editable('원본', 902, [patch.handler])
    await user.click(await screen.findByTestId('message-edit-902'))
    const input = screen.getByTestId('message-editor-input-902')
    setRichText(input, '가'.repeat(4001))
    await waitFor(() => expect(within(screen.getByTestId('message-editor-input-902-wrap')).getByTestId('char-count')).toHaveTextContent('4001 / 4000'))
    expect(screen.getByTestId('message-editor-save-902')).toBeDisabled()
    await act(async () => {
      fireEvent.keyDown(input, { key: 'Enter' })
    })
    // 부재 확인 — 저장 요청이 비동기로 나갈 틈(고정 100ms)을 준 뒤 없음을 본다. 아래 양성 대조가 같은 경로로 요청이 나감을 보장한다.
    await new Promise((r) => setTimeout(r, 100))
    expect(patch.calls).toHaveLength(0)
    // 양성 대조 — 4000자 이하로 줄이면 카운터가 사라지고 저장이 열리며, 같은 Enter 경로로 저장 요청이 나간다.
    setRichText(input, '가'.repeat(10))
    await waitFor(() => expect(screen.getByTestId('message-editor-save-902')).toBeEnabled())
    await act(async () => {
      fireEvent.keyDown(input, { key: 'Enter' })
    })
    await waitFor(() => expect(patch.calls).toHaveLength(1))
  })
})
