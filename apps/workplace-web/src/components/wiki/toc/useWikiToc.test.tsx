// WP-3209 — 실제 TipTap 편집기(제목 확장만)로 목차 훅을 본다. 제목 위치는 jsdom 이 못 재므로 getBoundingClientRect 를 목으로 준다.
import { act, renderHook } from '@testing-library/react'
import { Editor } from '@tiptap/core'
import Document from '@tiptap/extension-document'
import HardBreak from '@tiptap/extension-hard-break'
import Heading from '@tiptap/extension-heading'
import Paragraph from '@tiptap/extension-paragraph'
import Text from '@tiptap/extension-text'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { domHeadingText, useWikiToc } from './useWikiToc'
import * as wikiToc from './wikiToc'

const HTML = '<h1>하나</h1><p>본문</p><h2>둘</h2><h3>셋</h3>'

function makeEditor(content = HTML, editable = true) {
  return new Editor({ extensions: [Document, Paragraph, Text, Heading.configure({ levels: [1, 2, 3, 4] })], content, editable })
}

/** requestAnimationFrame 을 수동 큐로 바꿔 프레임을 직접 넘긴다. */
let queue: FrameRequestCallback[] = []
function flushFrame() {
  const run = queue
  queue = []
  act(() => run.forEach((cb) => cb(0)))
}

beforeEach(() => {
  queue = []
  vi.spyOn(window, 'requestAnimationFrame').mockImplementation((cb) => queue.push(cb))
  vi.spyOn(window, 'cancelAnimationFrame').mockImplementation(() => {})
})
afterEach(() => vi.restoreAllMocks())

function scrollEl(strip = 0) {
  const el = document.createElement('div')
  if (strip) {
    const s = document.createElement('div')
    s.className = 'sticky top-0 z-10'
    Object.defineProperty(s, 'offsetHeight', { value: strip })
    el.append(s)
  }
  document.body.append(el)
  el.getBoundingClientRect = () => ({ top: 100 }) as DOMRect
  el.scrollTo = vi.fn() as unknown as typeof el.scrollTo
  return el
}

/** 렌더마다 새 객체가 되면 훅 의존성이 바뀌므로 한 번만 만든다. */
function ref(el: HTMLElement = scrollEl()) {
  return { current: el }
}

/** 제목 DOM 의 화면 top 을 목으로 정한다(스크롤 영역 top 이 100). */
function mockTops(editor: Editor, tops: number[]) {
  const heads: HTMLElement[] = []
  editor.view.dom.querySelectorAll('h1,h2,h3').forEach((h) => heads.push(h as HTMLElement))
  heads.forEach((h, i) => (h.getBoundingClientRect = () => ({ top: tops[i] }) as DOMRect))
}

/** 스크롤 영역의 넘침 상태를 목으로 정한다(jsdom 은 레이아웃이 없어 0). */
function mockScrollMetrics(el: HTMLElement, m: { scrollHeight: number; clientHeight: number; scrollTop: number }) {
  Object.defineProperty(el, 'scrollHeight', { value: m.scrollHeight, configurable: true })
  Object.defineProperty(el, 'clientHeight', { value: m.clientHeight, configurable: true })
  el.scrollTop = m.scrollTop
}

describe('useWikiToc 후속', () => {
  it('본문 문단만 바뀌면 프레임당 한 번만 뽑는다(DOM 관찰이 겹쳐 두 번 뽑지 않는다)', async () => {
    const editor = makeEditor()
    const r = ref()
    renderHook(() => useWikiToc(editor, r))
    const spy = vi.spyOn(wikiToc, 'extractTocItems')
    // 본문 문단에 글자를 넣으면 docChanged 경로(1회)만 뽑고, DOM 변경 관찰은 제목이 아니라 다시 뽑지 않는다.
    act(() => {
      editor.commands.insertContentAt(8, '쓰는 중')
    })
    await act(async () => {
      await Promise.resolve()
    })
    await act(async () => {
      await Promise.resolve()
    })
    flushFrame()
    expect(spy).toHaveBeenCalledTimes(1)
  })

  it('누른 항목이 화면 위로 벗어나면(top<0) 고정하지 않는다', () => {
    const editor = makeEditor()
    const el = scrollEl()
    mockScrollMetrics(el, { scrollHeight: 1000, clientHeight: 500, scrollTop: 300 })
    const r = ref(el)
    const { result } = renderHook(() => useWikiToc(editor, r))
    mockTops(editor, [-300, -100, 300]) // 영역 기준 -400·-200·200
    act(() => result.current.scrollToItem(result.current.items[0]))
    act(() => {
      el.dispatchEvent(new Event('scroll'))
    })
    flushFrame()
    expect(result.current.activeIndex).toBe(1)
  })

  it('끝쪽 제목을 누르면 스크롤이 멈춘 뒤(scrollend·시간 경과)에도 그 제목이 지금 항목이다', () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    try {
      const editor = makeEditor()
      const el = scrollEl()
      mockScrollMetrics(el, { scrollHeight: 1000, clientHeight: 500, scrollTop: 500 })
      const r = ref(el)
      const { result } = renderHook(() => useWikiToc(editor, r))
      mockTops(editor, [-400, 200, 300])
      act(() => result.current.scrollToItem(result.current.items[1]))
      act(() => {
        el.dispatchEvent(new Event('scroll'))
      })
      flushFrame()
      act(() => {
        el.dispatchEvent(new Event('scrollend'))
        vi.advanceTimersByTime(2000)
      })
      act(() => {
        el.dispatchEvent(new Event('scroll'))
      })
      flushFrame()
      expect(result.current.activeIndex).toBe(1)
    } finally {
      vi.useRealTimers()
    }
  })

  it('도착한 제목이 화면 밖으로 나가면(스크롤러 밖 이동·원격 편집) 고정이 풀린다', () => {
    const editor = makeEditor()
    const el = scrollEl()
    mockScrollMetrics(el, { scrollHeight: 1000, clientHeight: 500, scrollTop: 500 })
    const r = ref(el)
    const { result } = renderHook(() => useWikiToc(editor, r))
    mockTops(editor, [-400, 200, 300])
    act(() => result.current.scrollToItem(result.current.items[1]))
    act(() => {
      el.dispatchEvent(new Event('scroll'))
    })
    flushFrame()
    expect(result.current.activeIndex).toBe(1)
    mockTops(editor, [-900, -300, 100]) // 누른 제목(영역 기준 -400)이 위로 벗어남
    act(() => {
      el.dispatchEvent(new Event('scroll'))
    })
    flushFrame()
    expect(result.current.activeIndex).toBe(2)
    mockTops(editor, [-400, 200, 300]) // 다시 화면 안이 되어도 풀린 고정은 돌아오지 않는다
    act(() => {
      el.dispatchEvent(new Event('scroll'))
    })
    flushFrame()
    expect(result.current.activeIndex).toBe(2)
  })

  it('editor 가 바뀌면 이전 고정을 비운다', () => {
    const a = makeEditor()
    const b = makeEditor()
    const el = scrollEl()
    mockScrollMetrics(el, { scrollHeight: 1000, clientHeight: 500, scrollTop: 500 })
    const r = ref(el)
    const { result, rerender } = renderHook(({ e }) => useWikiToc(e, r), { initialProps: { e: a } })
    mockTops(a, [-400, 200, 300])
    act(() => result.current.scrollToItem(result.current.items[1]))
    rerender({ e: b })
    mockTops(b, [-400, 200, 300])
    act(() => {
      el.dispatchEvent(new Event('scroll'))
    })
    flushFrame()
    expect(result.current.activeIndex).toBe(2)
  })

  it('제목 안 줄바꿈(<br>)은 공백으로 남는다', () => {
    const editor = new Editor({
      extensions: [Document, Paragraph, Text, HardBreak, Heading.configure({ levels: [1, 2, 3] })],
      content: '<h1>1분기<br>목표</h1>',
    })
    const r = ref()
    const { result } = renderHook(() => useWikiToc(editor, r))
    expect(result.current.items.map((i) => i.text)).toEqual(['1분기 목표'])
  })

  it('제목 안 위젯 장식 글자는 빼고 멘션 칩(바깥 래퍼 + 안쪽 data-mtype) 글자는 살린다', () => {
    const h = document.createElement('h1')
    h.innerHTML =
      '<img class="ProseMirror-separator" alt=""><span class="react-renderer node-wikiMention" contenteditable="false"><span as="span" data-mtype="USER" data-id="1" data-node-view-wrapper="">@Work Loop Admin</span></span> 담당 정리<span class="ProseMirror-widget">위젯</span><span class="wiki-ai-marker">AI</span><span contenteditable="false">장식</span>'
    expect(domHeadingText(h).trim()).toBe('@Work Loop Admin 담당 정리')
    const only = document.createElement('h1')
    only.innerHTML = '<span class="react-renderer node-wikiMention" contenteditable="false"><span data-mtype="USER" data-id="1">@홍길동</span></span>'
    expect(domHeadingText(only)).toBe('@홍길동')
  })

  it('ResizeObserver 가 없는 환경에서도 던지지 않는다', () => {
    vi.stubGlobal('ResizeObserver', undefined)
    try {
      const editor = makeEditor()
      const r = ref()
      expect(() => renderHook(() => useWikiToc(editor, r))).not.toThrow()
    } finally {
      vi.unstubAllGlobals()
    }
  })
})

describe('useWikiToc', () => {
  it('스크롤 없는 짧은 노트는 맨 위를 읽을 때 첫 제목이 지금 항목이다(바닥 경로를 쓰지 않는다)', () => {
    const editor = makeEditor()
    const el = scrollEl()
    mockScrollMetrics(el, { scrollHeight: 500, clientHeight: 500, scrollTop: 0 })
    const r = ref(el)
    const { result } = renderHook(() => useWikiToc(editor, r))
    mockTops(editor, [110, 200, 300]) // 영역 기준 10·100·200 — 모두 화면 안
    act(() => {
      el.dispatchEvent(new Event('scroll'))
    })
    flushFrame()
    expect(result.current.activeIndex).toBe(0)
  })

  it('첫 제목이 기준선(여백) 아래에서 시작해도 화면 안이면 첫 제목이 지금 항목이다', () => {
    // 실제 화면: 제목 영역 밑이라 첫 제목 top(영역 기준 120)이 threshold(17)보다 크다 — 앞선 사례는 top 10 이라 이를 못 잡았다.
    const editor = makeEditor()
    const el = scrollEl()
    mockScrollMetrics(el, { scrollHeight: 500, clientHeight: 500, scrollTop: 0 })
    const r = ref(el)
    const { result } = renderHook(() => useWikiToc(editor, r))
    mockTops(editor, [220, 300, 400]) // 영역 top 100 기준 120·200·300
    act(() => {
      el.dispatchEvent(new Event('scroll'))
    })
    flushFrame()
    expect(result.current.activeIndex).toBe(0)
    // 첫 제목이 화면 밖이면(아직 안 보임) 지금 항목 없음.
    mockTops(editor, [700, 800, 900])
    act(() => {
      el.dispatchEvent(new Event('scroll'))
    })
    flushFrame()
    expect(result.current.activeIndex).toBe(-1)
  })

  it('넘치는 노트가 바닥까지 스크롤되면 끝쪽 제목이 지금 항목이다', () => {
    const editor = makeEditor()
    const el = scrollEl()
    mockScrollMetrics(el, { scrollHeight: 1000, clientHeight: 500, scrollTop: 500 })
    const r = ref(el)
    const { result } = renderHook(() => useWikiToc(editor, r))
    mockTops(editor, [-400, 200, 300])
    act(() => {
      el.dispatchEvent(new Event('scroll'))
    })
    flushFrame()
    expect(result.current.activeIndex).toBe(2)
  })

  it('목차에서 누른 끝쪽 제목은 이동 동안 지금 항목으로 남고 사용자가 스크롤하면 풀린다', () => {
    const editor = makeEditor()
    const el = scrollEl()
    mockScrollMetrics(el, { scrollHeight: 1000, clientHeight: 500, scrollTop: 500 })
    const r = ref(el)
    const { result } = renderHook(() => useWikiToc(editor, r))
    mockTops(editor, [-400, 200, 300])
    act(() => result.current.scrollToItem(result.current.items[1]))
    act(() => {
      el.dispatchEvent(new Event('scroll'))
    })
    flushFrame()
    expect(result.current.activeIndex).toBe(1)
    act(() => {
      el.dispatchEvent(new Event('wheel'))
      el.dispatchEvent(new Event('scroll'))
    })
    flushFrame()
    expect(result.current.activeIndex).toBe(2)
  })

  it('칩 DOM 이 나중에 채워지면 목차 글자가 바뀐다(MutationObserver)', async () => {
    const editor = makeEditor('<h1>하나</h1><h2>회의</h2>')
    const r = ref()
    const { result } = renderHook(() => useWikiToc(editor, r))
    expect(result.current.items.map((i) => i.text)).toEqual(['하나', '회의'])
    // 문서 update 없이 화면 DOM 에만 칩 이름이 붙는다(멘션 NodeView 가 이름 조회 뒤 그리는 상황).
    const h2 = editor.view.dom.querySelector('h2') as HTMLElement
    const chip = document.createElement('span')
    h2.append(chip)
    chip.textContent = ' 홍길동'
    await act(async () => {
      await Promise.resolve()
    })
    flushFrame()
    expect(result.current.items.map((i) => i.text)).toEqual(['하나', '회의 홍길동'])
  })

  it('크기가 바뀌면(ResizeObserver) 스크롤 없이도 지금 항목을 다시 맞추고 해제 때 disconnect 한다', () => {
    const cbs: Array<() => void> = []
    const disconnect = vi.fn()
    vi.stubGlobal(
      'ResizeObserver',
      class {
        constructor(cb: () => void) {
          cbs.push(cb)
        }
        observe() {}
        unobserve() {}
        disconnect = disconnect
      },
    )
    try {
      const editor = makeEditor()
      const el = scrollEl()
      const r = ref(el)
      const { result, unmount } = renderHook(() => useWikiToc(editor, r))
      mockTops(editor, [110, 500, 900])
      act(() => cbs.forEach((cb) => cb()))
      flushFrame()
      expect(result.current.activeIndex).toBe(0)
      mockTops(editor, [-300, 110, 900]) // 창 폭이 바뀌어 제목이 움직임
      act(() => cbs.forEach((cb) => cb()))
      flushFrame()
      expect(result.current.activeIndex).toBe(1)
      unmount()
      expect(disconnect).toHaveBeenCalled()
    } finally {
      vi.unstubAllGlobals()
    }
  })

  it('처음 항목을 뽑는다', () => {
    const editor = makeEditor()
    const r = ref()
    const { result } = renderHook(() => useWikiToc(editor, r))
    expect(result.current.items.map((i) => i.text)).toEqual(['하나', '둘', '셋'])
  })

  it('제목과 무관한 글자 입력 뒤에도 items 참조가 같다', () => {
    const editor = makeEditor()
    const r = ref()
    const { result } = renderHook(() => useWikiToc(editor, r))
    const before = result.current.items
    act(() => {
      editor.commands.insertContentAt(editor.state.doc.content.size, '<p>더 쓴 본문</p>')
    })
    flushFrame()
    expect(result.current.items).toBe(before)
  })

  it('내용이 바뀌면 다음 프레임에 항목이 갱신된다', () => {
    const editor = makeEditor()
    const r = ref()
    const { result } = renderHook(() => useWikiToc(editor, r))
    act(() => {
      editor.commands.setContent('<h2>새 제목</h2>', true)
    })
    expect(result.current.items.map((i) => i.text)).toEqual(['하나', '둘', '셋'])
    flushFrame()
    expect(result.current.items.map((i) => i.text)).toEqual(['새 제목'])
    act(() => {
      editor.commands.insertContentAt(editor.state.doc.content.size, '<h1>끝</h1>')
    })
    flushFrame()
    expect(result.current.items.map((i) => i.text)).toEqual(['새 제목', '끝'])
  })

  it('같은 프레임의 여러 update 는 한 번만 뽑는다', () => {
    const editor = makeEditor()
    const r = ref()
    renderHook(() => useWikiToc(editor, r))
    const spy = vi.spyOn(wikiToc, 'extractTocItems')
    act(() => {
      editor.commands.insertContentAt(1, 'a')
      editor.commands.insertContentAt(1, 'b')
      editor.commands.insertContentAt(1, 'c')
    })
    expect(spy).not.toHaveBeenCalled()
    flushFrame()
    expect(spy).toHaveBeenCalledTimes(1)
  })

  it('편집 불가(보기 권한)에서도 항목이 있다', () => {
    const editor = makeEditor(HTML, false)
    const r = ref()
    const { result } = renderHook(() => useWikiToc(editor, r))
    expect(result.current.items).toHaveLength(3)
  })

  it('스크롤하면 지금 항목이 바뀐다', () => {
    const editor = makeEditor()
    const el = scrollEl()
    const r = ref(el)
    const { result } = renderHook(() => useWikiToc(editor, r))
    mockTops(editor, [110, 500, 900]) // 영역 top 100 기준 10·400·800
    act(() => {
      el.dispatchEvent(new Event('scroll'))
    })
    flushFrame()
    expect(result.current.activeIndex).toBe(0)
    mockTops(editor, [-300, 110, 900])
    act(() => {
      el.dispatchEvent(new Event('scroll'))
    })
    flushFrame()
    expect(result.current.activeIndex).toBe(1)
  })

  it('enabled 가 false 면 update·스크롤에 extract 도 위치 읽기도 일어나지 않고, true 가 되면 한 번 뽑는다', () => {
    const editor = makeEditor()
    const el = scrollEl()
    const r = ref(el)
    const spy = vi.spyOn(wikiToc, 'extractTocItems')
    const { result, rerender } = renderHook(({ on }) => useWikiToc(editor, r, on), { initialProps: { on: false } })
    expect(spy).not.toHaveBeenCalled()
    act(() => {
      editor.commands.insertContentAt(1, 'a')
      el.dispatchEvent(new Event('scroll'))
    })
    flushFrame()
    expect(spy).not.toHaveBeenCalled()
    expect(queue).toHaveLength(0)
    rerender({ on: true })
    expect(spy).toHaveBeenCalledTimes(1)
    expect(result.current.items).toHaveLength(3)
  })

  it('같은 프레임의 스크롤 여러 번은 위치를 한 번만 읽는다', () => {
    const editor = makeEditor()
    const el = scrollEl()
    const r = ref(el)
    renderHook(() => useWikiToc(editor, r))
    const spy = vi.spyOn(el, 'getBoundingClientRect')
    act(() => {
      for (let i = 0; i < 5; i++) el.dispatchEvent(new Event('scroll'))
    })
    expect(spy).not.toHaveBeenCalled()
    flushFrame()
    expect(spy).toHaveBeenCalledTimes(1)
  })

  it('scrollToItem 은 제목 top - 16 으로 부드럽게 옮긴다', () => {
    const editor = makeEditor()
    const el = scrollEl()
    el.scrollTop = 50
    const r = ref(el)
    const { result } = renderHook(() => useWikiToc(editor, r))
    mockTops(editor, [100, 400, 900]) // 영역 기준 0·300·800
    act(() => result.current.scrollToItem(result.current.items[1]))
    expect(el.scrollTo).toHaveBeenCalledWith({ top: 300 + 50 - 16, behavior: 'smooth' })
  })

  it('동기화 안내 띠 높이를 더한다', () => {
    const editor = makeEditor()
    const el = scrollEl(40)
    const r = ref(el)
    const { result } = renderHook(() => useWikiToc(editor, r))
    mockTops(editor, [100, 400, 900])
    act(() => result.current.scrollToItem(result.current.items[1]))
    expect(el.scrollTo).toHaveBeenCalledWith({ top: 300 - 56, behavior: 'smooth' })
  })

  it('움직임 줄이기면 behavior 가 auto', () => {
    vi.spyOn(window, 'matchMedia').mockReturnValue({ matches: true } as MediaQueryList)
    const editor = makeEditor()
    const el = scrollEl()
    const r = ref(el)
    const { result } = renderHook(() => useWikiToc(editor, r))
    mockTops(editor, [100, 400, 900])
    act(() => result.current.scrollToItem(result.current.items[0]))
    expect(el.scrollTo).toHaveBeenCalledWith({ top: -16, behavior: 'auto' })
  })
})
