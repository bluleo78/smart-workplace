// 창이 열린 채 상단 검색 (WP-3640) — preventDismissOnSearch 를 켠 창만 검색 중에도 남고, 보통 창은 검색·「?」를 누르면 닫힌다.
import { act, fireEvent, screen, waitFor } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import { HelpPanelProvider } from '@/components/help/HelpPanelContext'
import { HelpTrigger } from '@/components/help/HelpTrigger'
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@/components/ui/dialog'
import { Sheet, SheetContent, SheetDescription, SheetTitle } from '@/components/ui/sheet'
import { preventDismissOnSearch } from '@/lib/searchDismiss'
import { emptySearchHandlers } from '@/test/msw/searchHandlers'
import { renderScreen } from '@/test/renderScreen'

import { SearchTrigger } from './SearchTrigger'

// 「?」에 마우스가 오면 패널 본체를 미리 받는다 — 여기서는 패널을 그리지 않아 끊는다(HelpTrigger.test 와 같은 이유, WP-1530).
vi.mock('@/components/help/helpPanelLoader', () => ({ preloadHelpPanel: () => Promise.resolve() }))

beforeEach(() => localStorage.clear())

/** 상단 틀(TopCenterSlot)처럼 모달의 body 차단 밖(pointer-events-auto)에 둔 단추와 바깥 일반 요소, 그리고 창. */
function renderShell(window?: React.ReactNode) {
  return renderScreen(
    <HelpPanelProvider>
      <div style={{ pointerEvents: 'auto' }}>
        <SearchTrigger />
        <HelpTrigger />
        <button type="button">바깥 단추</button>
      </div>
      {window}
    </HelpPanelProvider>,
    { handlers: emptySearchHandlers() },
  )
}

const dialog = (onOpenChange: (open: boolean) => void, onInteractOutside?: (event: Event) => void) => (
  <Dialog open onOpenChange={onOpenChange}>
    <DialogContent data-testid="window" onInteractOutside={onInteractOutside}>
      <DialogTitle>창</DialogTitle>
      <DialogDescription>설명</DialogDescription>
    </DialogContent>
  </Dialog>
)

/** 검색 중에도 남기로 한 창(새 이슈 창처럼). */
const keptDialog = (onOpenChange: (open: boolean) => void) => dialog(onOpenChange, preventDismissOnSearch)

const sheet = (onOpenChange: (open: boolean) => void) => (
  <Sheet open onOpenChange={onOpenChange}>
    <SheetContent data-testid="window">
      <SheetTitle>시트</SheetTitle>
      <SheetDescription>설명</SheetDescription>
    </SheetContent>
  </Sheet>
)

/** Radix 는 바깥 누름 리스너를 다음 태스크에 건다 — 그 전에 누르면 닫히지 않는 것처럼 거짓 통과한다. */
const listenersReady = () => act(() => new Promise<void>((resolve) => setTimeout(resolve, 0)))

const helpButton = () => screen.getByTestId('help-toggle')

async function openPalette(user: ReturnType<typeof renderScreen>['user']) {
  await user.click(screen.getByTestId('global-search-toggle'))
  const input = await screen.findByTestId('global-search-input')
  await listenersReady()
  return input
}

const paletteGone = () => waitFor(() => expect(screen.queryByTestId('global-search')).not.toBeInTheDocument())

// 검색 결과로 화면이 바뀌어도 남으면 옮겨 간 곳에 저장하고, 도움말은 흐린 막 아래 열려 쓸 수 없다 — 그래서 보통 창은 닫힌다.
describe.each([
  ['Dialog', dialog],
  ['Sheet', sheet],
])('보통 %s 가 열린 채', (_name, window) => {
  it.each(['global-search-toggle', 'help-toggle'])('%s 를 누르면 닫는다', async (testId) => {
    const onOpenChange = vi.fn()
    const { user } = renderShell(window(onOpenChange))
    await listenersReady()
    await user.click(screen.getByTestId(testId))
    expect(onOpenChange).toHaveBeenCalledWith(false)
  })
})

describe('검색 중에도 남기로 한 창', () => {
  it('팔레트를 열고 안을 누른 뒤 Esc 를 누르면 팔레트만 닫힌다', async () => {
    const onOpenChange = vi.fn()
    const { user } = renderShell(keptDialog(onOpenChange))
    await listenersReady()
    const input = await openPalette(user)
    await user.click(input)
    await user.keyboard('{Escape}')
    await paletteGone()
    expect(onOpenChange).not.toHaveBeenCalled()
  })

  // 모달 창의 스크롤 잠금(react-remove-scroll)은 창 밖의 휠을 document 에서 막는다 — 창의 React 자식이 아닌 팔레트도 거기에 든다.
  it('팔레트 안의 휠은 막히지 않는다', async () => {
    const { user } = renderShell(keptDialog(vi.fn()))
    await listenersReady()
    const input = await openPalette(user)
    // false 면 누군가 preventDefault 한 것 — 브라우저에서는 결과 목록이 스크롤되지 않는다.
    expect(fireEvent.wheel(input, { deltaY: 100 })).toBe(true)
  })

  it('팔레트 딤을 누르면 팔레트만 닫힌다', async () => {
    const onOpenChange = vi.fn()
    const { user } = renderShell(keptDialog(onOpenChange))
    await listenersReady()
    await openPalette(user)
    const backdrop = document.querySelector<HTMLElement>('div[data-search-palette][aria-hidden]')!
    // 모달 창이 body 에 건 pointer-events:none 을 딤이 물려받으면 누름이 아래 창으로 빠진다.
    // jsdom 은 Tailwind 를 적용하지 않아 클래스로 확인하고, 누름은 pointer-events 검사를 거치지 않는 fireEvent 로 보낸다.
    expect(backdrop).toHaveClass('pointer-events-auto')
    fireEvent.pointerDown(backdrop)
    fireEvent.click(backdrop)
    await paletteGone()
    expect(onOpenChange).not.toHaveBeenCalled()
  })

  it('팔레트가 열린 채 「?」를 누르면 팔레트만 닫히고 창은 남는다', async () => {
    const onOpenChange = vi.fn()
    const { user } = renderShell(keptDialog(onOpenChange))
    await listenersReady()
    await openPalette(user)
    await user.click(helpButton())
    await paletteGone()
    expect(screen.getByTestId('window')).toBeInTheDocument()
    expect(onOpenChange).not.toHaveBeenCalled()
  })

  it('창 밖 일반 요소를 누르면 지금처럼 닫는다', async () => {
    const onOpenChange = vi.fn()
    const { user } = renderShell(keptDialog(onOpenChange))
    await listenersReady()
    await user.click(screen.getByText('바깥 단추'))
    expect(onOpenChange).toHaveBeenCalledWith(false)
  })
})

describe('창 없이 검색 팔레트만 열린 채', () => {
  it('「?」를 누르면 지금처럼 팔레트가 닫힌다', async () => {
    const { user } = renderShell()
    await openPalette(user)
    await user.click(helpButton())
    await paletteGone()
    expect(helpButton()).toHaveAttribute('aria-pressed', 'true')
  })
})
