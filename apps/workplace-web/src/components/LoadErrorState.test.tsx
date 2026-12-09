// 불러오기 실패 상태(WP-865) — 세 배치 모두 안내를 alert 로 알리고, 다시 시도는 다시 부르는 동안 잠긴다(초점은 남김, WP-881).
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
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
  function DetachHarness({ failed, retrying }: { failed: boolean; retrying: boolean }) {
    return (
      <div>
        <button type="button">목표</button>
        {failed && (
          <div>
            <LoadErrorState variant="inline" title="실패" onRetry={() => {}} retrying={retrying} testId="err"
              focusAfterRetry={() => screen.getByRole('button', { name: '목표' })} />
          </div>
        )}
      </div>
    )
  }

  it('다시 부르던 중에 안내가 놓인 자리째 사라지면 focusAfterRetry 가 고른 요소로 초점을 옮긴다', async () => {
    const { rerender } = render(<DetachHarness failed retrying={false} />)
    screen.getByRole('button', { name: '다시 시도' }).focus()
    rerender(<DetachHarness failed retrying />)
    rerender(<DetachHarness failed={false} retrying={false} />)
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole('button', { name: '목표' })))
  })

  it('다시 부르던 중이 아닌데 자리째 사라지면(경로 이동 등) 초점을 옮기지 않는다', async () => {
    const { rerender } = render(<DetachHarness failed retrying={false} />)
    screen.getByRole('button', { name: '다시 시도' }).focus()
    rerender(<DetachHarness failed={false} retrying={false} />)
    // 옮긴다면 다음 프레임이다 — 두 프레임을 기다린 뒤 부재를 본다
    await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)))
    expect(document.activeElement).toBe(document.body)
  })

  it('다시 부르던 중이어도 그사이 주소가 바뀌어 자리째 사라지면(뒤로 가기 등) 초점을 옮기지 않는다', async () => {
    const { rerender } = render(<DetachHarness failed retrying={false} />)
    screen.getByRole('button', { name: '다시 시도' }).focus()
    rerender(<DetachHarness failed retrying />)
    window.history.pushState({}, '', '/elsewhere-wp2573')
    rerender(<DetachHarness failed={false} retrying={false} />)
    await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)))
    expect(document.activeElement).toBe(document.body)
  })

  // axios 오류 모양 — userFacingServerMessage 가 읽는 최소 형태.
  const serverError = (status: number, message: string) =>
    Object.assign(new Error('x'), { isAxiosError: true, response: { status, data: { message } } })
  const CRED = '메일 계정 비밀번호를 읽지 못했습니다 — 메일 계정 설정에서 비밀번호를 다시 입력해 주세요'

  it('서버 문구가 있으면 block 설명을 그 문구로 바꾼다', () => {
    render(<LoadErrorState title="t" error={serverError(502, CRED)} onRetry={() => {}} testId="x" />)
    expect(screen.getByText(CRED)).toBeInTheDocument()
    expect(screen.queryByText(/일시적인 문제일 수 있어요/)).toBeNull()
  })

  it('5xx 내부 영문 문구면 기본 설명', () => {
    render(<LoadErrorState title="t" error={serverError(500, 'Internal Server Error')} onRetry={() => {}} testId="x" />)
    expect(screen.getByText(/일시적인 문제일 수 있어요/)).toBeInTheDocument()
  })

  it('4xx 라도 한글 없는 프레임워크 문구면 기본 설명', () => {
    render(<LoadErrorState title="t" error={serverError(403, 'Access Denied')} onRetry={() => {}} testId="x" />)
    expect(screen.getByText(/일시적인 문제일 수 있어요/)).toBeInTheDocument()
    expect(screen.queryByText('Access Denied')).toBeNull()
  })

  it('error 가 없으면 기본 설명', () => {
    render(<LoadErrorState title="t" onRetry={() => {}} testId="x" />)
    expect(screen.getByText(/일시적인 문제일 수 있어요/)).toBeInTheDocument()
  })

  it.each(['banner', 'inline'] as const)('%s 도 서버 문구를 보인다', (variant) => {
    render(<LoadErrorState variant={variant} title="t" error={serverError(502, CRED)} onRetry={() => {}} testId="x" />)
    expect(screen.getByTestId('x')).toHaveTextContent(CRED)
  })

  it.each(['block', 'inline', 'banner'] as const)('%s — action 을 다시 시도 앞에 둔다', (variant) => {
    render(<LoadErrorState variant={variant} title="t" action={<a href="/settings/mail">메일 계정 설정</a>} onRetry={() => {}} testId="x" />)
    const link = screen.getByRole('link', { name: '메일 계정 설정' })
    const retry = screen.getByTestId('x-retry')
    expect(link.compareDocumentPosition(retry) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
  })

  // WP-2578 리뷰 후속: 좁은 폭에서 단추 묶음이 다음 줄로 내려가게 — 해결 단추가 있는 배너만 줄바꿈을 허용하고 해결 단추·다시 시도를 한 묶음으로 둔다
  // (jsdom 은 배치를 재지 않으므로 줄바꿈 클래스와 묶음 구조를 본다. 실제 폭은 라이브 캡처로 확인).
  it('해결 단추가 있는 banner 는 줄바꿈을 허용하고 해결 단추와 다시 시도를 한 묶음으로 둔다', () => {
    render(<LoadErrorState variant="banner" title="t" action={<a href="/settings/mail">메일 계정 설정</a>} onRetry={() => {}} testId="x" />)
    expect(screen.getByTestId('x')).toHaveClass('flex-wrap')
    const actions = screen.getByTestId('x-actions')
    expect(within(actions).getByRole('link', { name: '메일 계정 설정' })).toBeInTheDocument()
    expect(within(actions).getByTestId('x-retry')).toBeInTheDocument()
  })

  // 해결 단추가 없는 배너(내 할 일·사이클 등)는 한 줄 배치 그대로 — 줄바꿈·단추 묶음을 만들지 않는다(WP-2076 한 줄 높이 유지).
  it('해결 단추가 없는 banner 는 줄바꿈 없이 한 줄 배치를 지킨다', () => {
    render(<LoadErrorState variant="banner" title="t" onRetry={() => {}} testId="x" />)
    expect(screen.getByTestId('x')).not.toHaveClass('flex-wrap')
    expect(screen.queryByTestId('x-actions')).not.toBeInTheDocument()
    expect(screen.getByTestId('x-retry')).toBeInTheDocument()
  })
})
