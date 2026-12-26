// useMailRowWindow — 높이가 제각각인 메일 행의 창 렌더링 훅 테스트(WP-3280).
// jsdom 은 레이아웃이 없어 스크롤 영역의 clientHeight·scrollTop 과 목록·행의 getBoundingClientRect, ResizeObserver 를 흉내 낸다.
import { act, render } from '@testing-library/react'
import { useCallback, useLayoutEffect, useMemo, useState } from 'react'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'

import { summary } from '../../../e2e/factories/mail.factory'
import { MailRowList } from './MailRowList'
import { useMailRowWindow } from './useMailRowWindow'

const ESTIMATE = 81
const VIEWPORT_H = 800

/** 흉내 낸 레이아웃 — 뷰포트 높이와 행 키별 실측 높이(없으면 0 = 아직 못 잼). */
const layout = { viewport: VIEWPORT_H, head: 0, rowHeights: new Map<string, number>() }
const observers = new Set<FakeResizeObserver>()

/** 관찰 대상을 기억해 두고 resize() 로 알려 주는 ResizeObserver 대역. */
class FakeResizeObserver {
  targets = new Set<Element>()
  callback: ResizeObserverCallback
  constructor(callback: ResizeObserverCallback) {
    this.callback = callback
    observers.add(this)
  }
  observe(el: Element) {
    this.targets.add(el)
  }
  unobserve(el: Element) {
    this.targets.delete(el)
  }
  disconnect() {
    this.targets.clear()
    observers.delete(this)
  }
}

/** el 을 관찰 중인 감시자에게 크기 변화를 알린다. */
function resize(el: Element) {
  act(() => {
    for (const o of observers) {
      if (o.targets.has(el)) o.callback([{ target: el } as ResizeObserverEntry], o as unknown as ResizeObserver)
    }
  })
}

const originalRect = HTMLElement.prototype.getBoundingClientRect
beforeEach(() => {
  layout.viewport = VIEWPORT_H
  layout.head = 0
  layout.rowHeights = new Map()
  vi.stubGlobal('ResizeObserver', FakeResizeObserver)
  HTMLElement.prototype.getBoundingClientRect = function (this: HTMLElement) {
    // 목록 윗면은 위의 배너(head)만큼 아래에서 시작해, 스크롤한 만큼 위로 올라간다.
    if (this.getAttribute('role') === 'list') return new DOMRect(0, layout.head - (this.parentElement?.scrollTop ?? 0), 0, 0)
    return new DOMRect(0, 0, 0, layout.rowHeights.get(this.dataset.key ?? '') ?? 0)
  }
})
afterEach(() => {
  HTMLElement.prototype.getBoundingClientRect = originalRect
  observers.clear()
  vi.unstubAllGlobals()
})

type Result = ReturnType<typeof useMailRowWindow>
type Probe = { result?: Result; firstRowCount?: number }

/** 훅을 메일 목록처럼 잇는 작은 화면 — 스크롤 영역 > 목록 > 행(data-index)·spacer. */
function Harness({
  keys,
  pinnedKeys,
  probe,
  estimate = ESTIMATE,
  heightKeys = keys,
  resetKey = '',
}: {
  keys: readonly string[]
  pinnedKeys: readonly string[]
  probe: Probe
  estimate?: number
  heightKeys?: readonly string[]
  resetKey?: string
}) {
  const [scrollEl, setScrollEl] = useState<HTMLElement | null>(null)
  const [listEl, setListEl] = useState<HTMLElement | null>(null)
  const estimates = useMemo(() => new Array<number>(keys.length).fill(estimate), [keys, estimate])
  const result = useMailRowWindow({ keys, heightKeys, estimates, scrollEl, listEl, pinnedKeys, resetKey })

  /** 스크롤 영역에 clientHeight·scrollTop·scrollTo 를 붙인다. */
  const attach = useCallback((el: HTMLDivElement | null) => {
    if (el) {
      let top = 0
      Object.defineProperty(el, 'clientHeight', { configurable: true, get: () => layout.viewport })
      // 브라우저처럼 숨은 동안(clientHeight 0)은 0 으로 읽히고, 다시 보이면 옛 위치가 살아난다.
      Object.defineProperty(el, 'scrollTop', { configurable: true, get: () => (layout.viewport === 0 ? 0 : top), set: (v: number) => (top = v) })
      el.scrollTo = ((o: ScrollToOptions) => {
        top = o.top ?? top
      }) as typeof el.scrollTo
    }
    setScrollEl(el)
  }, [])

  useLayoutEffect(() => {
    probe.firstRowCount ??= listEl?.querySelectorAll('[data-index]').length || undefined
    Object.assign(probe, { result })
  })

  const row = (i: number) => (
    <div key={keys[i]} data-index={i} data-key={keys[i]}>
      <button type="button">{keys[i]}</button>
    </div>
  )
  return (
    <div ref={attach} data-testid="zone">
      <div role="list" ref={setListEl} onFocusCapture={result.onFocusCapture} onBlurCapture={result.onBlurCapture}>
        {result.segments
          ? result.segments.map((s) =>
              s.kind === 'row' ? row(s.index) : <div key={`gap-${s.from}`} style={{ height: result.offsets[s.to] - result.offsets[s.from] }} />,
            )
          : keys.map((_, i) => row(i))}
      </div>
    </div>
  )
}

function setup(count: number, pinnedKeys: readonly string[] = []) {
  const probe: Probe = {}
  const keys = Array.from({ length: count }, (_, i) => String(i))
  const view = render(<Harness keys={keys} pinnedKeys={pinnedKeys} probe={probe} />)
  /** 새 메일이 맨 앞에 온 목록으로 다시 그린다. */
  const prepend = () => view.rerender(<Harness keys={['new', ...keys]} pinnedKeys={pinnedKeys} probe={probe} />)
  const zone = view.getByTestId('zone')
  const rows = () => [...zone.querySelectorAll<HTMLElement>('[data-index]')]
  const row = (i: number) => zone.querySelector<HTMLElement>(`[data-index="${i}"]`)
  const scrollTo = (top: number) =>
    act(() => {
      zone.scrollTop = top
      zone.dispatchEvent(new Event('scroll'))
    })
  /** 같은 화면을 다른 행 키 목록으로 다시 그린다. */
  const setKeys = (next: readonly string[]) => view.rerender(<Harness keys={next} pinnedKeys={pinnedKeys} probe={probe} />)
  /** 어림 높이가 달라진 같은 목록(보기 전환)으로 다시 그린다. */
  const setEstimate = (estimate: number) => view.rerender(<Harness keys={keys} pinnedKeys={pinnedKeys} probe={probe} estimate={estimate} />)
  /** 높이 키만 달라진 같은 목록(대화 펼침·접힘)으로 다시 그린다. */
  const setHeightKeys = (heightKeys: readonly string[]) => view.rerender(<Harness keys={keys} heightKeys={heightKeys} pinnedKeys={pinnedKeys} probe={probe} />)
  /** 다른 목록(메일함·검색)으로 바꿔 그린다. */
  const switchList = (next: readonly string[]) => view.rerender(<Harness keys={next} pinnedKeys={pinnedKeys} probe={probe} resetKey="other" />)
  return { probe, view, zone, rows, row, scrollTo, prepend, keys, setKeys, setEstimate, setHeightKeys, switchList }
}

describe('useMailRowWindow', () => {
  test('100행이면 segments 가 null, 101행이면 창이 켜진다', () => {
    const small = setup(100)
    expect(small.probe.result?.segments).toBeNull()
    expect(small.rows()).toHaveLength(100)
    small.view.unmount()

    const large = setup(101)
    expect(large.probe.result?.segments).not.toBeNull()
    expect(large.rows().length).toBeLessThan(101)
  })

  test('1,000행의 첫 커밋부터 60행 미만만 그린다', () => {
    const { probe, rows } = setup(1000)
    expect(probe.firstRowCount).toBeGreaterThan(0)
    expect(probe.firstRowCount).toBeLessThan(60)
    expect(rows().length).toBeLessThan(60)
  })

  test('잰 높이가 어림과 다르면 offsets 에 반영된다', () => {
    layout.rowHeights.set('0', 101)
    const { probe } = setup(200)
    expect(probe.result?.offsets[1]).toBe(101)
    expect(probe.result?.offsets[2]).toBe(182)
  })

  test('감시하는 행의 크기가 바뀌면 커밋 없이도 offsets 에 반영된다', () => {
    const { probe, row } = setup(200)
    layout.rowHeights.set('1', 201)
    resize(row(1)!)
    expect(probe.result?.offsets[2]).toBe(ESTIMATE + 201)
  })

  test('화면 위쪽 행이 40px 커지면 scrollTop 도 40 늘어 보던 행이 제자리다', () => {
    const { zone, row, scrollTo } = setup(1000)
    scrollTo(ESTIMATE * 500)
    layout.rowHeights.set('498', ESTIMATE + 40)
    resize(row(498)!)
    expect(zone.scrollTop).toBe(ESTIMATE * 500 + 40)
    expect(row(500)).not.toBeNull()
  })

  test('목록이 숨어도(clientHeight 0) 60행 미만만 그리고, 돌아오면 보던 자리의 행을 그린다', () => {
    const { zone, rows, row, scrollTo } = setup(1000)
    scrollTo(ESTIMATE * 500)
    layout.viewport = 0
    resize(zone)
    expect(rows().length).toBeGreaterThan(0)
    expect(rows().length).toBeLessThan(60)
    layout.viewport = VIEWPORT_H
    resize(zone)
    expect(zone.scrollTop).toBe(ESTIMATE * 500)
    expect(row(500)).not.toBeNull()
  })

  test('초점 행과 앞뒤 행·pinnedKeys 는 범위 밖이어도 그린다', () => {
    const { row, scrollTo } = setup(1000, ['900'])
    const button = row(10)!.querySelector('button')!
    act(() => button.focus())
    scrollTo(ESTIMATE * 500)
    for (const i of [9, 10, 11, 500, 900]) expect(row(i)).not.toBeNull()
    for (const i of [8, 12, 899, 901]) expect(row(i)).toBeNull()
    expect(document.activeElement).toBe(button)
  })

  test('맨 앞에 새 행이 오면 잰 높이는 키를 따라가고 보던 행은 제자리다', () => {
    const { probe, zone, row, scrollTo, prepend } = setup(1000)
    scrollTo(ESTIMATE * 500)
    layout.rowHeights.set('500', ESTIMATE + 20)
    resize(row(500)!)
    prepend()
    const offsets = probe.result!.offsets
    expect(offsets[502] - offsets[501]).toBe(ESTIMATE + 20)
    expect(offsets[501] - offsets[500]).toBe(ESTIMATE)
    expect(zone.scrollTop).toBe(ESTIMATE * 501)
    expect(row(501)!.dataset.key).toBe('500')
  })

  test('목록 위에 배너가 있어도 그리는 범위와 앵커가 맞다', () => {
    layout.head = 200
    const { zone, row, scrollTo, prepend } = setup(1000)
    scrollTo(200 + ESTIMATE * 500)
    // 배너를 뺀 위치에서 여유(400px)를 둔 495번부터 — 배너를 빼지 않으면 497번부터라 495번이 없다.
    expect(row(495)).not.toBeNull()
    expect(row(494)).toBeNull()
    layout.rowHeights.set('498', ESTIMATE + 40)
    resize(row(498)!)
    expect(zone.scrollTop).toBe(200 + ESTIMATE * 500 + 40)
    prepend()
    expect(zone.scrollTop).toBe(200 + ESTIMATE * 501 + 40)
    expect(row(501)!.dataset.key).toBe('500')
  })

  test('목록이 숨은 동안 새 행이 와도 다시 보이면 보던 행이 제자리다', () => {
    const { zone, row, scrollTo, prepend } = setup(1000)
    scrollTo(ESTIMATE * 500)
    layout.viewport = 0
    resize(zone)
    prepend()
    layout.viewport = VIEWPORT_H
    resize(zone)
    expect(zone.scrollTop).toBe(ESTIMATE * 501)
    expect(row(501)!.dataset.key).toBe('500')
  })

  // 다시 보이는 커밋에서 위치·범위가 바로 맞아야 한다 — 크기 감시(resize)는 화면에 나간 뒤에야 온다.
  test('숨은 동안 목록이 다시 만들어져도 보이는 커밋에서 보던 행을 그리고, 이어 온 새 행에 밀리지 않는다', () => {
    const { zone, row, scrollTo, keys, setKeys } = setup(1000)
    scrollTo(ESTIMATE * 500)
    layout.viewport = 0
    const refetched = [...keys]
    setKeys(refetched)
    resize(zone)
    layout.viewport = VIEWPORT_H
    setKeys(refetched)
    expect(row(500)).not.toBeNull()
    expect(zone.scrollTop).toBe(ESTIMATE * 500)
    setKeys(['new', ...keys])
    expect(zone.scrollTop).toBe(ESTIMATE * 501)
  })

  test('숨었다가 목록이 그대로인 채 보여도 보이는 커밋에서 보던 행을 그린다', () => {
    const { zone, row, scrollTo, keys, setKeys } = setup(1000)
    scrollTo(ESTIMATE * 500)
    layout.viewport = 0
    setKeys(keys)
    resize(zone)
    expect(row(500)).toBeNull()
    layout.viewport = VIEWPORT_H
    setKeys(keys)
    expect(row(500)).not.toBeNull()
  })

  test('어림 높이가 달라지면(보기 전환) 화면 밖 행은 옛 잰 높이를 쓰지 않는다', () => {
    layout.rowHeights.set('0', 101)
    const { probe, scrollTo, setEstimate } = setup(1000)
    scrollTo(ESTIMATE * 500)
    expect(probe.result!.offsets[1]).toBe(101)
    setEstimate(ESTIMATE - 20)
    expect(probe.result!.offsets[1]).toBe(ESTIMATE - 20)
  })

  test('창이 꺼진 동안 잰 높이(숨은 동안의 0 은 무시)로 창이 켜진다', () => {
    const { probe, rows, keys, setKeys } = setup(100)
    for (const key of keys) layout.rowHeights.set(key, ESTIMATE + 2)
    for (const el of rows()) resize(el)
    layout.rowHeights.clear()
    for (const el of rows()) resize(el)
    setKeys(Array.from({ length: 150 }, (_, i) => String(i)))
    const offsets = probe.result!.offsets
    // 창이 켜진 뒤에는 그려지지 않는 먼 행도 잰 높이다.
    expect(offsets[90] - offsets[89]).toBe(ESTIMATE + 2)
    expect(offsets[100]).toBe((ESTIMATE + 2) * 100)
  })

  /** 100행을 모두 어림보다 10px 높게 재어 둔 목록 — 창은 꺼져 있다. */
  function setupOff() {
    const h = setup(100)
    for (const key of h.keys) layout.rowHeights.set(key, ESTIMATE + 10)
    for (const el of h.rows()) resize(el)
    return h
  }

  test('100행에서 새 행이 맨 앞에 와 창이 켜져도 보던 행이 제자리다', () => {
    layout.head = 200
    const { probe, zone, row, scrollTo, prepend } = setupOff()
    scrollTo(200 + (ESTIMATE + 10) * 50 + 7)
    prepend()
    expect(probe.result?.segments).not.toBeNull()
    // 새 행은 아직 재지 않아 어림 높이다.
    expect(zone.scrollTop).toBe(200 + (ESTIMATE + 10) * 50 + 7 + ESTIMATE)
    expect(row(51)!.dataset.key).toBe('50')
  })

  test('창이 켜지는 갱신에 화면 위쪽 행이 함께 커져도 보던 행이 제자리다', () => {
    const { zone, row, scrollTo, prepend } = setupOff()
    scrollTo((ESTIMATE + 10) * 50)
    layout.rowHeights.set('48', ESTIMATE + 50)
    prepend()
    expect(zone.scrollTop).toBe((ESTIMATE + 10) * 50 + ESTIMATE + 40)
    expect(row(51)!.dataset.key).toBe('50')
  })

  test('숨은 동안 새 행이 두 번에 나눠 와 창이 켜졌어도 다시 보일 때 보던 행에 맞춘다', () => {
    const { zone, scrollTo, keys, setKeys } = setupOff()
    // 99행을 보다가 숨고, 한 행이 와 100행(꺼짐), 또 한 행이 와 101행(켜짐)이 된다.
    const shown = keys.slice(0, 99)
    setKeys(shown)
    scrollTo((ESTIMATE + 10) * 50)
    layout.viewport = 0
    setKeys(['new-a', ...shown])
    setKeys(['new-b', 'new-a', ...shown])
    layout.viewport = VIEWPORT_H
    resize(zone)
    expect(zone.scrollTop).toBe((ESTIMATE + 10) * 50 + ESTIMATE * 2)
  })

  test('창이 켜질 때 맨 위에 있었거나 다른 목록이면 스크롤을 옮기지 않는다', () => {
    const top = setupOff()
    top.prepend()
    expect(top.zone.scrollTop).toBe(0)
    top.view.unmount()

    const other = setupOff()
    other.scrollTo((ESTIMATE + 10) * 50)
    other.switchList(['new', ...other.keys])
    expect(other.zone.scrollTop).toBe((ESTIMATE + 10) * 50)
  })

  test('높이 키가 다르면(대화 펼침) 잰 높이를 나눠 쓰지 않고, 되돌아오면 전에 잰 높이를 쓴다', () => {
    layout.rowHeights.set('0', 101)
    const { probe, row, scrollTo, keys, setHeightKeys } = setup(1000)
    setHeightKeys(['0:expanded', ...keys.slice(1)])
    layout.rowHeights.set('0', 501)
    resize(row(0)!)
    expect(probe.result!.offsets[1]).toBe(501)
    // 화면 밖이라 다시 재지 못해도 접힌 높이로 돌아온다.
    scrollTo(ESTIMATE * 500)
    expect(row(0)).toBeNull()
    setHeightKeys(keys)
    expect(probe.result!.offsets[1]).toBe(101)
  })

  test('숨은 동안 맨 위에 보이던 행이 사라지고 새 행이 오면, 그 아래 살아남은 행이 보던 자리다', () => {
    const { zone, row, scrollTo, keys, setKeys } = setup(1000)
    scrollTo(ESTIMATE * 500)
    layout.viewport = 0
    resize(zone)
    setKeys(['new-a', 'new-b', ...keys.filter((k) => k !== '500')])
    layout.viewport = VIEWPORT_H
    resize(zone)
    // '501' 은 화면 맨 위에서 한 행 아래였다 — 새 목록의 502번째가 같은 자리에 온다.
    expect(row(502)!.dataset.key).toBe('501')
    expect(zone.scrollTop).toBe(ESTIMATE * 501)
  })
})

describe('MailRowList', () => {
  test('펼친 채 떠난 대화가 접혀 돌아오면 화면 밖에서도 접힌 높이로 자리를 둔다', () => {
    const conversation = summary({ id: 140, conversation: { messageCount: 2, unread: false, folderMessageIds: [140, 1140], participants: [], folderMessageTruncated: false } })
    const others = Array.from({ length: 149 }, (_, i) => summary({ id: i < 139 ? i + 1 : i + 2 }))
    const messages = [...others.slice(0, 139), conversation, ...others.slice(139)]
    layout.rowHeights.set('140', 500)
    const list = (rows: typeof messages, expanded: readonly number[]) => (
      <MailRowList
        messages={rows}
        scrollEl={null}
        resetKey=""
        pinnedIds={expanded}
        expandedIds={new Set(expanded)}
        estimate={() => ESTIMATE}
        renderRow={(m, position) => <div data-index={position} data-key={m.id} />}
      />
    )
    const view = render(list(messages, [140]))
    /** 그린 행 수 × 어림 높이 + 빈 자리 = 목록 전체 높이(그린 대화는 펼친 높이). */
    const spacers = () => view.getAllByTestId('mail-list-spacer').reduce((sum, el) => sum + parseFloat(el.style.height), 0)
    const drawn = () => view.container.querySelectorAll('[data-index]').length
    expect(spacers()).toBe((150 - drawn()) * ESTIMATE)
    view.rerender(list(others, []))
    view.rerender(list(messages, []))
    expect(view.container.querySelector('[data-key="140"]')).toBeNull()
    expect(spacers()).toBe((150 - drawn()) * ESTIMATE)
  })
})
