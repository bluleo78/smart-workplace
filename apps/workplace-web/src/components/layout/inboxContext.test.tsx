// InboxContext 분리 테스트 — 열림 상태가 바뀌어도 동작만 쓰는 소비자는 다시 그려지지 않는다 (WP-3221).

import { act, render, renderHook, screen } from '@testing-library/react'
import type { ReactNode } from 'react'
import { describe, expect, it } from 'vitest'

import { InboxProvider, useInboxActions, useInboxPanel } from './InboxContext'

type Actions = ReturnType<typeof useInboxActions>

function setup() {
  let actions: Actions | undefined
  let renders = 0

  /** 동작 컨텍스트만 구독하는 소비자 — 렌더 횟수를 센다. */
  function ActionsOnly() {
    renders += 1
    actions = useInboxActions()
    return null
  }
  /** 상태 컨텍스트를 구독해 열림 값을 보여 주는 소비자. */
  function OpenView() {
    const { open } = useInboxPanel()
    return <span data-testid="open">{String(open)}</span>
  }

  // children 을 Provider 밖에서 만들어 넘겨, Provider 상태 변경이 자식을 부모 리렌더로 다시 그리지 않게 한다.
  const children: ReactNode = (
    <>
      <ActionsOnly />
      <OpenView />
    </>
  )
  render(<InboxProvider>{children}</InboxProvider>)
  return { actions: actions!, getRenders: () => renders }
}

describe('InboxContext 동작·상태 분리', () => {
  it('열고 닫아도 동작만 쓰는 소비자는 다시 그려지지 않는다', () => {
    const { actions, getRenders } = setup()
    expect(screen.getByTestId('open').textContent).toBe('false')

    act(() => actions.setOpen(true))
    expect(screen.getByTestId('open').textContent).toBe('true')
    act(() => actions.setOpen(false))
    expect(screen.getByTestId('open').textContent).toBe('false')

    expect(getRenders()).toBe(1)
  })

  it('openInbox 는 패널을 연다', () => {
    const { actions } = setup()
    act(() => actions.openInbox())
    expect(screen.getByTestId('open').textContent).toBe('true')
  })

  it('동작 객체는 열림이 바뀌어도 같은 참조다', () => {
    // 열림 상태도 함께 구독해 open 이 바뀔 때마다 다시 그려지는 소비자 — 그릴 때마다 동작 객체를 모은다.
    const seen: Actions[] = []
    function Both() {
      const actions = useInboxActions()
      useInboxPanel()
      seen.push(actions)
      return null
    }
    render(
      <InboxProvider>
        <Both />
      </InboxProvider>,
    )
    const first = seen[0]
    act(() => first.setOpen(true))
    act(() => first.setOpen(false))
    // 첫 그림 + 열림 + 닫힘 = 3번 이상 그려졌고 모두 같은 참조여야 한다.
    expect(seen.length).toBeGreaterThanOrEqual(3)
    for (const a of seen) expect(a).toBe(first)
  })

  it('Provider 밖에서 부르면 오류', () => {
    expect(() => renderHook(() => useInboxActions())).toThrow(/InboxProvider/)
  })
})
