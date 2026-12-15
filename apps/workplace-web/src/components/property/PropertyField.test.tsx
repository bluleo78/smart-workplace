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

  // WP-2835 리뷰 후속 — 라벨을 숨기고 보조 동작도 없으면(기록 권한 없는 시트) 라벨 줄이 빈 띠로 남지 않는다.
  test('labelHidden 이고 보조 동작이 없으면 라벨 줄 없이 접근 이름만 둔다', () => {
    render(
      <PropertyField label="시간" labelHidden testId="t">
        <span>본문</span>
      </PropertyField>,
    )
    const group = screen.getByRole('group', { name: '시간' })
    expect(screen.getByText('시간')).toHaveClass('sr-only')
    // 감싼 요소의 첫 자식이 곧 sr-only 라벨이다 — mb-1·min-h-6 줄이 없다.
    expect(group.firstElementChild).toBe(screen.getByText('시간'))
    expect(group.querySelector('.min-h-6')).toBeNull()
  })

  test('labelHidden 이어도 보조 동작이 있으면 라벨 줄에 동작을 둔다', () => {
    render(
      <PropertyField label="시간" labelHidden action={<button type="button">기록</button>}>
        <span>본문</span>
      </PropertyField>,
    )
    const group = screen.getByRole('group', { name: '시간' })
    expect(group.querySelector('.min-h-6')).toContainElement(screen.getByRole('button', { name: '기록' }))
    expect(screen.getByText('시간')).toHaveClass('sr-only')
  })
})
