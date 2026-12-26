// 늦게 나타난 포털과 헤더도 연결하고 접기 전환이 끝난 뒤에만 다음 단계를 판정한다.
import { act, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { COVER_TITLE_ATTR, COVER_TITLE_MODAL, HEADER_DOCK_ATTR } from './headerDensity'
import { HeaderDensityProvider, useHeaderDensity, useHeaderDensityHeader } from './HeaderDensityContext'
import { useAiActionsWidth } from './useAiActionsWidth'

function Fixture({ mounted, chipMounted = mounted, ai = true, dock = false, aux = true, title = false, actions = true }: {
  mounted: boolean
  chipMounted?: boolean
  ai?: boolean
  dock?: boolean
  /** 접을 보조 액션이 있는지. */
  aux?: boolean
  /** 좌측 그룹에 제목 표식(data-ai-title)을 가진 h1 을 둘지(WP-3539). */
  title?: boolean
  /** 헤더에 액션 묶음이 있는지. */
  actions?: boolean
}) {
  useAiActionsWidth()
  const { folded, circle, docked } = useHeaderDensity()
  const register = useHeaderDensityHeader()
  // WP-2925 리뷰 후속 — 실제 배치처럼 상단 틀을 body 포털이 아니라 [data-ai-page-root] 안, 헤더(본문) 옆에 둔다.
  return <div data-ai-page-root>
    <output data-docked={docked}>{`${folded}/${circle}`}</output>
    {chipMounted && <div data-ai-chip>{ai && <button data-ai-density-chip />}</div>}
    {mounted && <header ref={register} data-ai-has-auxiliary-actions={aux}>
      <div data-ai-left-group>{title && <h1 data-ai-title>2026년 12월</h1>}</div>
      {/* 헤더 넣기 자리(WP-1611) — 있을 때만 마지막 단계로 간다. */}
      {dock && <div {...{ [HEADER_DOCK_ATTR]: '' }} />}
      {actions && <div data-ai-actions>{folded ? '더보기' : '설정'}</div>}
    </header>}
  </div>
}

/**
 * ResizeObserver 스텁. observe 대상을 기록하고, auto 면 observe 직후 첫 알림을 act 안에서 부르게 큐에 넣는다(WP-2078).
 * 실제 ResizeObserver 처럼 disconnect 된 관찰자는 깨우지 않는다 — 정리 경로를 함께 검증하려는 것.
 */
function stubRo({ auto = false }: { auto?: boolean } = {}) {
  const instances: { cb: ResizeObserverCallback; targets: Set<Element> }[] = []
  const observed: Element[] = []
  vi.stubGlobal('ResizeObserver', class {
    cb: ResizeObserverCallback
    targets = new Set<Element>()
    constructor(cb: ResizeObserverCallback) { this.cb = cb; instances.push(this) }
    observe(target: Element) {
      this.targets.add(target)
      observed.push(target)
      // 큐에 넣은 사이 disconnect·unobserve 됐으면 실제 브라우저처럼 알리지 않는다.
      if (auto) queueMicrotask(() => {
        if (this.targets.has(target)) act(() => { this.cb([], this as unknown as ResizeObserver) })
      })
    }
    unobserve(target: Element) { this.targets.delete(target) }
    disconnect() { this.targets.clear() }
  })
  /** 관찰 대상이 조건에 맞는 관찰자만 act 안에서 깨운다. */
  const wake = (match: (targets: Set<Element>) => boolean) => act(() => {
    for (const { cb, targets } of instances) if (match(targets)) cb([], {} as ResizeObserver)
  })
  /** 관찰 중인(disconnect 되지 않은) 관찰자만 깨운다. */
  const notify = () => wake((targets) => targets.size > 0)
  /** 그 요소를 관찰 중인 관찰자만 깨운다. */
  const notifyFor = (target: Element) => wake((targets) => targets.has(target))
  return { notify, notifyFor, observed }
}

/** 칩은 멀리(left 2000, 접히지 않음), 모든 요소 폭 100 으로 돌려주는 getBoundingClientRect 모의. */
function mockRects() {
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
    const left = this.hasAttribute('data-ai-chip') ? 2000 : 0
    return { left, right: left + 100, width: 100 } as DOMRect
  })
}

describe('HeaderDensityProvider', () => {
  afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals() })

  it('포털 삽입으로 깨어난 관찰자는 다음 프레임에 한 번만 밀도를 잰다', async () => {
    stubRo()
    const requestFrame = vi.fn<(callback: FrameRequestCallback) => number>().mockReturnValue(1)
    vi.stubGlobal('requestAnimationFrame', requestFrame)
    const view = render(<HeaderDensityProvider><Fixture mounted chipMounted={false} /></HeaderDensityProvider>)
    const rect = vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
      const left = this.hasAttribute('data-ai-chip') ? 120 : 0
      return { left, right: left + 100, width: 100 } as DOMRect
    })

    await act(async () => {
      view.rerender(<HeaderDensityProvider><Fixture mounted /></HeaderDensityProvider>)
      // 셸 직속 틀과 헤더가 같은 프레임에 바뀌어 두 관찰자가 모두 깨어난다.
      screen.getByRole('banner').append(document.createElement('span'))
      expect(rect).not.toHaveBeenCalled()
    })

    expect(rect).not.toHaveBeenCalled()
    expect(screen.getByRole('status').textContent).toBe('false/false')
    expect(requestFrame).toHaveBeenCalledTimes(1)
    act(() => { requestFrame.mock.calls[0][0](0) })
    expect(rect).toHaveBeenCalled()
    expect(screen.getByRole('status').textContent).toBe('true/false')
  })

  it('숨은 탭처럼 프레임이 오지 않아도 짧은 대비 타이머로 한 번 잰다', async () => {
    stubRo()
    // rAF 가 끝내 불리지 않는 상황(백그라운드 탭) — 예약만 받고 콜백은 돌리지 않는다.
    const requestFrame = vi.fn<(callback: FrameRequestCallback) => number>().mockReturnValue(1)
    vi.stubGlobal('requestAnimationFrame', requestFrame)
    const cancelFrame = vi.fn()
    vi.stubGlobal('cancelAnimationFrame', cancelFrame)
    const view = render(<HeaderDensityProvider><Fixture mounted chipMounted={false} /></HeaderDensityProvider>)
    const rect = vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
      const left = this.hasAttribute('data-ai-chip') ? 120 : 0
      return { left, right: left + 100, width: 100 } as DOMRect
    })

    await act(async () => {
      view.rerender(<HeaderDensityProvider><Fixture mounted /></HeaderDensityProvider>)
    })
    expect(rect).not.toHaveBeenCalled()
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 150)) })
    expect(rect).toHaveBeenCalled()
    expect(screen.getByRole('status').textContent).toBe('true/false')
    // 타이머가 먼저 재면 남은 프레임 예약은 거둔다.
    expect(cancelFrame).toHaveBeenCalledWith(1)
  })

  it('제공자 이후 나타난 헤더와 포털을 측정해 접은 다음 동그라미로 줄인다', async () => {
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
      const left = this.hasAttribute('data-ai-chip') ? 120 : 0
      return { left, right: left + 100, width: 100 } as DOMRect
    })
    const view = render(<HeaderDensityProvider><Fixture mounted={false} /></HeaderDensityProvider>)
    expect(screen.getByRole('status').textContent).toBe('false/false')
    view.rerender(<HeaderDensityProvider><Fixture mounted /></HeaderDensityProvider>)
    await waitFor(() => expect(screen.getByRole('status').textContent).toBe('true/false'))
    expect(document.querySelector<HTMLElement>('[data-ai-chip]')?.style.getPropertyValue('--ai-actions-width')).toBe('100px')
    await waitFor(() => expect(screen.getByRole('status').textContent).toBe('true/true'))
    view.rerender(<HeaderDensityProvider><Fixture mounted={false} /></HeaderDensityProvider>)
    await waitFor(() => expect(screen.getByRole('status').textContent).toBe('false/false'))
  })

  // WP-3657: 창(서랍) 안의 머리 줄이 나중에 붙었다 떨어져도 페이지 머리 줄 등록은 남아야 한다.
  it('나중 헤더가 떨어지면 앞 헤더로 다시 잰다', async () => {
    stubRo()
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
      const left = this.hasAttribute('data-ai-chip') ? 120 : 0
      return { left, right: left + 100, width: 100 } as DOMRect
    })
    /** 페이지 헤더(접을 것 있음) 뒤에 창 안 헤더(접을 것 없음)가 붙고 떨어진다. */
    function Two({ second }: { second: boolean }) {
      const { folded } = useHeaderDensity()
      const register = useHeaderDensityHeader()
      return <div data-ai-page-root>
        <output>{String(folded)}</output>
        <div data-ai-chip><button data-ai-density-chip /></div>
        <header ref={register} data-ai-has-auxiliary-actions><div data-ai-left-group /><div data-ai-actions /></header>
        {second && <header ref={register} data-ai-has-auxiliary-actions={false}><div data-ai-left-group /></header>}
      </div>
    }
    const view = render(<HeaderDensityProvider><Two second={false} /></HeaderDensityProvider>)
    await waitFor(() => expect(screen.getByRole('status').textContent).toBe('true'))
    view.rerender(<HeaderDensityProvider><Two second /></HeaderDensityProvider>)
    await waitFor(() => expect(screen.getByRole('status').textContent).toBe('false'))
    view.rerender(<HeaderDensityProvider><Two second={false} /></HeaderDensityProvider>)
    await waitFor(() => expect(screen.getByRole('status').textContent).toBe('true'))
  })

  it('늦게 연결한 칩의 크기가 바뀌면 관찰자가 밀도를 다시 계산한다', async () => {
    const ro = stubRo({ auto: true })
    let chipLeft = 500
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
      const left = this.hasAttribute('data-ai-chip') ? chipLeft : 0
      return { left, right: left + 100, width: 100 } as DOMRect
    })
    const view = render(<HeaderDensityProvider><Fixture mounted={false} /></HeaderDensityProvider>)
    view.rerender(<HeaderDensityProvider><Fixture mounted /></HeaderDensityProvider>)
    await waitFor(() => expect(document.querySelector<HTMLElement>('[data-ai-chip]')?.style.getPropertyValue('--ai-actions-width')).toBe('100px'))
    chipLeft = 120
    ro.notifyFor(document.querySelector('[data-ai-chip]')!)
    expect(screen.getByRole('status').textContent).toBe('true/false')
  })

  it('헤더 액션이 그대로인 상태에서 늦게 추가된 칩에도 액션 폭을 전달한다', async () => {
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue({ left: 500, right: 600, width: 100 } as DOMRect)
    const view = render(<HeaderDensityProvider><Fixture mounted chipMounted={false} /></HeaderDensityProvider>)
    view.rerender(<HeaderDensityProvider><Fixture mounted /></HeaderDensityProvider>)
    await waitFor(() => expect(document.querySelector<HTMLElement>('[data-ai-chip]')?.style.getPropertyValue('--ai-actions-width')).toBe('100px'))
  })

  it('액션 오른쪽이 비어 있으면(홈처럼 가운데로 모은 제목 줄) 본문 오른쪽 끝까지의 거리를 전달하고, 헤더 폭이 바뀌면 다시 잰다 (WP-3327)', async () => {
    const ro = stubRo({ auto: true })
    let headerRight = 2000
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
      if (this.tagName === 'HEADER') return { left: 0, right: headerRight, width: headerRight } as DOMRect
      const left = this.hasAttribute('data-ai-chip') ? 900 : this.hasAttribute('data-ai-actions') ? 1500 : 0
      return { left, right: left + 100, width: 100 } as DOMRect
    })
    render(<HeaderDensityProvider><Fixture mounted /></HeaderDensityProvider>)
    const room = () => document.querySelector<HTMLElement>('[data-ai-chip]')?.style.getPropertyValue('--ai-actions-width')
    // 2000 - 여백 16 - 액션 왼쪽 끝 1500
    await waitFor(() => expect(room()).toBe('484px'))
    headerRight = 1800
    ro.notifyFor(document.querySelector('header')!)
    expect(room()).toBe('284px')
  })

  // WP-2934: 헤더가 React 밖에서 다른 셸로 옮겨져도(NodeSlot 처럼) 새 셸의 틀을 다시 찾아야 한다.
  // 리뷰 후속: 실제 브라우저 순서대로 창 resize 가 셸 교체보다 먼저 오고, 헤더가 옮겨진 뒤에는 그 크기 알림(ResizeObserver)만 온다.

  /** 프레임 예약을 모아 두었다가 flush 로 실행한다 — 안정 대기(250ms) 재측정보다 먼저 판정해 RO 경로만으로 회복하는지 본다. */
  function stubFrames() {
    const frames: FrameRequestCallback[] = []
    vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => frames.push(cb))
    vi.stubGlobal('cancelAnimationFrame', () => {})
    return { requestFrame: frames, flush: () => act(() => { for (const cb of frames.splice(0)) cb(0) }) }
  }

  /** 렌더 전에 body 에 붙여 둔 새 셸 — 렌더 뒤에 붙이면 body 관찰자 알림이 우연히 attach 를 불러 회복 경로를 가린다. */
  function newShellEl() {
    const shell = document.createElement('div')
    shell.setAttribute('data-ai-page-root', '')
    document.body.append(shell)
    return shell
  }

  /** 밀도 칩을 품은 상단 가운데 틀. */
  function chipEl() {
    const chip = document.createElement('div')
    chip.setAttribute('data-ai-chip', '')
    const densityChip = document.createElement('button')
    densityChip.setAttribute('data-ai-density-chip', '')
    chip.append(densityChip)
    return chip
  }

  it('창 크기 변화 뒤 헤더가 새 셸로 옮겨지면 RO 알림으로 새 셸을 따라가 그 셸에 붙은 틀로 밀도를 다시 잰다', async () => {
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
      const left = this.hasAttribute('data-ai-chip') ? 120 : 0
      return { left, right: left + 100, width: 100 } as DOMRect
    })
    const { flush } = stubFrames()
    const ro = stubRo()
    const newShell = newShellEl()
    try {
      render(<HeaderDensityProvider><Fixture mounted chipMounted={false} /></HeaderDensityProvider>)
      expect(screen.getByRole('status').textContent).toBe('false/false')
      // 셸 교체 커밋 전의 resize — 이때 attach 는 아직 옛 셸을 본다.
      act(() => { window.dispatchEvent(new Event('resize')) })
      const header = screen.getByRole('banner')
      newShell.append(header)
      await act(async () => { await Promise.resolve() })
      // 옮겨진 헤더의 크기 알림이 새 셸로 옮길 계기다.
      ro.notifyFor(header)
      await act(async () => { newShell.append(chipEl()); await Promise.resolve() })
      flush()
      expect(screen.getByRole('status').textContent).toBe('true/false')
    } finally {
      newShell.remove()
    }
  })

  it('창 크기 변화 뒤 헤더가 새 셸로 옮겨지면 액션 크기 알림으로 새 셸에 붙는 틀에 액션 폭을 넣는다(useAiActionsWidth)', async () => {
    stubFrames()
    mockRects()
    const ro = stubRo({ auto: true })
    const newShell = newShellEl()
    try {
      render(<HeaderDensityProvider><Fixture mounted chipMounted={false} /></HeaderDensityProvider>)
      await act(async () => { await Promise.resolve() })
      act(() => { window.dispatchEvent(new Event('resize')) })
      const header = screen.getByRole('banner')
      newShell.append(header)
      await act(async () => { await Promise.resolve() })
      ro.notifyFor(header.querySelector('[data-ai-actions]')!)
      const chip = chipEl()
      await act(async () => { newShell.append(chip); await Promise.resolve() })
      await waitFor(() => expect(chip.style.getPropertyValue('--ai-actions-width')).toBe('100px'))
    } finally {
      newShell.remove()
    }
  })

  it('셸이 바뀐 뒤에는 옛 셸에 붙은 틀 변화로 깨지 않는다', async () => {
    const { requestFrame, flush } = stubFrames()
    mockRects()
    const ro = stubRo()
    const newShell = newShellEl()
    try {
      render(<HeaderDensityProvider><Fixture mounted chipMounted={false} /></HeaderDensityProvider>)
      const oldShell = screen.getByRole('status').closest('[data-ai-page-root]')!
      act(() => { window.dispatchEvent(new Event('resize')) })
      newShell.append(screen.getByRole('banner'))
      await act(async () => { await Promise.resolve() })
      // 옮겨진 뒤의 RO 알림으로 두 관찰자(밀도·액션 폭)가 새 셸을 따라간다.
      ro.notify()
      flush()
      // 거름(touchesFrame)만으로 통과하지 않게 평범한 div 가 아니라 틀(data-ai-chip)을 옛 셸에 붙인다.
      await act(async () => { oldShell.append(chipEl()); await Promise.resolve() })
      expect(requestFrame).toHaveLength(0)
    } finally {
      newShell.remove()
    }
  })

  // 아래 기하 모의값의 196 = 틀 폭 100 + 틀 오른쪽 검색·「?」 자리와 액션 앞 간격 96(WP-1505 에서 56 → 96).
  // 40px 늘어난 만큼 액션 오른쪽 경계(right·actionsRight)도 40 옮겨 칩 위치·복귀 여유는 예전 판정과 같은 값으로 둔다.
  it.each([-200, 100])('접기 안정 대기 중 액션 오른쪽 경계가 %ipx 이동해도 접기 폭만 복귀 여유로 쓴다', async (resize) => {
    let right = 1040
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
      const folded = screen.queryByRole('status')?.textContent?.startsWith('true') ?? false
      const actionsWidth = folded ? 428 : 678
      const left = this.hasAttribute('data-ai-chip') ? right - actionsWidth - 196 : 0
      return { left, right: this.hasAttribute('data-ai-actions') ? right : left + 100, width: this.hasAttribute('data-ai-actions') ? actionsWidth : 100 } as DOMRect
    })
    render(<HeaderDensityProvider><Fixture mounted /></HeaderDensityProvider>)
    await waitFor(() => expect(screen.getByRole('status').textContent).toBe('true/false'))
    right += resize
    act(() => window.dispatchEvent(new Event('resize')))
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 300)) })
    if (resize < 0) {
      right += 20
      act(() => window.dispatchEvent(new Event('resize')))
      expect(screen.getByRole('status').textContent).toBe('true/false')
    } else {
      expect(screen.getByRole('status').textContent).toBe('false/false')
    }
  })

  it('중앙 한계가 액션 접기 이동을 제한하면 현재 배치의 실제 이동분만 사용한다', async () => {
    let right = 1040
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
      const folded = screen.queryByRole('status')?.textContent?.startsWith('true') ?? false
      const actionsWidth = folded ? 428 : 678
      const left = this.hasAttribute('data-ai-chip') ? Math.min(216, right - actionsWidth - 196) : 0
      return { left, right: this.hasAttribute('data-ai-actions') ? right : left + 100, width: this.hasAttribute('data-ai-actions') ? actionsWidth : 100 } as DOMRect
    })
    render(<HeaderDensityProvider><Fixture mounted /></HeaderDensityProvider>)
    await waitFor(() => expect(screen.getByRole('status').textContent).toBe('true/false'))
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 300)) })
    expect(screen.getByRole('status').textContent).toBe('true/false')
    right += 20
    act(() => window.dispatchEvent(new Event('resize')))
    expect(screen.getByRole('status').textContent).toBe('false/false')
  })

  it('제목 그룹 폭이 0이어도 유효한 좌표로 접기와 동그라미를 판정한다', async () => {
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
      const left = this.hasAttribute('data-ai-chip') ? -60 : 128
      return { left, right: left + 140, width: this.hasAttribute('data-ai-left-group') ? 0 : 140 } as DOMRect
    })
    render(<HeaderDensityProvider><Fixture mounted /></HeaderDensityProvider>)
    await waitFor(() => expect(screen.getByRole('status').textContent).toBe('true/true'))
  })

  it('동그라미에서 알약으로 바뀐 커밋에서 칩 오프셋을 함께 갱신한다', async () => {
    let chipLeft = 120
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
      const circle = screen.queryByRole('status')?.textContent?.endsWith('/true') ?? false
      const left = this.hasAttribute('data-ai-chip') ? chipLeft : 0
      const width = this.hasAttribute('data-ai-chip') && circle ? 32 : 140
      return { left, right: left + width, width } as DOMRect
    })
    render(<HeaderDensityProvider><Fixture mounted /></HeaderDensityProvider>)
    await waitFor(() => expect(screen.getByRole('status').textContent).toBe('true/true'))
    expect(document.querySelector<HTMLElement>('[data-ai-chip]')?.style.getPropertyValue('--ai-chip-offset')).toBe('128px')
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 300)) })
    chipLeft = 300
    act(() => window.dispatchEvent(new Event('resize')))
    expect(screen.getByRole('status').textContent).toBe('true/false')
    expect(document.querySelector<HTMLElement>('[data-ai-chip]')?.style.getPropertyValue('--ai-chip-offset')).toBe('182px')
  })

  it('검색만 있으면 제목 공간이 계속 좁아도 동그라미 상태에 진입하지 않는다', async () => {
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
      return { left: this.hasAttribute('data-ai-chip') ? 120 : 0, right: 220, width: 100 } as DOMRect
    })
    render(<HeaderDensityProvider><Fixture mounted ai={false} /></HeaderDensityProvider>)
    await waitFor(() => expect(screen.getByRole('status').textContent).toBe('true/false'))
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 300)) })
    expect(screen.getByRole('status').textContent).toBe('true/false')
  })

  // WP-1611: 숨긴 틀도 폭·위치가 남으므로 같은 측정으로 헤더 넣기에 들어가고, 넓어지면 같은 측정으로 돌아간다.
  it('헤더 자리가 있으면 동그라미 다음 안정 대기 뒤 헤더로 넣고, 160 + 40px 를 넘으면 돌아간다', async () => {
    let chipLeft = 120
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
      const left = this.hasAttribute('data-ai-chip') ? chipLeft : 0
      return { left, right: left + 32, width: 32 } as DOMRect
    })
    render(<HeaderDensityProvider><Fixture mounted dock /></HeaderDensityProvider>)
    const status = () => screen.getByRole('status')
    await waitFor(() => expect(status().textContent).toBe('true/true'), { timeout: 2000 })
    await waitFor(() => expect(status().dataset.docked).toBe('true'), { timeout: 2000 })
    // 제목 자리 200px(= 216 − 16)는 이력 구간이라 그대로 헤더에 있다.
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 300)) })
    chipLeft = 216
    act(() => window.dispatchEvent(new Event('resize')))
    expect(status().dataset.docked).toBe('true')
    chipLeft = 217
    act(() => window.dispatchEvent(new Event('resize')))
    expect(status().dataset.docked).toBe('false')
    expect(status().textContent).toBe('true/true')
  })

  // WP-1612: 패널이 열려 틀이 left 전환으로 옮겨 가도 크기는 그대로라 ResizeObserver 가 깨우지 않는다.
  // 전환이 끝난(틀 자신의 left transitionend) 뒤 다시 재야 짧은 경로에서도 헤더 넣기까지 간다.
  it('틀의 left 전환이 끝나면 다시 재 헤더 넣기까지 가고, 다른 속성·자식에서 버블된 종료는 무시한다', async () => {
    // 관찰자는 observe 직후 첫 알림만 준다(WP-2078 — 첫 값은 이 알림이 넣는다). 그 뒤로는 크기 변화 없이 위치만 바뀌는 상황.
    stubRo({ auto: true })
    let chipLeft = 500
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
      const left = this.hasAttribute('data-ai-chip') ? chipLeft : 0
      return { left, right: left + 32, width: 32 } as DOMRect
    })
    render(<HeaderDensityProvider><Fixture mounted dock /></HeaderDensityProvider>)
    const status = () => screen.getByRole('status')
    const chip = document.querySelector<HTMLElement>('[data-ai-chip]')!
    const end = (target: Element, propertyName: string) => act(() => {
      const event = new Event('transitionend', { bubbles: true })
      Object.defineProperty(event, 'propertyName', { value: propertyName })
      target.dispatchEvent(event)
    })
    await waitFor(() => expect(chip.style.getPropertyValue('--ai-actions-width')).toBe('32px'))
    expect(status().textContent).toBe('false/false')
    // 전환 끝에 옮겨 간 자리 — 제목 자리 104px.
    chipLeft = 120
    end(chip, 'width')
    end(chip.querySelector('[data-ai-density-chip]')!, 'left')
    expect(status().textContent).toBe('false/false')
    end(chip, 'left')
    expect(status().textContent).toBe('true/false')
    await waitFor(() => expect(status().dataset.docked).toBe('true'), { timeout: 2000 })
    expect(status().textContent).toBe('true/true')
  })

  it('헤더 자리가 없으면 끝까지 좁아도 헤더 넣기에 들어가지 않는다', async () => {
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
      const left = this.hasAttribute('data-ai-chip') ? 120 : 0
      return { left, right: left + 32, width: 32 } as DOMRect
    })
    render(<HeaderDensityProvider><Fixture mounted /></HeaderDensityProvider>)
    await waitFor(() => expect(screen.getByRole('status').textContent).toBe('true/true'))
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 300)) })
    expect(screen.getByRole('status').dataset.docked).toBe('false')
  })

  it('접기 이동이 안정된 뒤 실측한 250px를 복귀 여유로 보존한다', async () => {
    let chipLeft = 120
    let actionsRight = 716
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
      const width = this.hasAttribute('data-ai-actions') ? (screen.queryByRole('status')?.textContent?.startsWith('true') ? 150 : 400) : 100
      const left = this.hasAttribute('data-ai-chip') ? chipLeft : 0
      return { left, right: this.hasAttribute('data-ai-actions') ? actionsRight : left + width, width } as DOMRect
    })
    render(<HeaderDensityProvider><Fixture mounted /></HeaderDensityProvider>)
    await waitFor(() => expect(screen.getByRole('status').textContent).toBe('true/false'))
    chipLeft = 370
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 300)) })
    expect(screen.getByRole('status').textContent).toBe('true/false')
    chipLeft = 427
    actionsRight = 773
    act(() => window.dispatchEvent(new Event('resize')))
    await waitFor(() => expect(screen.getByRole('status').textContent).toBe('false/false'))
  })

  // WP-3539: 제목 앞 요소(캘린더 「오늘 ‹ ›」)는 제목 자리가 아니다 — 그만큼 빼고 재야 말줄임 전에 단추가 비킨다.
  it.each([
    [true, 'true'],
    [false, 'false'],
  ])('제목 앞 요소가 있으면 그 폭을 빼고 재 헤더로 넣는다 (WP-3539) — 제목 표식 %s → docked %s', async (title, docked) => {
    // 제목은 그룹 왼쪽에서 130px 뒤에 시작하고 글자는 81px — 원시 제목 자리 196px(= 212 − 16)에서 앞 요소 몫 52px 를 빼면 144px.
    vi.spyOn(Element.prototype, 'scrollWidth', 'get').mockReturnValue(81)
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
      const left = this.hasAttribute('data-ai-chip') ? 212 : this.hasAttribute('data-ai-title') ? 130 : 0
      return { left, right: left + 32, width: 32 } as DOMRect
    })
    render(<HeaderDensityProvider><Fixture mounted dock ai={false} aux={false} title={title} /></HeaderDensityProvider>)
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 300)) })
    expect(screen.getByRole('status').dataset.docked).toBe(docked)
  })

  // WP-3539 리뷰 후속: 패널을 닫으면 칩이 원래 폭으로 돌아온다. 액션이 멀면 칩을 풀어도 54px 만, 액션에 막혀 있으면 108px 를 옮긴다.
  it.each([
    ['액션이 멀면 푼다', 2000, true, 'false/false'],
    ['액션에 막혀 있으면 다시 줄어들 자리라 그대로 둔다', 412, true, 'false/true'],
    ['액션이 없으면 본문 오른쪽 끝까지의 자리로 판정해 푼다', 2000, false, 'false/false'],
  ])('제목 앞 요소가 있는 화면에서 자리가 돌아오면 %s (WP-3539)', async (_name, actionsLeft, actions, expected) => {
    let center = 150
    vi.spyOn(Element.prototype, 'scrollWidth', 'get').mockReturnValue(81)
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
      const circle = screen.queryByRole('status')?.textContent?.endsWith('/true') ?? false
      if (this.hasAttribute('data-ai-chip')) {
        const width = circle ? 32 : 140
        // 실제 틀처럼 가운데와 「액션 앞 정지선」 중 왼쪽을 고른다.
        const middle = Math.min(center, actionsLeft - 96 - width / 2)
        return { left: middle - width / 2, right: middle + width / 2, width } as DOMRect
      }
      if (this.matches('header')) return { left: 0, right: actionsLeft + 48, width: actionsLeft + 48 } as DOMRect
      const left = this.hasAttribute('data-ai-title') ? 130 : this.hasAttribute('data-ai-actions') ? actionsLeft : 0
      return { left, right: left + 32, width: 32 } as DOMRect
    })
    render(<HeaderDensityProvider><Fixture mounted aux={false} title actions={actions} /></HeaderDensityProvider>)
    await waitFor(() => expect(screen.getByRole('status').textContent).toBe('false/true'))
    // 안정 대기(250ms)가 끝난 뒤 자리를 넓힌다 — 동그라미의 원래 제목 자리는 268px 을 조금 넘는 284px(= 300 − 16)이 된다.
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 300)) })
    center = 316
    act(() => window.dispatchEvent(new Event('resize')))
    // 풀었다 줄였다를 되풀이하지 않는지까지 본다 — 안정 대기 두 번을 넘긴 뒤에도 같다.
    const seen = new Set<string | null>()
    for (let i = 0; i < 8; i++) {
      seen.add(screen.getByRole('status').textContent)
      await act(async () => { await new Promise(resolve => setTimeout(resolve, 100)) })
    }
    expect([...seen]).toEqual([expected])
  })

  it('헤더 폭이 그대로여도 표식을 단 제목의 글자가 바뀌면 다시 재고, 다른 글자 변화에는 재지 않는다 (WP-3539)', async () => {
    let titleWidth = 20
    vi.spyOn(Element.prototype, 'scrollWidth', 'get').mockImplementation(() => titleWidth)
    const rect = vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
      const left = this.hasAttribute('data-ai-chip') ? 212 : this.hasAttribute('data-ai-title') ? 130 : 0
      return { left, right: left + 32, width: 32 } as DOMRect
    })
    render(<HeaderDensityProvider><Fixture mounted dock ai={false} aux={false} title /></HeaderDensityProvider>)
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 300)) })
    expect(screen.getByRole('status').dataset.docked).toBe('false')
    // 액션 글자(예: 단추 이름)가 바뀌는 것은 제목 자리와 무관하다.
    rect.mockClear()
    await act(async () => {
      document.querySelector('[data-ai-actions]')!.firstChild!.nodeValue = '보기'
      await new Promise(resolve => setTimeout(resolve, 150))
    })
    expect(rect).not.toHaveBeenCalled()
    titleWidth = 81
    await act(async () => {
      document.querySelector('[data-ai-title]')!.firstChild!.nodeValue = '2026년 11월'
      await new Promise(resolve => setTimeout(resolve, 150))
    })
    expect(screen.getByRole('status').dataset.docked).toBe('true')
  })

  // WP-3483: 미리 보기 때문에 좁아진 단계가 닫은 뒤의 이력 구간(동그라미 268px·헤더 200px)에 걸려 남지 않게 열기 전 단계로 되돌린다.
  describe('미리 보기가 덮었다 걷힐 때(WP-3483)', () => {
    let chipLeft = 0
    /** 페이지 제목([data-ai-left-group])의 왼쪽 — 미리 보기 제목(0)과 다른 기준을 쓰는지 가를 때만 바꾼다. */
    let pageLeft = 0
    /** 페이지 제목 글자(h1 표식, WP-3539)의 왼쪽 — 제목 앞 요소가 있는 화면을 흉내 낼 때만 바꾼다. */
    let titleLeft = 0
    let cover: HTMLElement | null = null
    // 단계마다 250ms 를 기다린다 — 부하에 흔들리지 않게 가짜 시계로 넘긴다.
    beforeEach(() => { pageLeft = 0; titleLeft = 0; vi.useFakeTimers(); mockChipLeft() })
    afterEach(() => { cover?.remove(); cover = null; vi.useRealTimers() })

    /** 요소 폭은 모두 32px, 틀의 왼쪽은 chipLeft, 페이지 제목의 왼쪽은 pageLeft — 제목 자리 = chipLeft - 제목 왼쪽 - 16. */
    function mockChipLeft() {
      vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
        const left = this.hasAttribute('data-ai-chip') ? chipLeft : this.hasAttribute('data-ai-left-group') ? pageLeft : this.hasAttribute('data-ai-title') ? titleLeft : 0
        return { left, right: left + 32, width: 32 } as DOMRect
      })
    }
    /** 뷰어처럼 제목 칸과 단추 묶음을 품은 상자를 body 에 붙인다. */
    function coverBox(title: string) {
      const box = document.createElement('div')
      box.innerHTML = `<div data-ai-cover-title="${title}"></div><div data-ai-cover-actions></div>`
      return box
    }
    function openCover(nextChipLeft: number, title = '') {
      cover = coverBox(title)
      document.body.append(cover)
      chipLeft = nextChipLeft
    }
    /** 뷰어가 덮은 채 다시 마운트되는 것처럼 상자를 새 상자로 바꿔 끼운다. */
    function replaceCover(title: string) {
      const next = coverBox(title)
      cover!.replaceWith(next)
      cover = next
    }
    function closeCover(nextChipLeft: number) {
      cover!.remove()
      chipLeft = nextChipLeft
    }
    const stage = () => `${screen.getByRole('status').textContent}/${screen.getByRole('status').dataset.docked}`
    const settled = () => act(async () => { await vi.advanceTimersByTimeAsync(2000) })

    it('닫으면 열기 전의 펼친 단계로 돌아온다', async () => {
      chipLeft = 236 // 제목 자리 220 — 처음부터 재면 펼치지만, 좁은 단계에서 돌아오기에는 모자란 폭
      render(<HeaderDensityProvider><Fixture mounted dock /></HeaderDensityProvider>)
      await settled()
      expect(stage()).toBe('false/false/false')
      openCover(120)
      await settled()
      expect(stage()).toBe('true/true/true')
      closeCover(236)
      await settled()
      expect(stage()).toBe('false/false/false')
    })

    it('열기 전에 이미 줄어 있었으면 그 단계로만 돌아온다', async () => {
      chipLeft = 120
      render(<HeaderDensityProvider><Fixture mounted dock /></HeaderDensityProvider>)
      await act(async () => { await vi.advanceTimersByTimeAsync(300) })
      expect(stage()).toBe('true/true/false')
      chipLeft = 196 // 제목 자리 180 — 동그라미가 유지되는 구간
      await settled()
      expect(stage()).toBe('true/true/false')
      openCover(120)
      await settled()
      expect(stage()).toBe('true/true/true')
      closeCover(196)
      await settled()
      expect(stage()).toBe('true/true/false')
    })

    it('덮은 동안 화면이 좁아졌으면 닫은 뒤 다시 재서 줄인다', async () => {
      chipLeft = 236
      render(<HeaderDensityProvider><Fixture mounted dock /></HeaderDensityProvider>)
      await settled()
      openCover(120)
      await settled()
      closeCover(130)
      await settled()
      expect(stage()).toBe('true/true/true')
    })

    it('닫은 뒤 틀이 늦게 움직이면 옮겨 가는 동안에는 재지 않는다', async () => {
      chipLeft = 196
      render(<HeaderDensityProvider><Fixture mounted dock /></HeaderDensityProvider>)
      await settled()
      openCover(120)
      await settled()
      expect(stage()).toBe('true/true/true')
      // 닫혔지만 틀은 아직 옛 자리에서 전환 중이다.
      closeCover(120)
      const chip = document.querySelector<HTMLElement>('[data-ai-chip]')!
      let moving = true
      chip.getAnimations = () => (moving ? [{ transitionProperty: 'left' } as unknown as Animation] : [])
      await act(async () => { await vi.advanceTimersByTimeAsync(600) })
      expect(stage()).toBe('false/false/false')
      moving = false
      chipLeft = 196
      await settled()
      expect(stage()).toBe('false/false/false')
    })

    it('패널이 닫힌 미리 보기(modal)는 자리가 좁아도 헤더에 넣지 않는다', async () => {
      chipLeft = 500
      render(<HeaderDensityProvider><Fixture mounted dock /></HeaderDensityProvider>)
      await settled()
      openCover(120, COVER_TITLE_MODAL)
      await settled()
      expect(stage()).toBe('true/true/false')
      closeCover(500)
      await settled()
      expect(stage()).toBe('false/false/false')
    })

    it('이미 헤더에 들어가 있던 묶음은 modal 미리 보기 위로 나오고, 닫으면 다시 들어간다', async () => {
      chipLeft = 120
      render(<HeaderDensityProvider><Fixture mounted dock /></HeaderDensityProvider>)
      await settled()
      expect(stage()).toBe('true/true/true')
      openCover(120, COVER_TITLE_MODAL)
      await settled()
      expect(stage()).toBe('true/true/false')
      closeCover(120)
      await settled()
      expect(stage()).toBe('true/true/true')
    })

    it('modal 미리 보기는 페이지 제목이 아니라 미리 보기 제목으로 잰다', async () => {
      // 페이지 제목은 200, 미리 보기 제목은 0 에서 시작 — 틀 왼쪽 300 이면 페이지 기준 84(좁음), 미리 보기 기준 284(넉넉).
      chipLeft = 500
      pageLeft = 200
      render(<HeaderDensityProvider><Fixture mounted dock /></HeaderDensityProvider>)
      await settled()
      openCover(300, COVER_TITLE_MODAL)
      await settled()
      expect(stage()).toBe('false/false/false')
    })

    it('덮은 미리 보기(modal)는 가려진 페이지 제목의 앞 요소를 빼지 않는다 (WP-3539)', async () => {
      chipLeft = 500
      titleLeft = 130
      vi.spyOn(Element.prototype, 'scrollWidth', 'get').mockReturnValue(81)
      render(<HeaderDensityProvider><Fixture mounted dock title /></HeaderDensityProvider>)
      await settled()
      // 미리 보기 제목 자리 196px — 페이지 제목의 52px 를 빼면 144px 라 동그라미로 바뀐다.
      openCover(212, COVER_TITLE_MODAL)
      await settled()
      expect(stage()).toBe('false/false/false')
    })

    it('미리 보기를 연 채 modal 표식이 빈 값으로 바뀌면(패널 열림) 다시 헤더에 넣는다', async () => {
      chipLeft = 500
      render(<HeaderDensityProvider><Fixture mounted dock /></HeaderDensityProvider>)
      await settled()
      openCover(120, COVER_TITLE_MODAL)
      await settled()
      expect(stage()).toBe('true/true/false')
      replaceCover('')
      await settled()
      expect(stage()).toBe('true/true/true')
      replaceCover(COVER_TITLE_MODAL)
      await settled()
      expect(stage()).toBe('true/true/false')
    })

    it('노드는 그대로고 표식 값만 바뀌어도 밀도를 다시 잰다(WP-3507)', async () => {
      chipLeft = 500
      render(<HeaderDensityProvider><Fixture mounted dock /></HeaderDensityProvider>)
      await settled()
      openCover(120, COVER_TITLE_MODAL)
      await settled()
      expect(stage()).toBe('true/true/false')
      const title = cover!.querySelector(`[${COVER_TITLE_ATTR}]`)!
      title.setAttribute(COVER_TITLE_ATTR, '')
      await settled()
      expect(stage()).toBe('true/true/true')
      title.setAttribute(COVER_TITLE_ATTR, COVER_TITLE_MODAL)
      await settled()
      expect(stage()).toBe('true/true/false')
    })

    it('페이지 헤더가 없으면 미리 보기 제목 자리로 동그라미까지 줄이고, 닫으면 펼친다', async () => {
      chipLeft = 500
      render(<HeaderDensityProvider><Fixture mounted={false} chipMounted /></HeaderDensityProvider>)
      openCover(120)
      await settled()
      expect(stage()).toBe('false/true/false')
      closeCover(500)
      await settled()
      expect(stage()).toBe('false/false/false')
    })
  })

  // WP-2078: 첫 마운트 커밋 안에서는 레이아웃을 읽지 않고 ResizeObserver 첫 알림이 값을 넣는다.
  describe('첫 적용 타이밍(WP-2078)', () => {
    const chipEl = () => document.querySelector<HTMLElement>('[data-ai-chip]')!

    it('첫 마운트 커밋에서는 칩 변수를 쓰지 않고 RO 첫 알림이 넣는다', () => {
      const ro = stubRo()
      const spy = vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue({ left: 0, width: 100 } as DOMRect)
      act(() => { render(<HeaderDensityProvider><Fixture mounted={false} chipMounted /></HeaderDensityProvider>) })
      const calls = spy.mock.calls.length
      // 밀도 판정(Provider)은 별도 효과에서 읽을 수 있어, 훅이 만든 칩 변수가 아직 없음으로 확인한다.
      expect(chipEl().style.getPropertyValue('--ai-actions-width')).toBe('')
      expect(chipEl().style.getPropertyValue('--ai-chip-offset')).toBe('')
      ro.notify()
      expect(spy.mock.calls.length).toBeGreaterThan(calls)
      expect(chipEl().style.getPropertyValue('--ai-actions-width')).toBe('0px')
      expect(chipEl().style.getPropertyValue('--ai-chip-offset')).toBe('162px')
    })

    it('RO 첫 적용은 위치 전환을 끄고 다음 프레임에 되돌린다', () => {
      const ro = stubRo()
      let frame: FrameRequestCallback | null = null
      vi.spyOn(window, 'requestAnimationFrame').mockImplementation(cb => { frame = cb; return 7 })
      vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue({ left: 0, width: 100 } as DOMRect)
      act(() => { render(<HeaderDensityProvider><Fixture mounted={false} chipMounted /></HeaderDensityProvider>) })
      chipEl().style.transitionProperty = 'left'
      ro.notify()
      expect(chipEl().style.transitionProperty).toBe('none')
      act(() => { frame?.(0) })
      expect(chipEl().style.transitionProperty).toBe('left')
    })

    it('액션이 사라지면 RO 재관찰 알림으로 액션 폭을 0px 로 맞춘다', async () => {
      const ro = stubRo()
      mockRects()
      act(() => { render(<HeaderDensityProvider><Fixture mounted /></HeaderDensityProvider>) })
      ro.notify()
      expect(chipEl().style.getPropertyValue('--ai-actions-width')).toBe('100px')
      document.querySelector('[data-ai-actions]')!.remove()
      ro.observed.length = 0
      await act(async () => { await Promise.resolve() })
      // 액션이 사라지면 칩만 다시 관찰한다.
      expect(ro.observed).toContain(chipEl())
      expect(ro.observed.some(el => el.hasAttribute('data-ai-actions'))).toBe(false)
      ro.notify()
      expect(chipEl().style.getPropertyValue('--ai-actions-width')).toBe('0px')
    })

    it('헤더 등록 커밋(null -> 요소)에서도 칩 변수를 쓰지 않고 RO 첫 알림이 넣는다', () => {
      const ro = stubRo()
      mockRects()
      act(() => { render(<HeaderDensityProvider><Fixture mounted /></HeaderDensityProvider>) })
      expect(chipEl().style.getPropertyValue('--ai-actions-width')).toBe('')
      expect(chipEl().style.getPropertyValue('--ai-chip-offset')).toBe('')
      ro.notify()
      expect(chipEl().style.getPropertyValue('--ai-actions-width')).toBe('100px')
      expect(chipEl().style.getPropertyValue('--ai-chip-offset')).toBe('162px')
    })

    it('칩을 이미 맞춘 뒤 늦게 등록된 헤더는 같은 커밋에서 동기로 칩 변수를 맞춘다', () => {
      const ro = stubRo()
      mockRects()
      let view!: ReturnType<typeof render>
      act(() => { view = render(<HeaderDensityProvider><Fixture mounted={false} chipMounted /></HeaderDensityProvider>) })
      // 헤더 없이 칩이 먼저 첫 적용을 마친다(콜드 로드에서 페이지 청크가 늦게 오는 경우).
      ro.notify()
      expect(chipEl().style.getPropertyValue('--ai-actions-width')).toBe('0px')
      // 헤더 등록 커밋 — RO 알림 없이도 이 커밋에서 값이 맞아야 한다(알림까지 기다리면 전환이 켜진 채 미끄러진다).
      act(() => { view.rerender(<HeaderDensityProvider><Fixture mounted /></HeaderDensityProvider>) })
      expect(chipEl().style.getPropertyValue('--ai-actions-width')).toBe('100px')
    })

    it('언마운트하면 대기 중인 rAF 를 취소한다', () => {
      const ro = stubRo()
      vi.spyOn(window, 'requestAnimationFrame').mockImplementation(() => 42)
      const cancel = vi.spyOn(window, 'cancelAnimationFrame')
      vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue({ left: 0, width: 100 } as DOMRect)
      let view!: ReturnType<typeof render>
      act(() => { view = render(<HeaderDensityProvider><Fixture mounted={false} chipMounted /></HeaderDensityProvider>) })
      ro.notify()
      view.unmount()
      expect(cancel).toHaveBeenCalledWith(42)
    })
  })
})
