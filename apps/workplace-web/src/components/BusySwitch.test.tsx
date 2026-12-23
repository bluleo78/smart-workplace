// 저장 중·잠긴 스위치의 모양(WP-3328) — 요소를 통째로 흐리면 초점 링까지 옅어져, 색만 옅게 하는 클래스를 쓰는지 본다.
import { render, screen } from '@testing-library/react'
import { describe, expect, it } from 'vitest'

import { BusySwitch } from './BusySwitch'

const FADED = 'data-[state=checked]:bg-primary/50'

describe('BusySwitch', () => {
  it.each([
    ['저장 중', { busy: true, checked: true }, 'cursor-progress'],
    ['잠긴', { locked: true, checked: false }, 'cursor-not-allowed'],
  ])('%s 스위치는 opacity 없이 색만 옅다', (_name, props, cursor) => {
    render(<BusySwitch {...props} aria-label="s" />)
    const s = screen.getByRole('switch')
    expect(s).not.toHaveClass('opacity-50')
    expect(s).toHaveClass(FADED, cursor)
  })

  // 진짜 disabled 는 Switch 의 disabled 모양이 흐리게 하므로 색까지 옅게 하면 두 번 흐려진다.
  it.each([
    ['disabled 이면서 저장 중인', { busy: true, disabled: true }],
    ['평소', {}],
  ])('%s 스위치는 색을 옅게 하지 않는다', (_name, props) => {
    render(<BusySwitch {...props} checked aria-label="s" />)
    expect(screen.getByRole('switch')).not.toHaveClass(FADED)
  })
})
