// WP-2934: 좌측 그룹 clamp 가 셸 직속으로 늦게 붙은 틀을 보고, 칩과 무관한 셸 직속 변화에는 다시 재지 않는다.
import { act, render } from '@testing-library/react'
import { useRef } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { useAiChipClamp } from './useAiChipClamp'

/** 셸 안에 헤더와 좌측 그룹을 두고 훅을 거는 작은 테스트 컴포넌트. */
function Harness() {
  const groupRef = useRef<HTMLDivElement>(null)
  useAiChipClamp(groupRef)
  return <div data-ai-page-root data-testid="shell"><header><div ref={groupRef} data-testid="group" /></header></div>
}

/** 틀 left(기본 600, 바꾸려면 다시 부른다), 그 외 left 100 — 기본 여유는 600 - 100 - 16 = 484. */
function mockRects(chipLeft = 600) {
  return vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
    const left = this.hasAttribute('data-ai-chip') ? chipLeft : 100
    return { left, right: left + 100, width: 100 } as DOMRect
  })
}

describe('useAiChipClamp 셸 관찰(WP-2934)', () => {
  afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals() })

  function setup() {
    // ResizeObserver 콜백을 모아 두었다가 notifyRo 로 깨운다 — 헤더가 옮겨진 뒤의 크기 알림 경로를 재현한다.
    const roCallbacks: (() => void)[] = []
    // 관찰 중인 요소 — 틀의 크기 알림은 틀을 observe 한 관찰자에게만 간다.
    const observed = new Set<Element>()
    vi.stubGlobal('ResizeObserver', class {
      constructor(cb: ResizeObserverCallback) { roCallbacks.push(() => cb([], this as unknown as ResizeObserver)) }
      observe(el: Element) { observed.add(el) }
      unobserve(el: Element) { observed.delete(el) }
      disconnect() {}
    })
    const notifyRo = () => act(() => { for (const cb of roCallbacks) cb() })
    // 프레임 예약을 모아 두었다가 flush 로 실행한다 — 실제 rAF 처럼 예약 id 를 돌려준 뒤 나중에 불려야 schedule 의 중복 거름이 맞게 돈다.
    const frames: FrameRequestCallback[] = []
    vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => frames.push(cb))
    vi.stubGlobal('cancelAnimationFrame', () => {})
    const flush = () => act(() => { for (const cb of frames.splice(0)) cb(0) })
    const rect = mockRects()
    const view = render(<Harness />)
    return { rect, flush, notifyRo, observed, unmount: view.unmount, shell: view.getByTestId('shell'), group: view.getByTestId('group') }
  }

  /** 상단 가운데 틀 요소를 만든다. */
  function frameEl() {
    const chip = document.createElement('div')
    chip.setAttribute('data-ai-chip', '')
    return chip
  }

  it('셸 직속으로 늦게 붙은 틀을 보고 좌측 그룹을 자른다', async () => {
    const { shell, group, flush } = setup()
    expect(group.style.maxWidth).toBe('')
    await act(async () => { shell.append(frameEl()); await Promise.resolve() })
    flush()
    expect(group.style.maxWidth).toBe('484px')
  })

  // WP-3483: 동그라미↔알약 전환은 전환(transition)을 끄고 옮겨 transitionend 가 없고 헤더 크기도 그대로일 수 있다.
  it('틀의 크기가 바뀌면 다시 재어 좌측 그룹 폭을 고친다', async () => {
    const { shell, group, flush, notifyRo, observed } = setup()
    const chip = frameEl()
    await act(async () => { shell.append(chip); await Promise.resolve() })
    flush()
    expect(group.style.maxWidth).toBe('484px')
    expect(observed.has(chip)).toBe(true)
    mockRects(500)
    notifyRo()
    flush()
    expect(group.style.maxWidth).toBe('384px')
  })

  // WP-3518: 첨부 미리 보기를 닫으면 전환을 끄고 위치 변수만 바꾼다 — 틀·헤더 크기도 그대로라 다른 알림이 없다.
  it('틀이 전환 없이 옮겨지면(style 변화) 다시 재고, 떼어 낸 옛 틀의 변화는 보지 않는다', async () => {
    const { rect, shell, group, flush } = setup()
    const chip = frameEl()
    await act(async () => { shell.append(chip); await Promise.resolve() })
    flush()
    expect(group.style.maxWidth).toBe('484px')
    mockRects(500)
    await act(async () => { chip.style.setProperty('--ai-actions-width', '300px'); await Promise.resolve() })
    flush()
    expect(group.style.maxWidth).toBe('384px')
    await act(async () => { chip.replaceWith(frameEl()); await Promise.resolve() })
    flush()
    const calls = rect.mock.calls.length
    await act(async () => { chip.style.setProperty('--ai-actions-width', '0px'); await Promise.resolve() })
    flush()
    expect(rect.mock.calls.length).toBe(calls)
  })

  // WP-3518: 훅이 떨어진 화면에서 묶음이 계속 옮겨져도 관찰이 남아 있으면 안 된다.
  it('훅이 떨어진 뒤에는 틀의 style 이 바뀌어도 다시 재지 않는다', async () => {
    const { rect, shell, flush, unmount } = setup()
    const chip = frameEl()
    await act(async () => { shell.append(chip); await Promise.resolve() })
    flush()
    // 떼어 낸 뒤에도 틀은 문서에 남긴다 — 틀이 문서에 없으면 관찰이 남아 있어도 rect 를 읽지 않아 판정이 비어 버린다.
    document.body.append(chip)
    try {
      unmount()
      const calls = rect.mock.calls.length
      await act(async () => { chip.style.setProperty('--ai-actions-width', '300px'); await Promise.resolve() })
      flush()
      expect(rect.mock.calls.length).toBe(calls)
    } finally {
      chip.remove()
    }
  })

  it('틀이 교체되면 크기 관찰을 새 틀로 옮긴다', async () => {
    const { shell, flush, observed } = setup()
    const first = frameEl()
    await act(async () => { shell.append(first); await Promise.resolve() })
    flush()
    const second = frameEl()
    await act(async () => { first.replaceWith(second); await Promise.resolve() })
    flush()
    expect(observed.has(first)).toBe(false)
    expect(observed.has(second)).toBe(true)
  })

  it('칩과 무관한 셸 직속 변화에는 다시 재지 않는다', async () => {
    const { rect, shell, flush, group } = setup()
    const calls = rect.mock.calls.length
    await act(async () => { shell.append(document.createElement('div')); await Promise.resolve() })
    flush()
    expect(rect.mock.calls.length).toBe(calls)
    // 같은 셸에 틀이 붙으면 다시 잰다 — 거름이 모든 변화를 막는 것은 아니다.
    await act(async () => { shell.append(frameEl()); await Promise.resolve() })
    flush()
    expect(rect.mock.calls.length).toBeGreaterThan(calls)
    expect(group.style.maxWidth).toBe('484px')
  })

  // 리뷰 후속: 실제 브라우저 순서 — 창 resize 가 셸 교체보다 먼저 오고, 헤더가 옮겨진 뒤에는 크기 알림(ResizeObserver)만 온다.
  it('창 크기 변화 뒤 헤더가 새 셸로 옮겨지면 ResizeObserver 경로로 새 셸에 붙는 틀을 본다', async () => {
    // 새 셸은 렌더 전에 붙여 둔다 — body 관찰자와 무관하게 회복 경로만 본다.
    const next = document.createElement('div')
    next.setAttribute('data-ai-page-root', '')
    document.body.append(next)
    try {
      const { group, flush, notifyRo } = setup()
      // 셸 교체 커밋 전의 resize — 이때 track 은 아직 옛 셸을 본다.
      act(() => { window.dispatchEvent(new Event('resize')) })
      flush()
      // NodeSlot 처럼 React 밖에서 헤더를 새 셸로 옮기고, 옮겨진 헤더의 크기 알림을 보낸다.
      next.append(group.parentElement!)
      await act(async () => { await Promise.resolve() })
      notifyRo()
      flush()
      expect(group.style.maxWidth).toBe('')
      await act(async () => { next.append(frameEl()); await Promise.resolve() })
      flush()
      expect(group.style.maxWidth).toBe('484px')
    } finally {
      next.remove()
    }
  })

  it('셸이 바뀐 뒤에는 옛 셸에 붙은 틀 변화로 다시 재지 않는다', async () => {
    const next = document.createElement('div')
    next.setAttribute('data-ai-page-root', '')
    document.body.append(next)
    try {
      const { rect, shell, group, flush, notifyRo } = setup()
      next.append(group.parentElement!)
      await act(async () => { await Promise.resolve() })
      notifyRo()
      flush()
      const calls = rect.mock.calls.length
      // 거름(touchesFrame)만으로 통과하지 않게 틀(data-ai-chip)을 옛 셸에 붙인다.
      await act(async () => { shell.append(frameEl()); await Promise.resolve() })
      flush()
      expect(rect.mock.calls.length).toBe(calls)
    } finally {
      next.remove()
    }
  })
})
