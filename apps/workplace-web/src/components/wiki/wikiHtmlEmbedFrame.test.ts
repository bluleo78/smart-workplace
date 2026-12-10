// @vitest-environment jsdom
// WP-1242 — HTML 블록 iframe 높이 맞추기(문서 만들기·메시지 가리기·높이 범위)와 슬래시 메뉴 삽입 명령, 붙여넣기에서 블록이 남는지.
import { getMarkdownSchema, markdownToDoc, wikiSchemaExtensions } from '@smart-workplace/wiki-editor-schema'
import { Editor } from '@tiptap/core'
import { Slice } from '@tiptap/pm/model'
import { TextSelection } from '@tiptap/pm/state'
import { afterEach, describe, expect, it, vi } from 'vitest'

import {
  clampEmbedHeight,
  embedHeightFromMessage,
  HTML_EMBED_HEIGHT_MESSAGE,
  HTML_EMBED_HEIGHT_REQUEST,
  HTML_EMBED_HEIGHT_SCRIPT,
  HTML_EMBED_MAX_HEIGHT,
  HTML_EMBED_MIN_HEIGHT,
  htmlEmbedDocument,
  watchEmbedFrame,
  watchEmbedHeight,
} from './wikiHtmlEmbedFrame'
import { insertHtmlEmbed } from './wikiHtmlEmbedNode'
import { embedsToCodeBlocks, stripShapeFromSlice } from './wikiPasteShape'
import { filterSlashItems } from './wikiSlashSuggestion'

describe('htmlEmbedDocument', () => {
  it('소스는 그대로 두고 끝에 높이 보고 스크립트를 붙인다', () => {
    const src = '<!doctype html><html><body><canvas></canvas></body></html>'
    const doc = htmlEmbedDocument(src)
    expect(doc.startsWith(src)).toBe(true)
    expect(doc.endsWith(HTML_EMBED_HEIGHT_SCRIPT)).toBe(true)
    expect(HTML_EMBED_HEIGHT_SCRIPT).toContain(`type:'${HTML_EMBED_HEIGHT_MESSAGE}'`)
    expect(HTML_EMBED_HEIGHT_SCRIPT).toContain('parent.postMessage')
    expect(HTML_EMBED_HEIGHT_SCRIPT).toContain('ResizeObserver')
    // 부모가 늦게 등록해 첫 보고를 놓쳤을 때 다시 보내 달라는 요청을 듣는다(WP-2626).
    expect(HTML_EMBED_HEIGHT_SCRIPT).toContain(`'${HTML_EMBED_HEIGHT_REQUEST}'`)
  })
})

describe('clampEmbedHeight', () => {
  it('하한·상한으로 자르고 소수는 올린다', () => {
    expect(clampEmbedHeight(0)).toBe(HTML_EMBED_MIN_HEIGHT)
    expect(clampEmbedHeight(-50)).toBe(HTML_EMBED_MIN_HEIGHT)
    expect(clampEmbedHeight(300.2)).toBe(301)
    expect(clampEmbedHeight(99999)).toBe(HTML_EMBED_MAX_HEIGHT)
  })
  it('하한을 따로 주면 그 값으로 자른다(메일 서명 블록, WP-1517)', () => {
    expect(clampEmbedHeight(30, 20)).toBe(30)
    expect(clampEmbedHeight(5, 20)).toBe(20)
  })
  it('숫자가 아니거나 유한하지 않으면 무시한다', () => {
    expect(clampEmbedHeight('300')).toBeNull()
    expect(clampEmbedHeight(Number.NaN)).toBeNull()
    expect(clampEmbedHeight(Number.POSITIVE_INFINITY)).toBeNull()
    expect(clampEmbedHeight(undefined)).toBeNull()
  })
})

describe('embedHeightFromMessage', () => {
  const frame = {} as Window
  const other = {} as Window
  const msg = (source: unknown, data: unknown) => ({ source, data }) as Pick<MessageEvent, 'source' | 'data'>

  it('그 iframe 이 보낸 높이 메시지만 받아 범위로 자른다', () => {
    expect(embedHeightFromMessage(msg(frame, { type: HTML_EMBED_HEIGHT_MESSAGE, height: 250 }), frame)).toBe(250)
    expect(embedHeightFromMessage(msg(frame, { type: HTML_EMBED_HEIGHT_MESSAGE, height: 99999 }), frame)).toBe(HTML_EMBED_MAX_HEIGHT)
    // 긴 문서는 예전 상한(1200px)을 넘어도 끝까지 받는다(WP-2626).
    expect(embedHeightFromMessage(msg(frame, { type: HTML_EMBED_HEIGHT_MESSAGE, height: 5000 }), frame)).toBe(5000)
  })
  it('다른 창이 보냈거나 iframe 이 아직 없으면 무시한다', () => {
    expect(embedHeightFromMessage(msg(other, { type: HTML_EMBED_HEIGHT_MESSAGE, height: 250 }), frame)).toBeNull()
    expect(embedHeightFromMessage(msg(null, { type: HTML_EMBED_HEIGHT_MESSAGE, height: 250 }), frame)).toBeNull()
    expect(embedHeightFromMessage(msg(frame, { type: HTML_EMBED_HEIGHT_MESSAGE, height: 250 }), null)).toBeNull()
  })
  it('종류가 다르거나 모양이 틀린 메시지는 무시한다', () => {
    expect(embedHeightFromMessage(msg(frame, { type: 'other', height: 250 }), frame)).toBeNull()
    expect(embedHeightFromMessage(msg(frame, 'wp-html-embed-height'), frame)).toBeNull()
    expect(embedHeightFromMessage(msg(frame, null), frame)).toBeNull()
    expect(embedHeightFromMessage(msg(frame, { type: HTML_EMBED_HEIGHT_MESSAGE, height: '250' }), frame)).toBeNull()
  })
})

describe('watchEmbedHeight', () => {
  it('창 message 듣기 하나로 보낸 창의 블록에만 높이를 넘기고, 마지막 해제 때 듣기를 뗀다', () => {
    const add = vi.spyOn(window, 'addEventListener')
    const remove = vi.spyOn(window, 'removeEventListener')
    const a = {} as Window
    const b = {} as Window
    const gotA: number[] = []
    const gotB: number[] = []
    const stopA = watchEmbedHeight(a, (h) => gotA.push(h))
    const stopB = watchEmbedHeight(b, (h) => gotB.push(h))
    expect(add.mock.calls.filter(([type]) => type === 'message')).toHaveLength(1)
    const post = (source: Window, height: unknown) =>
      window.dispatchEvent(new MessageEvent('message', { data: { type: HTML_EMBED_HEIGHT_MESSAGE, height } , source: source as never }))
    post(a, 300)
    post(b, 99999)
    post(window, 500)
    expect(gotA).toEqual([300])
    expect(gotB).toEqual([HTML_EMBED_MAX_HEIGHT])
    stopA()
    post(a, 310)
    expect(gotA).toEqual([300])
    expect(remove.mock.calls.filter(([type]) => type === 'message')).toHaveLength(0)
    stopB()
    expect(remove.mock.calls.filter(([type]) => type === 'message')).toHaveLength(1)
    add.mockRestore()
    remove.mockRestore()
  })

  it('받은 높이를 그대로 넘긴다 — 늘든 줄든 막지 않는다(되먹임은 안 문서 스크립트가 막는다, WP-2626)', () => {
    const win = {} as Window
    const got: number[] = []
    const stop = watchEmbedHeight(win, (h) => got.push(h))
    const post = (height: number) =>
      window.dispatchEvent(new MessageEvent('message', { data: { type: HTML_EMBED_HEIGHT_MESSAGE, height }, source: win as never }))
    // 같은 만큼씩 연달아 커지는 보고도, 같은 값이 또 오는 보고도, 줄어드는 보고도 모두 그대로 넘어간다.
    const sent = [500, 516, 532, 548, 564, 580, 596, 612, 612, 300]
    sent.forEach(post)
    expect(got).toEqual(sent)
    stop()
  })

  it('타이머를 걸지 않는다 — 어떤 보고가 와도 다시 확인용 타이머가 없다', () => {
    vi.useFakeTimers()
    try {
      const win = { postMessage: vi.fn() } as unknown as Window
      const stop = watchEmbedHeight(win, () => {})
      for (let h = 500; h < 700; h += 16) {
        window.dispatchEvent(new MessageEvent('message', { data: { type: HTML_EMBED_HEIGHT_MESSAGE, height: h }, source: win as never }))
      }
      expect(vi.getTimerCount()).toBe(0)
      vi.advanceTimersByTime(10000)
      expect(win.postMessage).not.toHaveBeenCalled()
      stop()
    } finally {
      vi.useRealTimers()
    }
  })
})

describe('watchEmbedFrame (WP-2626)', () => {
  afterEach(() => {
    document.body.innerHTML = ''
  })
  const post = (source: Window | null, height: number) =>
    window.dispatchEvent(new MessageEvent('message', { data: { type: HTML_EMBED_HEIGHT_MESSAGE, height }, source }))

  it('문서에 붙기 전에 불려도 붙어 창이 생기면 등록해 높이를 받고, 다시 보내 달라고 요청한다', async () => {
    const iframe = document.createElement('iframe')
    const got: number[] = []
    const stop = watchEmbedFrame(iframe, { onHeight: (h) => got.push(h) })
    // 붙기 전 — 창이 없어 받을 곳이 없다.
    expect(iframe.contentWindow).toBeNull()
    document.body.appendChild(iframe)
    const win = iframe.contentWindow!
    const requested = vi.spyOn(win, 'postMessage')
    await vi.waitFor(() => expect(requested).toHaveBeenCalledWith({ type: HTML_EMBED_HEIGHT_REQUEST }, '*'))
    post(win, 900)
    expect(got).toEqual([900])
    stop()
    post(win, 950)
    expect(got).toEqual([900])
  })

  it('이미 붙은 iframe 이면 바로 등록하고, onWindow 가 돌려준 해제는 그만 볼 때 부른다', () => {
    const iframe = document.createElement('iframe')
    document.body.appendChild(iframe)
    const got: number[] = []
    const detach = vi.fn()
    const onWindow = vi.fn(() => detach)
    const stop = watchEmbedFrame(iframe, { onHeight: (h) => got.push(h), onWindow })
    expect(onWindow).toHaveBeenCalledWith(iframe.contentWindow)
    post(iframe.contentWindow, 320)
    expect(got).toEqual([320])
    stop()
    expect(detach).toHaveBeenCalledTimes(1)
  })

  it('문서에서 떼었다 다시 붙여 창이 새로 생기면(load) 새 창으로 옮겨 등록한다', async () => {
    const iframe = document.createElement('iframe')
    document.body.appendChild(iframe)
    const got: number[] = []
    const detach = vi.fn()
    const stop = watchEmbedFrame(iframe, { onHeight: (h) => got.push(h), onWindow: () => detach })
    const first = iframe.contentWindow
    iframe.remove()
    document.body.appendChild(iframe)
    const second = iframe.contentWindow
    expect(second === first).toBe(false)
    iframe.dispatchEvent(new Event('load'))
    expect(detach).toHaveBeenCalledTimes(1)
    post(first, 700)
    post(second, 710)
    expect(got).toEqual([710])
    stop()
  })
})

describe('슬래시 메뉴 HTML 블록', () => {
  let editor: Editor | null = null
  // 편집기를 없앤 뒤 ProseMirror 가 걸어 둔 선택 동기화 타이머(약 20ms)가 끝나기를 기다린다 —
  // 기다리지 않으면 테스트 환경이 내려간 뒤 타이머가 터져 「document is not defined」 처리 안 된 오류가 난다.
  afterEach(async () => {
    editor?.destroy()
    editor = null
    await new Promise((resolve) => setTimeout(resolve, 50))
  })
  const open = (md: string) => {
    editor = new Editor({ extensions: wikiSchemaExtensions(), content: md })
    return editor
  }

  it('「HTML」로 찾으면 삽입 항목에 있다', () => {
    const items = filterSlashItems('html', { inTable: false, aiEnabled: false })
    // 「HTML 파일 넣기」(WP-1241)도 함께 찾힌다 — HTML 블록이 먼저다.
    expect(items[0]).toEqual({ key: 'htmlEmbed', label: 'HTML 블록', kind: 'insert' })
    expect(items.map((i) => i.key)).toEqual(['htmlEmbed', 'htmlImport'])
  })

  it('표 안에서는 HTML 블록 항목을 뺀다(표처럼)', () => {
    expect(filterSlashItems('', { inTable: true, aiEnabled: true }).map((i) => i.key)).not.toContain('htmlEmbed')
    expect(filterSlashItems('html', { inTable: true, aiEnabled: false })).toEqual([])
    expect(filterSlashItems('', { inTable: false, aiEnabled: true }).map((i) => i.key)).toContain('htmlEmbed')
  })

  it('빈 문단에서는 그 문단을 빈 HTML 블록으로 바꾸고 커서를 안에 둔다', () => {
    const ed = open('앞\n\n')
    // 문서 끝 빈 문단에 커서.
    ed.commands.insertContentAt(ed.state.doc.content.size, { type: 'paragraph' })
    ed.commands.setTextSelection(ed.state.doc.content.size - 1)
    expect(ed.commands.command(insertHtmlEmbed)).toBe(true)
    const types: string[] = []
    ed.state.doc.forEach((n) => types.push(n.type.name))
    expect(types).toEqual(['paragraph', 'wikiHtmlEmbed'])
    expect(ed.state.selection.$from.parent.type.name).toBe('wikiHtmlEmbed')
  })

  it('글자가 있는 문단에서는 글자를 소스로 옮기지 않고 문단 뒤에 넣는다', () => {
    const ed = open('본문 글자')
    ed.view.dispatch(ed.state.tr.setSelection(TextSelection.create(ed.state.doc, 3)))
    ed.commands.command(insertHtmlEmbed)
    expect(ed.state.doc.child(0).textContent).toBe('본문 글자')
    expect(ed.state.doc.child(1).type.name).toBe('wikiHtmlEmbed')
    expect(ed.state.doc.child(1).textContent).toBe('')
    expect(ed.state.selection.$from.parent.type.name).toBe('wikiHtmlEmbed')
  })
})

describe('붙여넣기 모양 거르기와 HTML 블록', () => {
  it('모양 영역을 풀어도 HTML 블록은 모양으로 보지 않는다(실행 블록 → 코드 블록 바꾸기는 embedsToCodeBlocks 가 따로 한다)', () => {
    const schema = getMarkdownSchema()
    const doc = markdownToDoc('<div class="card">\n\n```html-embed\n<b>x</b>\n```\n\n</div>')
    expect(doc.firstChild!.type.name).toBe('wikiHtmlBox')
    const stripped = stripShapeFromSlice(new Slice(doc.content, 0, 0))
    expect(stripped.content.firstChild!.type).toBe(schema.nodes.wikiHtmlEmbed)
    const out = embedsToCodeBlocks(stripped, schema)
    expect(out.content.childCount).toBe(1)
    expect(out.content.firstChild!.type).toBe(schema.nodes.codeBlock)
    expect(out.content.firstChild!.attrs.language).toBe('html')
    expect(out.content.firstChild!.textContent).toBe('<b>x</b>')
  })
})

/**
 * 높이 보고 스크립트(HTML_EMBED_HEIGHT_SCRIPT)를 가짜 창·문서에서 실제로 실행해 되먹임 판정을 본다(WP-2626).
 * 스크립트는 문자열 한 덩어리라 import 로 부를 수 없어 new Function 으로 본문을 돌린다. 시계(Date·타이머)는 쓰지 않는다.
 */
function runHeightScript(opts: { innerHeight: number; docHeight: (vh: number) => number }) {
  const win = {
    innerHeight: opts.innerHeight,
    handlers: {} as Record<string, (e: unknown) => void>,
    addEventListener(type: string, fn: (e: unknown) => void) {
      this.handlers[type] = fn
    },
    requestAnimationFrame: (fn: () => void) => fn(),
    ResizeObserver: undefined as unknown,
  }
  const reports: number[] = []
  const parent = {
    postMessage(msg: { type: string; height: number }) {
      reports.push(msg.height)
    },
  }
  const roCallbacks: Array<() => void> = []
  class FakeResizeObserver {
    constructor(cb: () => void) {
      roCallbacks.push(cb)
    }
    observe() {}
  }
  win.ResizeObserver = FakeResizeObserver
  const env = {
    docHeight: opts.docHeight,
    win,
    reports,
    parent,
    /** 문서(html·body) 크기가 바뀌었다고 알린다 — ResizeObserver 콜백만 부른다. */
    fireRo() {
      roCallbacks.forEach((cb) => cb())
    },
    /** iframe 뷰포트가 바뀌었다고 알린다 — window resize 핸들러만 부른다(문서 크기가 그대로면 RO 는 안 울린다). */
    fireWinResize() {
      win.handlers.resize?.({})
    },
    /** 실제 브라우저처럼 뷰포트 변화(resize 이벤트)에 이어 문서 크기 관찰(RO)이 온다. */
    fireResize() {
      env.fireWinResize()
      env.fireRo()
    },
    /** 부모 흉내 — 마지막 보고 높이로 iframe 높이를 바꾸고, 보고가 더 안 나올 때까지(최대 200회) 다시 잰다. */
    settle() {
      for (let i = 0; i < 200; i++) {
        const before = reports.length
        win.innerHeight = reports[reports.length - 1]
        env.fireResize()
        if (reports.length === before) break
      }
    },
  }
  const doc = {
    documentElement: { getBoundingClientRect: () => ({ height: env.docHeight(win.innerHeight) }) },
    body: { scrollHeight: 0 },
  }
  const body = HTML_EMBED_HEIGHT_SCRIPT.replace(/^<script[^>]*>/, '').replace(/<\/script>$/, '')
  new Function('document', 'window', 'parent', 'ResizeObserver', 'requestAnimationFrame', body)(
    doc,
    win,
    parent,
    FakeResizeObserver,
    win.requestAnimationFrame,
  )
  return env
}

describe('높이 보고 스크립트 되먹임 판정', () => {
  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('정적 문서는 한 번만 보고하고, 부모가 키운 뒤에도 더 보고하지 않는다', () => {
    const env = runHeightScript({ innerHeight: 400, docHeight: () => 1500 })
    expect(env.reports).toEqual([1500])
    env.settle()
    expect(env.reports).toEqual([1500])
  })

  it('min-height:100vh + 여백 문서는 몇 번 커지다 멈춘다', () => {
    const env = runHeightScript({ innerHeight: 400, docHeight: (vh) => vh + 16 })
    env.settle()
    expect(env.reports.length).toBeLessThanOrEqual(5)
    expect(env.reports[env.reports.length - 1]).toBeLessThanOrEqual(480)
  })

  it('200vh 문서도 멈춘다', () => {
    const env = runHeightScript({ innerHeight: 400, docHeight: (vh) => vh * 2 })
    env.settle()
    expect(env.reports.length).toBeLessThanOrEqual(5)
    expect(env.reports[env.reports.length - 1]).toBeLessThanOrEqual(6400)
  })

  it('뷰포트와 무관한 문서가 단계별로 5번 넘게 커져도 모든 성장을 보고한다', () => {
    // 부모가 보고마다 iframe 을 키워 뷰포트(innerHeight)가 바뀌지만, 문서는 그와 무관해 RO 는 문서가 커질 때만 운다 — resize 로 lastVh 를 갱신하지 않으면 이 성장이 되먹임으로 세어진다.
    let height = 1000
    const env = runHeightScript({ innerHeight: 400, docHeight: () => height })
    for (let n = 1; n <= 8; n++) {
      height = 1000 + 200 * n
      env.fireRo()
      env.win.innerHeight = env.reports[env.reports.length - 1]
      env.fireWinResize()
    }
    expect(env.reports).toEqual([1000, 1200, 1400, 1600, 1800, 2000, 2200, 2400, 2600])
  })

  it('시계를 쓰지 않는다 — Date.now 호출 없이 같은 결과', () => {
    const spy = vi.spyOn(Date, 'now')
    const env = runHeightScript({ innerHeight: 400, docHeight: (vh) => vh + 16 })
    env.settle()
    expect(spy).not.toHaveBeenCalled()
    expect(env.reports.length).toBeLessThanOrEqual(5)
    expect(env.reports[env.reports.length - 1]).toBeLessThanOrEqual(480)
  })

  it('뷰포트가 안 바뀐 정상 성장은 100번이어도 모두 보고한다', () => {
    let height = 1000
    const env = runHeightScript({ innerHeight: 400, docHeight: () => height })
    for (let i = 1; i < 100; i++) {
      height = 1000 + i * 50
      env.fireResize()
    }
    expect(env.reports.length).toBe(100)
    expect(env.reports[99]).toBe(1000 + 99 * 50)
  })

  it('멈춘 뒤 문서가 줄면 따라 줄고, 다시 되먹임이 생기면 다시 몇 번 커진다', () => {
    let fn: (vh: number) => number = (vh) => vh + 16
    const env = runHeightScript({ innerHeight: 400, docHeight: (vh) => fn(vh) })
    env.settle()
    const stopped = env.reports.length
    fn = () => 300
    env.fireResize()
    expect(env.reports[env.reports.length - 1]).toBe(300)
    const afterShrink = env.reports.length
    expect(afterShrink).toBe(stopped + 1)
    fn = (vh) => vh + 16
    env.settle()
    expect(env.reports.length).toBeGreaterThan(afterShrink)
  })

  it('건너뛴 뒤 뷰포트 변화 없이 문서가 커지면 한 번 보고하고, 이어지는 되먹임은 다시 건너뛴다', () => {
    const env = runHeightScript({ innerHeight: 400, docHeight: (vh) => vh + 16 })
    env.settle()
    const stopped = env.reports.length
    // 뷰포트(innerHeight)는 그대로 두고 문서만 커진다 — 되먹임이 아니라 내용 변화라 그대로 보고한다.
    env.docHeight = () => 9999
    env.fireResize()
    expect(env.reports.length).toBe(stopped + 1)
    expect(env.reports[env.reports.length - 1]).toBe(9999)
    // 다시 문서 높이가 뷰포트를 따라가면(streak 가 이미 3 을 넘었다) 더 늘지 않는다.
    env.docHeight = (vh) => vh + 16
    env.settle()
    expect(env.reports.length).toBe(stopped + 1)
  })

  it('멈춘 뒤 load·크기 관찰이 같은 높이를 다시 재도 건너뛴 높이를 내보내지 않는다', () => {
    const env = runHeightScript({ innerHeight: 400, docHeight: (vh) => vh + 16 })
    env.settle()
    const stopped = env.reports.length
    // 뷰포트가 그대로인 채 늦은 load 같은 계기가 몇 번 와도 건너뛴 높이는 새 정보가 아니다(느린 곳에서 최종 높이가 갈리던 원인).
    env.fireResize()
    env.fireResize()
    expect(env.reports.length).toBe(stopped)
  })

  it('멈춘 문서에 다시 보내기를 요청해도 새로 재지 않고 마지막 보고값만 다시 보낸다', () => {
    const env = runHeightScript({ innerHeight: 400, docHeight: (vh) => vh + 16 })
    env.settle()
    const stopped = env.reports.length
    const lastReport = env.reports[stopped - 1]
    // 멈춘(건너뛰기가 일어난) 문서에 요청을 줘도 건너뛴 높이를 내보내지 않는다 — 요청마다 한 칸씩 더 자라지 않는다.
    env.win.handlers.message({ source: env.parent, data: { type: HTML_EMBED_HEIGHT_REQUEST } })
    env.win.handlers.message({ source: env.parent, data: { type: HTML_EMBED_HEIGHT_REQUEST } })
    expect(env.reports.length).toBe(stopped + 2)
    expect(env.reports.slice(stopped)).toEqual([lastReport, lastReport])
  })

  it('되먹임 도중에 요청이 끼어도 같은 개수에서 멈춘다', () => {
    const plain = runHeightScript({ innerHeight: 400, docHeight: (vh) => vh * 2 })
    plain.settle()
    const env = runHeightScript({ innerHeight: 400, docHeight: (vh) => vh * 2 })
    // 보고마다 부모가 키운 직후 다시 보내기 요청이 끼어드는 최악 경우 — 요청이 성장 횟수를 가리거나 지우면 더 오래 자란다.
    for (let i = 0; i < 50; i++) {
      const before = env.reports.length
      env.win.innerHeight = env.reports[env.reports.length - 1]
      env.win.handlers.message({ source: env.parent, data: { type: HTML_EMBED_HEIGHT_REQUEST } })
      env.fireResize()
      // 요청이 다시 보낸 한 건뿐이면(새 성장 보고가 없으면) 멈춘 것이다.
      if (env.reports.length === before + 1) break
    }
    expect(Math.max(...env.reports)).toBe(Math.max(...plain.reports))
  })

  it('부모가 다시 보내기를 요청하면 멈춘 뒤에도 마지막 보고 높이를 다시 보낸다', () => {
    const env = runHeightScript({ innerHeight: 400, docHeight: (vh) => vh + 16 })
    env.settle()
    const before = env.reports.length
    env.win.handlers.message({ source: env.parent, data: { type: HTML_EMBED_HEIGHT_REQUEST } })
    expect(env.reports.length).toBe(before + 1)
    // 새로 잰 값(건너뛴 높이)이 아니라 이미 보고한 마지막 값을 다시 보낸다 — 부모가 놓친 것은 그 값이다.
    expect(env.reports[env.reports.length - 1]).toBe(env.reports[before - 1])
  })
})
