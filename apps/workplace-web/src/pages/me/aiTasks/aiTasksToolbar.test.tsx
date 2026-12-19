// AiTasksToolbar — 범위 단추가 뷰 전환과 같은 32px 낱 단추 쌍이고 URL 동작은 그대로인지 본다(WP-3110).
import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter, useLocation } from 'react-router-dom'
import { describe, expect, it } from 'vitest'

import { AiTasksToolbar } from './AiTasksToolbar'

// 지금 주소(search)를 화면에 찍어 URL 변화를 단언한다.
function Where() {
  const loc = useLocation()
  return <div data-testid="where">{loc.search}</div>
}

function renderToolbar() {
  return render(
    <MemoryRouter initialEntries={['/me/ai-tasks']}>
      <AiTasksToolbar view="issues" scope="mine" />
      <Where />
    </MemoryRouter>,
  )
}

describe('AiTasksToolbar 범위 단추 (WP-3110)', () => {
  it('범위 단추는 32px(h-8)이고 켜짐은 default·꺼짐은 outline 이다', () => {
    renderToolbar()
    const mine = screen.getByTestId('ai-scope-mine')
    const all = screen.getByTestId('ai-scope-all')
    for (const b of [mine, all]) {
      expect(b).toHaveClass('h-8')
      expect(b).not.toHaveClass('h-7')
    }
    expect(mine).toHaveAttribute('aria-pressed', 'true')
    expect(mine).toHaveAttribute('data-variant', 'default')
    expect(all).toHaveAttribute('data-variant', 'outline')
  })

  it('범위 묶음은 테두리 상자가 없다', () => {
    renderToolbar()
    expect(screen.getByRole('group', { name: '범위' })).not.toHaveClass('border')
  })

  it('「전체」를 누르면 URL 에 scope=all 이 쓰인다', async () => {
    renderToolbar()
    await userEvent.click(screen.getByTestId('ai-scope-all'))
    expect(screen.getByTestId('where')).toHaveTextContent('scope=all')
  })
})
