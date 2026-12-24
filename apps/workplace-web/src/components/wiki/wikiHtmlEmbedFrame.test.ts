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
    expect(onWindow).toHaveBeenCalledWith(iframe.contentWindow, iframe)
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
 *
 * 브라우저가 실제로 보내는 이벤트만 흉내 낸다:
 * - requestAnimationFrame 은 큐에 쌓고 flush() 가 한 프레임으로 실행한다 — 한 프레임 안의 resize·ResizeObserver·스스로 건 예약은 한 번의 측정으로 묶인다(스크립트의 queued).
 * - 부모는 보고 높이만큼 iframe 을 키운다(applyReports) — innerHeight 가 실제로 바뀔 때만 resize 이벤트가 오고, 문서 크기가 바뀐 때만 ResizeObserver 가 운다.
 *   innerHeight 가 안 바뀐 resize 는 브라우저가 보내지 않으므로 흉내 내지 않는다.
 * - 문서 내용이 바뀌면(contentChanged) 크기가 달라질 때만 ResizeObserver 가 운다.
 */
function runHeightScript(opts: { innerHeight: number; docHeight: (vh: number) => number }) {
  const win = {
    innerHeight: opts.innerHeight,
    handlers: {} as Record<string, (e: unknown) => void>,
    addEventListener(type: string, fn: (e: unknown) => void) {
      this.handlers[type] = fn
    },
    requestAnimationFrame: (fn: () => void) => env.raf.push(fn),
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
    /** 예약된 프레임 콜백 — 스크립트가 requestAnimationFrame 으로 건 것. */
    raf: [] as Array<() => void>,
    /** ResizeObserver 가 마지막으로 본 문서 높이. */
    observed: 0,
    /** 한 프레임 — 쌓인 예약을 한 번에 실행한다(실행 중 새로 건 예약은 다음 프레임). 실행한 개수를 돌려준다. */
    flush() {
      const queue = env.raf.splice(0)
      queue.forEach((fn) => fn())
      return queue.length
    },
    /** 이미지 등 리소스가 로드됐다고 알린다(capture 단계 document load) — 뷰포트와 무관한 내용 변화의 증거. */
    imageLoaded() {
      docHandlers.load?.({})
    },
    /** 문서 내용(docHeight)이 바뀌었다고 알린다 — 크기가 달라졌을 때만 ResizeObserver 가 운다. */
    contentChanged() {
      const h = env.docHeight(win.innerHeight)
      if (h === env.observed) return
      env.observed = h
      roCallbacks.forEach((cb) => cb())
    },
    /** 부모 흉내 — 마지막 보고 높이로 iframe 높이를 바꾼다. 바뀐 경우에만 resize 이벤트(와 크기가 달라졌으면 RO)가 온다. 바꿨는지 돌려준다. */
    applyReports() {
      const vh = reports[reports.length - 1]
      if (vh === undefined || vh === win.innerHeight) return false
      win.innerHeight = vh
      win.handlers.resize?.({})
      env.contentChanged()
      return true
    },
    /** 한 프레임 쓰고 부모가 보고를 반영하는 것을, 더 보고가 안 나오고 예약도 없을 때까지(최대 200회) 되풀이한다. */
    settle() {
      for (let i = 0; i < 200; i++) {
        env.flush()
        const applied = env.applyReports()
        if (!applied && env.raf.length === 0) break
      }
    },
  }
  const docHandlers: Record<string, (e: unknown) => void> = {}
  const doc = {
    documentElement: { getBoundingClientRect: () => ({ height: env.docHeight(win.innerHeight) }) },
    body: { scrollHeight: 0 },
    // 이미지 등 리소스 load 는 버블링하지 않아 스크립트가 capture 로 문서에서 듣는다 — 마지막 등록만 둔다.
    addEventListener(type: string, fn: (e: unknown) => void) {
      docHandlers[type] = fn
    },
  }
  const body = HTML_EMBED_HEIGHT_SCRIPT.replace(/^<script[^>]*>/, '').replace(/<\/script>$/, '')
  new Function('document', 'window', 'parent', 'ResizeObserver', 'requestAnimationFrame', body)(
    doc,
    win,
    parent,
    FakeResizeObserver,
    win.requestAnimationFrame,
  )
  env.observed = env.docHeight(win.innerHeight)
  // 문서가 열린 뒤 첫 프레임 — 스크립트가 처음 재 보고한다.
  env.flush()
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

  it('min-height:100vh + 여백 문서(100vh+16)는 비례 응답 두 칸 뒤 건너뛰고 건너뛴 높이의 시험 보고 1칸에서 멈춘다', () => {
    const env = runHeightScript({ innerHeight: 400, docHeight: (vh) => vh + 16 })
    env.settle()
    // 416(첫 보고) → 432(첫 응답 단계 — 비교할 pr 가 없어 보고, 비 1 기록) → 448 은 성장 16 = 1 × 뷰포트 변화 16 이라 되먹임으로 건너뛰고 스스로 다시 재 시험 보고 1번
    // → 464 는 같은 비라 다시 건너뛰고 시험은 이미 썼으니 그대로 멈춘다.
    expect(env.reports).toEqual([416, 432, 448])
  })

  it('200vh 문서는 첫 응답 단계 뒤 비례 건너뜀과 시험 보고 한 칸에서 멈춘다(800 → 1600 → 시험 3200, 예전엔 6400px 까지)', () => {
    const env = runHeightScript({ innerHeight: 400, docHeight: (vh) => vh * 2 })
    env.settle()
    // 800 → 문서 1600(첫 응답 단계라 보냄, 비 2 기록) → 문서 3200(뷰포트 +800 에 성장 +1600, 같은 비 2)은 되먹임이라 건너뛰고,
    // 건너뛴 높이는 시험 보고를 한 번 받아 3200 이 나간다 — 그 뒤 6400 은 같은 비라 다시 건너뛰고 시험 기회는 없다.
    expect(env.reports).toEqual([800, 1600, 3200])
  })

  it('300vh 문서도 시험 보고 한 칸에서 멈춘다(1200 → 3600 → 시험 10800, 예전엔 20000px 상한까지)', () => {
    const env = runHeightScript({ innerHeight: 400, docHeight: (vh) => vh * 3 })
    env.settle()
    // 1200 → 문서 3600(첫 응답 단계, 비 3 기록) → 문서 10800(같은 비 3)은 건너뛰고 시험 보고 1번으로 나간다 — 그 뒤 32400 은 다시 건너뛰고 시험 없음.
    expect(env.reports).toEqual([1200, 3600, 10800])
  })

  it('첫 보고 뒤 큰 단발 성장(늦게 로드된 이미지·차트, 500 → 1500)은 되먹임으로 막지 않고 보고한다', () => {
    // 첫 응답 단계는 비교할 비(pr)가 없어 무조건 보고한다 — 뷰포트가 같은 측정에서 바뀌었어도 내용 변화일 수 있다.
    let height = 500
    const env = runHeightScript({ innerHeight: 400, docHeight: () => height })
    expect(env.reports).toEqual([500])
    height = 1500
    env.applyReports()
    env.flush()
    expect(env.reports).toEqual([500, 1500])
  })

  it('뷰포트와 무관한 문서가 단계별로 5번 넘게 커져도 모든 성장을 보고한다', () => {
    // 부모가 보고마다 iframe 을 키워 뷰포트(innerHeight)가 바뀌지만 문서는 그와 무관하다 — 뷰포트가 바뀐 프레임에 성장이 겹치지 않으면 되먹임으로 세지 않는다.
    let height = 1000
    const env = runHeightScript({ innerHeight: 400, docHeight: () => height })
    for (let n = 1; n <= 8; n++) {
      height = 1000 + 200 * n
      env.contentChanged()
      env.flush()
      env.applyReports()
      env.flush()
    }
    expect(env.reports).toEqual([1000, 1200, 1400, 1600, 1800, 2000, 2200, 2400, 2600])
  })

  it('시계를 쓰지 않는다 — Date.now 호출 없이 같은 결과', () => {
    const spy = vi.spyOn(Date, 'now')
    const env = runHeightScript({ innerHeight: 400, docHeight: (vh) => vh + 16 })
    env.settle()
    expect(spy).not.toHaveBeenCalled()
    expect(env.reports).toEqual([416, 432, 448])
  })

  it('뷰포트가 안 바뀐 정상 성장은 100번이어도 모두 보고한다', () => {
    let height = 1000
    const env = runHeightScript({ innerHeight: 400, docHeight: () => height })
    for (let i = 1; i < 100; i++) {
      height = 1000 + i * 50
      env.contentChanged()
      env.flush()
      env.applyReports()
      env.flush()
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
    env.contentChanged()
    env.flush()
    expect(env.reports[env.reports.length - 1]).toBe(300)
    const afterShrink = env.reports.length
    expect(afterShrink).toBe(stopped + 1)
    fn = (vh) => vh + 16
    env.settle()
    // 줄어든 뒤라 시험 기회와 비(pr)가 처음 상태로 돌아온다.
    expect(env.reports.length).toBeGreaterThan(afterShrink)
  })

  it('건너뛴 뒤 뷰포트 변화 없이 문서가 커지면 보고하고 시험 기회를 되살리며, 이어지는 되먹임은 시험 보고 한 칸 뒤 다시 건너뛴다', () => {
    const env = runHeightScript({ innerHeight: 400, docHeight: (vh) => vh + 16 })
    env.settle()
    const stopped = env.reports.length
    // 뷰포트(innerHeight)는 그대로 두고 문서만 커진다 — 되먹임이 아니라 내용 변화라 그대로 보고한다.
    env.docHeight = () => 9999
    env.contentChanged()
    env.flush()
    expect(env.reports.length).toBe(stopped + 1)
    expect(env.reports[env.reports.length - 1]).toBe(9999)
    // 다시 문서 높이가 뷰포트를 따라가면 연쇄가 새로 시작한다 — 뷰포트 변화 없는 성장이 pr 를 지웠으니 첫 응답 단계(10015)는 비교할 비가 없어 보고하고,
    // 두 번째(10031)는 앞 비(16/9551)와 달라 보고하며, 세 번째(10047)는 같은 비라 건너뛰는데, 뷰포트 변화 없는 성장(9999)이 시험 기회를 되살렸으니 건너뛴 높이가 시험 보고로 한 번 나가고 멈춘다.
    env.docHeight = (vh) => vh + 16
    env.settle()
    expect(env.reports.slice(stopped)).toEqual([9999, 10015, 10031, 10047])
    env.settle()
    expect(env.reports.length).toBe(stopped + 4)
  })

  it('멈춘 뒤 load 가 같은 높이를 다시 재도 건너뛴 높이를 내보내지 않는다', () => {
    const env = runHeightScript({ innerHeight: 400, docHeight: (vh) => vh + 16 })
    env.settle()
    const stopped = env.reports.length
    // 느린 곳의 늦은 load 같은 계기가 몇 번 와도 건너뛴 높이는 새 정보가 아니다(느린 곳에서 최종 높이가 갈리던 원인).
    env.win.handlers.load({})
    env.flush()
    env.win.handlers.load({})
    env.flush()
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

  it('되먹임 도중에 요청이 끼어도 같은 높이에서 멈춘다', () => {
    const plain = runHeightScript({ innerHeight: 400, docHeight: (vh) => vh * 2 })
    plain.settle()
    const env = runHeightScript({ innerHeight: 400, docHeight: (vh) => vh * 2 })
    // 보고마다 부모가 키운 직후 다시 보내기 요청이 끼어드는 최악 경우 — 요청이 성장 횟수·시험 기회를 가리거나 지우면 더 오래 자란다.
    for (let i = 0; i < 50; i++) {
      const before = env.reports.length
      env.applyReports()
      env.win.handlers.message({ source: env.parent, data: { type: HTML_EMBED_HEIGHT_REQUEST } })
      // 건너뛴 높이를 스스로 다시 재는 예약까지 모두 흘린다.
      for (let k = 0; k < 5; k++) env.flush()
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

  it('프레임마다 +20px 씩 커지는 전환 문서는 마지막 높이까지 정확히 보고한다(길이와 무관)', () => {
    // 문서가 프레임마다 20px 커지고(CSS height 전환·차트), 부모는 보고마다 iframe 을 키워 매 성장이 뷰포트 변화와 겹친다 — 되먹임으로 세어져 보고·건너뛰기가 번갈아 나오다 멈춘다.
    // 마지막 프레임이 건너뛰기에 걸려도 스크립트가 스스로 다시 재 시험 보고로 최종 높이를 낸다(전환이 끝나 이벤트가 더는 없어도).
    for (let frames = 5; frames <= 24; frames++) {
      let height = 1000
      const env = runHeightScript({ innerHeight: 400, docHeight: () => height })
      for (let n = 1; n <= frames; n++) {
        height = 1000 + 20 * n
        env.applyReports()
        env.contentChanged()
        env.flush()
      }
      env.settle()
      expect(env.reports[env.reports.length - 1], `${frames}프레임`).toBe(1000 + 20 * frames)
      expect([...env.reports].sort((a, b) => a - b)).toEqual(env.reports)
    }
  })

  it('이미지가 차례로 로드되는 overflow:hidden 서명(40 → 140 겹침 → 300)은 300 까지 보고한다', () => {
    // 서명 문서 높이는 뷰포트와 무관한 내용 높이다. 첫 이미지로 140 이 되는 같은 때 부모가 iframe 을 키우고, 두 번째 이미지가 300 으로 키운다.
    let content = 40
    const env = runHeightScript({ innerHeight: 40, docHeight: () => content })
    expect(env.reports).toEqual([40])
    content = 140
    env.contentChanged()
    env.flush()
    content = 300
    env.applyReports()
    env.contentChanged()
    env.flush()
    env.settle()
    expect(env.reports[env.reports.length - 1]).toBe(300)
  })

  it('이미지 세 장이 겹쳐 로드되어도(40 → 140 → 300 → 700) 비가 매번 달라 끝까지 보고한다', () => {
    // 성장 폭(dh)과 뷰포트 변화 폭(dv)의 비(160/100, 400/160)가 매번 달라 되먹임이 아니다 — 세 번째 성장(300 → 700)도 건너뛰지 않고 바로 보고한다.
    let content = 40
    const env = runHeightScript({ innerHeight: 40, docHeight: () => content })
    for (const next of [140, 300, 700]) {
      content = next
      env.applyReports()
      env.contentChanged()
      env.flush()
    }
    env.settle()
    expect(env.reports[env.reports.length - 1]).toBe(700)
  })

  it('건너뛴 뒤에는 추가 이벤트 없이도 스크립트가 스스로 예약한 재측정으로 시험 보고를 낸다', () => {
    const env = runHeightScript({ innerHeight: 400, docHeight: (vh) => vh + 16 })
    // 첫 보고와 첫 응답 단계(416·432)까지 부모와 주고받는다.
    for (let i = 0; i < 200 && env.reports.length < 2; i++) {
      env.applyReports()
      env.flush()
    }
    expect(env.reports).toEqual([416, 432])
    // 다음 칸(448)은 앞 비와 같아 건너뛴다 — 보고는 없고, 브라우저가 더 이벤트를 안 보내도 스크립트가 스스로 다음 프레임에 다시 재도록 예약해 둔다.
    env.applyReports()
    env.flush()
    expect(env.reports).toEqual([416, 432])
    expect(env.raf.length).toBe(1)
    // 이벤트(resize·RO·load) 없이 예약된 프레임만 흘리면 건너뛴 높이가 시험 보고로 나간다.
    env.flush()
    expect(env.reports).toEqual([416, 432, 448])
    expect(env.raf.length).toBe(0)
  })

  it('건너뛸 때도 비를 갱신해 허용오차 안에서 서서히 변하는 되먹임(h = vh + 16 + 5√vh)을 따라가 멈춘다', () => {
    // 비(dh/dv)가 단계마다 조금씩(허용 2% 안에서) 줄어드는 비선형 되먹임이다 — 건너뛸 때 직전 비를 새 비로 바꾸지 않으면 건너뛴 단계가 쌓이는 동안 기준이 낡아 허용오차를 벗어나 한 칸을 더 보고한다
    // (변이 「건너뛸 때 pr 갱신 없음」은 [516,646,790,947] 로 한 칸 더 나갔다).
    const env = runHeightScript({ innerHeight: 400, docHeight: (vh) => Math.ceil(vh + 16 + 5 * Math.sqrt(vh)) })
    env.settle()
    expect(env.reports).toEqual([516, 646, 790])
  })

  it('100vh + 늘어나는 내용 30번 변화에서 보고가 변화마다 위에 빈 공간을 쌓지 않는다', () => {
    // 문서 높이 = max(뷰포트, 내용) + 16 — 내용이 100vh 를 넘어 늘어나도 보고가 뷰포트를 키워 다시 되먹임에 걸린다.
    // 변화마다 내용 성장 보고 한 건과, 그 보고가 키운 뷰포트로 이어지는 첫 응답 단계 보고(성장이 pr 를 지워 비교할 비가 없다), 그리고 뷰포트 변화 없는 성장이 되살린 시험 보고가 나간다 —
    // 30번에 56건 실측(변화당 2건 안팎, 예전 규칙은 변화당 1건). 내용이 진짜로 늘고 있으니 보고되는 것이 맞다. 지키려는 성질은 이 건수가 아니라 「마지막 보고가 내용보다 위로 앞서는 폭이 쌓이지 않는다」이다.
    // 건수 상한(70)은 그 보조 안전망이다 — 실측 56 에 14건(25%) 여유를 둔 값으로 변화당 2건(60)을 넘어도 걸리지 않지만, 건너뜀 규칙이 새서 변화마다 보고가 두세 건씩 더 나가면 잡는다.
    let content = 300
    const env = runHeightScript({ innerHeight: 400, docHeight: (vh) => Math.max(vh, content) + 16 })
    env.settle()
    const base = env.reports.length
    const changes = 30
    // 마지막 보고가 현재 내용 높이(+16 여백)보다 위로 얼마나 앞서 나갔는지의 최대 — 보고가 한 칸마다 위에 빈 공간을 쌓지 않는다.
    // 비례 판정이 응답 단계 한두 칸(약 16px 씩)과 시험 보고 한 칸을 더 내보내는 만큼만 남는다(실측 최대 82px) — 건너뜀·시험이 새는 규칙 변경은 이를 넘긴다 — 100px 이하(18px 여유).
    let worstExcess = 0
    for (let n = 1; n <= changes; n++) {
      content = 300 + 50 * n
      env.contentChanged()
      env.settle()
      worstExcess = Math.max(worstExcess, env.reports[env.reports.length - 1] - (content + 16))
    }
    expect(env.reports[env.reports.length - 1]).toBeGreaterThanOrEqual(300 + 50 * changes)
    expect(worstExcess).toBeLessThanOrEqual(100)
    expect(env.reports.length - base).toBeLessThanOrEqual(2 * changes + 10)
  })

  describe('비례 응답 판정(WP-2653) — 되먹임이 아닌 진짜 성장은 겹쳐도 끝까지 보고한다', () => {
    it('(a) 이미지가 차례로 로드되는 overflow:hidden 서명(40 → 140 → 300 → 700 → 1500)은 매 성장이 리사이즈와 겹쳐도 1500 까지 보고한다', () => {
      // 이미지 한 장이 로드될 때마다 앞 보고로 키운 iframe 의 resize 와 같은 프레임에 측정된다 — 성장 폭(dh)과 뷰포트 변화 폭(dv)의 비가 매번 다르므로 되먹임이 아니다.
      let content = 40
      const env = runHeightScript({ innerHeight: 40, docHeight: () => content })
      expect(env.reports).toEqual([40])
      for (const next of [140, 300, 700, 1500]) {
        content = next
        env.applyReports()
        env.contentChanged()
        env.flush()
      }
      env.settle()
      expect(env.reports).toEqual([40, 140, 300, 700, 1500])
    })

    it('(h) 같은 높이 이미지 네 장이 매번 리사이즈와 겹쳐 로드되어 같은 비가 이어져도(40 → 140 → 240 → 340 → 440) 440 까지 보고한다', () => {
      // 높이가 같은 이미지는 성장 폭(100)과 뷰포트 변화 폭(100)의 비가 매번 1 로 같아 비례 판정이 건너뛴다 — 시험 기회를 한 번 쓴 뒤에도
      // 이미지 load 가 있었던 측정이면 시험 기회를 다시 줘 마지막 칸이 잘리지 않는다.
      let content = 40
      const env = runHeightScript({ innerHeight: 40, docHeight: () => content })
      for (const next of [140, 240, 340, 440]) {
        // 앞 보고로 키운 iframe 의 resize 와 다음 이미지 load 가 같은 프레임에 온다. 두 번째 flush 는 건너뛴 높이를 스스로 다시 재는 프레임이다.
        content = next
        env.imageLoaded()
        env.contentChanged()
        env.applyReports()
        env.flush()
        env.flush()
      }
      env.settle()
      // 340 은 시험 보고로 나가고(건너뜀 → 다시 잼), 440 은 같은 비로 건너뛰지만 이미지 load 가 있어 시험 기회를 다시 받아 나간다.
      expect(env.reports).toEqual([40, 140, 240, 340, 440])
    })

    it('(i) 이미지 load 가 없으면 같은 비의 성장은 시험 기회를 한 번만 받는다 — 200vh 처럼 load 없는 되먹임은 이전처럼 한 칸 뒤 멈춘다', () => {
      const env = runHeightScript({ innerHeight: 400, docHeight: (vh) => vh * 2 })
      env.settle()
      expect(env.reports).toEqual([800, 1600, 3200])
    })

    it('(j) 되먹임 문서에서 이미지 load 가 한두 번 있어도 상한까지 끝없이 자라지 않는다(load 마다 시험 한 칸만 더)', () => {
      const env = runHeightScript({ innerHeight: 400, docHeight: (vh) => vh * 2 })
      env.imageLoaded()
      env.settle()
      env.imageLoaded()
      env.settle()
      // load 는 이벤트가 있을 때만 시험 한 칸을 더 줄 뿐, 스스로 이어지지 않는다 — 두 번이면 최대 두 칸(×2 씩)이다.
      expect(env.reports[env.reports.length - 1]).toBeLessThan(20000)
      const settled = env.reports.length
      env.settle()
      expect(env.reports.length).toBe(settled)
    })

    it('(b) 100vh 문서가 멈춘 뒤 차트가 2000 으로 자라고 그 측정이 리사이즈와 겹쳐도 2000 을 보고한다', () => {
      // 문서 높이 = max(뷰포트 + 16, 차트) — 차트가 없을 때는 100vh+16 되먹임이라 건너뜀·시험 보고로 멈춘다.
      let chart = 0
      const height = (vh: number) => Math.max(vh + 16, chart)
      // 먼저 차트 없이 돌려 마지막 보고(시험 보고)가 몇 번째인지 안다 — 판정 규칙이 바뀌어도 「멈추는 마지막 보고」 순간을 같게 겨냥한다.
      const probe = runHeightScript({ innerHeight: 400, docHeight: height })
      probe.settle()
      const stopAt = probe.reports.length
      const env = runHeightScript({ innerHeight: 400, docHeight: height })
      for (let i = 0; i < 200 && env.reports.length < stopAt; i++) {
        env.applyReports()
        env.flush()
      }
      // 마지막 보고를 받은 부모의 리사이즈와 같은 프레임에 차트가 2000 으로 자란다(이미 시험 기회를 쓴 뒤).
      chart = 2000
      env.applyReports()
      env.contentChanged()
      env.flush()
      env.settle()
      expect(env.reports).toContain(2000)
      expect(Math.max(...env.reports)).toBeLessThan(HTML_EMBED_MAX_HEIGHT)
    })

    /**
     * 프레임 단위로 부모의 반영 지연(lag 프레임)을 흉내 낸다 — 매 프레임: 내용 변화(content) → 지연이 지난 보고를 iframe 높이로 반영(innerHeight 가 바뀔 때만 resize) → 측정(rAF) → 레이아웃 뒤 ResizeObserver 알림(다음 프레임 예약).
     * extra 프레임은 내용 변화 없이 더 흘려 보고가 멈추게 한다.
     */
    function runFrames(env: ReturnType<typeof runHeightScript>, frames: number, lag: number, content: (frame: number) => void, extra = 60) {
      const pending: Array<{ at: number; height: number }> = []
      let seen = env.reports.length
      for (let f = 0; f < frames + extra; f++) {
        if (f < frames) content(f)
        let applied: number | null = null
        while (pending.length && pending[0].at <= f) applied = pending.shift()!.height
        if (applied !== null && applied !== env.win.innerHeight) {
          env.win.innerHeight = applied
          env.win.handlers.resize?.({})
        }
        env.flush()
        env.contentChanged()
        for (; seen < env.reports.length; seen++) pending.push({ at: f + lag, height: env.reports[seen] })
      }
    }

    it('(e) 수렴하는 되먹임(60vh 헤더 + 1000px 내용)은 막지 않아 수렴값 근처까지 보고한다', () => {
      // h = 0.6·vh + 1000 처럼 뷰포트 배수(g)가 1 미만이면 스스로 c/(1-g)=2500 에 수렴한다 — 끝없이 커지지 않으니 건너뛰면 안 된다(건너뛰면 3칸에서 멈춰 아래가 잘렸다).
      // [배수, 고정 높이, 수렴값] — 50vh + 600px, 80vh + 200px 도 같은 꼴.
      for (const [g, c, fixed] of [[0.6, 1000, 2500], [0.5, 600, 1200], [0.8, 200, 1000]]) {
        const env = runHeightScript({ innerHeight: 400, docHeight: (vh) => Math.ceil(g * vh + c) })
        env.settle()
        const last = env.reports[env.reports.length - 1]
        // 마지막 보고가 그 높이에서의 문서보다 작게 잘리지 않고(몇 px 이내), 수렴값을 넘어 자라지도 않는다.
        expect(env.docHeight(last) - last, `g=${g}`).toBeLessThanOrEqual(8)
        expect(last).toBeLessThanOrEqual(fixed + 8)
      }
    })

    it('(f) 차트가 13프레임에 걸쳐 2000 까지 자라고 부모 반영이 2프레임 걸려도 마지막 보고가 최종 문서 높이에 닿는다', () => {
      // 100vh 문서가 먼저 멈추며 시험 기회를 쓴 뒤라도, 뷰포트 변화 없는 성장이 시험 기회를 되살려 같은 속도로 자라는 차트의 마지막 칸이 나간다.
      let chart = 0
      const env = runHeightScript({ innerHeight: 400, docHeight: (vh) => Math.max(vh, chart) + 16 })
      env.settle()
      runFrames(env, 13, 2, (f) => {
        chart = Math.round((2000 * (f + 1)) / 13)
        env.docHeight = (vh) => Math.max(vh, chart) + 16
      })
      expect(env.reports[env.reports.length - 1]).toBeGreaterThanOrEqual(2016)
      expect(Math.max(...env.reports)).toBeLessThan(HTML_EMBED_MAX_HEIGHT)
    })

    it('(g) 닫지 않고 300px 선형 펼침을 두 번(사이에 10프레임 쉼) 해도 1100 까지 보고한다(부모 반영 1프레임)', () => {
      // 첫 펼침 끝(800)이 건너뜀 뒤 시험 보고로 시험 기회를 쓴다 — 두 번째 펼침의 끝(1100)도 같은 시험으로 나가려면 그 사이 성장이 기회를 되살려야 한다.
      // 첫 펼침(5프레임, 500 → 800) 뒤 10프레임 쉬었다가 두 번째 펼침(5프레임, 800 → 1100)이 온다.
      let content = 500
      const env = runHeightScript({ innerHeight: 500, docHeight: () => content })
      runFrames(env, 20, 1, (f) => {
        if (f < 5) content = 500 + 60 * (f + 1)
        else if (f >= 15) content = 800 + 60 * (f - 14)
      })
      expect(env.reports[env.reports.length - 1]).toBe(1100)
    })

    it('(c) 프레임당 일정 px 로 커지는 선형 전환과 점점 빨라지는 전환은 5~24프레임 모두 최종 높이로 끝난다', () => {
      // 한 가지 이벤트 순서에서 성립한다 — 보고마다 뷰포트가 바뀌어 매 성장이 리사이즈와 겹치는 순서(applyReports → contentChanged → flush).
      // 프레임 건너 한 번씩 변화하는 순서(부모 리사이즈가 내용 변화보다 한 프레임 앞서 오는 순서)에서는 정확히 같은 비의 건너뜀이 시험 보고 한 번으로만 구제되어
      // 한 번의 성장 안에서 마지막 높이가 모자랄 수 있다(알려진 한계 — 스크립트 설명 주석).
      const growth: Array<(n: number) => number> = [
        (n) => 20 * n,
        (n) => 7 * n,
        (n) => 50 * n,
        (n) => 10 * n * n, // 가속 — 프레임마다 성장 폭이 20px 씩 늘어난다
        (n) => 3 * n * n * n, // 더 가파른 가속
      ]
      for (const [idx, grow] of growth.entries()) {
        for (let frames = 5; frames <= 24; frames++) {
          let height = 1000
          const env = runHeightScript({ innerHeight: 400, docHeight: () => height })
          for (let n = 1; n <= frames; n++) {
            height = 1000 + grow(n)
            env.applyReports()
            env.contentChanged()
            env.flush()
          }
          env.settle()
          expect(env.reports[env.reports.length - 1], `곡선 ${idx} ${frames}프레임`).toBe(1000 + grow(frames))
        }
      }
    })
  })
})
