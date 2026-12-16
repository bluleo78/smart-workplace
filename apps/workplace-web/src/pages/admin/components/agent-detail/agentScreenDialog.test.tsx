// 작업 화면 창(WP-1277) — 가짜 소켓으로 서버 프레임을 넣어 「입력 허용」 단추가 실행 환경 허용·연결 상태에 따라 보이는지,
// 세션을 못 열거나 끊기면 이유와 「다시 연결」이 뜨는지 본다. 터미널(xterm)은 jsdom 에서 그릴 수 없어 빈 가짜로 바꾼다.
import { act, screen } from '@testing-library/react'
import { http, HttpResponse } from 'msw'
import { useEffect, useState } from 'react'
import { describe, expect, test, vi } from 'vitest'

import { renderScreen } from '@/test/renderScreen'

import { AgentScreenDialog } from './AgentScreenDialog'

vi.mock('@xterm/xterm', () => ({
  Terminal: class {
    cols = 100
    rows = 30
    options = {}
    open() {}
    write() {}
    focus() {}
    dispose() {}
    loadAddon() {}
    onData() {
      return { dispose() {} }
    }
  },
}))
vi.mock('@xterm/addon-fit', () => ({ FitAddon: class { fit() {} dispose() {} } }))

/** 브라우저 WebSocket 대신 — 테스트가 서버 프레임을 넣고, 보낸 프레임을 읽는다. */
class FakeSocket {
  static last: FakeSocket | null = null
  readyState = 1
  binaryType = 'blob'
  sent: unknown[] = []
  onmessage: ((e: { data: unknown }) => void) | null = null
  onclose: (() => void) | null = null
  readonly url: string
  constructor(url: string) {
    this.url = url
    FakeSocket.last = this
  }
  send(d: unknown) {
    this.sent.push(d)
  }
  close() {}
  frame(o: unknown) {
    act(() => this.onmessage?.({ data: JSON.stringify(o) }))
  }
}

const session = http.post('/api/v1/admin/agents/100/screen-sessions', () =>
  HttpResponse.json({ sessionId: 's-1', ticket: 'tk 1', expiresAt: '2026-11-03T00:00:30Z' }, { status: 201 }),
)

/** 일하는 칸 키를 연 뒤에 바꿀 수 있게 상태로 든 창 — AI 가 쉬다가 일을 시작하는 경우를 setWorking 으로 흉내 낸다(WP-2827 리뷰 후속). */
let setWorking: (keys: string[]) => void = () => {}
// openSocket 은 연결 효과의 의존값이라 렌더마다 새 함수면 다시 연결된다 — 모듈 한 곳에 둔다.
const openFakeSocket = (url: string) => new FakeSocket(url) as unknown as WebSocket
function WorkingHarness({ initial }: { initial: string[] }) {
  const [keys, setKeys] = useState(initial)
  // 렌더 중에 모듈 변수를 바꾸지 않게 효과에서 넘긴다(react-hooks/globals).
  useEffect(() => {
    setWorking = setKeys
  }, [])
  return <AgentScreenDialog agentUserId={100} agentName="Kodi" open onOpenChange={() => {}} workingKeys={keys} openSocket={openFakeSocket} />
}

function open(handlers = [session], workingKeys: string[] = []) {
  FakeSocket.last = null
  return renderScreen(<WorkingHarness initial={workingKeys} />, { handlers })
}

async function socket() {
  await vi.waitFor(() => expect(FakeSocket.last).not.toBeNull())
  return FakeSocket.last!
}

describe('AgentScreenDialog', () => {
  test('opens the socket with the one-time ticket only (no JWT) and shows connecting → attached view-only', async () => {
    open()
    const ws = await socket()
    expect(ws.url).toBe(`ws://${window.location.host}/api/v1/admin/agent-screen?ticket=tk%201`)
    expect(screen.getByTestId('agent-screen-status')).toHaveTextContent('연결 중')
    ws.frame({ type: 'status', state: 'attached' })
    ws.frame({ type: 'input', enabled: false, allowed: true })
    expect(screen.getByTestId('agent-screen-status')).toHaveTextContent('보기 전용')
    expect(screen.getByTestId('agent-screen-input-on')).toBeInTheDocument()
  })

  test('hides 입력 허용 when the location does not allow input (and for an old runner without the flag)', async () => {
    open()
    const ws = await socket()
    ws.frame({ type: 'status', state: 'attached' })
    ws.frame({ type: 'input', enabled: false, allowed: false })
    expect(screen.queryByTestId('agent-screen-input-on')).not.toBeInTheDocument()
    ws.frame({ type: 'input', enabled: false })
    expect(screen.queryByTestId('agent-screen-input-on')).not.toBeInTheDocument()
  })

  test('input band appears only after the server confirms input, and asks before sending', async () => {
    const { user } = open()
    const ws = await socket()
    ws.frame({ type: 'status', state: 'attached' })
    ws.frame({ type: 'input', enabled: false, allowed: true })
    await user.click(screen.getByTestId('agent-screen-input-on'))
    expect(await screen.findByTestId('agent-screen-input-confirm')).toHaveTextContent('AI 의 비밀값에 닿을 수 있습니다')
    await user.click(screen.getByRole('button', { name: '입력 허용' }))
    expect(ws.sent).toContainEqual(JSON.stringify({ type: 'input', enabled: true }))
    // 서버가 아직 켜지 않았다 — 띠 없음
    expect(screen.queryByTestId('agent-screen-input-band')).not.toBeInTheDocument()
    ws.frame({ type: 'input', enabled: true, allowed: true })
    expect(screen.getByTestId('agent-screen-input-band')).toHaveTextContent('입력 중 — 치는 키가 AI 화면에 그대로 갑니다.')
    ws.frame({ type: 'error', message: '다른 관리자가 이미 입력 중입니다' })
    expect(screen.getByRole('alert')).toHaveTextContent('다른 관리자가 이미 입력 중입니다')
  })

  test('창 탭은 고른 창만 밑줄 켜짐 모양이고, 다른 창을 고르면 따라 옮겨 간다 (WP-2166·WP-2827)', async () => {
    open()
    const ws = await socket()
    ws.frame({ type: 'status', state: 'attached' })
    const win = (index: number, active: boolean) => ({ index, name: 'w' + index, width: 100, height: 30, active })
    ws.frame({ type: 'windows', items: [win(0, true), win(1, false)] })
    const look = () => {
      for (const tab of screen.getAllByRole('tab')) {
        const on = tab.getAttribute('aria-selected') === 'true'
        expect(tab).toHaveClass(on ? 'border-primary' : 'border-transparent')
        expect(tab).toHaveClass(on ? 'text-foreground' : 'text-muted-foreground')
        expect(tab).not.toHaveClass(on ? 'border-transparent' : 'border-primary')
      }
    }
    expect(screen.getAllByRole('tab').map((t) => t.getAttribute('aria-selected'))).toEqual(['true', 'false'])
    look()
    ws.frame({ type: 'windows', items: [win(0, false), win(1, true)] })
    expect(screen.getAllByRole('tab').map((t) => t.getAttribute('aria-selected'))).toEqual(['false', 'true'])
    look()
  })

  test('shows the server reason when the session cannot open', async () => {
    open([
      http.post('/api/v1/admin/agents/100/screen-sessions', () => HttpResponse.json({ message: '실행 중인 AI 만 작업 화면을 볼 수 있어요' }, { status: 409 })),
    ])
    expect(await screen.findByTestId('agent-screen-ended')).toHaveTextContent('실행 중인 AI 만 작업 화면을 볼 수 있어요')
  })

  test('shows the reason when the screen ends and 다시 연결 opens a new session', async () => {
    const { user } = open()
    const ws = await socket()
    ws.frame({ type: 'status', state: 'ended', reason: 'AI 작업 공간이 떠 있지 않습니다' })
    expect(screen.getByTestId('agent-screen-ended')).toHaveTextContent('AI 작업 공간이 떠 있지 않습니다')
    FakeSocket.last = null
    await user.click(screen.getByRole('button', { name: '다시 연결' }))
    expect(await socket()).not.toBe(ws)
    expect(screen.getByTestId('agent-screen-status')).toHaveTextContent('연결 중')
  })

  test('머리는 한 줄 — 데스크톱 제목과 글자 없는 아이콘 닫기 단추', async () => {
    open()
    await socket()
    expect(screen.getByRole('dialog')).toHaveAccessibleName('작업 화면 · Kodi')
    const close = screen.getByRole('button', { name: '닫기' })
    expect(close.textContent).toBe('')
  })

  test('상태 알약 하나가 연결 중 → 보기 전용 → 입력 중 → 끊김을 점 색과 함께 보인다', async () => {
    open()
    const ws = await socket()
    const pill = () => screen.getByTestId('agent-screen-status')
    const dot = () => pill().querySelector('[data-testid="agent-screen-status-dot"]')!
    expect(pill()).toHaveTextContent('연결 중')
    expect(dot()).toHaveClass('bg-muted-foreground')
    ws.frame({ type: 'status', state: 'attached' })
    ws.frame({ type: 'input', enabled: false, allowed: true })
    expect(pill()).toHaveTextContent('보기 전용')
    expect(dot()).toHaveClass('bg-success')
    ws.frame({ type: 'input', enabled: true, allowed: true })
    expect(pill()).toHaveTextContent('입력 중')
    expect(dot()).toHaveClass('bg-success')
    ws.frame({ type: 'status', state: 'ended', reason: '끝' })
    expect(pill()).toHaveTextContent('끊김')
    expect(dot()).toHaveClass('bg-destructive')
  })

  describe('칸 탭', () => {
    const win = (index: number, name: string, active: boolean) => ({ index, name, width: 100, height: 30, active })
    const pane = (id: string, key: string, active: boolean) => ({ id, key, active })
    const panesFrame = [pane('%1', 'WD', true), pane('%2', 'WP', false)]
    const paneSends = (ws: FakeSocket) => ws.sent.filter((s) => typeof s === 'string' && JSON.parse(s as string).type === 'pane')
    const names = () => screen.getAllByRole('tab').map((t) => t.textContent)

    /** 연결 → 작업 창(0)·알림 창(1) → 작업 창의 칸 목록까지 받은 상태 */
    async function attachedWithPanes(workingKeys: string[], panes = panesFrame) {
      const ctx = open([session], workingKeys)
      const ws = await socket()
      ws.frame({ type: 'status', state: 'attached' })
      ws.frame({ type: 'windows', items: [win(0, 'work', true), win(1, 'events', false)] })
      ws.frame({ type: 'panes', items: panes })
      return { ...ctx, ws }
    }

    test('일하는 칸이 맨 앞, 점이 붙고, 알림 창 탭이 뒤따른다', async () => {
      await attachedWithPanes(['WP'])
      expect(names()).toEqual(['WP', 'WD', '알림'])
      const [wp, wd] = screen.getAllByRole('tab')
      expect(wp.querySelector('[data-working]')).toHaveClass('bg-success')
      expect(wd.querySelector('[data-working]')).toBeNull()
    })

    test('일하는 칸이 없으면 점 없이 첫 칸이 고른 탭이다', async () => {
      const { ws } = await attachedWithPanes([])
      expect(names()).toEqual(['WD', 'WP', '알림'])
      expect(screen.getByRole('tab', { name: 'WD' })).toHaveAttribute('aria-selected', 'true')
      expect(document.querySelector('[data-working]')).toBeNull()
      // active 는 tmux 포커스일 뿐 확대 여부가 아니다 — 첫 칸에도 정확히 한 번 보낸다
      expect(paneSends(ws)).toEqual([JSON.stringify({ type: 'pane', id: '%1' })])
    })

    test('처음 칸 목록을 받으면 일하는 칸을 한 번만 고르고, 같은 목록을 또 받아도 다시 보내지 않는다', async () => {
      const { ws } = await attachedWithPanes(['WP'])
      expect(paneSends(ws)).toEqual([JSON.stringify({ type: 'pane', id: '%2' })])
      ws.frame({ type: 'panes', items: panesFrame })
      expect(paneSends(ws)).toHaveLength(1)
      // 관리자가 다른 칸을 고른 뒤 주기로 오는 목록에도 끌려가지 않는다
      ws.frame({ type: 'panes', items: [pane('%1', 'WD', true), pane('%2', 'WP', false)] })
      expect(paneSends(ws)).toHaveLength(1)
    })

    test('일하는 칸이 이미 active 여도 pane 을 정확히 한 번 보낸다(active 는 포커스일 뿐 확대 여부가 아니다)', async () => {
      const { ws } = await attachedWithPanes(['WP'], [pane('%1', 'WD', false), pane('%2', 'WP', true)])
      expect(paneSends(ws)).toEqual([JSON.stringify({ type: 'pane', id: '%2' })])
      ws.frame({ type: 'panes', items: [pane('%1', 'WD', false), pane('%2', 'WP', true)] })
      expect(paneSends(ws)).toHaveLength(1)
    })

    test('다시 연결하면 처음 고르기를 한 번 더 한다', async () => {
      const { ws, user } = await attachedWithPanes(['WP'])
      expect(paneSends(ws)).toHaveLength(1)
      ws.frame({ type: 'status', state: 'ended', reason: '끝' })
      FakeSocket.last = null
      await user.click(screen.getByRole('button', { name: '다시 연결' }))
      const ws2 = await socket()
      ws2.frame({ type: 'status', state: 'attached' })
      ws2.frame({ type: 'windows', items: [win(0, 'work', true), win(1, 'events', false)] })
      ws2.frame({ type: 'panes', items: panesFrame })
      expect(paneSends(ws2)).toEqual([JSON.stringify({ type: 'pane', id: '%2' })])
    })

    test('칸 탭을 누르면 그 칸을 고른다', async () => {
      const { ws, user } = await attachedWithPanes(['WP'])
      ws.sent.length = 0
      await user.click(screen.getByRole('tab', { name: 'WD' }))
      expect(ws.sent).toEqual([JSON.stringify({ type: 'pane', id: '%1' })])
    })

    test('쉬는 중에 열어 첫 칸을 고른 뒤 일하는 칸이 처음 생기면 그 칸으로 한 번 다시 고른다 (WP-2827 리뷰 후속)', async () => {
      const { ws } = await attachedWithPanes([])
      expect(paneSends(ws)).toEqual([JSON.stringify({ type: 'pane', id: '%1' })])
      // 일하는 칸이 아직 없는 동안 주기로 오는 목록에는 첫 칸을 또 보내지 않는다
      ws.frame({ type: 'panes', items: panesFrame })
      expect(paneSends(ws)).toHaveLength(1)
      act(() => setWorking(['WP']))
      expect(paneSends(ws)).toEqual([JSON.stringify({ type: 'pane', id: '%1' }), JSON.stringify({ type: 'pane', id: '%2' })])
      expect(screen.getByRole('tab', { name: 'WP' })).toHaveAttribute('aria-selected', 'false')
      // 다시 고른 뒤에는 끝 — 일하는 칸이 바뀌거나 목록이 또 와도 보내지 않는다
      act(() => setWorking(['WD']))
      ws.frame({ type: 'panes', items: panesFrame })
      expect(paneSends(ws)).toHaveLength(2)
    })

    test('입력을 켠 뒤에는 일하는 칸이 생겨도 칸을 옮기지 않는다 — 치는 키가 다른 칸으로 가지 않게', async () => {
      const { ws } = await attachedWithPanes([])
      ws.frame({ type: 'input', enabled: true, allowed: true })
      act(() => setWorking(['WP']))
      expect(paneSends(ws)).toEqual([JSON.stringify({ type: 'pane', id: '%1' })])
    })

    test('골라 둔 첫 칸에서 다른 칸으로 옮겨 간 뒤에는 일하는 칸이 생겨도 다시 고르지 않는다', async () => {
      const { ws } = await attachedWithPanes([])
      // 첫 칸(%1)이 active 인 것을 본 뒤 tmux 키로 %3 으로 옮겼다
      ws.frame({ type: 'panes', items: [pane('%1', 'WD', false), pane('%2', 'WP', false), pane('%3', 'WX', true)] })
      act(() => setWorking(['WP']))
      expect(paneSends(ws)).toEqual([JSON.stringify({ type: 'pane', id: '%1' })])
    })

    test('첫 칸을 보낸 직후 아직 옛 active 를 알려 오는 목록에는 다시 고르기를 끝내지 않는다', async () => {
      // 처음 목록에서 active 는 %2 — 첫 칸 %1 을 보냈지만 runner 가 아직 반영하지 않은 목록이 한 번 더 온다
      const stale = [pane('%1', 'WD', false), pane('%2', 'WP', true)]
      const { ws } = await attachedWithPanes([], stale)
      expect(paneSends(ws)).toEqual([JSON.stringify({ type: 'pane', id: '%1' })])
      ws.frame({ type: 'panes', items: stale })
      // 아직 끝나지 않았다 — 일하는 칸이 생기면 그 칸으로 다시 고른다
      act(() => setWorking(['WP']))
      expect(paneSends(ws)).toEqual([JSON.stringify({ type: 'pane', id: '%1' }), JSON.stringify({ type: 'pane', id: '%2' })])
    })

    test('관리자가 탭을 누른 뒤에는 일하는 칸이 생겨도 자동으로 고르지 않는다', async () => {
      const { ws, user } = await attachedWithPanes([])
      await user.click(screen.getByRole('tab', { name: 'WP' }))
      ws.sent.length = 0
      act(() => setWorking(['WD']))
      ws.frame({ type: 'panes', items: panesFrame })
      expect(paneSends(ws)).toEqual([])
    })

    test('창 탭으로 처음 보는 창에 옮긴 뒤에도 그 창 칸을 자동으로 확대하지 않는다', async () => {
      const { ws, user } = await attachedWithPanes([])
      await user.click(screen.getByRole('tab', { name: '알림' }))
      ws.sent.length = 0
      ws.frame({ type: 'windows', items: [win(0, 'work', false), win(1, 'events', true)] })
      ws.frame({ type: 'panes', items: [pane('%7', 'WX', false), pane('%8', 'WY', false)] })
      expect(paneSends(ws)).toEqual([])
    })

    /** 알림 창(1)으로 옮겨 간 상태 — 작업 창 칸 기억은 남아 탭이 사라지지 않는다 */
    async function inEventsWindow() {
      const ctx = await attachedWithPanes(['WP'])
      ctx.ws.frame({ type: 'windows', items: [win(0, 'work', false), win(1, 'events', true)] })
      ctx.ws.frame({ type: 'panes', items: [pane('%9', '', true)] })
      expect(names()).toEqual(['WP', 'WD', '알림'])
      expect(screen.getByRole('tab', { name: '알림' })).toHaveAttribute('aria-selected', 'true')
      ctx.ws.sent.length = 0
      return ctx
    }

    test('다른 창에 있을 때 칸 탭을 누르면 window 만 보내고, 그 창이 지금 창이 되면 pane 을 한 번 보낸다', async () => {
      const { ws, user } = await inEventsWindow()
      await user.click(screen.getByRole('tab', { name: 'WP' }))
      expect(ws.sent).toEqual([JSON.stringify({ type: 'window', index: 0 })])
      // 아직 옛 창(1)이 지금 창인 windows 프레임에는 보내지 않는다
      ws.frame({ type: 'windows', items: [win(0, 'work', false), win(1, 'events', true)] })
      expect(paneSends(ws)).toEqual([])
      ws.frame({ type: 'windows', items: [win(0, 'work', true), win(1, 'events', false)] })
      expect(ws.sent).toEqual([JSON.stringify({ type: 'window', index: 0 }), JSON.stringify({ type: 'pane', id: '%2' })])
      // 대기는 비워졌다 — 같은 프레임을 또 받아도 더 보내지 않는다
      ws.frame({ type: 'windows', items: [win(0, 'work', true), win(1, 'events', false)] })
      expect(paneSends(ws)).toHaveLength(1)
    })

    test('창 번호 있는 칸 목록을 받은 연결에서는 다른 창 칸 탭을 누르면 window 를 붙인 pane 하나만 보낸다', async () => {
      const { ws, user } = await attachedWithPanes(['WP'])
      ws.frame({ type: 'panes', window: 0, items: panesFrame })
      ws.frame({ type: 'windows', items: [win(0, 'work', false), win(1, 'events', true)] })
      ws.frame({ type: 'panes', window: 1, items: [pane('%9', '', true)] })
      expect(names()).toEqual(['WP', 'WD', '알림'])
      ws.sent.length = 0
      await user.click(screen.getByRole('tab', { name: 'WP' }))
      expect(ws.sent).toEqual([JSON.stringify({ type: 'pane', id: '%2', window: 0 })])
      // 창이 바뀌었다는 windows 프레임이 와도 pane 을 또 보내지 않는다(대기 칸이 없다)
      ws.frame({ type: 'windows', items: [win(0, 'work', true), win(1, 'events', false)] })
      expect(ws.sent).toHaveLength(1)
    })

    test('창 번호 있는 연결에서도 같은 창 칸 탭은 window 없이 pane 만 보낸다', async () => {
      const { ws, user } = await attachedWithPanes(['WP'])
      ws.frame({ type: 'panes', window: 0, items: panesFrame })
      ws.sent.length = 0
      await user.click(screen.getByRole('tab', { name: 'WD' }))
      expect(ws.sent).toEqual([JSON.stringify({ type: 'pane', id: '%1' })])
    })

    test('다시 연결하면 창 번호를 안다는 기억을 버리고 옛 흐름으로 돌아간다', async () => {
      const { ws, user } = await inEventsWindow()
      ws.frame({ type: 'panes', window: 1, items: [pane('%9', '', true)] })
      ws.frame({ type: 'status', state: 'ended', reason: '끝' })
      FakeSocket.last = null
      await user.click(screen.getByRole('button', { name: '다시 연결' }))
      const ws2 = await socket()
      ws2.frame({ type: 'status', state: 'attached' })
      ws2.frame({ type: 'windows', items: [win(0, 'work', true), win(1, 'events', false)] })
      ws2.frame({ type: 'panes', items: panesFrame })
      ws2.frame({ type: 'windows', items: [win(0, 'work', false), win(1, 'events', true)] })
      ws2.frame({ type: 'panes', items: [pane('%9', '', true)] })
      ws2.sent.length = 0
      await user.click(screen.getByRole('tab', { name: 'WP' }))
      expect(ws2.sent).toEqual([JSON.stringify({ type: 'window', index: 0 })])
    })

    test('대기 중 다른 창 탭을 누르면 대기를 버린다 — 이후 작업 창이 active 가 되어도 pane 을 보내지 않는다', async () => {
      const { ws, user } = await inEventsWindow()
      await user.click(screen.getByRole('tab', { name: 'WP' }))
      await user.click(screen.getByRole('tab', { name: '알림' }))
      ws.frame({ type: 'windows', items: [win(0, 'work', true), win(1, 'events', false)] })
      expect(paneSends(ws)).toEqual([])
    })

    test('대기 중 다시 연결하면 대기를 버린다', async () => {
      const { ws, user } = await inEventsWindow()
      await user.click(screen.getByRole('tab', { name: 'WP' }))
      ws.frame({ type: 'status', state: 'ended', reason: '끝' })
      FakeSocket.last = null
      await user.click(screen.getByRole('button', { name: '다시 연결' }))
      const ws2 = await socket()
      ws2.frame({ type: 'status', state: 'attached' })
      ws2.frame({ type: 'windows', items: [win(0, 'work', false), win(1, 'events', true)] })
      ws2.frame({ type: 'windows', items: [win(0, 'work', true), win(1, 'events', false)] })
      expect(paneSends(ws2)).toEqual([])
    })

    test('칸 목록이 없는 옛 이미지는 창 탭 작업·알림을 그대로 쓴다', async () => {
      const { user } = open()
      const ws = await socket()
      ws.frame({ type: 'status', state: 'attached' })
      ws.frame({ type: 'windows', items: [win(0, 'work', true), win(1, 'events', false)] })
      expect(names()).toEqual(['작업', '알림'])
      ws.sent.length = 0
      await user.click(screen.getByRole('tab', { name: '알림' }))
      expect(ws.sent).toEqual([JSON.stringify({ type: 'window', index: 1 })])
    })

    test('탭이 하나뿐이면(창 하나뿐인 옛 이미지) 탭 줄을 감춘다', async () => {
      open()
      const ws = await socket()
      ws.frame({ type: 'status', state: 'attached' })
      ws.frame({ type: 'windows', items: [win(0, 'work', true)] })
      expect(screen.queryByRole('tablist')).not.toBeInTheDocument()
      ws.frame({ type: 'windows', items: [win(0, 'work', true), win(1, 'events', false)] })
      expect(screen.getByRole('tablist')).toBeInTheDocument()
    })
  })
})
