// 이슈 제안 카드의 접기 막음 표식(WP-3282) — 채팅 목록은 먼 행의 안쪽을 언마운트하므로, 고를 것이 있는 카드만 지킨다.
import { screen } from '@testing-library/react'
import { describe, expect, it } from 'vitest'

import { renderWithProviders } from '@/test/renderWithProviders'
import type { MessageProposal } from '@/types/messaging'

import { ProposalCard } from './ProposalCard'

const pending: MessageProposal = {
  id: 1,
  proposedByUserId: 1,
  actionType: 'CREATE_ISSUE',
  status: 'PENDING',
  title: '로그인 오류 고치기',
  priority: null,
  projectName: null,
  projectKey: 'WP',
  candidates: [{ key: 'WP', name: '워크플레이스' }],
  resultIssueKey: null,
  startsAt: null,
  endsAt: null,
  location: null,
  allDay: null,
  conflicts: null,
  attendees: null,
}

describe('ProposalCard 접기 막음 표식', () => {
  it.each([
    ['위임자의 대기 중', pending, 1, true],
    ['위임자가 아닌 대기 중', pending, 2, false],
    ['고를 프로젝트가 없는', { ...pending, candidates: [] }, 1, false],
    ['끝난', { ...pending, status: 'REJECTED' as const }, 1, false],
  ])('%s 제안', (_, proposal, userId, keep) => {
    renderWithProviders(<ProposalCard proposal={proposal} currentUserId={userId} onConfirm={() => {}} onReject={() => {}} />)
    expect(screen.getByTestId('proposal-card-1').hasAttribute('data-keep-mounted')).toBe(keep)
  })
})
