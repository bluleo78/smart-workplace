// AvatarEditor 모양 옵션(WP-2762) — 기본은 사람 색 원, 'ai' 는 에이전트 목록과 같은 둥근 네모·AI 색·이름 첫 글자.
import { render, screen } from '@testing-library/react'
import { expect, test, vi } from 'vitest'

import { AvatarEditor } from './AvatarEditor'

const base = { userId: 7, name: '김에이', avatarUrl: null, upload: vi.fn(), reset: vi.fn(), testId: 'av' }

test("variant='ai' — 둥근 네모·AI 색·이름 첫 글자", () => {
  render(<AvatarEditor {...base} variant="ai" />)
  const preview = screen.getByTestId('av-preview')
  expect(preview).toHaveClass('rounded-md', 'bg-ai-accent-subtle', 'text-ai-accent')
  expect(preview).not.toHaveClass('rounded-full')
  expect(preview).toHaveTextContent('김')
})

test('기본(person) — 사람 색 원이라 프로필 화면은 그대로다', () => {
  render(<AvatarEditor {...base} />)
  const preview = screen.getByTestId('av-preview')
  expect(preview).toHaveClass('rounded-full')
  expect(preview).not.toHaveClass('bg-ai-accent-subtle')
})
