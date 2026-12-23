// WP-2794 회귀 테스트 — 채널 작성기는 화면 첫 렌더에서 가벼운 자리표시자를 그리고, 편집기 청크를 불러온 뒤 입력을 활성화한다.
import { createEvent, fireEvent, screen, waitFor } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'

import { renderWithProviders } from '@/test/renderWithProviders'

import { ChannelMessageComposer } from './ChannelMessageComposer'

// 첫 테스트가 편집기 모듈을 처음 불러와 기계에 따라 1초(기본 대기)를 넘는다 — 청크를 기다리는 대기와 테스트 제한을 넉넉히 둔다.
const CHUNK_WAIT_MS = 15_000
const CHUNK_TEST_TIMEOUT_MS = 20_000

vi.mock('@/hooks/queries/useDriveSpaces', () => ({
  useDriveSpaces: () => ({ data: undefined, isSuccess: false, isError: false }),
}))

describe('채널 작성기 지연 로드', () => {
  it('자리표시자를 먼저 그리고 편집기 모듈이 준비된 뒤 입력을 활성화한다', async () => {
    renderWithProviders(<ChannelMessageComposer channelId={1} members={[]} onSend={() => {}} />)

    const placeholder = screen.getByTestId('message-composer-placeholder')
    expect(placeholder).toHaveAttribute('aria-hidden', 'true')
    expect(placeholder).toHaveClass('h-11', 'lg:h-9')
    expect(screen.getByTestId('message-composer')).toBeInTheDocument()
    expect(screen.queryByRole('textbox')).toBeNull()
    const drop = createEvent.drop(placeholder, {
      dataTransfer: { types: ['Files'], files: [new File(['x'], 'a.txt')], dropEffect: 'copy' },
    })
    fireEvent(placeholder, drop)
    expect(drop.defaultPrevented).toBe(true)

    await waitFor(() => {
      expect(screen.getByRole('textbox', { name: '채팅 메시지 작성' })).toHaveAttribute('contenteditable', 'true')
    }, { timeout: CHUNK_WAIT_MS })
  }, CHUNK_TEST_TIMEOUT_MS)

  it('저장된 서식 줄이 있으면 청크 로드 동안 그 높이도 보존한다', async () => {
    localStorage.setItem('chat-format-toolbar-open', '1')
    try {
      renderWithProviders(<ChannelMessageComposer channelId={1} members={[]} onSend={() => {}} />)

      expect(screen.getByTestId('message-composer-toolbar-placeholder')).toHaveClass('h-11', 'lg:h-8', 'mb-1')
      expect(screen.getByTestId('message-composer-placeholder')).toHaveClass('h-11', 'lg:h-9')
      await screen.findByRole('textbox', { name: '채팅 메시지 작성' }, { timeout: CHUNK_WAIT_MS })
    } finally {
      localStorage.removeItem('chat-format-toolbar-open')
    }
  }, CHUNK_TEST_TIMEOUT_MS)

  it('보관 또는 차단된 채널은 lazy 청크 없이 기존 안내를 즉시 보인다', () => {
    const archived = renderWithProviders(
      <ChannelMessageComposer channelId={1} members={[]} onSend={() => {}} archived />,
    )
    expect(screen.getByTestId('composer-blocked-notice')).toHaveTextContent('이 채널은 보관되었습니다')
    expect(screen.queryByTestId('message-composer')).toBeNull()
    archived.unmount()

    renderWithProviders(<ChannelMessageComposer channelId={1} members={[]} onSend={() => {}} blockedNotice="보낼 수 없습니다" />)
    expect(screen.getByTestId('composer-blocked-notice')).toHaveTextContent('보낼 수 없습니다')
    expect(screen.queryByTestId('message-composer')).toBeNull()
  })

  it('disabled 상태는 자리표시자를 띄우지 않는다', () => {
    renderWithProviders(<ChannelMessageComposer channelId={1} members={[]} onSend={() => {}} disabled />)
    expect(screen.queryByTestId('message-composer')).toBeNull()
  })
})
