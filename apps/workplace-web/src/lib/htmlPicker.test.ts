// @vitest-environment jsdom
// WP-1301 — HTML 요소 고르기 공용 모듈. iframe 에 들어가는 판정 글자(HTML_PICKER_CORE)를 그대로 jsdom 에서 돌려 선택자 경로·이름표를 보고,
// 부모 쪽 메시지 검증(보낸 창·토큰·모양)과 칩 글자를 본다. 마우스로 고르기·링크 막기는 실제 브라우저 E2E(wiki-html-embed.spec.ts, @input).
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import {
  HTML_PICKER_CORE,
  HTML_PICKER_MESSAGE,
  htmlPickerEventFromMessage,
  htmlPickerScript,
  type PickedElement,
  pickedLabel,
} from './htmlPicker'

type Core = {
  htmlPickerKind: (el: Element) => string
  htmlPickerPath: (el: Element) => string
  htmlPickerInfo: (el: Element) => PickedElement
}
const core = new Function(`${HTML_PICKER_CORE}; return { htmlPickerKind, htmlPickerPath, htmlPickerInfo }`)() as Core

afterEach(() => {
  document.body.innerHTML = ''
})

describe('선택자 경로(htmlPickerPath)', () => {
  it('같은 태그 형제 순서로 nth-of-type 을 붙여 body 까지 올라간다', () => {
    document.body.innerHTML = '<main><h1>a</h1><p>x</p><p>y</p><section><p>z</p><p id="t2">w</p></section></main>'
    const second = document.querySelectorAll('main > p')[1]
    const path = core.htmlPickerPath(second)
    expect(path).toBe('body:nth-of-type(1) > main:nth-of-type(1) > p:nth-of-type(2)')
    // 경로로 다시 찾으면 같은 요소다 — AI 요청이 고칠 곳을 짚는 데 쓴다.
    expect(document.querySelector(path)).toBe(second)
  })

  it('id 가 있으면 거기서 끊고, 선택자로 쓸 수 없는 id 는 건너뛴다', () => {
    document.body.innerHTML = '<div id="card"><span>a</span><span>b</span></div><div id="1bad"><em>c</em></div>'
    expect(core.htmlPickerPath(document.querySelectorAll('#card span')[1])).toBe('div#card > span:nth-of-type(2)')
    const em = document.querySelector('em')!
    expect(core.htmlPickerPath(em)).toBe('body:nth-of-type(1) > div:nth-of-type(2) > em:nth-of-type(1)')
    expect(document.querySelector(core.htmlPickerPath(em))).toBe(em)
  })
})

describe('SVG 안 요소의 경로', () => {
  it('foreignObject·linearGradient 처럼 대문자가 든 태그는 원래 글자로 적어 다시 찾힌다', () => {
    document.body.innerHTML =
      '<svg><defs><linearGradient><stop offset="0"></stop></linearGradient></defs><foreignObject><div>값</div></foreignObject></svg>'
    const stop = document.querySelector('stop')!
    expect(core.htmlPickerPath(stop)).toContain(' > linearGradient:nth-of-type(1) > stop:nth-of-type(1)')
    const label = document.querySelector('svg div')!
    expect(core.htmlPickerPath(label)).toContain(' > foreignObject:nth-of-type(1) > div:nth-of-type(1)')
    expect(document.querySelector(core.htmlPickerPath(label))).toBe(label)
  })
})

describe('이름표(htmlPickerKind)', () => {
  it('태그로 제목·차트·표·버튼·링크·이미지·목록·입력 칸·글을 가른다', () => {
    document.body.innerHTML = [
      '<h2>제목</h2><canvas></canvas><svg><rect></rect></svg><table><tr><td>1</td></tr></table>',
      '<button>b</button><input type="submit"><a href="#">l</a><img alt=""><ul><li>i</li></ul><input type="text"><p>글</p>',
    ].join('')
    const kind = (sel: string) => core.htmlPickerKind(document.querySelector(sel)!)
    expect(kind('h2')).toBe('제목')
    expect(kind('canvas')).toBe('차트')
    expect(kind('svg')).toBe('차트')
    expect(kind('rect')).toBe('차트 요소')
    expect(kind('table')).toBe('표')
    expect(kind('tr')).toBe('표 행')
    expect(kind('td')).toBe('표 칸')
    expect(kind('button')).toBe('버튼')
    expect(kind('input[type=submit]')).toBe('버튼')
    expect(kind('a')).toBe('링크')
    expect(kind('img')).toBe('이미지')
    expect(kind('ul')).toBe('목록')
    expect(kind('li')).toBe('목록 항목')
    expect(kind('input[type=text]')).toBe('입력 칸')
    expect(kind('p')).toBe('글')
  })

  // 둥근 모서리·그림자는 jsdom 이 계산 값을 내지 않아 여기서는 테두리만 본다(실제 브라우저는 E2E 의 카드 고르기가 본다).
  it('테두리가 있는 묶음은 카드, 아니면 영역', () => {
    document.body.innerHTML =
      '<div id="a" style="border:1px solid #ccc"><b>x</b></div><div id="c"><b>z</b></div><div id="d" style="border:1px solid #ccc"></div>'
    const kind = (id: string) => core.htmlPickerKind(document.getElementById(id)!)
    expect(kind('a')).toBe('카드')
    expect(kind('c')).toBe('영역')
    // 자식이 없는 테두리 상자는 묶음이 아니다.
    expect(kind('d')).toBe('영역')
  })
})

describe('요소 정보(htmlPickerInfo)', () => {
  it('글자는 공백을 줄여 80자, outerHTML 은 300자까지만 싣는다', () => {
    const long = '가'.repeat(400)
    document.body.innerHTML = `<p id="p">  ${long}\n\n 끝 </p>`
    const info = core.htmlPickerInfo(document.getElementById('p')!)
    expect(info.tag).toBe('p')
    expect(info.kind).toBe('글')
    expect(info.path).toBe('p#p')
    expect(info.text).toHaveLength(80)
    expect(info.text.startsWith('가')).toBe(true)
    expect(info.html).toHaveLength(300)
    expect(info.rect).toEqual({ x: 0, y: 0, width: 0, height: 0 })
  })

  it('글자 고치기 화면(WP-1309)의 편집 표지는 사본에서 걷은 뒤 300자로 자른다 — 요소 자신은 그대로이고, 잘린 표지 꼬리도 남지 않는다', () => {
    const long = '나'.repeat(260)
    document.body.innerHTML =
      `<h1 id="h" class="t" data-wp-src="3" data-wp-t="abc" contenteditable="true">제목 <b data-wp-src="4">굵게</b></h1>` +
      `<p id="p" data-wp-new="x1" data-wp-after="s:3">${long}<b data-wp-src="12">끝</b></p>`
    const h = document.getElementById('h')!
    expect(core.htmlPickerInfo(h).html).toBe('<h1 id="h" class="t">제목 <b>굵게</b></h1>')
    expect(h.getAttribute('data-wp-src')).toBe('3')
    // 표지째면 300자를 넘어 끝이 잘린다 — 걷은 뒤 재므로 300자 안에 다 들어온다.
    expect(core.htmlPickerInfo(document.getElementById('p')!).html).toBe(`<p id="p">${long}<b>끝</b></p>`)
  })
})

describe('부모 쪽 메시지 검증(htmlPickerEventFromMessage)', () => {
  const frame = {} as Window
  const other = {} as Window
  const token = 'tok-1'
  const item: PickedElement = { path: 'h1#t', tag: 'h1', kind: '제목', text: '3분기 회고', html: '<h1 id="t">', rect: { x: 1, y: 2, width: 3, height: 4 } }
  const msg = (data: unknown, source: Window | null = frame) => ({ source, data }) as Pick<MessageEvent, 'source' | 'data'>

  it('그 iframe 창이 그 토큰으로 보낸 상태만 받는다', () => {
    expect(htmlPickerEventFromMessage(msg({ type: HTML_PICKER_MESSAGE, token, event: 'state', enabled: true, items: [item] }), frame, token)).toEqual({
      event: 'state',
      enabled: true,
      items: [item],
    })
    expect(htmlPickerEventFromMessage(msg({ type: HTML_PICKER_MESSAGE, token, event: 'ready' }), frame, token)).toEqual({ event: 'ready' })
    expect(htmlPickerEventFromMessage(msg({ type: HTML_PICKER_MESSAGE, token, event: 'escape' }), frame, token)).toEqual({ event: 'escape' })
  })

  it('다른 창·다른 블록(토큰이 틀림)·종류가 다른 메시지는 무시한다', () => {
    const ok = { type: HTML_PICKER_MESSAGE, token, event: 'state', enabled: true, items: [item] }
    expect(htmlPickerEventFromMessage(msg(ok, other), frame, token)).toBeNull()
    expect(htmlPickerEventFromMessage(msg(ok, null), frame, token)).toBeNull()
    expect(htmlPickerEventFromMessage(msg({ ...ok, token: 'tok-2' }), frame, token)).toBeNull()
    expect(htmlPickerEventFromMessage(msg({ ...ok, token: undefined }), frame, token)).toBeNull()
    expect(htmlPickerEventFromMessage(msg({ ...ok, type: 'wp-html-embed-height' }), frame, token)).toBeNull()
    expect(htmlPickerEventFromMessage(msg({ ...ok, event: 'navigate' }), frame, token)).toBeNull()
    expect(htmlPickerEventFromMessage(msg('wp-html-picker'), frame, token)).toBeNull()
    expect(htmlPickerEventFromMessage(msg(ok), null, token)).toBeNull()
  })

  it('꼴이 틀린 상태는 버리고, 고른 목록에서 꼴이 틀린 항목만 뺀다', () => {
    expect(htmlPickerEventFromMessage(msg({ type: HTML_PICKER_MESSAGE, token, event: 'state', enabled: 'yes', items: [] }), frame, token)).toBeNull()
    expect(htmlPickerEventFromMessage(msg({ type: HTML_PICKER_MESSAGE, token, event: 'state', enabled: true, items: 'x' }), frame, token)).toBeNull()
    const bad = [{ ...item, rect: null }, { ...item, path: 1 }, 'x', null]
    expect(htmlPickerEventFromMessage(msg({ type: HTML_PICKER_MESSAGE, token, event: 'state', enabled: true, items: [...bad, item] }), frame, token)).toEqual({
      event: 'state',
      enabled: true,
      items: [item],
    })
  })
})

describe('고르기 스크립트·칩 글자', () => {
  it('스크립트는 그 블록 토큰을 싣고, 판정 글자를 그대로 담는다', () => {
    const script = htmlPickerScript('a"b</script>')
    // 토큰은 JSON 문자열로 들어가고 < 는 풀어 써 스크립트를 끊지 못한다.
    expect(script).toContain('var TOKEN="a\\"b\\u003c/script>"')
    expect(script.match(/<\/script>/g)).toHaveLength(1)
    expect(script).toContain(HTML_PICKER_CORE)
    expect(script.startsWith('<script data-wp-html-picker>')).toBe(true)
  })

  describe('다시 고르기(restore, WP-3478)', () => {
    /** 고를 때 iframe 이 보낸 정보 — 요소가 아직(이제) 없을 수 있어 경로와 HTML 만 바꿔 쓴다. */
    const item = (path: string, html: string, text = ''): PickedElement => ({
      path,
      html,
      text,
      tag: 'p',
      kind: '글',
      rect: { x: 0, y: 0, width: 0, height: 0 },
    })
    const texts = (s?: { items: PickedElement[] }) => s?.items.map((i) => i.text)
    // 스크립트가 창에 건 처리기 — 테스트끼리 창을 함께 써서, 떼지 않으면 앞 테스트의 스크립트가 다음 테스트의 클릭을 먼저 받아 끊는다.
    const listeners: Parameters<typeof window.addEventListener>[] = []
    // jsdom 창은 parent 가 자기 자신이라 iframe 안 스크립트를 그대로 돌리고 보낸 메시지를 엿본다.
    function run(token: string) {
      const post = vi.spyOn(window, 'postMessage').mockImplementation(() => {})
      const add = vi.spyOn(window, 'addEventListener')
      new Function(htmlPickerScript(token).replace(/^<script[^>]*>|<\/script>$/g, ''))()
      listeners.push(...add.mock.calls)
      add.mockRestore()
      const send = (data: object) => window.dispatchEvent(new MessageEvent('message', { source: window, data: { type: HTML_PICKER_MESSAGE, token, ...data } }))
      const states = () => post.mock.calls.map((c) => c[0] as { event: string; items: PickedElement[] }).filter((m) => m.event === 'state')
      return { send, states }
    }
    beforeEach(() => {
      vi.useFakeTimers()
    })
    afterEach(() => {
      for (const args of listeners.splice(0)) window.removeEventListener(...args)
      vi.useRealTimers()
      vi.restoreAllMocks()
    })

    it('고를 때의 경로로 찾아 순서대로 고르고, 경로가 여럿에 맞으면 HTML 이 같은 것을 고른다', () => {
      document.body.innerHTML = '<h1 id="t">회고</h1><p>하나</p><p>둘</p><b id="v">4건</b><b id="v">7건</b>'
      const { send, states } = run('r1')
      send({
        cmd: 'restore',
        items: [item('body:nth-of-type(1) > p:nth-of-type(2)', '<p>둘</p>'), item('h1#t', '<h1 id="t">회고</h1>'), item('b#v', '<b id="v">7건</b>')],
      })
      expect(states()).toHaveLength(1)
      expect(states()[0]).toMatchObject({ enabled: true })
      expect(texts(states()[0])).toEqual(['둘', '회고', '7건'])
    })

    it('순번이 밀려 경로가 옆 문단을 가리키면 HTML 이 같은 문단을 고르고, 그런 문단이 없으면 뺀다', () => {
      // 고를 때는 빈 문단이 하나 있어 「둘」이 세 번째였다 — 새 문서에서 세 번째는 「셋」이다.
      document.body.innerHTML = '<p>하나</p><p>둘</p><p>셋</p>'
      const { send, states } = run('r4')
      send({
        cmd: 'restore',
        items: [
          item('body:nth-of-type(1) > p:nth-of-type(3)', '<p>둘</p>', '둘'),
          item('body:nth-of-type(1) > p:nth-of-type(1)', '<p>없어진 글</p>', '없어진 글'),
        ],
      })
      vi.advanceTimersByTime(2000)
      expect(texts(states().at(-1))).toEqual(['둘'])
      expect(states().at(-1)!.items[0].path).toBe('body:nth-of-type(1) > p:nth-of-type(2)')
    })

    it('폭에 맞춰 다시 그려 속성만 달라진 요소와 id 가 같은 요소는 HTML 이 달라도 고른다', () => {
      document.body.innerHTML = '<svg><rect width="50"></rect></svg><div id="total">9건</div>'
      const { send, states } = run('r5')
      send({
        cmd: 'restore',
        items: [
          item('body:nth-of-type(1) > svg:nth-of-type(1) > rect:nth-of-type(1)', '<rect width="100"></rect>'),
          item('div#total', '<div id="total">4건</div>', '4건'),
        ],
      })
      vi.advanceTimersByTime(2000)
      expect(states().at(-1)!.items.map((i) => i.html)).toEqual(['<rect width="50"></rect>', '<div id="total">9건</div>'])
    })

    it('스크립트가 늦게 그린 요소는 목록에 둔 채 기다렸다 고르고, 끝내 없는 것·틀린 선택자는 뺀다', () => {
      document.body.innerHTML = '<h1 id="t">회고</h1><div id="chart"></div>'
      const { send, states } = run('r2')
      const h1 = item('h1#t', '<h1 id="t">회고</h1>')
      send({ cmd: 'restore', items: [item('div#chart > em:nth-of-type(1)', '<em>막대</em>', '막대'), h1] })
      expect(texts(states().at(-1))).toEqual(['막대', '회고'])
      document.getElementById('chart')!.innerHTML = '<em>막대</em>'
      vi.advanceTimersByTime(2000)
      expect(texts(states().at(-1))).toEqual(['막대', '회고'])
      expect(states()).toHaveLength(2)
      send({ cmd: 'restore', items: [h1, item('>>', '<p>x</p>', 'x'), item('p:nth-of-type(9)', '<p>y</p>', 'y')] })
      vi.advanceTimersByTime(2000)
      expect(texts(states().at(-1))).toEqual(['회고'])
    })

    it('기다리는 사이 하나를 빼거나 Shift+클릭으로 더해도 나머지는 남아 다시 고른다', () => {
      document.body.innerHTML = '<h1 id="t">회고</h1><p id="p">요약</p><div id="chart"></div>'
      const { send, states } = run('r6')
      const late = (n: number, text: string) => item(`div#chart > em:nth-of-type(${n})`, `<em>${text}</em>`, text)
      send({ cmd: 'restore', items: [item('h1#t', '<h1 id="t">회고</h1>'), late(1, '막대'), late(2, '선')] })
      send({ cmd: 'remove', index: 1 })
      expect(texts(states().at(-1))).toEqual(['회고', '선'])
      document.getElementById('p')!.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, shiftKey: true }))
      expect(texts(states().at(-1))).toEqual(['회고', '선', '요약'])
      document.getElementById('chart')!.innerHTML = '<em>막대</em><em>선</em>'
      vi.advanceTimersByTime(2000)
      expect(texts(states().at(-1))).toEqual(['회고', '선', '요약'])
    })

    it('기다리는 사이 찾는 중인 요소를 Shift+클릭하면 겹쳐 담지 않고 뺀다', () => {
      document.body.innerHTML = '<svg><text x="5">매출</text></svg><h1 id="t">회고</h1>'
      const { send, states } = run('r7')
      const text = item('body:nth-of-type(1) > svg:nth-of-type(1) > text:nth-of-type(1)', '<text x="9">매출</text>', '매출')
      send({ cmd: 'restore', items: [text, item('h1#t', '<h1 id="t">회고</h1>')] })
      document.querySelector('text')!.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, shiftKey: true }))
      expect(texts(states().at(-1))).toEqual(['회고'])
      vi.advanceTimersByTime(2000)
      expect(texts(states().at(-1))).toEqual(['회고'])
    })

    it('견줄 글자가 없는 옆 그림과 앞 300자만 같은 옆 항목은 고르지 않는다', () => {
      const long = `<i title="${'가'.repeat(300)}"></i>`
      document.body.innerHTML = `<ul><li><canvas width="5"></canvas></li><li><canvas width="6"></canvas></li></ul><p>${long}나</p><p>${long}다</p>`
      const { send, states } = run('r8')
      const cut = `<p>${long}`.slice(0, 300)
      send({
        cmd: 'restore',
        items: [
          item('body:nth-of-type(1) > ul:nth-of-type(1) > li:nth-of-type(2) > canvas:nth-of-type(1)', '<canvas width="9"></canvas>'),
          item('body:nth-of-type(1) > p:nth-of-type(2)', cut, '나'),
        ],
      })
      vi.advanceTimersByTime(2000)
      expect(texts(states().at(-1))).toEqual(['나'])
    })

    it('경로와 HTML 이 모두 같은 두 요소를 골랐으면 둘 다 다시 고른다', () => {
      document.body.innerHTML = '<b id="v">4건</b><b id="v">4건</b>'
      const { send, states } = run('r9')
      const v = item('b#v', '<b id="v">4건</b>', '4건')
      send({ cmd: 'restore', items: [v, v] })
      expect(texts(states().at(-1))).toEqual(['4건', '4건'])
    })

    it('기다리는 사이 고른 것을 풀면 다시 고르지 않는다', () => {
      document.body.innerHTML = '<div id="chart"></div>'
      const { send, states } = run('r3')
      send({ cmd: 'restore', items: [item('div#chart > em:nth-of-type(1)', '<em>막대</em>')] })
      send({ cmd: 'clear' })
      document.getElementById('chart')!.innerHTML = '<em>막대</em>'
      vi.advanceTimersByTime(2000)
      expect(states()).toHaveLength(1)
      expect(states()[0].items).toEqual([])
    })
  })

  it('칩 글자는 이름표 · 글자 앞부분, 글자가 없으면 이름표만', () => {
    expect(pickedLabel({ kind: '제목', text: '3분기 회고' })).toBe('제목 · 3분기 회고')
    expect(pickedLabel({ kind: '차트', text: '' })).toBe('차트')
    expect(pickedLabel({ kind: '글', text: '가나다라마바사아자차카타파하가나다라' })).toBe('글 · 가나다라마바사아자차카타파하가나…')
  })
})
