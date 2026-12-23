// 메시지 스크롤 영역 리뷰 후속 테스트(WP-2550) — ① 나눠 그리던 묶음이 위에 붙을 때마다 MessageList 가 붙이기 전 맨 위 행을 재고 되돌리는지,
// ② 행을 다 그린 순간(contentReady false→true) sentinel 이 화면 근처면 곧바로 앞 페이지를 받는지.
// 실제 기하(밀림 px)는 E2E @layout(message-history-pagination.spec.ts)이 재고, 여기서는 호출 시점·횟수만 본다.
import { act, render, screen } from '@testing-library/react'
import { http, HttpResponse } from 'msw'
import { useLayoutEffect, useRef, useState } from 'react'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'

import { server } from '@/test/msw/server'
import { renderScreen } from '@/test/renderScreen'
import type { MessageResponse } from '@/types/messaging'

import { createMessage } from '../../../e2e/factories/messaging.factory'
import { MessageList } from './MessageList'
import { MessageScrollArea } from './MessageScrollArea'
import { MessageScrollContext, type ScrollDistanceKeeper, useScrollDistanceKeeper } from './messageScrollContext'

const CHANNEL_ID = 5
const members = [{ userId: 1, username: '나', name: '나', kind: 'HUMAN' as const }]

function makeMessages(n: number): MessageResponse[] {
  return Array.from({ length: n }, (_, i) => {
    const id = n - i
    const mm = String(id % 60).padStart(2, '0')
    return createMessage({ id, channelId: CHANNEL_ID, authorId: 2, authorName: '동료', body: `본문${id}`, createdAt: `2026-06-06T03:${mm}:00` })
  })
}

/** 한 묶음 진행 — rAF 한 번 + setTimeout(0) 한 번. */
function step(): void {
  act(() => {
    vi.advanceTimersToNextFrame()
    vi.advanceTimersByTime(1)
  })
}

describe('MessageList — 묶음이 붙을 때 보던 위치 되돌리기', () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['requestAnimationFrame', 'cancelAnimationFrame', 'setTimeout', 'clearTimeout'] })
    server.use(http.get('/api/v1/app-links/hosts', () => HttpResponse.json([])), http.get('/api/v1/app-links', () => HttpResponse.json([])))
  })
  afterEach(() => {
    vi.useRealTimers()
  })

  test('처음 15행을 그릴 때는 재지 않고, 묶음마다 붙이기 직전에 재고(save) 붙은 커밋에서 되돌린다(restore)', () => {
    const order: string[] = []
    // 재는 순간 맨 위에 그려진 행 — 실제 영역(MessageScrollArea)이 data-message-id 로 찾는 그 행.
    const saved: (string | null)[] = []
    const keeper = {
      save: vi.fn(() => {
        order.push('save')
        saved.push(document.querySelector('[data-message-id]')?.getAttribute('data-message-id') ?? null)
      }),
      restore: vi.fn(() => order.push('restore')),
      resync: () => {},
      underfilled: () => false,
    }
    renderScreen(
      <MessageScrollContext value={keeper}>
        <MessageList channelId={CHANNEL_ID} currentUserId={1} members={members} messages={makeMessages(50)} progressive />
      </MessageScrollContext>,
    )
    // 첫 마운트엔 재지 않는다(restore 는 커밋마다 불려도 재 둔 것이 없으면 실제 영역에서 아무것도 하지 않는다).
    expect(keeper.save).not.toHaveBeenCalled()
    // 숨긴 35행 → 25 → 15 → 5 → 0: 묶음 넷. 묶음마다 재고(save) 바로 그 커밋에서 되돌린다(restore).
    for (let i = 1; i <= 4; i++) {
      order.length = 0
      step()
      expect(order).toEqual(['save', 'restore'])
    }
    // 재는 행은 그 순간 맨 위에 그려진 행 — 묶음이 붙을 자리 바로 아래(36 → 26 → 16 → 6).
    expect(saved).toEqual(['36', '26', '16', '6'])
    expect(screen.queryAllByTestId(/^message-\d+$/)).toHaveLength(50)
    // 다 그린 뒤 더 진행해도 재지 않는다.
    step()
    expect(keeper.save).toHaveBeenCalledTimes(4)
  })

  test('나눠 그리지 않으면 재지 않는다', () => {
    const keeper = { save: vi.fn(), restore: vi.fn(), resync: () => {}, underfilled: () => false }
    renderScreen(
      <MessageScrollContext value={keeper}>
        <MessageList channelId={CHANNEL_ID} currentUserId={1} members={members} messages={makeMessages(50)} />
      </MessageScrollContext>,
    )
    step()
    expect(keeper.save).not.toHaveBeenCalled()
  })
})

describe('MessageScrollArea — 다 그린 순간 sentinel 다시 보기', () => {
  const original = globalThis.IntersectionObserver
  beforeEach(() => {
    // observe 하자마자 「화면 안」으로 알리는 관찰자 — 실제 IntersectionObserver 도 observe 직후 현재 교차 상태를 한 번 알린다.
    globalThis.IntersectionObserver = class {
      readonly root = null
      readonly rootMargin = ''
      readonly thresholds = []
      private readonly cb: IntersectionObserverCallback
      constructor(cb: IntersectionObserverCallback) {
        this.cb = cb
      }
      observe(target: Element) {
        this.cb([{ isIntersecting: true, target } as IntersectionObserverEntry], this as unknown as IntersectionObserver)
      }
      unobserve() {}
      disconnect() {}
      takeRecords() {
        return []
      }
    } as unknown as typeof IntersectionObserver
  })
  afterEach(() => {
    globalThis.IntersectionObserver = original
  })

  test('contentReady 가 false 인 동안은 받지 않고, true 가 되는 순간 sentinel 이 보이면 앞 페이지를 받는다', () => {
    const fetchNextPage = vi.fn()
    const older = {
      hasNextPage: true,
      isFetching: false,
      isFetchNextPageError: false,
      isFetchingNextPage: false,
      fetchNextPage,
      data: { pages: [{}], pageParams: [null] },
    }
    let setReady: (v: boolean) => void = () => {}
    function Harness() {
      const [ready, set] = useState(false)
      setReady = set
      return (
        <MessageScrollArea depKey="k" older={older} contentReady={ready}>
          <div>행</div>
        </MessageScrollArea>
      )
    }
    render(<Harness />)
    expect(fetchNextPage).not.toHaveBeenCalled()
    act(() => setReady(true))
    expect(fetchNextPage).toHaveBeenCalledTimes(1)
  })
})

describe('MessageScrollArea — 위치 지키기(save·restore)', () => {
  /** 영역 안에서 keeper 를 꺼내 주는 자식. top 은 맨 위 행의 화면 위치(테스트가 바꾼다). */
  function setup() {
    let keeper: ScrollDistanceKeeper | null = null
    const box = { top: 100 }
    function Probe() {
      keeper = useScrollDistanceKeeper()
      return (
        <div data-message-id="1" ref={(el) => {
          if (el) el.getBoundingClientRect = () => ({ top: box.top }) as DOMRect
        }} />
      )
    }
    render(
      <MessageScrollArea depKey="k">
        <Probe />
      </MessageScrollArea>,
    )
    const area = screen.getByTestId('message-scroll-area')
    // jsdom 은 레이아웃이 없어 보이는 높이를 준다(0 이면 숨은 컬럼으로 보고 건너뛴다).
    Object.defineProperty(area, 'clientHeight', { configurable: true, value: 600 })
    area.scrollTop = 200
    return { area, box, keeper: () => keeper! }
  }

  test('맨 위 행이 밀린 만큼 scrollTop 을 더한다 — 같은 커밋에 바닥에 붙은 새 메시지 높이와 무관', () => {
    const { area, box, keeper } = setup()
    keeper().save()
    box.top = 400 // 묶음 300px 이 위에 붙어 기준 행이 아래로 밀림
    keeper().restore()
    expect(area.scrollTop).toBe(500)
  })

  test('재 두지 않은 restore(나눠 그리기가 도중에 꺼짐 등)와 1px 이하 밀림은 scrollTop 을 쓰지 않는다', () => {
    const { area, box, keeper } = setup()
    box.top = 400
    keeper().restore()
    expect(area.scrollTop).toBe(200)
    keeper().save()
    box.top = 401 // 앵커링이 이미 보정한 경우(Chromium) — 쓰지 않아 iOS 관성 스크롤도 끊지 않는다
    keeper().restore()
    expect(area.scrollTop).toBe(200)
    // 한 번 쓴 restore 는 다시 쓰지 않는다.
    box.top = 900
    keeper().restore()
    expect(area.scrollTop).toBe(200)
  })
})

describe('MessageScrollArea — underfilled(WP-3214)', () => {
  test.each([
    [783, 600, true],
    [783, 783, true],
    [783, 1224, false],
    // WP-3214 리뷰 후속: 높이 0(숨은 컬럼)은 못 채운 것도 찬 것도 아닌 「잴 수 없음」 — null.
    [0, 0, null],
  ])('clientHeight %i · scrollHeight %i → %s', (clientHeight, scrollHeight, expected) => {
    let keeper: ScrollDistanceKeeper | null = null
    function Probe() {
      keeper = useScrollDistanceKeeper()
      return <div />
    }
    render(
      <MessageScrollArea depKey="k">
        <Probe />
      </MessageScrollArea>,
    )
    const area = screen.getByTestId('message-scroll-area')
    Object.defineProperty(area, 'clientHeight', { configurable: true, value: clientHeight })
    Object.defineProperty(area, 'scrollHeight', { configurable: true, value: scrollHeight })
    expect(keeper!.underfilled()).toBe(expected)
  })
})

describe('MessageScrollArea — underfilled 영역 ref 미부착(WP-3214)', () => {
  test('자식의 레이아웃 이펙트(영역 ref 부착 전)에서도 넘긴 노드의 조상에서 영역을 찾아 판정한다', () => {
    // 영역과 같은 커밋에 목록이 처음 마운트되는 상황 — React 는 자식 레이아웃 이펙트를 부모 div 의 ref 부착보다 먼저 돌린다.
    // jsdom 은 기하가 0 이라 프로토타입에 가짜 높이를 잠깐 건다(영역·자식 모두 783 = 못 채움).
    const proto = HTMLElement.prototype
    Object.defineProperty(proto, 'clientHeight', { configurable: true, get: () => 783 })
    Object.defineProperty(proto, 'scrollHeight', { configurable: true, get: () => 783 })
    let result: boolean | null | undefined
    let withoutNode: boolean | null | undefined
    function Probe() {
      const keeper = useScrollDistanceKeeper()
      const nodeRef = useRef<HTMLDivElement>(null)
      useLayoutEffect(() => {
        result = keeper.underfilled(nodeRef.current)
        withoutNode = keeper.underfilled()
      }, [keeper])
      return <div ref={nodeRef} />
    }
    try {
      render(
        <MessageScrollArea depKey="k">
          <Probe />
        </MessageScrollArea>,
      )
    } finally {
      delete (proto as unknown as Record<string, unknown>).clientHeight
      delete (proto as unknown as Record<string, unknown>).scrollHeight
    }
    // 영역 ref 도 노드도 없으면 영역을 못 찾아 잴 수 없다(null).
    expect(withoutNode).toBeNull()
    expect(result).toBe(true)
  })
})
