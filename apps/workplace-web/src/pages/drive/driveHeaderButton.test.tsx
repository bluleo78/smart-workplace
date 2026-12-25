/**
 * 드라이브 머리 줄용 접히는 단추(WP-3514) — 접근 이름·이름 툴팁·컨테이너 쿼리 class 계약을 지킨다.
 * 실제 폭에 따라 줄어드는 모양은 jsdom 이 잴 수 없어 E2E(@layout)가 본다.
 */
import { fireEvent, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { Trash2 } from 'lucide-react'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { DriveHeaderButton } from './DriveHeaderButton'

/** 글자 칸의 폭을 정한다 — jsdom 은 배치가 없어 늘 0 이다. 1 은 접혀 화면에서 숨긴 것(sr-only), 40 은 보이는 글자다. */
function stubLabelWidth(width: number) {
  vi.spyOn(HTMLElement.prototype, 'offsetWidth', 'get').mockReturnValue(width)
}

describe('DriveHeaderButton', () => {
  afterEach(() => vi.restoreAllMocks())

  it('접힌 단추는 키보드 초점에 이름 툴팁이 뜨고, 초점이 떠나면 닫힌다', async () => {
    stubLabelWidth(1)
    const user = userEvent.setup()
    render(<DriveHeaderButton icon={Trash2} label="휴지통" />)
    await user.tab()
    expect(screen.getByRole('button', { name: '휴지통' })).toHaveFocus()
    expect(await screen.findByRole('tooltip')).toHaveTextContent('휴지통')
    await user.tab()
    expect(screen.queryByRole('tooltip')).toBeNull()
  })

  // 비활성 단추는 마우스를 받지 않는다 — 바깥 칸이 받아 올리는 중·보관된 공간에서도 이름이 보인다.
  it('접힌 단추가 비활성이어도 마우스를 올리면 지금 이름이 뜬다', async () => {
    stubLabelWidth(1)
    render(<DriveHeaderButton icon={Trash2} label="업로드 중…" busy disabled />)
    const button = screen.getByRole('button', { name: '업로드 중…' })
    await userEvent.setup().hover(button.parentElement!)
    expect(await screen.findByRole('tooltip')).toHaveTextContent('업로드 중…')
  })

  // 키보드로 파일을 고르고 돌아오면 초점을 쥔 채 비활성이 된다 — blur 가 오지 않아도 닫혀야 한다.
  it('툴팁이 뜬 채 단추가 비활성이 되면 닫힌다', async () => {
    stubLabelWidth(1)
    const { rerender } = render(<DriveHeaderButton icon={Trash2} label="업로드" />)
    await userEvent.setup().tab()
    expect(await screen.findByRole('tooltip')).toHaveTextContent('업로드')
    rerender(<DriveHeaderButton icon={Trash2} label="업로드 중…" busy disabled />)
    expect(screen.queryByRole('tooltip')).toBeNull()
  })

  it('글자가 보이는 폭에서는 초점에도 툴팁이 뜨지 않는다', async () => {
    stubLabelWidth(40)
    render(<DriveHeaderButton icon={Trash2} label="휴지통" />)
    await userEvent.setup().tab()
    expect(screen.getByRole('button', { name: '휴지통' })).toHaveFocus()
    expect(screen.queryByRole('tooltip')).toBeNull()
  })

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
