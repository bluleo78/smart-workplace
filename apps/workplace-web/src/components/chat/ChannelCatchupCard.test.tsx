// 채널 캐치업 카드 상태별 레이아웃 판정(WP-2616) — 고정 높이는 로딩→내용 있는 요약에만, 오류·빈 요약은 작게, 내 차례는 스크롤 밖.
import { render, screen, within } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'

import type { ChannelCatchupResponse } from '@/types/messaging'

import { ChannelCatchupCard } from './ChannelCatchupCard'

const handlers = { onConfirm: vi.fn(), onClose: vi.fn(), onJumpToMessage: vi.fn() }
const group = (n: number) => ({ text: `결정 ${n}`, sourceMessageIds: [n] })
const summary = (over: Partial<ChannelCatchupResponse> = {}): ChannelCatchupResponse => ({
  unreadCount: 5,
  decisions: [group(1), group(2)],
  yourTurn: [{ messageId: 9, authorName: '김철수', snippet: '확인 부탁' }],
  discussion: [group(3)],
  ...over,
})

describe('ChannelCatchupCard 레이아웃', () => {
  it('로딩 중에는 본문 높이와 푸터 틀을 예약한다(요약이 와도 카드가 커지지 않게)', () => {
    render(<ChannelCatchupCard {...handlers} isLoading isError={false} />)
    expect(screen.getByTestId('catchup-body')).toHaveClass('h-64')
    expect(screen.getByTestId('catchup-footer')).toBeEmptyDOMElement()
  })

  it('요약이 오면 같은 고정 높이에 내용을 채우고, 내 차례는 스크롤 영역 밖에 둔다', () => {
    render(<ChannelCatchupCard {...handlers} data={summary()} isLoading={false} isError={false} />)
    expect(screen.getByTestId('catchup-body')).toHaveClass('h-64')
    const scroll = screen.getByTestId('catchup-scroll')
    expect(scroll).toHaveClass('overscroll-contain')
    expect(within(scroll).queryByText('내 차례')).toBeNull()
    expect(screen.getByTestId('catchup-yourturn')).toHaveTextContent('내 차례')
    expect(within(scroll).getByText('결정된 것')).toBeInTheDocument()
    expect(screen.getByTestId('catchup-confirm')).toBeInTheDocument()
  })

  it('넘치지 않는 요약에는 탭 정지(tabindex)·region 이 없다', () => {
    // jsdom 은 레이아웃이 없어 넘침을 못 재므로 넘치지 않는 기본 상태만 본다 — 넘치는 쪽은 E2E(@layout)가 본다.
    render(<ChannelCatchupCard {...handlers} data={summary()} isLoading={false} isError={false} />)
    const scroll = screen.getByTestId('catchup-scroll')
    expect(scroll).not.toHaveAttribute('tabindex')
    expect(scroll).not.toHaveAttribute('role')
  })

  it('오류는 고정 높이·푸터 없이 작게 보인다', () => {
    render(<ChannelCatchupCard {...handlers} isLoading={false} isError />)
    expect(screen.getByTestId('catchup-body')).not.toHaveClass('h-64')
    expect(screen.getByTestId('catchup-error')).toBeInTheDocument()
    expect(screen.queryByTestId('catchup-footer')).toBeNull()
  })

  it('내용 없는 요약은 고정 높이 없이 안내 문구와 확인 버튼만 둔다', () => {
    render(
      <ChannelCatchupCard
        {...handlers}
        data={summary({ decisions: [], yourTurn: [], discussion: [] })}
        isLoading={false}
        isError={false}
      />,
    )
    expect(screen.getByTestId('catchup-body')).not.toHaveClass('h-64')
    expect(screen.getByText('새로 중요한 내용은 없었습니다.')).toBeInTheDocument()
    expect(screen.getByTestId('catchup-confirm')).toBeInTheDocument()
  })

  it('내 차례만 있는 요약은 고정 높이 없이 내 차례만 보인다', () => {
    render(
      <ChannelCatchupCard {...handlers} data={summary({ decisions: [], discussion: [] })} isLoading={false} isError={false} />,
    )
    expect(screen.getByTestId('catchup-body')).not.toHaveClass('h-64')
    expect(screen.getByTestId('catchup-yourturn')).toBeInTheDocument()
    expect(screen.queryByTestId('catchup-scroll')).toBeNull()
  })
})
