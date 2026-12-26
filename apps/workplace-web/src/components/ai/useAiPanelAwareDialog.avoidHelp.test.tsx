// @vitest-environment jsdom
// WP-3507: avoidHelp — 도움말 옆으로 비켜서는 대화상자. 여닫아도 Content 가 다시 붙지 않고(같은 DOM 노드), 도움말·「?」 조작으로 닫히지 않는다.
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { type ReactNode, useLayoutEffect, useRef, useState } from 'react'
import { flushSync } from 'react-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { Dialog, DialogContent, DialogTitle } from '@/components/ui/dialog'

import { useAiPanelAwareDialog } from './useAiPanelAwareDialog'

// 테스트가 바꾼 뒤 다시 그려(rerender) 반영하는 바깥 상태 — 모바일 여부·AI 모드·도움말 컨텍스트 값.
const env = vi.hoisted(() => ({
  isMobile: false,
  mode: 'closed' as 'closed' | 'side' | 'fullscreen',
  help: null as null | {
    open: boolean
    searchActive: boolean
    setOpen: (open: boolean) => void
    clearSearch: () => void
  },
}))
vi.mock('@/hooks/useIsMobile', () => ({ useIsMobile: () => env.isMobile, getIsMobile: () => env.isMobile }))
vi.mock('@/components/ai/AIAssistantContext', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  useOptionalAssistant: () => ({ mode: env.mode, close: () => {} }),
}))
vi.mock('@/components/help/HelpPanelContext', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  useOptionalHelpPanel: () => env.help,
}))

const setOpen = vi.fn()
const clearSearch = vi.fn()

beforeEach(() => {
  env.isMobile = false
  env.mode = 'closed'
  env.help = { open: false, searchActive: false, setOpen, clearSearch }
  setOpen.mockClear()
  clearSearch.mockClear()
})
afterEach(cleanup)

/** 훅을 실제 Dialog 에 붙인 창. */
function Aware({
  name = '창',
  open = true,
  avoidHelp = true,
  onOpenChange,
  children,
}: {
  name?: string
  open?: boolean
  avoidHelp?: boolean
  onOpenChange?: (open: boolean) => void
  children?: ReactNode
}) {
  const aware = useAiPanelAwareDialog({ open, size: 'lightbox', avoidHelp })
  return (
    <Dialog open={open} modal={aware.modal} onOpenChange={onOpenChange}>
      {aware.overlay}
      <DialogContent {...aware.contentProps} className={aware.contentClassName} aria-describedby={undefined}>
        <DialogTitle>{name}</DialogTitle>
        <input aria-label={`${name} 칸`} />
        <output data-testid={`${name}-state`} data-modal={String(aware.modal)} data-covers={String(aware.covers)} />
        {children}
      </DialogContent>
    </Dialog>
  )
}

/**
 * HelpPanel 의 useReturnFocusOnClose 와 같은 시점을 재현한다 — 언마운트 정리 때 포커스가 안에 있었으면 마이크로태스크에서 「?」로 돌려준다.
 * 실제 HelpPanel 은 도움말 묶음·AI·조회 Provider 가 모두 필요해 이 훅 테스트에는 띄우지 않는다.
 */
function ReturningHelpBody() {
  const ref = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    const root = ref.current
    return () => {
      if (!root?.contains(document.activeElement)) return
      queueMicrotask(() => document.querySelector<HTMLElement>('[data-help-trigger]')?.focus())
    }
  }, [])
  return (
    <div ref={ref}>
      <button type="button">도움말 닫기</button>
    </div>
  )
}

/**
 * 누르면 사라지는 도움말 항목(목차·검색 결과·본문 링크) — 브라우저는 루트의 React 처리와 document 리스너 사이에 다시 그리므로
 * flushSync 로 같은 순서를 만든다(없으면 jsdom 에서는 dispatch 가 끝난 뒤에야 지워져 헛통과한다).
 */
function VanishingHelpItem() {
  const [shown, setShown] = useState(true)
  return shown ? (
    <button type="button" onClick={() => flushSync(() => setShown(false))}>
      사라지는 항목
    </button>
  ) : null
}

/** 앱 셸 흉내 — 본문, 「?」, 도킹 칸의 도움말, 떠 있는 창 칸(페이지 영역 밖 형제). */
function Shell({ children }: { children: ReactNode }) {
  return (
    <>
      <div data-ai-page-root="">
        <main id="main">
          <button type="button">페이지 단추</button>
        </main>
        <div data-ai-chip="">
          <button type="button" data-help-trigger="">
            ?
          </button>
        </div>
        <div data-ai-dock="">
          <aside id="help" data-help-panel="">
            <input aria-label="도움말 검색" />
            <VanishingHelpItem />
            {env.help?.open && <ReturningHelpBody />}
          </aside>
        </div>
        {children}
      </div>
      <div id="floating" data-shell-floating="" />
    </>
  )
}

type AwareProps = Parameters<typeof Aware>[0]

/** 창을 띄우고, env 를 바꾼 뒤 다시 그리는 함수를 돌려준다. */
async function setup(props: AwareProps = {}) {
  const onOpenChange = vi.fn()
  const ui = (extra: AwareProps = {}) => (
    <Shell>
      <Aware onOpenChange={onOpenChange} {...props} {...extra} />
    </Shell>
  )
  const view = render(ui())
  // Radix 는 바깥 pointerdown 리스너를 한 틱 뒤에 붙인다 — 기다리지 않으면 「안 닫힌다」가 헛통과한다.
  await tick()
  return { onOpenChange, rerender: (extra?: AwareProps) => view.rerender(ui(extra)) }
}

const tick = () => new Promise((resolve) => setTimeout(resolve, 0))
const frame = () => new Promise((resolve) => requestAnimationFrame(() => resolve(undefined)))
const state = (name = '창') => screen.getByTestId(`${name}-state`).dataset
const inner = (name = '창') => screen.getByRole('textbox', { name: `${name} 칸`, hidden: true })
const content = () => inner().closest('[role="dialog"]') as HTMLElement
const helpInput = () => screen.getByRole('textbox', { name: '도움말 검색', hidden: true })
const pageButton = () => screen.getByRole('button', { name: '페이지 단추', hidden: true })
const setHelp = (patch: Partial<NonNullable<typeof env.help>>) => {
  env.help = { ...env.help!, ...patch }
}

describe('avoidHelp — 다시 붙지 않는다', () => {
  it('도움말을 여닫아도 창 안 요소가 같은 DOM 노드다', async () => {
    const { rerender } = await setup()
    const node = inner()
    for (const open of [true, false]) {
      setHelp({ open })
      rerender()
      expect(inner()).toBe(node)
    }
  })

  it('AI 옆 패널을 여닫아도 같은 노드다', async () => {
    const { rerender } = await setup()
    const node = inner()
    for (const mode of ['side', 'closed'] as const) {
      env.mode = mode
      rerender()
      expect(inner()).toBe(node)
    }
  })

  it('데스크톱에서 연 뒤 모바일 폭이 되어도 non-modal 로 남고 노드가 같다', async () => {
    const { rerender } = await setup()
    const node = inner()
    env.isMobile = true
    rerender()
    expect(state().modal).toBe('false')
    expect(inner()).toBe(node)
  })
})

describe('avoidHelp — 닫힘과 Esc', () => {
  it('「?」·도움말 입력 칸을 눌러도 닫히지 않고, 페이지 단추를 누르면 닫힌다', async () => {
    setHelp({ open: true })
    const { onOpenChange } = await setup()
    const user = userEvent.setup()
    await user.click(screen.getByRole('button', { name: '?', hidden: true }))
    await user.click(helpInput())
    expect(onOpenChange).not.toHaveBeenCalled()
    fireEvent.pointerDown(pageButton())
    expect(onOpenChange).toHaveBeenCalledWith(false)
  })

  // 터치는 Radix 가 바깥 판정을 click 까지 미룬다 — 그 사이 누른 항목이 지워지면 판정 시점의 대상은 패널 밖에 떨어져 있다.
  it('터치로 누르면 사라지는 도움말 항목을 눌러도 닫히지 않는다', async () => {
    setHelp({ open: true })
    const { onOpenChange } = await setup()
    const item = screen.getByRole('button', { name: '사라지는 항목', hidden: true })
    fireEvent.pointerDown(item, { pointerType: 'touch' })
    fireEvent.click(item)
    expect(item.isConnected).toBe(false)
    expect(onOpenChange).not.toHaveBeenCalled()
  })

  it('터치로 페이지를 누르면 click 에서 닫힌다', async () => {
    setHelp({ open: true })
    const { onOpenChange } = await setup()
    fireEvent.pointerDown(pageButton(), { pointerType: 'touch' })
    // pointerdown 에서는 아직 — 터치 경로(click 까지 미룸)를 타고 있다는 확인이기도 하다.
    expect(onOpenChange).not.toHaveBeenCalled()
    fireEvent.click(pageButton())
    expect(onOpenChange).toHaveBeenCalledWith(false)
  })

  it('포커스가 페이지로 옮겨 가는 것만으로는 닫히지 않는다', async () => {
    const { onOpenChange } = await setup()
    pageButton().focus()
    expect(onOpenChange).not.toHaveBeenCalled()
  })

  it.each([
    { name: '검색어 있음', searchActive: true, isComposing: false, cleared: 1, closed: 0 },
    { name: '검색어 없음', searchActive: false, isComposing: false, cleared: 0, closed: 1 },
    { name: '조합 중', searchActive: false, isComposing: true, cleared: 0, closed: 0 },
  ])('도움말에서 Esc($name) — 창은 두고 도움말만 처리한다', async ({ searchActive, isComposing, cleared, closed }) => {
    setHelp({ open: true, searchActive })
    const { onOpenChange } = await setup()
    helpInput().focus()
    fireEvent.keyDown(helpInput(), { key: 'Escape', isComposing })
    expect(clearSearch).toHaveBeenCalledTimes(cleared)
    expect(setOpen).toHaveBeenCalledTimes(closed)
    if (closed) expect(setOpen).toHaveBeenCalledWith(false)
    expect(onOpenChange).not.toHaveBeenCalled()
  })

  it('창 안에서 Esc — 창만 닫고 도움말은 그대로다', async () => {
    setHelp({ open: true })
    const { onOpenChange } = await setup()
    fireEvent.keyDown(inner(), { key: 'Escape' })
    expect(onOpenChange).toHaveBeenCalledWith(false)
    expect(setOpen).not.toHaveBeenCalled()
  })
})

describe('avoidHelp — 덮음과 막기', () => {
  it('도움말이 닫혀 있으면 aria-modal·covers, 열리면 속성이 없고 도킹 칸을 비킨다', async () => {
    const { rerender } = await setup()
    expect(content().getAttribute('aria-modal')).toBe('true')
    expect(state().covers).toBe('true')
    expect((document.getElementById('main') as HTMLElement).inert).toBe(true)
    expect((document.getElementById('help') as HTMLElement).inert).not.toBe(true)
    setHelp({ open: true })
    rerender()
    expect(content().hasAttribute('aria-modal')).toBe(false)
    expect(state().covers).toBe('false')
    expect(content().className).toContain('var(--right-dock-width)')
  })

  it('열려 있는 동안 셸 밖에 떠 있는 창을 막는다 — 도움말을 여닫거나 모바일 폭이 되어도 그대로, 닫으면 푼다', async () => {
    const { rerender } = await setup()
    const floating = document.getElementById('floating') as HTMLElement
    expect(floating.inert).toBe(true)
    setHelp({ open: true })
    rerender()
    expect(floating.inert).toBe(true)
    env.isMobile = true
    rerender()
    expect(floating.inert).toBe(true)
    rerender({ open: false })
    expect(floating.inert).toBe(false)
  })

  it.each([
    { name: 'avoidHelp 없음', arrange: () => {}, avoidHelp: false },
    { name: 'Provider 없음', arrange: () => (env.help = null), avoidHelp: true },
    { name: '모바일', arrange: () => (env.isMobile = true), avoidHelp: true },
  ])('$name — 기존처럼 modal 이다', async ({ arrange, avoidHelp }) => {
    arrange()
    await setup({ avoidHelp })
    expect(state().modal).toBe('true')
    expect(state().covers).toBe('true')
    expect(content().getAttribute('aria-modal')).toBe('true')
  })

  it('모달 대화상자 안에서 열리면 도움말이 열려 있어도 modal 이다', async () => {
    setHelp({ open: true })
    function Host() {
      const [show, setShow] = useState(false)
      return (
        <Aware name="바깥" avoidHelp={false}>
          <button type="button" onClick={() => setShow(true)}>
            미리 보기
          </button>
          {show && <Aware />}
        </Aware>
      )
    }
    render(<Host />)
    fireEvent.click(screen.getByRole('button', { name: '미리 보기' }))
    expect(state().modal).toBe('true')
  })

  it('모바일에서 연 창은 데스크톱 폭에서 도움말이 열리면 비켜선다', async () => {
    env.isMobile = true
    const { rerender } = await setup()
    env.isMobile = false
    rerender()
    expect(state().modal).toBe('true')
    setHelp({ open: true })
    rerender()
    expect(state().modal).toBe('false')
    // Content 가 한 번 교체된 뒤에도 도움말은 막히지 않고, body 로 떨어진 포커스는 새 창이 받는다.
    expect((document.getElementById('help') as HTMLElement).inert).not.toBe(true)
    await frame()
    expect(document.activeElement).toBe(content())
  })

  it('닫았다 다시 열면 공존 여부를 새로 정한다', async () => {
    env.isMobile = true
    const { rerender } = await setup()
    rerender({ open: false })
    env.isMobile = false
    rerender({ open: true })
    expect(state().modal).toBe('false')
  })

  it('avoidHelp 없는 non-modal 바깥 창 안에 켠 창 — 도움말을 눌러도 둘 다 열려 있다', async () => {
    env.mode = 'side'
    setHelp({ open: true })
    const outer = vi.fn()
    const nested = vi.fn()
    render(
      <Shell>
        <Aware name="바깥" avoidHelp={false} onOpenChange={outer}>
          <Aware onOpenChange={nested} />
        </Aware>
      </Shell>,
    )
    await tick()
    expect((document.getElementById('help') as HTMLElement).inert).not.toBe(true)
    const user = userEvent.setup()
    await user.click(helpInput())
    await user.click(screen.getByRole('button', { name: '?', hidden: true }))
    expect(outer).not.toHaveBeenCalled()
    expect(nested).not.toHaveBeenCalled()
  })
})

describe('avoidHelp — 포커스 복귀', () => {
  it('도움말이 닫히며 포커스가 body 로 떨어지면 다음 프레임에 창이 받는다', async () => {
    setHelp({ open: true })
    const { rerender } = await setup()
    ;(document.activeElement as HTMLElement).blur()
    expect(document.activeElement).toBe(document.body)
    setHelp({ open: false })
    rerender()
    await frame()
    expect(document.activeElement).toBe(content())
  })

  // 파일을 넘기면 포커스를 쥔 옛 파일의 요소가 사라진다 — 되찾지 않으면 다음 ←/→ 가 듣지 않는다.
  it('패널이 바뀌지 않아도 포커스를 쥔 창 안 요소가 사라지면 창이 받는다', async () => {
    const { rerender } = render(<Shell><Aware><button type="button" key="a">첫 파일</button></Aware></Shell>)
    screen.getByRole('button', { name: '첫 파일' }).focus()
    rerender(<Shell><Aware><button type="button" key="b">둘째 파일</button></Aware></Shell>)
    await waitFor(() => expect(screen.getByRole('dialog')).toHaveFocus())
  })

  it('창 안 요소가 사라져도 도움말에 있는 포커스는 두고 간다', async () => {
    env.help!.open = true
    const { rerender } = render(<Shell><Aware><button type="button" key="a">첫 파일</button></Aware></Shell>)
    const search = screen.getByLabelText('도움말 검색')
    search.focus()
    rerender(<Shell><Aware><button type="button" key="b">둘째 파일</button></Aware></Shell>)
    await screen.findByRole('button', { name: '둘째 파일' })
    await Promise.resolve()
    expect(search).toHaveFocus()
  })

  it('도움말 안에서 닫아 포커스가 「?」로 돌아가도 창이 받는다', async () => {
    setHelp({ open: true })
    const { rerender } = await setup()
    screen.getByRole('button', { name: '도움말 닫기', hidden: true }).focus()
    setHelp({ open: false })
    rerender()
    expect(document.activeElement).toBe(document.body)
    await Promise.resolve()
    expect(document.activeElement).toBe(screen.getByRole('button', { name: '?', hidden: true }))
    await frame()
    expect(document.activeElement).toBe(content())
  })

  it('도움말을 열거나 AI 모드만 바뀔 때는 「?」의 포커스를 뺏지 않는다', async () => {
    const { rerender } = await setup()
    const trigger = screen.getByRole('button', { name: '?', hidden: true })
    trigger.focus()
    setHelp({ open: true })
    rerender()
    await frame()
    expect(document.activeElement).toBe(trigger)
    env.mode = 'side'
    rerender()
    await frame()
    expect(document.activeElement).toBe(trigger)
  })

  it('포커스가 다른 요소에 있으면 그대로 둔다', async () => {
    setHelp({ open: true })
    const { rerender } = await setup()
    helpInput().focus()
    setHelp({ open: false })
    rerender()
    await frame()
    expect(document.activeElement).toBe(helpInput())
  })
})
