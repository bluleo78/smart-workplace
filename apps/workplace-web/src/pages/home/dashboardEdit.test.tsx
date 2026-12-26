// 홈 대시보드 편집 모드·위젯 추가 모달 — 화면 컴포넌트 테스트(WP-971, WP-982).
// 이동 버튼·숨김·항목 수·추가·삭제 → 저장 PUT payload, 취소·되돌리기, 빈 초안 저장 막기, 12개 상한 안내, aria-live 공지,
// 표시 이름 40자 상한, 위젯 추가 모달의 선택·카테고리·프리뷰·강조 타이머는 브라우저 없이 판정되므로 e2e/pages/home.spec.ts 에서 옮겼다.
// 드래그(포인터·키보드 센서)·lg 경계 리사이즈·좁은 폭 스택·선택 탭 배경색은 그 spec 이 @input·@layout 으로 지킨다.
// E2E 에서 옮김 — e2e/pages/home.spec.ts (위젯 삭제·이동 뒤 포커스 복원 WP-842·I2, 맨 아래 describe). 포커스는 jsdom document.activeElement 로 판정된다.
import { act, screen, waitFor, within } from '@testing-library/react'
import { http, HttpResponse } from 'msw'
import { useEffect } from 'react'
import { afterEach, describe, expect, test, vi } from 'vitest'

import { SORTABLE_ROLE_DESCRIPTION } from '@/lib/dnd/useSortableItem'
import { stubElementResize } from '@/test/kits/elementResize'
import { card, cardById, catalog, columnTypes, layout, order, renderDashboard } from '@/test/kits/home/dashboardKit-b1'
import type { DashboardWidgetConfig } from '@/types/dashboard'

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
  // 접기 저장 중 덮어쓰기(WP-2594)가 다음 테스트로 새지 않게 — 테스트가 실패로 끝나도 여기서 끈다.
  collapse.saving = false
  enter.forced = false
})

// 접기 저장 중 여부를 테스트가 켜고 끈다(WP-2594) — 실제 훅 결과에 겹쳐 쓴다. 편집이 끝나는 순간 「편집」 단추가 잠기는 상황을 만들려는 것.
const collapse = vi.hoisted(() => ({ saving: false }))
vi.mock('@/hooks/queries/useDashboard', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/hooks/queries/useDashboard')>()
  return { ...actual, useIsCollapseSaving: () => actual.useIsCollapseSaving() || collapse.saving }
})

// 편집 진입 전환 중(entering)을 테스트가 켠다(WP-2929 리뷰 후속) — 실제 훅 결과에 겹쳐 쓴다. 전환은 jsdom 에서 곧바로 끝나
// 「반영 전」 순간을 붙잡을 수 없어, 그 상태의 단추·접기 동작을 고정하려고 값만 덮는다.
const enter = vi.hoisted(() => ({ forced: false }))
vi.mock('@/components/home/dashboard/useDashboardEditDraft', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/components/home/dashboard/useDashboardEditDraft')>()
  return {
    ...actual,
    useDashboardEditDraft: (...args: Parameters<typeof actual.useDashboardEditDraft>) => {
      const edit = actual.useDashboardEditDraft(...args)
      return enter.forced ? { ...edit, entering: true, collapseLocked: true } : edit
    },
  }
})

// 마운트된 메일 본문 수(WP-2077) — 문서에서 떨어져 호스트에만 살아 있는 본문도 센다. 실제 본문을 그대로 그리되 마운트·해제만 센다.
const mounted = vi.hoisted(() => ({ mail: 0 }))
vi.mock('@/components/home/widgets/dashboard/UnreadMailBody', async (importOriginal) => {
  const Original = (await importOriginal<typeof import('@/components/home/widgets/dashboard/UnreadMailBody')>()).default
  return {
    default: function MountCountedBody(props: React.ComponentProps<typeof Original>) {
      useEffect(() => {
        mounted.mail += 1
        return () => {
          mounted.mail -= 1
        }
      }, [])
      return <Original {...props} />
    },
  }
})

/** 대시보드를 띄우고 편집 모드에 들어간다. */
async function openEdit(widgets: (string | DashboardWidgetConfig)[]) {
  const view = await renderDashboard(layout(widgets))
  await view.user.click(await screen.findByTestId('dashboard-edit-toggle'))
  await screen.findByTestId('dashboard-edit-banner')
  return view
}

/** 위젯 추가 모달을 연다(편집 모드에서). */
async function openAddModal(view: Awaited<ReturnType<typeof openEdit>>) {
  await view.user.click(screen.getByTestId('dashboard-add-widget-open'))
  return screen.findByTestId('add-widget-modal')
}

const modalCard = (modal: HTMLElement, type: string) => modal.querySelector<HTMLElement>(`[data-testid="add-widget-card"][data-widget-type="${type}"]`)!

/** 저장을 누르고 편집이 끝날 때까지(PUT 응답 → onSuccess) 기다린다. */
async function save(view: Awaited<ReturnType<typeof openEdit>>) {
  await view.user.click(screen.getByTestId('dashboard-edit-save'))
  await waitFor(() => expect(screen.queryByTestId('dashboard-edit-banner')).not.toBeInTheDocument())
}

/** 모달을 열어 type 카드를 고르고 확인한 뒤 모달이 닫힐 때까지 기다린다 — 「열고 → 추가 → 닫기」를 반복할 때 쓴다(WP-1954). */
async function addViaModal(view: Awaited<ReturnType<typeof openEdit>>, type: string) {
  const modal = await openAddModal(view)
  await view.user.click(modalCard(modal, type))
  await view.user.click(within(modal).getByTestId('add-widget-confirm'))
  await waitFor(() => expect(screen.queryByTestId('add-widget-modal')).not.toBeInTheDocument())
}

test('아래로 이동 → 저장하면 PUT payload 순서가 바뀌고 일반 뷰도 응답으로 새 순서를 그린다', async () => {
  const view = await openEdit(['my_tasks', 'unread_mail'])
  await view.user.click(within(card('my_tasks')).getByTestId('widget-move-down'))
  await save(view)
  expect(view.dash.state.puts.at(-1)!.body.widgets.map((w) => w.type)).toEqual(['unread_mail', 'my_tasks'])
  expect(order()).toEqual(['unread_mail', 'my_tasks'])
})

// 이동 버튼은 스크린리더가 식별할 이름을 갖고, 양 끝에서는 비활성, 키보드(Enter)로도 이동한다.
test('이동 버튼 — 접근성 이름, 양 끝 비활성, Enter 로 이동', async () => {
  const view = await openEdit(['my_tasks', 'unread_mail'])
  const myTasks = card('my_tasks')
  // 드래그 핸들의 스크린리더 설명은 dnd-kit 기본 영어 「sortable」이 아니라 한국어(WP-1549).
  expect(within(myTasks).getByTestId('widget-drag-handle')).toHaveAttribute('aria-roledescription', SORTABLE_ROLE_DESCRIPTION)
  expect(within(myTasks).getByRole('button', { name: '위로 이동: 내 작업' })).toBeDisabled()
  const down = within(myTasks).getByRole('button', { name: '아래로 이동: 내 작업' })
  expect(down).toBeEnabled()
  down.focus()
  await view.user.keyboard('{Enter}')
  expect(order()).toEqual(['unread_mail', 'my_tasks'])
})

test('숨김 → 저장하면 hidden:true 로 저장되고 일반 뷰에서 빠진다. 토글마다 aria-live 가 상태를 안내한다(I1)', async () => {
  const view = await openEdit(['my_tasks', 'unread_mail'])
  const live = screen.getByTestId('dashboard-edit-live')
  const toggle = within(card('my_tasks')).getByTestId('widget-hide-toggle')
  await view.user.click(toggle)
  // 편집 중에는 숨긴 카드도 흐리게 남는다.
  expect(card('my_tasks')).toHaveAttribute('data-hidden', 'true')
  expect(live).toHaveTextContent('내 작업 위젯을 숨김 처리했습니다')
  await view.user.click(within(card('my_tasks')).getByTestId('widget-hide-toggle'))
  expect(card('my_tasks')).toHaveAttribute('data-hidden', 'false')
  expect(live).toHaveTextContent('내 작업 위젯을 표시 처리했습니다')
  await view.user.click(within(card('my_tasks')).getByTestId('widget-hide-toggle'))
  await save(view)
  expect(view.dash.state.puts.at(-1)!.body.widgets.find((w) => w.type === 'my_tasks')?.hidden).toBe(true)
  expect(order()).toEqual(['unread_mail'])
})

test('항목 수 10개 선택 → 저장 PUT payload 의 count 가 10이다', async () => {
  const view = await openEdit(['my_tasks'])
  await view.user.click(within(within(card('my_tasks')).getByTestId('widget-count-select')).getByRole('button', { name: '10개' }))
  await save(view)
  expect(view.dash.state.puts.at(-1)!.body.widgets.find((w) => w.type === 'my_tasks')?.count).toBe(10)
})

test('취소는 초안을 버리고 PUT 을 보내지 않으며 원래 순서를 그린다', async () => {
  const view = await openEdit(['my_tasks', 'unread_mail'])
  await view.user.click(within(card('my_tasks')).getByTestId('widget-move-down'))
  await view.user.click(screen.getByTestId('dashboard-edit-cancel'))
  expect(screen.queryByTestId('dashboard-edit-banner')).not.toBeInTheDocument()
  expect(view.dash.state.puts).toHaveLength(0)
  expect(order()).toEqual(['my_tasks', 'unread_mail'])
})

test('되돌리기는 누를 때마다 한 단계씩 거슬러 편집 시작 상태까지 되돌린다 (WP-1762)', async () => {
  const view = await openEdit(['my_tasks', 'unread_mail', 'notifications'])
  const undo = screen.getByTestId('dashboard-edit-undo')
  expect(undo).toBeDisabled()
  await view.user.click(within(card('my_tasks')).getByTestId('widget-move-down')) // 1: unread, my, notif
  await view.user.click(within(card('unread_mail')).getByTestId('widget-hide-toggle')) // 2: unread 숨김
  await view.user.click(within(card('my_tasks')).getByTestId('widget-move-down')) // 3: unread, notif, my
  expect(order()).toEqual(['unread_mail', 'notifications', 'my_tasks'])
  // 연달아 누른 되돌리기도 스크린리더가 매번 읽도록 공지 문구가 남은 단계 수로 달라진다.
  const live = screen.getByTestId('dashboard-edit-live')
  await view.user.click(undo)
  expect(order()).toEqual(['unread_mail', 'my_tasks', 'notifications'])
  expect(card('unread_mail')).toHaveAttribute('data-hidden', 'true')
  expect(undo).toBeEnabled()
  expect(live).toHaveTextContent('마지막 편집을 되돌렸습니다. 2단계 더 되돌릴 수 있습니다')
  await view.user.click(undo)
  expect(card('unread_mail')).toHaveAttribute('data-hidden', 'false')
  expect(undo).toBeEnabled()
  expect(live).toHaveTextContent('마지막 편집을 되돌렸습니다. 1단계 더 되돌릴 수 있습니다')
  await view.user.click(undo)
  expect(order()).toEqual(['my_tasks', 'unread_mail', 'notifications'])
  expect(undo).toBeDisabled()
  expect(live).toHaveTextContent('편집을 시작한 상태로 모두 되돌렸습니다')
})

test('되돌리기 중간에 새 편집을 하면 그 편집 뒤에 앞선 단계가 남는다', async () => {
  const view = await openEdit(['my_tasks', 'unread_mail', 'notifications'])
  const undo = screen.getByTestId('dashboard-edit-undo')
  await view.user.click(within(card('my_tasks')).getByTestId('widget-move-down')) // 1: unread, my, notif
  await view.user.click(within(card('unread_mail')).getByTestId('widget-hide-toggle')) // 2: unread 숨김
  await view.user.click(undo) // 숨김 취소
  expect(card('unread_mail')).toHaveAttribute('data-hidden', 'false')
  await view.user.click(within(card('notifications')).getByTestId('widget-hide-toggle')) // 다른 카드 숨김
  expect(card('notifications')).toHaveAttribute('data-hidden', 'true')
  await view.user.click(undo) // notifications 숨김 취소
  expect(card('notifications')).toHaveAttribute('data-hidden', 'false')
  expect(undo).toBeEnabled()
  await view.user.click(undo) // 이동 취소 = 시작 상태
  expect(order()).toEqual(['my_tasks', 'unread_mail', 'notifications'])
  expect(undo).toBeDisabled()
})

test('취소·저장 뒤 다시 편집에 들어가면 되돌리기가 꺼져 있다', async () => {
  const view = await openEdit(['my_tasks', 'unread_mail'])
  await view.user.click(within(card('my_tasks')).getByTestId('widget-move-down'))
  expect(screen.getByTestId('dashboard-edit-undo')).toBeEnabled()
  await view.user.click(screen.getByTestId('dashboard-edit-cancel'))
  await view.user.click(await screen.findByTestId('dashboard-edit-toggle'))
  await screen.findByTestId('dashboard-edit-banner')
  expect(screen.getByTestId('dashboard-edit-undo')).toBeDisabled()
  await view.user.click(within(card('my_tasks')).getByTestId('widget-move-down'))
  expect(screen.getByTestId('dashboard-edit-undo')).toBeEnabled()
  await save(view)
  await view.user.click(await screen.findByTestId('dashboard-edit-toggle'))
  await screen.findByTestId('dashboard-edit-banner')
  expect(screen.getByTestId('dashboard-edit-undo')).toBeDisabled()
})

// WP-520 — 위젯이 하나도 없으면 서버가 거부하므로 저장을 막고, 빈 상태 안내의 버튼이 위젯 추가를 연다.
test('편집에서 위젯을 모두 지우면 저장이 막히고 안내에서 위젯 추가를 연다 (WP-520)', async () => {
  const view = await openEdit(['my_tasks'])
  await view.user.click(within(card('my_tasks')).getByTestId('widget-remove'))
  const empty = screen.getByTestId('dashboard-empty')
  expect(empty).toHaveTextContent('위젯이 하나 이상 있어야 저장할 수 있습니다')
  expect(screen.getByTestId('dashboard-edit-save')).toBeDisabled()
  await view.user.click(within(empty).getByTestId('dashboard-empty-action'))
  expect(await screen.findByTestId('add-widget-modal')).toBeInTheDocument()
  expect(view.dash.state.puts).toHaveLength(0)
})

// 키보드로 위젯을 삭제하면 카드가 통째로 빠져 포커스가 body 로 사라졌다 — 그 자리에 온 위젯(마지막이었으면 앞 위젯)의 삭제 버튼으로,
// 마지막 위젯을 지우면 빈 상태의 「위젯 추가」로 옮겨 이어서 조작할 수 있어야 한다(WP-842). 이동 뒤에는 카드·버튼으로 복원된다(I2).
describe('편집 — 포커스 복원 (E2E 에서 옮김)', () => {
  test('키보드로 위젯을 삭제하면 그 자리에 온 위젯의 삭제 버튼으로, 마지막 자리를 지우면 바로 앞 위젯으로 포커스가 간다 (WP-842)', async () => {
    const view = await openEdit([catalog('w-a', 'issue_list', { assignee: 'me' }, '첫째 목록'), catalog('w-b', 'issue_list', { assignee: 'me' }, '둘째 목록'), 'my_tasks'])
    act(() => within(cardById('w-a')).getByTestId('widget-remove').focus())
    await view.user.keyboard('{Enter}')
    await waitFor(() => expect(cardById('w-a')).toBeNull())
    await waitFor(() => expect(within(cardById('w-b')).getByTestId('widget-remove')).toHaveFocus())
    // 마지막 자리를 지우면 바로 앞 위젯으로.
    act(() => within(card('my_tasks')).getByTestId('widget-remove').focus())
    await view.user.keyboard('{Enter}')
    await waitFor(() => expect(card('my_tasks')).toBeNull())
    await waitFor(() => expect(within(cardById('w-b')).getByTestId('widget-remove')).toHaveFocus())
  })

  test('마지막 위젯을 키보드로 삭제하면 빈 상태의 「위젯 추가」로 포커스가 간다 (WP-842)', async () => {
    const view = await openEdit([catalog('w-only', 'issue_list', { assignee: 'me' }, '하나뿐')])
    act(() => screen.getByTestId('widget-remove').focus())
    await view.user.keyboard('{Enter}')
    await waitFor(() => expect(screen.getByTestId('dashboard-empty-action')).toHaveFocus())
  })

  // 이름과 달리 경계 이동이 아니라 위·아래 이동 버튼을 누른 뒤의 포커스 복원이다 — 포커스가 body 로 낙하하지 않고 카드로 돌아온다.
  test('위·아래로 이동해 양 끝이 되어 버튼이 비활성이 돼도 포커스가 카드에 유지된다 (I2)', async () => {
    const view = await openEdit(['my_tasks', 'unread_mail'])
    // 옮긴 카드는 다른 열 상자로 가며 새로 만들어지므로(WP-3327) 단추는 누른 뒤 다시 찾는다.
    const button = (testId: string) => within(card('my_tasks')).getByTestId(testId)
    act(() => button('widget-move-down').focus())
    await view.user.click(button('widget-move-down'))
    await waitFor(() => expect(button('widget-move-down')).toBeDisabled())
    await waitFor(() => expect(card('my_tasks')).toHaveFocus())
    act(() => button('widget-move-up').focus())
    await view.user.click(button('widget-move-up'))
    await waitFor(() => expect(button('widget-move-up')).toBeDisabled())
    await waitFor(() => expect(card('my_tasks')).toHaveFocus())
  })

  // WP-2594 — 저장·취소로 편집이 끝나면 배너의 단추가 사라져 초점이 body 로 빠졌다 — 헤더에 돌아온 「편집」 단추로 돌려야 이어서 조작할 수 있다.
  test.each([
    ['저장', 'dashboard-edit-save'],
    ['취소', 'dashboard-edit-cancel'],
  ])('편집을 끝내면(%s) 초점이 헤더의 「편집」 단추로 간다 (WP-2594)', async (_name, buttonId) => {
    const view = await openEdit(['my_tasks'])
    await view.user.click(screen.getByTestId(buttonId))
    await waitFor(() => expect(screen.getByTestId('dashboard-edit-toggle')).toHaveFocus())
  })

  test('저장이 5xx 로 실패하면 편집 모드가 남는다 — 「편집」 단추가 없어 초점이 옮겨지지 않는다 (WP-2594)', async () => {
    let puts = 0
    const view = await renderDashboard(layout(['my_tasks', 'unread_mail']), {
      handlers: [
        http.put('/api/v1/me/dashboard', () => {
          puts += 1
          return HttpResponse.json({ message: '저장 실패' }, { status: 500 })
        }),
      ],
    })
    await view.user.click(await screen.findByTestId('dashboard-edit-toggle'))
    await screen.findByTestId('dashboard-edit-banner')
    await view.user.click(screen.getByTestId('dashboard-edit-save'))
    await waitFor(() => expect(puts).toBe(1))
    await waitFor(() => expect(screen.getByText('저장 실패', { selector: '[data-sonner-toast] *' })).toBeInTheDocument())
    await waitFor(() => expect(screen.getByTestId('dashboard-edit-save')).toBeEnabled())
    expect(screen.getByTestId('dashboard-edit-banner')).toBeInTheDocument()
    expect(screen.queryByTestId('dashboard-edit-toggle')).not.toBeInTheDocument()
  })

  test('저장 뒤 사용자가 이미 다른 곳으로 초점을 옮겼으면 빼앗지 않는다 (WP-2594)', async () => {
    let release!: () => void
    const gate = new Promise<void>((resolve) => {
      release = resolve
    })
    const view = await renderDashboard(layout(['my_tasks', 'unread_mail']), {
      handlers: [
        http.put('/api/v1/me/dashboard', async ({ request }) => {
          const body = await request.json()
          await gate
          return HttpResponse.json(body)
        }),
      ],
    })
    await view.user.click(await screen.findByTestId('dashboard-edit-toggle'))
    await screen.findByTestId('dashboard-edit-banner')
    await view.user.click(screen.getByTestId('dashboard-edit-save'))
    // 응답을 붙잡아 둔 사이 사용자가 편집이 끝나도 남는 다른 요소(화면 밖 단추)로 초점을 옮긴다.
    // (카드 안 단추는 편집이 끝나면 함께 사라져 초점이 body 로 빠지므로 「빼앗지 않음」을 가릴 수 없다.)
    const other = document.createElement('button')
    document.body.appendChild(other)
    try {
      act(() => other.focus())
      expect(other).toHaveFocus()
      await act(async () => {
        release()
      })
      await waitFor(() => expect(screen.queryByTestId('dashboard-edit-banner')).not.toBeInTheDocument())
      // 초점이 body 로 빠진 것이 아니므로 「편집」 단추가 가져가지 않고 사용자가 옮긴 곳에 그대로 있어야 한다.
      expect(other).toHaveFocus()
      expect(screen.getByTestId('dashboard-edit-toggle')).not.toHaveFocus()
    } finally {
      // 단언이 실패해도 다음 테스트로 새지 않게 정리한다 — 붙잡아 둔 저장 응답도 풀어 PUT 핸들러가 gate 에서 멈춘 채 남지 않게(release 는 여러 번 불러도 된다).
      release()
      other.remove()
    }
  })

  // WP-2594 리뷰 후속 — 편집이 끝난 순간 「편집」 단추가 잠겨 있어도(접기 저장 중 등) 초점을 받는다. disabled 면 focus() 가 거부돼 body 에 남는다.
  test('편집이 끝나는 순간 「편집」 단추가 잠겨 있어도(aria-disabled) 초점이 그 단추로 간다 (WP-2594)', async () => {
    const view = await openEdit(['my_tasks'])
    collapse.saving = true
    try {
      await view.user.click(screen.getByTestId('dashboard-edit-cancel'))
      const toggle = await screen.findByTestId('dashboard-edit-toggle')
      expect(toggle).toHaveAttribute('aria-disabled', 'true')
      await waitFor(() => expect(toggle).toHaveFocus())
      // 잠겼으므로 눌러도 편집에 다시 들어가지 않는다.
      await view.user.click(toggle)
      expect(screen.queryByTestId('dashboard-edit-banner')).not.toBeInTheDocument()
    } finally {
      collapse.saving = false
    }
  })
})

// WP-521 — 숨긴 위젯도 상한(12)에 든다. 「위젯 추가」가 말없이 회색이 되지 않게 이유를 안내하고, 하나 지우면 풀린다.
test('위젯이 12개(숨김 포함)면 「위젯 추가」가 막힌 이유를 안내하고, 하나 지우면 풀린다 (WP-521)', async () => {
  const widgets = Array.from({ length: 12 }, (_, i) => ({ ...catalog(`w-${i}`, 'issue_list', { assignee: 'me' }, `이슈 ${i + 1}`), hidden: i >= 10 }))
  const view = await openEdit(widgets)
  expect(screen.getByTestId('dashboard-widget-limit')).toHaveTextContent(
    '위젯은 숨긴 위젯을 포함해 최대 12개까지 둘 수 있습니다. 더 추가하려면 위젯을 삭제하세요.',
  )
  expect(screen.getByTestId('dashboard-add-widget-open')).toBeDisabled()
  await view.user.click(within(cardById('w-11')).getByTestId('widget-remove'))
  expect(screen.queryByTestId('dashboard-widget-limit')).not.toBeInTheDocument()
  expect(screen.getByTestId('dashboard-add-widget-open')).toBeEnabled()
})

// WP-519 — 표시 이름은 서버 상한과 같은 40자에서 더 받지 않는다(넘겨 저장하면 400).
test('카탈로그 위젯 설정의 표시 이름 입력은 40자에서 멈춘다 (WP-519)', async () => {
  const view = await openEdit([catalog('w-long', 'issue_list', { assignee: 'me' }, '긴 이름')])
  await view.user.click(within(cardById('w-long')).getByTestId('widget-settings'))
  const input = await screen.findByTestId('widget-settings-label')
  await view.user.clear(input)
  await view.user.paste('가'.repeat(50))
  expect(input).toHaveValue('가'.repeat(40))
})

// B1 — 모달의 카드 클릭은 선택(aria-pressed)만, 「+ 위젯 추가」를 눌러야 초안에 들어가고 저장 PUT 에 {id,type,count:5,hidden:false} 로 실린다.
test('위젯 추가 모달 — 기본 위젯 9종 중 하나를 골라 추가하면 공지·초안에 반영되고 저장 PUT 에 포함된다', async () => {
  const view = await openEdit(['my_tasks'])
  const modal = await openAddModal(view)
  await view.user.click(within(modal).getAllByTestId('add-widget-category').find((el) => el.textContent?.includes('기본'))!)
  // 저장본에 없는 시스템 위젯만 「기본」에 나온다(my_tasks 제외 9종 — 결재 대기 포함).
  expect(modal.querySelectorAll('[data-testid="add-widget-card"][data-widget-type]')).toHaveLength(9)
  await view.user.click(modalCard(modal, 'unread_mail'))
  expect(modalCard(modal, 'unread_mail')).toHaveAttribute('aria-pressed', 'true')
  expect(screen.getByTestId('add-widget-modal')).toBeInTheDocument()
  await view.user.click(within(modal).getByTestId('add-widget-confirm'))
  expect(screen.getByTestId('dashboard-edit-live')).toHaveTextContent('메일 위젯을 추가했습니다')
  await waitFor(() => expect(screen.queryByTestId('add-widget-modal')).not.toBeInTheDocument())
  expect(card('unread_mail')).toBeInTheDocument()
  await save(view)
  const widgets = view.dash.state.puts.at(-1)!.body.widgets
  expect(widgets.map((w) => w.type)).toEqual(['my_tasks', 'unread_mail'])
  expect(widgets.find((w) => w.type === 'unread_mail')).toEqual({ id: 'unread_mail', type: 'unread_mail', count: 5, hidden: false })
})

test('위젯 추가 모달 — 카탈로그 카드는 선택만 하고, 확인해야 추가되어 저장 PUT 에 실린다', async () => {
  const view = await openEdit(['my_tasks'])
  const modal = await openAddModal(view)
  await view.user.click(modalCard(modal, 'issue_list'))
  expect(modalCard(modal, 'issue_list')).toHaveAttribute('aria-pressed', 'true')
  expect(screen.getByTestId('add-widget-modal')).toBeInTheDocument()
  await view.user.click(within(modal).getByTestId('add-widget-confirm'))
  await waitFor(() => expect(screen.queryByTestId('add-widget-modal')).not.toBeInTheDocument())
  await save(view)
  expect(view.dash.state.puts.at(-1)!.body.widgets.map((w) => w.type)).toContain('issue_list')
})

// WP-1954 — Radix 가 종료 애니메이션 동안 확인 버튼을 남겨 더블 클릭의 두 번째 클릭이 handleAdd 를 다시 부르던 버그.
test('위젯 추가 모달 — 「+ 위젯 추가」를 더블 클릭해도 위젯은 1개만 추가된다(WP-1954)', async () => {
  const view = await openEdit(['my_tasks'])
  const modal = await openAddModal(view)
  await view.user.click(modalCard(modal, 'issue_list'))
  const btn = within(modal).getByTestId('add-widget-confirm')
  // 같은 틱에 두 번 — 상태 갱신 전이라 disabled 로는 막히지 않는다.
  act(() => {
    btn.click()
    btn.click()
  })
  await waitFor(() => expect(screen.queryByTestId('add-widget-modal')).not.toBeInTheDocument())
  await save(view)
  expect(view.dash.state.puts.at(-1)!.body.widgets.filter((w) => w.type === 'issue_list')).toHaveLength(1)
})

// 가드는 모달이 다시 열릴 때 풀려야 한다 — 같은 카탈로그 위젯을 또 추가할 수 있다.
test('위젯 추가 모달 — 닫았다 다시 열면 같은 카탈로그 위젯을 다시 추가할 수 있다(WP-1954)', async () => {
  const view = await openEdit(['my_tasks'])
  await addViaModal(view, 'issue_list') // 첫 번째 추가
  await addViaModal(view, 'issue_list') // 닫았다가 다시 열어 같은 위젯 추가
  await save(view)
  expect(view.dash.state.puts.at(-1)!.body.widgets.filter((w) => w.type === 'issue_list')).toHaveLength(2)
})

test('위젯 추가 모달 — 처음엔 첫 카드 프리뷰, 카드를 고르면 그 위젯 목데이터 프리뷰, 카테고리를 바꾸면 첫 카드가 자동 선택된다', async () => {
  const view = await openEdit(['my_tasks'])
  const modal = await openAddModal(view)
  const preview = within(modal).getByTestId('add-widget-preview')
  expect(preview).toHaveTextContent('미리보기')
  await view.user.click(modalCard(modal, 'mail_list'))
  // widgetPreviewFixtures.mail_list 샘플(실 API 호출 없음).
  expect(await within(preview).findByText(/이번 주 스프린트 리뷰 일정 안내/)).toBeInTheDocument()
  await view.user.click(modal.querySelector<HTMLElement>('[data-testid="add-widget-category"][data-category="캘린더"]')!)
  expect(modalCard(modal, 'calendar')).toHaveAttribute('aria-pressed', 'true')
  expect(preview).toHaveTextContent('캘린더')
})

test('위젯 추가 모달 — 「요약」 미리보기에 멘션 수와 「먼저 볼 일」 멘션 줄이 보인다(WP-1141)', async () => {
  const view = await openEdit(['my_tasks'])
  const modal = await openAddModal(view)
  const preview = within(modal).getByTestId('add-widget-preview')
  await view.user.click(modalCard(modal, 'synthesis'))
  // 샘플의 코멘트 멘션(ISSUE_COMMENT_MENTION) 1건 — 일반 댓글(COMMENTED)은 멘션이 아니라 세지 않는다(WP-1092).
  expect(await within(preview).findByRole('button', { name: '멘션 1건' })).toBeInTheDocument()
  expect(within(preview).getByRole('link', { name: /API 응답 스키마 검토/ })).toHaveTextContent('멘션')
  expect(within(preview).queryByRole('link', { name: /대시보드 위젯 프리뷰 추가/ })).not.toBeInTheDocument()
  // WP-2076 리뷰 후속 ③ — 미리 보기에는 240px 최소 높이를 넣지 않는다(미리 보기 자리에 빈 자리가 남지 않게).
  expect(within(preview).getByTestId('dashboard-attention-body').className).not.toContain('min-h-[240px]')
})

test('모달로 추가한 위젯도 되돌리기로 취소된다(일관성)', async () => {
  const view = await openEdit(['my_tasks'])
  const modal = await openAddModal(view)
  await view.user.click(modalCard(modal, 'unread_mail'))
  await view.user.click(within(modal).getByTestId('add-widget-confirm'))
  await waitFor(() => expect(card('unread_mail')).toBeInTheDocument())
  await view.user.click(screen.getByTestId('dashboard-edit-undo'))
  expect(card('unread_mail')).toBeNull()
})

// 새로 추가한 카드는 4초(HIGHLIGHT_DURATION_MS) 동안 강조되고 그 뒤 풀린다.
test('위젯을 추가하면 새 카드가 강조되고 4초 뒤 강조가 풀린다', async () => {
  const view = await openEdit(['my_tasks'])
  const modal = await openAddModal(view)
  await view.user.click(modalCard(modal, 'unread_mail'))
  // 추가(타이머 예약) 직전에 setTimeout 만 가짜로 바꾼다 — 네트워크·user-event 는 실제 시간으로 둔다.
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  act(() => within(modal).getByTestId('add-widget-confirm').click())
  expect(card('unread_mail')).toHaveAttribute('data-just-added', 'true')
  act(() => vi.advanceTimersByTime(3999))
  expect(card('unread_mail')).toHaveAttribute('data-just-added', 'true')
  act(() => vi.advanceTimersByTime(2))
  expect(card('unread_mail')).not.toHaveAttribute('data-just-added')
})

// 이미 고른 항목 수를 다시 눌러도 바뀐 게 없으므로 되돌리기 단계가 생기면 안 된다(키트 기본 count 는 5).
test('이미 고른 항목 수를 다시 눌러도 되돌리기 단계가 생기지 않는다', async () => {
  const view = await openEdit(['my_tasks'])
  await view.user.click(within(within(card('my_tasks')).getByTestId('widget-count-select')).getByRole('button', { name: '5개' }))
  expect(screen.getByTestId('dashboard-edit-undo')).toBeDisabled()
})

// WP-1762 — 바뀐 것 없이 설정 「적용」만 눌러도 되돌리기 단계가 생기지 않는다(눌러도 아무 일 없는 단계 방지).
test('카탈로그 위젯 설정을 바꾸지 않고 적용하면 되돌리기 단계를 남기지 않는다 (WP-1762)', async () => {
  const view = await openEdit([catalog('w-same', 'issue_list', { assignee: 'me' }, '내 이슈')])
  await view.user.click(within(cardById('w-same')).getByTestId('widget-settings'))
  await view.user.click(await screen.findByTestId('widget-settings-apply'))
  expect(screen.getByTestId('dashboard-edit-undo')).toBeDisabled()
})

// WP-1762 — 저장본의 빈 이름은 없음(undefined)·빈 문자열 둘 다 올 수 있고 적용은 빈 이름을 null 로 보낸다 — 어느 쪽이든
// 바뀐 것 없이 적용하면 되돌리기 단계를 남기지 않는다.
test.each([
  ['undefined', undefined],
  ['빈 문자열', ''],
])('이름 없는(%s) 카탈로그 위젯의 설정을 바꾸지 않고 적용하면 되돌리기 단계를 남기지 않는다 (WP-1762)', async (_, label) => {
  const unlabeled = { ...catalog('w-bare', 'issue_list', { assignee: 'me' }), label }
  const view = await openEdit([unlabeled])
  await view.user.click(within(cardById('w-bare')).getByTestId('widget-settings'))
  await view.user.click(await screen.findByTestId('widget-settings-apply'))
  expect(screen.getByTestId('dashboard-edit-undo')).toBeDisabled()
})

test('편집 모드에서도 위젯 제목은 h2 이고 드래그 핸들은 헤딩 밖이다(WP-1885)', async () => {
  await openEdit(['my_tasks', 'unread_mail'])
  const headings = screen.getAllByRole('heading', { level: 2 })
  expect(headings.map((h) => h.textContent)).toEqual(expect.arrayContaining(['내 작업', '메일']))
  for (const h of headings) {
    expect(within(h).queryByTestId('widget-drag-handle')).toBeNull()
    // 위·아래 이동·숨김·테두리 토글 등 어떤 단추도 헤딩 이름에 섞이지 않는다.
    expect(within(h).queryAllByRole('button')).toHaveLength(0)
  }
})

// WP-1941 — 편집 모드 제목(14px/500)도 일반 모드와 같은 섹션 제목 토큰(14px/600)으로 맞춘다.
test('편집 모드 위젯 제목도 일반 모드와 같은 섹션 제목 토큰을 쓴다(WP-1941)', async () => {
  await openEdit(['my_tasks', 'unread_mail'])
  // 위젯 카드 안의 h2 만 본다 — 편집 화면의 다른 h2(대화상자 등)와 묶이지 않게.
  for (const type of ['my_tasks', 'unread_mail']) {
    const h = within(card(type)).getByRole('heading', { level: 2 })
    expect(h).toHaveClass('text-sm', 'leading-5', 'font-semibold')
    expect(h).not.toHaveClass('font-medium')
  }
})

// WP-1888 — 미리보기 안 카탈로그 위젯 제목은 대화상자 제목(h2 「위젯 추가」) 아래라 h3.
test('위젯 추가 미리보기의 카탈로그 위젯 제목은 대화상자 제목(h2) 아래 h3 (WP-1888)', async () => {
  const view = await openEdit(['my_tasks'])
  const modal = await openAddModal(view)
  await view.user.click(modalCard(modal, 'projects'))
  const preview = within(modal).getByTestId('add-widget-preview')
  expect(await within(preview).findByRole('heading', { level: 3, name: '프로젝트' })).toBeInTheDocument()
  expect([...modal.querySelectorAll('h2')].map((h) => h.textContent)).toEqual(['위젯 추가'])
})

// WP-1957 — 같은 틱 두 클릭은 re-render 전이라 단추 disabled 로는 막히지 않는다.
// 응답을 붙잡아 두어 두 번째 요청도 기록될 시간을 준다(cycles.test.tsx 와 같은 방식).
test('저장을 같은 틱에 두 번 눌러도 PUT 은 한 번만 나간다 (WP-1957)', async () => {
  let release!: () => void
  const gate = new Promise<void>((resolve) => {
    release = resolve
  })
  const puts: DashboardWidgetConfig[][] = []
  const view = await renderDashboard(layout(['my_tasks', 'unread_mail']), {
    handlers: [
      http.put('/api/v1/me/dashboard', async ({ request }) => {
        const body = (await request.json()) as { widgets: DashboardWidgetConfig[] }
        puts.push(body.widgets)
        await gate
        return HttpResponse.json(body)
      }),
    ],
  })
  await view.user.click(await screen.findByTestId('dashboard-edit-toggle'))
  await screen.findByTestId('dashboard-edit-banner')
  await view.user.click(within(card('my_tasks')).getByTestId('widget-move-down'))
  const save = screen.getByTestId('dashboard-edit-save')
  // fireEvent 는 매번 다시 그려 두 번째 클릭이 disabled 에 막힌다 — 같은 틱 두 번 클릭은 act 안에서 dispatch 한다.
  act(() => {
    save.dispatchEvent(new MouseEvent('click', { bubbles: true }))
    save.dispatchEvent(new MouseEvent('click', { bubbles: true }))
  })
  // 응답을 푸는 것도 act 안에서 — 바깥에서 풀면 뮤테이션 상태 갱신이 act 밖에서 일어나 경고·순서 흔들림을 낸다.
  await act(async () => {
    release()
  })
  await waitFor(() => expect(screen.queryByTestId('dashboard-edit-banner')).not.toBeInTheDocument())
  expect(puts).toHaveLength(1)
  expect(puts[0]!.map((w) => w.type)).toEqual(['unread_mail', 'my_tasks'])
})

// WP-1957 — 가드를 성공에서만 풀면 실패 뒤 「저장」 이 조용히 무시된다.
test('저장이 5xx 로 끝나도 다시 눌러 재시도할 수 있다 (WP-1957)', async () => {
  let failNext = true
  const attempts: unknown[] = []
  const view = await renderDashboard(layout(['my_tasks', 'unread_mail']), {
    handlers: [
      http.put('/api/v1/me/dashboard', async ({ request }) => {
        const body = await request.json()
        attempts.push(body)
        if (failNext) {
          failNext = false
          return HttpResponse.json({ message: '저장 실패' }, { status: 500 })
        }
        return HttpResponse.json(body)
      }),
    ],
  })
  await view.user.click(await screen.findByTestId('dashboard-edit-toggle'))
  await screen.findByTestId('dashboard-edit-banner')
  await view.user.click(within(card('my_tasks')).getByTestId('widget-move-down'))
  await view.user.click(screen.getByTestId('dashboard-edit-save'))
  await waitFor(() => expect(attempts).toHaveLength(1))
  // 요청이 기록된 시점은 5xx 응답이 아직 클라이언트에 처리되지 않은 순간일 수 있다 — 오류 토스트가 뜨고
  // 「저장」 단추가 다시 활성화된 뒤에 눌러야 재시도가 먹힌다(그 전의 두 번째 클릭은 진행 중 가드에 무시된다).
  await waitFor(() => expect(screen.getByText('저장 실패', { selector: '[data-sonner-toast] *' })).toBeInTheDocument())
  await waitFor(() => expect(screen.getByTestId('dashboard-edit-save')).toBeEnabled())
  // 편집 모드는 그대로 남아 있어야 재시도할 수 있다.
  expect(screen.getByTestId('dashboard-edit-banner')).toBeInTheDocument()
  await view.user.click(screen.getByTestId('dashboard-edit-save'))
  await waitFor(() => expect(attempts).toHaveLength(2))
  await waitFor(() => expect(screen.queryByTestId('dashboard-edit-banner')).not.toBeInTheDocument())
  // 재시도는 정확히 2회로 끝난다 — 뒤늦게 3번째 PUT 이 잡히지 않는지 끝에서 한 번 더 본다.
  expect(attempts).toHaveLength(2)
})

// ── WP-2077 — 보기↔편집 전환에서 위젯 본문 DOM 을 다시 만들지 않는다 ──────────────────────────────
// 카드 요소 타입(Card/편집 Card)이 바뀌어도 본문은 호스트(WidgetBodyHost)가 한 번만 그리고 DOM 만 옮긴다 —
// 본문의 첫 요소가 전환 전후 같은 노드(toBe)면 다시 만들어지지 않은 것이다(다시 만들면 새 노드라 실패).

/** 카드 안 본문 노드(`[data-portal-node]`)의 첫 요소 — 없으면 테스트 실패. */
function bodyRoot(c: HTMLElement): HTMLElement {
  const root = c.querySelector('[data-portal-node]')?.firstElementChild
  if (!root) throw new Error('카드 안에 위젯 본문 노드가 없다')
  return root as HTMLElement
}

test('편집에 들어가고 취소해도 위젯 본문 DOM 이 다시 만들어지지 않는다(WP-2077)', async () => {
  const view = await renderDashboard(layout(['my_tasks', 'unread_mail']))
  // 데이터가 와서 본문이 자리 잡은 뒤의 첫 요소를 잡는다.
  await within(await screen.findByTestId('dashboard')).findByText('로그인 버그')
  const body = bodyRoot(card('my_tasks'))
  // 진입 전환 중이 아니면 aria-busy 가 없다(WP-2929).
  expect(screen.getByTestId('dashboard-edit-toggle')).not.toHaveAttribute('aria-busy')

  await view.user.click(await screen.findByTestId('dashboard-edit-toggle'))
  await screen.findByTestId('dashboard-edit-banner')
  expect(bodyRoot(card('my_tasks'))).toBe(body)
  expect(document.contains(body)).toBe(true)

  await view.user.click(screen.getByTestId('dashboard-edit-cancel'))
  await waitFor(() => expect(screen.queryByTestId('dashboard-edit-banner')).not.toBeInTheDocument())
  expect(bodyRoot(card('my_tasks'))).toBe(body)

  // 저장 경로 — 다시 편집에 들어가 저장해도 같은 노드.
  await view.user.click(screen.getByTestId('dashboard-edit-toggle'))
  await screen.findByTestId('dashboard-edit-banner')
  expect(bodyRoot(card('my_tasks'))).toBe(body)
  await save(view)
  expect(bodyRoot(card('my_tasks'))).toBe(body)
})

test('숨김 위젯 본문은 보기에서 없고 편집에서만 생기며, 편집 중 지우면 남지 않는다(WP-2077)', async () => {
  const view = await renderDashboard(
    layout(['my_tasks', { id: 'unread_mail', type: 'unread_mail', count: 5, hidden: true }]),
  )
  await within(await screen.findByTestId('dashboard')).findByText('로그인 버그')
  // 보기 — 숨김 위젯은 카드·본문 노드뿐 아니라 마운트된 본문 자체가 없다(문서에서 떨어진 채 살아 있는 본문도 센다).
  expect(cardById('unread_mail')).toBeNull()
  expect(mounted.mail).toBe(0)

  await view.user.click(screen.getByTestId('dashboard-edit-toggle'))
  await screen.findByTestId('dashboard-edit-banner')
  expect(cardById('unread_mail').querySelector('[data-portal-node]')).not.toBeNull()
  expect(mounted.mail).toBe(1)

  // 편집 중 지우면 그 본문이 해제된다 — 카드가 사라진 뒤에도 호스트에 마운트된 채 남지 않는다.
  await view.user.click(within(cardById('unread_mail')).getByTestId('widget-remove'))
  await waitFor(() => expect(cardById('unread_mail')).toBeNull())
  expect(mounted.mail).toBe(0)
  // 취소하면 숨김 상태 저장본으로 돌아가 본문은 여전히 없다.
  await view.user.click(screen.getByTestId('dashboard-edit-cancel'))
  await waitFor(() => expect(screen.queryByTestId('dashboard-edit-banner')).not.toBeInTheDocument())
  expect(mounted.mail).toBe(0)
})

test('편집 진입이 반영되기 전(entering)에는 「편집」 단추가 aria-busy 이고 눌러도 들어가지 않는다(WP-2929)', async () => {
  enter.forced = true
  const view = await renderDashboard(layout(['my_tasks']))
  const toggle = await screen.findByTestId('dashboard-edit-toggle')
  expect(toggle).toHaveAttribute('aria-busy', 'true')
  // 반영 전에는 onClick 이 떨어져 있어 눌러도 편집 모드로 들어가지 않는다.
  await view.user.click(toggle)
  expect(screen.queryByTestId('dashboard-edit-banner')).not.toBeInTheDocument()
})

test('편집 중 열 수가 바뀌어도 초안 순서와 초점이 남고 저장하지 않는다(WP-3647)', async () => {
  const resize = stubElementResize('dashboard')
  const view = await openEdit(['my_tasks', 'notifications', 'recent_chats', 'unread_mail'])
  await view.user.click(within(card('notifications')).getByTestId('widget-move-up'))
  const oldCard = card('recent_chats')
  within(oldCard).getByTestId('widget-hide-toggle').focus()

  resize(566)

  expect(columnTypes()).toEqual([['notifications', 'recent_chats'], ['my_tasks', 'unread_mail']])
  expect(card('recent_chats')).not.toBe(oldCard)
  expect(within(card('recent_chats')).getByTestId('widget-hide-toggle')).toHaveFocus()
  expect(view.dash.state.puts).toHaveLength(0)
})
