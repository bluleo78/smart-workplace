// MessageRow 컴포넌트 판정 두 가지.
// (1) 채널·DM 메시지 작성자 이름·아바타를 누르면 사람 카드가 열린다(WP-1768).
//  - 남의 메시지 묶음 첫 줄에만 트리거가 있고, 내 메시지·묶음 둘째 줄에는 없다.
//  - 탭 순서에는 이름 트리거만(아바타 트리거는 tabIndex -1). 카드 안 클릭·우클릭은 행 툴바·링크 메뉴를 열지 않는다.
// (2) 전송 중인 낙관 말풍선(id<0)은 흐리게 보이고 「전송 중…」을 곁들인다(WP-1860) — 본인·타인 분기 모두, 확정 메시지(id>0)에는 없다.
import { fireEvent, screen, waitFor, within } from '@testing-library/react'
import { http, HttpResponse } from 'msw'
import type { ReactNode } from 'react'
import { describe, expect, test, vi } from 'vitest'

import { useMessageListLongPress } from '@/hooks/useMessageListLongPress'
import { server } from '@/test/msw/server'
import { renderScreen } from '@/test/renderScreen'

import { createMessage } from '../../../e2e/factories/messaging.factory'
import { MessageRow } from './MessageRow'

const cardHandlers = [
  http.get('/api/v1/members/:id', ({ params }) =>
    HttpResponse.json({
      userId: Number(params.id), username: 'minsu', name: '김민수', email: 'minsu@example.com', title: null, kind: 'HUMAN',
      active: true, membershipRole: null, membershipStatus: null, department: null,
    }),
  ),
  http.get('/api/v1/contacts/members/:id', ({ params }) =>
    HttpResponse.json({ id: Number(params.id), username: 'minsu', name: '김민수', email: null, title: null, kind: 'HUMAN', groups: [], isFavorite: false }),
  ),
  http.get('/api/v1/mail/accounts', () => HttpResponse.json([])),
  http.get('/api/v1/me/ai-agents', () => HttpResponse.json({ agents: [] })),
]

/** 목록처럼 길게 누르기 위임을 다는 틀(MessageList 와 같은 훅) — onOpen 으로 작업 시트 열림을 본다. */
function LongPressList({ onOpen, children }: { onOpen: (id: number) => void; children: ReactNode }) {
  const longPress = useMessageListLongPress(true, () => true, onOpen)
  return <div data-testid="message-list" {...longPress}>{children}</div>
}

function renderRow({ id = 11, currentUserId = 1, authorId = 7, startsGroup = true, authorKind = 'HUMAN' as 'HUMAN' | 'AGENT', authorName = '김민수', onOpenSheet = vi.fn(), messageOverride = {} as Partial<ReturnType<typeof createMessage>>, onOpenThread = undefined as ((id: number) => void) | undefined } = {}) {
  server.use(...cardHandlers)
  const noop = vi.fn()
  return renderScreen(
    <LongPressList onOpen={onOpenSheet}>
    <MessageRow
      message={createMessage({ id, authorId, authorName, authorKind, ...messageOverride })}
      onOpenThread={onOpenThread}
      channelId={1}
      currentUserId={currentUserId}
      members={[]}
      startsGroup={startsGroup}
      isEditing={false}
      rowProps={{ 'data-tap-row': id, 'data-tap-active': undefined, onPointerUp: noop, onPointerEnter: noop, onFocus: noop }}
      onStartEdit={noop}
      onCancelEdit={noop}
      onSaveEdit={noop}
      onDelete={noop}
      onDismissPreviews={noop}
      onToggleReaction={noop}
      onOpenReactors={noop}
      proposalBusy={false}
      onConfirmProposal={noop}
      onRejectProposal={noop}
      linkTarget={() => ({ kind: 'message', url: `http://x/chat/channels/1?message=${id}`, title: '안녕하세요' })}
    />
    </LongPressList>,
  )
}

// WP-2269: 메시지 본문은 본문 글자 크기 설정(body-text)을 따른다 — 고정 text-sm 이 아니다. AI 글 마크다운도 같은 크기로.
describe('메시지 본문 글자 크기 (WP-2269)', () => {
  test('사람 메시지 본문에 body-text 가 붙고 text-sm 은 없다', () => {
    renderRow()
    const body = screen.getByTestId('message-body-11')
    expect(body).toHaveClass('body-text')
    expect(body).not.toHaveClass('text-sm')
  })
  test('AI 메시지 마크다운 루트도 body-text 다', () => {
    renderRow({ authorKind: 'AGENT', authorName: 'AI' })
    const md = within(screen.getByTestId('message-body-11')).getByTestId('markdown-content')
    expect(md).toHaveClass('body-text')
    expect(md).not.toHaveClass('text-sm')
  })
})

// 이름 트리거 — 같은 접근 이름의 아바타 트리거(tabindex -1)와 구분해 탭 순서에 있는 쪽을 고른다.
function nameTrigger(name = '김민수') {
  return screen.getAllByRole('button', { name }).find((b) => b.getAttribute('tabindex') !== '-1')!
}

describe('채널·DM 메시지 작성자 사람 카드 (WP-1768)', () => {
  test('남의 메시지 작성자 이름을 누르면 사람 카드가 열린다', async () => {
    const { user } = renderRow()
    await user.click(nameTrigger())
    const card = await screen.findByTestId('person-card')
    expect(within(card).getByText('김민수')).toBeInTheDocument()
  })

  test('아바타를 눌러도 같은 카드가 열리고, 아바타 트리거는 탭 순서에서 빠진다', async () => {
    const { user } = renderRow()
    const triggers = screen.getAllByTestId('person-card-trigger-7')
    expect(triggers).toHaveLength(2)
    const avatarTrigger = triggers.find((t) => t.querySelector('[data-testid="chat-avatar-7"]'))!
    expect(avatarTrigger).toHaveAttribute('tabindex', '-1')
    expect(avatarTrigger).toHaveAccessibleName('김민수')
    const nameTrigger = triggers.find((t) => t !== avatarTrigger)!
    expect(nameTrigger).not.toHaveAttribute('tabindex')
    await user.click(avatarTrigger)
    expect(await screen.findByTestId('person-card')).toBeInTheDocument()
  })

  test('AI 작성자 이름 트리거의 접근 이름은 「이름 (에이전트)」다', () => {
    renderRow({ authorId: 9, authorKind: 'AGENT', authorName: '리뷰봇' })
    expect(screen.getAllByRole('button', { name: '리뷰봇 (에이전트)' }).length).toBeGreaterThan(0)
  })

  test('카드를 눌러도 행 툴바·우클릭 링크 메뉴가 열리지 않는다', async () => {
    const { user } = renderRow()
    await user.click(nameTrigger())
    const card = await screen.findByTestId('person-card')
    await user.pointer({ keys: '[MouseRight]', target: card })
    await user.click(card)
    expect(screen.queryByTestId('message-link-menu-11')).not.toBeInTheDocument()
    const row = screen.getByTestId('message-11')
    expect(row).not.toHaveAttribute('data-tap-active', 'true')
    await waitFor(() => expect(screen.getByTestId('person-card')).toBeInTheDocument())
  })

  test('터치로 작성자 이름·아바타를 길게 눌러도 메시지 작업 시트가 열리지 않는다 — 행 본문 길게 누르기는 연다', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    try {
      const onOpenSheet = vi.fn()
      renderRow({ onOpenSheet })
      // 이름·아바타 트리거 — 누름 시작이 트리거 안이면 위임이 타이머를 걸지 않는다(트리거가 pointerup 을 막아도 남는 타이머가 없다).
      for (const trigger of screen.getAllByTestId('person-card-trigger-7')) {
        fireEvent.pointerDown(trigger, { pointerType: 'touch', button: 0, clientX: 5, clientY: 5 })
        vi.advanceTimersByTime(1000)
        fireEvent.pointerUp(trigger, { pointerType: 'touch' })
      }
      expect(onOpenSheet).not.toHaveBeenCalled()
      // 같은 행의 본문은 그대로 길게 누르기로 작업 시트를 연다.
      const row = screen.getByTestId('message-11')
      fireEvent.pointerDown(row, { pointerType: 'touch', button: 0, clientX: 5, clientY: 5 })
      vi.advanceTimersByTime(1000)
      expect(onOpenSheet).toHaveBeenCalledWith(11)
    } finally {
      vi.useRealTimers()
    }
  })

  test('데스크톱에서 작성자 이름·아바타를 우클릭해도 행의 링크 메뉴가 열리지 않는다 — 행 본문 우클릭은 연다', async () => {
    const { user } = renderRow()
    // 행이 트리거 표식으로 거른다 — 트리거가 전파를 막지는 않는다(공용 트리거라 다른 조상의 우클릭 처리를 끊지 않게). 문서까지 올라오는지 본다.
    const reached = vi.fn()
    document.addEventListener('contextmenu', reached)
    try {
      for (const trigger of screen.getAllByTestId('person-card-trigger-7')) {
        await user.pointer({ keys: '[MouseRight]', target: trigger })
      }
    } finally {
      document.removeEventListener('contextmenu', reached)
    }
    expect(reached).toHaveBeenCalledTimes(2)
    expect(screen.queryByTestId('message-link-menu-11')).not.toBeInTheDocument()
    // 같은 행의 본문 우클릭은 그대로 링크 메뉴를 연다(막은 것은 트리거 안 우클릭뿐).
    await user.pointer({ keys: '[MouseRight]', target: screen.getByText('안녕하세요') })
    expect(await screen.findByTestId('message-link-menu-11')).toBeInTheDocument()
  })

  test('작성자 이름 위 우클릭(안드로이드 길게 터치)도 작업 시트를 열지 않는다', () => {
    const onOpenSheet = vi.fn()
    renderRow({ onOpenSheet })
    fireEvent.contextMenu(nameTrigger())
    expect(onOpenSheet).not.toHaveBeenCalled()
  })

  test('내 메시지에는 트리거가 없다', () => {
    renderRow({ authorId: 1 })
    expect(screen.queryByTestId('person-card-trigger-1')).not.toBeInTheDocument()
  })

  test('묶음 둘째 줄에는 트리거가 없다', () => {
    renderRow({ startsGroup: false })
    expect(screen.queryByTestId('person-card-trigger-7')).not.toBeInTheDocument()
  })
})

describe('전송 중 낙관 말풍선(WP-1860)', () => {
  test('내 낙관 메시지(id<0)는 흐리고 「전송 중…」을 보인다', () => {
    renderRow({ id: -1, authorId: 1 })
    expect(screen.getByTestId('message--1').className).toContain('opacity-60')
    expect(screen.getByTestId('message-pending--1')).toHaveTextContent('전송 중…')
  })

  test('묶음 후속 줄의 낙관 메시지에도 보인다', () => {
    renderRow({ id: -1, authorId: 1, startsGroup: false })
    expect(screen.getByTestId('message--1').className).toContain('opacity-60')
    expect(screen.getByTestId('message-pending--1')).toHaveTextContent('전송 중…')
  })

  test('확정 메시지에는 없다', () => {
    renderRow({ id: 11, authorId: 1 })
    expect(screen.getByTestId('message-11').className).not.toContain('opacity-60')
    expect(screen.queryByTestId('message-pending-11')).toBeNull()
  })

  test('남의 메시지 분기로 그려진 낙관 행도 흐림과 문구(role=status)가 함께 나온다', () => {
    renderRow({ id: -2, authorId: 7, currentUserId: 1 })
    expect(screen.getByTestId('message--2').className).toContain('opacity-60')
    const label = screen.getByTestId('message-pending--2')
    expect(label).toHaveTextContent('전송 중…')
    expect(label).toHaveAttribute('role', 'status')
  })
})

// WP-2716: 삭제된 메시지는 스레드를 열 수 없다(서버 400) — 툴바 「스레드」 단추를 숨기고, 이미 달린 답글 링크는 남긴다.
describe('삭제된 메시지의 스레드 진입 (WP-2716)', () => {
  test('삭제된 메시지 툴바에는 「스레드」 단추가 없고 답글 링크는 남는다 (WP-2716)', () => {
    renderRow({ messageOverride: { deleted: true, replyCount: 2 }, onOpenThread: vi.fn() })
    expect(screen.queryByTestId('message-reply-11')).toBeNull()
    expect(screen.getByText(/답글 2개/)).toBeInTheDocument()
  })

  test('대조: 미삭제 메시지에는 「스레드」 단추가 있다', () => {
    renderRow({ onOpenThread: vi.fn() })
    expect(screen.getByTestId('message-reply-11')).toBeInTheDocument()
  })

  // 보일 단추가 하나도 없으면 툴바 상자를 그리지 않는다 — 호버에 빈 테두리·그림자 상자가 뜨던 회귀.
  test('반응 없는 남의 삭제된 메시지는 툴바 상자를 그리지 않는다 (WP-2716)', () => {
    renderRow({ messageOverride: { deleted: true, reactions: [] }, onOpenThread: vi.fn() })
    expect(screen.queryByTestId('message-toolbar-11')).toBeNull()
  })

  test('반응이 있는 삭제된 메시지는 「반응한 사람 보기」 때문에 툴바가 남는다 (WP-2716)', () => {
    renderRow({ messageOverride: { deleted: true, reactions: [{ emoji: '👍', count: 1, reactedByMe: false }] as never }, onOpenThread: vi.fn() })
    expect(screen.getByTestId('message-toolbar-11')).toBeInTheDocument()
    expect(screen.getByTestId('message-reactors-11')).toBeInTheDocument()
  })

  test('대조: 미삭제 메시지는 툴바가 있다 (WP-2716)', () => {
    renderRow({ onOpenThread: vi.fn() })
    expect(screen.getByTestId('message-toolbar-11')).toBeInTheDocument()
  })
})

// WP-3103: hover 툴바의 모든 단추는 최소 32px 클릭 타겟(size-8)을 확보한다 — 터치 44px 덮어쓰기 규칙(pointer-coarse)도 함께 유지한다.
describe('메시지 hover 툴바 단추 타겟 크기 (WP-3103)', () => {
  test('이모지·반응한 사람·스레드·수정·삭제·더 보기 단추는 size-8 이고 h-6·w-6 이 아니다', () => {
    renderRow({
      id: 11,
      authorId: 1,
      currentUserId: 1,
      onOpenThread: vi.fn(),
      messageOverride: {
        reactions: [{ emoji: '👍', count: 1, reactedByMe: false }] as never,
      },
    })
    const toolbar = screen.getByTestId('message-toolbar-11')
    expect(toolbar).toHaveClass('pointer-coarse:[&_button]:size-11')

    const actionIds = [
      'message-11-react',
      'message-reactors-11',
      'message-reply-11',
      'message-edit-11',
      'message-delete-11',
      'message-more-11',
    ]
    for (const testId of actionIds) {
      const btn = screen.getByTestId(testId)
      expect(btn).toHaveClass('size-8')
      expect(btn).not.toHaveClass('h-6')
      expect(btn).not.toHaveClass('w-6')
    }
  })
})

// WP-3166: 툴바 단추 이름에 메시지 본문 미리보기를 넣어, 스크린리더가 메시지마다 같은 이름의 단추를 구분하게 한다.
describe('메시지 툴바 단추 이름에 메시지 맥락 (WP-3166)', () => {
  const names = (id: number) => ({
    react: screen.getByTestId(`message-${id}-react`).getAttribute('aria-label'),
    reply: screen.getByTestId(`message-reply-${id}`).getAttribute('aria-label'),
    more: screen.getByTestId(`message-more-${id}`).getAttribute('aria-label'),
  })

  test('본문 미리보기(마크다운 기호 제거)가 이름에 들어가고 더 보기 title 은 그대로다', () => {
    renderRow({ id: 11, authorId: 1, currentUserId: 1, onOpenThread: vi.fn(), messageOverride: { body: '회의는 **3시**' } })
    expect(screen.getByRole('button', { name: '「회의는 3시」 메시지 이모지 추가' })).toBe(screen.getByTestId('message-11-react'))
    expect(screen.getByRole('button', { name: '「회의는 3시」 메시지 스레드 열기' })).toBe(screen.getByTestId('message-reply-11'))
    const more = screen.getByRole('button', { name: '「회의는 3시」 메시지 더 보기' })
    expect(more).toBe(screen.getByTestId('message-more-11'))
    expect(more).toHaveAttribute('title', '더 보기')
  })

  test('본문이 빈 메시지(첨부만)는 미리보기 없이 「메시지 …」 이름이다', () => {
    renderRow({
      id: 11,
      authorId: 1,
      currentUserId: 1,
      onOpenThread: vi.fn(),
      messageOverride: { body: '', attachments: [{ fileId: 1, originalName: 'a.pdf', mimeType: 'application/pdf', sizeBytes: 10 }] as never },
    })
    expect(names(11)).toEqual({ react: '메시지 이모지 추가', reply: '메시지 스레드 열기', more: '메시지 더 보기' })
  })

  test('본문이 다른 두 메시지는 세 단추 이름이 서로 다르다', () => {
    const first = renderRow({ id: 11, authorId: 1, currentUserId: 1, onOpenThread: vi.fn(), messageOverride: { body: '안녕하세요' } })
    const a = names(11)
    first.unmount()
    renderRow({ id: 12, authorId: 1, currentUserId: 1, onOpenThread: vi.fn(), messageOverride: { body: '내일 봐요' } })
    const b = names(12)
    expect(a.react).not.toBe(b.react)
    expect(a.reply).not.toBe(b.reply)
    expect(a.more).not.toBe(b.more)
  })

  test('멘션 토큰은 「@이름」으로 읽히고 반응한 사람 보기 단추에도 맥락이 붙는다', () => {
    renderRow({
      id: 11,
      authorId: 7,
      currentUserId: 1,
      onOpenThread: vi.fn(),
      messageOverride: {
        body: '<@12> 확인 부탁',
        mentions: [{ id: 12, username: 'jiyoung', name: '박지영', kind: 'HUMAN' }],
        reactions: [{ emoji: '👍', count: 1, reactedByMe: false }] as never,
      },
    })
    expect(screen.getByTestId('message-reply-11')).toHaveAttribute('aria-label', '「@박지영 확인 부탁」 메시지 스레드 열기')
    const reactors = screen.getByTestId('message-reactors-11')
    expect(reactors).toHaveAttribute('aria-label', '「@박지영 확인 부탁」 메시지 반응한 사람 보기')
    expect(reactors).toHaveAttribute('title', '반응한 사람 보기')
  })
})
