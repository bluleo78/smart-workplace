// WP-2636 AgentStateBadge hideIcon — 상자 안에서 아이콘 없이 글자만 그린다.
import { render, screen } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { describe, expect, it } from 'vitest'

import { AgentStateBadge } from './AgentWorkBits'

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
