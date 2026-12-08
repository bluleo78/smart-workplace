// 불러오기 실패 상태(WP-865) — 세 배치 모두 안내를 alert 로 알리고, 다시 시도는 다시 부르는 동안 잠긴다(초점은 남김, WP-881).
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'

import { LoadErrorState } from './LoadErrorState'

describe('LoadErrorState', () => {
  it.each(['block', 'inline', 'banner'] as const)('%s — 제목을 alert 로 보이고 다시 시도가 onRetry 를 부른다', (variant) => {
    const onRetry = vi.fn()
    render(<LoadErrorState variant={variant} title="공간 목록을 불러오지 못했습니다" onRetry={onRetry} testId="x" />)
    expect(screen.getByRole('alert')).toHaveTextContent('공간 목록을 불러오지 못했습니다')
    fireEvent.click(screen.getByTestId('x-retry'))
    expect(onRetry).toHaveBeenCalledTimes(1)
  })

  it('다시 부르는 중이면 누름을 무시하되 disabled 로 끄지 않는다 — 초점이 남게(WP-881)', () => {
    const onRetry = vi.fn()
    render(<LoadErrorState title="t" onRetry={onRetry} retrying testId="x" />)
    const button = screen.getByTestId('x-retry')
    expect(button).not.toBeDisabled()
    expect(button).toHaveAttribute('aria-disabled', 'true')
    expect(button).toHaveAttribute('aria-busy', 'true')
    fireEvent.click(button)
    expect(onRetry).not.toHaveBeenCalled()
  })

  it('보조 설명은 block 에만 보인다', () => {
    const { rerender } = render(<LoadErrorState title="t" description="잠시 뒤 다시" onRetry={() => {}} testId="x" />)
    expect(screen.getByText('잠시 뒤 다시')).toBeInTheDocument()
    rerender(<LoadErrorState variant="inline" title="t" description="잠시 뒤 다시" onRetry={() => {}} testId="x" />)
    expect(screen.queryByText('잠시 뒤 다시')).toBeNull()
  })

  // 표 행 안의 안내처럼 안내가 놓인 자리째 사라져도 부르는 쪽이 고른 요소로 초점이 간다(WP-2573)
  it('안내가 놓인 자리째 사라지면 focusAfterRetry 가 고른 요소로 초점을 옮긴다', async () => {
    function Harness({ failed }: { failed: boolean }) {
      return (
        <div>
          <button type="button">목표</button>
          {failed && (
            <div>
              <LoadErrorState variant="inline" title="실패" onRetry={() => {}} testId="err"
                focusAfterRetry={() => screen.getByRole('button', { name: '목표' })} />
            </div>
          )}
        </div>
      )
    }
    const { rerender } = render(<Harness failed />)
    screen.getByRole('button', { name: '다시 시도' }).focus()
    rerender(<Harness failed={false} />)
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole('button', { name: '목표' })))
  })
})
