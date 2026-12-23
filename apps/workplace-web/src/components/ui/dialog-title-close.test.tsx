// 공용 제목이 닫기(X) 단추 자리를 비우는지 className 으로 확인한다(WP-3306). 실제 폭은 E2E 가 잰다.
import { render, screen } from '@testing-library/react'
import { describe, expect, it } from 'vitest'

import { Dialog, DialogContent, DialogDescription, DialogTitle } from './dialog'

/** 창을 열어 그리고 제목 요소를 돌려준다. */
function renderTitle({ showCloseButton, className }: { showCloseButton?: boolean; className?: string } = {}) {
  render(
    <Dialog open>
      <DialogContent showCloseButton={showCloseButton}>
        <DialogTitle className={className}>t</DialogTitle>
        <DialogDescription>d</DialogDescription>
      </DialogContent>
    </Dialog>,
  )
  return screen.getByRole('heading', { name: 't' })
}

describe('DialogTitle 닫기 단추 자리', () => {
  it('닫기 단추가 있으면 제목이 단추 자리를 비운다', () => {
    expect(renderTitle()).toHaveClass('px-6', 'sm:pl-0', 'wrap-anywhere')
  })

  it('닫기 단추가 없으면 여백 없이 줄바꿈만 한다', () => {
    const title = renderTitle({ showCloseButton: false })
    expect(title).not.toHaveClass('px-6')
    expect(title).not.toHaveClass('sm:pl-0')
    expect(title).toHaveClass('wrap-anywhere')
  })

  it('창이 정한 p-0 이 공용 여백을 이긴다', () => {
    const title = renderTitle({ className: 'p-0' })
    expect(title).not.toHaveClass('px-6')
    expect(title).toHaveClass('p-0')
  })

  it('왼쪽 정렬 제목은 pl-0 으로 왼쪽만 되돌린다', () => {
    expect(renderTitle({ className: 'pl-0' })).toHaveClass('px-6', 'pl-0')
  })
})
