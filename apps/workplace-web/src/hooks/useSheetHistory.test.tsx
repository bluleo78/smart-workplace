// useSheetHistory 의 「표식 걷기」 — 라우터 위치(transition)가 브라우저 히스토리를 아직 못 따라온 사이에 닫히는 경우(WP-3321).
import { act, render } from '@testing-library/react'
import { type ReactNode, Suspense, useLayoutEffect, useState } from 'react'
import { BrowserRouter, type NavigateFunction, useLocation, useNavigate } from 'react-router-dom'
import { afterEach, expect, test, vi } from 'vitest'

import { useLeaveGuard } from '@/components/board-app/useLeaveGuard'
import { useSheetHistory } from '@/hooks/useSheetHistory'
import { currentHistoryIdx, hasLiveStateMark } from '@/lib/historyParam'
import { goBack, installNavigation, removeNavigation, settleHistory } from '@/test/history'
import { clearLocationHold, Gate, holdLocation } from '@/test/holdLocation'

const KEY = 'sheet'

// 시트의 setter·열림을 테스트로 꺼낸다(렌더 중이 아니라 커밋 뒤에 담는다).
interface SheetHandle {
  setOpen: (open: boolean) => void
  isOpen: boolean
}
const sheet = {} as SheetHandle
// 시트 위에 겹쳐 여는 다른 오버레이(도움말 위의 AI 처럼).
const overlay = {} as SheetHandle

function Sheet({ historyKey, handle, hasContent = false }: { historyKey: string; handle: SheetHandle; hasContent?: boolean }) {
  const [open, set] = useState(false)
  useLayoutEffect(() => {
    Object.assign(handle, { setOpen: set, isOpen: open })
  }, [handle, open])
  useSheetHistory({ historyKey, open, hasContent, onClose: () => set(false), onBlockedBack: () => {} })
  return null
}

// 늘 떠 있어 시트의 마운트를 켜고 끄며, navigate 를 테스트로 꺼낸다.
const host = {} as { show: (shown: boolean) => void; navigate: NavigateFunction }

function Host({ children, initial }: { children: ReactNode; initial: boolean }) {
  const [shown, show] = useState(initial)
  const navigate = useNavigate()
  useLayoutEffect(() => {
    Object.assign(host, { show, navigate })
  }, [show, navigate])
  return shown ? children : null
}

/** child 를 마운트·언마운트할 수 있게 그린다. initial 은 처음부터 마운트할지. */
function renderMountable(child: ReactNode, initial: boolean, extra?: ReactNode) {
  window.history.replaceState(null, '', '/')
  render(
    <BrowserRouter>
      <Suspense fallback={null}>
        <Host initial={initial}>{child}</Host>
        {extra}
        <Gate />
      </Suspense>
    </BrowserRouter>,
  )
}

/** 닫힌 시트를 그린다. extra 는 함께 둘 다른 오버레이. */
function renderSheet(extra?: ReactNode) {
  renderMountable(<Sheet historyKey={KEY} handle={sheet} />, true, extra)
}

afterEach(() => {
  clearLocationHold()
  vi.restoreAllMocks()
  removeNavigation()
})

/** 위치를 붙든 채 시트를 연다 — 표식 항목은 브라우저에 쌓였지만 라우터 위치는 아직 이전 것이다. */
async function openWhileLocationHeld() {
  renderSheet()
  const startIdx = currentHistoryIdx()!
  const go = vi.spyOn(window.history, 'go')
  const release = holdLocation()
  await act(async () => sheet.setOpen(true))
  expect(hasLiveStateMark(KEY)).toBe(true)
  return { startIdx, go, release }
}

test('위치가 따라오기 전에 닫히면 따라온 뒤 한 번 걷는다', async () => {
  const { startIdx, go, release } = await openWhileLocationHeld()
  await act(async () => sheet.setOpen(false))
  expect(go).not.toHaveBeenCalled()

  await release()

  expect(go).toHaveBeenCalledTimes(1)
  expect(hasLiveStateMark(KEY)).toBe(false)
  expect(currentHistoryIdx()).toBe(startIdx)
})

test('위치가 따라오기 전에 닫혔다가 다시 열리면 걷지 않고 표식이 하나만 남는다', async () => {
  const { startIdx, go, release } = await openWhileLocationHeld()
  await act(async () => sheet.setOpen(false))
  await act(async () => sheet.setOpen(true))

  await release()

  expect(go).not.toHaveBeenCalled()
  expect(hasLiveStateMark(KEY)).toBe(true)
  expect(currentHistoryIdx()).toBe(startIdx + 1)
})

test('위치가 따라오기 전에 닫히고 사용자가 뒤로 가면 더 뒤로 가지 않고, 앞으로 가기에도 걷지 않는다', async () => {
  const { startIdx, go, release } = await openWhileLocationHeld()
  await act(async () => sheet.setOpen(false))
  await goBack()

  await release()

  expect(go).not.toHaveBeenCalled()
  expect(currentHistoryIdx()).toBe(startIdx)

  act(() => window.history.forward())
  await act(settleHistory)

  expect(go).not.toHaveBeenCalled()
  expect(currentHistoryIdx()).toBe(startIdx + 1)
})

test('한 번 걷은 뒤 앞으로 가기로 표식 항목에 돌아와도 다시 걷지 않는다', async () => {
  const { startIdx, go, release } = await openWhileLocationHeld()
  await act(async () => sheet.setOpen(false))
  await release()
  expect(go).toHaveBeenCalledTimes(1)

  act(() => window.history.forward())
  await act(settleHistory)

  expect(go).toHaveBeenCalledTimes(1)
  expect(currentHistoryIdx()).toBe(startIdx + 1)
})

test('걷기를 미룬 사이 위에 겹친 오버레이는 닫지 않고, 그 오버레이가 닫히면 남은 표식을 걷는다', async () => {
  renderSheet(<Sheet historyKey="overlay" handle={overlay} />)
  const startIdx = currentHistoryIdx()!
  await act(async () => sheet.setOpen(true))
  await act(settleHistory)
  expect(currentHistoryIdx()).toBe(startIdx + 1)

  // 겹친 오버레이의 항목은 브라우저에 쌓였지만 라우터 위치는 아직 시트 항목이다 — 이때 시트를 닫는다.
  const go = vi.spyOn(window.history, 'go')
  const release = holdLocation()
  await act(async () => overlay.setOpen(true))
  await act(async () => sheet.setOpen(false))
  await release()

  expect(go).not.toHaveBeenCalled()
  expect(overlay.isOpen).toBe(true)
  expect(currentHistoryIdx()).toBe(startIdx + 2)

  await act(async () => overlay.setOpen(false))
  await act(settleHistory)
  await act(settleHistory)

  expect(hasLiveStateMark(KEY)).toBe(false)
  expect(currentHistoryIdx()).toBe(startIdx)
})

// 쓰기 화면(기안·게시판)의 나가기 확인 — 첫 글자를 쓴 직후 저장이 끝나는 경우. 걷히지 않으면 이동이 영영 안 나간다.
const form = {} as { write: () => void; guard: ReturnType<typeof useLeaveGuard> }

function WriteForm() {
  const [dirty, setDirty] = useState(false)
  const guard = useLeaveGuard(dirty, '/list')
  useLayoutEffect(() => {
    form.write = () => setDirty(true)
    form.guard = guard
  })
  return null
}

/** 실제 라우트처럼 주소를 떠나면 폼도 사라진다 — 남아 있으면 확인 장치가 다시 켜져 표식을 또 심는다. */
function WriteRoute() {
  return useLocation().pathname === '/write' ? <WriteForm /> : null
}

/** 쓰기 화면을 띄우고 위치를 붙든 채 첫 글자를 쓰고 저장이 끝난 상태까지 만든다. */
async function saveWhileLocationHeld() {
  window.history.replaceState(null, '', '/write')
  render(
    <BrowserRouter>
      <Suspense fallback={null}>
        <WriteRoute />
        <Gate />
      </Suspense>
    </BrowserRouter>,
  )
  const startIdx = currentHistoryIdx()!
  const go = vi.spyOn(window.history, 'go')
  const release = holdLocation()
  await act(async () => form.write())
  await act(async () => form.guard.leaveTo('/doc'))
  expect(window.location.pathname).toBe('/write')
  return { startIdx, go, release }
}

test('쓴 직후 저장이 끝나도 표식을 걷고 다음 화면으로 한 번 옮긴다', async () => {
  const { startIdx, go, release } = await saveWhileLocationHeld()

  await release()
  await act(settleHistory)

  expect(go).toHaveBeenCalledTimes(1)
  expect(window.location.pathname).toBe('/doc')
  // 쓰기 화면 자리를 바꿔 뒤로 가기 한 번에 들어온 화면으로 간다.
  expect(currentHistoryIdx()).toBe(startIdx)
})

// 사용자가 먼저 뒤로 가면 브라우저가 이미 그려진 항목으로 돌아와 위치 key 가 그대로다(WP-3340).
test('쓴 직후 저장이 끝나고 위치가 따라오기 전에 뒤로 가도 다음 화면으로 한 번 옮긴다', async () => {
  const { startIdx, go, release } = await saveWhileLocationHeld()
  await goBack()

  await release()
  await act(settleHistory)

  expect(window.location.pathname).toBe('/doc')
  expect(currentHistoryIdx()).toBe(startIdx)
  // 표식은 사용자가 걷었다.
  expect(go).not.toHaveBeenCalled()
})

// 열 때만 마운트하는 시트(MobileComposeHistory 처럼) — 닫기가 곧 언마운트다(WP-3340).
function OpenSheet() {
  useSheetHistory({ historyKey: KEY, open: true, hasContent: false, onClose: () => host.show(false), onBlockedBack: () => {} })
  return null
}

/** 위치를 붙든 채 열 때만 마운트하는 시트를 마운트한다. */
async function mountWhileLocationHeld() {
  renderMountable(<OpenSheet />, false)
  const startIdx = currentHistoryIdx()!
  const go = vi.spyOn(window.history, 'go')
  const release = holdLocation()
  await act(async () => host.show(true))
  expect(hasLiveStateMark(KEY)).toBe(true)
  expect(currentHistoryIdx()).toBe(startIdx + 1)
  return { startIdx, go, release }
}

test('위치가 따라오기 전에 언마운트되면 항목을 한 번 걷는다', async () => {
  const { startIdx, go, release } = await mountWhileLocationHeld()
  await act(async () => host.show(false))

  await release()

  expect(go).toHaveBeenCalledTimes(1)
  expect(hasLiveStateMark(KEY)).toBe(false)
  expect(currentHistoryIdx()).toBe(startIdx)
})

test('닫고 걷기를 미룬 채 언마운트돼도 한 번 걷는다', async () => {
  const { startIdx, go, release } = await openWhileLocationHeld()
  await act(async () => sheet.setOpen(false))
  expect(go).not.toHaveBeenCalled()
  await act(async () => host.show(false))

  await release()

  expect(go).toHaveBeenCalledTimes(1)
  expect(hasLiveStateMark(KEY)).toBe(false)
  expect(currentHistoryIdx()).toBe(startIdx)
})

test('위치가 따라온 뒤 언마운트되면 한 번만 걷는다', async () => {
  renderMountable(<OpenSheet />, false)
  const startIdx = currentHistoryIdx()!
  const go = vi.spyOn(window.history, 'go')
  await act(async () => host.show(true))
  await act(settleHistory)
  expect(currentHistoryIdx()).toBe(startIdx + 1)

  await act(async () => host.show(false))
  await act(settleHistory)

  expect(go).toHaveBeenCalledTimes(1)
  expect(hasLiveStateMark(KEY)).toBe(false)
  expect(currentHistoryIdx()).toBe(startIdx)
})

test('겹쳐 연 오버레이의 위치가 따라오기 전에 언마운트되면 오버레이를 닫지 않는다', async () => {
  renderMountable(<OpenSheet />, false, <Sheet historyKey="overlay" handle={overlay} />)
  const startIdx = currentHistoryIdx()!
  await act(async () => host.show(true))
  await act(settleHistory)

  const go = vi.spyOn(window.history, 'go')
  const release = holdLocation()
  await act(async () => overlay.setOpen(true))
  expect(currentHistoryIdx()).toBe(startIdx + 2)
  await act(async () => host.show(false))

  await release()

  expect(go).not.toHaveBeenCalled()
  expect(overlay.isOpen).toBe(true)
  expect(currentHistoryIdx()).toBe(startIdx + 2)

  await act(async () => overlay.setOpen(false))
  await act(settleHistory)
  await act(settleHistory)
  expect(currentHistoryIdx()).toBe(startIdx)
})

/** 열 때만 마운트하는 시트 위에 다른 오버레이를 겹쳐 열고 위치까지 따라온 상태. */
async function mountUnderOverlay(hasContent = false) {
  renderMountable(<OpenSheet />, false, <Sheet historyKey="overlay" handle={overlay} hasContent={hasContent} />)
  const startIdx = currentHistoryIdx()!
  await act(async () => host.show(true))
  await act(settleHistory)
  await act(async () => overlay.setOpen(true))
  await act(settleHistory)
  expect(currentHistoryIdx()).toBe(startIdx + 2)
  return { startIdx, go: vi.spyOn(window.history, 'go') }
}

test('겹친 오버레이 아래에서 언마운트되면 오버레이를 두고, 오버레이가 닫히면 남은 항목을 걷는다', async () => {
  const { startIdx, go } = await mountUnderOverlay()
  await act(async () => host.show(false))
  await act(settleHistory)
  expect(go).not.toHaveBeenCalled()
  expect(overlay.isOpen).toBe(true)
  expect(currentHistoryIdx()).toBe(startIdx + 2)

  await act(async () => overlay.setOpen(false))
  await act(settleHistory)
  await act(settleHistory)
  expect(hasLiveStateMark(KEY)).toBe(false)
  expect(currentHistoryIdx()).toBe(startIdx)
})

// WP-3454 — 걷기도 history.go 로 하면 문서 안 이동 칸만 되돌아갈 수 있어 상위 창 항목으로 곧장 간다.
test('걷기를 미룬 시트는 상위 창의 앞 항목으로 걷는다', async () => {
  const { go } = await mountUnderOverlay()
  await act(async () => host.show(false))
  await act(settleHistory)
  // 겹친 창이 닫힌 뒤 서 있을 시트 항목이 e1 이다.
  const traverseTo = installNavigation(3, { index: 1 })

  // 겹친 창을 뒤로 가기로 닫아 시트 항목으로 돌아온다.
  await goBack()
  await act(settleHistory)

  expect(overlay.isOpen).toBe(false)
  expect(traverseTo).toHaveBeenCalledExactlyOnceWith('e0')
  expect(go).not.toHaveBeenCalled()
})

test('겹친 오버레이가 뒤로 가기를 막아도 오버레이는 남고, 닫으면 연 자리로 돌아온다', async () => {
  const { startIdx } = await mountUnderOverlay(true)
  await act(async () => host.show(false))
  await act(settleHistory)

  await goBack()
  await act(settleHistory)
  expect(overlay.isOpen).toBe(true)
  expect(hasLiveStateMark('overlay')).toBe(true)

  await act(async () => overlay.setOpen(false))
  await act(settleHistory)
  await act(settleHistory)
  expect(hasLiveStateMark(KEY)).toBe(false)
  expect(currentHistoryIdx()).toBe(startIdx)
})

test('시트와 겹친 오버레이가 함께 사라져도 연 자리보다 더 뒤로 가지 않는다', async () => {
  const { startIdx } = await mountUnderOverlay()
  await act(async () => {
    host.show(false)
    overlay.setOpen(false)
  })
  await act(settleHistory)
  await act(settleHistory)
  expect(hasLiveStateMark(KEY)).toBe(false)
  expect(currentHistoryIdx()).toBe(startIdx)
})

test('겹친 오버레이 위에서 시트가 다시 열리면 뒤로 가도 새 시트를 닫지 않는다', async () => {
  const { startIdx, go } = await mountUnderOverlay()
  await act(async () => host.show(false))
  await act(settleHistory)
  await act(async () => host.show(true))
  await goBack()
  await act(settleHistory)
  expect(overlay.isOpen).toBe(false)
  expect(go).not.toHaveBeenCalled()
  expect(hasLiveStateMark(KEY)).toBe(true)
  expect(currentHistoryIdx()).toBe(startIdx + 1)
})

test('남은 항목을 지나 뒤로 갔다가 앞으로 와도 저절로 뒤로 가지 않는다', async () => {
  const { startIdx, go } = await mountUnderOverlay()
  await act(async () => host.show(false))
  await act(settleHistory)
  act(() => window.history.go(-2))
  await act(settleHistory)
  expect(currentHistoryIdx()).toBe(startIdx)
  go.mockClear()
  act(() => window.history.forward())
  await act(settleHistory)
  expect(go).not.toHaveBeenCalled()
  expect(currentHistoryIdx()).toBe(startIdx + 1)
})

test('겹친 오버레이 때문에 걷기를 미룬 채 언마운트돼도 오버레이가 닫히면 걷는다', async () => {
  renderSheet(<Sheet historyKey="overlay" handle={overlay} />)
  const startIdx = currentHistoryIdx()!
  await act(async () => sheet.setOpen(true))
  await act(settleHistory)

  const release = holdLocation()
  await act(async () => overlay.setOpen(true))
  await act(async () => sheet.setOpen(false))
  await act(async () => host.show(false))
  await release()

  expect(overlay.isOpen).toBe(true)
  expect(currentHistoryIdx()).toBe(startIdx + 2)

  await act(async () => overlay.setOpen(false))
  await act(settleHistory)
  await act(settleHistory)

  expect(hasLiveStateMark(KEY)).toBe(false)
  expect(currentHistoryIdx()).toBe(startIdx)
})

test('언마운트 전에 사용자가 뒤로 갔으면 더 뒤로 가지 않는다', async () => {
  const { startIdx, go, release } = await openWhileLocationHeld()
  await act(async () => sheet.setOpen(false))
  await goBack()
  await act(async () => host.show(false))

  await release()

  expect(go).not.toHaveBeenCalled()
  expect(currentHistoryIdx()).toBe(startIdx)
})

test('언마운트와 함께 다른 화면으로 옮겨 가면 그 화면에서 뒤로 가지 않는다', async () => {
  const { go, release } = await mountWhileLocationHeld()
  await act(async () => {
    void host.navigate('/other')
    host.show(false)
  })

  await release()

  expect(go).not.toHaveBeenCalled()
  expect(window.location.pathname).toBe('/other')
})

// 실제 브라우저의 popstate 는 별도 태스크라, 걷는 이동이 끝나기 전에는 표식 항목이 그대로 보인다 — go 를 비워 그 틈을 만든다.
test('걷는 이동이 끝나기 전에 다시 열렸다가 언마운트돼도 두 번 걷지 않는다', async () => {
  renderSheet()
  await act(async () => sheet.setOpen(true))
  await act(settleHistory)
  const go = vi.spyOn(window.history, 'go').mockImplementation(() => {})
  await act(async () => sheet.setOpen(false))
  expect(go).toHaveBeenCalledTimes(1)
  await act(async () => sheet.setOpen(true))

  await act(async () => host.show(false))
  await act(settleHistory)

  expect(go).toHaveBeenCalledTimes(1)
  // 막아 둔 이동 때문에 남은 표식 항목을 치운다.
  go.mockRestore()
  await goBack()
  expect(hasLiveStateMark(KEY)).toBe(false)
})
