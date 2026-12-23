// 접힌 메시지 행(WP-3282) — 안쪽 없이 높이만 차지해도 같은 DOM 노드와 행을 찾는 표식은 남는다.
import { screen } from '@testing-library/react'
import { useState } from 'react'
import { describe, expect, test, vi } from 'vitest'

import { messageDomId } from '@/lib/messageLinkJump'
import { renderScreen } from '@/test/renderScreen'

import { createMessage } from '../../../e2e/factories/messaging.factory'
import { MessageRow } from './MessageRow'

const message = createMessage({ id: 11, authorId: 7, authorName: '동료', body: '안녕하세요' })

/** 목록처럼 collapsedHeight 를 접힘 → 펼침 → 접힘으로 바꾸는 부모. */
function Toggling() {
  const [height, setHeight] = useState<number | undefined>(120)
  const noop = vi.fn()
  return (
    <>
      <button type="button" onClick={() => setHeight((h) => (h === undefined ? 120 : undefined))}>
        접힘 바꾸기
      </button>
      <MessageRow
        message={message}
        collapsedHeight={height}
        channelId={1}
        currentUserId={1}
        members={[]}
        startsGroup
        isEditing={false}
        rowProps={{ 'data-tap-row': 11, 'data-tap-active': undefined, onPointerUp: noop, onPointerEnter: noop, onFocus: noop }}
        onStartEdit={noop}
        onCancelEdit={noop}
        onSaveEdit={noop}
        onDelete={noop}
        onDismissPreviews={noop}
        onToggleReaction={noop}
        onOpenReactors={noop}
        proposalBusy={false}
        onConfirmProposal={noop}
        onRejectProposal={noop}
      />
    </>
  )
}

/** 접힌 행의 모양 — 자식 없이 높이만, 행을 찾는 표식과 보조기술 이름은 남는다. */
function expectCollapsed(row: HTMLElement) {
  expect(row.childElementCount).toBe(0)
  expect(row.style.height).toBe('120px')
  expect(row).toHaveAttribute('role', 'listitem')
  expect(row).toHaveAttribute('data-message-id', '11')
  expect(row).toHaveAttribute('id', messageDomId(11))
  expect(row).toHaveAttribute('data-group-start', 'true')
  expect(row).toHaveAttribute('data-own', 'false')
  expect(row).toHaveAttribute('aria-label', '동료 메시지')
  expect(row).toHaveClass('shrink-0', 'mt-2')
}

describe('접힌 메시지 행 (WP-3282)', () => {
  test('접고 펼쳐도 같은 DOM 노드이고, 접힌 동안에는 안쪽을 그리지 않는다', async () => {
    const { user } = renderScreen(<Toggling />)
    const row = screen.getByTestId('message-11')
    expectCollapsed(row)

    await user.click(screen.getByRole('button', { name: '접힘 바꾸기' }))
    expect(screen.getByTestId('message-11')).toBe(row)
    expect(screen.getByTestId('message-body-11')).toHaveTextContent('안녕하세요')
    expect(row).not.toHaveAttribute('aria-label')
    expect(row.style.height).toBe('')

    await user.click(screen.getByRole('button', { name: '접힘 바꾸기' }))
    expect(screen.getByTestId('message-11')).toBe(row)
    expectCollapsed(row)
  })
})
