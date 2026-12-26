// @vitest-environment jsdom
// 레이아웃 흉내 키트의 테스트(WP-3288) — 지켜보기 전에 보낸 교차 신호가 사라지는 상황에서 키트 도우미가 제대로 동작하는지 본다.
import { describe, expect, test } from 'vitest'

import { controlIntersection } from './layout'

/** 콜백이 받은 isIntersecting 값을 seen 에 모으는 관찰자를 만든다(observe 는 부르는 쪽이 한다). */
function recorder() {
  const seen: boolean[] = []
  const observer = new IntersectionObserver((entries) => {
    seen.push(...entries.map((e) => e.isIntersecting))
  })
  return { seen, observer, el: document.createElement('div') }
}

describe('controlIntersection', () => {
  test('지켜보기 전에 보낸 신호는 사라지지만 setUntil 은 지켜본 뒤 다시 보내 통과한다', async () => {
    const io = controlIntersection()
    const { seen, observer, el } = recorder()
    setTimeout(() => observer.observe(el), 30)
    io.set(() => true)
    expect(seen).toEqual([])
    await io.setUntil(() => expect(seen).toEqual([true]))
  })

  test('이미 통과하면 신호를 보내지 않는다', async () => {
    const io = controlIntersection()
    const { seen, observer, el } = recorder()
    observer.observe(el)
    await io.setUntil(() => {})
    expect(seen).toEqual([])
  })

  test('setUntil 은 같은 관찰자에 같은 상태를 두 번 알리지 않는다', async () => {
    const io = controlIntersection()
    const { seen, observer, el } = recorder()
    observer.observe(el)
    let calls = 0
    await io.setUntil(() => expect((calls += 1)).toBeGreaterThan(3))
    expect(seen).toEqual([true])
  })

  test('set 으로 알린 상태는, 같은 요소를 다시 지켜봐도 setUntil 이 되풀이하지 않는다', async () => {
    const io = controlIntersection()
    const { seen, observer, el } = recorder()
    observer.observe(el)
    io.set(() => true)
    observer.observe(el)
    let calls = 0
    await io.setUntil(() => expect((calls += 1)).toBeGreaterThan(3))
    expect(seen).toEqual([true])
  })

  test('새로 지켜보기 시작한 관찰자에는 같은 상태라도 알린다', async () => {
    const io = controlIntersection()
    const first = recorder()
    first.observer.observe(first.el)
    await io.setUntil(() => expect(first.seen).toEqual([true]))
    first.observer.disconnect()
    const second = recorder()
    second.observer.observe(first.el)
    await io.setUntil(() => expect(second.seen).toEqual([true]))
  })

  test('set 은 늘 알리고, 숨겼다 다시 보이면 setUntil 도 알린다', async () => {
    const io = controlIntersection()
    const { seen, observer, el } = recorder()
    observer.observe(el)
    io.set(() => true)
    io.set(() => true)
    expect(seen).toEqual([true, true])
    io.set(() => false)
    await io.setUntil(() => expect(seen).toEqual([true, true, false, true]))
  })

  test('watching 은 지금 지켜보는 요소만 준다', () => {
    const io = controlIntersection()
    const { observer, el } = recorder()
    expect(io.watching()).toEqual([])
    observer.observe(el)
    expect(io.watching()).toEqual([el])
    observer.disconnect()
    expect(io.watching()).toEqual([])
  })
})
