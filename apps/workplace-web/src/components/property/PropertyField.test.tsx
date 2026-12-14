// 속성 레일 칸 래퍼(WP-2835) — 라벨이 칸(group)의 이름이 되고, 빈 값은 흐린 「없음」이다.
import { render, screen } from '@testing-library/react'
import { describe, expect, test } from 'vitest'

import { NoneValue, PropertyField } from './PropertyField'

describe('PropertyField', () => {
  test('라벨이 role=group 의 이름이 되고 칸마다 id 가 겹치지 않는다', () => {
    render(
      <>
        <PropertyField label="사이클" testId="a">
          <span>값</span>
        </PropertyField>
        <PropertyField label="마일스톤" testId="b">
          <span>값</span>
        </PropertyField>
      </>,
    )
    expect(screen.getByRole('group', { name: '사이클' })).toHaveAttribute('data-testid', 'a')
    expect(screen.getByRole('group', { name: '마일스톤' })).toHaveAttribute('data-testid', 'b')
  })

  test('보조 동작은 라벨 줄에 놓이고 NoneValue 는 흐린 「없음」이다', () => {
    render(
      <PropertyField label="시간" action={<button type="button">추가</button>}>
        <NoneValue />
      </PropertyField>,
    )
    expect(screen.getByRole('group', { name: '시간' })).toContainElement(screen.getByRole('button', { name: '추가' }))
    expect(screen.getByText('없음')).toHaveClass('text-muted-foreground')
  })
})
