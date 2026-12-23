// ToggleChips — 칩 행이 넘칠 때만 오른쪽 끝 페이드가 보이는지(WP-3009), 켜진 칩 맞춤이 손으로 민 자리를 지키는지(WP-3361) 검증한다.
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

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

describe('ToggleChips 켜진 칩 맞춤', () => {
  const proto = HTMLElement.prototype
  // 가짜 레이아웃 — 칩은 스크롤 내용 안의 자리로 두고, 화면 자리는 scrollLeft 를 뺀 값으로 돌려준다
  let boxes: Record<string, { left: number; right: number }>
  let scrollWidth: number
  let scrollLeft: number
  let rowWidth: number
  // 관찰 중인 요소와 통지 — 요소를 함께 적어, 크기가 바뀐 요소를 지켜보는 쪽만 부른다
  let observed: { el: Element; notify: () => void }[]

  // 브라우저처럼 스크롤 위치를 범위 안으로 당긴다
  const clamp = (v: number) => Math.max(0, Math.min(v, scrollWidth - rowWidth))
  const isRow = (el: Element) => el.getAttribute('role') === 'group'

  // 브라우저 순서대로 — 위치를 범위 안으로 당긴 뒤 그 요소를 지켜보는 쪽에 알린다
  const resized = (el: Element) => {
    scrollLeft = clamp(scrollLeft)
    act(() => observed.filter((o) => o.el === el).forEach((o) => o.notify()))
  }

  // 마지막 칩의 자리와 내용 폭을 바꾼 뒤 크기 변화를 알린다
  const resizeLast = (left: number, right: number) => {
    boxes['chip-c'] = { left, right }
    scrollWidth = right + 4
    resized(screen.getByTestId('chip-c'))
  }

  // 칩은 그대로 두고 줄의 폭만 바꾼다(화면 회전)
  const resizeRow = (width: number) => {
    rowWidth = width
    resized(screen.getByTestId('chips'))
  }

  beforeEach(() => {
    boxes = { 'chip-a': { left: 0, right: 160 }, 'chip-b': { left: 168, right: 328 }, 'chip-c': { left: 336, right: 496 } }
    scrollWidth = 500
    scrollLeft = 0
    rowWidth = 300
    observed = []
    vi.stubGlobal(
      'ResizeObserver',
      class {
        private notify: () => void
        constructor(callback: ResizeObserverCallback) {
          this.notify = () => callback([], this)
        }
        observe(el: Element) {
          observed.push({ el, notify: this.notify })
        }
        unobserve() {}
        disconnect() {
          observed = observed.filter((o) => o.notify !== this.notify)
        }
      },
    )
    // 줄에만 가짜 값을 준다 — 다른 요소는 레이아웃이 없는 환경의 0 그대로
    const rowOnly = (name: 'scrollLeft' | 'scrollWidth' | 'clientWidth', read: () => number) =>
      vi.spyOn(proto, name, 'get').mockImplementation(function (this: HTMLElement) {
        return isRow(this) ? read() : 0
      })
    rowOnly('scrollLeft', () => scrollLeft)
    rowOnly('scrollWidth', () => scrollWidth)
    rowOnly('clientWidth', () => rowWidth)
    vi.spyOn(proto, 'scrollLeft', 'set').mockImplementation(function (this: HTMLElement, v: number) {
      if (isRow(this)) scrollLeft = clamp(v)
    })
    vi.spyOn(proto, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
      const box = isRow(this) ? { left: scrollLeft, right: scrollLeft + rowWidth } : boxes[this.dataset.testid ?? '']
      return (box ? { left: box.left - scrollLeft, right: box.right - scrollLeft } : { left: 0, right: 0 }) as DOMRect
    })
  })

  afterEach(() => {
    // 언마운트를 먼저 해야 남은 잼(rAF 예약)이 반쯤 되돌린 값을 읽지 않는다
    cleanup()
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
  })

  const ui = (onKey: string) => (
    <ToggleChips
      chips={chips.map((c) => ({ ...c, on: c.key === onKey }))}
      label="필터"
      testIds={{ row: 'chips', chip: 'chip', count: 'count' }}
    />
  )
  const expectInRow = (testId: string) => {
    const box = screen.getByTestId(testId).getBoundingClientRect()
    expect(box.left).toBeGreaterThanOrEqual(0)
    expect(box.right).toBeLessThanOrEqual(rowWidth)
  }

  it('사람이 줄을 민 뒤에는 칩 폭이 바뀌어도 되돌리지 않는다', () => {
    render(ui('a'))
    const row = screen.getByTestId('chips')
    row.scrollLeft = 200
    resizeLast(376, 536)
    expect(row.scrollLeft).toBe(200)
  })

  it('끝 칩이 켜진 줄을 왼쪽으로 민 것도 되돌리지 않는다', () => {
    render(ui('c'))
    const row = screen.getByTestId('chips')
    row.scrollLeft = 20
    resizeLast(376, 536)
    expect(row.scrollLeft).toBe(20)
  })

  it('밀지 않았으면 넓어진 칩에 맞춰 다시 굴린다', () => {
    render(ui('c'))
    expectInRow('chip-c')
    resizeLast(376, 536)
    expectInRow('chip-c')
  })

  it('민 뒤 다른 칩을 켜면 그 칩이 보이게 굴린다', () => {
    const { rerender } = render(ui('a'))
    screen.getByTestId('chips').scrollLeft = 100
    rerender(ui('c'))
    expectInRow('chip-c')
  })

  it('칩이 좁아져 위치가 당겨진 것은 민 것으로 보지 않는다', () => {
    render(ui('c'))
    resizeLast(336, 426)
    expectInRow('chip-c')
    resizeLast(336, 496)
    expectInRow('chip-c')
  })

  it('화면을 돌렸다 되돌려도 켜진 칩이 보인다', () => {
    render(ui('c'))
    resizeRow(450)
    expectInRow('chip-c')
    resizeRow(300)
    expectInRow('chip-c')
  })
})
