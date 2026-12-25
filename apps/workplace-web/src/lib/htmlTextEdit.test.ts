// @vitest-environment jsdom
// WP-1309 — HTML 글자 고치기 공용 모듈(iframe 쪽). iframe 에 들어가는 지문 계산(HTML_TEXT_EDIT_CORE)이 부모 계산과 같은 값을 내는지,
// 부모의 메시지 검증(보낸 창·토큰·꼴)과 스크립트 글자(토큰이 </script> 로 끊지 못함)를 본다. AI 에 보낼 HTML 의 편집 표지 걷기는 htmlPicker.test.
// 실제 클릭 편집·서식 도구·붙여넣기는 E2E(wiki-html-document.spec.ts·wiki-html-embed.spec.ts, @input).
import { describe, expect, it, vi } from 'vitest'

import {
  HTML_TEXT_EDIT_CORE,
  HTML_TEXT_EDIT_MESSAGE,
  htmlTextEditEventFromMessage,
  htmlTextEditScript,
} from './htmlTextEdit'
import { htmlTextSignature } from './htmlTextEditSource'

const frameSig = new Function(`${HTML_TEXT_EDIT_CORE}; return wpSig`)() as (text: string) => string

describe('글자 지문', () => {
  it('iframe 계산(wpSig)과 부모 계산(htmlTextSignature)이 같은 값을 낸다 — 공백은 하나로 줄이고 앞뒤를 걷는다', () => {
    for (const text of ['', '3분기 회고', '  출시\n\t 4건 ', 'emoji 😀 + &amp;', 'a b', 'x'.repeat(5000)]) {
      expect(frameSig(text)).toBe(htmlTextSignature(text))
    }
    expect(htmlTextSignature(' a  b ')).toBe(htmlTextSignature('a b'))
    expect(htmlTextSignature('4건')).not.toBe(htmlTextSignature('5건'))
  })
})

interface Box {
  left: number
  top: number
  right: number
  bottom: number
}
type BarPos = { side: string; left: number; top: number }
const frameBar = new Function(`${HTML_TEXT_EDIT_CORE}; return { pos: wpBarPos, fits: wpBarFits }`)() as {
  pos: (t: Box, c: Box, w: number, h: number, vw: number, vh: number, cost?: (r: Box) => number) => BarPos
  fits: (l: number, t: number, c: Box, w: number, h: number, vw: number, vh: number) => boolean
}

describe('서식 도구 자리(wpBarPos)', () => {
  const box = (left: number, top: number, w: number, h: number): Box => ({ left, top, right: left + w, bottom: top + h })
  const hit = (a: Box, b: Box) => a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom
  /** 남의 글자 상자들 — 후보가 가리는 넓이(iframe 의 elementFromPoint 재기 대신). */
  const coverOf = (texts: Box[]) => (r: Box) =>
    texts.reduce((sum, b) => sum + Math.max(0, Math.min(r.right, b.right) - Math.max(r.left, b.left)) * Math.max(0, Math.min(r.bottom, b.bottom) - Math.max(r.top, b.top)), 0)
  const W = 200
  const H = 32

  it('위에 가릴 글자가 없으면 요소 위(8px 띄움)에 둔다', () => {
    const t = box(40, 200, 300, 24)
    expect(frameBar.pos(t, box(40, 200, 80, 24), W, H, 800, 600, coverOf([]))).toEqual({ side: 'above', left: 40, top: 200 - H - 8 })
  })

  it('카드 값 바로 위 이름표를 가리면 글자 오른쪽으로 옮긴다 — 고치는 글자·이름표 어느 것과도 겹치지 않는다', () => {
    const label = box(40, 180, 30, 18)
    const value = box(40, 200, 300, 24)
    const text = box(40, 200, 30, 24)
    const p = frameBar.pos(value, text, W, H, 800, 600, coverOf([label]))
    expect(p.side).toBe('right')
    const bar = box(p.left, p.top, W, H)
    expect(hit(bar, text)).toBe(false)
    expect(hit(bar, label)).toBe(false)
  })

  it('오른쪽에 자리가 없으면 아래로, 맨 위라 위에 자리가 없으면 오른쪽·아래로 간다', () => {
    // 글자가 창 오른쪽 끝까지 — 위는 이름표를 가리고 오른쪽은 창 밖이라 아래.
    const label = box(40, 180, 30, 18)
    expect(frameBar.pos(box(40, 200, 740, 24), box(40, 200, 740, 24), W, H, 800, 600, coverOf([label])).side).toBe('below')
    // 맨 위 제목 — 위는 창 밖.
    expect(frameBar.pos(box(8, 10, 784, 40), box(8, 10, 200, 40), W, H, 800, 600, coverOf([])).side).toBe('right')
    expect(frameBar.pos(box(8, 10, 784, 40), box(8, 10, 784, 40), W, H, 800, 600, coverOf([])).side).toBe('below')
  })

  it('모든 자리가 무언가를 가리면 가장 덜 가리는 자리를 고른다', () => {
    const t = box(40, 200, 300, 24)
    const c = box(40, 200, 30, 24)
    // 위는 크게, 오른쪽은 조금, 아래는 크게 가린다.
    const p = frameBar.pos(t, c, W, H, 800, 600, coverOf([box(0, 150, 800, 45), box(90, 215, 20, 4), box(0, 232, 800, 40)]))
    expect(p.side).toBe('right')
  })

  it('창보다 큰 요소라 어디에도 안 들면 창 안에 붙여 둔다(창 밖으로 나가지 않는다)', () => {
    const t = box(8, -100, 784, 900)
    const p = frameBar.pos(t, t, W, H, 800, 600, coverOf([]))
    expect(p.side).toBe('pinned')
    expect(p.top).toBeGreaterThanOrEqual(4)
    expect(p.left).toBeGreaterThanOrEqual(4)
    expect(p.left + W).toBeLessThanOrEqual(796)
  })

  it('기억한 자리는 창 안이고 고치는 글자와 안 겹칠 때만 그대로 쓴다 — 글자가 늘어 도구에 닿으면 다시 고른다', () => {
    expect(frameBar.fits(100, 100, box(40, 200, 30, 24), W, H, 800, 600)).toBe(true)
    expect(frameBar.fits(100, 190, box(40, 200, 80, 24), W, H, 800, 600)).toBe(false)
    expect(frameBar.fits(700, 100, box(40, 200, 30, 24), W, H, 800, 600)).toBe(false)
    expect(frameBar.fits(100, 1, box(40, 200, 30, 24), W, H, 800, 600)).toBe(false)
  })
})

describe('메시지 검증(htmlTextEditEventFromMessage)', () => {
  const frame = {} as Window
  const other = {} as Window
  const msg = (data: Record<string, unknown>, source: Window = frame) => ({
    source,
    data: { type: HTML_TEXT_EDIT_MESSAGE, token: 't1', ...data },
  })

  it('보낸 창·토큰·종류가 맞을 때만 받는다', () => {
    expect(htmlTextEditEventFromMessage(msg({ event: 'ready' }), frame, 't1')).toEqual({ event: 'ready' })
    expect(htmlTextEditEventFromMessage(msg({ event: 'ready' }, other), frame, 't1')).toBeNull()
    expect(htmlTextEditEventFromMessage(msg({ event: 'ready' }), frame, 't2')).toBeNull()
    expect(htmlTextEditEventFromMessage({ source: frame, data: { type: 'wp-html-picker', token: 't1', event: 'ready' } }, frame, 't1')).toBeNull()
  })

  it.each(['leave', 'rewritten'])('문서가 바뀐다는 알림(%s)을 받는다(WP-3505)', (event) => {
    expect(htmlTextEditEventFromMessage(msg({ event }), frame, 't1')).toEqual({ event })
  })

  it('고친 목록은 꼴이 맞는 것만 — ref 는 s:번호·n:id, after·cls 는 글자일 때만 싣는다', () => {
    const got = htmlTextEditEventFromMessage(
      msg({
        event: 'edits',
        items: [
          { ref: 's:3', html: '<b>a</b>' },
          { ref: 'n:ab1', after: 's:3', cls: 'lead', html: 'b' },
          { ref: 'n:ab2', after: 'n:ab1', html: 'c', cls: undefined },
          { ref: 'x:1', html: 'bad' },
          { ref: 's:4', html: 5 },
          { ref: 'n:ab3', after: 'javascript:1', html: 'bad' },
        ],
      }),
      frame,
      't1',
    )
    expect(got).toEqual({
      event: 'edits',
      items: [
        { ref: 's:3', html: '<b>a</b>' },
        { ref: 'n:ab1', after: 's:3', cls: 'lead', html: 'b' },
        { ref: 'n:ab2', after: 'n:ab1', html: 'c' },
      ],
    })
  })

  // WP-3505 — 부모는 이 표지가 있는 것만 flush 의 답으로 친다.
  it('flushed 는 양의 정수(답한 flush 의 번호)일 때만 싣는다', () => {
    const items = [{ ref: 's:1', html: 'a' }]
    expect(htmlTextEditEventFromMessage(msg({ event: 'edits', items, flushed: 3 }), frame, 't1')).toEqual({ event: 'edits', items, flushed: 3 })
    for (const flushed of [true, '3', 0, -1, 1.5, Number.NaN]) {
      expect(htmlTextEditEventFromMessage(msg({ event: 'edits', items, flushed }), frame, 't1')).toStrictEqual({ event: 'edits', items })
    }
  })

  it('붙여넣기는 html·text 가 글자일 때만', () => {
    expect(htmlTextEditEventFromMessage(msg({ event: 'paste', html: '<b>x</b>', text: 'x' }), frame, 't1')).toEqual({
      event: 'paste',
      html: '<b>x</b>',
      text: 'x',
    })
    expect(htmlTextEditEventFromMessage(msg({ event: 'paste', html: null, text: 'x' }), frame, 't1')).toBeNull()
  })
})

describe('스크립트 글자(htmlTextEditScript)', () => {
  /** script 태그를 벗긴 본문. */
  const scriptBody = (token = 'tok') => htmlTextEditScript(token).replace(/^<script[^>]*>/, '').replace(/<\/script>$/, '')

  /** 스크립트를 이 문서에서 돌린다 — 돌려준 함수로 그것이 건 창·문서 처리기를 떼어, 다음 테스트의 스크립트가 누름을 가로채이지 않게 한다. */
  const runScript = (body: string) => {
    const onWindow = vi.spyOn(window, 'addEventListener')
    const onDocument = vi.spyOn(document, 'addEventListener')
    new Function(body)()
    const added = [
      ...onWindow.mock.calls.map((args) => [window, args] as const),
      ...onDocument.mock.calls.map((args) => [document, args] as const),
    ]
    onWindow.mockRestore()
    onDocument.mockRestore()
    return () => added.forEach(([target, [type, listener, options]]) => target.removeEventListener(type, listener, options))
  }

  it('토큰이 </script> 를 담아도 스크립트를 끊지 못한다', () => {
    const script = htmlTextEditScript('</script><script>alert(1)</script>')
    expect(script.match(/<\/script>/g)).toHaveLength(1)
    expect(script.endsWith('</script>')).toBe(true)
  })

  it('스크립트 본문이 문법상 올바르다(iframe 에서 바로 실행된다)', () => {
    expect(() => new Function(scriptBody())).not.toThrow()
  })

  it('문서가 다른 화면으로 떠날 때(pagehide) 알린다(WP-3505)', () => {
    const post = vi.spyOn(window, 'postMessage').mockImplementation(() => undefined)
    const stop = runScript(scriptBody())
    try {
      const left = () => post.mock.calls.filter(([m]) => (m as { event?: string }).event === 'leave')
      expect(left()).toHaveLength(0)
      window.dispatchEvent(new Event('pagehide'))
      expect(left()).toHaveLength(1)
    } finally {
      stop()
      post.mockRestore()
    }
  })

  // document.open·write 는 pagehide 를 내지 않는다.
  it('문서가 통째로 다시 쓰이면(뿌리 요소가 떨어짐) 한 번 알린다(WP-3505)', async () => {
    const post = vi.spyOn(window, 'postMessage').mockImplementation(() => undefined)
    // 앞 테스트가 돌린 스크립트의 관찰은 떼지 못한다 — 토큰으로 가린다.
    const stop = runScript(scriptBody('rewrite'))
    const root = document.documentElement
    try {
      const left = () => post.mock.calls.filter(([m]) => (m as { event?: string }).event === 'rewritten' && (m as { token?: string }).token === 'rewrite')
      root.remove()
      await Promise.resolve()
      expect(left()).toHaveLength(1)
      document.append(root)
      await Promise.resolve()
      expect(left()).toHaveLength(1)
    } finally {
      if (!root.isConnected) document.append(root)
      stop()
      post.mockRestore()
    }
  })

  // WP-3505 — iframe 이 입력을 쥐고 있으면 화면을 떠날 때 받을 길이 없다. 바로 넘기고, 모으기는 부모(useHtmlTextEdit)가 맡는다.
  it('입력마다 기다리지 않고 바로 보낸다', () => {
    vi.useFakeTimers()
    // 이 창이 iframe 이자 부모다 — 보낸 메시지를 여기서 모은다.
    const post = vi.spyOn(window, 'postMessage').mockImplementation(() => undefined)
    // 표시(점선·서식 도구)는 jsdom 이 자리를 재지 못해 그리지 않는다.
    const raf = vi.spyOn(window, 'requestAnimationFrame').mockReturnValue(0)
    let stop = () => {}
    try {
      document.body.innerHTML = `<p data-wp-src="1" data-wp-t="${htmlTextSignature('회의')}">회의</p>`
      stop = runScript(scriptBody())
      const p = document.querySelector('p')!
      const sent = () =>
        post.mock.calls.map(([m]) => m as { event: string; items?: { html: string }[] }).filter((m) => m.event === 'edits').map((m) => m.items?.[0]?.html)
      const input = (text: string) => {
        p.textContent = text
        p.dispatchEvent(new Event('input', { bubbles: true }))
      }
      p.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true }))
      expect(sent()).toEqual([])
      // 타이머를 한 번도 진행하지 않는다.
      input('회의 1')
      input('회의 12')
      input('회의 123')
      expect(sent()).toEqual(['회의 1', '회의 12', '회의 123'])
    } finally {
      stop()
      vi.useRealTimers()
      post.mockRestore()
      raf.mockRestore()
      document.body.innerHTML = ''
    }
  })

  // WP-3505 — 부모가 「iframe 에 남은 것이 없다」를 알 수 있는 것은 flush 에 답한 메시지뿐이다.
  it('flush 에는 남은 것이 없어도 받은 번호를 flushed 로 달아 답하고, 보통 입력에는 달지 않는다', () => {
    const post = vi.spyOn(window, 'postMessage').mockImplementation(() => undefined)
    const raf = vi.spyOn(window, 'requestAnimationFrame').mockReturnValue(0)
    let stop = () => {}
    try {
      document.body.innerHTML = `<p data-wp-src="1" data-wp-t="${htmlTextSignature('회의')}">회의</p>`
      stop = runScript(scriptBody())
      const sent = () => post.mock.calls.map(([m]) => m as { event: string; flushed?: unknown }).filter((m) => m.event === 'edits')
      const p = document.querySelector('p')!
      p.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true }))
      p.textContent = '회의록'
      p.dispatchEvent(new Event('input', { bubbles: true }))
      expect(sent()).toHaveLength(1)
      expect(sent()[0]).not.toHaveProperty('flushed')
      window.dispatchEvent(new MessageEvent('message', { source: window.parent, data: { type: HTML_TEXT_EDIT_MESSAGE, token: 'tok', cmd: 'flush', id: 7 } }))
      expect(sent()).toHaveLength(2)
      expect(sent()[1]).toMatchObject({ items: [], flushed: 7 })
    } finally {
      stop()
      post.mockRestore()
      raf.mockRestore()
      document.body.innerHTML = ''
    }
  })
})
