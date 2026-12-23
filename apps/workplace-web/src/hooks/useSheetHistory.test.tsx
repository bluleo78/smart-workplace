// useSheetHistory 의 「표식 걷기」 — 라우터 위치(transition)가 브라우저 히스토리를 아직 못 따라온 사이에 닫히는 경우(WP-3321).
import { act, render } from '@testing-library/react'
import { type ReactNode, Suspense, use, useLayoutEffect, useState } from 'react'
import { BrowserRouter, useLocation } from 'react-router-dom'
import { afterEach, expect, test, vi } from 'vitest'

import { useLeaveGuard } from '@/components/board-app/useLeaveGuard'
import { useSheetHistory } from '@/hooks/useSheetHistory'
import { currentHistoryIdx, hasLiveStateMark } from '@/lib/historyParam'
import { goBack, settleHistory } from '@/test/history'

const KEY = 'sheet'

// 라우터 transition 을 붙드는 장치 — 붙든 동안 baseKey 가 아닌 위치를 그리려 하면 promise 로 멈춰, 새 위치가 화면에 반영되지 않는다.
let hold: { baseKey: string; promise: Promise<void> } | null = null

function Gate() {
  const { key } = useLocation()
  if (hold && key !== hold.baseKey) use(hold.promise)
  return null
}

// 시트의 setter·열림·위치 key 를 테스트로 꺼낸다(렌더 중이 아니라 커밋 뒤에 담는다).
interface SheetHandle {
  setOpen: (open: boolean) => void
  isOpen: boolean
  baseKey: string
}
const sheet = {} as SheetHandle
// 시트 위에 겹쳐 여는 다른 오버레이(도움말 위의 AI 처럼).
const overlay = {} as SheetHandle

function Sheet({ historyKey, handle }: { historyKey: string; handle: SheetHandle }) {
  const [open, set] = useState(false)
  const { key } = useLocation()
  useLayoutEffect(() => {
    Object.assign(handle, { setOpen: set, isOpen: open, baseKey: key })
  }, [handle, open, key])
  useSheetHistory({ historyKey, open, hasContent: false, onClose: () => set(false), onBlockedBack: () => {} })
  return null
}

/** 시트와 위치를 붙드는 장치를 그린다. extra 는 함께 둘 다른 오버레이. */
function renderSheet(extra?: ReactNode) {
  render(
    <BrowserRouter>
      <Suspense fallback={null}>
        <Sheet historyKey={KEY} handle={sheet} />
        {extra}
        <Gate />
      </Suspense>
    </BrowserRouter>,
  )
}

afterEach(() => {
  hold = null
  vi.restoreAllMocks()
})

/** 라우터 위치를 붙든다 — 돌려주는 함수가 풀고, 밀린 이동이 끝날 때까지 기다린다. */
function holdLocation(baseKey: string) {
  let resolve!: () => void
  hold = { baseKey, promise: new Promise<void>((r) => (resolve = r)) }
  return async () => {
    await act(async () => {
      hold = null
      resolve()
    })
    await act(settleHistory)
  }
}

/** 위치를 붙든 채 시트를 연다 — 표식 항목은 브라우저에 쌓였지만 라우터 위치는 아직 이전 것이다. */
async function openWhileLocationHeld() {
  renderSheet()
  const startIdx = currentHistoryIdx()!
  const go = vi.spyOn(window.history, 'go')
  const release = holdLocation(sheet.baseKey)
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
  const release = holdLocation(sheet.baseKey)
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
const form = {} as { write: () => void; guard: ReturnType<typeof useLeaveGuard>; baseKey: string }

function WriteForm() {
  const [dirty, setDirty] = useState(false)
  const { key } = useLocation()
  const guard = useLeaveGuard(dirty, '/list')
  useLayoutEffect(() => {
    form.write = () => setDirty(true)
    form.guard = guard
    form.baseKey = key
  })
  return null
}

/** 실제 라우트처럼 주소를 떠나면 폼도 사라진다 — 남아 있으면 확인 장치가 다시 켜져 표식을 또 심는다. */
function WriteRoute() {
  return useLocation().pathname === '/write' ? <WriteForm /> : null
}

test('쓴 직후 저장이 끝나도 표식을 걷고 다음 화면으로 한 번 옮긴다', async () => {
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
  const release = holdLocation(form.baseKey)
  await act(async () => form.write())
  await act(async () => form.guard.leaveTo('/doc'))
  expect(window.location.pathname).toBe('/write')

  await release()
  await act(settleHistory)

  expect(go).toHaveBeenCalledTimes(1)
  expect(window.location.pathname).toBe('/doc')
  // 쓰기 화면 자리를 바꿔 뒤로 가기 한 번에 들어온 화면으로 간다.
  expect(currentHistoryIdx()).toBe(startIdx)
})
