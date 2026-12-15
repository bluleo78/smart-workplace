// 필터 팝오버 단계 전환 때 초점이 팝오버 안에 머문다(WP-2883).
// 배경: 항목을 고르거나 뒤로 가면 눌린 단추가 사라져 초점이 BODY 로 떨어졌다. 키보드·마우스 모두 같은 결과여야 한다.
import { act, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { type RefObject, useEffect, useState } from 'react'
import { describe, expect, it, vi } from 'vitest'

import { renderWithProviders } from '@/test/renderWithProviders'

import { AddFilterButton } from './AddFilterButton'
import { QuickFilterBar } from './QuickFilterBar'
import type { FacetDef } from './types'

const facets: FacetDef[] = [
  { key: 'status', label: '상태', options: [{ value: 'open', label: '열림' }, { value: 'done', label: '완료' }] },
  { key: 'assignee', label: '담당자', options: [{ value: 1, label: '김' }, { value: 2, label: '이' }] },
]

/** Radix 의 닫힘 뒤 초점 복귀(언마운트 때 건 setTimeout(0))를 넘긴다 — 그 뒤에 건 타이머 두 번이 돌면 지났다(고정 시간 대기 아님). */
async function flushRadixFocusReturn() {
  await act(async () => {
    await new Promise((r) => setTimeout(r, 0))
    await new Promise((r) => setTimeout(r, 0))
  })
}

/** 값을 실제로 반영하는 더 보기 줄 — 값을 건 항목이 칩으로 나가 「더 보기」 목록에서 빠지는 것까지 본다. */
function StatefulBar({ facets: list, storageKey }: { facets: FacetDef[]; storageKey?: string }) {
  const [v, setV] = useState<Record<string, (string | number)[]>>({})
  return <QuickFilterBar facets={list} value={v} onChange={setV} defaultChips={['status']} storageKey={storageKey} />
}

const three: FacetDef[] = [
  ...facets,
  { key: 'reporter', label: '보고자', options: [{ value: 1, label: '박' }, { value: 2, label: '최' }] },
]

/** 값 반영이 늦는 줄 — onChange 를 바로 반영하지 않고 두었다가 commitRef.current() 로 반영한다(URL 갱신 지연 흉내, WP-2889). */
function DeferredBar({
  commitRef,
  setRef,
}: {
  commitRef: RefObject<() => void>
  /** 선택 — 값을 곧바로 바꾸는 통로(값 단계를 거치지 않고 항목이 사라지게 하는 테스트용). */
  setRef?: RefObject<(v: Record<string, (string | number)[]>) => void>
}) {
  const [v, setV] = useState<Record<string, (string | number)[]>>({})
  const [pending, setPending] = useState<Record<string, (string | number)[]> | null>(null)
  // 렌더 중 ref 를 쓰지 않도록 효과에서 연결한다.
  useEffect(() => {
    if (setRef) setRef.current = setV
    commitRef.current = () => {
      if (pending) setV(pending)
      setPending(null)
    }
  }, [setRef, commitRef, pending])
  return <QuickFilterBar facets={three} value={v} onChange={setPending} defaultChips={['status']} />
}

/** 더 보기 → 담당자 → 「김」 체크박스에 Space(반영 대기) 까지 진행한다. */
async function pickAssigneeDeferred() {
  const user = userEvent.setup()
  const commitRef: RefObject<() => void> = { current: () => {} }
  renderWithProviders(
    <>
      <DeferredBar commitRef={commitRef} />
      <input data-testid="outside" />
    </>,
  )
  await user.click(screen.getByTestId('quick-filter-more'))
  await user.click(await screen.findByTestId('quick-filter-more-facet-assignee'))
  const box = await screen.findByRole('checkbox', { name: /김/ })
  act(() => box.focus())
  await user.keyboard(' ')
  return { user, commitRef }
}

describe('필터 팝오버 단계 전환 초점', () => {
  it('더 보기 — 값 반영이 늦어 뒤로 간 뒤 초점 항목이 칩으로 빠지면 남은 항목으로 초점이 간다 (WP-2889)', async () => {
    const { user, commitRef } = await pickAssigneeDeferred()
    act(() => screen.getByTestId('quick-filter-back').focus())
    await user.keyboard('{Enter}')
    expect(document.activeElement).toBe(await screen.findByTestId('quick-filter-more-facet-assignee'))
    act(() => commitRef.current())
    await waitFor(() => expect(screen.queryByTestId('quick-filter-more-facet-assignee')).not.toBeInTheDocument())
    expect(document.activeElement).toBe(screen.getByTestId('quick-filter-more-facet-reporter'))
  })

  it('더 보기 — 반영 전에 바깥 입력칸으로 초점을 옮겼다면 반영돼도 빼앗지 않는다 (WP-2889)', async () => {
    const { user, commitRef } = await pickAssigneeDeferred()
    act(() => screen.getByTestId('quick-filter-back').focus())
    await user.keyboard('{Enter}')
    await screen.findByTestId('quick-filter-more-facet-assignee')
    const outside = screen.getByTestId('outside')
    act(() => outside.focus())
    act(() => commitRef.current())
    expect(document.activeElement).toBe(outside)
  })

  it('더 보기 — 뒤로 간 뒤 초점을 BODY 로 내려놓았다면(항목은 그대로 붙어 있음) 반영돼도 초점을 옮기지 않는다 (WP-2889)', async () => {
    const { user, commitRef } = await pickAssigneeDeferred()
    act(() => screen.getByTestId('quick-filter-back').focus())
    await user.keyboard('{Enter}')
    const item = await screen.findByTestId('quick-filter-more-facet-assignee')
    expect(document.activeElement).toBe(item)
    // 사용자가 일부러 초점을 내려놓음 — 요소는 아직 붙어 있다.
    act(() => (document.activeElement as HTMLElement).blur())
    expect(document.activeElement).toBe(document.body)
    act(() => commitRef.current())
    await waitFor(() => expect(screen.queryByTestId('quick-filter-more-facet-assignee')).not.toBeInTheDocument())
    expect(document.activeElement).toBe(document.body)
  })

  it('더 보기 — 항목 목록에서 초점을 둔 항목이 값 단계 없이 늦게 빠져도 남은 항목으로 초점이 간다 (WP-2889)', async () => {
    const user = userEvent.setup()
    const commitRef: RefObject<() => void> = { current: () => {} }
    const setRef: RefObject<(v: Record<string, (string | number)[]>) => void> = { current: () => {} }
    renderWithProviders(<DeferredBar commitRef={commitRef} setRef={setRef} />)
    await user.click(screen.getByTestId('quick-filter-more'))
    const item = await screen.findByTestId('quick-filter-more-facet-assignee')
    act(() => item.focus())
    act(() => setRef.current({ assignee: [1] }))
    await waitFor(() => expect(screen.queryByTestId('quick-filter-more-facet-assignee')).not.toBeInTheDocument())
    expect(document.activeElement).toBe(screen.getByTestId('quick-filter-more-facet-reporter'))
  })

  it('더 보기 — 값 단계에서 반영돼도 뒤로 단추 초점을 그대로 둔다 (WP-2889)', async () => {
    const { commitRef } = await pickAssigneeDeferred()
    const back = screen.getByTestId('quick-filter-back')
    act(() => back.focus())
    act(() => commitRef.current())
    expect(document.activeElement).toBe(await screen.findByTestId('quick-filter-back'))
  })

  it('AddFilterButton — 항목을 고르면 초점이 뒤로 단추로 간다', async () => {
    const user = userEvent.setup()
    renderWithProviders(<AddFilterButton facets={facets} value={{}} onToggle={vi.fn()} />)
    await user.click(screen.getByTestId('add-filter-trigger'))
    const item = await screen.findByTestId('add-filter-facet-status')
    item.focus()
    await user.keyboard('{Enter}')
    const back = await screen.findByRole('button', { name: /← 상태/ })
    expect(document.activeElement).toBe(back)
    expect(document.activeElement).not.toBe(document.body)
  })

  it('AddFilterButton — 뒤로 단추로 돌아오면 고른 항목 단추로 초점이 간다', async () => {
    const user = userEvent.setup()
    renderWithProviders(<AddFilterButton facets={facets} value={{}} onToggle={vi.fn()} />)
    await user.click(screen.getByTestId('add-filter-trigger'))
    const item = await screen.findByTestId('add-filter-facet-status')
    item.focus()
    await user.keyboard('{Enter}')
    await screen.findByRole('button', { name: /← 상태/ })
    await user.keyboard('{Enter}')
    expect(document.activeElement).toBe(await screen.findByTestId('add-filter-facet-status'))
  })

  it('AddFilterButton — 마우스로 골라도 같다', async () => {
    const user = userEvent.setup()
    renderWithProviders(<AddFilterButton facets={facets} value={{}} onToggle={vi.fn()} />)
    await user.click(screen.getByTestId('add-filter-trigger'))
    await user.click(await screen.findByTestId('add-filter-facet-assignee'))
    expect(document.activeElement).toBe(await screen.findByRole('button', { name: /← 담당자/ }))
  })

  it('AddFilterButton — Esc 로 닫으면 초점이 트리거로 돌아온다(훅이 가로채지 않는다)', async () => {
    const user = userEvent.setup()
    renderWithProviders(<AddFilterButton facets={facets} value={{}} onToggle={vi.fn()} />)
    await user.click(screen.getByTestId('add-filter-trigger'))
    await user.click(await screen.findByTestId('add-filter-facet-status'))
    await screen.findByRole('button', { name: /← 상태/ })
    await user.keyboard('{Escape}')
    expect(document.activeElement).toBe(screen.getByTestId('add-filter-trigger'))
  })

  it('더 보기 — 항목을 고르면 뒤로 단추, 돌아오면 그 항목 단추', async () => {
    const user = userEvent.setup()
    renderWithProviders(
      <QuickFilterBar facets={facets} value={{}} onChange={vi.fn()} defaultChips={['status']} storageKey="t-step" />,
    )
    await user.click(screen.getByTestId('quick-filter-more'))
    const item = await screen.findByTestId('quick-filter-more-facet-assignee')
    item.focus()
    await user.keyboard('{Enter}')
    const back = await screen.findByTestId('quick-filter-back')
    expect(document.activeElement).toBe(back)
    await user.keyboard('{Enter}')
    expect(document.activeElement).toBe(await screen.findByTestId('quick-filter-more-facet-assignee'))
  })

  it('더 보기 — 값을 걸어 칩으로 나간 항목에서 돌아오면 남은 첫 조작 요소로 초점이 간다(BODY·빈 상자 아님)', async () => {
    const user = userEvent.setup()
    renderWithProviders(<StatefulBar facets={facets} storageKey="t-step-fallback" />)
    await user.click(screen.getByTestId('quick-filter-more'))
    await user.click(await screen.findByTestId('quick-filter-more-facet-assignee'))
    await user.click(await screen.findByRole('checkbox', { name: /김/ }))
    const back = await screen.findByTestId('quick-filter-back')
    back.focus()
    await user.keyboard('{Enter}')
    const active = document.activeElement as HTMLElement
    expect(active).not.toBe(document.body)
    // 링이 보이는 진짜 컨트롤이어야 한다 — 감싼 상자(div)에 두면 초점이 어디 있는지 보이지 않는다(리뷰 지적).
    expect(active.matches('button, input, [role="checkbox"]')).toBe(true)
    expect(screen.queryByTestId('quick-filter-more-facet-assignee')).not.toBeInTheDocument()
  })

  it('AddFilterButton — 값 단계가 열린 채 항목 목록이 바뀌어 옛 키가 남은 뒤 다른 항목을 골라도 초점이 뒤로 단추로 간다(키→키)', async () => {
    const user = userEvent.setup()
    const onToggle = vi.fn()
    const { rerender } = renderWithProviders(<AddFilterButton facets={facets} value={{}} onToggle={onToggle} />)
    await user.click(screen.getByTestId('add-filter-trigger'))
    await user.click(await screen.findByTestId('add-filter-facet-status'))
    await screen.findByRole('button', { name: /← 상태/ })
    // 프로젝트 전환·비동기 로드처럼 항목 목록이 바뀌어 고른 「상태」가 사라진다 — 항목 목록이 다시 보이지만 activeKey 는 옛 키로 남는다.
    rerender(<AddFilterButton facets={[facets[1]]} value={{}} onToggle={onToggle} />)
    const item = await screen.findByTestId('add-filter-facet-assignee')
    // 뒤로 단추가 사라지는 그 순간에도 초점이 항목 목록에 남는다(BODY 아님).
    expect(document.activeElement).toBe(item)
    item.focus()
    await user.keyboard('{Enter}')
    expect(document.activeElement).toBe(await screen.findByRole('button', { name: /← 담당자/ }))
  })

  it('AddFilterButton — 돌아왔을 때 고를 조작 요소가 하나도 없으면 팝오버를 연 단추로 초점이 간다(링 없는 상자 아님)', async () => {
    const user = userEvent.setup()
    const onToggle = vi.fn()
    const { rerender } = renderWithProviders(<AddFilterButton facets={facets} value={{}} onToggle={onToggle} />)
    await user.click(screen.getByTestId('add-filter-trigger'))
    await user.click(await screen.findByTestId('add-filter-facet-status'))
    // 모든 항목이 칩 전용(menuHidden)이 되어 돌아갈 항목 목록이 빈다 — 값 단계는 그대로 열려 있다.
    rerender(<AddFilterButton facets={facets.map((f) => ({ ...f, menuHidden: true }))} value={{}} onToggle={onToggle} />)
    const back = await screen.findByRole('button', { name: /← 상태/ })
    back.focus()
    await user.keyboard('{Enter}')
    expect(document.activeElement).toBe(screen.getByTestId('add-filter-trigger'))
  })

  it('더 보기 — 칩으로 나간 항목에서 돌아오면 「칩으로 보이기」 체크박스보다 「다른 필터」의 남은 항목으로 초점이 간다', async () => {
    const user = userEvent.setup()
    const three: FacetDef[] = [...facets, { key: 'label', label: '라벨', options: [{ value: 'a', label: '가' }] }]
    renderWithProviders(<StatefulBar facets={three} storageKey="t-step-other" />)
    await user.click(screen.getByTestId('quick-filter-more'))
    await user.click(await screen.findByTestId('quick-filter-more-facet-assignee'))
    await user.click(await screen.findByRole('checkbox', { name: /김/ }))
    const back = await screen.findByTestId('quick-filter-back')
    back.focus()
    await user.keyboard('{Enter}')
    // 습관적인 Space 가 칩 고정을 풀지 않게 — 고정 체크박스가 아니라 남은 항목 단추에 둔다.
    expect(document.activeElement).toBe(await screen.findByTestId('quick-filter-more-facet-label'))
  })

  /** 칩 고정 없는 줄에서 「더 보기」의 마지막 항목(담당자)에 값을 건 상태 — 더 보기 목록은 비었고 값 단계가 열려 있다. */
  async function lastMoreItemFiltered() {
    const user = userEvent.setup()
    renderWithProviders(<StatefulBar facets={facets} />)
    await user.click(screen.getByTestId('quick-filter-more'))
    await user.click(await screen.findByTestId('quick-filter-more-facet-assignee'))
    await user.click(await screen.findByRole('checkbox', { name: /김/ }))
    return user
  }

  it('더 보기(칩 고정 없음) — 마지막 항목에 값을 걸어도 팝오버가 남고, 돌아가면 팝오버를 닫고 그 항목의 칩으로 초점이 간다', async () => {
    const user = await lastMoreItemFiltered()
    // 「담당자」가 칩으로 나가 더 보기 목록이 비어도 값 단계는 그대로 열려 있다(팝오버째 사라지며 초점이 BODY 로 떨어지지 않는다).
    const back = await screen.findByTestId('quick-filter-back')
    expect(document.activeElement).not.toBe(document.body)
    back.focus()
    await user.keyboard('{Enter}')
    // 조작 요소 없이 「모든 필터가 칩으로 보입니다」만 남는 팝오버를 열어 두지 않는다(리뷰 후속 2).
    await waitFor(() => expect(screen.queryByTestId('quick-filter-back')).not.toBeInTheDocument())
    expect(screen.queryByText('모든 필터가 칩으로 보입니다')).not.toBeInTheDocument()
    expect(screen.queryByTestId('quick-filter-more')).not.toBeInTheDocument()
    await waitFor(() => expect(document.activeElement).toBe(screen.getByTestId('quick-filter-assignee-trigger')))
  })

  it('더 보기(칩 고정 없음) — 마지막 항목에 값을 건 뒤 Esc 로 닫으면 숨는 「더 보기」 대신 그 항목의 칩으로 초점이 간다(BODY 아님)', async () => {
    const user = await lastMoreItemFiltered()
    await user.keyboard('{Escape}')
    await waitFor(() => expect(screen.queryByTestId('quick-filter-more')).not.toBeInTheDocument())
    await flushRadixFocusReturn()
    expect(document.activeElement).toBe(screen.getByTestId('quick-filter-assignee-trigger'))
  })

  it('더 보기(칩 고정 없음) — 마지막 항목에 값을 건 뒤 Tab 등으로 초점이 팝오버 밖 요소로 나가 닫히면 그 자리를 빼앗지 않는다', async () => {
    const user = userEvent.setup()
    renderWithProviders(
      <>
        <StatefulBar facets={facets} />
        <input aria-label="바깥 검색" />
      </>,
    )
    await user.click(screen.getByTestId('quick-filter-more'))
    await user.click(await screen.findByTestId('quick-filter-more-facet-assignee'))
    await user.click(await screen.findByRole('checkbox', { name: /김/ }))
    const outside = screen.getByRole('textbox', { name: '바깥 검색' })
    // 바깥 입력칸으로 초점이 옮겨지면 Radix 가 바깥 초점으로 보고 팝오버를 닫는다.
    act(() => outside.focus())
    await waitFor(() => expect(screen.queryByTestId('quick-filter-more')).not.toBeInTheDocument())
    await flushRadixFocusReturn()
    expect(document.activeElement).toBe(outside)
  })

  it('더 보기(칩 고정 없음) — 마지막 항목에 값을 건 뒤 「더 보기」 단추를 다시 눌러 닫으면 초점이 그 칩으로 간다 (WP-2889)', async () => {
    const user = await lastMoreItemFiltered()
    // 팝오버가 열린 채 초점이 트리거(「더 보기」 단추)에 있는 상태 — 단추로 닫으면 숨는 단추라 초점이 BODY 로 떨어지던 경로.
    act(() => screen.getByTestId('quick-filter-more').focus())
    await user.keyboard('{Enter}')
    await waitFor(() => expect(screen.queryByTestId('quick-filter-more')).not.toBeInTheDocument())
    await flushRadixFocusReturn()
    expect(document.activeElement).toBe(screen.getByTestId('quick-filter-assignee-trigger'))
  })

  it('더 보기 — 칩 고정이 있는 줄에서 단추로 닫으면 단추에 초점이 남는다 (WP-2889)', async () => {
    const user = userEvent.setup()
    renderWithProviders(<StatefulBar facets={facets} storageKey="t-step-more-toggle" />)
    await user.click(screen.getByTestId('quick-filter-more'))
    await user.click(await screen.findByTestId('quick-filter-more-facet-assignee'))
    await user.click(await screen.findByRole('checkbox', { name: /김/ }))
    act(() => screen.getByTestId('quick-filter-more').focus())
    await user.keyboard('{Enter}')
    await flushRadixFocusReturn()
    // 칩 고정이 있으면 단추가 남아 Radix 기본 복귀(트리거)가 그대로 동작한다.
    expect(document.activeElement).toBe(screen.getByTestId('quick-filter-more'))
  })

  it('더 보기 — 항목에 초점을 둔 채 닫았다 BODY 초점으로 다시 열어도 훅이 초점을 옮기지 않는다 (WP-2889)', async () => {
    const user = userEvent.setup()
    renderWithProviders(<StatefulBar facets={facets} storageKey="t-step-reopen" />)
    await user.click(screen.getByTestId('quick-filter-more'))
    act(() => screen.getByTestId('quick-filter-more-facet-assignee').focus())
    await user.keyboard('{Escape}')
    await flushRadixFocusReturn()
    // 닫힌 뒤 초점이 BODY 인 상태로 다시 열기 — 닫힐 때의 항목 기록이 남아 있으면 훅이 초점을 가로챈다.
    act(() => (document.activeElement as HTMLElement | null)?.blur())
    await user.click(screen.getByTestId('quick-filter-more'))
    await screen.findByTestId('quick-filter-more-facet-assignee')
    await flushRadixFocusReturn()
    // Radix 기본 동작대로 팝오버 안이나 트리거에 있고, 훅이 닫힐 때의 항목(담당자)으로 옮기지 않는다.
    expect(document.activeElement).not.toBe(document.body)
    expect(document.activeElement).not.toBe(screen.getByTestId('quick-filter-more-facet-assignee'))
  })

  it('더 보기(칩 고정 없음) — 그 항목의 값을 풀어 다시 더 보기로 돌아가면 Esc 는 평소처럼 「더 보기」 단추로 돌아온다', async () => {
    const user = await lastMoreItemFiltered()
    await user.click(await screen.findByRole('checkbox', { name: /김/ }))
    await user.keyboard('{Escape}')
    await waitFor(() => expect(document.activeElement).toBe(screen.getByTestId('quick-filter-more')))
  })

  it('AddFilterButton — 초점을 둔 항목이 목록에서 빠지면 남은 항목으로 초점이 간다 (WP-2891)', async () => {
    const user = userEvent.setup()
    const onToggle = vi.fn()
    const { rerender } = renderWithProviders(<AddFilterButton facets={facets} value={{}} onToggle={onToggle} />)
    await user.click(screen.getByTestId('add-filter-trigger'))
    const item = await screen.findByTestId('add-filter-facet-status')
    item.focus()
    // 프로젝트 전환·늦은 적재처럼 facets 가 바뀌어 초점 항목이 목록에서 빠진다.
    rerender(<AddFilterButton facets={[facets[1]]} value={{}} onToggle={onToggle} />)
    await waitFor(() => expect(screen.queryByTestId('add-filter-facet-status')).not.toBeInTheDocument())
    expect(document.activeElement).toBe(screen.getByTestId('add-filter-facet-assignee'))
  })
})
