// WP-3483: 액션 자리는 페이지 헤더와 첨부 미리 보기 머리 줄(data-ai-cover-actions) 중 큰 쪽이다. 화면 전체를 덮은 미리 보기(modal)는 그 머리 줄만 센다(WP-3490).
import { act, render } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { COVER_TITLE_ATTR, COVER_TITLE_MODAL, HEADER_DOCK_ATTR } from './headerDensity'
import { TopCenterSlot } from './TopCenterSlot'
import { useAiActionsWidth } from './useAiActionsWidth'

/** 페이지 헤더 — 테스트가 렌더 전에 갈아 끼운다(null 이면 헤더 없는 화면). */
let pageHeader: HTMLElement | null = null
/** 칩 동그라미 단계 — 바꾸고 다시 그리면 동기 경로가 돈다. */
let circle = false
/** 헤더 넣기 단계 — TopCenterSlot 테스트가 켠다. */
let docked = false
/** 새 이슈 창이 단추를 띄워 두는 중인지(useTopCenterFloating). */
let floating = false
vi.mock('./HeaderDensityContext', () => ({
  useActiveDensityHeader: () => pageHeader,
  useHeaderDensity: () => ({ folded: false, circle, docked }),
  useTopCenterFloating: () => floating,
}))

/** 틀과 훅을 거는 작은 테스트 컴포넌트. */
function Harness() {
  useAiActionsWidth()
  return <div data-ai-chip data-testid="chip" />
}

/** 헤더(오른쪽 끝 1000)와 그 안의 페이지 액션 묶음을 body 에 붙인다 — 자리는 1000 - 16 - left. */
function mountPageHeader(left: number) {
  const header = document.createElement('header')
  const actions = document.createElement('div')
  actions.setAttribute('data-ai-actions', '')
  actions.dataset.left = String(left)
  header.append(actions)
  document.body.append(header)
  return header
}

describe('useAiActionsWidth 미리 보기 머리 줄(WP-3483)', () => {
  const mounted: HTMLElement[] = []
  afterEach(() => {
    mounted.splice(0).forEach((el) => el.remove())
    pageHeader = null
    circle = false
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
  })

  function setup() {
    // 관찰 대상이 있는 관찰자만 알린다 — 실제 RO 처럼 아무것도 observe 하지 않으면 값이 쓰이지 않는다.
    const observers: { targets: Set<Element>; fire: () => void }[] = []
    vi.stubGlobal('ResizeObserver', class {
      targets = new Set<Element>()
      constructor(cb: ResizeObserverCallback) {
        observers.push({ targets: this.targets, fire: () => cb([], this as unknown as ResizeObserver) })
      }
      observe(el: Element) { this.targets.add(el) }
      unobserve(el: Element) { this.targets.delete(el) }
      disconnect() { this.targets.clear() }
    })
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
      const left = Number(this.dataset.left ?? 0)
      return { left, right: 1000, width: this.dataset.left ? 40 : 0 } as DOMRect
    })
    const view = render(<Harness />)
    const chip = view.getByTestId('chip')
    /** body 관찰(마이크로태스크) 뒤 크기 알림을 보내고 변수 값을 읽는다. */
    const width = async () => {
      await act(async () => { await Promise.resolve() })
      act(() => { for (const o of observers) if (o.targets.size) o.fire() })
      return chip.style.getPropertyValue('--ai-actions-width')
    }
    /** 미리 보기 머리 줄(제목 표식 + 액션)을 붙인다 — title 은 제목 표식의 값(빈 값이면 옆 패널을 연 배치). */
    const cover = (title = '') => {
      const el = document.createElement('div')
      const heading = document.createElement('div')
      heading.setAttribute(COVER_TITLE_ATTR, title)
      const actions = document.createElement('div')
      actions.setAttribute('data-ai-cover-actions', '')
      // jsdom 은 레이아웃이 없어 폭을 직접 준다.
      Object.defineProperty(actions, 'offsetWidth', { value: 284 })
      el.append(heading, actions)
      document.body.append(el)
      mounted.push(el)
      return el
    }
    /** 밀도 단계를 바꿔 다시 그린다. */
    const toCircle = () => {
      circle = true
      view.rerender(<Harness />)
    }
    return { chip, width, cover, toCircle }
  }

  it('페이지 헤더가 없어도 미리 보기 자리를 쓴다', async () => {
    const { width, cover } = setup()
    cover()
    expect(await width()).toBe('284px')
  })

  it('페이지 자리가 더 크면 페이지 값을 쓴다', async () => {
    pageHeader = mountPageHeader(500)
    mounted.push(pageHeader)
    const { width, cover } = setup()
    cover()
    expect(await width()).toBe('484px')
  })

  it('화면 전체를 덮은 미리 보기면 가려진 페이지 자리가 더 커도 미리 보기 자리를 쓴다(WP-3490)', async () => {
    pageHeader = mountPageHeader(500)
    mounted.push(pageHeader)
    const { width, cover, chip, toCircle } = setup()
    const viewer = cover(COVER_TITLE_MODAL)
    expect(await width()).toBe('284px')
    // 밀도가 바뀐 커밋의 동기 경로도 같은 자리를 쓴다.
    toCircle()
    expect(chip.style.getPropertyValue('--ai-actions-width')).toBe('284px')
    // 닫히면 전환 없이 페이지 자리로 돌아온다 — 묶음이 페이지 단추 위를 미끄러져 지나가지 않게.
    await act(async () => { await new Promise((resolve) => requestAnimationFrame(resolve)) })
    expect(chip.style.transitionProperty).toBe('')
    viewer.remove()
    expect(await width()).toBe('484px')
    expect(chip.style.transitionProperty).toBe('none')
  })

  it('옆 패널을 열고 닫아 미리 보기가 다시 붙으면 새 표식 값으로 다시 잰다(WP-3490)', async () => {
    pageHeader = mountPageHeader(500)
    mounted.push(pageHeader)
    const { width, cover } = setup()
    const full = cover(COVER_TITLE_MODAL)
    expect(await width()).toBe('284px')
    full.remove()
    const beside = cover()
    expect(await width()).toBe('484px')
    beside.remove()
    cover(COVER_TITLE_MODAL)
    expect(await width()).toBe('284px')
  })

  it('미리 보기를 떼면 페이지 값으로 돌아온다', async () => {
    pageHeader = mountPageHeader(900)
    mounted.push(pageHeader)
    const { width, cover } = setup()
    const viewer = cover()
    expect(await width()).toBe('284px')
    viewer.remove()
    expect(await width()).toBe('84px')
  })

  it('노드는 그대로고 표식 값만 바뀌어도 액션 자리를 다시 잰다(WP-3507)', async () => {
    pageHeader = mountPageHeader(500)
    mounted.push(pageHeader)
    // 실제 RO 처럼 새로 observe 한 요소에만 첫 알림을 준다 — 손으로 모두 깨우면 콜백의 attach 가 표식 관찰 없이도 값을 고친다.
    vi.stubGlobal('ResizeObserver', class {
      cb: ResizeObserverCallback
      constructor(cb: ResizeObserverCallback) { this.cb = cb }
      observe() { queueMicrotask(() => this.cb([], this as unknown as ResizeObserver)) }
      unobserve() {}
      disconnect() {}
    })
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
      const left = Number(this.dataset.left ?? 0)
      return { left, right: 1000, width: this.dataset.left ? 40 : 0 } as DOMRect
    })
    const viewer = document.createElement('div')
    viewer.innerHTML = `<div ${COVER_TITLE_ATTR}="${COVER_TITLE_MODAL}"></div><div data-ai-cover-actions></div>`
    Object.defineProperty(viewer.lastElementChild, 'offsetWidth', { value: 284 })
    document.body.append(viewer)
    mounted.push(viewer)
    const chip = render(<Harness />).getByTestId('chip')
    /** 표식 관찰(마이크로태스크)과 뒤따르는 첫 알림을 흘려보내고 값을 읽는다. */
    const width = async () => {
      await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)) })
      return chip.style.getPropertyValue('--ai-actions-width')
    }
    expect(await width()).toBe('284px')
    // 도움말이 열려 옆으로 비켜선 배치 — 페이지 자리(484)가 다시 든다.
    viewer.firstElementChild!.setAttribute(COVER_TITLE_ATTR, '')
    expect(await width()).toBe('484px')
    viewer.firstElementChild!.setAttribute(COVER_TITLE_ATTR, COVER_TITLE_MODAL)
    expect(await width()).toBe('284px')
  })

  it('밀도가 바뀐 커밋의 동기 경로도 크기 알림 없이 미리 보기 자리를 쓴다', () => {
    const { chip, cover, toCircle } = setup()
    cover()
    expect(chip.style.getPropertyValue('--ai-actions-width')).toBe('')
    toCircle()
    expect(chip.style.getPropertyValue('--ai-actions-width')).toBe('284px')
  })
})

describe('TopCenterSlot 헤더 넣기 때의 포커스(WP-3507)', () => {
  const mounted: HTMLElement[] = []
  afterEach(() => {
    mounted.splice(0).forEach((el) => el.remove())
    pageHeader = null
    docked = false
    floating = false
    vi.unstubAllGlobals()
  })

  /** 헤더 자리와 미리 보기 루트를 깔고 「?」 역할 단추에 포커스를 둔다. toDocked 는 헤더 넣기 단계로 바꿔 다시 그린다. */
  function setup() {
    vi.stubGlobal('ResizeObserver', class {
      observe() {}
      unobserve() {}
      disconnect() {}
    })
    pageHeader = document.createElement('header')
    pageHeader.innerHTML = `<div ${HEADER_DOCK_ATTR}></div>`
    const viewer = document.createElement('div')
    viewer.setAttribute('data-viewer-root', '')
    viewer.tabIndex = -1
    document.body.append(pageHeader, viewer)
    mounted.push(pageHeader, viewer)
    const ui = () => <TopCenterSlot trailing={<button type="button">도움말</button>}><span>AI</span></TopCenterSlot>
    const view = render(ui())
    const button = view.getByRole('button', { name: '도움말' })
    button.focus()
    const toDocked = () => {
      docked = true
      view.rerender(ui())
    }
    return { button, viewer, toDocked }
  }

  it('옮긴 단추가 포커스를 받으면 그대로 둔다', () => {
    const { button, toDocked } = setup()
    toDocked()
    expect(document.activeElement).toBe(button)
  })

  it('띄워 두는 창이 열려 있으면 헤더 넣기 단계여도 떠 있는 틀에 둔다(WP-3640)', () => {
    floating = true
    const { button, toDocked } = setup()
    toDocked()
    expect(pageHeader!.contains(button)).toBe(false)
    expect(document.querySelector('[data-ai-chip]')).not.toHaveAttribute('inert')
    floating = false
    toDocked()
    expect(pageHeader!.contains(button)).toBe(true)
  })

  it('옮긴 단추가 포커스를 못 받으면(헤더 inert) 미리 보기가 받는다', () => {
    const { button, viewer, toDocked } = setup()
    // jsdom 은 inert 를 적용하지 않아 focus() 를 무력화해 흉내 낸다.
    button.focus = () => {}
    toDocked()
    expect(document.activeElement).toBe(viewer)
  })

  it('첨부 미리 보기가 없으면 옆 패널과 공존하는 창 중 맨 위(문서 순서 마지막)가 받는다(WP-3538)', () => {
    const { button, viewer, toDocked } = setup()
    viewer.remove()
    // 닫히는 중인 창(data-state=closed)은 퇴장 동안 표식이 남아 있어도 건너뛴다.
    const [lower, upper, closing] = ['open', 'open', 'closed'].map((state) => {
      const dialog = document.createElement('div')
      dialog.setAttribute('data-beside-panels', '')
      dialog.setAttribute('data-state', state)
      dialog.tabIndex = -1
      document.body.append(dialog)
      mounted.push(dialog)
      return dialog
    })
    button.focus = () => {}
    toDocked()
    expect(document.activeElement).toBe(upper)
    expect([lower, closing]).not.toContain(document.activeElement)
  })
})
