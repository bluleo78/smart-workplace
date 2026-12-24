// WP-2636 AgentStateBadge hideIcon — 상자 안에서 아이콘 없이 글자만 그린다.
import { render, screen } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { describe, expect, it } from 'vitest'

import { AgentStateBadge } from './AgentWorkBits'

describe('AgentStateBadge stale(WP-2689)', () => {
  it('무소식 표시 testid 는 넘어온 testid 에 -stale, 없으면 agent-stale-mark', () => {
    const { rerender } = render(<MemoryRouter><AgentStateBadge state="WORKING" stale data-testid="b" /></MemoryRouter>)
    expect(screen.getByTestId('b-stale')).toBeInTheDocument()
    rerender(<MemoryRouter><AgentStateBadge state="WORKING" stale /></MemoryRouter>)
    expect(screen.getByTestId('agent-stale-mark')).toBeInTheDocument()
  })
})

describe('AgentStateBadge hint(WP-3422)', () => {
  it.each(['BLOCKED', 'COMPLETED', 'FAILED'] as const)('%s 배지도 hint 를 title 로 단다', (state) => {
    render(<MemoryRouter><AgentStateBadge state={state} hint="설명" data-testid="b" /></MemoryRouter>)
    expect(screen.getByTestId('b')).toHaveAttribute('title', '설명')
  })
  it('누르는 배지가 아닌 흐린 배지도 hint 를 title 로 단다, 없으면 title 이 없다', () => {
    const { rerender } = render(<MemoryRouter><AgentStateBadge state="SCHEDULED" hint="내일" data-testid="b" /></MemoryRouter>)
    expect(screen.getByTestId('b')).toHaveAttribute('title', '내일')
    rerender(<MemoryRouter><AgentStateBadge state="SCHEDULED" data-testid="b" /></MemoryRouter>)
    expect(screen.getByTestId('b')).not.toHaveAttribute('title')
  })
})

describe('AgentStateBadge hideIcon', () => {
  it('기본은 AI 신호 아이콘을 그린다', () => {
    const { container } = render(<MemoryRouter><AgentStateBadge state="REVIEW" /></MemoryRouter>)
    expect(container.querySelector('svg')).not.toBeNull()
  })
  it('hideIcon 이면 아이콘 없이 라벨만', () => {
    const { container } = render(<MemoryRouter><AgentStateBadge state="REVIEW" hideIcon /></MemoryRouter>)
    expect(container.querySelector('svg')).toBeNull()
    expect(screen.getByText('검토 필요')).toBeTruthy()
  })
})
