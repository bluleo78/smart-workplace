// @vitest-environment jsdom
// WP-3507: avoidHelp — 도움말 옆으로 비켜서는 대화상자. 여닫아도 Content 가 다시 붙지 않고(같은 DOM 노드), 도움말·「?」 조작으로 닫히지 않는다.
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { type ReactNode, useLayoutEffect, useRef, useState } from 'react'
import { flushSync } from 'react-dom'
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest'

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
const content = (name = '창') => inner(name).closest('[role="dialog"]') as HTMLElement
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

describe('avoidHelp — 흐린 막의 높이(WP-3538)', () => {
  const overlay = () => screen.getByTestId('ai-aware-dialog-overlay')
  const classes = () => overlay().className.split(' ')

  // 왼쪽 메뉴(AppRail)가 z-50 이라, 막이 z-[49] 면 메뉴만 밝게 남는다.
  it('처음부터 공존한 창의 막은 z-50 이고 창보다 앞에 그려진다 — 도움말을 여닫아도 그대로', async () => {
    const { rerender } = await setup()
    for (const open of [false, true, false]) {
      setHelp({ open })
      rerender()
      expect(classes()).toContain('z-50')
      expect(classes()).not.toContain('z-[49]')
      // 같은 z 는 문서 순서로 갈린다 — 막이 뒤에 오면 창을 덮는다.
      expect(overlay().compareDocumentPosition(content()) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    }
  })

  it('닫았다 다시 연 창도 처음부터 공존하면 z-50 이다', async () => {
    const { rerender } = await setup()
    rerender({ open: false })
    rerender({ open: true })
    expect(classes()).toContain('z-50')
  })

  // 서랍은 막(150ms)보다 늦게(300ms) 사라진다 — 그 사이 다시 열면 남은 Content 뒤에 새 막이 붙어, z-50 이면 창을 덮는다.
  it('닫히는 중(창만 남고 막은 사라짐)에 다시 연 창의 막은 z-[49] 다', async () => {
    // jsdom 은 애니메이션이 없어 바로 지워진다 — 창에만 닫힘 애니메이션 이름을 주어 Radix Presence 가 노드를 붙들게 한다.
    const real = window.getComputedStyle.bind(window)
    const spy = vi.spyOn(window, 'getComputedStyle').mockImplementation((el, pseudo) => {
      const style = real(el, pseudo)
      if (el.getAttribute('role') !== 'dialog') return style
      return new Proxy(style, {
        get: (target, key) => {
          if (key === 'animationName') return el.getAttribute('data-state') === 'closed' ? 'exit' : 'none'
          const value = Reflect.get(target, key, target)
          return typeof value === 'function' ? value.bind(target) : value
        },
      })
    })
    onTestFinished(() => spy.mockRestore())
    const { rerender } = await setup()
    const node = content()
    rerender({ open: false })
    await tick()
    expect(node.isConnected).toBe(true)
    expect(node).toHaveAttribute('data-state', 'closed')
    expect(screen.queryByTestId('ai-aware-dialog-overlay')).toBeNull()
    rerender({ open: true })
    await tick()
    expect(content()).toBe(node)
    // 새 막은 남아 있던 창보다 뒤에 붙는다.
    expect(node.compareDocumentPosition(overlay()) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    expect(classes()).toContain('z-[49]')
    expect(classes()).not.toContain('z-50')
  })

  it('열린 채 공존으로 바뀐 창의 막은 z-[49] 다', async () => {
    env.isMobile = true
    const { rerender } = await setup()
    env.isMobile = false
    setHelp({ open: true })
    rerender()
    expect(state().modal).toBe('false')
    expect(classes()).toContain('z-[49]')
    expect(classes()).not.toContain('z-50')
  })

  it('avoidHelp 없는 창의 막은 z-[49] 다', async () => {
    env.mode = 'side'
    await setup({ avoidHelp: false })
    expect(classes()).toContain('z-[49]')
    expect(classes()).not.toContain('z-50')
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
    expect(content().hasAttribute('data-beside-panels')).toBe(true)
    expect((document.getElementById('main') as HTMLElement).inert).toBe(true)
    expect((document.getElementById('help') as HTMLElement).inert).not.toBe(true)
    setHelp({ open: true })
    rerender()
    expect(content().hasAttribute('aria-modal')).toBe(false)
    expect(content().hasAttribute('data-beside-panels')).toBe(true)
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
    expect(content().hasAttribute('data-beside-panels')).toBe(false)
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

/** 채널 「파일」 서랍처럼, 공존 창 안의 단추로 뷰어(또 하나의 공존 창)를 열고 닫으면 걷어 낸다(WP-3538). */
function Stacked() {
  const [show, setShow] = useState(false)
  return (
    <Shell>
      <Aware name="바깥">
        <button type="button" onClick={() => setShow(true)}>
          미리 보기
        </button>
        {show && <Aware name="안쪽" onOpenChange={setShow} />}
      </Aware>
    </Shell>
  )
}

/** 겹친 창을 띄우고 안쪽 창까지 연 뒤 다시 그리는 함수를 돌려준다. */
async function openStacked() {
  const view = render(<Stacked />)
  await tick()
  const user = userEvent.setup()
  const opener = screen.getByRole('button', { name: '미리 보기' })
  await user.click(opener)
  await tick()
  return { user, opener, rerender: () => view.rerender(<Stacked />) }
}

describe('avoidHelp — 겹친 공존 창(WP-3538)', () => {
  it('공존 창 위에서 연 공존 창은 도움말을 열어도 다시 붙지 않는다', async () => {
    const { rerender } = await openStacked()
    // 도움말이 열리기 전부터 non-modal 이어야 여는 순간 Content 가 교체되지 않는다.
    expect(state('안쪽').modal).toBe('false')
    const outerNode = content('바깥')
    const innerNode = content('안쪽')
    setHelp({ open: true })
    // 안쪽 판정은 직전 커밋의 DOM 을 읽으므로 한 번 더 그려 뒤늦은 교체까지 본다.
    rerender()
    rerender()
    expect(content('안쪽')).toBe(innerNode)
    expect(innerNode.isConnected).toBe(true)
    expect(content('바깥')).toBe(outerNode)
    expect(outerNode.isConnected).toBe(true)
  })

  it('위에 공존 창이 있는 동안 덮인 창은 inert 이고 닫으면 풀린다', async () => {
    const { opener } = await openStacked()
    const outerNode = content('바깥')
    expect(outerNode.hasAttribute('inert')).toBe(true)
    expect(content('안쪽').hasAttribute('inert')).toBe(false)
    // jsdom 은 inert 를 적용하지 않는다 — 포커스를 돌려줄 때 이미 풀려 있어야 브라우저에서 focus() 가 먹는다.
    const inertAtFocus: boolean[] = []
    const focus = opener.focus.bind(opener)
    opener.focus = (options) => {
      inertAtFocus.push(outerNode.hasAttribute('inert'))
      focus(options)
    }
    fireEvent.keyDown(inner('안쪽'), { key: 'Escape' })
    await tick()
    expect(screen.queryByRole('textbox', { name: '안쪽 칸', hidden: true })).toBeNull()
    expect(outerNode.hasAttribute('inert')).toBe(false)
    // 바깥 창이 남아 있으므로 페이지 영역은 계속 막혀 있다 — 안쪽 창의 잠금만 풀린다.
    expect((document.getElementById('main') as HTMLElement).inert).toBe(true)
    expect(inertAtFocus).toEqual([false])
    expect(opener).toHaveFocus()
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

// WP-3538: 닫히는 공존 창은 그사이 열린 다른 대화상자(통합 검색 등)의 포커스를 가져가지 않는다.
describe('avoidHelp — 닫힘 복원과 다른 대화상자', () => {
  const other = () => screen.getByRole('textbox', { name: '다른 칸', hidden: true })

  /** 「페이지 단추」에 포커스를 둔 채 창을 열었다가, 다른 대화상자가 열려 있는 동안 닫는다. openerInOther 면 그 대화상자 안에서 열고, focusOther 가 거짓이면 포커스는 닫히는 창에 둔다. */
  async function closeWhileOtherOpen({ avoidHelp = true, openerInOther = false, focusOther = true } = {}) {
    const ui = (open: boolean) => (
      <Shell>
        <div role="dialog" aria-label="다른 창" data-state="open">
          <input aria-label="다른 칸" />
          <button type="button">안의 여는 단추</button>
        </div>
        <Aware open={open} avoidHelp={avoidHelp} />
      </Shell>
    )
    const view = render(ui(false))
    const opener = openerInOther ? screen.getByRole('button', { name: '안의 여는 단추' }) : pageButton()
    opener.focus()
    view.rerender(ui(true))
    await tick()
    expect(content()).toContainElement(document.activeElement as HTMLElement)
    if (focusOther) other().focus()
    view.rerender(ui(false))
    await tick()
    return { opener }
  }

  it('포커스가 다른 대화상자 안에 있으면 두고 간다', async () => {
    await closeWhileOtherOpen()
    expect(other()).toHaveFocus()
  })

  // 겹쳐 연 창(옆 AI 패널 + 창 둘)에서 미리 보기를 닫는 경우 — 형제 포털이라 열린 창이 모두 연 요소를 품지는 않는다.
  it('다른 대화상자가 열려 있어도 포커스가 그 안에 없으면 돌려준다', async () => {
    const { opener } = await closeWhileOtherOpen({ focusOther: false })
    expect(opener).toHaveFocus()
  })

  it('연 요소가 그 대화상자 안이면 돌려준다', async () => {
    const { opener } = await closeWhileOtherOpen({ openerInOther: true })
    expect(opener).toHaveFocus()
  })

  it('avoidHelp 없는 창은 다른 대화상자가 있어도 지금처럼 돌려준다', async () => {
    const { opener } = await closeWhileOtherOpen({ avoidHelp: false })
    expect(opener).toHaveFocus()
  })
})
