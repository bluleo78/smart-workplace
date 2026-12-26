// 홈 편집 모드 위젯 카드·컨트롤의 호버 툴팁 동작 테스트(WP-3133).
import { screen } from '@testing-library/react'
import { http, HttpResponse } from 'msw'
import { describe, expect, it, vi } from 'vitest'

import { renderScreen } from '@/test/renderScreen'

import { allCatalogWidgets } from '../widgets/catalogRegistry'
import { EditableWidgetCard } from './EditableWidgetCard'
import { entryTitle, type ResolvedEntry } from './resolvedEntry'

function makeCatalogEntry(overrides?: { hidden?: boolean; chromeless?: boolean; label?: string | null }): ResolvedEntry {
  const def = allCatalogWidgets().find((w) => w.type === 'issue_list')!
  return {
    kind: 'catalog',
    def,
    cfg: {
      id: 'w-1',
      type: def.type,
      count: 0,
      hidden: overrides?.hidden ?? false,
      chromeless: overrides?.chromeless ?? false,
      label: overrides?.label ?? null,
      params: { assignee: 'me' },
    },
  }
}

function renderCard(entry: ResolvedEntry, opts?: { upRef?: (el: HTMLButtonElement | null) => void; downRef?: (el: HTMLButtonElement | null) => void }) {
  return renderScreen(
    <EditableWidgetCard
      entry={entry}
      body={<div>본문</div>}
      index={1}
      total={3}
      onMove={vi.fn()}
      onToggleHidden={vi.fn()}
      onToggleChromeless={vi.fn()}
      onCount={vi.fn()}
      onApplyCatalogConfig={vi.fn()}
      onRemove={vi.fn()}
      onSettingsPresenceChange={vi.fn()}
      cardRef={vi.fn()}
      upRef={opts?.upRef ?? vi.fn()}
      downRef={opts?.downRef ?? vi.fn()}
      highlighted={false}
    />,
    { handlers: [http.get('/api/v1/me/saved-views/accessible', () => HttpResponse.json([]))] },
  )
}

describe('WidgetEditControls & EditableWidgetCard 호버 툴팁', () => {
  it('upRef/downRef 가 HTMLButtonElement 로 연결된다', () => {
    let capturedUp: HTMLButtonElement | null = null
    let capturedDown: HTMLButtonElement | null = null
    const entry = makeCatalogEntry()

    renderCard(entry, {
      upRef: (el) => {
        capturedUp = el
      },
      downRef: (el) => {
        capturedDown = el
      },
    })

    expect(capturedUp).toBeInstanceOf(HTMLButtonElement)
    expect(capturedDown).toBeInstanceOf(HTMLButtonElement)
  })

  it.each([
    ['widget-move-up', '위로 이동'],
    ['widget-move-down', '아래로 이동'],
    ['widget-hide-toggle', '숨김'],
    ['widget-chromeless-toggle', '테두리·제목 숨김'],
    ['widget-settings', '설정'],
    ['widget-remove', '삭제'],
  ] as const)('편집 액션 버튼(%s)에 호버하면 aria-label 과 같은 툴팁이 뜬다', async (testId, prefix) => {
    const entry = makeCatalogEntry()
    const title = entryTitle(entry)
    const expectedLabel = `${prefix}: ${title}`
    const { user } = renderCard(entry)

    const btn = screen.getByTestId(testId)
    expect(btn).toHaveAttribute('aria-label', expectedLabel)
    await user.hover(btn)
    expect(await screen.findByRole('tooltip', { name: expectedLabel })).toBeInTheDocument()
  })

  it('hidden 이 켜지면 툴팁 문구가 「표시: …」로 바뀐다', async () => {
    const entry = makeCatalogEntry({ hidden: true })
    const title = entryTitle(entry)
    const { user } = renderCard(entry)

    await user.hover(screen.getByTestId('widget-hide-toggle'))
    expect(await screen.findByRole('tooltip', { name: `표시: ${title}` })).toBeInTheDocument()
  })

  it('chromeless 가 켜지면 툴팁 문구가 「테두리·제목 표시: …」로 바뀐다', async () => {
    const entry = makeCatalogEntry({ chromeless: true })
    const title = entryTitle(entry)
    const { user } = renderCard(entry)

    await user.hover(screen.getByTestId('widget-chromeless-toggle'))
    expect(await screen.findByRole('tooltip', { name: `테두리·제목 표시: ${title}` })).toBeInTheDocument()
  })

  it('설정 버튼에 호버하면 툴팁이 뜨고 클릭하면 설정 팝오버가 정상적으로 열린다', async () => {
    const entry = makeCatalogEntry()
    const title = entryTitle(entry)

    const { user } = renderCard(entry)

    const settingsBtn = screen.getByTestId('widget-settings')
    await user.hover(settingsBtn)
    expect(await screen.findByRole('tooltip', { name: `설정: ${title}` })).toBeInTheDocument()

    await user.click(settingsBtn)
    expect(await screen.findByTestId('widget-settings-popover')).toBeInTheDocument()
  })
})
