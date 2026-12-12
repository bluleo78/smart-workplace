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

describe('채널 만들기 — 이름 필수 안내(WP-2772)', () => {
  /** 모달을 열고 뜰 때까지 기다린다. */
  async function openModal() {
    renderScreen(<CreateChannelModal open onOpenChange={() => {}} />, { path: '/chat', handlers: [] })
    await screen.findByTestId('create-channel-modal')
  }

  test('빈 이름이면 안내가 보이고 입력·단추가 그 안내를 aria-describedby 로 가리킨다', async () => {
    await openModal()
    const hint = screen.getByTestId('create-channel-name-required')
    expect(hint).toHaveTextContent('이름을 입력하세요')
    const input = screen.getByTestId('create-channel-name')
    expect(input).toHaveAttribute('aria-required', 'true')
    expect(input.getAttribute('aria-describedby')).toContain(hint.id)
    expect(input).not.toHaveAttribute('aria-invalid', 'true')
    const submit = screen.getByTestId('create-channel-submit')
    expect(submit).toBeDisabled()
    expect(submit).toHaveAttribute('aria-describedby', hint.id)
  })

  test('공백만·제로폭만 입력해도 안내가 유지된다', async () => {
    await openModal()
    setValue('create-channel-name', '   ')
    expect(screen.getByTestId('create-channel-name-required')).toBeInTheDocument()
    setValue('create-channel-name', '\u200B\u2800')
    expect(screen.getByTestId('create-channel-name-required')).toBeInTheDocument()
  })

  test('이름을 입력하면 안내와 describedby 가 사라지고 만들기가 활성이다', async () => {
    await openModal()
    setValue('create-channel-name', '마케팅')
    expect(screen.queryByTestId('create-channel-name-required')).not.toBeInTheDocument()
    expect(screen.getByTestId('create-channel-name')).not.toHaveAttribute('aria-describedby')
    const submit = screen.getByTestId('create-channel-submit')
    expect(submit).not.toHaveAttribute('aria-describedby')
    expect(submit).toBeEnabled()
  })

  test('85자면 필수 안내는 없고 길이 안내 id 만 describedby 에 있다', async () => {
    await openModal()
    setValue('create-channel-name', N85)
    expect(screen.queryByTestId('create-channel-name-required')).not.toBeInTheDocument()
    const limit = screen.getByTestId('create-channel-name-limit-error')
    expect(screen.getByTestId('create-channel-name').getAttribute('aria-describedby')).toBe(limit.id)
  })
})

describe('채널 만들기 — 리뷰 후속', () => {
  test('서버 정규화 기준으로 세므로 NFD 한글 80자는 막지 않는다', async () => {
    renderScreen(<CreateChannelModal open onOpenChange={() => {}} />, { path: '/chat', handlers: [] })
    await screen.findByTestId('create-channel-modal')
    setValue('create-channel-name', '가'.normalize('NFD').repeat(80))
    expect(screen.getByTestId('create-channel-name-count')).toHaveTextContent('80/80')
    expect(screen.getByTestId('create-channel-submit')).toBeEnabled()
  })

  test('제로폭 문자만 든 이름은 만들기가 비활성이다(서버 정규화 기준 빈 이름)', async () => {
    renderScreen(<CreateChannelModal open onOpenChange={() => {}} />, { path: '/chat', handlers: [] })
    await screen.findByTestId('create-channel-modal')
    setValue('create-channel-name', '\u200B\u2800')
    expect(screen.getByTestId('create-channel-submit')).toBeDisabled()
  })

  test('서버 오류(409)가 나면 입력칸이 그 오류 문구를 aria-describedby 로 가리킨다', async () => {
    const { user } = renderScreen(<CreateChannelModal open onOpenChange={() => {}} />, {
      path: '/chat',
      handlers: [
        http.post('/api/v1/messaging/channels', () =>
          HttpResponse.json({ message: '같은 이름의 채널이 있습니다' }, { status: 409 }),
        ),
      ],
    })
    await screen.findByTestId('create-channel-modal')
    setValue('create-channel-name', '마케팅')
    await user.click(screen.getByTestId('create-channel-submit'))
    const err = await screen.findByTestId('create-channel-name-error')
    expect(screen.getByTestId('create-channel-name')).toHaveAttribute('aria-describedby', err.id)
    expect(err.id).toBe('create-channel-name-error')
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

// WP-2773 — 이름 바꾸기·보관 해제 모달의 「이름을 입력하세요.」 필수 안내.
// 이름이 비면(공백·제로폭만 포함) 안내를 보이고 입력 aria-required·입력/저장 단추 aria-describedby 로 잇는다.
// 오류색(aria-invalid)은 쓰지 않으며, 「지금 이름 그대로」로 잠긴 경우는 이름 필수가 아니므로 안내가 없다.
describe.each(['rename', 'unarchive'] as const)('이름 바꾸기 모달 이름 필수 안내 (%s)', (mode) => {
  const HINT = 'rename-channel-name-required'
  const open = async () => {
    renderScreen(<RenameChannelModal channelId={5} currentName="기존" mode={mode} open onOpenChange={() => {}} />, {
      path: '/chat',
      handlers: [],
    })
    await screen.findByTestId('rename-channel-modal')
  }

  test('이름을 비우면 안내가 보이고 입력·저장 단추가 안내를 가리키며 오류색은 쓰지 않는다', async () => {
    await open()
    // 열자마자는 현재 이름이 채워져 있어 안내가 없다.
    expect(screen.queryByTestId(HINT)).toBeNull()
    setValue('rename-channel-name', '')
    const hint = screen.getByTestId(HINT)
    expect(hint).toHaveTextContent('이름을 입력하세요.')
    const input = screen.getByTestId('rename-channel-name')
    expect(input).toHaveAttribute('aria-required', 'true')
    expect(input).toHaveAttribute('aria-describedby', hint.id)
    expect(input).not.toHaveAttribute('aria-invalid', 'true')
    const submit = screen.getByTestId('rename-channel-submit')
    expect(submit).toHaveAttribute('aria-describedby', hint.id)
    expect(submit).toBeDisabled()
  })

  test.each([['공백만', '   '], ['제로폭만', '\u200B\u2800']])('%s 넣어도 안내가 유지된다', async (_label, value) => {
    await open()
    setValue('rename-channel-name', value)
    expect(screen.getByTestId(HINT)).toBeInTheDocument()
    expect(screen.getByTestId('rename-channel-submit')).toBeDisabled()
  })

  test('새 이름을 입력하면 안내·describedby 가 사라지고 저장이 활성이 된다', async () => {
    await open()
    setValue('rename-channel-name', '')
    setValue('rename-channel-name', '새이름')
    expect(screen.queryByTestId(HINT)).toBeNull()
    expect(screen.getByTestId('rename-channel-name')).not.toHaveAttribute('aria-describedby')
    expect(screen.getByTestId('rename-channel-submit')).not.toHaveAttribute('aria-describedby')
    expect(screen.getByTestId('rename-channel-submit')).toBeEnabled()
  })

  test('현재 이름 그대로라 잠겼을 때는 안내가 없다', async () => {
    await open()
    expect(screen.getByTestId('rename-channel-submit')).toBeDisabled()
    expect(screen.queryByTestId(HINT)).toBeNull()
  })
})
