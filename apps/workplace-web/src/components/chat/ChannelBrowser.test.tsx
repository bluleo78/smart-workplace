// 채널 탐색 모달의 빈 상태(WP-2462) — 검색어 없이 0건이면 「공개 채널이 없어요.」, 검색어가 있는데 0건이면
// 검색어를 언급한 「검색 결과가 없습니다」 + 「검색어 지우기」, 공백만 입력하면 검색어 없음으로 보는 것,
// 「검색어 지우기」가 입력칸을 비우고 전체 목록을 다시 보여 주는 것을 MSW 로 본다.
import { fireEvent, screen, waitFor } from '@testing-library/react'
import { http, HttpResponse } from 'msw'
import { describe, expect, test } from 'vitest'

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
  test('검색어 없고 0건이면 「공개 채널이 없어요.」 — 지우기 단추는 없다', async () => {
    renderBrowser(discoverHandler([], []))

    expect(await screen.findByText('공개 채널이 없어요.')).toBeInTheDocument()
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
    expect(screen.queryByText('공개 채널이 없어요.')).not.toBeInTheDocument()
  })

  test('공백만 입력하면 검색어 없음으로 보고 「공개 채널이 없어요.」 를 유지한다', async () => {
    const seen: (string | null)[] = []
    renderBrowser(discoverHandler([], [], seen))
    await screen.findByText('공개 채널이 없어요.')

    fireEvent.change(screen.getByTestId('channel-browser-search'), { target: { value: '   ' } })

    // 디바운스(300ms) 뒤 공백 검색어로 실제 재조회가 일어난 것을 보고(그래야 trim 분기를 타는 것이다), 그 재조회가 끝난 뒤에도 문구가 그대로인지 확인한다.
    await waitFor(() => expect(seen).toContain('   '))
    expect(await screen.findByText('공개 채널이 없어요.')).toBeInTheDocument()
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
