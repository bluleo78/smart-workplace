// @vitest-environment jsdom
// 드라이브 휴지통 목록(WP-3676) — 1,000건을 모두 그린 채라 확인 창이 늦게 뜨던 것을, 창 렌더링과 메모로 막는다.
// jsdom 은 레이아웃이 없어 스크롤 영역(zone)의 clientHeight 와 목록(ul)의 화면 위치만 흉내 낸다. 행 높이는 잴 수 없어 휴지통 행의 어림값(37px)이 쓰인다.
import { act, fireEvent, render, screen, within } from '@testing-library/react'
import { type ComponentProps, useState } from 'react'
import { afterAll, afterEach, beforeAll, describe, expect, test, vi } from 'vitest'

import type { DriveTrashItem } from '@/types/drive'

import { DriveTrashList } from './DriveTrashList'

// 행 렌더 횟수 — 모든 항목에 자동 삭제 예정일이 있어, 행 하나를 그릴 때마다 날짜 포맷이 한 번 불린다.
const dateFormats = vi.hoisted(() => ({ count: 0 }))
vi.mock('@/lib/formatters', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/formatters')>()
  return {
    ...actual,
    formatDateShort: (value: string | null | undefined) => {
      dateFormats.count++
      return actual.formatDateShort(value)
    },
  }
})

const ROW_H = 37
const VIEWPORT_H = 800

const makeItems = (count: number): DriveTrashItem[] =>
  Array.from({ length: count }, (_, i) => ({
    type: i % 2 === 0 ? 'FOLDER' : 'FILE',
    id: i + 1,
    name: `항목-${i + 1}`,
    originalPath: '내 드라이브',
    trashedAt: '2026-12-01T00:00:00',
    autoPurgeAt: '2026-12-31T00:00:00',
    sizeBytes: null,
  }))

const originalClientHeight = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'clientHeight')
const originalRect = HTMLElement.prototype.getBoundingClientRect
beforeAll(() => {
  Object.defineProperty(HTMLElement.prototype, 'clientHeight', {
    configurable: true,
    get(this: HTMLElement) {
      return this.dataset.testid === 'zone' ? VIEWPORT_H : 0
    },
  })
  // 목록 윗면은 스크롤한 만큼 위로 올라간다 — 전부 0 이면 목록 시작 위치가 스크롤을 따라 밀려 범위가 맨 위에 머문다.
  HTMLElement.prototype.getBoundingClientRect = function (this: HTMLElement) {
    const zone = this.tagName === 'UL' ? this.closest('[data-testid="zone"]') : null
    return zone ? new DOMRect(0, -zone.scrollTop, 0, 0) : originalRect.call(this)
  }
})
afterAll(() => {
  // jsdom 의 clientHeight 는 Element.prototype 에 있어 원래 서술자가 없으면 얹은 대역을 지워야 되돌아간다.
  if (originalClientHeight) Object.defineProperty(HTMLElement.prototype, 'clientHeight', originalClientHeight)
  else Reflect.deleteProperty(HTMLElement.prototype, 'clientHeight')
  HTMLElement.prototype.getBoundingClientRect = originalRect
})
afterEach(() => {
  dateFormats.count = 0
})

type Props = Omit<ComponentProps<typeof DriveTrashList>, 'scrollEl'>

/** 스크롤 영역을 상태 ref 로 넘기는 감싸개. tick 은 목록 props 와 무관한 부모 상태를 흉내 낸다. */
function Harness({ tick, ...props }: Props & { tick: number }) {
  const [zone, setZone] = useState<HTMLDivElement | null>(null)
  return (
    <div ref={setZone} data-testid="zone" data-tick={tick}>
      <DriveTrashList {...props} scrollEl={zone} />
    </div>
  )
}

/** 목록을 그린다. update 는 다시 마운트하지 않고 props 만 바꿔 부모를 다시 그린다. */
function renderList(overrides: Partial<Props> = {}) {
  let tick = 0
  let props: Props = {
    items: makeItems(1000),
    canEdit: true,
    readOnly: false,
    stacked: false,
    location: '1',
    onRestore: vi.fn(),
    onPurge: vi.fn(),
    ...overrides,
  }
  const view = render(<Harness {...props} tick={tick} />)
  const update = (next: Partial<Props> = {}) => {
    props = { ...props, ...next }
    view.rerender(<Harness {...props} tick={++tick} />)
  }
  return { props, update }
}

const rows = () => [...document.querySelectorAll<HTMLElement>('li:not([aria-hidden])')]
const rowAt = (position: number) => document.querySelector<HTMLElement>(`li[aria-posinset="${position}"]`)
const windowMarks = () => document.querySelector('[aria-setsize], [data-index], li[aria-hidden]')

/** 스크롤 영역을 top 으로 옮기고 scroll 을 알린다. */
async function scrollTo(top: number) {
  const zone = screen.getByTestId('zone')
  await act(async () => {
    zone.scrollTop = top
    fireEvent.scroll(zone)
  })
}

describe('드라이브 휴지통 목록', () => {
  test('100건이면 전부 그리고 위치 속성·빈 자리 li 가 없다', () => {
    renderList({ items: makeItems(100) })
    expect(rows()).toHaveLength(100)
    expect(windowMarks()).toBeNull()
  })

  test('100건을 넘으면 첫 렌더부터 화면 근처 행만 그린다', () => {
    renderList()
    expect(dateFormats.count).toBeLessThan(150)
    expect(rows().length).toBeGreaterThan(0)
    expect(rows().length).toBeLessThan(60)
    expect(rows()[0]).toHaveAttribute('aria-posinset', '1')
    expect(rows()[0]).toHaveAttribute('aria-setsize', '1000')
  })

  test('스크롤하면 그 자리의 행을 그린다', async () => {
    renderList()
    await scrollTo(ROW_H * 500)
    expect(rowAt(501)).toHaveTextContent('항목-501')
    expect(rowAt(1)).toBeNull()
    expect(rows().length).toBeLessThan(60)
  })

  test('초점이 있는 단추의 행은 멀리 스크롤해도 남는다', async () => {
    renderList()
    const purge = within(rowAt(1)!).getByRole('button', { name: '항목-1 영구삭제' })
    act(() => purge.focus())
    await scrollTo(ROW_H * 500)
    expect(rowAt(501)).not.toBeNull()
    expect(document.activeElement).toBe(purge)
  })

  test('스크롤한 채 101건이 100건이 되면 모두 그린다', async () => {
    const items = makeItems(101)
    const { update } = renderList({ items })
    await scrollTo(ROW_H * 60)
    expect(rowAt(1)).toBeNull()
    update({ items: items.slice(0, 100) })
    expect(rows()).toHaveLength(100)
    expect(windowMarks()).toBeNull()
  })

  test('맨 아래 행 단추에 초점을 둔 채 100건이 101건이 되어도 초점이 남는다', async () => {
    const items = makeItems(101)
    const { update } = renderList({ items: items.slice(0, 100) })
    await scrollTo(ROW_H * 100 - VIEWPORT_H)
    const restore = within(rows()[94]).getByRole('button', { name: /복원$/ })
    act(() => restore.focus())
    update({ items })
    expect(windowMarks()).not.toBeNull()
    expect(document.activeElement).toBe(restore)
  })

  // 행마다 같은 단추라 낭독기가 어느 항목인지 읽게 항목 이름이 접근 이름에 들어간다.
  test('복원·영구삭제는 접근 이름에 항목 이름이 있고, 누른 항목을 넘긴다', async () => {
    const { props } = renderList()
    await scrollTo(ROW_H * 500)
    const row = within(rowAt(501)!)
    fireEvent.click(row.getByRole('button', { name: '항목-501 복원' }))
    fireEvent.click(row.getByRole('button', { name: '항목-501 영구삭제' }))
    expect(props.onRestore).toHaveBeenCalledExactlyOnceWith(props.items[500])
    expect(props.onPurge).toHaveBeenCalledExactlyOnceWith(props.items[500])
  })

  test('보기 권한이면 단추가 없다', () => {
    renderList({ canEdit: false })
    expect(rows().length).toBeGreaterThan(0)
    expect(screen.queryAllByRole('button')).toHaveLength(0)
  })

  test('보관 공간이면 단추를 보이되 막는다', () => {
    renderList({ readOnly: true })
    const buttons = screen.getAllByRole('button')
    expect(buttons).toHaveLength(rows().length * 2)
    for (const button of buttons) expect(button).toBeDisabled()
  })

  test('같은 props 로 부모가 다시 그려도 행을 다시 그리지 않는다', () => {
    const { update } = renderList()
    const before = dateFormats.count
    expect(before).toBeGreaterThan(0)
    update()
    expect(screen.getByTestId('zone')).toHaveAttribute('data-tick', '1')
    expect(dateFormats.count).toBe(before)
  })

  test('비어 있으면 안내를 보인다', () => {
    renderList({ items: [] })
    expect(screen.getByText('휴지통이 비어 있습니다')).toBeInTheDocument()
  })
})
