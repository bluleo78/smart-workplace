// ResizableSidebar 접기(WP-2270) — 접기·펼치기 단추, 앱별 기억, Ctrl+\ 단축키를 jsdom 에서 판정한다.
import { fireEvent, render, screen } from '@testing-library/react'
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
})
