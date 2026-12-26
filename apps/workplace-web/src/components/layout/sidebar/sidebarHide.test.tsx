// 앱 왼쪽 메뉴 숨기기·잠깐 열기(WP-3398) — 두 모듈 레이아웃을 실제로 띄워 상태·저장·초점·닫힘 규칙을 판정한다.
// 실제 폭·겹침·눌림(기하)은 E2E(@layout)가 본다. jsdom 엔 Tailwind 가 없어 숨김·겹침은 틀의 클래스와 data-mode 로 본다.
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react'
import { http, HttpResponse } from 'msw'
import { Profiler, type ReactNode, useState } from 'react'
import { Link, Route, Routes, useNavigate } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { AIAssistantProvider, useAssistant } from '@/components/ai/AIAssistantContext'
import { IssueModuleLayout } from '@/components/issue/IssueModuleLayout'
import { Page } from '@/components/layout/Page'
import { ResizableSidebar } from '@/components/layout/ResizableSidebar'
import { MobileSidebarSheet } from '@/components/mobile/MobileSidebarSheet'
import { useCloseSheetAfterMenu } from '@/components/mobile/MobileSidebarSheetContext'
import { ResponsiveModuleLayout } from '@/components/mobile/ResponsiveModuleLayout'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '@/components/overlay/dropdown-menu'
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@/components/ui/dialog'
import { WikiSidebar } from '@/components/wiki/WikiSidebar'
import { settleHistory } from '@/test/history'
import { projectFavoriteHandlers } from '@/test/kits/projects/projectFavorites'
import { renderScreen } from '@/test/renderScreen'

import { useCloseSidebarPeek, useSidebarAttention } from './sidebarContext'
import { SidebarOpenerScope } from './SidebarOpenButton'
import { SidebarTitle } from './SidebarTitle'

// 한 파일에서 데스크톱·모바일을 오가려고 폭 판정만 가변 값으로 대신한다.
const mobile = vi.hoisted(() => ({ value: false }))
vi.mock('@/hooks/useIsMobile', () => ({ useIsMobile: () => mobile.value, getIsMobile: () => mobile.value }))

/** 메뉴 대역 — 실제 메뉴가 갖는 항목 종류(링크·이동 버튼·닫는 버튼·토글·⋯ 메뉴·대화상자)를 모두 둔다. */
function Menu({ attention = false }: { attention?: boolean }) {
  const navigate = useNavigate()
  const [dialog, setDialog] = useState(false)
  const [expanded, setExpanded] = useState(false)
  useSidebarAttention(attention)
  return (
    <aside aria-label="메뉴">
      <SidebarTitle icon={<svg />}>앱</SidebarTitle>
      <input aria-label="메뉴 입력" />
      <Link to="/app/b">B 로</Link>
      <Link to="/app/loading">불러오는 화면으로</Link>
      <button type="button" onClick={() => navigate('/app/b')}>B 로 이동</button>
      <button type="button" onClick={() => navigate('/app/b', { state: { keepSidebarPeek: true } })}>공간 고르기</button>
      <button type="button" data-sheet-dismiss>거르기</button>
      <input type="checkbox" aria-label="표시" />
      <button type="button" aria-expanded={expanded} onClick={() => setExpanded(!expanded)}>펼치기</button>
      <DropdownMenu>
        <DropdownMenuTrigger>더 보기</DropdownMenuTrigger>
        <DropdownMenuContent>
          <DropdownMenuItem onSelect={(e) => e.preventDefault()}>이름 바꾸기</DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
      <button type="button" onClick={() => setDialog(true)}>대화상자 열기</button>
      <Dialog open={dialog} onOpenChange={setDialog}>
        <DialogContent>
          <DialogTitle>메뉴 대화상자</DialogTitle>
          <DialogDescription>설명</DialogDescription>
          <button type="button">대화상자 안</button>
        </DialogContent>
      </Dialog>
    </aside>
  )
}

/** 화면 A — 헤더와 바깥 입력칸. */
const PageA = () => (
  <Page>
    <Page.Header title="화면 A" icon={<i data-testid="icon" />} leading={<b data-testid="leading" />} />
    <input aria-label="본문 입력" />
    <p>본문 글</p>
    <iframe title="본문 프레임" />
    <button type="button" onPointerDown={(e) => e.stopPropagation()} onClick={(e) => e.stopPropagation()}>행 더보기</button>
  </Page>
)
const PageB = () => (
  <Page>
    <Page.Header title="화면 B" />
  </Page>
)

/** 앱 하나의 라우트 — 레이아웃 종류만 바꿔 같은 판정을 돌린다. */
const LAYOUTS = {
  ResponsiveModuleLayout: (menu: ReactNode, routes: ReactNode, widthKey: string) => (
    <Routes>
      <Route element={<ResponsiveModuleLayout sidebar={menu} widthKey={widthKey} rootPath="/app" title="노트" />}>{routes}</Route>
    </Routes>
  ),
  MobileSidebarSheet: (menu: ReactNode, routes: ReactNode, widthKey: string) => (
    <div>
      <MobileSidebarSheet title="노트" sidebar={menu} widthKey={widthKey}>
        <Routes>{routes}</Routes>
      </MobileSidebarSheet>
    </div>
  ),
}
type LayoutName = keyof typeof LAYOUTS

/** 헤더 없이 시작해 뒤늦게 헤더를 띄우는 화면 — Suspense·조회 대기가 끝나는 순간을 대신한다. */
function LoadingPage() {
  const [ready, setReady] = useState(false)
  return ready ? <PageB /> : <button type="button" onClick={() => setReady(true)}>불러오는 중</button>
}
/** 불러오기를 끝낸다 — fireEvent.click 은 초점을 옮기지 않아 초점 판정에 끼지 않는다. */
const finishLoading = () => fireEvent.click(screen.getByText('불러오는 중'))

function renderApp({ layout = 'ResponsiveModuleLayout' as LayoutName, path = '/app/a', widthKey = 'wiki', menu = <Menu /> } = {}) {
  const routes = (
    <>
      <Route path="/app/a" element={<PageA />} />
      <Route path="/app/b" element={<PageB />} />
      <Route path="/app/loading" element={<LoadingPage />} />
      <Route path="/app/error" element={<p>없는 화면</p>} />
      <Route
        path="/app/nested"
        element={
          <Page>
            <Page.Header title="바깥" />
            <SidebarOpenerScope>
              <Page.Header title="안쪽" />
            </SidebarOpenerScope>
          </Page>
        }
      />
    </>
  )
  return renderScreen(LAYOUTS[layout](menu, routes, widthKey), { path })
}

const frame = () => screen.getByTestId('sidebar-frame')
const opener = () => screen.getByTestId('sidebar-open')
const mode = () => frame().dataset.mode
const stored = (key = 'wiki') => localStorage.getItem(`sidebar-collapsed:${key}`)
/** 숨긴 채 시작한다. */
const startHidden = (key = 'wiki') => localStorage.setItem(`sidebar-collapsed:${key}`, '1')
/** 숨긴 채 띄우고 잠깐 연다. */
async function renderPeek(options?: Parameters<typeof renderApp>[0]) {
  startHidden(options?.widthKey)
  const view = renderApp(options)
  await view.user.click(opener())
  expect(mode()).toBe('peek')
  return view
}
const pressBackslash = (init: KeyboardEventInit, target: Element | Window = window) => fireEvent.keyDown(target, { key: '\\', ...init })

beforeEach(() => {
  mobile.value = false
  localStorage.clear()
})
afterEach(() => {
  localStorage.clear()
  vi.restoreAllMocks()
})

describe.each(Object.keys(LAYOUTS) as LayoutName[])('숨기기와 잠깐 열기 — %s', (layout) => {
  it('접으면 메뉴가 숨고 저장되며 초점이 여는 버튼으로 간다. 다시 마운트해도 숨긴 채고 다른 앱은 그대로다', async () => {
    const { user, unmount } = renderApp({ layout })
    expect(mode()).toBe('pinned')
    await user.click(screen.getByTestId('sidebar-collapse'))
    expect(mode()).toBe('hidden')
    expect(frame().style.width).toBe('0px')
    expect(frame()).toHaveClass('[&>aside]:hidden')
    expect(opener()).toHaveFocus()
    expect(stored()).toBe('1')
    unmount()

    const again = renderApp({ layout })
    expect(mode()).toBe('hidden')
    again.unmount()
    renderApp({ layout, widthKey: 'other' })
    expect(mode()).toBe('pinned')
  })

  it('잠깐 열면 메뉴에 초점이 가고, 저장하지 않으며, 손잡이가 없고 본문 폭을 밀지 않는다', async () => {
    localStorage.setItem('sidebar-width:wiki', '300')
    await renderPeek({ layout })
    expect(frame()).toHaveFocus()
    // 초점을 받는 틀이 무엇인지 화면 낭독기가 읽는다.
    expect(screen.getByRole('group', { name: '노트 메뉴' })).toBe(frame())
    expect(opener()).toHaveAttribute('aria-expanded', 'true')
    expect(stored()).toBe('1')
    expect(screen.queryByTestId('sidebar-resize-handle')).toBeNull()
    expect(frame().style.width).toBe('0px')
    expect(frame().style.getPropertyValue('--sidebar-peek-width')).toBe('300px')
    expect(frame()).toHaveClass('z-[46]', '[&>aside]:absolute', '[&>aside]:bg-sidebar')
    expect(frame()).not.toHaveClass('[&>aside]:hidden')
  })

  it('고정·숨김·잠깐 열기를 오가도 메뉴와 본문은 같은 DOM 이고 적어 둔 값이 남는다', async () => {
    const { user } = renderApp({ layout })
    const input = screen.getByLabelText<HTMLInputElement>('메뉴 입력')
    const bodyInput = screen.getByLabelText<HTMLInputElement>('본문 입력')
    await user.type(input, '적은 글')
    await user.click(screen.getByTestId('sidebar-collapse'))
    expect(screen.getByLabelText('메뉴 입력')).toBe(input)
    await user.click(opener())
    expect(screen.getByLabelText('메뉴 입력')).toBe(input)
    expect(input.value).toBe('적은 글')
    expect(screen.getByLabelText('본문 입력')).toBe(bodyInput)
  })

  it('고정하면 저장값이 지워지고, 같은 버튼이 접기로 바뀌어 초점을 지킨다', async () => {
    const { user } = await renderPeek({ layout })
    const pin = screen.getByTestId('sidebar-pin')
    await user.click(pin)
    expect(mode()).toBe('pinned')
    expect(stored()).toBeNull()
    expect(screen.getByTestId('sidebar-collapse')).toBe(pin)
    expect(pin).toHaveFocus()
    expect(screen.queryByTestId('sidebar-open')).toBeNull()
    expect(screen.getByTestId('sidebar-resize-handle')).toBeInTheDocument()
  })

  it('모바일에는 여는·접기 버튼도 안전망도 없고, 경계를 넘어도 본문이 다시 마운트되지 않는다', async () => {
    startHidden()
    const tree = () => LAYOUTS[layout](<Menu />, <Route path="/app/a" element={<PageA />} />, 'wiki')
    // 공급자를 유지한 채 다시 그리려고 상태를 가진 껍데기로 감싼다. 모바일 상세 바의 ✦ 가 AI 비서 문맥을 쓴다.
    function Shell() {
      const [, tick] = useState(0)
      return (
        <AIAssistantProvider hotkeysEnabled={false}>
          <button type="button" onClick={() => tick((n) => n + 1)}>다시 그리기</button>
          {tree()}
        </AIAssistantProvider>
      )
    }
    renderScreen(<Shell />, { path: '/app/a' })
    const rerender = () => fireEvent.click(screen.getByText('다시 그리기'))
    const input = screen.getByLabelText('본문 입력')
    expect(opener()).toBeInTheDocument()
    mobile.value = true
    rerender()
    for (const id of ['sidebar-open', 'sidebar-collapse', 'sidebar-pin', 'sidebar-open-fallback']) expect(screen.queryByTestId(id)).toBeNull()
    expect(screen.getByLabelText('본문 입력')).toBe(input)
    mobile.value = false
    rerender()
    expect(mode()).toBe('hidden')
    expect(screen.getByLabelText('본문 입력')).toBe(input)
  })

  it('본문에 헤더가 없으면 안전망 줄의 버튼 하나, 헤더가 생기면 헤더의 버튼 하나다', () => {
    startHidden()
    renderApp({ layout, path: '/app/loading' })
    expect(within(screen.getByTestId('sidebar-open-fallback')).getByTestId('sidebar-open')).toBeInTheDocument()
    finishLoading()
    expect(screen.queryByTestId('sidebar-open-fallback')).toBeNull()
    expect(within(screen.getByTestId('page-header')).getByTestId('sidebar-open')).toBeInTheDocument()
    expect(screen.getAllByTestId('sidebar-open')).toHaveLength(1)
  })
})

describe('잠깐 연 메뉴가 닫히는 경우', () => {
  it('링크를 누르면 닫히고, 바뀐 화면의 여는 버튼이 초점을 갖는다', async () => {
    const { user, location } = await renderPeek()
    await user.click(screen.getByRole('link', { name: 'B 로' }))
    await screen.findByText('화면 B')
    expect(location()).toBe('/app/b')
    expect(mode()).toBe('hidden')
    expect(opener()).toHaveFocus()
    expect(stored()).toBe('1')
  })

  it('헤더가 아직 없는 화면으로 가면 안전망 버튼이, 헤더가 뜨면 그 버튼이 초점을 이어받는다', async () => {
    const { user } = await renderPeek()
    await user.click(screen.getByRole('link', { name: '불러오는 화면으로' }))
    await screen.findByText('불러오는 중')
    expect(within(screen.getByTestId('sidebar-open-fallback')).getByTestId('sidebar-open')).toHaveFocus()
    finishLoading()
    expect(within(screen.getByTestId('page-header')).getByTestId('sidebar-open')).toHaveFocus()
  })

  it('data-sheet-dismiss 버튼을 누르면 닫힌다', async () => {
    const { user } = await renderPeek()
    await user.click(screen.getByRole('button', { name: '거르기' }))
    expect(mode()).toBe('hidden')
    expect(opener()).toHaveFocus()
  })

  it('링크가 아닌 이동(pathname 변경)도 닫는다', async () => {
    const { user } = await renderPeek()
    await user.click(screen.getByRole('button', { name: 'B 로 이동' }))
    await screen.findByText('화면 B')
    expect(mode()).toBe('hidden')
    expect(opener()).toHaveFocus()
  })

  it('Esc 로 닫히고, 그 Esc 는 본문의 Esc 처리까지 가지 않는다', async () => {
    const onDocument = vi.fn()
    const onWindow = vi.fn()
    document.addEventListener('keydown', onDocument)
    window.addEventListener('keydown', onWindow)
    const { user } = await renderPeek()
    await user.keyboard('{Escape}')
    expect(mode()).toBe('hidden')
    expect(opener()).toHaveFocus()
    expect(onDocument).not.toHaveBeenCalled()
    expect(onWindow).not.toHaveBeenCalled()
    // 닫힌 뒤의 Esc 는 본문 몫이다.
    await user.keyboard('{Escape}')
    expect(onWindow).toHaveBeenCalledTimes(1)
    document.removeEventListener('keydown', onDocument)
    window.removeEventListener('keydown', onWindow)
  })

  it('바깥의 초점 없는 자리를 누르면 닫히고 초점은 여는 버튼으로 간다', async () => {
    const { user } = await renderPeek()
    await user.click(screen.getByText('본문 글'))
    expect(mode()).toBe('hidden')
    expect(opener()).toHaveFocus()
  })

  it('바깥 입력칸을 눌러 닫으면 그 입력칸이 초점을 갖는다', async () => {
    const { user } = await renderPeek()
    await user.click(screen.getByLabelText('본문 입력'))
    expect(mode()).toBe('hidden')
    expect(screen.getByLabelText('본문 입력')).toHaveFocus()
  })

  it('누르기의 전파를 막는 본문 버튼(행 ⋯ 등)을 눌러도 닫힌다', async () => {
    const { user } = await renderPeek()
    await user.click(screen.getByRole('button', { name: '행 더보기' }))
    expect(mode()).toBe('hidden')
  })

  it('닫은 누르기의 click 이 문서까지 오지 않아도, 나중에 본문을 누를 때 초점을 가져오지 않는다', async () => {
    const { user } = await renderPeek()
    await user.click(screen.getByRole('button', { name: '행 더보기' }))
    expect(mode()).toBe('hidden')
    await user.click(screen.getByText('본문 글'))
    expect(document.body).toHaveFocus()
  })

  // 격리 iframe(메일 본문·노트 HTML) 안의 누르기는 부모 문서로 오지 않는다 — 창이 초점을 잃고 activeElement 가 그 iframe 이 되는 것만 보인다.
  it('본문의 iframe 이 초점을 가져가면 닫히고, 초점은 iframe 에 남는다', async () => {
    await renderPeek()
    const iframe = screen.getByTitle('본문 프레임')
    // 실제 브라우저는 iframe 으로 간 초점에 focusin 을 보내지 않는데 jsdom 은 보낸다 — 창 blur 만으로 닫히는지 보려고 막는다.
    window.addEventListener('focusin', (e) => e.stopImmediatePropagation(), { capture: true, once: true })
    act(() => iframe.focus())
    fireEvent.blur(window)
    await waitFor(() => expect(mode()).toBe('hidden'))
    expect(iframe).toHaveFocus()
  })

  it('초점이 본문으로 가면(단축키로 연 AI 입력칸 등) 닫히고, 초점은 간 곳에 남아 다음 Esc 는 그곳 몫이다', async () => {
    const onWindow = vi.fn()
    window.addEventListener('keydown', onWindow)
    const { user } = await renderPeek()
    const input = screen.getByLabelText('본문 입력')
    act(() => input.focus())
    expect(mode()).toBe('hidden')
    expect(input).toHaveFocus()
    await user.keyboard('{Escape}')
    expect(onWindow).toHaveBeenCalledTimes(1)
    window.removeEventListener('keydown', onWindow)
  })

  it('Tab 으로 메뉴 끝을 지나면 닫히고, 초점은 간 곳에 남는다', async () => {
    const { user } = await renderPeek()
    act(() => screen.getByRole('button', { name: '대화상자 열기' }).focus())
    expect(mode()).toBe('peek')
    await user.tab()
    // 메뉴 다음 차례는 메뉴에 가려져 있던 여는 버튼이다.
    expect(opener()).toHaveFocus()
    expect(mode()).toBe('hidden')
  })

  it('여는 버튼을 다시 누르면 닫힌다', async () => {
    const { user } = await renderPeek()
    await user.click(opener())
    expect(mode()).toBe('hidden')
    expect(opener()).toHaveFocus()
  })
})

describe('잠깐 연 메뉴가 닫히지 않는 경우', () => {
  it('체크박스·펼치기 버튼·입력칸을 눌러도 그대로다', async () => {
    const { user } = await renderPeek()
    await user.click(screen.getByLabelText('표시'))
    await user.click(screen.getByRole('button', { name: '펼치기' }))
    await user.click(screen.getByLabelText('메뉴 입력'))
    expect(mode()).toBe('peek')
  })

  it.each(['ctrlKey', 'metaKey', 'shiftKey'])('새 탭·새 창으로 여는 클릭(%s)은 닫지 않는다', async (key) => {
    await renderPeek()
    fireEvent.click(screen.getByRole('link', { name: 'B 로' }), { [key]: true })
    expect(mode()).toBe('peek')
  })

  it('state.keepSidebarPeek 이동은 주소가 바뀌어도 닫지 않고, 이어지는 보통 이동은 닫는다', async () => {
    const { user } = await renderPeek()
    await user.click(screen.getByRole('button', { name: '공간 고르기' }))
    await screen.findByText('화면 B')
    expect(mode()).toBe('peek')
    await user.click(screen.getByRole('link', { name: '불러오는 화면으로' }))
    expect(mode()).toBe('hidden')
  })

  it('다른 창·탭으로 갔다 와도 그대로다', async () => {
    await renderPeek()
    fireEvent.blur(window)
    // 판정은 다음 태스크에 한다.
    await act(() => new Promise((r) => setTimeout(r, 0)))
    expect(mode()).toBe('peek')
    expect(frame()).toHaveFocus()
  })

  it('keepSidebarPeek 는 고른 그때만 뜻이 있다 — 뒤로 가기로 그 기록에 돌아오면 닫는다', async () => {
    const { user, location } = await renderPeek()
    await user.click(screen.getByRole('button', { name: '공간 고르기' }))
    await user.click(screen.getByRole('link', { name: '불러오는 화면으로' }))
    await user.click(opener())
    expect(mode()).toBe('peek')
    act(() => window.history.back())
    await settleHistory()
    await waitFor(() => expect(location()).toBe('/app/b'))
    expect(mode()).toBe('hidden')
  })

  it('메뉴가 연 ⋯ 메뉴 안을 눌러도 그대로고, Esc 는 ⋯ 만 닫은 뒤 한 번 더 눌러야 메뉴를 닫는다', async () => {
    const { user } = await renderPeek()
    await user.click(screen.getByRole('button', { name: '더 보기' }))
    await user.click(await screen.findByRole('menuitem', { name: '이름 바꾸기' }))
    expect(mode()).toBe('peek')
    await user.keyboard('{Escape}')
    await waitFor(() => expect(screen.queryByRole('menu')).toBeNull())
    expect(mode()).toBe('peek')
    await user.keyboard('{Escape}')
    expect(mode()).toBe('hidden')
  })

  it('⋯ 메뉴를 닫으려는 바깥 누르기(대상이 html)는 ⋯ 메뉴만 닫는다', async () => {
    const { user } = await renderPeek()
    await user.click(screen.getByRole('button', { name: '더 보기' }))
    await screen.findByRole('menu')
    fireEvent.pointerDown(document.documentElement)
    expect(mode()).toBe('peek')
  })

  it('메뉴가 연 대화상자 안을 눌러도, 대화상자를 Esc 로 닫아도 메뉴는 남는다', async () => {
    const { user } = await renderPeek()
    await user.click(screen.getByRole('button', { name: '대화상자 열기' }))
    await user.click(await screen.findByRole('button', { name: '대화상자 안' }))
    expect(mode()).toBe('peek')
    await user.keyboard('{Escape}')
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    expect(mode()).toBe('peek')
  })
})

describe('초점 이어받기', () => {
  it('다른 요소가 초점을 가졌으면 뺏지 않는다', async () => {
    startHidden()
    renderApp({ path: '/app/loading' })
    const input = screen.getByLabelText('메뉴 입력')
    // 안전망 버튼이 헤더 버튼으로 바뀌는 동안 초점은 다른 곳에 있다.
    act(() => input.focus())
    finishLoading()
    expect(opener()).not.toHaveFocus()
    expect(input).toHaveFocus()
  })

  it('접을 때 초점이 본문에 있으면 그대로 둔다', async () => {
    renderApp()
    const input = screen.getByLabelText('본문 입력')
    act(() => input.focus())
    pressBackslash({ ctrlKey: true }, input)
    expect(mode()).toBe('hidden')
    expect(input).toHaveFocus()
  })
})

describe('단축키 Ctrl+\\', () => {
  it('고정↔숨김을 오가고, 잠깐 연 메뉴는 고정한다', async () => {
    const { user } = renderApp()
    pressBackslash({ ctrlKey: true })
    expect(mode()).toBe('hidden')
    pressBackslash({ metaKey: true })
    expect(mode()).toBe('pinned')
    expect(stored()).toBeNull()
    pressBackslash({ ctrlKey: true })
    await user.click(opener())
    pressBackslash({ ctrlKey: true })
    expect(mode()).toBe('pinned')
  })

  it('여는 버튼에 초점을 둔 채 고정하면 접기 버튼이 초점을 받는다', () => {
    startHidden()
    renderApp()
    act(() => opener().focus())
    pressBackslash({ ctrlKey: true }, opener())
    expect(screen.getByTestId('sidebar-collapse')).toHaveFocus()
  })

  // WP-3507: 도움말·AI 옆 패널과 나란히 있는 미리 보기는 aria-modal 이 없지만 메뉴를 가린다.
  it('첨부 미리 보기가 메뉴를 가린 동안에는 듣지 않는다', () => {
    renderApp()
    const viewer = document.createElement('div')
    viewer.setAttribute('data-viewer-root', '')
    document.body.append(viewer)
    pressBackslash({ ctrlKey: true })
    expect(mode()).toBe('pinned')
    viewer.remove()
    pressBackslash({ ctrlKey: true })
    expect(mode()).toBe('hidden')
  })

  // WP-3538: 옆 패널과 공존하는 창(파일 서랍)은 도움말이 열리면 aria-modal 이 없다 — 표식으로 가린 것을 안다.
  it('옆 패널과 공존하는 창이 떠 있는 동안에는 듣지 않는다', () => {
    renderApp()
    const dialog = document.createElement('div')
    dialog.setAttribute('role', 'dialog')
    dialog.setAttribute('data-beside-panels', '')
    document.body.append(dialog)
    pressBackslash({ ctrlKey: true })
    expect(mode()).toBe('pinned')
    dialog.remove()
    pressBackslash({ ctrlKey: true })
    expect(mode()).toBe('hidden')
  })
})

// 전체 화면 AI 는 메뉴까지 덮는다 — 보이지 않는 메뉴가 접힌 채 저장되지 않게 한다. 옆 패널은 메뉴를 가리지 않는다.
it.each([
  ['fullscreen', 'pinned', null],
  ['side', 'hidden', '1'],
] as const)('AI 가 %s 로 열렸을 때 Ctrl+\\ 를 누르면 메뉴는 %s 다', (aiMode, expected, saved) => {
  function OpenAi() {
    const { open } = useAssistant()
    return <button type="button" onClick={() => open(aiMode)}>AI 열기</button>
  }
  renderScreen(
    <AIAssistantProvider hotkeysEnabled={false}>
      <OpenAi />
      {LAYOUTS.ResponsiveModuleLayout(<Menu />, <Route path="/app/a" element={<PageA />} />, 'wiki')}
    </AIAssistantProvider>,
    { path: '/app/a' },
  )
  fireEvent.click(screen.getByText('AI 열기'))
  pressBackslash({ ctrlKey: true })
  expect(mode()).toBe(expected)
  expect(stored()).toBe(saved)
})

// 노트 트리·메일함처럼 큰 메뉴가 접고 열 때마다 통째로 다시 그려지지 않게 한다 — 메뉴가 쓰는 훅은 바뀌지 않는 값만 구독한다.
it('접고, 잠깐 열고, 닫아도 메뉴 훅을 쓰는 컴포넌트는 다시 렌더되지 않는다', async () => {
  function MenuHooks() {
    useSidebarAttention(false)
    useCloseSidebarPeek()
    useCloseSheetAfterMenu()
    return null
  }
  const onRender = vi.fn()
  const menu = (
    <aside>
      <SidebarTitle icon={null}>앱</SidebarTitle>
      <Profiler id="menu" onRender={onRender}>
        <MenuHooks />
      </Profiler>
    </aside>
  )
  const { user } = renderApp({ menu })
  onRender.mockClear()
  await user.click(screen.getByTestId('sidebar-collapse'))
  await user.click(opener())
  expect(mode()).toBe('peek')
  await user.keyboard('{Escape}')
  expect(mode()).toBe('hidden')
  expect(onRender).not.toHaveBeenCalled()
})

describe('이름과 자리', () => {
  it('세 버튼의 이름에 앱 이름이 들고, 툴팁이 단축키를 보인다', async () => {
    const { user } = renderApp()
    const collapse = screen.getByRole('button', { name: '노트 메뉴 접기' })
    await user.hover(collapse)
    expect(await screen.findByRole('tooltip')).toHaveTextContent('노트 메뉴 접기 (Ctrl+\\)')
    await user.click(collapse)
    const open = screen.getByRole('button', { name: '노트 메뉴 열기' })
    await user.hover(open)
    await waitFor(() => expect(screen.getByRole('tooltip')).toHaveTextContent('노트 메뉴 열기 (Ctrl+\\)'))
    await user.click(open)
    expect(screen.getByRole('button', { name: '노트 메뉴 고정' })).toBeInTheDocument()
  })

  it('macOS 에서는 단축키를 ⌘+\\ 로 적는다', async () => {
    vi.spyOn(navigator, 'platform', 'get').mockReturnValue('MacIntel')
    const { user } = renderApp()
    await user.hover(screen.getByTestId('sidebar-collapse'))
    expect(await screen.findByRole('tooltip')).toHaveTextContent('노트 메뉴 접기 (⌘+\\)')
  })

  it('새 항목이 있으면 점과 이름으로 알린다', () => {
    startHidden()
    renderApp({ menu: <Menu attention /> })
    expect(screen.getByRole('button', { name: '노트 메뉴 열기, 새 항목 있음' })).toBe(opener())
    // 점은 확정 시안의 파란색(primary)이다.
    expect(screen.getByTestId('sidebar-open-dot')).toHaveClass('bg-primary')
  })

  it('새 항목이 없으면 점이 없다', () => {
    startHidden()
    renderApp()
    expect(screen.queryByTestId('sidebar-open-dot')).toBeNull()
  })

  it('여는 버튼은 헤더 왼쪽 묶음의 맨 앞이고, 고정이면 없다', () => {
    const { unmount } = renderApp()
    expect(screen.queryByTestId('sidebar-open')).toBeNull()
    unmount()
    startHidden()
    renderApp()
    const group = screen.getByTestId('page-header').querySelector('[data-ai-left-group]')!
    expect(group.firstElementChild).toBe(opener())
    expect(group).toContainElement(screen.getByTestId('icon'))
    expect(group).toContainElement(screen.getByTestId('leading'))
  })

  it('SidebarOpenerScope 안의 헤더에는 없다 — 한 화면에 하나', () => {
    startHidden()
    renderApp({ path: '/app/nested' })
    expect(screen.getAllByTestId('sidebar-open')).toHaveLength(1)
    expect(within(screen.getAllByTestId('page-header')[0]).getByTestId('sidebar-open')).toBeInTheDocument()
  })

  it('오류·없음 화면에도 안전망 버튼이 하나 있다', () => {
    startHidden()
    renderApp({ path: '/app/error' })
    expect(screen.getAllByTestId('sidebar-open')).toHaveLength(1)
    expect(screen.getByTestId('sidebar-open-fallback')).toBeInTheDocument()
  })
})

it('메뉴 자체를 숨긴 화면(메일 크게 보기)에는 여는 버튼·안전망·단축키가 없고, 돌아오면 숨긴 상태 그대로다', () => {
  startHidden('mail')
  function Mail() {
    const [full, setFull] = useState(true)
    return (
      <MobileSidebarSheet title="메일" sidebar={<Menu />} widthKey="mail" sidebarHidden={full}>
        <PageA />
        <button type="button" onClick={() => setFull(false)}>크게 보기 끝</button>
      </MobileSidebarSheet>
    )
  }
  renderScreen(<Mail />, { path: '/mail' })
  expect(frame()).toHaveClass('hidden')
  expect(screen.queryByTestId('sidebar-open')).toBeNull()
  expect(screen.queryByTestId('sidebar-open-fallback')).toBeNull()
  pressBackslash({ ctrlKey: true })
  expect(stored('mail')).toBe('1')
  fireEvent.click(screen.getByText('크게 보기 끝'))
  expect(mode()).toBe('hidden')
  expect(screen.getByRole('button', { name: '메일 메뉴 열기' })).toBeInTheDocument()
})

it('본문 안의 다른 틀(에픽 패널)과 노트 탭의 노트 목록에는 접기 버튼이 없고 숨지 않는다', async () => {
  startHidden()
  const body = (
    <Page>
      <Page.Header title="프로젝트" />
      <ResizableSidebar widthKey="epic-panel" testIdPrefix="epic-panel" collapsible={false}>
        <aside>
          <SidebarTitle icon={null}>에픽</SidebarTitle>
        </aside>
      </ResizableSidebar>
      <WikiSidebar spaceId={1} activePageId={null} embedded />
    </Page>
  )
  renderScreen(LAYOUTS.ResponsiveModuleLayout(<Menu />, <Route path="/app/a" element={body} />, 'wiki'), {
    path: '/app/a',
    handlers: [
      http.get('/api/v1/wiki/spaces', () => HttpResponse.json([])),
      http.get('/api/v1/wiki/spaces/1/pages', () => HttpResponse.json([])),
    ],
  })
  expect(screen.getByTestId('epic-panel-frame').style.width).toBe('224px')
  expect(screen.getByTestId('epic-panel-resize-handle')).toBeInTheDocument()
  // 숨긴 앱 메뉴 자신의 버튼(고정) 하나뿐이다.
  expect(document.querySelectorAll('[data-sidebar-toggle]')).toHaveLength(1)
  expect(frame()).toContainElement(document.querySelector<HTMLElement>('[data-sidebar-toggle]'))
})

it('작업 앱은 1100px 창에서도 저장값이 없으면 펼친 채다 (자동 접기 없음)', async () => {
  Object.defineProperty(window, 'innerWidth', { configurable: true, value: 1100 })
  renderScreen(
    <Routes>
      <Route element={<IssueModuleLayout />}>
        <Route path="/projects" element={null} />
      </Route>
    </Routes>,
    {
      path: '/projects',
      handlers: [
        ...projectFavoriteHandlers([]).handlers,
        http.get('/api/v1/projects', () => HttpResponse.json({ content: [], page: 0, size: 20, totalElements: 0, totalPages: 0 })),
        http.get('/api/v1/me/pinned-views', () => HttpResponse.json([])),
      ],
    },
  )
  expect(mode()).toBe('pinned')
  expect(screen.getByRole('button', { name: '작업 메뉴 접기' })).toBeInTheDocument()
  expect(screen.getByRole('link', { name: '전체 보기' })).toHaveAttribute('aria-current', 'page')
})
