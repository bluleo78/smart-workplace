// 멘션 목록 그룹 꼬리표(WP-2917) — AI 줄 끝에 에이전트 그룹 이름, 그룹 없는 AI·사람은 꼬리표 없음.
import { render, screen } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'

import { MentionList } from './MentionList'
import type { MentionCandidate } from './types'

const items: MentionCandidate[] = [
  { userId: 7, username: 'dev-ai', name: '개발봇', kind: 'AGENT', agentGroup: { name: '개발' } },
  { userId: 8, username: 'free-ai', name: '자유봇', kind: 'AGENT', agentGroup: null },
  { userId: 9, username: 'kim', name: '김사람', kind: 'HUMAN' },
]

describe('MentionList 그룹 꼬리표', () => {
  it('그룹이 있는 AI 줄에만 그룹 이름 꼬리표를 단다', () => {
    render(<MentionList items={items} command={vi.fn()} listId="l" onActiveChange={vi.fn()} />)
    expect(screen.getByTestId('chat-mention-group-7')).toHaveTextContent('개발')
    expect(screen.queryByTestId('chat-mention-group-8')).toBeNull()
    expect(screen.queryByTestId('chat-mention-group-9')).toBeNull()
  })
})
