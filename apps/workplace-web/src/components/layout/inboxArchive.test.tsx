// 알림 창 「알림 | 보관함」 전환·보관함 목록·줄 되돌리기(WP-1690), 빈 상태 CTA·조회 실패 표시(WP-1848) — 화면 컴포넌트 테스트.
// InboxList 만 renderScreen 으로 띄우고(Popover 없이), MSW 로 알림·보관함·되돌리기 API 를 모킹한다.
import type { QueryClient } from '@tanstack/react-query'
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react'
import { http, HttpResponse } from 'msw'
import { useState } from 'react'
import { describe, expect, test, vi } from 'vitest'

import { InboxList, type InboxView, InboxViewTabs } from '@/components/layout/InboxList'
import { notificationKeys } from '@/hooks/queries/notificationKeys'
import { controlIntersection } from '@/test/kits/layout'
import { InboxHarness, inboxSupportHandlers, notif, renderInbox } from '@/test/kits/notifications/inboxTestKit'
import { gate } from '@/test/loadErrorRetry'
import { server } from '@/test/msw/server'
import { renderScreen } from '@/test/renderScreen'

/**
 * 데스크톱 팝오버 모양(자체 제목 행)과 모바일 전체 화면 모양(hideHeader + 바깥 탭)을 한 문서에 함께 띄운다(WP-1848).
 * 두 모양이 동시에 있어도 포커스 이동이 id 조회에 기대지 않고 포커스가 각자 인스턴스의 탭으로 가는지 본다.
 */
function BothHarness() {
  const [popView, setPopView] = useState<InboxView>('inbox')
  const [pageView, setPageView] = useState<InboxView>('inbox')
  return (
    <>
      <div data-testid="pop">
        <InboxList enabled view={popView} onViewChange={setPopView} />
      </div>
      <div data-testid="page">
        <InboxViewTabs view={pageView} onChange={setPageView} />
        <InboxList enabled view={pageView} onViewChange={setPageView} hideHeader screenEmpty />
      </div>
    </>
  )
}


describe('알림 창 보관함 전환', () => {
  test('알림 탭이 기본이고 aria-selected 가 맞다', async () => {
    renderInbox()
    expect(await screen.findAllByTestId('inbox-item')).toHaveLength(1)
    expect(screen.getByRole('tablist')).toBeInTheDocument()
    expect(screen.getByTestId('inbox-tab-inbox')).toHaveAttribute('aria-selected', 'true')
    expect(screen.getByTestId('inbox-tab-archive')).toHaveAttribute('aria-selected', 'false')
  })

  test('탭 전환: 보관함을 누르면 GET /notifications/archived 결과가 보이고 모두 읽음·읽은 알림 보관이 숨는다', async () => {
    const { user } = renderInbox({ archived: [notif({ id: 5, issueTitle: '보관된 이슈' })] })
    await screen.findAllByTestId('inbox-item')
    expect(screen.getByTestId('inbox-mark-all')).toBeInTheDocument()
    await user.click(screen.getByTestId('inbox-tab-archive'))
    const item = await screen.findByText(/보관된 이슈/)
    expect(item).toBeInTheDocument()
    expect(screen.queryByText(/리팩터링/)).not.toBeInTheDocument()
    expect(screen.getByTestId('inbox-tab-archive')).toHaveAttribute('aria-selected', 'true')
    expect(screen.queryByTestId('inbox-mark-all')).not.toBeInTheDocument()
    expect(screen.queryByTestId('inbox-archive-read')).not.toBeInTheDocument()
  })

  test('되돌리기: POST /notifications/unarchive 본문 { ids: [<id>] } 를 보내고 그 줄이 보관함에서 사라진다', async () => {
    const { user, unarchived } = renderInbox({ archived: [notif({ id: 5, issueTitle: '보관된 이슈' })] })
    await user.click(await screen.findByTestId('inbox-tab-archive'))
    await screen.findByText(/보관된 이슈/)
    await user.click(screen.getByTestId('inbox-unarchive'))
    await waitFor(() => expect(unarchived).toEqual([[5]]))
    await waitFor(() => expect(screen.queryByText(/보관된 이슈/)).not.toBeInTheDocument())
    expect(await screen.findByTestId('inbox-empty')).toHaveTextContent('보관한 알림이 없습니다')
  })

  test('되돌리기 성공 뒤 「되돌렸습니다」 토스트가 뜬다', async () => {
    const { user } = renderInbox({ archived: [notif({ id: 5, issueTitle: '보관된 이슈' })] })
    await user.click(await screen.findByTestId('inbox-tab-archive'))
    await screen.findByText(/보관된 이슈/)
    await user.click(screen.getByTestId('inbox-unarchive'))
    expect(await screen.findByText('되돌렸습니다')).toBeInTheDocument()
  })

  // 포커스 복구는 공용 훅(useListFocusRescue)이 한다 — 클릭으로 버튼에 포커스가 간 것을 focusin 으로 기억하고, 행이 빠지면 같은 자리 행(<li>)으로.
  test('가운데 행을 되돌리면 포커스가 같은 자리에 온 다음 행으로 간다', async () => {
    const { user } = renderInbox({ archived: [notif({ id: 5 }), notif({ id: 6 }), notif({ id: 7 })] })
    await user.click(await screen.findByTestId('inbox-tab-archive'))
    const buttons = await screen.findAllByTestId('inbox-unarchive')
    await user.click(buttons[1])
    await waitFor(() => expect(document.activeElement).toHaveAttribute('data-inbox-row-id', '7'))
    expect(document.activeElement?.tagName).toBe('LI')
    expect(document.querySelector('[data-inbox-row-id="6"]')).toBeNull()
  })

  // 알림 행은 채팅 메시지 표식(data-message-id)을 달지 않는다 — 메시지 링크 이동(useMessageLinkJump)이 문서 전체에서 그 표식을 찾아,
  // 알림 창이 열려 있으면 같은 id 의 알림 행을 실제 메시지 대신 강조했다(WP-1845 리뷰).
  test('알림 행은 data-message-id 가 아니라 자기 표식(data-inbox-row-id)을 단다', async () => {
    renderInbox({ inbox: [notif({ id: 1 }), notif({ id: 2 })] })
    const items = await screen.findAllByTestId('inbox-item')
    expect(items).toHaveLength(2)
    expect(document.querySelector('[data-message-id]')).toBeNull()
    expect(document.querySelectorAll('[data-inbox-row-id]')).toHaveLength(2)
  })

  test('마지막 행을 되돌리면 앞 행으로 간다', async () => {
    const { user } = renderInbox({ archived: [notif({ id: 5 }), notif({ id: 6 })] })
    await user.click(await screen.findByTestId('inbox-tab-archive'))
    const buttons = await screen.findAllByTestId('inbox-unarchive')
    await user.click(buttons[1])
    await waitFor(() => expect(document.activeElement).toHaveAttribute('data-inbox-row-id', '5'))
  })

  // 목록 영역은 tabpanel(WP-1843)이라 늘 tabIndex 가 있다 — 복구가 임시 tabindex 를 달고 떼며 패널의 Tab 정지점 규칙을 덮지 않는지도 본다.
  test('하나뿐인 행을 되돌리면 목록 영역(tabpanel)으로 가고, 패널 tabindex 규칙은 그대로다', async () => {
    const { user } = renderInbox({ archived: [notif({ id: 5 })] })
    await user.click(await screen.findByTestId('inbox-tab-archive'))
    const btn = await screen.findByTestId('inbox-unarchive')
    const panel = screen.getByRole('tabpanel')
    expect(panel).toHaveAttribute('data-testid', 'inbox-scroll-area')
    expect(panel).toHaveAttribute('tabindex', '-1')
    await user.click(btn)
    await waitFor(() => expect(document.activeElement).toBe(panel))
    // 빈 상태여도 패널은 Tab 정지점이 아니다(-1 — 안의 CTA 가 정지점, WP-1843). 프로그램 초점은 받으므로 복구 도착지로 쓴다.
    // 보기는 보관함 그대로라 받은 탭으로 옮기지 않는다(WP-1848 의 탭 이동은 보기 전환 때만).
    expect(panel).toHaveAttribute('tabindex', '-1')
    expect(screen.getByTestId('inbox-tab-archive')).toHaveAttribute('aria-selected', 'true')
    // 패널을 떠나도 복구가 tabindex 를 바꿔 두지 않는다 — 패널의 Tab 정지점 규칙(WP-1843) 그대로.
    screen.getByTestId('inbox-tab-archive').focus()
    expect(panel).toHaveAttribute('tabindex', '-1')
  })

  // 키보드(Enter 의 click — detail 0)로 되돌리면 복구된 영역에 초점 링 표지가 달리고, 마우스면 없다(WP-2878).
  test('하나뿐인 행을 키보드로 되돌리면 영역에 초점 링 표지가 달리고, 다른 곳으로 옮기면 떨어진다 (WP-2878)', async () => {
    const { user } = renderInbox({ archived: [notif({ id: 5 })] })
    await user.click(await screen.findByTestId('inbox-tab-archive'))
    const btn = await screen.findByTestId('inbox-unarchive')
    const panel = screen.getByRole('tabpanel')
    // 실제 키보드처럼 단추에 초점이 있어야, 행이 빠질 때 초점을 잃어 복구가 돈다.
    btn.focus()
    fireEvent.click(btn, { detail: 0 })
    await waitFor(() => expect(document.activeElement).toBe(panel))
    expect(panel).toHaveAttribute('data-focus-ring')
    screen.getByTestId('inbox-tab-archive').focus()
    expect(panel).not.toHaveAttribute('data-focus-ring')
  })

  test('하나뿐인 행을 마우스로 되돌리면 영역에 초점은 가되 초점 링 표지는 없다 (WP-2878)', async () => {
    const { user } = renderInbox({ archived: [notif({ id: 5 })] })
    await user.click(await screen.findByTestId('inbox-tab-archive'))
    const btn = await screen.findByTestId('inbox-unarchive')
    const panel = screen.getByRole('tabpanel')
    // jsdom 은 :focus-visible 을 구분하지 못해 마우스 초점(거짓)을 흉내 낸다.
    const original = Element.prototype.matches
    vi.spyOn(btn, 'matches').mockImplementation((s: string) =>
      s === ':focus-visible' ? false : original.call(btn, s),
    )
    await user.click(btn)
    await waitFor(() => expect(document.activeElement).toBe(panel))
    expect(panel).not.toHaveAttribute('data-focus-ring')
  })

  /** 보관함이 다른 까닭(다른 탭에서 되돌림)으로 비면 영역으로 초점이 복구되되 링 표지는 없어야 한다(WP-2878 리뷰). */
  async function expectNoRingAfterExternalEmpty(queryClient: QueryClient, panel: HTMLElement) {
    server.use(http.get('/api/v1/notifications/archived', () => HttpResponse.json([])))
    await act(() => queryClient.invalidateQueries({ queryKey: notificationKeys.archived() }))
    await waitFor(() => expect(document.activeElement).toBe(panel))
    expect(panel).not.toHaveAttribute('data-focus-ring')
  }

  // 키보드 표지는 그 되돌리기의 복구에만 쓴다(WP-2878 리뷰) — 남은 표지가 나중에 다른 까닭으로 목록이 빌 때 링을 그리지 않게.
  test('키보드로 앞 행을 되돌린 뒤 남은 행이 다시 받기로 빠지면 영역에 초점 링 표지가 없다 (WP-2878)', async () => {
    const { user, queryClient } = renderInbox({ archived: [notif({ id: 5 }), notif({ id: 6 })] })
    await user.click(await screen.findByTestId('inbox-tab-archive'))
    await waitFor(() => expect(screen.getAllByTestId('inbox-unarchive')).toHaveLength(2))
    const btn = screen.getAllByTestId('inbox-unarchive')[0]
    btn.focus()
    fireEvent.click(btn, { detail: 0 })
    // 앞 행이 빠지고 초점은 남은 행으로 간다(행 복구 — 영역 복구가 아니다).
    await waitFor(() => expect(screen.getAllByTestId('inbox-item')).toHaveLength(1))
    const panel = screen.getByRole('tabpanel')
    await waitFor(() => expect(panel.contains(document.activeElement)).toBe(true))
    expect(document.activeElement).not.toBe(panel)
    // 남은 행이 다른 까닭(다른 탭에서 되돌림)으로 빠진다 — 키보드 되돌리기가 아니므로 링 표지가 없어야 한다.
    await expectNoRingAfterExternalEmpty(queryClient, panel)
  })

  test('키보드 되돌리기가 실패한 뒤 그 행이 다시 받기로 빠지면 영역에 초점 링 표지가 없다 (WP-2878)', async () => {
    const { user, queryClient } = renderInbox({ archived: [notif({ id: 5 })], unarchiveFails: true })
    await user.click(await screen.findByTestId('inbox-tab-archive'))
    const btn = await screen.findByTestId('inbox-unarchive')
    btn.focus()
    fireEvent.click(btn, { detail: 0 })
    expect(await screen.findByText('되돌리지 못했습니다')).toBeInTheDocument()
    const panel = screen.getByRole('tabpanel')
    await expectNoRingAfterExternalEmpty(queryClient, panel)
  })

  // 리뷰 후속 #2832 — 두 행을 키보드로 잇달아 되돌려 그사이 목록이 바뀌어도, 마지막으로 빠진 행이 키보드로 되돌린 것이면 링 표지를 단다.
  test('두 행을 키보드로 잇달아 되돌리고 뒤 행이 마지막으로 빠지면 영역에 초점 링 표지가 달린다 (WP-2878)', async () => {
    let rows = [notif({ id: 5 }), notif({ id: 6 })]
    let releaseSecond = () => {}
    const second = new Promise<void>((r) => (releaseSecond = r))
    const { user } = renderInbox({ archived: rows })
    server.use(
      http.get('/api/v1/notifications/archived', () => HttpResponse.json(rows)),
      http.post('/api/v1/notifications/unarchive', async ({ request }) => {
        const { ids } = (await request.json()) as { ids: number[] }
        if (ids.includes(6)) await second
        rows = rows.filter((r) => !ids.includes(r.id))
        return HttpResponse.json({ restoredIds: ids })
      }),
    )
    await user.click(await screen.findByTestId('inbox-tab-archive'))
    await waitFor(() => expect(screen.getAllByTestId('inbox-unarchive')).toHaveLength(2))
    const [first, last] = screen.getAllByTestId('inbox-unarchive')
    first.focus()
    fireEvent.click(first, { detail: 0 })
    last.focus()
    fireEvent.click(last, { detail: 0 })
    // 앞 행이 먼저 빠진다 — 초점은 뒤 행 단추에 그대로 있다.
    await waitFor(() => expect(screen.getAllByTestId('inbox-item')).toHaveLength(1))
    const panel = screen.getByRole('tabpanel')
    releaseSecond()
    await waitFor(() => expect(document.activeElement).toBe(panel))
    expect(panel).toHaveAttribute('data-focus-ring')
  })

  test('앞 행을 키보드로, 뒤 행을 마우스로 되돌려 둘이 함께 빠지면 마지막 클릭(마우스)을 따라 링 표지가 없다 (WP-2878)', async () => {
    let rows = [notif({ id: 5 }), notif({ id: 6 })]
    let release = () => {}
    const both = new Promise<void>((r) => (release = r))
    const { user } = renderInbox({ archived: rows })
    server.use(
      http.get('/api/v1/notifications/archived', () => HttpResponse.json(rows)),
      http.post('/api/v1/notifications/unarchive', async ({ request }) => {
        const { ids } = (await request.json()) as { ids: number[] }
        await both
        rows = rows.filter((r) => !ids.includes(r.id))
        return HttpResponse.json({ restoredIds: ids })
      }),
    )
    await user.click(await screen.findByTestId('inbox-tab-archive'))
    await waitFor(() => expect(screen.getAllByTestId('inbox-unarchive')).toHaveLength(2))
    const [first, last] = screen.getAllByTestId('inbox-unarchive')
    first.focus()
    fireEvent.click(first, { detail: 0 })
    last.focus()
    // 마우스 클릭(detail 1, 초점은 :focus-visible 아님)
    const original = Element.prototype.matches
    vi.spyOn(last, 'matches').mockImplementation((s: string) => (s === ':focus-visible' ? false : original.call(last, s)))
    fireEvent.click(last, { detail: 1 })
    release()
    const panel = screen.getByRole('tabpanel')
    await waitFor(() => expect(document.activeElement).toBe(panel))
    expect(panel).not.toHaveAttribute('data-focus-ring')
  })

  // 모바일 모양(탭이 InboxList 밖)에서도 같은 결과 — 복구 훅과 InboxViewTabs 의 효과 순서가 바뀌어도 패널에 남는다.
  test('탭이 목록 밖(hideHeader)이어도 하나뿐인 행을 되돌리면 목록 영역으로 간다', async () => {
    const { user } = renderInbox({ archived: [notif({ id: 5 })], hideHeader: true })
    await user.click(await screen.findByTestId('inbox-tab-archive'))
    const btn = await screen.findByTestId('inbox-unarchive')
    await user.click(btn)
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole('tabpanel')))
  })

  test('되돌리기 실패면 포커스가 그 버튼에 그대로 있고 성공 토스트가 없다', async () => {
    const { user } = renderInbox({
      archived: [notif({ id: 5 })],
      unarchiveFails: true,
    })
    await user.click(await screen.findByTestId('inbox-tab-archive'))
    const btn = await screen.findByTestId('inbox-unarchive')
    await user.click(btn)
    expect(await screen.findByText('되돌리지 못했습니다')).toBeInTheDocument()
    await waitFor(() => expect(document.activeElement).toBe(btn))
    expect(screen.queryByText('되돌렸습니다')).toBeNull()
  })

  test('archive view: 되돌리기는 이동하지 않는다', async () => {
    const { user, location } = renderInbox({ archived: [notif({ id: 5 })] })
    await user.click(await screen.findByTestId('inbox-tab-archive'))
    const btn = await screen.findByTestId('inbox-unarchive')
    const before = location()
    await user.click(btn)
    expect(location()).toEqual(before)
  })

  test('보관함 줄을 누르면 알림 대상으로 이동한다', async () => {
    const { user, location } = renderInbox({ archived: [notif({ id: 5 })] })
    await user.click(await screen.findByTestId('inbox-tab-archive'))
    const row = await screen.findByTestId('inbox-item')
    await user.click(within(row).getByText(/리팩터링/))
    await waitFor(() => expect(location()).not.toEqual('/'))
  })

  test('빈 보관함이면 「보관한 알림이 없습니다」', async () => {
    const { user } = renderInbox({ archived: [] })
    await user.click(await screen.findByTestId('inbox-tab-archive'))
    expect(await screen.findByTestId('inbox-empty')).toHaveTextContent('보관한 알림이 없습니다')
  })

  test('screenEmpty 면 빈 보관함도 전체 화면 빈 상태 규격으로 보인다', async () => {
    const { user } = renderInbox({ archived: [], screenEmpty: true })
    await user.click(await screen.findByTestId('inbox-tab-archive'))
    expect(await screen.findByTestId('inbox-empty')).toHaveTextContent('보관한 알림이 없습니다')
  })

  // WP-1843: 목록 영역은 선택 탭에 이어진 tabpanel 이다(APG Tabs). 모바일은 탭이 화면 머리에 따로 있어 id 로 잇는다.
  test('목록 영역은 선택 탭에 이어진 tabpanel', async () => {
    const { user } = renderInbox({ archived: [notif({ id: 5, issueTitle: '보관된 이슈' })] })
    await screen.findAllByTestId('inbox-item')
    const panel = screen.getByRole('tabpanel')
    expect(panel).toHaveAttribute('id', 'inbox-view-panel')
    expect(panel).toHaveAttribute('aria-labelledby', 'inbox-view-tab-inbox')
    expect(panel).toHaveAttribute('data-testid', 'inbox-scroll-area')
    // 행이 있으면 패널은 Tab 정지점이 아니다(첫 행 단추가 Tab 정지점). -1 은 스크립트 초점만 받는다(로딩 중 둔 초점 유지).
    expect(panel).toHaveAttribute('tabindex', '-1')
    await user.click(screen.getByTestId('inbox-tab-archive'))
    await screen.findByText(/보관된 이슈/)
    expect(screen.getByRole('tabpanel')).toHaveAttribute('aria-labelledby', 'inbox-view-tab-archive')
  })

  // WP-1843: 로딩 중에는 패널이 Tab 정지점(0)이고, 로딩 중에 둔 초점은 행이 도착해도 남는다(-1 로 내려가도 초점 유지).
  test('불러오는 중 패널은 Tab 정지점이고, 초점을 둔 채 행이 도착해도 남는다', async () => {
    let release: () => void = () => {}
    const gate = new Promise<void>((resolve) => {
      release = resolve
    })
    renderScreen(<InboxHarness />, {
      path: '/',
      handlers: [
        http.get('/api/v1/notifications', async () => {
          // 풀어 줄 때까지 응답을 보류해 로딩 상태를 붙잡는다.
          await gate
          return HttpResponse.json([notif({ id: 1 })])
        }),
        http.get('/api/v1/notifications/archived', () => HttpResponse.json([])),
        ...inboxSupportHandlers(),
      ],
    })
    const panel = await screen.findByRole('tabpanel')
    expect(await screen.findByText(/불러오는 중/)).toBeInTheDocument()
    expect(panel).toHaveAttribute('tabindex', '0')
    panel.focus()
    expect(panel).toHaveFocus()
    release()
    await screen.findAllByTestId('inbox-item')
    expect(panel).toHaveAttribute('tabindex', '-1')
    expect(panel).toHaveFocus()
  })

  // WP-1843 리뷰 후속: 빈 상태(CTA)·조회 실패(다시 시도)에는 안에 초점 받을 단추가 있어 패널을 Tab 정지점으로 더하지 않는다.
  // 패널이 빠진 만큼 그 단추가 켜진 채 Tab 순서에 있어야 한다(꺼지거나 -1 이면 그 상태에 정지점이 없어진다).
  test.each([
    { state: '빈 목록', opts: { inbox: [] }, control: 'inbox-empty-action' },
    { state: '조회 실패', opts: { inboxStatus: 500 }, control: 'inbox-error-retry' },
  ])('$state 패널은 Tab 정지점이 아니고 안의 단추가 정지점이다', async ({ opts, control }) => {
    renderInbox(opts)
    const button = await screen.findByTestId(control)
    expect(screen.getByRole('tabpanel')).toHaveAttribute('tabindex', '-1')
    expect(button).toBeEnabled()
    expect(button).not.toHaveAttribute('tabindex', '-1')
  })

  test('탭의 aria-controls 값이 패널 id 와 같다', async () => {
    renderInbox()
    await screen.findAllByTestId('inbox-item')
    const panel = screen.getByRole('tabpanel')
    expect(screen.getByTestId('inbox-tab-inbox')).toHaveAttribute('aria-controls', panel.id)
    expect(screen.getByTestId('inbox-tab-archive')).toHaveAttribute('aria-controls', panel.id)
  })
})

describe('보관함 줄 되돌리기 — 처리 중 비활성은 그 줄만', () => {
  /**
   * 보관함 두 줄(5 「첫째」·6 「둘째」)을 띄운다. 줄 5 의 되돌리기 요청은 `release5()` 까지 걸어 두고, 줄 6 은 바로 끝낸다.
   * 서버는 되돌린 id 를 기억해 그 뒤 보관함 조회에서 뺀다 — 조회는 요청을 받은 순간의 목록으로 답한다.
   * `holdGets()` 뒤 보관함 조회는 `releaseGets()` 까지 걸린다(늦게 도착하는 재조회 재현).
   */
  async function renderTwoRows() {
    const requested: number[][] = []
    const restored = new Set<number>()
    const unarchive5 = gate()
    const gets = gate()
    let holding = false
    const view = renderScreen(<InboxHarness />, {
      path: '/',
      handlers: [
        http.get('/api/v1/notifications', () => HttpResponse.json([])),
        http.get('/api/v1/notifications/archived', async () => {
          const snapshot = [notif({ id: 5, issueTitle: '첫째' }), notif({ id: 6, issueTitle: '둘째' })].filter(
            (n) => !restored.has(n.id),
          )
          if (holding) await gets.promise
          return HttpResponse.json(snapshot)
        }),
        ...inboxSupportHandlers(),
        http.post('/api/v1/notifications/unarchive', async ({ request }) => {
          const body = (await request.json()) as { ids: number[] }
          requested.push(body.ids)
          if (body.ids[0] === 5) await unarchive5.promise
          body.ids.forEach((id) => restored.add(id))
          return HttpResponse.json({ restoredIds: body.ids })
        }),
      ],
    })
    await view.user.click(await screen.findByTestId('inbox-tab-archive'))
    await screen.findByText(/둘째/)
    const [first, second] = screen.getAllByTestId('inbox-unarchive')
    return {
      user: view.user,
      first,
      second,
      requested,
      release5: unarchive5.release,
      holdGets: () => {
        holding = true
      },
      releaseGets: gets.release,
    }
  }

  // 한 줄 되돌리기 요청이 걸려 있는 동안에도 다른 줄의 「되돌리기」는 눌리고 요청이 나간다(전체 비활성이면 클릭이 소리 없이 무시됨).
  test('한 줄이 처리 중이어도 다른 줄 단추는 눌린다', async () => {
    const { user, first, second, requested, release5 } = await renderTwoRows()
    await user.click(first)
    await waitFor(() => expect(requested).toEqual([[5]]))
    // 처리 중인 그 줄만 aria-disabled(포커스를 빼지 않는 잠금), 다른 줄은 눌린다.
    await waitFor(() => expect(first).toHaveAttribute('aria-disabled', 'true'))
    expect(first).toBeEnabled()
    expect(first).toHaveFocus()
    expect(second).not.toHaveAttribute('aria-disabled')
    // 처리 중인 줄을 다시 눌러도 요청이 나가지 않는다.
    await user.click(first)
    expect(requested).toEqual([[5]])
    await user.click(second)
    await waitFor(() => expect(requested).toEqual([[5], [6]]))
    release5()
  })

  // 두 줄을 빠르게 되돌리면 마지막 호출(6)만 잠그던 판정으로는 앞 줄(5)이 요청이 끝나기 전에 다시 눌렸다(WP-1845 리뷰).
  // 진행 중인 호출을 모두 뮤테이션 캐시에서 읽으므로 뒤 줄 요청이 먼저 끝나 빠져도 앞 줄은 잠긴 채다.
  test('두 줄을 빠르게 되돌리면 뒤 줄이 먼저 끝나 빠져도 아직 처리 중인 앞 줄은 잠겨 있다', async () => {
    const { user, first, second, requested, release5 } = await renderTwoRows()
    await user.click(first)
    await user.click(second)
    await waitFor(() => expect(requested).toEqual([[5], [6]]))
    await waitFor(() => expect(screen.queryByText(/둘째/)).not.toBeInTheDocument())
    expect(first).toHaveAttribute('aria-disabled', 'true')
    // 앞 줄을 다시 눌러도 요청이 나가지 않는다.
    await user.click(first)
    expect(requested).toEqual([[5], [6]])
    release5()
    await waitFor(() => expect(screen.queryByText(/첫째/)).not.toBeInTheDocument())
    expect(requested).toEqual([[5], [6]])
  })

  // 리뷰 후속(WP-1845): 요청 「끝남」으로 잠금을 풀면, 뒤 줄의 무효화가 앞 줄의 재조회를 취소했을 때 앞 줄의 약속이 먼저 끝나
  // 줄이 목록에 남은 채 풀려 같은 id 를 다시 보낼 수 있었다. 성공한 줄은 재조회를 기다리지 않고 캐시에서 바로 빠지는지 본다.
  // 순서: 5 요청을 걸어 둠 → 6 성공(그 재조회 R1 을 서버 반영 전 목록으로 걸어 둠) → 5 성공이 R1 을 취소 → 늦게 온 R1 이 줄을 되살리지 않음.
  test('뒤 줄 성공이 앞 재조회를 취소해도 성공한 줄은 바로 빠지고 다시 보내지 않는다', async () => {
    const { user, first, second, requested, release5, holdGets, releaseGets } = await renderTwoRows()
    await user.click(first)
    // 이제부터 보관함 재조회는 걸어 둔다 — 6 의 재조회 R1 은 「5 가 아직 보관된」 목록을 들고 기다린다.
    holdGets()
    await user.click(second)
    await waitFor(() => expect(requested).toEqual([[5], [6]]))
    // 6 은 재조회를 기다리지 않고 바로 빠진다.
    await waitFor(() => expect(screen.queryByText(/둘째/)).not.toBeInTheDocument())
    expect(first).toHaveAttribute('aria-disabled', 'true')
    // 5 가 성공하면 R1 을 취소하고 바로 빠진다 — 재조회(R1·R2)는 아직 걸려 있다.
    release5()
    await waitFor(() => expect(screen.queryByText(/첫째/)).not.toBeInTheDocument())
    // 걸어 둔 재조회가 늦게 와도(취소된 R1 은 5 를 담고 있다) 줄이 되살아나지 않고, 요청은 줄마다 한 번이다.
    releaseGets()
    expect(await screen.findByTestId('inbox-empty')).toBeInTheDocument()
    expect(requested).toEqual([[5], [6]])
  })
})

describe('알림 빈 상태 CTA (WP-1848)', () => {
  test('받은 탭 빈 상태에 「알림 설정」 CTA 가 있고 누르면 팝오버를 닫고 설정으로 간다', async () => {
    // onNavigate 가 불리는 시점의 주소를 기록해 「닫고 → 이동」 순서를 확인한다.
    let locationAtClose: string | undefined
    const spy = vi.fn(() => {
      locationAtClose = holder.location?.()
    })
    const holder: { location?: () => string } = {}
    const { user, location } = renderInbox({ inbox: [], onNavigate: spy })
    holder.location = location
    const cta = await screen.findByTestId('inbox-empty-action')
    expect(cta).toHaveTextContent('알림 설정')
    await user.click(cta)
    expect(spy).toHaveBeenCalledTimes(1)
    expect(locationAtClose).toBe('/')
    await waitFor(() => expect(location()).toBe('/settings/notifications'))
  })

  test('screenEmpty 받은 탭 CTA 는 설정으로 이동한다', async () => {
    const { user, location } = renderInbox({ inbox: [], screenEmpty: true })
    await user.click(await screen.findByTestId('inbox-empty-action'))
    await waitFor(() => expect(location()).toBe('/settings/notifications'))
  })

  // 팝오버 · 모바일 전체 화면 · 실제 모바일 구성(hideHeader — 탭이 InboxList 밖) 세 모양 모두 같은 동작이다.
  test.each([
    { name: '팝오버', screenEmpty: false, hideHeader: false },
    { name: '전체 화면', screenEmpty: true, hideHeader: false },
    { name: '실제 모바일 구성(hideHeader)', screenEmpty: true, hideHeader: true },
  ])('$name: 보관함 CTA 는 이동하지 않고 받은 탭으로 바꾸고 그 탭에 포커스를 둔다', async ({ screenEmpty, hideHeader }) => {
    const { user, location } = renderInbox({ inbox: [notif({ id: 1 })], archived: [], screenEmpty, hideHeader })
    await user.click(await screen.findByTestId('inbox-tab-archive'))
    const cta = await screen.findByTestId('inbox-empty-action')
    expect(cta).toHaveTextContent('받은 알림 보기')
    const before = location()
    await user.click(cta)
    const tab = screen.getByTestId('inbox-tab-inbox')
    expect(tab).toHaveAttribute('aria-selected', 'true')
    expect(location()).toBe(before)
    expect(await screen.findAllByTestId('inbox-item')).toHaveLength(1)
    await waitFor(() => expect(tab).toHaveFocus())
  })

  // 받은 알림도 비어 있으면 두 보기의 빈 상태가 같은 자리에 같은 버튼을 그린다 — 버튼이 재사용되면 포커스가 그 버튼에 남는다(WP-1848 라이브 회귀).
  // (위 테스트는 받은 알림이 있어 버튼이 사라지므로 이 경우를 잡지 못했다.)
  test.each([
    { name: '팝오버', screenEmpty: false, hideHeader: false },
    { name: '실제 모바일 구성(hideHeader)', screenEmpty: true, hideHeader: true },
  ])('$name: 받은 알림도 비어 있어도 보관함 CTA 뒤 포커스는 CTA 버튼이 아니라 받은 탭에 간다', async ({ screenEmpty, hideHeader }) => {
    const { user } = renderInbox({ inbox: [], archived: [], screenEmpty, hideHeader })
    await user.click(await screen.findByTestId('inbox-tab-archive'))
    const cta = await screen.findByTestId('inbox-empty-action')
    expect(cta).toHaveTextContent('받은 알림 보기')
    await user.click(cta)
    await waitFor(() => expect(screen.getByTestId('inbox-tab-inbox')).toHaveFocus())
    expect(screen.getByTestId('inbox-empty-action')).toHaveTextContent('알림 설정')
    expect(screen.getByTestId('inbox-empty-action')).not.toHaveFocus()
  })

  test('알림이 있으면 빈 상태 CTA 가 없다', async () => {
    renderInbox()
    await screen.findAllByTestId('inbox-item')
    expect(screen.queryByTestId('inbox-empty-action')).toBeNull()
  })

  test('알림 조회가 실패하면 빈 상태 대신 오류와 다시 시도가 보인다', async () => {
    const { user, inboxCalls } = renderInbox({ inboxStatus: 500 })
    expect(await screen.findByTestId('inbox-error')).toHaveTextContent('알림을 불러오지 못했습니다')
    expect(screen.queryByTestId('inbox-empty')).toBeNull()
    expect(screen.queryByTestId('inbox-empty-action')).toBeNull()
    expect(inboxCalls.count).toBe(1)
    await user.click(screen.getByTestId('inbox-error-retry'))
    await waitFor(() => expect(inboxCalls.count).toBe(2))
    // 다시 불러도 실패하면 안내가 그대로 남는다(다시 부르는 동안 「불러오는 중」·빈 상태로 바뀌지 않는다)
    expect(await screen.findByTestId('inbox-error')).toBeInTheDocument()
    expect(screen.queryByTestId('inbox-empty')).toBeNull()
  })

  test('팝오버와 전체 화면이 함께 있어도 CTA 뒤 포커스가 그 인스턴스의 받은 탭에 간다(WP-1848)', async () => {
    const { user, container } = renderScreen(<BothHarness />, {
      path: '/',
      handlers: [
        http.get('/api/v1/notifications', () => HttpResponse.json([notif({ id: 1 })])),
        http.get('/api/v1/notifications/archived', () => HttpResponse.json([])),
        ...inboxSupportHandlers(),
      ],
    })
    const pop = await screen.findByTestId('pop')
    const page = screen.getByTestId('page')
    // 문서 안에 같은 id 가 둘 이상 없다
    const ids = Array.from(container.ownerDocument.querySelectorAll('[id]')).map((e) => e.id)
    expect(ids.filter((id) => id.startsWith('inbox-tab-'))).toEqual([])
    // 탭·패널 aria 연결용 고정 id(WP-1843)는 두 인스턴스가 같은 값을 쓴다 — 포커스는 id 가 아니라 ref 로 찾으므로 영향이 없다(아래 단언).
    // 전체 화면 쪽 보관함 → CTA → 그 쪽 받은 탭에 포커스(팝오버 탭이 아니다)
    await user.click(within(page).getByTestId('inbox-tab-archive'))
    await user.click(await within(page).findByTestId('inbox-empty-action'))
    await waitFor(() => expect(within(page).getByTestId('inbox-tab-inbox')).toHaveFocus())
    expect(within(pop).getByTestId('inbox-tab-inbox')).not.toHaveFocus()
    // 팝오버 쪽도 자기 탭으로
    await user.click(within(pop).getByTestId('inbox-tab-archive'))
    await user.click(await within(pop).findByTestId('inbox-empty-action'))
    await waitFor(() => expect(within(pop).getByTestId('inbox-tab-inbox')).toHaveFocus())
  })

  // WP-1845 포커스 복구 훅과의 경계 — 탭이 목록보다 트리 뒤에 있으면 목록의 복구 효과가 먼저 돈다. 그때도 보기 전환으로 사라진
  // CTA 의 포커스는 복구 훅(패널)이 아니라 InboxViewTabs(받은 탭)가 가져야 한다(복구 fallback 은 보기가 바뀐 커밋에서 비킨다).
  test('탭이 목록 뒤에 그려져도 보관함 CTA 뒤 포커스는 받은 탭이다(WP-1845 복구와 겹치지 않음)', async () => {
    function ListFirstHarness() {
      const [view, setView] = useState<InboxView>('inbox')
      return (
        <>
          <InboxList enabled view={view} onViewChange={setView} hideHeader screenEmpty />
          <InboxViewTabs view={view} onChange={setView} />
        </>
      )
    }
    const { user } = renderScreen(<ListFirstHarness />, {
      path: '/',
      handlers: [
        http.get('/api/v1/notifications', () => HttpResponse.json([notif({ id: 1 })])),
        http.get('/api/v1/notifications/archived', () => HttpResponse.json([])),
        ...inboxSupportHandlers(),
      ],
    })
    await user.click(await screen.findByTestId('inbox-tab-archive'))
    await user.click(await screen.findByTestId('inbox-empty-action'))
    await waitFor(() => expect(screen.getByTestId('inbox-tab-inbox')).toHaveFocus())
    await screen.findAllByTestId('inbox-item')
    expect(screen.getByTestId('inbox-tab-inbox')).toHaveFocus()
  })

  test('다음 페이지 조회가 실패하면 목록은 남고 다시 시도가 보이며 누르면 한 번 더 요청한다(WP-1848)', async () => {
    const io = controlIntersection()
    const calls: number[] = []
    const first = Array.from({ length: 20 }, (_, i) => notif({ id: i + 1 }))
    const { user } = renderScreen(<InboxHarness />, {
      path: '/',
      handlers: [
        http.get('/api/v1/notifications', ({ request }) => {
          const offset = Number(new URL(request.url).searchParams.get('offset') ?? 0)
          if (offset === 0) return HttpResponse.json(first)
          calls.push(offset)
          return new HttpResponse(null, { status: 500 })
        }),
        ...inboxSupportHandlers(),
      ],
    })
    // 첫 커밋은 앞 8행 — 나머지는 전환 렌더로 붙으니 20행이 될 때까지 기다린다(WP-3221)
    await waitFor(() => expect(screen.getAllByTestId('inbox-item')).toHaveLength(20))
    // 목록 끝 푸터가 화면에 들어왔다고 알린다 → 다음 페이지 요청(실패).
    // 푸터를 지켜보기 전에 보낸 신호는 사라지므로 요청이 갈 때까지 다시 보낸다(WP-3264)
    await waitFor(() => {
      if (calls.length === 0) io.set(() => true)
      expect(calls).toEqual([20])
    })
    const footer = await screen.findByTestId('inbox-next-page')
    const retry = await within(footer).findByRole('button', { name: /더 불러오지 못했습니다/ })
    expect(screen.getAllByTestId('inbox-item')).toHaveLength(20)
    expect(calls).toEqual([20])
    // 다시 시도 → 같은 offset 으로 한 번 더(실패 중 자동 로드는 공용 훅이 멈춘다 — useLoadMoreSentinel 이 소유한 동작이라 여기선 재검증하지 않는다)
    await user.click(retry)
    await waitFor(() => expect(calls).toEqual([20, 20]))
  })
})

describe('읽음 처리 실패 안내(WP-1842)', () => {
  // 읽음 처리가 실패해도 조용하면 사용자가 성공으로 오인한다 — 보관 실패와 같은 오류 토스트가 떠야 한다.
  // 요청 수를 세어 무효화(재조회)·재시도 여부를 검증한다.
  function renderFailing() {
    const calls = { unreadCount: 0, readAll: 0 }
    const view = renderScreen(<InboxHarness />, {
      path: '/',
      handlers: [
        http.get('/api/v1/notifications', () => HttpResponse.json([notif({ id: 1, read: false })])),
        http.get('/api/v1/notifications/unread-count', () => {
          calls.unreadCount += 1
          return HttpResponse.json({ count: 1 })
        }),
        http.get('/api/v1/push/config', () => HttpResponse.json({ enabled: false, vapidPublicKey: null })),
        http.post('/api/v1/notifications/read-all', () => {
          calls.readAll += 1
          return HttpResponse.json({ message: '실패' }, { status: 500 })
        }),
        http.post('/api/v1/notifications/1/read', () => HttpResponse.json({ message: '실패' }, { status: 500 })),
      ],
    })
    return { ...view, calls }
  }

  test('「모두 읽음」 이 실패하면 「읽음 처리하지 못했습니다」 토스트가 보인다', async () => {
    const { user } = renderFailing()
    await screen.findAllByTestId('inbox-item')
    const btn = screen.getByTestId('inbox-mark-all')
    await waitFor(() => expect(btn).toBeEnabled())
    await user.click(btn)
    expect(await screen.findByText('읽음 처리하지 못했습니다')).toBeInTheDocument()
  })

  test('안 읽은 줄을 눌러 읽음 처리가 실패해도 같은 토스트가 보인다', async () => {
    const { user } = renderFailing()
    const row = (await screen.findAllByTestId('inbox-item'))[0]
    await user.click(within(row).getByText(/리팩터링/))
    expect(await screen.findByText('읽음 처리하지 못했습니다')).toBeInTheDocument()
  })

  test('「모두 읽음」 이 실패해도 안 읽은 수를 다시 받는다(onSettled)', async () => {
    // 실패·응답 유실 때도 배지를 서버 값으로 되돌려야 한다 — 실패 뒤 unread-count 요청 수가 클릭 전보다 늘어난다.
    const { user, calls } = renderFailing()
    await screen.findAllByTestId('inbox-item')
    const btn = screen.getByTestId('inbox-mark-all')
    await waitFor(() => expect(btn).toBeEnabled())
    const countBefore = calls.unreadCount
    await user.click(btn)
    await screen.findByText('읽음 처리하지 못했습니다')
    await waitFor(() => expect(calls.unreadCount).toBeGreaterThan(countBefore))
  })

  test('「모두 읽음」 이 두 번 실패해도 토스트는 한 장이다(고정 id)', async () => {
    // 같은 id 로 갱신되어 겹쳐 쌓이지 않아야 한다.
    const { user, calls } = renderFailing()
    await screen.findAllByTestId('inbox-item')
    const btn = screen.getByTestId('inbox-mark-all')
    await waitFor(() => expect(btn).toBeEnabled())
    await user.click(btn)
    await screen.findByText('읽음 처리하지 못했습니다')
    await waitFor(() => expect(btn).toBeEnabled())
    await user.click(btn)
    await waitFor(() => expect(calls.readAll).toBe(2))
    // 요청 수는 요청이 닿을 때 늘어나 onError 보다 먼저다 — 두 번째 실패 처리가 끝나(단추가 다시 켜져) 토스트를 그린 뒤에 센다.
    await waitFor(() => expect(btn).toBeEnabled())
    expect(screen.getAllByText('읽음 처리하지 못했습니다')).toHaveLength(1)
  })
})

describe('알림 창 머리 단추 히트 영역(WP-2855)', () => {
  // jsdom 은 계산 크기를 못 재므로 ::after 확장 클래스로 지킨다(실제 크기는 라이브에서 잰다).
  const HIT_CLASSES = ['relative', 'after:absolute', 'after:-inset-y-2', 'after:-inset-x-1.5', "after:content-['']"]

  test('「모두 읽음」·「읽은 알림 보관」은 ::after 로 히트 영역을 32px 높이로 넓히는 클래스를 가진다', async () => {
    renderInbox()
    await screen.findAllByTestId('inbox-item')
    for (const id of ['inbox-mark-all', 'inbox-archive-read']) {
      const { classList } = screen.getByTestId(id)
      for (const c of HIT_CLASSES) expect(classList.contains(c)).toBe(true)
    }
  })

  test('알림이 없어 비활성이어도 같은 히트 영역 클래스를 쓴다', async () => {
    renderInbox({ inbox: [] })
    await screen.findByTestId('inbox-empty')
    for (const id of ['inbox-mark-all', 'inbox-archive-read']) {
      const btn = screen.getByTestId(id)
      expect(btn).toBeDisabled()
      expect(btn.classList.contains('after:-inset-y-2')).toBe(true)
    }
  })
})
