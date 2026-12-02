// WP-2269 본문 글자 크기를 <html> CSS 변수로 두는 적용기 검증.
import { QueryClientProvider } from '@tanstack/react-query'
import { waitFor } from '@testing-library/react'
import { http, HttpResponse } from 'msw'
import { describe, expect, it } from 'vitest'

import { AuthContext } from '@/hooks/auth-context-value'
import { renderScreen } from '@/test/renderScreen'
import { testAuthValue } from '@/test/renderWithProviders'

import { BodyFontSizeApplier } from './BodyFontSizeApplier'

const get = (size: string) => http.get('/api/v1/users/me/display-preferences', () => HttpResponse.json({ bodyFontSize: size }))

describe('BodyFontSizeApplier', () => {
  it('저장된 값을 html 의 CSS 변수로 쓰고 unmount 때 지운다', async () => {
    const { unmount } = renderScreen(<BodyFontSizeApplier />, { handlers: [get('LARGE')] })
    const html = document.documentElement
    await waitFor(() => expect(html.style.getPropertyValue('--body-font-size')).toBe('16px'))
    expect(Number(html.style.getPropertyValue('--body-font-scale'))).toBeCloseTo(16 / 14)
    unmount()
    expect(html.style.getPropertyValue('--body-font-size')).toBe('')
    expect(html.style.getPropertyValue('--body-font-scale')).toBe('')
  })

  it('로그인 전(user 없음)에는 변수를 쓰지 않는다', async () => {
    renderScreen(<BodyFontSizeApplier />, { handlers: [get('XLARGE')], auth: { user: null } })
    await new Promise((r) => setTimeout(r, 50))
    expect(document.documentElement.style.getPropertyValue('--body-font-size')).toBe('')
  })

  it('로그인 상태에서 로그아웃(user→null)으로 바뀌면 변수를 지운다', async () => {
    // 같은 트리를 AuthContext 값만 바꿔 다시 그린다 — 앞 사용자 크기가 다음 화면에 남지 않는지 본다.
    const { rerender, queryClient } = renderScreen(<BodyFontSizeApplier />, { handlers: [get('LARGE')] })
    const html = document.documentElement
    await waitFor(() => expect(html.style.getPropertyValue('--body-font-size')).toBe('16px'))
    rerender(
      <QueryClientProvider client={queryClient}>
        <AuthContext.Provider value={{ ...testAuthValue, user: null }}>
          <BodyFontSizeApplier />
        </AuthContext.Provider>
      </QueryClientProvider>,
    )
    await waitFor(() => expect(html.style.getPropertyValue('--body-font-size')).toBe(''))
    expect(html.style.getPropertyValue('--body-font-scale')).toBe('')
  })
})
