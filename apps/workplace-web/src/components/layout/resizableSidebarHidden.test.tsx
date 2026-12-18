// ResizableSidebar hidden 속성(메일 크게 보기, WP-2277) — 프레임에 hidden 클래스가 실제로 남는지 지킨다.
// cn(twMerge) 가 뒤의 flex 로 hidden 을 지우면 트리가 그대로 보이므로, 클래스 순서 회귀를 막는다.
import { fireEvent, render, screen } from '@testing-library/react'
import { describe, expect, it } from 'vitest'

import { ResizableSidebar } from './ResizableSidebar'

describe('ResizableSidebar hidden', () => {
  it('hidden 이면 프레임에 hidden 클래스가 남고 자식은 마운트를 유지한다', () => {
    render(
      <ResizableSidebar widthKey="hidden-test" hidden>
        <aside data-testid="child">목록</aside>
      </ResizableSidebar>,
    )
    expect(screen.getByTestId('sidebar-frame')).toHaveClass('hidden')
    expect(screen.getByTestId('child')).toBeInTheDocument()
  })

  it('hidden 인 동안 Ctrl+\\ 는 보이지 않는 접기를 바꾸거나 저장하지 않는다', () => {
    localStorage.clear()
    render(
      <ResizableSidebar widthKey="hidden-shortcut" hidden>
        <aside>목록</aside>
      </ResizableSidebar>,
    )
    fireEvent.keyDown(window, { key: '\\', ctrlKey: true })
    expect(localStorage.getItem('sidebar-collapsed:hidden-shortcut')).toBeNull()
    expect(screen.queryByTestId('sidebar-expand')).toBeNull()
    localStorage.clear()
  })

  it('hidden 이 아니면 hidden 클래스가 없다', () => {
    render(
      <ResizableSidebar widthKey="hidden-test">
        <aside>목록</aside>
      </ResizableSidebar>,
    )
    expect(screen.getByTestId('sidebar-frame')).not.toHaveClass('hidden')
  })
})
