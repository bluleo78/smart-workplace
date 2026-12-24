// 메시지 목록 키보드 이동(WP-3165) — 목록은 Tab 정지점 하나이고 방향키로 행을 옮긴다.
// tabindex·role·초점 이동은 DOM 만으로 판정되므로 vitest 다(실제 Tab 순서·스크롤 위치는 E2E).
import { act, fireEvent, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { useEffect, useState } from 'react'
import { beforeEach, describe, expect, test, vi } from 'vitest'

import { focusRow } from '@/hooks/useListFocusRescue'
import { renderScreen } from '@/test/renderScreen'
import type { MessageResponse } from '@/types/messaging'

import { createMessage } from '../../../e2e/factories/messaging.factory'
import { MessageList } from './MessageList'

const shell = vi.hoisted(() => ({ touch: false }))
vi.mock('@/hooks/useIsTouchShell', () => ({ useIsTouchShell: () => shell.touch }))

const CHANNEL_ID = 5
const message = (id: number, authorId: number, body: string, minute: number): MessageResponse =>
  createMessage({
    id,
    channelId: CHANNEL_ID,
    authorId,
    authorName: authorId === 1 ? '나' : '동료',
    body,
    createdAt: `2026-06-06T03:0${minute}:00`,
  })
// 서버처럼 최신이 앞(DESC) — 3 은 내 메시지, 나머지는 동료.
const base = [message(3, 1, '셋째', 3), message(2, 2, '둘째 https://example.com/a', 2), message(1, 2, '첫째', 1)]

type Props = { messages: MessageResponse[]; rovingKey?: number }
const controls: { current: ((next: Partial<Props>) => void) | null } = { current: null }
const members = [{ userId: 1, username: '나', name: '나', kind: 'HUMAN' as const }]

function Harness() {
  const [state, setState] = useState<Props>({ messages: base })
  useEffect(() => {
    controls.current = (next) => setState((s) => ({ ...s, ...next }))
  }, [])
  return (
    <>
      <button type="button">앞</button>
      <MessageList
        messages={state.messages}
        rovingKey={state.rovingKey}
        channelId={CHANNEL_ID}
        currentUserId={1}
        members={members}
        onOpenThread={() => {}}
      />
      <button type="button">뒤</button>
    </>
  )
}

async function mount() {
  renderScreen(<Harness />)
  await screen.findByTestId('message-3')
}

const row = (id: number) => screen.getByTestId(`message-${id}`)
/** 정지점(tabindex=0)인 행의 메시지 id — 정확히 하나여야 한다. */
const stops = () =>
  Array.from(screen.getByTestId('message-list').querySelectorAll('[data-message-id][tabindex="0"]')).map((el) =>
    Number(el.getAttribute('data-message-id')),
  )
const inner = (el: HTMLElement) => Array.from(el.querySelectorAll<HTMLElement>('button, a[href]'))
const focus = (el: HTMLElement) => act(() => el.focus())
const key = (el: Element, k: string, init: KeyboardEventInit = {}) => {
  let notPrevented = true
  act(() => {
    notPrevented = fireEvent.keyDown(el, { key: k, ...init })
  })
  return notPrevented
}
const rerender = (next: Partial<Props>) => act(() => controls.current!(next))

describe('메시지 목록 키보드 이동', () => {
  beforeEach(() => {
    shell.touch = false
  })

  test('초점 전에는 마지막 행만 tabindex=0, 나머지 행은 tabindex 없음', async () => {
    await mount()
    expect(row(3)).toHaveAttribute('tabindex', '0')
    expect(row(2)).not.toHaveAttribute('tabindex')
    expect(row(1)).not.toHaveAttribute('tabindex')
  })

  test('모든 행 안 button·a 는 tabindex=-1', async () => {
    await mount()
    const elements = [1, 2, 3].flatMap((id) => inner(row(id)))
    expect(elements.some((el) => el.tagName === 'A')).toBe(true)
    elements.forEach((el) => expect(el).toHaveAttribute('tabindex', '-1'))
  })

  test('목록은 role=list 이름 「메시지」, 행은 listitem. 0건이면 달지 않는다', async () => {
    await mount()
    const list = screen.getByRole('list', { name: '메시지 목록' })
    expect(list).toBe(screen.getByTestId('message-list'))
    ;[1, 2, 3].forEach((id) => expect(row(id)).toHaveAttribute('role', 'listitem'))
    rerender({ messages: [] })
    expect(list).not.toHaveAttribute('role')
    expect(list).not.toHaveAttribute('aria-label')
  })

  test('↑↓ 로 옮기고 끝에서는 멈추며 Home/End 로 처음·마지막', async () => {
    await mount()
    focus(row(3))
    expect(key(row(3), 'ArrowUp')).toBe(false)
    expect(row(2)).toHaveFocus()
    expect(stops()).toEqual([2])
    key(row(2), 'Home')
    expect(row(1)).toHaveFocus()
    expect(key(row(1), 'ArrowUp')).toBe(false)
    expect(row(1)).toHaveFocus()
    key(row(1), 'ArrowDown')
    expect(row(2)).toHaveFocus()
    key(row(2), 'End')
    expect(row(3)).toHaveFocus()
    expect(stops()).toEqual([3])
  })

  test('수정자 키·조합 중에는 옮기지 않는다', async () => {
    await mount()
    focus(row(3))
    expect(key(row(3), 'ArrowUp', { shiftKey: true })).toBe(true)
    expect(key(row(3), 'ArrowUp', { metaKey: true })).toBe(true)
    expect(key(row(3), 'ArrowUp', { isComposing: true })).toBe(true)
    expect(row(3)).toHaveFocus()
  })

  test('Enter 면 행 안 첫 요소(아바타 제외)에 초점, 그 행만 tabindex 가 풀리고 Esc 로 행 복귀', async () => {
    await mount()
    focus(row(1))
    expect(key(row(1), 'Enter')).toBe(false)
    // 타인 첫 줄 — 아바타(원래 -1)를 건너뛴 이름 트리거.
    const name = screen.getAllByRole('button', { name: '동료' }).find((el) => !el.hasAttribute('tabindex'))!
    expect(name).toHaveFocus()
    expect(inner(row(1))[0]).toHaveAttribute('tabindex', '-1')
    expect(inner(row(3)).every((el) => el.getAttribute('tabindex') === '-1')).toBe(true)
    expect(key(name, 'Escape')).toBe(false)
    expect(row(1)).toHaveFocus()
    expect(inner(row(1)).every((el) => el.getAttribute('tabindex') === '-1')).toBe(true)
  })

  test('Tab 은 행에서 목록 밖으로, 행 안 마지막 요소에서도 목록 밖으로 간다', async () => {
    const user = userEvent.setup()
    await mount()
    focus(row(1))
    await user.tab()
    expect(screen.getByRole('button', { name: '뒤' })).toHaveFocus()
    await user.tab({ shift: true })
    expect(row(1)).toHaveFocus()
    await user.tab({ shift: true })
    expect(screen.getByRole('button', { name: '앞' })).toHaveFocus()
    focus(row(1))
    key(row(1), 'Enter')
    const last = inner(row(1)).at(-1)!
    focus(last)
    await user.tab()
    expect(screen.getByRole('button', { name: '뒤' })).toHaveFocus()
    expect(stops()).toEqual([1])
    expect(inner(row(1)).every((el) => el.getAttribute('tabindex') === '-1')).toBe(true)
  })

  test('새 메시지를 다시 그려도 초점 둔 행이 tabindex=0 유지', async () => {
    await mount()
    focus(row(2))
    focus(screen.getByRole('button', { name: '뒤' }))
    rerender({ messages: [message(4, 2, '넷째', 4), ...base] })
    await waitFor(() => expect(inner(row(4)).every((el) => el.getAttribute('tabindex') === '-1')).toBe(true))
    expect(stops()).toEqual([2])
  })

  test('초점 둔 행이 사라지면 같은 자리의 행이 정지점이 된다', async () => {
    await mount()
    rerender({ messages: [message(4, 2, '넷째', 4), ...base] })
    await waitFor(() => expect(stops()).toEqual([4]))
    focus(row(2))
    focus(screen.getByRole('button', { name: '뒤' }))
    // 2 를 뺀다 — 같은 자리(둘째)에 오는 3 이어야 하고 마지막 행 4 가 아니다.
    rerender({ messages: [message(4, 2, '넷째', 4), ...base.filter((m) => m.id !== 2)] })
    await waitFor(() => expect(stops()).toEqual([3]))
  })

  test('Enter 를 누르고 있을 때의 자동 반복은 들어간 요소를 누르지 않고, 다시 누른 Enter 는 그대로 동작한다', async () => {
    await mount()
    focus(row(1))
    key(row(1), 'Enter')
    const entered = document.activeElement as HTMLElement
    expect(entered).not.toBe(row(1))
    expect(key(entered, 'Enter', { repeat: true })).toBe(false)
    expect(key(entered, 'Enter', { repeat: true })).toBe(false)
    expect(key(entered, 'Enter')).toBe(true)
    // 새로 누른 뒤의 반복은 브라우저 기본 동작이다.
    expect(key(entered, 'Enter', { repeat: true })).toBe(true)
  })

  test('누른 채인 Enter 의 반복은 들어간 요소의 자체 keydown(편집기의 저장)까지 가지 않는다', async () => {
    await mount()
    focus(row(1))
    key(row(1), 'Enter')
    const entered = document.activeElement as HTMLElement
    const own = vi.fn()
    entered.addEventListener('keydown', own)
    key(entered, 'Enter', { repeat: true })
    expect(own).not.toHaveBeenCalled()
    key(entered, 'Enter')
    expect(own).toHaveBeenCalledTimes(1)
  })

  test('가로 스크롤 영역(코드 블록)도 Tab 순서에서 빼고, 누를 때는 초점 대상이 아니게 한다', async () => {
    await mount()
    const scroller = document.createElement('pre')
    scroller.className = 'overflow-x-auto'
    act(() => {
      row(1).appendChild(scroller)
    })
    await waitFor(() => expect(scroller).toHaveAttribute('tabindex', '-1'))
    act(() => {
      fireEvent.mouseDown(scroller)
    })
    // tabindex=-1 이 남아 있으면 클릭이 초점을 줘 도구 줄이 눌러붙는다.
    expect(scroller).not.toHaveAttribute('tabindex')
    await waitFor(() => expect(scroller).toHaveAttribute('tabindex', '-1'))
  })

  test('초점 둔 적 없으면 새 마지막 행으로 옮긴다', async () => {
    await mount()
    rerender({ messages: [message(4, 2, '넷째', 4), ...base] })
    await waitFor(() => expect(stops()).toEqual([4]))
  })

  test('대화(rovingKey)가 바뀌면 기억을 버린다', async () => {
    await mount()
    focus(row(1))
    focus(screen.getByRole('button', { name: '뒤' }))
    rerender({ rovingKey: 99 })
    expect(stops()).toEqual([3])
  })

  test('늦게 도착한 행 안 링크도 tabindex=-1', async () => {
    await mount()
    const link = document.createElement('a')
    link.href = '/late'
    act(() => {
      row(1).appendChild(link)
    })
    await waitFor(() => expect(link).toHaveAttribute('tabindex', '-1'))
  })

  test('낙관 id(-1)가 실제 id 로 바뀌어도 정지점 1개', async () => {
    await mount()
    rerender({ messages: [message(-1, 1, '보내는 중', 4), ...base] })
    await waitFor(() => expect(stops()).toEqual([-1]))
    focus(row(-1))
    rerender({ messages: [message(4, 1, '보내는 중', 4), ...base] })
    await waitFor(() => expect(stops()).toEqual([4]))
  })

  test('지운 메시지 초점 복구(focusRow) 뒤 목록을 떠나도 정지점은 1개', async () => {
    await mount()
    act(() => focusRow(row(1)))
    focus(screen.getByRole('button', { name: '뒤' }))
    // focusRow 의 tabindex 정리는 마이크로태스크 뒤다 — 그 뒤에도 정지점이 남아야 한다(WP-3423).
    await act(async () => {})
    expect(stops()).toEqual([1])
  })

  test('본문 클릭(mousedown)은 행에 초점을 주지 않게 잠깐 tabindex 를 떼고 되돌린다', async () => {
    await mount()
    act(() => {
      fireEvent.mouseDown(screen.getByTestId('message-body-3'))
    })
    expect(row(3)).not.toHaveAttribute('tabindex')
    await waitFor(() => expect(stops()).toEqual([3]))
  })

  test('행 안에 초점이 있을 때 본문을 눌러도 누르는 동안 정지점이 되살아나지 않는다', async () => {
    await mount()
    focus(row(3))
    key(row(3), 'Enter')
    const focused = document.activeElement as HTMLElement
    act(() => {
      fireEvent.mouseDown(screen.getByTestId('message-body-3'))
      // 브라우저의 기본 동작: 초점 가능한 조상이 없으면 body 로 빠진다.
      focused.blur()
    })
    expect(row(3)).not.toHaveAttribute('tabindex')
    await waitFor(() => expect(stops()).toEqual([3]))
  })

  test('누른 타이머가 돌기 전에 초점이 행 안으로 들어오면 정지점을 바로 되살린다', async () => {
    await mount()
    const button = inner(row(3))[0]
    // 편집기가 열리며 초점을 받는 것처럼, 누름과 초점 이동이 같은 틱에 일어난다.
    act(() => {
      fireEvent.mouseDown(button)
      button.focus()
    })
    expect(stops()).toEqual([3])
  })

  test('수정 중 행은 안쪽 tabindex 를 억제하지 않고 Esc 도 편집기 몫이다', async () => {
    await mount()
    fireEvent.click(screen.getByTestId('message-edit-3'))
    await waitFor(() => expect(row(3)).toHaveAttribute('data-editing', 'true'))
    const save = inner(row(3))
    expect(save.length).toBeGreaterThan(0)
    await waitFor(() => save.forEach((el) => expect(el).not.toHaveAttribute('tabindex', '-1')))
    focus(save[0])
    expect(key(save[0], 'Escape')).toBe(true)
    expect(save[0]).toHaveFocus()
  })

  test('터치 셸에서는 tabindex 를 관리하지 않고 역할만 단다', async () => {
    shell.touch = true
    await mount()
    ;[1, 2, 3].forEach((id) => {
      expect(row(id)).not.toHaveAttribute('tabindex')
      expect(row(id)).toHaveAttribute('role', 'listitem')
    })
    expect(screen.getByRole('list', { name: '메시지 목록' })).toBeInTheDocument()
  })
})
