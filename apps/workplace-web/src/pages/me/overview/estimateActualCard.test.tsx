// 개요 「추정 대비 실제」 카드(WP-2309) — 받은 합계·목록이 문구로 그려지는지. 브라우저 없이 본다.
import { render, screen, within } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { describe, expect, test } from 'vitest'

import type { EstimateActual, EstimateActualItem } from '@/types/meOverview'

import { EstimateActualCard } from './EstimateActualCard'

const item = (n: number, title: string, estimateMinutes: number, spentMinutes: number): EstimateActualItem => ({
  issueId: n,
  projectKey: 'WP',
  number: n,
  title,
  estimateMinutes,
  spentMinutes,
  closedAt: '2026-11-10T01:00:00Z',
})

const renderCard = (data: EstimateActual) =>
  render(
    <MemoryRouter>
      <EstimateActualCard data={data} />
    </MemoryRouter>,
  )

describe('추정 대비 실제 카드', () => {
  test('제목·부제와 합계 줄', () => {
    renderCard({ count: 2, estimateMinutes: 360, spentMinutes: 450, top: [] })
    const card = screen.getByTestId('overview-estimate-actual')
    expect(card).toHaveTextContent('추정 대비 실제')
    expect(card).toHaveTextContent('최근 28일 · 지금 맡은 이슈')
    expect(screen.getByTestId('overview-estimate-actual-summary')).toHaveTextContent('예상 6시간 · 쓴 7시간 30분 (125%)')
  })

  test('이슈 행이 순서대로 키·제목·예상 대비 쓴 문구와 이슈 링크를 보인다', () => {
    renderCard({ count: 2, estimateMinutes: 360, spentMinutes: 450, top: [item(1, 'A 일', 240, 360), item(2, 'B 일', 120, 90)] })
    const rows = within(screen.getByTestId('overview-estimate-actual-list')).getAllByRole('listitem')
    expect(rows).toHaveLength(2)
    expect(rows[0]).toHaveTextContent('WP-1')
    expect(rows[0]).toHaveTextContent('A 일')
    expect(rows[0]).toHaveTextContent('예상 4시간 · 쓴 6시간 (150%)')
    expect(rows[1]).toHaveTextContent('예상 2시간 · 쓴 1시간 30분 (75%)')
    expect(within(rows[0]).getByRole('link')).toHaveAttribute('href', '/projects/WP/issues/1')
    // 목록 위 머리말
    expect(screen.getByTestId('overview-estimate-actual-list-heading')).toHaveTextContent('많이 어긋난 이슈')
  })

  test('끝낸 이슈가 없으면 안내만 보이고 합계·목록은 없다', () => {
    renderCard({ count: 0, estimateMinutes: 0, spentMinutes: 0, top: [] })
    expect(screen.getByTestId('overview-estimate-actual-empty')).toHaveTextContent('예상을 적은 이슈를 끝내면 여기에 보입니다')
    expect(screen.queryByTestId('overview-estimate-actual-summary')).toBeNull()
    expect(screen.queryByTestId('overview-estimate-actual-list')).toBeNull()
    expect(screen.queryByTestId('overview-estimate-actual-list-heading')).toBeNull()
  })

  test('비율은 넘치지 않으면 내림·넘치면 올림 — 100% 경계에서 넘침이 숨지 않는다', () => {
    renderCard({ count: 3, estimateMinutes: 3000, spentMinutes: 3000, top: [item(1, '조금 모자람', 1000, 996), item(2, '조금 넘침', 1000, 1004), item(3, '딱 맞음', 1000, 1000)] })
    const rows = within(screen.getByTestId('overview-estimate-actual-list')).getAllByRole('listitem')
    expect(rows[0]).toHaveTextContent('(99%)')
    expect(rows[1]).toHaveTextContent('(101%)')
    expect(rows[2]).toHaveTextContent('(100%)')
    expect(screen.getByTestId('overview-estimate-actual-summary')).toHaveTextContent('(100%)')
  })

  test('쓴 시간이 0 이면 0분 (0%)', () => {
    renderCard({ count: 1, estimateMinutes: 60, spentMinutes: 0, top: [] })
    expect(screen.getByTestId('overview-estimate-actual-summary')).toHaveTextContent('예상 1시간 · 쓴 0분 (0%)')
  })
})
