// ResizableSidebar 접기(WP-2270)·폭 조절(WP-878) — 접기·펼치기 단추, 앱별 기억, Ctrl+\ 단축키, 손잡이 끌기·키보드·두 번 누르기를 jsdom 에서 판정한다.
// 실제 좁은 창의 배치는 e2e/pages/layout/sidebar-resize.spec.ts 에서, 관찰값에 따른 접근성 상한은 여기서 검증한다.
import { act, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { ResizableSidebar } from './ResizableSidebar'

/** 테스트 대상 틀 — 자식은 실제 사이드바처럼 <aside> 로 둔다. */
function renderSidebar(widthKey = 'mail', shortcut?: boolean) {
  return render(
    <ResizableSidebar widthKey={widthKey} shortcut={shortcut}>
      <aside data-testid="child">목록</aside>
    </ResizableSidebar>,
  )
}
const frame = () => screen.getByTestId('sidebar-frame')
const pressBackslash = (init: KeyboardEventInit, target: Element | Window = window) => fireEvent.keyDown(target, { key: '\\', ...init })

beforeEach(() => localStorage.clear())
afterEach(() => {
  localStorage.clear()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  document.body.innerHTML = ''
})

describe('ResizableSidebar 접기', () => {
  it('접기 단추를 누르면 12px 띠만 남고 저장된다', () => {
    renderSidebar()
    fireEvent.click(screen.getByTestId('sidebar-collapse'))
    expect(frame().style.width).toBe('12px')
    expect(screen.getByTestId('sidebar-expand')).toBeTruthy()
    expect(screen.getByTestId('child')).toBeTruthy()
    expect(frame().className).toContain('[&>aside]:hidden')
    expect(screen.queryByTestId('sidebar-resize-handle')).toBeNull()
    expect(localStorage.getItem('sidebar-collapsed:mail')).toBe('1')
  })

  it('펼치기 단추를 누르면 저장된 폭으로 돌아오고 키가 지워진다', () => {
    localStorage.setItem('sidebar-width:mail', '300')
    renderSidebar()
    fireEvent.click(screen.getByTestId('sidebar-collapse'))
    fireEvent.click(screen.getByTestId('sidebar-expand'))
    expect(frame().style.width).toBe('300px')
    expect(screen.getByTestId('sidebar-resize-handle')).toBeTruthy()
    expect(localStorage.getItem('sidebar-collapsed:mail')).toBeNull()
  })

  it('저장된 접힘으로 마운트하면 처음부터 접혀 있다', () => {
    localStorage.setItem('sidebar-collapsed:mail', '1')
    renderSidebar()
    expect(frame().style.width).toBe('12px')
  })

  it('Ctrl+\\ 와 Meta+\\ 로 토글하고 그냥 \\ 는 무시한다', () => {
    renderSidebar()
    pressBackslash({ ctrlKey: true })
    expect(frame().style.width).toBe('12px')
    pressBackslash({ metaKey: true })
    expect(frame().style.width).toBe('224px')
    pressBackslash({})
    expect(frame().style.width).toBe('224px')
  })

  it('입력창에 포커스가 있어도 토글한다', () => {
    render(
      <>
        <input data-testid="inp" />
        <ResizableSidebar widthKey="mail">
          <aside>목록</aside>
        </ResizableSidebar>
      </>,
    )
    const input = screen.getByTestId('inp')
    input.focus()
    pressBackslash({ ctrlKey: true, bubbles: true }, input)
    expect(frame().style.width).toBe('12px')
  })

  it('shortcut={false} 면 단축키를 무시한다', () => {
    renderSidebar('mail', false)
    pressBackslash({ ctrlKey: true })
    expect(frame().style.width).toBe('224px')
  })

  it('단추 이름이 보조 패널 접기·펼치기다', () => {
    renderSidebar()
    expect(screen.getByRole('button', { name: '보조 패널 접기' }).getAttribute('title')).toBe('보조 패널 접기 (Ctrl+\\)')
    fireEvent.click(screen.getByTestId('sidebar-collapse'))
    expect(screen.getByRole('button', { name: '보조 패널 펼치기' })).toBeTruthy()
  })

  it('Ctrl+\\ 는 기본 동작을 막는다(preventDefault)', () => {
    renderSidebar()
    const notCanceled = fireEvent.keyDown(window, {
      key: '\\',
      ctrlKey: true,
      cancelable: true,
    })
    expect(notCanceled).toBe(false)
  })

  it('이미 처리된(defaultPrevented) 키 이벤트는 접지 않는다', () => {
    renderSidebar()
    const stop = (e: Event) => e.preventDefault()
    // window 보다 먼저 받는 문서 리스너가 막은 경우를 흉내 낸다.
    document.addEventListener('keydown', stop)
    fireEvent.keyDown(document.body, {
      key: '\\',
      ctrlKey: true,
      cancelable: true,
      bubbles: true,
    })
    document.removeEventListener('keydown', stop)
    expect(frame().style.width).toBe('224px')
    expect(localStorage.getItem('sidebar-collapsed:mail')).toBeNull()
  })

  it('모달 대화상자가 열려 있으면 접지 않는다', () => {
    renderSidebar()
    const dlg = document.createElement('div')
    dlg.setAttribute('role', 'dialog')
    dlg.setAttribute('aria-modal', 'true')
    document.body.appendChild(dlg)
    pressBackslash({ ctrlKey: true })
    expect(frame().style.width).toBe('224px')
    expect(localStorage.getItem('sidebar-collapsed:mail')).toBeNull()
  })

  it('확인창(alertdialog)이 열려 있어도 접지 않는다', () => {
    renderSidebar()
    const dlg = document.createElement('div')
    dlg.setAttribute('role', 'alertdialog')
    dlg.setAttribute('aria-modal', 'true')
    document.body.appendChild(dlg)
    pressBackslash({ ctrlKey: true })
    expect(frame().style.width).toBe('224px')
    expect(localStorage.getItem('sidebar-collapsed:mail')).toBeNull()
  })

  it('collapsible={false} 면 접기 단추·단축키·접힘 상태가 없다', () => {
    localStorage.setItem('sidebar-collapsed:mail', '1')
    render(
      <ResizableSidebar widthKey="mail" collapsible={false}>
        <aside>목록</aside>
      </ResizableSidebar>,
    )
    expect(screen.queryByTestId('sidebar-collapse')).toBeNull()
    expect(screen.queryByTestId('sidebar-expand')).toBeNull()
    expect(frame().style.width).toBe('224px')
    pressBackslash({ ctrlKey: true })
    expect(frame().style.width).toBe('224px')
    expect(screen.getByTestId('sidebar-resize-handle')).toBeTruthy()
  })

  it('macOS 에서는 title 이 ⌘+\\ 로 표기된다', () => {
    vi.spyOn(navigator, 'platform', 'get').mockReturnValue('MacIntel')
    renderSidebar()
    expect(screen.getByTestId('sidebar-collapse').getAttribute('title')).toBe('보조 패널 접기 (⌘+\\)')
  })

  it('틀 자체에는 z-index 를 두지 않는다(본문 오버레이가 가려지지 않게)', () => {
    renderSidebar()
    expect(frame().className).not.toContain('z-10')
  })

  it('한 인스턴스를 토글해도 다른 widthKey 인스턴스는 그대로다', () => {
    render(
      <>
        <ResizableSidebar widthKey="a" testIdPrefix="a" shortcut={false}>
          <aside>A</aside>
        </ResizableSidebar>
        <ResizableSidebar widthKey="b" testIdPrefix="b" shortcut={false}>
          <aside>B</aside>
        </ResizableSidebar>
      </>,
    )
    fireEvent.click(screen.getByTestId('a-collapse'))
    expect(screen.getByTestId('a-frame').style.width).toBe('12px')
    expect(screen.getByTestId('b-frame').style.width).toBe('224px')
    expect(localStorage.getItem('sidebar-collapsed:b')).toBeNull()
  })

  it('접은 뒤에도 같은 단추가 포커스를 유지한다(aria-expanded 전환)', () => {
    renderSidebar()
    const btn = screen.getByTestId('sidebar-collapse')
    btn.focus()
    expect(btn.getAttribute('aria-expanded')).toBe('true')
    fireEvent.click(btn)
    const expand = screen.getByTestId('sidebar-expand')
    expect(expand).toBe(btn)
    expect(expand.getAttribute('aria-expanded')).toBe('false')
    expect(document.activeElement).toBe(expand)
  })

  it('접을 때 틀 안 입력에 있던 포커스는 펼치기 단추로 옮겨진다', () => {
    render(
      <ResizableSidebar widthKey="mail">
        <aside>
          <input data-testid="inside" />
        </aside>
      </ResizableSidebar>,
    )
    const input = screen.getByTestId('inside')
    input.focus()
    pressBackslash({ ctrlKey: true, bubbles: true }, input)
    expect(document.activeElement).toBe(screen.getByTestId('sidebar-expand'))
  })

  it('AltGr(Ctrl+Alt) 로 \\ 를 치는 배열은 접지 않고 기본 동작도 막지 않는다', () => {
    renderSidebar()
    const ev = new KeyboardEvent('keydown', { key: '\\', ctrlKey: true, altKey: true, cancelable: true })
    window.dispatchEvent(ev)
    expect(frame().style.width).toBe('224px')
    expect(ev.defaultPrevented).toBe(false)
  })

  it('key 가 글자인 배열은 code 가 Backslash 여도 접지 않고, 글자가 아니면 code 로 접는다', () => {
    renderSidebar()
    fireEvent.keyDown(window, { key: 'ö', code: 'Backslash', ctrlKey: true })
    expect(frame().style.width).toBe('224px')
    fireEvent.keyDown(window, { key: 'Dead', code: 'Backslash', ctrlKey: true })
    expect(frame().style.width).toBe('12px')
  })

  it('접힌 12px 띠는 테두리·배경이 있어 페이지와 구별된다', () => {
    renderSidebar()
    expect(frame().className).not.toContain('border-r')
    pressBackslash({ ctrlKey: true })
    expect(frame().className).toContain('border-r')
    expect(frame().className).toContain('bg-sidebar')
  })

  it('키를 누르고 있는 자동 반복(repeat)은 무시한다', () => {
    renderSidebar()
    pressBackslash({ ctrlKey: true, repeat: true })
    expect(frame().style.width).toBe('224px')
  })

  it('마운트만으로는 저장소를 건드리지 않는다', () => {
    localStorage.setItem('sidebar-collapsed:mail', '1')
    renderSidebar('wiki')
    expect(localStorage.getItem('sidebar-collapsed:mail')).toBe('1')
  })

  it('다른 widthKey 의 접힘은 영향 없다', () => {
    localStorage.setItem('sidebar-collapsed:wiki', '1')
    renderSidebar('mail')
    expect(frame().style.width).toBe('224px')
  })

  // WP-3102 리뷰 — 공용 부품이라 보이는 크기는 24px 그대로 두고 ::after 로 누르는 영역만 32px 로 넓힌다.
  it('접기 단추는 보이는 24px 에 누르는 영역 32×32, 접힘은 띠 밖으로 넘치지 않게 위아래만 넓힌다 (WP-3102)', () => {
    renderSidebar()
    const collapse = screen.getByTestId('sidebar-collapse')
    // ::after inset 은 테두리 안쪽(22px) 기준 — 5px 넓혀야 32px
    expect(collapse).toHaveClass('size-6', '-right-1.5', 'after:absolute', 'after:left-0', 'after:-right-2.5', 'after:-inset-y-[5px]')
    // 안쪽(사이드바) 으로는 넓히지 않는다 — 첫 줄 조작을 덮지 않게(2차 리뷰)
    expect(collapse).not.toHaveClass('after:-inset-[5px]')
    expect(collapse).not.toHaveClass('size-8')
    fireEvent.click(collapse)
    const expand = screen.getByTestId('sidebar-expand')
    expect(expand).toHaveClass('size-6', 'after:absolute', 'after:-inset-x-px', 'after:-inset-y-[5px]')
    expect(expand).not.toHaveClass('after:-inset-[5px]')
  })
})

/**
 * jsdom 은 레이아웃이 없어 틀의 getBoundingClientRect().width 가 늘 0 이다 — 손잡이 훅은 끌기·키보드를 그 보이는 폭에서 시작하므로,
 * 틀의 style.width 를 보이는 폭으로 돌려주게 해 실제 브라우저(틀 폭 = style.width)와 같은 시작 폭을 만든다.
 */
function stubFrameWidth() {
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
    const width = this.dataset.testid === 'sidebar-frame' ? parseFloat(this.style.width) || 0 : 0
    return { x: 0, y: 0, left: 0, top: 0, right: width, bottom: 0, width, height: 0, toJSON: () => ({}) }
  })
}
const handle = () => screen.getByTestId('sidebar-resize-handle')
/** 손잡이를 잡고 dx 만큼 끈 뒤 놓는다(실제 포인터 이벤트 순서 — down → move → up). */
function dragHandle(dx: number) {
  fireEvent.pointerDown(handle(), { button: 0, clientX: 500, pointerId: 1 })
  fireEvent.pointerMove(window, { clientX: 500 + dx, pointerId: 1 })
  fireEvent.pointerUp(window, { clientX: 500 + dx, pointerId: 1 })
}

it('부모 폭의 첫 관찰값과 변경값으로 접근성 상한을 갱신한다', () => {
  let notifyResize!: (width: number) => void
  const observe = vi.fn<(target: Element) => void>()
  const disconnect = vi.fn()
  // jsdom 은 레이아웃을 계산하지 않으므로 관찰자가 받은 부모의 내용 영역 폭을 직접 전달한다.
  vi.stubGlobal('ResizeObserver', class implements ResizeObserver {
    constructor(callback: ResizeObserverCallback) {
      notifyResize = (width) => {
        const target = observe.mock.calls[0][0]
        callback([{ target, contentRect: new DOMRectReadOnly(0, 0, width, 0) } as ResizeObserverEntry], this)
      }
    }

    observe = observe
    disconnect = disconnect
    unobserve = vi.fn()
  })
  const clientWidth = vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(2000)
  const { container, unmount } = renderSidebar()

  expect(clientWidth).not.toHaveBeenCalled()
  expect(observe).toHaveBeenCalledWith(container)

  act(() => {
    notifyResize(800)
  })
  expect(handle().getAttribute('aria-valuemax')).toBe('320')

  act(() => {
    notifyResize(300)
  })
  expect(handle().getAttribute('aria-valuemax')).toBe('180')
  expect(handle().getAttribute('aria-valuenow')).toBe('180')
  expect(clientWidth).not.toHaveBeenCalled()

  unmount()
  expect(disconnect).toHaveBeenCalledOnce()
})

describe('ResizableSidebar 폭 조절', () => {
  // 다섯 테스트 공통 — 폭을 재는 스텁을 깔고 contacts 틀을 띄운다.
  beforeEach(() => {
    stubFrameWidth()
    renderSidebar('contacts')
  })

  it('끌어서 늘려도 최소·최대 폭을 넘지 않고 앱별 저장값은 범위 안이다', () => {
    dragHandle(600)
    expect(frame().style.width).toBe('480px')
    expect(localStorage.getItem('sidebar-width:contacts')).toBe('480')
    dragHandle(-600)
    expect(frame().style.width).toBe('180px')
    expect(localStorage.getItem('sidebar-width:contacts')).toBe('180')
  })

  it('끈 만큼 시작 폭에서 바뀌고, 끄는 동안 걸어 둔 커서·선택 막음은 놓으면 풀린다', () => {
    fireEvent.pointerDown(handle(), { button: 0, clientX: 500, pointerId: 1 })
    expect([document.body.style.cursor, document.body.style.userSelect]).toEqual(['col-resize', 'none'])
    fireEvent.pointerUp(window, { clientX: 500, pointerId: 1 })
    dragHandle(80)
    expect(frame().style.width).toBe('304px')
    expect(localStorage.getItem('sidebar-width:contacts')).toBe('304')
    expect([document.body.style.cursor, document.body.style.userSelect]).toEqual(['', ''])
  })

  it('경계선을 두 번 누르면 기본 폭으로 돌아가고 저장값도 지운다', () => {
    dragHandle(80)
    expect(frame().style.width).toBe('304px')
    fireEvent.doubleClick(handle())
    expect(frame().style.width).toBe('224px')
    expect(localStorage.getItem('sidebar-width:contacts')).toBeNull()
  })

  it('←→ 로 한 칸(16px)씩, Home·End 로 최소·최대 폭으로 바꾸고 저장한다', () => {
    vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(2000)
    // 손잡이는 키보드로 닿는 separator 다 — 접근 이름과 tab 정지 여부를 함께 본다.
    const sep = screen.getByRole('separator', { name: '목록 폭 조절' })
    expect(sep).toBe(handle())
    expect(sep.getAttribute('tabindex')).toBe('0')
    fireEvent.keyDown(handle(), { key: 'ArrowRight' })
    fireEvent.keyDown(handle(), { key: 'ArrowRight' })
    expect(frame().style.width).toBe('256px')
    expect(localStorage.getItem('sidebar-width:contacts')).toBe('256')
    expect(sep.getAttribute('aria-valuenow')).toBe('256')
    fireEvent.keyDown(handle(), { key: 'ArrowLeft' })
    expect(frame().style.width).toBe('240px')
    expect(sep.getAttribute('aria-valuenow')).toBe('240')
    fireEvent.keyDown(handle(), { key: 'End' })
    expect(frame().style.width).toBe('480px')
    fireEvent.keyDown(handle(), { key: 'Home' })
    expect(frame().style.width).toBe('180px')
  })

  it('움직이지 않은 클릭은 폭을 저장하지 않는다', () => {
    dragHandle(0)
    // 손떨림(1px)도 끌기로 보지 않는다.
    dragHandle(1)
    expect(localStorage.getItem('sidebar-width:contacts')).toBeNull()
    expect(frame().style.width).toBe('224px')
    // 양성 대조: 같은 손잡이로 실제로 끌면 저장된다.
    dragHandle(40)
    expect(localStorage.getItem('sidebar-width:contacts')).toBe('264')
  })
})

// 메일 크게 보기(WP-2277)의 hidden 속성 — 프레임에 hidden 클래스가 실제로 남는지 지킨다.
// cn(twMerge) 가 뒤의 flex 로 hidden 을 지우면 트리가 그대로 보이므로, 클래스 순서 회귀를 막는다.
describe('ResizableSidebar hidden', () => {
  it('hidden 이면 프레임에 hidden 클래스가 남고 자식은 마운트를 유지한다', () => {
    render(
      <ResizableSidebar widthKey="hidden-test" hidden>
        <aside data-testid="child">목록</aside>
      </ResizableSidebar>,
    )
    expect(frame()).toHaveClass('hidden')
    expect(screen.getByTestId('child')).toBeInTheDocument()
  })

  it('hidden 인 동안 Ctrl+\\ 는 보이지 않는 접기를 바꾸거나 저장하지 않는다', () => {
    render(
      <ResizableSidebar widthKey="hidden-shortcut" hidden>
        <aside>목록</aside>
      </ResizableSidebar>,
    )
    pressBackslash({ ctrlKey: true })
    expect(localStorage.getItem('sidebar-collapsed:hidden-shortcut')).toBeNull()
    expect(screen.queryByTestId('sidebar-expand')).toBeNull()
  })

  it('hidden 이 아니면 hidden 클래스가 없다', () => {
    renderSidebar('hidden-test')
    expect(frame()).not.toHaveClass('hidden')
  })
})
