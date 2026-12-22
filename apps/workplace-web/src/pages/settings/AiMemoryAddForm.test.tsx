// AI 기억 추가 폼의 종류 칸(WP-3228) — 채움 칸(선택)의 포커스 링이 채움과 같은 계열이라 링과 채움 사이에 배경색 틈이 있어야 한다.
// 클래스 토큰만 검사하므로 데이터 훅은 목으로 끊는다.
import { screen } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'

import { renderWithProviders } from '@/test/renderWithProviders'

import { AiMemoryAddForm } from './AiMemoryAddForm'

vi.mock('@/hooks/queries/useAiMemories', () => ({
  useCreateAiMemory: () => ({ mutate: vi.fn(), isPending: false }),
}))

describe('AiMemoryAddForm 종류 칸 포커스 링', () => {
  it.each(['PREFERENCE', 'CONTEXT'])('%s 칸은 선택·비선택 모두 포커스 링 틈을 둔다', (kind) => {
    renderWithProviders(<AiMemoryAddForm onClose={() => {}} fullScopes={new Set()} />)
    const tokens = screen.getByTestId(`ai-memory-kind-${kind}`).className.split(/\s+/)
    expect(tokens).toContain('focus-visible:ring-ring')
    expect(tokens).toContain('focus-visible:ring-offset-2')
    // 이웃 칸과 붙어 있어 포커스된 칸이 위로 올라와야 링·틈이 가려지지 않는다
    expect(tokens).toContain('focus-visible:relative')
    expect(tokens).toContain('focus-visible:z-10')
    expect(tokens).toContain('ring-offset-background')
  })
})
