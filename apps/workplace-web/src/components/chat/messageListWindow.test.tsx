// 메시지 행 껍데기(WP-3282)의 목록 연결 — IntersectionObserver 판정에 따라 먼 행을 접고 펼치는 순서·예외·먼 행으로 가기를 본다.
// 교차 판정·행 위치는 가짜로 주므로 브라우저 없이 판정되는 흐름이다(실제 기하·스크롤 위치는 E2E @layout 몫).
import { act, cleanup, fireEvent, screen } from '@testing-library/react'
import { http, HttpResponse } from 'msw'
import { useState } from 'react'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'

import { FOCUS_RETURN_ATTR, MESSAGE_ROW_REVEAL_EVENT, type MessageRowRevealDetail } from '@/lib/messageRowWindow'
import { revealMessageRow } from '@/lib/revealMessageRow'
import { server } from '@/test/msw/server'
import { renderScreen } from '@/test/renderScreen'
import type { MessageProposal, MessageResponse } from '@/types/messaging'

import { createMessage } from '../../../e2e/factories/messaging.factory'
import { MessageList } from './MessageList'
import { MessageScrollArea } from './MessageScrollArea'
import { MessageScrollContext, type ScrollDistanceKeeper } from './messageScrollContext'

// MessageRow 가 그려질 때마다 메시지 id 를 기록한다 — 원래 컴포넌트를 그대로 부르므로 화면은 같다.
const renders = vi.hoisted(() => ({ ids: [] as number[] }))
vi.mock('@/components/chat/MessageRow', async (importOriginal) => {
  const orig = await importOriginal<typeof import('@/components/chat/MessageRow')>()
  return {
    ...orig,
    MessageRow: (props: Parameters<typeof orig.MessageRow>[0]) => {
      renders.ids.push(props.message.id)
      return orig.MessageRow(props)
    },
  }
})

const CHANNEL_ID = 5
const members = [{ userId: 1, username: '나', name: '나', kind: 'HUMAN' as const }]

/** id from..to 메시지(내 것) — 서버처럼 최신이 앞(DESC). */
function range(from: number, to: number): MessageResponse[] {
  return Array.from({ length: to - from + 1 }, (_, i) => {
    const id = to - i
    return createMessage({ id, channelId: CHANNEL_ID, authorId: 1, authorName: '나', body: `본문${id}`, createdAt: '2026-06-06T03:00:00' })
  })
}

const ids = (from: number, to: number) => Array.from({ length: to - from + 1 }, (_, i) => from + i)

/** 행 창이 만든 관찰자(rootMargin 1000px)를 가짜로 모은다 — 읽음 처리 등 다른 관찰자와 섞이지 않게. */
class FakeObserver {
  static windows: FakeObserver[] = []
  readonly targets = new Set<Element>()
  private readonly callback: IntersectionObserverCallback
  readonly options?: IntersectionObserverInit
  constructor(callback: IntersectionObserverCallback, options?: IntersectionObserverInit) {
    this.callback = callback
    this.options = options
    if (options?.rootMargin === '1000px 0px') FakeObserver.windows.push(this)
  }
  observe(target: Element) {
    this.targets.add(target)
  }
  unobserve(target: Element) {
    this.targets.delete(target)
  }
  disconnect() {
    this.targets.clear()
  }
  takeRecords() {
    return []
  }
  emit(targets: Element[], isIntersecting: boolean, rootHeight: number) {
    this.callback(
      targets.map((target) => ({ target, isIntersecting, rootBounds: { height: rootHeight } }) as unknown as IntersectionObserverEntry),
      this as unknown as IntersectionObserver,
    )
  }
}

/** 화면(0~600px)에 보이는 것으로 칠 메시지 id — 나머지 행은 화면 밖(위)에 있다. */
const onScreen = new Set<number>()

const row = (id: number) => screen.getByTestId(`message-${id}`)
const isCollapsed = (id: number) => row(id).childElementCount === 0
const collapsedIds = () =>
  screen
    .queryAllByTestId(/^message-\d+$/)
    .filter((el) => el.childElementCount === 0)
    .map((el) => Number(el.dataset.messageId))

/** 행 창 관찰자에게 교차 판정을 알린다. */
function notify(targets: number[], isIntersecting: boolean, rootHeight = 2600) {
  const observer = FakeObserver.windows.at(-1)!
  act(() => observer.emit(targets.map(row), isIntersecting, rootHeight))
}

function frame(count = 1) {
  for (let i = 0; i < count; i++) act(() => void vi.advanceTimersToNextFrame())
}

/** 목록을 스크롤 영역 안에 띄운다. 반환한 함수로 메시지를 바꾼다. */
function mount(
  initial: MessageResponse[],
  {
    windowed = true,
    keeper,
    linkDm,
    path,
    ...listProps
  }: { path?: string; windowed?: boolean; keeper?: ScrollDistanceKeeper; linkDm?: boolean; unreadDividerBeforeId?: number; progressiveFromStart?: boolean; openThreadId?: number | null; ready?: boolean } = {},
) {
  let update: (next: MessageResponse[]) => void = () => {}
  function Harness() {
    const [messages, setMessages] = useState(initial)
    update = setMessages
    const list = (
      <MessageList channelId={CHANNEL_ID} currentUserId={1} members={members} messages={messages} windowed={windowed} linkDm={linkDm} {...listProps} disableMarkRead />
    )
    return keeper ? (
      <div data-message-scroll-area>
        <MessageScrollContext value={keeper}>{list}</MessageScrollContext>
      </div>
    ) : (
      <MessageScrollArea depKey={messages.length}>{list}</MessageScrollArea>
    )
  }
  renderScreen(<Harness />, { path })
  return (next: MessageResponse[]) => act(() => update(next))
}

/** 101건이 모두 펼쳐진 채 창이 켜진 목록 — 100건을 연 뒤 새 메시지 하나가 온 상태. */
function mountExpanded(keeper?: ScrollDistanceKeeper) {
  const update = mount(range(1, 100), { keeper })
  update(range(1, 101))
  return update
}

function reveal(id: number, onReady: () => void) {
  const event = new CustomEvent<MessageRowRevealDetail>(MESSAGE_ROW_REVEAL_EVENT, {
    bubbles: true,
    cancelable: true,
    detail: { messageId: id, onReady },
  })
  act(() => void row(id).dispatchEvent(event))
  return event
}

describe('MessageList 행 창', () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['requestAnimationFrame', 'cancelAnimationFrame', 'setTimeout', 'clearTimeout'] })
    server.use(http.get('/api/v1/app-links/hosts', () => HttpResponse.json([])), http.get('/api/v1/app-links', () => HttpResponse.json([])))
    FakeObserver.windows = []
    onScreen.clear()
    renders.ids.length = 0
    vi.stubGlobal('IntersectionObserver', FakeObserver)
    vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (this: Element) {
      if (this.hasAttribute('data-message-scroll-area')) return new DOMRect(0, 0, 400, 600)
      const id = Number((this as HTMLElement).dataset?.messageId)
      return new DOMRect(0, onScreen.has(id) ? 100 : -5000, 400, 60)
    })
  })
  afterEach(() => {
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
    vi.useRealTimers()
    window.getSelection()?.removeAllRanges()
  })

  test('100건까지는 모두 펼치고 관찰자를 만들지 않는다', () => {
    mount(range(1, 100))
    expect(collapsedIds()).toEqual([])
    expect(FakeObserver.windows).toHaveLength(0)
  })

  test('처음부터 100건이 넘으면 미읽음 구분선 주변(±15행)은, 앞에서부터 그리면 오래된 쪽 첫 행들은 펼친 채다', () => {
    mount(range(1, 150), { unreadDividerBeforeId: 60 })
    expect(collapsedIds()).toEqual([...ids(1, 44), ...ids(76, 135)])
    cleanup()
    mount(range(1, 150), { progressiveFromStart: true })
    expect(collapsedIds()).toEqual(ids(16, 150))
  })

  test('링크로 연 메시지 주변도 펼친 채 시작한다', () => {
    mount(range(1, 150), { path: '/?message=60' })
    expect(collapsedIds()).toEqual([...ids(1, 44), ...ids(76, 135)])
  })

  test('windowed 가 아니면 100건을 넘어도 접지 않는다', () => {
    mount(range(1, 150), { windowed: false })
    expect(collapsedIds()).toEqual([])
    expect(FakeObserver.windows).toHaveLength(0)
  })

  test('스크롤 영역을 root 로 직계 메시지 행만 관찰하고, 행이 늘면 차이만 더한다', () => {
    const update = mountExpanded()
    const [observer] = FakeObserver.windows
    expect(observer.options?.root).toBe(screen.getByTestId('message-scroll-area'))
    expect(observer.targets.size).toBe(101)
    const observe = vi.spyOn(observer, 'observe')
    update(range(1, 102))
    expect(observe.mock.calls).toEqual([[row(102)]])
    expect(FakeObserver.windows).toHaveLength(1)
  })

  test('앞에 붙은 세 번째 페이지만 접힌 채 시작한다', () => {
    const update = mount(range(101, 150))
    update(range(51, 150))
    expect(collapsedIds()).toEqual([])
    update(range(1, 150))
    expect(collapsedIds()).toEqual(ids(1, 50))
  })

  test('벗어난 행은 한 프레임에 8행씩, 잰 높이로 접고 다른 행은 다시 그리지 않는다', () => {
    mountExpanded()
    notify(ids(1, 20), false)
    expect(collapsedIds()).toEqual([])
    renders.ids.length = 0
    frame()
    expect(collapsedIds()).toHaveLength(8)
    expect([...renders.ids].sort((a, b) => a - b)).toEqual(collapsedIds())
    frame()
    expect(collapsedIds()).toHaveLength(16)
    frame()
    expect(collapsedIds()).toEqual(ids(1, 20))
    expect(row(1).style.height).toBe('60px')
  })

  test('다시 들어온 행은 펼치고, 화면에 보이는 행은 프레임을 기다리지 않는다', () => {
    mount(range(1, 150))
    expect(collapsedIds()).toEqual(ids(1, 135))
    ids(1, 12).forEach((id) => onScreen.add(id))
    notify(ids(1, 22), true)
    expect(collapsedIds()).toEqual(ids(13, 135))
    frame()
    expect(collapsedIds()).toEqual(ids(21, 135))
    frame()
    expect(collapsedIds()).toEqual(ids(23, 135))
  })

  test('수정 중·초점·열린 것·재생 중·선택이 걸친 행과 화면에 보이는 행은 접지 않는다', () => {
    mountExpanded()
    fireEvent.click(screen.getByTestId('message-edit-1'))
    act(() => row(2).focus())
    row(3).querySelector('button')!.setAttribute('aria-expanded', 'true')
    const audio = document.createElement('audio')
    Object.defineProperty(audio, 'paused', { value: false })
    row(4).appendChild(audio)
    window.getSelection()!.selectAllChildren(screen.getByTestId('message-body-5'))
    onScreen.add(6)
    // 편집기가 자동 초점을 가져가도 2번 행에 초점이 있게 다시 준다.
    act(() => row(2).focus())
    notify(ids(1, 8), false)
    frame(3)
    expect(collapsedIds()).toEqual([7, 8])
  })

  test('초점이 떠나면 남겨 둔 행을 접는다', () => {
    mountExpanded()
    act(() => row(2).focus())
    notify([2], false)
    frame()
    expect(isCollapsed(2)).toBe(false)
    // 남은 것이 접지 않는 행뿐이면 프레임을 더 예약하지 않는다.
    expect(vi.getTimerCount()).toBe(0)
    act(() => row(2).blur())
    frame()
    expect(isCollapsed(2)).toBe(true)
  })

  test('링크 메뉴를 연 행은 접지 않는다', () => {
    const update = mount(range(1, 100), { linkDm: false })
    update(range(1, 101))
    fireEvent.click(screen.getByTestId('message-more-1'))
    act(() => (document.activeElement as HTMLElement).blur())
    notify([1, 2], false)
    frame(2)
    expect(collapsedIds()).toEqual([2])
  })

  test('높이가 0 인 행과 숨겨진 영역의 판정은 접지 않는다', () => {
    mountExpanded()
    notify(ids(1, 8), false, 0)
    frame(2)
    expect(collapsedIds()).toEqual([])
    // rootBounds 는 여백이 더해져 0 이 아닐 수 있다 — 영역 자체의 높이가 0 이어도 무시한다.
    vi.mocked(Element.prototype.getBoundingClientRect).mockImplementation(() => new DOMRect(0, 0, 0, 0))
    notify(ids(1, 8), false, 2000)
    vi.mocked(Element.prototype.getBoundingClientRect).mockImplementation(function (this: Element) {
      return new DOMRect(0, this.hasAttribute('data-message-scroll-area') ? 0 : -5000, 400, this.hasAttribute('data-message-scroll-area') ? 600 : 60)
    })
    frame(2)
    expect(collapsedIds()).toEqual([])
    vi.mocked(Element.prototype.getBoundingClientRect).mockImplementation(function (this: Element) {
      return this.hasAttribute('data-message-scroll-area') ? new DOMRect(0, 0, 400, 600) : new DOMRect(0, 0, 0, 0)
    })
    notify(ids(1, 8), false)
    frame(2)
    expect(collapsedIds()).toEqual([])
  })

  test('접고 펼치는 묶음마다 화면에 보이는 행을 기준으로 재고 같은 커밋에서 되돌린다', () => {
    const log: string[] = []
    const keeper: ScrollDistanceKeeper = {
      save: (anchor) => log.push(`save ${anchor?.getAttribute('data-message-id')} ${collapsedIds().length}`),
      restore: () => {
        if (log.length) log.push(`restore ${collapsedIds().length}`)
      },
      resync: () => {},
      underfilled: () => null,
    }
    mountExpanded(keeper)
    onScreen.add(50)
    onScreen.add(51)
    log.length = 0
    notify([1, 2], false)
    frame()
    expect(log).toEqual(['save 50 0', 'restore 2'])
    // 화면에 보이는 초점 행이 첫 보이는 행보다 앞선다.
    act(() => row(51).focus())
    log.length = 0
    notify([3], false)
    frame()
    expect(log).toEqual(['save 51 2', 'restore 3'])
  })

  test('먼 행으로 가기 — 앞뒤 15행을 펼친 커밋 뒤에 한 번 부르고, 다음 판정 전까지 접지 않는다', () => {
    mount(range(1, 150))
    const onReady = vi.fn(() => collapsedIds())
    const event = reveal(50, onReady)
    expect(event.defaultPrevented).toBe(true)
    expect(onReady).toHaveBeenCalledTimes(1)
    expect(onReady.mock.results[0].value).toEqual([...ids(1, 34), ...ids(66, 135)])
    frame(3)
    expect(ids(35, 65).filter(isCollapsed)).toEqual([])
    // 펼친 행을 다시 관찰해 새 판정을 받는다 — 멀다고 하면 접는다.
    notify([35], false)
    frame()
    expect(isCollapsed(35)).toBe(true)
  })

  test('화면에 걸친 접힌 행이 있으면 그 아래 첫 펼친 행을 기준으로 잰다', () => {
    const save = vi.fn()
    mount(range(1, 150), { keeper: { save, restore: () => {}, resync: () => {}, underfilled: () => null } })
    onScreen.add(135)
    onScreen.add(136)
    notify([135], true)
    expect(isCollapsed(135)).toBe(false)
    expect(save).toHaveBeenLastCalledWith(row(136))
  })

  test('먼 행으로 가기는 하단 고정의 기준을 맞춘 뒤 콜백을 부른다', () => {
    const log: string[] = []
    mount(range(1, 150), { keeper: { save: () => {}, restore: () => {}, resync: () => log.push('resync'), underfilled: () => null } })
    reveal(50, () => log.push('ready'))
    expect(log).toEqual(['resync', 'ready'])
  })

  test('「원문 보기」처럼 접힌 행으로 가면 펼친 커밋 뒤에 바로 가운데로 옮긴다', () => {
    mount(range(1, 150))
    const calls: [unknown, boolean][] = []
    row(50).scrollIntoView = vi.fn((arg) => void calls.push([arg, isCollapsed(50)]))
    act(() => revealMessageRow(row(50)))
    expect(calls).toEqual([[{ block: 'center', behavior: 'auto' }, false]])
  })

  test('위임자의 대기 중 일정 제안 카드가 있는 행은 접지 않아 고친 값이 남는다', () => {
    const proposed = (status: 'PENDING' | 'CONFIRMED', proposalId: number): MessageProposal => ({
      id: proposalId,
      proposedByUserId: 1,
      actionType: 'calendar.create_event',
      status,
      title: 'AI 제목',
      priority: null,
      projectName: null,
      projectKey: null,
      candidates: [],
      resultIssueKey: null,
      startsAt: '2026-11-04T01:00:00Z',
      endsAt: '2026-11-04T02:00:00Z',
      location: null,
      allDay: false,
      conflicts: null,
      attendees: null,
    })
    const messages = range(1, 100).map((m) =>
      m.id === 1 ? { ...m, proposal: proposed('PENDING', 11) } : m.id === 2 ? { ...m, proposal: proposed('CONFIRMED', 12) } : m,
    )
    const update = mount(messages)
    update([...range(101, 101), ...messages])
    fireEvent.change(screen.getByTestId('event-proposal-title-11'), { target: { value: '고친 제목' } })
    notify([1, 2], false)
    frame(3)
    expect(collapsedIds()).toEqual([2])
    expect(screen.getByTestId('event-proposal-title-11')).toHaveValue('고친 제목')
  })

  test('접혔다가 목록 변화 없이 다시 펼쳐진 행으로는, 새 메시지·반응이 와도 초점을 끌어오지 않는다', () => {
    const reacted = (emojis: string[]) =>
      range(1, 101).map((m) => (m.id === 1 ? { ...m, reactions: emojis.map((emoji) => ({ emoji, count: 1, userIds: [2], reacted: false })) } : m))
    const update = mount(range(1, 100))
    update(reacted(['👍']))
    const pill = () => row(1).querySelector<HTMLElement>('[data-reaction-control="pill"]')!
    act(() => pill().focus())
    // 빈 곳을 누른 것처럼 초점만 body 로.
    act(() => pill().blur())
    notify([1], false)
    frame()
    expect(isCollapsed(1)).toBe(true)
    onScreen.add(1)
    notify([1], true)
    expect(isCollapsed(1)).toBe(false)
    // 그 행의 반응이 바뀌고(반응 복구), 새 메시지가 온다(목록 복구).
    update(reacted(['👍', '🎉']))
    expect(document.activeElement).toBe(document.body)
    update([...range(102, 102), ...reacted(['👍', '🎉'])])
    expect(document.activeElement).toBe(document.body)
  })

  test('지금 열린 스레드의 원글 행은 접지 않는다', () => {
    const update = mount(range(1, 100), { openThreadId: 1 })
    update(range(1, 101))
    notify([1, 2], false)
    frame(2)
    expect(collapsedIds()).toEqual([2])
  })

  test('초점이 돌아갈 단추가 있는 행과 첨부 뷰어로 보고 있는 행은 접지 않는다', () => {
    // 첨부 조회 전(ready=false)이라 열림 표식이 지워지지 않는다 — 뷰어 자체는 그리지 않는다.
    const update = mount(range(1, 100), { ready: false })
    update(range(1, 101))
    row(1).setAttribute(FOCUS_RETURN_ATTR, '')
    act(() => {
      window.history.pushState({ usr: { teamChatPreview: 'msg:2:file:9' } }, '')
      window.dispatchEvent(new PopStateEvent('popstate', { state: window.history.state }))
    })
    notify([1, 2, 3], false)
    frame(2)
    expect(collapsedIds()).toEqual([3])
  })

  test('접힌 채 초점을 받은 행은 펼쳐진 뒤 툴바가 위에서 잘리면 아래로 뒤집는다', () => {
    mount(range(1, 150))
    // 접힌 행이 초점을 받는다 — 목록이 정지점 행에 tabindex 를 단다(Home·End 와 같은 상태).
    row(50).setAttribute('tabindex', '0')
    act(() => row(50).focus())
    onScreen.add(50)
    onScreen.add(51)
    notify([50, 51], true)
    expect(isCollapsed(50)).toBe(false)
    // 가짜 기하에서 툴바는 늘 화면 위(-5000px)에 있다.
    expect(row(50)).toHaveAttribute('data-toolbar-flip', 'true')
    expect(row(51)).not.toHaveAttribute('data-toolbar-flip')
  })

  test('스크롤 앵커링이 없는 브라우저에서는 창을 켜지 않는다', () => {
    const supports = vi.fn(() => false)
    vi.stubGlobal('CSS', { supports })
    mount(range(1, 150))
    expect(supports).toHaveBeenCalledWith('overflow-anchor', 'auto')
    expect(collapsedIds()).toEqual([])
    expect(FakeObserver.windows).toHaveLength(0)
    cleanup()
    vi.stubGlobal('CSS', { supports: () => true })
    mount(range(1, 150))
    expect(collapsedIds()).not.toEqual([])
  })

  test('펼쳐진 행으로 가기도 콜백을 한 번 부른다', () => {
    mount(range(1, 150))
    const onReady = vi.fn()
    reveal(150, onReady)
    reveal(150, onReady)
    expect(onReady).toHaveBeenCalledTimes(2)
  })
})
