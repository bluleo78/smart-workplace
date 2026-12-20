// 채널 탐색 모달의 빈 상태(WP-2462) — 검색어 없이 0건이면 「공개 채널이 없습니다.」, 검색어가 있는데 0건이면
// 검색어를 언급한 「검색 결과가 없습니다」 + 「검색어 지우기」, 공백만 입력하면 검색어 없음으로 보는 것,
// 「검색어 지우기」가 입력칸을 비우고 전체 목록을 다시 보여 주는 것을 MSW 로 본다.
import { fireEvent, screen, waitFor } from '@testing-library/react'
import { http, HttpResponse } from 'msw'
import { useState } from 'react'
import { useLocation } from 'react-router-dom'
import { describe, expect, test, vi } from 'vitest'

import { clickRetryAndExpectErrorKept, gate } from '@/test/loadErrorRetry'
import { renderScreen } from '@/test/renderScreen'
import type { ChannelResponse } from '@/types/messaging'

import { createChannel } from '../../../e2e/factories/messaging.factory'
import { ChannelBrowser } from './ChannelBrowser'

const DISCOVER = '/api/v1/messaging/channels/discover'

/** q 가 있으면 q 로 응답, 없으면 empty 로 응답하는 탐색 핸들러 — 검색어 유무에 따라 응답이 갈린다. */
function discoverHandler(byQuery: ChannelResponse[], withoutQuery: ChannelResponse[], seenQueries: (string | null)[] = []) {
  return http.get(DISCOVER, ({ request }) => {
    const q = new URL(request.url).searchParams.get('q')
    seenQueries.push(q)
    return HttpResponse.json(q ? byQuery : withoutQuery)
  })
}

/** 여는 단추가 있는 채널 탐색 — 닫힌 뒤 초점이 어디로 가는지, 다시 열었을 때 검색어가 남는지 본다(사이드바 「탐색」 단추와 같은 모양). */
function BrowserWithTrigger() {
  const [open, setOpen] = useState(false)
  return (
    <>
      <button type="button" onClick={() => setOpen(true)}>
        탐색 열기
      </button>
      <ChannelBrowser open={open} onOpenChange={setOpen} />
      <ChannelPageStub />
    </>
  )
}

/** 채널 화면 자리 — 실제 채널 화면처럼 입력창이 마운트돼도 자동 초점을 받지 않는다(ChannelPage 는 「작성」을 눌렀을 때만 입력창에 초점). */
function ChannelPageStub() {
  const { pathname } = useLocation()
  return pathname.startsWith('/chat/channels/') ? <input key={pathname} aria-label="메시지 입력" /> : null
}

function renderBrowser(handler: ReturnType<typeof discoverHandler>) {
  return renderScreen(<ChannelBrowser open onOpenChange={() => {}} />, { handlers: [handler] })
}

describe('ChannelBrowser 빈 상태', () => {
  test('검색어 없고 0건이면 「공개 채널이 없습니다.」 — 지우기 단추는 없다', async () => {
    renderBrowser(discoverHandler([], []))

    expect(await screen.findByText('공개 채널이 없습니다.')).toBeInTheDocument()
    expect(screen.getByTestId('channel-browser-empty')).toBeInTheDocument()
    expect(screen.queryByTestId('channel-browser-clear-search')).not.toBeInTheDocument()
  })

  test('검색어가 있는데 0건이면 검색어를 언급한 「검색 결과가 없습니다」 와 「검색어 지우기」', async () => {
    renderBrowser(discoverHandler([], [createChannel({ id: 5, name: '일반' })]))
    await screen.findByTestId('channel-browser-row-5')

    fireEvent.change(screen.getByTestId('channel-browser-search'), { target: { value: '없는채널' } })

    const empty = await screen.findByTestId('channel-browser-empty')
    expect(empty).toHaveTextContent('검색 결과가 없습니다')
    expect(empty).toHaveTextContent('「없는채널」에 맞는 채널이 없습니다')
    expect(screen.getByRole('button', { name: '검색어 지우기' })).toBeInTheDocument()
    expect(screen.queryByText('공개 채널이 없습니다.')).not.toBeInTheDocument()
  })

  test('공백만 입력하면 검색어 없음으로 보고 「공개 채널이 없습니다.」 를 유지한다', async () => {
    const seen: (string | null)[] = []
    renderBrowser(discoverHandler([], [], seen))
    await screen.findByText('공개 채널이 없습니다.')

    fireEvent.change(screen.getByTestId('channel-browser-search'), { target: { value: '   ' } })

    // 디바운스(300ms) 뒤 공백 검색어로 실제 재조회가 일어난 것을 보고(그래야 trim 분기를 타는 것이다), 그 재조회가 끝난 뒤에도 문구가 그대로인지 확인한다.
    await waitFor(() => expect(seen).toContain('   '))
    expect(await screen.findByText('공개 채널이 없습니다.')).toBeInTheDocument()
    expect(screen.queryByTestId('channel-browser-clear-search')).not.toBeInTheDocument()
  })

  test('검색어 지우기를 누르면 입력칸이 비고 전체 목록이 나온다', async () => {
    const { user } = renderBrowser(discoverHandler([], [createChannel({ id: 5, name: '일반' })]))
    await screen.findByTestId('channel-browser-row-5')

    fireEvent.change(screen.getByTestId('channel-browser-search'), { target: { value: '없는채널' } })
    await user.click(await screen.findByTestId('channel-browser-clear-search'))

    expect(screen.getByTestId('channel-browser-search')).toHaveValue('')
    // 단추가 사라져도 키보드 사용자가 이어 입력하도록 포커스는 검색 칸에 있다.
    expect(screen.getByTestId('channel-browser-search')).toHaveFocus()
    expect(await screen.findByTestId('channel-browser-row-5')).toBeInTheDocument()
    expect(screen.queryByTestId('channel-browser-empty')).not.toBeInTheDocument()
  })
})

// 조회 실패(WP-2568) — 실패를 「공개 채널이 없습니다.」·무한 「불러오는 중…」으로 그리면 사용자가 채널이 없다고 오해한다.
describe('ChannelBrowser 조회 실패', () => {
  test('조회가 500 이면 실패 안내와 다시 시도를 보이고 빈 상태 문구는 없다', async () => {
    const seen: (string | null)[] = []
    const newKey = gate()
    renderScreen(<ChannelBrowser open onOpenChange={() => {}} />, {
      handlers: [
        http.get(DISCOVER, async ({ request }) => {
          const q = new URL(request.url).searchParams.get('q')
          seen.push(q)
          // 검색어가 있는 새 키의 응답은 풀 때까지 미뤄, 새 키가 pending 인 동안과 실패한 뒤를 가른다.
          if (q) await newKey.promise
          return HttpResponse.json({ message: 'boom' }, { status: 500 })
        }),
      ],
    })

    const error = await screen.findByTestId('channel-browser-error')
    expect(error).toHaveTextContent('채널 목록을 불러오지 못했습니다')
    expect(screen.getByTestId('channel-browser-error-retry')).toBeInTheDocument()
    expect(screen.queryByText('공개 채널이 없습니다.')).not.toBeInTheDocument()
    expect(screen.queryByTestId('channel-browser-empty')).not.toBeInTheDocument()
    expect(screen.queryByText('불러오는 중…')).not.toBeInTheDocument()

    // 검색어를 바꾸면 디바운스 뒤 새 키 조회가 실제로 들어온다 — 그 응답이 오기 전엔 이전 키의 안내가 아니라 「불러오는 중…」 이다.
    fireEvent.change(screen.getByTestId('channel-browser-search'), { target: { value: '탐색' } })
    await waitFor(() => expect(seen).toContain('탐색'))
    expect(await screen.findByText('불러오는 중…')).toBeInTheDocument()
    expect(screen.queryByTestId('channel-browser-error')).not.toBeInTheDocument()

    // 새 키 조회도 500 으로 끝나면 같은 안내가 보인다.
    newKey.release()
    expect(await screen.findByTestId('channel-browser-error')).toHaveTextContent('채널 목록을 불러오지 못했습니다')
    expect(screen.queryByText('불러오는 중…')).not.toBeInTheDocument()
    expect(screen.queryByTestId('channel-browser-empty')).not.toBeInTheDocument()
  })

  test('다시 시도가 성공하면 안내가 사라지고 목록을 보인다', async () => {
    let calls = 0
    const { user } = renderScreen(<ChannelBrowser open onOpenChange={() => {}} />, {
      handlers: [
        http.get(DISCOVER, () => {
          calls += 1
          return calls === 1
            ? HttpResponse.json({ message: 'boom' }, { status: 500 })
            : HttpResponse.json([createChannel({ id: 7, name: '일반' })])
        }),
      ],
    })

    await user.click(await screen.findByTestId('channel-browser-error-retry'))

    expect(await screen.findByTestId('channel-browser-row-7')).toBeInTheDocument()
    expect(screen.queryByTestId('channel-browser-error')).not.toBeInTheDocument()
  })

  // 다시 시도 성공 뒤 초점(WP-2568 리뷰 후속, WP-3104 갱신) — 참여 중 행이 링크가 되어 목록이 있으면 첫 조작 요소는 첫 행의 채널 링크다.
  // 초점 받을 조작 요소가 하나도 없는 0건(검색어 없음)일 때만 body 로 떨어지지 않고 검색 칸으로 간다.
  test('다시 시도 성공 뒤 목록이 있으면 첫 행의 채널 링크로 초점이 간다', async () => {
    let calls = 0
    const { user } = renderScreen(<ChannelBrowser open onOpenChange={() => {}} />, {
      handlers: [
        http.get(DISCOVER, () => {
          calls += 1
          return calls === 1
            ? HttpResponse.json({ message: 'boom' }, { status: 500 })
            : HttpResponse.json([createChannel({ id: 8, name: '공지', member: true }), createChannel({ id: 7, name: '일반', member: false })])
        }),
      ],
    })

    await user.click(await screen.findByTestId('channel-browser-error-retry'))
    // 첫 행이 참여 중이면 그 행의 링크가, 「참여」 단추보다 먼저 초점을 받는다.
    await waitFor(() => expect(document.activeElement).toBe(screen.getByTestId('channel-browser-open-8')))
  })

  test('다시 시도 성공 뒤 미참여 행만 있으면 첫 「참여」 단추로 초점이 간다', async () => {
    let calls = 0
    const { user } = renderScreen(<ChannelBrowser open onOpenChange={() => {}} />, {
      handlers: [
        http.get(DISCOVER, () => {
          calls += 1
          return calls === 1
            ? HttpResponse.json({ message: 'boom' }, { status: 500 })
            : HttpResponse.json([createChannel({ id: 7, name: '일반', member: false })])
        }),
      ],
    })

    await user.click(await screen.findByTestId('channel-browser-error-retry'))
    await waitFor(() => expect(document.activeElement).toBe(screen.getByTestId('channel-browser-join-7')))
  })

  test('다시 시도 성공 뒤 0건이면 검색 칸으로 초점이 간다', async () => {
    let calls = 0
    const { user } = renderScreen(<ChannelBrowser open onOpenChange={() => {}} />, {
      handlers: [
        http.get(DISCOVER, () => {
          calls += 1
          return calls === 1 ? HttpResponse.json({ message: 'boom' }, { status: 500 }) : HttpResponse.json([])
        }),
      ],
    })

    await user.click(await screen.findByTestId('channel-browser-error-retry'))
    await screen.findByTestId('channel-browser-empty')
    await waitFor(() => expect(document.activeElement).toBe(screen.getByTestId('channel-browser-search')))
  })

  test('다시 부르는 동안에도 안내를 유지한다', async () => {
    let calls = 0
    const retryResponse = gate()
    const { user } = renderScreen(<ChannelBrowser open onOpenChange={() => {}} />, {
      handlers: [
        http.get(DISCOVER, async () => {
          calls += 1
          if (calls === 1) return HttpResponse.json({ message: 'boom' }, { status: 500 })
          await retryResponse.promise
          return HttpResponse.json([createChannel({ id: 7, name: '일반' })])
        }),
      ],
    })

    // 다시 부르는 중(pending)에도 안내가 그대로고 「불러오는 중…」 으로 바뀌지 않으며, 다시 시도는 잠기고 초점을 지킨다.
    await clickRetryAndExpectErrorKept(user, 'channel-browser-error', () => calls)

    retryResponse.release()
    expect(await screen.findByTestId('channel-browser-row-7')).toBeInTheDocument()
  })
})

describe('ChannelBrowser 긴 채널 이름 툴팁', () => {
  // WP-2743: 채널 이름이 말줄임(truncate)으로 잘려도 호버 title 로 전체 이름을 읽게 한다 — 사이드바 채널 행과 같은 방식.
  test('채널 행의 이름에 전체 이름 title 이 붙는다', async () => {
    const longName = '긴채널이름긴채널이름긴채널이름긴채널이름긴채널이름긴채널이름긴채널이름긴채널이름긴채널이름긴채널이름긴채널이름긴채널이름긴채널이름긴채널이름긴채널이름긴채널이름'
    renderBrowser(discoverHandler([], [createChannel({ id: 9, name: longName })]))

    const row = await screen.findByTestId('channel-browser-row-9')
    const name = row.querySelector('span.truncate') as HTMLElement
    expect(name.textContent).toContain('긴채널이름')
    expect(name).toHaveAttribute('title', name.textContent)
  })
})

// 행 이동(WP-3104) — 호버 배경이 있는 행인데 눌러도 아무 일이 없던 것을, 이름 영역을 링크로 만들어 그 채널로 가게 한다.
// 「참여」 단추는 링크 밖 형제라 눌러도 이동하지 않고 참여 요청만 보낸다(중첩 대화형 요소 금지).
describe('ChannelBrowser 행 이동', () => {
  test('참여 중 행의 이름을 누르면 그 채널로 가고 대화상자를 닫는다', async () => {
    const onOpenChange = vi.fn()
    const { user, location } = renderScreen(<ChannelBrowser open onOpenChange={onOpenChange} />, {
      path: '/chat',
      handlers: [discoverHandler([], [createChannel({ id: 7, name: '일반', member: true })])],
    })

    await user.click(await screen.findByTestId('channel-browser-open-7'))

    expect(location()).toBe('/chat/channels/7')
    expect(onOpenChange).toHaveBeenCalledWith(false)
  })

  // 접근 이름은 채널 이름만이고 인원 수·「참여 중」은 설명으로 읽힌다 — 화면의 「참여 중」 상태가 읽기 도구에도 전해진다(WP-3104 리뷰 후속).
  test('참여 중 행 링크의 설명에 인원 수와 「참여 중」이 들어 있다', async () => {
    renderScreen(<ChannelBrowser open onOpenChange={() => {}} />, {
      path: '/chat',
      handlers: [discoverHandler([], [createChannel({ id: 7, name: '일반', member: true, memberCount: 3 })])],
    })

    const link = await screen.findByTestId('channel-browser-open-7')

    expect(link).toHaveAccessibleName('일반')
    expect(link).toHaveAccessibleDescription('3명 참여 중')
  })

  // 미참여 공개 채널은 메시지 조회가 403 이라 열어도 깨진 화면만 보인다 — 링크 없이 「참여」 단추만 둔다.
  test('미참여 행에는 링크가 없고 「참여」 단추만 있다', async () => {
    renderScreen(<ChannelBrowser open onOpenChange={() => {}} />, {
      path: '/chat',
      handlers: [discoverHandler([], [createChannel({ id: 8, name: '공지', member: false })])],
    })

    expect(await screen.findByTestId('channel-browser-join-8')).toBeInTheDocument()
    expect(screen.queryByTestId('channel-browser-open-8')).toBeNull()
    expect(screen.queryByRole('link', { name: '공지' })).toBeNull()
    // 이름은 링크 없이도 그대로 보인다.
    expect(screen.getByTestId('channel-browser-row-8')).toHaveTextContent('공지')
  })

  test('참여가 성공하면 그 행이 링크가 된다', async () => {
    let joined = false
    const { user } = renderScreen(<ChannelBrowser open onOpenChange={() => {}} />, {
      path: '/chat',
      handlers: [
        http.get(DISCOVER, () => HttpResponse.json([createChannel({ id: 8, name: '공지', member: joined })])),
        http.post('/api/v1/messaging/channels/8/join', () => {
          joined = true
          return new HttpResponse(null, { status: 204 })
        }),
      ],
    })

    await user.click(await screen.findByTestId('channel-browser-join-8'))

    const link = await screen.findByTestId('channel-browser-open-8')
    expect(link).toHaveAttribute('href', '/chat/channels/8')
    expect(screen.queryByTestId('channel-browser-join-8')).toBeNull()
    // 「참여」 단추가 사라져도 초점이 body 로 떨어지지 않고 그 행 링크로 간다.
    await waitFor(() => expect(link).toHaveFocus())
  })

  test.each([{ ctrlKey: true }, { metaKey: true }, { shiftKey: true }, { altKey: true }])(
    '수식 키로 링크를 누르면(새 탭·창) 이 화면에서 이동하지 않고 대화상자를 닫지 않는다 — %o',
    async (init) => {
      const onOpenChange = vi.fn()
      const { location } = renderScreen(<ChannelBrowser open onOpenChange={onOpenChange} />, {
        path: '/chat',
        handlers: [discoverHandler([], [createChannel({ id: 7, name: '일반', member: true })])],
      })

      fireEvent.click(await screen.findByTestId('channel-browser-open-7'), init)

      expect(location()).toBe('/chat')
      expect(onOpenChange).not.toHaveBeenCalled()
    },
  )

  // 줄 전체가 칠해지므로 「참여 중」 글자를 눌러도 이름을 누른 것과 같아야 한다 — 눌리는 척만 하는 곳이 없게(WP-3104 리뷰).
  test('참여 중 행의 「참여 중」 글자를 눌러도 그 채널로 간다', async () => {
    const { user, location } = renderScreen(<ChannelBrowser open onOpenChange={() => {}} />, {
      path: '/chat',
      handlers: [discoverHandler([], [createChannel({ id: 7, name: '일반', member: true })])],
    })

    await user.click(await screen.findByText('참여 중'))

    expect(location()).toBe('/chat/channels/7')
  })

  // 실제 채널 화면은 입력창을 자동으로 띄우지 않으므로(「작성」을 눌러야 초점) 링크로 이동해 닫혀도 초점은 여는 단추로 돌아간다 — body 로 떨어지지 않는다.
  test('링크로 이동해 닫히면 초점이 여는 단추로 돌아간다', async () => {
    const { user, location } = renderScreen(<BrowserWithTrigger />, {
      path: '/chat',
      handlers: [discoverHandler([], [createChannel({ id: 7, name: '일반', member: true })])],
    })
    const trigger = screen.getByRole('button', { name: '탐색 열기' })

    await user.click(trigger)
    await user.click(await screen.findByTestId('channel-browser-open-7'))

    expect(location()).toBe('/chat/channels/7')
    await waitFor(() => expect(screen.queryByTestId('channel-browser')).toBeNull())
    await waitFor(() => expect(trigger).toHaveFocus())
  })

  // 이미 연 채널을 다시 누르면 화면이 다시 그려지지 않아 입력창이 초점을 받지 않는다 — 그때는 여는 단추로 돌린다(초점이 body 로 떨어지지 않게).
  test('지금 연 채널을 눌러 닫히면 받은 곳이 없어 초점이 여는 단추로 돌아간다', async () => {
    const { user } = renderScreen(<BrowserWithTrigger />, {
      path: '/chat/channels/7',
      handlers: [discoverHandler([], [createChannel({ id: 7, name: '일반', member: true })])],
    })
    const trigger = screen.getByRole('button', { name: '탐색 열기' })

    await user.click(trigger)
    await user.click(await screen.findByTestId('channel-browser-open-7'))

    await waitFor(() => expect(trigger).toHaveFocus())
  })

  test('참여 응답 전에 닫으면 다시 열어 입력하는 동안 초점을 빼앗지 않는다', async () => {
    let releaseJoin: () => void = () => {}
    let joined = false
    let discoverCalls = 0
    const { user } = renderScreen(<BrowserWithTrigger />, {
      path: '/chat',
      handlers: [
        http.get(DISCOVER, () => {
          discoverCalls += 1
          return HttpResponse.json([createChannel({ id: 8, name: '공지', member: joined })])
        }),
        http.post('/api/v1/messaging/channels/8/join', async () => {
          await new Promise<void>((resolve) => {
            releaseJoin = resolve
          })
          joined = true
          return new HttpResponse(null, { status: 204 })
        }),
      ],
    })

    await user.click(screen.getByRole('button', { name: '탐색 열기' }))
    await user.click(await screen.findByTestId('channel-browser-join-8'))
    await user.keyboard('{Escape}')
    await waitFor(() => expect(screen.queryByTestId('channel-browser')).toBeNull())
    releaseJoin()
    await user.click(screen.getByRole('button', { name: '탐색 열기' }))
    const search = await screen.findByTestId('channel-browser-search')
    await user.click(search)
    // 입력하면 목록을 다시 받는다 — 남은 참여 초점이 있으면 이때 링크로 초점을 빼앗는다.
    const seen = discoverCalls
    await user.type(search, '공')
    await waitFor(() => expect(discoverCalls).toBeGreaterThan(seen))
    await screen.findByTestId('channel-browser-open-8')

    expect(search).toHaveFocus()
  })

  test('Esc 로 닫으면 초점이 여는 단추로 돌아간다', async () => {
    const { user } = renderScreen(<BrowserWithTrigger />, {
      path: '/chat',
      handlers: [discoverHandler([], [createChannel({ id: 7, name: '일반', member: true })])],
    })
    const trigger = screen.getByRole('button', { name: '탐색 열기' })

    await user.click(trigger)
    await screen.findByTestId('channel-browser-open-7')
    await user.keyboard('{Escape}')

    await waitFor(() => expect(trigger).toHaveFocus())
  })

  test('닫았다 다시 열면 검색어가 비어 있다', async () => {
    const { user } = renderScreen(<BrowserWithTrigger />, {
      path: '/chat',
      handlers: [discoverHandler([], [createChannel({ id: 7, name: '일반', member: true })])],
    })

    await user.click(screen.getByRole('button', { name: '탐색 열기' }))
    await user.type(await screen.findByTestId('channel-browser-search'), '공지')
    await user.keyboard('{Escape}')
    await waitFor(() => expect(screen.queryByTestId('channel-browser')).toBeNull())
    await user.click(screen.getByRole('button', { name: '탐색 열기' }))

    expect(await screen.findByTestId('channel-browser-search')).toHaveValue('')
  })

  test('「참여」를 누르면 참여 요청만 하고 이동하지 않는다', async () => {
    const onOpenChange = vi.fn()
    let joinCalls = 0
    const { user, location } = renderScreen(<ChannelBrowser open onOpenChange={onOpenChange} />, {
      path: '/chat',
      handlers: [
        discoverHandler([], [createChannel({ id: 8, name: '공지', member: false })]),
        http.post('/api/v1/messaging/channels/8/join', () => {
          joinCalls += 1
          return new HttpResponse(null, { status: 204 })
        }),
      ],
    })

    await user.click(await screen.findByTestId('channel-browser-join-8'))

    await waitFor(() => expect(joinCalls).toBe(1))
    expect(location()).toBe('/chat')
    expect(onOpenChange).not.toHaveBeenCalledWith(false)
  })

  test('링크는 채널 이름을 접근 이름으로 갖는다', async () => {
    renderScreen(<ChannelBrowser open onOpenChange={() => {}} />, {
      path: '/chat',
      handlers: [discoverHandler([], [createChannel({ id: 7, name: '일반', member: true })])],
    })

    // 접근 이름은 아이콘·인원 수가 아니라 채널 이름이다 — 이름 span 의 title 이 아니라 글자로 계산돼 정확히 일치해야 한다.
    const link = await screen.findByRole('link', { name: '일반' })
    expect(link).toHaveAttribute('href', '/chat/channels/7')
  })
})
