// 데스크톱 캘린더 머리 줄의 폭별 배치(WP-3582). 실제 기하(연월 잘림·겹침)는 E2E @layout 이 본다.
import { act, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, onTestFinished, test, vi } from 'vitest'

import { CalendarDesktopHeader } from '@/components/calendar/CalendarDesktopHeader'
import { calendarHeaderLayout } from '@/components/calendar/calendarHeaderLayout'
import { HeaderDensityProvider } from '@/components/layout/HeaderDensityContext'
import { SidebarContext, type SidebarState } from '@/components/layout/sidebar/sidebarContext'
import { stubHeaderResize } from '@/test/kits/calendar/headerResize'
import { renderWithProviders } from '@/test/renderWithProviders'

/** 앱 메뉴를 숨긴 문맥 — 머리 줄에 사이드바 여는 단추가 생긴다. */
const hiddenSidebar: SidebarState = {
  mode: 'hidden',
  appName: '캘린더',
  attention: false,
  hasOpener: true,
  actions: {
    frameRef: { current: null },
    getMode: () => 'hidden',
    collapse: vi.fn(),
    peek: vi.fn(),
    closePeek: vi.fn(),
    pin: vi.fn(),
    registerOpener: () => () => {},
    setAttention: vi.fn(),
  },
}

/** 월 보기 상태로 머리 줄을 띄운다 — resize(폭) 으로 머리 줄 폭을 알린다. sidebar 를 주면 메뉴를 숨긴 화면이다. */
function renderHeader(sidebar: SidebarState | null = null) {
  const resize = stubHeaderResize()
  const onViewChange = vi.fn()
  renderWithProviders(
    <SidebarContext.Provider value={sidebar}>
      <HeaderDensityProvider>
        <CalendarDesktopHeader
          title="2026년 6월"
          nav={
            <div>
              <button data-testid="calendar-today">오늘</button>
              <button data-testid="calendar-next">›</button>
            </div>
          }
          view="month"
          onViewChange={onViewChange}
        />
      </HeaderDensityProvider>
    </SidebarContext.Provider>,
  )
  return { resize, onViewChange, user: userEvent.setup() }
}

const viewButtons = () => screen.queryAllByTestId(/^calendar-view-.+-btn$/)
const viewSelect = () => screen.getByRole('combobox', { name: '보기 전환' })

describe('calendarHeaderLayout', () => {
  test.each([
    [601, 'buttons'],
    [600.5, 'buttons'],
    [600, 'select'],
    [461, 'select'],
    [460.5, 'select'],
    [460, 'stacked'],
    [307, 'stacked'],
  ])('여는 단추 없음: %s px → %s', (width, layout) => {
    expect(calendarHeaderLayout(width, false)).toBe(layout)
  })

  test.each([
    [608, 'buttons'],
    [607.5, 'buttons'],
    [607, 'select'],
    [501, 'select'],
    [500.5, 'select'],
    [500, 'stacked'],
    [307, 'stacked'],
  ])('여는 단추 있음: %s px → %s', (width, layout) => {
    expect(calendarHeaderLayout(width, true)).toBe(layout)
  })
})

describe('CalendarDesktopHeader', () => {
  test('폭을 재기 전에는 단추 다섯 개', () => {
    renderHeader()
    expect(viewButtons().map((b) => b.textContent)).toEqual(['월', '작업주', '주', '일', '목록'])
    expect(screen.queryByTestId('calendar-header-view-select')).toBeNull()
  })

  test('600px: 선택 상자', () => {
    const { resize } = renderHeader()
    resize(600)
    expect(viewButtons()).toHaveLength(0)
    expect(viewSelect()).toHaveTextContent('월')
    expect(within(screen.getByTestId('page-header')).getByTestId('calendar-today')).toBeInTheDocument()
    expect(screen.queryByTestId('calendar-header-toolbar')).toBeNull()
  })

  test('사이드바 여는 단추가 보이면 604px 은 선택 상자', () => {
    const { resize } = renderHeader(hiddenSidebar)
    resize(604)
    expect(screen.getByTestId('sidebar-open')).toBeInTheDocument()
    expect(viewButtons()).toHaveLength(0)
    expect(viewSelect()).toHaveTextContent('월')
  })

  test('460px: 아래 줄', () => {
    const { resize } = renderHeader()
    resize(460)
    const header = screen.getByTestId('page-header')
    expect(within(header).queryByTestId('calendar-today')).toBeNull()
    expect(within(header).queryByRole('combobox')).toBeNull()
    expect(header.querySelector('[data-ai-actions]')).toBeNull()
    const toolbar = screen.getByTestId('calendar-header-toolbar')
    expect(within(toolbar).getByTestId('calendar-today')).toBeInTheDocument()
    expect(within(toolbar).getByRole('combobox', { name: '보기 전환' })).toBeInTheDocument()
    expect(screen.getAllByTestId('calendar-today')).toHaveLength(1)
  })

  test('선택 상자: 보기 다섯 개 중 지금 보기만 선택돼 있고, 고르면 알린다', async () => {
    const { resize, onViewChange, user } = renderHeader()
    resize(528)
    await user.click(viewSelect())
    const options = screen.getAllByRole('option')
    expect(options.map((o) => o.textContent)).toEqual(['월', '작업주', '주', '일', '목록'])
    expect(options.map((o) => o.getAttribute('data-state'))).toEqual(['checked', 'unchecked', 'unchecked', 'unchecked', 'unchecked'])
    await user.click(screen.getByRole('option', { name: '주' }))
    expect(onViewChange).toHaveBeenCalledExactlyOnceWith('week')
  })

  test('목록을 연 채 넓어지면 목록이 남지 않고 단추 다섯 개가 보인다', async () => {
    const { resize, onViewChange, user } = renderHeader()
    resize(528)
    await user.click(viewSelect())
    expect(screen.getByRole('listbox')).toBeInTheDocument()
    resize(700)
    expect(screen.queryByRole('listbox')).toBeNull()
    expect(viewButtons()).toHaveLength(5)
    expect(onViewChange).not.toHaveBeenCalled()
    expect(document.body.style.pointerEvents).not.toBe('none')
    // 목록 안에 있던 초점도 보기 전환의 것이라 눌린 단추로 옮긴다.
    expect(screen.getByTestId('calendar-view-month-btn')).toHaveFocus()
  })

  test('폭을 알게 되면 화면에 그리기 전에 배치를 확정한다', () => {
    const { resize } = renderHeader()
    // 다음 작업으로 미루면 단추 다섯 개와 잘린 연월이 한 프레임 보인다.
    resize(528, () => {
      expect(viewButtons()).toHaveLength(0)
      expect(viewSelect()).toBeInTheDocument()
    })
  })

  test('이동 단추의 초점은 아래 줄로 내려가거나 올라와도 같은 단추에 남는다', () => {
    const { resize } = renderHeader()
    act(() => screen.getByTestId('calendar-next').focus())
    resize(444)
    expect(within(screen.getByTestId('calendar-header-toolbar')).getByTestId('calendar-next')).toHaveFocus()
    resize(684)
    expect(within(screen.getByTestId('page-header')).getByTestId('calendar-next')).toHaveFocus()
  })

  test('보기 전환의 초점은 선택 상자와 눌린 단추 사이를 오간다', () => {
    const { resize } = renderHeader()
    // 눌리지 않은 단추에 있었어도 새 배치의 보기 전환으로 옮긴다.
    act(() => screen.getByTestId('calendar-view-week-btn').focus())
    resize(528)
    expect(viewSelect()).toHaveFocus()
    resize(444)
    expect(viewSelect()).toHaveFocus()
    resize(684)
    expect(screen.getByTestId('calendar-view-month-btn')).toHaveFocus()
  })

  test('다른 곳에 있던 초점은 건드리지 않는다', () => {
    const { resize } = renderHeader()
    const outside = document.body.appendChild(document.createElement('input'))
    onTestFinished(() => outside.remove())
    outside.focus()
    resize(444)
    expect(outside).toHaveFocus()
    outside.blur()
    resize(684)
    expect(document.body).toHaveFocus()
  })
})
