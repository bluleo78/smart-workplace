// 인증 대기 화면 — 접근 가능한 상태 안내는 있고 보이는 글자는 없다(WP-3204).
import { render, screen } from '@testing-library/react'
import { MemoryRouter, Route, Routes } from 'react-router-dom'
import { describe, expect, test, vi } from 'vitest'

import { AuthPendingScreen } from './AuthPendingScreen'
import { ProtectedRoute } from './ProtectedRoute'

const auth = vi.hoisted(() => ({ value: { isLoading: true, isAuthenticated: false } as Record<string, unknown> }))
vi.mock('../hooks/useAuth', () => ({ useAuth: () => auth.value }))

describe('AuthPendingScreen', () => {
  test('status 역할과 「불러오는 중」 안내를 갖고, sr-only 를 뺀 보이는 글자는 없다', () => {
    const { container } = render(<AuthPendingScreen />)
    const status = screen.getByRole('status')
    expect(status).toHaveTextContent('불러오는 중')
    expect(screen.queryByText('Loading...')).not.toBeInTheDocument()
    const clone = container.cloneNode(true) as HTMLElement
    clone.querySelectorAll('.sr-only').forEach((el) => el.remove())
    expect(clone.textContent).toBe('')
  })

  test('ProtectedRoute 는 isLoading 일 때 이 화면을 그린다', () => {
    auth.value = { isLoading: true, isAuthenticated: false }
    render(
      <MemoryRouter initialEntries={['/x']}>
        <Routes>
          <Route element={<ProtectedRoute />}>
            <Route path="/x" element={<div>본문</div>} />
          </Route>
        </Routes>
      </MemoryRouter>,
    )
    expect(screen.getByTestId('auth-pending')).toBeInTheDocument()
    expect(screen.queryByText('본문')).not.toBeInTheDocument()
  })
})
