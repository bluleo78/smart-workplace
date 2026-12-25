// 목록 행 ⋯ 메뉴의 「작업 기록 정리…」(WP-2834) — 보이는 조건(서버가 준 viewerCanCancel), 작업자별 항목,
// 확인 창·정리 요청·쿼리 무효화, 클릭 전파 차단(링크·버튼 행 안에 둬도 행이 안 열린다)을 MSW 로 본다.
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react'
import { http, HttpResponse } from 'msw'
import { useState } from 'react'
import { describe, expect, test, vi } from 'vitest'

import { RowLinkMenu } from '@/components/share/RowLinkMenu'
import { issueShareTarget } from '@/lib/shareTarget'
import { renderScreen } from '@/test/renderScreen'
import type { AgentWorkView, IssueResponse } from '@/types/issue'

import { createAgentWork } from '../../../../e2e/factories/agentWork.factory'
import { createIssue } from '../../../../e2e/factories/issue.factory'
import { AgentWorkRowMenu } from './AgentWorkRowMenu'

const TID = 'row'
const worker = (id: number, name: string) => ({ id, username: `bot${id}`, name, kind: 'AGENT' as const, active: true })
const cancelUrl = (id: number) => `/api/v1/projects/WP/issues/5/agent-work/${id}/cancel`
const stuck = (id: number, name: string, canCancel = true) =>
  createAgentWork({ worker: worker(id, name), stale: true, viewerCanCancel: canCancel })

function issueWith(...agentWork: AgentWorkView[]): IssueResponse {
  return createIssue({ projectKey: 'WP', number: 5, title: '끊긴 이슈', agentWork })
}

describe('AgentWorkRowMenu', () => {
  // WP-2887: 메뉴를 비모달 + 투명 덮개로 열어 body 스타일 변경(전체 재계산)을 피한다.
  const openMenu = async () => {
    const r = renderScreen(<AgentWorkRowMenu issue={issueWith(stuck(7, '클로드'))} testId={TID} />)
    await r.user.click(screen.getByTestId('row-more'))
    await screen.findByTestId('row-menu')
    return r
  }

  test('메뉴가 열린 동안 body 에 pointer-events·스크롤 잠금을 걸지 않는다(WP-2887)', async () => {
    await openMenu()
    expect(document.body.style.pointerEvents).toBe('')
    expect(document.body).not.toHaveAttribute('data-scroll-locked')
  })

  test('덮개를 누르면 메뉴가 닫히고 초점이 ⋯ 로 돌아온다', async () => {
    const { user } = await openMenu()
    await user.click(screen.getByTestId('row-link-menu-overlay'))
    await waitFor(() => expect(screen.queryByTestId('row-menu')).not.toBeInTheDocument())
    await waitFor(() => expect(screen.getByTestId('row-more')).toHaveFocus())
    expect(screen.queryByTestId('row-link-menu-overlay')).not.toBeInTheDocument()
  })

  test('덮개를 마우스로 누르는 동안(pointerdown·mousedown)은 메뉴·덮개가 남고, 누름이 끝난 click 에서 닫힌다(WP-2887 리뷰 후속)', async () => {
    // pointerdown 에서 닫히면 덮개가 mouseup·click 전에 사라져, 그 click 이 아래 행에 닿을 수 있다(Firefox·Safari).
    await openMenu()
    const overlay = screen.getByTestId('row-link-menu-overlay')
    fireEvent.pointerDown(overlay, { button: 0, pointerType: 'mouse' })
    expect(screen.getByTestId('row-menu')).toBeInTheDocument()
    // mousedown 기본 동작(초점 이동)을 막아 Radix 의 바깥 초점 닫기도 일어나지 않게 한다.
    expect(fireEvent.mouseDown(overlay, { button: 0 })).toBe(false)
    expect(screen.getByTestId('row-menu')).toBeInTheDocument()
    expect(screen.getByTestId('row-link-menu-overlay')).toBe(overlay)
    fireEvent.click(overlay)
    await waitFor(() => expect(screen.queryByTestId('row-menu')).not.toBeInTheDocument())
    expect(screen.queryByTestId('row-link-menu-overlay')).not.toBeInTheDocument()
    await waitFor(() => expect(screen.getByTestId('row-more')).toHaveFocus())
  })

  test('덮개를 누르면 그 포인터를 덮개에 묶어, 메뉴 위로 끌어 놓아도 항목이 골라지지 않는다', async () => {
    // jsdom 은 포인터 캡처로 대상을 바꾸지 않으므로 캡처 호출로 판정한다 — 실제 끌어 놓기는 라이브 검증에서 본다.
    await openMenu()
    const overlay = screen.getByTestId('row-link-menu-overlay')
    const capture = vi.spyOn(overlay, 'setPointerCapture')
    fireEvent.pointerDown(overlay, { button: 0, pointerType: 'mouse', pointerId: 7 })
    expect(capture).toHaveBeenCalledWith(7)
  })

  test('덮개를 가운데 단추로 누르면(auxclick) 메뉴가 닫힌다', async () => {
    await openMenu()
    fireEvent(screen.getByTestId('row-link-menu-overlay'), new MouseEvent('auxclick', { bubbles: true, button: 1 }))
    await waitFor(() => expect(screen.queryByTestId('row-menu')).not.toBeInTheDocument())
  })

  test('덮개를 오른쪽 단추로 눌러 auxclick 이 먼저 와도 덮개가 남고, 이어지는 contextmenu 에서 닫힌다', async () => {
    // Windows 순서: mouseup → auxclick(button 2) → contextmenu. auxclick 에서 닫으면 contextmenu 가 아래 행에 닿는다.
    await openMenu()
    const overlay = screen.getByTestId('row-link-menu-overlay')
    fireEvent(overlay, new MouseEvent('auxclick', { bubbles: true, button: 2 }))
    expect(screen.getByTestId('row-menu')).toBeInTheDocument()
    expect(screen.getByTestId('row-link-menu-overlay')).toBe(overlay)
    expect(fireEvent.contextMenu(overlay)).toBe(false)
    await waitFor(() => expect(screen.queryByTestId('row-menu')).not.toBeInTheDocument())
  })

  test('누르는 동안 온 contextmenu(macOS 순서)는 덮개를 남겼다가 누름이 끝나면(포인터 캡처가 풀리면) 닫는다', async () => {
    await openMenu()
    const overlay = screen.getByTestId('row-link-menu-overlay')
    fireEvent.pointerDown(overlay, { button: 2, pointerType: 'mouse', pointerId: 3 })
    expect(fireEvent.contextMenu(overlay)).toBe(false)
    // mouseup·auxclick 이 아직 오지 않았으니 덮개가 남아 그것들을 받는다.
    expect(screen.getByTestId('row-link-menu-overlay')).toBe(overlay)
    fireEvent(overlay, new MouseEvent('auxclick', { bubbles: true, button: 2 }))
    expect(screen.getByTestId('row-menu')).toBeInTheDocument()
    fireEvent(overlay, new Event('lostpointercapture', { bubbles: true }))
    await waitFor(() => expect(screen.queryByTestId('row-menu')).not.toBeInTheDocument())
  })

  test('덮개에 온 contextmenu 는 브라우저 메뉴를 막고 메뉴를 닫는다', async () => {
    await openMenu()
    const notPrevented = fireEvent.contextMenu(screen.getByTestId('row-link-menu-overlay'))
    expect(notPrevented).toBe(false)
    await waitFor(() => expect(screen.queryByTestId('row-menu')).not.toBeInTheDocument())
  })

  test('body 가 pointer-events:none 이어도 덮개는 누름을 받는다', async () => {
    // user-event 는 body 가 none 이면 ⋯ 를 누르지 못하므로, 메뉴를 연 직후 모달이 건 상황을 만든다.
    await openMenu()
    document.body.style.pointerEvents = 'none'
    try {
      expect(screen.getByTestId('row-link-menu-overlay')).toHaveClass('pointer-events-auto')
    } finally {
      document.body.style.pointerEvents = ''
    }
  })

  test('덮개 누름·우클릭은 부른 쪽(행·목록)의 onClick·onContextMenu 로 올라가지 않는다', async () => {
    // RowLinkMenu 를 직접 띄운다 — AgentWorkRowMenu 는 감싼 span 이 이미 전파를 막아 덮개의 차단을 가린다.
    const onRowClick = vi.fn()
    const onRowContextMenu = vi.fn()
    const onClose = vi.fn()
    renderScreen(
      <div onClick={onRowClick} onContextMenu={onRowContextMenu}>
        <RowLinkMenu target={issueShareTarget('WP', 5, '끊긴 이슈')} anchor={{ x: 0, y: 0, align: 'end' }} onClose={onClose} testId="direct-menu" />
      </div>,
    )
    const overlay = await screen.findByTestId('row-link-menu-overlay')
    fireEvent.click(overlay)
    fireEvent.contextMenu(overlay)
    expect(onRowClick).not.toHaveBeenCalled()
    expect(onRowContextMenu).not.toHaveBeenCalled()
    expect(onClose).toHaveBeenCalled()
  })

  test('Esc 로 닫으면 초점이 ⋯ 로 돌아온다', async () => {
    const { user } = await openMenu()
    await user.keyboard('{Escape}')
    await waitFor(() => expect(screen.queryByTestId('row-menu')).not.toBeInTheDocument())
    expect(screen.queryByTestId('row-link-menu-overlay')).not.toBeInTheDocument()
    await waitFor(() => expect(screen.getByTestId('row-more')).toHaveFocus())
  })

  test('⋯ 를 누르면 링크 복사·키 복사·채팅·이슈로 보내기… 가 보인다', async () => {
    const { user } = renderScreen(<AgentWorkRowMenu issue={issueWith(stuck(7, '클로드'))} testId={TID} />)
    const more = screen.getByTestId('row-more')
    // WP-3572: 이름에 이슈 키가 들어가고, 툴팁은 그대로다.
    expect(more).toHaveAccessibleName('WP-5 더 보기')
    expect(more).toHaveAttribute('title', '더 보기')
    expect(more).toHaveAttribute('aria-haspopup', 'menu')
    await user.click(more)
    const menu = await screen.findByTestId('row-menu')
    expect(within(menu).getByText('링크 복사')).toBeInTheDocument()
    expect(within(menu).getByText('키 복사')).toBeInTheDocument()
    expect(within(menu).getByText(/채팅·이슈로 보내기/)).toBeInTheDocument()
  })

  test('행이 둘이면 ⋯ 이름이 각자의 이슈 키로 구분된다(WP-3572)', () => {
    renderScreen(
      <>
        <AgentWorkRowMenu issue={issueWith()} testId="first" />
        <AgentWorkRowMenu issue={createIssue({ projectKey: 'QAW', number: 1 })} testId="second" />
      </>,
    )
    // getByRole 은 같은 이름이 둘 이상이면 실패하므로, 이름마다 단추가 하나뿐임도 함께 본다.
    expect(screen.getByRole('button', { name: 'WP-5 더 보기' })).toBe(screen.getByTestId('first-more'))
    expect(screen.getByRole('button', { name: 'QAW-1 더 보기' })).toBe(screen.getByTestId('second-more'))
  })

  test('viewerCanCancel 항목이 있으면 「작업 기록 정리…」가 보이고, 없으면 안 보인다', async () => {
    const first = renderScreen(<AgentWorkRowMenu issue={issueWith(stuck(7, '클로드'))} testId={TID} />)
    await first.user.click(screen.getByTestId('row-more'))
    expect(await screen.findByTestId('row-cancel-7')).toHaveTextContent('작업 기록 정리…')
    first.unmount()

    const second = renderScreen(<AgentWorkRowMenu issue={issueWith(stuck(7, '클로드', false), createAgentWork({ worker: worker(8, '제미니') }))} testId={TID} />)
    await second.user.click(screen.getByTestId('row-more'))
    await screen.findByTestId('row-menu')
    expect(screen.queryByTestId('row-cancel-7')).not.toBeInTheDocument()
    expect(screen.queryByTestId('row-cancel-8')).not.toBeInTheDocument()
    expect(screen.queryByText(/작업 기록 정리/)).not.toBeInTheDocument()
  })

  test('끊긴 작업자가 둘이면 이름 붙은 항목 둘 — 두 번째를 골라 정리하면 그 작업자 cancel URL 만 호출된다', async () => {
    const calls: number[] = []
    const handlers = [7, 8].map((id) => http.post(cancelUrl(id), () => (calls.push(id), HttpResponse.json({ canceled: true }))))
    const { user } = renderScreen(<AgentWorkRowMenu issue={issueWith(stuck(7, '클로드'), stuck(8, '제미니'))} testId={TID} />, { handlers })
    await user.click(screen.getByTestId('row-more'))
    expect(await screen.findByTestId('row-cancel-7')).toHaveTextContent('작업 기록 정리… (클로드)')
    expect(screen.getByTestId('row-cancel-8')).toHaveTextContent('작업 기록 정리… (제미니)')
    await user.click(screen.getByTestId('row-cancel-8'))
    const dialog = await screen.findByRole('alertdialog')
    expect(within(dialog).getByText(/제미니 의 「작업 중」 기록을/)).toBeInTheDocument()
    await user.click(within(dialog).getByTestId('agent-work-8-cancel-confirm'))
    await waitFor(() => expect(calls).toEqual([8]))
    await waitFor(() => expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument())
  })

  test("정리를 누르면 cancel API 호출 후 ['ai-tasks'] 와 ['issues','search','WP'] 쿼리가 무효화된다", async () => {
    const calls: string[] = []
    const { user, queryClient } = renderScreen(<AgentWorkRowMenu issue={issueWith(stuck(7, '클로드'))} testId={TID} />, {
      handlers: [http.post(cancelUrl(7), () => (calls.push('post'), HttpResponse.json({ canceled: true })))],
    })
    const invalidate = vi.spyOn(queryClient, 'invalidateQueries')
    await user.click(screen.getByTestId('row-more'))
    await user.click(await screen.findByTestId('row-cancel-7'))
    await user.click(within(await screen.findByRole('alertdialog')).getByTestId('agent-work-7-cancel-confirm'))
    await waitFor(() => expect(calls).toEqual(['post']))
    await waitFor(() => {
      const keys = invalidate.mock.calls.map((c) => c[0]?.queryKey)
      expect(keys).toContainEqual(['ai-tasks'])
      expect(keys).toContainEqual(['issues', 'search', 'WP'])
    })
  })

  test('닫기를 누르면 API 를 부르지 않고 초점이 ⋯ 로 돌아온다', async () => {
    const calls: string[] = []
    const { user } = renderScreen(<AgentWorkRowMenu issue={issueWith(stuck(7, '클로드'))} testId={TID} />, {
      handlers: [http.post(cancelUrl(7), () => (calls.push('x'), HttpResponse.json({ canceled: true })))],
    })
    await user.click(screen.getByTestId('row-more'))
    await user.click(await screen.findByTestId('row-cancel-7'))
    await user.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: '닫기' }))
    await waitFor(() => expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument())
    await waitFor(() => expect(screen.getByTestId('row-more')).toHaveFocus())
    expect(calls).toEqual([])
  })

  test('부모 onClick 이 있는 요소 안에 두어도 ⋯·항목·확인 창 클릭이 부모 onClick 을 부르지 않는다', async () => {
    const parentClick = vi.fn()
    const { user } = renderScreen(
      // 개인 위임 상자 행처럼 행 전체가 클릭 대상인 자리 — 행이 열리면 안 된다.
      <div role="button" tabIndex={0} onClick={parentClick} onKeyDown={parentClick}>
        <AgentWorkRowMenu issue={issueWith(stuck(7, '클로드'))} testId={TID} />
      </div>,
      { handlers: [http.post(cancelUrl(7), () => HttpResponse.json({ canceled: true }))] },
    )
    await user.click(screen.getByTestId('row-more'))
    await user.click(await screen.findByTestId('row-cancel-7'))
    const dialog = await screen.findByRole('alertdialog')
    await user.click(within(dialog).getByText('작업 기록을 정리할까요?'))
    await user.click(within(dialog).getByTestId('agent-work-7-cancel-confirm'))
    await waitFor(() => expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument())
    expect(parentClick).not.toHaveBeenCalled()
  })

  test('409 면 「방금 새 보고가 와서 정리하지 않았습니다」 토스트', async () => {
    const { user } = renderScreen(<AgentWorkRowMenu issue={issueWith(stuck(7, '클로드'))} testId={TID} />, {
      handlers: [http.post(cancelUrl(7), () => HttpResponse.json({ message: 'x' }, { status: 409 }))],
    })
    await user.click(screen.getByTestId('row-more'))
    await user.click(await screen.findByTestId('row-cancel-7'))
    await user.click(within(await screen.findByRole('alertdialog')).getByTestId('agent-work-7-cancel-confirm'))
    expect(await screen.findByText('방금 새 보고가 와서 정리하지 않았습니다')).toBeInTheDocument()
    await waitFor(() => expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument())
  })

  test('정리 중(pending) 다시 렌더돼 viewerCanCancel 이 false 가 되어도 확인 창이 유지되고 끝나면 닫힌다', async () => {
    let release: () => void = () => {}
    const gate = new Promise<void>((r) => (release = r))
    let setIssue: (i: IssueResponse) => void = () => {}
    function Harness() {
      const [issue, set] = useState(issueWith(stuck(7, '클로드')))
      setIssue = set
      return <AgentWorkRowMenu issue={issue} testId={TID} />
    }
    const { user } = renderScreen(<Harness />, {
      handlers: [http.post(cancelUrl(7), async () => (await gate, HttpResponse.json({ canceled: true })))],
    })
    await user.click(screen.getByTestId('row-more'))
    await user.click(await screen.findByTestId('row-cancel-7'))
    await user.click(within(await screen.findByRole('alertdialog')).getByTestId('agent-work-7-cancel-confirm'))
    // 요청이 걸린 채 목록이 다시 읽혀 이 행의 정리 가능 표시가 사라진다.
    act(() => setIssue(issueWith(stuck(7, '클로드', false))))
    expect(screen.getByRole('alertdialog')).toBeInTheDocument()
    expect(screen.getByTestId('agent-work-7-cancel-confirm')).toBeDisabled()
    release()
    await waitFor(() => expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument())
  })
})
