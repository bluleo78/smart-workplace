// @vitest-environment jsdom
// 읽음 현황 카드와 다시 알림(WP-3167) — 볼 수 있을 때만, 수·탭·이름 검색·부서 접기, 오늘 보냄·409.
import { screen, waitFor, within } from '@testing-library/react'
import { http, HttpResponse } from 'msw'
import { Route, Routes } from 'react-router-dom'
import { describe, expect, test } from 'vitest'

import { kstDateKey } from '@/lib/formatters'
import { BoardPostPage } from '@/pages/board/BoardPostPage'
import { server } from '@/test/msw/server'
import { renderScreen } from '@/test/renderScreen'
import type { BoardPostDetail, BoardReadStatus } from '@/types/board'

import { createBoardPostDetail, createPersonRef, createReadStatus } from '../../test/kits/board/factories'

// 화면이 「올해」를 KST 로 판정하므로 테스트도 같은 기준의 해를 쓴다.
const YEAR = kstDateKey(new Date()).slice(0, 4)

const ui = (
  <Routes>
    <Route path="/board/posts/:postId" element={<BoardPostPage />} />
  </Routes>
)

function open(post: Partial<BoardPostDetail> = {}, status: () => BoardReadStatus = () => createReadStatus()) {
  const calls: string[] = []
  const view = renderScreen(ui, {
    path: '/board/posts/101',
    handlers: [
      http.get('/api/v1/board-posts/101', () =>
        HttpResponse.json(createBoardPostDetail({ mustRead: true, mustReadUntil: `${YEAR}-12-31`, canViewReadStatus: true, ...post })),
      ),
      http.get('/api/v1/board-posts/101/comments', () => HttpResponse.json([])),
      http.post('/api/v1/board-posts/101/view', () => new HttpResponse(null, { status: 204 })),
      http.get('/api/v1/board-posts/101/read-status', () => {
        calls.push('status')
        return HttpResponse.json(status())
      }),
    ],
  })
  return { ...view, calls }
}

const card = () => screen.findByRole('region', { name: '읽음 현황' })
const remindButton = () => screen.getByRole('button', { name: '안 읽은 사람에게 다시 알림' })

describe('읽음 현황', () => {
  test('볼 수 없으면 카드도 요청도 없다', async () => {
    const { calls, queryClient } = open({ canViewReadStatus: false })
    await screen.findByRole('heading', { level: 1 })
    await waitFor(() => expect(queryClient.isFetching()).toBe(0))
    expect(screen.queryByRole('region', { name: '읽음 현황' })).not.toBeInTheDocument()
    expect(calls).toEqual([])
  })

  test('수·막대·탭, 게시 범위', async () => {
    const { user } = open()
    const region = await card()
    expect(await within(region).findByTestId('read-status-count')).toHaveTextContent('1 / 3명')
    expect(within(region).getByRole('progressbar', { name: '읽음 비율' })).toHaveAttribute('aria-valuenow', '1')
    expect(within(region).getByRole('tab', { name: '안 읽은 2명' })).toHaveAttribute('aria-selected', 'true')
    expect(within(region).getByText('박개발')).toBeInTheDocument()
    expect(within(region).queryByText('김경영')).not.toBeInTheDocument()
    await user.click(within(region).getByRole('tab', { name: '읽은 1명' }))
    expect(within(region).getByText('김경영')).toBeInTheDocument()
    expect(screen.getByRole('region', { name: '게시 범위' })).toHaveTextContent('전사 3명 · 필독 ~12-31')
  })

  test('부서별로 접고, 부서가 없으면 「부서 없음」, 검색은 접힌 부서도 연다', async () => {
    const { user } = open()
    const region = await card()
    const dept = await within(region).findByRole('button', { name: /개발본부/ })
    expect(within(region).getByRole('button', { name: /부서 없음/ })).toBeInTheDocument()
    await user.click(dept)
    expect(dept).toHaveAttribute('aria-expanded', 'false')
    expect(within(region).queryByText('박개발')).not.toBeInTheDocument()
    await user.type(within(region).getByRole('textbox', { name: '이름 검색' }), '박개')
    expect(within(region).getByText('박개발')).toBeInTheDocument()
    expect(within(region).queryByText('최신입')).not.toBeInTheDocument()
    await user.clear(within(region).getByRole('textbox', { name: '이름 검색' }))
    await user.type(within(region).getByRole('textbox', { name: '이름 검색' }), '없는이')
    expect(within(region).getByText('검색 결과가 없습니다')).toBeInTheDocument()
  })

  test('다시 알림 성공 — 인원을 알리고 「오늘 이미 알렸습니다」로 비활성', async () => {
    let sent = false
    const { user } = open({}, () => createReadStatus(sent ? { remindedToday: true, canRemind: false } : {}))
    server.use(
      http.post('/api/v1/board-posts/101/remind', () => {
        sent = true
        return HttpResponse.json({ recipientCount: 2 })
      }),
    )
    await card()
    await user.click(await screen.findByRole('button', { name: '안 읽은 사람에게 다시 알림' }))
    expect(await screen.findByText('2명에게 다시 알렸습니다')).toBeInTheDocument()
    expect(await screen.findByText('오늘 이미 알렸습니다')).toBeInTheDocument()
    expect(remindButton()).toBeDisabled()
  })

  test('오늘 보냈으면 처음부터 비활성', async () => {
    open({}, () => createReadStatus({ remindedToday: true, canRemind: false }))
    expect(await screen.findByText('오늘 이미 알렸습니다')).toBeInTheDocument()
    expect(remindButton()).toBeDisabled()
    expect(remindButton()).toHaveAccessibleDescription('오늘 이미 알렸습니다')
  })

  test('409 면 안내하고 현황을 다시 받는다', async () => {
    let sent = false
    const { user, calls } = open({}, () => createReadStatus(sent ? { remindedToday: true, canRemind: false } : {}))
    server.use(
      http.post('/api/v1/board-posts/101/remind', () => {
        sent = true
        return HttpResponse.json({ message: '오늘 이미 알렸습니다', errors: { code: 'BOARD_POST_ALREADY_REMINDED' } }, { status: 409 })
      }),
    )
    await card()
    await user.click(await screen.findByRole('button', { name: '안 읽은 사람에게 다시 알림' }))
    await waitFor(() => expect(remindButton()).toBeDisabled())
    expect(screen.getAllByText('오늘 이미 알렸습니다').length).toBeGreaterThanOrEqual(2)
    expect(calls.length).toBe(2)
  })

  test('게시판이 필독을 끄면 현황만 보이고 다시 알림도 까닭 문구도 없다', async () => {
    open({ mustRead: false }, () => createReadStatus({ canRemind: false }))
    await card()
    await screen.findByTestId('read-status-count')
    expect(screen.queryByRole('button', { name: '안 읽은 사람에게 다시 알림' })).not.toBeInTheDocument()
    expect(screen.queryByText(/필독 기간이 끝났습니다|다시 알림을 받을 사람이 없습니다|오늘 이미 알렸습니다/)).not.toBeInTheDocument()
  })

  test('받을 사람이 없으면 이유를 알리고 단추를 잠근다 — 보낸 사람만 안 읽은 때도 같다', async () => {
    open({}, () => createReadStatus({ unread: [createReadStatus().unread[0]], canRemind: false }))
    expect(await screen.findByText('다시 알림을 받을 사람이 없습니다')).toBeInTheDocument()
    expect(screen.getByRole('tab', { name: '안 읽은 1명' })).toBeInTheDocument()
    expect(remindButton()).toBeDisabled()
    expect(remindButton()).toHaveAccessibleDescription('다시 알림을 받을 사람이 없습니다')
  })

  test('보낼 수 있으면 이유 문구가 없다', async () => {
    open()
    await screen.findByTestId('read-status-count')
    expect(remindButton()).toBeEnabled()
    expect(remindButton()).not.toHaveAccessibleDescription()
    expect(screen.queryByText('다시 알림을 받을 사람이 없습니다')).not.toBeInTheDocument()
  })

  test('끝 날짜가 지났으면 「필독 기간이 끝났습니다」', async () => {
    open({ mustRead: false, mustReadUntil: '2020-01-01' }, () => createReadStatus({ canRemind: false }))
    expect(await screen.findByText('필독 기간이 끝났습니다')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: '안 읽은 사람에게 다시 알림' })).not.toBeInTheDocument()
    expect(screen.queryByText('다시 알림을 받을 사람이 없습니다')).not.toBeInTheDocument()
  })

  test('대상이 0명이면 「대상이 없습니다」이고 막대가 없다', async () => {
    const { user } = open({}, () => createReadStatus({ total: 0, readCount: 0, read: [], unread: [], canRemind: false }))
    expect(await screen.findByText('대상이 없습니다')).toBeInTheDocument()
    expect(screen.queryByText('모두 읽었습니다')).not.toBeInTheDocument()
    expect(screen.queryByRole('progressbar')).not.toBeInTheDocument()
    await user.click(screen.getByRole('tab', { name: '읽은 0명' }))
    expect(screen.getByText('아직 읽은 사람이 없습니다')).toBeInTheDocument()
    expect(screen.queryByRole('progressbar')).not.toBeInTheDocument()
  })

  test('검색 중에 부서를 눌러도 접어 둔 상태는 바뀌지 않는다', async () => {
    const { user } = open()
    const region = await card()
    const dept = () => within(region).getByRole('button', { name: /개발본부/ })
    await within(region).findByRole('button', { name: /개발본부/ })
    const search = within(region).getByRole('textbox', { name: '이름 검색' })
    await user.type(search, '박개')
    await user.click(dept())
    expect(dept()).toHaveAttribute('aria-expanded', 'true')
    await user.clear(search)
    expect(dept()).toHaveAttribute('aria-expanded', 'true')
  })

  test('잘리는 부서 이름은 title 로 전체를 읽는다', async () => {
    open()
    expect(await screen.findByText('개발본부')).toHaveAttribute('title', '개발본부')
  })

  /** 한 부서에 안 읽은 n 명 — 사람이 많은 명단. */
  const crowd = (n: number) => () =>
    createReadStatus({
      total: n,
      readCount: 0,
      read: [],
      unread: Array.from({ length: n }, (_, i) => createPersonRef({ userId: 1000 + i, name: `사원${i}`, department: '개발본부' })),
    })

  test('안 읽은 사람이 200명이면 부서를 편 채 연다', async () => {
    open({}, crowd(200))
    expect(await screen.findByRole('button', { name: /개발본부/ })).toHaveAttribute('aria-expanded', 'true')
  })

  test('200명을 넘으면 접은 채 열고, 누르면 펴고, 검색은 맞는 부서를 연다', async () => {
    const { user } = open({}, crowd(201))
    const dept = await screen.findByRole('button', { name: /개발본부/ })
    expect(dept).toHaveAttribute('aria-expanded', 'false')
    expect(screen.queryByText('사원0')).not.toBeInTheDocument()
    await user.type(screen.getByRole('textbox', { name: '이름 검색' }), '사원200')
    expect(screen.getByText('사원200')).toBeInTheDocument()
    await user.clear(screen.getByRole('textbox', { name: '이름 검색' }))
    expect(dept).toHaveAttribute('aria-expanded', 'false')
    await user.click(dept)
    expect(dept).toHaveAttribute('aria-expanded', 'true')
    expect(screen.getByText('사원0')).toBeInTheDocument()
    await user.click(dept)
    expect(dept).toHaveAttribute('aria-expanded', 'false')
  })
})
