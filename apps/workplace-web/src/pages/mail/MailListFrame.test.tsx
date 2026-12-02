// 메일 목록 틀(WP-2268) — 손잡이 접근성, 저장 폭 반영, 키보드·더블클릭 확정.
import { fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { memoryStorage } from '@/test/memoryStorage'

import { MailListFrame } from './MailListFrame'

beforeEach(() => {
  vi.stubGlobal('localStorage', memoryStorage())
  // jsdom 은 레이아웃이 없어 부모 폭이 0 — 상한이 최소 폭으로 눌리지 않게 1600 으로 준다.
  vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(1600)
  // 훅은 틀의 보이는 폭(getBoundingClientRect)에서 시작한다 — 틀의 --mail-list-w 를 그 폭으로 돌려준다.
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
    const w = parseFloat(this.style.getPropertyValue('--mail-list-w')) || 0
    return { width: w } as DOMRect
  })
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} unobserve() {} })
})
afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

const frameWidth = () => screen.getByTestId('mail-list').style.getPropertyValue('--mail-list-w')

function setup() {
  render(
    <div>
      <MailListFrame data-testid="mail-list" className="extra">
        <span>목록</span>
      </MailListFrame>
    </div>,
  )
  return screen.getByRole('separator', { name: '메일 목록 폭 조절' })
}

describe('MailListFrame', () => {
  it('손잡이가 분할선 역할과 이름을 갖고, 초기 폭은 기본 448px', () => {
    const handle = setup()
    expect(handle.getAttribute('data-testid')).toBe('mail-list-resize-handle')
    expect(frameWidth()).toBe('448px')
    expect(screen.getByTestId('mail-list').className).toContain('extra')
  })

  it('저장된 폭으로 시작하면 그 폭의 고정 폭 배치', () => {
    localStorage.setItem('mail-list-width', '500')
    setup()
    expect(frameWidth()).toBe('500px')
    expect(screen.getByTestId('mail-list').className).toContain('lg:flex-none')
  })

  it('ArrowRight 는 16px 넓히고 저장, Home 은 최소 폭, 더블클릭은 기본 폭(키 삭제)', () => {
    const handle = setup()
    handle.focus()
    fireEvent.keyDown(handle, { key: 'ArrowRight' })
    expect(frameWidth()).toBe('464px')
    expect(localStorage.getItem('mail-list-width')).toBe('464')
    fireEvent.keyDown(handle, { key: 'Home' })
    expect(frameWidth()).toBe('320px')
    fireEvent.doubleClick(handle)
    expect(frameWidth()).toBe('448px')
    expect(localStorage.getItem('mail-list-width')).toBeNull()
  })
  it('End 는 그 화면의 상한(부모 폭 60%)까지 늘리고, 키보드가 상한을 넘기지 않는다', () => {
    const handle = setup()
    handle.focus()
    fireEvent.keyDown(handle, { key: 'End' })
    expect(frameWidth()).toBe('960px')
    expect(Number(handle.getAttribute('aria-valuenow'))).toBeLessThanOrEqual(Number(handle.getAttribute('aria-valuemax')))
    expect(handle.getAttribute('aria-valuemax')).toBe('960')
    // 상한에서 더 넓히려 해도 그대로.
    fireEvent.keyDown(handle, { key: 'ArrowRight' })
    expect(frameWidth()).toBe('960px')
    expect(localStorage.getItem('mail-list-width')).toBe('960')
  })

  it('저장값이 상한보다 커도 aria-valuenow 는 상한을 넘지 않는다', () => {
    localStorage.setItem('mail-list-width', '3000')
    const handle = setup()
    expect(Number(handle.getAttribute('aria-valuenow'))).toBeLessThanOrEqual(Number(handle.getAttribute('aria-valuemax')))
  })

  it('저장값이 없으면 예전 flex 배치(lg:max-w-md), 조절하면 고정 폭, 더블클릭하면 다시 예전 배치', () => {
    const handle = setup()
    const frame = screen.getByTestId('mail-list')
    expect(frame.className).toContain('lg:max-w-md')
    expect(frame.className).not.toContain('lg:flex-none')
    expect(frame.className).not.toContain('lg:min-w-80')
    handle.focus()
    fireEvent.keyDown(handle, { key: 'ArrowRight' })
    expect(frame.className).toContain('lg:w-[var(--mail-list-w)]')
    expect(frame.className).toContain('lg:flex-none')
    fireEvent.doubleClick(handle)
    expect(frame.className).toContain('lg:max-w-md')
    expect(frame.className).not.toContain('lg:flex-none')
  })

  it('방향키로 448 에 닿아도 고정 폭과 저장값을 유지하고, 더블클릭만 키를 지워 flex 배치로 돌린다', () => {
    localStorage.setItem('mail-list-width', '432')
    const handle = setup()
    const frame = screen.getByTestId('mail-list')
    handle.focus()
    fireEvent.keyDown(handle, { key: 'ArrowRight' })
    expect(frameWidth()).toBe('448px')
    expect(localStorage.getItem('mail-list-width')).toBe('448')
    expect(frame.className).toContain('lg:flex-none')
    fireEvent.doubleClick(handle)
    expect(localStorage.getItem('mail-list-width')).toBeNull()
    expect(frame.className).not.toContain('lg:flex-none')
    expect(frame.className).toContain('lg:max-w-md')
  })

  it('메일 영역이 534px 미만이면 valuemax 는 60%, valuemin 은 그보다 크지 않다', () => {
    vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(400)
    const handle = setup()
    expect(handle.getAttribute('aria-valuemax')).toBe('240')
    expect(handle.getAttribute('aria-valuemin')).toBe('240')
  })

  it('조절 전 aria-valuenow 는 측정한 보이는 폭이다', () => {
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue({ width: 380 } as DOMRect)
    const handle = setup()
    expect(handle.getAttribute('aria-valuenow')).toBe('380')
  })

  it('끌다가 시작 폭으로 돌아와 확정 없이 끝나면 조절 전 배치를 되돌린다', () => {
    vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => { cb(0); return 1 })
    const handle = setup()
    const frame = screen.getByTestId('mail-list')
    fireEvent.pointerDown(handle, { button: 0, clientX: 100, pointerId: 1 })
    fireEvent(window, new MouseEvent('pointermove', { clientX: 140 }))
    expect(frame.className).toContain('lg:flex-none')
    fireEvent(window, new MouseEvent('pointermove', { clientX: 100 }))
    fireEvent(window, new MouseEvent('pointerup'))
    expect(frame.className).not.toContain('lg:flex-none')
    expect(localStorage.getItem('mail-list-width')).toBeNull()
  })
})
