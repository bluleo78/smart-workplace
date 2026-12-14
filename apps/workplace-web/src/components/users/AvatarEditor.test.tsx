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

test("variant='ai' — 작은 아바타(size-14)·작은 단추, 형식 안내 줄이 없다(WP-2823)", () => {
  render(<AvatarEditor {...base} avatarUrl="/a.png" variant="ai" />)
  expect(screen.getByTestId('av-preview')).toHaveClass('size-14')
  expect(screen.getByTestId('av-change')).toBeVisible()
  expect(screen.queryByText(/PNG·JPEG·GIF·WebP/)).not.toBeInTheDocument()
})

test('기본(person) — 형식 안내 줄과 큰 아바타(size-20)를 그대로 둔다(WP-2823)', () => {
  render(<AvatarEditor {...base} />)
  expect(screen.getByTestId('av-preview')).toHaveClass('size-20')
  expect(screen.getByText(/PNG·JPEG·GIF·WebP/)).toBeInTheDocument()
})

test('기본(person) — 사람 색 원이라 프로필 화면은 그대로다', () => {
  render(<AvatarEditor {...base} />)
  const preview = screen.getByTestId('av-preview')
  expect(preview).toHaveClass('rounded-full')
  expect(preview).not.toHaveClass('bg-ai-accent-subtle')
})
