// ResizableSidebar 숨기기(WP-2270·3398)·폭 조절(WP-878) — 앱별 기억, Ctrl+\ 단축키가 건너뛰는 경우, 손잡이 끌기·키보드·두 번 누르기를 jsdom 에서 판정한다.
// 잠깐 열기·초점·여는 버튼은 sidebar/sidebarHide.test.tsx 가 실제 레이아웃으로 본다.
// 실제 좁은 창의 배치는 e2e/pages/layout/sidebar-resize.spec.ts 에서, 관찰값에 따른 접근성 상한은 여기서 검증한다.
import { act, fireEvent, render, screen } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { ResizableSidebar } from './ResizableSidebar'
import { SidebarProvider } from './sidebar/SidebarProvider'
import { SidebarTitle } from './sidebar/SidebarTitle'

/** 테스트 대상 틀 — 상태를 가진 공급자 안에 실제 메뉴처럼 제목 줄을 가진 <aside> 를 둔다. */
function renderSidebar(widthKey = 'mail', hidden = false) {
  return render(
    <MemoryRouter>
      <SidebarProvider widthKey={widthKey} appName="메일" hidden={hidden}>
        <ResizableSidebar widthKey={widthKey} hidden={hidden}>
          <aside data-testid="child">
            <SidebarTitle icon={null}>메일</SidebarTitle>
            <input data-testid="inside" />
          </aside>
        </ResizableSidebar>
      </SidebarProvider>
    </MemoryRouter>,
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

describe('ResizableSidebar 숨기기', () => {
  it('접으면 폭이 0 이 되고 손잡이가 없으며, 펼치면 저장된 폭으로 돌아온다', () => {
    localStorage.setItem('sidebar-width:mail', '300')
    renderSidebar()
    expect(frame().style.width).toBe('300px')
    fireEvent.click(screen.getByTestId('sidebar-collapse'))
    // 띠를 남기지 않는다 — 테두리·배경도 없다.
    expect(frame().style.width).toBe('0px')
    expect(frame()).not.toHaveClass('border-r')
    expect(frame()).toHaveClass('[&>aside]:hidden')
    expect(screen.getByTestId('child')).toBeInTheDocument()
    expect(screen.queryByTestId('sidebar-resize-handle')).toBeNull()
    pressBackslash({ ctrlKey: true })
    expect(frame().style.width).toBe('300px')
    expect(screen.getByTestId('sidebar-resize-handle')).toBeInTheDocument()
  })

  it('Ctrl+\\ 와 Meta+\\ 로 토글하고 그냥 \\ 는 무시한다', () => {
    renderSidebar()
    pressBackslash({ ctrlKey: true })
    expect(frame().dataset.mode).toBe('hidden')
    pressBackslash({ metaKey: true })
    expect(frame().dataset.mode).toBe('pinned')
    pressBackslash({})
    expect(frame().dataset.mode).toBe('pinned')
  })

  it('입력창에 포커스가 있어도 토글한다', () => {
    renderSidebar()
    const input = screen.getByTestId('inside')
    input.focus()
    pressBackslash({ ctrlKey: true, bubbles: true }, input)
    expect(frame().dataset.mode).toBe('hidden')
  })

  it('Ctrl+\\ 는 기본 동작을 막는다(preventDefault)', () => {
    renderSidebar()
    expect(fireEvent.keyDown(window, { key: '\\', ctrlKey: true, cancelable: true })).toBe(false)
  })

  it('이미 처리된(defaultPrevented) 키 이벤트는 접지 않는다', () => {
    renderSidebar()
    const stop = (e: Event) => e.preventDefault()
    // window 보다 먼저 받는 문서 리스너가 막은 경우를 흉내 낸다.
    document.addEventListener('keydown', stop)
    fireEvent.keyDown(document.body, { key: '\\', ctrlKey: true, cancelable: true, bubbles: true })
    document.removeEventListener('keydown', stop)
    expect(frame().dataset.mode).toBe('pinned')
    expect(localStorage.getItem('sidebar-collapsed:mail')).toBeNull()
  })

  it.each(['dialog', 'alertdialog'])('모달(%s)이 열려 있으면 접지 않는다', (role) => {
    renderSidebar()
    const dlg = document.createElement('div')
    dlg.setAttribute('role', role)
    dlg.setAttribute('aria-modal', 'true')
    document.body.appendChild(dlg)
    pressBackslash({ ctrlKey: true })
    expect(frame().dataset.mode).toBe('pinned')
    expect(localStorage.getItem('sidebar-collapsed:mail')).toBeNull()
  })

  it('collapsible={false} 면 앱 메뉴를 숨겨도 그대로고 접기 버튼이 없다', () => {
    localStorage.setItem('sidebar-collapsed:mail', '1')
    render(
      <MemoryRouter>
        <SidebarProvider widthKey="mail" appName="메일">
          <ResizableSidebar widthKey="epic" collapsible={false}>
            <aside>
              <SidebarTitle icon={null}>목록</SidebarTitle>
            </aside>
          </ResizableSidebar>
        </SidebarProvider>
      </MemoryRouter>,
    )
    expect(document.querySelector('[data-sidebar-toggle]')).toBeNull()
    expect(frame().style.width).toBe('224px')
    pressBackslash({ ctrlKey: true })
    expect(frame().style.width).toBe('224px')
    expect(screen.getByTestId('sidebar-resize-handle')).toBeInTheDocument()
  })

  it('고정일 때 틀에는 z-index 를 두지 않는다(본문 오버레이가 가려지지 않게)', () => {
    renderSidebar()
    expect(frame().className).not.toMatch(/(^| )z-/)
  })

  it('AltGr(Ctrl+Alt) 로 \\ 를 치는 배열은 접지 않고 기본 동작도 막지 않는다', () => {
    renderSidebar()
    const ev = new KeyboardEvent('keydown', { key: '\\', ctrlKey: true, altKey: true, cancelable: true })
    window.dispatchEvent(ev)
    expect(frame().dataset.mode).toBe('pinned')
    expect(ev.defaultPrevented).toBe(false)
  })

  it('key 가 글자인 배열은 code 가 Backslash 여도 접지 않고, 글자가 아니면 code 로 접는다', () => {
    renderSidebar()
    fireEvent.keyDown(window, { key: 'ö', code: 'Backslash', ctrlKey: true })
    expect(frame().dataset.mode).toBe('pinned')
    fireEvent.keyDown(window, { key: 'Dead', code: 'Backslash', ctrlKey: true })
    expect(frame().dataset.mode).toBe('hidden')
  })

  it('키를 누르고 있는 자동 반복(repeat)은 무시한다', () => {
    renderSidebar()
    pressBackslash({ ctrlKey: true, repeat: true })
    expect(frame().dataset.mode).toBe('pinned')
  })

  it('마운트만으로는 저장소를 건드리지 않고, 다른 앱의 접힘은 영향 없다', () => {
    localStorage.setItem('sidebar-collapsed:mail', '1')
    renderSidebar('wiki')
    expect(frame().dataset.mode).toBe('pinned')
    expect(localStorage.getItem('sidebar-collapsed:mail')).toBe('1')
  })

  it('접기 버튼은 누르는 영역 32px(size-8)이다', () => {
    renderSidebar()
    expect(screen.getByTestId('sidebar-collapse')).toHaveClass('size-8')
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
    renderSidebar('hidden-test', true)
    expect(frame()).toHaveClass('hidden')
    expect(screen.getByTestId('child')).toBeInTheDocument()
  })

  it('hidden 인 동안 Ctrl+\\ 는 보이지 않는 접기를 바꾸거나 저장하지 않는다', () => {
    renderSidebar('hidden-shortcut', true)
    pressBackslash({ ctrlKey: true })
    expect(localStorage.getItem('sidebar-collapsed:hidden-shortcut')).toBeNull()
  })

  it('hidden 이 아니면 hidden 클래스가 없다', () => {
    renderSidebar('hidden-test')
    expect(frame()).not.toHaveClass('hidden')
  })
})
