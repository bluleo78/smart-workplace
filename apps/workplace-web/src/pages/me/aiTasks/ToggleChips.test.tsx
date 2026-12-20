// ToggleChips — 칩 행이 넘칠 때만 오른쪽 끝 페이드가 보이는지 검증한다(WP-3009).
import { act, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'

import { ToggleChips } from './ToggleChips'

const chips = [
  { key: 'a', label: '가', on: false, count: 1, onClick: () => {} },
  { key: 'b', label: '나', on: false, count: 2, onClick: () => {} },
  { key: 'c', label: '다', on: false, count: 3, onClick: () => {} },
]

describe('ToggleChips 높이', () => {
  it('칩은 32px(h-8)이고 모바일 터치 영역은 위아래 6px 넓힌다 (WP-3110)', () => {
    render(<ToggleChips chips={chips} label="필터" testIds={{ row: 'chips', chip: 'chip', count: 'count' }} />)
    const chip = screen.getByTestId('chip-a')
    expect(chip).toHaveClass('h-8', 'max-lg:after:-inset-y-1.5')
    expect(chip).not.toHaveClass('h-7')
  })
})

describe('ToggleChips 넘침 페이드', () => {
  const proto = HTMLElement.prototype
  const orig = {
    sw: Object.getOwnPropertyDescriptor(proto, 'scrollWidth'),
    cw: Object.getOwnPropertyDescriptor(proto, 'clientWidth'),
  }
  // 스크롤 영역(overflow-x-auto 클래스를 가진 요소)만 폭을 흉내 낸다 — jsdom 은 레이아웃이 없다
  const mockWidths = (scrollWidth: number, clientWidth: number) => {
    Object.defineProperty(proto, 'scrollWidth', {
      configurable: true,
      get() {
        return (this as HTMLElement).className.includes('overflow-x-auto') ? scrollWidth : 0
      },
    })
    Object.defineProperty(proto, 'clientWidth', {
      configurable: true,
      get() {
        return (this as HTMLElement).className.includes('overflow-x-auto') ? clientWidth : 0
      },
    })
  }
  // 훅이 paint 이후 rAF 두 겹으로 폭을 재므로 두 프레임을 기다린다
  const waitForScheduledMeasurement = async () => {
    await act(
      () =>
        new Promise<void>((resolve) => {
          requestAnimationFrame(() => requestAnimationFrame(() => resolve()))
        }),
    )
  }
  afterEach(() => {
    if (orig.sw) Object.defineProperty(proto, 'scrollWidth', orig.sw)
    else delete (proto as unknown as Record<string, unknown>).scrollWidth
    if (orig.cw) Object.defineProperty(proto, 'clientWidth', orig.cw)
    else delete (proto as unknown as Record<string, unknown>).clientWidth
  })

  const renderChips = () =>
    render(<ToggleChips chips={chips} label="필터" testIds={{ row: 'chips', chip: 'chip', count: 'count' }} />)

  it('넘치지 않으면 페이드가 없다', async () => {
    mockWidths(300, 300)
    renderChips()
    await waitForScheduledMeasurement()
    expect(screen.queryByTestId('chips-fade')).toBeNull()
  })

  it('넘치면 오른쪽 끝 페이드가 보인다', async () => {
    mockWidths(500, 300)
    renderChips()
    await waitForScheduledMeasurement()
    const fade = screen.getByTestId('chips-fade')
    expect(fade).toHaveAttribute('aria-hidden', 'true')
    expect(fade).toHaveClass('pointer-events-none')
  })

  it('끝까지 굴리면 페이드가 사라진다', async () => {
    mockWidths(500, 300)
    renderChips()
    await waitForScheduledMeasurement()
    expect(screen.getByTestId('chips-fade')).toBeInTheDocument()
    // 끝(200 + 300 = 500)까지 스크롤
    const row = screen.getByTestId('chips')
    row.scrollLeft = 200
    fireEvent.scroll(row)
    expect(screen.queryByTestId('chips-fade')).toBeNull()
  })
})
