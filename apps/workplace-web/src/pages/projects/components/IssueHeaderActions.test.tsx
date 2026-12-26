// 이슈 상세 데스크톱 머리 줄 작업(WP-3649) — 본문이 좁으면 링크 복사·구독·삭제가 ⋯ 로 들어가는 분기와 compact 채팅 단추. 폭·잘림은 E2E 가 본다.
import { act, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { useState } from 'react'
import { describe, expect, test, vi } from 'vitest'

import { useChatThread } from '@/hooks/queries/useChatThread'
import type { ShareTarget } from '@/lib/shareTarget'
import { renderWithProviders } from '@/test/renderWithProviders'

import { IssueChatButton } from './chat/IssueChatButton'
import { IssueHeaderActions } from './IssueHeaderActions'

vi.mock('@/hooks/queries/useChatThread', () => ({ useChatThread: vi.fn() }))

const TARGET: ShareTarget = { kind: 'issue', url: 'http://localhost/projects/WP/issues/7', title: '제목', key: 'WP-7' }

type Props = Parameters<typeof IssueHeaderActions>[0]

function setup(over: Partial<Props> = {}) {
  const onToggle = vi.fn()
  const onDelete = vi.fn()
  const onSaveTemplate = vi.fn()
  const props: Props = {
    narrow: false,
    shareTarget: TARGET,
    chatButton: <button type="button" data-testid="issue-chat-open">채팅</button>,
    inlineActions: (
      <>
        <button type="button" data-testid="watch-toggle">구독</button>
        <button type="button" data-testid="issue-delete">삭제</button>
      </>
    ),
    watch: { label: '구독하기', watching: false, pending: false, onToggle },
    onSaveTemplate,
    onDelete,
    deletePending: false,
    ...over,
  }
  renderWithProviders(<IssueHeaderActions {...props} />)
  return { onToggle, onDelete, onSaveTemplate, user: userEvent.setup() }
}

const openMenu = async (user: ReturnType<typeof userEvent.setup>) => {
  await user.click(screen.getByTestId('issue-link-menu'))
  return screen.findByRole('menu')
}

describe('이슈 상세 머리 줄 작업 (WP-3649)', () => {
  test('넓으면 링크 복사·구독·삭제가 밖에 있고 ⋯ 에 없다 (WP-3649)', async () => {
    const { user } = setup()
    for (const id of ['copy-link-button', 'watch-toggle', 'issue-delete']) expect(screen.getByTestId(id)).toBeInTheDocument()
    const menu = await openMenu(user)
    for (const id of ['menu-copy-link', 'menu-watch', 'menu-delete']) expect(within(menu).queryByTestId(id)).toBeNull()
    expect(within(menu).getByTestId('menu-save-as-template')).toBeInTheDocument()
  })

  test('좁으면 밖에는 채팅과 ⋯ 뿐이고 ⋯ 의 구독·삭제가 한 번씩 불린다 (WP-3649)', async () => {
    const { user, onToggle, onDelete, onSaveTemplate } = setup({ narrow: true })
    expect(screen.getAllByRole('button').map((b) => b.dataset.testid)).toEqual(['issue-chat-open', 'issue-link-menu'])
    let menu = await openMenu(user)
    expect(within(menu).getAllByRole('menuitem').map((i) => i.dataset.testid)).toEqual([
      'menu-copy-link', 'menu-copy-key', 'menu-send-to-chat', 'menu-save-as-template', 'menu-watch', 'menu-delete',
    ])
    await user.click(within(menu).getByTestId('menu-watch'))
    expect(onToggle).toHaveBeenCalledTimes(1)
    menu = await openMenu(user)
    await user.click(within(menu).getByTestId('menu-delete'))
    // 삭제 창은 메뉴가 닫힌 다음 틱에 연다.
    await vi.waitFor(() => expect(onDelete).toHaveBeenCalledTimes(1))
    menu = await openMenu(user)
    await user.click(within(menu).getByTestId('menu-copy-link'))
    await vi.waitFor(async () => expect(await navigator.clipboard.readText()).toContain(TARGET.url))
    menu = await openMenu(user)
    await user.click(within(menu).getByTestId('menu-save-as-template'))
    await vi.waitFor(() => expect(onSaveTemplate).toHaveBeenCalledTimes(1))
  })

  test('넓고 공유 대상이 없으면 링크 복사와 ⋯ 가 없다 (WP-3649)', () => {
    setup({ shareTarget: null })
    expect(screen.getAllByRole('button').map((b) => b.dataset.testid)).toEqual(['issue-chat-open', 'watch-toggle', 'issue-delete'])
  })

  test('좁고 구독 요청 중이면 구독 항목이 비활성이고 눌러도 보내지 않는다 (WP-3649)', async () => {
    const onToggle = vi.fn()
    const { user } = setup({ narrow: true, watch: { label: '구독하기', watching: false, pending: true, onToggle } })
    const item = within(await openMenu(user)).getByTestId('menu-watch')
    expect(item).toHaveAttribute('aria-disabled', 'true')
    await user.click(item)
    expect(onToggle).not.toHaveBeenCalled()
  })

  test('좁고 삭제·템플릿을 쓸 수 없으면 그 항목이 없고, 공유 대상이 없어도 ⋯ 는 있다 (WP-3649)', async () => {
    const { user } = setup({ narrow: true, shareTarget: null, onDelete: undefined, onSaveTemplate: undefined })
    const menu = await openMenu(user)
    expect(within(menu).getAllByRole('menuitem').map((i) => i.dataset.testid)).toEqual(['menu-watch'])
    expect(within(menu).queryByRole('separator')).toBeNull()
  })

  test('⋯ 를 연 채 좁음이 바뀌어도 단추가 같은 요소이고 메뉴가 열려 있다 (WP-3649)', async () => {
    let toggle = () => {}
    function Host() {
      const [narrow, setNarrow] = useState(false)
      toggle = () => setNarrow((n) => !n)
      return (
        <IssueHeaderActions
          narrow={narrow}
          shareTarget={TARGET}
          chatButton={<button type="button">채팅</button>}
          inlineActions={null}
          watch={{ label: '구독하기', watching: false, pending: false, onToggle: () => {} }}
          deletePending={false}
        />
      )
    }
    renderWithProviders(<Host />)
    const user = userEvent.setup()
    const trigger = screen.getByTestId('issue-link-menu')
    await openMenu(user)
    for (let i = 0; i < 2; i++) {
      act(() => toggle())
      expect(screen.getByTestId('issue-link-menu')).toBe(trigger)
      expect(screen.getByRole('menu')).toBeInTheDocument()
    }
  })
})

describe('채팅 단추 compact (WP-3649)', () => {
  test('본문 폭이 바뀌어 글자 단추와 아이콘 단추가 오가도 같은 요소다 — 서랍을 닫을 때 초점이 돌아올 곳 (WP-3649)', () => {
    vi.mocked(useChatThread).mockReturnValue({ data: undefined } as unknown as ReturnType<typeof useChatThread>)
    let setVariant: (v: 'default' | 'compact') => void = () => {}
    function Host() {
      const [variant, set] = useState<'default' | 'compact'>('default')
      setVariant = set
      return <IssueChatButton projectKey="WP" issueNumber={7} onOpen={() => {}} variant={variant} />
    }
    renderWithProviders(<Host />)
    const button = screen.getByTestId('issue-chat-open')
    expect(button).toHaveTextContent('채팅')
    act(() => setVariant('compact'))
    expect(screen.getByTestId('issue-chat-open')).toBe(button)
    expect(button).toHaveTextContent('')
    act(() => setVariant('default'))
    expect(screen.getByTestId('issue-chat-open')).toBe(button)
  })

  test('안 읽음이 있으면 빨간 점과 개수 접근 이름을 가진 아이콘 단추다 (WP-3649)', () => {
    vi.mocked(useChatThread).mockReturnValue({
      data: {
        threadId: 9,
        members: [],
        recentMessages: [
          { id: 1, authorId: 2, deleted: false },
          { id: 2, authorId: 2, deleted: false },
        ],
      },
    } as unknown as ReturnType<typeof useChatThread>)
    renderWithProviders(<IssueChatButton projectKey="WP" issueNumber={7} onOpen={() => {}} variant="compact" />)
    const button = screen.getByRole('button', { name: '채팅 열기, 읽지 않은 메시지 2개' })
    expect(button).toHaveAttribute('data-testid', 'issue-chat-open')
    expect(button).toHaveTextContent('')
    expect(within(button).getByTestId('issue-chat-unread-dot')).toBeInTheDocument()
  })
})
