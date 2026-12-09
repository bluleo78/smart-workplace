// @vitest-environment jsdom
// 채널 이름 80자 초과 안내(WP-2582) — 채널 만들기·이름 바꾸기·보관 해제 모달.
// 80자 초과면 maxLength 로 조용히 자르지 않고 카운터(n/80)·안내 문구를 보이며 저장을 막는다. 입력값은 보존된다.
import { fireEvent, screen, waitFor } from '@testing-library/react'
import { http, HttpResponse } from 'msw'
import { describe, expect, test } from 'vitest'

import { renderScreen } from '@/test/renderScreen'

import { CreateChannelModal } from './CreateChannelModal'
import { RenameChannelModal } from './RenameChannelModal'

const LIMIT_MSG = '채널 이름은 80자 이하로 입력하세요'
const N80 = '가'.repeat(80)
const N85 = '가'.repeat(85)

/** 값만 채우므로 user.type 대신 change 로 넣는다(키당 25ms 절약). */
function setValue(testId: string, value: string) {
  fireEvent.change(screen.getByTestId(testId), { target: { value } })
}

describe('채널 만들기', () => {
  test('85자면 카운터·안내가 보이고 만들기가 막히며 Enter 로도 요청이 안 나가고 값은 그대로다', async () => {
    const posts: unknown[] = []
    const { user } = renderScreen(<CreateChannelModal open onOpenChange={() => {}} />, {
      path: '/chat',
      handlers: [
        http.post('/api/v1/messaging/channels', async ({ request }) => {
          posts.push(await request.json())
          return HttpResponse.json({ id: 1 })
        }),
      ],
    })
    await screen.findByTestId('create-channel-modal')
    setValue('create-channel-name', N85)
    expect(screen.getByTestId('create-channel-name-count')).toHaveTextContent('85/80')
    expect(screen.getByTestId('create-channel-name-limit-error')).toHaveTextContent(LIMIT_MSG)
    expect(screen.getByTestId('create-channel-submit')).toBeDisabled()
    const input = screen.getByTestId('create-channel-name')
    expect(input).toHaveValue(N85)
    expect(input).toHaveAttribute('aria-invalid', 'true')
    await user.type(input, '{Enter}')
    expect(posts).toHaveLength(0)
  })

  test('정확히 80자는 안내 없이 허용되고 payload name 이 80자다', async () => {
    const posts: { name: string }[] = []
    const { user } = renderScreen(<CreateChannelModal open onOpenChange={() => {}} />, {
      path: '/chat',
      handlers: [
        http.post('/api/v1/messaging/channels', async ({ request }) => {
          posts.push((await request.json()) as { name: string })
          return HttpResponse.json({ id: 1 })
        }),
      ],
    })
    await screen.findByTestId('create-channel-modal')
    setValue('create-channel-name', N80)
    expect(screen.getByTestId('create-channel-name-count')).toHaveTextContent('80/80')
    expect(screen.getByTestId('create-channel-name-limit-error')).not.toHaveTextContent(LIMIT_MSG)
    expect(screen.getByTestId('create-channel-submit')).toBeEnabled()
    await user.click(screen.getByTestId('create-channel-submit'))
    await waitFor(() => expect(posts).toHaveLength(1))
    expect(posts[0].name).toHaveLength(80)
  })
})

describe.each(['rename', 'unarchive'] as const)('이름 바꾸기 모달 (%s)', (mode) => {
  test('85자면 안내가 보이고 저장이 막히며, 80자로 줄이면 활성이 된다', async () => {
    const bodies: { name: string }[] = []
    const url = '/api/v1/messaging/channels/5' + (mode === 'unarchive' ? '/unarchive' : '')
    const handler = async ({ request }: { request: Request }) => {
      bodies.push((await request.json()) as { name: string })
      return mode === 'unarchive' ? new HttpResponse(null, { status: 204 }) : HttpResponse.json({ id: 5 })
    }
    const { user } = renderScreen(
      <RenameChannelModal channelId={5} currentName="기존" mode={mode} open onOpenChange={() => {}} />,
      {
        path: '/chat',
        handlers: [mode === 'unarchive' ? http.post(url, handler) : http.patch(url, handler)],
      },
    )
    await screen.findByTestId('rename-channel-modal')
    setValue('rename-channel-name', N85)
    expect(screen.getByTestId('rename-channel-name-count')).toHaveTextContent('85/80')
    expect(screen.getByTestId('rename-channel-name-limit-error')).toHaveTextContent(LIMIT_MSG)
    expect(screen.getByTestId('rename-channel-submit')).toBeDisabled()
    expect(screen.getByTestId('rename-channel-name')).toHaveValue(N85)
    await user.type(screen.getByTestId('rename-channel-name'), '{Enter}')
    expect(bodies).toHaveLength(0)

    setValue('rename-channel-name', N80)
    expect(screen.getByTestId('rename-channel-name-limit-error')).not.toHaveTextContent(LIMIT_MSG)
    expect(screen.getByTestId('rename-channel-submit')).toBeEnabled()
  })
})
