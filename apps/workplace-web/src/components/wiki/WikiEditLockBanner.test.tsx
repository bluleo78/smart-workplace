// 노트 수정 잠금 띠(WP-3210) — 잠겼을 때만 보이고, 편집 가능자에게만 「잠금 해제」 단추가 있다.
import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it, vi } from 'vitest'

import { WikiEditLockBanner } from './WikiEditLockBanner'

const locked = { editLockedBy: 3, editLockedAt: '2026-12-22T08:00:00Z', editLockedByName: '김잠금' }

describe('WikiEditLockBanner', () => {
  it('잠김 + 토글 가능 — 문구와 「잠금 해제」, 누르면 onUnlock', async () => {
    const onUnlock = vi.fn()
    render(<WikiEditLockBanner page={locked} canToggle onUnlock={onUnlock} />)
    expect(screen.getByTestId('wiki-edit-lock-banner')).toHaveTextContent(/수정 잠금 — 읽기만 할 수 있습니다 · 김잠금 님이 .+에 잠금/)
    await userEvent.click(screen.getByRole('button', { name: '잠금 해제' }))
    expect(onUnlock).toHaveBeenCalledTimes(1)
  })
  it('토글 불가 — 단추 없음', () => {
    render(<WikiEditLockBanner page={locked} canToggle={false} onUnlock={() => {}} />)
    expect(screen.getByTestId('wiki-edit-lock-banner')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: '잠금 해제' })).toBeNull()
  })
  it('처리 중이면 단추 비활성', () => {
    render(<WikiEditLockBanner page={locked} canToggle onUnlock={() => {}} pending />)
    expect(screen.getByRole('button', { name: '잠금 해제' })).toBeDisabled()
  })
  it('안 잠김 — 아무것도 그리지 않음', () => {
    const { container } = render(<WikiEditLockBanner page={{ editLockedBy: null }} canToggle onUnlock={() => {}} />)
    expect(container).toBeEmptyDOMElement()
  })
})
