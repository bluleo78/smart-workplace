// IssueBulkActions — 일괄 작업 바 가독성(WP-1019). 바탕은 불투명 표면이고(다크 muted 는 흰 5% 알파라 아래 목록 글자가 비쳤다)
// 글자는 회색(muted-foreground)이 아닌 본문색이다. 실제 겹침·대비 픽셀은 라이브 스택 스크린샷으로 확인한다.
import { act, fireEvent, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { useState } from 'react'
import { describe, expect, it, vi } from 'vitest'

import { parseFilters } from '@/lib/issueFilters'
import { HIDE_SCROLLBAR } from '@/lib/scrollStyles'
import { renderWithProviders } from '@/test/renderWithProviders'

import { exportIssues } from '../../../api/issues'
import { useBulkBarFocusReturn } from '../hooks/useBulkBarFocusReturn'
import { IssueBulkActions } from './IssueBulkActions'

const mobile = vi.hoisted(() => ({ value: false }))
vi.mock('../../../hooks/useIsMobile', () => ({ useIsMobile: () => mobile.value }))
vi.mock('../../../hooks/queries/useProjectMembers', () => ({ useProjectMembers: () => ({ data: [] }) }))
vi.mock('../../../hooks/queries/useProjectStatuses', () => ({ useProjectStatusList: () => [] }))
vi.mock('../../../api/issues', () => ({
  exportIssues: vi.fn(),
  getIssueGroupCounts: vi.fn().mockResolvedValue({ groupBy: 'status', groups: [] }),
}))
vi.mock('../../../hooks/queries/useBulkIssueActions', () => ({
  useBulkAssign: () => ({ mutate: vi.fn() }),
  useBulkDeleteIssues: () => ({ mutate: vi.fn() }),
  useBulkUpdateStatus: () => ({ mutate: vi.fn() }),
}))

function bar(selected: Set<number>) {
  return <IssueBulkActions projectKey="WP" filters={parseFilters(new URLSearchParams())} selected={selected} onClear={vi.fn()} onSettled={vi.fn()} barRef={null} />
}

function renderBar(selected = new Set([1, 2])) {
  return renderWithProviders(bar(selected))
}

describe('IssueBulkActions — 가독성 (WP-1019)', () => {
  it.each([
    ['데스크톱', false],
    ['모바일', true],
  ])('%s: 바탕은 불투명 popover 표면이고 조작 글자는 회색이 아니다', (_name, isMobile) => {
    mobile.value = isMobile
    renderBar()

    const bar = screen.getByTestId('issue-bulk-toolbar')
    expect(bar).toHaveClass('bg-popover')
    // 반투명 바탕(muted·muted/NN·background/NN 등)은 아래 목록 글자가 비친다.
    expect(bar.className).not.toMatch(/bg-(muted|card)\b|bg-\w+\/\d+|backdrop-blur/)
    for (const id of ['bulk-status-trigger', 'bulk-assignee-trigger']) {
      expect(screen.getByTestId(id)).toHaveClass('text-foreground')
      expect(screen.getByTestId(id)).not.toHaveClass('text-muted-foreground')
    }
    expect(screen.getByTestId('bulk-clear')).not.toHaveClass('text-muted-foreground')
  })
})

// WP-2070 — 데스크톱 바는 한 줄을 지킨다. 글자가 접혀 바가 커지면(약 58px) 슬롯의 scroll-pt-11(44px) 여백을 넘어
// Shift+Tab 초점이 다시 바 뒤로 가려진다. 넘친 단추는 바 안 가로 스크롤(스크롤바 숨김 — 클래식 스크롤바가 높이를 늘리지 않게)로 담는다.
// 실제 좁은 폭에서 단추가 바 안에 보이는지는 E2E(issue-list-cycle-group.spec.ts)가 잰다. 모바일 바(고정 하단 바)의 모양은 바꾸지 않는다.
describe('IssueBulkActions — 데스크톱 바 한 줄·바 안 가로 스크롤 (WP-2070)', () => {
  it.each([
    ['데스크톱', false, true],
    ['모바일', true, false],
  ])('%s: whitespace-nowrap·overflow-x-auto·스크롤바 숨김 여부', (_name, isMobile, desktop) => {
    mobile.value = isMobile
    renderBar()
    const bar = screen.getByTestId('issue-bulk-toolbar')
    for (const cls of ['whitespace-nowrap', 'overflow-x-auto', HIDE_SCROLLBAR]) {
      if (desktop) expect(bar).toHaveClass(cls)
      else expect(bar).not.toHaveClass(cls)
    }
  })
})

// WP-2065 — 바는 이름 있는 group(「일괄 작업」)이고, 선택 개수는 바 밖의 늘 마운트된 status 영역(ResultStatus)이 알린다.
describe('IssueBulkActions — 스크린리더 안내 (WP-2065)', () => {
  it.each([
    ['데스크톱', false],
    ['모바일', true],
  ])('%s: 바는 이름이 「일괄 작업」인 group 이다', (_name, isMobile) => {
    mobile.value = isMobile
    renderBar()
    expect(screen.getByRole('group', { name: '일괄 작업' })).toBe(screen.getByTestId('issue-bulk-toolbar'))
  })

  it('선택 개수가 바뀔 때마다 바 밖 status 영역이 알리고, 처음·선택 해제에는 비어 있다', async () => {
    mobile.value = false
    const { rerender } = renderBar(new Set())
    const status = screen.getByRole('status')
    expect(status).toHaveAttribute('data-testid', 'issue-bulk-status')
    // 처음(선택 없음)에는 아무것도 읽히지 않는다.
    expect(screen.queryByTestId('issue-bulk-toolbar')).toBeNull()
    expect(status).toHaveTextContent(/^$/)

    rerender(bar(new Set([1])))
    await waitFor(() => expect(status).toHaveTextContent('선택 1개, 일괄 작업 사용 가능'))
    // 영역은 바와 함께 생기지 않는다 — 바 밖에 그대로 있다.
    expect(screen.getByTestId('issue-bulk-toolbar').contains(status)).toBe(false)

    rerender(bar(new Set([1, 2, 3])))
    await waitFor(() => expect(status).toHaveTextContent('선택 3개, 일괄 작업 사용 가능'))

    rerender(bar(new Set()))
    expect(screen.queryByTestId('issue-bulk-toolbar')).toBeNull()
    expect(screen.getByRole('status')).toBe(status)
    expect(status).toHaveTextContent(/^$/)
  })
})

// WP-2313 — 데스크톱 바의 「내보내기」는 고른 이슈를 대상으로 연 대화상자를 띄운다. 모바일 바엔 없다.
describe('IssueBulkActions — 내보내기 (WP-2313)', () => {
  it('데스크톱: bulk-export 를 누르면 「고른 이슈 2건」이 선택된 대화상자가 열린다', async () => {
    mobile.value = false
    renderBar()
    await userEvent.setup().click(screen.getByTestId('bulk-export'))
    expect(screen.getByTestId('issue-export-target-selected')).toBeChecked()
    expect(screen.getByText('고른 이슈 2건')).toBeInTheDocument()
  })

  it('고른 이슈는 고른 순서가 아니라 화면 순서(orderedNumbers)로 ids 를 보낸다', async () => {
    mobile.value = false
    vi.mocked(exportIssues).mockResolvedValue({ blob: new Blob(['x']), filename: 'a.csv', truncated: false })
    renderWithProviders(
      <IssueBulkActions projectKey="WP" filters={parseFilters(new URLSearchParams())} selected={new Set([3, 1])} orderedNumbers={[1, 2, 3]} onClear={vi.fn()} onSettled={vi.fn()} barRef={null} />,
    )
    const user = userEvent.setup()
    await user.click(screen.getByTestId('bulk-export'))
    await user.click(screen.getByTestId('issue-export-submit'))
    await waitFor(() => expect(exportIssues).toHaveBeenCalled())
    const params = vi.mocked(exportIssues).mock.calls[0][1] as URLSearchParams
    expect(params.get('ids')).toBe('1,3')
  })

  it('모바일: bulk-export 가 없다', () => {
    mobile.value = true
    renderBar()
    expect(screen.queryByTestId('bulk-export')).not.toBeInTheDocument()
  })
})

// WP-3663 — 선택이 비어 바가 사라지면 바 안에 있던 초점이 body 로 떨어졌다. 목록 안(전체선택 → 골랐던 행 → 목록 영역)으로 돌린다.
/** 「선택 해제」를 키보드로 누른다 — 초점 복귀는 키보드로 다룬 때만 한다(WP-3663). */
async function pressClear() {
  screen.getByTestId('bulk-clear').focus()
  await userEvent.setup().keyboard('{Enter}')
}

describe('IssueBulkActions — 바가 사라질 때 초점 복귀 (WP-3663)', () => {
  /** 목록 흉내 — root 안에 전체선택·행·일괄 바를 둔다. 「비우기」·「행 빼기」는 초점을 옮기지 않고(fireEvent) 상태만 바꾼다. */
  function List({ selectAll = false, rows = [], picked = [1] }: { selectAll?: boolean; rows?: number[]; picked?: number[] }) {
    const [selected, setSelected] = useState(() => new Set(picked))
    const [shown, setShown] = useState(rows)
    const [root, setRoot] = useState<HTMLDivElement | null>(null)
    const barRef = useBulkBarFocusReturn(root, selected)
    // 닫히는 중인 확인 창 흉내 — 실제 Radix 창은 닫힘 애니메이션 동안 data-state="closed" 로 남아 초점을 쥔다.
    const [dialog, setDialog] = useState<'closed' | null>(null)
    return (
      <>
        <input data-testid="outside" />
        <button type="button" data-testid="empty-selection" onClick={() => setSelected(new Set())}>비우기</button>
        <button type="button" data-testid="drop-first-row" onClick={() => setShown((prev) => prev.slice(1))}>행 빼기</button>
        <button type="button" data-testid="empty-and-drop" onClick={() => { setSelected(new Set()); setShown((prev) => prev.slice(1)) }}>비우고 행 빼기</button>
        <button type="button" data-testid="show-dialog" onClick={() => setDialog('closed')}>창 띄우기</button>
        <button type="button" data-testid="remove-dialog" onClick={() => setDialog(null)}>창 치우기</button>
        {dialog && (
          <div role="alertdialog" data-state={dialog} data-bulk-overlay="">
            <button type="button" data-testid="dialog-confirm">삭제</button>
          </div>
        )}
        <div ref={setRoot} data-testid="root">
          <IssueBulkActions projectKey="WP" filters={parseFilters(new URLSearchParams())} selected={selected} onClear={() => setSelected(new Set())} onSettled={vi.fn()} barRef={barRef} />
          {selectAll && <input type="checkbox" data-testid="issue-select-all" />}
          {shown.map((n) => (
            <div key={n} data-menu-origin={`WP-${n}`} data-testid={`row-${n}`}>
              <input type="checkbox" data-testid={`select-issue-${n}`} />
              <button type="button">WP-{n} 열기</button>
            </div>
          ))}
        </div>
      </>
    )
  }

  function renderList(props: Parameters<typeof List>[0]) {
    mobile.value = false
    return renderWithProviders(<List {...props} />)
  }

  /** 바의 초점 복귀 타이머(setTimeout 0)가 지나가게 한다. */
  const afterTimer = () => act(() => new Promise<void>((resolve) => setTimeout(resolve, 10)))

  it('선택 해제에 초점을 두고 누르면 전체선택으로 간다', async () => {
    renderList({ selectAll: true, rows: [1] })
    await pressClear()
    await waitFor(() => expect(document.activeElement).toBe(screen.getByTestId('issue-select-all')))
  })

  it('전체선택이 없으면 골랐던 행 체크박스로 간다', async () => {
    renderList({ rows: [1, 2, 3], picked: [2, 3] })
    await pressClear()
    await waitFor(() => expect(document.activeElement).toBe(screen.getByTestId('select-issue-2')))
  })

  it('옮겨 간 행이 뒤이어 빠지면 이웃 행으로 간다', async () => {
    renderList({ rows: [1, 2] })
    await pressClear()
    await waitFor(() => expect(document.activeElement).toBe(screen.getByTestId('select-issue-1')))
    fireEvent.click(screen.getByTestId('drop-first-row'))
    await waitFor(() => expect(screen.getByTestId('row-2').contains(document.activeElement)).toBe(true))
  })

  it('둘 다 없으면 목록 영역에 남는다', async () => {
    renderList({})
    await pressClear()
    await waitFor(() => expect(document.activeElement).toBe(screen.getByTestId('root')))
  })

  it('마우스로 누르면 옮기지 않는다', async () => {
    renderList({ selectAll: true, rows: [1] })
    await userEvent.setup().click(screen.getByTestId('bulk-clear'))
    await afterTimer()
    expect(screen.queryByTestId('issue-bulk-toolbar')).toBeNull()
    expect(document.activeElement).toBe(document.body)
  })

  it('초점이 다른 곳에 있으면 옮기지 않는다', async () => {
    renderList({ selectAll: true })
    screen.getByTestId('outside').focus()
    fireEvent.click(screen.getByTestId('empty-selection'))
    await afterTimer()
    expect(screen.queryByTestId('issue-bulk-toolbar')).toBeNull()
    expect(document.activeElement).toBe(screen.getByTestId('outside'))
  })

  it('초점이 닫히는 중인 창에 있으면 기다렸다가, 창이 사라진 뒤 목록으로 간다', async () => {
    renderList({ selectAll: true })
    fireEvent.click(screen.getByTestId('show-dialog'))
    screen.getByTestId('dialog-confirm').focus()
    fireEvent.click(screen.getByTestId('empty-selection'))
    await afterTimer()
    // 닫히는 동안에는 빼앗지 않는다(Radix 초점 트랩).
    expect(document.activeElement).toBe(screen.getByTestId('dialog-confirm'))
    fireEvent.click(screen.getByTestId('remove-dialog'))
    await waitFor(() => expect(document.activeElement).toBe(screen.getByTestId('issue-select-all')))
  })

  it('바 밖에 있던 초점이 선택 해제와 함께 사라지면 끼어들지 않는다(행 메뉴가 복귀를 맡는다)', async () => {
    renderList({ selectAll: true, rows: [1, 2] })
    screen.getByRole('button', { name: 'WP-1 열기' }).focus()
    fireEvent.click(screen.getByTestId('empty-and-drop'))
    await afterTimer()
    expect(screen.queryByTestId('issue-bulk-toolbar')).toBeNull()
    expect(document.activeElement).toBe(document.body)
  })

  it('목록이 새로 고치는 중(inert)이면 풀릴 때까지 기다렸다 옮긴다', async () => {
    renderList({ selectAll: true })
    const root = screen.getByTestId('root')
    screen.getByTestId('bulk-clear').focus()
    root.setAttribute('inert', '')
    fireEvent.click(screen.getByTestId('empty-selection'))
    await afterTimer()
    expect(document.activeElement).toBe(document.body)
    act(() => root.removeAttribute('inert'))
    await waitFor(() => expect(document.activeElement).toBe(screen.getByTestId('issue-select-all')))
  })

  it('바 밖 빈 곳을 누른 뒤 키를 눌러도, 바가 사라질 때 초점을 끌어오지 않는다', async () => {
    renderList({ selectAll: true })
    screen.getByTestId('bulk-status-trigger').focus()
    fireEvent.pointerDown(document.body)
    // jsdom 의 pointerDown 은 초점을 떼지 않는다 — 브라우저처럼 직접 뗀다.
    screen.getByTestId('bulk-status-trigger').blur()
    fireEvent.keyDown(document.body, { key: 'PageDown' })
    fireEvent.click(screen.getByTestId('empty-selection'))
    await afterTimer()
    expect(document.activeElement).toBe(document.body)
  })

  it('밖을 눌러도 초점이 바에 남았으면, 뒤이은 키보드 처리에서는 목록으로 간다', async () => {
    renderList({ selectAll: true })
    screen.getByTestId('bulk-clear').focus()
    fireEvent.pointerDown(document.body)
    await userEvent.setup().keyboard('{Enter}')
    await waitFor(() => expect(document.activeElement).toBe(screen.getByTestId('issue-select-all')))
  })

  it('inert 가 풀리기를 기다리는 사이 다른 곳으로 초점을 옮기면 끌어오지 않는다', async () => {
    renderList({ selectAll: true })
    const root = screen.getByTestId('root')
    screen.getByTestId('bulk-clear').focus()
    root.setAttribute('inert', '')
    fireEvent.click(screen.getByTestId('empty-selection'))
    await afterTimer()
    act(() => screen.getByTestId('outside').focus())
    act(() => screen.getByTestId('outside').blur())
    act(() => root.removeAttribute('inert'))
    await afterTimer()
    expect(document.activeElement).toBe(document.body)
  })

  it.each([
    ['화면에 보이는 골랐던 행을 먼저 쓴다', { 1: -500, 3: 100 }, 3],
    ['보이는 행이 없으면 가장 가까운 행을 쓴다', { 1: -500, 3: 800 }, 3],
  ] as const)('%s', async (_name, tops, expected) => {
    renderList({ rows: [1, 2, 3], picked: [1, 3] })
    // jsdom 은 레이아웃이 없어 체크박스의 화면 위치를 만들어 준다(화면 높이 768).
    for (const [number, top] of Object.entries(tops)) {
      vi.spyOn(screen.getByTestId(`select-issue-${number}`), 'getBoundingClientRect').mockReturnValue(new DOMRect(0, top, 16, 16))
    }
    await pressClear()
    await waitFor(() => expect(document.activeElement).toBe(screen.getByTestId(`select-issue-${expected}`)))
  })

  it('일괄 처리 뒤 선택이 비어도(버튼 초점 상태) 목록으로 간다', async () => {
    renderList({ selectAll: true })
    screen.getByTestId('bulk-status-trigger').focus()
    fireEvent.click(screen.getByTestId('empty-selection'))
    await waitFor(() => expect(document.activeElement).toBe(screen.getByTestId('issue-select-all')))
  })
})
