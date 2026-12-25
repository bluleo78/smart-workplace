/**
 * 드라이브 머리 줄용 접히는 단추(WP-3514) — 접근 이름·title·컨테이너 쿼리 class 계약을 지킨다.
 * 실제 폭에 따라 줄어드는 모양은 jsdom 이 잴 수 없어 E2E(@layout)가 본다.
 */
import { fireEvent, render, screen } from '@testing-library/react'
import { Trash2 } from 'lucide-react'
import { describe, expect, it, vi } from 'vitest'

import { DriveHeaderButton } from './DriveHeaderButton'

describe('DriveHeaderButton', () => {
  it('접근 이름은 글자 그대로이고 누르면 onClick 이 한 번 불린다', () => {
    const onClick = vi.fn()
    render(<DriveHeaderButton icon={Trash2} label="휴지통" data-testid="b" onClick={onClick} />)

    const button = screen.getByRole('button', { name: '휴지통' })
    expect(button).toBe(screen.getByTestId('b'))
    expect(button).toHaveAttribute('type', 'button')
    fireEvent.click(button)
    expect(onClick).toHaveBeenCalledTimes(1)
  })

  it('좁은 컨테이너에서만 아이콘 칸이 보이고 글자는 sr-only 가 된다', () => {
    render(<DriveHeaderButton icon={Trash2} label="휴지통" />)

    const button = screen.getByRole('button', { name: '휴지통' })
    const [iconCell, labelCell] = Array.from(button.children)
    expect(iconCell).toHaveAttribute('aria-hidden', 'true')
    expect(iconCell).toHaveAttribute('title', '휴지통')
    expect(iconCell.querySelector('svg')).not.toBeNull()
    expect(iconCell).toHaveClass('hidden', '@max-[30rem]/drive-header:grid')
    expect(labelCell).toHaveTextContent('휴지통')
    expect(labelCell).toHaveClass('@max-[30rem]/drive-header:sr-only')
    expect(button).toHaveClass('@max-[30rem]/drive-header:w-8', '@max-[30rem]/drive-header:px-0')
  })

  it('처리 중이면 이름이 따라가고 아이콘이 도는 표시로 바뀌며 좁은 폭의 단추 크기는 같다', () => {
    const { rerender } = render(<DriveHeaderButton icon={Trash2} label="업로드" />)
    expect(screen.getByRole('button').querySelector('.animate-spin')).toBeNull()
    rerender(<DriveHeaderButton icon={Trash2} label="업로드 중…" busy disabled />)

    const button = screen.getByRole('button', { name: '업로드 중…' })
    expect(button).toBeDisabled()
    expect(button.querySelector('svg.animate-spin')).not.toBeNull()
    expect(button).toHaveClass('@max-[30rem]/drive-header:w-8')
  })
})
