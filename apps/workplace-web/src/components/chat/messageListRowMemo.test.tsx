// 메시지 목록의 행 memo(WP-2543) — 대화를 열면 메시지·상세·읽음 위치가 차례로 도착해 목록이 여러 번 다시 그려지는데,
// 그때마다 50행을 전부 다시 그려 DM 열기가 2초·메인 스레드 1초 정지였다. 입력이 같은 행은 건너뛰고, 건너뛴 행도 눌렀을 때는 최신 동작을 부른다.
// 브라우저 없이 판정되는 렌더 횟수·동작 연결이라 vitest 다(기하·시간은 재지 않는다).
import { act, fireEvent, screen } from '@testing-library/react'
import { http, HttpResponse } from 'msw'
import { useEffect, useState } from 'react'
import { beforeEach, describe, expect, test, vi } from 'vitest'

import { server } from '@/test/msw/server'
import { renderScreen } from '@/test/renderScreen'
import type { ChannelReadState, MessageResponse } from '@/types/messaging'

import { createMessage } from '../../../e2e/factories/messaging.factory'
import { MessageList } from './MessageList'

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
// 서버처럼 최신이 앞(DESC) — 3 은 내 메시지, 나머지는 동료.
const base: MessageResponse[] = [
  createMessage({ id: 3, channelId: CHANNEL_ID, authorId: 1, authorName: '나', body: '셋째', createdAt: '2026-06-06T03:03:00' }),
  createMessage({ id: 2, channelId: CHANNEL_ID, authorId: 2, authorName: '동료', body: '둘째', createdAt: '2026-06-06T03:02:00' }),
  createMessage({ id: 1, channelId: CHANNEL_ID, authorId: 2, authorName: '동료', body: '첫째', createdAt: '2026-06-06T03:01:00' }),
]

type Controls = { rerender: (next: { messages?: MessageResponse[]; onOpenThread?: (id: number) => void; readStates?: ChannelReadState[] }) => void }

// 부모(페이지)가 다시 그려지는 것을 흉내 낸다 — 메시지 배열·콜백은 렌더마다 새로 만들지만 members 는 안정된 참조(페이지의 useMemo)다.
const members = [{ userId: 1, username: '나', name: '나', kind: 'HUMAN' as const }]
// 테스트가 부모를 다시 그리게 하는 손잡이 — 모듈 값에 효과로 건다(props 를 고치지 않는다).
const controls: { current: Controls | null } = { current: null }

function Harness({ onOpenThread }: { onOpenThread: (id: number) => void }) {
  const [state, setState] = useState<{ messages: MessageResponse[]; onOpenThread: (id: number) => void; readStates: ChannelReadState[] }>({ messages: base, onOpenThread, readStates: [] })
  useEffect(() => {
    controls.current = { rerender: (next) => setState((s) => ({ messages: next.messages ?? s.messages, onOpenThread: next.onOpenThread ?? s.onOpenThread, readStates: next.readStates ?? s.readStates })) }
  }, [])
  return (
    <MessageList
      messages={[...state.messages]}
      channelId={CHANNEL_ID}
      currentUserId={1}
      members={members}
      onOpenThread={(id) => state.onOpenThread(id)}
      readStates={state.readStates}
    />
  )
}

function mount(onOpenThread: (id: number) => void = vi.fn()) {
  server.use(http.get('/api/v1/app-links/hosts', () => HttpResponse.json([])), http.get('/api/v1/app-links', () => HttpResponse.json([])))
  renderScreen(<Harness onOpenThread={onOpenThread} />)
}

describe('메시지 행 memo', () => {
  beforeEach(() => {
    renders.ids.length = 0
  })

  test('부모가 다시 그려져도 입력이 같은 행은 다시 그리지 않는다', async () => {
    mount()
    await screen.findByTestId('message-3')
    renders.ids.length = 0
    // 같은 메시지 객체·새 배열·새 콜백으로 두 번 다시 그린다.
    act(() => controls.current!.rerender({ messages: [...base], onOpenThread: vi.fn() }))
    act(() => controls.current!.rerender({ messages: [...base], onOpenThread: vi.fn() }))
    expect(renders.ids).toEqual([])
  })

  test('한 메시지만 바뀌면 그 행만 다시 그린다', async () => {
    mount()
    await screen.findByTestId('message-3')
    renders.ids.length = 0
    act(() => controls.current!.rerender({ messages: [base[0], { ...base[1], body: '둘째(수정)' }, base[2]] }))
    expect(renders.ids).toEqual([2])
    expect(screen.getByTestId('message-body-2')).toHaveTextContent('둘째(수정)')
  })

  // (memo 가 없어도 통과하는 회귀 방지용 — 나중에 행 동작을 낡은 콜백으로 잡는 변경을 막는다.)
  // 행을 건너뛰어도 눌렀을 때는 최신 렌더의 동작을 불러야 한다 — 낡은 콜백을 잡으면 스레드가 엉뚱한 곳으로 열린다.
  test('건너뛴 행도 눌렀을 때는 최신 콜백을 부른다', async () => {
    const stale = vi.fn()
    const latest = vi.fn()
    mount(stale)
    await screen.findByTestId('message-2')
    act(() => controls.current!.rerender({ onOpenThread: latest }))
    fireEvent.click(screen.getByTestId('message-reply-2'))
    expect(latest).toHaveBeenCalledWith(2)
    expect(stale).not.toHaveBeenCalled()
  })

  // DM 읽음 표시 — 목록이 다시 그려질 때마다 읽음 계산이 새 배열을 만들어도 같은 사람·같은 시각이면 그 행을 다시 그리지 않는다.
  test('읽은 사람이 그대로면 읽음 표시가 붙은 행도 다시 그리지 않는다', async () => {
    mount()
    await screen.findByTestId('message-3')
    const read = (readAt: string): ChannelReadState[] => [{ userId: 2, name: '동료', lastReadMessageId: 3, readAt }]
    act(() => controls.current!.rerender({ readStates: read('2026-06-06T03:04:00') }))
    expect(screen.getByTestId('read-receipts')).toBeInTheDocument()
    renders.ids.length = 0
    // 같은 내용을 새 배열·새 메시지 배열로 다시 준다 — 읽음 표시가 붙은 3 번 행도 건너뛴다.
    act(() => controls.current!.rerender({ readStates: read('2026-06-06T03:04:00'), messages: [...base] }))
    expect(renders.ids).toEqual([])
    // 읽은 시각이 바뀌면 그 행만 다시 그린다.
    act(() => controls.current!.rerender({ readStates: read('2026-06-06T03:09:00') }))
    expect(renders.ids).toEqual([3])
  })

  test('수정을 시작하면 그 행만 다시 그린다', async () => {
    mount()
    await screen.findByTestId('message-3')
    renders.ids.length = 0
    fireEvent.click(screen.getByTestId('message-edit-3'))
    expect(await screen.findByTestId('message-3')).toBeInTheDocument()
    expect(renders.ids).toEqual([3])
  })
})
