// MessageList progressive 렌더 테스트(WP-2550) — 채널·DM 을 열 때 끝 15행만 먼저 그리고 나머지를 10행씩 나눠 그리는지 확인한다.
// 브라우저 없이 판정되는 행 수·연속 행 레이아웃·콜백이라 vitest 다(시간·기하는 재지 않는다).
import { act, screen } from '@testing-library/react'
import { http, HttpResponse } from 'msw'
import { useState } from 'react'
import { afterEach, beforeEach, describe, expect, onTestFinished, test, vi } from 'vitest'

import { server } from '@/test/msw/server'
import { renderScreen } from '@/test/renderScreen'
import type { MessageResponse } from '@/types/messaging'

import { createMessage } from '../../../e2e/factories/messaging.factory'
import { MessageList } from './MessageList'

const CHANNEL_ID = 5
const members = [{ userId: 1, username: '나', name: '나', kind: 'HUMAN' as const }]

/** 같은 날·한 작성자의 메시지 n건 — 서버처럼 최신이 앞(DESC), id 는 n..1. */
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

function mount(props: {
  messages: MessageResponse[]
  progressive?: boolean
  progressiveFromStart?: boolean
  ready?: boolean
  onRowsComplete?: (c: boolean) => void
}) {
  server.use(http.get('/api/v1/app-links/hosts', () => HttpResponse.json([])), http.get('/api/v1/app-links', () => HttpResponse.json([])))
  renderScreen(<MessageList channelId={CHANNEL_ID} currentUserId={1} members={members} {...props} />)
}

/**
 * 부모가 다시 그릴 때마다 새 onRowsComplete 함수·새 props 를 주는 테스트 부모 — 콜백 정체성이 바뀌어도 알림이 다시 나가지 않는지(WP-2550),
 * 조회 상태(ready·messages)가 바뀌는 순서를 재현한다. 반환의 update 로 props 를 바꾼다(renderScreen 의 감싸개를 지키려 rerender 대신 상태로).
 */
function mountHarness(initial: { messages: MessageResponse[]; ready?: boolean; markReadReady?: boolean }, calls: boolean[]) {
  server.use(http.get('/api/v1/app-links/hosts', () => HttpResponse.json([])), http.get('/api/v1/app-links', () => HttpResponse.json([])))
  let update: (next: { messages: MessageResponse[]; ready?: boolean }) => void = () => {}
  function Harness() {
    const [props, setProps] = useState(initial)
    update = setProps
    // 매 렌더 새 인라인 함수 — 정체성이 불안정한 콜백.
    return <MessageList channelId={CHANNEL_ID} currentUserId={1} members={members} progressive {...props} onRowsComplete={(c) => calls.push(c)} />
  }
  renderScreen(<Harness />)
  return { update: (next: { messages: MessageResponse[]; ready?: boolean; markReadReady?: boolean }) => act(() => update(next)) }
}

const rowIds = () => screen.queryAllByTestId(/^message-\d+$/).map((el) => el.getAttribute('data-testid'))

/** 읽음 감시가 등록되는 커밋의 대상과 메시지 행 수를 기록한다. */
function trackReadTargets() {
  const observed: { target: string | null; rowCount: number }[] = []
  const observe = vi.spyOn(IntersectionObserver.prototype, 'observe').mockImplementation((target) => {
    if (target.hasAttribute('data-message-id')) {
      observed.push({ target: target.getAttribute('data-testid'), rowCount: rowIds().length })
    }
  })
  onTestFinished(() => observe.mockRestore())
  return observed
}

describe('MessageList progressive', () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['requestAnimationFrame', 'cancelAnimationFrame', 'setTimeout', 'clearTimeout'] })
  })
  afterEach(() => {
    vi.useRealTimers()
  })

  test('progressive shows last 15 rows first, then all', () => {
    mount({ messages: makeMessages(50), progressive: true })
    expect(rowIds()).toHaveLength(15)
    expect(rowIds()).toContain('message-50')
    expect(rowIds()).toContain('message-36')
    expect(rowIds()).not.toContain('message-35')
    for (let i = 0; i < 4; i++) step()
    expect(rowIds()).toHaveLength(50)
  })

  test('start-anchored progressive rendering shows oldest rows first, then keeps chronological order', () => {
    mount({ messages: makeMessages(50), progressive: true, progressiveFromStart: true })
    expect(rowIds()).toHaveLength(15)
    expect(rowIds()[0]).toBe('message-1')
    expect(rowIds()).toContain('message-15')
    expect(rowIds()).not.toContain('message-16')
    step()
    expect(rowIds()).toHaveLength(25)
    expect(rowIds()[0]).toBe('message-1')
    expect(rowIds()[24]).toBe('message-25')
    for (let i = 0; i < 3; i++) step()
    expect(rowIds()).toHaveLength(50)
  })

  test('first visible row keeps continuation layout', () => {
    mount({ messages: makeMessages(50), progressive: true })
    // 36번째(id 36)가 처음 보이는 행 — 전체 기준으로 앞 행과 같은 작성자·같은 날이라 날짜 구분선·작성자 머리가 없다.
    const first = screen.getByTestId('message-36')
    expect(first.textContent).not.toContain('동료')
    expect(screen.queryByTestId('date-divider')).toBeNull()
  })

  test('same first row shows author header and date divider when rendered non-progressively (positive control)', () => {
    // 위 단언이 의미 있으려면 같은 행이 앞 행 없이 처음 보일 때는 머리·구분선이 실제로 나와야 한다 — 전체 그리기 때의 첫 행(id 1)으로 확인.
    mount({ messages: makeMessages(50) })
    expect(screen.getByTestId('message-1').textContent).toContain('동료')
    expect(screen.getByTestId('date-divider')).toBeInTheDocument()
  })

  test('non-progressive renders all at once', () => {
    mount({ messages: makeMessages(50) })
    expect(rowIds()).toHaveLength(50)
  })

  test('unstable onRowsComplete callback does not re-fire', () => {
    const calls: boolean[] = []
    const { update } = mountHarness({ messages: makeMessages(50) }, calls)
    // 부모가 같은 내용으로 여러 번 다시 그려 매번 새 콜백이 내려가도(complete 는 그대로 false) 알림은 나가지 않는다.
    update({ messages: makeMessages(50) })
    update({ messages: makeMessages(50) })
    expect(calls).toEqual([false])
    for (let i = 0; i < 4; i++) step()
    expect(calls).toEqual([false, true])
    update({ messages: makeMessages(50) })
    expect(calls).toEqual([false, true])
  })

  test('ready=false 로 로딩 중이면 완료(true)를 알리지 않고, 도착한 50건을 다 그린 뒤에야 true 를 알린다', () => {
    const calls: boolean[] = []
    const { update } = mountHarness({ messages: [], ready: false }, calls)
    expect(calls).toEqual([false])
    // 메시지가 도착하는 렌더 — 아직 15행만 그려졌으니 true 가 나가면 안 된다.
    update({ messages: makeMessages(50), ready: true })
    expect(rowIds()).toHaveLength(15)
    expect(calls).not.toContain(true)
    for (let i = 0; i < 4; i++) step()
    expect(rowIds()).toHaveLength(50)
    expect(calls).toEqual([false, true])
  })

  test('markReadReady가 false인 동안은 마지막 행을 읽음 감시 대상으로 등록하지 않는다', () => {
    const observed = trackReadTargets()
    const { update } = mountHarness({ messages: makeMessages(50), ready: true, markReadReady: false }, [])
    for (let i = 0; i < 4; i++) step()
    expect(rowIds()).toHaveLength(50)
    expect(observed).toEqual([])

    update({ messages: makeMessages(50), ready: true, markReadReady: true })
    expect(observed).toEqual([{ target: 'message-50', rowCount: 50 }])
  })

  test('조회가 끝난 빈 목록에 50건이 도착하면 외부 준비 상태가 참이어도 모든 행을 그린 뒤 감시한다', () => {
    const observed = trackReadTargets()
    const calls: boolean[] = []
    const { update } = mountHarness({ messages: [], ready: true, markReadReady: true }, calls)
    expect(calls).toEqual([true])
    expect(observed).toEqual([])

    update({ messages: makeMessages(50), ready: true, markReadReady: true })
    expect(rowIds()).toHaveLength(15)
    expect(rowIds()).toContain('message-50')
    expect(observed).toEqual([])

    for (let i = 0; i < 4; i++) step()
    expect(observed).toEqual([{ target: 'message-50', rowCount: 50 }])
  })

  test('조회가 끝난 빈 대화는 곧바로 완료(true)를 알린다', () => {
    const calls: boolean[] = []
    const { update } = mountHarness({ messages: [], ready: false }, calls)
    update({ messages: [], ready: true })
    expect(calls).toEqual([false, true])
  })

  test('onRowsComplete reports false then true', () => {
    const onRowsComplete = vi.fn()
    mount({ messages: makeMessages(50), progressive: true, onRowsComplete })
    expect(onRowsComplete.mock.calls.map((c) => c[0])).toEqual([false])
    for (let i = 0; i < 4; i++) step()
    expect(onRowsComplete.mock.calls.map((c) => c[0])).toEqual([false, true])
  })
})
