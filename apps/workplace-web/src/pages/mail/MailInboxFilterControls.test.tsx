// MailInboxFilterControls 테스트 (WP-1864) — 아이콘만 있던 동기화 단추가 hover·focus 툴팁으로
// 「지금 새로고침」임을 알리고, 접근 이름·비활성(busy) 중에도 툴팁이 남는지 확인한다.
// 자체 TooltipProvider 가 컴포넌트 안에 있어 renderWithProviders 는 쓰지 않는다.
import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { expect, test, vi } from 'vitest'

import { HIT_AREA_TOOLBAR_TOUCH } from '@/lib/hitArea'

import { MailListActions, MailSyncControls } from './MailInboxFilterControls'

test('동기화 단추는 접근 이름을 유지하고 hover 시 「지금 새로고침」 툴팁을 보인다', async () => {
  const user = userEvent.setup()
  render(<MailSyncControls onSync={vi.fn()} busy={false} lastSyncedAt={null} progress={null} />)
  const btn = screen.getByRole('button', { name: '지금 새로고침' }) // 트리거·툴팁을 거쳐도 접근 이름은 그대로
  await user.hover(btn)
  expect(await screen.findByRole('tooltip')).toHaveTextContent('지금 새로고침')
})

test('키보드 포커스 때도 툴팁이 뜬다', async () => {
  render(<MailSyncControls onSync={vi.fn()} busy={false} lastSyncedAt={null} progress={null} />)
  screen.getByRole('button', { name: '지금 새로고침' }).focus()
  expect(await screen.findByRole('tooltip')).toHaveTextContent('지금 새로고침')
})

test('동기화 중(busy)에도 툴팁이 뜬다', async () => {
  const user = userEvent.setup()
  render(<MailSyncControls onSync={vi.fn()} busy={true} lastSyncedAt={null} progress={null} />)
  const btn = screen.getByRole('button', { name: '지금 새로고침' })
  await user.hover(btn)
  expect(await screen.findByRole('tooltip')).toHaveTextContent('지금 새로고침')
})

// WP-3102 — 툴바 단추(새로고침·안 읽은 메일만·모두 읽음)가 필터 입력(h-9)과 같은 36px 한 높이다.
test('툴바 단추는 데스크톱에서 36px(h-9) 한 높이다 (WP-3102)', () => {
  render(
    <>
      <MailSyncControls onSync={vi.fn()} busy={false} lastSyncedAt={null} progress={null} />
      <MailListActions showUnreadToggle unreadOnly={false} onToggleUnread={vi.fn()} showMarkAll markAllDisabled={false} onMarkAll={vi.fn()} />
    </>,
  )
  const sync = screen.getByTestId('mail-sync')
  expect(sync).toHaveClass('size-9')
  expect(sync).not.toHaveClass('h-7')
  expect(sync).not.toHaveClass('@max-2xl:h-10')
  // 터치 포인터는 폭과 상관없이(태블릿 가로 lg 이상 포함) after 로 44px 히트 영역을 넓힌다(코드 리뷰 지적) — 모두 읽음도 같은 상수
  for (const id of ['mail-sync', 'mail-mark-all-read']) {
    expect(screen.getByTestId(id)).toHaveClass(...HIT_AREA_TOOLBAR_TOUCH.split(' '))
  }
  // 안 읽은 메일만은 가로로 넓히면 이웃 단추를 덮으므로 위아래만 — 터치 포인터면 lg 이상도(WP-3102 리뷰 지적)
  expect(screen.getByTestId('mail-unread-toggle')).toHaveClass('pointer-coarse:after:absolute', 'pointer-coarse:after:-inset-y-[5px]', 'pointer-coarse:after:inset-x-0')
  for (const id of ['mail-unread-toggle', 'mail-mark-all-read']) {
    const btn = screen.getByTestId(id)
    expect(btn).toHaveClass('h-9')
    expect(btn).not.toHaveClass('py-1')
  }
})
