// @vitest-environment jsdom
// 홈 위젯 「확인하지 않은 필독」(WP-3167) — 행·항목 수·머리 건수 배지·빈 상태·오류 다시 시도·미리보기·모바일 요약.
import { screen, waitFor, within } from '@testing-library/react'
import { http, HttpResponse } from 'msw'
import { describe, expect, test } from 'vitest'

import { boardKeys } from '@/hooks/queries/boardKeys'
import { formatDateOnly } from '@/lib/formatters'
import { card, layout, renderDashboard } from '@/test/kits/home/dashboardKit-b1'
import { server } from '@/test/msw/server'
import { renderScreen } from '@/test/renderScreen'
import type { BoardPostRow } from '@/types/board'

import { createBoardPostRow, createPersonRef, createPostPage } from '../../../../test/kits/board/factories'
import { MustReadPostsSummary } from '../mobile/summaries/systemSummaries'
import MustReadPostsBody from './MustReadPostsBody'

const rows: BoardPostRow[] = [1, 2, 3, 4, 5].map((n) =>
  createBoardPostRow({ id: 200 + n, title: `필독 글 ${n}`, author: createPersonRef({ name: '박공지' }), mustRead: true }),
)

const mustRead = (content: BoardPostRow[], total = content.length) =>
  http.get('/api/v1/board-posts/must-read', () => HttpResponse.json(createPostPage(content, { totalElements: total })))

describe('위젯 본문', () => {
  test('제목과 「게시판 · 작성자 · 날짜」를 count 건 보이고 전체 보기로 잇는다', async () => {
    renderScreen(<MustReadPostsBody count={3} />, { handlers: [mustRead(rows)] })
    const link = await screen.findByRole('link', { name: '글 열기: 필독 글 1' })
    expect(link).toHaveAttribute('href', '/board/posts/201')
    expect(link).toHaveAccessibleDescription(`공지사항 · 박공지 · ${formatDateOnly(rows[0].createdAt)}`)
    expect(within(link).getByText('필독 글 1')).toHaveAttribute('title', '필독 글 1')
    expect(screen.getAllByRole('link', { name: /^글 열기/ })).toHaveLength(3)
    expect(screen.getByRole('link', { name: '게시판·필독 전체 보기' })).toHaveAttribute('href', '/board/must-read')
  })

  // 링크 이름은 「글 열기: 제목」이라 작성자는 설명(aria-describedby)으로 읽힌다(WP-3169).
  test('AI 작성자는 행 설명에 「AI」가 하나 들어가고, 사람·알 수 없는 작성자에는 없다', async () => {
    const posts = [
      createBoardPostRow({ id: 301, title: 'AI 글', author: createPersonRef({ name: '공지 도우미', kind: 'AGENT' }) }),
      createBoardPostRow({ id: 302, title: '사람 글', author: createPersonRef({ name: '박공지', kind: 'HUMAN' }) }),
      createBoardPostRow({ id: 303, title: '지운 글쓴이', author: createPersonRef({ userId: null, name: '알 수 없음', kind: null }) }),
    ]
    renderScreen(<MustReadPostsBody />, { handlers: [mustRead(posts)] })
    const agent = await screen.findByRole('link', { name: '글 열기: AI 글' })
    const date = formatDateOnly(posts[0].createdAt)
    expect(agent).toHaveAccessibleDescription(new RegExp(`공지 도우미 AI ?· ${date}`))
    expect(within(agent).getAllByText('AI')).toHaveLength(1)
    expect(within(agent).getByTitle(`공지사항 · 공지 도우미 AI · ${date}`)).toBeInTheDocument()
    const human = screen.getByRole('link', { name: '글 열기: 사람 글' })
    expect(within(human).queryByText('AI')).not.toBeInTheDocument()
    expect(human).toHaveAccessibleDescription(`공지사항 · 박공지 · ${date}`)
    expect(within(screen.getByRole('link', { name: '글 열기: 지운 글쓴이' })).queryByText('AI')).not.toBeInTheDocument()
  })

  test('빈 상태', async () => {
    renderScreen(<MustReadPostsBody />, { handlers: [mustRead([])] })
    expect(await screen.findByTestId('dash-must-read-empty')).toHaveTextContent('확인할 필독이 없습니다')
  })

  test('실패하면 다시 시도로 불러온다', async () => {
    const { user } = renderScreen(<MustReadPostsBody />, {
      handlers: [http.get('/api/v1/board-posts/must-read', () => HttpResponse.json({}, { status: 500 }))],
    })
    const error = await screen.findByTestId('dash-must-read-error')
    server.use(mustRead(rows))
    await user.click(within(error).getByRole('button', { name: '다시 시도' }))
    expect(await screen.findByRole('link', { name: '글 열기: 필독 글 1' })).toBeInTheDocument()
  })

  test('미리보기 데이터는 요청 없이 그린다', () => {
    const { queryClient } = renderScreen(<MustReadPostsBody previewData={rows.slice(0, 1)} />)
    expect(screen.getByRole('link', { name: '글 열기: 필독 글 1' })).toBeInTheDocument()
    expect(queryClient.isFetching({ queryKey: boardKeys.mustReadAll() })).toBe(0)
  })
})

describe('홈 카드', () => {
  test('제목이 필독 화면으로 가고 머리에 전체 건수 배지를 단다', async () => {
    await renderDashboard(layout(['must_read_posts']), { handlers: [mustRead(rows, 23)] })
    const header = card('must_read_posts')
    expect(await within(header).findByTestId('dash-must-read-count')).toHaveTextContent('23')
    // 낭독 이름은 사이드바처럼 「N건」 — 맨 숫자가 아니다.
    expect(within(header).getByRole('link', { name: '확인하지 않은 필독 23건' })).toHaveAttribute('href', '/board/must-read')
  })

  test('0건이면 배지가 없다', async () => {
    const { queryClient } = await renderDashboard(layout(['must_read_posts']), { handlers: [mustRead([])] })
    await screen.findByTestId('dash-must-read-empty')
    await waitFor(() => expect(queryClient.isFetching()).toBe(0))
    expect(screen.queryByTestId('dash-must-read-count')).not.toBeInTheDocument()
  })
})

describe('모바일 요약', () => {
  const summary = (
    <MustReadPostsSummary
      render={(d) => (
        <p data-testid="summary">
          {d.status}|{d.count}|{d.text}
        </p>
      )}
    />
  )

  test('전체 건수와 첫 글 제목', async () => {
    renderScreen(summary, { handlers: [mustRead(rows, 23)] })
    await waitFor(() => expect(screen.getByTestId('summary')).toHaveTextContent('ready|23|필독 글 1'))
  })

  test('없으면 안내 문구', async () => {
    renderScreen(summary, { handlers: [mustRead([])] })
    await waitFor(() => expect(screen.getByTestId('summary')).toHaveTextContent('확인할 필독이 없습니다'))
  })
})
