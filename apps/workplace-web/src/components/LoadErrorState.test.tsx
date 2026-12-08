// 불러오기 실패 상태(WP-865) — 세 배치 모두 안내를 alert 로 알리고, 다시 시도는 다시 부르는 동안 잠긴다(초점은 남김, WP-881).
import { fireEvent, render, screen } from '@testing-library/react'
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
})
