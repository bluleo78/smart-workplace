// useListFocusRescue 의 행 선택자 인자(WP-1845) — 기본(data-message-id)과 다른 표식을 쓰는 목록(알림 인박스)도
// 행이 빠지면 같은 자리 행으로 포커스를 옮기는지 본다.
import { act, render, screen } from '@testing-library/react'
import { useLayoutEffect, useRef } from 'react'
import { describe, expect, test } from 'vitest'

import { focusRow, useListFocusRescue } from '@/hooks/useListFocusRescue'
import { MESSAGE_ROW_COLLAPSE_EVENT } from '@/lib/messageRowWindow'

/** 행마다 지우기 버튼이 있는 목록 — attr 이름으로 행 표식을 달고, selector 를 넘기면 훅에 그대로 준다. */
function List({ ids, attr, selector }: { ids: number[]; attr: string; selector?: string }) {
  const ref = useListFocusRescue(ids, undefined, selector)
  return (
    <div ref={ref}>
      {ids.map((id) => (
        <div key={id} {...{ [attr]: id }}>
          <button type="button">지우기 {id}</button>
        </div>
      ))}
    </div>
  )
}

describe('useListFocusRescue 행 선택자', () => {
  test('사용자 선택자를 넘기면 그 표식의 행으로 포커스를 옮긴다', () => {
    const { rerender } = render(<List ids={[1, 2, 3]} attr="data-row-id" selector="[data-row-id]" />)
    act(() => screen.getByText('지우기 2').focus())
    rerender(<List ids={[1, 3]} attr="data-row-id" selector="[data-row-id]" />)
    expect(document.activeElement).toHaveAttribute('data-row-id', '3')
  })

  test('선택자를 넘기지 않으면 기본 표식(data-message-id) 행으로 옮긴다', () => {
    const { rerender } = render(<List ids={[1, 2, 3]} attr="data-message-id" />)
    act(() => screen.getByText('지우기 2').focus())
    rerender(<List ids={[1, 3]} attr="data-message-id" />)
    expect(document.activeElement).toHaveAttribute('data-message-id', '3')
  })

  // 기본 선택자는 다른 표식의 행을 모른다 — 사용자 선택자가 실제로 쓰였는지를 위 첫 테스트와 대조해 확인한다.
  test('기본 선택자로는 다른 표식의 행을 찾지 못해 포커스를 옮기지 않는다', () => {
    const { rerender } = render(<List ids={[1, 2, 3]} attr="data-row-id" />)
    act(() => screen.getByText('지우기 2').focus())
    rerender(<List ids={[1, 3]} attr="data-row-id" />)
    expect(document.activeElement).not.toHaveAttribute('data-row-id')
  })
})

/** 마운트되는 순간 초점을 받는 단추 — 훅의 리스너(일반 효과)보다 먼저(레이아웃 효과) 초점이 들어간다. */
function EarlyFocusButton({ id, focus }: { id: number; focus: boolean }) {
  const ref = useRef<HTMLButtonElement>(null)
  useLayoutEffect(() => {
    if (focus) ref.current?.focus()
  }, [focus])
  return (
    <button ref={ref} type="button">
      지우기 {id}
    </button>
  )
}
function EarlyFocusList({ ids }: { ids: number[] }) {
  const ref = useListFocusRescue(ids, undefined, '[data-row-id]')
  return (
    <div ref={ref}>
      {ids.map((id) => (
        <div key={id} data-row-id={id}>
          <EarlyFocusButton id={id} focus={id === 2} />
        </div>
      ))}
    </div>
  )
}

describe('useListFocusRescue 리스너를 달기 전의 초점', () => {
  // 목록이 마운트될 때 이미 초점이 안에 있으면(상세에서 돌아온 초점 복귀) focusin 을 못 받으므로 달 때 기억한다(WP-3423).
  test('달 때 이미 초점을 받은 단추의 행이 빠지면 같은 자리 행으로 옮긴다', () => {
    const { rerender } = render(<EarlyFocusList ids={[1, 2, 3]} />)
    expect(document.activeElement).toBe(screen.getByText('지우기 2'))
    rerender(<EarlyFocusList ids={[1, 3]} />)
    expect(document.activeElement).toHaveAttribute('data-row-id', '3')
  })
})

/** rowTarget 을 훅에 넘기는 목록 — 행 안 링크(.name-link)로 초점을 옮기는지 본다(WP-2577). */
const linkTarget = (row: HTMLElement) => row.querySelector<HTMLElement>('.name-link')
const nullTarget = () => null
function TargetList({ ids, target }: { ids: number[]; target: (row: HTMLElement) => HTMLElement | null }) {
  const ref = useListFocusRescue(ids, undefined, '[data-row-id]', target)
  return (
    <div ref={ref}>
      {ids.map((id) => (
        <div key={id} data-row-id={id}>
          <a href="#x" className="name-link">링크 {id}</a>
          <button type="button">지우기 {id}</button>
        </div>
      ))}
    </div>
  )
}

describe('useListFocusRescue rowTarget', () => {
  test('rowTarget 이 요소를 주면 행 대신 그 요소로 포커스를 옮긴다', () => {
    const { rerender } = render(<TargetList ids={[1, 2, 3]} target={linkTarget} />)
    act(() => screen.getByText('지우기 2').focus())
    rerender(<TargetList ids={[1, 3]} target={linkTarget} />)
    expect(document.activeElement).toBe(screen.getByText('링크 3'))
  })

  test('rowTarget 이 null 이면 행 자체로 포커스를 옮긴다', () => {
    const { rerender } = render(<TargetList ids={[1, 2, 3]} target={nullTarget} />)
    act(() => screen.getByText('지우기 2').focus())
    rerender(<TargetList ids={[1, 3]} target={nullTarget} />)
    expect(document.activeElement).toHaveAttribute('data-row-id', '3')
  })
})

/** 메시지 목록처럼 행은 남긴 채 안쪽만 내릴 수 있는 목록(WP-3282 의 행 껍데기). */
function ShellList({ items, collapsed }: { items: number[]; collapsed: ReadonlySet<number> }) {
  const ref = useListFocusRescue(items)
  return (
    <div ref={ref}>
      {items.map((id) => (
        <div key={id} data-message-id={id}>
          {!collapsed.has(id) && <button type="button">반응 {id}</button>}
        </div>
      ))}
    </div>
  )
}

describe('useListFocusRescue 접힌 행', () => {
  test('접는다고 알린 행의 단추는 잊어, 목록 변화 없이 다시 펼쳐진 뒤에도 끌어오지 않는다', () => {
    const none = new Set<number>()
    // 행 접기는 항목을 바꾸지 않는다 — 같은 배열을 넘긴다.
    const items = [1, 2]
    const { rerender } = render(<ShellList items={items} collapsed={none} />)
    act(() => screen.getByText('반응 1').focus())
    // 빈 곳을 누른 것처럼 초점만 body 로 — 목록은 마지막 초점을 잊지 않는다.
    act(() => screen.getByText('반응 1').blur())
    const row = screen.getByText('반응 1').parentElement!
    rerender(<ShellList items={items} collapsed={new Set([1])} />)
    act(() => void row.dispatchEvent(new CustomEvent(MESSAGE_ROW_COLLAPSE_EVENT, { bubbles: true })))
    rerender(<ShellList items={items} collapsed={none} />)
    rerender(<ShellList items={[1, 2, 3]} collapsed={none} />)
    expect(document.activeElement).toBe(document.body)
  })
})

describe('useListFocusRescue 기억한 행 자리', () => {
  // 초점을 둔 행이 남아 있어도 다른 행이 자리를 바꾸면 순서가 달라진다 — 나중에 빠질 때 지금 자리 기준으로 옮긴다(WP-3423).
  test('다른 행이 옮겨 가 자리가 바뀐 뒤 행이 빠지면 바뀐 자리의 행으로 옮긴다', () => {
    const { rerender } = render(<List ids={[1, 2, 3, 4]} attr="data-row-id" selector="[data-row-id]" />)
    act(() => screen.getByText('지우기 3').focus())
    rerender(<List ids={[3, 4, 1, 2]} attr="data-row-id" selector="[data-row-id]" />)
    rerender(<List ids={[4, 1, 2]} attr="data-row-id" selector="[data-row-id]" />)
    expect(document.activeElement).toHaveAttribute('data-row-id', '4')
  })
})

describe('focusRow 의 tabindex', () => {
  // Chromium 은 초점 둔 행을 DOM 에서 옮기면 blur 를 내고, React 가 곧바로 초점을 되돌린다. jsdom 은 옮길 때 blur 를 내지 않아 직접 낸다.
  test('blur 가 와도 그 행이 다시 초점이면 tabindex 를 두고, 정말 떠나면 뗀다', async () => {
    render(
      <>
        <div data-testid="row">행</div>
        <button type="button">밖</button>
      </>,
    )
    const row = screen.getByTestId('row')
    act(() => focusRow(row))

    act(() => void row.dispatchEvent(new FocusEvent('blur')))
    await act(async () => {})
    expect(row).toHaveAttribute('tabindex', '-1')

    act(() => screen.getByText('밖').focus())
    await act(async () => {})
    expect(row).not.toHaveAttribute('tabindex')
  })
})
