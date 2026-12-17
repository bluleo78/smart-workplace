// 채널 탐색 모달의 빈 상태(WP-2462) — 검색어 없이 0건이면 「공개 채널이 없습니다.」, 검색어가 있는데 0건이면
// 검색어를 언급한 「검색 결과가 없습니다」 + 「검색어 지우기」, 공백만 입력하면 검색어 없음으로 보는 것,
// 「검색어 지우기」가 입력칸을 비우고 전체 목록을 다시 보여 주는 것을 MSW 로 본다.
import { fireEvent, screen, waitFor } from '@testing-library/react'
import { http, HttpResponse } from 'msw'
import { describe, expect, test } from 'vitest'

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

  // 다시 시도 성공 뒤 초점(WP-2568 리뷰 후속) — 초점 받을 조작 요소가 없으면 body 로 떨어지지 않고 검색 칸으로 간다.
  test('다시 시도 성공 뒤 참여할 채널이 있으면 첫 「참여」로, 모두 참여 중이면 검색 칸으로 초점이 간다', async () => {
    let calls = 0
    const { user } = renderScreen(<ChannelBrowser open onOpenChange={() => {}} />, {
      handlers: [
        http.get(DISCOVER, () => {
          calls += 1
          if (calls === 1 || calls === 3) return HttpResponse.json({ message: 'boom' }, { status: 500 })
          if (calls === 2) return HttpResponse.json([createChannel({ id: 7, name: '일반', member: false })])
          return HttpResponse.json([createChannel({ id: 8, name: '공지', member: true })])
        }),
      ],
    })

    await user.click(await screen.findByTestId('channel-browser-error-retry'))
    await waitFor(() => expect(document.activeElement).toBe(screen.getByTestId('channel-browser-join-7')))

    // 새 검색어로 다시 실패 → 다시 시도 → 모두 「참여 중」이라 조작 요소가 없다
    fireEvent.change(screen.getByTestId('channel-browser-search'), { target: { value: '공지' } })
    await user.click(await screen.findByTestId('channel-browser-error-retry'))
    await screen.findByTestId('channel-browser-row-8')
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
