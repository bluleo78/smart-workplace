// 비구성원 공개 채널의 참여 안내(WP-3635) — 문구·참여 요청·응답보다 먼저 사라짐·처리 중 다시 누르기·실패 뒤 초점과 재시도.
import { screen, waitFor } from '@testing-library/react'
import { http, HttpResponse } from 'msw'
import { describe, expect, it, vi } from 'vitest'

import { gate } from '@/test/loadErrorRetry'
import { renderScreen } from '@/test/renderScreen'

import { ChannelJoinNotice } from './ChannelJoinNotice'

const JOIN = '/api/v1/messaging/channels/7/join'

/** 참여 요청 수를 세며 status 로 응답한다. held 를 주면 그것이 끝날 때까지 응답을 미룬다. */
function setup(status: number, held: Promise<void> = Promise.resolve()) {
  const onJoined = vi.fn()
  const requests: string[] = []
  const view = renderScreen(<ChannelJoinNotice channelId={7} onJoined={onJoined} />, {
    handlers: [
      http.post(JOIN, async ({ request }) => {
        requests.push(request.method)
        await held
        return new HttpResponse(null, { status })
      }),
    ],
  })
  return { ...view, onJoined, requests }
}

describe('ChannelJoinNotice', () => {
  it('안내와 참여 단추', () => {
    setup(204)
    const notice = screen.getByTestId('channel-join-notice')
    expect(notice).toHaveAttribute('role', 'status')
    expect(notice).toHaveTextContent('참여 중인 채널이 아닙니다')
    expect(notice).toHaveTextContent('참여하면 대화를 보고 메시지를 보낼 수 있습니다.')
    expect(screen.getByTestId('channel-join-notice-btn')).toHaveTextContent('참여')
  })

  it('누르면 참여 요청 한 번, onJoined 한 번', async () => {
    const { user, onJoined, requests } = setup(204)
    await user.click(screen.getByTestId('channel-join-notice-btn'))
    await waitFor(() => expect(onJoined).toHaveBeenCalledTimes(1))
    expect(requests).toEqual(['POST'])
  })

  it('응답보다 먼저 안내가 사라져도(실시간 이벤트가 먼저 옴) onJoined 가 불린다', async () => {
    const { user, unmount, onJoined, requests } = setup(204)
    await user.click(screen.getByTestId('channel-join-notice-btn'))
    unmount()
    await waitFor(() => expect(onJoined).toHaveBeenCalledTimes(1))
    expect(requests).toEqual(['POST'])
  })

  it('실패(500)하면 onJoined 가 불리지 않고 단추가 다시 활성', async () => {
    const { user, onJoined, requests } = setup(500)
    await user.click(screen.getByTestId('channel-join-notice-btn'))
    expect(await screen.findByText('채널 참여에 실패했습니다')).toBeInTheDocument()
    expect(screen.getByTestId('channel-join-notice-btn')).toBeEnabled()
    expect(requests).toEqual(['POST'])
    expect(onJoined).not.toHaveBeenCalled()
  })

  it('키보드로 누르면 처리 중에도 초점이 단추에 남고 다시 눌러도 요청은 한 번, 실패 뒤 바로 다시 누를 수 있다', async () => {
    const held = gate()
    const { user, requests } = setup(500, held.promise)
    const button = screen.getByTestId('channel-join-notice-btn')
    button.focus()
    try {
      await user.keyboard('{Enter}')
      await waitFor(() => expect(button).toHaveAttribute('aria-busy', 'true'))
      expect(button).toHaveAttribute('aria-disabled', 'true')
      expect(button).toHaveFocus()
      await user.keyboard('{Enter}')
    } finally {
      held.release()
    }
    expect(await screen.findByText('채널 참여에 실패했습니다')).toBeInTheDocument()
    await waitFor(() => expect(button).not.toHaveAttribute('aria-busy'))
    expect(requests).toEqual(['POST'])
    expect(button).toHaveFocus()
    await user.keyboard('{Enter}')
    await waitFor(() => expect(requests).toEqual(['POST', 'POST']))
  })
})
