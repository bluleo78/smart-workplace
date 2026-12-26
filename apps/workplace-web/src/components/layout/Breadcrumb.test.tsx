// 공용 브레드크럼 확장(WP-979) — 주소 대신 동작으로 옮겨 다니는 화면(onSelect)과 앱이 항목을 직접 그리는 훅(renderItem).
// 링크·현재 항목·접기의 기본 동작은 연락처 페이지 테스트(contactsBreadcrumb)가 지킨다.
import { screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { act } from 'react'
import { afterEach, describe, expect, test, vi } from 'vitest'

import { renderWithProviders } from '@/test/renderWithProviders'

import { Breadcrumb, type BreadcrumbItem } from './Breadcrumb'

test('onSelect 가 있는 조상은 링크가 아닌 버튼이고, 누르면 그 동작을 부른다', async () => {
  const onRoot = vi.fn()
  const items: BreadcrumbItem[] = [
    { key: 'root', label: '디자인 공간', onSelect: onRoot, to: '/ignored', testId: 'crumb-root' },
    { key: 'cur', label: '2026', testId: 'crumb-cur' },
  ]
  renderWithProviders(<Breadcrumb items={items} />)
  const root = screen.getByTestId('crumb-root')
  expect(root.tagName).toBe('BUTTON')
  await userEvent.click(root)
  expect(onRoot).toHaveBeenCalledTimes(1)
  expect(screen.getByTestId('crumb-cur')).toHaveAttribute('aria-current', 'page')
})

test('onSelect 가 있는 현재 항목은 aria-current 를 단 단추이고, 눌러도 그 동작을 부르지 않는다', async () => {
  const onSelect = vi.fn()
  renderWithProviders(<Breadcrumb items={[{ key: 'root', label: '공간', onSelect: vi.fn() }, { key: 'cur', label: '2026', onSelect, testId: 'crumb-cur' }]} />)
  const current = screen.getByTestId('crumb-cur')
  expect(current.tagName).toBe('BUTTON')
  expect(current).toHaveAttribute('aria-current', 'page')
  await userEvent.click(current)
  expect(onSelect).not.toHaveBeenCalled()
})

test('접힌 「…」 메뉴에서도 onSelect 를 부른다', async () => {
  const onMid = vi.fn()
  const items: BreadcrumbItem[] = [
    { key: 1, label: '공간', onSelect: vi.fn() },
    { key: 2, label: '문서', onSelect: onMid },
    { key: 3, label: '2026', onSelect: vi.fn() },
    { key: 4, label: '디자인', onSelect: vi.fn() },
    { key: 5, label: '시안' },
  ]
  renderWithProviders(<Breadcrumb items={items} />)
  await userEvent.click(screen.getByTestId('breadcrumb-more'))
  await userEvent.click(await screen.findByRole('menuitem', { name: '문서' }))
  expect(onMid).toHaveBeenCalledTimes(1)
})

test('renderItem 이 돌려준 요소로 조상·현재를 그리고, null 이면 기본 모양으로 그린다', () => {
  const items: BreadcrumbItem[] = [
    { key: 'root', label: '공간', to: '/a' },
    { key: 'mid', label: '문서', to: '/b', testId: 'crumb-mid' },
    { key: 'cur', label: '2026' },
  ]
  renderWithProviders(
    <Breadcrumb
      items={items}
      renderItem={(item, { current, className }) =>
        item.key === 'mid' ? null : (
          <span data-testid={`custom-${item.key}`} data-current={String(current)} className={className}>
            {item.label}
          </span>
        )
      }
    />,
  )
  expect(screen.getByTestId('custom-root')).toHaveAttribute('data-current', 'false')
  expect(screen.getByTestId('custom-cur')).toHaveAttribute('data-current', 'true')
  // null → 기본 링크.
  expect(screen.getByTestId('crumb-mid').tagName).toBe('A')
})

test('trailing 은 경로 뒤, 같은 nav 안에 그린다', () => {
  renderWithProviders(
    <Breadcrumb items={[{ key: 'a', label: '공간', to: '/a' }, { key: 'b', label: '기획' }]} trailing={<span data-testid="badge">AI</span>} />,
  )
  const nav = screen.getByTestId('breadcrumb')
  expect(nav).toContainElement(screen.getByTestId('badge'))
  // 보이는 경로 줄(첫 ol) 다음 형제다.
  expect(nav.querySelector('ol')!.nextElementSibling).toContainElement(screen.getByTestId('badge'))
})

/** 항목 5개(> 4)라 폭과 상관없이 접힌다 — 보이는 것은 A · 「…」 · E. */
const deepItems = (): BreadcrumbItem[] =>
  ['A', 'B', 'C', 'D', 'E'].map((label, i) => ({ key: label, label, onSelect: i < 4 ? vi.fn() : undefined }))
/** 보이는 경로 줄(첫 ol) — 측정 사본에도 같은 글자가 있어 범위를 좁힌다. */
const visibleRow = () => within(screen.getByTestId('breadcrumb').querySelector('ol')!)

test('row 모양은 작은 글자와 줄 높이를 채우는 「…」 단추로 그린다', () => {
  renderWithProviders(<Breadcrumb variant="row" items={deepItems()} />)
  expect(screen.getByTestId('breadcrumb-more')).toHaveClass('w-11', 'lg:w-7', 'self-stretch')
  expect(screen.getByRole('button', { name: 'A' })).toHaveClass('text-sm', 'min-w-8', 'self-stretch')
  expect(visibleRow().getByText('E', { selector: '[aria-current="page"]' })).toHaveClass('text-sm', 'font-semibold')
})

test('row 모양의 링크·글자 조상도 높이를 채우고 글자를 세로 가운데에 둔다', () => {
  renderWithProviders(
    <Breadcrumb variant="row" items={[{ key: 'a', label: '공간', to: '/a' }, { key: 'b', label: '문서' }, { key: 'c', label: '2026' }]} />,
  )
  for (const label of ['공간', '문서']) {
    expect(visibleRow().getByText(label)).toHaveClass('self-stretch', 'content-center', 'truncate', 'min-w-8')
  }
})

test('variant 를 주지 않으면 제목 모양 그대로다', () => {
  renderWithProviders(<Breadcrumb items={deepItems()} />)
  expect(screen.getByTestId('breadcrumb-more')).toHaveClass('h-7', 'w-7')
  expect(screen.getByRole('button', { name: 'A' })).toHaveClass('text-[15px]')
  expect(screen.getByRole('button', { name: 'A' })).not.toHaveClass('min-w-8')
})

test('「…」 메뉴 항목도 전체 이름을 title 로 보인다', async () => {
  renderWithProviders(<Breadcrumb items={deepItems().map((it) => ({ ...it, title: `${it.key} 전체 이름` }))} />)
  await userEvent.click(screen.getByTestId('breadcrumb-more'))
  expect(screen.getByRole('menuitem', { name: 'B' })).toHaveAttribute('title', 'B 전체 이름')
})

/**
 * jsdom 은 폭을 재지 못한다 — nav·측정 사본·li 의 폭을 정해 주고, ResizeObserver 알림은 돌려준 함수로 손수 보낸다.
 * start·current 는 측정 사본의 첫·마지막 단계 폭, full 은 다 펼친 폭이다.
 */
function renderMeasured({
  nav,
  start = 60,
  current = 63,
  full = start + 26 + current,
  currentWhole,
}: {
  nav: number
  start?: number
  current?: number
  full?: number
  currentWhole?: boolean
}) {
  const callbacks: (() => void)[] = []
  vi.stubGlobal(
    'ResizeObserver',
    class {
      constructor(cb: () => void) {
        callbacks.push(cb)
      }
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  )
  // clientWidth·scrollWidth 는 jsdom 에 없어 직접 얹고 afterEach 에서 지운다.
  Object.defineProperty(HTMLElement.prototype, 'clientWidth', { configurable: true, get: () => nav })
  Object.defineProperty(HTMLElement.prototype, 'scrollWidth', { configurable: true, get: () => full })
  vi.spyOn(HTMLElement.prototype, 'offsetWidth', 'get').mockImplementation(function (this: HTMLElement) {
    return this.textContent === '프로젝트' ? start : this.textContent === 'WP-3649' ? current : 0
  })
  renderWithProviders(
    <Breadcrumb
      currentWhole={currentWhole}
      items={[
        { key: 'p', label: '프로젝트', to: '/p' },
        { key: 'cur', label: 'WP-3649' },
      ]}
    />,
  )
  act(() => callbacks.forEach((cb) => cb()))
}

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  for (const key of ['clientWidth', 'scrollWidth']) delete (HTMLElement.prototype as unknown as Record<string, unknown>)[key]
})

test('currentWhole 이면 「… › 현재」도 안 들어갈 때 「…」를 빼고 현재만 보인다(WP-3649)', () => {
  renderMeasured({ nav: 80, currentWhole: true })
  expect(screen.queryByTestId('breadcrumb-more')).toBeNull()
  expect(visibleRow().getByText('WP-3649')).toHaveAttribute('aria-current', 'page')
  expect(visibleRow().queryByText('프로젝트')).toBeNull()
})

test('currentWhole 이어도 「… › 현재」가 들어가면 「…」를 남긴다(WP-3649)', () => {
  renderMeasured({ nav: 118, currentWhole: true })
  expect(screen.getByTestId('breadcrumb-more')).toBeInTheDocument()
})

test('currentWhole 이 없으면 아무리 좁아도 「…」가 남는다(WP-3649)', () => {
  renderMeasured({ nav: 80 })
  expect(screen.getByTestId('breadcrumb-more')).toBeInTheDocument()
})

test('currentWhole 이면 시작점을 남길지도 현재 전체 폭으로 판정한다(WP-3649)', () => {
  // 시작점 60 + 고정 80 + 최소 56 = 196 은 들어가지만, 현재 전체 100 이면 240 이라 시작점을 접는다.
  renderMeasured({ nav: 230, start: 60, current: 100, full: 300, currentWhole: true })
  expect(visibleRow().queryByText('프로젝트')).toBeNull()
  expect(screen.getByTestId('breadcrumb-more')).toBeInTheDocument()
})

test('currentMissing 이면 마지막 항목도 조상 모양이고 지금 위치 표시가 없다', () => {
  renderWithProviders(<Breadcrumb currentMissing items={[{ key: 'a', label: '공간', onSelect: vi.fn() }, { key: 'b', label: '문서', onSelect: vi.fn() }]} />)
  const [first, last] = visibleRow().getAllByRole('button')
  expect(last).toHaveTextContent('문서')
  expect(first).toHaveClass('max-w-48', 'hover:text-foreground', 'focus-visible:ring-2')
  expect(last).toHaveClass('max-w-none', 'text-muted-foreground', 'hover:text-foreground', 'focus-visible:ring-2')
  expect(screen.getByTestId('breadcrumb').querySelector('[aria-current]')).toBeNull()
})

// 폭 접기의 마지막 단계(WP-3644) — jsdom 은 폭이 0 이라 nav 폭·측정 사본 폭을 정해 주고 ResizeObserver 를 직접 깨운다.
describe('가장 좁을 때 「…」까지 접기(currentOnlyWhenTight)', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
  })

  /** nav 폭 room 으로 그린다. 다 펼친 사본은 400px, 시작점 100px, 현재 항목은 currentWidth. 돌려준 함수로 nav 폭을 바꾼다. */
  function renderAt(room: number, { optIn = true, currentWidth = 200 }: { optIn?: boolean; currentWidth?: number } = {}) {
    let width = room
    const callbacks: (() => void)[] = []
    vi.stubGlobal('ResizeObserver', class {
      constructor(cb: ResizeObserverCallback) { callbacks.push(() => cb([], this as unknown as ResizeObserver)) }
      observe() {}
      unobserve() {}
      disconnect() {}
    })
    // 위 renderMeasured 와 같은 방식으로 얹는다 — spyOn 은 파일 공용 afterEach 가 이 속성을 지운 뒤에는 「없는 속성」으로 실패한다(WP-3644).
    Object.defineProperty(HTMLElement.prototype, 'clientWidth', { configurable: true, get: () => width })
    Object.defineProperty(HTMLElement.prototype, 'scrollWidth', { configurable: true, get: () => 400 })
    vi.spyOn(HTMLElement.prototype, 'offsetWidth', 'get').mockImplementation(function (this: HTMLElement) {
      return this.nextElementSibling ? 100 : currentWidth
    })
    renderWithProviders(
      <Breadcrumb currentOnlyWhenTight={optIn} items={[{ key: 'a', label: '공간', to: '/a' }, { key: 'b', label: '문서', to: '/b' }, { key: 'c', label: '긴 제목' }]} />,
    )
    const resize = (next: number) => {
      width = next
      act(() => callbacks.forEach((cb) => cb()))
    }
    resize(room)
    return resize
  }
  const more = () => screen.queryByTestId('breadcrumb-more')

  test('「… ›」(54px)을 두면 현재가 40px 을 못 받을 때만 현재 항목 하나로 줄고, 넓어지면 되돌아온다', () => {
    const resize = renderAt(94)
    expect(more()).toBeInTheDocument()
    resize(93)
    expect(more()).toBeNull()
    expect(visibleRow().getAllByRole('listitem')).toHaveLength(1)
    expect(visibleRow().getByText('긴 제목')).toHaveAttribute('aria-current', 'page')
    resize(94)
    expect(more()).toBeInTheDocument()
    resize(500)
    expect(more()).toBeNull()
    expect(visibleRow().getByText('공간')).toBeInTheDocument()
  })

  test('켜지 않은 화면은 아무리 좁아도 「…」이 남는다', () => {
    renderAt(60, { optIn: false })
    expect(more()).toBeInTheDocument()
  })

  test('현재 이름이 짧아 「… ›」 옆에 다 들어가면 접지 않는다', () => {
    const resize = renderAt(80, { currentWidth: 20 })
    expect(more()).toBeInTheDocument()
    resize(70)
    expect(more()).toBeNull()
  })
})
