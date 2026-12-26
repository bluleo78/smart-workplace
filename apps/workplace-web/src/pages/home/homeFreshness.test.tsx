// 홈 신선도(캐시 무효화) — 페이지 테스트(WP-2419). 메일함·채팅에서 한 일이 홈 위젯·KPI 에 즉시 반영되는지(#444·#474).
// E2E 에서 옮김 — e2e/pages/home.spec.ts (동기화 후 안 읽은 메일 위젯 #444, 메일 읽음 후 회신 필요 KPI #474).
// 홈 → 메일 → 홈 은 여러 화면을 넘나드는 흐름이라 renderPage 로 띄운다. 쿼리 캐시가 이어져야(풀 리로드 금지) 무효화만이 재조회를 만든다 —
// 홈 요약 쿼리는 staleTime 30초라, 무효화가 없으면 복귀해도 옛 값이 남는다.
// 마지막 묶음은 홈을 열어 둔 채 메시징 SSE 프레임이 와도 「대화」 위젯이 새로고침 없이 바뀌는지(WP-3632) 본다 — 앱 셸이 SSE 를 구독한다.
import { screen, waitFor, within } from '@testing-library/react'
import { http, HttpResponse } from 'msw'
import { describe, expect, test } from 'vitest'

import { dashboardServer, layout, mail as baseMail, widgetHandlers } from '@/test/kits/home/dashboardKit-b1'
import { mailBaseHandlers } from '@/test/kits/mail/testkit-b4'
import { controllableEvents } from '@/test/kits/projects/issueDetailEvents'
import { PAGE_LOAD_TIMEOUT, renderPage } from '@/test/renderPage'
import type { MailSummary, MessagingSummary } from '@/types/dashboard'

import { detail as mailDetail, summary as mailRow } from '../../../e2e/factories/mail.factory'

/** 메일함 진입·상세에 필요한 조회 — 계정 1·목록 1건(id 10). */
const mailHandlers = () => [...mailBaseHandlers({ messages: [mailRow()] })]

test('메일함에서 동기화하면 홈으로 돌아왔을 때 안 읽은 메일 위젯이 새 카운트·새 메일을 그린다 (#444)', async () => {
  let synced = false
  const dash = dashboardServer(layout(['unread_mail']))
  // 동기화 전 2건 → 동기화 후 3건(새 메일 '긴급 공지' 추가).
  const summary = (): MailSummary =>
    synced
      ? {
          unreadCount: 3,
          needsReplyCount: 0,
          classificationActive: false,
          recent: [
            { id: 200, accountId: 1, subject: '긴급 공지', fromAddress: 'ceo@example.com', fromName: '대표', snippet: null, receivedAt: '2026-06-16T02:00:00Z', seen: false, hasAttachment: false, aiCategory: null, aiNeedsReply: null },
            ...baseMail().recent,
          ],
        }
      : baseMail()
  const { user, location } = renderPage('/', {
    handlers: [
      http.get('/api/v1/me/mail-summary', () => HttpResponse.json(summary())),
      http.post('/api/v1/mail/accounts/1/sync', () => {
        synced = true
        return HttpResponse.json({ fetched: 1, saved: 1 })
      }),
      ...mailHandlers(),
      ...dash.handlers,
      ...widgetHandlers(),
    ],
  })

  // 1) 홈 진입 — 동기화 전 상태(안 읽음 2).
  const widget = await screen.findByTestId('dash-mail', {}, { timeout: PAGE_LOAD_TIMEOUT })
  await waitFor(() => expect(widget).toHaveTextContent('안 읽음 2'))

  // 2) 레일 「메일」 → 메일함으로 SPA 이동. 메일을 열지 않는다 — 열어서 읽으면 읽음 처리 무효화로 요약이 갱신돼 동기화 무효화를 가린다.
  await user.click(screen.getByTestId('rail-link-/mail'))
  await waitFor(() => expect(location()).toMatch(/^\/mail(\/1)?$/))

  // 3) 동기화 → 성공(saved:1) → ['mail-summary'] 무효화.
  await user.click(await screen.findByTestId('mail-sync'))
  expect(await screen.findByText('새 메일 1건을 받았습니다')).toBeInTheDocument()

  // 4) 앱 레일 홈 링크로 SPA 복귀 — 위젯 재마운트 시 무효화된 캐시를 재조회해 3건.
  await user.click(screen.getByTestId('rail-link-/'))
  await waitFor(() => expect(location()).toBe('/'))
  const back = await screen.findByTestId('dash-mail')
  await waitFor(() => expect(back).toHaveTextContent('안 읽음 3'))
  expect(back).toHaveTextContent('긴급 공지')
})

test('메일을 열어 읽으면 홈으로 돌아왔을 때 회신 필요 KPI 가 줄어든 값으로 갱신된다 (#474)', async () => {
  let messageRead = false
  const dash = dashboardServer(layout(['synthesis']))
  const { user, location } = renderPage('/', {
    handlers: [
      // 읽기 전 안 읽음 3·회신 필요 2 → 메시지 상세를 가져온 뒤 2·1.
      http.get('/api/v1/me/mail-summary', () =>
        HttpResponse.json({ unreadCount: messageRead ? 2 : 3, needsReplyCount: messageRead ? 1 : 2, classificationActive: true, recent: [] } satisfies MailSummary),
      ),
      http.get('/api/v1/mail/messages/10', () => {
        messageRead = true
        return HttpResponse.json(mailDetail())
      }),
      ...mailHandlers(),
      ...dash.handlers,
      ...widgetHandlers(),
    ],
  })

  // 1) 홈 진입 — 분류 활성 → 「회신 필요 2건」 KPI.
  const counts = await screen.findByTestId('dashboard-counts', {}, { timeout: PAGE_LOAD_TIMEOUT })
  const replyLink = (n: number) => within(counts).findByRole('link', { name: new RegExp(`회신 필요 ${n}건`) })
  await user.click(await replyLink(2))
  await waitFor(() => expect(location()).toBe('/mail/1'))

  // 2) 메시지 행 클릭 → 상세 조회 → messageRead=true → useMailMessage 가 요약 캐시를 무효화한다.
  await user.click(await screen.findByTestId('mail-row-10'))
  expect(await screen.findByTestId('mail-detail')).toBeInTheDocument()

  // 3) 레일 홈 링크로 SPA 복귀 — 무효화된 요약을 재조회해 1건.
  await user.click(screen.getByTestId('rail-link-/'))
  await waitFor(() => expect(location()).toBe('/'))
  const back = await screen.findByTestId('dashboard-counts')
  expect(await within(back).findByRole('link', { name: /회신 필요 1건/ })).toBeInTheDocument()
})

// #447 — 위젯 메일 행을 누르면 메일함 목록이 아니라 「그 메일의 상세」가 열려야 한다(href 만 보면 라우트가 맞아도 상세가 안 열리는 경우를 놓친다).
// 홈 → 행 클릭 → 메일 화면 상세 렌더까지 이어서 본다(E2E home.spec 에서 옮김, WP-2419).
test('안 읽은 메일 위젯 행 클릭 → 해당 메일 상세가 열린다 (#447)', async () => {
  const dash = dashboardServer(layout(['unread_mail']))
  const { user, location } = renderPage('/', {
    handlers: [
      http.get('/api/v1/me/mail-summary', () => HttpResponse.json(baseMail())),
      http.get('/api/v1/mail/messages/100', () => HttpResponse.json(mailDetail({ id: 100, subject: '월간 보고서' }))),
      ...mailHandlers(),
      ...dash.handlers,
      ...widgetHandlers(),
    ],
  })
  const widget = await screen.findByTestId('dash-mail', {}, { timeout: PAGE_LOAD_TIMEOUT })
  await user.click((await within(widget).findAllByTestId('dash-mail-row'))[0])
  await waitFor(() => expect(location()).toBe('/mail/1?messageId=100'))
  const detail = await screen.findByTestId('mail-detail')
  expect(detail).toHaveTextContent('월간 보고서')
})

describe('홈을 열어 둔 채 오는 메시징 이벤트 — 「대화」 위젯 (WP-3632)', () => {
  /** 최근 채널 대화 1건짜리 요약 — 마지막 메시지 미리보기와 안 읽은 대화 수만 바꿔 쓴다. */
  const conversations = (preview: string, unread: number): MessagingSummary => ({
    unreadConversationCount: unread,
    needsReplyCount: 0,
    aiAttentionCount: 0,
    attentionCount: unread,
    recent: [
      {
        kind: 'CHANNEL', conversationId: 1, label: '#dev', lastAuthorName: '박서연', lastMessagePreview: preview,
        lastMessageAt: new Date().toISOString(), unreadCount: unread, mentioned: false, needsReply: false, newThreadReplyCount: 0, aiReason: null,
      },
    ],
  })

  /** 대화 위젯만 둔 홈을 띄운다. 요약 응답은 server 를 고쳐 바꾸고, 프레임은 events.push 로 밀어 넣는다. */
  async function openHome(initial: MessagingSummary) {
    const server = { summary: initial, failing: false }
    const events = controllableEvents()
    renderPage('/', {
      handlers: [
        // widgetHandlers 의 빈 요약보다 앞에 둬야 이 핸들러가 답한다.
        http.get('/api/v1/me/messaging-summary', () => {
          return server.failing ? HttpResponse.json({ message: '서버 오류' }, { status: 500 }) : HttpResponse.json(server.summary)
        }),
        events.handler,
        ...dashboardServer(layout(['recent_chats'])).handlers,
        ...widgetHandlers(),
      ],
    })
    const widget = () => screen.getByTestId('dash-chat')
    await screen.findByTestId('dash-chat', {}, { timeout: PAGE_LOAD_TIMEOUT })
    return { server, events, widget }
  }

  const frame = (event: string, data: object) => `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`
  const createdFrame = frame('messaging.message.created', { id: 100, channelId: 1, parentMessageId: null, authorId: 2, authorName: '박서연', body: '새 메시지' })

  test('홈을 열어 둔 채 새 메시지가 오면 대화 위젯의 미리보기와 안 읽음 수가 바뀐다', async () => {
    const { server, events, widget } = await openHome(conversations('옛 메시지', 0))
    expect(widget()).toHaveTextContent('안 읽음 0')
    expect(widget()).toHaveTextContent('옛 메시지')

    server.summary = conversations('새 메시지', 1)
    await events.push(createdFrame)

    await waitFor(() => expect(widget()).toHaveTextContent('안 읽음 1'))
    expect(widget()).toHaveTextContent('새 메시지')
    expect(widget()).not.toHaveTextContent('옛 메시지')
  })

  test('홈을 열어 둔 채 메시지가 지워지면 그 내용이 대화 위젯에서 사라진다', async () => {
    const { server, events, widget } = await openHome(conversations('지울 메시지', 0))
    expect(widget()).toHaveTextContent('지울 메시지')

    server.summary = conversations('앞 메시지', 0)
    await events.push(frame('messaging.message.deleted', { channelId: 1, id: 100 }))

    await waitFor(() => expect(widget()).not.toHaveTextContent('지울 메시지'))
    expect(widget()).toHaveTextContent('앞 메시지')
  })

  test('다시 받기가 실패하면 안내를 보이고 다음 이벤트가 성공하면 돌아온다', async () => {
    const { server, events, widget } = await openHome(conversations('앞 내용', 0))

    // 재조회 실패는 홈 위젯 공통 규칙대로 안내를 보인다 — 낡은(지워졌을 수 있는) 내용을 표시 없이 남기지 않는다.
    server.failing = true
    await events.push(createdFrame)
    expect(await screen.findByTestId('dash-chat-error')).toBeInTheDocument()

    server.failing = false
    server.summary = conversations('새 메시지', 1)
    await events.push(createdFrame)
    await waitFor(() => expect(widget()).toHaveTextContent('새 메시지'))
    expect(screen.queryByTestId('dash-chat-error')).not.toBeInTheDocument()
  })
})
