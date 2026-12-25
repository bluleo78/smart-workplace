// 노트 수정 잠금 띠(WP-3210) — 잠겼을 때만 보이고, 편집 가능자에게만 「잠금 해제」 단추가 있다.
import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { useRef, useState } from 'react'
import { describe, expect, it, vi } from 'vitest'

import { WikiEditLockBanner } from './WikiEditLockBanner'

const locked = { editLockedBy: 3, editLockedAt: '2026-12-22T08:00:00Z', editLockedByName: '김잠금' }

/** 제목 칸과 띠를 함께 그리는 작은 화면 — 「잠금 해제」를 누르거나 밖에서 풀면(unlockedElsewhere) 띠가 사라진다(WP-3554). */
function Harness({ unlockedElsewhere = false }: { unlockedElsewhere?: boolean }) {
  const titleRef = useRef<HTMLInputElement>(null)
  const [unlocked, setUnlocked] = useState(false)
  return (
    <>
      <input ref={titleRef} aria-label="페이지 제목" />
      <WikiEditLockBanner
        page={unlocked || unlockedElsewhere ? { editLockedBy: null } : locked}
        canToggle
        onUnlock={() => setUnlocked(true)}
        focusAfterUnlock={titleRef}
      />
    </>
  )
}
const noFocusTarget = { current: null }
const title = () => screen.getByRole('textbox', { name: '페이지 제목' })
const unlockButton = () => screen.getByRole('button', { name: '잠금 해제' })

describe('WikiEditLockBanner', () => {
  it('잠김 + 토글 가능 — 문구와 「잠금 해제」, 누르면 onUnlock', async () => {
    const onUnlock = vi.fn()
    render(<WikiEditLockBanner page={locked} canToggle onUnlock={onUnlock} focusAfterUnlock={noFocusTarget} />)
    expect(screen.getByTestId('wiki-edit-lock-banner')).toHaveTextContent(/수정 잠금 — 읽기만 할 수 있습니다 · 김잠금 님이 .+에 잠금/)
    await userEvent.click(screen.getByRole('button', { name: '잠금 해제' }))
    expect(onUnlock).toHaveBeenCalledTimes(1)
  })
  it('토글 불가 — 단추 없음', () => {
    render(<WikiEditLockBanner page={locked} canToggle={false} onUnlock={() => {}} focusAfterUnlock={noFocusTarget} />)
    expect(screen.getByTestId('wiki-edit-lock-banner')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: '잠금 해제' })).toBeNull()
  })
  it('처리 중이면 aria-disabled 로 잠그고 눌러도 부르지 않는다', async () => {
    const onUnlock = vi.fn()
    render(<WikiEditLockBanner page={locked} canToggle onUnlock={onUnlock} pending focusAfterUnlock={noFocusTarget} />)
    expect(unlockButton()).toHaveAttribute('aria-disabled', 'true')
    expect(unlockButton()).not.toBeDisabled()
    await userEvent.click(unlockButton())
    expect(onUnlock).not.toHaveBeenCalled()
  })
  it('키보드로 해제하면 초점이 제목으로 간다', async () => {
    const user = userEvent.setup()
    render(<Harness />)
    unlockButton().focus()
    await user.keyboard('{Enter}')
    expect(screen.queryByTestId('wiki-edit-lock-banner')).toBeNull()
    expect(title()).toHaveFocus()
  })
  it('마우스로 해제하면 제목으로 옮기지 않는다', async () => {
    const user = userEvent.setup()
    render(<Harness />)
    await user.click(unlockButton())
    expect(screen.queryByTestId('wiki-edit-lock-banner')).toBeNull()
    expect(title()).not.toHaveFocus()
  })
  it('다른 경로로 풀리면 초점을 옮기지 않는다', () => {
    const { rerender } = render(<Harness />)
    unlockButton().focus()
    rerender(<Harness unlockedElsewhere />)
    expect(screen.queryByTestId('wiki-edit-lock-banner')).toBeNull()
    expect(title()).not.toHaveFocus()
  })
  it('안 잠김 — 아무것도 그리지 않음', () => {
    const { container } = render(<WikiEditLockBanner page={{ editLockedBy: null }} canToggle onUnlock={() => {}} focusAfterUnlock={noFocusTarget} />)
    expect(container).toBeEmptyDOMElement()
  })
})
