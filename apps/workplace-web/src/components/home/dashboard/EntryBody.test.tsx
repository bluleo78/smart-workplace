// EntryBody 메모 비교 회귀(WP-2929) — 편집 전환 때 entry 가 같은 값의 새 객체가 되어도 위젯 본문이 다시 그려지지 않는다.
// 본문이 받는 입력(count·params·헤딩 레벨·def)이 실제로 바뀔 때만 다시 그려지는지도 함께 지킨다.
import { render, screen } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import type { DashboardWidgetConfig } from '@/types/dashboard'

import type { CatalogWidget } from '../widgets/catalogRegistry'
import type { DashboardWidget } from '../widgets/registry'
import { EntryBody } from './EntryBody'
import type { ResolvedEntry } from './resolvedEntry'

// 렌더 횟수 카운터 — 시스템 본문(def.Component)과 카탈로그 본문(가짜 chatWidget) 각각.
const counters = vi.hoisted(() => ({ system: 0, catalog: 0 }))

// lazy 가 아닌 가짜 본문 — Suspense 가 바로 풀린다. 받은 params 를 JSON 텍스트로 그려 입력 전달을 확인한다.
// 실제 레지스트리처럼 매 조회에 같은 컴포넌트 참조를 돌려준다(새 함수면 다시 렌더가 아니라 다시 마운트가 된다).
const FakeCatalogBody = vi.hoisted(
  () =>
    function FakeCatalogBody({ params }: { params?: Record<string, unknown> }) {
      counters.catalog += 1
      return <div data-testid="catalog-body">{JSON.stringify(params ?? {})}</div>
    },
)

vi.mock('../widgets/chatWidgetRegistry', () => ({
  getChatWidget: () => FakeCatalogBody,
}))

/** 렌더마다 카운터를 올리고 count 를 텍스트로 그리는 가짜 시스템 위젯 정의. */
const systemDef = {
  type: 'my-tasks',
  title: '내 작업',
  Component: ({ count }: { count?: number }) => {
    counters.system += 1
    return <div data-testid="system-body">{count}</div>
  },
} as unknown as DashboardWidget

const catalogDef = { type: 'some-catalog', title: '카탈로그' } as unknown as CatalogWidget

function cfg(over: Partial<DashboardWidgetConfig> = {}): DashboardWidgetConfig {
  return { type: 'my-tasks', ...over } as DashboardWidgetConfig
}

function systemEntry(count: number): ResolvedEntry {
  return { kind: 'system', def: systemDef, cfg: cfg({ count }) }
}

function catalogEntry(params?: Record<string, unknown>): ResolvedEntry {
  return { kind: 'catalog', def: catalogDef, cfg: cfg({ type: 'some-catalog', params }) }
}

describe('EntryBody 메모 비교(WP-2929)', () => {
  beforeEach(() => {
    counters.system = 0
    counters.catalog = 0
  })

  it('같은 값의 새 entry 객체로 다시 그리면 시스템 본문이 다시 렌더되지 않는다', () => {
    const entry = systemEntry(5)
    const { rerender } = render(<EntryBody entry={entry} />)
    expect(counters.system).toBe(1)

    rerender(<EntryBody entry={{ ...entry, cfg: { ...entry.cfg } }} />)
    expect(counters.system).toBe(1)
  })

  it('count 가 바뀌면 시스템 본문이 새 count 로 다시 렌더된다', () => {
    const { rerender } = render(<EntryBody entry={systemEntry(5)} />)
    expect(screen.getByTestId('system-body').textContent).toBe('5')

    rerender(<EntryBody entry={systemEntry(3)} />)
    expect(counters.system).toBe(2)
    expect(screen.getByTestId('system-body').textContent).toBe('3')
  })

  it('카탈로그 params 참조가 바뀌면 다시 렌더되고, 같은 참조면 렌더되지 않는다', async () => {
    const params = { a: 1 }
    const entry = catalogEntry(params)
    const { rerender } = render(<EntryBody entry={entry} />)
    await screen.findByText('{"a":1}')
    const first = counters.catalog

    // cfg 만 얕은 복사 — params 는 같은 참조
    rerender(<EntryBody entry={{ ...entry, cfg: { ...entry.cfg } }} />)
    expect(counters.catalog).toBe(first)

    // 새 params 객체 — 다시 렌더
    rerender(<EntryBody entry={catalogEntry({ a: 2 })} />)
    expect(await screen.findByText('{"a":2}')).toBeTruthy()
    expect(counters.catalog).toBe(first + 1)
  })

  it('헤딩 레벨이 바뀌면 카탈로그 본문이 다시 렌더된다', async () => {
    const entry = catalogEntry({ a: 1 })
    const { rerender } = render(<EntryBody entry={entry} frameHeadingLevel={3} />)
    await screen.findByTestId('catalog-body')
    const first = counters.catalog

    rerender(<EntryBody entry={entry} frameHeadingLevel={2} />)
    expect(counters.catalog).toBe(first + 1)
  })
  it('헤딩 레벨을 주지 않은 것과 3 을 준 것은 같게 보아 다시 렌더하지 않는다', async () => {
    const entry = catalogEntry({ a: 1 })
    const { rerender } = render(<EntryBody entry={entry} />)
    await screen.findByTestId('catalog-body')
    const first = counters.catalog

    rerender(<EntryBody entry={entry} frameHeadingLevel={3} />)
    expect(counters.catalog).toBe(first)
  })

  it('위젯 정의(def)가 바뀌면 같은 count 여도 다시 렌더한다', () => {
    const { rerender } = render(<EntryBody entry={systemEntry(5)} />)
    const otherDef = { ...systemDef } as DashboardWidget
    rerender(<EntryBody entry={{ kind: 'system', def: otherDef, cfg: cfg({ count: 5 }) }} />)
    expect(counters.system).toBe(2)
  })
})
