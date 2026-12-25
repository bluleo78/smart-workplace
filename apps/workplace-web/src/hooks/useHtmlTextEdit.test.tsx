// WP-3505 — 글자 고치기 부모 훅의 모으기: iframe 은 입력마다 바로 보내고, onChange 로 알리는 박자(첫 입력 바로·300ms 쉼·최대 1초)는 훅이 맡는다.
import { act, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'

import { HTML_TEXT_EDIT_MESSAGE } from '@/lib/htmlTextEdit'
import type { HtmlTextEdit } from '@/lib/htmlTextEditSource'

import { HTML_TEXT_EDIT_FLUSH_GIVE_UP_MS as GIVE_UP_MS, HTML_TEXT_EDIT_FLUSH_TIMEOUT_MS, type HtmlTextEditFlush, useHtmlTextEdit } from './useHtmlTextEdit'

beforeEach(() => {
  vi.useFakeTimers()
})

afterEach(() => {
  vi.useRealTimers()
  document.body.innerHTML = ''
})

/** 훅을 띄우고 iframe 창을 붙인다 — type 은 그 창의 스크립트가 보낸 것처럼 h1 의 지금 글자를 알리고 ms 만큼 시간을 보낸다. */
function setup() {
  const onChange = vi.fn<(edits: HtmlTextEdit[]) => void>()
  const view = renderHook(() => useHtmlTextEdit({ onChange }))
  /** 훅이 iframe 창들에 보낸 명령(보낸 순서). */
  const commands: { frame: Window; cmd: string; id?: number }[] = []
  const newFrame = () => {
    const win = document.body.appendChild(document.createElement('iframe')).contentWindow!
    win.postMessage = ((message: { cmd: string; id?: number }) => {
      commands.push({ frame: win, cmd: message.cmd, id: message.id })
    }) as Window['postMessage']
    return win
  }
  let frame = newFrame()
  let detach = view.result.current.attach(frame)
  const send = (data: Record<string, unknown>) => {
    act(() => {
      window.dispatchEvent(
        new MessageEvent('message', { source: frame, data: { type: HTML_TEXT_EDIT_MESSAGE, token: view.result.current.token, ...data } }),
      )
    })
  }
  const type = (html: string, ms = 0, ref = 's:1') => {
    send({ event: 'edits', items: [{ ref, html }] })
    advance(ms)
  }
  /** 지금까지 보낸 flush 의 번호(다시 보낸 것 포함). */
  const flushIds = () => commands.filter((c) => c.cmd === 'flush').map((c) => c.id!)
  /** 지금 창이 flush 에 답한다 — 기본은 마지막에 받은 번호에, 남은 것이 없는 빈 목록으로. */
  const answer = (id = flushIds().at(-1)!, items: HtmlTextEdit[] = []) => send({ event: 'edits', items, flushed: id })
  /** iframe 이 새 창으로 다시 뜬 것처럼 옮겨 붙인다. */
  const reattach = () => {
    detach()
    frame = newFrame()
    detach = view.result.current.attach(frame)
  }
  /** flush 를 부르고 결과를 담아 둔다. */
  const flush = () => {
    const got: { value?: HtmlTextEditFlush } = {}
    act(() => {
      void view.result.current.flush().then((value) => (got.value = value))
    })
    return got
  }
  /** 지금까지 알린 글자들. */
  const told = () => onChange.mock.calls.map(([edits]) => edits[0].html)
  /** 지금 창의 iframe 이 load 된 것처럼 알린다. */
  const loaded = (win = frame) => act(() => view.result.current.frameLoaded(win))
  return { ...view, type, told, onChange, send, answer, reattach, flush, flushIds, loaded }
}

const advance = (ms: number) => act(() => void vi.advanceTimersByTime(ms))
/** 시간을 보내며 풀린 약속까지 처리한다. */
const settle = (ms = 0) => act(async () => void (await vi.advanceTimersByTimeAsync(ms)))

test('첫 입력은 바로, 뒤 입력은 300ms 쉰 뒤 한 번 알린다', () => {
  const { type, told } = setup()
  type('가', 100)
  expect(told()).toEqual(['가'])
  type('가나', 100)
  type('가나다', 299)
  expect(told()).toEqual(['가'])
  advance(1)
  expect(told()).toEqual(['가', '가나다'])
  // 충분히 쉰 뒤의 입력은 다시 새 묶음의 첫 입력이다.
  advance(301)
  type('라')
  expect(told()).toEqual(['가', '가나다', '라'])
})

test('쉬지 않고 이어지면 1초마다 알린다', () => {
  const { type, told } = setup()
  for (let i = 0; i < 10; i++) type(`글 ${i}`, 100)
  // 첫 알림(0ms) 뒤 1000ms 가 되는 때 두 번째 알림이 온다.
  expect(told()).toEqual(['글 0', '글 9'])
  for (let i = 10; i < 25; i++) type(`글 ${i}`, 100)
  expect(told()).toEqual(['글 0', '글 9', '글 19'])
})

test('emitPending 은 미룬 것을 바로 한 번만 알리고, reset 뒤에는 알리지 않는다', () => {
  const { type, told, result } = setup()
  type('가', 100)
  type('가나')
  act(() => result.current.emitPending())
  act(() => result.current.emitPending())
  expect(told()).toEqual(['가', '가나'])
  advance(2000)
  expect(told()).toEqual(['가', '가나'])
  type('다', 100)
  type('다라')
  act(() => result.current.reset())
  advance(2000)
  expect(told()).toEqual(['가', '가나', '다'])
})

test('멈출 때(고르기·AI)는 미룬 것을 바로 알리고, 답 없는 flush 는 complete false 로 그때까지 받은 것을 돌려준다(WP-3505)', async () => {
  const { type, told, result } = setup()
  type('가', 100)
  type('가나')
  act(() => result.current.setPaused(true))
  expect(told()).toEqual(['가', '가나'])
  type('가나다')
  let flushed: HtmlTextEditFlush | undefined
  act(() => {
    void result.current.flush().then((value) => (flushed = value))
  })
  // iframe 이 답하지 않는다 — 시간 초과보다 모으기(300ms)가 먼저라, 답이 오기 전에도 알린다.
  await settle(HTML_TEXT_EDIT_FLUSH_TIMEOUT_MS)
  expect(told()).toEqual(['가', '가나', '가나다'])
  // 타이머가 이미 와 있는 답보다 먼저 울릴 수 있어 조금 더 기다린다.
  expect(flushed).toBeUndefined()
  await settle(100)
  expect(flushed).toEqual({ edits: [{ ref: 's:1', html: '가나다' }], complete: false })
})

test('flush 뒤 온 보통 입력은 답으로 치지 않고 flushed 답에서 풀린다(WP-3505)', async () => {
  const { type, answer, flush } = setup()
  const got = flush()
  type('가')
  type('나', 0, 's:2')
  await settle()
  expect(got.value).toBeUndefined()
  answer()
  await settle()
  expect(got.value).toEqual({
    edits: [
      { ref: 's:1', html: '가' },
      { ref: 's:2', html: '나' },
    ],
    complete: true,
  })
})

test('시간 초과한 flush 의 늦은 답은 새 flush 를 풀지 않지만 그 edits 는 받는다(WP-3505)', async () => {
  const { send, answer, flush, flushIds } = setup()
  send({ event: 'ready' })
  const first = flush()
  await settle(GIVE_UP_MS)
  expect(first.value?.complete).toBe(false)
  const second = flush()
  answer(flushIds()[0], [{ ref: 's:1', html: '늦은 글' }])
  await settle()
  expect(second.value).toBeUndefined()
  answer()
  await settle()
  expect(second.value).toEqual({ edits: [{ ref: 's:1', html: '늦은 글' }], complete: true })
})

test('시간 초과한 flush 는 기다리는 것이 아니라 뒤 입력은 다시 모아서 알린다(WP-3505)', async () => {
  const { type, told, flush } = setup()
  flush()
  await settle(GIVE_UP_MS)
  type('가', 100)
  type('가나', 100)
  expect(told()).toEqual(['가'])
})

// 문서를 읽기 전에 보낸 flush 는 받을 스크립트가 없어 iframe 에 닿지 않는다.
test('기다리는 중에 문서가 뜨면(ready) 같은 번호로 다시 보내 그 답으로 풀린다(WP-3505)', async () => {
  const { send, answer, flush, flushIds } = setup()
  const got = flush()
  const [id] = flushIds()
  send({ event: 'ready' })
  expect(flushIds()).toEqual([id, id])
  answer(id)
  await settle()
  expect(got.value?.complete).toBe(true)
})

test('다시 보낸 flush 에도 답이 없어 시간 초과하면, 새 flush 는 자기 답으로 풀린다(WP-3505)', async () => {
  const { send, answer, flush, flushIds } = setup()
  const first = flush()
  send({ event: 'ready' })
  await settle(GIVE_UP_MS)
  expect(first.value?.complete).toBe(false)
  // 끝난 것은 다시 보내지 않는다.
  send({ event: 'ready' })
  expect(flushIds()).toHaveLength(2)
  const next = flush()
  answer()
  await settle()
  expect(next.value?.complete).toBe(true)
})

test('답이 아예 오지 않은 flush 뒤의 새 flush 도 자기 답으로 풀린다(WP-3505)', async () => {
  const { send, answer, flush } = setup()
  send({ event: 'ready' })
  const lost = flush()
  await settle(GIVE_UP_MS)
  expect(lost.value?.complete).toBe(false)
  const next = flush()
  answer()
  await settle()
  expect(next.value?.complete).toBe(true)
})

test.each([
  ['메시지를 받은 적 있는 창이면 complete false', true],
  ['아무 메시지도 받기 전이면 complete true', false],
])('reset 하면 기다리던 flush 가 비우기 전 목록으로 바로 풀린다 — %s(WP-3505)', async (_, heard) => {
  const { type, flush, result } = setup()
  if (heard) type('받은 글자')
  const waiting = flush()
  act(() => result.current.reset())
  await settle()
  expect(waiting.value).toEqual({ edits: heard ? [{ ref: 's:1', html: '받은 글자' }] : [], complete: !heard })
})

test('옛 창에 보낸 flush 는 새 창에 다시 보내지 않는다(WP-3505)', async () => {
  const { send, reattach, flush, flushIds } = setup()
  send({ event: 'ready' })
  const pending = flush()
  reattach()
  send({ event: 'ready' })
  expect(flushIds()).toHaveLength(1)
  await settle(GIVE_UP_MS)
  expect(pending.value?.complete).toBe(false)
})

// 글자 고치기 스크립트는 문서 맨 뒤에 있다 — 아직 뜨지 않은 문서(느린 CDN 스크립트 등)에서는 고친 것이 없어 잃을 입력도 없다.
test('문서에서 아무 메시지도 받기 전에 시간 초과하면 complete true 다(WP-3505)', async () => {
  const { flush } = setup()
  const got = flush()
  await settle(HTML_TEXT_EDIT_FLUSH_TIMEOUT_MS)
  // 바로 풀지는 않는다 — 창을 늦게 붙여 ready 를 놓쳤을 수 있어 답을 기다린다.
  expect(got.value).toBeUndefined()
  await settle(100)
  expect(got.value).toEqual({ edits: [], complete: true })
})

test.each([
  ['ready', { event: 'ready' }],
  ['edits', { event: 'edits', items: [{ ref: 's:1', html: '가' }] }],
  ['paste', { event: 'paste', html: '', text: '가' }],
])('%s 를 받은 창이 답하지 않으면 complete false 다 — reset 해도 같은 창이면 그대로다(WP-3505)', async (_, message) => {
  const { send, flush, result } = setup()
  send(message)
  const first = flush()
  await settle(GIVE_UP_MS)
  expect(first.value?.complete).toBe(false)
  act(() => result.current.reset())
  const second = flush()
  await settle(GIVE_UP_MS)
  expect(second.value?.complete).toBe(false)
})

test('새 창을 붙이면 다시 문서가 뜨기 전으로 본다(WP-3505)', async () => {
  const { send, reattach, flush } = setup()
  send({ event: 'ready' })
  reattach()
  const got = flush()
  await settle(GIVE_UP_MS)
  expect(got.value?.complete).toBe(true)
})

// load 와 ready 는 어느 쪽이 먼저 올지 모른다 — 같은 프로세스의 iframe 은 load 가 앞서기도 한다.
test.each([
  ['ready 가 먼저', true],
  ['load 가 먼저', false],
])('문서가 스스로 다른 화면으로 바뀌면 답이 없어도 complete true 다 — %s(WP-3505)', async (_, readyFirst) => {
  const { type, send, answer, flush, loaded } = setup()
  // 처음 뜸 — load 때 물은 것에 답한다. 그 뒤 답이 없으면 입력이 남았을 수 있다.
  if (readyFirst) send({ event: 'ready' })
  loaded()
  if (!readyFirst) send({ event: 'ready' })
  answer()
  type('가')
  const stuck = flush()
  await settle(GIVE_UP_MS)
  expect(stuck.value).toEqual({ edits: [{ ref: 's:1', html: '가' }], complete: false })
  // 스크립트가 다른 화면으로 옮김 — 고치기 스크립트가 없어 물어도 답이 없다. 받아 둔 글자는 그대로다.
  loaded()
  const moved = flush()
  await settle(GIVE_UP_MS)
  expect(moved.value).toEqual({ edits: [{ ref: 's:1', html: '가' }], complete: true })
  // 고치기 스크립트가 있는 문서가 다시 떠 물은 것에 답하면 다시 답을 기다린다.
  loaded()
  answer()
  const again = flush()
  await settle(GIVE_UP_MS)
  expect(again.value?.complete).toBe(false)
})

test.each([
  ['ready 가 먼저', true],
  ['load 가 먼저', false],
])('처음 뜬 문서가 load 직후 바빠 답하지 않으면 complete false 다 — %s(WP-3505)', async (_, readyFirst) => {
  const { send, flush, loaded } = setup()
  if (readyFirst) send({ event: 'ready' })
  loaded()
  if (!readyFirst) send({ event: 'ready' })
  const got = flush()
  await settle(GIVE_UP_MS)
  expect(got.value?.complete).toBe(false)
})

// 문서 스크립트가 읽는 중에 다른 주소로 옮기면 처음 문서의 load 없이 옮긴 문서의 load 만 온다.
test('문서가 load 되기 전에 다른 화면으로 떠났으면(leave) 첫 load 뒤에도 complete true 다(WP-3505)', async () => {
  const { send, flush, loaded } = setup()
  send({ event: 'ready' })
  send({ event: 'leave' })
  // 떠나는 것만으로는 되돌리지 않는다 — iframe 을 옮겨 붙일 때도 옛 문서가 떠난다.
  const leaving = flush()
  await settle(GIVE_UP_MS)
  expect(leaving.value?.complete).toBe(false)
  loaded()
  const got = flush()
  await settle(GIVE_UP_MS)
  expect(got.value?.complete).toBe(true)
})

// document.open 은 새 문서의 load 를 알림보다 먼저 내기도 한다(같은 프로세스의 iframe).
test.each([
  ['load 가 먼저', true],
  ['알림이 먼저', false],
])('문서가 스스로 다시 쓰였으면(rewritten) complete true 다 — %s(WP-3505)', async (_, loadFirst) => {
  const { send, flush, loaded } = setup()
  send({ event: 'ready' })
  if (loadFirst) loaded()
  send({ event: 'rewritten' })
  if (!loadFirst) loaded()
  const got = flush()
  await settle(GIVE_UP_MS)
  expect(got.value?.complete).toBe(true)
})

// 셸이 바뀌어 iframe 을 옮겨 붙이면, 새 창의 load 가 새 창을 붙이기 전에 올 수 있다.
test('다른 창의 load 는 지금 붙은 창의 표시를 지우지 않는다(WP-3505)', async () => {
  const { send, flush, loaded } = setup()
  send({ event: 'ready' })
  loaded()
  loaded(document.body.appendChild(document.createElement('iframe')).contentWindow!)
  const got = flush()
  await settle(GIVE_UP_MS)
  expect(got.value?.complete).toBe(false)
})
