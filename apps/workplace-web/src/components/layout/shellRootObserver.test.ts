// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { createShellRootObserver, touchesFrame } from './shellRootObserver'

/** 마이크로태스크를 비워 MutationObserver 콜백이 불리게 한다. */
async function flush() {
  await Promise.resolve()
  await Promise.resolve()
}

describe('createShellRootObserver', () => {
  let shellA: HTMLElement
  let shellB: HTMLElement
  let inner: HTMLElement

  beforeEach(() => {
    shellA = document.createElement('div')
    shellA.setAttribute('data-ai-page-root', '')
    shellB = document.createElement('div')
    shellB.setAttribute('data-ai-page-root', '')
    inner = document.createElement('div')
    shellA.appendChild(inner)
    document.body.append(shellA, shellB)
  })

  afterEach(() => {
    vi.restoreAllMocks()
    document.body.innerHTML = ''
  })

  it('현재 셸의 직속 자식 변화에 콜백을 부른다', async () => {
    const cb = vi.fn()
    const obs = createShellRootObserver(cb)
    obs.track(inner)
    shellA.appendChild(document.createElement('div'))
    await flush()
    expect(cb).toHaveBeenCalledTimes(1)
    obs.disconnect()
  })

  it('셸이 바뀌면 새 셸만 본다', async () => {
    const cb = vi.fn()
    const obs = createShellRootObserver(cb)
    obs.track(inner)
    shellB.appendChild(inner)
    obs.track(inner)
    // 옮기며 옛 셸에서 inner 가 빠진 기록은 track 이 넘긴다 — 그 뒤의 옛 셸 변화만 본다.
    cb.mockClear()
    shellA.appendChild(document.createElement('div'))
    await flush()
    expect(cb).toHaveBeenCalledTimes(0)
    shellB.appendChild(document.createElement('div'))
    await flush()
    expect(cb).toHaveBeenCalledTimes(1)
    obs.disconnect()
  })

  it('손자 변화는 보지 않는다(subtree 아님)', async () => {
    const cb = vi.fn()
    const obs = createShellRootObserver(cb)
    obs.track(inner)
    inner.appendChild(document.createElement('span'))
    await flush()
    expect(cb).toHaveBeenCalledTimes(0)
    obs.disconnect()
  })

  it('셸 밖 요소는 예외 없이 관찰만 푼다', async () => {
    const cb = vi.fn()
    const obs = createShellRootObserver(cb)
    obs.track(inner)
    const outside = document.createElement('div')
    document.body.appendChild(outside)
    expect(() => obs.track(outside)).not.toThrow()
    expect(() => obs.track(null)).not.toThrow()
    shellA.appendChild(document.createElement('div'))
    shellB.appendChild(document.createElement('div'))
    await flush()
    expect(cb).toHaveBeenCalledTimes(0)
  })

  it('같은 셸로 track 을 반복해도 observe 는 한 번이고 콜백도 한 번이다', async () => {
    const observeSpy = vi.spyOn(MutationObserver.prototype, 'observe')
    const cb = vi.fn()
    const obs = createShellRootObserver(cb)
    obs.track(inner)
    obs.track(inner)
    shellA.appendChild(document.createElement('div'))
    await flush()
    expect(observeSpy).toHaveBeenCalledTimes(1)
    expect(cb).toHaveBeenCalledTimes(1)
    obs.disconnect()
  })

  it('disconnect 뒤에는 변화에 콜백이 불리지 않는다', async () => {
    const cb = vi.fn()
    const obs = createShellRootObserver(cb)
    obs.track(inner)
    obs.disconnect()
    shellA.appendChild(document.createElement('div'))
    await flush()
    expect(cb).toHaveBeenCalledTimes(0)
  })

  it('셸을 옮기기 전에 옛 셸에서 이미 일어난 변화는 버리지 않고 넘긴다', async () => {
    const cb = vi.fn()
    const obs = createShellRootObserver(cb)
    obs.track(inner)
    // 같은 작업 안에서 옛 셸 변화 뒤 곧바로 셸을 옮긴다 — 전달 전 기록이 disconnect 로 사라지면 안 된다.
    shellA.appendChild(document.createElement('div'))
    shellB.appendChild(inner)
    obs.track(inner)
    expect(cb).toHaveBeenCalledTimes(1)
    // 옛 셸 직속에 붙은 div 와, 옮기며 옛 셸에서 빠진 inner 두 기록.
    expect(cb.mock.calls[0][0]).toHaveLength(2)
    await flush()
    expect(cb).toHaveBeenCalledTimes(1)
    obs.disconnect()
  })
})

describe('touchesFrame', () => {
  /** 더하거나 뺀 노드만 담은 변화 기록. */
  const record = (added: Node[], removed: Node[] = []) => ({ addedNodes: added, removedNodes: removed }) as unknown as MutationRecord

  it('틀 자신이나 틀을 품은 노드가 붙거나 떨어지면 참이다', () => {
    const frame = document.createElement('div')
    frame.setAttribute('data-ai-chip', '')
    const wrapper = document.createElement('div')
    wrapper.append(frame.cloneNode())
    expect(touchesFrame([record([frame])])).toBe(true)
    expect(touchesFrame([record([], [wrapper])])).toBe(true)
  })

  it('틀과 무관한 노드·글자 노드만 바뀌면 거짓이다', () => {
    expect(touchesFrame([record([document.createElement('div'), document.createTextNode('x')])])).toBe(false)
  })
})
