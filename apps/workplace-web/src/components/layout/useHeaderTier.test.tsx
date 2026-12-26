// WP-3644 — 머리 줄 폭 단계: 순수 판정(경계 608·720·832 포함)과 훅(헤더 폭 관찰·제공자 밖·알림으로 단계 전환).
import { act, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { HeaderDensityProvider, useHeaderDensityHeader } from './HeaderDensityContext'
import { headerTierFor, type HeaderTierLimits, useHeaderTier } from './useHeaderTier'

const NOTE: HeaderTierLimits = { compact: 832, narrow: 608 }

describe('headerTierFor', () => {
  it('폭이 한계값보다 작으면 그 단계 — 832 는 full, 831 은 compact', () => {
    expect(headerTierFor(832, NOTE)).toBe('full')
    expect(headerTierFor(831, NOTE)).toBe('compact')
  })

  it('compact 한계 608 은 아직 compact, 607 부터 narrow', () => {
    expect(headerTierFor(608, NOTE)).toBe('compact')
    expect(headerTierFor(607, NOTE)).toBe('narrow')
    expect(headerTierFor(384, NOTE)).toBe('narrow')
  })

  it('폭 0(아직 배치 전·jsdom)은 full', () => {
    expect(headerTierFor(0, NOTE)).toBe('full')
  })

  it('HTML 문서 한계값(720/608)도 같은 규칙으로 판정한다', () => {
    const doc: HeaderTierLimits = { compact: 720, narrow: 608 }
    expect(headerTierFor(720, doc)).toBe('full')
    expect(headerTierFor(719, doc)).toBe('compact')
    expect(headerTierFor(607, doc)).toBe('narrow')
  })
})

/** 단계를 글자로 보여 주는 조회 요소. */
function Probe({ limits }: { limits: HeaderTierLimits }) {
  const tier = useHeaderTier(limits)
  return <output data-testid="tier">{tier}</output>
}

/** 제공자 안에서 헤더 요소를 등록한다(실제 페이지 헤더처럼 ref 콜백으로). */
function Header() {
  const register = useHeaderDensityHeader()
  return <header ref={register} data-testid="header" />
}

/** 관찰 중인 ResizeObserver 콜백을 모아 두고, 테스트가 원할 때 알린다. */
const observers: ResizeObserverCallback[] = []
let headerWidth = 0

beforeEach(() => {
  observers.length = 0
  headerWidth = 0
  // 헤더 자신의 clientWidth 만 바꿔 본다 — jsdom 은 레이아웃이 없어 0 이다.
  vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockImplementation(function (this: HTMLElement) {
    return this.tagName === 'HEADER' ? headerWidth : 0
  })
  vi.stubGlobal('ResizeObserver', class {
    constructor(cb: ResizeObserverCallback) {
      observers.push(cb)
    }
    observe() {}
    unobserve() {}
    disconnect() {}
  })
})

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

/** 헤더 폭을 바꾸고 관찰자에게 알린다(창·패널 폭 변화 흉내). */
function resizeHeader(width: number) {
  headerWidth = width
  act(() => {
    for (const cb of observers) cb([], {} as ResizeObserver)
  })
}

describe('useHeaderTier', () => {
  it('제공자 밖에서는 full', () => {
    render(<Probe limits={NOTE} />)
    expect(screen.getByTestId('tier').textContent).toBe('full')
  })

  it('헤더 폭 384 를 알리면 narrow, 900 으로 돌아오면 full', () => {
    render(
      <HeaderDensityProvider>
        <Header />
        <Probe limits={NOTE} />
      </HeaderDensityProvider>,
    )
    resizeHeader(384)
    expect(screen.getByTestId('tier').textContent).toBe('narrow')
    resizeHeader(900)
    expect(screen.getByTestId('tier').textContent).toBe('full')
  })
})
