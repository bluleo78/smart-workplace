// 모바일 U4 메시지 작업 시트(WP-665) — 페이지 테스트(WP-981).
// 삭제된 메시지의 작업 시트에 이모지 줄이 없다는 조건부 렌더는 브라우저 없이 판정되므로 e2e/pages/mobile/uiux-u4.spec.ts 에서 옮겼다.
// WP-2432: 본인 메시지 수정(에디터 포커스)·삭제 실행 취소(5초 뒤에도 DELETE 없음)·이슈 채팅 시트 항목·이슈 채팅 드로워의 ?chat=1·뒤로 가기·‹,
// 새 메시지의 제목·Enter 줄바꿈·보내기 → DM replace, 이슈 채팅 입력 안내도 같은 파일로 옮겼다.
// 시트는 길게 누르기 판정(450ms)을 가짜 타이머로 넘기거나 스크린리더용 「메시지 작업」 버튼(A1)으로 연다 — 같은 시트다.
// 실제 손가락 길게 누르기·발동 뒤 click 억제(@input), 터치 크기·가로 넘침(@layout)은 E2E 에 남는다.
// 앱 셸을 보지 않으므로 채널·이슈 상세·채팅 라우트만 renderScreen 으로 띄운다(WP-1002).
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react'
import { http, HttpResponse } from 'msw'
import { useState } from 'react'
import { describe, expect, test, vi } from 'vitest'

import { MessageList } from '@/components/chat/MessageList'
import { ChatComposer } from '@/pages/projects/components/chat/ChatComposer'
import { ChatMessageList } from '@/pages/projects/components/chat/ChatMessageList'
import { API, renderChat } from '@/test/kits/chat/testkit-b5'
import { channelMessageHandlers, ISSUE_KEY, issueChatHandlers } from '@/test/kits/mobile/chatHistory'
import { renderMobileRoute, renderMobileScreen } from '@/test/kits/mobile/mobileScreen'
import { server } from '@/test/msw/server'
import { settleAbsence } from '@/test/nextFrames'
import { settleHistory } from '@/test/renderPage'
import { renderScreen } from '@/test/renderScreen'
import { testAuthValue } from '@/test/renderWithProviders'
import { mockViewport } from '@/test/viewport'

import { createChatMessage } from '../../../e2e/factories/chat.factory'
import { createDm, createDmParticipant, createMessage } from '../../../e2e/factories/messaging.factory'
import ChannelPage from '../chat/ChannelPage'
import IssueDetailPage from '../projects/IssueDetailPage'

// 터치 셸 — 툴바 대신 작업 시트를 쓰는 조건.
mockViewport()

test('삭제된 메시지엔 「메시지 작업」 단추가 없고 길게 눌러도 시트가 열리지 않는다 — 살아 있는 메시지는 열린다 (WP-665, WP-2716)', async () => {
  const deleted = createMessage({
    id: 30, channelId: 1, authorId: 20, authorName: '동료', body: '(삭제됨)', deleted: true, replyCount: 1, createdAt: '2026-09-30T03:00:00Z',
  })
  const alive = createMessage({
    id: 31, channelId: 1, authorId: 20, authorName: '동료', body: '살아 있는 메시지', createdAt: '2026-09-30T03:01:00Z',
  })
  const { user } = renderMobileRoute('/chat/channels/:id', <ChannelPage />, { path: '/chat/channels/1', handlers: channelMessageHandlers([deleted, alive]) })
  const row = await screen.findByTestId('message-30')
  const aliveRow = await screen.findByTestId('message-31')
  // 삭제된 메시지는 열 작업이 없어(WP-2716: 스레드 답글 막음, WP-665: 반응 불가) 접근성 단추도 시트도 없다.
  expect(within(row).queryByRole('button', { name: '메시지 작업' })).not.toBeInTheDocument()
  longPressBody('message-body-30')
  await settleAbsence()
  expect(screen.queryByTestId('message-action-sheet')).not.toBeInTheDocument()
  // 대조 — 살아 있는 메시지는 같은 길로 시트가 열린다.
  await user.click(within(aliveRow).getByRole('button', { name: '메시지 작업' }))
  expect(await screen.findByTestId('message-action-sheet')).toBeInTheDocument()
})

// 열려 있는 시트의 대상이 실시간으로 삭제되면 빈 시트가 남지 않고 닫힌다(WP-2716).
test('열린 작업 시트의 대상이 삭제되면 시트가 닫힌다 (WP-2716)', async () => {
  const alive = createMessage({ id: 41, channelId: 1, authorId: 20, authorName: '동료', body: '곧 지워질 메시지', createdAt: '2026-09-30T03:00:00Z' })
  let setDeleted: (v: boolean) => void = () => {}
  function Harness() {
    const [deleted, set] = useState(false)
    setDeleted = set
    return <MessageList channelId={1} currentUserId={1} members={[]} messages={[deleted ? { ...alive, deleted: true, body: '' } : alive]} />
  }
  server.use(http.get(`${API}/app-links/hosts`, () => HttpResponse.json([])), http.get(`${API}/app-links`, () => HttpResponse.json([])))
  const { user } = renderScreen(<Harness />)
  await user.click(await screen.findByRole('button', { name: '메시지 작업' }))
  expect(await screen.findByTestId('message-action-sheet')).toBeInTheDocument()
  act(() => setDeleted(true))
  await waitFor(() => expect(screen.queryByTestId('message-action-sheet')).not.toBeInTheDocument())
})

// 이슈 채팅도 같은 규칙 — 시트를 연 본인 메시지가 실시간으로 삭제되면 시트가 닫힌다(WP-2716).
test('이슈 채팅 열린 시트의 대상이 삭제되면 시트가 닫힌다 (WP-2716)', async () => {
  const mine = createChatMessage({ id: 51, authorId: 1, body: '곧 지워질 내 메시지', createdAt: '2026-09-30T03:00:00Z' })
  let setDeleted: (v: boolean) => void = () => {}
  function Harness() {
    const [deleted, set] = useState(false)
    setDeleted = set
    return (
      <ChatMessageList
        messages={[deleted ? { ...mine, deleted: true, body: '' } : mine]}
        currentUserId={1}
        hasMore={false}
        isFetchingMore={false}
        onLoadMore={() => {}}
        onEdit={() => {}}
        onDelete={() => {}}
        onMarkRead={() => {}}
        editingMessageId={null}
        renderEditor={() => null}
        questionWorks={new Map()}
      />
    )
  }
  const { user } = renderScreen(<Harness />)
  await user.click(await screen.findByRole('button', { name: '메시지 작업' }))
  expect(await screen.findByTestId('message-action-sheet')).toBeInTheDocument()
  act(() => setDeleted(true))
  await waitFor(() => expect(screen.queryByTestId('message-action-sheet')).not.toBeInTheDocument())
})

/**
 * 메시지 본문을 길게 누른다 — 터치 pointerdown 뒤 판정 시간(450ms)을 가짜 타이머로 넘기고, 끝나면 실제 타이머로 돌려놓는다.
 * 타이머를 이 안에만 가짜로 두는 이유: 시트·에디터 포커스처럼 실제 타이머가 필요한 단언이 뒤따르기 때문이다.
 */
function longPressBody(testId: string) {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  try {
    fireEvent.pointerDown(screen.getByTestId(testId), { pointerType: 'touch', button: 0, clientX: 10, clientY: 10 })
    act(() => {
      vi.advanceTimersByTime(450)
    })
  } finally {
    vi.useRealTimers()
  }
}

describe('H1 본인 메시지 수정·삭제 실행 취소(팀 채팅)', () => {
  test('수정은 인라인 에디터에 포커스, 삭제는 실행 취소하면 5초가 지나도 DELETE 가 없다', async () => {
    const deletes: string[] = []
    const { user } = renderMobileRoute('/chat/channels/:id', <ChannelPage />, {
      path: '/chat/channels/1',
      handlers: [
        ...channelMessageHandlers(),
        http.delete(`${API}/messaging/messages/11`, () => {
          deletes.push('11')
          return new HttpResponse(null, { status: 204 })
        }),
      ],
    })
    await screen.findByTestId('message-body-11')

    longPressBody('message-body-11')
    const sheet = await screen.findByTestId('message-action-sheet')
    // 파괴적 작업만 빨간 글자(text-destructive) — jsdom 은 계산 색을 못 재서 클래스로 본다.
    expect(within(sheet).getByTestId('message-action-delete')).toHaveClass('text-destructive')
    expect(within(sheet).getByTestId('message-action-edit')).not.toHaveClass('text-destructive')
    fireEvent.click(within(sheet).getByTestId('message-action-edit'))
    await waitFor(() => expect(screen.getByTestId('message-editor-input-11')).toHaveFocus())
    await user.click(screen.getByTestId('message-editor-cancel-11'))
    await waitFor(() => expect(screen.queryByTestId('message-editor-input-11')).not.toBeInTheDocument())

    longPressBody('message-body-11')
    const deleteRow = await screen.findByTestId('message-action-delete')
    // 토스트의 자동 닫힘 타이머(5초 = UNDO_DELETE_DELAY_MS)를 토스트가 뜨기 전부터 가짜로 — 실행 취소를 누른 뒤 그 시간을 넘겨 흘린다.
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    try {
      fireEvent.click(deleteRow)
      await act(async () => {
        await vi.advanceTimersByTimeAsync(100)
      })
      expect(screen.getByText('메시지를 삭제했습니다')).toBeInTheDocument()
      fireEvent.click(screen.getByRole('button', { name: '실행 취소' }))
      act(() => {
        vi.advanceTimersByTime(5500)
      })
    } finally {
      vi.useRealTimers()
    }
    await settleAbsence()
    expect(deletes).toEqual([])
    expect(screen.getByTestId('message-body-11')).toBeInTheDocument()
  })
})

describe('H2 이슈 채팅 드로워', () => {
  /** 이슈 MOB-1 상세를 연다 — 채팅 스레드는 issueChatHandlers(501 타인·502 본인). */
  const openIssue = (path: string) =>
    renderMobileRoute('/projects/:key/issues/:number', <IssueDetailPage />, { path, handlers: issueChatHandlers() })
  const DETAIL = `/projects/${ISSUE_KEY}/issues/1`

  test('채팅 아이콘으로 열면 ?chat=1, 시스템 뒤로 가기는 드로워만 닫고 상세에 머문다. ‹ 로 닫아도 같고 히스토리에 chat=1 이 남지 않는다', async () => {
    const { user, location } = openIssue(DETAIL)
    await user.click(await screen.findByTestId('issue-chat-open'))
    const drawer = await screen.findByTestId('issue-chat-drawer')
    expect(location()).toBe(`${DETAIL}?chat=1`)
    expect(within(drawer).getByTestId('issue-chat-drawer-title')).toHaveTextContent(`${ISSUE_KEY}-1 채팅`)
    // 모바일 헤더는 ‹ 가 닫기 — 기본 X(닫기) 단추는 없다.
    expect(within(drawer).queryByRole('button', { name: /^닫기$/ })).not.toBeInTheDocument()

    act(() => window.history.back())
    await settleHistory()
    await waitFor(() => expect(screen.queryByTestId('issue-chat-drawer')).not.toBeInTheDocument())
    expect(location()).toBe(DETAIL)

    // ‹ 로 닫아도 같은 결과 — 열 때 쌓은 항목을 되돌린다(히스토리 항목 수가 열기 전과 같다).
    const idx = (window.history.state as { idx?: number }).idx
    await user.click(screen.getByTestId('issue-chat-open'))
    await screen.findByTestId('issue-chat-drawer')
    await user.click(screen.getByTestId('issue-chat-drawer-back'))
    await settleHistory()
    await waitFor(() => expect(screen.queryByTestId('issue-chat-drawer')).not.toBeInTheDocument())
    expect(location()).toBe(DETAIL)
    expect((window.history.state as { idx?: number }).idx).toBe(idx)
  })

  test('?chat=1 딥링크는 드로워가 열린 채 진입하고, ‹ 는 파라미터만 지우고 상세에 남는다', async () => {
    const { user, location } = openIssue(`${DETAIL}?chat=1`)
    await screen.findByTestId('issue-chat-drawer')
    await user.click(screen.getByTestId('issue-chat-drawer-back'))
    await settleHistory()
    await waitFor(() => expect(screen.queryByTestId('issue-chat-drawer')).not.toBeInTheDocument())
    expect(location()).toBe(DETAIL)
    expect(screen.getByTestId('issue-title-heading')).toBeInTheDocument()
  })

  // 이슈 채팅 시트(이모지 줄 없음) — 본인은 복사·수정·삭제, 타인은 복사만. 「수정」 은 시트를 닫고 에디터에 포커스.
  test('본인 메시지 시트는 복사·수정·삭제(이모지 줄 없음), 수정하면 에디터에 포커스. 타인 메시지는 복사만', async () => {
    const { user } = openIssue(`${DETAIL}?chat=1`)
    const button = (id: number) => within(screen.getByTestId(`chat-message-${id}`)).getByRole('button', { name: '메시지 작업' })
    // 터치 셸 — 호버 툴바 대신 본문 길게 누르기(또는 ⋯ 접근성 버튼)가 시트를 연다.
    await screen.findByTestId('chat-message-body-502')
    expect(screen.queryByTestId('chat-message-toolbar-502')).not.toBeInTheDocument()
    longPressBody('chat-message-body-502')
    let sheet = await screen.findByTestId('message-action-sheet')
    expect(within(sheet).getByTestId('message-action-copy')).toBeInTheDocument()
    expect(within(sheet).getByTestId('message-action-edit')).toBeInTheDocument()
    expect(within(sheet).getByTestId('message-action-delete')).toBeInTheDocument()
    expect(within(sheet).queryByTestId('message-action-react-more')).not.toBeInTheDocument()
    await user.click(within(sheet).getByTestId('message-action-edit'))
    await waitFor(() => expect(screen.queryByTestId('message-action-sheet')).not.toBeInTheDocument())
    await waitFor(() => expect(screen.getByTestId('chat-message-editor-input')).toHaveFocus())
    await user.click(screen.getByTestId('chat-message-editor-cancel'))
    await waitFor(() => expect(screen.queryByTestId('chat-message-editor-input')).not.toBeInTheDocument())

    await user.click(button(501))
    sheet = await screen.findByTestId('message-action-sheet')
    expect(within(sheet).getByTestId('message-action-copy')).toBeInTheDocument()
    expect(within(sheet).queryByTestId('message-action-edit')).not.toBeInTheDocument()
    expect(within(sheet).queryByTestId('message-action-delete')).not.toBeInTheDocument()
  })
})

describe('M1~M4 새 메시지·입력', () => {
  const DM_ID = 77
  const me = { user: { ...testAuthValue.user!, name: '나' } }

  test('M1: 헤더 제목은 "새 메시지"(모듈 제목 "채팅" 바 대신), 본문 라벨은 스크린리더 전용(sr-only)', async () => {
    renderChat('/chat/new', { auth: me })
    expect(await screen.findByTestId('mobile-back-title')).toHaveTextContent('새 메시지')
    expect(screen.getAllByTestId('mobile-back')).toHaveLength(1)
    // 본문의 "새 메시지" 라벨은 시각적으로 두 번 보이지 않게 sr-only(1px 상자) — jsdom 은 크기를 못 재서 클래스로 본다.
    const label = screen.getByTestId('new-message-label')
    expect(label).toHaveTextContent('새 메시지')
    expect(label).toHaveClass('sr-only')
  })

  test('M2·M4: Enter 는 줄바꿈, 보내기 버튼만 전송 → DM 으로 replace 이동(히스토리 항목이 늘지 않음)', async () => {
    const dm = createDm({ id: DM_ID, participants: [createDmParticipant({ userId: 1, name: '나' }), createDmParticipant({ userId: 2, name: '밥' })] })
    let created = false
    const sends: { body: string }[] = []
    const view = renderChat('/chat/new', {
      auth: me,
      handlers: [
        http.get(`${API}/members`, () => HttpResponse.json({ content: [{ userId: 2, name: '밥', username: 'bob@example.com', kind: 'HUMAN' }], totalElements: 1 })),
        http.get(`${API}/messaging/dms`, () => HttpResponse.json(created ? [dm] : [])),
        http.post(`${API}/messaging/dms`, () => {
          created = true
          return HttpResponse.json(dm, { status: 201 })
        }),
        http.post(`${API}/messaging/channels/${DM_ID}/messages`, async ({ request }) => {
          const body = (await request.json()) as { body: string }
          sends.push(body)
          return HttpResponse.json(createMessage({ id: 9, channelId: DM_ID, authorId: 1, body: body.body }), { status: 201 })
        }),
      ],
    })
    const input = await screen.findByTestId('new-message-recipient-input')
    await view.user.click(input)
    await view.user.paste('밥')
    await view.user.click(await screen.findByTestId('member-search-row-2'))
    expect(await screen.findByTestId('recipient-chip-2')).toBeInTheDocument()
    const lengthBefore = window.history.length

    await view.user.click(await screen.findByTestId('message-composer-input'))
    await view.user.keyboard('첫 줄{Enter}둘째 줄')
    // Enter 로는 전송되지 않았다(줄바꿈만) — 아직 작성 화면.
    expect(view.location()).toBe('/chat/new')
    expect(sends).toEqual([])

    await view.user.click(screen.getByTestId('message-composer-submit'))
    await waitFor(() => expect(view.location()).toBe(`/chat/dms/${DM_ID}`))
    expect(sends.map((s) => s.body)).toEqual(['첫 줄\n둘째 줄'])
    expect(window.history.length).toBe(lengthBefore)
  })

  test('M4: 이슈 채팅 입력 안내는 "메시지를 입력하세요"(Shift+Enter 안내 없음), Enter 는 줄바꿈', async () => {
    const onSubmit = vi.fn(() => Promise.resolve())
    const { user } = renderMobileScreen(<ChatComposer threadId={100} members={[]} onSubmit={onSubmit} />, {
      handlers: [http.get(`${API}/drive/spaces`, () => HttpResponse.json([]))], // 첨부 ＋ 메뉴가 개인 스페이스를 조회한다
    })
    const input = await screen.findByTestId('chat-composer-input')
    expect(input.querySelector('[data-placeholder]')).toHaveAttribute('data-placeholder', '메시지를 입력하세요')
    await user.click(input)
    await user.keyboard('가{Enter}나')
    expect(onSubmit).not.toHaveBeenCalled()
    await user.click(screen.getByTestId('chat-composer-submit'))
    await waitFor(() => expect(onSubmit).toHaveBeenCalledTimes(1))
    expect(onSubmit.mock.calls[0]).toEqual(['가\n나', [], []])
  })
})
