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

/** 틀 left 600, 그 외 left 100 — 여유는 600 - 100 - 16 = 484. */
function mockRects() {
  return vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
    const left = this.hasAttribute('data-ai-chip') ? 600 : 100
    return { left, right: left + 100, width: 100 } as DOMRect
  })
}

describe('useAiChipClamp 셸 관찰(WP-2934)', () => {
  afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals() })

  function setup() {
    vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} })
    // 프레임 예약을 모아 두었다가 flush 로 실행한다 — 실제 rAF 처럼 예약 id 를 돌려준 뒤 나중에 불려야 schedule 의 중복 거름이 맞게 돈다.
    const frames: FrameRequestCallback[] = []
    vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => frames.push(cb))
    vi.stubGlobal('cancelAnimationFrame', () => {})
    const flush = () => act(() => { for (const cb of frames.splice(0)) cb(0) })
    const rect = mockRects()
    const view = render(<Harness />)
    return { rect, flush, shell: view.getByTestId('shell'), group: view.getByTestId('group') }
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

  it('헤더가 새 셸로 옮겨진 뒤 창 크기가 바뀌면 새 셸에 붙는 틀을 본다', async () => {
    const { group, flush } = setup()
    const next = document.createElement('div')
    next.setAttribute('data-ai-page-root', '')
    document.body.append(next)
    // NodeSlot 처럼 React 밖에서 헤더를 새 셸로 옮기고, 셸 전환에 따르는 창 크기 변화를 보낸다.
    next.append(group.parentElement!)
    act(() => { window.dispatchEvent(new Event('resize')) })
    flush()
    expect(group.style.maxWidth).toBe('')
    await act(async () => { next.append(frameEl()); await Promise.resolve() })
    flush()
    expect(group.style.maxWidth).toBe('484px')
    next.remove()
  })
})
