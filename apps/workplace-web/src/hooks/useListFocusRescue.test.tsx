// useListFocusRescue 의 행 선택자 인자(WP-1845) — 기본(data-message-id)과 다른 표식을 쓰는 목록(알림 인박스)도
// 행이 빠지면 같은 자리 행으로 포커스를 옮기는지 본다.
import { act, render, screen } from '@testing-library/react'
import { describe, expect, test } from 'vitest'

import { useListFocusRescue } from '@/hooks/useListFocusRescue'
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
